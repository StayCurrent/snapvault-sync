import type { SyncProgress } from "../core/sync-progress";
import { msg } from "../i18n";

/** 字节单位跨语言通用；不计入可翻译文本。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
export function formatTransferRate(bytesPerSecond: number | undefined): string {
  if (bytesPerSecond === undefined || !Number.isFinite(bytesPerSecond) || bytesPerSecond < 0) return "—";
  return `${formatBytes(Math.round(bytesPerSecond))}/s`;
}
export function formatSyncProgress(progress: SyncProgress): string {
  if (progress.phase === "uploading" || progress.phase === "downloading" || progress.phase === "recovering") {
    const messageKey = progress.phase === "uploading" ? "progress.uploading" : progress.phase === "downloading" ? "progress.downloading" : "progress.recovering";
    const text = msg(messageKey, { completed: progress.completed, total: progress.total, bytes: formatBytes(progress.bytes), totalBytes: formatBytes(progress.totalBytes) });
    return progress.bytesPerSecond === undefined ? text : text + msg("progress.rate", { rate: formatTransferRate(progress.bytesPerSecond) });
  }
  if (progress.phase === "applying") return msg("progress.applying");
  if (progress.phase === "publishing") return msg("progress.publishing");
  return msg("progress.done");
}
