# 候选镜像和 HTTPS 验收

在仓库根目录用 Docker 构建候选镜像，再用 Docker Compose V2 验收。为本次候选选择一个本机镜像标签，记录源码提交、工作区差异、镜像 ID 和平台。发布与跨机器验收时应记录分发镜像的摘要。`fd6232d` 的双实例联合验收和 `6fc2d1e` 的本机小群、维护与 Bot 演练分别保留各自的镜像身份和结果。[P2 候选联合验收](../docs/records/2026-11-17-p2-local-joint-acceptance.md) · [稳定主线本机演练](../docs/records/2026-12-01-p2-small-group-rehearsal.md)

```sh
candidate_image=radishchat:candidate
docker build --tag "$candidate_image" .
docker image inspect --format '{{.Id}} {{.Os}}/{{.Architecture}}' "$candidate_image"
```

## 单实例

将 `compose.yaml` 和 `Caddyfile.example` 复制到安装目录。按实际域名修改 Caddy 配置，在安装目录创建权限为 `0600` 的环境文件，并设置 `RADISHCHAT_IMAGE` 为本机已有的候选标签，`RADISHCHAT_PUBLIC_URL` 为浏览器访问的完整 HTTPS 来源（含非默认端口时也要填端口）。从该目录运行 `docker compose --env-file instance.env up -d --no-build --wait`。

