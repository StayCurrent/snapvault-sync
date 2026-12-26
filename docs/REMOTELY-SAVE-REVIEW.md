# 与 Remotely Save V3 的同步策略对比

审阅日期：2026-12-25。依据仅为其公开文档，未把设计文档当作当前每个版本的完整行为证明：

- https://github.com/remotely-save/remotely-save/blob/master/README.md
- https://github.com/remotely-save/remotely-save/blob/master/docs/sync_algorithm/v3/design.md
- https://github.com/remotely-save/remotely-save/blob/master/docs/sync_algorithm/v3/intro.md

## 结论

不能宣称 SnapVault Sync 整体“更合理”。Remotely Save 经过大量真实用户与平台验证，覆盖的服务、移动端、自动同步和冲突形态远多于当前实现。SnapVault Sync 的合理之处是更保守的安全默认值；成熟度、兼容性和实际验证明显不足。

## Remotely Save V3 的强项

- 用本地当前、远端当前、上次成功同步历史推断变化，公开文档强调真正删除检测。
- 文档给出双向、仅上传、仅下载等决策矩阵，并讨论删除保护与警告阈值。
- 已支持移动端与多种存储服务，自动同步与保存时同步均有实际产品实现。
- 冲突有 newer/larger 等处理；更高级的合并或保留两份属于其 PRO 说明。简单 newer/larger 可能放弃另一版本，因此不能当作无损默认。
- 默认不同步点文件和配置目录；可选项与移动端大文件性能限制均有明确说明。

## SnapVault Sync 设计上更保守之处

- 默认双向，两端同时修改不自动比较时间或大小来选赢家，而是保留两份并生成冲突副本。
- 删除与修改冲突保留修改版，不传播删除。
- 每次同步预览上传/下载/删除/冲突；大规模已有文件变更追加确认。
- 冲突提供手动编辑合并界面；旧版本先进入共享加密恢复区 7 天。
- 同步库从第一版强制 E2EE，并用独立高熵同步码，不与普通笔记文件镜像混放。
- 与 SnapVault Backup 恢复点使用不同命名空间，职责分离。
- 文件内容以不可变密文对象保存，共享 head 作为提交点；失败前本地事务回滚。

## Remotely Save 中值得借鉴、SnapVault Sync 尚缺少的

- 真正删除检测的完整跨设备场景矩阵、仅上传/仅下载增量模式的长期实机验证。
- 删除保护和阈值可由成熟产品配置验证；我们的 50% 告警目前只有纯规划测试。
- 大规模文件同步、移动端性能、skip large files 等现实约束。
- 多服务适配经验。我们不计划短期追其数量，先把 OSS 与移动端做稳。
- 自动同步目前不做；移动端只在应用打开时运行是现实限制，未来即使加入也不能承诺后台。

## 接下来必须补的验证

1. 用统一状态矩阵覆盖 local/remote 的 unchanged/modified/deleted/created 全部组合和首次同步。
2. 多设备离线、重复同步、崩溃恢复和同时提交压力测试；OSS 主 head 需要 ETag/条件提交防并发。
3. 明确墓碑清理与长期离线设备回归策略，避免无限增长或复活已删除文件。
4. 移动端大文件与内存预算、取消后暂存清理、真实 OSS 账号测试。
5. 不把“更保守”宣传为“不会丢数据”；数据安全结论只能由故障注入和实机测试支持。
