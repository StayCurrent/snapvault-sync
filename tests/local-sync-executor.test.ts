import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EncryptedLocalRepository } from "../src/core/encrypted-local-repo";
import { executeLocalSync, previewLocalSync, type LocalSyncInput } from "../src/core/local-sync-executor";
import { EncryptedRecoveryStore } from "../src/core/recovery-store";
import type { SyncBaseline } from "../src/core/sync-plan";
import { expectedChunkCount } from "../src/core/chunked-blob";
import { MemoryMergeBaseStore } from "../src/core/merge-base";
import { MemoryBlobDownloadPartStore } from "../src/core/download-parts";

const vaultId = "0123456789abcdef0123456789abcdef";
const key = Uint8Array.from({ length: 32 }, (_, index) => (index * 17) & 255);
const baselineOf = (entries: Array<{ path: string; hash: string; size: number }>): SyncBaseline => ({ entries: Object.fromEntries(entries.map((entry) => [entry.path, { hash: entry.hash, size: entry.size }])) });

describe("本地/NAS 加密同步执行闭环", () => {
  let temp: string;
  let repoRoot: string;
  let vaultA: string;
  let vaultB: string;
  let repo: EncryptedLocalRepository;
  const base = () => ({ vaultRoot: vaultA, repo, key, deviceId: "device-laptop-a1", strategy: "bidirectional" as const, baseline: { entries: {} } });
  async function write(vault: string, file: string, content: string | Uint8Array): Promise<void> {
    const target = path.join(vault, ...file.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content);
  }
  async function read(vault: string, file: string): Promise<string> {
    return fs.readFile(path.join(vault, ...file.split("/")), "utf8");
  }
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-execute-"));
    repoRoot = path.join(temp, "nas");
    vaultA = path.join(temp, "vault-a");
    vaultB = path.join(temp, "vault-b");
    await fs.mkdir(repoRoot); await fs.mkdir(vaultA); await fs.mkdir(vaultB);
    repo = new EncryptedLocalRepository(repoRoot, vaultId); await repo.initialize();
  });
  afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

  it("首次上传加密到本地/NAS 仓库，第二台设备凭同步密钥下载还原", async () => {
    await write(vaultA, "Notes/计划.md", "来自设备 A 的笔记");
    await write(vaultA, "assets/图.png", Uint8Array.from([1, 2, 3, 250]));
    await write(vaultA, ".obsidian/app.json", "secret config");
    const progress: Array<{ phase: string; completed: number; total: number; bytes: number; totalBytes: number }> = [];
    const first = await executeLocalSync({ ...base(), onProgress: (value) => progress.push(value) });
    expect(progress.some((value) => value.phase === "uploading" && value.total === 2 && value.totalBytes > 0)).toBe(true);
    expect(progress.at(-1)).toMatchObject({ phase: "done", completed: 1, total: 1 });
    expect(progress.some((value) => value.phase === "publishing")).toBe(true);
    expect(first.manifest.entries.map((entry) => entry.path)).toEqual(["Notes/计划.md", "assets/图.png"]);
    expect(first.manifest.entries.every((entry) => entry.objectDigest)).toBe(true);
    await expect(read(repoRoot, ".snapvault/sync/v1/" + vaultId + "/main/objects/xx")).rejects.toThrow();
    const objects = await repo.listObjectDigests();
    expect(objects.length).toBe(2); // 两个文件密文对象；主 head 存在 head.json
    const second = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2" });
    expect(second.manifest.generation).toBe(1);
    expect(await read(vaultB, "Notes/计划.md")).toBe("来自设备 A 的笔记");
    expect(await fs.readFile(path.join(vaultB, "assets", "图.png"))).toEqual(Buffer.from([1, 2, 3, 250]));
    await expect(fs.stat(path.join(vaultB, ".obsidian"))).rejects.toThrow();
  });

  it("两台设备交替修改、删除按三向基线传播，删除前进入恢复区", async () => {
    await write(vaultA, "a.md", "a-old"); await write(vaultA, "b.md", "b-old"); await write(vaultA, "c.md", "c-old");
    const g1 = await executeLocalSync(base());
    // 新设备首次加入使用空基线，远端已有内容才是“下载”，不能误判为本地删除。
    const g2 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: { entries: {} } });
    expect(await read(vaultB, "a.md")).toBe("a-old");
    await write(vaultB, "a.md", "a-from-B"); await write(vaultB, "b.md", "b-from-B"); await fs.rm(path.join(vaultB, "c.md"));
    const g3 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: baselineOf(g2.manifest.entries) });
    expect(g3.manifest.generation).toBe(2);
    const sentToTrash: string[] = [];
    const g4 = await executeLocalSync({ ...base(), baseline: baselineOf(g1.manifest.entries), recycleOriginal: async (relativePath) => { sentToTrash.push(relativePath); } });
    expect(await read(vaultA, "a.md")).toBe("a-from-B");
    expect(await read(vaultA, "b.md")).toBe("b-from-B");
    expect(sentToTrash.sort()).toEqual(["a.md", "b.md", "c.md"]);
    await expect(fs.stat(path.join(vaultA, "c.md"))).rejects.toThrow();
    const recovery = new EncryptedRecoveryStore(repoRoot, repo.namespaceDir, vaultId);
    const items = await recovery.list(key);
    expect(items.some((item) => item.originalPath === "c.md" && item.reason === "deleted")).toBe(true);
    expect(items.some((item) => item.originalPath === "a.md" && item.reason === "overwritten")).toBe(true);
    expect(g4.manifest.tombstones["c.md"]).toBeTruthy();
  });

  it("双方同时改同一笔记不覆盖：保留本地正文，远端版本成为冲突副本", async () => {
    await write(vaultA, "shared.md", "base");
    const g1 = await executeLocalSync(base());
    const g2 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: { entries: {} } });
    expect(g2.manifest.generation).toBe(1);
    await write(vaultA, "shared.md", "A 本地修改");
    await write(vaultB, "shared.md", "B 远端修改");
    const g3 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: baselineOf(g2.manifest.entries) });
    // A 的共同基线仍是 g1：本地与远端相对基线都改了，必须报冲突而不能覆盖任一边。
    const g4 = await executeLocalSync({ ...base(), baseline: baselineOf(g1.manifest.entries) });
    expect(g4.conflictCopies).toHaveLength(1);
    expect(await read(vaultA, "shared.md")).toBe("A 本地修改");
    expect(await read(vaultA, g4.conflictCopies[0]!)).toBe("B 远端修改");
    expect(g4.manifest.entries.find((entry) => entry.path === g4.conflictCopies[0])?.hash).toBe(g3.manifest.entries.find((entry) => entry.path === "shared.md")?.hash);
  });

  it("远端发布失败时本地下载/覆盖整体回滚，主 head 保持旧版本", async () => {
    await write(vaultA, "a.md", "old-local"); await write(vaultA, "gone.md", "keep-me");
    const g1 = await executeLocalSync(base());
    // B 加入后修改 a、新增 b、删除 gone，先发布到远端；A 本地仍未变化。
    const g2 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: { entries: {} } });
    await write(vaultB, "a.md", "new-remote");
    await write(vaultB, "b.md", "new-file");
    await fs.rm(path.join(vaultB, "gone.md"));
    const g3 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: baselineOf(g2.manifest.entries) });
    await write(vaultA, "local-new.md", "A local upload");
    const beforeHead = await repo.readMainHead(key);
    const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async () => { throw new Error("模拟 NAS 断线/发布失败"); };
    await expect(executeLocalSync({ ...base(), baseline: baselineOf(g1.manifest.entries) })).rejects.toThrow("模拟 NAS 断线");
    repo.publishMainHead = originalPublish;
    expect(g3.manifest.generation).toBe(2);
    expect(await read(vaultA, "a.md")).toBe("old-local");
    expect(await read(vaultA, "gone.md")).toBe("keep-me");
    expect(await read(vaultA, "local-new.md")).toBe("A local upload");
    await expect(fs.stat(path.join(vaultA, "b.md"))).rejects.toThrow();
    expect(await repo.readMainHead(key)).toEqual(beforeHead);
    expect(await fs.readdir(path.join(vaultA, ".snapvault-sync-local"))).toEqual([]);
  });
  it("在途设备被移除时提交前授权复核失败，绝不发布新 head", async () => {
    await write(vaultA, "locked.md", "still-local"); let checks = 0;
    await expect(executeLocalSync({ ...base(), assertCommitAllowed: async () => { checks += 1; throw new Error("device removed mid-sync"); } })).rejects.toThrow("device removed mid-sync");
    expect(checks).toBe(1);
    expect(await repo.readMainHead(key)).toBeFalsy();
    expect(await read(vaultA, "locked.md")).toBe("still-local");
  });
  it("同一文件完成后再次预检不会重复上传", async () => {
    await write(vaultA, "same.md", "unchanged"); const first = await executeLocalSync(base());
    const baseline = baselineOf(first.manifest.entries); const next = await previewLocalSync({ ...base(), baseline });
    expect(next.plan.counts.upload).toBe(0); expect(next.plan.actions).toEqual([]);
  });
  it("配置同步默认关闭；显式开启仅同步安全 .obsidian 子集，关闭后远端配置休眠保留并可在再次开启时收敛", async () => {
    await write(vaultA, "note.md", "body");
    await write(vaultA, ".obsidian/app.json", "{\"theme\":\"moonstone\"}");
    await write(vaultA, ".obsidian/snippets/pretty.css", "body { color: teal; }");
    await write(vaultA, ".obsidian/plugins/demo/data.json", "{\"apiKey\":\"must-not-sync\"}");
    await write(vaultA, ".obsidian/plugins/demo/main.js", "must-not-sync");
    await write(vaultA, ".obsidian/workspace.json", "{\"volatile\":true}");
    const off = await executeLocalSync(base());
    expect(off.manifest.entries.map((entry) => entry.path)).toEqual(["note.md"]);
    const on = await executeLocalSync({ ...base(), includeConfig: true });
    expect(on.manifest.entries.map((entry) => entry.path)).toEqual([".obsidian/app.json", ".obsidian/snippets/pretty.css", "note.md"]);
    const guest = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", includeConfig: true });
    expect(await read(vaultB, ".obsidian/app.json")).toBe("{\"theme\":\"moonstone\"}"); expect(await read(vaultB, ".obsidian/snippets/pretty.css")).toBe("body { color: teal; }");
    await expect(fs.stat(path.join(vaultB, ".obsidian", "plugins"))).rejects.toThrow(); await expect(fs.stat(path.join(vaultB, ".obsidian", "workspace.json"))).rejects.toThrow();
    await write(vaultB, ".obsidian/snippets/pretty.css", "body { color: orange; }");
    const changed = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", includeConfig: true, baseline: baselineOf(guest.manifest.entries) });
    expect(changed.manifest.generation).toBe(3);
    // Device A turns the option off: its stale config must neither upload nor delete remote config,
    // and the dormant encrypted entries/objects remain in the new manifest for a later opt-in.
    const paused = await executeLocalSync({ ...base(), includeConfig: false, baseline: baselineOf(on.manifest.entries) });
    expect(paused.plan.actions).toEqual([]); expect(paused.manifest.entries.map((entry) => entry.path)).toEqual([".obsidian/app.json", ".obsidian/snippets/pretty.css", "note.md"]);
    expect(await read(vaultA, ".obsidian/snippets/pretty.css")).toBe("body { color: teal; }");
    const retained = { entries: paused.baselineEntries };
    expect(retained.entries[".obsidian/snippets/pretty.css"]).toMatchObject({ ...baselineOf(on.manifest.entries).entries[".obsidian/snippets/pretty.css"], dormant: true });
    const resumed = await executeLocalSync({ ...base(), includeConfig: true, baseline: retained });
    expect(await read(vaultA, ".obsidian/snippets/pretty.css")).toBe("body { color: orange; }"); expect(resumed.plan.counts.download).toBe(1);
  });
  it("类型、大小与文件名过滤真实进入同步计划；排除项不删除、远端保留，重新允许后安全恢复", async () => {
    await write(vaultA, "keep.md", "keep"); await write(vaultA, "photo.jpg", "small-image"); await write(vaultA, "asset.bin", "x".repeat(2 * 1024 * 1024 + 10)); await write(vaultA, "draft.tmp", "temp");
    const settings = { version: 1 as const, types: { note: true, image: false, pdf: true, office: true, audio: true, video: true, archive: true, other: true }, maxFileSizeMB: 1, rules: [{ action: "exclude" as const, target: "filename" as const, mode: "wildcard" as const, pattern: "*.tmp" }] };
    const first = await executeLocalSync({ ...base(), filter: settings, includeConfig: false });
    expect(first.manifest.entries.map((entry) => entry.path)).toEqual(["keep.md"]); expect(first.plan.actions.map((action) => action.path)).toEqual(["keep.md"]);
    expect(await read(vaultA, "photo.jpg")).toBe("small-image"); expect(await read(vaultA, "draft.tmp")).toBe("temp"); // filtered locally, not deleted
    const second = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: { entries: {} }, filter: settings });
    expect(second.manifest.entries.map((entry) => entry.path)).toEqual(["keep.md"]); expect(await read(vaultB, "keep.md")).toBe("keep");
    await expect(fs.stat(path.join(vaultB, "photo.jpg"))).rejects.toThrow();
    const next = { ...settings, types: { ...settings.types, image: true }, maxFileSizeMB: 5 };
    const third = await executeLocalSync({ ...base(), baseline: { entries: first.baselineEntries }, filter: next });
    expect(third.manifest.entries.map((entry) => entry.path)).toEqual(["asset.bin", "keep.md", "photo.jpg"]); expect(third.plan.counts.upload).toBe(2);
    // Exclude image again: remote copy stays in the manifest, baseline is retained dormant.
    const fourth = await executeLocalSync({ ...base(), baseline: { entries: third.baselineEntries }, filter: settings });
    expect(fourth.manifest.entries.map((entry) => entry.path)).toEqual(["asset.bin", "keep.md", "photo.jpg"]); expect(fourth.plan.actions).toEqual([]);
    expect(fourth.baselineEntries["photo.jpg"]).toMatchObject({ dormant: true });
    expect(await read(vaultA, "photo.jpg")).toBe("small-image");
  });
  it("opts into real chunked upload/download in the local executor without changing the manifest format", async () => {
    const parts = new MemoryBlobDownloadPartStore();
    const chunkRepo = new EncryptedLocalRepository(repoRoot, vaultId, "main", { largeFileChunking: true, chunkSize: 1024, chunkThreshold: 128, downloadParts: parts });
    await chunkRepo.initialize();
    const payload = Uint8Array.from({ length: 5000 }, (_, index) => index % 251);
    await write(vaultA, "large.bin", payload);
    const first = await executeLocalSync({ ...base(), repo: chunkRepo });
    expect(first.manifest.entries).toMatchObject([{ path: "large.bin", size: payload.byteLength }]);
    expect(await chunkRepo.listObjectDigests()).toEqual([]);
    const sessionDirs = await fs.readdir(path.join(chunkRepo.namespaceDir, "chunks"));
    let chunkCount = 0;
    for (const session of sessionDirs) chunkCount += (await fs.readdir(path.join(chunkRepo.namespaceDir, "chunks", session))).filter((name) => name.endsWith(".json")).length;
    expect(chunkCount).toBe(expectedChunkCount(payload.byteLength, 1024));
    const digest = first.manifest.entries[0]!.objectDigest!;
    const blobPath = path.join(chunkRepo.namespaceDir, "blobs", digest.slice(0, 2), `${digest}.json`);
    expect((await fs.stat(blobPath)).isFile()).toBe(true);
    const second = await executeLocalSync({ ...base(), repo: chunkRepo, vaultRoot: vaultB, deviceId: "device-phone-b2" });
    expect(second.plan.counts.download).toBe(1);
    expect(await fs.readFile(path.join(vaultB, "large.bin"))).toEqual(Buffer.from(payload));
    expect(parts.parts.size).toBe(0);
  });
  it("downloads multiple files with a bounded concurrent window instead of serial network reads", async () => {
    for (let index = 0; index < 12; index += 1) await write(vaultA, `many/file-${String(index).padStart(2, "0")}.md`, `payload-${index}`);
    const uploaded = await executeLocalSync(base());
    expect(uploaded.plan.counts.upload).toBe(12);
    const original = repo.getBlob.bind(repo);
    let active = 0; let peak = 0;
    repo.getBlob = async (key, objectDigest, expectedHash, transfer) => {
      active += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); return await original(key, objectDigest, expectedHash, transfer); }
      finally { active -= 1; }
    };
    const downloaded = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2" });
    expect(downloaded.plan.counts.download).toBe(12);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(await read(vaultB, "many/file-11.md")).toBe("payload-11");
  });
  it("auto-merges non-overlapping text edits when both devices have a saved base, and keeps both old versions in Recovery", async () => {
    const basesA = new MemoryMergeBaseStore(); const basesB = new MemoryMergeBaseStore();
    await write(vaultA, "shared.md", "line one\nline two\nline three\n");
    const g1 = await executeLocalSync({ ...base(), mergeBaseStore: basesA });
    const g2 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", mergeBaseStore: basesB });
    await write(vaultA, "shared.md", "LINE ONE from A\nline two\nline three\n");
    const g3 = await executeLocalSync({ ...base(), baseline: baselineOf(g1.manifest.entries), mergeBaseStore: basesA });
    await write(vaultB, "shared.md", "line one\nline two\nLINE THREE from B\n");
    const g4 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: baselineOf(g2.manifest.entries), mergeBaseStore: basesB });
    expect(g3.manifest.generation).toBe(2); expect(g4.manifest.generation).toBe(3);
    expect(g4.conflictCopies).toEqual([]);
    expect(g4.plan.counts.conflict).toBe(0);
    expect(await read(vaultB, "shared.md")).toBe("LINE ONE from A\nline two\nLINE THREE from B\n");
    const remote = await executeLocalSync({ ...base(), baseline: baselineOf(g3.manifest.entries), mergeBaseStore: basesA });
    expect(await read(vaultA, "shared.md")).toBe("LINE ONE from A\nline two\nLINE THREE from B\n");
    expect(remote.conflictCopies).toEqual([]);
    const recovery = await new EncryptedRecoveryStore(repoRoot, repo.namespaceDir, vaultId).list(key);
    expect(recovery.filter((item) => item.originalPath === "shared.md" && item.reason === "overwritten").length).toBeGreaterThanOrEqual(2);
  });
  it("backs up multiple deleted files concurrently before publishing their tombstones", async () => {
    for (let index = 0; index < 8; index += 1) await write(vaultA, `deleted/file-${index}.md`, `content-${index}`);
    const g1 = await executeLocalSync(base());
    const g2 = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2" });
    expect(g2.manifest.generation).toBe(1);
    for (let index = 0; index < 8; index += 1) await fs.rm(path.join(vaultB, "deleted", `file-${index}.md`));
    let active = 0; let peak = 0; let recoveryCalls = 0; const originalPut = repo.putRecovery.bind(repo);
    repo.putRecovery = async (masterKey, input) => {
      active += 1; recoveryCalls += 1; peak = Math.max(peak, active);
      try { await new Promise((resolve) => setTimeout(resolve, 20)); return await originalPut(masterKey, input); } finally { active -= 1; }
    };
    let recoveryAtPublish = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => {
      recoveryAtPublish = (await new EncryptedRecoveryStore(repoRoot, repo.namespaceDir, vaultId).list(key)).length;
      return originalPublish(masterKey, manifest);
    };
    const progress: Array<{ phase: string; completed: number; total: number; bytes: number; totalBytes: number }> = [];
    const result = await executeLocalSync({ ...base(), vaultRoot: vaultB, deviceId: "device-phone-b2", baseline: baselineOf(g2.manifest.entries), onProgress: (value) => progress.push(value) });
    expect(g1.manifest.entries).toHaveLength(8);
    expect(result.plan.counts["delete-remote"]).toBe(8);
    expect(recoveryCalls).toBe(8); expect(peak).toBeGreaterThan(1); expect(peak).toBeLessThanOrEqual(4);
    expect(recoveryAtPublish).toBe(8); expect(Object.keys(result.manifest.tombstones)).toHaveLength(8);
    expect(await fs.readdir(path.join(vaultB, "deleted"))).toEqual([]);
    const recovery = await new EncryptedRecoveryStore(repoRoot, repo.namespaceDir, vaultId).list(key);
    expect(recovery.filter((item) => item.reason === "deleted")).toHaveLength(8);
    expect(progress.some((value) => value.phase === "recovering" && value.total === 8 && value.totalBytes > 0)).toBe(true);
  });
  it("does not publish a head or advance the generation when preview and sync have no manifest changes", async () => {
    await write(vaultA, "stable.md", "unchanged");
    const first = await executeLocalSync(base());
    const before = await repo.readMainHead(key);
    let publishes = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => { publishes += 1; return originalPublish(masterKey, manifest); };
    let authorizationChecks = 0;
    const second = await executeLocalSync({ ...base(), baseline: baselineOf(first.manifest.entries), assertCommitAllowed: async () => { authorizationChecks += 1; } });
    expect(second.plan.actions).toEqual([]); expect(publishes).toBe(0); expect(authorizationChecks).toBe(1);
    expect(second.manifest.generation).toBe(first.manifest.generation); expect(second.manifest.digest).toBe(first.manifest.digest);
    expect(await repo.readMainHead(key)).toEqual(before); expect(await read(vaultA, "stable.md")).toBe("unchanged");
  });
  it("initializes an empty library once, then keeps the same head on repeated empty syncs", async () => {
    const first = await executeLocalSync(base());
    expect(first.manifest.generation).toBe(1); expect(first.manifest.entries).toEqual([]);
    const before = await repo.readMainHead(key); let publishes = 0; const originalPublish = repo.publishMainHead.bind(repo);
    repo.publishMainHead = async (masterKey, manifest) => { publishes += 1; return originalPublish(masterKey, manifest); };
    const second = await executeLocalSync({ ...base(), baseline: baselineOf(first.manifest.entries) });
    expect(second.plan.actions).toEqual([]); expect(publishes).toBe(0); expect(second.manifest.generation).toBe(1);
    expect(await repo.readMainHead(key)).toEqual(before);
  });
});
