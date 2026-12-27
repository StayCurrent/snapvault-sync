/**
 * Pure-Web path policy shared by desktop local/NAS and OSS/mobile.
 * Ordinary hidden paths stay excluded. The opt-in config scope is intentionally
 * narrow: editable Obsidian settings plus presentation assets, never executable
 * plugin code, plugin data/secrets, volatile workspaces or caches.
 */
export const CONFIG_FOLDER = ".obsidian";
const PRESENTATION_FOLDERS = new Set(["snippets", "themes", "icons"]);
const PRESENTATION_EXTENSIONS: Record<string, ReadonlySet<string>> = {
  snippets: new Set([".css"]),
  themes: new Set([".css", ".png", ".jpg", ".jpeg", ".webp", ".svg", ".woff", ".woff2", ".ttf", ".otf"]),
  icons: new Set([".svg", ".png"]),
};
const VOLATILE_CONFIG_FILE = /^(?:workspaces?|workspace-mobile|cache|types)(?:\.|$)/i;

function safePathParts(relativePath: string): string[] | null {
  if (!relativePath || relativePath.includes("\\") || relativePath.startsWith("/") || relativePath.endsWith("/")) return null;
  const parts = relativePath.split("/");
  return parts.every((part) => part !== "" && part !== "." && part !== "..") ? parts : null;
}

/** Safe whitelist within .obsidian when the user explicitly enables config sync. */
export function isSyncConfigPath(relativePath: string): boolean {
  const parts = safePathParts(relativePath);
  if (!parts || parts.length < 2 || parts[0] !== CONFIG_FOLDER) return false;
  const rest = parts.slice(1);
  if (rest.some((part) => part.startsWith(".") || part === "node_modules")) return false;
  if (rest.length === 1) {
    const lower = rest[0]!.toLowerCase();
    return lower.endsWith(".json") && !VOLATILE_CONFIG_FILE.test(lower);
  }
  const folder = rest[0]!;
  if (!PRESENTATION_FOLDERS.has(folder)) return false;
  const lower = rest[rest.length - 1]!.toLowerCase();
  const ext = lower.slice(lower.lastIndexOf("."));
  return lower.includes(".") && PRESENTATION_EXTENSIONS[folder]!.has(ext);
}

/** Ordinary vault files are always eligible; .obsidian is eligible only through the safe subset. */
export function isSyncCandidatePath(relativePath: string, includeConfig = false): boolean {
  const parts = safePathParts(relativePath);
  if (!parts) return false;
  if (parts.every((part) => !part.startsWith("."))) return true;
  return includeConfig && isSyncConfigPath(relativePath);
}

/** Keep legacy baseline/remote config entries dormant while the opt-in is off. */
export function filterSyncEntries<T extends { path: string }>(entries: readonly T[], includeConfig = false): T[] {
  return entries.filter((entry) => isSyncCandidatePath(entry.path, includeConfig));
}

/**
 * Successful-sync baseline for the next three-way comparison. In-scope entries
 * come from the committed manifest. While config sync is off, the previous
 * config baseline stays dormant instead of adopting remote config versions that
 * were never downloaded locally.
 */
export function nextBaselineEntries(previous: Readonly<Record<string, { hash: string; size: number }>>, committed: readonly { path: string; hash: string; size: number }[], includeConfig: boolean): Record<string, { hash: string; size: number }> {
  const next: Record<string, { hash: string; size: number }> = {};
  for (const entry of committed) if (isSyncCandidatePath(entry.path, includeConfig)) next[entry.path] = { hash: entry.hash, size: entry.size };
  if (!includeConfig) for (const [path, value] of Object.entries(previous)) if (isSyncConfigPath(path)) next[path] = { hash: value.hash, size: value.size };
  return next;
}
