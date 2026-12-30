import { describe, expect, it } from "vitest";
import { MemoryMergeBaseStore, VaultMergeBaseStore } from "../src/core/merge-base";
import type { MobileVaultBackend } from "../src/platform/mobile-vault";
import { tryAutoMergeText } from "../src/core/auto-merge";
import { sha256 } from "@noble/hashes/sha2.js";
import { toHex } from "../src/core/sync-code";

function memoryBackend(files = new Map<string, Uint8Array>()): MobileVaultBackend {
  const dirs = new Set<string>();
  return {
    async listFiles() { return [...files.keys()].filter((item) => !item.startsWith(".snapvault-sync-local/")); },
    async readBinary(path) { const value = files.get(path); if (!value) throw new Error("ENOENT"); return value.slice(); },
    async writeBinary(path, data) { files.set(path, data.slice()); },
    async exists(path) { return files.has(path) || dirs.has(path) || [...files.keys()].some((item) => item.startsWith(`${path}/`)); },
    async remove(path) { files.delete(path); },
    async ensureFolder(path) { dirs.add(path); },
    async rename(from, to) { const value = files.get(from); if (!value) throw new Error("ENOENT"); files.delete(from); files.set(to, value); },
    async listAllFiles(prefix) { return [...files.keys()].filter((item) => item.startsWith(`${prefix}/`)); },
    async removeFolder(prefix) { for (const path of [...files.keys()]) if (path.startsWith(`${prefix}/`)) files.delete(path); dirs.delete(prefix); },
  };
}

describe("local merge-base cache and auto-merge attempt", () => {
  it("persists bases behind the local backend, validates paths, and prunes versions no longer in the manifest", async () => {
    const files = new Map<string, Uint8Array>(); const backend = memoryBackend(files);
    const base = new Uint8Array([1, 2, 3]); const hash = toHex(sha256(base));
    const first = new VaultMergeBaseStore(backend);
    await first.save(hash, base);
    const reopened = new VaultMergeBaseStore(backend);
    expect(await reopened.has(hash)).toBe(true);
    expect(await reopened.load(hash)).toEqual(base);
    await expect(reopened.save("bad", base)).rejects.toThrow();
    await reopened.prune(new Set());
    expect(await reopened.has(hash)).toBe(false);
  });

  it("merges only with a saved base and falls back for missing bases or invalid UTF-8", async () => {
    const store = new MemoryMergeBaseStore();
    const base = new TextEncoder().encode("a\nb\nc\n"); const baseHash = toHex(sha256(base));
    const local = new TextEncoder().encode("A\nb\nc\n"); const remote = new TextEncoder().encode("a\nb\nC\n");
    expect(await tryAutoMergeText({ path: "note.md", baseHash, baseStore: store, localData: local, remoteData: remote })).toMatchObject({ status: "fallback", reason: "no-base" });
    await store.save(baseHash, base);
    const merged = await tryAutoMergeText({ path: "note.md", baseHash, baseStore: store, localData: local, remoteData: remote });
    expect(merged.status).toBe("merged");
    if (merged.status === "merged") expect(new TextDecoder().decode(merged.data)).toBe("A\nb\nC\n");
    expect(await tryAutoMergeText({ path: "asset.png", baseHash, baseStore: store, localData: local, remoteData: remote })).toMatchObject({ status: "fallback", reason: "not-text" });
    expect(await tryAutoMergeText({ path: "note.md", baseHash, baseStore: store, localData: new Uint8Array([0xff]), remoteData: remote })).toMatchObject({ status: "fallback", reason: "encoding" });
    const corruptHash = "d".repeat(64); await store.save(corruptHash, new TextEncoder().encode("wrong base"));
    expect(await tryAutoMergeText({ path: "note.md", baseHash: corruptHash, baseStore: store, localData: local, remoteData: remote })).toMatchObject({ status: "fallback", reason: "no-base" });
  });
});
