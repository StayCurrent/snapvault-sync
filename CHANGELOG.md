# Changelog

## 1.0.5 — 2026-12-26

- Top-level controls now put language and sync-source dropdowns on one row; replaced source cards to eliminate English overflow.
- Recovery code modal adds Export recovery file (plain text download) with warning and offline-storage reminder.
- Updated README for the 1.0.x feature line and release preparation.

## 1.0.4 — 2026-12-26

- One-time pairing entry moved to current device row as Show one-time code; removed generic header add button.
- Join flow simplified: one-time code is the quick primary join; long-term recovery code is in a collapsed emergency recovery section.
- Added optional Afdian coffee sponsor card driven by manifest fundingUrl; external link only, no payment handling.

## 1.0.3 — 2026-12-26

- Language picker moved out of local/NAS and OSS source content to one global strip above the sync-source selector on desktop; language now applies to both sources and is synced into OSS preference.
- Fixed English source-switch overflow with wrapping/overflow rules.
- Added OSS Test connection action using a read-only max-keys=1 list request; detailed inline success/error status.
- Improved OSS format/error messages, especially missing https://, insecure http://, malformed endpoints, bucket/region format, 401/403 permission guidance and server errors.
- Reduced SnapVault Sync and SnapVault Backup main title font sizes; compacted Sync title/intro area.

## 1.0.2 — 2026-12-26

- OSS unconfigured setup now uses the same Status / Actions / Configuration zone structure as connected pages; OSS status/action configuration is consistent with local/NAS.
- Applied compact font and spacing pass: smaller status typography, tighter zone/row spacing, smaller strategy controls and device rows, while preserving touch targets.
- Expanded the product introduction area with fuller bilingual descriptive copy.
- Local/NAS joined-devices area now explains that online one-time Add sync device is available only for OSS.
- Incorporated the recorded next-version requirements for compact UI and OSS-only hint.

## 1.0.1 — 2026-12-26

- Desktop local/NAS and OSS now share one SnapVault Sync settings page with an explicit Sync source selector (Local/NAS or Alibaba Cloud OSS).
- Existing configurations and baselines are preserved when switching sources; only the displayed page and Sync now scope change. Open device pairing remains available only in OSS source.
- Added source descriptions and configured/not-configured markers; selected source persisted per vault. Language follows the selected source.

## 1.0.0 — 2026-12-26

- Promoted the feature line to 1.0.0 and removed Alpha wording from the main-page version label and package descriptions.
- 1.0 completes the planned cooperative soft-revocation scope: authorization removal, in-flight cancellation, pre-commit recheck, real device naming and recovered baseline on normal reauthorization.
- Added release notes with the explicit security boundary, known limits and verification status.
- Strong revocation/key rotation remains explicitly deferred to 2.0 and is not part of 1.0.

## 0.1.20 — 2026-12-26

- Strategy changes update only the selected row/highlight and persisted preference; no full page rerender or OSS status reload, removing the visible lag.
- Unified warm-tinted inner surfaces on white/primary zone cards, quieter borders and hover states.
- New/no-baseline devices may choose only Two-way or Cloud overwrites local; Local overwrites cloud is disabled in UI and rejected by controller preview/sync. Limitation clears after first successful sync; restored existing baseline devices remain unrestricted.

## 0.1.19 — 2026-12-26

- Implemented confirmed v4 main-page visual: brand mark and header language picker at top right; compact neutral cards; unified operation surface with strategy selector and Sync now on one row.
- Removed separate current-strategy card and old helper sentence. Current strategy is the bold amber row with a light wash among three small unordered definitions under the selector; selection updates the highlight immediately.

## 0.1.18 — 2026-12-26

- Refined the four-zone visual system: no title on overview, muted color-coded headers (teal status, amber actions, slate configuration), neutral simple cards/forms, lighter hero and toolbar surfaces.

## 0.1.17 — 2026-12-26

- Joined-devices header now prominently exposes Add sync device (amber primary button), opening the approved one-time code flow on OSS controllers.

## 0.1.16 — 2026-12-26

- Reauthorizing a previously removed device now reuses its same-installation baseline, preventing stale local-only files from being treated as new uploads and resurrecting remotely deleted files.
- Mobile state reload now preserves validated sync history; added regression test. Baseline-lost cleanup and real-device validation remain open.

## 0.1.15 — 2026-12-26

- In-flight device revocation: local/NAS and OSS sync watch authorization while running, cancel if this device was removed, recheck immediately before head publication and refuse commit.
- Removed devices no longer overwrite their device record after completing work; cancellation and revocation are reported separately. Cooperative soft revocation only; key-epoch rotation remains 2.0.

