import { msg } from "../i18n";
import type { SyncStrategy } from "./sync-plan";
import type { SyncPlatform } from "./transfer-scheduler";
import { defaultSyncFilterSettings, normalizeSyncFilterSettings, type SyncFilterSettings } from "./sync-filter";

/** 0.1.0 本地偏好；不包含访问密钥或恢复码，秘密由本机安全存储单独管理。 */
export interface SyncPreferences {
  strategy: SyncStrategy;
  /** 每次手动同步前是否显示策略选择与变更预览；安全警告永远不能关闭。 */
  confirmBeforeEverySync: boolean;
  /** Opt-in safe subset of .obsidian (settings and presentation assets). Off by default. */
  syncConfigFolder: boolean;
  /** Local-only file filtering policy. Defaults retain all ordinary files. */
  filter: SyncFilterSettings;
  retentionDays: 7;
  autoConcurrency: boolean;
  maxConcurrency: number;
  deviceName: string;
  language: "auto" | "zh" | "en";
  /** Opt-in large-file chunked object format. Older plugin versions cannot read newly chunked files. */
  largeFileChunking: boolean;
}

export function defaultSyncPreferences(platform: SyncPlatform): SyncPreferences {
  return {
    strategy: "bidirectional",
    confirmBeforeEverySync: true,
    syncConfigFolder: false,
    filter: defaultSyncFilterSettings(),
    retentionDays: 7,
    autoConcurrency: true,
    maxConcurrency: platform === "desktop" ? 8 : 4,
    deviceName: platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2"),
    language: "auto",
    largeFileChunking: false,
  };
}

/**
 * 读取旧版本/损坏偏好时给出安全默认值。
 * 尤其是未知策略不能悄悄落入单向覆盖；并发不能超过平台硬上限。
 */
export function normalizeSyncPreferences(raw: unknown, platform: SyncPlatform): SyncPreferences {
  const defaults = defaultSyncPreferences(platform);
  if (!raw || typeof raw !== "object") return defaults;
  const input = raw as Partial<SyncPreferences>;
  const hardCap = platform === "desktop" ? 8 : 4;
  const strategies: SyncStrategy[] = ["bidirectional", "local-to-remote", "remote-to-local"];
  const name = typeof input.deviceName === "string" ? input.deviceName.trim().replace(/\s+/g, " ") : "";
  return {
    strategy: strategies.includes(input.strategy as SyncStrategy) ? input.strategy as SyncStrategy : defaults.strategy,
    // 若旧配置显式设为 false 则保留；其他非布尔值仍以确认开启为安全默认。
    confirmBeforeEverySync: input.confirmBeforeEverySync === false ? false : true,
    syncConfigFolder: input.syncConfigFolder === true,
    filter: normalizeSyncFilterSettings(input.filter),
    retentionDays: 7,
    autoConcurrency: input.autoConcurrency === false ? false : true,
    maxConcurrency: typeof input.maxConcurrency === "number" && Number.isFinite(input.maxConcurrency)
      ? Math.max(1, Math.min(hardCap, Math.floor(input.maxConcurrency))) : defaults.maxConcurrency,
    deviceName: name.length > 0 && name.length <= 80 ? name : defaults.deviceName,
    language: input.language === "zh" || input.language === "en" ? input.language : "auto",
    largeFileChunking: input.largeFileChunking === true,
  };
}

/** UI 层统一判断：哪些组合关闭预检后仍必须弹出风险确认。 */
export function requiresSafetyConfirmation(strategy: SyncStrategy, hasDeletionOrConflict: boolean, largeChange: boolean): boolean {
  return strategy !== "bidirectional" || hasDeletionOrConflict || largeChange;
}
