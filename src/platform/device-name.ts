import { Platform } from "obsidian";
import { msg } from "../i18n";

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim().slice(0, 80);
  return name.length ? name : null;
}

/**
 * 读取设备自身名称：桌面优先系统 hostname，移动端优先 Capacitor Device 的 name/model。
 * 只返回显示用名称，不读取序列号、广告 ID 等设备标识。
 */
export async function detectThisDeviceName(platform: "desktop" | "mobile", fallbackVaultName?: string): Promise<string> {
  const fallback = msg(platform === "desktop" ? "runtime.auto1" : "runtime.auto2");
  if (platform === "desktop") {
    try {
      const runtime = (globalThis as unknown as { require?: (name: string) => unknown }).require;
      const os = runtime?.("node:os") as { hostname?: () => string } | undefined;
      const name = clean(os?.hostname?.()); if (name) return name;
    } catch { /* 某些沙箱不暴露 os，使用备用名称 */ }
    try {
      const env = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env;
      const name = clean(env?.COMPUTERNAME) ?? clean(env?.HOSTNAME) ?? clean(env?.NAME); if (name) return name;
    } catch { /* 某些 WebView 不暴露 process，继续使用备用名称 */ }
  } else {
    try {
      const capacitor = (globalThis as unknown as { Capacitor?: { Plugins?: { Device?: { getInfo?: () => Promise<{ name?: string; model?: string }> } } } }).Capacitor;
      const info = await capacitor?.Plugins?.Device?.getInfo?.();
      const name = clean(info?.name) ?? clean(info?.model); if (name) return name;
    } catch { /* 插件不可用时使用备用名称 */ }
  }
  return clean(fallbackVaultName) ?? fallback;
}
export function isGenericDeviceName(value: string, vaultName?: string): boolean {
  const generic = new Set([msg("runtime.auto1"), msg("runtime.auto2"), clean(vaultName ?? "")]);
  return generic.has(value);
}
