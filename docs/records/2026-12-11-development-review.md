# 2026-12-11 开发复核与 P3 本机出口

按上海时间复核 `dev` 上 2026-12-11 的六条提交，范围为 `29c58c0..9e85c53`。LOCK-02 完成 Go/SQLite v15 与生产 Web 的本机联合验收，LOCK-03 完成收件人试验和三账号隔离探针。本次收尾单独提交文档，次序见当前状态。[上次复核](2026-12-07-development-review.md) · [接下来的事项](../status/current.md#next-actions)

| 提交 | 结果 |
| --- | --- |
| `3c9f880` | 写明 24 小时起算、到期后补拉、旧快照与设备副本的边界，以及首片验收表。[首片合同](../planning/lock-02-first-slice.md) |
| `4280174` | 用真实 SDK 和隔离浏览器验证独立会话、到期批次及混合备份行为。[隔离探针](2026-12-11-lock-02-expiry-probe.md) |
| `49c797a` | 接入 SQLite v15、绝对到期时间、原回执、密文和信封过滤及恢复范围。[后端验证](2026-12-11-lock-02-backend.md) |
| `7783a44` | 完成生产 Web 的限时收发、离线补拉、到期移除和旧快照联合验收。[Web 联合验收](2026-12-11-lock-02-web.md) |
| `db58000` | 复核 P3 本机出口与目标环境边界，形成独立三人加密群评审草案。[LOCK-03 评审草案](../planning/lock-03-first-slice.md) |
| `9e85c53` | 复现 SDK 同批生成群外受信任设备的信封。在 Node 和隔离 Chrome 验证只投递准入信封、混合请求整批未确认及换钥后收发。Chrome 另验证成员变更、换机、原样重试和旧快照隔离。[LOCK-03 隔离探针](2026-12-11-lock-03-group-probe.md) |

## P3 本机出口

| 规划条件 | 本机证据 |
| --- | --- |
| 设备信任、离线与重试 | LOCK-01 在真实双端 SAS 后收发，覆盖冻结请求原样重试、断网补拉和同账号标签页互斥。LOCK-02 验证重试携带原期限及空批次可确认。[双端确认与投递](2026-12-07-lock-01-confirmed-chat.md) · [限时 Web 联合验收](2026-12-11-lock-02-web.md) |
| 换机、设备撤销与恢复 | 被撤销设备失去实时资格，保留设备经轮换继续收发。替换设备须重新确认。旧快照经支持的恢复命令产生新代次并隔离账号与备份版本，经过放行的恢复材料只能打开备份覆盖的历史。LOCK-02 联验覆盖限时和非限时混合备份、到期前后的快照恢复及旧请求拒绝。[设备与实例恢复](2026-12-07-lock-01-recovery.md) · [限时恢复](2026-12-11-lock-02-web.md) |
| 消失语义 | 24 小时从服务端首次成功提交起算。到期后停止通过接口提供密文和待投递信封，页面移除限时正文。单条读取与补拉能处理到期交错，迟到的响应不会让正文重新出现。应用约定覆盖服务端和 Web 的行为，设备先前取得的副本仍可能保留，原始快照也可能留有到期前的密文。[限时消息合同](../planning/lock-02-first-slice.md) |
| 普通与加密区分、服务端及 Bot 可见范围 | 加密私聊使用独立入口、设备资格和密文历史。代码和测试核对 SSE、普通历史、Bot、维护导出及日志的可见边界。服务器仍可见参与账号、设备、公钥、投递和到期时间等元数据。保障依赖实际交付的 Web 代码和当前浏览器可信。[Web 候选验收](2026-12-07-lock-01-web.md) · [交付信任](../planning/lock-01-implementation-contract.md#web-delivery) |

两项首片均达到本机验收出口。LOCK-01 的反代和资源预检证据来自较早的候选镜像，LOCK-02 的联合验收使用 `7783a44` 所含生产 Web 与本机 Go 回环 HTTPS。放行时由维护者使用同一待放行产物在实际入口复核 TLS、主机名、资源摘要、WASM、CSP 和回滚，再和受邀成员复验离线、撤权、恢复、到期、隐私提示及所用辅助技术。项目所有者根据这些结果决定放行范围。真实成员和目标环境的验收继续待安排。[整体规划](../planning/project-plan.md#里程碑与阶段出口) · [LOCK-01 镜像验收](2026-12-07-lock-01-target-preflight.md) · [目标环境复核](../../deploy/README.md#lock-01-target-acceptance)

## 候选开关与回退

- 在受控实例上，设备开关 `RADISHCHAT_LOCK01_DEVICE_KEYS` 管理 HTTPS 加密 API。启用 `RADISHCHAT_LOCK02_TIMED_MESSAGES` 需先开启设备接口。Web 候选另需 `RADISHCHAT_LOCK01_WEB`，并在限时开关同时启用时通告 `timedEncryptedChatPreview`。正式能力位 `endToEndEncryption` 保持关闭。[候选配置](../../deploy/README.md#lock-01-web-preview) · [能力响应](../api/v1.md)
- 暂停新建限时消息时关闭限时开关，已有消息继续按原期限失效。保留加密 Web 服务时使用能处理到期读取和空批次的版本。整项加密 Web 回退及数据库版本回退分别按既有流程验证。退回不支持 v15 的版本时使用对应的升级前备份恢复到新路径，并复核旧会话和授权是否已失效。[备份与回退](../../deploy/README.md#sqlite-backup-restore) · [限时 Web 实测](2026-12-11-lock-02-web.md)

## 文档与架构复核

- Go 服务共用每分钟运行的留存任务。Bot 事件清理继续推进各安装的游标边界，加密消息清理在独立事务批次清空到期密文并删除信封。授权读取在到期点直接停止提供密文，无需等后台批次。架构图同步运行节点、SQLite v15 与 LOCK-02 的依赖。[架构与进度图](../architecture/architecture-map.html) · [留存任务](../../internal/chat/bot_event_cleanup.go) · [到期清理](../../internal/chat/encryption_expiry.go)
- API 与部署说明明确限时发送和 Web 候选各自的开关，也补记备份副本可能保留制作时尚未清理的密文。受支持的恢复交付新实例代次，并按备份版本排除限时历史。Web 专题补记逐条启用、限时标记和重新核对服务器时间后的显示范围。[API v1](../api/v1.md#encrypted-direct-chat) · [SQLite 备份恢复](../../deploy/README.md#sqlite-backup-restore) · [Web 专题](../topics/clients.md#web-02)
- LOCK-03 进度归在后续专题。探针验证使用合成账号、夹具准入和预置的 SDK 信任。群内 SAS、正式设备撤权和密钥备份排除留待产品实现。整体规划的 P3 出口仍是一对一加密私聊与选定的消失语义。[LOCK-03 证据](2026-12-11-lock-03-group-probe.md) · [整体规划](../planning/project-plan.md#里程碑与阶段出口)

收尾通过 SDK 收件人探针、Go 回归、带浏览器标签的 Go 静态检查和仓库检查。12 月 11 日的 Chrome 回环探针、LOCK-01/02 生产 Web 回归和快照结果沿用各自的同日记录。本次文档提交只修改文字和架构节点数据，今天停在 LOCK-03 实施合同评审前。[验证命令](2026-12-11-lock-03-group-probe.md#复跑) · [接下来的事项](../status/current.md#next-actions)
