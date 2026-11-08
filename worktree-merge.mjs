// Orca-style "compare and merge the winner" for parallel job worktrees. Job worktrees are detached at the commit
// they started from; merging commits the job's work there, then merges that commit into the user's checkout.
// Nothing is forced: a dirty user checkout or a conflict stops the merge and leaves the checkout as it was.
import { spawn } from 'node:child_process';
import { git, repoRoot } from './review.mjs';

export async function jobDiff(job, max = 60000) {
  if (!job?.worktree) throw new Error('这个任务没有独立工作目录');
  await git(job.worktree, ['add', '-A', '--intent-to-add']);
  const d = await git(job.worktree, ['diff', '--no-color', job.commit]);
  return d.length > max ? d.slice(0, max) + '\n…(truncated)' : d;
}

export async function commitJob(job, message) {
  const msg = String(message || '').trim(); if (!msg) throw new Error('请写提交信息');
  await git(job.worktree, ['add', '-A']);
  const staged = await git(job.worktree, ['diff', '--cached', '--name-only']);
  if (staged.trim()) await git(job.worktree, ['commit', '-q', '-m', msg]);
  return (await git(job.worktree, ['rev-parse', 'HEAD'])).trim();
}

export async function mergeJob(job, message) {
  if (!job?.worktree || !job.repo) throw new Error('这个任务没有独立工作目录');
  const repo = await repoRoot(job.repo);
  if ((await git(repo, ['status', '--porcelain'])).trim()) throw new Error('主目录有未提交的改动，合并前先处理');
  const head = await commitJob(job, message || `Power: ${job.title || 'job'}`);
  if (head === job.commit) throw new Error('这个任务没有改动可以合并');
  try { await git(repo, ['merge', '--no-ff', '--no-edit', '-m', `Merge Power job: ${job.title || job.id}`, head]); }
  catch (e) { await git(repo, ['merge', '--abort']).catch(() => {}); throw new Error('合并有冲突，已撤销：' + String(e.stderr || e.message).split('\n')[0]); }
  return { ok: true, repo, commit: head };
}

// Draft a commit message and PR description from the diff with the installed Claude CLI (cheap model, no tools).
export function draftCommit(diff, cwd, bin = process.env.POWER_CLAUDE_BIN || 'claude') {
  return new Promise((resolve, reject) => {
    if (!diff.trim()) return reject(new Error('没有改动可以总结'));
    const ask = 'Write a git commit message and a pull request description for this diff. Reply as JSON only: {"subject": "<imperative, max 72 chars>", "body": "<what and why>", "pr_title": "...", "pr_body": "<markdown>"}. Do not invent changes.\n\n' + diff;
    const c = spawn(bin, ['-p', '--model', 'haiku', '--output-format', 'json', '--tools', ''], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    c.stdout.on('data', (x) => { out += x; }); c.stderr.on('data', (x) => { err += x; });
    c.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? '找不到 claude 命令，无法起草' : e.message)));
    const t = setTimeout(() => c.kill('SIGTERM'), 120000);
    c.on('close', (code) => {
      clearTimeout(t);
      try {
        const text = String(JSON.parse(out).result ?? out);
        const j = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        resolve({ subject: String(j.subject || ''), body: String(j.body || ''), prTitle: String(j.pr_title || j.subject || ''), prBody: String(j.pr_body || j.body || '') });
      } catch { reject(new Error(code ? 'claude 退出码 ' + code + '：' + err.trim().slice(-300) : '无法解析草稿')); }
    });
    c.stdin.on('error', () => {}); c.stdin.end(ask);
  });
}
