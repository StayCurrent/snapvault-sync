import type { SyncProgress } from "../core/sync-progress";
import { formatSyncProgress } from "./sync-progress-format";
import { msg } from "../i18n";
/** 在持续 Notice 中创建阶段文字和进度条；返回用于每次进度回调更新的函数。 */
export function createSyncProgressView(host: HTMLElement): (progress: SyncProgress) => void {
  const line = host.createDiv({ cls: "snapvault-sync-progress-text" }); const bar = host.createDiv({ cls: "snapvault-sync-progress-bar" }); bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", msg("progress.activity")); const fill = bar.createDiv({ cls: "snapvault-sync-progress-fill" });
  line.setText(msg("sync.checking")); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100"); bar.setAttribute("aria-valuenow", "0"); fill.setCssStyles({ width: "4%" });
  return (progress) => { line.setText(formatSyncProgress(progress)); let ratio = 0; if (progress.phase === "uploading" || progress.phase === "downloading" || progress.phase === "recovering") ratio = progress.totalBytes > 0 ? progress.bytes / progress.totalBytes : progress.total > 0 ? progress.completed / progress.total : 0; else ratio = 1; const value = Math.max(0, Math.min(100, Math.round(ratio * 100))); fill.setCssStyles({ width: `${value}%` }); bar.setAttribute("aria-valuenow", String(value)); };
}
