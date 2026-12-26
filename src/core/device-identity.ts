import { randomBytes } from "@noble/hashes/utils.js";
import type { SyncDeviceInfo } from "./sync-protocol";
import type { SyncPlatform } from "./transfer-scheduler";
import { userError } from "../i18n/errors";

/**
 * 生成不可猜测的设备 ID；不含用户邮箱、硬件序列号或用户名。
 * 格式满足同步协议对设备 head / 设备信息文件名的安全约束。
 */
export function generateDeviceId(): string {
  return `device-${[...randomBytes(16)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** 规范化用户可编辑的设备名；只去掉首尾空白，保留用户语言。 */
export function normalizeDeviceName(input: string): string {
  const name = input.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 80) throw userError("device.nameLength");
  return name;
}

/** 构造设备登记记录；平台由调用方根据 Obsidian 运行环境明确传入，不把移动端伪装成桌面端。 */
export function buildDeviceInfo(input: { deviceId?: string; name: string; platform: SyncPlatform; os?: string; appVersion: string; now?: Date; joinedAt?: string }): SyncDeviceInfo {
  const now = (input.now ?? new Date()).toISOString();
  return {
    deviceId: input.deviceId ?? generateDeviceId(),
    name: normalizeDeviceName(input.name),
    platform: input.platform,
    ...(input.os ? { os: input.os.slice(0, 80) } : {}),
    appVersion: input.appVersion.slice(0, 32),
    joinedAt: input.joinedAt ?? now,
    lastSeenAt: now,
  };
}
