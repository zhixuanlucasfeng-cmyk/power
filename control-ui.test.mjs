import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,access} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {fileURLToPath} from 'node:url';

const browserPath=process.env.POWER_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const available=await access(browserPath).then(()=>true,()=>false);

test('control dashboard preserves drafts, displays real role work, escapes logs, requires Git confirmation, and fits mobile', {skip:!available}, async () => {
  const calls=[], streams=new Set();
  const state={local:true,characters:[{id:'himeno',zh:'姬野',glyph:'姬',engine:'claude'},{id:'aki',zh:'早川秋',glyph:'秋',engine:'codex'}],projects:[{id:'project',dir:'/example/power'}],sessions:[{id:'s1',char:'himeno',title:'检查实际修改',dir:'/example/worktree',status:'completed',events:[{seq:1,type:'text',text:'<img src=x onerror="window.injected=true">'}]},{id:'s2',char:'aki',title:'待审批任务',dir:'/example/other',status:'waiting_approval',events:[]}],approvals:[{id:'approval',sessionId:'s2',title:'修改文件',details:{path:'README.md',operation:'write'}}],team:{id:'team1',name:'全员实战',status:'active',members:[{id:'himeno',activity:'queued',state:'running',progress:'等待执行槽位'},{id:'aki',activity:'running',state:'running'}],tasks:[{assignee:'himeno',title:'检查浏览器',status:'pending'},{assignee:'aki',title:'修复任务恢复',status:'completed',result:'修正重启状态',checks:[{name:'recovery',status:'passed'}]}]},remote:{enabled:false,devices:[]}};
  const server=createServer(async(req,res)=>{
    if(req.url==='/api/control/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': connected\n\n');streams.add(res);req.on('close',()=>streams.delete(res));return;}
    if(req.url==='/api/control/state'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(state));return;}
    if(req.url==='/api/control/action'){
      let body='';for await(const c of req)body+=c;const input=JSON.parse(body);calls.push(input);
      if(input.action==='approve')state.approvals=[];
      if(input.action==='git' && input.confirm!==true){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'请确认本次 Git 操作'}));return;}
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify(input.action==='diff'?{diff:'diff --git a/file b/file\n+fixed',version:'version-123',branch:'codex/control-s1'}:{ok:true}));return;
    }
    const filename={'/control':'control.html','/control.js':'control.js','/control.css':'control.css'}[req.url];
    if(!filename){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',filename.endsWith('.html')?'text/html':filename.endsWith('.js')?'text/javascript':'text/css');res.end(await readFile(fileURLToPath(new URL(filename,import.meta.url))));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--no-first-run']});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}}), errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/control`);
    await page.waitForFunction(()=>document.querySelector('#roles').children.length===2);
    assert.match(await page.locator('#roles').innerText(),/排队中/);
    assert.match(await page.locator('#roles').textContent(),/修正重启状态/);
    assert.equal(await page.locator('#logs img').count(),0);
    assert.equal(await page.evaluate(()=>window.injected),undefined);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.locator('.role').first().locator('summary').click();
    await page.locator('#prompt').fill('草稿不得被实时刷新清空');
    await page.locator('#resume-prompt').fill('继续草稿');
    await page.locator('#prompt').focus();
    state.team.members[0].progress='最新排队记录';for(const r of streams)r.write('event: state\ndata: {}\n\n');
    await page.waitForFunction(()=>document.querySelector('#roles').textContent.includes('最新排队记录'));
    assert.equal(await page.locator('.role').first().locator('details').evaluate(e=>e.open),true);
    assert.equal(await page.locator('#prompt').inputValue(),'草稿不得被实时刷新清空');
    assert.equal(await page.locator('#resume-prompt').inputValue(),'继续草稿');
    assert.equal(await page.locator('#prompt').evaluate(e=>e===document.activeElement),true);
    await page.locator('#loop-enabled').check();
    await page.locator('#loop-iterations').fill('4');
    await page.locator('#loop-minutes').fill('30');
    await page.locator('#loop-check').fill('npm test');
    await page.locator('#start-form button[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('主机队列'));
    assert.deepEqual(calls.find(c=>c.action==='start')?.loop,{maxIterations:4,maxMinutes:30,checkCommand:'npm test'});
    state.sessions[0].loop={iteration:2,maxIterations:4,maxMinutes:30,checks:[{iteration:1,status:'failed',exitCode:1,output:'one test failed'}],reason:'验收未通过'};
    for(const r of streams)r.write('event: state\ndata: {}\n\n');
    await page.waitForFunction(()=>document.querySelector('#loop-progress').textContent.includes('第 2/4 轮'));
    assert.match(await page.locator('#loop-checks').innerText(),/第 1 轮验收：未通过/);
    await page.locator('.session-choice').first().focus();
    state.sessions[0].title='已验证的修改';for(const r of streams)r.write('event: state\ndata: {}\n\n');
    await page.waitForFunction(()=>document.querySelector('.session-choice').textContent.includes('已验证的修改'));
    assert.equal(await page.locator('.session-choice').first().evaluate(e=>e===document.activeElement),true);
    await page.locator('#commit-message').fill('修复任务状态');
    await page.locator('[data-git=commit]').click();
    await page.waitForFunction(()=>document.querySelector('#git-confirm').open);
    assert.equal(calls.filter(c=>c.action==='git').length,0);
    await page.locator('#git-confirm button[value=cancel]').click();
    assert.equal(calls.filter(c=>c.action==='git').length,0);
    await page.locator('[data-git=commit]').click();
    await page.locator('#git-confirm-yes').click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('COMMIT 已执行'));
    assert.deepEqual(calls.find(c=>c.action==='git'),{action:'git',id:'s1',operation:'commit',message:'修复任务状态',version:'version-123',confirm:true});
    await page.locator('[data-git=commit]').click();
    await page.waitForFunction(()=>document.querySelector('#git-confirm').open);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    assert.equal(calls.filter(c=>c.action==='git').length,1,'Escape must never reuse a previous confirmation');
    await page.locator('.session-choice').nth(1).click();
    await page.getByRole('button',{name:'允许这一次',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('#approvals').children.length);
    assert.deepEqual(calls.find(c=>c.action==='approve'),{action:'approve',id:'approval',allow:true});
    state.local=false;for(const r of streams)r.write('event: state\ndata: {}\n\n');
    await page.waitForFunction(()=>document.querySelector('#remote-local').hidden);
    assert.equal(await page.locator('#back').isVisible(),false);
    assert.equal(await page.locator('#project-local').isVisible(),false);
    assert.deepEqual(errors,[]);
  }finally{await browser.close();for(const r of streams)r.end();await new Promise(resolve=>server.close(resolve));}
});

test('connection recovery clears only connection errors and preserves failed user actions', {skip:!available}, async () => {
  const streams=new Set();let failState=false;
  const state={local:true,characters:[],projects:[],sessions:[{id:'s',char:'himeno',title:'重连测试',status:'completed',events:[]}],approvals:[],remote:{enabled:false,devices:[]}};
  const server=createServer(async(req,res)=>{
    if(req.url==='/api/control/events'){res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('retry: 50\n: connected\n\n');streams.add(res);req.on('close',()=>streams.delete(res));return;}
    if(req.url==='/api/control/state'){if(failState){res.destroy();return;}res.setHeader('Content-Type','application/json');res.end(JSON.stringify(state));return;}
    if(req.url==='/api/control/action'){for await(const _ of req){}res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'操作失败：差异读取被拒绝'}));return;}
    const filename={'/control':'control.html','/control.js':'control.js','/control.css':'control.css'}[req.url];
    if(!filename){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',filename.endsWith('.html')?'text/html':filename.endsWith('.js')?'text/javascript':'text/css');res.end(await readFile(fileURLToPath(new URL(filename,import.meta.url))));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--no-first-run']});
  try{
    const page=await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/control`);
    await page.waitForFunction(()=>document.querySelector('#session-title').textContent.includes('重连测试'));
    const refresh=()=>page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    failState=true;await refresh();
    await page.waitForFunction(()=>!document.querySelector('#notice').hidden && document.querySelector('#notice').textContent.includes('fetch'));
    failState=false;await refresh();
    await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('已连接主机'));
    assert.equal(await page.locator('#notice').isVisible(),false,'a successful state request clears the stale network error');
    failState=true;await refresh();
    await page.waitForFunction(()=>!document.querySelector('#notice').hidden);
    for(const r of streams)r.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
    await page.waitForFunction(()=>document.querySelector('#notice').hidden);
    failState=false;await page.locator('#diff-refresh').click();
    await page.waitForFunction(()=>document.querySelector('#notice').textContent.includes('操作失败'));
    failState=true;await refresh();
    await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('连接中断'));
    assert.match(await page.locator('#notice').textContent(),/操作失败/,'polling failure must not overwrite the action error');
    failState=false;await refresh();
    await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('已连接主机'));
    assert.match(await page.locator('#notice').textContent(),/操作失败/,'state recovery must not dismiss the action error');
    const reconnected=page.waitForResponse(response=>response.url().endsWith('/api/control/events'));
    for(const r of streams)r.end();
    await reconnected;
    await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('主机'));
    assert.match(await page.locator('#notice').textContent(),/操作失败/,'SSE reconnect must not dismiss the action error');
  }finally{await browser.close();for(const r of streams)r.end();await new Promise(resolve=>server.close(resolve));}
});
