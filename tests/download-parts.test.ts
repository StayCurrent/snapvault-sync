import { describe, expect, it } from "vitest";
import { VaultBlobDownloadPartStore } from "../src/core/download-parts";
import type { MobileVaultBackend } from "../src/platform/mobile-vault";

function memoryBackend(files = new Map<string, Uint8Array>()): MobileVaultBackend & { files: Map<string, Uint8Array> } {
  const dirs = new Set<string>();
  const exists = async (path: string) => files.has(path) || dirs.has(path) || [...files.keys()].some((item) => item.startsWith(`${path}/`));
  return {
    files,
    async listFiles() { return [...files.keys()].filter((item) => !item.startsWith(".snapvault-sync-local/")); },
    async readBinary(path) { const value = files.get(path); if (!value) throw new Error("ENOENT"); return value.slice(); },
    async writeBinary(path, data) { files.set(path, data.slice()); },
    async exists(path) { return exists(path); },
    async remove(path) { files.delete(path); },
    async ensureFolder(path) { dirs.add(path); },
    async rename(from, to) { const value = files.get(from); if (!value) throw new Error("ENOENT"); files.delete(from); files.set(to, value); },
    async listAllFiles(prefix) { return [...files.keys()].filter((item) => item.startsWith(`${prefix}/`)); },
    async removeFolder(prefix) { for (const path of [...files.keys()]) if (path.startsWith(`${prefix}/`)) files.delete(path); dirs.delete(prefix); },
  };
}

const digest = "a".repeat(64); const hash = "b".repeat(64);

describe("local resumable download parts", () => {
  it("persists completed chunks across store instances and clears them after a successful commit", async () => {
    const backend = memoryBackend(); const first = new VaultBlobDownloadPartStore(backend);
    const part = new Uint8Array([1, 2, 3, 4]);
    await first.save(digest, hash, 0, part); await first.save(digest, hash, 1, new Uint8Array([5, 6]));
    const reopened = new VaultBlobDownloadPartStore(backend);
    expect(await reopened.load(digest, hash, 0, 4)).toEqual(part);
    expect(await reopened.load(digest, hash, 1, 2)).toEqual(new Uint8Array([5, 6]));
    expect(await reopened.load(digest, "c".repeat(64), 0, 4)).toBeNull();
    await reopened.clear(digest, hash);
    expect(await reopened.load(digest, hash, 0, 4)).toBeNull();
    expect([...backend.files.keys()].some((path) => path.includes("download-parts"))).toBe(false);
  });

  it("drops expired metadata and ignores corrupt or mismatched part records", async () => {
    const backend = memoryBackend(); const store = new VaultBlobDownloadPartStore(backend, 1000);
    await store.save(digest, hash, 0, new Uint8Array([1, 2]));
    const metaPath = [...backend.files.keys()].find((path) => path.endsWith("/meta.json"))!;
    const meta = JSON.parse(new TextDecoder().decode(backend.files.get(metaPath))) as { updatedAt: string };
    meta.updatedAt = new Date(Date.now() - 5000).toISOString(); backend.files.set(metaPath, new TextEncoder().encode(JSON.stringify(meta)));
    expect(await store.load(digest, hash, 0, 2)).toBeNull();
    await store.purgeExpired();
    expect([...backend.files.keys()].some((path) => path.includes("download-parts"))).toBe(false);
    await expect(store.load("bad", hash, 0, 2)).rejects.toThrow();
  });
});
