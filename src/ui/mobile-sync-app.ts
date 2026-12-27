import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TextComponent, TFile, setIcon, type App, type IconName } from "obsidian";
import { buildDeviceInfo } from "../core/device-identity";
import { executeMobileOssSync, type MobileOssSyncResult } from "../core/mobile-oss-executor";
import { previewMobileOssSync, type MobileOssPreview } from "../core/mobile-oss-plan";
import { OssEncryptedRepository, type OssRecoverySummary } from "../core/oss-encrypted-repo";
import { createVaultKey, fromBase64, generateSyncCode, normalizeSyncCode, unwrapVaultKey, vaultIdForCode } from "../core/sync-code";
import type { SyncBaseline, SyncStrategy } from "../core/sync-plan";
import { ObsidianMobileVaultBackend } from "../platform/obsidian-mobile-backend";
import { collectMobileSyncCandidates, writeMobileVaultFile } from "../platform/mobile-vault";
import { MOBILE_STATE_KEY_PREFIX, MobileStateStore, type MobileOssConnection, type MobileStoredState } from "../platform/mobile-state";
import { ObsidianOssTransport } from "../platform/obsidian-oss-transport";
import { OssRestClient } from "../targets/oss-rest-client";
import type { OssCredential } from "../../../snapvault-backup/src/core/types";
import { localizeSyncDom, msg, resolveSyncLanguage, setSyncLanguage } from "../i18n";
import type { SyncProgress } from "../core/sync-progress";
import { formatBytes, formatSyncProgress } from "./sync-progress-format";
import { SyncCodeModal } from "./sync-code-qr";
import { createSectionHeading } from "./section-heading";
import { SyncFilterModal } from "./sync-filter-modal";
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
import { buildOssPairingLink, parseOssPairingLink } from "../core/pairing-link";
import { renderPreviewAnalysis } from "./sync-preview-view";
import { endLiveSyncProgress, mountInlineSyncProgress, showLiveSyncMessage, startLiveSyncProgress, updateLiveSyncProgress } from "./sync-live-progress";
import { formatTimestamp, primaryButtonLabel, renderSyncHero } from "./sync-hero";
import { renderLanguagePicker } from "./language-picker";
import { detectThisDeviceName, isGenericDeviceName } from "../platform/device-name";
import { renderDeviceDisclosure } from "./device-disclosure";
import { approvePairing, cancelPairing, consumePairing, createPairingOffer, pollPairingRequests, receivePairingKey, rejectPairingRequest, requestPairing, PAIRING_MAX_FAILURES, type HostPairingSession, type PairingRequest, type PairingStore } from "../core/pairing";
import { toBase64 } from "../core/sync-code";

// OSS 控制器与桌面本地/NAS 插件必须使用不同密钥槽，否则两套同步库会覆盖同一个恢复码。
const CODE = "snapvault-sync-oss-code";
const LEGACY_CODE = "snapvault-sync-code";
const CREDENTIALS = "snapvault-sync-oss-credentials";
const DATA_KEY = "snapvault-sync-data-key";
const PAIRED_VAULT = "snapvault-sync-paired-vault";
const INSTALLATION_ID = "snapvault-sync-installation-id";
const LABEL = (strategy: SyncStrategy): string => strategy === "bidirectional" ? msg("strategy.bidirectional") : strategy === "local-to-remote" ? msg("strategy.localToRemote") : msg("strategy.remoteToLocal");
import { collectConflictCandidates, isMergeableTextConflict, originalPathFromConflict } from "../core/conflict-paths";

