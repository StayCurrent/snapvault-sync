import { MESSAGE_CATALOG, type MessageKey, type MessageParams } from "./i18n/catalog";
import { RUNTIME_MESSAGES, type RuntimeMessageKey } from "./i18n/runtime.generated";
export type SyncUiLanguage = "zh" | "en";
/** 代码层默认英语；接入 UI 后由用户偏好或宿主语言覆盖。 */
let current: SyncUiLanguage = "en";
export function setSyncLanguage(language: SyncUiLanguage): void { current = language === "en" ? "en" : "zh"; }
export function getSyncLanguage(): SyncUiLanguage { return current; }
export function resolveSyncLanguage(preference: "auto" | SyncUiLanguage, hostLanguage?: string): SyncUiLanguage {
  if (preference !== "auto") return preference;
  const host = hostLanguage ?? (typeof window !== "undefined" ? (window.localStorage.getItem("language") || navigator.language) : "en");
  return host.toLowerCase().startsWith("en") ? "en" : "zh";
}
export function msg(key: MessageKey | RuntimeMessageKey, params: MessageParams = {}): string {
  let value: string = ({ ...MESSAGE_CATALOG, ...RUNTIME_MESSAGES } as Record<string, { zh: string; en: string }>)[key]![current];
  for (const [name, replacement] of Object.entries(params)) value = value.replaceAll(`{${name}}`, String(replacement));
  return value;
}

