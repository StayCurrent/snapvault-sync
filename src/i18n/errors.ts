import { getSyncLanguage } from "../i18n";

/** 核心层错误码；所有抛出点只引用 code，界面显示跟随当前语言。 */
export const ERROR_CATALOG = {
  "hash.plaintextMismatch": ["同步文件明文哈希不匹配", "The decrypted file hash does not match."],
  "key.unsupported": ["不支持的同步密钥格式", "Unsupported sync key format."],
  "key.slotMissing": ["同步库密钥槽不存在", "The sync library key slot does not exist."],
  "key.slotInvalid": ["同步库密钥槽格式不正确", "The sync library key slot is invalid."],
  "identity.mismatch": ["主 head 同步库身份不匹配", "The main head belongs to a different sync library."],
  "state.changed": ["同步状态已变化，请重新预检后再提交", "The sync state changed. Refresh the preview and try again."],
  "state.concurrent": ["同步状态刚被其他设备更新，请重新预检后再提交。", "Another device updated the sync state. Refresh the preview and try again."],
  "state.alreadyInitialized": ["同步库已被其他设备初始化，请重新预检。", "Another device initialized the sync library. Refresh the preview."],
  "state.notInitialized": ["同步库尚未初始化", "The sync library has not been initialized."],
  "device.headMismatch": ["同步设备 head 身份不匹配", "The device head identity does not match."],
  "device.nameLength": ["设备名称长度应为 1～80 个字符", "The device name must be 1–80 characters."],
  "device.invalid": ["设备信息格式不正确", "The device information is invalid."],
  "device.identityMismatch": ["设备身份不匹配", "The device identity does not match."],
  "device.recordInvalid": ["设备信息记录格式不正确", "The device record format is invalid."],
  "object.digestInvalid": ["无效密文对象摘要", "Invalid encrypted object digest."],
  "object.missing": ["同步对象不存在", "The sync object does not exist."],
  "object.encryptedDigestMismatch": ["加密对象摘要不匹配", "The encrypted object digest does not match."],
  "object.remoteMissing": ["远端缺少加密对象：{path}", "The remote is missing an encrypted object for: {path}"],
  "file.localChanged": ["本地文件在同步过程中发生变化：{path}", "A local file changed during sync: {path}"],
  "file.mobileChanged": ["手机文件在同步过程中发生变化：{path}", "A phone file changed during sync: {path}"],
  "plan.unsafeChange": ["无法安全处理同步变更：{kind} {path}", "Cannot safely apply this sync change: {kind} {path}"],
  "plan.mobileUnsafeChange": ["手机端无法安全处理同步变更：{kind} {path}", "The phone cannot safely apply this sync change: {kind} {path}"],
  "path.unsafeMobile": ["拒绝不安全的移动端同步路径：{path}", "Unsafe mobile sync path rejected: {path}"],
  "path.unsafeMobileSimple": ["拒绝不安全的移动端同步路径", "Unsafe mobile sync path rejected."],
  "path.unsafeDesktop": ["拒绝不安全的同步路径：{path}", "Unsafe sync path rejected: {path}"],
  "path.transactionArea": ["不能把插件事务区作为同步目标", "The plugin transaction folder cannot be a sync target."],
  "path.vaultRootAbsolute": ["Vault 根目录必须是绝对路径", "The vault root must be an absolute path."],
  "path.repoRootAbsolute": ["同步仓库根目录必须是绝对路径", "The sync repository root must be an absolute path."],
  "recovery.idInvalid": ["无效的恢复区项目 ID", "Invalid recovery item ID."],
  "recovery.identityMismatch": ["恢复区项目身份不匹配", "Recovery item identity does not match."],
  "recovery.identityMismatchShort": ["恢复区身份不匹配", "Recovery item identity does not match."],
  "recovery.hashMismatch": ["恢复区内容哈希不匹配", "The recovery content hash does not match."],
  "journal.unknown": ["未知本地同步事务格式", "Unknown local sync transaction format."],
  "transaction.mobileRollbackFailed": ["移动端同步失败且回滚未完成，事务已保留待恢复。", "Mobile sync failed and rollback did not complete; the transaction was kept for recovery."],
  "mobile.stagingHash": ["移动端暂存写入校验失败", "Mobile staging write verification failed."],
  "mobile.targetExists": ["目标路径已存在，移动端写入层拒绝自动覆盖。", "The destination already exists; the mobile writer refuses to overwrite it."],
  "oss.network": ["无法连接阿里云 OSS，请检查网络连接后重试。", "Cannot connect to Alibaba Cloud OSS. Check your network and try again."],
  "oss.bucketInvalid": ["OSS Bucket 名称格式不正确：应为 3–63 位小写字母、数字或连字符，并以字母或数字开头和结尾。", "Invalid OSS bucket name: use 3–63 lowercase letters, digits or hyphens, starting and ending with a letter or digit."],
  "oss.regionInvalid": ["OSS Region 格式不正确：示例 cn-hangzhou，只需区域名，不需要 https:// 或 oss- 前缀。", "Invalid OSS region: use the region only, for example cn-hangzhou, without https:// or an oss- prefix."],
  "oss.endpointInvalid": ["OSS Endpoint 必须是 HTTPS 根地址，不能包含路径、查询参数或锚点。示例：https://oss-cn-hangzhou.aliyuncs.com", "The OSS endpoint must be an HTTPS origin with no path, query or fragment. Example: https://oss-cn-hangzhou.aliyuncs.com"],
  "oss.endpointMissingProtocol": ["Endpoint 缺少 https://。请填写完整地址，例如 https://oss-cn-hangzhou.aliyuncs.com", "The endpoint is missing https://. Enter a full address such as https://oss-cn-hangzhou.aliyuncs.com"],
  "oss.endpointInsecure": ["Endpoint 不支持 http:// 明文连接。请将 http:// 改为 https://，例如 https://oss-cn-hangzhou.aliyuncs.com", "Insecure http:// endpoints are not supported. Change it to https://, for example https://oss-cn-hangzhou.aliyuncs.com"],
  "oss.endpointMalformed": ["Endpoint 不是有效网址。应为 HTTPS 根地址，例如 https://oss-cn-hangzhou.aliyuncs.com", "The endpoint is not a valid URL. Use an HTTPS origin such as https://oss-cn-hangzhou.aliyuncs.com"],
  "oss.credentials": ["请填写 OSS AccessKey ID 与 AccessKey Secret", "Enter the OSS AccessKey ID and AccessKey Secret."],
  "oss.notFound": ["OSS 对象不存在", "The OSS object does not exist."],
  "oss.requestFailed": ["阿里云 OSS 请求失败（HTTP {status}），请检查网络、Bucket、Region 与凭据。", "Alibaba Cloud OSS request failed (HTTP {status}). Check the network, bucket, region, and credentials."],
  "oss.requestDetail": ["阿里云 OSS 请求参数被拒绝（HTTP {status}，{code}）：{message}", "Alibaba Cloud OSS rejected the request (HTTP {status}, {code}): {message}"],
  "oss.forbidden": ["阿里云 OSS 拒绝访问（HTTP {status}）。请检查 AccessKey 是否正确、Region 与 Bucket 是否匹配，以及该账号是否有列举对象的权限。", "Alibaba Cloud OSS denied access (HTTP {status}). Check the AccessKey, that the region matches the bucket, and that the account may list objects."],
  "oss.serverUnavailable": ["阿里云 OSS 服务暂时不可用（HTTP {status}）。请稍后重试。", "Alibaba Cloud OSS is temporarily unavailable (HTTP {status}). Try again later."],
  "oss.noEtag": ["OSS 响应缺少 ETag，无法安全判断并发版本", "The OSS response has no ETag; concurrent versions cannot be checked safely."],
  "sync.alreadyRunning": ["已有同步任务正在进行。", "Another sync is already running."],
  "sync.unsafeLibrary": ["当前仅支持桌面端。", "This action is available on desktop only."],
  "sync.desktopOnlyLocal": ["当前 0.1.0 开发版仅支持桌面端本地/NAS 同步库。", "This 0.1.0 preview supports local/NAS sync libraries on desktop only."],
  "sync.needLocalLibrary": ["请先创建或加入本地/NAS 同步库。", "Create or join a local/NAS sync library first."],
  "sync.absoluteRequired": ["同步库位置必须是绝对路径（本地文件夹或已挂载 NAS）。", "The sync library location must be an absolute path to a local folder or mounted NAS."],
  "sync.insideVault": ["同步库不能放在当前知识库内部，请选择独立文件夹。", "The sync library cannot be inside the current vault. Choose a separate folder."],
  "restore.exists": ["原路径已存在文件；请选择恢复为新文件名，Sync 不会覆盖它。", "A file already exists at the original path. Restore under a new name; Sync will not overwrite it."],
  "merge.textOnly": ["仅文本笔记与 Canvas 支持手动合并。", "Manual merge is available for text notes and Canvas files only."],
  "merge.conflictChanged": ["冲突文件已变化，请重新打开冲突列表。", "The conflict files changed. Reopen the conflict list."],
  "merge.conflictChangedReopen": ["冲突文件已变化，请关闭后重新打开。", "The conflict files changed. Close and reopen this dialog."],
} as const;
export type SyncErrorCode = keyof typeof ERROR_CATALOG;
export function syncErrorMessage(code: SyncErrorCode, params: Record<string, string | number> = {}, language?: "zh" | "en"): string {
  const english = language ? language === "en" : getSyncLanguage() === "en";
  let text: string = ERROR_CATALOG[code][english ? 1 : 0];
  for (const [key, value] of Object.entries(params)) text = text.replaceAll(`{${key}}`, String(value));
  return text;
}
export class SyncUserError extends Error {
  constructor(readonly code: SyncErrorCode, readonly params: Record<string, string | number> = {}) { super(syncErrorMessage(code, params)); this.name = "SyncUserError"; }
}
export function userError(code: SyncErrorCode, params: Record<string, string | number> = {}): SyncUserError { return new SyncUserError(code, params); }
