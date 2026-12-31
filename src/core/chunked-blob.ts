export const CHUNKED_BLOB_FORMAT = "snapvault-sync-chunked-blob-v1" as const;
export const UPLOAD_SESSION_FORMAT = "snapvault-sync-upload-session-v1" as const;
export const DEFAULT_BLOB_CHUNK_SIZE = 1024 * 1024;
export const DEFAULT_BLOB_CHUNK_THRESHOLD = 2 * 1024 * 1024;
/** Concurrent decrypted chunks kept for one file; reading remains bounded by the final file buffer. */
export const DEFAULT_CHUNK_DOWNLOAD_CONCURRENCY = 4;
export const DEFAULT_CHUNK_UPLOAD_CONCURRENCY = 4;
export const UPLOAD_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HASH = /^[0-9a-f]{64}$/;
const SESSION = /^[0-9a-f]{32}$/;

export interface BlobChunkDescriptor {
  index: number;
  /** SHA-256 of the chunk's encrypted JSON record. */
  digest: string;
  /** SHA-256 of the chunk plaintext. */
  hash: string;
  size: number;
}

export interface ChunkedBlobRecord {
  format: typeof CHUNKED_BLOB_FORMAT;
  hash: string;
  size: number;
  chunkSize: number;
  sessionId: string;
  chunks: BlobChunkDescriptor[];
}

export interface UploadSessionRecord {
  format: typeof UPLOAD_SESSION_FORMAT;
  sessionId: string;
  vaultId: string;
  fileHash: string;
  size: number;
  chunkSize: number;
  createdAt: string;
  expiresAt: string;
}

export interface LegacyBlobRecord {
  data: string;
}

export interface BlobPutResult {
  objectDigest: string;
  hash: string;
  /** Bytes actually uploaded in this call (resumed chunks are not re-counted). */
  transferredBytes: number;
  resumedBytes: number;
}

export interface BlobTransferOptions {
  onProgress?: (deltaBytes: number) => void;
  signal?: AbortSignal;
  /** SHA-256 already verified by the caller; avoids hashing the same full buffer twice. */
  fileHash?: string;
}

export function uploadSessionPath(sessionId: string): string {
  if (!SESSION.test(sessionId)) throw new Error("Invalid upload session id");
  return `sessions/${sessionId}.json`;
}

export function chunkObjectPath(sessionId: string, digest: string): string {
  if (!SESSION.test(sessionId) || !HASH.test(digest)) throw new Error("Invalid chunk object identity");
  return `chunks/${sessionId}/${digest}.json`;
}

export function expectedChunkCount(size: number, chunkSize: number): number {
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new Error("Invalid chunk sizing");
  return Math.ceil(size / chunkSize);
}

export function chunkRanges(size: number, chunkSize: number): Array<{ index: number; offset: number; length: number }> {
  const count = expectedChunkCount(size, chunkSize);
  return Array.from({ length: count }, (_, index) => ({ index, offset: index * chunkSize, length: Math.min(chunkSize, size - index * chunkSize) }));
}

export function readChunkedBlobRecord(value: unknown): ChunkedBlobRecord {
  if (!value || typeof value !== "object") throw new Error("Invalid chunked blob record");
  const record = value as Partial<ChunkedBlobRecord>;
  if (record.format !== CHUNKED_BLOB_FORMAT || typeof record.hash !== "string" || !HASH.test(record.hash)) throw new Error("Invalid chunked blob record");
  if (!Number.isSafeInteger(record.size) || record.size! < 0 || !Number.isSafeInteger(record.chunkSize) || record.chunkSize! <= 0) throw new Error("Invalid chunked blob sizing");
  if (typeof record.sessionId !== "string" || !SESSION.test(record.sessionId) || !Array.isArray(record.chunks)) throw new Error("Invalid chunked blob identity");
  const count = expectedChunkCount(record.size!, record.chunkSize!);
  if (record.chunks.length !== count) throw new Error("Chunk count does not match file size");
  const chunks = record.chunks.map((chunk, index) => {
    if (!chunk || chunk.index !== index || typeof chunk.digest !== "string" || !HASH.test(chunk.digest) || typeof chunk.hash !== "string" || !HASH.test(chunk.hash) || !Number.isSafeInteger(chunk.size) || chunk.size < 0) throw new Error("Invalid chunk descriptor");
    const expectedLength = Math.min(record.chunkSize!, record.size! - index * record.chunkSize!);
    if (chunk.size !== expectedLength) throw new Error("Chunk size does not match file layout");
    return { index, digest: chunk.digest, hash: chunk.hash, size: chunk.size };
  });
  return { format: CHUNKED_BLOB_FORMAT, hash: record.hash, size: record.size!, chunkSize: record.chunkSize!, sessionId: record.sessionId, chunks };
}

export function isChunkedBlobRecord(value: unknown): value is ChunkedBlobRecord {
  return !!value && typeof value === "object" && (value as { format?: unknown }).format === CHUNKED_BLOB_FORMAT;
}

export function readUploadSessionRecord(value: unknown): UploadSessionRecord {
  if (!value || typeof value !== "object") throw new Error("Invalid upload session record");
  const record = value as Partial<UploadSessionRecord>;
  if (record.format !== UPLOAD_SESSION_FORMAT || typeof record.sessionId !== "string" || !SESSION.test(record.sessionId) || typeof record.vaultId !== "string" || !SESSION.test(record.vaultId) || typeof record.fileHash !== "string" || !HASH.test(record.fileHash) || !Number.isSafeInteger(record.size) || record.size! < 0 || !Number.isSafeInteger(record.chunkSize) || record.chunkSize! <= 0 || typeof record.createdAt !== "string" || typeof record.expiresAt !== "string") throw new Error("Invalid upload session record");
  return record as UploadSessionRecord;
}

export function isUploadSessionExpired(record: UploadSessionRecord, now: Date): boolean {
  const expires = Date.parse(record.expiresAt);
  return !Number.isFinite(expires) || now.getTime() >= expires;
}

/** A checkpoint may only resume the exact file and chunk layout recorded by its upload session. */
export function uploadSessionMatches(record: UploadSessionRecord, fileHash: string, size: number, chunkSize: number): boolean {
  return record.fileHash === fileHash && record.size === size && record.chunkSize === chunkSize;
}
