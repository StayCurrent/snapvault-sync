import { beforeEach, describe, expect, it } from "vitest";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { OssRestClient, type OssRestTransport } from "../src/targets/oss-rest-client";
import { createSyncManifest } from "../src/core/sync-protocol";
import { setSyncLanguage } from "../src/i18n";
import { fromBase64 } from "../src/core/sync-code";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 11) & 255);

/** 最小内存 OSS：支持对象 PUT/GET/DELETE 与 ListObjectsV2，不连接真实账号。 */
export function memoryOss() {
  const objects = new Map<string, Uint8Array>();
  const etags = new Map<string, string>();
  let requests = 0;
  const transport: OssRestTransport = { async send(request) {
    requests += 1;
    expect(request.headers.Authorization).toMatch(/^OSS test-ak:/);
    expect(request.headers.Date).toBeTruthy();
    const url = new URL(request.url);
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("test-bucket.oss-cn-hangzhou.aliyuncs.com");
    const objectKey = decodeURIComponent(url.pathname.slice(1));
    if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [...objects.keys()].filter((item) => item.startsWith(prefix)).sort();
      const delimiter = url.searchParams.get("delimiter");
      if (delimiter) {
        const prefixes = [...new Set(keys.map((item) => item.slice(prefix.length).split(delimiter, 1)[0]!).filter(Boolean).map((item) => `${prefix}${item}${delimiter}`))].sort();
        const xml = `<ListBucketResult>${prefixes.map((item) => `<CommonPrefixes><Prefix>${item}</Prefix></CommonPrefixes>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
        return { status: 200, headers: {}, body: new TextEncoder().encode(xml) };
      }
      const xml = `<ListBucketResult>${keys.map((item) => `<Contents><Key>${item}</Key></Contents>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`;
      return { status: 200, headers: {}, body: new TextEncoder().encode(xml) };
    }
    if (request.method === "PUT") {
      const ifMatch = request.headers["If-Match"] ?? request.headers["if-match"]; const ifNone = request.headers["If-None-Match"] ?? request.headers["if-none-match"];
      if (ifNone === "*" && objects.has(objectKey)) return { status: 412, headers: {}, body: new Uint8Array() };
      if (ifMatch && etags.get(objectKey) !== ifMatch) return { status: 412, headers: {}, body: new Uint8Array() };
      objects.set(objectKey, request.body!); etags.set(objectKey, `"etag-${requests}"`); return { status: 200, headers: {}, body: new Uint8Array() };
    }
    if (request.method === "GET") { const value = objects.get(objectKey); return value ? { status: 200, headers: { ETag: etags.get(objectKey)! }, body: value } : { status: 404, headers: {}, body: new Uint8Array() }; }
    if (request.method === "DELETE") { objects.delete(objectKey); etags.delete(objectKey); return { status: 204, headers: {}, body: new Uint8Array() }; }
    return { status: 405, headers: {}, body: new Uint8Array() };
  } };
  return { objects, transport, get requests() { return requests; } };
}

describe("纯 Web 阿里云 OSS 加密仓库", () => {
  beforeEach(() => setSyncLanguage("zh"));
  it("通过 OSS V1 签名上传加密文件与主 head，可完整下载，云端无明文路径/内容", async () => {
    const fake = memoryOss();
    const client = new OssRestClient({ region: "oss-cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport);
    const repo = new OssEncryptedRepository(client, vaultId);
    await repo.initialize();
    const data = new TextEncoder().encode("手机笔记的私密内容");
    const blob = await repo.putBlob(key, data);
    expect(await repo.getBlob(key, blob.objectDigest, blob.hash)).toEqual(data);
    const manifest = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [{ path: "私密/计划.md", hash: blob.hash, size: data.byteLength, objectDigest: blob.objectDigest }] });
    expect(await repo.readMainHead(key)).toBeNull();
    await repo.publishMainHead(key, manifest);
    expect(await repo.readMainHead(key)).toEqual(manifest);
    await repo.putDevice(key, { deviceId: "device-phone-a1", name: "我的手机", platform: "mobile", joinedAt: "2026-12-25T10:00:00.000Z", lastSeenAt: "2026-12-25T10:00:00.000Z" });
    expect((await repo.listDevices(key))[0]?.name).toBe("我的手机");
    const recovery = await repo.putRecovery(key, { originalPath: "旧方案.md", reason: "deleted", deviceId: "device-phone-a1", data, now: new Date("2026-12-25T10:00:00.000Z") });
    expect((await repo.listRecovery(key))[0]).toMatchObject({ id: recovery.id, originalPath: "旧方案.md" });
    for (const stored of fake.objects.values()) { const raw = new TextDecoder().decode(stored); expect(raw).not.toContain("手机笔记的私密内容"); expect(raw).not.toContain("旧方案.md"); }
    expect(fake.requests).toBeGreaterThan(5);
  });
  it("两个设备基于同一旧 head 提交时，后写者被 ETag 条件写拒绝而不是覆盖赢家", async () => {
    const fake = memoryOss();
    const client = new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport);
    const repo = new OssEncryptedRepository(client, vaultId);
    const g1 = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    await repo.publishMainHead(key, g1);
    const path = `.snapvault/sync/v1/${vaultId}/main/head.json`;
    const stale = await client.getWithMeta(path);
    expect(stale?.etag).toBeTruthy();
    const g2 = createSyncManifest({ vaultId, generation: 2, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:01:00.000Z", previousDigest: g1.digest, entries: [] });
    await repo.publishMainHead(key, g2);
    const original = client.getWithMeta.bind(client);
    // 模拟网络读取延迟：后写者仍以为云端 head 是 g1，但真正 PUT 时服务端 ETag 已变。
    client.getWithMeta = async () => stale;
    const competing = createSyncManifest({ vaultId, generation: 2, deviceId: "device-laptop-b2", createdAt: "2026-12-25T10:01:01.000Z", previousDigest: g1.digest, entries: [] });
    await expect(repo.publishMainHead(key, competing)).rejects.toThrow(/重新预检/);
    client.getWithMeta = original;
    expect((await repo.readMainHead(key))?.digest).toBe(g2.digest);
  });
  it("continues OSS commits when PutObject rejects If-Match, then verifies the stored head", async () => {
    const fake = memoryOss();
    let rejected = 0;
    const transport: OssRestTransport = { async send(request) {
      if (request.method === "PUT" && Object.keys(request.headers).some((name) => name.toLowerCase() === "if-match")) {
        rejected += 1;
        return { status: 400, headers: {}, body: new TextEncoder().encode("<Error><Code>NotImplemented</Code><Message>If-Match is not supported</Message></Error>") };
      }
      return fake.transport.send(request);
    } };
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, transport), vaultId);
    const g1 = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    const g2 = createSyncManifest({ vaultId, generation: 2, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:01:00.000Z", previousDigest: g1.digest, entries: [] });
    const g3 = createSyncManifest({ vaultId, generation: 3, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:02:00.000Z", previousDigest: g2.digest, entries: [] });
    await repo.publishMainHead(key, g1);
    await repo.publishMainHead(key, g2);
    expect(rejected).toBe(1);
    expect((await repo.readMainHead(key))?.digest).toBe(g2.digest);
    await repo.publishMainHead(key, g3);
    expect(rejected).toBe(1);
    expect((await repo.readMainHead(key))?.digest).toBe(g3.digest);
  });
  it("stops after an OSS compatibility fallback if the post-write head check does not find its manifest", async () => {
    const fake = memoryOss();
    const transport: OssRestTransport = { async send(request) {
      if (request.method === "PUT" && Object.keys(request.headers).some((name) => name.toLowerCase() === "if-match")) {
        return { status: 400, headers: {}, body: new TextEncoder().encode("<Error><Code>NotImplemented</Code></Error>") };
      }
      return fake.transport.send(request);
    } };
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, transport), vaultId);
    const g1 = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    const g2 = createSyncManifest({ vaultId, generation: 2, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:01:00.000Z", previousDigest: g1.digest, entries: [] });
    await repo.publishMainHead(key, g1);
    repo.readMainHeadWithMeta = async () => ({ manifest: g1 });
    await expect(repo.publishMainHead(key, g2)).rejects.toThrow(/重新预检/);
  });
  it("恢复区可校验读取、单项移除并在严格超过 7×24 小时后清理到期项", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport), vaultId);
    const data = new TextEncoder().encode("recovery payload");
    const day0 = new Date("2026-12-25T10:00:00.000Z");
    const first = await repo.putRecovery(key, { originalPath: "a.md", reason: "deleted", deviceId: "device-phone-a1", data, now: day0 });
    const second = await repo.putRecovery(key, { originalPath: "b.md", reason: "overwritten", deviceId: "device-phone-a1", data, now: new Date(day0.getTime() + 24 * 60 * 60 * 1000) });
    const loaded = await repo.getRecoveryData(key, first.id);
    expect(new TextDecoder().decode(fromBase64(loaded.dataBase64))).toBe("recovery payload");
    expect(loaded.originalPath).toBe("a.md");
    expect(await repo.purgeRecovery(key, new Date(day0.getTime() + 7 * 24 * 60 * 60 * 1000))).toEqual([]);
    const purged = await repo.purgeRecovery(key, new Date(day0.getTime() + 7 * 24 * 60 * 60 * 1000 + 1));
    expect(purged.map((item) => item.id)).toEqual([first.id]);
    expect((await repo.listRecovery(key)).map((item) => item.id)).toEqual([second.id]);
    await repo.removeRecovery(key, second.id);
    expect(await repo.listRecovery(key)).toEqual([]);
    await expect(repo.getRecoveryData(key, second.id)).rejects.toThrow();
  });

  it("reads only the current device record for authorization and treats removal as inactive", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport), vaultId);
    const device = { deviceId: "device-phone-a1", name: "Phone", platform: "mobile" as const, joinedAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" };
    await repo.putDevice(key, device);
    expect(await repo.getDevice(key, device.deviceId)).toMatchObject({ deviceId: device.deviceId, name: "Phone" });
    expect(await repo.isDeviceActive(key, device.deviceId)).toBe(true);
    expect(await repo.getDevice(key, "device-missing-a1")).toBeNull();
    expect(await repo.isDeviceActive(key, "device-missing-a1")).toBe(false);
    await expect(repo.getDevice(key, "../not-a-device")).rejects.toThrow();
    await repo.removeDevice(key, device.deviceId);
    expect(await repo.isDeviceActive(key, device.deviceId)).toBe(false);
  });
});
