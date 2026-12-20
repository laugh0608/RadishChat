# RadishChat 协作约定

本文件与 [RadishIntelligence/.github `agent-policy/v1`](https://github.com/RadishIntelligence/.github/tree/main/agent-policy/v1) 对齐，且**单仓完全自包含**（单仓会话启动时无需跨仓读取外部文件）。本文仅保留启动即生效的长期边界与路由，阶段状态与专题细则以 `docs/` 真相源为准。

## 称呼、语言与基本原则

- 对话开场与结束总结称呼项目所有者为 `萝卜SAMA`。
- 默认使用简体中文讨论、撰写文档与交接；代码标识符、命令、路径、配置键与协议字段保留原文，新增文件名与稳定锚点优先英文。
- 按问题选入口：定位读 [README](README.md)，下一步读[当前状态](docs/status/current.md)，实施从[专题地图](docs/topics/README.md)进入对应子专题，小修只补读相关约束。
- 严格区分已实现、已验证与规划，按实际证据说明隐私能力；文档、实现与检查不一致时先指出影响再按授权处理，不靠放宽断言或跳过门禁通过。
- 当前任务授权与项目所有者的明确决定优先于仓库默认流程。

## 任务文档路由

| 任务 | 优先读取 |
| --- | --- |
| 产品范围、优先级、阶段出口 | [整体规划](docs/planning/project-plan.md) |
| 全项目模块、上下游与交付进度 | [架构与进度图](docs/architecture/architecture-map.html) |
| 功能设计、实施与验收 | [专题地图](docs/topics/README.md)指向的主子专题及其实施表 |
| 工作区、操作授权、验证与交接 | [协作与验证](docs/governance/collaboration.md) |
| 分支、PR、回流、CI 与 Rulesets | [分支决策](docs/adr/0002-branch-pr-rulesets.md)和[仓库治理](docs/governance/repository.md) |
| 运行或复核探索版本 | [文档索引](docs/README.md)中的探索证据 |

## 协作与推进规则

- 开工前核对 `git status`、分支、暂存区与未跟踪文件，保留任务范围外改动；兄弟项目与外部参考默认只读。
- 若[当前状态](docs/status/current.md)标注 `PAUSED`、`FROZEN` 或 `MAINTENANCE`，默认降级为只读，除非用户明确覆盖。
- 两级方案确认：需求明确且不触及架构、契约、安全、依赖或硬件/许可边界时直接实施。
- 仅在只读任务、存在实质歧义或触及高风险边界时，先完成独立只读查证，再一次性集中列出方案与待确认项。
- 允许自主使用只读调研或审阅子代理；并行写入型子代理须先明确文件分工与单一整合者。
- 未要求提交时只交付本地差异与验证结果，不自动 commit；用户可一次授权整条“精确提交 → 推 `dev` → PR → 合入 `master` → 快进回流 `dev`”原子流。
- 默认不把 push、PR 或部署作为下一步建议，也不反复追问。

## 操作与授权边界

### 可直接执行

- 任务范围内的读取、搜索、编辑、只读 Git 与风险相称的本地检查、构建及测试。

### 须事前说明并取得当次授权

历史记录不授予操作权限，以下操作均须获得当前任务明确许可：

- 变更依赖或锁文件（先核对范围、兼容性与维护成本），以及涉及长驻进程、真实服务或持久数据（事前说明目标、影响和清理方式）。
- Git 初始化、删除用户数据、修改本机全局配置、跨工作区写入与破坏性历史操作。
- 远端写入、push、创建或合并 PR、修改远端设置、tag / Release、发布、部署、外发消息及真实账号联调。

### 默认不执行 / 严禁

- 严禁凭据、私钥与真实用户数据进入测试、截图、日志示例、Issue 或 CI；仅使用合成或经核对脱敏材料。
- 严禁未经授权自动 `git commit`、重写共享分支历史，或覆盖既有提交、作者与签名。
- 严禁向提交信息添加 AI 协作者署名或 `Co-authored-by`。

## 本项目长期边界与领域红线

- **产品形态与技术栈**：专注聊天与群组，采用 Go 服务端、React Web 及后续 Flutter；支持本地注册与可选 Radish 登录。
- **实例与主体隔离**：各实例拥有独立账号、会话、数据与权限；人、设备与 Bot 的身份及授权分别设计。
- **会话授权基础**：消息、历史、成员及实时同步均以服务端会话授权为基础。
- **隐私承诺独立验证**：登录、设备信任、端到端加密与消息留存各有独立承诺，按实际证据说明每条路径能力。
- **根因修复与显式失败**：修改前先找现有入口与测试，优先根因修复并覆盖主路径与失败行为，不做无关重构。
- **契约与兜底边界**：显式处理输入、权限、存储、网络与并发失败并保留诊断上下文；兼容与兜底须有明确触发、可验证结果与停止条件。
- **生成物与文本卫生**：生成代码、接口描述与测试数据可追溯来源与生成命令，改动从正式输入重新生成；第三方资产记录来源、版本与许可，自有文本遵循 `.editorconfig` 与 `.gitattributes`。

## Git、验证与高频命令

- 常态串行维护直接在 `dev`，不自动创建临时分支或 worktree；确需独立评审、并行写入或风险隔离时按[分支决策](docs/adr/0002-branch-pr-rulesets.md)使用 `agent/<topic>` 或独立工作目录。
- `master` 仅经 PR 合入（允许 merge / rebase，禁用 squash），合入后先回流 `dev`；遵循 Conventional Commits，使用当前用户 Git 身份。
- 模块归属、上下游、阶段、状态或验收依据变化时同批更新[架构与进度图](docs/architecture/architecture-map.html)，每个开发周收尾按[同步约定](docs/governance/collaboration.md#architecture-map-sync)复核。

```bash
python3 scripts/check-repo.py                       # 仓库治理、链接、锚点与架构图检查
go test -mod=readonly -count=1 -race ./...          # Go 服务端测试（可配 go vet）
npm --prefix web run build                          # Web TypeScript 检查与 Vite 构建
```

## 入口文件维护

- 仅收录跨任务、跨阶段且须读取专题前生效的长期规则；阶段状态与专题细节归 `docs/`。
- `CLAUDE.md` 固定为指向本文件的精确 3 行 `@AGENTS.md` 指针，更新入口时只编辑 `AGENTS.md`。
- 本文件硬上限为 **300 行 / 20 KB**；改动后须运行 `python3 scripts/check-repo.py` 复核。
