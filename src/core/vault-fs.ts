import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./sync-code";
import type { SyncEntry } from "./sync-plan";
import { CONFIG_FOLDER, isSyncCandidatePath } from "./sync-scope";
export { isSyncCandidatePath } from "./sync-scope";
import { compileSyncFilter, defaultSyncFilterSettings, type SyncFilterCandidate, type SyncFilterSettings } from "./sync-filter";
import type { VaultScanCache } from "./vault-scan-cache";

export type SyncFileKind = "note" | "attachment";
const NOTE_EXTENSIONS = new Set([".md", ".canvas"]);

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
export async function scanSyncVaultWithFilter(root: string, signal?: AbortSignal, includeConfig = false, filterSettings: SyncFilterSettings = defaultSyncFilterSettings(), cache?: VaultScanCache): Promise<{ files: ScannedSyncFile[]; candidates: SyncFilterCandidate[] }> {
  const output: ScannedSyncFile[] = [];
  const candidates: SyncFilterCandidate[] = [];
  const filter = compileSyncFilter(filterSettings, includeConfig);
  async function walk(directory: string, relativeDir: string): Promise<void> {
    signal?.throwIfAborted();
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        if (entry.name.startsWith(".") && !(includeConfig && relativeDir === "" && entry.name === CONFIG_FOLDER)) continue;
        if (includeConfig && relativeDir === CONFIG_FOLDER && ["plugins", "cache", "workspaces"].includes(entry.name)) continue;
        await walk(absolute, relative);
      } else if (entry.isFile()) {
        if (!isSyncCandidatePath(relative, false) && !isCandidateConfig(relative)) continue;
        const stat = await fs.stat(absolute);
        candidates.push({ path: relative, size: stat.size });
        if (!filter.evaluate(relative, stat.size).included) continue;
        const stamp = { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
        let hash = cache?.get(relative, stamp);
        if (!hash) {
          const data = await fs.readFile(absolute, { signal });
          hash = toHex(sha256(new Uint8Array(data)));
          cache?.set(relative, stamp, hash);
        }
        output.push({ path: relative, hash, size: stat.size, mtimeMs: stat.mtimeMs, kind: classifySyncFile(relative) });
      }
    }
  }
  await walk(root, "");
  cache?.prune(candidates.map((candidate) => candidate.path));
  return { files: output.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0), candidates };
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
