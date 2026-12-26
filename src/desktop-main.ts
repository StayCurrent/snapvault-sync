import { msg } from "./i18n"
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import { Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile, addIcon } from "obsidian";
import { EncryptedLocalRepository } from "./core/encrypted-local-repo";
import { createVaultKey, fromBase64, generateSyncCode, normalizeSyncCode, unwrapVaultKey, vaultIdForCode } from "./core/sync-code";
import { executeLocalSync, previewLocalSync, type LocalSyncPreview } from "./core/local-sync-executor";
import type { SyncBaseline, SyncStrategy } from "./core/sync-plan";
import { defaultSyncPreferences, normalizeSyncPreferences, type SyncPreferences } from "./core/sync-preferences";
import { buildDeviceInfo } from "./core/device-identity";
import { SNAPVAULT_SYNC_ICON, SYNC_ICON_ID } from "./ui/brand";
import { EncryptedRecoveryStore, RECOVERY_RETENTION_MS, type RecoverySummary } from "./core/recovery-store";
import { writeFileAtomic } from "./core/vault-fs";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { localizeSyncDom, resolveSyncLanguage, setSyncLanguage } from "./i18n";
import { mountMobileSync, type MobileSyncController } from "./ui/mobile-sync-app";
import { formatSyncProgress } from "./ui/sync-progress-format";
import { renderDeviceDisclosure } from "./ui/device-disclosure";
import { SyncCodeModal } from "./ui/sync-code-qr";
import { SyncResultModal } from "./ui/sync-result-modal";
import { renderSyncHero } from "./ui/sync-hero";
import { CacheCleanupModal } from "./ui/cache-cleanup-modal";
import { showSyncNotice } from "./ui/sync-notice";
import { appendSyncHistory, type SyncHistoryEntry } from "./core/sync-history";
import { renderOperationPanel } from "./ui/strategy-guide";
import { renderLanguagePicker } from "./ui/language-picker";
import { renderSponsorCard } from "./ui/sponsor-card";
import { SyncHistoryModal } from "./ui/sync-history-modal";

interface StoredData {
  version: 1;
  preferences: SyncPreferences;
  deviceId: string;
  targetRoot: string;
  baseline: SyncBaseline;
  lastSuccessAt?: string;
  history?: SyncHistoryEntry[];
  activeSource?: "local" | "oss";
}
const CODE_SECRET = "snapvault-sync-code";
const STRATEGY_LABEL = (strategy: SyncStrategy): string => strategy === "bidirectional" ? msg("strategy.bidirectional") : strategy === "local-to-remote" ? msg("strategy.localToRemote") : msg("strategy.remoteToLocal");

/** SnapVault Sync 0.1.0 桌面本地/NAS 手动同步界面。OSS/移动端适配仍在后续里程碑。 */
export default class SnapVaultSyncPlugin extends Plugin {
  data!: StoredData;
  private syncing = false;
  private abort?: AbortController;

