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

/**
 * Desktop-only encrypted repository for a local folder or already-mounted NAS.
 * The root contains only authenticated ciphertext and opaque digests.
 */
export class EncryptedLocalRepository {
  readonly namespaceDir: string;
  constructor(readonly root: string, readonly vaultId: string, readonly context = "main") {
    if (!path.isAbsolute(root)) throw new Error("Sync repository root must be absolute");
    this.namespaceDir = path.join(root, ...syncNamespace(vaultId, context).split("/"));
  }

  async initialize(): Promise<void> {
    await fs.mkdir(path.join(this.namespaceDir, "objects"), { recursive: true });
    await fs.mkdir(path.join(this.namespaceDir, "heads"), { recursive: true });
    await fs.mkdir(path.join(this.namespaceDir, "recovery"), { recursive: true });
  }

  private objectPath(digest: string): string {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Invalid encrypted object digest");
    return path.join(this.namespaceDir, "objects", digest.slice(0, 2), `${digest}.json`);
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
  async putBlob(key: Uint8Array, data: Uint8Array): Promise<{ objectDigest: string; hash: string }> {
    const hash = toHex(sha256(data));
    const record = sealSyncRecord(key, this.vaultId, "blob", { data: toBase64(data) });
    const bytes = utf8(JSON.stringify(record));
    const objectDigest = toHex(sha256(bytes));
    await this.atomicPut(this.objectPath(objectDigest), bytes, true);
    return { objectDigest, hash };
  }

  /** 下载并解密文件内容；同时校验密文摘要与明文哈希，损坏时绝不返回半成品。 */
  async getBlob(key: Uint8Array, objectDigest: string, expectedHash: string): Promise<Uint8Array> {
    const wrapped = await this.getRecord<{ data: string }>(key, "blob", objectDigest);
    const data = fromBase64(wrapped.data);
    if (toHex(sha256(data)) !== expectedHash) throw userError("hash.plaintextMismatch");
    return new Uint8Array(data);
  }

  async listObjectDigests(): Promise<string[]> {
    const root = path.join(this.namespaceDir, "objects");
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
  /** 清理未被任何当前 head 引用的密文对象（中断上传留下的临时缓存）；不会删除恢复区。 */
  async purgeOrphanObjects(key: Uint8Array): Promise<number> {
    const referenced = new Set<string>(); const main = await this.readMainHead(key); for (const entry of main?.entries ?? []) if (entry.objectDigest) referenced.add(entry.objectDigest); for (const head of await this.listHeads(key)) for (const entry of head.entries) if (entry.objectDigest) referenced.add(entry.objectDigest);
    let removed = 0; for (const digest of await this.listObjectDigests()) { if (referenced.has(digest)) continue; await fs.rm(this.objectPath(digest), { force: true }); removed += 1; } return removed;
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
  async publishMainHead(key: Uint8Array, manifest: SyncManifest): Promise<void> {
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
  private recoveryStore(): EncryptedRecoveryStore { return new EncryptedRecoveryStore(this.root, this.namespaceDir, this.vaultId); }
  async putRecovery(key: Uint8Array, input: { originalPath: string; reason: RecoveryReason | string; deviceId: string; data: Uint8Array; now?: Date }): Promise<RecoverySummary> {
    return this.recoveryStore().put(key, { ...input, reason: input.reason as RecoveryReason });
  }
  async listRecovery(key: Uint8Array): Promise<RecoverySummary[]> { return this.recoveryStore().list(key); }
  /** 仅在成功同步或用户明确操作时清理到期项目；不在后台计时器里偷偷删除。 */
  async purgeRecovery(key: Uint8Array, now: Date = new Date()): Promise<RecoverySummary[]> { return this.recoveryStore().purgeExpired(key, now); }
}
