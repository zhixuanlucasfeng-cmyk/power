import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const home=mkdtempSync(join(tmpdir(),'power-byok-http-'));
const binDir=join(home,'bin');mkdirSync(binDir);
writeFileSync(join(binDir,'claude'),`#!${process.execPath}\nconst fs=require('fs');fs.writeFileSync(process.env.POWER_HOME+'/seen-auth.json',JSON.stringify({key:process.env.ANTHROPIC_API_KEY||null}));console.log(JSON.stringify({type:'result',session_id:'fake',is_error:false,duration_ms:1}));`,{mode:0o755});
const port=51000+Math.floor(Math.random()*1000),base=`http://127.0.0.1:${port}`;
let server;async function api(path,data){const r=await fetch(base+path,data?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)}:{});return {status:r.status,body:await r.json()};}
async function chat(char){const r=await fetch(base+'/api/send',{method:'POST',body:JSON.stringify({char,text:'hello'})});return (await r.text()).trim().split('\n').map(JSON.parse);}
test('local model key routes return status only and mode gates child credentials',async t=>{
  server=spawn(process.execPath,['app.mjs'],{cwd:new URL('.',import.meta.url).pathname,env:{...process.env,POWER_HOME:home,POWER_PORT:String(port),PATH:binDir+':'+process.env.PATH,ANTHROPIC_API_KEY:'ambient-should-not-pass'},stdio:['ignore','ignore','pipe']});
  let error='';server.stderr.on('data',d=>error+=d);
  t.after(()=>{server?.kill();rmSync(home,{recursive:true,force:true});});
  let ready=false;for(let i=0;i<150;i++){if(server.exitCode!==null)throw Error(error);try{if((await fetch(base+'/api/meta')).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}assert.ok(ready,error);
  const meta=(await api('/api/meta')).body,char=Object.keys(meta.chars).find(k=>meta.chars[k].engine==='claude');assert.ok(char);
  assert.deepEqual((await api('/api/model-keys')).body.configured,{openai:false,anthropic:false});
  await chat(char);assert.equal(JSON.parse(readFileSync(join(home,'seen-auth.json'),'utf8')).key,null);
  const secret='sk-ant-fixture-secret';const saved=await api('/api/model-keys',{action:'save',provider:'anthropic',key:secret});assert.equal(saved.status,200);assert.equal(JSON.stringify(saved.body).includes(secret),false);
  const settings=await api('/api/settings',{modelAuth:{[char]:'api'}});assert.equal(settings.status,200);assert.equal(settings.body.modelAuth[char],'api');assert.equal(JSON.stringify(settings.body).includes(secret),false);
  await chat(char);assert.equal(JSON.parse(readFileSync(join(home,'seen-auth.json'),'utf8')).key,secret);
  const removed=await api('/api/model-keys',{action:'remove',provider:'anthropic'});assert.equal(removed.status,200);assert.equal(removed.body.configured.anthropic,false);
  rmSync(join(home,'seen-auth.json'));
  const events=await chat(char);assert.match(JSON.stringify(events),/未配置 Anthropic API Key/);
  assert.throws(()=>readFileSync(join(home,'seen-auth.json'),'utf8'));
  const invalid=await api('/api/settings',{modelAuth:{[char]:'wrong'}});assert.equal(invalid.status,400);
});
