import { describe, expect, it } from "vitest";
import { recommendedConcurrency, TransferCancelledError, TransferScheduler } from "../src/core/transfer-scheduler";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** 测试用延迟任务，可观测当前并发峰值。 */
function deferredTask(active: { now: number; peak: number }, release: () => void) {
  return (signal: AbortSignal) => new Promise<number>((resolve, reject) => {
    active.now += 1;
    active.peak = Math.max(active.peak, active.now);
    let settled = false;
    const finish = () => { if (!settled) { settled = true; active.now -= 1; release(); resolve(active.peak); } };
    signal.addEventListener("abort", () => { if (!settled) { settled = true; active.now -= 1; reject(signal.reason ?? new Error("aborted")); } }, { once: true });
    setTimeout(finish, 2);
  });
}

describe("SnapVault Sync 有界并发与取消调度",() => {
  it("遵守自动并发上限并推荐桌面/移动不同配置", () => {
    const desktop = new TransferScheduler({ platform: "desktop", maximum: 99, initial: 99 });
    expect(desktop.maximum).toBe(8);
    expect(desktop.current).toBe(8);
    const mobile = new TransferScheduler({ platform: "mobile", maximum: 99, initial: 99 });
    expect(mobile.maximum).toBe(4);
    expect(mobile.current).toBe(4);
    expect(recommendedConcurrency("desktop")).toEqual({ initial: 4, maximum: 8, memoryMiB: 64 });
    expect(recommendedConcurrency("mobile")).toEqual({ initial: 2, maximum: 4, memoryMiB: 24 });
  });

  it("连续成功后逐步升速但永不超过上限，且所有任务只执行一次", async () => {
    const scheduler = new TransferScheduler({ platform: "desktop", initial: 2, maximum: 4, rampAfter: 2 });
    const state = { now: 0, peak: 0 };
    const ran: number[] = [];
    const tasks = Array.from({ length: 20 }, (_, index) => async (signal: AbortSignal) => {
      ran.push(index);
      return deferredTask(state, () => {})(signal);
    });
    const { summary } = await scheduler.run(tasks);
    expect(summary.completed).toBe(20);
    expect(summary.started).toBe(20);
    expect(summary.peakConcurrency).toBeLessThanOrEqual(4);
    expect(summary.peakConcurrency).toBeGreaterThanOrEqual(2);
    expect(new Set(ran).size).toBe(20);
    expect(scheduler.current).toBeLessThanOrEqual(4);
  });

  it("取消后不派发待处理任务，等待在途收敛并抛出取消错误", async () => {
    const scheduler = new TransferScheduler({ platform: "mobile", initial: 2, maximum: 2 });
    const controller = new AbortController();
    let started = 0;
    const tasks = Array.from({ length: 10 }, () => async (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
      started += 1;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const running = scheduler.run(tasks, controller.signal);
    await tick();
    expect(started).toBe(2);
    controller.abort();
    await expect(running).rejects.toBeInstanceOf(TransferCancelledError);
    expect(started).toBe(2);
  });

  it("一个任务失败会停止后续派发、通知在途任务并降低并发", async () => {
    const scheduler = new TransferScheduler({ platform: "desktop", initial: 4, maximum: 4 });
    let started = 0;
    const signals: AbortSignal[] = [];
    const tasks = Array.from({ length: 12 }, (_, index) => async (signal: AbortSignal) => {
      started += 1;
      signals.push(signal);
      if (index === 1) throw new Error("模拟 429 限流");
      return new Promise<void>((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    await expect(scheduler.run(tasks)).rejects.toThrow("模拟 429 限流");
    expect(started).toBeLessThan(12);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(scheduler.current).toBe(2);
  });
});
