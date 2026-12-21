---
maintenance: living
---

# 从当前源码启动本地聊天

用一个临时实例和两个合成账号验证普通私聊、小群与 Markdown。Go 在本机回环地址同时提供 Web 和 API。普通消息正文会写入 SQLite，请使用独立的测试密码和合成消息。远程实例、HTTPS 和加密候选按[部署手册](../../deploy/README.md)另行配置。

## 1. 在临时目录构建

准备 Go 1.26、Node.js 24 和 npm。在仓库根目录用同一个 Bash 或 Zsh 终端完成下列步骤。首次构建可能需要联网下载锁定的依赖。[Go 模块](../../go.mod) · [Web 锁文件](../../web/package-lock.json) · [CI 基线](../governance/repository.md#ci-契约)

以下命令复制 [Web 构建输入](../../Dockerfile)，在副本中执行 `npm ci`，保留工作区已有的 `web/node_modules` 和 `web/dist`。请记下打印的临时目录。任一步失败都应立即停止，排查后再继续。

```sh
build_radishchat_demo() {
  demo_dir=$(mktemp -d "${TMPDIR:-/tmp}/radishchat-demo.XXXXXXXX") || return 1
  printf '本次临时目录 %s\n' "$demo_dir"
  mkdir "$demo_dir/web" || return 1
  cp web/package.json web/package-lock.json web/index.html web/tsconfig.json \
    web/vite.config.ts "$demo_dir/web/" || return 1
  cp -R web/src "$demo_dir/web/" || return 1
  npm --prefix "$demo_dir/web" ci --no-audit --no-fund || return 1
  npm --prefix "$demo_dir/web" run build || return 1
  go build -mod=readonly -o "$demo_dir/radishchat" ./cmd/radishchat
}
build_radishchat_demo
```

## 2. 仅为建号临时开启注册

确认只有受控的本机用户可以访问该端口，不做端口转发。默认注册关闭。下例用 `env -i` 让服务只接收列出的配置，避免继承其他实例的数据库、OIDC 凭据或候选开关。若端口占用，改用空闲的 `demo_port`，并同步调整浏览器地址。[启动配置](../../cmd/radishchat/main.go) · [准入规则](../topics/identity.md#local-admission-config)

```sh
demo_port=18080
run_radishchat_demo() {
  [ -n "$demo_dir" ] && [ -x "$demo_dir/radishchat" ] || return 1
  env -i \
    RADISHCHAT_LISTEN="127.0.0.1:$demo_port" \
    RADISHCHAT_PUBLIC_URL="http://127.0.0.1:$demo_port" \
    RADISHCHAT_WEB_DIR="$demo_dir/web/dist" \
    RADISHCHAT_DATABASE="$demo_dir/chat.sqlite" \
    RADISHCHAT_REGISTRATION="${1:-off}" \
    "$demo_dir/radishchat"
}
run_radishchat_demo on
```

1. 等终端显示启动成功。浏览器访问 `http://127.0.0.1:18080/healthz`，应返回 `{"status":"ok"}`。在同一地址的 `/api/v1/info` 核对 `registration=true`、`radishLogin=false`。
2. 用两个互相隔离的临时浏览器配置打开 `http://127.0.0.1:18080/`。各选「没有账号？在此服务器注册」，分别注册 `demo_alice`、`demo_bob`，各用独立的测试密码，至少 10 个字符且不超过 256 字节。同一配置下的普通标签页共享登录 Cookie。
3. 两个账号建好后立即在启动终端按 Ctrl+C，等进程退出。保留此终端和临时目录，继续下一步。

## 3. 关闭注册并验证收发

在原终端用同一数据库重新启动。若临时库已丢失，停止并核对路径。

```sh
if [ -s "$demo_dir/chat.sqlite" ]; then
  run_radishchat_demo off
else
  printf '%s\n' '未找到本次临时库，请检查目录。' >&2
fi
```

核对 `/api/v1/info` 的 `registration=false`。两个浏览器分别退出再登录，确认注册入口隐藏、已有账号仍可登录。

- 从 `demo_alice` 的「新私聊」输入完整用户名 `demo_bob`，互发一条包含 `**加粗**` 的合成消息，核对双方显示。
- 由 `demo_alice` 选择「建群组」，填写群名称，留空初始成员。建群后先发送一条合成消息，再打开「成员」添加 `demo_bob` 并发送第二条。检查新成员只看到加入后的消息。[群历史授权](../api/v1.md#group-history)

## 4. 停止、重启与清理

按 Ctrl+C 停止服务，数据库和构建产物仍在。需要继续使用同一实例时重复第 3 步。修改源码后重做第 1 步会生成新的临时目录，原目录需单独保管。

结束后关闭两套测试浏览器，确认服务已退出。对照第 1 步打印的完整路径，确认目录只含本次生成的内容后，再清理该目录及本次创建的临时浏览器配置。不要按通配符清理，也不要删除仓库的 `data/`、其他实例或共享缓存。

[当前状态](../status/current.md#next-actions) · [部署与备份恢复](../../deploy/README.md#sqlite-backup-restore) · [2026-11-14 探索预览操作记录](../records/2026-11-14-preview-quickstart.md)
