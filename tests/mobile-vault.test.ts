import { beforeEach, describe, expect, it } from "vitest";
import { scanMobileVault, writeMobileVaultFile, type MobileVaultBackend } from "../src/platform/mobile-vault";
import { setSyncLanguage } from "../src/i18n";

function memoryVault(): MobileVaultBackend & { files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  return {
    files,
    async listFiles() { return [...files.keys()].filter((p) => !p.startsWith(".snapvault-sync-staging/")); },
    async readBinary(p) { const value = files.get(p); if (!value) throw new Error("ENOENT " + p); return value; },
    async writeBinary(p, d) { files.set(p, d.slice()); },
    async exists(p) { return files.has(p) || dirs.has(p); },
    async remove(p) { files.delete(p); },
    async ensureFolder(p) { dirs.add(p); },
    async rename(a, b) { const value = files.get(a); if (!value) throw new Error("ENOENT"); files.delete(a); files.set(b, value); },
  };
}

describe("移动端 Vault 抽象层（纯 Web，无 Node fs）", () => {
  beforeEach(() => setSyncLanguage("zh"));
  it("只扫描笔记与附件，拒绝配置文件、隐藏路径、绝对路径和暂存目录泄漏", async () => {
    const v = memoryVault();
    const enc = new TextEncoder();
    await v.writeBinary("Notes/计划.md", enc.encode("手机笔记"));
    await v.writeBinary("assets/附件.png", Uint8Array.from([1, 2, 3]));
    await v.writeBinary(".obsidian/app.json", enc.encode("{}"));
    await v.writeBinary(".trash/old.md", enc.encode("old"));
    await v.writeBinary("Notes/.secret.md", enc.encode("hidden"));
    await v.writeBinary("C:\\absolute.md", enc.encode("bad"));
    const scanned = await scanMobileVault(v);
    expect(scanned.map((f) => f.path)).toEqual(["Notes/计划.md", "assets/附件.png"]);
    expect(scanned[0]).toMatchObject({ kind: "note", size: 12 });
    expect(scanned[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(scanned[1]!.kind).toBe("attachment");
  });
  it("写入先进入隐藏暂存，回读校验后 rename，且绝不覆盖已有笔记", async () => {
    const v = memoryVault(); const data = new TextEncoder().encode("新内容");
    await writeMobileVaultFile(v, "Notes/新.md", data);
    expect(new TextDecoder().decode(v.files.get("Notes/新.md"))).toBe("新内容");
    expect([...v.files.keys()].some((p) => p.startsWith(".snapvault-sync-staging/"))).toBe(false);
    await expect(writeMobileVaultFile(v, "Notes/新.md", new TextEncoder().encode("覆盖尝试"))).rejects.toThrow(/拒绝自动覆盖/);
    expect(new TextDecoder().decode(v.files.get("Notes/新.md"))).toBe("新内容");
    await expect(writeMobileVaultFile(v, "../escape.md", data)).rejects.toThrow(/不安全/);
    const c = new AbortController(); c.abort();
    await expect(scanMobileVault(v, c.signal)).rejects.toThrow();
  });
  it("配置同步显式启用后只扫描并允许写入安全的 .obsidian 设置与主题", async () => {
    const v = memoryVault(); const enc = new TextEncoder();
    for (const [p, t] of [[".obsidian/app.json", "{}"], [".obsidian/snippets/a.css", "x"], [".obsidian/themes/Theme/theme.css", "t"], [".obsidian/plugins/p/main.js", "code"], [".obsidian/plugins/p/data.json", "token"], [".obsidian/workspace.json", "{}"], [".obsidian/cache/x.json", "{}"], ["note.md", "ok"]] as const) await v.writeBinary(p, enc.encode(t));
    expect((await scanMobileVault(v)).map((f) => f.path)).toEqual(["note.md"]);
    expect((await scanMobileVault(v, undefined, true)).map((f) => f.path)).toEqual([".obsidian/app.json", ".obsidian/snippets/a.css", ".obsidian/themes/Theme/theme.css", "note.md"]);
    await writeMobileVaultFile(v, ".obsidian/snippets/new.css", enc.encode("new"), undefined, true);
    expect(v.files.has(".obsidian/snippets/new.css")).toBe(true);
    await expect(writeMobileVaultFile(v, ".obsidian/plugins/p/new.js", enc.encode("bad"), undefined, true)).rejects.toThrow();
    await expect(writeMobileVaultFile(v, ".obsidian/app.json", enc.encode("{"))).rejects.toThrow();
  });
});
