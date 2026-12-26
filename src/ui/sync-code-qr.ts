import { Modal, Notice, Setting, type App } from "obsidian";
import qrcode from "qrcode-generator";
import { msg } from "../i18n";

/** 同步码／恢复码独立弹窗：大字号可复制文本 + 可离线扫描的矢量二维码。 */
export class SyncCodeModal extends Modal {
  constructor(app: App, private readonly code: string) { super(app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("syncCode.title"));
    this.contentEl.createEl("p", { text: msg("syncCode.intro") });
    this.contentEl.createEl("code", { cls: "snapvault-sync-code-value", text: this.code });
    const qr = qrcode(0, "M"); qr.addData(this.code); qr.make();
    const holder = this.contentEl.createDiv({ cls: "sv-sync-code-qr" }); holder.innerHTML = qr.createSvgTag({ scalable: true, cellSize: 4, margin: 2 });
    holder.querySelector("svg")?.setAttribute("aria-label", msg("syncCode.title"));
    const warning = this.contentEl.createEl("p", { cls: "sv-danger", text: msg("syncCode.warning") });
    warning.setAttribute("role", "alert");
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("syncCode.copy")).setCta().onClick(async () => { try { await navigator.clipboard.writeText(this.code); new Notice(msg("syncCode.copied")); } catch { new Notice(msg("syncCode.copy")); } })).addButton((b) => b.setButtonText(msg("syncCode.close")).onClick(() => this.close()));
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("syncCode.export")).onClick(() => { const content = ["SnapVault Sync recovery code", "", this.code, "", msg("syncCode.warning"), ""].join("\n"); const blob = new Blob([content], { type: "text/plain;charset=utf-8" }); const url = URL.createObjectURL(blob); const link = document.body.createEl("a", { attr: { href: url, download: "snapvault-sync-recovery-code.txt" } }); link.click(); link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); new Notice(msg("syncCode.exported")); }));
  }
}
