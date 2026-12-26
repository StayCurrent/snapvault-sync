import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, type App } from "obsidian";
import { buildDeviceInfo } from "../core/device-identity";
import { executeMobileOssSync, type MobileOssSyncResult } from "../core/mobile-oss-executor";
import { previewMobileOssSync, type MobileOssPreview } from "../core/mobile-oss-plan";
import { OssEncryptedRepository, type OssRecoverySummary } from "../core/oss-encrypted-repo";
import { createVaultKey, fromBase64, generateSyncCode, normalizeSyncCode, unwrapVaultKey, vaultIdForCode } from "../core/sync-code";
import type { SyncBaseline, SyncStrategy } from "../core/sync-plan";
import { ObsidianMobileVaultBackend } from "../platform/obsidian-mobile-backend";
import { writeMobileVaultFile } from "../platform/mobile-vault";
import { MOBILE_STATE_KEY_PREFIX, MobileStateStore, type MobileOssConnection, type MobileStoredState } from "../platform/mobile-state";
import { ObsidianOssTransport } from "../platform/obsidian-oss-transport";
import { OssRestClient } from "../targets/oss-rest-client";
import type { OssCredential } from "../../../snapvault-backup/src/core/types";
import { localizeSyncDom, msg, resolveSyncLanguage, setSyncLanguage } from "../i18n";
import type { SyncProgress } from "../core/sync-progress";
import { formatSyncProgress } from "./sync-progress-format";
import { SyncCodeModal } from "./sync-code-qr";
import { SyncResultModal } from "./sync-result-modal";
import { CacheCleanupModal } from "./cache-cleanup-modal";
import { showSyncNotice } from "./sync-notice";
import { renderOperationPanel } from "./strategy-guide";
import { SyncHistoryModal } from "./sync-history-modal";
import { appendSyncHistory } from "../core/sync-history";
import { renderSponsorCard } from "./sponsor-card";
import { primaryButtonLabel, renderSyncHero } from "./sync-hero";
import { renderLanguagePicker } from "./language-picker";
import { detectThisDeviceName, isGenericDeviceName } from "../platform/device-name";
import { renderDeviceDisclosure } from "./device-disclosure";
import { approvePairing, cancelPairing, consumePairing, createPairingOffer, pollPairingRequests, receivePairingKey, rejectPairingRequest, requestPairing, PAIRING_MAX_FAILURES, type HostPairingSession, type PairingRequest } from "../core/pairing";
import { toBase64 } from "../core/sync-code";

