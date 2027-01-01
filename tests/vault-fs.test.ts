import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifySyncFile, isSyncCandidatePath, scanSyncVault, scanSyncVaultWithFilter } from "../src/core/vault-fs";

describe("desktop sync vault scanning", () => {
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-vault-")); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
  async function write(relative: string, content: string | Uint8Array): Promise<void> {
    const file = path.join(root, ...relative.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  it("includes notes and attachments but excludes config, hidden entries and caches", async () => {
    await write("Notes/计划.md", "中文内容");
    await write("Board.canvas", "{}");
    await write("assets/图.png", Uint8Array.from([1, 2, 3, 255]));
    await write("附件/文档.pdf", Uint8Array.from([4, 5]));
    await write(".obsidian/app.json", "{}");
    await write(".obsidian/plugins/x/data.json", "secret");
    await write(".trash/deleted.md", "old");
    await write(".git/config", "git");
    await write("Notes/.hidden.md", "hidden");
    await write(".DS_Store", "junk");
    const files = await scanSyncVault(root);
    expect(files.map((file) => file.path)).toEqual(["Board.canvas", "Notes/计划.md", "assets/图.png", "附件/文档.pdf"]);
    expect(files.find((file) => file.path === "Notes/计划.md")).toMatchObject({ size: Buffer.byteLength("中文内容"), kind: "note" });
    expect(files.find((file) => file.path === "assets/图.png")).toMatchObject({ size: 4, kind: "attachment" });
    for (const file of files) {
      expect(file.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(file.mtimeMs).toBeGreaterThan(0);
    }
  });

  it("skips symbolic links and never scans outside the vault", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-outside-"));
    await fs.writeFile(path.join(outside, "leak.md"), "outside");
    await write("inside.md", "inside");
    try {
      try {
        await fs.symlink(outside, path.join(root, "linked-dir"), process.platform === "win32" ? "junction" : "dir");
        await fs.symlink(path.join(outside, "leak.md"), path.join(root, "linked.md"));
      } catch { /* Symlink creation may require privileges on Windows; path filtering is still tested below. */ }
      const files = await scanSyncVault(root);
      expect(files.map((file) => file.path)).toEqual(["inside.md"]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("honors cancellation before reading and classifies only notes vs other attachments", async () => {
    await write("a.md", "a");
    const controller = new AbortController();
    controller.abort();
    await expect(scanSyncVault(root, controller.signal)).rejects.toThrow();
    expect(classifySyncFile("a.md")).toBe("note");
    expect(classifySyncFile("a.CANVAS")).toBe("note");
    expect(classifySyncFile("a.png")).toBe("attachment");
    expect(isSyncCandidatePath("../a.md")).toBe(false);
    expect(isSyncCandidatePath("/a.md")).toBe(false);
    expect(isSyncCandidatePath("a\\b.md")).toBe(false);
    expect(isSyncCandidatePath("folder/a.md")).toBe(true);
  });
  it("explicit opt-in scans only safe .obsidian config/appearance files and never plugin secrets", async () => {
    await write("同步知识.md", "hello"); await write(".obsidian/app.json", "{\"a\":1}"); await write(".obsidian/hotkeys.json", "{}");
    await write(".obsidian/snippets/theme.css", "body{}"); await write(".obsidian/themes/Solarized/theme.css", "x"); await write(".obsidian/icons/star.svg", "<svg/>");
    await write(".obsidian/plugins/demo/main.js", "code"); await write(".obsidian/plugins/demo/data.json", "{\"token\":\"secret\"}"); await write(".obsidian/plugins/snapvault-sync/data.json", "{\"hidden\":true}");
    await write(".obsidian/workspace.json", "{}"); await write(".obsidian/workspace-mobile.json", "{}"); await write(".obsidian/cache/index.json", "{}"); await write(".obsidian/snippets/evil.js", "code"); await write(".git/config", "git"); await write(".trash/a.md", "old");
    expect((await scanSyncVault(root)).map((f) => f.path)).toEqual(["同步知识.md"]);
    const optedIn = (await scanSyncVault(root, undefined, true)).map((f) => f.path);
    expect(optedIn).toEqual([".obsidian/app.json", ".obsidian/hotkeys.json", ".obsidian/icons/star.svg", ".obsidian/snippets/theme.css", ".obsidian/themes/Solarized/theme.css", "同步知识.md"].sort((a, b) => a < b ? -1 : a > b ? 1 : 0));
    expect(optedIn.some((p) => /plugins|workspace|cache|\.git|\.trash|data\.json|\.js$/.test(p))).toBe(false);
  });
  it("uses host file metadata for indexed files and falls back to fs.stat for missing entries", async () => {
    await write("indexed.md", "actual"); await write("fallback.md", "fallback");
    const actual = await fs.stat(path.join(root, "indexed.md"));
    const index = new Map<string, { size: number; mtimeMs: number; ctimeMs: number }>([["indexed.md", { size: actual.size, mtimeMs: 42, ctimeMs: 43 }]]);
    const scanned = await scanSyncVaultWithFilter(root, undefined, false, undefined, undefined, () => index);
    const indexed = scanned.files.find((file) => file.path === "indexed.md"); const fallback = scanned.files.find((file) => file.path === "fallback.md");
    expect(indexed).toMatchObject({ size: actual.size, mtimeMs: 42, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(fallback?.hash).toMatch(/^[0-9a-f]{64}$/); expect(fallback?.mtimeMs).toBeGreaterThan(0); expect(fallback?.mtimeMs).not.toBe(42);
  });
  it("walks nested folders with bounded concurrency while preserving deterministic results", async () => {
    for (let index = 0; index < 12; index += 1) await write(`folders/dir-${String(index).padStart(2, "0")}/note.md`, `folder-${index}`);
    const originalReaddir = fs.readdir; const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let active = 0; let peak = 0;
    (fs as unknown as { readdir: (...args: any[]) => Promise<unknown> }).readdir = async (...args: any[]) => {
      active += 1; peak = Math.max(peak, active);
      try { await delay(5); return await (originalReaddir as (...inner: any[]) => Promise<unknown>)(...args); } finally { active -= 1; }
    };
    try {
      const files = await scanSyncVault(root);
      expect(files.map((file) => file.path)).toEqual(Array.from({ length: 12 }, (_, index) => `folders/dir-${String(index).padStart(2, "0")}/note.md`));
      expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(8);
    } finally { (fs as unknown as { readdir: typeof fs.readdir }).readdir = originalReaddir; }
  });
});
