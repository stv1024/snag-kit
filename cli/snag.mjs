#!/usr/bin/env node
// 批注（Snag）的 Agent 工具：列出、查看、回复。协议见 docs/protocol.md，跟进的做法见 docs/agent.md。
//
//   npx snag                       这个项目待跟进的批注（--all：全部）
//   npx snag show 12               一条批注的全部信息；snag.json 和截图下载到 ~/.snag/cache/<部署>/<项目>/12/
//   npx snag reply 12 "…"          回复，不改状态
//   npx snag done 12 "…"           写结论，改成已跟进
//   npx snag reopen 12 ["…"]       改回待跟进
//   npx snag projects              所有项目和待跟进的条数
//
// 项目：仓库里的 snag.json 或 package.json 的 "snag"（lib/node.mjs），--project <项目> 可改。
// --by <名字>：回复人（默认是当前分支名）。--json：show 只打印原始 JSON。
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { apiBase, branch, call, dataDir, projectConfig, STATUS } from '../lib/node.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? !!args.splice(i, 1) : false; };
const projectArg = opt('--project'), byArg = opt('--by');
const all = flag('--all'), raw = flag('--json');
const [cmd = 'list', idArg, ...rest] = args;
const TOOL = { pen: '笔', arrow: '箭头', box: '框', ring: '圈' };
const USAGE = '用法：npx snag [list|show|reply|done|reopen|projects] [编号] ["文字"] [--all] [--project 项目] [--by 名字] [--json]';

const die = (msg) => { console.error(msg); process.exit(1); };
const project = projectArg || projectConfig()?.project;
if (project && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) die('Invalid Snag project name');
if (!project && cmd !== 'projects') die('不知道是哪个项目：在仓库根目录放 snag.json（{ "project": "…" }），或加 --project <项目>');

async function get(path, init) {
  let r;
  try { r = await call(path, init); } catch (e) { die(e.message); }
  const d = r.headers.get('content-type')?.includes('json') ? await r.json() : null;
  if (r.status === 404) return null;
  if (!r.ok) die(`${apiBase()}${path}：HTTP ${r.status} ${d?.error || ''} ${d?.message || ''}`);
  return d;
}

const cacheDir = (id) => join(dataDir('cache'), project, String(id));
// snag.json and the images, into ~/.snag/cache/<project>/<n>/ (the paths that show prints are there)
async function fetchSnag(id) {
  const n = await get(`/projects/${project}/snags/${id}`);
  if (!n) return null;
  const to = cacheDir(id);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, 'snag.json'), JSON.stringify(n, null, 1));
  for (const f of [n.shot, n.clean].filter(Boolean)) {
    if (!/^(shot|clean)\.(jpg|png|webp)$/.test(f)) die("Invalid screenshot name");
    const r = await call(`/projects/${project}/snags/${id}/files/${f}`);
    if (r.ok) writeFileSync(join(to, f), Buffer.from(await r.arrayBuffer()));
  }
  return n;
}
async function need() {
  const id = Number(idArg);
  const n = Number.isInteger(id) && id > 0 ? await fetchSnag(id) : null;
  if (!n) die(`没有批注 ${project} #${idArg}`);
  return n;
}

async function list() {
  const d = await get(`/projects/${project}/snags`);
  if (!d) die(`${project} 还没有批注（${apiBase()}）`);
  const snags = d.items.filter((n) => all || n.status === 'open').reverse();
  console.log(`${project}：${all ? '全部' : '待跟进'} ${snags.length} 条` + (all ? '' : `（全部 ${d.total} 条，--all 看全部）`));
  for (const n of snags) {
    const who = n.nick ? `  ${n.nick}${n.country ? `（${n.country}）` : ''}` : '';
    console.log(`\n#${n.id}  ${STATUS[n.status] || n.status}  ${n.created}  ${n.source || ''}${who}${n.shot ? '  [截图]' : ''}`);
    if (n.headline) console.log(`  ${n.headline}`);
    console.log('  ' + (n.text || '（只有圈画）').replace(/\n/g, '\n  '));
    if (n.reply) console.log(`  → ${n.reply.split('\n')[0]}`);
  }
}

async function projects() {
  const d = await get('/projects');
  for (const p of d?.items || []) console.log(`${p.project}  待跟进 ${p.open} / 全部 ${p.total}`);
}

