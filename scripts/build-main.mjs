import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

await build({
  absWorkingDir: root,
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "node:*"],
  platform: "browser",
  format: "cjs",
  target: "es2022",
  minify: true,
  outfile: "main.js",
  define: { __SNAPVAULT_DESKTOP_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "info",
});
