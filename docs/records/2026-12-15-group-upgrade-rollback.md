# 普通小群从 P2 升级到 P3 及回退

2026-12-15，本机通过。**正常升级保留了站点会话、三人的成员资格和历史边界。回退到升级前备份后，旧会话失效，重新登录只能读取备份时获准的历史。** 演练使用三个合成本地账号，加密候选开关全程关闭。[OPS-01 升级与恢复](../topics/deployment.md#sqlite-v2-migration) · [普通群授权](../api/v1.md#group-history)

## 版本与环境

`9e577a4` 记录立项评审和演练计划。两份产品源码各自从 Git 归档导出，用对应版本的 Dockerfile 构建。验收脚本使用当前工作区的[双实例配置](../../deploy/compose.acceptance.yaml)，各项目仅启用 `chat-a` 和 Caddy。

| 用途 | 提交 | Linux ARM64 本机镜像 ID |
| --- | --- | --- |
| P2 建群、备份、恢复和回退 | `6fc2d1e` | `sha256:b773ae51eba3ab588c39286faa9ef48c8b084bef2ba93d265155cddb8b5b0762` |
| P3 原卷升级与续聊 | `b5bb988` | `sha256:a8beeb54dfa89acd62188535f5a07a5f354e9f88eed0c03b9e5868ec53b0bfac` |

单台 Mac，Docker 29.8.2、Compose 5.5.0、Caddy 2.11.4、Python 3.14.5、Node.js 24.16.0、Playwright CLI 0.1.25、Chrome 158.0.8127.108。两个临时 Compose 项目使用独立数据卷、子网和回环端口。分别用临时 CA 校验主机名和证书，再把两张叶证书的公钥指纹交给隔离 Chrome。系统信任设置保持原样。

<a id="upgrade"></a>

## 升级与重试

1. **建立两次成员资格。** A 建群并加入 C。A 发第 1 条后添加 B，B 发第 2 条。A 移除 B 后，B 读历史返回 `404`。A 发第 3 条，再次添加 B。B 的资格标识已变化，最后可见消息 ID 为 0。C 发第 4 条，B 页面只能看到这一条。
2. **留下已提交但未收到确认的消息。** B 在 P2 页面发送第 5 条。Chrome 在响应阶段读到 `201` 后中断该次响应，页面保留草稿和重试入口。群主读到 1–5。停服后用 P2 维护命令从只读源卷备份，先将备份恢复至独立空卷。两份 v11 文件均无登录会话，成员关系和 5 条消息逐项相同。
3. **在原卷升级。** 注册及三个加密候选开关关闭，由 P3 打开原卷。B 在原标签页重载，加载新的 Web 入口脚本，原登录和草稿仍有效。正式加密能力及两项候选通告均为 `false`，加密页面与设备接口均返回 `404`。点击重试发送后，请求体与首次发送逐字节相同，返回 `200`、原 ID 和原毫秒时间。草稿清空，同标识改正文返回 `409`。
4. **断线跨页补拉。** B 页面显示已离线期间，A 连发第 6–56 条，B 仍显示第 4、5 条。恢复网络后浏览器按 `after=5` 和 `after=55` 补拉，另用接口核对两页分别有 50 条和 1 条。B 页面按序显示第 4–56 条，恰好 53 条。前翻 `before=6` 仅得第 4、5 条。
5. **停服核库。** P3 对升级后的原卷执行备份，副本为 v15，共 56 条。与升级前相比，三人的资格标识及加入下界均未变化，B 的下界为 3。前 5 条的消息 ID、房间、发送人、原文、请求 ID 和发送时间一致。三份核验文件均通过 SQLite 完整性和外键检查。

<a id="rollback"></a>

## 从升级前备份回退

停用升级实例后，P2 从预先恢复的独立卷启动，注册关闭。两个入口使用同一主机名和不同端口。浏览器确认旧 Cookie 确已随 `/api/v1/me` 请求发出，返回 `401`。重新加载 P2 原入口脚本并登录后，B 仍是原账号，只看到第 4、5 条。A 看到第 1–5 条，`after=5` 为空。A 发送一条内容和请求标识均不同的新消息，获得 ID 6，B 收到该消息。

在升级前、升级后重试前及回退重新登录后，均复核 B 的旧资格读写返回 `404`，当前资格重试第 2 条返回 `409` 且只含错误说明。旧游标无法取回第 1–3 条。**回退会失去备份之后的写入，数字 ID 可能重新使用。** 本轮两个库的第 6 条内容不同。真实回退前须核对快照之后的账号处置和数据损失。[维护步骤](../../deploy/README.md#sqlite-backup-restore)

首轮脚本把新版备份标记用于 P2，在核验 v11 备份时停止。对照 `6fc2d1e` 的 `cmd/radishchat/main.go`，其备份、恢复均调用 `CopyDatabase`。修正后分别核对旧版备份和恢复库的 `application_id=0`，以及[新版备份](../../internal/chat/backup.go)的 `0x5243424B`。是否带标记取决于生成副本的命令版本，不能仅从库版本推断。

两次完整演练通过。最终复跑还检查了 Web 入口脚本切换、成员名单、候选入口关闭及三阶段应用和代理日志。日志未见合成正文标记、密码或邀请码。仅覆盖普通群成功升级和主动回退，未注入迁移故障，未覆盖外部实例、真人体验、Bot 重授权、加密收发及原页面在同一来源直接切回旧库时的缓存行为。

<a id="rerun"></a>

## 复跑

在仓库根目录运行。需要本机 Unix 套接字 Docker、Compose、已有的 `caddy:2.11.4-alpine`、Chrome、OpenSSL、Python 3 和 Node.js。确认 `172.30.245.0/24` 及 `172.30.246.0/24` 可用。[验收入口](../../testdata/group-upgrade/run-acceptance.py)按本机镜像 ID 启动，调用[浏览器场景](../../testdata/group-upgrade/browser-scenario.js)，退出时清理临时项目、卷、浏览器和数据库。

```sh
set -eu
work=$(mktemp -d)
for rev in 6fc2d1e b5bb988; do
  mkdir "$work/$rev"
  git archive -o "$work/$rev.tar" "$rev"
  tar -xf "$work/$rev.tar" -C "$work/$rev"
  docker build --iidfile "$work/$rev.id" "$work/$rev"
done
npm install --prefix "$work" --cache "$work/npm-cache" --ignore-scripts --no-save --no-audit --no-fund @playwright/cli@0.1.25
PATH="$work/node_modules/.bin:$PATH" python3 testdata/group-upgrade/run-acceptance.py \
  "$(cat "$work/6fc2d1e.id")" "$(cat "$work/b5bb988.id")"
```

确认输出 `GROUP_UPGRADE_ROLLBACK_PASSED`。外层构建目录和镜像由调用方管理，仅清理本次创建且不再使用的资源。本轮另在 `9e577a4` 工作区通过 16 项 Go 定向竞态测试，覆盖备份恢复、迁移、成员授权、重试、分页与补拉。

```sh
go test -mod=readonly -count=1 -race -v -run '^Test(DatabaseBackupAndRestoreInvalidateAuthentication|CopyDatabase.*|MigrateV[12][A-Z].*|EncryptionDeviceMigrationPreservesV11Chat|RoomRequestsRequireMatchingMembershipWhenSpecified|Group.*|MessageConfirmationAndRetryAfterLostResponse|FailedMessageWriteIsNotConfirmed|PagingAcrossReconnectAndRejoin|Pagination)$' ./internal/chat
```
