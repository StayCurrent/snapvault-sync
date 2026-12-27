import { describe, expect, it } from "vitest";
import { buildCloudPairingLink, parseCloudPairingLink } from "../src/core/pairing-link";
describe("OSS and S3 pairing share links", () => {
  const connection = { region: "cn-hangzhou", bucket: "test-bucket", prefix: "sync path", endpoint: "https://oss-cn-hangzhou.aliyuncs.com" };
  it("keeps legacy OSS links round-trippable without credentials", () => {
    const link = buildCloudPairingLink(connection, "482731");
    expect(link).toMatch(/^snapvault-sync:\/\/oss-pair\?/);
    expect(link).not.toMatch(/accessKey|secret/i);
    expect(parseCloudPairingLink(link)).toEqual({ ...connection, code: "482731" });
    expect(parseCloudPairingLink(` "${link}"\n`).bucket).toBe("test-bucket");
  });
  it("round-trips S3 provider and addressing mode without credentials", () => {
    const s3 = { provider: "s3" as const, region: "us-east-1", bucket: "notes.example", prefix: "sync path", endpoint: "https://s3.us-east-1.amazonaws.com", pathStyle: false };
    const link = buildCloudPairingLink(s3, "482731");
    expect(link).toMatch(/^snapvault-sync:\/\/s3-pair\?/);
    expect(link).not.toMatch(/accessKey|secret/i);
    expect(parseCloudPairingLink(link)).toEqual({ ...s3, code: "482731" });
    expect(parseCloudPairingLink(buildCloudPairingLink({ ...s3, pathStyle: true }, "123456")).pathStyle).toBe(true);
  });
  it("rejects unsupported links and insecure endpoints", () => {
    expect(() => parseCloudPairingLink("https://example.com")).toThrow();
    expect(() => parseCloudPairingLink(buildCloudPairingLink({ ...connection, endpoint: "http://localhost" }, "123456"))).toThrow();
  });
});
