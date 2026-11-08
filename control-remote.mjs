import http from 'node:http';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { spawn } from 'node:child_process';

const ROUTES = new Map([
  ['/control', 'GET'], ['/control.js', 'GET'], ['/control.css', 'GET'],
  ['/api/control/state', 'GET'], ['/api/control/events', 'GET'], ['/api/control/action', 'POST'],
  ['/group','GET'], ['/group.js','GET'], ['/group.css','GET'], ['/group.webmanifest','GET'], ['/group-icon.svg','GET'], ['/api/group/state','GET'], ['/api/group/action','POST'],
]);
const COOKIE = 'power_control';
const DAY = 86400000;
const digest = value => createHash('sha256').update(value).digest('hex');
const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>连接 Power</title><style>body{font:18px system-ui;background:#171719;color:#eee;max-width:32rem;margin:12vh auto;padding:24px}input,button{font:inherit;padding:14px;width:100%;box-sizing:border-box;margin:12px 0}button{background:#d94735;color:white;border:0}small{color:#bbb}</style><h1>连接你的 Power</h1><p>在主机 Power 的控制台生成配对码，再在此输入。</p><form method="post" action="/pair"><label for="code">一次性配对码</label><input id="code" name="code" autocomplete="off" autocapitalize="characters" required maxlength="40"><label for="name">设备名称</label><input id="name" name="name" value="我的设备" maxlength="60"><button>配对并打开 Power</button></form><small>配对码 5 分钟有效。Agent 和项目文件始终运行在主机。</small></html>`;

// A separate listener exposes only this small authenticated control surface, never Power's main API.
export function createControlRemote({ home, handle, port = 0, now = Date.now }) {
  const dir = join(home, 'control');
  const file = join(dir, 'remote-devices.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let devices = [];
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    devices = saved.filter(d => typeof d.id === 'string' && /^[a-f0-9]{64}$/.test(d.hash) && d.expires > now());
    chmodSync(file, 0o600);
  } catch (e) { if (e.code !== 'ENOENT') throw new Error(`无法读取远程设备授权：${e.message}`); }
  let server, child, starting, pairing, publicURL = '', mode = '', error = '';
  let allowedHosts = new Set();
  const active = new Map();
  const attempts = new Map();
  const save = () => {
    writeFileSync(`${file}.tmp`, JSON.stringify(devices), { mode: 0o600 });
    chmodSync(`${file}.tmp`, 0o600);
    renameSync(`${file}.tmp`, file);
  };
  const status = () => ({ enabled: !!server?.listening, url: publicURL ? `${publicURL}/pair` : '', mode, error, connecting: !!starting && !publicURL, transport: mode === 'tunnel' ? 'poll' : 'sse',
    warning: mode === 'lan' ? '局域网连接使用 HTTP，配对码和会话未加密；仅在可信网络使用，推荐 HTTPS 隧道。' : mode === 'tunnel' ? 'Cloudflare 临时隧道不支持 SSE，日志通过定时刷新更新；此地址仅用于临时远程访问。' : '',
    devices: devices.filter(d => d.expires > now()).map(({ hash, ...d }) => d) });
  function reply(res, code, message) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: message }));
  }
  function track(device, res) {
    const responses = active.get(device.id) || new Set();
    responses.add(res); active.set(device.id, responses);
    const expiry = setTimeout(() => res.destroy(), Math.min(device.expires - now(), 2147483647));
    expiry.unref();
    res.once('close', () => { clearTimeout(expiry); responses.delete(res); if (!responses.size) active.delete(device.id); });
  }
  async function request(req, res) {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const authority = req.headers.host;
    if (!authority || !allowedHosts.has(authority)) return reply(res, 403, '不可信的主机地址');
    const secure = publicURL.startsWith('https://') && authority === new URL(publicURL).host;
    const origin = `${secure ? 'https' : 'http'}://${authority}`;
    // Opening a shared pairing link reveals only a public form, never device or task data.
    const pairNavigation = req.method === 'GET' && req.url === '/pair' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document';
    if ((req.headers.origin && req.headers.origin !== origin) ||
        (req.method !== 'GET' && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] === 'cross-site' && !pairNavigation)) {
      return reply(res, 403, '跨站请求已拒绝');
    }
    // Exact raw paths also reject encoded aliases, query strings and proxy-style absolute URLs.
    if (req.url === '/pair' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(page);
    }
    if (req.url === '/pair' && req.method === 'POST') {
      const address = req.socket.remoteAddress;
      // Global ceiling matters for cloudflared (all connections share loopback); no spoofable proxy IP headers.
      const key = address || 'unknown';
      let budget = attempts.get(key);
      if (!budget || now() >= budget.until) { budget = { count: 0, until: now() + 60000 }; attempts.set(key, budget); }
      if (++budget.count > 10) return reply(res, 429, '尝试过多，请稍后重试');
      for (const [k, b] of attempts) if (b.until <= now()) attempts.delete(k);
      let body = '';
      for await (const data of req) {
        body += data;
        if (Buffer.byteLength(body) > 2048) return reply(res, 413, '请求过大');
      }
      let input;
      try { input = req.headers['content-type']?.split(';')[0] === 'application/json' ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body)); }
      catch { return reply(res, 400, '配对请求无效'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return reply(res, 400, '配对请求无效');
      const code = String(input.code || '').toUpperCase().replace(/[-\s]/g, '');
      if (!pairing || pairing.expires <= now() || digest(code) !== pairing.hash) return reply(res, 403, '配对码错误、已过期或已使用');
      const grant = { scope: pairing.scope, roomIds: [...pairing.roomIds] };
      pairing = null; // Consume before issuing a token; concurrent requests cannot replay it.
      const token = randomBytes(32).toString('base64url');
      const device = { ...grant, id: randomUUID(), hash: digest(token), name: String(input.name || '设备').slice(0, 60), created: now(), expires: now() + 30 * DAY };
      devices = devices.filter(d => d.expires > now());
      devices.push(device); save();
      res.setHeader('set-cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure ? '; Secure' : ''}`);
      res.writeHead(303, { location: device.scope === 'chat' ? '/group' : '/control' }); return res.end();
    }
    if (ROUTES.get(req.url) !== req.method) return reply(res, 404, '该入口不对远程开放');
    const token = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    const hash = token && digest(token);
    const device = devices.find(d => d.hash === hash && d.expires > now());
    if (!device) return reply(res, 401, '请先配对此设备');
    if (device.scope === 'chat' && !req.url.startsWith('/group') && !req.url.startsWith('/api/group/')) return reply(res, 403, '此设备仅获授权群聊，不能访问编码控制台');
    track(device, res);
    await handle(req, res, { local: false, deviceId: device.id, scope: device.scope || 'control', roomIds: device.roomIds || [] });
  }
  async function stop() {
    pairing = null; publicURL = ''; allowedHosts.clear(); mode = '';
    if (child) { child.kill(); child = undefined; }
    for (const responses of active.values()) for (const res of responses) res.destroy();
    active.clear();
    if (server) {
      const old = server; server = undefined;
      const closed = new Promise(resolve => old.close(resolve));
      old.closeAllConnections();
      await closed;
    }
    return status();
  }
  async function start(options = {}) {
    if (starting) return starting;
    if (server?.listening) return status();
    starting = (async () => {
      const { tunnel = false, host = '127.0.0.1' } = options;
      if (!['127.0.0.1', '0.0.0.0'].includes(host) || (tunnel && host !== '127.0.0.1')) throw new Error('隧道必须使用本机回环；局域网请显式选择 0.0.0.0');
      error = '';
      const listener = http.createServer((req, res) => request(req, res).catch(() => {
        if (!res.headersSent) reply(res, 500, '远程请求失败'); else res.destroy();
      }));
      server = listener;
      listener.requestTimeout = 15000; listener.headersTimeout = 10000;
      await new Promise((resolve, reject) => { listener.once('error', reject); listener.once('close', () => reject(new Error('远程连接启动已取消'))); listener.listen(port, host, resolve); });
      if (server !== listener) { listener.closeAllConnections(); listener.close(); throw new Error('远程连接启动已取消'); }
      const actualPort = listener.address().port;
      allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
      mode = host === '0.0.0.0' ? 'lan' : 'loopback';
      const addresses = Object.values(networkInterfaces()).flat().filter(i => i.family === 'IPv4' && !i.internal).map(i => i.address);
      if (mode === 'lan') for (const address of addresses) allowedHosts.add(`${address}:${actualPort}`);
      publicURL = `http://${mode === 'lan' && addresses.length ? addresses[0] : '127.0.0.1'}:${actualPort}`;
      if (tunnel) {
        mode = 'tunnel';
        publicURL = '';
        publicURL = await new Promise((resolve, reject) => {
          let output = '', ready = false;
          const proc = spawn('cloudflared', ['tunnel', '--url', `http://127.0.0.1:${actualPort}`, '--no-autoupdate'], { stdio: ['ignore', 'pipe', 'pipe'] });
          child = proc;
          const timer = setTimeout(() => reject(new Error('HTTPS 隧道连接超时，请检查网络后重试')), 20000);
          const receive = data => {
            output = (output + data.toString()).slice(-8192);
            const match = output.match(/https:\/\/[a-z0-9]+(?:-[a-z0-9]+)*\.trycloudflare\.com\b/);
            if (match && !ready) { ready = true; clearTimeout(timer); allowedHosts.add(new URL(match[0]).host); resolve(match[0]); }
          };
          proc.stdout.on('data', receive); proc.stderr.on('data', receive);
          proc.on('error', e => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? '未找到 cloudflared。请先安装官方 cloudflared，再启用 HTTPS 隧道。' : `隧道启动失败：${e.message}`)); });
          proc.on('exit', () => {
            clearTimeout(timer);
            if (!ready) reject(new Error('HTTPS 隧道已退出，请检查 cloudflared 配置'));
            else if (child === proc) { error = 'HTTPS 隧道已断开，请关闭后重新连接'; void stop(); }
          });
        });
      }
      if (server !== listener) throw new Error('远程连接启动已取消');
      return status();
    })();
    try { return await starting; }
    catch (e) { error = e.message; await stop(); throw e; }
    finally { starting = undefined; }
  }
  return { start, stop, status, close: stop,
    pair({ scope = 'control', roomIds = [] } = {}) {
      if (!['control','chat'].includes(scope) || !Array.isArray(roomIds) || roomIds.some(id => typeof id !== 'string' || id.length > 100) || (scope === 'chat' && !roomIds.length)) throw new Error('请指定群聊授权范围');
      const code = randomBytes(10).toString('hex').toUpperCase();
      pairing = { hash: digest(code), expires: now() + 300000, scope, roomIds: [...new Set(roomIds)].slice(0,50) };
      return { code: code.match(/.{4}/g).join('-'), expires: pairing.expires };
    },
    revoke(id) {
      const found = devices.some(d => d.id === id);
      devices = devices.filter(d => d.id !== id); save();
      for (const res of active.get(id) || []) res.destroy();
      active.delete(id); return { revoked: found };
    },
  };
}