/** 静态文本节点的集中翻译表；新 key 必须同时保留中文原文和英文译义。 */
export const EN_STATIC: Record<string, string> = {
  "取消": "Cancel", "取消同步": "Cancel sync", "正在取消并回滚…": "Cancelling and rolling back…",
  "已是最新，无需同步。": "Everything is up to date.", "立即同步": "Sync now", "同步策略": "Sync strategy",
  "每次同步前显示预检": "Preview before every sync", "每次同步前确认": "Confirm before every sync",
  "双向同步（推荐）": "Two-way sync (recommended)", "本地覆盖云端": "Local overwrites cloud", "远端覆盖本地": "Remote overwrites local",
  "界面语言": "Language", "跟随 Obsidian": "Follow Obsidian", "简体中文": "简体中文", "打开冲突中心": "Open conflict center",
  "查看恢复区": "Open recovery area", "断开本机": "Disconnect this device", "创建新同步库": "Create sync library",
  "验证并加入": "Verify and join", "加入已有同步库": "Join an existing library", "OSS 连接": "OSS connection", "同步码": "Sync code",
  "已连接": "Connected", "已是最新": "Up to date", "保存合并结果并同步": "Save merged result and sync", "比较并手动合并": "Compare and merge manually",
  "恢复原路径": "Restore original path", "恢复为新文件名": "Restore as new file", "删除本地": "Delete local", "删除云端": "Delete remote",
  "冲突": "Conflict", "上传": "Upload", "下载": "Download", "新增": "New", "将上传到云端": "To upload", "将从云端下载": "To download",
  "冲突，保留两份": "Conflict — keep both", "未变化": "Unchanged", "从本地版重置": "Reset to local version", "从远端副本重置": "Reset to remote copy",
  "手动合并": "Manual merge", "冲突中心": "Conflict center", "恢复区": "Recovery area", "本地版本（只读参考）": "Local version (read-only)",
  "冲突副本（只读参考）": "Conflict copy (read-only)", "合并结果（可编辑）": "Merged result (editable)", "冲突与手动合并": "Conflicts and manual merge",
  "恢复区（保留 7 天）": "Recovery area (7 days)", "创建同步库": "Create sync library", "本地 / NAS 同步库位置": "Local / NAS sync library location",
  "已有同步库位置": "Existing sync library location", "确认并开始同步": "Confirm and start sync",
  "我已知晓上述删除，旧版本进入 7 天恢复区": "I understand the deletions; old versions enter the 7-day recovery area",
  "我确认超过 50% 的已有文件将变更": "I confirm that more than 50% of existing files will change",
  "请先确认删除与高比例变更警告。": "Confirm the deletion and large-change warnings first.",
  "最近没有可恢复的旧版本。": "There are no recent versions to restore.", "没有待手动合并的文本冲突。": "There are no text conflicts awaiting manual merge.",
  "仅支持阿里云 OSS；不读取本地目录、不同步配置与凭据。创建或加入后请妥善保存同步码。": "Alibaba Cloud OSS only. Local folders, configuration and credentials are not synced. Save your sync code safely after creating or joining a library.",
  "请填写 OSS Region 与 Bucket。": "Enter the OSS Region and Bucket.", "请填写 AccessKey ID 与 Secret。": "Enter the AccessKey ID and Secret.",
  "留空使用阿里云默认地域 Endpoint。": "Leave empty to use the default Alibaba Cloud regional endpoint.",
  "保存在 Obsidian 本机密钥存储，不写入 data.json 或同步库。": "Stored in Obsidian's local secret storage; never written to data.json or the sync library.",
  "Prefix（可选）": "Prefix (optional)", "Endpoint（可选）": "Endpoint (optional)",
  "关闭后普通安全双向同步直接执行；危险情况仍确认。": "When off, ordinary safe two-way sync runs directly; risky changes still require confirmation.",
  "每次开始前仍可确认；单向覆盖、删除、冲突与超过 50% 的已有文件变化必须确认。": "You can review before every run; one-way overwrite, deletion, conflicts and changes to more than 50% of existing files always require confirmation.",
  "从本地移除": "Remove locally", "从云端移除": "Remove remotely",
  "已加入": "Joined", "尚未同步": "Not synced yet", "已连接阿里云 OSS": "Connected to Alibaba Cloud OSS", "本机": "This device",
  "上次成功": "Last success", "桌面设备": "Desktop device", "手机": "Phone", "未知错误": "Unknown error",
  "打开 SnapVault Sync": "Open SnapVault Sync", "准备同步": "Review sync", "⚠ 冲突，保留两份": "⚠ Conflict — keep both",
  "↑ 上传": "↑ Upload", "↓ 下载": "↓ Download", " · 新增": " · New",
  "每次点击同步仍可选择本次策略；单向覆盖、删除与高比例变化始终需要确认。": "You can choose the strategy for each run. One-way overwrite, deletion and large changes always require confirmation.",
  "默认开启。关闭后普通双向同步可直接执行；风险情况仍会确认。": "On by default. When off, ordinary safe two-way sync runs directly; risky changes still require confirmation.",
  "查看并恢复被同步删除或覆盖的旧版本；到期项目会在后续同步时清理。": "View and restore old versions removed or overwritten by sync. Expired items are cleaned during a later sync.",
  "两端同时修改的文本会保留为冲突副本。可在此比较并编辑最终结果；不会自动合并正文。": "Text changed on both devices is kept as a conflict copy. Compare and edit the final result here; body text is never merged automatically.",
  "必须是知识库外的绝对路径；NAS 需先由操作系统挂载。": "Must be an absolute path outside the vault. Mount the NAS through the operating system first.",
  "例如 D:\\SnapVaultSync": "e.g. D:\\SnapVaultSync", "NAS 或同步文件夹的绝对路径": "Absolute path to the NAS or sync folder",
  "SnapVault Sync · 恢复区": "SnapVault Sync · Recovery area", "SnapVault Sync · 冲突中心": "SnapVault Sync · Conflict center",
  "冲突不会自动覆盖。图片、PDF、音频等二进制附件暂只保留两份，请人工选择保留哪一份后删除另一份。": "Conflicts never overwrite automatically. Binary attachments such as images, PDFs and audio are kept as two copies; choose which one to keep and delete the other manually.",
  "手动合并 · ": "Manual merge · ", "同步已取消": "Sync cancelled",
};
export function localizeText(text: string): string {
  if (current !== "en") return text;
  const trimmed = text.trim(); const mapped = EN_STATIC[trimmed]; return mapped ? text.replace(trimmed, mapped) : text;
}
/** 在渲染边界翻译静态文本与常见属性；动态句子必须在模板处调用 tr()/msg()。 */
export function localizeSyncDom(root: HTMLElement): void {
  if (current !== "en") return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const nodes: Node[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) { const value = node.nodeValue; if (!value || !/[\u4e00-\u9fff]/.test(value)) continue; const translated = localizeText(value); if (translated !== value) node.nodeValue = translated; }
  root.querySelectorAll<HTMLElement>("[placeholder], [aria-label], [title]").forEach((el) => { for (const attr of ["placeholder", "aria-label", "title"]) { const value = el.getAttribute(attr); if (value) el.setAttribute(attr, localizeText(value)); } });
}
