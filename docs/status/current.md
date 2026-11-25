# 当前状态

规划更新日期 2026-11-25。

**P2 候选 `fd6232d` 已通过本机联合验收。** 同一 Linux ARM64 镜像完成 HTTPS 双实例验证，覆盖独立 Bot 接入与撤权、账号恢复、举报停用、受控导出、到期清理、快照恢复及固定样本迁移至 SQLite v11。[P2 候选联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)

## 接下来的事项

1. 在 `dev` 继续单人可验收的 [WEB-02](../topics/clients.md#web-02) 开发。下一项从登录入口复核输错密码后的读屏提示和键盘纠错，再对照登录、导航、消息和错误恢复四项要求，汇总本机验收结果。[已有的登录与键盘验收](../records/2026-11-25-web-keyboard-navigation.md)
2. 有受邀成员和目标实例时，再安排受控小群内测。开放前确认 HTTPS 入口、邀请准入、维护权限及备份恢复。让小群完成一件原本就要商量的事，观察成员是否再次使用、断线后能否接上原话题，再据此评估讨论串等候选能力。[阶段出口](../planning/project-plan.md#里程碑与阶段出口) · [部署步骤](../../deploy/README.md)
3. 发版或项目所有者主动要求合入 `master` 时，按实际候选复核与 `fd6232d` 的产品差异及验收证据。[稳定化与回流](../adr/0002-branch-pr-rulesets.md#稳定化与回流)

## 已有验收与待安排事项

P2 Web 的实时连接状态、键盘聊天主流程及普通群正文和 Bot 权限提示已通过桌面与窄屏验收。普通成员进入群聊时的隐私说明、逐个 Bot 的权限和移除后的播报也已通过 Firefox 与 Orca 复验。[WEB-02](../topics/clients.md#web-02) · [普通成员验收](../records/2026-11-25-web-group-bot-privacy.md) · [读屏验收](../records/2026-11-25-web-screen-reader.md)

当前会话的后台新消息标题已通过 Chrome、Safari 双账号互发验收，覆盖历史分页、断线补拉、返回会话和撤权后的标题。[后台标签页验收](../records/2026-11-25-web-background-title.md)

桌面私聊与窄屏群聊已通过 Chrome 与 Orca 的连接状态读屏复核，覆盖浏览器离线、实时连接单独中断、恢复同步和编辑连续性。[连接状态读屏验收](../records/2026-11-25-web-connection-speech.md)

上述两个场景也已验证发送确认丢失时的恢复。对方已收到消息时，Orca 播报一次草稿保留和重试提示，焦点与光标位置保留，键盘重试后双方历史各有一条消息。[发送确认丢失读屏验收](../records/2026-11-25-web-send-retry-speech.md)

刷新后重新打开会话，Chrome 的编辑框说明和发送按钮能区分普通草稿与待确认草稿。桌面私聊和窄屏群聊均验证了原样重试只保留一条消息。[草稿恢复与键盘重试验收](../records/2026-11-25-web-keyboard-navigation.md#restored-drafts)

普通成员编辑群消息时被移出的场景已通过 Chrome 与 Orca 的桌面、窄屏验收。撤权提示播报一次，焦点回到列表，成员可用键盘进入私聊并继续发消息。[成员撤权读屏验收](../records/2026-11-25-web-keyboard-navigation.md#membership-loss-speech)

首次发起私聊时，用户名错误已关联到输入框。Chrome 与 Orca 验证了从空列表听取错误、修正用户名、打开私聊并送达第一条消息的过程。[首次私聊纠错验收](../records/2026-11-25-web-keyboard-navigation.md#first-direct-recovery)

**P1 Web 聊天与自部署内测的候选版本已通过本机联合验收。** 本地检查基线、合成预览 v1 样本、默认准入与本地会话、公网邀请码、私聊唯一性和成员操作、外部登录禁用复验已通过单项验收。[基线和迁移样本](../records/2026-11-14-p1-local-baseline.md) · [本地会话验收](../records/2026-11-15-auth-local-sessions.md) · [邀请码验收](../records/2026-11-15-auth-invite.md) · [会话与成员验收](../records/2026-11-15-msg-room-membership.md) · [外部登录禁用验收](../records/2026-11-15-auth-oidc-disabled.md)

群成员本次加入边界和 SQLite v2 迁移已联合通过验收。消息确认与重试、Markdown 正文与渲染、分页与补拉已通过单项验收。[迁移与历史授权记录](../records/2026-11-15-membership-sqlite-v2.md) · [消息确认与 Markdown 验收](../records/2026-11-15-message-confirmation-markdown.md) · [分页与补拉验收](../records/2026-11-15-message-paging-sync.md)

Web 本地准入与聊天主路径、发送恢复与撤权已通过单项验收。[桌面与窄屏 Web 验收](../records/2026-11-15-web-local-chat.md) · [Web 恢复与成员资格验收](../records/2026-11-15-web-recovery.md)

完整多阶段候选镜像和本机 HTTPS 双实例已通过单项验收。Linux ARM64 候选标签为 `radishchat:p1-ops-01-03-20261115`。[部署说明](../../deploy/README.md) · [候选镜像与 HTTPS 验收](../records/2026-11-15-candidate-https.md)

独立实例切换、备份恢复和固定 v1 样本的迁移失败回退已通过本机验收。本轮 Linux ARM64 候选标签为 `radishchat:p1-web-switch-restore-20261115`。[维护步骤](../../deploy/README.md#sqlite-backup-restore) · [验收记录](../records/2026-11-15-instance-switch-and-restore.md)

候选 `8809752` 的 `Candidate Quality` 与三个必需作业均通过，同一镜像完成了本机 HTTPS 双实例、聊天、固定样本迁移和备份恢复复验。本批以本机结果验收，公网入口另行安排。[P1 本机联合验收记录](../records/2026-11-15-p1-local-joint-acceptance.md)

P1 已以合并提交 `3af1b55` 合入 `master` 并回流 `dev`。[稳定化 PR #3](https://github.com/laugh0608/RadishChat/pull/3)

真实 Radish 登录的独立验收延期。等 Radish 侧有稳定实例且具备测试发行方、独立客户端、受控测试身份与 HTTPS 回调后，再按 [AUTH-02](../topics/identity.md#auth-02)安排。P1 使用本地账号放行。

首个治理 PR 已合入默认分支 `master`，并快进回流至 `dev`。`Candidate Quality` 门禁的检查来源已绑定 GitHub Actions。维护者已确认 [RadishChat Source-Available License 1.0](../../LICENSE)。[远端治理记录](../records/2026-11-14-planning-baseline.md#remote-bootstrap) · [专题地图](../topics/README.md)
