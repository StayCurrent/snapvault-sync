import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "@noble/hashes/utils.js";
import { fromBase64, sha256, toBase64, toHex } from "./recovery-imports";
import { utf8 } from "./sync-code";
import { openSyncRecord, sealSyncRecord, type EncryptedJsonRecord } from "./sync-protocol";
import { userError } from "../i18n/errors";
import { chunkRanges, type BlobChunkDescriptor } from "./chunked-blob";
import { mapInBatches } from "./bounded";
import { readRecoveryV2Record, type RecoveryV2Record } from "./chunked-recovery";
import { resolveRepositoryOptions, type EncryptedRepositoryOptions, type ResolvedEncryptedRepositoryOptions } from "./encrypted-repo-options";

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
 * 新格式把元数据与文件块分开，列表不再解密整个大文件；旧格式继续可读。
 */
export class EncryptedRecoveryStore {
  private readonly directory: string;
  private readonly options: ResolvedEncryptedRepositoryOptions;
  constructor(private readonly root: string, private readonly namespaceDir: string, private readonly vaultId: string, options: EncryptedRepositoryOptions = {}) {
    if (!path.isAbsolute(root)) throw userError("path.repoRootAbsolute");
    this.directory = path.join(namespaceDir, "recovery");
    this.options = resolveRepositoryOptions(options);
  }
  private v1File(id: string): string { return path.join(this.directory, `${id}.json`); }
  private v2MetaFile(id: string): string { return path.join(this.namespaceDir, "recovery-meta", `${id}.json`); }
  private v2ChunkDir(id: string): string { return path.join(this.namespaceDir, "recovery-chunks", id); }
  private v2ChunkFile(id: string, digest: string): string { return path.join(this.v2ChunkDir(id), `${digest}.json`); }
  private async atomicWrite(file: string, content: Uint8Array): Promise<void> {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${toHex(randomBytes(8))}.tmp`;
    await fs.writeFile(temp, content, { mode: 0o600 });
    try { await fs.rename(temp, file); }
    catch (error) { await fs.rm(temp, { force: true }); throw error; }
  }
  private async writeSealed(key: Uint8Array, purpose: string, value: unknown, file: string): Promise<void> {
    await this.atomicWrite(file, utf8(JSON.stringify(sealSyncRecord(key, this.vaultId, purpose, value))));
  }
  private async readSealed<T>(key: Uint8Array, purpose: string, file: string, digest?: string): Promise<T> {
    const bytes = await fs.readFile(file);
    if (digest && toHex(sha256(bytes)) !== digest) throw userError("object.encryptedDigestMismatch");
    return openSyncRecord<T>(key, this.vaultId, purpose, JSON.parse(new TextDecoder().decode(bytes)) as EncryptedJsonRecord);
  }
  private async readV1(key: Uint8Array, id: string): Promise<(RecoveryItem & { ttlMs?: number }) | null> {
    if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid");
    try { return await this.readSealed<RecoveryItem & { ttlMs?: number }>(key, `recovery:${id}`, this.v1File(id)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  private async readV2(key: Uint8Array, id: string): Promise<RecoveryV2Record> {
    if (!/^[0-9a-f]{32}$/.test(id)) throw userError("recovery.idInvalid");
    const record = readRecoveryV2Record(await this.readSealed<RecoveryV2Record>(key, `recovery-v2:${id}`, this.v2MetaFile(id)));
    if (record.id !== id) throw userError("recovery.identityMismatch");
    return record;
  }
  /** 在真正覆盖/删除前写入旧内容；写失败时上层必须中止破坏性操作。 */
  async put(key: Uint8Array, input: { originalPath: string; reason: RecoveryReason; deviceId: string; data: Uint8Array; now?: Date; ttlMs?: number }): Promise<RecoverySummary> {
    const id = toHex(randomBytes(16));
    const hash = toHex(sha256(input.data));
    const summary = { id, originalPath: input.originalPath, reason: input.reason, deletedAt: (input.now ?? this.options.now()).toISOString(), deviceId: input.deviceId, size: input.data.byteLength, hash };
    const ttlMs = input.ttlMs ?? RECOVERY_RETENTION_MS;
    if (this.options.largeFileChunking && input.data.byteLength > this.options.chunkThreshold && input.data.byteLength > 0) {
      const chunks: BlobChunkDescriptor[] = await mapInBatches(chunkRanges(input.data.byteLength, this.options.chunkSize), this.options.chunkUploadConcurrency, async (range) => {
        const slice = input.data.slice(range.offset, range.offset + range.length);
        const record = sealSyncRecord(key, this.vaultId, `recovery-chunk:${id}:${range.index}`, { data: toBase64(slice) });
        const bytes = utf8(JSON.stringify(record)); const digest = toHex(sha256(bytes));
        await this.atomicWrite(this.v2ChunkFile(id, digest), bytes);
        return { index: range.index, digest, hash: toHex(sha256(slice)), size: range.length };
      });
      const record: RecoveryV2Record = { format: "snapvault-sync-recovery-v2", ...summary, chunkSize: this.options.chunkSize, chunks, ttlMs };
      readRecoveryV2Record(record);
      await this.writeSealed(key, `recovery-v2:${id}`, record, this.v2MetaFile(id));
      return summary;
    }
    const item = { ...summary, dataBase64: toBase64(input.data), ttlMs };
    await this.writeSealed(key, `recovery:${id}`, item, this.v1File(id));
    return summary;
  }
  private async entries(key: Uint8Array): Promise<Array<{ summary: RecoverySummary; ttlMs: number }>> {
    const items: Array<{ summary: RecoverySummary; ttlMs: number }> = [];
    let names: string[] = [];
    try { names = await fs.readdir(this.directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    for (const name of names.sort()) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      const id = name.slice(0, -5); const item = await this.readV1(key, id); if (!item) continue;
      const { dataBase64: _omit, ttlMs, ...summary } = item;
      if (summary.id !== id) throw userError("recovery.identityMismatch");
      items.push({ summary, ttlMs: ttlMs ?? RECOVERY_RETENTION_MS });
    }
    let v2Names: string[] = [];
    const metaDir = path.join(this.namespaceDir, "recovery-meta");
    try { v2Names = await fs.readdir(metaDir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    for (const name of v2Names.sort()) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      const id = name.slice(0, -5); const record = await this.readV2(key, id);
      const summary: RecoverySummary = { id: record.id, originalPath: record.originalPath, reason: record.reason as RecoveryReason, deletedAt: record.deletedAt, deviceId: record.deviceId, size: record.size, hash: record.hash };
      const { ttlMs } = record;
      items.push({ summary, ttlMs: ttlMs ?? RECOVERY_RETENTION_MS });
    }
    return items;
  }
  async list(key: Uint8Array): Promise<RecoverySummary[]> { return (await this.entries(key)).map((item) => item.summary).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)); }
  /** 只读出副本并校验哈希；应用层负责恢复到原路径或用户确认的新路径，绝不自动覆盖活文件。 */
  async readData(key: Uint8Array, id: string): Promise<RecoveryItem> {
    const legacy = await this.readV1(key, id);
    if (legacy) {
      if (toHex(sha256(fromBase64(legacy.dataBase64))) !== legacy.hash) throw userError("recovery.hashMismatch");
      return { id: legacy.id, originalPath: legacy.originalPath, reason: legacy.reason, deletedAt: legacy.deletedAt, deviceId: legacy.deviceId, size: legacy.size, hash: legacy.hash, dataBase64: legacy.dataBase64 };
    }
    const record = await this.readV2(key, id); const data = new Uint8Array(record.size); let offset = 0;
    for (const chunk of record.chunks) {
      const payload = await this.readSealed<{ data: string }>(key, `recovery-chunk:${id}:${chunk.index}`, this.v2ChunkFile(id, chunk.digest), chunk.digest);
      const part = fromBase64(payload.data);
      if (part.byteLength !== chunk.size || toHex(sha256(part)) !== chunk.hash) throw userError("recovery.hashMismatch");
      data.set(part, offset); offset += part.byteLength;
    }
    if (offset !== record.size || toHex(sha256(data)) !== record.hash) throw userError("recovery.hashMismatch");
    return { id: record.id, originalPath: record.originalPath, reason: record.reason as RecoveryReason, deletedAt: record.deletedAt, deviceId: record.deviceId, size: record.size, hash: record.hash, dataBase64: toBase64(data) };
  }
  /** 清理到期项目，仅在同步或用户明确清空恢复区时调用。 */
  async purgeExpired(key: Uint8Array, now: Date = new Date()): Promise<RecoverySummary[]> {
    const purged: RecoverySummary[] = [];
    for (const item of await this.entries(key)) {
      if (now.getTime() - Date.parse(item.summary.deletedAt) > item.ttlMs) {
        await this.remove(key, item.summary.id); purged.push(item.summary);
      }
    }
    return purged;
  }
  /** 用户确认恢复成功后，从恢复区移除这一份副本；写入 Vault 失败时不能提前调用。 */
  async remove(key: Uint8Array, id: string): Promise<void> {
    const legacy = await this.readV1(key, id);
    if (legacy) { if (legacy.id !== id) throw userError("recovery.identityMismatch"); await fs.rm(this.v1File(id), { force: true }); return; }
    const record = await this.readV2(key, id);
    if (record.id !== id) throw userError("recovery.identityMismatch");
    await fs.rm(this.v2MetaFile(id), { force: true });
    await fs.rm(this.v2ChunkDir(id), { recursive: true, force: true });
  }
  /** 清理崩溃遗留的分块恢复数据；元数据损坏时失败关闭，不删除可能仍被引用的块。 */
  async purgeOrphanChunks(key: Uint8Array): Promise<number> {
    const metaDir = path.join(this.namespaceDir, "recovery-meta");
    let metaNames: string[] = [];
    try { metaNames = await fs.readdir(metaDir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const referenced = new Set<string>();
    for (const name of metaNames) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue;
      const id = name.slice(0, -5); const record = await this.readV2(key, id);
      for (const chunk of record.chunks) referenced.add(this.v2ChunkFile(id, chunk.digest));
    }
    let removed = 0; const root = path.join(this.namespaceDir, "recovery-chunks");
    let ids: string[] = [];
    try { ids = await fs.readdir(root); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
    for (const id of ids) {
      const directory = path.join(root, id); let names: string[] = [];
      try { names = await fs.readdir(directory); } catch { continue; }
      for (const name of names) {
        const file = path.join(directory, name);
        if (!/^[0-9a-f]{64}\.json$/.test(name) || !referenced.has(file)) { await fs.rm(file, { force: true }); removed += 1; }
      }
    }
    return removed;
  }
}