- 应用默认只在宿主机回环地址发布端口。Caddy 示例在同一宿主机接收 HTTPS，再反代到 `127.0.0.1:8080`。如果设置 `RADISHCHAT_PORT`，同步修改 Caddy 的上游端口。公有证书的申请和续期要求部署者配置域名及 Caddy 所需的入站访问。
- 默认关闭本地注册。内测启用 `RADISHCHAT_REGISTRATION=invite`，在环境文件中设置由 `openssl rand -hex 24` 生成的 `RADISHCHAT_INVITE_CODE`。内测结束或停止新增账号时将准入设回 `off` 并重建应用容器，已有账号仍可登录。[准入配置](../docs/topics/identity.md#local-admission-config)
- 只在确认应用实际收到的 TCP 对端 IP 是直接反向代理、且代理只传递一个可信客户端地址时，设置 `RADISHCHAT_TRUSTED_PROXY_IP`。宿主机反代经过 Docker 端口转发时，对端可能是 Docker 网关。未设置时，速率限制按应用看到的对端 IP 计数，该代理后的客户端可能共享限额。
- 镜像以 UID `10001` 运行，健康检查访问容器内 `/healthz`。新命名卷的 `/data` 为 `0700`，SQLite 文件为 `0600`。已有卷升级时保留原权限，部署者应检查卷的属主和模式。Docker 管理员可访问命名卷和容器环境变量，应限制 Docker 管理权限。收集诊断资料时保护环境文件、Cookie、邀请码和 SQLite 数据。

<a id="lock-01-web-preview"></a>

## 加密私聊 Web 候选

在独立 HTTPS 验收实例的环境文件中同时设置 `RADISHCHAT_LOCK01_DEVICE_KEYS=on` 和 `RADISHCHAT_LOCK01_WEB=on`，再重建应用容器。当前候选面向本地账号。已登录用户从会话页进入「加密私聊 · 候选」。`/encrypted` 单独下发允许 WebAssembly 编译的 CSP。脚本、WASM 与许可文件由同源 Go 服务提供，带内容哈希的资源可长期缓存，入口 HTML 每次重验。

设备开关负责加密 API，Web 开关额外启用 `/encrypted` 并设置 `encryptedChatPreview`。Web 开关要求同时启用设备接口，并提供生产 Web 目录。正式能力位 `endToEndEncryption` 当前为 `false`。[候选 API](../docs/api/v1.md#encryption-device-keys)

`RADISHCHAT_LOCK02_TIMED_MESSAGES` 默认关闭。启用限时发送 API 时须同时开启 `RADISHCHAT_LOCK01_DEVICE_KEYS`。在独立 HTTPS 验收实例通过浏览器复跑时，再开启 `RADISHCHAT_LOCK01_WEB`。加密私聊中的「24 小时后到期」为单条消息选项。关闭限时开关后，选项在重新进入页面时隐藏，已提交的限时消息仍按原期限失效。[限时消息首片合同](../docs/planning/lock-02-first-slice.md)

用受控成员实际使用的浏览器验证两台设备登记、独立渠道核对三组数字、加密收发和断线重试。记录同一版本的冷加载与再次加载结果。通过反代验证 `application/wasm`、压缩、缓存和 CSP。用合成消息核对普通历史、通知、日志、Bot 和维护入口的可见范围。验收通过前，`/api/v1/info` 的正式能力通告保持关闭。[Web 放行合同](../docs/planning/lock-01-implementation-contract.md#web-delivery)

撤回时按下表改动环境文件，用同一镜像和活动卷重建应用容器。设备接口关闭时，若 Web 或限时开关仍为 `on`，服务会拒绝启动。[启动校验](../internal/chat/server.go) · [P3 稳定化与适用版本](../docs/records/2026-12-15-p3-stabilization.md)

| 目标 | 开关设置 | 重建后核对 |
| --- | --- | --- |
| 只停新建限时消息 | 仅将 `RADISHCHAT_LOCK02_TIMED_MESSAGES` 设为 `off`，设备与 Web 保持 `on` | `encryptedChatPreview=true`、`timedEncryptedChatPreview=false`。重新进入页面后限时选项隐藏，新限时发送被拒绝，已提交消息的期限不变。 |
| 只关闭 Web 入口 | 仅将 `RADISHCHAT_LOCK01_WEB` 设为 `off`，设备接口继续开启 | 两个 Web 候选能力位均为 `false`，`/encrypted` 返回 `404`。授权的加密 API 仍可用，是否允许新建限时消息由限时开关决定。 |
| 整体撤回候选 | 将 `RADISHCHAT_LOCK02_TIMED_MESSAGES`、`RADISHCHAT_LOCK01_WEB` 和 `RADISHCHAT_LOCK01_DEVICE_KEYS` 全部设为 `off` | 两个候选能力位均为 `false`。`/encrypted` 和 `/api/v1/encryption/device` 均返回 `404`。普通账号仍可登录并读到原有获准历史。 |

三种情况下 `endToEndEncryption` 都保持 `false`。关闭开关不会降级数据库。当前版本启动时即使三个开关全关也会将 v11 活动库迁移至 v15。需要退回旧版时，按[升级前备份流程](#sqlite-backup-restore)在新卷恢复。

<a id="lock-01-local-acceptance"></a>

### 单台 Mac 的 HTTPS 验收

从仓库根目录运行 `bash testdata/lock-01-delivery/run-candidate-acceptance.sh "$candidate_image"`。先确认当前 Docker 上下文使用本机 Unix 套接字，已具备 Compose V2、本地候选镜像和 `caddy:2.11.4-alpine` 镜像。还需 Chrome、Node.js、npm、npx、Python 3、curl 和 OpenSSL。脚本通过 npm 在临时目录安装 `@playwright/cli@0.1.25`，需能访问配置的 npm 软件源。

脚本在回环端口创建临时 Caddy 和合成账号，验证 LOCK-01 证书信任、主机名、生产页面和配置回滚。隔离 Chrome 仅使用该次验证通过的证书公钥，Mac 系统信任设置保持原样。退出后清理本次资源。[验收脚本](../testdata/lock-01-delivery/run-candidate-acceptance.sh)仅启用设备与 Web 开关。LOCK-02 使用[独立的本机复跑步骤](../docs/records/2026-12-11-lock-02-web.md)及[可控测试时钟](../internal/chat/lock02_browser_product_test.go)，目标环境仍须单独复验。

<a id="lock-01-target-acceptance"></a>

### 对外部署时的复核

实际对外部署或邀请成员时，使用受控准入，在已授权的环境复核交付。将 `authorized_origin` 设为届时准许验证的 HTTPS 来源。预检逐个比对候选镜像内页面、脚本、样式和 WASM 的 SHA-256，并检查 CSP、类型、缓存和能力通告。脚本只发起无凭据的 HTTPS GET 请求，验证 TLS 并拒绝重定向。

```sh
candidate_id=$(docker image inspect --format '{{.Id}}' "$candidate_image")
docker run --rm --network none --entrypoint sh "$candidate_id" \
  -ec 'cd /app/web && sha256sum index.html assets/*' > candidate-assets.sha256
python3 testdata/lock-01-delivery/check-web-delivery.py "$authorized_origin" candidate-assets.sha256
```

反代提供 gzip 时可加 `--require-gzip` 校验压缩后的 WASM 仍与镜像一致。使用其他编码时记录真实浏览器取得的编码和缓存情况。内部证书可用 `--ca-file` 提供信任根。预检报告 CSP 差异时，核对反代是否改写了候选策略后再签收。[预检实现](../testdata/lock-01-delivery/check-web-delivery.py)

| 验收项 | 记录与判据 |
| --- | --- |
| 交付身份和资源 | 记录源码提交、镜像摘要、反代版本及预检结果。记录每种实际浏览器的版本、冷加载和再次加载结果，核对普通入口不加载 WASM，加密入口失败后仍可返回普通会话。 |
| 设备、收发和恢复 | 用隔离的合成账号，在受控成员实际使用的浏览器上完成登记和 SAS 独立核对，复验重试、离线补拉、旧设备撤销、换机和显式历史恢复。使用辅助技术时复核焦点、对话标题、核对数字与失败提示。 |
| 正文与回滚 | 以合成标记检查日志、SSE、Bot 和运维读取路径。获准演练整体撤回时按[开关设置](#lock-01-web-preview)关闭三项，用同一清单运行 `--disabled`，再核对普通登录和历史。 |

<a id="lock-02-target-acceptance"></a>

#### LOCK-02 目标复验

交付预检只核对 `endToEndEncryption` 和 `encryptedChatPreview` 两个能力位。拟放行限时消息时，用同一待放行镜像、隔离合成账号和目标 HTTPS 入口补做下表。按实际 24 小时计时，保留脱敏结果。涉及到期的场景若尚未跨过到期点，记为未覆盖。[限时消息合同](../docs/planning/lock-02-first-slice.md) · [候选 API](../docs/api/v1.md#encrypted-direct-chat)

| 场景 | 通过条件 |
| --- | --- |
| 能力与提示 | 三项开关全开时 `/api/v1/info` 的 `timedEncryptedChatPreview=true`。独立加密私聊逐条选择限时发送，发送后恢复默认。核对离线仍计时、既有副本可能保留的提示及辅助技术播报。 |
| 回执与重试 | 首次回执的 `expiresAt - sentAt` 为 86,400,000 毫秒。模拟回执丢失，在原设备和授权仍有效时原样重试，消息 ID、发送时间和期限不变，历史无重复。 |
| 到期与离线补拉 | 核对前台到期移除、真实后台挂起后恢复、离线重连及到期前发出的迟到响应均不再显示过期正文。历史和信封跳过过期项，当前配对和代次获准的单条读取返回 `410`，后续有效消息可继续收取。 |
| 备份与恢复 | 获准后在隔离副本复验混合备份，按[恢复步骤](#sqlite-backup-restore)分别放行账号及指定版本。显式历史恢复只提供获准的非限时消息，即使尚未到期的限时消息也不返回。 |
| 单独停用与整体撤回 | 分别核对上方[三种配置](#lock-01-web-preview)和限时能力位。仅停止新建时，有效的新限时发送请求返回 `403 timed-messages-disabled`，既有消息仍按原时间到期。 |

将通过、失败和未覆盖项分别写入验收记录。真实签收后再决定候选放行范围及能力通告。[LOCK-01 放行合同](../docs/planning/lock-01-implementation-contract.md#web-delivery)

<a id="local-account-disable"></a>

## 本地账号停用与恢复

在受控实例的维护环境，核对目标实例和本地账号的数字 `id`。账号本人可从 `/api/v1/me` 核对 ID，群内可用获授权的成员接口核对。使用与运行实例版本一致并拥有数据卷权限的账号执行。Compose 方式从该实例的安装目录运行，按实际操作替换子命令，并把示例中的 `42` 换成目标 ID。

```sh
docker compose --env-file instance.env exec -T chat radishchat account issue-recovery 42
```

直接运行二进制时，使 `RADISHCHAT_DATABASE` 指向目标实例由同版本服务初始化或升级的数据库，再执行相应的 `radishchat account` 命令。服务可以继续运行。版本、账号类型或状态不匹配时命令报错，数据库繁忙时可重试。

- `disable` 撤销账号的旧会话、恢复码及其 Bot 的凭据和安装，保留已有消息和成员关系。重复停用同一账号可安全执行。
- `issue-recovery` 用于可用或待恢复账号。维护者通过已有受控渠道核实本人身份后执行，目标进入待恢复状态且旧会话失效。重签覆盖旧码。到期、遗失或错过输出时可重签。
- `reopen` 用于已经停用的账号。维护者确认解除停用并核实本人后执行，账号进入待恢复状态。本人成功重置密码后才可登录。恢复后的 Bot 需要重新签发凭据和安装。

**涉及加密私聊时，请在签发恢复码前说明设备影响。** 当前版本在停用、签发或重签恢复码、解除停用时就撤销该账号的加密设备，并暂停原活动密钥备份的写入。重置密码成功后需重新登记设备并核对。读取已备份的历史仍需要对应恢复材料。[设备与会话](../docs/topics/identity.md#auth-04) · [密钥备份与恢复](../docs/api/v1.md#encrypted-recovery)

签发或解除停用后的输出是一枚 15 分钟有效的一次性恢复码。在受保护终端读取，通过已核实的渠道交给账号本人，运维记录排除恢复码。本人在目标实例登录页选择「忘记密码？」，填写用户名、恢复码和新密码，再用新密码登录。若提交后连接中断，先尝试用新密码登录，再按需联系维护者重签。[账号恢复与停用合同](../docs/topics/identity.md#auth-03-local-design)

<a id="maintenance-audit"></a>

## 本机维护审计

SQLite v9 起，停用、签发或重签恢复码、解除停用与维护审计同一事务提交。写入审计失败时可按命令错误处理并重试，已有状态、会话和 Bot 授权保留。成功重复停用记录为 `already_disabled`，便于区分首次停用。

使用具备实例数据卷访问权限的维护身份，从该实例安装目录读取最近 90 天的审计。

```sh
docker compose --env-file instance.env exec -T chat radishchat ops audit --limit 50
```

直接运行时使用指向该实例数据库的 `RADISHCHAT_DATABASE` 及 `radishchat ops audit`。命令以只读方式打开现有数据库，按记录编号降序返回 JSON 数组。默认 50 条，`--limit` 可设为 1 至 200。用上一页最后一项的 `id` 指定 `--before` 继续向前查看。字段为 `id`、Unix 毫秒 `occurredAt`、`source`、`action`、`result`，以及适用的 `targetUserId` 和 `reportId`。v11 起，`data.prune` 的 `cleanup` 记录两类删除数量。`source` 表示维护入口，个人归因依赖部署环境的身份记录。[审计范围](../docs/topics/deployment.md#ops-02-first-batch) · [到期清理](#governance-data)

<a id="message-reports"></a>

## 普通群举报审阅与结案

成员在普通群的单条消息下选择「举报」，确认本实例的维护者可以查阅该消息后提交原因，并获得举报编号。部署维护者使用实例的现有维护身份操作。直接运行时使 `RADISHCHAT_DATABASE` 指向目标实例由同版本服务初始化或升级的数据库。Compose 安装可在同一实例安装目录为以下命令加上 `docker compose --env-file instance.env exec -T chat`。

查看待处理举报。列表按编号降序，仅输出元数据。`--status` 接受 `open` 或 `closed`，省略时查询两类。举报结案满 30 天后从常规列表和审阅窗口排除。`--limit` 默认为 50，范围 1–200。向前翻页使用 `--before` 和上一页最后的编号。

```sh
radishchat ops reports list --status open
```

核对编号后在受保护终端审阅，将 `42` 替换为待查举报。审阅先提交 `report.review` 审计，再输出该举报与所指消息原文。证据已不可用时输出 `evidence: null`。举报原文属于维护输出，交接和诊断材料须保护这部分数据。

```sh
radishchat ops reports review 42
```

完成核实后选择一种结案结果。以下示例用于确认需要停用该条消息的本地账号作者时。维护者以被举报消息的作者为准，命令在同一事务内提交结案、撤权及关联审计。

```sh
radishchat ops reports close 42 account_disabled
```

`dismissed` 用于结束处理且保留当前授权。Bot 举报经维护者和群主沟通后，使用 `referred_to_group_owner` 记录转交，群主按群权限处理安装。未到期时，以原结果重跑结案可取回原记录，改用不同结果时命令返回错误。需支持旧快照恢复时，将举报编号、原消息引用、处理结果及输出中的 `closedAt` 记入受保护的维护记录。[授权与处置设计](../docs/topics/deployment.md#ops-02-first-batch) · [到期清理](#governance-data)

<a id="governance-data"></a>

## 本人资料导出与到期清理

SQLite v11 起，部署维护者可在本机导出及清理当前实例的治理数据。直接运行时使 `RADISHCHAT_DATABASE` 指向目标库。Compose 安装可在该实例目录使用 `docker compose --env-file instance.env exec -T chat` 运行以下命令，导出路径按容器内文件系统解析。

通过可信渠道核实请求人身份并确认目标实例，再用已核实的用户名和目标账号 ID 申请导出。命令校验两者指向同一账号。示例中的 `42` 和 `alice` 应替换为核实后的值，输出路径应位于维护身份可写、支持硬链接的受保护本地目录中，文件名须尚未使用。

```sh
radishchat ops data export 42 --verified-username alice --output /path/to/private/account-42.json
```

JSON 仅含账号 ID、用户名、显示名、账号状态，以及本人提交的待处理和未到期结案举报的编号、原因、创建时间、状态和结案时间。时间使用 Unix 毫秒。文件以 `0600` 权限生成，提交 `data.export` 生成审计后才发布到指定路径。收到文件发布错误时核对路径和命令结果，按需要重跑。维护者通过核实过的渠道交付，交付结果由维护者另行记录。

```sh
radishchat ops data prune
```

将清理纳入实例的日常维护。到期记录先从常规查询与导出窗口排除，由维护者运行命令后才从活动库删除。命令以运行时间为基准，删除已结案满 30 天的举报和满 90 天的维护审计，保留待处理举报及聊天记录。输出的 `reportsDeleted` 和 `auditDeleted` 与同一事务写入的 `data.prune` 审计一致。命令失败后查明原因再重试，重复清理已处理的记录会返回零条删除。旧快照和已交付文件各自按受保护的留存流程处理。[快照恢复](#sqlite-backup-restore)

<a id="sqlite-backup-restore"></a>

## SQLite 备份、恢复与升级回退

`radishchat backup <备份文件>` 从 `RADISHCHAT_DATABASE` 生成保留原库版本的备份文件。`radishchat restore <备份文件>` 向该变量指定的新路径恢复。当前开发版本支持 v1 至 v15，检查 SQLite 完整性和外键，拒绝覆盖数据库及其辅助文件。副本使用 `0600`，清除登录会话、未完成的 OIDC 流程、恢复码、Bot 凭据及授权。账号状态、普通聊天、Bot 作者、举报和维护审计按快照保留。[本机维护审计](#maintenance-audit) · [账号恢复设计](../docs/topics/identity.md#auth-03-local-design)

**始终用 `restore` 恢复到新路径，保留原备份。** 当前版本的 `backup` 写入 SQLite 应用标记 `RCBK`，服务拒绝直接从带此标记的文件启动。P2 版本 `6fc2d1e` 生成的备份没有该标记，不能依赖启动检查识别旧备份。记录备份时所用的镜像和时间，回退前核对备份后的写入及账号处置。旧库可能再次分配升级后用过的消息 ID。[P2 至 P3 普通群回退实测](../docs/records/2026-12-15-group-upgrade-rollback.md#rollback)

备份含 v12 起的加密结构时，`restore` 将恢复库升级至 v15，生成新加密代次，清除旧设备凭据、配对、一次性公钥、SAS 事件、待投递信封和游标。已提交密文保留原代次和到期标记，快照中的账号及密钥备份版本进入隔离。限时消息处于显式历史恢复范围之外。v1 至 v11 的恢复副本保留原版本。正常重启沿用活动库的有效账号、设备和 Bot 授权、加密代次、待投递信封、游标和原到期时间。[加密实例恢复合同](../docs/planning/lock-01-implementation-contract.md#snapshot-and-key-backup) · [限时消息首片合同](../docs/planning/lock-02-first-slice.md)

到期时加密读取接口即过滤密文和待投递信封。服务运行期间，后台任务每分钟检查活动库，分批清空到期密文并删除相应信封，保留定位游标和重试所需的元数据。复制时尚未清理的密文可能留在备份文件中，备份副本按独立的留存规则管理。[到期清理验证](../docs/records/2026-12-11-lock-02-backend.md)

在源实例的安装目录停止应用，将数据卷以只读方式交给带维护命令的候选镜像。备份仍含账号、密码散列、成员和消息正文。单独保存备份记录和原版本镜像标识，限制备份目录和副本的访问权限。将示例中的镜像标签替换为当前使用的候选产物。

```sh
maintenance_image=radishchat:local
backup_chat() {
  backup_file=
  docker compose --env-file instance.env stop chat || return 1
  source_container=$(docker compose --env-file instance.env ps -aq chat) || return 1
  [ -n "$source_container" ] || return 1
  umask 077
  backup_dir=$(mktemp -d) || return 1
  docker run --rm --network none --volumes-from "${source_container}:ro" \
    --entrypoint sh "$maintenance_image" \
    -c 'radishchat backup /tmp/chat.sqlite && cat /tmp/chat.sqlite' > "$backup_dir/chat.sqlite.part" || return 1
  [ -s "$backup_dir/chat.sqlite.part" ] || return 1
  mv "$backup_dir/chat.sqlite.part" "$backup_dir/chat.sqlite" || return 1
  backup_file="$backup_dir/chat.sqlite"
  printf '备份文件 %s\n' "$backup_file"
}

backup_chat
```

若备份失败，停止升级，保护临时目录并排查错误。`.part` 文件不能用作恢复输入。`backup_dir` 只是临时目录。将完成的备份转存到按实例留存要求管理的受保护存储，核对副本与源文件一致，记录镜像与版本，将 `backup_file` 指向该副本。普通备份完成后可启动原实例。升级时保持停服，先用该副本完成下方隔离演练，再用新镜像打开原卷。只在隔离环境演练故障；迁移失败时保留故障卷供诊断，使用升级前备份恢复到新卷，并使用能读取该数据库版本的原镜像恢复服务。

**恢复失败立即停止，禁止启动或接回反代。** 应用启动时可能在空卷初始化新库。将 `compose.yaml` 和该实例的部署配置复制到新目录，用独立的回环端口 `RADISHCHAT_PORT` 与受控的临时入口。将 `RADISHCHAT_PUBLIC_URL` 设为浏览器实际访问的源地址，协议、主机名和端口必须匹配。保留示例的项目独立命名卷，勿绑定源卷或共享外部卷。核对 `RADISHCHAT_IMAGE` 为目标版本，`maintenance_image` 为对应版本的维护镜像，`backup_file` 为原备份的绝对路径。

```sh
# 在新安装目录运行。记录本次项目名，后续操作沿用同一项目。
recovery_compose() {
  docker compose -p "$recovery_project" -f compose.yaml --env-file instance.env "$@"
}

restore_chat_backup() {
  if [ -z "${maintenance_image:-}" ] || [ ! -f "${backup_file:-}" ] || [ ! -s "$backup_file" ]; then
    printf '%s\n' '请检查维护镜像及备份文件。' >&2
    return 1
  fi
  recovery_project="radishchat-recovery-$(openssl rand -hex 8)" || return 1
  printf '恢复项目 %s\n' "$recovery_project" || return 1
  recovery_compose create --no-build chat || return 1
  target_container=$(recovery_compose ps -aq chat) || return 1
  [ -n "$target_container" ] || return 1
  docker run --rm -i --network none --volumes-from "$target_container" \
    --entrypoint sh "$maintenance_image" \
    -c 'umask 077 && cat > /tmp/restore.sqlite && exec radishchat restore /tmp/restore.sqlite' \
    < "$backup_file" || return 1
  recovery_compose up -d --no-build --wait chat
}

restore_chat_backup
```

任一步失败时保留原备份和本次项目供排查，查明原因后另用新卷恢复。成功后保持对外反代入口关闭，后续 Compose 维护命令使用 `recovery_compose` 或显式指定已记录的 `-p` 项目名。确认临时入口的 `/healthz` 成功，再用独立的合成测试账号核对重新登录、群成员和获准历史。若尚无可用测试账号，记录缺口并保持对外关闭，勿为验证绕过账号隔离。

验证旧会话失效时，在隔离环境使用备份前已验证有效的合成会话，确认客户端实际随 `/api/v1/me` 请求发送了对应的旧 Cookie，再核对返回 `401`。只记录发送与响应结果，勿输出凭据。切换主机名或新开浏览器可能没有发送旧 Cookie，此时只验证了匿名拒绝，旧会话失效须另验。

**升级前演练到此停止。** 核验完成后用 `recovery_compose stop chat` 停止隔离副本。演练失败时停止升级。演练通过后回到源项目，在原卷执行正常升级，勿将演练副本接回服务。以下处置仅用于正式恢复。

**接回原 HTTPS 地址前，提醒成员先核对未确认消息，再关闭所有旧标签页。** 用全新的浏览器会话登录。核对历史后，确需重发时重新输入。维护者另用干净环境核对目标脚本。旧版恢复命令可能保留原资格，旧页面可能混读、保留重试按钮或错标当前账号。旧服务普通刷新还可能沿用升级版脚本。本版普通入口和已启用的 `/encrypted` 均以 `no-cache` 交付 HTML，不用文件修改时间判断版本。核对反代后的条件请求应返回 `200` 和目标入口，不能只看页面能否打开。[同地址回退实测](../docs/records/2026-12-15-same-origin-rollback.md)

本版 `restore` 仅在新副本逐行更换普通私聊和群聊的资格标识，保留成员、加入下界、原消息与去重记录。v3 起恢复时更换，v1、v2 首次迁移至 v3 时生成。正常备份和原卷升级保留已有资格。为恢复事务预留临时日志空间，失败时不要启用目标。新 Web 会清除失效资格的本页草稿和待确认请求。未带资格头的旧请求无法获得此保护。仍按上述步骤关闭旧页面，隔离演练中跨版本搭配的结果不能替代实际镜像复核。[版本与开销](../docs/records/2026-12-21-ops-01-05.md#implementation)

使用合成账号复验时，分别核对授权历史、页面内容和入口脚本，只记录比对结果。即使旧页面显示「已连接」、最新 ID 已追平或超过回退前的值，较早的正文仍可能来自原库。[三种重连时机](../docs/records/2026-12-15-same-origin-rollback.md#tabs)

对照快照之后单独保管的维护记录，补做仍然有效的停用，为需要废止快照密码的账号发起恢复。对恢复为待处理的已结案件，核对举报编号、原消息和处理结果后，从维护记录取出原结案时间，并用 `radishchat ops reports close "$report_id" "$decision" --replay-closed-at "$original_closed_at"` 补做。原结案时间使用 Unix 毫秒，决定举报的到期时间。补做操作的审计记录实际执行时间。原案件已不在快照中时，仍须核对并补做有效的账号停用。完成后在恢复库执行 `radishchat ops data prune` 并核对清理结果，已存在的审计和结案记录沿用快照中的时间。

待恢复账号由维护者核实后签发新码。使用 Bot 的实例还应核对历史回复仍显示原作者，确认旧凭据访问 `/api/v1/bot/me` 返回 401。重新签发并安装后，Bot 使用新安装的游标读取后续命令。[本地账号停用与恢复](#local-account-disable) · [Bot Web 操作](../docs/topics/bots.md#bot-01-web)

启用了 LOCK-01 试验入口的实例，在恢复库用下列命令分别放行本地账号与指定备份版本。先依据快照之外的受保护记录核对账号的撤权、密码轮换及恢复状态，按需完成账号恢复。账号恢复正常后，填写独立记录编号执行第一条命令。只有独立记录确认指定版本仍可用且所有者明确选择该版本时，才执行第二条命令。保留无法核对的版本的隔离状态。记录编号使用字母、数字、点、下划线、冒号和连字符，避免在命令或维护记录中保存恢复密钥。

```sh
radishchat ops encryption allow-account "$user_id" "$account_evidence_id"
radishchat ops encryption allow-backup "$user_id" "$backup_version" "$backup_evidence_id"
```

放行的旧版本只提供读取。客户端仍需持有对应的恢复材料，实时收发仍需新设备完成双端确认。获得放行的账号可在新代次创建新的备份。设备全部遗失时，可先用 AUTH-03 撤销旧设备并恢复站点登录，再登记新设备。[历史恢复试验接口](../docs/api/v1.md#encrypted-recovery)

**正式切回原入口。** 确认源实例仍停服。在已核验的恢复项目内沿用恢复项目名、独立卷及回环端口，将 `RADISHCHAT_PUBLIC_URL` 改回原 HTTPS 源地址，核对生效配置并用 `recovery_compose up -d --no-build --wait chat` 重新创建服务。不要再次执行恢复命令。限制入口仅供维护核验，将代理上游指向恢复端口。用隔离的测试账号在原地址重新登录，核对脚本、授权历史、发送与读回。若仍配置临时源地址，写请求可能因 `Origin` 不匹配返回 `403`。任一步失败均保持对外关闭，全部通过再开放。[来源检查](../internal/chat/server.go)

## 双实例验收

从仓库根目录创建一个干净安装目录，仅复制 Compose 验收配置和 Caddy 配置。将 `candidate_image` 设为本次要复验的本机镜像标签。该配置使用 Caddy 内部 CA、合成邀请码和两个独立命名卷。Caddy 只映射到本机回环地址，两个应用不发布端口。该环境供本机内测复跑，使用公开域名和公认 CA 的部署需在目标主机另行验收。

```sh
candidate_image=radishchat:candidate
acceptance_dir=$(mktemp -d)
cp deploy/compose.acceptance.yaml deploy/Caddyfile.acceptance "$acceptance_dir/"
cd "$acceptance_dir"
(
  umask 077
  printf 'RADISHCHAT_IMAGE=%s\nRADISHCHAT_ACCEPTANCE_INVITE=%s\n' \
    "$candidate_image" "$(openssl rand -hex 24)" > acceptance.env
)

acceptance_compose() {
  docker compose -p "radishchat-$(basename "$acceptance_dir" | tr '[:upper:].' '[:lower:]-')" \
    --env-file acceptance.env -f compose.acceptance.yaml "$@"
}

acceptance_compose up -d --wait
acceptance_compose cp caddy:/data/caddy/pki/authorities/local/root.crt ./acceptance-ca.crt
for host in chat-a.radishchat.test chat-b.radishchat.test; do
  curl --noproxy "$host" --fail --show-error --silent --cacert ./acceptance-ca.crt \
    --resolve "$host:8443:127.0.0.1" "https://$host:8443/healthz"
done
```

用隔离浏览器环境将两个主机名解析到 `127.0.0.1`，并为该环境信任导出的测试 CA。访问 `https://chat-a.radishchat.test:8443` 和 `https://chat-b.radishchat.test:8443`。端口冲突时通过 `RADISHCHAT_ACCEPTANCE_PORT` 调整端口，并同步修改访问地址和 `curl` 命令。网段冲突时同时设置 `RADISHCHAT_ACCEPTANCE_SUBNET` 和该网段内的 `RADISHCHAT_ACCEPTANCE_PROXY_IP`。

1. 检查两个入口均能加载 Web，使用合成邀请码创建普通账号。检查不带邀请码的注册被拒绝。
2. 在 A 用两个账号建立私聊，验证双方收发。断开其中一个浏览器的网络，让在线账号继续发消息，重连后确认历史补齐并继续接收实时消息。进入 B 时应能独立登录并使用聊天。
3. `acceptance_compose up -d --wait --force-recreate --no-deps chat-a chat-b` 后，在两个入口重新登录，确认各自账号和消息仍可读取。检查 `acceptance_compose ps` 和应用内 `id`、`stat -c '%a %u %n' /data /data/chat.sqlite`，并检查容器日志是否记录了合成密码、邀请码、会话值或消息正文。
4. 在验收目录内运行 `acceptance_compose down --volumes`，删除该次验收容器、网络和合成数据卷。删除临时目录并移除隔离浏览器环境对测试 CA 的信任。候选标签可供后续验收复用。
