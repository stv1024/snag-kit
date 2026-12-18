// Snag 服务的后端：Cloudflare Worker（wrangler.jsonc）。协议见 docs/protocol.md。
//   /snag/                 批注页（worker/inbox.html，令牌存在浏览器里）
//   /snag/api/v1/…         接口
// 全部存在 R2（绑定名 SNAGS）：<p>/state.json、<p>/snags/<n>.json、<p>/files/<n>/<文件名>。
// state.json 用 R2 的条件写（etagMatches）防并发。
import INBOX from './inbox.html';

const BASE = '/snag';
const API = /^\/snag\/api\/v1\/projects(?:\/([a-z0-9][a-z0-9-]{0,62})(?:\/(config|snags)(?:\/(\d+)(?:\/(replies|files\/([\w-]+\.(?:jpg|png|webp))))?)?)?)?\/?$/;
const STATUS = ['open', 'done'];
const MAX_BODY = 16 * 1024 * 1024;   // two JPEGs of a 2560 px screenshot are well under this
const MAX_IMAGE = 6 * 1024 * 1024;   // one screenshot
const MAX_SNAG = 1500 * 1000;        // the snag without the images, as JSON
const LIST_TEXT = 200;               // characters of the text kept in the list
const PER_HOUR = 20;                 // anonymous snags from one address to one project in an hour
const PER_DAY = 500;                 // anonymous snags to one project in a day (UTC)
const MINE = 20;                     // a player's own snags in their list
const TRIES = 10;                    // writes of state.json that another request changed first: read it again
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
// the keys the back end writes: a client's own are thrown away
const SERVER_KEYS = ['schema', 'project', 'id', 'status', 'created', 'real', 'shot', 'clean', 'trusted', 'country', 'replies'];
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

const stateKey = (p) => `${p}/state.json`;
const snagKey = (p, n) => `${p}/snags/${n}.json`;
const fileKey = (p, n, f) => `${p}/files/${n}/${f}`;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === BASE) return Response.redirect(url.origin + BASE + '/' + url.search + url.hash, 308);
    if (url.pathname === BASE + '/' || url.pathname === BASE + '/index.html') {
      return new Response(INBOX, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } });
    }
    const m = API.exec(url.pathname);
    if (!m) return json(404, { error: 'not found' });
    const [, p, part, idText, sub, file] = m;
    const id = idText ? Number(idText) : null;
    try {
      const trusted = await isTrusted(req, env);
      if (!p) {
        if (req.method !== 'GET') return json(405, { error: 'method' });
        return trusted ? await projects(env) : json(401, { error: 'token' });
      }
      if (part === 'config' && req.method === 'GET') return json(200, config(env, p));
      if (part !== 'snags') return json(404, { error: 'not found' });
      if (id == null && req.method === 'POST') return await create(req, env, p, trusted);
      if (id == null && req.method === 'GET' && url.searchParams.has('author')) return await mine(env, p, url.searchParams.get('author'));
      if (!trusted) return json(401, { error: 'token' });
      if (id == null && req.method === 'GET') return await list(env, p, url.searchParams.get('status'));
      if (id != null && !sub && req.method === 'GET') return await one(env, p, id);
      if (sub === 'replies' && req.method === 'POST') return await reply(req, env, p, id);
      if (file && req.method === 'GET') {
        const o = await env.SNAGS.get(fileKey(p, id, file));
        if (!o) return json(404, { error: 'not found' });
        return new Response(o.body, { headers: { ...CORS, 'Content-Type': TYPES[file.split('.').pop()], 'Cache-Control': 'private, max-age=86400' } });
      }
      return json(405, { error: 'method' });
    } catch (e) {
      console.error(e);
      return json(e.code || 500, { error: e.error || 'server', message: String(e?.message || e) });
    }
  },
};

