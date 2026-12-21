# 验收与评审记录

[阶段验收与回退](#milestones) · [P1 基础聊天](#p1) · [P2 小群与 Bot](#p2) · [P3 加密私聊与限时消息](#p3) · [三人加密群评审](#lock-03) · [开发复核](#reviews) · [探索证据](#preview)

<a id="milestones"></a>

## 阶段验收与回退

| 阶段 | 记录 |
| --- | --- |
| P2 → P3 | [OPS-01-05 原地址恢复验证](2026-12-21-ops-01-05.md) |
| P3 | [首片稳定化、回流与验收范围](2026-12-15-p3-stabilization.md) |
| P2 → P3 | [普通小群升级与跨端口回退](2026-12-15-group-upgrade-rollback.md) · [原 HTTPS 地址回退后旧标签页混读复现](2026-12-15-same-origin-rollback.md) |
| P2 | [三人日常小群键鼠内测](2026-12-21-p2-small-group-ui.md) · [候选版本本机联合验收](2026-11-17-p2-local-joint-acceptance.md) · [WEB-02 本机验收汇总](2026-12-01-web-02-acceptance.md) · [受邀小群本机演练](2026-12-01-p2-small-group-rehearsal.md) |
| P1 | [候选版本本机联合验收](2026-11-15-p1-local-joint-acceptance.md) |

<a id="p1"></a>

## P1 基础聊天与自部署

| 主题 | 记录 |
| --- | --- |
| 工程基线 | [本地检查与预览 v1 样本](2026-11-14-p1-local-baseline.md) · [CI 产品检查本地验证](2026-11-15-ci-product-checks.md) |
| 账号与准入 | [默认准入与本地会话](2026-11-15-auth-local-sessions.md) · [公网邀请码](2026-11-15-auth-invite.md) · [外部登录禁用](2026-11-15-auth-oidc-disabled.md) |
| 会话与成员 | [私聊唯一性与成员操作](2026-11-15-msg-room-membership.md) · [群成员加入边界与 SQLite v2](2026-11-15-membership-sqlite-v2.md) |
| 消息与同步 | [消息确认与 Markdown](2026-11-15-message-confirmation-markdown.md) · [分页与补拉](2026-11-15-message-paging-sync.md) |
| Web | [本地准入与聊天主路径](2026-11-15-web-local-chat.md) · [发送恢复与群成员撤权](2026-11-15-web-recovery.md) |
| 部署与恢复 | [候选镜像与 HTTPS](2026-11-15-candidate-https.md) · [实例切换与 SQLite 恢复](2026-11-15-instance-switch-and-restore.md) |

<a id="p2"></a>

## P2 小群、Bot 与实例治理

| 主题 | 记录 |
| --- | --- |
| 账号处置 | [本地账号停用](2026-11-17-account-disable.md) · [一次性恢复与重新开放](2026-11-17-account-recovery.md) |
| 维护与数据 | [维护权限与持久审计](2026-11-17-maintenance-audit.md) · [普通群举报与结案](2026-11-17-group-message-reports.md) · [受控导出、到期清理与恢复](2026-11-17-governance-data.md) |
| BOT-01 | [独立身份与凭据](2026-11-15-bot-identity-credentials.md) · [群安装与撤权](2026-11-15-bot-group-installations.md) · [Web 管理与双实例恢复](2026-11-15-bot-web-management.md) · [安装授权跨账号刷新](2026-12-21-bot-installation-sync.md) |
| BOT-02 | [独立 Bot 与实例治理联验](2026-12-21-p2-bot-governance.md) · [命令事件入队与拉取](2026-11-15-bot-command-delivery.md) · [回复与群展示](2026-11-15-bot-command-replies.md) · [示例 Bot 与独立接入](2026-11-17-bot-independent-acceptance.md) |
| Web 连接与提醒 | [聊天连接状态](2026-11-25-web-connection-status.md) · [Chrome 连接状态读屏](2026-11-25-web-connection-speech.md) · [后台标签页新消息标题](2026-11-25-web-background-title.md) |
| 键盘与读屏 | [键盘导航与发送恢复](2026-11-25-web-keyboard-navigation.md) · [发送确认丢失与键盘重试读屏](2026-11-25-web-send-retry-speech.md) · [登录失败与键盘纠错读屏](2026-12-01-web-login-recovery-speech.md) |
| 群聊隐私 | [正文可见范围与 Bot 权限提示](2026-11-25-web-group-bot-privacy.md) · [群隐私与 Bot 权限读屏](2026-11-25-web-screen-reader.md) |

<a id="p3"></a>

## P3 加密私聊与限时消息

| 主题 | 记录 |
| --- | --- |
| LOCK-01 选型与探针 | [协议选型评审](2026-12-01-lock-01-protocol-review.md) · [浏览器密钥存储](2026-12-01-lock-01-web-crypto-probe.md) · [交互式设备确认](2026-12-01-lock-01-interactive-device-verification.md) |
| 投递与恢复探针 | [密文投递与设备撤销](2026-12-01-lock-01-encrypted-delivery-probe.md) · [SQLite 投递事务](2026-12-01-lock-01-sqlite-transaction-probe.md) · [设备遗失与加密历史恢复](2026-12-01-lock-01-device-recovery-probe.md) |
| 集成验证 | [加密投递](2026-12-07-lock-01-delivery-integration.md) · [浏览器重载、离线补拉与 WASM 交付](2026-12-07-lock-01-browser-integration.md) |
| 设备与私聊验收 | [设备登记与一次性密钥领取](2026-12-07-lock-01-device-keys.md) · [双端确认与加密私聊](2026-12-07-lock-01-confirmed-chat.md) · [设备与实例恢复](2026-12-07-lock-01-recovery.md) |
| Web 交付 | [Web 候选验收](2026-12-07-lock-01-web.md) · [单台 Mac HTTPS 验收](2026-12-07-lock-01-target-preflight.md) |
| LOCK-02 限时消息 | [独立会话、到期批次与混合备份探针](2026-12-11-lock-02-expiry-probe.md) · [Go 与 SQLite 验证](2026-12-11-lock-02-backend.md) · [Web 与快照本机联合验收](2026-12-11-lock-02-web.md) |

<a id="lock-03"></a>

## LOCK-03 三人加密群评审与隔离验证

- [立项评审与重审条件](2026-12-15-lock-03-project-review.md) · [密钥收件人与三账号隔离探针](2026-12-11-lock-03-group-probe.md)
- [第一批受限领钥与离线积压](2026-12-15-lock-03-restricted-delivery.md) · [第二批邀请、设备核对与撤权](2026-12-15-lock-03-membership.md) · [第三批混合密钥备份与快照恢复](2026-12-15-lock-03-backup-isolation.md)

<a id="reviews"></a>

## 开发复核

- [2026-12-21 文档审阅与五批整改](2026-12-21-document-review.md)

- [2026-12-15 开发复核与接续](2026-12-15-development-review.md)
- [2026-12-11 开发复核与 P3 本机出口](2026-12-11-development-review.md)
- [2026-12-07 开发收尾回顾](2026-12-07-development-review.md)
- [2026-12-01 开发收尾回顾](2026-12-01-development-review.md)
- [2026-11-25 Web 开发回顾](2026-11-25-web-02-review.md)

<a id="preview"></a>

## 探索证据与规划来源

- [探索预览启动说明](2026-11-14-preview-quickstart.md) · [开发预览验证](../status/2026-11-14-preview-verification.md)
- [规划与治理参照](2026-11-14-planning-baseline.md)
