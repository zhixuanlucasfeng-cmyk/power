#!/usr/bin/env node
// One command starts the existing Power host and opens its native control page.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';
const root=dirname(fileURLToPath(import.meta.url)),args=process.argv.slice(2);
if(args.includes('--help')){console.log('Power 编码控制台\n  node control-cli.mjs [--port 4545] [--no-open] [--group]\n使用主机原有角色与 CLI 登录；公网入口默认关闭。');process.exit(0);}
const at=args.indexOf('--port'),port=Number(at>=0?args[at+1]:process.env.POWER_PORT||4545);
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('端口须为 1024–65535');
if(port!==4545&&!process.env.POWER_HOME)throw Error('其他端口须设置独立 POWER_HOME，避免两个服务同时写入正式数据。');
const page=args.includes('--group')?'/group':'/control';
const base=`http://127.0.0.1:${port}`,ready=()=>fetch(base+(page==='/group'?'/api/group/state':'/api/control/state'),{signal:AbortSignal.timeout(1000)}).then(async r=>{if(!r.ok)return false;try{const s=await r.json();return s.local===true&&Array.isArray(s.characters)&&(page==='/group'?Array.isArray(s.rooms):Array.isArray(s.sessions)&&Array.isArray(s.approvals)&&Array.isArray(s.projects));}catch{return false;}},()=>false);
let child;
if(!await ready()){
 const occupied=await fetch(base+'/api/meta',{signal:AbortSignal.timeout(1000)}).then(r=>r.ok,()=>false);
 if(occupied)throw Error('此端口是旧版 Power，不能中断运行任务。请等待空闲后升级，或用 --port 指定其他端口并设置独立 POWER_HOME。');
 child=spawn(process.execPath,[join(root,'app.mjs')],{cwd:root,env:{...process.env,POWER_PORT:String(port)},stdio:'inherit'});
 child.on('error',e=>console.error(e.message));
 for(let i=0;i<100&&!await ready();i++){if(child.exitCode!==null)throw Error('Power 服务未能启动');await new Promise(r=>setTimeout(r,200));}
 if(!await ready()){child.kill();throw Error('Power 服务启动超时');}
}
console.log(`Power → ${base}${page}`);
if(!args.includes('--no-open')){const cmd=process.platform==='darwin'?'open':process.platform==='win32'?'cmd':'xdg-open';const openArgs=process.platform==='win32'?['/c','start','',base+page]:[base+page];spawn(cmd,openArgs,{stdio:'ignore',windowsHide:true}).on('error',()=>{});}
if(child){const stop=()=>child.kill('SIGTERM');process.on('SIGTERM',stop);process.on('SIGINT',stop);await new Promise(resolve=>child.once('close',resolve));}
