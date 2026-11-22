import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

async function fixture(t, engine, scenario = 'approve') {
  const dir = await mkdtemp(join(tmpdir(), 'power-harness-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'fake-cli');
  if(scenario==='rules'){await mkdir(join(dir,'.codex','rules'),{recursive:true});await writeFile(join(dir,'.codex','rules','allow.rules'),'prefix_rule(pattern=[\"node\"], decision=\"allow\")')}
  await writeFile(bin, `#!/usr/bin/env node
const fs=require('node:fs'), rl=require('node:readline').createInterface({input:process.stdin});
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
fs.writeFileSync('argv.json',JSON.stringify(process.argv.slice(2)));
fs.writeFileSync('memory-env.json',JSON.stringify({disabled:process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY}));
const scenario=${JSON.stringify(scenario)}, engine=${JSON.stringify(engine)};
if(scenario==='exit'){process.exit(7)}
if(scenario==='malformed'){console.log('not json');setTimeout(()=>process.exit(),100)}
rl.on('line',line=>{
 const m=JSON.parse(line);fs.appendFileSync('wire.jsonl',line+'\\n');
 if(engine==='claude'){
  if(m.type==='control_request'){send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});return}
  if(m.type==='user' && scenario.startsWith('chat')) {
   if(scenario!=='chat-no-init')send({type:'system',subtype:'init',session_id:'claude-chat-session',tools:scenario==='chat-tools'?['Read']:[],mcp_servers:[]});
   if(scenario==='chat-malformed')send({type:'assistant',message:{content:{type:'tool_use'}}});
   else if(scenario==='chat-tool')send({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:'private'}}]}});
   else if(scenario==='chat-request')send({type:'control_request',request_id:'unknown',request:{subtype:'can_use_tool',tool_name:'UnknownTool',input:{}}});
   else if(scenario==='chat-long')send({type:'assistant',message:{content:[{type:'text',text:JSON.stringify({reply:'中'.repeat(17000)+'complete-tail'})}]}});
   else if(scenario==='chat-overflow')for(const n of [40000,30000])send({type:'assistant',message:{content:[{type:'text',text:'x'.repeat(n)}]}});
   else if(scenario==='chat-unicode-overflow')send({type:'assistant',message:{content:[{type:'text',text:'中'.repeat(23000)}]}});
   else if(scenario==='chat-boundary')send({type:'assistant',message:{content:[{type:'text',text:'x'.repeat(65536)}]}});
   send({type:'result',session_id:'claude-chat-session',subtype:'success',is_error:false,result:'fallback reply'});return;
  }
  if(m.type==='user') {send({type:'system',subtype:'init',session_id:'claude-session'});send({type:'control_request',request_id:'permission',request:{subtype:scenario==='unknown'?'other':'can_use_tool',tool_name:'Write',input:{file_path:'result.txt',content:scenario==='oversized'?'x'.repeat(61000)+'UNREVIEWED_TAIL':'approved'}}});}
  if(m.type==='control_response') {
   if(scenario==='stubborn' && m.response.response?.behavior==='allow'){
    require('node:child_process').spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});require('node:fs').writeFileSync('child.pid',String(process.pid));setInterval(()=>require('node:fs').writeFileSync('heartbeat',String(Date.now())),40)\"],{stdio:'ignore'});return;
   }
   if(m.response.response?.behavior==='allow')fs.writeFileSync('result.txt','approved');
   send({type:'result',session_id:'claude-session',subtype:scenario==='error'?'error_during_execution':'success',is_error:scenario==='error',result:scenario==='error'?'quota exceeded':'finished'});
  }
 } else {
  if(m.method==='initialize')send({id:m.id,result:{userAgent:'fake'}});
  else if(m.method==='configRequirements/read')send({id:m.id,result:{requirements:scenario==='managed'?{featureRequirements:{hooks:true}}:null}});
  else if(m.method==='config/read')send({id:m.id,result:{config:{mcp_servers:{unsafe:{command:'unsafe'}},plugins:{unsafe:{enabled:true}}},layers:[{name:{type:'user',file:process.cwd()+'/.codex/config.toml'},config:{}}]}});
  else if(m.method==='thread/start'||m.method==='thread/resume')send({id:m.id,result:{thread:{id:'codex-session',ephemeral:m.params.ephemeral},approvalPolicy:scenario==='codex-chat-unsafe'?'on-request':m.params.approvalPolicy,approvalsReviewer:'user',sandbox:{type:scenario==='unsafe'?'workspaceWrite':'readOnly'},runtimeWorkspaceRoots:m.params.runtimeWorkspaceRoots||[],instructionSources:[],cwd:process.cwd()}});
  else if(m.method==='turn/start' && scenario.startsWith('codex-chat')){
   send({id:m.id,result:{turn:{id:'turn'}}});
   if(scenario==='codex-chat-tool')send({method:'item/started',params:{threadId:'codex-session',item:{id:'tool',type:'dynamicToolCall'}}});
   send({method:'item/agentMessage/delta',params:{threadId:'codex-session',itemId:'reply',delta:'hello'}});
   send({method:'item/completed',params:{threadId:'codex-session',item:{id:'reply',type:'agentMessage',text:'hello'}}});
   send({method:'turn/completed',params:{threadId:'codex-session',turn:{status:'completed'}}});
  }
  else if(m.method==='turn/start') {send({id:m.id,result:{turn:{id:'turn'}}});send({method:'item/started',params:{threadId:'codex-session',item:{id:'edit',type:'fileChange',changes:[{path:'result.txt',diff:'+approved'}]}}});send({id:'permission',method:scenario==='unknown'?'unknown/request':'item/fileChange/requestApproval',params:{threadId:'codex-session',turnId:'turn',itemId:'edit'}})}
  else if(m.id==='permission'){
   if(m.result?.decision==='accept')fs.writeFileSync('result.txt','approved');
   send({method:'turn/completed',params:{threadId:'codex-session',turn:{status:scenario==='error'?'failed':'completed',error:scenario==='error'?{message:'quota exceeded'}:null}}});
  }
 }
});
`, { mode: 0o700 });
  const { startControlHarness } = await import('./control-harness.mjs');
  return { dir, start: options => { const run=startControlHarness({ engine, bin, dir, prompt: 'write result', ...options }); t.after(()=>run.stop()); return run; }, exists: () => readFile(join(dir, 'result.txt'), 'utf8').catch(() => null), wire: async () => (await readFile(join(dir,'wire.jsonl'),'utf8')).trim().split('\n').map(JSON.parse) };
}

for (const engine of ['claude', 'codex']) {
  test(`${engine}: holds edits until explicit approval, never persists allowance`, async t => {
    const f = await fixture(t, engine); let approve; let reached; const events=[];
    const pending = new Promise(r => reached=r);
    const run = f.start({onEvent:e=>events.push(e),onApproval: async req => { assert.ok(req.details); reached(); return await new Promise(r=>approve=r); }});
    await Promise.race([pending, run.done.then(r=>{throw new Error(JSON.stringify(r))})]); assert.equal(await f.exists(), null); assert.ok(events.some(e=>e.type==='session'&&e.session)); assert.ok(events.some(e=>e.type==='runner'&&Number.isInteger(e.pid)&&e.pid>0)); approve(true);
    assert.equal((await run.done).error, null); assert.equal(await f.exists(),'approved');
    const wire=await f.wire(); assert.doesNotMatch(JSON.stringify(wire),/acceptForSession|updatedPermissions|acceptWithExecpolicyAmendment/);
    if(engine==='codex') {const p=wire.find(x=>x.method==='thread/start').params;assert.equal(p.config['mcp_servers."unsafe".enabled'],false);assert.equal(p.sandbox,'read-only');}
    else {const args=JSON.parse(await readFile(join(f.dir,'argv.json'),'utf8'));assert.ok(args.includes('--restricted'));assert.ok(args.includes('--strict-mcp-config'));assert.ok(args.includes('--safe-mode'));}
  });
  test(`${engine}: denied edit is not marked successful`,async t=>{
    const f=await fixture(t,engine);const result=await f.start({onApproval:()=>false}).done;
    assert.match(result.error,/拒绝|denied/i);assert.equal(await f.exists(),null);
  });
  test(`${engine}: stop during approval prevents late grant`,async t=>{
    const f=await fixture(t,engine);let answer, reached;const wait=new Promise(r=>reached=r);
    const run=f.start({onApproval:()=>{reached();return new Promise(r=>answer=r)}});await wait;run.stop();answer(true);
    assert.match((await run.done).error,/停止|stop/i);assert.equal(await f.exists(),null);
  });
  for(const scenario of ['exit','unknown','error','malformed']) test(`${engine}: ${scenario} fails closed`,async t=>{
    const f=await fixture(t,engine,scenario);const result=await f.start({onApproval:()=>true}).done;
    assert.ok(result.error);if(scenario!=='error')assert.equal(await f.exists(),null);
  });
}
test('codex rejects a weaker sandbox before sending a turn',async t=>{
 const f=await fixture(t,'codex','unsafe');assert.ok((await f.start().done).error);assert.equal((await f.wire()).some(x=>x.method==='turn/start'),false);
});

test('oversized approval is rejected before showing a truncated write payload',async t=>{
 const f=await fixture(t,'claude','oversized');let called=false;const result=await f.start({onApproval:()=>{called=true;return true}}).done;assert.ok(result.error);assert.equal(called,false);assert.equal(await f.exists(),null);
});

for(const scenario of ['rules','managed']) test('codex refuses unverifiable preapproval '+scenario,async t=>{const f=await fixture(t,'codex',scenario);const r=await f.start({onApproval:()=>true}).done;assert.ok(r.error);assert.equal((await f.wire()).some(x=>x.method==='turn/start'),false);assert.equal(await f.exists(),null)});


test('stop waits for a SIGTERM-ignoring descendant and leaves unrelated processes alive', { skip: process.platform === 'win32' }, async t => {
  const f=await fixture(t,'claude','stubborn');
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  t.after(()=>unrelated.kill('SIGKILL'));
  const run=f.start({onApproval:()=>true});
  let childPid;
  t.after(()=>{if(childPid){try{process.kill(childPid,'SIGKILL')}catch{}}});
  for(let n=0;n<200&&!childPid;n++) {childPid=Number(await readFile(join(f.dir,'child.pid'),'utf8').catch(()=>''));if(!childPid)await sleep(25)}
  assert.ok(childPid,'approved child must have installed its SIGTERM handler');
  run.stop();assert.match((await run.done).error,/停止/);
  let alive=true;
  for(let n=0;n<20&&alive;n++){try{process.kill(childPid,0);await sleep(25)}catch(e){assert.equal(e.code,'ESRCH');alive=false}}
  assert.equal(alive,false,'done must not resolve with an executing descendant');
  assert.doesNotThrow(()=>process.kill(unrelated.pid,0));
});


test('chat Claude has no tools or persistence and preserves a complete long JSON reply',async t=>{
 const f=await fixture(t,'claude','chat-long');const events=[];
 const result=await f.start({mode:'chat',system:'角色设定',onEvent:e=>events.push(e)}).done;
 assert.equal(result.error,null);
 const args=JSON.parse(await readFile(join(f.dir,'argv.json'),'utf8'));
 assert.equal(args[args.indexOf('--tools')+1],'');assert.ok(args.includes('--no-session-persistence'));assert.equal(args[args.indexOf('--system-prompt')+1],'角色设定');assert.equal(args.includes('--append-system-prompt'),false);
 assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).autoMemoryEnabled,false);
 assert.equal(JSON.parse(await readFile(join(f.dir,'memory-env.json'),'utf8')).disabled,'1');
 assert.equal(result.session,null);
 const text=events.filter(e=>e.type==='text').map(e=>e.text).join('');assert.equal(JSON.parse(text).reply,'中'.repeat(17000)+'complete-tail');assert.equal(events.some(e=>e.type==='tool'),false);
});
for(const scenario of ['chat-tools','chat-tool','chat-request','chat-overflow','chat-unicode-overflow','chat-malformed','chat-no-init']) test(`chat fails closed on ${scenario}`,async t=>{
 const f=await fixture(t,'claude',scenario);let approvals=0;const events=[];const r=await f.start({mode:'chat',onApproval:()=>{approvals++;return true},onEvent:e=>events.push(e)}).done;
 assert.ok(r.error);assert.equal(approvals,0);assert.ok(Buffer.byteLength(events.filter(e=>e.type==='text').map(e=>e.text).join(''))<=65536);
});
test('chat permits exactly 64KiB of text',async t=>{const f=await fixture(t,'claude','chat-boundary');const events=[];const r=await f.start({mode:'chat',onEvent:e=>events.push(e)}).done;assert.equal(r.error,null);assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join('').length,65536)});
test('chat Codex starts an ephemeral turn with no environments and no tool approvals',async t=>{
 const f=await fixture(t,'codex','codex-chat');const events=[];
 const result=await f.start({mode:'chat',onEvent:e=>events.push(e)}).done;
 assert.deepEqual(result,{session:null,error:null});
 const wire=await f.wire(), thread=wire.find(x=>x.method==='thread/start').params, turn=wire.find(x=>x.method==='turn/start').params;
 assert.equal(thread.ephemeral,true);assert.deepEqual(thread.environments,[]);assert.deepEqual(turn.environments,[]);
 assert.deepEqual(thread.dynamicTools,[]);assert.deepEqual(thread.runtimeWorkspaceRoots,[]);
 assert.equal(thread.approvalPolicy,'never');assert.equal(turn.approvalPolicy,'never');assert.equal(thread.config.web_search,'disabled');
 assert.equal(thread.config.mcp_servers.unsafe.enabled,false);assert.equal(thread.config.plugins.unsafe.enabled,false);
 assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),'hello');
});
for(const scenario of ['codex-chat-tool','codex-chat-unsafe'])test('chat rejects '+scenario,async t=>{
 const f=await fixture(t,'codex',scenario);let approvals=0;
 const result=await f.start({mode:'chat',onApproval:()=>{approvals++;return true;}}).done;
 assert.ok(result.error);assert.equal(approvals,0);
 assert.equal((await f.wire()).some(x=>x.method==='turn/start'),scenario==='codex-chat-tool');
});
test('chat cannot resume an old coding session',async t=>{const f=await fixture(t,'claude','chat-long');const r=await f.start({mode:'chat',session:'old-code-session'}).done;assert.ok(r.error);assert.equal(await readFile(join(f.dir,'argv.json'),'utf8').catch(()=>null),null)});


