# GitHub 与 Obsidian 社区发布清单

当前候选版本：**1.0.24**。发布需要你拥有公开的 GitHub 仓库和已登录的提交环境；本地自动化不能代替你上传或向 Obsidian 提交。本仓库已准备好可上传的脱敏快照和发布说明。

## 1. GitHub 仓库

计划仓库：`https://github.com/StayCurrent/snapvault-sync`

1. 确认仓库名、作者 URL 与 `manifest.json` 一致。
2. 解压 `snapvault-sync-1.0.24-github.zip` 到一个新的空目录；它只包含应公开的文件，不含 `node_modules`、`release`、`data.json`、真实 OSS 凭据文件或本机测试 Vault。
3. 在该目录执行 `git init`、提交并关联公开仓库；如需可先以 Private 验证 Actions。
4. 在 GitHub 上确认 Actions 的 `Build and verify` 通过。`npm ci && npm run build && npm test` 是标准构建链。
5. 给提交打与 `manifest.version` 相同的标签，例如 `v1.0.24`，推送标签。
6. `.github/workflows/release.yml` 会构建草稿 Release 并附加运行时文件；检查后手动发布草稿。也可直接附件使用本目录预生成的 ZIP 与 SHA256SUMS。

## 2. Release assets

最终产物由仓库根的 `1.0.24` 构建生成：

- `snapvault-sync-1.0.24-plugin.zip`：桌面和手机统一使用的运行时安装包，解压即用：`main.js`、`desktop.js`、`manifest.json`、`styles.css`。
- `snapvault-sync-1.0.24-original.zip`：完整项目交接：源代码、测试、文档、截图、构建产物与 CI；仍排除真实凭据和依赖缓存。
- `snapvault-sync-1.0.24-github.zip`：脱敏公开仓库快照，包含根目录运行文件、源码、测试、官网级 README、截图、架构图、LICENSE 与工作流。
- `SHA256SUMS.txt`：以上文件和四个根运行文件的 SHA-256（仓库根目录和 `release/1.0.24` 各有一份相同副本）。

也可以在 Release 单独上传四个根文件 `main.js`、`desktop.js`、`manifest.json`、`styles.css`，方便手动安装。Obsidian 社区审核通常检查根目录 `manifest.json`、`versions.json`、`main.js`、`styles.css` 和 GitHub Release。

**禁止上传**：`阿里云OSS配置.txt`、真实 `.env`、`data.json`、测试 Vault、私钥、AccessKey、真实笔记或恢复码。

## 3. Obsidian 社区提交

1. 确认 GitHub 仓库公开且 Release 可下载，README 包含安装、使用、隐私／安全边界和支持信息。
2. 检查 `manifest.json`：
   - id `snapvault-sync`；
   - version `1.0.24`；
   - minAppVersion `1.11.4`；
   - author StayCurrent；
   - isDesktopOnly false；
   - description 为面向用户的简短介绍。
3. `versions.json` 必须为合法 JSON，并包含最新版 1.0.24 到 minAppVersion 的映射。
4. 在干净测试 Vault 复验：桌面本地/NAS、桌面 OSS、S3 兼容存储与 Android OSS；确认无秘密写入仓库历史。
5. 登录 Obsidian 社区插件提交入口，提交公开仓库 URL。审核通过前 README 不应声称“已在社区市场上架”。
6. 跟进审核意见、持续在 GitHub Release 保持版本与 `manifest.version` 一致。

## 4. 发布前真实回归

