# LOCK-01 加密投递集成验证

2026-12-07。在 `dev` 基线 `b1ca082` 上，用 Go `1.26.3`（`darwin/arm64`）、SQLite `3.54.1`（`modernc.org/sqlite v1.62.0`）、Node `24.16.0` 和 Matrix Rust Crypto WASM `19.0.1` 验证。五个场景各跑三次。每次使用各自的回环 HTTP 服务和临时磁盘数据库。[Go 探针](../../internal/chat/lock01_delivery_probe_test.go) · [WASM 场景](../../testdata/lock-01-delivery/integration-probe.cjs) · [事务草案](../planning/lock-01-first-slice.md#delivery-transaction)

两个合成账号经过实际注册和登录。Go 探针使用普通私聊作为成员授权夹具，复用 `withUser`、`userTransaction` 和 `access`，并将测试设备与会话 Cookie 的摘要绑定。设备确认状态由夹具预置，SDK 核对设备公钥并设定本地信任。SDK 密钥上传、查询和一次性密钥领取由合成设备夹具回答，Go 提供当前设备列表和双方版本。客户端冻结 SDK 生成的密文与定向信封，服务端在同一事务中校验版本和目标资格并写入测试表，客户端收到提交确认后才标记信封已发送。[正式会话事务](../../internal/chat/auth.go) · [正式成员授权](../../internal/chat/rooms.go)

| 场景 | 观察结果 |
| --- | --- |
| 正常投递 | 发送方版本过期返回 `409`。正确版本提交一条密文、两份信封，可信设备能用从 Go 取回的信封解密。已登录但未确认的 B3 拉取遭拒，缺少会话 Cookie 或使用错误成员标识也被拒绝。 |
| 撤销先提交 | B2 先解密一条已投递消息。撤销 B2 后，按旧清单准备的请求返回 `409`。即使换成当前清单版本，向 B2 投递仍返回 `403`。客户端取得新清单后换钥，B1 可解密新消息，B2 持有旧密钥时尝试解密新密文得到 `MissingRoomKey`。 |
| 发送先提交 | B2 在撤销前能取得其信封。撤销后其待投递信封已删除，旧设备拉取遭拒。B1 的信封与已提交密文保留，仍可解密。 |
| 部分写入故障 | SQLite 触发器在已有 B1 信封时拒绝插入 B2 信封，HTTP 返回 `500`。两个可信设备都读到空列表，数据库中的密文表和信封表均无记录。 |
| 提交后确认丢失 | Go 完成写事务后关闭 HTTP 连接。B2 随后被撤销，A1 原样重试仍取得原消息 ID，改动信封后复用同一标识返回 `409`。数据库只剩一条密文和 B1 原有的一份信封。 |

第一次运行发现 `shareRoomKey()` 除了实际密钥信封，还为待确认的 B3 生成 `m.room_key.withheld`。探针单独断言该事件的目标，写事务只接收实际密钥信封，`withheld` 事件未投递或确认。浏览器集成需评审该事件是否保留，以及客户端如何同步和展示。五个场景均核对测试表中无合成正文标识，普通消息表也无新增。[WASM 请求处理](../../testdata/lock-01-delivery/integration-probe.cjs)

本次证据覆盖真实密文和信封通过现有会话、成员授权，与设备资格及清单版本在一个 Go/SQLite 事务中处理。两种顺序用 HTTP 提交结果固定，双连接竞争的证据来自 12 月 1 日的 SQLite 探针。后续验证浏览器重载后从本地恢复原请求、离线游标补拉、实际 Go 页面和 Web 构建的同源 WASM 交付，以及正式设备凭据与密钥目录的生命周期。[SQLite 竞争探针](2026-12-01-lock-01-sqlite-transaction-probe.md) · [集成验收条件](2026-12-01-lock-01-protocol-review.md#integration-gate)

## 复跑

从仓库根目录执行。WASM 包取自 npm，锁定 `19.0.1`，许可为 Apache-2.0。安装目录、回环服务和测试数据库在运行结束后清理。[固定发行包](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm/v/19.0.1)

```sh
(
  set -eu
  probe_dir=$(mktemp -d)
  trap 'rm -rf -- "$probe_dir"' EXIT
  npm install --prefix "$probe_dir" --cache "$probe_dir/npm-cache" --ignore-scripts --no-save --no-audit --no-fund @matrix-org/matrix-sdk-crypto-wasm@19.0.1
  NODE_PATH="$probe_dir/node_modules" go test -mod=readonly -tags=lock01probe -run '^TestLOCK01DeliveryIntegration$' -count=3 -v ./internal/chat
)
```

回归检查通过 `go test -mod=readonly ./... ./testdata/lock-01-delivery`、探针脚本语法检查和 `python3 scripts/check-repo.py`。

跨周复核以 12 月 1 日收尾提交至本轮基线为范围，期间没有新增提交。本轮同步更新架构图中的首页、P3、LOCK-01 与 AUTH-04，设备信任、恢复和真实 P2 内测各自沿用已有验收入口。[上次架构复核](2026-12-01-development-review.md) · [当前状态](../status/current.md) · [架构与进度图](../architecture/architecture-map.html)
