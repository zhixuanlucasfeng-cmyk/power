import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createControlPanel} from './control-panel.mjs';
import {git} from './review.mjs';
import {processIdentity} from './process-identity.mjs';
const wait=async predicate=>{for(let i=0;i<300;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw Error('test timeout');};
const remoteFactory=()=>({status:()=>({enabled:false,devices:[]}),close:async()=>{},pair:()=>({code:'TEST',expires:1}),revoke:()=>{},start:async()=>({enabled:true}),stop:async()=>{}});
async function fixture(t,extra={}){
 const root=mkdtempSync(join(tmpdir(),'power-control-')),repo=join(root,'repo'),home=join(root,'home');mkdirSync(repo);mkdirSync(home);
 await git(repo,['init']);await git(repo,['config','user.email','test@example.invalid']);await git(repo,['config','user.name','Test']);writeFileSync(join(repo,'hello.txt'),'before\n');writeFileSync(join(repo,'binary.bin'),Buffer.from([0,1,2]));await git(repo,['add','.']);await git(repo,['commit','-m','initial']);
 const make=opts=>createControlPanel({home,characters:()=>[{id:'aki',name:'早川秋',engine:'claude'}],resolveCharacter:id=>id==='aki'?{name:'早川秋',engine:'claude',bin:'fake'}:null,remoteFactory,...extra,...opts});
 const panel=make();t.after(async()=>{await panel.close();rmSync(root,{recursive:true,force:true});});return {panel,repo,home,make};
}
function fakeWriter({dir,onApproval,onEvent,session}){let stopped=false,resolveStop;const stopDone=new Promise(r=>resolveStop=r);const work=(async()=>{onEvent({type:'session',session:session||'saved-session',text:'started'});const allow=await onApproval({kind:'edit',title:'Write hello.txt',details:'before → after'});if(allow&&!stopped)writeFileSync(join(dir,'hello.txt'),'after\n');return {session:session||'saved-session',error:allow&&!stopped?null:'denied'};})();return {done:Promise.race([work,stopDone]),stop(){stopped=true;resolveStop({session:session||'saved-session',error:'stopped'});}};}
test('per-operation approval gates isolated writes; state survives restart; duplicate approvals fail',async t=>{
 const {panel,repo,home,make}=await fixture(t,{harness:fakeWriter});const p=await panel.action({action:'project_add',dir:repo});
 await assert.rejects(panel.action({action:'project_add',dir:repo},{local:false}),/主机/);await assert.rejects(panel.action({action:'pair'},{local:false}),/主机/);
 const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'fix'});await wait(()=>panel.state().approvals.length===1);const active=panel.state().sessions[0];
 assert.notEqual(active.dir,repo);assert.equal(readFileSync(join(active.dir,'hello.txt'),'utf8'),'before\n');assert.equal(JSON.parse(readFileSync(join(home,'control/state.json'),'utf8')).sessions[0].engineSession,'saved-session');
 const id=panel.state().approvals[0].id;await panel.action({action:'approve',id,allow:true});await wait(()=>panel.state().sessions[0].status==='completed');
 assert.equal(readFileSync(join(active.dir,'hello.txt'),'utf8'),'after\n');assert.equal(readFileSync(join(repo,'hello.txt'),'utf8'),'before\n');await assert.rejects(panel.action({action:'approve',id,allow:true}),/过期/);
 const snap=await panel.action({action:'diff',id:s.id});assert.match(snap.diff,/after/);writeFileSync(join(active.dir,'hello.txt'),'changed again\n');await assert.rejects(panel.action({action:'git',id:s.id,operation:'commit',confirm:true,message:'fix',version:snap.version}),/变化/);
 const current=await panel.action({action:'diff',id:s.id});await panel.action({action:'git',id:s.id,operation:'commit',confirm:true,message:'fix',version:current.version});assert.equal((await git(active.dir,['log','-1','--format=%s'])).trim(),'fix');
 await panel.close();const restored=make();try{assert.equal(restored.state().sessions[0].status,'completed');assert.equal(restored.state().sessions[0].dir,active.dir);}finally{await restored.close();}
});
test('stop denies waiting approval and restart does not replay it',async t=>{
 const {panel,repo,make}=await fixture(t,{harness:fakeWriter});const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'fix'});await wait(()=>panel.state().approvals.length===1);const a=panel.state().approvals[0],dir=panel.state().sessions[0].dir;
 await panel.action({action:'stop',id:s.id});await wait(()=>panel.busy()===0);assert.equal(panel.state().sessions[0].status,'cancelled');assert.equal(readFileSync(join(dir,'hello.txt'),'utf8'),'before\n');assert.equal(panel.state().approvals.length,0);await assert.rejects(panel.action({action:'approve',id:a.id,allow:true}),/过期/);
 await panel.close();const restored=make();try{assert.equal(restored.state().approvals.length,0);assert.equal(restored.busy(),0);}finally{await restored.close();}
});
test('queued sessions honor external capacity, oversize approvals fail closed, binary Git previews require host review',async t=>{
 let external=3;const {panel,repo}=await fixture(t,{externalBusy:()=>external,harness:({onApproval})=>({done:onApproval({title:'huge',details:'x'.repeat(60001)}).then(allow=>({error:allow?null:'oversize denied'})),stop(){}})});
 const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'fix'});assert.equal(panel.state().sessions[0].status,'queued');assert.equal(panel.busy(),0);external=0;await wait(()=>panel.state().sessions[0].status==='failed');assert.equal(panel.state().approvals.length,0);
 const dir=panel.state().sessions[0].dir;writeFileSync(join(dir,'binary.bin'),Buffer.from([0,9,9]));const snap=await panel.action({action:'diff',id:s.id});assert.ok(snap.omitted.includes('binary.bin'));await assert.rejects(panel.action({action:'git',id:s.id,operation:'commit',confirm:true,message:'binary',version:snap.version}),/无法预览/);
});
test('shutdown waits for child exit and leaves an interrupted session',async t=>{
 let resolve,stopped=false;const {panel,repo}=await fixture(t,{harness:()=>({done:new Promise(r=>resolve=r),stop(){setTimeout(()=>{stopped=true;resolve({error:'stopped'});},80);}})});
 const p=await panel.action({action:'project_add',dir:repo});await panel.action({action:'start',project:p.id,char:'aki',prompt:'wait'});await wait(()=>panel.state().sessions[0].status==='running');await panel.close();assert.equal(stopped,true);assert.equal(panel.state().sessions[0].status,'interrupted');assert.equal(panel.busy(),0);
});

