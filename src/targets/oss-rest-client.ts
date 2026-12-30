import { hmac } from "@noble/hashes/hmac.js";
import { sha1 } from "@noble/hashes/legacy.js";
import { toBase64 } from "../core/sync-code";
import { utf8 } from "../core/sync-code";
import { ObjectStoreError, type ObjectStoreClient, type ObjectStorePutResult, type ObjectStoreResponse, type ObjectStoreTransport } from "../core/cloud-connection";
import { syncErrorMessage } from "../i18n/errors";
import { DEFAULT_RETRY_POLICY, retryAfterMsFromHeaders, withRetry, type RetryPolicy } from "../core/retry";

export interface OssRestConfig { region: string; bucket: string; prefix?: string; endpoint?: string; accessKeyId: string; accessKeySecret: string; securityToken?: string; retry?: Partial<RetryPolicy>; }
export type OssRestResponse = ObjectStoreResponse;
export type OssRestTransport = ObjectStoreTransport;
export class OssRestError extends ObjectStoreError { constructor(status: number, message: string, retryAfterMs?: number) { super(status, message, retryAfterMs); this.name = "OssRestError"; } }

function encodePath(value: string): string { return value.split("/").map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join("/"); }
function header(headers: Record<string, string>, name: string): string { const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase()); return found?.[1] ?? ""; }

/**
 * SnapVault Sync 专用阿里云 OSS 原生 REST 客户端（OSS V1 签名）。
 * 只依赖纯 Web HMAC-SHA1、requestUrl 传输和数组操作，不依赖 Node crypto；
 * 因此桌面与移动端共用同一实现。仅使用单对象 GET/PUT/DELETE 与 ListObjectsV2。
 */
