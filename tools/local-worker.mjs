import { randomUUID } from 'node:crypto';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

// Isolate demos and tests from Wrangler state, user credentials and production storage.
export async function localWorker() {
  const token = randomUUID();
  const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1',
    compatibilityDate: '2026-11-04',
    modules: [
      { type: 'ESModule', path: 'worker/index.js' },
      { type: 'Text', path: 'worker/inbox.html' },
    ],
    bindings: { SNAG_TOKEN: token, PUBLIC_PROJECTS: { demo: {} } },
    r2Buckets: ['SNAGS'],
  }));
  const api = new URL('/snag/api/v1', await mf.ready).href;
  return { api, token, stop: () => mf.dispose() };
}
