# P3 首片稳定化与回流

2026-12-15。[PR #5](https://github.com/laugh0608/RadishChat/pull/5) 已将加密私聊与 24 小时限时消息候选合入 `master`，并快进回流至 `dev`。本次完成源码稳定化。候选开关仍默认关闭，真实成员使用、目标环境放行与正式发布各自待安排。[P3 阶段出口](../planning/project-plan.md#里程碑与阶段出口) · [OPS-03](../topics/deployment.md#ops-03)

## 提交与检查

| 环节 | 核对结果 |
| --- | --- |
| 候选 | `6fc2d1e..9a159bc` 共 30 个提交。LOCK-01 接入设备、私聊、恢复和 Web，`49c797a` 接入 LOCK-02 后端，`7783a44` 完成 Web 与快照联验。`9e85c53` 增加三人群隔离探针，产品中的加密会话仍限于一对一私聊。 |
| 提 PR 前 | macOS ARM64、Go 1.26.3、Node.js 24.16.0。资产与仓库范围检查、全包竞态测试、`go vet`、干净导出 Web 后按锁文件安装和生产构建均通过。另核对 WASM 许可，补验设备登记与领钥、五组加密投递、SQLite 事务、SDK 收件人和带浏览器标签的 Go 静态检查。 |
| GitHub | [PR Checks](https://github.com/laugh0608/RadishChat/actions/runs/49523036222) 的 Repo Hygiene、Go Checks、Web Checks 与 Candidate Quality 均通过。转为正式 PR 后再次核对源提交和评审状态，按 [ADR 0002](../adr/0002-branch-pr-rulesets.md#稳定化与回流) 使用 merge commit 合入。 |
| 合并与回流 | [`b5bb988`](https://github.com/laugh0608/RadishChat/commit/b5bb988262d274e3df37bb96d5eafd1d3555e664) 的第一父提交为原主线 `6fc2d1e`，第二父提交为 `9a159bc`。合并与第二父提交的文件树均为 `d460a592ab5c6c30b93d2c54349c9ec86472a115`。本地 `dev` 只增加这条合并记录，祖先关系、资产和仓库检查通过。推送后在 GitHub 核实两分支均为 `b5bb988`，本地同步。 |

## 验收证据及适用版本

| 版本 | 可以据此确认的范围 |
| --- | --- |
| `fd6232d`、`6fc2d1e` | 前者完成 [P2 双实例联合验收](2026-11-17-p2-local-joint-acceptance.md)。其后改进键盘导航、连接与授权提示、草稿和重试等 Web 交互，后者完成 [WEB-02 汇总](2026-12-01-web-02-acceptance.md)及[小群、维护与独立 Bot 演练](2026-12-01-p2-small-group-rehearsal.md)。这些记录保留原版本。 |
| `f0bac54` | 镜像 `radishchat:lock01-web-f0bac54` 的[本机 Caddy HTTPS 验收](2026-12-07-lock-01-target-preflight.md)覆盖证书、资源摘要、WASM、双端核对、重试、换机、恢复与配置回滚。该镜像早于 LOCK-02。 |
| `7783a44` | [生产 Web、回环 HTTPS 与 SQLite v15 快照联验](2026-12-11-lock-02-web.md)覆盖离线、24 小时到期、迟到响应、混合备份和旧快照。核对至 `b5bb988`，Go 产品源码、模块文件、Web、Dockerfile 与 Compose 配置无差异。 |

稳定化期间未重建 `b5bb988` 镜像或重跑浏览器。实际放行前，维护者用同一待放行产物在[目标 HTTPS 入口](../../deploy/README.md#lock-01-target-acceptance)复核反代、资源、缓存与回滚。受邀成员使用自己的浏览器和辅助技术复验普通与加密入口区分、离线、撤权、恢复、到期和隐私提示，项目所有者据此决定放行范围。[P3 本机出口](2026-12-11-development-review.md#p3-本机出口)

服务启动会将 v11 活动库迁移至 v15，三个候选开关均关闭时也会执行。升级前保留独立备份。关闭限时发送后，既有消息仍按原期限到期。整体关闭候选时同时关闭设备、Web 和限时开关。回退旧版数据库须用对应的升级前备份恢复到新路径，并复核会话、停用及授权。[候选配置](../../deploy/README.md#lock-01-web-preview) · [备份与恢复](../../deploy/README.md#sqlite-backup-restore)

## 跨周复核

对照上次[开发复核](2026-12-11-development-review.md)后的 `e91edac..b5bb988`。`e64a666` 限定三人群评审范围，`8d28600` 修正资产门禁对合并继承文件的误报，`9a159bc` 区分评审与实施，`b5bb988` 完成稳定化。同步[架构与进度图](../architecture/architecture-map.html)的当前跟进、P3 稳定化与 LOCK-03 评审依据。三人群属于后续专题，真实小群内测与 P3 放行均可独立推进。[接续事项](../status/current.md#next-actions)
