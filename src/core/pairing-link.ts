import { cloudProvider, type CloudConnection } from "./cloud-connection";
export interface CloudPairingLink extends CloudConnection { code: string; }
/** Share only the non-secret cloud destination plus the short-lived code. Access keys are never included. */
export function buildCloudPairingLink(connection: CloudConnection, code: string): string {
  const provider = cloudProvider(connection);
  const params = new URLSearchParams({ v: "1", region: connection.region, bucket: connection.bucket, prefix: connection.prefix, ...(connection.endpoint ? { endpoint: connection.endpoint } : {}), code });
  if (connection.provider !== undefined) params.set("provider", connection.provider);
  if (provider === "s3") params.set("pathStyle", connection.pathStyle === false ? "0" : "1");
  return `snapvault-sync://${provider === "s3" ? "s3" : "oss"}-pair?${params.toString()}`;
}
export function parseCloudPairingLink(text: string): CloudPairingLink {
  // Parse the scheme manually: some Android/iOS WebViews expose an empty hostname for custom schemes.
  const cleaned = text.trim().replace(/^[<"']+|[>"']+$/g, "").replace(/\s+/g, "");
  const match = /^snapvault-sync:\/\/(oss|s3)-pair\?([^#]+)$/i.exec(cleaned); if (!match) throw new Error("Unsupported SnapVault Sync pairing link");
  const params = new URLSearchParams(match[2]);
  const region = params.get("region")?.trim() ?? "", bucket = params.get("bucket")?.trim() ?? "", prefix = params.get("prefix")?.trim() ?? "", endpoint = params.get("endpoint")?.trim() ?? "", code = params.get("code")?.trim() ?? "";
  if (params.get("v") !== "1" || !region || !bucket || !/^\d{6}$/.test(code)) throw new Error("Incomplete SnapVault Sync pairing link");
  if (endpoint) { try { if (new URL(endpoint).protocol !== "https:") throw new Error(); } catch { throw new Error("Pairing link endpoint must use HTTPS"); } }
  const explicitProvider = params.get("provider");
  const provider = match[1].toLowerCase() === "s3" || explicitProvider === "s3" ? "s3" : explicitProvider === "oss" ? "oss" : undefined;
  const pathStyle = provider === "s3" ? params.get("pathStyle") !== "0" : undefined;
  return { region, bucket, prefix, ...(endpoint ? { endpoint } : {}), ...(provider ? { provider } : {}), ...(pathStyle !== undefined ? { pathStyle } : {}), code };
}
