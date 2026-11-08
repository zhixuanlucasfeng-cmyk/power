// One local user's model credentials. Never return secret text to HTTP callers.
import { spawn as childSpawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function createModelKeys({home,findBin=()=>undefined,spawn=childSpawn,fetcher=fetch}) {
  const root=join(home,'model-auth'), codex=join(root,'codex-api'), anthropic=join(root,'anthropic.key');
  const ensure=()=>mkdirSync(root,{recursive:true,mode:0o700});
  const valid=key=>typeof key==='string'&&key.length>=8&&key.length<=4096&&!/[\r\n\x00-\x1f\x7f]/.test(key)&&key.trim()===key;
  const provider=who=>{if(!['openai','anthropic'].includes(who))throw new Error('不支持的模型服务');};
  function status(){return {openai:existsSync(join(codex,'auth.json')),anthropic:existsSync(anthropic)};}
  function command(bin,args,env,input='',cwd=home){
    return new Promise((resolve,reject)=>{
      let p;try{p=spawn(bin,args,{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});}catch{reject(new Error('模型 CLI 启动失败'));return;}
      const timeout=setTimeout(()=>{p.kill('SIGTERM');reject(new Error('模型 CLI 验证超时'))},60000);timeout.unref();
      let output='';p.stdout.on('data',d=>{output+=d;if(output.length>4096)output=output.slice(-4096);});
      p.stderr.on('data',()=>{});p.on('error',()=>{clearTimeout(timeout);reject(new Error('模型 CLI 启动失败'))});
      p.on('close',code=>{clearTimeout(timeout);code===0?resolve(output):reject(new Error('模型 CLI 验证失败，请检查密钥和网络'))});
      p.stdin.on('error',()=>{});p.stdin.end(input);
    });
  }
  async function save(who,key){
    provider(who);if(!valid(key))throw new Error('密钥格式无效');ensure();
    if(who==='anthropic'){
      const stage=join(root,`.anthropic-${randomUUID()}`);
      try{writeFileSync(stage,key,{mode:0o600,flag:'wx'});chmodSync(stage,0o600);renameSync(stage,anthropic);}finally{rmSync(stage,{force:true});}
      return status();
    }
    const bin=findBin('codex');if(!bin)throw new Error('未安装 Codex CLI');
    const stage=join(root,`.codex-${randomUUID()}`);mkdirSync(stage,{mode:0o700});
    try{
      writeFileSync(join(stage,'config.toml'),'cli_auth_credentials_store = "file"\n',{mode:0o600});
      const env={...process.env,CODEX_HOME:stage};delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;
      await command(bin,['login','--with-api-key'],env,key+'\n');
      if(!existsSync(join(stage,'auth.json')))throw new Error('Codex 没有保存密钥');
      chmodSync(join(stage,'auth.json'),0o600);
      const old=join(root,`.codex-old-${randomUUID()}`), had=existsSync(codex);
      if(had)renameSync(codex,old);
      try{renameSync(stage,codex);}catch(e){if(had)renameSync(old,codex);throw e;}
      if(had)rmSync(old,{recursive:true,force:true});
      return status();
    }finally{rmSync(stage,{recursive:true,force:true});}
  }
  function remove(who){provider(who);if(who==='openai')rmSync(codex,{recursive:true,force:true});else rmSync(anthropic,{force:true});return status();}
  function environment(engine,mode,base=process.env){
    if(!['login','api'].includes(mode))throw new Error('无效的模型认证方式');
    const env={...base};
    for(const name of ['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','OPENAI_API_KEY','CODEX_API_KEY'])delete env[name];
    if(engine==='claude'){
      if(mode==='api') {if(!status().anthropic)throw new Error('未配置 Anthropic API Key');for(const name of ['ANTHROPIC_BASE_URL','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY'])delete env[name];env.ANTHROPIC_API_KEY=readFileSync(anthropic,'utf8');}
    }else if(engine==='codex'){
      if(mode==='api'){if(!status().openai)throw new Error('未配置 OpenAI API Key');delete env.OPENAI_BASE_URL;delete env.CODEX_BASE_URL;env.CODEX_HOME=codex;}
    }else if(mode==='api')throw new Error('此 Agent 不支持模型 API Key 模式');
    return env;
  }
  async function test(who){
    provider(who);
    if(who==='openai'){
      const bin=findBin('codex');if(!bin||!status().openai)throw new Error('未配置 OpenAI API Key 或 Codex CLI');
      const env=environment('codex','api');
      await command(bin,['exec','--json','--skip-git-repo-check','-s','read-only','Reply with OK only.'],env,'');
      return true;
    }
    if(!status().anthropic)throw new Error('未配置 Anthropic API Key');
    const response=await fetcher('https://api.anthropic.com/v1/models?limit=1',{headers:{'x-api-key':readFileSync(anthropic,'utf8'),'anthropic-version':'2023-06-01'},signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error(`Anthropic 连接失败（HTTP ${response.status}）`);
    return true;
  }
  return {status,save,remove,test,environment};
}
