import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createGroupChat,validateToolSchema} from './group-chat.mjs';
const owner={local:true}, chars=[{id:'a',name:'Alice',engine:'claude',bin:'fake',prompt:'Alice personality',model:'original-model'},{id:'b',name:'Bob',engine:'claude',bin:'fake'},{id:'c',name:'Carol',engine:'claude',bin:'fake'},{id:'d',name:'Dave',engine:'claude',bin:'fake'},{id:'x',name:'Codex',engine:'codex',bin:'never'}];
const schema={title:'账本',fields:[{key:'amount',label:'金额',type:'number',required:true},{key:'date',label:'日期',type:'date'},{key:'paid',label:'已付',type:'boolean'}],sum:'amount'};
function fake(outputs,calls=[]){return options=>{calls.push(options);let stop;const stopped=new Promise(resolve=>{stop=()=>resolve({error:'stopped'});});const result=(async()=>{const output=outputs.shift();if(output===null)return stopped;if(output instanceof Error)return {error:output.message};options.onEvent({type:'text',text:output??'answer'});return {error:null};})();return {done:result,stop};};}
function setup(t,options={}){const home=options.home||mkdtempSync(join(tmpdir(),'power-group-test-'));const group=createGroupChat({home,characters:()=>chars,resolveCharacter:id=>chars.find(c=>c.id===id),...options});t.after(async()=>{await group.close();if(!options.home)rmSync(home,{recursive:true,force:true});});return {group,home};}
const room=(group,members=['a'],mode='all')=>group.action({action:'room_create',title:'房间',members,mode},owner);
async function settled(group,id,status='completed'){for(let i=0;i<100;i++){const r=group.state(owner).rooms.find(r=>r.id===id);if(r.job?.status===status&&group.busy()===0)return r;await wait(5);}assert.fail('任务未达到 '+status);}

test('CEO work hands off a local request once and never dispatches for a remote room member',async t=>{
 const makima={id:'makima',name:'Makima',engine:'claude',bin:'fake'}, calls=[];
 const {group}=setup(t,{characters:()=>[...chars,makima],resolveCharacter:id=>[...chars,makima].find(c=>c.id===id),
  ceoAvailable:()=>true,dispatchCeo:input=>{calls.push(input);return {id:'mail',thread:'thread'};},harness:()=>assert.fail('Ordinary chat engine should not handle this request')});
 const r=await room(group,['makima','a']), other=await room(group);
 const action={action:'ceo_work',roomId:r.id,text:'List the registered projects',requestId:'12345678-1234-1234-1234-123456789012'};
 const remote={local:false,scope:'chat',roomIds:[r.id]};
 assert.equal(group.state(remote).capabilities.ceoWork,false);
 await assert.rejects(group.action(action,remote),{status:403});
 await assert.rejects(group.action({...action,roomId:other.id},owner),/无法交给/);
 assert.deepEqual(await group.action(action,owner),{id:'mail'});
 assert.deepEqual(await group.action(action,owner),{duplicate:true});
 await assert.rejects(group.action({...action,text:'different'},owner),{status:409});
 assert.equal(calls.length,1);
 const current=group.state(owner).rooms.find(x=>x.id===r.id);
 assert.equal(current.job,null);
 assert.equal(current.messages.length,2);
 assert.equal(current.messages[1].workThread,'thread');
 assert.equal(group.state(remote).rooms[0].messages[1].workThread,undefined);
});

