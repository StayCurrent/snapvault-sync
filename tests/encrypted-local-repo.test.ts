import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";
import { createSyncManifest } from "../src/core/sync-protocol";
import { setSyncLanguage } from "../src/i18n";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, index) => (index * 7) & 255);
const device = "device-phone01";

describe("desktop local/NAS encrypted sync repository", () => {
  let root: string;
  beforeEach(async () => { setSyncLanguage("zh"); root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-repo-")); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it("stores authenticated ciphertext with opaque digests and no plaintext paths", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const secret = { path: "私密项目/计划.md", text: "top secret note" };
    const digest = await repo.putRecord(key, "manifest", secret);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await repo.listObjectDigests()).toEqual([digest]);
    const onDisk = await fs.readFile(path.join(repo.namespaceDir, "objects", digest.slice(0, 2), `${digest}.json`), "utf8");
    expect(onDisk).not.toContain("私密项目");
    expect(onDisk).not.toContain("top secret note");
    expect(await repo.getRecord(key, "manifest", digest)).toEqual(secret);
    await expect(repo.getRecord(key, "other-purpose", digest)).rejects.toThrow();
    // Idempotent put: same plaintext random nonce differs => second object, first untouched.
    const second = await repo.putRecord(key, "manifest", secret);
    expect(second).not.toBe(digest);
    expect(await repo.listObjectDigests()).toHaveLength(2);
  });

  it("publishes encrypted immutable generations and rejects rollback or identity confusion", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const first = createSyncManifest({ vaultId, generation: 1, deviceId: device, createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    await repo.publishHead(key, device, first);
    expect(await repo.readHead(key, device)).toEqual(first);
    const headFile = path.join(root, ".snapvault", "sync", "v1", vaultId, "main", "heads", `${device}.json`);
    const ciphertext = await fs.readFile(headFile, "utf8");
    expect(ciphertext).not.toContain(device);
    const second = createSyncManifest({ vaultId, generation: 2, deviceId: device, createdAt: "2026-12-25T10:01:00.000Z", previousDigest: first.digest, entries: [] });
    await repo.publishHead(key, device, second);
    expect((await repo.readHead(key, device))?.generation).toBe(2);
    await expect(repo.publishHead(key, device, first)).rejects.toThrow(/increase/);
    const wrongChain = createSyncManifest({ vaultId, generation: 3, deviceId: device, createdAt: "2026-12-25T10:02:00.000Z", previousDigest: first.digest, entries: [] });
    await expect(repo.publishHead(key, device, wrongChain)).rejects.toThrow(/previous digest/);
    await expect(repo.publishHead(key, "device-other1", second)).rejects.toThrow(/identity/);
    await expect(repo.readHead(new Uint8Array(32), device)).rejects.toThrow();
  });

  it("rejects corrupted object contents", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const digest = await repo.putRecord(key, "manifest", { hello: "world" });
    const file = path.join(repo.namespaceDir, "objects", digest.slice(0, 2), `${digest}.json`);
    await fs.writeFile(file, "corrupted");
    await expect(repo.getRecord(key, "manifest", digest)).rejects.toThrow(/digest mismatch/);
  });

  it("加密保存并校验文件内容，拒绝摘要或明文哈希不匹配", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const data = new TextEncoder().encode("绝密附件内容");
    const { objectDigest, hash } = await repo.putBlob(key, data);
    expect(objectDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await repo.getBlob(key, objectDigest, hash)).toEqual(data);
    const onDisk = await fs.readFile(path.join(repo.namespaceDir, "objects", objectDigest.slice(0, 2), `${objectDigest}.json`), "utf8");
    expect(onDisk).not.toContain("绝密附件内容");
    await expect(repo.getBlob(key, objectDigest, "0".repeat(64))).rejects.toThrow(/哈希/);
    await expect(repo.getBlob(new Uint8Array(32), objectDigest, hash)).rejects.toThrow();
  });

  it("列出并验证多设备 head，不把其它设备误当成本机", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const a = createSyncManifest({ vaultId, generation: 1, deviceId: device, createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    const b = createSyncManifest({ vaultId, generation: 1, deviceId: "device-laptop02", createdAt: "2026-12-25T10:02:00.000Z", entries: [] });
    await repo.publishHead(key, device, a);
    await repo.publishHead(key, "device-laptop02", b);
    const heads = await repo.listHeads(key);
    expect(heads.map((head) => head.deviceId).sort()).toEqual([device, "device-laptop02"].sort());
    await expect(repo.listHeads(new Uint8Array(32))).rejects.toThrow();
  });

  it("每台设备独立登记加密的设备信息，可列出其它已加入设备且不泄露明文", async () => {
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    const phone = { deviceId: "device-phone01", name: "我的手机", platform: "mobile" as const, os: "Android", appVersion: "0.1.0", joinedAt: "2026-12-25T10:00:00.000Z", lastSeenAt: "2026-12-25T10:05:00.000Z" };
    const laptop = { ...phone, deviceId: "device-laptop02", name: "办公电脑", platform: "desktop" as const, os: "Windows" };
    expect(await repo.listDevices(key)).toEqual([]);
    await repo.putDevice(key, phone);
    await repo.putDevice(key, laptop);
    const devices = await repo.listDevices(key);
    expect(devices.map((item) => item.name).sort()).toEqual(["办公电脑", "我的手机"]);
    const file = path.join(repo.namespaceDir, "devices", "device-phone01.json");
    const raw = await fs.readFile(file, "utf8");
    expect(raw).not.toContain("我的手机");
    expect(raw).not.toContain("device-phone01");
    await expect(repo.listDevices(new Uint8Array(32))).rejects.toThrow();
    await expect(repo.putDevice(key, { ...phone, name: "   " })).rejects.toThrow(/长度/);
  });
});
