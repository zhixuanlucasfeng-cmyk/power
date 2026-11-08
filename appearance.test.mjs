import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync(new URL('./ui.html', import.meta.url), 'utf8');

test('redesign keeps a way back to the previous appearance', () => {
  assert.match(ui, /powerPrevAppearance/);
  assert.match(ui, /appearance=previous/);
  assert.match(ui, /id="wsprev"|wsprev/);
  for (const theme of ['clean', 'chainsaw', 'classic']) assert.match(ui, new RegExp(`option value="${theme}"`));
});

test('workspace sidebar has search, resize and shortcuts', () => {
  for (const id of ['wssearch', 'wsresults', 'wssideresize', 'powerSideW', 'BracketRight']) assert.ok(ui.includes(id), id);
});
