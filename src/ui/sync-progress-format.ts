import type { SyncProgress } from "../core/sync-progress";
import { msg } from "../i18n";

/** 字节单位跨语言通用；不计入可翻译文本。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
export function formatSyncProgress(progress: SyncProgress): string {
  if (progress.phase === "uploading" || progress.phase === "downloading") return msg(progress.phase === "uploading" ? "progress.uploading" : "progress.downloading", { completed: progress.completed, total: progress.total, bytes: formatBytes(progress.bytes), totalBytes: formatBytes(progress.totalBytes) });
  if (progress.phase === "applying") return msg("progress.applying");
  if (progress.phase === "publishing") return msg("progress.publishing");
  return msg("progress.done");
}
