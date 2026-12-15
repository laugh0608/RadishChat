# LOCK-01 设备与实例恢复验收

2026-12-07，基线 `6171b68`。本批验证启用试验开关后的 Go HTTPS、SQLite v14、Matrix Rust Crypto WASM `19.0.1` 和 Chrome `158.0.8127.108`。浏览器使用合成账号、临时数据库和测试证书。候选镜像使用 Caddy 2.11.4 的本机内部 CA。[实施合同](../planning/lock-01-implementation-contract.md#snapshot-and-key-backup) · [历史恢复 API](../api/v1.md#encrypted-recovery)

| 场景 | 本机结果 |
| --- | --- |
| 设备更换 | 原设备用 SDK 签名备份公钥并上传两把加密会话键，原样重试返回相同数量和 ETag。另一账号读取返回 404。更换设备用错误恢复材料时客户端拒绝，用匹配材料仅恢复两条已备份的消息。恢复使用独立内存存储，取得历史后仍需双端 SAS 才能拉取实时信封。 |
| 正常重启及快照回退 | 正常重启保留设备资格、清单、代次和原确认进度。快照早于领走一把公钥与撤销旧设备。恢复后旧会话、设备凭据、配对、已领公钥和存放的信封及进度都无法复用。原待发字节、旧历史代次和使用新代次重试的旧确认标识均返回 409。新设备完成真实 SAS 后只收到新代次的消息与信封。 |
| 历史版本复核 | 快照包含之后被删除的版本。恢复后该版本保持隔离。独立记录核对后指定放行另一个版本，只登录站点即可用匹配材料恢复相同的两条消息。恢复后的版本保持只读。未放行时拒绝加密操作，经快照外记录确认后来停用的账号后重新停用，禁止放行。 |
| Linux ARM64 候选 | `radishchat:lock01-recovery-local-20261207`，镜像 ID `sha256:8d61db095367422251589fb92bfebc9dd4ad6044a16a9b4e34b90caa3a2aca88`。在 Caddy HTTPS 下验证正式二进制的 `backup`、拒绝把备份直接用于启动、`restore` 到新路径、旧会话 401、普通会话入口可用，以及加密入口经 `ops encryption allow-account` 放行后可重新登记。结束后清理容器、临时卷和浏览器数据。 |

`go test -mod=readonly ./... ./testdata/lock-01-delivery` 覆盖普通聊天、账号恢复、Bot 重新授权、维护审计、旧版本迁移及新加密恢复。浏览器复验使用 `bash testdata/lock-01-delivery/run-browser-probe.sh`，构建生产 Web 与隔离探针，运行投递和恢复两组场景。容器验证使用部署文档的恢复命令及验收 Compose，源和目标数据库路径分开。[部署说明](../../deploy/README.md#sqlite-backup-restore) · [浏览器验证入口](../../testdata/lock-01-delivery/run-browser-probe.sh)

本机浏览器的恢复页面为测试入口，候选镜像提供实际 Go API 与未开放加密入口的生产 Web。下一批验收正式 Web 的同源资源分发、限定 CSP、目标反代和受控成员使用的浏览器。服务能力通告当前保持关闭。[Web 放行合同](../planning/lock-01-implementation-contract.md#web-delivery)
