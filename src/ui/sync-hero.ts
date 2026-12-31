import { msg } from "../i18n";
import { subscribeLiveSyncProgress } from "./sync-live-progress";
/** 正方形主按钮按两行排版：中文两字一行，英文按单词换行。 */
export function primaryButtonLabel(): string { const label = msg("primary.sync"); return label.includes(" ") ? label.replace(" ", "\n") : `${label.slice(0, 2)}\n${label.slice(2)}`; }
export function formatTimestamp(value: string | number | Date | undefined): string {
  if (value === undefined) return "—"; const date = new Date(value); if (Number.isNaN(date.getTime())) return "—";
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}
/** 主界面黄色状态卡：与 Backup 的信息层级保持一致，具体操作仍由下方设置区承载。 */
export function renderSyncHero(parent: HTMLElement, input: { target: string; targetDetail?: string; deviceName: string; lastSuccessAt?: string; generation?: number; objectVersionId?: string }): HTMLElement {
  const hero = parent.createDiv({ cls: "snapvault-sync-hero" });
  const icon = hero.createDiv({ cls: "snapvault-sync-hero-icon", text: "✓" }); icon.setAttribute("aria-hidden", "true");
  // The subscriber runs synchronously before subscribe() returns. Keep the
  // cleanup handle assignable until then, otherwise rendering into a detached
  // container self-unsubscribes from the temporal dead zone.
  let stopIcon: (() => void) | undefined;
  const unsubscribe = subscribeLiveSyncProgress((state) => { if (!icon.isConnected) { stopIcon?.(); return; } const phase = state.active ? state.progress?.phase ?? "checking" : state.tone === "error" ? "error" : "idle"; const glyph = phase === "uploading" ? "↑" : phase === "downloading" ? "↓" : phase === "recovering" ? "↻" : phase === "applying" ? "↻" : phase === "publishing" ? "⇧" : phase === "done" ? "✓" : phase === "checking" ? "…" : phase === "error" ? "!" : "✓"; icon.setText(glyph); icon.dataset.syncPhase = phase; });
  stopIcon = unsubscribe;
  // A synchronous initial update may have skipped cleanup because the handle
  // did not exist yet. Unsubscribe now so detached cards never leak listeners.
  if (!icon.isConnected) unsubscribe();
  const body = hero.createDiv({ cls: "snapvault-sync-hero-body" });
  body.createDiv({ cls: "snapvault-sync-hero-status", text: msg("hero.connected") });
  body.createDiv({ cls: "snapvault-sync-hero-hint", text: msg("hero.ready") });
  const meta = hero.createDiv({ cls: "snapvault-sync-hero-meta" });
  meta.createSpan({ text: msg("hero.lastSuccess", { time: formatTimestamp(input.lastSuccessAt) }) });
  meta.createSpan({ text: msg("hero.device", { device: input.deviceName }) });
  if (input.targetDetail) meta.createSpan({ cls: "snapvault-sync-hero-target", text: input.targetDetail });
  if (input.generation !== undefined) meta.createSpan({ cls: "snapvault-sync-hero-version", text: msg("hero.syncVersion", { generation: input.generation }) });
  if (input.objectVersionId) {
    const compact = input.objectVersionId.length > 18 ? `${input.objectVersionId.slice(0, 10)}…${input.objectVersionId.slice(-6)}` : input.objectVersionId;
    meta.createSpan({ cls: "snapvault-sync-hero-object-version", text: msg("hero.objectVersion", { id: compact }), attr: { title: input.generation !== undefined ? msg("hero.objectVersionTitle", { id: input.objectVersionId, generation: input.generation }) : input.objectVersionId } });
  }
  const tags = hero.createDiv({ cls: "snapvault-sync-hero-tags" });
  tags.createSpan({ cls: "snapvault-sync-chip is-encrypted", text: msg("hero.encrypted") });
  tags.createSpan({ cls: "snapvault-sync-chip", text: input.target });
  if (input.generation !== undefined) tags.createSpan({ cls: "snapvault-sync-chip is-version", text: msg("hero.versionTag", { generation: input.generation }) });
  return hero;
}