  get desktop(): boolean { return Platform.isDesktopApp; }
  get code(): string | null { return this.app.secretStorage.getSecret(CODE_SECRET) || null; }
  get repo(): EncryptedLocalRepository | null {
    if (!this.code || !this.data.targetRoot || !path.isAbsolute(this.data.targetRoot)) return null;
    return new EncryptedLocalRepository(this.data.targetRoot, vaultIdForCode(this.code));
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
    };
    // 本机名称取操作系统 hostname，不再使用通用占位名；用户数据中的旧占位名自动升级。
    const hostName = os.hostname().replace(/\s+/g, " ").trim().slice(0, 80);
    if (hostName && this.data.preferences.deviceName !== hostName) { this.data.preferences.deviceName = hostName; await this.save(); }
    setSyncLanguage(resolveSyncLanguage(this.data.preferences.language));
    addIcon(SYNC_ICON_ID, SNAPVAULT_SYNC_ICON);
    this.addRibbonIcon(SYNC_ICON_ID, "SnapVault Sync", () => this.openSettings());
    this.addCommand({ id: "open-sync", name: msg("runtime.auto49"), callback: () => this.openSettings() });
    // 阿里云 OSS 与移动端共用纯 Web 控制器；桌面合并进同一个设置页，由同步源选择器切换。
    const ossController = mountMobileSync(this, { ribbon: false, registerTab: false });
    if (this.data.activeSource === "oss") { const ossLanguage = ossController.state?.language; if (ossLanguage && ossLanguage !== this.data.preferences.language) { this.data.preferences.language = ossLanguage; await this.save(); } }
    const homeTab = new SyncHomeTab(this, ossController); ossController.settingsTab?.setHostRefresh(() => homeTab.display());
    this.addSettingTab(homeTab);
    // 上次手机同步若在应用文件阶段被系统终止，先回滚半应用事务；失败时保留目录并明确提示。
    try {
      const recovered = await MobileSyncTransaction.recoverPending(new ObsidianMobileVaultBackend(this.app.vault));
      if (recovered > 0) showSyncNotice(msg("runtime.auto4", { p0: recovered }), 8000);
    } catch (error) {
      showSyncNotice(msg("runtime.auto5", { p0: error instanceof Error ? error.message : String(error) }), 0);
    }
  }
  private openSettings(): void {
    (this.app as unknown as { setting: { open(): void; openTabById(id: string): void } }).setting.open();
    (this.app as unknown as { setting: { openTabById(id: string): void } }).setting.openTabById(this.manifest.id);
  }
  async save(): Promise<void> { await this.saveData(this.data); }
  private setCode(code: string): void { this.app.secretStorage.setSecret(CODE_SECRET, code); }
  private async unlock(): Promise<{ code: string; key: Uint8Array; repo: EncryptedLocalRepository }> {
    if (!this.desktop) throw new Error(msg("runtime.auto6"));
    const code = this.code;
    const repo = this.repo;
    if (!code || !repo) throw new Error(msg("runtime.auto7"));
    const key = await unwrapVaultKey(code, await repo.readWrappedKey());
    const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === this.data.deviceId)) throw new Error(msg("device.revoked"));
    return { code, key, repo };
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
    this.setCode(code); this.data.targetRoot = resolved; this.data.baseline = { entries: {} }; await this.save();
    return code;
  }
  async joinLibrary(root: string, input: string): Promise<void> {
    if (!root || !path.isAbsolute(root)) throw new Error(msg("runtime.auto11"));
    const code = normalizeSyncCode(input);
    const repo = new EncryptedLocalRepository(root, vaultIdForCode(code));
    const key = await unwrapVaultKey(code, await repo.readWrappedKey());
    const device = buildDeviceInfo({ deviceId: this.data.deviceId, name: this.data.preferences.deviceName, platform: "desktop", appVersion: this.manifest.version });
    await repo.putDevice(key, device);
    this.setCode(code); this.data.targetRoot = path.resolve(root); this.data.baseline = { entries: {} }; await this.save();
  }
  async preview(strategy: SyncStrategy): Promise<LocalSyncPreview> {
    const { key, repo } = await this.unlock();
    return previewLocalSync({ vaultRoot: this.vaultRoot, repo, key, deviceId: this.data.deviceId, strategy, baseline: this.data.baseline });
  }
  async listDevices(): Promise<Array<{ deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string }>> { const { key, repo } = await this.unlock(); return (await repo.listDevices(key)).map((device) => device.deviceId === this.data.deviceId ? { ...device, name: this.data.preferences.deviceName } : device); }
  async removeDevice(deviceId: string): Promise<void> { if (deviceId === this.data.deviceId) throw new Error(msg("devices.removeFailed")); const { key, repo } = await this.unlock(); await repo.removeDevice(key, deviceId); }
  async clearCache(): Promise<number> { const { key, repo } = await this.unlock(); return repo.purgeOrphanObjects(key); }
  async sync(strategy: SyncStrategy): Promise<void> {
    if (this.syncing) throw new Error(msg("runtime.auto12"));
    this.syncing = true; this.abort = new AbortController();
    const controller = this.abort; let revoked = false; let watchdog: number | undefined; let checking = false;
    // 与 Backup 的操作习惯一致：同步中显示持续提示，并提供明确的取消入口。
    const progress = showSyncNotice(msg("runtime.auto13"), 0);
    const cancelButton = progress.messageEl.createEl("button", { text: msg("runtime.auto14") });
    const progressLine = progress.messageEl.createEl("div");
    cancelButton.onclick = () => { cancelButton.disabled = true; cancelButton.textContent = msg("runtime.auto15"); progress.messageEl.createEl("div", { text: msg("runtime.auto16") }); this.cancelSync(); };
    try {
      const { key, repo } = await this.unlock();
      const guard = async (): Promise<void> => { const devices = await repo.listDevices(key); if (!devices.some((item) => item.deviceId === this.data.deviceId)) { revoked = true; controller.abort(); throw new Error(msg("device.revoked")); } };
      watchdog = window.setInterval(() => { if (checking) return; checking = true; void guard().catch(() => {}).finally(() => { checking = false; }); }, 1200);
      const result = await executeLocalSync({ vaultRoot: this.vaultRoot, repo, key, deviceId: this.data.deviceId, strategy, baseline: this.data.baseline, signal: controller.signal, assertCommitAllowed: guard, onProgress: (value) => progressLine.setText(formatSyncProgress(value)),
        recycleOriginal: async (relativePath) => { const file = this.app.vault.getAbstractFileByPath(relativePath); if (file instanceof TFile) await this.app.vault.trash(file, true); } });
      await guard();
      const now = new Date();
      const existing = (await repo.listDevices(key)).find((item) => item.deviceId === this.data.deviceId);
      await repo.putDevice(key, { ...(existing ?? buildDeviceInfo({ deviceId: this.data.deviceId, name: this.data.preferences.deviceName, platform: "desktop", appVersion: this.manifest.version })), name: this.data.preferences.deviceName, lastSeenAt: now.toISOString(), appVersion: this.manifest.version });
      this.data.baseline = { entries: Object.fromEntries(result.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
      this.data.history = appendSyncHistory(this.data.history, { at: now.toISOString(), strategy, status: "success", deviceName: this.data.preferences.deviceName, upload: result.plan.counts.upload, download: result.plan.counts.download, deletedLocal: result.plan.counts["delete-local"], deletedRemote: result.plan.counts["delete-remote"], conflicts: result.conflictCopies.length });
      this.data.lastSuccessAt = now.toISOString(); await this.save();
      new SyncResultModal(this.app, result.plan.counts, result.conflictCopies.length, () => new RecoveryModal(this).open()).open();
    } catch (error) {
      if (revoked) { this.data.history = appendSyncHistory(this.data.history, { at: new Date().toISOString(), strategy, status: "failed", deviceName: this.data.preferences.deviceName, error: msg("device.revoked") }); try { await this.save(); } catch { /* 保留原始授权错误 */ } throw new Error(msg("device.revoked")); }
      const cancelled = controller.signal.aborted === true;
      this.data.history = appendSyncHistory(this.data.history, { at: new Date().toISOString(), strategy, status: cancelled ? "cancelled" : "failed", deviceName: this.data.preferences.deviceName, ...(cancelled ? {} : { error: error instanceof Error ? error.message : String(error) }) });
      try { await this.save(); } catch { /* 历史写入失败不能覆盖原始同步错误 */ }
      // 用户取消以可理解的提示返回；若回滚本身失败，底层会保留 journal 并抛出真实错误，不能掩盖。
      if (this.abort.signal.aborted && error instanceof DOMException && error.name === "AbortError") throw new Error(msg("runtime.auto18"));
      throw error;
    } finally { if (watchdog !== undefined) window.clearInterval(watchdog); progress.hide(); this.syncing = false; this.abort = undefined; }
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
    const store = new EncryptedRecoveryStore(repo.root, repo.namespaceDir, repo.vaultId);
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
  /** 列出同步生成的文本冲突副本及其原名，供手动合并界面使用。附件不伪装成可文本合并。 */
  async listMergeConflicts(): Promise<Array<{ original: string; copy: string }>> {
    const result: Array<{ original: string; copy: string }> = [];
    for (const file of this.app.vault.getFiles()) {
      if (!file.path.includes(".sync-conflict-") || !/\.(md|canvas)$/i.test(file.path)) continue;
      const original = file.path.replace(/\.sync-conflict-\d{8}-\d{6,9}-[A-Za-z0-9_-]+(?:-\d+)?(?=\.[^.]+$)/, "");
      if (original !== file.path && this.app.vault.getAbstractFileByPath(original) instanceof TFile) result.push({ original, copy: file.path });
    }
    return result.sort((a, b) => a.original.localeCompare(b.original));
  }
  /**
   * 保存用户亲手编辑的合并结果。旧本地版和冲突副本都先进入 7 天恢复区，
   * 再写原名并删除冲突副本；不是自动合并算法，结果必须由用户明确提交。
   */
  async saveManualMerge(original: string, copy: string, result: string): Promise<void> {
    if (!/\.(md|canvas)$/i.test(original)) throw new Error(msg("runtime.auto20"));
    const first = this.app.vault.getAbstractFileByPath(original); const second = this.app.vault.getAbstractFileByPath(copy);
    if (!(first instanceof TFile) || !(second instanceof TFile)) throw new Error(msg("runtime.auto21"));
    const { key, repo } = await this.unlock();
    const store = new EncryptedRecoveryStore(repo.root, repo.namespaceDir, repo.vaultId);
    await store.put(key, { originalPath: original, reason: "merged", deviceId: this.data.deviceId, data: new Uint8Array(await this.app.vault.readBinary(first)) });
    await store.put(key, { originalPath: copy, reason: "conflict-discarded", deviceId: this.data.deviceId, data: new Uint8Array(await this.app.vault.readBinary(second)) });
    await this.app.vault.modify(first, result);
    await this.app.vault.delete(second);
  }
}

class SyncHomeTab extends PluginSettingTab {
  constructor(private readonly plugin: SnapVaultSyncPlugin, private readonly oss: MobileSyncController) { super(plugin.app, plugin); }
  private root!: HTMLElement;
  private activeSource(): "local" | "oss" { const chosen = this.plugin.data.activeSource; if (chosen === "local" || chosen === "oss") return chosen; return this.oss.state?.oss ? "oss" : "local"; }
  private renderSourceSelector(containerEl: HTMLElement, active: "local" | "oss"): void {
    const bar = containerEl.createDiv({ cls: "snapvault-sync-source-switch" }); bar.createSpan({ cls: "snapvault-sync-source-label", text: msg("source.title") });
    const options: Array<{ id: "local" | "oss"; title: string; desc: string; configured: boolean }> = [
      { id: "local", title: msg("source.local"), desc: msg("source.localDesc"), configured: !!this.plugin.code && !!this.plugin.data.targetRoot },
      { id: "oss", title: msg("source.oss"), desc: msg("source.ossDesc"), configured: !!this.oss.state?.oss },
    ];
    for (const item of options) { const button = bar.createEl("button", { cls: `snapvault-sync-source-option${active === item.id ? " is-active" : ""}` }); button.setAttribute("aria-pressed", String(active === item.id)); const textWrap = button.createDiv({ cls: "snapvault-sync-source-copy" }); textWrap.createEl("strong", { text: item.title }); textWrap.createDiv({ cls: "snapvault-sync-source-desc", text: item.desc }); button.createSpan({ cls: `snapvault-sync-source-state${item.configured ? " is-configured" : ""}`, text: msg(item.configured ? "source.configured" : "source.notConfigured") }); button.onclick = async () => { if (active === item.id) return; this.plugin.data.activeSource = item.id; await this.plugin.save(); this.display(); }; }
  }
  display(): void {
    const { containerEl } = this; containerEl.empty(); containerEl.addClass("snapvault-sync-view");
    const source = this.activeSource();
    const globalLanguage = this.plugin.data.preferences.language === "zh" || this.plugin.data.preferences.language === "en" ? this.plugin.data.preferences.language : "auto";
    setSyncLanguage(resolveSyncLanguage(globalLanguage));
    const topControls = containerEl.createDiv({ cls: "snapvault-sync-top-controls" });
    const globalTools = topControls.createDiv({ cls: "snapvault-sync-global-tools" }); renderLanguagePicker(globalTools, globalLanguage, async (value) => { this.plugin.data.preferences.language = value; setSyncLanguage(resolveSyncLanguage(value)); const ossState = this.oss.state; if (ossState) { ossState.language = value; this.oss.saveState(ossState); } await this.plugin.save(); this.display(); });
    const sourceGroup = topControls.createDiv({ cls: "snapvault-sync-source-select-group" }); sourceGroup.createEl("label", { text: msg("source.title") }); const sourceSelect = sourceGroup.createEl("select", { cls: "dropdown snapvault-sync-source-select" });
    for (const item of [{ id: "local", label: msg("source.local"), configured: !!this.plugin.code && !!this.plugin.data.targetRoot }, { id: "oss", label: msg("source.oss"), configured: !!this.oss.state?.oss }] as const) { const option = sourceSelect.createEl("option", { value: item.id, text: `${item.label} · ${msg(item.configured ? "source.configured" : "source.notConfigured")}` }); option.selected = source === item.id; }
    sourceSelect.onchange = async () => { const next = sourceSelect.value === "oss" ? "oss" : "local"; if (next === source) return; this.plugin.data.activeSource = next; await this.plugin.save(); this.display(); };
    this.root = containerEl.createDiv();
    const sponsor = containerEl.createDiv({ cls: "snapvault-sync-sponsor-wrap" }); renderSponsorCard(sponsor, this.plugin.manifest);
    if (source === "oss" && this.oss.settingsTab) { this.oss.settingsTab.renderInto(this.root, () => this.activeSource() === "oss"); return; }
    void this.render().then(() => localizeSyncDom(this.containerEl)).catch((error) => this.error(error));
  }
  private error(error: unknown): void {
    this.root.createDiv({ cls: "sv-danger", text: error instanceof Error ? error.message : String(error) });
  }
  private async render(): Promise<void> {
    this.root.empty();
    const intro = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-intro" });
    const brandRow = intro.createDiv({ cls: "snapvault-sync-brand-row" }); brandRow.createDiv({ cls: "snapvault-sync-brand-mark", text: "↻" }); const brandCopy = brandRow.createDiv({ cls: "snapvault-sync-brand-copy" }); const titleLine = brandCopy.createDiv({ cls: "snapvault-sync-title-line" }); titleLine.createEl("h2", { text: "SnapVault Sync" }); titleLine.createDiv({ cls: "snapvault-sync-version", text: msg("hero.version", { version: this.plugin.manifest.version }) }); brandCopy.createEl("p", { cls: "snapvault-sync-product-intro", text: msg("hero.productIntro") });
    const connected = !!this.plugin.code && !!this.plugin.data.targetRoot;
    if (!connected) { this.renderSetup(); return; }
    const status = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-status" }); status.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.status") });
    renderSyncHero(status, { target: msg("hero.local"), targetDetail: msg("runtime.auto24", { p0: this.plugin.data.targetRoot }), deviceName: this.plugin.data.preferences.deviceName, lastSuccessAt: this.plugin.data.lastSuccessAt });
    const actionArea = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-action-zone" }); actionArea.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.action") });
    renderOperationPanel(actionArea, { strategy: this.plugin.data.preferences.strategy, onStrategy: async (next) => { this.plugin.data.preferences.strategy = next; await this.plugin.save(); }, onSync: () => { void this.triggerSync(); } });
    const config = this.root.createDiv({ cls: "snapvault-sync-zone snapvault-sync-config" }); config.createEl("h3", { cls: "snapvault-sync-zone-title", text: msg("zone.config") });
    new Setting(config).setName(msg("runtime.auto55")).setDesc(msg("runtime.auto56")).addToggle((t) => t.setValue(this.plugin.data.preferences.confirmBeforeEverySync).onChange(async (v) => { this.plugin.data.preferences.confirmBeforeEverySync = v; await this.plugin.save(); }));
    new Setting(config).setName(msg("runtime.auto57")).setDesc(msg("runtime.auto58")).addButton((b) => b.setButtonText(msg("runtime.auto59")).onClick(() => { new RecoveryModal(this.plugin).open(); }));
    new Setting(config).setName(msg("history.open")).setDesc(msg("history.desc")).addButton((b) => b.setButtonText(msg("history.open")).onClick(() => { new SyncHistoryModal(this.app, this.plugin.data.history ?? []).open(); }));
    new Setting(config).setName(msg("cache.title")).setDesc(msg("cache.desc")).addButton((b) => b.setButtonText(msg("cache.button")).onClick(() => { new CacheCleanupModal(this.app, () => this.plugin.clearCache()).open(); }));
    new Setting(config).setName(msg("runtime.auto60")).setDesc(msg("runtime.auto61")).addButton((b) => b.setButtonText(msg("runtime.auto62")).onClick(() => { new MergeListModal(this.plugin).open(); }));
    renderDeviceDisclosure(config, () => this.plugin.listDevices(), this.plugin.data.deviceId, undefined, (deviceId) => this.plugin.removeDevice(deviceId));
  }
  private async triggerSync(): Promise<void> { try { if (this.plugin.data.preferences.confirmBeforeEverySync || this.plugin.data.preferences.strategy !== "bidirectional") { await this.showPreview(this.plugin.data.preferences.strategy); } else { const p = await this.plugin.preview("bidirectional"); if (p.plan.actions.length === 0) showSyncNotice(msg("runtime.auto26")); else if (p.plan.requiresLargeChangeConfirmation || p.plan.actions.some((a) => a.kind.startsWith("delete") || a.kind === "conflict")) await this.showPreview("bidirectional"); else await this.run("bidirectional"); } } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } }
  private renderSetup(): void {
    this.root.createEl("h3", { text: msg("runtime.auto64") });
    let root = "";
    new Setting(this.root).setName(msg("runtime.auto65")).setDesc(msg("runtime.auto66")).addText((t) => t.setPlaceholder(msg("runtime.auto27")).onChange((v) => { root = v.trim(); }));
    new Setting(this.root).addButton((b) => b.setButtonText(msg("runtime.auto67")).setCta().onClick(async () => { try { const code = await this.plugin.createLibrary(root); showSyncNotice(msg("runtime.auto28", { p0: code }), 0); this.display(); new SyncCodeModal(this.app, code).open(); } catch (error) { this.error(error); } }));
    this.root.createEl("h3", { text: msg("runtime.auto68") });
    let joinRoot = ""; let code = "";
    new Setting(this.root).setName(msg("runtime.auto69")).addText((t) => t.setPlaceholder(msg("runtime.auto70")).onChange((v) => { joinRoot = v.trim(); }));
    new Setting(this.root).setName(msg("runtime.auto71")).addText((t) => t.setPlaceholder("SV-XXXX-…").onChange((v) => { code = v; }));
    new Setting(this.root).addButton((b) => b.setButtonText(msg("runtime.auto72")).onClick(async () => { try { await this.plugin.joinLibrary(joinRoot, code); showSyncNotice(msg("runtime.auto29")); this.display(); } catch (error) { this.error(error); } }));
  }
  private async showPreview(strategy: SyncStrategy): Promise<void> {
    const loading = showSyncNotice(msg("runtime.auto30"), 0);
    try {
      const preview = await this.plugin.preview(strategy);
      loading.hide();
      new SyncPreviewModal(this.plugin, strategy, preview).open();
    } catch (error) { loading.hide(); throw error; }
  }
  private async run(strategy: SyncStrategy): Promise<void> { showSyncNotice(msg("runtime.auto31"), 3000); await this.plugin.sync(strategy); this.render().catch(() => {}); }
}

