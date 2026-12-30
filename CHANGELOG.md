# Changelog

## 1.0.27 — 2026-12-30

### Fixed: sync status initialization error
- Fixed the runtime error reported during sync: `Cannot access 'stopIcon' before initialization` in source, minified as `Cannot access 'i' before initialization`.
- The sync status hero registered its live-progress listener while referencing the cleanup handle returned by that same registration. Because the listener runs synchronously and self-unsubscribes when its icon is detached from the page, rendering the sync page into a detached container accessed that handle before assignment and threw a temporal-dead-zone `ReferenceError`.
- The cleanup handle is now declared before subscription, assigned immediately after registration, and used safely if the initial synchronous update has already detected a detached container. The subscription is then removed so detached pages do not leak listeners.
- Applies to the shared status hero used by desktop local/NAS, desktop OSS/S3 and mobile OSS/S3. No sync protocol, encryption, cloud data or credentials changed.

### Validation
- Added regression tests that reproduce the detached-container failure and verify connected progress updates and cleanup after removal.
- 33 test files and 132 tests passed; typecheck and production builds passed.

## 1.0.26 — 2026-12-28

### Obsidian community manifest compliance
- Removed the redundant word "Obsidian" from the `manifest.json` description to satisfy the community directory validator.
- New description: "Sync your vault across desktop and mobile with end-to-end encryption, using a local folder or mounted NAS, Alibaba Cloud OSS, or S3-compatible storage." It is 151 characters long, ends with a period and contains no prohibited plugin wording.
- Added a manifest-description regression test covering the community rules. README wording was intentionally left natural and unchanged.

### Validation
- 32 test files and 130 tests passed; typecheck and production builds passed.

## 1.0.25 — 2026-12-28

### iPad and tablet pairing visibility
- Restored a clearly labeled **Add sync device** button in the device area (plus the short pairing explanation) so the host pairing flow does not depend on finding the smaller Show one-time code action on a device row.
- Host pairing now replaces the waiting view with a full-window request card and an Allow access / Reject action as soon as a valid request arrives, and also raises a Notice. The request no longer appears only below the existing code and setup rows.
- Host polling resumes immediately when the app returns to the foreground or regains focus. Building the optional share link can no longer prevent the polling loop from starting.
- The host explicitly shows that the new device must use the same sync source, Bucket and Prefix and that closing the code window cancels the code.
- The joining window now shows in-modal states: sending request, waiting for approval, and a persistent error on failure. Missing credentials, malformed codes and an absent active session are reported before or inside the window instead of leaving it stuck on “waiting for approval”.

### Wide-screen source placement and device removal
- At wide widths the sync-source label and select now stay adjacent and move together to the right edge instead of leaving an automatic gap between them. Narrow-screen same-row rules remain unchanged.
- Removing another device now confirms inside the device list rather than through `window.confirm`; success shows a notice and refreshes the list on the same page. Cancellation leaves the row untouched, errors stay inline, and list auto-refresh pauses while a removal confirmation is open.
- The community plugin description and bilingual README opening paragraph were shortened as part of this release candidate.

### Validation
- 31 test files and 129 tests passed; typecheck and production builds passed.
- Added UI-structure regressions for the explicit Add device entry, host request view and foreground polling, inline join errors, wide-screen source grouping and in-place device removal.
- Real iPad/Android pairing, the host approval prompt and visual layout still need device verification; no native Obsidian CUA access was available.

## 1.0.24 — 2026-12-27

### Mobile source selector and conflict handling
- Kept the mobile sync-source label and dropdown on one line at every narrow width by removing the 420px stacked wrap rules.
- Rebuilt the mobile conflict flow as one Modal: conflict list, local/remote confirmation and manual merge now switch views inside the same window, eliminating the stacked native close buttons.
- Removed the mobile conflict path's `window.confirm` dependency. Local/remote conflict choices now use an in-page confirmation with bottom Resolve and Close actions.
- Added sticky bottom action bars for the mobile conflict list, confirmation and merge views; the merge actions are now labeled Resolve and Close and no longer sit below oversized textareas.
- Result modals now open conflict/recovery follow-up windows only after their own close callback, avoiding another stacked-window transition.

