import type { OssEncryptedRepository } from "./oss-encrypted-repo";
import type { MobileVaultBackend } from "../platform/mobile-vault";
import { scanMobileVault } from "../platform/mobile-vault";
import { planSync, type SyncBaseline, type SyncEntry, type SyncPlan, type SyncStrategy } from "./sync-plan";
import { filterSyncEntries } from "./sync-scope";

export interface MobileOssPreviewInput {
  backend: MobileVaultBackend;
  repo: OssEncryptedRepository;
  key: Uint8Array;
  deviceId: string;
  strategy: SyncStrategy;
  baseline: SyncBaseline;
  /** Opt-in safe .obsidian subset. Defaults to off. */
  includeConfig?: boolean;
  signal?: AbortSignal;
  now?: Date;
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
  const scanned = await scanMobileVault(input.backend, input.signal, includeConfig);
  const local: SyncEntry[] = scanned.map(({ path, hash, size, objectDigest }) => ({ path, hash, size, ...(objectDigest ? { objectDigest } : {}) }));
  const head = await input.repo.readMainHead(input.key);
  const remote = filterSyncEntries(head?.entries ?? [], includeConfig);
  const baseline: SyncBaseline = { entries: Object.fromEntries(filterSyncEntries(Object.entries(input.baseline.entries).map(([path, value]) => ({ path, ...value })), includeConfig).map(({ path, ...value }) => [path, value])) };
  return { plan: planSync(input.strategy, local, remote, baseline), local, remote, generation: head?.generation ?? 0 };
}
