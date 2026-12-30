import { Modal, type App } from "obsidian";
import { isSyncActivityActive } from "../core/sync-activity";
import { msg } from "../i18n";

export interface DisconnectConfirmOptions {
  source: string;
  target: string;
  /** UI-level precheck state can block disconnect before the controller activity starts. */
  canConfirm?: () => boolean;
  onConfirm: () => Promise<void> | void;
}

/** Destructive-action confirmation used by local/NAS and both cloud sources. */
export class DisconnectConfirmModal extends Modal {
  private busy = false;
  private closed = false;
  constructor(app: App, private readonly options: DisconnectConfirmOptions) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("snapvault-sync-disconnect-confirm");
    this.contentEl.addClass("snapvault-sync-view");
    this.titleEl.setText(msg("disconnect.title"));
    this.contentEl.createEl("p", { cls: "snapvault-sync-disconnect-lead", text: msg("disconnect.desc") });
    const target = this.contentEl.createDiv({ cls: "snapvault-sync-disconnect-target" });
    target.createDiv({ cls: "snapvault-sync-disconnect-target-label", text: msg("disconnect.targetLabel") });
    target.createEl("strong", { text: `${this.options.source} · ${this.options.target}` });
    this.contentEl.createEl("p", { cls: "snapvault-sync-disconnect-effect", text: msg("disconnect.effect") });
    this.contentEl.createEl("p", { cls: "snapvault-sync-disconnect-rejoin", text: msg("disconnect.rejoin") });
    const error = this.contentEl.createDiv({ cls: "sv-danger snapvault-sync-disconnect-error is-hidden" });
    const actions = this.contentEl.createDiv({ cls: "snapvault-sync-disconnect-actions" });
    const cancel = actions.createEl("button", { text: msg("common.cancel") });
    const confirm = actions.createEl("button", { cls: "mod-warning", text: msg("disconnect.confirmAction") });
    const showError = (text: string): void => { error.setText(text); error.removeClass("is-hidden"); };
    cancel.onclick = () => this.close();
    confirm.onclick = async () => {
      if (this.busy) return;
      if (isSyncActivityActive() || (this.options.canConfirm && !this.options.canConfirm())) { showError(msg("disconnect.syncing")); return; }
      this.busy = true; cancel.disabled = true; confirm.disabled = true;
      confirm.setText(msg("disconnect.working"));
      try {
        await this.options.onConfirm();
        this.closed = true;
        this.close();
      } catch (caught) {
        this.busy = false; cancel.disabled = false; confirm.disabled = false; confirm.setText(msg("disconnect.confirmAction"));
        showError(caught instanceof Error ? caught.message : String(caught));
      }
    };
    window.setTimeout(() => { if (!this.closed && cancel.isConnected) cancel.focus(); }, 0);
  }
  onClose(): void { this.closed = true; }
}
