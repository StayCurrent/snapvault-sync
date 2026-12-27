import fs from "node:fs/promises";
import path from "node:path";
import { EncryptedLocalRepository } from "./encrypted-local-repo";
import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import { createSyncManifest, type SyncManifest, type SyncTombstone } from "./sync-protocol";
import { planSync, type SyncAction, type SyncBaseline, type SyncEntry, type SyncPlan, type SyncStrategy } from "./sync-plan";
import { LocalSyncTransaction } from "./sync-transaction";
import { scanSyncVaultWithFilter, type ScannedSyncFile } from "./vault-fs";
import { TransferScheduler } from "./transfer-scheduler";
import { userError } from "../i18n/errors";
import type { SyncProgress } from "./sync-progress";
import { activeBaselineEntries, compileSyncFilter, defaultSyncFilterSettings, nextFilteredBaseline, type SyncFilterCandidate, type SyncFilterSettings } from "./sync-filter";

/** 本地同步预检结果；真正执行前必须再次读取，若远端已变化则拒绝提交。 */
export interface LocalSyncPreview {
  plan: SyncPlan;
  local: ScannedSyncFile[];
  remote: SyncEntry[];
  head: SyncManifest | null;
  candidates: SyncFilterCandidate[];
}
export interface LocalSyncInput {
  vaultRoot: string;
  repo: EncryptedLocalRepository | OssEncryptedRepository;
  key: Uint8Array;
  deviceId: string;
  strategy: SyncStrategy;
  baseline: SyncBaseline;
  /** Opt-in safe .obsidian subset. Defaults to off, preserving legacy behavior. */
  includeConfig?: boolean;
  /** Local-only type/size/name filtering; defaults preserve all ordinary files. */
  filter?: SyncFilterSettings;
  now?: Date;
  signal?: AbortSignal;
  /** 提交前复核设备仍在授权列表；被踢下线时抛错并触发事务回滚。 */
  assertCommitAllowed?: () => Promise<void>;
  /** 桌面端注入：覆盖或删除前把旧文件移入系统回收站；核心测试可省略。 */
  recycleOriginal?: (relativePath: string) => Promise<void>;
  onProgress?: (progress: SyncProgress) => void;
}
export interface LocalSyncResult {
  manifest: SyncManifest;
  plan: SyncPlan;
  conflictCopies: string[];
  /** Safe dormant-aware baseline to persist only after the main head committed. */
  baselineEntries: Record<string, { hash: string; size: number; dormant?: boolean }>;
}

function byPath(entries: SyncEntry[]): Map<string, SyncEntry> {
  return new Map(entries.map((entry) => [entry.path, entry]));
}
function stripLocal(entries: ScannedSyncFile[]): SyncEntry[] {
  return entries.map(({ path: p, hash, size, objectDigest }) => ({ path: p, hash, size, ...(objectDigest ? { objectDigest } : {}) }));
}
function assertEntry(entry: SyncEntry | undefined): SyncEntry {
  if (!entry || !entry.objectDigest) throw userError("object.missing");
  return entry;
}

/**
 * 为冲突的远端版本生成不覆盖现有路径的安全名称。
 * 仅做文件名净化，不改扩展名，便于 Obsidian 正确识别附件。
 */
