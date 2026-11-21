const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setupGrokBot } = require('./grokbot-setup.cjs');

test('first run imports characters and memory, but not secrets or original schedules', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'power-grokbot-test-'));
  try {
    const sourceHome = path.join(base, 'power'), editionHome = path.join(base, 'edition');
    fs.mkdirSync(path.join(sourceHome, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(sourceHome, 'settings.json'), JSON.stringify({ personaPack: 'chainsaw-man', charPrompts: { makima: 'edited' }, contract: { token: 'SECRET' }, modelAuth: { makima: 'api' } }));
    fs.writeFileSync(path.join(sourceHome, 'memory', '1 note.md'), 'remember this');
    fs.writeFileSync(path.join(sourceHome, 'schedules.json'), JSON.stringify([{ id: 'old-post' }]));
    setupGrokBot({ sourceHome, editionHome, now: new Date('2026-11-20T12:00:00Z') });
    const settings = JSON.parse(fs.readFileSync(path.join(editionHome, 'settings.json')));
    const schedules = JSON.parse(fs.readFileSync(path.join(editionHome, 'schedules.json')));
    assert.equal(settings.personaPack, 'grokbot-company');
    assert.equal(settings.charPrompts.makima, 'edited');
    assert.equal(JSON.stringify(settings).includes('SECRET'), false);
    assert.equal(settings.modelAuth, undefined);
    assert.equal(fs.readFileSync(path.join(editionHome, 'memory', '1 note.md'), 'utf8'), 'remember this');
    assert.deepEqual(schedules.map(s => s.id), ['employee-project', 'employee-wechat', 'employee-gmail', 'employee-revenue-projects', 'employee-revenue-leads', 'employee-revenue-research']);
    assert.equal(schedules[0].lastRun, undefined);
    assert.equal(schedules[0].enabled, true);
    assert.equal(schedules[1].enabled, false);
    assert.equal(schedules[2].enabled, false);
    assert.equal(schedules[0].dir, fs.existsSync(path.join(os.homedir(), 'Developer')) ? path.join(os.homedir(), 'Developer') : editionHome);
    assert.equal(schedules[3].members.length, 3);
    assert.equal(schedules[3].mode, 'all');
    assert.equal(new Date(schedules[0].notBefore) > new Date('2026-11-20T12:00:00Z'), true);
    setupGrokBot({ sourceHome, editionHome, now: new Date('2026-11-21T12:00:00Z') });
    assert.equal(JSON.parse(fs.readFileSync(path.join(editionHome, 'schedules.json')))[0].notBefore, schedules[0].notBefore);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
