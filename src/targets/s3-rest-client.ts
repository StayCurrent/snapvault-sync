import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { ObjectStoreError, type ObjectStoreClient, type ObjectStorePutResult, type ObjectStoreResponse, type ObjectStoreTransport } from "../core/cloud-connection";
import { toHex, utf8 } from "../core/sync-code";
import { syncErrorMessage } from "../i18n/errors";
import { DEFAULT_RETRY_POLICY, retryAfterMsFromHeaders, withRetry, type RetryPolicy } from "../core/retry";

export interface S3RestConfig {
  region: string;
  bucket: string;
  prefix?: string;
  endpoint?: string;
  accessKeyId: string;
  accessKeySecret: string;
  sessionToken?: string;
  /** S3-compatible providers commonly require path-style. Defaults to true when omitted. */
  pathStyle?: boolean;
  retry?: Partial<RetryPolicy>;
}

export class S3RestError extends ObjectStoreError {
  constructor(status: number, message: string, retryAfterMs?: number) { super(status, message, retryAfterMs); this.name = "S3RestError"; }
}

const EMPTY_PAYLOAD_HASH = toHex(sha256(new Uint8Array()));
const S3_BUCKET = /^(?=.{3,63}$)(?!.*\.\.)(?!\d{1,3}(?:\.\d{1,3}){3}$)[a-z0-9][a-z0-9.-]*[a-z0-9]$/;
const S3_REGION = /^[a-z0-9][a-z0-9-]{0,62}$/i;

