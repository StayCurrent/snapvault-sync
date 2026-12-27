import { requestUrl } from "obsidian";
import type { CloudProvider, ObjectStoreResponse, ObjectStoreTransport } from "../core/cloud-connection";
import { userError } from "../i18n/errors";

/** 用 Obsidian requestUrl 发送 OSS / S3 请求，移动端绕过 WebView CORS；不依赖 Node 网络模块。 */
export class ObsidianOssTransport implements ObjectStoreTransport {
  constructor(private readonly provider: CloudProvider = "oss") {}
  async send(request: { method: string; url: string; headers: Record<string, string>; body?: Uint8Array }): Promise<ObjectStoreResponse> {
    const body = request.body ? request.body.slice().buffer : undefined;
    let response;
    try { response = await requestUrl({ url: request.url, method: request.method, headers: request.headers, ...(body ? { body } : {}), throw: false }); }
    catch (error) { const wrapped = userError(this.provider === "s3" ? "s3.network" : "oss.network"); (wrapped as Error & { cause?: unknown }).cause = error; throw wrapped; }
    return { status: response.status, headers: response.headers, body: new Uint8Array(response.arrayBuffer) };
  }
}
