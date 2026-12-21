---
maintenance: living
status: partial
statusNote: P1 本机基线与 P2 小群键鼠内测已完成，P2 真人观察及 P3 目标放行待验，P4 尚未开工。
---

# RadishChat 项目整体规划

2026-12-21 复核。优先让普通小群在断线、升级和恢复后可靠续聊。近期任务看[当前状态](../status/current.md#next-actions)，实施归属看[专题地图](../topics/README.md)，依赖和证据见[架构与进度图](../architecture/architecture-map.html)。

## 产品目标

朋友和小群成员可以在自己选择的服务器上注册独立账号、私聊、建立小群并收发 Markdown。成员离线后能接上原话题，维护者能够备份、恢复和升级同一实例，向成员说明历史与隐私边界。

RadishChat 专注独立的在线即时通讯。RadishNexus 承接团队协作，包括工单、决策和协作文档。Radish 承接社区内容与互动，保留社区内的聊天，可为 RadishChat 提供账号与后续入口。RadishLink 专注无网通信。每个 RadishChat 实例分别拥有账号、会话、成员关系、消息记录和设备授权。官方服务与自部署服务使用同一面向客户端的能力契约。

长期目标是让日常聊天好用，让第三方通过公开 Bot API 扩展聊天能力，让用户能理解并选择更强的私聊保护。支付、商城、小程序、内容广场、游戏和超级应用生态均在产品范围之外。语音视频、大型公开频道、联邦与跨实例迁移暂未排期。

<a id="success"></a>

### 受邀小群如何判断体验

[本机键鼠内测](../records/2026-12-21-p2-small-group-ui.md)可验证成员能否从界面完成讨论、恢复和重试。真人反馈另记，由受邀成员完成一次原本就要进行的讨论。维护者只记录脱敏的结果与需要帮助的步骤，未观察到的行为单列为未知。

| 观察点 | 判断依据 |
| --- | --- |
| 准入和入群 | 成员能使用实例邀请码注册或以已有账号登录。群主按用户名加人后，成员能自行找到会话并说明可见历史从何处开始。 |
| 断线和重试 | 断线后能接续话题，确认不明时知道如何核对和重试。消息丢失、重复、越权或混读分别记录并定位，不能用“已连接”代替历史对照。 |
| 隐私理解 | 成员能说明普通正文对实例和备份持有者可见、Bot 只获得明确授权的内容。设备核对仅在另行启用 P3 候选时观察，普通群内测记为不适用。 |
| 持续使用 | 记录成员是否回来续聊、是否需要协助，在哪一步转用其他工具及原因。将反复出现的问题交给相应子专题评审。 |

## 技术与产品边界

- **实例与身份。** Go 单进程、同源 React Web、SQLite 和 REST/SSE 为当前基线。账号、会话、数据、设备及 Bot 授权按实例隔离。本地账号独立可用。可选 OIDC 以 `issuer + sub` 关联身份，已有合成发行方测试，真实 Radish 登录按 [AUTH-02](../topics/identity.md#auth-02) 独立验收。
- **聊天与扩展。** 服务端在每次读写时复核成员资格。普通群历史按本次加入边界授权，SSE 仅提示同步。普通消息由服务端保存正文。Bot 有独立身份和群安装授权，撤权停止新访问，既有回复遵循普通历史规则。
- **隐私。** [LOCK-01](../topics/privacy.md#lock-01) 首片采用 Matrix Rust Crypto WASM，两名本地成员各用一台核对过的 Web 设备。登录、设备信任与历史恢复分别授权。可信 Web 代码和浏览器是前提。[LOCK-02](../topics/privacy.md#lock-02) 只覆盖独立加密私聊中逐条选择、首次成功提交后 24 小时到期。接收方已得副本和原始快照可能保留数据。

<a id="milestones"></a>

## 里程碑与阶段出口

阶段编号用于追溯。执行状态对应本行出口，P1 以本机基线为界。源码合入、本机验收、目标环境复验、真人使用及正式发布分别记证。下表的提交标识只对应各自记录的范围。

| 阶段与出口 | 源码与本机证据 | 目标环境 | 真人使用 | 发布 |
| --- | --- | --- | --- | --- |
| P0 **已完成** · 定义与治理。范围、专题、协作和首片决策可追溯 | [治理基线](../records/2026-11-14-planning-baseline.md#remote-bootstrap)与 [BASE-02](../topics/foundation.md#base-02) 已确认，规则持续维护 | 远端规则有启用记录 | 不适用 | 不适用 |
| P1 **已完成** · Web 聊天和自部署。通过[本地账号矩阵](first-web-slice.md#p1-acceptance) | [`8809752` 本机双实例](../records/2026-11-15-p1-local-joint-acceptance.md)覆盖准入、收发、撤权、固定 v1 迁移及恢复。PR #3 以 `3af1b55` 合入回流 | 公网入口与证书待验 | 转 P2 内测 | 未发布 |
| P2 **进行中** · 群聊扩展与内测。第三方按公开文档接入、轮换和撤销 Bot，维护者完成准入、举报、停用与数据处理 | [`fd6232d` 联验](../records/2026-11-17-p2-local-joint-acceptance.md)。[PR #4 回流](../records/2026-12-01-development-review.md)后用 `6fc2d1e` 完成[小群、维护和 Bot 演练](../records/2026-12-01-p2-small-group-rehearsal.md)。`e88b411` 通过[三人键鼠内测](../records/2026-12-21-p2-small-group-ui.md)，随后完成[Bot 授权刷新复验](../records/2026-12-21-bot-installation-sync.md)。`192e4f6` 通过[独立 Bot、实例治理和 v15 恢复联验](../records/2026-12-21-p2-bot-governance.md) | 目标实例及维护、Bot 复验待安排 | [受邀讨论和回访](#success)待观察 | 未发布 |
| P3 **进行中** · 一对一加密私聊与限时消息。设备核对、换机、撤销、离线、恢复、到期和可见范围分别通过 | [`f0bac54` 镜像与 `7783a44` Web 联验范围](../records/2026-12-15-p3-stabilization.md#验收证据及适用版本)不同。PR #5 以 `b5bb988` 合入回流，候选默认关闭 | 同一待放行产物待验[交付与回滚](../../deploy/README.md#lock-01-target-acceptance)及[限时行为](../../deploy/README.md#lock-02-target-acceptance) | 真实设备、浏览器和辅助技术待验 | 未放行，正式能力位为 `false` |
| P4 **待开始** · Flutter。一个安装包接入官方和自部署实例 | 规划中，尚无客户端交付 | 待用两个受支持实例核对协议兼容 | 目标真机验证实例隔离、重连、退出和通知隐私 | 分平台另验 |

<a id="priorities"></a>

## 推进顺序与依赖

[正常升级和跨端口回退](../records/2026-12-15-group-upgrade-rollback.md)及 [OPS-01-05 原地址恢复](../records/2026-12-21-ops-01-05.md#delivery)已有本机证据。目标实例仍需按实际版本组合复核授权历史、草稿与入口脚本。旧版命令和已打开的旧页面按[维护限制](../../deploy/README.md#sqlite-backup-restore)处理。

1. **日常小群优先。** 目标实例、受邀成员和授权齐备时，按[内测步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance)观察使用。维护者用合成数据验证治理和恢复，Bot 开发者复核接入与撤权。先处理可复现的续聊阻碍，再评审新增体验。
2. **P3 可独立复验。** 有放行目标时按上表复核同一产物，记录版本、失败和未测项。普通群可继续独立内测。LOCK-03 不属于 P3 出口。正式发布由项目所有者按 [OPS-03](../topics/deployment.md#ops-03) 单独决定。
3. **P4 等待接入契约。** 先由 [APP-01](../topics/clients.md#app-01) 联合 AUTH-01/04 和 OPS-03 明确原生登录、凭据、设备隔离与版本协商。再由 [APP-02](../topics/clients.md#app-02) 联合 MSG-02 评审离线同步、推送和通知隐私。Web Cookie 约定不自动延伸到原生端。

## 产品参考

参考 [Telegram 群组](https://telegram.org/faq#groups-and-channels)的日常沟通和 [Discord 讨论串](https://support.discord.com/hc/en-us/articles/4403205878423-Threads-FAQ)的话题组织。以下需求都需独立立项。

| 触发情形 | 评审入口 |
| --- | --- |
| 反复难以跟进并行话题，或需要长期分区 | 先评估[讨论串与按串关注](../topics/messaging.md#msg-07)，长期分区另评固定文字频道 |
| 反复需要纠错、引用、找回消息或传递文件 | 分别评估[回复与更正](../topics/messaging.md#msg-04)、[阅读与检索](../topics/messaging.md#msg-05)及[附件](../topics/messaging.md#msg-06)，先明确权限、留存、失败和兼容性 |
| 多人反复因正文可见范围拆分或放弃共同讨论，或项目所有者指定优先场景 | [LOCK-03 暂缓立项](../records/2026-12-15-lock-03-project-review.md#revisit)，重审核对负担、离线阻塞和备份隔离 |
| 有稳定发行方、独立客户端、受控身份、HTTPS 回调及联调授权 | [AUTH-02](../topics/identity.md#auth-02) 真实登录和外部身份恢复单独验收 |

## 首个实施批次

P1 的预览采用决定、开工顺序与验收矩阵保存在[首个 Web 批次合同](first-web-slice.md)。现行接口查 [API v1](../api/v1.md)，运维按[部署手册](../../deploy/README.md)执行。
