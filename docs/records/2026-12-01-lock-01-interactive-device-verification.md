# LOCK-01 交互式设备确认探针

2026-12-01，在一台 Mac 上用 Chromium `156.0.8078.114`、Playwright CLI `0.1.25` 和 Matrix Crypto WASM `19.0.1` 运行同一场景。浏览器分别访问 Synapse `v1.166.0` 和仓库内的投递夹具。两种环境均使用两个合成账号和三个独立浏览器上下文，在 `linux/arm64` 的 Docker 内部网络运行。页面、浏览器调试端口及参考服务均未映射到宿主机。[前一轮隔离环境](2026-12-01-lock-01-encrypted-delivery-probe.md#复跑入口) · [Matrix SAS 规范](https://spec.matrix.org/latest/client-server-api/#short-authentication-string-sas-verification)

本轮走 WASM 的 `m.sas.v1` 验证流程，按目标设备交换验证事件。两个浏览器实例各自从 SDK 取得七个表情索引和三组十进制数字。脚本比对两端生成结果，模拟用户通过独立渠道核对表情后作出确认或取消选择。信任状态由 SDK 的验证流程更新。[WASM 的 SAS 接口](https://matrix-org.github.io/matrix-rust-sdk-crypto-wasm/classes/Sas.html) · [场景脚本](../../testdata/lock-01-delivery/sas.template.js)

| 场景 | Synapse 与投递夹具的实测结果 |
| --- | --- |
| 显示值不匹配 | 在本地比较时替换一个表情索引。两端均取消，报告 `m.mismatched_sas`。设备保持未确认，发送暂停。 |
| 单方确认后主动取消 | Alice 确认后，Bob 收到了验证消息，两端尚未完成或建立信任。Bob 主动取消，两端报告 `m.user`。这两条拒绝路径均无密钥信封或密文消息入队。 |
| 双方确认 | 两端独立生成的七个表情和三组数字均一致。双方确认后都进入 `Done`，彼此设备变为可信。Bob 确认的设备取得新消息的密钥并成功解密。 |
| 同一账号的另一台设备 | 同账号的另一台已登录设备未继承信任。该设备只补拉到会话密文，收到的加密设备消息数为零。转发层未观察到测试正文。 |

两种环境都观察到验证请求、就绪、开始、接受、密钥、MAC、完成和取消事件，经 `sendToDevice` 写入并通过 `sync` 送达。正式设计需要保留验证流程和目标设备的对应关系，并在取消或不匹配时保留发送暂停状态。上述结果覆盖浏览器中的 SDK 和合成用户操作，产品界面、二维码、跨签名及加密历史恢复仍需独立验收。[首片设备信任草案](../planning/lock-01-first-slice.md#候选设备信任与恢复约束) · [Matrix 设备验证规范](https://spec.matrix.org/latest/client-server-api/#device-verification)

用同一组容器复跑既有密文投递场景，离线补拉、旧设备令牌失效和换钥都保持通过。撤销前排队的密文仍由 Synapse 接收，由本地版本检查夹具拒绝。[既有投递场景](../../testdata/lock-01-delivery/scenario.template.js) · [密文投递与撤销探针](2026-12-01-lock-01-encrypted-delivery-probe.md)

## 复跑入口

沿用[密文投递探针的隔离环境](2026-12-01-lock-01-encrypted-delivery-probe.md#复跑入口)，每次使用新的合成账库，额外把 [SAS 场景](../../testdata/lock-01-delivery/sas.template.js) 放至 `/home/probe/`。连接容器内回环的 Chromium 后，从同目录运行两套对照。结束后移除临时容器、内部网络、浏览器配置和 Synapse 数据。

```sh
for backend in fixture reference; do
  sed "s/__BACKEND__/$backend/" sas.template.js > "sas-$backend.js"
  /opt/probe-tools/node_modules/.bin/playwright-cli -s=lock01 --raw \
    run-code --filename="/home/probe/sas-$backend.js"
done
```