test('room-scoped permission checks, host-only config, exact HTTP paths and private exports',async t=>{
 const {group}=setup(t,{harness:fake([]),bridgeFactory:()=>({list:()=>[{id:'secret-bridge'}],close:async()=>{}})});const a=await room(group),b=await room(group);const ctx={local:false,scope:'chat',roomIds:[a.id]};
 assert.deepEqual(group.state(ctx).rooms.map(r=>r.id),[a.id]);assert.deepEqual(group.state(ctx).bridges,[]);assert.deepEqual(group.state({scope:'control'}).bridges,[]);
 for(const action of ['send','read','stop','resume','tool_add','tool_row','tool_delete_row','export','room_update'])await assert.rejects(group.action({action,roomId:b.id,text:'x',requestId:'req'},ctx),{status:403});
 for(const action of ['room_create','bridge_save','bridge_enable','bridge_remove','telegram_pair_begin','telegram_pair_status','telegram_pair_confirm','telegram_pair_cancel','feishu_pair_begin','feishu_pair_status','feishu_pair_confirm','feishu_pair_cancel'])await assert.rejects(group.action({action,members:['a'],title:'bad'},ctx),{status:403});
 await assert.rejects(group.action({action:'room_update',id:a.id,title:'bad'},ctx),{status:403});await assert.rejects(group.action({action:'read',roomId:a.id},{scope:'unknown'}),{status:403});
 const exported=await group.action({action:'export',roomId:a.id},ctx);assert.equal(exported.room.id,a.id);assert.equal(JSON.stringify(exported).includes(b.id),false);assert.equal('requests' in exported.room,false);
 assert.equal(await group.handle({url:'/api/group/state/extra'},{}),false);assert.equal(await group.handle({url:'/group.js.evil'},{}),false);
});

test('Telegram onboarding is host-only and binds to an existing room without exposing its token', async t => {
 const calls=[];
 const {group}=setup(t,{harness:fake([]),bridgeFactory:()=>({list:()=>[],beginTelegramPair:async input=>{calls.push(input);return {active:true,code:'TEST-CODE'};},telegramPairStatus:async()=>({active:true,candidate:{id:'candidate'}}),confirmTelegramPair:input=>({id:'bridge',enabled:false,candidateId:input.candidateId}),cancelTelegramPair:()=>({active:false}),close:async()=>{}})});
 const r=await room(group);
 await assert.rejects(group.action({action:'telegram_pair_begin',roomId:'missing',botToken:'private'},owner),{status:404});
 assert.deepEqual(await group.action({action:'telegram_pair_begin',roomId:r.id,botToken:'private'},owner),{active:true,code:'TEST-CODE'});
 assert.deepEqual(calls,[{roomId:r.id,botToken:'private'}]);
 assert.equal(JSON.stringify(group.state(owner)).includes('private'),false);
 assert.equal((await group.action({action:'telegram_pair_status'},owner)).candidate.id,'candidate');
 assert.equal((await group.action({action:'telegram_pair_confirm',candidateId:'candidate'},owner)).enabled,false);
 assert.deepEqual(await group.action({action:'telegram_pair_cancel'},owner),{active:false});
});

test('Feishu onboarding is host-only and keeps app secret outside state', async t => {
 const calls=[];
 const {group}=setup(t,{harness:fake([]),bridgeFactory:()=>({list:()=>[],beginFeishuPair:async input=>{calls.push(input);return {active:true,code:'TEST-CODE',groups:[]};},feishuPairStatus:async()=>({active:true,candidate:{id:'om_1'}}),confirmFeishuPair:input=>({id:'bridge',enabled:false,candidateId:input.candidateId}),cancelFeishuPair:()=>({active:false}),close:async()=>{}})});
 const r=await room(group);
 await assert.rejects(group.action({action:'feishu_pair_begin',roomId:'missing',appId:'cli_1234',appSecret:'private'},owner),{status:404});
 assert.equal((await group.action({action:'feishu_pair_begin',roomId:r.id,appId:'cli_1234',appSecret:'private'},owner)).active,true);
 assert.deepEqual(calls,[{roomId:r.id,appId:'cli_1234',appSecret:'private'}]);
 assert.equal(JSON.stringify(group.state(owner)).includes('private'),false);
 assert.equal((await group.action({action:'feishu_pair_status',chatId:'oc_group'},owner)).candidate.id,'om_1');
 assert.equal((await group.action({action:'feishu_pair_confirm',candidateId:'om_1'},owner)).enabled,false);
 assert.deepEqual(await group.action({action:'feishu_pair_cancel'},owner),{active:false});
});

