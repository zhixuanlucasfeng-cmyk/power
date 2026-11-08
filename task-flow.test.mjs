import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginTask, recoverTask, settleTask, taskAction, reviewTask } from './task-flow.mjs';
import { createArtifacts } from './artifacts.mjs';

test('real checks gate delivery, changed files are rejected, recovery retains work', async t => {
  const dir=mkdtempSync(join(tmpdir(),'power-flow-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const thread={dir,events:[]};beginTask(thread,'Create a report');
  const events=[],ctx={thread,roots:[dir],artifacts:createArtifacts(dir),emit:e=>events.push(structuredClone(e)),signal:new AbortController().signal};
  await assert.rejects(taskAction(ctx,{action:'finish',summary:'done'}),/检查/);
  const bad=await taskAction(ctx,{action:'check',name:'test',command:'exit 7',seconds:2});assert.equal(bad.exitCode,7);
  await assert.rejects(taskAction(ctx,{action:'finish',summary:'done'}),/检查/);
  const good=await taskAction(ctx,{action:'check',name:'test',command:'echo checked',seconds:2});assert.equal(good.status,'passed');assert.match(good.output,/checked/);
  const path=join(dir,'result.txt');writeFileSync(path,'Result');
  await taskAction(ctx,{action:'check',name:'file',path});writeFileSync(path,'Changed');
  await assert.rejects(taskAction(ctx,{action:'finish',summary:'done',path}),/变更/);
  await taskAction(ctx,{action:'check',name:'final file',path});
  await taskAction(ctx,{action:'finish',summary:'done',path});
  assert.equal(thread.task.status,'delivering');settleTask(thread);assert.equal(thread.task.status,'completed');
  assert.ok(thread.task.artifact.id);assert.ok(events.some(e=>e.t==='artifact'));
  const id=thread.task.id;thread.task.status='running';recoverTask(thread);assert.equal(thread.task.status,'interrupted');
  beginTask(thread,'',true);assert.equal(thread.task.id,id);assert.equal(thread.task.attempt,2);assert.equal(thread.task.goal,'Create a report');
  await assert.rejects(taskAction(ctx,{action:'finish',summary:'done'}),/检查/);
  settleTask(thread);assert.equal(thread.task.status,'needs_review');
});

test('timeout, cancellation and unsupported delivery never become success',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'power-flow-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const thread={dir,events:[]};beginTask(thread,'Check');const controller=new AbortController();
  const ctx={thread,roots:[dir],emit:()=>{},signal:controller.signal};
  const cmd=`"${process.execPath}" -e "setTimeout(()=>{},10000)"`;
  const timed=await taskAction(ctx,{action:'check',name:'timeout',command:cmd,seconds:0.1});assert.equal(timed.status,'failed');assert.match(timed.output,/超时/);
  const pending=taskAction(ctx,{action:'check',name:'stop',command:cmd,seconds:10});setTimeout(()=>controller.abort(),100);
  assert.equal((await pending).status,'interrupted');settleTask(thread,{stopped:true});assert.equal(thread.task.status,'interrupted');
  beginTask(thread,'Hi');await taskAction({...ctx,signal:new AbortController().signal},{action:'finish',kind:'answer',summary:'Hello'});settleTask(thread);assert.equal(thread.task.status,'answered');
  thread.task.status='interrupted';thread.task.checks.push({runner:{pid:process.pid}});
  assert.throws(()=>beginTask(thread,'',true),/旧检查进程/);
  assert.throws(()=>beginTask(thread,'a new message'),/旧检查进程/);
});

test('bounded check history never drops an unresolved failure',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'power-flow-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'result.txt');writeFileSync(path,'result');const thread={dir};beginTask(thread,'check all');
  const ctx={thread,roots:[dir],emit:()=>{},signal:new AbortController().signal};
  await taskAction(ctx,{action:'check',name:'unresolved',command:'exit 1'});
  for(let i=0;i<39;i++)await taskAction(ctx,{action:'check',name:'file '+i,path});
  await assert.rejects(taskAction(ctx,{action:'check',name:'overflow',path}),/40/);
  await assert.rejects(taskAction(ctx,{action:'finish',summary:'not done'}),/检查/);
  await taskAction(ctx,{action:'check',name:'unresolved',command:'echo fixed'});
  await taskAction(ctx,{action:'finish',summary:'done'});settleTask(thread);assert.equal(thread.task.status,'completed');
});

test('workflow review rejects incomplete delivery and files changed after finish',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'power-review-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const thread={dir};beginTask(thread,'report');
 assert.equal(reviewTask(thread).ok,false);
 const path=join(dir,'report.txt');writeFileSync(path,'checked result');
 const ctx={thread,roots:[dir],artifacts:createArtifacts(dir),emit:()=>{},signal:new AbortController().signal};
 await taskAction(ctx,{action:'check',path});await taskAction(ctx,{action:'finish',path,summary:'Done'});
 assert.equal(reviewTask(thread).ok,true);
 writeFileSync(path,'unchecked changes');assert.equal(reviewTask(thread).ok,false);
 beginTask(thread,'hello');await taskAction(ctx,{action:'finish',kind:'answer',summary:'Hello'});
 assert.equal(reviewTask(thread).ok,true);
 thread.task.checks.push({attempt:1,status:'failed'});assert.equal(reviewTask(thread).ok,false);
});

test('recovery preserves the Agno run and marks its active stage interrupted',()=>{
 const thread={dir:'/tmp'};beginTask(thread,'local work');
 thread.task.workflow={engine:'agno',runId:'persisted-run',stages:{execute:'completed',review:'running'}};
 recoverTask(thread);
 assert.equal(thread.task.workflow.runId,'persisted-run');
 assert.equal(thread.task.workflow.stages.execute,'completed');
 assert.equal(thread.task.workflow.stages.review,'interrupted');
});
