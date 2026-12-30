import type { ObjectStoreClient } from "./cloud-connection";
import { SYNC_ROOT } from "./sync-protocol";

const VAULT_ROOT = `${SYNC_ROOT}/`;
const VAULT_ID = /^[0-9a-f]{32}$/;

export interface CloudLibraryProbe {
  /** key.json and head.json both exist. These are usable existing libraries. */
  ready: string[];
  /** key.json exists but no main head has been published yet. */
  uninitialized: string[];
  /** head.json or another namespace record exists without a usable key slot. */
  incomplete: string[];
}

export interface CloudLibrarySummary {
  readyCount: number;
  uninitializedCount: number;
  incompleteCount: number;
}

export function summarizeLibraryProbe(probe: CloudLibraryProbe): CloudLibrarySummary {
  return {
    readyCount: probe.ready.length,
    uninitializedCount: probe.uninitialized.length,
    incompleteCount: probe.incomplete.length,
  };
}

export class ExistingCloudLibrariesError extends Error {
  constructor(readonly summary: CloudLibrarySummary) {
    super(`Existing cloud sync libraries found: ${summary.readyCount + summary.uninitializedCount + summary.incompleteCount}`);
    this.name = "ExistingCloudLibrariesError";
  }

  get hasExisting(): boolean {
    return this.summary.readyCount + this.summary.uninitializedCount + this.summary.incompleteCount > 0;
  }
}

function vaultIdsFromKeys(keys: readonly string[]): string[] {
  const ids = new Set<string>();
  for (const key of keys) {
    if (!key.startsWith(VAULT_ROOT)) continue;
    const vaultId = key.slice(VAULT_ROOT.length).split("/", 1)[0] ?? "";
    if (VAULT_ID.test(vaultId)) ids.add(vaultId);
  }
  return [...ids].sort();
}

/**
 * Read-only discovery of sync libraries beneath the currently configured
 * bucket/prefix. Only listing and exact object reads are used; nothing is
 * written, decrypted or exposed to the UI beyond counts.
 */
export async function probeCloudLibraries(
  store: Pick<ObjectStoreClient, "listKeys" | "listCommonPrefixes" | "get">,
  signal?: AbortSignal,
): Promise<CloudLibraryProbe> {
  signal?.throwIfAborted();
  let vaultIds: string[];
  if (store.listCommonPrefixes) {
    const prefixes = await store.listCommonPrefixes(VAULT_ROOT);
    vaultIds = vaultIdsFromKeys(prefixes.map((prefix) => prefix.endsWith("/") ? `${prefix}__probe__` : `${prefix}/__probe__`));
  } else {
    vaultIds = vaultIdsFromKeys(await store.listKeys(VAULT_ROOT));
  }
  const ready: string[] = [];
  const uninitialized: string[] = [];
  const incomplete: string[] = [];
  for (const vaultId of vaultIds) {
    signal?.throwIfAborted();
    const main = `${SYNC_ROOT}/${vaultId}/main/`;
    const [keyBytes, headBytes] = await Promise.all([store.get(`${main}key.json`), store.get(`${main}head.json`)]);
    if (keyBytes && headBytes) ready.push(vaultId);
    else if (keyBytes) uninitialized.push(vaultId);
    else if (headBytes) incomplete.push(vaultId);
    // The prefix itself proves that some encrypted namespace record exists
    // (for example devices or objects) even when both key.json and head.json
    // are missing. Do not silently hide such an unusable library from the UI.
    else incomplete.push(vaultId);
  }
  return { ready, uninitialized, incomplete };
}
