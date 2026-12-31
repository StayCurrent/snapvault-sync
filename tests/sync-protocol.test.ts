import { describe, expect, it } from "vitest";
import { createSyncManifest, openSyncRecord, sealSyncRecord, syncContentEqual, verifySyncManifest, type EncryptedJsonRecord } from "../src/core/sync-protocol";

const vaultId = "0123456789abcdef0123456789abcdef";
const hash = (char: string) => char.repeat(64);

describe("encrypted sync protocol records and manifests", () => {
  it("builds a deterministic canonical manifest and verifies its digest", () => {
    const input = { vaultId, generation: 3, deviceId: "device-abc123", createdAt: "2026-12-25T10:00:00.000Z", entries: [
      { path: "b.md", hash: hash("b"), size: 2 },
      { path: "a.md", hash: hash("a"), size: 1 },
    ], tombstones: { "old.md": { deletedAt: "2026-12-25T09:00:00.000Z", deviceId: "device-abc123", hash: hash("c") } } };
    const manifest = createSyncManifest(input);
    expect(manifest.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.entries.map((entry) => entry.path)).toEqual(["a.md", "b.md"]);
    expect(verifySyncManifest(structuredClone(manifest)).digest).toBe(manifest.digest);
    expect(createSyncManifest({ ...input, entries: [...input.entries].reverse() }).digest).toBe(manifest.digest);
  });

  it("rejects tampering, duplicate/escaping paths and invalid generations", () => {
    const manifest = createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "2026-12-25T10:00:00.000Z", entries: [{ path: "a.md", hash: hash("a"), size: 1 }] });
    expect(() => verifySyncManifest({ ...manifest, entries: [{ path: "evil.md", hash: hash("e"), size: 1 }] })).toThrow(/digest|canonical/);
    expect(() => verifySyncManifest({ ...manifest, generation: 2 })).toThrow(/digest/);
    expect(() => createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "x", entries: [{ path: "../evil.md", hash: hash("a"), size: 1 }] })).toThrow();
    expect(() => createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "x", entries: [{ path: "a.md", hash: hash("a"), size: 1 }, { path: "a.md", hash: hash("b"), size: 1 }] })).toThrow(/Duplicate/);
    expect(() => createSyncManifest({ vaultId, generation: 0, deviceId: "device-abc123", createdAt: "x", entries: [] })).toThrow(/generation/);
  });

  it("encrypts metadata records and binds them to vault, purpose and key", () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index);
    const secret = { device: "手机 · StayCurrent", path: "私密项目/计划.md", token: "not-on-disk" };
    const record = sealSyncRecord(key, vaultId, "manifest", secret);
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("私密项目");
    expect(serialized).not.toContain("not-on-disk");
    expect(openSyncRecord(key, vaultId, "manifest", record)).toEqual(secret);
    expect(() => openSyncRecord(key, vaultId, "devices", record)).toThrow();
    expect(() => openSyncRecord(key, "1".repeat(32), "manifest", record)).toThrow();
    expect(() => openSyncRecord(new Uint8Array(32), vaultId, "manifest", record)).toThrow();
    const tamperedCiphertext = (record.object.ciphertext.startsWith("A") ? "B" : "A") + record.object.ciphertext.slice(1);
    expect(() => openSyncRecord(key, vaultId, "manifest", { ...record, object: { ...record.object, ciphertext: tamperedCiphertext } })).toThrow();
    expect(record).toHaveProperty("keyId");
  });
  it("compares publishable content without treating generation or writer metadata as changes", () => {
    const entries = [{ path: "b.md", hash: hash("b"), size: 2 }, { path: "a.md", hash: hash("a"), size: 1 }];
    const tombstones = { "gone.md": { deletedAt: "2026-12-25T09:00:00.000Z", deviceId: "device-abc123", hash: hash("c") } };
    const first = createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "2026-12-25T10:00:00.000Z", entries, tombstones });
    const same = createSyncManifest({ vaultId, generation: 2, deviceId: "device-other1", createdAt: "2026-12-25T11:00:00.000Z", previousDigest: first.digest, entries: [...entries].reverse(), tombstones });
    expect(syncContentEqual(first, same)).toBe(true);
    const changedEntry = createSyncManifest({ vaultId, generation: 3, deviceId: "device-abc123", createdAt: "2026-12-25T12:00:00.000Z", entries: [{ ...entries[0]!, hash: hash("d") }, entries[1]!], tombstones });
    const changedTombstone = createSyncManifest({ vaultId, generation: 3, deviceId: "device-abc123", createdAt: "2026-12-25T12:00:00.000Z", entries, tombstones: { ...tombstones, "gone.md": { ...tombstones["gone.md"]!, deletedAt: "2026-12-25T10:30:00.000Z" } } });
    expect(syncContentEqual(first, changedEntry)).toBe(false); expect(syncContentEqual(first, changedTombstone)).toBe(false);
  });
});
