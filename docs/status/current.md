---
maintenance: living
---

# 当前状态

[2026-12-21 文档与架构复核](../records/2026-12-21-document-review.md)。最近合并基线为 [P3 合并及回流 `b5bb988`](../records/2026-12-15-p3-stabilization.md)。普通小群优先。加密私聊和 24 小时限时消息首片仅通过本机验收，默认关闭，`endToEndEncryption` 仍为 `false`。即使不开启候选，启动也会将旧库迁至 SQLite v15。[本地启动](../guides/quickstart.md) · [阶段出口](../planning/project-plan.md#milestones)

**[OPS-01-05](../topics/deployment.md#ops-01-05) 已通过本机配套版本联验。** 本版恢复命令更换普通成员资格标识，Web 重连复核账号和资格，普通刷新加载目标脚本。[六种重连时序与入口](../records/2026-12-21-ops-01-05.md#delivery) · [旧版问题复现](../records/2026-12-15-same-origin-rollback.md)

旧版恢复命令可能保留原资格，已打开的旧页面仍可能错标账号或混读。维护前核对未确认消息并关闭旧页面，恢复到新路径后用全新浏览器会话登录。按[备份与恢复手册](../../deploy/README.md#sqlite-backup-restore)核对目标脚本和授权历史。

<a id="next-actions"></a>

## 接下来的事项

**[P2 日常小群键鼠内测](../records/2026-12-21-p2-small-group-ui.md)已完成。** 在 `e88b411` 的本机 HTTPS 实例上，三个合成账号完成一次讨论、断网和回执丢失后的续聊、关闭注册后回访、移出重入。窄屏键盘还走通举报和 Bot 命令。内测发现的[跨账号授权刷新延迟](../records/2026-12-21-p2-small-group-ui.md#bot)已修复并通过[本机 HTTPS 复验](../records/2026-12-21-bot-installation-sync.md)。安装状态改变后，已打开的面板随同步提示重读清单，过期的预览响应会被丢弃。

**[独立 Bot 与实例治理联验](../records/2026-12-21-p2-bot-governance.md)已在本机完成。** `192e4f6` 通过命令回复、轮换续读、撤权重装、举报停用、账号恢复及受控导出。恢复到新卷后，三人原有历史与治理记录保留，旧会话和 Bot 授权失效，重新授权后可继续收发命令。

1. **P2 余项按目标环境和真人证据分别验收。** 目标实例和授权就绪后按[现有步骤](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance)核对 HTTPS、维护、备份恢复、独立 Bot 接入和撤权。成员实际使用时补记[隐私理解、回访和求助情况](../planning/project-plan.md#success)。
2. **拟放行 P3 时复验同一产物。** 用目标 HTTPS 入口及成员实际设备、浏览器和辅助技术复核 [LOCK-01](../../deploy/README.md#lock-01-target-acceptance) 与 [LOCK-02](../../deploy/README.md#lock-02-target-acceptance)。整体撤回须关闭设备、Web 和限时发送三项，旧版数据库恢复单独处理。

<a id="近期批次流水"></a>
<a id="已有验收与待安排事项"></a>

## 等待条件与验收依据

- 真实 [Radish 登录](../topics/identity.md#auth-02) 等待稳定发行方、独立客户端、测试身份与 HTTPS 回调。合成发行方仅覆盖本机路径。
- [讨论串](../topics/messaging.md#msg-07)按话题跟进困难评估。[三人加密群](../planning/lock-03-implementation-contract.md#review-decision)暂缓立项，出现反复的共同保密讨论需求或项目所有者指定场景时再审。
- 已验范围见 [P1 双实例](../records/2026-11-15-p1-local-joint-acceptance.md)、[P2 联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)、[小群升级与跨端口回退](../records/2026-12-15-group-upgrade-rollback.md)和 [P3 版本对照](../records/2026-12-15-p3-stabilization.md#验收证据及适用版本)。历次专项结果见[记录索引](../records/README.md)。
