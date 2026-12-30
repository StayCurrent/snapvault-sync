import { expectedChunkCount, type BlobChunkDescriptor } from "./chunked-blob";
import type { RecoveryReason } from "./recovery-store";

export const RECOVERY_V2_FORMAT = "snapvault-sync-recovery-v2" as const;
const HASH = /^[0-9a-f]{64}$/;
const RECOVERY_ID = /^[0-9a-f]{32}$/;

export interface RecoveryV2Record {
  format: typeof RECOVERY_V2_FORMAT;
  id: string;
  originalPath: string;
  reason: RecoveryReason | string;
  deletedAt: string;
  deviceId: string;
  size: number;
  hash: string;
  chunkSize: number;
  chunks: BlobChunkDescriptor[];
  ttlMs?: number;
}

export function recoveryV2MetaPath(id: string): string {
  if (!RECOVERY_ID.test(id)) throw new Error("Invalid recovery id");
  return `recovery-meta/${id}.json`;
}

export function recoveryV2ChunkPath(id: string, digest: string): string {
  if (!RECOVERY_ID.test(id) || !HASH.test(digest)) throw new Error("Invalid recovery chunk identity");
  return `recovery-chunks/${id}/${digest}.json`;
}

export function readRecoveryV2Record(value: unknown): RecoveryV2Record {
  if (!value || typeof value !== "object") throw new Error("Invalid chunked recovery record");
  const record = value as Partial<RecoveryV2Record>;
  if (record.format !== RECOVERY_V2_FORMAT || typeof record.id !== "string" || !RECOVERY_ID.test(record.id) || typeof record.originalPath !== "string" || typeof record.reason !== "string" || typeof record.deletedAt !== "string" || typeof record.deviceId !== "string" || typeof record.hash !== "string" || !HASH.test(record.hash) || !Number.isSafeInteger(record.size) || record.size! < 0 || !Number.isSafeInteger(record.chunkSize) || record.chunkSize! <= 0 || !Array.isArray(record.chunks)) throw new Error("Invalid chunked recovery record");
  const count = expectedChunkCount(record.size!, record.chunkSize!);
  if (record.chunks.length !== count) throw new Error("Recovery chunk count does not match size");
  const chunks = record.chunks.map((chunk, index) => {
    if (!chunk || chunk.index !== index || typeof chunk.digest !== "string" || !HASH.test(chunk.digest) || typeof chunk.hash !== "string" || !HASH.test(chunk.hash) || !Number.isSafeInteger(chunk.size) || chunk.size !== Math.min(record.chunkSize!, record.size! - index * record.chunkSize!)) throw new Error("Invalid recovery chunk descriptor");
    return { index, digest: chunk.digest, hash: chunk.hash, size: chunk.size };
  });
  return { ...(record as RecoveryV2Record), chunks };
}
