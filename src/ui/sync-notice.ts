import { Notice } from "obsidian";
/** 统一右上角通知的视觉标记；原有自动消失与取消按钮行为保持不变。 */
export function showSyncNotice(message: string, duration?: number): Notice { const notice = new Notice(message, duration); notice.noticeEl?.addClass("snapvault-sync-notice"); return notice; }
