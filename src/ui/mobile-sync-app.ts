import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TextComponent, TFile, setIcon, type App, type IconName, type ToggleComponent } from "obsidian";
import { buildDeviceInfo } from "../core/device-identity";
import { executeMobileOssSync, type MobileOssSyncResult } from "../core/mobile-oss-executor";
import { previewMobileOssSync, type MobileOssPreview } from "../core/mobile-oss-plan";
import { OssEncryptedRepository, type OssRecoverySummary } from "../core/oss-encrypted-repo";
import { cloudProvider, migrateLegacyS3Secrets, OSS_SECRET_KEYS as OSS_SECRETS, S3_SECRET_KEYS as S3_SECRETS, type CloudCredential, type CloudProvider, type CloudSecretKeys } from "../core/cloud-connection";
import { createVaultKey, fromBase64, generateSyncCode, normalizeSyncCode, unwrapVaultKey, vaultIdForCode } from "../core/sync-code";
import type { SyncBaseline, SyncStrategy } from "../core/sync-plan";
import { ObsidianMobileVaultBackend } from "../platform/obsidian-mobile-backend";
import { collectMobileSyncCandidates, writeMobileVaultFile } from "../platform/mobile-vault";
import { MOBILE_STATE_KEY_PREFIX, MobileStateStore, type MobileOssConnection, type MobileStoredState } from "../platform/mobile-state";
import { ObsidianOssTransport } from "../platform/obsidian-oss-transport";
import { createCloudClient } from "../targets/cloud-client";
import { localizeSyncDom, msg, resolveSyncLanguage, setSyncLanguage } from "../i18n";
import type { SyncProgress } from "../core/sync-progress";
import { formatBytes, formatSyncProgress } from "./sync-progress-format";
import { SyncCodeModal } from "./sync-code-qr";
import { createSectionHeading } from "./section-heading";
import { SyncFilterModal } from "./sync-filter-modal";
import { MobileConflictCenterModal } from "./mobile-conflict-modal";
import { decorateSyncSettingsNav } from "./sync-nav-icon";
import { analyzeSyncFilterCandidates, defaultSyncFilterSettings, normalizeSyncFilterSettings, type SyncFilterAnalysis, type SyncFilterSettings } from "../core/sync-filter";
import { SyncResultModal } from "./sync-result-modal";
import { CacheCleanupModal } from "./cache-cleanup-modal";
import { hideSyncProgressNotice, showSyncNotice } from "./sync-notice";
import { renderOperationPanel } from "./strategy-guide";
import { SyncHistoryModal } from "./sync-history-modal";
import { appendSyncHistory } from "../core/sync-history";
import { renderSponsorCard } from "./sponsor-card";
import { createSyncProgressView } from "./sync-progress-ui";
import { buildCloudPairingLink, parseCloudPairingLink } from "../core/pairing-link";
import { renderPreviewAnalysis } from "./sync-preview-view";
import { endLiveSyncProgress, mountInlineSyncProgress, showLiveSyncMessage, startLiveSyncProgress, updateLiveSyncProgress } from "./sync-live-progress";
import { formatTimestamp, primaryButtonLabel, renderSyncHero } from "./sync-hero";
import { renderLanguagePicker } from "./language-picker";
import { detectThisDeviceName, isGenericDeviceName } from "../platform/device-name";
import { renderDeviceDisclosure } from "./device-disclosure";
import { approvePairing, cancelPairing, consumePairing, createPairingOffer, pollPairingRequests, receivePairingKey, rejectPairingRequest, requestPairing, PAIRING_MAX_FAILURES, type HostPairingSession, type PairingRequest, type PairingStore } from "../core/pairing";
import { toBase64 } from "../core/sync-code";

// OSS、S3 与桌面本地/NAS 各自使用不同密钥槽，避免两套云端同步库互相覆盖凭据、恢复码或数据密钥。
const LEGACY_CODE = "snapvault-sync-code";
const INSTALLATION_ID = "snapvault-sync-installation-id";
const LABEL = (strategy: SyncStrategy): string => strategy === "bidirectional" ? msg("strategy.bidirectional") : strategy === "local-to-remote" ? msg("strategy.localToRemote") : msg("strategy.remoteToLocal");
import { collectConflictCandidates, isMergeableTextConflict, originalPathFromConflict } from "../core/conflict-paths";

