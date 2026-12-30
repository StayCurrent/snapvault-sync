import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
export interface PairingStore { get(key: string): Promise<Uint8Array | null>; put(key: string, data: Uint8Array): Promise<unknown>; delete(key: string): Promise<void>; listKeys(prefix?: string): Promise<string[]>; }
import { fromBase64, toBase64, toHex, utf8 } from "./sync-code";

export const PAIRING_ROOT = ".snapvault/sync/pairing/v1";
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const PAIRING_MAX_FAILURES = 3;
export const PAIRING_AUTH_CONTEXT = "snapvault-sync:pair-auth:v1";
export const PAIRING_KEY_CONTEXT = "snapvault-sync:pair-key:v1";
export interface PairingOffer { format: "snapvault-pair-offer-v1"; sid: string; vaultId: string; publicKey: string; expiresAt: string; }
export interface PairingRequest { format: "snapvault-pair-request-v1"; rid: string; publicKey: string; auth: string; deviceName: string; platform: "desktop"|"mobile"; createdAt: string; }
export interface PairingResponse { format: "snapvault-pair-response-v1"; rid: string; nonce: string; ciphertext: string; }
export interface HostPairingSession { sid: string; code: string; vaultId: string; secretKey: Uint8Array; publicKey: Uint8Array; expiresAt: number; failed: number; }

