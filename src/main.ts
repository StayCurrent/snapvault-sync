import { msg } from "./i18n"
import { Notice, Platform, Plugin } from "obsidian";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { mountMobileSyncHome } from "./ui/mobile-sync-app";
import { resolveSyncLanguage, setSyncLanguage } from "./i18n";

/**
 * 通用入口只加载纯 Web 模块；桌面重型模块 desktop.js 仅在桌面运行时按需 require。
 * 移动端不会解析或执行 node:fs/node:path，避免 WebView 启动崩溃。
 */
export default class SnapVaultSyncBootstrap extends Plugin {
  private desktopImpl?: Plugin;
  async onload(): Promise<void> {
    if (Platform.isDesktopApp) {
      try {
        // desktop.js 是外部运行时，确保 Node 模块不会被打包进移动入口。
        const meta = this.manifest as unknown as { dir?: string; id: string };
        const adapter = this.app.vault.adapter as unknown as { getBasePath?: () => string };
        const base = adapter.getBasePath?.();
        const candidates = [meta.dir, base ? `${base.replace(/[\\/]+$/, "")}/.obsidian/plugins/${meta.id}` : undefined].filter((value): value is string => typeof value === "string" && value.length > 0).map((value) => value.replace(/[\\/]+$/, "").replace(/\\/g, "/") + "/desktop.js");
        if (!candidates.length) throw new Error("Cannot resolve plugin directory (manifest.dir / adapter.getBasePath missing)");
        let loaded: { default: new (app: unknown, manifest: unknown) => Plugin } | undefined; let firstError: unknown;
        // 普通 require 对同级插件通常可用；某些 Electron/Obsidian 版本会隔离虚拟 obsidian 模块，
        // 此时临时把 Node Module._load 的 "obsidian" 解析转发给 Obsidian 提供的 require。
        for (const candidate of candidates) {
          try { loaded = require(candidate) as typeof loaded; if (loaded?.default) break; } catch (error) { firstError ??= error; }
          try {
            const moduleApi = require("node:module") as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
            const original = moduleApi._load; const obsidianApi = require("obsidian");
            moduleApi._load = function (this: unknown, request: string, parent: unknown, isMain: boolean): unknown { if (request === "obsidian") return obsidianApi; return original.call(this, request, parent, isMain); };
            try { loaded = require(candidate) as typeof loaded; } finally { moduleApi._load = original; }
            if (loaded?.default) break;
          } catch (error) { firstError ??= error; }
        }
        if (!loaded?.default) throw firstError instanceof Error ? firstError : new Error(String(firstError ?? "desktop runtime unavailable"));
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
