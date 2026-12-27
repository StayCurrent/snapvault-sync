# SnapVault Sync

[中文](README.md) · **English**

End-to-end encrypted multi-device sync for Obsidian. Use a desktop local folder / mounted NAS or Alibaba Cloud OSS; mobile devices sync through OSS. Your notes are encrypted before they leave the device, so the sync repository cannot read their contents.

> SnapVault Sync is the sync member of the **SnapVault family**. Pair it with its sibling plugin **[SnapVault Backup](https://github.com/StayCurrent/snapvault-backup)** for scheduled snapshots and recovery points. Backup preserves history; Sync keeps devices consistent. They use independent encrypted namespaces and do not overwrite each other.

## Screenshot

![SnapVault Sync English main screen: sync source, status, progress, actions and joined devices](docs/assets/screenshots/main-en.png)

The Status area keeps unresolved conflicts visible. **Resolve conflicts** opens the center immediately, including copies that Obsidian has not indexed yet:

![SnapVault Sync English conflict center: fresh conflict copies can be compared and merged, resolved in favor of either version, or kept as two copies](docs/assets/screenshots/conflicts-en.png)

## What happens during a sync?

![SnapVault Sync architecture: local notes, scan-preview-encrypt, local/NAS or OSS ciphertext storage, other devices decrypt; with review, conflict and recovery notes](docs/assets/architecture-en.svg)

1. **Scan and preview** — compare local files, the sync baseline and the remote manifest to produce upload, download, delete or conflict actions.
2. **Encrypt locally** — every file is authenticated-encrypted with XChaCha20-Poly1305 using a random data key. The remote side only sees ciphertext objects and an encrypted index.
3. **Transport ciphertext** — store it in a desktop local/NAS folder or Alibaba Cloud OSS. Mobile uses OSS.
4. **Apply on other devices** — approved devices download, verify, decrypt and commit changes locally with rollback on failure.
5. **Keep a safety net** — overwritten or deleted old versions enter the encrypted Recovery area first; concurrent edits produce a conflict copy.

## Highlights

- Three strategies: bidirectional, local overwrites cloud, cloud overwrites local.
- Optional pre-sync review. Turn it off to sync without preview/result dialogs: only a transient top-right Notice and live progress in the Status area.
- Live phase, item count, byte count and percentage while syncing; cancel anytime.
- Concurrent edits create a conflict copy. The Status area keeps a **Resolve conflicts** entry. Text conflicts support local version, cloud version, manual merge or keep both.
- Shared encrypted Recovery keeps overwritten/deleted versions for seven days. Restore to the original path or a new copy. History stores only times, strategy, status and counts.
- Add devices with a six-digit one-time code: five-minute lifetime, approval on an authorized device, at most three failures. OSS and local/NAS share the same cryptographic pairing protocol.
- Device management includes one-time codes, removing other devices and manual/automatic refresh. Removed devices return to a reauthorization-only page on the next sync or management action.
- **Optional configuration sync**, off by default. Enable it in Settings to sync a safe `.obsidian` subset: core settings, CSS snippets, themes and icons. Plugin code/`data.json`, workspaces, caches, secrets and executable files are always excluded.
- **Local sync scope and filters**: choose file categories, a per-file size limit, filename/path rules, quick presets, live estimation and a read-only rule tester. Rules stay on this device and apply on the next sync.
- Chinese / English UI, light / dark themes and responsive mobile layout.

## Quick start

### 1. Install

Until the community listing is approved, install manually:

1. Download `main.js`, `desktop.js`, `manifest.json` and `styles.css` from GitHub Releases.
2. Put them in `<your vault>/.obsidian/plugins/snapvault-sync/`.
3. Restart Obsidian, disable Restricted mode under Community plugins and enable **SnapVault Sync**.

**Start with a test vault and a test bucket.** Never keep only one copy of important notes in any sync tool; retain SnapVault Backup or another independent backup.

### 2. Pick and configure a sync source

Open `Settings → SnapVault Sync`. Use the source selector at the top; a badge beside the version always shows **Local / NAS** or **Alibaba Cloud OSS**.

| Source | Configuration | Notes |
|---|---|---|
| Local / NAS | Absolute path outside the vault, or a mounted NAS folder | Desktop only; works offline; both desktop devices must access the same repository |
| Alibaba Cloud OSS | Region, bucket, prefix, optional endpoint, AccessKey ID / Secret | Online desktop + mobile sync; use a RAM key restricted to the test bucket/prefix |

Run the connection test before creating or joining a library.

### 3. Create the library on the first device

- OSS: enter the OSS settings and choose **Create new sync library**.
- Local/NAS: enter the shared repository path and choose **Create new sync library**.

Store the long-term recovery code offline. It is for emergencies only, when no authorized device is available — not for everyday device pairing.

### 4. Add another device

OSS:

1. Existing device: `Joined devices → this device → Show one-time code` gives six digits.
2. It can also copy a share link containing region, bucket, prefix, endpoint and the current one-time code.
3. Enter the remaining AccessKey fields on the new device and paste the link, or type the six digits manually.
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
- With confirmation disabled, no preview or result dialog opens. Up-to-date, in-progress, success and failure feedback use the Status area and automatically fading top-right Notices.
- **Status**: connected source, last success, device name, live progress and pending conflict count.
- **Joined devices**: manual Refresh plus refresh after authorization checks, window focus and periodic checks. Other devices offer Remove; this device offers Show one-time code.
- **History**: times, strategy, status and counts only — no paths or note content.
- **Conflict center**: handle fresh or older `.sync-conflict-...` copies.
- **Recovery**: restore overwritten/deleted old versions. A first upload creates no recovery entry.
- **Clear cache**: only unreferenced ciphertext from interrupted uploads; never notes, credentials, authorized devices or Recovery.
- **Disconnect this device**: clears local configuration, keys and baseline; remote ciphertext stays in the repository.
- **Sync Obsidian configuration (.obsidian)**: opt-in, default unchecked. Only whitelisted core `.json` settings, `snippets/*.css`, `themes/` styles and static assets, and `icons/` SVG/PNG are eligible. `.obsidian/plugins/`, `data.json`, `workspace*.json`, caches, `types.json`, scripts and private data are never included. Takes effect on the next sync. When turned off, remote config entries and the previous config baseline remain dormant — nothing is deleted or overwritten until you opt in again.
- **Sync scope and filtering → Configure filters…**: by default all eight ordinary categories are enabled, with no size cap and no rules. Use quick presets (all ordinary files, notes only, notes + common attachments, single-file test), toggle categories, set a size cap, or build exclude/include-only rules from dropdowns and a pattern field. A non-empty include-only list is a whitelist within enabled categories; exclusions win. Supports wildcard, contains, exact and advanced regex, per-rule validation and hit counts. The live metadata-only estimate shows included totals, category counts and skip reasons; the read-only tester explains a sample path and size.
- Filter rules are local to this device. Excluded files are never deleted: old remote entries and the previous baseline remain dormant. On re-entry, a path present on only one side uploads or downloads instead of propagating a deletion; when both sides exist the old baseline enables a three-way comparison. `node_modules`, internal areas and unsafe hidden paths are always hard-excluded.

## Security and limits

- The data key is random. The long-term recovery code derives a wrapping key with Argon2id; the recovery code is never uploaded to OSS.
- OSS credentials stay in Obsidian SecretStorage. Share links never contain AccessKeys or the vault data key.
- Hidden paths beginning with `.` are excluded by default: `.obsidian`, `.git`, `.trash`, etc. Only after explicitly enabling config sync is the safe `.obsidian` whitelist scanned; plugin code/data, workspaces, caches, secrets, nested hidden paths and executable scripts remain excluded.
- In 1.x, revocation is cooperative: device records plus checks before sync and management actions. Strong revocation and key rotation are planned for 2.0.
- Large files are encrypted and transferred whole; chunking/resume is not yet implemented. Back up first and avoid very large attachments in this release.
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
