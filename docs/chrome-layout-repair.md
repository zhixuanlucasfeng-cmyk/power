# Chrome 账号连接与布局修复

- 保留现有主题、角色和聊天数据。新增始终可见的“切换 Agent”选择器，复用原有切换逻辑。
- 窄窗口打开浏览器时，聊天和浏览器上下排列；角色选择、输入框仍可用。宽窗口维持角色栏、聊天、浏览器三栏。
- Chrome 连接支持明确指定配置目录，并在服务重启、来源切换后保留。此机选择 `Profile 4`，Chrome 元数据名称为 `Mongher`，通过已有官方 Playwright 扩展连接；不复制 cookies，不关闭证书校验。
- 修复自定义浏览器上下文中“新建标签并导航”报 `checkUrlAndNavigate` 的问题：在同一队列操作中先创建注册页面，再导航。

修改前文件备份：`~/.power/backups/chrome-layout-20261015-115508/`，包含 ui.html、browser.mjs、chrome-connection.mjs 和此前浏览器配置。

验证：原生 Electron 新建标签并导航测试通过；Chrome 配置保存、切换保留及路径校验测试通过；在实际 Power UI 中切换到 Asa 再回 Himeno，检查窄窗口和 1440×900 布局。

Chrome 模式不再因后台连接状态或 Agent 浏览事件自动展开右侧缩略预览。用户主动点击浏览器按钮仍可查看；完成时显示真正的 Chrome 页面。

真实 Power Agent 验收聊天 `483b3e16-6fd2-44b4-8520-c88aeef70791`：Mongher / Profile 4 使用已有 Reddit 登录，在同一个标签页搜索 AI agents、阅读 How to create an Ai agent? 并返回结果。5 项实际 DOM 检查通过；无发布、评论、投票或账号设置修改。
