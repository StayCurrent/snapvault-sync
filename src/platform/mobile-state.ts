import type { SyncBaseline } from "../core/sync-plan";
import type { SyncHistoryEntry } from "../core/sync-history";
import { normalizeSyncFilterSettings, type SyncFilterSettings } from "../core/sync-filter";
import { readCloudConnection, type CloudConnection } from "../core/cloud-connection";

/** Legacy name kept for storage/API compatibility; the cloud slot may hold OSS or S3. */
export type MobileOssConnection = CloudConnection;
/** 移动端非敏感持久状态；不含同步码、AccessKey Secret、数据库密钥或文件内容。 */
export interface MobileStoredState {
  version: 1;
  deviceId: string;
  deviceName: string;
  baseline: SyncBaseline;
  lastSuccessAt?: string;
  oss?: MobileOssConnection;
  confirmBeforeEverySync: boolean;
  /** Opt-in safe subset of .obsidian. Old states without the field remain off. */
  syncConfigFolder?: boolean;
  /** Local-only type/size/name filter policy. Missing means legacy all-included defaults. */
  filter?: SyncFilterSettings;
  strategy: "bidirectional" | "local-to-remote" | "remote-to-local";
  /** 界面语言；旧状态没有该字段时跟随自动。 */
  language?: "auto" | "zh" | "en";
  history?: SyncHistoryEntry[];
  /** 新加入且尚未建立基线：只允许双向或云端覆盖本地。 */
  newDevice?: boolean;
  /** Last known main-manifest generation; shown as a sync-library version, never as an OSS object version. */
  lastGeneration?: number;
  /** Optional cloud object VersionId of the current main head, for checking in the provider console. */
  lastObjectVersionId?: string;
  /** Opt-in large-file chunked object format. Older plugin versions cannot read newly chunked files. */
  largeFileChunking?: boolean;
}
export const MOBILE_STATE_KEY_PREFIX = "snapvault-sync:state:";

/**
 * 使用 Web Storage 的移动端状态仓库。按 vaultId 隔离；
 * 只保存哈希基线、设备标识与连接非秘密字段，凭据与同步码必须使用独立安全存储。
 */
export class MobileStateStore {
  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, private readonly vaultId: string) {}
  private key(): string { return MOBILE_STATE_KEY_PREFIX + this.vaultId; }
  load(defaults: MobileStoredState): MobileStoredState {
    try {
      const raw = this.storage.getItem(this.key()); if (!raw) return defaults;
      const value = JSON.parse(raw) as Partial<MobileStoredState>;
      if (value.version !== 1 || typeof value.deviceId !== "string" || typeof value.deviceName !== "string") return defaults;
      const oss = readCloudConnection(value.oss);
      const baseline = value.baseline && value.baseline.entries && typeof value.baseline.entries === "object" ? { entries: value.baseline.entries } : defaults.baseline;
      const language = value.language === "zh" || value.language === "en" ? value.language : "auto";
      const history = Array.isArray(value.history) ? value.history.filter((entry): entry is SyncHistoryEntry => !!entry && typeof entry === "object" && typeof entry.at === "string" && typeof entry.deviceName === "string" && (entry.status === "success" || entry.status === "failed" || entry.status === "cancelled") && (entry.strategy === "bidirectional" || entry.strategy === "local-to-remote" || entry.strategy === "remote-to-local")) : undefined;
      return { version: 1, deviceId: value.deviceId, deviceName: value.deviceName.slice(0, 80) || defaults.deviceName, baseline, ...(typeof value.lastSuccessAt === "string" ? { lastSuccessAt: value.lastSuccessAt } : {}), ...(oss ? { oss } : {}), ...(typeof value.lastGeneration === "number" && Number.isSafeInteger(value.lastGeneration) && value.lastGeneration > 0 ? { lastGeneration: value.lastGeneration } : {}), ...(typeof value.lastObjectVersionId === "string" && value.lastObjectVersionId.length > 0 && value.lastObjectVersionId.length <= 256 ? { lastObjectVersionId: value.lastObjectVersionId } : {}), ...(typeof value.largeFileChunking === "boolean" ? { largeFileChunking: value.largeFileChunking === true } : {}), confirmBeforeEverySync: value.confirmBeforeEverySync !== false, ...(typeof value.syncConfigFolder === "boolean" ? { syncConfigFolder: value.syncConfigFolder === true } : {}), ...(value.filter !== undefined ? { filter: normalizeSyncFilterSettings(value.filter) } : {}), strategy: value.strategy === "local-to-remote" || value.strategy === "remote-to-local" ? value.strategy : "bidirectional", language, ...(history ? { history } : {}), ...(value.newDevice === true ? { newDevice: true } : {}) };
    } catch { return defaults; }
  }
  save(state: MobileStoredState): void { this.storage.setItem(this.key(), JSON.stringify(state)); }
  clear(): void { this.storage.removeItem(this.key()); }
}
