import type { MobileVaultBackend } from "../platform/mobile-vault";

export const DOWNLOAD_PART_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ROOT = ".snapvault-sync-local/download-parts";
const HASH = /^[0-9a-f]{64}$/;

interface DownloadPartMeta {
  format: "snapvault-sync-download-parts-v1";
  objectDigest: string;
  fileHash: string;
  updatedAt: string;
}

/** Local-only plaintext chunks that let an interrupted chunked download resume after a restart. */
export interface BlobDownloadPartStore {
  load(objectDigest: string, fileHash: string, index: number, size: number): Promise<Uint8Array | null>;
  save(objectDigest: string, fileHash: string, index: number, data: Uint8Array): Promise<void>;
  clear(objectDigest: string, fileHash: string): Promise<void>;
  purgeExpired(now?: Date): Promise<void>;
}

export class VaultBlobDownloadPartStore implements BlobDownloadPartStore {
  constructor(private readonly backend: MobileVaultBackend, private readonly ttlMs = DOWNLOAD_PART_TTL_MS) {}
  private folder(objectDigest: string, fileHash: string): string {
    if (!HASH.test(objectDigest) || !HASH.test(fileHash)) throw new Error("Invalid download-part identity");
    return `${ROOT}/${objectDigest}/${fileHash}`;
  }
  private partPath(objectDigest: string, fileHash: string, index: number): string {
    if (!Number.isSafeInteger(index) || index < 0) throw new Error("Invalid download-part index");
    return `${this.folder(objectDigest, fileHash)}/${index}.part`;
  }
  async load(objectDigest: string, fileHash: string, index: number, size: number): Promise<Uint8Array | null> {
    const folder = this.folder(objectDigest, fileHash); const partPath = this.partPath(objectDigest, fileHash, index);
    if (!(await this.backend.exists(partPath))) return null;
    const metaPath = `${folder}/meta.json`;
    if (!(await this.backend.exists(metaPath))) return null;
    let meta: Partial<DownloadPartMeta>;
    try { meta = JSON.parse(new TextDecoder().decode(await this.backend.readBinary(metaPath))) as Partial<DownloadPartMeta>; }
    catch { return null; }
    const updatedAt = Date.parse(meta.updatedAt ?? "");
    if (meta.format !== "snapvault-sync-download-parts-v1" || meta.objectDigest !== objectDigest || meta.fileHash !== fileHash || !Number.isFinite(updatedAt) || Date.now() - updatedAt > this.ttlMs) return null;
    const data = await this.backend.readBinary(partPath);
    return data.byteLength === size ? data : null;
  }
  async save(objectDigest: string, fileHash: string, index: number, data: Uint8Array): Promise<void> {
    const folder = this.folder(objectDigest, fileHash); const partPath = this.partPath(objectDigest, fileHash, index);
    await this.backend.ensureFolder(folder);
    await this.backend.writeBinary(partPath, data);
    const meta: DownloadPartMeta = { format: "snapvault-sync-download-parts-v1", objectDigest, fileHash, updatedAt: new Date().toISOString() };
    await this.backend.writeBinary(`${folder}/meta.json`, new TextEncoder().encode(JSON.stringify(meta)));
  }
  async clear(objectDigest: string, fileHash: string): Promise<void> {
    const folder = this.folder(objectDigest, fileHash);
    if (await this.backend.exists(folder)) await this.backend.removeFolder(folder);
  }
  async purgeExpired(now: Date = new Date()): Promise<void> {
    const files = await this.backend.listAllFiles(ROOT);
    for (const file of files) {
      if (!/^\.snapvault-sync-local\/download-parts\/[0-9a-f]{64}\/[0-9a-f]{64}\/meta\.json$/.test(file)) continue;
      try {
        const meta = JSON.parse(new TextDecoder().decode(await this.backend.readBinary(file))) as Partial<DownloadPartMeta>;
        const updatedAt = Date.parse(meta.updatedAt ?? "");
        if (meta.format !== "snapvault-sync-download-parts-v1" || !Number.isFinite(updatedAt) || now.getTime() - updatedAt > this.ttlMs) await this.backend.removeFolder(file.slice(0, file.lastIndexOf("/")));
      } catch {
        await this.backend.removeFolder(file.slice(0, file.lastIndexOf("/"))).catch(() => {});
      }
    }
  }
}

/** Deterministic store for repository unit tests. */
export class MemoryBlobDownloadPartStore implements BlobDownloadPartStore {
  readonly parts = new Map<string, Uint8Array>();
  private key(objectDigest: string, fileHash: string, index: number): string { return `${objectDigest}:${fileHash}:${index}`; }
  async load(objectDigest: string, fileHash: string, index: number, size: number): Promise<Uint8Array | null> {
    const value = this.parts.get(this.key(objectDigest, fileHash, index));
    return value && value.byteLength === size ? value.slice() : null;
  }
  async save(objectDigest: string, fileHash: string, index: number, data: Uint8Array): Promise<void> { this.parts.set(this.key(objectDigest, fileHash, index), data.slice()); }
  async clear(objectDigest: string, fileHash: string): Promise<void> { for (const key of [...this.parts.keys()]) if (key.startsWith(`${objectDigest}:${fileHash}:`)) this.parts.delete(key); }
  async purgeExpired(): Promise<void> { /* Memory test store has no wall-clock expiry. */ }
}
