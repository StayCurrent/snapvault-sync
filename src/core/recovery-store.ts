import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "@noble/hashes/utils.js";
import { fromBase64, sha256, toBase64, toHex } from "./recovery-imports";
import { utf8 } from "./sync-code";
import { openSyncRecord, sealSyncRecord, type EncryptedJsonRecord } from "./sync-protocol";
import { userError } from "../i18n/errors";

/** 恢复区保留时长：从进入恢复区起 7×24 小时。到期清理只在下次同步时发生。 */
export const RECOVERY_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export type RecoveryReason = "deleted" | "overwritten" | "merged" | "conflict-discarded";

export interface RecoveryItem {
  id: string;
  originalPath: string;
  reason: RecoveryReason;
  deletedAt: string;
  deviceId: string;
  size: number;
  hash: string;
  dataBase64: string;
}
export type RecoverySummary = Omit<RecoveryItem, "dataBase64">;

/**
 * 7 天共享加密恢复区（桌面本地/NAS 仓库存储适配）。
 * 这是同步仓库里的旧文件内容副本，不依赖操作系统回收站，任何已加入设备都可用同步密钥恢复。
 */
export class EncryptedRecoveryStore {
  private readonly directory: string;
  constructor(private readonly root: string, private readonly namespaceDir: string, private readonly vaultId: string) {
    if (!path.isAbsolute(root)) throw userError("path.repoRootAbsolute");
    this.directory = path.join(namespaceDir, "recovery");
  }

  /** 在真正覆盖/删除前写入旧内容；写失败时上层必须中止破坏性操作。 */
  async put(key: Uint8Array, input: { originalPath: string; reason: RecoveryReason; deviceId: string; data: Uint8Array; now?: Date; ttlMs?: number }): Promise<RecoverySummary> {
    const id = toHex(randomBytes(16));
    const hash = toHex(sha256(input.data));
    const item: RecoveryItem = {
      id,
      originalPath: input.originalPath,
      reason: input.reason,
      deletedAt: (input.now ?? new Date()).toISOString(),
      deviceId: input.deviceId,
      size: input.data.byteLength,
      hash,
      dataBase64: toBase64(input.data),
    };
    const record = sealSyncRecord(key, this.vaultId, `recovery:${id}`, { ...item, ttlMs: input.ttlMs ?? RECOVERY_RETENTION_MS });
    await fs.mkdir(this.directory, { recursive: true });
    await fs.writeFile(path.join(this.directory, `${id}.json`), utf8(JSON.stringify(record)), { flag: "wx", mode: 0o600 });
    const { dataBase64: _omit, ...summary } = item;
    return summary;
  }

  private async read(key: Uint8Array, id: string): Promise<RecoveryItem & { ttlMs: number }> {
    if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid");
    const record = JSON.parse(await fs.readFile(path.join(this.directory, `${id}.json`), "utf8")) as EncryptedJsonRecord;
    return openSyncRecord(key, this.vaultId, `recovery:${id}`, record);
  }

  async list(key: Uint8Array): Promise<RecoverySummary[]> {
    let names: string[] = [];
    try { names = await fs.readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const items: RecoverySummary[] = [];
    for (const name of names.sort()) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      const { dataBase64: _omit, ttlMs: _ttl, ...summary } = await this.read(key, name.slice(0, -5));
      if (summary.id !== name.slice(0, -5)) throw userError("recovery.identityMismatch");
      items.push(summary);
    }
    return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** 只读出副本并校验哈希；应用层负责恢复到原路径或用户确认的新路径，绝不自动覆盖活文件。 */
  async readData(key: Uint8Array, id: string): Promise<RecoveryItem> {
    const item = await this.read(key, id);
    if (toHex(sha256(fromBase64(item.dataBase64))) !== item.hash) throw userError("recovery.hashMismatch");
    return item;
  }

  /** 清理到期项目，仅在同步或用户明确清空恢复区时调用。 */
  async purgeExpired(key: Uint8Array, now: Date = new Date()): Promise<RecoverySummary[]> {
    let names: string[] = [];
    try { names = await fs.readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const purged: RecoverySummary[] = [];
    for (const name of names.sort()) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      const item = await this.read(key, id);
      if (now.getTime() - Date.parse(item.deletedAt) > item.ttlMs) {
        const { dataBase64: _omit, ttlMs: _ttl, ...summary } = item;
        await fs.rm(path.join(this.directory, name), { force: true });
        purged.push(summary);
      }
    }
    return purged;
  }

  /** 用户确认恢复成功后，从恢复区移除这一份副本；写入 Vault 失败时不能提前调用。 */
  async remove(key: Uint8Array, id: string): Promise<void> {
    await this.read(key, id); // 先验证密钥、身份与密文，避免误删不可读记录
    await fs.rm(path.join(this.directory, `${id}.json`), { force: true });
  }
}
