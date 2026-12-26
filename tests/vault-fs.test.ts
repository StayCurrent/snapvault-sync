import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifySyncFile, isSyncCandidatePath, scanSyncVault } from "../src/core/vault-fs";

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
});
