import { describe, expect, it } from "vitest";
import { activeBaselineEntries, analyzeSyncFilterCandidates, classifySyncFileCategory, compileSyncFilter, defaultSyncFilterSettings, nextFilteredBaseline, normalizeSyncFilterSettings, validateSyncFilterRule, type SyncFilterRule, type SyncFilterSettings } from "../src/core/sync-filter";
import { planSync } from "../src/core/sync-plan";

const rule = (action: SyncFilterRule["action"], target: SyncFilterRule["target"], mode: SyncFilterRule["mode"], pattern: string): SyncFilterRule => ({ action, target, mode, pattern });
const withRules = (rules: SyncFilterRule[], extra: Partial<SyncFilterSettings> = {}): SyncFilterSettings => ({ ...defaultSyncFilterSettings(), rules, ...extra });
const MB = 1024 * 1024;

describe("同步过滤设置与规则引擎", () => {
  it("默认保持原有行为：全部普通类型开启、无大小上限、无规则", () => {
    const defaults = defaultSyncFilterSettings();
    expect(Object.values(defaults.types).every(Boolean)).toBe(true); expect(defaults.maxFileSizeMB).toBeNull(); expect(defaults.rules).toEqual([]);
    expect(normalizeSyncFilterSettings(null)).toEqual(defaults); expect(normalizeSyncFilterSettings({ types: { note: "bad", image: false }, maxFileSizeMB: -1, rules: "bad" })).toMatchObject({ types: { note: true, image: false, pdf: true }, maxFileSizeMB: null, rules: [] });
  });
  it("按扩展名分类，未知或没有扩展名归入其他", () => {
    expect(classifySyncFileCategory("Notes/Plan.MD")).toBe("note"); expect(classifySyncFileCategory("Board.canvas")).toBe("note");
    expect(classifySyncFileCategory("img/photo.WEBP")).toBe("image"); expect(classifySyncFileCategory("doc.PDF")).toBe("pdf"); expect(classifySyncFileCategory("x/report.XLSX")).toBe("office");
    expect(classifySyncFileCategory("a/song.flac")).toBe("audio"); expect(classifySyncFileCategory("a/movie.mp4")).toBe("video"); expect(classifySyncFileCategory("a/backup.7z")).toBe("archive");
    expect(classifySyncFileCategory("README")).toBe("other"); expect(classifySyncFileCategory("data.json")).toBe("other"); expect(classifySyncFileCategory("Notes/.draft.md")).toBe("note");
  });
  it("类型开关、大小上限及边界值生效", () => {
    const settings = withRules([], { types: { ...defaultSyncFilterSettings().types, image: false }, maxFileSizeMB: 50 });
    const filter = compileSyncFilter(settings, false);
    expect(filter.evaluate("Notes/a.md", 1024)).toMatchObject({ included: true, reason: "included" });
    expect(filter.evaluate("img/a.png", 1024)).toMatchObject({ included: false, reason: "type-disabled" });
    expect(filter.evaluate("big.zip", 50 * MB)).toMatchObject({ included: true });
    expect(filter.evaluate("big.zip", 50 * MB + 1)).toMatchObject({ included: false, reason: "too-large" });
    expect(compileSyncFilter({ ...settings, types: { ...settings.types, other: false } }, false).evaluate("LICENSE", 5)).toMatchObject({ included: false, reason: "type-disabled" });
  });
  it("文件类型、路径通配符、文件名通配符、包含文字、精确和正则均可匹配", () => {
    const f = compileSyncFilter(withRules([rule("exclude", "filename", "wildcard", "~$*"), rule("exclude", "path", "wildcard", "Projects/Archive/**"), rule("exclude", "filename", "contains", "草稿"), rule("exclude", "filename", "exact", "private.key"), rule("exclude", "path", "regex", "/node_modules/|\\.tmp$")]), false);
    expect(f.evaluate("~$预算.docx", 2)).toMatchObject({ included: false, reason: "excluded-rule" });
    expect(f.evaluate("Projects/Archive/old.md", 2)).toMatchObject({ included: false, reason: "excluded-rule" });
    expect(f.evaluate("Projects/Archive/new/readme.md", 2)).toMatchObject({ included: false });
    expect(f.evaluate("Projects/新方案.md", 2)).toMatchObject({ included: true });
    expect(f.evaluate("Notes/我的草稿.md", 2)).toMatchObject({ included: false });
    expect(f.evaluate("private.key", 2)).toMatchObject({ included: false });
    expect(f.evaluate("private.key.bak", 2)).toMatchObject({ included: true });
    expect(f.evaluate("tmp/work.tmp", 2)).toMatchObject({ included: false });
    const md = compileSyncFilter(withRules([rule("exclude", "path", "wildcard", "**/*.md")]), false);
    expect(md.evaluate("root.md", 1)).toMatchObject({ included: false }); expect(md.evaluate("a/b/c.md", 1)).toMatchObject({ included: false }); expect(md.evaluate("a/b.md.bak", 1)).toMatchObject({ included: true });
    const folder = compileSyncFilter(withRules([rule("exclude", "path", "wildcard", "Assets/")]), false);
    expect(folder.evaluate("Assets/a.png", 1)).toMatchObject({ included: false }); expect(folder.evaluate("Assets2/a.png", 1)).toMatchObject({ included: true });
    expect(compileSyncFilter(withRules([rule("exclude", "filename", "wildcard", "*.MD")]), false).evaluate("A.md", 1)).toMatchObject({ included: false });
  });
  it("包含规则非空时成为白名单，排除始终优先", () => {
    const f = compileSyncFilter(withRules([rule("include", "path", "wildcard", "Projects/**"), rule("include", "filename", "exact", "同步知识.md"), rule("exclude", "path", "wildcard", "Projects/Secret/**")]), false);
    expect(f.evaluate("Projects/规划/2026.md", 2)).toMatchObject({ included: true });
    expect(f.evaluate("同步知识.md", 2)).toMatchObject({ included: true });
    expect(f.evaluate("Notes/other.md", 2)).toMatchObject({ included: false, reason: "include-miss" });
    expect(f.evaluate("Projects/Secret/key.md", 2)).toMatchObject({ included: false, reason: "excluded-rule" });
    // Type/category checks still gate includes; hard hidden/config safety is not bypassed.
    expect(compileSyncFilter(withRules([rule("include", "path", "wildcard", "**/*")], { types: { ...defaultSyncFilterSettings().types, image: false } }), false).evaluate("图.png", 1)).toMatchObject({ included: false, reason: "type-disabled" });
    expect(f.evaluate(".obsidian/plugins/x/data.json", 10)).toMatchObject({ included: false, reason: "hidden" });
    expect(f.evaluate(".obsidian/app.json", 10)).toMatchObject({ included: false, reason: "config-disabled" });
    const config = compileSyncFilter(f.settings, true); expect(config.evaluate(".obsidian/app.json", 10)).toMatchObject({ included: true, reason: "config-included" });
  });
  it("逐条校验拦截空规则、过长、文件名中的路径分隔符和非法正则，合法规则持久化规范化", () => {
    expect(validateSyncFilterRule(rule("include", "path", "regex", "[abc"))).toBe("invalid-regex");
    expect(validateSyncFilterRule(rule("include", "filename", "exact", "a/b.md"))).toBe("filename-path-separator");
    expect(validateSyncFilterRule(rule("include", "path", "wildcard", " "))).toBe("empty");
    expect(validateSyncFilterRule(rule("include", "path", "wildcard", "x".repeat(257)))).toBe("too-long");
    expect(validateSyncFilterRule(rule("exclude", "path", "wildcard", "Projects/**"))).toBeNull();
    const raw = { types: { note: true }, maxFileSizeMB: 25, rules: [rule("include", "path", "wildcard", "Projects\\**"), rule("exclude", "path", "regex", "["), { bogus: true }] };
    const normalized = normalizeSyncFilterSettings(raw); expect(normalized.rules).toEqual([rule("include", "path", "wildcard", "Projects/**")]); expect(normalized.maxFileSizeMB).toBe(25);
  });
  it("试算统计给出纳入、类型关闭、超限、排除和每条规则命中数", () => {
    const settings = withRules([rule("exclude", "path", "wildcard", "Projects/Archive/**"), rule("exclude", "filename", "wildcard", "~$*")], { types: { ...defaultSyncFilterSettings().types, audio: false }, maxFileSizeMB: 50 });
    const candidates = [{ path: "note.md", size: MB }, { path: "img.png", size: 2 * MB }, { path: "big.zip", size: 60 * MB }, { path: "Projects/Archive/old.md", size: MB }, { path: "~$doc.docx", size: MB }, { path: "song.mp3", size: MB }, { path: "LICENSE", size: 20 }];
    const a = analyzeSyncFilterCandidates(candidates, settings, false);
    expect(a).toMatchObject({ totalFiles: 7, included: 3, excluded: 4, configIncluded: 0, configDisabled: 0 });
    expect(a.categoryCounts).toMatchObject({ note: 2, image: 1, archive: 1, office: 1, audio: 1, other: 1 }); expect(a.includedByCategory).toMatchObject({ note: 1, image: 1, other: 1 });
    expect(a.reasonCounts).toEqual({ "type-disabled": 1, "include-miss": 0, "excluded-rule": 2, "too-large": 1 }); expect(a.ruleHits).toEqual([1, 1]);
  });
});

