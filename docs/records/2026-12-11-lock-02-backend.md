# LOCK-02 Go 和 SQLite 首批验证

2026-12-11。基线 `4280174`。在单台 Mac ARM64 上用 Go 1.26.3、回环 HTTPS 和临时 SQLite v15 库验证试验 API。使用两个合成账号，Go 测试预置已核对的设备配对，注入可控时钟和信封写入失败。现有 Chrome `158.0.8127.108` 与锁定 WASM `19.0.1` 的 LOCK-01 双端核对、生产 Web 和 LOCK-02 隔离探针作为回归复跑。[后端测试](../../internal/chat/encryption_expiry_test.go) · [首片合同](../planning/lock-02-first-slice.md)

| 场景 | 后端结果 |
| --- | --- |
| 提交与回执 | 信封写入失败时整笔回滚。首次成功提交保存固定 24 小时的到期时间。到期后原样重试取得同一回执，变更限时选项后复用请求标识被拒。关掉新建限时开关并重启后，原回执及到期时间仍有效。 |
| 到期与分页 | 到期前 1 毫秒可读取单条密文。到期时，单条读取返回 `410`，实时历史过滤到期项，旧代次和匿名请求仍按原权限规则拒绝。即使清理密文并重启，原到期游标也能继续分页。 |
| 批次与清理 | 部分到期时沿用批次令牌，全部到期并清理后仍可确认原空批次。确认可重试，序号上界后的消息仍可补拉。重复清理保留元数据并去除到期密文和相应待投递信封。 |
| 会话与备份 | 服务端拒绝复用限时会话及用既有会话发送限时消息。只含限时键的上传保持原计数和 ETag，混合上传和重试只保存非限时键。现有恢复历史接口只返回对应的非限时密文。 |
| 迁移与开关 | v12 至 v14 加密快照可按原代次隔离流程恢复为 v15。v14 的既有消息保留原密文、回执摘要和发送时间，到期字段为空。试验开关默认关闭，关闭时新建限时消息被拒。 |

验收范围为 Go API 和 SQLite。生产 Web 的限时发送入口、轮换、到期界面以及包含限时消息的快照联合验收在下一批进行。浏览器隔离探针仍使用测试时钟和到期夹具。[本机验收表](../planning/lock-02-first-slice.md#acceptance)

```sh
go test -mod=readonly -count=1 -race ./... ./testdata/lock-01-delivery
go vet -mod=readonly ./...
LOCK01_BROWSER_TESTS='^Test(LOCK01BrowserConfirmedChat|LOCK01BrowserProductionWeb|LOCK02BrowserExpiry)$' \
  bash testdata/lock-01-delivery/run-browser-probe.sh
python3 scripts/check-repo.py
```
