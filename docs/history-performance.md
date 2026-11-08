# 历史聊天卡顿修复（2026-10-15）

打开 853 条事件的 DryRunCS 历史聊天时，旧界面逐条插入 DOM 并读取 scrollHeight，反复强制布局。运行中的聊天每次轮询也会全部重画；切回相同聊天时，旧轮询和原发送流可能同时更新界面。

修复：历史批量渲染后只滚动一次；轮询只追加新事件；用 chatView 版本阻止已离开视图的请求和发送流继续更新。

同一份历史、同机隔离 Electron 窗口实测：20,615 ms → 563 ms。此为一次前后对照，不代表所有机器的性能保证。

验证：`node --test ui-performance.test.mjs unread.test.mjs`，5 项通过；UI 脚本解析、git diff 空白检查通过。真实网页打开长历史并切回本轮 Himeno 聊天，无前端错误日志。桌面 Power 已重新打开，后台推广任务未重启。

修改前备份：`/Users/lucasfeng/.power/backups/ui-freeze-2026-10-15T08-48-14-688Z/`，包含 ui.html 和 unread.test.mjs。恢复这两份到项目同名文件再重新打开 Power 即可；聊天、账号、线上网站未改动。
