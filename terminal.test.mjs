import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resumeCommand } from './terminal.mjs';
test('continue in terminal resumes the engine session and quotes the folder', () => {
  assert.equal(resumeCommand('claude', "/a b/it's", '11111111-1111-4111-8111-111111111111').command, "cd '/a b/it'\\''s' && claude --resume 11111111-1111-4111-8111-111111111111");
  assert.equal(resumeCommand('opencode', '/x', 'ses_abc123').command, "cd '/x' && opencode --session ses_abc123");
  assert.equal(resumeCommand('codex', '/x').command, "cd '/x' && codex resume --last");
  assert.equal(resumeCommand('claude', '/x', '$(rm -rf ~)').command, "cd '/x' && claude", 'unsafe session id is dropped');
  assert.throws(() => resumeCommand('a;b', '/x'));
});
