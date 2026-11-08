import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createGroupBridges } from './group-bridges.mjs';

const NOW = 1_800_000_000_000;
const ok = (data) => ({ ok: true, status: 200, json: async () => data });
const telegramConfig = { id: 'tg', platform: 'telegram', roomId: 'room', chatId: '-123', allowedSenders: ['7'], credentials: { botToken: '123:secret' } };
const update = (id, patch = {}) => ({ update_id: id, message: { message_id: id, chat: { id: -123, type: 'supergroup' }, from: { id: 7, is_bot: false, first_name: 'User' }, text: 'hi', date: NOW / 1000, ...patch } });
async function until(fn) { for (let n = 0; n < 100; n++) { if (fn()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail('timed out'); }
function setup(t, overrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'power-bridge-'));
  const messages = [], requests = [];
  let updates = [];
  const options = { home, roomExists: (id) => id === 'room', now: () => NOW, onMessage: async (m) => messages.push(m), fetchImpl: async (url, opts) => { requests.push({ url, opts }); return ok({ ok: true, result: url.endsWith('/getUpdates') ? updates : { message_id: 123 } }); }, ...overrides };
  let bridge = createGroupBridges(options);
  t.after(async () => { await bridge.close(); rmSync(home, { recursive: true, force: true }); });
  return { home, messages, requests, options, get bridge() { return bridge; }, updates: (v) => { updates = v; }, restart: async () => { await bridge.close(); bridge = createGroupBridges(options); return bridge; } };
}

test('configuration requires room/group/user allowlist, stores 0600 and never reveals secrets', async (t) => {
  const s = setup(t);
  assert.throws(() => s.bridge.save({ ...telegramConfig, allowedSenders: [] }), /白名单/);
  assert.throws(() => s.bridge.save({ ...telegramConfig, allowedSenders: '7' }), /数组/);
  assert.throws(() => s.bridge.save({ ...telegramConfig, roomId: 'missing' }), /房间不存在/);
  assert.throws(() => s.bridge.save({ ...telegramConfig, platform: 'wechat' }), /个人微信/);
  assert.throws(() => s.bridge.save({ ...telegramConfig, credentials: { botToken: 'x/../../localhost' } }), /格式/);
  assert.throws(() => s.bridge.save({ ...telegramConfig, chatId: '7', allowedSenders: ['8'] }), /格式无效/);
  const saved = s.bridge.save(telegramConfig);
  assert.equal(saved.enabled, false); assert.equal(saved.hasCredentials, true);
  assert.equal(s.requests.length, 0);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('secret'));
  assert.equal(statSync(join(s.home, 'group-bridges.json')).mode & 0o777, 0o600);
  s.bridge.enable('tg', true); await until(() => s.requests.length);
  assert.equal(new URL(s.requests[0].url).hostname, 'api.telegram.org');
  assert.equal(s.requests[0].opts.redirect, 'error');
  s.bridge.save({ ...telegramConfig, credentials: {} });
  assert.equal(s.bridge.list()[0].enabled, false);
});

test('Telegram filters group, sender, bot, private, stale messages and persists cursor/dedup across restart', async (t) => {
  const s = setup(t);
  s.updates([update(1), update(2, { chat: { id: -999, type: 'group' } }), update(3, { from: { id: 8, is_bot: false } }), update(4, { from: { id: 7, is_bot: true } }), update(5, { date: NOW / 1000 - 600 }), update(6, { chat: { id: -123, type: 'private' } }), update(7, { sender_chat: { id: -123 } })]);
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true);
  await until(() => s.requests.length && s.bridge.list()[0].status === 'connected');
  assert.equal(s.messages.length, 1); assert.equal(s.messages[0].externalId, '1');
  assert.equal(JSON.parse(readFileSync(join(s.home, 'group-bridges.json'))).bridges[0].state.cursor, 8);
  await s.restart(); await until(() => s.requests.length > 1 && s.bridge.list()[0].status === 'connected');
  assert.equal(JSON.parse(s.requests[1].opts.body).offset, 8); assert.equal(s.messages.length, 1);
});