### Validation
- 30 test files and 125 tests passed; typecheck and production builds passed.
- Added UI-structure regressions for the single conflict modal, deferred result-modal handoff and unwrapped source selector.
- Real Obsidian mobile interaction and visual confirmation remain pending; no native CUA access was available.

## 1.0.23 — 2026-12-27

### Compact sync preview modal
- Added a dedicated preview-modal class for the mobile cloud and desktop local sync previews.
- On mobile widths up to 720px, the modal, content surface, hero card, stat tiles, alerts, action list and empty state use 2px corners instead of large rounded corners.
- Reduced mobile preview typography and icon sizing: hero title to 16px, stat values to 16px, stat icons to 14px, the 42px hero icon to 32px, and supporting text, badges and gaps proportionally smaller.
- Desktop previews receive a lighter compaction of the title, hero icon, stat values, heading and empty-state icon.

### Validation
- 29 test files and 122 tests passed; typecheck and production builds passed.
- The native mobile and desktop preview layouts still need a visual retest; no Obsidian CUA access was available.

## 1.0.22 — 2026-12-27

### Interface polish
- Connection share information now uses a labeled, full-width multiline textarea with four rows (larger on mobile), wrapped long links and the Apply action on its own row below.
- The cloud setup explanation is now a dedicated, smaller and lower-contrast muted note.
- The SnapVault Sync introduction now includes a one-line family note: Sync handles encrypted sync, while scheduled backups and historical restore points use SnapVault Backup.

### Validation
- 29 test files and 122 tests passed; typecheck and production builds passed.
- Copy coverage confirms both Chinese and English strings; the new textarea, sizing and native layout still need the user's Obsidian/mobile visual check.

## 1.0.21 — 2026-12-27

### Section heading `DOMTokenList` fix
- Fixed the S3 setup page failing with `Failed to execute 'add' on 'DOMTokenList': The token provided ('snapvault-sync-quick-join-title snapvault-sync-plain-heading') contains HTML space characters, which are not valid in tokens.`
- The shared section-heading helper accepted a combined class string and passed it as one token to Obsidian's `addClass`. It now splits surrounding or internal whitespace into individual classes before adding them, preserving both heading styles.
- Added regression tests for combined, repeated and surrounding whitespace class strings.

### Validation
- 29 test files and 122 tests passed; typecheck and production builds passed.
- The fix is verified by unit tests and the production build. The native S3 setup page was not opened through CUA; retesting on the user's Obsidian/mobile environment is still required.

## 1.0.20 — 2026-12-27

### OSS recovery listing signature fix
- Fixed mobile Recovery failing with OSS `403 SignatureDoesNotMatch` when the library was configured with a non-empty Prefix. ListObjectsV2 and access probes are Bucket-level requests: they now use `/` and sign `/<bucket>/`, while the library Prefix is sent only as the `prefix` query parameter.
- Object GET, PUT, DELETE and conditional writes keep the Prefix in both the request path and the signed canonical resource, so normal object access is unchanged.
- Added independent HMAC-SHA1 reference tests for bucket-level listing, pagination, access probes and prefixed object requests, plus a strict in-memory OSS that rejects invalid signatures during Recovery listing and decryption.

### Validation
- 28 test files and 120 tests passed; typecheck and production builds passed.
- The logic is validated against the published OSS V1 signing and ListObjectsV2 contracts. Real OSS Bucket/network verification and the Android recovery retest still require the user's environment; no real credentials were read and native Obsidian CUA access was not retried.

## 1.0.19 — 2026-12-27

