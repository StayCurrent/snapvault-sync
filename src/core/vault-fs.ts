import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "./sync-code";
import type { SyncEntry } from "./sync-plan";

export type SyncFileKind = "note" | "attachment";
const NOTE_EXTENSIONS = new Set([".md", ".canvas"]);

export function classifySyncFile(relativePath: string): SyncFileKind {
  return NOTE_EXTENSIONS.has(path.posix.extname(relativePath).toLowerCase()) ? "note" : "attachment";
}

/** All sync candidates are ordinary vault files. Configuration, caches and hidden entries are excluded. */
export function isSyncCandidatePath(relativePath: string): boolean {
  if (!relativePath || relativePath.includes("\\") || relativePath.startsWith("/") || relativePath.endsWith("/")) return false;
  const parts = relativePath.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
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
export async function scanSyncVault(root: string, signal?: AbortSignal): Promise<ScannedSyncFile[]> {
  const output: ScannedSyncFile[] = [];
  async function walk(directory: string, relativeDir: string): Promise<void> {
    signal?.throwIfAborted();
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute, relative);
      } else if (entry.isFile()) {
        if (!isSyncCandidatePath(relative)) continue;
        const [data, stat] = await Promise.all([fs.readFile(absolute, { signal }), fs.stat(absolute)]);
        output.push({ path: relative, hash: toHex(sha256(new Uint8Array(data))), size: data.byteLength, mtimeMs: stat.mtimeMs, kind: classifySyncFile(relative) });
      }
    }
  }
  await walk(root, "");
  return output.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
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
