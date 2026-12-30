import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "@noble/hashes/utils.js";
import { isSyncCandidatePath, writeFileAtomic } from "./vault-fs";
import { userError } from "../i18n/errors";

type JournalStatus = "preparing" | "applying" | "committing" | "applied";
interface JournalOp {
  path: string;
  kind: "write" | "delete";
  originalExisted: boolean;
  backupFile: string | null;
}
interface Journal {
  format: "snapvault-sync-local-journal-v1";
  id: string;
  status: JournalStatus;
  ops: JournalOp[];
}

/**
 * 桌面端多文件同步的本地事务内核（阶段 1：仅本地文件）。
 *
 * 安全边界：
 * - 所有变化先准备到 Vault 内的隐藏暂存区；扫描器会忽略点目录。
 * - 真正修改 Vault 前，先完整备份将被覆盖/删除的旧文件，并落盘 journal。
 * - 任一应用步骤失败会按 journal 恢复旧内容、移除本次新建文件。
 * - "applied" 是提交点：写入它之后同步视为成功，只做清理；
 *   在此之前崩溃，下次启动恢复流程会回滚，不会留下半同步状态。
 * 这不是跨云对象存储与本地磁盘的分布式原子事务；远端提交顺序由同步执行器另外保证。
 */
export class LocalSyncTransaction {
  private readonly transactionDir: string;
  private readonly operations = new Map<string, { kind: "write" | "delete"; data?: Uint8Array; sourceFile?: string }>();

  constructor(private readonly vaultRoot: string, private readonly signal?: AbortSignal, private readonly recycleOriginal?: (relativePath: string) => Promise<void>, private readonly includeConfig = false) {
    if (!path.isAbsolute(vaultRoot)) throw userError("path.vaultRootAbsolute");
    this.transactionDir = path.join(vaultRoot, ".snapvault-sync-local", `txn-${Date.now()}-${randomBytes(8).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "")}`);
  }

  /** 暂存写入；此时绝不触碰知识库原文件。 */
  stageWrite(relativePath: string, data: Uint8Array): void {
    this.assertWritablePath(relativePath);
    this.operations.set(relativePath, { kind: "write", data });
  }

  /** Persist a downloaded file immediately so the transaction does not retain all plaintext in memory. */
  async stageWriteFile(relativePath: string, data: Uint8Array): Promise<void> {
    this.assertWritablePath(relativePath);
    const preload = path.join(this.transactionDir, "preload");
    await fs.mkdir(preload, { recursive: true });
    const sourceFile = path.join(preload, `${randomBytes(8).reduce((text, byte) => text + byte.toString(16).padStart(2, "0"), "")}.part`);
    await fs.writeFile(sourceFile, data, { flag: "wx", mode: 0o600 });
    this.operations.set(relativePath, { kind: "write", sourceFile });
  }

  /** 暂存删除；同样只在 commit 阶段执行。 */
  stageDelete(relativePath: string): void {
    this.assertWritablePath(relativePath);
    this.operations.set(relativePath, { kind: "delete" });
  }

  private assertWritablePath(relativePath: string): void {
    if (!isSyncCandidatePath(relativePath, this.includeConfig)) throw userError("path.unsafeDesktop", { path: relativePath });
    if (relativePath.startsWith(".snapvault-sync-local/")) throw userError("path.transactionArea");
  }

  private target(relativePath: string): string {
    return path.join(this.vaultRoot, ...relativePath.split("/"));
  }

  private async saveJournal(journal: Journal): Promise<void> {
    await writeFileAtomic(path.join(this.transactionDir, "journal.json"), new TextEncoder().encode(JSON.stringify(journal)));
  }

