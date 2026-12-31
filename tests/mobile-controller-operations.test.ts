import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OssRestClient } from "../src/targets/oss-rest-client";
import { generateSyncCode, vaultIdForCode } from "../src/core/sync-code";
import { toBase64 } from "../src/core/sync-code";
import { ExistingCloudLibrariesError } from "../src/core/cloud-library-discovery";
import { OssEncryptedRepository } from "../src/core/oss-encrypted-repo";
import { createSyncManifest } from "../src/core/sync-protocol";
import { memoryOss } from "./oss-encrypted-repo.test";

const bridge = vi.hoisted(() => ({ send: null as null | ((request: any) => Promise<any>) }));
vi.mock("obsidian", () => {
  class Dummy {}
  return {
    Modal: Dummy, Notice: Dummy, Platform: { isDesktopApp: false }, Plugin: Dummy, PluginSettingTab: Dummy,
    Setting: Dummy, TFile: Dummy, TextComponent: Dummy, ToggleComponent: Dummy, ButtonComponent: Dummy,
    addIcon: () => {}, setIcon: () => {},
    requestUrl: async (request: any) => {
      if (!bridge.send) throw new Error("test transport not configured");
      const response = await bridge.send(request);
      const bytes = response.body as Uint8Array;
      return { status: response.status, headers: response.headers, arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    },
  };
});

class MemoryStorage {
  private readonly values = new Map<string, string>();
  get length(): number { return this.values.size; }
  key(index: number): string | null { return [...this.values.keys()][index] ?? null; }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
  removeItem(key: string): void { this.values.delete(key); }
  clear(): void { this.values.clear(); }
}

const vaultId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const connection = { provider: "oss" as const, region: "cn-hangzhou", bucket: "test-bucket", prefix: "" };
const fakeConfig = { region: "cn-hangzhou", bucket: "test-bucket", accessKeyId: "test-ak", accessKeySecret: "test-secret" };
let MobileSyncController: typeof import("../src/ui/mobile-sync-app").MobileSyncController;

beforeAll(async () => {
  (globalThis as any).window = { localStorage: new MemoryStorage() };
  ({ MobileSyncController } = await import("../src/ui/mobile-sync-app"));
});

beforeEach(() => {
  (globalThis as any).window = { localStorage: new MemoryStorage() };
});

function createPlugin() {
  const secrets = new Map<string, string>();
  const app = {
    secretStorage: {
      getSecret: (name: string) => secrets.get(name) ?? null,
      setSecret: (name: string, value: string) => { secrets.set(name, value); },
    },
    vault: { getName: () => "Test Vault" },
  };
  return { app, secrets, plugin: { app, manifest: { version: "1.0.28" } } as any };
}

function memoryAdapter(files: Map<string, Uint8Array>) {
  const encoder = new TextEncoder();
  const list = async (folder: string) => {
    const prefix = folder ? `${folder}/` : "";
    const directFiles: string[] = []; const children = new Set<string>();
    for (const path of files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (!rest.includes("/")) directFiles.push(path);
      else children.add(`${prefix}${rest.split("/", 1)[0]}`);
    }
    return { files: directFiles, folders: [...children] };
  };
  const exists = async (path: string) => files.has(path) || [...files.keys()].some((item) => item.startsWith(`${path}/`));
  return {
    async list(path: string) { return list(path); },
    async exists(path: string) { return exists(path); },
    async stat(path: string) { const value = files.get(path); return value ? { mtime: 1000, size: value.byteLength } : null; },
    async readBinary(path: string) { const value = files.get(path); if (!value) throw new Error("ENOENT"); return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength); },
    async writeBinary(path: string, data: ArrayBuffer) { files.set(path, new Uint8Array(data).slice()); },
    async remove(path: string) { if (!files.delete(path)) throw new Error("ENOENT"); },
    async mkdir(path: string) { if (!(await exists(path))) throw new Error("mkdir unsupported without files"); },
    async rmdir(path: string) { for (const key of [...files.keys()]) if (key.startsWith(`${path}/`)) files.delete(key); },
    async rename(from: string, to: string) { const value = files.get(from); if (!value) throw new Error("ENOENT"); files.delete(from); files.set(to, value); },
    async read(path: string) { return new TextDecoder().decode(files.get(path)); },
    async write(path: string, data: string) { files.set(path, encoder.encode(data)); },
  };
}

