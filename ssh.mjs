// Remote runs over SSH (like Orca's SSH hosts): the host's own agent CLI runs in a folder there, its stream-json comes
// back over the SSH channel. Hosts come only from ~/.ssh/config (no wildcards), so keys and settings stay in SSH.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export function hosts(file = process.env.POWVY_SSH_CONFIG || join(homedir(), '.ssh', 'config')) {
  let text = ''; try { text = readFileSync(file, 'utf8'); } catch { return []; }
  return [...new Set(text.split('\n').map((l) => l.match(/^\s*Host\s+(.+)$/i)?.[1]).filter(Boolean).flatMap((h) => h.trim().split(/\s+/)).filter((h) => /^[\w.-]+$/.test(h)))];
}
export function remoteArgs(host, dir, argv) { // argv[0] is the program on the remote host
  if (!hosts().includes(host)) throw new Error('只能用 ~/.ssh/config 里写好的主机：' + host);
  if (typeof dir !== 'string' || !dir.trim() || dir.length > 500 || /[\0\n]/.test(dir)) throw new Error('请填写远程目录');
  const d = dir.trim().replace(/^~(?=\/|$)/, '$HOME');
  const cd = d.startsWith('$HOME') ? `cd "$HOME"${shq(d.slice(5))}` : `cd ${shq(d)}`;
  return ['-T', '-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', host, `${cd} && exec ${argv.map(shq).join(' ')}`];
}
