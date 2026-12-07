# LOCK-01 双端确认与加密私聊验收

2026-12-07。基线 `7906fe4`。在 macOS ARM64 的回环 Go HTTPS 实例使用 SQLite v13 临时库，以 Vite 生产构建、Chrome `158.0.8127.108`、Playwright CLI `0.1.25` 和 Matrix Rust Crypto WASM `19.0.1` 运行浏览器场景。Alice、Bob 和 Bob 的替换设备使用三个独立的浏览器上下文。通过正式 Go 试验路由注册、登记、建房、转发 SAS、确认配对和收发，房间与配对由 HTTP 操作生成。[试验 API](../api/v1.md#encrypted-direct-chat) · [浏览器场景](../../testdata/lock-01-delivery/browser-chat-scenario.js)

| 场景 | 实测结果 |
| --- | --- |
| 房间与真实 SAS | 双方打开同一个 `encrypted-direct` 房间，普通聊天列表没有该房间。两个 SDK 生成相同的 SAS，错误比较触发取消。服务器拒绝提前确认和已取消的握手，单方确认保持未配对。两端各自完成验证并提交确认后才能收发。同账号其他有效设备收不到这次定向验证。 |
| 原子收发与重复确认 | SQLite 触发器在插入信封时故障，事务返回 `500` 且历史没有新增。正常请求提交后故意丢失浏览器响应，重载后客户端发出相同字节，服务器给出同一回执。随后换钥发送。同设备的第二个标签页取得不到独占锁，不能同时运行加密状态。 |
| 离线与补拉 | Bob 离线时收到两条消息对应的信封。信封导入后、确认前重载，收到同一批次，解密后确认。重复确认成功，之后队列为空，两条历史各一份。 |
| 设备撤销与换钥 | 先发送一条带信封的消息并保持待投递，再撤销原 Bob 设备。原发送设备原样重试仍取得原回执。替换设备完成新 SAS 后，旧清单上的待发请求返回 `409`。换钥发送可由替换设备解密，原设备持有旧密钥时也无法解密新消息。替换设备未得到历史密钥。 |

最终数据库保留四条已提交的加密消息。密文表未出现测试正文标识，普通消息表和已确认或已撤销的信封队列均为空。SDK 联调还确认同步时必须回传服务器的一次性公钥库存，且应省略未启用的备用密钥状态。Go 接收锁定版本 Olm 信封携带的 `org.matrix.msgid`，仍检查发送与目标的设备密钥。[设备库存验收](2026-12-07-lock-01-device-keys.md) · [服务器消息事务](../../internal/chat/encryption_delivery.go) · [Matrix SAS](https://spec.matrix.org/latest/client-server-api/#short-authentication-string-sas-verification)

浏览器验收采用隔离的同源试验入口，正式 Go 接口默认关闭，加密能力通告仍为 `false`。SQLite v13 副本会清掉验证队列、待投递信封和进度，保留密文历史供后续实例恢复验证。历史密钥备份恢复、目标反代和正式 Web 界面另有阶段验收。[实施顺序](../planning/lock-01-implementation-contract.md#implementation-order)

原浏览器探针与本次真实配对收发场景连续通过两次。真实 SDK 领钥、Go/SQLite 投递探针、普通 Go 全量测试和仓库检查均通过。

从已恢复 Web 锁定依赖且安装 Chrome 的仓库根目录运行。脚本在临时目录构建并清理测试资源。[复跑脚本](../../testdata/lock-01-delivery/run-browser-probe.sh)

```sh
bash testdata/lock-01-delivery/run-browser-probe.sh
go test -mod=readonly ./... ./testdata/lock-01-delivery
python3 scripts/check-repo.py
```