test('all mode stops at three, shares preceding replies and preserves role/model; no tool session reuse',async t=>{
 const calls=[];const {group,home}=setup(t,{harness:fake(['A answer','B answer','C answer'],calls)});const r=await room(group,['a','b','c','d']);await group.action({action:'send',roomId:r.id,text:'讨论',requestId:'1'});const done=await settled(group,r.id);assert.deepEqual(done.job.participants,['a','b','c']);assert.deepEqual(done.messages.filter(m=>m.kind==='assistant').map(m=>m.char),['a','b','c']);assert.match(calls[1].prompt,/A answer/);assert.equal(calls[0].mode,'chat');assert.equal(calls[0].model,'original-model');assert.match(calls[0].system,/Alice personality/);assert.equal(calls[0].session,undefined);assert.equal(calls[0].dir,join(home,'employees','a'));assert.equal(calls[1].dir,join(home,'employees','b'));assert.equal(statSync(calls[0].dir).isDirectory(),true);
});

test('automatic empty routing is quiet, internal JSON never appears in conversation',async t=>{
 const calls=[];const {group}=setup(t,{harness:fake(['{"participants":[]}'],calls)});const r=await room(group,['a','b'],'auto');await group.action({action:'send',roomId:r.id,text:'收到，谢谢',requestId:'1'});const done=await settled(group,r.id);assert.equal(calls.length,1);assert.deepEqual(done.job.participants,[]);assert.equal(done.messages.length,1);
});

test('explicit mentions skip router and invalid routing fails honestly',async t=>{
 const calls=[];const {group}=setup(t,{harness:fake(['Bob reply','{"participants":["outsider"]}'],calls)});const r=await room(group,['a','b'],'auto');await group.action({action:'send',roomId:r.id,text:'@Bob 请回答',requestId:'1'});assert.deepEqual((await settled(group,r.id)).job.participants,['b']);assert.equal(calls.length,1);await group.action({action:'send',roomId:r.id,text:'下一个问题',requestId:'2'});const failed=await settled(group,r.id,'failed');assert.equal(failed.messages.filter(m=>m.kind==='assistant').length,1);assert.match(failed.job.error,/参与者/);
});

test('Chinese @name and other installed engines use role workspaces without blocking the room',async t=>{
 const roles=[...chars,{id:'z',name:'Reze (蕾塞)',engine:'hermes',bin:'other'}],calls=[];
 const {group,home}=setup(t,{characters:()=>roles,resolveCharacter:id=>roles.find(c=>c.id===id),harness:fake(['蕾塞已收到','Alice reply'],calls)});
 const r=await room(group,['a','z'],'auto');
 assert.equal(group.state().characters.find(c=>c.id==='z').chatEngine,'claude');
 assert.equal(group.state().characters.find(c=>c.id==='z').workspace,join(home,'employees','z'));
 await group.action({action:'send',roomId:r.id,text:'@蕾塞 请回复',requestId:'1'});
 assert.deepEqual((await settled(group,r.id)).job.participants,['z']);
 assert.equal(calls[0].dir,join(home,'employees','z'));
 assert.equal(calls[0].engine,'claude');
 await group.action({action:'send',roomId:r.id,text:'@a 再回复',requestId:'2'});
 assert.deepEqual((await settled(group,r.id)).job.participants,['a']);
});

