# Power Agent Teams Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 原生团队会话、依赖任务和可靠消息，使用现有角色登录并支持回退。
**Architecture:** 一个团队状态存储管理成员/任务/消息；已有 jobs 作为唯一执行队列。团队成员每轮复用会话及 worktree，Power 后端负责身份和结果验证。
**Tech Stack:** Node.js、现有 MCP schemas、原生浏览器 DOM、node:test，无新依赖。
**Spec:** docs/superpowers/specs/2026-10-18-agent-teams-design.md（用户已于 2026-10-18 批准）

## Global Constraints
- 一名队长，最多三名队员；全局执行并发仍为 3。
- 沿用现有角色、模型登录、Agno 开关；不改每日发布任务。
- 工具身份由会话确定；Power 工具白名单不是完整本机权限沙箱。
- 不自动重放不确定的外部写入，不自动合并或推送代码。
- 保存源码备份；回退不覆盖新业务记录。

## Review Focus
- 同一个成员重复入队、多个 API 同时认领：一个执行者。
- 跨团队、冒充身份与未知工具：后端拒绝。
- 崩溃发生在任务入队和结果入库之间：中断待核对，不自动重放。
- 队员仍存活时取消/继续：禁止第二个执行者。
- 界面轮询不能清空输入或重新渲染聊天历史。

### Task 1: 协调与持久化
**Files:** teams.mjs, teams.test.mjs
**Interfaces:** createTeams({home,jobs,characters,onUpdate}) returns list/get/create/action/tick/close; action(teamId,actor,args), actor=user or member id derived by host.
- [x] 测试先写：拒绝跨成员操作，循环和未知依赖、同任务双认领、消息幂等与正确收件人、暂停/重启保留。
- [x] node --test teams.test.mjs，确认缺失实现失败。
- [x] 实现原子 JSON 存储、单服务独占锁、成员持久会话与工作目录绑定、依赖队列、消息和调度；调度复用 jobs.start。
- [x] 相同测试通过，保存检查点。

### Task 2: 执行器与结果门槛
**Files:** jobs.mjs, app.mjs, agent-tools.mjs, power-tools.mjs, task-flow.mjs, teams-server.test.mjs
**Interfaces:** jobs.start 接受 host-only team metadata；复用 childThread/worktree；团队 job 返回 verified/status/checks。工具 team(action,...) 通过 thread 的成员身份访问协调器。
- [x] 集成测试先写：两名成员并行、依赖任务仅成功后运行、普通文字不算完成、工具越权拒绝、停止后不重启。
- [x] 实现团队 job 的 task_result/reviewTask/Agno 与消息续跑；禁止团队成员通过普通聊天绕过队列；登录恢复沿用同一个 job。
- [x] node --test teams.test.mjs teams-server.test.mjs jobs-recovery.test.mjs daily-publish-server.test.mjs 通过。

### Task 3: 界面与真实演示
**Files:** teams-ui.js, ui.html, workbench.js, docs/agent-teams.zh-CN.md
**Interfaces:** /api/teams GET/POST, /api/teams/action POST; window.renderPowerTeams and existing chat open function.
- [x] 增加团队页，角色选择与本机权限说明，任务/消息/暂停/继续/取消/成员会话。
- [x] 定时只更新状态面板；表单保持稳定；验证真实 API 输入和错误显示。
- [x] 全套 node --test --test-concurrency=2；浏览器 UI 检查和当前模型的本地临时仓库团队演示。
- [x] 审阅最终增量，修复发现，校验原项目未变化后复制增量，空闲时重启并打开团队页。

## Execution ledger
- Ruling: 本机工具绑定错误的空仓库，使用显式真实仓库 git worktree，复制当前未提交源码快照；保留现有行为。
- Ruling: 用户已批准设计且要求直接执行，因此不再次请求计划/执行方式确认；本会话实现，最终独立审阅。
- Backup: /Users/lucasfeng/.power/backups/agent-teams-20261018-162143

- Task 1/2: 已执行先失败后通过的协调器和 HTTP 实际执行器测试；完成通知要求真实检查。
- Review: 独立 gpt-6-astra 审阅发现旧 job resume 绕过取消与长输入预算问题，已写回归复现并修复；团队空选择重选也已修复。
- Ruling: 沿用用户已授权的本机安装流程，不推送或合并整个 dirty 分支；仅核对备份基线后复制本次增量。
- Ruling: 实际 Codex 部分角色无法写 worktree Git 元数据，保留既有权限，支持经审查的文件差异交付；不以放宽沙箱解决。
- Ruling: 主机工具白名单并非完整本机沙箱，各 CLI 权限不同；界面明确说明。

- Verification: 全套 node --test --test-concurrency=2：116 tests，108 passed，8 skipped，0 failed（/tmp/power-teams-verified-suite.log）；最后 UI/协调器改动复测16/16及UI4/4。
- Real demo: team 48239458-697f-4ccd-ba87-5954a782904d，asa/santa/quanxi 沿用 Codex 登录与原 Agno 设置；两任务 verified，整合9/9测试，6项真实页面断言，全部completed。
- UI: Chrome 实际展示团队成员/任务/消息，空选择再选同团队正常，轮询后未发送草稿保留。演示使用本地临时Git仓库，不涉及Reddit或线上网站。
- Rollback: 临时副本执行完整恢复脚本，原文件字节恢复一致，新文件移入备份；未在正式服务上回退。
- Ruling: 用户要求打开现有Power而不是推送发布；本次保存工作副本与源备份，未合并已有dirty分支或推送GitHub。
