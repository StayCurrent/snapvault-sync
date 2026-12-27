import { describe, expect, it } from "vitest";
import { buildOssPairingLink, parseOssPairingLink } from "../src/core/pairing-link";
describe("OSS pairing share link", () => {
  const connection = { region: "cn-hangzhou", bucket: "test-bucket", prefix: "sync path", endpoint: "https://oss-cn-hangzhou.aliyuncs.com" };
  it("round-trips connection metadata and one-time code without credentials", () => { const link = buildOssPairingLink(connection, "482731"); expect(link).not.toMatch(/accessKey|secret/i); expect(parseOssPairingLink(link)).toEqual({ ...connection, code: "482731" }); expect(parseOssPairingLink(` "${link}"\n`).bucket).toBe("test-bucket"); });
  it("rejects unsupported links and insecure endpoints", () => { expect(() => parseOssPairingLink("https://example.com")).toThrow(); expect(() => parseOssPairingLink(buildOssPairingLink({ ...connection, endpoint: "http://localhost" }, "123456"))).toThrow(); });
});
