import type { SyncProgress, SyncProgressPhase } from "./sync-progress";

const TRANSFER_PHASES: readonly SyncProgressPhase[] = ["uploading", "downloading"];

/** Smoothed bytes-per-second estimate for transfer progress events. */
export class SyncRateMeter {
  private phase?: SyncProgressPhase;
  private lastBytes = 0;
  private lastAt = 0;
  private smoothed = 0;

  update(phase: SyncProgressPhase, bytes: number, now: number): number | undefined {
    if (!TRANSFER_PHASES.includes(phase)) {
      this.reset();
      return undefined;
    }
    if (phase !== this.phase || now < this.lastAt || bytes < this.lastBytes) {
      this.phase = phase;
      this.lastBytes = bytes;
      this.lastAt = now;
      this.smoothed = 0;
      return undefined;
    }
    const elapsed = now - this.lastAt;
    if (elapsed < 250) return this.smoothed > 0 ? Math.round(this.smoothed) : undefined;
    const instant = (bytes - this.lastBytes) * 1000 / elapsed;
    this.smoothed = this.smoothed > 0 ? this.smoothed * 0.6 + instant * 0.4 : instant;
    this.lastBytes = bytes;
    this.lastAt = now;
    return Math.round(this.smoothed);
  }

  private reset(): void {
    this.phase = undefined;
    this.lastBytes = 0;
    this.lastAt = 0;
    this.smoothed = 0;
  }
}

export function withProgressRate(
  onProgress: ((progress: SyncProgress) => void) | undefined,
  now: () => number = () => Date.now(),
): ((progress: SyncProgress) => void) | undefined {
  if (!onProgress) return undefined;
  const meter = new SyncRateMeter();
  return (progress) => {
    const bytesPerSecond = meter.update(progress.phase, progress.bytes, now());
    onProgress(bytesPerSecond === undefined ? progress : { ...progress, bytesPerSecond });
  };
}
