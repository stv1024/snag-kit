// Snag Kit 的网页客户端：批注模式（采集浮层）。玩的时候看到瑕疵，按批注键（默认 P）或左下角的笔按钮：画面被截下来，
// 世界停住；在截图上圈画，写下现象，发给 Snag 后端（docs/protocol.md），同时带上那一刻的现场。
// 重拍：批注模式藏起来，应用接着走，再按 P 重新截图。
// dev（opts.dev）：发给 dev server 的 /__snag/api/v1（vite/index.js 带上令牌和代码版本），卡片列出最近的批注和回复。
// 发布版：直接发给后端（匿名），项目可以要求填写昵称，卡片只列这个玩家自己的批注，不显示回复。
//
// 必填 project。api 可覆盖默认地址。应用可以按需提供以下选项。
//   canvas          主画布（WebGL）。应用每帧画完后调 snag.drawn()，截图在浏览器显示这一帧之前读它；不调时直接读
//   enabled()       现在能不能进批注模式；button()：笔按钮显示不显示
//   context()       现场：{ app, page, repro, errors, code }（协议 §3）。按批注键的那一刻读
//   headline(ctx)   卡片头上的一行现场摘要，也存进批注
//   pick(x, y)      屏幕上一点（CSS px）下面的东西，存进圈画的 pick；有 label 时批注页显示它
//   screenPoints(ctx)  截图上的命名点 { 名称: [[x, y], …] }（CSS px），圈画记下圈到了哪些（inside）
//   onFreeze(on)    世界停住 / 接着走（例如把声音静下来）。应用自己也看 snag.frozen，停住时不更新世界
//   code            发布版：打包时的代码版本 { branch, commit, dirty, built }
const VERSION = '0.2.0';
// Vite replaces this constant at build time. Without a plugin, use the app's own origin.
const PUBLIC_API = typeof __SNAG_PUBLIC_API__ === 'string' ? __SNAG_PUBLIC_API__ : '/snag/api/v1';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const icon = (d) => `<svg viewBox="0 0 20 20" aria-hidden="true"><path d="${d}"/></svg>`;
const TOOLS = [
  { k: 'pen', key: '1', zh: '笔', en: 'Pen', svg: icon('M3 15c3-1 4-6 7-6s2 5 7 3') },
  { k: 'arrow', key: '2', zh: '箭头', en: 'Arrow', svg: icon('M4 16 15 5M8 5h7v7') },
  { k: 'box', key: '3', zh: '框', en: 'Box', svg: icon('M3.5 5h13v10h-13z') },
  { k: 'ring', key: '4', zh: '圈', en: 'Ring', svg: icon('M10 4.5c4 0 7 2.4 7 5.5s-3 5.5-7 5.5-7-2.4-7-5.5 3-5.5 7-5.5z') },
];
// [key, colour, the name kept in the snag (Chinese: for the agents), English]
const COLORS = [['red', '#ff3b30', '红', 'Red'], ['yellow', '#ffd60a', '黄', 'Yellow'], ['cyan', '#35d0ff', '青', 'Cyan']];
const PEN = 'M12.5 3.5 16.5 7.5 7 17H3v-4zM10.5 5.5l4 4';
const WIDTH = 4;            // CSS px of a mark's line
const PEN_STEP = 3;         // CSS px between two kept points of a pen stroke
const LOG_MAX = 60;         // console errors and warnings kept for the snag
const TIMES = 180;          // frame times kept for the snag
const GIVE_UP_MS = 2500;    // the second Esc or 取消 within this throws the snag away
const FRAME_WAIT_MS = 600;  // no drawn() in this long (or the app does not call it): read the canvas as it is
const MAX_SIDE = 2560;      // the screenshot's longer side at most (px), and a JPEG of this quality
const JPEG = 0.85;

