import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("移动端一次性配对入口与 iPad 可见性回归", () => {
  it("设备区提供明确的添加同步设备入口", async () => {
    const source = await read("src/ui/device-disclosure.ts");
    expect(source).toContain('msg("pairing.addDevice")');
    expect(source).toContain("add.onclick = onAddDevice");
    expect(source).toContain('"pairing.addDeviceDesc"');
  });

  it("主机端把新设备请求作为主视图显示，并在回到前台时立即轮询", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain('msg("pairing.requestTitle")');
    expect(source).toContain('msg("pairing.requestHint")');
    expect(source).toContain("showSyncNotice(requestText, 8000)");
    expect(source).toContain('document.addEventListener("visibilitychange", this.onResume)');
    expect(source).toContain('msg("pairing.hostHint"');
  });

  it("加入端在弹窗内显示发送状态、失败原因和同源提示", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain('msg("pairing.requesting")');
    expect(source).toContain('status.addClass("is-error")');
    expect(source).toContain('msg("pairing.noActiveSession")');
    expect(source).toContain('msg("pairing.joinHint")');
    expect(source).toContain("if (!/^\\d{6}$/.test(oneTime))");
  });

  it("移除其他设备在当前页面内确认，不使用原生 confirm，也不会通过关闭页面来刷新", async () => {
    const source = await read("src/ui/device-disclosure.ts");
    expect(source).not.toContain("window.confirm(");
    expect(source).toContain("snapvault-sync-device-remove-confirm");
    expect(source).toContain('msg("devices.removeConfirmAction")');
    expect(source).toContain('msg("devices.removed"');
    expect(source).toContain("await refresh()");
    expect(source).toContain("if (confirmingRemoval || isSyncActivityActive() || refreshButton.disabled) return;");
    expect(source).toContain('msg("devices.pausedDuringSync")');
  });
});
