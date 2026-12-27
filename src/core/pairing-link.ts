import type { MobileOssConnection } from "../platform/mobile-state";
export interface OssPairingLink { region: string; bucket: string; prefix: string; endpoint: string; code: string; }
/** Share only non-secret OSS destination plus the short-lived code. Access keys are never included. */
export function buildOssPairingLink(connection: MobileOssConnection, code: string): string { const params = new URLSearchParams({ v: "1", region: connection.region, bucket: connection.bucket, prefix: connection.prefix, ...(connection.endpoint ? { endpoint: connection.endpoint } : {}), code }); return `snapvault-sync://oss-pair?${params.toString()}`; }
export function parseOssPairingLink(text: string): OssPairingLink {
  // Parse the scheme manually: some Android/iOS WebViews expose an empty hostname for custom schemes.
  const cleaned = text.trim().replace(/^[<"']+|[>"']+$/g, "").replace(/\s+/g, "");
  const match = /^snapvault-sync:\/\/oss-pair\?([^#]+)$/i.exec(cleaned); if (!match) throw new Error("Unsupported SnapVault Sync pairing link");
  const params = new URLSearchParams(match[1]);
  const region = params.get("region")?.trim() ?? "", bucket = params.get("bucket")?.trim() ?? "", prefix = params.get("prefix")?.trim() ?? "", endpoint = params.get("endpoint")?.trim() ?? "", code = params.get("code")?.trim() ?? "";
  if (params.get("v") !== "1" || !region || !bucket || !/^\d{6}$/.test(code)) throw new Error("Incomplete SnapVault Sync pairing link");
  if (endpoint) { try { if (new URL(endpoint).protocol !== "https:") throw new Error(); } catch { throw new Error("Pairing link endpoint must use HTTPS"); } }
  return { region, bucket, prefix, endpoint, code };
}
