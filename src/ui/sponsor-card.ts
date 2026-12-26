import { msg } from "../i18n";
/** Optional, non-blocking support card. It only opens the public manifest fundingUrl in a new tab. */
export function renderSponsorCard(parent: HTMLElement, manifest: unknown): void {
  const raw = manifest && typeof manifest === "object" ? (manifest as { fundingUrl?: unknown }).fundingUrl : undefined; const url = typeof raw === "string" ? raw.trim() : "";
  if (!/^https:\/\/(?:afdian\.com|www\.afdian\.com)\/[A-Za-z0-9_/-]+$/.test(url)) return;
  const card = parent.createDiv({ cls: "snapvault-sync-sponsor-card" }); card.createDiv({ cls: "snapvault-sync-sponsor-icon", text: "☕" });
  const copy = card.createDiv({ cls: "snapvault-sync-sponsor-copy" }); copy.createEl("strong", { text: msg("sponsor.title") }); copy.createEl("p", { text: msg("sponsor.text") });
  const actions = card.createDiv({ cls: "snapvault-sync-sponsor-actions" }); const link = actions.createEl("a", { cls: "snapvault-sync-sponsor-link", href: url, text: msg("sponsor.action") }); link.setAttribute("target", "_blank"); link.setAttribute("rel", "noopener noreferrer");
  actions.createDiv({ cls: "snapvault-sync-sponsor-note", text: msg("sponsor.note") });
}
