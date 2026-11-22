import {readFileSync,writeFileSync,mkdirSync,renameSync,existsSync,realpathSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {git,repoRoot,createReview} from './review.mjs';
import {startControlHarness} from './control-harness.mjs';
import {createControlRemote} from './control-remote.mjs';
import {createGroupChat} from './group-chat.mjs';
import {createGroupBridges} from './group-bridges.mjs';
import {processIdentity,runnerAlive} from './process-identity.mjs';
import {runApprovedCheck} from './control-loop.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const terminal=new Set(['completed','failed','cancelled','interrupted','paused']);
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
function loopOptions(input){if(!input||typeof input!=='object'||Array.isArray(input))throw fail('持续模式参数无效');
 const maxIterations=Number(input.maxIterations),maxMinutes=Number(input.maxMinutes),checkCommand=String(input.checkCommand||'').trim();
 if(!Number.isInteger(maxIterations)||maxIterations<1||maxIterations>50)throw fail('持续模式轮数须为 1–50');
 if(!Number.isInteger(maxMinutes)||maxMinutes<1||maxMinutes>720)throw fail('持续模式时间须为 1–720 分钟');
 if(!checkCommand||checkCommand.length>2000||checkCommand.includes('\0'))throw fail('请输入不超过 2000 字符的验收命令');
 return {maxIterations,maxMinutes,checkCommand};
}
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
async function body(req){let data='';for await(const chunk of req){data+=chunk;if(Buffer.byteLength(data)>100000)throw fail('请求过大',413);}try{return JSON.parse(data||'{}');}catch{throw fail('无效 JSON');}}

// This route is also used by a separate authenticated gateway. Never expose the
// original Power API through that gateway: ordinary chats have different permissions.
export function createControlPanel({home,characters,resolveCharacter,authFor=()=> 'login',authEnvironment=()=>process.env,teams=()=>[],externalBusy=()=>0,notify=()=>{},harness=startControlHarness,remoteFactory=createControlRemote,bridgeFactory=createGroupBridges,ceoAvailable,dispatchCeo,maxConcurrent=3}){
 const dir=join(home,'control'),file=join(dir,'state.json');mkdirSync(dir,{recursive:true,mode:0o700});
 let db={projects:[],sessions:[]};
 if(existsSync(file)){try{db=JSON.parse(readFileSync(file,'utf8'));if(!Array.isArray(db.projects)||!Array.isArray(db.sessions))throw Error();}catch{throw fail('控制台状态损坏，原文件已保留：'+file);}}
 for(const s of db.sessions)if(!terminal.has(s.status)){s.status='interrupted';s.error='主机服务重启；旧审批已作废，核对后继续。';if(s.loop){if(s.loop.runStartedAt)s.loop.usedMs=(s.loop.usedMs||0)+Math.max(0,Date.now()-Date.parse(s.loop.runStartedAt));s.loop.runStartedAt=null;s.loop.reason='服务重启，须核对工作目录后手动继续';}}
 const active=new Map(),approvals=new Map(),clients=new Map(),locks=new Set();let closing=false,publishing=null;
 const review=createReview(home);
 const save=()=>{writeFileSync(file+'.tmp',JSON.stringify(db),{mode:0o600});renameSync(file+'.tmp',file);};save();
 const publicSession=s=>({...s,engineSession:undefined,system:undefined,events:s.events.slice(-300)});
 const publicTeams=()=>teams().map(t=>({id:t.id,name:t.name,status:t.status,lead:t.lead,summary:t.summary,members:t.members.map(m=>({id:m.id,state:m.state,activity:m.activity,progress:m.progress,error:m.error,thread:m.thread})),tasks:t.tasks.map(t=>({id:t.id,assignee:t.assignee,title:t.title,status:t.status,result:t.result,checks:t.checks}))}));
 function state(local=true){const all=publicTeams(),r=remote.status();return {local,characters:characters().map(c=>({...c,supported:['claude','codex'].includes(c.engine),avatar:local?c.avatar:null})),projects:db.projects,sessions:db.sessions.map(publicSession),approvals:[...approvals.values()].map(({resolve,timer,...a})=>a),teams:all,team:all.find(t=>t.status==='active')||all.at(-1),remote:local?r:{enabled:true,transport:r.transport,warning:r.warning},notificationBridges:local?group.state({local:true}).bridges.filter(b=>b.platform==='telegram'&&b.enabled).map(b=>({id:b.id,roomId:b.roomId,chatId:b.chatId})):[]};}
 function broadcast(){if(publishing||closing)return;publishing=setTimeout(()=>{publishing=null;save();for(const [res,local] of clients){if(res.writableLength>1e6){res.destroy();continue;}if(!res.writableEnded)res.write('event: state\ndata: '+JSON.stringify(state(local))+'\n\n');}},120);publishing.unref();}
 function record(s,type,text,extra={}){s.updated=new Date().toISOString();s.events.push({seq:++s.seq,type,text:String(text??'').slice(0,20000),...extra,at:s.updated});let size=s.events.reduce((n,e)=>n+e.text.length,0);while(s.events.length>1&&(s.events.length>1500||size>300000))size-=s.events.shift().text.length;broadcast();}
 const find=id=>{const s=db.sessions.find(s=>s.id===id);if(!s)throw fail('找不到控制会话',404);return s;};
 function rejectPending(id){for(const a of [...approvals.values()])if(a.sessionId===id)settleApproval(a,false);}
 function settleApproval(a,allow){clearTimeout(a.timer);approvals.delete(a.id);const s=find(a.sessionId);record(s,'approval',allow?'用户批准本次操作':'本次操作未获批准',{approvalId:a.id,allowed:allow});if(s.status==='waiting_approval'&&![...approvals.values()].some(p=>p.sessionId===s.id))s.status='running';a.resolve(allow);save();broadcast();}
 function requestApproval(s,request){if(closing||!active.has(s.id)||terminal.has(s.status))return Promise.resolve(false);const details=typeof request.details==='string'?request.details:JSON.stringify(request.details??{},null,2);if(details.length>60000){record(s,'approval','操作内容超过可审阅上限，已拒绝；请拆小后重试。');return Promise.resolve(false);}return new Promise(resolve=>{const id=randomUUID(),a={id,sessionId:s.id,kind:String(request.kind||'tool'),title:String(request.title||'工具操作').slice(0,300),details,created:new Date().toISOString(),resolve};a.timer=setTimeout(()=>settleApproval(a,false),30*60000);a.timer.unref();approvals.set(id,a);s.status='waiting_approval';record(s,'approval','等待人工审批：'+a.title);save();notify('Power · 需要审批',a.title);});}
 const remaining=s=>s.loop.maxMinutes*60000-(s.loop.usedMs||0)-(s.loop.runStartedAt?Math.max(0,Date.now()-Date.parse(s.loop.runStartedAt)):0);
 function pause(s,reason){s.status='paused';s.error=null;s.loop.reason=reason;record(s,'status','持续任务暂停：'+reason);s.unread=true;notify('Power · 持续任务暂停',s.title+'：'+reason);}
 async function notifyTelegram(s){if(!s.notifyBridgeId)return;const key=`${s.status}:${s.loop?.iteration||0}`;s.telegramDeliveries??={};if(s.telegramDeliveries[key])return;const requestId=`control:${s.id}:${key}`;s.telegramDeliveries[key]={status:'uncertain'};save();try{const delivery=await group.notifyTelegram({bridgeId:s.notifyBridgeId,requestId,text:`Power · ${s.title}\n${s.status==='completed'?(s.loop?'验收命令已通过':'本轮执行结束，请在 Power 检查结果'):s.status==='paused'?'持续任务暂停：'+(s.loop?.reason||'请检查'):'任务失败：'+(s.error||'请检查')}`});s.telegramDeliveries[key]={status:delivery.status,at:delivery.at};}catch(e){s.telegramDeliveries[key]={status:'failed',error:String(e.message).slice(0,300)};}save();broadcast();}
 async function runAgent(s,entry,c,prompt,session,limitMs){
  let timedOut=false;
  const h=harness({engine:c.engine,bin:c.bin,dir:s.dir,prompt,system:`你是 ${c.name}。${c.prompt||''}\n使用用户语言回答。工作目录 ${s.dir}。所有修改和可能写文件的命令须由控制台逐次人工批准。不得绕过审批，不得自建子代理。不要在日志中显示凭据。`,model:c.model,session,environment:authEnvironment(c.engine,entry.auth),onEvent:e=>{if(active.get(s.id)===entry&&!entry.cancelled){if(e.type==='runner'&&Number.isInteger(e.pid)){s.runner={pid:e.pid,identity:processIdentity(e.pid)};save();}if(e.type==='session'&&e.session&&!s.loop){s.engineSession=e.session;save();}record(s,e.type||'log',(e.text||'')+(e.details?'\n'+e.details:''),{tool:e.tool});}},onApproval:r=>requestApproval(s,r)});
  entry.stop=h.stop;if(entry.cancelled||closing)h.stop();
  const timer=limitMs?setTimeout(()=>{timedOut=true;h.stop();},Math.max(1,limitMs)):null;timer?.unref();
  try{const result=await h.done;if(!s.loop)s.engineSession=result.session||s.engineSession;if(!runnerAlive(s.runner))s.runner=null;if(!result.error&&[...approvals.values()].some(a=>a.sessionId===s.id))result.error='CLI 在审批未结束时退出；本轮未完成。';return {...result,error:timedOut?'持续任务时间上限已到':result.error};}
  finally{clearTimeout(timer);entry.stop=()=>{};}
 }
 async function runLoop(s,entry,c){
  const loop=s.loop;if(!loop.startedAt)loop.startedAt=new Date().toISOString();loop.runStartedAt=new Date().toISOString();save();
  while(!entry.cancelled&&!closing){
   if(loop.iteration>=loop.maxIterations){pause(s,'已达到轮数上限；增加轮数后可以继续');return;}
   if(remaining(s)<=0){pause(s,'已达到时间上限；增加时间后可以继续');return;}
   const previous=loop.checks.at(-1),iteration=++loop.iteration;
   const prompt=`目标：${loop.goal}\n这是持续执行第 ${iteration}/${loop.maxIterations} 轮。先核对当前工作树，再完成下一步；不要重复已完成的修改。验收由 Power 独立执行，不能自行宣称完成。${loop.note?'\n用户补充：'+loop.note:''}${previous?'\n上一轮验收（退出码 '+previous.exitCode+'）：\n'+previous.output.slice(-2500):''}`;
   loop.reason=null;record(s,'loop',`第 ${iteration}/${loop.maxIterations} 轮开始`);save();s.status='running';
   const result=await runAgent(s,entry,c,prompt,undefined,remaining(s));if(entry.cancelled||closing)return;
   if(result.error){pause(s,result.error);return;}
   if(runnerAlive(s.runner)){pause(s,'上一轮 Agent 进程仍在运行，不能启动验收');return;}
   if(remaining(s)<=0){pause(s,'已达到时间上限；增加时间后可以继续');return;}
   const approved=await requestApproval(s,{kind:'command',title:`批准第 ${iteration} 轮验收命令`,details:JSON.stringify({directory:s.dir,command:loop.checkCommand,iteration},null,2)});
   if(entry.cancelled||closing)return;
   if(!approved){pause(s,'验收命令未获批准；核对后可继续');return;}
   if(remaining(s)<=0){pause(s,'审批期间已达到时间上限；增加时间后可以继续');return;}
   s.status='checking';record(s,'loop',`正在执行第 ${iteration} 轮验收命令`);save();
   const check=runApprovedCheck({dir:s.dir,command:loop.checkCommand,timeoutMs:Math.min(600000,Math.max(1,remaining(s))),onRunner:pid=>{if(Number.isInteger(pid)){s.runner={pid,identity:processIdentity(pid)};save();}}});entry.stop=check.stop;
   if(entry.cancelled||closing)check.stop();
   const resultCheck=await check.done;entry.stop=()=>{};s.runner=null;if(entry.cancelled||closing)return;
   const status=resultCheck.error?'error':resultCheck.exitCode===0?'passed':'failed';
   const snap=await snapshot(s);const current={iteration,status,exitCode:resultCheck.exitCode,output:resultCheck.output.slice(-4000),error:resultCheck.error||null,version:snap.version,at:new Date().toISOString()};
   loop.checks.push(current);loop.stalled=loop.lastVersion===snap.version?(loop.stalled||1)+1:1;loop.lastVersion=snap.version;record(s,'check',status==='passed'?'验收通过':resultCheck.error||`验收未通过（退出码 ${resultCheck.exitCode}）`,{iteration,exitCode:resultCheck.exitCode});save();
   if(status==='passed'){s.status='completed';s.error=null;loop.reason='验收命令通过';record(s,'status','持续任务验收通过。');s.unread=true;notify('Power · '+c.name,'持续任务验收通过：'+s.title);return;}
   if(status==='error'){pause(s,resultCheck.error);return;}
   if(loop.stalled>=3){pause(s,'连续三轮验收失败且代码没有变化，请检查任务或验收命令');return;}
  }
 }
 async function execute(s){
  const entry={stop:()=>{},cancelled:false};entry.finished=new Promise(resolve=>{entry.finish=resolve;});active.set(s.id,entry);s.status='starting';save();broadcast();
  try{
   if(runnerAlive(s.runner))throw fail('原 Agent 进程仍在运行；请先停止原进程，避免重复执行。');
   if(!s.dir){const target=join(dir,'worktrees',s.id);mkdirSync(dirname(target),{recursive:true});await git(s.projectDir,['worktree','add','-b',s.branch,target,s.base]);s.dir=target;save();}
   if(entry.cancelled||closing)return;
   const c=resolveCharacter(s.char);if(!c||!['claude','codex'].includes(c.engine)||!c.bin)throw fail('角色对应的 Claude Code / Codex CLI 不可用，请在主机登录后重试');if(c.engine!==s.engine)throw fail('角色引擎已改变，请建立新任务以保留原会话');
   entry.auth=authFor(s.char);authEnvironment(c.engine,entry.auth);if(s.authMode&&s.authMode!==entry.auth)s.engineSession=null;s.authMode=entry.auth;save();
   if(realpathSync(await repoRoot(s.dir))!==realpathSync(s.dir))throw fail('隔离工作目录已变化，无法安全继续');
   s.status='running';record(s,'status','主机开始执行；文件和命令操作需要本次人工批准。');
   if(s.loop)await runLoop(s,entry,c);
   else {const result=await runAgent(s,entry,c,s.prompt,s.engineSession);if(!entry.cancelled&&!closing){s.status=result.error?'failed':'completed';s.error=result.error||null;record(s,'status',result.error||'本轮执行结束；请检查日志、测试结果和差异。');s.unread=true;notify('Power · '+c.name,result.error?'控制任务失败：'+result.error:'控制任务已回复：'+s.title);}}
  }catch(e){if(!entry.cancelled&&!closing){s.status='failed';s.error=e.message;record(s,'status',e.message);s.unread=true;notify('Power · 控制任务失败',e.message);}}
  finally{if(s.loop?.runStartedAt){s.loop.usedMs=(s.loop.usedMs||0)+Math.max(0,Date.now()-Date.parse(s.loop.runStartedAt));s.loop.runStartedAt=null;}rejectPending(s.id);const shouldNotify=!entry.cancelled&&!closing&&['completed','failed','paused'].includes(s.status);active.delete(s.id);save();entry.finish();broadcast();pump();if(shouldNotify)await notifyTelegram(s);}
 }
 function pump(){if(closing)return;while(active.size+group.busy()+externalBusy()<maxConcurrent){const next=db.sessions.find(s=>s.status==='queued');if(!next)break;void execute(next);}}
 const tick=setInterval(()=>{pump();if(clients.size)broadcast();},2000);tick.unref();
 async function snapshot(s){if(!s.dir)throw fail('任务尚未创建工作目录');const snap=await review.snapshot(s.dir,s.base);const head=(await git(s.dir,['rev-parse','HEAD'])).trim();const nums=await git(s.dir,['diff','--numstat','--no-renames','-z',s.base,'--']);for(const row of nums.split('\0'))if(row.startsWith('-\t-\t'))snap.omitted.push(row.slice(4));return {...snap,version:createHash('sha256').update(snap.version+head).digest('hex')};}
 async function action(b,{local=true}={}){
  if(closing)throw fail('服务正在关闭',503);
  switch(b.action){
   case 'project_add':{if(!local)throw fail('项目只能在主机登记',403);const path=await repoRoot(String(b.dir||''));let p=db.projects.find(p=>p.dir===path);if(!p){p={id:randomUUID(),dir:path};db.projects.push(p);save();broadcast();}return p;}
   case 'start':{
    const project=db.projects.find(p=>p.id===b.project);if(!project)throw fail('请先在主机登记项目');const c=resolveCharacter(b.char);if(!c||c.hidden||!['claude','codex'].includes(c.engine))throw fail('请选择已安装的 Claude Code / Codex 角色');
    const prompt=String(b.prompt||'').trim();if(!prompt||prompt.length>24000)throw fail('任务必须在 1–24000 字符之间');if(db.sessions.filter(s=>!terminal.has(s.status)).length>=12)throw fail('等待执行的任务过多');
    const base=(await git(project.dir,['rev-parse','--verify','HEAD'])).trim();if(db.sessions.filter(s=>!terminal.has(s.status)).length>=12)throw fail('等待执行的任务过多');const id=randomUUID(),now=new Date().toISOString();
    const loop=b.loop?{...loopOptions(b.loop),goal:prompt,iteration:0,checks:[],reason:null,startedAt:null,runStartedAt:null,usedMs:0,stalled:0}:null;
    const notifyBridgeId=b.notifyBridgeId===undefined?null:String(b.notifyBridgeId);if(notifyBridgeId&&!group.state({local:true}).bridges.some(b=>b.id===notifyBridgeId&&b.platform==='telegram'&&b.enabled))throw fail('请选择已连接并启用的 Telegram 聊天');
    const s={id,char:b.char,engine:c.engine,title:prompt.slice(0,80),prompt,project:project.id,projectDir:project.dir,base,branch:'codex/control-'+id.slice(0,8),dir:null,status:'queued',events:[],seq:0,created:now,updated:now,error:null,...(loop?{loop}:{}),...(notifyBridgeId?{notifyBridgeId}:{})};db.sessions.push(s);save();broadcast();pump();return publicSession(s);
   }
   case 'resume':{const s=find(b.id);if(active.has(s.id)||locks.has(s.id)||!terminal.has(s.status)||runnerAlive(s.runner))throw fail('上一轮或原 Agent 进程仍在运行，请先停止后继续');if(s.loop&&s.status==='completed')throw fail('持续任务已经验收通过；新目标请建立新任务');if(db.sessions.filter(s=>!terminal.has(s.status)).length>=12)throw fail('等待执行的任务过多');if(!s.dir||!existsSync(s.dir))throw fail('原工作目录不存在，不能恢复');const prompt=String(b.prompt||'请继续。先检查已有文件和结果，避免重复已完成的操作。').trim();if(!prompt||prompt.length>24000)throw fail('继续说明过长或为空');
    if(s.loop){const limits={maxIterations:s.loop.maxIterations,maxMinutes:s.loop.maxMinutes};if(b.loop){if(typeof b.loop!=='object'||Array.isArray(b.loop)||Object.keys(b.loop).some(k=>!['maxIterations','maxMinutes'].includes(k)))throw fail('继续时只能增加轮数或时间');for(const k of ['maxIterations','maxMinutes'])if(b.loop[k]!==undefined){const n=Number(b.loop[k]),cap=k==='maxIterations'?50:720;if(!Number.isInteger(n)||n<=limits[k]||n>cap)throw fail('持续模式上限只能增加');limits[k]=n;}}if(s.loop.iteration>=limits.maxIterations)throw fail('已达到轮数上限，请增加轮数再继续');if(s.loop.usedMs>=limits.maxMinutes*60000)throw fail('已达到时间上限，请增加时间再继续');Object.assign(s.loop,limits);s.loop.note=b.prompt?prompt:null;s.loop.reason=null;}
    else s.prompt=prompt;s.error=null;s.status='queued';s.unread=false;record(s,'user',prompt);save();pump();return publicSession(s);}
   case 'stop':{const s=find(b.id),a=active.get(s.id);if(terminal.has(s.status))return publicSession(s);s.status='cancelled';if(a){a.cancelled=true;a.stop();}rejectPending(s.id);record(s,'status','用户停止了本轮执行。');save();broadcast();return publicSession(s);}
   case 'read':{const s=find(b.id);s.unread=false;save();broadcast();return {};}
   case 'approve':{if(typeof b.allow!=='boolean')throw fail('审批结果必须是 true 或 false');const a=approvals.get(b.id);if(!a||!active.has(a.sessionId))throw fail('审批已过期或处理过',409);settleApproval(a,b.allow);return {allowed:b.allow};}
   case 'diff':return snapshot(find(b.id));
   case 'git':{
    const s=find(b.id);if(active.has(s.id)||!terminal.has(s.status)||locks.has(s.id)||runnerAlive(s.runner))throw fail('请先停止 Agent，再操作 Git');if(b.confirm!==true)throw fail('请确认本次 Git 操作');if(!['commit','pull','push'].includes(b.operation))throw fail('未知 Git 操作');locks.add(s.id);
    try{const snap=await snapshot(s);if(snap.branch!==s.branch)throw fail('当前分支与任务分支不同，请先在主机核对');if(b.version!==snap.version)throw fail('代码已变化，请重新查看差异再确认',409);if(snap.omitted.length)throw fail('差异包含无法预览的文件，请在主机检查后操作');
     let result='';const hooks=join(dir,'disabled-hooks');mkdirSync(hooks,{recursive:true});const args=['-c','core.hooksPath='+hooks];
     if(b.operation==='commit'){const message=String(b.message||'').trim();if(!message||message.length>2000)throw fail('请输入提交说明');await git(s.dir,[...args,'add','--all']);result=await git(s.dir,[...args,'commit','-m',message]);}
     if(b.operation==='pull'){if(snap.status.trim())throw fail('有未提交改动，不能拉取');result=await git(s.dir,[...args,'pull','--ff-only']);}
     if(b.operation==='push')result=await git(s.dir,[...args,'push','--set-upstream','origin',s.branch]);
     record(s,'git',result);save();return {output:result};
    }finally{locks.delete(s.id);}
   }
   case 'pair':{if(!local)throw fail('仅主机可生成配对码',403);if(b.scope==='chat'){const rooms=group.state({local:true}).rooms;if(!Array.isArray(b.roomIds)||!b.roomIds.length||b.roomIds.some(id=>!rooms.some(r=>r.id===id)))throw fail('请选择存在的群聊');}return remote.pair({scope:b.scope||'control',roomIds:b.roomIds||[]});}
   case 'remote_start':if(!local)throw fail('仅主机可开启远程入口',403);return remote.start({tunnel:b.tunnel===true,host:b.lan===true?'0.0.0.0':'127.0.0.1'});
   case 'remote_stop':if(!local)throw fail('仅主机可关闭远程入口',403);await remote.stop();return remote.status();
   case 'revoke':if(!local)throw fail('仅主机可撤销设备',403);remote.revoke(b.id);return remote.status();
   default:throw fail('未知控制台操作');
  }
 }
 async function handle(req,res,ctx={local:true}){
  const {local=true}=ctx;
  if(await group.handle(req,res,ctx))return true;
  const url=new URL(req.url,'http://localhost'),p=url.pathname;
  if(!['/control','/control.js','/control.css','/api/control/state','/api/control/events','/api/control/action'].includes(p))return false;
  try{
   if(ctx.scope==='chat')throw fail('此设备仅授权群聊',403);
   if(p.startsWith('/control')){if(req.method!=='GET')throw fail('Method not allowed',405);const name=p==='/control'?'control.html':p.slice(1);res.writeHead(200,{'Content-Type':name.endsWith('.html')?'text/html; charset=utf-8':name.endsWith('.css')?'text/css; charset=utf-8':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});res.end(readFileSync(join(root,name)));return true;}
   if(p==='/api/control/state'&&req.method==='GET'){json(res,200,state(local));return true;}
   if(p==='/api/control/action'&&req.method==='POST'){json(res,200,await action(await body(req),{local}));broadcast();return true;}
   if(p==='/api/control/events'&&req.method==='GET'){
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write('retry: 3000\nevent: state\ndata: '+JSON.stringify(state(local))+'\n\n');clients.set(res,local);const beat=setInterval(()=>res.write(': keepalive\n\n'),15000);beat.unref();res.on('close',()=>{clearInterval(beat);clients.delete(res);});return true;
   }
   throw fail('Method not allowed',405);
  }catch(e){if(!res.headersSent)json(res,e.status||400,{error:e.message});else res.end();return true;}
 }
 const group=createGroupChat({home,characters,resolveCharacter,authFor,authEnvironment,externalBusy:()=>active.size+externalBusy(),notify,harness,bridgeFactory,ceoAvailable,dispatchCeo});
 const remote=remoteFactory({home,handle});
 return {state,action,handle,group,busy:()=>active.size+group.busy(),async close(){closing=true;clearInterval(tick);clearTimeout(publishing);const pending=[];for(const [id,a] of active){pending.push(a.finished);a.cancelled=true;const s=find(id);s.status='interrupted';s.error='服务关闭，核对后继续';rejectPending(id);a.stop();}for(const res of clients.keys())res.end();save();await Promise.all([group.close(),remote.close(),...pending]);}};
}
