# LOCK-03 第三批隔离验证 · 混合密钥备份与快照恢复

2026-12-15。基线 `fea48a1`（第二批邀请、设备核对与撤权）。单台 Mac ARM64，Go 1.26.3、SQLite v15、Node.js 24.16.0、Chrome `158.0.8127.108`、Playwright CLI `0.1.25` 和 Matrix Rust Crypto WASM `19.0.1`。[实施合同](../planning/lock-03-implementation-contract.md#acceptance) · [第一批投递](2026-12-15-lock-03-restricted-delivery.md) · [第二批成员](2026-12-15-lock-03-membership.md)

**结论。** 在一个私聊房间和一个三人群共用 B1 设备的场景中，服务端拒绝了包含群房间的原始 SDK 批次。测试客户端只备份两条非限时私聊对应的会话密钥。快照恢复后，获准版本只能解出这两条私聊。旧群仍隔离，三人重新登记设备并逐对核对后可以在新群收发。

正式产品代码、API 和数据库迁移未改动。群准入、领钥和投递由[第二批夹具](../../internal/chat/lock03_membership_probe_test.go)提供。私聊、限时发送、备份读写、设备登记和快照维护使用仓库现有实现。[第三批 Go 测试](../../internal/chat/lock03_backup_probe_test.go) · [浏览器场景](../../testdata/lock-03-group/backup-scenario.js)

<a id="mixed"></a>

## 同一设备上的三类会话

A1 和 B1 先通过现有私聊接口完成双向 SAS，B1 仍无法读取群清单。三人经邀请另行完成群内三对 SAS。A1 发出一条非限时私聊、一条 24 小时限时私聊和一条群消息，B1 按实际投递导入并解密。此时同一个 SDK 实例拥有三把会话密钥。B1 创建并签名一个账号备份版本。

| 检查 | 结果 |
| --- | --- |
| 故意提交未筛选的原始 SDK 批次 | [服务端](../../internal/chat/encryption_backup.go)校验私聊房间资格时返回 `404`，备份房间列表为空。原 SDK 实例已备份数为 0，未确认该批。 |
| 单独提交限时会话键 | 服务端跳过该键，`count=0`、`etag="0"`。 |
| 私聊历史响应标记还有下一页 | 夹具停止处理并报告历史不完整。浏览器未发出备份写请求。 |
| 仅备份第一条非限时私聊 | 服务端提交后只发响应头，主动中断响应体。客户端用原字节重试一次，`count=1`、`etag="1"`。 |
| 再收到另一条非限时私聊 | 仅上传新增的一把密钥，`count=2`、`etag="2"`。两轮结束后分别再检查一次，均无重复上传。 |

[备份夹具](../../testdata/lock-03-group/backup-fixture.mjs)读取本人私聊房间、当前代次的消息及已备份会话清单。只按房间 ID 与会话 ID 同时匹配非限时消息，排除已保存项。用 `exportRoomKeys` 筛选，交给独立的内存 `OlmMachine` 导入、加密和组批。发出前复核房间、目标全集与导入数，成功后只确认该内存实例发出的完整请求。未将筛选后的结果用于确认原混合批次。

浏览器观察到筛选路径共三次 PUT，包括一次相同字节的重试，每次都只带期望的私聊会话。服务端在原库和恢复库各核对到两把备份键，均对应非限时私聊，未匹配到群会话。原始混合请求和单独限时请求只用于负向对照，另行计数。

<a id="restore"></a>

## 从移除 C 前的快照恢复

1. **保留旧状态。** C1 已解密群消息但尚未确认批次。调用 [BackupDatabase](../../internal/chat/backup.go) 后，A1 在源库移除 C1，确认 C1 无法补拉。关闭源 HTTPS 服务和数据库，使用 `CopyDatabase` 将快照恢复到新路径。恢复实例关闭新建限时消息的开关。只读复核原库仍有两名成员，恢复库旧群保留三名账号的历史关系和一条旧密文，原设备资格、群信封与批次均已清空。
2. **分开放行。** 新浏览器上下文重新登录。B 账号未放行时备份入口返回 `403`，提前放行版本失败。通过[维护函数](../../internal/chat/encryption_recovery.go)分别放行三个合成账号后，B 的备份列表仍为空。A 无权放行或读取 B 的版本。单独批准 B 的指定版本后仅可读取，换成新代次写入仍返回 `409`。
3. **实际恢复。** 在登记新设备前，错误恢复材料被拒。独立内存读取器导入两把密钥，逐条核对两条非限时私聊的正文和顺序。直接给它限时与旧群密文，均得到缺少房间密钥。按旧群 ID 请求备份密钥和消息均返回 `404`。
4. **隔离与重建。** 分别在账号放行前、放行后、指定版本放行后、新设备启用后和重建群后检查旧群。清单、补拉、旧批次确认、领钥和旧发送请求均返回 `403`。三个账号通过现有接口登记并启用新设备，A 创建不同标识的群，重新邀请并完成三对 SAS。原发送请求及旧批次令牌用于新群均返回 `409`。三台设备各发一条，另外两台均解密并确认，三台都解不开旧群密文。

快照清理复用了第二批的测试库撤权触发器。旧账号关系与密文可能保留，先前取得的密钥与副本仍由原设备持有。恢复后的隔离依据是新代次、授权状态和新设备的实际读取结果。

<a id="limits"></a>

## 实施前仍需评审

- 当前 [Web 备份](../../web/src/encryption/crypto.ts)仍按 SDK 原批次上传。测试方案将筛选出的私聊密钥短暂导出到页面内存，未写入存储或日志。正式采用前须评估明文密钥在 JavaScript 内存中的暴露、存活时间及异常清理，不能承诺内存副本已被擦除。
- 只覆盖单个私聊房间、单页完整历史及备份清单。多房间、多页、大批量、并发变更、页面中断和错误提示尚未验证。服务端拒绝未筛选群房间的证据只覆盖可见的房间与会话字段，不能证明它能判断密钥密文的内部内容。
- 现有 LOCK-01/02 生产 Web 已复跑。加密群仍无产品入口，群提示、普通历史、Bot、SSE、举报、导出、日志、迁移与关闭入口、辅助技术及真人体验须在产品候选上另验。是否开始正式编码由项目所有者按[重审条件](../planning/lock-03-implementation-contract.md#review-decision)决定。

## 复跑

仓库根目录使用锁文件对应的 Web 依赖与本机 Chrome。以下脚本在临时目录准备固定版本 CLI 和测试构建，使用回环 HTTPS 与独立 SQLite，结束后清理。仅用合成凭据、消息和恢复材料。

```sh
NODE_PATH="$PWD/web/node_modules" node testdata/lock-03-group/sdk-probe.cjs
bash testdata/lock-03-group/run-browser-probe.sh
LOCK01_BROWSER_TESTS='^Test(LOCK01BrowserProductionWeb|LOCK02BrowserProductionWeb)$' \
  bash testdata/lock-01-delivery/run-browser-probe.sh
go vet -mod=readonly -tags=lock01probe,lock01browser ./internal/chat
go vet -mod=readonly ./...
go test -mod=readonly -count=1 -race ./... ./testdata/lock-01-delivery
python3 scripts/check-repo.py
```

第三批另以浏览器入口所用的临时 `LOCK03_PLAYWRIGHT_CLI`，带 `-race -tags=lock01probe,lock01browser -run '^TestLOCK03BackupIsolation$'` 单独通过。常规 Go 竞态检查不包含带标签的浏览器测试。
