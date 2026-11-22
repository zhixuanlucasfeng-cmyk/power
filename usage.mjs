// Plan usage and reset times, like Orca's usage view. Read-only, local files only:
// - Claude: the rate_limits a Claude Code status line script saved (claude-usage widget's usage-statusline.sh);
//   Claude Code exposes plan limits nowhere else, so the age of that snapshot is reported.
// - Codex: the newest rate_limits event in ~/.codex/sessions rollouts.
import { readFileSync, readdirSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const win = (x, pct) => x && typeof x[pct] === 'number' ? { usedPercent: x[pct], resetsAt: x.resets_at ? x.resets_at * 1000 : null, windowMinutes: x.window_minutes ?? null } : null;
const windows = {five_hour:'fiveHour',seven_day:'week'};
const livePath = home => join(home,'claude-live-limits.json');

export function claudeRateEvent(info, observedAt = Date.now()) {
  const normalize = (period, window) => {
    if (!Object.hasOwn(windows,period) || !['allowed','allowed_warning','rejected'].includes(window?.status)) return null;
    const resetsAt = Number.isSafeInteger(window.resetsAt) && window.resetsAt > 0 ? window.resetsAt * 1000 : null;
    const usedPercent = Number.isFinite(window.utilization) && window.utilization >= 0 ? window.utilization * 100 : null;
    return {period,status:window.status,resetsAt,usedPercent,observedAt};
  };
  const result = {};
  for (const period of Object.keys(windows)) {
    const window = normalize(period,info?.unifiedWindows?.[period] ?? (info?.rateLimitType === period ? info : null));
    if (window) result[period] = window;
  }
  return result;
}

export function liveClaudeLimits(home) {
  if (!home) return {};
  try { return JSON.parse(readFileSync(livePath(home),'utf8')) || {}; }
  catch { return {}; }
}

export function recordClaudeLimits(home, observed) {
  if (!Object.keys(observed).length) return;
  const previous = liveClaudeLimits(home);
  for (const [period,value] of Object.entries(observed)) {
    if (!previous[period] || value.observedAt >= previous[period].observedAt) previous[period]=value;
  }
  const path = livePath(home), tmp = path+'.tmp';
  writeFileSync(tmp,JSON.stringify(previous),{mode:0o600});
  renameSync(tmp,path);
}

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

export function claudeUsage(home, cached=claudeLimits(), now=Date.now()) {
  const live = liveClaudeLimits(home), claude = {...cached};
  for (const [period,key] of Object.entries(windows)) {
    if(claude[key]?.resetsAt && claude[key].resetsAt <= now) claude[key]=null;
    if(claude[key])claude[key]={...claude[key],source:'cached',observedAt:cached.savedAt};
    const seen=live[period];
    if(!seen || (seen.resetsAt ? seen.resetsAt<=now : now-seen.observedAt>15*60000)) continue;
    if(claude[key] && seen.status!=='rejected' && seen.observedAt < (cached.savedAt || 0)) continue;
    claude[key]={...seen,source:'live'};
    delete claude.error;
  }
  return claude;
}

export const usage = home => ({ claude: claudeUsage(home), codex: codexLimits() });
