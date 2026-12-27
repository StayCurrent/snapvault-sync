import { describe, expect, it } from "vitest";
import { migrateLegacyS3Secrets, OSS_SECRET_KEYS, S3_SECRET_KEYS } from "../src/core/cloud-connection";
import { generateSyncCode, vaultIdForCode } from "../src/core/sync-code";

function memorySecrets(initial: Record<string, string>) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getSecret(name: string): string | null { return values.get(name) ?? null; },
    setSecret(name: string, value: string): void { values.set(name, value); },
  };
}

describe("cloud source secret-slot migration", () => {
  it("moves a pre-release S3 connection out of the old OSS cloud slot without changing its vault state", () => {
    const code = generateSyncCode();
    const vaultId = vaultIdForCode(code);
    const secrets = memorySecrets({
      [OSS_SECRET_KEYS.code]: code,
      [OSS_SECRET_KEYS.credentials]: JSON.stringify({ accessKeyId: "s3-id", accessKeySecret: "s3-secret" }),
      [OSS_SECRET_KEYS.dataKey]: "old-s3-data-key",
    });
    const state = JSON.stringify({ oss: { provider: "s3", region: "us-east-1", bucket: "notes.example", prefix: "sync", endpoint: "https://s3.us-east-1.amazonaws.com", pathStyle: false } });
    expect(migrateLegacyS3Secrets(secrets, (id) => id === vaultId ? state : null, vaultIdForCode)).toBe(true);
    expect(secrets.getSecret(S3_SECRET_KEYS.code)).toBe(code);
    expect(secrets.getSecret(S3_SECRET_KEYS.credentials)).toContain("s3-id");
    expect(secrets.getSecret(S3_SECRET_KEYS.dataKey)).toBe("old-s3-data-key");
    expect(secrets.getSecret(OSS_SECRET_KEYS.code)).toBe("");
    expect(secrets.getSecret(OSS_SECRET_KEYS.credentials)).toBe("");
    expect(secrets.getSecret(OSS_SECRET_KEYS.dataKey)).toBe("");
  });
  it("keeps ordinary OSS state untouched and never overwrites an existing S3 connection", () => {
    const code = generateSyncCode();
    const vaultId = vaultIdForCode(code);
    const ossSecrets = memorySecrets({ [OSS_SECRET_KEYS.code]: code, [OSS_SECRET_KEYS.credentials]: "oss-credentials" });
    expect(migrateLegacyS3Secrets(ossSecrets, () => JSON.stringify({ oss: { region: "cn-hangzhou", bucket: "oss-bucket", prefix: "" } }), vaultIdForCode)).toBe(false);
    expect(ossSecrets.getSecret(OSS_SECRET_KEYS.code)).toBe(code);
    expect(ossSecrets.getSecret(OSS_SECRET_KEYS.credentials)).toBe("oss-credentials");
    const existingS3 = memorySecrets({ [OSS_SECRET_KEYS.code]: code, [OSS_SECRET_KEYS.credentials]: "old", [S3_SECRET_KEYS.code]: generateSyncCode(), [S3_SECRET_KEYS.credentials]: "existing" });
    expect(migrateLegacyS3Secrets(existingS3, () => JSON.stringify({ oss: { provider: "s3" } }), vaultIdForCode)).toBe(false);
    expect(existingS3.getSecret(S3_SECRET_KEYS.credentials)).toBe("existing");
  });
});
