import { sha256 } from "@noble/hashes/sha2.js";
import { isMergeableTextConflict } from "./conflict-paths";
import { MERGE_BASE_MAX_BYTES, type MergeBaseStore } from "./merge-base";
import { toHex } from "./sync-code";
import { threeWayMergeText } from "./text-merge";

export const MERGE_BASE_REFRESH_MAX_FILES = 32;
export const MERGE_BASE_REFRESH_MAX_BYTES = 4 * 1024 * 1024;
export interface MergeBaseRefreshResult { stored: number; deferred: number; }

export type AutoMergeAttempt =
  | { status: "merged"; data: Uint8Array }
  | { status: "fallback"; reason: "not-text" | "no-base" | "too-large" | "encoding" | "binary" | "conflict" | "complex" };

export async function tryAutoMergeText(input: {
  path: string; baseHash?: string; baseStore?: MergeBaseStore; localData: Uint8Array; remoteData: Uint8Array;
}): Promise<AutoMergeAttempt> {
  if (!isMergeableTextConflict(input.path)) return { status: "fallback", reason: "not-text" };
  if (!input.baseHash || !input.baseStore) return { status: "fallback", reason: "no-base" };
  if (input.localData.byteLength > MERGE_BASE_MAX_BYTES || input.remoteData.byteLength > MERGE_BASE_MAX_BYTES) return { status: "fallback", reason: "too-large" };
  const base = await input.baseStore.load(input.baseHash);
  if (!base) return { status: "fallback", reason: "no-base" };
  if (toHex(sha256(base)) !== input.baseHash) return { status: "fallback", reason: "no-base" };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let baseText: string; let localText: string; let remoteText: string;
  try { baseText = decoder.decode(base); localText = decoder.decode(input.localData); remoteText = decoder.decode(input.remoteData); }
  catch { return { status: "fallback", reason: "encoding" }; }
  const result = threeWayMergeText(baseText, localText, remoteText);
  if (result.status === "fallback") return { status: "fallback", reason: result.reason };
  return { status: "merged", data: new TextEncoder().encode(result.text) };
}

/** Best-effort base refresh after a successful commit; auto-merge stays optional. */
export async function updateMergeBases(
  store: MergeBaseStore,
  entries: ReadonlyArray<{ path: string; hash: string; size: number }>,
  read: (path: string) => Promise<Uint8Array | null>,
  budget: { maxFiles?: number; maxBytes?: number } = {},
): Promise<MergeBaseRefreshResult> {
  const maxFiles = budget.maxFiles ?? MERGE_BASE_REFRESH_MAX_FILES;
  const maxBytes = budget.maxBytes ?? MERGE_BASE_REFRESH_MAX_BYTES;
  const keep = new Set<string>();
  let stored = 0;
  let readBytes = 0;
  let deferred = 0;
  for (const entry of entries) {
    if (!isMergeableTextConflict(entry.path) || entry.size > MERGE_BASE_MAX_BYTES) continue;
    keep.add(entry.hash);
    if (await store.has(entry.hash)) continue;
    if (stored >= maxFiles || readBytes + entry.size > maxBytes) {
      deferred += 1;
      continue;
    }
    const data = await read(entry.path);
    if (!data || data.byteLength > MERGE_BASE_MAX_BYTES || data.byteLength !== entry.size || toHex(sha256(data)) !== entry.hash) continue;
    await store.save(entry.hash, data);
    stored += 1;
    readBytes += data.byteLength;
  }
  await store.prune(keep);
  return { stored, deferred };
}
