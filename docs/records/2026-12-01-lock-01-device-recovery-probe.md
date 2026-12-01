# LOCK-01 设备遗失与加密历史恢复探针

2026-12-01，在一台 Mac 的隔离 Docker 内网运行 Synapse `v1.166.0`（`linux/arm64`）。浏览器端为 Chromium `156.0.8078.114`、Playwright CLI `0.1.25` 和 Matrix Crypto WASM `19.0.1`。两名合成用户共使用五个独立浏览器上下文。参考服务、探针页面和浏览器调试端口均未映射到宿主机。[隔离环境准备](2026-12-01-lock-01-encrypted-delivery-probe.md#复跑入口) · [探针脚本](../../testdata/lock-01-delivery/recovery.js)

收件人的两台原设备都能读取第一条消息。保留的设备用 SDK 把这条消息的会话密钥加密后写入 Synapse 的一个备份版本。第二条消息使用新密钥，发送前关闭本轮备份上传。第三条消息在替换设备获确认后再次换钥发送。场景关闭自动请求和转发旧历史密钥，按首片约定只为确认后的新消息投递密钥。[首片约定](../planning/lock-01-first-slice.md#候选设备信任与恢复约束) · [Matrix 服务端密钥备份规范](https://spec.matrix.org/latest/client-server-api/#server-side-key-backups)

| 遗失后的可用条件 | 实测结果 |
| --- | --- |
| 还有可信设备 | 撤销第一台设备后，保留的设备通过同账号 SAS 确认替换设备。聊天对端仍需独立确认这台替换设备。完成两项确认后，替换设备能解密第三条消息。前两条仍报告缺少会话密钥。 |
| 旧设备全部不可用，仅能登录账号 | 新设备补拉到三条历史密文，也能取到一份加密的备份记录。三条消息均报告缺少会话密钥，发送端对该设备仍暂停投递。三台撤销设备的旧令牌均返回 `401`。 |
| 能登录，并持有独立恢复材料 | 错误恢复密钥未通过备份公钥核验，导入数为零。正确恢复密钥导入一份会话密钥，只能解密第一条。其余两条仍缺少密钥。新设备独立核对历史发送者后，探针的普通读取入口能显示恢复的那条消息，聊天对端的发送门禁仍等待该新设备获得确认。 |

恢复密钥在探针驱动进程与浏览器之间临时传递，Synapse 收到的是公开备份材料和带密文、临时公钥及 MAC 的会话密钥信封。转发层未观察到测试正文。首次试跑确认 SDK 产出的备份格式将会话和房间标识放在外层索引中。按规范用外层标识组装导入参数后，以上结果在全新账库复跑通过。[Matrix 备份数据格式](https://spec.matrix.org/latest/client-server-api/#backup-algorithm-mmegolm_backupv1curve25519-aes-sha2) · [WASM 备份接口](https://matrix-org.github.io/matrix-rust-sdk-crypto-wasm/classes/OlmMachine.html#backupRoomKeys)

本轮验证的是参考服务上的 SDK 和显式备份恢复。正式选型仍需评审备份版本管理、恢复材料的保管与输入、恢复后重新验证设备、产品界面和 Web 客户端交付信任。[恢复边界草案](../planning/lock-01-first-slice.md#device-recovery)

既有的交互式设备确认和密文投递场景也在 Synapse 和本地投递夹具上复跑通过。[设备确认场景](2026-12-01-lock-01-interactive-device-verification.md) · [密文投递与撤销场景](2026-12-01-lock-01-encrypted-delivery-probe.md)

## 复跑入口

沿用[密文投递探针的隔离环境](2026-12-01-lock-01-encrypted-delivery-probe.md#复跑入口)，每次使用新 Synapse 账库，额外把 [恢复场景](../../testdata/lock-01-delivery/recovery.js) 放至 `/home/probe/`。连接容器内回环的 Chromium 后执行下方命令。结束后清理临时容器、内部网络、浏览器配置和 Synapse 数据。

```sh
/opt/probe-tools/node_modules/.bin/playwright-cli -s=lock01 --raw \
  run-code --filename=/home/probe/recovery.js
```
