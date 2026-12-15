# LOCK-03 密钥收件人与三账号隔离探针

2026-12-11。基线 `db58000`。单台 Mac ARM64，Go 1.26.3、Node.js 24.16.0、SQLite v15、Chrome `158.0.8127.108`、Playwright CLI `0.1.25` 与仓库锁定的 Matrix Rust Crypto WASM `19.0.1`。[首片评审草案](../planning/lock-03-first-slice.md)

## SDK 收件人

A1 给三人群发送时，准入设备为 B1、C1。B2 与 B1 属于同一账号，且已通过夹具指纹核对并预置为受信任。`shareRoomKey()` 配合 `onlyTrustedDevices()` 生成的同一个 SDK 请求包含 B1、B2、C1 三份 Olm 信封。只向 B1、C1 投递，混合请求整批保留为未确认。随后废弃出站 Megolm 会话，新会话仍可收发。将 B2 明确替换入群后，B2 可以解密新消息，解密此前夹具密文仍缺少密钥。Node 和 Chrome 得到了相同的混合目标集合。[SDK 试验](../../testdata/lock-03-group/sdk-probe.cjs) · [共享试验代码](../../testdata/lock-03-group/sdk-fixture.mjs)

## 回环 HTTPS 与 SQLite

三个合成本地账号使用实际站点登录和 Cookie，四台合成设备在独立 Chrome 上下文中运行实际 SDK。测试路由绑定站点会话、设备、房间清单版本和本次准入，使用独立的夹具表。每次新发送分配一个 Megolm 会话，三人场景每条实际提交两份信封，两个有效设备时提交一份。本机量到的是信封数，吞吐、单设备队列上限和长时间积压尚待测量。[Go 夹具](../../internal/chat/lock03_browser_probe_test.go) · [Chrome 场景](../../testdata/lock-03-group/browser-scenario.js)

| 场景 | 本机结果 |
| --- | --- |
| 准入与离线 | C1 加入前无法取得群清单，B2 无补拉权限。C1 加入后，A1、B1、C1 均可发送并接收。B1 离线期间的两条消息在回连后补拉解密。C1 的历史从本次加入起算，后来获得的密钥无法解开加入前的密文。 |
| 提交、回执与撤权 | 注入第二份信封写入失败后，整笔回滚。先提交再移除时，仍在群的原发送设备重载后按原字节重试，得到同一消息 ID。先移除再提交时，旧清单请求返回 `409`。C1 的补拉及原批次确认失效。A1、B1 各自换钥后继续收发，C1 用此前拥有的密钥解不开这两条新消息。 |
| 重入与设备替换 | C1 再入群获得新的消息下界，旧批次和旧发送请求被拒。B2 替换 B1 后只取得新历史，可和 A1、C1 互发。B1 无法取得新历史或解开新密文。缺失、额外和重复的信封目标均返回 `403`，正确提交可以继续使用原请求 ID。 |
| 快照隔离 | 用现有 `BackupDatabase` 和 `CopyDatabase` 恢复移除 C1 前的合成快照。夹具依据现有恢复代次隔离旧群，旧群补拉和清单返回 `403`，原请求投给新群返回 `409`。新建的夹具群能收发。SQLite 普通消息表为空，夹具密文未出现合成明文标记。 |

群成员变更、设备替换和批次状态由测试路由实现。群内 SAS、成员自行退出、接入正式的设备撤销、群密钥备份排除和普通历史、Bot、SSE、导出的群隐私覆盖，留待实施合同与产品验收。快照结论来自生产恢复代次与夹具的联合验证，旧群数据仍保留在这个合成快照中。已下载的内容与密钥仍由各设备持有。

实施合同要写明 SDK 生成、服务端提交与 SDK 确认的顺序，规定混合请求全批不确认、恢复待发请求后废弃旧出站会话，以及服务端精确校验目标集合。每条消息均换钥是当前探针选择，保留为首片待评审成本项。首批实现还需明确群 SAS、撤权与群备份保护各自的验收边界。[探针判据](../planning/lock-03-first-slice.md#probe)

## 复跑

在仓库根目录使用按 `web` 锁文件安装的依赖，浏览器探针需要本机 Chrome。探针使用回环 HTTPS、限定测试证书指纹、临时 SQLite 与浏览器目录，运行结束后清理。普通沙箱阻止 Chrome 启动，本机复跑允许测试进程启动 Chrome。首次恢复场景与活跃场景争用了同名 Playwright 会话，改为在两个子测试间关闭浏览器后通过。

下列检查均通过。LOCK-01/02 回归覆盖生产 Web 构建，以及既有加密私聊、限时消息和快照恢复路径。

```sh
NODE_PATH="$PWD/web/node_modules" node testdata/lock-03-group/sdk-probe.cjs
bash testdata/lock-03-group/run-browser-probe.sh
LOCK01_BROWSER_TESTS='^Test(LOCK01BrowserProductionWeb|LOCK02BrowserProductionWeb)$' \
  bash testdata/lock-01-delivery/run-browser-probe.sh
go test -mod=readonly ./... ./testdata/lock-01-delivery
go vet -mod=readonly -tags=lock01probe,lock01browser ./internal/chat
python3 scripts/check-repo.py
```
