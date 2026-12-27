import { isSyncCandidatePath, isSyncConfigPath } from "./sync-scope";

/** Coarse user-facing file categories. Unknown extensions belong to "other". */
export type SyncFileCategory = "note" | "image" | "pdf" | "office" | "audio" | "video" | "archive" | "other";
export type SyncFileTypes = Record<SyncFileCategory, boolean>;
export type SyncFilterRuleAction = "include" | "exclude";
export type SyncFilterRuleTarget = "filename" | "path";
export type SyncFilterRuleMode = "wildcard" | "contains" | "exact" | "regex";
export interface SyncFilterRule { action: SyncFilterRuleAction; target: SyncFilterRuleTarget; mode: SyncFilterRuleMode; pattern: string; }
export interface SyncFilterSettings { version: 1; types: SyncFileTypes; maxFileSizeMB: number | null; rules: SyncFilterRule[]; }
export type SyncFilterRuleError = "empty" | "too-long" | "invalid-regex" | "filename-path-separator" | "too-many-rules";
export type SyncFilterReason = "included" | "config-included" | "config-disabled" | "hidden" | "type-disabled" | "include-miss" | "excluded-rule" | "too-large";
export interface SyncFilterDecision { included: boolean; reason: SyncFilterReason; category: SyncFileCategory; ruleIndex?: number; }
export interface SyncFilterCandidate { path: string; size: number; }
export interface SyncFilterAnalysis { totalFiles: number; included: number; excluded: number; categoryCounts: Record<SyncFileCategory, number>; includedByCategory: Record<SyncFileCategory, number>; reasonCounts: Pick<Record<SyncFilterReason, number>, "type-disabled" | "include-miss" | "excluded-rule" | "too-large">; configIncluded: number; configDisabled: number; ruleHits: number[]; }

export const SYNC_FILE_CATEGORIES: readonly SyncFileCategory[] = ["note", "image", "pdf", "office", "audio", "video", "archive", "other"];
export const SYNC_FILTER_MAX_RULES = 200;
export const SYNC_FILTER_MAX_RULES_PER_ACTION = 100;
export const SYNC_FILTER_MAX_PATTERN_LENGTH = 256;
export const SYNC_FILTER_MAX_MEGABYTES = 1024 * 1024;
const EXTENSIONS: Record<Exclude<SyncFileCategory, "other">, readonly string[]> = {
  note: ["md", "canvas"],
  image: ["png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "tif", "tiff", "heic", "heif", "ico"],
  pdf: ["pdf"],
  office: ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp"],
  audio: ["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus", "wma"],
  video: ["mp4", "mov", "mkv", "webm", "avi", "m4v", "mpg", "mpeg", "3gp"],
  archive: ["zip", "7z", "rar", "tar", "gz", "bz2", "xz", "tgz", "iso"],
};

export function defaultSyncFilterSettings(): SyncFilterSettings {
  return { version: 1, types: { note: true, image: true, pdf: true, office: true, audio: true, video: true, archive: true, other: true }, maxFileSizeMB: null, rules: [] };
}

/** Stable, case-insensitive category lookup shared by all platforms. */
export function classifySyncFileCategory(path: string): SyncFileCategory {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return "other";
  const ext = name.slice(dot + 1).toLowerCase();
  for (const category of ["note", "image", "pdf", "office", "audio", "video", "archive"] as const) if (EXTENSIONS[category].includes(ext)) return category;
  return "other";
}

function normalizePattern(pattern: string, target: SyncFilterRuleTarget, mode: SyncFilterRuleMode): string {
  const value = pattern.normalize("NFC");
  return target === "path" && mode !== "regex" ? value.replace(/\\/g, "/") : value;
}

function globBody(pattern: string): string {
  let out = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      let end = index;
      while (pattern[end + 1] === "*") end += 1;
      const count = end - index + 1;
      if (count >= 2) {
        if (pattern[end + 1] === "/") { out += "(?:.*/)?"; end += 1; } else out += ".*";
      } else out += "[^/]*";
      index = end;
    } else if (char === "?") out += "[^/]";
    else out += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Validate a single rule without touching the persisted settings. */
export function validateSyncFilterRule(rule: Pick<SyncFilterRule, "action" | "target" | "mode" | "pattern">): SyncFilterRuleError | null {
  const pattern = normalizePattern(rule.pattern.trim(), rule.target, rule.mode);
  if (!pattern) return "empty";
  if (pattern.length > SYNC_FILTER_MAX_PATTERN_LENGTH) return "too-long";
  if (rule.target === "filename" && pattern.includes("/")) return "filename-path-separator";
  if (rule.mode === "regex") { try { new RegExp(pattern, "i"); } catch { return "invalid-regex"; } }
  return null;
}

function normalizeRule(raw: unknown): SyncFilterRule | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<SyncFilterRule>;
  if (!["include", "exclude"].includes(value.action ?? "") || !["filename", "path"].includes(value.target ?? "") || !["wildcard", "contains", "exact", "regex"].includes(value.mode ?? "") || typeof value.pattern !== "string") return null;
  const rule: SyncFilterRule = { action: value.action as SyncFilterRuleAction, target: value.target as SyncFilterRuleTarget, mode: value.mode as SyncFilterRuleMode, pattern: normalizePattern(value.pattern.trim(), value.target as SyncFilterRuleTarget, value.mode as SyncFilterRuleMode) };
  return validateSyncFilterRule(rule) ? null : rule;
}

