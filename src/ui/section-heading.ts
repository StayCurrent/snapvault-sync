import { Setting } from "obsidian";
import { splitClassTokens } from "./class-name-tokens";

/**
 * Obsidian community review requires section headings to be created with
 * Setting.setHeading(). The returned setting root keeps a plugin CSS class so
 * existing visual hierarchy and responsive spacing remain available.
 */
export function createSectionHeading(container: HTMLElement, text: string, classNames = ""): HTMLElement {
  const setting = new Setting(container).setName(text).setHeading();
  setting.settingEl.addClass("snapvault-sync-setting-heading");
  for (const className of splitClassTokens(classNames)) setting.settingEl.addClass(className);
  return setting.settingEl;
}