/** 移动端纯 Web 控制器：所有重型桌面模块保持未加载，不接触 Node fs/path。 */
export class MobileSyncController {
  constructor(readonly plugin: Plugin, readonly provider: CloudProvider = "oss") {}
  private get keys(): CloudSecretKeys { return this.provider === "s3" ? S3_SECRETS : OSS_SECRETS; }
  /** 桌面统一设置页用来刷新嵌入式 OSS 页面；移动端独立标签页时不使用。 */
  settingsTab?: MobileSyncTab;
  get app(): App { return this.plugin.app; }
  /** 同一套 OSS 控制器在桌面与移动运行；仅调度并发与设备登记平台不同。 */
  get platform(): "desktop" | "mobile" { return Platform.isDesktopApp ? "desktop" : "mobile"; }
  /** 独立于同步码／配对会话的安装实例 ID；清除状态或重新加入也不能生成第二个身份。 */
  get installationId(): string { let id = this.app.secretStorage.getSecret(INSTALLATION_ID); if (!id || !/^device-[0-9a-f]{32}$/.test(id)) { id = buildDeviceInfo({ name: "device", platform: this.platform, appVersion: this.plugin.manifest.version }).deviceId; this.app.secretStorage.setSecret(INSTALLATION_ID, id); } return id; }
  get vaultName(): string { return this.app.vault.getName(); }
  get backend(): ObsidianMobileVaultBackend { return new ObsidianMobileVaultBackend(this.app.vault); }
  get code(): string | null { const keys = this.keys; const own = this.app.secretStorage.getSecret(keys.code); if (own) return own; if (this.provider !== "oss") return null; const legacy = this.app.secretStorage.getSecret(LEGACY_CODE); if (!legacy) return null; const localConfigured = Platform.isDesktopApp && !!(this.plugin as unknown as { data?: { targetRoot?: string } }).data?.targetRoot; if (localConfigured) return null; this.app.secretStorage.setSecret(keys.code, legacy); return legacy; }
  /** 一次性配对加入的设备没有长期同步码，只保存随机 vaultId 与本机安全存储中的数据密钥。 */
  get vaultId(): string | null { if (this.code) return vaultIdForCode(this.code); return /^[0-9a-f]{32}$/.test(this.app.secretStorage.getSecret(this.keys.pairedVault) || "") ? this.app.secretStorage.getSecret(this.keys.pairedVault)! : null; }
  get state(): MobileStoredState | null {
    const vaultId = this.vaultId; if (!vaultId) return null;
    const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2");
    const defaults: MobileStoredState = { version: 1, deviceId: this.installationId, deviceName: name, baseline: { entries: {} }, confirmBeforeEverySync: true, syncConfigFolder: false, filter: defaultSyncFilterSettings(), strategy: "bidirectional" };
    return new MobileStateStore(window.localStorage, vaultId).load(defaults);
  }
  get store(): MobileStateStore | null { return this.vaultId ? new MobileStateStore(window.localStorage, this.vaultId) : null; }
  saveState(state: MobileStoredState): void { this.store?.save(state); }
  private credentials(): CloudCredential | null { try { const v = JSON.parse(this.app.secretStorage.getSecret(this.keys.credentials) || "null") as CloudCredential | null; return v?.accessKeyId && v.accessKeySecret ? v : null; } catch { return null; } }
  private repository(vaultId: string, state: MobileStoredState, cred: CloudCredential): OssEncryptedRepository {
    if (!state.oss) throw new Error(msg("mobile.ossMissing"));
    const c = { ...state.oss, provider: this.provider }; return new OssEncryptedRepository(createCloudClient(c, cred, new ObsidianOssTransport(this.provider)), vaultId);
  }
  /** 由设置页传入非秘密连接与秘密凭据；本机只把凭据写 Obsidian SecretStorage。 */
  async create(connection: MobileOssConnection, cred: CloudCredential): Promise<string> {
    const normalized = this.normalizeConnection(connection); this.setConnection(normalized, cred); const code = generateSyncCode(); const state = { ...this.defaultState(), oss: normalized, deviceName: await detectThisDeviceName(this.platform, this.vaultName) }; const repo = this.repository(vaultIdForCode(code), state, cred);
    const { dataKey, wrapped } = await createVaultKey(code); await repo.initializeWrappedKey(wrapped);
    await repo.putDevice(dataKey, buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }));
    this.app.secretStorage.setSecret(this.keys.code, code); this.app.secretStorage.setSecret(this.keys.pairedVault, ""); this.app.secretStorage.setSecret(this.keys.dataKey, ""); this.saveState(state); return code;
  }
  async join(connection: MobileOssConnection, cred: CloudCredential, input: string): Promise<void> {
    const normalized = this.normalizeConnection(connection); const code = normalizeSyncCode(input); this.setConnection(normalized, cred); const state = this.rejoinState(vaultIdForCode(code), normalized, await detectThisDeviceName(this.platform, this.vaultName));
    const repo = this.repository(vaultIdForCode(code), state, cred); const dataKey = await unwrapVaultKey(code, await repo.readWrappedKey());
    await repo.putDevice(dataKey, buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }));
    this.app.secretStorage.setSecret(this.keys.code, code); this.app.secretStorage.setSecret(this.keys.pairedVault, ""); this.app.secretStorage.setSecret(this.keys.dataKey, ""); this.saveState(state);
  }
  private defaultState(): MobileStoredState { const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2"); return { version: 1, deviceId: this.installationId, deviceName: this.vaultName.slice(0, 60) || name, baseline: { entries: {} }, confirmBeforeEverySync: true, strategy: "bidirectional" }; }
  /** 重新授权时复用同一安装实例的旧基线，避免把离线旧文件当成新增而复活云端已删除文件。 */
  private rejoinState(vaultId: string, connection: MobileOssConnection, deviceName: string): MobileStoredState {
    const defaults: MobileStoredState = { ...this.defaultState(), oss: connection, deviceName, newDevice: true };
    try { if (!window.localStorage.getItem(MOBILE_STATE_KEY_PREFIX + vaultId)) return defaults; const previous = new MobileStateStore(window.localStorage, vaultId).load(defaults); if (previous.deviceId !== this.installationId) return defaults; const restricted = Object.keys(previous.baseline.entries).length === 0; return { ...previous, oss: connection, deviceName, newDevice: restricted, strategy: restricted && previous.strategy === "local-to-remote" ? "bidirectional" : previous.strategy }; } catch { return defaults; }
  }
  private normalizeConnection(connection: MobileOssConnection): MobileOssConnection { return { ...connection, provider: this.provider }; }
  private setConnection(connection: MobileOssConnection, cred: CloudCredential): void { if (!connection.region.trim() || !connection.bucket.trim()) throw new Error(msg("mobile.fillOss")); if (!cred.accessKeyId.trim() || !cred.accessKeySecret) throw new Error(msg("mobile.fillKeys")); this.app.secretStorage.setSecret(this.keys.credentials, JSON.stringify(cred)); }
  private async unlocked(): Promise<{ code: string; state: MobileStoredState; repo: OssEncryptedRepository; key: Uint8Array; cred: CloudCredential }> {
    const code = this.code; const vaultId = this.vaultId; const state = this.state; const cred = this.credentials(); if (!vaultId || !state?.oss || !cred) throw new Error(msg("mobile.notConnected"));
    const repo = this.repository(vaultId, state, cred);
    const key = code ? await unwrapVaultKey(code, await repo.readWrappedKey()) : fromBase64(this.app.secretStorage.getSecret(this.keys.dataKey) || "");
    if (key.byteLength !== 32) throw new Error(msg("mobile.notConnected"));
    const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === state.deviceId)) throw new Error(msg("device.revoked"));
    return { code: code ?? "", state, repo, key, cred };
  }
  private assertStrategyAllowed(state: MobileStoredState, strategy: SyncStrategy): void { if (state.newDevice && strategy === "local-to-remote") throw new Error(msg("strategyGuide.newDeviceRestricted")); }
  async preview(strategy: SyncStrategy): Promise<MobileOssPreview> { const { key, state, repo } = await this.unlocked(); this.assertStrategyAllowed(state, strategy); return previewMobileOssSync({ backend: this.backend, repo, key, deviceId: state.deviceId, strategy, baseline: state.baseline, includeConfig: state.syncConfigFolder === true, filter: normalizeSyncFilterSettings(state.filter) }); }
  /** Live metadata-only calculation for the local filter editor. No hashes, uploads or writes. */
  async analyzeFilter(settings: SyncFilterSettings, includeConfig = this.state?.syncConfigFolder === true): Promise<SyncFilterAnalysis> { return analyzeSyncFilterCandidates(await collectMobileSyncCandidates(this.backend), normalizeSyncFilterSettings(settings), includeConfig); }
  async sync(strategy: SyncStrategy, signal: AbortSignal, onProgress?: (progress: SyncProgress) => void, abort?: () => void): Promise<MobileOssSyncResult> {
    const { key, state, repo } = await this.unlocked();
    this.assertStrategyAllowed(state, strategy);
    repo.client.setAbortSignal(signal);
    let revoked = false; let checking = false; let watchdog: number | undefined;
    const guard = async (): Promise<void> => { const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === state.deviceId)) { revoked = true; abort?.(); throw new Error(msg("device.revoked")); } };
    try {
      watchdog = window.setInterval(() => { if (checking) return; checking = true; void guard().catch(() => {}).finally(() => { checking = false; }); }, 1200);
      const result = await executeMobileOssSync({ backend: this.backend, repo, key, deviceId: state.deviceId, strategy, baseline: state.baseline, includeConfig: state.syncConfigFolder === true, filter: normalizeSyncFilterSettings(state.filter), signal, platform: this.platform, onProgress, assertCommitAllowed: guard });
      // The main head is already committed here. Persist local success state first;
      // device-presence bookkeeping is best-effort and must never turn a committed sync into a reported failure.
      const now = new Date();
      state.baseline = { entries: result.baselineEntries };
      state.newDevice = false;
      state.history = appendSyncHistory(state.history, { at: now.toISOString(), strategy, status: "success", deviceName: state.deviceName, upload: result.uploaded, download: result.downloaded, deletedLocal: result.deletedLocal, deletedRemote: result.deletedRemote, conflicts: result.conflictCopies.length });
      state.lastSuccessAt = now.toISOString(); this.saveState(state);
      try { if (!revoked) { const existing = (await repo.listDevices(key)).find((item) => item.deviceId === state.deviceId); if (existing) await repo.putDevice(key, { ...existing, name: state.deviceName, lastSeenAt: now.toISOString(), appVersion: this.plugin.manifest.version, activatedAt: existing.activatedAt ?? now.toISOString(), pendingActivation: false }); } } catch { /* committed sync remains successful; presence refresh retries next sync */ }
      return result;
    } catch (error) { if (revoked) throw new Error(msg("device.revoked")); throw error; }
    finally { if (watchdog !== undefined) window.clearInterval(watchdog); repo.client.setAbortSignal(undefined); }
  }
  recordSyncFailure(strategy: SyncStrategy, error: unknown, cancelled: boolean): void { const state = this.state; if (!state) return; const message = error instanceof Error ? error.message : String(error); state.history = appendSyncHistory(state.history, { at: new Date().toISOString(), strategy, status: cancelled ? "cancelled" : "failed", deviceName: state.deviceName, ...(cancelled ? {} : { error: message }) }); this.saveState(state); }
  async disconnect(): Promise<void> { const store = this.store; this.app.secretStorage.setSecret(this.keys.code, ""); this.app.secretStorage.setSecret(this.keys.dataKey, ""); this.app.secretStorage.setSecret(this.keys.pairedVault, ""); this.app.secretStorage.setSecret(this.keys.credentials, ""); store?.clear(); }
  async listDevices(): Promise<Array<{ deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string }>> { const { key, repo } = await this.unlocked(); return (await repo.listDevices(key)).filter((device) => device.pendingActivation !== true && !device.revokedAt); }
  async removeDevice(deviceId: string): Promise<void> { const state = this.state; if (!state || deviceId === state.deviceId) throw new Error(msg("devices.removeFailed")); const { key, repo } = await this.unlocked(); await repo.removeDevice(key, deviceId); }
  /** 仅探测授权是否已被移除；网络/解密等其他错误不误判为下线。 */
  async isRevoked(): Promise<boolean> { try { await this.unlocked(); return false; } catch (error) { return error instanceof Error && error.message === msg("device.revoked"); } }
  /** 被移除设备保留原 OSS 连接与基线，只需重新获得授权，无需重新填写配置。 */
  async rejoinWithOneTimeCode(input: string, signal?: AbortSignal, onRequestSent?: () => void): Promise<void> { const state = this.state; const cred = this.credentials(); if (!state?.oss || !cred) throw new Error(msg("mobile.notConnected")); await this.joinOneTime(state.oss, cred, input, signal, onRequestSent); }
  async rejoinWithRecoveryCode(input: string): Promise<void> { const state = this.state; const cred = this.credentials(); if (!state?.oss || !cred) throw new Error(msg("mobile.notConnected")); await this.join(state.oss, cred, input); }
  async clearCache(): Promise<number> { const { key, repo } = await this.unlocked(); return repo.purgeOrphanObjects(key); }
  private dismissedConflicts(): Record<string, number> { try { const value = JSON.parse(window.localStorage.getItem(`snapvault-sync-dismissed-conflicts:${this.vaultId ?? "none"}`) || "{}") as Record<string, number>; return value && typeof value === "object" ? value : {}; } catch { return {}; } }
  /** Paths returned by the latest committed sync. adapter.list is the source of truth; vault.getFiles may lag. */
  private knownConflicts = new Set<string>();
  registerConflict(copyPath: string): void { this.knownConflicts.add(copyPath); }
  /** “保留两份”只在本机隐藏当前副本版本；副本再次被修改后重新进入待处理列表。 */
  async keepBothConflict(copyPath: string): Promise<void> { try { const stat = await this.app.vault.adapter.stat(copyPath); if (!stat) return; const dismissed = this.dismissedConflicts(); dismissed[copyPath] = stat.mtime; window.localStorage.setItem(`snapvault-sync-dismissed-conflicts:${this.vaultId ?? "none"}`, JSON.stringify(dismissed)); } catch { /* 本地存储不可用时仍保留文件，只是仍会显示在列表中 */ } }
  private async conflictPaths(): Promise<string[]> { const scanned: string[] = []; const adapter = this.app.vault.adapter; const walk = async (directory: string): Promise<void> => { let listing; try { listing = await adapter.list(directory); } catch { return; } for (const file of listing.files) scanned.push(file); for (const folder of listing.folders) await walk(folder); }; await walk(""); return collectConflictCandidates(scanned, this.knownConflicts); }
  /** 冲突中心基于 Vault 适配器的真实文件，而不是可能尚未更新的 Vault 高层 TFile 索引。 */
  async listConflicts(): Promise<Array<{ original: string; copy: string; text: boolean; originalSize: number; copySize: number; copyMtime: number; originalMtime: number }>> {
    const result: Array<{ original: string; copy: string; text: boolean; originalSize: number; copySize: number; copyMtime: number; originalMtime: number }> = []; const dismissed = this.dismissedConflicts(); const adapter = this.app.vault.adapter;
    for (const copy of await this.conflictPaths()) {
      const original = originalPathFromConflict(copy); if (!original) continue; if (!(await adapter.exists(copy)) || !(await adapter.exists(original))) continue; const stat = await adapter.stat(copy); const originalStat = await adapter.stat(original); if ((dismissed[copy] ?? -1) >= (stat?.mtime ?? 0)) continue; result.push({ original, copy, text: isMergeableTextConflict(original), originalSize: originalStat?.size ?? 0, copySize: stat?.size ?? 0, copyMtime: stat?.mtime ?? Date.now(), originalMtime: originalStat?.mtime ?? Date.now() });
    }
    return result.sort((a, b) => a.original.localeCompare(b.original));
  }
  async readConflict(original: string, copy: string): Promise<{ originalText: string; copyText: string }> { if (!isMergeableTextConflict(original) || !(await this.backend.exists(original)) || !(await this.backend.exists(copy))) throw new Error(msg("merge.conflictChanged")); const decoder = new TextDecoder(); return { originalText: decoder.decode(await this.backend.readBinary(original)), copyText: decoder.decode(await this.backend.readBinary(copy)) }; }
  /**
   * 解决冲突：local（保留本地，归档并移除远端副本）、remote（使用远端，归档旧本地并移除副本）、merge（用户编辑结果，双方旧版都归档）、keep（两份均保留）。
   * 旧版本先写入 OSS 共享 7 天恢复区，写入或归档失败不会删除源文件。
   */
  async resolveConflict(original: string, copy: string, action: "local" | "remote" | "merge" | "keep", mergedText?: string): Promise<void> {
    if (!(await this.backend.exists(original)) || !(await this.backend.exists(copy))) throw new Error(msg("merge.conflictChanged"));
    if (action === "keep") return;
    const { key, repo } = await this.unlocked(); const now = new Date(); const archive = async (path: string, reason: string): Promise<void> => { const data = await this.backend.readBinary(path); await repo.putRecovery(key, { originalPath: path, reason, deviceId: this.state?.deviceId ?? this.installationId, data, now }); };
    if (action === "local") { await archive(copy, "conflict-discarded"); await this.backend.remove(copy); this.knownConflicts.delete(copy); return; }
    if (action === "remote") { await archive(original, "overwritten"); const data = await this.backend.readBinary(copy); await this.backend.writeBinary(original, data); await this.backend.remove(copy); this.knownConflicts.delete(copy); return; }
    if (!isMergeableTextConflict(original) || typeof mergedText !== "string") throw new Error(msg("merge.textOnly"));
    await archive(original, "merged"); await archive(copy, "conflict-discarded"); await this.backend.writeBinary(original, new TextEncoder().encode(mergedText)); await this.backend.remove(copy); this.knownConflicts.delete(copy);
  }
  /** 旧测试状态用“桌面设备／手机／知识库名”占位时，升级为系统 hostname 或移动设备自身名称。 */
  async ensureDeviceName(): Promise<void> {
    const state = this.state; if (!state) return;
    const stableId = this.installationId;
    if (state.deviceId !== stableId) {
      const oldId = state.deviceId; state.deviceId = stableId; this.saveState(state);
      try { const vaultId = this.vaultId; const cred = this.credentials(); if (!vaultId || !cred || !state.oss) return; const repo = this.repository(vaultId, state, cred); const key = this.code ? await unwrapVaultKey(this.code, await repo.readWrappedKey()) : fromBase64(this.app.secretStorage.getSecret(this.keys.dataKey) || ""); const devices = await repo.listDevices(key); const old = devices.find((item) => item.deviceId === oldId); if (old && old.platform === this.platform) await repo.removeDevice(key, oldId); await repo.putDevice(key, buildDeviceInfo({ deviceId: stableId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version })); } catch { /* 授权已失效时由 unlocked 的拒绝检查处理 */ }
    }
    const detected = await detectThisDeviceName(this.platform, this.vaultName);
    if (!detected || detected === state.deviceName) return;
    state.deviceName = detected; this.saveState(state);
    try { const { key, repo } = await this.unlocked(); const existing = (await repo.listDevices(key)).find((item) => item.deviceId === state.deviceId); await repo.putDevice(key, { ...(existing ?? buildDeviceInfo({ deviceId: state.deviceId, name: detected, platform: this.platform, appVersion: this.plugin.manifest.version })), name: detected, lastSeenAt: new Date().toISOString() }); } catch { /* 下次成功同步会再次登记名称 */ }
  }
  /** 已有设备进入一次性配对：返回临时会话与当前库密钥，仅保存在内存和闭包中。 */
  async startPairing(): Promise<{ session: HostPairingSession; key: Uint8Array; client: PairingStore }> { const { key, repo } = await this.unlocked(); return { session: await createPairingOffer(repo.client, repo.vaultId, new Date()), key, client: repo.client }; }
  /**
   * 新设备：输入 6 位一次性码，等待已有设备人工批准，拿到随机数据密钥后仅保存于本机 SecretStorage。
   * 不会得到或保存已有设备的长期恢复码。
   */
  async joinOneTime(connection: MobileOssConnection, cred: CloudCredential, input: string, signal?: AbortSignal, onRequestSent?: () => void): Promise<void> {
    const normalized = this.normalizeConnection(connection);
    const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2");
    const raw = createCloudClient(normalized, cred, new ObsidianOssTransport(this.provider));
    if (signal) raw.setAbortSignal(signal);
    const pending = await requestPairing(raw, input, await detectThisDeviceName(this.platform, this.vaultName), this.platform, new Date());
    onRequestSent?.();
    const deadline = Date.now() + 2 * 60 * 1000; let joined: { key: Uint8Array; vaultId: string; sid: string } | null = null;
    while (!joined) {
      signal?.throwIfAborted(); if (Date.now() > deadline) throw new Error(msg("pairing.timeout"));
      for (const request of pending.requests) { const offer = pending.offers.find((item) => item.sid === request.sid); if (!offer) continue; try { const key = await receivePairingKey(raw, pending.secretKey, offer, request.rid); joined = { key, vaultId: offer.vaultId, sid: offer.sid }; break; } catch { /* 尚未批准或仍在加密写入，下次轮询重试 */ } }
      if (!joined) await new Promise((resolve) => window.setTimeout(resolve, 700));
    }
    raw.setAbortSignal(undefined);
    this.setConnection(normalized, cred); const state = this.rejoinState(joined.vaultId, normalized, await detectThisDeviceName(this.platform, this.vaultName)); const repo = new OssEncryptedRepository(raw, joined.vaultId);
    this.app.secretStorage.setSecret(this.keys.code, ""); this.app.secretStorage.setSecret(this.keys.dataKey, toBase64(joined.key)); this.app.secretStorage.setSecret(this.keys.pairedVault, joined.vaultId); this.saveState(state);
    // The key is already received and stored locally. Consuming the pairing session
    // is cleanup only; a cleanup/DeleteObject signature error must not discard a successful rejoin.
    try { await consumePairing(raw, joined.sid); } catch { /* stale pairing artifacts are cleaned on a later session */ }
    // A device becomes visible in the joined-device list only after consuming the
    // approved pairing session. It is still pending (and therefore hidden) until
    // its first successful sync confirms that it can actually use the vault.
    await repo.putDevice(joined.key, { ...buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }), pendingActivation: true });
  }
  async listRecovery(): Promise<OssRecoverySummary[]> { const { key, repo } = await this.unlocked(); return repo.listRecovery(key); }
  /**
   * 恢复旧版本：默认原路径，已被占用时拒绝覆盖；asCopy 时生成唯一 recovered 文件名。
   * 文件写入并校验成功后才从共享恢复区移除，避免恢复失败同时丢失副本。
   */
  async restoreRecovery(id: string, asCopy: boolean): Promise<string> {
    const { key, repo } = await this.unlocked(); const item = await repo.getRecoveryData(key, id); let target = item.originalPath;
    if (await this.backend.exists(target)) {
      if (!asCopy) throw new Error(msg("mobile.targetExists"));
      const dot = target.lastIndexOf("."); const slash = target.lastIndexOf("/"); const stem = dot > slash ? target.slice(0, dot) : target; const ext = dot > slash ? target.slice(dot) : "";
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15); let n = 1;
      do { target = `${stem}.recovered-${stamp}${n > 1 ? "-" + n : ""}${ext}`; n += 1; } while (await this.backend.exists(target));
    }
    await writeMobileVaultFile(this.backend, target, fromBase64(item.dataBase64), undefined, true);
    await repo.removeRecovery(key, id); return target;
  }
}

