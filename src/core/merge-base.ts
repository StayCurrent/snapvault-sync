import type { MobileVaultBackend } from "../platform/mobile-vault";

export const MERGE_BASE_MAX_BYTES = 2 * 1024 * 1024;
const MERGE_BASE_ROOT = ".snapvault-sync-local/merge-base";
const HASH = /^[0-9a-f]{64}$/;

/** Local-only plaintext base cache used for conservative automatic text merges. */
export interface MergeBaseStore {
  has(hash: string): Promise<boolean>;
  load(hash: string): Promise<Uint8Array | null>;
  save(hash: string, data: Uint8Array): Promise<void>;
  /** Remove cached bases that are no longer part of the current synced manifest. */
  prune(keep: ReadonlySet<string>): Promise<void>;
}

export class MemoryMergeBaseStore implements MergeBaseStore {
  private readonly bases = new Map<string, Uint8Array>();
  async has(hash: string): Promise<boolean> { return this.bases.has(hash); }
  async load(hash: string): Promise<Uint8Array | null> { const value = this.bases.get(hash); return value ? value.slice() : null; }
  async save(hash: string, data: Uint8Array): Promise<void> { if (HASH.test(hash) && data.byteLength <= MERGE_BASE_MAX_BYTES) this.bases.set(hash, data.slice()); }
  async prune(keep: ReadonlySet<string>): Promise<void> { for (const hash of [...this.bases.keys()]) if (!keep.has(hash)) this.bases.delete(hash); }
}

/** Cached text lives only in the local hidden transaction area and never syncs. */
export class VaultMergeBaseStore implements MergeBaseStore {
  constructor(private readonly backend: MobileVaultBackend, private readonly maxBytes = MERGE_BASE_MAX_BYTES) {}
  private path(hash: string): string {
    if (!HASH.test(hash)) throw new Error("Invalid merge-base hash");
    return `${MERGE_BASE_ROOT}/${hash}.base`;
  }
  async has(hash: string): Promise<boolean> { return this.backend.exists(this.path(hash)); }
  async load(hash: string): Promise<Uint8Array | null> {
    const path = this.path(hash); if (!(await this.backend.exists(path))) return null;
    const data = await this.backend.readBinary(path);
    return data.byteLength <= this.maxBytes ? data : null;
  }
  async save(hash: string, data: Uint8Array): Promise<void> {
    if (data.byteLength > this.maxBytes) return;
    await this.backend.ensureFolder(MERGE_BASE_ROOT);
    await this.backend.writeBinary(this.path(hash), data);
  }
  async prune(keep: ReadonlySet<string>): Promise<void> {
    const files = await this.backend.listAllFiles(MERGE_BASE_ROOT);
    for (const file of files) {
      const match = file.match(/(?:^|\/)([0-9a-f]{64})\.base$/);
      if (match && !keep.has(match[1]!)) await this.backend.remove(file);
    }
  }
}
