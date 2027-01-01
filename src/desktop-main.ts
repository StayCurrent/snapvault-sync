import { msg } from "./i18n"
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, addIcon } from "obsidian";
import { EncryptedLocalRepository } from "./core/encrypted-local-repo";
import { createVaultKey, fromBase64, generateSyncCode, normalizeSyncCode, toBase64, unwrapVaultKey, vaultIdForCode } from "./core/sync-code";
import { executeLocalSync, previewLocalSync, type LocalSyncPreview } from "./core/local-sync-executor";
import type { SyncBaseline, SyncStrategy } from "./core/sync-plan";
import { defaultSyncPreferences, normalizeSyncPreferences, requiresSafetyConfirmation, type SyncPreferences } from "./core/sync-preferences";
import { buildDeviceInfo } from "./core/device-identity";
import { SNAPVAULT_SYNC_ICON, SYNC_ICON_ID } from "./ui/brand";
import { EncryptedRecoveryStore, RECOVERY_RETENTION_MS, type RecoveryReason, type RecoverySummary } from "./core/recovery-store";
import { collectSyncVaultCandidates, writeFileAtomic } from "./core/vault-fs";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { LocalSyncTransaction } from "./core/sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { localizeSyncDom, resolveSyncLanguage, setSyncLanguage } from "./i18n";
import { HostPairingModal, mountMobileSync, type MobileSyncController } from "./ui/mobile-sync-app";
import { LocalPairingStore } from "./core/local-pairing-store";
import { analyzeSyncFilterCandidates, normalizeSyncFilterSettings, type SyncFilterAnalysis, type SyncFilterSettings } from "./core/sync-filter";
import { consumePairing, createPairingOffer, receivePairingKey, requestPairing, type HostPairingSession } from "./core/pairing";
import { formatSyncProgress } from "./ui/sync-progress-format";
import { renderDeviceDisclosure } from "./ui/device-disclosure";
import { SyncCodeModal } from "./ui/sync-code-qr";
import { createSectionHeading } from "./ui/section-heading";
import { SyncFilterModal } from "./ui/sync-filter-modal";
import { decorateSyncSettingsNav } from "./ui/sync-nav-icon";
import { SyncResultModal } from "./ui/sync-result-modal";
import { renderSyncHero } from "./ui/sync-hero";
import { CacheCleanupModal } from "./ui/cache-cleanup-modal";
import { hideSyncProgressNotice, showSyncNotice } from "./ui/sync-notice";
import { appendSyncHistory, type SyncHistoryEntry } from "./core/sync-history";
import { renderOperationPanel } from "./ui/strategy-guide";
import { renderLanguagePicker } from "./ui/language-picker";
import { renderSponsorCard } from "./ui/sponsor-card";
import { createSyncProgressView } from "./ui/sync-progress-ui";
import { renderPreviewAnalysis } from "./ui/sync-preview-view";
import { endLiveSyncProgress, mountInlineSyncProgress, showLiveSyncMessage, startLiveSyncProgress, updateLiveSyncProgress } from "./ui/sync-live-progress";
import { SyncHistoryModal } from "./ui/sync-history-modal";
import { beginSyncActivity, isSyncActivityActive } from "./core/sync-activity";
import { SyncUserError, syncErrorMessage, userError } from "./i18n/errors";
import { lockSyncControls } from "./ui/sync-control-lock";
import { LocalStorageUploadCheckpointStore } from "./core/upload-checkpoint";
import { UPLOAD_SESSION_TTL_MS } from "./core/chunked-blob";
import { collectConflictCandidates, isMergeableTextConflict, originalPathFromConflict } from "./core/conflict-paths";
import { MobileConflictCenterModal, type MobileConflictItem } from "./ui/mobile-conflict-modal";
import { VaultMergeBaseStore } from "./core/merge-base";
import { VaultBlobDownloadPartStore } from "./core/download-parts";
import { DisconnectConfirmModal } from "./ui/disconnect-confirm-modal";
import { VaultScanCache } from "./core/vault-scan-cache";
import type { SyncDeviceInfo } from "./core/sync-protocol";

type SyncSourceId = "local" | "oss" | "s3";
interface StoredData {
  version: 1;
  preferences: SyncPreferences;
  deviceId: string;
  targetRoot: string;
  baseline: SyncBaseline;
  lastSuccessAt?: string;
  history?: SyncHistoryEntry[];
  activeSource?: SyncSourceId;
  localVaultId?: string;
  lastGeneration?: number;
  lastObjectVersionId?: string;
}
const CODE_SECRET = "snapvault-sync-code";
const LOCAL_DATA_KEY_SECRET = "snapvault-sync-local-data-key";
const STRATEGY_LABEL = (strategy: SyncStrategy): string => strategy === "bidirectional" ? msg("strategy.bidirectional") : strategy === "local-to-remote" ? msg("strategy.localToRemote") : msg("strategy.remoteToLocal");

declare const __SNAPVAULT_DESKTOP_VERSION__: string;
/** Build-time version marker used to verify that main.js loaded its own embedded desktop runtime. */
export const desktopRuntimeVersion = typeof __SNAPVAULT_DESKTOP_VERSION__ === "string" ? __SNAPVAULT_DESKTOP_VERSION__ : "development";

/** SnapVault Sync 0.1.0 桌面本地/NAS 手动同步界面。OSS/移动端适配仍在后续里程碑。 */
export default class SnapVaultSyncPlugin extends Plugin {
  data!: StoredData;
  private syncing = false;
  private abort?: AbortController;
  private homeTab?: SyncHomeTab;
  private readonly knownLocalConflicts = new Set<string>();

