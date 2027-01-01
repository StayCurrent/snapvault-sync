import { describe, expect, it } from "vitest";
import { ObsidianMobileVaultBackend } from "../src/platform/obsidian-mobile-backend";

describe("mobile Vault directory enumeration", () => {
  it("walks independent folders with bounded concurrency and keeps the hidden-folder rules", async () => {
    const tree = new Map<string, { files: string[]; folders: string[] }>();
    const folders = Array.from({ length: 12 }, (_, index) => `folder-${index}`);
    tree.set("", { files: ["note.md"], folders: ["node_modules", ".git", ".obsidian", ...folders] });
    for (const folder of folders) tree.set(folder, { files: [`${folder}/file.md`], folders: [] });
    tree.set(".obsidian", { files: [".obsidian/app.json"], folders: [".obsidian/plugins", ".obsidian/cache", ".obsidian/workspaces", ".obsidian/snippets"] });
    tree.set(".obsidian/plugins", { files: [".obsidian/plugins/p/main.js"], folders: [] });
    tree.set(".obsidian/cache", { files: [".obsidian/cache/x.json"], folders: [] });
    tree.set(".obsidian/workspaces", { files: [".obsidian/workspaces/w.json"], folders: [] });
    tree.set(".obsidian/snippets", { files: [".obsidian/snippets/a.css"], folders: [] });

    let active = 0; let peak = 0;
    const adapter = {
      async list(directory: string) {
        active += 1; peak = Math.max(peak, active);
        try {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return tree.get(directory) ?? { files: [], folders: [] };
        } finally { active -= 1; }
      },
    };
    const backend = new ObsidianMobileVaultBackend({ adapter } as never);
    const files = (await backend.listFiles()).sort();
    expect(files).toEqual([
      ".obsidian/app.json",
      ".obsidian/snippets/a.css",
      "note.md",
      ...folders.map((folder) => `${folder}/file.md`),
    ].sort());
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
  });
  it("exposes an in-memory metadata index for ordinary files only", () => {
    const files = [
      { path: "note.md", stat: { size: 10, mtime: 100, ctime: 90 } },
      { path: "assets/img.png", stat: { size: 20, mtime: 200, ctime: 190 } },
      { path: ".obsidian/app.json", stat: { size: 30, mtime: 300, ctime: 290 } },
      { path: ".hidden.md", stat: { size: 40, mtime: 400, ctime: 390 } },
      { path: "node_modules/pkg/readme.md", stat: { size: 50, mtime: 500, ctime: 490 } },
      { path: "folder/.hidden/secret.md", stat: { size: 60, mtime: 600, ctime: 590 } },
    ];
    const backend = new ObsidianMobileVaultBackend({ getFiles: () => files } as never);
    const index = backend.fileIndex();
    expect([...index.keys()].sort()).toEqual(["assets/img.png", "note.md"]);
    expect(index.get("note.md")).toEqual({ size: 10, mtimeMs: 100, ctimeMs: 90 });
    const adapterOnly = new ObsidianMobileVaultBackend({ adapter: {} } as never);
    expect(adapterOnly.fileIndex().size).toBe(0);
  });
});
