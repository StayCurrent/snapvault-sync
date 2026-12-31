import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "@noble/hashes/sha2.js";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";
import { createSyncManifest } from "../src/core/sync-protocol";
import { toHex, utf8 } from "../src/core/sync-code";
import { MemoryUploadCheckpointStore } from "../src/core/upload-checkpoint";
import { MemoryBlobDownloadPartStore } from "../src/core/download-parts";
import { expectedChunkCount, UPLOAD_SESSION_TTL_MS } from "../src/core/chunked-blob";
import { userError } from "../src/i18n/errors";
import { memoryOss } from "./oss-encrypted-repo.test";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => i + 11);
const config = { region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret", retry: { attempts: 1 } };
const data = utf8("chunked-secret-payload-0123456789abcdefghijklmnopqrstuvwxyz");

describe("chunked encrypted file blobs", () => {
  const tempRoots: string[] = [];
  afterEach(async () => { for (const root of tempRoots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

  it("stores a large file as encrypted chunks and reconstructs the exact bytes with progress", async () => {
    const fake = memoryOss();
    const store = new MemoryUploadCheckpointStore();
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, checkpoints: store, now: () => new Date("2026-12-30T00:00:00.000Z") });
    const progress: number[] = [];
    const result = await repo.putBlob(key, data, { onProgress: (bytes) => progress.push(bytes) });
    expect(result.hash).toBe(toHex(sha256(data)));
    expect(result.transferredBytes).toBe(data.byteLength);
    expect(result.resumedBytes).toBe(0);
    expect(progress.reduce((sum, value) => sum + value, 0)).toBe(data.byteLength);
    expect([...fake.objects.keys()].some((item) => item.includes(`/${vaultId}/main/blobs/`))).toBe(true);
    expect([...fake.objects.keys()].filter((item) => item.includes(`/${vaultId}/main/chunks/`))).toHaveLength(expectedChunkCount(data.byteLength, 16));
    expect([...fake.objects.keys()].some((item) => item.includes(`/${vaultId}/main/objects/${result.objectDigest}`))).toBe(false);
    expect([...fake.objects.values()].every((bytes) => !new TextDecoder().decode(bytes).includes("chunked-secret-payload"))).toBe(true);
    expect(new TextDecoder().decode(await repo.getBlob(key, result.objectDigest, result.hash))).toBe(new TextDecoder().decode(data));
  });

  it("keeps reading both legacy whole-file objects and new chunked objects", async () => {
    const fake = memoryOss();
    const legacy = await new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId).putBlob(key, data);
    const reader = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    expect(await reader.getBlob(key, legacy.objectDigest, legacy.hash)).toEqual(data);
    const chunked = await reader.putBlob(key, data);
    expect(await new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId).getBlob(key, chunked.objectDigest, chunked.hash)).toEqual(data);
  });

  it("rejects a corrupted or missing chunk instead of returning partial plaintext", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const result = await repo.putBlob(key, data);
    const chunkKey = [...fake.objects.keys()].find((item) => item.includes("/chunks/"))!;
    fake.objects.set(chunkKey, new Uint8Array([1, 2, 3]));
    await expect(repo.getBlob(key, result.objectDigest, result.hash)).rejects.toThrow();
    await expect(repo.getBlob(key, result.objectDigest, "0".repeat(64))).rejects.toThrow();
  });

  it("reads a chunked file with bounded parallel chunk requests", async () => {
    const fake = memoryOss();
    const payload = Uint8Array.from({ length: 16 * 12 }, (_, index) => index & 255);
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkDownloadConcurrency: 3 });
    const result = await repo.putBlob(key, payload);
    let active = 0; let peak = 0;
    const transport = { async send(request: any) {
      if (request.method === "GET" && request.url.includes("/chunks/")) {
        active += 1; peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        try { return await fake.transport.send(request); } finally { active -= 1; }
      }
      return fake.transport.send(request);
    } };
    const reader = new OssEncryptedRepository(new OssRestClient(config, transport as any), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkDownloadConcurrency: 3 });
    expect(await reader.getBlob(key, result.objectDigest, result.hash)).toEqual(payload);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("resumes an interrupted chunked download from persisted parts after a repository restart", async () => {
    const fake = memoryOss();
    const payload = Uint8Array.from({ length: 16 * 10 }, (_, index) => (index * 7) & 255);
    const source = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const blob = await source.putBlob(key, payload);
    const parts = new MemoryBlobDownloadPartStore();
    let chunkRequests = 0; let interrupt = true;
    const flaky: any = { async send(request: any) {
      if (request.method === "GET" && request.url.includes("/chunks/")) {
        chunkRequests += 1;
        if (interrupt && chunkRequests === 4) { interrupt = false; throw userError("oss.network"); }
      }
      return fake.transport.send(request);
    } };
    const first = new OssEncryptedRepository(new OssRestClient(config, flaky), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkDownloadConcurrency: 1, downloadParts: parts });
    await expect(first.getBlob(key, blob.objectDigest, blob.hash)).rejects.toThrow();
    expect(parts.parts.size).toBe(3);
    expect(chunkRequests).toBe(4);
    const before = chunkRequests;
    const reopened = new OssEncryptedRepository(new OssRestClient(config, flaky), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkDownloadConcurrency: 1, downloadParts: parts });
    expect(await reopened.getBlob(key, blob.objectDigest, blob.hash)).toEqual(payload);
    expect(chunkRequests - before).toBe(expectedChunkCount(payload.byteLength, 16) - 3);
    await reopened.clearDownloadParts(blob.objectDigest, blob.hash);
    expect(parts.parts.size).toBe(0);
  });

  it("uploads independent chunks with bounded concurrency without changing the object format", async () => {
    const fake = memoryOss(); let active = 0; let peak = 0;
    const transport = { async send(request: any) {
      if (request.method === "PUT" && request.url.includes("/chunks/")) {
        active += 1; peak = Math.max(peak, active);
        try { await new Promise((resolve) => setTimeout(resolve, 8)); return await fake.transport.send(request); }
        finally { active -= 1; }
      }
      return fake.transport.send(request);
    } };
    const payload = Uint8Array.from({ length: 16 * 12 }, (_, index) => (index * 11) & 255);
    const repo = new OssEncryptedRepository(new OssRestClient(config, transport as any), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkUploadConcurrency: 3 });
    const result = await repo.putBlob(key, payload);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(3);
    expect(result.hash).toBe(toHex(sha256(payload)));
    expect(await repo.getBlob(key, result.objectDigest, result.hash)).toEqual(payload);
  });
  it("resumes an interrupted upload from the local checkpoint instead of re-sending completed chunks", async () => {
    const fake = memoryOss(); const store = new MemoryUploadCheckpointStore();
    let chunkPuts = 0; let failAtSecond = true;
    const transport = { async send(request:any) {
      if (request.method === "PUT" && request.url.includes("/chunks/")) {
        chunkPuts += 1;
        if (failAtSecond && chunkPuts === 2) { failAtSecond = false; throw userError("oss.network"); }
      }
      return fake.transport.send(request);
    } };
    const client = () => new OssRestClient(config, transport as any);
    const options = { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkUploadConcurrency: 1, checkpoints: store, now: () => new Date("2026-12-30T00:00:00.000Z") };
    const first = new OssEncryptedRepository(client(), vaultId, "main", options);
    await expect(first.putBlob(key, data)).rejects.toThrow();
    expect(chunkPuts).toBe(2);
    expect(store.values.size).toBe(1);
    const [checkpoint] = [...store.values.values()];
    expect(Object.keys(checkpoint!.chunks)).toHaveLength(1);
    const before = chunkPuts;
    const second = new OssEncryptedRepository(client(), vaultId, "main", options);
    const result = await second.putBlob(key, data);
    expect(chunkPuts - before).toBe(expectedChunkCount(data.byteLength, 16) - 1);
    expect(result.resumedBytes).toBe(16);
    expect(await second.getBlob(key, result.objectDigest, result.hash)).toEqual(data);
  });

  it("restarts a resumable upload when a checkpointed chunk is no longer present remotely", async () => {
    const fake = memoryOss(); const store = new MemoryUploadCheckpointStore();
    let chunkPuts = 0;
    const transport = { async send(request:any) {
      if (request.method === "PUT" && request.url.includes("/chunks/")) {
        chunkPuts += 1;
        if (chunkPuts === 2) throw userError("oss.network");
      }
      return fake.transport.send(request);
    } };
    const client = new OssRestClient(config, transport as any);
    const options = { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkUploadConcurrency: 1, checkpoints: store, now: () => new Date("2026-12-30T00:00:00.000Z") };
    const first = new OssEncryptedRepository(client, vaultId, "main", options);
    await expect(first.putBlob(key, data)).rejects.toThrow();
    const completedChunk = [...fake.objects.keys()].find((item) => item.includes("/chunks/"))!;
    fake.objects.delete(completedChunk);
    const before = chunkPuts;
    const second = new OssEncryptedRepository(client, vaultId, "main", options);
    const result = await second.putBlob(key, data);
    expect(chunkPuts - before).toBe(expectedChunkCount(data.byteLength, 16));
    expect(result.resumedBytes).toBe(0);
    expect(await second.getBlob(key, result.objectDigest, result.hash)).toEqual(data);
  });

  it("keeps head-referenced chunks and active-session chunks while collecting unreferenced storage", async () => {
    const fake = memoryOss(); const store = new MemoryUploadCheckpointStore();
    let now = new Date("2026-12-30T00:00:00.000Z");
    let failSecondChunk = false; let attempt = 0;
    const transport = { async send(request:any) {
      if (request.method === "PUT" && request.url.includes("/chunks/") && failSecondChunk) {
        attempt += 1;
        if (attempt === 2) { failSecondChunk = false; throw userError("oss.network"); }
      }
      return fake.transport.send(request);
    } };
    const client = new OssRestClient(config, transport as any);
    const options = { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, chunkUploadConcurrency: 1, checkpoints: store, now: () => now };
    const repo = new OssEncryptedRepository(client, vaultId, "main", options);
    const first = await repo.putBlob(key, data);
    await repo.publishMainHead(key, createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: now.toISOString(), entries: [{ path: "a.md", hash: first.hash, size: data.byteLength, objectDigest: first.objectDigest }] }));
    const other = utf8("second-file-for-active-session".repeat(2));
    failSecondChunk = true;
    await expect(repo.putBlob(key, other)).rejects.toThrow();
    const otherCheckpoint = [...store.values.values()].find((item) => item.fileHash === toHex(sha256(other)))!;
    const otherChunk = `${repo.namespaceDir}/chunks/${otherCheckpoint.sessionId}/${Object.values(otherCheckpoint.chunks)[0]!.digest}.json`;
    expect(fake.objects.has(otherChunk)).toBe(true);
    const straySession = "f".repeat(32); const strayDigest = "e".repeat(64);
    await client.put(`${repo.namespaceDir}/objects/00/${"0".repeat(64)}.json`, new Uint8Array([1]));
    await client.put(`${repo.namespaceDir}/blobs/11/${"1".repeat(64)}.json`, new Uint8Array([2]));
    await client.put(`${repo.namespaceDir}/chunks/${straySession}/${strayDigest}.json`, new Uint8Array([3]));
    expect(await repo.purgeOrphanObjects(key)).toBe(3);
    expect(fake.objects.has(otherChunk)).toBe(true);
    now = new Date(now.getTime() + UPLOAD_SESSION_TTL_MS + 1000);
    expect(await repo.purgeOrphanObjects(key)).toBeGreaterThanOrEqual(3);
    expect(fake.objects.has(otherChunk)).toBe(false);
    expect([...fake.objects.keys()].filter((item) => item.includes("/chunks/"))).toHaveLength(expectedChunkCount(data.byteLength, 16));
    expect(await repo.getBlob(key, first.objectDigest, first.hash)).toEqual(data);
  });

  it("supports the same chunked format and garbage collection in a local/NAS repository", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-chunked-")); tempRoots.push(root);
    const store = new MemoryUploadCheckpointStore();
    const repo = new EncryptedLocalRepository(root, vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, checkpoints: store });
    await repo.initialize();
    const result = await repo.putBlob(key, data);
    expect(new TextDecoder().decode(await repo.getBlob(key, result.objectDigest, result.hash))).toBe(new TextDecoder().decode(data));
    await repo.publishMainHead(key, createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "2026-12-30T00:00:00.000Z", entries: [{ path: "a.md", hash: result.hash, size: data.byteLength, objectDigest: result.objectDigest }] }));
    await fs.mkdir(path.join(repo.namespaceDir, "objects", "00"), { recursive: true });
    await fs.writeFile(path.join(repo.namespaceDir, "objects", "00", `${"0".repeat(64)}.json`), "stray");
    expect(await repo.purgeOrphanObjects(key)).toBe(1);
    expect(new TextDecoder().decode(await repo.getBlob(key, result.objectDigest, result.hash))).toBe(new TextDecoder().decode(data));
  });

  it("refuses cleanup before deleting anything when a referenced blob container is missing", async () => {
    const fake = memoryOss();
    const client = new OssRestClient(config, fake.transport);
    const repo = new OssEncryptedRepository(client, vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const result = await repo.putBlob(key, data);
    await repo.publishMainHead(key, createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "2026-12-30T00:00:00.000Z", entries: [{ path: "a.md", hash: result.hash, size: data.byteLength, objectDigest: result.objectDigest }] }));
    const stray = `${repo.namespaceDir}/objects/00/${"0".repeat(64)}.json`;
    await client.put(stray, new Uint8Array([1]));
    await client.delete(`${repo.namespaceDir}/blobs/${result.objectDigest.slice(0, 2)}/${result.objectDigest}.json`);
    await expect(repo.purgeOrphanObjects(key)).rejects.toThrow();
    expect(fake.objects.has(stray)).toBe(true);

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-chunked-gc-")); tempRoots.push(root);
    const local = new EncryptedLocalRepository(root, vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    await local.initialize();
    const localBlob = await local.putBlob(key, data);
    await local.publishMainHead(key, createSyncManifest({ vaultId, generation: 1, deviceId: "device-abc123", createdAt: "2026-12-30T00:00:00.000Z", entries: [{ path: "a.md", hash: localBlob.hash, size: data.byteLength, objectDigest: localBlob.objectDigest }] }));
    await fs.mkdir(path.join(local.namespaceDir, "objects", "00"), { recursive: true });
    const localStray = path.join(local.namespaceDir, "objects", "00", `${"0".repeat(64)}.json`);
    await fs.writeFile(localStray, "stray");
    await fs.rm(path.join(local.namespaceDir, "blobs", localBlob.objectDigest.slice(0, 2), `${localBlob.objectDigest}.json`));
    await expect(local.purgeOrphanObjects(key)).rejects.toThrow();
    expect((await fs.stat(localStray)).isFile()).toBe(true);
  });
});
