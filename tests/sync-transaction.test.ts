import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalSyncTransaction } from "../src/core/sync-transaction";

const utf8 = (value: string) => new TextEncoder().encode(value);

describe("本地同步事务与崩溃恢复", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "snapvault-sync-tx-"));
    await fs.mkdir(path.join(root, "Notes"), { recursive: true });
    await fs.writeFile(path.join(root, "Notes", "keep.md"), "old");
    await fs.writeFile(path.join(root, "Notes", "gone.md"), "to be removed");
  });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it("先暂存再原子提交写入、新建和删除，成功后清理事务目录", async () => {
    const tx = new LocalSyncTransaction(root);
    tx.stageWrite("Notes/keep.md", utf8("new content"));
    tx.stageWrite("Notes/new.md", utf8("created"));
    tx.stageDelete("Notes/gone.md");
    // 暂存阶段绝不提前改变原文件。
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("old");
    await tx.commit();
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("new content");
    expect(await fs.readFile(path.join(root, "Notes", "new.md"), "utf8")).toBe("created");
    await expect(fs.stat(path.join(root, "Notes", "gone.md"))).rejects.toThrow();
    expect(await fs.readdir(path.join(root, ".snapvault-sync-local"))).toEqual([]);
  });

  it("模拟应用中途崩溃，下次启动按持久化 journal 整体恢复旧内容", async () => {
    const txDir = path.join(root, ".snapvault-sync-local", "txn-crash-demo");
    await fs.mkdir(path.join(txDir, "backup"), { recursive: true });
    await fs.writeFile(path.join(txDir, "backup", "0.bak"), "old");
    await fs.writeFile(path.join(txDir, "backup", "2.bak"), "to be removed");
    const journal = { format: "snapvault-sync-local-journal-v1", id: "txn-crash-demo", status: "applying", ops: [
      { path: "Notes/keep.md", kind: "write", originalExisted: true, backupFile: "0.bak" },
      { path: "Notes/new.md", kind: "write", originalExisted: false, backupFile: null },
      { path: "Notes/gone.md", kind: "delete", originalExisted: true, backupFile: "2.bak" },
    ] };
    await fs.writeFile(path.join(txDir, "journal.json"), JSON.stringify(journal));
    // 模拟崩溃前只应用了一部分：keep 已改，new 已建，gone 已被删。
    await fs.writeFile(path.join(root, "Notes", "keep.md"), "partially updated");
    await fs.writeFile(path.join(root, "Notes", "new.md"), "half state");
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(1);
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("old");
    expect(await fs.readFile(path.join(root, "Notes", "gone.md"), "utf8")).toBe("to be removed");
    await expect(fs.stat(path.join(root, "Notes", "new.md"))).rejects.toThrow();
    await expect(fs.stat(txDir)).rejects.toThrow();
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(0);
  });

  it("已写入 applied 提交点的同步不会在崩溃恢复时被误回滚", async () => {
    const txDir = path.join(root, ".snapvault-sync-local", "txn-applied-demo");
    await fs.mkdir(txDir, { recursive: true });
    await fs.writeFile(path.join(txDir, "journal.json"), JSON.stringify({ format: "snapvault-sync-local-journal-v1", id: "txn-applied-demo", status: "applied", ops: [{ path: "Notes/keep.md", kind: "write", originalExisted: true, backupFile: "0.bak" }] }));
    await fs.writeFile(path.join(root, "Notes", "keep.md"), "committed new version");
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(1);
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("committed new version");
    await expect(fs.stat(txDir)).rejects.toThrow();
  });

  it("拒绝危险路径，且空事务不产生任何文件", async () => {
    const tx = new LocalSyncTransaction(root);
    expect(() => tx.stageWrite("../escape.md", utf8("x"))).toThrow();
    expect(() => tx.stageWrite(".obsidian/app.json", utf8("x"))).toThrow();
    expect(() => tx.stageDelete("/absolute.md")).toThrow();
    await tx.commit();
    await expect(fs.stat(path.join(root, ".snapvault-sync-local"))).rejects.toThrow();
  });

  it("取消信号在应用前触发时不修改任何 Vault 文件或留下事务目录", async () => {
    const controller = new AbortController();
    const tx = new LocalSyncTransaction(root, controller.signal);
    tx.stageWrite("Notes/keep.md", utf8("must not apply"));
    tx.stageDelete("Notes/gone.md");
    controller.abort();
    await expect(tx.commit()).rejects.toThrow();
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("old");
    expect(await fs.readFile(path.join(root, "Notes", "gone.md"), "utf8")).toBe("to be removed");
    await expect(fs.readdir(path.join(root, ".snapvault-sync-local"))).rejects.toThrow();
  });

  it("keeps applied local changes when the remote commit outcome is unknown", async () => {
    const tx = new LocalSyncTransaction(root);
    tx.stageWrite("Notes/keep.md", utf8("committed new content"));
    await expect(tx.commit(async () => { throw new Error("connection reset"); }, {
      markCommitIntent: true,
      onEnterCommitIntent: () => {},
      verifyCommit: async () => "unknown",
    })).rejects.toThrow();
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("committed new content");
    const dirs = await fs.readdir(path.join(root, ".snapvault-sync-local"));
    expect(dirs).toHaveLength(1);
    const journal = JSON.parse(await fs.readFile(path.join(root, ".snapvault-sync-local", dirs[0]!, "journal.json"), "utf8")) as { status: string };
    expect(journal.status).toBe("committing");
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(1);
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("committed new content");
    expect(await fs.readdir(path.join(root, ".snapvault-sync-local"))).toEqual([]);
  });

  it("confirms a committed remote result and rolls back only when the old head is verified", async () => {
    const committed = new LocalSyncTransaction(root);
    committed.stageWrite("Notes/keep.md", utf8("confirmed committed"));
    await committed.commit(async () => { throw new Error("response lost"); }, { markCommitIntent: true, onEnterCommitIntent: () => {}, verifyCommit: async () => "committed" });
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("confirmed committed");

    const rolledBack = new LocalSyncTransaction(root);
    rolledBack.stageWrite("Notes/keep.md", utf8("not committed"));
    await expect(rolledBack.commit(async () => { throw new Error("request rejected"); }, { markCommitIntent: true, onEnterCommitIntent: () => {}, verifyCommit: async () => "not-committed" })).rejects.toThrow();
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("confirmed committed");
    expect(await fs.readdir(path.join(root, ".snapvault-sync-local"))).toEqual([]);
  });

  it("leaves a mobile/cloud format journal in the shared hidden directory for its owner", async () => {
    const mobileDir = path.join(root, ".snapvault-sync-local", "txn-mobile-owner");
    await fs.mkdir(mobileDir, { recursive: true });
    await fs.writeFile(path.join(mobileDir, "journal.json"), JSON.stringify({ format: "snapvault-sync-mobile-journal-v1", id: "txn-mobile-owner", status: "applying", ops: [] }));
    const tx = new LocalSyncTransaction(root);
    tx.stageWrite("Notes/keep.md", utf8("local committed"));
    await tx.commit();
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(0);
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("local committed");
    expect((await fs.stat(path.join(mobileDir, "journal.json"))).isFile()).toBe(true);
  });
  it("adopts a downloaded file staged on disk and leaves no preload artifacts after commit", async () => {
    const tx = new LocalSyncTransaction(root);
    await tx.stageWriteFile("Notes/downloaded.md", utf8("downloaded via disk staging"));
    await tx.stageDelete("Notes/gone.md");
    expect(await fs.readFile(path.join(root, "Notes", "keep.md"), "utf8")).toBe("old");
    expect(await fs.readFile(path.join(root, "Notes", "gone.md"), "utf8")).toBe("to be removed");
    await tx.commit();
    expect(await fs.readFile(path.join(root, "Notes", "downloaded.md"), "utf8")).toBe("downloaded via disk staging");
    await expect(fs.stat(path.join(root, "Notes", "gone.md"))).rejects.toThrow();
    expect(await fs.readdir(path.join(root, ".snapvault-sync-local"))).toEqual([]);
  });
  it("does not delete merge-base or download-part caches during crash recovery, but removes an orphan transaction preload", async () => {
    const base = path.join(root, ".snapvault-sync-local");
    await fs.mkdir(path.join(base, "merge-base"), { recursive: true });
    await fs.mkdir(path.join(base, "download-parts"), { recursive: true });
    await fs.mkdir(path.join(base, "txn-orphan-preload", "preload"), { recursive: true });
    await fs.writeFile(path.join(base, "merge-base", "keep.base"), "base");
    await fs.writeFile(path.join(base, "download-parts", "part.part"), "part");
    await fs.writeFile(path.join(base, "txn-orphan-preload", "preload", "lost.part"), "lost");
    expect(await LocalSyncTransaction.recoverPending(root)).toBe(0);
    expect(await fs.readFile(path.join(base, "merge-base", "keep.base"), "utf8")).toBe("base");
    expect(await fs.readFile(path.join(base, "download-parts", "part.part"), "utf8")).toBe("part");
    await expect(fs.stat(path.join(base, "txn-orphan-preload"))).rejects.toThrow();
  });
});