/** 移动端纯 Web 控制器：所有重型桌面模块保持未加载，不接触 Node fs/path。 */
export class MobileSyncController {
  constructor(readonly plugin: Plugin) {}
  /** 桌面统一设置页用来刷新嵌入式 OSS 页面；移动端独立标签页时不使用。 */
  settingsTab?: MobileSyncTab;
  get app(): App { return this.plugin.app; }
  /** 同一套 OSS 控制器在桌面与移动运行；仅调度并发与设备登记平台不同。 */
  get platform(): "desktop" | "mobile" { return Platform.isDesktopApp ? "desktop" : "mobile"; }
  /** 独立于同步码／配对会话的安装实例 ID；清除状态或重新加入也不能生成第二个身份。 */
  get installationId(): string { let id = this.app.secretStorage.getSecret(INSTALLATION_ID); if (!id || !/^device-[0-9a-f]{32}$/.test(id)) { id = buildDeviceInfo({ name: "device", platform: this.platform, appVersion: this.plugin.manifest.version }).deviceId; this.app.secretStorage.setSecret(INSTALLATION_ID, id); } return id; }
  get vaultName(): string { return this.app.vault.getName(); }
  get backend(): ObsidianMobileVaultBackend { return new ObsidianMobileVaultBackend(this.app.vault); }
  get code(): string | null { const own = this.app.secretStorage.getSecret(CODE); if (own) return own; const legacy = this.app.secretStorage.getSecret(LEGACY_CODE); if (!legacy) return null; const localConfigured = Platform.isDesktopApp && !!(this.plugin as unknown as { data?: { targetRoot?: string } }).data?.targetRoot; if (localConfigured) return null; this.app.secretStorage.setSecret(CODE, legacy); return legacy; }
  /** 一次性配对加入的设备没有长期同步码，只保存随机 vaultId 与本机安全存储中的数据密钥。 */
  get vaultId(): string | null { if (this.code) return vaultIdForCode(this.code); return /^[0-9a-f]{32}$/.test(this.app.secretStorage.getSecret(PAIRED_VAULT) || "") ? this.app.secretStorage.getSecret(PAIRED_VAULT)! : null; }
  get state(): MobileStoredState | null {
    const vaultId = this.vaultId; if (!vaultId) return null;
    const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2");
    const defaults: MobileStoredState = { version: 1, deviceId: this.installationId, deviceName: name, baseline: { entries: {} }, confirmBeforeEverySync: true, syncConfigFolder: false, filter: defaultSyncFilterSettings(), strategy: "bidirectional" };
    return new MobileStateStore(window.localStorage, vaultId).load(defaults);
  }
  get store(): MobileStateStore | null { return this.vaultId ? new MobileStateStore(window.localStorage, this.vaultId) : null; }
  saveState(state: MobileStoredState): void { this.store?.save(state); }
  private credentials(): OssCredential | null { try { const v = JSON.parse(this.app.secretStorage.getSecret(CREDENTIALS) || "null") as OssCredential | null; return v?.accessKeyId && v.accessKeySecret ? v : null; } catch { return null; } }
  private repository(vaultId: string, state: MobileStoredState, cred: OssCredential): OssEncryptedRepository {
    if (!state.oss) throw new Error(msg("mobile.ossMissing"));
    const c = state.oss; return new OssEncryptedRepository(new OssRestClient({ region: c.region, bucket: c.bucket, prefix: c.prefix, ...(c.endpoint ? { endpoint: c.endpoint } : {}), accessKeyId: cred.accessKeyId, accessKeySecret: cred.accessKeySecret, ...(cred.securityToken ? { securityToken: cred.securityToken } : {}) }, new ObsidianOssTransport()), vaultId);
  }
  /** 由设置页传入非秘密连接与秘密凭据；本机只把凭据写 Obsidian SecretStorage。 */
  async create(connection: MobileOssConnection, cred: OssCredential): Promise<string> {
    this.setConnection(connection, cred); const code = generateSyncCode(); const state = { ...this.defaultState(), oss: connection, deviceName: await detectThisDeviceName(this.platform, this.vaultName) }; const repo = this.repository(vaultIdForCode(code), state, cred);
    const { dataKey, wrapped } = await createVaultKey(code); await repo.initializeWrappedKey(wrapped);
    await repo.putDevice(dataKey, buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }));
    this.app.secretStorage.setSecret(CODE, code); this.app.secretStorage.setSecret(PAIRED_VAULT, ""); this.app.secretStorage.setSecret(DATA_KEY, ""); this.saveState(state); return code;
  }
  async join(connection: MobileOssConnection, cred: OssCredential, input: string): Promise<void> {
    const code = normalizeSyncCode(input); this.setConnection(connection, cred); const state = this.rejoinState(vaultIdForCode(code), connection, await detectThisDeviceName(this.platform, this.vaultName));
    const repo = this.repository(vaultIdForCode(code), state, cred); const dataKey = await unwrapVaultKey(code, await repo.readWrappedKey());
    await repo.putDevice(dataKey, buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }));
    this.app.secretStorage.setSecret(CODE, code); this.app.secretStorage.setSecret(PAIRED_VAULT, ""); this.app.secretStorage.setSecret(DATA_KEY, ""); this.saveState(state);
  }
  private defaultState(): MobileStoredState { const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2"); return { version: 1, deviceId: this.installationId, deviceName: this.vaultName.slice(0, 60) || name, baseline: { entries: {} }, confirmBeforeEverySync: true, strategy: "bidirectional" }; }
  /** 重新授权时复用同一安装实例的旧基线，避免把离线旧文件当成新增而复活云端已删除文件。 */
  private rejoinState(vaultId: string, connection: MobileOssConnection, deviceName: string): MobileStoredState {
    const defaults: MobileStoredState = { ...this.defaultState(), oss: connection, deviceName, newDevice: true };
    try { if (!window.localStorage.getItem(MOBILE_STATE_KEY_PREFIX + vaultId)) return defaults; const previous = new MobileStateStore(window.localStorage, vaultId).load(defaults); if (previous.deviceId !== this.installationId) return defaults; const restricted = Object.keys(previous.baseline.entries).length === 0; return { ...previous, oss: connection, deviceName, newDevice: restricted, strategy: restricted && previous.strategy === "local-to-remote" ? "bidirectional" : previous.strategy }; } catch { return defaults; }
  }
  private setConnection(connection: MobileOssConnection, cred: OssCredential): void { if (!connection.region.trim() || !connection.bucket.trim()) throw new Error(msg("mobile.fillOss")); if (!cred.accessKeyId.trim() || !cred.accessKeySecret) throw new Error(msg("mobile.fillKeys")); this.app.secretStorage.setSecret(CREDENTIALS, JSON.stringify(cred)); }
  private async unlocked(): Promise<{ code: string; state: MobileStoredState; repo: OssEncryptedRepository; key: Uint8Array; cred: OssCredential }> {
    const code = this.code; const vaultId = this.vaultId; const state = this.state; const cred = this.credentials(); if (!vaultId || !state?.oss || !cred) throw new Error(msg("mobile.notConnected"));
    const repo = this.repository(vaultId, state, cred);
    const key = code ? await unwrapVaultKey(code, await repo.readWrappedKey()) : fromBase64(this.app.secretStorage.getSecret(DATA_KEY) || "");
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
  async disconnect(): Promise<void> { this.app.secretStorage.setSecret(CODE, ""); this.app.secretStorage.setSecret(DATA_KEY, ""); this.app.secretStorage.setSecret(PAIRED_VAULT, ""); this.app.secretStorage.setSecret(CREDENTIALS, ""); if (this.state) this.store?.clear(); }
  async listDevices(): Promise<Array<{ deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string }>> { const { key, repo } = await this.unlocked(); return (await repo.listDevices(key)).filter((device) => device.pendingActivation !== true && !device.revokedAt); }
  async removeDevice(deviceId: string): Promise<void> { const state = this.state; if (!state || deviceId === state.deviceId) throw new Error(msg("devices.removeFailed")); const { key, repo } = await this.unlocked(); await repo.removeDevice(key, deviceId); }
  /** 仅探测授权是否已被移除；网络/解密等其他错误不误判为下线。 */
  async isRevoked(): Promise<boolean> { try { await this.unlocked(); return false; } catch (error) { return error instanceof Error && error.message === msg("device.revoked"); } }
  /** 被移除设备保留原 OSS 连接与基线，只需重新获得授权，无需重新填写配置。 */
  async rejoinWithOneTimeCode(input: string, signal?: AbortSignal): Promise<void> { const state = this.state; const cred = this.credentials(); if (!state?.oss || !cred) throw new Error(msg("mobile.notConnected")); await this.joinOneTime(state.oss, cred, input, signal); }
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
      try { const vaultId = this.vaultId; const cred = this.credentials(); if (!vaultId || !cred || !state.oss) return; const repo = this.repository(vaultId, state, cred); const key = this.code ? await unwrapVaultKey(this.code, await repo.readWrappedKey()) : fromBase64(this.app.secretStorage.getSecret(DATA_KEY) || ""); const devices = await repo.listDevices(key); const old = devices.find((item) => item.deviceId === oldId); if (old && old.platform === this.platform) await repo.removeDevice(key, oldId); await repo.putDevice(key, buildDeviceInfo({ deviceId: stableId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version })); } catch { /* 授权已失效时由 unlocked 的拒绝检查处理 */ }
    }
    const detected = await detectThisDeviceName(this.platform, this.vaultName);
    if (!detected || detected === state.deviceName) return;
    state.deviceName = detected; this.saveState(state);
    try { const { key, repo } = await this.unlocked(); const existing = (await repo.listDevices(key)).find((item) => item.deviceId === state.deviceId); await repo.putDevice(key, { ...(existing ?? buildDeviceInfo({ deviceId: state.deviceId, name: detected, platform: this.platform, appVersion: this.plugin.manifest.version })), name: detected, lastSeenAt: new Date().toISOString() }); } catch { /* 下次成功同步会再次登记名称 */ }
  }
  /** 已有设备进入一次性配对：返回临时会话与当前库密钥，仅保存在内存和闭包中。 */
  async startPairing(): Promise<{ session: HostPairingSession; key: Uint8Array; client: OssRestClient }> { const { key, repo } = await this.unlocked(); return { session: await createPairingOffer(repo.client, repo.vaultId, new Date()), key, client: repo.client }; }
  /**
   * 新设备：输入 6 位一次性码，等待已有设备人工批准，拿到随机数据密钥后仅保存于本机 SecretStorage。
   * 不会得到或保存已有设备的长期恢复码。
   */
  async joinOneTime(connection: MobileOssConnection, cred: OssCredential, input: string, signal?: AbortSignal): Promise<void> {
    const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2");
    const raw = new OssRestClient({ region: connection.region, bucket: connection.bucket, prefix: connection.prefix, ...(connection.endpoint ? { endpoint: connection.endpoint } : {}), accessKeyId: cred.accessKeyId, accessKeySecret: cred.accessKeySecret, ...(cred.securityToken ? { securityToken: cred.securityToken } : {}) }, new ObsidianOssTransport());
    if (signal) raw.setAbortSignal(signal);
    const pending = await requestPairing(raw, input, await detectThisDeviceName(this.platform, this.vaultName), this.platform, new Date());
    const deadline = Date.now() + 2 * 60 * 1000; let joined: { key: Uint8Array; vaultId: string; sid: string } | null = null;
    while (!joined) {
      signal?.throwIfAborted(); if (Date.now() > deadline) throw new Error(msg("pairing.timeout"));
      for (const request of pending.requests) { const offer = pending.offers.find((item) => item.sid === request.sid); if (!offer) continue; try { const key = await receivePairingKey(raw, pending.secretKey, offer, request.rid); joined = { key, vaultId: offer.vaultId, sid: offer.sid }; break; } catch { /* 尚未批准或仍在加密写入，下次轮询重试 */ } }
      if (!joined) await new Promise((resolve) => window.setTimeout(resolve, 700));
    }
    raw.setAbortSignal(undefined);
    this.setConnection(connection, cred); const state = this.rejoinState(joined.vaultId, connection, await detectThisDeviceName(this.platform, this.vaultName)); const repo = new OssEncryptedRepository(raw, joined.vaultId);
    this.app.secretStorage.setSecret(CODE, ""); this.app.secretStorage.setSecret(DATA_KEY, toBase64(joined.key)); this.app.secretStorage.setSecret(PAIRED_VAULT, joined.vaultId); this.saveState(state);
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

export function mountMobileSync(plugin: Plugin, options: { ribbon?: boolean; ribbonName?: string; registerTab?: boolean } = {}): MobileSyncController {
  const controller = new MobileSyncController(plugin);
  const tab = new MobileSyncTab(plugin.app, plugin, controller); controller.settingsTab = tab;
  if (options.registerTab !== false) plugin.addSettingTab(tab);
  if (options.ribbon !== false) plugin.addRibbonIcon("snapvault-sync", options.ribbonName ?? "SnapVault Sync", () => { (plugin.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting.open(); (plugin.app as any).setting.openTabById(plugin.manifest.id); });
  plugin.addCommand({ id: "open-mobile-sync", name: msg("runtime.auto114"), callback: () => { (plugin.app as any).setting.open(); (plugin.app as any).setting.openTabById(plugin.manifest.id); } });
  return controller;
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
    const brandRow = intro.createDiv({ cls: "snapvault-sync-brand-row" }); brandRow.createDiv({ cls: "snapvault-sync-brand-mark", text: "↻" }); const brandCopy = brandRow.createDiv({ cls: "snapvault-sync-brand-copy" }); const titleLine = brandCopy.createDiv({ cls: "snapvault-sync-title-line" }); createSectionHeading(titleLine, "SnapVault Sync", "snapvault-sync-brand-heading"); titleLine.createDiv({ cls: "snapvault-sync-version", text: msg("hero.version", { version: this.plugin.manifest.version }) }); titleLine.createDiv({ cls: "snapvault-sync-source-badge", text: msg("source.oss") }); brandCopy.createEl("p", { cls: "snapvault-sync-product-intro", text: msg("hero.productIntro") });
    if (!this.c.vaultId || !state?.oss) {
      const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); const pending = status.createDiv({ cls: "snapvault-sync-setup-status" }); pending.createEl("strong", { text: msg("setup.ossStatusTitle") }); pending.createEl("p", { text: msg("setup.ossStatusDesc") });
      const actionArea = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(actionArea, msg("zone.action"), "snapvault-sync-zone-title"); const panel = actionArea.createDiv({ cls: "snapvault-sync-operation-panel snapvault-sync-setup-action" }); panel.createDiv({ cls: "snapvault-sync-setup-action-hint", text: msg("setup.ossActionHint") }); const pendingButton = panel.createEl("button", { cls: "snapvault-sync-primary", text: primaryButtonLabel() }); pendingButton.disabled = true; pendingButton.setAttribute("aria-disabled", "true");
      const config = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); createSectionHeading(config, msg("zone.config"), "snapvault-sync-zone-title"); this.setupForm(config); return;
    }
    if (!this.hostRefresh) renderLanguagePicker(intro, state.language ?? "auto", (value) => { state.language = value; this.c.saveState(state); setSyncLanguage(resolveSyncLanguage(value)); this.display(); });
    const authLoader = containerEl.createDiv({ cls: "snapvault-sync-page-loading" }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-label", text: msg("page.checkingAccess") }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-track" }).createDiv({ cls: "snapvault-sync-page-loading-bar" });
    const revoked = await this.c.isRevoked(); authLoader.remove(); window.dispatchEvent(new CustomEvent("snapvault-sync:authorization-checked")); if (!isCurrent()) return; if (revoked) { this.renderRevokedPage(containerEl, state); return; }
    const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); renderSyncHero(status, { target: msg("hero.oss"), targetDetail: msg("runtime.auto97", { p0: state.oss.bucket, p1: state.oss.prefix ? "/" + state.oss.prefix : "" }), deviceName: state.deviceName, lastSuccessAt: state.lastSuccessAt }); mountInlineSyncProgress(status); const pendingConflicts = await this.c.listConflicts(); if (pendingConflicts.length > 0) { const warning = status.createDiv({ cls: "snapvault-sync-conflict-alert" }); warning.createSpan({ cls: "snapvault-sync-conflict-alert-text", text: msg("conflict.pending", { count: pendingConflicts.length }) }); const handle = warning.createEl("button", { cls: "mod-warning", text: msg("result.resolveConflicts") }); handle.onclick = () => { new MobileConflictCenterModal(this.app, this.c, () => this.display()).open(); }; }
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
    root.createEl("p", { text: msg("runtime.auto122") });
    let region = "", bucket = "", prefix = "", endpoint = "", ak = "", secret = "", joinCode = "", oneTime = ""; let regionInput: TextComponent | undefined, bucketInput: TextComponent | undefined, prefixInput: TextComponent | undefined, endpointInput: TextComponent | undefined;
    const createHeading = createSectionHeading(root, msg("runtime.auto123"), "snapvault-sync-plain-heading");
    new Setting(root).setName("Region").addText((t) => { regionInput = t; t.setPlaceholder("cn-hangzhou").onChange((v) => { region = v.trim(); }); });
    new Setting(root).setName("Bucket").addText((t) => { bucketInput = t; t.setPlaceholder("my-bucket").onChange((v) => { bucket = v.trim(); }); });
    new Setting(root).setName(msg("runtime.auto124")).addText((t) => { prefixInput = t; t.setPlaceholder("snapvault-sync").onChange((v) => { prefix = v.trim(); }); });
    new Setting(root).setName(msg("runtime.auto125")).setDesc(msg("runtime.auto126")).addText((t) => { endpointInput = t; t.setPlaceholder("https://oss-cn-hangzhou.aliyuncs.com").onChange((v) => { endpoint = v.trim(); }); });
    new Setting(root).setName("AccessKey ID").addText((t) => t.onChange((v) => { ak = v.trim(); }));
    new Setting(root).setName("AccessKey Secret").setDesc(msg("runtime.auto127")).addText((t) => { t.inputEl.type = "password"; t.onChange((v) => { secret = v; }); });
    const conn = (): MobileOssConnection => ({ region, bucket, prefix, ...(endpoint ? { endpoint } : {}) }); const cred = (): OssCredential => ({ accessKeyId: ak, accessKeySecret: secret });
    let shareText = ""; new Setting(root).setName(msg("transfer.pasteLabel")).addText((t) => t.setPlaceholder("snapvault-sync://oss-pair?...").onChange((value) => { shareText = value.trim(); })).addButton((b) => b.setButtonText(msg("transfer.apply")).onClick(() => { try { const parsed = parseOssPairingLink(shareText); createHeading.addClass("is-hidden"); createSetting.settingEl.addClass("is-hidden"); region = parsed.region; bucket = parsed.bucket; prefix = parsed.prefix; endpoint = parsed.endpoint; oneTime = parsed.code; regionInput?.setValue(region); bucketInput?.setValue(bucket); prefixInput?.setValue(prefix); endpointInput?.setValue(endpoint); const numeric = root.querySelector<HTMLInputElement>('input[placeholder="000000"]'); if (numeric) numeric.value = oneTime; showSyncNotice(msg("transfer.applied"), 5000); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 7000); } }));
    const testResult = root.createDiv({ cls: "snapvault-sync-connection-result" });
    new Setting(root).addButton((b) => b.setButtonText(msg("connection.test")).onClick(async () => { if (!region || !bucket) { testResult.removeClass("is-success"); testResult.addClass("is-error"); testResult.setText(msg("connection.needBucket")); return; } b.setDisabled(true); b.setButtonText(msg("connection.testing")); testResult.removeClass("is-error", "is-success"); testResult.setText(msg("connection.testing")); try { const probe = new OssRestClient({ region, bucket, prefix, ...(endpoint ? { endpoint } : {}), accessKeyId: ak, accessKeySecret: secret }, new ObsidianOssTransport()); await probe.checkAccess(); testResult.addClass("is-success"); testResult.setText(msg("connection.success")); } catch (error) { testResult.addClass("is-error"); testResult.setText(msg("connection.failed", { reason: error instanceof Error ? error.message : String(error) })); } finally { b.setDisabled(false); b.setButtonText(msg("connection.test")); } }));
    const createSetting = new Setting(root).addButton((b) => b.setButtonText(msg("runtime.auto128")).setCta().onClick(async () => { try { const c = await this.c.create(conn(), cred()); showSyncNotice(msg("mobile.created", { code: c }), 0); this.display(); new SyncCodeModal(this.app, c).open(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
    // 只保留一个日常加入入口：一次性快捷码。恢复码收进紧急恢复折叠区，不与快捷加入并列。
    createSectionHeading(root, msg("pairing.quickJoin"), "snapvault-sync-quick-join-title snapvault-sync-plain-heading");
    new Setting(root).setName(msg("pairing.enterCode")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((v) => { oneTime = v.replace(/\s/g, "").slice(0, 6); if (oneTime.length === 6) { createHeading.addClass("is-hidden"); createSetting.settingEl.addClass("is-hidden"); } }); });
    new Setting(root).addButton((b) => b.setButtonText(msg("pairing.joinOneTime")).setCta().onClick(() => { new OneTimeJoinModal(this.app, this.c, conn(), cred(), oneTime, () => this.display()).open(); }));
    const emergency = root.createEl("details", { cls: "snapvault-sync-emergency-recovery" }); emergency.createEl("summary", { text: msg("pairing.emergencySummary") });
    new Setting(emergency).setName(msg("pairing.recoveryLabel")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((v) => { joinCode = v; }));
    new Setting(emergency).addButton((b) => b.setButtonText(msg("pairing.recoveryAction")).onClick(async () => { try { await this.c.join(conn(), cred(), joinCode); showSyncNotice(msg("mobile.joined")); this.display(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
  }
  /** 被移除设备保留 OSS 配置与旧基线，只显示重新授权操作，不要求重新填写凭据。 */
  private renderRevokedPage(root: HTMLElement, state: MobileStoredState): void {
    const status = root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status is-revoked" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title"); const box = status.createDiv({ cls: "snapvault-sync-revoked-card" }); box.createEl("strong", { text: msg("revoked.title") }); box.createEl("p", { text: msg("revoked.desc") }); box.createEl("div", { cls: "snapvault-sync-revoked-target", text: msg("revoked.target", { bucket: state.oss?.bucket ?? "", prefix: state.oss?.prefix || "—" }) });
    const action = root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(action, msg("zone.action"), "snapvault-sync-zone-title"); let oneTime = "";
    new Setting(action).setName(msg("revoked.codeLabel")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((value) => { oneTime = value.replace(/\s/g, "").slice(0, 6); }); });
    new Setting(action).addButton((b) => b.setButtonText(msg("revoked.rejoin")).setCta().onClick(() => { new OneTimeJoinModal(this.app, this.c, state.oss!, null, oneTime, () => this.display(), true).open(); }));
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
    this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto132"));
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
  private statusEl!: HTMLElement; private timerEl!: HTMLElement; private requestEl!: HTMLElement;
  constructor(app: App, private readonly controller: { startPairing(): Promise<{ session: HostPairingSession; key: Uint8Array; client: PairingStore }>; state?: { oss?: MobileOssConnection } | null }, private readonly onComplete: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("pairing.hostTitle")); void this.init().catch((error) => { this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) }); }); }
  private async init(): Promise<void> {
    this.contentEl.empty(); this.contentEl.createEl("p", { text: msg("pairing.codeIntro") });
    const started = await this.controller.startPairing(); this.session = started.session; this.key = started.key; this.client = started.client;
    this.contentEl.createEl("div", { cls: "snapvault-sync-code-value", text: started.session.code });
    const sharedConnection = this.controller.state?.oss; if (sharedConnection) { const link = buildOssPairingLink(sharedConnection, started.session.code); new Setting(this.contentEl).setName(msg("transfer.copyLabel")).setDesc(msg("transfer.copyDesc")).addButton((b) => b.setButtonText(msg("transfer.copy")).onClick(async () => { try { await navigator.clipboard.writeText(link); showSyncNotice(msg("transfer.copied"), 5000); } catch { showSyncNotice(msg("transfer.copyFailed"), 7000); } })); }
    this.timerEl = this.contentEl.createEl("p", { cls: "snapvault-sync-muted" }); this.statusEl = this.contentEl.createEl("p", { text: msg("pairing.waiting") }); this.requestEl = this.contentEl.createDiv();
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("pairing.cancel")).onClick(() => this.close()));
    this.timer = window.setInterval(() => { void this.tick(); }, 700); await this.tick();
  }
  private async tick(): Promise<void> {
    if (!this.session || !this.client || this.completed || this.busy) return; const remaining = Math.max(0, Math.ceil((this.session.expiresAt - Date.now()) / 1000)); this.timerEl.setText(msg("pairing.expires", { seconds: remaining }));
    if (remaining <= 0) { this.statusEl.setText(msg("pairing.expired")); this.stop(); return; }
    if (this.session.failed >= PAIRING_MAX_FAILURES) { this.statusEl.setText(msg("pairing.locked")); this.stop(); return; }
    if (this.pending) return;
    this.busy = true;
    try { const requests = await pollPairingRequests(this.client, this.session, new Date()); if (requests[0]) { this.pending = requests[0]; this.showRequest(requests[0]); } }
    catch (error) { this.statusEl.setText(error instanceof Error ? error.message : String(error)); }
    finally { this.busy = false; }
  }
  private showRequest(request: PairingRequest): void {
    this.requestEl.empty(); this.statusEl.setText(msg("pairing.request", { name: request.deviceName, platform: msg(request.platform === "desktop" ? "devices.platform.desktop" : "devices.platform.mobile") }));
    new Setting(this.requestEl).addButton((b) => b.setButtonText(msg("pairing.allow")).setCta().onClick(async () => { try { if (!this.session || !this.client || !this.key || !this.pending) return; this.busy = true; await approvePairing(this.client, this.session, this.pending, this.key); this.completed = true; this.stop(); this.requestEl.empty(); this.statusEl.setText(msg("pairing.approved")); this.timerEl.empty(); this.onComplete(); } catch (error) { this.statusEl.setText(error instanceof Error ? error.message : String(error)); } finally { this.busy = false; } }))
      .addButton((b) => b.setButtonText(msg("pairing.reject")).onClick(async () => { try { if (!this.session || !this.client || !this.pending) return; await rejectPairingRequest(this.client, this.session.sid, this.pending.rid); this.pending = undefined; this.requestEl.empty(); this.statusEl.setText(msg("pairing.rejected")); } catch (error) { this.statusEl.setText(error instanceof Error ? error.message : String(error)); } }));
  }
  private stop(): void { if (this.timer !== undefined) { window.clearInterval(this.timer); this.timer = undefined; } }
  onClose(): void { this.stop(); this.contentEl.empty(); if (!this.completed && this.session && this.client) void cancelPairing(this.client, this.session.sid); }
}

