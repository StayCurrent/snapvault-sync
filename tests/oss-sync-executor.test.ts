import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { executeLocalSync } from "../src/core/local-sync-executor";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { memoryOss } from "./oss-encrypted-repo.test";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) & 255);

describe("执行器 + 阿里云 OSS 加密仓库端到端", () => {
  let temp: string;
  beforeEach(async () => { temp = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-oss-exec-")); });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });
  it("设备 A 加密上传到 OSS，设备 B 下载还原；覆盖删除写入共享加密恢复区且云端无明文", async () => {
    const fake = memoryOss();
    const repo = new OssEncryptedRepository(new OssRestClient({ region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" }, fake.transport), vaultId);
    const a = path.join(temp, "a"); const b = path.join(temp, "b"); await fs.mkdir(a); await fs.mkdir(b);
    await fs.mkdir(path.join(a, "笔记"), { recursive: true }); await fs.writeFile(path.join(a, "笔记", "秘密.md"), "只应该以密文上云");
    const g1 = await executeLocalSync({ vaultRoot: a, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: {} } });
    expect(g1.manifest.entries.map((e) => e.path)).toEqual(["笔记/秘密.md"]);
    const g2 = await executeLocalSync({ vaultRoot: b, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: {} } });
    expect(await fs.readFile(path.join(b, "笔记", "秘密.md"), "utf8")).toBe("只应该以密文上云");
    await fs.writeFile(path.join(b, "笔记", "秘密.md"), "B 修改后回传");
    const g3 = await executeLocalSync({ vaultRoot: b, repo, key, deviceId: "device-phone-b2", strategy: "bidirectional", baseline: { entries: Object.fromEntries(g2.manifest.entries.map((e) => [e.path, { hash: e.hash, size: e.size }])) } });
    const g4 = await executeLocalSync({ vaultRoot: a, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional", baseline: { entries: Object.fromEntries(g1.manifest.entries.map((e) => [e.path, { hash: e.hash, size: e.size }])) } });
    expect(g3.manifest.generation).toBe(2); expect(g4.manifest.generation).toBe(2);
    expect(await fs.readFile(path.join(a, "笔记", "秘密.md"), "utf8")).toBe("B 修改后回传");
    expect((await repo.listRecovery(key)).some((item) => item.originalPath === "笔记/秘密.md" && item.reason === "overwritten")).toBe(true);
    for (const bytes of fake.objects.values()) {
      const raw = new TextDecoder().decode(bytes);
      expect(raw).not.toContain("只应该以密文上云"); expect(raw).not.toContain("B 修改后回传"); expect(raw).not.toContain("秘密.md");
    }
  });
});
