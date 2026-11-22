import {readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, readdirSync, chmodSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {startControlHarness} from './control-harness.mjs';
import {processIdentity,runnerAlive} from './process-identity.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const clone=value=>structuredClone(value);
const now=()=>new Date().toISOString();
const pending=new Set(['queued','routing','running']);
const plain=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&Object.getPrototypeOf(o)===Object.prototype;
function keys(o,allowed){if(!plain(o)||Object.keys(o).some(k=>!allowed.includes(k)))throw fail('不支持的字段');}
function text(v,max=2000){if(typeof v!=='string'||!v.trim()||v.length>max)throw fail('文本为空或超过长度限制');return v.trim();}
function label(v,max=100){const s=text(v,max);if(/[<>\u0000-\u001f]/u.test(s))throw fail('标签不能含 HTML 或控制字符');return s;}
export function validateToolSchema(value){
 keys(value,['title','fields','sum']);const title=label(value.title);
 if(!Array.isArray(value.fields)||!value.fields.length||value.fields.length>12)throw fail('工具需包含 1–12 个字段');
 const seen=new Set();const fields=value.fields.map(f=>{
  keys(f,['key','label','type','required','options']);
  if(typeof f.key!=='string'||!/^\w{1,40}$/.test(f.key)||['__proto__','constructor','prototype'].includes(f.key)||seen.has(f.key))throw fail('字段标识无效或重复');seen.add(f.key);
  if(!['text','number','date','boolean','select'].includes(f.type))throw fail('不支持的字段类型');
  if(f.required!==undefined&&typeof f.required!=='boolean')throw fail('required 必须是布尔值');
  const out={key:f.key,label:label(f.label),type:f.type,required:f.required===true};
  if(f.type==='select'){if(!Array.isArray(f.options)||!f.options.length||f.options.length>30)throw fail('选项需包含 1–30 项');out.options=f.options.map(o=>label(o));if(new Set(out.options).size!==out.options.length)throw fail('选项重复');}
  else if(f.options!==undefined)throw fail('仅选择字段可以设置选项');return out;
 });
 if(value.sum!==undefined&&!fields.some(f=>f.key===value.sum&&f.type==='number'))throw fail('合计字段必须是数字字段');
 return {title,fields,...(value.sum!==undefined?{sum:value.sum}:{})};
}
// Decimal strings preserve six decimal places exactly; sums use integer arithmetic.
function decimal(v){if(typeof v!=='string'&&typeof v!=='number')throw fail('数字格式错误');const s=String(v);if(!/^-?\d{1,12}(?:\.\d{1,6})?$/.test(s))throw fail('数字最多 12 位整数、6 位小数');return s;}
function rowValues(schema,values){keys(values,schema.fields.map(f=>f.key));const out={};for(const f of schema.fields){const v=values[f.key];if(v===undefined||v===null||v===''){if(f.required)throw fail(`${f.label} 为必填项`);continue;}
 if(f.type==='number')out[f.key]=decimal(v);
 else if(f.type==='boolean'){if(typeof v!=='boolean')throw fail('布尔字段格式错误');out[f.key]=v;}
 else if(f.type==='date'){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)throw fail('日期无效');out[f.key]=v;}
 else {out[f.key]=text(v);if(f.type==='select'&&!f.options.includes(v))throw fail('选项无效');}
 }return out;}
function sum(tool){if(!tool.schema.sum)return undefined;let total=0n;for(const r of tool.rows){const s=r.values[tool.schema.sum];if(s===undefined)continue;const [whole,fraction='']=String(s).replace(/^-/,'').split('.');total+=(String(s).startsWith('-')?-1n:1n)*(BigInt(whole)*1000000n+BigInt(fraction.padEnd(6,'0')));}const negative=total<0n;if(negative)total=-total;return (negative?'-':'')+String(total/1000000n)+(total%1000000n?'.'+String(total%1000000n).padStart(6,'0').replace(/0+$/,''):'');}

