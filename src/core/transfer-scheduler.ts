import { msg } from "../i18n";
export type SyncPlatform = "desktop" | "mobile";

export interface TransferSchedulerOptions {
  platform: SyncPlatform;
  /** 自动并发上限；桌面最多 8，移动端最多 4，避免无界并发拖垮 WebView。 */
  maximum?: number;
  /** 可选起始值，必须位于 1 到上限之间。默认桌面 4、移动 2。 */
  initial?: number;
  /** 连续成功后增长到上限所需的成功次数，默认 8。 */
  rampAfter?: number;
  onConcurrencyChange?: (current: number, reason: "increase" | "backoff") => void;
}

export interface TransferSummary {
  completed: number;
  started: number;
  peakConcurrency: number;
  finalConcurrency: number;
}

export class TransferCancelledError extends Error {
  readonly name = "TransferCancelledError";
  constructor(message = msg("runtime.auto3")) { super(message); }
}

/**
 * 有界、可取消、自动降速的传输调度器（与具体 OSS/磁盘协议无关）。
 *
 * 安全约定：
 * - cancel 后不再启动任何尚未开始的任务；
 * - 已开始的请求会收到 abort signal，但本方法一定等待它们结束/超时；
 * - 任一任务失败时停止派发其他任务，并等待在途任务收敛后抛错；
 * - 不自动重试有副作用的写操作；重试由上层在幂等/校验后决定。
 * 这只是并发控制，不代替同步事务和回滚。
 */
export class TransferScheduler {
  readonly platform: SyncPlatform;
  readonly maximum: number;
  current: number;
  private readonly rampAfter: number;
  private streak = 0;
  private readonly onChange?: TransferSchedulerOptions["onConcurrencyChange"];

  constructor(options: TransferSchedulerOptions) {
    this.platform = options.platform;
    const hardCap = options.platform === "desktop" ? 8 : 4;
    const recommended = options.platform === "desktop" ? 4 : 2;
    this.maximum = Math.max(1, Math.min(options.maximum ?? hardCap, hardCap));
    this.current = Math.max(1, Math.min(options.initial ?? recommended, this.maximum));
    this.rampAfter = Math.max(1, options.rampAfter ?? 8);
    this.onChange = options.onConcurrencyChange;
  }

  /** 成功：连续成功后逐步增加并发，直到平台/用户上限。 */
  private recordSuccess(): void {
    this.streak += 1;
    if (this.current < this.maximum && this.streak >= this.rampAfter) {
      this.current += 1;
      this.streak = 0;
      this.onChange?.(this.current, "increase");
    }
  }

  /** 失败/限流：立即回到保守并发，避免雪崩式重试。 */
  private recordFailure(): void {
    this.streak = 0;
    const floor = this.platform === "desktop" ? 1 : 1;
    const next = Math.max(floor, Math.floor(this.current / 2));
    if (next !== this.current) {
      this.current = next;
      this.onChange?.(next, "backoff");
    }
  }

  async run<T>(
    tasks: ReadonlyArray<(signal: AbortSignal) => Promise<T>>,
    externalSignal?: AbortSignal,
  ): Promise<{ results: T[]; summary: TransferSummary }> {
    if (externalSignal?.aborted) throw new TransferCancelledError();
    const controller = new AbortController();
    const results: T[] = new Array(tasks.length);
    let next = 0;
    let active = 0;
    let completed = 0;
    let peak = 0;
    let firstError: unknown = null;
    let cancelled = false;
    const onAbort = () => { cancelled = true; controller.abort(externalSignal?.reason ?? new TransferCancelledError()); };
    externalSignal?.addEventListener("abort", onAbort, { once: true });

    return new Promise((resolve, reject) => {
      const finishIfIdle = () => {
        if (active > 0) return;
        externalSignal?.removeEventListener("abort", onAbort);
        const summary = { completed, started: next, peakConcurrency: peak, finalConcurrency: this.current };
        if (firstError) reject(firstError);
        else if (cancelled) reject(new TransferCancelledError());
        else resolve({ results, summary });
      };
      const launch = () => {
        if (cancelled || firstError) { finishIfIdle(); return; }
        while (!cancelled && !firstError && next < tasks.length && active < this.current) {
          const index = next++;
          active += 1;
          peak = Math.max(peak, active);
          Promise.resolve()
            .then(() => tasks[index]!(controller.signal))
            .then((value) => {
              results[index] = value;
              completed += 1;
              this.recordSuccess();
            }, (error) => {
              // 只记录首个错误；其他在途任务仍需收敛，防止后台遗留写操作。
              if (!firstError && !cancelled) {
                firstError = error;
                this.recordFailure();
                controller.abort(error);
              }
            })
            .finally(() => {
              active -= 1;
              if (firstError || cancelled) finishIfIdle();
              else { launch(); finishIfIdle(); }
            });
        }
        finishIfIdle();
      };
      launch();
    });
  }
}

/** UI 展示用的推荐值；真正吞吐需由基准测试和自适应降速共同决定。 */
export function recommendedConcurrency(platform: SyncPlatform): { initial: number; maximum: number; memoryMiB: number } {
  return platform === "desktop" ? { initial: 4, maximum: 8, memoryMiB: 64 } : { initial: 2, maximum: 4, memoryMiB: 24 };
}
