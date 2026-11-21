// Scheduled tasks: "every day at 08:00 ask Nayuta to summarize WeChat", "every 60 minutes check X".
// Stored in ~/.power/schedules.json; each task keeps one thread so its history reads like a normal chat.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

// Is task s due at time `now`? daily: at/after HH:MM on chosen weekdays, once per day. monthly: same, on day 1–28. every: N minutes apart.
export function isDue(s, now = new Date()) {
  if (!s.enabled) return false;
  if (s.notBefore && now < new Date(s.notBefore)) return false;
  const last = s.lastRun ? new Date(s.lastRun) : null;
  if (s.when?.type === 'every') return !last || now - last >= Math.max(5, Number(s.when.minutes) || 60) * 60000;
  const [h, m] = String(s.when?.time ?? '08:00').split(':').map(Number);
  const days = s.when?.days?.length ? s.when.days : [0, 1, 2, 3, 4, 5, 6];
  if (s.when?.type === 'monthly' ? now.getDate() !== Number(s.when.day) : !days.includes(now.getDay())) return false;
  const at = new Date(now); at.setHours(h, m, 0, 0);
  return now >= at && (!last || last < at);
}

export function createScheduler({ home, prepareChat, runChat, running, notify, dispatchTeam, teamBlocked = () => false, log = () => {} }) {
  const file = join(home, 'schedules.json');
  const load = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return []; } };
  const save = (list) => writeFileSync(file, JSON.stringify(list, null, 1));
  const busy = new Set();
  const previous = load(); let recovered = false;
  for (const s of previous) for (const run of s.runs || []) if (run.status === 'running') {
    run.status = 'interrupted'; run.result = 'Power Grok Bot 服务中断；请检查聊天后再运行。'; run.finished = new Date().toISOString();
    if (s.runs[0] === run) { s.lastStatus = run.status; s.lastResult = run.result; }
    recovered = true;
  }
  if (recovered) save(previous);

  const due = isDue;

  const blocked = s => {
    if (busy.has(s.id)) return true;
    if (s.teamId) return teamBlocked(s);
    if (running.has(s.thread)) return true;
    try{if(JSON.parse(readFileSync(join(home,'pending-logins.json'),'utf8')).some(q=>q.thread===s.thread))return true;}catch{}
    try { return JSON.parse(readFileSync(join(home,'threads',`${s.thread}.json`),'utf8')).task?.status === 'waiting_user'; } catch { return false; }
  };
  async function run(s) {
    if (blocked(s)) return;
    busy.add(s.id);
    const list = load(), cur = list.find((x) => x.id === s.id);
    const runId = randomUUID();
    if (cur) { cur.lastRun = new Date().toISOString(); cur.runs = [{ id: runId, started: cur.lastRun, status: 'running' }, ...(cur.runs || [])].slice(0, 20); save(list); }
    try {
      if (s.teamId) {
        if (!dispatchTeam) throw Error('团队调度未连接');
        const result = await dispatchTeam(s, runId);
        const after = load(), x = after.find(y => y.id === s.id);
        if (x) { x.lastStatus = 'queued'; x.lastResult = String(result || '已送交队长，等待员工执行与核验').slice(0, 2000); Object.assign(x.runs?.find(r => r.id === runId) || {}, { status:'queued', result:x.lastResult, finished:new Date().toISOString() }); save(after); }
        return;
      }
      const thread = s.thread && existsSync(join(home, 'threads', `${s.thread}.json`)) && !running.has(s.thread) ? s.thread : undefined;
      // Employee work can have side effects; a failed turn stays visible for review instead of repeating it blindly.
      const maxAttempts = s.id.startsWith('employee-') ? 1 : 3;
      let t, reply;
      for (let attempt = 1; ; attempt++) {
        try {
          const prep = prepareChat({ thread: thread ?? t?.id, text: s.text, char: s.char, members: s.members, dir: s.dir, mode: s.mode === 'all' ? 'all' : 'auto', source: 'schedule' });
          prep.scheduleId = s.id;
          const started=load(), current=started.find(x=>x.id===s.id);
          if(current){current.thread=prep.t.id;save(started);}
          if (!thread && !t) prep.t.title = `⏰ ${s.name}`;
          ({ t, reply } = await runChat(prep));
          if (s.sendPolicy || t.task?.status === 'waiting_user' || !t.events.findLast?.((e) => e.t === 'done')?.error || attempt >= maxAttempts) break;
        } catch (e) { if (s.sendPolicy || attempt >= maxAttempts) throw e; }
        await new Promise((r) => setTimeout(r, 30000 * attempt));
      }
      const after = load(), x = after.find((y) => y.id === s.id);
      if (x) { const error = t.events.findLast?.(e => e.t === 'done')?.error; x.thread = t.id; x.lastResult = String(t.task?.error || error || t.task?.summary || reply || '').slice(0, 2000); x.lastStatus = error || t.task?.error ? 'failed' : t.task?.status || 'completed'; Object.assign(x.runs?.find(r => r.id === runId) || {}, { status:x.lastStatus, result:x.lastResult, thread:t.id, finished:new Date().toISOString() }); save(after); }
      if(t.task?.status !== 'waiting_user') notify(`⏰ ${s.name}${x?.lastStatus === 'failed' ? ' 失败了' : ''}`, x?.lastResult || '完成了', t.id);
    } catch (e) {
      const after = load(), x = after.find((y) => y.id === s.id);
      if (x) { x.lastStatus = 'failed'; x.lastResult = String(e.message || e).slice(0, 2000); Object.assign(x.runs?.find(r => r.id === runId) || {}, { status:'failed', result:x.lastResult, finished:new Date().toISOString() }); save(after); }
      log(`schedule ${s.name}: ${e.message}`);
      notify(`⏰ ${s.name} 失败了`, s.sendPolicy ? `任务已停止以避免重复发布：${e.message}` : `${s.id.startsWith('employee-') ? '已停止以避免重复执行' : '重试 3 次仍失败'}：${e.message}`);
    } finally { busy.delete(s.id); }
  }

  const timer=setInterval(() => { for (const s of load()) if (due(s)) run(s); }, 30000);timer.unref();

  return {
    list: load,
    recordResult(id,t,reply){const list=load(),s=list.find(x=>x.id===id);if(s){s.thread=t.id;s.lastStatus=t.task?.status||'completed';s.lastResult=(t.task?.summary||t.task?.error||reply||'').slice(0,2000);save(list);}},
    close: () => clearInterval(timer),
    upsert(b, {allowSendPolicy=false}={}) {
      const list = load(), id = /^[\w-]{1,80}$/.test(b.id||'') ? b.id : randomUUID().slice(0, 8), s = list.find((x) => x.id === id) ?? { id, enabled: true };
      if (b.dir && (!isAbsolute(b.dir) || !existsSync(b.dir))) throw Error('工作文件夹必须是存在的绝对路径');
      Object.assign(s, {
        name: String(b.name ?? s.name ?? '定时任务').slice(0, 40), text: String(b.text ?? s.text ?? '').slice(0, 4000),
        char: b.members?.length > 1 ? undefined : b.char ?? s.char, members: b.members?.length > 1 ? b.members.slice(0, 8) : undefined,
        when: b.when ?? s.when ?? { type: 'daily', time: '08:00' }, enabled: b.enabled ?? s.enabled, dir: b.dir ?? s.dir,
        teamId: b.teamId ?? s.teamId,
        mode: b.mode === 'all' ? 'all' : b.mode === 'auto' ? 'auto' : s.mode ?? 'auto',
      });
      if(allowSendPolicy && Object.hasOwn(b,'sendPolicy')) {
        const p=b.sendPolicy;
        if(p!==null && (p?.platform!=='Reddit' || !/^[\w-]{3,20}$/.test(p.account||'') || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(p.domain||'') || p.maxPerDay!==1)) throw Error('仅支持指定 Reddit 账号/项目每天一篇的授权');
        if(p) new Intl.DateTimeFormat('en-CA',{timeZone:p.timezone}).format();
        s.sendPolicy=p;
      }
      if (!list.includes(s)) list.push(s);
      save(list);
      return s;
    },
    remove(id) { save(load().filter((x) => x.id !== id)); },
    runNow(id) { const s = load().find((x) => x.id === id); if (!s?.enabled || blocked(s)) return false; void run(s); return true; },
    // The host grants this scope, never an agent tool argument. Reserve before any external write.
    authorizeSend(id, request, taskId, now=new Date()) {
      const list=load(),s=list.find(x=>x.id===id);
      if(!s || !s.enabled) return false;
      const p=s.sendPolicy;if(!p)return null;
      const recipient=String(request.recipient||''),text=String(request.text||'');
      const urls=recipient.match(/https?:\/\/[^\s）)]+/g)||[];
      const target=urls.length===1?URL.parse(urls[0]):null;
      const account=recipient.match(/\bu\/([\w-]+)/)?.[1];
      const domains=(text.match(/https?:\/\/[^\s）)]+/g)||[]).map(u=>URL.parse(u)?.hostname);
      if(!taskId || request.platform!=='Reddit' || account!==p.account || !target || !['reddit.com','www.reddit.com','old.reddit.com'].includes(target.hostname) || !/^\/r\/[A-Za-z0-9_]+\/?$/.test(target.pathname) || !domains.includes(p.domain))return false;
      const day=new Intl.DateTimeFormat('en-CA',{timeZone:p.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
      const hash=createHash('sha256').update(JSON.stringify([request.platform,recipient,text])).digest('hex');
      if(s.sendGrant?.day===day)return s.sendGrant.taskId===taskId && s.sendGrant.hash===hash;
      s.sendGrant={day,hash,taskId,at:now.toISOString()};save(list);return true;
    },
    due,
  };
}
