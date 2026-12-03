// Shield-audit fixes: host send gate, Telegram pairing limits, daily schedule budget, standing authorization dry run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBrowserSend, recordApproval } from './send-gate.mjs';
import { createTelegram, PAIR_MAX_FAILS } from './telegram.mjs';
import { createScheduler, isDue } from './schedules.mjs';

test('send gate blocks posting on social sites until confirm_send approved exactly that text', () => {
  const s = {}, reddit = 'https://www.reddit.com/r/test/submit', post = 'My title\n\nBody with  link https://example.com';
  assert.equal(checkBrowserSend(s, 'browser_click', { element: 'Open menu' }, reddit), null, 'plain clicks still work');
  assert.equal(checkBrowserSend(s, 'browser_type', { text: 'My title' }, reddit), null, 'typing alone sends nothing');
  assert.match(checkBrowserSend(s, 'browser_click', { element: 'Post button' }, reddit), /confirm_send/, 'no approval: post click blocked');
  assert.match(checkBrowserSend(s, 'browser_click', {}, reddit), /confirm_send/, 'click without a description is treated as a send');
  assert.match(checkBrowserSend(s, 'browser_press_key', { key: 'Control+Enter' }, reddit), /confirm_send/);
  assert.match(checkBrowserSend(s, 'browser_run_code_unsafe', { code: 'fetch(...)' }, reddit), /confirm_send/, 'page scripts cannot bypass');
  assert.equal(checkBrowserSend(s, 'browser_click', { element: 'Post button' }, 'https://dryruncs.com/'), null, 'other sites unaffected');

  recordApproval(s, { platform: 'Reddit', recipient: 'r/test', text: post }, false);
  assert.match(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), /confirm_send/, 'DENIED is not an approval');

  recordApproval(s, { platform: 'Reddit', recipient: 'r/test', text: post }, true);
  checkBrowserSend(s, 'browser_type', { text: 'My title' }, reddit);
  checkBrowserSend(s, 'browser_type', { text: 'Body with link https://example.com' }, reddit);
  assert.equal(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), null, 'approved text, same content: allowed');

  recordApproval(s, { platform: 'Reddit', recipient: 'r/test', text: post }, true);
  checkBrowserSend(s, 'browser_type', { text: 'Buy my thing now!!!' }, reddit);
  assert.match(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), /not part of the text the user approved/, 'different text than approved');

  recordApproval(s, { platform: 'Reddit', recipient: 'r/test', text: post }, true);
  for (let i = 0; i < 4; i++) assert.equal(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), null);
  assert.match(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), /confirm_send/, 'approval is not reusable forever');
  recordApproval(s, { platform: 'Reddit', recipient: 'r/test', text: post }, true, Date.now() - 16 * 60000);
  assert.match(checkBrowserSend(s, 'browser_click', { element: 'Post' }, reddit), /confirm_send/, 'approval expires');
});

function fakeTelegram() {
  const settings = { telegram: { token: 'tok', enabled: true } }, sent = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const method = String(url).split('/').pop();
    if (method === 'getUpdates') return new Promise(() => {});
    sent.push({ method, body: JSON.parse(init.body) });
    return { json: async () => ({ ok: true, result: { message_id: 1 } }) };
  };
  const tg = createTelegram({ loadSettings: () => settings, saveSettings: (s) => Object.assign(settings, s), prepareChat() {}, runChat() {}, allChars: () => ({}), approvals: new Map() });
  return { tg, settings, sent, done: () => { tg.stop(); globalThis.fetch = realFetch; } };
}
const msg = (chatId, text) => ({ chat: { id: chatId }, text, from: { username: 'u' + chatId } });

test('telegram /pair: limited attempts, expiry, and no silent takeover of an existing pairing', async (t) => {
  const { tg, settings, sent, done } = fakeTelegram(); t.after(done);
  let code = tg.newPairCode();
  for (let i = 0; i < PAIR_MAX_FAILS; i++) await tg.handleMessage(msg(9, '/pair 000000'));
  assert.equal(settings.telegram.pairCode, null, 'code is destroyed after too many wrong guesses');
  await tg.handleMessage(msg(9, `/pair ${code}`));
  assert.equal(settings.telegram.chatId, undefined, 'even the right code is dead now');

  code = tg.newPairCode(); settings.telegram.pairExpires = Date.now() - 1;
  await tg.handleMessage(msg(1, `/pair ${code}`));
  assert.equal(settings.telegram.chatId, undefined, 'expired code refused');

  code = tg.newPairCode();
  await tg.handleMessage(msg(1, `/pair ${code}`));
  assert.equal(settings.telegram.chatId, 1, 'first pairing works');
  await tg.handleMessage(msg(1, `/pair ${code}`));
  assert.equal(settings.telegram.pairCode, null, 'code is single use');

  code = tg.newPairCode(); sent.length = 0;
  await tg.handleMessage(msg(2, `/pair ${code}`));
  assert.equal(settings.telegram.chatId, 1, 'a second chat does not replace the pairing');
  const ask = sent.find((m) => m.body.chat_id === 1 && m.body.reply_markup);
  assert.ok(ask, 'the paired chat is asked to confirm');
  await tg.handleCallback({ id: 'c', data: 'pair:1', message: { chat: { id: 2 }, message_id: 5 } });
  assert.equal(settings.telegram.chatId, 1, 'the new chat cannot approve itself');

  await tg.handleMessage(msg(2, `/pair ${tg.newPairCode()}`));
  await tg.handleCallback({ id: 'c', data: 'pair:0', message: { chat: { id: 1 }, message_id: 5 } });
  assert.equal(settings.telegram.chatId, 1, 'denied');
  await tg.handleMessage(msg(2, `/pair ${tg.newPairCode()}`));
  await tg.handleCallback({ id: 'c', data: 'pair:1', message: { chat: { id: 1 }, message_id: 5 } });
  assert.equal(settings.telegram.chatId, 2, 'approved from the already-paired chat');
});

