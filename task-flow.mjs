import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { scopedFile } from './artifacts.mjs';
import { processIdentity, runnerAlive } from './process-identity.mjs';

const active = new Set(['running','checking','delivering']);
export function beginTask(t, goal, resume=false) {
  if(t.task?.checks?.some(c=>runnerAlive(c.runner)))throw Error('旧检查进程仍在运行，请先结束它再继续');
  if(resume){
    if(!t.task || !['interrupted','needs_review','failed','waiting_user','blocked','skipped'].includes(t.task.status))throw Error('这个任务无需继续');
    t.task={...t.task,status:'running',attempt:t.task.attempt+1,summary:'',artifact:null,browserResult:null,error:null,outcome:null};
  }else t.task={id:randomUUID(),goal,dir:t.dir,status:'running',attempt:1,checks:[],plan:[],created:new Date().toISOString()};
  t.task.updated=new Date().toISOString();
  return t.task;
}
export function recoverTask(t) {
  if(!t.task || !active.has(t.task.status))return false;
  t.task.status='interrupted';t.task.error='Power 重启，已有文件和检查记录已保留';
  for(const c of t.task.checks)if(c.status==='running')c.status='interrupted';
  for(const [phase,status] of Object.entries(t.task.workflow?.stages||{}))if(status==='running')t.task.workflow.stages[phase]='interrupted';
  t.unread=true;return true;
}
export function settleTask(t,{stopped=false,error,waiting=false}={}) {
  if(!t.task)return;
  const task=t.task;
  if(waiting&&!stopped){task.status='waiting_user';task.error=null;task.summary='等待你完成登录或验证码，回答后自动继续原任务';
    for(const [phase,status] of Object.entries(task.workflow?.stages||{}))if(['running','failed'].includes(status))task.workflow.stages[phase]='waiting';
    task.updated=new Date().toISOString();return;
  }
  task.status=stopped?'interrupted':error?'failed':task.status==='delivering'?(['blocked','skipped'].includes(task.outcome)?task.outcome:task.kind==='answer'?'answered':'completed'):'needs_review';
  task.error=stopped?'任务已停止，可核对进度后继续':error || (task.status==='needs_review'?'Agent 已结束，但尚未交付经过检查的结果。可继续完成验证。':null);
  for(const [phase,status] of Object.entries(task.workflow?.stages||{}))if(status==='running')task.workflow.stages[phase]=stopped?'interrupted':'failed';
  task.updated=new Date().toISOString();
}

function runCheck(check,dir,seconds,signal,changed) {
  return new Promise(resolve=>{
    let ended=false,timer,reason='';
    const child=spawn(check.command,{cwd:dir,shell:true,detached:process.platform!=='win32',stdio:['ignore','pipe','pipe']});
    const append=b=>{check.output=(check.output+b).slice(-16000);};
    const stop=why=>{
      reason=why;
      if(!child.pid)return;
      if(process.platform==='win32')spawn('taskkill',['/pid',String(child.pid),'/T','/F'],{stdio:'ignore'}).on('error',()=>child.kill());
      else try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}
    };
    const abort=()=>stop('检查已中断');
    const finish=(code,error)=>{
      if(ended)return;ended=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
      check.exitCode=code;check.runner=null;check.status=signal.aborted?'interrupted':reason||error||code!==0?'failed':'passed';
      if(reason||error)append('\n'+(reason||error));check.finished=new Date().toISOString();resolve(check);
    };
    child.stdout.on('data',append);child.stderr.on('data',append);
    child.on('error',e=>finish(null,e.message));child.on('close',code=>finish(code));
    child.on('spawn',()=>{check.runner={pid:child.pid,identity:processIdentity(child.pid)};changed();if(signal.aborted)abort();});
    signal.addEventListener('abort',abort,{once:true});
    timer=setTimeout(()=>stop('检查超时'),seconds*1000);
  });
}
const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');