test('restart preserves runner identity and blocks resume and Git while old process lives',async t=>{
 const {panel,repo,home,make}=await fixture(t,{externalBusy:()=>3});const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'wait'});await panel.close();
 const path=join(home,'control/state.json'),db=JSON.parse(readFileSync(path,'utf8'));db.sessions[0].status='running';db.sessions[0].runner={pid:process.pid,identity:processIdentity(process.pid)};writeFileSync(path,JSON.stringify(db));
 const restored=make();try{assert.equal(restored.state().sessions[0].status,'interrupted');await assert.rejects(restored.action({action:'resume',id:s.id}),/仍在运行/);for(const operation of ['commit','pull','push'])await assert.rejects(restored.action({action:'git',id:s.id,operation,confirm:true,message:'unsafe'}),/停止 Agent/);}finally{await restored.close();}
});

test('native group integration forwards room grants and denies coding access',async t=>{
 const grants=[];const {panel}=await fixture(t,{remoteFactory:()=>({...remoteFactory(),pair:g=>{grants.push(g);return {code:'scoped'};}})});
 const a=await panel.group.action({action:'room_create',title:'family',members:['aki']});const b=await panel.group.action({action:'room_create',title:'private',members:['aki']});
 await panel.action({action:'pair',scope:'chat',roomIds:[a.id]});assert.deepEqual(grants,[{scope:'chat',roomIds:[a.id]}]);await assert.rejects(panel.action({action:'pair',scope:'chat',roomIds:['missing']}),/存在/);
 const ctx={local:false,scope:'chat',roomIds:[a.id]};
 async function request(path){let status,data;const res={writeHead(s){status=s;},end(x){data=x;}};assert.equal(await panel.handle({url:path,method:'GET'},res,ctx),true);return {status,data:JSON.parse(data)};}
 const state=await request('/api/group/state');assert.equal(state.status,200);assert.deepEqual(state.data.rooms.map(r=>r.id),[a.id]);assert.equal((await request('/api/control/state')).status,403);
 await assert.rejects(panel.group.action({action:'export',roomId:b.id},ctx),/权限/);await assert.rejects(panel.group.action({action:'room_update',id:a.id,title:'hijack'},ctx),/主机/);
});