test('dedupe persists across restart, different text cannot reuse ID, pending send is busy',async t=>{
 const calls=[];const {group,home}=setup(t,{harness:fake([null],calls)});const r=await room(group);await group.action({action:'send',roomId:r.id,text:'hello',requestId:'once'});assert.equal((await group.action({action:'send',roomId:r.id,text:'hello',requestId:'once'})).duplicate,true);await assert.rejects(group.action({action:'send',roomId:r.id,text:'different',requestId:'once'}),{status:409});await assert.rejects(group.action({action:'send',roomId:r.id,text:'next',requestId:'next'}),{status:409});await group.close();
 const again=createGroupChat({home,characters:()=>chars,harness:fake([],calls)});try{assert.equal(again.state().rooms[0].job.status,'interrupted');assert.equal((await again.action({action:'send',roomId:r.id,text:'hello',requestId:'once'})).duplicate,true);assert.equal(calls.length,1);assert.equal(statSync(join(home,'rooms',r.id+'.json')).mode&0o777,0o600);}finally{await again.close();}
});

test('stop waits for harness barrier and resume skips completed role',async t=>{
 const calls=[];let finish;const harness=options=>{calls.push(options);if(calls.length===1){options.onEvent({type:'text',text:'first completed'});return {done:Promise.resolve({error:null}),stop(){}};}if(calls.length===2)return {done:new Promise(resolve=>{finish=resolve;}),stop(){}};options.onEvent({type:'text',text:'second completed'});return {done:Promise.resolve({error:null}),stop(){}};};
 const {group}=setup(t,{harness});const r=await room(group,['a','b']);await group.action({action:'send',roomId:r.id,text:'go',requestId:'1'});for(let i=0;i<100&&!finish;i++)await wait(5);assert.equal(calls.length,2);await group.action({action:'stop',roomId:r.id});assert.equal(group.busy(),1);await assert.rejects(group.action({action:'resume',roomId:r.id}),{status:409});finish({error:'stopped'});await settled(group,r.id,'cancelled');await group.action({action:'resume',roomId:r.id});const done=await settled(group,r.id);assert.equal(calls.length,3);assert.deepEqual(done.messages.filter(m=>m.kind==='assistant').map(m=>m.char),['a','b']);
});

test('close does not complete before process exits and persisted recovery retains completed replies',async t=>{
 let finish;const {group,home}=setup(t,{harness:options=>{return {done:new Promise(resolve=>{finish=resolve;}),stop(){}};}});const r=await room(group);await group.action({action:'send',roomId:r.id,text:'go',requestId:'1'});let closed=false;const closure=group.close().then(()=>{closed=true;});await wait(15);assert.equal(closed,false);assert.equal(JSON.parse(readFileSync(join(home,'rooms',r.id+'.json'))).job.status,'interrupted');finish({error:'stopped'});await closure;assert.equal(closed,true);
});

test('three slots include external work and rooms never run two concurrent turns',async t=>{
 let external=1;const calls=[];const {group}=setup(t,{externalBusy:()=>external,harness:fake([null,null,null],calls)});const ids=[];for(let i=0;i<3;i++){const r=await room(group);ids.push(r.id);await group.action({action:'send',roomId:r.id,text:'hello',requestId:'1'});}assert.equal(group.busy(),2);assert.equal(calls.length,2);assert.equal(group.state().rooms.find(r=>r.id===ids[2]).job.status,'queued');external=0;await wait(280);assert.equal(group.busy(),3);assert.equal(calls.length,3);
});

test('tool schemas reject executable structures; values validate, exact totals persist and rooms isolate',async t=>{
 for(const bad of [{...schema,script:'alert(1)'},{...schema,title:'<script>'},{...schema,fields:[{key:'x',label:'X',type:'html'}]},{...schema,fields:[{key:'__proto__',label:'X',type:'text'}]},{...schema,fields:Array(13).fill({key:'a',label:'a',type:'text'})}])assert.throws(()=>validateToolSchema(bad));
 const {group,home}=setup(t,{harness:fake([])});const a=await room(group),b=await room(group);const tool=await group.action({action:'tool_add',roomId:a.id,schema});assert.equal(tool.source,'template');
 for(const amount of ['0.1','0.2'])await group.action({action:'tool_row',roomId:a.id,toolId:tool.id,values:{amount,date:'2026-10-18',paid:false}});
 for(const values of [{amount:'NaN'},{amount:'0.1234567'},{amount:'9007199254740993'},{amount:'1',date:'2026-02-30'},{amount:'1',paid:'false'},{amount:'1',evil:'script'}])await assert.rejects(group.action({action:'tool_row',roomId:a.id,toolId:tool.id,values}));
 await assert.rejects(group.action({action:'tool_row',roomId:b.id,toolId:tool.id,values:{amount:'1'}}),{status:404});assert.equal(group.state().rooms.find(r=>r.id===a.id).tools[0].total,'0.3');await group.close();const again=createGroupChat({home,characters:()=>chars,harness:fake([])});try{assert.equal(again.state().rooms.find(r=>r.id===a.id).tools[0].total,'0.3');assert.equal(again.state().rooms.find(r=>r.id===b.id).tools.length,0);}finally{await again.close();}
});