// All four assertions must originate from the browser on the same Reddit post.
function publicationVerified(task){
  if(!task.publicationRequired)return true;
  const evidence={};
  for(const part of ['title','author','body','permalink']){
    const c=task.checks.findLast(c=>c.attempt===task.attempt&&c.name==='浏览器：publication-'+part&&c.status==='passed');
    try{evidence[part]={...JSON.parse(c.output),url:c.browserUrl};}catch{return false;}
  }
  const postId=url=>{const u=URL.parse(url||'');if(u?.protocol!=='https:')return null;return u&&['reddit.com','www.reddit.com','old.reddit.com'].includes(u.hostname)?u.pathname.match(/^\/r\/[^/]+\/comments\/([a-z0-9]+)(?:\/|$)/i)?.[1]:u?.hostname==='redd.it'?u.pathname.slice(1).replace(/\/$/,''):null;};
  const id=postId(evidence.permalink.url);
  return !!id&&Object.values(evidence).every(e=>postId(e.url)===id&&typeof e.actual==='string'&&e.actual===e.expected)&&
    postId(evidence.permalink.actual)===id&&evidence.author.actual.replace(/^u\//,'')===task.publicationRequired.account&&
    evidence.title.actual.length>=10&&evidence.body.actual.length>=80&&evidence.body.actual.includes(task.publicationRequired.domain);
}

// An independent delivery gate, called again after the model process has exited.
export function reviewTask(t){
  const task=t.task,checks=task?.checks.filter(c=>c.attempt===task.attempt)||[];
  if(task?.status!=='delivering'||!task.summary?.trim())return {ok:false,reason:'尚未通过 task_result 提交交付说明'};
  if(['blocked','skipped'].includes(task.outcome))return {ok:true,outcome:task.outcome,summary:task.summary};
  if(!publicationVerified(task))return {ok:false,reason:'发布任务缺少同一真实帖子上标题、作者、全文及永久链接的浏览器验证'};
  if(checks.some(c=>c.status!=='passed'))return {ok:false,reason:'仍有失败或中断的检查'};
  if(task.kind!=='answer'&&!checks.length)return {ok:false,reason:'工作任务缺少实际检查'};
  if(task.kind==='answer'&&(checks.length||task.artifact))return {ok:false,reason:'工作任务不能按普通问答交付'};
  for(const c of checks)if(c.path&&c.sha256){
    try{if(digest(c.path)!==c.sha256)return {ok:false,reason:`检查后文件发生变化：${c.path}`};}
    catch{return {ok:false,reason:`已检查的文件无法读取：${c.path}`};}
  }
  return {ok:true,summary:task.summary,checks:checks.length};
}

export async function taskAction({thread:t,roots,artifacts,emit,signal},args) {
  const task=t.task;
  if(!task)throw Error('当前聊天没有可操作的任务；后台子任务请使用 workspace 和 show_artifact');
  if(args.action==='status')return task;
  signal.throwIfAborted();
  if(!active.has(task.status))throw Error('任务已结束，请先继续任务');
  if(task.status==='checking')throw Error('已有检查在运行，请等待结果');
  const changed=()=>{task.updated=new Date().toISOString();emit({t:'task',task:structuredClone(task)});};
  if(args.action==='browser_check'){
    // Internal entry point only; task_result's public schema does not accept this action.
    const e=args.evidence,name='浏览器：'+e.name;
    const current=task.checks.filter(c=>c.attempt===task.attempt&&c.name!==name);
    if(current.length>=40)throw Error('本次最多保留 40 项检查，请复用已有检查名称');
    const preview=args.preview; // Host-owned Page binding survives History API and fragment changes.
    const check={id:randomUUID(),name,attempt:task.attempt,status:e.passed?'passed':'failed',output:JSON.stringify(e),finished:new Date().toISOString(),
      browserUrl:e.url,browserPreviewPath:preview?.path,browserPreviewHash:preview?.sha256};
    task.checks=[...task.checks.filter(c=>c.attempt!==task.attempt).slice(-40),...current,check];task.status='running';task.artifact=null;changed();return check;
  }
  if(args.action==='check'){
    if(!!args.command===!!args.path)throw Error('检查必须指定 command 或 path 其中之一');
    const check={id:randomUUID(),name:args.name||args.command||args.path,attempt:task.attempt,status:'running',output:'',started:new Date().toISOString()};
    // Re-running the same named check supersedes its previous failure, keeping other failures visible.
    const current=task.checks.filter(c=>c.attempt===task.attempt&&c.name!==check.name);
    if(current.length>=40)throw Error('本次最多保留 40 项检查，请复用已有检查名称');
    task.checks=[...task.checks.filter(c=>c.attempt!==task.attempt).slice(-40),...current,check];
    task.status='checking';task.artifact=null;changed();
    try{
      if(args.command){check.command=args.command;await runCheck(check,t.dir,args.seconds??120,signal,changed);}
      else{
        check.path=scopedFile(args.path,roots);const data=readFileSync(check.path);
        if(!data.length)throw Error('结果文件为空');
        check.sha256=digest(check.path);check.output=`文件可读取，${data.length} 字节；这不代表内容质量或程序功能测试通过。`;check.status='passed';
      }
    }catch(e){check.status=signal.aborted?'interrupted':'failed';check.output=e.message;}
    finally{check.finished??=new Date().toISOString();if(task.status==='checking')task.status='running';changed();}
    return check;
  }
  if(args.action==='finish'){
    if(!args.summary?.trim())throw Error('需要简短的交付说明');
    if(['blocked','skipped'].includes(args.outcome)){task.outcome=args.outcome;task.summary=args.summary;task.status='delivering';task.artifact=null;task.browserResult=null;changed();return {status:args.outcome,message:'已记录未完成原因，不会显示发布成功。'};}
    if(!publicationVerified(task))throw Error('发布任务必须先在同一真实帖子上完成 publication-title、publication-author、publication-body、publication-permalink 四项 browser assert；未发布请 finish(outcome="blocked" 或 "skipped",summary=原因)。');
    const checks=task.checks.filter(c=>c.attempt===task.attempt);
    if(args.kind!=='answer'&&(!checks.length||checks.some(c=>c.status!=='passed')))throw Error('请先执行实际检查，修复失败后再交付');
    if(args.kind==='answer'&&(args.path||checks.length))throw Error('有产物或检查记录的任务不能按普通问答交付');
    let artifact=null;
    if(args.path){
      const path=scopedFile(args.path,roots),check=checks.findLast(c=>c.path===path&&c.sha256);
      if(!check)throw Error('请先对要交付的文件执行 path 检查');
      if(digest(path)!==check.sha256)throw Error('文件在检查后发生变更，请重新检查');
      if(checks.some(c=>c.browserPreviewPath===path&&c.browserPreviewHash!==check.sha256))throw Error('浏览器测试对应旧版文件，请重新 open_local 并重跑浏览器检查');
      artifact=artifacts.add(path,args.title);emit({t:'artifact',...artifact});
    }
    const browserCheck=checks.findLast(c=>c.status==='passed'&&c.browserUrl&&(!args.path||c.browserPreviewPath===scopedFile(args.path,roots)));
    task.browserResult=browserCheck?{url:browserCheck.browserUrl}:null;
    task.outcome='completed';
    task.kind=args.kind||'work';task.summary=args.summary;task.artifact=artifact;task.status='delivering';changed();
    return {status:'delivering',message:'结果已记录；Agent 正常结束后通知用户并打开结果。',artifact};
  }
  throw Error('未知任务操作');
}

export function taskPrompt(t) {
  if(!t.task)return '';
  return `\nPower task ${t.task.id}, attempt ${t.task.attempt}. Work folder: ${t.dir}.
For an actionable request, carry it through execution, relevant tests, and delivery using existing tools. Use update_plan for multi-step work. Do not stop after proposing a plan. Repair failed checks and rerun them under the SAME check name. Call task_result(action="check",command=...,name=...) for actual build/tests; for documents/content use file checks plus your substantive review. File readability alone is NOT a functionality or content-quality test. Before delivering a file, call check with its absolute path, then finish with path and an accurate summary of checks and limitations. For HTML use Power browser(action="open_local",args={path:absolutePath}), click controls and record real DOM assertions with browser(action="assert",args={selector:CSS,text:expectedText,name:checkName}); for full websites navigate their HTTP dev-server URL. Do not ask the user to perform routine tests, and do not use file: URLs or a separate browser. Then finish with the checked result. Never claim tests you did not run. For simple conversation/questions only, finish(kind="answer",summary=...) without tests. If blocked, ask the user through request_user_input; don't invent success or use kind=answer to bypass verification. For blocked or skipped work use finish(outcome="blocked" or "skipped",summary=reason); never label a skip report as completed work. For a Reddit publication, use browser assert with names publication-title, publication-author, publication-body, publication-permalink on the same actual post, including the shortlink field. External publishing and login still follow their existing approval/handoff rules. Only finish when all requested work is done; then send the final reply.\n`;
}
