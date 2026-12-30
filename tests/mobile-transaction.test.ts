import { describe, expect, it } from "vitest";
import { MobileSyncTransaction } from "../src/core/mobile-sync-transaction";
import type { MobileVaultBackend } from "../src/platform/mobile-vault";

function memoryBackend(files: Map<string, Uint8Array>): MobileVaultBackend {
  const dirs = new Set<string>();
  return {
    async listFiles() { return [...files.keys()]; },
    async readBinary(path) { const value = files.get(path); if (!value) throw new Error("ENOENT"); return value; },
    async writeBinary(path, data) { files.set(path, data.slice()); },
    async exists(path) { return files.has(path) || dirs.has(path); },
    async remove(path) { files.delete(path); },
    async ensureFolder(path) { dirs.add(path); },
    async rename(from, to) { const value = files.get(from); if (!value) throw new Error("ENOENT"); files.delete(from); files.set(to, value); },
    async listAllFiles(prefix) { return [...files.keys()].filter((path) => path.startsWith(`${prefix}/`)); },
    async removeFolder(prefix) { for (const path of [...files.keys()]) if (path.startsWith(`${prefix}/`)) files.delete(path); dirs.delete(prefix); },
  };
}

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => value ? new TextDecoder().decode(value) : undefined;

describe("mobile transaction commit intent", () => {
  it("preserves applied mobile changes when cloud commit confirmation is unknown", async () => {
    const files = new Map<string, Uint8Array>([["note.md", encode("old")]]);
    const backend = memoryBackend(files);
    const tx = new MobileSyncTransaction(backend);
    tx.stageWrite("note.md", encode("new local content"));
    await expect(tx.commit(async () => { throw new Error("connection reset"); }, { markCommitIntent: true, onEnterCommitIntent: () => {}, verifyCommit: async () => "unknown" })).rejects.toThrow();
    expect(decode(files.get("note.md"))).toBe("new local content");
    expect(await MobileSyncTransaction.recoverPending(backend)).toBe(1);
    expect(decode(files.get("note.md"))).toBe("new local content");
  });

  it("rolls back when the old head is explicitly confirmed", async () => {
    const files = new Map<string, Uint8Array>([["note.md", encode("old")]]);
    const backend = memoryBackend(files);
    const tx = new MobileSyncTransaction(backend);
    tx.stageWrite("note.md", encode("must rollback"));
    await expect(tx.commit(async () => { throw new Error("rejected"); }, { markCommitIntent: true, onEnterCommitIntent: () => {}, verifyCommit: async () => "not-committed" })).rejects.toThrow();
    expect(decode(files.get("note.md"))).toBe("old");
    expect(await backend.listAllFiles(".snapvault-sync-local")).toEqual([]);
  });
  it("persists a downloaded mobile file before commit and applies it without retaining all data in memory", async () => {
    const files = new Map<string, Uint8Array>([["note.md", encode("old")]]);
    const backend = memoryBackend(files);
    const tx = new MobileSyncTransaction(backend);
    await tx.stageWriteFile("note.md", encode("new from disk staging"));
    await tx.stageWriteFile("created.md", encode("created from disk staging"));
    expect(decode(files.get("note.md"))).toBe("old");
    expect(files.has("created.md")).toBe(false);
    await tx.commit();
    expect(decode(files.get("note.md"))).toBe("new from disk staging");
    expect(decode(files.get("created.md"))).toBe("created from disk staging");
    expect(await backend.listAllFiles(".snapvault-sync-local")).toEqual([]);
  });
  it("keeps persistent local caches while cleaning an orphan transaction preload after a crash", async () => {
    const files = new Map<string, Uint8Array>([["note.md", encode("old")]]);
    const backend = memoryBackend(files);
    await backend.ensureFolder(".snapvault-sync-local/merge-base"); await backend.writeBinary(".snapvault-sync-local/merge-base/keep.base", encode("base"));
    await backend.ensureFolder(".snapvault-sync-local/download-parts"); await backend.writeBinary(".snapvault-sync-local/download-parts/part.part", encode("part"));
    await backend.ensureFolder(".snapvault-sync-local/txn-orphan-preload/preload"); await backend.writeBinary(".snapvault-sync-local/txn-orphan-preload/preload/lost.part", encode("lost"));
    expect(await MobileSyncTransaction.recoverPending(backend)).toBe(0);
    expect(decode(files.get(".snapvault-sync-local/merge-base/keep.base"))).toBe("base");
    expect(decode(files.get(".snapvault-sync-local/download-parts/part.part"))).toBe("part");
    expect(await backend.exists(".snapvault-sync-local/txn-orphan-preload")).toBe(false);
  });
});
