import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";

vi.mock("obsidian", () => {
  class Dummy {}
  return {
    Modal: Dummy, Notice: Dummy, Platform: { isDesktopApp: true }, Plugin: Dummy, PluginSettingTab: Dummy,
    Setting: Dummy, TFile: class TFile {}, TextComponent: Dummy, ToggleComponent: Dummy, ButtonComponent: Dummy,
    addIcon: () => {}, setIcon: () => {}, requestUrl: async () => { throw new Error("unexpected network request"); },
  };
});

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
}

function memoryAdapter(files: Map<string, Uint8Array>) {
  let stamp = 1000;
  const list = async (folder: string) => {
    const prefix = folder ? `${folder}/` : "";
    const directFiles: string[] = []; const children = new Set<string>();
    for (const filePath of files.keys()) {
      if (!filePath.startsWith(prefix)) continue;
      const rest = filePath.slice(prefix.length);
      if (!rest.includes("/")) directFiles.push(filePath);
      else children.add(`${prefix}${rest.split("/", 1)[0]}`);
    }
    return { files: directFiles.sort(), folders: [...children].sort() };
  };
  const exists = async (filePath: string) => files.has(filePath) || [...files.keys()].some((item) => item.startsWith(`${filePath}/`));
  return {
    async list(folder: string) { return list(folder); },
    async exists(filePath: string) { return exists(filePath); },
    async stat(filePath: string) { const value = files.get(filePath); return value ? { type: "file", mtime: stamp, ctime: stamp, size: value.byteLength } : null; },
    async readBinary(filePath: string) { const value = files.get(filePath); if (!value) throw new Error("ENOENT"); return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength); },
    async writeBinary(filePath: string, data: ArrayBuffer) { files.set(filePath, new Uint8Array(data).slice()); stamp += 1; },
    async read(filePath: string) { const value = files.get(filePath); if (!value) throw new Error("ENOENT"); return new TextDecoder().decode(value); },
    async write(filePath: string, data: string) { files.set(filePath, new TextEncoder().encode(data)); stamp += 1; },
    async remove(filePath: string) { if (!files.delete(filePath)) throw new Error("ENOENT"); stamp += 1; },
    async mkdir(folder: string) { if (!(await exists(folder))) files.set(`${folder}/.keep`, new Uint8Array()); },
    async rmdir(folder: string) { for (const key of [...files.keys()]) if (key.startsWith(`${folder}/`)) files.delete(key); },
    async rename(from: string, to: string) { const value = files.get(from); if (!value) throw new Error("ENOENT"); files.delete(from); files.set(to, value); },
  };
}

const vaultId = "abcdef0123456789abcdef0123456789";
const key = Uint8Array.from({ length: 32 }, (_, index) => index + 5);
let SnapVaultSyncPlugin: typeof import("../src/desktop-main").default;
const tempRoots: string[] = [];

