import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
const python=join(homedir(),'.power/runtimes/agno/bin/python');
async function until(fn){for(let i=0;i<150;i++){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}

test('after restart a completed CAPTCHA resumes the same scheduled task, uses scoped authorization and records an unread result',{timeout:30000,skip:process.platform==='win32'||!existsSync(python)},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-publish-api-'));mkdirSync(join(home,'threads'));const fixture=join(home,'fixture.mjs');
 const thread=randomUUID(),question=randomUUID(),taskId=randomUUID();
 writeFileSync(fixture,`#!${process.execPath}
import{writeFileSync,readFileSync,existsSync}from'node:fs';import{join}from'node:path';
const count=join(process.cwd(),'calls');writeFileSync(count,String((existsSync(count)?Number(readFileSync(count)):0)+1));
const tool=async(name,args)=>{const r=await fetch('http://127.0.0.1:'+process.env.POWER_PORT+'/api/agent-tools',{method:'POST',headers:{Authorization:'Bearer '+process.env.POWER_TOOL_TOKEN},body:JSON.stringify({name,args})});const d=await r.json();if(!r.ok)throw Error(d.error);return JSON.parse(d.content[0].text);};
const post={platform:'Reddit',recipient:'u/JaneDoe886 https://www.reddit.com/r/IMadeThis/',text:'Fixture only, no actual posting: https://dryruncs.com'};
if(await tool('confirm_send',post)!=='APPROVED')throw Error('scope not authorized');
if(await tool('confirm_send',{...post,text:post.text+' another draft'})!=='DENIED')throw Error('second draft must be denied');
await tool('task_result',{action:'finish',outcome:'blocked',summary:'Fixture verified; no actual post. https://example.com/test-result'});
console.log('Fixture completed; no external action.');
`,{mode:0o755});
 writeFileSync(join(home,'settings.json'),JSON.stringify({notify:false,custom:{'c-fixture':{name:'fixture',bin:fixture,args:'{prompt}'}},agnoCharacters:{'c-fixture':true}}));
 writeFileSync(join(home,'schedules.json'),JSON.stringify([{id:'daily',name:'fixture',enabled:true,char:'c-fixture',thread,when:{type:'daily',time:'23:59'},lastRun:new Date().toISOString(),text:'fixture',sendPolicy:{platform:'Reddit',account:'JaneDoe886',domain:'dryruncs.com',timezone:'Asia/Dubai',maxPerDay:1}}]));
 writeFileSync(join(home,'threads',thread+'.json'),JSON.stringify({id:thread,title:'Login fixture',char:'c-fixture',dir:home,events:[],sessions:{},scheduleId:'daily',task:{id:taskId,status:'waiting_user',attempt:1,goal:'Complete fixture only',checks:[],plan:[]}}));
 writeFileSync(join(home,'pending-logins.json'),JSON.stringify([{id:question,thread,kind:'login',question:'Fixture login',suspended:true,options:['已完成，继续']} ]));
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const server=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,POWER_HOME:home,POWER_PORT:String(port),POWER_AGNO_PYTHON:python},stdio:'ignore'});
 t.after(async()=>{const exit=once(server,'exit');server.kill('SIGKILL');await exit;rmSync(home,{recursive:true,force:true});});
 const api=async(path,body)=>{const r=await fetch(`http://127.0.0.1:${port}/api/`+path,body?{method:'POST',body:JSON.stringify(body)}:{});return r.json();};
 await until(async()=>{try{return(await api('questions')).length===1;}catch{return false;}});
 assert.equal((await api('questions/'+question,{answer:'已完成，继续'})).answered,true);
 // the standing authorization only scopes the post: the user still has to tap the card, nothing is approved automatically
 const card=await until(async()=>(await api('approvals'))[0]);assert.equal(card.platform,'Reddit');
 await new Promise(r=>setTimeout(r,500));assert.equal((await api('approvals')).length,1,'still waiting for the human');
 await api('approvals/'+card.id,{approved:true});
 const result=await until(async()=>{const th=await api('thread/'+thread);return !th.running&&th.task.attempt===2?th:false;});
 assert.equal(result.task.status,'blocked');assert.equal(result.task.id,taskId);assert.equal(result.unread,true);
 assert.equal(result.task.workflow.engine,'agno');
 assert.equal(readFileSync(join(home,'calls'),'utf8'),'1');
 assert.deepEqual(await api('questions'),[]);assert.deepEqual(await api('approvals'),[]);
 assert.deepEqual(result.events.filter(e=>e.t==='approval_done').map(e=>e.approved),[true,false]);
 assert.equal(result.events.find(e=>e.t==='approval_done').automatic,undefined,'first approval came from the user');
 const job=(await api('schedules'))[0];assert.equal(job.lastStatus,'blocked');assert.match(job.lastResult,/https:\/\/example.com\/test-result/);
 assert.ok((await api('questions/'+question,{answer:'已完成，继续'})).error);
 assert.equal(readFileSync(join(home,'calls'),'utf8'),'1');
});
