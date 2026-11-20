import { cpSync, mkdirSync, writeFileSync, renameSync, existsSync, mkdtempSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const electron = require('electron'), source = resolve(electron, '../../..');
const name = 'Power Grok Bot', stage = join(mkdtempSync(join(tmpdir(), 'power-grokbot-')), `${name}.app`);
cpSync(source, stage, { recursive: true, verbatimSymlinks: true });
const resources = join(stage, 'Contents/Resources'), bundle = join(resources, 'app');
mkdirSync(bundle, { recursive: true });
writeFileSync(join(bundle, 'package.json'), JSON.stringify({ name: 'power-grokbot', productName: name, version: '0.4.0', main: 'bootstrap.cjs' }));
writeFileSync(join(bundle, 'bootstrap.cjs'), `require(${JSON.stringify(join(root, 'desktop/grokbot-bootstrap.cjs'))});`);
const plist = join(stage, 'Contents/Info.plist');
for (const [key, value] of Object.entries({ CFBundleName: name, CFBundleDisplayName: name, CFBundleIdentifier: 'local.power.grokbot.desktop' }))
  execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist]);
const applications = join(homedir(), 'Applications'), out = join(applications, `${name}.app`);
mkdirSync(applications, { recursive: true });
const icon = join(applications, 'Power.app', 'Contents/Resources/Power.icns');
if (existsSync(icon)) { cpSync(icon, join(resources, 'Power.icns')); execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Set :CFBundleIconFile Power.icns', plist]); }
execFileSync('codesign', ['--force', '--deep', '--sign', '-', stage], { stdio: 'pipe' });
if (existsSync(out)) { const backup = join(applications, `${name}-backup-${Date.now()}.app`); renameSync(out, backup); console.log('Previous app preserved:', backup); }
renameSync(stage, out);
console.log('Built', out);
