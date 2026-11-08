import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const enabled=process.env.POWER_TEST_GROUP_UI==='1';
let browser;
before(async()=>{if(!enabled)return;const executablePath=process.env.POWER_TEST_CHROME||['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/chromium','/usr/bin/google-chrome'].find(existsSync);browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});});
after(async()=>{await browser?.close();});
const chars=[{id:'alice',name:'Alice',zh:'爱丽丝',engine:'claude',supported:true},{id:'bob',name:'Bob',zh:'鲍勃',engine:'claude',supported:true},{id:'codex',name:'Codex',engine:'codex',supported:false,reason:'无法验证完全禁工具'}];
const makeRoom=(id='room-1')=>({id,title:'家庭群',members:['alice'],mode:'auto',messages:[],tools:[],job:null,unread:false});
async function fixture(t,{local=true,rooms=[makeRoom()],width=1024}={}){
 const state={local,characters:chars,rooms,bridges:[],capabilities:{maxParticipants:3}},requests=[],actions=[];let failSend=false,failState=false,feishuPair={active:false};
 const server=createServer(async(req,res)=>{requests.push(req.url);const json=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  if(req.url==='/api/group/state')return failState?json(503,{error:'模拟主机断开'}):json(200,state);
  if(req.url==='/api/control/state')return json(200,{characters:chars,projects:[{id:'p1',dir:'/mock/project'}]});
  if(req.url==='/api/group/action'){let raw='';for await(const chunk of req)raw+=chunk;const b=JSON.parse(raw);actions.push(b);const r=state.rooms.find(r=>r.id===b.roomId);
   if(b.action==='feishu_pair_begin')return json(200,feishuPair={active:true,roomId:b.roomId,code:'PAIR-CODE',groups:[{chatId:'oc_test',name:'测试飞书群'}],chatId:null,candidate:null});
   if(b.action==='feishu_pair_status'){if(feishuPair.active&&b.chatId)feishuPair={...feishuPair,chatId:b.chatId,candidate:{id:'om_test',chatId:b.chatId,chatTitle:'测试飞书群',senderId:'ou_owner'}};return json(200,feishuPair);}
   if(b.action==='feishu_pair_confirm'){feishuPair={active:false};return json(200,{id:'bridge',enabled:false});}
   if(b.action==='feishu_pair_cancel')return json(200,feishuPair={active:false});
   if(b.action==='room_create'){const created={...makeRoom('room-created'),title:b.title,members:b.members,mode:b.mode};state.rooms.push(created);return json(200,created);}
   if(b.action==='send'){if(failSend){failSend=false;return json(503,{error:'模拟网络失败，请重试'});}r.messages.push({id:'user1',kind:'user',text:b.text,created:'2026-10-18T12:00:00Z'});r.job={id:'job1',status:'queued',participants:['alice'],completed:[]};return json(200,{job:r.job,room:r});}
   if(b.action==='stop'){r.job.status='cancelled';return json(200,r);}
   if(b.action==='resume'){r.job.status='running';return json(200,r);}
   if(b.action==='tool_add'){const tool={id:'tool1',schema:b.schema,rows:[],source:'template',total:'0'};r.tools.push(tool);return json(200,tool);}
   if(b.action==='tool_row'){const tool=r.tools.find(tool=>tool.id===b.toolId);const row={id:'row'+tool.rows.length,values:b.values,created:'2026-10-18T12:00:00Z'};tool.rows.push(row);tool.total=tool.rows.length===2?'0.3':b.values.amount;return json(200,row);}
   if(b.action==='read')return json(200,r);
   return json(400,{error:'未模拟的操作 '+b.action});
  }
  const files={'/group':'group.html','/group.js':'group.js','/group.css':'group.css','/group.webmanifest':'group.webmanifest','/group-icon.svg':'group-icon.svg'};const pathname=new URL(req.url,'http://localhost').pathname;
  if(files[pathname]){res.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':pathname.endsWith('.svg')?'image/svg+xml':pathname.endsWith('.webmanifest')?'application/manifest+json':'text/html');return res.end(readFileSync(fileURLToPath(new URL(files[pathname],import.meta.url))));}res.writeHead(404);res.end();
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;const context=await browser.newContext({viewport:{width,height:844}});await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));t.after(async()=>{await context.close();await new Promise(resolve=>server.close(resolve));assert.deepEqual(errors,[],'页面不应出现未处理错误');});await page.goto(origin+'/group');await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('已连接'));return {page,state,requests,actions,failNextSend(){failSend=true;},setStateFailure(value){failState=value;}};
}
const options={skip:!enabled,timeout:30000};
async function refresh(page){const response=page.waitForResponse(r=>r.url().endsWith('/api/group/state'));await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await response;}

test('group UI: host creates a room using only supported roles',options,async t=>{
 const {page,actions}=await fixture(t,{rooms:[]});await page.locator('#create-local summary').click();assert.equal(await page.locator('#members input[value=codex]').isDisabled(),true);assert.equal(await page.locator('#members input[value=alice]').isEnabled(),true);await page.locator('#room-title').fill('周末创作');await page.locator('#members input[value=alice]').check();await page.locator('#members input[value=bob]').check();await page.locator('#mode').selectOption('all');await page.locator('#create-form button').click();await page.waitForFunction(()=>document.querySelector('#title').textContent==='周末创作');assert.deepEqual(actions.find(a=>a.action==='room_create').members,['alice','bob']);assert.match(await page.locator('#participants').innerText(),/爱丽丝、鲍勃/);assert.equal(await page.locator('#send').isEnabled(),true);
});

