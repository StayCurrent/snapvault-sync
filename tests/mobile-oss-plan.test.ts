import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { executeLocalSync } from "../src/core/local-sync-executor";
import { previewMobileOssSync } from "../src/core/mobile-oss-plan";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { OssRestClient } from "../src/targets/oss-rest-client";
import type { MobileVaultBackend } from "../src/platform/mobile-vault";
import { executeMobileOssSync } from "../src/core/mobile-oss-executor";
import { MobileSyncTransaction } from "../src/core/mobile-sync-transaction";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => i + 5);
function memoryOss() {
  const objects = new Map<string, { body: Uint8Array; etag: string }>(); let count = 0;
  return { objects, transport: { send: async (request: any) => {
    count += 1; const url = new URL(request.url); const objectKey = decodeURIComponent(url.pathname.slice(1));
    if (request.method === "GET" && url.searchParams.get("list-type") === "2") return { status: 200, headers: {}, body: new TextEncoder().encode("<ListBucketResult></ListBucketResult>") };
    if (request.method === "PUT") { const current = objects.get(objectKey); if ((request.headers["If-None-Match"] === "*" || request.headers["if-none-match"] === "*") && current) return { status: 412, headers: {}, body: new Uint8Array() }; objects.set(objectKey, { body: request.body, etag: `"e${count}"` }); return { status: 200, headers: {}, body: new Uint8Array() }; }
    if (request.method === "GET") { const value = objects.get(objectKey); return value ? { status: 200, headers: { ETag: value.etag }, body: value.body } : { status: 404, headers: {}, body: new Uint8Array() }; }
    return { status: 200, headers: {}, body: new Uint8Array() };
  } } };
}
function mobileBackend(files: Map<string, Uint8Array> = new Map()): MobileVaultBackend {
  const dirs = new Set<string>();
  return { async listFiles() { return [...files.keys()].filter((p) => !p.startsWith(".")); }, async readBinary(p) { const v = files.get(p); if (!v) throw new Error("ENOENT"); return v; }, async writeBinary(p, d) { files.set(p, d.slice()); }, async exists(p) { return files.has(p) || dirs.has(p); }, async remove(p) { files.delete(p); }, async ensureFolder(p) { dirs.add(p); }, async rename(a, b) { const v = files.get(a)!; files.delete(a); files.set(b, v); }, async listAllFiles(prefix) { return [...files.keys()].filter((p) => p.startsWith(prefix + "/")); }, async removeFolder(prefix) { for (const p of [...files.keys()]) if (p.startsWith(prefix + "/")) files.delete(p); dirs.delete(prefix); } };
}

describe("移动端 OSS 只读预检（不写 Vault）", () => {
  let temp: string;
  beforeEach(async () => { temp = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-mobile-plan-")); });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });
  it("桌面加密上传后，手机只读预检列出应下载项且不能修改本地/远端", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    await fs.writeFile(path.join(temp, "a.md"), "desktop note");
    const desktop = await executeLocalSync({ vaultRoot: temp, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    const files = new Map<string, ArrayBuffer | Uint8Array>(); const backend = mobileBackend(files as any);
    const before = fake.objects.size;
    const preview = await previewMobileOssSync({ backend, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    expect(preview.generation).toBe(desktop.manifest.generation);
    expect(preview.local).toEqual([]);
    expect(preview.plan.actions).toEqual([expect.objectContaining({ kind: "download", path: "a.md", added: true })]);
    expect(await backend.listFiles()).toEqual([]);
    expect(fake.objects.size).toBe(before);
  });
  it("带同步码解出的错误密钥读取远端 head 时失败，不产生可用同步计划", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    await fs.writeFile(path.join(temp, "a.md"), "desktop note");
    await executeLocalSync({ vaultRoot: temp, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    await expect(previewMobileOssSync({ backend: mobileBackend(), repo, key: new Uint8Array(32), deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } })).rejects.toThrow();
  });
  it("手机可下载桌面笔记、修改并上传，再应用自己保存的基线", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    await fs.writeFile(path.join(temp, "a.md"), "from desktop");
    await executeLocalSync({ vaultRoot: temp, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    const files = new Map<string, Uint8Array>(); const backend = mobileBackend(files);
    const first = await executeMobileOssSync({ backend, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    expect(new TextDecoder().decode(files.get("a.md"))).toBe("from desktop");
    expect(first.downloaded).toBe(1);
    files.set("a.md", new TextEncoder().encode("edited on phone")); files.set("手机新笔记.md", new TextEncoder().encode("mobile creation"));
    const baseline = { entries: Object.fromEntries(first.manifest.entries.map((e) => [e.path, { hash: e.hash, size: e.size }])) };
    const second = await executeMobileOssSync({ backend, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline });
    expect(second.uploaded).toBe(2); expect(second.manifest.generation).toBe(first.manifest.generation + 1);
    expect(second.manifest.entries.map((e) => e.path)).toEqual(["a.md", "手机新笔记.md"]);
  });
  it("手机端发布失败时撤销本次下载的新文件，不留下半同步 Vault", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    await fs.writeFile(path.join(temp, "a.md"), "desktop");
    await executeLocalSync({ vaultRoot: temp, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    const files = new Map<string, Uint8Array>();
    repo.publishMainHead = async () => { throw new Error("模拟手机网络断开"); };
    await expect(executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } })).rejects.toThrow("网络断开");
    expect(files.has("a.md")).toBe(false);
  });
  it("模拟手机应用被杀后下次启动按隐藏 journal 整体回滚半应用文件", async () => {
    const files = new Map<string, Uint8Array>(); const backend = mobileBackend(files); const d = ".snapvault-sync-local/txn-crash"; const t = (s: string) => new TextEncoder().encode(s);
    await backend.ensureFolder(`${d}/backup`); await backend.writeBinary(`${d}/journal.json`, t(JSON.stringify({ format: "snapvault-sync-mobile-journal-v1", id: "txn-crash", status: "applying", ops: [
      { path: "keep.md", kind: "write", originalExisted: true, backupFile: "0.bak" }, { path: "new.md", kind: "write", originalExisted: false, backupFile: null }, { path: "gone.md", kind: "delete", originalExisted: true, backupFile: "2.bak" },
    ] })));
    await backend.writeBinary(`${d}/backup/0.bak`, t("old")); await backend.writeBinary(`${d}/backup/2.bak`, t("gone-old"));
    files.set("keep.md", t("partially updated")); files.set("new.md", t("half")); // gone 已被删
    expect(await MobileSyncTransaction.recoverPending(backend)).toBe(1);
    expect(new TextDecoder().decode(files.get("keep.md"))).toBe("old");
    expect(new TextDecoder().decode(files.get("gone.md"))).toBe("gone-old");
    expect(files.has("new.md")).toBe(false);
    expect([...files.keys()].some((p) => p.startsWith(".snapvault-sync-local/"))).toBe(false);
  });
});
