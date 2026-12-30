import { msg } from "../i18n";
import { formatTimestamp } from "./sync-hero";
import { showSyncNotice } from "./sync-notice";
import { isSyncActivityActive, subscribeSyncActivity } from "../core/sync-activity";
export interface DisplayDevice { deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string; }
/** 已加入设备直接紧凑展示：名称、加入时间、最后一次同步、下线操作。 */
export function renderDeviceDisclosure(parent: HTMLElement, load: () => Promise<DisplayDevice[]>, currentDeviceId: string, onAddDevice?: () => void, onRemoveDevice?: (deviceId: string) => Promise<void>): void {
  const area = parent.createDiv({ cls: "snapvault-sync-devices is-compact" });
  const header = area.createDiv({ cls: "snapvault-sync-devices-head" }); header.createEl("strong", { text: msg("devices.settingsTitle") }); const headerActions = header.createDiv({ cls: "snapvault-sync-devices-head-actions" });
  if (onAddDevice) { const add = headerActions.createEl("button", { cls: "snapvault-sync-device-add", text: msg("pairing.addDevice") }); add.onclick = onAddDevice; }
  const refreshButton = headerActions.createEl("button", { cls: "snapvault-sync-devices-refresh", text: msg("devices.refresh") });
  refreshButton.dataset.syncManaged = "true";
  area.createEl("p", { cls: "snapvault-sync-devices-note", text: msg(onAddDevice ? "pairing.addDeviceDesc" : "devices.addOssOnly") });
  const pauseNote = area.createEl("p", { cls: "snapvault-sync-devices-note snapvault-sync-devices-paused is-hidden", text: msg("devices.pausedDuringSync") });
  const panel = area.createDiv({ cls: "snapvault-sync-devices-list" });
  let confirmingRemoval = false;
  let requestSeq = 0;
  let timer: number | undefined;
  let stopped = false;
  let stopActivity: (() => void) | undefined;

  const refresh = async (): Promise<void> => {
    if (isSyncActivityActive() || confirmingRemoval) return;
    const seq = ++requestSeq;
    refreshButton.disabled = true;
    try {
      const devices = (await load()).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
      if (seq !== requestSeq || isSyncActivityActive() || !area.isConnected) return;
      panel.empty();
      if (!devices.length) { panel.createEl("p", { cls: "snapvault-sync-muted", text: msg("devices.empty") }); return; }
      for (const device of devices) {
        const self = device.deviceId === currentDeviceId; const row = panel.createDiv({ cls: `snapvault-sync-device is-compact${self ? " is-current" : ""}` });
        const top = row.createDiv({ cls: "snapvault-sync-device-top" });
        top.createDiv({ cls: "snapvault-sync-device-name", text: `${device.name}${self ? msg("devices.selfBadge") : ""}` });
        row.createDiv({ cls: "snapvault-sync-device-seen", text: msg("devices.lastSyncLabel", { time: formatTimestamp(device.lastSeenAt) }) });
        const bottom = row.createDiv({ cls: "snapvault-sync-device-bottom" });
        bottom.createDiv({ cls: "snapvault-sync-device-joined", text: msg("devices.joinedAtLabel", { time: formatTimestamp(device.joinedAt) }) });
        const action = bottom.createDiv({ cls: "snapvault-sync-device-action" });
        if (self && onAddDevice) { const showCode = action.createEl("button", { cls: "snapvault-sync-device-show-code", text: msg("pairing.viewCode") }); showCode.onclick = onAddDevice; }
        if (!self && onRemoveDevice) {
          const remove = action.createEl("button", { cls: "snapvault-sync-device-remove", text: msg("devices.remove") });
          remove.onclick = () => {
            if (confirmingRemoval) return;
            confirmingRemoval = true;
            remove.disabled = true;
            const confirm = row.createDiv({ cls: "snapvault-sync-device-remove-confirm" });
            confirm.createEl("p", { text: msg("devices.removeConfirm", { name: device.name }) });
            const buttons = confirm.createDiv({ cls: "snapvault-sync-device-remove-actions" });
            const cancel = buttons.createEl("button", { text: msg("common.cancel") });
            const accept = buttons.createEl("button", { cls: "mod-warning", text: msg("devices.removeConfirmAction") });
            cancel.onclick = () => { confirmingRemoval = false; confirm.remove(); remove.disabled = false; };
            accept.onclick = async () => {
              cancel.disabled = true; accept.disabled = true; confirm.querySelector(".sv-danger")?.remove();
              try { await onRemoveDevice(device.deviceId); confirmingRemoval = false; showSyncNotice(msg("devices.removed", { name: device.name }), 6000); await refresh(); }
              catch (error) { cancel.disabled = false; accept.disabled = false; confirm.createEl("p", { cls: "sv-danger", text: `${msg("devices.removeFailed")} ${error instanceof Error ? error.message : String(error)}` }); }
            };
          };
        }
      }
    } catch (error) {
      if (seq !== requestSeq || isSyncActivityActive() || !area.isConnected) return;
      panel.empty();
      panel.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) });
    } finally {
      if (seq === requestSeq && area.isConnected) refreshButton.disabled = isSyncActivityActive() || confirmingRemoval;
    }
  };
  const cleanup = (): void => {
    if (stopped) return;
    stopped = true;
    window.removeEventListener("snapvault-sync:authorization-checked", autoRefresh);
    window.removeEventListener("focus", autoRefresh);
    if (timer !== undefined) window.clearInterval(timer);
    stopActivity?.();
  };
  const autoRefresh = (): void => {
    if (!area.isConnected) { cleanup(); return; }
    if (confirmingRemoval || isSyncActivityActive() || refreshButton.disabled) return;
    void refresh();
  };
  refreshButton.onclick = () => { if (confirmingRemoval || isSyncActivityActive() || refreshButton.disabled) return; void refresh(); };
  window.addEventListener("snapvault-sync:authorization-checked", autoRefresh);
  window.addEventListener("focus", autoRefresh);
  timer = window.setInterval(autoRefresh, 10000);
  stopActivity = subscribeSyncActivity((active) => {
    if (!area.isConnected) { cleanup(); return; }
    pauseNote.toggleClass("is-hidden", !active);
    if (active) { requestSeq += 1; refreshButton.disabled = true; return; }
    refreshButton.disabled = confirmingRemoval;
    if (!confirmingRemoval) void refresh();
  });
}