test('Telegram pairing verifies bot, binds a confirmed private chat, and never persists an unconfirmed token', async (t) => {
  const requests = []; let pairUpdates = [], normalUpdates = [];
  const s = setup(t, { fetchImpl: async (url, opts) => {
    requests.push({ url, opts });
    if (url.endsWith('/getMe')) return ok({ ok: true, result: { is_bot: true, username: 'power_test_bot' } });
    if (url.endsWith('/getWebhookInfo')) return ok({ ok: true, result: { url: '' } });
    if (url.endsWith('/getUpdates')) return ok({ ok: true, result: s.bridge.list().length ? normalUpdates : JSON.parse(opts.body).offset === -1 ? [] : pairUpdates });
    return ok({ ok: true, result: { message_id: 1 } });
  } });
  const begin = await s.bridge.beginTelegramPair({ roomId: 'room', botToken: '123:secret' });
  assert.equal(begin.active, true); assert.match(begin.code, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(s.bridge.list().length, 0);
  assert.throws(() => readFileSync(join(s.home, 'group-bridges.json')), { code: 'ENOENT' });
  pairUpdates = [
    { update_id: 1, message: { chat: { id: 7, type: 'private', first_name: 'Owner' }, from: { id: 7, is_bot: false, first_name: 'Owner' }, text: '/start wrong', date: NOW / 1000 } },
    { update_id: 2, message: { chat: { id: 7, type: 'private', first_name: 'Owner' }, from: { id: 8, is_bot: false, first_name: 'Other' }, text: `/start ${begin.code}`, date: NOW / 1000 } },
    { update_id: 3, message: { chat: { id: 7, type: 'private', first_name: 'Owner' }, from: { id: 7, is_bot: false, first_name: 'Owner' }, text: `/start ${begin.code}`, date: NOW / 1000 } },
  ];
  const status = await s.bridge.telegramPairStatus();
  assert.equal(status.candidate.id, '3'); assert.equal(status.candidate.chatType, 'private');
  assert.ok(!JSON.stringify(status).includes('secret'));
  assert.throws(() => s.bridge.confirmTelegramPair({ candidateId: '2' }), /候选/);
  const row = s.bridge.confirmTelegramPair({ candidateId: status.candidate.id });
  assert.equal(row.enabled, false); assert.equal(row.chatId, '7'); assert.deepEqual(row.allowedSenders, ['7']);
  assert.equal(statSync(join(s.home, 'group-bridges.json')).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('secret'));
  normalUpdates = [{ update_id: 4, message: { message_id: 4, chat: { id: 7, type: 'private' }, from: { id: 7, is_bot: false, first_name: 'Owner' }, text: 'hello', date: NOW / 1000 } }];
  s.bridge.enable(row.id, true); await until(() => s.messages.length);
  assert.equal(s.messages[0].text, 'hello'); assert.equal(s.messages[0].chatId, '7');
  assert.ok(requests.every((r) => new URL(r.url).hostname === 'api.telegram.org' && r.opts.redirect === 'error'));
});

test('Telegram pairing rejects webhook, supports group candidate with local confirmation, and can cancel without saving', async (t) => {
  let webhookUrl = 'https://example.invalid/webhook', pairUpdates = [];
  const s = setup(t, { fetchImpl: async (url, opts) => {
    if (url.endsWith('/getMe')) return ok({ ok: true, result: { is_bot: true, username: 'power_test_bot' } });
    if (url.endsWith('/getWebhookInfo')) return ok({ ok: true, result: { url: webhookUrl } });
    if (url.endsWith('/getUpdates')) return ok({ ok: true, result: JSON.parse(opts.body).offset === -1 ? [] : pairUpdates });
    throw Error('unexpected request');
  } });
  await assert.rejects(s.bridge.beginTelegramPair({ roomId: 'room', botToken: '123:secret' }), /Webhook/);
  assert.equal(s.bridge.list().length, 0); webhookUrl = '';
  const begin = await s.bridge.beginTelegramPair({ roomId: 'room', botToken: '123:secret' });
  pairUpdates = [{ update_id: 8, message: { chat: { id: -123, type: 'supergroup', title: 'Dry Run Crew' }, from: { id: 7, is_bot: false, first_name: 'Owner' }, text: `/power_pair@power_test_bot ${begin.code}`, date: NOW / 1000 } }];
  const status = await s.bridge.telegramPairStatus(); assert.equal(status.candidate.chatTitle, 'Dry Run Crew');
  assert.equal(status.candidate.senderId, '7'); assert.equal(status.candidate.chatId, '-123');
  assert.deepEqual(s.bridge.cancelTelegramPair(), { active: false }); assert.deepEqual(await s.bridge.telegramPairStatus(), { active: false });
  assert.equal(s.bridge.list().length, 0);
});

test('cancelling while Telegram verification is in flight cannot resurrect a pending token', async (t) => {
  let resolveHistory;
  const s = setup(t, { fetchImpl: async (url) => {
    if (url.endsWith('/getMe')) return ok({ ok: true, result: { is_bot: true, username: 'power_test_bot' } });
    if (url.endsWith('/getWebhookInfo')) return ok({ ok: true, result: { url: '' } });
    return new Promise((resolve) => { resolveHistory = resolve; });
  } });
  const begin = s.bridge.beginTelegramPair({ roomId: 'room', botToken: '123:secret' });
  await until(() => !!resolveHistory);
  s.bridge.cancelTelegramPair(); resolveHistory(ok({ ok: true, result: [] }));
  await assert.rejects(begin, /已取消/);
  assert.deepEqual(await s.bridge.telegramPairStatus(), { active: false });
  assert.equal(s.bridge.list().length, 0);
});

test('reply is bound to accepted event, bounded and idempotent even after restart', async (t) => {
  const s = setup(t); s.updates([update(1)]);
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => s.messages.length);
  await assert.rejects(s.bridge.reply({ bridgeId: 'tg', externalId: '1', chatId: '-999', text: 'bad' }), /授权/);
  await assert.rejects(s.bridge.reply({ bridgeId: 'tg', externalId: '404', chatId: '-123', text: 'bad' }), /授权/);
  const args = { bridgeId: 'tg', externalId: '1', chatId: '-123', text: '字'.repeat(5000) };
  assert.equal((await s.bridge.reply(args)).status, 'sent');
  assert.equal((await s.bridge.reply(args)).duplicate, true);
  assert.ok(Buffer.byteLength(JSON.parse(s.requests.find((r) => r.url.endsWith('/sendMessage')).opts.body).text) < 4096);
  await s.restart(); assert.equal((await s.bridge.reply(args)).duplicate, true);
  assert.equal(s.requests.filter((r) => r.url.endsWith('/sendMessage')).length, 1);
});

