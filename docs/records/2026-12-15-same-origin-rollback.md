# 回退到原 HTTPS 地址后，旧标签页混入普通群历史

2026-12-15，单台 Mac 复现，**同地址回退未通过，产品尚未修复**。旧页面可能显示“已连接”并收到最新一条消息，同时漏掉恢复库中 53 条正文。普通刷新可以重建历史，旧草稿和重试入口仍在。维护期间请先核对未确认消息并关闭旧页面。[维护提示](../../deploy/README.md#sqlite-backup-restore) · [WEB-01-02](../topics/clients.md#web-01-02) · [OPS-01-04](../topics/deployment.md#ops-01-04)

## 条件与对照

`3dce7a5` 的[跨端口演练](2026-12-15-group-upgrade-rollback.md)已复跑通过。沿用三个合成账号、同一普通群、相同的成员资格与加入下界。每轮从空卷建群，P2 在第 5 条后备份，恢复到独立卷。P3 在原卷升级，重试第 5 条取回原确认，离线跨页补齐第 6–56 条。注册和加密候选在升级及回退期间均关闭。

| 角色 | 源码 | 本轮 Linux ARM64 镜像 ID |
| --- | --- | --- |
| P2 建群、恢复和回退 | `6fc2d1e` | `sha256:bb79619c8c8ce741d0f840bbfb6586c01ae69fb2ca17799669d6bf86a95c1c1d` |
| P3 原卷升级 | `b5bb988` | `sha256:72acde3c69fed6b7576f1758ab7dfe91f031a4a76f76a4c2e070f94bd190cf62` |

Docker 29.8.2、Compose 5.5.0、Caddy 2.11.4、Playwright CLI 0.1.25、Chrome 158.0.8127.108。原卷与恢复卷各自使用临时 CA。校验两个入口的证书后将公钥指纹限定在隔离 Chrome。停止原应用和代理，再让恢复项目的代理使用原回环端口，应用公开 URL 同步切换。浏览器的协议、主机名和端口均保持不变。

<a id="tabs"></a>

## 两个标签页如何分化

1. B 的两个页面都读到第 56 条。两页分别发送第 57、58 条，在 Chrome 确认服务端返回 `201` 后中断响应。两页都看到第 4–58 条，各自的输入框、`sessionStorage` 和重试按钮保留对应请求。两页同时离线。停服核库，v15 副本有 58 条，v11 备份及恢复库各有 5 条，三份副本均通过完整性和外键检查。
2. 切回 P2 恢复库。为控制顺序，恢复浏览器网络时暂时中断第二页的 API 请求。第一页携旧 Cookie 请求 `/api/v1/rooms` 收到 `401`，回到登录页，聊天记录和编辑器消失，本页草稿键已清除。用未缓存的同源入口加载 P2，B 重新登录，输入框为空，原群只含第 4、5 条。旧资格读写均被拒，当前资格仍读不到第 1–3 条。
3. 群主 A 在恢复库发送新正文，ID 从 6 开始复用。第一页看到新第 6 条。两页再次离线，解除第二页的请求拦截，A 在独立浏览器上下文中将恢复库写到各轮指定位置，再让两页恢复网络。第二页直接使用共享的新登录，未收到 `401`。会话列表返回相同的群和成员资格。
4. 每轮最终写到第 59 条。对照 A 的两页历史响应和 B 第一页的完整可见历史，第二页仍显示旧的第 6–58 条，随后出现恢复库的第 59 条。普通刷新并重新打开该群，前翻后第 4–59 条与恢复库逐条一致。第 58 条旧草稿的正文和请求标识仍在，页面仍提供“重试发送”。同一页改用全新查询参数确认加载 P2 后，历史正确，旧草稿依然可重试。全程未点击这两条旧请求的重试按钮，第二页未发出消息 POST，恢复库第 59 条之后为空。

| 第二页重连时恢复库最新 ID | 第二页首次增量请求 | 返回消息数 | 写到第 59 条后保留的旧正文 | 遗漏的恢复库正文 |
| --- | --- | --- | --- | --- |
| 6，低于原游标 | `after=58` | 0 | 53 条 | 53 条 |
| 58，追平原游标 | `after=58` | 0 | 53 条 | 53 条 |
| 59，超过原游标 | `after=58` | 1 | 53 条 | 53 条 |

[会话组件](../../web/src/main.tsx)用群 ID 和成员资格标识定位页面，增量读取从 `newest.current` 开始，空页保留原游标，消息按 ID 合并。[草稿键](../../web/src/drafts.ts)包含账号、群和资格。这些标识在本次恢复后都相同。第二页沿用原组件和本页存储，未触发退出或撤权清理。三组对照说明仅检查最新 ID 是否变小会漏掉后两种情况。

<a id="entry"></a>

## 为什么普通刷新仍加载 P3

首轮在核对回退入口时遇到脚本版本不符，停止于重新登录之前。随后用 Chrome DevTools Protocol 记录主文档的条件请求及实际响应码，并在同源的新 URL 上独立核对 P2 脚本。这样可以分别观察入口版本、内存中的消息和标签页草稿。

| 操作 | 条件时间或响应时间（UTC） | 实际结果 |
| --- | --- | --- |
| 第一页回到登录页后普通刷新 `/` | `If-Modified-Since` 为 2026-12-15 12:41:59 | `304`，仍引用 P3 入口脚本 |
| 第一页打开 `/?rollback-control` | `Last-Modified` 为 2026-12-01 12:10:24 | 引用 P2 入口脚本，登录后可见快照历史 |
| 第二页混读后普通刷新 `/` | `If-Modified-Since` 为 2026-12-01 12:10:24 | `304`，仍引用 P3 脚本，重新加载历史后正文正确 |
| 第二页打开 `/?rollback-late` | 使用独立缓存键 | 引用 P2 脚本，旧草稿和重试入口仍在 |

两个版本的首页均以 `Cache-Control: no-cache` 和 `http.ServeFile` 返回 `index.html`。本轮旧镜像的文件时间更早，浏览器重新校验后仍可复用缓存内容。时间与构建产物有关。混读在第二页刷新之前就已出现，入口缓存无法单独解释这一现象。[Web 路由](../../internal/chat/server.go)

## 复跑与判定

按[构建步骤](2026-12-15-group-upgrade-rollback.md#rerun)准备两个镜像、临时目录 `work` 和 Playwright CLI。先跑原跨端口对照，再执行以下诊断。每次都新建并清理两套临时项目。任一轮发现残留时，完成三轮后保留退出码 2。

```sh
(
  result=0
  for last in 6 58 59; do
    PATH="$work/node_modules/.bin:$PATH" python3 testdata/group-upgrade/run-acceptance.py \
      "$(cat "$work/6fc2d1e.id")" "$(cat "$work/b5bb988.id")" --same-origin "$last" || {
        code=$?
        [ "$code" -eq 2 ] || exit "$code"
        result=2
      }
  done
  exit "$result"
)
```

[运行入口](../../testdata/group-upgrade/run-acceptance.py)未指定选项时保留原对照。`--same-origin` 省略数字时按 6 运行。[浏览器场景](../../testdata/group-upgrade/browser-scenario.js)核对页面正文、草稿、响应及接口历史，输出摘要。三轮均输出 `GROUP_SAME_ORIGIN_STALE_STATE` 并退出 2。只有未探测到残留才输出 `GROUP_SAME_ORIGIN_CLEAN` 并退出 0。未完成运行或断言失败应检查具体报错。原跨端口对照输出 `GROUP_UPGRADE_ROLLBACK_PASSED` 并退出 0。应用与代理日志均未检出合成正文标记、密码及邀请码。

<a id="follow-up"></a>

## 修复评审要回答的问题

- **历史何时可以接续。** 评审如何在重连、重新登录和恢复快照时辨认历史是否连续。覆盖上表三种时机、旧服务缺少新信号、已经打开的旧页面及迟到响应。以恢复库当前授权为准核对正文与游标，并保留普通断线跨页补拉。
- **如何处理未确认请求。** 历史连续时保留原样重试能力。恢复库缺少原确认时，明确旧请求如何隔离、用户如何核对，避免在未核对前继续提交。
- **如何确认入口版本。** 验证旧、新镜像的入口文件时间相同或倒退时，普通重载能否获得正确入口，并单独覆盖已部署的旧版本。明确维护者能做的处置与需要客户端升级的部分。

本次仅验证两个指定版本、同账号同资格的普通群和人为控制的标签页恢复顺序。未验证其他账号、其他浏览器、真实成员、加密数据、人工重发后果或修复效果。

<a id="review"></a>

## 后续评审与验证基线

2026-12-15，`153e4e0` 提交了上面的复现、运行脚本和维护提示。[修复评审](../planning/same-origin-rollback.md)建议先验证恢复副本内更新普通成员资格标识，保留成员的历史可见下界。正式代码尚未变更，本节沿用上面的 Chrome 结果。

- 对照 `6fc2d1e` 和 `b5bb988`，[普通房间服务](../../internal/chat/rooms.go)与[草稿存储](../../web/src/drafts.ts)在两版间无差异。两版 Web 均在普通消息读取、前翻和发送时提交成员资格，按房间与资格重建会话。P2 的 `backup` 和 `restore` 同用 `CopyDatabase`，当前[维护入口](../../cmd/radishchat/main.go)已区分备份和恢复。
- 核对本机 Go 1.26.3 的 `net/http/fs.go`。对仅含 `If-Modified-Since` 的普通 GET，文件时间按秒取整后早于或等于请求时间时可返回 `304`。零修改时间跳过此项检查。现有[入口测试](../../internal/chat/server_test.go)覆盖 CSP、开关与哈希资源，尚缺文件时间倒退及相同的请求对照。
- 在 macOS ARM64、Go 1.26.3 上运行下列命令，20 项顶层测试全部通过。覆盖当前备份恢复、重入与资格检查、普通消息补拉与重试、Bot 恢复、加密快照隔离及 Web 候选开关。未在此轮修改合成副本或复跑浏览器，资格轮换与入口改动的实际效果待验。

```sh
go test -mod=readonly -count=1 -race -v -run '^Test(DatabaseBackupAndRestoreInvalidateAuthentication|CopyDatabase.*|MigrateV[12][A-Z].*|EncryptionDeviceMigrationPreservesV11Chat|RoomRequestsRequireMatchingMembershipWhenSpecified|Group.*|MessageConfirmationAndRetryAfterLostResponse|FailedMessageWriteIsNotConfirmed|PagingAcrossReconnectAndRejoin|Pagination|BotEventRestartAndRestore|EncryptionSnapshotQuarantinesOldAccountAndConsumedKey|RestoreLegacyEncryptionSnapshotsUpgradesAndIsolates|EncryptionWebPreviewPolicyAndRollback)$' ./internal/chat
```