/**
 * Move an S3 connection saved by the 1.0.18 release candidate from the old
 * shared cloud slot into the dedicated S3 secret slots. The VaultId-keyed
 * state is unchanged and already contains provider: "s3".
 */
export function migrateLegacyS3Storage(plugin: Plugin): void {
  migrateLegacyS3Secrets(plugin.app.secretStorage, (vaultId) => {
    try { return window.localStorage.getItem(MOBILE_STATE_KEY_PREFIX + vaultId); } catch { return null; }
  }, vaultIdForCode);
}

export function mountMobileSync(plugin: Plugin, options: { ribbon?: boolean; ribbonName?: string; registerTab?: boolean; provider?: CloudProvider; registerCommand?: boolean } = {}): MobileSyncController {
  const provider = options.provider ?? "oss";
  if (provider === "oss") migrateLegacyS3Storage(plugin);
  const controller = new MobileSyncController(plugin, provider);
  const tab = new MobileSyncTab(plugin.app, plugin, controller); controller.settingsTab = tab;
  const openSettings = (): void => { const app = plugin.app as unknown as { setting: { open(): void; openTabById(id: string): void } }; app.setting.open(); app.setting.openTabById(plugin.manifest.id); };
  if (options.registerTab !== false) plugin.addSettingTab(tab);
  if (options.ribbon !== false) plugin.addRibbonIcon("snapvault-sync", options.ribbonName ?? "SnapVault Sync", openSettings);
  if (options.registerCommand !== false) plugin.addCommand({ id: provider === "s3" ? "open-mobile-sync-s3" : "open-mobile-sync", name: msg("runtime.auto114"), callback: openSettings });
  return controller;
}