test('scheduler daily turn budget stops runaway schedules; standing authorization dry run reserves nothing', async (t) => {
  const h = mkdtempSync(join(tmpdir(), 'power-cap-')); t.after(() => rmSync(h, { recursive: true, force: true }));
  let notice, calls = 0;
  const thread = { id: 'th', title: '', events: [], task: { status: 'completed', summary: 'ok' } };
  const s = createScheduler({ home: h, maxPerSchedule: 2, maxPerDay: 3, running: new Map(), notify: (title, body) => notice?.({ title, body }),
    prepareChat: () => { calls++; return { t: thread }; }, runChat: async () => ({ t: thread, reply: 'ok' }) });
  t.after(() => s.close());
  const a = s.upsert({ name: 'a', text: 'x', when: { type: 'every', minutes: 5 } }), b = s.upsert({ name: 'b', text: 'x', when: { type: 'every', minutes: 5 } });
  const run = (id) => new Promise((resolve) => { notice = resolve; assert.equal(s.runNow(id), true); });
  assert.match((await run(a.id)).title, /⏰ a$/); assert.match((await run(a.id)).title, /⏰ a$/);
  assert.match((await run(a.id)).title, /失败/, 'third run of schedule a is over its cap');
  assert.equal(calls, 2);
  assert.match((await run(b.id)).title, /⏰ b$/, 'schedule b still has budget');
  assert.match((await run(b.id)).title, /失败/, 'global cap of 3 reached');
  assert.equal(calls, 3);

  const policy = { platform: 'Reddit', account: 'Jane', domain: 'example.com', timezone: 'Asia/Dubai', maxPerDay: 1 };
  const c = s.upsert({ name: 'c', text: 'x', sendPolicy: policy }, { allowSendPolicy: true });
  const post = { platform: 'Reddit', recipient: 'u/Jane https://www.reddit.com/r/test/', text: 'hi https://example.com' }, now = new Date('2026-12-03T10:00:00Z');
  assert.equal(s.authorizeSend(c.id, post, 'task', now, { dryRun: true }), true);
  assert.equal(s.list().find((x) => x.id === c.id).sendGrant, undefined, 'dry run does not reserve the day');
  assert.equal(s.authorizeSend(c.id, { ...post, platform: 'email' }, 'task', now, { dryRun: true }), false, 'out of scope refused');
  assert.equal(s.authorizeSend(c.id, post, 'task', now), true);
  assert.equal(s.authorizeSend(c.id, { ...post, text: post.text + ' more' }, 'task', now, { dryRun: true }), false, 'second draft the same day refused');
});

test('a schedule that is blocked 3 runs in a row pauses itself instead of spending a turn every day', async (t) => {
  const h = mkdtempSync(join(tmpdir(), 'power-pause-')); t.after(() => rmSync(h, { recursive: true, force: true }));
  let notice;
  const thread = { id: 'th', title: '', events: [], task: { status: 'blocked', summary: 'subreddit rule' } };
  const s = createScheduler({ home: h, running: new Map(), notify: (title, body) => notice?.({ title, body }),
    prepareChat: () => ({ t: thread }), runChat: async () => ({ t: thread, reply: 'blocked' }) });
  t.after(() => s.close());
  const a = s.upsert({ name: 'a', text: 'x', when: { type: 'every', minutes: 5 } });
  const run = () => new Promise((resolve) => { notice = resolve; assert.equal(s.runNow(a.id), true); });
  await run(); await run();
  assert.equal(s.list()[0].enabled, true, 'two blocks: still on');
  assert.match((await run()).title, /已自动暂停/);
  assert.equal(s.list()[0].enabled, false);
  assert.equal(isDue(s.list()[0], new Date(Date.now() + 864e5)), false, 'the timer skips a paused schedule');
  s.upsert({ id: a.id, enabled: true });
  assert.equal(s.list()[0].badStreak, 0, 're-enabling resets the count');
});
