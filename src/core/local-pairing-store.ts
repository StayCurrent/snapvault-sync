import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { PAIRING_ROOT, type PairingStore } from "./pairing";

/**
 * Plaintext (but non-secret) pairing messages in the shared local/NAS repository.
 * Only public keys, random IDs, HMAC tags and the encrypted vault-key response live here.
 */
export class LocalPairingStore implements PairingStore {
  constructor(private readonly root: string) {}
  private resolve(key: string): string {
    if (!key.startsWith(`${PAIRING_ROOT}/`) || key.includes("\\") || key.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Invalid local pairing object key");
    return path.join(this.root, ...key.split("/"));
  }
  async get(key: string): Promise<Uint8Array | null> {
    try { return new Uint8Array(await readFile(this.resolve(key))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  }
  async put(key: string, data: Uint8Array): Promise<void> {
    const file = this.resolve(key); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, data);
  }
  async delete(key: string): Promise<void> {
    try { await rm(this.resolve(key), { force: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  async listKeys(prefix = ""): Promise<string[]> {
    const keys: string[] = [];
    const walk = async (directory: string, relative: string): Promise<void> => {
      let entries; try { entries = await readdir(directory, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
      for (const entry of entries) {
        const key = relative ? `${relative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(path.join(directory, entry.name), key);
        else if (entry.isFile() && key.startsWith(prefix)) keys.push(key);
      }
    };
    await walk(path.join(this.root, ...PAIRING_ROOT.split("/")), PAIRING_ROOT);
    return keys.sort();
  }
}