beforeAll(async () => {
  (globalThis as any).window = { localStorage: new MemoryStorage() };
  ({ default: SnapVaultSyncPlugin } = await import("../src/desktop-main"));
});
beforeEach(() => { (globalThis as any).window = { localStorage: new MemoryStorage() }; });
afterEach(async () => { for (const root of tempRoots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

async function fixture() {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-desktop-conflict-")); tempRoots.push(repoRoot);
  const repo = new EncryptedLocalRepository(repoRoot, vaultId); await repo.initialize();
  const files = new Map<string, Uint8Array>(); const adapter = memoryAdapter(files);
  const plugin = Object.create(SnapVaultSyncPlugin.prototype) as any;
  plugin.app = { vault: { adapter, getAbstractFileByPath: () => null } };
  plugin.data = { localVaultId: vaultId, deviceId: "device-desktop-a1", preferences: { largeFileChunking: false } };
  plugin.knownLocalConflicts = new Set<string>();
  plugin.unlock = async () => ({ code: "", key, repo });
  return { repo, files, plugin };
}

const put = (files: Map<string, Uint8Array>, filePath: string, contents: string | Uint8Array): void => {
  files.set(filePath, typeof contents === "string" ? new TextEncoder().encode(contents) : contents.slice());
};
const decode = (files: Map<string, Uint8Array>, filePath: string): string => new TextDecoder().decode(files.get(filePath));

describe("desktop local/NAS conflict center", () => {
  it("scans adapter files, exposes text and binary conflicts, and applies all resolution actions with Recovery archives", async () => {
    const { repo, files, plugin } = await fixture();
    const original = "Notes/plan.md";
    const copy = "Notes/plan.sync-conflict-20261230-120000-device-a.md";
    put(files, original, "local version"); put(files, copy, "remote version");
    expect(await plugin.listConflicts()).toMatchObject([{ original, copy, text: true, originalSize: 13, copySize: 14 }]);
    expect(await plugin.readConflict(original, copy)).toEqual({ originalText: "local version", copyText: "remote version" });

    await plugin.resolveConflict(original, copy, "local");
    expect(files.has(copy)).toBe(false);
    expect(decode(files, original)).toBe("local version");
    expect(await plugin.listConflicts()).toEqual([]);
    expect((await repo.listRecovery(key)).some((item) => item.originalPath === copy && item.reason === "conflict-discarded")).toBe(true);

    const image = "assets/photo.png";
    const imageCopy = "assets/photo.sync-conflict-20261230-120000-device-a.png";
    put(files, image, new Uint8Array([1, 2, 3])); put(files, imageCopy, new Uint8Array([9, 8, 7, 6]));
    expect(await plugin.listConflicts()).toMatchObject([{ original: image, copy: imageCopy, text: false }]);
    await plugin.resolveConflict(image, imageCopy, "remote");
    expect([...(files.get(image) ?? [])]).toEqual([9, 8, 7, 6]);
    expect(files.has(imageCopy)).toBe(false);
    expect((await repo.listRecovery(key)).some((item) => item.originalPath === image && item.reason === "overwritten")).toBe(true);

    put(files, original, "base for merge"); put(files, copy, "remote for merge");
    await plugin.resolveConflict(original, copy, "merge", "user merged result");
    expect(decode(files, original)).toBe("user merged result");
    expect(files.has(copy)).toBe(false);
    const recovery = await repo.listRecovery(key);
    expect(recovery.some((item) => item.originalPath === original && item.reason === "merged")).toBe(true);
    expect(await plugin.listConflicts()).toEqual([]);
  });

  it("hides only the current version on keep-both and re-surfaces it after the copy changes", async () => {
    const { files, plugin } = await fixture();
    const original = "note.md"; const copy = "note.sync-conflict-20261230-120000-device-a.md";
    put(files, original, "local"); put(files, copy, "remote");
    expect(await plugin.listConflicts()).toHaveLength(1);
    await plugin.keepBothConflict(copy);
    expect(await plugin.listConflicts()).toEqual([]);
    await plugin.app.vault.adapter.writeBinary(copy, new TextEncoder().encode("remote changed again").buffer);
    // The in-memory adapter advances mtime on every write, just like the real adapter.
    expect(await plugin.listConflicts()).toHaveLength(1);
  });

  it("uses the shared full conflict center from the desktop status card, config row and result modal", async () => {
    const source = await fs.readFile(path.join(process.cwd(), "src/desktop-main.ts"), "utf8");
    expect(source).toContain('from "./ui/mobile-conflict-modal"');
    expect(source).toContain("openConflictCenter(): void");
    expect(source).toContain("const pendingConflicts = await this.plugin.listConflicts();");
    expect(source).toContain('msg("conflict.pending", { count: pendingConflicts.length })');
    expect(source).toContain("() => this.openConflictCenter()");
    expect(source).toContain("() => this.plugin.openConflictCenter()");
    expect(source).not.toContain("new MergeListModal(");
    expect(source).not.toContain("new ManualMergeModal(");
    expect(source).not.toContain("listMergeConflicts");
  });
});
