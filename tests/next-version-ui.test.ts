import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (relative: string): Promise<string> => fs.readFile(path.join(process.cwd(), relative), "utf8");

describe("1.0.28 cloud setup, editing and sync experience wiring", () => {
  it("detects existing libraries before creation and offers explicit reconnect/create paths", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain("inspectExistingLibraries");
    expect(source).toContain("probeCloudLibraries(client)");
    expect(source).toContain("new ExistingLibraryChoiceModal");
    expect(source).toContain("performCreate(true)");
    expect(source).toContain("msg(\"reconnect.codeLabel\")");
    expect(source).toContain("msg(\"reconnect.createHint\")");
    expect(source).toContain("const pendingReconnect = this.c.takePendingReconnectSummary()");
  });

  it("keeps only schema-valid form state while the user edits or pastes a one-time link", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain("isPairingLinkInput(v)");
    expect(source).toContain("applyShareLink(v)");
    expect(source).toContain("rememberSetupDraft(");
    expect(source).toContain("detectionInvalidated?.()");
    expect(source).toContain("msg(\"setup.needAccessKey\")");
    expect(source).toContain("msg(\"setup.needSecret\")");
    expect(source).toContain("secretInput?.inputEl.focus()");
    expect(source).not.toContain("linkApplied");
  });

  it("opens lossless connection editing and requires a separate explicit location switch", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain("new ConnectionEditModal");
    expect(source).toContain("validateConnectionEdit");
    expect(source).toContain("saveConnectionEdit");
    expect(source).toContain("switchToNewLocation");
    const modal = await read("src/ui/connection-edit-modal.ts");
    expect(modal).toContain("connectionEdit.keepSecretPlaceholder");
    expect(modal).toContain("connectionEdit.switchButton");
    expect(modal).toContain("connectionEdit.targetChanged");
    expect(modal).toContain("this.controller.switchToNewLocation(candidate, this.abort.signal)");
    expect(modal).toContain("onClose(): void { this.closed = true; this.abort.abort(); }");
    expect(modal).toContain("this.controller.validateConnectionEdit(candidate, this.abort.signal)");
  });

  it("provides manual background sync, live rate, version display and a global control lock", async () => {
    const mobile = await read("src/ui/mobile-sync-app.ts");
    const desktop = await read("src/desktop-main.ts");
    expect(mobile).toContain("onBackgroundSync: () => { void this.triggerSync(state, true); }");
    expect(desktop).toContain("onBackgroundSync: () => { void this.triggerSync(true); }");
    expect(mobile).toContain("this.c.sync(strategy, controller.signal");
    expect(mobile).toContain("renderSyncHero(status, {");
    expect(desktop).toContain("renderSyncHero(status, {");
    expect(mobile).toContain("lockSyncControls(containerEl)");
    expect(desktop).toContain("lockSyncControls(containerEl)");
    expect(mobile).toContain("if (isSyncActivityActive()) throw userError(\"sync.alreadyRunning\")");
    expect(desktop).toContain("if (this.syncing || isSyncActivityActive()) throw userError(\"sync.alreadyRunning\")");
    expect(await read("src/ui/strategy-guide.ts")).toContain("msg(\"action.backgroundSync\")");
    expect(await read("src/ui/sync-progress-format.ts")).toContain("msg(\"progress.rate\"");
    expect(await read("styles.css")).toContain(".snapvault-sync-controls-locked .checkbox-container");
  });

  it("pauses device refresh and ignores stale results while sync activity is present", async () => {
    const source = await read("src/ui/device-disclosure.ts");
    expect(source).toContain("if (isSyncActivityActive() || confirmingRemoval) return;");
    expect(source).toContain("if (seq !== requestSeq || isSyncActivityActive() || !area.isConnected) return;");
    expect(source).toContain("if (!confirmingRemoval) void refresh();");
    expect(source).toContain("msg(\"devices.pausedDuringSync\")");
    expect(source).toContain("refreshButton.dataset.syncManaged = \"true\"");
  });

  it("refreshes the visible unified cloud home after sync so newly downloaded conflicts become actionable", async () => {
    const source = await read("src/ui/mobile-sync-app.ts");
    expect(source).toContain("private hostContainer?: HTMLElement;");
    expect(source).toContain("this.hostContainer = containerEl;");
    expect(source).toContain("if (this.hostRefresh) { if (this.hostContainer?.isConnected) this.hostRefresh(); }");
    expect(source).toContain("else if (this.containerEl.isConnected) this.display();");
  });

  it("does not strand the preparing state after a direct unconfirmed sync and treats conflicts as risky", async () => {
    const mobile = await read("src/ui/mobile-sync-app.ts");
    const desktop = await read("src/desktop-main.ts");
    expect(mobile).not.toContain("if (!state.confirmBeforeEverySync && !dangerous) { keepBusy = true;");
    expect(desktop).not.toContain("if (!this.plugin.data.preferences.confirmBeforeEverySync && !dangerous) { keepBusy = true;");
    for (const source of [mobile, desktop]) {
      expect(source).toContain("requiresSafetyConfirmation(strategy");
      expect(source).toContain("action.kind === \"conflict\"");
    }
  });

  it("shows commit uncertainty even when the user pressed cancel during the commit phase", async () => {
    const mobile = await read("src/ui/mobile-sync-app.ts");
    const desktop = await read("src/desktop-main.ts");
    expect(mobile).toContain("const uncertain = e instanceof SyncUserError && e.code === \"commit.uncertain\"");
    expect(mobile).toContain("controller.signal.aborted && !revoked && !uncertain");
    expect(desktop).toContain("const uncertain = error instanceof SyncUserError && error.code === \"commit.uncertain\"");
    expect(desktop).toContain("const cancelled = controller.signal.aborted === true && !uncertain");
  });

  it("exposes opt-in chunking on both platforms and has dedicated styles for the new UI states", async () => {
    const mobile = await read("src/ui/mobile-sync-app.ts");
    const desktop = await read("src/desktop-main.ts");
    expect(mobile).toContain('msg("pref.chunkingTitle")');
    expect(desktop).toContain('msg("pref.chunkingTitle")');
    expect(mobile).toContain("largeFileChunking: state.largeFileChunking === true");
    expect(desktop).toContain("largeFileChunking: this.data.preferences.largeFileChunking === true");
    const css = await read("styles.css");
    for (const token of [
      ".snapvault-sync-reconnect-panel",
      ".snapvault-sync-background",
      ".snapvault-sync-hero-version",
      ".snapvault-sync-hero-object-version",
      ".snapvault-sync-devices-note.snapvault-sync-devices-paused",
      ".snapvault-sync-view .is-hidden",
    ]) expect(css).toContain(token);
  });
});
