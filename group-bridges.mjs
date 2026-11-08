import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, randomBytes, createHash } from 'node:crypto';

const FIELDS = { telegram: ['botToken'], discord: ['botToken'], feishu: ['appId', 'appSecret'], wecom: ['botId', 'secret'] };
const MAX_AGE = 5 * 60_000;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const keyFor = (id) => createHash('sha256').update(String(id)).digest('hex');
const cleanId = (v) => typeof v === 'string' && /^[\w.:-]{1,200}$/.test(v);

// One process owns this file. ponytail: synchronous atomic snapshots suit a personal host;
// use a transactional store before sharing this home between multiple server processes.
export function createGroupBridges({ home, onMessage, roomExists, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, now = Date.now }) {
  const file = join(home, 'group-bridges.json');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  let data = { version: 1, bridges: [] }, closed = false;
  try { data = JSON.parse(readFileSync(file, 'utf8')); chmodSync(file, 0o600); }
  catch (error) { if (error.code !== 'ENOENT') throw fail('群桥配置无法读取，已停止接入', 500); }
  if (data.version !== 1 || !Array.isArray(data.bridges)) throw fail('群桥配置版本无效', 500);
  const workers = new Map();
  // An unconfirmed bot token stays in memory only; closing/restarting discards it.
  let telegramPair = null, telegramPairStarting = false, telegramPairEpoch = 0;
  let feishuPair = null, feishuPairStarting = false, feishuPairEpoch = 0;
  function persist() {
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
    renameSync(temp, file);
  }
  function publicRow(b) {
    const { id, platform, roomId, chatId, allowedSenders, enabled, state } = b;
    return { id, platform, roomId, chatId, allowedSenders: [...allowedSenders], enabled,
      hasCredentials: FIELDS[platform]?.every((f) => !!b.credentials[f]) ?? false,
      status: !enabled ? 'disabled' : workers.get(id)?.ready ? 'connected' : 'connecting',
      lastError: state.lastError || '', lastMessageError: state.lastMessageError || '',
      lastMessageErrorAt: state.lastMessageErrorAt || null, lastMessageErrorExternalId: state.lastMessageErrorExternalId || null,
      lastReceivedAt: state.lastReceivedAt || null, lastReplyAt: state.lastReplyAt || null };
  }
  function get(id) { const b = data.bridges.find((v) => v.id === id); if (!b) throw fail('群桥不存在', 404); return b; }
  function validate(b) {
    if (!Object.hasOwn(FIELDS, b.platform)) throw fail('不支持此平台；个人微信不受支持');
    if (!cleanId(b.id) || !cleanId(b.roomId) || !cleanId(b.chatId)) throw fail('请填写有效的桥、房间和群 ID');
    if (!roomExists(b.roomId)) throw fail('目标房间不存在');
    if (!Array.isArray(b.allowedSenders) || !b.allowedSenders.length || b.allowedSenders.length > 100 || !b.allowedSenders.every(cleanId)) throw fail('必须设置非空发送者 ID 白名单');
    if (!FIELDS[b.platform].every((f) => typeof b.credentials[f] === 'string' && b.credentials[f].length > 0 && b.credentials[f].length <= 1024 && !/[\r\n]/.test(b.credentials[f]))) throw fail('平台凭据未填写完整');
    if (b.platform === 'telegram' && (!/^-?[1-9]\d*$/.test(b.chatId) || !/^\d+:[A-Za-z0-9_-]+$/.test(b.credentials.botToken)
      || (!b.chatId.startsWith('-') && (b.allowedSenders.length !== 1 || b.allowedSenders[0] !== b.chatId)))) throw fail('Telegram 聊天 ID、用户白名单或 botToken 格式无效');
    if (b.platform === 'discord' && !/^\d+$/.test(b.chatId)) throw fail('Discord 频道 ID 格式无效');
    if (b.platform === 'feishu' && !/^oc_[\w-]+$/.test(b.chatId)) throw fail('飞书 chat_id 格式无效');
    if (b.platform === 'wecom' && !WebSocketImpl) throw fail('当前 Node 环境缺少 WebSocket 支持');
    if (data.bridges.some((other) => other !== b && other.id !== b.id && other.platform === b.platform && (b.platform === 'telegram' ? other.credentials.botToken === b.credentials.botToken : other.chatId === b.chatId))) throw fail('该机器人或群已绑定其他群桥');
  }
  function active(b, w) { return !closed && b.enabled && workers.get(b.id) === w && !w.stopped; }
  function stop(id) {
    const w = workers.get(id); if (!w) return;
    w.stopped = true; clearTimeout(w.timer); clearTimeout(w.connectTimer); clearInterval(w.heartbeat); w.abort.abort();
    for (const pending of w.pending.values()) pending.reject(fail('连接已关闭，发送状态不确定', 502));
    w.pending.clear(); try { w.ws?.close(); } catch {}
    workers.delete(id);
  }
  function schedule(b, w, delay) {
    if (active(b, w)) { w.timer = setTimeout(() => run(b, w), delay); w.timer.unref?.(); }
  }
  async function request(b, w, url, options = {}) {
    if (!active(b, w)) throw fail('群桥已停用', 409);
    if (b.state.retryAt > now()) throw Object.assign(fail('平台限流，请稍后重试', 429), { retryMs: b.state.retryAt - now() });
    let response, json;
    try {
      response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.any([w.abort.signal, AbortSignal.timeout(35_000)]) });
      json = await response.json();
    } catch { throw fail('平台网络请求失败或超时', 502); }
    const bad = !response.ok || json?.ok === false || (b.platform === 'feishu' && json?.code !== 0);
    if (bad) {
      const limited = response.status === 429 || json?.error_code === 429 || json?.code === 99991400;
      if (limited) {
        const retryMs = Math.max(5000, Math.min(3600_000, Number(json?.parameters?.retry_after ?? json?.retry_after ?? response.headers?.get('retry-after') ?? 5) * 1000 || 5000));
        b.state.retryAt = now() + retryMs; persist();
        throw Object.assign(fail('平台限流，请稍后重试', 429), { retryMs });
      }
      if (b.platform === 'feishu') w.token = null;
      throw fail('平台拒绝请求，请检查凭据、权限和群 ID', 502);
    }
    return json;
  }
  const post = (body, headers = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const tg = (b, method) => `https://api.telegram.org/bot${b.credentials.botToken}/${method}`;
  async function telegramSetupRequest(token, method, body) {
    let response, result;
    try {
      response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { ...post(body || {}), redirect: 'error', signal: AbortSignal.timeout(12_000) });
      result = await response.json();
    } catch { throw fail('Telegram 连接失败或超时，请稍后重试', 502); }
    if (!response.ok || result?.ok !== true) {
      if (response.status === 409 || result?.error_code === 409) throw fail('机器人正在被其他进程读取；请使用 Power 专用机器人，避免与旧版 Telegram 控制共用', 409);
      if (response.status === 429 || result?.error_code === 429) throw fail('Telegram 暂时限流，请稍后重试', 429);
      throw fail('Telegram 拒绝请求，请检查 Bot Token 和机器人状态', 502);
    }
    return result.result;
  }
  function telegramPairPublic() {
    const p = telegramPair;
    if (!p || p.expiresAt <= now()) { telegramPair = null; return { active: false }; }
    return { active: true, roomId: p.roomId, code: p.code, username: p.username, expiresAt: p.expiresAt, candidate: p.candidate ? { ...p.candidate } : null };
  }
  async function feishuSetupRequest(url, options = {}) {
    let response, result;
    try {
      response = await fetchImpl(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(12_000) });
      result = await response.json();
    } catch { throw fail('飞书连接失败或超时，请稍后重试', 502); }
    if (!response.ok || result?.code !== 0) throw fail('飞书拒绝请求，请检查应用凭据、机器人和已发布的权限', 502);
    return result;
  }
  function feishuPairPublic() {
    const p = feishuPair;
    if (!p || p.expiresAt <= now()) { feishuPair = null; return { active: false }; }
    return { active: true, roomId: p.roomId, code: p.code, expiresAt: p.expiresAt,
      groups: p.groups.map(({ chatId, name }) => ({ chatId, name })),
      chatId: p.chatId || null, candidate: p.candidate ? { ...p.candidate } : null };
  }
  async function feishuToken(b, w) {
    if (w.token && w.tokenExpires > now()) return w.token;
    const j = await request(b, w, 'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', post({ app_id: b.credentials.appId, app_secret: b.credentials.appSecret }));
    if (!j.tenant_access_token) throw fail('飞书未返回有效访问令牌', 502);
    w.token = j.tenant_access_token; w.tokenExpires = now() + Math.max(0, Number(j.expire || 7200) - 60) * 1000; return w.token;
  }
  async function accept(b, w, event) {
    if (!active(b, w) || !roomExists(b.roomId) || event.bot || String(event.chatId) !== b.chatId || !b.allowedSenders.includes(String(event.senderId))) return;
    if (b.platform === 'telegram' && ((b.chatId.startsWith('-') && !['group', 'supergroup'].includes(event.chatType)) || (!b.chatId.startsWith('-') && event.chatType !== 'private'))) return;
    if (!event.externalId || typeof event.text !== 'string' || !event.text.trim() || event.text.length > 32_000) return;
    if (!Number.isFinite(event.created) || event.created < Math.max(b.state.acceptAfter, now() - MAX_AGE) || event.created > now() + 60_000) return;
    const key = keyFor(event.externalId); if (b.state.seen[key]) return;
    // Reserve before core dispatch: a crash may lose one event, but never execute it twice.
    b.state.seen[key] = { externalId: String(event.externalId), chatId: b.chatId, roomId: b.roomId, senderId: String(event.senderId), at: now() };
    b.state.lastReceivedAt = now(); persist();
    try { await onMessage({ bridgeId: b.id, roomId: b.roomId, externalId: String(event.externalId), chatId: b.chatId, senderId: String(event.senderId), senderName: String(event.senderName || event.senderId).slice(0, 100), text: event.text, created: event.created }); }
    catch (error) {
      const message = error?.status === 409
        ? '房间正忙，群消息未执行；请人工检查后重新发送，不自动重放'
        : '群消息处理失败；请人工检查，为避免重复执行不自动重放';
      b.state.lastMessageError = message; b.state.lastMessageErrorAt = now();
      b.state.lastMessageErrorExternalId = String(event.externalId);
      b.state.seen[key].status = 'failed'; b.state.seen[key].error = message; persist();
    }
  }
  async function poll(b, w) {
    if (b.platform === 'telegram') {
      const j = await request(b, w, tg(b, 'getUpdates'), post({ offset: b.state.cursor ?? -1, timeout: 25, limit: 100, allowed_updates: ['message'] }));
      for (const u of j.result || []) {
        const m = u.message;
        if (m && ['private', 'group', 'supergroup'].includes(m.chat?.type)) await accept(b, w, { externalId: String(m.message_id), chatId: m.chat.id, chatType: m.chat.type, senderId: m.from?.id, senderName: m.from?.first_name, text: m.text, created: Number(m.date) * 1000, bot: m.from?.is_bot !== false || !!m.sender_chat });
        if (!active(b, w)) return;
        b.state.cursor = Math.max(b.state.cursor || 0, Number(u.update_id) + 1); persist();
      }
    } else if (b.platform === 'discord') {
      // Fetch newest-first pages down to the saved boundary; commit only after all pages.
      const floor = BigInt(Math.max(0, Math.floor(Math.max(b.state.acceptAfter, now() - MAX_AGE) - 1420070400000))) << 22n;
      const boundary = String(BigInt(b.state.cursor || 0) > floor ? BigInt(b.state.cursor) : floor);
      let before = '', all = [], reached = false;
      for (let page = 0; page < 20 && !reached; page++) {
        const q = new URLSearchParams({ limit: '100', ...(before ? { before } : { after: boundary }) });
        const items = await request(b, w, `https://discord.com/api/v10/channels/${b.chatId}/messages?${q}`, { headers: { Authorization: `Bot ${b.credentials.botToken}` } });
        if (!Array.isArray(items)) throw fail('Discord 返回格式无效', 502);
        for (const m of items) { if (BigInt(m.id) <= BigInt(boundary)) reached = true; else all.push(m); }
        reached ||= items.length < 100;
        if (items.length) before = items.reduce((a, m) => BigInt(m.id) < BigInt(a) ? m.id : a, items[0].id);
      }
      if (!reached) throw fail('Discord 消息积压超过安全分页上限，暂停本轮读取', 502);
      all.sort((a, z) => BigInt(a.id) < BigInt(z.id) ? -1 : 1);
      for (const m of all) await accept(b, w, { externalId: m.id, chatId: m.channel_id, senderId: m.author?.id, senderName: m.author?.global_name || m.author?.username, text: m.content, created: Date.parse(m.timestamp), bot: !!m.author?.bot || !!m.webhook_id || !m.author?.id });
      if (active(b, w) && all.length) { b.state.cursor = all.at(-1).id; persist(); }
    } else {
      const token = await feishuToken(b, w);
      const start = Math.max(b.state.cursor || b.state.acceptAfter - 2000, now() - MAX_AGE), end = now();
      let pageToken = '', complete = false;
      for (let page = 0; page < 100; page++) {
        const q = new URLSearchParams({ container_id_type: 'chat', container_id: b.chatId, start_time: String(Math.floor(start / 1000)), end_time: String(Math.floor(end / 1000)), sort_type: 'ByCreateTimeAsc', page_size: '50', ...(pageToken ? { page_token: pageToken } : {}) });
        const j = await request(b, w, `https://open.feishu.cn/open-apis/im/v1/messages?${q}`, { headers: { Authorization: `Bearer ${token}` } });
        for (const m of j.data?.items || []) {
          let content; try { content = JSON.parse(m.body?.content || '{}'); } catch { continue; }
          await accept(b, w, { externalId: m.message_id, chatId: m.chat_id, senderId: m.sender?.id, senderName: m.sender?.id, text: m.msg_type === 'text' && !m.deleted ? content.text : null, created: Number(m.create_time), bot: m.sender?.sender_type !== 'user' });
        }
        if (!j.data?.has_more) { complete = true; break; }
        if (!j.data.page_token || j.data.page_token === pageToken) throw fail('飞书分页游标无效', 502);
        pageToken = j.data.page_token;
      }
      if (!complete) throw fail('飞书消息积压超过安全分页上限', 502);
      if (active(b, w)) { b.state.cursor = Math.max(start, end - 2000); persist(); }
    }
  }
  function wsSend(w, cmd, body) {
    return new Promise((resolve, reject) => {
      if (!w.ws || w.ws.readyState !== 1) return reject(fail('企业微信尚未连接', 502));
      const req_id = `${cmd}_${randomUUID()}`;
      const timer = setTimeout(() => { w.pending.delete(req_id); reject(fail('企业微信回执超时，发送状态不确定', 502)); }, 10_000);
      const finish = (fn) => (v) => { clearTimeout(timer); w.pending.delete(req_id); fn(v); };
      w.pending.set(req_id, { resolve: finish(resolve), reject: finish(reject) });
      try { w.ws.send(JSON.stringify({ cmd, headers: { req_id }, ...(body ? { body } : {}) })); }
      catch { w.pending.get(req_id)?.reject(fail('企业微信发送失败，状态不确定', 502)); }
    });
  }
  function connect(b, w) {
    const ws = w.ws = new WebSocketImpl('wss://openws.work.weixin.qq.com');
    w.connectTimer = setTimeout(() => { if (!w.ready) ws.close(); }, 15_000); w.connectTimer.unref?.();
    ws.addEventListener('open', async () => {
      try {
        await wsSend(w, 'aibot_subscribe', { bot_id: b.credentials.botId, secret: b.credentials.secret });
        if (!active(b, w)) return;
        clearTimeout(w.connectTimer); w.ready = true; w.errors = 0; b.state.lastError = ''; persist();
        w.heartbeat = setInterval(() => { wsSend(w, 'ping').catch(() => ws.close()); }, 30_000); w.heartbeat.unref?.();
      } catch { b.state.lastError = '企业微信认证或连接失败'; persist(); ws.close(); }
    });
    ws.addEventListener('message', (event) => {
      let f; try { f = JSON.parse(String(event.data)); } catch { return; }
      const pending = w.pending.get(f.headers?.req_id);
      if (pending && !f.cmd) { f.errcode === 0 ? pending.resolve(f) : pending.reject(fail('企业微信拒绝请求', 502)); return; }
      if (f.cmd === 'aibot_event_callback' && f.body?.event?.eventtype === 'disconnected_event') {
        b.enabled = false; b.state.lastError = '其他客户端已连接此机器人，请确认后重新启用'; persist(); stop(b.id); return;
      }
      if (!w.ready || f.cmd !== 'aibot_msg_callback') return;
      const m = f.body || {};
      // The official protocol identifies human senders by from.userid; group and bot ID must match.
      w.incoming = w.incoming.then(() => accept(b, w, { externalId: m.msgid, chatId: m.chatid, senderId: m.from?.userid, senderName: m.from?.userid, text: m.msgtype === 'text' ? m.text?.content : null, created: m.create_time ? Number(m.create_time) * (Number(m.create_time) < 1e12 ? 1000 : 1) : now(), bot: m.chattype !== 'group' || m.aibotid !== b.credentials.botId || !m.from?.userid || !!m.from?.is_bot || m.from.userid === b.credentials.botId })).catch(() => { b.state.lastError = '企业微信消息处理失败'; persist(); });
    });
    ws.addEventListener('error', () => { b.state.lastError = '企业微信连接错误'; persist(); ws.close(); });
    ws.addEventListener('close', () => {
      clearTimeout(w.connectTimer); clearInterval(w.heartbeat); w.ready = false;
      for (const p of w.pending.values()) p.reject(fail('企业微信连接中断，发送状态不确定', 502));
      schedule(b, w, Math.min(60_000, 5000 * 2 ** Math.min(w.errors++, 4)));
    });
  }
  async function run(b, w) {
    if (!active(b, w)) return;
    if (b.platform === 'wecom') { try { connect(b, w); } catch { b.state.lastError = '企业微信无法建立连接'; persist(); schedule(b, w, 30_000); } return; }
    let delay = b.platform === 'telegram' ? 1000 : 5000;
    try { await poll(b, w); if (active(b, w)) { w.ready = true; w.errors = 0; b.state.lastError = ''; persist(); } }
    catch (e) { if (active(b, w)) { w.ready = false; b.state.lastError = e.status ? e.message : '平台读取失败'; persist(); delay = Math.max(e.retryMs || 0, Math.min(60_000, 5000 * 2 ** Math.min(w.errors++, 4))); } }
    schedule(b, w, delay);
  }
  function start(b) {
    if (closed) return; stop(b.id);
    const w = { abort: new AbortController(), stopped: false, ready: false, errors: 0, pending: new Map(), incoming: Promise.resolve() };
    workers.set(b.id, w); schedule(b, w, 0);
  }
  for (const b of data.bridges) {
    if (b.enabled) { try { validate(b); start(b); } catch { b.enabled = false; b.state.lastError = '配置或目标房间无效，请重新保存'; } }
  }
  return {
    list: () => data.bridges.map(publicRow),
    async beginTelegramPair({ roomId, botToken }) {
      if (closed) throw fail('群桥已关闭', 409);
      if (!cleanId(roomId) || !roomExists(roomId)) throw fail('请先选择一个有效的 Power 群聊');
      if (telegramPairStarting || telegramPairPublic().active) throw fail('已有进行中的 Telegram 配对；先完成或取消', 409);
      if (typeof botToken !== 'string' || !/^\d+:[A-Za-z0-9_-]+$/.test(botToken)) throw fail('Bot Token 格式无效');
      if (data.bridges.some((b) => b.platform === 'telegram' && b.credentials.botToken === botToken)) throw fail('这个机器人已在 Power 配置，请在下方管理连接', 409);
      telegramPairStarting = true;
      const epoch = telegramPairEpoch;
      try {
        const bot = await telegramSetupRequest(botToken, 'getMe');
        if (bot?.is_bot !== true || !/^[A-Za-z0-9_]{5,32}$/.test(bot.username || '')) throw fail('Telegram 未返回有效的机器人信息', 502);
        const webhook = await telegramSetupRequest(botToken, 'getWebhookInfo');
        if (typeof webhook?.url !== 'string') throw fail('Telegram 未返回有效的 Webhook 状态', 502);
        if (webhook?.url) throw fail('机器人已设置 Webhook，无法使用 Power 的长轮询；请先在原服务解除 Webhook，Power 不会替你删除', 409);
        const history = await telegramSetupRequest(botToken, 'getUpdates', { offset: -1, timeout: 0, limit: 1, allowed_updates: ['message'] });
        if (!Array.isArray(history)) throw fail('Telegram 消息格式无效', 502);
        if (closed || telegramPairEpoch !== epoch) throw fail('Telegram 配对已取消', 409);
        if (data.bridges.some((b) => b.platform === 'telegram' && b.credentials.botToken === botToken)) throw fail('这个机器人已在 Power 配置，请在下方管理连接', 409);
        const code = randomBytes(18).toString('base64url');
        telegramPair = { roomId, botToken, username: bot.username, code, created: now(), expiresAt: now() + 10 * 60_000,
          cursor: Math.max(0, ...history.filter((u) => Number.isSafeInteger(u.update_id)).map((u) => u.update_id + 1)), candidate: null, polling: null };
        return telegramPairPublic();
      } finally { telegramPairStarting = false; }
    },
    async telegramPairStatus() {
      const info = telegramPairPublic(), p = telegramPair;
      if (!info.active || p.candidate) return info;
      if (p.polling) { await p.polling; return telegramPairPublic(); }
      p.polling = (async () => {
        const updates = await telegramSetupRequest(p.botToken, 'getUpdates', { offset: p.cursor, timeout: 0, limit: 100, allowed_updates: ['message'] });
        if (!Array.isArray(updates)) throw fail('Telegram 消息格式无效', 502);
        if (telegramPair !== p) return;
        for (const u of updates) {
          if (!Number.isSafeInteger(u.update_id)) continue;
          p.cursor = Math.max(p.cursor, u.update_id + 1);
          const m = u.message, senderId = String(m?.from?.id ?? ''), chatId = String(m?.chat?.id ?? '');
          const direct = m?.chat?.type === 'private' && senderId === chatId && m.text?.trim() === `/start ${p.code}`;
          const group = ['group', 'supergroup'].includes(m?.chat?.type) &&
            (m.text?.trim() === `/power_pair ${p.code}` || m.text?.trim() === `/power_pair@${p.username} ${p.code}`);
          if (!p.candidate && m?.from?.is_bot === false && !m.sender_chat && (direct || group)
            && Number(m.date) * 1000 >= p.created - 2000 && Number(m.date) * 1000 <= now() + 60_000
            && cleanId(senderId) && cleanId(chatId)) {
            p.candidate = { id: String(u.update_id), chatId, chatType: m.chat.type, chatTitle: String(m.chat.title || m.chat.first_name || '').slice(0, 100),
              senderId, senderName: String([m.from.first_name, m.from.last_name].filter(Boolean).join(' ') || m.from.username || '').slice(0, 100) };
          }
        }
      })();
      try { await p.polling; } finally { p.polling = null; }
      return telegramPairPublic();
    },
    confirmTelegramPair({ candidateId }) {
      const info = telegramPairPublic(), p = telegramPair;
      if (!info.active || !p.candidate || p.candidate.id !== String(candidateId)) throw fail('配对候选已变化或过期，请重新检查', 409);
      if (!roomExists(p.roomId)) throw fail('目标 Power 群聊不存在', 404);
      const row = this.save({ platform: 'telegram', roomId: p.roomId, chatId: p.candidate.chatId,
        allowedSenders: [p.candidate.senderId], credentials: { botToken: p.botToken } });
      telegramPair = null;
      return row;
    },
    cancelTelegramPair() { telegramPairEpoch++; telegramPair = null; return { active: false }; },
    async beginFeishuPair({ roomId, appId, appSecret }) {
      if (closed) throw fail('群桥已关闭', 409);
      if (!cleanId(roomId) || !roomExists(roomId)) throw fail('请先选择一个有效的 Power 群聊');
      if (feishuPairStarting || feishuPairPublic().active) throw fail('已有进行中的飞书配对；先完成或取消', 409);
      if (typeof appId !== 'string' || !/^cli_[\w-]{4,100}$/.test(appId) || typeof appSecret !== 'string' || !appSecret || appSecret.length > 1024 || /[\r\n]/.test(appSecret)) throw fail('飞书 App ID 或 App Secret 格式无效');
      feishuPairStarting = true;
      const epoch = feishuPairEpoch;
      try {
        const auth = await feishuSetupRequest('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', post({ app_id: appId, app_secret: appSecret }));
        if (typeof auth.tenant_access_token !== 'string' || !auth.tenant_access_token) throw fail('飞书未返回有效访问令牌', 502);
        const groups = [], seen = new Set();
        let pageToken = '';
        for (let page = 0; page < 10; page++) {
          const q = new URLSearchParams({ page_size: '50', ...(pageToken ? { page_token: pageToken } : {}) });
          const result = await feishuSetupRequest(`https://open.feishu.cn/open-apis/im/v1/chats?${q}`, { headers: { Authorization: `Bearer ${auth.tenant_access_token}` } });
          if (!Array.isArray(result.data?.items)) throw fail('飞书返回的群列表格式无效', 502);
          for (const item of result.data.items) if (/^oc_[\w-]+$/.test(item.chat_id || '') && !seen.has(item.chat_id)) {
            seen.add(item.chat_id); groups.push({ chatId: item.chat_id, name: String(item.name || item.chat_id).slice(0, 100) });
          }
          if (!result.data.has_more) break;
          if (!result.data.page_token || result.data.page_token === pageToken || page === 9) throw fail('飞书群列表过长或分页异常，请减少机器人所在群', 502);
          pageToken = result.data.page_token;
        }
        if (epoch !== feishuPairEpoch || closed) throw fail('飞书配对已取消', 409);
        if (!groups.length) throw fail('没有找到机器人所在群；请先把已发布的应用机器人加入飞书群', 404);
        feishuPair = { roomId, appId, appSecret, token: auth.tenant_access_token, groups,
          code: randomBytes(18).toString('base64url'), created: now(), expiresAt: now() + 10 * 60_000,
          chatId: null, candidate: null, polling: null };
        return feishuPairPublic();
      } finally { feishuPairStarting = false; }
    },
    async feishuPairStatus({ chatId } = {}) {
      const info = feishuPairPublic(), p = feishuPair;
      if (!info.active) return info;
      if (chatId !== undefined) {
        if (!p.groups.some((g) => g.chatId === chatId)) throw fail('只能选择机器人已加入的群', 403);
        if (p.chatId !== chatId) { p.chatId = chatId; p.candidate = null; }
      }
      if (!p.chatId || p.candidate) return feishuPairPublic();
      if (p.polling) { await p.polling; return feishuPairPublic(); }
      p.polling = (async () => {
        let pageToken = '';
        const end = now();
        for (let page = 0; page < 20; page++) {
          const q = new URLSearchParams({ container_id_type: 'chat', container_id: p.chatId,
            start_time: String(Math.floor(p.created / 1000)), end_time: String(Math.ceil(end / 1000)),
            sort_type: 'ByCreateTimeAsc', page_size: '50', ...(pageToken ? { page_token: pageToken } : {}) });
          const result = await feishuSetupRequest(`https://open.feishu.cn/open-apis/im/v1/messages?${q}`, { headers: { Authorization: `Bearer ${p.token}` } });
          if (!Array.isArray(result.data?.items)) throw fail('飞书返回的消息格式无效', 502);
          if (feishuPair !== p) return;
          for (const m of result.data.items) {
            let content; try { content = JSON.parse(m.body?.content || '{}'); } catch { continue; }
            if (m.chat_id === p.chatId && m.sender?.sender_type === 'user' && m.msg_type === 'text'
              && content.text?.trim() === `/power_pair ${p.code}` && Number(m.create_time) >= p.created - 2000
              && cleanId(m.sender.id) && cleanId(m.message_id)) {
              p.candidate = { id: m.message_id, chatId: p.chatId,
                chatTitle: p.groups.find((g) => g.chatId === p.chatId)?.name || p.chatId,
                senderId: m.sender.id }; return;
            }
          }
          if (!result.data.has_more) return;
          if (!result.data.page_token || result.data.page_token === pageToken) throw fail('飞书消息分页游标无效', 502);
          pageToken = result.data.page_token;
        }
        throw fail('飞书群消息过多，配对码未在最近 1000 条中找到，请重新配对', 502);
      })();
      try { await p.polling; } finally { p.polling = null; }
      return feishuPairPublic();
    },
    confirmFeishuPair({ candidateId }) {
      const info = feishuPairPublic(), p = feishuPair;
      if (!info.active || !p.candidate || p.candidate.id !== candidateId) throw fail('配对候选已变化或过期，请重新检查', 409);
      if (!roomExists(p.roomId)) throw fail('目标 Power 群聊不存在', 404);
      const row = this.save({ platform: 'feishu', roomId: p.roomId, chatId: p.candidate.chatId,
        allowedSenders: [p.candidate.senderId], credentials: { appId: p.appId, appSecret: p.appSecret } });
      feishuPair = null;
      return row;
    },
    cancelFeishuPair() { feishuPairEpoch++; feishuPair = null; return { active: false }; },
    save(config) {
      if (closed) throw fail('群桥已关闭', 409);
      if (!Array.isArray(config.allowedSenders)) throw fail('发送者白名单必须是 ID 数组');
      const id = config.id || randomUUID(), old = data.bridges.find((b) => b.id === id), platform = config.platform;
      if (!Object.hasOwn(FIELDS, platform)) throw fail('不支持此平台；个人微信不受支持');
      const credentials = Object.fromEntries(FIELDS[platform].map((f) => [f, config.credentials?.[f] || (old?.platform === platform ? old.credentials[f] : '') || '']));
      const b = { id, platform, roomId: String(config.roomId || ''), chatId: String(config.chatId || ''), allowedSenders: [...new Set(config.allowedSenders || [])], credentials, enabled: false,
        state: old?.platform === platform && old.chatId === String(config.chatId) && JSON.stringify(old.credentials) === JSON.stringify(credentials) ? old.state : { cursor: null, acceptAfter: now(), seen: {}, replies: {} } };
      validate(b); stop(id); if (old) data.bridges.splice(data.bridges.indexOf(old), 1, b); else data.bridges.push(b);
      persist(); return publicRow(b);
    },
    enable(id, enabled) {
      if (closed) throw fail('群桥已关闭', 409);
      const b = get(id); if (typeof enabled !== 'boolean') throw fail('enabled 必须为布尔值');
      if (enabled) { validate(b); b.state.acceptAfter = now(); b.state.lastError = ''; }
      b.enabled = enabled; persist(); enabled ? start(b) : stop(id); return publicRow(b);
    },
    remove(id) { get(id); stop(id); data.bridges = data.bridges.filter((b) => b.id !== id); persist(); return { ok: true }; },
    async notifyTelegram({ bridgeId, requestId, text }) {
      const b = get(bridgeId);
      if (b.platform !== 'telegram') throw fail('目标不是 Telegram 连接', 403);
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(requestId)) throw fail('通知标识无效');
      if (typeof text !== 'string' || !text.trim()) throw fail('通知内容不能为空');
      b.state.notifications ??= {};
      const key = keyFor(requestId);
      if (b.state.notifications[key]) return { ...b.state.notifications[key], duplicate: true };
      const w = workers.get(bridgeId);
      if (!w || !active(b, w) || !roomExists(b.roomId)) throw fail('Telegram 连接未启用或目标房间不存在', 403);
      if (b.state.retryAt > now() || b.state.nextSendAt > now()) throw fail('发送过于频繁，请稍后重试', 429);
      const chars = Array.from(text), content = chars.slice(0, 1000).join('') + (chars.length > 1000 ? '\n（内容过长，完整结果请在 Power 查看）' : '');
      b.state.notifications[key] = { status: 'uncertain', at: now() }; b.state.nextSendAt = now() + 3000; persist();
      try {
        const response = await request(b, w, tg(b, 'sendMessage'), post({ chat_id: b.chatId, text: content, link_preview_options: { is_disabled: true } }));
        if (response?.ok !== true || !response.result?.message_id) throw fail('Telegram 未确认通知送达', 502);
        b.state.notifications[key].status = 'sent'; b.state.lastReplyAt = now(); persist();
      } catch { b.state.lastError = 'Telegram 通知发送失败或状态不确定；不会自动重发'; persist(); }
      return { ...b.state.notifications[key] };
    },
    async reply({ bridgeId, externalId, chatId, text }) {
      const b = get(bridgeId), w = workers.get(bridgeId), key = keyFor(externalId);
      if (!w || !active(b, w) || String(chatId) !== b.chatId || !b.state.seen[key] || b.state.seen[key].chatId !== b.chatId || b.state.seen[key].roomId !== b.roomId || !b.allowedSenders.includes(b.state.seen[key].senderId) || !roomExists(b.roomId)) throw fail('回复必须对应当前已授权的群消息', 403);
      if (b.state.replies[key]) return { ...b.state.replies[key], duplicate: true };
      if (typeof text !== 'string' || !text.trim()) throw fail('回复不能为空');
      if (b.state.retryAt > now() || b.state.nextSendAt > now()) throw fail('发送过于频繁，请稍后重试', 429);
      // One bounded message: avoid partial multipart sends and restart duplication.
      const content = Array.from(text).slice(0, 1000).join('') + (Array.from(text).length > 1000 ? '\n（内容过长，完整结果请在 Power 查看）' : '');
      b.state.replies[key] = { status: 'uncertain', at: now() }; b.state.nextSendAt = now() + 3000; persist();
      try {
        if (b.platform === 'telegram') await request(b, w, tg(b, 'sendMessage'), post({ chat_id: b.chatId, text: content, link_preview_options: { is_disabled: true } }));
        if (b.platform === 'discord') await request(b, w, `https://discord.com/api/v10/channels/${b.chatId}/messages`, post({ content, allowed_mentions: { parse: [] } }, { Authorization: `Bot ${b.credentials.botToken}` }));
        if (b.platform === 'feishu') { const token = await feishuToken(b, w); await request(b, w, 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id', post({ receive_id: b.chatId, msg_type: 'text', content: JSON.stringify({ text: content }), uuid: randomUUID() }, { Authorization: `Bearer ${token}` })); }
        if (b.platform === 'wecom') { if (!w.ready) throw fail('企业微信尚未认证', 502); await wsSend(w, 'aibot_send_msg', { chatid: b.chatId, msgtype: 'markdown', markdown: { content } }); }
        b.state.replies[key].status = 'sent'; b.state.lastReplyAt = now(); persist();
      } catch { b.state.lastError = '回复发送失败或状态不确定；不会自动重发'; persist(); }
      return { ...b.state.replies[key] };
    },
    async close() { closed = true; telegramPairEpoch++; telegramPair = null; feishuPairEpoch++; feishuPair = null; for (const id of [...workers.keys()]) stop(id); },
  };
}