test('network errors redact secrets and failed/uncertain sends are never retried', async (t) => {
  let sent = 0;
  const s = setup(t, { fetchImpl: async (url) => { if (url.endsWith('getUpdates')) return ok({ ok: true, result: [update(1)] }); sent++; throw new Error('leaked token 123:secret at https://example.invalid'); } });
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => s.messages.length);
  const args = { bridgeId: 'tg', externalId: '1', chatId: '-123', text: 'hi' };
  assert.equal((await s.bridge.reply(args)).status, 'uncertain');
  await s.restart(); assert.equal((await s.bridge.reply(args)).duplicate, true); assert.equal(sent, 1);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('secret'));
});

test('opt-in Telegram notice sends only to the confirmed enabled chat and deduplicates across restart', async (t) => {
  const s = setup(t);
  s.bridge.save(telegramConfig);
  await assert.rejects(s.bridge.notifyTelegram({ bridgeId: 'tg', requestId: 'control:task:complete', text: 'done' }), /未启用/);
  s.bridge.enable('tg', true); await until(() => s.bridge.list()[0].status === 'connected');
  const args = { bridgeId: 'tg', requestId: 'control:task:complete', text: 'done', chatId: '-999' };
  assert.equal((await s.bridge.notifyTelegram(args)).status, 'sent');
  assert.equal((await s.bridge.notifyTelegram(args)).duplicate, true);
  const sent = s.requests.filter((r) => r.url.endsWith('/sendMessage'));
  assert.equal(sent.length, 1); assert.equal(JSON.parse(sent[0].opts.body).chat_id, '-123');
  await s.restart(); assert.equal((await s.bridge.notifyTelegram(args)).duplicate, true);
  s.bridge.enable('tg', false); assert.equal((await s.bridge.notifyTelegram(args)).status, 'sent');
  assert.equal(s.requests.filter((r) => r.url.endsWith('/sendMessage')).length, 1);
});

test('Telegram notice remains uncertain on network failure and is never retried', async (t) => {
  let sends = 0;
  const s = setup(t, { fetchImpl: async (url) => {
    if (url.endsWith('/getUpdates')) return ok({ ok: true, result: [] });
    sends++; throw Error('remote secret body');
  } });
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => s.bridge.list()[0].status === 'connected');
  const args = { bridgeId: 'tg', requestId: 'control:task:complete', text: 'done' };
  assert.equal((await s.bridge.notifyTelegram(args)).status, 'uncertain');
  await s.restart(); assert.equal((await s.bridge.notifyTelegram(args)).duplicate, true); assert.equal(sends, 1);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('remote secret body'));
});

