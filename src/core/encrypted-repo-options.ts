import type { UploadCheckpointStore } from "./upload-checkpoint";
import { DEFAULT_BLOB_CHUNK_SIZE, DEFAULT_BLOB_CHUNK_THRESHOLD, DEFAULT_CHUNK_DOWNLOAD_CONCURRENCY } from "./chunked-blob";
import type { BlobDownloadPartStore } from "./download-parts";

export interface EncryptedRepositoryOptions {
  /** Opt-in because chunked objects are not readable by older plugin versions. */
  largeFileChunking?: boolean;
  chunkSize?: number;
  chunkThreshold?: number;
  /** Parallel chunk reads per file (1–8); defaults to 4. */
  chunkDownloadConcurrency?: number;
  checkpoints?: UploadCheckpointStore;
  downloadParts?: BlobDownloadPartStore;
  /** Injectable clock for deterministic session/checkpoint tests. */
  now?: () => Date;
}

export interface ResolvedEncryptedRepositoryOptions {
  largeFileChunking: boolean;
  chunkSize: number;
  chunkThreshold: number;
  chunkDownloadConcurrency: number;
  checkpoints?: UploadCheckpointStore;
  downloadParts?: BlobDownloadPartStore;
  now: () => Date;
}

export function resolveRepositoryOptions(options: EncryptedRepositoryOptions = {}): ResolvedEncryptedRepositoryOptions {
  const chunkSize = Number.isSafeInteger(options.chunkSize) && options.chunkSize! > 0 ? options.chunkSize! : DEFAULT_BLOB_CHUNK_SIZE;
  const chunkThreshold = Number.isSafeInteger(options.chunkThreshold) && options.chunkThreshold! >= 0 ? options.chunkThreshold! : DEFAULT_BLOB_CHUNK_THRESHOLD;
  const chunkDownloadConcurrency = Number.isSafeInteger(options.chunkDownloadConcurrency) && options.chunkDownloadConcurrency! > 0
    ? Math.min(8, options.chunkDownloadConcurrency!) : DEFAULT_CHUNK_DOWNLOAD_CONCURRENCY;
  return { largeFileChunking: options.largeFileChunking === true, chunkSize, chunkThreshold, chunkDownloadConcurrency, ...(options.checkpoints ? { checkpoints: options.checkpoints } : {}), ...(options.downloadParts ? { downloadParts: options.downloadParts } : {}), now: options.now ?? (() => new Date()) };
}
