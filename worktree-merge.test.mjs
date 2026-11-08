import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { jobDiff, mergeJob } from './worktree-merge.mjs';

test('job worktree: diff, refuse dirty checkout, merge winner, undo conflicts', async () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'power-wt-'))), repo = join(tmp, 'repo');
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd, encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '-q', '-b', 'main', repo]); writeFileSync(join(repo, 'a.txt'), '1\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'init');
    g(repo, 'config', 'user.email', 't@t'); g(repo, 'config', 'user.name', 't');
    const commit = g(repo, 'rev-parse', 'HEAD').trim();
    const mk = (n) => { const wt = join(tmp, n); g(repo, 'worktree', 'add', '-q', '--detach', wt, commit); return { id: n, title: n, repo, commit, worktree: wt }; };
    const a = mk('a'), b = mk('b');
    writeFileSync(join(a.worktree, 'new.txt'), 'hi\n'); writeFileSync(join(a.worktree, 'a.txt'), 'A\n'); writeFileSync(join(b.worktree, 'a.txt'), 'B\n');
    const d = await jobDiff(a); assert.match(d, /\+hi/); assert.match(d, /\+A/);
    writeFileSync(join(repo, 'dirty.txt'), 'x'); await assert.rejects(mergeJob(a, 'x'), /主目录有未提交/); rmSync(join(repo, 'dirty.txt'));
    const m = await mergeJob(a, 'Add new.txt'); assert.ok(existsSync(join(repo, 'new.txt')));
    assert.match(g(repo, 'log', '--format=%s', '-3'), /Add new\.txt/);
    await assert.rejects(mergeJob(b, 'conflict'), /冲突/); assert.equal(g(repo, 'status', '--porcelain').trim(), '', 'conflict leaves checkout clean');
    assert.ok(m.commit);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
