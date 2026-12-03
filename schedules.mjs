// Scheduled tasks: "every day at 08:00 ask Nayuta to summarize WeChat", "every 60 minutes check X".
// Stored in ~/.power/schedules.json; each task keeps one thread so its history reads like a normal chat.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

// Is task s due at time `now`? daily: at/after HH:MM on chosen weekdays, once per day. monthly: same, on day 1–28. every: N minutes apart.
export function isDue(s, now = new Date()) {
  if (!s.enabled) return false;
  const last = s.lastRun ? new Date(s.lastRun) : null;
  if (s.when?.type === 'every') return !last || now - last >= Math.max(5, Number(s.when.minutes) || 60) * 60000;
  const [h, m] = String(s.when?.time ?? '08:00').split(':').map(Number);
  const days = s.when?.days?.length ? s.when.days : [0, 1, 2, 3, 4, 5, 6];
  if (s.when?.type === 'monthly' ? now.getDate() !== Number(s.when.day) : !days.includes(now.getDay())) return false;
  const at = new Date(now); at.setHours(h, m, 0, 0);
  return now >= at && (!last || last < at);
}

// Daily agent-turn budget so a 5-minute schedule (or many schedules, with retries) cannot silently burn subscription limits or API spend.
// A turn is one attempt to run a scheduled task, whatever its group size. Per-turn wall-clock limits live in runTurn (turnTimeoutMin).
export const MAX_TURNS_PER_SCHEDULE_PER_DAY = 24, MAX_TURNS_PER_DAY = 96;

