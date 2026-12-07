# LOCK-01 设备登记与一次性密钥领取验收

2026-12-07。基线 `3a1acbf`。在 macOS ARM64 用 Go `1.26.3`、SQLite `3.54.1`、Node `24.16.0` 和 Matrix Rust Crypto WASM `19.0.1` 复验。Go HTTPS 测试实例用合成账号和独立 Cookie，走正式处理器及 SQLite v12。加密房间和双端配对由夹具预置，设备登记、启用、签名核验和一次性密钥领取均走 HTTP。[试验 API](../api/v1.md#encryption-device-keys) · [首片实施合同](../planning/lock-01-implementation-contract.md#implementation-order)

| 场景 | 结果 |
| --- | --- |
| 登记与启用 | 本地账号需重新输入正确密码。服务端签发独立的 HTTPS 设备 Cookie，校验账号、设备与代次的绑定。仅登录、设备 Cookie 与账号错配、待确认设备未上传签名公钥时均被拒绝。测试中第一台可启用设备可自助完成启用，第二台需要同账号已启用设备授权。SDK 使用随机生成的账号与设备映射。 |
| 签名及授权 | Go 通过标准库核验设备公钥及一次性公钥的 Matrix 签名。错账号签名材料、被篡改的公钥、未配对、房间不存在、旧代次和旧清单版本均被拒绝。Matrix WASM 初次上传给出 50 把一次性公钥和空备用密钥对象，领钥形状由 SDK 的 `getMissingSessions()` 生成。[Matrix 签名规则](https://spec.matrix.org/latest/appendices/#signing-json) |
| 原子领取 | 在成功提交后断开实际 TLS 连接，客户端丢失响应。随后三个并发请求只取得剩余两把公钥，另一请求得到空库存。重传原上传、换标识重传同一公钥均无法恢复库存。真实 SDK 输入与旧投递探针组合连续通过三次。 |
| 撤销与兼容 | 设备撤销后旧凭据及配对停止可用，已登录的账号仍须有有效设备。已实现的账号停用和本地恢复同时取消旧设备授权。v11 样本升级到 v12 后，已有会话可读原历史并继续发送普通消息。v12 实例副本生成新加密代次，清除设备凭据、配对及公钥库存，源库有效设备保留。 |

实现上选择待确认登记 15 分钟、设备凭据 90 天，同账号最多 16 台有效或正在登记的设备。设备续租和备用公钥启用留待后续评审。当前试验接口默认关闭。真实 SAS 设备确认、加密房间和密文投递的产品入口、完整实例恢复隔离与 Web 加密能力放行仍按首片合同的后续批次推进。[实现与验收](../../internal/chat/encryption_devices_test.go) · [当前状态](../status/current.md)

`go test -mod=readonly ./... ./testdata/lock-01-delivery` 和 `python3 scripts/check-repo.py` 均通过。v10 迁移测试仍校验回滚和原记录，成功路径检查迁移后的当前版本 v12。

从仓库根目录复跑。额外 npm 依赖取自锁定发行包，临时环境随退出清理。[固定发行包](https://www.npmjs.com/package/@matrix-org/matrix-sdk-crypto-wasm/v/19.0.1)

```sh
(
  set -eu
  probe_dir=$(mktemp -d)
  trap 'rm -rf -- "$probe_dir"' EXIT
  npm install --prefix "$probe_dir" --cache "$probe_dir/npm-cache" --ignore-scripts --no-save --no-audit --no-fund @matrix-org/matrix-sdk-crypto-wasm@19.0.1
  NODE_PATH="$probe_dir/node_modules" LOCK01_TEST_WASM=1 go test -mod=readonly -tags=lock01probe -run '^Test(EncryptionDevice|LOCK01DeliveryIntegration)' -count=3 ./internal/chat
)
```
