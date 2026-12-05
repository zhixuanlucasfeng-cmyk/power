import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordApproval, checkBrowserSend } from './send-gate.mjs';

const now = 1700000000000;
const text = 'Approved title\n\nApproved body';
function approve(recipient) {
  const state = {};
  recordApproval(state, { platform: 'Reddit', recipient, text }, true, now);
  return state;
}
function send(state, url) {
  checkBrowserSend(state, 'browser_type', { text }, url, now);
  return checkBrowserSend(state, 'browser_click', { element: 'Post' }, url, now);
}
const blocked = (result) => assert.match(result ?? '', /^Blocked by Power:/);

test('target binding rejects r/b after approving r/a without consuming approval', () => {
  const state = approve('u/Example https://reddit.com/r/a/');
  blocked(send(state, 'https://reddit.com/r/b/submit'));
  assert.equal(state.sendApproval.uses, 0);
  assert.equal(send(state, 'https://reddit.com/r/a/submit'), null);
  assert.equal(state.sendApproval.uses, 1);
});

for (const [name, recipient, url] of [
  ['case', 'https://REDDIT.COM/R/TeSt/', 'https://reddit.com/r/TEST/submit'],
  ['www', 'https://www.reddit.com/r/test/', 'https://reddit.com/r/test/submit'],
  ['old', 'https://old.reddit.com/r/test/', 'https://www.reddit.com/r/test/submit'],
  ['trailing slash', 'https://reddit.com/r/test', 'https://reddit.com/r/test/submit/'],
  ['query string', 'https://reddit.com/r/test/?sort=new', 'https://old.reddit.com/r/test/submit?type=TEXT'],
]) {
  test(`target binding allows the same community with ${name}`, () => {
    assert.equal(send(approve(recipient), url), null);
  });
}

test('target binding rejects an account-only recipient', () => {
  const state = approve('u/Example');
  const result = send(state, 'https://reddit.com/r/test/submit');
  blocked(result);
  assert.match(result, /confirm_send.*URL/);
  assert.equal(state.sendApproval.uses, 0);
});

test('target binding scopes explicit r/test shorthand to that community', () => {
  assert.equal(send(approve('r/test'), 'https://reddit.com/r/test/submit'), null);
  blocked(send(approve('r/test'), 'https://reddit.com/r/other/submit'));
  blocked(send(approve('r/test'), 'https://reddit.com/r/test_other/submit'));
});