### Independent OSS and S3 sync sources
- Desktop source selector now lists **Local / NAS**, **Alibaba Cloud OSS**, and **S3-compatible storage** as three independent sources. Mobile adds a top-level **OSS / S3** source selector when choosing cloud storage.
- OSS and S3 each use separate secret slots, connection state, data keys, code/recovery state, and sync baselines. Configuring OSS no longer hides or blocks configuring S3; both can remain configured and switching sources only changes the active target.
- A one-time migration moves an S3 connection saved by the pre-release 1.0.18 shared cloud slot into the dedicated S3 secret slots without changing its vault state. Ordinary OSS connections remain on the original OSS slots.
- Removed the secondary "storage provider" dropdown from the cloud connection form; each source page only shows fields relevant to OSS or S3.
- Pairing share links are validated against the current source; a link for another provider shows a clear message instead of silently switching or overwriting the form.
- Disconnecting a cloud source now clears that source's saved local state as well as its secret slots, without touching the other cloud source.

### Filter editor scroll and focus
- Toggling size controls, changing types/presets, editing/adding/removing rules, or resetting defaults now preserves the filter modal scroll position instead of jumping to the top.
- Text inputs restore their focus and caret after the form refresh where the control still exists; scrolling is clamped if the rebuilt form becomes shorter.
- Async analysis completion still updates only summary/statistics and does not rebuild the form.

### Validation
- 27 test files and 117 tests passed; typecheck and production builds passed.
- Native Obsidian UI verification for the new three-source desktop/mobile selector and scroll preservation is still required in the user's test environment; the earlier CUA access request timed out and was not retried. Real S3 connectivity and Android device regression remain pending.

## 1.0.18 — 2026-12-27

### S3-compatible cloud storage
- Added **S3-compatible storage** alongside Alibaba Cloud OSS in the cloud storage setup form. One cloud slot holds either OSS or S3; existing OSS connections without a provider field remain OSS.
- Added a pure-Web **AWS Signature V4** client with HTTPS-only endpoints, custom Region, Bucket, Prefix, optional Session Token, conditional If-Match / If-None-Match writes, ListObjectsV2 pagination and abort propagation.
- Supports both path-style addressing (default for broad S3-compatible compatibility) and virtual-hosted addressing. AWS S3 can use its regional default endpoint; other providers can set an explicit HTTPS endpoint.
- Shared encrypted repository, recovery, device management, one-time pairing and cloud connection share links now work with either provider. S3 share links carry only non-secret destination fields and the short-lived code, never access keys or session tokens.
- Added a storage-provider selector, provider-specific field hints and S3 path-style toggle to the mobile/desktop shared cloud setup UI. Source labels show OSS or S3 once configured.

### Quality and compatibility
- Removed the only source import from the sibling backup project and switched TypeScript resolution to this repository's own dependencies, so a clean checkout is self-contained.
- Removed the remaining `any` escapes in the shared mobile settings wrapper.
- Corrected the README installation wording to manual GitHub Releases installation while the official Obsidian community plugin index does not list this plugin.
- Kept legacy OSS local state and OSS pairing links readable; S3 state is stored only as non-secret provider/region/bucket/prefix/endpoint/pathStyle fields.
- Validation: 26 test files and 115 tests passed; typecheck and production builds passed. S3 verification uses deterministic SigV4 reference checks and in-memory S3/encrypted-repository/pairing integration tests. No live AWS/R2/MinIO credentials were used; actual Obsidian UI verification for the new S3 form and Android 1.0.17/1.0.18 device regression remain pending.

## 1.0.17 — 2026-12-27

### Fixes and mobile polish
- **Strategy descriptions:** removed duplicate bold strategy names and colons from the three short descriptions; the title/description separator now follows the active language (Chinese full-width colon, English colon plus space).
- **Mobile filter header:** the sync scope title, explanatory text and local-only badge now use a two-column mobile layout. The introduction gets the full remaining width, wraps normally with larger text, and the badge sits on its own line instead of squeezing the header.
- **Conflict dialogs:** opening manual merge now closes the conflict center first, so two modal close buttons are never stacked at the mobile top-right. Closing, cancelling or saving the merge returns to one freshly rendered conflict center.
- **Validation:** 25 test files and 105 tests passed; typecheck and production builds passed. The Android 1.0.16 functional test was reported as normal by the project owner. Desktop Obsidian actual UI verification and a 360px CSS viewport check passed for the fixes; the final 1.0.17 Android device re-check is still pending.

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
