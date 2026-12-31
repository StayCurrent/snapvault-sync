import { describe, expect, it } from "vitest";
import { mapInBatches } from "../src/core/bounded";

describe("bounded async batches", () => {
  it("preserves input order and limits simultaneous work", async () => {
    let active = 0; let peak = 0;
    const results = await mapInBatches([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
      active += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 5)); return item * 2; } finally { active -= 1; }
    });
    expect(results).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("waits for in-flight peers before rethrowing a failed batch", async () => {
    let unfinished = 0;
    const promise = mapInBatches([1, 2, 3], 3, async (item) => {
      unfinished += 1;
      try {
        if (item === 1) { await new Promise((resolve) => setTimeout(resolve, 5)); throw new Error("failed worker"); }
        await new Promise((resolve) => setTimeout(resolve, 15));
        return item;
      } finally { unfinished -= 1; }
    });
    await expect(promise).rejects.toThrow("failed worker");
    expect(unfinished).toBe(0);
  });
});
