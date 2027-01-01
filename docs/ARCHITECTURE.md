# SnapVault Sync 架构与同步流程 / Architecture

![架构图 / Architecture](assets/architecture-zh.svg)

English diagram: [architecture-en.svg](assets/architecture-en.svg)

## 中文

### 一句話

**本机读明文、本机加解密、同步库只存密文。** SnapVault Sync 不提供账号服务器，也没有能看到你笔记的服务端。

### 单文件运行时与社区更新（1.0.32）

桌面与移动共用一个 `main.js`，桌面实现在构建时打成其中的内部惰性模块，只有 `Platform.isDesktopApp` 分支会初始化它；移动端加载时不会请求 `node:*` 模块。构建时写入桌面运行时版本，启动时与 plugin manifest 版本核对，不一致会明确报错并提示重新安装。Obsidian 社区插件安装与更新只下载 `main.js`、`manifest.json`、`styles.css`，因此发布包不再包含或读取独立的 `desktop.js`；旧安装目录中遗留的 `desktop.js` 会被忽略。

### 三条边界

| 边界 | 内容 |
|---|---|
| 你的 Vault | 可读的 Markdown、Canvas、附件；`.obsidian` 等隐藏目录默认排除 |
| 中转仓库 | 本地绝对目录／已挂载 NAS，或云端对象存储（OSS／S3 Bucket＋Prefix）；只存密文对象、加密 head、加密设备记录和恢复区密文 |
| 其他设备 | 必须拥有已授权设备记录，并持有由一次性码＋已有设备批准交付的随机数据密钥 |

### 可选配置同步（默认关闭）

默认忽略所有以 `.` 开头的路径。只有用户在对应同步源勾选“同步 Obsidian 配置文件（.obsidian）”后，扫描器才接受安全白名单：`.obsidian/*.json`（排除 `workspace*.json`、`types.json` 等）以及 `snippets/*.css`、`themes/` 的样式与静态资源、`icons/` 的 SVG/PNG。`.obsidian/plugins/` 下的插件代码和 data.json、缓存、密钥、脚本、嵌套隐藏目录始终不参与。同步计划会按开关过滤本地、远端与旧基线；关闭时远端配置条目和旧配置基线保持休眠，不触发删除或覆盖，重新开启后再做三方比较。写入事务仅在该开关启用时允许写入白名单配置路径。
### 本机同步范围与过滤（1.0.16）

每条同步先用本机过滤策略判定：文件类型（笔记、图片、PDF、Office、音频、视频、压缩包、其他）、单文件大小上限、文件名／相对路径规则。规则支持排除或仅包含；排除优先，包含规则非空时仅允许同时满足类型且命中包含规则的路径。隐藏内部路径与 `node_modules` 永远不可被覆盖。被过滤的远端条目继续保留在加密主清单中；本地旧基线保存为 `dormant`，重新纳入时不以旧基线推断删除，只有一侧存在时补齐，两侧都存在才进行三方比较。试算仅读取路径与大小元数据。

### 云端对象存储：OSS 与 S3 独立来源（1.0.19–1.0.20）

桌面同步源为 **本地 / NAS**、**阿里云 OSS**、**S3 兼容存储** 三个独立选项；移动端在 OSS 与 S3 之间选择。OSS 与 S3 各自使用独立密钥槽、连接状态、恢复码、数据密钥和同步基线，可同时保留，切换活动来源只改变显示与同步目标。首台设备创建库时两个云端来源互不共享密钥。OSS 使用原生 REST V1 签名，S3 使用纯 Web AWS Signature V4。S3 配置包含 Region、Bucket、Prefix、自定义 HTTPS Endpoint（AWS 可用默认区域地址）、AccessKey ID、Secret Access Key、可选 Session Token 与路径／虚拟主机寻址开关。两者共用同一个 `ObjectStoreClient` 接口、加密仓库、恢复区、设备记录和一次性配对协议。S3 条件写使用标准 If-Match／If-None-Match，列举使用 ListObjectsV2 分页；取消信号沿现有网络请求传播。旧 OSS 连接缺少 provider 时继续按 OSS 处理；1.0.18 候选曾把 S3 存在旧共享云端槽中，1.0.19 会将该状态一次性迁移到 S3 独立密钥槽。1.0.20 修正 OSS 列举的 Bucket 级寻址与 V1 签名：`ListObjectsV2` 与联通检测请求根路径 `/`，签名资源为 `/bucket/`，库 Prefix 只作为 `prefix` 查询参数；单对象读写仍将 Prefix 纳入 URL 路径和签名资源。

