export const UPLOAD_CHECKPOINT_FORMAT = "snapvault-sync-upload-checkpoint-v1" as const;

export interface UploadCheckpointChunk {
  digest: string;
  hash: string;
  size: number;
}

export interface UploadCheckpoint {
  format: typeof UPLOAD_CHECKPOINT_FORMAT;
  fileHash: string;
  size: number;
  chunkSize: number;
  sessionId: string;
  chunks: Record<string, UploadCheckpointChunk>;
  updatedAt: string;
}

export interface UploadCheckpointStore {
  load(key: string): Promise<UploadCheckpoint | null>;
  save(key: string, checkpoint: UploadCheckpoint): Promise<void>;
  remove(key: string): Promise<void>;
  purgeExpired(maxAgeMs: number, now?: Date): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryUploadCheckpointStore implements UploadCheckpointStore {
  readonly values = new Map<string, UploadCheckpoint>();
  async load(key: string): Promise<UploadCheckpoint | null> { return structuredClone(this.values.get(key) ?? null); }
  async save(key: string, checkpoint: UploadCheckpoint): Promise<void> { this.values.set(key, structuredClone(checkpoint)); }
  async remove(key: string): Promise<void> { this.values.delete(key); }
  async purgeExpired(maxAgeMs: number, now: Date = new Date()): Promise<void> {
    for (const [key, checkpoint] of [...this.values]) {
      const at = Date.parse(checkpoint.updatedAt);
      if (!Number.isFinite(at) || now.getTime() - at > maxAgeMs) this.values.delete(key);
    }
  }
  async clear(): Promise<void> { this.values.clear(); }
}

/** Only non-secret chunk digests, identities and progress times are persisted. */
export class LocalStorageUploadCheckpointStore implements UploadCheckpointStore {
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">, private readonly prefix = "snapvault-sync:upload:") {}
  async load(key: string): Promise<UploadCheckpoint | null> {
    try {
      const raw = this.storage.getItem(this.prefix + key);
      return raw ? JSON.parse(raw) as UploadCheckpoint : null;
    } catch { return null; }
  }
  async save(key: string, checkpoint: UploadCheckpoint): Promise<void> { this.storage.setItem(this.prefix + key, JSON.stringify(checkpoint)); }
  async remove(key: string): Promise<void> { this.storage.removeItem(this.prefix + key); }
  async purgeExpired(maxAgeMs: number, now: Date = new Date()): Promise<void> {
    const keys: string[] = [];
    try { for (let index = 0; index < this.storage.length; index += 1) { const key = this.storage.key(index); if (key?.startsWith(this.prefix)) keys.push(key); } }
    catch { return; }
    for (const key of keys) {
      try {
        const checkpoint = JSON.parse(this.storage.getItem(key) ?? "null") as UploadCheckpoint | null;
        const at = checkpoint ? Date.parse(checkpoint.updatedAt) : NaN;
        if (!checkpoint || !Number.isFinite(at) || now.getTime() - at > maxAgeMs) this.storage.removeItem(key);
      } catch { this.storage.removeItem(key); }
    }
  }
  async clear(): Promise<void> {
    const keys: string[] = [];
    try { for (let index = 0; index < this.storage.length; index += 1) { const key = this.storage.key(index); if (key?.startsWith(this.prefix)) keys.push(key); } }
    catch { return; }
    for (const key of keys) this.storage.removeItem(key);
  }
}
