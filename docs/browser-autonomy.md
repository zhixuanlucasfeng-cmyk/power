# 右侧浏览器自主操作与测试

本轮修复三个断点：本机浏览器仍选中 Chrome 扩展；本地 HTML 被送到不接受 file: 的入口；登录交接结束后没有自动交还控制。

日常浏览和测试使用 Power 自己的内置浏览器，与右侧展示的是同一标签页、同一会话。Chrome 扩展仍可在浏览器来源中显式选择，用于已有 Chrome 登录；不会复制登录 cookies。

Agent 可以调用：

- `browser(open_local, {path})`：检查文件范围，创建单个 HTML 的不可变 HTTP 快照，在新标签页打开。不会公开整个目录，其他文件和相对资源不会被提供；CSP 限制资源与弹窗，浏览器路由限制快照标签只能请求自己的 URL。断开时关闭快照标签，普通网站标签保留。完整网站仍用本机 HTTP 开发服务器。
- 现有 snapshot/click/fill/tabs 操作：在真实页面执行。
- `browser(assert, {selector,text,name})` 或 `{selector,value,name}`：从真实 DOM 检查预期文本或输入值，自动保存通过/失败证据。失败检查必须用同名重跑；文件改变后不能复用旧快照的浏览器检查。记录绑定宿主标签页，即使页面修改 query/hash、切换多个预览也不会丢失关联。并发打开采用单个队列事务。
- 登录/验证码交接：调用 `request_user_input(kind=login)` 后暂停；用户回答完成时自动交还同一浏览器，重新检查登录状态。用户主动点击“手动接管”仍会暂停 Agent。网站拒绝访问会报告失败，保留网站访问控制和对外发布确认。

修改前备份：`~/.power/backups/browser-autonomy-20261015-111904/`。恢复源码与此前浏览器来源设置：

```sh
node ~/.power/backups/browser-autonomy-20261015-111904/restore.mjs
```

验收：真实 Chrome 执行本地 HTML 点击、输入、成功/失败断言、任务交付门禁与登录交接；真实 Electron 内置标签页测试相同操作，核对右侧页面 URL 与 Agent 页面一致。没有把其他浏览器的测试结果冒充为内置浏览器测试。

任务完成时优先显示刚才验证过的原标签页，保留点击与输入后的状态；找不到标签页时再使用文件预览。

验证命令：

```sh
node --test --test-concurrency=1
POWER_TEST_BROWSER=1 POWER_TEST_DESKTOP=1 node --test --test-concurrency=1 browser-autonomy.test.mjs desktop-browser.test.mjs
```

完整回归：77 项，69 通过，8 项环境专项测试跳过；真实 Chrome 与 Electron 专项：3 项全部通过。另有独立代码复审和实际 Power Agent 验收。

实际 Agent 验收聊天：`c22ed031-1def-403c-9b12-3a0647418929`。Himeno / Codex 自行创建页面、点击加一与重置、输入并显示姓名，6 项真实 DOM 断言和 1 项文件检查通过，任务进入 completed，人工交接请求为 0。首次实际验收发现表单限制后，Agent 自行修改示例并重测；Power 预览层另补 allow-forms（仍保留 form-action none）及真实 submit 事件回归，支持阻止默认提交的本地交互。
