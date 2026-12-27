# Changelog

## 1.0.16 — 2026-12-27

### Local sync scope and filtering
- New per-device **Sync scope and filtering** editor opened from the settings page; defaults keep all ordinary file types, no size limit and no path rules.
- File-type cards for notes, images, PDF, Office, audio, video, archives and other files; optional single-file size limit with 10/50/100 MB presets and custom value.
- Rule builder for exclude/include-only, filename/relative-path, wildcard/contains/exact/advanced regex. Exclusions beat includes; include-only rules form a whitelist within enabled categories.
- Every rule is validated separately (empty/too long/invalid regex/filename path separator/max 100 per action); invalid drafts cannot be saved.
- Live metadata-only estimate shows included file count, raw category counts, per-reason totals and per-rule hits; read-only rule tester explains a sample path and size.
- Rules are local-only and apply on the next sync. Filtered-out remote entries are preserved dormant; size/type/rule-excluded files never look like deletions.
- Dormant baseline entries support safe re-entry: missing-side cases upload/download instead of propagating deletions; both sides still existing use the old baseline for three-way comparison.
- Shared pure-Web engine used by desktop local/NAS and OSS/mobile; desktop metadata uses fs.stat, mobile uses Vault adapter stat/list including safe .obsidian. Always excludes node_modules, internal areas and unsafe config paths.
- Approved interactive UI prototype and screenshots kept under docs/prototypes/filter-ui-v1.

## 1.0.15 — 2026-12-27

### Optional configuration sync
- New per-source preference **Sync Obsidian configuration (.obsidian, off by default)** for local/NAS, desktop OSS and mobile OSS.
- Opt-in scope is a safe subset: core JSON settings plus CSS snippets, themes and icons. Plugin code/data.json, workspaces, caches, secrets, nested hidden paths and executable scripts are always excluded.
- When off, prior remote config entries and the old config baseline remain dormant/preserved; no upload, download or deletion of config occurs. Re-enabling converges normally.
- Desktop and mobile write transactions accept only whitelisted config paths when the option is enabled.

### Friendlier review and conflict recovery UI
- Sync result: richer success/conflict hero, five action tiles, actionable conflict guidance and clear next step.
- Conflict center: overview, type/count chips, side-by-side local/conflict version cards with size and time, icon actions and safety note.
- Manual merge: guided header, line/character statistics, distinct local/conflict/editable panels and save guidance.
- Preflight: icon-led direction/reason per file, size, clearer deletion/conflict explanations and responsive layout.

### Polish
- Desktop brand icon centered vertically beside title instead of hugging the top edge.
- Settings navigation entry receives an off-white adaptive up/down sync-arrows icon on mobile and desktop settings tabs.
- Community-review fixes retained (no product name in manifest description, Setting headings, CSS classes/setCssStyles, DOM-built QR SVG).

## 1.0.14 — 2026-12-27

### Sync experience
- Turning off “Confirm before every sync” now suppresses every preview, risk and result dialog in desktop local/NAS, desktop OSS and mobile OSS. Success uses a temporary top-right Notice; errors remain Notices; live progress stays in the Status area.
- Sync results with conflicts offer **Resolve conflicts**. Unresolved conflicts remain visible in the Status area with a direct action.

### Reliable conflict center
- Conflict copies are read from actual Vault adapter listings plus the committed sync result paths, not the lagging Vault TFile index.
- Conflict read, merge, use-local/use-cloud/keep-both and recovery archiving work on stable paths through the Vault backend. Old versions are archived before source files are changed or removed.

### Navigation and layout
- Current sync source appears beside the title/version: Local / NAS or Alibaba Cloud OSS.
- Mobile sync-source selector adapts to available width and wraps at 360px/420px; mobile layout breakpoints cover up to 900px.
- README rewritten in Chinese and English with architecture diagrams, screenshots, family links, setup, daily use and security boundaries.

### Release engineering
- Community-review compliance: manifest description no longer contains the redundant product name; section headings use `Setting.setHeading()`; dynamic styles use `setCssStyles()`/CSS classes; the offline QR SVG is built from DOM nodes instead of `innerHTML`; popout-safe timers use `window.setTimeout`.
- Fixed corrupted versions.json and included the 1.0.x version map.
- Rebuilt universal plugin package, sanitized repository snapshot, source handoff and SHA-256 manifest.

## 1.0.13 及此前累积修复

- 1.0.12: Local/NAS one-time-code pairing via shared directory adapter and explicit approval; long-term recovery code emergency-only.
- 1.0.11: Removed unreliable legacy timestamp filter that hid authorized devices; 10-second list refresh; revoked responses jump to reauthorization page.
- 1.0.10: Refresh devices button, focus/authorization/auto refresh; OSS device removal falls back to encrypted revokedAt tombstone; status title 14px and phase icons.
- 1.0.8–1.0.9: Removed-device enforcement on sync and device removal; pendingActivation hides devices until first successful sync; pairing cleanup after approval is best-effort.
- 1.0.7: Status title unified, phase-dependent icon, mobile action button centered and device-card overflow fixes.
- 1.0.6: Unified desktop/mobile loading, OSS secret namespace isolation, mobile OSS upload fix, x-oss-forbid-overwrite instead of unsupported If-None-Match, detailed OSS error codes, inline progress, preview behavior, recovery UI, local/NAS one-time pairing groundwork.

## 1.0.7 — 2026-12-26

- Mobile responsive breakpoint widened to 900px: centered standalone Sync now button and safe wrapping for device actions.
- Status title font unified with other zone headings.
- Status icon changes by phase: idle/done check, checking ellipsis, upload up arrow, download down arrow, applying/publishing symbols, error exclamation.

## 1.0.6 — 2026-12-26

- Fixed cross-source secret collision: OSS controller now stores its sync code in snapvault-sync-oss-code instead of sharing desktop local/NAS snapvault-sync-code. Existing OSS-only installs migrate legacy value when local/NAS is not configured.
- Added repeat-preview regression: unchanged local file after successful sync produces zero uploads.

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
