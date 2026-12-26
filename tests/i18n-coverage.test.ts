import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else if (entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}
/** 去掉注释后，业务代码中任何位置都不允许出现中文字符（含字符串、模板和正则）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

describe("禁止业务代码 CJK 字面量的自动检查", () => {
  it("除语言资源目录与 i18n.ts 外，src 中不得出现任何中文字符", async () => {
    const root = path.join(process.cwd(), "src");
    const resourceDir = path.join(root, "i18n") + path.sep;
    const resourceFile = path.join(root, "i18n.ts");
    const offenders: string[] = [];
    for (const file of await walk(root)) {
      if (file === resourceFile || file.startsWith(resourceDir)) continue;
      const lines = stripComments(await fs.readFile(file, "utf8")).split(/\r?\n/);
      lines.forEach((line, index) => { if (/[\u4e00-\u9fff]/.test(line)) offenders.push(`${path.relative(process.cwd(), file)}:${index + 1}: ${line.trim().slice(0, 160)}`); });
    }
    expect(offenders).toEqual([]);
  });

  it("新消息必须同时提供中英文；运行时自动迁移表也不得缺英文", async () => {
    const catalog = await import("../src/i18n/catalog");
    for (const [key, value] of Object.entries(catalog.MESSAGE_CATALOG)) { expect(value.zh, `${key} zh`).toBeTruthy(); expect(value.en, `${key} en`).toBeTruthy(); }
    const runtime = await import("../src/i18n/runtime.generated");
    expect(Object.keys(runtime.RUNTIME_MESSAGES).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(runtime.RUNTIME_MESSAGES)) { expect(value.zh, `${key} zh`).toBeTruthy(); expect(value.en, `${key} en`).toBeTruthy(); }
  });
});
