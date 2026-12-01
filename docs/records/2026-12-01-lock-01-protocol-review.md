# LOCK-01 协议选型评审

2026-12-01。评审基线为 `a71869d`。**建议将 Matrix Rust Crypto WASM 的 Olm/Megolm 路径作为首个集成验证候选。** 浏览器侧用 SDK 处理密码状态，RadishChat 保有账号、成员关系、投递和 SQLite 运维。Synapse 继续用作参考服务。进入产品实施前，先用真实 SDK 验证版本校验、密文和定向密钥信封能否在现有授权模型下原子提交，并完成 Web 交付与恢复评审。[首片草案](../planning/lock-01-first-slice.md) · [产品与部署边界](../adr/0001-product-boundary.md)

| 路径 | 评审结果 |
| --- | --- |
| Matrix WASM 与 RadishChat Go/SQLite 适配 | 同版本 SDK 已验证浏览器密钥存储、SAS 双方确认、离线补拉、撤销后换钥和加密备份恢复。Go/SQLite 需承担设备目录、投递资格、定向队列、增量同步和版本门禁，待做端到端集成。此路径优先验证。[浏览器探针](2026-12-01-lock-01-web-crypto-probe.md) · [交互式确认探针](2026-12-01-lock-01-interactive-device-verification.md) · [恢复探针](2026-12-01-lock-01-device-recovery-probe.md) |
| 将 Synapse 随产品部署 | 已有参考实现可处理设备、同步与备份。接入会增加进程和独立账库，并需协调账号映射、会话撤权和备份恢复。实测撤销后 Synapse 仍接收撤销前准备的旧密文，产品的版本门禁及投递原子性仍需设计。综合当前单实例运维范围，保留 Synapse 作对照。[撤销交错对照](2026-12-01-lock-01-encrypted-delivery-probe.md) |
| libsignal | 官方 npm 包使用原生绑定，上游将 Signal 以外的使用列为不受支持，并采用 AGPLv3。再次评审前需要明确 Web 集成和分发约束。本轮依据为上游材料。[上游说明](https://github.com/signalapp/libsignal) |
| MLS 与 OpenMLS | 标准有成员更新和组密钥语义，上游可构建 WASM，列为 CI 构建而未常规测试的平台。客户端身份核验、投递服务和恢复仍需应用设计。保留为后续对照，本轮依据为规范和上游材料。[MLS 标准](https://www.rfc-editor.org/rfc/rfc9420.html) · [OpenMLS 上游说明](https://github.com/openmls/openmls) |

## 与现有实现的衔接

| 边界 | 可沿用的入口和需要补齐的工作 |
| --- | --- |
| Go 账号与设备凭据 | 会话查询和写事务已复核账号状态与 Cookie，房间访问已有成员检查。设备登记须把稳定的实例内身份、设备公钥和凭据绑定到同一账号，并在每次加密读写时校验设备资格。原有账号会话授权继续用于普通聊天，登录成功后新设备仍待客户端确认。SDK 接受的用户、房间和设备标识与 RadishChat 标识的映射须在迁移和恢复后保持稳定。[Go 账号事务](../../internal/chat/auth.go) · [成员授权](../../internal/chat/rooms.go) |
| SQLite 密文与定向队列 | 现有 `rooms.kind` 只有普通私聊与群组，普通私聊对参与账号唯一，`messages.body` 经 Markdown 路径读写。需独立表示加密私聊和密文，保留普通会话的现有历史与接口。复用单连接事务和发送确认判据，按房间与发送设备处理重试，原子提交双方清单版本校验、密文和目标设备信封。旧版库升级后复验普通聊天、Bot、举报与受控导出边界。[当前 SQLite 架构](../../internal/chat/store.go) · [投递事务草案](../planning/lock-01-first-slice.md#delivery-transaction) · [SQLite 事务探针](2026-12-01-lock-01-sqlite-transaction-probe.md) |
| REST/SSE 与密钥同步 | SSE 已提供账号更新提示，普通历史用消息 ID 分页。需要原子领取一次性密钥、维护备用密钥状态和设备清单变化，按设备提供可补拉的信封与游标。客户端成功导入后才推进游标，断线或重启后可重复读取同一批次。SSE 仍作为提示来源，受保护的数据通过授权读取接口取回。[现有 SSE](../../internal/chat/events.go) · [现有 Web 接口类型](../../web/src/api.ts) · [SDK 同步输入](https://matrix-org.github.io/matrix-sdk-crypto-wasm/classes/OlmMachine.html#receiveSyncChanges) |
| Web 信任与发送恢复 | 普通发送会在 `sessionStorage` 保存明文草稿和请求标识。加密私聊的首个集成验证应冻结密文、目标信封和受检版本为一个待发请求，传输确认丢失时重放同一份。渲染、错误和通知需保留安全类型，解密明文留在受信任的客户端。评审同源脚本的交付信任、CSP 和 WASM 延迟加载，明确可信代码执行假设下可承诺的隐私范围。[草稿实现](../../web/src/drafts.ts) · [Web 隐私边界](../planning/lock-01-first-slice.md#首个场景与可见范围) |
| 密钥备份与实例运维 | 现有实例快照保留数据并清理部分凭据。加密备份另需账号内版本、公开备份材料、受保护的上传下载及密钥生命周期。独立恢复材料由用户控制，服务端保存加密信封。产品启用前需验证实例快照恢复后设备撤权、备份版本与待投递队列的状态，对落后的状态明确重新授权和同步方式。[实例快照恢复](../../deploy/README.md#sqlite-backup-restore) · [设备恢复实测](2026-12-01-lock-01-device-recovery-probe.md) |

## 两项集成前复核

**客户端可以在确认前准备密文。** 使用 Node `24.21.0`、Matrix Crypto WASM `19.0.1` 和内存中的两个合成设备，运行三次。`shareRoomKey()` 生成待确认的定向密钥信封后，`encryptRoomEvent()` 可生成密文。此时 `outgoingRequests()` 未列出该信封，重复调用 `shareRoomKey()` 可取得同一待确认请求及内容。收到模拟提交确认并调用 `markRequestAsSent()` 后，重复共享不再返回该请求。接收端拿到原信封后可以解密。本轮覆盖单进程内的 SDK 行为，浏览器重载和 SQLite 写事务仍需联调。[复核脚本](../../testdata/lock-01-delivery/prepare-probe.cjs) · [SDK 加密调用顺序](https://matrix-org.github.io/matrix-sdk-crypto-wasm/classes/OlmMachine.html#encryptRoomEvent)

**现行 CSP 阻止 WASM 初始化。** 隔离 Chromium `156.0.8078.114` 用两个独立上下文访问同源回环页。两页都用 `<script type="module">` 加载同一发行包，从 Go 源码读取当前页面 CSP 给第一组，第二组只在 `script-src 'self'` 中添加 `'wasm-unsafe-eval'`。第一组报 `CompileError`，第二组成功初始化 SDK 和 IndexedDB，两个页面调用 `new Function()` 都报 `EvalError`。复验需将资源以 `application/wasm` 同源提供，逐组运行 `initAsync()` 和 `OlmMachine.initialize()`。生产资源的 CSP、构建与 HTTP 交付仍需验收。[当前 CSP](../../internal/chat/server.go) · [CSP `script-src` 规则](https://www.w3.org/TR/CSP3/#script-src)

发行包的 `index.mjs`、`matrix_sdk_crypto_wasm_bg.js` 与 `matrix_sdk_crypto_wasm_bg.wasm` 合计 8,419,900 字节。逐文件用 Node `zlib` 压缩后求和，gzip 9 为 2,221,468 字节，Brotli 11 为 1,529,019 字节。该结果用于安排独立加载入口，生产代理的压缩、缓存和目标浏览器冷启动耗时仍需实测。[锁定发行包](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm/v/19.0.1) · [现有 Web 镜像构建](../../Dockerfile)

复跑确认前准备验证时，在临时 npm 目录安装相同版本并禁用安装脚本，从仓库根目录执行。临时 npm 目录和测试环境随验证清理。

```sh
probe_dir=$(mktemp -d)
npm install --prefix "$probe_dir" --ignore-scripts --no-save --no-audit --no-fund @matrix-org/matrix-sdk-crypto-wasm@19.0.1
NODE_PATH="$probe_dir/node_modules" node testdata/lock-01-delivery/prepare-probe.cjs
```

<a id="integration-gate"></a>

## 首个集成验证与实施条件

在隔离 Go/SQLite 环境运行现有账号会话校验，用两个合成账号和三个独立浏览器配置验证。首轮贯穿最小加密收发与资源交付，以本地样本覆盖以下判据。

1. 使用账号会话、发送设备和房间成员关系进行授权。客户端持久化同一份待发请求，服务端在一个写事务检查双方清单版本并提交密文和信封，提交成功后才标记信封已发送。离线的可信设备补拉后可解密，登录但未确认的设备得不到密钥。
2. 固定撤销先提交和发送先提交的顺序。前者拒绝旧待发请求，客户端刷新设备并换钥后发送。后者移除被撤销设备的待投递信封，仍有权的发送设备原样重试可取回原确认。浏览器重载后能重用冻结的待发请求。注入中途故障时数据库无部分写入，重复补拉不得遗漏密钥或产生重复用户消息。
3. 使用实际 Go 页面与应用构建产物复核同源资源、CSP、目标浏览器失败路径及回退界面。未启用加密功能时沿用现有普通会话主路径。汇总冷启动、两账号间重新核验与日常更新成本。

若 SDK 调用顺序、重放结果或实际 Web 构建无法满足这些判据，先记录可复现失败并回到选型。进入产品实现前，还要确定备份恢复的运维合同、可信 Web 交付假设与对应用户文案。首片范围以实例内加密私聊为限，P2 受邀内测按其独立出口推进。[整体规划](../planning/project-plan.md#里程碑与阶段出口) · [首片验收](../planning/lock-01-first-slice.md#下一轮隔离验收)
