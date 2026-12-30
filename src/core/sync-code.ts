import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U
const enc = new TextEncoder();
const dec = new TextDecoder();

export const SYNC_CODE_LABEL = "SV";
export const SYNC_KDF_V1 = { t: 3, m: 65536, p: 1, dkLen: 32 } as const;

export function toHex(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

function fromHex(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Invalid hexadecimal value");
  return Uint8Array.from(value.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
}

export function toBase64(bytes: Uint8Array): string {
  // Converting one byte at a time builds a huge rope and is dramatically slower
  // than the cipher itself for large attachments. Convert safe-sized binary
  // chunks, then concatenate only the base64 result.
  const parts: string[] = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
    parts.push(String.fromCharCode.apply(null, chunk as unknown as number[]));
  }
  return btoa(parts.join(""));
}

export function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base32(bytes: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let result = "";
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      result += ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) result += ALPHABET[(buffer << (5 - bits)) & 31];
  return result;
}

/** Human-friendly random sync/recovery code (128 bits, Crockford base32). */
export function generateSyncCode(): string {
  const raw = base32(randomBytes(16)).slice(0, 26);
  return `${SYNC_CODE_LABEL}-${raw.match(/.{1,4}/g)!.join("-")}`;
}

/** Normalize paste/QR input and accept visually ambiguous I/L/O/U only as the documented aliases. */
export function normalizeSyncCode(input: string): string {
  let value = input.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (value.startsWith(SYNC_CODE_LABEL)) value = value.slice(SYNC_CODE_LABEL.length);
  value = value.replace(/[IL]/g, "1").replace(/O/g, "0").replace(/U/g, "V");
  if (value.length !== 26 || [...value].some((char) => !ALPHABET.includes(char))) {
    throw new Error("Invalid SnapVault Sync code");
  }
  return `${SYNC_CODE_LABEL}-${value.match(/.{1,4}/g)!.join("-")}`;
}

export function vaultIdForCode(code: string): string {
  return toHex(sha256(enc.encode(`snapvault-sync:vault-id:v1\0${normalizeSyncCode(code)}`))).slice(0, 32);
}

/** Derive a key-encryption key without sending a low-entropy secret to the server. */
export async function deriveSyncKek(code: string): Promise<Uint8Array> {
  const canonical = normalizeSyncCode(code);
  const salt = sha256(enc.encode(`snapvault-sync:kdf-salt:v1\0${canonical}`));
  return argon2idAsync(enc.encode(canonical), salt, { ...SYNC_KDF_V1 });
}

export interface WrappedVaultKey {
  format: "snapvault-sync-key-v1";
  nonce: string;
  ciphertext: string;
}

/** Generate a random per-library data key and wrap it with the code-derived KEK. */
export async function createVaultKey(code: string): Promise<{ dataKey: Uint8Array; wrapped: WrappedVaultKey }> {
  const dataKey = randomBytes(32);
  const kek = await deriveSyncKek(code);
  const nonce = randomBytes(24);
  const ciphertext = xchacha20poly1305(kek, nonce, enc.encode("snapvault-sync:data-key:v1")).encrypt(dataKey);
  return { dataKey, wrapped: { format: "snapvault-sync-key-v1", nonce: toBase64(nonce), ciphertext: toBase64(ciphertext) } };
}

export async function unwrapVaultKey(code: string, wrapped: WrappedVaultKey): Promise<Uint8Array> {
  if (wrapped.format !== "snapvault-sync-key-v1") throw new Error("Unsupported sync key format");
  const kek = await deriveSyncKek(code);
  return xchacha20poly1305(kek, fromBase64(wrapped.nonce), enc.encode("snapvault-sync:data-key:v1")).decrypt(fromBase64(wrapped.ciphertext));
}

export interface EncryptedObjectV1 {
  format: "snapvault-sync-object-v1";
  nonce: string;
  ciphertext: string;
}

/** XChaCha20-Poly1305 authenticated encryption; random 192-bit nonce per object. */
export function encryptSyncObject(key: Uint8Array, plaintext: Uint8Array, aad = "snapvault-sync:object:v1"): EncryptedObjectV1 {
  const nonce = randomBytes(24);
  return {
    format: "snapvault-sync-object-v1",
    nonce: toBase64(nonce),
    ciphertext: toBase64(xchacha20poly1305(key, nonce, enc.encode(aad)).encrypt(plaintext)),
  };
}

export function decryptSyncObject(key: Uint8Array, object: EncryptedObjectV1, aad = "snapvault-sync:object:v1"): Uint8Array {
  if (object.format !== "snapvault-sync-object-v1") throw new Error("Unsupported encrypted sync object");
  return xchacha20poly1305(key, fromBase64(object.nonce), enc.encode(aad)).decrypt(fromBase64(object.ciphertext));
}

export function utf8(value: string): Uint8Array { return enc.encode(value); }
export function fromUtf8(value: Uint8Array): string { return dec.decode(value); }
export { fromHex };
