# SnapVault Sync

> **1.0.5.** Test with a non-critical vault and test bucket only. This is not the stable release and is not a replacement for backups.

SnapVault Sync is the separate synchronized companion to **SnapVault Backup**. It shares no runtime state with Backup and uses a different encrypted namespace and amber-yellow brand.

## Included in 1.0.5

- End-to-end encrypted sync repository; passwordless random data key wrapped by a high-entropy recovery code.
- One-time pairing for adding a device: six digits, five-minute lifetime, online approval on an existing device, maximum three failed attempts, single successful use, X25519 ECDH plus XChaCha20-Poly1305.
- Desktop local folder / mounted NAS encrypted repository and Alibaba Cloud OSS.
- Mobile pure-Web OSS sync; desktop runtime is shipped separately from the universal entry.
- Bidirectional, local-overwrites-cloud, remote-overwrites-local plans with preflight review.
- Deletion and conflict warnings, >50% change confirmation, conflict copies, desktop text manual merge.
- Shared encrypted recovery area for seven days; restore original or a new name.
- Concurrent upload/download with adaptive limits, per-file/byte progress, cancellation, durable transactions and rollback.
- Device list, last-seen timestamps, recovery-code QR display.
- Chinese / English UI; source check bans CJK literals outside language resources.
- Pure-Web crypto and object-storage clients; Node modules are lazy-loaded on desktop only.

## Not yet production-complete

- Real Alibaba Cloud OSS and Android/iOS acceptance still required.
- Device removal/revocation and key rotation not implemented.
- Full visual redesign of remaining settings, modal, result and notice surfaces still in progress.
- Mobile conflict management, binary conflict choice and large-file chunking/streaming not complete.
- Tombstone pruning, network retry/backoff and a full sync-history screen remain future work.

See [docs/NEXT-VERSION-REQUIREMENTS.md](docs/NEXT-VERSION-REQUIREMENTS.md) and [docs/HANDOFF.md](docs/HANDOFF.md).
