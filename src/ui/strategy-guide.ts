import { msg } from "../i18n";
import type { SyncStrategy } from "../core/sync-plan";
import { primaryButtonLabel } from "./sync-hero";
import { isSyncActivityActive } from "../core/sync-activity";
const STRATEGIES = [
  { value: "bidirectional", title: "strategy.bidirectional", description: "strategyGuide.bidirectional.short" },
  { value: "local-to-remote", title: "strategy.localToRemote", description: "strategyGuide.local.short" },
  { value: "remote-to-local", title: "strategy.remoteToLocal", description: "strategyGuide.remote.short" },
] as const;
/**
 * 操作面板：同步策略在左，立即同步与后台同步组成右侧操作组。
 * 两个同步入口各自带说明，桌面端并排展示，避免按钮挤在窄列里。
 */
export function renderOperationPanel(parent: HTMLElement, options: { strategy: SyncStrategy; onStrategy: (strategy: SyncStrategy) => void; onSync: () => void; onBackgroundSync?: () => void; allowedStrategies?: readonly SyncStrategy[] }): void {
  const panel = parent.createDiv({ cls: "snapvault-sync-operation-panel" });
  const strategy = panel.createDiv({ cls: "snapvault-sync-operation-strategy" });
  const row = strategy.createDiv({ cls: "snapvault-sync-strategy-row" }); row.createEl("label", { cls: "snapvault-sync-strategy-label", text: msg("runtime.auto53") });
  const select = row.createEl("select", { cls: "dropdown snapvault-sync-strategy-select" });
  const allowed = options.allowedStrategies; const allowedSet = allowed ? new Set<string>(allowed) : null;
  for (const item of STRATEGIES) { const option = select.createEl("option", { text: msg(item.title), value: item.value }); option.selected = item.value === options.strategy; if (allowedSet && !allowedSet.has(item.value)) option.disabled = true; }
  const list = strategy.createEl("ul", { cls: "snapvault-sync-strategy-list" }); const separator = msg("strategyGuide.separator"); const rows: Array<{ value: SyncStrategy; element: HTMLLIElement }> = [];
  for (const item of STRATEGIES) { const selected = item.value === options.strategy; const line = list.createEl("li", { cls: `${selected ? "is-selected" : ""}${allowedSet && !allowedSet.has(item.value) ? " is-disabled" : ""}`.trim() }); line.createEl("strong", { text: msg(item.title) }); line.appendText(`${separator}${msg(item.description)}`); rows.push({ value: item.value, element: line }); }
  select.setAttribute("aria-label", msg("runtime.auto53"));
  // 只更新选中行和字段，不重建设置页，避免切换策略时 OSS 状态重新读取造成卡顿。
  select.onchange = () => { if (isSyncActivityActive()) { select.value = options.strategy; return; } const next = select.value as SyncStrategy; if (allowedSet && !allowedSet.has(next)) { select.value = options.strategy; return; } options.onStrategy(next); for (const item of rows) item.element.toggleClass("is-selected", item.value === next); };
  if (allowedSet && allowedSet.size < STRATEGIES.length) { const note = strategy.createDiv({ cls: "snapvault-sync-strategy-restriction", text: msg("strategyGuide.newDeviceRestricted") }); note.setAttribute("role", "note"); }
  const action = panel.createDiv({ cls: "snapvault-sync-operation-action" });
  const primaryGroup = action.createDiv({ cls: "snapvault-sync-operation-group snapvault-sync-operation-primary-group" });
  const button = primaryGroup.createEl("button", { cls: "mod-cta snapvault-sync-primary", text: primaryButtonLabel() }); button.addEventListener("click", options.onSync);
  const hint = primaryGroup.createDiv({ cls: "snapvault-sync-primary-hint" }); for (const part of msg("primary.hint").split("·").map((value) => value.trim()).filter(Boolean)) hint.createSpan({ text: part });
  if (options.onBackgroundSync) {
    const secondaryGroup = action.createDiv({ cls: "snapvault-sync-operation-group snapvault-sync-operation-secondary-group" });
    const background = secondaryGroup.createEl("button", { cls: "snapvault-sync-background", text: msg("action.backgroundSync"), attr: { title: msg("action.backgroundSyncHint") } });
    background.addEventListener("click", options.onBackgroundSync);
    secondaryGroup.createDiv({ cls: "snapvault-sync-background-hint", text: msg("action.backgroundSyncHint") });
  }
}
