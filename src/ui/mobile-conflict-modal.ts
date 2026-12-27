import { Modal, setIcon, type App, type IconName } from "obsidian";
import { msg } from "../i18n";
import type { MessageKey } from "../i18n/catalog";
import { showSyncNotice } from "./sync-notice";
import { formatTimestamp } from "./sync-hero";
import { formatBytes } from "./sync-progress-format";

export interface MobileConflictItem {
  original: string;
  copy: string;
  text: boolean;
  originalSize: number;
  copySize: number;
  copyMtime: number;
  originalMtime: number;
}

export interface MobileConflictController {
  listConflicts(): Promise<MobileConflictItem[]>;
  readConflict(original: string, copy: string): Promise<{ originalText: string; copyText: string }>;
  resolveConflict(original: string, copy: string, action: "local" | "remote" | "merge" | "keep", mergedText?: string): Promise<void>;
  keepBothConflict(copyPath: string): Promise<void>;
}

type ConflictView =
  | { kind: "list" }
  | { kind: "confirm"; conflict: MobileConflictItem; action: "local" | "remote" }
  | { kind: "merge"; conflict: MobileConflictItem };

/**
 * Mobile conflict center with in-modal confirm and merge views. Keeping every
 * step in one Modal avoids stacked close buttons and does not rely on
 * window.confirm, which is unreliable inside mobile WebViews.
 */
