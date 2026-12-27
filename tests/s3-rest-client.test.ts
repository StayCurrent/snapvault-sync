import { createHash, createHmac } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { approvePairing, consumePairing, createPairingOffer, listActiveOffers, pollPairingRequests, receivePairingKey, requestPairing } from "../src/core/pairing";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { createSyncManifest } from "../src/core/sync-protocol";
import type { ObjectStoreTransport } from "../src/core/cloud-connection";
import { createCloudClient } from "../src/targets/cloud-client";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { S3RestClient } from "../src/targets/s3-rest-client";
import { setSyncLanguage } from "../src/i18n";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 11) & 255);
const fixedNow = new Date("2026-12-27T00:00:00.000Z");
const bucket = "test-bucket";
const config = { region: "us-east-1", bucket, accessKeyId: "AKIA-TEST", accessKeySecret: "test-secret", pathStyle: true } as const;

function header(headers: Record<string, string>, name: string): string {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? "";
}
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}
function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function independentAuthorization(request: { method: string; url: string; headers: Record<string, string> }, accessKeyId: string, secret: string, region: string): string {
  const url = new URL(request.url);
  const headers = { ...request.headers, host: url.host };
  delete headers.Authorization;
  delete headers.authorization;
  const entries = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value.trim().replace(/\s+/g, " ")] as const).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const canonicalHeaders = entries.map(([name, value]) => `${name}:${value}\n`).join("");
  const signedHeaders = entries.map(([name]) => name).join(";");
  const payloadHash = header(headers, "x-amz-content-sha256");
  const dateTime = header(headers, "x-amz-date");
  const date = dateTime.slice(0, 8);
  const query = url.search.slice(1).split("&").filter(Boolean).sort().join("&");
  const canonicalRequest = `${request.method}\n${url.pathname}\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${date}/${region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${dateTime}\n${scope}\n${createHash("sha256").update(canonicalRequest).digest("hex")}`;
  const hmac = (value: string, data: string): Buffer => createHmac("sha256", value).update(data).digest();
  const kDate = hmac(`AWS4${secret}`, date);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** In-memory S3 transport with ListObjectsV2 pagination and conditional ETag writes. */