  get desktop(): boolean { return Platform.isDesktopApp; }
  get code(): string | null { return this.app.secretStorage.getSecret(CODE_SECRET) || null; }
  get hasLocalLibrary(): boolean { return !!this.data.targetRoot && !!(this.data.localVaultId || this.code); }
  get repo(): EncryptedLocalRepository | null {
    const vaultId = this.data.localVaultId ?? (this.code ? vaultIdForCode(this.code) : "");
    if (!vaultId || !this.data.targetRoot || !path.isAbsolute(this.data.targetRoot)) return null;
    return new EncryptedLocalRepository(this.data.targetRoot, vaultId, "main", {
      largeFileChunking: this.data.preferences.largeFileChunking === true,
      checkpoints: this.uploadCheckpoints,
      downloadParts: new VaultBlobDownloadPartStore(new ObsidianMobileVaultBackend(this.app.vault)),
    });
  }
  private readonly uploadCheckpoints = new LocalStorageUploadCheckpointStore(window.localStorage);
  private scanCache = new VaultScanCache();
  private scanCacheVaultId?: string;
  private localFileIndex() { return new ObsidianMobileVaultBackend(this.app.vault).fileIndex(); }
  private scanCacheStorageKey(vaultId: string): string { return `snapvault-sync:scan-index:v1:local:${vaultId}`; }
  private scanCacheFor(vaultId: string): VaultScanCache {
    if (this.scanCacheVaultId === vaultId) return this.scanCache;
    const cache = new VaultScanCache();
    try { const raw = window.localStorage.getItem(this.scanCacheStorageKey(vaultId)); if (raw) cache.load(JSON.parse(raw) as unknown); } catch { /* Optional cache; a corrupt value falls back to normal reads. */ }
    this.scanCache = cache; this.scanCacheVaultId = vaultId; return cache;
  }
  private persistScanCache(vaultId: string): void {
    if (this.scanCacheVaultId !== vaultId) return;
    try { window.localStorage.setItem(this.scanCacheStorageKey(vaultId), JSON.stringify(this.scanCache.toJSON())); } catch { /* The cache is optional. */ }
  }
  private resetScanCache(): void {
    const oldVaultId = this.scanCacheVaultId ?? this.data.localVaultId;
    this.scanCache.clear(); this.scanCacheVaultId = undefined;
    if (oldVaultId) { try { window.localStorage.removeItem(this.scanCacheStorageKey(oldVaultId)); } catch { /* Optional cache cleanup. */ } }
  }
  get vaultRoot(): string { return (this.app.vault.adapter as unknown as { getBasePath(): string }).getBasePath(); }