/** Normalize persisted state. Unknown/corrupt values fall back to permissive legacy behavior. */
export function normalizeSyncFilterSettings(raw: unknown): SyncFilterSettings {
  const defaults = defaultSyncFilterSettings();
  if (!raw || typeof raw !== "object") return defaults;
  const input = raw as Partial<SyncFilterSettings>;
  const types = { ...defaults.types };
  if (input.types && typeof input.types === "object") for (const category of SYNC_FILE_CATEGORIES) if (input.types[category] === false) types[category] = false;
  const size = input.maxFileSizeMB;
  const maxFileSizeMB = typeof size === "number" && Number.isFinite(size) && size > 0 && size <= SYNC_FILTER_MAX_MEGABYTES ? size : null;
  const rules: SyncFilterRule[] = []; let includes = 0; let excludes = 0;
  if (Array.isArray(input.rules)) for (const rawRule of input.rules.slice(0, SYNC_FILTER_MAX_RULES)) { const rule = normalizeRule(rawRule); if (!rule) continue; if (rule.action === "include") { if (includes >= SYNC_FILTER_MAX_RULES_PER_ACTION) continue; includes += 1; } else { if (excludes >= SYNC_FILTER_MAX_RULES_PER_ACTION) continue; excludes += 1; } rules.push(rule); }
  return { version: 1, types, maxFileSizeMB, rules };
}

export interface CompiledSyncFilter { settings: SyncFilterSettings; includeConfig: boolean; evaluate(path: string, size: number): SyncFilterDecision; ruleMatches(rule: SyncFilterRule, path: string): boolean; }

/** Compile rules once; scanner/plan reuse the returned evaluator for many files. */
export function compileSyncFilter(settingsInput: SyncFilterSettings, includeConfig: boolean): CompiledSyncFilter {
  const settings = normalizeSyncFilterSettings(settingsInput);
  const maxBytes = settings.maxFileSizeMB === null ? null : Math.floor(settings.maxFileSizeMB * 1024 * 1024);
  const compiled = settings.rules.map((rule) => {
    const pattern = normalizePattern(rule.pattern, rule.target, rule.mode).normalize("NFC");
    let regex: RegExp;
    if (rule.mode === "regex") regex = new RegExp(pattern, "i");
    else if (rule.mode === "wildcard") regex = new RegExp(`^${globBody(rule.target === "path" && pattern.endsWith("/") ? `${pattern}**` : pattern)}$`, "i");
    else if (rule.mode === "exact") regex = new RegExp(`^${escapeRegex(pattern)}$`, "i");
    else regex = new RegExp(escapeRegex(pattern), "i");
    return { rule, regex };
  });
  const ruleMatches = (rule: SyncFilterRule, path: string): boolean => {
    const index = settings.rules.indexOf(rule); if (index < 0) return false;
    const normalized = path.normalize("NFC");
    const subject = rule.target === "filename" ? normalized.slice(normalized.lastIndexOf("/") + 1) : normalized;
    return compiled[index]!.regex.test(subject);
  };
  const evaluate = (path: string, size: number): SyncFilterDecision => {
    const category = classifySyncFileCategory(path);
    if (isSyncConfigPath(path)) return includeConfig ? { included: true, reason: "config-included", category } : { included: false, reason: "config-disabled", category };
    if (!isSyncCandidatePath(path, false)) return { included: false, reason: "hidden", category };
    if (!settings.types[category]) return { included: false, reason: "type-disabled", category };
    const normalized = path.normalize("NFC");
    for (let index = 0; index < compiled.length; index += 1) {
      const item = compiled[index]!; if (item.rule.action !== "exclude") continue;
      const subject = item.rule.target === "filename" ? normalized.slice(normalized.lastIndexOf("/") + 1) : normalized;
      if (item.regex.test(subject)) return { included: false, reason: "excluded-rule", category, ruleIndex: index };
    }
    const includes = compiled.map((item, index) => ({ item, index })).filter(({ item }) => item.rule.action === "include");
    if (includes.length) { const hit = includes.find(({ item }) => item.regex.test(item.rule.target === "filename" ? normalized.slice(normalized.lastIndexOf("/") + 1) : normalized)); if (!hit) return { included: false, reason: "include-miss", category }; }
    if (maxBytes !== null && size > maxBytes) return { included: false, reason: "too-large", category };
    return { included: true, reason: "included", category };
  };
  return { settings, includeConfig, evaluate, ruleMatches };
}

