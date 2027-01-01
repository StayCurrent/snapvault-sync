import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("1.0.32 desktop operation and connection editing layout", () => {
  it("groups Sync now and Sync in background as paired controls", async () => {
    const source = await read("src/ui/strategy-guide.ts");
    expect(source).toContain("snapvault-sync-operation-primary-group");
    expect(source).toContain("snapvault-sync-operation-secondary-group");
    expect(source).toContain('primaryGroup.createEl("button"');
    expect(source).toContain('secondaryGroup.createEl("button"');
    expect(source).toContain('secondaryGroup.createDiv({ cls: "snapvault-sync-background-hint"');
    const css = await read("styles.css");
    for (const token of [
      "grid-template-columns: minmax(0, 1fr) auto",
      ".snapvault-sync-operation-primary-group { flex: 0 0 148px; align-items: stretch; }",
      ".snapvault-sync-operation-secondary-group { flex: 0 0 148px; align-items: stretch; }",
      "1.0.32：窄窗口沿用同一组并排操作按钮",
      "flex-direction: row;\n    align-items: stretch;\n    justify-content: stretch;\n    width: 100%;",
    ]) expect(css).toContain(token);
  });

  it("gives connection editing its own padded body and responsive field layout", async () => {
    const modal = await read("src/ui/connection-edit-modal.ts");
    expect(modal).toContain('snapvault-sync-connection-edit-body');
    expect(modal).toContain('snapvault-sync-connection-edit-intro');
    expect(modal).toContain('snapvault-sync-connection-edit-footer');
    expect(modal).toContain("new Setting(body)");
    const css = await read("styles.css");
    for (const token of [
      ".modal.snapvault-sync-connection-edit-modal",
      "width: min(760px, 94vw);",
      "padding: 22px 32px 26px;",
      ".snapvault-sync-connection-edit-body .setting-item",
      "max-width: 320px;",
      "@media (max-width: 720px)",
    ]) expect(css).toContain(token);
  });
});
