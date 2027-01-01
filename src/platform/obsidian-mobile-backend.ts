import type { Vault } from "obsidian";
import { isSyncCandidatePath } from "../core/sync-scope";
import type { VaultScanStamp } from "../core/vault-scan-cache";
import type { MobileVaultBackend } from "./mobile-vault";

/**
 * Obsidian 桌面/移动通用的 Vault 后端（仅 Web API，不引用 Node fs/path）。
 * 所有路径都是 Vault 内相对路径；移动端没有绝对本地/NAS 目录能力。
 */
export class ObsidianMobileVaultBackend implements MobileVaultBackend {
  constructor(private readonly vault: Vault) {}
  /** Bounded parallel tree walk; directories and new/deleted paths stay authoritative through the adapter. */
  async listFiles(): Promise<string[]> {
    const files: string[] = [];
    const queue: string[] = [""];
    let cursor = 0;
    while (cursor < queue.length) {
      const batch = queue.slice(cursor, cursor + 8);
      cursor += batch.length;
      const listings = await Promise.all(batch.map(async (directory) => {
        try { return { directory, listing: await this.vault.adapter.list(directory) }; } catch { return null; }
      }));
      for (const entry of listings) {
        if (!entry) continue;
        const { directory, listing } = entry;
        for (const file of listing.files) if (!file.startsWith(".snapvault-sync-staging/") && !file.startsWith(".snapvault-sync-local/")) files.push(file);
        for (const folder of listing.folders) {
          const name = folder.slice(folder.lastIndexOf("/") + 1);
          if (name === "node_modules") continue;
          if (name.startsWith(".") && name !== ".obsidian") continue;
          if (directory === ".obsidian" && ["plugins", "cache", "workspaces"].includes(name)) continue;
          queue.push(folder);
        }
      }
    }
    return files;
  }
  /**
   * Metadata fast path for existing ordinary files. The adapter listing still
   * decides which files exist; this index only replaces per-file disk stat.
   * Hidden/.obsidian paths are intentionally absent so they keep the authoritative
   * adapter.stat fallback, and a missing entry also falls back normally.
   */
  fileIndex(): ReadonlyMap<string, VaultScanStamp> {
    const index = new Map<string, VaultScanStamp>();
    const getFiles = (this.vault as Partial<Vault>).getFiles;
    if (typeof getFiles !== "function") return index;
    for (const file of this.vault.getFiles()) {
      if (!file || !isSyncCandidatePath(file.path, false)) continue;
      const stat = file.stat;
      if (!stat || !Number.isFinite(stat.size) || stat.size < 0 || !Number.isFinite(stat.mtime) || !Number.isFinite(stat.ctime) || stat.ctime < 0) continue;
      index.set(file.path, { size: stat.size, mtimeMs: stat.mtime, ctimeMs: stat.ctime });
    }
    return index;
  }
  async readBinary(path: string): Promise<Uint8Array> { return new Uint8Array(await this.vault.adapter.readBinary(path)); }
  async fileStat(path: string): Promise<{ size: number; mtimeMs: number; ctimeMs: number }> { const stat = await this.vault.adapter.stat(path); if (!stat) throw new Error(`Missing file: ${path}`); return { size: stat.size, mtimeMs: stat.mtime, ctimeMs: stat.ctime }; }
  async sizeOf(path: string): Promise<number> { return (await this.fileStat(path)).size; }
  async writeBinary(path: string, data: Uint8Array): Promise<void> { try { const slash = path.lastIndexOf("/"); if (slash > 0) await this.ensureFolder(path.slice(0, slash)); const copy = data.slice(); await this.vault.adapter.writeBinary(path, copy.buffer as ArrayBuffer); } catch (error) { throw new Error(`Mobile write failed for "${path}": ${error instanceof Error ? error.message : String(error)}`); } }
  async exists(path: string): Promise<boolean> { return this.vault.adapter.exists(path); }
  async remove(path: string): Promise<void> { await this.vault.adapter.remove(path); }
  async rename(oldPath: string, newPath: string): Promise<void> { await this.vault.adapter.rename(oldPath, newPath); }
  async ensureFolder(path: string): Promise<void> {
    const parts = path.split("/").filter(Boolean); let current = "";
    for (const part of parts) { current = current ? `${current}/${part}` : part; try { if (!(await this.vault.adapter.exists(current))) await this.vault.adapter.mkdir(current); } catch (error) { throw new Error(`Cannot create folder "${current}": ${error instanceof Error ? error.message : String(error)}`); } }
  }
  async listAllFiles(prefix: string): Promise<string[]> {
    const result: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      let listing; try { listing = await this.vault.adapter.list(directory); } catch { return; }
      for (const file of listing.files) result.push(file);
      for (const child of listing.folders) await walk(child);
    };
    if (await this.vault.adapter.exists(prefix)) await walk(prefix);
    return result;
  }
  async removeFolder(path: string): Promise<void> { if (await this.vault.adapter.exists(path)) await this.vault.adapter.rmdir(path, true); }
}