### 大文件分块、重试与暂存（1.0.28）

大文件分块是显式启用、默认关闭的 `largeFileChunking`。启用后，新上传且超过 2 MiB 的文件按 1 MiB 块写入 `blobs/` 容器与 `chunks/<sessionId>/`；旧整文件 `objects/` 继续可读。旧版客户端不能读取新分块文件，关闭开关只让新上传回到旧格式，不转换已有文件。容器与块的格式、身份和摘要都校验；块大小、块数、顺序与明文哈希不合法时拒绝返回部分内容。

上传会话和本地检查点最长保留 7 天。每块成功后记录非秘密检查点；重试前核对会话身份、文件布局，并确认已完成块仍存在。缺失或不匹配时安全创建新会话重传。下载按块校验与请求重试，但不在应用重启后从已完成块续传。恢复区 v2 将小元数据与加密块分开，列表不读取完整大文件。执行器使用受控滑动窗口下载普通文件（桌面 4、移动 2），大文件在文件层一次一个，分块文件内部最多并行读取 4 块，因此既恢复网络并发也不整库预取明文。Base64 使用安全大小的二进制分块批量转换，避免逐字节拼接；但源文件读取、移动端 Vault 读取、本地事务备份与恢复副本仍可能整文件驻留内存。

云端请求仅对暂时网络错误、408／425／429／5xx 等进行有界指数退避、抖动、Retry-After 与取消；认证、权限、冲突、条件写和完整性错误不重试。S3 主 head 条件写失败不会降级为无条件覆盖。阿里云 OSS 的 PutObject 不支持标准 If-Match／If-None-Match；客户端仅在确认这个 `NotImplemented` 响应后缓存能力，使用兼容提交，并由仓库在写入前核对代次和前序摘要、写入后回读核实本次清单。该兼容路径不能为多台设备同时提交同一个 OSS 库提供原子互斥，应避免同时触发；需要严格条件写时使用 S3。事务先把本地改动写入 `committing` 意图，再发布 head；结果不明时保留本地改动和日志并核对远端，只有确认旧 head 才回滚。清理缓存前先校验引用容器、上传会话与恢复区元数据；主清单引用对象缺失或元数据损坏时停止删除，防止部分清理。

### 一次同步

1. **扫描**：桌面扫描本地目录；移动端通过 Vault 后端读取文件。
2. **预检**：按同步基线和远端清单比较哈希，得到上传、下载、删除、冲突计划。超过 50% 的大变更、删除、冲突会单独提示。
3. **确认**：打开“每次同步前确认”时展示预检和确认按钮。关闭后，普通安全双向同步直接执行；单向覆盖、删除、冲突或大比例变化仍展示风险确认。直接同步的结果只显示临时 Notice，状态区域保留进度。
4. **加密**：文件用随机数据密钥通过 XChaCha20-Poly1305 加密；每个对象有随机 nonce 与认证标签。清单／设备记录／恢复记录也加密。
5. **传输**：本地/NAS 用文件系统；OSS 使用原生 REST＋V1 签名；S3 使用 AWS SigV4；手机纯 Web 加密与签名。并发任务受控，可取消。
6. **提交与回滚**：下载先写暂存，按事务应用并保留日志；进入提交意图后清空网络取消信号并发布新的加密主 head。提交前检查设备仍在授权列表。声明成功前先核实远端 head；确认未提交才回滚，结果不明则保留本地改动与日志并报告不确定。
7. **完成**：核实提交后保存成功基线、历史和最后成功时间，以及清单代次与对象存储返回的 VersionId（如果有）。失败保留原因并回滚到已确认的提交前状态。

### 冲突

