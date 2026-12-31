import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { ObjectStoreError, type ObjectStoreClient } from "./cloud-connection";
import { fromBase64, toBase64, toHex, utf8, type WrappedVaultKey } from "./sync-code";
import { openSyncRecord, sealSyncRecord, syncNamespace, verifySyncManifest, type EncryptedJsonRecord, type SyncDeviceInfo, type SyncManifest } from "./sync-protocol";
import { userError } from "../i18n/errors";
import { chunkObjectPath, chunkRanges, expectedChunkCount, isUploadSessionExpired, readChunkedBlobRecord, readUploadSessionRecord, UPLOAD_SESSION_FORMAT, UPLOAD_SESSION_TTL_MS, uploadSessionMatches, uploadSessionPath, type BlobPutResult, type BlobTransferOptions, type ChunkedBlobRecord, type UploadSessionRecord } from "./chunked-blob";
import { resolveRepositoryOptions, type EncryptedRepositoryOptions, type ResolvedEncryptedRepositoryOptions } from "./encrypted-repo-options";
import { UPLOAD_CHECKPOINT_FORMAT, type UploadCheckpoint } from "./upload-checkpoint";
import { readRecoveryV2Record, recoveryV2ChunkPath, recoveryV2MetaPath, type RecoveryV2Record } from "./chunked-recovery";
import { mapInBatches } from "./bounded";

/**
 * OSS / S3 对象存储上的端到端加密同步仓库（桌面与移动共用，纯 Web 客户端）。
 * 所有文件名只含密文摘要、随机 ID 或非敏感固定名称；不缓存明文到磁盘。
 */