function json(code, body) {
  return new Response(JSON.stringify(body), { status: code, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
const fail = (code, error, message) => Object.assign(new Error(message || error), { code, error });

async function isTrusted(req, env) {
  const token = env.SNAG_TOKEN;
  const got = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '')?.[1];
  if (!token || !got) return false;
  // the same time for every wrong token: compare digests
  const [a, b] = await Promise.all([digest(token), digest(got)]);
  return a === b;
}

async function digest(s) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// { <project>: {} | { nick: true } }: the projects that players may send snags to; nick: true asks for a nickname
function publicProjects(env) {
  try { return typeof env.PUBLIC_PROJECTS === 'string' ? JSON.parse(env.PUBLIC_PROJECTS) : env.PUBLIC_PROJECTS || {}; } catch { return {}; }
}
function config(env, p) {
  const projects = publicProjects(env);
  const c = Object.hasOwn(projects, p) && projects[p];
  return { project: p, public: !!c, nick: c?.nick === true, maxImage: MAX_IMAGE };
}

// Keep the v1 timestamp format (UTC+8).
function localTime(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

// a screenshot of the form: { ext, file }, or null; too large or not an image: an error
function image(f) {
  if (!f || typeof f === 'string') return null;
  const ext = Object.keys(TYPES).find((k) => TYPES[k] === f.type);
  if (!ext) throw fail(400, 'image type');
  if (f.size > MAX_IMAGE) throw fail(413, 'too large');
  return { ext, file: f };
}

const clip = (s, n) => String(s ?? '').trim().slice(0, n);

// Read an object, change it with fn(value) and write it back only if nobody wrote it in between (else again).
// fn returns false: nothing to write. Returns { value, wrote }.
async function update(env, key, fresh, fn) {
  for (let i = 0; i < TRIES; i++) {
    const o = await env.SNAGS.get(key);
    const value = o ? await o.json() : fresh();
    if (fn(value) === false) return { value, wrote: false };
    const put = await env.SNAGS.put(key, JSON.stringify(value), o ? { onlyIf: { etagMatches: o.etag } } : { onlyIf: { etagDoesNotMatch: '*' } });
    if (put) return { value, wrote: true };
    await new Promise((ok) => setTimeout(ok, 20 + Math.random() * 80 * (i + 1)));
  }
  throw new Error(`${key}: too many writes at once`);
}
const freshState = () => ({ next: 1, day: '', today: 0, ips: {}, items: [] });
const readState = async (env, p) => (await (await env.SNAGS.get(stateKey(p)))?.json()) || null;

// A row of the list.
function summary(n) {
  const last = n.replies.at(-1);
  return { id: n.id, status: n.status, text: n.text.slice(0, LIST_TEXT), headline: n.headline || null, created: n.created, source: n.source || null,
    shot: !!n.shot, nick: n.author?.nick ?? null, author: n.author?.id ?? null, country: n.country ?? null,
    replies: n.replies.length, reply: last?.text?.slice(0, LIST_TEXT) ?? null };
}
const setRow = (s, n) => { const i = s.items.findIndex((r) => r.id === n.id); if (i >= 0) s.items[i] = summary(n); };
const counts = (s) => ({ next: s.next, open: s.items.filter((r) => r.status === 'open').length, total: s.items.length });

async function create(req, env, p, trusted) {
  const pub = config(env, p);
  if (!trusted && !pub.public) return json(403, { error: 'project' });
  // (a body sent without a Content-Length is held to the platform's own limit, 100 MB)
  if (Number(req.headers.get('Content-Length') || 0) > MAX_BODY) return json(413, { error: 'too large' });
  let form, b;
  try { form = await req.formData(); b = JSON.parse(form.get('snag')); } catch { return json(400, { error: 'form' }); }
  if (!b || typeof b !== 'object' || Array.isArray(b)) return json(400, { error: 'form' });
  const text = clip(b.text, 4000), marks = Array.isArray(b.marks) ? b.marks.slice(0, 200) : [];
  if (!text && !marks.length) return json(400, { error: 'empty' });
  let author = null;
  if (b.author) {
    const aid = /^[\w-]{8,64}$/.test(b.author.id || '') ? b.author.id : null, nick = clip(b.author.nick, 40);
    if (aid || nick) author = { id: aid, nick: nick || null };
  }
  if (!trusted && !author?.id) return json(400, { error: 'author' });
  if (!trusted && pub.nick && !author?.nick) return json(400, { error: 'nick' });
  const shot = image(form.get('shot')), clean = shot ? image(form.get('clean')) : null;
  const now = new Date(), real = now.getTime() / 1000;
  const client = Object.fromEntries(Object.entries(b).filter(([k]) => !SERVER_KEYS.includes(k)));
  const n = {
    schema: 1, project: p, id: 0, status: 'open',
    ...client, text, marks, headline: b.headline ? clip(b.headline, 200) : null, author,
    created: localTime(now), real, shot: shot && `shot.${shot.ext}`, clean: clean && `clean.${clean.ext}`,
    trusted, country: trusted ? null : req.headers.get('CF-IPCountry') || req.cf?.country || null, replies: [],
  };
  if (JSON.stringify(n).length > MAX_SNAG) return json(413, { error: 'too large', message: 'snag JSON' });

  // the number and the limits, in one write of state.json
  const ip = trusted ? null : (await digest('snag|' + (req.headers.get('CF-Connecting-IP') || ''))).slice(0, 16);
  const day = now.toISOString().slice(0, 10);
  let refused = false;
  await update(env, stateKey(p), freshState, (s) => {
    for (const [k, times] of Object.entries(s.ips)) {
      const kept = times.filter((t) => t > real - 3600);
      if (kept.length) s.ips[k] = kept; else delete s.ips[k];
    }
    if (s.day !== day) { s.day = day; s.today = 0; }
    if (ip) {
      refused = (s.ips[ip]?.length || 0) >= PER_HOUR || s.today >= PER_DAY;
      if (refused) return false;
      s.today++;
      (s.ips[ip] ??= []).push(real);
    }
    n.id = s.next++;
    s.items.unshift(summary(n));
  });
  if (refused) return json(429, { error: 'rate' });

  // the images, then the snag; a snag whose images failed keeps its text
  try {
    await Promise.all([[shot, n.shot], [clean, n.clean]].filter(([img]) => img).map(([img, name]) =>
      env.SNAGS.put(fileKey(p, n.id, name), img.file, { httpMetadata: { contentType: TYPES[img.ext] } })));
  } catch (e) {
    console.error(`${p} #${n.id}: images not saved`, e);
    n.shot = n.clean = null;
    await update(env, stateKey(p), freshState, (s) => setRow(s, n));
  }
  await env.SNAGS.put(snagKey(p, n.id), JSON.stringify(n, null, 1), { httpMetadata: { contentType: 'application/json' } });
  return json(201, { project: p, id: n.id });
}

// A player's own snags: what they wrote and whether it was followed up (excluding internal replies).
async function mine(env, p, author) {
  if (!/^[\w-]{8,64}$/.test(author || '')) return json(400, { error: 'author' });
  const s = (await readState(env, p)) || freshState();
  const items = s.items.filter((r) => r.author === author).slice(0, MINE).map(({ id, status, text, created }) => ({ id, status, text, created }));
  return json(200, { items });
}

async function projects(env) {
  const items = [];
  let cursor;
  do {
    const r = await env.SNAGS.list({ delimiter: '/', cursor });
    for (const pre of r.delimitedPrefixes) {
      const p = pre.slice(0, -1), s = await readState(env, p);
      if (s) items.push({ project: p, ...counts(s) });
    }
    cursor = r.truncated ? r.cursor : null;
  } while (cursor);
  return json(200, { items });
}

async function list(env, p, status) {
  const s = (await readState(env, p)) || freshState();     // (a project without snags yet: an empty list)
  const items = s.items.filter((r) => !status || r.status === status);
  return json(200, { project: p, ...counts(s), items });
}

async function one(env, p, id) {
  const o = await env.SNAGS.get(snagKey(p, id));
  if (!o) return json(404, { error: 'not found', message: `没有批注 ${p} #${id}` });
  return new Response(o.body, { headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function reply(req, env, p, id) {
  let b;
  try { b = await req.json(); } catch { return json(400, { error: 'json' }); }
  if (b.status && !STATUS.includes(b.status)) return json(400, { error: 'status', message: 'status: open | done' });
  const text = String(b.text ?? '').trim();
  if (!text && !b.status) return json(400, { error: 'empty' });
  let found = true;
  const { value: n } = await update(env, snagKey(p, id), () => null, (n) => {
    if (!n) return (found = false);
    n.status = b.status || n.status;
    if (text) n.replies.push({ at: localTime(), by: clip(b.by, 80) || 'Agent', text, status: n.status });
  });
  if (!found) return json(404, { error: 'not found', message: `没有批注 ${p} #${id}` });
  await update(env, stateKey(p), freshState, (s) => setRow(s, n));
  return json(200, { project: p, id, status: n.status });
}
