---
maintenance: frozen
---

# 开发预览验证 · 2026-11-14

> **探索证据。** 仅记录当时的预览环境，现行范围见[阶段出口](../planning/project-plan.md#milestones)。

- Go 1.26.3：`go test -race ./...`、`go vet ./...`、`go mod verify` 通过；编译 macOS arm64 和无 CGO 的 Linux arm64 产物。
- HTTP 集成测试覆盖双向私聊唯一性、SSE 更新、不重复发送、非成员访问和发送拒绝、群成员管理、历史分页、重启持久化、跨实例会话拒绝及错误来源拒绝。
- 本机合成 OIDC 发行方验证实际授权码请求、PKCE S256、签名、浏览器绑定、nonce、回调重放拒绝、身份复用，以及同名本地账号不被合并。未注册或访问真实 Radish 客户端。
- React 19 + Vite 8：TypeScript 类型检查与生产构建通过。Playwright Chrome 桌面与 iPhone 15 视口使用两个本地账号；完成注册、建私聊、Markdown 预览、实时收发、建群和移除成员。通过 Web 切换至第二个独立实例后要求重新登录。
- Compose 配置解析通过。用本机交叉编译的 Linux ARM64 产物及同一 Web 生产构建组装验证镜像，按 Compose 启动，健康检查、注册、建群、发消息和容器重建后 SQLite 卷读回均通过。验证实例和数据卷已清理。完整多阶段镜像构建的 Web 阶段通过，Go 依赖下载未完成；真实公网域名、HTTPS 反代和 Flutter 真机未验收。当前会话的明文会由实例存储。
