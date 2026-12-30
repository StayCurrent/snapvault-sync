import { Notice, Plugin } from "obsidian";
import { msg, resolveSyncLanguage, setSyncLanguage } from "./i18n";
import { MobileSyncTransaction } from "./core/mobile-sync-transaction";
import { ObsidianMobileVaultBackend } from "./platform/obsidian-mobile-backend";
import { mountMobileSyncHome } from "./ui/mobile-sync-app";

/** Mobile-only entry for isolated real-device diagnosis. Contains no desktop runtime loader. */
export default class SnapVaultSyncMobile extends Plugin {
  async onload(): Promise<void> {
    try {
      setSyncLanguage(resolveSyncLanguage("auto"));
      try { const recovered = await MobileSyncTransaction.recoverPending(new ObsidianMobileVaultBackend(this.app.vault)); if (recovered > 0) new Notice(msg("startup.transactionsHandled", { count: recovered }), 8000); } catch (error) { new Notice(msg("runtime.auto96", { p0: error instanceof Error ? error.message : String(error) }), 0); }
      mountMobileSyncHome(this);
    } catch (error) { console.error("[SnapVault Sync] mobile load failed", error); throw error; }
  }
}
