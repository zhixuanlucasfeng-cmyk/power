const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { homedir } = require('node:os');
const root = join(__dirname, '..');
const home = join(homedir(), '.power', 'editions', 'grokbot');
require(join(root, 'grokbot-setup.cjs')).setupGrokBot({ editionHome: home });
Object.assign(process.env, { POWER_HOME: home, POWER_PORT: '4547', POWER_SERVICE_LABEL: 'local.power.grokbot.server', POWER_EDITION_NAME: 'Power Grok Bot' });
const service = spawnSync('/bin/sh', [join(root, 'power'), 'service', 'ensure'], {
  env: { ...process.env, PATH: [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || ''].join(':') },
  encoding: 'utf8', timeout: 30000,
});
if (service.status !== 0) console.error('Power Grok Bot service:', service.stderr || service.error || service.stdout);
require(join(root, 'desktop', 'main.cjs'));
