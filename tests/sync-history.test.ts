import { describe, expect, it } from "vitest";
import { appendSyncHistory, SYNC_HISTORY_LIMIT, type SyncHistoryEntry } from "../src/core/sync-history";
describe("同步历史只保留有限元数据", () => {
  const base: SyncHistoryEntry = { at: "2026-12-26T00:00:00.000Z", strategy: "bidirectional", status: "success", deviceName: "ThinkPad", upload: 2, download: 1, deletedLocal: 0, deletedRemote: 1, conflicts: 0 };
  it("最新记录在前，并限制总条数", () => { let all: SyncHistoryEntry[] = []; for (let i = 0; i < SYNC_HISTORY_LIMIT + 5; i += 1) all = appendSyncHistory(all, { ...base, at: `2026-12-26T00:00:${String(i).padStart(2, "0")}.000Z` }); expect(all).toHaveLength(SYNC_HISTORY_LIMIT); expect(all[0]!.at).toContain(":34."); });
  it("错误摘要与设备名会截断，历史对象没有文件内容或路径字段", () => { const entry = appendSyncHistory([], { ...base, status: "failed", error: "x".repeat(500), deviceName: "d".repeat(120) })[0]!; expect(entry.error).toHaveLength(240); expect(entry.deviceName).toHaveLength(80); expect(Object.keys(entry).sort()).toEqual(["at", "conflicts", "deletedLocal", "deletedRemote", "deviceName", "download", "error", "status", "strategy", "upload"]); });
});
