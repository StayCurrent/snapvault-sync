import type { SyncStrategy } from "./sync-plan";
export interface SyncHistoryEntry {
  at: string; strategy: SyncStrategy; status: "success" | "failed" | "cancelled"; deviceName: string;
  upload?: number; download?: number; deletedLocal?: number; deletedRemote?: number; conflicts?: number; error?: string;
}
export const SYNC_HISTORY_LIMIT = 30;
/** 最新在前；错误只留短摘要，避免无限增长。历史不保存路径、文件名、密钥或内容。 */
export function appendSyncHistory(current: SyncHistoryEntry[] | undefined, entry: SyncHistoryEntry, limit = SYNC_HISTORY_LIMIT): SyncHistoryEntry[] {
  const safe: SyncHistoryEntry = { ...entry, deviceName: entry.deviceName.slice(0, 80), ...(entry.error ? { error: entry.error.slice(0, 240) } : {}) };
  return [safe, ...(current ?? [])].slice(0, limit);
}
