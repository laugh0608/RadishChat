# LOCK-02 独立会话、到期批次与混合备份探针

2026-12-11。基线 `3c9f880`。单台 Mac ARM64，Go 1.26.3、Node.js 24.16.0、SQLite v14、Chrome `158.0.8127.108`、Playwright CLI `0.1.25` 和锁定的 Matrix Rust Crypto WASM `19.0.1`。沿用 LOCK-01 的回环 HTTPS 测试证书、两个隔离浏览器上下文和临时库，合成账号完成真实 SAS。[首片合同草案](../planning/lock-02-first-slice.md) · [Go 探针](../../internal/chat/lock02_browser_probe_test.go) · [浏览器场景](../../testdata/lock-01-delivery/browser-chat-scenario.js)

| 判据 | 实测结果 |
| --- | --- |
| 独立会话与原样重试 | 四条限时夹具消息和两条非限时消息各用不同的 Megolm 会话，每个新会话产生一个定向信封。提交后丢失响应，推进夹具时钟至到期并重载发送端，仍按原字节重试并取回相同的 ID 和发送时间。SQLite 只留下六条消息。 |
| 批次部分到期 | 已分配的三项批次在到期点去除第一份信封，原令牌和序号上界继续生效。通过测试读取入口获取到期项时返回明确的 `410`。接收端解密并确认剩余两项，用取得的后续会话密钥解密首条夹具密文时仍缺少密钥。 |
| 批次全部到期 | 清理仅有的一项后，现有服务端返回空事件及原令牌。重复确认成功，随后完整取得原批次上界之后的新消息。最后待投递信封为零。现有浏览器客户端遇到空事件会提前返回，实施需在令牌仍有效时确认空批次。 |
| 混合备份 | SDK 原始备份请求含两份非限时密钥及两份限时密钥，其中一份限时密钥在到期前已导入，到期后仍出现在备份请求。探针拦截上传并跳过两份限时密钥，收到 Go 的响应后确认原 SDK 请求。原样重试的入库数量和 ETag 保持一致，SDK 队列完成，独立恢复环境只解出了两条非限时消息。 |

到期时钟、信封清理和单条读取状态由 Go 测试夹具提供。备份过滤由浏览器测试在转发请求时模拟，密钥存储、读取和 SDK 解密走现有 LOCK-01 路径。正式的到期时间原子提交、历史过滤与游标推进、Web 页面清除、SQLite 快照恢复仍由后续实施和首片验收覆盖。限时与非限时消息交错时需在切换处轮换会话，备份过滤需以服务端记录的会话归属为准。[首片本机验收表](../planning/lock-02-first-slice.md#acceptance)

从仓库根目录复跑。两组浏览器场景、生产 Web 构建及 Go 回归均通过。

```sh
LOCK01_BROWSER_TESTS='^Test(LOCK01BrowserConfirmedChat|LOCK02BrowserExpiry)$' \
  bash testdata/lock-01-delivery/run-browser-probe.sh
go test -mod=readonly ./... ./testdata/lock-01-delivery
```

普通沙箱启动隔离 Chrome 时遇到进程终止和 `EPERM`，提高本机测试进程权限后复跑。测试入口初次使用 URL 查询参数区分场景，现有 Web 启动时会清除该参数，改用片段后通过。测试结束后清理临时浏览器、服务和 SQLite 数据。
