import { Modal, Setting, type App, type ButtonComponent, type ToggleComponent } from "obsidian";
import { msg } from "../i18n";
import type { CloudConnection, CloudCredentialInput, CloudProvider } from "../core/cloud-connection";
import type { CloudLibrarySummary } from "../core/cloud-library-discovery";
import { sameCloudTarget, type ConnectionEditInput, type ConnectionEditValidation } from "../core/connection-edit";
import { showSyncNotice } from "./sync-notice";

export interface ConnectionEditController {
  readonly provider: CloudProvider;
  currentConnection(): CloudConnection | null;
  credentialSummary(): { accessKeyId: string; hasSecret: boolean; hasSessionToken: boolean } | null;
  validateConnectionEdit(input: ConnectionEditInput, signal?: AbortSignal): Promise<ConnectionEditValidation>;
  saveConnectionEdit(input: ConnectionEditInput, signal?: AbortSignal): Promise<void>;
  switchToNewLocation(input: ConnectionEditInput, signal?: AbortSignal): Promise<CloudLibrarySummary>;
}

export class ConnectionEditModal extends Modal {
  private busy = false;
  private closed = false;
  private readonly abort = new AbortController();
  constructor(app: App, private readonly controller: ConnectionEditController, private readonly onSaved: () => void) { super(app); }

  onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("snapvault-sync-connection-edit-modal");
    this.contentEl.addClass("snapvault-sync-view");
    this.titleEl.setText(msg("connectionEdit.title"));
    const current = this.controller.currentConnection();
    if (!current) { this.contentEl.createEl("p", { cls: "sv-danger", text: msg("mobile.notConnected") }); return; }
    const body = this.contentEl.createDiv({ cls: "snapvault-sync-connection-edit-body" });
    const hints = this.controller.credentialSummary();
    let region = current.region;
    let bucket = current.bucket;
    let prefix = current.prefix;
    let endpoint = current.endpoint ?? "";
    let accessKeyId = hints?.accessKeyId ?? "";
    let secret = "";
    let token = "";
    let clearToken = false;
    let pathStyle = current.pathStyle !== false;
    const hasStoredSecret = hints?.hasSecret === true;
    const hasStoredToken = hints?.hasSessionToken === true;
    const provider = this.controller.provider;
    const input = (): ConnectionEditInput => ({
      connection: {
        provider, region: region.trim(), bucket: bucket.trim(), prefix: prefix.trim(),
        ...(endpoint.trim() ? { endpoint: endpoint.trim() } : {}),
        ...(provider === "s3" ? { pathStyle } : {}),
      },
      credential: {
        accessKeyId, ...(secret ? { accessKeySecret: secret } : {}), ...(token.trim() ? { securityToken: token.trim() } : {}),
        ...(clearToken ? { clearSessionToken: true } : {}),
      },
    });
    const targetChanged = (): boolean => {
      const candidate = input().connection;
      return !sameCloudTarget(current, candidate, provider);
    };
    let primary: ButtonComponent | undefined;
    let switchButton: ButtonComponent | undefined;
    let updateMode: () => void = () => {};
    const setBusy = (value: boolean): void => {
      this.busy = value;
      primary?.setDisabled(value);
      switchButton?.setDisabled(value || switchButton.buttonEl.hasClass("is-hidden"));
    };
    const change = (): void => { updateMode(); };

    body.createEl("p", { cls: "snapvault-sync-connection-edit-intro", text: msg("connectionEdit.desc") });
    new Setting(body).setName("Region").addText((t) => t.setValue(region).onChange((value) => { region = value; change(); }));
    new Setting(body).setName("Bucket").addText((t) => t.setValue(bucket).onChange((value) => { bucket = value; change(); }));
    new Setting(body).setName(msg("runtime.auto124")).addText((t) => t.setValue(prefix).onChange((value) => { prefix = value; change(); }));
    new Setting(body).setName(provider === "s3" ? "Endpoint" : msg("runtime.auto125")).addText((t) => t.setValue(endpoint).onChange((value) => { endpoint = value; change(); }));
    new Setting(body).setName("Access Key ID").addText((t) => t.setValue(accessKeyId).onChange((value) => { accessKeyId = value.trim(); change(); }));
    new Setting(body).setName(provider === "s3" ? "Secret Access Key" : "AccessKey Secret").setDesc(msg("runtime.auto127")).addText((t) => {
      t.inputEl.type = "password";
      t.setPlaceholder(hasStoredSecret ? msg("connectionEdit.keepSecretPlaceholder") : "");
      t.onChange((value) => { secret = value; });
    });
    new Setting(body).setName(msg("cloud.sessionToken")).setDesc(msg("cloud.sessionTokenDesc")).addText((t) => {
      t.inputEl.type = "password";
      t.setPlaceholder(hasStoredToken ? msg("connectionEdit.keepTokenPlaceholder") : "");
      t.onChange((value) => { token = value.trim(); });
    });
    if (hasStoredToken) new Setting(body).setName(msg("connectionEdit.clearSessionToken")).addToggle((toggle: ToggleComponent) => toggle.setValue(false).onChange((value) => { clearToken = value; }));
    if (provider === "s3") new Setting(body).setName(msg("s3.pathStyle")).setDesc(msg("s3.pathStyleDesc")).addToggle((toggle) => toggle.setValue(pathStyle).onChange((value) => { pathStyle = value; change(); }));