function useFakeOss(fake: ReturnType<typeof memoryOss>, wrongHostDenied = false) {
  bridge.send = async (request: any) => {
    const url = new URL(request.url);
    if (wrongHostDenied && url.hostname !== "test-bucket.oss-cn-hangzhou.aliyuncs.com") return { status: 403, headers: {}, body: new TextEncoder().encode("<Error><Code>AccessDenied</Code></Error>") };
    return fake.transport.send({ method: request.method, url: request.url, headers: request.headers, body: request.body ? new Uint8Array(request.body) : undefined });
  };
}

async function seedPairedLibrary(fake: ReturnType<typeof memoryOss>, controller: import("../src/ui/mobile-sync-app").MobileSyncController, secrets: Map<string, string>) {
  const seededVaultId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const deviceId = controller.installationId;
  const dataKey = Uint8Array.from({ length: 32 }, (_, index) => index + 31);
  const repo = new OssEncryptedRepository(new OssRestClient(fakeConfig, fake.transport), seededVaultId);
  await repo.publishMainHead(dataKey, createSyncManifest({ vaultId: seededVaultId, generation: 1, deviceId, createdAt: "2026-12-30T00:00:00.000Z", entries: [] }));
  await repo.putDevice(dataKey, { deviceId, name: "Test device", platform: "mobile", joinedAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" });
  secrets.set("snapvault-sync-oss-code", "");
  secrets.set("snapvault-sync-paired-vault", seededVaultId);
  secrets.set("snapvault-sync-data-key", toBase64(dataKey));
  secrets.set("snapvault-sync-oss-credentials", JSON.stringify({ accessKeyId: "test-ak", accessKeySecret: "old-secret" }));
  const state = {
    version: 1, deviceId, deviceName: "Test device", baseline: { entries: { "a.md": { hash: "0".repeat(64), size: 5 } } },
    lastSuccessAt: "2026-12-30T00:00:00.000Z", lastGeneration: 7, lastObjectVersionId: "oss-version-old", oss: connection,
    confirmBeforeEverySync: true, strategy: "bidirectional",
  };
  (globalThis as any).window.localStorage.setItem(`snapvault-sync:state:${seededVaultId}`, JSON.stringify(state));
  return { seededVaultId, dataKey };
}

describe("mobile cloud controller operations", () => {
  it("refuses to create over detected libraries until the user explicitly confirms", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const raw = new OssRestClient(fakeConfig, fake.transport);
    await raw.put(`.snapvault/sync/v1/${vaultId}/main/key.json`, new Uint8Array([1]));
    await raw.put(`.snapvault/sync/v1/${vaultId}/main/head.json`, new Uint8Array([2]));
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    await expect(controller.create(connection, { accessKeyId: "test-ak", accessKeySecret: "test-secret" })).rejects.toBeInstanceOf(ExistingCloudLibrariesError);
    expect(secrets.has("snapvault-sync-oss-credentials")).toBe(false);
    const code = await controller.create(connection, { accessKeyId: "test-ak", accessKeySecret: "test-secret" }, { allowExistingLibraries: true });
    expect(code).toMatch(/^SV-/);
    expect(secrets.get("snapvault-sync-oss-code")).toBe(code);
    expect(secrets.get("snapvault-sync-data-key")).toHaveLength(44);
    expect(fake.objects.has(`.snapvault/sync/v1/${vaultId}/main/key.json`)).toBe(true);
  }, 60000);

  it("updates credentials for the same library while preserving code, keys, baseline and version metadata", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    await seedPairedLibrary(fake, controller, secrets);
    const before = new Map(secrets);
    await controller.saveConnectionEdit({ connection, credential: { accessKeyId: "test-ak", accessKeySecret: "rotated-secret" } });
    const after = controller.state!;
    expect(after.baseline).toEqual({ entries: { "a.md": { hash: "0".repeat(64), size: 5 } } });
    expect(after.lastGeneration).toBe(7);
    expect(after.lastObjectVersionId).toBe("oss-version-old");
    expect(secrets.get("snapvault-sync-oss-code")).toBe(before.get("snapvault-sync-oss-code"));
    for (const key of ["snapvault-sync-oss-code", "snapvault-sync-paired-vault", "snapvault-sync-data-key"]) expect(secrets.get(key)).toBe(before.get(key));
    expect(JSON.parse(secrets.get("snapvault-sync-oss-credentials")!)).toMatchObject({ accessKeyId: "test-ak", accessKeySecret: "rotated-secret" });
  });

  it("keeps the old connection when candidate credentials or endpoint validation fails", async () => {
    const fake = memoryOss(); useFakeOss(fake, true);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    const { seededVaultId } = await seedPairedLibrary(fake, controller, secrets);
    const credentials = secrets.get("snapvault-sync-oss-credentials");
    await expect(controller.saveConnectionEdit({ connection: { ...connection, endpoint: "https://wrong.example.com" }, credential: { accessKeyId: "test-ak", accessKeySecret: "rotated-secret" } })).rejects.toThrow();
    expect(secrets.get("snapvault-sync-paired-vault")).toBe(seededVaultId);
    expect(secrets.get("snapvault-sync-oss-credentials")).toBe(credentials);
  }, 30000);

  it("treats Bucket/Prefix changes as a new location without reusing the old baseline", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    const { seededVaultId: oldVaultId } = await seedPairedLibrary(fake, controller, secrets);
    const oldStateKey = `snapvault-sync:state:${oldVaultId}`;
    const oldState = (globalThis as any).window.localStorage.getItem(oldStateKey);
    const validation = await controller.validateConnectionEdit({ connection: { ...connection, prefix: "other" }, credential: { accessKeyId: "test-ak", accessKeySecret: "test-secret" } });
    expect(validation.targetChanged).toBe(true);
    expect(controller.vaultId).toBe(oldVaultId);
    const summary = await controller.switchToNewLocation({ connection: { ...connection, prefix: "other" }, credential: { accessKeyId: "test-ak", accessKeySecret: "test-secret" } });
    expect(summary.readyCount).toBe(0);
    expect(controller.vaultId).toBeNull();
    expect(secrets.get("snapvault-sync-oss-code")).toBe("");
    expect(secrets.get("snapvault-sync-data-key")).toBe("");
    expect((globalThis as any).window.localStorage.getItem(oldStateKey)).toBe(oldState);
    const draft = controller.setupDraftSnapshot();
    expect(draft).toMatchObject({ region: "cn-hangzhou", bucket: "test-bucket", prefix: "other" });
    expect(controller.takePendingReconnectSummary()).toEqual({ readyCount: 0, uninitializedCount: 0, incompleteCount: 0 });
  });

  it("does not overwrite stored synchronization secrets when joining with an invalid code", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    secrets.set("snapvault-sync-oss-code", "sentinel-code");
    secrets.set("snapvault-sync-oss-credentials", JSON.stringify({ accessKeyId: "old-ak", accessKeySecret: "old-secret" }));
    await expect(controller.join(connection, { accessKeyId: "test-ak", accessKeySecret: "test-secret" }, generateSyncCode())).rejects.toThrow();
    expect(secrets.get("snapvault-sync-oss-code")).toBe("sentinel-code");
    expect(JSON.parse(secrets.get("snapvault-sync-oss-credentials")!)).toEqual({ accessKeyId: "old-ak", accessKeySecret: "old-secret" });
  });

  it("cancelling a location check aborts before any local connection state changes", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    const { seededVaultId } = await seedPairedLibrary(fake, controller, secrets);
    const before = new Map(secrets);
    const oldState = (globalThis as any).window.localStorage.getItem(`snapvault-sync:state:${seededVaultId}`);
    const abort = new AbortController(); abort.abort();
    await expect(controller.switchToNewLocation({ connection: { ...connection, prefix: "other" }, credential: { accessKeyId: "test-ak", accessKeySecret: "test-secret" } }, abort.signal)).rejects.toThrow();
    expect(controller.vaultId).toBe(seededVaultId);
    expect(secrets).toEqual(before);
    expect((globalThis as any).window.localStorage.getItem(`snapvault-sync:state:${seededVaultId}`)).toBe(oldState);
    expect(controller.takePendingReconnectSummary()).toBeUndefined();
  });

  it("lists and resolves a desktop-style conflict copy on the mobile adapter without in-memory registration", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const files = new Map<string, Uint8Array>();
    const { plugin, secrets } = createPlugin();
    (plugin.app.vault as any).adapter = memoryAdapter(files);
    const controller = new MobileSyncController(plugin, "oss");
    await seedPairedLibrary(fake, controller, secrets);
    const original = "Notes/plan.md";
    const copy = "Notes/plan.sync-conflict-20261230-120000-device-laptop-a1.md";
    const put = (path: string, value: string): void => { files.set(path, new TextEncoder().encode(value)); };
    put(original, "local version"); put(copy, "remote version");
    expect(await controller.listConflicts()).toMatchObject([{ original, copy, text: true, originalSize: 13, copySize: 14 }]);
    expect(await controller.readConflict(original, copy)).toEqual({ originalText: "local version", copyText: "remote version" });

    await controller.resolveConflict(original, copy, "local");
    expect(files.has(copy)).toBe(false);
    expect(new TextDecoder().decode(files.get(original))).toBe("local version");
    expect(await controller.listConflicts()).toEqual([]);
    expect((await controller.listRecovery()).some((item) => item.originalPath === copy && item.reason === "conflict-discarded")).toBe(true);

    put(copy, "remote version again");
    expect((await controller.listConflicts()).map((item) => item.copy)).toEqual([copy]);
    await controller.resolveConflict(original, copy, "remote");
    expect(new TextDecoder().decode(files.get(original))).toBe("remote version again");
    expect(files.has(copy)).toBe(false);

    put(copy, "copy to merge");
    await controller.resolveConflict(original, copy, "merge", "merged result");
    expect(new TextDecoder().decode(files.get(original))).toBe("merged result");
    expect(files.has(copy)).toBe(false);
    expect(await controller.listConflicts()).toEqual([]);
  });

  it("reuses the stored data key and checks only this device instead of listing the whole device list", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const controller = new MobileSyncController(plugin, "oss");
    const code = generateSyncCode(); const id = vaultIdForCode(code); const key = Uint8Array.from({ length: 32 }, (_, index) => index + 71);
    const repo = new OssEncryptedRepository(new OssRestClient(fakeConfig, fake.transport), id);
    const deviceId = controller.installationId;
    await repo.putDevice(key, { deviceId, name: "Test device", platform: "mobile", joinedAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" });
    await repo.publishMainHead(key, createSyncManifest({ vaultId: id, generation: 1, deviceId, createdAt: "2026-12-30T00:00:00.000Z", entries: [] }));
    secrets.set("snapvault-sync-oss-code", code);
    secrets.set("snapvault-sync-paired-vault", "");
    secrets.set("snapvault-sync-data-key", toBase64(key));
    secrets.set("snapvault-sync-oss-credentials", JSON.stringify({ accessKeyId: "test-ak", accessKeySecret: "old-secret" }));
    const state = { version: 1, deviceId, deviceName: "Test device", baseline: { entries: {} }, oss: connection, confirmBeforeEverySync: true, strategy: "bidirectional" };
    (globalThis as any).window.localStorage.setItem(`snapvault-sync:state:${id}`, JSON.stringify(state));
    let keyReads = 0; let listCalls = 0; const send = bridge.send!;
    bridge.send = async (request: any) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith("/main/key.json")) keyReads += 1;
      if (url.searchParams.get("list-type") === "2") listCalls += 1;
      return send(request);
    };
    await expect(controller.libraryVersionInfo()).resolves.toMatchObject({ generation: 1 });
    expect(keyReads).toBe(0);
    expect(listCalls).toBe(0);
  });

  it("reuses unchanged file hashes across previews without reading the whole vault again", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const files = new Map<string, Uint8Array>(); const adapter = memoryAdapter(files); (plugin.app.vault as any).adapter = adapter;
    const enc = new TextEncoder(); for (let index = 0; index < 20; index += 1) files.set(`note-${index}.md`, enc.encode(`payload-${index}`));
    let reads = 0; const originalRead = adapter.readBinary.bind(adapter); adapter.readBinary = async (path: string) => { reads += 1; return originalRead(path); };
    const controller = new MobileSyncController(plugin, "oss");
    const code = generateSyncCode(); const id = vaultIdForCode(code); const key = Uint8Array.from({ length: 32 }, (_, index) => index + 81);
    const repo = new OssEncryptedRepository(new OssRestClient(fakeConfig, fake.transport), id);
    const deviceId = controller.installationId;
    await repo.putDevice(key, { deviceId, name: "Test device", platform: "mobile", joinedAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" });
    await repo.publishMainHead(key, createSyncManifest({ vaultId: id, generation: 1, deviceId, createdAt: "2026-12-30T00:00:00.000Z", entries: [] }));
    secrets.set("snapvault-sync-oss-code", code);
    secrets.set("snapvault-sync-paired-vault", "");
    secrets.set("snapvault-sync-data-key", toBase64(key));
    secrets.set("snapvault-sync-oss-credentials", JSON.stringify({ accessKeyId: "test-ak", accessKeySecret: "old-secret" }));
    const state = { version: 1, deviceId, deviceName: "Test device", baseline: { entries: {} }, oss: connection, confirmBeforeEverySync: true, strategy: "bidirectional" };
    (globalThis as any).window.localStorage.setItem(`snapvault-sync:state:${id}`, JSON.stringify(state));
    const first = await controller.preview("bidirectional");
    expect(first.plan.actions).toHaveLength(20);
    expect(reads).toBe(20);
    const second = await controller.preview("bidirectional");
    expect(second.plan.actions).toHaveLength(20);
    expect(reads).toBe(20);
    expect((globalThis as any).window.localStorage.getItem(`snapvault-sync:scan-index:v1:oss:${id}`)).toContain("note-0.md");
  });

  it("shares the preview hash cache with execution so unchanged files are not read in both scans", async () => {
    const fake = memoryOss(); useFakeOss(fake);
    const { plugin, secrets } = createPlugin();
    const files = new Map<string, Uint8Array>(); const adapter = memoryAdapter(files); (plugin.app.vault as any).adapter = adapter;
    for (let index = 0; index < 20; index += 1) files.set(`asset-${index}.bin`, Uint8Array.from([index, index + 1, index + 2]));
    let reads = 0; const originalRead = adapter.readBinary.bind(adapter); adapter.readBinary = async (path: string) => { reads += 1; return originalRead(path); };
    const controller = new MobileSyncController(plugin, "oss");
    const code = generateSyncCode(); const id = vaultIdForCode(code); const key = Uint8Array.from({ length: 32 }, (_, index) => index + 91);
    const repo = new OssEncryptedRepository(new OssRestClient(fakeConfig, fake.transport), id);
    const deviceId = controller.installationId;
    await repo.putDevice(key, { deviceId, name: "Test device", platform: "mobile", joinedAt: "2026-12-30T00:00:00.000Z", lastSeenAt: "2026-12-30T00:00:00.000Z" });
    await repo.publishMainHead(key, createSyncManifest({ vaultId: id, generation: 1, deviceId, createdAt: "2026-12-30T00:00:00.000Z", entries: [] }));
    secrets.set("snapvault-sync-oss-code", code);
    secrets.set("snapvault-sync-paired-vault", "");
    secrets.set("snapvault-sync-data-key", toBase64(key));
    secrets.set("snapvault-sync-oss-credentials", JSON.stringify({ accessKeyId: "test-ak", accessKeySecret: "old-secret" }));
    const state = { version: 1, deviceId, deviceName: "Test device", baseline: { entries: {} }, oss: connection, confirmBeforeEverySync: true, strategy: "bidirectional" };
    (globalThis as any).window.localStorage.setItem(`snapvault-sync:state:${id}`, JSON.stringify(state));
    let deviceGets = 0; const send = bridge.send!;
    bridge.send = async (request: any) => { const url = new URL(request.url); if (request.method === "GET" && url.pathname.endsWith(`/devices/${deviceId}.json`)) deviceGets += 1; return send(request); };
    const preview = await controller.preview("bidirectional");
    expect(preview.plan.actions).toHaveLength(20);
    expect(reads).toBe(20);
    reads = 0;
    let timerCalls = 0;
    (globalThis as any).window.setInterval = () => { timerCalls += 1; return 0; };
    (globalThis as any).window.clearInterval = () => {};
    const result = await controller.sync("bidirectional", new AbortController().signal);
    expect(result.uploaded).toBe(20);
    expect(reads).toBe(20);
    expect(timerCalls).toBe(0);
    expect(deviceGets).toBe(2);
  });
});
