# Power 原生项目导入与部署

> 执行：superpowers:executing-plans；直接实现用户批准计划的下一个切片。

目标：Power 自己管理 GitHub 项目、部署版本、日志和回滚，不连接竞品平台。
架构：新增 deployments.mjs 管理项目/不可变 release/互斥及 Docker 生命周期；deployment-proxy.mjs 提供独立回环端口的稳定 HTTP/WebSocket 入口；workbench 的项目部署页与 Agent 共用 API。
技术：现有 Node 22、Git、GitHub CLI、Docker，新增依赖为零。
依据：docs/competitor-research-and-plan.zh-CN.md 第 7 节。

范围决策：本轮首先验证本机 Docker 无状态 HTTP 应用。未收到实际远程服务器信息，不发布到未知服务器；远程 Linux、Compose 数据库、多实例、域名 TLS 留后续，不能把本机 URL 称为公网部署。代价：分享给朋友仍需要后续公网服务器配置。

- [x] 备份现有源码和修改，保留上一阶段功能的回退脚本。
- [x] 项目导入：GitHub owner/repo 或严格 HTTPS URL；GitHub CLI 复用现有授权，Git 支持公开仓库；本地 Git 目录可导入。使用托管目录，不覆盖用户现有文件。保存导入失败状态，可查看错误。
- [x] 发布：配置 Dockerfile/Node npm/静态目录、容器端口、健康路径、运行时环境变量。git archive 固定 commit，不读取未提交文件或将宿主凭据注入镜像。阻止子模块/越界路径。
- [x] 部署生命周期：同项目互斥、requestId 持久化去重，按阶段写入状态；失败保留当前版本；镜像用实际 sha256 ID。先检查健康，再原子切换稳定代理；停止旧容器但保留镜像。
- [x] 回滚：用旧 release 的镜像、环境和配置生成新发布记录，健康通过后切换。镜像缺失拒绝。明确应用回滚不恢复数据库/容器可写层。
- [x] 日志与恢复：构建输出有界并保存，运行日志带时间戳、脱敏已知环境变量。重启检查受管容器，只恢复已提交 current 指针；中断发布不自动重复执行。Docker 暂时不可用允许重试核对。
- [x] UI/API/Agent：项目卡、配置、阶段、错误、构建与运行日志、版本选择、回滚、停止和原项目聊天入口；Agent 的部署/停止/回滚需要明确目标确认。
- [x] 行为测试 RED→GREEN、Docker 实测健康失败/回滚/重启、浏览器流程、完整测试、独立审查。

重点检查：重复请求/删除与部署竞态；崩溃切换窗口；健康失败仍旧版；秘密不返回 API 或日志；源路径和代理隔离。每项对应部署行为测试。

备份：~/.power/backups/deployments-20261014-190011/。本次仅本地修改和测试，不推送或发布安装包。

## 验证与审查记录（2026-10-14）

- 真实 Docker：`POWER_TEST_DOCKER=1 node --test deployments.test.mjs workspaces.test.mjs docker-agent.test.mjs`，10/10 通过。覆盖固定提交、未提交文件排除、同项目互斥、重复请求、环境变量脱敏、健康失败保留旧版、旧镜像回滚、重启代理、停止中断补偿、恢复锁、静态模板符号链接及原有隔离环境。
- 公开 GitHub 实测：`octocat/Hello-World` 导入成功，commit `7fd1a60b01f91b314f59955a4e4d4e80d8edf11d`；临时副本已清理。私有仓库复用 gh 授权的路径已实现，本轮未选用私人仓库进行实测。
- 浏览器：临时 POWER_HOME 中实际操作导入 → Dockerfile 部署 → 预览 → 运行日志，JavaScript 错误 0；截图 `/tmp/power-deployments-ui.png`。测试容器已通过管理接口停止并移除。
- Agent：拒绝确认不会生成部署；确认过程中配置变化会拒绝旧请求。
- 独立代码审查发现 5 项，全部修复：源码内生成文件跟随符号链接、恢复误用未定义变量、停止意图补偿遗漏、恢复与停止互斥、状态轮询旧结果覆盖新版本。关键恢复与符号链接有回归测试。
- 静态模板实测发现 Caddy 二进制自带 capability 与 cap-drop 冲突，构建时复制为无扩展属性的文件；保持容器权限限制，复测通过。
- 首轮完整回归的 app.test 服务启动在并行负载下超过原 5 秒等待，18 项因同一个 before hook 失败；独立重跑能启动。测试改为最多等待 20 秒并捕获退出/启动错误，再执行完整回归。
- 备份归档 `restore.mjs --check` 已通过；恢复脚本要求先停止部署，并核对 Docker，防止旧版无法管理新容器。

使用及回退说明：`docs/native-deployments.zh-CN.md`。

- 最终完整回归：70 项，64 通过、6 按环境条件跳过、0 失败。修正测试清理顺序后，部署专项再次真实 Docker 验证 6/6 通过，测试容器已清理。
- 更新已在本机服务加载，`/api/deployments` 返回正常；已打开 Power.app 并定位「项目部署」。尚未导入或发布用户实际项目，也未推送远程仓库或更新 Windows 安装包。
