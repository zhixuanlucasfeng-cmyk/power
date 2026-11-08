// Native project/deployment workspace; all application HTML lives on a separate loopback origin.
(()=>{
  const $=s=>document.querySelector(s),esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const labels={importing:'导入中',import_failed:'导入失败',ready:'就绪',queued:'排队中',snapshotting:'保存源码版本',building:'构建镜像',starting:'启动容器',checking:'检查健康',active:'当前版本',retired:'历史版本',failed:'失败',interrupted:'已中断',running:'运行中',stopped:'已停止',degraded:'运行异常'};
  let api,status,context,selected=null,selectedLog=null,logKind='build',pendingKey=null,polling=false;
  const call=(action,data={})=>api('deployments',{action,...data});
  const handler=fn=>async e=>{const b=e.target.closest('button');if(b)b.disabled=true;try{status('');await fn(e);}catch(err){status(err.message);}finally{if(b?.isConnected)b.disabled=false;}};
  window.renderPowerDeployments=async options=>{
    ({api,status,context}=options);
    $('#wbbody').innerHTML=`<div id="dep-root"><h3>项目部署</h3><p class="dim">本机 Docker · GitHub / 本地 Git · 无状态 HTTP 应用。稳定预览链接仅本机可访问，需要 Power 保持运行。公网服务器、Compose 和数据库恢复尚未接入。</p>
      <details id="dep-import"><summary>导入项目</summary><form id="dep-import-form"><label>GitHub 仓库<input name="repository" placeholder="owner/repo 或 https://github.com/owner/repo"></label><label>分支（可选）<input name="branch" placeholder="默认分支"></label><p class="dim">私有仓库复用本机 GitHub CLI 登录；需要授权时在终端执行 gh auth login，勿在此填写令牌。</p><label>或本地 Git 目录<input name="dir" placeholder="${esc(context().dir||'/项目目录')}"></label><button>导入项目</button></form></details>
      <button id="dep-reconcile">重新核对 Docker 状态</button><div id="dep-list"></div><div id="dep-detail"></div></div>`;
    $('#dep-import-form').onsubmit=handler(async e=>{e.preventDefault();const f=e.target;const repository=f.elements.repository.value.trim(),dir=f.elements.dir.value.trim();if(!repository&&!dir)throw Error('请填写仓库地址或本地项目目录');const p=await call('import',repository?{repository,branch:f.elements.branch.value.trim()||undefined}:{dir});selected=p.id;$('#dep-import').open=false;await refresh(true);});
    $('#dep-list').onclick=handler(async e=>{const b=e.target.closest('[data-project]');if(b){selected=b.dataset.project;selectedLog=null;pendingKey=null;await refresh(true);}});
    $('#dep-reconcile').onclick=handler(async()=>{await call('reconcile');await refresh();status('已重新检查受管容器。');});
    await refresh(true);
  };
  async function refresh(renderDetail=false){
    if(!$('#dep-root'))return;const {projects}=await api('deployments');if(!$('#dep-root'))return;
    if(!projects.some(p=>p.id===selected))selected=projects[0]?.id||null;
    $('#dep-import').open=projects.length===0||$('#dep-import').open;
    $('#dep-list').innerHTML=projects.map(p=>`<button class="wbfile" data-project="${esc(p.id)}"><b>${esc(p.name)}</b><small>${esc(labels[p.status]||p.status)}${p.busy?' · 操作中':''}${p.id===selected?' · 已选中':''}</small></button>`).join('')||'<p>还没有项目。先导入 GitHub 仓库，或选择已提交代码的本地目录。</p>';
    const p=projects.find(p=>p.id===selected);if(!p){$('#dep-detail').innerHTML='';return;}
    if(renderDetail||$('#dep-detail').dataset.project!==p.id){$('#dep-detail').dataset.project=p.id;render(p);}
    update(p);await refreshLog(p);
  }
  function render(p){
    $('#dep-detail').innerHTML=`<h3>${esc(p.name)}</h3><small>${esc(p.dir)}</small><div id="dep-summary"></div>
      <div class="wbrow"><button data-dep-action="deploy">一键部署已提交版本</button><button data-dep-action="refresh">更新 GitHub 源码</button><button data-dep-action="agent">在 Agent 中打开项目</button><button data-dep-action="stop">停止应用</button></div>
      <details><summary>部署配置与环境变量</summary><form id="dep-config"><label>构建方式<select name="mode">${[['dockerfile','项目 Dockerfile'],['node','Node.js · npm ci / build / start'],['static','静态网站 · 已有 index.html']].map(([v,n])=>`<option value="${v}" ${p.config.mode===v?'selected':''}>${n}</option>`).join('')}</select></label>
      <label>构建目录（相对项目根目录）<input name="context" value="${esc(p.config.context)}" required></label><label>Dockerfile（相对构建目录）<input name="dockerfile" value="${esc(p.config.dockerfile)}" required></label>
      <label>应用监听端口<input name="port" type="number" min="1" max="65535" value="${p.config.port}" required></label><p class="dim">应用需监听 0.0.0.0。静态网站固定 8080；Node 默认 3000，其他端口按项目填写。</p>
      <label>健康检查路径<input name="healthPath" value="${esc(p.config.healthPath)}" required></label><label>就绪等待（秒）<input name="healthTimeout" type="number" min="2" max="120" value="${p.config.healthTimeout}" required></label>
      <small>已配置变量：${p.envKeys.map(esc).join(', ')||'无'}。值不会回填；留空保留原值。</small><label>替换运行时变量（每行 KEY=value）<textarea name="env" autocomplete="off" spellcheck="false" placeholder="PORT=3000"></textarea></label><label><input type="checkbox" name="clearEnv">清空已有环境变量</label>
      <p class="dim">变量只注入运行容器，不作为构建参数。构建需要秘密时请先调整项目方案。应用回滚不会回滚外部数据库或迁移。</p><button>保存配置</button></form></details>
      <h3>发布版本</h3><div id="dep-history"></div><h3>日志</h3><div class="wbrow"><select id="dep-log-release" aria-label="日志版本"></select><select id="dep-log-kind" aria-label="日志类型"><option value="build">构建日志</option><option value="runtime">运行日志</option></select></div><pre id="dep-log" style="max-height:340px;overflow:auto;white-space:pre-wrap">暂无日志</pre>
      <details><summary>移除项目</summary><p>先停止应用，再移除容器和保留镜像。源码目录保留，不会删除原项目文件。</p><button data-dep-action="remove">移除部署记录及容器</button></details>`;
    $('#dep-log-kind').value=logKind;
    $('#dep-config').onsubmit=handler(async e=>{e.preventDefault();const f=e.target,config={mode:f.elements.mode.value,context:f.elements.context.value.trim(),dockerfile:f.elements.dockerfile.value.trim(),port:Number(f.elements.port.value),healthPath:f.elements.healthPath.value.trim(),healthTimeout:Number(f.elements.healthTimeout.value)};
      if(f.elements.clearEnv.checked)config.env={};else if(f.elements.env.value.trim()){config.env={};for(const line of f.elements.env.value.split('\n').filter(l=>l.trim())){const i=line.indexOf('=');if(i<1)throw Error('每个环境变量必须为 KEY=value');const key=line.slice(0,i).trim();if(Object.hasOwn(config.env,key))throw Error('环境变量重复：'+key);config.env[key]=line.slice(i+1);}}
      await call('configure',{id:p.id,config});f.elements.env.value='';f.elements.clearEnv.checked=false;await refresh();status('配置已保存。下一次部署使用新配置；旧版本的回滚配置保持不变。');});
    $('#dep-detail').onclick=handler(async e=>{
      const b=e.target.closest('[data-dep-action],[data-rollback]');if(!b)return;const action=b.dataset.depAction;
      if(b.dataset.rollback){if(!confirm('切换到这个已保存的应用版本？不会恢复数据库。'))return;pendingKey??=crypto.randomUUID();const r=await call('rollback',{id:p.id,releaseId:b.dataset.rollback,requestId:pendingKey});pendingKey=null;selectedLog=r.id;logKind='runtime';}
      else if(action==='deploy'){pendingKey??=crypto.randomUUID();const r=await call('deploy',{id:p.id,requestId:pendingKey});pendingKey=null;selectedLog=r.id;logKind='build';}
      else if(action==='agent'){window.powerFolder(p.dir);status('已选择项目目录；可以让 Agent 修改代码。部署前请先审查并提交。');return;}
      else if(action==='remove'){if(!confirm('移除本项目的部署容器、保留镜像和记录？源码保留。'))return;await call('remove',{id:p.id});selected=null;selectedLog=null;await refresh(true);return;}
      else await call(action,{id:p.id});await refresh();
    });
    $('#dep-log-release').onchange=handler(async e=>{selectedLog=e.target.value;await refresh();});$('#dep-log-kind').onchange=handler(async e=>{logKind=e.target.value;await refresh();});
  }
  function update(p){
    const current=p.releases.find(r=>r.id===p.current);
    $('#dep-summary').innerHTML=`<p><b>${esc(labels[p.status]||p.status)}</b>${p.busy?' · 操作正在执行':''}</p>${p.error?`<p role="alert">${esc(p.error)}</p>`:''}${p.url?`<p><a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">打开本机预览</a> <small>${esc(p.url)}</small></p>`:''}${current?`<p>当前提交 <code>${esc(current.commit?.slice(0,12))}</code> · ${esc(current.activated)}</p>`:''}`;
    for(const b of $('#dep-detail').querySelectorAll('[data-dep-action],#dep-config button'))b.disabled=p.busy||(['importing','import_failed'].includes(p.status)&&!['remove','agent'].includes(b.dataset.depAction));
    $('#dep-history').innerHTML=p.releases.slice().reverse().map(r=>`<article><b>${r.type==='rollback'?'回滚':'部署'} · ${esc(labels[r.status]||r.status)}</b><small>${esc(r.created)} · commit ${esc(r.commit?.slice(0,12)||'准备中')}</small>${r.error?`<p role="alert">${esc(r.error)}</p>`:''}${r.warning?`<p>${esc(r.warning)}</p>`:''}${r.cleanupError?`<p>资源状态需核对：${esc(r.cleanupError)}</p>`:''}${r.activated&&r.id!==p.current?`<button data-rollback="${esc(r.id)}" ${p.busy?'disabled':''}>回滚到此版本</button>`:''}</article>`).join('')||'<p>尚未部署。</p>';
    if(!p.releases.some(r=>r.id===selectedLog))selectedLog=p.releases.at(-1)?.id||null;
    $('#dep-log-release').innerHTML=p.releases.slice().reverse().map(r=>`<option value="${esc(r.id)}">${esc(r.created)} · ${esc(labels[r.status]||r.status)}</option>`).join('');$('#dep-log-release').value=selectedLog||'';$('#dep-log-kind').value=logKind;
  }
  async function refreshLog(p){if(!selectedLog)return;const id=p.id,rid=selectedLog,kind=logKind;try{const result=await call('logs',{id,releaseId:rid,kind});if($('#dep-log')&&selected===id&&selectedLog===rid&&kind===logKind)$('#dep-log').textContent=result.text||'尚无输出';}catch(e){if($('#dep-log'))$('#dep-log').textContent=e.message;}}
  setInterval(async()=>{if(polling||document.hidden||!document.body.classList.contains('workspaceopen')||!$('#dep-root'))return;polling=true;try{if(selected)await call('status',{id:selected});await refresh();}catch(e){status(e.message);}finally{polling=false;}},3000);
})();