export class OssEncryptedRepository {
  readonly root = "oss";
  readonly namespaceDir: string;
  private readonly options: ResolvedEncryptedRepositoryOptions;
  constructor(readonly client: ObjectStoreClient, readonly vaultId: string, readonly context = "main", options: EncryptedRepositoryOptions = {}) { this.namespaceDir = syncNamespace(vaultId, context); this.options = resolveRepositoryOptions(options); }
  private obj(digest: string): string { if (!/^[0-9a-f]{64}$/.test(digest)) throw userError("object.digestInvalid"); return `${this.namespaceDir}/objects/${digest.slice(0, 2)}/${digest}.json`; }
  private blobObj(digest: string): string { if (!/^[0-9a-f]{64}$/.test(digest)) throw userError("object.digestInvalid"); return `${this.namespaceDir}/blobs/${digest.slice(0, 2)}/${digest}.json`; }
  get largeFileChunkingEnabled(): boolean { return this.options.largeFileChunking; }
  get largeFileThresholdBytes(): number { return this.options.chunkThreshold; }
  private sealBytes(key: Uint8Array, purpose: string, value: unknown): { bytes: Uint8Array; digest: string } {
    const bytes = utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, purpose, value)));
    return { bytes, digest: toHex(sha256(bytes)) };
  }
  private async putSealed(key: Uint8Array, purpose: string, value: unknown, path: string): Promise<string> {
    const sealed = this.sealBytes(key, purpose, value); await this.client.put(path, sealed.bytes); return sealed.digest;
  }
  private async readSealed<T>(key: Uint8Array, purpose: string, path: string, digest?: string): Promise<T> {
    const bytes = await this.client.get(path); if (!bytes) throw userError("object.missing");
    if (digest && toHex(sha256(bytes)) !== digest) throw userError("object.encryptedDigestMismatch");
    return openSyncRecord<T>(key, this.vaultId, purpose, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord);
  }
  async initialize(): Promise<void> { /* 对象存储无需预建目录 */ }
  async putRecord(key: Uint8Array, purpose: string, value: unknown): Promise<string> { const record = sealSyncRecord(key, this.vaultId, purpose, value); const bytes = utf8(JSON.stringify(record)); const digest = toHex(sha256(bytes)); await this.client.put(this.obj(digest), bytes); return digest; }
  async getRecord<T>(key: Uint8Array, purpose: string, digest: string): Promise<T> { const bytes = await this.client.get(this.obj(digest)); if (!bytes) throw userError("object.missing"); if (toHex(sha256(bytes)) !== digest) throw userError("object.encryptedDigestMismatch"); return openSyncRecord<T>(key, this.vaultId, purpose, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord); }
  async putBlob(key: Uint8Array, data: Uint8Array, transfer: BlobTransferOptions = {}): Promise<BlobPutResult> {
    const hash = transfer.fileHash && /^[0-9a-f]{64}$/.test(transfer.fileHash) ? transfer.fileHash : toHex(sha256(data));
    if (!this.options.largeFileChunking || data.byteLength <= this.options.chunkThreshold || data.byteLength === 0) {
      const sealed = this.sealBytes(key, "blob", { data: toBase64(data) });
      await this.client.put(this.obj(sealed.digest), sealed.bytes);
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
      const index = Number(key); if (!Number.isInteger(index) || index < 0 || index >= count || !chunk || !/^[0-9a-f]{64}$/.test(chunk.digest) || !/^[0-9a-f]{64}$/.test(chunk.hash)) return false;
      if (chunk.size !== Math.min(chunkSize, size - index * chunkSize)) return false;
    }
    return true;
  }
  private async readUploadSession(key: Uint8Array, sessionId: string): Promise<UploadSessionRecord | null> {
    const bytes = await this.client.get(`${this.namespaceDir}/${uploadSessionPath(sessionId)}`); if (!bytes) return null;
    const record = readUploadSessionRecord(openSyncRecord<UploadSessionRecord>(key, this.vaultId, `upload-session:${sessionId}`, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord));
    if (record.sessionId !== sessionId || record.vaultId !== this.vaultId || record.format !== UPLOAD_SESSION_FORMAT) throw new Error("Upload session identity mismatch");
    return record;
  }
  private async putChunkedBlob(key: Uint8Array, data: Uint8Array, fileHash: string, transfer: BlobTransferOptions): Promise<BlobPutResult> {
    const size = data.byteLength; const chunkSize = this.options.chunkSize; const count = expectedChunkCount(size, chunkSize);
    const checkpointKey = this.checkpointKey(fileHash, chunkSize);
    const store = this.options.checkpoints;
    let checkpoint: UploadCheckpoint | null = store ? await store.load(checkpointKey) : null;
    if (!this.checkpointValid(checkpoint, fileHash, size, chunkSize)) checkpoint = null;
    let session: UploadSessionRecord | null = null;
    if (checkpoint) {
      try { session = await this.readUploadSession(key, checkpoint.sessionId); }
      catch { session = null; }
      if (session && (!uploadSessionMatches(session, fileHash, size, chunkSize) || isUploadSessionExpired(session, this.options.now()))) session = null;
      // A checkpoint is only reusable if every chunk it claims is still present.
      // Otherwise a resumed upload could publish a head referencing a missing chunk.
      if (session) {
        try {
          const existing = new Set(await this.client.listKeys(`${this.namespaceDir}/chunks/${session.sessionId}/`));
          for (const chunk of Object.values(checkpoint.chunks)) {
            if (!existing.has(`${this.namespaceDir}/${chunkObjectPath(session.sessionId, chunk.digest)}`)) { session = null; break; }
          }
        } catch { session = null; }
      }
    }
    if (!session) {
      if (checkpoint && store) { try { await store.remove(checkpointKey); } catch { /* best effort */ } }
      const sessionId = toHex(randomBytes(16)); const now = this.options.now();
      session = { format: UPLOAD_SESSION_FORMAT, sessionId, vaultId: this.vaultId, fileHash, size, chunkSize, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + UPLOAD_SESSION_TTL_MS).toISOString() };
      await this.putSealed(key, `upload-session:${sessionId}`, session, `${this.namespaceDir}/${uploadSessionPath(sessionId)}`);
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
        const purpose = `blob-chunk:${fileHash}:${range.index}`;
        const sealed = this.sealBytes(key, purpose, { data: toBase64(slice) });
        await this.client.put(`${this.namespaceDir}/${chunkObjectPath(activeSession.sessionId, sealed.digest)}`, sealed.bytes);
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
    await this.client.put(this.blobObj(sealedContainer.digest), sealedContainer.bytes);
    return { objectDigest: sealedContainer.digest, hash: fileHash, transferredBytes: transferred, resumedBytes: resumed };
  }
  async getBlob(key: Uint8Array, objectDigest: string, expectedHash: string, transfer: { onProgress?: (deltaBytes: number) => void; signal?: AbortSignal } = {}): Promise<Uint8Array> {
    const legacyBytes = await this.client.get(this.obj(objectDigest));
    if (legacyBytes) {
      if (toHex(sha256(legacyBytes)) !== objectDigest) throw userError("object.encryptedDigestMismatch");
      const legacy = openSyncRecord<{ data: string }>(key, this.vaultId, "blob", JSON.parse(new TextDecoder().decode(legacyBytes)) as EncryptedJsonRecord);
      const data = fromBase64(legacy.data);
      if (toHex(sha256(data)) !== expectedHash) throw userError("hash.plaintextMismatch");
      transfer.onProgress?.(data.byteLength);
      return new Uint8Array(data);
    }
    const record = readChunkedBlobRecord(await this.readSealed<ChunkedBlobRecord>(key, "blob-v2", this.blobObj(objectDigest), objectDigest));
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
          const payload = await this.readSealed<{ data: string }>(key, `blob-chunk:${record.hash}:${chunk.index}`, `${this.namespaceDir}/${chunkObjectPath(record.sessionId, chunk.digest)}`, chunk.digest);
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
  async initializeWrappedKey(wrapped: WrappedVaultKey): Promise<void> { if (wrapped.format !== "snapvault-sync-key-v1") throw userError("key.unsupported"); await this.client.put(`${this.namespaceDir}/key.json`, utf8(JSON.stringify(wrapped))); }
  async readWrappedKey(): Promise<WrappedVaultKey> { const bytes = await this.client.get(`${this.namespaceDir}/key.json`); if (!bytes) throw userError("key.slotMissing"); const value = JSON.parse(new TextDecoder().decode(bytes)) as WrappedVaultKey; if (value.format !== "snapvault-sync-key-v1" || typeof value.nonce !== "string" || typeof value.ciphertext !== "string") throw userError("key.slotInvalid"); return value; }
  async clearDownloadParts(objectDigest: string, fileHash: string): Promise<void> { try { await this.options.downloadParts?.clear(objectDigest, fileHash); } catch { /* Cleanup stays best-effort. */ } }
  async purgeExpiredDownloadParts(): Promise<void> { try { await this.options.downloadParts?.purgeExpired(this.options.now()); } catch { /* Expired local parts are never required for correctness. */ } }
  async readMainHead(key: Uint8Array): Promise<SyncManifest | null> { const bytes = await this.client.get(`${this.namespaceDir}/head.json`); if (!bytes) return null; return verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(bytes)))); }
  async readMainHeadWithMeta(key: Uint8Array): Promise<{ manifest: SyncManifest; objectVersionId?: string } | null> {
    const meta = await this.client.getWithMeta(`${this.namespaceDir}/head.json`); if (!meta) return null;
    const manifest = verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(meta.body))));
    return { manifest, ...(meta.versionId ? { objectVersionId: meta.versionId } : {}) };
  }
  async publishMainHead(key: Uint8Array, manifest: SyncManifest): Promise<{ objectVersionId?: string }> {
    verifySyncManifest(manifest); if (manifest.vaultId !== this.vaultId || manifest.context !== this.context) throw userError("identity.mismatch");
    const path = `${this.namespaceDir}/head.json`;
    const currentMeta = await this.client.getWithMeta(path);
    if (currentMeta) {
      const current = verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(currentMeta.body))));
      if (manifest.generation !== current.generation + 1 || manifest.previousDigest !== current.digest) throw userError("state.changed");
      const record = sealSyncRecord(key, this.vaultId, "main-head", manifest);
      try {
        const result = await this.client.put(path, utf8(JSON.stringify(record)), { ifMatch: currentMeta.etag });
        if (result.conditionalFallback) {
          const verified = await this.readMainHeadWithMeta(key);
          if (!verified || verified.manifest.digest !== manifest.digest) throw userError("state.concurrent");
          return verified.objectVersionId ? { objectVersionId: verified.objectVersionId } : {};
        }
        return result.versionId ? { objectVersionId: result.versionId } : {};
      }
      catch (error) { if (error instanceof ObjectStoreError && (error.status === 412 || error.status === 409)) throw userError("state.concurrent"); throw error; }
    } else {
      if (manifest.generation !== 1 || manifest.previousDigest) throw userError("state.notInitialized");
      const record = sealSyncRecord(key, this.vaultId, "main-head", manifest);
      try { const result = await this.client.put(path, utf8(JSON.stringify(record)), { ifNoneMatch: "*" }); return result.versionId ? { objectVersionId: result.versionId } : {}; }
      catch (error) { if (error instanceof ObjectStoreError && (error.status === 412 || error.status === 409)) throw userError("state.alreadyInitialized"); throw error; }
    }
  }
  async putDevice(key: Uint8Array, device: SyncDeviceInfo): Promise<void> { if (!/^[A-Za-z0-9_-]{8,64}$/.test(device.deviceId) || !device.name.trim() || device.name.length > 80) throw userError("device.invalid"); await this.client.put(`${this.namespaceDir}/devices/${device.deviceId}.json`, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `device:${device.deviceId}`, device)))); }
  /** 移除设备授权记录；必须由另一台仍授权的设备执行。 */
  async removeDevice(key: Uint8Array, deviceId: string): Promise<void> { if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) throw userError("device.invalid"); const path = `${this.namespaceDir}/devices/${deviceId}.json`; const bytes = await this.client.get(path); if (!bytes) throw userError("device.identityMismatch"); const record = openSyncRecord<SyncDeviceInfo>(key, this.vaultId, `device:${deviceId}`, JSON.parse(new TextDecoder().decode(bytes))); try { await this.client.delete(path); } catch (error) { try { await this.client.put(path, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `device:${deviceId}`, { ...record, revokedAt: new Date().toISOString() })))); } catch { throw error; } } }
  /** 删除未被当前主 head 或设备 head 引用的加密上传残留；恢复区独立存放，不受影响。 */
  async purgeOrphanObjects(key: Uint8Array): Promise<number> {
    const prefix = `${this.namespaceDir}/`;
    const list = async (sub: string): Promise<Array<{ full: string; relative: string }>> => (await this.client.listKeys(prefix + sub)).map((full) => ({ full, relative: full.slice(prefix.length) }));
    const main = await this.readMainHead(key);
    const headDigests = new Set<string>();
    for (const entry of main?.entries ?? []) if (entry.objectDigest) headDigests.add(entry.objectDigest);
    const legacy = (await list("objects/")).filter((item) => /^objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/.test(item.relative));
    const blobs = (await list("blobs/")).filter((item) => /^blobs\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/.test(item.relative));
    const existingDigests = new Set([
      ...legacy.map((item) => item.relative.split("/").pop()!.slice(0, -5)),
      ...blobs.map((item) => item.relative.slice("blobs/".length + 3, -5)),
    ]);
    for (const digest of headDigests) if (!existingDigests.has(digest)) throw userError("object.headMissing");
    const chunks = (await list("chunks/")).filter((item) => /^chunks\/[0-9a-f]{32}\/[0-9a-f]{64}\.json$/.test(item.relative));
    const sessions = (await list("sessions/")).filter((item) => /^sessions\/[0-9a-f]{32}\.json$/.test(item.relative));
    const activeSessions = new Set<string>();
    const expiredSessions: Array<{ full: string; relative: string }> = [];
    for (const item of sessions) {
      const sessionId = item.relative.slice("sessions/".length, -5);
      const record = readUploadSessionRecord(await this.readSealed<UploadSessionRecord>(key, `upload-session:${sessionId}`, item.full));
      if (record.sessionId !== sessionId || record.vaultId !== this.vaultId) throw new Error("Upload session identity mismatch");
      if (isUploadSessionExpired(record, this.options.now())) expiredSessions.push(item); else activeSessions.add(sessionId);
    }
    const referencedChunks = new Set<string>();
    for (const item of blobs) {
      const digest = item.relative.slice("blobs/".length + 3, -5);
      if (!headDigests.has(digest)) continue;
      const record = readChunkedBlobRecord(await this.readSealed<ChunkedBlobRecord>(key, "blob-v2", item.full, digest));
      for (const chunk of record.chunks) referencedChunks.add(`chunks/${record.sessionId}/${chunk.digest}.json`);
    }
    const recoveryMeta = (await list("recovery-meta/")).filter((item) => /^recovery-meta\/[0-9a-f]{32}\.json$/.test(item.relative));
    const recoveryChunks = (await list("recovery-chunks/")).filter((item) => /^recovery-chunks\/[0-9a-f]{32}\/[0-9a-f]{64}\.json$/.test(item.relative));
    const referencedRecoveryChunks = new Set<string>();
    for (const item of recoveryMeta) {
      const id = item.relative.slice("recovery-meta/".length, -5);
      const record = readRecoveryV2Record(await this.readSealed<RecoveryV2Record>(key, `recovery-v2:${id}`, item.full));
      for (const chunk of record.chunks) referencedRecoveryChunks.add(`recovery-chunks/${id}/${chunk.digest}.json`);
    }
    let removed = 0;
    for (const item of legacy) { const digest = item.relative.split("/").pop()!.slice(0, -5); if (!headDigests.has(digest)) { await this.client.delete(item.full); removed += 1; } }
    for (const item of blobs) { const digest = item.relative.split("/").pop()!.slice(0, -5); if (!headDigests.has(digest)) { await this.client.delete(item.full); removed += 1; } }
    for (const item of expiredSessions) { await this.client.delete(item.full); removed += 1; }
    const protectedPrefixes = [...activeSessions].map((id) => `chunks/${id}/`);
    for (const item of chunks) if (!referencedChunks.has(item.relative) && !protectedPrefixes.some((value) => item.relative.startsWith(value))) { await this.client.delete(item.full); removed += 1; }
    for (const item of recoveryChunks) if (!referencedRecoveryChunks.has(item.relative)) { await this.client.delete(item.full); removed += 1; }
    if (this.options.checkpoints) { try { await this.options.checkpoints.purgeExpired(UPLOAD_SESSION_TTL_MS, this.options.now()); } catch { /* Best effort; upload checkpoints are local-only metadata. */ } }
    return removed;
  }
  /** Authorization check for one known device: one GET instead of LIST plus every device GET. */
  async getDevice(key: Uint8Array, deviceId: string): Promise<SyncDeviceInfo | null> {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) throw userError("device.invalid");
    const bytes = await this.client.get(`${this.namespaceDir}/devices/${deviceId}.json`);
    if (!bytes) return null;
    const device = openSyncRecord<SyncDeviceInfo>(key, this.vaultId, `device:${deviceId}`, JSON.parse(new TextDecoder().decode(bytes)));
    if (device.deviceId !== deviceId) throw userError("device.identityMismatch");
    return device;
  }
  async isDeviceActive(key: Uint8Array, deviceId: string): Promise<boolean> {
    const device = await this.getDevice(key, deviceId);
    return device !== null && !device.revokedAt;
  }
  async listDevices(key: Uint8Array): Promise<SyncDeviceInfo[]> {
    const keys = (await this.client.listKeys(`${this.namespaceDir}/devices/`)).filter((key) => /^devices\/[A-Za-z0-9_-]{8,64}\.json$/.test(key.slice(this.namespaceDir.length + 1)));
    const result: SyncDeviceInfo[] = [];
    for (const full of keys) {
      const id = full.split("/").pop()!.slice(0, -5);
      const device = await this.getDevice(key, id);
      if (device && !device.revokedAt) result.push(device);
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }
  /** 恢复区：远端共享 7 天副本；路径元数据与文件内容均在该加密记录内。 */
  async putRecovery(key: Uint8Array, input: { originalPath: string; reason: string; deviceId: string; data: Uint8Array; now?: Date }): Promise<OssRecoverySummary> {
    const id = toHex(randomBytes(16));
    const summary: OssRecoverySummary = { id, originalPath: input.originalPath, reason: input.reason, deletedAt: (input.now ?? this.options.now()).toISOString(), size: input.data.byteLength, hash: toHex(sha256(input.data)) };
    if (this.options.largeFileChunking && input.data.byteLength > this.options.chunkThreshold && input.data.byteLength > 0) {
      const chunkSize = this.options.chunkSize;
      const chunks: RecoveryV2Record["chunks"] = await mapInBatches(chunkRanges(input.data.byteLength, chunkSize), this.options.chunkUploadConcurrency, async (range) => {
        const slice = input.data.slice(range.offset, range.offset + range.length);
        const sealed = this.sealBytes(key, `recovery-chunk:${id}:${range.index}`, { data: toBase64(slice) });
        await this.client.put(`${this.namespaceDir}/${recoveryV2ChunkPath(id, sealed.digest)}`, sealed.bytes);
        return { index: range.index, digest: sealed.digest, hash: toHex(sha256(slice)), size: range.length };
      });
      const record: RecoveryV2Record = { format: "snapvault-sync-recovery-v2", ...summary, deviceId: input.deviceId, chunkSize, chunks };
      readRecoveryV2Record(record);
      await this.putSealed(key, `recovery-v2:${id}`, record, `${this.namespaceDir}/${recoveryV2MetaPath(id)}`);
      return summary;
    }
    const item: OssRecoveryStored = { ...summary, deviceId: input.deviceId, dataBase64: toBase64(input.data) };
    await this.client.put(`${this.namespaceDir}/recovery/${id}.json`, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `recovery:${id}`, item))));
    return summary;
  }
  async listRecovery(key: Uint8Array): Promise<OssRecoverySummary[]> {
    const legacyPrefix = `${this.namespaceDir}/recovery/`;
    const v2Prefix = `${this.namespaceDir}/recovery-meta/`;
    const [legacyKeys, v2Keys] = await Promise.all([this.client.listKeys(legacyPrefix), this.client.listKeys(v2Prefix)]);
    const legacyPaths = legacyKeys.filter((keyPath) => /^[0-9a-f]{32}\.json$/.test(keyPath.slice(legacyPrefix.length)));
    const v2Paths = v2Keys.filter((keyPath) => /^[0-9a-f]{32}\.json$/.test(keyPath.slice(v2Prefix.length)));
    const [legacyItems, v2Items] = await Promise.all([
      mapInBatches(legacyPaths, 6, async (full): Promise<OssRecoverySummary | null> => {
        const id = full.slice(legacyPrefix.length, -5);
        const bytes = await this.client.get(full); if (!bytes) return null;
        const item = openSyncRecord<OssRecoveryStored>(key, this.vaultId, `recovery:${id}`, JSON.parse(new TextDecoder().decode(bytes)));
        if (item.id !== id) throw userError("recovery.identityMismatchShort");
        const { dataBase64: _d, deviceId: _device, ...summary } = item; return summary;
      }),
      mapInBatches(v2Paths, 6, async (full): Promise<OssRecoverySummary> => {
        const id = full.slice(v2Prefix.length, -5);
        const record = readRecoveryV2Record(await this.readSealed<RecoveryV2Record>(key, `recovery-v2:${id}`, full));
        if (record.id !== id) throw userError("recovery.identityMismatchShort");
        const { deviceId: _device, chunkSize: _chunkSize, chunks: _chunks, format: _format, ...summary } = record; return summary;
      }),
    ]);
    return [...legacyItems.filter((item): item is OssRecoverySummary => item !== null), ...v2Items].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }
  /** 解密并校验恢复区内容；只有哈希一致才交给界面写入 Vault。 */
  async getRecoveryData(key: Uint8Array, id: string): Promise<OssRecoveryStored> {
    if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid");
    const legacyBytes = await this.client.get(`${this.namespaceDir}/recovery/${id}.json`);
    if (legacyBytes) {
      const item = openSyncRecord<OssRecoveryStored>(key, this.vaultId, `recovery:${id}`, JSON.parse(new TextDecoder().decode(legacyBytes)));
      if (item.id !== id) throw userError("recovery.identityMismatchShort");
      if (toHex(sha256(fromBase64(item.dataBase64))) !== item.hash) throw userError("recovery.hashMismatch");
      return item;
    }
    const record = readRecoveryV2Record(await this.readSealed<RecoveryV2Record>(key, `recovery-v2:${id}`, `${this.namespaceDir}/${recoveryV2MetaPath(id)}`));
    if (record.id !== id) throw userError("recovery.identityMismatchShort");
    const data = new Uint8Array(record.size); let offset = 0;
    for (const chunk of record.chunks) {
      const payload = await this.readSealed<{ data: string }>(key, `recovery-chunk:${id}:${chunk.index}`, `${this.namespaceDir}/${recoveryV2ChunkPath(id, chunk.digest)}`, chunk.digest);
      const part = fromBase64(payload.data);
      if (part.byteLength !== chunk.size || toHex(sha256(part)) !== chunk.hash) throw userError("recovery.hashMismatch");
      data.set(part, offset); offset += part.byteLength;
    }
    if (offset !== record.size || toHex(sha256(data)) !== record.hash) throw userError("recovery.hashMismatch");
    return { id: record.id, originalPath: record.originalPath, reason: record.reason, deletedAt: record.deletedAt, deviceId: record.deviceId, size: record.size, hash: record.hash, dataBase64: toBase64(data) };
  }
  async removeRecovery(key: Uint8Array, id: string): Promise<void> {
    if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid");
    const legacyPath = `${this.namespaceDir}/recovery/${id}.json`;
    const legacyBytes = await this.client.get(legacyPath);
    if (legacyBytes) {
      const item = openSyncRecord<OssRecoveryStored>(key, this.vaultId, `recovery:${id}`, JSON.parse(new TextDecoder().decode(legacyBytes)));
      if (item.id !== id) throw userError("recovery.identityMismatchShort");
      await this.client.delete(legacyPath); return;
    }
    const metaPath = `${this.namespaceDir}/${recoveryV2MetaPath(id)}`;
    const record = readRecoveryV2Record(await this.readSealed<RecoveryV2Record>(key, `recovery-v2:${id}`, metaPath));
    if (record.id !== id) throw userError("recovery.identityMismatchShort");
    await this.client.delete(metaPath);
    await mapInBatches(record.chunks, Math.max(1, Math.min(4, this.options.chunkUploadConcurrency)), async (chunk) => {
      await this.client.delete(`${this.namespaceDir}/${recoveryV2ChunkPath(id, chunk.digest)}`);
    });
  }
  /** 仅在下一次同步成功或明确清理时调用；到期边界由调用方时钟决定。 */
  async purgeRecovery(key: Uint8Array, now: Date = new Date()): Promise<OssRecoverySummary[]> {
    const items = await this.listRecovery(key);
    const expired = items.filter((item) => now.getTime() - Date.parse(item.deletedAt) > 7 * 24 * 60 * 60 * 1000);
    await mapInBatches(expired, 4, async (item) => { await this.removeRecovery(key, item.id); });
    return expired;
  }
}

export interface OssRecoverySummary { id: string; originalPath: string; reason: string; deletedAt: string; size: number; hash: string; }
export interface OssRecoveryStored extends OssRecoverySummary { deviceId: string; dataBase64: string; }
