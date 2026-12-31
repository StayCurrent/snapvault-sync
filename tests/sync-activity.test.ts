import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { beginSyncActivity, isSyncActivityActive, subscribeSyncActivity } from "../src/core/sync-activity";

describe("global sync activity state", () => {
  it("prevents overlapping manual activity until every owner releases it", () => {
    const seen: boolean[] = [];
    const unsubscribe = subscribeSyncActivity((active) => seen.push(active));
    expect(seen).toEqual([false]);
    const first = beginSyncActivity();
    const second = beginSyncActivity();
    expect(isSyncActivityActive()).toBe(true);
    expect(seen).toEqual([false, true]);
    first();
    expect(isSyncActivityActive()).toBe(true);
    second();
    expect(isSyncActivityActive()).toBe(false);
    expect(seen).toEqual([false, true, false]);
    unsubscribe();
  });

  it("ignores duplicate release calls from the same owner", () => {
    const release = beginSyncActivity();
    release();
    release();
    expect(isSyncActivityActive()).toBe(false);
  });

  it("does not poll device authorization during an in-flight sync, while keeping pre-commit guards", async () => {
    const mobile = await fs.readFile(path.join(process.cwd(), "src", "ui", "mobile-sync-app.ts"), "utf8");
    const desktop = await fs.readFile(path.join(process.cwd(), "src", "desktop-main.ts"), "utf8");
    for (const source of [mobile, desktop]) {
      expect(source).not.toContain("DEVICE_AUTHORIZATION_POLL_MS");
      expect(source).not.toContain("watchdog");
      expect(source).not.toContain("setInterval(() => { if (checking)");
      expect(source).toContain("assertCommitAllowed: guard");
    }
    expect(mobile).toContain("const guard = async (): Promise<void> =>");
    expect(desktop).toContain("const guard = async (): Promise<void> =>");
    expect(mobile).toContain("await this.unlocked();");
    expect(desktop).toContain("await this.unlock();");
  });
});
