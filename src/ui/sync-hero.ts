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
export function renderSyncHero(parent: HTMLElement, input: { target: string; targetDetail?: string; deviceName: string; lastSuccessAt?: string }): HTMLElement {
  const hero = parent.createDiv({ cls: "snapvault-sync-hero" });
  const icon = hero.createDiv({ cls: "snapvault-sync-hero-icon", text: "✓" }); icon.setAttribute("aria-hidden", "true");
  const stopIcon = subscribeLiveSyncProgress((state) => { if (!icon.isConnected) { stopIcon(); return; } const phase = state.active ? state.progress?.phase ?? "checking" : state.tone === "error" ? "error" : "idle"; const glyph = phase === "uploading" ? "↑" : phase === "downloading" ? "↓" : phase === "applying" ? "↻" : phase === "publishing" ? "⇧" : phase === "done" ? "✓" : phase === "checking" ? "…" : phase === "error" ? "!" : "✓"; icon.setText(glyph); icon.dataset.syncPhase = phase; });
  const body = hero.createDiv({ cls: "snapvault-sync-hero-body" });
  body.createDiv({ cls: "snapvault-sync-hero-status", text: msg("hero.connected") });
  body.createDiv({ cls: "snapvault-sync-hero-hint", text: msg("hero.ready") });
  const meta = hero.createDiv({ cls: "snapvault-sync-hero-meta" });
  meta.createSpan({ text: msg("hero.lastSuccess", { time: formatTimestamp(input.lastSuccessAt) }) });
  meta.createSpan({ text: msg("hero.device", { device: input.deviceName }) });
  if (input.targetDetail) meta.createSpan({ cls: "snapvault-sync-hero-target", text: input.targetDetail });
  const tags = hero.createDiv({ cls: "snapvault-sync-hero-tags" });
  tags.createSpan({ cls: "snapvault-sync-chip is-encrypted", text: msg("hero.encrypted") });
  tags.createSpan({ cls: "snapvault-sync-chip", text: input.target });
  return hero;
}
