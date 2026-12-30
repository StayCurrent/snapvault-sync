import { describe, expect, it } from "vitest";
import {
  createVaultKey,
  decryptSyncObject,
  encryptSyncObject,
  fromBase64,
  fromUtf8,
  generateSyncCode,
  normalizeSyncCode,
  toHex,
  toBase64,
  unwrapVaultKey,
  utf8,
  vaultIdForCode,
} from "../src/core/sync-code";

describe("SnapVault Sync code and E2EE envelope", () => {
  it("round-trips binary Base64 across chunk boundaries without shifting bytes", () => {
    for (const length of [0, 1, 2, 3, 32767, 32768, 32769, 1024 * 1024 + 3]) {
      const bytes = Uint8Array.from({ length }, (_, index) => (index * 31 + 17) & 255);
      const encoded = toBase64(bytes);
      expect(encoded).toBe(Buffer.from(bytes).toString("base64"));
      expect(fromBase64(encoded)).toEqual(bytes);
    }
  });

  it("generates a high-entropy human-readable code and normalizes copy/paste aliases", () => {
    const code = generateSyncCode();
    expect(code).toMatch(/^SV(?:-[0-9A-HJKMNP-TV-Z]{4}){6}-[0-9A-HJKMNP-TV-Z]{2}$/);
    expect(normalizeSyncCode(code.toLowerCase().replaceAll("-", " "))).toBe(code);
    expect(normalizeSyncCode(code.replaceAll("-", "").slice(2))).toBe(code);
    const variant = `sv${code.slice(2).replace(/0/g, "o").replace(/1/g, "l")}`;
    expect(normalizeSyncCode(variant)).toBe(code);
    expect(generateSyncCode()).not.toBe(code);
    expect(() => normalizeSyncCode("SV-1234")).toThrow();
  });

  it("derives a stable non-secret vault id but different ids for different codes", () => {
    const a = generateSyncCode();
    const b = generateSyncCode();
    expect(vaultIdForCode(a)).toMatch(/^[0-9a-f]{32}$/);
    expect(vaultIdForCode(a.toLowerCase())).toBe(vaultIdForCode(a));
    expect(vaultIdForCode(a)).not.toBe(vaultIdForCode(b));
    expect(vaultIdForCode(a)).not.toContain(a.slice(3, 7).toLowerCase());
  }, 30000);

  it("wraps a random library key with Argon2id+XChaCha and rejects wrong codes/tampering", async () => {
    const code = generateSyncCode();
    const other = generateSyncCode();
    const { dataKey, wrapped } = await createVaultKey(code);
    expect(dataKey).toHaveLength(32);
    expect(wrapped.format).toBe("snapvault-sync-key-v1");
    expect(JSON.stringify(wrapped)).not.toContain(toHex(dataKey));
    expect(await unwrapVaultKey(code, wrapped)).toEqual(dataKey);
    expect(await unwrapVaultKey(normalizeSyncCode(code.toLowerCase()), wrapped)).toEqual(dataKey);
    await expect(unwrapVaultKey(other, wrapped)).rejects.toThrow();
    const tampered = { ...wrapped, ciphertext: wrapped.ciphertext.slice(0, -4) + "AAAA" };
    await expect(unwrapVaultKey(code, tampered)).rejects.toThrow();
  }, 60000);

  it("encrypts objects with random nonces and authenticated metadata", () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index);
    const plaintext = utf8("私密笔记：不可泄露");
    const first = encryptSyncObject(key, plaintext);
    const second = encryptSyncObject(key, plaintext);
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.ciphertext).not.toContain("私密");
    expect(fromUtf8(decryptSyncObject(key, first))).toBe("私密笔记：不可泄露");
    expect(() => decryptSyncObject(key, { ...first, ciphertext: second.ciphertext })).toThrow();
    expect(() => decryptSyncObject(key, first, "different-aad")).toThrow();
    const wrongKey = Uint8Array.from(key, (value) => value ^ 1);
    expect(() => decryptSyncObject(wrongKey, first)).toThrow();
  });
});
