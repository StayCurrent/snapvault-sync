import { Modal, setIcon, type App, type IconName } from "obsidian";
import { msg } from "../i18n";
import type { MessageKey } from "../i18n/catalog";
import {
  compileSyncFilter, defaultSyncFilterSettings, normalizeSyncFilterSettings, SYNC_FILE_CATEGORIES, SYNC_FILTER_MAX_RULES_PER_ACTION, SYNC_FILTER_MAX_MEGABYTES, validateSyncFilterRule,
  type SyncFileCategory, type SyncFilterAnalysis, type SyncFilterRule, type SyncFilterRuleAction, type SyncFilterRuleError, type SyncFilterRuleMode, type SyncFilterRuleTarget, type SyncFilterSettings,
} from "../core/sync-filter";
import { createSectionHeading } from "./section-heading";
import { showSyncNotice } from "./sync-notice";

type FilterPreset = "custom" | "all" | "notes" | "daily" | "single";
const PRESETS: readonly FilterPreset[] = ["custom", "all", "notes", "daily", "single"];
const CATEGORY_ICONS: Record<SyncFileCategory, IconName> = { note: "file-text", image: "image", pdf: "file-type-2", office: "file-spreadsheet", audio: "music", video: "video", archive: "archive", other: "file" };
const ALL_CATEGORIES = Object.fromEntries(SYNC_FILE_CATEGORIES.map((category) => [category, true])) as Record<SyncFileCategory, boolean>;
const ACTIONS: readonly SyncFilterRuleAction[] = ["exclude", "include"];
const TARGETS: readonly SyncFilterRuleTarget[] = ["filename", "path"];
const MODES: readonly SyncFilterRuleMode[] = ["wildcard", "contains", "exact", "regex"];

interface SavedFilterFocus { path: string; start: number | null; end: number | null; }
function captureFilterFocus(root: HTMLElement): SavedFilterFocus | null {
  const active = root.ownerDocument.activeElement;
  if (!active || !root.contains(active) || !["INPUT", "TEXTAREA", "SELECT"].includes(active.tagName)) return null;
  const path: string[] = [];
  let current: Element | null = active;
  while (current && current !== root) {
    const parent: HTMLElement | null = current.parentElement; if (!parent) return null;
    let index = 1;
    for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) if (sibling.tagName === current.tagName) index += 1;
    path.unshift(`${current.tagName}:nth-of-type(${index})`); current = parent;
  }
  let start: number | null = null; let end: number | null = null;
  if (active.tagName === "INPUT" || active.tagName === "TEXTAREA") {
    try { const control = active as HTMLInputElement | HTMLTextAreaElement; start = control.selectionStart; end = control.selectionEnd; } catch { /* Some input types have no text selection. */ }
  }
  return { path: path.join(" > "), start, end };
}
function restoreFilterFocus(root: HTMLElement, saved: SavedFilterFocus | null): void {
  if (!saved?.path) return;
  const target = root.querySelector(`:scope > ${saved.path}`) as HTMLElement | null;
  if (!target) return;
  target.focus({ preventScroll: true });
  if ((target.tagName === "INPUT" || target.tagName === "TEXTAREA") && saved.start !== null && saved.end !== null) {
    try { (target as HTMLInputElement | HTMLTextAreaElement).setSelectionRange(saved.start, saved.end); } catch { /* Non-text inputs do not preserve a caret. */ }
  }
}

export interface SyncFilterModalOptions {
  app: App;
  initial: SyncFilterSettings;
  includeConfig: boolean;
  analyze: (settings: SyncFilterSettings, includeConfig: boolean) => Promise<SyncFilterAnalysis>;
  onSave: (settings: SyncFilterSettings, includeConfig: boolean) => void | Promise<void>;
}

