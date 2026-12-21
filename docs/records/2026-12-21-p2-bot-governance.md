---
maintenance: living
---

# P2 独立 Bot 与实例治理联合验收 · 2026-12-21

本机使用 `192e4f6` 的同一份服务镜像与独立 Go 进程。采用本地邀请码注册三个合成账号，分别扮演群主、普通成员和兼任 Bot 所有者的成员。P3 候选关闭。目标实例和真人观察仍按[受邀小群步骤](2026-12-01-p2-small-group-rehearsal.md#target-instance)另验。

<a id="command"></a>

## 第一批 · 独立接入与群内回复

- [键鼠场景](../../testdata/bot-acceptance/joint-browser.js)在三个 Chrome 会话里注册、建群、创建 Bot、签发凭据、发起并批准跨账号安装。审批前，普通成员的生效清单为空，Bot 拉取事件返回 `404`，用 Bot 凭据读取群历史返回 `401`。
- Bot 所有者在申请前发了一条普通消息，群主在批准后又发一条。事件页仍为空。窄屏成员用 Enter 触发 `ping` 得到 `202`。事件页只有一条 `command.requested` v1，事件 ID 与提交回执一致，载荷只有 `{"command":"ping"}`。
- 在应用容器外运行 [pingbot](../../examples/pingbot/README.md)。群主和普通成员的界面均显示带 Bot 标识及展示名的 `pong`。三方授权历史逐条一致，两条原消息未改变，仅新增一条 Bot 回复。游标与事件页一致，目录权限 `0700`，游标与临时凭据文件权限 `0600`。

<a id="lifecycle"></a>

## 第二批 · 轮换、移除与重装

在第一条回复落库、进程写好游标后开始。每次继续处理前先经公开事件接口确认队列内容，随后用独立进程处理，核对三方历史中的原 ID、作者、时间、正文与新增回复。

| 操作 | 实测 |
| --- | --- |
| 所有者在 Web 轮换凭据 | 新旧凭据不同。旧凭据查询 Bot 身份和拉取事件均返回 `401`。旧进程自行以退出码 1 停止，诊断含 `HTTP 401`，已保存的游标不变。 |
| 成员再发一次命令 | 按原游标查询仅新增一条事件。以新凭据、原安装、原目录重启，游标推进，历史仅多一条 `pong`。 |
| 群主移除安装 | 成员看到授权结束，命令按钮消失。Bot 所有者清单为空。凭据仍可读 Bot 自身身份，原安装拉取、回复以及普通成员发新命令都返回 `404`。进程自行以退出码 1 停止，诊断含 `HTTP 404`。 |
| 同一 Bot 重新申请并批准 | 安装 ID 改变。批准前新安装和批准后原安装均不可读。新队列为空，带旧游标拉取新安装返回 `400`。复用原目录时写入另一游标文件。三方均保留两条普通消息和原两条回复，仅新增一条回复。 |

<a id="run"></a>

## 复跑条件

本机 Linux ARM64 服务镜像 ID 为 `sha256:bfa68febad30d600a40f638a5c34bfd93505c9fa1bf3da8d80d9f1c9d746161d`，macOS ARM64 进程文件 SHA-256 为 `e5ca6ee1f1a6dda6a4ad55fe79185e98fc9ceb4bcf3d873d389d7db6b04777e0`。使用本机 Unix 套接字 Docker、Compose V2、已缓存的 `caddy:2.11.4-alpine`、Go、Chrome、OpenSSL、Python 3 和 PATH 中的 Playwright CLI 0.1.27。

在含本记录的仓库根目录执行。确保验收网段 `172.30.245.0/24` 空闲，避免与小群和升级脚本并行。

```sh
set -eu
work=$(mktemp -d)
git archive -o "$work/source.tar" 192e4f6
mkdir "$work/source"
tar -xf "$work/source.tar" -C "$work/source"
(cd "$work/source" && go build -mod=readonly -trimpath -o "$work/pingbot" ./examples/pingbot)
docker build --iidfile "$work/candidate.id" "$work/source"
python3 -B testdata/bot-acceptance/run-joint.py "$(cat "$work/candidate.id")" "$work/pingbot"
```

[运行入口](../../testdata/bot-acceptance/run-joint.py)在临时目录内复用[验收配置](../../deploy/compose.acceptance.yaml)。代理与服务的公开地址改为同一回环 HTTPS 来源，临时 CA 验证主机名后，浏览器仅信任本轮叶证书公钥，Bot 使用 `-ca-file`。正向业务流程从界面发起，脚本另用授权接口核对记录及拒绝路径。运行时仅在私有临时目录和进程间传递合成凭据，抽查应用、代理和示例进程日志中的指定标记。脚本退出时关闭浏览器和进程，清理临时实例、卷及数据。外层构建目录和新增镜像由调用方核实归属后清理。通过标记为 `P2_BOT_JOINT_PASSED`。
