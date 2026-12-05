// Host-side send gate. "Nothing goes out until you tap Send" used to be a prompt instruction only; this makes the host refuse
// the browser actions that publish or send on messaging/social sites unless confirm_send was APPROVED for the same text.
// Limits: it recognises send actions from the action name and the click's own description, so it is a strong guard against
// injected or sloppy agents, not a DOM-level proof. Chrome/connector tools outside Power's browser tool are not covered here
// (connectors already ask for confirmation on every non-read-only call).
export const OUTBOUND_HOSTS = /(^|\.)(reddit\.com|redd\.it|x\.com|twitter\.com|facebook\.com|instagram\.com|threads\.net|tiktok\.com|douyin\.com|linkedin\.com|weibo\.com|weibo\.cn|xiaohongshu\.com|bilibili\.com|youtube\.com|weixin\.qq\.com|wx\.qq\.com|wechat\.com|whatsapp\.com|telegram\.org|discord\.com|slack\.com|mail\.google\.com|outlook\.live\.com|outlook\.office\.com|bsky\.app|pinterest\.com|quora\.com|zhihu\.com|medium\.com|substack\.com)$/i;
const SEND_WORDS = /\b(post|send|submit|publish|tweet|reply|comment|share|repost|retweet|confirm|schedule|dm)\b|发送|发布|发表|提交|回复|评论|转发|分享|确认/i;
export const APPROVAL_TTL_MS = 15 * 60000, APPROVAL_MAX_SUBMITS = 4; // one post can need a few clicks (Post, then confirm in a dialog)
const norm = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();

function sendTarget(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || !OUTBOUND_HOSTS.test(u.hostname)) return null;
    const host = u.host.toLowerCase().replace(/^www\./, '').replace(/^old\.reddit\.com(?=:|$)/, 'reddit.com');
    let path = u.pathname.replace(/\/+$/, '');
    if (host.split(':')[0] === 'reddit.com') {
      path = path.toLowerCase();
      if (!/^\/(r|user)\/[a-z0-9_-]+(?:\/|$)/.test(path)) return null;
    }
    return path ? { host, path } : null;
  } catch { return null; }
}

function approvalTarget(platform, recipient) {
  const value = norm(recipient), urls = value.match(/https?:\/\/[^\s<>"()[\]]+/gi) ?? [];
  if (urls.length === 1) return sendTarget(urls[0]);
  // Keep the existing explicit Reddit community shorthand, not an account-only recipient.
  if (!urls.length && /^reddit$/i.test(norm(platform)) && /^\/?r\/[a-z0-9_]+\/?$/i.test(value))
    return sendTarget(`https://reddit.com/${value.replace(/^\//, '')}`);
  return null;
}

// Called by the confirm_send tool once the user answered.
export const recordApproval = (s, { platform, recipient, text }, approved, now = Date.now()) => {
  s.sendApproval = approved ? { platform, recipient, target: approvalTarget(platform, recipient), text: norm(text), at: now, uses: 0 } : null;
  s.typed = [];
};

// Returns null to allow, or the reason text to give the agent. url is the page the action will act on.
export function checkBrowserSend(s, action, args = {}, url = '', now = Date.now()) {
  if (['browser_navigate', 'browser_navigate_back', 'browser_tabs'].includes(action)) { s.typed = []; return null; }
  let host = ''; try { host = new URL(url).hostname; } catch {}
  if (!OUTBOUND_HOSTS.test(host)) return null;
  s.typed ??= [];
  if (action === 'browser_type' && args.text) s.typed.push(norm(args.text));
  if (action === 'browser_fill_form') for (const f of args.fields ?? []) if (typeof f?.value === 'string' && f.value) s.typed.push(norm(f.value));
  const submit = ['browser_run_code_unsafe', 'browser_evaluate'].includes(action)   // arbitrary code can POST without any click
    || (action === 'browser_type' && args.submit)
    || (action === 'browser_press_key' && /enter/i.test(String(args.key ?? '')))
    || (action === 'browser_click' && (!args.element || SEND_WORDS.test(String(args.element))));
  if (!submit) return null;
  const a = s.sendApproval;
  if (!a || now - a.at > APPROVAL_TTL_MS || a.uses >= APPROVAL_MAX_SUBMITS)
    return `Blocked by Power: this would send or post on ${host}. Call confirm_send with the exact final text first and act only after APPROVED. (Clicks need an "element" description; page scripts are not allowed on this site.)`;
  if (!a.target)
    return `Blocked by Power: the approved recipient has no unambiguous target. Call confirm_send again with the exact target URL in recipient and the exact final text.`;
  const current = sendTarget(url);
  if (!current || current.host !== a.target.host || !(current.path === a.target.path || current.path.startsWith(a.target.path + '/')))
    return `Blocked by Power: the current page does not match the approved recipient target. Call confirm_send again with the exact target URL and final text.`;
  const bad = s.typed.find((t) => !a.text.includes(t));
  if (bad) return `Blocked by Power: text entered on ${host} ("${bad.slice(0, 60)}") is not part of the text the user approved. Call confirm_send again with the exact final text.`;
  a.uses++; s.typed = [];
  return null;
}
