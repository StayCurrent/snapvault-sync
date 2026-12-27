import type { Vault } from "obsidian";
import type { MobileVaultBackend } from "./mobile-vault";

/**
 * Obsidian 桌面/移动通用的 Vault 后端（仅 Web API，不引用 Node fs/path）。
 * 所有路径都是 Vault 内相对路径；移动端没有绝对本地/NAS 目录能力。
 */
export class ObsidianMobileVaultBackend implements MobileVaultBackend {
  constructor(private readonly vault: Vault) {}
  async listFiles(): Promise<string[]> { return this.vault.getFiles().map((file) => file.path).filter((path) => !path.startsWith(".snapvault-sync-staging/")); }
  async readBinary(path: string): Promise<Uint8Array> { return new Uint8Array(await this.vault.adapter.readBinary(path)); }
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
