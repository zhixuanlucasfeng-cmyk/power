import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createControlRemote } from './control-remote.mjs';

async function fixture(t, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'power-remote-'));
  let calls = 0;
  const remote = createControlRemote({ home, ...options, handle(req, res, context) {
    assert.equal(context.local, false); calls++;
    if (req.url === '/api/control/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write('data: ready\n\n');
    } else { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ private: true })); }
  } });
  const state = await remote.start();
  const origin = new URL(state.url).origin;
  t.after(async () => { await remote.close(); rmSync(home, { recursive: true, force: true }); });
  const request = (path, opts = {}) => fetch(origin + path, { redirect: 'manual', ...opts });
  const pair = code => request('/pair', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ code, name: 'iPad' }) });
  return { remote, origin, request, pair, home, get calls() { return calls; } };
}

test('nothing private before pairing; allowlist, host and cross-origin enforced', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('/pair')).status, 200);
  for (const route of ['/control', '/control.js', '/control.css', '/api/control/state', '/api/control/events']) {
    assert.equal((await f.request(route)).status, 401);
  }
  for (const route of ['/api/threads', '/api/control/state?alias=1', '/%63ontrol', '/api/control/pair']) assert.equal((await f.request(route)).status, 404);
  assert.equal(await new Promise((resolve, reject) => http.get(f.origin + '/pair', { headers: { host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject)), 403);
  assert.equal((await f.request('/api/control/action', { method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}' })).status, 403);
  assert.equal(f.calls, 0);
});

test('pair code expires, rotates, consumes once, then persists hashed revocable session', async t => {
  let time = Date.now();
  const f = await fixture(t, { now: () => time });
  const expired = f.remote.pair();
  time += 300001;
  assert.equal((await f.pair(expired.code)).status, 403);
  const rotated = f.remote.pair();
  const current = f.remote.pair();
  assert.equal((await f.pair(rotated.code)).status, 403);
  assert.equal((await f.pair('wrong')).status, 403);
  const paired = await f.pair(current.code);
  assert.equal(paired.status, 303);
  const setCookie = paired.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly; SameSite=Strict/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await f.pair(current.code)).status, 403);
  const saved = readFileSync(join(f.home, 'control', 'remote-devices.json'), 'utf8');
  assert.ok(!saved.includes(cookie.split('=')[1]));
  assert.equal(statSync(join(f.home, 'control', 'remote-devices.json')).mode & 0o777, 0o600);
  assert.equal((await f.request('/api/control/state', { headers: { cookie } })).status, 200);
  assert.equal((await f.request('/api/control/action', { method: 'POST', headers: { cookie }, body: '{}' })).status, 403);
  assert.equal((await f.request('/api/control/action', { method: 'POST', headers: { cookie, origin: 'http://evil.example' }, body: '{}' })).status, 403);
  assert.equal((await f.request('/api/control/action', { method: 'POST', headers: { cookie, origin: f.origin }, body: '{}' })).status, 200);
  const id = f.remote.status().devices[0].id;
  assert.equal(f.remote.status().devices[0].hash, undefined);
  await f.remote.stop(); await f.remote.start();
  const origin2 = new URL(f.remote.status().url).origin;
  assert.equal((await fetch(origin2 + '/api/control/state', { headers: { cookie } })).status, 200);
  assert.equal(f.remote.revoke(id).revoked, true);
  assert.equal((await fetch(origin2 + '/api/control/state', { headers: { cookie } })).status, 401);
});

test('a link from another site can open the public pair page but cannot read or change private state', async t => {
  const f = await fixture(t);
  const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  const navigate = path => new Promise((resolve, reject) => http.get(f.origin + path, { headers }, res => { res.resume(); resolve(res.statusCode); }).on('error', reject));
  assert.equal(await navigate('/pair'), 200);
  assert.equal(await navigate('/api/control/state'), 403);
  assert.equal(await navigate('/control'), 403);
  assert.equal((await f.request('/pair', { method: 'POST', headers: { ...headers, origin: 'https://other.example' }, body: 'code=wrong' })).status, 403);
  assert.equal(f.calls, 0);
});

test('pair attempts are bounded and same-site fetch metadata is checked', async t => {
  const f = await fixture(t);
  const code = f.remote.pair().code;
  assert.equal((await f.request('/pair', { method: 'POST', headers: { origin: f.origin, 'sec-fetch-site': 'cross-site' }, body: `code=${code}` })).status, 403);
  for (let i = 0; i < 10; i++) assert.equal((await f.pair('wrong')).status, 403);
  assert.equal((await f.pair(code)).status, 429);
});

test('revoking a device terminates its already open SSE stream', async t => {
  const f = await fixture(t);
  const paired = await f.pair(f.remote.pair().code);
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  let received;
  const opened = new Promise(resolve => { received = resolve; });
  const closed = new Promise((resolve, reject) => {
    const request = http.get(f.origin + '/api/control/events', { headers: { cookie } }, res => {
      res.once('data', received); res.once('close', resolve); res.on('error', () => {});
    });
    request.on('error', reject);
  });
  await opened;
  f.remote.revoke(f.remote.status().devices[0].id);
  await Promise.race([closed, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('SSE remained open')), 1000); timer.unref(); })]);
});