  async onload(): Promise<void> {
    try { await this.startup(); }
    catch (error) {
      console.error("[SnapVault Sync] desktop load failed", error);
      const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
      showSyncNotice(`SnapVault Sync load failed: ${detail.slice(0, 900)}`, 0);
      throw error;
    }
  }
  private async startup(): Promise<void> {
    const saved = await this.loadData() as Partial<StoredData> | null;
    this.data = {
      version: 1, preferences: normalizeSyncPreferences(saved?.preferences, "desktop"),
      deviceId: saved?.deviceId || buildDeviceInfo({ name: msg("runtime.auto48"), platform: "desktop", appVersion: this.manifest.version }).deviceId,
      targetRoot: saved?.targetRoot ?? "", baseline: saved?.baseline ?? { entries: {} }, lastSuccessAt: saved?.lastSuccessAt,
      ...(typeof saved?.lastGeneration === "number" && Number.isSafeInteger(saved.lastGeneration) && saved.lastGeneration > 0 ? { lastGeneration: saved.lastGeneration } : {}),
      ...(typeof saved?.lastObjectVersionId === "string" && saved.lastObjectVersionId ? { lastObjectVersionId: saved.lastObjectVersionId } : {}),
    };
    // 本机名称取操作系统 hostname，不再使用通用占位名；用户数据中的旧占位名自动升级。
    const hostName = os.hostname().replace(/\s+/g, " ").trim().slice(0, 80);
    if (hostName && this.data.preferences.deviceName !== hostName) { this.data.preferences.deviceName = hostName; await this.save(); }
    setSyncLanguage(resolveSyncLanguage(this.data.preferences.language));
    addIcon(SYNC_ICON_ID, SNAPVAULT_SYNC_ICON);
    this.addRibbonIcon(SYNC_ICON_ID, "SnapVault Sync", () => this.openSettings());
    this.addCommand({ id: "open-sync", name: msg("runtime.auto49"), callback: () => this.openSettings() });
    // 阿里云 OSS、S3 兼容存储与移动端共用纯 Web 控制器；桌面把三个同步源合并进同一个设置页。
    const ossController = mountMobileSync(this, { ribbon: false, registerTab: false, provider: "oss" });
    const s3Controller = mountMobileSync(this, { ribbon: false, registerTab: false, registerCommand: false, provider: "s3" });
    const selectedCloud = this.data.activeSource === "s3" ? s3Controller : this.data.activeSource === "oss" ? ossController : null;
    const selectedLanguage = selectedCloud?.state?.language; if (selectedLanguage && selectedLanguage !== this.data.preferences.language) { this.data.preferences.language = selectedLanguage; await this.save(); }
    const homeTab = new SyncHomeTab(this, ossController, s3Controller);
    this.homeTab = homeTab;
    ossController.settingsTab?.setHostRefresh(() => homeTab.display());
    s3Controller.settingsTab?.setHostRefresh(() => homeTab.display());
    this.addSettingTab(homeTab);
    // 上次手机同步若在应用文件阶段被系统终止，先回滚半应用事务；失败时保留目录并明确提示。
    try {
      const localRecovered = await LocalSyncTransaction.recoverPending(this.vaultRoot);
      const recovered = localRecovered + await MobileSyncTransaction.recoverPending(new ObsidianMobileVaultBackend(this.app.vault));
      if (recovered > 0) showSyncNotice(msg("startup.transactionsHandled", { count: recovered }), 8000);
    } catch (error) {
      showSyncNotice(msg("runtime.auto5", { p0: error instanceof Error ? error.message : String(error) }), 0);
    }
  }
  private openSettings(): void {
    (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting.open();
    (this.app as unknown as { setting: { openTabById(id: string): void } }).setting.openTabById(this.manifest.id);
  }
  openConflictCenter(): void {
    new MobileConflictCenterModal(this.app, this, () => {
      if (this.homeTab?.containerEl?.isConnected) this.homeTab.display();
    }).open();
  }
  async save(): Promise<void> { await this.saveData(this.data); }
  private setCode(code: string): void { this.app.secretStorage.setSecret(CODE_SECRET, code); }
  private async unlock(): Promise<{ code: string; key: Uint8Array; repo: EncryptedLocalRepository }> {
    if (!this.desktop) throw new Error(msg("runtime.auto6"));
    const repo = this.repo;
    const code = this.code;
    const storedKey = this.app.secretStorage.getSecret(LOCAL_DATA_KEY_SECRET);
    if (!repo || (!code && !storedKey)) throw new Error(msg("runtime.auto7"));
    let key = fromBase64(storedKey || "");
    if (key.byteLength !== 32 && code) {
      key = await unwrapVaultKey(code, await repo.readWrappedKey());
      try { this.app.secretStorage.setSecret(LOCAL_DATA_KEY_SECRET, toBase64(key)); } catch { /* The current session keeps the derived key in memory. */ }
    }
    if (key.byteLength !== 32) throw new Error(msg("runtime.auto7"));
    const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === this.data.deviceId)) throw new Error(msg("device.revoked"));
    return { code: code ?? "", key, repo };
  }
  async createLibrary(root: string): Promise<string> {
    if (!this.desktop) throw new Error(msg("runtime.auto8"));
    if (!root || !path.isAbsolute(root)) throw new Error(msg("runtime.auto9"));
    const resolved = path.resolve(root);
    const vault = path.resolve(this.vaultRoot);
    const rel = path.relative(vault, resolved);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) throw new Error(msg("runtime.auto10"));
    const code = generateSyncCode();
    const repo = new EncryptedLocalRepository(resolved, vaultIdForCode(code));
    await repo.initialize();
    const { dataKey, wrapped } = await createVaultKey(code);
    await repo.initializeWrappedKey(wrapped);
    const device = buildDeviceInfo({ deviceId: this.data.deviceId, name: this.data.preferences.deviceName, platform: "desktop", appVersion: this.manifest.version });
    await repo.putDevice(dataKey, device);
    this.setCode(code); this.resetScanCache(); this.app.secretStorage.setSecret(LOCAL_DATA_KEY_SECRET, toBase64(dataKey)); this.data.localVaultId = repo.vaultId; this.data.targetRoot = resolved; this.data.baseline = { entries: {} }; delete this.data.lastGeneration; delete this.data.lastObjectVersionId; await this.save();
    return code;
  }
  /** Emergency only: recover with the long-term recovery code when no authorized device is available. */
  async joinLibrary(root: string, input: string): Promise<void> {
    if (!root || !path.isAbsolute(root)) throw new Error(msg("runtime.auto11"));
    const code = normalizeSyncCode(input);
    const repo = new EncryptedLocalRepository(root, vaultIdForCode(code));
    const key = await unwrapVaultKey(code, await repo.readWrappedKey());
    const device = buildDeviceInfo({ deviceId: this.data.deviceId, name: this.data.preferences.deviceName, platform: "desktop", appVersion: this.manifest.version });
    await repo.putDevice(key, device);
    this.setCode(code); this.resetScanCache(); this.app.secretStorage.setSecret(LOCAL_DATA_KEY_SECRET, toBase64(key)); this.data.localVaultId = repo.vaultId; this.data.targetRoot = path.resolve(root); this.data.baseline = { entries: {} }; delete this.data.lastGeneration; delete this.data.lastObjectVersionId; await this.save();
  }
  /** Authorized local/NAS device: create a five-minute offer using the shared pairing protocol. */
  async startLocalPairing(): Promise<{ session: HostPairingSession; key: Uint8Array; client: LocalPairingStore }> { const { key, repo } = await this.unlock(); const client = new LocalPairingStore(repo.root); return { session: await createPairingOffer(client, repo.vaultId, new Date()), key, client }; }
  /** New local/NAS device joins with a short-lived code and an already authorized device's approval. */
  async joinLocalOneTime(root: string, input: string, signal?: AbortSignal): Promise<void> {
    if (!root || !path.isAbsolute(root)) throw new Error(msg("runtime.auto11"));
    const code = input.replace(/\s/g, ""); if (!/^\d{6}$/.test(code)) throw new Error(msg("pairing.invalidCode"));
    const store = new LocalPairingStore(path.resolve(root));
    const pending = await requestPairing(store, code, this.data.preferences.deviceName, "desktop", new Date());
    const deadline = Date.now() + 2 * 60 * 1000; let joined: { key: Uint8Array; vaultId: string; sid: string } | null = null;
    while (!joined) {
      signal?.throwIfAborted(); if (Date.now() > deadline) throw new Error(msg("pairing.timeout"));
      for (const request of pending.requests) { const offer = pending.offers.find((item) => item.sid === request.sid); if (!offer) continue; try { const key = await receivePairingKey(store, pending.secretKey, offer, request.rid); joined = { key, vaultId: offer.vaultId, sid: offer.sid }; break; } catch { /* waiting for approval or atomic response write */ } }
      if (!joined) await new Promise((resolve) => window.setTimeout(resolve, 500));
    }
    const repo = new EncryptedLocalRepository(path.resolve(root), joined.vaultId); const device = { ...buildDeviceInfo({ deviceId: this.data.deviceId, name: this.data.preferences.deviceName, platform: "desktop", appVersion: this.manifest.version }), pendingActivation: true };
    this.resetScanCache(); this.app.secretStorage.setSecret(CODE_SECRET, ""); this.app.secretStorage.setSecret(LOCAL_DATA_KEY_SECRET, toBase64(joined.key)); this.data.localVaultId = joined.vaultId; this.data.targetRoot = path.resolve(root); this.data.baseline = { entries: {} }; this.data.lastSuccessAt = undefined; this.data.history = []; delete this.data.lastGeneration; delete this.data.lastObjectVersionId; await this.save();
    try { await consumePairing(store, joined.sid); } catch { /* cleanup is best effort */ }
    await repo.putDevice(joined.key, device);
  }
  async preview(strategy: SyncStrategy): Promise<LocalSyncPreview> {
    const { key, repo } = await this.unlock();
    const scanCache = this.scanCacheFor(repo.vaultId);
    try {
      return await previewLocalSync({ vaultRoot: this.vaultRoot, repo, key, deviceId: this.data.deviceId, strategy, baseline: this.data.baseline, includeConfig: this.data.preferences.syncConfigFolder === true, filter: normalizeSyncFilterSettings(this.data.preferences.filter), scanCache, fileIndex: () => this.localFileIndex() });
    } finally { this.persistScanCache(repo.vaultId); }
  }
  async listDevices(): Promise<Array<{ deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string }>> { const { key, repo } = await this.unlock(); return (await repo.listDevices(key)).filter((device) => device.pendingActivation !== true && !device.revokedAt).map((device) => device.deviceId === this.data.deviceId ? { ...device, name: this.data.preferences.deviceName } : device); }
  async disconnectLocal(): Promise<void> { this.resetScanCache(); this.app.secretStorage.setSecret(CODE_SECRET, ""); this.app.secretStorage.setSecret(LOCAL_DATA_KEY_SECRET, ""); this.data.targetRoot = ""; delete this.data.localVaultId; this.data.baseline = { entries: {} }; delete this.data.lastSuccessAt; this.data.history = []; delete this.data.lastGeneration; delete this.data.lastObjectVersionId; await this.save(); }
  async analyzeFilter(settings: SyncFilterSettings, includeConfig = this.data.preferences.syncConfigFolder === true): Promise<SyncFilterAnalysis> { return analyzeSyncFilterCandidates(await collectSyncVaultCandidates(this.vaultRoot), normalizeSyncFilterSettings(settings), includeConfig); }
  async checkLocalAuthorization(): Promise<boolean> { try { await this.unlock(); return true; } catch (error) { if (error instanceof Error && error.message === msg("device.revoked")) return false; throw error; } }
  async libraryVersionInfo(): Promise<{ generation?: number }> {
    const { key, repo } = await this.unlock();
    const head = await repo.readMainHead(key);
    return head ? { generation: head.generation } : {};
  }
  async removeDevice(deviceId: string): Promise<void> { if (deviceId === this.data.deviceId) throw new Error(msg("devices.removeFailed")); const { key, repo } = await this.unlock(); await repo.removeDevice(key, deviceId); }
  async clearCache(): Promise<number> { const { key, repo } = await this.unlock(); return repo.purgeOrphanObjects(key); }
  async sync(strategy: SyncStrategy, showResultModal = true): Promise<void> {
    if (this.syncing || isSyncActivityActive()) throw userError("sync.alreadyRunning");
    this.syncing = true; this.abort = new AbortController();
    const releaseActivity = beginSyncActivity();
    const controller = this.abort; let revoked = false; let currentDevice: SyncDeviceInfo | undefined; let scanVaultId: string | undefined;
    // 与 Backup 的操作习惯一致：同步中显示持续提示，并提供明确的取消入口。
    const progress = showSyncNotice(msg("runtime.auto13"), 0);
    const cancelButton = progress.messageEl.createEl("button", { text: msg("runtime.auto14") });
    const updateProgress = createSyncProgressView(progress.messageEl);
    startLiveSyncProgress();
    let completed = false;
    cancelButton.onclick = () => { cancelButton.disabled = true; cancelButton.textContent = msg("runtime.auto15"); progress.messageEl.createEl("div", { text: msg("runtime.auto16") }); this.cancelSync(); };
    try {
      try { await this.uploadCheckpoints.purgeExpired(UPLOAD_SESSION_TTL_MS); } catch { /* Resume metadata is best effort. */ }
      const { key, repo } = await this.unlock();
      scanVaultId = repo.vaultId; const scanCache = this.scanCacheFor(repo.vaultId);
      const guard = async (): Promise<void> => { const devices = await repo.listDevices(key); const current = devices.find((item) => item.deviceId === this.data.deviceId); if (!current) { revoked = true; controller.abort(); throw new Error(msg("device.revoked")); } currentDevice = current; };
      const result = await executeLocalSync({ vaultRoot: this.vaultRoot, repo, key, deviceId: this.data.deviceId, strategy, baseline: this.data.baseline, includeConfig: this.data.preferences.syncConfigFolder === true, filter: normalizeSyncFilterSettings(this.data.preferences.filter), signal: controller.signal, assertCommitAllowed: guard, onProgress: (value) => { updateProgress(value); updateLiveSyncProgress(value); },
        recycleOriginal: async (relativePath) => { const file = this.app.vault.getAbstractFileByPath(relativePath); if (file instanceof TFile) await this.app.vault.trash(file, true); },
        mergeBaseStore: new VaultMergeBaseStore(new ObsidianMobileVaultBackend(this.app.vault)), scanCache, fileIndex: () => this.localFileIndex() });
      completed = true;
      for (const copy of result.conflictCopies) this.knownLocalConflicts.add(copy);
      const now = new Date();
      this.data.baseline = { entries: result.baselineEntries };
      this.data.history = appendSyncHistory(this.data.history, { at: now.toISOString(), strategy, status: "success", deviceName: this.data.preferences.deviceName, upload: result.plan.counts.upload, download: result.plan.counts.download, deletedLocal: result.plan.counts["delete-local"], deletedRemote: result.plan.counts["delete-remote"], conflicts: result.conflictCopies.length });
      this.data.lastSuccessAt = now.toISOString(); this.data.lastGeneration = result.manifest.generation; delete this.data.lastObjectVersionId; await this.save();
      try { if (!revoked && currentDevice) await repo.putDevice(key, { ...currentDevice, name: this.data.preferences.deviceName, lastSeenAt: now.toISOString(), appVersion: this.manifest.version, activatedAt: currentDevice.activatedAt ?? now.toISOString(), pendingActivation: false }); } catch { /* main head is already committed; presence refresh is best-effort */ }
      // 未开启确认时结果也只通过右上角 Notice 告知，不弹任何结果模态框。
      if (showResultModal) new SyncResultModal(this.app, result.plan.counts, result.conflictCopies.length, () => new RecoveryModal(this).open(), () => this.openConflictCenter()).open();
      else showSyncNotice(msg("sync.completed", { uploaded: result.plan.counts.upload, downloaded: result.plan.counts.download, deletedLocal: result.plan.counts["delete-local"], deletedRemote: result.plan.counts["delete-remote"], conflicts: result.conflictCopies.length }), 8000);
    } catch (error) {
      if (revoked) { this.data.history = appendSyncHistory(this.data.history, { at: new Date().toISOString(), strategy, status: "failed", deviceName: this.data.preferences.deviceName, error: msg("device.revoked") }); try { await this.save(); } catch { /* 保留原始授权错误 */ } throw new Error(msg("device.revoked")); }
      const uncertain = error instanceof SyncUserError && error.code === "commit.uncertain";
      const cancelled = controller.signal.aborted === true && !uncertain;
      this.data.history = appendSyncHistory(this.data.history, { at: new Date().toISOString(), strategy, status: cancelled ? "cancelled" : "failed", deviceName: this.data.preferences.deviceName, ...(cancelled ? {} : { error: error instanceof Error ? error.message : String(error) }) });
      try { await this.save(); } catch { /* 历史写入失败不能覆盖原始同步错误 */ }
      // 用户取消以可理解的提示返回；若回滚本身失败，底层会保留 journal 并抛出真实错误，不能掩盖。
      if (this.abort.signal.aborted && error instanceof DOMException && error.name === "AbortError") throw new Error(msg("runtime.auto18"));
      throw error;
    } finally { if (scanVaultId) this.persistScanCache(scanVaultId); endLiveSyncProgress(completed); hideSyncProgressNotice(progress); this.syncing = false; this.abort = undefined; releaseActivity(); }
  }
  cancelSync(): void { this.abort?.abort(); }
  async listRecovery(): Promise<RecoverySummary[]> {
    const { key, repo } = await this.unlock();
    return new EncryptedRecoveryStore(repo.root, repo.namespaceDir, repo.vaultId).list(key);
  }
  /**
   * 恢复到原路径；若原路径已被占用，必须由用户确认使用改名副本，绝不覆盖当前笔记。
   */
  async restoreRecovery(id: string, asCopy: boolean): Promise<string> {
    const { key, repo } = await this.unlock();
    const store = new EncryptedRecoveryStore(repo.root, repo.namespaceDir, repo.vaultId, { largeFileChunking: this.data.preferences.largeFileChunking === true });
    const item = await store.readData(key, id);
    let target = item.originalPath;
    try { await fs.stat(path.join(this.vaultRoot, ...target.split("/"))); if (!asCopy) throw new Error(msg("runtime.auto19")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (asCopy) {
      const extension = path.posix.extname(target); const dir = path.posix.dirname(target); const stem = path.posix.basename(target).slice(0, -extension.length || undefined);
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
      target = `${dir === "." ? "" : dir + "/"}${stem}.recovered-${stamp}${extension}`;
      let n = 2; while (await fs.stat(path.join(this.vaultRoot, ...target.split("/"))).then(() => true, () => false)) { target = `${dir === "." ? "" : dir + "/"}${stem}.recovered-${stamp}-${n++}${extension}`; }
    }
    await writeFileAtomic(path.join(this.vaultRoot, ...target.split("/")), fromBase64(item.dataBase64));
    await store.remove(key, id);
    return target;
  }
  private localConflictDismissKey(): string { return `snapvault-sync-dismissed-conflicts:local:${this.data.localVaultId ?? "none"}`; }
  private dismissedLocalConflicts(): Record<string, number> {
    try { const value = JSON.parse(window.localStorage.getItem(this.localConflictDismissKey()) || "{}") as Record<string, number>; return value && typeof value === "object" ? value : {}; }
    catch { return {}; }
  }
  /** “保留两份”只在本机隐藏当前副本版本；副本再次被修改后会重新进入列表。 */
  async keepBothConflict(copyPath: string): Promise<void> {
    try {
      const stat = await this.app.vault.adapter.stat(copyPath); if (!stat) return;
      const dismissed = this.dismissedLocalConflicts(); dismissed[copyPath] = stat.mtime;
      window.localStorage.setItem(this.localConflictDismissKey(), JSON.stringify(dismissed));
    } catch { /* Storage may be unavailable; keeping both still leaves both files on disk. */ }
  }
  /** 用实际适配器扫描，而不是可能滞后的 TFile 索引；同步事务直接写文件后仍能立刻列出副本。 */
  private async localConflictPaths(): Promise<string[]> {
    const scanned: string[] = []; const adapter = this.app.vault.adapter;
    const walk = async (directory: string): Promise<void> => {
      let listing; try { listing = await adapter.list(directory); } catch { return; }
      for (const file of listing.files) scanned.push(file);
      for (const folder of listing.folders) await walk(folder);
    };
    await walk("");
    return collectConflictCandidates(scanned, this.knownLocalConflicts);
  }
  async listConflicts(): Promise<MobileConflictItem[]> {
    const result: MobileConflictItem[] = []; const dismissed = this.dismissedLocalConflicts(); const adapter = this.app.vault.adapter;
    for (const copy of await this.localConflictPaths()) {
      const original = originalPathFromConflict(copy); if (!original) continue;
      if (!(await adapter.exists(copy)) || !(await adapter.exists(original))) continue;
      const stat = await adapter.stat(copy); const originalStat = await adapter.stat(original);
      if (!stat || !originalStat || (dismissed[copy] ?? -1) >= stat.mtime) continue;
      result.push({ original, copy, text: isMergeableTextConflict(original), originalSize: originalStat.size, copySize: stat.size, copyMtime: stat.mtime, originalMtime: originalStat.mtime });
    }
    return result.sort((a, b) => a.original.localeCompare(b.original));
  }
  async readConflict(original: string, copy: string): Promise<{ originalText: string; copyText: string }> {
    const adapter = this.app.vault.adapter;
    if (!isMergeableTextConflict(original) || !(await adapter.exists(original)) || !(await adapter.exists(copy))) throw new Error(msg("merge.conflictChanged"));
    const decoder = new TextDecoder();
    return { originalText: decoder.decode(await adapter.readBinary(original)), copyText: decoder.decode(await adapter.readBinary(copy)) };
  }
  private async replaceLocalConflictFile(path: string, data: string | Uint8Array): Promise<void> {
    const adapter = this.app.vault.adapter; const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) {
      if (typeof data === "string") await this.app.vault.modify(file, data);
      else { const copy = data.slice(); await this.app.vault.modifyBinary(file, copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer); }
      return;
    }
    if (typeof data === "string") await adapter.write(path, data);
    else { const copy = data.slice(); await adapter.writeBinary(path, copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer); }
  }
  private async removeLocalConflictFile(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) await this.app.vault.delete(file); else await this.app.vault.adapter.remove(path);
  }
  /**
   * 桌面本地/NAS 的冲突处理与移动端共用同一套界面语义：
   * 选本地/远端/合并/保留两份；覆盖或丢弃前先把旧内容写入 7 天恢复区。
   */
  async resolveConflict(original: string, copy: string, action: "local" | "remote" | "merge" | "keep", mergedText?: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(original)) || !(await adapter.exists(copy))) throw new Error(msg("merge.conflictChanged"));
    if (action === "keep") return;
    const { key, repo } = await this.unlock(); const now = new Date();
    const store = new EncryptedRecoveryStore(repo.root, repo.namespaceDir, repo.vaultId, { largeFileChunking: this.data.preferences.largeFileChunking === true });
    const archive = async (path: string, reason: RecoveryReason): Promise<void> => {
      const data = new Uint8Array(await adapter.readBinary(path));
      await store.put(key, { originalPath: path, reason, deviceId: this.data.deviceId, data, now });
    };
    if (action === "local") {
      await archive(copy, "conflict-discarded"); await this.removeLocalConflictFile(copy); this.knownLocalConflicts.delete(copy); return;
    }
    if (action === "remote") {
      await archive(original, "overwritten");
      const data = new Uint8Array(await adapter.readBinary(copy));
      await this.replaceLocalConflictFile(original, data); await this.removeLocalConflictFile(copy); this.knownLocalConflicts.delete(copy); return;
    }
    if (!isMergeableTextConflict(original) || typeof mergedText !== "string") throw new Error(msg("merge.textOnly"));
    await archive(original, "merged"); await archive(copy, "conflict-discarded");
    await this.replaceLocalConflictFile(original, mergedText); await this.removeLocalConflictFile(copy); this.knownLocalConflicts.delete(copy);
  }
}

