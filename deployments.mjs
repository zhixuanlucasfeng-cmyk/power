import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, lstatSync, rmSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { git, repoRoot } from './review.mjs';
import { docker as runDocker } from './workspaces.mjs';
import { createDeploymentProxy } from './deployment-proxy.mjs';
const exec=promisify(execFile),inFlight=new Set(['queued','snapshotting','building','starting','checking']);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const now=()=>new Date().toISOString();
export function githubRepository(input){
  let value=String(input||'').trim();
  if(value.startsWith('https://')){const u=new URL(value);if(u.hostname!=='github.com'||u.port||u.username||u.password||u.search||u.hash)throw Error('请提供 GitHub 仓库地址，不含凭据或查询参数');value=u.pathname.replace(/^\//,'').replace(/\/$/,'');}
  value=value.replace(/\.git$/,'');
  if(!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(value)||value.split('/').some(s=>s==='.'||s==='..'))throw Error('GitHub 仓库格式应为 owner/repo 或 https://github.com/owner/repo');return value;
}
function safeRelative(value,label){if(typeof value!=='string'||!value||isAbsolute(value)||value.includes('\\')||value.split('/').includes('..')||/[\x00-\x1f]/.test(value)||value.startsWith('-'))throw Error(label+' 必须是项目内的相对路径');return value;}
export function validateDeploymentConfig(input={}){
  const c={mode:'dockerfile',context:'.',dockerfile:'Dockerfile',port:3000,healthPath:'/',healthTimeout:30,...input};
  if(!['dockerfile','node','static'].includes(c.mode))throw Error('无效构建方式');safeRelative(c.context,'构建目录');safeRelative(c.dockerfile,'Dockerfile');
  if(!Number.isInteger(c.port)||c.port<1||c.port>65535)throw Error('端口必须为 1–65535');
  if(typeof c.healthPath!=='string'||!c.healthPath.startsWith('/')||c.healthPath.startsWith('//')||/[\s\x00-\x1f\\#]/.test(c.healthPath)||c.healthPath.length>1000)throw Error('健康检查必须是本站路径，例如 /health');
  if(!Number.isInteger(c.healthTimeout)||c.healthTimeout<2||c.healthTimeout>120)throw Error('健康检查等待时间为 2–120 秒');
  if(c.env!==undefined){if(!c.env||typeof c.env!=='object'||Array.isArray(c.env)||Object.keys(c.env).length>100)throw Error('环境变量必须是对象，最多 100 项');for(const [k,v] of Object.entries(c.env))if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)||typeof v!=='string'||/[\r\n\0]/.test(v)||v.length>16000)throw Error('环境变量名称或值无效，不支持换行');}
  return {mode:c.mode,context:c.context,dockerfile:c.dockerfile,port:c.port,healthPath:c.healthPath,healthTimeout:c.healthTimeout,...(c.env!==undefined?{env:c.env}:{})};
}
function contained(root,path){const full=resolve(root,path),rel=relative(root,full);if(rel.startsWith('..')||isAbsolute(rel))throw Error('文件超出构建目录');let current=root;for(const part of rel.split('/').filter(Boolean)){current=join(current,part);if(lstatSync(current).isSymbolicLink())throw Error('构建配置路径不能经过符号链接');}return full;}
export function createDeployments({home,onUpdate=()=>{}}){
  const root=join(home,'deployments'),stateFile=join(root,'state.json'),owner=createHash('sha256').update(home).digest('hex').slice(0,16);
  mkdirSync(root,{recursive:true,mode:0o700});let projects=[];
  if(existsSync(stateFile))try{projects=JSON.parse(readFileSync(stateFile,'utf8'));if(!Array.isArray(projects)||projects.some(p=>!uuid.test(p.id)||!Array.isArray(p.releases)))throw Error();}catch{throw Error('部署记录损坏；原文件已保留：'+stateFile);}
  let dockerContext=projects.find(p=>p.dockerContext)?.dockerContext;
  const busy=new Map(),proxies=new Map(),routes=new Map();let closing=false,recovery=Promise.resolve();
  const save=()=>{writeFileSync(stateFile+'.tmp',JSON.stringify(projects),{mode:0o600});renameSync(stateFile+'.tmp',stateFile);};
  async function docker(args,options){
    const context=dockerContext||(await runDocker(['context','show'])).output.trim();
    const info=JSON.parse((await runDocker(['context','inspect',context])).output)[0];
    if(!/^(unix:\/\/|npipe:\/\/)/.test(info.Endpoints?.docker?.Host||''))throw Error('本阶段只允许本机 Docker socket；当前 context 是远程端点，请切换本机 Docker 后重试');
    if(!dockerContext){dockerContext=context;for(const p of projects)p.dockerContext=context;save();}
    return runDocker(['--context',context,...args],options);
  }
  const get=id=>{const p=projects.find(p=>p.id===id);if(!p)throw Error('找不到项目');return p;};
  const release=(p,id)=>{const r=p.releases.find(r=>r.id===id);if(!r)throw Error('找不到此项目的发布版本');return r;};
  const secretsFile=(id)=>{if(!uuid.test(id))throw Error('无效资源 ID');return join(root,id+'.env.json');};
  const secrets=id=>existsSync(secretsFile(id))?JSON.parse(readFileSync(secretsFile(id),'utf8')):{};
  const storeSecrets=(id,env)=>{const path=secretsFile(id);writeFileSync(path+'.tmp',JSON.stringify(env),{mode:0o600});renameSync(path+'.tmp',path);};
  const redact=(text,env={})=>{let out=String(text).replace(/\x1b\[[0-9;]*m/g,'');for(const value of Object.values(env).filter(Boolean).sort((a,b)=>b.length-a.length))out=out.split(value).join('[REDACTED]');return out;};
  const notify=(p,r)=>{try{onUpdate({projectId:p.id,title:p.name,releaseId:r?.id,status:r?.status||p.status});}catch{}};
  const stage=(p,r,status,error)=>{Object.assign(r,{status,updated:now(),...(error?{error:redact(error,secrets(r.id)).slice(-2000)}:{})});save();notify(p,r);};
  const containerName=(p,r)=>`power-app-${owner}-${p.id.slice(0,8)}-${r.id}`;
  async function inspect(p,r){const n=containerName(p,r),v=await docker(['container','inspect',n],{allowFailure:true});if(v.exitCode){if(/No such (object|container)/i.test(v.output))return null;throw Error(v.output.slice(-1000));}const d=JSON.parse(v.output)[0];if(d.Config.Labels?.['power.owner']!==owner||d.Config.Labels?.['power.project']!==p.id||d.Config.Labels?.['power.release']!==r.id)throw Error('容器身份与发布记录不符');return d;}
  async function stopContainer(p,r,remove=false){const d=await inspect(p,r);if(d?.State.Running)await docker(['stop','--time','2',containerName(p,r)]);if(d&&remove)await docker(['rm',containerName(p,r)]);}
  async function ensureProxy(p){if(proxies.has(p.id))return;const proxy=await createDeploymentProxy({port:p.proxyPort||0,target:()=>routes.get(p.id)});proxies.set(p.id,proxy);p.proxyPort=proxy.port;save();}
  const publicProject=p=>({...structuredClone(p),busy:busy.has(p.id),envKeys:Object.keys(secrets(p.id)),url:proxies.has(p.id)?`http://127.0.0.1:${p.proxyPort}`:null});
  function lock(p,action){if(closing)throw Error('Power 正在关闭');if(busy.has(p.id))throw Error('此项目正在执行另一项操作');const entry={action,controller:new AbortController()};busy.set(p.id,entry);return entry;}
  async function health(p,r){const deadline=Date.now()+r.config.healthTimeout*1000;let last='应用尚未就绪';while(Date.now()<deadline){if(closing||busy.get(p.id)?.controller.signal.aborted)throw Error('部署已中断');const d=await inspect(p,r);if(!d?.State.Running)throw Error('应用容器未运行，请查看运行日志');const binding=d.NetworkSettings.Ports?.[`${r.config.port}/tcp`]?.[0];if(!binding||binding.HostIp!=='127.0.0.1')throw Error('应用端口没有绑定到本机回环地址');const port=Number(binding.HostPort);try{const response=await fetch(`http://127.0.0.1:${port}${r.config.healthPath}`,{redirect:'manual',signal:AbortSignal.timeout(1500)});await response.body?.cancel();if(response.status>=200&&response.status<400&&d.State.Health?.Status!=='unhealthy'&&d.State.Health?.Status!=='starting')return port;last='健康检查返回 HTTP '+response.status;}catch(e){last=e.message;}await new Promise(resolve=>setTimeout(resolve,250));}throw Error('健康检查失败：'+last);}
  async function snapshot(p,r){
    r.commit=(await git(p.dir,['rev-parse','--verify',r.commit||'HEAD'])).trim();save();
    const tree=await git(p.dir,['ls-tree','-r',r.commit]);if(/^160000 /m.test(tree))throw Error('此版本包含子模块；请先准备包含依赖源码的 Docker 构建目录');
    const path=join(root,'sources',r.id);mkdirSync(path,{recursive:true,mode:0o700});const archive=join(root,r.id+'.tar');
    try{await git(p.dir,['archive','--format=tar','--output',archive,r.commit]);await exec('tar',['-xf',archive,'-C',path],{timeout:60000});}finally{rmSync(archive,{force:true});}
    const context=contained(path,r.config.context);if(!lstatSync(context).isDirectory())throw Error('构建目录不存在');
    let dockerfile;
    if(r.config.mode==='dockerfile')dockerfile=contained(context,r.config.dockerfile);
    else{
      dockerfile=join(root,r.id+'.Dockerfile');
      if(r.config.mode==='node'){
        const pkg=JSON.parse(readFileSync(contained(context,'package.json'),'utf8'));if(!pkg.scripts?.start||!existsSync(join(context,'package-lock.json')))throw Error('Node 自动构建需要 package-lock.json 和 npm start；其他项目请提供 Dockerfile');
        writeFileSync(dockerfile,'FROM node:22-bookworm-slim\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci\nCOPY . .\nRUN npm run build --if-present\nENV NODE_ENV=production\nUSER node\nCMD ["npm","start"]\n');
      }else{contained(context,'index.html');writeFileSync(dockerfile,'FROM caddy:2-alpine AS caddy\nRUN cp /usr/bin/caddy /caddy-no-caps\nFROM alpine:3\nCOPY --from=caddy /caddy-no-caps /usr/bin/caddy\nCOPY . /srv\nUSER 1000:1000\nCMD ["caddy","file-server","--root","/srv","--listen",":8080"]\n');}
    }
    return {path,context,dockerfile};
  }
  async function run(p,r,entry){
    let source;
    try{
      await recovery.catch(()=>{});entry.controller.signal.throwIfAborted();await docker(['info','--format','{{.ServerVersion}}']);
      if(r.type==='deploy'){
        stage(p,r,'snapshotting');source=await snapshot(p,r);entry.controller.signal.throwIfAborted();stage(p,r,'building');
        const iid=join(root,r.id+'.iid'),logPath=join(root,r.id+'.log');let raw='';
        const flush=()=>writeFileSync(logPath,redact(raw,secrets(r.id)),{mode:0o600});
        const result=await docker(['build','--progress=plain','--iidfile',iid,'--label',`power.owner=${owner}`,'--label',`power.project=${p.id}`,'--tag',`power-release-${owner}:${r.id}`,'--file',source.dockerfile,source.context],{timeout:600000,allowFailure:true,signal:entry.controller.signal,onOutput:chunk=>{raw=(raw+chunk).slice(-200000);if(chunk.includes('\n'))flush();}});flush();
        if(result.exitCode!==0||result.timedOut)throw Error('镜像构建失败；请查看构建日志');
        r.imageId=readFileSync(iid,'utf8').trim();save();
      }
      if(!/^sha256:[0-9a-f]{64}$/.test(r.imageId||''))throw Error('缺少可验证的镜像 ID');
      const img=JSON.parse((await docker(['image','inspect',r.imageId])).output)[0];if(img.Config?.Volumes&&Object.keys(img.Config.Volumes).length)throw Error('此镜像声明了数据卷；本阶段仅支持无状态 HTTP 应用，避免错误回滚数据');
      stage(p,r,'starting');entry.controller.signal.throwIfAborted();
      const envPath=join(root,r.id+'.env');writeFileSync(envPath,Object.entries(secrets(r.id)).map(([k,v])=>`${k}=${v}`).join('\n'),{mode:0o600});
      try{await docker(['create','--name',containerName(p,r),'--label',`power.owner=${owner}`,'--label',`power.project=${p.id}`,'--label',`power.release=${r.id}`,'--init','--read-only','--cap-drop=ALL','--security-opt','no-new-privileges','--cpus','2','--memory','2g','--memory-swap','2g','--pids-limit','256','--tmpfs','/tmp:rw,nosuid,nodev,size=536870912','--log-opt','max-size=5m','--log-opt','max-file=2','--env-file',envPath,'--publish',`127.0.0.1::${r.config.port}`,r.imageId]);}finally{rmSync(envPath,{force:true});}
      await docker(['start',containerName(p,r)]);stage(p,r,'checking');const target=await health(p,r);await ensureProxy(p);entry.controller.signal.throwIfAborted();
      const previous=p.current?release(p,p.current):null;
      if(previous)previous.status='retired';p.current=r.id;p.version=(p.version||0)+1;p.status='running';p.error=null;r.status='active';r.activated=now();r.targetPort=target;save();routes.set(p.id,target);notify(p,r);
      if(previous)try{await stopContainer(p,previous);}catch(e){r.warning='旧容器停止失败：'+e.message;save();}
    }catch(e){
      stage(p,r,closing||entry.controller.signal.aborted?'interrupted':'failed',e.message);
      try{await stopContainer(p,r);}catch(cleanup){r.cleanupError=cleanup.message;save();}
    }finally{rmSync(join(root,'sources',r.id),{recursive:true,force:true});rmSync(join(root,r.id+'.Dockerfile'),{force:true});rmSync(join(root,r.id+'.iid'),{force:true});busy.delete(p.id);}
  }
  function begin(p,{requestId,commit,version},target){
    if(!uuid.test(requestId||''))throw Error('需要有效 requestId 防止重复部署');
    const existing=p.releases.find(r=>r.requestId===requestId);if(existing)return structuredClone(existing);
    if(version!==undefined&&version!==(p.version||0))throw Error('项目配置或版本已变化，请重新确认部署');
    if(commit!==undefined&&!/^[0-9a-f]{40,64}$/.test(commit))throw Error('无效提交 ID');
    if(p.status==='importing'||p.status==='import_failed')throw Error('仓库尚未成功导入');
    const entry=lock(p,'deploy');
    try{
      const r={id:randomUUID(),requestId,type:target?'rollback':'deploy',sourceRelease:target?.id,commit:target?.commit||commit,imageId:target?.imageId,config:structuredClone(target?.config||p.config),status:'queued',created:now()};
      storeSecrets(r.id,secrets(target?.id||p.id));p.releases.push(r);save();entry.promise=run(p,r,entry);return structuredClone(r);
    }catch(e){busy.delete(p.id);throw e;}
  }
  const api={
    list:()=>projects.map(publicProject),
    async importProject({repository,dir,branch}={}){
      if(closing)throw Error('Power 正在关闭');
      let repo,folder;
      if(repository)repo=githubRepository(repository);else folder=await repoRoot(dir);
      if(branch){await exec('git',['check-ref-format','--branch',branch],{timeout:5000});if(branch.startsWith('-')||branch.includes('@{'))throw Error('无效分支');}
      if(projects.some(p=>repo?p.repository===repo:p.dir===folder))throw Error('此项目已经导入');
      const p={id:randomUUID(),name:repo||folder.split(/[\\/]/).at(-1),repository:repo,branch,dir:folder,status:repo?'importing':'ready',releases:[],config:validateDeploymentConfig(),created:now(),dockerContext};
      if(repo)p.dir=join(root,'repos',p.id);projects.push(p);save();
      const detect=async()=>{
        if(existsSync(join(p.dir,'Dockerfile')))p.config.mode='dockerfile';
        else if(existsSync(join(p.dir,'package.json')))p.config.mode='node';
        else if(existsSync(join(p.dir,'index.html'))){p.config.mode='static';p.config.port=8080;}
        p.commit=(await git(p.dir,['rev-parse','HEAD'])).trim();p.branch=(await git(p.dir,['branch','--show-current'])).trim();p.status='ready';save();notify(p);
      };
      if(!repo){await detect();return publicProject(p);}
      const entry=lock(p,'import');
      entry.promise=(async()=>{
        try{
          mkdirSync(join(root,'repos'),{recursive:true,mode:0o700});
          let hasGh=false;try{await exec('gh',['auth','status','--hostname','github.com'],{timeout:10000});hasGh=true;}catch{}
          const args=hasGh?['repo','clone',`https://github.com/${repo}.git`,p.dir,'--','--single-branch',...(branch?['--branch',branch]:[])]:['clone','--single-branch',...(branch?['--branch',branch]:[]),'--',`https://github.com/${repo}.git`,p.dir];
          await exec(hasGh?'gh':'git',args,{timeout:180000,maxBuffer:1e6,signal:entry.controller.signal,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GH_PROMPT_DISABLED:'1',GIT_SSH_COMMAND:'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes'}});await detect();
        }catch(e){p.status='import_failed';p.error='仓库导入失败；私有仓库请先在本机执行 gh auth login。'+String(e.stderr||e.message).slice(-1000);save();notify(p);}
        finally{busy.delete(p.id);}
      })();return publicProject(p);
    },
    async configure(id,input){const p=get(id);const entry=lock(p,'configure');try{const validated=validateDeploymentConfig({...p.config,...input});if(validated.env!==undefined){storeSecrets(p.id,validated.env);delete validated.env;}p.config=validated;p.version=(p.version||0)+1;save();return publicProject(p);}finally{busy.delete(p.id);}},
    async refresh(id){const p=get(id),entry=lock(p,'refresh');try{if(!p.repository)throw Error('本地项目请在原目录提交修改；部署只读取已提交 HEAD');if((await git(p.dir,['status','--porcelain'])).trim())throw Error('项目有未提交修改，请先保留后再更新');await git(p.dir,['fetch','origin']);await git(p.dir,['merge','--ff-only',`origin/${p.branch}`]);p.commit=(await git(p.dir,['rev-parse','HEAD'])).trim();save();return publicProject(p);}finally{busy.delete(p.id);}},
    async prepare(id){const p=get(id);return {commit:(await git(p.dir,['rev-parse','HEAD'])).trim(),version:p.version||0,config:structuredClone(p.config),envKeys:Object.keys(secrets(p.id)),name:p.name};},
    async deploy(id,input={}){return begin(get(id),input);},
    async rollback(id,releaseId,input={}){const p=get(id),target=release(p,releaseId);if(!target.imageId||!target.activated)throw Error('只能回滚到曾成功运行且保留镜像的版本');return begin(p,input,target);},
    async logs(id,releaseId,kind='build'){
      const p=get(id),r=release(p,releaseId);let text='';
      if(kind==='runtime'){if(!await inspect(p,r))return {text:'容器尚未创建',kind};text=(await docker(['logs','--timestamps','--tail','200',containerName(p,r)],{allowFailure:true})).output;}
      else if(kind==='build'){const path=join(root,r.id+'.log');text=existsSync(path)?readFileSync(path,'utf8'):'尚无构建日志（回滚复用原镜像）';}
      else throw Error('未知日志类型');return {kind,text:redact(text,secrets(r.id)).slice(-200000)};
    },
    async status(id){const p=get(id);if(!p.current||busy.has(id))return publicProject(p);const current=p.current,version=p.version;const valid=()=>projects.includes(p)&&p.current===current&&p.version===version&&!busy.has(id);try{const d=await inspect(p,release(p,current));if(valid()&&p.status==='running'&&!d?.State.Running){routes.delete(p.id);p.status='degraded';p.error='当前容器未运行，请检查日志或重新部署';save();}}catch(e){if(valid()){p.error='无法核对容器：'+e.message;save();}}return publicProject(p);},
    async stop(id){const p=get(id);lock(p,'stop');try{routes.delete(p.id);p.status='stopped';p.version=(p.version||0)+1;save();for(const r of p.releases)await stopContainer(p,r);p.error=null;save();return publicProject(p);}finally{busy.delete(p.id);}},
    async remove(id){const p=get(id);lock(p,'remove');try{if(p.status==='running')throw Error('请先停止应用再移除项目');for(const r of p.releases){await stopContainer(p,r,true);if(r.imageId)await docker(['image','rm',`power-release-${owner}:${r.id}`],{allowFailure:true});}await proxies.get(id)?.close();proxies.delete(id);routes.delete(id);projects=projects.filter(x=>x.id!==id);save();return {removed:true,note:'原项目源码保留'};}finally{busy.delete(id);}},
    reconcile(){
      recovery=recovery.catch(()=>{}).then(async()=>{for(const p of projects){if(closing||busy.has(p.id))continue;lock(p,'reconcile');
        try{
          if(p.status==='importing'){p.status='import_failed';p.error='导入被重启中断；目录保留，请移除此记录后重新导入';}
          for(const r of p.releases)if(inFlight.has(r.status)){r.status='interrupted';r.error='Power 重启中断发布；不会自动重新执行，请检查日志后发起新部署';}
          if(p.proxyPort)await ensureProxy(p);
          for(const r of p.releases)if(r.id!==p.current||p.status==='stopped')await stopContainer(p,r);
          if(p.current&&p.status!=='stopped'){const r=release(p,p.current),d=await inspect(p,r);const binding=d?.NetworkSettings?.Ports?.[`${r.config.port}/tcp`]?.[0];if(d?.State.Running&&binding?.HostIp==='127.0.0.1'){routes.set(p.id,Number(binding.HostPort));p.status='running';p.error=null;}else{routes.delete(p.id);p.status='degraded';p.error='当前容器未运行；请查看日志或重新部署';}}
          else{routes.delete(p.id);if(p.status==='stopped')p.error=null;}
        }catch(e){routes.delete(p.id);if(p.status!=='stopped')p.status='degraded';p.error='状态待核对：'+e.message;}
        finally{save();busy.delete(p.id);}
      }});return recovery;
    },
    async close(){closing=true;for(const entry of busy.values())entry.controller.abort();await Promise.allSettled([recovery,...[...busy.values()].map(e=>e.promise)]);await Promise.all([...proxies.values()].map(p=>p.close()));proxies.clear();},
  };
  return api;
}