两端都修改同一路径时，当前本地版本留在原路径，云端版本写入同目录的 `.sync-conflict-时间-设备` 副本。副本作为普通新文件参与同步。桌面本地/NAS、桌面 OSS/S3 与移动端共用同一个完整冲突中心，直接扫描 Vault 适配器并合并本次结果路径，所以刚写入还没被 TFile 索引的副本也能立即看到。文本可比较合并，并在本机有经过校验的同步基底、两侧为有效 UTF-8 且修改行不重叠时保守自动三方合并；有歧义仍生成或保留冲突副本。附件也可选择本地／远端或保留两份；所有旧版本先进入恢复区，再删除／覆盖。

### 恢复区与历史

- 恢复区：保存被覆盖、删除、合并前的旧密文版本 7 天，可恢复原路径或另存；首次上传没有旧版本。
- 历史：只保存时间、策略、状态、数量，最多最近 30 条，不保存文件名／路径／内容。

### 添加设备：共用一套协议

OSS、S3 与本地/NAS 都使用 `PairingStore`：读取／写入／列举／删除短时配对消息。OSS/S3 通过对象存储客户端实现，本地用共享目录实现。连接分享链接只带非秘密连接信息与短时码，S3 链接额外带存储类型和寻址方式，不包含任何密钥或 Session Token。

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

1.x 为协作式软撤销：从授权列表删除记录（云端对象存储删除失败时写加密 `revokedAt` 标记）。设备在同步、移除操作、加载授权页或刷新设备列表时检查自身记录；一旦缺失立即进入“已移出同步库”页，只保留重新输入一次性码。其他设备下次读取列表时不再显示已吊销记录。强撤销与密钥轮换留待 2.0。

## English
### Local filters (1.0.16)

Each sync first applies local rules: file category, per-file size limit, and filename/path exclude or include-only rules. Exclusions win; include rules form a whitelist within enabled categories; hidden internals and node_modules can never be overridden. Filtered remote entries remain in the encrypted manifest and previous baselines stay dormant. Re-entering paths never propagate a deletion inferred from stale baseline: one-sided copies upload/download safely, while two-sided content uses the old baseline for three-way comparison. Live estimation reads metadata only.

### Cloud object storage: independent OSS and S3 sources (1.0.19–1.0.20)

Desktop sync sources are **Local / NAS**, **Alibaba Cloud OSS** and **S3-compatible storage**; mobile lets the user choose OSS or S3. OSS and S3 each have separate secret slots, connection state, recovery-code state, data keys and sync baselines. Both may remain configured, and changing the active source only changes the displayed target. OSS uses native REST V1 signatures and S3 uses pure-Web AWS Signature V4. S3 accepts Region, Bucket, Prefix, a custom HTTPS endpoint (AWS may use the regional default), AccessKey ID, Secret Access Key, optional Session Token and a path-style/virtual-hosted toggle. Both providers share the `ObjectStoreClient` contract, encrypted repository, Recovery, device records and one-time pairing. Conditional writes use standard If-Match / If-None-Match, listing uses ListObjectsV2 pagination, and abort signals propagate through the existing transport. Legacy OSS state without a provider remains OSS; the 1.0.18 release candidate briefly stored S3 in the shared cloud slot, and 1.0.19 migrates that state once into dedicated S3 secret slots. 1.0.20 fixes OSS bucket-level listing and V1 signing: ListObjectsV2 and access probes use the bucket root `/` and sign `/bucket/`, while the library Prefix is only a `prefix` query parameter. Single-object reads and writes still include the Prefix in the request path and signed resource.

### Large-file chunking, retries and staging (1.0.28)

Large-file chunking is an explicit, default-off `largeFileChunking` option. When enabled, newly uploaded files over 2 MiB use 1 MiB encrypted blocks under `chunks/<sessionId>/` plus an encrypted container under `blobs/`; legacy whole-file objects under `objects/` remain readable. Older clients cannot read newly chunked files. Disabling or upgrading does not convert existing chunked files, and disabling only returns new uploads to the legacy format. Formats, identities, block count/order, sizes, encrypted digests and plaintext hashes are validated; corrupt or missing blocks never return partial plaintext.

