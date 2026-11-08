import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
const python=process.env.POWER_AGNO_PYTHON||join(homedir(),'.power/runtimes/agno',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){const value=await fn();if(value)return value;await sleep(100);}throw Error('Timed out');}

test('independent Agno roles migrate, run concurrently, repair, resume and switch back',{timeout:60000,skip:!existsSync(python)||process.platform==='win32'},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-agno-api-'));
 writeFileSync(join(home,'settings.json'),JSON.stringify({notify:false,agnoCharacter:'c-agno-fixture'}));
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const url=`http://127.0.0.1:${port}`;
 const server=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,POWER_HOME:home,POWER_PORT:String(port),POWER_AGNO_PYTHON:python},stdio:'ignore'});
 t.after(async()=>{const exit=once(server,'exit');server.kill('SIGKILL');await exit;rmSync(home,{recursive:true,force:true});});
 const api=async(path,body)=>{const r=await fetch(url+'/api/'+path,body?{method:'POST',body:JSON.stringify(body)}:{});return r.json();};
 const chat=async(path,body)=>{const r=await fetch(url+'/api/'+path,{method:'POST',body:JSON.stringify(body)});return (await r.text()).trim().split('\n').map(JSON.parse);};
 await until(async()=>{try{return(await fetch(url+'/api/meta')).ok;}catch{return false;}});
 const fixture=join(home,'fixture.mjs');
 writeFileSync(fixture,`#!${process.execPath}
import{readFileSync,writeFileSync,existsSync}from'node:fs';import{join}from'node:path';
const calls=join(process.cwd(),'calls'),n=existsSync(calls)?Number(readFileSync(calls)):0;writeFileSync(calls,String(n+1));
const prompt=process.argv[2],repair=prompt.includes('[Power verification follow-up]');
const tool=async args=>{const r=await fetch('http://127.0.0.1:'+process.env.POWER_PORT+'/api/agent-tools',{method:'POST',headers:{Authorization:'Bearer '+process.env.POWER_TOOL_TOKEN},body:JSON.stringify({name:'task_result',args})});const d=await r.json();if(!r.ok)throw Error(d.error);return JSON.parse(d.content[0].text);};
if(prompt.includes('stop-fixture')&&n===0)await new Promise(r=>setTimeout(r,30000));
if(prompt.includes('fail-cli')){console.log('failed');process.exit(7);}
if(prompt.includes('repair-needed')&&!repair){console.log('Work done but forgot verification');process.exit(0);}
if(prompt.includes('bad-check')){await tool({action:'check',command:'exit 7'});console.log('still bad');process.exit(0);}
await tool({action:'finish',kind:'answer',summary:'Verified fixture answer'});console.log('Answer complete');
`,{mode:0o755});
 await api('custom',{name:'agno-fixture',bin:fixture,args:'{prompt}'});
 await api('custom',{name:'agno-second',bin:fixture,args:'{prompt}'});
 await api('custom',{name:'agno-third',bin:fixture,args:'{prompt}'});
 assert.deepEqual((await api('settings')).agnoCharacters,{'c-agno-fixture':true},'migrate old selected role');
 await Promise.all([
  api('settings',{agnoCharacters:{'c-agno-second':true}}),
  api('settings',{agnoCharacters:{'c-agno-third':true}})
 ]);
 assert.deepEqual((await api('settings')).agnoCharacters,{'c-agno-fixture':true,'c-agno-second':true,'c-agno-third':true});
 assert.equal(JSON.parse(readFileSync(join(home,'settings.json'),'utf8')).agnoCharacter,undefined);

 assert.equal((await api('agno')).ready,true);
 assert.ok((await api('settings',{agnoCharacters:{'missing-character':true}})).error);
 assert.ok((await api('settings',{agnoCharacters:{'c-agno-fixture':'false'}})).error);
 assert.ok((await api('settings',{agnoCharacters:[]})).error);
 const send=async(text,char='c-agno-fixture')=>{const dir=join(home,text);mkdirSync(dir);return chat('send',{char,text,dir});};
 const [repaired,parallel]=await Promise.all([send('repair-needed'),send('parallel-role','c-agno-second')]);
 assert.equal(parallel.findLast(e=>e.t==='task').task.status,'answered');
 assert.equal(parallel.findLast(e=>e.t==='task').task.workflow.engine,'agno');
 const final=repaired.findLast(e=>e.t==='task').task;
 assert.equal(final.status,'answered');assert.equal(final.workflow.engine,'agno');
 assert.ok(final.workflow.runId);assert.equal(final.workflow.stages.repair,'completed');
 assert.equal(readFileSync(join(home,'repair-needed/calls'),'utf8'),'2');
 const failed=await send('bad-check');assert.equal(failed.findLast(e=>e.t==='task').task.status,'failed');
 assert.equal(readFileSync(join(home,'bad-check/calls'),'utf8'),'2');
 const cli=await send('fail-cli');assert.equal(cli.findLast(e=>e.t==='task').task.status,'failed');
 assert.equal(readFileSync(join(home,'fail-cli/calls'),'utf8'),'1');
 const pending=send('stop-fixture');
 const active=await until(async()=>{const rows=await api('threads');const row=rows.find(r=>r.title==='stop-fixture'&&r.running);if(!row)return false;const th=await api('thread/'+row.id);return th.runner?.pid&&existsSync(join(home,'stop-fixture/calls'))?th:false;});
 await api('stop',{thread:active.id});const stopped=(await pending).findLast(e=>e.t==='task').task;
 assert.equal(stopped.status,'interrupted');
 const resumed=await chat('task/resume',{thread:active.id,taskId:stopped.id});const resumedTask=resumed.findLast(e=>e.t==='task').task;
 assert.equal(resumedTask.status,'answered');assert.equal(resumedTask.attempt,2);
 assert.notEqual(resumedTask.workflow.runId,stopped.workflow.runId);
 assert.equal(resumedTask.workflowHistory.at(-1).runId,stopped.workflow.runId);
 await api('settings',{agnoCharacters:{'c-agno-fixture':false}});
 const classic=await send('classic-mode');assert.equal(classic.findLast(e=>e.t==='task').task.status,'answered');
 assert.equal(classic.findLast(e=>e.t==='task').task.workflow,undefined);
 const second=await send('second-still-enabled','c-agno-second');
 assert.equal(second.findLast(e=>e.t==='task').task.workflow.engine,'agno');
 assert.equal(second.findLast(e=>e.t==='task').task.status,'answered');
 assert.equal((await api('settings')).agnoCharacters['c-agno-fixture'],false);

 if(process.env.POWER_TEST_AGNO_UI){
  const {chromium}=await import('playwright-core');const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(url);await page.waitForFunction(()=>!!window.powerOpenThread);
  await page.evaluate(id=>window.powerOpenThread(id),repaired.find(e=>e.t==='thread').id);
  await page.getByText('Agno · 执行 → 检查 → 补验 → 交付',{exact:true}).waitFor();
  await page.evaluate(()=>settingsPage());await page.getByLabel('agno-fixture 的 Agno',{exact:true}).check();
  await until(async()=>(await api('settings')).agnoCharacters['c-agno-fixture']===true);
  await page.getByLabel('agno-second 的 Agno',{exact:true}).uncheck();
  await until(async()=>(await api('settings')).agnoCharacters['c-agno-second']===false);
  assert.equal((await api('settings')).agnoCharacters['c-agno-fixture'],true);
  await page.reload();await page.waitForFunction(()=>!!window.powerOpenThread);await page.evaluate(()=>settingsPage());
  assert.equal(await page.getByLabel('agno-fixture 的 Agno',{exact:true}).isChecked(),true);
  assert.equal(await page.getByLabel('agno-second 的 Agno',{exact:true}).isChecked(),false);
  assert.deepEqual(errors,[]);
 }
});