class OneTimeJoinModal extends Modal {
  private abort = new AbortController();
  constructor(app: App, private readonly controller: MobileSyncController, private readonly connection: MobileOssConnection, private readonly credential: OssCredential | null, private readonly code: string, private readonly onJoined: () => void, private readonly reauthorize = false) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("pairing.joinTitle")); this.contentEl.createEl("p", { text: msg("pairing.waitingApproval") }); new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("pairing.cancel")).onClick(() => this.close())); const pending = this.reauthorize ? this.controller.rejoinWithOneTimeCode(this.code, this.abort.signal) : this.controller.joinOneTime(this.connection, this.credential!, this.code, this.abort.signal); void pending.then(() => { showSyncNotice(msg("pairing.success"), 9000); this.onJoined(); this.close(); }).catch((error) => { if (!this.abort.signal.aborted) showSyncNotice(error instanceof Error ? error.message : String(error), 9000); }); }
  onClose(): void { this.abort.abort(); this.contentEl.empty(); }
}

class MobileConflictCenterModal extends Modal {
  constructor(app: App, private readonly controller: MobileSyncController, private readonly onChanged?: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "sv-conflict-center"); this.titleEl.setText(msg("conflict.title")); void this.render(); }
  private async render(): Promise<void> {
    this.contentEl.empty(); this.titleEl.setText(msg("conflict.title"));
    const conflicts = await this.controller.listConflicts();
    const overview = this.contentEl.createDiv({ cls: "sv-conflict-overview" });
    const overviewIcon = overview.createDiv({ cls: `sv-conflict-overview-icon${conflicts.length ? " has-pending" : " is-clean"}` }); setIcon(overviewIcon, conflicts.length ? "git-merge" : "shield-check"); overviewIcon.setAttribute("aria-hidden", "true");
    const overviewCopy = overview.createDiv({ cls: "sv-conflict-overview-copy" }); overviewCopy.createEl("strong", { text: conflicts.length ? msg("conflict.overviewTitle", { count: conflicts.length }) : msg("conflict.emptyTitle") }); overviewCopy.createEl("p", { text: conflicts.length ? msg("conflict.desc") : msg("conflict.empty") });
    if (conflicts.length) { const chips = this.contentEl.createDiv({ cls: "sv-conflict-summary-chips" }); const textCount = conflicts.filter((item) => item.text).length; chips.createSpan({ cls: "sv-conflict-chip is-primary", text: msg("conflict.summaryChip", { total: conflicts.length, text: textCount, binary: conflicts.length - textCount }) }); chips.createSpan({ cls: "sv-conflict-chip", text: msg("conflict.safetyChip") }); }
    const toolbar = this.contentEl.createDiv({ cls: "sv-conflict-toolbar" }); toolbar.createSpan({ cls: "sv-conflict-toolbar-label", text: msg("conflict.listLabel", { count: conflicts.length }) }); const refresh = toolbar.createEl("button", { cls: "sv-conflict-refresh" }); setIcon(refresh, "refresh-cw"); refresh.createSpan({ text: msg("conflict.reload") }); refresh.onclick = () => { void this.render(); };
    if (!conflicts.length) { this.contentEl.createDiv({ cls: "sv-conflict-empty" }); return; }
    for (const [index, conflict] of conflicts.entries()) {
      const card = this.contentEl.createDiv({ cls: "sv-conflict-card" }); const head = card.createDiv({ cls: "sv-conflict-head" });
      const mark = head.createDiv({ cls: "sv-conflict-mark" }); setIcon(mark, conflict.text ? "file-pen-line" : "paperclip"); mark.setAttribute("aria-hidden", "true");
      const title = head.createDiv({ cls: "sv-conflict-title" }); title.createDiv({ cls: "sv-conflict-index", text: msg("conflict.itemIndex", { index: index + 1, total: conflicts.length }) }); title.createEl("strong", { text: conflict.original });
      head.createSpan({ cls: `sv-conflict-badge${conflict.text ? " is-text" : " is-binary"}`, text: msg(conflict.text ? "conflict.text" : "conflict.binary") });
      const compare = card.createDiv({ cls: "sv-conflict-compare" });
      const version = (cls: string, icon: IconName, label: string, hint: string, path: string, size: number, mtime: number): void => { const box = compare.createDiv({ cls: `sv-conflict-version ${cls}` }); const top = box.createDiv({ cls: "sv-conflict-version-head" }); const glyph = top.createSpan({ cls: "sv-conflict-version-icon" }); setIcon(glyph, icon); top.createSpan({ text: label }); box.createEl("strong", { text: path, attr: { title: path } }); box.createDiv({ cls: "sv-conflict-version-hint", text: hint }); const meta = box.createDiv({ cls: "sv-conflict-version-meta" }); meta.createSpan({ text: formatBytes(size) }); meta.createSpan({ text: formatTimestamp(new Date(mtime)) }); };
      version("is-local", "hard-drive", msg("conflict.original"), msg("conflict.originalHint"), conflict.original, conflict.originalSize, conflict.originalMtime);
      version("is-copy", "copy", msg("conflict.copyLabel"), msg("conflict.copyHint"), conflict.copy, conflict.copySize, conflict.copyMtime);
      const actions = card.createDiv({ cls: "sv-conflict-actions" });
      const action = (cls: string, icon: IconName, label: string): HTMLButtonElement => { const button = actions.createEl("button", { cls }); setIcon(button, icon); button.createSpan({ text: label }); return button; };
      if (conflict.text) { const merge = action("mod-cta sv-conflict-action-primary", "columns-2", msg("conflict.merge")); merge.onclick = () => { new MobileConflictMergeModal(this.app, this.controller, conflict.original, conflict.copy, () => { void this.render(); this.onChanged?.(); }).open(); }; }
      const local = action("sv-conflict-action", "hard-drive-download", msg("conflict.useLocal")); local.onclick = () => { void this.resolve(conflict, "local"); };
      const remote = action("sv-conflict-action", "cloud-download", msg("conflict.useRemote")); remote.onclick = () => { void this.resolve(conflict, "remote"); };
      const keep = action("sv-conflict-action is-ghost", "copy-check", msg("conflict.keep")); keep.onclick = async () => { keep.disabled = true; await this.controller.keepBothConflict(conflict.copy); showSyncNotice(msg("conflict.keepDone"), 6000); this.onChanged?.(); await this.render(); };
      card.createDiv({ cls: "sv-conflict-safety", text: msg("conflict.footerHint") });
    }
  }
  private async resolve(conflict: { original: string; copy: string }, action: "local" | "remote"): Promise<void> { if (!window.confirm(msg("conflict.confirm"))) return; try { await this.controller.resolveConflict(conflict.original, conflict.copy, action); showSyncNotice(msg("conflict.resolved"), 6000); this.onChanged?.(); await this.render(); } catch (error) { showSyncNotice(`${msg("conflict.failed")} ${error instanceof Error ? error.message : String(error)}`, 9000); } }
}