- 开启确认：预检弹窗、冲突结果按钮、手动合并。
- 关闭确认：同步全过程不出现结果弹窗，只出现自动隐藏 Notice 与状态进度。
- 新冲突副本立即出现在状态区域和冲突中心；刷新列表不依赖 TFile 缓存。
- 标题版本旁显示当前同步源；手机竖屏下拉可读、不溢出。
- 本地/NAS、OSS 与 S3 的一次性码批准、拒绝、过期、移除、再授权。
- S3：路径样式与虚拟主机样式、自定义 HTTPS Endpoint、Region/Bucket/Prefix、临时 Session Token、条件写与 OSS 旧连接回归。
- S3 配置页：在未配置 S3 的状态打开／粘贴连接信息，确认快捷加入标题区正常显示，不出现 `DOMTokenList` 类名异常，标题样式仍生效。
- OSS：填写非空 Prefix 后在移动端执行恢复操作，确认恢复区列表、解密、原路径／副本写入成功；同时回归普通对象上传下载与联通检测。
- 1.0.22 界面：连接分享信息在桌面和手机宽度下独占一行、可多行显示长链接且可调整高度，应用按钮在下方可操作；配置说明字号更小、颜色较灰；Sync 顶部 Backup 分工提示中英文均不溢出。
- 1.0.23 预检弹窗：移动端“准备同步”弹窗、内容区、策略卡、统计格、提醒、列表和空状态使用 2px 小圆角；标题、图标、统计数字、标签与说明文字缩小，长标题和六个统计标签换行合理，一屏能显示更多内容。桌面端仅检查轻度收紧后的字号与图标。
- 1.0.24 移动端冲突与来源选择：同步源标签与下拉框在常见手机宽度下保持同一行；冲突中心、确认和合并始终只有一个弹窗，顶部没有重叠关闭按钮；底部“处理”能完成版本选择或合并保存，“关闭”返回冲突列表；处理过程中不出现 `window.confirm`。
- 只在测试库和测试 Bucket 完成真实上传／下载后，才把 GitHub Release 从草稿正式发布。

## 5. 本环境已做与未做

已做：源码／类型／单元测试／构建验证；1.0.24 为 30 个测试文件、125 项测试通过，包含独立 OSS V1 HMAC-SHA1 参考签名、非空 Prefix 列表／分页／探测、严格验签内存 OSS 上的恢复区列表与解密读取、S3 SigV4/仓库/配对、OSS-S3 密钥槽隔离与旧 S3 连接迁移测试、组合 CSS 类名拆分的 DOMTokenList 回归、1.0.22 新增的中英文分工文案覆盖，以及 1.0.24 的冲突单弹窗／底部处理关闭／来源标签同行结构回归；1.0.22 多行分享输入和说明样式、1.0.23 预检弹窗专用样式均已通过类型检查与构建，1.0.24 的冲突单弹窗与来源同行通过类型检查、结构回归和生产构建。1.0.17 曾在桌面 Obsidian 临时测试 Vault 验证策略文案、冲突弹窗单层切换及 360px 样式视口；1.0.18–1.0.24 的原生 Obsidian 界面本轮因访问授权等待超时并被拒绝，未复验，也未重试该访问。

未做：真实 GitHub push、Release 上传、最终审核、真实 AWS／R2／MinIO 网络联通、1.0.18–1.0.24 原生 Obsidian 界面（三来源选择、S3 配置页标题、移动 OSS/S3 切换、过滤页滚动与焦点、1.0.22 多行输入与说明排版、1.0.23 预检弹窗样式、1.0.24 冲突处理与来源同行）、真实 OSS 测试 Bucket／非空 Prefix 恢复区验证、1.0.17–1.0.24 Android 真机复验（尤其 1.0.20 的恢复操作、1.0.21 的 S3 配置页标题、1.0.22 的界面优化、1.0.23 的预检弹窗样式与 1.0.24 的移动端冲突／来源选择）。项目作者反馈 Android 1.0.16 功能测试正常，但后续版本修复、S3 配置界面、1.0.20 OSS 恢复、1.0.21 S3 标题修复、1.0.22 界面优化、1.0.23 预检弹窗样式和 1.0.24 移动端冲突／来源选择仍待真机确认；远端发布、真实服务与设备验证不由本地构建冒充完成。
