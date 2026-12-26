# Strong device revocation and key rotation — design gate for 2.0

Status: **deferred beyond 1.0; target 2.0. Not implemented in 0.1.x.** Current Remove device remains a cooperative soft revoke.

User decision (2026-12-26): ship cooperative soft revocation in 1.0. Strong revocation and key-epoch rotation remain a later upgrade and must not block the 1.0 scope.

## Why this cannot be a small patch

All authorized devices currently receive the same 32-byte vault data key. OSS uses one shared AccessKey. Removing a metadata record does not invalidate a copied key, and shared storage credentials cannot stop a modified client from deleting or corrupting objects. Strong revocation can protect **confidentiality of future content** from a removed honest client; it cannot erase data already downloaded or prevent a malicious credential holder from causing denial of service.

## Required format changes

1. Add a monotonically increasing key epoch to sealed records and the signed/encrypted main head.
2. Never try to decrypt a record with the wrong epoch: fail closed with a typed `keyEpochChanged` result and never overwrite the newer head.
3. Store per-device key envelopes. Each paired device registers an X25519 public key; the host wraps the epoch key separately for every authorized device. A removed device gets no new envelope.
4. Keep a separate recovery-code envelope for disaster recovery. Recovery-code changes must be atomic with key change from the user's point of view.
5. Define a migration state machine (`active-old`, `rotating`, `active-new`, `cleanup`) with idempotent resume.

## Rotation transaction

1. Verify actor is the current authorized host and recover any pending transaction.
2. Stop accepting normal sync writes; create a random new 32-byte epoch key and increment epoch.
3. Read and verify the complete current manifest under the old key.
4. Write all reachable blobs, sealed under the new epoch, to new immutable object keys. Recovery-area objects are already encrypted and indexed separately; their retention and re-wrapping policy must be explicit.
5. Build and validate a new main head referencing only new ciphertext digests, with new epoch and expected old ETag.
6. Publish new per-device envelopes only for the remaining authorized devices, plus a new recovery-code envelope.
7. Conditional-write the new head using `If-Match` on the old head. A concurrent write loses; never overwrite a different ETag.
8. Only after the head commits, expire old envelopes and schedule old-epoch object cleanup after a grace window. Cleanup failure must not invalidate the new head.
9. Removed devices fail closed on the new epoch. Devices kept offline but still authorized fetch their next envelope and new objects when they return; old cached plaintext remains and must be disclosed.

## Rollback and crash safety

- The old head and old objects stay readable until the new head commits.
- Any failure before head commit leaves old state authoritative; retry resumes idempotently.
- Any failure after head commit leaves new state authoritative; cleanup is retryable and never reverts the epoch.
- A journal stores only digests, epoch numbers, status and transaction ID—not plaintext or raw keys.
- Tests must inject failures before/after each write and simulate concurrent old-client commits.

## Offline devices and paired devices

- Authorized devices with the recovery code can derive/open the new recovery envelope on return, but still need explicit re-registration if their old data key is cached.
- Devices paired with only a raw data key must receive a device-specific new envelope bound to their registered public key. Without registered device keys they must be prompted to re-pair using the new one-time flow.
- An offline device that was already removed cannot be “updated”; it is intentionally excluded.

## OSS limitation

Because all clients currently share one AccessKey, encryption rotation does not revoke storage write/delete authority. Full adversarial revocation requires per-device short-lived write credentials or a server-enforcing broker. That is a separate backend project, not part of the 0.1.x local plugin. UI wording must not promise protection against a stolen OSS AccessKey.

## Implementation sequence

1. Versioned record format and epoch-aware open functions with cross-epoch tests.
2. Per-device X25519 envelopes and recovery envelope.
3. Read-only rotation simulation against in-memory OSS, then fault injection and concurrency tests.
4. Journaled apply for local/NAS, then OSS, then mobile backend.
5. UI: rotating state, offline migration instructions, re-pair requirement, rollback/cleanup outcomes.
6. Real OSS and multi-device acceptance before removing the cooperative-only wording.
