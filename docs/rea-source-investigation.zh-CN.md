# REA 工作流：四个竞品的源码证据与 Power 原生设计

日期：2026-10-14（Asia/Dubai）。这是上一份官网研究的源码证据补充，目标是指导 Power 自己实现功能，不接入四家平台。

方法依据：[REA GitHub](https://github.com/morluto/rea) 与本机 `reverse-engineer-anything/SKILL.md`（version 37）。技能对完整源码明确要求使用普通仓库工具。本轮固定 GitHub commit、建立 codebase-memory 图谱、追踪关键函数，并区分源码观察、Power 设计推断和未验证事项。没有调用 REA 反编译/运行时工具，也没有生成其原生 Evidence ID；报告内编号仅是静态来源索引。没有运行竞品代码或其测试，没有把源码行为当作实测结果。

## 调查清单与边界

| 问题 | 结果 | 范围 |
|---|---|---|
| Agent 的事件、恢复和隔离怎么做 | 已定位关键实现 | OpenHands SDK / Agent Server / Workspace；未全审 GUI 或工具生态 |
| 构建、激活、健康与回滚怎么分开 | 已定位关键实现 | OpenShip 核心 Compose/restore；Coolify 单应用部署；未验证公网连续可用 |
| 多服务、取消、日志、卷备份怎么做 | 已定位关键实现 | Dokploy 公开 core；未读 proprietary 实现 |
| Power 应怎样原生实现 | 已形成设计与验收建议 | 建议不是已实现功能；沿用 Power 引擎和浏览器 |
| 稳定版实际性能、费用、端到端恢复 | 未验证 | 需要后续隔离环境部署实验，不能承诺零错误或完全功能等价 |

## 固定版本

| 项目 | 仓库 | Commit |
|---|---|---|
| OpenShip | oblien/openship | f17051e34d8fe2c107ed0d756575b2f4a959eb63 |
| Coolify | coollabsio/coolify | 23a22e79708043e53ef2de5816d29ec0812312f2 |
| Dokploy | Dokploy/dokploy | 931f5c133552babdb53e687c41a54c43b9447012 |
| OpenHands SDK | OpenHands/software-agent-sdk | 4bb57df68465868c2ec13388acd6a6b1e14af651 |

## 对 Power 计划的六项具体修订

1. **先做任务状态和事件，再堆功能。** 存 task/action/operation ID、工作区、代码版本、顺序事件和检查点；重启先与实际执行器对账。OpenHands 的持久化不保证外部副作用只执行一次，Power 仍需操作去重。
2. **给状态增加“待核对”和“部分成功”。** 断网不是失败证据；本地备份成功但上传失败、应用运行但域名未就绪，都必须分别展示。
3. **恢复原执行与重新运行是两件事。** Dokploy 当前自托管启动会取消未结束记录；Power 不能把重新入队包装成断点恢复。未知副作用先查询再决定。
4. **发布先准备，再激活，再验证。** 默认单机 Docker/Compose；对于端口冲突、固定容器名等无法并行运行的应用，提前显示停机条件。
5. **取消和清理必须精确到任务。** 不以命令名批量杀进程。活跃容器、静态目录、卷和镜像都需归属记录；无法确认是否在用时保留并等待核对。
6. **应用回滚与数据恢复独立。** 镜像+配置快照用于应用恢复；数据库使用原生备份并恢复演练；对象存储上传失败不能删除唯一可用副本。

落地顺序和模块范围见[Power 原生能力计划](competitor-research-and-plan.zh-CN.md)。本轮只增加研究证据，不修改应用执行代码。



## OpenShip：发布不是一条命令

固定提交：`f17051e34d8fe2c107ed0d756575b2f4a959eb63`。本地浅克隆 `/tmp/power-rea-openship-20261014`；图谱 `power-rea-openship`。使用图谱定位、snippet 读代码、trace_path 追踪调用；未运行项目代码、安装依赖或实际部署。下列 OS-S 编号是报告自身的静态证据标识，不是 REA MCP 生成的 Evidence ID。

| 证据 | 源码观察 | Power 的设计选择（尚未实现） |
|---|---|---|
| OS-S1 | executeComposePipeline 先构建；严格服务范围模式下，只要选中服务有镜像构建失败，就在服务激活前终止该组发布。普通模式允许可用服务继续，因此不能将所有 Compose 部署描述为原子事务。 | 第一版默认先完成本次所有必需镜像准备再激活；仍保存逐服务结果，明确部分成功。 |
| OS-S2 | 构建后再次检查取消，避免取消状态被覆盖成 deploying。连接丢失、结果不确定时进入 reconciling，跳过会拆容器的失败处理并保留镜像。 | 区分取消请求、已取消和状态待核对；断网不能当作“部署没发生”。 |
| OS-S3 | 清理基于实际发布的 containerId 或 staticRoot；没有变化的部署不推进 active release；路由/TLS失败成为需要处理的警告。 | 静态文件也必须登记为活跃资源。分别显示运行、健康、域名/TLS状态，不能用一个绿点掩盖公网不可访问。 |
| OS-S4 | runReadinessGate 区分进程稳定观察和应用探测；支持 fail/warn 策略，没有探测器时可记录跳过原因。 | 必需检查没执行时显示“未验证”；生产激活默认要求约定检查通过。告警策略显式配置。 |
| OS-S5 | resolveRestorePlan 查询目标主机上的镜像/静态目录与运行时能力，再决定恢复路径；rollback 在项目锁内重新确认产物未被清理。 | 回滚计划基于实际存在的产物；界面打开时可用，不代表点击时仍可用。执行前重新核验。 |
| OS-S6 | restoreViaUnitSwap 检查无活跃构建，执行运行时切换、探测 running 后才更新 active 指针；切换失败或数据库写失败会尝试补偿切回。它的 running 探测不是应用公网就绪验证。 | 记录实际运行版本和目标版本；补偿失败保留待处理状态。Power 增加应用/HTTP验证，不能只检查容器在运行。 |

永久源码位置：

- [OS-S1/S2：executeComposePipeline，227–448](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/compose/pipeline.ts#L227-L448)
- [OS-S3：资源保护、无改动与路由状态，450–542](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/compose/pipeline.ts#L450-L542)
- [OS-S4：runReadinessGate，88–132](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/readiness-gate.ts#L88-L132)
- [OS-S5：resolveRestorePlan，156–224](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/rollback/rollback-orchestrator.ts#L156-L224)；[rollback，249–268](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/rollback/rollback-orchestrator.ts#L249-L268)
- [OS-S6：restoreViaUnitSwap，367–477](https://github.com/oblien/openship/blob/f17051e34d8fe2c107ed0d756575b2f4a959eb63/packages/platform/src/engine/modules/deployments/rollback/rollback-orchestrator.ts#L367-L477)

图谱调用链：executeComposePipeline → buildComposeImages → deployComposeServices → onReconciling / onFailure / onNoChanges / onSuccess；rollback → resolveRestorePlan → withProjectRuntimeLock → restoreViaUnitSwap，或 restoreViaRedeploy。图谱提供定位线索，结论以读取的具体分支为准。

未验证：真实服务切换连续性、DNS/TLS、失败补偿是否成功、跨进程锁保证、云端运行和全库安全。固定 main 提交也不等同某个已发行稳定包。

建议验收：构建一半失败不误报完成；切流后 SSH 断开不误删线上容器；静态发布目录不被清理；镜像被回收时准确说明替代恢复路径；候选容器 running 但业务 500 时不标业务健康；通知或路由失败分别记录。


## OpenHands 源码机制研究（Power 原生能力参考）

研究日期：2026-10-14（Asia/Dubai）。只读静态研究，未运行 OpenHands、未安装其依赖、未验证线上运行结果。

- 仓库：`https://github.com/OpenHands/software-agent-sdk`
- 固定提交：`4bb57df68465868c2ec13388acd6a6b1e14af651`
- 本地证据目录：`/tmp/power-rea-openhands-sdk-20261014`
- 图谱：先列已有项目（未有此仓库），随后 fast index 成功，项目名 `power-rea-openhands`，23,664 nodes / 159,273 edges；以 search_graph / get_code_snippet 定位并读取。已知文件补读用于行号和配置字段确认。
- 使用 REA skill 的完整源码路线；没有必要反编译，没有 REA MCP 运行时 Evidence ID。以下 OH-S 编号是本报告静态源码证据编号。
- LICENSE 文件为 MIT；本报告重写机制描述，未复制产品实现。此许可结论仅覆盖这个固定提交的该仓库，不推及整个 OpenHands 产品或依赖。

### 六组关键机制与永久链接

#### OH-S1：可恢复状态 ≠ 保存聊天文本

**源码观察**：`ConversationState.create()` 分新建和恢复两条路径。使用持久化目录时实例化 LocalFileStore，没有目录则退回 InMemoryFileStore 并警告不能跨请求持久化。恢复读取 base_state，检查 conversation ID，挂接 EventLog 并 rebuild_view；若调用方提供 Agent，会验证其工具与原历史兼容，保留累计 stats。新任务先存初始快照再开启 autosave。

- [state.py，create，455–593](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/conversation/state.py#L455-L593)
- [状态枚举，47–78](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/conversation/state.py#L47-L78)：idle/running/paused/waiting_for_confirmation/finished/error/stuck/deleting；idle 不算完成。

**对 Power 的设计推断**：任务记录需要 workspaceId、引擎/sessionId、tool/schema 版本、累计执行信息、结构化状态，不能只依赖 UI 中的 busy 或 CLI 文本。兼容性不满足应解释并阻止续跑。持久化凭据应是引用或密文，不能把账号 token 写进普通聊天日志。

**未知**：未做断电或文件损坏恢复实验；快照/事件组合不自动保证外部命令 exactly-once。

#### OH-S2：先写入事件，再推进索引

**源码观察**：`EventLog.append()` 获取跨线程/进程 file-store lock，必要时同步磁盘，拒绝重复事件 ID 和不存在的 parent；写 JSON 后才更新 ID→序号索引、缓存、长度和 length marker；写入可受 write_guard 约束。

- [event_store.py，append，188–244](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/conversation/event_store.py#L188-L244)

**对 Power 的设计推断**：终端启动、tool 调用、结果、用户输入、状态转换统一进入追加式事件流。可先复用现有 jobs 存储，增加单调序号、eventId/actionId、schemaVersion，避免一开始建设复杂事件总线。UI 按 lastSeenSequence 续传，未读由最后事件和已读游标决定。

**未知**：锁和写入顺序不是跨机器共享文件系统可靠性证明，也不是外部发布/部署去重保证。

#### OH-S3：中断有语义，不能吞掉未完成工具

**源码观察**：`LocalConversation._run()` 以明确状态控制迭代，检测卡住、预算、次数和鉴权错误；在锁内检查终止条件，特意允许并发用户消息把完成状态改回待处理，避免消息丢失。`pause()` 在步骤间生效；`interrupt()` 对异步任务先设 cancellation token 再取消 task，若没有异步任务退回 pause。`_emit_orphaned_action_errors()` 对只有 ActionEvent、没有 Observation 的调用补明确中断错误。

- [local_conversation.py，_run，1933–2106](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/conversation/impl/local_conversation.py#L1933-L2106)
- [中断与未配对动作处理，2705–2793](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/conversation/impl/local_conversation.py#L2705-L2793)

**对 Power 的设计推断**：区分暂停 Agent、取消正在运行的命令、断开 UI。工具中断后保留 unknown/interrupted 状态、已知进程/部署 ID 和最后输出，再对实际执行器核对；不自动重跑可能已提交的部署或社交发帖。新消息不能因为恰逢完成事件而被静默丢弃。

**未知**：源码取消信号不能证明所有子进程或第三方工具立即停止，更不意味着副作用回滚。

#### OH-S4：执行所有权需要租约和世代号

**源码观察**：`ConversationLease.claim()` 以 FileLock 保护 ownership 文件。有效且仍存活的其他 owner 被拒绝；接管时提升 generation，更新 expires_at。同一 owner 可续租。服务端启动 EventService 后立即存 metadata；缺运行时 credential bindings 的恢复会报激活要求，已被其他 owner 占用的任务不会重复启动。

- [conversation_lease.py，claim，122–164](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-agent-server/openhands/agent_server/conversation_lease.py#L122-L164)
- 辅助调用链：[conversation_service.py，_get_or_load_event_service_locked，1038–1078](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-agent-server/openhands/agent_server/conversation_service.py#L1038-L1078)
- 辅助调用链：[conversation_service.py，_start_event_service，2252–2343](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-agent-server/openhands/agent_server/conversation_service.py#L2252-L2343)
- 静态读过的测试：[test_stale_owner_cannot_append_after_lease_takeover，419–468](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/tests/agent_server/test_conversation_service.py#L419-L468)，断言旧 owner 接管后不能再写 Observation 或状态。未运行测试。

**对 Power 的设计推断**：桌面服务重启和以后远端 worker 都需 taskId + ownerId + generation。首版单机可以是文件锁/现有单服务互斥；不要一上来部署分布式队列。旧 worker 返回的延迟结果要被识别并归档，不能覆盖新结果。外部副作用仍需 operationId 和实际状态核验。

#### OH-S5：Docker 工作区承担生命周期，不只是目录

**源码观察**：`DockerWorkspace._start_container()` 检查 Docker 与端口，按显式 volumes、forward_env、network 配置执行 `docker run -d --rm`，宿主端口绑定 127.0.0.1；容器跑 agent-server，获取 containerId，等待健康检查后才暴露 RemoteWorkspace。配置支持额外端口、GPU、日志；pause/resume 通过 Docker pause/unpause，cleanup 删除容器。

- [docker/workspace.py，配置，80–126](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-workspace/openhands/workspace/docker/workspace.py#L80-L126)
- [docker/workspace.py，_start_container，171–287](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-workspace/openhands/workspace/docker/workspace.py#L171-L287)

**对 Power 的设计推断**：原生实现自身 workspace runner：独立项目 worktree + Power 自己的开发容器 + 显式挂载/环境 + 健康检查 + 日志/清理。不是安装 OpenHands agent-server。预览由 Power 已有右侧浏览器打开转发端口；通过 workspaceId 绑定，关闭浏览器不停止任务。

**未知与边界**：此容器启动函数没有显式 CPU/内存限制字段，不能称其已经提供完善资源配额；可挂载任意 volume 也会影响隔离边界。Power 应自行限定挂载、凭据、端口及资源，不宣称 Docker 绝对安全。

#### OH-S6：LocalWorkspace 直接执行在宿主机

**源码观察**：`LocalWorkspace.execute_command()` 把 command、cwd（默认 working_dir）、timeout 交给本地 shell 工具；返回 stdout/stderr/exit_code/timeout 标志。这里只确定工作目录，不建立 OS 沙箱。

- [workspace/local.py，execute_command，47–80](https://github.com/OpenHands/software-agent-sdk/blob/4bb57df68465868c2ec13388acd6a6b1e14af651/openhands-sdk/openhands/sdk/workspace/local.py#L47-L80)

**对 Power 的设计推断**：保留用户信任的本机执行，但 UI 应准确显示“本机”与“隔离容器”。Git worktree 是文件版本隔离，不能当作进程/凭据隔离。既有 Codex/Claude CLI 登录由各自受支持的方式使用，不能凭本研究声称用户订阅可无条件搬进容器/远端。

### Power 里建议的最小落地顺序（设计，不是已完成）

1. 在既有任务/CLI 桥上增加 durable task state 与追加事件，不重写模型引擎。保证任务 ID、工作区、动作与结果可关联。
2. 恢复流程先核对执行器：存活则重连；已结束补结果；未知标 interrupted 并显示可继续步骤。副作用不盲重试。
3. 工作区增加 local/worktree/container 三种清晰模式；先本机容器，不做远程平台和 Kubernetes。宿主、容器目录映射、端口、生命周期可见。
4. 以同一事件协议驱动聊天进度、日志、代码预览和完成蓝点；后续才引入远端执行器与 lease generation。

### 验收建议

- Agent 输出中强制关闭 UI 再打开：历史完整，继续接收事件，无重复消息、任务或命令。
- 服务进程中断再重启：running 不无限悬挂；已知结果可补齐，不确定结果明确显示。
- 工具执行中暂停/取消：记录对应 actionId；继续对话不出现孤立 tool-call 或假成功。
- 两个 worker 争同一任务：只有 owner 能推进状态；过期 owner 的晚到结果不能覆盖。
- 同时两个项目同名文件/同端口：目录和实际转发端口互不干扰；容器仅挂载该项目目录。
- 依赖、Docker 未启动、登录失效、预算耗尽分别报具体原因；不能统一成“没有权限”。
- 模型执行结束与预览验证是不同状态；未通过测试/HTTP健康检查时，不宣称功能已可用。

### 尚未覆盖

本次没有审计 OpenHands GUI、automation 仓库、全部工具实现、浏览器工具、OpenHands Cloud、实际吞吐/费用或部署功能。所提机制足以支持 Power 原生任务运行/恢复/工作区计划，但不能据此宣称已经掌握 OpenHands 全部功能，也没有运行验证或保证永不报错。


## Coolify 源码调查：Power 原生部署设计输入

调查日期：2026-10-14。目标：https://github.com/coollabsio/coolify 。固定 SHA：`23a22e79708043e53ef2de5816d29ec0812312f2`。浅克隆 `/tmp/power-rea-coolify-20261014`；未安装依赖、未执行仓库代码或部署任何应用。

按 REA skill 的完整源码路线采用普通仓库工具，未为完整 PHP 源码调用反编译器。先查 graph，无现成 Coolify 索引后创建 fast 索引 `power-rea-coolify`（20,183 节点、69,532 边），使用 search_graph / get_code_snippet；仅对结果不足的测试名称以及固定源文件行号做 rg/直接读取。以下是源码观察，非运行验证。

### 六个核心文件与证据

1. [`bootstrap/helpers/applications.php:19-135`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/bootstrap/helpers/applications.php#L19-L135)，`queue_application_deployment`：事务锁应用和服务器行，检查服务器待部署上限（默认 25），按 application + commit + PR + registry tag 查找 queued/in_progress 重复任务；正常请求复用已有 UUID，强制构建/回滚有例外；入库后才派发 Job，派发失败有补偿处理。**值得借鉴：部署是持久化、限流、可去重的任务，不是一段 Agent shell 输出。**
2. [`app/Enums/ApplicationDeploymentStatus.php:5-12`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Enums/ApplicationDeploymentStatus.php#L5-L12)：状态为 queued、in_progress、finished、failed、cancelled-by-user。它的状态枚举本身并不表示断点恢复；不能据此宣称崩溃后所有阶段都可续跑。
3. `app/Jobs/ApplicationDeploymentJob.php`：
   - [`handle:346-447`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L346-L447)：执行前取消检查、环境变量校验、服务器检查、选择构建机、探测 BuildKit。finally 清理操作各自容错，避免清理失败覆写部署状态。
   - [`decide_what_to_do:579-605`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L579-L605)：区分 restart、Docker image、PR preview、内联/仓库 Dockerfile、Compose、静态站、Nixpacks、Railpack。
   - [`rolling_update:2619-2668`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L2619-L2668)：普通 Docker 路径先启动新容器、健康检查、再停旧容器。主机端口映射、固定容器名、PR 部署、自定义 IP 会走先停旧再启动，因此不可一概承诺零停机。Swarm 走 stack deploy 单独路径。
   - [`health_check:2670-2750`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L2670-L2750)：等待 start period，用 docker inspect 获取 Health.Status 与 Health.Log，记录重试次数、输出、退出码；healthy 成功，unhealthy 失败，starting 超时收集日志。禁用健康检查且无 Dockerfile 自定义检查时直接视为健康；Swarm 此函数只有待实现注释。**容器检查成功不等于公网 URL、DNS 或 TLS 已验证。**
   - [`stop_running_container:4849-4895`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L4849-L4895)：新版本健康才停旧容器；不健康则置失败并清理新容器，保留旧版；健康后的旧容器清理失败只记警告。
   - [`transitionToStatus:5795-5816`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/ApplicationDeploymentJob.php#L5795-L5816)：终态不重复转换，先持久化状态，再做通知等副作用，最后排下一个任务；通知异常不把成功部署改为失败。
4. [`app/Livewire/Project/Application/Rollback.php:50-78`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Livewire/Project/Application/Rollback.php#L50-L78)，`rollbackImage`：检查 deploy 权限、校验 Git ref，以 rollback=true、force_rebuild=false 新建部署任务，回到同一执行管线。此入口证明应用回滚，不证明数据库回滚、任意历史镜像永远可用或环境变量完整快照恢复。
5. `app/Jobs/DatabaseBackupJob.php`：
   - [`handle:111-170`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/DatabaseBackupJob.php#L111-L170)：领取调度 occurrence，检查数据库状态；启动/重启/导入正在进行时跳过，避免备份半恢复数据。
   - [`handle:449-537`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/DatabaseBackupJob.php#L449-L537)：每数据库独立执行记录；本地导出非空验证；失败清理残片。S3 上传是独立阶段，上传失败保留本地副本并发送警告；通知失败不篡改备份成功状态。注意 status=success 可同时 s3_uploaded=false，Power UI 应明确显示“本地成功／远端失败”。
   - [`backup_standalone_postgresql:680-711`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/DatabaseBackupJob.php#L680-L711)：通过 docker exec 调用 pg_dump custom 或 pg_dumpall，校验/引用参数，实际数据备份交给数据库原生工具。
   - [`upload_to_s3:846-904`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/app/Jobs/DatabaseBackupJob.php#L846-L904)：临时 helper 容器只读挂载备份，MinIO mc 上传，finally 清理。已见 PostgreSQL/MySQL/MariaDB/MongoDB/ClickHouse/SQLite 分支；此轮仅深入 PostgreSQL，不宣称其他类型恢复已验证。
6. [`bootstrap/helpers/databases.php:315-358`](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/bootstrap/helpers/databases.php#L315-L358)，`removeOldBackups`：分别清理本地/S3 副本并记录删除标记；所有副本消失后才删执行记录。保留策略细节及恢复演练不在本轮覆盖范围。

仓库 [LICENSE](https://github.com/coollabsio/coolify/blob/23a22e79708043e53ef2de5816d29ec0812312f2/LICENSE) 是 Apache-2.0；本任务建议借鉴机制，以 Power 自有 Node 实现，不迁入整个 Laravel 控制面。具体复制代码前仍需按文件核对附加声明与许可证义务。

### Power 原生实施建议（设计推断，尚未实现）

**P0：可靠任务台账。** 在 Power 当前任务/调度体系旁增加部署记录与日志，保存 deploymentId、project、environment、server、commit SHA、image digest、配置版本、阶段、结果。采用数据库事务或等价锁去重，单应用发布串行、单服务器有并发预算；终态不可被通知失败覆盖。重启后按标签重新查询 Docker 实际状态，先对账再重试，不能盲目重跑整条 shell。

**P1：首条 Dockerfile 发布闭环。** Power 直接通过 SSH + Docker/Compose 控制用户服务器；新镜像构建、候选容器启动、容器健康检查、外部 HTTP 检查、代理切换、观察窗口、旧版清理。保留前一个已验证镜像。没有通过 readiness 的候选不接生产流量。端口/单例限制在部署计划中明确提示停机，不能套用“零停机”标签。

**P2：服务与环境。** 补 Git commit/镜像/Compose 入口、预览环境、域名 TLS、数据库与持久卷，秘密只在执行时注入并从日志脱敏。先支持单 Linux 主机，验证后再扩展多服务器；不为第一版复刻 Swarm 与完整 PaaS。

**P3：备份与恢复。** 先实现 PostgreSQL 原生导出，本地与对象存储分别标状态，成功远端上传前不删唯一副本。记录校验和与版本，定期在独立临时数据库恢复验证；发布回滚与数据库恢复独立按钮、独立记录。数据库迁移不自动倒退。

### 验收场景

- 同一 commit 两次并发发布只产生一次执行，返回同一部署记录；队列满给出可理解状态。
- 杀死 Power/断网后重新打开，能识别远端任务已有容器，不重复发布；无法确认则显示待核对，不伪造成功。
- 新版本健康检查持续失败：旧版仍可访问，新版本不被标为成功，日志保留退出码、尝试次数及失败阶段。
- 成功发布后通知服务故障：部署仍为成功；通知可重试，不触发重建。
- 有主机端口冲突时发布前明确显示需要停机，不能承诺滚动切换。
- 对象存储不可达：保留本地备份，显示部分成功；空文件不得成功；从样例备份恢复后的数据校验通过才称“恢复验证成功”。

### 未解决范围

没有运行 PHP、Docker、数据库或公网代理；无吞吐量、真实恢复时间或零停机实测。未完整追踪 Traefik 路由切流和多机失败传播，故不能把“先启动后停旧”的源码顺序升级为原子切流保证。没有全库安全审计。仓库测试文件仅进行限定名称检索，未运行测试，不能写为测试通过。源码 snapshot 的功能可能与某个已发布稳定版不同。


## Dokploy 源码机制调查（给 Power 原生能力设计）

日期：2026-10-14。仓库：https://github.com/Dokploy/dokploy 。浅克隆：`/tmp/power-rea-dokploy-20261014`。固定 HEAD：`931f5c133552babdb53e687c41a54c43b9447012`。

方法：已读 REA skill；完整源码依其说明使用普通仓库工具，无需反编译/REA provider。先查现有 graph，无 Dokploy；fast index 为 `power-rea-dokploy`，之后 graph search/snippet 定位，图未覆盖的路由对象用定向 rg/按行读取。没有执行仓库代码、安装依赖或启动部署。下列是静态观察，不声称端到端运行已验证。

许可观察：[LICENSE.MD](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/LICENSE.MD#L1-L20) 将 `/proprietary` 外内容列为 Apache-2.0；`/proprietary` 为 DSAL 单独条款。本调查只阅读公开 core 实现及许可证文本，没有读取 proprietary 实现，没有复制竞品代码进入 Power。建议 Power 独立实现所需行为，并记录借鉴来源；不要把仓库全部视为同一许可证。

### 6 个关键机制

|机制|源代码观察|限制/未知|对 Power 的原生建议|
|---|---|---|---|
|Compose 与 Swarm|`getBuildComposeCommand`/`createCommand` 分两条执行路径：Compose `up -d --build --remove-orphans`（可 pull always），Stack `stack deploy --prune --with-registry-auth`；按模式建立普通/overlay 网络，注入 env 并写入域名配置。|Compose 和 Swarm 不是同一种运行时；两者兼容项、节点调度、volume 可用性不能假定相同。|首版明确单机 Compose；再单独实现 Swarm。导入时列出 build、ports、volumes、healthcheck、depends_on 等配置，能力检查在执行前发生。|
|部署记录与完成状态|`deployCompose` 创建 deployment，Git/raw 来源，patch，构建命令 stdout/stderr 写到 deployment.logPath，结束更新 done/error，发送通知，记录 Git commit。|此函数的 done 跟命令退出关联，未见此函数独立访问用户域名验证业务结果；`freshVolumes` 可触发 down --volumes。|命令成功与上线健康分开。Power 保存 deployment ID、commit SHA、配置散列、镜像 digest，只有健康/HTTP 检查通过才显示“可用”。清空卷是独立破坏性操作，不混入重试。|
|队列、取消、重试|自托管 `InMemoryQueue` 按 serverId 分区，同 application/compose FIFO 串行。`runJob` finally 移除 active；已读路径没有自动 retry/backoff。UI 路由 redeploy 再次入队，worker 选择 rebuild。清队列只移除 waiting；killBuild 走 `pkill -2 -f "docker compose"`/`"docker build"`；`cancelDeployment` 路由自身只允 cloud+remote。启动恢复函数把 running 设 cancelled，并置应用 idle。|这是当前 SHA 的实现，不能套用旧版 BullMQ/Redis 描述。不能把“再次部署”说成“从上次断点续跑”。本次未覆盖 cloud Inngest worker。按模式 pkill 静态上比单任务定位更宽，实际影响未运行验证。|Power 自己保存持久任务，server/application 锁、每任务进程组/远端 run ID；取消目标任务不杀同机其他应用。重启先对照远端状态再决定继续观测、标记中断或安全重试。只对暂时性且可重入步骤自动重试，限次数。|
|日志|`setupDockerContainerLogsWebSocketServer` 校验请求/权限、参数，按 container/service 模式、本地/SSH 路径执行 logs --follow，支持时间、tail、过滤；ws close 结束 SSH 或本地 PTY。`getContainerLogs` 有容器查找和 Swarm fallback。|未在多副本/重连/海量日志环境实际验证；日志流不等于健康监控。|区分构建/运行日志；按 deployment/service/container 标识订阅，保存时间游标，重连去重，限流，密钥脱敏；关闭面板结束 tail。Agent 引用具体时间和行，不能仅说“没权限”。|
|镜像回滚|`createRollback` 把版本 tag 与 deployment 关联，保存 fullContext；`rollbackApplication` 用镜像+当时环境/挂载/端口/资源/健康检查/调度等配置更新 Swarm service，不存在/失败走 createService。|这里是 application 的镜像与配置回滚，没有数据库内容回滚。此文件观察不到 Compose 全套回滚保障。保存 fullContext 也涉及凭据，不宜直接照搬明文历史。|Power 采用 immutable image digest+部署清单快照；密钥引用保存版本而不是直接复制秘密。回滚前说明涉及哪些服务、schema 兼容性，回滚后再做健康检查。|
|卷备份/恢复|`backupVolume` Docker mount volume→tar→rclone S3。可选停服：应用/Stack 记原 replicas→scale 0→备份→恢复副本；Compose stop/start 匹配 service 容器。锁避免同服务并发；`createRestartSafeBackupCommand` 在备份失败后仍尝试启动，随后处理退出码。`restoreVolume` 对已被任意容器使用的 volume 中止；无人使用的已有卷会移除后恢复。|tar 不是数据库逻辑一致性备份；turnOff=false 对写入中数据的快照一致性未证明。S3 上传成功不等于恢复演练成功；未验证跨节点本地卷问题。|数据库专用 dump/restore 与文件卷归档分开。停服窗口清楚展示；备份有 checksum/manifest，恢复到新卷做演练并验证，再切换；保留旧卷以便恢复。|

### 关键函数及永久源码链接

1. [getBuildComposeCommand / createCommand，builders/compose.ts L20-L76、L125-L149](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/utils/builders/compose.ts#L125-L149)
2. [deployCompose，services/compose.ts L228-L368](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/services/compose.ts#L228-L368)
3. [InMemoryQueue.runJob / FIFO scheduler，in-memory-queue.ts L221-L260](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/apps/dokploy/server/queues/in-memory-queue.ts#L221-L260)
   - [自托管队列选择与 killDockerBuild，queueSetup.ts L68-L148](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/apps/dokploy/server/queues/queueSetup.ts#L68-L148)
   - [redeploy 入队，compose router L466-L502](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/apps/dokploy/server/api/routers/compose.ts#L466-L502)
   - [cancelDeployment cloud 条件，compose router L1058-L1108](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/apps/dokploy/server/api/routers/compose.ts#L1058-L1108)
   - [initCancelDeployments L10-L78](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/utils/startup/cancel-deployments.ts#L10-L78)
4. [setupDockerContainerLogsWebSocketServer，docker-container-logs.ts L45-L181](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/apps/dokploy/server/wss/docker-container-logs.ts#L45-L181)
5. [createRollback L34-L105；rollbackApplication L202-L340](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/services/rollbacks.ts#L202-L340)
6. [createRestartSafeBackupCommand / backupVolume，backup.ts L19-L211](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/utils/volume-backups/backup.ts#L19-L211)
   - [restoreVolume，restore.ts L11-L127](https://github.com/Dokploy/dokploy/blob/931f5c133552babdb53e687c41a54c43b9447012/packages/server/src/utils/volume-backups/restore.ts#L11-L127)

### 建议验收（这是 Power 设计建议，不是声称竞品已经验证）

- 两个不同应用可排队/并行，同一应用的两次发布不会踩同一工作目录；取消 A 不影响 B。
- 重启 Power/断开 SSH 后不会重复发布；任务回到原聊天，显示已恢复追踪或需要处理的准确原因。
- 示例 web+Postgres Compose 从导入、构建、预览到正式发布完整贯通；应用启动失败不能显示上线成功。
- 回滚至上一 immutable 镜像并恢复对应配置；现有数据库数据不被偷偷回退/清空，schema 不兼容明确阻止自动回滚。
- 备份故障和上传故障都不会让服务永久停机；备份能恢复到新卷，并验证文件 hash/数据库查询。
- 日志断线重连不丢关键错误，不重复刷屏，不泄漏 env secrets；关闭日志视图后不存在孤立 tail 进程。

范围结论：Compose/Stack 命令路径、公开核心自托管排队与取消边界、日志、application 回滚、卷备份恢复均已静态定位；云托管执行完整性、企业授权实现、多节点实测、全量安全审计均未做。不能据此承诺“任何项目零错误自动部署”。