// Avoid backdrop-filter on the pen button while the WebGL canvas is animating.
const CSS = `
  .snag-btn { position: fixed; left: 14px; bottom: 14px; z-index: 41; display: flex; align-items: center; gap: 6px; padding: 6px 9px;
    border: 1px solid rgba(255,255,255,.22); border-radius: 9px; background: rgba(6,24,34,.5); color: #fff; opacity: .6; cursor: pointer;
    font: 500 12px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif; transition: opacity .2s, background .2s; }
  .snag-btn:hover { opacity: 1; background: rgba(6,24,34,.6); }
  .snag-btn[hidden] { display: none; }
  .snag-btn svg { width: 16px; height: 16px; }
  .snag-btn kbd { padding: 0 5px; border: 1px solid rgba(255,255,255,.5); border-radius: 4px; font: inherit; font-size: 11px; line-height: 16px; }
  @media (hover: none) { .snag-btn kbd { display: none; } }
  .snag-toast { position: fixed; left: 50%; bottom: 120px; transform: translateX(-50%); z-index: 101; padding: 7px 14px; border-radius: 8px;
    background: rgba(120,40,30,.92); color: #fff; font: 13px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif; pointer-events: none;
    transition: opacity .3s; }
  .snag-toast.ok { background: rgba(14,70,64,.92); }
  .snag-toast[hidden] { display: block; opacity: 0; }
  #snag { position: fixed; inset: 0; z-index: 100; display: none; --sn: #ffc861; --line: rgba(255,255,255,.14); --muted: #9fb4bb; --text: #eef6f8;
    font: 13px/1.5 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif; color: var(--text); }
  #snag[data-mode="draw"], #snag[data-mode="aim"] { display: block; }
  #snag[data-mode="aim"] { pointer-events: none; }
  #snag[data-mode="draw"] .snag-aim, #snag[data-mode="aim"] > :not(.snag-aim) { display: none; }
  #snag[data-mode="draw"]::after { content: ''; position: absolute; inset: 0; box-shadow: inset 0 0 0 3px var(--sn); pointer-events: none; }
  #snag .snag-shot, #snag .snag-ink { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  #snag .snag-ink { cursor: crosshair; touch-action: none; }
  #snag.noshot .snag-shot { filter: grayscale(1) brightness(.45); }
  #snag button { position: relative; font: inherit; cursor: pointer; }
  #snag svg, .snag-btn svg { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  #snag svg { width: 18px; height: 18px; }
  #snag kbd { margin-left: 6px; padding: 0 4px; border: 1px solid rgba(255,255,255,.4); border-radius: 4px; font: inherit; font-size: 10px; opacity: .8; }
  #snag .snag-tools { display: flex; align-items: center; gap: 3px; padding: 3px; border-radius: 9px; background: rgba(0,0,0,.25); }
  #snag .snag-tools i { width: 1px; height: 20px; margin: 0 3px; background: var(--line); }
  #snag .tool, #snag .undo, #snag .clear { width: 32px; height: 28px; display: flex; align-items: center; justify-content: center; padding: 0;
    background: none; color: var(--muted); border: 1px solid transparent; border-radius: 7px; }
  #snag .tool kbd { display: none; }
  #snag .tool:hover, #snag .undo:hover:not(:disabled), #snag .clear:hover:not(:disabled) { color: var(--text); border-color: var(--line); }
  #snag .tool.on { color: #fff; background: rgba(255,200,97,.18); border-color: var(--sn); }
  #snag .undo:disabled, #snag .clear:disabled { opacity: .3; cursor: default; }
  #snag .color { width: 22px; height: 22px; margin: 0 2px; padding: 0; border-radius: 50%; background: var(--c); border: 2px solid rgba(0,0,0,.4); }
  #snag .color.on { box-shadow: 0 0 0 2px #fff; }
  #snag .snag-card { position: absolute; right: 16px; top: 16px; width: 360px; max-width: calc(100vw - 32px); display: flex; flex-direction: column; gap: 8px; padding: 10px;
    background: rgba(6,24,34,.9); border: 1px solid rgba(255,200,97,.45); border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.45);
    -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px); }
  #snag .snag-head { display: flex; align-items: baseline; gap: 8px; cursor: move; user-select: none; touch-action: none; }
  #snag .snag-head b { font-size: 14px; color: var(--sn); white-space: nowrap; }
  #snag .snag-head span { flex: 1; min-width: 0; color: var(--muted); font-size: 12px; text-align: right; font-variant-numeric: tabular-nums;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #snag textarea { height: 110px; resize: vertical; padding: 8px 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.2); background: rgba(0,0,0,.35);
    color: var(--text); font: inherit; font-size: 14px; outline: none; }
  #snag textarea:focus, #snag .snag-nick:focus { border-color: var(--sn); }
  #snag textarea.nudge, #snag .snag-nick.nudge { animation: snag-nudge .3s; }
  #snag .snag-nick { padding: 5px 10px; border-radius: 8px; border: 1px solid rgba(255,255,255,.2); background: rgba(0,0,0,.35);
    color: var(--text); font: inherit; outline: none; }
  #snag .snag-nick[hidden] { display: none; }
  @keyframes snag-nudge { 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
  #snag .snag-row { display: flex; align-items: center; gap: 6px; }
  #snag .snag-row .sp { flex: 1; }
  #snag .snag-keep { display: flex; align-items: center; gap: 5px; color: var(--muted); font-size: 12px; cursor: pointer; user-select: none; }
  #snag .snag-keep input { accent-color: var(--sn); margin: 0; }
  #snag .snag-row button { border-radius: 8px; padding: 5px 11px; border: 1px solid rgba(255,255,255,.2); background: none; color: var(--muted); }
  #snag .snag-row button:hover { color: var(--text); border-color: rgba(255,255,255,.5); }
  #snag .snag-cancel.warn { color: #fff; background: #7a2b22; border-color: #e08a6a; }
  #snag .snag-save { background: #b0791a !important; border-color: transparent !important; color: #fff !important; }
  #snag .snag-save:hover { background: #c98c22 !important; }
  #snag .snag-save:disabled { opacity: .5; cursor: default; }
  #snag .snag-list { display: flex; flex-direction: column; gap: 2px; font-size: 11px; }
  #snag .snag-list:empty { display: none; }
  #snag .snag-list a { display: flex; flex-wrap: wrap; gap: 0 6px; padding: 3px 6px; border-radius: 5px; color: var(--text); text-decoration: none; }
  #snag .snag-list a:hover { background: rgba(255,255,255,.06); }
  #snag .snag-list a b { color: var(--muted); font-weight: normal; font-variant-numeric: tabular-nums; }
  #snag .snag-list a.open b::before { content: '● '; color: var(--sn); }
  #snag .snag-list a.done b::before { content: '✓ '; color: #7ff0e0; }
  #snag .snag-list a span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #snag .snag-list a i { flex-basis: 100%; padding-left: 14px; font-style: normal; color: #a8e6d8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #snag .snag-list a.all { color: var(--muted); justify-content: flex-end; }
  #snag .snag-aim { position: absolute; left: 50%; top: 56px; transform: translateX(-50%); display: flex; gap: 6px; padding: 5px; pointer-events: auto;
    background: rgba(6,24,34,.85); border: 1px solid var(--sn); border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.35); }
  #snag .snag-aim button { padding: 5px 14px; border-radius: 7px; border: 1px solid var(--line); background: none; color: var(--text); }
  #snag .snag-shoot { background: #b0791a !important; border-color: transparent !important; }
`;