test('group UI: Feishu pairing discovers group and confirms a single sender locally',options,async t=>{
 const {page,actions}=await fixture(t);
 await page.locator('#settings-local > summary').click();
 await page.locator('#feishu-app-id').fill('cli_1234');
 await page.locator('#feishu-secret').fill('private-secret');
 await page.locator('#feishu-begin').click();
 await page.locator('#feishu-progress').waitFor({state:'visible'});
 assert.equal(await page.locator('#feishu-secret').inputValue(),'');
 assert.deepEqual(actions.find(a=>a.action==='feishu_pair_begin').roomId,'room-1');
 await page.locator('#feishu-group').selectOption('oc_test');
 await page.locator('#feishu-confirm').waitFor({state:'visible'});
 assert.match(await page.locator('#feishu-candidate').innerText(),/测试飞书群/);
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#feishu-confirm').click();
 await page.waitForFunction(()=>document.querySelector('#feishu-feedback').textContent.includes('绑定已保存'));
 assert.equal(actions.find(a=>a.action==='feishu_pair_confirm').candidateId,'om_test');
});

test('group UI: failed sends retain requestId and draft; queued and failed jobs show truthful controls',options,async t=>{
 const f=await fixture(t);const {page,actions,state}=f;f.failNextSend();await page.locator('#text').fill('请讨论今天的安排');await page.locator('#send').click();await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('模拟网络失败'));assert.equal(await page.locator('#text').inputValue(),'请讨论今天的安排');await page.locator('#send').click();await page.waitForFunction(()=>document.querySelector('#job').textContent.includes('排队中'));const sends=actions.filter(a=>a.action==='send');assert.equal(sends.length,2);assert.equal(sends[0].requestId,sends[1].requestId);assert.equal(await page.locator('#text').inputValue(),'');assert.equal(await page.locator('#send').isDisabled(),true);assert.equal(await page.locator('#stop').isEnabled(),true);
 state.rooms[0].job={...state.rooms[0].job,status:'failed',error:'Claude CLI 不可用'};await refresh(page);await page.waitForFunction(()=>document.querySelector('#job').textContent.includes('Claude CLI 不可用'));assert.equal(await page.locator('#resume').isEnabled(),true);assert.equal(await page.locator('#send').isEnabled(),true);assert.equal(await page.locator('#messages .assistant').count(),0);
 f.setStateFailure(true);await refresh(page);await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('连接中断'));assert.match(await page.locator('#notice').innerText(),/模拟主机断开/);
});

test('group UI: template uses decimal strings and polling preserves a tool draft and focus',options,async t=>{
 const {page,state,actions}=await fixture(t);await page.locator('#demo').click();await page.locator('#tools input[name=amount]').waitFor();assert.match(await page.locator('#tools').innerText(),/内置模板 · 未调用模型/);
 for(const [index,amount] of ['0.1','0.2'].entries()){await page.locator('#tools input[name=date]').fill('2026-10-18');await page.locator('#tools input[name=item]').fill('coffee');await page.locator('#tools input[name=amount]').fill(amount);await page.locator('#tools form button').click();await page.waitForFunction(expected=>document.querySelectorAll('#tools tr').length===expected,index+2);}
 await page.waitForFunction(()=>document.querySelector('#tools').textContent.includes('合计：0.3'));assert.deepEqual(actions.filter(a=>a.action==='tool_row').map(a=>a.values.amount),['0.1','0.2']);
 await page.locator('#tools input[name=item]').fill('尚未提交的项目');await page.locator('#tools input[name=amount]').fill('123456789012.123456');await page.locator('#tools input[name=amount]').focus();state.rooms[0].tools[0].rows.push({id:'remote',values:{date:'2026-10-18',item:'另一设备新增',amount:'1'},created:'2026-10-18T12:01:00Z'});state.rooms[0].tools[0].total='1.3';const polls=page.waitForResponse(r=>r.url().endsWith('/api/group/state'));await polls;await page.waitForFunction(()=>document.querySelector('#tools').textContent.includes('另一设备新增'));assert.equal(await page.locator('#tools input[name=item]').inputValue(),'尚未提交的项目');assert.equal(await page.locator('#tools input[name=amount]').inputValue(),'123456789012.123456');assert.equal(await page.locator('#tools input[name=amount]').evaluate(n=>n===document.activeElement),true);
});

test('group UI: phone chat scope hides management, never requests control, and long records do not overflow',options,async t=>{
 const r=makeRoom();r.messages=[{id:'m1',kind:'assistant',char:'alice',text:'长消息'.repeat(150),created:'2026-10-18T12:00:00Z'}];r.tools=[{id:'tool1',source:'template',schema:{title:'账本',fields:[{key:'date',label:'日期',type:'date'},{key:'item',label:'项目',type:'text'},{key:'amount',label:'金额',type:'number'}],sum:'amount'},total:'123456789012.123456',rows:[{id:'row1',values:{date:'2026-10-18',item:'extremelylongunbrokenprojectname'.repeat(8),amount:'123456789012.123456'},created:'2026-10-18'}]}];const {page,requests}=await fixture(t,{local:false,rooms:[r],width:390});for(const id of ['create-local','coding-local','settings-local'])assert.equal(await page.locator('#'+id).isVisible(),false);assert.equal(await page.locator('#home').getAttribute('href'),'/group');assert.equal(await page.locator('#text').isVisible(),true);await refresh(page);assert.equal(requests.some(path=>path.startsWith('/api/control')),false);const dimensions=await page.evaluate(()=>({body:document.body.scrollWidth,root:document.documentElement.scrollWidth,viewport:innerWidth}));assert.ok(dimensions.root<=dimensions.viewport&&dimensions.body<=dimensions.viewport,JSON.stringify(dimensions));assert.equal(await page.locator('#tools script').count(),0);
});
