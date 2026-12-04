import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, realpathSync, symlinkSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { git, repoRoot } from './review.mjs';
export const LIMIT_RE=/^(?:you(?:'ve| have) (?:hit|reached) your (?:[\w-]+ )?(?:session |usage )?limit\b|usage limit reached\b|out of usage credits\b)/i;
const LIMIT_RETRY_MS=30*60*1000; // Used when a CLI reports quota exhaustion without a reset timestamp.
const terminal = j => ['completed','failed','cancelled','interrupted','blocked','skipped','waiting_user','needs_review','answered'].includes(j.status);
const SHUTDOWN='Power 正在关闭；工作目录和对话检查点已保留';
export function createJobs({ home, run, stop = () => {}, recover = () => null, beforeResume = () => {}, workspaces, onUpdate = () => {}, maxConcurrent = 3, externalBusy = () => 0, knownQuotaReset = () => null }) {
  const path = join(home,'jobs.json'), worktrees = join(home,'worktrees');
  mkdirSync(worktrees,{recursive:true,mode:0o700});
  let jobs = [];
  if(existsSync(path)) {
    try { jobs=JSON.parse(readFileSync(path,'utf8')); if(!Array.isArray(jobs)||jobs.some(j=>!j?.id||!j.status))throw Error(); }
    catch { throw new Error('任务记录无法读取；原文件已保留，请检查 '+path); }
  }
  for(const job of jobs) if(job.status==='interrupted'&&job.retryAt&&job.error===SHUTDOWN) {
    job.status='queued';
    job.error='等待模型额度重试';
  } else if(!terminal(job)&&!job.retryAt) {
    let result;try{result=recover(job);}catch(e){job.status='interrupted';job.error='无法读取原对话，原文件已保留：'+e.message;continue;}
    Object.assign(job,result ? {status:job.team?(result.verified?result.status||'completed':'blocked'):result.error?'failed':'completed',result:result.text,error:result.error||null,verified:result.verified,checks:result.checks} : {status:'interrupted',error:'Power 重启中断了任务；检查已有结果后可继续，不会自动重放操作'});
  }
  for(const job of jobs) if(job.status==='queued'&&job.retryAt) {
    const reset=knownQuotaReset(job);
    if(Number.isFinite(reset)&&reset>Date.now()){
      job.retryAt=Math.max(job.retryAt,reset);
      job.error='等待模型额度重置';
    }
  }
  const executing=new Set(),mutating=new Map();
  let pumping=false,stopping=false,retryTimer;
  const save=()=>{const tmp=path+'.tmp';writeFileSync(tmp,JSON.stringify(jobs),{mode:0o600});renameSync(tmp,path);};
  const publish=job=>{try{onUpdate(structuredClone(job));}catch(e){console.error('Task notification failed:',e.message);}};
  const update=(job,patch)=>{
    const at=new Date().toISOString();
    job.seq=(job.seq||0)+1;
    // Keep transition history in the same atomic snapshot as the task state.
    if(patch.status)job.history=[...(job.history||[]),{seq:job.seq,at,status:patch.status,attempt:patch.attempt||job.attempt||1}].slice(-200);
    Object.assign(job,patch,{updated:at});save();
    if (!patch.checkpoint) publish(job);
  };
  const find=(id,parent)=>{const j=jobs.find(x=>x.id===id&&(!parent||x.parent===parent));if(!j)throw Error('找不到任务');return j;};
  save();
  async function execute(job) {
    try {
      if(job.isolate) {
        const target=job.worktree||join(worktrees,job.id);
        if(!existsSync(target)) {
          if(job.attempt>1&&job.worktree)throw Error('原工作目录已丢失，不能安全恢复；请创建新任务');
          await git(job.repo,['worktree','add','--detach',target,job.commit]);
          // Fresh worktrees have no installed deps; share the repo's so offline tests run without installing.
          // ponytail: root node_modules only; nested workspace packages and build outputs are not linked.
          const deps=join(job.repo,'node_modules');
          if(existsSync(deps)&&!existsSync(join(target,'node_modules'))){
            const exclude=join((await git(job.repo,['rev-parse','--path-format=absolute','--git-common-dir'])).trim(),'info','exclude');
            mkdirSync(join(exclude,'..'),{recursive:true});
            if(!(existsSync(exclude)&&readFileSync(exclude,'utf8').split('\n').includes('/node_modules')))appendFileSync(exclude,'\n/node_modules\n');
            symlinkSync(deps,join(target,'node_modules'));
          }
        }
        // A crash after worktree creation must reuse, never overwrite, its contents.
        if(realpathSync(await repoRoot(target))!==realpathSync(target))throw Error('工作目录不是预期的 Git worktree');
        update(job,{dir:target,worktree:target});
      }
      if(terminal(job))return;
      if(job.environment==='docker') {
        if(!workspaces)throw Error('Docker 开发环境未启用');
        update(job,{workspace:await workspaces.start(job)});
      }
      if(terminal(job))return;
      update(job,{status:'running'});
      const result=await run(job,(thread,turnStart)=>{
        update(job,{childThread:thread,turnStart});
        if(terminal(job))stop(thread);
      },checkpoint=>{if(!terminal(job))update(job,{checkpoint});});
      // Subscription quota ran out: wait and retry the same job instead of reporting it blocked.
      if(result.limited&&!terminal(job)){
        const now=Date.now(), reset=Number.isFinite(result.quota?.resetsAt)&&result.quota.resetsAt>now?result.quota.resetsAt:null;
        update(job,{status:'queued',attempt:(job.attempt||1)+1,retryAt:reset||now+LIMIT_RETRY_MS,
          error:reset?'等待模型额度重置':'额度用完，30 分钟后自动重试：'+result.limited});
        return;
      }
      // Preserve real partial output even after cancellation, without changing its status.
      update(job,{...(!terminal(job)?{status:job.team?(result.status||'blocked'):result.error?'failed':'completed'}:{}),result:result.text||'',verified:result.verified,checks:result.checks,...(!terminal(job)?{error:result.error||null}:{})});
    } catch(e) { if(!terminal(job))update(job,{status:'failed',error:String(e.message).slice(0,1000)}); }
    finally {
      if(job.environment==='docker')try{await workspaces?.stop(job);}catch(e){update(job,{environmentError:e.message});}
      executing.delete(job.id);pump();
    }
  }
  function pump() {
    if(pumping||stopping)return;pumping=true;
    try {while(executing.size+externalBusy()<maxConcurrent){const j=jobs.find(x=>x.status==='queued'&&!(x.retryAt>Date.now()));if(!j)break;executing.add(j.id);update(j,{status:'starting',retryAt:null});void execute(j);}}
    finally {pumping=false;}
    const next=Math.min(...jobs.filter(x=>x.status==='queued'&&x.retryAt>Date.now()).map(x=>x.retryAt));
    if(next<Infinity){clearTimeout(retryTimer);retryTimer=setTimeout(pump,next-Date.now()+1000);retryTimer.unref?.();}
  }
  return {
    pump,
    async close(){stopping=true;clearTimeout(retryTimer);for(const j of jobs.filter(x=>!terminal(x)&&!(x.status==='queued'&&x.retryAt))){update(j,{status:'interrupted',error:SHUTDOWN});if(j.childThread)stop(j.childThread);}await Promise.allSettled(jobs.filter(j=>j.environment==='docker').map(j=>workspaces?.stop(j)));},
    list:parent=>jobs.filter(j=>!parent||j.parent===parent).map(j=>({...structuredClone(j),busy:executing.has(j.id)||mutating.has(j.id)})),
    async start({parent,dir,char,tasks,isolate=true,environment='host',team,reuse}) {
      if(stopping)throw Error('Power 正在关闭');
      if(!['host','docker'].includes(environment))throw Error('无效开发环境');
      if(environment==='docker'&&!isolate)throw Error('Docker 任务必须使用独立 Git 工作目录');
      if(!Array.isArray(tasks)||!tasks.length||tasks.length>3||tasks.some(t=>!t.prompt?.trim()||t.prompt.length>(team?64000:12000)))throw Error('每次可创建 1–3 个任务，每个任务必须有明确说明');
      if(jobs.filter(j=>!terminal(j)).length+tasks.length>12)throw Error('待执行任务过多，请等待现有任务完成');
      if(reuse&&(!team||reuse.team?.teamId!==team.teamId||reuse.team?.memberId!==team.memberId||executing.has(reuse.id)||!terminal(reuse)))throw Error('不能复用仍在运行或其他成员的工作区');
      if(reuse)beforeResume(reuse);
      let repo,commit;
      if(isolate){repo=await repoRoot(dir);commit=(await git(repo,['rev-parse','--verify','HEAD'])).trim();}
      if(stopping)throw Error('Power 正在关闭');
      const created=tasks.map(t=>({id:randomUUID(),parent,char:t.char||char,title:String(t.title||t.prompt).slice(0,80),prompt:t.prompt,dir,isolate,environment,repo,commit,status:'queued',attempt:1,created:new Date().toISOString()}));
      if(team)for(const j of created){j.team=structuredClone(team);if(reuse)Object.assign(j,{dir:reuse.dir,worktree:reuse.worktree,childThread:reuse.childThread,repo:reuse.repo,commit:reuse.commit});}
      jobs.push(...created);save();created.forEach(publish);pump();return structuredClone(created);
    },
    async resume(id,parent){
      const j=find(id,parent);
      if(j.team)throw Error('团队任务请从团队面板核对后继续，不能单独重放旧任务');
      if(stopping)throw Error('Power 正在关闭');
      if(executing.has(id)||mutating.has(id))throw Error('上一轮或环境操作仍在结束，请稍后恢复');
      if(!['interrupted','failed','cancelled'].includes(j.status))throw Error('任务正在运行或无需恢复');
      if(j.removed)throw Error('工作目录已移除，请创建新任务');
      if(jobs.filter(j=>!terminal(j)).length>=12)throw Error('待执行任务过多');
      beforeResume(j);
      // Reserve synchronously before any await: double-clicks cannot create two attempts.
      update(j,{status:'queued',attempt:(j.attempt||1)+1,error:null});pump();return structuredClone(j);
    },
    cancel(id,parent){const j=find(id,parent);if(terminal(j))return structuredClone(j);update(j,{status:'cancelled'});if(j.childThread)stop(j.childThread);return structuredClone(j);},
    cancelParent(parent){for(const j of jobs.filter(x=>x.parent===parent&&!terminal(x)))this.cancel(j.id);},
    async wait(parent,signal,seconds=45){const end=Date.now()+Math.min(60,Math.max(1,seconds))*1000;while(Date.now()<end&&this.list(parent).some(j=>!terminal(j))){signal?.throwIfAborted();await new Promise(r=>setTimeout(r,500));}signal?.throwIfAborted();return this.list(parent);},
    async workspace(id,action,args={},thread){
      const j=find(id);
      if(thread&&j.childThread!==thread)throw Error('只能操作当前子任务的开发环境');
      if(j.environment!=='docker'||!j.worktree)throw Error('此任务没有 Docker 开发环境');
      if(action==='status')return workspaces.status(j);
      if(action==='stop'&&!thread&&mutating.get(id)==='exec'){await workspaces.stop(j);return workspaces.status(j);}
      if(mutating.has(id))throw Error('环境操作正在运行，请稍后重试');
      mutating.set(id,action);
      try {
        if(action==='exec')return await workspaces.exec(j,args);
        if(thread)throw Error('Agent 不能修改环境生命周期');
        if(action==='start'){if(!terminal(j)||executing.has(id))throw Error('任务仍在运行');return await workspaces.start(j);}
        if(action==='stop'){await workspaces.stop(j);return await workspaces.status(j);}
        throw Error('不支持的开发环境操作');
      }finally{mutating.delete(id);}
    },
    async removeWorktree(id){
      const j=find(id);if(j.team)throw Error('团队成员工作区仍供后续任务使用，请在团队归档后手动保留与清理');if(!j.worktree)throw Error('任务没有托管工作目录');
      if(!terminal(j)||executing.has(id)||mutating.has(id))throw Error('任务或环境操作仍在运行');
      mutating.set(id,'remove');
      try {
      const head=(await git(j.worktree,['rev-parse','HEAD'])).trim();
      if(head!==j.commit)throw Error('工作目录包含新提交，请先保留或整合这些提交');
      if((await git(j.worktree,['status','--porcelain','--untracked-files=all'])).trim())throw Error('工作目录有未保存的改动，不能移除');
      if(j.environment==='docker')await workspaces.remove(j);
      await git(j.repo,['worktree','remove',j.worktree]);update(j,{worktree:null,removed:true});return {removed:true};
      }finally{mutating.delete(id);}
    },
  };
}
