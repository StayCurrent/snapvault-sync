import type { SyncProgress } from "../core/sync-progress";
import { msg } from "../i18n";
import { formatSyncProgress } from "./sync-progress-format";
export interface LiveState { active: boolean; progress?: SyncProgress; message?: string; tone?: "info" | "error"; }
let current: LiveState = { active: false }; const listeners = new Set<(state: LiveState) => void>();
function emit(): void { for (const listener of [...listeners]) listener(current); }
export function startLiveSyncProgress(): void { current = { active: true }; emit(); }
export function showLiveSyncMessage(message: string, tone: "info" | "error" = "info"): void { current = { active: false, ...(message ? { message, tone } : {}) }; emit(); }
export function subscribeLiveSyncProgress(listener: (state: LiveState) => void): () => void { listeners.add(listener); listener(current); return () => { listeners.delete(listener); }; }
export function updateLiveSyncProgress(progress: SyncProgress): void { current = { active: true, progress }; emit(); }
let resetTimer: number | undefined;
/** Show completed 100% briefly, then return to idle instead of leaving a permanent result. */
export function endLiveSyncProgress(succeeded = false): void { if (resetTimer) clearTimeout(resetTimer); if (!(succeeded && current.progress?.phase === "done")) { current = { active: false }; emit(); return; } const finished = current.progress; current = { active: true, progress: finished }; emit(); resetTimer = window.setTimeout(() => { if (current.active && current.progress === finished) { current = { active: false }; emit(); } }, 1800); }
export function liveProgressPercent(progress: SyncProgress): number { if (progress.phase === "uploading" || progress.phase === "downloading" || progress.phase === "recovering") { const ratio = progress.totalBytes > 0 ? progress.bytes / progress.totalBytes : progress.total > 0 ? progress.completed / progress.total : 0; return Math.max(0, Math.min(100, Math.round(ratio * 100))); } return 100; }
/** Inline progress inside the Actions area; survives settings-page rerenders and hides on success/failure/cancel. */
export function mountInlineSyncProgress(host: HTMLElement): void {
  const card = host.createDiv({ cls: "snapvault-sync-live-progress is-hidden" }); const head = card.createDiv({ cls: "snapvault-sync-live-head" }); head.createEl("strong", { text: msg("progress.activity") }); const percent = head.createEl("span", { cls: "snapvault-sync-live-percent", text: "0%" }); const line = card.createDiv({ cls: "snapvault-sync-live-text" }); const bar = card.createDiv({ cls: "snapvault-sync-progress-bar" }); bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", msg("progress.activity")); const fill = bar.createDiv({ cls: "snapvault-sync-progress-fill" });
  const render = (state: LiveState): void => { if (!card.isConnected) { listeners.delete(render); return; } card.toggleClass("is-hidden", false); const progress = state.progress; if (!state.active || !progress) { line.setText(state.active ? msg("sync.checking") : state.message || msg("progress.idle")); line.toggleClass("is-error", state.tone === "error"); percent.setText(state.active ? "0%" : "—"); fill.setCssStyles({ width: state.active ? "4%" : "0%" }); bar.setAttribute("aria-valuenow", "0"); return; } line.removeClass("is-error"); const value = liveProgressPercent(progress); line.setText(formatSyncProgress(progress)); percent.setText(`${value}%`); fill.setCssStyles({ width: `${Math.max(4, value)}%` }); bar.setAttribute("aria-valuenow", String(value)); };
  listeners.add(render); render(current);
}
