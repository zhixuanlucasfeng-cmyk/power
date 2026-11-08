// Remote chat over SSH: a real Power server, a fake `ssh` that records the host and runs the remote command locally.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url)), home = mkdtempSync(join(tmpdir(), 'power-ssh-'));
const port = 4900 + Math.floor(Math.random() * 90), url = `http://127.0.0.1:${port}`;
const script = (name, body) => { const f = join(home, name); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };
const api = async (path, body) => (await fetch(url + path, body ? { method: 'POST', body: JSON.stringify(body) } : {})).json();
let server;
before(async () => {
  writeFileSync(join(home, 'settings.json'), JSON.stringify({ personaPack: 'default', notify: false }));
  writeFileSync(join(home, 'ssh_config'), 'Host devbox\n  HostName 10.0.0.2\n');
  const ssh = script('ssh', `while [ $# -gt 2 ]; do shift; done\necho "$1" > ${join(home, 'ssh.host')}\nexec sh -c "$2"`);
  server = spawn(process.execPath, [join(DIR, 'app.mjs')], { env: { ...process.env, POWER_HOME: home, POWER_PORT: String(port), POWVY_SSH_BIN: ssh, POWVY_SSH_CONFIG: join(home, 'ssh_config') }, stdio: 'ignore' });
  for (let i = 0; i < 200; i++) { try { if ((await fetch(url + '/api/meta')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 100)); }
  await api('/api/custom', { name: 'where', bin: script('where.sh', 'printf "ran in %s" "$(pwd)"'), args: '{prompt}' });
});
after(() => server?.kill());

test('remote chat runs the agent in the remote folder through ssh; unknown hosts are refused', async () => {
  assert.deepEqual((await api('/api/ssh/hosts')).hosts, ['devbox']);
  const meta = await api('/api/meta'), char = Object.entries(meta.chars).find(([, c]) => c.engine === 'custom' || /where/i.test(c.name))?.[0];
  assert.ok(char, 'custom agent registered');
  const remote = join(home, 'remote dir'); mkdirSync(remote);
  const bad = await fetch(url + '/api/send', { method: 'POST', body: JSON.stringify({ text: 'hi', char, host: 'evil.com', dir: remote }) });
  assert.match(await bad.text(), /ssh\/config/);
  const r = await fetch(url + '/api/send', { method: 'POST', body: JSON.stringify({ text: 'hi', char, host: 'devbox', dir: remote }) });
  const events = (await r.text()).trim().split('\n').map((l) => JSON.parse(l));
  assert.match(events.filter((e) => e.t === 'text').map((e) => e.d).join(''), new RegExp('ran in ' + remote.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(readFileSync(join(home, 'ssh.host'), 'utf8').trim(), 'devbox');
});
