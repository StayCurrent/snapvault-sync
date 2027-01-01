import { describe, expect, it } from "vitest";
import { VaultScanCache } from "../src/core/vault-scan-cache";
import { scanMobileVault, type MobileVaultBackend } from "../src/platform/mobile-vault";

interface MemoryEntry {
  data: Uint8Array;
  mtimeMs: number;
  ctimeMs: number;
}

function trackedBackend(entries = new Map<string, MemoryEntry>()): MobileVaultBackend & { entries: Map<string, MemoryEntry>; reads: number; resetReads(): void } {
  const dirs = new Set<string>();
  const backend = {
    entries,
    reads: 0,
    resetReads() { this.reads = 0; },
    async listFiles() { return [...entries.keys()].sort(); },
    async readBinary(path: string) { this.reads += 1; const entry = entries.get(path); if (!entry) throw new Error("ENOENT"); return entry.data.slice(); },
    async writeBinary(path: string, data: Uint8Array) { entries.set(path, { data: data.slice(), mtimeMs: Date.now(), ctimeMs: Date.now() }); },
    async exists(path: string) { return entries.has(path) || dirs.has(path) || [...entries.keys()].some((item) => item.startsWith(`${path}/`)); },
    async remove(path: string) { entries.delete(path); },
    async ensureFolder(path: string) { dirs.add(path); },
    async rename(from: string, to: string) { const value = entries.get(from); if (!value) throw new Error("ENOENT"); entries.delete(from); entries.set(to, value); },
    async listAllFiles(prefix: string) { return [...entries.keys()].filter((item) => item.startsWith(`${prefix}/`)); },
    async removeFolder(prefix: string) { for (const path of [...entries.keys()]) if (path.startsWith(`${prefix}/`)) entries.delete(path); dirs.delete(prefix); },
    async fileStat(path: string) { const entry = entries.get(path); if (!entry) throw new Error("ENOENT"); return { size: entry.data.byteLength, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs }; },
  };
  return backend;
}

