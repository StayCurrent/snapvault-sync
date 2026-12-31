import { describe, expect, it } from "vitest";
import { SyncRateMeter, withProgressRate } from "../src/core/sync-rate";
import type { SyncProgress } from "../src/core/sync-progress";
import { setSyncLanguage } from "../src/i18n";
import { formatSyncProgress, formatTransferRate } from "../src/ui/sync-progress-format";
import { liveProgressPercent } from "../src/ui/sync-live-progress";

describe("sync speed estimation", () => {
  it("reports a smoothed upload rate without counting initial setup as progress", () => {
    const meter = new SyncRateMeter();
    expect(meter.update("uploading", 0, 0)).toBeUndefined();
    expect(meter.update("uploading", 1000, 500)).toBe(2000);
    expect(meter.update("uploading", 3000, 1500)).toBe(2000);
  });

  it("resets when the transfer direction or a new transfer starts", () => {
    const meter = new SyncRateMeter();
    meter.update("downloading", 0, 0);
    meter.update("downloading", 2000, 1000);
    expect(meter.update("uploading", 0, 1000)).toBeUndefined();
    expect(meter.update("uploading", 0, 5000)).toBe(0);
    expect(meter.update("uploading", 500, 1000)).toBeUndefined();
    expect(meter.update("applying", 0, 1000)).toBeUndefined();
  });

  it("adds the current estimate to the progress object without changing counts", () => {
    const updates: SyncProgress[] = [];
    let clock = 0;
    const report = withProgressRate((progress) => updates.push(progress), () => clock);
    report!({ phase: "downloading", completed: 0, total: 2, bytes: 0, totalBytes: 4096 });
    clock = 1000;
    report!({ phase: "downloading", completed: 1, total: 2, bytes: 2048, totalBytes: 4096 });
    expect(updates[1]).toMatchObject({ completed: 1, total: 2, bytes: 2048, totalBytes: 4096, bytesPerSecond: 2048 });
  });

  it("formats the transfer rate and includes it only when a rate is available", () => {
    setSyncLanguage("en");
    expect(formatTransferRate(0)).toBe("0 B/s");
    expect(formatTransferRate(1536)).toBe("1.5 KB/s");
    expect(formatTransferRate(undefined)).toBe("—");
    const progress: SyncProgress = { phase: "downloading", completed: 1, total: 2, bytes: 1024, totalBytes: 4096 };
    expect(formatSyncProgress(progress)).toBe("Downloading 1/2 · 1.0 KB / 4.0 KB");
    expect(formatSyncProgress({ ...progress, bytesPerSecond: 2048 })).toBe("Downloading 1/2 · 1.0 KB / 4.0 KB · 2.0 KB/s");
  });
  it("formats deletion recovery backup progress and includes it in the active percentage", () => {
    setSyncLanguage("en");
    const progress: SyncProgress = { phase: "recovering", completed: 1, total: 2, bytes: 1024, totalBytes: 4096 };
    expect(formatSyncProgress(progress)).toBe("Saving recovery copies for deletions 1/2 · 1.0 KB / 4.0 KB");
    expect(liveProgressPercent(progress)).toBe(25);
  });
});