test('Telegram completion notice requires an enabled bound bridge and does not send twice',async t=>{
 const sent=[];let enabled=true;
 const bridgeFactory=()=>({list:()=>[{id:'bound-bridge',roomId:'room',chatId:'123',platform:'telegram',enabled}],notifyTelegram:async input=>{sent.push(input);return {status:'sent',at:'now'};},close:async()=>{}});
 const {panel,repo,make}=await fixture(t,{bridgeFactory,harness:()=>({done:Promise.resolve({error:null}),stop(){}})});
 const p=await panel.action({action:'project_add',dir:repo});
 assert.equal(panel.state().notificationBridges[0].id,'bound-bridge');
 await assert.rejects(panel.action({action:'start',project:p.id,char:'aki',prompt:'fix',notifyBridgeId:'other'}),/已连接/);
 const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'fix',notifyBridgeId:'bound-bridge'});
 await wait(()=>panel.state().sessions[0].status==='completed'&&panel.busy()===0);
 assert.equal(sent.length,1);assert.deepEqual(sent[0],{bridgeId:'bound-bridge',requestId:`control:${s.id}:completed:0`,text:'Power · fix\n本轮执行结束，请在 Power 检查结果'});
 assert.equal(panel.state().sessions[0].telegramDeliveries['completed:0'].status,'sent');
 enabled=false;assert.deepEqual(panel.state().notificationBridges,[]);
 await panel.close();const restored=make();try{assert.equal(restored.state().sessions[0].telegramDeliveries['completed:0'].status,'sent');assert.equal(sent.length,1);}finally{await restored.close();}
});

test('Ralph runs fresh Claude and Codex rounds and completes only after approved check passes',async t=>{
 const calls=[];let round=0;
 const harness=({engine,dir,onApproval,session})=>({done:(async()=>{calls.push({engine,session});round++;const allowed=await onApproval({kind:'edit',title:'Edit hello.txt',details:'reviewed change'});if(allowed)writeFileSync(join(dir,'hello.txt'),round%2?'partial\n':'done\n');return {error:allowed?null:'denied'};})(),stop(){}});
 const chars=[{id:'aki',name:'早川秋',engine:'claude'},{id:'reze',name:'蕾塞',engine:'codex'}];
 const {panel,repo}=await fixture(t,{harness,characters:()=>chars,resolveCharacter:id=>chars.find(c=>c.id===id)?{...chars.find(c=>c.id===id),bin:'fake'}:null});
 const p=await panel.action({action:'project_add',dir:repo});
 for(const id of ['aki','reze']){
  const s=await panel.action({action:'start',project:p.id,char:id,prompt:'make hello done',loop:{maxIterations:2,maxMinutes:5,checkCommand:'test "$(cat hello.txt)" = done'}});
  for(let i=1;i<=2;i++){
   await wait(()=>panel.state().approvals.some(a=>a.title==='Edit hello.txt'));
   await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});
   await wait(()=>panel.state().approvals.some(a=>a.title.includes('验收命令')));
   assert.equal(panel.state().sessions.find(x=>x.id===s.id).status,'waiting_approval');
   assert.match(panel.state().approvals[0].details,/test.*cat hello.txt/);
   await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});
   await wait(()=>panel.state().sessions.find(x=>x.id===s.id).loop.checks.length===i);
   if(i===1)assert.notEqual(panel.state().sessions.find(x=>x.id===s.id).status,'completed');
  }
  await wait(()=>panel.state().sessions.find(x=>x.id===s.id).status==='completed');
  const result=panel.state().sessions.find(x=>x.id===s.id);assert.deepEqual(result.loop.checks.map(c=>c.status),['failed','passed']);
  assert.equal(result.loop.iteration,2);assert.equal(readFileSync(join(repo,'hello.txt'),'utf8'),'before\n');
 }
 assert.deepEqual(calls.map(x=>x.engine),['claude','claude','codex','codex']);assert.ok(calls.every(x=>x.session===undefined));
});

