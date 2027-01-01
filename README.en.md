# SnapVault Sync

[中文](README.md) · **English**

Sync your Obsidian vault across desktop and mobile with end-to-end encryption, using a local folder or mounted NAS, Alibaba Cloud OSS, or S3-compatible storage.

> **SnapVault family｜Clear roles, independent data, your vault safeguarded.**  
> **SnapVault Sync** focuses on end-to-end encrypted **sync**, keeping your notes consistent across desktop and mobile devices; it is not a replacement for backups. For scheduled backups, historical recovery points, verification and restoring older versions, pair it with its family companion **[SnapVault Backup](https://github.com/StayCurrent/snapvault-backup)**. Backup focuses on **backups** and does not sync; Sync never overwrites or deletes Backup recovery points. They use independent spaces, each doing its own job without interfering with the other.

## Screenshot

![SnapVault Sync English main screen: sync source, status, progress, actions and joined devices](docs/assets/screenshots/main-en.png)

The Status area keeps unresolved conflicts visible. **Resolve conflicts** opens the center immediately, including copies that Obsidian has not indexed yet:

![SnapVault Sync English conflict center: fresh conflict copies can be compared and merged, resolved in favor of either version, or kept as two copies](docs/assets/screenshots/conflicts-en.png)

## What happens during a sync?

![SnapVault Sync architecture: local notes, scan-preview-encrypt, local/NAS or OSS ciphertext storage, other devices decrypt; with review, conflict and recovery notes](docs/assets/architecture-en.svg)

1. **Scan and preview** — compare local files, the sync baseline and the remote manifest to produce upload, download, delete or conflict actions.
2. **Encrypt locally** — every file is authenticated-encrypted with XChaCha20-Poly1305 using a random data key. The remote side only sees ciphertext objects and an encrypted index.
3. **Transport ciphertext** — store it in a desktop local/NAS folder, Alibaba Cloud OSS or S3-compatible storage. Mobile uses cloud object storage.
4. **Apply on other devices** — approved devices download, verify, decrypt and commit changes locally with rollback on failure.
5. **Keep a safety net** — overwritten or deleted old versions enter the encrypted Recovery area first; concurrent edits produce a conflict copy.

## Highlights

- Three strategies: bidirectional, local overwrites cloud, cloud overwrites local.
- Optional pre-sync review. Turn it off to sync without preview/result dialogs: only a transient top-right Notice and live progress in the Status area.
- Live phase, item count, byte count, percentage and transfer rate while syncing; cancel anytime. Controls that change the sync target or running state lock during sync, and the joined-device list pauses refresh. The cancel entry stays available.
- **Card geometry**: the configuration area is a single-border stack of rounded setting cards; full-width mobile action buttons stay inside the card padding. Sync zones and the joined-device card clip rounded content so controls cannot cross their borders.
- **Sync in background**: manually triggered, still runs the preview and risk confirmations. After confirming, leave the settings page and keep using the app; progress and Cancel stay in the persistent notice. It is not guaranteed to continue after the app closes, the system suspends, or a restart, and it is not automatic sync.
- **Desktop operation area**: Sync now and Sync in background appear as a paired action group with their own hints; wide windows, narrow windows and mobile all keep the buttons balanced instead of squeezing them into a fixed narrow column or leaving large empty side areas.
- **Complete updates**: the desktop implementation is bundled into `main.js`, so an Obsidian community plugin update that changes only the standard files still updates the desktop UI. No separate `desktop.js` is needed, and leftover copies are ignored.
- Concurrent edits create a conflict copy. Conflict copies downloaded from another device are also refreshed into the Status area with **Resolve conflicts** after sync. Desktop local/NAS, desktop OSS/S3 and mobile all provide the full conflict center: text supports local version, cloud version, manual merge or keep both; other attachments can choose a version or keep both. Older versions enter Recovery first. After a successful sync, local hidden bases enable conservative automatic merging when both devices changed non-overlapping text lines; overlapping changes, missing bases and attachments still use the manual center.
- Shared encrypted Recovery keeps overwritten/deleted versions for seven days. Restore to the original path or a new copy. History stores only times, strategy, status and counts.
- Add devices with a six-digit one-time code: five-minute lifetime, approval on an authorized device, at most three failures. OSS and local/NAS share the same cryptographic pairing protocol.
- Device management includes one-time codes, removing other devices and manual/automatic refresh. Removed devices return to a reauthorization-only page on the next sync or management action.
- **Optional configuration sync**, off by default. Enable it in Settings to sync a safe `.obsidian` subset: core settings, CSS snippets, themes and icons. Plugin code/`data.json`, workspaces, caches, secrets and executable files are always excluded.
- **Cloud object storage**: Alibaba Cloud OSS and S3-compatible storage (AWS SigV4; Amazon S3, Cloudflare R2, MinIO and similar services) are independent sync sources with separate configuration, credentials, keys and baselines. Both can remain configured; switching the active source only changes which source is displayed and synced. S3 supports custom HTTPS endpoints, Region, Bucket, Prefix, path-style or virtual-hosted addressing and an optional temporary Session Token.
- **Reconnect an existing library**: the read-only connection check counts sync libraries at the current location. When one exists, the app does not silently create another. Continue with the original/recovery code or a one-time code from an authorized device, or explicitly confirm a new separate library; the old library is never overwritten or deleted. Cloud ciphertext alone cannot recover an old library.
- **Edit connection**: from a connected page, correct credentials, Endpoint, Region or addressing style. A successful check preserves the same library, key and baseline. Changing Bucket/Prefix first explains that this is a different location and requires a separate switch confirmation; old cloud data remains intact and the old baseline is not reused there.
- **Local sync scope and filters**: choose file categories, a per-file size limit, filename/path rules, quick presets, live estimation and a read-only rule tester. Rules stay on this device and apply on the next sync.
- Chinese / English UI, light / dark themes and responsive mobile layout.

## Quick start

### 1. Install

SnapVault Sync is listed in the Obsidian community plugin directory, so you can install it from `Settings → Community plugins → Browse`. The community plugin update flow now delivers the complete desktop and mobile runtime using the three standard files.

You can also install manually from GitHub Releases:

1. Download the three standard runtime files: `main.js`, `manifest.json` and `styles.css`.
2. Put them in `<your vault>/.obsidian/plugins/snapvault-sync/`.
3. Restart Obsidian, disable Restricted mode under Community plugins and enable **SnapVault Sync**.

The desktop implementation is bundled into `main.js`; the separate `desktop.js` file is no longer required. A leftover `desktop.js` from an older installation is ignored and can be deleted.

**Start with a test vault and a test bucket.** Never keep only one copy of important notes in any sync tool; retain SnapVault Backup or another independent backup.

### 2. Pick and configure a sync source

Open `Settings → SnapVault Sync`. The source selector at the top switches between **Local / NAS**, **Alibaba Cloud OSS** and **S3-compatible storage**; mobile offers **Alibaba Cloud OSS** or **S3-compatible storage**. A badge beside the version shows the active source.

| Source | Configuration | Notes |
|---|---|---|
| Local / NAS | Absolute path outside the vault, or a mounted NAS folder | Desktop only; works offline; both desktop devices must access the same repository |
| Alibaba Cloud OSS | Region, bucket, prefix, optional endpoint, AccessKey ID / Secret | Online desktop + mobile sync; use a RAM key restricted to the test bucket/prefix |
| S3-compatible storage | Endpoint (optional for AWS, usually required for other providers), Region, bucket, prefix, AccessKey ID / Secret Access Key, optional Session Token, path-style toggle | Online desktop + mobile sync over AWS SigV4; works with Amazon S3, Cloudflare R2, MinIO and other S3 API-compatible services |

OSS and S3 are independent sync sources and never overwrite each other's configuration; switching to the other source does not disconnect or clear the existing one. S3 endpoints must use HTTPS.

Run the connection test before creating or joining a library.

### 3. Create the library on the first device

- OSS: enter the OSS settings and choose **Create new sync library**.
- S3-compatible storage: choose **S3-compatible storage** as the top-level sync source, enter the endpoint (blank is allowed for AWS), Region, bucket and credentials, then choose **Create new sync library**.
- Local/NAS: enter the shared repository path and choose **Create new sync library**.

Store the long-term recovery code offline. It is for emergencies only, when no authorized device is available — not for everyday device pairing.

### 4. Add another device

Alibaba Cloud OSS or S3-compatible storage:

1. Existing device: `Joined devices → this device → Show one-time code` gives six digits.
2. It can also copy a share link containing the sync source, region, bucket, prefix, endpoint, S3 addressing mode and the current one-time code. The link never contains access keys or session tokens.
3. Choose the same source on the new device, enter the remaining AccessKey fields and paste the link, or type the six digits manually.
4. Join with the one-time code, then verify the new device name and choose **Allow access** on the existing device.
5. The new device appears in Joined devices only after its first successful sync.

Local/NAS:

1. Enter the same shared folder and six-digit code on the new desktop.
2. On an authorized device open **Show one-time code** from its vault settings and approve the request.
3. The device becomes active after its first successful sync.

Codes are short-lived and single-use. The long-term recovery code lives only in the collapsed Emergency recovery section.

### 5. Daily use

- Choose a strategy in the action area and click **Sync now**.
- With pre-sync confirmation enabled, review changes, deletions, conflicts and large-change warnings first. A conflict result offers **Resolve conflicts**.
- With confirmation disabled, ordinary safe bidirectional syncs run directly, while one-way overwrite, deletions, conflicts and large changes still show a risk confirmation. Direct syncs and up-to-date, in-progress, success and failure feedback use the Status area and top-right Notices instead of a result dialog.
- **Status**: connected source, last success, device name, live progress and pending conflict count.
- **Sync version**: the Status card shows the encrypted main-manifest generation (for example V3). A new head and the next generation are published only when entries or tombstones actually change, or when a missing library head is initialized. Preview-only, no-change syncs and syncs that merely download or apply existing remote changes without changing manifest content leave the generation unchanged. Applying an existing remote tombstone locally reuses its original metadata instead of rewriting it for this device. Successful commits from other devices show a larger generation on a later read. A no-change sync still runs authorization, updates the baseline, history, success record and device presence refresh; it just does not write a new head. Generation is an optimistic-concurrency commit counter, not the plugin version or a per-file version. When OSS/S3 returns an object VersionId (object versioning must be enabled), it is shown separately as a truncated object version identifier; generation is never presented as the object VersionId.
- **Download performance**: file contents and ciphertext records use batched Base64 conversion. Ordinary files download through a bounded window (4 on desktop, 2 on mobile); large files run one at a time across files, while a chunked file reads up to 4 blocks in parallel. This avoids whole-vault plaintext prefetch and is not a guarantee of peak memory on real devices.
- **Sync wait and caching**: preview and execution share a local scan index. A file is not read again when size, mtime and ctime are unchanged. Code-based connections reuse the data key stored in Obsidian SecretStorage, avoiding a fresh Argon2id derivation on every preview/sync. Directory enumeration still comes from the Vault adapter. Existing ordinary files take size, mtime and ctime from Obsidian's in-memory file index instead of one adapter.stat/fs.stat per file; missing paths and the opt-in safe .obsidian subset fall back to stat. Desktop local/NAS and desktop cloud/mobile all use bounded parallel folder enumeration and fallback metadata checks (up to 8); small cache-miss files hash up to 4 concurrently and large files stay sequential. Preview and execution overlap independent local scanning, remote head reads and recovery maintenance. Cloud authorization fetches only the current device record, checks once at preview/sync start and briefly reuses a recent success, then always reads it again immediately before publishing; it does not poll during the transfer. Merge-base warmup is capped at 32 files / 4 MiB per successful sync. Deletion sync first stores each deleted version's seven-day recovery copy through a bounded scheduler (desktop starts at 4, mobile at 2, with platform caps; a batch containing a large file runs one file at a time, and recovery chunks default to 4 concurrent uploads). Local removals and tombstones are applied only after every recovery copy succeeds; a failure does not publish the deletions. Progress shows a separate saving-recovery-copies phase. Logical cloud deletion is published through the main manifest and tombstones rather than an immediate per-file DELETE. Real latency still depends on the network, provider permissions and device performance; no speedup number is promised.
- **Large-file chunking (all devices must upgrade)**: off by default. When enabled, only newly uploaded files over 2 MiB use the chunked encrypted format. Existing files are not converted, and disabling it returns new uploads to the legacy format. Older plugin versions cannot read newly chunked files. After an interrupted upload, a later sync can reuse completed chunks (local checkpoints and remote upload sessions last up to seven days). Independent chunks upload with bounded concurrency (4 by default, configurable 1–8), saving checkpoints as blocks complete. Chunked downloads validate and persist completed blocks, resume after an app restart or later sync by fetching only missing blocks, and clear the local download cache after a successful commit. Legacy whole-file objects cannot resume per block.
- **Automatic three-way merge**: only for valid UTF-8 `.md` / `.canvas` text with a saved local base and non-overlapping edits on both sides. Both old versions enter Recovery before the merged result is written and uploaded. Overlapping edits, conflicting insertions, attachments, oversized files and overly complex diffs keep a conflict copy for the manual center. Preview may still show a conflict; auto-merge is attempted only during execution. After upgrading, local bases warm up at up to 32 files / 4 MiB per successful sync; a file without a base still falls back safely.
- **Joined devices**: manual Refresh plus refresh after authorization checks, window focus and periodic checks. Other devices offer Remove; this device offers Show one-time code.
- **Edit connection** is in the configuration area of a connected page. Unlike **Disconnect this device**, it does not first clear the sync code, key or baseline.
- **History**: times, strategy, status and counts only — no paths or note content.
- **Conflict center**: handle fresh or older `.sync-conflict-...` copies.
- **Recovery**: restore overwritten/deleted old versions. A first upload creates no recovery entry.
- **Clear cache**: only unreferenced ciphertext from interrupted uploads; never notes, credentials, authorized devices or Recovery.
- **Disconnect this device** first names the source, target and rejoin requirements. Cancel or closing the dialog changes nothing; only explicit confirmation clears the active source's local sync code/data key, configuration and baseline. Another configured cloud source is unaffected and remote ciphertext stays in the repository. Confirmation is blocked while sync is preparing or running.
- **Sync Obsidian configuration (.obsidian)**: opt-in, default unchecked. Only whitelisted core `.json` settings, `snippets/*.css`, `themes/` styles and static assets, and `icons/` SVG/PNG are eligible. `.obsidian/plugins/`, `data.json`, `workspace*.json`, caches, `types.json`, scripts and private data are never included. Takes effect on the next sync. When turned off, remote config entries and the previous config baseline remain dormant — nothing is deleted or overwritten until you opt in again.
- **Sync scope and filtering → Configure filters…**: by default all eight ordinary categories are enabled, with no size cap and no rules. Use quick presets (all ordinary files, notes only, notes + common attachments, single-file test), toggle categories, set a size cap, or build exclude/include-only rules from dropdowns and a pattern field. A non-empty include-only list is a whitelist within enabled categories; exclusions win. Supports wildcard, contains, exact and advanced regex, per-rule validation and hit counts. The live metadata-only estimate shows included totals, category counts and skip reasons; the read-only tester explains a sample path and size.
- Filter rules are local to this device. Excluded files are never deleted: old remote entries and the previous baseline remain dormant. On re-entry, a path present on only one side uploads or downloads instead of propagating a deletion; when both sides exist the old baseline enables a three-way comparison. `node_modules`, internal areas and unsafe hidden paths are always hard-excluded.

## Security and limits

- The data key is random. The long-term recovery code derives a wrapping key with Argon2id; the recovery code is never uploaded to OSS.
- For code-based connections, the data key is stored in Obsidian SecretStorage after the first successful unlock and reused by later previews/syncs; one-time-paired devices already used this storage. KDF parameters, recovery-code format and cloud key wrapping are unchanged.
- The local scan index stores paths, sizes, timestamps and content hashes only — never file contents — and is never uploaded. Desktop local/NAS, desktop OSS/S3 and mobile persist it per library in local `localStorage`. It skips re-reading files whose metadata is unchanged; changed metadata, corrupt caches or cleanup cause normal rehashing. Disconnecting this device removes the current library's scan index. The cache depends on filesystem and Obsidian index metadata: if an external tool writes directly while the host index has not updated, or changes content while preserving size, mtime and ctime, it may not notice immediately; clearing the index or restarting Obsidian forces a full re-read.
- Cloud AccessKey ID, Secret Access Key and optional Session Token stay in Obsidian SecretStorage. Share links never contain access keys, session tokens or the vault data key. The S3 Secret Access Key is never sent as request content; it is used locally to derive the SigV4 signature.
- Hidden paths beginning with `.` are excluded by default: `.obsidian`, `.git`, `.trash`, etc. Only after explicitly enabling config sync is the safe `.obsidian` whitelist scanned; plugin code/data, workspaces, caches, secrets, nested hidden paths and executable scripts remain excluded.
- In 1.x, revocation is cooperative: device records plus checks before sync and management actions. Strong revocation and key rotation are planned for 2.0.
- Large-file chunking is an explicit cross-device compatibility switch: every participating device must upgrade and enable it. Older clients cannot read newly chunked files and may report them as present remotely before a read fails. Disabling chunking or upgrading does not convert existing chunked files. Uploads are still read as a whole before chunking; mobile final writes, backups and Recovery copies may still hold one file in memory. Download staging has moved out of batch memory in local and mobile transactions, but this is not full streaming and peak memory is not bounded by chunk size alone. Legacy whole-file downloads cannot resume per block. Local merge bases and download chunks live in hidden directories, never sync, and download caches expire after seven days or are cleared after a successful commit.
- The S3-compatible layer accepts HTTPS only; plain http:// and self-signed services that cannot pass the current network layer's TLS validation are not supported. Configure Region, endpoint, addressing style, permissions and conditional-write support according to your provider's documentation.
- Alibaba Cloud OSS PutObject does not support standard If-Match / If-None-Match. When sync receives that `NotImplemented` response it uses a compatibility write, after checking the current generation/previous digest and reading the head back to verify this manifest. This does not provide the same atomic mutual exclusion as S3 conditional writes when multiple devices submit to one OSS library at the same time. Avoid triggering the same OSS library from several devices simultaneously; use an S3-compatible provider with If-Match / If-None-Match when strict conditional writes are required.
- Use only your own vault and a trusted bucket; least-privilege RAM credentials and OSS versioning are recommended.

## More

- [中文 README](README.md)
- [Architecture and sync flow](docs/ARCHITECTURE.md)
- [Changelog](CHANGELOG.md)
- [Versioning](docs/VERSIONING.md)
- [Publishing checklist](docs/PUBLISHING.md)
- [SnapVault Backup sibling plugin](https://github.com/StayCurrent/snapvault-backup)

## License and support

MIT License © StayCurrent. Every feature is free. If it helps you, you may optionally support development via [Afdian](https://afdian.com/a/staycurrent); sponsorship unlocks nothing.
