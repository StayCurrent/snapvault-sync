import { describe, expect, it } from "vitest";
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
});
