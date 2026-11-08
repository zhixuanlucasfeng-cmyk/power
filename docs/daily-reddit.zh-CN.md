# 姬野的每日 Reddit 发布

Power 的原有定时任务负责运行；不需要另一套 Codex 定时任务。电脑需开机联网，Power 后台服务及 Mongher Chrome 的 Playwright 扩展需可用。

这项任务每天迪拜时间 10:00 检查账号、当天社区规则、旧稿及发布记录，为 dryruncs.com 最多发布一篇有实际核验的新内容。没有合适目标、限流或无法确认上次提交结果时跳过，不补发、刷屏或重发不确定的提交。

## 授权和去重

`POST /api/schedules` 可由用户配置 `sendPolicy`：Reddit、指定账号、项目域名、时区、每天一篇。Agent 的 `manage_schedule` 工具不能创建或扩大此授权。`confirm_send` 仍然调用，后端按任务来源、账号、社区 URL 和文案中的项目链接核对。授权范围外直接拒绝；其它普通聊天继续原有审批流程。

发送前把日期、完整目标和文案哈希、任务 ID 保存在 schedules.json。每天只授权一个不同的稿件；仅同一任务恢复时可以重新核对相同稿件。它是发送前的保守预留，不代表已发布。实际成功必须检查 Reddit 帖子页面及永久链接，并写入原有 publication-log.csv；浏览器和 Agent 仍需先查页面以避免相同稿件的重复提交。

带发布授权的任务不自动从头重跑；任务运行中或等待登录时，调度器也不会另开一个对话。暂时的页面读取错误由 Agent 有限重试，提交结果不明确时只核查。

## 登录与验证码恢复

`request_user_input(kind="login")` 保留浏览器人工接管。在模型进程退出或等待超过 15 分钟时，问题转成持久等待，写入 `~/.power/pending-logins.json`；不会把等待当成 Agno 交付失败。Power 重启后仍显示这张卡片。

用户点击“已完成，继续”后，Power 交回浏览器控制权，沿用原任务 ID 和同一对话续跑，要求先核对当前标签页及发布记录。取消等待则终止这次续跑。没有任何验证码自动破解逻辑。

完成后的摘要须把实际永久链接放在开头；Power 在同一聊天显示未读标记，并发系统通知。不会凭工具返回成功就声称帖子公开可见、获得流量或通过版主审核。

## 验证与回退

`node --test daily-publish.test.mjs daily-publish-server.test.mjs agno-workflow.test.mjs` 覆盖持久等待、Agno 暂停、重启后恢复、作用域授权、每日预留、避免整段重跑及未读结果。测试使用隔离目录和本地假执行器，不在 Reddit 发测试帖。

2026-10-16 的修改前备份：`~/.power/backups/daily-publish-20261016-185326/`。含被修改的原运行文件及 schedules.json。停止 Power 服务后，可从此处恢复对应源文件和 schedules.json，再启动服务；不要覆盖其它项目修改。关闭定时任务即可停用每日发布，普通聊天审批设置保持不变。

## 连接超时与结果状态（2026-10-17）

Chrome 扩展握手每次调用最多等待 25 秒，任务取消会立即释放等待。同一个 Power 进程内保留原连接请求，连接稍后完成时复用；不因每次重试重复开启连接页。Playwright 的底层握手无法在当前接口中取消，关闭连接器后若它迟到，会立即断开。Power 重启或扩展权限失效后仍可能需要浏览器端确认，不能保证无人值守永久连接。

发布任务只有在同一帖子上通过 `publication-title`、`publication-author`、`publication-body`、`publication-permalink` 四项实际浏览器断言后，才能交付成功。Agent 另须核对发布时间、当天账号历史及日志。失败使用 `finish(outcome="blocked")`，规则不允许等跳过使用 `finish(outcome="skipped")`；这些状态会保留继续入口，不显示“已完成”。

此次修改前备份：`~/.power/backups/browser-publish-20261017-162054/`。恢复前先停止 Power，按需恢复对应源码；不要用旧 schedules.json 或聊天记录覆盖此后新增的发布记录及每日发送预留，以免失去去重依据。
