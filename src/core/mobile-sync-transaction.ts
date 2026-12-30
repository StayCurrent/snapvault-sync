import { randomBytes } from "@noble/hashes/utils.js";
import type { MobileVaultBackend } from "../platform/mobile-vault";
import { userError } from "../i18n/errors";
import { isSyncCandidatePath } from "./sync-scope";

type Status = "preparing" | "applying" | "committing" | "applied";
interface JournalOp { path: string; kind: "write" | "delete"; originalExisted: boolean; backupFile: string | null; }
interface Journal { format: "snapvault-sync-mobile-journal-v1"; id: string; status: Status; ops: JournalOp[]; }
const enc = new TextEncoder(); const dec = new TextDecoder();

/**
 * 移动端持久化本地事务：仅使用 Vault 隐藏目录与 DataAdapter，不依赖 Node fs。
 * journal/backup/staged 先写完整再修改活文件；失败或取消恢复旧内容。
 * applying 状态在进程被杀后由 recoverPending 回滚；committing 保留已应用的本地改动
 * 并清理备份（不能再回滚可能已提交的同步）；applied 只清残留。
 */
export class MobileSyncTransaction {
  private readonly dir: string;
  private readonly operations = new Map<string, { kind: "write" | "delete"; data?: Uint8Array; sourceFile?: string }>();
  constructor(private readonly backend: MobileVaultBackend, private readonly signal?: AbortSignal, private readonly includeConfig = false) {
    this.dir = `.snapvault-sync-local/txn-${Date.now()}-${[...randomBytes(8)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  private assertWritablePath(path: string): void { if (!isSyncCandidatePath(path, this.includeConfig) || path.startsWith(".snapvault-sync-local/")) throw userError("path.unsafeMobileSimple"); }
  stageWrite(path: string, data: Uint8Array): void { this.assertWritablePath(path); this.operations.set(path, { kind: "write", data }); }
  /** Persist downloaded data in the hidden transaction area instead of retaining every file in memory. */
  async stageWriteFile(path: string, data: Uint8Array): Promise<void> {
    this.assertWritablePath(path);
    const preload = `${this.dir}/preload`; await this.backend.ensureFolder(preload);
    const sourceFile = `${preload}/${[...randomBytes(8)].map((value) => value.toString(16).padStart(2, "0")).join("")}.part`;
    await this.backend.writeBinary(sourceFile, data);
    this.operations.set(path, { kind: "write", sourceFile });
  }
  stageDelete(path: string): void { this.assertWritablePath(path); this.operations.set(path, { kind: "delete" }); }
  private async journal(j: Journal): Promise<void> { await this.backend.ensureFolder(this.dir); await this.backend.writeBinary(`${this.dir}/journal.json`, enc.encode(JSON.stringify(j))); }
  private async cleanup(dir: string): Promise<void> { const files = await this.backend.listAllFiles(dir); for (const f of files) await this.backend.remove(f); await this.backend.removeFolder(dir); }
  async commit(beforeCommitPoint?: () => Promise<void>, options: {
    markCommitIntent?: boolean;
    beforeCommitIntent?: () => Promise<void>;
    onEnterCommitIntent?: () => Promise<void> | void;
    verifyCommit?: () => Promise<"committed" | "not-committed" | "unknown">;
  } = {}): Promise<void> {
    this.signal?.throwIfAborted();
    if (!this.operations.size) {
      await options.beforeCommitIntent?.();
      if (options.markCommitIntent) await options.onEnterCommitIntent?.();
      if (beforeCommitPoint) {
        try { await beforeCommitPoint(); }
        catch (error) {
          const outcome = await MobileSyncTransaction.resolveOutcome(options.verifyCommit);
          if (outcome === "committed") return;
          if (outcome === "unknown") throw userError("commit.uncertain");
          throw error;
        }
      }
      return;
    }
    await this.backend.ensureFolder(`${this.dir}/backup`); await this.backend.ensureFolder(`${this.dir}/staged`);
    const j: Journal = { format: "snapvault-sync-mobile-journal-v1", id: this.dir.split("/").pop()!, status: "preparing", ops: [] };
    let i = 0;
    for (const [p, op] of this.operations) {
      this.signal?.throwIfAborted();
      const existed = await this.backend.exists(p); let backupFile: string | null = null;
      if (existed) { backupFile = `${i}.bak`; await this.backend.writeBinary(`${this.dir}/backup/${backupFile}`, await this.backend.readBinary(p)); }
      if (op.kind === "write") {
        const stagedPath = `${this.dir}/staged/${i}.new`;
        if (op.sourceFile) {
          try { await this.backend.rename(op.sourceFile, stagedPath); }
          catch { await this.backend.writeBinary(stagedPath, await this.backend.readBinary(op.sourceFile)); await this.backend.remove(op.sourceFile); }
        } else await this.backend.writeBinary(stagedPath, op.data!);
      }
      j.ops.push({ path: p, kind: op.kind, originalExisted: existed, backupFile }); i += 1;
    }
    j.status = "applying"; await this.journal(j);
    try {
      for (let n = 0; n < j.ops.length; n += 1) {
        this.signal?.throwIfAborted(); const op = j.ops[n]!;
        if (op.kind === "write") await this.backend.writeBinary(op.path, await this.backend.readBinary(`${this.dir}/staged/${n}.new`)); else await this.backend.remove(op.path);
      }
    } catch (error) { try { await this.rollback(this.dir, j); } catch (rollback) { const wrapped = userError("transaction.mobileRollbackFailed"); (wrapped as Error & { cause?: unknown }).cause = rollback; throw wrapped; } throw error; }
    try { await options.beforeCommitIntent?.(); }
    catch (error) { await this.rollback(this.dir, j); throw error; }
    if (options.markCommitIntent) {
      try { j.status = "committing"; await this.journal(j); await options.onEnterCommitIntent?.(); }
      catch (error) { await this.rollback(this.dir, j); throw error; }
    }
    try { if (beforeCommitPoint) await beforeCommitPoint(); }
    catch (error) {
      if (options.markCommitIntent) {
        const outcome = await MobileSyncTransaction.resolveOutcome(options.verifyCommit);
        if (outcome === "committed") { j.status = "applied"; await this.journal(j); await this.cleanup(this.dir); return; }
        if (outcome === "unknown") throw userError("commit.uncertain");
      }
      await this.rollback(this.dir, j);
      throw error;
    }
    j.status = "applied"; await this.journal(j);
    await this.cleanup(this.dir);
  }
  private static async resolveOutcome(verify?: () => Promise<"committed" | "not-committed" | "unknown">): Promise<"committed" | "not-committed" | "unknown"> {
    if (!verify) return "unknown";
    try { return await verify(); } catch { return "unknown"; }
  }
  private async rollback(dir: string, j: Journal): Promise<void> {
    for (const op of [...j.ops].reverse()) { if (op.originalExisted && op.backupFile) await this.backend.writeBinary(op.path, await this.backend.readBinary(`${dir}/backup/${op.backupFile}`)); else if (await this.backend.exists(op.path)) await this.backend.remove(op.path); }
    await this.cleanup(dir);
  }
  /** Obsidian 启动、获得前台后、任何新同步前重放；applying 回滚，applied/preparing 只清理。 */
  static async recoverPending(backend: MobileVaultBackend): Promise<number> {
    const root = ".snapvault-sync-local"; let files: string[] = [];
    try { files = await backend.listAllFiles(root); } catch { return 0; }
    const dirs = new Set<string>();
    for (const file of files) {
      const rest = file.slice(root.length + 1); const name = rest.split("/", 1)[0] ?? "";
      if (name.startsWith("txn-")) dirs.add(`${root}/${name}`);
    }
    let recovered = 0;
    for (const dir of dirs) {
      // A crash before the journal is written may leave only preload files.
      // Local/merge-base/download-part caches use other directory names.
      if (!files.includes(`${dir}/journal.json`)) { await backend.removeFolder(dir); continue; }
      let j: Journal; try { j = JSON.parse(dec.decode(await backend.readBinary(`${dir}/journal.json`))) as Journal; } catch { continue; }
      if (j.format !== "snapvault-sync-mobile-journal-v1") continue;
      if (j.status === "applying") {
        for (const op of [...j.ops].reverse()) { if (op.originalExisted && op.backupFile) await backend.writeBinary(op.path, await backend.readBinary(`${dir}/backup/${op.backupFile}`)); else if (await backend.exists(op.path)) await backend.remove(op.path); }
        recovered += 1;
      } else if (j.status === "applied" || j.status === "committing") recovered += 1;
      for (const f of await backend.listAllFiles(dir)) await backend.remove(f); await backend.removeFolder(dir);
    }
    return recovered;
  }
}
