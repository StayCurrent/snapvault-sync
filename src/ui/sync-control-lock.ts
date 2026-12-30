import { isSyncActivityActive, subscribeSyncActivity } from "../core/sync-activity";

type LockableControl = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
interface LockedRoot { previous: WeakMap<LockableControl, boolean>; observer?: MutationObserver; }

const roots = new Map<HTMLElement, LockedRoot>();
let subscribed = false;

function controls(root: HTMLElement): LockableControl[] {
  return [...root.querySelectorAll<LockableControl>("button, input, select, textarea")].filter((control) => control.dataset.syncManaged !== "true");
}

function applyRoot(root: HTMLElement, entry: LockedRoot, active: boolean): void {
  if (!root.isConnected) {
    entry.observer?.disconnect();
    roots.delete(root);
    return;
  }
  root.classList.toggle("snapvault-sync-controls-locked", active);
  if (active) {
    for (const control of controls(root)) {
      if (!entry.previous.has(control)) entry.previous.set(control, control.disabled);
      control.disabled = true;
      control.setAttribute("aria-disabled", "true");
    }
    if (!entry.observer) {
      entry.observer = new MutationObserver(() => { if (isSyncActivityActive()) applyRoot(root, entry, true); });
      entry.observer.observe(root, { childList: true, subtree: true });
    }
    return;
  }
  entry.observer?.disconnect();
  entry.observer = undefined;
  for (const control of controls(root)) {
    const previous = entry.previous.get(control);
    if (previous !== undefined) {
      control.disabled = previous;
      if (previous) control.setAttribute("aria-disabled", "true");
      else control.removeAttribute("aria-disabled");
      entry.previous.delete(control);
    }
  }
}

function applyAll(): void {
  const active = isSyncActivityActive();
  for (const [root, entry] of [...roots]) applyRoot(root, entry, active);
}

/**
 * Lock every mutating form control in a settings page while a sync is active.
 * The lock lives outside the page DOM so rerenders cannot drop it. Cancel lives
 * in the sync Notice outside these roots and remains available.
 */
export function lockSyncControls(root: HTMLElement): void {
  if (!root.isConnected) return;
  if (!roots.has(root)) {
    roots.set(root, { previous: new WeakMap() });
    if (!subscribed) { subscribed = true; subscribeSyncActivity(applyAll); }
  }
  applyRoot(root, roots.get(root)!, isSyncActivityActive());
}