const resolveUrl = (href, base) => { try { return new URL(href, base).href; } catch { return href; } };
function show(n) {
  if (raw) return console.log(JSON.stringify(n, null, 1));
  const code = n.code || {}, page = n.page || {}, dir = cacheDir(n.id);
  const out = [];
  const say = (...a) => out.push(a.join(' '));
  say(`${project} #${n.id}  ${STATUS[n.status] || n.status}  ${n.created}  ${n.source || ''}`);
  if (n.author?.nick) say(`写的人：${n.author.nick}（玩家 id ${n.author.id}${n.country ? `，${n.country}` : ''}）`);
  if (n.headline) say(n.headline);
  say('');
  say(n.text || '（没写字，只有圈画）');
  say('');
  if (n.shot) say(`截图：${join(dir, n.shot)}` + (n.clean ? `\n原图（没有圈画）：${join(dir, n.clean)}` : ''));
  else say('截图：没有（没勾选「带截图」，或没拍到）');
  if (n.image) say(`截图尺寸：${n.image.w}×${n.image.h} × ${n.image.scale}，${n.image.ui ? '带界面' : '只有画布'}`);
  if (n.marks?.length) {
    say('\n圈画（坐标是截图的逻辑尺寸）：');
    for (const [i, m] of n.marks.entries()) {
      const geo = m.box ? `框 [${m.box}]` : `点 ${m.pts.length} 个，${m.tool === 'arrow' ? `尾 [${m.pts[0]}] → 尖 [${m.pts[1]}]` : `从 [${m.pts[0]}] 到 [${m.pts.at(-1)}]`}`;
      say(`  ${i + 1}. ${m.color_name || m.color}${TOOL[m.tool] || m.tool}  ${geo}`);
      const where = m.tool === 'arrow' ? '尖' : '中间';
      if (m.pick) say(`     ${where} [${m.at}] 下面：${m.pick.label ? m.pick.label + '  ' : ''}${JSON.stringify(m.pick)}`);
      else if (m.pick === null) say(`     ${where} [${m.at}] 下面：没拾取到东西`);
      if (m.inside?.length) say(`     圈到了：${m.inside.join('、')}`);
    }
  }
  if (n.screen && Object.keys(n.screen).length) say(`截图上的点：${Object.entries(n.screen).map(([k, v]) => `${k} ${v.map((q) => `[${q}]`).join(' ')}`).join('；')}`);
  say('\n现场：');
  say(`  页面 ${page.url || ''} · ${(page.size || []).join('×')}${page.dpr ? ' @' + page.dpr : ''}`);
  const extra = Object.entries(page).filter(([k]) => !['url', 'ua', 'size', 'dpr'].includes(k));
  if (extra.length) say(`  ${extra.map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}`);
  if (page.ua) say(`  ${page.ua}`);
  if (n.frames) say(`  帧：${n.frames.fps} FPS，平均 ${n.frames.avg_ms} ms，最慢 ${n.frames.max_ms} ms（最近 ${n.frames.n} 帧）`);
  if (n.opened) say(`  按下批注键：${new Date(n.opened.real * 1000).toISOString()}（performance.now ${n.opened.perf} ms）`);
  if (n.repro?.length) {
    say(`\n重现（相对于 ${page.url || '页面地址'}；换成自己的 dev server 地址也可以）：`);
    for (const r of n.repro) say(`  ${r.label}：${r.href}\n    ${resolveUrl(r.href, page.url)}`);
  }
  if (code.commit) say(`\n代码：${code.branch} @ ${code.commit}${code.dirty?.length ? `，未提交的改动：${code.dirty.join(', ')}` : ''}${code.repo ? `（${code.repo}）` : ''}${code.built ? `（${code.built} 打包）` : ''}`);
  if (n.app) say(`\n应用的现场（app）：\n${Object.entries(n.app).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`).join('\n')}`);
  const errs = n.errors || [];
  if (errs.length) {
    say(`\n应用记下的错误 ${errs.length} 个：`);
    for (const e of errs) say(`  [${e.where}] ×${e.count} ${e.message}\n    ${String(e.stack || '').split('\n').slice(1, 4).join('\n    ')}`);
  }
  const log = n.log || [];
  if (log.length) {
    say(`\n控制台的 error / warn（最近 ${log.length} 条，下面是最后 20 条）：`);
    for (const l of log.slice(-20)) say(`  ${l.level} ${l.text.split('\n')[0]}`);
  }
  if (n.replies?.length) {
    say('\n回复：');
    for (const r of n.replies) say(`  ${r.at} ${r.by}（${STATUS[r.status] || r.status}）：${r.text.replace(/\n/g, '\n    ')}`);
  }
  say(`\nsnag.json：${join(dir, 'snag.json')}`);
  console.log(out.join('\n'));
}

if (cmd === 'list') await list();
else if (cmd === 'projects') await projects();
else if (cmd === 'show') show(await need());
else if (cmd === 'reply' || cmd === 'done' || cmd === 'reopen') {
  const text = rest.join(' ').trim();
  if (cmd === 'reply' && !text) die('回复不能是空的');
  const id = Number(idArg);
  if (!Number.isInteger(id) || id < 1) die(USAGE);
  const status = cmd === 'done' ? 'done' : cmd === 'reopen' ? 'open' : undefined;
  const body = { text: text || undefined, status, by: byArg || branch() || 'Agent' };
  const r = await get(`/projects/${project}/snags/${id}/replies`, { method: 'POST', body: JSON.stringify(body) });
  if (!r) die(`没有批注 ${project} #${id}`);
  console.log(`${project} #${r.id}：${STATUS[r.status]}${text ? '，已回复' : ''}`);
} else die(USAGE);
