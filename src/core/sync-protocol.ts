import { sha256 } from "@noble/hashes/sha2.js";
import { decryptSyncObject, encryptSyncObject, fromBase64, fromUtf8, toBase64, toHex, utf8, type EncryptedObjectV1 } from "./sync-code";
import type { SyncEntry } from "./sync-plan";

export const SYNC_FORMAT_VERSION = 1 as const;
export const SYNC_ROOT = ".snapvault/sync/v1";
const HASH_RE = /^[0-9a-f]{64}$/;

export interface SyncDeviceInfo {
  deviceId: string;
  name: string;
  platform: "desktop" | "mobile";
  os?: string;
  appVersion?: string;
  joinedAt: string;
  lastSeenAt: string;
  /** Set only after the device completes its first successful synchronization. */
  activatedAt?: string;
  /** True between pairing-key receipt and the first successful synchronization. */
  pendingActivation?: boolean;
  /** Soft-revoked device; filtered out by listDevices/unlocked checks. */
  revokedAt?: string;
}

export interface SyncTombstone {
  deletedAt: string;
  deviceId: string;
  /** Last known content hash, when available, for recovery/audit only. */
  hash?: string;
}

export interface SyncManifest {
  format: "snapvault-sync-manifest-v1";
  vaultId: string;
  context: string;
  generation: number;
  deviceId: string;
  createdAt: string;
  previousDigest?: string;
  entries: SyncEntry[];
  tombstones: Record<string, SyncTombstone>;
  digest: string;
}

export function syncNamespace(vaultId: string, context = "main"): string {
  if (!/^[0-9a-f]{32}$/.test(vaultId) || !/^[a-z0-9_-]{1,48}$/i.test(context)) throw new Error("Invalid sync namespace");
  return `${SYNC_ROOT}/${vaultId}/${context}`;
}

export function deviceHeadKey(vaultId: string, deviceId: string): string {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) throw new Error("Invalid sync device id");
  return `${syncNamespace(vaultId)}/heads/${deviceId}.json`;
}

function canonicalEntries(entries: SyncEntry[]): SyncEntry[] {
  const seen = new Set<string>();
  const normalized = entries.map((entry) => {
    if (!entry.path || entry.path.includes("\\") || entry.path.split("/").some((part) => !part || part === "." || part === "..")) throw new Error(`Invalid sync path: ${entry.path}`);
    if (!HASH_RE.test(entry.hash) || !Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error(`Invalid sync entry: ${entry.path}`);
    if (entry.objectDigest !== undefined && !HASH_RE.test(entry.objectDigest)) throw new Error(`Invalid encrypted object digest: ${entry.path}`);
    if (seen.has(entry.path)) throw new Error(`Duplicate sync path: ${entry.path}`);
    seen.add(entry.path);
    return { path: entry.path, hash: entry.hash, size: entry.size, ...(entry.objectDigest ? { objectDigest: entry.objectDigest } : {}) };
  });
  return normalized.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function canonicalTombstones(tombstones: Record<string, SyncTombstone>): Array<[string, SyncTombstone]> {
  return Object.entries(tombstones)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, item]) => [path, { deletedAt: item.deletedAt, deviceId: item.deviceId, ...(item.hash !== undefined ? { hash: item.hash } : {}) }]);
}

/** Compare the data a sync would publish. Generation, writer and timestamp metadata do not count as content changes. */
export function syncContentEqual(
  left: Pick<SyncManifest, "entries" | "tombstones">,
  right: Pick<SyncManifest, "entries" | "tombstones">,
): boolean {
  return JSON.stringify([canonicalEntries(left.entries), canonicalTombstones(left.tombstones)]) ===
    JSON.stringify([canonicalEntries(right.entries), canonicalTombstones(right.tombstones)]);
}

function manifestDigest(manifest: Omit<SyncManifest, "digest">): string {
  const canonical = JSON.stringify([
    manifest.format, manifest.vaultId, manifest.context, manifest.generation, manifest.deviceId,
    manifest.createdAt, manifest.previousDigest ?? null, manifest.entries,
    Object.entries(manifest.tombstones).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  ]);
  return toHex(sha256(utf8(canonical)));
}

export function createSyncManifest(input: {
  vaultId: string; context?: string; generation: number; deviceId: string; createdAt: string;
  previousDigest?: string; entries: SyncEntry[]; tombstones?: Record<string, SyncTombstone>;
}): SyncManifest {
  if (!Number.isSafeInteger(input.generation) || input.generation < 1) throw new Error("Invalid sync generation");
  if (!/^[0-9a-f]{32}$/.test(input.vaultId) || !/^[A-Za-z0-9_-]{8,64}$/.test(input.deviceId)) throw new Error("Invalid sync identity");
  const unsigned: Omit<SyncManifest, "digest"> = {
    format: "snapvault-sync-manifest-v1",
    vaultId: input.vaultId,
    context: input.context ?? "main",
    generation: input.generation,
    deviceId: input.deviceId,
    createdAt: input.createdAt,
    ...(input.previousDigest ? { previousDigest: input.previousDigest } : {}),
    entries: canonicalEntries(input.entries),
    tombstones: input.tombstones ?? {},
  };
  syncNamespace(unsigned.vaultId, unsigned.context);
  return { ...unsigned, digest: manifestDigest(unsigned) };
}

export function verifySyncManifest(value: unknown): SyncManifest {
  if (!value || typeof value !== "object") throw new Error("Invalid sync manifest");
  const manifest = value as SyncManifest;
  if (manifest.format !== "snapvault-sync-manifest-v1") throw new Error("Unsupported sync manifest format");
  const rebuilt = createSyncManifest({ ...manifest, previousDigest: manifest.previousDigest });
  if (rebuilt.digest !== manifest.digest) throw new Error("Sync manifest digest mismatch");
  if (JSON.stringify(rebuilt.entries) !== JSON.stringify(manifest.entries)) throw new Error("Sync manifest entries are not canonical");
  return manifest;
}

export interface EncryptedJsonRecord {
  format: "snapvault-sync-record-v1";
  keyId: string;
  object: EncryptedObjectV1;
}

/** Encrypt structured sync metadata; AAD binds vault/context/purpose to prevent cross-context swaps. */
export function sealSyncRecord(key: Uint8Array, vaultId: string, purpose: string, value: unknown): EncryptedJsonRecord {
  const aad = `snapvault-sync:${vaultId}:${purpose}:v1`;
  return { format: "snapvault-sync-record-v1", keyId: toHex(sha256(key)).slice(0, 16), object: encryptSyncObject(key, utf8(JSON.stringify(value)), aad) };
}

export function openSyncRecord<T>(key: Uint8Array, vaultId: string, purpose: string, record: EncryptedJsonRecord): T {
  if (record.format !== "snapvault-sync-record-v1" || record.keyId !== toHex(sha256(key)).slice(0, 16)) throw new Error("Sync record key mismatch");
  const aad = `snapvault-sync:${vaultId}:${purpose}:v1`;
  return JSON.parse(fromUtf8(decryptSyncObject(key, record.object, aad))) as T;
}

export function bytesBase64(data: Uint8Array): string { return toBase64(data); }
export function base64Bytes(data: string): Uint8Array { return fromBase64(data); }
