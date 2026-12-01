# 当前状态

规划更新日期 2026-12-01。

**P2 候选 `fd6232d` 已通过本机联合验收。** 同一 Linux ARM64 镜像完成 HTTPS 双实例验证，覆盖独立 Bot 接入与撤权、账号恢复、举报停用、受控导出、到期清理、快照恢复及固定样本迁移至 SQLite v11。[P2 候选联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)

当前稳定候选 `6fc2d1e` 已合入 `master` 并回流 `dev`。WEB-02 的四项本机证据已汇总，同一候选已完成 HTTPS 小群、备份恢复以及举报停用、账号恢复和受控导出的本机演练。当前按单人本机推进，真实内测等待受邀成员和目标实例。[稳定化 PR #4](https://github.com/laugh0608/RadishChat/pull/4) · [WEB-02 验收汇总](../records/2026-12-01-web-02-acceptance.md) · [本机维护复验](../records/2026-12-01-p2-small-group-rehearsal.md#maintenance-rehearsal)

同一候选上的独立 `pingbot` 已验证群主安装、跨账号审批、窄屏命令、轮换后续读及撤权。已发送的 Bot 回复在撤权后仍随群历史保留。[独立 Bot 复验](../records/2026-12-01-p2-small-group-rehearsal.md#bot-rehearsal)

P3 已开始独立方案评审。LOCK-01 已验证浏览器密钥存储、离线密文补拉和撤销后换钥。SQLite 夹具覆盖撤销与投递的提交顺序。Matrix SAS 在 Synapse 和投递夹具上均通过双方确认、不匹配与主动取消复验，只有获确认设备收到解密所需的密钥。[首片草案](../planning/lock-01-first-slice.md) · [SQLite 事务探针](../records/2026-12-01-lock-01-sqlite-transaction-probe.md) · [交互式设备确认探针](../records/2026-12-01-lock-01-interactive-device-verification.md)

## 接下来的事项

1. 确认受邀成员、目标实例与维护者。开放前核对实际 HTTPS、邀请准入、维护权限和备份恢复。让小群完成一件原本就要商量的事，观察成员是否回访、断线后能否接上原话题，再据此评估讨论串等候选能力。[小群内测步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance) · [阶段出口](../planning/project-plan.md#里程碑与阶段出口)
2. 在隔离环境验证 LOCK-01 的设备遗失和恢复，覆盖仍有可信设备、仅有独立恢复材料，以及只有账号访问权限三种情况，记录各自可解密的历史范围。再据实评审协议选型。[设备信任与恢复草案](../planning/lock-01-first-slice.md#候选设备信任与恢复约束) · [LOCK-01 隔离验收](../planning/lock-01-first-slice.md#下一轮隔离验收)
3. 发版或项目所有者主动要求合入 `master` 时，按实际候选复核与 `fd6232d` 的产品差异及验收证据。[稳定化与回流](../adr/0002-branch-pr-rulesets.md#稳定化与回流)

## 已有验收与待安排事项

**P2 Web 的单人本机验收已覆盖**登录错误播报与纠错焦点、实时连接、后台新消息标题、键盘聊天、发送与草稿恢复、普通群隐私和 Bot 授权，以及成员撤权和首次私聊纠错。[WEB-02 验收汇总](../records/2026-12-01-web-02-acceptance.md)

**P1 Web 聊天与自部署内测的候选版本已通过本机联合验收。** 本地检查基线、合成预览 v1 样本、默认准入与本地会话、公网邀请码、私聊唯一性和成员操作、外部登录禁用复验已通过单项验收。[基线和迁移样本](../records/2026-11-14-p1-local-baseline.md) · [本地会话验收](../records/2026-11-15-auth-local-sessions.md) · [邀请码验收](../records/2026-11-15-auth-invite.md) · [会话与成员验收](../records/2026-11-15-msg-room-membership.md) · [外部登录禁用验收](../records/2026-11-15-auth-oidc-disabled.md)

群成员本次加入边界和 SQLite v2 迁移已联合通过验收。消息确认与重试、Markdown 正文与渲染、分页与补拉已通过单项验收。[迁移与历史授权记录](../records/2026-11-15-membership-sqlite-v2.md) · [消息确认与 Markdown 验收](../records/2026-11-15-message-confirmation-markdown.md) · [分页与补拉验收](../records/2026-11-15-message-paging-sync.md)

Web 本地准入与聊天主路径、发送恢复与撤权已通过单项验收。[桌面与窄屏 Web 验收](../records/2026-11-15-web-local-chat.md) · [Web 恢复与成员资格验收](../records/2026-11-15-web-recovery.md)

完整多阶段候选镜像和本机 HTTPS 双实例已通过单项验收。Linux ARM64 候选标签为 `radishchat:p1-ops-01-03-20261115`。[部署说明](../../deploy/README.md) · [候选镜像与 HTTPS 验收](../records/2026-11-15-candidate-https.md)

独立实例切换、备份恢复和固定 v1 样本的迁移失败回退已通过本机验收。本轮 Linux ARM64 候选标签为 `radishchat:p1-web-switch-restore-20261115`。[维护步骤](../../deploy/README.md#sqlite-backup-restore) · [验收记录](../records/2026-11-15-instance-switch-and-restore.md)

候选 `8809752` 的 `Candidate Quality` 与三个必需作业均通过，同一镜像完成了本机 HTTPS 双实例、聊天、固定样本迁移和备份恢复复验。本批以本机结果验收，公网入口另行安排。[P1 本机联合验收记录](../records/2026-11-15-p1-local-joint-acceptance.md)

P1 已以合并提交 `3af1b55` 合入 `master` 并回流 `dev`。[稳定化 PR #3](https://github.com/laugh0608/RadishChat/pull/3)

真实 Radish 登录的独立验收延期。等 Radish 侧有稳定实例且具备测试发行方、独立客户端、受控测试身份与 HTTPS 回调后，再按 [AUTH-02](../topics/identity.md#auth-02)安排。P1 使用本地账号放行。

首个治理 PR 已合入默认分支 `master`，并快进回流至 `dev`。`Candidate Quality` 门禁的检查来源已绑定 GitHub Actions。维护者已确认 [RadishChat Source-Available License 1.0](../../LICENSE)。[远端治理记录](../records/2026-11-14-planning-baseline.md#remote-bootstrap) · [专题地图](../topics/README.md)