    const targetWarning = body.createDiv({ cls: "snapvault-sync-connection-result is-error is-hidden" });
    const switchWarning = body.createDiv({ cls: "snapvault-sync-connection-result is-error is-hidden" });
    const status = body.createDiv({ cls: "snapvault-sync-connection-result" });
    const footer = body.createDiv({ cls: "snapvault-sync-connection-edit-footer" });
    new Setting(footer)
      .addButton((b) => b.setButtonText(msg("common.cancel")).onClick(() => this.close()))
      .addButton((b) => { primary = b; b.setButtonText(msg("connectionEdit.testAndSave")).setCta(); b.onClick(() => void this.verify(primary!, switchButton!, targetWarning, switchWarning, status, input, hasStoredSecret, setBusy)); })
      .addButton((b) => {
        switchButton = b; b.setButtonText(msg("connectionEdit.switchButton")).setWarning();
        b.buttonEl.addClass("is-hidden"); b.setDisabled(true);
        b.onClick(() => void this.switchLocation(input, status, setBusy));
      });
    updateMode = () => {
      const changed = targetChanged();
      targetWarning.toggleClass("is-hidden", !changed);
      targetWarning.setText(msg("connectionEdit.targetChanged"));
      switchWarning.toggleClass("is-hidden", true);
      switchWarning.setText(msg("connectionEdit.switchWarning"));
      primary?.setButtonText(msg(changed ? "connectionEdit.checkLocation" : "connectionEdit.testAndSave"));
      switchButton?.buttonEl.addClass("is-hidden"); switchButton?.setDisabled(true);
      status.removeClass("is-error", "is-success"); status.setText("");
    };
    updateMode();
  }

  private async verify(
    primary: ButtonComponent, switchButton: ButtonComponent, targetWarning: HTMLElement, switchWarning: HTMLElement,
    status: HTMLElement, input: () => ConnectionEditInput, hasStoredSecret: boolean, setBusy: (value: boolean) => void,
  ): Promise<void> {
    if (this.busy) return;
    const candidate = input();
    if (!candidate.connection.region.trim() || !candidate.connection.bucket.trim()) { status.removeClass("is-success"); status.addClass("is-error"); status.setText(msg("connection.needBucket")); return; }
    if (!candidate.credential.accessKeyId.trim() || (!candidate.credential.accessKeySecret && !hasStoredSecret)) { status.removeClass("is-success"); status.addClass("is-error"); status.setText(msg("connectionEdit.invalidSecret")); return; }
    setBusy(true); status.removeClass("is-success", "is-error"); status.setText(msg("connection.testing"));
    try {
      const validation = await this.controller.validateConnectionEdit(candidate, this.abort.signal);
      if (this.closed || this.abort.signal.aborted) return;
      if (validation.targetChanged) {
        targetWarning.removeClass("is-hidden"); targetWarning.setText(msg("connectionEdit.targetChanged"));
        switchWarning.removeClass("is-hidden"); switchWarning.setText(msg("connectionEdit.switchWarning"));
        status.addClass("is-success");
        const summary = validation.librarySummary ?? { readyCount: 0, uninitializedCount: 0, incompleteCount: 0 };
        const unfinished = summary.uninitializedCount + summary.incompleteCount;
        status.setText(unfinished + summary.readyCount === 0 ? msg("connectionEdit.newLocationEmpty") : msg("connectionEdit.newLocationFound", { ready: summary.readyCount, unfinished }));
        switchButton.buttonEl.removeClass("is-hidden"); switchButton.setDisabled(false);
        return;
      }
      await this.controller.saveConnectionEdit(candidate, this.abort.signal);
      if (this.closed || this.abort.signal.aborted) return;
      showSyncNotice(msg("connectionEdit.saved"), 8000);
      this.close(); this.onSaved();
    } catch (error) {
      if (this.closed || this.abort.signal.aborted) return;
      status.addClass("is-error"); status.setText(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }

  private async switchLocation(input: () => ConnectionEditInput, status: HTMLElement, setBusy: (value: boolean) => void): Promise<void> {
    if (this.busy) return;
    const candidate = input();
    setBusy(true); status.removeClass("is-success", "is-error"); status.setText(msg("connection.testing"));
    try {
      await this.controller.switchToNewLocation(candidate, this.abort.signal);
      if (this.closed || this.abort.signal.aborted) return;
      showSyncNotice(msg("connectionEdit.switched"), 9000);
      this.close(); this.onSaved();
    } catch (error) {
      if (this.closed || this.abort.signal.aborted) return;
      status.addClass("is-error"); status.setText(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  }
  onClose(): void { this.closed = true; this.abort.abort(); }
}
