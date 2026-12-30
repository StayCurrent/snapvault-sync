import { describe, expect, it } from "vitest";
import { applyPairingLinkToDraft, cloudSetupDraftFromConnection, connectionFromDraft, emptyCloudSetupDraft, isPairingLinkInput } from "../src/core/cloud-setup-draft";
import { parseCloudPairingLink } from "../src/core/pairing-link";

describe("cloud setup draft", () => {
  it("applies a share link to non-secret connection fields while keeping access key input", () => {
    const draft = { ...emptyCloudSetupDraft("oss"), accessKeyId: "AK-existing" };
    const link = parseCloudPairingLink("snapvault-sync://oss-pair?v=1&region=cn-hangzhou&bucket=my-bucket&prefix=notes&endpoint=https%3A%2F%2Foss-cn-hangzhou.aliyuncs.com&code=123456");
    const next = applyPairingLinkToDraft(draft, link);
    expect(next).toMatchObject({ region: "cn-hangzhou", bucket: "my-bucket", prefix: "notes", endpoint: "https://oss-cn-hangzhou.aliyuncs.com", accessKeyId: "AK-existing", oneTime: "123456" });
    expect(connectionFromDraft(next)).toEqual({ provider: "oss", region: "cn-hangzhou", bucket: "my-bucket", prefix: "notes", endpoint: "https://oss-cn-hangzhou.aliyuncs.com" });
  });

  it("restores non-secret fields from an existing connection and recognizes pasted links", () => {
    const draft = cloudSetupDraftFromConnection("s3", { provider: "s3", region: "us-east-1", bucket: "bucket", prefix: "p", pathStyle: false }, "AK");
    expect(draft).toMatchObject({ pathStyle: false, accessKeyId: "AK" });
    expect(isPairingLinkInput("  snapvault-sync://s3-pair?v=1&region=us-east-1&bucket=b&prefix=&code=123456")).toBe(true);
    expect(isPairingLinkInput("123456")).toBe(false);
  });
});
