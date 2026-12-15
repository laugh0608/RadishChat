# 2026-12-07 开发收尾回顾

按上海时间复核本日收尾文档提交前的 8 条提交。上次收尾基线是 `b1ca082`，本日范围从加密投递集成 `0ac2108` 到单台 Mac HTTPS 验收 `6e07880`。LOCK-01 从两组隔离探针推进到 Go、SQLite v14 和 React Web 的可验收候选。[上次收尾](2026-12-01-development-review.md) · [当前状态](../status/current.md)

| 提交 | 结果与证据 |
| --- | --- |
| `0ac2108` | 在 Go 和 SQLite 夹具中用真实 SDK 验证密文与信封原子提交、撤销顺序及回执丢失后的重试。[投递探针](2026-12-07-lock-01-delivery-integration.md) |
| `d0605c3` | 浏览器探针复验冻结请求、标签页互斥、断网补拉与 WASM 加载失败回退。[浏览器探针](2026-12-07-lock-01-browser-integration.md) |
| `3a1acbf` | 记录设备资格、投递、恢复和 Web 交付的分批实施合同。[首片合同](../planning/lock-01-implementation-contract.md) |
| `7906fe4` | SQLite v12 接入设备登记、启用、撤销与一次性公钥原子领取。[设备与领钥验收](2026-12-07-lock-01-device-keys.md) |
| `6171b68` | SQLite v13 接入独立加密私聊、双端 SAS、原子投递与接收批次确认。[加密私聊验收](2026-12-07-lock-01-confirmed-chat.md) |
| `ec3cd85` | SQLite v14 接入用户密钥备份、恢复代次、账号和版本隔离及只读放行。[恢复验收](2026-12-07-lock-01-recovery.md) |
| `f0bac54` | 将设备管理、双端核对、收发与历史恢复接入生产 Web 候选。候选入口与正式能力使用不同标志。[Web 候选验收](2026-12-07-lock-01-web.md) |
| `6e07880` | 固化本地 CA、镜像资源摘要与 HTTPS 复验。验证证书拒绝路径、配置回滚及普通历史保留。[单台 Mac HTTPS 验收](2026-12-07-lock-01-target-preflight.md) |

## 代码与文档复核

- 对照 Go 路由、账号与设备事务、SQLite v12 至 v14 迁移以及恢复 CLI，更新了设备启用与 SAS 的先后顺序、原发送设备取回旧回执的权限、信封确认及备份上传与读取的错误语义。[API v1](../api/v1.md#encryption-device-keys) · [实施合同](../planning/lock-01-implementation-contract.md)
- 对照生产 Web、Compose 开关和候选验收脚本，明确浏览器按同源账号互斥，补齐两个开关的职责和文档入口。架构图按 2026-12-07 复核 REST、SSE、SQLite、设备身份、浏览器、HTTPS 及 P3 主线，并补上各自的代码或验收依据。[文档索引](../README.md) · [部署说明](../../deploy/README.md#lock-01-web-preview) · [架构与进度图](../architecture/architecture-map.html)
- 下次先写 LOCK-02 首片合同。建议从独立加密私聊的首次成功提交起算，按离线跨过到期点、重试和备份恢复确定可验证的保留边界。真实成员内测和对外部署按实际安排复核。[接下来的事项](../status/current.md#接下来的事项)

收尾文档变更通过仓库检查。Go、SQLite、生产 Web 和本机 HTTPS 的结果见各批次对应记录。LOCK-01 首片按单台 Mac 的范围完成验收，候选仍由本地配置显式启用。