test('HTTP 429 persists retry-after and suppresses immediate polling on restart', async (t) => {
  let requests = 0;
  const s = setup(t, { fetchImpl: async () => { requests++; return { ok: false, status: 429, json: async () => ({ retry_after: 60, description: 'secret' }) }; } });
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => s.bridge.list()[0].lastError);
  assert.equal(requests, 1); await s.restart(); await new Promise((r) => setTimeout(r, 50)); assert.equal(requests, 1);
  const row = JSON.parse(readFileSync(join(s.home, 'group-bridges.json'))).bridges[0]; assert.equal(row.state.retryAt, NOW + 60_000);
});

test('Discord polls channel history and filters bots/webhooks while disabling mentions on send', async (t) => {
  const snow = (n) => String((BigInt(NOW - 1420070400000) << 22n) + BigInt(n));
  const messages = [1, 2, 3, 4].map((n) => ({ id: snow(n), channel_id: '123', author: { id: n === 2 ? '8' : '7', bot: n === 3 }, webhook_id: n === 4 ? 'webhook' : undefined, content: 'hi', timestamp: new Date(NOW).toISOString() }));
  const requests = [];
  const s = setup(t, { fetchImpl: async (url, options) => { requests.push({ url, options }); return ok(options.method === 'POST' ? { id: snow(9) } : messages); } });
  s.bridge.save({ ...telegramConfig, platform: 'discord', chatId: '123', credentials: { botToken: 'discord-secret' } }); s.bridge.enable('tg', true);
  await until(() => s.messages.length && s.bridge.list()[0].status === 'connected'); assert.equal(s.messages.length, 1);
  assert.equal((await s.bridge.reply({ bridgeId: 'tg', chatId: '123', externalId: snow(1), text: '@everyone hi' })).status, 'sent');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body).allowed_mentions, { parse: [] });
  assert.ok(requests[0].url.startsWith('https://discord.com/api/v10/channels/123/messages?'));
});

test('Feishu history uses ascending fixed-window pagination and accepts only user text', async (t) => {
  const requests = [];
  const item = (id, sender_type = 'user') => ({ message_id: id, chat_id: 'oc_group', sender: { id: '7', sender_type }, msg_type: 'text', create_time: String(NOW), body: { content: '{"text":"hi"}' } });
  const s = setup(t, { fetchImpl: async (url, options) => { requests.push({ url, options }); if (url.includes('/auth/')) return ok({ code: 0, tenant_access_token: 'internal-secret', expire: 7200 }); if (options.method === 'POST') return ok({ code: 0 }); const page2 = url.includes('page_token=next'); return ok({ code: 0, data: { items: page2 ? [item('b', 'app'), item('c')] : [item('a')], has_more: !page2, page_token: page2 ? '' : 'next' } }); } });
  s.bridge.save({ ...telegramConfig, platform: 'feishu', chatId: 'oc_group', credentials: { appId: 'cli_id', appSecret: 'app-secret' } }); s.bridge.enable('tg', true);
  await until(() => s.bridge.list()[0].status === 'connected'); assert.deepEqual(s.messages.map((m) => m.externalId), ['a', 'c']);
  const first = new URL(requests[1].url), second = new URL(requests[2].url);
  assert.equal(first.searchParams.get('sort_type'), 'ByCreateTimeAsc'); assert.equal(first.searchParams.get('end_time'), second.searchParams.get('end_time'));
  assert.ok(!JSON.stringify(s.bridge.list()).includes('secret'));
});

