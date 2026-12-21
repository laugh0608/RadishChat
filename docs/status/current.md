---
maintenance: living
---

# 当前状态

复核日期 2026-12-21。[接下来的事项](#next-actions) · [12 月 15 日提交与架构复核](../records/2026-12-15-development-review.md) · [同地址回退修复评审](../planning/same-origin-rollback.md) · [普通小群升级与回退](../records/2026-12-15-group-upgrade-rollback.md) · [P3 稳定化与回流](../records/2026-12-15-p3-stabilization.md) · [LOCK-03 立项评审](../records/2026-12-15-lock-03-project-review.md)

**当前稳定主线为 `b5bb988`。** [PR #5](https://github.com/laugh0608/RadishChat/pull/5) 的四项检查通过，候选 `9a159bc` 已合入 `master` 并快进回流至 `dev`。加密私聊和 24 小时限时消息已通过本机首片验收。候选开关默认关闭，正式能力位 `endToEndEncryption` 保持 `false`。目标环境与真实成员仍待复验。[本机出口与放行条件](../records/2026-12-11-development-review.md#p3-本机出口)

<a id="next-actions"></a>

## 接下来的事项

[阶段出口](../planning/project-plan.md#milestones) · [小群观察项](../planning/project-plan.md#success) · [跨专题依赖](../planning/project-plan.md#priorities)

1. **本机下一项先验证 OPS-01-05 旧版兼容性。** 按[验收矩阵](../planning/same-origin-rollback.md#validation)给[升级演练](../../testdata/group-upgrade/run-acceptance.py)增设独立模式。沿用 P2 `6fc2d1e` 和 P3 `b5bb988`，只在 P2 恢复后、启动前的临时合成 v11 副本上逐行更换普通成员资格标识。保留成员、加入下界和消息，验证后再决定产品改动。
   - 保留跨端口和 `--same-origin` 原对照。正常升级仍须原样重试取回第 5 条，跨两页补齐 51 条。模拟恢复后，用新登录分别携带两次入群的旧资格发起读写，预期均返回 `404` 且无业务写入。省略资格头的请求仍按当前授权处理。
   - 恢复库写到第 6、58、59 条时分别让旧页重连，交替让旧资格的 `404` 和新清单先返回。每轮最终逐条比对第 4–59 条。逐页检查存储、输入框、重试按钮和实际 POST，确认第 57、58 条旧请求未重发。
   - 单列入口响应和实际脚本版本，核对普通刷新是否因 `304` 沿用 P3。历史、草稿和入口分别给出结论。
2. **具备目标实例、受邀成员和授权时优先验证日常小群。** 让成员完成一次实际讨论，观察受邀注册、群主加人后找到会话、断线续聊、漏读与重试、需要协助的步骤和回访意愿。维护者另验备份恢复和数据治理，Bot 开发者复核接入与撤权。若成员因正文可见范围转述或放弃讨论，按[重审条件](../records/2026-12-15-lock-03-project-review.md#revisit)记录脱敏反馈。[小群内测步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance)
3. **P3 保留本机候选状态。** 拟对外放行时，用同一待放行产物在目标 HTTPS 入口复核资源、回滚和隐私提示，再按成员实际设备、浏览器与辅助技术验证 LOCK-01/02。当前各项本机证据沿用其原版本。整体撤回时同时关闭设备、Web 与限时发送三项，数据库回退按[新卷恢复步骤](../../deploy/README.md#sqlite-backup-restore)单独处理。[版本与证据](../records/2026-12-15-p3-stabilization.md) · [外部部署复核](../../deploy/README.md#lock-01-target-acceptance)

[讨论串与话题组织](../topics/messaging.md#msg-07)与[三人加密群](../topics/privacy.md#lock-03)均未立项，分别看话题跟进困难和共同保密讨论需求。

## 近期批次流水

**原 HTTPS 地址回退的修复方案已评审，问题尚未修复。** `153e4e0` 记录了两页共享新登录后，晚恢复的页面仍显示 53 条旧正文、漏读同号消息并保留旧重试入口。两个页面普通刷新时还因 `304` 沿用 P3 入口。`59fd897` 记录了 [OPS-01-05 评审](../topics/deployment.md#ops-01-05)，建议只在恢复副本中更新普通成员资格标识，保留原成员和历史下界。入口缓存独立处理。产品实施待开始。[复现及评审基线](../records/2026-12-15-same-origin-rollback.md#review) · [现行维护提示](../../deploy/README.md#sqlite-backup-restore)

**普通小群从 P2 升级到 P3 及跨端口回退已通过本机验收。** `3dce7a5` 记录了验证脚本和结果。`6fc2d1e` 的 v11 原卷由 `b5bb988` 升至 v15，重入边界不变，丢失回执的原请求只产生一条消息，离线 51 条跨两页补齐。用 P2 在独立卷恢复升级前备份，旧会话失效，重新登录后只能读到备份时的获准历史。加密候选开关关闭。[实测与复跑](../records/2026-12-15-group-upgrade-rollback.md)

**P2 候选 `fd6232d` 已通过本机联合验收。** 同一 Linux ARM64 镜像完成 HTTPS 双实例验证，覆盖独立 Bot 接入与撤权、账号恢复、举报停用、受控导出、到期清理、快照恢复及固定样本迁移至 SQLite v11。[P2 候选联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)

P2 稳定候选 `6fc2d1e` 已合入 `master` 并回流 `dev`。WEB-02 的四项本机证据已汇总，同一候选已完成 HTTPS 小群、备份恢复以及举报停用、账号恢复和受控导出的本机演练。当前按单人本机推进，真实内测等待受邀成员和目标实例。[稳定化 PR #4](https://github.com/laugh0608/RadishChat/pull/4) · [WEB-02 验收汇总](../records/2026-12-01-web-02-acceptance.md) · [本机维护复验](../records/2026-12-01-p2-small-group-rehearsal.md#maintenance-rehearsal)

同一候选上的独立 `pingbot` 已验证群主安装、跨账号审批、窄屏命令、轮换后续读及撤权。已发送的 Bot 回复在撤权后仍随群历史保留。[独立 Bot 复验](../records/2026-12-01-p2-small-group-rehearsal.md#bot-rehearsal)

P3 的 LOCK-01 已在隔离 Go/SQLite 与 Chrome 中验证原子投递、撤销、回滚、重载后原样重试和离线游标补拉。浏览器恢复原确认后，SDK 可能再次给出原信封。探针丢弃旧的出站加密会话，换钥后继续发送。实际 Go 页面已验证 WASM 的限定 CSP、同源资源和加载失败回退。[投递集成记录](../records/2026-12-07-lock-01-delivery-integration.md) · [浏览器集成验证](../records/2026-12-07-lock-01-browser-integration.md)

设备登记与一次性密钥领取已通过 Go HTTPS 本机验收。SQLite v13 与锁定的 Matrix WASM 已在隔离 Chrome 跑通独立房间、真实双端 SAS、密文及信封原子提交、同设备标签页互斥、重载重试、离线补拉和撤销后换钥。加密 API 为显式启用的试验入口。[设备登记验收](../records/2026-12-07-lock-01-device-keys.md) · [双端确认与加密私聊验收](../records/2026-12-07-lock-01-confirmed-chat.md)

LOCK-01 第三批已通过本机验收。SQLite v14 记录保管于服务器的加密备份版本，恢复后的旧账号与旧版本由维护者按独立记录分别放行。Chrome 验证了错误材料被拒、只恢复前两条已备份消息，以及新代次完成双端确认后继续收发。候选镜像在本机 Caddy HTTPS 下验证了备份、恢复和账号隔离。[设备与实例恢复验收](../records/2026-12-07-lock-01-recovery.md)

当前开发验收使用单台 Mac、本机回环 HTTPS、临时 CA 和隔离浏览器。LOCK-01 加密私聊首片已完成本机验收，覆盖证书信任和主机名校验、双端核对、加密收发、回执重试、换机、历史恢复及配置回滚。候选由双开关控制，正式能力通告保持关闭。[本机 HTTPS 验收](../records/2026-12-07-lock-01-target-preflight.md)

LOCK-02 首片已完成生产 Web、回环 HTTPS 与 SQLite v15 快照联合验收。逐条发送后 24 小时到期，覆盖准确回执重试、离线补拉、页面到期移除、迟到响应和混合密钥备份。恢复只返回获准的非限时历史。新建限时消息的候选开关默认关闭。[首片联合验收](../records/2026-12-11-lock-02-web.md)

**LOCK-03 三人加密群已完成立项评审，建议暂缓。** `9e577a4` 记录了评审结论。项目所有者确认暂无优先场景。三批隔离验证已结束，保留每人一台设备的草案，未进入产品编码。[立项评审与重审条件](../records/2026-12-15-lock-03-project-review.md) · [实施合同](../planning/lock-03-implementation-contract.md#review-decision)

第一批 `22bab5d` 验证了受限领钥、缺失目标时停止发送及重载补领。C1 离线积压至试验上限 1,000 份后，20 页解密确认再重试仅新增一条。[早期探针](../records/2026-12-11-lock-03-group-probe.md) · [第一批证据与限制](../records/2026-12-15-lock-03-restricted-delivery.md)

第二批 `fea48a1` 在无私聊配对的情况下完成三对 SDK 核对。换机后 B2 从第 8 条开始接收，无法继承 B1 的未确认批次或待发请求。设备撤销与账号停用走现有实现，群资格和队列清理由临时库触发器联动。两处故障回滚和双标签页重试通过。[第二批证据与限制](../records/2026-12-15-lock-03-membership.md)

第三批 `878b02e` 在同一设备上验证混合密钥备份。原始 SDK 批次被拒，夹具按房间和会话筛选后只恢复了两条非限时私聊。恢复移除 C 前的快照并分步放行账号和私聊版本后，旧群与旧请求仍隔离。三人重新登记设备、建群和核对后均可收发。LOCK-01/02 生产 Web 回归通过。[第三批证据与限制](../records/2026-12-15-lock-03-backup-isolation.md)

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
