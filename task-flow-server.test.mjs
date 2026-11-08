import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){const r=await fn();if(r)return r;await sleep(100);}throw Error('Timed out');}

test('chat executes, checks, delivers, notifies and resumes the same durable task after restart',{timeout:60000,skip:process.platform==='win32'},async t=>{
  const home=mkdtempSync(join(tmpdir(),'power-task-e2e-')),notices=[];
  const desktop=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;notices.push(JSON.parse(body));res.end('{}');});
  desktop.listen(0,'127.0.0.1');await once(desktop,'listening');
  writeFileSync(join(home,'desktop-connection.json'),JSON.stringify({endpoint:`http://127.0.0.1:${desktop.address().port}`,token:'test'}));
  writeFileSync(join(home,'settings.json'),JSON.stringify({notify:true,turnTimeoutMin:1}));
  const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
  const url=`http://127.0.0.1:${port}`;let server,orphan;
  const api=async(path,body)=>{const r=await fetch(url+'/api/'+path,body?{method:'POST',body:JSON.stringify(body)}:{});return r.json();};
  const chat=async(path,body)=>{const r=await fetch(url+'/api/'+path,{method:'POST',body:JSON.stringify(body)});return (await r.text()).trim().split('\n').map(JSON.parse);};
  const start=async()=>{server=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,POWER_HOME:home,POWER_PORT:String(port)},stdio:'ignore'});await until(async()=>{try{return (await fetch(url+'/api/meta')).ok;}catch{return false;}});};
  const stop=async()=>{const closed=once(server,'exit');server.kill('SIGKILL');await closed;};
  t.after(async()=>{if(orphan)try{process.kill(-orphan,'SIGKILL');}catch{}if(server?.exitCode===null&&server?.signalCode===null)await stop();await new Promise(r=>desktop.close(r));rmSync(home,{recursive:true,force:true});});
  const fixture=join(home,'fixture.mjs');
  writeFileSync(fixture,`#!${process.execPath}
import {writeFileSync,existsSync} from 'node:fs';import {join} from 'node:path';
const tool=async(args,name='task_result')=>{const r=await fetch('http://127.0.0.1:'+process.env.POWER_PORT+'/api/agent-tools',{method:'POST',headers:{Authorization:'Bearer '+process.env.POWER_TOOL_TOKEN},body:JSON.stringify({name,args})});const d=await r.json();if(!r.ok)throw Error(d.error);return JSON.parse(d.content[0].text);};
const prompt=process.argv[2],path=join(process.cwd(),'result.html');
if(prompt.includes('interrupt-fixture')&&!existsSync(path)){writeFileSync(path,'<h1>Saved before interruption</h1>');await tool({steps:[{step:'Create output',status:'completed'},{step:'Check and deliver',status:'in_progress'}]},'update_plan');await new Promise(r=>setTimeout(r,30000));}
if(!existsSync(path))writeFileSync(path,'<h1>Task result</h1>');
const check=await tool({action:'check',name:'content test',command:prompt.includes('fail-fixture')?'exit 9':process.execPath+' -e "console.log(123)"'});
if(check.status!=='passed'){console.log('Check failed; no success claimed');process.exit(0);}
await tool({action:'check',name:'result file',path});await tool({action:'finish',summary:'Created and checked result',path});console.log('Delivered');
`,{mode:0o755});
  await start();await api('custom',{name:'flow-fixture',bin:fixture,args:'{prompt}'});
  const events=await chat('send',{char:'c-flow-fixture',text:'Create a report',dir:home});
  const id=events.find(e=>e.t==='thread').id,thread=await api('thread/'+id);
  assert.equal(thread.task.status,'completed');assert.equal(thread.unread,true);assert.equal(thread.task.checks[0].exitCode,0);
  assert.match(await (await fetch(url+thread.task.artifact.url)).text(),/Task result/);
  await until(()=>notices.some(n=>n.args?.thread===id));assert.match(notices.find(n=>n.args?.thread===id).args.body,/任务完成/);
  let page;
  if(process.env.POWER_TEST_TASK_UI){
    const {chromium}=await import('playwright-core');
    const browser=await chromium.launch({executablePath:process.env.POWER_TEST_CHROME||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
    t.after(()=>browser.close());page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(url);await page.waitForFunction(()=>!!window.powerOpenThread&&!!window.openPowerArtifact);
    await page.evaluate(id=>window.powerOpenThread(id),id);
    await page.locator('.power-task').filter({hasText:'已完成 · 检查通过'}).waitFor();
    await page.frameLocator('#wbpreview iframe').locator('h1').filter({hasText:'Task result'}).waitFor();
    await page.evaluate(dir=>newChat('c-flow-fixture',dir),home);
    await page.locator('#input').fill('Create another report');await page.locator('#send').click();
    await page.locator('.power-task').filter({hasText:'已完成 · 检查通过'}).waitFor();
    await page.frameLocator('#wbpreview iframe').locator('h1').waitFor();
    assert.deepEqual(errors,[],'No JavaScript errors while delivering and previewing');
  }
  const bad=await chat('send',{char:'c-flow-fixture',text:'fail-fixture',dir:home});
  assert.equal(bad.findLast(e=>e.t==='task').task.status,'needs_review');
  assert.equal((await api('task/resume',{thread:id,taskId:thread.task.id})).error,'这个任务无需继续');
  rmSync(join(home,'result.html'));
  const pending=chat('send',{char:'c-flow-fixture',text:'interrupt-fixture',dir:home}).catch(()=>{});
  const interrupted=await until(async()=>{const ts=await api('threads'),row=ts.find(x=>x.running);if(!row)return false;const th=await api('thread/'+row.id);return th.task?.plan?.length===2?th:false;});
  orphan=interrupted.runner.pid;await stop();await pending;await start();
  const recovered=await api('thread/'+interrupted.id);assert.equal(recovered.task.status,'interrupted');assert.equal(recovered.task.plan[0].status,'completed');
  assert.match((await api('task/resume',{thread:interrupted.id,taskId:interrupted.task.id})).error,/旧执行进程/);
  process.kill(-orphan,'SIGKILL');await until(()=>{try{process.kill(orphan,0);return false;}catch{return true;}});orphan=null;
  let final;
  if(page){
    await page.reload();await page.waitForFunction(()=>!!window.powerOpenThread&&!!window.openPowerArtifact);
    await page.evaluate(id=>window.powerOpenThread(id),interrupted.id);
    await page.getByRole('button',{name:'继续任务',exact:true}).click();
    await page.locator('.power-task').filter({hasText:'已完成 · 检查通过'}).waitFor();
    await page.frameLocator('#wbpreview iframe').locator('h1').filter({hasText:'Saved before interruption'}).waitFor();
    final=(await api('thread/'+interrupted.id)).task;
  }else{
    const resumed=await chat('task/resume',{thread:interrupted.id,taskId:interrupted.task.id});final=resumed.findLast(e=>e.t==='task').task;
  }
  assert.equal(final.id,interrupted.task.id);assert.equal(final.attempt,2);assert.equal(final.status,'completed');
  assert.match(await (await fetch(url+final.artifact.url)).text(),/Saved before interruption/);
  assert.equal(existsSync(join(home,'result.html')),true);
});
