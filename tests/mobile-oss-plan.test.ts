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
import { expectedChunkCount } from "../src/core/chunked-blob";
import { MemoryMergeBaseStore } from "../src/core/merge-base";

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
    const files = new Map<string, Uint8Array>([["local.md", new TextEncoder().encode("local")]]);
    repo.publishMainHead = async () => { throw new Error("模拟手机网络断开"); };
    await expect(executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } })).rejects.toThrow("网络断开");
    expect(files.has("a.md")).toBe(false); expect(files.has("local.md")).toBe(true);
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
  it("mobile executor uses the opted-in chunk format and downloads it back byte-for-byte", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId, "main", { largeFileChunking: true, chunkSize: 32, chunkThreshold: 0 });
    const payload = Uint8Array.from({ length: 200 }, (_, index) => index % 251);
    const files = new Map<string, Uint8Array>(); files.set("large.bin", payload);
    const first = await executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    expect(first.manifest.entries).toMatchObject([{ path: "large.bin", size: payload.byteLength }]);
    expect([...fake.objects.keys()].some((item) => item.includes("/blobs/"))).toBe(true);
    expect([...fake.objects.keys()].filter((item) => item.includes("/chunks/"))).toHaveLength(expectedChunkCount(payload.byteLength, 32));
    const receiving = new Map<string, Uint8Array>();
    await executeMobileOssSync({ backend: mobileBackend(receiving), repo, key, deviceId: "device-tablet-c3", strategy: "bidirectional", baseline: { entries: {} } });
    expect(receiving.get("large.bin")).toEqual(payload);
  });
  it("uses the mobile download window for multiple files instead of serial reads", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const files = new Map<string, Uint8Array>();
    for (let index = 0; index < 8; index += 1) files.set(`note-${index}.md`, new TextEncoder().encode(`mobile-${index}`));
    await executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    const original = repo.getBlob.bind(repo);
    let active = 0; let peak = 0;
    repo.getBlob = async (masterKey, objectDigest, expectedHash, transfer) => {
      active += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); return await original(masterKey, objectDigest, expectedHash, transfer); }
      finally { active -= 1; }
    };
    const receiving = new Map<string, Uint8Array>();
    const result = await executeMobileOssSync({ backend: mobileBackend(receiving), repo, key, deviceId: "device-tablet-c3", strategy: "bidirectional", baseline: { entries: {} }, platform: "mobile" });
    expect(result.downloaded).toBe(8);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(2);
    expect(new TextDecoder().decode(receiving.get("note-7.md"))).toBe("mobile-7");
  });
  it("auto-merges non-overlapping mobile text edits when the base is cached locally", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const mobileA = new Map<string, Uint8Array>([[ "shared.md", new TextEncoder().encode("one\ntwo\nthree\n") ]]);
    const mobileB = new Map<string, Uint8Array>(); const basesA = new MemoryMergeBaseStore(); const basesB = new MemoryMergeBaseStore();
    const a1 = await executeMobileOssSync({ backend: mobileBackend(mobileA), repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} }, mergeBaseStore: basesA });
    const b1 = await executeMobileOssSync({ backend: mobileBackend(mobileB), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} }, mergeBaseStore: basesB });
    mobileA.set("shared.md", new TextEncoder().encode("ONE from A\ntwo\nthree\n"));
    await executeMobileOssSync({ backend: mobileBackend(mobileA), repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: Object.fromEntries(a1.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) }, mergeBaseStore: basesA });
    mobileB.set("shared.md", new TextEncoder().encode("one\ntwo\nTHREE from B\n"));
    const merged = await executeMobileOssSync({ backend: mobileBackend(mobileB), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: Object.fromEntries(b1.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) }, mergeBaseStore: basesB });
    expect(merged.conflictCopies).toEqual([]);
    expect(new TextDecoder().decode(mobileB.get("shared.md"))).toBe("ONE from A\ntwo\nTHREE from B\n");
    expect([...mobileB.keys()].some((path) => path.includes(".sync-conflict-"))).toBe(false);
  });
  it("backs up multiple local deletions concurrently before publishing tombstones", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const files = new Map<string, Uint8Array>(); for (let index = 0; index < 8; index += 1) files.set(`delete-${index}.md`, new TextEncoder().encode(`remove-${index}`));
    const first = await executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    const baseline = { entries: Object.fromEntries(first.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
    files.clear();
    let active = 0; let peak = 0; let recoveryCalls = 0;
    const originalPut = repo.putRecovery.bind(repo);
    repo.putRecovery = async (masterKey, input) => {
      active += 1; recoveryCalls += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); return await originalPut(masterKey, input); } finally { active -= 1; }
    };
    let recoveryAtPublish = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => {
      recoveryAtPublish = [...fake.objects.keys()].filter((item) => item.includes("/recovery/")).length;
      return originalPublish(masterKey, manifest);
    };
    const progress: Array<{ phase: string; completed: number; total: number; bytes: number; totalBytes: number }> = [];
    const result = await executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline, platform: "mobile", onProgress: (value) => progress.push(value) });
    expect(result.deletedRemote).toBe(8); expect(result.uploaded).toBe(0);
    expect(recoveryCalls).toBe(8); expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(2);
    expect(recoveryAtPublish).toBe(8); expect(files.size).toBe(0);
    expect(Object.keys(result.manifest.tombstones)).toHaveLength(8);
    expect(progress.some((value) => value.phase === "recovering" && value.total === 8 && value.totalBytes > 0)).toBe(true);
  });
  it("applies local deletions without republishing an unchanged remote manifest", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const deleting = new Map<string, Uint8Array>(); const receiver = new Map<string, Uint8Array>();
    for (let index = 0; index < 8; index += 1) deleting.set(`remote-delete-${index}.md`, new TextEncoder().encode(`local-copy-${index}`));
    const published = await executeMobileOssSync({ backend: mobileBackend(deleting), repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    const received = await executeMobileOssSync({ backend: mobileBackend(receiver), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    const deletingBaseline = { entries: Object.fromEntries(published.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
    const receiverBaseline = { entries: Object.fromEntries(received.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
    deleting.clear();
    await executeMobileOssSync({ backend: mobileBackend(deleting), repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: deletingBaseline });
    const current = await repo.readMainHead(key); if (!current) throw new Error("missing remote head");
    const recoveryBefore = [...fake.objects.keys()].filter((item) => item.includes("/recovery/")).length;
    let active = 0; let peak = 0; let recoveryCalls = 0; const originalPut = repo.putRecovery.bind(repo);
    repo.putRecovery = async (masterKey, input) => {
      active += 1; recoveryCalls += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); return await originalPut(masterKey, input); } finally { active -= 1; }
    };
    let publishes = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => { publishes += 1; return originalPublish(masterKey, manifest); };
    const receiverBackend = mobileBackend(receiver); const originalRemove = receiverBackend.remove.bind(receiverBackend);
    let recoveryAtFirstDelete = -1;
    receiverBackend.remove = async (path) => {
      if (!path.startsWith(".snapvault-sync-local/") && recoveryAtFirstDelete < 0) recoveryAtFirstDelete = [...fake.objects.keys()].filter((item) => item.includes("/recovery/")).length;
      return originalRemove(path);
    };
    const progress: Array<{ phase: string; completed: number; total: number; bytes: number; totalBytes: number }> = [];
    const result = await executeMobileOssSync({ backend: receiverBackend, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: receiverBaseline, platform: "mobile", onProgress: (value) => progress.push(value) });
    expect(result.deletedLocal).toBe(8); expect(result.downloaded).toBe(0);
    expect(recoveryCalls).toBe(8); expect(recoveryAtFirstDelete).toBe(recoveryBefore + 8);
    expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(2);
    expect(publishes).toBe(0); expect(result.manifest.generation).toBe(current.generation); expect(result.manifest.digest).toBe(current.digest);
    expect(await repo.readMainHead(key)).toEqual(current);
    expect(receiver.size).toBe(0); expect(Object.keys(result.manifest.tombstones)).toHaveLength(8);
    expect(progress.some((value) => value.phase === "recovering" && value.total === 8 && value.totalBytes > 0)).toBe(true);
  });
  it("does not publish deletions when a recovery copy fails, leaving local files and the old head intact", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const files = new Map<string, Uint8Array>(); for (let index = 0; index < 4; index += 1) files.set(`protected-${index}.md`, new TextEncoder().encode(`keep-${index}`));
    const first = await executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    const baseline = { entries: Object.fromEntries(first.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
    files.delete("protected-2.md");
    let calls = 0; const originalPut = repo.putRecovery.bind(repo);
    repo.putRecovery = async (masterKey, input) => { calls += 1; if (calls === 1) throw new Error("recovery write failed"); return originalPut(masterKey, input); };
    await expect(executeMobileOssSync({ backend: mobileBackend(files), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline })).rejects.toThrow("recovery write failed");
    const head = await repo.readMainHead(key);
    expect(head?.generation).toBe(first.manifest.generation); expect(Object.keys(head?.tombstones ?? {})).toHaveLength(0);
    expect(files.has("protected-2.md")).toBe(false); expect(files.has("protected-0.md")).toBe(true);
  });
  it("does not publish or advance the generation for no-change and download-only syncs", async () => {
    const fake = memoryOss(); const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport as any), vaultId);
    const source = new Map<string, Uint8Array>([["stable.md", new TextEncoder().encode("unchanged")]]);
    const first = await executeMobileOssSync({ backend: mobileBackend(source), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    const baseline = { entries: Object.fromEntries(first.manifest.entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) };
    const before = await repo.readMainHead(key); let publishes = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => { publishes += 1; return originalPublish(masterKey, manifest); };
    let authorizationChecks = 0;
    const second = await executeMobileOssSync({ backend: mobileBackend(source), repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline, assertCommitAllowed: async () => { authorizationChecks += 1; } });
    expect([second.uploaded, second.downloaded, second.deletedLocal, second.deletedRemote]).toEqual([0, 0, 0, 0]);
    expect(publishes).toBe(0); expect(authorizationChecks).toBe(1); expect(second.manifest.digest).toBe(first.manifest.digest); expect(second.manifest.generation).toBe(first.manifest.generation);
    expect(await repo.readMainHead(key)).toEqual(before); expect(new TextDecoder().decode(source.get("stable.md"))).toBe("unchanged");
    const receiver = new Map<string, Uint8Array>();
    const joined = await executeMobileOssSync({ backend: mobileBackend(receiver), repo, key, deviceId: "device-tablet-c3", strategy: "bidirectional", baseline: { entries: {} } });
    expect(joined.downloaded).toBe(1); expect(publishes).toBe(0); expect(joined.manifest.generation).toBe(first.manifest.generation);
    expect(await repo.readMainHead(key)).toEqual(before); expect(new TextDecoder().decode(receiver.get("stable.md"))).toBe("unchanged");
  });
});
