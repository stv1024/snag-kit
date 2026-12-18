import { createServer } from 'vite';
import { snag } from '../vite/index.js';
import { localWorker } from './local-worker.mjs';

const worker = await localWorker();
process.env.SNAG_API = worker.api;
process.env.SNAG_TOKEN = worker.token;
const server = await createServer({
  root: 'demo',
  configFile: false,
  envDir: false,
  plugins: [snag()],
  server: { host: '127.0.0.1', fs: { allow: ['.', '../client'] } },
});
await server.listen();
server.printUrls();
console.log('Press P to annotate. Open /__snag/ to review. Data lasts until the server stops.');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
  await server.close();
  await worker.stop();
});
