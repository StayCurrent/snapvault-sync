import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("Obsidian community manifest description rules", () => {
  it("keeps the manifest description concise and free of prohibited wording", async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(process.cwd(), "manifest.json"), "utf8")) as { description: string };
    expect(manifest.description).not.toMatch(/obsidian/i);
    expect(manifest.description).not.toMatch(/this (is a )?plugin|this plugin allows/i);
    expect([...manifest.description].length).toBeLessThanOrEqual(250);
    expect(manifest.description).toMatch(/[.!?)]$/);
    expect(manifest.description).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
