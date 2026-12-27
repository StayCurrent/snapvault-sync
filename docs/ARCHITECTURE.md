# SnapVault Sync 架构与同步流程 / Architecture

![架构图 / Architecture](assets/architecture-zh.svg)

English diagram: [architecture-en.svg](assets/architecture-en.svg)

## 中文

### 一句話

**本机读明文、本机加解密、同步库只存密文。** SnapVault Sync 不提供账号服务器，也没有能看到你笔记的服务端。

### 三条边界

| 边界 | 内容 |
|---|---|
| 你的 Vault | 可读的 Markdown、Canvas、附件；`.obsidian` 等隐藏目录默认排除 |
| 中转仓库 | 本地绝对目录／已挂载 NAS，或 OSS Bucket＋Prefix；只存密文对象、加密 head、加密设备记录和恢复区密文 |
| 其他设备 | 必须拥有已授权设备记录，并持有由一次性码＋已有设备批准交付的随机数据密钥 |

### 可选配置同步（默认关闭）

默认忽略所有以 `.` 开头的路径。只有用户在对应同步源勾选“同步 Obsidian 配置文件（.obsidian）”后，扫描器才接受安全白名单：`.obsidian/*.json`（排除 `workspace*.json`、`types.json` 等）以及 `snippets/*.css`、`themes/` 的样式与静态资源、`icons/` 的 SVG/PNG。`.obsidian/plugins/` 下的插件代码和 data.json、缓存、密钥、脚本、嵌套隐藏目录始终不参与。同步计划会按开关过滤本地、远端与旧基线；关闭时远端配置条目和旧配置基线保持休眠，不触发删除或覆盖，重新开启后再做三方比较。写入事务仅在该开关启用时允许写入白名单配置路径。
### 本机同步范围与过滤（1.0.16）

每条同步先用本机过滤策略判定：文件类型（笔记、图片、PDF、Office、音频、视频、压缩包、其他）、单文件大小上限、文件名／相对路径规则。规则支持排除或仅包含；排除优先，包含规则非空时仅允许同时满足类型且命中包含规则的路径。隐藏内部路径与 `node_modules` 永远不可被覆盖。被过滤的远端条目继续保留在加密主清单中；本地旧基线保存为 `dormant`，重新纳入时不以旧基线推断删除，只有一侧存在时补齐，两侧都存在才进行三方比较。试算仅读取路径与大小元数据。
### 一次同步

1. **扫描**：桌面扫描本地目录；移动端通过 Vault 后端读取文件。
2. **预检**：按同步基线和远端清单比较哈希，得到上传、下载、删除、冲突计划。超过 50% 的大变更、删除、冲突会单独提示。
3. **确认**：打开“每次同步前确认”时展示预检和确认按钮。关闭后不弹任何窗口；状态区域显示内嵌进度，结果只显示右上角临时 Notice。
4. **加密**：文件用随机数据密钥通过 XChaCha20-Poly1305 加密；每个对象有随机 nonce 与认证标签。清单／设备记录／恢复记录也加密。
5. **传输**：本地/NAS 用文件系统；OSS 使用原生 REST＋签名；手机纯 Web 加密。并发任务受控，可取消。
6. **提交与回滚**：下载先写暂存，按事务应用并保留日志；最后发布新的加密主 head。同步前检查设备是否仍在授权列表。
7. **完成**：保存成功基线、历史和最后成功时间；实时进度短暂显示 100% 后回到空闲。失败保留原因并回滚到提交前状态。

### 冲突

两端都修改同一路径时，当前本地版本留在原路径，云端版本写入同目录的 `.sync-conflict-时间-设备` 副本。副本作为普通新文件参与同步。同步结果与状态区域都提供“处理冲突”；冲突中心直接扫描 Vault 适配器并合并本次结果路径，所以刚写入还没被 TFile 索引的副本也能立即看到。文本可比较合并；所有版本先进入恢复区，再删除／覆盖。

### 恢复区与历史

- 恢复区：保存被覆盖、删除、合并前的旧密文版本 7 天，可恢复原路径或另存；首次上传没有旧版本。
- 历史：只保存时间、策略、状态、数量，最多最近 30 条，不保存文件名／路径／内容。

### 添加设备：共用一套协议

OSS 与本地/NAS 都使用 `PairingStore`：读取／写入／列举／删除短时配对消息。OSS 用 REST 实现，本地用共享目录实现。

