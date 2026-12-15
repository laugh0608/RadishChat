# LOCK-01 浏览器密钥存储探针

2026-12-01，在 Mac 上的临时 Debian 12 ARM64 容器运行 Chrome 158.0.8127.88 和 Playwright CLI 0.1.25。用 npm 的临时目录安装 `@matrix-org/matrix-sdk-crypto-wasm@19.0.1`，关闭安装脚本。包许可为 Apache-2.0，npm `dist.integrity` 为 `sha512-8KtzFk8xGxUGVVCAK4FWB1poOQoKLzy2Z98iudD7cbaciZ6UIkxivYgMA4/f2z3L0nVSAPiWaBp4mwWv2BBocQ==`。试验页面仅由容器内 `127.0.0.1` 提供，容器启动试验前已断开 Docker 网桥。用合成账号标识和测试口令，返回结果只保留比较结论和请求类型。[上游 npm 发行包](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm/v/19.0.1) · [上游初始化说明](https://matrix-org.github.io/matrix-sdk-crypto-wasm/classes/OlmMachine.html#initialize)

| 输入和操作 | 实测结果 |
| --- | --- |
| 浏览器模块调用 `initAsync()`，然后以合成账号和设备标识初始化有名称和口令的 `OlmMachine` 存储 | 回环页面处于安全上下文，WASM 加载成功，IndexedDB 可用，生成 Ed25519 和 Curve25519 公共设备密钥。发行包中的 WASM 文件为 7,955,688 字节。 |
| 关闭机器并刷新同源页面，用同一浏览器配置、账号、设备、存储名称与口令重新打开 | 公共设备密钥与初次创建相同。用错误口令打开同一存储被拒绝，随后用正确口令仍得到原设备密钥。 |
| 在隔离浏览器配置中使用相同的账号、设备标识、存储名称和口令 | 得到不同的设备密钥。相同的文字标识与口令未把原存储带入新配置。 |
| 初始化设备并用 `updateTrackedUsers` 跟踪一个合成对端，读取 `outgoingRequests` | SDK 产生 `KeysUpload` 和 `KeysQuery`。前者的设备公开数据与合成设备标识一致，后者包含跟踪的对端账号。请求仅在本地读出，服务端适配及消息收发留待下一轮。 |

复跑时，用临时 npm 目录安装同版本软件包，将 `index.mjs` 与其 `pkg/` 资源从回环页加载，给 `.wasm` 响应设置 `application/wasm`。先后用同一配置刷新和独立配置初始化，读取 `identityKeys` 的公钥比较是否一致。以错误口令与原口令依次打开同名存储，再读 `outgoingRequests`。清理试验容器、浏览器配置和 npm 临时目录。本轮通过的范围是浏览器加载与存储行为，端到端送达、设备验证和撤销另有验收条件。[首片草案与后续验收](../planning/lock-01-first-slice.md#下一轮隔离验收)
