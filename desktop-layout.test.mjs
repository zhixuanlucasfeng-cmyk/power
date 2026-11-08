import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {_electron} from 'playwright-core';

test('native browser follows workspace layout and hides behind chat', {skip:!process.env.POWER_TEST_DESKTOP,timeout:90000}, async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-layout-'));
 const portProbe=createServer().listen(0,'127.0.0.1');await new Promise(r=>portProbe.once('listening',r));const port=portProbe.address().port;await new Promise(r=>portProbe.close(r));
 const base=`http://127.0.0.1:${port}`;const env={...process.env,POWER_HOME:home,POWER_PORT:String(port)};
 const server=spawn(process.execPath,['app.mjs'],{env,stdio:'ignore'});
 let electron;
 t.after(async()=>{await electron?.close();server.kill();await new Promise(r=>server.exitCode!==null?r():server.once('exit',r));rmSync(home,{recursive:true,force:true});});
 for(let i=0;i<100;i++){try{if((await fetch(base+'/')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 electron=await _electron.launch({args:['desktop/main.cjs'],env});
 for(let n=0;n<100&&!existsSync(join(home,'desktop-connection.json'));n++)await new Promise(r=>setTimeout(r,100));
 await fetch(base+'/api/browser/panel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'configure',args:{mode:'embedded'}})});
 const page=await electron.firstWindow();await page.waitForSelector('#wsside');await page.locator('#setup').waitFor({state:'visible'});await page.evaluate(()=>document.querySelector('#setup').close());
 await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1440,900));
 await page.evaluate(()=>{window.changes=[];new MutationObserver(()=>window.changes.push(document.body.className)).observe(document.body,{attributes:true,attributeFilter:['class']});});await page.locator('#browsert').click();await page.waitForTimeout(500);
 async function nativeRect(){return electron.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows()[0];return w.contentView.children.map(v=>({bounds:v.getBounds(),visible:v.getVisible()}));});}
 async function check(label){for(let n=0;n<30;n++){const b=await page.locator('#bviewport').boundingBox();if(b)b.height-=await page.locator('#bviewport').evaluate(el=>parseFloat(getComputedStyle(el).paddingBottom)||0);const views=await nativeRect();if(b&&views.some(v=>v.visible&&['x','y','width','height'].every(k=>Math.abs(v.bounds[k]-b[k])<=2)))return;await page.waitForTimeout(100);}assert.fail(label+': native bounds differ from viewport '+JSON.stringify({changes:await page.evaluate(()=>window.changes),views:await nativeRect(),viewport:await page.locator('#bviewport').boundingBox()}));}
 await check('initial');
 await page.locator('#wsside').click();await check('sidebar closed');
 await page.locator('#wsresize').focus();await page.keyboard.press('ArrowLeft');await check('resize');
 const handle=await page.locator('#wsresize').boundingBox();await page.mouse.move(handle.x+2,handle.y+80);await page.mouse.down();await page.mouse.move(handle.x-80,handle.y+80,{steps:8});await page.mouse.up();await check('mouse drag');
 assert.ok(await page.evaluate(()=>Number(localStorage.powerRightW)>0));
 await page.locator('#wsside').click();const sh=await page.locator('#wssideresize').boundingBox();await page.mouse.move(sh.x+4,sh.y+200);await page.mouse.down();await page.mouse.move(sh.x+64,sh.y+200,{steps:6});await page.mouse.up();await check('sidebar drag');
 assert.ok(await page.evaluate(()=>Number(localStorage.powerSideW)>0));
 writeFileSync('/tmp/power-electron-desktop.png',Buffer.from(await electron.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64')),'base64'));

 await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1000,800));
 await page.locator('[data-p="preview"]').click();await check('narrow preview');
 await page.locator('[data-p="chat"]').click();await page.waitForTimeout(400);
 assert.ok((await nativeRect()).every(v=>!v.visible),'native content must not cover chat');
 await page.locator('[data-p="preview"]').click();await check('preview restored');
 writeFileSync('/tmp/power-electron-narrow.png',Buffer.from(await electron.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64')),'base64'));

 await page.locator('#bclose').click();await page.waitForTimeout(300);assert.ok((await nativeRect()).every(v=>!v.visible));
});
