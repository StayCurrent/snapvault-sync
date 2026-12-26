import { describe, expect, it } from "vitest";
import { approvePairing, consumePairing, createPairingOffer, generatePairingCode, listActiveOffers, PAIRING_TTL_MS, pollPairingRequests, receivePairingKey, requestPairing } from "../src/core/pairing";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { memoryOss } from "./oss-encrypted-repo.test";

describe("一次性设备配对协议", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  const config = { region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" };
  it("验证码为六位数字且可重复生成不同值", () => { const a = generatePairingCode(), b = generatePairingCode(); expect(a).toMatch(/^\d{6}$/); expect(b).toMatch(/^\d{6}$/); expect(a).not.toBe(b); });
  it("错误验证码不通过，失败三次后会话锁定并删除 offer", async () => {
    const fake = memoryOss(); const client = new OssRestClient(config, fake.transport); const host = await createPairingOffer(client, "0123456789abcdef0123456789abcdef", now);
    expect(await listActiveOffers(client, now)).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) { const wrong = host.code === "000000" ? "000001" : "000000"; await requestPairing(client, wrong, "unknown", "mobile", now); expect(await pollPairingRequests(client, host, now)).toEqual([]); }
    expect(host.failed).toBe(3); expect(await listActiveOffers(client, now)).toEqual([]);
  });
  it("正确验证码 + 已有设备人工批准后新设备得到数据密钥；过期后不可加入且成功后不可重放", async () => {
    const fake = memoryOss(); const client = new OssRestClient(config, fake.transport); const vaultId = "0123456789abcdef0123456789abcdef"; const host = await createPairingOffer(client, vaultId, now);
    const pending = await requestPairing(client, host.code, "My Phone", "mobile", now);
    expect(await pollPairingRequests(client, host, new Date(now.getTime() + PAIRING_TTL_MS - 1))).toHaveLength(1);
    const approved = await pollPairingRequests(client, host, now); expect(approved).toHaveLength(1); expect(approved[0]).toMatchObject({ deviceName: "My Phone", platform: "mobile" });
    const dataKey = Uint8Array.from({ length: 32 }, (_, i) => i * 3 & 255); await approvePairing(client, host, approved[0]!, dataKey);
    expect(await listActiveOffers(client, now)).toEqual([]);
    const offer = pending.offers[0]!; const request = pending.requests[0]!;
    expect(await receivePairingKey(client, pending.secretKey, offer, request.rid)).toEqual(dataKey);
    await consumePairing(client, offer.sid); await expect(receivePairingKey(client, pending.secretKey, offer, request.rid)).rejects.toThrow();
    const late = await createPairingOffer(client, vaultId, now); expect(await listActiveOffers(client, new Date(now.getTime() + PAIRING_TTL_MS + 1))).not.toEqual(expect.arrayContaining([late])); await expect(requestPairing(client, late.code, "late", "mobile", new Date(now.getTime() + PAIRING_TTL_MS + 1))).rejects.toThrow();
  });
});
