// Node 端共用：项目配置、令牌、代码版本、调用接口。CLI（cli/snag.mjs）和 Vite 插件（vite/index.js）用。
//   项目：仓库根目录的 snag.json { "project": "demo" }，或 package.json 的 "snag": { "project": … }
//   地址：环境变量 SNAG_API，或文件 ~/.snag/api
//   令牌：环境变量 SNAG_TOKEN，或文件 ~/.snag/token
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// Only a public URL may enter the browser bundle. Never infer a trusted destination from a project file.
function setting(name) {
  const file = join(homedir(), '.snag', name);
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
}

export function normalizeApi(value) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('SNAG_API must be a public HTTPS URL (HTTP allowed on localhost) without credentials, query or fragment');
  }
  return url.href.replace(/\/+$/, '');
}

export function configuredApi() {
  const value = process.env.SNAG_API?.trim() || setting('api');
  return value ? normalizeApi(value) : null;
}

export function apiBase() {
  const api = configuredApi();
  if (!api) throw new Error('Set SNAG_API or ~/.snag/api before using the trusted API');
  return api;
}

// Separate offline submissions and downloaded screenshots by deployment, including across worktrees.
export function dataDir(kind) {
  const key = createHash('sha256').update(apiBase()).digest('hex').slice(0, 16);
  return join(homedir(), '.snag', kind, key);
}
export const STATUS = { open: '待跟进', done: '已跟进' };

const git = (cwd, ...args) => {
  try { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
};

// The project of the repository at cwd: { project, root } (root: where snag.json or package.json was found), or null.
export function projectConfig(cwd = process.cwd()) {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const f = join(d, 'snag.json');
    if (existsSync(f)) return { ...JSON.parse(readFileSync(f, 'utf8')), root: d };
    const pkg = join(d, 'package.json');
    if (existsSync(pkg)) {
      const s = JSON.parse(readFileSync(pkg, 'utf8')).snag;
      if (s?.project) return { ...s, root: d };
    }
    if (dirname(d) === d) return null;
  }
}

export function token() {
  const api = configuredApi();
  if (!api) return null;
  if (process.env.SNAG_TOKEN?.trim()) return process.env.SNAG_TOKEN.trim();
  // Do not forward a stored token when a shell overrides the deployment.
  const savedApi = setting('api');
  return savedApi && normalizeApi(savedApi) === api ? setting('token') || null : null;
}

// The code the app runs: branch, commit, the files changed and not committed.
export function codeInfo(cwd) {
  const dirty = git(cwd, '-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=no');
  return {
    repo: git(cwd, 'rev-parse', '--show-toplevel'),
    branch: git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD'),
    commit: git(cwd, 'rev-parse', '--short', 'HEAD'),
    // "XY path" (git() trimmed the first line's leading space)
    dirty: dirty ? dirty.split('\n').map((l) => l.trim().replace(/^\S+\s+/, '')) : [],
  };
}

export const branch = (cwd = process.cwd()) => git(cwd, 'rev-parse', '--abbrev-ref', 'HEAD');

// fetch() under the API base, with the token
export function call(path, init = {}) {
  const base = apiBase();
  const tok = token();
  if (!tok) throw new Error('Set SNAG_TOKEN for this API or configure matching ~/.snag/api and ~/.snag/token');
  const headers = { Authorization: `Bearer ${tok}`, ...init.headers };
  if (typeof init.body === 'string') headers['Content-Type'] ??= 'application/json';
  return fetch(base + path, { signal: AbortSignal.timeout(60 * 1000), ...init, headers });
}
