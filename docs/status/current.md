# 当前状态

规划更新日期 2026-12-07。[当日验证与架构复核](../records/2026-12-07-lock-01-delivery-integration.md)

**P2 候选 `fd6232d` 已通过本机联合验收。** 同一 Linux ARM64 镜像完成 HTTPS 双实例验证，覆盖独立 Bot 接入与撤权、账号恢复、举报停用、受控导出、到期清理、快照恢复及固定样本迁移至 SQLite v11。[P2 候选联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)

当前稳定候选 `6fc2d1e` 已合入 `master` 并回流 `dev`。WEB-02 的四项本机证据已汇总，同一候选已完成 HTTPS 小群、备份恢复以及举报停用、账号恢复和受控导出的本机演练。当前按单人本机推进，真实内测等待受邀成员和目标实例。[稳定化 PR #4](https://github.com/laugh0608/RadishChat/pull/4) · [WEB-02 验收汇总](../records/2026-12-01-web-02-acceptance.md) · [本机维护复验](../records/2026-12-01-p2-small-group-rehearsal.md#maintenance-rehearsal)

同一候选上的独立 `pingbot` 已验证群主安装、跨账号审批、窄屏命令、轮换后续读及撤权。已发送的 Bot 回复在撤权后仍随群历史保留。[独立 Bot 复验](../records/2026-12-01-p2-small-group-rehearsal.md#bot-rehearsal)

P3 的 LOCK-01 已完成首轮本机投递集成。Matrix Rust Crypto WASM 生成的实际密文和定向信封通过现有 Go 会话与成员授权，在同一 SQLite 写事务处理。正常投递、发送与撤销的两种顺序、部分写入回滚和确认丢失重试均已实测。设备确认和密钥目录使用隔离夹具，浏览器路径待验证。[投递集成记录](../records/2026-12-07-lock-01-delivery-integration.md) · [协议选型评审](../records/2026-12-01-lock-01-protocol-review.md)

## 接下来的事项

1. 继续做 LOCK-01 浏览器验证。用独立浏览器配置验证待发请求重载后原样重试、离线设备补拉并解密，以及客户端导入后推进游标。再用实际 Go 页面和 Web 构建核对同源 WASM、CSP、加载耗时与失败路径，评审是否处理 SDK 的 `m.room_key.withheld` 事件。[投递集成记录](../records/2026-12-07-lock-01-delivery-integration.md) · [集成验收条件](../records/2026-12-01-lock-01-protocol-review.md#integration-gate)
2. 受邀成员、目标实例与维护者就绪后安排 P2 内测。开放前核对实际 HTTPS、邀请码、维护权限和备份恢复。在目标实例补做成员所用浏览器与辅助技术复验，然后观察小群完成实际沟通后的回访、断线续聊表现。[小群内测步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance) · [阶段出口](../planning/project-plan.md#里程碑与阶段出口)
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
