import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./sync-code";
import type { SyncEntry } from "./sync-plan";
import { CONFIG_FOLDER, isSyncCandidatePath } from "./sync-scope";
export { isSyncCandidatePath } from "./sync-scope";
import { compileSyncFilter, defaultSyncFilterSettings, type SyncFilterCandidate, type SyncFilterSettings } from "./sync-filter";
import type { VaultScanCache, VaultScanStamp } from "./vault-scan-cache";
import { mapInBatches } from "./bounded";

export type SyncFileKind = "note" | "attachment";
const NOTE_EXTENSIONS = new Set([".md", ".canvas"]);
const LOCAL_METADATA_BATCH = 8;
const LOCAL_SMALL_HASH_BATCH = 4;
const LOCAL_SMALL_HASH_LIMIT = 512 * 1024;

function usableIndexStamp(stamp: VaultScanStamp | undefined): stamp is VaultScanStamp {
  return stamp !== undefined && Number.isFinite(stamp.size) && stamp.size >= 0 && typeof stamp.mtimeMs === "number" && Number.isFinite(stamp.mtimeMs) && (stamp.ctimeMs === undefined || (typeof stamp.ctimeMs === "number" && Number.isFinite(stamp.ctimeMs) && stamp.ctimeMs >= 0));
}

export function classifySyncFile(relativePath: string): SyncFileKind {
  return NOTE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase()) ? "note" : "attachment";
}

export interface ScannedSyncFile extends SyncEntry {
  mtimeMs: number;
  kind: SyncFileKind;
}

export async function hashFileBytes(root: string, relativePath: string, signal?: AbortSignal): Promise<Uint8Array> {
  if (!isSyncCandidatePath(relativePath)) throw new Error(`Invalid sync path: ${relativePath}`);
  signal?.throwIfAborted();
  const absolute = path.join(root, ...relativePath.split("/"));
  return new Uint8Array(await fs.readFile(absolute, { signal }));
}

/**
 * Desktop-only scanner for notes and attachments. It never follows symlinks
 * and skips every dot-prefixed file/directory (including .obsidian/.trash/.git).
 */
