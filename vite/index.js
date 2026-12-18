// Snag 的 Vite 插件：dev server（npm run dev、vite preview）上的批注代理。vite.config.js：plugins: [snag()]。
//   /__snag/             批注页（worker/inbox.html），不用输令牌
//   /__snag/api/v1/…     转给 Snag 后端（lib/node.mjs 的 apiBase()），带上令牌。发批注时加上：
//                        code（dev server 这个 checkout 的分支、commit、未提交的文件）、server（进程）、source 默认 dev
// 后端连不上（断网、5xx）时，批注先存在 ~/.snag/queues/<部署>/<项目>/，每分钟和下次发成功后补传。
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { apiBase, codeInfo, configuredApi, dataDir, token } from '../lib/node.mjs';

const PREFIX = '/__snag';
const INBOX = fileURLToPath(new URL('../worker/inbox.html', import.meta.url));
const CREATE = /^\/projects\/([a-z0-9][a-z0-9-]{0,62})\/snags\/?$/;
const FLUSH_MS = 60 * 1000;
const SEND_MS = 30 * 1000;    // a snag with its images: no answer in this long, queue it
const PROXY_MS = 15 * 1000;   // the other requests

function send(res, code, body) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(JSON.stringify(body));
}
const outbox = (p) => join(dataDir('queues'), p);
const toRequest = (req) => new Request('http://x', { method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half' });
const authed = () => ({ Authorization: `Bearer ${token()}` });

// A queued snag: snag.json and its images, in its own folder (the time it was queued).
function queue(p, snag, files) {
  const dir = join(outbox(p), `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(dir, { recursive: true });
  for (const [name, f] of files) writeFileSync(join(dir, `${name}.${f.type.split('/')[1].replace('jpeg', 'jpg')}`), f.buf);
  writeFileSync(join(dir, 'snag.json'), JSON.stringify(snag));
  return dir;
}

async function post(p, snag, files) {
  const form = new FormData();
  form.append('snag', JSON.stringify(snag));
  for (const [name, f] of files) form.append(name, new Blob([f.buf], { type: f.type }), `${name}.jpg`);
  return fetch(`${apiBase()}/projects/${p}/snags`, { method: 'POST', headers: authed(), body: form, signal: AbortSignal.timeout(SEND_MS) });
}

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
let flushing = false;
async function flush() {
  if (flushing || !token()) return;
  flushing = true;
  try {
    const root = dataDir('queues');
    if (!existsSync(root)) return;
    for (const p of readdirSync(root)) {
      for (const q of readdirSync(join(root, p)).sort()) {
        const dir = join(root, p, q);
        if (!existsSync(join(dir, 'snag.json'))) continue;
        const snag = JSON.parse(readFileSync(join(dir, 'snag.json'), 'utf8'));
        const files = readdirSync(dir).filter((f) => f !== 'snag.json').map((f) => {
          const [name, ext] = f.split('.');
          return [name, { buf: readFileSync(join(dir, f)), type: TYPES[ext] }];
        });
        let r;
        try { r = await post(p, { ...snag, queued: true }, files); } catch { return; }   // still off line
        if (r.status >= 500 || [401, 403, 429].includes(r.status)) return;
        const d = await r.json().catch(() => ({}));
        if (r.ok) console.log(`[snag] 补传了 ${p} #${d.id}`);
        else console.warn(`[snag] 补传失败，丢弃 ${dir}：HTTP ${r.status} ${d.error || ''}`);
        rmSync(dir, { recursive: true, force: true });
      }
    }
  } finally { flushing = false; }
}

// POST /projects/<p>/snags: the code and the server go in; off line: queued
async function create(req, res, p, root, server) {
  const form = await toRequest(req).formData();
  const snag = { source: 'dev', ...JSON.parse(form.get('snag')), code: codeInfo(root), server };
  const files = [];
  for (const name of ['shot', 'clean']) {
    const f = form.get(name);
    if (f && typeof f !== 'string' && !Object.values(TYPES).includes(f.type)) return send(res, 400, { error: 'image type' });
    if (f && typeof f !== 'string') files.push([name, { buf: Buffer.from(await f.arrayBuffer()), type: f.type }]);
  }
  let r;
  try { r = await post(p, snag, files); } catch (e) { r = null; console.warn('[snag] 后端连不上：', e.cause?.code || e.message); }
  if (!r || r.status >= 500) {
    const dir = queue(p, snag, files);
    return send(res, 202, { project: p, id: null, queued: dir });
  }
  res.statusCode = r.status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(Buffer.from(await r.arrayBuffer()));
  if (r.ok) flush();
}

async function proxy(req, res, path) {
  const body = req.method === 'POST' ? Buffer.from(await toRequest(req).arrayBuffer()) : undefined;
  const r = await fetch(apiBase() + path, { method: req.method, body, signal: AbortSignal.timeout(PROXY_MS),
    headers: { ...authed(), ...(body && { 'Content-Type': req.headers['content-type'] || 'application/json' }) } });
  res.statusCode = r.status;
  res.setHeader('Content-Type', r.headers.get('content-type') || 'application/octet-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.end(Buffer.from(await r.arrayBuffer()));
}

function localRequest(req) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) return false;
  const { host, origin } = req.headers;
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return false;
  return !origin || origin === `http://${host}` || origin === `https://${host}`;
}

function middleware(root) {
  const server = { pid: process.pid, host: hostname(), started: new Date().toISOString() };
  return async (req, res, next) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== PREFIX && !url.pathname.startsWith(PREFIX + '/')) return next();
    // The proxy can read every project. Do not expose it to other machines or unrelated sites.
    if (!localRequest(req)) return send(res, 403, { error: 'local only' });
    const path = url.pathname.slice(PREFIX.length);
    if (path === '' || path === '/' || path === '/index.html') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.end(readFileSync(INBOX));
      return;
    }
    if (!path.startsWith('/api/v1/')) return next();
    if (!token()) return send(res, 503, { error: 'config', message: 'Configure SNAG_API and SNAG_TOKEN on the Vite server' });
    const rest = path.slice('/api/v1'.length);
    try {
      const m = CREATE.exec(rest);
      if (m && req.method === 'POST') return await create(req, res, m[1], root, server);
      return await proxy(req, res, rest + url.search);
    } catch (e) {
      return send(res, 502, { error: 'proxy', message: String(e?.message || e) });
    }
  };
}

export function snag() {
  let timer;
  const start = (server) => {
    server.middlewares.use(middleware(server.config.root));
    flush();
    timer ??= setInterval(flush, FLUSH_MS);
    timer.unref?.();
  };
  return {
    name: 'snag',
    config(_, { command }) {
      if (command === 'build') {
        return { define: { __SNAG_PUBLIC_API__: JSON.stringify(configuredApi() || '/snag/api/v1') } };
      }
    },
    configureServer: start,
    configurePreviewServer: start,
  };
}
export default snag;
