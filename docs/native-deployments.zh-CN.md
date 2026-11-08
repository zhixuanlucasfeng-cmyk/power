# Power 原生项目部署

入口：打开 Power →「工作台」→「项目部署」。需要本机 Git 和已启动的 Docker Desktop。沿用现有 Power Agent，无新增模型服务或依赖，也不连接 Coolify、Dokploy 或 OpenHands。

## 导入与发布

1. 导入 `owner/repo`、GitHub HTTPS 仓库地址，或本地 Git 项目的绝对路径。私有 GitHub 仓库先在本机执行 `gh auth login`。授权由 GitHub CLI 管理，不在 Power 表单粘贴令牌。导入副本位于 `~/.power/deployments/repos/`；原项目保留。
2. 在「部署配置与环境变量」选择构建方式、构建目录、容器端口和健康检查路径，保存配置。
   - Dockerfile：使用项目已有文件，路径相对构建目录。
   - Node：需要 `package-lock.json` 和 `npm start`，执行 `npm ci`、可选 `npm run build`，然后启动。
   - 静态网站：构建目录中必须已有 `index.html`，使用 8080 端口；前端源码应先构建或提供 Dockerfile。
3. 提交代码，然后点「一键部署已提交版本」。部署读取固定 Git 提交，不包含未提交文件；包含子模块的项目暂不支持。GitHub 项目可点击「更新 GitHub 源码」，仅允许干净目录的快进更新。
4. 查看发布阶段与构建日志。容器运行且健康路径返回 HTTP 200–399 后，切换稳定预览链接；失败时原版本继续提供服务。
5. 打开「运行日志」查看最近 200 行，页面约每 3 秒更新。

应用需监听 `0.0.0.0` 和配置的端口。运行环境使用只读根文件系统、可写 `/tmp`、2 CPU / 2 GB / 256 进程限制，不挂载宿主主目录或 Docker socket。需要其他写入位置的应用应先调整；本阶段不管理数据卷或 Compose。

## 回滚与恢复

在发布历史中选择曾成功运行的版本，点击回滚。Power 复用该版本保留的镜像 ID、运行时变量和端口/健康检查配置，健康通过后再切换。不会重新构建历史源码。镜像已被外部清理时，回滚失败，当前应用保持原状。

Power 重启后核对自己的容器并恢复已记录的当前版本。中断的构建标记为已中断，不自动重放；若 Docker 当时未启动，启动 Docker 后点击「重新核对 Docker 状态」。停止意图会保存，重启会补完未完成的停止。

应用回滚**不会恢复数据库、外部服务、迁移或容器可写数据**。正在进行的长连接可能在版本切换时断开，客户端应重连。Power 退出后容器可能仍运行，但稳定预览代理需要 Power 保持运行；要停止应用请使用「停止应用」。

移除项目会删除该项目的受管容器、镜像标签和部署列表记录。源码、日志和环境变量快照仍保留在本机部署目录；没有自动清理保留期限，请按需管理磁盘。

## Agent 使用

Agent 可调用 `deployments` 工具导入、列出项目、检查状态和日志。部署、回滚和停止会显示包含项目、提交及本机目标的确认卡；确认期间配置变化会拒绝旧部署请求，要求重新确认。重复请求携带相同 `requestId` 时返回已有发布记录。

## 本阶段边界

当前只支持**本机 Docker 上的无状态 HTTP 应用**。链接是 `127.0.0.1`，不能发给朋友作为公网网站。远程 Linux、域名/TLS、自动 GitHub webhook、Compose 数据库及数据库备份恢复仍需下一阶段实现。Docker 连接限定本机 socket；不会跟随远程 Docker context 意外部署到服务器。

环境变量仅在运行时注入，不传给构建步骤。元数据 API 不返回变量值；本地文件权限为 0600，未加密。构建日志和运行日志遮盖已保存变量的完整原值，但无法识别应用自行编码/变形后的秘密；仍应避免应用主动打印秘密。

## 切回修改前版本

本阶段开始前备份：`/Users/lucasfeng/.power/backups/deployments-20261014-190011/`，包含原始源码、当时未提交修改和恢复脚本。

先在项目部署中停止应用，等待任务完成，再执行：

```sh
node /Users/lucasfeng/.power/backups/deployments-20261014-190011/restore.mjs --check
node /Users/lucasfeng/.power/backups/deployments-20261014-190011/restore.mjs
```

恢复脚本检查部署状态，另存恢复前代码，再恢复旧源码并重启服务。不回滚聊天数据。上一阶段的任务恢复和隔离环境仍包含在本次旧版备份中。

实现依据：[Docker run](https://docs.docker.com/reference/cli/docker/container/run/)、[Docker build](https://docs.docker.com/reference/cli/docker/image/build/)、[GitHub CLI clone](https://cli.github.com/manual/gh_repo_clone)。
