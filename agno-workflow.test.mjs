import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,writeFileSync} from 'node:fs';
import {tmpdir,homedir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {runAgno,agnoPython,agnoStatus} from './agno-workflow.mjs';

const python=process.env.POWER_AGNO_PYTHON||join(homedir(),'.power/runtimes/agno',process.platform==='win32'?'Scripts/python.exe':'bin/python');
const available=existsSync(python);
function options(t,overrides={}){
 const home=mkdtempSync(join(tmpdir(),'power-agno-'));t.after(()=>rmSync(home,{recursive:true,force:true}));
 return {home,python,thread:{id:'thread-1',task:{id:'task-1',attempt:1,goal:'Local fixture'}},signal:new AbortController().signal,
 execute:async()=>({summary:'created'}),review:async()=>({ok:true}),repair:async()=>{throw Error('Unnecessary repair');},deliver:async()=>({ok:true}),...overrides};
}
test('Agno stores the real workflow run and skips repair for verified work',{skip:!available},async t=>{
 const events=[],o=options(t,{onEvent:e=>events.push(e)}),result=await runAgno(o);
 assert.ok(result.runId);assert.ok(events.some(e=>e.phase==='repair'&&e.status==='skipped'));
 const stored=execFileSync(python,['-c',"import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); print('\\n'.join(str(r) for n, in c.execute(\"select name from sqlite_master where type='table'\") for r in c.execute('select * from '+n)))",join(o.home,'agno/workflows.db')],{encoding:'utf8'});
 assert.ok(stored.includes(result.runId));assert.ok(stored.includes('task-1'));
});
test('incomplete delivery gets one repair and still cannot pass a failed gate',{skip:!available},async t=>{
 let repairs=0,executions=0;
 await assert.rejects(runAgno(options(t,{execute:async()=>{executions++;return {};},review:async()=>({ok:false,reason:'Missing check'}),repair:async()=>{repairs++;return {};},deliver:async()=>{throw Error('Missing check');}})),/Missing check/);
 assert.equal(repairs,1);assert.equal(executions,1);
});
test('executor failure never repeats side effects or runs repair',{skip:!available},async t=>{
 let executions=0,repairs=0;
 await assert.rejects(runAgno(options(t,{execute:async()=>{executions++;throw Error('CLI failed after side effect');},repair:async()=>{repairs++;}})),/CLI failed after side effect/);
 assert.equal(executions,1);assert.equal(repairs,0);
});
test('cancellation waits for the active executor to finish stopping',{skip:!available},async t=>{
 const controller=new AbortController();let finished=false;
 const promise=runAgno(options(t,{signal:controller.signal,execute:async()=>{controller.abort();await new Promise(r=>setTimeout(r,100));finished=true;return {};}}));
 await assert.rejects(promise,/中断|abort/i);assert.equal(finished,true);
});
test('missing runtime is actionable and never executes the task',async t=>{
 let executed=false;const o=options(t,{python:join(tmpdir(),'power-no-python'),execute:async()=>{executed=true;}});
 assert.equal((await agnoStatus(o.home,o.python)).ready,false);
 await assert.rejects(runAgno(o),/Agno|agno/);assert.equal(executed,false);
 assert.match(agnoPython(o.home),/runtimes/);
});

test('worker crash cancels the host executor before the task settles',{skip:process.platform==='win32'},async t=>{
 let stop,finished=false,cancelled=false;
 const o=options(t,{execute:()=>new Promise(resolve=>{stop=()=>{finished=true;resolve({});};}),cancel:()=>{cancelled=true;stop?.();}});
 const fixture=join(o.home,'crash-worker');
 writeFileSync(fixture,`#!${process.execPath}\nprocess.stdin.once('data',()=>{console.log(JSON.stringify({type:'request',phase:'execute'}));setTimeout(()=>process.exit(9),100);});`,{mode:0o755});
 await assert.rejects(runAgno({...o,python:fixture}),/意外退出/);
 assert.equal(cancelled,true);assert.equal(finished,true);
});

test('login suspension stops real Agno before review without a false delivery failure',{skip:!available},async t=>{
 const events=[];let reviewed=false;
 const result=await runAgno(options(t,{execute:async()=>({waiting:true}),review:async()=>{reviewed=true;throw Error('must not review a login wait');},onEvent:e=>events.push(e)}));
 assert.equal(result.waiting,true);assert.equal(reviewed,false);
 assert.deepEqual(events.map(e=>[e.phase,e.status]),[['execute','running'],['execute','waiting']]);
});