const CODE = "snapvault-sync-code";
const CREDENTIALS = "snapvault-sync-oss-credentials";
const DATA_KEY = "snapvault-sync-data-key";
const PAIRED_VAULT = "snapvault-sync-paired-vault";
const INSTALLATION_ID = "snapvault-sync-installation-id";
const LABEL = (strategy: SyncStrategy): string => strategy === "bidirectional" ? msg("strategy.bidirectional") : strategy === "local-to-remote" ? msg("strategy.localToRemote") : msg("strategy.remoteToLocal");
import { isMergeableTextConflict, originalPathFromConflict } from "../core/conflict-paths";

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
  get code(): string | null { return this.app.secretStorage.getSecret(CODE) || null; }
  /** 一次性配对加入的设备没有长期同步码，只保存随机 vaultId 与本机安全存储中的数据密钥。 */
  get vaultId(): string | null { if (this.code) return vaultIdForCode(this.code); return /^[0-9a-f]{32}$/.test(this.app.secretStorage.getSecret(PAIRED_VAULT) || "") ? this.app.secretStorage.getSecret(PAIRED_VAULT)! : null; }
  get state(): MobileStoredState | null {
    const vaultId = this.vaultId; if (!vaultId) return null;
    const name = this.platform === "desktop" ? msg("runtime.auto1") : msg("runtime.auto2");
    const defaults: MobileStoredState = { version: 1, deviceId: this.installationId, deviceName: name, baseline: { entries: {} }, confirmBeforeEverySync: true, strategy: "bidirectional" };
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
  async preview(strategy: SyncStrategy): Promise<MobileOssPreview> { const { key, state, repo } = await this.unlocked(); this.assertStrategyAllowed(state, strategy); return previewMobileOssSync({ backend: this.backend, repo, key, deviceId: state.deviceId, strategy, baseline: state.baseline }); }
  async sync(strategy: SyncStrategy, signal: AbortSignal, onProgress?: (progress: SyncProgress) => void, abort?: () => void): Promise<MobileOssSyncResult> {
    const { key, state, repo } = await this.unlocked();
    this.assertStrategyAllowed(state, strategy);
    repo.client.setAbortSignal(signal);
    let revoked = false; let checking = false; let watchdog: number | undefined;
    const guard = async (): Promise<void> => { const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === state.deviceId)) { revoked = true; abort?.(); throw new Error(msg("device.revoked")); } };
    try {
      watchdog = window.setInterval(() => { if (checking) return; checking = true; void guard().catch(() => {}).finally(() => { checking = false; }); }, 1200);
      const result = await executeMobileOssSync({ backend: this.backend, repo, key, deviceId: state.deviceId, strategy, baseline: state.baseline, signal, platform: this.platform, onProgress, assertCommitAllowed: guard });
      await guard();
      const now = new Date(); const existing = (await repo.listDevices(key)).find((item) => item.deviceId === state.deviceId);
      if (!existing) throw new Error(msg("device.revoked"));
      await repo.putDevice(key, { ...existing, name: state.deviceName, lastSeenAt: now.toISOString(), appVersion: this.plugin.manifest.version });
      state.baseline = { entries: Object.fromEntries(result.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
      state.newDevice = false;
      state.history = appendSyncHistory(state.history, { at: now.toISOString(), strategy, status: "success", deviceName: state.deviceName, upload: result.uploaded, download: result.downloaded, deletedLocal: result.deletedLocal, deletedRemote: result.deletedRemote, conflicts: result.conflictCopies.length });
      state.lastSuccessAt = now.toISOString(); this.saveState(state); return result;
    } catch (error) { if (revoked) throw new Error(msg("device.revoked")); throw error; }
    finally { if (watchdog !== undefined) window.clearInterval(watchdog); repo.client.setAbortSignal(undefined); }
  }
  recordSyncFailure(strategy: SyncStrategy, error: unknown, cancelled: boolean): void { const state = this.state; if (!state) return; const message = error instanceof Error ? error.message : String(error); state.history = appendSyncHistory(state.history, { at: new Date().toISOString(), strategy, status: cancelled ? "cancelled" : "failed", deviceName: state.deviceName, ...(cancelled ? {} : { error: message }) }); this.saveState(state); }
  async disconnect(): Promise<void> { this.app.secretStorage.setSecret(CODE, ""); this.app.secretStorage.setSecret(DATA_KEY, ""); this.app.secretStorage.setSecret(PAIRED_VAULT, ""); this.app.secretStorage.setSecret(CREDENTIALS, ""); if (this.state) this.store?.clear(); }
  async listDevices(): Promise<Array<{ deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string }>> { const { key, repo } = await this.unlocked(); return repo.listDevices(key); }
  async removeDevice(deviceId: string): Promise<void> { const state = this.state; if (!state || deviceId === state.deviceId) throw new Error(msg("devices.removeFailed")); const { key, repo } = await this.unlocked(); await repo.removeDevice(key, deviceId); }
  async clearCache(): Promise<number> { const { key, repo } = await this.unlocked(); return repo.purgeOrphanObjects(key); }
  private dismissedConflicts(): Record<string, number> { try { const value = JSON.parse(window.localStorage.getItem(`snapvault-sync-dismissed-conflicts:${this.vaultId ?? "none"}`) || "{}") as Record<string, number>; return value && typeof value === "object" ? value : {}; } catch { return {}; } }
  /** “保留两份”只在本机隐藏当前副本版本；副本或原文件再次被修改后重新进入待处理列表。 */
  keepBothConflict(copyPath: string): void { const file = this.app.vault.getAbstractFileByPath(copyPath); if (!(file instanceof TFile)) return; try { const dismissed = this.dismissedConflicts(); dismissed[copyPath] = file.stat.mtime; window.localStorage.setItem(`snapvault-sync-dismissed-conflicts:${this.vaultId ?? "none"}`, JSON.stringify(dismissed)); } catch { /* 本地存储不可用时仍保留文件，只是仍会显示在列表中 */ } }
  /** 列出成对的冲突副本和仍存在的原文件；文本与二进制都进入列表，是否可手动合并由界面判断。 */
  listConflicts(): Array<{ original: string; copy: string; text: boolean }> {
    const result: Array<{ original: string; copy: string; text: boolean }> = [];
    const dismissed = this.dismissedConflicts();
    for (const file of this.app.vault.getFiles()) { if (!file.path.includes(".sync-conflict-")) continue; const original = originalPathFromConflict(file.path); if (!original) continue; if ((dismissed[file.path] ?? -1) >= file.stat.mtime) continue; if (this.app.vault.getAbstractFileByPath(original) instanceof TFile) result.push({ original, copy: file.path, text: isMergeableTextConflict(original) }); }
    return result.sort((a, b) => a.original.localeCompare(b.original));
  }
  async readConflict(original: string, copy: string): Promise<{ originalText: string; copyText: string }> { const a = this.app.vault.getAbstractFileByPath(original), b = this.app.vault.getAbstractFileByPath(copy); if (!(a instanceof TFile) || !(b instanceof TFile) || !isMergeableTextConflict(original)) throw new Error(msg("merge.conflictChanged")); return { originalText: await this.app.vault.read(a), copyText: await this.app.vault.read(b) }; }
  /**
   * 解决冲突：local（保留本地，归档并移除远端副本）、remote（使用远端，归档旧本地并移除副本）、merge（用户编辑结果，双方旧版都归档）、keep（两份均保留）。
   * 旧版本先写入 OSS 共享 7 天恢复区，写入或归档失败不会删除源文件。
   */
  async resolveConflict(original: string, copy: string, action: "local" | "remote" | "merge" | "keep", mergedText?: string): Promise<void> {
    const a = this.app.vault.getAbstractFileByPath(original), b = this.app.vault.getAbstractFileByPath(copy); if (!(a instanceof TFile) || !(b instanceof TFile)) throw new Error(msg("merge.conflictChanged"));
    if (action === "keep") return;
    const { key, repo } = await this.unlocked(); const now = new Date(); const archive = async (path: string, reason: string): Promise<void> => { const data = await this.backend.readBinary(path); await repo.putRecovery(key, { originalPath: path, reason, deviceId: this.state?.deviceId ?? this.installationId, data, now }); };
    if (action === "local") { await archive(copy, "conflict-discarded"); await this.app.vault.delete(b); return; }
    if (action === "remote") { await archive(original, "overwritten"); if (isMergeableTextConflict(original)) await this.app.vault.modify(a, await this.app.vault.read(b)); else await this.app.vault.modifyBinary(a, (await this.backend.readBinary(copy)).slice().buffer as ArrayBuffer); await this.app.vault.delete(b); return; }
    if (!isMergeableTextConflict(original) || typeof mergedText !== "string") throw new Error(msg("merge.textOnly"));
    await archive(original, "merged"); await archive(copy, "conflict-discarded"); await this.app.vault.modify(a, mergedText); await this.app.vault.delete(b);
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
      if (!joined) await new Promise((resolve) => setTimeout(resolve, 700));
    }
    raw.setAbortSignal(undefined);
    this.setConnection(connection, cred); const state = this.rejoinState(joined.vaultId, connection, await detectThisDeviceName(this.platform, this.vaultName)); const repo = new OssEncryptedRepository(raw, joined.vaultId);
    await repo.putDevice(joined.key, buildDeviceInfo({ deviceId: state.deviceId, name: state.deviceName, platform: this.platform, appVersion: this.plugin.manifest.version }));
    this.app.secretStorage.setSecret(CODE, ""); this.app.secretStorage.setSecret(DATA_KEY, toBase64(joined.key)); this.app.secretStorage.setSecret(PAIRED_VAULT, joined.vaultId); this.saveState(state);
    await consumePairing(raw, joined.sid);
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
    await writeMobileVaultFile(this.backend, target, fromBase64(item.dataBase64));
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
  getDisplayText(): string { return "SnapVault Sync OSS"; }
  display(): void { if (this.hostRefresh) { this.hostRefresh(); return; } this.renderInto(this.containerEl); }
  renderInto(containerEl: HTMLElement, isCurrent: () => boolean = () => true): void { void this.render(containerEl, isCurrent).then(() => { if (isCurrent()) { localizeSyncDom(containerEl); if (!this.hostRefresh) { const footer = containerEl.createDiv({ cls: "snapvault-sync-sponsor-wrap" }); renderSponsorCard(footer, this.plugin.manifest); } } }).catch((e) => { if (isCurrent()) containerEl.createEl("p", { cls: "sv-danger", text: e instanceof Error ? e.message : String(e) }); }); }
  private async render(containerEl: HTMLElement = this.containerEl, isCurrent: () => boolean = () => true): Promise<void> {
    await this.c.ensureDeviceName(); const state = this.c.state;
    if (!isCurrent()) return;
    if (!this.hostRefresh) setSyncLanguage(resolveSyncLanguage(state?.language ?? "auto"));
    containerEl.empty(); containerEl.addClass("snapvault-sync-view"); const intro = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-intro" });
    const brandRow = intro.createDiv({ cls: "snapvault-sync-brand-row" }); brandRow.createDiv({ cls: "snapvault-sync-brand-mark", text: "↻" }); const brandCopy = brandRow.createDiv({ cls: "snapvault-sync-brand-copy" }); const titleLine = brandCopy.createDiv({ cls: "snapvault-sync-title-line" }); titleLine.createEl("h2", { text: "SnapVault Sync" }); titleLine.createDiv({ cls: "snapvault-sync-version", text: msg("hero.version", { version: this.plugin.manifest.version }) }); brandCopy.createEl("p", { cls: "snapvault-sync-product-intro", text: msg("hero.productIntro") });
    if (!this.c.vaultId || !state?.oss) {
      const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); status.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.status") }); const pending = status.createDiv({ cls: "snapvault-sync-setup-status" }); pending.createEl("strong", { text: msg("setup.ossStatusTitle") }); pending.createEl("p", { text: msg("setup.ossStatusDesc") });
      const actionArea = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); actionArea.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.action") }); const panel = actionArea.createDiv({ cls: "snapvault-sync-operation-panel snapvault-sync-setup-action" }); panel.createDiv({ cls: "snapvault-sync-setup-action-hint", text: msg("setup.ossActionHint") }); const pendingButton = panel.createEl("button", { cls: "snapvault-sync-primary", text: primaryButtonLabel() }); pendingButton.disabled = true; pendingButton.setAttribute("aria-disabled", "true");
      const config = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); config.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.config") }); this.setupForm(config); return;
    }
    if (!this.hostRefresh) renderLanguagePicker(intro, state.language ?? "auto", (value) => { state.language = value; this.c.saveState(state); setSyncLanguage(resolveSyncLanguage(value)); this.display(); });
    const status = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); status.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.status") }); renderSyncHero(status, { target: msg("hero.oss"), targetDetail: msg("runtime.auto97", { p0: state.oss.bucket, p1: state.oss.prefix ? "/" + state.oss.prefix : "" }), deviceName: state.deviceName, lastSuccessAt: state.lastSuccessAt });
    const actionArea = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); actionArea.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.action") });
    renderOperationPanel(actionArea, { strategy: state.strategy, allowedStrategies: state.newDevice ? ["bidirectional", "remote-to-local"] : undefined, onStrategy: (next) => { state.strategy = next; this.c.saveState(state); }, onSync: () => { void this.triggerSync(state); } });
    const config = containerEl.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); config.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.config") });
    new Setting(config).setName(msg("runtime.auto118")).setDesc(msg("runtime.auto119")).addToggle((t) => t.setValue(state.confirmBeforeEverySync).onChange((v) => { state.confirmBeforeEverySync = v; this.c.saveState(state); }));
    new Setting(config).addButton((b) => b.setButtonText(msg("runtime.auto121")).setWarning().onClick(async () => { await this.c.disconnect(); this.display(); }));
    new Setting(config).setName(msg("mobile.recoveryOpen")).setDesc(msg("mobile.recoverySettingsDesc")).addButton((b) => b.setButtonText(msg("mobile.recoveryOpen")).onClick(() => { new MobileRecoveryModal(this.app, this.c).open(); }));
    new Setting(config).setName(msg("history.open")).setDesc(msg("history.desc")).addButton((b) => b.setButtonText(msg("history.open")).onClick(() => { new SyncHistoryModal(this.app, this.c.state?.history ?? []).open(); }));
    new Setting(config).setName(msg("conflict.open")).setDesc(msg("conflict.desc")).addButton((b) => b.setButtonText(msg("conflict.open")).onClick(() => { new MobileConflictCenterModal(this.app, this.c).open(); }));
    new Setting(config).setName(msg("cache.title")).setDesc(msg("cache.desc")).addButton((b) => b.setButtonText(msg("cache.button")).onClick(() => { new CacheCleanupModal(this.app, () => this.c.clearCache()).open(); }));
    renderDeviceDisclosure(config, () => this.c.listDevices(), state.deviceId, () => { new HostPairingModal(this.app, this.c, () => this.display()).open(); }, (deviceId) => this.c.removeDevice(deviceId));
  }
  private async triggerSync(state: MobileStoredState): Promise<void> { try { const p = await this.c.preview(state.strategy); const risky = p.plan.requiresLargeChangeConfirmation || p.plan.actions.some((a) => a.kind.startsWith("delete") || a.kind === "conflict") || state.strategy !== "bidirectional"; if (!state.confirmBeforeEverySync && !risky) { if (!p.plan.actions.length) showSyncNotice(msg("sync.upToDate")); else await this.run(state.strategy); } else new MobilePreviewModal(this.app, this.c, state, p).open(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }
  private setupForm(root: HTMLElement): void {
    root.createEl("p", { text: msg("runtime.auto122") });
    let region = "", bucket = "", prefix = "", endpoint = "", ak = "", secret = "", joinCode = "", oneTime = "";
    root.createEl("h3", { text: msg("runtime.auto123") });
    new Setting(root).setName("Region").addText((t) => t.setPlaceholder("cn-hangzhou").onChange((v) => { region = v.trim(); }));
    new Setting(root).setName("Bucket").addText((t) => t.setPlaceholder("my-bucket").onChange((v) => { bucket = v.trim(); }));
    new Setting(root).setName(msg("runtime.auto124")).addText((t) => t.setPlaceholder("snapvault-sync").onChange((v) => { prefix = v.trim(); }));
    new Setting(root).setName(msg("runtime.auto125")).setDesc(msg("runtime.auto126")).addText((t) => t.setPlaceholder("https://oss-cn-hangzhou.aliyuncs.com").onChange((v) => { endpoint = v.trim(); }));
    new Setting(root).setName("AccessKey ID").addText((t) => t.onChange((v) => { ak = v.trim(); }));
    new Setting(root).setName("AccessKey Secret").setDesc(msg("runtime.auto127")).addText((t) => { t.inputEl.type = "password"; t.onChange((v) => { secret = v; }); });
    const conn = (): MobileOssConnection => ({ region, bucket, prefix, ...(endpoint ? { endpoint } : {}) }); const cred = (): OssCredential => ({ accessKeyId: ak, accessKeySecret: secret });
    const testResult = root.createDiv({ cls: "snapvault-sync-connection-result" });
    new Setting(root).addButton((b) => b.setButtonText(msg("connection.test")).onClick(async () => { if (!region || !bucket) { testResult.removeClass("is-success"); testResult.addClass("is-error"); testResult.setText(msg("connection.needBucket")); return; } b.setDisabled(true); b.setButtonText(msg("connection.testing")); testResult.removeClass("is-error", "is-success"); testResult.setText(msg("connection.testing")); try { const probe = new OssRestClient({ region, bucket, prefix, ...(endpoint ? { endpoint } : {}), accessKeyId: ak, accessKeySecret: secret }, new ObsidianOssTransport()); await probe.checkAccess(); testResult.addClass("is-success"); testResult.setText(msg("connection.success")); } catch (error) { testResult.addClass("is-error"); testResult.setText(msg("connection.failed", { reason: error instanceof Error ? error.message : String(error) })); } finally { b.setDisabled(false); b.setButtonText(msg("connection.test")); } }));
    new Setting(root).addButton((b) => b.setButtonText(msg("runtime.auto128")).setCta().onClick(async () => { try { const c = await this.c.create(conn(), cred()); showSyncNotice(msg("mobile.created", { code: c }), 0); this.display(); new SyncCodeModal(this.app, c).open(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
    // 只保留一个日常加入入口：一次性快捷码。恢复码收进紧急恢复折叠区，不与快捷加入并列。
    root.createEl("h3", { cls: "snapvault-sync-quick-join-title", text: msg("pairing.quickJoin") });
    new Setting(root).setName(msg("pairing.enterCode")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((v) => { oneTime = v.replace(/\s/g, "").slice(0, 6); }); });
    new Setting(root).addButton((b) => b.setButtonText(msg("pairing.joinOneTime")).setCta().onClick(() => { new OneTimeJoinModal(this.app, this.c, conn(), cred(), oneTime, () => this.display()).open(); }));
    const emergency = root.createEl("details", { cls: "snapvault-sync-emergency-recovery" }); emergency.createEl("summary", { text: msg("pairing.emergencySummary") });
    new Setting(emergency).setName(msg("pairing.recoveryLabel")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((v) => { joinCode = v; }));
    new Setting(emergency).addButton((b) => b.setButtonText(msg("pairing.recoveryAction")).onClick(async () => { try { await this.c.join(conn(), cred(), joinCode); showSyncNotice(msg("mobile.joined")); this.display(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
  }
  private async run(strategy: SyncStrategy): Promise<void> {
    const controller = new AbortController(); const notice = showSyncNotice(msg("sync.checking"), 0); const progressLine = notice.messageEl.createEl("div"); const cancel = notice.messageEl.createEl("button", { text: msg("common.cancelSync") }); cancel.onclick = () => { cancel.disabled = true; cancel.setText(msg("common.cancelling")); controller.abort(); };
    try { const result = await this.c.sync(strategy, controller.signal, (value) => progressLine.setText(formatSyncProgress(value)), () => controller.abort()); new SyncResultModal(this.app, { upload: result.uploaded, download: result.downloaded, "delete-local": result.deletedLocal, "delete-remote": result.deletedRemote, conflict: result.conflictCopies.length }, result.conflictCopies.length, () => new MobileRecoveryModal(this.app, this.c).open()).open(); }
    catch (e) { const revoked = e instanceof Error && e.message === msg("device.revoked"); this.c.recordSyncFailure(strategy, e, controller.signal.aborted && !revoked); const text = revoked ? msg("device.revoked") : controller.signal.aborted ? msg("sync.cancelled") : e instanceof Error ? e.message : String(e); showSyncNotice(text, 9000); }
    finally { notice.hide(); this.display(); }
  }
  openRun(strategy: SyncStrategy): Promise<void> { return this.run(strategy); }
}

class MobilePreviewModal extends Modal {
  private acknowledged = true; private largeAcknowledged = true;
  constructor(app: App, private readonly c: MobileSyncController, private readonly state: MobileStoredState, private readonly preview: MobileOssPreview) { super(app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto132")); this.contentEl.createEl("h3", { text: LABEL(this.state.strategy) });
    const p = this.preview.plan; const c = p.counts; this.contentEl.createEl("p", { text: msg("runtime.auto101", { p0: c.upload, p1: c.download, p2: c["delete-remote"], p3: c["delete-local"], p4: c.conflict, p5: c.unchanged }) });
    const danger = p.actions.filter((a) => a.kind === "delete-local" || a.kind === "delete-remote");
    if (danger.length) { this.acknowledged = false; const box = this.contentEl.createDiv({ cls: "sv-danger" }); box.createEl("h3", { text: msg("runtime.auto102", { p0: danger.length }) }); for (const a of danger) box.createEl("div", { text: msg("preview.removeItem", { side: a.kind === "delete-local" ? msg("runtime.auto133") : msg("runtime.auto134"), path: a.path }) }); }
    for (const a of p.actions.filter((x) => x.kind !== "delete-local" && x.kind !== "delete-remote")) this.contentEl.createEl("div", { text: msg("preview.actionLine", { action: a.kind === "conflict" ? msg("runtime.auto135") : a.kind === "upload" ? msg("runtime.auto136") : msg("runtime.auto137"), path: a.path, added: a.added ? msg("runtime.auto138") : "" }) });
    if (p.requiresLargeChangeConfirmation) { this.largeAcknowledged = false; this.contentEl.createEl("p", { cls: "sv-danger", text: msg("runtime.auto103", { p0: p.baselineCount, p1: p.changedExisting, p2: (p.changeRatio * 100).toFixed(1), p3: p.addedCount }) }); }
    if (!p.actions.length) { this.contentEl.createEl("p", { text: msg("preview.latest") }); return; }
    if (danger.length) new Setting(this.contentEl).setName(msg("runtime.auto104", { p0: danger.length })).addToggle((t) => t.onChange((v) => { this.acknowledged = v; }));
    if (p.requiresLargeChangeConfirmation) new Setting(this.contentEl).setName(msg("runtime.auto105")).addToggle((t) => t.onChange((v) => { this.largeAcknowledged = v; }));
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("runtime.auto139")).onClick(() => this.close())).addButton((b) => b.setButtonText(msg("runtime.auto106", { p0: LABEL(this.state.strategy) })).setCta().onClick(async () => {
      if (!this.acknowledged || !this.largeAcknowledged) { showSyncNotice(msg("preview.confirmDelete")); return; }
      const tab = (this.app as unknown as { setting: { activeTab?: MobileSyncTab } }).setting.activeTab; this.close(); if (tab?.openRun) await tab.openRun(this.state.strategy);
    }));
    localizeSyncDom(this.contentEl);
  }
}

class MobileRecoveryModal extends Modal {
  constructor(app: App, private readonly controller: MobileSyncController) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("mobile.recoveryTitle")); void this.render().catch((e) => this.contentEl.createEl("p", { cls: "sv-danger", text: e instanceof Error ? e.message : String(e) })); }
  private async render(): Promise<void> {
    this.contentEl.empty(); const items = await this.controller.listRecovery(); this.contentEl.createEl("p", { text: msg("mobile.recoveryIntro", { count: items.length }) });
    if (!items.length) { this.contentEl.createEl("p", { text: msg("mobile.recoveryEmpty") }); return; }
    for (const item of items) {
      const reason = item.reason === "deleted" ? msg("recovery.reason.deleted") : item.reason === "overwritten" ? msg("recovery.reason.overwritten") : item.reason === "merged" ? msg("recovery.reason.merged") : msg("recovery.reason.conflict-discarded");
      const expires = new Date(Date.parse(item.deletedAt) + 7 * 24 * 60 * 60 * 1000).toLocaleString();
      const card = this.contentEl.createDiv({ cls: "snapvault-sync-recovery-card" }); card.createEl("strong", { text: item.originalPath }); card.createEl("div", { text: msg("mobile.recoveryMeta", { reason, size: item.size, expires }) });
      new Setting(card).addButton((b) => b.setButtonText(msg("mobile.restoreOriginal")).onClick(async () => { try { const path = await this.controller.restoreRecovery(item.id, false); showSyncNotice(msg("mobile.restoredOriginal", { path })); this.render(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } })).addButton((b) => b.setButtonText(msg("mobile.restoreCopy")).onClick(async () => { try { const path = await this.controller.restoreRecovery(item.id, true); showSyncNotice(msg("mobile.restoredCopy", { path })); this.render(); } catch (e) { showSyncNotice(e instanceof Error ? e.message : String(e), 9000); } }));
    }
  }
}

class HostPairingModal extends Modal {
  private timer?: number; private session?: HostPairingSession; private key?: Uint8Array; private client?: OssRestClient; private pending?: PairingRequest; private completed = false; private busy = false;
  private statusEl!: HTMLElement; private timerEl!: HTMLElement; private requestEl!: HTMLElement;
  constructor(app: App, private readonly controller: MobileSyncController, private readonly onComplete: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("pairing.hostTitle")); void this.init().catch((error) => { this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) }); }); }
  private async init(): Promise<void> {
    this.contentEl.empty(); this.contentEl.createEl("p", { text: msg("pairing.codeIntro") });
    const started = await this.controller.startPairing(); this.session = started.session; this.key = started.key; this.client = started.client;
    this.contentEl.createEl("div", { cls: "snapvault-sync-code-value", text: started.session.code });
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
  constructor(app: App, private readonly controller: MobileSyncController, private readonly connection: MobileOssConnection, private readonly credential: OssCredential, private readonly code: string, private readonly onJoined: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("pairing.joinTitle")); this.contentEl.createEl("p", { text: msg("pairing.waitingApproval") }); new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("pairing.cancel")).onClick(() => this.close())); void this.controller.joinOneTime(this.connection, this.credential, this.code, this.abort.signal).then(() => { showSyncNotice(msg("pairing.success"), 9000); this.onJoined(); this.close(); }).catch((error) => { if (!this.abort.signal.aborted) showSyncNotice(error instanceof Error ? error.message : String(error), 9000); }); }
  onClose(): void { this.abort.abort(); this.contentEl.empty(); }
}

class MobileConflictCenterModal extends Modal {
  constructor(app: App, private readonly controller: MobileSyncController) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "sv-conflict-center"); this.titleEl.setText(msg("conflict.title")); this.render(); }
  private render(): void {
    this.contentEl.empty(); this.titleEl.setText(msg("conflict.title"));
    const toolbar = this.contentEl.createDiv({ cls: "sv-conflict-toolbar" }); toolbar.createEl("p", { cls: "snapvault-sync-muted", text: msg("conflict.desc") });
    const refresh = toolbar.createEl("button", { text: msg("conflict.reload") }); refresh.onclick = () => this.render();
    const conflicts = this.controller.listConflicts(); if (!conflicts.length) { this.contentEl.createDiv({ cls: "sv-conflict-empty", text: msg("conflict.empty") }); return; }
    for (const conflict of conflicts) {
      const card = this.contentEl.createDiv({ cls: "sv-conflict-card" }); const head = card.createDiv({ cls: "sv-conflict-head" });
      head.createEl("strong", { text: conflict.original }); head.createEl("span", { cls: "sv-conflict-badge", text: msg(conflict.text ? "conflict.text" : "conflict.binary") });
      card.createDiv({ cls: "sv-conflict-path", text: `${msg("conflict.copy")}: ${conflict.copy}` });
      const actions = card.createDiv({ cls: "sv-conflict-actions" });
      if (conflict.text) { const merge = actions.createEl("button", { cls: "mod-cta", text: msg("conflict.merge") }); merge.onclick = () => { new MobileConflictMergeModal(this.app, this.controller, conflict.original, conflict.copy, () => this.render()).open(); }; }
      const local = actions.createEl("button", { text: msg("conflict.useLocal") }); local.onclick = () => { void this.resolve(conflict, "local"); };
      const remote = actions.createEl("button", { text: msg("conflict.useRemote") }); remote.onclick = () => { void this.resolve(conflict, "remote"); };
      const keep = actions.createEl("button", { text: msg("conflict.keep") }); keep.onclick = () => { this.controller.keepBothConflict(conflict.copy); showSyncNotice(msg("conflict.keepDone"), 6000); this.render(); };
    }
  }
  private async resolve(conflict: { original: string; copy: string }, action: "local" | "remote"): Promise<void> { if (!window.confirm(msg("conflict.confirm"))) return; try { await this.controller.resolveConflict(conflict.original, conflict.copy, action); showSyncNotice(msg("conflict.resolved"), 6000); this.render(); } catch (error) { showSyncNotice(`${msg("conflict.failed")} ${error instanceof Error ? error.message : String(error)}`, 9000); } }
}