test('agent tools are validated and attributed; malicious schema fails without fake success',async t=>{
 const {group}=setup(t,{harness:fake(['账本\n```power-tool\n'+JSON.stringify(schema)+'\n```','```power-tool\n{"title":"bad","fields":[],"script":"steal()"}\n```'])});const r=await room(group);await group.action({action:'send',roomId:r.id,text:'记账',requestId:'1'});const done=await settled(group,r.id);assert.equal(done.tools[0].source,'agent');assert.equal(done.tools[0].char,'a');await group.action({action:'send',roomId:r.id,text:'bad tool',requestId:'2'});const failed=await settled(group,r.id,'failed');assert.equal(failed.tools.length,1);assert.equal(failed.messages.filter(m=>m.kind==='assistant').length,1);
});

test('Codex characters can join a larger room through the no-tool Claude chat harness',async t=>{
 const calls=[];const {group}=setup(t,{harness:fake(['Codex character reply'],calls)});assert.equal(group.state().characters.find(c=>c.id==='x').chatEngine,'claude');const r=await room(group,['a','b','c','d','x'],'auto');await group.action({action:'send',roomId:r.id,text:'@Codex 请回答',requestId:'1'});const done=await settled(group,r.id);assert.deepEqual(done.members,['a','b','c','d','x']);assert.deepEqual(done.job.participants,['x']);assert.equal(calls[0].engine,'claude');assert.equal(calls[0].mode,'chat');assert.equal(calls[0].bin,'fake');assert.match(calls[0].system,/你是 Codex/);
});

test('group state keeps roster IDs when character resolver omits them',async t=>{
 const calls=[];const authIds=[];const {group}=setup(t,{resolveCharacter:id=>{const c=chars.find(c=>c.id===id);if(!c)return null;const {id:unused,...resolved}=c;return resolved;},authFor:id=>(authIds.push(id),'login'),harness:fake(['reply'],calls)});assert.equal(group.state().characters.find(c=>c.id==='x').chatEngine,'claude');const r=await room(group,['a','x'],'auto');await group.action({action:'send',roomId:r.id,text:'@x hello',requestId:'1'});await settled(group,r.id);assert.equal(calls[0].engine,'claude');assert.equal(authIds.includes('a'),true);
});

test('characters without a usable no-tool Claude CLI remain visible but cannot join',async t=>{
 const {group}=setup(t,{harness:()=>{assert.fail('must not invoke');},resolveCharacter:id=>({...chars.find(c=>c.id===id),bin:null})});assert.equal(group.state().characters.find(c=>c.id==='x').supported,false);await assert.rejects(room(group,['x']));await assert.rejects(room(group,['a']));assert.equal(group.state().rooms.length,0);
});