```text
已有设备生成 X25519 临时密钥与 6 位码（不写密码到仓库）
        ↓ 公钥/offer
新设备生成临时密钥，提交带 HMAC 验证标签的请求
        ↓
已有设备验证码校验 → 用户核对名称并允许
        ↓ 共享密钥 + XChaCha20 加密数据密钥
新设备保存密钥、取回数据密钥 → 消费会话 → 待激活登记
        ↓ 首次成功同步
成为正式已加入设备
```

一次性码 5 分钟有效、最多 3 次错误、成功一次失效。长期恢复码仅用于所有授权设备不可用的紧急恢复，经 Argon2id 派生包装密钥，不上传仓库。

### 撤销

1.x 为协作式软撤销：从授权列表删除记录（OSS 删除失败时写加密 `revokedAt` 标记）。设备在同步、移除操作、加载授权页或刷新设备列表时检查自身记录；一旦缺失立即进入“已移出同步库”页，只保留重新输入一次性码。其他设备下次读取列表时不再显示已吊销记录。强撤销与密钥轮换留待 2.0。

## English
### Local filters (1.0.16)

Each sync first applies local rules: file category, per-file size limit, and filename/path exclude or include-only rules. Exclusions win; include rules form a whitelist within enabled categories; hidden internals and node_modules can never be overridden. Filtered remote entries remain in the encrypted manifest and previous baselines stay dormant. Re-entering paths never propagate a deletion inferred from stale baseline: one-sided copies upload/download safely, while two-sided content uses the old baseline for three-way comparison. Live estimation reads metadata only.

### Optional configuration sync (off by default)

Hidden paths are ignored by default. After the user enables configuration sync for a source, only a safe subset is accepted: .obsidian/*.json core settings (excluding workspace*.json, 	ypes.json, caches), .obsidian/snippets/*.css, theme CSS/static assets under .obsidian/themes/, and SVG/PNG icons. Plugin code and data.json under .obsidian/plugins/, caches, secrets, scripts, nested hidden paths and executable files are always excluded. Local, remote and baseline entries are filtered per option; while off, prior remote config and the previous config baseline stay dormant without deletes or overwrites. The write transaction allows whitelisted config paths only when opted in.


**Plaintext stays on your device; encryption and decryption happen locally; the repository stores ciphertext only.** There is no SnapVault account server that can read your notes.

- **Source:** a desktop vault folder or mounted NAS, or an OSS bucket/prefix. Hidden paths such as `.obsidian`, `.git`, and `.trash` are excluded by default.
- **Scan → preview:** hashes are compared with the last baseline and remote manifest to plan uploads, downloads, deletions and conflicts. Large changes, deletes and conflicts are reported.
- **Review on or off:** with confirmation on, the preview explains every action. With it off, no preview, risk or result dialog opens; live Status progress stays visible and a transient Notice reports the outcome.
- **Encrypt → transport:** files use XChaCha20-Poly1305 with a random data key and fresh nonces. OSS uses native signed REST; local/NAS uses the filesystem. Mobile does the same cryptography in Web code.
- **Commit:** download into staging, apply through a journaled transaction, then publish the next encrypted main head after checking device authorization. Failures roll back.
- **Conflicts:** both local and remote versions are kept. A conflict copy is written as `.sync-conflict-<time>-<device>`. The result and Status area link to the conflict center, which reads the real adapter directory and the committed conflict paths, not only the possibly stale `vault.getFiles()` cache. Old versions enter Recovery before they are overwritten/removed.
- **Recovery/history:** encrypted old versions stay seven days and can be restored in place or as a copy. History stores counts and timestamps only.
- **Device pairing:** OSS and local/NAS share `PairingStore` and the X25519 + six-digit HMAC + encrypted-key-response protocol. Offers last five minutes, lock after three wrong codes, and succeed once. The device appears only after its first successful sync. Long recovery codes are emergency-only and Argon2id-wrapped.
- **Revocation (1.x):** cooperative. Encrypted device records are removed or marked `revokedAt`; devices recheck on sync, management operations and refresh, then switch to a reauthorization-only page. Strong revocation and key rotation are planned for 2.0.

The SnapVault family has two separate plugins: **SnapVault Backup** creates scheduled backup snapshots; **SnapVault Sync** keeps multiple devices consistent. They share a brand and can be used together, but have independent credentials, settings and encrypted repositories.