describe("metadata-backed vault scan cache", () => {
  it("skips unchanged files, survives serialization, and rehashes only when metadata changes", async () => {
    const enc = new TextEncoder();
    const entries = new Map<string, MemoryEntry>([
      ["Notes/A.md", { data: enc.encode("alpha"), mtimeMs: 100, ctimeMs: 101 }],
      ["Assets/B.bin", { data: Uint8Array.from([1, 2, 3, 4]), mtimeMs: 200, ctimeMs: 201 }],
    ]);
    const backend = trackedBackend(entries);
    const cache = new VaultScanCache();
    const first = await scanMobileVault(backend, undefined, false, undefined, cache);
    expect(backend.reads).toBe(2);
    expect(cache.size).toBe(2);

    backend.resetReads();
    expect(await scanMobileVault(backend, undefined, false, undefined, cache)).toEqual(first);
    expect(backend.reads).toBe(0);

    const restored = new VaultScanCache();
    restored.load(JSON.parse(JSON.stringify(cache.toJSON())) as unknown);
    backend.resetReads();
    expect(await scanMobileVault(backend, undefined, false, undefined, restored)).toEqual(first);
    expect(backend.reads).toBe(0);

    const changed = entries.get("Assets/B.bin")!;
    changed.data = Uint8Array.from([9, 8, 7, 6]);
    changed.mtimeMs = 300;
    changed.ctimeMs = 301;
    backend.resetReads();
    const updated = await scanMobileVault(backend, undefined, false, undefined, cache);
    expect(backend.reads).toBe(1);
    expect(updated.find((entry) => entry.path === "Assets/B.bin")?.hash).not.toBe(first.find((entry) => entry.path === "Assets/B.bin")?.hash);
    expect(cache.get("Assets/B.bin", { size: 4, mtimeMs: 300, ctimeMs: 301 })).toBe(updated.find((entry) => entry.path === "Assets/B.bin")?.hash);
    expect(cache.get("Assets/B.bin", { size: 4, mtimeMs: 200, ctimeMs: 201 })).toBeUndefined();
  });

  it("prunes deleted paths and rejects malformed metadata instead of trusting it", async () => {
    const enc = new TextEncoder();
    const entries = new Map<string, MemoryEntry>([
      ["keep.md", { data: enc.encode("keep"), mtimeMs: 10, ctimeMs: 11 }],
      ["gone.md", { data: enc.encode("gone"), mtimeMs: 20, ctimeMs: 21 }],
    ]);
    const backend = trackedBackend(entries);
    const cache = new VaultScanCache();
    await scanMobileVault(backend, undefined, false, undefined, cache);
    entries.delete("gone.md");
    await scanMobileVault(backend, undefined, false, undefined, cache);
    expect(cache.size).toBe(1);
    expect(cache.get("gone.md", { size: 4, mtimeMs: 20, ctimeMs: 21 })).toBeUndefined();

    const loaded = new VaultScanCache();
    loaded.load([
      ["../escape.md", 4, 1, 1, "a".repeat(64)],
      ["/absolute.md", 4, 1, 1, "b".repeat(64)],
      ["bad-hash.md", 4, 1, 1, "not-a-hash"],
      ["bad-time.md", 4, 0, 1, "c".repeat(64)],
      ["valid.md", 4, 2, 3, "d".repeat(64)],
    ]);
    expect(loaded.size).toBe(1);
    expect(loaded.get("valid.md", { size: 4, mtimeMs: 2, ctimeMs: 3 })).toBe("d".repeat(64));
    expect(loaded.get("valid.md", { size: 4, mtimeMs: 2, ctimeMs: 4 })).toBeUndefined();
  });

  it("bounds parallel metadata and small-file reads while preserving sorted output", async () => {
    const enc = new TextEncoder(); const entries = new Map<string, MemoryEntry>();
    for (let index = 0; index < 24; index += 1) entries.set(`Note-${String(index).padStart(2, "0")}.md`, { data: enc.encode(`content-${index}`), mtimeMs: 1000 + index, ctimeMs: 2000 + index });
    const backend = trackedBackend(entries); const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let activeStats = 0; let peakStats = 0; let activeReads = 0; let peakReads = 0;
    const originalStat = backend.fileStat.bind(backend); const originalRead = backend.readBinary.bind(backend);
    backend.fileStat = async (path) => { activeStats += 1; peakStats = Math.max(peakStats, activeStats); try { await delay(5); return await originalStat(path); } finally { activeStats -= 1; } };
    backend.readBinary = async (path) => { activeReads += 1; peakReads = Math.max(peakReads, activeReads); try { await delay(5); return await originalRead(path); } finally { activeReads -= 1; } };
    const scanned = await scanMobileVault(backend, undefined, false, undefined, new VaultScanCache());
    expect(scanned.map((entry) => entry.path)).toEqual([...entries.keys()].sort());
    expect(peakStats).toBeGreaterThan(1); expect(peakStats).toBeLessThanOrEqual(8);
    expect(peakReads).toBeGreaterThan(1); expect(peakReads).toBeLessThanOrEqual(4);
  });
  it("uses host metadata and calls fileStat only for paths missing from the index", async () => {
    const enc = new TextEncoder(); const entries = new Map<string, MemoryEntry>();
    for (let index = 0; index < 12; index += 1) entries.set(`indexed-${index}.md`, { data: enc.encode(`content-${index}`), mtimeMs: 1000 + index, ctimeMs: 2000 + index });
    const backend = trackedBackend(entries); const cache = new VaultScanCache();
    const index = new Map<string, { size: number; mtimeMs: number; ctimeMs: number }>();
    for (const [path, entry] of entries) index.set(path, { size: entry.data.byteLength, mtimeMs: entry.mtimeMs, ctimeMs: entry.ctimeMs });
    let statCalls = 0; const originalStat = backend.fileStat.bind(backend);
    backend.fileStat = async (path) => { statCalls += 1; return originalStat(path); };
    backend.fileIndex = () => index;
    const first = await scanMobileVault(backend, undefined, false, undefined, cache);
    expect(first).toHaveLength(12); expect(statCalls).toBe(0);
    index.delete("indexed-3.md"); statCalls = 0; backend.resetReads();
    const second = await scanMobileVault(backend, undefined, false, undefined, cache);
    expect(second).toEqual(first); expect(statCalls).toBe(1); expect(backend.reads).toBe(0);
  });
});
