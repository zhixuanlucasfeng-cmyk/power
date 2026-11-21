import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduler, isDue } from './schedules.mjs';

test('employee runs in its project, keeps one chat and records a completed run', async () => {
  const home = mkdtempSync(join(tmpdir(), 'power-employee-test-'));
  try {
    mkdirSync(join(home, 'threads'));
    const project = join(home, 'project'); mkdirSync(project);
    const first = { id:'employee-project', name:'Project lead', char:'makima', text:'Continue', dir:project, enabled:true, when:{ type:'daily', time:'09:00' } };
    writeFileSync(join(home, 'schedules.json'), JSON.stringify([first]));
    const seen = [], scheduler = createScheduler({ home, running:new Map(), notify:()=>{}, prepareChat:b=>{ seen.push(b); return { t:{ id:'thread-1', events:[] } }; }, runChat:async()=>({ t:{ id:'thread-1', task:{ status:'completed', summary:'Checked project' }, events:[{ t:'done' }] }, reply:'Checked project' }) });
    assert.equal(scheduler.runNow(first.id), true);
    for (let i=0;i<20;i++) { if (scheduler.list()[0].runs?.[0]?.status === 'completed') break; await new Promise(r=>setTimeout(r,10)); }
    const saved = scheduler.list()[0];
    assert.equal(seen[0].dir, project);
    assert.equal(saved.thread, 'thread-1');
    assert.equal(saved.runs[0].status, 'completed');
    assert.equal(saved.runs[0].result, 'Checked project');
    assert.equal(saved.runs[0].thread, 'thread-1');
    scheduler.upsert({ id:first.id, enabled:false, dir:project });
    assert.equal(scheduler.runNow(first.id), false);
    scheduler.close();
  } finally { rmSync(home, { recursive:true, force:true }); }
});

test('employee does not auto-run before its first scheduled time', () => {
  const s = { enabled:true, when:{ type:'daily', time:'09:00' }, notBefore:'2026-11-21T05:00:00.000Z' };
  assert.equal(isDue(s, new Date('2026-11-20T16:00:00.000Z')), false);
  assert.equal(isDue(s, new Date('2026-11-21T05:00:00.000Z')), true);
});

test('scheduled weapon team keeps members and discussion mode', async () => {
  const home = mkdtempSync(join(tmpdir(), 'power-weapon-test-'));
  try {
    mkdirSync(join(home, 'threads'));
    writeFileSync(join(home, 'schedules.json'), '[]');
    const seen = [];
    const scheduler = createScheduler({ home, running:new Map(), notify:()=>{}, prepareChat:b=>{ seen.push(b); return { t:{ id:'weapon-thread', events:[] } }; }, runChat:async()=>({ t:{ id:'weapon-thread', task:{ status:'completed' }, events:[{ t:'done' }] }, reply:'done' }) });
    const team = scheduler.upsert({ id:'employee-revenue-projects', name:'Revenue', members:['reze','katana','miri'], mode:'all', text:'Research', enabled:true, when:{ type:'daily', time:'10:00', days:[1] } });
    assert.equal(team.mode, 'all');
    assert.equal(scheduler.runNow(team.id), true);
    for (let i=0;i<20 && !seen.length;i++) await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(seen[0].members, ['reze','katana','miri']);
    assert.equal(seen[0].mode, 'all');
    scheduler.close();
  } finally { rmSync(home, { recursive:true, force:true }); }
});

test('failed employee turn is recorded as failed and is not repeated', async () => {
  const home = mkdtempSync(join(tmpdir(), 'power-employee-fail-'));
  try {
    mkdirSync(join(home, 'threads'));
    writeFileSync(join(home, 'schedules.json'), JSON.stringify([{ id:'employee-wechat', name:'WeChat', char:'reze', text:'Read', enabled:true, when:{type:'daily',time:'09:20'} }]));
    let calls = 0;
    const notices = [];
    const scheduler = createScheduler({ home, running:new Map(), notify:(...a)=>notices.push(a), prepareChat:()=>({t:{id:'thread-2',events:[]}}), runChat:async()=>{calls++;return {t:{id:'thread-2',task:{status:'completed'},events:[{t:'done',error:'Cua unavailable'}]},reply:''};} });
    assert.equal(scheduler.runNow('employee-wechat'), true);
    for (let i=0;i<20;i++) { if (scheduler.list()[0].runs?.[0]?.status === 'failed') break; await new Promise(r=>setTimeout(r,10)); }
    assert.equal(calls, 1);
    assert.equal(scheduler.list()[0].lastStatus, 'failed');
    assert.match(notices[0][0], /失败/);
    scheduler.close();
  } finally { rmSync(home, { recursive:true, force:true }); }
});
test('CEO review schedule queues a team message without claiming team work is complete',async()=>{
 const home=mkdtempSync(join(tmpdir(),'power-ceo-schedule-'));
 try{writeFileSync(join(home,'schedules.json'),'[]');let calls=0;
  const scheduler=createScheduler({home,running:new Map(),notify:()=>{},prepareChat:()=>{throw Error('must use team')},runChat:async()=>{throw Error('must use team')},dispatchTeam:(s,id)=>{calls++;assert.equal(s.teamId,'team-1');assert.ok(id);return 'queued for Makima';}});
  scheduler.upsert({id:'employee-ceo',name:'CEO review',teamId:'team-1',char:'makima',text:'Review tasks',enabled:true,when:{type:'every',minutes:60}});
  assert.equal(scheduler.runNow('employee-ceo'),true);
  for(let i=0;i<20&&scheduler.list()[0].runs?.[0]?.status!=='queued';i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(calls,1);assert.equal(scheduler.list()[0].lastStatus,'queued');scheduler.close();
 }finally{rmSync(home,{recursive:true,force:true});}
});