export class OssRestClient implements ObjectStoreClient {
  private readonly origin: string;
  private readonly prefix: string;
  private readonly retry: RetryPolicy;
  private signal?: AbortSignal;
  private ifMatchUnsupported = false;
  constructor(private readonly config: OssRestConfig, private readonly transport: OssRestTransport) {
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(config.bucket)) throw new Error(syncErrorMessage("oss.bucketInvalid"));
    const region = config.region.trim().replace(/^oss-/, "");
    if (!/^[a-z0-9][a-z0-9-]{1,46}$/.test(region)) throw new Error(syncErrorMessage("oss.regionInvalid"));
    this.retry = { ...DEFAULT_RETRY_POLICY, ...(config.retry ?? {}) };
    if (!config.accessKeyId.trim() || !config.accessKeySecret) throw new Error(syncErrorMessage("oss.credentials"));
    this.prefix = (config.prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
    // 自定义 Endpoint 仅接受 HTTPS origin，防止把签名头发到任意带路径地址。
    const customEndpoint = config.endpoint?.trim();
    if (customEndpoint && !/^https:\/\//i.test(customEndpoint)) throw new Error(syncErrorMessage(/^http:\/\//i.test(customEndpoint) ? "oss.endpointInsecure" : "oss.endpointMissingProtocol"));
    const endpoint = customEndpoint || `https://${config.bucket}.oss-${region}.aliyuncs.com`;
    let parsed: URL; try { parsed = new URL(endpoint); } catch { throw new Error(syncErrorMessage(customEndpoint ? "oss.endpointMalformed" : "oss.endpointInvalid")); }
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new Error(syncErrorMessage("oss.endpointInvalid"));
    const host = parsed.host.startsWith(`${config.bucket}.`) ? parsed.host : `${config.bucket}.${parsed.host}`;
    this.origin = `https://${host}`;
  }
  private sign(method: string, key: string, headers: Record<string, string>, bucketRequest = false): string {
    const date = header(headers, "date");
    const contentType = header(headers, "content-type");
    const ossHeaders = Object.entries(headers).filter(([name]) => name.toLowerCase().startsWith("x-oss-")).map(([name, value]) => `${name.toLowerCase()}:${value.trim()}\n`).sort().join("");
    const objectPath = bucketRequest ? "" : `${this.prefix ? this.prefix + "/" : ""}${key}`;
    const resource = `/${this.config.bucket}/${objectPath}`;
    const stringToSign = `${method}\n\n${contentType}\n${date}\n${ossHeaders}${resource}`;
    return `OSS ${this.config.accessKeyId}:${toBase64(hmac(sha1, utf8(this.config.accessKeySecret), utf8(stringToSign)))}`;
  }
  /** 由同步任务设置；每次网络请求开始及响应返回后检查，取消时立即拒绝等待。 */
  setAbortSignal(signal?: AbortSignal): void { this.signal = signal; }
  private async request(method: string, key: string, body?: Uint8Array, query = "", extraHeaders: Record<string,string> = {}, bucketRequest = false): Promise<OssRestResponse> {
    return withRetry(() => this.requestOnce(method, key, body, query, extraHeaders, bucketRequest), { policy: this.retry, signal: this.signal });
  }
  private async requestOnce(method: string, key: string, body?: Uint8Array, query = "", extraHeaders: Record<string,string> = {}, bucketRequest = false): Promise<OssRestResponse> {
    this.signal?.throwIfAborted();
    const headers: Record<string, string> = { Date: new Date().toUTCString() };
    if (body) headers["Content-Type"] = "application/octet-stream";
    if (this.config.securityToken) headers["x-oss-security-token"] = this.config.securityToken;
    Object.assign(headers, extraHeaders);
    headers.Authorization = this.sign(method, key, headers, bucketRequest);
    const encodedKey = encodePath(key);
    const objectPath = bucketRequest ? "" : `${this.prefix ? encodePath(this.prefix) + "/" : ""}${encodedKey}`;
    const url = `${this.origin}/${objectPath}${query}`;
    const pending = this.transport.send({ method, url, headers, ...(body ? { body } : {}) });
    const signal = this.signal;
    const response = signal ? await Promise.race([pending, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")), { once: true }))]) : await pending;
    signal?.throwIfAborted();
    if (response.status >= 200 && response.status < 300) return response;
    const retryAfterMs = retryAfterMsFromHeaders(response.headers);
    if (response.status === 404) throw new OssRestError(404, syncErrorMessage("oss.notFound"));
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      const xml = new TextDecoder().decode(response.body);
      const read = (tag: string, fallback: string): string => (xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`))?.[1] ?? fallback).replace(/<[^>]+>/g, "").trim().slice(0, 240) || fallback;
      throw new OssRestError(response.status, syncErrorMessage("oss.requestDetail", { status: response.status, code: read("Code", "UnknownCode"), message: read("Message", "No message returned by OSS") }));
    }
    if (response.status === 401 || response.status === 403) throw new OssRestError(response.status, syncErrorMessage("oss.forbidden", { status: response.status }));
    if (response.status === 408 || response.status === 425 || response.status === 429) throw new OssRestError(response.status, syncErrorMessage("oss.serverUnavailable", { status: response.status }), retryAfterMs);
    if (response.status >= 500) throw new OssRestError(response.status, syncErrorMessage("oss.serverUnavailable", { status: response.status }), retryAfterMs);
    throw new OssRestError(response.status, syncErrorMessage("oss.requestFailed", { status: response.status }));
  }
  async get(key: string): Promise<Uint8Array | null> { try { return (await this.request("GET", key)).body; } catch (error) { if (error instanceof OssRestError && error.status === 404) return null; throw error; } }
  /** 读取正文和 ETag；对象不存在返回 null，用于主 head 条件提交。 */
  async getWithMeta(key: string): Promise<{ body: Uint8Array; etag: string; versionId?: string } | null> {
    try {
      const response = await this.request("GET", key);
      const value = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "etag")?.[1];
      if (!value) throw new Error(syncErrorMessage("oss.noEtag"));
      const versionId = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "x-oss-version-id")?.[1];
      return { body: response.body, etag: value, ...(versionId ? { versionId } : {}) };
    }
    catch (error) { if (error instanceof OssRestError && error.status === 404) return null; throw error; }
  }
  /** 条件 PUT：只有 ETag 匹配 / 目标不存在才允许写入，412 由上层转成“重新预检”。 */
  async put(key: string, data: Uint8Array, condition?: { ifMatch?: string; ifNoneMatch?: string }): Promise<ObjectStorePutResult> {
    const extra: Record<string,string> = {};
    const fallback = Boolean(condition?.ifMatch && this.ifMatchUnsupported);
    if (condition?.ifMatch && !fallback) extra["If-Match"] = condition.ifMatch;
    // OSS PutObject does not implement standard If-None-Match (HTTP 400 NotImplemented).
    // Use OSS-native x-oss-forbid-overwrite for an atomic create-if-absent head.
    if (condition?.ifNoneMatch === "*") extra["x-oss-forbid-overwrite"] = "true";
    const meta = (response: OssRestResponse): ObjectStorePutResult => {
      const etag = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "etag")?.[1];
      const versionId = Object.entries(response.headers).find(([name]) => name.toLowerCase() === "x-oss-version-id")?.[1];
      return { ...(etag ? { etag } : {}), ...(versionId ? { versionId } : {}) };
    };
    const writeUnconditionally = async (): Promise<ObjectStorePutResult> => ({ ...meta(await this.request("PUT", key, data)), conditionalFallback: true });
    try {
      if (fallback) return await writeUnconditionally();
      const response = condition?.ifMatch || condition?.ifNoneMatch ? await this.requestOnce("PUT", key, data, "", extra) : await this.request("PUT", key, data, "", extra);
      return meta(response);
    } catch (error) {
      if (condition?.ifMatch && error instanceof OssRestError && error.status === 400 && error.message.includes("NotImplemented")) {
        // Alibaba OSS PutObject does not implement standard If-Match in any
        // region. It can only create-if-absent via x-oss-forbid-overwrite.
        // Remember this capability and let the encrypted repository perform a
        // fresh head check plus read-back verification around the fallback.
        this.ifMatchUnsupported = true;
        return await writeUnconditionally();
      }
      throw error;
    }
  }
  async delete(key: string): Promise<void> { try { await this.request("DELETE", key); } catch (error) { if (!(error instanceof OssRestError && error.status === 404)) throw error; } }
  /** 列举当前前缀下全部对象键，自动翻页；用于恢复区、GC 与诊断，不用于每次普通同步扫描。 */
  async listKeys(prefix = ""): Promise<string[]> {
    const keys: string[] = [];
    let token = "";
    for (let page = 0; page < 10000; page += 1) {
      const query = `?list-type=2&max-keys=1000&prefix=${encodeURIComponent(this.prefix ? this.prefix + "/" + prefix : prefix)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
      // ListObjectsV2 是 Bucket 级请求：URL 固定为根路径，V1 签名的
      // CanonicalizedResource 为 /bucket/。库 Prefix 只进入 prefix 查询参数，
      // 不能放进 URL 路径或签名资源，否则服务端会返回 SignatureDoesNotMatch。
      const response = await this.request("GET", "", undefined, query, {}, true);
      const xml = new TextDecoder().decode(response.body);
      const base = this.prefix ? this.prefix + "/" : "";
      for (const match of xml.matchAll(/<(?:[\w-]+:)?Key>([\s\S]*?)<\/(?:[\w-]+:)?Key>/g)) {
        const decoded = this.decodeXml(match[1]!).replace(/&amp;/g, "&");
        if (decoded.startsWith(base)) keys.push(decoded.slice(base.length));
      }
      const next = xml.match(/<(?:[\w-]+:)?NextContinuationToken>([\s\S]*?)<\/(?:[\w-]+:)?NextContinuationToken>/)?.[1];
      if (!next) break;
      token = this.decodeXml(next); if (!token) break;
    }
    return keys;
  }
  /** List immediate object prefixes with ListObjectsV2 delimiter; read-only discovery avoids scanning every ciphertext. */
  async listCommonPrefixes(prefix = ""): Promise<string[]> {
    const prefixes: string[] = [];
    let token = "";
    const base = this.prefix ? this.prefix + "/" : "";
    for (let page = 0; page < 10000; page += 1) {
      const query = `?list-type=2&max-keys=1000&delimiter=%2F&prefix=${encodeURIComponent(base + prefix)}${token ? `&continuation-token=${encodeURIComponent(token)}` : ""}`;
      const response = await this.request("GET", "", undefined, query, {}, true);
      const xml = new TextDecoder().decode(response.body);
      for (const match of xml.matchAll(/<(?:[\w-]+:)?CommonPrefixes>[\s\S]*?<(?:[\w-]+:)?Prefix>([\s\S]*?)<\/(?:[\w-]+:)?Prefix>[\s\S]*?<\/(?:[\w-]+:)?CommonPrefixes>/g)) {
        const decoded = this.decodeXml(match[1]!);
        if (decoded.startsWith(base)) prefixes.push(decoded.slice(base.length));
      }
      const next = xml.match(/<(?:[\w-]+:)?NextContinuationToken>([\s\S]*?)<\/(?:[\w-]+:)?NextContinuationToken>/)?.[1];
      if (!next) break;
      token = this.decodeXml(next); if (!token) break;
    }
    return prefixes;
  }
  /** 联通检测：最小列举请求，只验证 Endpoint、签名与列举权限，不写入任何对象。 */
  async checkAccess(): Promise<void> { const query = `?list-type=2&max-keys=1&prefix=${encodeURIComponent(this.prefix ? this.prefix + "/" : "")}`; await this.request("GET", "", undefined, query, {}, true); }
  private decodeXml(value: string): string { return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"); }
}
