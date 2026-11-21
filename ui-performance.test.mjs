import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const ui=readFileSync(new URL('./ui.html',import.meta.url),'utf8');
const source=ui.slice(ui.indexOf('async function open(id,'),ui.indexOf('function setBusy('));

test('opening long history scrolls once rather than forcing layout for every event',async()=>{
 let layouts=0,rendered=0;
 const chat={get scrollHeight(){layouts++;return 100;},scrollTop:0};
 const ctx={chatView:0,cur:null,turn:null,group:null,dir:'~',THREADS:[],document:{hidden:true},
  $:()=>chat,leaveRoom(){},setBusy(){},setDir(){},loadThreads(){},maybeOpenTask(){},
  render(e,scroll=true){rendered++;if(scroll)chat.scrollTop=chat.scrollHeight;},
  fetch:async()=>({json:async()=>({id:'long',events:Array.from({length:853},()=>({t:'text',d:'test'}))})})};
 await runInNewContext(source+'\nopen("long",false)',ctx);
 assert.equal(rendered,853);assert.equal(layouts,1);
});

test('poll appends new events and stops when another view of the same chat opens',async()=>{
 const rendered=[],timers=[];let reads=0;
 const ctx={chatView:3,cur:'same',turn:null,$:()=>({scrollHeight:100}),
  render:e=>rendered.push(e),setTimeout:cb=>timers.push(cb),
  fetch:async()=>{reads++;return{json:async()=>({running:true,events:[{t:'text',d:'old'},{t:'text',d:'new'}]})}}};
 const result=runInNewContext(source+'\npoll("same",1,3)',ctx);
 timers.shift()();await new Promise(r=>setImmediate(r));
 assert.deepEqual(rendered.filter(x=>x.t==='text').map(x=>x.d),['new']);
 ctx.chatView=4;timers.shift()();await result;
 assert.equal(reads,1,'obsolete poll must not fetch or repaint');
});

test('a previous send stream cannot duplicate events after switching back to its chat',async()=>{
 const rendered=[];let read=false;
 const ctx={busy:false,cur:'same',chatView:1,char:'himeno',dir:'~',group:null,activeRoomId:null,pending:[],
  $:()=>({value:'hello'}),paintFiles(){},grow(){},boom(){},render:e=>rendered.push(e),setBusy(){},loadThreads(){},loadMem(){},TextDecoder,
  fetch:async()=>({ok:true,body:{getReader:()=>({read:async()=>{if(read)return{done:true};read=true;ctx.chatView=2;return{value:new TextEncoder().encode('{"t":"text","d":"duplicate"}\n'),done:false};}})}})};
 const send=ui.slice(ui.indexOf('async function send()'),ui.indexOf('async function loadMem()'));
 await runInNewContext(send+'\nsend()',ctx);
 assert.equal(rendered.filter(e=>e.t==='text').length,0);
});

test('sending to a busy team member queues the message instead of stopping their work',async()=>{
 const calls=[],input={value:'Please inspect this after your current work'};
 const ctx={busy:true,cur:'member-thread',activeRoomId:null,pending:[],window:{powerTeamThread:{id:'member-thread',info:{teamId:'team',memberId:'a'}}},crypto:{randomUUID:()=> 'request'},$:()=>input,grow(){},status(){},setTimeout(){},fetch:async(path,options)=>{calls.push({path,body:JSON.parse(options.body)});return{ok:true,json:async()=>({queued:true})};}};
 const send=ui.slice(ui.indexOf('async function send()'),ui.indexOf('async function loadMem()'));await runInNewContext(send+'\nsend()',ctx);
 assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/teams/action');assert.equal(calls[0].body.to,'a');assert.equal(input.value,'');
});
