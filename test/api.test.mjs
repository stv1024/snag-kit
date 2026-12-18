// Hermetic Worker + in-memory R2. Never contact a configured deployment.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { localWorker } from '../tools/local-worker.mjs';

const worker = await localWorker();
after(worker.stop);
const { token: TOKEN, api: API } = worker;
const PUB = 'demo';
const P = 'private-test';
const auth = { Authorization: `Bearer ${TOKEN}` };
const png = () => new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' });

async function post(project, snag, { token = true, shot = false } = {}) {
  const form = new FormData();
  form.append('snag', JSON.stringify(snag));
  if (shot) { form.append('shot', png(), 'shot.png'); form.append('clean', png(), 'clean.png'); }
  const r = await fetch(`${API}/projects/${project}/snags`, { method: 'POST', body: form, headers: token ? auth : {} });
  return { status: r.status, body: await r.json() };
}
const get = async (path, token = true) => { const r = await fetch(API + path, { headers: token ? auth : {} }); return { status: r.status, body: await r.json() }; };

test('trusted: a new project, numbers from 1, files, list, reply', async () => {
  const a = await post(P, { text: 'first', marks: [], app: { x: 1 }, id: 99, status: 'done', trusted: false }, { shot: true });
  assert.equal(a.status, 201);
  assert.deepEqual(a.body, { project: P, id: 1 });
  const b = await post(P, { text: '', marks: [{ tool: 'box', box: [1, 2, 3, 4] }] });
  assert.equal(b.body.id, 2);

  const one = await get(`/projects/${P}/snags/1`);
  assert.equal(one.body.id, 1);
  assert.equal(one.body.status, 'open');            // the client's own id, status and trusted are thrown away
  assert.equal(one.body.trusted, true);
  assert.equal(one.body.schema, 1);
  assert.deepEqual(one.body.app, { x: 1 });
  assert.equal(one.body.shot, 'shot.png');
  const f = await fetch(`${API}/projects/${P}/snags/1/files/shot.png`, { headers: auth });
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'image/png');

  const list = await get(`/projects/${P}/snags`);
  assert.equal(list.body.next, 3);
  assert.equal(list.body.open, 2);
  assert.deepEqual(list.body.items.map((x) => x.id), [2, 1]);

  const r = await fetch(`${API}/projects/${P}/snags/1/replies`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'fixed', status: 'done', by: 'test' }) });
  assert.deepEqual(await r.json(), { project: P, id: 1, status: 'done' });
  const after = await get(`/projects/${P}/snags?status=open`);
  assert.deepEqual(after.body.items.map((x) => x.id), [2]);
  const done = await get(`/projects/${P}/snags/1`);
  assert.equal(done.body.replies[0].text, 'fixed');

  const projects = await get('/projects');
  assert.ok(projects.body.items.some((x) => x.project === P && x.total === 2 && x.open === 1));
});

test('anonymous: only public projects, author and nickname, own list without replies', async () => {
  assert.equal((await post(P, { text: 'x', author: { id: 'abcdefgh1', nick: 'n' } }, { token: false })).status, 403);
  assert.equal((await post(PUB, { text: 'x' }, { token: false })).body.error, 'author');
  assert.equal((await post(PUB, { text: 'no nickname', author: { id: 'abcdefgh1' } }, { token: false })).status, 201);
  assert.equal((await post(PUB, { author: { id: 'abcdefgh1', nick: 'n' } }, { token: false })).body.error, 'empty');
  const me = `me-${Date.now()}`;
  const a = await post(PUB, { text: 'from a player', author: { id: me, nick: '小明' } }, { token: false });
  assert.equal(a.status, 201);
  const mine = await get(`/projects/${PUB}/snags?author=${me}`, false);
  assert.deepEqual(mine.body.items.map((x) => x.id), [a.body.id]);
  assert.deepEqual(Object.keys(mine.body.items[0]).sort(), ['created', 'id', 'status', 'text']);
  assert.equal((await get(`/projects/${PUB}/snags`, false)).status, 401);
  assert.equal((await get(`/projects/${PUB}/snags/${a.body.id}`, false)).status, 401);
  const cfg = await get(`/projects/${PUB}/config`, false);
  assert.equal(cfg.body.public, true);
  assert.equal(cfg.body.nick, false);
  assert.equal((await get(`/projects/${P}/config`, false)).body.public, false);
});

test('errors: wrong token, bad status, no such snag, CORS', async () => {
  assert.equal((await fetch(`${API}/projects`, { headers: { Authorization: 'Bearer nope' } })).status, 401);
  const r = await fetch(`${API}/projects/${P}/snags/1/replies`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'closed' }) });
  assert.equal(r.status, 400);
  assert.equal((await get(`/projects/${P}/snags/999`)).status, 404);
  const o = await fetch(`${API}/projects/${P}/snags`, { method: 'OPTIONS' });
  assert.equal(o.status, 204);
  assert.equal(o.headers.get('access-control-allow-origin'), '*');
});
