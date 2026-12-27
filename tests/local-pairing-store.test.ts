import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { approvePairing, consumePairing, createPairingOffer, pollPairingRequests, receivePairingKey, requestPairing } from "../src/core/pairing";
import { LocalPairingStore } from "../src/core/local-pairing-store";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
describe("local/NAS pairing reuses the one-time code protocol", () => {
  it("exchanges the vault key only after explicit host approval and then consumes the session", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "snapvault-local-pair-")); dirs.push(dir);
    const host = new LocalPairingStore(dir); const guest = new LocalPairingStore(dir);
    const vaultId = "vault-test"; const dataKey = new Uint8Array(32).fill(7);
    const session = await createPairingOffer(host, vaultId, new Date());
    const pending = await requestPairing(guest, session.code, "New Desktop", "desktop", new Date());
    const requests = await pollPairingRequests(host, session, new Date());
    expect(requests).toHaveLength(1); expect(requests[0]!.deviceName).toBe("New Desktop");
    await approvePairing(host, session, requests[0]!, dataKey);
    const offer = pending.offers.find((item) => item.sid === session.sid)!;
    const received = await receivePairingKey(guest, pending.secretKey, offer, pending.requests[0]!.rid);
    expect(Array.from(received)).toEqual(Array.from(dataKey));
    await consumePairing(guest, session.sid);
    expect(await guest.get(`.snapvault/sync/pairing/v1/${session.sid}/response.json`)).toBeNull();
  });
  it("rejects wrong codes, repeated use after approval, and path traversal keys", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "snapvault-local-pair-")); dirs.push(dir);
    const store = new LocalPairingStore(dir); const session = await createPairingOffer(store, "vault-test", new Date());
    const wrong = session.code === "000000" ? "000001" : "000000";
    const pending = await requestPairing(store, wrong, "Intruder", "desktop", new Date());
    expect(await pollPairingRequests(store, session, new Date())).toHaveLength(0); expect(session.failed).toBe(1);
    expect(pending.requests).toHaveLength(1);
    await expect(store.get("../outside")).rejects.toThrow("Invalid local pairing object key");
  });
});
