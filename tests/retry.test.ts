import { describe, expect, it } from "vitest";
import { ObjectStoreError } from "../src/core/cloud-connection";
import { abortableDelay, isRetryableStoreError, retryDelayMs, withRetry } from "../src/core/retry";
import { userError } from "../src/i18n/errors";

describe("cloud retry policy", () => {
  it("retries network, timeout, rate-limit and server failures only", () => {
    expect(isRetryableStoreError(userError("oss.network"))).toBe(true);
    expect(isRetryableStoreError(userError("s3.network"))).toBe(true);
    expect(isRetryableStoreError(new ObjectStoreError(429, "rate limited"))).toBe(true);
    expect(isRetryableStoreError(new ObjectStoreError(503, "unavailable"))).toBe(true);
    expect(isRetryableStoreError(new ObjectStoreError(403, "forbidden"))).toBe(false);
    expect(isRetryableStoreError(new ObjectStoreError(412, "precondition"))).toBe(false);
    expect(isRetryableStoreError(userError("cloud.codeMismatch"))).toBe(false);
  });

  it("uses exponential backoff with bounded jitter and honors Retry-After", () => {
    expect(retryDelayMs(new Error("retry"), 1, { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 }, () => 0.5)).toBe(400);
    expect(retryDelayMs(new Error("retry"), 2, { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 }, () => 0)).toBe(600);
    expect(retryDelayMs(new Error("retry"), 3, { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 }, () => 1)).toBe(2000);
    expect(retryDelayMs(new ObjectStoreError(429, "slow down", 5000), 1, { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 }, () => 0)).toBe(5000);
    expect(retryDelayMs(new Error("retry"), 10, { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 }, () => 1)).toBe(8000);
  });

  it("retries an intermittent failure and never retries a non-retryable error", async () => {
    let calls = 0; const waits: number[] = [];
    const value = await withRetry(async () => { calls += 1; if (calls < 3) throw new ObjectStoreError(503, "temporary"); return "ok"; }, {
      policy: { attempts: 4, baseDelayMs: 1, maxDelayMs: 10 }, wait: async (ms) => { waits.push(ms); }, random: () => 0.5,
    });
    expect(value).toBe("ok"); expect(calls).toBe(3); expect(waits).toHaveLength(2);
    let denied = 0;
    await expect(withRetry(async () => { denied += 1; throw new ObjectStoreError(403, "denied"); }, { wait: async () => {} })).rejects.toThrow("denied");
    expect(denied).toBe(1);
  });

  it("stops waiting immediately when the sync is cancelled", async () => {
    const controller = new AbortController();
    const waiting = withRetry(async () => { throw new ObjectStoreError(503, "temporary"); }, {
      signal: controller.signal,
      policy: { attempts: 4, baseDelayMs: 1000, maxDelayMs: 1000 },
      wait: async (ms, signal) => { const timer = abortableDelay(ms, signal); controller.abort(new Error("cancelled")); await timer; },
    });
    await expect(waiting).rejects.toThrow("cancelled");
  });
});
