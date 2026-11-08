import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { git } from './review.mjs';
import { docker } from './workspaces.mjs';
import { createDeployments, githubRepository, validateDeploymentConfig } from './deployments.mjs';
// Dispose stores/containers before deleting their state directories.
const cleanups=new WeakMap();
function cleanup(t,fn){if(!cleanups.has(t)){const stack=[];cleanups.set(t,stack);t.after(async()=>{const errors=[];for(const dispose of stack.reverse())try{await dispose();}catch(e){errors.push(e);}if(errors.length)throw new AggregateError(errors,'fixture cleanup failed');});}cleanups.get(t).push(fn);}
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'power-deploy-'));cleanup(t,()=>rmSync(dir,{recursive:true,force:true}));return dir;};
async function repo(t){const home=temp(t),dir=join(home,'repo');mkdirSync(dir);await git(dir,['init']);await git(dir,['config','user.email','test@example.invalid']);await git(dir,['config','user.name','Test']);writeFileSync(join(dir,'package.json'),JSON.stringify({name:'fixture',version:'1.0.0',scripts:{start:'node server.cjs'}}));writeFileSync(join(dir,'package-lock.json'),JSON.stringify({name:'fixture',version:'1.0.0',lockfileVersion:3,packages:{'':{name:'fixture',version:'1.0.0'}}}));writeFileSync(join(dir,'server.cjs'),"require('http').createServer((q,s)=>{console.log('request '+q.url);s.end('version-one')}).listen(3000,'0.0.0.0')");await git(dir,['add','.']);await git(dir,['commit','-m','one']);return {home,dir};}
async function finished(d,id){for(let i=0;i<1200;i++){const r=d.list().flatMap(p=>p.releases).find(r=>r.id===id);if(!['queued','snapshotting','building','starting','checking'].includes(r.status)&&!d.list().find(p=>p.releases.some(v=>v.id===id)).busy)return r;await new Promise(r=>setTimeout(r,100));}throw Error('deployment timeout');}
test('GitHub import accepts repo identity only; deployment paths and health targets cannot escape',()=>{
 assert.equal(githubRepository('https://github.com/octocat/Hello-World.git'),'octocat/Hello-World');assert.equal(githubRepository('octocat/Hello-World'),'octocat/Hello-World');
 for(const bad of ['https://github.com.evil/a/b','https://token@github.com/a/b','file:///tmp/repo','a/b/../c','--upload-pack=sh','https://github.com/a/b?token=secret'])assert.throws(()=>githubRepository(bad));
 for(const config of [{context:'../secret'},{dockerfile:'/etc/passwd'},{port:70000},{healthPath:'http://external/'},{healthPath:'//external'},{env:{BAD:'line\nbreak'}}])assert.throws(()=>validateDeploymentConfig(config));
});
test('project metadata is persistent and does not expose environment values',async t=>{
 const {home,dir}=await repo(t),d=createDeployments({home});cleanup(t,()=>d.close());const p=await d.importProject({dir});
 await d.configure(p.id,{env:{API_TOKEN:'private-fixture-secret'},port:3000});assert.doesNotMatch(JSON.stringify(d.list()),/private-fixture-secret/);assert.deepEqual(d.list()[0].envKeys,['API_TOKEN']);
 const again=createDeployments({home});cleanup(t,()=>again.close());assert.equal(again.list()[0].id,p.id);assert.throws(()=>createDeployments({home:(()=>{const h=temp(t);mkdirSync(join(h,'deployments'));writeFileSync(join(h,'deployments/state.json'),'{bad');return h;})()}),/部署记录/);
});
test('Docker deploy, health failure, immutable rollback and restart preserve the active endpoint',{skip:!process.env.POWER_TEST_DOCKER,timeout:240000},async t=>{
 const {home,dir}=await repo(t);let d=createDeployments({home});cleanup(t,async()=>{for(const p of d.list()){await d.stop(p.id);await d.remove(p.id);}await d.close();});
 const p=await d.importProject({dir});await d.configure(p.id,{mode:'node',port:3000,env:{API_TOKEN:'hidden-in-tests'}});
 writeFileSync(join(dir,'server.cjs'),"throw Error('uncommitted content must not be deployed')");
 const key=randomUUID(),r=await d.deploy(p.id,{requestId:key});assert.equal((await d.deploy(p.id,{requestId:key})).id,r.id);await assert.rejects(d.deploy(p.id,{requestId:randomUUID()}),/正在/);
 const one=await finished(d,r.id);assert.equal(one.status,'active',one.error);const url=d.list()[0].url;assert.equal(await (await fetch(url)).text(),'version-one');
 writeFileSync(join(dir,'server.cjs'),"require('http').createServer((q,s)=>{console.log(process.env.API_TOKEN);s.end('version-two')}).listen(3000,'0.0.0.0')");await git(dir,['add','.']);await git(dir,['commit','-m','two']);
 const two=await finished(d,(await d.deploy(p.id,{requestId:randomUUID()})).id);assert.equal(two.status,'active',two.error);assert.equal(await (await fetch(url)).text(),'version-two');assert.doesNotMatch((await d.logs(p.id,two.id,'runtime')).text,/hidden-in-tests/);
 await d.configure(p.id,{healthPath:'/bad',healthTimeout:2});writeFileSync(join(dir,'server.cjs'),"require('http').createServer((q,s)=>{s.statusCode=500;s.end('broken')}).listen(3000,'0.0.0.0')");await git(dir,['add','.']);await git(dir,['commit','-m','broken']);
 const bad=await finished(d,(await d.deploy(p.id,{requestId:randomUUID()})).id);assert.equal(bad.status,'failed');assert.equal(await (await fetch(url)).text(),'version-two');
 const back=await finished(d,(await d.rollback(p.id,one.id,{requestId:randomUUID()})).id);assert.equal(back.status,'active',back.error);assert.equal(back.imageId,one.imageId);assert.equal(await (await fetch(url)).text(),'version-one');
 await d.close();d=createDeployments({home});await d.reconcile();assert.equal(d.list()[0].url,url);assert.equal(await (await fetch(url)).text(),'version-one');
 // Simulate a crash after durable stop intent but before Docker stop completes.
 await d.close();const stateFile=join(home,'deployments/state.json'),state=JSON.parse(readFileSync(stateFile));state[0].status='stopped';writeFileSync(stateFile,JSON.stringify(state));
 d=createDeployments({home});const recovering=d.reconcile();await new Promise(r=>setTimeout(r,10));await assert.rejects(d.stop(p.id),/正在/);await recovering;
 const owner=createHash('sha256').update(home).digest('hex').slice(0,16),name=`power-app-${owner}-${p.id.slice(0,8)}-${back.id}`;
 assert.equal(JSON.parse((await docker(['container','inspect',name])).output)[0].State.Running,false);assert.equal(d.list()[0].status,'stopped');assert.equal((await fetch(url)).status,503);
 await assert.rejects(d.rollback(p.id,randomUUID(),{requestId:randomUUID()}),/找不到/);
 // Cleanup only this test's labelled resources through the public removal operation.
 await d.remove(p.id);
});
test('approval snapshots reject changed configuration, and reconciliation handles projects without releases',async t=>{
 const {home,dir}=await repo(t),d=createDeployments({home});cleanup(t,()=>d.close());const p=await d.importProject({dir}),prepared=await d.prepare(p.id);await d.configure(p.id,{port:4000});
 await assert.rejects(d.deploy(p.id,{requestId:randomUUID(),...prepared}),/已变化/);assert.equal(d.list()[0].releases.length,0);await d.reconcile();assert.equal(d.list()[0].status,'ready');
});