export function createScheduler({ home, prepareChat, runChat, running, notify, log = () => {}, maxPerSchedule = MAX_TURNS_PER_SCHEDULE_PER_DAY, maxPerDay = MAX_TURNS_PER_DAY }) {
  const file = join(home, 'schedules.json');
  const usageFile = join(home, 'schedule-usage.json'), today = (now = new Date()) => now.toLocaleDateString('en-CA'), capNoticeDay = new Map();
  // Reserve one turn for schedule id; false when its own or the global daily cap is used up.
  function spendTurn(id, now = new Date()) {
    let u; try { u = JSON.parse(readFileSync(usageFile, 'utf8')); } catch { u = {}; }
    if (u.day !== today(now)) u = { day: today(now), total: 0, by: {} };
    if (u.total >= maxPerDay || (u.by[id] || 0) >= maxPerSchedule) return false;
    u.total++; u.by[id] = (u.by[id] || 0) + 1;
    writeFileSync(usageFile, JSON.stringify(u)); return true;
  }
  const load = () => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return []; } };
  const save = (list) => writeFileSync(file, JSON.stringify(list, null, 1));
  const busy = new Set();

  const due = isDue;

  const blocked = s => {
    if (busy.has(s.id) || running.has(s.thread)) return true;
    try{if(JSON.parse(readFileSync(join(home,'pending-logins.json'),'utf8')).some(q=>q.thread===s.thread))return true;}catch{}
    try { return JSON.parse(readFileSync(join(home,'threads',`${s.thread}.json`),'utf8')).task?.status === 'waiting_user'; } catch { return false; }
  };
  // Three blocked/failed runs in a row pause the schedule, so a job that can no
  // longer succeed stops spending an agent turn every day. Returns true if it paused.
  const PAUSE_AFTER = 3;
  function streak(id, bad) {
    const list = load(), x = list.find((y) => y.id === id);
    if (!x) return false;
    x.badStreak = bad ? (x.badStreak || 0) + 1 : 0;
    const pause = x.badStreak >= PAUSE_AFTER && x.enabled !== false;
    if (pause) x.enabled = false;
    save(list);
    if (pause) notify(`⏰ ${x.name} 已自动暂停`, `连续 ${PAUSE_AFTER} 次被阻止或失败。检查原因后在定时任务里重新开启。`);
    return pause;
  }
  async function run(s) {
    if (blocked(s)) return;
    busy.add(s.id);
    const list = load(), cur = list.find((x) => x.id === s.id);
    if (cur) { cur.lastRun = new Date().toISOString(); save(list); }
    try {
      const thread = s.thread && existsSync(join(home, 'threads', `${s.thread}.json`)) && !running.has(s.thread) ? s.thread : undefined;
      // A failed run is retried up to 3 times before the error is reported.
      let t, reply;
      for (let attempt = 1; ; attempt++) {
        try {
          if (!spendTurn(s.id)) throw Object.assign(new Error(`已达到今日自动运行上限（每个任务 ${maxPerSchedule} 次、全部任务 ${maxPerDay} 次），明天再继续`), { cap: true });
          const prep = prepareChat({ thread: thread ?? t?.id, text: s.text, char: s.char, members: s.members, mode: 'auto', source: 'schedule' });
          prep.scheduleId = s.id;
          const started=load(), current=started.find(x=>x.id===s.id);
          if(current){current.thread=prep.t.id;save(started);}
          if (!thread && !t) prep.t.title = `⏰ ${s.name}`;
          ({ t, reply } = await runChat(prep));
          if (s.sendPolicy || t.task?.status === 'waiting_user' || !t.events.findLast?.((e) => e.t === 'done')?.error || attempt >= 3) break;
        } catch (e) { if (e.cap || s.sendPolicy || attempt >= 3) throw e; }
        await new Promise((r) => setTimeout(r, 30000 * attempt));
      }
      const after = load(), x = after.find((y) => y.id === s.id);
      if (x) { x.thread = t.id; x.lastResult = (t.task?.summary || t.task?.error || reply).slice(0, 2000); x.lastStatus=t.task?.status || 'completed'; save(after); }
      if (streak(s.id, ['blocked', 'failed'].includes(t.task?.status))) return;
      if(t.task?.status !== 'waiting_user') notify(`⏰ ${s.name}`, t.task?.summary || t.task?.error || reply || '完成了', t.id);
    } catch (e) {
      log(`schedule ${s.name}: ${e.message}`);
      if (!e.cap && streak(s.id, true)) return;
      if (e.cap) { if (capNoticeDay.get(s.id) === today()) return; capNoticeDay.set(s.id, today()); } // one notice per day, not one per tick
      notify(`⏰ ${s.name} 失败了`, s.sendPolicy ? `任务已停止以避免重复发布：${e.message}` : `重试 3 次仍失败：${e.message}`);
    } finally { busy.delete(s.id); }
  }

  const timer=setInterval(() => { for (const s of load()) if (due(s)) run(s); }, 30000);timer.unref();

  return {
    list: load,
    recordResult(id,t,reply){const list=load(),s=list.find(x=>x.id===id);if(s){s.thread=t.id;s.lastStatus=t.task?.status||'completed';s.lastResult=(t.task?.summary||t.task?.error||reply||'').slice(0,2000);save(list);}},
    close: () => clearInterval(timer),
    upsert(b, {allowSendPolicy=false}={}) {
      const list = load(), s = list.find((x) => x.id === b.id) ?? { id: randomUUID().slice(0, 8), enabled: true };
      Object.assign(s, {
        name: String(b.name ?? s.name ?? '定时任务').slice(0, 40), text: String(b.text ?? s.text ?? '').slice(0, 4000),
        char: b.members?.length > 1 ? undefined : b.char ?? s.char, members: b.members?.length > 1 ? b.members.slice(0, 8) : undefined,
        when: b.when ?? s.when ?? { type: 'daily', time: '08:00' }, enabled: b.enabled ?? s.enabled,
      });
      if (b.enabled === true) s.badStreak = 0;   // turning it back on starts the count again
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
    runNow(id) { const s = load().find((x) => x.id === id); if (!s || blocked(s)) return false; void run(s); return true; },
    // The host grants this scope, never an agent tool argument. Reserve before any external write.
    // dryRun only checks scope and the daily limit, without reserving the grant (used before the human sees the card).
    authorizeSend(id, request, taskId, now=new Date(), {dryRun=false}={}) {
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
      if(dryRun)return true;
      s.sendGrant={day,hash,taskId,at:now.toISOString()};save(list);return true;
    },
    due,
  };
}
