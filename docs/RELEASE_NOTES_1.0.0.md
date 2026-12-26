# SnapVault Sync 1.0.0 — feature release

Date: 2026-12-26. Previous feature line: 0.1.20.

## 1.0 scope

- End-to-end encrypted manual synchronization for Markdown and attachments.
- Desktop local folder / NAS encrypted repository and Alibaba Cloud OSS.
- Mobile pure-Web OSS synchronization (manual sync).
- Three strategies: two-way, local overwrites cloud, cloud overwrites local.
- New and no-baseline devices are restricted to two-way or cloud-overwrites-local until their first successful sync.
- Preflight, destructive-change confirmation, large-change warning, transaction rollback and encrypted 7-day recovery area.
- One-time six-digit device pairing with online approval, expiration, failed-attempt limit and single use.
- Recovery-code QR display.
- Conflict center for mobile/desktop OSS: text/Canvas compare and manual merge, attachment version choice, keep both.
- Desktop local text/Canvas manual merge.
- Compact direct device list, real computer/device names, last sync time, cooperative device removal.
- In-flight authorization checks: a removed device is cancelled while syncing and rechecked before head publication.
- Metadata-only local sync history, orphan encrypted-object cleanup, bilingual UI and the confirmed 1.0 main-page design.

## Security boundary stated explicitly

1.0 uses **cooperative soft revocation**. A removed normal client is no longer allowed to sync, including during an active sync. It does not rotate the shared data key, does not re-encrypt historical objects and cannot prevent a modified client or stolen OSS credential from decrypting old data or attempting storage denial of service.

Strong revocation with key epochs, per-device envelopes, full re-encryption and offline migration is deferred to the 2.0 upgrade. It is not a hidden 1.0 claim.

## Known limits

- Real Alibaba Cloud OSS and physical Android/iOS acceptance still require test credentials/devices; automated tests use in-memory OSS and simulated vault backends.
- If local sync state/baseline is erased, a returning old copy is treated as a new device. It cannot choose local-overwrites-cloud, but two-way initial sync can still treat local-only old files as additions; review the preflight before the first sync.
- Conflict center has no concurrent-edit detection or orphan-conflict recovery UI yet.
- Large files are not streamed/chunked; no resume or automatic network retry.
- Tombstone compaction and recovery bulk operations are future work.
- Sync history stays local to each device.

## Verification for this build

- TypeScript check passed.
- 21 test files / 80 tests passed.
- Strict source CJK check passed.
- Both desktop-only and universal entry bundles built and syntax-checked.
