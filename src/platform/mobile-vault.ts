import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "../core/sync-code";
import type { SyncEntry } from "../core/sync-plan";
import type { SyncPlatform } from "../core/transfer-scheduler";
import { userError } from "../i18n/errors";
import { isSyncCandidatePath } from "../core/sync-scope";
export { isSyncCandidatePath } from "../core/sync-scope";
import { compileSyncFilter, defaultSyncFilterSettings, type SyncFilterCandidate, type SyncFilterSettings } from "../core/sync-filter";
import type { VaultScanCache, VaultScanStamp } from "../core/vault-scan-cache";
import { mapInBatches } from "../core/bounded";

/** 移动端 Vault 的最小抽象：路径始终为 Vault 相对 POSIX 路径，不需要 Node fs 或绝对路径。 */
export interface MobileVaultFileStat {
  size: number;
  mtimeMs?: number;
  ctimeMs?: number;
}
export interface MobileVaultBackend {
  listFiles(): Promise<string[]>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;
  exists(path: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  ensureFolder(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  /** 列出指定隐藏/普通目录下所有文件（Vault 相对路径），用于移动端事务恢复。 */
  listAllFiles(prefix: string): Promise<string[]>;
  removeFolder(path: string): Promise<void>;
  /** Optional metadata fast path; avoids reading an oversized file just to know its size. */
  sizeOf?(path: string): Promise<number>;
  /** Optional metadata fast path for hash reuse. Missing metadata falls back to reading the file. */
  fileStat?(path: string): Promise<MobileVaultFileStat>;
  /** Host-maintained metadata for ordinary files. Missing/invalid entries still use fileStat. */
  fileIndex?(): ReadonlyMap<string, VaultScanStamp>;
}
export interface MobileVaultFile extends SyncEntry { mtimeMs: number; kind: "note" | "attachment"; }

/** 在桌面 Node 与移动 WebView 都兼容的扫描：只算哈希/大小，不依赖 node:path/fs。 */
const MOBILE_STAT_BATCH = 8;
const MOBILE_SMALL_HASH_BATCH = 4;
const MOBILE_SMALL_HASH_LIMIT = 512 * 1024;

function usableIndexStamp(stamp: VaultScanStamp | undefined): stamp is VaultScanStamp {
  return stamp !== undefined && Number.isFinite(stamp.size) && stamp.size >= 0 && typeof stamp.mtimeMs === "number" && Number.isFinite(stamp.mtimeMs) && (stamp.ctimeMs === undefined || (typeof stamp.ctimeMs === "number" && Number.isFinite(stamp.ctimeMs) && stamp.ctimeMs >= 0));
}

export async function scanMobileVaultWithFilter(backend: MobileVaultBackend, signal?: AbortSignal, includeConfig = false, filterSettings: SyncFilterSettings = defaultSyncFilterSettings(), cache?: VaultScanCache): Promise<{ files: MobileVaultFile[]; candidates: SyncFilterCandidate[] }> {
  const filter = compileSyncFilter(filterSettings, includeConfig);
  const listed = (await backend.listFiles()).sort().filter((file) => !file.startsWith(".snapvault-sync-local/") && (isSyncCandidatePath(file, false) || file === ".obsidian" || file.startsWith(".obsidian/")));
  const candidates: SyncFilterCandidate[] = [];
  const output: Array<MobileVaultFile | undefined> = new Array(listed.length);
  const kindOf = (file: string): MobileVaultFile["kind"] => { const extension = file.includes(".") ? file.slice(file.lastIndexOf(".")).toLowerCase() : ""; return extension === ".md" || extension === ".canvas" ? "note" : "attachment"; };
  const fileStat = backend.fileStat ? backend.fileStat.bind(backend) : undefined;
  if (!fileStat) {
    // Non-Obsidian backends may expose only reading APIs; keep that path sequential.
    for (let index = 0; index < listed.length; index += 1) {
      const file = listed[index]!; signal?.throwIfAborted();
      let preloaded: Uint8Array | undefined; let size: number;
      if (backend.sizeOf) size = await backend.sizeOf(file);
      else { preloaded = await backend.readBinary(file); size = preloaded.byteLength; }
      candidates.push({ path: file, size });
      if (!filter.evaluate(file, size).included) continue;
      const data = preloaded ?? await backend.readBinary(file); signal?.throwIfAborted();
      output[index] = { path: file, hash: toHex(sha256(data)), size, mtimeMs: 0, kind: kindOf(file) };
    }
    cache?.prune(candidates.map((candidate) => candidate.path));
    return { files: output.filter((entry): entry is MobileVaultFile => entry !== undefined), candidates };
  }
  const indexed = backend.fileIndex?.();
  const metadataByPath = new Map<string, MobileVaultFileStat>();
  if (indexed) for (const file of listed) {
    const stamp = indexed.get(file);
    if (usableIndexStamp(stamp)) metadataByPath.set(file, stamp);
  }
  const missingMetadata = listed.filter((file) => !metadataByPath.has(file));
  if (missingMetadata.length) {
    const fetched = await mapInBatches(missingMetadata, MOBILE_STAT_BATCH, async (file) => {
      signal?.throwIfAborted();
      return { file, stat: await fileStat(file) };
    });
    for (const item of fetched) metadataByPath.set(item.file, item.stat);
  }
  const metadata = listed.map((file) => {
    const stat = metadataByPath.get(file); if (!stat) throw new Error(`Missing file metadata: ${file}`);
    return { file, stat };
  });
  const pendingSmall: Array<{ index: number; file: string; stat: MobileVaultFileStat; kind: MobileVaultFile["kind"] }> = [];
  const pendingLarge: typeof pendingSmall = [];
  for (let index = 0; index < metadata.length; index += 1) {
    const { file, stat } = metadata[index]!; candidates.push({ path: file, size: stat.size });
    if (!filter.evaluate(file, stat.size).included) continue;
    const kind = kindOf(file);
    const hash = cache?.get(file, stat);
    if (hash) { output[index] = { path: file, hash, size: stat.size, mtimeMs: stat.mtimeMs ?? 0, kind }; continue; }
    const item = { index, file, stat, kind };
    if (stat.size <= MOBILE_SMALL_HASH_LIMIT) pendingSmall.push(item); else pendingLarge.push(item);
  }
  const hashPending = async (item: (typeof pendingSmall)[number]): Promise<void> => {
    signal?.throwIfAborted();
    const data = await backend.readBinary(item.file); signal?.throwIfAborted();
    const hash = toHex(sha256(data)); cache?.set(item.file, item.stat, hash);
    output[item.index] = { path: item.file, hash, size: item.stat.size, mtimeMs: item.stat.mtimeMs ?? 0, kind: item.kind };
  };
  await mapInBatches(pendingSmall, MOBILE_SMALL_HASH_BATCH, hashPending);
  for (const item of pendingLarge) await hashPending(item);
  cache?.prune(candidates.map((candidate) => candidate.path));
  return { files: output.filter((entry): entry is MobileVaultFile => entry !== undefined), candidates };
}

/** Metadata-only listing for the settings-page trial calculation; never hashes or reads included file bodies. */
export async function collectMobileSyncCandidates(backend: MobileVaultBackend, signal?: AbortSignal): Promise<SyncFilterCandidate[]> {
  const candidates: SyncFilterCandidate[] = [];
  for (const file of (await backend.listFiles()).sort()) {
    signal?.throwIfAborted();
    if (file.startsWith(".snapvault-sync-local/")) continue;
    if (!isSyncCandidatePath(file, false) && file !== ".obsidian" && !file.startsWith(".obsidian/")) continue;
    const size = backend.sizeOf ? await backend.sizeOf(file) : (await backend.readBinary(file)).byteLength;
    candidates.push({ path: file, size });
  }
  return candidates;
}

export async function scanMobileVault(backend: MobileVaultBackend, signal?: AbortSignal, includeConfig = false, filterSettings?: SyncFilterSettings, cache?: VaultScanCache): Promise<MobileVaultFile[]> {
  return (await scanMobileVaultWithFilter(backend, signal, includeConfig, filterSettings ?? defaultSyncFilterSettings(), cache)).files;
}

/**
 * 移动端单文件安全写入层：先写隐藏暂存文件并回读校验，再重命名到最终路径。
 * 不覆盖现有笔记由调用方预检保证；本层用于下载远端变更和用户确认后的恢复。
 */
export async function writeMobileVaultFile(backend: MobileVaultBackend, relativePath: string, data: Uint8Array, signal?: AbortSignal, includeConfig = false): Promise<void> {
  signal?.throwIfAborted();
  if (!isSyncCandidatePath(relativePath, includeConfig)) throw userError("path.unsafeMobile", { path: relativePath });
  const parent = relativePath.includes("/") ? relativePath.slice(0, relativePath.lastIndexOf("/")) : "";
  if (parent) await backend.ensureFolder(parent);
  const temp = `${parent ? parent + "/" : ""}.snapvault-sync-${toHex(sha256(data)).slice(0, 16)}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  await backend.writeBinary(temp, data);
  const readback = await backend.readBinary(temp);
  if (toHex(sha256(readback)) !== toHex(sha256(data))) { await backend.remove(temp); throw userError("mobile.stagingHash"); }
  signal?.throwIfAborted();
  // Obsidian DataAdapter 的 rename 在目标存在时行为因平台而异；先确认没有活文件被覆盖。
  if (await backend.exists(relativePath)) { await backend.remove(temp); throw userError("mobile.targetExists"); }
  try { await backend.rename(temp, relativePath); }
  catch (error) {
    // Some Obsidian mobile adapters cannot rename a hidden staging file into its final folder
    // and report a misleading "parent folder doesn't exist". The final file is known absent and
    // the parent was created above, so write it directly and remove the verified temporary file.
    if (!(await backend.exists(relativePath))) { await backend.writeBinary(relativePath, data); await backend.remove(temp); }
    else throw error;
  }
}
export type MobilePlatform = SyncPlatform;