test('Feishu pairing lists bot groups, verifies one sender by code, and saves only after confirmation', async (t) => {
  let messages = [], groupPages = 0;
  const s = setup(t, { fetchImpl: async (url, options) => {
    if (url.includes('/auth/')) return ok({ code: 0, tenant_access_token: 'temporary-token' });
    if (url.includes('/im/v1/chats?')) { groupPages++; return ok({ code: 0, data: { items: [{ chat_id: 'oc_group', name: 'Power Crew' }], has_more: false } }); }
    if (url.includes('/im/v1/messages?')) return ok({ code: 0, data: { items: messages, has_more: false } });
    return ok({ code: 0, data: { message_id: 'sent' } });
  } });
  const started = await s.bridge.beginFeishuPair({ roomId: 'room', appId: 'cli_1234', appSecret: 'private-secret' });
  assert.equal(groupPages, 1); assert.deepEqual(started.groups, [{ chatId: 'oc_group', name: 'Power Crew' }]);
  assert.equal(started.active, true); assert.ok(!JSON.stringify(started).includes('private-secret'));
  assert.equal(s.bridge.list().length, 0);
  assert.throws(() => readFileSync(join(s.home, 'group-bridges.json')), { code: 'ENOENT' });
  await assert.rejects(s.bridge.feishuPairStatus({ chatId: 'oc_other' }), /只能选择/);
  messages = [
    { message_id: 'om_wrong', chat_id: 'oc_group', sender: { id: 'ou_other', sender_type: 'user' }, msg_type: 'text', create_time: String(NOW), body: { content: '{"text":"/power_pair wrong"}' } },
    { message_id: 'om_bot', chat_id: 'oc_group', sender: { id: 'cli_bot', sender_type: 'app' }, msg_type: 'text', create_time: String(NOW), body: { content: JSON.stringify({ text: `/power_pair ${started.code}` }) } },
    { message_id: 'om_owner', chat_id: 'oc_group', sender: { id: 'ou_owner', sender_type: 'user' }, msg_type: 'text', create_time: String(NOW), body: { content: JSON.stringify({ text: `/power_pair ${started.code}` }) } },
  ];
  const checked = await s.bridge.feishuPairStatus({ chatId: 'oc_group' });
  assert.deepEqual(checked.candidate, { id: 'om_owner', chatId: 'oc_group', chatTitle: 'Power Crew', senderId: 'ou_owner' });
  assert.throws(() => s.bridge.confirmFeishuPair({ candidateId: 'om_wrong' }), /候选/);
  const saved = s.bridge.confirmFeishuPair({ candidateId: 'om_owner' });
  assert.equal(saved.enabled, false); assert.equal(saved.chatId, 'oc_group'); assert.deepEqual(saved.allowedSenders, ['ou_owner']);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('private-secret'));
  assert.equal(statSync(join(s.home, 'group-bridges.json')).mode & 0o777, 0o600);
});

test('Feishu pairing can be cancelled before credentials are saved', async (t) => {
  const s = setup(t, { fetchImpl: async (url) => url.includes('/auth/')
    ? ok({ code: 0, tenant_access_token: 'temporary-token' })
    : ok({ code: 0, data: { items: [{ chat_id: 'oc_group', name: 'Crew' }], has_more: false } }) });
  await s.bridge.beginFeishuPair({ roomId: 'room', appId: 'cli_1234', appSecret: 'private-secret' });
  assert.deepEqual(s.bridge.cancelFeishuPair(), { active: false });
  assert.deepEqual(await s.bridge.feishuPairStatus(), { active: false });
  assert.equal(s.bridge.list().length, 0);
});

class FakeSocket extends EventTarget {
  static instances = [];
  constructor(url) { super(); this.url = url; this.readyState = 1; this.sent = []; FakeSocket.instances.push(this); setTimeout(() => this.dispatchEvent(new Event('open')), 0); }
  send(raw) { const frame = JSON.parse(raw); this.sent.push(frame); queueMicrotask(() => this.message({ headers: frame.headers, errcode: 0 })); }
  message(data) { const e = new Event('message'); e.data = JSON.stringify(data); this.dispatchEvent(e); }
  close() { if (this.readyState !== 3) { this.readyState = 3; this.dispatchEvent(new Event('close')); } }
}

test('WeCom authenticates official WS, filters group/user/bot and awaits send ACK', async (t) => {
  const s = setup(t, { WebSocketImpl: FakeSocket });
  s.bridge.save({ ...telegramConfig, platform: 'wecom', chatId: 'group', credentials: { botId: 'robot', secret: 'wecom-secret' } }); s.bridge.enable('tg', true);
  await until(() => s.bridge.list()[0].status === 'connected'); const ws = FakeSocket.instances.at(-1);
  assert.equal(ws.url, 'wss://openws.work.weixin.qq.com'); assert.equal(ws.sent[0].cmd, 'aibot_subscribe');
  const body = { msgid: '1', aibotid: 'robot', chattype: 'group', chatid: 'group', from: { userid: '7' }, msgtype: 'text', text: { content: 'hi' }, create_time: NOW / 1000 };
  for (const patch of [{}, { msgid: '2', chatid: 'elsewhere' }, { msgid: '3', from: { userid: '8' } }, { msgid: '4', chattype: 'single' }, { msgid: '5', aibotid: 'other' }]) ws.message({ cmd: 'aibot_msg_callback', body: { ...body, ...patch } });
  await until(() => s.messages.length); await new Promise((r) => setTimeout(r, 20)); assert.equal(s.messages.length, 1);
  assert.equal((await s.bridge.reply({ bridgeId: 'tg', chatId: 'group', externalId: '1', text: 'reply' })).status, 'sent'); assert.equal(ws.sent.at(-1).cmd, 'aibot_send_msg');
  await s.restart(); await until(() => s.bridge.list()[0].status === 'connected'); FakeSocket.instances.at(-1).message({ cmd: 'aibot_msg_callback', body });
  await new Promise((r) => setTimeout(r, 20)); assert.equal(s.messages.length, 1);
});

