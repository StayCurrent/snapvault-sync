import { describe, expect, it } from "vitest";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { S3RestClient } from "../src/targets/s3-rest-client";
import type { ObjectStoreTransport } from "../src/core/cloud-connection";

const enc = (value: string) => new TextEncoder().encode(value);
const response = (status: number, body = "", headers: Record<string, string> = {}) => ({ status, headers, body: enc(body) });

describe("cloud request retries and object metadata", () => {
  it("retries an OSS server failure and returns the successful response", async () => {
    let calls = 0;
    const transport: ObjectStoreTransport = { async send() { calls += 1; return calls === 1 ? response(503, "", { "Retry-After": "0" }) : response(200, "payload", { ETag: '"e1"', "x-oss-version-id": "v-oss" }); } };
    const client = new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "ak", accessKeySecret: "secret", retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 } }, transport);
    expect(new TextDecoder().decode(await client.get("a.md")!)).toBe("payload");
    expect(calls).toBe(2);
    expect((await client.getWithMeta("a.md"))?.versionId).toBe("v-oss");
  });

  it("does not retry OSS authorization failures and falls back only when If-Match itself is unsupported", async () => {
    let denied = 0;
    const deniedTransport: ObjectStoreTransport = { async send() { denied += 1; return response(403, "<Error><Code>AccessDenied</Code></Error>"); } };
    const deniedClient = new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "ak", accessKeySecret: "secret", retry: { attempts: 4, baseDelayMs: 0, maxDelayMs: 0 } }, deniedTransport);
    await expect(deniedClient.get("a.md")).rejects.toThrow();
    expect(denied).toBe(1);

    let writes = 0; const requests: Array<{ headers: Record<string,string> }> = [];
    const notImplemented: ObjectStoreTransport = { async send(request) {
      writes += 1; requests.push(request);
      const names = Object.keys(request.headers).map((name) => name.toLowerCase());
      if (names.includes("x-oss-forbid-overwrite")) return response(409, "<Error><Code>FileAlreadyExists</Code></Error>");
      if (names.includes("if-match")) return response(400, "<Error><Code>NotImplemented</Code><Message>not supported</Message></Error>");
      return response(200, "", { ETag: '"fallback"', "x-oss-version-id": "v-fallback" });
    } };
    const conditional = new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "ak", accessKeySecret: "secret", retry: { attempts: 4, baseDelayMs: 0, maxDelayMs: 0 } }, notImplemented);
    const fallback = await conditional.put("head.json", enc("new"), { ifMatch: '"old"' });
    expect(fallback).toMatchObject({ conditionalFallback: true, versionId: "v-fallback", etag: '"fallback"' });
    expect(writes).toBe(2);
    expect(Object.keys(requests[0]!.headers).some((name) => name.toLowerCase() === "if-match")).toBe(true);
    expect(Object.keys(requests[1]!.headers).some((name) => name.toLowerCase() === "if-match")).toBe(false);
    const cached = await conditional.put("head.json", enc("newer"), { ifMatch: '"fallback"' });
    expect(cached.conditionalFallback).toBe(true);
    expect(writes).toBe(3);
    expect(Object.keys(requests[2]!.headers).some((name) => name.toLowerCase() === "if-match")).toBe(false);
    await expect(conditional.put("head.json", enc("new"), { ifNoneMatch: "*" })).rejects.toThrow();
    expect(writes).toBe(4);
    expect(Object.keys(requests[3]!.headers).some((name) => name.toLowerCase() === "x-oss-forbid-overwrite")).toBe(true);
  });

  it("retries an S3 server failure and captures the object VersionId", async () => {
    let calls = 0;
    const transport: ObjectStoreTransport = { async send() { calls += 1; return calls === 1 ? response(503) : response(200, "s3", { ETag: '"etag"', "x-amz-version-id": "v-s3" }); } };
    const client = new S3RestClient({ region: "us-east-1", bucket: "test-bucket", accessKeyId: "ak", accessKeySecret: "secret", retry: { attempts: 2, baseDelayMs: 0, maxDelayMs: 0 } }, transport);
    expect(new TextDecoder().decode(await client.get("a.md")!)).toBe("s3");
    expect(calls).toBe(2);
    expect((await client.getWithMeta("a.md"))?.versionId).toBe("v-s3");
  });

  it("lists only immediate OSS/S3 library prefixes with delimiter requests", async () => {
    const ossRequests: string[] = [];
    const oss: ObjectStoreTransport = { async send(request) {
      ossRequests.push(request.url);
      return response(200, `<ListBucketResult><CommonPrefixes><Prefix>base/.snapvault/sync/v1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>base/.snapvault/sync/v1/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/</Prefix></CommonPrefixes></ListBucketResult>`);
    } };
    const client = new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", prefix: "base", accessKeyId: "ak", accessKeySecret: "secret" }, oss);
    expect(await client.listCommonPrefixes(".snapvault/sync/v1/")).toEqual([".snapvault/sync/v1/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/", ".snapvault/sync/v1/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/"]);
    expect(ossRequests[0]).toContain("delimiter=%2F");

    const s3Requests: string[] = [];
    const s3: ObjectStoreTransport = { async send(request) {
      s3Requests.push(request.url);
      return response(200, `<ListBucketResult><CommonPrefixes><Prefix>base/.snapvault/sync/v1/cccccccccccccccccccccccccccccccc/</Prefix></CommonPrefixes></ListBucketResult>`);
    } };
    const s3Client = new S3RestClient({ region: "us-east-1", bucket: "test-bucket", prefix: "base", accessKeyId: "ak", accessKeySecret: "secret" }, s3);
    expect(await s3Client.listCommonPrefixes(".snapvault/sync/v1/")).toEqual([".snapvault/sync/v1/cccccccccccccccccccccccccccccccc/"]);
    expect(s3Requests[0]).toContain("delimiter=%2F");
  });
});
