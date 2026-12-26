# Versioning policy

- Current stable feature line: **1.0.x**.
- Routine updates, fixes and ordinary feature iterations increment the patch digit: 1.0.1 → 1.0.2 → 1.0.3.
- Do not move to 1.1.x for ordinary iterations.
- Minor-version changes are reserved for explicitly agreed major feature sets; major-version changes (for example 2.0) require a separately approved upgrade such as the strong-revocation format.
- Manifest, package, package-lock, UI version, README, CHANGELOG and release artifact names must use the same version.
- Release files belong in `release/`; superseded artifacts for a corrected version should be removed to prevent confusion.
