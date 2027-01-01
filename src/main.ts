import { msg } from "./i18n"
import { Notice, Platform, Plugin } from "obsidian";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { mountMobileSyncHome } from "./ui/mobile-sync-app";
import { resolveSyncLanguage, setSyncLanguage } from "./i18n";

type DesktopPluginModule = {
  default: new (app: unknown, manifest: unknown) => Plugin;
  desktopRuntimeVersion?: unknown;
};

/**
 * 通用入口只加载纯 Web 模块；桌面实现虽然被打进同一个 main.js，
 * 但只有桌面分支会初始化它。移动端不会执行 node:fs/node:path，避免 WebView 启动崩溃。
 * 这样 Obsidian 社区插件更新只替换 main.js、manifest.json、styles.css 也能更新桌面界面。
 */
export default class SnapVaultSyncBootstrap extends Plugin {
  private desktopImpl?: Plugin;
  async onload(): Promise<void> {
    if (Platform.isDesktopApp) {
      try {
        // 本地相对 require 会在构建时变成 main.js 内的惰性模块；不会读取插件目录中的额外文件。
        const loaded = require("./desktop-main") as DesktopPluginModule;
        if (!loaded?.default) throw new Error("desktop runtime unavailable");
        if (loaded.desktopRuntimeVersion !== this.manifest.version) throw new Error(`SnapVault Sync desktop runtime ${String(loaded.desktopRuntimeVersion)} does not match plugin manifest ${this.manifest.version}. Reinstall the complete plugin package.`);
        const impl = new loaded.default(this.app, this.manifest);
        const forward = ["loadData", "saveData", "addSettingTab", "addRibbonIcon", "addCommand", "addStatusBarItem", "registerEvent", "registerInterval"] as const;
        for (const name of forward) (impl as unknown as Record<string, unknown>)[name] = (this[name] as (...args: unknown[]) => unknown).bind(this);
        this.desktopImpl = impl;
        await impl.onload();
        return;
      } catch (error) {
        const detail = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
        console.error("[SnapVault Sync] bootstrap desktop load failed", error);
        new Notice(`SnapVault Sync: ${detail.slice(0, 1000)}`, 0);
        throw error;
      }
    }
    // 移动端先执行崩溃恢复，确保上次被系统终止的应用阶段变化不会残留。
    setSyncLanguage(resolveSyncLanguage("auto"));
    try {
      const recovered = await MobileSyncTransaction.recoverPending(new ObsidianMobileVaultBackend(this.app.vault));
      if (recovered > 0) new Notice(msg("startup.transactionsHandled", { count: recovered }), 8000);
    } catch (error) {
      new Notice(msg("runtime.auto96", { p0: error instanceof Error ? error.message : String(error) }), 0);
    }
    mountMobileSyncHome(this);
  }
  onunload(): void { const impl = this.desktopImpl; if (impl) { delete (this as unknown as { desktopImpl?: Plugin }).desktopImpl; void impl.onunload?.(); } }
}
