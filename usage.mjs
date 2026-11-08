// Plan usage and reset times, like Orca's usage view. Read-only, local files only:
// - Claude: the rate_limits a Claude Code status line script saved (claude-usage widget's usage-statusline.sh);
//   Claude Code exposes plan limits nowhere else, so the age of that snapshot is reported.
// - Codex: the newest rate_limits event in ~/.codex/sessions rollouts.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const win = (x, pct) => x && typeof x[pct] === 'number' ? { usedPercent: x[pct], resetsAt: x.resets_at ? x.resets_at * 1000 : null, windowMinutes: x.window_minutes ?? null } : null;

export function claudeLimits(file = process.env.POWVY_CLAUDE_LIMITS || join(homedir(), 'Library/Application Support/ClaudeUsageWidget/claude-limits.json')) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8')), r = d.rate_limits || {};
    return { fiveHour: win(r.five_hour, 'used_percentage'), week: win(r.seven_day, 'used_percentage'), savedAt: d.saved_at ? d.saved_at * 1000 : null };
  } catch (e) { return { error: e.code === 'ENOENT' ? '还没有 Claude 额度记录：需要 claude-usage 的状态栏脚本（Claude Code 只把额度交给状态栏）' : '无法读取 Claude 额度记录' }; }
}

function newestFiles(dir, n, depth = 0, out = []) {
  let ents; try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth < 4) newestFiles(p, n, depth + 1, out);
    else if (e.name.endsWith('.jsonl')) { try { out.push([statSync(p).mtimeMs, p]); } catch {} }
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, n);
}

export function codexLimits(dir = process.env.POWVY_CODEX_SESSIONS || join(homedir(), '.codex/sessions')) {
  for (const [, file] of newestFiles(dir, 5)) {
    let text; try { text = readFileSync(file, 'utf8'); } catch { continue; }
    const lines = text.trimEnd().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limits"')) continue;
      try {
        const d = JSON.parse(lines[i]), r = d.payload?.rate_limits; if (!r?.primary) continue;
        return { primary: win(r.primary, 'used_percent'), secondary: win(r.secondary, 'used_percent'), plan: r.plan_type || null, savedAt: Date.parse(d.timestamp) || null };
      } catch {}
    }
  }
  return { error: '没有找到 Codex 额度记录（用过 Codex 后才会有）' };
}

export const usage = () => ({ claude: claudeLimits(), codex: codexLimits() });