describe("过滤范围变化的休眠基线与防误删", () => {
  const old = { hash: "oldhash", size: 4 };
  it("排除路径不进入计划，远端旧版本在新 head 中保留，基线保留为 dormant", () => {
    const f = compileSyncFilter(withRules([rule("exclude", "filename", "wildcard", "*.jpg")]), false);
    const previous = { entries: { "a.md": { hash: "A1", size: 2 }, "photo.jpg": { ...old } } };
    const localSizes = new Map([["a.md", 2], ["photo.jpg", 4]]); // local still exists but is excluded
    expect(activeBaselineEntries(previous.entries, f, localSizes)).toEqual({ "a.md": { hash: "A1", size: 2 } });
    const committed = [{ path: "a.md", hash: "A1", size: 2 }, { path: "photo.jpg", hash: "REMOTE-B", size: 9 }];
    expect(nextFilteredBaseline(previous.entries, committed, f, localSizes)).toEqual({ "a.md": { hash: "A1", size: 2 }, "photo.jpg": { ...old, dormant: true } });
  });
  it("重新纳入时忽略休眠基线，因此排除期间的本地删除只会下载回来，不会删除远端", () => {
    const f = compileSyncFilter(defaultSyncFilterSettings(), false);
    const previous = { entries: { "return.md": { hash: "OLD", size: 3, dormant: true }, "normal.md": { hash: "N", size: 1 } } };
    const localSizes = new Map([["normal.md", 1]]);
    const active = activeBaselineEntries(previous.entries, f, localSizes);
    expect(active).toEqual({ "normal.md": { hash: "N", size: 1 } });
    const local = [{ path: "normal.md", hash: "N", size: 1 }]; const remote = [{ path: "normal.md", hash: "N", size: 1 }, { path: "return.md", hash: "REMOTE", size: 3 }];
    const plan = planSync("bidirectional", local, remote, { entries: active });
    expect(plan.actions).toContainEqual(expect.objectContaining({ kind: "download", path: "return.md" }));
    expect(plan.actions.some((action) => action.kind.startsWith("delete"))).toBe(false);
    const next = nextFilteredBaseline(previous.entries, remote, f, new Map([...localSizes, ["return.md", 3]]));
    expect(next["return.md"]).toEqual({ hash: "REMOTE", size: 3 });
  });
  it("超过大小上限也保持休眠，调高上限不会把排除期间发生的删除传播到远端", () => {
    const f = compileSyncFilter(withRules([], { maxFileSizeMB: 1 }), false);
    const previous = { entries: { "big.pdf": { hash: "SMALL-OLD", size: 500 }, "gone.md": { hash: "G", size: 1 } } };
    const localSizes = new Map([["big.pdf", 2 * MB]]); // local grew beyond limit, scanner excludes it
    const active = activeBaselineEntries(previous.entries, f, localSizes);
    expect(active).toEqual({ "gone.md": { hash: "G", size: 1 } });
    // gone.md is genuinely absent locally and remote too? if remote still exists while baseline normal, delete-local would be planned.
    // big.pdf must be preserved dormant, not adopted from the preserved remote head entry.
    const committed = [{ path: "big.pdf", hash: "REMOTE-OLD", size: 500 }];
    expect(nextFilteredBaseline(previous.entries, committed, f, localSizes)).toMatchObject({ "big.pdf": { hash: "SMALL-OLD", size: 500, dormant: true } });
    expect(nextFilteredBaseline(previous.entries, committed, f, localSizes)["gone.md"]).toBeUndefined();
  });
});
