// Desk wheel / scrollbar matrix support (round 20261215, lane D2).
//
// The matrix runs the REAL wheel-routing code of the surface (cut out of the loaded source text by
// brace matching) against a tiny fake DOM, so a card kind that misses the unified Desk wheel rule
// (the 2732dac1 chat-card miss) fails here instead of in a person's hands. Nothing in this file
// names a product feature; the card kinds are read from the source.
// 임시 이름: 이 파일의 도우미 함수 이름(cutWheelCore, makeRouter 등)과 파일 이름은 모두 임시 이름이다.
import { readSurfaceSource } from './egdesk-surface-source.mjs';

// ---------------------------------------------------------------- source cutting

// Index of the brace that closes the one at `openIdx`. Skips comments, strings, templates, regex literals.
export function matchBrace(src, openIdx) {
  let depth = 0;
  let prev = '';
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') { const nl = src.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (ch === '/' && next === '*') { i = src.indexOf('*/', i + 2) + 1; prev = ''; continue; }
    if (ch === '\'' || ch === '"') {
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === '\\') i++;
      prev = ch; continue;
    }
    if (ch === '`') { i = skipTemplate(src, i); prev = ch; continue; }
    if (ch === '/' && /[(,=:[!&|?{};]/.test(prev || '(') ) {
      // regex literal
      let inClass = false;
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        else if (src[i] === '/' && !inClass) break;
      }
      prev = '/'; continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') { depth--; if (depth === 0) return i; }
    if (!/\s/.test(ch)) prev = ch;
  }
  throw new Error(`unbalanced braces from index ${openIdx}`);
}

function skipTemplate(src, startIdx) {
  for (let i = startIdx + 1; i < src.length; i++) {
    if (src[i] === '\\') { i++; continue; }
    if (src[i] === '`') return i;
    if (src[i] === '$' && src[i + 1] === '{') i = matchBrace(src, i + 1);
  }
  throw new Error('unterminated template');
}

// Text of the declaration that starts at the unique match of `header` through its closing brace
// (plus the trailing `;` of an arrow assignment when present).
export function cutBlock(src, header, { from = 0, nth = 0 } = {}) {
  const re = header instanceof RegExp ? new RegExp(header.source, header.flags.replace('g', '') + 'g') : null;
  let start = -1;
  if (re) {
    re.lastIndex = from;
    let m;
    for (let n = 0; (m = re.exec(src)); n++) { if (n === nth) { start = m.index; break; } }
  } else {
    start = src.indexOf(header, from);
  }
  if (start < 0) throw new Error(`block not found: ${header}`);
  const open = src.indexOf('{', start + (re ? 0 : header.length - 1));
  const close = matchBrace(src, open);
  let end = close + 1;
  if (src[end] === ';') end++;
  return { text: src.slice(start, end), start, end };
}

export function allBlocks(src, header) {
  const out = [];
  const re = new RegExp(header.source, header.flags.replace('g', '') + 'g');
  let m;
  while ((m = re.exec(src))) out.push(cutBlock(src, header, { from: m.index }));
  return out;
}

export const surfaceSource = () => readSurfaceSource();

// ---------------------------------------------------------------- card kind inventory

