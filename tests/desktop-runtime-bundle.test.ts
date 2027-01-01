import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("1.0.32 self-contained desktop runtime", () => {
  it("bundles the desktop implementation and loads it only inside the desktop branch", async () => {
    const mainSource = await read("src/main.ts");
    const desktopSource = await read("src/desktop-main.ts");
    const buildScript = await read("scripts/build-main.mjs");
    expect(mainSource).toContain('require("./desktop-main")');
    expect(mainSource).toContain("loaded.desktopRuntimeVersion !== this.manifest.version");
    expect(mainSource).not.toContain("desktop.js");
    expect(mainSource).not.toContain("node:module");
    expect(desktopSource).toContain("__SNAPVAULT_DESKTOP_VERSION__");
    expect(buildScript).toContain('external: ["obsidian", "node:*"]');
    expect(buildScript).toContain("__SNAPVAULT_DESKTOP_VERSION__");
  });

  it("does not request Node builtins while main.js initializes for mobile", async () => {
    const main = await read("main.js");
    expect(main).not.toContain("desktop.js");
    expect(main).toContain("desktopRuntimeVersion");
    expect(main).toContain("does not match plugin manifest");
    const calls: string[] = [];
    const Plugin = class {};
    const obsidian = new Proxy({}, {
      get(_target, key) {
        if (key === "Plugin") return Plugin;
        if (key === "Platform") return { isDesktopApp: false };
        if (key === "Notice") return class {};
        return class {};
      },
    });
    const context: Record<string, unknown> = {
      module: { exports: {} },
      exports: {},
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      Buffer,
      process,
      TextEncoder,
      TextDecoder,
      crypto: crypto.webcrypto,
      require(id: string) {
        calls.push(id);
        if (id === "obsidian") return obsidian;
        throw new Error(`unexpected top-level require: ${id}`);
      },
    };
    context.globalThis = context;
    context.window = context;
    context.document = {};
    vm.runInNewContext(main, context, { filename: "main.js" });
    expect(new Set(calls)).toEqual(new Set(["obsidian"]));
    expect(typeof (context.module as { exports: { default?: unknown } }).exports.default).toBe("function");
  });
});
