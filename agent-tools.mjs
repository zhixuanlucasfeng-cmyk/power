import { randomUUID } from 'node:crypto';
import { copyFileSync, realpathSync, statSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { parseTool } from './power-tools.mjs';
import { scopedFile } from './artifacts.mjs';
import { cleanJunk, findFiles, openFile, systemCheck, tidyFolder } from './pc-tools.mjs';

export function createAgentTools({ browser, home, uploads, scheduler, emit, notify, confirm, integrations, artifacts, image, review, jobs, characters, content, deployments, task, browserPreviews, resumeInput, teams, skillLibrary, projectInventory }) {
  const sessions = new Map(), questions = new Map();
  const text = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  const publicQuestion = ({ resolve, timer, session, key, ...q }) => q;
  const pendingFile=join(home,'pending-logins.json');
  const persist=()=>{writeFileSync(pendingFile+'.tmp',JSON.stringify([...questions.values()].filter(q=>q.kind==='login').map(publicQuestion)),{mode:0o600});renameSync(pendingFile+'.tmp',pendingFile);};
  try { for(const q of JSON.parse(readFileSync(pendingFile,'utf8')))if(q.kind==='login')questions.set(q.id,{...q,suspended:true}); } catch {}
  function suspend(q){
    clearTimeout(q.timer);
    if(q.session){q.session.waited+=Date.now()-q.session.waitSince;q.session.waitSince=0;q.session.loginPending=true;}
    q.resolve?.({pending:true,message:'等待用户完成登录或验证码。停止本轮，不要提交交付或重复发帖；Power 会在用户回答后继续。'});
    q.session=null;delete q.resolve;delete q.timer;q.suspended=true;persist();
  }
  function finish(q, answer) {
    if (!questions.delete(q.id)) return false;
    clearTimeout(q.timer);
    if (q.key) q.session.answers.set(q.key, answer);
    if(q.session){q.session.waited += Date.now() - q.session.waitSince;q.session.waitSince = 0;}
    if(q.kind==='login')persist();
    emit(q.thread, { t: 'input_done', id: q.id, ...answer });
    if(q.session&&q.kind==='login'&&!answer.cancelled&&browser.resume){
      Promise.resolve(browser.resume(q.session.token)).then(()=>q.resolve(answer),error=>q.resolve({cancelled:true,reason:error.message}));
    }else q.resolve?.(answer);
    return true;
  }
  return {
    start({ thread, char, dir, parent, jobId, teamInfo, loginOnly=false }) {
      const token = randomUUID();
      const s = { token, thread, char, dir, parent, jobId, teamInfo, loginOnly, answers: new Map(), waited: 0, waitSince: 0, controller: new AbortController() };
      sessions.set(token, s);
      return { token, waiting: () => !!s.waitSince,
        waitedMs: () => s.waited + (s.waitSince ? Date.now() - s.waitSince : 0),
        close: ({preserveLogin=false}={}) => {
          sessions.delete(token);
          for (const q of questions.values()) if (q.session === s) {
            if(preserveLogin&&q.kind==='login'&&!s.controller.signal.aborted)suspend(q);
            else finish(q, { cancelled: true, reason: 'Task stopped or finished' });
          }
          s.controller.abort();
          browser.release(token);
        },
      };
    },
    listQuestions: () => [...questions.values()].map(publicQuestion),
    completeQuestion: (id,answer) => {const q=questions.get(id);return q?finish(q,answer):false;},
    async answer(id, body) {
      const q = questions.get(id);
      if (!q) throw new Error('问题已处理或已超时');
      const answer = String(body.answer ?? '').trim().slice(0, 4000);
      if (!body.cancelled && !answer) throw new Error('请填写回答或选择一个选项');
      if(q.suspended&&!body.cancelled){q.answer=answer;persist();await resumeInput?.(publicQuestion(q));return true;}
      return finish(q, body.cancelled ? { cancelled: true } : { cancelled: false, answer });
    },
    async call(token, name, input) {
      const s = sessions.get(token);
      if (!s) throw Object.assign(new Error('Power tool session expired or missing'), { status: 401 });
      const args = parseTool(name, input);
      if(s.teamInfo)teams.authorize(s.teamInfo,name);
      if(name==='team'){if(!s.teamInfo)throw Error('请先从工作台创建团队');return text(teams.action(s.teamInfo.teamId,s.teamInfo.memberId,args));}
      if(s.loginPending)throw Error('登录等待已保存；请结束本轮，用户回答后 Power 会继续。');
      if (name === 'project_inventory') {
        if (!s.teamInfo || !projectInventory) throw Error('项目盘点仅在已授权的团队工作会话中可用');
        return text(projectInventory(teams.get(s.teamInfo.teamId).projectDirs));
      }
      if (name === 'skill_library') {
        if (!skillLibrary) throw Error('共享技能库未启用');
        return text(args.name ? skillLibrary.read(args.name) : skillLibrary.list());
      }
      if(name==='task_result'){
        if(!task)throw Error('任务流程未启用');
        return text(await task(s,args));
      }
      if(name==='deployments'){
        if(!deployments)throw Error('部署模块未启用');
        if(args.action==='list')return text(deployments.list());
        if(args.action==='status')return text(await deployments.status(args.id));
        if(args.action==='logs')return text(await deployments.logs(args.id,args.releaseId,args.kind));
        if(args.action==='import')return text(await deployments.importProject(args.repository?{repository:args.repository}:{dir:s.dir}));
        const p=deployments.list().find(p=>p.id===args.id);if(!p)throw Error('找不到项目');
        if(s.waitSince)throw Error('已有一个问题等待用户回答');
        const prepared=await deployments.prepare(p.id),target=args.action==='rollback'?p.releases.find(r=>r.id===args.releaseId):null;
        if(args.action==='rollback'&&!target)throw Error('找不到回滚版本');
        s.waitSince=Date.now();let approved;
        try{approved=await confirm({thread:s.thread,platform:'Power 本机部署',recipient:p.name,text:`操作：${args.action}\n目标：本机 Docker（仅 127.0.0.1）\n提交：${target?.commit||prepared.commit}\n构建方式：${target?.config?.mode||prepared.config.mode}\n应用回滚不恢复数据库或容器可写数据。`},s.controller.signal);}
        finally{s.waited+=Date.now()-s.waitSince;s.waitSince=0;}
        s.controller.signal.throwIfAborted();if(!approved)return text({cancelled:true});
        if(args.action==='stop')return text(await deployments.stop(p.id));
        const input={requestId:args.requestId||randomUUID(),version:prepared.version,commit:prepared.commit};
        return text(args.action==='rollback'?await deployments.rollback(p.id,args.releaseId,input):await deployments.deploy(p.id,input));
      }
      if (name === 'content') {
        if (!content) throw new Error('内容工作台未启用');
        if (args.action === 'list') return text(content.list());
        if (args.action === 'create') return text(content.create(args.title));
        if (args.action === 'select') return text(content.select(args.id));
        const item = args.id ? content.detail(args.id) : content.current();
        if (args.action === 'current' || args.action === 'read') return text(item ? {...item,script:item.script.slice(0,50000),subtitles:item.subtitles.slice(0,50000),article:item.article.slice(0,50000)} : null);
        if (!item) throw new Error('先在「内容」Tab 选择一条内容');
        if (args.action === 'write') return text(content.write(item.id,args.field,args.text));
        if (args.action === 'attach_cover') return text(content.attach(item.id,scopedFile(args.source,[s.dir,uploads,join(home,'generated-images')],25e6),'cover'));
        if (args.action === 'transcribe') return text(content.transcribe(item.id));
        if (args.action === 'sync') {
          const approved=await confirm({thread:s.thread,platform:'内容同步',recipient:item.title,text:`将 ${item.dir} 交给已配置的本地同步脚本。脚本可能发布到外部平台。`},s.controller.signal);
          return text(approved?content.sync(item.id):{cancelled:true});
        }
      }
      if (name === 'connector') {
        if (args.action === 'list') return text(integrations.list().map(({id,name,type,status,enabled})=>({id,name,type,status,enabled})));
        if (!args.id) throw new Error('请指定连接器 id');
        const catalog = await integrations.tools(args.id);
        if (args.action === 'tools') return text(catalog);
        const tool = catalog.find((t) => t.name === args.tool);
        if (!tool) throw new Error('未知连接器工具，请先读取 tools');
        if (tool.annotations?.readOnlyHint !== true) {
          if (s.waitSince) throw new Error('当前已有问题等待回答');
          s.waitSince = Date.now();
          try {
            const approved = await confirm({ thread:s.thread, platform:integrations.list().find(c=>c.id===args.id)?.name || args.id, recipient:args.tool, text:JSON.stringify(args.args || {},null,2) },s.controller.signal);
            if (!approved) return text({cancelled:true});
          } finally { s.waited += Date.now()-s.waitSince;s.waitSince=0; }
        }
        return integrations.call(args.id,args.tool,args.args,s.controller.signal);
      }
      if (name === 'generate_image') {
        const source = args.source ? scopedFile(args.source,[s.dir,uploads,join(home,'generated-images')],20e6) : undefined;
        const result = await image({prompt:args.prompt,source,signal:s.controller.signal});
        s.controller.signal.throwIfAborted();
        const artifact = artifacts.add(result.path,args.title || '生成图片');
        emit(s.thread,{t:'artifact',...artifact}); return text(artifact);
      }
      if (name === 'review_workspace') {
        if (args.action === 'snapshot') return text(await review.snapshot(s.dir,args.base));
        if (args.action === 'comment') return text(await review.comment(s.dir,args));
        if (args.action === 'resolve') return text(await review.resolve(s.dir,args.id,args.resolved));
        return text(await review.attach(s.dir,args.url));
      }
      if (name === 'workspace') {
        if(!s.jobId)throw new Error('仅 Docker 后台任务可以使用此工具；请在工作台创建 Docker 任务');
        return text(await jobs.workspace(s.jobId,args.action,{...args,signal:s.controller.signal},s.thread));
      }
      if (name === 'parallel_tasks') {
        if (args.action === 'agents') return text(characters());
        if (args.action === 'start') {
          if (s.parent) throw new Error('子任务不能继续创建子任务');
          const allowed = new Set(characters().map(c=>c.id));
          if (!args.tasks?.length || args.tasks.some(t=>!allowed.has(t.char || s.char))) throw new Error('请选择已安装的 Agent 角色');
          return text(await jobs.start({parent:s.thread,dir:s.dir,char:s.char,tasks:args.tasks,isolate:args.isolate,environment:args.environment}));
        }
        if (args.action === 'wait') {
          if(s.waitSince) throw new Error('当前已有等待中的操作');
          s.waitSince=Date.now();
          try { return text(await jobs.wait(s.thread,s.controller.signal,args.seconds)); }
          finally {s.waited+=Date.now()-s.waitSince;s.waitSince=0;}
        }
        if (args.action === 'resume') return text(await jobs.resume(args.id,s.thread));
        if (args.action === 'cancel') return text(jobs.cancel(args.id,s.thread));
        return text(jobs.list(s.thread));
      }
      if (name === 'confirm_send') {
        if (s.waitSince) throw new Error('已有一个问题等待用户回答');
        s.waitSince = Date.now();
        try { return text(await confirm({ ...args, thread: s.thread }, s.controller.signal) ? 'APPROVED' : 'DENIED'); }
        finally { s.waited += Date.now() - s.waitSince; s.waitSince = 0; }
      }
      if (name === 'browser') {
        if (s.waitSince) throw new Error('等待用户操作时，浏览器已交给用户。请等用户回答后再操作。');
        if(args.action==='open_local'){
          if(!browserPreviews)throw Error('本地网页预览未启用');
          const preview=await browserPreviews.open(args.args?.path,[s.dir,uploads,join(home,'generated-images'),join(home,'browser-output')]);
          const result=await browser.openLocal(token,preview);
          if(!result.isError){emit(s.thread,{t:'browser',url:preview.url});}
          return {content:[{type:'text',text:JSON.stringify(preview)},...(result.content||[])],isError:!!result.isError};
        }
        const result = await browser.call(token, args.action, args.args, s.controller.signal);
        if(args.action==='assert'&&task){const evidence=JSON.parse(result.content[0].text);await task(s,{action:'browser_check',evidence,preview:evidence.preview});}
        if(!result.isError&&['show','browser_navigate','browser_tabs'].includes(args.action))emit(s.thread,{t:'browser'});
        return args.action === 'tools' ? text(result) : result;
      }
      if (name === 'request_user_input') {
        if(s.loginOnly&&args.kind!=='login')return text({cancelled:true,reason:'本定时任务已获持续授权，只能为登录或验证码请求用户操作。请自主处理常规问题；无法继续则记录具体原因，不能伪造成功。'});
        const key = args.kind === 'question' ? JSON.stringify([args.question.normalize().trim().replace(/\s+/g, ' '), args.options ?? []]) : null;
        if (key && s.answers.has(key)) return text(s.answers.get(key));
        if (s.waitSince) throw new Error('当前对话已有一个问题等待回答');
        s.waitSince = Date.now();
        try {
          if (args.kind === 'login') {
            const shown = await browser.call(token, 'show');
            if (shown.isError) { s.waited += Date.now() - s.waitSince; s.waitSince = 0; return shown; }
            await browser.handoff?.(token);emit(s.thread,{t:'browser'});
          }
          if (s.controller.signal.aborted) throw new Error('Task stopped');
        } catch (e) { s.waited += Date.now() - s.waitSince; s.waitSince = 0; throw e; }
        return text(await new Promise((resolve) => {
          const q = { id: randomUUID(), thread: s.thread, question: args.question, kind: args.kind, key,
            options: args.options ?? (args.kind === 'login' ? ['已完成，继续'] : []), at: new Date().toISOString(), session: s, resolve };
          q.timer = setTimeout(() => q.kind==='login'?suspend(q):finish(q, { cancelled: true, reason: '15 minute timeout' }), 15 * 60000);
          questions.set(q.id, q);
          if(q.kind==='login')persist();
          emit(s.thread, { t: 'input_request', ...publicQuestion(q) });
          notify('Power 等你操作', args.question, s.thread);
        }));
      }
      if (name === 'update_plan') {
        if (args.steps.filter((x) => x.status === 'in_progress').length > 1) throw new Error('一次只能有一个进行中的步骤');
        emit(s.thread, { t: 'plan', steps: args.steps });
        return text({ saved: true });
      }
      if (name === 'show_artifact') {
        if (!isAbsolute(args.path)) throw new Error('请提供文件的绝对路径');
        const file = realpathSync(args.path);
        const allowed = [s.dir, uploads, join(home, 'browser-output'), join(home,'generated-images')].some((root) => {
          try { const rel = relative(realpathSync(root), file); return rel && !rel.startsWith('..' + '/') && rel !== '..' && !isAbsolute(rel); } catch { return false; }
        });
        if (!allowed) throw new Error('文件必须位于当前项目、上传目录或浏览器输出目录');
        const info = statSync(file);
        if (!info.isFile() || info.size > 25e6) throw new Error('只能展示不超过 25MB 的文件');
        if (artifacts) { const artifact=artifacts.add(file,args.title);emit(s.thread,{t:'artifact',...artifact});return text(artifact); }
        const filename = basename(file).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').slice(-100);
        const saved = `${randomUUID()}-${filename}`;
        copyFileSync(file, join(uploads, saved));
        const artifact = { title: args.title || basename(file), url: `/upload/${encodeURIComponent(saved)}`, image: /\.(png|jpe?g|gif|webp)$/i.test(file), size: info.size };
        emit(s.thread, { t: 'artifact', ...artifact });
        return text(artifact);
      }
      if (name === 'manage_schedule') {
        if (args.action === 'list') return text({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, schedules: scheduler.list() });
        const existing = args.id ? scheduler.list().find((x) => x.id === args.id) : null;
        if (args.id && !existing) throw new Error('找不到这个定时任务，请先 list');
        if (args.action === 'run') {
          if (!args.id) throw new Error('立即执行需要任务 id');
          scheduler.runNow(args.id); return text({ started: args.id, note: '已开始执行，结果会出现在该任务的对话里并发送通知' });
        }
        if (args.action === 'delete') {
          if (!args.id) throw new Error('删除需要任务 id');
          scheduler.remove(args.id); return text({ deleted: args.id });
        }
        if (!existing && (!args.name || !args.text || !args.when)) throw new Error('新任务需要 name、text 和 when');
        return text(scheduler.upsert({ ...existing, ...args, char: existing?.char ?? s.char }));
      }
      if (name === 'find_files') {
        if (args.action === 'open') return text(openFile(args.path ?? ''));
        return text(await findFiles({ terms: args.terms ?? [], kinds: args.kinds, limit: args.limit }));
      }
      if (name === 'system_check') return text(await systemCheck(args));
      if (name === 'organize_files') {
        if (args.action === 'tidy') return text(tidyFolder({ folder: args.folder ?? '', dryRun: args.dry_run, logDir: join(home, 'tidy-log') }));
        return text(await cleanJunk({ keepDays: args.keep_days, dryRun: args.dry_run, confirm: async (summary) => {
          if (s.waitSince) throw new Error('已有一个问题等待用户回答');
          s.waitSince = Date.now();
          try { return await confirm({ thread: s.thread, platform: '电脑管家', recipient: '清理垃圾文件', text: summary }, s.controller.signal); }
          finally { s.waited += Date.now() - s.waitSince; s.waitSince = 0; }
        } }));
      }
      throw new Error('Unknown tool');
    },
  };
}
