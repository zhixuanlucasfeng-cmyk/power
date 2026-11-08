// "Continue in terminal" (Orca: switch between the chat UI and the raw CLI without losing context): opens macOS
// Terminal in the chat's folder and resumes the same agent session when the engine supports it.
import { execFile } from 'node:child_process';

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const asq = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const SAFE = /^[\w-]{6,80}$/;

export function resumeCommand(engine, dir, session) {
  const s = session && SAFE.test(session) ? session : null;
  const cli = engine === 'claude' ? `claude${s ? ' --resume ' + s : ''}`
    : engine === 'codex' ? `codex resume${s ? ' ' + s : ' --last'}`
    : engine === 'opencode' ? `opencode${s ? ' --session ' + s : ' --continue'}`
    : /^[\w.-]+$/.test(engine || '') ? engine : null;
  if (!cli) throw new Error('这个 Agent 不能在终端里打开');
  return { command: `cd ${shq(dir)} && ${cli}`, resumed: !!s || engine === 'codex' || engine === 'opencode' };
}

export function openInTerminal(command, exec = execFile) {
  if (process.platform !== 'darwin') return Promise.resolve({ opened: false, command });
  return new Promise((resolve) => exec('osascript', ['-e', `tell application "Terminal"\nactivate\ndo script ${asq(command)}\nend tell`], { timeout: 8000 }, (e) => resolve({ opened: !e, command, error: e?.message })));
}