class SyncHomeTab extends PluginSettingTab {
  constructor(private readonly plugin: SnapVaultSyncPlugin, private readonly oss: MobileSyncController, private readonly s3: MobileSyncController) { super(plugin.app, plugin); }
  private root!: HTMLElement;
  private preparing = false;
  private activeSource(): SyncSourceId { const chosen = this.plugin.data.activeSource; if (chosen === "local" || chosen === "oss" || chosen === "s3") return chosen; if (this.oss.state?.oss) return "oss"; if (this.s3.state?.oss) return "s3"; return "local"; }
  display(): void {
    decorateSyncSettingsNav(this.containerEl.ownerDocument);
    const { containerEl } = this; containerEl.empty(); containerEl.addClass("snapvault-sync-view");
    const source = this.activeSource();
    const globalLanguage = this.plugin.data.preferences.language === "zh" || this.plugin.data.preferences.language === "en" ? this.plugin.data.preferences.language : "auto";
    setSyncLanguage(resolveSyncLanguage(globalLanguage));
    const topControls = containerEl.createDiv({ cls: "snapvault-sync-top-controls" });
    const globalTools = topControls.createDiv({ cls: "snapvault-sync-global-tools" }); renderLanguagePicker(globalTools, globalLanguage, async (value) => { if (isSyncActivityActive()) return; this.plugin.data.preferences.language = value; setSyncLanguage(resolveSyncLanguage(value)); for (const controller of [this.oss, this.s3]) { const state = controller.state; if (state) { state.language = value; controller.saveState(state); } } await this.plugin.save(); this.display(); });
    const sourceGroup = topControls.createDiv({ cls: "snapvault-sync-source-select-group" }); sourceGroup.createEl("label", { text: msg("source.title") }); const sourceSelect = sourceGroup.createEl("select", { cls: "dropdown snapvault-sync-source-select" });
    for (const item of [{ id: "local", label: msg("source.local"), configured: this.plugin.hasLocalLibrary }, { id: "oss", label: msg("source.oss"), configured: !!this.oss.state?.oss }, { id: "s3", label: msg("source.s3"), configured: !!this.s3.state?.oss }] as const) { const option = sourceSelect.createEl("option", { value: item.id, text: `${item.label} · ${msg(item.configured ? "source.configured" : "source.notConfigured")}` }); option.selected = source === item.id; }
    sourceSelect.onchange = async () => { if (isSyncActivityActive()) { sourceSelect.value = source; return; } const next: SyncSourceId = sourceSelect.value === "oss" ? "oss" : sourceSelect.value === "s3" ? "s3" : "local"; if (next === source) return; this.plugin.data.activeSource = next; await this.plugin.save(); this.display(); };
    this.root = containerEl.createDiv();
    const sponsor = containerEl.createDiv({ cls: "snapvault-sync-sponsor-wrap" }); renderSponsorCard(sponsor, this.plugin.manifest);
    const cloudController = source === "oss" ? this.oss : source === "s3" ? this.s3 : null;
    if (cloudController?.settingsTab) { cloudController.settingsTab.renderInto(this.root, () => this.activeSource() === source); lockSyncControls(containerEl); return; }
    void this.render().then(() => { localizeSyncDom(this.containerEl); lockSyncControls(containerEl); }).catch((error) => this.error(error));
  }
  private error(error: unknown): void {
    this.root.createDiv({ cls: "sv-danger", text: error instanceof Error ? error.message : String(error) });
  }
  private async render(): Promise<void> {
    this.root.empty();
    const intro = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-intro" });
    const brandRow = intro.createDiv({ cls: "snapvault-sync-brand-row" }); brandRow.createDiv({ cls: "snapvault-sync-brand-mark", text: "↻" }); const brandCopy = brandRow.createDiv({ cls: "snapvault-sync-brand-copy" }); const titleLine = brandCopy.createDiv({ cls: "snapvault-sync-title-line" }); createSectionHeading(titleLine, "SnapVault Sync", "snapvault-sync-brand-heading"); titleLine.createDiv({ cls: "snapvault-sync-version", text: msg("hero.version", { version: this.plugin.manifest.version }) }); titleLine.createDiv({ cls: "snapvault-sync-source-badge", text: msg(this.activeSource() === "oss" ? "source.oss" : this.activeSource() === "s3" ? "source.s3" : "source.local") }); brandCopy.createEl("p", { cls: "snapvault-sync-product-intro", text: msg("hero.productIntro") }); brandCopy.createEl("p", { cls: "snapvault-sync-family-hint", text: msg("hero.familyHint") });
    const connected = this.plugin.hasLocalLibrary;
    if (!connected) { this.renderSetup(); return; } const authLoader = this.root.createDiv({ cls: "snapvault-sync-page-loading" }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-label", text: msg("page.checkingAccess") }); authLoader.createDiv({ cls: "snapvault-sync-page-loading-track" }).createDiv({ cls: "snapvault-sync-page-loading-bar" }); const authorized = await this.plugin.checkLocalAuthorization(); authLoader.remove(); if (!authorized) { this.renderLocalRevoked(); return; }
    let versionInfo: { generation?: number } = { generation: this.plugin.data.lastGeneration };
    try { const fresh = await this.plugin.libraryVersionInfo(); if (fresh.generation !== undefined) versionInfo = fresh; } catch { /* Keep the last known version when the optional status read fails. */ }
    const status = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); createSectionHeading(status, msg("zone.status"), "snapvault-sync-zone-title");
    renderSyncHero(status, { target: msg("hero.local"), targetDetail: msg("runtime.auto24", { p0: this.plugin.data.targetRoot }), deviceName: this.plugin.data.preferences.deviceName, lastSuccessAt: this.plugin.data.lastSuccessAt, ...versionInfo });
    mountInlineSyncProgress(status);
    const pendingConflicts = await this.plugin.listConflicts();
    if (pendingConflicts.length > 0) {
      const warning = status.createDiv({ cls: "snapvault-sync-conflict-alert" });
      warning.createSpan({ cls: "snapvault-sync-conflict-alert-text", text: msg("conflict.pending", { count: pendingConflicts.length }) });
      const handle = warning.createEl("button", { cls: "mod-warning", text: msg("result.resolveConflicts") });
      handle.onclick = () => this.plugin.openConflictCenter();
    }
    const actionArea = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(actionArea, msg("zone.action"), "snapvault-sync-zone-title");
    renderOperationPanel(actionArea, { strategy: this.plugin.data.preferences.strategy, onStrategy: async (next) => { this.plugin.data.preferences.strategy = next; await this.plugin.save(); }, onSync: () => { void this.triggerSync(); }, onBackgroundSync: () => { void this.triggerSync(true); } });
    const config = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); createSectionHeading(config, msg("zone.config"), "snapvault-sync-zone-title");
    new Setting(config).addButton((b) => b.setButtonText(msg("runtime.auto121")).setWarning().onClick(() => {
      new DisconnectConfirmModal(this.app, {
        source: msg("hero.local"), target: this.plugin.data.targetRoot,
        canConfirm: () => !this.preparing,
        onConfirm: async () => { await this.plugin.disconnectLocal(); this.display(); },
      }).open();
    }));
    new Setting(config).setName(msg("filterUi.open")).setDesc(msg("filterUi.openDesc")).addButton((b) => b.setButtonText(msg("filterUi.openButton")).onClick(() => { new SyncFilterModal({ app: this.plugin.app, initial: normalizeSyncFilterSettings(this.plugin.data.preferences.filter), includeConfig: this.plugin.data.preferences.syncConfigFolder === true, analyze: (settings, includeConfig) => this.plugin.analyzeFilter(settings, includeConfig), onSave: async (settings, includeConfig) => { this.plugin.data.preferences.filter = settings; this.plugin.data.preferences.syncConfigFolder = includeConfig; await this.plugin.save(); this.display(); } }).open(); }));
    new Setting(config).setName(msg("runtime.auto55")).setDesc(msg("runtime.auto56")).addToggle((t) => t.setValue(this.plugin.data.preferences.confirmBeforeEverySync).onChange(async (v) => { this.plugin.data.preferences.confirmBeforeEverySync = v; await this.plugin.save(); }));
    new Setting(config).setName(msg("pref.chunkingTitle")).setDesc(msg("pref.chunkingDesc")).addToggle((t) => t.setValue(this.plugin.data.preferences.largeFileChunking === true).onChange(async (v) => { this.plugin.data.preferences.largeFileChunking = v; await this.plugin.save(); }));
    new Setting(config).setName(msg("runtime.auto57")).setDesc(msg("runtime.auto58")).addButton((b) => b.setButtonText(msg("runtime.auto59")).onClick(() => { new RecoveryModal(this.plugin).open(); }));
    new Setting(config).setName(msg("history.open")).setDesc(msg("history.desc")).addButton((b) => b.setButtonText(msg("history.open")).onClick(() => { new SyncHistoryModal(this.app, this.plugin.data.history ?? []).open(); }));
    new Setting(config).setName(msg("cache.title")).setDesc(msg("cache.desc")).addButton((b) => b.setButtonText(msg("cache.button")).onClick(() => { new CacheCleanupModal(this.app, () => this.plugin.clearCache()).open(); }));
    new Setting(config).setName(msg("conflict.open")).setDesc(msg("conflict.desc")).addButton((b) => b.setButtonText(msg("conflict.open")).onClick(() => this.plugin.openConflictCenter()));
    renderDeviceDisclosure(config, () => this.plugin.listDevices().catch((error) => { if (error instanceof Error && error.message === msg("device.revoked")) { this.display(); return []; } throw error; }), this.plugin.data.deviceId, () => { new HostPairingModal(this.app, { startPairing: () => this.plugin.startLocalPairing() }, () => this.display()).open(); }, async (deviceId) => { try { await this.plugin.removeDevice(deviceId); } catch (error) { if (error instanceof Error && error.message === msg("device.revoked")) { this.display(); return; } throw error; } });
  }
  private async triggerSync(background = false): Promise<void> {
    if (this.preparing || isSyncActivityActive()) { if (isSyncActivityActive()) showSyncNotice(syncErrorMessage("sync.alreadyRunning"), 7000); return; }
    this.preparing = true; let keepBusy = false;
    try {
      showLiveSyncMessage(msg("sync.checking"));
      const strategy = this.plugin.data.preferences.strategy;
      const preview = await this.plugin.preview(strategy);
      if (preview.plan.actions.length === 0) { showLiveSyncMessage(msg("sync.upToDate")); showSyncNotice(msg("runtime.auto26"), 6000); return; }
      const dangerous = requiresSafetyConfirmation(strategy, preview.plan.actions.some((action) => action.kind === "delete-local" || action.kind === "delete-remote" || action.kind === "conflict"), preview.plan.requiresLargeChangeConfirmation);
      if (!this.plugin.data.preferences.confirmBeforeEverySync && !dangerous) { await this.run(strategy, false); return; }
      showLiveSyncMessage(""); keepBusy = true;
      new SyncPreviewModal(this.plugin, strategy, preview, async () => { this.preparing = false; await this.run(strategy, !background); }, () => { this.preparing = false; }).open();
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (text === msg("device.revoked")) { showLiveSyncMessage(""); this.display(); return; }
      showLiveSyncMessage(text, "error"); showSyncNotice(text, 9000);
    } finally { if (!keepBusy) this.preparing = false; }
  }
  private renderSetup(): void {
    createSectionHeading(this.root, msg("local.setupTitle"), "snapvault-sync-plain-heading");
    let target = "";
    new Setting(this.root).setName(msg("local.repositoryPath")).setDesc(msg("local.repositoryPathDesc")).addText((t) => t.setPlaceholder(msg("runtime.auto27")).onChange((v) => { target = v.trim(); }));
    new Setting(this.root).setName(msg("local.createTitle")).setDesc(msg("local.createDesc")).addButton((b) => b.setButtonText(msg("runtime.auto67")).setCta().onClick(async () => { try { const code = await this.plugin.createLibrary(target); showSyncNotice(msg("local.createdEmergency", { code }), 0); this.display(); new SyncCodeModal(this.app, code).open(); } catch (error) { this.error(error); } }));
    createSectionHeading(this.root, msg("local.joinTitle"), "snapvault-sync-plain-heading");
    let oneTime = "";
    new Setting(this.root).setName(msg("local.oneTimeLabel")).setDesc(msg("local.oneTimeDesc")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((v) => { oneTime = v.replace(/\s/g, "").slice(0, 6); }); }).addButton((b) => b.setButtonText(msg("pairing.joinOneTime")).setCta().onClick(async () => { b.setDisabled(true); const notice = showSyncNotice(msg("local.waitingApproval"), 0); try { await this.plugin.joinLocalOneTime(target, oneTime); notice.hide(); showSyncNotice(msg("pairing.success"), 9000); this.display(); } catch (error) { notice.hide(); b.setDisabled(false); this.error(error); } }));
    const emergency = this.root.createEl("details", { cls: "snapvault-sync-emergency-recovery" }); emergency.createEl("summary", { text: msg("pairing.emergencySummary") }); let recovery = "";
    new Setting(emergency).setName(msg("pairing.recoveryLabel")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((v) => { recovery = v; })).addButton((b) => b.setButtonText(msg("pairing.recoveryAction")).onClick(async () => { try { await this.plugin.joinLibrary(target, recovery); showSyncNotice(msg("runtime.auto29")); this.display(); } catch (error) { this.error(error); } }));
  }
  private renderLocalRevoked(): void { const state = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status is-revoked" }); createSectionHeading(state, msg("zone.status"), "snapvault-sync-zone-title"); const box = state.createDiv({ cls: "snapvault-sync-revoked-card" }); box.createEl("strong", { text: msg("revoked.title") }); box.createEl("p", { text: msg("local.revokedDesc") }); const action = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); createSectionHeading(action, msg("zone.action"), "snapvault-sync-zone-title"); let code = ""; new Setting(action).setName(msg("local.oneTimeLabel")).addText((t) => { t.inputEl.inputMode = "numeric"; t.setPlaceholder("000000").onChange((v) => { code = v.replace(/\s/g, "").slice(0, 6); }); }).addButton((b) => b.setButtonText(msg("revoked.rejoin")).setCta().onClick(async () => { b.setDisabled(true); const notice = showSyncNotice(msg("local.waitingApproval"), 0); try { await this.plugin.joinLocalOneTime(this.plugin.data.targetRoot, code); notice.hide(); showSyncNotice(msg("pairing.success"), 9000); this.display(); } catch (error) { notice.hide(); b.setDisabled(false); this.error(error); } })); }
  private async run(strategy: SyncStrategy, showResultModal = true): Promise<void> { showSyncNotice(msg("runtime.auto31"), 3000); await this.plugin.sync(strategy, showResultModal); if (this.root.isConnected) void this.render().catch(() => {}); }
}

