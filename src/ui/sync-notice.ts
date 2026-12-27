import { Notice } from "obsidian";
/** 统一右上角通知的视觉标记；原有自动消失与取消按钮行为保持不变。 */
export function showSyncNotice(message: string, duration?: number): Notice { const notice = new Notice(message, duration); notice.noticeEl?.addClass("snapvault-sync-notice"); return notice; }
/** Ensure a persistent progress notice is actually removed, not merely scheduled to fade. */
export function hideSyncProgressNotice(notice: Notice | undefined): void { if (!notice) return; try { notice.hide(); } catch { /* already closed */ } const element = notice.noticeEl as HTMLElement | undefined; if (element?.isConnected) element.remove(); }