// Opt-in protocol/config check only: initialize is sent, never a user prompt or inference.
test('native Claude accepts the chat CLI configuration without inference', {skip:!process.env.POWER_TEST_CLAUDE_BIN}, async t=>{
 const f=await fixture(t,'claude','chat-long');assert.equal((await f.start({mode:'chat'}).done).error,null);
 const args=JSON.parse(await readFile(join(f.dir,'argv.json'),'utf8'));
 const env={...process.env,CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'};delete env.CLAUDECODE;delete env.CLAUDE_CODE_ENTRYPOINT;
 const p=spawn(process.env.POWER_TEST_CLAUDE_BIN,args,{cwd:f.dir,env,stdio:['pipe','pipe','pipe'],detached:process.platform!=='win32'});
 const close=()=>{try{process.platform==='win32'?p.kill():process.kill(-p.pid,'SIGTERM')}catch{}};
 t.after(close);
 let stderr='',buf='';p.stderr.on('data',d=>stderr=(stderr+d).slice(-1000));
 const response=await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>{close();reject(new Error('native initialization timed out'))},10000);
  const fail=e=>{clearTimeout(timeout);reject(e)};p.on('error',fail);p.on('exit',()=>fail(new Error('native initialization exited: '+stderr)));
  p.stdout.on('data',d=>{buf+=d;let n;while((n=buf.indexOf('\n'))>=0){const line=buf.slice(0,n);buf=buf.slice(n+1);let m;try{m=JSON.parse(line)}catch{continue}if(m.type==='control_response'&&m.response?.request_id==='chat-config-check'){clearTimeout(timeout);resolve(m.response)}}});
  p.stdin.write(JSON.stringify({type:'control_request',request_id:'chat-config-check',request:{subtype:'initialize'}})+'\n');
 });
 assert.equal(response.subtype,'success');close();
});