export class MobileConflictCenterModal extends Modal {
  private view: ConflictView = { kind: "list" };
  constructor(app: App, private readonly controller: MobileConflictController, private readonly onChanged?: () => void) { super(app); }

  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-conflict-modal");
    this.contentEl.addClass("snapvault-sync-view");
    void this.renderList();
  }

  onClose(): void {
    this.contentEl.empty();
    this.view = { kind: "list" };
  }

  private setView(view: ConflictView, title: MessageKey): void {
    this.view = view;
    this.contentEl.removeClass("sv-conflict-center", "sv-conflict-merge", "sv-conflict-confirm");
    this.contentEl.addClass(view.kind === "merge" ? "sv-conflict-merge" : view.kind === "confirm" ? "sv-conflict-confirm" : "sv-conflict-center");
    this.titleEl.setText(msg(title));
  }

  private renderListFooter(): void {
    const footer = this.contentEl.createDiv({ cls: "sv-conflict-footer" });
    const close = footer.createEl("button", { cls: "sv-conflict-footer-close" }); setIcon(close, "x"); close.createSpan({ text: msg("common.close") });
    close.onclick = () => this.close();
  }

  private async renderList(): Promise<void> {
    this.setView({ kind: "list" }, "conflict.title");
    this.contentEl.empty();
    const conflicts = await this.controller.listConflicts();
    if (!this.contentEl.isConnected) return;
    const overview = this.contentEl.createDiv({ cls: "sv-conflict-overview" });
    const overviewIcon = overview.createDiv({ cls: `sv-conflict-overview-icon${conflicts.length ? " has-pending" : " is-clean"}` }); setIcon(overviewIcon, conflicts.length ? "git-merge" : "shield-check"); overviewIcon.setAttribute("aria-hidden", "true");
    const overviewCopy = overview.createDiv({ cls: "sv-conflict-overview-copy" }); overviewCopy.createEl("strong", { text: conflicts.length ? msg("conflict.overviewTitle", { count: conflicts.length }) : msg("conflict.emptyTitle") }); overviewCopy.createEl("p", { text: conflicts.length ? msg("conflict.desc") : msg("conflict.empty") });
    if (conflicts.length) { const chips = this.contentEl.createDiv({ cls: "sv-conflict-summary-chips" }); const textCount = conflicts.filter((item) => item.text).length; chips.createSpan({ cls: "sv-conflict-chip is-primary", text: msg("conflict.summaryChip", { total: conflicts.length, text: textCount, binary: conflicts.length - textCount }) }); chips.createSpan({ cls: "sv-conflict-chip", text: msg("conflict.safetyChip") }); }
    const toolbar = this.contentEl.createDiv({ cls: "sv-conflict-toolbar" }); toolbar.createSpan({ cls: "sv-conflict-toolbar-label", text: msg("conflict.listLabel", { count: conflicts.length }) }); const refresh = toolbar.createEl("button", { cls: "sv-conflict-refresh" }); setIcon(refresh, "refresh-cw"); refresh.createSpan({ text: msg("conflict.reload") }); refresh.onclick = () => { void this.renderList(); };
    if (!conflicts.length) { this.contentEl.createDiv({ cls: "sv-conflict-empty" }); this.renderListFooter(); return; }
    for (const [index, conflict] of conflicts.entries()) {
      const card = this.contentEl.createDiv({ cls: "sv-conflict-card" }); const head = card.createDiv({ cls: "sv-conflict-head" });
      const mark = head.createDiv({ cls: "sv-conflict-mark" }); setIcon(mark, conflict.text ? "file-pen-line" : "paperclip"); mark.setAttribute("aria-hidden", "true");
      const title = head.createDiv({ cls: "sv-conflict-title" }); title.createDiv({ cls: "sv-conflict-index", text: msg("conflict.itemIndex", { index: index + 1, total: conflicts.length }) }); title.createEl("strong", { text: conflict.original });
      head.createSpan({ cls: `sv-conflict-badge${conflict.text ? " is-text" : " is-binary"}`, text: msg(conflict.text ? "conflict.text" : "conflict.binary") });
      const compare = card.createDiv({ cls: "sv-conflict-compare" });
      const version = (cls: string, icon: IconName, label: string, hint: string, path: string, size: number, mtime: number): void => { const box = compare.createDiv({ cls: `sv-conflict-version ${cls}` }); const top = box.createDiv({ cls: "sv-conflict-version-head" }); const glyph = top.createSpan({ cls: "sv-conflict-version-icon" }); setIcon(glyph, icon); top.createSpan({ text: label }); box.createEl("strong", { text: path, attr: { title: path } }); box.createDiv({ cls: "sv-conflict-version-hint", text: hint }); const meta = box.createDiv({ cls: "sv-conflict-version-meta" }); meta.createSpan({ text: formatBytes(size) }); meta.createSpan({ text: formatTimestamp(new Date(mtime)) }); };
      version("is-local", "hard-drive", msg("conflict.original"), msg("conflict.originalHint"), conflict.original, conflict.originalSize, conflict.originalMtime);
      version("is-copy", "copy", msg("conflict.copyLabel"), msg("conflict.copyHint"), conflict.copy, conflict.copySize, conflict.copyMtime);
      const actions = card.createDiv({ cls: "sv-conflict-actions" });
      const action = (cls: string, icon: IconName, label: string): HTMLButtonElement => { const button = actions.createEl("button", { cls }); setIcon(button, icon); button.createSpan({ text: label }); return button; };
      if (conflict.text) { const merge = action("mod-cta sv-conflict-action-primary", "columns-2", msg("conflict.merge")); merge.onclick = () => { void this.renderMerge(conflict); }; }
      const local = action("sv-conflict-action", "hard-drive-download", msg("conflict.useLocal")); local.onclick = () => { this.renderConfirm(conflict, "local"); };
      const remote = action("sv-conflict-action", "cloud-download", msg("conflict.useRemote")); remote.onclick = () => { this.renderConfirm(conflict, "remote"); };
      const keep = action("sv-conflict-action is-ghost", "copy-check", msg("conflict.keep")); keep.onclick = async () => { keep.disabled = true; await this.controller.keepBothConflict(conflict.copy); showSyncNotice(msg("conflict.keepDone"), 6000); this.onChanged?.(); await this.renderList(); };
      card.createDiv({ cls: "sv-conflict-safety", text: msg("conflict.footerHint") });
    }
    this.renderListFooter();
  }

  private renderConfirm(conflict: MobileConflictItem, action: "local" | "remote"): void {
    this.setView({ kind: "confirm", conflict, action }, "conflict.confirmTitle");
    this.contentEl.empty();
    const overview = this.contentEl.createDiv({ cls: "sv-conflict-overview" });
    const icon = overview.createDiv({ cls: "sv-conflict-overview-icon has-pending" }); setIcon(icon, action === "local" ? "hard-drive-download" : "cloud-download"); icon.setAttribute("aria-hidden", "true");
    const copy = overview.createDiv({ cls: "sv-conflict-overview-copy" }); copy.createEl("strong", { text: msg(action === "local" ? "conflict.useLocal" : "conflict.useRemote") }); copy.createEl("p", { text: msg("conflict.confirm") });
    const paths = this.contentEl.createDiv({ cls: "sv-conflict-confirm-paths" });
    const pathRow = (label: string, path: string): void => { const row = paths.createDiv({ cls: "sv-conflict-confirm-path" }); row.createSpan({ text: label }); row.createEl("strong", { text: path }); };
    pathRow(msg("conflict.original"), conflict.original); pathRow(msg("conflict.copyLabel"), conflict.copy);
    this.contentEl.createDiv({ cls: "sv-conflict-safety", text: msg("conflict.footerHint") });
    this.renderDetailActions(msg("conflict.apply"), () => this.finishResolution(conflict, action));
  }

  private renderDetailActions(applyLabel: string | null, applyAction?: () => Promise<void>): void {
    const footer = this.contentEl.createDiv({ cls: "sv-conflict-detail-actions" });
    const close = footer.createEl("button", { cls: "sv-conflict-detail-close" }); setIcon(close, "x"); close.createSpan({ text: msg("common.close") });
    close.onclick = () => { void this.renderList(); };
    if (!applyLabel || !applyAction) return;
    const apply = footer.createEl("button", { cls: "mod-cta sv-conflict-detail-apply" }); setIcon(apply, "check"); apply.createSpan({ text: applyLabel });
    apply.onclick = async () => { apply.disabled = true; try { await applyAction(); } catch { /* finishResolution already reports the error. */ } finally { if (apply.isConnected) apply.disabled = false; } };
  }

  private async finishResolution(conflict: MobileConflictItem, action: "local" | "remote" | "merge", mergedText?: string): Promise<void> {
    try {
      await this.controller.resolveConflict(conflict.original, conflict.copy, action, mergedText);
      showSyncNotice(msg("conflict.resolved"), 6000);
      this.onChanged?.();
      if (this.contentEl.isConnected) await this.renderList();
    } catch (error) {
      showSyncNotice(`${msg("conflict.failed")} ${error instanceof Error ? error.message : String(error)}`, 9000);
      throw error;
    }
  }

  private async renderMerge(conflict: MobileConflictItem): Promise<void> {
    this.setView({ kind: "merge", conflict }, "merge.title");
    this.contentEl.empty();
    this.contentEl.createEl("p", { cls: "snapvault-sync-muted", text: msg("merge.loading") });
    try {
      const data = await this.controller.readConflict(conflict.original, conflict.copy);
      if (!this.contentEl.isConnected || this.view.kind !== "merge" || this.view.conflict.copy !== conflict.copy) return;
      this.contentEl.empty();
      const hero = this.contentEl.createDiv({ cls: "sv-merge-hero" }); const mark = hero.createDiv({ cls: "sv-merge-hero-icon" }); setIcon(mark, "git-merge"); mark.setAttribute("aria-hidden", "true"); const heroCopy = hero.createDiv({ cls: "sv-merge-hero-copy" }); heroCopy.createEl("strong", { text: msg("merge.heading") }); heroCopy.createEl("p", { text: msg("merge.guide") }); heroCopy.createDiv({ cls: "sv-merge-file", text: conflict.original });
      const stats = this.contentEl.createDiv({ cls: "sv-merge-stats" });
      const stat = (cls: string, value: number, label: string): HTMLElement => { const box = stats.createDiv({ cls: `sv-merge-stat ${cls}` }); box.createEl("strong", { text: String(value) }); box.createSpan({ text: label }); return box; };
      const lineCount = (text: string): number => text.length ? text.split(/\r?\n/).length : 0;
      stat("is-local", lineCount(data.originalText), msg("merge.lines", { chars: data.originalText.length })); stat("is-copy", lineCount(data.copyText), msg("merge.lines", { chars: data.copyText.length })); const mergedLines = stat("is-merged", lineCount(data.originalText), msg("merge.charCount", { count: data.originalText.length }));
      const grid = this.contentEl.createDiv({ cls: "sv-merge-grid" });
      const panel = (cls: string, icon: IconName, label: string, hint: string, value: string, readonly: boolean): HTMLTextAreaElement => { const box = grid.createDiv({ cls: `sv-merge-panel ${cls}` }); const head = box.createDiv({ cls: "sv-merge-panel-head" }); const glyph = head.createSpan({ cls: "sv-merge-panel-icon" }); setIcon(glyph, icon); head.createEl("label", { text: label }); head.createSpan({ cls: "sv-merge-panel-hint", text: hint }); const input = box.createEl("textarea", { cls: "sv-merge-text" }); input.value = value; input.readOnly = readonly; input.spellcheck = false; return input; };
      panel("is-local", "hard-drive", msg("merge.localVersion"), msg("merge.readonlyHint"), data.originalText, true);
      panel("is-copy", "copy", msg("merge.conflictVersion"), msg("merge.readonlyHint"), data.copyText, true);
      const mergedInput = panel("is-merged", "file-pen-line", msg("merge.mergedVersion"), msg("merge.editableHint"), data.originalText, false);
      const updateMerged = (): void => { const value = mergedInput.value; mergedLines.querySelector("strong")!.setText(String(lineCount(value))); mergedLines.querySelector("span")!.setText(msg("merge.charCount", { count: value.length })); };
      mergedInput.addEventListener("input", updateMerged);
      const footer = this.contentEl.createDiv({ cls: "sv-merge-actions sv-conflict-detail-actions" });
      const close = footer.createEl("button", { cls: "sv-merge-cancel sv-conflict-detail-close" }); setIcon(close, "x"); close.createSpan({ text: msg("common.close") }); close.onclick = () => { void this.renderList(); };
      footer.createDiv({ cls: "sv-merge-save-hint", text: msg("merge.saveHint") });
      const save = footer.createEl("button", { cls: "mod-cta sv-merge-save sv-conflict-detail-apply" }); setIcon(save, "check"); save.createSpan({ text: msg("conflict.apply") });
      save.onclick = async () => { save.disabled = true; try { await this.finishResolution(conflict, "merge", mergedInput.value); } catch { /* finishResolution already reports the error. */ } finally { if (save.isConnected) save.disabled = false; } };
    } catch (error) {
      if (!this.contentEl.isConnected) return;
      this.contentEl.empty();
      this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) });
      this.renderDetailActions(null);
    }
  }
}
