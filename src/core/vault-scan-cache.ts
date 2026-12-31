/**
 * Ephemeral content-hash cache keyed by path plus file metadata.
 *
 * A sync preview and its execution run minutes apart on mobile. Reading and
 * hashing every file twice makes even a one-file sync slow, especially when
 * the vault contains many unchanged attachments. The cache is deliberately
 * conservative: it is used only when size, mtime and ctime all still match.
 * If metadata is unavailable, the file is hashed normally.
 */
export interface VaultScanStamp {
  size: number;
  mtimeMs?: number;
  ctimeMs?: number;
}

export interface VaultScanCacheRecord {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  hash: string;
}

export type SerializedVaultScanCache = Array<[string, number, number, number, string]>;

const HASH = /^[0-9a-f]{64}$/;
const MAX_ENTRIES = 50000;

function validTime(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validOptionalTime(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function validPath(value: unknown): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= 4096
    && !value.includes("\0")
    && !value.includes("\\")
    && !value.startsWith("/")
    && !value.split("/").some((part) => part === "" || part === "." || part === "..");
}

export class VaultScanCache {
  private readonly entries = new Map<string, VaultScanCacheRecord>();

  get size(): number {
    return this.entries.size;
  }

  get(path: string, stamp: VaultScanStamp): string | undefined {
    if (!validTime(stamp.mtimeMs) || !Number.isFinite(stamp.size) || stamp.size < 0) return undefined;
    const entry = this.entries.get(path);
    if (!entry) return undefined;
    if (entry.size !== stamp.size) return undefined;
    if (entry.mtimeMs !== stamp.mtimeMs) return undefined;
    if (entry.ctimeMs !== validOptionalTime(stamp.ctimeMs)) return undefined;
    return entry.hash;
  }

  set(path: string, stamp: VaultScanStamp, hash: string): void {
    if (!validPath(path) || !HASH.test(hash)) return;
    if (!validTime(stamp.mtimeMs) || !Number.isFinite(stamp.size) || stamp.size < 0) return;
    if (!this.entries.has(path) && this.entries.size >= MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(path, {
      size: stamp.size,
      mtimeMs: stamp.mtimeMs,
      ctimeMs: validOptionalTime(stamp.ctimeMs),
      hash,
    });
  }

  invalidate(path: string): void {
    this.entries.delete(path);
  }

  prune(paths: Iterable<string>): void {
    const keep = new Set(paths);
    for (const path of this.entries.keys()) {
      if (!keep.has(path)) this.entries.delete(path);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  toJSON(): SerializedVaultScanCache {
    return [...this.entries.entries()].map(([path, entry]) => [
      path, entry.size, entry.mtimeMs, entry.ctimeMs, entry.hash,
    ]);
  }

  load(value: unknown): void {
    this.entries.clear();
    if (!Array.isArray(value)) return;
    for (const raw of value) {
      if (!Array.isArray(raw) || raw.length !== 5) continue;
      const [path, size, mtimeMs, ctimeMs, hash] = raw as unknown[];
      if (!validPath(path) || !HASH.test(hash as string)) continue;
      if (typeof size !== "number" || !Number.isFinite(size) || size < 0) continue;
      if (!validTime(mtimeMs as number)) continue;
      if (typeof ctimeMs !== "number" || !Number.isFinite(ctimeMs) || ctimeMs < 0) continue;
      this.entries.set(path, { size: size as number, mtimeMs: mtimeMs as number, ctimeMs, hash: hash as string });
      if (this.entries.size >= MAX_ENTRIES) break;
    }
  }
}