export function createGroupChat({home,characters=()=>[],resolveCharacter,authFor=()=> 'login',authEnvironment=()=>process.env,externalBusy=()=>0,notify=()=>{},harness=startControlHarness,bridgeFactory,ceoAvailable=()=>false,dispatchCeo}){
 const directory=join(home,'rooms');mkdirSync(directory,{recursive:true,mode:0o700});chmodSync(directory,0o700);
 const rooms=new Map(),active=new Map(),replies=new Set(),bridgeSource=Symbol('bridgeSource');let closing=false,bridges;
 const save=room=>{const path=join(directory,room.id+'.json'),temp=path+'.tmp';writeFileSync(temp,JSON.stringify(room),{mode:0o600});chmodSync(temp,0o600);renameSync(temp,path);};
 for(const filename of readdirSync(directory).filter(f=>/^[\w-]+\.json$/.test(f))){let room;try{room=JSON.parse(readFileSync(join(directory,filename),'utf8'));if(!room.id||filename!==room.id+'.json'||!Array.isArray(room.messages)||!Array.isArray(room.tools)||!Array.isArray(room.requests))throw Error();}catch{throw fail('群聊数据损坏；原文件已保留');}room.deliveries??=[];if(!Array.isArray(room.deliveries))throw fail('群聊回执数据损坏；原文件已保留');for(const delivery of room.deliveries)if(delivery.status==='pending'){delivery.status='uncertain';delivery.error='主机重启前未确认外部平台送达，不会自动重发';delivery.updated=now();}if(pending.has(room.job?.status)){room.job.status='interrupted';room.job.error='主机已重启，请检查已完成回复后继续';save(room);}rooms.set(room.id,room);save(room);}
 const allCharacters=()=>typeof characters==='function'?characters():characters;
 const character=id=>resolveCharacter?resolveCharacter(id):allCharacters().find(c=>c.id===id);
 const admin=ctx=>ctx?.local===true||ctx?.scope==='control';
 function auth(ctx){if(!admin(ctx)&&!(ctx?.scope==='chat'&&Array.isArray(ctx.roomIds)))throw fail('无群聊访问权限',403);}
 function find(id,ctx){auth(ctx);if(!admin(ctx)&&!ctx.roomIds.includes(id))throw fail('无此房间权限',403);const room=rooms.get(id);if(!room)throw fail('房间不存在',404);return room;}
 function host(ctx){auth(ctx);if(ctx?.local!==true)throw fail('仅主机可以修改房间或机器人配置',403);}
 function publicRoom(room,{local=false}={}){const {requests,...out}=clone(room);for(const m of out.messages){delete m.requestId;if(!local)delete m.workThread;}if(out.job){delete out.job.source;delete out.job.bridgeReplyClaimed;delete out.job.runner;}out.tools=out.tools.map(t=>({...t,...(t.schema.sum?{total:sum(t)}:{})}));return out;}
 function chatCharacter(id) {
  const c=character(id);
  if(!c||c.hidden)return null;
  if(['claude','codex'].includes(c.engine))return c.bin?c:null;
  for(const profile of allCharacters()){
   if(profile.engine!=='codex')continue;
   const host=character(profile.id);
   if(host?.bin&&!host.hidden)return {...c,engine:'codex',bin:host.bin,model:host.model,authId:profile.id};
  }
  return null;
 }
 const employeeDir=id=>join(home,'employees',id);
 function state(ctx={local:true}){auth(ctx);return {local:ctx.local===true,characters:allCharacters().map(profile=>{const c=character(profile.id)||profile,chat=chatCharacter(profile.id),supported=!!chat,name=c.name||profile.name,zh=c.zh||profile.zh||name.match(/\(([^)]+)\)/u)?.[1];return {id:profile.id,name,zh,engine:c.engine,role:c.role,supported,...(ctx.local===true?{workspace:employeeDir(profile.id)}:{}),...(chat?.authId?{chatEngine:'codex',reason:'群聊使用 Codex 的 ChatGPT 登录'}:!supported?{reason:'此角色没有可用的无工具群聊引擎'}:{})};}),rooms:[...rooms.values()].filter(r=>admin(ctx)||ctx.roomIds.includes(r.id)).map(room=>publicRoom(room,ctx)),bridges:ctx.local===true?bridges?.list()||[]:[],capabilities:{ceoWork:ctx.local===true&&ceoAvailable(),tools:['text','number','date','boolean','select'],maxMembers:30,maxParticipants:3,maxConcurrent:3,noTools:true,supportedEngines:['claude','codex','other-via-codex']}};}
 function members(ids){if(!Array.isArray(ids)||!ids.length||ids.length>30||new Set(ids).size!==ids.length)throw fail('请选择 1–30 个不同角色');for(const id of ids){if(!chatCharacter(id))throw fail('该角色没有可用的无工具群聊引擎');mkdirSync(employeeDir(id),{recursive:true,mode:0o700});}return [...ids];}
 function push(room,kind,value,extra={}){room.messages.push({id:randomUUID(),kind,text:value,created:now(),...extra});}
 function addTool(room,schema,source,char){if(room.tools.length>=30)throw fail('每房间最多 30 个工具');const tool={id:randomUUID(),schema:validateToolSchema(schema),rows:[],source,...(char?{char}:{})};room.tools.push(tool);return tool;}
 async function turn(room,entry,id,prompt,routing=false){
  const c=chatCharacter(id);
  if(!c)throw fail('角色的安全群聊引擎不可用，请在主机检查对应的 Claude Code 或 Codex 登录');
  const workdir=employeeDir(id);mkdirSync(workdir,{recursive:true,mode:0o700});let output='',protocolError;
  const h=harness({mode:'chat',engine:c.engine,bin:c.bin,dir:workdir,model:c.model,environment:authEnvironment(c.engine,c.authId?authFor(c.authId):entry.auth[id]),system:routing?'你只负责选择群聊参与者。严格输出 JSON，不调用工具。':`你是 ${c.name||id}。${c.prompt||c.system||''}\n使用用户语言回复，以自己的角色身份发言。你没有工具权限，不执行代码或电脑操作。需要表单、记账、清单时仅输出 fenced power-tool JSON，schema={title,fields:[{key,label,type:text|number|date|boolean|select,required?,options?}],sum?:numberFieldKey}。禁止HTML、脚本、网络或代码。`,prompt,onApproval:async()=>false,onEvent:e=>{if(entry.cancelled||closing)return;if(e.type==='runner'&&Number.isInteger(e.pid)){room.job.runner={pid:e.pid,identity:processIdentity(e.pid)};save(room);}if(e.type==='text'){output+=String(e.text||'');if(Buffer.byteLength(output)>65536){protocolError='回复超过 64 KiB 限制';entry.stop();}}else if(e.type==='tool'){protocolError='群聊返回了禁止的工具调用';entry.stop();}}});
  entry.stop=h.stop;if(entry.cancelled||closing||protocolError)h.stop();const result=await h.done;entry.stop=()=>{};if(!runnerAlive(room.job.runner))delete room.job.runner;
  if(entry.cancelled||closing)throw fail('本轮已停止');if(protocolError)throw fail(protocolError);if(result?.error)throw fail(String(result.error).slice(0,1000));if(!output.trim())throw fail('CLI 没有返回有效文本');return output.trim();
 }
 const context=room=>JSON.stringify(room.messages.slice(-60).map(m=>({kind:m.kind,char:m.char,text:m.text}))).slice(-48000);
 function explicit(room,request){const ids=[];for(const id of room.members){const c=character(id);for(const alias of [id,c?.name,c?.zh,c?.name?.match(/\(([^)]+)\)/u)?.[1]].filter(Boolean)){const escaped=alias.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');if(new RegExp('@'+escaped+'(?=$|[\\s，,。.!！?？:：])','iu').test(request)){ids.push(id);break;}}}return ids.slice(0,3);}
 async function execute(room){
  const entry={cancelled:false,stop:()=>{},auth:Object.fromEntries(room.members.map(id=>[id,authFor(id)]))};entry.finished=new Promise(resolve=>{entry.finish=resolve;});active.set(room.id,entry);const job=room.job;
  try{
   if(!job.routed){const requested=explicit(room,job.text);if(requested.length)job.participants=requested;else if(room.mode==='all'||/@(?:all|全员)(?=$|\s|[，,。!！])/iu.test(job.text))job.participants=room.members.slice(0,3);else{job.status='routing';save(room);const router=room.members.find(id=>chatCharacter(id)?.engine==='codex')??room.members[0];const output=await turn(room,entry,router,`根据群聊上下文选择真正需要回复的成员，允许无人参与。最多三名，仅从 members 选择。只输出 {"participants":["memberId"]}，不解释。\nmembers=${JSON.stringify(room.members.map(id=>({id,name:character(id)?.name,role:character(id)?.role})))}\n上下文=${context(room)}`,true);let parsed;try{parsed=JSON.parse(output);}catch{throw fail('路由器未返回有效 JSON');}keys(parsed,['participants']);if(!Array.isArray(parsed.participants)||parsed.participants.length>3||parsed.participants.some(id=>!room.members.includes(id))||new Set(parsed.participants).size!==parsed.participants.length)throw fail('路由器返回了无效参与者');job.participants=parsed.participants;}job.routed=true;save(room);}
   for(const id of job.participants){if(job.completed.includes(id))continue;if(entry.cancelled||closing)throw fail('本轮已停止');job.status='running';job.activeChar=id;save(room);const output=await turn(room,entry,id,`以下是群聊上下文，请直接回复最近的用户消息，并考虑前面成员的回复。\n${context(room)}`);
    const schemas=[];for(const match of output.matchAll(/```power-tool\s*\n([\s\S]*?)```/g)){let value;try{value=JSON.parse(match[1]);}catch{throw fail('角色生成的小工具不是有效 JSON');}schemas.push(validateToolSchema(value));}if(room.tools.length+schemas.length>30)throw fail('每房间最多 30 个工具');
    for(const schema of schemas)addTool(room,schema,'agent',id);push(room,'assistant',output,{char:id,source:'agent',jobId:job.id});job.completed.push(id);delete job.activeChar;room.unread=true;save(room);
   }
   job.status='completed';job.error=null;save(room);if(job.participants.length)try{notify('Power · 群聊',room.title+' 已回复');}catch{}
  }catch(error){if(!entry.cancelled&&!closing){job.status='failed';job.error=String(error.message).slice(0,1000);room.unread=true;save(room);}}
  finally{delete job.activeChar;save(room);active.delete(room.id);entry.finish();pump();sendBridgeReply(room,job);}
 }
 function sendBridgeReply(room,job){const promise=replyBridge(room,job);replies.add(promise);promise.finally(()=>replies.delete(promise)).catch(()=>{});}
 async function replyBridge(room,job){if(!job.source||job.bridgeReplyClaimed||job.status!=='completed'||!job.participants.length||!bridges)return;job.bridgeReplyClaimed=true;const receipt={jobId:job.id,status:'pending',created:now(),updated:now()};room.deliveries.push(receipt);save(room);const reply=room.messages.filter(m=>m.kind==='assistant'&&m.jobId===job.id).map(m=>`${character(m.char)?.name||m.char}: ${m.text}`).join('\n\n');try{if(!reply)throw fail('无可发送回复');const delivery=await bridges.reply({...job.source,text:reply});receipt.status=delivery?.status==='sent'?'sent':'uncertain';if(receipt.status==='uncertain')receipt.error='外部平台未确认送达，不会自动重发';}catch{receipt.status='failed';receipt.error='回复外部平台失败，未自动重发';}receipt.updated=now();job.bridgeStatus=receipt.status;if(receipt.error)job.bridgeError=receipt.error;save(room);}
 const runningCount=()=>active.size+[...rooms.values()].filter(r=>!active.has(r.id)&&runnerAlive(r.job?.runner)).length;
 function pump(){if(closing)return;while(runningCount()+Number(externalBusy()||0)<3){const room=[...rooms.values()].find(r=>r.job?.status==='queued'&&!active.has(r.id));if(!room)break;void execute(room);}}
 const timer=setInterval(pump,250);timer.unref();
 async function action(b,ctx={local:true}){
  auth(ctx);if(closing)throw fail('服务正在关闭',503);if(!plain(b))throw fail('无效操作');
  if(b.action==='room_create'){host(ctx);if(rooms.size>=100)throw fail('最多 100 个房间');const mode=b.mode??'auto';if(!['auto','all'].includes(mode))throw fail('无效模式');const room={id:randomUUID(),title:label(b.title),members:members(b.members),mode,messages:[],tools:[],requests:[],deliveries:[],job:null,unread:false,created:now()};rooms.set(room.id,room);save(room);return publicRoom(room);}
  if(['telegram_pair_begin','telegram_pair_status','telegram_pair_confirm','telegram_pair_cancel'].includes(b.action)){
   host(ctx);if(!bridges)throw fail('机器人桥未配置',503);
   if(b.action==='telegram_pair_begin'){find(b.roomId,ctx);return bridges.beginTelegramPair({roomId:b.roomId,botToken:b.botToken});}
   if(b.action==='telegram_pair_status')return bridges.telegramPairStatus();
   if(b.action==='telegram_pair_confirm')return bridges.confirmTelegramPair({candidateId:b.candidateId});
   return bridges.cancelTelegramPair();
  }
  if(['feishu_pair_begin','feishu_pair_status','feishu_pair_confirm','feishu_pair_cancel'].includes(b.action)){
   host(ctx);if(!bridges)throw fail('机器人桥未配置',503);
   if(b.action==='feishu_pair_begin'){find(b.roomId,ctx);return bridges.beginFeishuPair({roomId:b.roomId,appId:b.appId,appSecret:b.appSecret});}
   if(b.action==='feishu_pair_status')return bridges.feishuPairStatus({chatId:b.chatId});
   if(b.action==='feishu_pair_confirm')return bridges.confirmFeishuPair({candidateId:b.candidateId});
   return bridges.cancelFeishuPair();
  }
  if(['bridge_save','bridge_enable','bridge_remove'].includes(b.action)){host(ctx);if(!bridges)throw fail('机器人桥未配置',503);if(b.action==='bridge_save'){const {action,...config}=b;find(config.roomId,ctx);return bridges.save(config);}if(b.action==='bridge_enable'){if(typeof b.enabled!=='boolean')throw fail('enabled 必须是布尔值');return bridges.enable(b.id,b.enabled);}return bridges.remove(b.id);}
  const room=find(b.roomId||b.id,ctx);
  switch(b.action){
   case 'ceo_work':{
    host(ctx);
    if(!room.members.includes('makima')||!dispatchCeo)throw fail('此群无法交给玛奇玛工作');
    const message=text(b.text,12000),requestId=text(b.requestId,36);
    if(!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(requestId))throw fail('无效的工作请求编号');
    const previous=room.messages.find(m=>m.source==='ceo-request'&&m.requestId===requestId);
    if(previous){
      if(previous.text!==message)throw fail('工作请求编号已被使用',409);
      return {duplicate:true};
    }
    if(room.messages.length>1996)throw fail('房间记录达到上限，请导出并新建房间');
    const receipt=dispatchCeo({requestId:'ceo-room:'+room.id+':'+requestId,text:message});
    push(room,'user',message,{source:'ceo-request',requestId});
    push(room,'system','已交给玛奇玛工作队列，可在团队或她的工作对话查看进展。',{...(receipt.thread?{workThread:receipt.thread}:{})});
    save(room);
    return {id:receipt.id};
   }
   case 'room_update':{host(ctx);if(active.has(room.id)||pending.has(room.job?.status)||runnerAlive(room.job?.runner))throw fail('请等待本轮结束后修改房间',409);const title=b.title===undefined?room.title:label(b.title),ids=b.members===undefined?room.members:members(b.members),mode=b.mode??room.mode;if(!['auto','all'].includes(mode))throw fail('无效模式');Object.assign(room,{title,members:ids,mode});break;}
   case 'send':{
    const requestId=text(b.requestId,200),message=text(b.text,24000);const existing=room.requests.find(r=>r.id===requestId);if(existing){if(existing.text!==message)throw fail('requestId 已用于另一条消息',409);return {duplicate:true,job:existing.jobId===room.job?.id?publicRoom(room).job:{id:existing.jobId,status:existing.status||'completed'},room:publicRoom(room)};}
    if(active.has(room.id)||pending.has(room.job?.status)||room.job?.status==='interrupted'||runnerAlive(room.job?.runner))throw fail('房间忙，请停止或恢复当前任务',409);
    if(room.messages.length>1996||room.requests.length>=10000)throw fail('房间记录达到上限，请导出并新建房间');
    if(room.job){const prior=room.requests.find(r=>r.jobId===room.job.id);if(prior)prior.status=room.job.status;}
    const job={id:randomUUID(),status:'queued',text:message,participants:[],completed:[],routed:false,created:now(),...(ctx[bridgeSource]?{source:ctx[bridgeSource]}:{})};push(room,'user',message,{source:'user'});room.job=job;room.requests.push({id:requestId,text:message,jobId:job.id});room.unread=false;save(room);pump();return {job:publicRoom(room).job,room:publicRoom(room)};
   }
   case 'stop':{const entry=active.get(room.id);if(!entry&&runnerAlive(room.job?.runner))throw fail('原 CLI 仍在运行；请先在主机停止原进程',409);if(room.job&&(pending.has(room.job.status)||room.job.status==='interrupted')){room.job.status='cancelled';room.job.error='用户已停止本轮';if(entry){entry.cancelled=true;entry.stop();}}break;}
   case 'resume':{if(active.has(room.id)||!room.job||runnerAlive(room.job.runner)||!['failed','interrupted','cancelled'].includes(room.job.status))throw fail('当前任务不可恢复',409);if(room.job.participants.some(id=>!room.members.includes(id)))throw fail('房间成员已改变，请发送新消息');room.job.status='queued';room.job.error=null;save(room);pump();return publicRoom(room);}
   case 'read':room.unread=false;break;
   case 'tool_add':{const tool=addTool(room,b.schema,'template');save(room);return clone(tool);}
   case 'tool_row':{const tool=room.tools.find(t=>t.id===b.toolId);if(!tool)throw fail('工具不存在',404);if(tool.rows.length>=1000)throw fail('每工具最多 1000 条记录');const row={id:randomUUID(),values:rowValues(tool.schema,b.values),created:now()};tool.rows.push(row);save(room);return clone(row);}
   case 'tool_delete_row':{const tool=room.tools.find(t=>t.id===b.toolId);if(!tool)throw fail('工具不存在',404);const i=tool.rows.findIndex(r=>r.id===b.rowId);if(i<0)throw fail('记录不存在',404);tool.rows.splice(i,1);break;}
   case 'export':return {filename:'power-room-'+room.id+'.json',room:publicRoom(room,ctx)};
   default:throw fail('未知群聊操作');
  }
  save(room);return publicRoom(room);
 }
 if(bridgeFactory)bridges=bridgeFactory({home,roomExists:id=>rooms.has(id),onMessage:async event=>{if(closing)throw fail('群聊关闭中',503);const config=bridges.list().find(b=>b.id===event.bridgeId);if(!config)throw fail('桥配置不存在');const result=await action({action:'send',roomId:config.roomId,text:`${event.senderName||event.senderId}: ${event.text}`,requestId:'bridge:'+event.bridgeId+':'+event.externalId},{scope:'chat',roomIds:[config.roomId],[bridgeSource]:{bridgeId:event.bridgeId,externalId:event.externalId,chatId:event.chatId}});return {accepted:true,duplicate:!!result.duplicate};}});
 async function handle(req,res,ctx={local:true}){const pathname=new URL(req.url,'http://localhost').pathname;const files={'/group':'group.html','/group.js':'group.js','/group.css':'group.css','/group.webmanifest':'group.webmanifest','/group-icon.svg':'group-icon.svg'};if(!Object.hasOwn(files,pathname)&&!['/api/group/state','/api/group/action'].includes(pathname))return false;const json=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};try{auth(ctx);if(Object.hasOwn(files,pathname)){if(req.method!=='GET')throw fail('Method not allowed',405);const file=files[pathname],type=file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':file.endsWith('.svg')?'image/svg+xml':'application/manifest+json';const content=readFileSync(join(root,file));res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'"});res.end(content);}else if(pathname==='/api/group/state'&&req.method==='GET')json(200,state(ctx));else if(pathname==='/api/group/action'&&req.method==='POST'){let input='';for await(const chunk of req){input+=chunk;if(Buffer.byteLength(input)>100000)throw fail('请求过大',413);}let parsed;try{parsed=JSON.parse(input);}catch{throw fail('无效 JSON');}json(200,await action(parsed,ctx));}else throw fail('Method not allowed',405);}catch(e){if(!res.headersSent)json(e.status||400,{error:e.message});else res.end();}return true;}
 return {state,action,handle,busy:runningCount,notifyTelegram:args=>{if(!bridges||closing)throw fail('Telegram 桥不可用',503);return bridges.notifyTelegram(args);},async close(){closing=true;clearInterval(timer);const waits=[];for(const room of rooms.values()){room.deliveries??=[];if(!Array.isArray(room.deliveries))throw fail('群聊回执数据损坏；原文件已保留');for(const delivery of room.deliveries)if(delivery.status==='pending'){delivery.status='uncertain';delivery.error='主机重启前未确认外部平台送达，不会自动重发';delivery.updated=now();}if(pending.has(room.job?.status)){room.job.status='interrupted';room.job.error='服务已关闭，可继续未完成角色';save(room);}const entry=active.get(room.id);if(entry){entry.cancelled=true;entry.stop();waits.push(entry.finished);}}await Promise.all([bridges?.close(),...waits]);await Promise.all([...replies]);}};
}
