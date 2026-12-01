# LOCK-01 密文投递与设备撤销探针

2026-12-01，在一台 Mac 的 Docker 内部网络运行 Synapse `v1.166.0`（`linux/arm64`），镜像摘要为 `sha256:2cdc84f1de4687af89e4b7b1fe7b5f93e0ee7913243b63f79b05319cb6a8f525`。同一 Chrome 158.0.8127.88 与 Playwright CLI 0.1.25 浏览器脚本分别访问参考服务和本地内存投递夹具。两边均运行 `@matrix-org/matrix-sdk-crypto-wasm@19.0.1`，使用两个合成账号和三个独立浏览器配置，无宿主机端口映射。[Synapse 发行记录](https://github.com/element-hq/synapse/releases/tag/v1.166.0) · [前一轮 SDK 版本与储存探针](2026-12-01-lock-01-web-crypto-probe.md)

| 场景 | Synapse 参考服务 | 最小投递夹具 |
| --- | --- | --- |
| 身份确认 | 对照独立传入的设备 Ed25519 公钥，错误指纹不获信任，发送暂停。正向比对后用 SDK 标记该设备为本地可信。 | 同一操作与结果。 |
| 离线与未确认设备 | 发送端只给当前已确认的 B1 投递会话密钥。B1 暂停同步后补拉密文和设备事件，可解密。登录但未获确认的 B2 可取到房间密文，无法解密。 | 同一操作与结果。 |
| 撤销后提交旧排队密文 | 删除 B1 后，旧令牌同步返回 `401`，发送端在刷新后看到设备变化。刷新前用旧会话密钥预先生成的密文仍被接收，返回 `200`。测试夹具把这份已接收的密文副本直接交给旧设备，它用原有密钥仍能解密。 | 删除 B1 后旧令牌同样返回 `401`。投递时检查设备清单版本，拒绝在撤销前准备的密文，返回 `409`，历史中无该条事件。 |
| 撤销后确认替换设备并换钥 | B2 经指纹核对获得新会话密钥，可以解密撤销后的新消息。给 B1 同一份新密文副本，仍无法解密。B2 也无法解密加入信任前的旧消息。 | 同一操作与结果。 |
| 服务端可见面 | 转发层未观察到测试正文。只读查询 Synapse SQLite 的三个样本事件，均为 `m.room.encrypted`，含密文和元数据，未见明文测试标记。 | 内存历史只接受两条带密文的事件，转发层未观察到测试正文。 |

指纹来自独立浏览器配置内的设备，测试脚本模拟经可信渠道核对后调用 SDK 的本地信任接口。该结果覆盖手工核对与错配拒绝，交互式 SAS、二维码和跨签名仍待验证。被撤销设备收到的是探针直接交付的副本，旧令牌从参考服务补拉仍被拒绝。[Matrix 设备验证和加密规范](https://spec.matrix.org/latest/client-server-api/#end-to-end-encryption)

这次对照涉及密钥上传、查询、一次性密钥领取、定向设备投递，以及携带设备变化、密钥计数和房间时间线的增量同步。现有 RadishChat 最值得先评审的衔接点是设备清单变化与送达提交的顺序。最小夹具串行检查一个全局版本，验证了拒绝旧排队数据的判据。产品方案仍要界定每个会话的可信设备集合、事务一致性和拒绝后的取消或重新加密行为。[设备信任草案](../planning/lock-01-first-slice.md#候选设备信任与恢复约束)

## 复跑入口

使用 [探针转发与投递夹具](../../testdata/lock-01-delivery/server.mjs)、[浏览器客户端](../../testdata/lock-01-delivery/client.mjs)、[回环页面](../../testdata/lock-01-delivery/index.html) 和 [双端场景](../../testdata/lock-01-delivery/scenario.template.js)。仅在有合成账号的封闭网络运行，备妥两个短期容器后按以下顺序操作。

1. 用 Synapse 官方镜像在空卷执行 `generate`，配置 `SYNAPSE_SERVER_NAME=probe.invalid`、`SYNAPSE_REPORT_STATS=no`。测试设置启用 `enable_registration` 和 `enable_registration_without_verification`，将容器加入内部网络并使用别名 `probe-synapse`，不向宿主机发布端口。[官方容器设置](https://github.com/element-hq/synapse/blob/develop/docker/README.md)
2. 将四个探针文件放在 Node 24 与 Chrome 容器的 `/home/probe/`。先在该容器临时安装依赖，再使其只连接内部网络。在容器中运行 `node server.mjs` 并启动临时 Chrome，服务及 Chrome 调试端口 `9222` 均只监听容器内回环。最后执行下方的 Playwright CLI 命令。

   ```sh
   npm install --prefix /opt/probe-tools --ignore-scripts --no-save --no-audit --no-fund \
     @matrix-org/matrix-sdk-crypto-wasm@19.0.1 @playwright/cli@0.1.25
   /opt/probe-tools/node_modules/.bin/playwright-cli -s=lock01 attach --cdp=http://127.0.0.1:9222
   for backend in fixture reference; do
     sed "s/__BACKEND__/$backend/" scenario.template.js > "$backend.js"
     /opt/probe-tools/node_modules/.bin/playwright-cli -s=lock01 --raw \
       run-code --filename="/home/probe/$backend.js"
   done
   ```

3. 两套脚本各使用全新的合成账库，比较旧密文提交状态、换钥后的读写和两端密文事件数量。复验参考库可只读查询 `event_json` 中脚本返回的事件 ID，核对事件类型和测试明文标记。结束后移除容器、临时卷、内部网络和浏览器配置。

本轮范围包括指纹错配、离线补拉、撤销及换钥后的新旧历史。交互式设备验证、设备遗失恢复和 Web 代码交付仍按首片草案评审。[首片方案](../planning/lock-01-first-slice.md)
