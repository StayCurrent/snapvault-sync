import { describe, expect, it } from "vitest";
import { MobileStateStore, type MobileStoredState } from "../src/platform/mobile-state";

function memoryStorage() { const map = new Map<string,string>(); return { map, async noop(){}, getItem(k:string){return map.get(k) ?? null;}, setItem(k:string,v:string){map.set(k,v);}, removeItem(k:string){map.delete(k);} }; }
const defaults: MobileStoredState = { version: 1, deviceId: "device-phone-a1", deviceName: "手机", baseline: { entries: {} }, confirmBeforeEverySync: true, strategy: "bidirectional" };

describe("移动端非敏感状态存储", () => {
  it("按 vaultId 隔离保存基线与非秘密 OSS 连接，无数据时返回默认", () => {
    const s = memoryStorage(); const a = new MobileStateStore(s, "vault-a"); const b = new MobileStateStore(s, "vault-b");
    expect(a.load(defaults)).toEqual(defaults);
    const state = { ...defaults, language: "auto" as const, baseline: { entries: { "a.md": { hash: "h", size: 3 } } }, oss: { region: "cn-hangzhou", bucket: "test-bucket", prefix: "sync" } };
    a.save(state); expect(a.load(defaults)).toEqual(state); expect(b.load(defaults)).toEqual(defaults); a.clear(); expect(a.load(defaults)).toEqual(defaults);
  });
  it("损坏 JSON、未知危险策略、异常版本回落安全默认值", () => {
    const s = memoryStorage(); const store = new MobileStateStore(s, "vault-a"); s.setItem("snapvault-sync:state:vault-a", "{bad"); expect(store.load(defaults)).toEqual(defaults);
    s.setItem("snapvault-sync:state:vault-a", JSON.stringify({ ...defaults, strategy: "destroy-all", confirmBeforeEverySync: false })); expect(store.load(defaults).strategy).toBe("bidirectional"); expect(store.load(defaults).confirmBeforeEverySync).toBe(false);
  });
  it("重新加载保留旧基线与同步历史，供被移除设备重新授权后做三方比较", () => {
    const s = memoryStorage(); const store = new MobileStateStore(s, "vault-a"); const state: MobileStoredState = { ...defaults, baseline: { entries: { "old.md": { hash: "abc", size: 9 } } }, history: [{ at: "2026-12-26T00:00:00.000Z", strategy: "bidirectional", status: "success", deviceName: "ThinkPad", upload: 1 }] };
    store.save({ ...state, newDevice: true }); const loaded = store.load(defaults); expect(loaded.baseline).toEqual(state.baseline); expect(loaded.history).toEqual(state.history); expect(loaded.newDevice).toBe(true);
  });
  it("保留 S3 存储类型与寻址方式，同时兼容缺少 provider 的旧 OSS 状态", () => {
    const s = memoryStorage(); const store = new MobileStateStore(s, "vault-s3");
    const s3 = { ...defaults, language: "auto" as const, oss: { provider: "s3" as const, region: "us-east-1", bucket: "notes.example", prefix: "sync", endpoint: "https://s3.us-east-1.amazonaws.com", pathStyle: false } };
    store.save(s3);
    expect(store.load(defaults)).toEqual(s3);
    const legacy = { ...defaults, language: "auto" as const, oss: { region: "cn-hangzhou", bucket: "legacy-bucket", prefix: "" } };
    store.save(legacy);
    expect(store.load(defaults)).toEqual(legacy);
    expect(store.load(defaults).oss).not.toHaveProperty("provider");
  });
  it("keeps the opt-in chunk format and the separately displayed generation/object version, but rejects invalid values", () => {
    const s = memoryStorage(); const store = new MobileStateStore(s, "vault-a");
    store.save({ ...defaults, largeFileChunking: true, lastGeneration: 9, lastObjectVersionId: "oss-version-9" });
    expect(store.load(defaults)).toMatchObject({ largeFileChunking: true, lastGeneration: 9, lastObjectVersionId: "oss-version-9" });
    store.save({ ...defaults, largeFileChunking: false, lastGeneration: -1, lastObjectVersionId: "" });
    const loaded = store.load(defaults);
    expect(loaded.largeFileChunking).toBe(false);
    expect(loaded.lastGeneration).toBeUndefined();
    expect(loaded.lastObjectVersionId).toBeUndefined();
  });
});