// Every card root the surface builds: the Desk Window shell callers (kind + className) and the roots
// built directly. Keyed by the root class, which is also the CSS identity.
export function collectCardRoots(src = surfaceSource()) {
  const roots = new Map();
  const add = (rootClass, via, extra = {}) => { if (!roots.has(rootClass)) roots.set(rootClass, { rootClass, via, ...extra }); };
  const re = /spawnDeskWindowShell\(\{/g;
  let m;
  while ((m = re.exec(src))) {
    const open = src.indexOf('{', m.index);
    const text = src.slice(open, matchBrace(src, open) + 1);
    const cls = /className:\s*(['"`])([^'"`]+)\1/.exec(text) || /className:\s*(`)\s*([\w-]+)/.exec(text); // a template className keeps its first token
    if (cls) add(cls[2].trim().split(/\s+/)[0], 'spawnDeskWindowShell', { kind: /kind:\s*(['"`])([^'"`]+)\1/.exec(text)?.[2] || '' });
  }
  const direct = /\bclass:\s*'(egd-canvas-card [^']*)'/g;
  while ((m = direct.exec(src))) {
    const tokens = m[1].split(/\s+/).filter(t => t !== 'egd-canvas-card' && t !== 'egd-desk-window');
    if (tokens.length) add(tokens[tokens.length - 1], 'direct');
  }
  return [...roots.values()];
}

// ---------------------------------------------------------------- fake DOM

const parseSimple = (sel) => {
  const part = sel.trim();
  if (/^#[\w-]+$/.test(part)) return { id: part.slice(1) };
  if (/^\.[\w-]+$/.test(part)) return { cls: part.slice(1) };
  if (/^[a-z][\w-]*$/.test(part)) return { tag: part };
  // R3-M1 (크롬 층 행): 층 모듈의 실제 매핑 함수가 쓰는 [name] / [name="value"] 한 개짜리 속성 선택자
  const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
  if (attr) return { attr: attr[1], value: attr[2] };
  throw new Error(`fake DOM supports only #id, .class, tag and [attr] / [attr="v"] selectors: ${sel}`);
};

export class FakeEl {
  constructor(tag = 'div', { id = '', classes = [], dataset = {}, hidden = false, attrs = {} } = {}) {
    this.localName = tag;
    this.id = id;
    this._classes = new Set(classes);
    this.dataset = { ...dataset };
    this._attrs = { ...attrs };
    this.children = [];
    this.parent = null;
    this._hidden = hidden;
    this.classList = {
      contains: (c) => this._classes.has(c),
      add: (...cs) => cs.forEach(c => this._classes.add(c)),
      remove: (...cs) => cs.forEach(c => this._classes.delete(c)),
    };
  }
  append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } return this; }
  get offsetParent() { return this._hidden ? null : this.parent; }
  // data-* reads the dataset (camelCase), like a real element
  getAttribute(name) {
    if (name in this._attrs) return this._attrs[name];
    if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
      if (key in this.dataset) return String(this.dataset[key]);
    }
    return null;
  }
  contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; }
  matches(sel) {
    return sel.split(',').some((part) => {
      const q = parseSimple(part);
      if (q.attr) { const v = this.getAttribute(q.attr); return q.value === undefined ? v !== null : v === q.value; }
      return q.id ? this.id === q.id : q.tag ? this.localName === q.tag : this._classes.has(q.cls);
    });
  }
  closest(sel) { for (let n = this; n; n = n.parent) if (n.matches(sel)) return n; return null; }
  querySelector(sel) {
    for (const k of this.children) { if (k.matches(sel)) return k; const hit = k.querySelector(sel); if (hit) return hit; }
    return null;
  }
}

// One card of the given root class, built the way its body is laid out in the source: the Chat card
// has its own `.egd-chat-card-body`; every Desk Window has `.egd-card-body`; Browser adds a capture
// shield (hidden while the card is active) and the page element.
export function buildCard(rootClass, id, { extraClasses = [] } = {}) {
  const root = new FakeEl('div', { id, classes: ['egd-canvas-card', rootClass, ...(rootClass === 'egd-settings-card' || rootClass === 'egd-board-missing' ? [] : ['egd-desk-window']), ...extraClasses] });
  const header = new FakeEl('div', { classes: ['egd-card-header'] });
  const isChat = rootClass === 'egd-chat-card';
  const body = new FakeEl('div', { classes: isChat ? ['egd-chat-card-body'] : ['egd-card-body'] });
  root.append(header, body);
  const parts = { root, header, body, content: null, wrap: null, page: null, capture: null, stage: null };
  if (rootClass === 'egd-browser-card') {
    parts.wrap = new FakeEl('div', { classes: ['egd-card-wrap'] });
    parts.page = new FakeEl('browser');
    parts.capture = new FakeEl('div', { classes: ['egd-card-body-capture'], hidden: true });
    body.append(parts.wrap, parts.capture);
    parts.wrap.append(parts.page);
    parts.content = parts.page;
  } else if (rootClass === 'egd-terminal-card') {
    parts.content = new FakeEl('iframe');
    body.append(parts.content);
  } else if (rootClass === 'egd-ontology-card') {
    parts.stage = new FakeEl('div', { classes: ['egd-ontology-stage'] });
    body.append(parts.stage);
    parts.content = parts.stage;
  } else {
    parts.content = new FakeEl('div', { classes: ['scroller'] });
    body.append(parts.content);
  }
  return parts;
}

// ---------------------------------------------------------------- the real code, under a fake DOM

// Compile cut-out source against an environment. Unknown identifiers read as `undefined` (so a
// `typeof optionalHook === 'function'` guard keeps its meaning) and a call into one throws loudly.
export function compileInEnv(prelude, body, env) {
  const factory = new Function('env', `${prelude}\nwith (env) {\n${body}\n}`);
  const guarded = new Proxy(env, {
    has: (t, k) => typeof k === 'string' && (k in t || !(k in globalThis)),
    get: (t, k) => (k === Symbol.unscopables ? undefined : t[k]),
  });
  return factory(guarded);
}

export function cutWheelCore(src = surfaceSource()) {
  const idle = /const WHEEL_SESSION_IDLE_MS = (\d+);/.exec(src);
  if (!idle) throw new Error('WHEEL_SESSION_IDLE_MS not found');
  const guardStart = src.indexOf('let wheelGuardReadAt = -Infinity, wheelGuardIsOn = false;');
  if (guardStart < 0) throw new Error('wheel scroll guard not found');
  const guard = src.slice(guardStart, cutBlock(src, 'const wheelScrollGuardOn = () => {', { from: guardStart }).end);
  const unifiedStart = src.indexOf('let deskWheelUnifiedCacheAt = -Infinity;');
  if (unifiedStart < 0) throw new Error('unified wheel pref cache not found');
  const unified = src.slice(unifiedStart, cutBlock(src, 'function deskCanvasWheelUnifiedOn() {', { from: unifiedStart }).end);
  const sideDockWheelStart = src.indexOf("const SIDE_DOCK_WHEEL_PREF = 'egdesk.sideDockWheel';");
  if (sideDockWheelStart < 0) throw new Error('side-dock wheel pref block not found');
  const sideDockWheel = src.slice(sideDockWheelStart, cutBlock(src, 'function sideDockInactiveWheelOn() {', { from: sideDockWheelStart }).end);
  return {
    idleMs: Number(idle[1]),
    unified,
    sideDockWheel,
    sideDockObserver: cutBlock(src, 'function installSideDockWheelPrefObserver() {').text,
    focusOrDock: cutBlock(src, 'function isCardInFocusOrSideDock(card) {').text,
    fullscreenPane: cutBlock(src, 'function fullscreenPaneTakesWheel(card) {').text,
    readPref: cutBlock(src, 'function readSurfacePref(key) {').text,
    guard,
    allowActive: cutBlock(src, 'const shouldAllowActiveEntityScroll = (target) => {').text,
    allowHud: cutBlock(src, 'const shouldAllowHudScroll = (target) => {').text,
    session: cutBlock(src, 'const wheelSession = {').text,
    reset: cutBlock(src, 'const resetWheelSession = () => {').text,
    resolveOwner: cutBlock(src, 'const resolveWheelSessionOwner = (target) => {').text,
    router: cutBlock(src, 'const routeCanvasWheel = (ev) => {').text,
    cardHandlers: allBlocks(src, /const routeWheelToCanvas = \(ev\) => \{/).map(b => b.text),
    browserLock: {
      sync: cutBlock(src, 'function syncBrowserCardWheelLock(card) {').text,
      query: cutBlock(src, 'async function queryBrowserCardScroll(card) {').text,
    },
    terminalRoute: cutBlock(src, 'state.routeTerminalFrameWheel = (card, terminalFrame, ev) => {').text,
  };
}

// Document-level router with `deskCanvasWheelUnifiedOn` / `isCardInFocusOrSideDock` taken from the source as well.
// `pref` is the already-parsed pref value; `rawPref` (string, or null for unset) goes through the real `readSurfacePref` JSON layer instead.
// `sideDockWheelPref` / `rawSideDockWheelPref` (임시 이름, Lane SIDEDOCKWHEEL) drive `egdesk.sideDockWheel` separately (default off).
// `env` (optional) adds identifiers the cut-out router may reach, e.g. the card chrome layer (R3-M1 rows).
export function makeRouter(core, { pref = '', rawPref, sideDockWheelPref = '', rawSideDockWheelPref, state, cards = [], env: extraEnv = {} }) {
  const calls = { pan: 0, zoom: 0, hum: 0 };
  const byId = new Map(cards.map(c => [c.id, c]));
  let clock = 0;
  const rawStringFor = (key, fallback) => {
    if (key === 'egdesk.sideDockWheel') {
      if (rawSideDockWheelPref === undefined) return fallback;
      return rawSideDockWheelPref === null ? fallback : rawSideDockWheelPref;
    }
    if (rawPref === undefined) return fallback;
    return rawPref === null ? fallback : rawPref;
  };
  const realReadPref = compileInEnv('', `${core.readPref}\nreturn readSurfacePref;`, {
    servicesRef: () => ({ prefs: { getStringPref: rawStringFor } }),
  });
  const readSurfacePref = (key) => {
    if (key === 'egdesk.sideDockWheel') {
      return rawSideDockWheelPref === undefined ? sideDockWheelPref : realReadPref(key);
    }
    return rawPref === undefined ? pref : realReadPref(key);
  };
  const env = {
    servicesRef: () => ({ prefs: { getStringPref: rawStringFor } }),
    ...extraEnv,
    state: Object.assign({ activeEntityId: null, cardFullscreen: null, humCard: () => { calls.hum++; } }, state),
    document: { getElementById: (id) => byId.get(id) || null },
    Element: FakeEl,
    performance: { now: () => (clock += 5000) }, // far past the 1500ms pref cache and the idle window
    readSurfacePref,
    WHEEL_SESSION_IDLE_MS: core.idleMs,
    panCanvasByWheel: () => { calls.pan++; },
    zoomCanvasByWheel: () => { calls.zoom++; },
  };
  const api = compileInEnv('', [
    core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, core.guard, core.allowActive, core.allowHud,
    core.session, core.reset, core.resolveOwner, core.router,
    'return { routeCanvasWheel, shouldAllowActiveEntityScroll, isCardInFocusOrSideDock, deskCanvasWheelUnifiedOn, sideDockInactiveWheelOn };',
  ].join('\n'), env);
  return { ...api, calls, state: env.state };
}

// The per-card handlers (`routeWheelToCanvas`): Chat and Browser define their own.
export function makeCardHandler(handlerText, { core, pref = '', sideDockWheelPref = '', state, card, body, wrap = null, page = null, bodyCapture = null, env: extraEnv = {} }) {
  const calls = { pan: 0, prevented: 0, stopped: 0 };
  let clock = 0;
  const env = {
    ...extraEnv,
    state: Object.assign({ activeEntityId: null, cardFullscreen: null }, state, { panCanvasByWheel: () => { calls.pan++; } }),
    card, body, wrap, xulBrowser: page, ...(bodyCapture ? { bodyCapture } : {}),
    performance: { now: () => (clock += 5000) },
    readSurfacePref: (key) => (key === 'egdesk.sideDockWheel' ? sideDockWheelPref : pref),
  };
  const api = compileInEnv('', [
    core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane, handlerText,
    'return { routeWheelToCanvas };',
  ].join('\n'), env);
  return { handler: api.routeWheelToCanvas, calls };
}

// 임시 이름 (Lane SIDEDOCKWHEEL): 사이드 독 스택 항목 DOM 모양 (.egd-side-dock-stack-item > head + body > card).
export function buildSideDockStackItem(cardRoot) {
  const item = new FakeEl('section', { classes: ['egd-side-dock-stack-item'], dataset: { stackId: cardRoot.id } });
  const head = new FakeEl('div', { classes: ['egd-side-dock-stack-head'], dataset: { stackId: cardRoot.id } });
  const title = new FakeEl('span', { classes: ['egd-side-dock-stack-title'] });
  const button = new FakeEl('button', { classes: ['egd-side-dock-stack-toggle'] });
  const stackBody = new FakeEl('div', { classes: ['egd-side-dock-stack-body'], dataset: { stackId: cardRoot.id } });
  head.append(title, button);
  stackBody.append(cardRoot);
  item.append(head, stackBody);
  return { item, head, title, button, stackBody };
}

// R3-M1 (임시 이름: buildChromeBar): 카드 밖 화면 고정 크롬 층의 한 카드 몸. 층 모듈 buildEntry 와 같은 모양이다:
// #egd-card-chrome-layer > .egd-card-chrome-item[data-card-id] > .egd-card-chrome-bar > (손잡이, 제목, 단추 묶음 > button).
// 층은 카드가 아니라 뷰포트에 붙는다: 카드의 조상에는 없다.
export function buildChromeBar(cardId) {
  const viewport = new FakeEl('div', { id: 'egd-canvas-viewport' });
  const host = new FakeEl('div', { id: 'egd-card-chrome-layer', classes: ['egd-card-chrome-layer'] });
  const item = new FakeEl('div', { classes: ['egd-card-chrome-item'], dataset: { cardId } });
  const bar = new FakeEl('div', { classes: ['egd-card-chrome-bar'], attrs: { role: 'toolbar' } });
  const grip = new FakeEl('div', { classes: ['egd-card-chrome-grip'], dataset: { chromeDrag: '1' } });
  const title = new FakeEl('div', { classes: ['egd-card-chrome-title'], dataset: { chromeDrag: '1' } });
  const actions = new FakeEl('div', { classes: ['egd-card-chrome-actions'] });
  const button = new FakeEl('button', { classes: ['egd-card-chrome-btn'] });
  viewport.append(host);
  host.append(item);
  item.append(bar);
  bar.append(grip, title, actions);
  actions.append(button);
  return { viewport, host, item, bar, grip, title, actions, button };
}

export const wheelEvent = (target, mods = {}) => {
  const ev = { target, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, deltaX: 0, deltaY: 120, deltaMode: 0, clientX: 10, clientY: 10, cancelable: true,
    preventDefault() { ev.defaultPrevented = true; ev._prevented = (ev._prevented || 0) + 1; }, stopPropagation() { ev._stopped = true; } };
  return ev;
};

// ---------------------------------------------------------------- the contract (one place)

// split-primary: the Focus card while a Focus split is open; split-secondary: the second pane
export const MODES = ['desk', 'focus', 'side-dock', 'split-primary', 'split-secondary'];

// What a wheel does for the person, per the Desk wheel rules:
//  - ctrl zooms the canvas everywhere; meta pans on the Desk and Side-Dock and zooms in Focus (both Focus split panes too)
//  - Focus (both panes of a Focus split too): a plain wheel never pans the canvas. The pane under the pointer
//    scrolls itself, active or not, body or header (docs: "Card fullscreen mode: wheel -> card scroll")
//  - plain wheel over the ACTIVE card's body scrolls the card in the Side-Dock or when the unified wheel is off;
//    on the Desk it pans the canvas
//  - anywhere else (inactive card, header) it pans the canvas
//  - an agent-leased card hands its wheel to the canvas in every mode
//  - the Ontology stage keeps its own wheel (map zoom) on a Focus surface or with the unified wheel off
export function expectedWheel({ mode, unified, active, mods = {}, onBody = true, leased = false, ontologyStage = false, sideDockWheel = false }) {
  const focusSurface = mode !== 'desk';
  if (ontologyStage && (!unified || focusSurface)) return 'native';
  const fullscreen = mode === 'focus' || mode === 'split-primary' || mode === 'split-secondary';
  if (fullscreen && (mods.ctrl || mods.meta)) return 'zoom';
  if (mods.meta && !mods.ctrl) return 'pan';
  if (mods.ctrl) return 'zoom';
  if (leased) return 'pan';
  if (fullscreen && unified) return 'native';
  if (mode === 'side-dock' && sideDockWheel && unified) return 'native';
  if (!active || !onBody) return 'pan';
  return (unified && !focusSurface) ? 'pan' : 'native';
}

export function stateFor(mode, card, other) {
  switch (mode) {
    case 'focus': return { cardFullscreen: { cardId: card.id, mode: 'focus', split: null } };
    case 'split-primary': return { cardFullscreen: { cardId: card.id, mode: 'focus', split: { cardId: other.id } } };
    case 'split-secondary': return { cardFullscreen: { cardId: other.id, mode: 'focus', split: { cardId: card.id } } };
    default: return { cardFullscreen: null };
  }
}

export function classesFor(mode) {
  switch (mode) {
    case 'focus': return ['egd-card-fullscreen'];
    case 'side-dock': return ['egd-side-dock-card'];
    case 'split-primary': return ['egd-card-fullscreen'];
    case 'split-secondary': return ['egd-card-focus-split-secondary'];
    default: return [];
  }
}
