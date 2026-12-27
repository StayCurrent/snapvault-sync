import { describe, expect, it } from "vitest";
import { collectConflictCandidates, isMergeableTextConflict, originalPathFromConflict } from "../src/core/conflict-paths";

describe("移动冲突中心路径识别", () => {
  it("识别 Markdown 与 Canvas 冲突副本并还原原名", () => {
    expect(originalPathFromConflict("notes/a.sync-conflict-20261225-235500-ABCD123.md")).toBe("notes/a.md");
    expect(originalPathFromConflict("boards/map.sync-conflict-20261225-23550001-ab12cdn.canvas")).toBe("boards/map.canvas");
    expect(originalPathFromConflict("notes/LICENSE.sync-conflict-20261225-235500-ab12cdn")).toBe("notes/LICENSE");
  });
  it("普通文件、无扩展名和伪造后缀不当成冲突", () => {
    expect(originalPathFromConflict("notes/normal.md")).toBeNull();
    expect(originalPathFromConflict("notes/a.sync-conflict-copy.md")).toBeNull();
    expect(originalPathFromConflict("notes/a.sync-conflict-20261225-2355-abc")).toBeNull();
  });
  it("只对 md 和 canvas 开放手动合并，图片及其他附件不开放", () => {
    expect(isMergeableTextConflict("notes/a.md")).toBe(true);
    expect(isMergeableTextConflict("boards/map.canvas")).toBe(true);
    expect(isMergeableTextConflict("assets/photo.png")).toBe(false);
    expect(isMergeableTextConflict("data.json")).toBe(false);
  });
  it("刚提交的冲突路径即使在 Vault 扫描缓存中尚未出现也立即成为候选", () => {
    const fresh = "notes/同步知识.sync-conflict-20261227-114012-a1b2c3d4e5f6.md";
    expect(collectConflictCandidates(["notes/普通.md"], [fresh])).toEqual([fresh]);
    expect(collectConflictCandidates([fresh, "notes/普通.md", fresh], [])).toEqual([fresh]);
  });
});
