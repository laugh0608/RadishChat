# RadishChat · 萝卜聊天

RadishChat 是 Radish 系列独立的在线即时通讯软件，专注日常私聊、小群聊天和 Markdown 消息。各实例可自部署，本地注册默认关闭。可选 OIDC 登录已用合成发行方验证，[真实 Radish 登录](docs/topics/identity.md#auth-02)待独立验收。当前采用 Go 服务端和 React Web，后续计划提供可连接用户指定实例的 Flutter 客户端。

P3 加密私聊和 24 小时限时消息候选已通过本机验收，随 PR #5 合入 `master` 并回流 `dev`，合并提交为 `b5bb988`。候选功能默认关闭，服务启动时仍会迁移到 SQLite v15。真实成员内测和对外发布另行安排。[当前状态](docs/status/current.md) · [稳定化与验收范围](docs/records/2026-12-15-p3-stabilization.md) · [升级前备份](deploy/README.md#sqlite-backup-restore) · [P2 联合验收](docs/records/2026-11-17-p2-local-joint-acceptance.md) · [运行示例 Bot](examples/pingbot/README.md)

**回退前先核对未确认消息，关闭所有旧页面。** 本版恢复命令会更换普通会话资格，新 Web 不会沿用失效资格的草稿。旧版本仍可能混读或保留重试入口。恢复后用全新浏览器会话重新登录，核对历史后再决定是否重新输入。[维护步骤与已知限制](deploy/README.md#sqlite-backup-restore)

| 要了解什么 | 从这里开始 |
| --- | --- |
| 产品边界、阶段和验收出口 | [项目整体规划](docs/planning/project-plan.md) |
| 浏览整棵模块树、上下游与验收进度 | [架构与进度图 · 单文件 HTML](docs/architecture/architecture-map.html)，可在本地浏览器打开 |
| 大专题、子专题及设计与进度入口 | [能力专题地图](docs/topics/README.md) |
| 当前顺序、待决定事项和已知证据 | [当前状态](docs/status/current.md) |
| 协作、分支、PR、CI 和 Rulesets | [协作约定](AGENTS.md) · [贡献指南](CONTRIBUTING.md) · [仓库治理](docs/governance/repository.md) |
| 从当前源码启动和注册测试账号 | [本地开发指南](docs/guides/quickstart.md) |
| 查过往验收和原型 | [验收与评审记录](docs/records/README.md) · [探索证据](docs/records/README.md#preview) |
| 部署候选镜像和复跑 HTTPS 验收 | [部署说明](deploy/README.md) |
| 完整导航 | [文档入口](docs/README.md) |

## 许可

本项目原创软件和文档采用 [RadishChat Source-Available License 1.0](LICENSE)。许可允许个人、受控群组和组织内部自部署。商业托管、代运营、开放注册的公共服务和软件再分发需单独授权。第三方材料保留各自的许可。