test('static template keeps generated Dockerfile outside imported symlinks',{skip:!process.env.POWER_TEST_DOCKER,timeout:180000},async t=>{
 const {home,dir}=await repo(t),outside=join(home,'outside.txt');writeFileSync(outside,'SAFE');writeFileSync(join(dir,'index.html'),'<h1>static works</h1>');symlinkSync(outside,join(dir,'Power.generated.Dockerfile'));await git(dir,['add','.']);await git(dir,['commit','-m','static fixture']);
 const d=createDeployments({home});cleanup(t,async()=>{for(const p of d.list()){await d.stop(p.id);await d.remove(p.id);}await d.close();});
 const p=await d.importProject({dir});await d.configure(p.id,{mode:'static',port:8080});const r=await finished(d,(await d.deploy(p.id,{requestId:randomUUID()})).id);
 assert.equal(readFileSync(outside,'utf8'),'SAFE');assert.equal(r.status,'active',r.error+'\n'+(await d.logs(p.id,r.id,'runtime')).text);assert.match(await(await fetch(d.list()[0].url)).text(),/static works/);
});

test('Agent deployment waits for approval and rejects a configuration changed during approval',async t=>{
 const {createAgentTools}=await import('./agent-tools.mjs');const {home,dir}=await repo(t),d=createDeployments({home});cleanup(t,()=>d.close());const p=await d.importProject({dir});let approve=false,cards=[];
 const tools=createAgentTools({home,deployments:d,browser:{release(){}},emit(){},confirm:async card=>{cards.push(card);if(approve)await d.configure(p.id,{port:4000});return approve;}}),session=tools.start({thread:'fixture',char:'fixture',dir});cleanup(t,()=>session.close());
 const denied=await tools.call(session.token,'deployments',{action:'deploy',id:p.id});assert.match(JSON.stringify(denied),/cancelled/);assert.equal(d.list()[0].releases.length,0);assert.match(cards[0].text,/127.0.0.1/);assert.match(cards[0].text,/[0-9a-f]{40}/);
 approve=true;await assert.rejects(tools.call(session.token,'deployments',{action:'deploy',id:p.id}),/已变化/);assert.equal(d.list()[0].releases.length,0);
});
