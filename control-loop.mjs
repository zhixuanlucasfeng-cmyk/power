import {spawn} from 'node:child_process';

// An approved user command runs only in the session worktree. Keep the process
// group so Stop/shutdown also terminates commands launched by a test runner.
export function runApprovedCheck({dir,command,timeoutMs,onRunner}){
 const windows=process.platform==='win32';
 const child=spawn(windows?'cmd.exe':'/bin/sh',windows?['/d','/s','/c',command]:['-c',command],{
  cwd:dir,detached:!windows,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
 });
 onRunner?.(child.pid);
 let output='',timedOut=false,stopped=false;
 const collect=chunk=>{if(output.length<16000)output+=String(chunk).slice(0,16000-output.length);};
 child.stdout.on('data',collect);child.stderr.on('data',collect);
 function stop(){if(stopped)return;stopped=true;if(!child.pid)return;
  if(windows){const killer=spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});killer.on('error',()=>{try{child.kill();}catch{}});}
  else try{process.kill(-child.pid,'SIGTERM');}catch{try{child.kill();}catch{}}
 }
 const timer=setTimeout(()=>{timedOut=true;stop();},Math.max(1,timeoutMs));timer.unref();
 const done=new Promise(resolve=>{
  let settled=false;const finish=(value)=>{if(settled)return;settled=true;clearTimeout(timer);resolve(value);};
  child.on('error',error=>finish({exitCode:null,output:output.slice(0,16000),error:error.message}));
  child.on('close',(code,signal)=>finish({exitCode:code,output:output.slice(0,16000),error:timedOut?'验收命令超时':stopped?'验收命令已停止':signal?`验收命令被信号 ${signal} 结束`:null}));
 });
 return {done,stop};
}