/** AWS SigV4 URI encoding: encode every segment, keep '/', and use uppercase percent hex. */
function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}
function encodeKeyPath(value: string): string { return value.split("/").map(awsEncode).join("/"); }
function header(headers: Record<string, string>, name: string): string {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? "";
}
function normalizeHeaderValue(value: string): string { return value.trim().replace(/\s+/g, " "); }
function canonicalQuery(parameters: readonly (readonly [string, string])[]): string {
  return parameters.map(([name, value]) => [awsEncode(name), awsEncode(value)] as const)
    .sort((left, right) => left[0] === right[0] ? (left[1] < right[1] ? -1 : left[1] > right[1] ? 1 : 0) : (left[0] < right[0] ? -1 : 1))
    .map(([name, value]) => `${name}=${value}`).join("&");
}
function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_match, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    const numeric = entity.slice(0, 2).toLowerCase() === "#x" ? Number.parseInt(entity.slice(2), 16) : Number.parseInt(entity.slice(1), 10);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 0x10ffff ? String.fromCodePoint(numeric) : _match;
  });
}
function xmlTag(xml: string, tag: string): string {
  return decodeXml(xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`))?.[1] ?? "").trim();
}

/**
 * Pure-Web S3 client using AWS Signature Version 4.
 * Supports AWS S3 and compatible providers through a custom HTTPS endpoint, standard
 * conditional writes, ListObjectsV2 and virtual-hosted or path-style addressing.
 */
export class S3RestClient implements ObjectStoreClient {
  private readonly origin: string;
  private readonly host: string;
  private readonly basePath: string;
  private readonly prefix: string;
  private readonly pathStyle: boolean;
  private readonly retry: RetryPolicy;
  private signal?: AbortSignal;

  constructor(private readonly config: S3RestConfig, private readonly transport: ObjectStoreTransport, private readonly now: () => Date = () => new Date()) {
    const bucket = config.bucket.trim();
    if (!S3_BUCKET.test(bucket)) throw new Error(syncErrorMessage("s3.bucketInvalid"));
    const region = config.region.trim().toLowerCase();
    if (!S3_REGION.test(region)) throw new Error(syncErrorMessage("s3.regionInvalid"));
    this.retry = { ...DEFAULT_RETRY_POLICY, ...(config.retry ?? {}) };
    if (!config.accessKeyId.trim() || !config.accessKeySecret) throw new Error(syncErrorMessage("s3.credentials"));
    this.prefix = (config.prefix ?? "").trim().replace(/^\/+|\/+$/g, "");
    this.pathStyle = config.pathStyle !== false;
    const customEndpoint = config.endpoint?.trim();
    if (customEndpoint && !/^https:\/\//i.test(customEndpoint)) throw new Error(syncErrorMessage(/^http:\/\//i.test(customEndpoint) ? "s3.endpointInsecure" : "s3.endpointMissingProtocol"));
    let parsed: URL;
    try { parsed = new URL(customEndpoint || `https://s3.${region}.amazonaws.com`); }
    catch { throw new Error(syncErrorMessage(customEndpoint ? "s3.endpointMalformed" : "s3.endpointInvalid")); }
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) throw new Error(syncErrorMessage("s3.endpointInvalid"));
    let host = parsed.host;
    if (this.pathStyle) {
      this.basePath = `/${awsEncode(bucket)}`;
    } else {
      this.basePath = "";
      if (!host.startsWith(`${bucket}.`)) host = `${bucket}.${host}`;
    }
    this.host = host;
    this.origin = `https://${host}`;
  }

  /** Set by a sync task; checked before send, after response and while awaiting the transport. */
  setAbortSignal(signal?: AbortSignal): void { this.signal = signal; }

  private pathFor(key: string): string {
    if (!key) return this.pathStyle ? this.basePath : "/";
    const fullKey = this.prefix ? `${this.prefix}/${key}` : key;
    if (this.pathStyle) return `${this.basePath}/${encodeKeyPath(fullKey)}`;
    return `/${encodeKeyPath(fullKey)}`;
  }

  private sign(method: string, path: string, query: string, headers: Record<string, string>, payloadHash: string, timestamp: Date): string {
    const amzDate = timestamp.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
    const date = amzDate.slice(0, 8);
    const entries = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), normalizeHeaderValue(value)] as const)
      .sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0);
    const canonicalHeaders = entries.map(([name, value]) => `${name}:${value}\n`).join("");
    const signedHeaders = entries.map(([name]) => name).join(";");
    const canonicalRequest = `${method}\n${path}\n${query}\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const scope = `${date}/${this.config.region.trim().toLowerCase()}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${toHex(sha256(utf8(canonicalRequest)))}`;
    const dateKey = hmac(sha256, utf8(`AWS4${this.config.accessKeySecret}`), utf8(date));
    const regionKey = hmac(sha256, dateKey, utf8(this.config.region.trim().toLowerCase()));
    const serviceKey = hmac(sha256, regionKey, utf8("s3"));
    const signingKey = hmac(sha256, serviceKey, utf8("aws4_request"));
    const signature = toHex(hmac(sha256, signingKey, utf8(stringToSign)));
    return `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId.trim()}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  }

  private async request(method: string, key: string, body?: Uint8Array, parameters: readonly (readonly [string, string])[] = [], extraHeaders: Record<string, string> = {}): Promise<ObjectStoreResponse> {
    return withRetry(() => this.requestOnce(method, key, body, parameters, extraHeaders), { policy: this.retry, signal: this.signal });
  }
  private async requestOnce(method: string, key: string, body?: Uint8Array, parameters: readonly (readonly [string, string])[] = [], extraHeaders: Record<string, string> = {}): Promise<ObjectStoreResponse> {
    this.signal?.throwIfAborted();
    const requestDate = this.now();
    if (!Number.isFinite(requestDate.getTime())) throw new Error(syncErrorMessage("s3.requestFailed", { status: 0 }));
    const amzDate = requestDate.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
    const payloadHash = body ? toHex(sha256(body)) : EMPTY_PAYLOAD_HASH;
    const path = this.pathFor(key);
    const query = canonicalQuery(parameters);
    const headersForSigning: Record<string, string> = {
      host: this.host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(body ? { "content-type": "application/octet-stream" } : {}),
      ...(this.config.sessionToken ? { "x-amz-security-token": this.config.sessionToken } : {}),
      ...extraHeaders,
    };
    const authorization = this.sign(method, path, query, headersForSigning, payloadHash, requestDate);
    const outgoingHeaders: Record<string, string> = { ...headersForSigning, Authorization: authorization };
    delete outgoingHeaders.host;
    const url = `${this.origin}${path}${query ? `?${query}` : ""}`;
    const pending = this.transport.send({ method, url, headers: outgoingHeaders, ...(body ? { body } : {}) });
    const signal = this.signal;
    const response = signal
      ? await Promise.race([pending, new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")), { once: true }))])
      : await pending;
    signal?.throwIfAborted();
    if (response.status >= 200 && response.status < 300) return response;
    const retryAfterMs = retryAfterMsFromHeaders(response.headers);
    if (response.status === 404) throw new S3RestError(404, syncErrorMessage("s3.notFound"));
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      const xml = new TextDecoder().decode(response.body);
      const code = xmlTag(xml, "Code") || "UnknownCode";
      const message = xmlTag(xml, "Message") || "No message returned by S3";
      throw new S3RestError(response.status, syncErrorMessage("s3.requestDetail", { status: response.status, code, message: message.slice(0, 240) }));
    }
    if (response.status === 301 || response.status === 307 || response.status === 308) throw new S3RestError(response.status, syncErrorMessage("s3.redirect", { status: response.status }));
    if (response.status === 408 || response.status === 425 || response.status === 429) throw new S3RestError(response.status, syncErrorMessage("s3.serverUnavailable", { status: response.status }), retryAfterMs);
    if (response.status >= 500) throw new S3RestError(response.status, syncErrorMessage("s3.serverUnavailable", { status: response.status }), retryAfterMs);
    throw new S3RestError(response.status, syncErrorMessage("s3.requestFailed", { status: response.status }));
  }

  async get(key: string): Promise<Uint8Array | null> {
    try { return (await this.request("GET", key)).body; }
    catch (error) { if (error instanceof ObjectStoreError && error.status === 404) return null; throw error; }
  }

  async getWithMeta(key: string): Promise<{ body: Uint8Array; etag: string; versionId?: string } | null> {
    try {
      const response = await this.request("GET", key);
      const etag = header(response.headers, "etag");
      if (!etag) throw new Error(syncErrorMessage("s3.noEtag"));
      const versionId = header(response.headers, "x-amz-version-id");
      return { body: response.body, etag, ...(versionId ? { versionId } : {}) };
    } catch (error) { if (error instanceof ObjectStoreError && error.status === 404) return null; throw error; }
  }

  async put(key: string, data: Uint8Array, condition?: { ifMatch?: string; ifNoneMatch?: string }): Promise<ObjectStorePutResult> {
    const extra: Record<string, string> = {};
    if (condition?.ifMatch) extra["if-match"] = condition.ifMatch;
    if (condition?.ifNoneMatch) extra["if-none-match"] = condition.ifNoneMatch;
    const response = condition?.ifMatch || condition?.ifNoneMatch ? await this.requestOnce("PUT", key, data, [], extra) : await this.request("PUT", key, data, [], extra);
    const etag = header(response.headers, "etag");
    const versionId = header(response.headers, "x-amz-version-id");
    return { ...(etag ? { etag } : {}), ...(versionId ? { versionId } : {}) };
  }

  async delete(key: string): Promise<void> {
    try { await this.request("DELETE", key); }
    catch (error) { if (!(error instanceof ObjectStoreError && error.status === 404)) throw error; }
  }

  async listKeys(prefix = ""): Promise<string[]> {
    const keys: string[] = [];
    const base = this.prefix ? `${this.prefix}/` : "";
    let token = "";
    for (let page = 0; page < 10000; page += 1) {
      const parameters: Array<[string, string]> = [["list-type", "2"], ["max-keys", "1000"], ["prefix", `${base}${prefix}`]];
      if (token) parameters.push(["continuation-token", token]);
      const response = await this.request("GET", "", undefined, parameters);
      const xml = new TextDecoder().decode(response.body);
      for (const match of xml.matchAll(/<(?:[\w-]+:)?Key>([\s\S]*?)<\/(?:[\w-]+:)?Key>/g)) {
        const decoded = decodeXml(match[1]!);
        if (decoded.startsWith(base)) keys.push(decoded.slice(base.length));
      }
      const next = xmlTag(xml, "NextContinuationToken");
      if (!next) break;
      token = next;
    }
    return keys;
  }

  /** List immediate object prefixes with ListObjectsV2 delimiter for read-only library discovery. */
  async listCommonPrefixes(prefix = ""): Promise<string[]> {
    const prefixes: string[] = [];
    const base = this.prefix ? `${this.prefix}/` : "";
    let token = "";
    for (let page = 0; page < 10000; page += 1) {
      const parameters: Array<[string, string]> = [["list-type", "2"], ["max-keys", "1000"], ["delimiter", "/"], ["prefix", `${base}${prefix}`]];
      if (token) parameters.push(["continuation-token", token]);
      const response = await this.request("GET", "", undefined, parameters);
      const xml = new TextDecoder().decode(response.body);
      for (const match of xml.matchAll(/<(?:[\w-]+:)?CommonPrefixes>[\s\S]*?<(?:[\w-]+:)?Prefix>([\s\S]*?)<\/(?:[\w-]+:)?Prefix>[\s\S]*?<\/(?:[\w-]+:)?CommonPrefixes>/g)) {
        const decoded = decodeXml(match[1]!);
        if (decoded.startsWith(base)) prefixes.push(decoded.slice(base.length));
      }
      const next = xmlTag(xml, "NextContinuationToken");
      if (!next) break;
      token = next;
    }
    return prefixes;
  }

  async checkAccess(): Promise<void> {
    const prefix = this.prefix ? `${this.prefix}/` : "";
    await this.request("GET", "", undefined, [["list-type", "2"], ["max-keys", "1"], ["prefix", prefix]]);
  }
}
