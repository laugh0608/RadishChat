# RadishChat 文档

| 内容 | 真相源 |
| --- | --- |
| 产品目标、阶段出口、跨专题顺序 | [整体规划](planning/project-plan.md) |
| 模块树、运行架构、上下游与进度快照 | [架构与进度图](architecture/architecture-map.html) |
| 能力与子专题归属 | [专题地图](topics/README.md) |
| 当前队列、阻塞与接续 | [当前状态](status/current.md#next-actions) · [12 月 15 日提交与架构复核](records/2026-12-15-development-review.md) |
| P3 稳定化 | [PR #5 回流与验收范围](records/2026-12-15-p3-stabilization.md) · [普通群升级与跨端口回退](records/2026-12-15-group-upgrade-rollback.md) · [同地址回退混读复现](records/2026-12-15-same-origin-rollback.md) |
| 原地址回退修复 | [实施范围与状态](topics/deployment.md#ops-01-05) · [方案评审](planning/same-origin-rollback.md) · [旧版兼容验收矩阵](planning/same-origin-rollback.md#validation) |
| 后续三人加密群 | [立项评审与重审条件](records/2026-12-15-lock-03-project-review.md) · [实施合同](planning/lock-03-implementation-contract.md#review-decision) · [受限领钥与离线积压](records/2026-12-15-lock-03-restricted-delivery.md) · [邀请、设备核对与撤权](records/2026-12-15-lock-03-membership.md) · [混合备份与快照恢复](records/2026-12-15-lock-03-backup-isolation.md) |
| 按计划转实施、验证与文档维护 | [协作规范](governance/collaboration.md) |
| 文档编写标准、元数据与 A/B/C 同步 | [文档编写标准与规范](STANDARDS.md) |
| Git、CI、远端启用 | [仓库治理](governance/repository.md) |
| 已记录的长效决定 | [产品独立与账号接入](adr/0001-product-boundary.md) · [分支、PR、Rulesets](adr/0002-branch-pr-rulesets.md) |
| 已实现的接口 | [API v1](api/v1.md) · [设备登记与领钥](api/v1.md#encryption-device-keys) · [加密私聊候选](api/v1.md#encrypted-direct-chat) · [加密历史恢复](api/v1.md#encrypted-recovery) · [Bot 命令事件](api/v1.md#bot-command-events) · [Bot 命令回复](api/v1.md#bot-command-replies) · [密码重置](api/v1.md#local-account-recovery) · [普通群消息举报](api/v1.md#group-message-reports) |
| 部署与验收 | [单台 Mac HTTPS 验收](../deploy/README.md#lock-01-local-acceptance) · [SQLite 备份与恢复](../deploy/README.md#sqlite-backup-restore) · [账号停用与恢复](../deploy/README.md#local-account-disable) · [维护审计](../deploy/README.md#maintenance-audit) · [举报审阅与结案](../deploy/README.md#message-reports) · [资料导出与到期清理](../deploy/README.md#governance-data) |
| 探索证据 | [预览操作说明](records/2026-11-14-preview-quickstart.md) · [预览验证](status/2026-11-14-preview-verification.md) |
| 规划与治理来源 | [兄弟项目对照记录](records/2026-11-14-planning-baseline.md) |