class RecoveryModal extends Modal {
  constructor(private readonly plugin: SnapVaultSyncPlugin) { super(plugin.app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto73")); void this.render().then(() => localizeSyncDom(this.contentEl)).catch((error) => this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) })); }
  private async render(): Promise<void> {
    this.contentEl.empty(); const items = await this.plugin.listRecovery();
      this.contentEl.createEl("p", { cls: "snapvault-sync-recovery-intro", text: msg("runtime.auto32", { p0: items.length }) });
    if (!items.length) { this.contentEl.createEl("p", { cls: "snapvault-sync-recovery-empty", text: msg("runtime.auto74") }); return; }
    for (const item of items) {
      const expires = new Date(Date.parse(item.deletedAt) + RECOVERY_RETENTION_MS).toLocaleString();
      const card = this.contentEl.createDiv({ cls: "snapvault-sync-recovery-card" });
      card.createEl("strong", { text: item.originalPath });
      card.createEl("div", { text: msg("runtime.auto33", { p0: item.reason, p1: item.size, p2: expires }) });
      new Setting(card).addButton((b) => b.setButtonText(msg("runtime.auto75")).onClick(async () => { try { const target = await this.plugin.restoreRecovery(item.id, false); showSyncNotice(msg("runtime.auto34", { p0: target })); this.render(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } })).addButton((b) => b.setButtonText(msg("runtime.auto76")).onClick(async () => { try { const target = await this.plugin.restoreRecovery(item.id, true); showSyncNotice(msg("runtime.auto35", { p0: target })); this.render(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } }));
    }
  }
}

class SyncPreviewModal extends Modal {
  private confirmed = false;
  constructor(plugin: SnapVaultSyncPlugin, private readonly strategy: SyncStrategy, private readonly preview: LocalSyncPreview, private readonly onConfirm: () => Promise<void>, private readonly onCancel?: () => void) { super(plugin.app); }
  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-preview-modal"); this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto89"));
    const danger = this.preview.plan.actions.filter((a) => a.kind === "delete-local" || a.kind === "delete-remote");
    renderPreviewAnalysis(this.contentEl, this.preview.plan, STRATEGY_LABEL(this.strategy));
    if (!this.preview.plan.actions.length) { this.contentEl.createEl("p", { text: msg("runtime.auto42") }); return; }
    let acknowledged = !danger.length;
    if (danger.length) new Setting(this.contentEl).setName(msg("runtime.auto92")).addToggle((t) => t.onChange((v) => { acknowledged = v; }));
    let largeAcknowledged = !this.preview.plan.requiresLargeChangeConfirmation;
    if (!largeAcknowledged) new Setting(this.contentEl).setName(msg("runtime.auto43")).addToggle((t) => t.onChange((v) => { largeAcknowledged = v; }));
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("runtime.auto93")).onClick(() => this.close())).addButton((b) => b.setButtonText(msg("runtime.auto94")).setCta().onClick(async () => {
      if (!acknowledged || !largeAcknowledged) { showSyncNotice(msg("runtime.auto44")); return; }
      this.confirmed = true; this.close(); try { await this.onConfirm(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); }
    }));
    localizeSyncDom(this.contentEl);
  }
  onClose(): void { if (!this.confirmed) this.onCancel?.(); }
}
