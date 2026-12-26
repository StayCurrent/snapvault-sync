import { msg } from "../i18n";
import { formatTimestamp } from "./sync-hero";
export interface DisplayDevice { deviceId: string; name: string; platform: "desktop" | "mobile"; joinedAt: string; lastSeenAt: string; }
/** 已加入设备直接紧凑展示：名称、加入时间、最后一次同步、下线操作。 */
export function renderDeviceDisclosure(parent: HTMLElement, load: () => Promise<DisplayDevice[]>, currentDeviceId: string, onAddDevice?: () => void, onRemoveDevice?: (deviceId: string) => Promise<void>): void {
  const area = parent.createDiv({ cls: "snapvault-sync-devices is-compact" });
  const header = area.createDiv({ cls: "snapvault-sync-devices-head" }); header.createEl("strong", { text: msg("devices.settingsTitle") });
  if (!onAddDevice) area.createEl("p", { cls: "snapvault-sync-devices-note", text: msg("devices.addOssOnly") });
  const panel = area.createDiv({ cls: "snapvault-sync-devices-list" });
  const refresh = async (): Promise<void> => {
    panel.empty();
    try {
      const devices = (await load()).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
      if (!devices.length) { panel.createEl("p", { cls: "snapvault-sync-muted", text: msg("devices.empty") }); return; }
      for (const device of devices) {
        const self = device.deviceId === currentDeviceId; const row = panel.createDiv({ cls: `snapvault-sync-device is-compact${self ? " is-current" : ""}` });
        const top = row.createDiv({ cls: "snapvault-sync-device-top" });
        top.createDiv({ cls: "snapvault-sync-device-name", text: `${device.name}${self ? msg("devices.selfBadge") : ""}` });
        top.createDiv({ cls: "snapvault-sync-device-seen", text: msg("devices.lastSyncLabel", { time: formatTimestamp(device.lastSeenAt) }) });
        const bottom = row.createDiv({ cls: "snapvault-sync-device-bottom" });
        bottom.createDiv({ cls: "snapvault-sync-device-joined", text: msg("devices.joinedAtLabel", { time: formatTimestamp(device.joinedAt) }) });
        const action = bottom.createDiv({ cls: "snapvault-sync-device-action" });
        if (self && onAddDevice) { const showCode = action.createEl("button", { cls: "snapvault-sync-device-show-code", text: msg("pairing.viewCode") }); showCode.onclick = onAddDevice; }
        if (!self && onRemoveDevice) { const remove = action.createEl("button", { cls: "snapvault-sync-device-remove", text: msg("devices.remove") }); remove.onclick = async () => { if (!window.confirm(msg("devices.removeConfirm", { name: device.name }))) return; remove.disabled = true; try { await onRemoveDevice(device.deviceId); await refresh(); } catch { remove.disabled = false; action.createEl("span", { cls: "sv-danger", text: msg("devices.removeFailed") }); } }; }
      }
    } catch (error) { panel.createEl("p", { cls: "sv-danger", text: error instanceof Error ? error.message : String(error) }); }
  };
  void refresh();
}
