export type SyncActivityListener = (active: boolean) => void;

let active = 0;
const listeners = new Set<SyncActivityListener>();

function emit(): void {
  const value = active > 0;
  for (const listener of [...listeners]) listener(value);
}

/**
 * Mark the global manual-sync activity. UI controls and device polling read
 * this state instead of owning independent timers or local busy flags.
 */
export function beginSyncActivity(): () => void {
  active += 1;
  if (active === 1) emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    active = Math.max(0, active - 1);
    if (active === 0) emit();
  };
}

export function isSyncActivityActive(): boolean {
  return active > 0;
}

/** Subscribe to changes and immediately receive the current state. */
export function subscribeSyncActivity(listener: SyncActivityListener): () => void {
  listeners.add(listener);
  listener(active > 0);
  return () => { listeners.delete(listener); };
}
