# 2026-12-15 开发复核与接续

按上海时间复核 `dev` 在本文提交前的九笔提交，范围为 `9a159bc..59fd897`。PR #5 的合并结果与第二父提交 `9a159bc` 的文件树相同。候选包含的 30 笔历史提交按[稳定化与回流记录](2026-12-15-p3-stabilization.md)追溯。合并后的非文档差异仅涉及四个带测试标签的 Go 文件和两组 `testdata` 夹具与演练脚本。[上次复核](2026-12-11-development-review.md) · [接下来的事项](../status/current.md#next-actions)

## 逐笔核对

| 提交 | 结果与适用范围 |
| --- | --- |
| `b5bb988` | [PR #5](2026-12-15-p3-stabilization.md) 将 LOCK-01 加密私聊与 LOCK-02 逐条 24 小时限时消息候选合入 `master`，随后快进回流 `dev`。Compose 三个候选开关默认关闭，`endToEndEncryption` 仍为 `false`。关闭候选仍会执行 SQLite v15 迁移。 |
| `cb3fa4e` | 记录 P3 源码稳定化和放行条件，评审[三人加密群实施合同](../planning/lock-03-implementation-contract.md#acceptance)。草案限定每人一台设备、三对核对和重入后的历史下界。 |
| `22bab5d` | [第一批](2026-12-15-lock-03-restricted-delivery.md#capacity)限制领钥和投递，缺少准入目标时在持久化前停止。离线设备积压达试验上限 1,000 份后，新提交收到 `429`。分 20 页解密确认后原样重试只新增一条。 |
| `fea48a1` | [第二批](2026-12-15-lock-03-membership.md#access)用脚本完成无私聊配对的三对 SDK 核对。换机后 B2 从第 8 条开始接收。设备撤销和账号停用复用现有实现，群资格与队列清理依赖临时库触发器。两处故障注入均回滚。 |
| `878b02e` | [第三批](2026-12-15-lock-03-backup-isolation.md#restore)验证原始混合备份被拒。夹具只覆盖单个私聊房间和单页完整历史。快照恢复并分步放行后仅解出两条非限时私聊，旧群仍隔离。 |
| `9e577a4` | [立项评审](2026-12-15-lock-03-project-review.md#revisit)建议暂缓 LOCK-03。暂无优先使用场景，出现反复的三人保密讨论需求或项目所有者明确指定场景时重审。 |
| `3dce7a5` | [普通小群升级](2026-12-15-group-upgrade-rollback.md#upgrade)从 `6fc2d1e` 的 v11 原卷迁到 `b5bb988` 的 v15。成员边界保留，原样重试取回第 5 条，跨页补齐 51 条。P2 在独立卷和端口恢复升级前备份，旧登录失效。 |
| `153e4e0` | [原地址回退](2026-12-15-same-origin-rollback.md#tabs)未通过。晚恢复的标签页共享新登录，在恢复库最新 ID 为 6、58、59 时均保留 53 条旧正文，遗漏同号的新内容。普通刷新后历史正确，但旧重试入口仍在，未观察到自动重发。入口返回 `304`，沿用 P3 脚本。 |
| `59fd897` | [OPS-01-05 方案评审](../planning/same-origin-rollback.md#validation)建议先在临时 v11 恢复副本中模拟逐行更换普通成员资格标识。旧资格请求、页面清理、入口版本需分别验证。产品恢复流程保持原状。 |

## 代码与文档复核

- 对照[账号状态变更](../../internal/chat/account.go)、[密码重置](../../internal/chat/account_recovery.go)及[加密恢复](../../internal/chat/encryption_recovery.go)，补齐设备撤销、活动备份暂停写入和恢复后分步放行的说明。旧备份版本获准后只读，解密另需恢复材料。
- 对照[恢复副本](../../internal/chat/backup.go)、[消息事务](../../internal/chat/rooms.go)、[会话页面](../../web/src/main.tsx)和[草稿](../../web/src/drafts.ts)，补充 [API](../api/v1.md#group-history) 与[维护提示](../../deploy/README.md#sqlite-backup-restore)。恢复保留已有成员资格标识。原请求若未进入快照，恢复库无法据此去重。页面显示已连接也无法证明旧历史已替换。
- [架构与进度图](../architecture/architecture-map.html)补齐 P3 维护命令、设备信任与撤销依据，以及原地址回退对消息确认和标签页草稿的依赖。首页优先指向本机可做的兼容验证。保留跨端口成功与同地址失败两组对照。受邀成员内测和 P3 目标环境放行仍待安排。

## 收尾验证

macOS ARM64、Go 1.26.3、Node.js 24.16.0、Python 3.14.5。启用 `lock01probe,lock01browser` 的 `go vet`、[SDK 收件人探针](../../testdata/lock-03-group/sdk-probe.cjs)、Go 格式、Shell 与 JavaScript 语法检查通过，升级脚本的 `--help` 可用。另用 `-race -count=1` 验证账号停用、恢复码生命周期、解除停用与快照、设备登记和领钥、旧账号与已用密钥隔离、旧版加密快照升级，六项均通过。[恢复码消费故障](../../internal/chat/account_recovery_test.go)触发的 `500` 符合回滚预期。

浏览器、容器及 PR 检查沿用表中各次实测。收尾未重跑这些场景，未执行资格标识轮换试验，未接入真实账号或部署。
