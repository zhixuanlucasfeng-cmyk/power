import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('a real background agent can execute only its assigned Docker workspace through Power HTTP tools',{skip:!process.env.POWER_TEST_DOCKER,timeout:180000},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-docker-agent-')),dir=join(home,'repo');mkdirSync(dir);
 const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const port=probe.address().port;await new Promise(r=>probe.close(r));
 const url=`http://127.0.0.1:${port}`;let server,job;
 const api=async(path,body)=>{const r=await fetch(url+'/api/'+path,body?{method:'POST',body:JSON.stringify(body)}:{});const d=await r.json();if(!r.ok)throw Error(d.error);return d;};
 writeFileSync(join(home,'settings.json'),JSON.stringify({notify:false,personaPack:'default'}));
 const bin=join(home,'agent.mjs');writeFileSync(bin,`const r=await fetch('http://127.0.0.1:'+process.env.POWER_PORT+'/api/agent-tools',{method:'POST',headers:{authorization:'Bearer '+process.env.POWER_TOOL_TOKEN,'content-type':'application/json'},body:JSON.stringify({name:'workspace',args:{action:'exec',command:'node --version; echo docker-agent > proof.txt'}})});const d=await r.json();if(!r.ok)throw Error(JSON.stringify(d));console.log(JSON.stringify(d));`);
 for(const args of [['init'],['config','user.email','test@example.invalid'],['config','user.name','Test']])execFileSync('git',args,{cwd:dir,stdio:'ignore'});
 writeFileSync(join(dir,'package.json'),'{}');execFileSync('git',['add','.'],{cwd:dir});execFileSync('git',['commit','-m','initial'],{cwd:dir,stdio:'ignore'});
 server=spawn(process.execPath,[new URL('./app.mjs',import.meta.url).pathname],{env:{...process.env,POWER_HOME:home,POWER_PORT:String(port)},stdio:'ignore'});
 t.after(async()=>{if(job)try{const {createWorkspaces}=await import('./workspaces.mjs');await createWorkspaces({home}).remove({...job,worktree:join(home,'worktrees',job.id)});}catch{}const done=once(server,'exit');server.kill();await done;rmSync(home,{recursive:true,force:true});});
 for(let i=0;i<100;i++){try{await api('meta');break;}catch{await sleep(100);}}
 await api('custom',{name:'docker-fixture',bin:process.execPath,args:bin+' {prompt}'});
 [job]=await api('jobs',{dir,char:'c-docker-fixture',environment:'docker',tasks:[{prompt:'verify isolated execution'}]});
 for(let i=0;i<1200;i++){job=(await api('jobs')).jobs[0];if(['completed','failed'].includes(job.status)&&!job.busy)break;await sleep(100);}
 assert.equal(job.status,'completed',job.error);assert.match(job.result,/v22\./);assert.match(readFileSync(join(job.dir,'proof.txt'),'utf8'),/docker-agent/);
 assert.equal((await api('jobs',{action:'workspace',id:job.id})).running,false);
 await api('jobs',{action:'workspace',id:job.id,operation:'start'});
 assert.equal((await api('jobs',{action:'workspace',id:job.id,operation:'exec',command:'cat proof.txt'})).exitCode,0);
});
