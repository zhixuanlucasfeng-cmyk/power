import {test} from 'node:test';import assert from 'node:assert/strict';import{spawn}from'node:child_process';import{once}from'node:events';import{createServer}from'node:http';import{mkdtempSync,writeFileSync,mkdirSync,rmSync,readFileSync}from'node:fs';import{join}from'node:path';import{tmpdir}from'node:os';
async function until(fn){for(let i=0;i<300;i++){const x=await fn();if(x)return x;await new Promise(r=>setTimeout(r,100));}throw Error('Timed out');}
test('native team runs independent members, verifies dependencies, delivers once and enforces tools',{timeout:60000},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-team-server-'));mkdirSync(join(home,'threads'));const custom={};
 for(const id of ['lead','a','b']){const bin=join(home,id+'.mjs');writeFileSync(bin,`#!${process.execPath}\nimport{writeFileSync,existsSync}from'node:fs';import{join}from'node:path';
 const id='c-${id}';const tool=async(name,args)=>{const r=await fetch('http://127.0.0.1:'+process.env.POWER_PORT+'/api/agent-tools',{method:'POST',headers:{Authorization:'Bearer '+process.env.POWER_TOOL_TOKEN},body:JSON.stringify({name,args})});const d=await r.json();if(!r.ok)throw Error(d.error);return JSON.parse(d.content[0].text);};
 const team=await tool('team',{action:'status'});
 if(id==='c-lead'){
 if(!team.tasks.length){const a=await tool('team',{action:'add',title:'A',prompt:'A',assignee:'c-a'});const b=await tool('team',{action:'add',title:'B',prompt:'B',assignee:'c-b'});await tool('team',{action:'add',title:'C',prompt:'C',assignee:'c-a',dependencies:[a.id,b.id]});}
 else if(team.tasks.every(x=>x.status==='completed')){await tool('task_result',{action:'check',command:'node -e "require(\\'fs\\').accessSync(\\'C.txt\\')"',name:'integrated'});await tool('team',{action:'finish',summary:'Verified all three tasks'});await tool('task_result',{action:'finish',summary:'All verified'});process.exit(0);}
 await tool('task_result',{action:'finish',kind:'answer',summary:'Dispatched or waiting for results'});
 }else{
 let denied=false;try{await tool('parallel_tasks',{action:'start',tasks:[{prompt:'must not run'}]});}catch{denied=true;}if(!denied)throw Error('nested tools allowed');
 const task=team.tasks.find(x=>x.status==='running'&&x.assignee===id);if(task){if(task.title==='C'&&(!existsSync('A.txt')||!existsSync('B.txt')))throw Error('dependency violated');writeFileSync(task.title+'.txt','verified fixture');await tool('task_result',{action:'check',path:join(process.cwd(),task.title+'.txt'),name:task.title});await tool('task_result',{action:'finish',summary:'Verified '+task.title});}else await tool('task_result',{action:'finish',kind:'answer',summary:'Message received'});
 }
 console.log('fixture finished');`,{mode:0o755});custom['c-'+id]={name:id,bin,args:'{prompt}'};}
 writeFileSync(join(home,'settings.json'),JSON.stringify({notify:false,custom}));
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const server=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,POWER_HOME:home,POWER_PORT:String(port)},stdio:'ignore'});t.after(async()=>{const exit=once(server,'exit');server.kill('SIGKILL');await exit;rmSync(home,{recursive:true,force:true});});
 const api=async(path,body)=>{const r=await fetch('http://127.0.0.1:'+port+'/api/'+path,body?{method:'POST',body:JSON.stringify(body)}:{});const d=await r.json();assert.equal(r.ok,true,JSON.stringify(d));return d;};
 await until(async()=>{try{return (await fetch('http://127.0.0.1:'+port+'/api/threads')).ok;}catch{return false;}});
 const created=await api('teams',{name:'Fixture',goal:'Build a fixture',dir:home,isolate:false,lead:'c-lead',members:['c-a','c-b']});
 const result=await until(async()=>{const d=await api('teams');const x=d.teams.find(x=>x.id===created.id);return x.status==='completed'?x:false;});
 assert.equal(result.tasks.length,3);assert.ok(result.tasks.every(x=>x.status==='completed'&&x.checks.length));assert.equal(new Set(result.members.map(m=>m.thread)).size,3);assert.equal(readFileSync(join(home,'C.txt'),'utf8'),'verified fixture');
 const jobs=(await api('jobs')).jobs.filter(j=>j.team?.teamId===created.id);assert.equal(jobs.filter(j=>j.team.taskId===result.tasks[2].id).length,1);assert.ok(jobs.every(j=>j.verified));
 const response=await fetch('http://127.0.0.1:'+port+'/api/send',{method:'POST',body:JSON.stringify({thread:result.members[0].thread,text:'bypass queue'})});assert.equal(response.status,409);
});