class RecoveryModal extends Modal {
  constructor(private readonly plugin: SnapVaultSyncPlugin) { super(plugin.app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto73")); void this.render().then(() => localizeSyncDom(this.contentEl)).catch((error) => this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) })); }
  private async render(): Promise<void> {
    this.contentEl.empty(); const items = await this.plugin.listRecovery();
      this.contentEl.createEl("p", { text: msg("runtime.auto32", { p0: items.length }) });
    if (!items.length) { this.contentEl.createEl("p", { text: msg("runtime.auto74") }); return; }
    for (const item of items) {
      const expires = new Date(Date.parse(item.deletedAt) + RECOVERY_RETENTION_MS).toLocaleString();
      const card = this.contentEl.createDiv({ attr: { style: "border:1px solid var(--background-modifier-border);padding:10px;margin:8px 0;border-radius:8px" } });
      card.createEl("strong", { text: item.originalPath });
      card.createEl("div", { text: msg("runtime.auto33", { p0: item.reason, p1: item.size, p2: expires }) });
      new Setting(card).addButton((b) => b.setButtonText(msg("runtime.auto75")).onClick(async () => { try { const target = await this.plugin.restoreRecovery(item.id, false); showSyncNotice(msg("runtime.auto34", { p0: target })); this.render(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } })).addButton((b) => b.setButtonText(msg("runtime.auto76")).onClick(async () => { try { const target = await this.plugin.restoreRecovery(item.id, true); showSyncNotice(msg("runtime.auto35", { p0: target })); this.render(); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); } }));
    }
  }
}

class MergeListModal extends Modal {
  constructor(private readonly plugin: SnapVaultSyncPlugin) { super(plugin.app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto77")); void this.render().then(() => localizeSyncDom(this.contentEl)).catch((error) => this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) })); }
  private async render(): Promise<void> {
    this.contentEl.empty(); const items = await this.plugin.listMergeConflicts();
    this.contentEl.createEl("p", { text: msg("runtime.auto78") });
    if (!items.length) { this.contentEl.createEl("p", { text: msg("runtime.auto79") }); return; }
    for (const item of items) {
      const card = this.contentEl.createDiv({ attr: { style: "border:1px solid var(--background-modifier-border);padding:10px;margin:8px 0;border-radius:8px" } });
      card.createEl("strong", { text: item.original }); card.createEl("div", { text: msg("runtime.auto36", { p0: item.copy }) });
      new Setting(card).addButton((b) => b.setButtonText(msg("runtime.auto80")).setCta().onClick(() => { this.close(); new ManualMergeModal(this.plugin, item.original, item.copy).open(); }));
    }
  }
}

/** 三份文本并排参考、结果由用户编辑；无自动行级合并。 */
class ManualMergeModal extends Modal {
  private originalText = ""; private copyText = ""; private editor?: HTMLTextAreaElement;
  constructor(private readonly plugin: SnapVaultSyncPlugin, private readonly original: string, private readonly copy: string) { super(plugin.app); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto81") + this.original); this.contentEl.style.maxWidth = "92vw"; void this.render().then(() => localizeSyncDom(this.contentEl)).catch((error) => this.contentEl.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) })); }
  private async render(): Promise<void> {
    const original = this.plugin.app.vault.getAbstractFileByPath(this.original); const copy = this.plugin.app.vault.getAbstractFileByPath(this.copy);
    if (!(original instanceof TFile) || !(copy instanceof TFile)) throw new Error(msg("runtime.auto37"));
    this.originalText = await this.plugin.app.vault.read(original); this.copyText = await this.plugin.app.vault.read(copy);
    const columns = this.contentEl.createDiv({ attr: { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px" } });
    for (const [title, value] of [[msg("runtime.auto82"), this.originalText], [msg("runtime.auto83"), this.copyText]] as const) {
      const col = columns.createDiv(); col.createEl("strong", { text: title }); col.createEl("textarea", { attr: { readonly: "true", rows: "18", style: "width:100%;font-family:var(--font-monospace);white-space:pre" } }).value = value;
    }
    this.contentEl.createEl("h3", { text: msg("runtime.auto84") });
    this.editor = this.contentEl.createEl("textarea", { attr: { rows: "20", style: "width:100%;font-family:var(--font-monospace);white-space:pre" } });
    this.editor.value = this.originalText; // 以本地版为起点，仍必须由用户检查并明确保存，不做自动合并。
    const bar = new Setting(this.contentEl);
    bar.addButton((b) => b.setButtonText(msg("runtime.auto85")).onClick(() => { if (this.editor) this.editor.value = this.originalText; }))
      .addButton((b) => b.setButtonText(msg("runtime.auto86")).onClick(() => { if (this.editor) this.editor.value = this.copyText; }))
      .addButton((b) => b.setButtonText(msg("runtime.auto87")).onClick(() => this.close()))
      .addButton((b) => b.setButtonText(msg("runtime.auto88")).setCta().onClick(async () => {
        try { if (!this.editor) return; await this.plugin.saveManualMerge(this.original, this.copy, this.editor.value); showSyncNotice(msg("runtime.auto38"), 9000); this.close(); }
        catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); }
      }));
  }
}

class SyncPreviewModal extends Modal {
  constructor(private readonly plugin: SnapVaultSyncPlugin, private readonly strategy: SyncStrategy, private readonly preview: LocalSyncPreview) { super(plugin.app); }
  onOpen(): void {
    this.contentEl.addClass("snapvault-sync-view"); this.titleEl.setText(msg("runtime.auto89"));
    this.contentEl.createEl("h3", { text: STRATEGY_LABEL(this.strategy) });
    const c = this.preview.plan.counts;
    this.contentEl.createEl("p", { text: msg("runtime.auto39", { p0: c.upload, p1: c.download, p2: c["delete-remote"], p3: c["delete-local"], p4: c.conflict, p5: c.unchanged }) });
    const danger = this.preview.plan.actions.filter((a) => a.kind === "delete-local" || a.kind === "delete-remote");
    if (danger.length) {
      const box = this.contentEl.createDiv({ cls: "sv-danger" }); box.createEl("h3", { text: msg("runtime.auto40", { p0: danger.length }) });
      for (const action of danger) box.createEl("div", { text: msg("preview.removeItem", { side: action.kind === "delete-local" ? msg("runtime.auto90") : msg("runtime.auto91"), path: action.path }) });
    }
    for (const a of this.preview.plan.actions) this.contentEl.createEl("div", { text: `${a.kind} · ${a.path}${a.reason ? ` · ${a.reason}` : ""}` });
    if (this.preview.plan.requiresLargeChangeConfirmation) this.contentEl.createEl("p", { cls: "sv-danger", text: msg("runtime.auto41", { p0: this.preview.plan.baselineCount, p1: this.preview.plan.changedExisting, p2: (this.preview.plan.changeRatio * 100).toFixed(1) }) });
    if (!this.preview.plan.actions.length) { this.contentEl.createEl("p", { text: msg("runtime.auto42") }); return; }
    let acknowledged = !danger.length;
    if (danger.length) new Setting(this.contentEl).setName(msg("runtime.auto92")).addToggle((t) => t.onChange((v) => { acknowledged = v; }));
    let largeAcknowledged = !this.preview.plan.requiresLargeChangeConfirmation;
    if (!largeAcknowledged) new Setting(this.contentEl).setName(msg("runtime.auto43")).addToggle((t) => t.onChange((v) => { largeAcknowledged = v; }));
    new Setting(this.contentEl).addButton((b) => b.setButtonText(msg("runtime.auto93")).onClick(() => this.close())).addButton((b) => b.setButtonText(msg("runtime.auto94")).setCta().onClick(async () => {
      if (!acknowledged || !largeAcknowledged) { showSyncNotice(msg("runtime.auto44")); return; }
      this.close(); try { await this.plugin.sync(this.strategy); (this.plugin as unknown as { openSettings?(): void }); } catch (error) { showSyncNotice(error instanceof Error ? error.message : String(error), 9000); }
    }));
    localizeSyncDom(this.contentEl);
  }
}
