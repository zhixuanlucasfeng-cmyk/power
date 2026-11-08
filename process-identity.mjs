import { execFileSync } from 'node:child_process';
// Store OS process birth time, not merely PID: PIDs can be reused after a restart.
export function processIdentity(pid){
  if(!Number.isInteger(pid)||pid<=0)return null;
  try{return (process.platform==='win32'
    ?execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore']})
    :execFileSync('ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:3000,stdio:['ignore','pipe','ignore'],env:{...process.env,LC_ALL:'C'}})).trim()||null;
  }catch{return null;}
}
export function runnerAlive(runner){
  if(!runner?.pid)return false;
  try{process.kill(runner.pid,0);}catch(e){return e.code!=='ESRCH';}
  const identity=processIdentity(runner.pid);
  // If process inspection fails, conservatively block duplicate execution without killing anything.
  return !identity||!runner.identity||identity===runner.identity;
}
