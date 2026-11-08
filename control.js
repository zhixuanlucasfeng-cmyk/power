(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const labels = { idle:'空闲', queued:'排队中', running:'执行中', active:'运行中', starting:'准备中', checking:'测试中', waiting_approval:'等待你审批', awaiting_approval:'等待你审批', pending:'等待依赖 / 分工', completed:'已完成', succeeded:'已完成', failed:'失败 · 未完成', blocked:'受阻 · 未完成', interrupted:'中断，可继续', cancelled:'已停止', stopped:'已停止', paused:'已暂停', waiting_user:'等待用户' };
  let state = {characters:[], projects:[], sessions:[], approvals:[]}, selected = null, selectedTeam = null;
  let pendingGit = null, fetching = false, refreshAgain = false, stream, noticeSource = '';
  const rendered = new Map();
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = String(text); if (className) node.className = className; return node; };
  const name = id => { const c = state.characters.find(c => c.id === id); return c?.zh || c?.name || id || '未分配'; };
  const current = () => state.sessions.find(s => s.id === selected);
  const busy = s => !!s && ['queued','running','starting','waiting_approval','awaiting_approval','checking'].includes(s.status);
  const loopOptions = () => ({maxIterations:Number($('loop-iterations').value),maxMinutes:Number($('loop-minutes').value),checkCommand:$('loop-check').value.trim()});
  const status = value => labels[value] || value || '未知';
  function notice(text, error = false, source = 'action') {
    // Background connectivity failures must not overwrite a failed user action.
    if (source === 'connection' && noticeSource === 'action' && $('notice').classList.contains('error')) return;
    noticeSource = text ? source : '';
    $('notice').textContent = text || ''; $('notice').hidden = !text; $('notice').classList.toggle('error', error);
  }
  function clearConnectionNotice() { if (noticeSource === 'connection') notice(''); }
  async function request(path, body) {
    const response = await fetch(path, { method:body ? 'POST' : 'GET', credentials:'same-origin', cache:'no-store', headers:body ? {'Content-Type':'application/json'} : {}, ...(body ? {body:JSON.stringify(body)} : {}) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) throw new Error(data.error || `主机请求失败 (${response.status})`);
    return data;
  }
  async function action(action, body = {}) { return request('/api/control/action', {action, ...body}); }
  async function perform(button, fn) {
    if (button?.dataset.pending) return;
    if (button) { button.dataset.pending = '1'; button.disabled = true; }
    try { await fn(); await refresh(); } catch (error) { notice(error.message, true); }
    finally { if (button) { delete button.dataset.pending; button.disabled = false; } render(); }
  }
  // Only replace changing output regions; never recreate editable forms on stream updates.
  function replace(id, value, build) {
    const key = JSON.stringify(value);
    if (rendered.get(id) === key) return;
    rendered.set(id, key);
    const host = $(id), opened = [...host.querySelectorAll('details')].map(d => d.open), path = [];
    let focus = document.activeElement;
    const restoreFocus = ['roles','sessions'].includes(id) && host.contains(focus) && focus !== host;
    if (restoreFocus) while (focus !== host) { path.unshift([...focus.parentElement.children].indexOf(focus)); focus = focus.parentElement; }
    host.replaceChildren(...build());
    [...host.querySelectorAll('details')].forEach((d,i) => { if (opened[i] !== undefined) d.open = opened[i]; });
    if (restoreFocus) { let next = host; for (const index of path) next = next?.children[index]; next?.focus({preventScroll:true}); }
  }
  function options(id, items, fallback) {
    const select = $(id), value = select.value, key = JSON.stringify(items);
    if (select.dataset.options === key) return;
    select.dataset.options = key;
    select.replaceChildren(...items.map(([id, label, disabled]) => { const o = el('option', label); o.value = id; o.disabled = !!disabled; return o; }));
    if (items.some(([id,,disabled]) => id === value && !disabled)) select.value = value;
    else if (items.some(([id,,disabled]) => id === fallback && !disabled)) select.value = fallback;
    else select.value = items.find(([, ,disabled]) => !disabled)?.[0] || '';
  }
  function renderRoles() {
    const teams = state.teams || (state.team ? [state.team] : []);
    if (!teams.some(t => t.id === selectedTeam)) selectedTeam = teams.find(t => t.status === 'active')?.id || state.team?.id || teams[0]?.id || '';
    options('team-select', teams.map(t => [t.id, `${t.name} · ${status(t.status)}`]), selectedTeam);
    $('team-select').value = selectedTeam;
    $('team-select').disabled = !teams.length;
    const team = teams.find(t => t.id === selectedTeam);
    const members = team?.members || [], tasks = team?.tasks || [];
    const characters = [...state.characters];
    for (const m of members) if (!characters.some(c => c.id === m.id)) characters.push({id:m.id, name:m.id});
    $('team-summary').textContent = team ? `${team.name} · ${tasks.filter(t => t.status === 'completed').length}/${tasks.length} 项已完成 · ${members.filter(m => ['running','active','checking'].includes(m.activity || m.state)).length} 人正在执行。排队不代表卡住；展开记录查看实际结果。` : '所有现有角色。开始任务后，在这里查看每个人实际执行的内容。';
    replace('roles', [characters, team, state.sessions.map(s => [s.id,s.char,s.status,s.title,s.updated])], () => characters.map(c => {
      const member = members.find(m => m.id === c.id);
      const work = tasks.filter(t => t.assignee === c.id);
      const sessions = state.sessions.filter(s => s.char === c.id);
      const runningSession = sessions.find(busy);
      const activity = runningSession?.status || member?.activity || member?.state || 'idle';
      const card = el('article', undefined, 'role'); card.dataset.status = activity;
      const head = el('div', undefined, 'role-head');
      const glyph = el('span', c.glyph || name(c.id).slice(0,1), 'avatar'); glyph.setAttribute('aria-hidden','true'); head.append(glyph);
      if (state.local && /^\/avatar\/[a-zA-Z0-9_-]+$/.test(c.avatar || '')) { const img = el('img'); img.src = c.avatar; img.alt = ''; img.className = 'avatar'; img.addEventListener('error', () => img.replaceWith(glyph), {once:true}); glyph.replaceWith(img); }
      const title = el('div'); title.append(el('h3', name(c.id)), el('span', `${status(activity)}${team?.lead === c.id ? ' · 队长' : ''} · ${c.engine || '现有引擎'}`, 'tag')); head.append(title); card.append(head);
      const task = work.find(t => ['running','pending','blocked'].includes(t.status));
      card.append(el('p', runningSession ? `编码会话：${runningSession.title}` : task ? `团队任务：${task.title}` : member ? '当前没有待执行任务' : '未加入所选团队'));
      if (runningSession && task) card.append(el('p', `团队任务：${task.title} · ${status(member?.activity || member?.state)}`));
      if (member?.progress) card.append(el('p', `团队进展：${member.progress}`));
      if (member?.error) card.append(el('p', member.error, 'error'));
      if (work.length) {
        const detail = el('details'); detail.append(el('summary', `实际任务与检查 (${work.length})`));
        for (const t of work) {
          detail.append(el('p', `${status(t.status)} · ${t.title}`));
          if (t.ownership) detail.append(el('small', `职责：${t.ownership}`));
          if (t.result) detail.append(el('p', t.result));
          if (t.checks?.length) detail.append(el('pre', JSON.stringify(t.checks, null, 2)));
        }
        card.append(detail);
      }
      if (sessions.length) { const button = el('button', '查看编码会话'); button.type = 'button'; button.onclick = () => selectSession(runningSession?.id || sessions[0].id); card.append(button); }
      return card;
    }));
  }
  function selectSession(id) { selected = id; pendingGit = null; $('diff').textContent = '尚未读取'; $('diff-meta').textContent = '读取最新差异后可以执行 Git 操作。'; renderSession(); $('session-title').scrollIntoView({block:'nearest'}); if (current()?.unread) void action('read',{id}).then(refresh).catch(error => notice(error.message,true)); }
  function renderSession() {
    if (!selected || !state.sessions.some(s => s.id === selected)) selected = state.sessions[0]?.id || null;
    const s = current();
    replace('sessions', [selected, state.sessions.map(s => [s.id,s.char,s.title,s.status,s.unread])], () => state.sessions.length ? state.sessions.map(s => {
      const button = el('button', s.title || '未命名任务', 'session-choice'); button.type = 'button'; button.setAttribute('aria-pressed',String(s.id === selected)); button.append(el('small', `${s.unread ? '● 未读 · ' : ''}${name(s.char)} · ${status(s.status)}`)); button.onclick = () => selectSession(s.id); return button;
    }) : [el('p','尚无编码会话。分配任务后会保存在这里。','muted')]);
    $('session-title').textContent = s ? `${name(s.char)} · ${s.title || '编码任务'}` : '选择一个任务';
    $('session-meta').textContent = s ? `${status(s.status)} · 主机工作目录：${s.dir || '准备中'}` : '';
    const loop = s?.loop;
    $('loop-progress').hidden = !loop;
    $('loop-progress').textContent = loop ? `持续执行：第 ${loop.iteration || 0}/${loop.maxIterations} 轮 · 最长 ${loop.maxMinutes} 分钟${loop.reason ? ` · ${loop.reason}` : ''}` : '';
    $('loop-checks').hidden = !loop?.checks?.length;
    replace('loop-checks',loop?.checks || [],() => (loop?.checks || []).slice(-8).map(check => el('p',`第 ${check.iteration} 轮验收：${check.status === 'passed' ? '通过' : check.status === 'failed' ? '未通过' : '未执行'}${Number.isInteger(check.exitCode) ? `（退出码 ${check.exitCode}）` : ''}${check.output ? ` · ${check.output.slice(0,500)}` : ''}`,'muted')));
    $('loop-resume').hidden = !(loop && s.status === 'paused');
    if (loop && s.status === 'paused' && $('loop-resume').dataset.session !== s.id) { $('loop-resume').dataset.session=s.id; $('resume-iterations').value=loop.maxIterations; $('resume-minutes').value=loop.maxMinutes; }
    $('session-error').textContent = s?.error || ''; $('session-error').hidden = !s?.error;
    $('stop').disabled = !busy(s) || !!$('stop').dataset.pending;
    $('resume').disabled = !s || busy(s) || !!$('resume').dataset.pending;
    $('diff-refresh').disabled = !s || !!$('diff-refresh').dataset.pending;
    document.querySelectorAll('[data-git]').forEach(b => { b.disabled = !s || busy(s) || !!b.dataset.pending; });
    const text = s ? (s.events || []).map(e => `[${e.type || 'log'}] ${e.text || (e.title ?? '')}`).join('\n') || '等待主机输出…' : '选择已有会话，或分配一个新任务。';
    if ($('logs').textContent !== text) { $('logs').textContent = text; if ($('follow').checked) $('logs').scrollTop = $('logs').scrollHeight; }
    const approvals = state.approvals.filter(a => a.sessionId === selected);
    replace('approvals', approvals, () => approvals.map(a => {
      const article = el('article',undefined,'approval'); article.append(el('h3',`等待审批 · ${a.title || a.kind || '工具调用'}`));
      article.append(el('p','请核对完整操作内容；本次允许只适用于这一条调用。'), el('pre', typeof a.details === 'string' ? a.details : JSON.stringify(a.details || {},null,2)));
      const buttons = el('div',undefined,'actions');
      for (const [allow,label] of [[false,'拒绝这次操作'],[true,'允许这一次']]) { const button = el('button', label, allow ? 'primary' : ''); button.onclick = () => perform(button, async () => { await action('approve',{id:a.id,allow}); notice(allow ? '已批准这一次操作。' : '已拒绝这一次操作。'); }); buttons.append(button); }
      article.append(buttons); return article;
    }));
  }
  function remoteLink(url) {
    $('remote-link').replaceChildren();
    if (!url) return;
    try { const u = new URL(url); if (!['https:','http:'].includes(u.protocol)) return; const a = el('a',u.href); a.href = u.href; a.target = '_blank'; a.rel = 'noopener noreferrer'; $('remote-link').append('设备连接地址：',a); } catch {}
  }
  function render() {
    state.characters ||= []; state.projects ||= []; state.sessions ||= []; state.approvals ||= [];
    for (const id of ['back','project-local','remote-local']) $(id).hidden = !state.local;
    options('character',state.characters.map(c => [c.id,`${name(c.id)} · ${c.engine || '现有引擎'}${c.supported === false ? '（暂不支持此审批模式）' : ''}`,c.supported === false]));
    options('project',state.projects.map(p => [p.id,p.name ? `${p.name} · ${p.dir}` : p.dir]));
    options('telegram-notify',[['','不发送'],...(state.notificationBridges || []).map(b=>[b.id,`Telegram · ${b.chatId}`])]);
    $('start-form').querySelector('button').disabled = !state.characters.some(c => c.supported !== false) || !state.projects.length || !!$('start-form').querySelector('button').dataset.pending;
    renderRoles(); renderSession();
    const remote = state.remote || {};
    $('remote-status').textContent = remote.error ? `远程入口异常：${remote.error}` : remote.connecting ? '正在创建远程地址…' : remote.enabled ? '远程入口已开启' : '远程入口已关闭';
    $('remote-start').disabled = !!remote.enabled || !!$('remote-start').dataset.pending;
    $('remote-stop').disabled = !remote.enabled || !!$('remote-stop').dataset.pending;
    remoteLink(remote.url);
    if (remote.code) showPair(remote);
    if (remote.warning) $('remote-status').textContent += ` · ${remote.warning}`;
    connectStream();
    replace('devices', remote.devices || [], () => (remote.devices || []).map(d => { const row = el('div',undefined,'device'); row.append(el('span',d.name || d.label || d.id)); const button = el('button','撤销设备'); button.onclick = () => perform(button,async () => { await action('revoke',{id:d.id}); notice('设备已撤销，不能再控制主机。'); }); row.append(button); return row; }));
  }
  async function refresh() {
    if (fetching) { refreshAgain = true; return; }
    fetching = true;
    try { state = await request('/api/control/state'); render(); clearConnectionNotice(); $('connection').textContent = !state.local && state.remote?.transport === 'poll' ? '已连接主机 · 每 5 秒更新' : '已连接主机'; }
    catch (error) { $('connection').textContent = '连接中断 · 自动重试'; notice(error.message,true,'connection'); }
    finally { fetching = false; if (refreshAgain) { refreshAgain = false; void refresh(); } }
  }
  function showPair(data) { $('pair-code').textContent = `${data.code || ''}${data.expires ? `\n有效期至 ${new Date(data.expires).toLocaleTimeString()}` : ''}`; }
  async function readDiff(id) {
    const result = await action('diff',{id});
    if (id === selected) { $('diff').textContent = `${result.diff || '当前无可显示的文本差异'}${result.omitted?.length ? `\n\n未预览文件（请在主机核对）：\n${result.omitted.join('\n')}` : ''}`; $('diff-meta').textContent = `版本：${result.version || '未知'}${result.branch ? ` · ${result.branch}` : ''}`; }
    return result;
  }
  $('team-select').onchange = () => { selectedTeam = $('team-select').value; renderRoles(); };
  $('loop-enabled').onchange = () => { $('loop-fields').hidden = !$('loop-enabled').checked; $('loop-check').required = $('loop-enabled').checked; };
  $('start-form').onsubmit = event => { event.preventDefault(); const button = event.submitter || $('start-form').querySelector('button'); const prompt = $('prompt').value.trim(); if (!prompt) return;
    void perform(button, async () => { const input={char:$('character').value,project:$('project').value,prompt}; if ($('loop-enabled').checked) input.loop=loopOptions(); if ($('telegram-notify').value) input.notifyBridgeId=$('telegram-notify').value; const result = await action('start',input); selected = result.session?.id || result.id || selected; if ($('prompt').value.trim() === prompt) $('prompt').value = ''; notice('任务已加入主机队列。需要审批时会显示在会话中。'); }); };
  $('project-form').onsubmit = event => { event.preventDefault(); void perform(event.submitter,async () => { await action('project_add',{dir:$('project-dir').value.trim()}); $('project-dir').value = ''; notice('项目已登记。'); }); };
  $('resume-form').onsubmit = event => { event.preventDefault(); if (!selected || busy(current())) return; const id = selected; void perform($('resume'),async () => { const input={id,prompt:$('resume-prompt').value.trim()}; if (!$('loop-resume').hidden) { const loop=current().loop; const rounds=Number($('resume-iterations').value),minutes=Number($('resume-minutes').value); if (rounds<loop.maxIterations||minutes<loop.maxMinutes) throw new Error('继续任务只能提高上限。'); const limits={}; if (rounds>loop.maxIterations) limits.maxIterations=rounds; if (minutes>loop.maxMinutes) limits.maxMinutes=minutes; if (Object.keys(limits).length) input.loop=limits; } await action('resume',input); $('resume-prompt').value = ''; notice('会话已排队继续。'); }); };
  $('stop').onclick = () => { if (selected) void perform($('stop'),async () => { await action('stop',{id:selected}); notice('已请求停止当前任务。'); }); };
  $('diff-refresh').onclick = () => { if (selected) void perform($('diff-refresh'),() => readDiff(selected)); };
  $('git-form').onsubmit = event => event.preventDefault();
  document.querySelectorAll('[data-git]').forEach(button => { button.onclick = () => { const s = current(); if (!s || busy(s)) return; void perform(button,async () => {
    const operation = button.dataset.git, message = $('commit-message').value.trim();
    if (operation === 'commit' && !message) throw new Error('请先填写提交说明。');
    const result = await readDiff(s.id);
    if (!result.version) throw new Error('主机没有返回差异版本，暂不能执行 Git 操作。');
    if (result.omitted?.length) throw new Error('差异包含无法预览的文件，请先在主机核对。');
    pendingGit = {id:s.id, operation, message, version:result.version, confirm:true};
    $('git-confirm-title').textContent = `确认 ${operation.toUpperCase()}`;
    $('git-confirm-detail').textContent = `角色：${name(s.char)}\n目录：${s.dir}\n版本：${result.version}${operation === 'commit' ? `\n提交说明：${message}` : ''}${operation === 'push' ? '\n这将把提交发送到该项目配置的远程仓库。' : ''}`;
    $('git-confirm-diff').textContent = result.diff || '当前无未提交差异。'; $('git-confirm').returnValue = 'cancel'; $('git-confirm').showModal();
  }); }; });
  $('git-confirm').addEventListener('close',() => { const approved = $('git-confirm').returnValue === 'confirm', command = pendingGit; pendingGit = null; if (approved && command) void perform(null,async () => { await action('git',command); notice(`${command.operation.toUpperCase()} 已执行。`); await readDiff(command.id); }); });
  $('pair').onclick = () => void perform($('pair'),async () => { showPair(await action('pair')); notice('请只在自己的设备上输入配对码。'); });
  $('remote-start').onclick = () => void perform($('remote-start'),async () => { const result = await action('remote_start',{tunnel:true}); remoteLink(result.url); notice('已请求开启远程入口；地址准备好后会出现在下方。'); });
  $('remote-stop').onclick = () => void perform($('remote-stop'),async () => { await action('remote_stop'); $('pair-code').textContent = ''; notice('远程入口已关闭。'); });
  function connectStream() {
    if (!state.local && state.remote?.transport === 'poll') {
      stream?.close(); stream = null; return;
    }
    if (stream) return;
    stream = new EventSource('/api/control/events');
    stream.addEventListener('state', event => {
      try { const next = JSON.parse(event.data); if (Array.isArray(next.characters)) { state = next; render(); clearConnectionNotice(); return; } } catch {}
      void refresh();
    });
    stream.addEventListener('event', () => void refresh());
    stream.onopen = () => { clearConnectionNotice(); $('connection').textContent = '实时连接主机'; void refresh(); };
    stream.onerror = () => { $('connection').textContent = '实时连接重试中 · 定期刷新备用'; };
  }
  void refresh();
  // Quick Tunnels do not support SSE; authenticated polling uses the same bounded state.
  const poll = setInterval(() => { if (!document.hidden) void refresh(); }, 5000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  window.addEventListener('pagehide', () => { stream?.close(); clearInterval(poll); }, {once:true});
})();
