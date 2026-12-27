import { setIcon } from "obsidian";
import { msg } from "../i18n";
import { createSectionHeading } from "./section-heading";
import type { SyncAction } from "../core/sync-plan";
import { formatBytes } from "./sync-progress-format";

export interface PreviewAnalysisInput {
  actions: SyncAction[];
  counts: { upload: number; download: number; "delete-local": number; "delete-remote": number; conflict: number; unchanged: number };
  baselineCount: number; changedExisting: number; changeRatio: number; addedCount: number; requiresLargeChangeConfirmation: boolean;
}

/**
 * Shared preflight view for desktop local/NAS and OSS/mobile. It explains the
 * direction and reason of every action, not just raw counts.
 */
export function renderPreviewAnalysis(host: HTMLElement, input: PreviewAnalysisInput, strategyLabel: string): void {
  const intro = host.createDiv({ cls: "sv-preview-hero" });
  const introIcon = intro.createDiv({ cls: "sv-preview-hero-icon" }); setIcon(introIcon, input.actions.length ? "scan-search" : "circle-check-big"); introIcon.setAttribute("aria-hidden", "true");
  const introCopy = intro.createDiv({ cls: "sv-preview-hero-copy" }); introCopy.createDiv({ cls: "sv-preview-kicker", text: msg("previewUi.strategy") }); introCopy.createEl("strong", { text: strategyLabel }); introCopy.createDiv({ cls: "sv-preview-lead", text: msg("previewUi.summary", { total: input.actions.length, unchanged: input.counts.unchanged }) });

  const grid = host.createDiv({ cls: "sv-preview-stats" });
  type StatLabel = "previewUi.upload" | "previewUi.download" | "previewUi.deleteRemote" | "previewUi.deleteLocal" | "previewUi.conflict" | "previewUi.unchanged";
  type PreviewIcon = "upload" | "download" | "cloud-off" | "trash-2" | "git-merge" | "circle-check";
  const stats: Array<[keyof typeof input.counts, StatLabel, string, PreviewIcon]> = [["upload", "previewUi.upload", "is-up", "upload"], ["download", "previewUi.download", "is-down", "download"], ["delete-remote", "previewUi.deleteRemote", "is-danger", "cloud-off"], ["delete-local", "previewUi.deleteLocal", "is-danger", "trash-2"], ["conflict", "previewUi.conflict", "is-warn", "git-merge"], ["unchanged", "previewUi.unchanged", "is-plain", "circle-check"]];
  for (const [key, label, cls, iconName] of stats) { const value = input.counts[key]; const tile = grid.createDiv({ cls: `sv-preview-stat ${cls}${value === 0 ? " is-zero" : " is-active"}` }); const glyph = tile.createDiv({ cls: "sv-preview-stat-icon" }); setIcon(glyph, iconName); glyph.setAttribute("aria-hidden", "true"); const copy = tile.createDiv({ cls: "sv-preview-stat-copy" }); copy.createEl("strong", { text: String(value) }); copy.createEl("span", { text: msg(label) }); }

  if (input.requiresLargeChangeConfirmation) { const warn = host.createDiv({ cls: "sv-preview-alert is-warn sv-preview-alert-rich" }); const icon = warn.createDiv({ cls: "sv-preview-alert-icon" }); setIcon(icon, "triangle-alert"); const copy = warn.createDiv(); copy.createEl("strong", { text: msg("previewUi.largeTitle") }); copy.createEl("p", { text: msg("previewUi.largeText", { baseline: input.baselineCount, changed: input.changedExisting, percent: (input.changeRatio * 100).toFixed(1), additions: input.addedCount }) }); }

  const danger = input.actions.filter((a) => a.kind === "delete-local" || a.kind === "delete-remote");
  if (danger.length) { const box = host.createDiv({ cls: "sv-preview-alert is-danger sv-preview-alert-rich" }); const icon = box.createDiv({ cls: "sv-preview-alert-icon" }); setIcon(icon, "trash-2"); const copy = box.createDiv(); copy.createEl("strong", { text: msg("previewUi.dangerTitle", { count: danger.length }) }); copy.createEl("p", { text: msg("previewUi.dangerHelp") }); for (const action of danger) copy.createDiv({ cls: "sv-preview-action-row", text: msg("preview.removeItem", { side: action.kind === "delete-local" ? msg("previewUi.localSide") : msg("previewUi.remoteSide"), path: action.path }) }); }

  const conflictActions = input.actions.filter((a) => a.kind === "conflict");
  if (conflictActions.length) { const box = host.createDiv({ cls: "sv-preview-alert is-warn sv-preview-alert-rich" }); const icon = box.createDiv({ cls: "sv-preview-alert-icon" }); setIcon(icon, "git-merge"); const copy = box.createDiv(); copy.createEl("strong", { text: msg("previewUi.conflictTitle", { count: conflictActions.length }) }); copy.createEl("p", { text: msg("previewUi.conflictHelp") }); for (const action of conflictActions) copy.createDiv({ cls: "sv-preview-action-row", text: action.path }); }

  const changes = input.actions.filter((a) => a.kind === "upload" || a.kind === "download");
  const section = host.createDiv({ cls: "sv-preview-changes" }); createSectionHeading(section, msg("previewUi.actionTitle"), "snapvault-sync-preview-heading");
  if (!input.actions.length) { const empty = section.createDiv({ cls: "sv-preview-empty" }); const icon = empty.createDiv({ cls: "sv-preview-empty-icon" }); setIcon(icon, "party-popper"); icon.setAttribute("aria-hidden", "true"); empty.createSpan({ text: msg("previewUi.empty") }); return; }
  const list = section.createDiv({ cls: "sv-preview-action-list" });
  const addRow = (action: SyncAction, kindLabel: string, iconName: PreviewIcon, cls: string, meta: string, tag = ""): void => {
    const row = list.createDiv({ cls: `sv-preview-action-item${cls ? " " + cls : ""}` });
    const kind = row.createSpan({ cls: `sv-preview-kind ${cls.includes("is-up") ? "is-up" : cls.includes("is-down") ? "is-down" : cls.includes("is-conflict") ? "is-conflict" : "is-danger"}` }); setIcon(kind, iconName); kind.createSpan({ text: kindLabel });
    const main = row.createDiv({ cls: "sv-preview-action-main" }); main.createDiv({ cls: "sv-preview-path", text: action.path }); main.createDiv({ cls: "sv-preview-action-meta", text: meta });
    if (tag) row.createSpan({ cls: "sv-preview-tag", text: tag });
  };
  for (const action of changes) {
    const upload = action.kind === "upload"; const direction = msg(upload ? "previewUi.uploadMeta" : "previewUi.downloadMeta");
    addRow(action, msg(upload ? "previewUi.uploadAction" : "previewUi.downloadAction"), upload ? "upload" : "download", upload ? "is-up" : "is-down", `${direction}${typeof action.size === "number" ? " · " + formatBytes(action.size) : ""}`, msg(action.added ? "previewUi.added" : "previewUi.modified"));
  }
  for (const action of danger) addRow(action, msg(action.kind === "delete-local" ? "previewUi.deleteLocal" : "previewUi.deleteRemote"), action.kind === "delete-local" ? "trash-2" : "cloud-off", "is-risk is-danger", msg(action.kind === "delete-local" ? "previewUi.deleteLocalMeta" : "previewUi.deleteRemoteMeta"));
  for (const action of conflictActions) { const reason = action.reason === "both-modified" ? msg("previewUi.conflictBoth") : action.reason === "delete-vs-modify-local" ? msg("previewUi.conflictLocalDeleted") : msg("previewUi.conflictRemoteDeleted"); addRow(action, msg("previewUi.conflict"), "git-merge", "is-risk is-conflict", msg("previewUi.conflictMeta", { reason })); }
}