test('Ralph denial pauses, repeated no-progress pauses, and resume can extend only the budget',async t=>{
 let fix=false,invocations=0;
 const harness=({dir,onApproval})=>({done:(async()=>{invocations++;if(fix){const allowed=await onApproval({kind:'edit',title:'Create done',details:'done file'});if(allowed)writeFileSync(join(dir,'done'),'yes');}return {error:null};})(),stop(){}});
 const {panel,repo}=await fixture(t,{harness});const p=await panel.action({action:'project_add',dir:repo});
 const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'create done',loop:{maxIterations:4,maxMinutes:5,checkCommand:'test -f done'}});
 await wait(()=>panel.state().approvals.length===1);await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:false});
 await wait(()=>panel.state().sessions[0].status==='paused');assert.equal(invocations,1);assert.equal(panel.state().sessions[0].loop.checks.length,0);
 await assert.rejects(panel.action({action:'resume',id:s.id,loop:{checkCommand:'true'}}),/只能增加/);
 await panel.action({action:'resume',id:s.id});
 for(let i=0;i<3;i++){await wait(()=>panel.state().approvals.length===1);await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});await wait(()=>panel.state().sessions[0].loop.checks.length===i+1);}
 await wait(()=>panel.state().sessions[0].status==='paused');assert.match(panel.state().sessions[0].loop.reason,/连续三轮/);assert.equal(panel.state().sessions[0].loop.iteration,4);
 fix=true;await panel.action({action:'resume',id:s.id,loop:{maxIterations:5}});await wait(()=>panel.state().approvals.some(a=>a.title==='Create done'));await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});await wait(()=>panel.state().approvals.some(a=>a.title.includes('验收命令')));await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});await wait(()=>panel.state().sessions[0].status==='completed');assert.equal(panel.state().sessions[0].loop.iteration,5);
 await assert.rejects(panel.action({action:'resume',id:s.id}),/已经验收通过/);
});

test('Ralph restart interrupts without replaying unfinished round',async t=>{
 let resolve,stopped=false;const {panel,repo,make}=await fixture(t,{harness:()=>({done:new Promise(r=>resolve=r),stop(){stopped=true;resolve({error:'stopped'});}})});
 const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'work',loop:{maxIterations:2,maxMinutes:5,checkCommand:'true'}});await wait(()=>panel.state().sessions[0].loop.iteration===1);await panel.close();assert.equal(stopped,true);assert.equal(panel.state().sessions[0].status,'interrupted');
 const restored=make({harness:()=>({done:Promise.resolve({error:null}),stop(){}})});try{assert.equal(restored.state().sessions[0].loop.iteration,1);await restored.action({action:'resume',id:s.id});await wait(()=>restored.state().approvals.length===1);assert.equal(restored.state().sessions[0].loop.iteration,2);await restored.action({action:'approve',id:restored.state().approvals[0].id,allow:true});await wait(()=>restored.state().sessions[0].status==='completed');assert.equal(restored.state().sessions[0].loop.checks[0].iteration,2);}finally{await restored.close();}
});

