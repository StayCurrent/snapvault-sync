# SnapVault Sync 0.1.0 — 交接状态（2026-12-25）

## 工作区

- 根目录：`C:\Users\iotel\OneDrive\文档\deepseek-harness\default-workspace`
- Backup：`snapvault-backup`（正式 1.2.0，已发布/打包）
- Sync：`snapvault-sync`（开发中，manifest 0.1.0，`isDesktopOnly:false`）

## 当前可用范围

- **桌面**：本地文件夹／已挂载 NAS 加密手动同步已接入 UI，含三策略、预检、删除确认、50% 告警、冲突副本、恢复区恢复、手动合并。
- **移动**：纯 Web `main.js` + 单独 `desktop.js` 已拆分；移动入口含 OSS 配置 UI、创建/加入同步库、预检、手动同步和持久化移动事务。尚未 Android/iOS 真机与真实 OSS 验收。
- **OSS**：纯 Web REST V1 签名客户端、加密仓库、ETag 条件主 head、执行器集成、内存模拟测试。没有真实账号验收。
- **包**：`snapvault-sync-0.1.0-alpha.zip` 上一次重建在 i18n 基础接入前；源码比该 zip 新，继续前重新构建。
- 不是正式发布版本，不要用于唯一重要数据。

## 已实现模块（src/core 等）

- sync-code：同步码、Argon2id、XChaCha20-Poly1305、密钥包装；
- sync-plan：三向规划、三策略、冲突、50% 统计；
- sync-protocol：加密清单、墓碑、设备 head；
- encrypted-local-repo / recovery-store：本地/NAS 加密仓库、7 天恢复区；
- vault-fs / sync-transaction / transfer-scheduler：桌面扫描、崩溃事务、并发取消；
- oss-rest-client / oss-encrypted-repo / obsidian-oss-transport：OSS；
- mobile-vault / obsidian-mobile-backend / mobile-state / mobile-sync-transaction / mobile-oss-plan / mobile-oss-executor / mobile-sync-app：移动；
- internal tests under `tests/`。上次全量结果：16 文件、59 测试通过；之后新增 i18n 测试为局部运行通过。继续前重新跑全量。

## 下一步最高优先：完整中英文国际化

用户明确要求全部代码完成双语，当前只完成基础：

1. `src/i18n.ts` 已有 `tr(zh,en)`、静态词典、`resolveSyncLanguage`、`setSyncLanguage`、`localizeSyncDom`，但词典覆盖少。
2. `src/ui/mobile-sync-app.ts` 约 37 处中文硬编码（静态 + 动态 Notices + 警告）。
3. `src/desktop-main.ts` 约 68 处中文硬编码（预检、恢复区、冲突中心、手动合并、设置、Notices）。
4. 核心仓库/事务/执行器/OSS 客户端约 60 处中文错误字符串，需要错误码 + 双语映射，或 `tr(zh,en)`。
5. 移动设置页已有语言下拉；桌面设置页已有语言下拉；需确保每个弹窗/模态都设置并本地化，语言切换立即重渲染。
6. 建自动检查：英文模式下静态词典覆盖全部 UI 中文；动态文案人工/源码规则检查，不能只靠扩充词典。
7. 更新并重建 Alpha 包、全量测试。之后才继续 OSS 恢复区 UI/清理、真机、多设备回归与正式发布。

## 构建与测试（在 snapvault-sync 目录）

```powershell
node ..\snapvault-backup\node_modules\typescript\bin\tsc --noEmit -p tsconfig.json
node ..\snapvault-backup\node_modules\vitest\vitest.mjs run --root . tests --reporter=dot
```

构建拆分为两个包：

```powershell
..\snapvault-backup\node_modules\@esbuild\win32-x64\esbuild.exe src\desktop-main.ts --bundle --external:obsidian --platform=node --format=cjs --target=es2022 --minify --outfile=desktop.js
..\snapvault-backup\node_modules\@esbuild\win32-x64\esbuild.exe src\main.ts --bundle --external:obsidian --external:./desktop.js --platform=browser --format=cjs --target=es2022 --minify --outfile=main.js
```

通用包应含 `main.js desktop.js manifest.json styles.css`，且 `main.js` 不得含 `node:fs`、`node:path`、`node:crypto`。

## 其他已知未完成

- OSS 恢复区 UI 的列表/恢复/到期清理；
- 移动恢复区与冲突中心 UI；
- 下载并发、真实进度数量、所有请求级取消；
- 桌面回收站集成；
- 墓碑清理；
- 真实 OSS/Android/iOS 与桌面拆分后的回归。