test('disabling during a pending HTTP poll prevents late incoming delivery', async (t) => {
  let resolve, calls = 0;
  const s = setup(t, { fetchImpl: async () => { calls++; return new Promise((r) => { resolve = r; }); } });
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => calls);
  s.bridge.enable('tg', false); resolve(ok({ ok: true, result: [update(1)] }));
  await new Promise((r) => setTimeout(r, 20)); assert.equal(s.messages.length, 0); assert.equal(s.bridge.list()[0].enabled, false);
});

test('revoking sender permission also revokes delayed reply permission', async (t) => {
  const s = setup(t); s.updates([update(1)]);
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true); await until(() => s.messages.length);
  s.bridge.save({ ...telegramConfig, allowedSenders: ['8'] }); s.bridge.enable('tg', true);
  await assert.rejects(s.bridge.reply({ bridgeId: 'tg', externalId: '1', chatId: '-123', text: 'late' }), /授权/);
});

test('WeCom negative ACK remains uncertain and is never automatically resent', async (t) => {
  class RejectSocket extends FakeSocket {
    send(raw) { const frame = JSON.parse(raw); this.sent.push(frame); queueMicrotask(() => this.message({ headers: frame.headers, errcode: frame.cmd === 'aibot_send_msg' ? 400 : 0, errmsg: 'secret' })); }
  }
  const s = setup(t, { WebSocketImpl: RejectSocket });
  s.bridge.save({ ...telegramConfig, platform: 'wecom', chatId: 'group', credentials: { botId: 'robot', secret: 'wecom-secret' } }); s.bridge.enable('tg', true); await until(() => s.bridge.list()[0].status === 'connected');
  const ws = FakeSocket.instances.at(-1); ws.message({ cmd: 'aibot_msg_callback', body: { msgid: '1', aibotid: 'robot', chattype: 'group', chatid: 'group', from: { userid: '7' }, msgtype: 'text', text: { content: 'hi' } } }); await until(() => s.messages.length);
  const args = { bridgeId: 'tg', chatId: 'group', externalId: '1', text: 'reply' };
  assert.equal((await s.bridge.reply(args)).status, 'uncertain'); assert.equal((await s.bridge.reply(args)).duplicate, true);
  assert.equal(ws.sent.filter((f) => f.cmd === 'aibot_send_msg').length, 1); assert.ok(!s.bridge.list()[0].lastError.includes('secret'));
});

test('room busy failure stays visible after successful polls and restart without replay', async (t) => {
  let requests = 0, dispatched = 0;
  const s = setup(t, {
    fetchImpl: async () => { requests++; return ok({ ok: true, result: [update(1)] }); },
    onMessage: async () => { dispatched++; throw Object.assign(new Error('secret internal details'), { status: 409 }); },
  });
  s.bridge.save(telegramConfig); s.bridge.enable('tg', true);
  await until(() => s.bridge.list()[0].lastMessageError);
  const failed = s.bridge.list()[0];
  assert.match(failed.lastMessageError, /房间正忙/);
  assert.equal(failed.lastMessageErrorExternalId, '1'); assert.equal(failed.lastMessageErrorAt, NOW);
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.ok(requests >= 3);
  assert.equal(s.bridge.list()[0].lastMessageError, failed.lastMessageError);
  // Each startup also performs a successful poll while returning the duplicate event.
  for (let attempt = 0; attempt < 2; attempt++) {
    const previous = requests; await s.restart();
    await until(() => requests > previous && s.bridge.list()[0].status === 'connected');
    assert.equal(s.bridge.list()[0].lastError, '');
    assert.equal(s.bridge.list()[0].lastMessageError, failed.lastMessageError);
  }
  assert.equal(dispatched, 1);
  const state = JSON.parse(readFileSync(join(s.home, 'group-bridges.json'))).bridges[0].state;
  assert.equal(Object.values(state.seen)[0].status, 'failed'); assert.equal(state.cursor, 2);
  assert.ok(!JSON.stringify(s.bridge.list()).includes('secret'));
});