  async commit(beforeCommitPoint?: () => Promise<void>, options: {
    markCommitIntent?: boolean;
    beforeCommitIntent?: () => Promise<void>;
    onEnterCommitIntent?: () => Promise<void> | void;
    verifyCommit?: () => Promise<"committed" | "not-committed" | "unknown">;
  } = {}): Promise<void> {
    this.signal?.throwIfAborted();
    if (this.operations.size === 0) {
      // 纯上传同步没有本地文件操作，但仍需执行远端提交钩子。
      await options.beforeCommitIntent?.();
      if (options.markCommitIntent) await options.onEnterCommitIntent?.();
      if (beforeCommitPoint) {
        try { await beforeCommitPoint(); }
        catch (error) {
          const outcome = await LocalSyncTransaction.resolveOutcome(options.verifyCommit);
          if (outcome === "committed") return;
          if (outcome === "unknown") throw userError("commit.uncertain");
          throw error;
        }
      }
      return;
    }
    await fs.mkdir(path.join(this.transactionDir, "backup"), { recursive: true });
    await fs.mkdir(path.join(this.transactionDir, "staged"), { recursive: true });
    const journal: Journal = {
      format: "snapvault-sync-local-journal-v1",
      id: path.basename(this.transactionDir),
      status: "preparing",
      ops: [],
    };
    // 阶段一：只备份旧内容与写暂存文件，不改变 Vault。
    let index = 0;
    for (const [relativePath, operation] of this.operations) {
      this.signal?.throwIfAborted();
      const target = this.target(relativePath);
      let original: Uint8Array | null = null;
      try {
        original = new Uint8Array(await fs.readFile(target));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      let backupFile: string | null = null;
      if (original) {
        backupFile = `${index}.bak`;
        await fs.writeFile(path.join(this.transactionDir, "backup", backupFile), original, { flag: "wx", mode: 0o600 });
      }
      if (operation.kind === "write") {
        const stagedPath = path.join(this.transactionDir, "staged", `${index}.new`);
        if (operation.sourceFile) await fs.rename(operation.sourceFile, stagedPath);
        else await fs.writeFile(stagedPath, operation.data!, { flag: "wx", mode: 0o600 });
      }
      journal.ops.push({ path: relativePath, kind: operation.kind, originalExisted: original !== null, backupFile });
      index += 1;
    }
    // 阶段二：先落盘"正在应用"，再触碰任何原文件。
    journal.status = "applying";
    await fs.mkdir(path.dirname(this.transactionDir), { recursive: true });
    await this.saveJournal(journal);
    try {
      for (let i = 0; i < journal.ops.length; i += 1) {
        // 每次应用单文件前检查取消；抛错后由 catch 按 journal 恢复全部旧内容。
        this.signal?.throwIfAborted();
        const op = journal.ops[i]!;
        const target = this.target(op.path);
        // 桌面适配器可把即将被替换/删除的原文件送入操作系统回收站；旧内容已在本事务 backup 中，失败仍可恢复。
        if (op.originalExisted && this.recycleOriginal) await this.recycleOriginal(op.path);
        if (op.kind === "write") {
          const stagedPath = path.join(this.transactionDir, "staged", `${i}.new`);
          await fs.mkdir(path.dirname(target), { recursive: true });
          const handle = await fs.open(stagedPath, "r+");
          try { await handle.sync(); } finally { await handle.close(); }
          try { await fs.rename(stagedPath, target); }
          catch {
            // Windows adapters can reject replacing an open target. Fall back to
            // the existing atomic rewrite path without retaining all files.
            const data = await fs.readFile(stagedPath);
            await writeFileAtomic(target, new Uint8Array(data));
            await fs.rm(stagedPath, { force: true });
          }
        } else {
          await fs.rm(target, { force: true });
        }
      }
    } catch (error) {
      // 失败时立即按完整 journal 回滚；若回滚本身失败，保留目录供下次启动恢复。
      await this.rollbackJournal(this.transactionDir, journal);
      throw error;
    }
    try { await options.beforeCommitIntent?.(); }
    catch (error) { await this.rollbackJournal(this.transactionDir, journal); throw error; }
    if (options.markCommitIntent) {
      try {
        journal.status = "committing";
        await this.saveJournal(journal);
        await options.onEnterCommitIntent?.();
      } catch (error) {
        await this.rollbackJournal(this.transactionDir, journal);
        throw error;
      }
    }
    try { if (beforeCommitPoint) await beforeCommitPoint(); }
    catch (error) {
      if (options.markCommitIntent) {
        const outcome = await LocalSyncTransaction.resolveOutcome(options.verifyCommit);
        if (outcome === "committed") {
          journal.status = "applied";
          await this.saveJournal(journal);
          await fs.rm(this.transactionDir, { recursive: true, force: true });
          return;
        }
        if (outcome === "unknown") throw userError("commit.uncertain");
      }
      await this.rollbackJournal(this.transactionDir, journal);
      throw error;
    }
    // 阶段三：提交点。此标记成功落盘后，即使清理中断也不得再回滚为旧版本。
    journal.status = "applied";
    await this.saveJournal(journal);
    await fs.rm(this.transactionDir, { recursive: true, force: true });
  }

  private static async resolveOutcome(verify?: () => Promise<"committed" | "not-committed" | "unknown">): Promise<"committed" | "not-committed" | "unknown"> {
    if (!verify) return "unknown";
    try { return await verify(); } catch { return "unknown"; }
  }

  private async rollbackJournal(directory: string, journal: Journal): Promise<void> {
    // 逆序恢复更符合直觉；每个操作按原状态幂等恢复。
    for (const op of [...journal.ops].reverse()) {
      const target = this.target(op.path);
      if (op.originalExisted && op.backupFile) {
        const backup = await fs.readFile(path.join(directory, "backup", op.backupFile));
        await writeFileAtomic(target, new Uint8Array(backup));
      } else {
        await fs.rm(target, { force: true });
      }
    }
    await fs.rm(directory, { recursive: true, force: true });
  }

  /**
   * 应用前若 Obsidian 崩溃：applying 状态的 journal 会被整体回滚；
   * 已写入 applied 的同步则只清理残留文件。准备阶段未触碰 Vault，可直接清理。
   */
  static async recoverPending(vaultRoot: string): Promise<number> {
    const base = path.join(vaultRoot, ".snapvault-sync-local");
    let entries: string[] = [];
    try { entries = await fs.readdir(base); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0; throw error; }
    let recovered = 0;
    for (const name of entries) {
      // Persistent local caches (merge bases, download parts) live beside
      // transaction directories and must never be treated as crash leftovers.
      if (!name.startsWith("txn-")) continue;
      const directory = path.join(base, name);
      try {
        const journal = JSON.parse(await fs.readFile(path.join(directory, "journal.json"), "utf8")) as Journal;
        // Local and mobile/cloud transactions share this hidden directory. Ignore
        // another format; its owner has its own recovery pass.
        if (journal.format !== "snapvault-sync-local-journal-v1") continue;
        if (journal.status === "applying") {
          const helper = new LocalSyncTransaction(vaultRoot);
          await helper.rollbackJournal(directory, journal);
          recovered += 1;
        } else {
          // preparing：尚未触碰 Vault；committing：本地改动已应用，远端可能已提交，
          // 启动时只能保留本地并清理备份，不能再回滚；applied 已经成功提交。
          await fs.rm(directory, { recursive: true, force: true });
          if (journal.status === "applied" || journal.status === "committing") recovered += 1;
        }
      } catch (error) {
        // 缺少 journal 的目录可能来自准备阶段极早崩溃，没有任何 Vault 变更，可安全清理临时文件。
        if ((error as NodeJS.ErrnoException).code === "ENOENT") await fs.rm(directory, { recursive: true, force: true });
        else throw error;
      }
    }
    return recovered;
  }
}
