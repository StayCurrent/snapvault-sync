import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import type { SyncBaseline, SyncEntry, SyncStrategy } from "./sync-plan";
import { planSync } from "./sync-plan";
import type { MobileVaultBackend, MobileVaultFile } from "../platform/mobile-vault";
import { scanMobileVaultWithFilter } from "../platform/mobile-vault";
import { TransferScheduler } from "./transfer-scheduler";
import { createSyncManifest, type SyncManifest, type SyncTombstone } from "./sync-protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./sync-code";
import { MobileSyncTransaction } from "./mobile-sync-transaction";
import { userError } from "../i18n/errors";
import type { SyncProgress } from "./sync-progress";
import { activeBaselineEntries, compileSyncFilter, defaultSyncFilterSettings, nextFilteredBaseline, type SyncFilterSettings } from "./sync-filter";

export interface MobileOssSyncInput {
  backend: MobileVaultBackend;
  repo: OssEncryptedRepository;
  key: Uint8Array;
  deviceId: string;
  strategy: SyncStrategy;
  baseline: SyncBaseline;
  /** Opt-in safe .obsidian subset. Defaults to off. */
  includeConfig?: boolean;
  /** Local-only content type/size/name filtering; defaults preserve all ordinary files. */
  filter?: SyncFilterSettings;
  signal?: AbortSignal;
  /** 提交前复核设备仍在授权列表；在途被移除则拒绝发布并回滚。 */
  assertCommitAllowed?: () => Promise<void>;
  now?: Date;
  platform?: "desktop" | "mobile";
  onProgress?: (progress: SyncProgress) => void;
}
export interface MobileOssSyncResult { manifest: SyncManifest; uploaded: number; downloaded: number; deletedLocal: number; deletedRemote: number; conflictCopies: string[]; baselineEntries: Record<string, { hash: string; size: number; dormant?: boolean }>; }