test('bridge ingress persists dedupe and provenance before inference; one attributed reply and quiet auto route',async t=>{
 let ingest,config,replies=[];const {group,home}=setup(t,{harness:fake(['Hello external','{"participants":[]}']),bridgeFactory:options=>{ingest=options.onMessage;return {list:()=>config?[config]:[],save:c=>{config={...c,id:'bridge1'};return config;},reply:async reply=>{replies.push(reply);return {status:'sent'};},close:async()=>{}};}});const r=await room(group);await group.action({action:'bridge_save',platform:'telegram',roomId:r.id,chatId:'chat1'});const event={bridgeId:'bridge1',externalId:'msg1',chatId:'chat1',senderId:'user1',senderName:'User',text:'hello'};assert.equal((await ingest(event)).accepted,true);await settled(group,r.id);assert.equal(replies.length,1);assert.match(replies[0].text,/Alice: Hello external/);assert.equal((await ingest(event)).duplicate,true);assert.equal(replies.length,1);const saved=JSON.parse(readFileSync(join(home,'rooms',r.id+'.json')));assert.equal(saved.job.source.externalId,'msg1');assert.equal(saved.job.bridgeReplyClaimed,true);assert.equal(group.state().rooms[0].job.source,undefined);
 await group.action({action:'room_update',id:r.id,mode:'auto'});await ingest({...event,externalId:'msg2',text:'谢谢'});await settled(group,r.id);assert.equal(replies.length,1);
});

test('bridge reply failure is recorded and not automatically resent',async t=>{
 let ingest,count=0,config;const {group}=setup(t,{harness:fake(['Reply']),bridgeFactory:options=>{ingest=options.onMessage;return {list:()=>[config].filter(Boolean),save:c=>(config={...c,id:'b'}),reply:async()=>{count++;throw Error('transport failed');},close:async()=>{}};}});const r=await room(group);await group.action({action:'bridge_save',roomId:r.id});const event={bridgeId:'b',externalId:'1',chatId:'c',senderId:'s',text:'hello'};await ingest(event);await settled(group,r.id);for(let i=0;i<100&&!group.state().rooms[0].job.bridgeError;i++)await wait(5);assert.match(group.state().rooms[0].job.bridgeError,/失败/);await ingest(event);assert.equal(count,1);
});

test('restart resume keeps completed member checkpoint and does not replay it',async t=>{
 const calls=[];const {group,home}=setup(t,{harness:fake(['saved A',null],calls)});const r=await room(group,['a','b']);await group.action({action:'send',roomId:r.id,text:'go',requestId:'1'});for(let i=0;i<100&&calls.length<2;i++)await wait(5);await group.close();const nextCalls=[];const again=createGroupChat({home,characters:()=>chars,harness:fake(['saved B'],nextCalls)});try{await again.action({action:'resume',roomId:r.id});const done=await settled(again,r.id);assert.equal(nextCalls.length,1);assert.match(nextCalls[0].system,/Bob/);assert.deepEqual(done.messages.filter(m=>m.kind==='assistant').map(m=>m.char),['a','b']);}finally{await again.close();}
});

test('resumed job cannot call removed members',async t=>{
 const {group}=setup(t,{harness:fake([new Error('failed')])});const r=await room(group,['a','b']);await group.action({action:'send',roomId:r.id,text:'go',requestId:'1'});await settled(group,r.id,'failed');await group.action({action:'room_update',id:r.id,members:['b']});await assert.rejects(group.action({action:'resume',roomId:r.id}),/成员已改变/);
});

test('row and tool bounds reject additions without losing persisted data',async t=>{
 const {group,home}=setup(t,{harness:fake([])});const r=await room(group);const tool=await group.action({action:'tool_add',roomId:r.id,schema});await group.close();const path=join(home,'rooms',r.id+'.json'),saved=JSON.parse(readFileSync(path));saved.tools[0].rows=Array.from({length:1000},(_,i)=>({id:'r'+i,values:{amount:'0.1'},created:'2026-10-18'}));saved.tools=Array.from({length:30},(_,i)=>({...saved.tools[0],id:i===0?tool.id:'tool'+i}));writeFileSync(path,JSON.stringify(saved));const again=createGroupChat({home,characters:()=>chars,harness:fake([])});try{await assert.rejects(again.action({action:'tool_row',roomId:r.id,toolId:tool.id,values:{amount:'1'}}),/1000/);await assert.rejects(again.action({action:'tool_add',roomId:r.id,schema}),/30/);assert.equal(again.state().rooms[0].tools[0].rows.length,1000);assert.equal(again.state().rooms[0].tools[0].total,'100');}finally{await again.close();}
});

