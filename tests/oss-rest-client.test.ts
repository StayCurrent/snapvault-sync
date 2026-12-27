import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { fromBase64 } from "../src/core/sync-code";
import type { ObjectStoreResponse, ObjectStoreTransport } from "../src/core/cloud-connection";
import { OssRestClient } from "../src/targets/oss-rest-client";

const bucket = "test-bucket";
const host = "test-bucket.oss-cn-hangzhou.aliyuncs.com";
const accessKeyId = "test-ak";
const accessKeySecret = "test-secret";
const basePrefix = "team/library";
const endpoint = `https://${host}`;
const dataKey = Uint8Array.from({ length: 32 }, (_, index) => index);

interface CapturedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
}

function header(headers: Record<string, string>, name: string): string {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? "";
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function xmlResponse(keys: string[], next = ""): ObjectStoreResponse {
  const contents = keys.map((key) => `<Contents><Key>${xmlEscape(key)}</Key></Contents>`).join("");
  const continuation = next ? `<NextContinuationToken>${xmlEscape(next)}</NextContinuationToken>` : "";
  return {
    status: 200,
    headers: {},
    body: new TextEncoder().encode(`<ListBucketResult>${contents}<IsTruncated>${next ? "true" : "false"}</IsTruncated>${continuation}</ListBucketResult>`),
  };
}

/** Independent OSS V1 HMAC-SHA1 calculation; the resource is supplied by the test, not inferred from the client. */
function independentAuthorization(request: CapturedRequest, resource: string): string {
  const canonicalOssHeaders = Object.entries(request.headers)
    .filter(([name]) => name.toLowerCase().startsWith("x-oss-"))
    .map(([name, value]) => `${name.toLowerCase()}:${value.trim()}\n`)
    .sort()
    .join("");
  const stringToSign = `${request.method}\n\n${header(request.headers, "content-type")}\n${header(request.headers, "date")}\n${canonicalOssHeaders}${resource}`;
  const signature = createHmac("sha1", accessKeySecret).update(stringToSign, "utf8").digest("base64");
  return `OSS ${accessKeyId}:${signature}`;
}

function signatureError(): ObjectStoreResponse {
  return {
    status: 403,
    headers: {},
    body: new TextEncoder().encode("<Error><Code>SignatureDoesNotMatch</Code><Message>The request signature we calculated does not match the signature you provided. Check your key and signing method.</Message></Error>"),
  };
}

/** Strict in-memory OSS: every request must carry the V1 signature for its real canonical resource. */
function strictMemoryOss(prefix: string) {
  const objects = new Map<string, Uint8Array>();
  const etags = new Map<string, string>();
  const requests: CapturedRequest[] = [];
  const base = prefix ? `${prefix}/` : "";
  const transport: ObjectStoreTransport = { async send(request) {
    requests.push(request);
    const url = new URL(request.url);
    const isList = request.method === "GET" && url.searchParams.get("list-type") === "2";
    let fullPath: string;
    if (isList) {
      if (url.pathname !== "/") return signatureError();
      if (header(request.headers, "authorization") !== independentAuthorization(request, `/${bucket}/`)) return signatureError();
      const listPrefix = url.searchParams.get("prefix") ?? "";
      const all = [...objects.keys()].filter((item) => item.startsWith(listPrefix)).sort();
      const max = Number(url.searchParams.get("max-keys") ?? "1000");
      const start = Number(url.searchParams.get("continuation-token") ?? "0");
      const page = all.slice(start, start + max);
      const next = start + max < all.length ? String(start + max) : "";
      return xmlResponse(page, next);
    }
    fullPath = decodeURIComponent(url.pathname.slice(1));
    if (base && !fullPath.startsWith(base)) return signatureError();
    if (header(request.headers, "authorization") !== independentAuthorization(request, `/${bucket}/${fullPath}`)) return signatureError();
    if (request.method === "PUT") {
      if (header(request.headers, "x-oss-forbid-overwrite") === "true" && objects.has(fullPath)) return { status: 412, headers: {}, body: new Uint8Array() };
      const ifMatch = header(request.headers, "if-match");
      if (ifMatch && etags.get(fullPath) !== ifMatch) return { status: 412, headers: {}, body: new Uint8Array() };
      objects.set(fullPath, request.body ?? new Uint8Array());
      etags.set(fullPath, `"etag-${requests.length}"`);
      return { status: 200, headers: {}, body: new Uint8Array() };
    }
    if (request.method === "GET") {
      const value = objects.get(fullPath);
      return value ? { status: 200, headers: { ETag: etags.get(fullPath)! }, body: value } : { status: 404, headers: {}, body: new Uint8Array() };
    }
    if (request.method === "DELETE") {
      objects.delete(fullPath);
      etags.delete(fullPath);
      return { status: 204, headers: {}, body: new Uint8Array() };
    }
    return { status: 405, headers: {}, body: new Uint8Array() };
  } };
  return { objects, requests, transport };
}

const clientConfig = { region: "cn-hangzhou", bucket, prefix: basePrefix, accessKeyId, accessKeySecret };

describe("OSS V1 bucket-level requests", () => {
  it("lists objects and probes access at the bucket root with a canonicalized /bucket/ signature", async () => {
    const requests: CapturedRequest[] = [];
    const transport: ObjectStoreTransport = { async send(request) {
      requests.push(request);
      const url = new URL(request.url);
      if (url.searchParams.get("max-keys") === "1") return xmlResponse([]);
      if (url.searchParams.get("continuation-token")) return xmlResponse([`${basePrefix}/space key.md`, `${basePrefix}2/foreign.md`]);
      return xmlResponse([`${basePrefix}/a.md`, `${basePrefix}/a&b.md`, "foreign/a.md"], "page-2");
    } };
    const client = new OssRestClient(clientConfig, transport);
    expect(await client.listKeys()).toEqual(["a.md", "a&b.md", "space key.md"]);
    expect(requests).toHaveLength(2);
    expect(requests[0]!.url).toBe(`${endpoint}/?list-type=2&max-keys=1000&prefix=team%2Flibrary%2F`);
    expect(requests[1]!.url).toBe(`${endpoint}/?list-type=2&max-keys=1000&prefix=team%2Flibrary%2F&continuation-token=page-2`);
    for (const request of requests) {
      expect(new URL(request.url).pathname).toBe("/");
      expect(header(request.headers, "authorization")).toBe(independentAuthorization(request, `/${bucket}/`));
    }
    await client.checkAccess();
    const probe = requests[2]!;
    expect(probe.url).toBe(`${endpoint}/?list-type=2&max-keys=1&prefix=team%2Flibrary%2F`);
    expect(new URL(probe.url).pathname).toBe("/");
    expect(header(probe.headers, "authorization")).toBe(independentAuthorization(probe, `/${bucket}/`));
  });

  it("keeps the library prefix in object URLs and object signatures", async () => {
    const requests: CapturedRequest[] = [];
    const transport: ObjectStoreTransport = { async send(request) { requests.push(request); return { status: 200, headers: {}, body: new Uint8Array() }; } };
    const client = new OssRestClient({ ...clientConfig, securityToken: "session-token" }, transport);
    await client.put("folder/a b.md", new TextEncoder().encode("payload"), { ifNoneMatch: "*" });
    await client.get("folder/a b.md");
    await client.delete("folder/a b.md");
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/team/library/folder/a%20b.md",
      "/team/library/folder/a%20b.md",
      "/team/library/folder/a%20b.md",
    ]);
    for (const request of requests) {
      expect(header(request.headers, "x-oss-security-token")).toBe("session-token");
      expect(header(request.headers, "authorization")).toBe(independentAuthorization(request, `/${bucket}/team/library/folder/a b.md`));
    }
    expect(header(requests[0]!.headers, "x-oss-forbid-overwrite")).toBe("true");
  });

  it("lists, decrypts and restores a recovery item with a non-empty prefix", async () => {
    const fake = strictMemoryOss(basePrefix);
    const repo = new OssEncryptedRepository(new OssRestClient(clientConfig, fake.transport), "0123456789abcdef0123456789abcdef");
    const data = new TextEncoder().encode("recovery payload");
    const first = await repo.putRecovery(dataKey, { originalPath: "old/plan.md", reason: "deleted", deviceId: "device-phone-a1", data, now: new Date("2026-12-27T00:00:00.000Z") });
    const summaries = await repo.listRecovery(dataKey);
    expect(summaries).toMatchObject([{ id: first.id, originalPath: "old/plan.md", size: data.byteLength }]);
    const restored = await repo.getRecoveryData(dataKey, first.id);
    expect(new TextDecoder().decode(fromBase64(restored.dataBase64))).toBe("recovery payload");
    expect(fake.requests.some((request) => request.method === "GET" && new URL(request.url).searchParams.get("list-type") === "2" && new URL(request.url).pathname === "/")).toBe(true);
  });
});
