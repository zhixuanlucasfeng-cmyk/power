# 外部群聊接入

群桥把官方机器人能读取的文本交给 Power 房间，并把该消息的处理结果发回同一个群。实现了 Telegram Bot API、Discord REST、飞书 REST 和企业微信智能机器人 WebSocket 协议。**当前仅用模拟 HTTP/WebSocket 验证，未使用真实凭据做端到端测试；填写凭据后仍需由你验证平台权限与实际收发。**

个人微信不受支持。企业微信智能机器人不等于个人微信号，也不适用于个人微信群；本功能没有 WeChat 登录、个人号协议或非官方扫码方案。企业微信普通群机器人 Webhook 也不提供这里需要的接收通道，不能替代智能机器人长连接。

## 配置与启用

### Telegram：不用手抄聊天 ID

1. 在 Telegram 打开 [@BotFather](https://t.me/BotFather)，发送 `/newbot`；按提示填写名称、以 `bot` 结尾的用户名，取得 Bot Token。一个机器人只用于一个 Power 连接；不要和旧版 Telegram 控制或其他 `getUpdates` 进程共用。Token 只填在 Power 本机设置页，不要发进聊天。
2. 在 Power `/group` 创建并选择目标房间，展开「接入平台与 iPad」→「接入 Telegram」，填 Token，点「验证机器人并生成配对码」。Power 使用官方 `getMe` 核对机器人，并以 `getWebhookInfo` 检查 Webhook。已有 Webhook 时会提示，**不会自动删除**。验证阶段 Token 只保存在运行进程的内存中；关闭/重启后需重新输入。
3. 私聊：点页面生成的 `t.me` 机器人链接，在 Telegram 发送 `/start 配对码`。普通群：先把机器人加入群，再按页面提示发送明确指向它的 `/power_pair@机器人用户名 配对码`。配对码为随机 24 字符，十分钟有效，只用于找出候选聊天与发送人；群里可能显示这条命令。
4. 回到 **Power 本机**核对候选聊天名称、类型和发送人，点「确认绑定这个聊天和用户」。只会绑定该人的稳定 Telegram ID；私聊还要求聊天 ID 与发送人一致。确认后 Token 才以 0600 权限写入本机配置，连接仍处于关闭状态。
5. 在下方检查绑定，再手动「开启连接」，发送无副作用文本验证收发。配对码本身不会执行群聊任务。若候选不对，取消配对并重新生成；不要确认陌生人。

Telegram 的默认隐私模式可能让机器人只读到命令、提及和回复。若要接收普通群文本，可在 BotFather 管理群隐私设置并按 Telegram 要求重新加入群。Power 不会自动修改机器人隐私或群权限。

### 飞书：在本机配对群与本人

1. 到[飞书开放平台](https://open.feishu.cn/app)创建企业自建应用，启用机器人能力。按官方文档开通[机器人所在群列表](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/chat/list)、[读取群历史消息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/list)和[机器人发送消息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)所需权限；读取群历史还需要 `im:message.group_msg`。发布应用、取得管理员授权，并将应用机器人加入目标群。
2. 在 Power `/group` 创建或选择房间，展开「接入平台与 iPad」→「接入飞书」，在这台电脑输入 App ID 和 App Secret。Power 会读取机器人所在群列表；配对前凭据只在本机进程内存中，取消或重启即丢弃。不要将 Secret 发进群聊或本对话。
3. 选择目标群，在该群发页面显示的 `/power_pair 配对码`。点「检查飞书消息」核对候选群名与发送人，再点「确认绑定」。Power 自动记录群 ID 与该发送人的稳定 ID，连接默认关闭；确认后才将凭据写入本机 0600 配置。
4. 在下方手动开启连接，发无副作用文本验证收发。只有已绑定群中已确认发送者的文本会进入这个 Power 房间；群里其他人的消息不会触发任务。若群或发送人不对，取消配对重新开始。

这一实现每 5 秒轮询群历史，不要求公网回调或端口转发。应用若缺少读取群列表或群历史权限，配对会显示失败；Power 不会跳过权限检查或转用个人微信协议。

其他平台或高级手动配置：

1. 在 Power 创建目标房间。
2. 按平台准备官方机器人及群 ID，取得允许发送命令的用户 ID。使用稳定 ID，不能使用可更改的昵称。
3. 保存平台、房间、群 ID、发送者白名单和凭据。每次保存都会停用该桥；留空已有凭据字段可保留原值。
4. 确认群和名单无误后，点击主机上的启用按钮。机器人只接受该群中名单内的非机器人文本。
5. 在群中发送一条无副作用的测试文本，检查 Power 房间收件和群内回复。停止接入时点击停用；删除会一并清除这个桥的本地凭据、游标和幂等日志。

一组 Telegram botToken 只能绑定一个桥，不能与 Power 原有 Telegram 手机控制或其他 getUpdates 进程共用机器人。其他平台每个群只能绑定一个同平台桥。不要让两个 Power 进程同时使用同一个 `home`。

| 平台 | platform | credentials | chatId | allowedSenders |
| --- | --- | --- | --- | --- |
| Telegram | `telegram` | `botToken` | 负数群 ID `-100…`，或私聊用户 ID | 数字用户 ID 的字符串；私聊必须等于聊天 ID |
| Discord | `discord` | `botToken` | 服务器文字频道 ID | 用户 snowflake ID 的字符串 |
| 飞书 | `feishu` | `appId`、`appSecret` | `oc_…` 群 ID | 历史消息响应中 `sender.id` 的值 |
| 企业微信 | `wecom` | `botId`、`secret` | 智能机器人回调中的 `chatid` | 企业成员 `userid` |

所有 `allowedSenders` 都是非空字符串数组，例如 `["123456"]`。不支持自定义 API URL、代理目标、私有部署地址或外部消息提供的 `response_url`。请求只访问固定官方域名，不跟随 HTTP 重定向。

## 各平台要求

**Telegram**：通过 BotFather 创建机器人并加到目标群或私聊。机器人隐私模式决定能看到哪些群消息；默认模式一般仅提供命令、提及或回复，若需普通群文本，应按官方说明调整隐私模式及群权限。此实现使用 `getUpdates` 长轮询（25 秒），只读 `message`；已有 Webhook 会阻止长轮询，需由你在官方配置中处理，本模块不会擅自删除它。发送使用 `sendMessage`，关闭链接预览；匿名管理员及代表群发言的 `sender_chat` 不按用户名单接收。

**Discord**：创建 Bot 并邀请到服务器，授予目标文字频道 View Channel、Read Message History 和 Send Messages。按 Discord 的应用要求启用/获批 Message Content Intent，否则普通消息 `content` 可能为空。开启开发者模式可复制频道与用户 ID。实现每 5 秒使用 REST 拉取频道历史，按消息 ID 增量去重；没有 Gateway 实时订阅，通常有轮询延迟。排除 bot 与 Webhook 消息，发消息的 `allowed_mentions.parse` 为空，避免机器人回复触发批量提及。每轮最多 2000 条，超过上限会显示错误；本模块不是大流量频道采集器。

**飞书**：使用企业自建应用，启用机器人能力并加入目标群；授予群列表、历史消息读取和机器人发消息权限，发布并由租户授权。使用 `tenant_access_token/internal` 取得短期令牌，在内存缓存并提前续期。实现每 5 秒请求群历史，固定时间窗口、`ByCreateTimeAsc` 升序、每页 50 条；同一窗口遍历所有分页后推进游标，重叠两秒并以 message_id 去重。仅接收 `sender_type=user` 的文本；普通群话题内的非根消息不在此历史接口范围内。**这是历史接口轮询，不是飞书实时 WebSocket**。不支持国际版 Lark 域名。

**企业微信**：创建支持 API 长连接模式的智能机器人，取得 Bot ID 和 Secret 并加入指定企业微信群。连接固定 `wss://openws.work.weixin.qq.com`，通过 `aibot_subscribe` 认证；30 秒心跳，断线退避重连。只处理 `aibot_msg_callback` 的群文本，检查 `aibotid`、`chatid` 和 `from.userid`。回复用 `aibot_send_msg` 向原群发送 Markdown，等待服务器 ACK；没有依赖短时 response_url。收到另一个客户端抢占连接通知时停用，避免争抢。协议没有历史拉取；回调若没有可选 create_time，就按接收时间标记。

## 防重放与发送语义

- 首次启用仅接收启用时间之后的消息。Telegram 首次请求使用末尾偏移，放弃历史队列。已有游标在重启后继续，但超过五分钟的旧消息忽略。手动重新启用重新设定接收时间下限。
- 每个桥持久保存平台游标、接收去重记录和回复状态；先持久记录收到的消息，再交给房间执行。选择“最多执行一次”：极端情况下进程在落盘后、交付前崩溃会丢一条消息，不会自动重放潜在有副作用的命令。
- 房间忙或消息处理失败时，去重记录保留失败状态；`list()` 的 `lastMessageError`、`lastMessageErrorAt` 和 `lastMessageErrorExternalId` 持续展示最近一次处理失败。后续成功轮询、重连和启用不会清除它。该状态与网络连接错误 `lastError` 分开，需人工检查后决定是否重新发送；不会自动盲重放。
- 回复必须关联该桥已接受的 externalId 和原群 ID。发送前持久记为 `uncertain`，得到成功响应/ACK 后改为 `sent`。网络失败、超时、进程崩溃或平台拒绝都不会自动补发；相同 externalId 再调用只返回已保存状态。`uncertain` 不代表已发送，也不代表确定未发送，应先人工检查群记录。
- 一个回复最多 1000 个 Unicode 字符，过长则附截断提示，完整内容留在 Power。每桥发送间隔至少三秒；不分段、不自动续发。
- 编码控制台可为单个任务显式选择一个**已启用的 Telegram 连接**接收完成通知。通知固定发往该连接已确认绑定的聊天，调用方不能提供新的聊天 ID。每个任务的通知使用固定 `requestId`，发送前在 0600 配置中持久登记；若超时或失败，显示 `uncertain`，重启和重复请求都不会自动补发。
- HTTP 429 使用 Retry-After 退避（5 秒至 1 小时），读取失败指数退避；所有错误文本不包含平台响应体、令牌或含令牌 URL。
- 数据存于 `home/group-bridges.json`，以 0600 临时文件加原子重命名保存。`list()` 从不返回凭据或原始状态；凭据以本机文件形式保存，未声称加密。此文件包含聊天标识与审计记录，应与 Power 私人数据一同保护。
- 去重和发送日志目前不自动裁剪，适合个人主机；要长时间运营高流量群，应先加事务存储与明确的归档保留策略。

## 开发接口与验证

`createGroupBridges({home, onMessage, roomExists, fetchImpl, WebSocketImpl, now})` 返回 `list()`、`save(config)`、`enable(id, boolean)`、`remove(id)`、`reply({bridgeId, externalId, chatId, text})`、`notifyTelegram({bridgeId,requestId,text})`、`close()`，及 Telegram 引导 `beginTelegramPair({roomId,botToken})`、`telegramPairStatus()`、`confirmTelegramPair({candidateId})`、`cancelTelegramPair()`；飞书引导 `beginFeishuPair({roomId,appId,appSecret})`、`feishuPairStatus({chatId})`、`confirmFeishuPair({candidateId})`、`cancelFeishuPair()`。`begin`、`status`、`reply`、`notifyTelegram` 和 `close` 异步；确认与取消同步。`onMessage` 收到 `{bridgeId, roomId, externalId, chatId, senderId, senderName, text, created}`；`created` 为毫秒时间戳。`roomExists` 是同步查询。

`reply()` 成功返回 `{status:"sent",at}`；已尝试但失败/未知返回 `{status:"uncertain",at}`；重复调用额外返回 `duplicate:true`。未授权、停用、无效参数或发送前限流会抛错误，不开始发送。宿主不得把 `uncertain` 标成成功。

运行：`node --test group-bridges.test.mjs`。覆盖群/发送者/机器人过滤、过期消息、游标、重启去重、密钥不回传、0600、HTTP 限流、发送失败不重试、飞书分页和企微认证/ACK；所有网络和 WebSocket 均为注入的本地假传输。

## 官方参考

- [Telegram getUpdates](https://core.telegram.org/bots/api#getupdates)、[sendMessage](https://core.telegram.org/bots/api#sendmessage)、[群隐私模式](https://core.telegram.org/bots/features#privacy-mode)
- [Discord Message Resource](https://docs.discord.com/developers/resources/message)、[Message Content Intent](https://docs.discord.com/developers/events/gateway#message-content-intent)、[Rate Limits](https://docs.discord.com/developers/topics/rate-limits)
- [飞书获取历史消息](https://open.feishu.cn/document/server-docs/im-v1/message/list)、[发送消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)、[自建应用 tenant_access_token](https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal)
- [企业微信官方 Node SDK 与协议说明](https://github.com/WecomTeam/aibot-node-sdk)、[长连接实现](https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/ws.ts)、[官方消息结构](https://github.com/WecomTeam/aibot-node-sdk/blob/main/src/types/message.ts)
