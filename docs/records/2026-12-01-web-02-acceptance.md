# WEB-02 本机验收汇总

2026-12-01，以稳定候选 `6fc2d1e` 的生产镜像串跑 [WEB-02](../topics/clients.md#web-02)。用临时 HTTPS 实例和两个合成账号，在 Debian 12 ARM64 容器内用 Chrome 158.0.8127.88 与 Playwright CLI 0.1.25 分别运行 1280 × 800 的群主窗口和 390 × 844 的成员窗口。此次核对 Chrome 的键盘操作、焦点、消息与网络结果，各项实际读屏证据来自下列专项验收。[同一候选的 HTTPS 演练](2026-12-01-p2-small-group-rehearsal.md)

| 验收项 | 稳定候选 `6fc2d1e` 串跑结果 | 已有专项证据 |
| --- | --- | --- |
| 登录 | 两端从 HTTPS 登录后焦点落在「会话」标题。窄屏先输错密码，服务端返回 `401`，焦点保留在按钮，Shift+Tab 回到密码框，修正后返回 `200`。 | 同一提交已在 Debian 13 ARM64 的 Chrome 158.0.8127.88 与 Orca 48.1 上验证两个视口。错误各播报一次，成功后读出「会话」标题。[登录实际读屏](2026-12-01-web-login-recovery-speech.md) |
| 导航 | 群主建群，普通成员从列表用键盘入群。两个窗口都聚焦群标题，并可按 Tab、Enter 跳到编辑框。普通成员可查看群正文可见范围与成员列表。 | macOS Chrome 已验键盘进群、编辑和返回列表。Linux Chrome 与 Orca 已验成员撤权后的播报及焦点恢复，Firefox ESR 与 Orca 已验群隐私说明及 Bot 授权和变动播报。[键盘与成员撤权](2026-11-25-web-keyboard-navigation.md#membership-loss-speech) · [群隐私与 Bot 授权](2026-11-25-web-screen-reader.md) |
| 消息 | 群主发送 Markdown，窄屏成员看到加粗正文。成员离线期间群主发送两条消息，成员恢复网络后按顺序补齐，连接回到「已连接」。原草稿、焦点与光标位置保留。 | Linux Chrome 与 Orca 已验连接变化的实际播报，macOS Chrome 与 Safari 已验后台标签的通用新消息标题。[连接状态读屏](2026-11-25-web-connection-speech.md) · [后台标签标题](2026-11-25-web-background-title.md) |
| 错误恢复 | 等服务端返回 `201` 后，仅丢弃发给窄屏发送方的确认。正文保留，可原样重试。服务端返回 `200` 和同一消息 ID，双方 Web 与各自可读历史均只有一条，编辑框清空并重新获得焦点。 | Linux Chrome 与 Orca 已验桌面私聊及窄屏群聊的确认丢失播报。刷新后草稿恢复已核对 Chrome 及键盘。首次私聊用户名纠错已核对 Chrome 与 Orca。[发送确认丢失](2026-11-25-web-send-retry-speech.md) · [刷新恢复](2026-11-25-web-keyboard-navigation.md#restored-drafts) · [首次私聊纠错](2026-11-25-web-keyboard-navigation.md#first-direct-recovery) |

四项本机验收具备可追溯证据。目标 HTTPS 实例与受邀成员就绪后，按成员实际使用的浏览器、视口和辅助技术复核登录、群聊和断线续聊，记录回访和需要人工协助的环节。[小群演练与目标环境验证步骤](2026-12-01-p2-small-group-rehearsal.md#target-instance)