class MobileConflictMergeModal extends Modal {
  private originalInput!: HTMLTextAreaElement; private copyInput!: HTMLTextAreaElement; private mergedInput!: HTMLTextAreaElement; private save!: HTMLButtonElement;
  constructor(app: App, private readonly controller: MobileSyncController, private readonly original: string, private readonly copy: string, private readonly onResolved: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "sv-conflict-merge"); this.titleEl.setText(msg("merge.title")); void this.init(); }
  private async init(): Promise<void> {
    try {
      const data = await this.controller.readConflict(this.original, this.copy); this.contentEl.empty(); this.titleEl.setText(msg("merge.title"));
      const hero = this.contentEl.createDiv({ cls: "sv-merge-hero" }); const mark = hero.createDiv({ cls: "sv-merge-hero-icon" }); setIcon(mark, "git-merge"); mark.setAttribute("aria-hidden", "true"); const heroCopy = hero.createDiv({ cls: "sv-merge-hero-copy" }); heroCopy.createEl("strong", { text: msg("merge.heading") }); heroCopy.createEl("p", { text: msg("merge.guide") }); heroCopy.createDiv({ cls: "sv-merge-file", text: this.original });
      const stats = this.contentEl.createDiv({ cls: "sv-merge-stats" });
      const stat = (cls: string, value: number, label: string): HTMLElement => { const box = stats.createDiv({ cls: `sv-merge-stat ${cls}` }); box.createEl("strong", { text: String(value) }); box.createSpan({ text: label }); return box; };
      const lineCount = (text: string): number => text.length ? text.split(/\r?\n/).length : 0;
      const originalLines = stat("is-local", lineCount(data.originalText), msg("merge.lines", { chars: data.originalText.length })); stat("is-copy", lineCount(data.copyText), msg("merge.lines", { chars: data.copyText.length })); const mergedLines = stat("is-merged", lineCount(data.originalText), msg("merge.charCount", { count: data.originalText.length }));
      const grid = this.contentEl.createDiv({ cls: "sv-merge-grid" });
      const panel = (cls: string, icon: IconName, label: string, hint: string, value: string, readonly: boolean): HTMLTextAreaElement => { const box = grid.createDiv({ cls: `sv-merge-panel ${cls}` }); const head = box.createDiv({ cls: "sv-merge-panel-head" }); const glyph = head.createSpan({ cls: "sv-merge-panel-icon" }); setIcon(glyph, icon); head.createEl("label", { text: label }); head.createSpan({ cls: "sv-merge-panel-hint", text: hint }); const input = box.createEl("textarea", { cls: "sv-merge-text" }); input.value = value; input.readOnly = readonly; input.spellcheck = false; return input; };
      this.originalInput = panel("is-local", "hard-drive", msg("merge.localVersion"), msg("merge.readonlyHint"), data.originalText, true);
      this.copyInput = panel("is-copy", "copy", msg("merge.conflictVersion"), msg("merge.readonlyHint"), data.copyText, true);
      this.mergedInput = panel("is-merged", "file-pen-line", msg("merge.mergedVersion"), msg("merge.editableHint"), data.originalText, false);
      const updateMerged = (): void => { const value = this.mergedInput.value; mergedLines.querySelector("strong")!.setText(String(lineCount(value))); mergedLines.querySelector("span")!.setText(msg("merge.charCount", { count: value.length })); };
      this.mergedInput.addEventListener("input", updateMerged);
      const actions = this.contentEl.createDiv({ cls: "sv-merge-actions" }); const cancel = actions.createEl("button", { cls: "sv-merge-cancel" }); setIcon(cancel, "x"); cancel.createSpan({ text: msg("common.cancel") }); cancel.onclick = () => this.close();
      actions.createDiv({ cls: "sv-merge-save-hint", text: msg("merge.saveHint") }); this.save = actions.createEl("button", { cls: "mod-cta sv-merge-save" }); setIcon(this.save, "check"); this.save.createSpan({ text: msg("merge.save") });
      this.save.onclick = async () => { this.save.disabled = true; try { await this.controller.resolveConflict(this.original, this.copy, "merge", this.mergedInput.value); showSyncNotice(msg("conflict.resolved"), 6000); this.onResolved(); this.close(); } catch (error) { this.save.disabled = false; showSyncNotice(`${msg("conflict.failed")} ${error instanceof Error ? error.message : String(error)}`, 9000); } };
    } catch (error) { this.contentEl.empty(); this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) }); }
  }
}
