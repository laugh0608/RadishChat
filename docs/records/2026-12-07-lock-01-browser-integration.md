# LOCK-01 浏览器重载、离线补拉与 WASM 交付验证

2026-12-07。基线为 `0ac2108`。在 macOS ARM64 用 Go `1.26.3`、Node `24.16.0`、Vite `8.3.8`、Chrome `158.0.8127.108`、Playwright CLI `0.1.25` 和 Matrix Rust Crypto WASM `19.0.1` 运行。复用首轮 Go/SQLite 投递探针，用两个合成账号、三个独立浏览器上下文验证加密路径。Go 通过原有页面与静态资源入口提供 Web 生产构建，额外的探针入口也由 Vite 打包。设备会话绑定、公开密钥目录和一次性密钥领取使用合成夹具。[Go 投递集成](2026-12-07-lock-01-delivery-integration.md) · [浏览器场景](../../testdata/lock-01-delivery/browser-scenario.js)

| 场景 | 实测结果 |
| --- | --- |
| 重载后恢复发送 | 浏览器本地保存的待发数据包含请求标识、双方清单版本、密文、信封和 SDK 请求标识。Go 提交后断开连接。Chrome 两次自动重放 POST，Go 均生成原确认，探针也断开这两次连接。页面重载后设备指纹与原请求 SHA-256 一致，显式原样重试返回 `200` 和原消息 ID。SQLite 最终为两次用户发送各保存一条密文和一份信封。 |
| SDK 恢复后仍有待发信封 | 用原 SDK 请求标识确认后，`shareRoomKey()` 再次返回一份相同标识、相同内容的密钥信封。探针丢弃旧的出站 Megolm 会话，下一条消息用新的会话密钥成功送达。恢复时额外调用一次 `shareRoomKey()` 检查和一次会话失效操作，新会话为下一条消息重新封装密钥。 |
| 离线与游标 | B1 在两次提交期间离线。重新上线后每页拉取一条。首条已导入且解密时中断，重载仍从游标 `0` 拉回首条，随后解密两条并逐条推进游标。第三次拉取为空，已处理标识各一份。B3 的账号会话有效，密钥队列读取返回 `403`。 |
| CSP、资源与回退 | 当前 Go 页面 CSP 阻止 WASM 编译，Chrome 报 `CompileError`。探针页的候选 CSP 只为 `script-src` 加入 `'wasm-unsafe-eval'`，允许初始化。两组仍拒绝 `new Function()`。WASM 同源返回 `application/wasm`，大小 `7,955,688` 字节，激活入口前没有请求该资源。阻断 WASM 请求后，候选页显示加载失败提示。现行 CSP 组经实际 React 界面正常发送普通私聊。 |

最终本机回环复跑的三个独立上下文，从点击入口到 SDK 初始化完成均用时 `28` 毫秒，设备存储开启单独进行。Vite 构建报告的探针模块约 `160.55 kB`，gzip 约 `27.20 kB`。WASM 的构建估算 gzip 约 `2.18 MB`。本机实测使用 Go 静态资源响应，代理压缩、慢网、其他浏览器以及实际 SAS 交互仍待产品验收。[以往双端 SAS 探针](2026-12-01-lock-01-interactive-device-verification.md) · [Go 页面和探针入口](../../internal/chat/lock01_browser_probe_test.go)

首片草案建议将 `m.room_key.withheld` 留作本地信任提示的输入。探针验证 SDK 将该事件指向 B3，B3 无法从加密队列取得密钥。向未确认设备传送该事件需要单独评审用途、可见元数据和授权。正式客户端还需定义恢复后校验 SDK 状态、换钥及多标签页并发的合同。[浏览器 SDK 适配](../../testdata/lock-01-delivery/browser-crypto.mjs) · [首片草案](../planning/lock-01-first-slice.md)

## 复跑

在已按 Web 锁文件恢复依赖、安装 Chrome 的环境，从仓库根目录执行。脚本在临时目录构建，并用回环 Go 服务和独立浏览器上下文运行。运行完成后清理测试数据库、浏览器会话、构建产物和额外 npm 依赖。本次 macOS 默认沙箱内的 Chrome 启动失败，浏览器实测在获准的本机执行环境完成。[复跑脚本](../../testdata/lock-01-delivery/run-browser-probe.sh)

```sh
bash testdata/lock-01-delivery/run-browser-probe.sh
```

本轮通过 Web 生产构建、Chrome 场景、Go 全量测试、首轮投递复验和仓库检查。接续以实际设备凭据、密钥目录、备份恢复合同和同源 Web 交付信任为首片评审输入。[当前状态](../status/current.md) · [架构与进度图](../architecture/architecture-map.html)