export class Snag {
  constructor({
    project, dev = false, api, inbox, lang = 'zh', key = 'KeyP', keyLabel = 'P', canvas = null,
    enabled = () => true, button = () => true, context = () => ({}), headline = () => '', pick = null, screenPoints = null,
    onFreeze = null, code = null, maxSide = MAX_SIDE,
  }) {
    if (!project) throw new Error('snag: project');
    Object.assign(this, { project, dev, lang, key, keyLabel, canvas, enabled, button, context, headline, pick, screenPoints, onFreeze, code, maxSide });
    this.api = (api || (dev ? '/__snag/api/v1' : PUBLIC_API)).replace(/\/+$/, '');
    this.inbox = inbox ?? (dev ? '/__snag/' : null);
    this.snags = `${this.api}/projects/${project}/snags`;
    this.mode = null;               // null | 'draw' | 'aim' (重拍: the app goes on, the shot waits)
    this.tool = localStorage.getItem('snag.tool') || 'pen';
    this.color = localStorage.getItem('snag.color') || 'red';
    this.marks = [];
    this.undone = [];
    this.log = [];
    this.times = new Float32Array(TIMES);
    this.head_ = 0;
    this.unlockedAt = 0;
    this.catchLog();
    const css = document.createElement('style');
    css.textContent = CSS;
    document.head.appendChild(css);
    const b = (this.btn = document.createElement('button'));
    b.className = 'snag-btn';
    b.title = this.t('批注', 'Feedback');
    b.setAttribute('aria-label', b.title);
    b.innerHTML = `${icon(PEN)}<kbd>${esc(keyLabel)}</kbd>`;
    b.hidden = true;
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the keyboard on the app
    b.addEventListener('click', (e) => { e.stopPropagation(); this.open(); });
    document.body.appendChild(b);
    // before the app's own keys: a key the mode takes goes no further
    addEventListener('keydown', (e) => { if (this.onKey(e)) e.stopImmediatePropagation(); }, true);
    document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) this.unlockedAt = performance.now(); });
    this.loop();
  }

  t(zh, en) { return this.lang === 'en' ? en : zh; }
  get active() { return this.mode !== null; }
  // the world stops from the frame of the screenshot on, while the screenshot is on screen
  get frozen() { return this.mode === 'draw' || !!this.hold; }
  syncFreeze() {
    if (this.frozen === !!this.wasFrozen) return;
    this.wasFrozen = this.frozen;
    this.onFreeze?.(this.frozen);
  }

  // every frame: the frame time (not while frozen), the pen button
  loop() {
    let last = performance.now();
    const step = (now) => {
      if (!this.frozen) {
        this.times[this.head_] = now - last;
        this.head_ = (this.head_ + 1) % TIMES;
      }
      last = now;
      const show = !this.mode && guardCall(() => this.enabled() && this.button(), false);
      if (this.btn.hidden === show) this.btn.hidden = !show;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  // right after the app draws a frame: the screenshot reads it before the browser shows it
  drawn() { if (this.grab && this.canvas) this.grab(this.canvas); }

  // Console errors and warnings, and uncaught errors: sent with each snag.
  catchLog() {
    const push = (level, text) => {
      this.log.push({ real: Date.now() / 1000, level, text: String(text).slice(0, 600) });
      if (this.log.length > LOG_MAX) this.log.shift();
    };
    const fmt = (a) => (a instanceof Error ? a.stack || a.message : typeof a === 'object' ? safeJson(a) : String(a));
    for (const level of ['error', 'warn']) {
      const orig = console[level].bind(console);
      console[level] = (...args) => { push(level, args.map(fmt).join(' ')); orig(...args); };
    }
    addEventListener('error', (e) => push('error', `${e.message} @ ${e.filename}:${e.lineno}`));
    addEventListener('unhandledrejection', (e) => push('error', 'unhandled: ' + fmt(e.reason)));
  }

  // ---------- open, close ----------
  async open() {
    if (this.mode || this.busy || !guardCall(() => this.enabled(), false)) return;
    this.busy = true;
    this.opened = { real: Date.now() / 1000, perf: Math.round(performance.now()) };
    this.lockedEl = document.pointerLockElement;
    const shot = this.capture();           // (the UI is copied now, before the mouse is freed)
    document.exitPointerLock?.();
    try { await shot; } finally { this.busy = false; }
    this.ta.value = '';
    this.giveUpAt = 0;
    this.setMode('draw');
    this.fillHead();
    this.focus();
  }
  // the text; a player without a nickname yet: the nickname first
  focus() { (!this.nick.hidden && !this.nick.value.trim() ? this.nick : this.ta).focus(); }
  // Take the screenshot and the moment at it. Without a screenshot (it failed), the marks are drawn over
  // the stopped view, and only their places and what they are on are saved.
  async capture() {
    this.ctx = guardCall(() => this.context(), {}) || {};
    this.frames = this.frameStats();
    try { await this.shoot(); } catch (e) {
      console.error('snag: no screenshot', e);
      this.toast(this.t('没拍到截图：', 'No screenshot: ') + (e.message || e));
      this.base = null;
      this.image = { w: innerWidth, h: innerHeight, scale: 1, ui: false };
      this.W = innerWidth; this.H = innerHeight;
      this.screen = {};
    }
    this.build();
    const shown = this.root.querySelector('.snag-shot'), now = this.base || document.createElement('canvas');
    if (shown !== now) { now.className = 'snag-shot'; shown.replaceWith(now); }
    const keep = this.root.querySelector('.snag-keep input');
    keep.disabled = !this.base;
    keep.checked = !!this.base;
    this.root.classList.toggle('noshot', !this.base);
    this.marks = []; this.undone = [];
  }
  relock() { if (this.lockedEl?.isConnected) this.lockedEl.requestPointerLock?.()?.catch?.(() => {}); }
  close() {
    this.setMode(null);
    document.activeElement?.blur();
    this.base = null;
    // the mouse back to the app, as before P (a click or a key just now lets the page take it)
    this.relock();
  }
  cancel() {
    const has = this.ta.value.trim() || this.marks.length;
    if (has && performance.now() - this.giveUpAt > GIVE_UP_MS) {
      this.giveUpAt = performance.now();
      const b = this.root.querySelector('.snag-cancel');
      b.classList.add('warn');
      b.textContent = this.t('放弃', 'Discard');
      clearTimeout(this.giveUpH);
      this.giveUpH = setTimeout(() => this.syncCancel(), GIVE_UP_MS);
      return;
    }
    this.close();
  }
  syncCancel() {
    const b = this.root?.querySelector('.snag-cancel');
    if (b) { b.classList.remove('warn'); b.textContent = this.t('取消', 'Cancel'); }
  }
  setMode(mode) {
    this.mode = mode;
    if (mode !== 'draw') this.hold = false;
    if (this.root) {
      this.root.dataset.mode = mode || '';
      this.syncCancel();
      if (mode === 'draw') this.paint();
    }
    this.syncFreeze();
  }
  // 重拍: hide the mode and let the app go on; P or 拍 takes the new screenshot, × or Esc goes back.
  aim() {
    this.setMode('aim');
    document.activeElement?.blur();
    this.relock();
  }
  async reshoot() {
    if (this.busy) return;
    this.busy = true;
    this.lockedEl = document.pointerLockElement || this.lockedEl;
    const shot = this.capture();
    document.exitPointerLock?.();
    try { await shot; } finally { this.busy = false; }
    this.setMode('draw');
    this.fillHead();
    this.focus();
  }
  back() {
    if (!this.base && !this.marks.length && !this.ta.value.trim()) return this.close();
    document.exitPointerLock?.();
    this.setMode('draw');
    this.focus();
  }

  // Keys; true = taken (the app's own keys do not see it).
  onKey(e) {
    if (e.isComposing || e.keyCode === 229) return !!this.mode && this.mode !== 'aim';
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!this.mode) {
      if (e.code === this.key && plain && !e.repeat && !isField(e.target) && guardCall(() => this.enabled(), false)) { e.preventDefault(); this.open(); return true; }
      return false;
    }
    if (this.mode === 'aim') {
      if (isField(e.target)) return false;
      // (Esc with the mouse locked only frees it; the next one goes back)
      if (e.code === 'Escape' && !document.pointerLockElement && performance.now() - this.unlockedAt > 300) { e.preventDefault(); this.back(); return true; }
      if (e.code === this.key && plain && !e.repeat) { e.preventDefault(); this.reshoot(); return true; }
      return false;                                   // the app's keys move the player and the camera
    }
    if (e.key === 'Escape') { e.preventDefault(); this.cancel(); return true; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.save(); return true; }
    if (e.target === this.ta || e.target === this.nick) return true;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return true; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); this.redo(); return true; }
    const tool = TOOLS.find((x) => x.key === e.key);
    if (tool) this.setTool(tool.k);
    if (e.code === 'Space') e.preventDefault();
    return true;
  }

  // ---------- the screenshot ----------
  // The canvas (read right after it is drawn: drawn()), the UI over it (the page drawn through an SVG
  // foreignObject; left out when the browser cannot). Without a canvas: the UI alone, over the page's background.
  async shoot() {
    const W = (this.W = innerWidth), H = (this.H = innerHeight);
    this.image = null;
    const ui = this.grabUi(W, H).catch((e) => { console.warn('snag: no UI in the screenshot', e); return null; });
    const frame = this.canvas ? await this.grabFrame() : null;
    if (!frame) { this.hold = true; this.syncFreeze(); }
    this.screen = guardCall(() => this.screenPoints?.(this.ctx, W, H), null) || {};
    const scale = frame ? frame.width / W : Math.min(devicePixelRatio || 1, 2);
    const base = document.createElement('canvas');
    base.width = frame ? frame.width : Math.round(W * scale); base.height = frame ? frame.height : Math.round(H * scale);
    const ctx = base.getContext('2d');
    if (frame) ctx.drawImage(frame, 0, 0);
    else { ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#fff'; ctx.fillRect(0, 0, base.width, base.height); }
    const img = await ui;
    let withUi = false;
    if (img) {
      const c = document.createElement('canvas');
      c.width = base.width; c.height = base.height;
      const g = c.getContext('2d');
      g.drawImage(base, 0, 0);
      g.drawImage(img, 0, 0, c.width, c.height);
      try { g.getImageData(0, 0, 1, 1); withUi = true; } catch { /* tainted: keep the frame alone */ }
      if (withUi) ctx.drawImage(c, 0, 0);
    }
    if (!frame && !withUi) throw new Error(this.t('浏览器不允许截图', 'The browser does not allow it'));
    this.base = fit(base, this.maxSide);
    this.image = { w: W, h: H, scale: Math.round((this.base.width / W) * 1000) / 1000, ui: withUi };
  }
  grabFrame() {
    return new Promise((resolve) => {
      const read = (src) => {
        clearTimeout(h);
        this.grab = null;
        this.hold = true;
        this.syncFreeze();
        const c = document.createElement('canvas');
        c.width = src.width; c.height = src.height;
        c.getContext('2d').drawImage(src, 0, 0);
        resolve(c);
      };
      const h = setTimeout(() => read(this.canvas), FRAME_WAIT_MS);
      this.grab = read;
    });
  }
  // The page over the canvas, copied now (the copy is drawn later). Other canvases go in as pictures of what they show.
  async grabUi(W, H) {
    const css = [...document.styleSheets].map((s) => { try { return [...s.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } }).join('\n');
    const cs = getComputedStyle(document.body);
    // a <body> (the app's CSS may say body.x ...); its transform makes it the containing block of the fixed boxes
    const root = document.createElement('body');
    root.className = document.body.className;
    root.setAttribute('style', `position:relative;margin:0;width:${W}px;height:${H}px;overflow:hidden;transform:translateZ(0);` +
      `background:transparent;font:${cs.font};color:${cs.color}`);
    const style = document.createElement('style');
    style.textContent = css;
    root.appendChild(style);
    const skip = new Set([this.canvas, this.root, this.btn, this.toastEl]);
    for (const el of document.body.children) {
      if (skip.has(el) || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
      if (getComputedStyle(el).display === 'none') continue;
      const c = el.cloneNode(true);
      const from = el.querySelectorAll('input, textarea, select'), to = c.querySelectorAll('input, textarea, select');
      from.forEach((f, i) => {                      // what was typed and picked is state, not markup: copy it over
        if (f.type === 'checkbox' || f.type === 'radio') { if (f.checked) to[i].setAttribute('checked', ''); else to[i].removeAttribute('checked'); }
        else if (f.tagName === 'TEXTAREA') to[i].textContent = f.value;
        else if (f.tagName === 'SELECT') to[i].options[f.selectedIndex]?.setAttribute('selected', '');
        else to[i].setAttribute('value', f.type === 'password' ? '' : f.value);
      });
      const cf = el.tagName === 'CANVAS' ? [el] : [...el.querySelectorAll('canvas')];
      const ct = c.tagName === 'CANVAS' ? [c] : [...c.querySelectorAll('canvas')];
      cf.forEach((f, i) => {
        const im = document.createElement('img');
        try { im.src = f.toDataURL(); } catch { /* tainted */ }
        im.setAttribute('style', (f.getAttribute('style') || '') + `;width:${f.clientWidth}px;height:${f.clientHeight}px`);
        im.className = f.className;
        if (ct[i] === c) root.appendChild(im);
        else ct[i].replaceWith(im);
      });
      if (c.tagName !== 'CANVAS') root.appendChild(c);
    }
    const xml = new XMLSerializer().serializeToString(root);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="100%" height="100%">${xml}</foreignObject></svg>`;
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await img.decode();
    return img;
  }

  // ---------- the mode's DOM ----------
  build() {
    if (this.root) return;
    const t = (zh, en) => this.t(zh, en);
    const el = (this.root = document.createElement('div'));
    el.id = 'snag';
    el.innerHTML = '<canvas class="snag-shot"></canvas><canvas class="snag-ink"></canvas>' +
      `<div class="snag-card"><div class="snag-head"><b>${t('批注', 'Feedback')}</b><span></span></div>` +
      '<div class="snag-tools">' +
      TOOLS.map((x) => `<button class="tool" data-k="${x.k}" title="${t(x.zh, x.en)}（${x.key}）" aria-label="${t(x.zh, x.en)}">${x.svg}<kbd>${x.key}</kbd></button>`).join('') +
      '<i></i>' + COLORS.map(([k, hex, zh, en]) => `<button class="color" data-c="${k}" title="${t(zh, en)}" aria-label="${t(zh, en)}" style="--c:${hex}"></button>`).join('') +
      `<i></i><button class="undo" title="${t('撤销', 'Undo')}（Ctrl+Z）" aria-label="${t('撤销', 'Undo')}">` + icon('M7 5 3 9l4 4M3 9h9a5 5 0 0 1 0 10h-2') + '</button>' +
      `<button class="clear" title="${t('清空', 'Clear')}" aria-label="${t('清空', 'Clear')}">` + icon('M5 5l10 10M15 5 5 15') + '</button></div>' +
      `<input class="snag-nick" maxlength="40" placeholder="${t('昵称', 'Nickname')}" title="${t('回访时用，存在这个浏览器里', 'So that we can find you again. Kept in this browser')}" hidden>` +
      `<textarea maxlength="4000" placeholder="${t('看到了什么', 'What did you see?')}"></textarea>` +
      `<div class="snag-row"><label class="snag-keep"><input type="checkbox" checked><span>${t('带截图', 'Screenshot')}</span></label>` +
      `<button class="snag-retake" title="${t(`回去，换个画面再按 ${this.keyLabel}`, `Go back: find a new view, then press ${this.keyLabel}`)}">${t('重拍', 'Retake')}</button><span class="sp"></span>` +
      `<button class="snag-cancel">${t('取消', 'Cancel')}</button><button class="snag-save" title="Ctrl+Enter">${this.dev ? t('保存', 'Save') : t('发送', 'Send')}<kbd>Ctrl+↵</kbd></button></div>` +
      '<div class="snag-list"></div></div>' +
      `<div class="snag-aim"><button class="snag-shoot">${t('拍', 'Shoot')}<kbd>${esc(this.keyLabel)}</kbd></button><button class="snag-back" aria-label="${t('回去', 'Back')}">×</button></div>`;
    document.body.appendChild(el);
    this.ta = el.querySelector('textarea');
    this.nick = el.querySelector('.snag-nick');
    this.nick.value = localStorage.getItem('snag.nick') || '';
    this.nick.onchange = () => localStorage.setItem('snag.nick', this.nick.value.trim());
    this.ink = el.querySelector('.snag-ink');
    for (const b of el.querySelectorAll('.tool')) b.onclick = () => this.setTool(b.dataset.k);
    for (const b of el.querySelectorAll('.color')) b.onclick = () => this.setColor(b.dataset.c);
    el.querySelector('.undo').onclick = () => this.undo();
    el.querySelector('.clear').onclick = () => { if (this.marks.length) { this.undone = []; this.marks = []; this.paint(); } };
    el.querySelector('.snag-keep input').onchange = (e) => el.classList.toggle('noshot', !e.target.checked);
    el.querySelector('.snag-retake').onclick = () => this.aim();
    el.querySelector('.snag-cancel').onclick = () => this.cancel();
    el.querySelector('.snag-save').onclick = () => this.save();
    el.querySelector('.snag-shoot').onclick = () => this.reshoot();
    el.querySelector('.snag-back').onclick = () => this.back();
    // the buttons do not keep the keyboard (Space would press them again)
    for (const b of el.querySelectorAll('button')) b.addEventListener('mousedown', (e) => e.preventDefault());
    this.dragCard(el.querySelector('.snag-card'), el.querySelector('.snag-head'));
    this.drawing(this.ink);
    addEventListener('resize', () => { if (this.mode === 'draw') this.paint(); });
    this.setTool(this.tool);
    this.setColor(this.color);
  }
  setTool(k) {
    if (!TOOLS.some((x) => x.k === k)) k = 'pen';
    this.tool = k;
    localStorage.setItem('snag.tool', k);
    for (const b of this.root?.querySelectorAll('.tool') || []) b.classList.toggle('on', b.dataset.k === k);
  }
  setColor(c) {
    if (!COLORS.some(([k]) => k === c)) c = 'red';
    this.color = c;
    localStorage.setItem('snag.color', c);
    for (const b of this.root?.querySelectorAll('.color') || []) b.classList.toggle('on', b.dataset.c === c);
  }
  dragCard(card, handle) {
    handle.onpointerdown = (e) => {
      if (e.button !== 0) return;
      const r = card.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      handle.setPointerCapture(e.pointerId);
      handle.onpointermove = (m) => {
        card.style.left = Math.max(0, Math.min(innerWidth - r.width, m.clientX - dx)) + 'px';
        card.style.top = Math.max(0, Math.min(innerHeight - 40, m.clientY - dy)) + 'px';
        card.style.right = 'auto';
      };
      handle.onpointerup = () => { handle.onpointermove = null; };
    };
  }
  // the back end's rules for this project (public, nickname), read once
  async config() {
    this.cfg ??= this.dev ? Promise.resolve({ public: true, nick: false })
      : fetch(`${this.api}/projects/${this.project}/config`).then((r) => r.json()).catch(() => null);
    const c = await this.cfg;
    if (!c) this.cfg = null;           // (off line: ask again next time)
    return c;
  }
  // The card's head: the number the snag will get (dev), where and when; then the last snags (a player: their own,
  // without internal replies).
  async fillHead() {
    const t = (zh, en) => this.t(zh, en);
    this.root.querySelector('.snag-head span').textContent = guardCall(() => this.headline(this.ctx), '') || '';
    this.root.querySelector('.snag-head b').textContent = t('批注', 'Feedback');
    const list = this.root.querySelector('.snag-list');
    const cfg = await this.config();
    this.nick.hidden = this.dev || cfg?.nick !== true;   // (no rules read: do not ask; the back end does not want it by default)
    if (!this.mode) return;
    if (!this.dev) {
      if (cfg && !cfg.public) { list.innerHTML = `<a class="all">${t('这个版本不能发批注', 'Feedback is off in this version')}</a>`; return; }
      let d;
      try { d = await (await fetch(`${this.snags}?author=${this.author()}`)).json(); } catch { d = null; }
      if (!this.mode) return;
      const st = { open: t('待跟进', 'Open'), done: t('已跟进', 'Followed up') };
      list.innerHTML = (d?.items || []).slice(0, 5).map((n) =>
        `<a class="${n.status === 'done' ? 'done' : 'open'}" title="${st[n.status] || ''}"><b>#${n.id}</b><span>${esc(n.text || t('（圈画）', '(drawing)'))}</span></a>`).join('');
      return;
    }
    let d;
    try { d = await (await fetch(this.snags)).json(); } catch { d = null; }
    if (!this.mode) return;
    if (d?.error === 'not found') d = { next: 1, open: 0, items: [] };     // the project's first snag
    if (!d?.items) {
      list.innerHTML = `<a class="all">${esc(d?.message || d?.error || '连不上 dev server 的批注代理（vite.config.js 里要有 snag()）')}</a>`;
      return;
    }
    this.root.querySelector('.snag-head b').textContent = `${t('批注', 'Snag')} #${d.next}`;
    const link = (id) => (this.inbox ? `href="${this.inbox}#${this.project}/${id}" target="_blank"` : '');
    const rows = d.items.slice(0, 5).map((n) =>
      `<a class="${n.status === 'done' ? 'done' : 'open'}" ${link(n.id)}>` +
      `<b>#${n.id}</b><span>${esc(n.text || '（圈画）')}</span>` + (n.reply ? `<i>${esc(n.reply)}</i>` : '') + '</a>');
    list.innerHTML = rows.length
      ? rows.join('') + `<a class="all" ${this.inbox ? `href="${this.inbox}#${this.project}" target="_blank"` : ''}>${t(`全部 ${d.items.length} 条 · 待跟进 ${d.open}`, `${d.items.length} total · ${d.open} open`)}</a>` : '';
  }

  // ---------- drawing (圈画) ----------
  // Marks are kept in CSS px of the screenshot; the ink canvas is drawn at the device pixel ratio.
  drawing(cv) {
    const at = (e) => {
      const r = cv.getBoundingClientRect();
      return [Math.round(((e.clientX - r.left) * this.W) / r.width), Math.round(((e.clientY - r.top) * this.H) / r.height)];
    };
    cv.onpointerdown = (e) => {
      if (e.button !== 0 || this.mode !== 'draw') return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      document.activeElement?.blur();
      const p = at(e);
      this.cur = { tool: this.tool, color: this.color, pts: [p, p] };
      this.paint();
    };
    cv.onpointermove = (e) => {
      const m = this.cur;
      if (!m) return;
      const p = at(e);
      if (m.tool === 'pen') {
        const q = m.pts[m.pts.length - 1];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= PEN_STEP) m.pts.push(p);
      } else m.pts[1] = p;
      this.paint();
    };
    const end = () => {
      const m = this.cur;
      this.cur = null;
      if (!m) return;
      const [x0, y0, x1, y1] = bbox(m.pts);
      if (Math.max(x1 - x0, y1 - y0) >= 6) { this.marks.push(shape(m)); this.undone = []; }
      this.paint();
    };
    cv.onpointerup = end;
    cv.onpointercancel = end;
  }
  undo() { if (this.marks.length) { this.undone.push(this.marks.pop()); this.paint(); } }
  redo() { if (this.undone.length) { this.marks.push(this.undone.pop()); this.paint(); } }
  paint() {
    const cv = this.ink, r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    const s = w / this.W;
    for (const m of this.marks) drawMark(ctx, m, s);
    if (this.cur) drawMark(ctx, shape(this.cur), s);
    this.root.querySelector('.undo').disabled = !this.marks.length;
    this.root.querySelector('.clear').disabled = !this.marks.length;
  }

  // What a mark is on: what the app has under its middle (an arrow: its tip), picked while the world still stands as
  // in the shot, and which of the screen points are in it.
  markInfo(m) {
    const [x, y] = m.tool === 'arrow' ? m.pts[1] : centre(m.box || bbox(m.pts));
    const info = { at: [x, y] };
    if (this.pick) info.pick = guardCall(() => this.pick((x * innerWidth) / this.W, (y * innerHeight) / this.H), null) ?? null;
    const [x0, y0, x1, y1] = m.tool === 'arrow' ? around(m.pts[1], 56) : pad(m.box || bbox(m.pts), 16);
    const inside = Object.entries(this.screen || {}).filter(([, pts]) => pts.some(([px, py]) => px >= x0 && px <= x1 && py >= y0 && py <= y1)).map(([k]) => k);
    if (inside.length) info.inside = inside;
    return info;
  }

  // ---------- saving ----------
  async save() {
    if (this.saving) return;
    const t = (zh, en) => this.t(zh, en);
    const text = this.ta.value.trim();
    if (!text && !this.marks.length) return nudge(this.ta);
    const nick = this.nick.value.trim();
    if (!this.nick.hidden && !nick) return nudge(this.nick);
    if (nick) localStorage.setItem('snag.nick', nick);
    const keep = this.root.querySelector('.snag-keep input').checked && !!this.base;
    const marks = this.marks.map((m) => ({ ...m, color_name: COLORS.find(([k]) => k === m.color)?.[2], ...this.markInfo(m) }));
    const btn = this.root.querySelector('.snag-save');
    this.saving = true; btn.disabled = true;
    const r = await this.body(text, marks, keep, nick)
      .then((body) => fetch(this.snags, { method: 'POST', body }))
      .then(async (res) => ({ status: res.status, ...(await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) }))
      .catch((e) => ({ error: String(e?.message || e) }));
    this.saving = false; btn.disabled = false;
    if (r.queued) {
      this.close();
      this.toast(t('后端连不上：批注先存在本机，联网后自动补传', 'Saved on this computer. It will be sent when the server is back'), true);
      return;
    }
    if (!r.id) {
      const REFUSED = {
        rate: t('发得太多了，过一会儿再试', 'Too many in a short time. Try again later'),
        nick: t('要填昵称', 'Type a nickname'),
        'too large': t('截图太大', 'The screenshot is too large'),
        project: t('这个版本不能发批注', 'Feedback is off in this version'),
      };
      const why = REFUSED[r.error] || r.message || r.error || '';
      this.toast((this.dev ? t('没保存', 'Not saved') : t('没发出去', 'Not sent')) + (why ? t('：', ': ') + why : ''));
      return;
    }
    this.last = r;
    this.close();
    this.toast(this.dev ? t(`批注 #${r.id} 已保存`, `Snag #${r.id} saved`) : t(`批注 #${r.id} 已发送，谢谢`, `Feedback #${r.id} sent. Thank you!`), true);
  }
  composite() {
    const c = document.createElement('canvas');
    c.width = this.base.width; c.height = this.base.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(this.base, 0, 0);
    for (const m of this.marks) drawMark(ctx, m, c.width / this.W);
    return c;
  }
  // multipart: the snag as JSON, the screenshots as JPEG files (protocol §3)
  async body(text, marks, keep, nick) {
    const form = new FormData();
    form.append('snag', JSON.stringify({ text, marks, ...this.moment(), author: { id: this.author(), nick: nick || null } }));
    if (keep) form.append('shot', await jpeg(this.composite()), 'shot.jpg');
    if (keep && marks.length) form.append('clean', await jpeg(this.base), 'clean.jpg');
    return form;
  }
  // this browser's own random id: one player's snags, under any nickname
  author() {
    let id = localStorage.getItem('snag.author');
    if (!id) {
      id = crypto.randomUUID?.() || [...crypto.getRandomValues(new Uint8Array(16))].map((x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('snag.author', id);
    }
    return id;
  }
  // The snag's own side of the moment, with the app's (context()).
  moment() {
    const { app, page, repro, errors, code } = this.ctx || {};
    return {
      source: this.dev ? 'dev' : 'prod',
      headline: guardCall(() => this.headline(this.ctx), '') || null,
      opened: this.opened, image: this.image, screen: this.screen,
      page: { url: location.href, ua: navigator.userAgent, size: [innerWidth, innerHeight], dpr: devicePixelRatio, ...page },
      frames: this.frames,
      log: this.log.slice(),
      ...(errors?.length && { errors }),
      ...((code || this.code) && { code: code || this.code }),
      ...(repro?.length && { repro }),
      ...(app && { app }),
      client: { name: 'snag-kit-web', version: VERSION },
    };
  }

  // the last frames before the screenshot
  frameStats() {
    const ts = [...this.times].filter((x) => x > 0);
    const avg = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : 0;
    return { n: ts.length, fps: avg ? Math.round(1000 / avg) : null, avg_ms: r1(avg), max_ms: r1(Math.max(0, ...ts)) };
  }

  toast(text, ok = false) {
    if (!this.toastEl) {
      this.toastEl = document.createElement('div');
      this.toastEl.className = 'snag-toast';
      document.body.appendChild(this.toastEl);
    }
    const el = this.toastEl;
    el.textContent = text;
    el.classList.toggle('ok', ok);
    el.hidden = false;
    clearTimeout(this.toastH);
    this.toastH = setTimeout(() => { el.hidden = true; }, ok ? 2200 : 5000);
  }
}

// ---------- marks ----------
const r1 = (n) => Math.round(n * 10) / 10;
function safeJson(a) { try { return JSON.stringify(a); } catch { return String(a); } }
function guardCall(fn, fallback) {
  try { return fn(); } catch (e) { console.warn('snag:', e); return fallback; }
}
function nudge(el) {
  el.focus();
  el.classList.remove('nudge'); void el.offsetWidth; el.classList.add('nudge');
}
const jpeg = (c) => new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error('toBlob'))), 'image/jpeg', JPEG));
// a copy no larger than `side` on its longer side
function fit(c, side) {
  const k = side / Math.max(c.width, c.height);
  if (k >= 1) return c;
  const o = document.createElement('canvas');
  o.width = Math.round(c.width * k); o.height = Math.round(c.height * k);
  const g = o.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(c, 0, 0, o.width, o.height);
  return o;
}
const isField = (t) => t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable
  || (t instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range'].includes(t.type));
function bbox(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}
const pad = ([x0, y0, x1, y1], d) => [x0 - d, y0 - d, x1 + d, y1 + d];
const around = ([x, y], d) => [x - d, y - d, x + d, y + d];
const centre = ([x0, y0, x1, y1]) => [Math.round((x0 + x1) / 2), Math.round((y0 + y1) / 2)];
// A drawn mark as it is kept: a pen keeps its points, an arrow its tail and tip, a box and a ring their box.
function shape(m) {
  if (m.tool === 'pen' || m.tool === 'arrow') return { tool: m.tool, color: m.color, pts: m.pts.map((p) => [...p]) };
  return { tool: m.tool, color: m.color, box: bbox(m.pts) };
}
function drawMark(ctx, m, s) {
  ctx.save();
  ctx.scale(s, s);
  ctx.lineWidth = WIDTH; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = COLORS.find(([k]) => k === m.color)?.[1] || COLORS[0][1];
  ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 3;
  ctx.beginPath();
  if (m.tool === 'pen') {
    const p = m.pts;
    ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 1; i < p.length - 1; i++) ctx.quadraticCurveTo(p[i][0], p[i][1], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
    ctx.lineTo(p[p.length - 1][0], p[p.length - 1][1]);
  } else if (m.tool === 'arrow') {
    const [[ax, ay], [bx, by]] = m.pts, a = Math.atan2(by - ay, bx - ax), h = Math.min(22, Math.hypot(bx - ax, by - ay) * 0.45);
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    ctx.moveTo(bx - h * Math.cos(a - 0.45), by - h * Math.sin(a - 0.45)); ctx.lineTo(bx, by);
    ctx.lineTo(bx - h * Math.cos(a + 0.45), by - h * Math.sin(a + 0.45));
  } else if (m.tool === 'box') {
    const [x0, y0, x1, y1] = m.box;
    ctx.rect(x0, y0, x1 - x0, y1 - y0);
  } else {
    const [x0, y0, x1, y1] = m.box;
    ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.max(1, (x1 - x0) / 2), Math.max(1, (y1 - y0) / 2), 0, 0, Math.PI * 2);
  }
  ctx.stroke();
  ctx.restore();
}