/** Analyze local candidate metadata for the settings-page live calculation. */
export function analyzeSyncFilterCandidates(candidates: readonly SyncFilterCandidate[], settingsInput: SyncFilterSettings, includeConfig: boolean): SyncFilterAnalysis {
  const filter = compileSyncFilter(settingsInput, includeConfig); const settings = filter.settings;
  const categoryCounts = Object.fromEntries(SYNC_FILE_CATEGORIES.map((category) => [category, 0])) as Record<SyncFileCategory, number>;
  const includedByCategory = { ...categoryCounts }; const reasonCounts = { "type-disabled": 0, "include-miss": 0, "excluded-rule": 0, "too-large": 0 }; const ruleHits = settings.rules.map(() => 0);
  let totalFiles = 0, included = 0, configIncluded = 0, configDisabled = 0;
  for (const candidate of candidates) {
    const path = candidate.path.normalize("NFC");
    if (isSyncConfigPath(path)) { const decision = filter.evaluate(path, candidate.size); if (decision.included) configIncluded += 1; else configDisabled += 1; continue; }
    if (!isSyncCandidatePath(path, false)) continue;
    totalFiles += 1; const category = classifySyncFileCategory(path); categoryCounts[category] += 1;
    for (let index = 0; index < settings.rules.length; index += 1) { const rule = settings.rules[index]!; if (filter.ruleMatches(rule, path)) ruleHits[index] = (ruleHits[index] ?? 0) + 1; }
    const decision = filter.evaluate(path, candidate.size);
    if (decision.included) { included += 1; includedByCategory[category] += 1; }
    else if (decision.reason in reasonCounts) reasonCounts[decision.reason as keyof typeof reasonCounts] += 1;
  }
  return { totalFiles, included, excluded: totalFiles - included, categoryCounts, includedByCategory, reasonCounts, configIncluded, configDisabled, ruleHits };
}

/**
 * Baseline visible to planSync: dormant entries (paths excluded on earlier
 * runs) and currently filtered-out paths are omitted, so exclusions never look
 * like local deletions. A path re-entering scope therefore starts without a
 * baseline and can only upload, download or preserve a conflict copy.
 */
export function activeBaselineEntries(previous: Readonly<Record<string, { hash: string; size: number; dormant?: boolean }>>, filter: CompiledSyncFilter, localSizes: ReadonlyMap<string, number>, remoteSizes: ReadonlyMap<string, number> = new Map()): Record<string, { hash: string; size: number }> {
  const active: Record<string, { hash: string; size: number }> = {};
  for (const [path, entry] of Object.entries(previous)) {
    if (!filter.evaluate(path, localSizes.get(path) ?? entry.size).included) continue;
    // Re-entering path: only a three-way content comparison when both copies
    // still exist is safe. Missing-side cases use no baseline so they upload or
    // download instead of propagating a deletion that happened while excluded.
    if (entry.dormant && !(localSizes.has(path) && remoteSizes.has(path))) continue;
    active[path] = { hash: entry.hash, size: entry.size };
  }
  return active;
}

/**
 * Build the next persisted baseline. Entries currently outside the filter are
 * kept as dormant with their previous hash; committed remote copies are not
 * adopted for them. Re-entering paths become active again only after a
 * successful comparison without baseline deletion inference.
 */
export function nextFilteredBaseline(previous: Readonly<Record<string, { hash: string; size: number; dormant?: boolean }>>, committed: readonly { path: string; hash: string; size: number }[], filter: CompiledSyncFilter, localSizes: ReadonlyMap<string, number>): Record<string, { hash: string; size: number; dormant?: boolean }> {
  const next: Record<string, { hash: string; size: number; dormant?: boolean }> = {};
  for (const entry of committed) {
    const decision = filter.evaluate(entry.path, localSizes.get(entry.path) ?? entry.size);
    if (decision.included) next[entry.path] = { hash: entry.hash, size: entry.size };
  }
  for (const [path, value] of Object.entries(previous)) {
    if (next[path]) continue;
    const decision = filter.evaluate(path, localSizes.get(path) ?? value.size);
    if (!decision.included) next[path] = { hash: value.hash, size: value.size, dormant: true };
  }
  return next;
}
