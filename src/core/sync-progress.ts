/** 同步的真实阶段与已完成传输统计；UI 只展示当前语言格式化后的文本。 */
export type SyncProgressPhase = "uploading" | "downloading" | "recovering" | "applying" | "publishing" | "done";
export interface SyncProgress {
  phase: SyncProgressPhase;
  completed: number;
  total: number;
  bytes: number;
  totalBytes: number;
  /** Smoothed transfer rate for uploading/downloading, in bytes per second. */
  bytesPerSecond?: number;
}