function memoryS3(pathStyle = true) {
  const objects = new Map<string, Uint8Array>();
  const etags = new Map<string, string>();
  const requests: Array<{ method: string; url: string; headers: Record<string, string>; body?: Uint8Array }> = [];
  const transport: ObjectStoreTransport = { async send(request) {
    requests.push(request);
    expect(header(request.headers, "authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=/);
    const url = new URL(request.url);
    const objectKey = pathStyle
      ? decodeURIComponent(url.pathname.startsWith(`/${bucket}/`) ? url.pathname.slice(bucket.length + 2) : url.pathname === `/${bucket}` ? "" : "!unexpected")
      : decodeURIComponent(url.pathname.slice(1));
    if (request.method === "GET" && url.searchParams.get("list-type") === "2") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((item) => item.startsWith(prefix)).sort();
      const max = Number(url.searchParams.get("max-keys") ?? "1000");
      const start = Number(url.searchParams.get("continuation-token") ?? "0");
      const page = all.slice(start, start + max);
      const next = start + max < all.length ? String(start + max) : "";
      const xml = `<ListBucketResult>${page.map((item) => `<Contents><Key>${xmlEscape(item)}</Key></Contents>`).join("")}<IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}</ListBucketResult>`;
      return { status: 200, headers: {}, body: new TextEncoder().encode(xml) };
    }
    if (request.method === "PUT") {
      const ifMatch = header(request.headers, "if-match");
      const ifNoneMatch = header(request.headers, "if-none-match");
      if (ifNoneMatch === "*" && objects.has(objectKey)) return { status: 412, headers: {}, body: new Uint8Array() };
      if (ifMatch && etags.get(objectKey) !== ifMatch) return { status: 412, headers: {}, body: new Uint8Array() };
      objects.set(objectKey, request.body ?? new Uint8Array());
      etags.set(objectKey, `"etag-${requests.length}"`);
      return { status: 200, headers: {}, body: new Uint8Array() };
    }
    if (request.method === "GET") {
      const value = objects.get(objectKey);
      return value ? { status: 200, headers: { ETag: etags.get(objectKey)! }, body: value } : { status: 404, headers: {}, body: new Uint8Array() };
    }
    if (request.method === "DELETE") {
      objects.delete(objectKey);
      etags.delete(objectKey);
      return { status: 204, headers: {}, body: new Uint8Array() };
    }
    return { status: 405, headers: {}, body: new Uint8Array() };
  } };
  return { objects, requests, transport };
}

describe("S3 compatible storage client", () => {
  beforeEach(() => setSyncLanguage("zh"));
  it("signs virtual-hosted object requests with SigV4, payload hash and RFC3986 path segments", async () => {
    const requests: Array<{ method: string; url: string; headers: Record<string, string>; body?: Uint8Array }> = [];
    const transport: ObjectStoreTransport = { async send(request) { requests.push(request); return { status: 200, headers: {}, body: new Uint8Array() }; } };
    const client = new S3RestClient({ region: "us-east-1", bucket, prefix: "sync path", accessKeyId: "AKIA-TEST", accessKeySecret: "test-secret", pathStyle: false }, transport, () => fixedNow);
    const body = new TextEncoder().encode("s3 payload");
    await client.put("folder/a b/笔记.md", body);
    const request = requests[0]!;
    expect(request.url).toBe("https://test-bucket.s3.us-east-1.amazonaws.com/sync%20path/folder/a%20b/%E7%AC%94%E8%AE%B0.md");
    expect(header(request.headers, "x-amz-content-sha256")).toBe(createHash("sha256").update(body).digest("hex"));
    expect(header(request.headers, "authorization")).toContain("/20261227/us-east-1/s3/aws4_request");
    expect(header(request.headers, "authorization")).toBe(independentAuthorization(request, "AKIA-TEST", "test-secret", "us-east-1"));
  });
  it("supports path-style custom endpoints with port, sorted ListObjectsV2 query and session token", async () => {
    const requests: Array<{ method: string; url: string; headers: Record<string, string>; body?: Uint8Array }> = [];
    const transport: ObjectStoreTransport = { async send(request) {
      requests.push(request);
      if (request.method === "PUT") return { status: 200, headers: {}, body: new Uint8Array() };
      const keys = ["prefix/a.md", "prefix/a&b.md", "prefix/space key.md"];
      return { status: 200, headers: {}, body: new TextEncoder().encode(`<ListBucketResult>${keys.map((item) => `<Contents><Key>${xmlEscape(item)}</Key></Contents>`).join("")}<IsTruncated>false</IsTruncated></ListBucketResult>`) };
    } };
    const client = new S3RestClient({ region: "auto", bucket, prefix: "prefix", endpoint: "https://s3.example.com:9000", accessKeyId: "AKIA-TEST", accessKeySecret: "test-secret", sessionToken: "session-token", pathStyle: true }, transport, () => fixedNow);
    expect(await client.listKeys()).toEqual(["a.md", "a&b.md", "space key.md"]);
    const request = requests[0]!;
    expect(request.url).toBe("https://s3.example.com:9000/test-bucket?list-type=2&max-keys=1000&prefix=prefix%2F");
    expect(header(request.headers, "x-amz-security-token")).toBe("session-token");
    expect(header(request.headers, "authorization")).toContain("/20261227/auto/s3/aws4_request");
    expect(header(request.headers, "authorization")).toBe(independentAuthorization(request, "AKIA-TEST", "test-secret", "auto"));
    const putRequests: typeof requests = [];
    transport.send = async (payload) => { putRequests.push(payload); return { status: 200, headers: {}, body: new Uint8Array() }; };
    await client.put("a b.md", new Uint8Array([1, 2]));
    expect(new URL(putRequests[0]!.url).pathname).toBe("/test-bucket/prefix/a%20b.md");
  });
  it("rejects invalid buckets, regions, endpoints and missing credentials before network access", () => {
    const transport: ObjectStoreTransport = { async send() { throw new Error("should not send"); } };
    const valid = { region: "us-east-1", bucket, accessKeyId: "AKIA-TEST", accessKeySecret: "test-secret" };
    expect(() => new S3RestClient({ ...valid, bucket: "Invalid_Bucket" }, transport)).toThrow(/Bucket/);
    expect(() => new S3RestClient({ ...valid, region: "bad/region" }, transport)).toThrow(/Region/);
    expect(() => new S3RestClient({ ...valid, endpoint: "http://s3.example.com" }, transport)).toThrow(/http/);
    expect(() => new S3RestClient({ ...valid, endpoint: "s3.example.com" }, transport)).toThrow(/https:\/\//);
    expect(() => new S3RestClient({ ...valid, endpoint: "https://s3.example.com/path" }, transport)).toThrow(/Endpoint/);
    expect(() => new S3RestClient({ ...valid, accessKeySecret: "" }, transport)).toThrow(/Access Key/);
  });
  it("factory selects S3 or OSS and keeps legacy missing-provider connections on OSS", async () => {
    const fake = memoryS3();
    const s3 = createCloudClient({ provider: "s3", region: "us-east-1", bucket, prefix: "" }, { accessKeyId: "AKIA-TEST", accessKeySecret: "test-secret" }, fake.transport);
    const legacy = createCloudClient({ region: "us-east-1", bucket, prefix: "" }, { accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport);
    expect(s3).toBeInstanceOf(S3RestClient);
    expect(legacy).toBeInstanceOf(OssRestClient);
    await s3.put("probe.txt", new Uint8Array([1]));
    expect(fake.requests[0]!.url).toContain("https://s3.us-east-1.amazonaws.com/test-bucket/probe.txt");
  });
});

describe("S3 encrypted repository and pairing", () => {
  beforeEach(() => setSyncLanguage("zh"));
  it("round-trips encrypted blobs, main head, devices and recovery on S3 without plaintext paths", async () => {
    const fake = memoryS3();
    const client = new S3RestClient(config, fake.transport, () => fixedNow);
    const repo = new OssEncryptedRepository(client, vaultId);
    await repo.initialize();
    const data = new TextEncoder().encode("S3 手机笔记的私密内容");
    const blob = await repo.putBlob(key, data);
    expect(await repo.getBlob(key, blob.objectDigest, blob.hash)).toEqual(data);
    const manifest = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [{ path: "私密/计划.md", hash: blob.hash, size: data.byteLength, objectDigest: blob.objectDigest }] });
    await repo.publishMainHead(key, manifest);
    expect(await repo.readMainHead(key)).toEqual(manifest);
    await repo.putDevice(key, { deviceId: "device-phone-a1", name: "我的手机", platform: "mobile", joinedAt: "2026-12-25T10:00:00.000Z", lastSeenAt: "2026-12-25T10:00:00.000Z" });
    expect((await repo.listDevices(key))[0]?.name).toBe("我的手机");
    const recovery = await repo.putRecovery(key, { originalPath: "旧方案.md", reason: "deleted", deviceId: "device-phone-a1", data, now: new Date("2026-12-25T10:00:00.000Z") });
    expect((await repo.listRecovery(key))[0]).toMatchObject({ id: recovery.id, originalPath: "旧方案.md" });
    for (const stored of fake.objects.values()) {
      const raw = new TextDecoder().decode(stored);
      expect(raw).not.toContain("S3 手机笔记的私密内容");
      expect(raw).not.toContain("旧方案.md");
    }
  });
  it("round-trips encrypted blobs with virtual-hosted addressing when path-style is disabled", async () => {
    const fake = memoryS3(false);
    const client = new S3RestClient({ ...config, pathStyle: false }, fake.transport, () => fixedNow);
    const repo = new OssEncryptedRepository(client, vaultId);
    const data = new TextEncoder().encode("virtual-hosted S3 payload");
    const blob = await repo.putBlob(key, data);
    expect(await repo.getBlob(key, blob.objectDigest, blob.hash)).toEqual(data);
    expect(fake.requests.every((request) => new URL(request.url).hostname === "test-bucket.s3.us-east-1.amazonaws.com")).toBe(true);
  });
  it("uses ETag conditional writes for S3 head concurrency and supports pagination cleanup", async () => {
    const fake = memoryS3();
    const client = new S3RestClient(config, fake.transport, () => fixedNow);
    const repo = new OssEncryptedRepository(client, vaultId);
    const g1 = createSyncManifest({ vaultId, generation: 1, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:00:00.000Z", entries: [] });
    await repo.publishMainHead(key, g1);
    const path = `.snapvault/sync/v1/${vaultId}/main/head.json`;
    const stale = await client.getWithMeta(path);
    expect(stale?.etag).toBeTruthy();
    const g2 = createSyncManifest({ vaultId, generation: 2, deviceId: "device-phone-a1", createdAt: "2026-12-25T10:01:00.000Z", previousDigest: g1.digest, entries: [] });
    await repo.publishMainHead(key, g2);
    const original = client.getWithMeta.bind(client);
    client.getWithMeta = async () => stale;
    const competing = createSyncManifest({ vaultId, generation: 2, deviceId: "device-laptop-b2", createdAt: "2026-12-25T10:01:01.000Z", previousDigest: g1.digest, entries: [] });
    await expect(repo.publishMainHead(key, competing)).rejects.toThrow(/重新预检/);
    client.getWithMeta = original;
    expect((await repo.readMainHead(key))?.digest).toBe(g2.digest);
    for (let i = 0; i < 1005; i += 1) await client.put(`orphan/object-${i}`, new Uint8Array([i & 255]));
    expect((await client.listKeys("orphan/")).length).toBe(1005);
    expect(await repo.purgeOrphanObjects(key)).toBe(0);
    await client.put(`${repo.namespaceDir}/objects/00/${"0".repeat(64)}.json`, new Uint8Array([1]));
    expect(await repo.purgeOrphanObjects(key)).toBe(1);
  });
  it("runs one-time pairing over S3 and maps HTTP/XML errors to useful S3 messages", async () => {
    const fake = memoryS3();
    const client = new S3RestClient(config, fake.transport, () => fixedNow);
    const host = await createPairingOffer(client, vaultId, fixedNow);
    expect(await listActiveOffers(client, fixedNow)).toHaveLength(1);
    const pending = await requestPairing(client, host.code, "My Phone", "mobile", fixedNow);
    const approved = await pollPairingRequests(client, host, fixedNow);
    const dataKey = Uint8Array.from({ length: 32 }, (_, i) => i);
    await approvePairing(client, host, approved[0]!, dataKey);
    const offer = pending.offers[0]!;
    const request = pending.requests[0]!;
    expect(await receivePairingKey(client, pending.secretKey, offer, request.rid)).toEqual(dataKey);
    await consumePairing(client, offer.sid);
    const denied = new S3RestClient(config, { async send() { return { status: 403, headers: {}, body: new TextEncoder().encode("<Error><Code>SignatureDoesNotMatch</Code><Message>bad signature</Message></Error>") }; } }, () => fixedNow);
    await expect(denied.checkAccess()).rejects.toThrow(/SignatureDoesNotMatch.*bad signature/);
    const redirect = new S3RestClient(config, { async send() { return { status: 301, headers: {}, body: new Uint8Array() }; } }, () => fixedNow);
    await expect(redirect.checkAccess()).rejects.toThrow(/Region/);
  });
});
