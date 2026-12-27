import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { ObjectStoreError, type ObjectStoreClient } from "./cloud-connection";
import { fromBase64, toBase64, toHex, utf8, type WrappedVaultKey } from "./sync-code";
import { openSyncRecord, sealSyncRecord, syncNamespace, verifySyncManifest, type EncryptedJsonRecord, type SyncDeviceInfo, type SyncManifest } from "./sync-protocol";
import { userError } from "../i18n/errors";

/**
 * OSS / S3 对象存储上的端到端加密同步仓库（桌面与移动共用，纯 Web 客户端）。
 * 所有文件名只含密文摘要、随机 ID 或非敏感固定名称；不缓存明文到磁盘。
 */
export class OssEncryptedRepository {
  readonly root = "oss";
  readonly namespaceDir: string;
  constructor(readonly client: ObjectStoreClient, readonly vaultId: string, readonly context = "main") { this.namespaceDir = syncNamespace(vaultId, context); }
  private obj(digest: string): string { if (!/^[0-9a-f]{64}$/.test(digest)) throw userError("object.digestInvalid"); return `${this.namespaceDir}/objects/${digest.slice(0, 2)}/${digest}.json`; }
  async initialize(): Promise<void> { /* 对象存储无需预建目录 */ }
  async putRecord(key: Uint8Array, purpose: string, value: unknown): Promise<string> { const record = sealSyncRecord(key, this.vaultId, purpose, value); const bytes = utf8(JSON.stringify(record)); const digest = toHex(sha256(bytes)); await this.client.put(this.obj(digest), bytes); return digest; }
  async getRecord<T>(key: Uint8Array, purpose: string, digest: string): Promise<T> { const bytes = await this.client.get(this.obj(digest)); if (!bytes) throw userError("object.missing"); if (toHex(sha256(bytes)) !== digest) throw userError("object.encryptedDigestMismatch"); return openSyncRecord<T>(key, this.vaultId, purpose, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord); }
  async putBlob(key: Uint8Array, data: Uint8Array): Promise<{ objectDigest: string; hash: string }> { const hash = toHex(sha256(data)); const record = sealSyncRecord(key, this.vaultId, "blob", { data: toBase64(data) }); const bytes = utf8(JSON.stringify(record)); const objectDigest = toHex(sha256(bytes)); await this.client.put(this.obj(objectDigest), bytes); return { objectDigest, hash }; }
  async getBlob(key: Uint8Array, objectDigest: string, expectedHash: string): Promise<Uint8Array> { const data = fromBase64((await this.getRecord<{ data: string }>(key, "blob", objectDigest)).data); if (toHex(sha256(data)) !== expectedHash) throw userError("hash.plaintextMismatch"); return new Uint8Array(data); }
  async initializeWrappedKey(wrapped: WrappedVaultKey): Promise<void> { if (wrapped.format !== "snapvault-sync-key-v1") throw userError("key.unsupported"); await this.client.put(`${this.namespaceDir}/key.json`, utf8(JSON.stringify(wrapped))); }
  async readWrappedKey(): Promise<WrappedVaultKey> { const bytes = await this.client.get(`${this.namespaceDir}/key.json`); if (!bytes) throw userError("key.slotMissing"); const value = JSON.parse(new TextDecoder().decode(bytes)) as WrappedVaultKey; if (value.format !== "snapvault-sync-key-v1" || typeof value.nonce !== "string" || typeof value.ciphertext !== "string") throw userError("key.slotInvalid"); return value; }
  async readMainHead(key: Uint8Array): Promise<SyncManifest | null> { const bytes = await this.client.get(`${this.namespaceDir}/head.json`); if (!bytes) return null; return verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(bytes)))); }
  async publishMainHead(key: Uint8Array, manifest: SyncManifest): Promise<void> {
    verifySyncManifest(manifest); if (manifest.vaultId !== this.vaultId || manifest.context !== this.context) throw userError("identity.mismatch");
    const path = `${this.namespaceDir}/head.json`;
    const currentMeta = await this.client.getWithMeta(path);
    if (currentMeta) {
      const current = verifySyncManifest(openSyncRecord<SyncManifest>(key, this.vaultId, "main-head", JSON.parse(new TextDecoder().decode(currentMeta.body))));
      if (manifest.generation !== current.generation + 1 || manifest.previousDigest !== current.digest) throw userError("state.changed");
      const record = sealSyncRecord(key, this.vaultId, "main-head", manifest);
      try { await this.client.put(path, utf8(JSON.stringify(record)), { ifMatch: currentMeta.etag }); }
      catch (error) { if (error instanceof ObjectStoreError && (error.status === 412 || error.status === 409)) throw userError("state.concurrent"); throw error; }
    } else {
      if (manifest.generation !== 1 || manifest.previousDigest) throw userError("state.notInitialized");
      const record = sealSyncRecord(key, this.vaultId, "main-head", manifest);
      try { await this.client.put(path, utf8(JSON.stringify(record)), { ifNoneMatch: "*" }); }
      catch (error) { if (error instanceof ObjectStoreError && (error.status === 412 || error.status === 409)) throw userError("state.alreadyInitialized"); throw error; }
    }
  }
  async putDevice(key: Uint8Array, device: SyncDeviceInfo): Promise<void> { if (!/^[A-Za-z0-9_-]{8,64}$/.test(device.deviceId) || !device.name.trim() || device.name.length > 80) throw userError("device.invalid"); await this.client.put(`${this.namespaceDir}/devices/${device.deviceId}.json`, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `device:${device.deviceId}`, device)))); }
  /** 移除设备授权记录；必须由另一台仍授权的设备执行。 */
  async removeDevice(key: Uint8Array, deviceId: string): Promise<void> { if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) throw userError("device.invalid"); const path = `${this.namespaceDir}/devices/${deviceId}.json`; const bytes = await this.client.get(path); if (!bytes) throw userError("device.identityMismatch"); const record = openSyncRecord<SyncDeviceInfo>(key, this.vaultId, `device:${deviceId}`, JSON.parse(new TextDecoder().decode(bytes))); try { await this.client.delete(path); } catch (error) { try { await this.client.put(path, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `device:${deviceId}`, { ...record, revokedAt: new Date().toISOString() })))); } catch { throw error; } } }
  /** 删除未被当前主 head 或设备 head 引用的加密上传残留；恢复区独立存放，不受影响。 */
  async purgeOrphanObjects(key: Uint8Array): Promise<number> {
    const referenced = new Set<string>(); const main = await this.readMainHead(key); for (const entry of main?.entries ?? []) if (entry.objectDigest) referenced.add(entry.objectDigest);
    const objectKeys = (await this.client.listKeys(`${this.namespaceDir}/objects/`)).filter((item) => /^objects\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/.test(item.slice(this.namespaceDir.length + 1)));
    let removed = 0; for (const keyPath of objectKeys) { const digest = keyPath.split("/").pop()!.slice(0, -5); if (referenced.has(digest)) continue; await this.client.delete(keyPath); removed += 1; } return removed;
  }
  async listDevices(key: Uint8Array): Promise<SyncDeviceInfo[]> { const keys = (await this.client.listKeys(`${this.namespaceDir}/devices/`)).filter((key) => /^devices\/[A-Za-z0-9_-]{8,64}\.json$/.test(key.slice(this.namespaceDir.length + 1))); const result: SyncDeviceInfo[] = []; for (const full of keys) { const bytes = await this.client.get(full); if (!bytes) continue; const id = full.split("/").pop()!.slice(0, -5); const device = openSyncRecord<SyncDeviceInfo>(key, this.vaultId, `device:${id}`, JSON.parse(new TextDecoder().decode(bytes))); if (device.deviceId !== id) throw userError("device.identityMismatch"); if (!device.revokedAt) result.push(device); } return result.sort((a, b) => a.name.localeCompare(b.name)); }
  /** 恢复区：远端共享 7 天副本；路径元数据与文件内容均在该加密记录内。 */
  async putRecovery(key: Uint8Array, input: { originalPath: string; reason: string; deviceId: string; data: Uint8Array; now?: Date }): Promise<OssRecoverySummary> { const id = toHex(randomBytes(16)); const item: OssRecoveryStored = { id, originalPath: input.originalPath, reason: input.reason, deletedAt: (input.now ?? new Date()).toISOString(), deviceId: input.deviceId, size: input.data.byteLength, hash: toHex(sha256(input.data)), dataBase64: toBase64(input.data) }; await this.client.put(`${this.namespaceDir}/recovery/${id}.json`, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, `recovery:${id}`, item)))); const { dataBase64: _d, ...summary } = item; return summary; }
  async listRecovery(key: Uint8Array): Promise<OssRecoverySummary[]> { const prefix = `${this.namespaceDir}/recovery/`; const keys = (await this.client.listKeys(prefix)).filter((full) => /^[0-9a-f]{32}\.json$/.test(full.slice(prefix.length))); const items: OssRecoverySummary[] = []; for (const full of keys) { const id = full.slice(prefix.length, -5); const bytes = await this.client.get(full); if (!bytes) continue; const item = openSyncRecord<OssRecoveryStored>(key, this.vaultId, `recovery:${id}`, JSON.parse(new TextDecoder().decode(bytes))); if (item.id !== id) throw userError("recovery.identityMismatchShort"); const { dataBase64: _d, ...summary } = item; items.push(summary); } return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)); }
  /** 解密并校验恢复区内容；只有哈希一致才交给界面写入 Vault。 */
  async getRecoveryData(key: Uint8Array, id: string): Promise<OssRecoveryStored> { if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid"); const bytes = await this.client.get(`${this.namespaceDir}/recovery/${id}.json`); if (!bytes) throw userError("object.missing"); const item = openSyncRecord<OssRecoveryStored>(key, this.vaultId, `recovery:${id}`, JSON.parse(new TextDecoder().decode(bytes))); if (item.id !== id) throw userError("recovery.identityMismatchShort"); if (toHex(sha256(fromBase64(item.dataBase64))) !== item.hash) throw userError("recovery.hashMismatch"); return item; }
  async removeRecovery(key: Uint8Array, id: string): Promise<void> { await this.getRecoveryData(key, id); await this.client.delete(`${this.namespaceDir}/recovery/${id}.json`); }
  /** 仅在下一次同步成功或明确清理时调用；到期边界由调用方时钟决定。 */
  async purgeRecovery(key: Uint8Array, now: Date = new Date()): Promise<OssRecoverySummary[]> { const items = await this.listRecovery(key); const expired = items.filter((item) => now.getTime() - Date.parse(item.deletedAt) > 7 * 24 * 60 * 60 * 1000); for (const item of expired) await this.client.delete(`${this.namespaceDir}/recovery/${item.id}.json`); return expired; }
}

export interface OssRecoverySummary { id: string; originalPath: string; reason: string; deletedAt: string; size: number; hash: string; }
export interface OssRecoveryStored extends OssRecoverySummary { deviceId: string; dataBase64: string; }
