import { msg } from "../i18n";
export type UiLanguageChoice = "auto" | "zh" | "en";
/** 顶栏语言选择器：与 Backup 一致，品牌信息在左，紧凑选择器靠右。 */
export function renderLanguagePicker(parent: HTMLElement, current: UiLanguageChoice, onChange: (value: UiLanguageChoice) => void): void {
  const picker = parent.createDiv({ cls: "snapvault-sync-language-picker" }); picker.createEl("label", { cls: "snapvault-sync-language-label", text: msg("common.language") });
  const select = picker.createEl("select", { cls: "dropdown snapvault-sync-language" });
  for (const [value, text] of [["auto", msg("runtime.auto51")], ["zh", msg("runtime.auto52")], ["en", "English"]] as const) { const option = select.createEl("option", { text, value }); option.selected = current === value; }
  select.onchange = () => onChange(select.value === "zh" || select.value === "en" ? select.value : "auto");
}
