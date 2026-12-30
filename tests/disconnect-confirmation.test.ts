import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("disconnect this device confirmation (requirement 49)", () => {
  it("offers cancel as the safe path and a separate destructive confirmation with sync-activity guard", async () => {
    const modal = await read("src/ui/disconnect-confirm-modal.ts");
    expect(modal).toContain('msg("disconnect.title")');
    expect(modal).toContain('msg("disconnect.desc")');
    expect(modal).toContain('msg("disconnect.effect")');
    expect(modal).toContain('msg("disconnect.rejoin")');
    expect(modal).toContain("isSyncActivityActive()");
    expect(modal).toContain("this.options.canConfirm && !this.options.canConfirm()");
    expect(modal).toContain("cancel.onclick = () => this.close();");
    expect(modal).toContain("this.options.onConfirm()");
    expect(modal).toContain('cls: "mod-warning"');
    expect(modal).toContain("window.setTimeout(() => { if (!this.closed && cancel.isConnected) cancel.focus(); }, 0)");
    expect(modal).not.toContain("window.confirm(");
  });

  it("clears local state only after the shared confirmation is confirmed in desktop local and both cloud UIs", async () => {
    const mobile = await read("src/ui/mobile-sync-app.ts");
    const desktop = await read("src/desktop-main.ts");
    expect(mobile).toContain('import { DisconnectConfirmModal } from "./disconnect-confirm-modal";');
    expect(mobile).toContain("new DisconnectConfirmModal(this.app, {");
    expect(mobile).toContain("onConfirm: async () => { await this.c.disconnect(); this.display(); }");
    expect(mobile).toContain('source: msg(this.c.provider === "s3" ? "source.s3" : "source.oss"), target');
    expect(mobile).toContain("canConfirm: () => !this.preparing");
    expect(mobile).not.toContain("onClick(async () => { await this.c.disconnect(); this.display(); })");
    expect(desktop).toContain('import { DisconnectConfirmModal } from "./ui/disconnect-confirm-modal";');
    expect(desktop).toContain("new DisconnectConfirmModal(this.app, {");
    expect(desktop).toContain('source: msg("hero.local"), target: this.plugin.data.targetRoot');
    expect(desktop).toContain("canConfirm: () => !this.preparing");
    expect(desktop).toContain("onConfirm: async () => { await this.plugin.disconnectLocal(); this.display(); }");
    expect(desktop).not.toContain("onClick(async () => { await this.plugin.disconnectLocal(); this.display(); })");
    const css = await read("styles.css");
    expect(css).toContain(".snapvault-sync-disconnect-actions");
    expect(css).toContain(".snapvault-sync-disconnect-target");
  });
});
