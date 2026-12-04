import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createJobs, LIMIT_RE } from './jobs.mjs';
const temp=t=>{const p=mkdtempSync(join(tmpdir(),'power-recovery-'));t.after(()=>rmSync(p,{recursive:true,force:true}));return p;};
const tick=()=>new Promise(r=>setTimeout(r,20));
test('restart preserves child thread, checkpoint and directory; resume runs once',async t=>{
 const home=temp(t);const saved={id:'task',parent:'p',char:'c',prompt:'do it',title:'T',status:'running',dir:home,isolate:false,childThread:'thread',checkpoint:{text:'already wrote file'}};
 writeFileSync(join(home,'jobs.json'),JSON.stringify([saved]));let runs=0,finish;
 const jobs=createJobs({home,stop:()=>{},run:async j=>{runs++;assert.equal(j.childThread,'thread');assert.equal(j.checkpoint.text,'already wrote file');await new Promise(r=>finish=r);return {text:'ok'};}});
 assert.equal(jobs.list()[0].status,'interrupted');assert.equal(runs,0);
 await jobs.resume('task');await assert.rejects(async()=>jobs.resume('task'),/运行|恢复/);assert.equal(runs,1);finish();await tick();assert.equal(jobs.list()[0].status,'completed');
});
test('cancelled task cannot resume until the previous runner finishes; late result cannot complete it',async t=>{
 const home=temp(t);let finish;
 const jobs=createJobs({home,stop:()=>{},run:async(j,onThread)=>{onThread('thread');await new Promise(r=>finish=r);return {text:'late'};}});
 const [j]=await jobs.start({parent:'p',dir:home,isolate:false,tasks:[{prompt:'test'}]});jobs.cancel(j.id);
 await assert.rejects(async()=>jobs.resume(j.id),/结束|运行/);finish();await tick();assert.equal(jobs.list()[0].status,'cancelled');assert.equal(jobs.list()[0].result,'late');
});
test('restart reconciles a durable completed child without executing again',t=>{
 const home=temp(t);writeFileSync(join(home,'jobs.json'),JSON.stringify([{id:'task',status:'running',childThread:'thread'}]));
 const jobs=createJobs({home,run:()=>{throw Error('must not run');},stop:()=>{},recover:()=>({text:'saved answer',error:null})});
 assert.equal(jobs.list()[0].status,'completed');assert.equal(jobs.list()[0].result,'saved answer');
});
test('corrupt metadata is preserved instead of silently losing all tasks',t=>{
 const home=temp(t),path=join(home,'jobs.json');writeFileSync(path,'{bad');assert.throws(()=>createJobs({home}),/任务记录/);assert.equal(readFileSync(path,'utf8'),'{bad');
});
test('observer errors cannot turn successful tasks into failures',async t=>{
 const home=temp(t);const jobs=createJobs({home,stop:()=>{},onUpdate:()=>{throw Error('UI unavailable');},run:async()=>({text:'ok'})});
 await jobs.start({dir:home,isolate:false,tasks:[{prompt:'test'}]});await tick();assert.equal(jobs.list()[0].status,'completed');
});
test('checkpoint progress persists without repeating job transition notifications',async t=>{
 const home=temp(t),updates=[];
 const jobs=createJobs({home,onUpdate:j=>updates.push(j.status),run:async(j,onThread,checkpoint)=>{
  onThread('thread');
  checkpoint({text:'first'});
  checkpoint({text:'latest'});
  return {text:'done'};
 }});
 await jobs.start({dir:home,isolate:false,tasks:[{prompt:'test'}]});
 await jobs.wait();
 const saved=JSON.parse(readFileSync(join(home,'jobs.json'),'utf8'))[0];
 assert.equal(saved.checkpoint.text,'latest');
 assert.deepEqual(updates,['queued','starting','running','running','completed']);
});
test('recovery refuses a still-live original process before queuing another attempt',async t=>{
 const home=temp(t);writeFileSync(join(home,'jobs.json'),JSON.stringify([{id:'task',status:'running',dir:home}]));let alive=true;
 const jobs=createJobs({home,run:async()=>({text:'done'}),beforeResume:()=>{if(alive)throw Error('旧执行进程仍在运行');}});
 await assert.rejects(jobs.resume('task'),/旧执行进程/);assert.equal(jobs.list()[0].status,'interrupted');alive=false;await jobs.resume('task');await tick();assert.equal(jobs.list()[0].status,'completed');
});
test('one unreadable thread cannot prevent other tasks from loading',t=>{
 const home=temp(t);writeFileSync(join(home,'jobs.json'),JSON.stringify([{id:'task',status:'running'}]));
 const jobs=createJobs({home,recover:()=>{throw Error('bad thread JSON');}});assert.equal(jobs.list()[0].status,'interrupted');assert.match(jobs.list()[0].error,/bad thread JSON/);
});
test('removing a worktree reserves the task before awaiting Git and rejects resume',async t=>{
 const { mkdirSync }=await import('node:fs');const { git }=await import('./review.mjs');
 const home=temp(t),dir=join(home,'repo');mkdirSync(dir);await git(dir,['init']);await git(dir,['config','user.email','test@example.invalid']);await git(dir,['config','user.name','Test']);writeFileSync(join(dir,'a'),'before');await git(dir,['add','.']);await git(dir,['commit','-m','initial']);
 let removeStarted,release;const barrier=new Promise(r=>removeStarted=r),gate=new Promise(r=>release=r);
 const jobs=createJobs({home,run:async()=>({error:'interrupted'}),workspaces:{start:async()=>({}),stop:async()=>{},remove:async()=>{removeStarted();await gate;}}});
 const [j]=await jobs.start({dir,tasks:[{prompt:'test'}],environment:'docker'});await jobs.wait(undefined,undefined,5);while(jobs.list()[0].busy)await tick();
 const removing=jobs.removeWorktree(j.id);await barrier;try{await assert.rejects(jobs.resume(j.id),/运行|结束|操作/);}finally{release();await removing;}
 assert.equal(jobs.list()[0].removed,true);
});
test('team jobs cannot bypass coordinator using generic resume, and reuse checks the original process',async t=>{
 const home=temp(t),team={teamId:'team',memberId:'a'};let alive=false;
 const jobs=createJobs({home,run:async()=>({status:'blocked'}),beforeResume:()=>{if(alive)throw Error('旧执行进程仍在运行');}});
 const [j]=await jobs.start({dir:home,isolate:false,tasks:[{prompt:'work'}],team});await tick();
 await assert.rejects(jobs.resume(j.id),/团队/);
 alive=true;await assert.rejects(jobs.start({dir:home,isolate:false,tasks:[{prompt:'retry'}],team,reuse:jobs.list()[0]}),/旧执行进程/);
});
test('host-only team dispatch supports bounded long goals while ordinary jobs retain their limit',async t=>{
 const home=temp(t),jobs=createJobs({home,run:async()=>({status:'answered',verified:true})});
 const prompt='a'.repeat(20000);await jobs.start({dir:home,isolate:false,tasks:[{prompt}],team:{teamId:'t',memberId:'a'}});
 await assert.rejects(jobs.start({dir:home,isolate:false,tasks:[{prompt}]}));await tick();
});
test('usage-limit result requeues with retryAt instead of blocking, then retries',async t=>{
 const home=temp(t);let runs=0;
 const jobs=createJobs({home,stop:()=>{},run:async()=>++runs===1?{limited:"You've hit your 5-hour limit"}:{text:'ok'}});
 const [j]=await jobs.start({parent:'p',dir:home,isolate:false,tasks:[{prompt:'x'}]});await tick();
 let s=jobs.list()[0];assert.equal(s.status,'queued');assert.ok(s.retryAt>Date.now());assert.equal(runs,1);
 const again=createJobs({home,stop:()=>{},run:async()=>({text:'ok'}),recover:()=>{throw Error('must not recover a waiting job');}});
 assert.equal(again.list()[0].status,'queued');
 s.retryAt=0;writeFileSync(join(home,'jobs.json'),JSON.stringify([{...s,retryAt:Date.now()-1}]));
 const third=createJobs({home,stop:()=>{},run:async()=>({text:'ok'})});third.pump();await tick();
 assert.equal(third.list()[0].status,'completed');assert.equal(third.list()[0].attempt,2);
});
test('planned restart preserves the retry deadline of a job waiting for quota',async t=>{
 const home=temp(t),path=join(home,'jobs.json'),retryAt=Date.now()+600000;
 const scheduled={id:'scheduled',status:'interrupted',retryAt,error:'Power 正在关闭；工作目录和对话检查点已保留'};
 writeFileSync(path,JSON.stringify([scheduled]));
 const jobs=createJobs({home,run:()=>assert.fail('Quota wait is still active')});
 jobs.pump();
 assert.equal(jobs.list()[0].status,'queued');
 await jobs.close();
 assert.equal(JSON.parse(readFileSync(path,'utf8'))[0].retryAt,retryAt);
 assert.equal(jobs.list()[0].status,'queued');
});
test('provider reset determines retry and moves an old waiting job forward on startup',async t=>{
 const home=temp(t),reset=Date.now()+600000;
 const jobs=createJobs({home,run:async()=>({limited:'Quota denied',quota:{resetsAt:reset}})});
 await jobs.start({dir:home,isolate:false,tasks:[{prompt:'test'}]});await tick();
 assert.equal(jobs.list()[0].status,'queued');
 assert.equal(jobs.list()[0].retryAt,reset);
 await jobs.close();
 const later=reset+600000,reopened=createJobs({home,knownQuotaReset:()=>later});
 assert.equal(reopened.list()[0].retryAt,later);
 assert.ok(LIMIT_RE.test("You've hit your 5-hour limit · resets 2pm"));
 assert.ok(!LIMIT_RE.test('GitHub API rate limit reached'));
});
test('isolated worktree shares the repo node_modules and stays git-clean',async t=>{
 const {execFileSync}=await import('node:child_process');const {mkdirSync,existsSync}=await import('node:fs');
 const home=temp(t),repo=temp(t);const g=(...a)=>execFileSync('git',['-C',repo,...a],{encoding:'utf8'});
 g('init','-q');writeFileSync(join(repo,'.gitignore'),'node_modules/\n');g('add','.');g('-c','user.email=t@t','-c','user.name=t','commit','-qm','init');
 mkdirSync(join(repo,'node_modules','dep'),{recursive:true});writeFileSync(join(repo,'node_modules','dep','index.js'),'1');
 let seen;const jobs=createJobs({home,stop:()=>{},run:async j=>{seen={dep:existsSync(join(j.dir,'node_modules','dep','index.js')),status:execFileSync('git',['-C',j.dir,'status','--porcelain'],{encoding:'utf8'})};return {text:'ok'};}});
 await jobs.start({dir:repo,isolate:true,tasks:[{prompt:'test'}]});for(let n=0;n<50&&!seen;n++)await tick();
 assert.deepEqual(seen,{dep:true,status:''});
});