Upload sessions and local checkpoints last up to seven days. Each completed block updates non-secret checkpoint metadata. Before resuming, the repository validates the session identity and layout and confirms completed blocks still exist; missing or mismatched state restarts safely. Downloads validate and retry per block but do not resume completed blocks after an app restart. Recovery v2 separates small metadata from encrypted blocks, so listing does not download whole large items. Executors download ordinary files through a bounded sliding window (4 on desktop, 2 on mobile), large files one at a time across files, and up to 4 blocks concurrently within a chunked file. This restores network concurrency without whole-vault plaintext prefetch. Base64 uses safe-sized binary chunks instead of per-byte string concatenation; source reads, mobile Vault reads, local transaction backups and recovery copies may still hold whole files in memory.

Cloud retries apply bounded exponential backoff, jitter, Retry-After and cancellation only to transient network, timeout, rate-limit and server failures. Authentication, permission, conflict, failed conditional writes and integrity errors are not retried. S3 conditional main-head writes never fall back to unconditional overwrite. Alibaba Cloud OSS PutObject does not support standard If-Match / If-None-Match; only after confirming that exact `NotImplemented` response does the client cache the capability and use a compatibility write, with the repository checking generation/previousDigest first and reading the head back afterward. This compatibility path cannot provide atomic mutual exclusion for several devices committing to one OSS library simultaneously; avoid concurrent triggers and use S3 when strict conditional writes are required. Transactions persist a `committing` intent before publishing; an unknown outcome keeps local changes and the journal, verifies the remote head, and rolls back only after confirming the old head. Cleanup validates referenced containers, sessions and Recovery metadata before deleting; a missing head-referenced object or damaged record stops cleanup rather than deleting other staged data.

### Mobile conflict entry and unified home refresh (1.0.28 follow-up)

OSS/S3 controllers render inside the unified cloud home. A sync started there previously refreshed only the controller's standalone container, which is disconnected in host mode. Conflict copies downloaded from another device were treated as ordinary new files, so the current-sync conflict count stayed zero and the Status card with **Resolve conflicts** was never re-rendered. Sync completion now refreshes the visible host container. The conflict center scans real adapter files, then archives and removes/merges through the mobile backend; local/remote/merge actions are covered against a memory mobile adapter.

### Desktop local/NAS conflict center (1.0.28 follow-up)

Desktop local/NAS previously opened a text-only merge list built from `vault.getFiles()`. The filesystem transaction writes conflict copies directly, so the TFile index could lag, and binary conflicts had no version or keep-both actions. The local/NAS plugin now opens the same full conflict center as cloud and mobile, scans the Vault adapter recursively, and implements list/read/local/remote/merge/keep with Recovery archives. Writes use Vault's text or binary modify API when a TFile is indexed, with adapter fallback when it is not. The Status card, configuration row and sync result all open this center; the old text-only merge modal is removed.

### Disconnect confirmation, resumable downloads and automatic merge (1.0.29)

**Disconnect confirmation.** Desktop local/NAS, desktop OSS/S3 and mobile OSS/S3 all open one confirmation dialog before clearing a connection. It shows the non-secret source and target, the local state that will be cleared, and the code/authorized-device requirement for rejoining. Cancel, close, overlay dismissal and Esc do nothing; confirmation is refused while sync is preparing or running. Cloud/shared-repository ciphertext and other configured sources are untouched.

**Download resume and lower memory.** Only the opt-in chunked format supports resumable downloads. Each decrypted chunk is validated and saved under the local hidden `.snapvault-sync-local/download-parts/<objectDigest>/<fileHash>/` area with metadata; parts expire after seven days. A later sync or restarted app validates existing parts and downloads only missing chunks. The full hash is still verified before a file is applied, and successful commits clear that object's cache. The cache never enters sync payloads. Local transactions write downloaded data into a hidden preload, move it into journal staging and apply with a synced rename (atomic rewrite fallback if the destination cannot be replaced); mobile transactions use hidden preload/staged files and no longer keep all downloaded files in memory. Upload source reads, mobile final writes/backups and Recovery copies can still hold one whole file, so this is not full streaming and does not guarantee mobile peak memory.

