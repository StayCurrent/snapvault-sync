import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { toHex, utf8, type WrappedVaultKey } from "./sync-code";
import { fromBase64, toBase64 } from "./sync-code";
import {
  deviceHeadKey,
  openSyncRecord,
  sealSyncRecord,
  syncNamespace,
  type EncryptedJsonRecord,
  type SyncManifest,
  type SyncDeviceInfo,
  verifySyncManifest,
} from "./sync-protocol";
import { EncryptedRecoveryStore, type RecoveryReason, type RecoverySummary } from "./recovery-store";
import { userError } from "../i18n/errors";
import { chunkObjectPath, chunkRanges, expectedChunkCount, isUploadSessionExpired, readChunkedBlobRecord, readUploadSessionRecord, uploadSessionMatches, uploadSessionPath, UPLOAD_SESSION_FORMAT, UPLOAD_SESSION_TTL_MS, type BlobPutResult, type BlobTransferOptions, type ChunkedBlobRecord, type UploadSessionRecord } from "./chunked-blob";
import { resolveRepositoryOptions, type EncryptedRepositoryOptions, type ResolvedEncryptedRepositoryOptions } from "./encrypted-repo-options";
import { UPLOAD_CHECKPOINT_FORMAT, type UploadCheckpoint } from "./upload-checkpoint";

/**
 * Desktop-only encrypted repository for a local folder or already-mounted NAS.
 * The root contains only authenticated ciphertext and opaque digests.
 */
export class EncryptedLocalRepository {
  readonly namespaceDir: string;
  private readonly options: ResolvedEncryptedRepositoryOptions;
  constructor(readonly root: string, readonly vaultId: string, readonly context = "main", options: EncryptedRepositoryOptions = {}) {
    if (!path.isAbsolute(root)) throw new Error("Sync repository root must be absolute");
    this.namespaceDir = path.join(root, ...syncNamespace(vaultId, context).split("/"));
    this.options = resolveRepositoryOptions(options);
  }
  get largeFileChunkingEnabled(): boolean { return this.options.largeFileChunking; }
  get largeFileThresholdBytes(): number { return this.options.chunkThreshold; }

  async initialize(): Promise<void> {
    await fs.mkdir(path.join(this.namespaceDir, "objects"), { recursive: true });
    await fs.mkdir(path.join(this.namespaceDir, "heads"), { recursive: true });
    await fs.mkdir(path.join(this.namespaceDir, "recovery"), { recursive: true });
  }

