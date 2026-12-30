import { describe, expect, it } from "vitest";
import { defaultSyncPreferences, normalizeSyncPreferences, requiresSafetyConfirmation } from "../src/core/sync-preferences";

describe("Sync 偏好安全默认值", () => {
  it("首次使用为双向同步、每次确认、7 天恢复期和平台并发上限", () => {
    expect(defaultSyncPreferences("desktop")).toMatchObject({ strategy: "bidirectional", confirmBeforeEverySync: true, retentionDays: 7, maxConcurrency: 8 });
    expect(defaultSyncPreferences("desktop").largeFileChunking).toBe(false);
    expect(defaultSyncPreferences("mobile").largeFileChunking).toBe(false);
    expect(defaultSyncPreferences("mobile")).toMatchObject({ maxConcurrency: 4, deviceName: "Phone" });
  });
  it("损坏或未知偏好回落到双向同步而不是危险的覆盖模式，并夹紧并发", () => {
    expect(normalizeSyncPreferences(null, "mobile").strategy).toBe("bidirectional");
    expect(normalizeSyncPreferences({ strategy: "bad" }, "desktop").strategy).toBe("bidirectional");
    expect(normalizeSyncPreferences({ strategy: "remote-to-local", confirmBeforeEverySync: false, maxConcurrency: 999 }, "mobile")).toMatchObject({ strategy: "remote-to-local", confirmBeforeEverySync: false, maxConcurrency: 4 });
    expect(normalizeSyncPreferences({ maxConcurrency: -5 }, "desktop").maxConcurrency).toBe(1);
    expect(normalizeSyncPreferences({ largeFileChunking: "yes" }, "desktop").largeFileChunking).toBe(false);
    expect(normalizeSyncPreferences({ largeFileChunking: true }, "mobile").largeFileChunking).toBe(true);
  });
  it("单向覆盖、删除或大比例变化即使关闭预检也仍需要风险确认", () => {
    expect(requiresSafetyConfirmation("bidirectional", false, false)).toBe(false);
    expect(requiresSafetyConfirmation("bidirectional", true, false)).toBe(true);
    expect(requiresSafetyConfirmation("bidirectional", false, true)).toBe(true);
    expect(requiresSafetyConfirmation("local-to-remote", false, false)).toBe(true);
  });
});
