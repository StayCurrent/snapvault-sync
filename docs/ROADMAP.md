# SnapVault Sync Roadmap

## Phase 0 — architecture and mobile probe

- Pure-Web SHA-256/HMAC/AEAD/random provider; parity with desktop.
- Obsidian `requestUrl` transport, Vault API read/write probe, IndexedDB state probe.
- E2EE key hierarchy and versioned sync object format ADRs.
- Multi-device deterministic simulator: partitions, retries, reorder, crash at every step.

## Phase 1 — single-device encrypted foundation (0.1.x alpha)

- Vault ID/device ID and envelope encryption.
- Content-addressed objects, FastCDC for large attachments, Merkle manifests.
- Implicit device/generation heads, idempotent retries, rebuild from remote.

## Phase 2 — desktop multi-device alpha (0.2.x)

- Local watcher + reconciliation scans.
- Rename identity, tombstones, cursors, conflict copies and three-way merge for notes.
- Durable apply journal, rollback, conflict center, history restore.

## Phase 3 — mobile beta (0.3.x)

- Mobile Vault writer, IndexedDB, foreground/resume sync.
- Memory-bounded transfers, cancellation, durable progress.
- Mobile read-only backup reader: verify and restore into a unique folder inside the current vault.
- No mobile backup execution and no local/NAS targets.

## Phase 4 — optional configuration sync (0.4.x)

- Opt-in whitelist for portable settings/themes/snippets.
- Never sync workspace layout, caches, or arbitrary secrets by default.
- Semantic JSON merge and conflict reporting; reload prompt after application.

## Phase 5 — beta and stable

- 0.5.0 public beta after soak/fault tests.
- 1.0.0 only after Android+iOS and multi-desktop convergence tests.
- SnapVault Suite 2.0 can describe the mature pair; it is not a single merged plugin.