export async function scanSyncVaultWithFilter(root: string, signal?: AbortSignal, includeConfig = false, filterSettings: SyncFilterSettings = defaultSyncFilterSettings(), cache?: VaultScanCache, fileIndex?: () => ReadonlyMap<string, VaultScanStamp>): Promise<{ files: ScannedSyncFile[]; candidates: SyncFilterCandidate[] }> {
  const indexed = fileIndex?.();
  const filter = compileSyncFilter(filterSettings, includeConfig);
  type FileEntry = { absolute: string; relative: string };
  const queue: Array<{ directory: string; relativeDir: string }> = [{ directory: root, relativeDir: "" }];
  const files: FileEntry[] = [];
  let cursor = 0;
  while (cursor < queue.length) {
    signal?.throwIfAborted();
    const batch = queue.slice(cursor, cursor + 8); cursor += batch.length;
    const listings = await Promise.all(batch.map(async (dir) => {
      const entries = await fs.readdir(dir.directory, { withFileTypes: true });
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return { dir, entries };
    }));
    for (const { dir, entries } of listings) {
      for (const entry of entries) {
        signal?.throwIfAborted();
        if (entry.isSymbolicLink()) continue;
        const relative = dir.relativeDir ? `${dir.relativeDir}/${entry.name}` : entry.name;
        const absolute = path.join(dir.directory, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules") continue;
          if (entry.name.startsWith(".") && !(includeConfig && dir.relativeDir === "" && entry.name === CONFIG_FOLDER)) continue;
          if (includeConfig && dir.relativeDir === CONFIG_FOLDER && ["plugins", "cache", "workspaces"].includes(entry.name)) continue;
          queue.push({ directory: absolute, relativeDir: relative });
        } else if (entry.isFile()) {
          if (!isSyncCandidatePath(relative, false) && !isCandidateConfig(relative)) continue;
          files.push({ absolute, relative });
        }
      }
    }
  }
  files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
  const prepared = await mapInBatches(files, LOCAL_METADATA_BATCH, async (file) => {
    signal?.throwIfAborted();
    let stamp = indexed?.get(file.relative);
    if (!usableIndexStamp(stamp)) {
      const stat = await fs.stat(file.absolute);
      stamp = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
    }
    return { file, stamp, kind: classifySyncFile(file.relative) };
  });
  const candidates: SyncFilterCandidate[] = prepared.map(({ file, stamp }) => ({ path: file.relative, size: stamp.size }));
  const output: Array<ScannedSyncFile | undefined> = new Array(prepared.length);
  type Pending = (typeof prepared)[number] & { index: number };
  const pendingSmall: Pending[] = []; const pendingLarge: Pending[] = [];
  for (let index = 0; index < prepared.length; index += 1) {
    const item = prepared[index]!;
    if (!filter.evaluate(item.file.relative, item.stamp.size).included) continue;
    const hash = cache?.get(item.file.relative, item.stamp);
    if (hash) {
      output[index] = { path: item.file.relative, hash, size: item.stamp.size, mtimeMs: item.stamp.mtimeMs ?? 0, kind: item.kind };
      continue;
    }
    const pending = { ...item, index };
    if (item.stamp.size <= LOCAL_SMALL_HASH_LIMIT) pendingSmall.push(pending); else pendingLarge.push(pending);
  }
  const hashPending = async (item: Pending): Promise<void> => {
    signal?.throwIfAborted();
    const data = await fs.readFile(item.file.absolute, { signal });
    const hash = toHex(sha256(new Uint8Array(data)));
    cache?.set(item.file.relative, item.stamp, hash);
    output[item.index] = { path: item.file.relative, hash, size: item.stamp.size, mtimeMs: item.stamp.mtimeMs ?? 0, kind: item.kind };
  };
  await mapInBatches(pendingSmall, LOCAL_SMALL_HASH_BATCH, hashPending);
  for (const item of pendingLarge) await hashPending(item);
  cache?.prune(candidates.map((candidate) => candidate.path));
  return { files: output.filter((entry): entry is ScannedSyncFile => entry !== undefined), candidates };
}
function isCandidateConfig(path: string): boolean { return path === CONFIG_FOLDER || path.startsWith(`${CONFIG_FOLDER}/`); }

export async function scanSyncVault(root: string, signal?: AbortSignal, includeConfig = false, filterSettings?: SyncFilterSettings, cache?: VaultScanCache): Promise<ScannedSyncFile[]> {
  return (await scanSyncVaultWithFilter(root, signal, includeConfig, filterSettings ?? defaultSyncFilterSettings(), cache)).files;
}

/** Metadata-only listing for live filter trial; no file content is read or hashed. */
export async function collectSyncVaultCandidates(root: string, signal?: AbortSignal): Promise<SyncFilterCandidate[]> {
  const candidates: SyncFilterCandidate[] = [];
  async function walk(directory: string, relativeDir: string, insideConfig: boolean): Promise<void> {
    signal?.throwIfAborted();
    const entries = await fs.readdir(directory, { withFileTypes: true }); entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      signal?.throwIfAborted(); if (entry.isSymbolicLink()) continue;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name; const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        if (insideConfig && ["plugins", "cache", "workspaces"].includes(entry.name)) continue;
        if (entry.name.startsWith(".") && relative !== CONFIG_FOLDER) continue;
        await walk(absolute, relative, insideConfig || relative === CONFIG_FOLDER);
      } else if (entry.isFile()) {
        if (!isSyncCandidatePath(relative, false) && !(relative === CONFIG_FOLDER || relative.startsWith(`${CONFIG_FOLDER}/`))) continue;
        const stat = await fs.stat(absolute); candidates.push({ path: relative, size: stat.size });
      }
    }
  }
  await walk(root, "", false); return candidates;
}

/** Desktop staging helper: write a complete candidate outside the vault first. */
export async function writeFileAtomic(file: string, data: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.sync-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
