import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createWorkspaces } from './workspaces.mjs';
const temp=t=>{const p=mkdtempSync(join(tmpdir(),'power-docker-'));t.after(()=>rmSync(p,{recursive:true,force:true}));return p;};
test('workspace validation rejects unsafe paths and records no host fallback',async t=>{
 const home=temp(t),w=createWorkspaces({home});
 await assert.rejects(w.start({id:'bad/id',worktree:home}),/任务/);
 await assert.rejects(w.start({id:randomUUID(),worktree:home}),/工作目录/);
});
test('Docker separates task files and ports; bounds commands, persists results and stops safely',{skip:!process.env.POWER_TEST_DOCKER,timeout:240000},async t=>{
 const home=temp(t),w=createWorkspaces({home});
 const make=()=>{const id=randomUUID(),worktree=join(home,'worktrees',id);mkdirSync(worktree,{recursive:true});return {id,worktree};};
 const a=make(),b=make();
 t.after(async()=>{await w.remove(a);await w.remove(b);});
 await w.start(a);await w.start(b);
 const sa=await w.status(a),sb=await w.status(b);assert.equal(sa.running,true);assert.match(sa.preview,/^http:\/\/127.0.0.1:/);assert.notEqual(sa.preview,sb.preview);
 let result=await w.exec(a,{command:'echo isolated > /workspace/result; test ! -e /var/run/docker.sock; test ! -e /root/.codex; echo yes'});assert.equal(result.exitCode,0);assert.match(result.output,/yes/);assert.match(readFileSync(join(a.worktree,'result'),'utf8'),/isolated/);
 assert.equal((await w.exec(b,{command:'test ! -e /workspace/result'})).exitCode,0);
 assert.notEqual((await w.exec(a,{command:'touch /etc/power-escape'})).exitCode,0);
 const slow=w.exec(a,{command:'sleep 30',seconds:1});await assert.rejects(w.exec(a,{command:'echo racing'}),/正在执行/);result=await slow;assert.equal(result.exitCode,124);
 const reloaded=createWorkspaces({home});assert.equal((await reloaded.status(a)).operation.exitCode,124);
 await w.stop(a);assert.equal((await w.status(a)).running,false);await w.start(a);assert.match((await w.exec(a,{command:'cat result'})).output,/isolated/);
 const controller=new AbortController();const aborted=w.exec(a,{command:'sleep 30',signal:controller.signal});await new Promise(r=>setTimeout(r,200));controller.abort();assert.equal((await aborted).status,'interrupted');assert.equal((await w.status(a)).running,false);await w.start(a);
 const pending=w.exec(a,{command:'sleep 30'});await new Promise(r=>setTimeout(r,200));await w.stop(a);assert.notEqual((await pending).exitCode,0);
});
test('a failed startup reconciliation does not poison later workspace validation',async t=>{
 const home=temp(t),w=createWorkspaces({home});await assert.rejects(w.recover([{id:'bad',environment:'docker'}]));
 await assert.rejects(w.start({id:randomUUID(),worktree:home}),/工作目录/);
});
