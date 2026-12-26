import { msg } from "./i18n"
import { Notice, Platform, Plugin } from "obsidian";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { mountMobileSync } from "./ui/mobile-sync-app";
import { resolveSyncLanguage, setSyncLanguage } from "./i18n";

/**
 * 通用入口只加载纯 Web 模块；桌面重型模块 desktop.js 仅在桌面运行时按需 require。
 * 移动端不会解析或执行 node:fs/node:path，避免 WebView 启动崩溃。
 */
export default class SnapVaultSyncBootstrap extends Plugin {
  private desktopImpl?: Plugin;
  async onload(): Promise<void> {
    if (Platform.isDesktopApp) {
      // 该 require 必须是外部运行时文件：不能被打包器内联，否则会把 Node 模块带回移动入口。
      // Obsidian 位于自定义协议/沙箱上下文时裸相对 require 可能按宿主目录解析；优先使用插件自身绝对目录。
      const pluginDir = (this.manifest as unknown as { dir?: string }).dir;
      const DesktopImpl = (require(pluginDir ? `${pluginDir}/desktop.js` : "./desktop.js") as { default: new (app: unknown, manifest: unknown) => Plugin }).default;
      const impl = new DesktopImpl(this.app, this.manifest);
      const forward = ["loadData", "saveData", "addSettingTab", "addRibbonIcon", "addCommand", "addStatusBarItem", "registerEvent", "registerInterval"] as const;
      for (const name of forward) (impl as unknown as Record<string, unknown>)[name] = (this[name] as (...args: unknown[]) => unknown).bind(this);
      this.desktopImpl = impl;
      await impl.onload();
      return;
    }
    // 移动端先执行崩溃恢复，确保上次被系统终止的应用阶段变化不会残留。
    setSyncLanguage(resolveSyncLanguage("auto"));
    try {
      const recovered = await MobileSyncTransaction.recoverPending(new ObsidianMobileVaultBackend(this.app.vault));
      if (recovered > 0) new Notice(msg("runtime.auto95", { p0: recovered }), 8000);
    } catch (error) {
      new Notice(msg("runtime.auto96", { p0: error instanceof Error ? error.message : String(error) }), 0);
    }
    mountMobileSync(this);
  }
  onunload(): void { const impl = this.desktopImpl; if (impl) { delete (this as unknown as { desktopImpl?: Plugin }).desktopImpl; void impl.onunload?.(); } }
}
