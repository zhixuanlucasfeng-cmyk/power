// Dedicated control-panel turns: never reuse the autonomous chat adapter's flags.
// Protocols: Codex app-server v2; Claude Code stream-json control messages.
import { spawn } from 'node:child_process';
import { readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const CLAUDE_TOOLS = ['Read', 'Glob', 'Grep', 'Bash', 'Write', 'Edit', 'NotebookEdit'];
const CLAUDE_WRITES = ['Bash', 'Write', 'Edit', 'NotebookEdit'];
const CODEX_FEATURES_OFF = ['apps', 'connectors', 'plugins', 'plugin_hooks', 'hooks', 'codex_hooks', 'multi_agent', 'collab', 'computer_use', 'browser_use', 'js_repl', 'code_mode', 'code_mode_host', 'request_permissions', 'request_permissions_tool', 'image_generation', 'shell_snapshot', 'shell_snapshot_v2', 'shell_zsh_fork', 'unified_exec_zsh_fork'];
const CODEX_CHAT_FEATURES_OFF = ['shell_tool', 'unified_exec', 'multi_agent_v2', 'goals', 'memories', 'skill_search', 'tool_search'];
const CODEX_CHAT_ITEMS = new Set(['userMessage', 'agentMessage', 'reasoning']);
const cut = value => String(value ?? '').slice(0, 16000);

export function startControlHarness({ engine, bin, dir, prompt, system, model, session, mode = 'control', environment, onEvent = () => {}, onApproval = async () => false }) {
  let proc, settled = false, ending = false, endError = null, currentSession = session || null;
  let stderr = '', stdout = '', nextId = 0, turnStarted = false, textBytes = 0, chatInitialized = false;
  const chat = mode === 'chat';
  let resolveDone, killTimer, handshakeTimer;
  const pending = new Map(), seen = new Set(), items = new Map();
  const done = new Promise(r => { resolveDone = r; });
  const emit = event => { if (!settled) { try { onEvent(event); } catch {} } };
  function finish(error) {
    if (settled) return;
    settled = true; clearTimeout(handshakeTimer); clearTimeout(killTimer);
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(new Error(error || 'Agent 已结束')); }
    pending.clear(); resolveDone({ session: chat ? null : currentSession, error: error || null });
  }
  function groupAlive() {
    if (!proc?.pid) return false;
    try { process.kill(-proc.pid, 0); return true; }
    catch (error) { return error.code !== 'ESRCH'; }
  }
  function reapGroup(force = false) {
    if (settled) return;
    if (!groupAlive()) return finish(endError);
    // The detached child's PID is its dedicated process-group ID. Keep that group
    // alive in our lifecycle until every descendant has exited, even if the CLI
    // leader closes its pipes first. Never signal unrelated processes by name.
    if (force) { try { process.kill(-proc.pid, 'SIGKILL'); } catch {} }
    killTimer = setTimeout(() => reapGroup(true), force ? 25 : 1500);
  }
  function terminate(error = null) {
    if (ending || settled) return;
    ending = true; endError = error;
    clearTimeout(handshakeTimer);
    if (!proc?.pid) return finish(error);
    if (process.platform !== 'win32') {
      try { process.kill(-proc.pid, 'SIGTERM'); } catch {}
      reapGroup();
      return;
    }
    // taskkill completion, rather than the CLI's close event, is the tree barrier.
    const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', failure => finish(`无法停止 Agent 进程树：${cut(failure.message)}`));
    killer.on('close', code => finish(code === 0 ? endError : `停止 Agent 进程树失败 (${code})`));
  }
  function write(value) {
    if (ending || settled || !proc?.stdin.writable) return;
    proc.stdin.write(JSON.stringify(value) + '\n');
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Agent 协议超时：${method}`)); }, 30000);
      pending.set(id, { resolve, reject, timer }); write({ id, method, params });
    });
  }
  async function approval(id, kind, title, details) {
    if (seen.has(id)) throw new Error('重复审批请求，已停止以避免重放');
    if (typeof details !== 'string' || details.length > 60000) {
      emit({ type: 'status', text: '审批内容超过 60000 字符，已拒绝；请拆分操作' });
      throw new Error('审批内容过长，无法完整展示，操作已拒绝');
    }
    seen.add(id); emit({ type: 'status', text: '等待人工审批' });
    let allow = false;
    try { allow = await onApproval({ kind, title, details }) === true; }
    catch (error) { emit({ type: 'log', text: `审批失败：${cut(error.message)}` }); }
    if (ending || settled) return null;
    if (!allow) endError = '人工审批已拒绝；任务未完成';
    emit({ type: 'status', text: allow ? '审批通过，继续执行' : '审批已拒绝' });
    return allow;
  }
  function textOutput(value) {
    if (!chat) { emit({ type: 'text', text: cut(value) }); return; }
    if (!chatInitialized) { terminate('纯聊天未确认空工具集，已停止'); return; }
    if (typeof value !== 'string') { terminate('纯聊天返回了无效文本'); return; }
    const bytes = Buffer.byteLength(value, 'utf8');
    if (textBytes + bytes > 65536) { terminate('纯聊天输出超过 64KiB，已停止；请缩短请求'); return; }
    textBytes += bytes;
    emit({ type: 'text', text: value });
  }
  async function claude(ev) {
    // Reject synchronously: a malicious/unsupported tool event and result can
    // share one stdout chunk; an async rejection must not lose to that result.
    if (chat) {
      const content = ev.message?.content;
      if (content !== undefined && !Array.isArray(content)) { terminate('纯聊天返回了无效消息结构'); return; }
      const blockType = ev.event?.content_block?.type;
      if (ev.type === 'control_request' || ev.type === 'tool_use' || ev.type === 'tool_result' ||
        (content || []).some(b => typeof b?.type === 'string' && b.type.includes('tool')) ||
        (typeof blockType === 'string' && blockType.includes('tool'))) {
        terminate('纯聊天模式禁止所有工具请求'); return;
      }
      if (ev.type === 'control_response' && ev.response?.subtype === 'error') {
        terminate(cut(ev.response.error || '纯聊天协议错误')); return;
      }
    }
    if (ev.type === 'control_request') {
      const r = ev.request;
      if (r?.subtype !== 'can_use_tool' || !CLAUDE_TOOLS.includes(r.tool_name) || !r.input || typeof r.input !== 'object') throw new Error('不支持的 Claude 审批请求，已拒绝');
      const allow = await approval(ev.request_id, 'tool', `Claude · ${r.tool_name}`, JSON.stringify(r.input, null, 2));
      if (allow === null) return;
      write({ type: 'control_response', response: { subtype: 'success', request_id: ev.request_id, response: allow ? { behavior: 'allow', updatedInput: r.input } : { behavior: 'deny', message: '用户拒绝本次操作', interrupt: true } } });
      if (!allow) terminate(endError);
    } else if (ev.type === 'system' && ev.subtype === 'init') {
      if (chat && (!Array.isArray(ev.tools) || ev.tools.length || (ev.mcp_servers || []).length)) {
        terminate('纯聊天未确认空工具集，已停止'); return;
      }
      if (chat) chatInitialized = true;
      currentSession = chat ? null : ev.session_id || currentSession;
      if (!chat) emit({ type: 'session', session: currentSession, text: '会话已建立' });
      clearTimeout(handshakeTimer);
      if ((ev.mcp_servers || []).some(s => s.status === 'connected')) throw new Error('检测到外部 MCP，严格审批模式已停止');
    } else if (ev.type === 'assistant') {
      for (const b of ev.message?.content || []) {
        if (ending) break;
        if (b.type === 'text') textOutput(b.text);
        else if (b.type === 'tool_use') emit({ type: 'tool', text: b.name, details: cut(JSON.stringify(b.input)), id: b.id });
      }
    } else if (ev.type === 'user') {
      for (const b of ev.message?.content || []) if (b.type === 'tool_result') emit({ type: 'log', text: cut(typeof b.content === 'string' ? b.content : JSON.stringify(b.content)), error: !!b.is_error });
    } else if (ev.type === 'result') {
      currentSession = chat ? null : ev.session_id || currentSession;
      const failure = ev.is_error || ev.subtype !== 'success';
      if (chat && !failure && !textBytes && typeof ev.result === 'string') textOutput(ev.result);
      terminate(endError || (failure ? cut(ev.result || ev.errors?.join('\n') || ev.subtype || 'Claude 未成功完成') : chat && !textBytes ? 'Agent 未返回聊天文本' : null));
    } else if (ev.type === 'control_response' && ev.response?.subtype === 'error') throw new Error(cut(ev.response.error));
  }
  async function codex(ev) {
    if (ev.id !== undefined && !ev.method) {
      const req = pending.get(ev.id); if (!req) return;
      pending.delete(ev.id); clearTimeout(req.timer);
      ev.error ? req.reject(new Error(cut(ev.error.message || JSON.stringify(ev.error)))) : req.resolve(ev.result);
      return;
    }
    const p = ev.params || {};
    if (ev.id !== undefined) {
      if (chat) return terminate('纯聊天模式禁止所有工具请求');
      const edit = ev.method === 'item/fileChange/requestApproval';
      const command = ev.method === 'item/commandExecution/requestApproval';
      // Turn/session-wide grants and unknown tool protocols cannot weaken this gate.
      if ((!edit && !command) || p.threadId !== currentSession || p.grantRoot || p.networkApprovalContext) throw new Error(`不支持的 Codex 审批请求：${ev.method}`);
      const detail = command ? JSON.stringify({ command: p.command, cwd: p.cwd, reason: p.reason }, null, 2) : JSON.stringify(items.get(p.itemId) || p, null, 2);
      if (command && !p.command) throw new Error('命令审批缺少完整命令');
      if (edit && !items.has(p.itemId)) throw new Error('修改审批缺少补丁预览');
      const allow = await approval(ev.id, edit ? 'edit' : 'command', edit ? 'Codex · 修改文件' : 'Codex · 执行命令', detail);
      if (allow === null) return;
      write({ id: ev.id, result: { decision: allow ? 'accept' : 'decline' } });
      if (!allow) terminate(endError);
      return;
    }
    if (p.threadId && currentSession && p.threadId !== currentSession) return;
    if (chat && ['item/started', 'item/completed'].includes(ev.method) && !CODEX_CHAT_ITEMS.has(p.item?.type)) {
      return terminate('纯聊天模式禁止工具或工作区操作');
    }
    if (ev.method === 'item/started') {
      const item = p.item || {}; items.set(item.id, item);
      if (['fileChange', 'commandExecution'].includes(item.type)) emit({ type: 'tool', text: item.command || item.type, details: cut(JSON.stringify(item)), id: item.id });
      else if (['mcpToolCall', 'dynamicToolCall'].includes(item.type)) throw new Error('严格审批模式不允许外部工具');
    } else if (ev.method === 'item/agentMessage/delta') {
      if (chat) textOutput(p.delta);
      else emit({ type: 'text', text: cut(p.delta) });
    } else if (chat && ev.method === 'item/completed' && p.item?.type === 'agentMessage' && !textBytes) textOutput(p.item.text);
    else if (ev.method === 'item/commandExecution/outputDelta') emit({ type: 'log', text: cut(p.delta) });
    else if (ev.method === 'turn/completed') {
      if (!turnStarted) throw new Error('收到未知回合完成事件');
      terminate(endError || (p.turn?.status !== 'completed' ? cut(p.turn?.error?.message || `Codex 回合状态：${p.turn?.status}`) : chat && !textBytes ? 'Agent 未返回聊天文本' : null));
    } else if (ev.method === 'error' && !p.willRetry) throw new Error(cut(p.error?.message || p.message || 'Codex 执行失败'));
  }
  async function startCodex() {
    await request('initialize', { clientInfo: { name: 'power_control', title: 'Power Control', version: '1.0.0' }, ...(chat ? {capabilities:{experimentalApi:true}} : {}) });
    write({ method: 'initialized', params: {} });
    const requirements = await request('configRequirements/read', {});
    if (!requirements || requirements.requirements !== null) throw new Error('Codex 启用了受管理策略，无法验证所有预授权规则；严格审批已停止');
    const cfg = await request('config/read', { cwd: dir, includeLayers: true });
    if (!cfg?.config || !Array.isArray(cfg.layers) || !cfg.layers.some(l => l.name?.type === 'user' && typeof l.name.file === 'string')) throw new Error('Codex 未返回可验证的配置');
    // Saved execpolicy allow rules can bypass even a read-only sandbox. Never silently
    // import these into the strict control channel; users can keep using normal chat.
    if (!chat) {
      const roots = new Set();
      for (const layer of cfg.layers) {
        if (typeof layer.name?.dotCodexFolder === 'string') roots.add(layer.name.dotCodexFolder);
        const file = layer.name?.file || layer.name?.path;
        if (typeof file === 'string') roots.add(dirname(file));
        const rules = layer.config?.rules;
        if (rules && Object.keys(rules).length) throw new Error('Codex 存在预授权规则，无法保证逐次审批；请使用 Claude 控制任务');
      }
      for (let p = resolve(dir);; p = dirname(p)) { roots.add(join(p, '.codex')); if (dirname(p) === p) break; }
      for (const root of roots) {
        let files;
        try { files = await readdir(join(root, 'rules')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; continue; }
        if (files.some(f => f.endsWith('.rules'))) throw new Error('Codex 检测到已有命令预授权规则，已停止以保证逐次审批；可选 Claude');
      }
    }
    const config = {};
    if (chat) {
      config.features = Object.fromEntries([...CODEX_FEATURES_OFF, ...CODEX_CHAT_FEATURES_OFF].map(name => [name, false]));
      config.web_search = 'disabled';
      config.project_doc_max_bytes = 0;
      config.mcp_servers = Object.fromEntries(Object.entries(cfg.config.mcp_servers || {}).map(([name, server]) =>
        [name, { ...(server.command ? {command:server.command} : {url:server.url}), enabled:false }]));
      config.plugins = Object.fromEntries(Object.keys(cfg.config.plugins || {}).map(name => [name, {enabled:false}]));
    } else {
      for (const name of CODEX_FEATURES_OFF) config[`features.${name}`] = false;
      for (const name of Object.keys(cfg.config.mcp_servers || {})) config[`mcp_servers.${JSON.stringify(name)}.enabled`] = false;
      for (const name of Object.keys(cfg.config.plugins || {})) config[`plugins.${JSON.stringify(name)}.enabled`] = false;
    }
    const approvalPolicy = chat ? 'never' : 'on-request';
    const thread = await request(session ? 'thread/resume' : 'thread/start', {
      ...(session ? { threadId: session } : {}), cwd: dir, approvalPolicy, approvalsReviewer: 'user', sandbox: 'read-only', config,
      ...(chat ? {ephemeral:true,environments:[],dynamicTools:[],runtimeWorkspaceRoots:[],selectedCapabilityRoots:[]} : {}),
      ...(system ? { developerInstructions: system } : {}), ...(model ? { model } : {})
    });
    if (thread?.approvalPolicy !== approvalPolicy || thread?.approvalsReviewer !== 'user' || thread?.sandbox?.type !== 'readOnly' || thread.sandbox.networkAccess === true) throw new Error('Codex 未启用要求的只读沙箱与审批策略，已停止');
    if (!thread.cwd || await realpath(thread.cwd) !== await realpath(dir) || !thread.thread?.id) throw new Error('Codex 工作目录或会话不匹配');
    if (chat) {
      const codexHome = resolve(environment?.CODEX_HOME || join(homedir(), '.codex'));
      const globalInstructions = path => typeof path === 'string' && dirname(path) === codexHome && ['AGENTS.md', 'AGENTS.override.md'].includes(basename(path));
      if (thread.thread.ephemeral !== true || !Array.isArray(thread.runtimeWorkspaceRoots) || thread.runtimeWorkspaceRoots.length ||
          !Array.isArray(thread.instructionSources) || !thread.instructionSources.every(globalInstructions)) {
        throw new Error('Codex 无法确认群聊会话是临时会话且没有项目工作区，已停止');
      }
    }
    if (chat) chatInitialized = true;
    currentSession = thread.thread.id;
    if (!chat) emit({ type: 'session', session: currentSession, text: '会话已建立' });
    clearTimeout(handshakeTimer); turnStarted = true;
    await request('turn/start', { threadId: currentSession, cwd: dir, input: [{ type: 'text', text: prompt }], approvalPolicy, approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly', networkAccess: false }, ...(chat ? {environments:[]} : {}) });
  }
  queueMicrotask(() => {
    if (ending || settled) return;
    try {
      if (!['control', 'chat'].includes(mode)) throw new Error('不支持的 Agent 模式');
      if (chat && session) throw new Error('纯聊天不能恢复编码会话；请由调用方提供聊天上下文');
      if (!['claude', 'codex'].includes(engine) || typeof bin !== 'string' || !bin || !dir || typeof prompt !== 'string' || !prompt.trim()) throw new Error('严格审批控制台仅支持已安装的 Claude Code / Codex');
      const args = engine === 'claude' ? ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--restricted', '--safe-mode', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-chrome', '--disable-slash-commands', '--setting-sources', '', '--permission-mode', 'manual', '--permission-prompts', 'host', '--permission-prompt-tool', 'stdio', '--tools', chat ? '' : CLAUDE_TOOLS.join(','), '--settings', JSON.stringify({ permissions: { ask: CLAUDE_WRITES, allow: [], deny: [] }, disableAllHooks: true, enabledPlugins: {}, ...(chat ? { autoMemoryEnabled: false } : {}) }), ...(chat ? ['--no-session-persistence'] : []), ...(session ? ['--resume', session] : []), ...(system ? [chat ? '--system-prompt' : '--append-system-prompt', system] : []), ...(model ? ['--model', model] : [])]
        : ['app-server', '--stdio', ...CODEX_FEATURES_OFF.flatMap(n => ['-c', `features.${n}=false`]), '-c', 'approval_policy="on-request"', '-c', 'approvals_reviewer="user"', '-c', 'sandbox_mode="read-only"'];
      const env = { ...(environment ?? process.env) }; delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
      if (chat) env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
      proc = spawn(bin, args, { cwd: dir, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
      proc.once('spawn', () => emit({ type: 'runner', pid: proc.pid, text: '主机进程已启动' }));
      proc.on('error', error => finish(cut(error.message)));
      proc.stdin.on('error', error => { if (!ending) terminate(cut(error.message)); });
      proc.on('close', (code, signal) => {
        if (!ending) terminate(`Agent 意外退出 (${code ?? signal})：${stderr.slice(-1200)}`);
        else if (process.platform !== 'win32' && !groupAlive()) finish(endError);
      });
      proc.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-16000); emit({ type: 'log', text: cut(chunk.toString()) }); });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', chunk => {
        stdout += chunk;
        if (stdout.length > 2 * 1024 * 1024) return terminate('Agent 协议消息过大');
        let pos;
        while (!ending && (pos = stdout.indexOf('\n')) >= 0) {
          const line = stdout.slice(0, pos); stdout = stdout.slice(pos + 1); if (!line.trim()) continue;
          try { const ev = JSON.parse(line); Promise.resolve(engine === 'claude' ? claude(ev) : codex(ev)).catch(e => terminate(cut(e.message))); }
          catch { terminate('Agent 返回无效 JSON 协议'); }
        }
      });
      handshakeTimer = setTimeout(() => terminate('Agent 启动握手超时'), 45000);
      emit({ type: 'status', text: chat ? '主机启动纯聊天，所有工具已禁用' : '主机启动 Agent，写操作须逐次人工审批' });
      if (engine === 'claude') write({ type: 'user', message: { role: 'user', content: prompt } });
      else startCodex().catch(error => terminate(cut(error.message)));
    } catch (error) { terminate(cut(error.message)); }
  });
  return { done, stop: () => terminate('任务已停止') };
}
