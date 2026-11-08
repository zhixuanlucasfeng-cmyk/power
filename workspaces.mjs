// Docker is an execution environment for build/test commands, not a sandbox for the host model CLI.
import { spawn } from 'node:child_process';
import { mkdirSync, realpathSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const IMAGE='node:22-bookworm-slim';
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export async function docker(args,{timeout=20000,allowFailure=false,onOutput,signal}={}) {
  const result=await new Promise((resolve,reject)=>{
    signal?.throwIfAborted();
    const child=spawn('docker',args,{stdio:['ignore','pipe','pipe'],windowsHide:true});
    const abort=()=>child.kill('SIGKILL');signal?.addEventListener('abort',abort,{once:true});
    let output='',timedOut=false;
    const capture=b=>{output=(output+b.toString()).slice(-65536);onOutput?.(b.toString());};
    child.stdout.on('data',capture);child.stderr.on('data',capture);
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeout);
    child.once('error',e=>{signal?.removeEventListener('abort',abort);clearTimeout(timer);reject(Error('Docker 不可用：'+e.message));});
    child.once('close',code=>{signal?.removeEventListener('abort',abort);clearTimeout(timer);resolve({exitCode:code??-1,output,timedOut});});
  });
  if(!allowFailure&&(result.exitCode!==0||result.timedOut))throw Error('Docker 操作失败：'+result.output.slice(-1500));
  return result;
}
export function createWorkspaces({home}) {
  const owner=createHash('sha256').update(home).digest('hex').slice(0,16),busy=new Set();
  const records=join(home,'workspace-operations');mkdirSync(records,{recursive:true,mode:0o700});
  const name=job=>{if(!ID.test(job.id))throw Error('无效任务 ID');return `power-${owner}-${job.id}`;};
  const file=job=>{name(job);return join(records,job.id+'.json');};
  const read=job=>{const p=file(job);return existsSync(p)?JSON.parse(readFileSync(p,'utf8')):null;};
  const save=(job,operation)=>{const p=file(job);writeFileSync(p+'.tmp',JSON.stringify(operation),{mode:0o600});renameSync(p+'.tmp',p);};
  async function inspect(job){
    const n=name(job),r=await docker(['container','inspect',n],{allowFailure:true});
    if(r.exitCode!==0){if(/No such (object|container)/i.test(r.output))return null;throw Error('无法检查 Docker 环境：'+r.output.slice(-1000));}
    const d=JSON.parse(r.output)[0];
    if(d.Config?.Labels?.['power.owner']!==owner||d.Config?.Labels?.['power.task']!==job.id)throw Error('容器不属于当前 Power 任务');
    return d;
  }
  let recovery=Promise.resolve();
  const api={
    async available(){try{await docker(['info','--format','{{.ServerVersion}}'],{timeout:5000});return {ready:true,image:IMAGE};}catch{return {ready:false,image:IMAGE,error:'Docker 未启动或未安装。请启动 Docker Desktop，再刷新环境状态；不会退回本机执行。'};}},
    async start(job){
      await recovery.catch(()=>{});
      const n=name(job),expected=join(home,'worktrees',job.id);
      if(!job.worktree||!existsSync(expected)||realpathSync(job.worktree)!==realpathSync(expected))throw Error('只允许挂载当前任务的托管工作目录');
      if(busy.has(n))throw Error('开发环境正在执行命令');
      let d=await inspect(job);
      if(d){await api.stop(job);await docker(['start',n]);}
      else {
        await docker(['pull',IMAGE],{timeout:180000});
        await docker(['create','--name',n,'--label',`power.owner=${owner}`,'--label',`power.task=${job.id}`,
          '--init','--read-only','--cap-drop=ALL','--security-opt','no-new-privileges','--cpus','2','--memory','2g','--memory-swap','2g','--pids-limit','256',
          '--user',`${process.getuid?.()||1000}:${process.getgid?.()||1000}`,'--env','HOME=/tmp/power-home','--workdir','/workspace',
          '--tmpfs','/tmp:rw,nosuid,nodev,size=536870912','--mount',`type=bind,src=${realpathSync(job.worktree)},dst=/workspace`,
          '--publish','127.0.0.1::3000',IMAGE,'sh','-c','mkdir -p /tmp/power-home; exec sleep infinity']);
        await docker(['start',n]);
      }
      return api.status(job);
    },
    async status(job){const d=await inspect(job),binding=d?.NetworkSettings?.Ports?.['3000/tcp']?.[0];return {name:name(job),image:IMAGE,running:!!d?.State?.Running,state:d?.State?.Status||'missing',preview:binding?.HostIp==='127.0.0.1'?`http://127.0.0.1:${binding.HostPort}`:null,operation:read(job),limits:'2 CPU · 2 GB · 256 processes',boundary:'构建/测试命令在 Docker；模型 CLI 和其他工具仍在本机'};},
    async exec(job,{command,seconds=120,signal}={}){
      if(typeof command!=='string'||!command.trim()||command.length>12000)throw Error('命令不能为空或超过 12000 字符');
      if(!Number.isInteger(seconds)||seconds<1||seconds>600)throw Error('命令超时应为 1–600 秒');
      signal?.throwIfAborted();
      const n=name(job);if(busy.has(n))throw Error('此开发环境正在执行另一条命令');busy.add(n);
      const operation={id:randomUUID(),command,status:'running',started:new Date().toISOString()};
      let abortStop;const abort=()=>{abortStop=api.stop(job).catch(e=>{operation.error=e.message;});};
      try {
        if(!(await inspect(job))?.State?.Running)throw Error('环境未启动，请先继续任务');
        save(job,operation);
        signal?.throwIfAborted();signal?.addEventListener('abort',abort,{once:true});
        const result=await docker(['exec','--workdir','/workspace',n,'timeout','--signal=TERM','--kill-after=5',String(seconds),'sh','-lc',command],{timeout:(seconds+15)*1000,allowFailure:true});
        if(result.timedOut)await api.stop(job);
        Object.assign(operation,result,{status:signal?.aborted?'interrupted':result.exitCode===0?'completed':'failed',finished:new Date().toISOString()});save(job,operation);return operation;
      } catch(e){Object.assign(operation,{status:'failed',error:e.message,finished:new Date().toISOString()});save(job,operation);throw e;}
      finally{signal?.removeEventListener('abort',abort);await abortStop;busy.delete(n);}
    },
    async stop(job){
      const d=await inspect(job);if(d?.State?.Running)await docker(['stop','--time','2',name(job)],{timeout:15000});
      const operation=read(job);if(operation?.status==='running'&&!busy.has(name(job)))save(job,{...operation,status:'interrupted',error:'Power 已重启；命令结果不确定，请检查文件后决定下一步。',finished:new Date().toISOString()});
    },
    async remove(job){if(busy.has(name(job)))throw Error('命令仍在执行');await api.stop(job);if(await inspect(job))await docker(['rm',name(job)]);},
    recover(jobs){recovery=(async()=>{const results=await Promise.allSettled(jobs.filter(j=>j.environment==='docker').map(j=>api.stop(j)));const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;})();return recovery;},
  };
  return api;
}
