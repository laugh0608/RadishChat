# 2026-12-01 开发收尾回顾

按上海时间核对本日收尾提交前的 11 条提交，从 PR #4 的合并 `6fc2d1e` 到协议评审 `5f9dd58`。稳定主线合入了此前在 `dev` 完成的 P2 产品变更。回流后的 10 条提交补齐验收、方案及 LOCK-01 隔离探针。对比 `6fc2d1e` 和 `5f9dd58`，Go 服务、正式 Web、部署配置和依赖锁文件没有差异。[PR #4](https://github.com/laugh0608/RadishChat/pull/4) · [当前状态](../status/current.md)

| 提交 | 结果与证据 |
| --- | --- |
| `6fc2d1e` | 稳定化 PR #4 合入 `master` 并回流 `dev`。以合并提交作为本日 Web、小群及维护验证基线。 [稳定化与回流](../adr/0002-branch-pr-rulesets.md#稳定化与回流) |
| `668798b` | Chrome 与 Orca 复验桌面、窄屏的错误密码播报和修正后焦点。 [登录读屏](2026-12-01-web-login-recovery-speech.md) |
| `5f447c0` | 汇总 WEB-02 本机证据。稳定主线串跑 HTTPS、键盘入群、重连补拉、发送重试及快照恢复。 [WEB-02 汇总](2026-12-01-web-02-acceptance.md) · [小群本机演练](2026-12-01-p2-small-group-rehearsal.md) |
| `1e268f4` | 在同一候选复验普通群举报、停用撤权、一次性恢复和受控导出。 [维护复验](2026-12-01-p2-small-group-rehearsal.md#maintenance-rehearsal) |
| `84cb82c` | 独立 `pingbot` 演练跨账号安装审批、凭据轮换后续读和撤权。 [Bot 复验](2026-12-01-p2-small-group-rehearsal.md#bot-rehearsal) |
| `7ba55b7` | 起草加密私聊首片，验证浏览器密钥持久化、隔离配置与错误口令。 [浏览器探针](2026-12-01-lock-01-web-crypto-probe.md) |
| `71a8c1a` | 对照 Synapse 与本地夹具，实测离线补拉、设备撤销、旧密文排队和撤销后换钥。 [投递探针](2026-12-01-lock-01-encrypted-delivery-probe.md) |
| `4804ec5` | 在独立 SQLite 连接下验证撤销与发送顺序、回滚和确认丢失重试。 [事务探针](2026-12-01-lock-01-sqlite-transaction-probe.md) |
| `fbc72ec` | 验证 SAS 双方确认、验证码不匹配、单方确认和主动取消。 [设备确认证据](2026-12-01-lock-01-interactive-device-verification.md) |
| `a71869d` | 对照可信设备、仅登录账号及持有恢复材料时的历史可读范围。 [恢复探针](2026-12-01-lock-01-device-recovery-probe.md) |
| `5f9dd58` | 完成阶段性选型评审，验证 SDK 确认前准备密文的行为与当前 Web CSP 限制。 [协议评审](2026-12-01-lock-01-protocol-review.md) |

## 代码与文档复核

- 以 `6fc2d1e` 的第一父提交为起点，对照合入的 Go 路由、SQLite v11 迁移、维护 CLI、Bot 示例和 React 入口。WEB-02 及维护、Bot 专题已有本机证据。README 和部署入口补齐稳定主线及对应验收版本。API v1 明确当前能力查询中的 `endToEndEncryption` 为 `false`。[Web 专题](../topics/clients.md#web-02) · [部署指南](../../deploy/README.md) · [API v1](../api/v1.md)
- 核对 `testdata/lock-01-delivery/` 与各探针记录。合成数据、SQLite 夹具和浏览器复验已有独立入口。架构图更新了复核日期、WEB-02 本机验收依据、SQLite v11 恢复证据，以及 LOCK-01 待验证的设备、Go、SQLite 和 Web 依赖。[架构与进度图](../architecture/architecture-map.html) · [LOCK-01 首片草案](../planning/lock-01-first-slice.md)
- 下一次先做单人本机可执行的加密投递集成，覆盖真实密文与信封的原子提交、撤销和重放。P2 真实内测按受邀成员与目标环境的就绪条件推进。[接下来的事项](../status/current.md#接下来的事项)

收尾时在 Mac 上通过 Go 全量测试、LOCK-01 SQLite 夹具测试、React 生产构建、探针脚本语法和仓库文档检查。浏览器、读屏与 HTTPS 演练的结果沿用表中各自的实测版本和环境。