test('uncertain bridge delivery stays visibly uncertain without automatic retry',async t=>{
 let ingest,config,count=0;const {group}=setup(t,{harness:fake(['Reply']),bridgeFactory:o=>{ingest=o.onMessage;return {list:()=>[config].filter(Boolean),save:c=>(config={...c,id:'b'}),reply:async()=>{count++;return {status:'uncertain'};},close:async()=>{}};}});const r=await room(group);await group.action({action:'bridge_save',roomId:r.id});const event={bridgeId:'b',externalId:'1',chatId:'c',senderId:'s',text:'hello'};await ingest(event);await settled(group,r.id);for(let i=0;i<100&&!group.state().rooms[0].job.bridgeStatus;i++)await wait(5);assert.equal(group.state().rooms[0].job.bridgeStatus,'uncertain');assert.match(group.state().rooms[0].job.bridgeError,/未确认/);await ingest(event);assert.equal(count,1);
});

test('restart will not duplicate a still-living runner or expose its process identity',async t=>{
 const {group,home}=setup(t,{harness:fake([new Error('failure')])});const r=await room(group);await group.action({action:'send',roomId:r.id,text:'hello',requestId:'1'});await settled(group,r.id,'failed');await group.close();const path=join(home,'rooms',r.id+'.json'),saved=JSON.parse(readFileSync(path));saved.job.status='running';saved.job.runner={pid:process.pid,identity:null};writeFileSync(path,JSON.stringify(saved));const again=createGroupChat({home,characters:()=>chars,harness:()=>assert.fail('must not replay')});try{assert.equal(again.busy(),1);assert.equal(again.state().rooms[0].job.runner,undefined);await assert.rejects(again.action({action:'resume',roomId:r.id}),{status:409});await assert.rejects(again.action({action:'stop',roomId:r.id}),{status:409});await assert.rejects(again.action({action:'send',roomId:r.id,text:'another',requestId:'2'}),{status:409});}finally{await again.close();}
});

test('late bridge receipt survives a new job and restart without mutating the new job',async t=>{
 let ingest,config,resolveReply;const {group,home}=setup(t,{harness:fake(['external answer','new local answer']),bridgeFactory:o=>{ingest=o.onMessage;return {list:()=>[config].filter(Boolean),save:c=>(config={...c,id:'b'}),reply:()=>new Promise(resolve=>{resolveReply=resolve;}),close:async()=>{}};}});const r=await room(group);await group.action({action:'bridge_save',roomId:r.id});await ingest({bridgeId:'b',externalId:'old',chatId:'c',senderId:'s',text:'old question'});const first=await settled(group,r.id);const oldId=first.job.id;assert.equal(first.deliveries[0].status,'pending');await group.action({action:'send',roomId:r.id,text:'new question',requestId:'new'});const second=await settled(group,r.id);assert.notEqual(second.job.id,oldId);resolveReply({status:'uncertain'});for(let i=0;i<100&&group.state().rooms[0].deliveries[0].status==='pending';i++)await wait(5);const after=group.state().rooms[0];assert.equal(after.deliveries[0].jobId,oldId);assert.equal(after.deliveries[0].status,'uncertain');assert.match(after.deliveries[0].error,/未确认/);assert.equal(after.job.bridgeError,undefined);await group.close();const again=createGroupChat({home,characters:()=>chars,harness:fake([])});try{const restored=again.state().rooms[0];assert.equal(restored.job.id,second.job.id);assert.equal(restored.deliveries[0].status,'uncertain');assert.equal(restored.deliveries[0].jobId,oldId);assert.equal(JSON.stringify(restored.deliveries).includes('chatId'),false);}finally{await again.close();}
});
