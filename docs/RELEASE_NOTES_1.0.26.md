# SnapVault Sync 1.0.26

发布候选。1.0.25 的 iPad／平板配对、设备管理、宽屏同步源靠右与设备移除修复继续保留。

## 社区清单描述修复

社区目录校验返回：

```text
Manifest
Error: Plugin description must not include the word "Obsidian".
The word "Obsidian" in the description is redundant. It is implied by the context of the plugin directory.
manifest.json:6
```

1.0.26 将清单描述改为：

```text
Sync your vault across desktop and mobile with end-to-end encryption, using a local folder or mounted NAS, Alibaba Cloud OSS, or S3-compatible storage.
```

- 移除“Obsidian”字样；插件名称与目录上下文已提供该信息；
- 共 151 字符，以句号结尾；
- 不以“This is a plugin”等禁用句式开头，不含表情；
- README 中仍保留自然的产品名称说明，社区校验限制的是 `manifest.json` 的 `description` 字段；
- 新增 `tests/community-manifest.test.ts`，对社区描述限制做自动回归。

## 验证记录

- 32 个测试文件、130 项测试通过；类型检查和生产构建通过。
- 本次没有修改运行时代码或同步协议，仅修正版本元数据与清单描述，并补充测试。
- 下一步需要在 Obsidian 社区提交流程中重新运行校验并确认该错误消失。

## 兼容性

- 无需重新配置同步源、凭据、同步库或数据。
