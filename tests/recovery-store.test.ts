import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";
import { EncryptedRecoveryStore, RECOVERY_RETENTION_MS } from "../src/core/recovery-store";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const day = (offset: number) => new Date(Date.parse("2026-12-25T10:00:00.000Z") + offset);

describe("7 天共享加密恢复区", () => {
  let root: string;
  let store: EncryptedRecoveryStore;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-recovery-"));
    const repo = new EncryptedLocalRepository(root, vaultId);
    await repo.initialize();
    store = new EncryptedRecoveryStore(root, repo.namespaceDir, vaultId);
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it("加密保存旧版本，可跨设备列表并按哈希校验恢复", async () => {
    const data = new TextEncoder().encode("被删除的宝贵旧笔记");
    const saved = await store.put(key, { originalPath: "Notes/旧方案.md", reason: "deleted", deviceId: "device-phone01", data, now: day(0) });
    expect(saved.size).toBe(data.byteLength);
    const items = await store.list(key);
    expect(items).toEqual([saved]);
    const restored = await store.readData(key, saved.id);
    expect(new TextEncoder().encode(restored.dataBase64 ? Buffer.from(restored.dataBase64, "base64").toString("utf8") : "")).toEqual(data);
    const files = await fs.readdir(path.join(root, ".snapvault", "sync", "v1", vaultId, "main", "recovery"));
    const raw = await fs.readFile(path.join(root, ".snapvault", "sync", "v1", vaultId, "main", "recovery", files[0]), "utf8");
    expect(raw).not.toContain("旧方案");
    expect(raw).not.toContain("被删除的宝贵旧笔记");
    await expect(store.list(new Uint8Array(32))).rejects.toThrow();
  });

  it("严格 7×24 小时：未到期保留，超时在下一次清理时删除", async () => {
    const data = new TextEncoder().encode("old");
    const saved = await store.put(key, { originalPath: "a.md", reason: "overwritten", deviceId: "device-laptop02", data, now: day(0) });
    expect(await store.purgeExpired(key, new Date(day(0).getTime() + RECOVERY_RETENTION_MS))).toEqual([]);
    const purged = await store.purgeExpired(key, new Date(day(0).getTime() + RECOVERY_RETENTION_MS + 1));
    expect(purged).toEqual([saved]);
    expect(await store.list(key)).toEqual([]);
    await expect(store.readData(key, saved.id)).rejects.toThrow();
  });

  it("恢复区副本被篡改时拒绝读取", async () => {
    const saved = await store.put(key, { originalPath: "a.md", reason: "merged", deviceId: "device-laptop02", data: new TextEncoder().encode("text"), now: day(0) });
    const file = path.join(root, ".snapvault", "sync", "v1", vaultId, "main", "recovery", `${saved.id}.json`);
    const original = await fs.readFile(file, "utf8");
    await fs.writeFile(file, original.replace("v1", "v9"));
    await expect(store.readData(key, saved.id)).rejects.toThrow();
  });
  it("用户确认恢复后可单独移除该项，不影响其他旧版本", async () => {
    const a = await store.put(key, { originalPath: "a.md", reason: "deleted", deviceId: "device-phone01", data: new TextEncoder().encode("a"), now: day(0) });
    const b = await store.put(key, { originalPath: "b.md", reason: "overwritten", deviceId: "device-phone01", data: new TextEncoder().encode("b"), now: day(0) });
    await store.remove(key, a.id);
    expect((await store.list(key)).map((item) => item.id)).toEqual([b.id]);
    await expect(store.readData(key, a.id)).rejects.toThrow();
  });
});
