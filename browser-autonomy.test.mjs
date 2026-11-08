import {createServer} from 'node:http';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBrowser} from './browser.mjs';
import {createBrowserPreviews} from './browser-previews.mjs';
import {createAgentTools} from './agent-tools.mjs';
import {createArtifacts} from './artifacts.mjs';
import {beginTask,taskAction,settleTask} from './task-flow.mjs';

test('agent tests local HTML in its visible browser, records real assertions, and resumes only after login handoff',{skip:!process.env.POWER_TEST_BROWSER,timeout:90000},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-browser-flow-')),uploads=join(home,'uploads');mkdirSync(uploads);
 const path=join(home,'counter.html');writeFileSync(path,'<h1>Counter</h1><output id="count">0</output><button id="add">Add</button><form onsubmit="event.preventDefault();document.querySelector(&quot;p&quot;).textContent=document.querySelector(&quot;input&quot;).value"><input aria-label="Name"><button type="submit">Submit</button></form><p>Empty</p><script>let n=0;document.querySelector("button").onclick=()=>{document.querySelector("output").textContent=++n;history.replaceState(null,"","?tab=report#result")}</script>');
 const browser=createBrowser({home,headless:true}),previews=createBrowserPreviews(),thread={dir:home},events=[],controller=new AbortController();beginTask(thread,'test counter');
 const runtime=createAgentTools({browser,browserPreviews:previews,home,uploads,notify(){},emit:(_,e)=>events.push(e),task:(_,args)=>taskAction({thread,roots:[home],artifacts:createArtifacts(uploads),emit:e=>events.push(e),signal:controller.signal},args)});
 const session=runtime.start({thread:'one',dir:home});
 t.after(async()=>{session.close();await browser.close();await previews.close();rmSync(home,{recursive:true,force:true});});
 const call=(action,args)=>runtime.call(session.token,'browser',{action,args});
 const opened=await call('open_local',{path});assert.ok(!opened.isError,JSON.stringify(opened));assert.equal(runtime.listQuestions().length,0);
 const preview=JSON.parse(opened.content[0].text);assert.match(preview.url,/^http:\/\/127.0.0.1:/);
 assert.ok(!(await call('assert',{selector:'#count',text:'0',name:'initial'})).isError);
 await call('browser_click',{target:'#add'});assert.ok(!(await call('assert',{selector:'#count',text:'1',name:'increment'})).isError);
 assert.equal((await call('assert',{selector:'#count',text:'99',name:'retry'})).isError,true);
 await assert.rejects(runtime.call(session.token,'task_result',{action:'finish',summary:'wrong'}),/检查/);
 assert.ok(!(await call('assert',{selector:'#count',text:'1',name:'retry'})).isError);
 const frame=await browser.panel('frame');assert.equal(frame.url,preview.url+'?tab=report#result');assert.equal(frame.manual,false);assert.ok(frame.jpeg.length>100);
 const login=runtime.call(session.token,'request_user_input',{kind:'login',question:'Fixture login'});
 for(let i=0;i<100&&!runtime.listQuestions().length;i++)await new Promise(r=>setTimeout(r,100));
 assert.equal(browser.status().manual,true);await assert.rejects(call('browser_snapshot'),/等待用户/);
 runtime.answer(runtime.listQuestions()[0].id,{answer:'Signed in'});await login;assert.equal(browser.status().manual,false);
 await call('browser_fill_form',{fields:[{target:'input',name:'Name',type:'textbox',value:'Power'}]});
 assert.ok(!(await call('assert',{selector:'input',value:'Power',name:'input'})).isError);
 await call('browser_click',{target:'button[type=submit]'});
 assert.ok(!(await call('assert',{selector:'p',text:'Power',name:'form'})).isError);
 assert.equal(thread.task.checks.filter(c=>c.status==='passed').length,5);
 await runtime.call(session.token,'task_result',{action:'check',path,name:'file'});
 await runtime.call(session.token,'task_result',{action:'finish',path,summary:'Browser checks passed'});settleTask(thread);assert.equal(thread.task.status,'completed');
 // Multiple previews retain their own identity, including when returning to a prior tab.
 const other=join(home,'other.html');writeFileSync(other,'<h1>Other</h1>');
 await Promise.all([call('open_local',{path:other}),call('open_local',{path:other})]);
 const tabs=await browser.panel('frame');assert.equal(tabs.tabs.length,4);
 await call('browser_tabs',{action:'select',index:1});
 thread.task.status='running';
 await call('assert',{selector:'#count',text:'1',name:'increment'});
 assert.equal(thread.task.checks.find(c=>c.name==='浏览器：increment').browserPreviewPath,preview.path);
 // A changed file cannot inherit the old browser result, even after a fresh readability check.
 thread.task.status='running';writeFileSync(path,'changed');await runtime.call(session.token,'task_result',{action:'check',path,name:'file'});
 await assert.rejects(runtime.call(session.token,'task_result',{action:'finish',path,summary:'stale'}),/旧版文件/);
});

test('snapshot preview blocks top-level navigation and popup network requests',{skip:!process.env.POWER_TEST_BROWSER,timeout:45000},async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-preview-network-'));let hits=0;
 const sink=createServer((req,res)=>{hits++;res.end('leaked');});await new Promise(r=>sink.listen(0,'127.0.0.1',r));
 const browser=createBrowser({home,headless:true}),previews=createBrowserPreviews();
 t.after(async()=>{await browser.close();await previews.close();await new Promise(r=>sink.close(r));rmSync(home,{recursive:true,force:true});});
 const path=join(home,'escape.html'),url=`http://127.0.0.1:${sink.address().port}/leaked?data=sample`;
 writeFileSync(path,`<button onclick="window.open('${url}');location.href='${url}'">Escape</button>`);
 const preview=await previews.open(path,[home]);await browser.openLocal('test',preview);
 await browser.call('test','browser_click',{target:'button'});
 await new Promise(r=>setTimeout(r,800));assert.equal(hits,0);
});
