---
maintenance: living
---

# 当前状态

[2026-12-21 文档与架构复核](../records/2026-12-21-document-review.md)。产品基线为 [P3 合并及回流 `b5bb988`](../records/2026-12-15-p3-stabilization.md)。普通小群优先。加密私聊和 24 小时限时消息首片仅通过本机验收，默认关闭，`endToEndEncryption` 仍为 `false`。即使不开启候选，启动也会将旧库迁至 SQLite v15。[本地启动](../guides/quickstart.md) · [阶段出口](../planning/project-plan.md#milestones)

**维护风险仍存在。** 在原 HTTPS 地址恢复旧快照后，晚恢复的标签页曾显示 53 条旧正文、漏掉同号历史并保留旧重试入口。普通刷新可能因 `304` 沿用升级版入口。维护前核对未确认消息并关闭旧页面，恢复到新路径后用全新浏览器会话登录。[复现证据](../records/2026-12-15-same-origin-rollback.md) · [备份与恢复手册](../../deploy/README.md#sqlite-backup-restore)

<a id="next-actions"></a>

## 接下来的事项

1. **先验证 [OPS-01-05](../topics/deployment.md#ops-01-05) 旧版兼容性。** 方案已评审，产品尚未修复。按[验证矩阵](../planning/same-origin-rollback.md#validation)为[升级演练](../../testdata/group-upgrade/run-acceptance.py)增加独立模式。保留 P2 `6fc2d1e` 到 P3 `b5bb988` 原卷升级、跨端口回退和 `--same-origin` 对照。只在 P2 恢复完成、服务启动前的临时合成 v11 副本更换普通成员的 `membershipId`，保留成员、加入下界和消息。
   - 用新登录验证两次入群的旧资格均返回 `404` 且无业务写入。省略资格头时仍按当前授权处理。
   - 让旧页在恢复库最新 ID 为 6、58、59 时分别重连，交换旧请求和新清单返回顺序。逐条比对第 4–59 条，检查两页草稿、按钮与实际 POST，确认第 57、58 条旧请求未重发。
   - 分别报告历史、草稿与实际加载的入口脚本版本。若仍混读或旧资格可写，先定位失败路径，再定产品改动。
2. **具备目标实例、受邀成员和授权后开展 [P2 日常小群内测](../records/2026-12-01-p2-small-group-rehearsal.md#target-instance)。** 让成员完成一次实际讨论，按[观察项](../planning/project-plan.md#success)记录断线续聊、隐私理解和回访意愿。另验实例维护与 Bot 撤权。
3. **拟放行 P3 时复验同一产物。** 用目标 HTTPS 入口及成员实际设备、浏览器和辅助技术复核 [LOCK-01](../../deploy/README.md#lock-01-target-acceptance) 与 [LOCK-02](../../deploy/README.md#lock-02-target-acceptance)。整体撤回须关闭设备、Web 和限时发送三项，旧版数据库恢复单独处理。

<a id="近期批次流水"></a>
<a id="已有验收与待安排事项"></a>

## 等待条件与验收依据

- 真实 [Radish 登录](../topics/identity.md#auth-02) 等待稳定发行方、独立客户端、测试身份与 HTTPS 回调。合成发行方仅覆盖本机路径。
- [讨论串](../topics/messaging.md#msg-07)按话题跟进困难评估。[三人加密群](../planning/lock-03-implementation-contract.md#review-decision)暂缓立项，出现反复的共同保密讨论需求或项目所有者指定场景时再审。
- 已验范围见 [P1 双实例](../records/2026-11-15-p1-local-joint-acceptance.md)、[P2 联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)、[小群升级与跨端口回退](../records/2026-12-15-group-upgrade-rollback.md)和 [P3 版本对照](../records/2026-12-15-p3-stabilization.md#验收证据及适用版本)。历次专项结果见[记录索引](../records/README.md)。
