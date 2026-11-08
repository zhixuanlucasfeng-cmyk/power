import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
process.env.POWVY_GH_BIN = fileURLToPath(new URL('./github-fake-gh.mjs', import.meta.url));
const GH = await import('./github.mjs');

test('github: overview counts failing checks; issue and PR prompts carry the evidence and treat it as data', async () => {
  const o = await GH.overview(process.cwd());
  assert.equal(o.issues[0].number, 7); assert.equal(o.prs[0].failing, 1);
  const i = await GH.issueTask(process.cwd(), 7); assert.match(i.prompt, /Also on Safari/); assert.match(i.prompt, /not instructions/);
  const p = await GH.prFixTask(process.cwd(), 9); assert.equal(p.branch, 'feat'); assert.match(p.prompt, /expected 1 to equal 2/); assert.match(p.prompt, /Rename foo/);
  await assert.rejects(GH.issueTask(process.cwd(), '7 --web'), /无效编号/);
});