class MobileConflictMergeModal extends Modal {
  private originalInput!: HTMLTextAreaElement; private copyInput!: HTMLTextAreaElement; private mergedInput!: HTMLTextAreaElement; private save!: HTMLButtonElement;
  constructor(app: App, private readonly controller: MobileSyncController, private readonly original: string, private readonly copy: string, private readonly onResolved: () => void) { super(app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "sv-conflict-merge"); this.titleEl.setText(msg("merge.title")); void this.init(); }
  private async init(): Promise<void> {
    try {
      const data = await this.controller.readConflict(this.original, this.copy); this.contentEl.empty(); this.titleEl.setText(msg("merge.title")); this.contentEl.createDiv({ cls: "sv-conflict-path", text: this.original });
      const grid = this.contentEl.createDiv({ cls: "sv-merge-grid" });
      const panel = (label: string, value: string, readonly: boolean): HTMLTextAreaElement => { const box = grid.createDiv({ cls: "sv-merge-panel" }); box.createEl("label", { text: label }); const input = box.createEl("textarea", { cls: "sv-merge-text" }); input.value = value; input.readOnly = readonly; input.spellcheck = false; return input; };
      this.originalInput = panel(msg("merge.localVersion"), data.originalText, true); this.copyInput = panel(msg("merge.conflictVersion"), data.copyText, true); this.mergedInput = panel(msg("merge.mergedVersion"), data.originalText, false);
      const actions = this.contentEl.createDiv({ cls: "sv-conflict-actions" }); const cancel = actions.createEl("button", { text: msg("common.cancel") }); cancel.onclick = () => this.close(); this.save = actions.createEl("button", { cls: "mod-cta", text: msg("merge.save") });
      this.save.onclick = async () => { this.save.disabled = true; try { await this.controller.resolveConflict(this.original, this.copy, "merge", this.mergedInput.value); showSyncNotice(msg("conflict.resolved"), 6000); this.onResolved(); this.close(); } catch (error) { this.save.disabled = false; showSyncNotice(`${msg("conflict.failed")} ${error instanceof Error ? error.message : String(error)}`, 9000); } };
    } catch (error) { this.contentEl.empty(); this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) }); }
  }
}
