import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const worker=fileURLToPath(new URL('./agno/worker.py',import.meta.url));
export const agnoPython=home=>process.env.POWER_AGNO_PYTHON||join(home,'runtimes','agno',process.platform==='win32'?'Scripts/python.exe':'bin/python');
export async function agnoStatus(home,python=agnoPython(home)){
 if(!existsSync(python))return {ready:false,error:'Agno 尚未安装；在 Power 项目目录运行 npm run agno:setup'};
 try{
  const {stdout}=await promisify(execFile)(python,[worker,'--probe'],{timeout:15000,env:{...process.env,AGNO_TELEMETRY:'false'}});
  const result=JSON.parse(stdout.trim());
  if(result.version!=='3.1.3')throw Error('需要 Agno 3.1.3，请重新运行 npm run agno:setup');
  return result;
 }catch(e){return {ready:false,error:'Agno 运行环境不可用：'+e.message.slice(0,500)};}
}

// No retries: after any host effect, an uncertain failure must remain visible for explicit resume.
export function runAgno({home,python=agnoPython(home),thread,signal,execute,review,repair,deliver,onEvent=()=>{},cancel=()=>{}}){
 signal?.throwIfAborted();
 if(!existsSync(python))return Promise.reject(Error('Agno 尚未安装，请运行 npm run agno:setup'));
 const dir=join(home,'agno');mkdirSync(dir,{recursive:true,mode:0o700});
 const runId=randomUUID(),phases=['execute','review','repair','deliver'];
 return new Promise((resolve,reject)=>{
  const child=spawn(python,['-u',worker],{stdio:['pipe','pipe','pipe'],env:{...process.env,AGNO_TELEMETRY:'false'},windowsHide:true});
  let error=null,result=null,stderr='',pending=Promise.resolve(),busy=false,index=0,timer;
  const fail=e=>{if(!error){error=e;cancel();}child.kill('SIGKILL');};
  const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>fail(Error('Agno 工作流无响应；进度已保留')),30000);timer.unref();};
  const abort=()=>fail(Error('任务已中断；Agno 进度已保留'));
  signal?.addEventListener('abort',abort,{once:true});
  child.stderr.on('data',b=>{stderr=(stderr+b).slice(-2000);});
  child.on('error',e=>fail(Error('Agno 启动失败：'+e.message)));
  child.stdin.on('error',e=>{if(!result&&!error)fail(Error('Agno 通信中断：'+e.message));});
  const lines=createInterface({input:child.stdout});
  lines.on('line',line=>{
   try{
    const m=JSON.parse(line);
    if(error)return;
    if(m.type==='request'){
     if(busy||m.phase!==phases[index++])throw Error('Agno 步骤顺序异常，已停止以避免重复执行');
     busy=true;clearTimeout(timer);onEvent({runId,phase:m.phase,status:'running'});
     pending=(async()=>{
      let response;
      try{signal?.throwIfAborted();response={result:await ({execute,review,repair,deliver}[m.phase])()};}
      catch(e){response={error:e.message};}
      busy=false;
      if(!error&&!child.stdin.destroyed){child.stdin.write(JSON.stringify(response)+'\n');arm();}
     })().catch(fail);
    }else if(m.type==='phase'){
     if(m.status==='skipped'){
      if(m.phase!=='repair'||phases[index++]!=='repair')throw Error('Agno 跳过了必要步骤');
     }
     onEvent({runId,phase:m.phase,status:m.status});
    }else if(m.type==='result'){
     result=m;if(m.error)error=Error(m.error);
     else if(index!==4&&!(m.waiting===true&&index===1))error=Error('Agno 未完成所有检查步骤');
    }else throw Error('Agno 返回未知消息');
   }catch(e){fail(e);}
  });
  child.on('close',async code=>{
   clearTimeout(timer);signal?.removeEventListener('abort',abort);lines.close();
   if(!result&&!error){error=Error('Agno 意外退出；请核对进度后继续。'+stderr.slice(-500));cancel();}
   await pending;
   if(error||code!==0)reject(error||Error('Agno 执行失败'));else resolve({runId,waiting:result?.waiting===true});
  });
  arm();
  child.stdin.write(JSON.stringify({runId,database:join(dir,'workflows.db'),thread:thread.id,goal:thread.task.goal,metadata:{taskId:thread.task.id,attempt:thread.task.attempt}})+'\n');
  if(signal?.aborted)abort();
 });
}
