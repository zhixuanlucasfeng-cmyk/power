import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync,writeFileSync,mkdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {_electron} from 'playwright-core';

test('avatars survive reload and Electron restart', {skip:!process.env.POWER_TEST_DESKTOP,timeout:90000}, async t=>{
 const home=mkdtempSync(join(tmpdir(),'power-layout-'));
 mkdirSync(join(home,'avatars'));const pack=JSON.parse(readFileSync('personas/chainsaw-man.json'));for(const [id,c] of Object.entries(pack.characters))writeFileSync(join(home,'avatars',(c.avatar||id)+'.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'));writeFileSync(join(home,'settings.json'),JSON.stringify({personaPack:'chainsaw-man',onboardingComplete:true}));
 const portProbe=createServer().listen(0,'127.0.0.1');await new Promise(r=>portProbe.once('listening',r));const port=portProbe.address().port;await new Promise(r=>portProbe.close(r));
 const base=`http://127.0.0.1:${port}`;const env={...process.env,POWER_HOME:home,POWER_PORT:String(port)};
 const server=spawn(process.execPath,['app.mjs'],{env,stdio:'ignore'});
 let electron;
 t.after(async()=>{await electron?.close();server.kill();await new Promise(r=>server.exitCode!==null?r():server.once('exit',r));rmSync(home,{recursive:true,force:true});});
 for(let i=0;i<100;i++){try{if((await fetch(base+'/')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 electron=await _electron.launch({args:['desktop/main.cjs'],env});
 for(let n=0;n<100&&!existsSync(join(home,'desktop-connection.json'));n++)await new Promise(r=>setTimeout(r,100));
 await fetch(base+'/api/browser/panel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'configure',args:{mode:'embedded'}})});
 let page=await electron.firstWindow();
 await page.route('**/avatar/kobeni?*',r=>r.request().url().includes('retry=')?r.continue():r.abort('failed'));
 for(let n=0;n<3;n++){
  await page.reload();await page.waitForSelector('.dispatch .card');await page.waitForTimeout(3500);
  const cards=await page.locator('.dispatch .card').evaluateAll(cards=>cards.map(c=>({id:c.dataset.c,loaded:!!c.querySelector('img')?.naturalWidth})));

  assert.ok(cards.filter(c=>!c.id.startsWith('x-')).every(c=>c.loaded),'all character portraits must load');
 }
 await electron.close();electron=await _electron.launch({args:['desktop/main.cjs'],env});page=await electron.firstWindow();
 await page.waitForSelector('.dispatch .card');await page.waitForTimeout(2000);
 assert.ok(await page.locator('.dispatch .card[data-c="kobeni"] img').evaluate(i=>i.complete&&i.naturalWidth>0),'portrait persists after relaunch');
 const missing=page.locator('.dispatch .card[data-c^="x-"] .badge').first();
 if(await missing.count())assert.ok(await missing.textContent(),'missing avatars retain readable initials');
});
