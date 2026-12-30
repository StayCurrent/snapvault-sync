import { describe, expect, it } from "vitest";
import { probeCloudLibraries, summarizeLibraryProbe } from "../src/core/cloud-library-discovery";
import { SYNC_ROOT } from "../src/core/sync-protocol";

function memoryStore(keys: string[], withPrefixes = true) {
  const calls: string[] = [];
  const store = {
    async listKeys(prefix = "") { calls.push(`LIST ${prefix}`); return keys.filter((key) => key.startsWith(prefix)); },
    ...(withPrefixes ? { async listCommonPrefixes(prefix = "") {
      calls.push(`PREFIXES ${prefix}`);
      const children = new Set<string>();
      for (const key of keys.filter((item) => item.startsWith(prefix))) {
        const [first] = key.slice(prefix.length).split("/", 1);
        if (first) children.add(`${prefix}${first}/`);
      }
      return [...children];
    } } : {}),
    async get(key: string) { calls.push(`GET ${key}`); return keys.includes(key) ? new Uint8Array([1]) : null; },
  };
  return { store, calls };
}

describe("read-only existing cloud library discovery", () => {
  const ready = "11111111111111111111111111111111";
  const uninitialized = "22222222222222222222222222222222";
  const incomplete = "33333333333333333333333333333333";
  const recordsOnly = "44444444444444444444444444444444";
  const keys = [
    `${SYNC_ROOT}/${ready}/main/key.json`, `${SYNC_ROOT}/${ready}/main/head.json`, `${SYNC_ROOT}/${ready}/main/objects/aa/hash.json`,
    `${SYNC_ROOT}/${uninitialized}/main/key.json`,
    `${SYNC_ROOT}/${incomplete}/main/head.json`,
    `${SYNC_ROOT}/${recordsOnly}/main/devices/device-abc123.json`,
    `${SYNC_ROOT}/not-a-vault/main/head.json`,
    ".snapvault/sync/pairing/v1/ignored/key.json",
  ];

  it("counts complete, uninitialized, and incomplete namespaces without reading or writing their contents", async () => {
    const { store, calls } = memoryStore(keys);
    const probe = await probeCloudLibraries(store);
    expect(probe.ready).toEqual([ready]);
    expect(probe.uninitialized).toEqual([uninitialized]);
    expect(probe.incomplete).toEqual([incomplete, recordsOnly]);
    expect(summarizeLibraryProbe(probe)).toEqual({ readyCount: 1, uninitializedCount: 1, incompleteCount: 2 });
    expect(calls.some((call) => call.startsWith("PREFIXES "))).toBe(true);
    expect(calls.filter((call) => call.startsWith("GET ")).sort()).toEqual([
      `GET ${SYNC_ROOT}/${incomplete}/main/head.json`, `GET ${SYNC_ROOT}/${incomplete}/main/key.json`,
      `GET ${SYNC_ROOT}/${recordsOnly}/main/head.json`, `GET ${SYNC_ROOT}/${recordsOnly}/main/key.json`,
      `GET ${SYNC_ROOT}/${ready}/main/head.json`, `GET ${SYNC_ROOT}/${ready}/main/key.json`,
      `GET ${SYNC_ROOT}/${uninitialized}/main/head.json`, `GET ${SYNC_ROOT}/${uninitialized}/main/key.json`,
    ].sort());
    expect(calls.some((call) => /PUT|DELETE|POST/.test(call))).toBe(false);
  });

  it("falls back to listKeys when a client has no prefix listing capability", async () => {
    const { store, calls } = memoryStore(keys, false);
    const probe = await probeCloudLibraries(store);
    expect(probe.ready).toEqual([ready]);
    expect(calls[0]).toBe(`LIST ${SYNC_ROOT}/`);
  });

  it("honors an aborted probe before performing any more reads", async () => {
    const controller = new AbortController(); controller.abort(new Error("stop"));
    const { store, calls } = memoryStore(keys);
    await expect(probeCloudLibraries(store, controller.signal)).rejects.toThrow("stop");
    expect(calls).toEqual([]);
  });
});