export function mountMobileSyncHome(plugin: Plugin, options: { ribbon?: boolean; ribbonName?: string } = {}): { oss: MobileSyncController; s3: MobileSyncController } {
  const oss = mountMobileSync(plugin, { ribbon: false, registerTab: false, registerCommand: false, provider: "oss" });
  const s3 = mountMobileSync(plugin, { ribbon: false, registerTab: false, registerCommand: false, provider: "s3" });
  const home = new MobileCloudHomeTab(plugin.app, plugin, { oss, s3 });
  oss.settingsTab?.setHostRefresh(() => home.display()); s3.settingsTab?.setHostRefresh(() => home.display());
  const openSettings = (): void => { const app = plugin.app as unknown as { setting: { open(): void; openTabById(id: string): void } }; app.setting.open(); app.setting.openTabById(plugin.manifest.id); };
  plugin.addSettingTab(home);
  if (options.ribbon !== false) plugin.addRibbonIcon("snapvault-sync", options.ribbonName ?? "SnapVault Sync", openSettings);
  plugin.addCommand({ id: "open-mobile-sync", name: msg("runtime.auto114"), callback: openSettings });
  return { oss, s3 };
}

class MobileSyncTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: Plugin, private readonly c: MobileSyncController) { super(app, plugin); }
  private hostRefresh?: () => void;
  setHostRefresh(callback?: () => void): void { this.hostRefresh = callback; }
  getDisplayText(): string { return "SnapVault Sync"; }
  display(): void { decorateSyncSettingsNav(this.containerEl.ownerDocument); if (this.hostRefresh) { this.hostRefresh(); return; } this.renderInto(this.containerEl); }
  renderInto(containerEl: HTMLElement, isCurrent: () => boolean = () => true): void { decorateSyncSettingsNav(containerEl.ownerDocument); void this.render(containerEl, isCurrent).then(() => { if (isCurrent()) { localizeSyncDom(containerEl); if (!this.hostRefresh) { const footer = containerEl.createDiv({ cls: "snapvault-sync-sponsor-wrap" }); renderSponsorCard(footer, this.plugin.manifest); } } }).catch((e) => { if (isCurrent()) containerEl.createEl("p", { cls: "sv-danger", text: e instanceof Error ? e.message : String(e) }); }); }
  private async render(containerEl: HTMLElement = this.containerEl, isCurrent: () => boolean = () => true): Promise<void> {
    containerEl.empty(); containerEl.addClass("snapvault-sync-view"); const preload = containerEl.createDiv({ cls: "snapvault-sync-page-loading" }); preload.createDiv({ cls: "snapvault-sync-page-loading-label", text: msg("page.loading") }); preload.createDiv({ cls: "snapvault-sync-page-loading-track" }).createDiv({ cls: "snapvault-sync-page-loading-bar" });
    await this.c.ensureDeviceName(); const state = this.c.state;
    if (!isCurrent()) return;
    if (!this.hostRefresh) setSyncLanguage(resolveSyncLanguage(state?.language ?? "auto"));
    containerEl.empty(); containerEl.addClass("snapvault-sync-view"); const intro = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-intro" });
    const brandRow = intro.createDiv({ cls: "snapvault-sync-brand-row" }); brandRow.createDiv({ cls: "snapvault-sync-brand-mark", text: "↻" }); const brandCopy = brandRow.createDiv({ cls: "snapvault-sync-brand-copy" }); const titleLine = brandCopy.createDiv({ cls: "snapvault-sync-title-line" }); createSectionHeading(titleLine, "SnapVault Sync", "snapvault-sync-brand-heading"); titleLine.createDiv({ cls: "snapvault-sync-version", text: msg("hero.version", { version: this.plugin.manifest.version }) }); titleLine.createDiv({ cls: "snapvault-sync-source-badge", text: msg(this.c.provider === "s3" ? "source.s3" : "source.oss") }); brandCopy.createEl("p", { cls: "snapvault-sync-product-intro", text: msg("hero.productIntro") }); brandCopy.createEl("p", { cls: "snapvault-sync-family-hint", text: msg("hero.familyHint") });
    if (!this.c.vaultId || !state?.oss) {
      const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); const pending = status.createDiv({ cls: "snapvault-sync-setup-status" }); pending.createEl("strong", { text: msg(this.c.provider === "s3" ? "setup.s3StatusTitle" : "setup.ossStatusTitle") }); pending.createEl("p", { text: msg(this.c.provider === "s3" ? "setup.s3StatusDesc" : "setup.ossStatusDesc") });
      const actionArea = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(actionArea, msg("zone.action"), "snapvault-sync-zone-title"); const panel = actionArea.createDiv({ cls: "snapvault-sync-operation-panel snapvault-sync-setup-action" }); panel.createDiv({ cls: "snapvault-sync-setup-action-hint", text: msg("setup.ossActionHint") }); const pendingButton = panel.createEl("button", { cls: "snapvault-sync-primary", text: primaryButtonLabel() }); pendingButton.disabled = true; pendingButton.setAttribute("aria-disabled", "true");
      const config = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); createSectionHeading(config, msg("zone.config"), "snapvault-sync-zone-title"); this.setupForm(config); return;
    }
    if (!this.hostRefresh) renderLanguagePicker(intro, state.language ?? "auto", (value) => { state.language = value; this.c.saveState(state); setSyncLanguage(resolveSyncLanguage(value)); this.display(); });
    const authLoader = containerEl.createDiv({ cls: "snapvault-sync-page-loading" }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-label", text: msg("page.checkingAccess") }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-track" }).createDiv({ cls: "snapvault-sync-page-loading-bar" });
    const revoked = await this.c.isRevoked(); authLoader.remove(); window.dispatchEvent(new CustomEvent("snapvault-sync:authorization-checked")); if (!isCurrent()) return; if (revoked) { this.renderRevokedPage(containerEl, state); return; }
    const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); renderSyncHero(status, { target: msg(this.c.provider === "s3" ? "source.s3" : "source.oss"), targetDetail: msg("runtime.auto97", { p0: state.oss.bucket, p1: state.oss.prefix ? "/" + state.oss.prefix : "" }), deviceName: state.deviceName, lastSuccessAt: state.lastSuccessAt }); mountInlineSyncProgress(status); const pendingConflicts = await this.c.listConflicts(); if (pendingConflicts.length > 0) { const warning = status.createDiv({ cls: "snapvault-sync-conflict-alert" }); warning.createSpan({ cls: "snapvault-sync-conflict-alert-text", text: msg("conflict.pending", { count: pendingConflicts.length }) }); const handle = warning.createEl("button", { cls: "mod-warning", text: msg("result.resolveConflicts") }); handle.onclick = () => { new MobileConflictCenterModal(this.app, this.c, () => this.display()).open(); }; }
    const actionArea = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(actionArea, msg("zone.action"), "snapvault-sync-zone-title");
    renderOperationPanel(actionArea, { strategy: state.strategy, allowedStrategies: state.newDevice ? ["bidirectional", "remote-to-local"] : undefined, onStrategy: (next) => { state.strategy = next; this.c.saveState(state); }, onSync: () => { void this.triggerSync(state); } });
    const config = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); createSectionHeading(config, msg("zone.config"), "snapvault-sync-zone-title");
    new Setting(config).setName(msg("filterUi.open")).setDesc(msg("filterUi.openDesc")).addButton((b) => b.setButtonText(msg("filterUi.openButton")).onClick(() => { new SyncFilterModal({ app: this.app, initial: normalizeSyncFilterSettings(state.filter), includeConfig: state.syncConfigFolder === true, analyze: (settings, includeConfig) => this.c.analyzeFilter(settings, includeConfig), onSave: (settings, includeConfig) => { state.filter = settings; state.syncConfigFolder = includeConfig; this.c.saveState(state); this.display(); } }).open(); }));
    new Setting(config).setName(msg("runtime.auto118")).setDesc(msg("runtime.auto119")).addToggle((t) => t.setValue(state.confirmBeforeEverySync).onChange((v) => { state.confirmBeforeEverySync = v; this.c.saveState(state); }));
    new Setting(config).addButton((b) => b.setButtonText(msg("runtime.auto121")).setWarning().onClick(async () => { await this.c.disconnect(); this.display(); }));
    new Setting(config).setName(msg("mobile.recoveryOpen")).setDesc(msg("mobile.recoverySettingsDesc")).addButton((b) => b.setButtonText(msg("mobile.recoveryOpen")).onClick(() => { new MobileRecoveryModal(this.app, this.c).open(); }));
    new Setting(config).setName(msg("history.open")).setDesc(msg("history.desc")).addButton((b) => b.setButtonText(msg("history.open")).onClick(() => { new SyncHistoryModal(this.app, this.c.state?.history ?? []).open(); }));
    new Setting(config).setName(msg("conflict.open")).setDesc(msg("conflict.desc")).addButton((b) => b.setButtonText(msg("conflict.open")).onClick(() => { new MobileConflictCenterModal(this.app, this.c, () => this.display()).open(); }));
    new Setting(config).setName(msg("cache.title")).setDesc(msg("cache.desc")).addButton((b) => b.setButtonText(msg("cache.button")).onClick(() => { new CacheCleanupModal(this.app, () => this.c.clearCache()).open(); }));
    renderDeviceDisclosure(config, () => this.c.listDevices().catch((error) => { if (error instanceof Error && error.message === msg("device.revoked")) { this.display(); return []; } throw error; }), state.deviceId, () => { new HostPairingModal(this.app, this.c, () => this.display()).open(); }, async (deviceId) => { try { await this.c.removeDevice(deviceId); } catch (error) { if (error instanceof Error && error.message === msg("device.revoked")) { this.display(); return; } throw error; } });
  }
    private async triggerSync(state: MobileStoredState): Promise<void> { try { showLiveSyncMessage(msg("sync.checking")); const p = await this.c.preview(state.strategy); if (!state.confirmBeforeEverySync) { if (!p.plan.actions.length) { showLiveSyncMessage(msg("sync.upToDate")); showSyncNotice(msg("sync.upToDate"), 6000); } else await this.run(state.strategy, false); return; } showLiveSyncMessage(""); new MobilePreviewModal(this.app, this.c, state, p, () => this.run(state.strategy, true)).open(); } catch (e) { const text = e instanceof Error ? e.message : String(e); if (text === msg("device.revoked")) { showLiveSyncMessage(""); this.display(); return; } showLiveSyncMessage(text, "error"); showSyncNotice(text, 9000); } }
  private setupForm(root: HTMLElement): void {
    const provider = this.c.provider;
    root.createEl("p", { cls: "snapvault-sync-setup-hint", text: msg("cloud.setupHint") });
    let region = "";
    let bucket = "";
    let prefix = "";
    let endpoint = "";
    let ak = "";
    let secret = "";
    let sessionToken = "";
    let joinCode = "";
    let oneTime = "";
    let pathStyle = provider === "s3";
    let regionInput: TextComponent | undefined;
    let bucketInput: TextComponent | undefined;
    let prefixInput: TextComponent | undefined;
    let endpointInput: TextComponent | undefined;
    let pathStyleToggle: ToggleComponent | undefined;
    const createHeading = createSectionHeading(root, msg("cloud.connectionTitle"), "snapvault-sync-plain-heading");
    new Setting(root).setName("Region").setDesc(msg(provider === "s3" ? "s3.regionDesc" : "cloud.ossRegionDesc")).addText((t) => {
      regionInput = t;
      t.setPlaceholder(provider === "s3" ? "us-east-1" : "cn-hangzhou").setValue(region).onChange((v) => { region = v.trim(); });
    });
    new Setting(root).setName("Bucket").addText((t) => {
      bucketInput = t;
      t.setPlaceholder("my-bucket").setValue(bucket).onChange((v) => { bucket = v.trim(); });
    });
    new Setting(root).setName(msg("runtime.auto124")).addText((t) => {
      prefixInput = t;
      t.setPlaceholder("snapvault-sync").setValue(prefix).onChange((v) => { prefix = v.trim(); });
    });
    new Setting(root).setName(provider === "s3" ? "Endpoint" : msg("runtime.auto125")).setDesc(msg(provider === "s3" ? "s3.endpointDesc" : "runtime.auto126")).addText((t) => {
      endpointInput = t;
      t.setPlaceholder(provider === "s3" ? "https://s3.us-east-1.amazonaws.com" : "https://oss-cn-hangzhou.aliyuncs.com").setValue(endpoint).onChange((v) => { endpoint = v.trim(); });
    });
    new Setting(root).setName("Access Key ID").addText((t) => t.onChange((v) => { ak = v.trim(); }));
    new Setting(root).setName(provider === "s3" ? "Secret Access Key" : "AccessKey Secret").setDesc(msg("runtime.auto127")).addText((t) => {
      t.inputEl.type = "password";
      t.onChange((v) => { secret = v; });
    });
    new Setting(root).setName(msg("cloud.sessionToken")).setDesc(msg("cloud.sessionTokenDesc")).addText((t) => {
      t.inputEl.type = "password";
      t.onChange((v) => { sessionToken = v.trim(); });
    });
    if (provider === "s3") {
      new Setting(root).setName(msg("s3.pathStyle")).setDesc(msg("s3.pathStyleDesc")).addToggle((toggle) => { pathStyleToggle = toggle; toggle.setValue(pathStyle).onChange((value) => { pathStyle = value; }); });
    }
    const conn = (): MobileOssConnection => ({
      ...(provider === "s3" ? { provider: "s3" as const, pathStyle } : { provider: "oss" as const }),
      region,
      bucket,
      prefix,
      ...(endpoint ? { endpoint } : {}),
    });
    const cred = (): CloudCredential => ({ accessKeyId: ak, accessKeySecret: secret, ...(sessionToken ? { securityToken: sessionToken } : {}) });
    let shareText = "";
    const transfer = root.createDiv({ cls: "snapvault-sync-transfer-paste" });
    const transferId = `snapvault-sync-transfer-paste-${provider}`;
    const transferLabel = transfer.createEl("label", { cls: "snapvault-sync-transfer-paste-label", text: msg("transfer.pasteLabel") });
    const transferInput = transfer.createEl("textarea", { cls: "snapvault-sync-transfer-paste-input", attr: { id: transferId, rows: "4", autocapitalize: "off", autocomplete: "off", spellcheck: "false", placeholder: provider === "s3" ? "snapvault-sync://s3-pair?..." : "snapvault-sync://oss-pair?..." } });
    transferLabel.htmlFor = transferId;
    transferInput.addEventListener("input", () => { shareText = transferInput.value.trim(); });
    new Setting(transfer).addButton((b) => b.setButtonText(msg("transfer.apply")).onClick(() => {
      try {
        const parsed = parseCloudPairingLink(shareText);
        const linkProvider = cloudProvider(parsed);
        if (linkProvider !== provider) { showSyncNotice(msg("transfer.providerMismatch"), 7000); return; }
        region = parsed.region;
        bucket = parsed.bucket;
        prefix = parsed.prefix;
        endpoint = parsed.endpoint ?? "";
        pathStyle = linkProvider === "s3" ? parsed.pathStyle !== false : false;
        pathStyleToggle?.setValue(pathStyle);
        oneTime = parsed.code;
        regionInput?.setValue(region);
        bucketInput?.setValue(bucket);
        prefixInput?.setValue(prefix);
        endpointInput?.setValue(endpoint);
        const numeric = root.querySelector<HTMLInputElement>('input[placeholder="000000"]');
        if (numeric) numeric.value = oneTime;
        createHeading.addClass("is-hidden");
        createSetting.settingEl.addClass("is-hidden");
        showSyncNotice(msg("transfer.applied"), 5000);
      } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 7000); }
    }));
    const testResult = root.createDiv({ cls: "snapvault-sync-connection-result" });
    new Setting(root).addButton((b) => b.setButtonText(msg("connection.test")).onClick(async () => {
      if (!region || !bucket) { testResult.removeClass("is-success"); testResult.addClass("is-error"); testResult.setText(msg("connection.needBucket")); return; }
      b.setDisabled(true);
      b.setButtonText(msg("connection.testing"));
      testResult.removeClass("is-error", "is-success");
      testResult.setText(msg("connection.testing"));
      try {
        const probe = createCloudClient(conn(), cred(), new ObsidianOssTransport(provider));
        await probe.checkAccess();
        testResult.addClass("is-success");
        testResult.setText(msg("connection.success"));
      } catch (error) {
        testResult.addClass("is-error");
        testResult.setText(msg("connection.failed", { reason: error instanceof Error ? error.message : String(error) }));
      } finally {
        b.setDisabled(false);
        b.setButtonText(msg("connection.test"));
      }
    }));
    const createSetting = new Setting(root).addButton((b) => b.setButtonText(msg("runtime.auto128")).setCta().onClick(async () => {
      try { const c = await this.c.create(conn(), cred()); showSyncNotice(msg("mobile.created", { code: c }), 0); this.display(); new SyncCodeModal(this.app, c).open(); }
      catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); }
    }));
    // 只保留一个日常加入入口：一次性快捷码。恢复码收进紧急恢复折叠区，不与快捷加入并列。
    createSectionHeading(root, msg("pairing.quickJoin"), "snapvault-sync-quick-join-title snapvault-sync-plain-heading");
    new Setting(root).setName(msg("pairing.enterCode")).addText((t) => {
      t.inputEl.inputMode = "numeric";
      t.setPlaceholder("000000").onChange((v) => { oneTime = v.replace(/\s/g, "").slice(0, 6); if (oneTime.length === 6) { createHeading.addClass("is-hidden"); createSetting.settingEl.addClass("is-hidden"); } });
    });
    new Setting(root).addButton((b) => b.setButtonText(msg("pairing.joinOneTime")).setCta().onClick(() => {
      if (!/^\d{6}$/.test(oneTime)) { showSyncNotice(msg("pairing.invalidCode"), 7000); return; }
      if (!region || !bucket) { showSyncNotice(msg("mobile.fillOss"), 7000); return; }
      if (!ak.trim() || !secret) { showSyncNotice(msg("mobile.fillKeys"), 7000); return; }
      new OneTimeJoinModal(this.app, this.c, conn(), cred(), oneTime, () => this.display()).open();
    }));
    const emergency = root.createEl("details", { cls: "snapvault-sync-emergency-recovery" });
    emergency.createEl("summary", { text: msg("pairing.emergencySummary") });
    new Setting(emergency).setName(msg("pairing.recoveryLabel")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((v) => { joinCode = v; }));
    new Setting(emergency).addButton((b) => b.setButtonText(msg("pairing.recoveryAction")).onClick(async () => {
      try { await this.c.join(conn(), cred(), joinCode); showSyncNotice(msg("mobile.joined")); this.display(); }
      catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); }
    }));
  }
  /** 被移除设备保留 OSS 配置与旧基线，只显示重新授权操作，不要求重新填写凭据。 */
  private renderRevokedPage(root: HTMLElement, state: MobileStoredState): void {
    const status = root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status is-revoked" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); const box = status.createDiv({ cls: "snapvault-sync-revoked-card" }); box.createEl("strong", { text: msg("revoked.title") }); box.createEl("p", { text: msg("revoked.desc") }); box.createEl("div", { cls: "snapvault-sync-revoked-target", text: msg("revoked.target", { bucket: state.oss?.bucket ?? "", prefix: state.oss?.prefix || "—" }) });
    const action = root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(action, msg("zone.action"), "snapvault-sync-zone-title"); let oneTime = "";
    new Setting(action).setName(msg("revoked.codeLabel")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((value) => { oneTime = value.replace(/\s/g, "").slice(0, 6); }); });
    new Setting(action).addButton((b) => b.setButtonText(msg("revoked.rejoin")).setCta().onClick(() => {
      if (!/^\d{6}$/.test(oneTime)) { showSyncNotice(msg("pairing.invalidCode"), 7000); return; }
      new OneTimeJoinModal(this.app, this.c, state.oss!, null, oneTime, () => this.display(), true).open();
    }));
    const emergency = action.createEl("details", { cls: "snapvault-sync-emergency-recovery" }); emergency.createEl("summary", { text: msg("pairing.emergencySummary") }); let recovery = "";
    new Setting(emergency).setName(msg("pairing.recoveryLabel")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((value) => { recovery = value; }));
    new Setting(emergency).addButton((b) => b.setButtonText(msg("pairing.recoveryAction")).onClick(async () => { try { await this.c.rejoinWithRecoveryCode(recovery); showSyncNotice(msg("revoked.recovered")); this.display(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } }));
  }
  private async run(strategy: SyncStrategy, showResultModal = true): Promise<void> {
    const controller = new AbortController(); const notice = showSyncNotice(msg("sync.checking"), 0); const updateProgress = createSyncProgressView(notice.messageEl); startLiveSyncProgress(); const cancel = notice.messageEl.createEl("button", { text: msg("common.cancelSync") }); cancel.onclick = () => { cancel.disabled = true; cancel.setText(msg("common.cancelling")); controller.abort(); };
    let completed = false; try { const result = await this.c.sync(strategy, controller.signal, (value) => { updateProgress(value); updateLiveSyncProgress(value); }, () => controller.abort()); completed = true; for (const copy of result.conflictCopies) this.c.registerConflict(copy); const counts = { upload: result.uploaded, download: result.downloaded, "delete-local": result.deletedLocal, "delete-remote": result.deletedRemote, conflict: result.conflictCopies.length }; if (showResultModal) new SyncResultModal(this.app, counts, result.conflictCopies.length, () => new MobileRecoveryModal(this.app, this.c).open(), () => new MobileConflictCenterModal(this.app, this.c, () => this.display()).open()).open(); else showSyncNotice(msg("sync.completed", { uploaded: result.uploaded, downloaded: result.downloaded, deletedLocal: result.deletedLocal, deletedRemote: result.deletedRemote, conflicts: result.conflictCopies.length }), 8000); }
    catch (e) { const revoked = e instanceof Error && e.message === msg("device.revoked"); this.c.recordSyncFailure(strategy, e, controller.signal.aborted && !revoked); const text = revoked ? msg("device.revoked") : controller.signal.aborted ? msg("sync.cancelled") : e instanceof Error ? e.message : String(e); showSyncNotice(text, 9000); }
    finally { endLiveSyncProgress(completed); hideSyncProgressNotice(notice); this.display(); }
  }
  openRun(strategy: SyncStrategy): Promise<void> { return this.run(strategy); }
}

