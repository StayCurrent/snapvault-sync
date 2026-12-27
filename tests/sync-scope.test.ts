import { describe, expect, it } from "vitest";
import { defaultSyncPreferences, normalizeSyncPreferences } from "../src/core/sync-preferences";
import { filterSyncEntries, isSyncCandidatePath, isSyncConfigPath } from "../src/core/sync-scope";

describe("可选 .obsidian 配置同步安全范围", () => {
  it("默认关闭，普通文件和旧隐藏路径保持原行为", () => {
    expect(defaultSyncPreferences("desktop").syncConfigFolder).toBe(false);
    expect(normalizeSyncPreferences({}, "desktop").syncConfigFolder).toBe(false);
    expect(normalizeSyncPreferences({ syncConfigFolder: true }, "desktop").syncConfigFolder).toBe(true);
    expect(isSyncCandidatePath("Notes/a.md")).toBe(true);
    expect(isSyncCandidatePath(".obsidian/app.json")).toBe(false);
    expect(isSyncCandidatePath(".obsidian/snippets/custom.css")).toBe(false);
    expect(isSyncCandidatePath(".git/config")).toBe(false);
    expect(isSyncCandidatePath("node_modules/pkg/index.js")).toBe(false);
    expect(isSyncCandidatePath("Notes/node_modules/pkg/index.js")).toBe(false);
    expect(isSyncCandidatePath(".trash/a.md")).toBe(false);
  });
  it("启用后仅接受 .obsidian 内的设置与展示资产白名单", () => {
    for (const path of [".obsidian/app.json", ".obsidian/appearance.json", ".obsidian/hotkeys.json", ".obsidian/snippets/custom.css", ".obsidian/themes/Theme/theme.css", ".obsidian/themes/Theme/background.png", ".obsidian/icons/star.svg"]) expect(isSyncCandidatePath(path, true), path).toBe(true);
  });
  it("插件代码/数据、工作区、缓存、密钥、嵌套隐藏目录和可执行脚本永不进入配置范围", () => {
    for (const path of [".obsidian/plugins/dataview/main.js", ".obsidian/plugins/dataview/data.json", ".obsidian/plugins/snapvault-sync/data.json", ".obsidian/workspace.json", ".obsidian/workspace-mobile.json", ".obsidian/workspaces.json", ".obsidian/cache/index.json", ".obsidian/types.json", ".obsidian/themes/Theme/theme.js", ".obsidian/snippets/run.js", ".obsidian/.git/config", ".obsidian/node_modules/pkg/a.json", ".obsidian/../../secret.md", ".git/config", "Notes/.hidden/a.md"]) expect(isSyncConfigPath(path), path).toBe(false);
    expect(isSyncCandidatePath(".obsidian/plugins/dataview/data.json", true)).toBe(false);
    expect(isSyncCandidatePath(".obsidian/workspace.json", true)).toBe(false);
  });
  it("关闭选项时旧基线中的配置项被保留为休眠数据而不参与计划", () => {
    const entries = [{ path: "a.md" }, { path: ".obsidian/app.json" }, { path: ".obsidian/plugins/p/main.js" }];
    expect(filterSyncEntries(entries, false).map((x) => x.path)).toEqual(["a.md"]);
    expect(filterSyncEntries(entries, true).map((x) => x.path)).toEqual(["a.md", ".obsidian/app.json"]);
  });
});