  private objectPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Invalid encrypted object digest");
    return path.join(this.namespaceDir, "objects", digest.slice(0, 2), `${digest}.json`);
  }
  private blobPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Invalid encrypted blob digest");
    return path.join(this.namespaceDir, "blobs", digest.slice(0, 2), `${digest}.json`);
  }
  private sessionPath(sessionId: string): string { return path.join(this.namespaceDir, ...uploadSessionPath(sessionId).split("/")); }
  private chunkPath(sessionId: string, digest: string): string { return path.join(this.namespaceDir, ...chunkObjectPath(sessionId, digest).split("/")); }
  private sealBytes(key: Uint8Array, purpose: string, value: unknown): { bytes: Uint8Array; digest: string } {
    const bytes = utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, purpose, value)));
    return { bytes, digest: toHex(sha256(bytes)) };
  }
  private async readSealed<T>(key: Uint8Array, purpose: string, file: string, digest?: string): Promise<T> {
    const bytes = await fs.readFile(file);
    if (digest && toHex(sha256(bytes)) !== digest) throw new Error("Encrypted object digest mismatch");
    return openSyncRecord<T>(key, this.vaultId, purpose, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord);
  }

  private async atomicPut(file: string, content: Uint8Array, exclusive = false): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    if (exclusive) {
      try {
        await fs.writeFile(file, content, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
        throw error;
      }
      return;
    }
    const temp = `${file}.${toHex(randomBytes(8))}.tmp`;
    await fs.writeFile(temp, content, { mode: 0o600 });
    try {
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true });
      throw error;
    }
  }

  /** Store an encrypted JSON record addressed by the digest of its ciphertext. */
  async putRecord(key: Uint8Array, purpose: string, value: unknown): Promise<string> {
    const record = sealSyncRecord(key, this.vaultId, purpose, value);
    const bytes = utf8(JSON.stringify(record));
    const digest = toHex(sha256(bytes));
    await this.atomicPut(this.objectPath(digest), bytes, true);
    return digest;
  }

  async getRecord<T>(key: Uint8Array, purpose: string, digest: string): Promise<T> {
    const bytes = await fs.readFile(this.objectPath(digest));
    if (toHex(sha256(bytes)) !== digest) throw new Error("Encrypted object digest mismatch");
    const record = JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord;
    return openSyncRecord<T>(key, this.vaultId, purpose, record);
  }

  /**
   * 上传文件内容：用同步库密钥加密，返回密文对象摘要与明文字节哈希。
   * 明文件内容不会出现在目录名中，重名对象按密文摘要自然隔离。
   */
  async putBlob(key: Uint8Array, data: Uint8Array, transfer: BlobTransferOptions = {}): Promise<BlobPutResult> {
    const hash = transfer.fileHash && /^[0-9a-f]{64}$/.test(transfer.fileHash) ? transfer.fileHash : toHex(sha256(data));
    if (!this.options.largeFileChunking || data.byteLength <= this.options.chunkThreshold || data.byteLength === 0) {
      const sealed = this.sealBytes(key, "blob", { data: toBase64(data) });
      await this.atomicPut(this.objectPath(sealed.digest), sealed.bytes, true);
      transfer.onProgress?.(data.byteLength);
      return { objectDigest: sealed.digest, hash, transferredBytes: data.byteLength, resumedBytes: 0 };
    }
    return this.putChunkedBlob(key, data, hash, transfer);
  }
  private checkpointKey(fileHash: string, chunkSize: number): string { return `${this.vaultId}:${fileHash}:${chunkSize}`; }
  private checkpointValid(checkpoint: UploadCheckpoint | null, fileHash: string, size: number, chunkSize: number): checkpoint is UploadCheckpoint {
    if (!checkpoint || checkpoint.format !== UPLOAD_CHECKPOINT_FORMAT || checkpoint.fileHash !== fileHash || checkpoint.size !== size || checkpoint.chunkSize !== chunkSize || !/^[0-9a-f]{32}$/.test(checkpoint.sessionId) || !checkpoint.chunks || typeof checkpoint.chunks !== "object") return false;
    const count = expectedChunkCount(size, chunkSize);
    for (const [key, chunk] of Object.entries(checkpoint.chunks)) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= count || !chunk || !/^[0-9a-f]{64}$/.test(chunk.digest) || !/^[0-9a-f]{64}$/.test(chunk.hash) || chunk.size !== Math.min(chunkSize, size - index * chunkSize)) return false;
    }
    return true;
  }
  private async readUploadSession(key: Uint8Array, sessionId: string): Promise<UploadSessionRecord | null> {
    let bytes: Uint8Array;
    try { bytes = await fs.readFile(this.sessionPath(sessionId)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    const record = readUploadSessionRecord(openSyncRecord<UploadSessionRecord>(key, this.vaultId, `upload-session:${sessionId}`, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord));
    if (record.sessionId !== sessionId || record.vaultId !== this.vaultId || record.format !== UPLOAD_SESSION_FORMAT) throw new Error("Upload session identity mismatch");
    return record;
  }
  private async putChunkedBlob(key: Uint8Array, data: Uint8Array, fileHash: string, transfer: BlobTransferOptions): Promise<BlobPutResult> {
    const size = data.byteLength; const chunkSize = this.options.chunkSize; const count = expectedChunkCount(size, chunkSize);
    const checkpointKey = this.checkpointKey(fileHash, chunkSize); const store = this.options.checkpoints;
    let checkpoint: UploadCheckpoint | null = store ? await store.load(checkpointKey) : null;
    if (!this.checkpointValid(checkpoint, fileHash, size, chunkSize)) checkpoint = null;
    let session: UploadSessionRecord | null = null;
    if (checkpoint) {
      try { session = await this.readUploadSession(key, checkpoint.sessionId); }
      catch { session = null; }
      if (session && (!uploadSessionMatches(session, fileHash, size, chunkSize) || isUploadSessionExpired(session, this.options.now()))) session = null;
      if (session) {
        for (const chunk of Object.values(checkpoint.chunks)) {
          try { const stat = await fs.stat(this.chunkPath(session.sessionId, chunk.digest)); if (!stat.isFile()) { session = null; break; } }
          catch { session = null; break; }
        }
      }
    }
    if (!session) {
      if (checkpoint && store) { try { await store.remove(checkpointKey); } catch { /* best effort */ } }
      const sessionId = toHex(randomBytes(16)); const now = this.options.now();
      session = { format: UPLOAD_SESSION_FORMAT, sessionId, vaultId: this.vaultId, fileHash, size, chunkSize, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + UPLOAD_SESSION_TTL_MS).toISOString() };
      const sealedSession = this.sealBytes(key, `upload-session:${sessionId}`, session);
      await this.atomicPut(this.sessionPath(sessionId), sealedSession.bytes, true);
      checkpoint = { format: UPLOAD_CHECKPOINT_FORMAT, fileHash, size, chunkSize, sessionId, chunks: {}, updatedAt: now.toISOString() };
      if (store) { try { await store.save(checkpointKey, checkpoint); } catch { /* Transfer still works without resumability. */ } }
    }
    if (!checkpoint) throw new Error("Upload checkpoint unavailable");
    const activeSession = session;
    const activeCheckpoint = checkpoint;
    const chunks: ChunkedBlobRecord["chunks"] = new Array(count);
    const missing: Array<{ index: number; offset: number; length: number }> = [];
    let transferred = 0; let resumed = 0;
    for (const range of chunkRanges(size, chunkSize)) {
      const saved = activeCheckpoint.chunks[String(range.index)];
      if (saved) { chunks[range.index] = { index: range.index, ...saved }; resumed += saved.size; } else missing.push(range);
    }
    let checkpointWrite: Promise<void> | undefined;
    const saveProgress = (): Promise<void> => {
      if (!store) return Promise.resolve();
      checkpointWrite = (checkpointWrite ?? Promise.resolve()).then(async () => {
        try { await store.save(checkpointKey, activeCheckpoint); } catch { /* Best-effort checkpoint; safe to restart. */ }
      });
      return checkpointWrite;
    };
    const batchSize = Math.max(1, Math.min(this.options.chunkUploadConcurrency, missing.length || 1));
    for (let start = 0; start < missing.length; start += batchSize) {
      const batch = missing.slice(start, start + batchSize);
      const settled = await Promise.allSettled(batch.map(async (range) => {
        transfer.signal?.throwIfAborted();
        const slice = data.slice(range.offset, range.offset + range.length); const chunkHash = toHex(sha256(slice));
        const sealed = this.sealBytes(key, `blob-chunk:${fileHash}:${range.index}`, { data: toBase64(slice) });
        await this.atomicPut(this.chunkPath(activeSession.sessionId, sealed.digest), sealed.bytes, true);
        const descriptor = { digest: sealed.digest, hash: chunkHash, size: range.length };
        chunks[range.index] = { index: range.index, ...descriptor };
        activeCheckpoint.chunks[String(range.index)] = descriptor;
        activeCheckpoint.updatedAt = this.options.now().toISOString();
        await saveProgress();
        transferred += range.length; transfer.onProgress?.(range.length);
      }));
      const failure = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
      if (failure) throw failure.reason;
    }
    const record: ChunkedBlobRecord = { format: "snapvault-sync-chunked-blob-v1", hash: fileHash, size, chunkSize, sessionId: session.sessionId, chunks };
    readChunkedBlobRecord(record);
    const sealedContainer = this.sealBytes(key, "blob-v2", record);
    await this.atomicPut(this.blobPath(sealedContainer.digest), sealedContainer.bytes, true);
    return { objectDigest: sealedContainer.digest, hash: fileHash, transferredBytes: transferred, resumedBytes: resumed };
  }

  /** 下载并解密文件内容；同时校验密文摘要与明文哈希，损坏时绝不返回半成品。 */
  async getBlob(key: Uint8Array, objectDigest: string, expectedHash: string, transfer: { onProgress?: (deltaBytes: number) => void; signal?: AbortSignal } = {}): Promise<Uint8Array> {
    let legacyBytes: Uint8Array | null = null;
    try { legacyBytes = await fs.readFile(this.objectPath(objectDigest)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (legacyBytes) {
      if (toHex(sha256(legacyBytes)) !== objectDigest) throw new Error("Encrypted object digest mismatch");
      const legacy = openSyncRecord<{ data: string }>(key, this.vaultId, "blob", JSON.parse(new TextDecoder().decode(legacyBytes)) as EncryptedJsonRecord);
      const data = fromBase64(legacy.data);
      if (toHex(sha256(data)) !== expectedHash) throw userError("hash.plaintextMismatch");
      transfer.onProgress?.(data.byteLength);
      return new Uint8Array(data);
    }
    const record = readChunkedBlobRecord(await this.readSealed<ChunkedBlobRecord>(key, "blob-v2", this.blobPath(objectDigest), objectDigest));
    if (record.hash !== expectedHash) throw userError("hash.plaintextMismatch");
    const result = new Uint8Array(record.size);
    for (let start = 0; start < record.chunks.length; start += this.options.chunkDownloadConcurrency) {
      transfer.signal?.throwIfAborted();
      const batch = record.chunks.slice(start, start + this.options.chunkDownloadConcurrency);
      const settled = await Promise.allSettled(batch.map(async (chunk): Promise<void> => {
        transfer.signal?.throwIfAborted();
        const store = this.options.downloadParts; let part: Uint8Array | null = null;
        if (store) {
          try {
            const cached = await store.load(objectDigest, record.hash, chunk.index, chunk.size);
            if (cached && toHex(sha256(cached)) === chunk.hash) part = cached;
          } catch { part = null; }
        }
        if (!part) {
          const payload = await this.readSealed<{ data: string }>(key, `blob-chunk:${record.hash}:${chunk.index}`, this.chunkPath(record.sessionId, chunk.digest), chunk.digest);
          const fetched = fromBase64(payload.data);
          if (fetched.byteLength !== chunk.size || toHex(sha256(fetched)) !== chunk.hash) throw userError("hash.plaintextMismatch");
          part = fetched;
          if (store) { try { await store.save(objectDigest, record.hash, chunk.index, fetched); } catch { /* Resume metadata is best-effort. */ } }
        }
        result.set(part, chunk.index * record.chunkSize);
        transfer.onProgress?.(part.byteLength);
      }));
      const failure = settled.find((item): item is PromiseRejectedResult => item.status === "rejected");
      if (failure) throw failure.reason;
    }
    if (toHex(sha256(result)) !== expectedHash) throw userError("hash.plaintextMismatch");
    return result;
  }

  async listObjectDigests(): Promise<string[]> {
    return this.listDigestFiles("objects");
  }
  async clearDownloadParts(objectDigest: string, fileHash: string): Promise<void> { try { await this.options.downloadParts?.clear(objectDigest, fileHash); } catch { /* Cleanup stays best-effort. */ } }
  async purgeExpiredDownloadParts(): Promise<void> { try { await this.options.downloadParts?.purgeExpired(this.options.now()); } catch { /* Expired local parts are never required for correctness. */ } }
  private async listDigestFiles(folder: string): Promise<string[]> {
    const root = path.join(this.namespaceDir, folder);
    const result: string[] = [];
    let prefixes: string[] = [];
    try {
      prefixes = await fs.readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    for (const prefix of prefixes) {
      for (const name of await fs.readdir(path.join(root, prefix))) {
        if (/^[0-9a-f]{64}\.json$/.test(name)) result.push(name.slice(0, -5));
      }
    }
    return result.sort();
  }
  private async listSessionIds(): Promise<string[]> {
    const directory = path.join(this.namespaceDir, "sessions");
    try { return (await fs.readdir(directory)).filter((name) => /^[0-9a-f]{32}\.json$/.test(name)).map((name) => name.slice(0, -5)).sort(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  }
  private async listChunkKeys(): Promise<Array<{ relative: string; file: string }>> {
    const root = path.join(this.namespaceDir, "chunks"); const result: Array<{ relative: string; file: string }> = [];
    let sessions: string[] = [];
    try { sessions = await fs.readdir(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    for (const sessionId of sessions) {
      if (!/^[0-9a-f]{32}$/.test(sessionId)) continue;
      let names: string[] = [];
      try { names = await fs.readdir(path.join(root, sessionId)); } catch { continue; }
      for (const name of names) if (/^[0-9a-f]{64}\.json$/.test(name)) result.push({ relative: `chunks/${sessionId}/${name}`, file: path.join(root, sessionId, name) });
    }
    return result;
  }
  /** 清理未被任何当前 head 引用的密文对象（中断上传留下的临时缓存）；不会删除恢复区。 */
  async purgeOrphanObjects(key: Uint8Array): Promise<number> {
    const referenced = new Set<string>();
    const main = await this.readMainHead(key); for (const entry of main?.entries ?? []) if (entry.objectDigest) referenced.add(entry.objectDigest);
    for (const head of await this.listHeads(key)) for (const entry of head.entries) if (entry.objectDigest) referenced.add(entry.objectDigest);
    const legacy = await this.listObjectDigests(); const blobs = await this.listDigestFiles("blobs");
    const existingDigests = new Set([...legacy, ...blobs]);
    for (const digest of referenced) if (!existingDigests.has(digest)) throw userError("object.headMissing");
    const sessions = await this.listSessionIds();
    const activeSessions = new Set<string>(); const expiredSessions: string[] = [];
    for (const sessionId of sessions) {
      const record = await this.readUploadSession(key, sessionId); if (!record) continue;
      if (isUploadSessionExpired(record, this.options.now())) expiredSessions.push(sessionId); else activeSessions.add(sessionId);
    }
    const referencedChunks = new Set<string>();
    for (const digest of blobs) {
      if (!referenced.has(digest)) continue;
      const record = readChunkedBlobRecord(await this.readSealed<ChunkedBlobRecord>(key, "blob-v2", this.blobPath(digest), digest));
      for (const chunk of record.chunks) referencedChunks.add(`chunks/${record.sessionId}/${chunk.digest}.json`);
    }
    // Recovery metadata is validated before any staged-data deletion. A damaged
    // recovery record must not turn cleanup into partial deletion.
    let removed = await this.recoveryStore().purgeOrphanChunks(key);
    for (const digest of legacy) if (!referenced.has(digest)) { await fs.rm(this.objectPath(digest), { force: true }); removed += 1; }
    for (const digest of blobs) if (!referenced.has(digest)) { await fs.rm(this.blobPath(digest), { force: true }); removed += 1; }
    for (const sessionId of expiredSessions) { await fs.rm(this.sessionPath(sessionId), { force: true }); removed += 1; }
    const protectedPrefixes = [...activeSessions].map((id) => `chunks/${id}/`);
    for (const item of await this.listChunkKeys()) if (!referencedChunks.has(item.relative) && !protectedPrefixes.some((prefix) => item.relative.startsWith(prefix))) { await fs.rm(item.file, { force: true }); removed += 1; }
    if (this.options.checkpoints) { try { await this.options.checkpoints.purgeExpired(UPLOAD_SESSION_TTL_MS, this.options.now()); } catch { /* best effort */ } }
    return removed;
  }

  async readHead(key: Uint8Array, deviceId: string): Promise<SyncManifest | null> {
    const relative = deviceHeadKey(this.vaultId, deviceId).split("/");
    const file = path.join(this.root, ...relative);
    try {
      const bytes = await fs.readFile(file);
      return verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, `head:${deviceId}`, JSON.parse(new TextDecoder().decode(bytes))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /** Heads are immutable generations: a device may only replace its head with a newer generation. */
  async publishHead(key: Uint8Array, deviceId: string, manifest: SyncManifest): Promise<void> {
    if (manifest.vaultId !== this.vaultId || manifest.deviceId !== deviceId) throw new Error("Manifest identity mismatch");
    const previous = await this.readHead(key, deviceId);
    if (previous && manifest.generation <= previous.generation) throw new Error("Sync generation must increase");
    if (!previous && manifest.generation !== 1) throw new Error("First sync generation must be 1");
    if (manifest.previousDigest !== previous?.digest && (previous || manifest.previousDigest)) throw new Error("Manifest previous digest mismatch");
    const relative = deviceHeadKey(this.vaultId, deviceId).split("/");
    const file = path.join(this.root, ...relative);
    const record = sealSyncRecord(key, this.vaultId, `head:${deviceId}`, manifest);
    await this.atomicPut(file, utf8(JSON.stringify(record)));
  }

  /** 加密同步库唯一的共享主 head；所有设备以它作为远端当前状态。 */
  private get mainHeadFile(): string {
    return path.join(this.namespaceDir, "head.json");
  }

  async readMainHead(key: Uint8Array): Promise<SyncManifest | null> {
    try {
      const bytes = await fs.readFile(this.mainHeadFile);
      return verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(bytes))));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  /**
   * 发布被同步码 KEK 包装的随机库密钥。它只能由同步码解开，
   * 不包含同步码本身；每个同步库只允许一个初始密钥槽。
   */
  async initializeWrappedKey(wrapped: WrappedVaultKey): Promise<void> {
    if (wrapped.format !== "snapvault-sync-key-v1") throw userError("key.unsupported");
    await this.atomicPut(path.join(this.namespaceDir, "key.json"), utf8(JSON.stringify(wrapped)), true);
  }

  async readWrappedKey(): Promise<WrappedVaultKey> {
    const value = JSON.parse(await fs.readFile(path.join(this.namespaceDir, "key.json"), "utf8")) as WrappedVaultKey;
    if (value.format !== "snapvault-sync-key-v1" || typeof value.nonce !== "string" || typeof value.ciphertext !== "string") throw userError("key.slotInvalid");
    return value;
  }

  /**
   * 提交共享主 head。generation/previousDigest 必须严格衔接当前 head，
   * 防止旧设备离线回来后覆盖新状态；并发提交的后者会在这里被拒绝并需重新预检。
   */
  async publishMainHead(key: Uint8Array, manifest: SyncManifest): Promise<{ objectVersionId?: string }> {
    verifySyncManifest(manifest);
    if (manifest.vaultId !== this.vaultId || manifest.context !== this.context) throw userError("identity.mismatch");
    const current = await this.readMainHead(key);
    if (current) {
      if (manifest.generation !== current.generation + 1 || manifest.previousDigest !== current.digest) {
        throw userError("state.changed");
      }
    } else if (manifest.generation !== 1 || manifest.previousDigest) {
      throw userError("state.notInitialized");
    }
    const record = sealSyncRecord(key, this.vaultId, "main-head", manifest);
    await this.atomicPut(this.mainHeadFile, utf8(JSON.stringify(record)));
    return {};
  }

  /**
   * 列出所有已加入设备的 head（供预检汇总使用）。
   * 只做身份/摘要校验；多 head 的合并策略由同步执行器决定，不能简单按 generation 比较
   * 不同设备的版本，因为各设备 generation 是独立计数。
   */
  async listHeads(key: Uint8Array): Promise<SyncManifest[]> {
    const directory = path.join(this.namespaceDir, "heads");
    let names: string[] = [];
    try { names = await fs.readdir(directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const heads: SyncManifest[] = [];
    for (const name of names.sort()) {
      if (!/^[A-Za-z0-9_-]{8,64}\.json$/.test(name)) continue;
      const head = await this.readHead(key, name.slice(0, -5));
      if (!head) continue;
      if (head.vaultId !== this.vaultId || head.deviceId !== name.slice(0, -5)) throw userError("device.headMismatch");
      heads.push(head);
    }
    return heads;
  }

  /** 注册或更新本设备信息；每台设备只写自己的记录，避免多设备覆盖同一设备表。 */
  async putDevice(key: Uint8Array, device: SyncDeviceInfo): Promise<void> {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(device.deviceId)) throw new Error("Invalid sync device id");
    if (!device.name.trim() || device.name.length > 80) throw userError("device.nameLength");
    const file = path.join(this.namespaceDir, "devices", `${device.deviceId}.json`);
    const record = sealSyncRecord(key, this.vaultId, `device:${device.deviceId}`, device);
    await this.atomicPut(file, utf8(JSON.stringify(record)));
  }

  /** 列出已加入设备；损坏或不属于本库的记录必须报错，不能当作空设备表继续。 */
  async listDevices(key: Uint8Array): Promise<SyncDeviceInfo[]> {
    const directory = path.join(this.namespaceDir, "devices");
    let names: string[] = [];
    try { names = await fs.readdir(directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const devices: SyncDeviceInfo[] = [];
    for (const name of names.sort()) {
      if (!/^[A-Za-z0-9_-]{8,64}\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      const record = JSON.parse(await fs.readFile(path.join(directory, name), "utf8")) as EncryptedJsonRecord;
      const device = openSyncRecord<SyncDeviceInfo>(key, this.vaultId, `device:${id}`, record);
      if (device.deviceId !== id || !device.name || !["desktop", "mobile"].includes(device.platform)) throw userError("device.recordInvalid");
      if (!device.revokedAt) devices.push(device);
    }
    return devices;
  }
  /** 移除设备授权记录：设备下次联网检查发现本机不在授权列表后拒绝同步。 */
  async removeDevice(key: Uint8Array, deviceId: string): Promise<void> { if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) throw userError("device.invalid"); const file = path.join(this.namespaceDir, "devices", `${deviceId}.json`); try { await fs.access(file); } catch { throw userError("device.identityMismatch"); } await fs.rm(file); }

  /** 与 OSS 仓库统一的恢复区接口；桌面本地/NAS 仍使用原有加密文件实现。 */
  private recoveryStore(): EncryptedRecoveryStore { return new EncryptedRecoveryStore(this.root, this.namespaceDir, this.vaultId, this.options); }
  async putRecovery(key: Uint8Array, input: { originalPath: string; reason: RecoveryReason | string; deviceId: string; data: Uint8Array; now?: Date }): Promise<RecoverySummary> {
    return this.recoveryStore().put(key, { ...input, reason: input.reason as RecoveryReason });
  }
  async listRecovery(key: Uint8Array): Promise<RecoverySummary[]> { return this.recoveryStore().list(key); }
  /** 仅在成功同步或用户明确操作时清理到期项目；不在后台计时器里偷偷删除。 */
  async purgeRecovery(key: Uint8Array, now: Date = new Date()): Promise<RecoverySummary[]> { return this.recoveryStore().purgeExpired(key, now); }
}
