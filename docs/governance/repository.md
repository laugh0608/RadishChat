---
maintenance: normative
---

# 仓库治理与检查

[分支决策](../adr/0002-branch-pr-rulesets.md)定义稳定主线、开发分支、合并和回流。[贡献指南](../../CONTRIBUTING.md)说明提交方式。仓库管理员的远端操作步骤放在 [Rulesets 说明](../../.github/rulesets/README.md)。

| 资产 | 职责 |
| --- | --- |
| `.editorconfig` 与 `.gitattributes` | 统一自有文本 UTF-8、LF 和结尾换行，Go 格式由 gofmt 管理 |
| `.gitignore` | 排除依赖、构建、测试、SQLite、运行数据和本机配置 |
| `AGENTS.md` 与 `CLAUDE.md` | 只维护 [AGENTS.md](../../AGENTS.md)。[CLAUDE.md](../../CLAUDE.md) 固定为三行指针，仓库检查按精确内容校验 |
| [许可](../../LICENSE)、贡献指南、行为规范与安全政策 | 说明项目许可、贡献、社区行为与私密报告路径 |
| Issue Forms 与 [PR 模板](../../.github/PULL_REQUEST_TEMPLATE.md) | 提供能定位问题的最小上下文、变更意图、验证和回流安排 |
| Ruleset 模板与 PR 工作流 | 约定稳定主线保护与 `Candidate Quality` |
| `scripts/check-repo.py` | 检查自有文档、架构图、API 路由、文本格式、模板和 CI 契约 |

## 本地钩子

按 [ADR 0002](../adr/0002-branch-pr-rulesets.md#二进制资产门禁)启用仓库钩子。[pre-commit](../../.githooks/pre-commit) 检查暂存资产，[commit-msg](../../.githooks/commit-msg) 检查提交标题并拒绝 AI 署名。[pre-push](../../.githooks/pre-push) 检查资产、共享分支删除与稳定分支直推，在有远端提交对象时核对快进关系。未包含本地缓存的主线时会提示回流。稳定分支按 PR 流程交付，远端有效规则另行核验。

普通提交和 PR 范围共用[标题检查](../../scripts/check-repo.py)与署名限制。标题为 `type(scope): 描述`，范围可省略，破坏性变更可在冒号前加 `!`。类型沿用 CI 的 `feat`、`fix`、`docs`、`refactor`、`test`、`chore`、`ci`、`build`、`perf` 与 `revert`。范围使用小写字母、数字或 `._/-`。自动合并标题仅在本地存在 `MERGE_HEAD` 时例外，PR 按父提交拓扑排除合并提交。普通回退提交使用 `revert: 描述`。

## 仓库检查范围

- 在 Git 工作区检查已跟踪的自有源码、脚本、配置和文档等文本的 UTF-8、LF 与末尾换行。另查根协作约定长度和三行指针。
- 根目录及 `docs/`、`.github/`、`deploy/`、`examples/`、`testdata/` 的自有 Markdown 检查相对链接和 Markdown 锚点，包含历史记录。另查 `docs/` 从根 README 的可达性、[规划](../planning/README.md)与[记录](../records/README.md)索引覆盖及[元数据](../STANDARDS.md)。
- 按[执行状态](../STANDARDS.md#status)比对阶段、专题与任务的图节点，检查归属、来源、父链与上下游引用，拒绝循环依赖。状态和证据需按[同步约定](collaboration.md#architecture-map-sync)共同维护。
- [API 对照](../../scripts/check_api_docs.py)静态提取 `internal/chat` 非测试文件中的 ServeMux 注册，与 [v1](../api/v1.md) 路由表逐项比对。首列写方法和相对路径，同格多项用 `·` 分隔。`/healthz` 不加前缀。检查普通与加密消息 ID、请求标识、代次入参和历史分页等选定字段。新增注册语法先补解析和反例测试。授权、失败响应与实际序列化行为仍需 Go 或集成测试。

## CI 契约

`PR Checks` 在目标为 `dev` 或 `master` 的 PR 上运行，使用只读仓库权限且无需环境密钥。

| 作业 | 必需检查 |
| --- | --- |
| `Repo Hygiene` | 运行 Python 回归测试和 `scripts/check-repo.py`，检查文档与治理契约、PR 提交范围和空白差异。 |
| `Go Checks` | 按 `go.mod` 选用 Go，运行 `go test -mod=readonly -count=1 -race ./...` 和 `go vet -mod=readonly ./...`。 |
| `Web Checks` | 使用 Node.js 24，在 `web/` 从锁文件执行 `npm ci --no-audit --no-fund`，再用 `npm run build` 依次执行 TypeScript 类型检查与 Vite 生产构建。 |

`Candidate Quality` 等待三个作业结束，仅当它们都返回 `success` 时通过。作业返回 `failure`、`cancelled` 或 `skipped`，汇总步骤即以非零状态退出。[GitHub Actions 依赖结果](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#needs-context)

日常开发在 `dev` 验证。发版或项目所有者主动要求合入 `master` 时，稳定化 PR 记录候选源码、镜像和实际验收范围。候选镜像、浏览器和部署证据见 [P1 验收矩阵](../planning/first-web-slice.md#p1-acceptance)、[P2 本机联合验收](../records/2026-11-17-p2-local-joint-acceptance.md)和 [P3 各版本验收范围](../records/2026-12-15-p3-stabilization.md)。远端门禁以待合入 PR 上的 `Candidate Quality` 结果为准，正式发布条件见 [OPS-03](../topics/deployment.md#ops-03)。文档与 CI 修改可运行以下仓库检查。

```sh
python3 -B -m unittest discover -s scripts
python3 scripts/check-repo.py
```

已有 Git 历史时，可指定比较基线。

```sh
python3 scripts/check-repo.py --base <base-sha> --head <head-sha>
```

仓库可见性由维护者确定。项目使用与贡献授权以[根 LICENSE](../../LICENSE)为准。正式发行时按实际产物核对第三方依赖的许可与须保留的通知。