**Automatic three-way merge.** Successful syncs cache mergeable `.md`/`.canvas` bases only on the local device in a hash-addressed hidden area, pruned to current manifest hashes. Execution attempts auto-merge only when both sides modified the path, a verified base exists, both inputs are valid UTF-8, and line changes do not overlap. The merged bytes become the new local/remote version without a conflict copy; both prior versions enter Recovery first. Overlaps, ambiguous insertions, binary/invalid text, >2 MiB or >2000 lines, over-complex diffs and missing/corrupt bases fall back to the manual conflict center. Preview is metadata-only and may still display a conflict before execution resolves it automatically.

### Optional configuration sync (off by default)

Hidden paths are ignored by default. After the user enables configuration sync for a source, only a safe subset is accepted: .obsidian/*.json core settings (excluding workspace*.json, 	ypes.json, caches), .obsidian/snippets/*.css, theme CSS/static assets under .obsidian/themes/, and SVG/PNG icons. Plugin code and data.json under .obsidian/plugins/, caches, secrets, scripts, nested hidden paths and executable files are always excluded. Local, remote and baseline entries are filtered per option; while off, prior remote config and the previous config baseline stay dormant without deletes or overwrites. The write transaction allows whitelisted config paths only when opted in.


**Plaintext stays on your device; encryption and decryption happen locally; the repository stores ciphertext only.** There is no SnapVault account server that can read your notes.

- **Source:** a desktop vault folder or mounted NAS, or an OSS/S3 bucket and prefix. Hidden paths such as `.obsidian`, `.git`, and `.trash` are excluded by default.
- **Scan → preview:** hashes are compared with the last baseline and remote manifest to plan uploads, downloads, deletions and conflicts. Large changes, deletes and conflicts are reported.
- **Review on or off:** with confirmation on, the preview explains every action. With it off, ordinary safe bidirectional syncs run directly; one-way overwrite, deletions, conflicts and large changes still show a risk confirmation. Direct syncs use Status progress and a transient Notice instead of a result dialog.
- **Encrypt → transport:** files use XChaCha20-Poly1305 with a random data key and fresh nonces. OSS uses native signed REST, S3 uses AWS SigV4, local/NAS uses the filesystem, and mobile does the same cryptography and signing in Web code.
- **Commit:** download into staging, apply through a journaled transaction, then enter a persisted commit intent and publish the next encrypted main head after checking device authorization. Before claiming success, verify the remote head. Roll back only after confirming non-commit; an unknown outcome preserves applied local changes and the journal and reports uncertainty.
- **Conflicts:** both local and remote versions are kept. A conflict copy is written as `.sync-conflict-<time>-<device>`. The result and Status area link to the conflict center, which reads the real adapter directory and the committed conflict paths, not only the possibly stale `vault.getFiles()` cache. Old versions enter Recovery before they are overwritten/removed.
- **Recovery/history:** encrypted old versions stay seven days and can be restored in place or as a copy. History stores counts and timestamps only.
- **Device pairing:** OSS, S3 and local/NAS share `PairingStore` and the X25519 + six-digit HMAC + encrypted-key-response protocol. Offers last five minutes, lock after three wrong codes, and succeed once. The device appears only after its first successful sync. Long recovery codes are emergency-only and Argon2id-wrapped.
- **Revocation (1.x):** cooperative. Encrypted device records are removed or marked `revokedAt`; devices recheck on sync, management operations and refresh, then switch to a reauthorization-only page. Strong revocation and key rotation are planned for 2.0.

The SnapVault family has two separate plugins: **SnapVault Backup** creates scheduled backup snapshots; **SnapVault Sync** keeps multiple devices consistent. They share a brand and can be used together, but have independent credentials, settings and encrypted repositories.

### Card geometry and sync latency (1.0.30)

**Card geometry.** Obsidian 1.11 styles each `.setting-item` as its own rounded card. The configuration zone is now a transparent stack instead of a second bordered card. Each setting item has one border, radius and inset; sync zones and the device card clip overflowing content. In narrow layouts, full-width action buttons remain inside the item padding, so their rounded controls cannot cross the card border.

**Manifest generation.** The Status card generation applies only to publishable main-manifest content. Executors canonicalize entries and compare them plus tombstones (deletedAt, deviceId, hash) against the head; generation, writer and timestamp metadata are not content changes. A new head is written and the generation increased only when an entry/tombstone actually changes, or when a missing head is first initialized as generation 1. Preview-only, no-change, download-only and remote-deletion-application syncs keep the same head and generation. Applying an existing remote tombstone preserves its original metadata. No-publish syncs still run the authorization guard, local transaction, baseline/history/success updates and device presence refresh; the mobile result keeps the existing head object VersionId. Actual content changes retain previousDigest checks and conditional writes.

**Key reuse.** A code-based connection that successfully derives its data key stores it in Obsidian SecretStorage (one-time paired devices already used this storage). Previews, executions and device checks reuse that key instead of running Argon2id again. Desktop local/NAS unlock likewise prefers its stored key. KDF parameters, recovery-code handling and wrapped-key formats are unchanged.

**Metadata scan index.** A local index records path, size, mtime, ctime and content hash. A scan reuses a hash only when every metadata value still matches; otherwise it reads and hashes the file. Preview and execution share the index; mobile plus desktop OSS/S3 persist it per provider/vault and desktop local/NAS now persists it per library in `localStorage`. The index has no file content and never enters a sync payload. Successful local writes, deletes and conflict copies invalidate their paths; corrupt entries and missing metadata cause a normal read. Disconnecting the device removes the active library's index. Directory existence still comes from authoritative Vault adapter enumeration, so new/deleted paths and hidden-path rules do not depend on the in-memory index. For existing ordinary files, metadata comes from Obsidian's in-memory file index instead of one adapter.stat/fs.stat per file; missing/invalid entries and the opt-in safe `.obsidian` subset fall back to authoritative stat. Directory enumeration uses at most 8 concurrent folder listings, fallback metadata checks run in batches of 8, small cache-miss files hash up to 4 concurrently, and large files stay sequential to bound memory. Independent local scanning, head reads and recovery maintenance overlap in preview and execution. Preview and execution sort results by a stable path order. Desktop local/NAS uses the same bounded folder/metadata/small-file-hash scheduling as the cloud scanner. Its upload still performs the repository digest check against the scan hash, so a file changed after scanning is rejected.

**Authorization reads.** OSS/S3 authorization now fetches only the current device record by id instead of listing and decrypting the whole device directory. Preview authorization runs alongside the read-only scan and head read. A successful check is reused for up to two minutes when execution starts; the commit guard always fetches a fresh device record immediately before publishing. No device-authorization polling runs during the transfer. Post-commit presence refresh reuses the device record obtained by the guard.

**Parallel transfers and recovery.** After the explicit chunk format is enabled, independent chunk uploads default to four concurrent requests (configurable 1–8); checkpoint saves are serialized and a failed batch waits for in-flight peers while preserving completed chunks for resume. Recovery lists legacy and v2 prefixes concurrently, decrypts metadata in batches and removes expired items in bounded batches. The mobile upload task passes its verified SHA-256 into `putBlob`, avoiding a second full-file hash pass. Legacy whole-file uploads and the chunk container format are unchanged.

**Deletion recovery.** Deletion actions still write a seven-day recovery copy before local removal or tombstone publication. Both executors now run those recovery writes as a bounded pre-phase using `TransferScheduler` (desktop starts at four, mobile at two, within platform caps; any batch containing a large file stays sequential across files). Local deletes and tombstones are applied only after every recovery write succeeds, so a failed backup cannot publish a deletion. The v2 recovery store uploads independent chunks with the configured chunk-upload bound (default four, 1–8) for OSS/S3 and local/NAS repositories; cloud chunk deletion caps at four concurrent requests. A separate `recovering` progress phase reports item and byte counts. The manifest, tombstone and recovery formats continue to use the existing backward-compatible containers. Logical deletion remains a new main head with tombstones, not an immediate per-file cloud DELETE, so unreferenced ciphertext may remain until explicit cleanup.

**Merge-base warmup.** Successful syncs refresh missing local text bases in bounded batches (32 files / 4 MiB); remaining files continue on later syncs. Existing bases are reused, and files without a base continue to fall back to manual conflict handling.
