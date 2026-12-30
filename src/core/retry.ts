import { ObjectStoreError } from "./cloud-connection";
import { SyncUserError } from "../i18n/errors";

export interface RetryPolicy {
  /** Total attempts, including the first request. */
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = { attempts: 4, baseDelayMs: 400, maxDelayMs: 8000 };

function isAbortError(error: unknown): boolean {
  return typeof DOMException !== "undefined" && error instanceof DOMException && error.name === "AbortError";
}

export function isRetryableStoreError(error: unknown): boolean {
  if (isAbortError(error)) return false;
  if (error instanceof ObjectStoreError) return [408, 425, 429, 500, 502, 503, 504].includes(error.status);
  if (error instanceof SyncUserError) return error.code === "oss.network" || error.code === "s3.network";
  return false;
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(timer); reject(signal?.reason ?? new DOMException("Aborted", "AbortError")); };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function retryAfterMsFromHeaders(headers: Record<string, string>): number | undefined {
  const value = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after")?.[1]?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.max(0, Number(value) * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

export function retryDelayMs(error: unknown, attempt: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const suggested = error instanceof ObjectStoreError && Number.isFinite(error.retryAfterMs) ? error.retryAfterMs! : 0;
  const exponential = policy.baseDelayMs * 2 ** (attempt - 1);
  const jittered = exponential * (0.75 + Math.min(1, Math.max(0, random())) * 0.5);
  return Math.max(0, Math.min(policy.maxDelayMs, Math.max(jittered, suggested)));
}

export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: {
    policy?: Partial<RetryPolicy>;
    signal?: AbortSignal;
    retryable?: (error: unknown) => boolean;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
    random?: () => number;
  } = {},
): Promise<T> {
  const policy = { ...DEFAULT_RETRY_POLICY, ...(options.policy ?? {}) };
  const retryable = options.retryable ?? isRetryableStoreError;
  const wait = options.wait ?? abortableDelay;
  for (let attempt = 1; ; attempt += 1) {
    options.signal?.throwIfAborted();
    try { return await operation(attempt); }
    catch (error) {
      if (attempt >= policy.attempts || options.signal?.aborted || !retryable(error)) throw error;
      await wait(retryDelayMs(error, attempt, policy, options.random), options.signal);
    }
  }
}
