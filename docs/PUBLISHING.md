# GitHub 与 Obsidian 社区发布清单

当前候选版本：**1.0.16**。发布需要你拥有公开的 GitHub 仓库和已登录的提交环境；本地自动化不能代替你上传或向 Obsidian 提交。本仓库已准备好可上传的脱敏快照和发布说明。

## 1. GitHub 仓库

计划仓库：`https://github.com/StayCurrent/snapvault-sync`

1. 确认仓库名、作者 URL 与 `manifest.json` 一致。
2. 解压 `snapvault-sync-1.0.16-github.zip` 到一个新的空目录；它只包含应公开的文件，不含 `node_modules`、`release`、`data.json`、真实 OSS 凭据文件或本机测试 Vault。
3. 在该目录执行 `git init`、提交并关联公开仓库；如需可先以 Private 验证 Actions。
4. 在 GitHub 上确认 Actions 的 `Build and verify` 通过。`npm ci && npm run build && npm test` 是标准构建链。
5. 给提交打与 `manifest.version` 相同的标签，例如 `v1.0.16`，推送标签。
6. `.github/workflows/release.yml` 会构建草稿 Release 并附加运行时文件；检查后手动发布草稿。也可直接附件使用本目录预生成的 ZIP 与 SHA256SUMS。

## 2. Release assets

最终产物由仓库根的 `1.0.16` 构建生成：

- `snapvault-sync-1.0.16-plugin.zip`：解压即用的运行时：`main.js`、`desktop.js`、`manifest.json`、`styles.css`。
- `snapvault-sync-1.0.16-universal.zip`：同上的便捷命名，手机与桌面统一安装。
- `snapvault-sync-1.0.16-original.zip`：完整项目交接：源代码、测试、文档、截图、构建产物与 CI；仍排除真实凭据和依赖缓存。
- `snapvault-sync-1.0.16-github.zip`：脱敏公开仓库快照，包含根目录运行文件、源码、测试、官网级 README、截图、架构图、LICENSE 与工作流。
- `SHA256SUMS-1.0.16.txt`：以上文件和四个根运行文件的 SHA-256。

也可以在 Release 单独上传四个根文件 `main.js`、`desktop.js`、`manifest.json`、`styles.css`，方便手动安装。Obsidian 社区审核通常检查根目录 `manifest.json`、`versions.json`、`main.js`、`styles.css` 和 GitHub Release。

**禁止上传**：`阿里云OSS配置.txt`、真实 `.env`、`data.json`、测试 Vault、私钥、AccessKey、真实笔记或恢复码。

## 3. Obsidian 社区提交

1. 确认 GitHub 仓库公开且 Release 可下载，README 包含安装、使用、隐私／安全边界和支持信息。
2. 检查 `manifest.json`：
   - id `snapvault-sync`；
   - version `1.0.16`；
   - minAppVersion `1.11.4`；
   - author StayCurrent；
   - isDesktopOnly false；
   - description 为面向用户的简短介绍。
3. `versions.json` 必须为合法 JSON，并包含最新版到 minAppVersion 的映射；1.0.16 已修复旧文件转义损坏。
4. 在干净测试 Vault 复验：桌面本地/NAS、桌面 OSS、Android OSS；确认无秘密写入仓库历史。
5. 登录 Obsidian 社区插件提交入口，提交公开仓库 URL。审核通过前 README 不应声称“已在社区市场上架”。
6. 跟进审核意见、持续在 GitHub Release 保持版本与 `manifest.version` 一致。

## 4. 发布前真实回归

- 开启确认：预检弹窗、冲突结果按钮、手动合并。
- 关闭确认：同步全过程不出现结果弹窗，只出现自动隐藏 Notice 与状态进度。
- 新冲突副本立即出现在状态区域和冲突中心；刷新列表不依赖 TFile 缓存。
- 标题版本旁显示当前同步源；手机竖屏下拉可读、不溢出。
- 本地/NAS 与 OSS 的一次性码批准、拒绝、过期、移除、再授权。
- 只在测试库和测试 Bucket 完成真实上传／下载后，才把 GitHub Release 从草稿正式发布。

## 5. 本环境已做与未做

已做：源码／类型／单元测试／构建验证，桌面 Obsidian 临时测试 Vault 实际加载 1.0.16、截取中英文主界面并打开冲突中心确认 2 条实际冲突可见。

未做：真实 GitHub push、Release 上传、社区提交、最终审核与手机实机 1.0.16 回归。这些需要你的远端权限及设备，不由本地构建冒充完成。
