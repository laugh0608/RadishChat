---
maintenance: frozen
---

# 2026-12-21 文档审阅与五批整改

从 `dev` 的 `4f82f8b` 开始复核。产品仍以 [P3 稳定基线 `b5bb988`](2026-12-15-p3-stabilization.md) 为准。本轮调整文档和仓库检查，未改服务、Web、数据格式、依赖或候选开关。

## 处置与依据

| 批次 | 发现与处理 |
| --- | --- |
| 1 · `b781947` | [部署手册](../../deploy/README.md#sqlite-backup-restore)补齐恢复失败时的停止条件、三项候选配置与独立回滚。按 Go 实现修正 [API v1](../api/v1.md) 的标识类型、请求限制、备份代次位置和恢复分页。 |
| 2 · `33a0a12` | [整体规划](../planning/project-plan.md#milestones)按源码与本机、目标环境、真人使用及发布分别列出出口。普通小群的恢复与续聊优先。P3 放行、三人加密群立项和移动端接入分别评审。 |
| 3 · `8ff12da` | [专题地图](../topics/README.md)保留 7 个大专题，整理为 26 个子专题、36 条编号任务。拆分消息候选，补齐账号注销、加密私聊与限时消息的范围。已完成只覆盖所列证据。保留旧讨论串锚点。 |
| 4 · `89a8c7d` | 建立[当前源码启动](../guides/quickstart.md)、[规划索引](../planning/README.md)与[记录索引](README.md)。67 份既有记录和原预览验证页保留原路径，补回 WEB-02 评审入口。移除当前状态内重复的逐批流水，冻结过期启动说明和早期方案。 |
| 5 · 本记录所在提交 | [文档标准](../STANDARDS.md#sync)统一进度同步责任。[仓库检查](../governance/repository.md#仓库检查范围)接入索引、元数据、专题与架构图、API、提交标题及回归测试。补查恢复演练终点、旧凭据是否送达、公开地址与反代切回。普通群内测独立于加密设备核对。 |

历史草案与验收记录可追溯当时的假设、环境和失败条件。尚无须整体删除的记录。[LOCK-03](../planning/lock-03-implementation-contract.md#review-decision)只是暂缓，继续保留重审入口。已被替代的启动方式退出当前操作路径。

## 复核范围

- 各批同步[架构与进度图](../architecture/architecture-map.html)，检查仓库、相对链接、依赖和提交差异。图覆盖 111 个节点及 215 条上游关系。隔离 Chrome 在 1440、768、390、320 像素宽度复核展开、搜索、状态筛选、上下游跳转与依据链接。
- `python3 -B -m unittest discover -s scripts` 通过 16 项测试。107 份 Markdown 从根 README 可达，核对 61 个方法与路由组合及指定字段。用合成提交信息检查本地钩子。详细规则见[检查器](../../scripts/check-repo.py)和 [API 对照](../../scripts/check_api_docs.py)。
- 13 段部署命令通过 Shell 语法检查。使用模拟命令验证备份和恢复各 5 个失败分支及 1 个成功分支。源码启动指南的三段命令做 Bash、Zsh 和 sh 语法检查。未实际执行 Docker 恢复、代理切流或联网安装。
- Go 1.26.3 定向竞态测试覆盖备份恢复后认证失效、指定成员资格、群历史授权及限时投递。全量检查首次访问构建缓存受限，使用本机缓存复跑 `go test -mod=readonly -count=1 -race ./...` 和 `go vet -mod=readonly ./...` 均通过。Web 在临时目录复用现有依赖，以 Node.js 24.16.0 运行 `npm run build`，TypeScript 与 Vite 生产构建通过。未运行真实账号、目标实例或成员设备验收，未触发远端 CI。

[OPS-01-05](../topics/deployment.md#ops-01-05) 仍待隔离副本验证。当前保留[原地址回退混读证据](2026-12-15-same-origin-rollback.md)，历史、草稿与实际加载的脚本须分别验证。后续顺位见[当前状态](../status/current.md#next-actions)。
