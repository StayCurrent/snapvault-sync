import { Modal, Setting, setIcon, type App } from "obsidian";
import { msg } from "../i18n";

export interface SyncResultCounts { upload: number; download: number; "delete-local": number; "delete-remote": number; conflict: number; }
/** 同步完成后的独立结果卡：清楚告知成功，不自动关闭，由用户选择完成或查看恢复区。 */
export class SyncResultModal extends Modal {
  private pendingOpen?: () => void;
  constructor(app: App, private readonly counts: SyncResultCounts, private readonly conflicts: number, private readonly openRecovery?: () => void, private readonly openConflicts?: () => void) { super(app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view", "snapvault-sync-result-modal"); this.titleEl.setText(msg("result.title"));
    const hero = this.contentEl.createDiv({ cls: "snapvault-sync-result-hero" });
    const badge = hero.createDiv({ cls: `snapvault-sync-result-badge${(this.counts.conflict || this.conflicts) > 0 ? " has-conflicts" : ""}` }); setIcon(badge, (this.counts.conflict || this.conflicts) > 0 ? "triangle-alert" : "check"); badge.setAttribute("aria-hidden", "true");
    const heroCopy = hero.createDiv({ cls: "snapvault-sync-result-copy" }); heroCopy.createEl("strong", { text: msg("result.subtitle") });
    const conflictCount = this.counts.conflict || this.conflicts;
    heroCopy.createDiv({ cls: "snapvault-sync-result-lead", text: msg(conflictCount > 0 ? "result.conflictLead" : "result.cleanLead", { count: conflictCount }) });
    const stats = this.contentEl.createDiv({ cls: "snapvault-sync-result-stats" });
    const tiles: Array<{ key: keyof SyncResultCounts; label: "previewUi.upload" | "previewUi.download" | "previewUi.deleteLocal" | "previewUi.deleteRemote" | "previewUi.conflict"; icon: "upload" | "download" | "trash-2" | "cloud-off" | "git-merge" }> = [
      { key: "upload", label: "previewUi.upload", icon: "upload" }, { key: "download", label: "previewUi.download", icon: "download" },
      { key: "delete-local", label: "previewUi.deleteLocal", icon: "trash-2" }, { key: "delete-remote", label: "previewUi.deleteRemote", icon: "cloud-off" }, { key: "conflict", label: "previewUi.conflict", icon: "git-merge" },
    ];
    for (const tile of tiles) { const value = tile.key === "conflict" ? conflictCount : this.counts[tile.key]; const box = stats.createDiv({ cls: `snapvault-sync-result-stat is-${tile.key}${value > 0 ? " is-active" : " is-zero"}` }); const icon = box.createDiv({ cls: "snapvault-sync-result-stat-icon" }); setIcon(icon, tile.icon); box.createEl("strong", { text: String(value) }); box.createSpan({ text: msg(tile.label) }); }
    if (conflictCount > 0) { const alert = this.contentEl.createDiv({ cls: "snapvault-sync-result-conflict-note" }); const icon = alert.createDiv({ cls: "snapvault-sync-result-conflict-icon" }); setIcon(icon, "shield-alert"); icon.setAttribute("aria-hidden", "true"); alert.createDiv({ cls: "snapvault-sync-result-conflict-copy", text: msg("result.conflictNotice", { count: conflictCount }) }); }
    this.contentEl.createEl("p", { cls: "snapvault-sync-result-summary", text: msg("sync.completed", { uploaded: this.counts.upload, downloaded: this.counts.download, deletedLocal: this.counts["delete-local"], deletedRemote: this.counts["delete-remote"], conflicts: conflictCount }) });
    const bar = new Setting(this.contentEl);
    if (conflictCount > 0 && this.openConflicts) bar.addButton((b) => b.setButtonText(msg("result.resolveConflicts")).setCta().onClick(() => { this.pendingOpen = this.openConflicts; this.close(); }));
    if (this.openRecovery) bar.addButton((b) => b.setButtonText(msg("result.recovery")).onClick(() => { this.pendingOpen = this.openRecovery; this.close(); }));
    bar.addButton((b) => { b.setButtonText(msg("result.close")).onClick(() => this.close()); if (conflictCount === 0) b.setCta(); });
  }
  onClose(): void {
    const open = this.pendingOpen;
    this.pendingOpen = undefined;
    if (open) window.setTimeout(open, 0);
  }
}
