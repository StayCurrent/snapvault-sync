import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("移动端冲突中心与同步源选择器回归", () => {
  it("冲突中心、确认和合并共用一个弹窗，底部提供处理与关闭，且不使用原生确认框", async () => {
    const modal = await read("src/ui/mobile-conflict-modal.ts");
    const page = await read("src/ui/mobile-sync-app.ts");
    expect(page).not.toContain("MobileConflictMergeModal");
    expect(page).toContain('from "./mobile-conflict-modal"');
    expect(modal.match(/extends Modal/g)?.length).toBe(1);
    expect(modal).not.toContain("window.confirm(");
    expect(modal).toContain("sv-conflict-detail-actions");
    expect(modal).toContain('msg("conflict.apply")');
    expect(modal).toContain('msg("common.close")');
  });

  it("同步结果弹窗等待关闭完成后再打开冲突中心或恢复区", async () => {
    const result = await read("src/ui/sync-result-modal.ts");
    expect(result).toContain("private pendingOpen?: () => void;");
    expect(result).toContain("this.pendingOpen = this.openConflicts; this.close();");
    expect(result).toContain("window.setTimeout(open, 0)");
  });

  it("移动端同步源标签与下拉框不换行", async () => {
    const css = await read("styles.css");
    expect(css).toContain(".snapvault-sync-source-select-group { flex: 1 1 100%; width: 100%; min-width: 0; max-width: 100%; flex-wrap: nowrap; }");
    expect(css).not.toContain(".snapvault-sync-source-select-group .snapvault-sync-source-select { flex-basis: 100%; width: 100%; }");
    expect(css).toContain(".snapvault-sync-source-select-group { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex: 0 1 auto; min-width: 0; margin-left: auto; }");
    expect(css).toContain(".snapvault-sync-source-select-group .snapvault-sync-source-select { flex: 0 1 280px; width: auto; min-width: 190px; max-width: 340px; height: 33px; margin-left: 0;");
  });
});
