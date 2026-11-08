# Power 原生能力计划：对标 OpenShip、Coolify、Dokploy 与 OpenHands

研究日期：2026-10-14。前三个产品名称已由用户确认，用户随后加入 OpenHands，并明确要求原生实现、不要接入竞品。使用已安装的 Firecrawl Search / Scrape 技能，结合官网、官方文档、公开仓库及 Power 本地源码。本文是功能与产品规划，没有在三家平台实际购买服务、部署或执行性能测试；“文档支持”不等于已通过 Power 联调。

**目标：Power 自己拥有开发执行、部署、运维和主动协作能力。** 本修订替代上一版的平台接入方案：不要求用户安装 OpenShip、Coolify、Dokploy、OpenHands，也不调用它们的服务作为执行后端。Power 自己管理状态与操作，复用 Docker、SSH、Git、反向代理等通用基础设施。现有 Agent 引擎和订阅登录继续沿用；不恢复 Ollama。

## 1. 三个产品分别强在哪里

| 产品 | 定位与主要用户 | 主要特色 | Power 最值得借鉴的部分 |
|---|---|---|---|
| OpenShip | 桌面、Web、CLI 都能操作的部署平台；面向独立开发者和团队 | 本地目录/Git 项目识别、部署配置文件、云或自有服务器、官方 MCP、可限定资源的 Agent 授权 | 从本地项目到上线的短流程；Agent 操作与界面操作共用权限和操作记录 |
| Coolify | 管理自有服务器上的应用、数据库及服务 | 项目→环境→资源结构；Git/Dockerfile/Compose/镜像；域名与 HTTPS、健康检查、日志、备份、API | 清晰的项目资源管理、环境隔离和日常运维视图 |
| Dokploy | 基于 Docker、Traefik 的部署与运维平台 | 单应用与 Compose/Swarm 两条路径、逐服务日志和指标、数据库及命名卷备份、镜像回滚 | 多服务项目管理、定位失败原因、可恢复部署 |

