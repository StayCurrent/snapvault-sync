import fs from "node:fs/promises";
import path from "node:path";
import { EncryptedLocalRepository } from "./encrypted-local-repo";
import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import { createSyncManifest, syncContentEqual, type SyncManifest, type SyncTombstone } from "./sync-protocol";
import { planSync, type SyncAction, type SyncBaseline, type SyncEntry, type SyncPlan, type SyncStrategy } from "./sync-plan";
import { LocalSyncTransaction } from "./sync-transaction";
import { scanSyncVaultWithFilter, type ScannedSyncFile } from "./vault-fs";
import { recommendedConcurrency, TransferScheduler } from "./transfer-scheduler";
import { userError } from "../i18n/errors";
import type { SyncProgress } from "./sync-progress";
import { activeBaselineEntries, compileSyncFilter, defaultSyncFilterSettings, nextFilteredBaseline, type SyncFilterCandidate, type SyncFilterSettings } from "./sync-filter";
import { withProgressRate } from "./sync-rate";
import { tryAutoMergeText, updateMergeBases } from "./auto-merge";
import type { MergeBaseStore } from "./merge-base";
import type { VaultScanCache, VaultScanStamp } from "./vault-scan-cache";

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
  /** Local-only text base cache for conservative automatic three-way merges. */
  mergeBaseStore?: MergeBaseStore;
  onProgress?: (progress: SyncProgress) => void;
  /** Shared preview/execution hash cache; metadata unchanged files are not read again. */
  scanCache?: VaultScanCache;
  /** Host-maintained metadata for the current Vault; missing entries fall back to fs.stat. */
  fileIndex?: () => ReadonlyMap<string, VaultScanStamp>;
}
export interface LocalSyncResult {
  manifest: SyncManifest;
  plan: SyncPlan;
  conflictCopies: string[];
  /** Safe dormant-aware baseline to persist only after the main head committed. */
  baselineEntries: Record<string, { hash: string; size: number; dormant?: boolean }>;
  /** Provider object VersionId of the newly published main head, when versioning is enabled. */
  headVersionId?: string;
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
  const [scanned, head] = await Promise.all([
    scanSyncVaultWithFilter(input.vaultRoot, input.signal, includeConfig, filter.settings, input.scanCache, input.fileIndex),
    input.repo.readMainHead(input.key),
  ]);
  const local = scanned.files;
  const localSizes = new Map(scanned.candidates.map((candidate) => [candidate.path, candidate.size]));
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
  await LocalSyncTransaction.recoverPending(input.vaultRoot);
  await input.repo.purgeExpiredDownloadParts();
  const report = withProgressRate(input.onProgress);
  const [preview] = await Promise.all([
    previewLocalSync(input),
    // 到期恢复区仅在下一次同步开始时清理；不依赖后台计时器。
    input.repo.purgeRecovery(input.key, now),
  ]);
  const { plan, head } = preview;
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
  let autoMerged = 0;
  const recovered = new Set<string>();

