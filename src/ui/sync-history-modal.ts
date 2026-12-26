import { Modal, Setting, type App } from "obsidian";
import { msg } from "../i18n";
import type { SyncHistoryEntry } from "../core/sync-history";
import { formatTimestamp } from "./sync-hero";
const strategyKey = (strategy: SyncHistoryEntry["strategy"]): "strategy.bidirectional" | "strategy.localToRemote" | "strategy.remoteToLocal" => strategy === "bidirectional" ? "strategy.bidirectional" : strategy === "local-to-remote" ? "strategy.localToRemote" : "strategy.remoteToLocal";
/** 只读元数据历史：时间、设备、策略、结果、数量和短错误摘要；不显示或保存文件路径。 */
export class SyncHistoryModal extends Modal {
  constructor(app: App, private readonly entries: SyncHistoryEntry[]) { super(app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view", "snapvault-sync-history-modal"); this.titleEl.setText(msg("history.title")); this.contentEl.createEl("p", { cls: "snapvault-sync-history-desc", text: msg("history.desc") });
    if (!this.entries.length) { this.contentEl.createDiv({ cls: "snapvault-sync-history-empty", text: msg("history.empty") }); return; }
    const list = this.contentEl.createDiv({ cls: "snapvault-sync-history-list" });
    for (const entry of this.entries) {
      const row = list.createDiv({ cls: `snapvault-sync-history-row is-${entry.status}` }); const top = row.createDiv({ cls: "snapvault-sync-history-top" });
      top.createEl("strong", { text: formatTimestamp(entry.at) }); top.createSpan({ cls: "snapvault-sync-history-status", text: msg(`history.${entry.status}`) });
      row.createDiv({ cls: "snapvault-sync-history-meta", text: `${msg(strategyKey(entry.strategy))} · ${entry.deviceName}` });
      if (entry.status === "success") row.createDiv({ cls: "snapvault-sync-history-counts", text: msg("history.counts", { u: entry.upload ?? 0, d: entry.download ?? 0, dl: entry.deletedLocal ?? 0, dr: entry.deletedRemote ?? 0, c: entry.conflicts ?? 0 }) });
      if (entry.error) row.createDiv({ cls: "snapvault-sync-history-error", text: entry.error });
    }
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("result.close")).setCta().onClick(() => this.close()));
  }
}
