export type CloudProvider = "oss" | "s3";

export interface CloudConnection {
  /** Missing provider means legacy Alibaba Cloud OSS. */
  provider?: CloudProvider;
  region: string;
  bucket: string;
  prefix: string;
  endpoint?: string;
  /** S3 only. Path-style is the compatibility default for S3-compatible providers. */
  pathStyle?: boolean;
}

export interface CloudCredential {
  accessKeyId: string;
  accessKeySecret: string;
  securityToken?: string;
}

/** Form input where blank secret/token fields mean "keep the currently stored value". */
export interface CloudCredentialInput {
  accessKeyId: string;
  accessKeySecret?: string;
  securityToken?: string;
  clearSessionToken?: boolean;
}

export interface ObjectStoreResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
}

export interface ObjectStoreTransport {
  send(request: { method: string; url: string; headers: Record<string, string>; body?: Uint8Array }): Promise<ObjectStoreResponse>;
}

export interface ObjectStorePutResult {
  etag?: string;
  versionId?: string;
  /** OSS accepted the write without its unsupported If-Match header; callers must verify the stored value. */
  conditionalFallback?: boolean;
}

/** Shared contract implemented by both the Alibaba OSS V1 and S3 SigV4 clients. */
export interface ObjectStoreClient {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, data: Uint8Array, condition?: { ifMatch?: string; ifNoneMatch?: string }): Promise<ObjectStorePutResult>;
  delete(key: string): Promise<void>;
  listKeys(prefix?: string): Promise<string[]>;
  /** Optional read-only listing of immediate child prefixes; falls back to listKeys when absent. */
  listCommonPrefixes?(prefix?: string): Promise<string[]>;
  getWithMeta(key: string): Promise<{ body: Uint8Array; etag: string; versionId?: string } | null>;
  checkAccess(): Promise<void>;
  setAbortSignal(signal?: AbortSignal): void;
}

export class ObjectStoreError extends Error {
  constructor(readonly status: number, message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = "ObjectStoreError";
  }
}

export interface CloudSecretKeys { code: string; credentials: string; dataKey: string; pairedVault: string; }
export const OSS_SECRET_KEYS: CloudSecretKeys = { code: "snapvault-sync-oss-code", credentials: "snapvault-sync-oss-credentials", dataKey: "snapvault-sync-data-key", pairedVault: "snapvault-sync-paired-vault" };
export const S3_SECRET_KEYS: CloudSecretKeys = { code: "snapvault-sync-s3-code", credentials: "snapvault-sync-s3-credentials", dataKey: "snapvault-sync-s3-data-key", pairedVault: "snapvault-sync-s3-paired-vault" };

export interface SecretAccess {
  getSecret(name: string): string | null;
  setSecret(name: string, value: string): void;
}

/**
 * One-time migration from the pre-release shared cloud slot (1.0.18) to the
 * dedicated S3 secret slots. It never touches a state whose provider is OSS,
 * and never overwrites an existing S3 connection.
 */
export function migrateLegacyS3Secrets(secrets: SecretAccess, readState: (vaultId: string) => string | null, vaultIdForCode: (code: string) => string): boolean {
  if (secrets.getSecret(S3_SECRET_KEYS.code) || secrets.getSecret(S3_SECRET_KEYS.pairedVault)) return false;
  const code = secrets.getSecret(OSS_SECRET_KEYS.code) || "";
  const pairedVault = secrets.getSecret(OSS_SECRET_KEYS.pairedVault) || "";
  const vaultId = code ? vaultIdForCode(code) : /^[0-9a-f]{32}$/.test(pairedVault) ? pairedVault : "";
  if (!vaultId) return false;
  try {
    const state = JSON.parse(readState(vaultId) || "null") as { oss?: { provider?: string } } | null;
    if (state?.oss?.provider !== "s3") return false;
  } catch { return false; }
  const credentials = secrets.getSecret(OSS_SECRET_KEYS.credentials);
  const dataKey = secrets.getSecret(OSS_SECRET_KEYS.dataKey);
  secrets.setSecret(S3_SECRET_KEYS.code, code);
  secrets.setSecret(S3_SECRET_KEYS.pairedVault, pairedVault);
  if (credentials) secrets.setSecret(S3_SECRET_KEYS.credentials, credentials);
  if (dataKey) secrets.setSecret(S3_SECRET_KEYS.dataKey, dataKey);
  secrets.setSecret(OSS_SECRET_KEYS.code, "");
  secrets.setSecret(OSS_SECRET_KEYS.pairedVault, "");
  secrets.setSecret(OSS_SECRET_KEYS.credentials, "");
  secrets.setSecret(OSS_SECRET_KEYS.dataKey, "");
  return true;
}

export function cloudProvider(connection?: Pick<CloudConnection, "provider"> | null): CloudProvider {
  return connection?.provider === "s3" ? "s3" : "oss";
}

/** Read only the whitelisted non-secret fields; preserve legacy objects without provider/pathStyle. */
export function readCloudConnection(value: unknown): CloudConnection | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.region !== "string" || typeof raw.bucket !== "string" || typeof raw.prefix !== "string") return undefined;
  const connection: CloudConnection = { region: raw.region, bucket: raw.bucket, prefix: raw.prefix };
  if (typeof raw.endpoint === "string") connection.endpoint = raw.endpoint;
  if (raw.provider === "oss" || raw.provider === "s3") connection.provider = raw.provider;
  if (typeof raw.pathStyle === "boolean") connection.pathStyle = raw.pathStyle;
  return connection;
}