function randomId(): string { return toHex(randomBytes(16)); }
/** 6 位十进制，使用拒绝采样的高位避免明显模偏差。 */
export function generatePairingCode(): string { for (;;) { const b = randomBytes(4); const n = ((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0; if (n < 4294000000) return String(n % 1000000).padStart(6, "0"); } }
export function pairingSharedSecret(secretKey: Uint8Array, publicKey: Uint8Array): Uint8Array { return x25519.getSharedSecret(secretKey, publicKey); }
function authTag(shared: Uint8Array, sid: string, code: string): string { return toHex(hmac(sha256, shared, utf8(`${PAIRING_AUTH_CONTEXT}\0${sid}\0${code}`))); }
function safeEqual(a: string, b: string): boolean { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
function sessionKey(shared: Uint8Array, sid: string, rid: string): Uint8Array { return hkdf(sha256, shared, utf8(sid), utf8(`${PAIRING_KEY_CONTEXT}\0${rid}`), 32); }
const offerPath = (sid: string): string => `${PAIRING_ROOT}/${sid}/offer.json`;
const requestPrefix = (sid: string): string => `${PAIRING_ROOT}/${sid}/requests/`;
const requestPath = (sid: string, rid: string): string => `${requestPrefix(sid)}${rid}.json`;
const responsePath = (sid: string): string => `${PAIRING_ROOT}/${sid}/response.json`;
function encode(value: unknown): Uint8Array { return utf8(JSON.stringify(value)); }

/** 已有可信设备：生成 5 分钟有效的临时 X25519 公钥和一次性验证码。验证码不写云端。 */
export async function createPairingOffer(client: PairingStore, vaultId: string, now: Date): Promise<HostPairingSession> {
  const keys = x25519.keygen(); const code = generatePairingCode(); const sid = randomId(); const expiresAt = now.getTime() + PAIRING_TTL_MS;
  const offer: PairingOffer = { format: "snapvault-pair-offer-v1", sid, vaultId, publicKey: toBase64(keys.publicKey), expiresAt: new Date(expiresAt).toISOString() };
  await client.put(offerPath(sid), encode(offer));
  return { sid, code, vaultId, secretKey: keys.secretKey, publicKey: keys.publicKey, expiresAt, failed: 0 };
}

export async function listActiveOffers(client: PairingStore, now: Date): Promise<PairingOffer[]> {
  const keys = await client.listKeys(`${PAIRING_ROOT}/`); const offers: PairingOffer[] = [];
  for (const key of keys) { if (!/^\.snapvault\/sync\/pairing\/v1\/[0-9a-f]{32}\/offer\.json$/.test(key)) continue; const bytes = await client.get(key); if (!bytes) continue; try { const offer = JSON.parse(new TextDecoder().decode(bytes)) as PairingOffer; if (offer.format === "snapvault-pair-offer-v1" && Date.parse(offer.expiresAt) > now.getTime()) offers.push(offer); } catch { /* 忽略损坏的陌生会话，配对需严格格式 */ } }
  return offers;
}

/** 新设备：为自己生成临时密钥，并向所有当前有效会话发送带认证标签的请求；只有知道验证码的会话能通过认证。 */
export async function requestPairing(client: PairingStore, code: string, deviceName: string, platform: "desktop"|"mobile", now: Date): Promise<{ offers: PairingOffer[]; secretKey: Uint8Array; requests: Array<{ sid: string; rid: string }> }> {
  const normalized = /^\d{6}$/.test(code); if (!normalized) throw new Error("Invalid six-digit pairing code");
  const offers = await listActiveOffers(client, now); if (!offers.length) throw new Error("No active pairing session");
  const keys = x25519.keygen(); const requests: Array<{ sid: string; rid: string }> = [];
  for (const offer of offers) { const shared = pairingSharedSecret(keys.secretKey, fromBase64(offer.publicKey)); const rid = randomId(); const request: PairingRequest = { format: "snapvault-pair-request-v1", rid, publicKey: toBase64(keys.publicKey), auth: authTag(shared, offer.sid, code), deviceName: deviceName.slice(0, 80), platform, createdAt: now.toISOString() }; await client.put(requestPath(offer.sid, rid), encode(request)); requests.push({ sid: offer.sid, rid }); }
  return { offers, secretKey: keys.secretKey, requests };
}

/** 已有设备轮询：只返回通过 HMAC 验证的请求。失败到达 3 次时本地会话失效并删除云端 offer。 */
export async function pollPairingRequests(client: PairingStore, session: HostPairingSession, now: Date): Promise<PairingRequest[]> {
  if (now.getTime() >= session.expiresAt || session.failed >= PAIRING_MAX_FAILURES) return [];
  const keys = await client.listKeys(requestPrefix(session.sid)); const verified: PairingRequest[] = [];
  for (const key of keys) { if (!new RegExp(`^${requestPrefix(session.sid).replace(/[.]/g, "\\.")}[0-9a-f]{32}\\.json$`).test(key)) continue; const bytes = await client.get(key); if (!bytes) continue; let request: PairingRequest; try { request = JSON.parse(new TextDecoder().decode(bytes)) as PairingRequest; } catch { continue; } if (request.format !== "snapvault-pair-request-v1" || typeof request.publicKey !== "string") continue; const expected = authTag(pairingSharedSecret(session.secretKey, fromBase64(request.publicKey)), session.sid, session.code); if (safeEqual(expected, request.auth)) verified.push(request); else { session.failed += 1; await client.delete(key); if (session.failed >= PAIRING_MAX_FAILURES) { await client.delete(offerPath(session.sid)); break; } } }
  return verified;
}

/** 用户确认后才会调用；用 ECDH 共享密钥加密真正的库密钥。主设备之后停止该 session。 */
export async function approvePairing(client: PairingStore, session: HostPairingSession, request: PairingRequest, dataKey: Uint8Array): Promise<void> {
  if (session.failed >= PAIRING_MAX_FAILURES) throw new Error("Pairing session is locked");
  const shared = pairingSharedSecret(session.secretKey, fromBase64(request.publicKey)); const key = sessionKey(shared, session.sid, request.rid); const nonce = randomBytes(24);
  const ciphertext = xchacha20poly1305(key, nonce, utf8(`${PAIRING_KEY_CONTEXT}\0${session.sid}\0${request.rid}`)).encrypt(dataKey);
  const response: PairingResponse = { format: "snapvault-pair-response-v1", rid: request.rid, nonce: toBase64(nonce), ciphertext: toBase64(ciphertext) };
  await client.put(responsePath(session.sid), encode(response)); try { await client.delete(offerPath(session.sid)); } catch { /* response is delivered; cleanup must not turn approval into failure */ }
}

/** 新设备取回响应并解密；调用方确认 rid 后把密钥存入安全存储，再通知主设备消费该会话。 */
export async function receivePairingKey(client: PairingStore, secretKey: Uint8Array, offer: PairingOffer, rid: string): Promise<Uint8Array> {
  const bytes = await client.get(responsePath(offer.sid)); if (!bytes) throw new Error("Pairing response is not ready");
  const response = JSON.parse(new TextDecoder().decode(bytes)) as PairingResponse; if (response.format !== "snapvault-pair-response-v1" || response.rid !== rid) throw new Error("Pairing response does not match request");
  const shared = pairingSharedSecret(secretKey, fromBase64(offer.publicKey)); return xchacha20poly1305(sessionKey(shared, offer.sid, rid), fromBase64(response.nonce), utf8(`${PAIRING_KEY_CONTEXT}\0${offer.sid}\0${rid}`)).decrypt(fromBase64(response.ciphertext));
}

/** 新设备保存密钥后清理已消费会话；即使清理失败，offer 已删除也不会再接受新请求。 */
export async function consumePairing(client: PairingStore, sid: string): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(sid)) throw new Error("Invalid pairing session id");
  for (const key of await client.listKeys(requestPrefix(sid))) await client.delete(key);
  await client.delete(responsePath(sid)); await client.delete(offerPath(sid));
}

/** 已有设备拒绝某个请求：删除请求对象，不把该请求计入验证码失败次数。 */
export async function rejectPairingRequest(client: PairingStore, sid: string, rid: string): Promise<void> { if (!/^[0-9a-f]{32}$/.test(sid) || !/^[0-9a-f]{32}$/.test(rid)) throw new Error("Invalid pairing identifiers"); await client.delete(requestPath(sid, rid)); }
export async function cancelPairing(client: PairingStore, sid: string): Promise<void> { if (!/^[0-9a-f]{32}$/.test(sid)) return; await client.delete(offerPath(sid)); await client.delete(responsePath(sid)); for (const key of await client.listKeys(requestPrefix(sid))) await client.delete(key); }