class MobilePreviewModal extends Modal {
  private acknowledged = true; private largeAcknowledged = true;
  constructor(app: App, private readonly c: MobileSyncController, private readonly state: MobileStoredState, private readonly preview: MobileOssPreview, private readonly onConfirm: () => Promise<void>) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-preview-modal"); this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto132"));
    const p = this.preview.plan; renderPreviewAnalysis(this.contentEl, p, LABEL(this.state.strategy));
    const danger = p.actions.filter((a) => a.kind === "delete-local" || a.kind === "delete-remote");
    if (danger.length) this.acknowledged = false;
    if (p.requiresLargeChangeConfirmation) this.largeAcknowledged = false;
    if (!p.actions.length) { this.contentEl.createEl("p", { text: msg("preview.latest") }); return; }
    if (danger.length) new Setting(this.contentEl).setName(msg("runtime.auto104", { p0: danger.length })).addToggle((t) => t.onChange((v) => { this.acknowledged = v; }));
    if (p.requiresLargeChangeConfirmation) new Setting(this.contentEl).setName(msg("runtime.auto105")).addToggle((t) => t.onChange((v) => { this.largeAcknowledged = v; }));
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("runtime.auto139")).onClick(() => this.close())).addButton((b) => b.setButtonText(msg("runtime.auto106", { p0: LABEL(this.state.strategy) })).setCta().onClick(async () => {
      if (!this.acknowledged || !this.largeAcknowledged) { showSyncNotice(msg("preview.confirmDelete")); return; }
      this.close(); await this.onConfirm();
    }));
    localizeSyncDom(this.contentEl);
  }
}

