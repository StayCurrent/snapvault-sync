import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";
import { EncryptedRecoveryStore } from "../src/core/recovery-store";
import { recoveryV2ChunkPath, recoveryV2MetaPath } from "../src/core/chunked-recovery";
import { expectedChunkCount } from "../src/core/chunked-blob";
import { memoryOss } from "./oss-encrypted-repo.test";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => i + 21);
const data = new TextEncoder().encode("recovery-secret-payload-0123456789abcdefghijklmnopqrstuvwxyz");
const config = { region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" };

describe("chunked recovery area", () => {
  const tempRoots: string[] = [];
  afterEach(async () => { for (const root of tempRoots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

  it("lists chunked recovery metadata without downloading every chunk, then restores and removes it", async () => {
    const fake = memoryOss(); let chunkGets = 0;
    const transport = { async send(request: any) { if (request.method === "GET" && request.url.includes("/recovery-chunks/")) chunkGets += 1; return fake.transport.send(request); } };
    const now = new Date("2026-12-30T00:00:00.000Z");
    const repo = new OssEncryptedRepository(new OssRestClient(config, transport as any), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, now: () => now });
    const summary = await repo.putRecovery(key, { originalPath: "large.bin", reason: "overwritten", deviceId: "device-abc123", data, now });
    expect(summary.size).toBe(data.byteLength);
    expect(fake.objects.has(`${repo.namespaceDir}/${recoveryV2MetaPath(summary.id)}`)).toBe(true);
    expect([...fake.objects.keys()].filter((item) => item.includes("/recovery-chunks/"))).toHaveLength(expectedChunkCount(data.byteLength, 16));
    const before = chunkGets;
    expect(await repo.listRecovery(key)).toMatchObject([{ id: summary.id, originalPath: "large.bin", size: data.byteLength }]);
    expect(chunkGets).toBe(before);
    const restored = await repo.getRecoveryData(key, summary.id);
    expect(Buffer.from(restored.dataBase64, "base64")).toEqual(Buffer.from(data));
    expect(chunkGets).toBeGreaterThan(before);
    await repo.removeRecovery(key, summary.id);
    expect(await repo.listRecovery(key)).toEqual([]);
    expect([...fake.objects.keys()].some((item) => item.includes("/recovery-chunks/"))).toBe(false);
  });

  it("drops expired chunked recovery items and their blocks", async () => {
    const fake = memoryOss();
    let now = new Date("2026-12-30T00:00:00.000Z");
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0, now: () => now });
    const summary = await repo.putRecovery(key, { originalPath: "expired.bin", reason: "deleted", deviceId: "device-abc123", data, now });
    now = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
    expect(await repo.purgeRecovery(key, now)).toMatchObject([{ id: summary.id }]);
    expect(await repo.listRecovery(key)).toEqual([]);
    expect([...fake.objects.keys()].some((item) => item.includes("/recovery-chunks/"))).toBe(false);
  });

  it("keeps recovery blocks referenced by metadata and removes only unreferenced recovery blocks", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const summary = await repo.putRecovery(key, { originalPath: "kept.bin", reason: "deleted", deviceId: "device-abc123", data });
    const strayId = "d".repeat(32); const strayDigest = "c".repeat(64);
    await repo.client.put(`${repo.namespaceDir}/${recoveryV2ChunkPath(strayId, strayDigest)}`, new Uint8Array([1]));
    expect(await repo.purgeOrphanObjects(key)).toBe(1);
    expect([...fake.objects.keys()].filter((item) => item.includes("/recovery-chunks/"))).toHaveLength(expectedChunkCount(data.byteLength, 16));
    expect((await repo.listRecovery(key))[0]?.id).toBe(summary.id);
  });

  it("does not delete staged data when a chunked recovery metadata record is damaged", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient(config, fake.transport), vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const summary = await repo.putRecovery(key, { originalPath: "protected.bin", reason: "deleted", deviceId: "device-abc123", data });
    const stray = `${repo.namespaceDir}/objects/00/${"0".repeat(64)}.json`;
    await repo.client.put(stray, new Uint8Array([1]));
    fake.objects.set(`${repo.namespaceDir}/${recoveryV2MetaPath(summary.id)}`, new Uint8Array([9]));
    await expect(repo.purgeOrphanObjects(key)).rejects.toThrow();
    expect(fake.objects.has(stray)).toBe(true);
    expect([...fake.objects.keys()].filter((item) => item.includes("/recovery-chunks/"))).toHaveLength(expectedChunkCount(data.byteLength, 16));

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-recovery-gc-")); tempRoots.push(root);
    const local = new EncryptedLocalRepository(root, vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    await local.initialize();
    const localSummary = await local.putRecovery(key, { originalPath: "protected.bin", reason: "deleted", deviceId: "device-abc123", data });
    const localStray = path.join(local.namespaceDir, "objects", "00", `${"0".repeat(64)}.json`);
    await fs.mkdir(path.dirname(localStray), { recursive: true });
    await fs.writeFile(localStray, "stray");
    await fs.writeFile(path.join(local.namespaceDir, "recovery-meta", `${localSummary.id}.json`), "damaged");
    await expect(local.purgeOrphanObjects(key)).rejects.toThrow();
    expect((await fs.stat(localStray)).isFile()).toBe(true);
  });

  it("uses the same chunked recovery format for local/NAS", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-recovery-v2-")); tempRoots.push(root);
    const repo = new EncryptedLocalRepository(root, vaultId, "main", { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    await repo.initialize();
    const summary = await repo.putRecovery(key, { originalPath: "local-large.bin", reason: "deleted", deviceId: "device-abc123", data });
    const items = await repo.listRecovery(key);
    expect(items).toMatchObject([{ id: summary.id, originalPath: "local-large.bin" }]);
    const store = new EncryptedRecoveryStore(root, repo.namespaceDir, vaultId, { largeFileChunking: true, chunkSize: 16, chunkThreshold: 0 });
    const item = await store.readData(key, summary.id);
    expect(Buffer.from(item.dataBase64, "base64")).toEqual(Buffer.from(data));
    await store.remove(key, summary.id);
    expect(await store.list(key)).toEqual([]);
  });
});
