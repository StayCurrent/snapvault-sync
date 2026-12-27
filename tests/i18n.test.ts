import { afterEach, describe, expect, it } from "vitest";
import { getSyncLanguage, localizeText, msg, resolveSyncLanguage, setSyncLanguage } from "../src/i18n";
import { userError } from "../src/i18n/errors";
describe("Sync UI 语言基础", () => {
  afterEach(() => setSyncLanguage("zh"));
  it("auto 按宿主语言选择，显式设置覆盖自动", () => { expect(resolveSyncLanguage("auto", "en-US")).toBe("en"); expect(resolveSyncLanguage("auto", "zh-CN")).toBe("zh"); expect(resolveSyncLanguage("en", "zh-CN")).toBe("en"); expect(resolveSyncLanguage("zh", "en-US")).toBe("zh"); });
  it("消息键和静态词典随语言切换，产品名保持不变", () => { setSyncLanguage("zh"); expect(msg("common.cancel")).toBe("取消"); setSyncLanguage("en"); expect(getSyncLanguage()).toBe("en"); expect(msg("common.cancel")).toBe("Cancel"); expect(localizeText("立即同步")).toBe("Sync now"); expect(localizeText("SnapVault Sync")).toBe("SnapVault Sync"); });
  it("消息目录默认返回英语，切换中文返回中文并替换命名参数", () => {
    setSyncLanguage("en");
    expect(msg("strategy.bidirectional")).toBe("Two-way sync (recommended)");
    expect(msg("sync.completed", { uploaded: 3, downloaded: 2, deletedLocal: 0, deletedRemote: 1, conflicts: 1 })).toBe("Sync complete: uploaded 3 · downloaded 2 · deleted locally 0 · deleted remotely 1 · conflict copies 1");
    setSyncLanguage("zh");
    expect(msg("common.syncNow")).toBe("立即同步");
    expect(msg("mobile.created", { code: "SV-TEST" })).toContain("SV-TEST");
  });
  it("策略短说明不重复粗体策略名，并使用当前语言的分隔符", () => {
    setSyncLanguage("zh");
    expect(msg("strategyGuide.separator")).toBe("：");
    expect(msg("strategyGuide.bidirectional.short")).toBe("任何一端的更改都会同步到其他设备上。");
    expect(msg("strategyGuide.local.short")).toBe("以本地文件为准，覆盖到云端，云端原有的文件会被删除。");
    expect(msg("strategyGuide.remote.short")).toBe("以云端文件为准，本地原有的文件会被删除。");
    for (const key of ["bidirectional", "local", "remote"] as const) {
      const title = msg(`strategy.${key === "bidirectional" ? "bidirectional" : key === "local" ? "localToRemote" : "remoteToLocal"}`);
      expect(`${title}${msg("strategyGuide.separator")}${msg(`strategyGuide.${key}.short`)}`).not.toContain(`${title}${msg("strategyGuide.separator")}${title}`);
    }
    setSyncLanguage("en");
    expect(msg("strategyGuide.separator")).toBe(": ");
    expect(msg("strategyGuide.bidirectional.short")).toBe("A change on either side is synced to the other devices.");
    expect(msg("strategyGuide.local.short")).toBe("Local files are authoritative and replace the cloud; cloud files absent locally are deleted.");
    expect(msg("strategyGuide.remote.short")).toBe("The cloud is authoritative and local files absent from it are deleted.");
  });
  it("核心错误码跟随当前语言且动态参数一致", () => {
    setSyncLanguage("en"); expect(userError("file.localChanged", { path: "a.md" }).message).toBe("A local file changed during sync: a.md");
    expect(userError("state.concurrent").message).toContain("Another device updated");
    setSyncLanguage("zh"); expect(userError("file.localChanged", { path: "a.md" }).message).toContain("a.md"); expect(userError("state.concurrent").message).toContain("其他设备");
  });
});