class MobileCloudHomeTab extends PluginSettingTab {
  private activeProvider: CloudProvider;
  constructor(app: App, private readonly plugin: Plugin, private readonly controllers: Record<CloudProvider, MobileSyncController>) {
    super(app, plugin);
    let stored: string | null = null;
    try { stored = window.localStorage.getItem("snapvault-sync:active-cloud-provider"); } catch { /* Storage may be unavailable in restricted environments. */ }
    this.activeProvider = stored === "s3" ? "s3" : stored === "oss" ? "oss" : !controllers.oss.state?.oss && controllers.s3.state?.oss ? "s3" : "oss";
  }
  getDisplayText(): string { return "SnapVault Sync"; }
  display(): void {
    decorateSyncSettingsNav(this.containerEl.ownerDocument);
    const { containerEl } = this; containerEl.empty(); containerEl.addClass("snapvault-sync-view");
    const language = this.controllers.oss.state?.language ?? this.controllers.s3.state?.language ?? "auto";
    setSyncLanguage(resolveSyncLanguage(language));
    const topControls = containerEl.createDiv({ cls: "snapvault-sync-top-controls" });
    const globalTools = topControls.createDiv({ cls: "snapvault-sync-global-tools" });
    if (this.controllers.oss.state || this.controllers.s3.state) {
      renderLanguagePicker(globalTools, language, (value) => {
        for (const controller of Object.values(this.controllers)) { const state = controller.state; if (state) { state.language = value; controller.saveState(state); } }
        setSyncLanguage(resolveSyncLanguage(value)); this.display();
      });
    }
    const sourceGroup = topControls.createDiv({ cls: "snapvault-sync-source-select-group" }); sourceGroup.createEl("label", { text: msg("source.title") });
    const sourceSelect = sourceGroup.createEl("select", { cls: "dropdown snapvault-sync-source-select" });
    for (const provider of ["oss", "s3"] as const) {
      const option = sourceSelect.createEl("option", { value: provider, text: `${msg(provider === "s3" ? "source.s3" : "source.oss")} · ${msg(this.controllers[provider].state?.oss ? "source.configured" : "source.notConfigured")}` });
      option.selected = provider === this.activeProvider;
    }
    sourceSelect.onchange = () => { this.activeProvider = sourceSelect.value === "s3" ? "s3" : "oss"; try { window.localStorage.setItem("snapvault-sync:active-cloud-provider", this.activeProvider); } catch { /* Optional UI preference. */ } this.display(); };
    const root = containerEl.createDiv();
    const provider = this.activeProvider;
    this.controllers[provider].settingsTab?.renderInto(root, () => this.activeProvider === provider);
    const sponsor = containerEl.createDiv({ cls: "snapvault-sync-sponsor-wrap" });
    renderSponsorCard(sponsor, this.plugin.manifest);
  }
}