  const recoverRemote = async (entry: SyncEntry, reason: "deleted" | "overwritten"): Promise<void> => {
    const key = `remote:${entry.path}:${entry.hash}:${reason}`;
    if (recovered.has(key)) return;
    recovered.add(key);
    const data = await download(entry);
    await input.repo.putRecovery(input.key, { originalPath: entry.path, reason, deviceId: input.deviceId, data, now });
  };
  const recoverLocal = async (entry: ScannedSyncFile, reason: "deleted" | "overwritten"): Promise<void> => {
    const key = `local:${entry.path}:${entry.hash}:${reason}`;
    if (recovered.has(key)) return;
    recovered.add(key);
    const data = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...entry.path.split("/"))));
    await input.repo.putRecovery(input.key, { originalPath: entry.path, reason, deviceId: input.deviceId, data, now });
  };

  const upload = async (localEntry: ScannedSyncFile, signal: AbortSignal | undefined, onProgress: (deltaBytes: number) => void): Promise<SyncEntry> => {
    signal?.throwIfAborted();
    const data = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...localEntry.path.split("/")), signal ? { signal } : undefined));
    const { objectDigest, hash } = await input.repo.putBlob(input.key, data, { signal, onProgress });
    if (hash !== localEntry.hash) throw userError("file.localChanged", { path: localEntry.path });
    return { path: localEntry.path, hash, size: data.byteLength, objectDigest };
  };
  // 删除前必须先把恢复副本写到共享恢复区；多个独立删除共用有界调度，不能逐文件串行等待。
  const deleteActions = plan.actions.filter((action) =>
    (action.kind === "delete-local" && localMap.has(action.path)) || (action.kind === "delete-remote" && remoteMap.has(action.path))
  );
  if (deleteActions.length) {
    const totalBytes = deleteActions.reduce((sum, action) => sum + (localMap.get(action.path)?.size ?? remoteMap.get(action.path)?.size ?? 0), 0);
    let completed = 0; let recoveredBytes = 0;
    report?.({ phase: "recovering", completed: 0, total: deleteActions.length, bytes: 0, totalBytes });
    const largest = Math.max(...deleteActions.map((action) => localMap.get(action.path)?.size ?? remoteMap.get(action.path)?.size ?? 0));
    // 大批次里只要含大文件，就按文件串行；小文件仍然并发。单个大文件的恢复副本由仓库内部按块并行。
    const scheduler = new TransferScheduler({ platform: "desktop", ...(largest > input.repo.largeFileThresholdBytes ? { maximum: 1, initial: 1 } : {}) });
    await scheduler.run(deleteActions.map((action) => async (signal: AbortSignal): Promise<void> => {
      signal.throwIfAborted();
      const localEntry = localMap.get(action.path); const remoteEntry = remoteMap.get(action.path);
      if (action.kind === "delete-local" && localEntry) {
        const key = `local:${action.path}:${localEntry.hash}:deleted`;
        if (!recovered.has(key)) {
          const data = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...action.path.split("/")), signal ? { signal } : undefined));
          signal.throwIfAborted();
          await input.repo.putRecovery(input.key, { originalPath: action.path, reason: "deleted", deviceId: input.deviceId, data, now });
          recovered.add(key); recoveredBytes += data.byteLength;
        }
      } else if (action.kind === "delete-remote" && remoteEntry) {
        const key = `remote:${action.path}:${remoteEntry.hash}:deleted`;
        if (!recovered.has(key)) {
          const data = await input.repo.getBlob(input.key, assertEntry(remoteEntry).objectDigest!, remoteEntry.hash, { signal });
          signal.throwIfAborted();
          await input.repo.putRecovery(input.key, { originalPath: action.path, reason: "deleted", deviceId: input.deviceId, data, now });
          recovered.add(key); recoveredBytes += data.byteLength;
        }
      } else {
        throw userError("plan.unsafeChange", { kind: action.kind, path: action.path });
      }
      completed += 1;
      report?.({ phase: "recovering", completed, total: deleteActions.length, bytes: recoveredBytes, totalBytes });
    }), input.signal);
  }
  const downloads = new Map<string, Uint8Array>();
  const downloadPaths = new Set(plan.actions.filter((a) => remoteMap.has(a.path) && (
    a.kind === "upload" || a.kind === "download" || (a.kind === "conflict" && a.reason !== "delete-vs-modify-local")
  )).map((a) => a.path));
  const downloadTotalBytes = [...downloadPaths].reduce((sum, filePath) => sum + (remoteMap.get(filePath)?.size ?? 0), 0);
  let downloadCompleted = 0; let downloadBytes = 0;
  const loadRemote = async (remoteEntry: SyncEntry, signal?: AbortSignal): Promise<Uint8Array> => {
    let sent = 0;
    const data = await input.repo.getBlob(input.key, assertEntry(remoteEntry).objectDigest!, remoteEntry.hash, {
      signal,
      onProgress: (deltaBytes) => {
        sent += deltaBytes; downloadBytes += deltaBytes;
        report?.({ phase: "downloading", completed: downloadCompleted, total: downloadPaths.size, bytes: downloadBytes, totalBytes: downloadTotalBytes });
      },
    });
    if (sent < data.byteLength) downloadBytes += data.byteLength - sent;
    downloadCompleted += 1;
    report?.({ phase: "downloading", completed: downloadCompleted, total: downloadPaths.size, bytes: downloadBytes, totalBytes: downloadTotalBytes });
    return data;
  };
  const download = async (remoteEntry: SyncEntry): Promise<Uint8Array> => {
    input.signal?.throwIfAborted();
    const ready = downloads.get(remoteEntry.path); if (ready) return ready;
    const data = await loadRemote(remoteEntry, input.signal);
    downloads.set(remoteEntry.path, data);
    return data;
  };

  // 加密上传互相独立且只产生未引用密文对象，可安全并发；本地应用仍由单事务顺序提交。
  const uploadPaths = new Set<string>();
  for (const action of plan.actions) {
    const local = localMap.get(action.path); if (!local) continue;
    if (action.kind === "upload" || action.kind === "conflict") uploadPaths.add(action.path);
  }
  const uploads = new Map<string, SyncEntry>();
  if (uploadPaths.size) {
    const large = input.repo.largeFileChunkingEnabled && [...uploadPaths].some((filePath) => (localMap.get(filePath)?.size ?? 0) > input.repo.largeFileThresholdBytes);
    const scheduler = new TransferScheduler({ platform: "desktop", ...(large ? { maximum: 1, initial: 1 } : {}) });
    const totalBytes = [...uploadPaths].reduce((sum, filePath) => sum + (localMap.get(filePath)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    report?.({ phase: "uploading", completed: 0, total: uploadPaths.size, bytes: 0, totalBytes });
    const tasks = [...uploadPaths].map((filePath) => async (signal: AbortSignal): Promise<[string, SyncEntry]> => {
      let sent = 0;
      const result = await upload(localMap.get(filePath)!, signal, (deltaBytes) => { sent += deltaBytes; bytes += deltaBytes; report?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); });
      if (sent < result.size) { bytes += result.size - sent; sent = result.size; }
      completed += 1; report?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); return [filePath, result];
    });
    const { results } = await scheduler.run(tasks, input.signal);
    for (const [filePath, entry] of results) uploads.set(filePath, entry);
  }
  if (downloadPaths.size) report?.({ phase: "downloading", completed: 0, total: downloadPaths.size, bytes: 0, totalBytes: downloadTotalBytes });

  // 仅预取一个受控窗口：恢复网络并发，但不把整库明文同时放入内存。
  // 大文件在文件层串行，其内部块读取由仓库另行并行校验。
  const downloadEntries = [...downloadPaths].map((filePath) => remoteMap.get(filePath)!).filter(Boolean);
  const largeDownload = downloadEntries.some((entry) => entry.size > input.repo.largeFileThresholdBytes);
  const downloadWindow = largeDownload ? 1 : recommendedConcurrency("desktop").initial;
  let actionIndex = 0;
  while (actionIndex < plan.actions.length) {
    const batch: SyncAction[] = [];
    let batchDownloads = 0;
    while (actionIndex < plan.actions.length && batchDownloads < downloadWindow) {
      const next = plan.actions[actionIndex++]!;
      batch.push(next);
      if (downloadPaths.has(next.path)) batchDownloads += 1;
    }
    downloads.clear();
    const remoteBatch = [...new Map(batch.filter((action) => downloadPaths.has(action.path)).map((action) => {
      const entry = remoteMap.get(action.path)!; return [entry.path, entry] as const;
    })).values()];
    if (remoteBatch.length) {
      const scheduler = new TransferScheduler({ platform: "desktop", maximum: downloadWindow, initial: downloadWindow });
      await scheduler.run(remoteBatch.map((entry) => async (signal: AbortSignal): Promise<void> => {
        downloads.set(entry.path, await loadRemote(entry, signal));
      }), input.signal);
    }
    for (const action of batch) {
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
       await tx.stageWriteFile(action.path, data);
       downloads.delete(action.path);
      desiredLocal.set(action.path, { ...local, ...remote, mtimeMs: now.getTime(), kind: local?.kind ?? (remote.path.endsWith(".md") ? "note" : "attachment") } as ScannedSyncFile);
      delete tombstones[action.path];
      continue;
    }
    if (action.kind === "delete-local" && local) {
      tx.stageDelete(action.path);
      desiredLocal.delete(action.path);
      desiredRemote.delete(action.path);
      if (!tombstones[action.path]) tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: local.hash };
      continue;
    }
    if (action.kind === "delete-remote" && remote) {
      desiredRemote.delete(action.path);
      tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: remote.hash };
      continue;
    }
    if (action.kind === "conflict" && remote && local) {
      if (action.reason === "delete-vs-modify-local") {
        desiredRemote.set(action.path, uploads.get(action.path)!);
        delete tombstones[action.path];
      } else if (action.reason === "both-modified") {
        const remoteData = await download(remote);
        const baseHash = input.baseline.entries[action.path]?.hash;
        if (input.mergeBaseStore && baseHash) {
          const localData = new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...action.path.split("/"))));
          const merged = await tryAutoMergeText({ path: action.path, baseHash, baseStore: input.mergeBaseStore, localData, remoteData });
          if (merged.status === "merged") {
            await recoverRemote(remote, "overwritten");
            await recoverLocal(local, "overwritten");
            const blob = await input.repo.putBlob(input.key, merged.data);
            const entry: SyncEntry = { path: action.path, hash: blob.hash, size: merged.data.byteLength, objectDigest: blob.objectDigest };
            desiredRemote.set(action.path, entry);
            desiredLocal.set(action.path, { ...local, ...entry, mtimeMs: now.getTime() } as ScannedSyncFile);
            await tx.stageWriteFile(action.path, merged.data);
            uploads.delete(action.path); downloads.delete(action.path); autoMerged += 1;
            delete tombstones[action.path];
            continue;
          }
        }
        // Ambiguous or missing base: keep the local version and download the remote version as a conflict copy.
        await recoverRemote(remote, "overwritten");
        const copy = conflictCopyPath(action.path, now, input.deviceId, new Set([...desiredLocal.keys(), ...desiredRemote.keys()]));
        await recoverLocal(local, "overwritten");
        desiredRemote.set(action.path, uploads.get(action.path)!);
        const conflictEntry: SyncEntry = { ...remote, path: copy };
        desiredRemote.set(copy, conflictEntry);
        const data = remoteData;
        await tx.stageWriteFile(copy, data);
        downloads.delete(action.path);
        desiredLocal.set(copy, { ...local, ...conflictEntry, mtimeMs: now.getTime() } as ScannedSyncFile);
        conflictCopies.push(copy);
      }
      continue;
    }
    if (action.kind === "conflict" && action.reason === "delete-vs-modify-remote" && remote && !local) {
      const data = await download(remote);
      await tx.stageWriteFile(action.path, data);
      downloads.delete(action.path);
      desiredLocal.set(action.path, { ...remote, mtimeMs: now.getTime(), kind: remote.path.endsWith(".md") ? "note" : "attachment" } as ScannedSyncFile);
      continue;
    }
    if (action.kind === "conflict" && action.reason === "delete-vs-modify-local" && local && !remote) {
      desiredRemote.set(action.path, uploads.get(action.path)!);
      continue;
    }
      throw userError("plan.unsafeChange", { kind: action.kind, path: action.path });
    }
    downloads.clear();
  }

  // 上传远端已到位的期望状态；此时尚未发布 head，也未触碰本地笔记。
  const entries = [...desiredRemote.values()].sort((a, b) => a.path < b.path ? -1 : 1);
  const needsPublish = !head || !syncContentEqual(head, { entries, tombstones });
  const manifest: SyncManifest = needsPublish ? createSyncManifest({
    vaultId: input.repo.vaultId, generation: (head?.generation ?? 0) + 1, deviceId: input.deviceId,
    createdAt: now.toISOString(), previousDigest: head?.digest, entries, tombstones,
  }) : head!;
  let headVersionId: string | undefined;
  await tx.commit(async () => {
    if (!needsPublish) return;
    const published = await input.repo.publishMainHead(input.key, manifest);
    headVersionId = published.objectVersionId;
  }, {
    markCommitIntent: true,
    beforeCommitIntent: async () => {
      if (needsPublish) report?.({ phase: "publishing", completed: 0, total: 1, bytes: 0, totalBytes: 0 });
      input.signal?.throwIfAborted();
      await input.assertCommitAllowed?.();
      input.signal?.throwIfAborted();
    },
    onEnterCommitIntent: () => { if ("client" in input.repo) input.repo.client.setAbortSignal(undefined); },
    verifyCommit: async () => {
      if (!needsPublish) return "committed";
      try {
        const current = await input.repo.readMainHead(input.key);
        if (current?.digest === manifest.digest) return "committed";
        if ((current?.digest ?? null) === (head?.digest ?? null)) return "not-committed";
        return "unknown";
      } catch { return "unknown"; }
    },
  });
  for (const action of plan.actions) {
    if (action.kind === "download" || action.kind === "delete-local" || action.kind === "conflict") input.scanCache?.invalidate(action.path);
  }
  for (const copy of conflictCopies) input.scanCache?.invalidate(copy);
  if (input.mergeBaseStore) {
    try {
      await updateMergeBases(input.mergeBaseStore, manifest.entries, async (relativePath) => {
        try { return new Uint8Array(await fs.readFile(path.join(input.vaultRoot, ...relativePath.split("/")))); }
        catch { return null; }
      });
    } catch { /* The base cache is an optimization; manual conflict handling remains available. */ }
  }
  for (const entry of downloadEntries) if (entry.objectDigest) await input.repo.clearDownloadParts(entry.objectDigest, entry.hash);
  report?.({ phase: "done", completed: 1, total: 1, bytes: 0, totalBytes: 0 });
  const resultPlan = autoMerged > 0 ? {
    ...plan,
    counts: { ...plan.counts, conflict: Math.max(0, plan.counts.conflict - autoMerged), upload: plan.counts.upload + autoMerged },
  } : plan;
  return { manifest, plan: resultPlan, conflictCopies, baselineEntries: nextFilteredBaseline(input.baseline.entries, manifest.entries, filter, localSizes), ...(headVersionId ? { headVersionId } : {}) };
}