/** Friendly, keyboard-operable rule editor backed by the pure sync-filter engine. */
export class SyncFilterModal extends Modal {
  private draft: SyncFilterSettings;
  private includeConfig: boolean;
  private preset: FilterPreset;
  private analysis: SyncFilterAnalysis | null = null;
  private analyzing = false;
  private analysisError: string | null = null;
  private analysisToken = 0;
  private builderAction: SyncFilterRuleAction = "exclude";
  private builderTarget: SyncFilterRuleTarget = "filename";
  private builderMode: SyncFilterRuleMode = "wildcard";
  private builderPattern = "";
  private builderError: SyncFilterRuleError | null = null;
  private testPath = "";
  private testSize = "1";
  private lastLimit = 50;
  private sizeError: string | null = null;
  private summaryEl?: HTMLElement;
  private testerResultEl?: HTMLElement;
  private footerStatusEl?: HTMLElement;
  private saveButton?: HTMLButtonElement;
  private recalcButton?: HTMLButtonElement;
  private totalCountEl?: HTMLElement;
  private typeCountEls: Partial<Record<SyncFileCategory, HTMLElement>> = {};
  constructor(private readonly options: SyncFilterModalOptions) { super(options.app); this.draft = normalizeSyncFilterSettings(options.initial); this.includeConfig = options.includeConfig; if (this.draft.maxFileSizeMB !== null) this.lastLimit = this.draft.maxFileSizeMB; this.preset = this.detectPreset(); }
  onOpen(): void { this.contentEl.addClass("snapvault-sync-view", "sv-filter-editor"); this.titleEl.setText(msg("filterUi.title")); this.render(); }
  onClose(): void { this.analysisToken += 1; this.contentEl.empty(); }
  private clone(): SyncFilterSettings { return normalizeSyncFilterSettings(this.draft); }
  private sameTypes(types: Record<SyncFileCategory, boolean>): boolean { return SYNC_FILE_CATEGORIES.every((category) => this.draft.types[category] === types[category]); }
  private detectPreset(): FilterPreset {
    if (this.draft.maxFileSizeMB === null && this.draft.rules.length === 0 && !this.includeConfig) {
      if (this.sameTypes(ALL_CATEGORIES)) return "all";
      if (this.sameTypes({ ...ALL_CATEGORIES, image: false, pdf: false, office: false, audio: false, video: false, archive: false, other: false })) return "notes";
      if (this.sameTypes({ ...ALL_CATEGORIES, audio: false, video: false, archive: false, other: false })) return "daily";
    }
    if (this.draft.maxFileSizeMB === null && !this.includeConfig && this.draft.rules.length === 1) { const r = this.draft.rules[0]!; if (r.action === "include" && r.target === "filename" && r.mode === "exact" && r.pattern === msg("filterUi.singleExampleFile")) return "single"; }
    return "custom";
  }
  private applyPreset(preset: FilterPreset): void {
    if (preset === "custom") { this.preset = "custom"; this.render(); return; }
    this.includeConfig = false; this.draft.maxFileSizeMB = null; this.draft.rules = []; let types: Record<SyncFileCategory, boolean>;
    if (preset === "all") types = { ...ALL_CATEGORIES };
    else if (preset === "notes" || preset === "single") types = { note: true, image: false, pdf: false, office: false, audio: false, video: false, archive: false, other: false };
    else types = { note: true, image: true, pdf: true, office: true, audio: false, video: false, archive: false, other: false };
    this.draft.types = types;
    if (preset === "single") this.draft.rules = [{ action: "include", target: "filename", mode: "exact", pattern: msg("filterUi.singleExampleFile") }];
    this.preset = preset; this.analysis = null; this.analysisError = null; this.builderError = null; this.render();
  }
  private changed(): void { this.preset = "custom"; this.analysis = null; this.analysisError = null; this.render(); }
  private render(): void {
    const previousShell = this.contentEl.querySelector<HTMLElement>(".sv-filter-shell");
    const previousScrollTop = previousShell?.scrollTop ?? 0;
    const savedFocus = captureFilterFocus(this.contentEl);
    this.contentEl.empty(); this.contentEl.addClass("snapvault-sync-view", "sv-filter-editor");
    const shell = this.contentEl.createDiv({ cls: "sv-filter-shell" });
    const top = shell.createDiv({ cls: "sv-filter-top" }); const mark = top.createDiv({ cls: "sv-filter-top-mark" }); setIcon(mark, "arrow-down-up"); const copy = top.createDiv({ cls: "sv-filter-top-copy" }); copy.createEl("strong", { text: msg("filterUi.title") }); copy.createEl("p", { text: msg("filterUi.subtitle") }); const local = top.createSpan({ cls: "sv-filter-local-pill" }); setIcon(local, "shield-check"); local.createSpan({ text: msg("filterUi.localOnly") });
    const layout = shell.createDiv({ cls: "sv-filter-layout" }); const main = layout.createDiv({ cls: "sv-filter-main" });
    this.renderPresets(main); this.renderTypes(main); this.renderSize(main); this.renderRules(main);
    const aside = layout.createDiv({ cls: "sv-filter-aside" }); const summary = aside.createDiv({ cls: "sv-filter-summary" }); this.summaryEl = summary; const tester = aside.createDiv({ cls: "sv-filter-tester" }); this.renderTester(tester);
    this.renderFooter(shell);
    this.drawSummary(); this.drawTester();
    restoreFilterFocus(this.contentEl, savedFocus);
    const restoreScroll = (): void => { if (shell.isConnected) shell.scrollTop = Math.min(previousScrollTop, Math.max(0, shell.scrollHeight - shell.clientHeight)); };
    restoreScroll(); window.requestAnimationFrame(restoreScroll);
    if (this.invalidRuleCount() === 0 && !this.sizeError) void this.requestAnalysis(); else { this.analyzing = false; this.updateFooter(); }
  }
  private section(parent: HTMLElement, icon: IconName, title: string, desc: string, cls: string): HTMLElement { const card = parent.createDiv({ cls: `sv-filter-card ${cls}` }); const mark = card.createDiv({ cls: "sv-filter-section-mark" }); setIcon(mark, icon); mark.setAttribute("aria-hidden", "true"); const copy = card.createDiv({ cls: "sv-filter-section-copy" }); copy.createEl("strong", { text: title }); copy.createEl("p", { text: desc }); return card; }
  private renderPresets(main: HTMLElement): void {
    const card = this.section(main, "sparkles", msg("filterUi.presetTitle"), msg("filterUi.presetDesc"), "sv-filter-presets"); const row = card.createDiv({ cls: "sv-filter-presets-row" });
    for (const preset of PRESETS) { const button = row.createEl("button", { cls: `sv-filter-preset${this.preset === preset ? " is-active" : ""}`, text: msg(`filterUi.preset.${preset}`) }); button.setAttribute("aria-pressed", String(this.preset === preset)); button.onclick = () => this.applyPreset(preset); }
    if (this.preset === "single") card.createDiv({ cls: "sv-filter-inline-hint", text: msg("filterUi.preset.singleHint") });
  }
  private renderTypes(main: HTMLElement): void {
    const card = this.section(main, "layout-grid", msg("filterUi.typesTitle"), msg("filterUi.typesDesc"), "sv-filter-types"); this.totalCountEl = card.createSpan({ cls: "sv-filter-count-pill", text: this.analysis ? msg("filterUi.typeCount", { count: this.analysis.totalFiles }) : "…" });
    const grid = card.createDiv({ cls: "sv-filter-type-grid" }); this.typeCountEls = {};
    for (const category of SYNC_FILE_CATEGORIES) { const label = grid.createEl("label", { cls: "sv-filter-type" }); const input = label.createEl("input", { attr: { type: "checkbox", "aria-label": msg(`filterUi.type.${category}`) } }); input.checked = this.draft.types[category]; const tick = label.createSpan({ cls: "sv-filter-tick" }); setIcon(tick, "check"); const icon = label.createSpan({ cls: "sv-filter-type-icon" }); setIcon(icon, CATEGORY_ICONS[category]); const text = label.createDiv({ cls: "sv-filter-type-copy" }); text.createEl("strong", { text: msg(`filterUi.type.${category}`) }); text.createEl("small", { text: msg(`filterUi.type.${category}Hint`) }); const count = label.createSpan({ cls: "sv-filter-type-count", text: this.analysis ? String(this.analysis.categoryCounts[category]) : "…" }); this.typeCountEls[category] = count; input.onchange = () => { this.draft.types[category] = input.checked; this.changed(); }; }
    const cfg = card.createDiv({ cls: "sv-filter-config-row" }); const cfgIcon = cfg.createSpan({ cls: "sv-filter-type-icon" }); setIcon(cfgIcon, "shield-check"); const cfgCopy = cfg.createDiv({ cls: "sv-filter-config-copy" }); cfgCopy.createEl("strong", { text: msg("filterUi.configTitle") }); cfgCopy.createEl("p", { text: msg("filterUi.configHint") }); const toggle = cfg.createEl("label", { cls: "sv-filter-switch" }); const cb = toggle.createEl("input", { attr: { type: "checkbox", "aria-label": msg("filterUi.configTitle") } }); cb.checked = this.includeConfig; toggle.createSpan({ cls: "sv-filter-slider" }); cb.onchange = () => { this.includeConfig = cb.checked; this.preset = "custom"; this.analysis = null; this.render(); };
  }
  private renderSize(main: HTMLElement): void {
    const enabled = this.draft.maxFileSizeMB !== null; const card = this.section(main, "ruler", msg("filterUi.sizeTitle"), msg("filterUi.sizeDesc"), "sv-filter-size"); const toggle = card.createEl("label", { cls: "sv-filter-switch sv-filter-size-switch" }); const cb = toggle.createEl("input", { attr: { type: "checkbox", "aria-label": msg("filterUi.sizeTitle") } }); cb.checked = enabled; toggle.createSpan({ cls: "sv-filter-slider" }); cb.onchange = () => { this.draft.maxFileSizeMB = cb.checked ? this.lastLimit : null; this.sizeError = null; this.changed(); };
    const line = card.createDiv({ cls: "sv-filter-size-line" }); line.createSpan({ cls: "sv-filter-size-label", text: msg("filterUi.sizeLabel") }); const choices = line.createDiv({ cls: "sv-filter-size-choices" });
    for (const size of [10, 50, 100]) { const chip = choices.createEl("button", { cls: `sv-filter-chip${enabled && this.draft.maxFileSizeMB === size ? " is-active" : ""}`, text: `${size} MB` }); chip.disabled = !enabled; chip.onclick = () => { this.draft.maxFileSizeMB = size; this.lastLimit = size; this.sizeError = null; this.changed(); }; }
    const box = line.createSpan({ cls: "sv-filter-number" }); const number = box.createEl("input", { attr: { type: "number", min: "0.1", max: String(SYNC_FILTER_MAX_MEGABYTES), step: "1", value: String(this.draft.maxFileSizeMB ?? this.lastLimit), "aria-label": msg("filterUi.sizeTitle") } }); number.disabled = !enabled; box.createSpan({ text: "MB" }); number.onchange = () => { const value = Number(number.value); if (!Number.isFinite(value) || value <= 0 || value > SYNC_FILTER_MAX_MEGABYTES) { this.sizeError = msg("filterUi.sizeTooMany"); this.preset = "custom"; this.analysis = null; this.render(); return; } this.draft.maxFileSizeMB = value; this.lastLimit = value; this.sizeError = null; this.preset = "custom"; this.analysis = null; this.render(); };
    const notes = card.createDiv({ cls: "sv-filter-note" }); if (this.sizeError) { notes.addClass("is-error"); const icon = notes.createSpan({ cls: "sv-filter-note-icon" }); setIcon(icon, "circle-alert"); notes.createSpan({ text: this.sizeError }); } else { const icon = notes.createSpan({ cls: "sv-filter-note-icon" }); setIcon(icon, "info"); notes.createSpan({ text: msg("filterUi.sizeNote") }); }
  }
  private drawSummary(): void {
    const el = this.summaryEl; if (!el) return; el.empty(); const head = el.createDiv({ cls: "sv-filter-summary-head" }); head.createSpan({ cls: "sv-filter-live-dot" }); head.createSpan({ text: msg("filterUi.summaryTitle") });
    if (this.analyzing) { const loading = el.createDiv({ cls: "sv-filter-summary-loading" }); loading.createSpan({ cls: "sv-filter-spinner" }); loading.createSpan({ text: msg("filterUi.summaryLoading") }); return; }
    if (this.analysisError) { el.createDiv({ cls: "sv-filter-summary-error", text: msg("filterUi.summaryFailed", { message: this.analysisError }) }); return; }
    const a = this.analysis; if (!a) return;
    this.totalCountEl?.setText(msg("filterUi.typeCount", { count: a.totalFiles })); for (const category of SYNC_FILE_CATEGORIES) this.typeCountEls[category]?.setText(String(a.categoryCounts[category])); const sizeCard = this.contentEl.querySelector<HTMLElement>(".sv-filter-size"); if (sizeCard && this.draft.maxFileSizeMB !== null) { const existing = sizeCard.querySelector<HTMLElement>(".sv-filter-size-count"); if (existing) existing.remove(); const count = sizeCard.createDiv({ cls: "sv-filter-inline-hint sv-filter-size-count", text: msg("filterUi.sizeSkipCount", { count: a.reasonCounts["too-large"] }) }); sizeCard.appendChild(count); }
    const big = el.createDiv({ cls: "sv-filter-summary-big" }); big.createEl("strong", { text: String(a.included) }); big.createSpan({ text: msg("filterUi.included") });
    el.createEl("p", { cls: "sv-filter-summary-lead", text: msg("filterUi.summaryLead", { total: a.totalFiles, excluded: a.excluded }) });
    const bar = el.createDiv({ cls: "sv-filter-summary-bar" }); const fill = bar.createDiv({ cls: "sv-filter-summary-fill" }); fill.setCssStyles({ width: `${a.totalFiles ? Math.round(a.included / a.totalFiles * 100) : 0}%` });
    const reasons = el.createDiv({ cls: "sv-filter-reasons" });
    const row = (cls: string, label: string, count: number): void => { const item = reasons.createDiv({ cls: `sv-filter-reason ${cls}` }); item.createSpan({ cls: "sv-filter-dot" }); item.createSpan({ cls: "sv-filter-reason-label", text: label }); item.createEl("strong", { text: String(count) }); };
    row("is-included", msg("filterUi.reason.included"), a.included); if (a.reasonCounts["type-disabled"] > 0) row("is-type", msg("filterUi.reason.type-disabled"), a.reasonCounts["type-disabled"]); if (a.reasonCounts["include-miss"] > 0) row("is-include", msg("filterUi.reason.include-miss"), a.reasonCounts["include-miss"]); if (a.reasonCounts["excluded-rule"] > 0) row("is-excluded", msg("filterUi.reason.excluded-rule"), a.reasonCounts["excluded-rule"]); if (a.reasonCounts["too-large"] > 0) row("is-size", msg("filterUi.reason.too-large"), a.reasonCounts["too-large"]);
    if (this.includeConfig && a.configIncluded > 0) el.createDiv({ cls: "sv-filter-inline-hint", text: msg("filterUi.summaryConfig", { count: a.configIncluded }) });
    const safe = el.createDiv({ cls: "sv-filter-safe-note" }); const shield = safe.createSpan({ cls: "sv-filter-safe-icon" }); setIcon(shield, "shield-check"); safe.createSpan({ text: msg("filterUi.safeNote") });
  }
  private async requestAnalysis(): Promise<void> {
    const token = ++this.analysisToken; this.analyzing = true; this.analysisError = null; this.drawSummary(); this.updateFooter();
    try { const result = await this.options.analyze(this.clone(), this.includeConfig); if (token !== this.analysisToken) return; this.analysis = result; } catch (error) { if (token !== this.analysisToken) return; this.analysisError = error instanceof Error ? error.message : String(error); } finally { if (token === this.analysisToken) { this.analyzing = false; this.drawSummary(); this.updateFooter(); } }
  }
  private renderRules(main: HTMLElement): void {
    const card = this.section(main, "list-filter", msg("filterUi.rulesTitle"), msg("filterUi.rulesDesc"), "sv-filter-rules"); card.createSpan({ cls: "sv-filter-case", text: msg("filterUi.caseInsensitive") });
    const list = card.createDiv({ cls: "sv-filter-rule-list" });
    for (const [index, rule] of this.draft.rules.entries()) {
      const error = validateSyncFilterRule(rule); const row = list.createDiv({ cls: `sv-filter-rule is-${rule.action}${error ? " has-error" : ""}` }); row.createSpan({ cls: `sv-filter-rule-badge is-${rule.action}`, text: msg(`filterUi.action.${rule.action}`) }); row.createSpan({ cls: "sv-filter-rule-scope", text: `${msg(`filterUi.target.${rule.target}`)} · ${msg(`filterUi.mode.${rule.mode}`)}` });
      const input = row.createEl("input", { cls: "sv-filter-rule-pattern", attr: { value: rule.pattern, "aria-label": msg("filterUi.rulesTitle"), spellcheck: "false" } }); input.value = rule.pattern;
      input.onchange = () => { rule.pattern = input.value; this.preset = "custom"; this.builderError = null; this.changed(); };
      if (error) row.createSpan({ cls: "sv-filter-rule-error", text: msg(`filterUi.error.${error}`) });
      else if (this.analysis) row.createSpan({ cls: "sv-filter-rule-hits", text: msg("filterUi.hits", { count: this.analysis.ruleHits[index] ?? 0 }) });
      if (!error) { const valid = row.createSpan({ cls: "sv-filter-rule-valid" }); setIcon(valid, "check"); valid.createSpan({ text: msg("filterUi.valid") }); }
      const remove = row.createEl("button", { cls: "sv-filter-icon-button", attr: { "aria-label": msg("filterUi.removeRule"), title: msg("filterUi.removeRule") } }); setIcon(remove, "trash-2"); remove.onclick = () => { this.draft.rules.splice(index, 1); this.changed(); };
    }
    const builder = card.createDiv({ cls: "sv-filter-builder" }); builder.createSpan({ cls: "sv-filter-builder-label", text: msg("filterUi.addRule") });
    const select = <T extends string>(values: readonly T[], current: T, prefix: string): HTMLSelectElement => { const box = builder.createEl("select", { cls: "sv-filter-select", attr: { "aria-label": msg("filterUi.addRule") } }); for (const value of values) { const option = box.createEl("option", { text: msg(`${prefix}.${value}` as MessageKey), value }); option.selected = value === current; } return box; };
    const action = select(ACTIONS, this.builderAction, "filterUi.action"); action.onchange = () => { this.builderAction = action.value as SyncFilterRuleAction; }; const target = select(TARGETS, this.builderTarget, "filterUi.target"); target.onchange = () => { this.builderTarget = target.value as SyncFilterRuleTarget; }; const mode = select(MODES, this.builderMode, "filterUi.mode"); mode.onchange = () => { this.builderMode = mode.value as SyncFilterRuleMode; };
    const pattern = builder.createEl("input", { cls: "sv-filter-pattern", attr: { placeholder: msg("filterUi.patternPlaceholder"), value: this.builderPattern, "aria-label": msg("filterUi.patternPlaceholder"), spellcheck: "false" } }); pattern.value = this.builderPattern; pattern.oninput = () => { this.builderPattern = pattern.value; };
    const add = builder.createEl("button", { cls: "sv-filter-add" }); setIcon(add, "plus"); add.createSpan({ text: msg("filterUi.addButton") }); add.onclick = () => { const rule: SyncFilterRule = { action: this.builderAction, target: this.builderTarget, mode: this.builderMode, pattern: this.builderPattern.trim() }; const error = validateSyncFilterRule(rule); if (error) { this.builderError = error; this.analysis = null; this.render(); return; } if (this.draft.rules.filter((item) => item.action === rule.action).length >= SYNC_FILTER_MAX_RULES_PER_ACTION) { this.builderError = "too-many-rules"; this.analysis = null; this.render(); return; } this.draft.rules.push(rule); this.builderPattern = ""; this.builderError = null; this.changed(); };
    if (this.builderError) card.createDiv({ cls: "sv-filter-rule-error sv-filter-builder-error", text: msg(`filterUi.error.${this.builderError}`) });
    card.createDiv({ cls: "sv-filter-note" }).createSpan({ text: msg("filterUi.includeNote") });
    if (!this.draft.rules.some((rule) => rule.action === "include")) card.createDiv({ cls: "sv-filter-rule-empty", text: msg("filterUi.noRules") });
  }
  private renderTester(container: HTMLElement): void {
    const head = container.createDiv({ cls: "sv-filter-tester-head" }); const icon = head.createSpan({ cls: "sv-filter-tester-icon" }); setIcon(icon, "flask-conical"); head.createEl("strong", { text: msg("filterUi.testerTitle") }); head.createSpan({ cls: "sv-filter-tester-readonly", text: msg("filterUi.testerReadonly") });
    container.createEl("label", { cls: "sv-filter-test-label", text: msg("filterUi.testerPath") }); const path = container.createEl("input", { cls: "sv-filter-test-input", attr: { type: "text", placeholder: "Notes/example.md", "aria-label": msg("filterUi.testerPath"), spellcheck: "false" } }); path.value = this.testPath; path.oninput = () => { this.testPath = path.value; this.drawTester(); };
    container.createEl("label", { cls: "sv-filter-test-label", text: msg("filterUi.testerSize") }); const size = container.createEl("input", { cls: "sv-filter-test-input", attr: { type: "number", min: "0", step: "0.1", value: this.testSize, "aria-label": msg("filterUi.testerSize") } }); size.value = this.testSize; size.oninput = () => { this.testSize = size.value; this.drawTester(); };
    this.testerResultEl = container.createDiv({ cls: "sv-filter-test-result" });
  }
  private drawTester(): void {
    const el = this.testerResultEl; if (!el) return; el.empty(); const path = this.testPath.trim(); if (!path) { el.addClass("is-hint"); el.setText(msg("filterUi.testerHint")); return; }
    const size = Number(this.testSize); if (!Number.isFinite(size) || size < 0) { el.removeClass("is-hint"); el.addClass("is-excluded"); el.setText(msg("filterUi.testerBadSize")); return; }
    const decision = compileSyncFilter(this.clone(), this.includeConfig).evaluate(path, Math.round(size * 1024 * 1024)); el.removeClass("is-hint"); el.toggleClass("is-included", decision.included); el.toggleClass("is-excluded", !decision.included); const icon = el.createSpan({ cls: "sv-filter-test-icon" }); setIcon(icon, decision.included ? "circle-check" : "circle-x"); const body = el.createDiv(); body.createEl("strong", { text: msg(decision.included ? "filterUi.testerIncluded" : "filterUi.testerExcluded") }); let detail: string;
    switch (decision.reason) {
      case "included": detail = msg("filterUi.testerCategory", { category: msg(`filterUi.type.${decision.category}`) }); break;
      case "excluded-rule": { const rule = this.draft.rules[decision.ruleIndex ?? -1]; detail = msg("filterUi.testerRuleRef", { index: (decision.ruleIndex ?? 0) + 1, text: `${msg(`filterUi.action.${rule?.action ?? "exclude"}`)} · ${rule?.pattern ?? ""}` }); break; }
      case "too-large": detail = msg("filterUi.reason.too-large"); break;
      default: detail = msg(`filterUi.reason.${decision.reason}` as "filterUi.reason.excluded-rule"); break;
    }
    body.createEl("small", { text: detail });
  }
  private invalidRuleCount(): number { return this.draft.rules.reduce((sum, rule) => sum + (validateSyncFilterRule(rule) ? 1 : 0), 0); }
  private renderFooter(shell: HTMLElement): void {
    const footer = shell.createDiv({ cls: "sv-filter-footer" }); const note = footer.createDiv({ cls: "sv-filter-footer-note" }); const icon = note.createSpan({ cls: "sv-filter-footer-icon" }); setIcon(icon, "shield-check"); note.createSpan({ text: msg("filterUi.footer") }); this.footerStatusEl = note.createSpan({ cls: "sv-filter-footer-status" });
    const actions = footer.createDiv({ cls: "sv-filter-footer-actions" }); const restore = actions.createEl("button", { cls: "sv-filter-btn is-text", text: msg("filterUi.restore") }); restore.onclick = () => { this.draft = defaultSyncFilterSettings(); this.includeConfig = false; this.sizeError = null; this.builderError = null; this.analysis = null; this.preset = "all"; this.render(); };
    const cancel = actions.createEl("button", { cls: "sv-filter-btn", text: msg("filterUi.cancel") }); cancel.onclick = () => this.close(); this.recalcButton = actions.createEl("button", { cls: "sv-filter-btn" }); setIcon(this.recalcButton, "refresh-cw"); this.recalcButton.createSpan({ text: msg("filterUi.recalculate") }); this.recalcButton.onclick = () => { this.analysis = null; this.analysisError = null; this.sizeError = null; void this.requestAnalysis(); };
    this.saveButton = actions.createEl("button", { cls: "mod-cta sv-filter-btn is-primary" }); setIcon(this.saveButton, "check"); this.saveButton.createSpan({ text: msg("filterUi.save") }); this.saveButton.onclick = () => void this.save();
    this.updateFooter();
  }
  private updateFooter(): void {
    const invalid = this.invalidRuleCount() > 0 || this.builderError !== null || this.sizeError !== null; const blocked = invalid || this.analyzing || this.analysisError !== null; if (this.saveButton) this.saveButton.disabled = blocked; if (this.recalcButton) this.recalcButton.disabled = this.analyzing;
    if (this.footerStatusEl) { let status = ""; if (this.builderError) status = msg(`filterUi.error.${this.builderError}`); else if (this.sizeError) status = this.sizeError; else { const index = this.draft.rules.findIndex((rule) => validateSyncFilterRule(rule) !== null); if (index >= 0) status = msg("filterUi.ruleErrorLine", { index: index + 1, reason: msg(`filterUi.error.${validateSyncFilterRule(this.draft.rules[index]!)!}`) }); } this.footerStatusEl.setText(status); }
  }
  private async save(): Promise<void> {
    if (this.invalidRuleCount() > 0 || this.builderError || this.sizeError || this.analyzing) return; const settings = normalizeSyncFilterSettings(this.draft); try { await this.options.onSave(settings, this.includeConfig); showSyncNotice(msg("filterUi.saved"), 7000); this.close(); } catch (error) { this.analysisError = error instanceof Error ? error.message : String(error); this.updateFooter(); showSyncNotice(msg("filterUi.saveFailed", { message: this.analysisError }), 9000); }
  }
}
