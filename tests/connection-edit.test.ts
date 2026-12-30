import { describe, expect, it } from "vitest";
import { sameCloudTarget } from "../src/core/connection-edit";

describe("cloud connection edit target comparison", () => {
  it("keeps credentials and endpoint edits within the same target", () => {
    expect(sameCloudTarget(
      { provider: "oss", bucket: "bucket", prefix: "notes" },
      { provider: "oss", bucket: " bucket ", prefix: "notes", endpoint: "https://example.com", region: "other" },
      "oss",
    )).toBe(true);
    expect(sameCloudTarget(
      { provider: "oss", bucket: "bucket", prefix: "notes" },
      { provider: "oss", bucket: "bucket", prefix: "/notes/", region: "cn-beijing" },
      "oss",
    )).toBe(true);
  });

  it("treats bucket, prefix and provider changes as different cloud targets", () => {
    expect(sameCloudTarget({ provider: "oss", bucket: "a", prefix: "p" }, { provider: "oss", bucket: "b", prefix: "p" }, "oss")).toBe(false);
    expect(sameCloudTarget({ provider: "oss", bucket: "a", prefix: "p" }, { provider: "oss", bucket: "a", prefix: "q" }, "oss")).toBe(false);
    expect(sameCloudTarget({ provider: "oss", bucket: "a", prefix: "p" }, { provider: "s3", bucket: "a", prefix: "p" }, "oss")).toBe(false);
  });
});
