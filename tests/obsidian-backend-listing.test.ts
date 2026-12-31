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
});