export function conflictCopyPath(original: string, now: Date, deviceId: string, existing: Set<string>): string {
  const directory = path.posix.dirname(original);
  const extension = path.posix.extname(original);
  const stem = path.posix.basename(original).slice(0, -extension.length || undefined);
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const device = deviceId.replace(/^device-/, "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "device";
  let candidate = `${directory === "." ? "" : directory + "/"}${stem}.sync-conflict-${stamp}-${device}${extension}`;
  let index = 2;
  while (existing.has(candidate)) {
    candidate = `${directory === "." ? "" : directory + "/"}${stem}.sync-conflict-${stamp}-${device}-${index}${extension}`;
    index += 1;
  }
  return candidate;
}

export async function previewLocalSync(input: LocalSyncInput): Promise<LocalSyncPreview> {
  input.signal?.throwIfAborted();
  const includeConfig = input.includeConfig === true;
  const filter = compileSyncFilter(input.filter ?? defaultSyncFilterSettings(), includeConfig);
  const scanned = await scanSyncVaultWithFilter(input.vaultRoot, input.signal, includeConfig, filter.settings);
  const local = scanned.files;
  const localSizes = new Map(scanned.candidates.map((candidate) => [candidate.path, candidate.size]));
  const head = await input.repo.readMainHead(input.key);
  const remote = (head?.entries ?? []).filter((entry) => filter.evaluate(entry.path, entry.size).included);
  const baseline: SyncBaseline = { entries: activeBaselineEntries(input.baseline.entries, filter, localSizes, new Map(remote.map((entry) => [entry.path, entry.size]))) };
  return { plan: planSync(input.strategy, stripLocal(local), remote, baseline), local, remote, head, candidates: scanned.candidates };
}

/**
 * 桌面端本地/NAS 加密仓库的手动同步执行器。
 *
 * 安全顺序：上传加密新对象 → 写恢复区副本 → 暂存并应用本地事务 →
 * 发布共享 head（作为提交钩子，失败会回滚本地）→ 写 applied 提交点。
 * 远端在提交钩子前没有可见新版本；未提交密文只会成为不会引用的孤儿对象。
 */
export async function executeLocalSync(input: LocalSyncInput): Promise<LocalSyncResult> {
  const now = input.now ?? new Date();
  const preview = await previewLocalSync(input);
  const { plan, head } = preview;
  // 到期恢复区仅在下一次同步开始时清理；不依赖后台计时器。
  await input.repo.purgeRecovery(input.key, now);
  const localMap = new Map(preview.local.map((entry) => [entry.path, entry]));
  const remoteMap = byPath(preview.remote);
  const desiredLocal = new Map<string, ScannedSyncFile>(preview.local.map((entry) => [entry.path, entry]));
  // Filtered-out/config-disabled remote entries are dormant: preserve them in the new head but never plan them.
  const includeConfig = input.includeConfig === true;
  const filter = compileSyncFilter(input.filter ?? defaultSyncFilterSettings(), includeConfig);
  const localSizes = new Map(preview.candidates.map((candidate) => [candidate.path, candidate.size]));
  const desiredRemote = byPath([...preview.remote, ...(head?.entries ?? []).filter((entry) => !filter.evaluate(entry.path, entry.size).included)]);
  const tombstones: Record<string, SyncTombstone> = { ...(head?.tombstones ?? {}) };
  const tx = new LocalSyncTransaction(input.vaultRoot, input.signal, input.recycleOriginal, includeConfig);
  const conflictCopies: string[] = [];
  const recovered = new Set<string>();

  const recoverRemote = async (entry: SyncEntry, reason: "deleted" | "overwritten"): Promise<void> => {
    const key = `remote:${entry.path}:${entry.hash}:${reason}`;
    if (recovered.has(key)) return;
    recovered.add(key);
    const data = await input.repo.getBlob(input.key, assertEntry(entry).objectDigest!, entry.hash);
    await input.repo.putRecovery(input.key, { originalPath: entry.path, reason, deviceId: input.deviceId, data, now });
  };
  const recoverLocal = async (entry: ScannedSyncFile, reason: "deleted" | "overwritten"): Promise<void> => {
    const key = `local:${entry.path}:${entry.hash}:${reason}`;
    if (recovered.has(key)) return;
    recovered.add(key);
    const data = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...entry.path.split("/"))));
    await input.repo.putRecovery(input.key, { originalPath: entry.path, reason, deviceId: input.deviceId, data, now });
  };

  const upload = async (localEntry: ScannedSyncFile, signal?: AbortSignal): Promise<SyncEntry> => {
    signal?.throwIfAborted();
    const data = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...localEntry.path.split("/")), signal ? { signal } : undefined));
    const { objectDigest, hash } = await input.repo.putBlob(input.key, data);
    if (hash !== localEntry.hash) throw userError("file.localChanged", { path: localEntry.path });
    return { path: localEntry.path, hash, size: data.byteLength, objectDigest };
  };
  const downloads = new Map<string, Uint8Array>();
  const download = async (remoteEntry: SyncEntry): Promise<Uint8Array> => {
    input.signal?.throwIfAborted();
    const ready = downloads.get(remoteEntry.path); if (ready) return ready;
    return input.repo.getBlob(input.key, assertEntry(remoteEntry).objectDigest!, remoteEntry.hash);
  };

  // 加密上传互相独立且只产生未引用密文对象，可安全并发；本地应用仍由单事务顺序提交。
  const uploadPaths = new Set<string>();
  for (const action of plan.actions) {
    const local = localMap.get(action.path); if (!local) continue;
    if (action.kind === "upload" || action.kind === "conflict") uploadPaths.add(action.path);
  }
  const uploads = new Map<string, SyncEntry>();
  if (uploadPaths.size) {
    const scheduler = new TransferScheduler({ platform: "desktop" });
    const totalBytes = [...uploadPaths].reduce((sum, filePath) => sum + (localMap.get(filePath)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    input.onProgress?.({ phase: "uploading", completed: 0, total: uploadPaths.size, bytes: 0, totalBytes });
    const tasks = [...uploadPaths].map((filePath) => async (signal: AbortSignal): Promise<[string, SyncEntry]> => { const result = await upload(localMap.get(filePath)!, signal); completed += 1; bytes += result.size; input.onProgress?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); return [filePath, result]; });
    const { results } = await scheduler.run(tasks, input.signal);
    for (const [filePath, entry] of results) uploads.set(filePath, entry);
  }
  // 下载阶段并发预取：只读远端密文到内存；本地应用、恢复区写入和事务仍按顺序执行。
  const downloadPaths = new Set(plan.actions.filter((a) => remoteMap.has(a.path) && ["upload", "download", "delete-remote", "conflict"].includes(a.kind)).map((a) => a.path));
  if (downloadPaths.size) {
    const downloadScheduler = new TransferScheduler({ platform: "desktop" });
    const totalBytes = [...downloadPaths].reduce((sum, filePath) => sum + (remoteMap.get(filePath)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    input.onProgress?.({ phase: "downloading", completed: 0, total: downloadPaths.size, bytes: 0, totalBytes });
    const tasks = [...downloadPaths].map((filePath) => async (): Promise<[string, Uint8Array]> => { const data = await input.repo.getBlob(input.key, assertEntry(remoteMap.get(filePath)).objectDigest!, remoteMap.get(filePath)!.hash); completed += 1; bytes += data.byteLength; input.onProgress?.({ phase: "downloading", completed, total: downloadPaths.size, bytes, totalBytes }); return [filePath, data]; });
    for (const [filePath, data] of (await downloadScheduler.run(tasks, input.signal)).results) downloads.set(filePath, data);
  }

  for (const action of plan.actions) {
    input.signal?.throwIfAborted();
    const remote = remoteMap.get(action.path);
    const local = localMap.get(action.path);
    if (action.kind === "upload" && local) {
      if (remote) await recoverRemote(remote, "overwritten");
      desiredRemote.set(action.path, uploads.get(action.path)!);
      delete tombstones[action.path];
      continue;
    }
    if (action.kind === "download" && remote) {
      if (local) await recoverLocal(local, "overwritten");
      const data = await download(remote);
      tx.stageWrite(action.path, data);
      desiredLocal.set(action.path, { ...local, ...remote, mtimeMs: now.getTime(), kind: local?.kind ?? (remote.path.endsWith(".md") ? "note" : "attachment") } as ScannedSyncFile);
      delete tombstones[action.path];
      continue;
    }
    if (action.kind === "delete-local" && local) {
      await recoverLocal(local, "deleted");
      tx.stageDelete(action.path);
      desiredLocal.delete(action.path);
      desiredRemote.delete(action.path);
      tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: local.hash };
      continue;
    }
    if (action.kind === "delete-remote" && remote) {
      await recoverRemote(remote, "deleted");
      desiredRemote.delete(action.path);
      tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: remote.hash };
      continue;
    }
    if (action.kind === "conflict" && remote && local) {
      if (action.reason === "delete-vs-modify-local") {
        desiredRemote.set(action.path, uploads.get(action.path)!);
        delete tombstones[action.path];
      } else if (action.reason === "both-modified") {
        // 不自动合并正文：本地版本保留原名并上传，远端版本另存冲突副本后下载到本地。
        await recoverRemote(remote, "overwritten");
        const copy = conflictCopyPath(action.path, now, input.deviceId, new Set([...desiredLocal.keys(), ...desiredRemote.keys()]));
        await recoverLocal(local, "overwritten");
        desiredRemote.set(action.path, uploads.get(action.path)!);
        const conflictEntry: SyncEntry = { ...remote, path: copy };
        desiredRemote.set(copy, conflictEntry);
        const data = await download(remote);
        tx.stageWrite(copy, data);
        desiredLocal.set(copy, { ...local, ...conflictEntry, mtimeMs: now.getTime() } as ScannedSyncFile);
        conflictCopies.push(copy);
      }
      continue;
    }
    if (action.kind === "conflict" && action.reason === "delete-vs-modify-remote" && remote && !local) {
      const data = await download(remote);
      tx.stageWrite(action.path, data);
      desiredLocal.set(action.path, { ...remote, mtimeMs: now.getTime(), kind: remote.path.endsWith(".md") ? "note" : "attachment" } as ScannedSyncFile);
      continue;
    }
    if (action.kind === "conflict" && action.reason === "delete-vs-modify-local" && local && !remote) {
      desiredRemote.set(action.path, uploads.get(action.path)!);
      continue;
    }
    throw userError("plan.unsafeChange", { kind: action.kind, path: action.path });
  }

  // 上传远端已到位的期望状态；此时尚未发布 head，也未触碰本地笔记。
  const entries = [...desiredRemote.values()].sort((a, b) => a.path < b.path ? -1 : 1);
  const manifest = createSyncManifest({
    vaultId: input.repo.vaultId, generation: (head?.generation ?? 0) + 1, deviceId: input.deviceId,
    createdAt: now.toISOString(), previousDigest: head?.digest, entries, tombstones,
  });
  await tx.commit(async () => {
    input.onProgress?.({ phase: "publishing", completed: 0, total: 1, bytes: 0, totalBytes: 0 });
    input.signal?.throwIfAborted();
    await input.assertCommitAllowed?.();
    input.signal?.throwIfAborted();
    await input.repo.publishMainHead(input.key, manifest);
  });
  input.onProgress?.({ phase: "done", completed: 1, total: 1, bytes: 0, totalBytes: 0 });
  return { manifest, plan, conflictCopies, baselineEntries: nextFilteredBaseline(input.baseline.entries, manifest.entries, filter, localSizes) };
}
