import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import type { MobileVaultBackend } from "../platform/mobile-vault";
import { scanMobileVaultWithFilter } from "../platform/mobile-vault";
import { planSync, type SyncBaseline, type SyncEntry, type SyncPlan, type SyncStrategy } from "./sync-plan";
import { activeBaselineEntries, compileSyncFilter, defaultSyncFilterSettings, type SyncFilterSettings } from "./sync-filter";
import type { VaultScanCache } from "./vault-scan-cache";

export interface MobileOssPreviewInput {
  backend: MobileVaultBackend;
  repo: OssEncryptedRepository;
  key: Uint8Array;
  deviceId: string;
  strategy: SyncStrategy;
  baseline: SyncBaseline;
  /** Opt-in safe .obsidian subset. Defaults to off. */
  includeConfig?: boolean;
  filter?: SyncFilterSettings;
  signal?: AbortSignal;
  now?: Date;
  /** Optional in-session hash cache; a second preview/execution scan reuses unchanged file hashes. */
  scanCache?: VaultScanCache;
}
export interface MobileOssPreview {
  plan: SyncPlan;
  local: SyncEntry[];
  remote: SyncEntry[];
  /** 仅移动端只读预检，不写 Vault、不发布远端 head。 */
  generation: number;
}

/**
 * 移动端阿里云 OSS 同步的只读预检：只用 Vault API 与纯 Web OSS 仓库。
 * 只有当前端本地文件（不含隐藏/配置）参与；远端条目来自已认证加密主 head。
 */
export async function previewMobileOssSync(input: MobileOssPreviewInput): Promise<MobileOssPreview> {
  input.signal?.throwIfAborted();
  const includeConfig = input.includeConfig === true;
  const filter = compileSyncFilter(input.filter ?? defaultSyncFilterSettings(), includeConfig);
  const [scanned, head] = await Promise.all([
    scanMobileVaultWithFilter(input.backend, input.signal, includeConfig, filter.settings, input.scanCache),
    input.repo.readMainHead(input.key),
  ]);
  const localSizes = new Map(scanned.candidates.map((candidate) => [candidate.path, candidate.size]));
  const local: SyncEntry[] = scanned.files.map(({ path, hash, size, objectDigest }) => ({ path, hash, size, ...(objectDigest ? { objectDigest } : {}) }));
  const remote = (head?.entries ?? []).filter((entry) => filter.evaluate(entry.path, entry.size).included);
  const baseline: SyncBaseline = { entries: activeBaselineEntries(input.baseline.entries, filter, localSizes, new Map(remote.map((entry) => [entry.path, entry.size]))) };
  return { plan: planSync(input.strategy, local, remote, baseline), local, remote, generation: head?.generation ?? 0 };
}
