#!/usr/bin/env node
// `power <command>` for you or an agent's shell (like Orca's CLI): parallel jobs, merge, GitHub, schedules, usage.
// Talks to the local Power server on 127.0.0.1; the server's origin checks still apply.
import { resolve } from 'node:path';
const PORT = process.env.POWER_PORT || 4545, base = `http://127.0.0.1:${PORT}`;
const HELP = `用法: power <命令>
  jobs                                       后台任务列表
  fanout "<任务>" --chars a,b,c [--dir 目录]   同一任务交给几个角色，各自独立工作目录
  job "<任务>" --char a [--dir 目录]           开始一个后台任务
  diff <任务ID> | merge <任务ID> [--message "提交信息"] | draft <任务ID>
  github [--dir 目录] | github issue|pr <编号> --char a [--dir 目录]
  schedules                                  定时任务
  usage                                      Claude / Codex 额度
  chars                                      可用角色`;
const argv = process.argv.slice(2), flags = {}, pos = [];
for (let i = 0; i < argv.length; i++) argv[i].startsWith('--') ? (flags[argv[i].slice(2)] = argv[++i]) : pos.push(argv[i]);
const dir = resolve(flags.dir || process.cwd());
async function call(path, body) {
  const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', origin: base }, body: body ? JSON.stringify(body) : undefined }).catch(() => { throw new Error('Power 服务没在运行：power service ensure'); });
  const d = await r.json().catch(() => ({})); if (!r.ok || d?.error) throw new Error(d?.error || `HTTP ${r.status}`); return d;
}
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));
const short = (j) => `${j.id.slice(0, 8)}  ${String(j.status).padEnd(12)} ${j.char || ''}  ${j.title || ''}`;
const findJob = async (id) => { const j = (await call('/api/jobs')).jobs.find((x) => x.id.startsWith(id || '-')); if (!j) throw new Error('找不到任务 ' + id); return j.id; };
const [cmd, a, b] = pos;
try {
  if (!cmd || cmd === 'help') out(HELP);
  else if (cmd === 'jobs') for (const j of (await call('/api/jobs')).jobs.slice(-20).reverse()) out(short(j));
  else if (cmd === 'chars') for (const c of (await call('/api/jobs')).characters) out(`${c.id}\t${c.name}`);
  else if (cmd === 'fanout' || cmd === 'job') {
    const chars = String(flags.chars || flags.char || '').split(',').filter(Boolean); if (!chars.length || !a) throw new Error('需要任务内容和 --char(s)');
    out((await call('/api/jobs', { dir, tasks: chars.map((char) => ({ char, prompt: a })), isolate: true, environment: 'host' })));
  } else if (['diff', 'draft', 'merge'].includes(cmd)) { const r = await call('/api/jobs', { action: cmd, id: await findJob(a), message: flags.message }); out(cmd === 'diff' ? r.text : r); }
  else if (cmd === 'github') out(a ? await call('/api/github', { dir, kind: a, number: Number(b), char: flags.char }) : await call('/api/github?dir=' + encodeURIComponent(dir)));
  else if (cmd === 'schedules') for (const s of await call('/api/schedules')) out(`${s.id}  ${s.enabled ? '开' : '关'}  ${s.name || s.text.slice(0, 50)}`);
  else if (cmd === 'usage') out(await call('/api/usage'));
  else { out(HELP); process.exitCode = 2; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
