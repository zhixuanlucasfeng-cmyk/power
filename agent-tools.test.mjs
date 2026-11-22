import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgentTools } from './agent-tools.mjs';
import { PARSERS, ADAPTERS } from './engines.mjs';
import { createSkillLibrary } from './skill-library.mjs';

function setup(t) {
  const home = mkdtempSync(join(tmpdir(), 'power-tools-'));
  const uploads = join(home, 'uploads'), dir = join(home, 'project');
  mkdirSync(uploads); mkdirSync(dir);
  const events = [], browserCalls = [], released = [];
  const runtime = createAgentTools({ home, uploads, skillLibrary: createSkillLibrary(join(home, 'skills'), home), emit: (thread, e) => events.push({ thread, ...e }), notify() {},
    browser: { call: async (...a) => { browserCalls.push(a); return { content: [] }; }, handoff:async id=>browserCalls.push([id,'handoff']),resume:async id=>browserCalls.push([id,'resume']),release: (id) => released.push(id) },
    scheduler: { list: () => [], upsert: (x) => x }, confirm: async () => false });
  const session = runtime.start({ thread: 'test-thread', char: 'test-char', dir });
  t.after(() => { session.close(); rmSync(home, { recursive: true, force: true }); });
  return { runtime, session, events, browserCalls, released, home, uploads, dir };
}

test('login handoff waits for a human, pauses execution and blocks browser actions while waiting', async (t) => {
  const { runtime, session, events, browserCalls } = setup(t);
  const pending = runtime.call(session.token, 'request_user_input', { kind: 'login', question: 'Sign in in the visible browser' });
  await new Promise((r) => setImmediate(r));
  assert.equal(browserCalls[0][1], 'show');
  assert.equal(session.waiting(), true);
  assert.ok(events.some(e=>e.t==='input_request'));
  assert.equal(browserCalls[1][1],'handoff');
  const q = runtime.listQuestions()[0];
  assert.equal(q.session, undefined);
  await assert.rejects(runtime.call(session.token, 'browser', { action: 'browser_click', args: {} }), /等待用户/);
  await new Promise((r) => setTimeout(r, 10));
  runtime.answer(q.id, { answer: '已完成，继续' });
  const result = JSON.parse((await pending).content[0].text);
  assert.equal(result.cancelled, false);
  assert.equal(browserCalls.at(-1)[1],'resume');
  assert.equal(session.waiting(), false);
  assert.ok(session.waitedMs() >= 10);
  assert.equal(runtime.listQuestions().length, 0);
});

test('stopping a task cancels its question, revokes tool access and releases its browser lease', async (t) => {
  const { runtime, session, released } = setup(t);
  const pending = runtime.call(session.token, 'request_user_input', { question: 'Choose a place' });
  session.close();
  assert.equal(JSON.parse((await pending).content[0].text).cancelled, true);
  await assert.rejects(runtime.call(session.token, 'browser', { action: 'tools' }), /expired/);
  assert.ok(released.includes(session.token));
  assert.equal(runtime.listQuestions().length, 0);
});

test('a repeated question is answered once per turn; new options and login still prompt', async (t) => {
  const { runtime, session, events } = setup(t);
  const ask = args => runtime.call(session.token, 'request_user_input', args).then(result => JSON.parse(result.content[0].text));
  const first = ask({ question: 'Pick the project', options: ['A', 'B'] });
  await runtime.answer(runtime.listQuestions()[0].id, { answer: 'A' });
  assert.equal((await first).answer, 'A');
  assert.equal((await ask({ question: ' Pick  the project ', options: ['A', 'B'] })).answer, 'A');
  assert.equal(events.filter(e => e.t === 'input_request').length, 1);

  for (const args of [{ question: 'Pick the project', options: ['A', 'C'] }, { question: 'Pick the project', kind: 'login' }]) {
    const pending = ask(args);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(runtime.listQuestions().length, 1);
    await runtime.answer(runtime.listQuestions()[0].id, { answer: '继续' });
    assert.equal((await pending).answer, '继续');
  }
  assert.equal(events.filter(e => e.t === 'input_request').length, 3);
});

