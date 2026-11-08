// Reproducible demo: real temporary Git repo and approval flow, no model/network.
import {spawn} from 'node:child_process';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=dirname(fileURLToPath(import.meta.url));
const child=spawn(process.execPath,['--test',join(root,'control-panel.test.mjs'),join(root,'control-remote.test.mjs')],{cwd:root,stdio:'inherit'});
child.on('error',e=>{console.error(e.message);process.exitCode=1;});child.on('exit',code=>{process.exitCode=code??1;});
