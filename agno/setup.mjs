import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const home=process.env.POWER_HOME||join(homedir(),'.power'),venv=join(home,'runtimes','agno');
const python=join(venv,process.platform==='win32'?'Scripts/python.exe':'bin/python');
for(const args of [['venv','--allow-existing','--python','3.13',venv],['pip','install','--python',python,'-r',fileURLToPath(new URL('./requirements.txt',import.meta.url))]]){
 const r=spawnSync('uv',args,{stdio:'inherit'});
 if(r.error||r.status!==0){console.error(r.error?.message||'Agno 安装失败。需要 uv：https://docs.astral.sh/uv/');process.exit(1);}
}
console.log('Agno 已就绪。打开 Power 设置，为需要的角色打开 Agno 开关即可启用。');
