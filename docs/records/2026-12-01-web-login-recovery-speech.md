# Web 登录失败与键盘纠错读屏验收

2026-12-01，在 `dev` 的 `6fc2d1e` 复验 [WEB-02](../topics/clients.md#web-02)。用 `git archive 6fc2d1e` 导出源码，按仓库 Dockerfile 构建生产镜像。在临时 Debian 13 ARM64 X11 桌面上运行 Chrome 158.0.8127.88、Orca 48.1、Speech Dispatcher 0.12.0、eSpeak NG 1.52.0 和 PulseAudio 17.0。Go 服务通过回环 HTTP 提供生产构建，使用临时 SQLite 和一个合成账号。两次分别启动使用新配置的 Chrome 窗口，通过 X11 键盘事件操作，用 Playwright CLI 0.1.25 核查内容视口、网络响应和焦点。

| 内容视口 | 错误密码提交 | 键盘纠错与登录 |
| --- | --- | --- |
| 桌面 1280 × 800 | Tab 到「登录」后按 Enter。请求返回 `401`，错误可见，焦点留在「登录」按钮。Orca 播报一次「用户名或密码不正确」。 | Shift+Tab 回到密码框，修正末字符，再按 Tab、Enter。请求返回 `200`，进入工作区，焦点落在一级标题「会话」。Orca 读出该标题。 |
| 窄屏 390 × 844 | 同样返回 `401`。错误可见，焦点留在「登录」按钮。Orca 播报一次同样的错误。 | 同样用 Shift+Tab 回到密码框，修正后提交返回 `200`。进入工作区后，焦点落在一级标题「会话」，Orca 读出该标题。 |

两次均核对了 Orca 的 `SPEECH OUTPUT`、Speech Dispatcher 收到的错误文本及对应语音的开始和结束事件，并从 PulseAudio 虚拟输出端采集了同期 16 kHz 单声道音频。错误出现后各观察至少 8 秒，未见同一提示重复播报。成功登录时，Chrome 的无障碍快照将「会话」标为有焦点的一级标题，Orca 的原始播报均为 `会话 heading 1 clickable.` [Orca 调试输出说明](https://orca.gnome.org/debugging) · [此前的键盘验收](2026-11-25-web-keyboard-navigation.md)
