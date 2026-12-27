/**
 * Obsidian renders third-party plugin settings entries by name only. Decorate
 * our own entry with the amber up/down sync arrows through a CSS mask.
 */
export function decorateSyncSettingsNav(root: ParentNode = document): void {
  for (const item of root.querySelectorAll<HTMLElement>(".vertical-tab-nav-item")) {
    if (item.dataset.id === "snapvault-sync" || item.textContent?.trim() === "SnapVault Sync") item.addClass("snapvault-sync-nav-entry");
  }
}