class MobileRecoveryModal extends Modal {
  constructor(app: App, private readonly controller: MobileSyncController) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("mobile.recoveryTitle")); void this.render().catch((e) => this.contentEl.createEl("p", { cls: "sv-danger", text: e instanceof Error ? e.message : String(e) })); }
  private async render(): Promise<void> {
    this.contentEl.empty(); const items = await this.controller.listRecovery(); this.contentEl.createEl("p", { text: msg("mobile.recoveryIntro", { count: items.length }) });
    if (!items.length) { this.contentEl.createEl("p", { cls: "snapvault-sync-recovery-empty", text: msg("mobile.recoveryEmpty") }); return; }
    for (const item of items) {
      const reason = item.reason === "deleted" ? msg("recovery.reason.deleted") : item.reason === "overwritten" ? msg("recovery.reason.overwritten") : item.reason === "merged" ? msg("recovery.reason.merged") : msg("recovery.reason.conflict-discarded");
      const expires = new Date(Date.parse(item.deletedAt) + 7 * 24 * 60 * 60 * 1000).toLocaleString();
      const card = this.contentEl.createDiv({ cls: "snapvault-sync-recovery-card" }); card.createEl("strong", { text: item.originalPath }); card.createEl("div", { text: msg("mobile.recoveryMeta", { reason, size: item.size, expires }) });
      new Setting(card).addButton((b) => b.setButtonText(msg("mobile.restoreOriginal")).onClick(async () => { try { const path = await this.controller.restoreRecovery(item.id, false); showSyncNotice(msg("mobile.restoredOriginal", { path })); this.render(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } })).addButton((b) => b.setButtonText(msg("mobile.restoreCopy")).onClick(async () => { try { const path = await this.controller.restoreRecovery(item.id, true); showSyncNotice(msg("mobile.restoredCopy", { path })); this.render(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
    }
  }
}

export class HostPairingModal extends Modal {
  private timer?: number; private session?: HostPairingSession; private key?: Uint8Array; private client?: PairingStore; private pending?: PairingRequest; private completed = false; private busy = false;
  private timerEl?: HTMLElement; private statusEl?: HTMLElement;
  private readonly onResume = (): void => { if (document.visibilityState === "visible" && this.contentEl.isConnected) void this.tick(); };
  constructor(app: App, private readonly controller: { startPairing(): Promise<{ session: HostPairingSession; key: Uint8Array; client: PairingStore }>; state?: { oss?: MobileOssConnection } | null }, private readonly onComplete: () => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-pairing-modal");
    this.contentEl.addClass("snapvault-sync-view");
    this.titleEl.setText(msg("pairing.hostTitle"));
    window.addEventListener("focus", this.onResume);
    document.addEventListener("visibilitychange", this.onResume);
    void this.init().catch((error) => this.showStartError(error));
  }
  onClose(): void {
    this.stop();
    window.removeEventListener("focus", this.onResume);
    document.removeEventListener("visibilitychange", this.onResume);
    this.contentEl.empty();
    if (!this.completed && this.session && this.client) void cancelPairing(this.client, this.session.sid);
  }
  private async init(): Promise<void> {
    this.contentEl.empty(); this.contentEl.createEl("p", { text: msg("pairing.codeIntro") });
    const started = await this.controller.startPairing(); this.session = started.session; this.key = started.key; this.client = started.client;
    this.renderWaiting();
    this.timer = window.setInterval(() => { void this.tick(); }, 700); await this.tick();
  }
  private showStartError(error: unknown): void {
    this.stop(); this.contentEl.empty(); this.titleEl.setText(msg("pairing.hostTitle"));
    this.contentEl.createEl("p", { cls: "sv-danger", text: `${msg("pairing.failed")} ${error instanceof Error ? error.message : String(error)}` });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("common.close")).setCta().onClick(() => this.close()));
  }
  private setStatus(text: string, isError = false): void {
    const el = this.statusEl; if (!el || !el.isConnected) return;
    el.setText(text); if (isError) el.addClass("is-error"); else el.removeClass("is-error");
  }
  private renderWaiting(): void {
    const session = this.session; if (!session) return;
    this.contentEl.empty(); this.titleEl.setText(msg("pairing.hostTitle")); this.contentEl.createEl("p", { text: msg("pairing.codeIntro") });
    this.contentEl.createEl("div", { cls: "snapvault-sync-code-value", text: session.code });
    const sharedConnection = this.controller.state?.oss;
    if (sharedConnection) {
      this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-hint", text: msg("pairing.hostHint", { source: msg(cloudProvider(sharedConnection) === "s3" ? "source.s3" : "source.oss") }) });
      try {
        const link = buildCloudPairingLink(sharedConnection, session.code);
        new Setting(this.contentEl).setName(msg("transfer.copyLabel")).setDesc(msg("transfer.copyDesc")).addButton((b) => b.setButtonText(msg("transfer.copy")).onClick(async () => { try { await navigator.clipboard.writeText(link); showSyncNotice(msg("transfer.copied"), 5000); } catch { showSyncNotice(msg("transfer.copyFailed"), 7000); } }));
      } catch { /* The one-time code still works even if a share link cannot be built. */ }
    }
    this.timerEl = this.contentEl.createEl("p", { cls: "snapvault-sync-muted" }); this.statusEl = this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-status", text: msg("pairing.waiting") });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("pairing.cancel")).onClick(() => this.close()));
    if (this.timerEl.isConnected) this.timerEl.setText(msg("pairing.expires", { seconds: Math.max(0, Math.ceil((session.expiresAt - Date.now()) / 1000)) }));
  }
  private async tick(): Promise<void> {
    if (!this.session || !this.client || this.completed || this.busy) return;
    const remaining = Math.max(0, Math.ceil((this.session.expiresAt - Date.now()) / 1000)); if (this.timerEl?.isConnected) this.timerEl.setText(msg("pairing.expires", { seconds: remaining }));
    if (remaining <= 0) { this.setStatus(msg("pairing.expired"), true); this.stop(); return; }
    if (this.session.failed >= PAIRING_MAX_FAILURES) { this.setStatus(msg("pairing.locked"), true); this.stop(); return; }
    if (this.pending) return;
    this.busy = true;
    try { const requests = await pollPairingRequests(this.client, this.session, new Date()); if (requests[0]) { this.pending = requests[0]; this.showRequest(requests[0]); } }
    catch (error) { this.setStatus(error instanceof Error ? error.message : String(error), true); }
    finally { this.busy = false; }
  }
  private showRequest(request: PairingRequest): void {
    const platform = msg(request.platform === "desktop" ? "devices.platform.desktop" : "devices.platform.mobile");
    const requestText = msg("pairing.request", { name: request.deviceName, platform });
    this.contentEl.empty(); this.titleEl.setText(msg("pairing.requestTitle"));
    const card = this.contentEl.createDiv({ cls: "snapvault-sync-pairing-request is-active" }); const icon = card.createDiv({ cls: "snapvault-sync-pairing-request-icon" }); setIcon(icon, "shield-check"); icon.setAttribute("aria-hidden", "true");
    const copy = card.createDiv({ cls: "snapvault-sync-pairing-request-copy" }); copy.createEl("strong", { text: requestText }); copy.createEl("p", { text: msg("pairing.requestHint") });
    this.statusEl = this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-status" });
    const actions = this.contentEl.createDiv({ cls: "snapvault-sync-pairing-request-actions" });
    const reject = actions.createEl("button", { text: msg("pairing.reject") });
    const allow = actions.createEl("button", { cls: "mod-cta", text: msg("pairing.allow") });
    showSyncNotice(requestText, 8000);
    allow.onclick = async () => {
      if (!this.session || !this.client || !this.key || !this.pending) return;
      allow.disabled = true; reject.disabled = true; this.busy = true;
      try { await approvePairing(this.client, this.session, this.pending, this.key); this.completed = true; this.stop(); this.onComplete(); this.showApproved(); }
      catch (error) { this.setStatus(error instanceof Error ? error.message : String(error), true); if (allow.isConnected) allow.disabled = false; if (reject.isConnected) reject.disabled = false; }
      finally { this.busy = false; }
    };
    reject.onclick = async () => {
      if (!this.session || !this.client || !this.pending) return;
      reject.disabled = true; allow.disabled = true; this.busy = true;
      try { await rejectPairingRequest(this.client, this.session.sid, this.pending.rid); this.pending = undefined; this.busy = false; this.renderWaiting(); this.setStatus(msg("pairing.rejected")); }
      catch (error) { this.setStatus(error instanceof Error ? error.message : String(error), true); if (allow.isConnected) allow.disabled = false; if (reject.isConnected) reject.disabled = false; this.busy = false; }
    };
  }
  private showApproved(): void {
    this.contentEl.empty(); this.titleEl.setText(msg("pairing.hostTitle"));
    this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-approved", text: msg("pairing.approved") });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("common.close")).setCta().onClick(() => this.close()));
  }
  private stop(): void { if (this.timer !== undefined) { window.clearInterval(this.timer); this.timer = undefined; } }
}
class OneTimeJoinModal extends Modal {
  private abort = new AbortController();
  constructor(app: App, private readonly controller: MobileSyncController, private readonly connection: MobileOssConnection, private readonly credential: CloudCredential | null, private readonly code: string, private readonly onJoined: () => void, private readonly reauthorize = false) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-pairing-modal"); this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("pairing.joinTitle"));
    const status = this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-status is-waiting", text: msg("pairing.requesting") });
    this.contentEl.createEl("p", { cls: "snapvault-sync-pairing-hint", text: msg("pairing.joinHint") });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("pairing.cancel")).onClick(() => this.close()));
    const onSent = (): void => { if (status.isConnected && !this.abort.signal.aborted) status.setText(msg("pairing.waitingApproval")); };
    const pending = this.reauthorize ? this.controller.rejoinWithOneTimeCode(this.code, this.abort.signal, onSent) : this.controller.joinOneTime(this.connection, this.credential!, this.code, this.abort.signal, onSent);
    void pending.then(() => { showSyncNotice(msg("pairing.success"), 9000); this.onJoined(); this.close(); }).catch((error) => {
      if (this.abort.signal.aborted) return;
      const text = this.describeError(error); status.removeClass("is-waiting"); status.addClass("is-error"); status.setText(text); showSyncNotice(text, 9000);
    });
  }
  private describeError(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    if (text === "No active pairing session") return msg("pairing.noActiveSession");
    if (text === "Invalid six-digit pairing code") return msg("pairing.invalidCode");
    if (text === msg("pairing.timeout")) return text;
    return `${msg("pairing.failed")} ${text}`;
  }
  onClose(): void { this.abort.abort(); this.contentEl.empty(); }
}
