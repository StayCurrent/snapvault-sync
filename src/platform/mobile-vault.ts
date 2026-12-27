import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "../core/sync-code";
import type { SyncEntry } from "../core/sync-plan";
import type { SyncPlatform } from "../core/transfer-scheduler";
import { userError } from "../i18n/errors";

/** 移动端 Vault 的最小抽象：路径始终为 Vault 相对 POSIX 路径，不需要 Node fs 或绝对路径。 */
export interface MobileVaultBackend {
  listFiles(): Promise<string[]>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, data: Uint8Array): Promise<void>;
  exists(path: string): Promise<boolean>;
  remove(path: string): Promise<void>;
  ensureFolder(path: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  /** 列出指定隐藏/普通目录下所有文件（Vault 相对路径），用于移动端事务恢复。 */
  listAllFiles(prefix: string): Promise<string[]>;
  removeFolder(path: string): Promise<void>;
}
/** 纯字符串路径校驗，不能在移动端引入带 node:fs 的桌面模块。 */
function isSyncCandidatePath(relativePath: string): boolean {
  if (!relativePath || relativePath.includes("\\") || relativePath.startsWith("/") || relativePath.endsWith("/")) return false;
  return relativePath.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.startsWith("."));
}
export interface MobileVaultFile extends SyncEntry { mtimeMs: number; kind: "note" | "attachment"; }

/** 在桌面 Node 与移动 WebView 都兼容的扫描：只算哈希/大小，不依赖 node:path/fs。 */
export async function scanMobileVault(backend: MobileVaultBackend, signal?: AbortSignal): Promise<MobileVaultFile[]> {
  const result: MobileVaultFile[] = [];
  for (const file of (await backend.listFiles()).sort()) {
    signal?.throwIfAborted();
    if (!isSyncCandidatePath(file) || file.startsWith(".snapvault-sync-local/")) continue;
    const data = await backend.readBinary(file);
    const extension = file.includes(".") ? file.slice(file.lastIndexOf(".")).toLowerCase() : "";
    result.push({ path: file, hash: toHex(sha256(data)), size: data.byteLength, mtimeMs: 0, kind: extension === ".md" || extension === ".canvas" ? "note" : "attachment" });
  }
  return result;
}

/**
 * 移动端单文件安全写入层：先写隐藏暂存文件并回读校验，再重命名到最终路径。
 * 不覆盖现有笔记由调用方预检保证；本层用于下载远端变更和用户确认后的恢复。
 */
export async function writeMobileVaultFile(backend: MobileVaultBackend, relativePath: string, data: Uint8Array, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!isSyncCandidatePath(relativePath)) throw userError("path.unsafeMobile", { path: relativePath });
  const parent = relativePath.includes("/") ? relativePath.slice(0, relativePath.lastIndexOf("/")) : "";
  if (parent) await backend.ensureFolder(parent);
  const temp = `${parent ? parent + "/" : ""}.snapvault-sync-${toHex(sha256(data)).slice(0, 16)}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`;
  await backend.writeBinary(temp, data);
  const readback = await backend.readBinary(temp);
  if (toHex(sha256(readback)) !== toHex(sha256(data))) { await backend.remove(temp); throw userError("mobile.stagingHash"); }
  signal?.throwIfAborted();
  // Obsidian DataAdapter 的 rename 在目标存在时行为因平台而异；先确认没有活文件被覆盖。
  if (await backend.exists(relativePath)) { await backend.remove(temp); throw userError("mobile.targetExists"); }
  try { await backend.rename(temp, relativePath); }
  catch (error) {
    // Some Obsidian mobile adapters cannot rename a hidden staging file into its final folder
    // and report a misleading "parent folder doesn't exist". The final file is known absent and
    // the parent was created above, so write it directly and remove the verified temporary file.
    if (!(await backend.exists(relativePath))) { await backend.writeBinary(relativePath, data); await backend.remove(temp); }
    else throw error;
  }
}
export type MobilePlatform = SyncPlatform;