依据：[OpenShip 仓库](https://github.com/oblien/openship)、[Coolify 产品架构](https://coolify.io/docs/core/what-is-coolify)、[Dokploy 功能文档](https://docs.dokploy.com/docs/core/features)。这些产品用于能力对标；Power 的部署执行由自身模块实现。

## 2. 功能比较及实际边界

| 能力 | OpenShip | Coolify | Dokploy |
|---|---|---|---|
| 输入与构建 | 本地文件夹、仓库、构建产物；自动识别和 openship.json | Git、Dockerfile、Compose、已有镜像 | 应用、Compose；Docker、Nixpacks、Heroku/Paketo 等构建方式 |
| 配置管理 | 配置即代码、项目环境、变量和凭据 | 项目/环境/资源；环境变量、存储、资源限制 | 项目/环境；变量、服务、卷、资源限制 |
| 持续部署 | Git 推送、CLI、API、MCP；公共 webhook 需要常在线服务 | Git 事件、API、部署 webhook、队列和日志 | Git webhook、部署队列、构建日志、路径触发 |
| 预览 | 独立环境预览分支 | PR/MR 预览，具体支持取决于来源与事件格式 | 应用预览部署 |
| 网络 | 域名、自动 TLS、私有网络、路由规则 | 代理、域名、HTTPS、多服务器 | Traefik、域名、自动 TLS、Swarm |
| 运行可见性 | 日志、指标、部署记录、通知 | 部署/运行日志、健康状态、容器指标 | 应用及各 Compose 服务的日志、CPU/内存/磁盘/网络 |
| 恢复 | 保留的构建产物、回滚、备份恢复 | 可用旧镜像回滚、数据库备份配置 | Swarm 健康失败回滚；Registry 历史镜像回滚；数据库/命名卷备份 |
| Agent 接入 | 官方 MCP，OAuth 或限定权限的 token | REST API、CLI；本次未验证官方 MCP | REST API、CLI；AI 生成 Compose |
| 团队 | workspace、角色、资源权限、操作记录 | 团队及团队范围 API token | 组织和权限；高级 SSO、审计等有企业版边界 |

部署与预览依据：[OpenShip 功能目录](https://openship.io/)、[Coolify 部署](https://coolify.io/docs/applications/deployments/overview)、[Coolify 配置](https://coolify.io/docs/applications/configuration/overview)、[其他 Git 来源](https://coolify.io/docs/applications/sources/other-providers)、[Dokploy Compose](https://docs.dokploy.com/docs/core/docker-compose)、[Dokploy 套餐能力](https://dokploy.com/pricing)。表中功能不表示每种部署模式都支持，也不表示各套餐无限制。

有五个不能省略的限制：

1. **OpenShip 桌面应用关闭后不能继续承担公共 webhook 接收。** 推送触发、团队协作等需要常在线服务或 Cloud。它的 MCP 文档还明确：支持手动调整副本，尚未实现按指标自动扩缩容和运行中加入 worker。不能把“集群”直接写成“自动扩容”。[运行模式](https://github.com/oblien/openship)、[MCP 文档](https://openship.io/docs/mcp)
2. **OpenShip 的多服务切换不是一个完整事务。** 镜像准备成功，不代表容器、数据库与卷可以同时恢复到同一时间点。[健康与准备](https://openship.io/features/deployment-health-checks)
3. **Coolify 多服务器部署仍需另外配置负载均衡、DNS、共享数据和会话。** 多实例不自动等于高可用。[多服务器部署](https://coolify.io/docs/core/infrastructure/scaling/multi-server-deployments)
4. **Dokploy 回滚有前提。** 自动回滚依赖 Swarm 健康检查及更新策略；任意历史版本回滚需要先保存镜像到 Registry。命名卷备份不覆盖 bind mount；Compose 与 Stack 也有能力差异。[回滚](https://docs.dokploy.com/docs/core/applications/rollbacks)、[Compose](https://docs.dokploy.com/docs/core/docker-compose)
5. **Dokploy 的 AI 主要生成 Compose 配置，需要外部模型服务。** 这与 Power 已有的多轮开发、浏览器操作、记忆、主动聊天不同；Power 可以沿用现有 Agent 生成配置。[AI Assistant](https://docs.dokploy.com/docs/core/ai)

## 3. 竞品费用与许可参考

以下是查询当天页面展示的美元报价，实际购买时仍需核对计费周期、限额与订单。

| 产品 | 自托管及许可 | Cloud 页面显示 | 对标时的注意点 |
|---|---|---|---|
| OpenShip | 仓库标注 Apache-2.0 | Hobby $5/月：页面列出 1 vCPU、2 GB RAM、40 GB、3 项目、4 运行服务；Starter $20/月 | 云方案包含运行资源；与只托管控制面的价格不能直接比较 |
| Coolify | 自托管免费；仓库 Apache-2.0 | $5/月含 2 个连接服务器名额，每增加一个 +$3/月 | 这是托管控制面费用，工作负载服务器另备、另付费 |
| Dokploy | 非 proprietary 部分 Apache-2.0；proprietary 有独立许可 | 文档列 Hobby $4.50/服务器/月；Startup $15/月含 3 个服务器名额 | 仍需自有服务器；备份数量、环境、团队等按套餐核对 |

依据：[OpenShip 价格](https://openship.io/pricing)、[OpenShip 仓库](https://github.com/oblien/openship)、[Coolify 价格](https://coolify.io/pricing)、[Coolify LICENSE](https://github.com/coollabsio/coolify/blob/main/LICENSE)、[Dokploy Cloud](https://docs.dokploy.com/docs/core/cloud)、[Dokploy LICENSE](https://github.com/Dokploy/dokploy/blob/canary/LICENSE.MD)。这些价格用于理解竞品定位，不构成本方案的服务采购。Power 原生方案的实际成本来自服务器、存储、流量及所用模型；也不会因原生实现而自动免除这些成本。不复制竞品企业版代码。

## 4. 新增研究：OpenHands

OpenHands 对标的是 AI 开发执行能力，和前三家的部署管理互补。当前官方文档把 SDK、Agent Server、客户端和自动化服务分开描述，旧版界面教程不能直接代表当前版本。

| 官方资料确认的能力 | Power 已有基础 | Power 原生补齐方式 |
|---|---|---|
| Agent 的推理/工具循环；文件、终端、任务跟踪工具 | 已通过 Codex、Claude 等 CLI 执行开发任务 | 保留现有引擎，统一任务状态、工具结果和完成证据 |
| Local、Docker、Remote 工作区 | 本地目录、独立 Git worktree | 新增容器执行环境，随后增加远程执行节点 |
| Action/Observation 事件、会话生命周期、上下文压缩 | 聊天事件、任务列表、记忆 | 保存每一步命令、结果、产物和检查点，长任务续接时恢复上下文 |
| Agent Server 的 REST/WebSocket、文件/终端/桌面等接口 | 本地服务、原生浏览器、预览 | 给 Power 任务提供统一终端、文件、预览、操作记录视图 |
| 自定义工具、MCP、skills、多 Agent 工作流 | 已有 MCP、skills、最多 3 个并行 job | 加任务依赖、成果交接、冲突检查和预算/时限 |
| 定时与 webhook 驱动、运行历史 | 已有本地日程和通知 | 增加项目事件触发、去重、可恢复执行和远程常在线模式 |

来源：[OpenHands SDK 架构](https://docs.openhands.dev/sdk/arch/overview)、[SDK 仓库](https://github.com/OpenHands/software-agent-sdk)、[自动化服务](https://github.com/OpenHands/automation)。自动化仓库当前标注 Beta；这里只借鉴能力划分，不把它当作稳定性保证。SDK 仓库标注 MIT，商业产品功能、托管服务和企业授权不能据此全部推定免费。

OpenHands 官网还列出修 CI、处理 issue 并生成草稿 PR、QA、事故调查和日常维护等场景。这些应转成 Power 可验证的工作流，而不是只增加几个按钮。[官方场景](https://www.openhands.dev/)

## 5. Power 当前基础与真实缺口

检查位置：`~/Developer/power`。先查代码知识图谱，部署相关查询无结果，再检查源码。本次没有读取账号密钥或修改运行服务。

- `jobs.mjs`：已有并行任务、worktree、持久化；重启把未完成任务标记 interrupted，没有执行环境恢复。worktree 隔离代码改动，不隔离主机权限。
- `integrations.mjs`：已有 MCP/OAuth；凭据依赖私有文件权限保护，尚非系统凭据库加密；部分连接错误被合并成笼统提示。
- `schedules.mjs`：已有原聊天续接及通知；失败会整体重试，部署等有副作用的工作必须改用逐步确认状态的恢复机制。
- `agent-tools.mjs`：已有工具调用和确认入口；现有 connector 路径参考 readOnlyHint，原生部署需按真实操作和资源校验权限。
- 已有浏览器、产物、代码 review、主动聊天与未读标记；尚未发现专门的服务器管理、构建发布、域名/TLS、数据库备份和部署版本模块。

依据：[能力说明](capabilities.md)、[连接器](../integrations.mjs)、[任务](../jobs.mjs)、[调度](../schedules.mjs)、[工具入口](../agent-tools.mjs)。Agent 能执行 shell 不等于 Power 已拥有可靠的部署产品能力。

## 6. 原生实现的结构

Power 界面与 Agent 共用同一组后端操作：项目、执行环境、构建、部署、域名、日志、备份。UI 按钮和 Agent 发起相同操作时，走同一验证、授权与事件记录路径。

| 层 | Power 自己负责 | 复用的基础设施 |
|---|---|---|
| 项目与任务 | 项目配置、环境、依赖、步骤、状态、恢复、历史 | 现有 jobs、Git、结构化事件存储 |
| 开发执行 | 工作区创建、进程、资源配额、产物、清理 | 本地执行、Docker；后续远程 runner |
| 构建发布 | 检测项目、构建参数、镜像版本、激活/回滚 | Docker/Compose、镜像仓库、SSH |
| 网络与数据 | 域名绑定、证书状态、数据卷、备份计划 | 首版选一个反向代理及 ACME、数据库原生备份工具、S3 兼容存储 |
| 自动化与沟通 | 定时/事件触发、去重、通知、项目聊天 | 现有 schedules、通知和浏览器 |

不引入四套竞品后端。首版沿用当前 Node 服务，只在功能需要时拆模块；通用基础设施可以复用，项目状态和操作逻辑由 Power 掌握。

部署凭据与开发 Agent 分开：Agent 通过受约束的 Power 操作请求发布，不直接获得生产 SSH 私钥。任务容器不挂载整个用户目录、日常浏览器资料或宿主 Docker socket。Docker 是实用隔离层，不宣传为绝对安全的边界。

继续使用既有模型登录方式。每个 CLI 是否支持受约束的工作区、取消和恢复要分别验证；未支持的引擎标记为“本机执行”，不能把普通 worktree 显示成容器沙箱。远程运行需要该环境获授权且兼容的模型登录，不自动复制本机订阅凭据。

## 7. 分阶段交付与验收

### 第一步：可靠的任务记录与原生项目中心

在一个项目下统一目录、仓库、分支、任务、预览、环境与线上版本。每个执行步骤记录输入摘要、开始/结束、退出状态、日志位置、产物及远端/容器任务 ID。断线显示“状态待确认”；重启先查询实际进程/任务，禁止未经核对重复执行部署。

复用 jobs 和聊天事件，但把部署执行与自然语言调度重试分开。加入同一环境发布锁、重复请求识别、时间/资源限制、凭据脱敏和系统安全存储。保留引擎自身的 resume ID；无法精确续接时从明确检查点重建任务，不能声称恢复了原进程。

验收：断网、重启、双击启动不产生重复操作；停止状态与真实进程一致；未知状态不会显示成功；日志中无密钥。

### 第二步：对标 OpenHands 的开发工作区

任务页同时提供聊天、文件与 diff、终端、测试结果、应用预览。先实现 Docker 工作区生命周期与文件交接，再增加 Agent 在容器中的执行。用户可以看到正在运行什么、停止任务、查看输出，成果通过 diff 审查回到项目。

扩展现有并行任务：明确子任务依赖和工作目录，汇总改动、检查冲突、统一测试。修复任务使用“重现失败→修改→验证”流程；限制迭代次数与费用，不承诺永不出错。源码检查点、容器文件和数据库状态分开管理。

验收：在隔离环境中修复一个真实测试失败、运行一个 Web 应用并用右侧浏览器验证；两个任务不会覆盖对方文件；终止后资源可回收，产物仍能检查。Windows 缺少本地容器引擎时提供依赖检测和远程环境选项，不能假装沙箱已启用。

### 第三步：对标 OpenShip 的原生发布流程

Power 添加服务器，通过 SSH 验证主机身份、权限、Docker、磁盘和端口冲突；显示会安装/修改的内容。首版面向明确支持的单台 Linux 服务器，Mac/Windows 作为客户端。

读取项目构建文件与锁文件，优先使用现有 Dockerfile/Compose。缺配置时 Agent 准备可审查的文件。构建生成不可变镜像和 release 记录，关联 commit、构建配置、镜像 digest、环境与健康检查。UI 展示构建、上传、启动、检查、激活的真实进度。

提供预览环境和分享 URL。受支持的无状态 HTTP 服务采用新旧版本并行启动，健康通过后切换代理；Compose 多服务升级逐服务展示，不承诺跨数据库原子切换或所有应用零停机。

验收：静态站、Node 应用、带数据库的 Compose 示例分别完成；缺环境变量、构建失败、DNS 错误被准确区分；预览环境不默认连接生产数据库；同一 release 可以重新识别和核验。

### 第四步：对标 Coolify/Dokploy 的日常运维

原生加入服务列表、运行日志、CPU/内存/磁盘指标、停止/重启、环境变量、持久化卷、域名及证书。首版使用一个代理实现自动 HTTPS，端口已被占用时明确处理路径，不擅自替换原有代理。

提供数据库模板、计划备份、保留策略、异地存储与恢复演练；应用回滚只能选择实际保留的镜像。数据库迁移兼容性不明时，不把镜像恢复包装成完整回滚。监控通过实际探针和指标判断，Agent 负责解释及提出处理方案。

验收：执行一次应用回滚和一次独立数据库恢复；重新部署不丢卷数据；证书错误有明确修复信息；跨环境操作不能串项目；没有可用备份或镜像时恢复按钮解释原因。

### 第五步：自动开发、自动部署与主动聊天

Git webhook 验证签名并去重；CI 通过后按项目规则发布预览。添加 issue→调查→修改→测试→草稿 PR、失败 CI 诊断、依赖更新及发布说明等工作流。对外提交和生产变更按用户授权范围执行，授权与目标项目/操作关联。

项目出现故障、部署完成或需要输入时，回到原聊天通知并亮蓝点。相同问题去重，用户回复后继续。优先用轻量探针检测变化，再让模型总结，减少无变化时的调用。

增加 Power 自己的远程执行服务，使任务可在用户服务器上持续运行。桌面离线期间远程继续记录，重新连接后同步；在远程服务未配置前，明确本机睡眠会影响本地任务。

验收：重复 webhook 只产生一次执行；失败 CI 能生成有测试证据的修复；关掉桌面后，已启动且配置正确的远程任务继续完成；通知和未读同步正常。

### 后续完整度：多服务器、团队与生态

核心流程稳定后继续加入：多服务器和独立构建机、受支持的服务副本与负载均衡、项目模板目录、平台 API/CLI/MCP、团队和资源权限、审计与审批、配置导出、资源迁移。指标驱动扩缩容须验证数据与会话设计，不能仅改变容器数量。

邮件服务、对象存储一键部署、复杂边缘规则、工作流可视化、企业 SSO 等列入扩展能力清单，逐项确定运维责任和验收场景。原生模板可编排标准开源服务；不需要自己重写邮件协议、数据库或容器引擎。

## 8. REA 源码研究补充

已按 REA 对完整源码的工作流，固定四个 GitHub 提交并追踪关键实现。详细永久链接、函数位置和未知项见[源码证据报告](rea-source-investigation.zh-CN.md)。本次是静态源码调查，未做运行验证。

实现时增加六项要求：任务事件和检查点可追踪；断网进入待核对；部分成功单独显示；同一任务的旧执行结果不能覆盖新执行；取消/清理精确到任务与资源；应用回滚、数据库恢复、备份上传分别记录。

首个实现切片应聚焦任务状态/事件与恢复接口，随后才接开发容器和原生部署。单机阶段优先现有服务互斥与文件锁；引入远程 worker 时再增加所有权租约和 generation，避免现在就建设复杂分布式平台。

## 9. 第一版范围、验证与工程量

第一版的明确结果：**Power 能在独立工作区修复一个示例项目、验证结果，并通过自己的部署模块发布到一台 Linux 测试服务器；你能看日志、打开预览、恢复已有应用版本。** 首版通过不代表达到四家全功能等价。

模块顺序：任务记录与恢复 → 开发工作区 → 单机部署 → 域名/日志/回滚 → 数据备份 → 事件自动化与远程执行 → 多服务器/团队。现有浏览器、聊天、主题、内容工作台和登录状态继续复用。

验证分三层：操作状态与权限测试；本机/容器和临时服务器集成测试；Mac、Windows 用户流程测试。每阶段记录首次成功耗时、失败定位时间、重复执行次数、任务恢复率、资源清理情况和通知噪声。

原先“接平台 API”的时间估算已撤销。自建部署与执行底座的工程量明显更大，应按阶段完成验收再估下一阶段；不能承诺几天内实现四个成熟产品的全部功能。当前缺少真实服务器环境、规模与引擎沙箱兼容测试，无法给出可靠的全量工期。

本次更新的是研究与实施计划，已去除竞品接入路线并增加 OpenHands 对标。尚未实现上述新模块，也未购买资源或启动生产部署。