/** 冲突文件名的安全生成；移动端无 Node path，使用纯字符串 POSIX 规则。 */
function conflictPath(original: string, now: Date, deviceId: string, existing: Set<string>): string {
  const slash = original.lastIndexOf("/"); const dir = slash >= 0 ? original.slice(0, slash + 1) : "";
  const name = slash >= 0 ? original.slice(slash + 1) : original; const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name; const ext = dot > 0 ? name.slice(dot) : "";
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const device = deviceId.replace(/^device-/, "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "device";
  let candidate = `${dir}${stem}.sync-conflict-${stamp}-${device}${ext}`; let n = 2;
  while (existing.has(candidate)) candidate = `${dir}${stem}.sync-conflict-${stamp}-${device}-${n++}${ext}`;
  return candidate;
}

/**
 * 移动端 OSS 手动同步执行器（纯 Web 路径）。
 * 上传先并发发生在未引用密文对象；恢复区先写入；Vault 变更在内存备份保护下顺序 apply。
 * 任何失败/取消会从内存原内容回滚，再抛错；不发布 head。注意：该版本尚无持久化移动端事务，
 * 进程在被系统杀死时必须依赖下次预检重新收敛，不能当作与桌面 journal 同等强度的崩溃恢复。
 */
export async function executeMobileOssSync(input: MobileOssSyncInput): Promise<MobileOssSyncResult> {
  const now = input.now ?? new Date(); input.signal?.throwIfAborted();
  const includeConfig = input.includeConfig === true;
  const filter = compileSyncFilter(input.filter ?? defaultSyncFilterSettings(), includeConfig);
  const scanned = await scanMobileVaultWithFilter(input.backend, input.signal, includeConfig, filter.settings);
  const local = scanned.files;
  const localSizes = new Map(scanned.candidates.map((candidate) => [candidate.path, candidate.size]));
  const head = await input.repo.readMainHead(input.key);
  const allRemote = head?.entries ?? [];
  const remote = allRemote.filter((entry) => filter.evaluate(entry.path, entry.size).included);
  // 手机在每次手动同步开始时清理超过 7 天的共享恢复区项目。
  await input.repo.purgeRecovery(input.key, now);
  const localEntries: SyncEntry[] = local.map(({ objectDigest, ...entry }) => entry);
  const baseline: SyncBaseline = { entries: activeBaselineEntries(input.baseline.entries, filter, localSizes, new Map(remote.map((entry) => [entry.path, entry.size]))) };
  const plan = planSync(input.strategy, localEntries, remote, baseline);
  const localMap = new Map(local.map((entry) => [entry.path, entry]));
  const remoteMap = new Map(remote.map((entry) => [entry.path, entry]));
  // Keep opt-out config entries dormant in the next head; never plan or delete them.
  const desiredRemote = new Map([...remoteMap.values(), ...allRemote.filter((entry) => !filter.evaluate(entry.path, entry.size).included)].map((entry) => [entry.path, entry]));
  const tombstones: Record<string, SyncTombstone> = { ...(head?.tombstones ?? {}) };
  const transaction = new MobileSyncTransaction(input.backend, input.signal, includeConfig);
  const conflictCopies: string[] = []; const uploaded = new Set<string>(); const downloaded = new Set<string>(); let deletedLocal = 0; let deletedRemote = 0;
  const recover = async (path: string, data: Uint8Array, reason: string): Promise<void> => { await input.repo.putRecovery(input.key, { originalPath: path, reason, deviceId: input.deviceId, data, now }); };
  const uploadTask = async (localEntry: MobileVaultFile, signal?: AbortSignal): Promise<[string, SyncEntry]> => {
    signal?.throwIfAborted(); const data = await input.backend.readBinary(localEntry.path);
    if (toHex(sha256(data)) !== localEntry.hash) throw userError("file.mobileChanged", { path: localEntry.path });
    const blob = await input.repo.putBlob(input.key, data); return [localEntry.path, { path: localEntry.path, hash: blob.hash, size: data.byteLength, objectDigest: blob.objectDigest }];
  };
  const uploadPaths = new Set(plan.actions.filter((a) => localMap.has(a.path) && (a.kind === "upload" || a.kind === "conflict")).map((a) => a.path));
  const uploads = new Map<string, SyncEntry>();
  if (uploadPaths.size) {
    const scheduler = new TransferScheduler({ platform: input.platform ?? "mobile" });
    const totalBytes = [...uploadPaths].reduce((sum, p) => sum + (localMap.get(p)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    input.onProgress?.({ phase: "uploading", completed: 0, total: uploadPaths.size, bytes: 0, totalBytes });
    const tasks = [...uploadPaths].map((p) => async (signal: AbortSignal) => { const result = await uploadTask(localMap.get(p)!, signal); completed += 1; bytes += result[1].size ?? 0; input.onProgress?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); return result; });
    for (const [p, entry] of (await scheduler.run(tasks, input.signal)).results) uploads.set(p, entry);
  }
  // 移动端同样并发预取只读密文；内存预算由桌面/移动调度器的平台上限约束。
  const downloads = new Map<string, Uint8Array>();
  const downloadPaths = new Set(plan.actions.filter((a) => remoteMap.has(a.path) && ["upload", "download", "delete-remote", "conflict"].includes(a.kind)).map((a) => a.path));
  if (downloadPaths.size) {
    const downloadScheduler = new TransferScheduler({ platform: input.platform ?? "mobile" });
    const totalBytes = [...downloadPaths].reduce((sum, filePath) => sum + (remoteMap.get(filePath)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    input.onProgress?.({ phase: "downloading", completed: 0, total: downloadPaths.size, bytes: 0, totalBytes });
    const tasks = [...downloadPaths].map((filePath) => async (): Promise<[string, Uint8Array]> => { const data = await input.repo.getBlob(input.key, remoteMap.get(filePath)!.objectDigest!, remoteMap.get(filePath)!.hash); completed += 1; bytes += data.byteLength; input.onProgress?.({ phase: "downloading", completed, total: downloadPaths.size, bytes, totalBytes }); return [filePath, data]; });
    for (const [filePath, data] of (await downloadScheduler.run(tasks, input.signal)).results) downloads.set(filePath, data);
  }
  for (const action of plan.actions) {
      input.signal?.throwIfAborted(); const localEntry = localMap.get(action.path); const remoteEntry = remoteMap.get(action.path);
      if (action.kind === "upload" && localEntry) { if (remoteEntry) await recover(action.path, downloads.get(action.path)!, "overwritten"); desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); delete tombstones[action.path]; continue; }
      if (action.kind === "download" && remoteEntry) { const data = downloads.get(action.path)!; if (localEntry) await recover(action.path, await input.backend.readBinary(action.path), "overwritten"); transaction.stageWrite(action.path, data); desiredRemote.set(action.path, remoteEntry); downloaded.add(action.path); delete tombstones[action.path]; continue; }
      if (action.kind === "delete-local" && localEntry) { const data = await input.backend.readBinary(action.path); await recover(action.path, data, "deleted"); transaction.stageDelete(action.path); desiredRemote.delete(action.path); tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: localEntry.hash }; deletedLocal += 1; continue; }
      if (action.kind === "delete-remote" && remoteEntry) { await recover(action.path, downloads.get(action.path)!, "deleted"); desiredRemote.delete(action.path); tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: remoteEntry.hash }; deletedRemote += 1; continue; }
      if (action.kind === "conflict" && localEntry && remoteEntry) {
        if (action.reason === "delete-vs-modify-local") { desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); delete tombstones[action.path]; continue; }
        const remoteData = downloads.get(action.path)!;
        await recover(action.path, await input.backend.readBinary(action.path), "overwritten"); await recover(action.path, remoteData, "overwritten");
        const copy = conflictPath(action.path, now, input.deviceId, new Set([...localMap.keys(), ...desiredRemote.keys(), ...remoteMap.keys()]));
        transaction.stageWrite(copy, remoteData); desiredRemote.set(action.path, uploads.get(action.path)!); desiredRemote.set(copy, { ...remoteEntry, path: copy }); uploaded.add(action.path); downloaded.add(copy); conflictCopies.push(copy); continue;
      }
      if (action.kind === "conflict" && action.reason === "delete-vs-modify-remote" && remoteEntry && !localEntry) { const data = downloads.get(action.path)!; transaction.stageWrite(action.path, data); downloaded.add(action.path); continue; }
      if (action.reason === "delete-vs-modify-local" && localEntry && !remoteEntry) { desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); continue; }
      throw userError("plan.mobileUnsafeChange", { kind: action.kind, path: action.path });
  }
  const entries = [...desiredRemote.values()].sort((a, b) => a.path.localeCompare(b.path));
  const manifest = createSyncManifest({ vaultId: input.repo.vaultId, generation: (head?.generation ?? 0) + 1, deviceId: input.deviceId, createdAt: now.toISOString(), previousDigest: head?.digest, entries, tombstones });
  // 本地应用完成后通过条件写发布主 head；发布失败/取消会由持久化事务回滚本地。
    await transaction.commit(async () => { input.onProgress?.({ phase: "publishing", completed: 0, total: 1, bytes: 0, totalBytes: 0 }); input.signal?.throwIfAborted(); await input.assertCommitAllowed?.(); input.signal?.throwIfAborted(); await input.repo.publishMainHead(input.key, manifest); });
  input.onProgress?.({ phase: "done", completed: 1, total: 1, bytes: 0, totalBytes: 0 });
  return { manifest, uploaded: uploaded.size, downloaded: downloaded.size, deletedLocal, deletedRemote, conflictCopies, baselineEntries: nextFilteredBaseline(input.baseline.entries, manifest.entries, filter, localSizes) };
}