test('Ralph rejects duplicate resume, verifier denial, and exhausted round/time budgets',async t=>{
 const {panel,repo,home,make}=await fixture(t,{harness:()=>({done:Promise.resolve({error:null}),stop(){}})});
 const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'work',loop:{maxIterations:1,maxMinutes:1,checkCommand:'false'}});
 await wait(()=>panel.state().approvals.length===1);await assert.rejects(panel.action({action:'resume',id:s.id}),/仍在运行/);
 await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:false});await wait(()=>panel.state().sessions[0].status==='paused');
 assert.equal(panel.state().sessions[0].loop.iteration,1);assert.equal(panel.state().sessions[0].loop.checks.length,0);
 await assert.rejects(panel.action({action:'resume',id:s.id}),/增加轮数/);
 await panel.close();const path=join(home,'control/state.json'),db=JSON.parse(readFileSync(path,'utf8'));db.sessions[0].loop.usedMs=60000;writeFileSync(path,JSON.stringify(db));
 const restored=make({harness:()=>({done:Promise.resolve({error:null}),stop(){}})});try{
  await assert.rejects(restored.action({action:'resume',id:s.id,loop:{maxIterations:2}}),/增加时间/);
  assert.equal(restored.state().sessions[0].loop.maxIterations,1);
  await restored.action({action:'resume',id:s.id,loop:{maxIterations:2,maxMinutes:2}});await wait(()=>restored.state().approvals.length===1);
  await restored.action({action:'approve',id:restored.state().approvals[0].id,allow:true});await wait(()=>restored.state().sessions[0].status==='paused');
  assert.equal(restored.state().sessions[0].loop.iteration,2);assert.deepEqual(restored.state().sessions[0].loop.checks.map(c=>c.status),['failed']);
 }finally{await restored.close();}
});

test('Ralph Stop terminates a running approved verifier without marking completion',async t=>{
 const {panel,repo}=await fixture(t,{harness:()=>({done:Promise.resolve({error:null}),stop(){}})});
 const p=await panel.action({action:'project_add',dir:repo});const s=await panel.action({action:'start',project:p.id,char:'aki',prompt:'work',loop:{maxIterations:2,maxMinutes:2,checkCommand:'node -e "setTimeout(()=>{},10000)"'}});
 await wait(()=>panel.state().approvals.length===1);await panel.action({action:'approve',id:panel.state().approvals[0].id,allow:true});await wait(()=>panel.state().sessions[0].status==='checking');
 await panel.action({action:'stop',id:s.id});await wait(()=>panel.busy()===0);const result=panel.state().sessions[0];assert.equal(result.status,'cancelled');assert.equal(result.loop.checks.length,0);
});

test('control session captures per-character API environment for a run',async t=>{
 const calls=[];let selected='api';
 const harness=({environment})=>{calls.push(environment);return {done:Promise.resolve({error:null}),stop(){}};};
 const {panel,repo}=await fixture(t,{harness,authFor:()=>selected,authEnvironment:(_engine,mode)=>mode==='api'?{ANTHROPIC_API_KEY:'fixture'}:{}});
 const p=await panel.action({action:'project_add',dir:repo});await panel.action({action:'start',project:p.id,char:'aki',prompt:'check'});
 await wait(()=>panel.state().sessions[0].status==='completed');assert.equal(calls[0].ANTHROPIC_API_KEY,'fixture');
 selected='login';await panel.action({action:'resume',id:panel.state().sessions[0].id,prompt:'continue'});
 await wait(()=>panel.state().sessions[0].status==='completed'&&calls.length===2);
 assert.equal(calls[1].ANTHROPIC_API_KEY,undefined);
 assert.equal(panel.state().sessions[0].authMode,'login');
});
