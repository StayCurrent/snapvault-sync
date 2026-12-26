import { describe, expect, it } from "vitest";
import { buildDeviceInfo, generateDeviceId, normalizeDeviceName } from "../src/core/device-identity";

describe("设备身份与显示信息", () => {
  it("生成随机且符合协议文件名约束的设备 ID", () => {
    const a = generateDeviceId();
    const b = generateDeviceId();
    expect(a).toMatch(/^device-[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(a).not.toContain("@");
  });
  it("保留中文设备名并规范化空白、限制长度", () => {
    expect(normalizeDeviceName("  我的   手机  ")).toBe("我的 手机");
    expect(() => normalizeDeviceName("   ")).toThrow();
    expect(() => normalizeDeviceName("x".repeat(81))).toThrow();
  });
  it("登记加入时间与最后出现时间且标明平台", () => {
    const info = buildDeviceInfo({ deviceId: "device-01234567", name: "手机 · StayCurrent", platform: "mobile", os: "Android", appVersion: "0.1.0", joinedAt: "2026-12-25T10:00:00.000Z", now: new Date("2026-12-25T11:00:00.000Z") });
    expect(info).toMatchObject({ platform: "mobile", joinedAt: "2026-12-25T10:00:00.000Z", lastSeenAt: "2026-12-25T11:00:00.000Z" });
    const fresh = buildDeviceInfo({ name: "桌面", platform: "desktop", appVersion: "0.1.0" });
    expect(fresh.deviceId).toMatch(/^device-[0-9a-f]{32}$/);
    expect(fresh.joinedAt).toBe(fresh.lastSeenAt);
  });
});
