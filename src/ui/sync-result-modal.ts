import { Modal, Setting, type App } from "obsidian";
import { msg } from "../i18n";

export interface SyncResultCounts { upload: number; download: number; "delete-local": number; "delete-remote": number; conflict: number; }
/** 同步完成后的独立结果卡：清楚告知成功，不自动关闭，由用户选择完成或查看恢复区。 */
export class SyncResultModal extends Modal {
  constructor(app: App, private readonly counts: SyncResultCounts, private readonly conflicts: number, private readonly openRecovery?: () => void, private readonly openConflicts?: () => void) { super(app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view", "snapvault-sync-result-modal"); this.titleEl.setText(msg("result.title"));
    const badge = this.contentEl.createDiv({ cls: "snapvault-sync-result-badge", text: "✓" }); badge.setAttribute("aria-hidden", "true");
    this.contentEl.createEl("p", { cls: "snapvault-sync-result-subtitle", text: msg("result.subtitle") });
    this.contentEl.createEl("p", { cls: "snapvault-sync-result-summary", text: msg("sync.completed", { uploaded: this.counts.upload, downloaded: this.counts.download, deletedLocal: this.counts["delete-local"], deletedRemote: this.counts["delete-remote"], conflicts: this.counts.conflict || this.conflicts }) });
    const bar = new Setting(this.contentEl);
    if ((this.counts.conflict || this.conflicts) > 0 && this.openConflicts) bar.addButton((b) => b.setButtonText(msg("result.resolveConflicts")).setCta().onClick(() => { this.close(); this.openConflicts?.(); }));
    if (this.openRecovery) bar.addButton((b) => b.setButtonText(msg("result.recovery")).onClick(() => { this.close(); this.openRecovery?.(); }));
    bar.addButton((b) => b.setButtonText(msg("result.close")).setCta().onClick(() => this.close()));
  }
}
