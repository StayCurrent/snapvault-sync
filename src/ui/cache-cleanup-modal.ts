import { Modal, Setting, type App } from "obsidian";
import { msg } from "../i18n";

/** 缓存清理独立确认／结果弹窗：明确范围、执行状态、结果，不跳转到其他页面。 */
export class CacheCleanupModal extends Modal {
  private result: number | null = null; private error = ""; private busy = false;
  constructor(app: App, private readonly clean: () => Promise<number>) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "snapvault-sync-cache-modal"); this.render(); }
  private render(): void {
    this.contentEl.empty(); this.titleEl.setText(msg("cache.title"));
    this.contentEl.createEl("p", { cls: "snapvault-sync-cache-desc", text: msg("cache.desc") });
    const status = this.contentEl.createDiv({ cls: "snapvault-sync-cache-status" });
    if (this.busy) status.setText(msg("cache.running"));
    else if (this.error) status.createEl("p", { cls: "sv-danger", text: `${msg("cache.failed")} ${this.error}` });
    else if (this.result !== null) status.createEl("p", { cls: "snapvault-sync-cache-done", text: msg("cache.done", { count: this.result }) });
    const bar = new Setting(this.contentEl);
    if (this.result === null) bar.addButton((b) => b.setButtonText(msg("common.cancel")).setDisabled(this.busy).onClick(() => this.close()));
    if (this.result === null) bar.addButton((b) => b.setButtonText(msg("cache.button")).setCta().setDisabled(this.busy).onClick(async () => { this.busy = true; this.error = ""; this.render(); try { this.result = await this.clean(); } catch (error) { this.error = error instanceof Error ? error.message : String(error); } finally { this.busy = false; this.render(); } }));
    else bar.addButton((b) => b.setButtonText(msg("result.close")).setCta().onClick(() => this.close()));
  }
}
