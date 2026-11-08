import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createScheduler} from './schedules.mjs';
import {createAgentTools} from './agent-tools.mjs';
import {beginTask,settleTask} from './task-flow.mjs';

function home(t){const h=mkdtempSync(join(tmpdir(),'power-daily-'));t.after(()=>rmSync(h,{recursive:true,force:true}));return h;}
function scheduler(h,extras={}){return createScheduler({home:h,prepareChat:()=>{},runChat:()=>{},running:new Map(),notify(){},...extras});}
const policy={platform:'Reddit',account:'JaneDoe886',domain:'dryruncs.com',timezone:'Asia/Dubai',maxPerDay:1};
const post={platform:'Reddit',recipient:'u/JaneDoe886 new post https://www.reddit.com/r/IMadeThis/',text:'NAND example. I built https://dryruncs.com'};

test('schedule authorization is host-owned, scoped and persists a daily draft reservation',t=>{
 const h=home(t),s=scheduler(h);t.after(()=>s.close?.());
 const job=s.upsert({name:'Reddit',char:'himeno',text:'publish',sendPolicy:policy},{allowSendPolicy:true});
 assert.deepEqual(s.list()[0].sendPolicy,policy);
 s.upsert({id:job.id,sendPolicy:{...policy,domain:'evil.test'}});
 assert.deepEqual(s.list()[0].sendPolicy,policy,'agent edits must not broaden the user authorization');
 const now=new Date('2026-10-16T20:01:00Z');
 assert.equal(s.authorizeSend(job.id,{...post,platform:'email'},'task1',now),false);
 assert.equal(s.authorizeSend(job.id,{...post,recipient:'u/Other https://www.reddit.com/r/IMadeThis/'},'task1',now),false);
 assert.equal(s.authorizeSend(job.id,{...post,recipient:'u/JaneDoe886 https://www.reddit.com/r/IMadeThis/comments/abc/thread/'},'task1',now),false);
 assert.equal(s.authorizeSend(job.id,{...post,text:'https://dryruncs.com.evil.test'},'task1',now),false);
 assert.equal(s.authorizeSend(job.id,post,'task1',now),true);
 const restored=scheduler(h);t.after(()=>restored.close?.());
 assert.equal(restored.authorizeSend(job.id,post,'task1',now),true,'same draft in same resumed task');
 assert.equal(restored.authorizeSend(job.id,post,'task2',now),false,'new run cannot replay a reserved publication');
 assert.equal(restored.authorizeSend(job.id,{...post,text:post.text+' another'},'task1',now),false);
 assert.equal(restored.authorizeSend(job.id,post,'task2',new Date('2026-10-17T20:01:00Z')),true);
 restored.upsert({id:job.id,enabled:false});
 assert.equal(restored.authorizeSend(job.id,post,'task2',new Date('2026-10-17T20:01:00Z')),false);
 assert.equal(restored.authorizeSend('missing',post,'task1',now),false);
});

test('busy or login-paused schedule never forks a second thread or replays the whole publishing task',async t=>{
 const h=home(t);mkdirSync(join(h,'threads'));writeFileSync(join(h,'threads/existing.json'),'{}');
 writeFileSync(join(h,'schedules.json'),JSON.stringify([{id:'job',name:'Reddit',enabled:true,thread:'existing',sendPolicy:policy,text:'publish',when:{type:'daily',time:'10:00'}}]));
 const running=new Map([['existing',{}]]);let calls=0;let prepared;
 const s=scheduler(h,{running,prepareChat:b=>{prepared=b;return {t:{id:'existing'}};},runChat:async prep=>{calls++;assert.equal(prep.scheduleId,'job');return {t:{id:'existing',task:{status:'failed'},events:[{t:'done',error:'uncertain'}]},reply:'uncertain'};}});t.after(()=>s.close?.());
 assert.equal(s.runNow('job'),false);assert.equal(calls,0);
 running.clear();assert.equal(s.runNow('job'),true);
 await new Promise(r=>setTimeout(r,30));assert.equal(calls,1);assert.equal(prepared.thread,'existing');
 assert.equal(s.list()[0].lastStatus,'failed');
 writeFileSync(join(h,'threads/existing.json'),JSON.stringify({task:{status:'waiting_user'}}));
 assert.equal(s.runNow('job'),false);
});

test('login question survives model exit and process reload; reply resumes once',async t=>{
 const h=home(t),events=[];let resumes=0;
 const make=()=>createAgentTools({home:h,emit:(id,e)=>events.push(e),notify(){},browser:{call:async()=>({}),handoff:async()=>{},release(){}},resumeInput:async()=>{resumes++;}});
 const tools=make(),session=tools.start({thread:'thread',char:'himeno',dir:h});
 const pending=tools.call(session.token,'request_user_input',{kind:'login',question:'Complete CAPTCHA'});
 await new Promise(r=>setImmediate(r));
 session.close({preserveLogin:true});
 assert.equal(JSON.parse((await pending).content[0].text).pending,true);
 const restored=make(),q=restored.listQuestions()[0];assert.equal(q.kind,'login');assert.equal(q.suspended,true);
 await restored.answer(q.id,{answer:'已完成'});assert.equal(resumes,1);
 restored.completeQuestion(q.id,{answer:'已完成',cancelled:false});
 assert.equal(restored.listQuestions().length,0);assert.equal(make().listQuestions().length,0);
 await assert.rejects(async()=>restored.answer(q.id,{answer:'已完成'}),/处理|超时/);
});

test('waiting for login is not a failed Agno delivery and can resume the same task',()=>{
 const t={dir:'/tmp'};beginTask(t,'publish');const id=t.task.id;
 t.task.workflow={stages:{execute:'failed'}};
 settleTask(t,{waiting:true});assert.equal(t.task.status,'waiting_user');assert.equal(t.task.error,null);
 beginTask(t,'continue',true);assert.equal(t.task.id,id);assert.equal(t.task.attempt,2);
});

test('autopublish asks only for login, not routine draft decisions',async t=>{
 const h=home(t);let notified=false;
 const tools=createAgentTools({home:h,emit(){},notify(){notified=true;},browser:{release(){}}});
 const session=tools.start({thread:'scheduled',char:'himeno',dir:h,loginOnly:true});t.after(()=>session.close());
 const pending=tools.call(session.token,'request_user_input',{question:'Approve the new draft?'});
 await new Promise(r=>setImmediate(r));assert.equal(tools.listQuestions().length,0);assert.equal(notified,false);
 const reply=JSON.parse((await pending).content[0].text);assert.equal(reply.cancelled,true);
});
