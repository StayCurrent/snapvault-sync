import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import type { SyncAction, SyncBaseline, SyncEntry, SyncStrategy } from "./sync-plan";
import { planSync } from "./sync-plan";
import type { MobileVaultBackend, MobileVaultFile } from "../platform/mobile-vault";
import { scanMobileVaultWithFilter } from "../platform/mobile-vault";
import { recommendedConcurrency, TransferScheduler } from "./transfer-scheduler";
import { createSyncManifest, syncContentEqual, type SyncManifest, type SyncTombstone } from "./sync-protocol";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./sync-code";
import { MobileSyncTransaction } from "./mobile-sync-transaction";
import { userError } from "../i18n/errors";
import type { SyncProgress } from "./sync-progress";
import { activeBaselineEntries, compileSyncFilter, defaultSyncFilterSettings, nextFilteredBaseline, type SyncFilterSettings } from "./sync-filter";
import { withProgressRate } from "./sync-rate";
import { tryAutoMergeText, updateMergeBases } from "./auto-merge";
import type { MergeBaseStore } from "./merge-base";
import type { VaultScanCache } from "./vault-scan-cache";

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
  /** Local-only text base cache for conservative automatic three-way merges. */
  mergeBaseStore?: MergeBaseStore;
  now?: Date;
  platform?: "desktop" | "mobile";
  onProgress?: (progress: SyncProgress) => void;
  /** Shared preview/execution hash cache; metadata unchanged files are not read again. */
  scanCache?: VaultScanCache;
}
export interface MobileOssSyncResult { manifest: SyncManifest; uploaded: number; downloaded: number; deletedLocal: number; deletedRemote: number; conflictCopies: string[]; baselineEntries: Record<string, { hash: string; size: number; dormant?: boolean }>; headVersionId?: string; }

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
  await MobileSyncTransaction.recoverPending(input.backend);
  await input.repo.purgeExpiredDownloadParts();
  const report = withProgressRate(input.onProgress);
  const includeConfig = input.includeConfig === true;
  const filter = compileSyncFilter(input.filter ?? defaultSyncFilterSettings(), includeConfig);
  const [scanned, headMeta] = await Promise.all([
    scanMobileVaultWithFilter(input.backend, input.signal, includeConfig, filter.settings, input.scanCache),
    input.repo.readMainHeadWithMeta(input.key),
    // 手机在每次手动同步开始时清理超过 7 天的共享恢复区项目。
    input.repo.purgeRecovery(input.key, now),
  ]);
  const head = headMeta?.manifest ?? null;
  const local = scanned.files;
  const localSizes = new Map(scanned.candidates.map((candidate) => [candidate.path, candidate.size]));
  const allRemote = head?.entries ?? [];
  const remote = allRemote.filter((entry) => filter.evaluate(entry.path, entry.size).included);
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
  let headVersionId: string | undefined = headMeta?.objectVersionId;
  const recover = async (path: string, data: Uint8Array, reason: string): Promise<void> => { await input.repo.putRecovery(input.key, { originalPath: path, reason, deviceId: input.deviceId, data, now }); };
  const uploadTask = async (localEntry: MobileVaultFile, signal: AbortSignal | undefined, onProgress: (deltaBytes: number) => void): Promise<[string, SyncEntry]> => {
    signal?.throwIfAborted(); const data = await input.backend.readBinary(localEntry.path);
    if (toHex(sha256(data)) !== localEntry.hash) throw userError("file.mobileChanged", { path: localEntry.path });
    const blob = await input.repo.putBlob(input.key, data, { signal, onProgress, fileHash: localEntry.hash }); return [localEntry.path, { path: localEntry.path, hash: blob.hash, size: data.byteLength, objectDigest: blob.objectDigest }];
  };
  const uploadPaths = new Set(plan.actions.filter((a) => localMap.has(a.path) && (a.kind === "upload" || a.kind === "conflict")).map((a) => a.path));
  const uploads = new Map<string, SyncEntry>();
  if (uploadPaths.size) {
    const large = input.repo.largeFileChunkingEnabled && [...uploadPaths].some((filePath) => (localMap.get(filePath)?.size ?? 0) > input.repo.largeFileThresholdBytes);
    const scheduler = new TransferScheduler({ platform: input.platform ?? "mobile", ...(large ? { maximum: 1, initial: 1 } : {}) });
    const totalBytes = [...uploadPaths].reduce((sum, p) => sum + (localMap.get(p)?.size ?? 0), 0); let completed = 0; let bytes = 0;
    report?.({ phase: "uploading", completed: 0, total: uploadPaths.size, bytes: 0, totalBytes });
    const tasks = [...uploadPaths].map((p) => async (signal: AbortSignal) => {
      let sent = 0;
      const result = await uploadTask(localMap.get(p)!, signal, (deltaBytes) => { sent += deltaBytes; bytes += deltaBytes; report?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); });
      if (sent < (result[1].size ?? 0)) { bytes += (result[1].size ?? 0) - sent; sent = result[1].size ?? 0; }
      completed += 1; report?.({ phase: "uploading", completed, total: uploadPaths.size, bytes, totalBytes }); return result;
    });
    for (const [p, entry] of (await scheduler.run(tasks, input.signal)).results) uploads.set(p, entry);
  }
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
    const scheduler = new TransferScheduler({ platform: input.platform ?? "mobile", ...(largest > input.repo.largeFileThresholdBytes ? { maximum: 1, initial: 1 } : {}) });
    await scheduler.run(deleteActions.map((action) => async (signal: AbortSignal): Promise<void> => {
      signal.throwIfAborted();
      const localEntry = localMap.get(action.path); const remoteEntry = remoteMap.get(action.path);
      let data: Uint8Array;
      if (action.kind === "delete-local" && localEntry) {
        data = await input.backend.readBinary(action.path); signal.throwIfAborted();
      } else if (action.kind === "delete-remote" && remoteEntry) {
        data = await input.repo.getBlob(input.key, remoteEntry.objectDigest!, remoteEntry.hash, { signal }); signal.throwIfAborted();
      } else {
        throw userError("plan.mobileUnsafeChange", { kind: action.kind, path: action.path });
      }
      await input.repo.putRecovery(input.key, { originalPath: action.path, reason: "deleted", deviceId: input.deviceId, data, now });
      recoveredBytes += data.byteLength; completed += 1;
      report?.({ phase: "recovering", completed, total: deleteActions.length, bytes: recoveredBytes, totalBytes });
    }), input.signal);
  }
  // 远端密文按动作按需读取；缓存只用于当前动作，避免把整个库的明文预取到内存。
  const downloads = new Map<string, Uint8Array>();
  const downloadPaths = new Set(plan.actions.filter((a) => remoteMap.has(a.path) && (
    a.kind === "upload" || a.kind === "download" || (a.kind === "conflict" && a.reason !== "delete-vs-modify-local")
  )).map((a) => a.path));
  const downloadTotalBytes = [...downloadPaths].reduce((sum, filePath) => sum + (remoteMap.get(filePath)?.size ?? 0), 0);
  let downloadCompleted = 0; let downloadBytes = 0;
  const loadRemote = async (remoteEntry: SyncEntry, signal?: AbortSignal): Promise<Uint8Array> => {
    let sent = 0;
    const data = await input.repo.getBlob(input.key, remoteEntry.objectDigest!, remoteEntry.hash, {
      signal,
      onProgress: (deltaBytes) => { sent += deltaBytes; downloadBytes += deltaBytes; report?.({ phase: "downloading", completed: downloadCompleted, total: downloadPaths.size, bytes: downloadBytes, totalBytes: downloadTotalBytes }); },
    });
    if (sent < data.byteLength) downloadBytes += data.byteLength - sent;
    downloadCompleted += 1;
    report?.({ phase: "downloading", completed: downloadCompleted, total: downloadPaths.size, bytes: downloadBytes, totalBytes: downloadTotalBytes });
    return data;
  };
  const download = async (remoteEntry: SyncEntry): Promise<Uint8Array> => {
    const ready = downloads.get(remoteEntry.path); if (ready) return ready;
    const data = await loadRemote(remoteEntry, input.signal);
    downloads.set(remoteEntry.path, data);
    return data;
  };
  if (downloadPaths.size) report?.({ phase: "downloading", completed: 0, total: downloadPaths.size, bytes: 0, totalBytes: downloadTotalBytes });
  const downloadEntries = [...downloadPaths].map((filePath) => remoteMap.get(filePath)!).filter(Boolean);
  const platform = input.platform ?? "mobile";
  const largeDownload = downloadEntries.some((entry) => entry.size > input.repo.largeFileThresholdBytes);
  const downloadWindow = largeDownload ? 1 : recommendedConcurrency(platform).initial;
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
      const scheduler = new TransferScheduler({ platform, maximum: downloadWindow, initial: downloadWindow });
      await scheduler.run(remoteBatch.map((entry) => async (signal: AbortSignal): Promise<void> => {
        downloads.set(entry.path, await loadRemote(entry, signal));
      }), input.signal);
    }
    for (const action of batch) {
      input.signal?.throwIfAborted(); const localEntry = localMap.get(action.path); const remoteEntry = remoteMap.get(action.path);
      if (action.kind === "upload" && localEntry) { if (remoteEntry) await recover(action.path, await download(remoteEntry), "overwritten"); desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); delete tombstones[action.path]; continue; }
      if (action.kind === "download" && remoteEntry) { const data = await download(remoteEntry); if (localEntry) await recover(action.path, await input.backend.readBinary(action.path), "overwritten"); await transaction.stageWriteFile(action.path, data); downloads.delete(action.path); desiredRemote.set(action.path, remoteEntry); downloaded.add(action.path); delete tombstones[action.path]; continue; }
      if (action.kind === "delete-local" && localEntry) { transaction.stageDelete(action.path); desiredRemote.delete(action.path); if (!tombstones[action.path]) tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: localEntry.hash }; deletedLocal += 1; continue; }
      if (action.kind === "delete-remote" && remoteEntry) { desiredRemote.delete(action.path); tombstones[action.path] = { deletedAt: now.toISOString(), deviceId: input.deviceId, hash: remoteEntry.hash }; deletedRemote += 1; continue; }
      if (action.kind === "conflict" && localEntry && remoteEntry) {
        if (action.reason === "delete-vs-modify-local") { desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); delete tombstones[action.path]; continue; }
        const remoteData = await download(remoteEntry);
        const localData = await input.backend.readBinary(action.path);
        if (action.reason === "both-modified" && input.mergeBaseStore) {
          const baseHash = baseline.entries[action.path]?.hash;
          const merged = await tryAutoMergeText({ path: action.path, baseHash, baseStore: input.mergeBaseStore, localData, remoteData });
          if (merged.status === "merged") {
            await recover(action.path, localData, "overwritten"); await recover(action.path, remoteData, "overwritten");
            const blob = await input.repo.putBlob(input.key, merged.data);
            desiredRemote.set(action.path, { path: action.path, hash: blob.hash, size: merged.data.byteLength, objectDigest: blob.objectDigest });
            await transaction.stageWriteFile(action.path, merged.data);
            uploaded.add(action.path); downloaded.add(action.path); downloads.delete(action.path);
            delete tombstones[action.path];
            continue;
          }
        }
        await recover(action.path, localData, "overwritten"); await recover(action.path, remoteData, "overwritten");
        const copy = conflictPath(action.path, now, input.deviceId, new Set([...localMap.keys(), ...desiredRemote.keys(), ...remoteMap.keys()]));
        await transaction.stageWriteFile(copy, remoteData); downloads.delete(action.path); desiredRemote.set(action.path, uploads.get(action.path)!); desiredRemote.set(copy, { ...remoteEntry, path: copy }); uploaded.add(action.path); downloaded.add(copy); conflictCopies.push(copy); continue;
      }
      if (action.kind === "conflict" && action.reason === "delete-vs-modify-remote" && remoteEntry && !localEntry) { const data = await download(remoteEntry); await transaction.stageWriteFile(action.path, data); downloads.delete(action.path); downloaded.add(action.path); continue; }
      if (action.reason === "delete-vs-modify-local" && localEntry && !remoteEntry) { desiredRemote.set(action.path, uploads.get(action.path)!); uploaded.add(action.path); continue; }
      throw userError("plan.mobileUnsafeChange", { kind: action.kind, path: action.path });
    }
    downloads.clear();
  }
  const entries = [...desiredRemote.values()].sort((a, b) => a.path.localeCompare(b.path));
  const needsPublish = !head || !syncContentEqual(head, { entries, tombstones });
  const manifest: SyncManifest = needsPublish ? createSyncManifest({ vaultId: input.repo.vaultId, generation: (head?.generation ?? 0) + 1, deviceId: input.deviceId, createdAt: now.toISOString(), previousDigest: head?.digest, entries, tombstones }) : head!;
  // 本地应用完成后仅在条目或墓碑实际变化时条件写发布主 head；无改动同步不推进代次。
  await transaction.commit(async () => {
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
    onEnterCommitIntent: () => { input.repo.client.setAbortSignal(undefined); },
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
        try { return await input.backend.readBinary(relativePath); }
        catch { return null; }
      });
    } catch { /* Base cache maintenance must not turn a committed sync into a failure. */ }
  }
  for (const entry of downloadEntries) if (entry.objectDigest) await input.repo.clearDownloadParts(entry.objectDigest, entry.hash);
  report?.({ phase: "done", completed: 1, total: 1, bytes: 0, totalBytes: 0 });
  return { manifest, uploaded: uploaded.size, downloaded: downloaded.size, deletedLocal, deletedRemote, conflictCopies, baselineEntries: nextFilteredBaseline(input.baseline.entries, manifest.entries, filter, localSizes), ...(headVersionId ? { headVersionId } : {}) };
}