test('default is loopback; LAN requires opt-in and warns; invalid host rejected', async t => {
  const f = await fixture(t);
  assert.equal(f.remote.status().mode, 'loopback');
  assert.equal(new URL(f.remote.status().url).hostname, '127.0.0.1');
  await f.remote.stop();
  await assert.rejects(f.remote.start({ host: 'example.com' }), /回环/);
  const status = await f.remote.start({ host: '0.0.0.0' });
  assert.equal(status.mode, 'lan'); assert.match(status.warning, /未加密/);
});


test('missing cloudflared fails closed without leaving a listener', async t => {
  const f = await fixture(t); await f.remote.stop();
  const previousPath = process.env.PATH;
  try {
    process.env.PATH = f.home;
    await assert.rejects(f.remote.start({ tunnel: true }), /未找到 cloudflared/);
    assert.equal(f.remote.status().enabled, false);
    assert.equal(f.remote.status().url, '');
  } finally { process.env.PATH = previousPath; }
});

test('tunnel URL comes from child output and pairing over HTTPS gets Secure cookie', async t => {
  const f = await fixture(t); await f.remote.stop();
  const previousPath = process.env.PATH;
  // Fake CLI advertises a hostname but opens no network connection or actual tunnel.
  writeFileSync(join(f.home, 'cloudflared'), `#!/bin/sh\nprintf '%s' "$3" > '${f.home}/endpoint'\necho "https://test-power-control.trycloudflare.com" >&2\nexec /bin/sleep 30\n`, { mode: 0o700 });
  try {
    process.env.PATH = f.home;
    const state = await f.remote.start({ tunnel: true });
    assert.equal(state.url, 'https://test-power-control.trycloudflare.com/pair');
    assert.equal(state.mode, 'tunnel');
    assert.equal(state.transport, 'poll');
    assert.match(state.warning, /不支持 SSE/);
    const endpoint = readFileSync(join(f.home, 'endpoint'), 'utf8');
    const body = JSON.stringify({ code: f.remote.pair().code });
    const headers = await new Promise((resolve, reject) => {
      const req = http.request(endpoint + '/pair', { method: 'POST', headers: { host: new URL(state.url).host, origin: new URL(state.url).origin, 'content-type': 'application/json' } }, res => { res.resume(); resolve(res.headers); });
      req.on('error', reject); req.end(body);
    });
    assert.match(headers['set-cookie'][0], /; Secure$/);
  } finally { await f.remote.stop(); process.env.PATH = previousPath; }
});


test('pair sessions survive recreation and expiry is enforced', async t => {
  let time = Date.now();
  const f = await fixture(t, { now: () => time });
  const paired = await f.pair(f.remote.pair().code);
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  await f.remote.close();
  const restarted = createControlRemote({ home: f.home, now: () => time, handle(req, res) { res.end('ok'); } });
  t.after(() => restarted.close());
  const origin = new URL((await restarted.start()).url).origin;
  assert.equal((await fetch(origin + '/api/control/state', { headers: { cookie } })).status, 200);
  time += 31 * 86400000;
  assert.equal((await fetch(origin + '/api/control/state', { headers: { cookie } })).status, 401);
});


test('stop during startup cannot leave a listener exposed', async t => {
  const f = await fixture(t); await f.remote.stop();
  const start = f.remote.start().catch(error => assert.match(error.message, /取消/));
  await f.remote.stop();
  await start;
  assert.equal(f.remote.status().enabled, false);
  assert.equal(f.remote.status().url, '');
});

test('chat-only pairing cannot be promoted by the client or access coding routes', async t => {
 const f=await fixture(t);const grant=f.remote.pair({scope:'chat',roomIds:['family']});
 const paired=await f.request('/pair',{method:'POST',headers:{origin:f.origin,'content-type':'application/json'},body:JSON.stringify({code:grant.code,scope:'control',roomIds:['private']})});
 assert.equal(paired.headers.get('location'),'/group');const cookie=paired.headers.get('set-cookie').split(';')[0];
 for(const path of ['/control','/api/control/state','/api/control/events'])assert.equal((await f.request(path,{headers:{cookie}})).status,403);
 assert.equal((await f.request('/api/control/action',{method:'POST',headers:{cookie,origin:f.origin},body:'{}'})).status,403);
 assert.equal((await f.request('/group',{headers:{cookie}})).status,200);assert.equal((await f.request('/api/group/state',{headers:{cookie}})).status,200);
 const d=f.remote.status().devices[0];assert.equal(d.scope,'chat');assert.deepEqual(d.roomIds,['family']);
 f.remote.revoke(d.id);assert.equal((await f.request('/api/group/state',{headers:{cookie}})).status,401);
});