## 0.1.14 — 2026-12-26

- Moved current strategy explanation, selector and compact strategy guide entirely into the Actions zone. Status card now contains only connection, target, device and timing metadata.

## 0.1.13 — 2026-12-26

- Reorganized main page into Overview, Status, Actions and Configuration zones.
- Strategy strip is now a compact horizontal list; the connected status card shows the currently selected strategy and updates immediately when the choice changes.
- Sync now is a tall square button with a two-line label (immediate/sync); external encrypted-sync hint remains outside.

## 0.1.12 — 2026-12-26

- Sync now button label is only Sync now; hint moved outside. Removed obsolete 0.1.0 preview text.
- Added plain-language strategy cards with expandable detailed behavior for all three strategies.
- Added local metadata-only sync history (latest 30): time, strategy, result, counts and short error summary; no paths or file contents. Success, failure and cancellation are recorded.

## 0.1.11 — 2026-12-26

- Merged sync target location and success/device details into the connected status card; removed duplicate loose paragraphs above strategy settings.
- Moved encrypted-sync hint inside the compact Sync now button frame.

## 0.1.10 — 2026-12-26

- Refined top action bar: smaller button contains only Sync now; encrypted-sync hint sits beside it. Wider padded toolbar, flexible wrapping language control, richer amber-tinted background.

## 0.1.9 — 2026-12-26

- Device cards use a two-row hierarchy: emphasized name and last sync above, join time and remove action below.
- Unified amber styling for plugin views, forms, dialogs and top-right notices.
- Conflict center now supports extensionless conflict copies and lets Keep both hide the current copy version locally until either file changes.

## 0.1.8 — 2026-12-26

- Added mobile and desktop-OSS conflict center: list text/Canvas and binary conflicts, compare two text versions, manually edit merged result, choose local or conflict version, or keep both.
- Destructive conflict resolution archives old versions in the 7-day encrypted recovery area before writing/deleting.
- Enhanced revocation/key rotation remains planned for 2.0; current device removal stays cooperative only.

## 0.1.7 — 2026-12-25

- Reworked Sync now into a larger square amber button with title and encrypted-sync hint inside; added bilingual product introduction.
- Replaced browser-confirm cache cleanup with a styled in-plugin confirmation/result modal.

## 0.1.6 — 2026-12-25

- Refreshed manifest/package product descriptions without the obsolete Phase 0 wording.
- Fixed own device name synchronization for desktop local/NAS and OSS; device rows now label join time and last sync to seconds.

## 0.1.5 — 2026-12-25

- Added Clear cache on desktop local/NAS and OSS pages. It removes encrypted objects not referenced by the current main head (local/NAS also checks device heads); does not delete notes, credentials, settings, devices or the recovery area.

## 0.1.4 — 2026-12-25

- Main UI displays the actual manifest version so it always matches the release.
- Desktop device naming reads the system computer name (hostname / COMPUTERNAME fallback).

## 0.1.3 — 2026-12-25

- Added stable installation ID independent of sync code and pairing; migrates stale mobile/Oss duplicate identity for this installation.
- Device list now always visible, compact rows with name, join time, last sync and remove action.
- Removed strategy dropdown from preview modals; strategy is chosen on the main page before syncing.

## 0.1.2 — 2026-12-25

- Device names use the real OS hostname or mobile Capacitor device name.
- Added sync-complete result modal with Done and Open recovery area actions.
- Device list now formats joined/last-seen timestamps to seconds and labels this device as `name（本机）`.
- Added cooperative device authorization removal. A removed device is refused on its next authorized operation. This is a soft revocation: it does not rotate the shared vault key or erase files already downloaded, so it is not protection against a modified client or attacker.
- Release artifacts now live in `release/`.

## 0.1.1 — 2026-12-25

- Added yellow main status card with precise-second last-success time and local-device label.
- Moved “Add device” into the collapsible joined-device area; fixed paired-device connected-state detection.
- Added full one-time pairing UI and protocol (six digits, five minutes, online approval, three failures max, one success).
- Added per-file/byte progress, concurrent downloads, OSS request cancellation waiting and desktop recycle-bin hook.
- Completed bilingual message resources and banned CJK literals in business code.
- Added QR code display for the high-entropy recovery code, recovery-area UI, offline tombstone-safe sync planning and 7-day cleanup.

## 0.1.0

- Initial encrypted local/NAS and OSS sync foundation, OSS encrypted repository, mobile pure-Web vault layer, adaptive concurrency and tests.
