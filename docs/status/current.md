# 当前状态

规划更新日期 2026-12-12。[12 月 11 日开发复核与 P3 本机出口](../records/2026-12-11-development-review.md) · [LOCK-03 首片评审草案](../planning/lock-03-first-slice.md)

**P2 候选 `fd6232d` 已通过本机联合验收。** 同一 Linux ARM64 镜像完成 HTTPS 双实例验证，覆盖独立 Bot 接入与撤权、账号恢复、举报停用、受控导出、到期清理、快照恢复及固定样本迁移至 SQLite v11。[P2 候选联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)

当前稳定候选 `6fc2d1e` 已合入 `master` 并回流 `dev`。WEB-02 的四项本机证据已汇总，同一候选已完成 HTTPS 小群、备份恢复以及举报停用、账号恢复和受控导出的本机演练。当前按单人本机推进，真实内测等待受邀成员和目标实例。[稳定化 PR #4](https://github.com/laugh0608/RadishChat/pull/4) · [WEB-02 验收汇总](../records/2026-12-01-web-02-acceptance.md) · [本机维护复验](../records/2026-12-01-p2-small-group-rehearsal.md#maintenance-rehearsal)

同一候选上的独立 `pingbot` 已验证群主安装、跨账号审批、窄屏命令、轮换后续读及撤权。已发送的 Bot 回复在撤权后仍随群历史保留。[独立 Bot 复验](../records/2026-12-01-p2-small-group-rehearsal.md#bot-rehearsal)

P3 的 LOCK-01 已在隔离 Go/SQLite 与 Chrome 中验证原子投递、撤销、回滚、重载后原样重试和离线游标补拉。浏览器恢复原确认后，SDK 可能再次给出原信封。探针丢弃旧的出站加密会话，换钥后继续发送。实际 Go 页面已验证 WASM 的限定 CSP、同源资源和加载失败回退。[投递集成记录](../records/2026-12-07-lock-01-delivery-integration.md) · [浏览器集成验证](../records/2026-12-07-lock-01-browser-integration.md)

设备登记与一次性密钥领取已通过 Go HTTPS 本机验收。SQLite v13 与锁定的 Matrix WASM 已在隔离 Chrome 跑通独立房间、真实双端 SAS、密文及信封原子提交、同设备标签页互斥、重载重试、离线补拉和撤销后换钥。加密 API 为显式启用的试验入口。[设备登记验收](../records/2026-12-07-lock-01-device-keys.md) · [双端确认与加密私聊验收](../records/2026-12-07-lock-01-confirmed-chat.md)

LOCK-01 第三批已通过本机验收。SQLite v14 记录保管于服务器的加密备份版本，恢复后的旧账号与旧版本由维护者按独立记录分别放行。Chrome 验证了错误材料被拒、只恢复前两条已备份消息，以及新代次完成双端确认后继续收发。候选镜像在本机 Caddy HTTPS 下验证了备份、恢复和账号隔离。[设备与实例恢复验收](../records/2026-12-07-lock-01-recovery.md)

当前开发验收使用单台 Mac、本机回环 HTTPS、临时 CA 和隔离浏览器。LOCK-01 加密私聊首片已完成本机验收，覆盖证书信任和主机名校验、双端核对、加密收发、回执重试、换机、历史恢复及配置回滚。候选由双开关控制，正式能力通告保持关闭。[本机 HTTPS 验收](../records/2026-12-07-lock-01-target-preflight.md)

LOCK-02 首片已完成生产 Web、回环 HTTPS 与 SQLite v15 快照联合验收。逐条发送后 24 小时到期，覆盖准确回执重试、离线补拉、页面到期移除、迟到响应和混合密钥备份。恢复只返回获准的非限时历史。新建限时消息的候选开关默认关闭。[首片联合验收](../records/2026-12-11-lock-02-web.md)

LOCK-03 已完成锁定 SDK 的收件人试验和三账号回环 Chrome 探针。SDK 同批生成了群外受信任设备的信封。夹具筛选到准入设备，混合请求整批未确认，换钥后可继续收发。成员变更、换机、重试与旧快照隔离已在夹具验证，产品实现待开始。[隔离探针记录](../records/2026-12-11-lock-03-group-probe.md)

<a id="next-actions"></a>

## 接下来的事项

1. **LOCK-03 本轮限于三人群实施合同评审。** 写明拟解决的沟通问题，结合已有隔离探针评估收件人边界和维护成本，按[评审范围与出口](../planning/lock-03-first-slice.md#review-decision)记录是否建议实施、缩小范围或暂缓。评审结束后单独决定是否实施。P3 继续按[既定条件](../planning/project-plan.md#里程碑与阶段出口)验收一对一加密私聊和限时消息。
2. **具备目标实例、受邀成员和授权时优先验证日常小群。** 使用同一候选，让成员完成一次原本就要进行的讨论。记录能否自行入群、离线后接上话题、有无漏读或重试困惑、哪里需要协助以及是否愿意继续用。维护者另验备份恢复和数据治理，Bot 开发者按公开说明复核接入与撤权。依据实际 HTTPS 入口、浏览器和辅助技术独立复核 LOCK-01/02 放行条件。条件未齐时保留本机候选状态，内测不依赖 LOCK-03 实现。[小群内测步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance) · [外部部署复核](../../deploy/README.md#lock-01-target-acceptance)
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