test('shared skill tool exposes portable instructions but rejects links outside skill directories', async (t) => {
  const { runtime, session, home } = setup(t);
  const skillDir = join(home, '.codex', 'skills');
  for (const name of ['ponytail', 'graphify', 'other-skill']) mkdirSync(join(skillDir, name), { recursive: true });
  const instructions = '---\nname: ponytail\ndescription: Keep work simple.\n---\nInspect then edit.';
  writeFileSync(join(skillDir, 'ponytail', 'SKILL.md'), instructions);
  writeFileSync(join(skillDir, 'other-skill', 'SKILL.md'), 'Unshared');
  const privateFile = join(home, 'private.txt');
  writeFileSync(privateFile, 'private');
  symlinkSync(privateFile, join(skillDir, 'graphify', 'SKILL.md'));

  const call = args => runtime.call(session.token, 'skill_library', args).then(result => JSON.parse(result.content[0].text));
  assert.deepEqual(await call({}), [{ name: 'ponytail', source: 'Codex', description: 'Keep work simple.' }]);
  assert.equal((await call({ name: 'ponytail' })).instructions, instructions);
  await assert.rejects(call({ name: 'graphify' }), /没有这项技能/);
  await assert.rejects(call({ name: '../private.txt' }));
});

test('artifacts are copied for download; symlinks cannot escape the working folder', async (t) => {
  const { runtime, session, dir, home, events } = setup(t);
  const file = join(dir, 'report.txt'); writeFileSync(file, 'result');
  const result = JSON.parse((await runtime.call(session.token, 'show_artifact', { path: file })).content[0].text);
  assert.match(result.url, /^\/upload\//);
  assert.equal(events[0].t, 'artifact');
  const outside = join(home, 'private.txt'); writeFileSync(outside, 'private');
  symlinkSync(outside, join(dir, 'escape.txt'));
  await assert.rejects(runtime.call(session.token, 'show_artifact', { path: join(dir, 'escape.txt') }), /文件必须位于/);
});

test('schedule creation requires an explicit prompt and schedule and inherits the active character', async (t) => {
  const { runtime, session } = setup(t);
  await assert.rejects(runtime.call(session.token, 'manage_schedule', { action: 'upsert', name: 'Empty' }), /新任务需要/);
  const result = JSON.parse((await runtime.call(session.token, 'manage_schedule', { action: 'upsert', name: 'Brief', text: 'Summarize the project', when: { type: 'daily', time: '08:00' } })).content[0].text);
  assert.equal(result.char, 'test-char');
  await assert.rejects(runtime.call(session.token, 'manage_schedule', { action: 'delete' }), /需要任务 id/);
});

test('Codex shows real MCP progress and failures instead of an empty success tick', () => {
  const events = [], state = {};
  const item = { id: 'tool-1', type: 'mcp_tool_call', tool: 'browser', arguments: { action: 'browser_navigate' } };
  PARSERS.codex({ type: 'item.started', item }, (e) => events.push(e), state);
  PARSERS.codex({ type: 'item.completed', item: { ...item, result: { isError: true, content: [{ type: 'text', text: 'Navigation failed' }] } } }, (e) => events.push(e), state);
  assert.deepEqual(events.map((e) => e.t), ['tool', 'tool_result']);
  assert.equal(events[1].error, true);
  assert.equal(events[1].out, 'Navigation failed');
  const args = ADAPTERS.codex.run({ prompt: 'go', dir: '/tmp', mcp: { memory: { command: 'node', envVars: ['POWER_TOOL_TOKEN'], toolTimeoutSec: 1200 } } }).args;
  assert.ok(args.includes('mcp_servers.memory.tool_timeout_sec=1200'));
});
