// 임시 이름(승인 대기): Lane perf-hotpath-fixes-1216
// Regression & negative-control test suite for Cycle J's 4 P0/P1 performance hot-path fixes:
//   Fix 1 [P0]: Chat `message.delta` rAF coalescing + immediate completion flush + unload/unsubscribe cancel
//               + in-place streaming bubble patch (0 full DOM wipes, scroll-bottom preserved) + onsite badge inset cache.
//   Fix 2 [P0]: EGDeskCanvasConnectors.syncAll 3-phase read-before-write batching + SVG/pill DOM reuse by id
//               + arithmetic Layer-2 chrome obstacle fast-path (0 gBCR / 0 gCS) + rAF coalesced scheduleSyncAll
//               + explicit-style getTargetRect (0 offsetWidth/offsetHeight).
//   Fix 3 [P1]: Board switch O(C^2) elimination via `{ deferSync: true }` on canvasConnectors.add / removeForTarget
//               in restoreBoardConnectors & finishAgendaClose (1 syncAll + 1 persist after loop).
//   Fix 4 [P1]: Immediate camera path early-return guards before getBoundingClientRect() in syncBrowserBoardCollision,
//               focusViewQuietChromeResolveBoardLabels, zoomLandmarksResolveOverlaps, agentOnsiteSyncAllBadgeInsets,
//               and fitCodexChatCardToReadableViewport.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfacePath = process.env.EGD_SURFACE_SRC || path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const connectorsPath = process.env.EGD_CONNECTORS_SRC || path.join(appDir, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs');

const surfaceJs = readFileSync(surfacePath, 'utf8').replace(/\r\n/g, '\n');
const Connectors = await import(`${pathToFileURL(connectorsPath).href}?t=${Date.now()}`);

function extractTopLevelFunction(src, name) {
  const re = new RegExp(`^  (?:async )?function ${name}\\(`, 'm');
  const m = re.exec(src);
  assert.ok(m, `function ${name} found in surface JS`);
  const start = m.index;
  const openParen = src.indexOf('(', start);
  let pDepth = 0;
  let closeParen = openParen;
  for (let i = openParen; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { closeParen = i; break; }
    }
  }
  const openBrace = src.indexOf('{', closeParen);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (inSingle) { if (ch === '\\') i += 1; else if (ch === '\'') inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') i += 1; else if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') i += 1; else if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

function createInstrumentedDom({ viewportWidth = 1280, viewportHeight = 720 } = {}) {
  const opLog = [];
  const byId = new Map();
  let gbcrCount = 0;
  let gcsCount = 0;

  function matchesSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node) return false;
    if (s.startsWith(':scope > ')) return matchesSimple(node, s.slice(9));
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchesSimple(node, parts[parts.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    const compound = s.match(/([#.]?[a-zA-Z0-9_-]+|\[[^\]]+\])/g);
    if (!compound || compound.join('') !== s) return false;
    for (const part of compound) {
      if (part.startsWith('#')) { if (node.id !== part.slice(1)) return false; }
      else if (part.startsWith('.')) { if (!node.classList.contains(part.slice(1))) return false; }
      else if (part.startsWith('[')) {
        const m = part.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined ? val === null : val !== m[2]) return false;
      } else if (node.tagName.toLowerCase() !== part.toLowerCase()) {
        return false;
      }
    }
    return true;
  }
  const matchesAny = (node, sel) => String(sel || '').split(',').map(s => s.trim()).filter(Boolean).some(p => matchesSimple(node, p));

  class NodeEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.localName = this.tagName.toLowerCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.hidden = false;
      this._textContent = '';
      this._id = '';
      this._classes = new Set();
      this._rect = { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
      this.listeners = new Map();
      this.writeCount = 0;
      const self = this;
      const rawStyle = {};
      this.style = new Proxy(rawStyle, {
        set(target, prop, value) {
          opLog.push({ op: 'write', kind: 'style', tag: self.localName, id: self._id, prop: String(prop) });
          self.writeCount += 1;
          target[prop] = value;
          return true;
        },
        get(target, prop) {
          if (prop === 'setProperty') return (k, v) => { self.style[k] = String(v); };
          if (prop === 'getPropertyValue') return (k) => target[k] ?? '';
          if (prop === 'removeProperty') return (k) => { delete target[k]; };
          return target[prop];
        },
      });
      this.classList = {
        add(...cs) { for (const c of cs) if (c) self._classes.add(c); },
        remove(...cs) { for (const c of cs) self._classes.delete(c); },
        contains(c) { return self._classes.has(c); },
      };
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get textContent() { return this._textContent; }
    set textContent(v) {
      opLog.push({ op: 'write', kind: 'textContent', tag: this.localName, id: this._id });
      this.writeCount += 1;
      this._textContent = String(v ?? '');
      if (this._textContent === '') {
        for (const c of [...this.children]) c.parentNode = null;
        this.children.length = 0;
      }
    }
    get parentElement() { return this.parentNode; }
    get firstChild() { return this.children[0] || null; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === root) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    setRect(r) {
      const left = r.left ?? r.x ?? 0;
      const top = r.top ?? r.y ?? 0;
      const width = r.width ?? r.w ?? 0;
      const height = r.height ?? r.h ?? 0;
      this._rect = { left, top, width, height, right: left + width, bottom: top + height };
      return this;
    }
    getBoundingClientRect() {
      gbcrCount += 1;
      opLog.push({ op: 'read', kind: 'gBCR', tag: this.localName, id: this._id, cls: this.className });
      return { ...this._rect };
    }
    setAttribute(k, v) {
      opLog.push({ op: 'write', kind: 'setAttribute', tag: this.localName, id: this._id, attr: k });
      this.writeCount += 1;
      const s = String(v);
      this.attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'class') this.className = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = s;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    getAttributeNames() { return [...this.attrs.keys()]; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      opLog.push({ op: 'write', kind: 'removeAttribute', tag: this.localName, id: this._id, attr: k });
      this.writeCount += 1;
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(c) {
      if (!c) return c;
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.children.push(c);
      opLog.push({ op: 'write', kind: 'appendChild', tag: this.localName, child: c.localName });
      this.writeCount += 1;
      return c;
    }
    insertBefore(c, ref) {
      if (!c) return c;
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      opLog.push({ op: 'write', kind: 'insertBefore', tag: this.localName, child: c.localName });
      this.writeCount += 1;
      return c;
    }
    removeChild(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) this.children.splice(idx, 1);
      if (c) c.parentNode = null;
      opLog.push({ op: 'write', kind: 'removeChild', tag: this.localName });
      return c;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    replaceChildren(...nodes) {
      opLog.push({ op: 'write', kind: 'replaceChildren', tag: this.localName });
      for (const c of [...this.children]) this.removeChild(c);
      for (const n of nodes) this.appendChild(n);
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchesAny(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const directOnly = String(sel).trim().startsWith(':scope > ');
      const walk = (n) => {
        for (const c of n.children) {
          if (matchesAny(c, sel)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatch(type, ev = {}) {
      for (const fn of this.listeners.get(type) || []) {
        fn({ type, target: this, currentTarget: this, stopPropagation() {}, preventDefault() {}, ...ev });
      }
    }
  }

  const root = new NodeEl('html');
  root.classList.add('egd-design-virtual');
  root.setAttribute('data-egd-card-chrome-layer', '1');
  const viewport = new NodeEl('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.setRect({ left: 0, top: 0, width: viewportWidth, height: viewportHeight });
  const canvasLayer = new NodeEl('div');
  canvasLayer.id = 'egd-canvas-layer';
  canvasLayer.style.transform = 'translate(0px, 0px) scale(1)';
  canvasLayer.setRect({ left: 0, top: 0, width: 0, height: 0 });
  viewport.appendChild(canvasLayer);
  const chromeLayer = new NodeEl('div');
  chromeLayer.id = 'egd-card-chrome-layer';
  viewport.appendChild(chromeLayer);
  root.appendChild(viewport);

  const doc = {
    documentElement: root,
    activeElement: null,
    createElement: (tag) => new NodeEl(tag),
    createElementNS: (_ns, tag) => new NodeEl(tag),
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
  };
  const win = {
    innerWidth: viewportWidth,
    innerHeight: viewportHeight,
    getComputedStyle: (el) => {
      gcsCount += 1;
      opLog.push({ op: 'read', kind: 'gCS', tag: el?.localName || '', cls: el?.className || '' });
      return { display: 'flex', visibility: 'visible', opacity: '1' };
    },
    addEventListener() {},
    removeEventListener() {},
  };

  return {
    doc, win, root, viewport, canvasLayer, chromeLayer, opLog,
    resetMetrics() { opLog.length = 0; gbcrCount = 0; gcsCount = 0; },
    get gbcrCount() { return gbcrCount; },
    get gcsCount() { return gcsCount; },
  };
}

// ============================================================================
// Fix 1 [P0]: Chat message.delta rAF coalescing + immediate completion flush +
//             unload/unsubscribe cancel + in-place streaming bubble patch +
//             onsite badge inset cache
// ============================================================================
test('Fix 1a [P0]: emit() coalesces rapid message.delta chunks to <=1 rAF, flushes immediately on completion, and cancels rAF on unsubscribe/unload', () => {
  const emitMatch = surfaceJs.match(/^    const emit = \(\) => \{[\s\S]*?^    \};/m);
  assert.ok(emitMatch, 'emit() extracted from eg-desk-surface.uc.js');
  const chatEventStart = surfaceJs.indexOf("case 'chat.event': {");
  const chatEventEnd = surfaceJs.indexOf("case 'auth-status':", chatEventStart);
  assert.ok(chatEventStart > 0 && chatEventEnd > chatEventStart, 'chat.event case found');
  const chatEventBlock = surfaceJs.slice(chatEventStart, chatEventEnd);
  assert.ok(chatEventBlock.includes('_activeDeltaEvent'), 'chat.event stamps _activeDeltaEvent for message.delta/summary.delta');

  const subStart = surfaceJs.indexOf('      subscribe(listener) {');
  const subEnd = surfaceJs.indexOf('      setDraft(', subStart);
  assert.ok(subStart > 0 && subEnd > subStart, 'subscribe() found');
  const subSrc = surfaceJs.slice(subStart, subEnd);

  const rafQueue = [];
  const cancelledRafs = [];
  const unloadListeners = [];
  let nextRafId = 1;
  const win = {
    requestAnimationFrame(fn) {
      const id = nextRafId++;
      rafQueue.push({ id, fn });
      return id;
    },
    cancelAnimationFrame(id) {
      cancelledRafs.push(id);
      const idx = rafQueue.findIndex(r => r.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
    addEventListener(type, fn) {
      if (type === 'unload') unloadListeners.push(fn);
    },
  };

  const state = { codex: { threads: [{ id: 't1', messages: [] }] } };
  const listeners = new Set();
  const pendingSubscriptions = new Set();
  const listenerSnapshots = [];
  let activityRenders = 0;
  let sessionSaves = 0;

  const ctx = {
    window: win,
    document: { getElementById: () => null },
    state,
    listeners,
    pendingSubscriptions,
    normalizeThreads() {},
    syncOpenConversation() {},
    memoReadWatches: new Map(),
    observeMemoReadWatch() {},
    taskAnswers: null,
    renderCodexActivityPanel() { activityRenders += 1; },
    refreshFileCardAgentBadges() {},
    scheduleDeskSessionSave() { sessionSaves += 1; },
    TAG: '[test]',
    console,
  };

  const api = runInNewContext(
    `${emitMatch[0]}\nconst bridge = {\n${subSrc}\n};\n({ emit, subscribe: bridge.subscribe });`,
    ctx,
  );

  const unsub = api.subscribe((codex) => {
    listenerSnapshots.push({
      batch: codex._deltaEmitBatch ? {
        kind: codex._deltaEmitBatch.kind,
        mids: [...codex._deltaEmitBatch.messageIds],
        tids: [...codex._deltaEmitBatch.threadIds],
      } : null,
    });
  });
  listenerSnapshots.length = 0; // ignore initial subscribe render

  // 1) Burst of 30 rapid message.delta chunks -> coalesces into EXACTLY 1 rAF!
  for (let i = 1; i <= 30; i += 1) {
    state.codex._activeDeltaEvent = {
      eventName: 'message.delta',
      messageId: 'm-stream-1',
      runId: 'r1',
      conversationId: 'c1',
      run: { localThreadId: 't1' },
    };
    api.emit();
  }
  assert.equal(listenerSnapshots.length, 0, '30 rapid message.delta chunks must NOT render synchronously');
  assert.equal(rafQueue.length, 1, '30 rapid message.delta chunks schedule ONLY 1 rAF');
  assert.equal(activityRenders, 0, 'activity panel deferred until animation frame');
  assert.equal(sessionSaves, 0, 'session save deferred until animation frame');

  // Flush the single animation frame -> exactly 1 render with delta batch metadata
  const frame = rafQueue.shift();
  frame.fn(16);
  assert.equal(listenerSnapshots.length, 1, 'rAF flush invokes listener exactly once');
  assert.deepEqual(listenerSnapshots[0].batch, {
    kind: 'message.delta',
    mids: ['m-stream-1'],
    tids: ['t1'],
  });
  assert.equal(state.codex._deltaEmitBatch, null, '_deltaEmitBatch cleared immediately after rAF flush');

  // 2) Rapid deltas followed by message.completed (non-delta emit) -> cancels stale rAF and flushes synchronously!
  for (let i = 1; i <= 5; i += 1) {
    state.codex._activeDeltaEvent = {
      eventName: 'message.delta',
      messageId: 'm-stream-1',
      runId: 'r1',
      conversationId: 'c1',
      run: { localThreadId: 't1' },
    };
    api.emit();
  }
  assert.equal(rafQueue.length, 1);
  api.emit(); // non-delta completion flush
  assert.equal(rafQueue.length, 0, 'completion flush cancels pending delta rAF');
  assert.equal(cancelledRafs.length, 1, 'cancelAnimationFrame called on pending delta rAF');
  assert.equal(listenerSnapshots.length, 2, 'completion emit runs synchronously right away');
  assert.equal(listenerSnapshots[1].batch, null, 'completion emit performs full non-delta render');

  // 3) Unsubscribing last listener cancels any pending delta rAF and returns true (first) / false (second)
  state.codex._activeDeltaEvent = {
    eventName: 'message.delta',
    messageId: 'm-stream-1',
    runId: 'r1',
    conversationId: 'c1',
    run: { localThreadId: 't1' },
  };
  api.emit();
  assert.equal(rafQueue.length, 1);
  assert.equal(unsub(), true, 'unsubscribe returns true on first call');
  assert.equal(unsub(), false, 'unsubscribe returns false on second call');
  assert.equal(rafQueue.length, 0, 'unsubscribing last listener cancels pending delta rAF');
  assert.equal(cancelledRafs.length, 2);

  // 4) Window unload also cancels pending delta rAF
  const unsub2 = api.subscribe(() => {});
  state.codex._activeDeltaEvent = {
    eventName: 'message.delta',
    messageId: 'm-stream-2',
    runId: 'r2',
    conversationId: 'c1',
    run: { localThreadId: 't1' },
  };
  api.emit();
  assert.equal(rafQueue.length, 1);
  assert.ok(unloadListeners.length >= 1, 'unload listener bound to cancel pending delta rAF');
  for (const fn of unloadListeners) fn();
  assert.equal(rafQueue.length, 0, 'unload cancels pending delta rAF');
  unsub2();
});

test('Fix 1b [P0]: mountCodexHUD patches streaming bubble in-place (0 full wipes, keeps bottom scroll) and agentOnsiteSyncCardWithRun caches badge inset gBCRs', () => {
  // 1) Extract the real streaming fast-path block inside mountCodexHUD render()
  const mountStart = surfaceJs.indexOf('  function mountCodexHUD(');
  const renderStart = surfaceJs.indexOf('    const render = (codex) => {', mountStart);
  const drawerLine = surfaceJs.indexOf('if (typeof drawerPaused !== \'undefined\' && drawerPaused) { drawerDirty = true; return; } // DRAWER-REUSE', renderStart);
  const quietMemLine = surfaceJs.indexOf('      const quietMemory = ', drawerLine);
  assert.ok(drawerLine > renderStart && quietMemLine > drawerLine, 'fast-path streaming slice located');
  const fastPathSlice = surfaceJs.slice(drawerLine, quietMemLine);
  assert.ok(fastPathSlice.includes('_deltaEmitBatch'), 'mountCodexHUD render() contains _deltaEmitBatch fast-path');

  const dom = createInstrumentedDom();
  const body = dom.doc.createElement('div');
  const msgEl = dom.doc.createElement('div');
  msgEl.className = 'egd-codex-messages';
  msgEl.dataset.threadId = 't1';
  msgEl.scrollHeight = 1200;
  msgEl.clientHeight = 300;
  msgEl.scrollTop = 900; // at bottom (1200 - 300 = 900)
  const makeRow = (id, role, text) => {
    const row = dom.doc.createElement('div');
    row.setAttribute('data-testid', 'chat-message');
    row.setAttribute('data-message-id', id);
    row.setAttribute('data-role', role);
    const content = dom.doc.createElement('div');
    content.className = 'egd-codex-bubble-content egd-codex-richtext';
    content.textContent = text;
    row.appendChild(content);
    msgEl.appendChild(row);
    return { row, content };
  };
  makeRow('m-1', 'user', '질문');
  const streaming = makeRow('m-2', 'assistant', '초기 ');
  body.appendChild(msgEl);

  let fullWipes = 0;
  let afterRenderCalls = 0;
  let richTextCalls = 0;
  const thread = {
    id: 't1',
    type: 'dm',
    messages: [
      { id: 'm-1', role: 'user', status: 'complete', content: '질문' },
      { id: 'm-2', role: 'assistant', status: 'streaming', content: '초기 토큰1 토큰2' },
    ],
  };

  const runRender = runInNewContext(
    `(codex) => {
      let drawerPaused = false, drawerDirty = false, pendingMessageScroll = null;
      ${fastPathSlice}
      fullWipes += 1;
      body.textContent = '';
    }`,
    {
      body,
      getCodexThreadById: (c, id) => (c.threads || []).find(t => t.id === id) || null,
      normalizeHudView: (v) => v || 'list',
      ChatState: { awaitResumeMessageView: () => null, systemNoticeMessageView: () => null },
      extractCodexResultLinks: (m) => ({ text: m.content || '', links: m.links || [] }),
      ChatHistoryView: { atLogBottom: (el) => (el.scrollHeight - el.clientHeight - el.scrollTop) <= 40 },
      appendRichText: (container, text) => {
        richTextCalls += 1;
        const p = dom.doc.createElement('p');
        p.textContent = text;
        container.appendChild(p);
        msgEl.scrollHeight += 40;
      },
      taskAnswerReveal: { afterRender: () => { afterRenderCalls += 1; } },
      get fullWipes() { return fullWipes; },
      set fullWipes(v) { fullWipes = v; },
    },
  );

  // Delta chunk while user is at bottom -> patches ONLY bubble content, 0 full wipes, keeps scroll pinned at bottom!
  runRender({
    hudView: 'conversation',
    activeThreadId: 't1',
    threads: [thread],
    _deltaEmitBatch: { kind: 'message.delta', threadIds: new Set(['t1']), messageIds: new Set(['m-2']), requiresFullRender: false },
  });
  assert.equal(fullWipes, 0, 'in-place patch avoids full body.textContent="" wipe');
  assert.equal(richTextCalls, 1, 'appendRichText ran only for the 1 streaming bubble');
  assert.equal(streaming.content.children[0].textContent, '초기 토큰1 토큰2');
  assert.equal(msgEl.scrollTop, msgEl.scrollHeight, 'scroll stays pinned at bottom (never resets to 0)');
  assert.equal(afterRenderCalls, 1);

  // User scrolled UP to read history -> in-place patch updates content WITHOUT yanking scrollTop to bottom!
  msgEl.scrollTop = 120;
  thread.messages[1].content = '초기 토큰1 토큰2 토큰3';
  runRender({
    hudView: 'conversation',
    activeThreadId: 't1',
    threads: [thread],
    _deltaEmitBatch: { kind: 'message.delta', threadIds: new Set(['t1']), messageIds: new Set(['m-2']), requiresFullRender: false },
  });
  assert.equal(fullWipes, 0);
  assert.equal(streaming.content.children[0].textContent, '초기 토큰1 토큰2 토큰3');
  assert.equal(msgEl.scrollTop, 120, 'user reading history above is NOT yanked to bottom');

  // Structural change (new message added or message completed) -> falls back to full render!
  thread.messages[1].status = 'complete';
  runRender({
    hudView: 'conversation',
    activeThreadId: 't1',
    threads: [thread],
    _deltaEmitBatch: { kind: 'message.delta', threadIds: new Set(['t1']), messageIds: new Set(['m-2']), requiresFullRender: false },
  });
  assert.equal(fullWipes, 1, 'completed message falls back to full render for chips/folds/receipts');

  // 2) agentOnsiteSyncCardWithRun skips repeated agentOnsiteSyncBadgeInset when badge + position unchanged
  const syncCardFnSrc = extractTopLevelFunction(surfaceJs, 'agentOnsiteSyncCardWithRun');
  let insetCalls = 0;
  const card = dom.doc.createElement('div');
  card.style.left = '100px';
  card.style.top = '120px';
  const mark = dom.doc.createElement('div');
  mark.className = 'egd-agent-onsite';
  mark.setAttribute('data-egd-onsite-state', 'working');
  mark.textContent = 'Codex 작업 중';
  card.appendChild(mark);
  const st = { pan: { x: 0, y: 0 }, zoom: 1 };
  const syncCardWithRun = runInNewContext(
    `${syncCardFnSrc}\nagentOnsiteSyncCardWithRun;`,
    {
      AgentOn: {
        AGENT_ONSITE_CLASS: 'egd-agent-onsite',
        AGENT_ONSITE_STATE_ATTR: 'data-egd-onsite-state',
        AGENT_ONSITE_STATES: { working: 'working', done: 'done', failed: 'failed', interrupted: 'interrupted' },
      },
      agentOnsiteController: () => ({ sync: () => true }),
      agentOnsiteSyncBadgeInset: () => { insetCalls += 1; return true; },
      agentOnsiteBindCardRun() {},
      agentOnsiteUnbindCardRun() {},
      state: st,
      window: { innerWidth: 1280, innerHeight: 720 },
    },
  );
  for (let i = 0; i < 20; i += 1) {
    syncCardWithRun(card, { state: 'working' }, 'run-1');
  }
  assert.equal(insetCalls, 1, '20 unchanged working deltas trigger agentOnsiteSyncBadgeInset only ONCE');
  // Moving card or changing badge state invalidates cache immediately
  card.style.top = '60px';
  syncCardWithRun(card, { state: 'working' }, 'run-1');
  assert.equal(insetCalls, 2, 'moving card recomputes badge inset');
  mark.setAttribute('data-egd-onsite-state', 'done');
  mark.textContent = 'Codex 작업 마침';
  syncCardWithRun(card, { state: 'done' }, 'run-1');
  assert.equal(insetCalls, 3, 'state change recomputes badge inset');
});

// ============================================================================
// Fix 2 [P0]: EGDeskCanvasConnectors.syncAll 3-phase batching + DOM reuse +
//             arithmetic Layer-2 obstacle fast-path + scheduleSyncAll rAF +
//             explicit-style getTargetRect
// ============================================================================
test('Fix 2 [P0]: EGDeskCanvasConnectors.syncAll batches reads before writes (0 reflows), reuses SVG/pill DOM nodes, skips Layer-2 gBCR/gCS, and coalesces drag refresh in rAF', () => {
  const dom = createInstrumentedDom();
  const rects = {
    'card-a': { x: 80, y: 120, width: 320, height: 220 },
    'card-b': { x: 520, y: 120, width: 320, height: 220 },
    'card-c': { x: 520, y: 440, width: 320, height: 220 },
  };
  const makeLiveChromeItem = (cardId) => {
    const item = dom.doc.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.setAttribute('data-card-id', cardId);
    const bar = dom.doc.createElement('div');
    bar.className = 'egd-card-chrome-bar';
    item.appendChild(bar);
    dom.chromeLayer.appendChild(item);
    return { item, bar };
  };
  for (const id of Object.keys(rects)) makeLiveChromeItem(id);

  let listTargetReads = 0;
  let targetRectReads = 0;
  const ctrl = Connectors.createCanvasConnectorController({
    document: dom.doc,
    window: dom.win,
    canvasLayer: dom.canvasLayer,
    getTargetRect: (_kind, id) => {
      targetRectReads += 1;
      dom.opLog.push({ op: 'read', kind: 'getTargetRect', id });
      return rects[id] || null;
    },
    listTargets: () => {
      listTargetReads += 1;
      dom.opLog.push({ op: 'read', kind: 'listTargets' });
      return Object.entries(rects).map(([id, rect]) => ({ kind: 'card', id, rect }));
    },
    getZoom: () => 1,
  });

  ctrl.store.addConnector({ id: 'c-move', from: { kind: 'card', id: 'card-a', side: 'right' }, to: { kind: 'card', id: 'card-b', side: 'left' }, label: '이동 연결', state: 'idle' });
  ctrl.store.addConnector({ id: 'c-stay', from: { kind: 'card', id: 'card-b', side: 'bottom' }, to: { kind: 'card', id: 'card-c', side: 'top' }, label: '고정 연결', state: 'done' });
  ctrl.syncAll();

  const findGroup = (id) => dom.root.querySelectorAll('.egd-desk-connector-group').find(n => n.getAttribute('data-connector-id') === id);
  const findPill = (id) => dom.root.querySelectorAll('.egd-desk-connector-pill').find(n => n.getAttribute('data-connector-id') === id);

  const gMove1 = findGroup('c-move');
  const pMove1 = findPill('c-move');
  const gStay1 = findGroup('c-stay');
  const pStay1 = findPill('c-stay');
  assert.ok(gMove1 && pMove1 && gStay1 && pStay1);

  // Measure 10 live drag steps moving card-a (card-b & card-c stay still!)
  dom.resetMetrics();
  listTargetReads = 0;
  targetRectReads = 0;
  gStay1.writeCount = 0;
  pStay1.writeCount = 0;

  for (let step = 1; step <= 10; step += 1) {
    rects['card-a'] = { ...rects['card-a'], x: 80 + step * 12, y: 120 + step * 6 };
    dom.opLog.length = 0;
    ctrl.syncAll();
    const lastReadIdx = dom.opLog.findLastIndex(e => e.op === 'read');
    const firstWriteIdx = dom.opLog.findIndex(e => e.op === 'write');
    if (lastReadIdx >= 0 && firstWriteIdx >= 0) {
      assert.ok(lastReadIdx < firstWriteIdx, `step ${step}: ALL reads (${lastReadIdx}) precede ALL writes (${firstWriteIdx}) — zero forced reflow`);
    }
  }

  assert.equal(dom.gbcrCount, 0, 'arithmetic Layer-2 bar fast-path executes 0 getBoundingClientRect() during 10 drag syncAll() calls');
  assert.equal(dom.gcsCount, 0, 'arithmetic Layer-2 bar fast-path executes 0 getComputedStyle() during 10 drag syncAll() calls');
  assert.equal(listTargetReads, 10, 'listTargets called exactly 1x per syncAll');
  assert.equal(targetRectReads, 0, 'cached target rects from listTargets eliminate duplicate getTargetRect calls');

  // Strict DOM identity reuse (zero teardown/recreate across 10 drag steps)
  assert.strictEqual(findGroup('c-move'), gMove1, 'moving connector SVG <g> reused in place');
  assert.strictEqual(findPill('c-move'), pMove1, 'moving connector pill <div> reused in place');
  assert.strictEqual(findGroup('c-stay'), gStay1, 'stationary connector SVG <g> reused in place');
  assert.strictEqual(findPill('c-stay'), pStay1, 'stationary connector pill <div> reused in place');
  assert.equal(gStay1.writeCount, 0, 'stationary connector SVG <g> receives 0 redundant writes');
  assert.equal(pStay1.writeCount, 0, 'stationary connector pill receives 0 redundant writes');

  // Reused dotBtn click handler reads live latest state (not stale initial closure!)
  const dotBtn = pMove1.querySelector('.egd-desk-connector-dot');
  dotBtn.dispatch('click');
  assert.equal(ctrl.store.getConnector('c-move').state, 'active', '1st click cycles idle -> active');
  dotBtn.dispatch('click');
  assert.equal(ctrl.store.getConnector('c-move').state, 'done', '2nd click on SAME reused button cycles active -> done');
  ctrl.dispose();

  // Verify scheduleSpatialBriefCardEdgesRefresh delegates non-immediate calls to scheduleSyncAll() and immediate calls to syncAll()
  const hasExpSrc = extractTopLevelFunction(surfaceJs, 'hasExpandedSpatialBriefs');
  const flushSrc = extractTopLevelFunction(surfaceJs, 'flushSpatialBriefCardEdgesNow');
  const schedSrc = extractTopLevelFunction(surfaceJs, 'scheduleSpatialBriefCardEdgesRefresh');
  let syncAllCalls = 0;
  let schedSyncAllCalls = 0;
  const schedApi = runInNewContext(
    `let spatialCardEdgeRefreshRaf = 0;\n${hasExpSrc}\n${flushSrc}\n${schedSrc}\n({ scheduleSpatialBriefCardEdgesRefresh });`,
    {
      window: { requestAnimationFrame: () => 1, cancelAnimationFrame() {} },
      spatialBriefControllerInstance: { getState: () => ({ expandedBriefIds: [] }) },
      collectOpenCardsForSpatialBrief: () => [],
      state: {
        canvasConnectors: {
          syncAll: () => { syncAllCalls += 1; },
          scheduleSyncAll: () => { schedSyncAllCalls += 1; return true; },
        },
      },
    },
  );
  schedApi.scheduleSpatialBriefCardEdgesRefresh();
  schedApi.scheduleSpatialBriefCardEdgesRefresh();
  assert.equal(schedSyncAllCalls, 2, 'non-immediate drag moves call scheduleSyncAll()');
  assert.equal(syncAllCalls, 0, 'non-immediate drag moves do NOT call synchronous syncAll()');
  schedApi.scheduleSpatialBriefCardEdgesRefresh({ immediate: true });
  assert.equal(syncAllCalls, 1, 'immediate drag-end flush calls synchronous syncAll()');

  // Verify getTargetRect skips card.offsetWidth/offsetHeight when explicit style.width/height > 0
  const installConnSrc = extractTopLevelFunction(surfaceJs, 'installCanvasConnectors');
  const getTargetMatch = installConnSrc.match(/    const getTargetRect = \(kind, id\) => \{[\s\S]*?\n    \};/);
  assert.ok(getTargetMatch, 'getTargetRect extracted from installCanvasConnectors');
  let offsetReads = 0;
  const fakeCard = {
    id: 'c1',
    hidden: false,
    dataset: {},
    style: { left: '100px', top: '200px', width: '350px', height: '260px' },
    classList: { contains: () => false },
    get offsetWidth() { offsetReads += 1; return 350; },
    get offsetHeight() { offsetReads += 1; return 260; },
  };
  const getTargetRect = runInNewContext(
    `${getTargetMatch[0]}\ngetTargetRect;`,
    {
      state: { entityFrames: null },
      document: { getElementById: (id) => (id === 'c1' ? fakeCard : null), querySelector: () => null },
      isDeskCanvasCard: (c) => Boolean(c),
      persistentEntityGeometry: () => ({ x: 100, y: 200, width: 350, height: 260, zIndex: 10 }),
      parsePxNumber: (v, fallback) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : fallback; },
    },
  );
  const r = getTargetRect('card', 'c1');
  assert.deepEqual({ x: r.x, y: r.y, width: r.width, height: r.height }, { x: 100, y: 200, width: 350, height: 260 });
  assert.equal(offsetReads, 0, 'explicit style.width/height skips card.offsetWidth/offsetHeight layout reads');
});

// ============================================================================
// Fix 3 [P1]: Board switch O(C^2) elimination via { deferSync: true }
// ============================================================================
test('Fix 3 [P1]: canvasConnectors add/removeForTarget support { deferSync: true }, and restoreBoardConnectors + finishAgendaClose batch into 1 syncAll + 1 persist', async () => {
  // 1) Verify restoreBoardConnectors passes { deferSync: true } and flushes once with { persist: true }
  const restoreSrc = extractTopLevelFunction(surfaceJs, 'restoreBoardConnectors');
  const addCalls = [];
  const syncCalls = [];
  const restoreBoardConnectors = runInNewContext(
    `${restoreSrc}\nrestoreBoardConnectors;`,
    {
      state: {
        canvasConnectors: {
          list: () => [],
          add: (spec, opts) => { addCalls.push({ spec, opts }); return { ok: true }; },
          syncAll: (opts) => { syncCalls.push(opts || null); },
        },
      },
    },
  );
  restoreBoardConnectors({
    id: 'proj-1',
    members: [
      { sourceId: 's1', viewId: 'v1' },
      { sourceId: 's2', viewId: 'v2' },
      { sourceId: 's3', viewId: 'v3' },
    ],
    source: {
      canvasConnectors: [
        { from: { kind: 'card', id: 's1' }, to: { kind: 'card', id: 's2' }, label: 'a' },
        { from: { kind: 'card', id: 's2' }, to: { kind: 'card', id: 's3' }, label: 'b' },
      ],
    },
  });
  assert.equal(addCalls.length, 2);
  assert.deepEqual(addCalls.map(c => Boolean(c.opts?.deferSync)), [true, true], 'restoreBoardConnectors batches add() with { deferSync: true }');
  assert.deepEqual(syncCalls.map(c => Boolean(c?.persist)), [true], 'restoreBoardConnectors flushes syncAll({ persist: true }) exactly ONCE after loop');

  // 2) Verify finishAgendaClose uses removeForTargetDeferred and flushes once
  const closeSrc = extractTopLevelFunction(surfaceJs, 'finishAgendaClose');
  assert.match(closeSrc, /removeForTargetDeferred\('card', id\)/, 'finishAgendaClose defers connector sync inside card close loop');
  assert.match(closeSrc, /state\.canvasConnectors\?\.syncAll\?\.\(removedBoardConnectors > 0 \? \{ persist: true \} : undefined\)/, 'finishAgendaClose flushes once after loop');

  // 3) Behavioral proof on real installCanvasConnectors add/removeForTarget/syncAll
  const installConnSrc = extractTopLevelFunction(surfaceJs, 'installCanvasConnectors');
  const dom = createInstrumentedDom();
  let ctrlSyncCount = 0;
  let ctrlOccCount = 0;
  let prefWrites = 0;
  const fakeCtrl = {
    ensureLayer() {},
    attachMagneticPorts() {},
    syncAll() { ctrlSyncCount += 1; return 0; },
    syncPillOcclusion() { ctrlOccCount += 1; return 0; },
    clearTargetInteraction() {},
    isConnectMode: () => false,
    dispose() {},
  };
  const state = { boards: {}, agenda: {}, surface: {}, zoom: 1, pan: { x: 0, y: 0 }, entityFrames: null };
  const installCanvasConnectors = runInNewContext(
    `const CANVAS_CONNECTORS_PREF_KEY = 'egdesk.canvasConnectors.v1';
     let canvasConnectorsRuntime = null;
     ${installConnSrc}
     installCanvasConnectors;`,
    {
      state,
      document: dom.doc,
      window: dom.win,
      CanvasConnectors: {
        createCanvasConnectorStore: Connectors.createCanvasConnectorStore,
        createCanvasConnectorController: () => fakeCtrl,
      },
      readSurfacePref: () => null,
      writeSurfacePref: () => { prefWrites += 1; },
      scheduleDeskSessionSave() {},
      isDeskCanvasCard: () => false,
      persistentEntityGeometry: () => ({ x: 0, y: 0, width: 200, height: 150, zIndex: 1 }),
      parsePxNumber: (v, f) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : f; },
      el: (t) => dom.doc.createElement(t),
      boardNotice() {},
      boardDoneNotice() {},
      setTimeout: () => 1,
      clearTimeout() {},
      CSS: { escape: (s) => s },
    },
  );
  const rt = installCanvasConnectors(dom.canvasLayer);
  ctrlSyncCount = 0;
  ctrlOccCount = 0;
  prefWrites = 0;

  // Deferred batch add of 4 connectors -> 0 syncAll, 0 persist during loop!
  for (let i = 1; i <= 4; i += 1) {
    rt.add({ from: { kind: 'card', id: `a${i}` }, to: { kind: 'card', id: `b${i}` }, label: `L${i}` }, { deferSync: true });
  }
  assert.equal(ctrlSyncCount, 0, 'deferSync:true skips per-item syncAll during batch add');
  assert.equal(prefWrites, 0, 'deferSync:true skips per-item persist during batch add');
  rt.syncAll({ persist: true });
  assert.equal(ctrlSyncCount, 1, 'single syncAll after batch add');
  assert.equal(prefWrites, 1, 'single persist after batch add');

  // Deferred batch removeForTargetDeferred across 4 cards -> 0 syncAll, 0 syncPillOcclusion, 0 persist during loop!
  for (let i = 1; i <= 4; i += 1) {
    assert.equal(rt.removeForTargetDeferred('card', `a${i}`), 1);
  }
  assert.equal(ctrlSyncCount, 1, 'removeForTargetDeferred skips per-item syncAll during batch remove');
  assert.equal(ctrlOccCount, 0, 'removeForTargetDeferred skips per-item syncPillOcclusion');
  assert.equal(prefWrites, 1, 'removeForTargetDeferred skips per-item persist during batch remove');
  rt.syncAll({ persist: true });
  assert.equal(ctrlSyncCount, 2, 'single syncAll after batch remove');
  assert.equal(prefWrites, 2, 'single persist after batch remove');

  // Default add() and removeForTarget() keep immediate syncAll + persist behavior!
  rt.add({ from: { kind: 'card', id: 'x1' }, to: { kind: 'card', id: 'x2' }, label: 'sync' });
  assert.equal(ctrlSyncCount, 3, 'default add() still calls syncAll synchronously');
  assert.equal(prefWrites, 3, 'default add() still persists synchronously');
  assert.equal(rt.removeForTarget('card', 'x1'), 1);
  assert.equal(ctrlSyncCount, 4, 'default removeForTarget() still calls syncAll synchronously');
  assert.equal(prefWrites, 4, 'default removeForTarget() still persists synchronously');
  rt.dispose();
});

// ============================================================================
// Fix 4 [P1]: Immediate camera path early-return guards before gBCR
// ============================================================================
test('Fix 4 [P1]: immediate camera path helpers execute 0 getBoundingClientRect() when inactive or empty, while preserving active behavior', () => {
  // 1) syncBrowserBoardCollision: !active || board.hidden -> 0 gBCR
  const syncCollisionSrc = extractTopLevelFunction(surfaceJs, 'syncBrowserBoardCollision');
  const syncBrowserBoardCollision = runInNewContext(`${syncCollisionSrc}\nsyncBrowserBoardCollision;`, {});
  let barGbcrCalls = 0;
  const bar = {
    textContent: 'Bar',
    getBoundingClientRect() { barGbcrCalls += 1; return { left: 0, right: 300, width: 300, top: 0, bottom: 32, height: 32 }; },
  };
  const board = { hidden: false, textContent: 'Board', getBoundingClientRect: () => ({ left: 10, right: 80, width: 70, top: 4, bottom: 24, height: 20 }) };
  const card = { isConnected: true, dataset: { egdAgentControl: 'none', egdBoardVisualHidden: 'true' } };
  syncBrowserBoardCollision({ card, bar, board, title: null, badge: null, hand: null, zoom: 1 });
  assert.equal(barGbcrCalls, 0, 'inactive card skips bar.getBoundingClientRect()');
  assert.equal(card.dataset.egdBoardVisualHidden, undefined, 'clears stale egdBoardVisualHidden on inactive early return');

  // Hidden board even when active -> 0 gBCR
  card.dataset.egdAgentControl = 'operating';
  board.hidden = true;
  syncBrowserBoardCollision({ card, bar, board, title: null, badge: null, hand: null, zoom: 1 });
  assert.equal(barGbcrCalls, 0, 'hidden board skips bar.getBoundingClientRect()');

  // Active & visible board -> still measures and detects collision cleanly
  board.hidden = false;
  board.getBoundingClientRect = () => ({ left: -20, right: 80, width: 100, top: 4, bottom: 24, height: 20 });
  syncBrowserBoardCollision({ card, bar, board, title: null, badge: null, hand: null, zoom: 1 });
  assert.equal(barGbcrCalls, 1, 'active visible board measures bar once');
  assert.equal(card.dataset.egdBoardVisualHidden, 'true', 'overflowing active board still sets egdBoardVisualHidden');

  // 2) focusViewQuietChromeResolveBoardLabels: 0 .egd-board-region -> 0 gBCR
  const quietLabelsSrc = extractTopLevelFunction(surfaceJs, 'focusViewQuietChromeResolveBoardLabels');
  let quietGbcrCalls = 0;
  const resolveBoardLabels = runInNewContext(
    `${quietLabelsSrc}\nfocusViewQuietChromeResolveBoardLabels;`,
    {
      focusViewQuietChromeOn: () => true,
      focusViewQuietChromeResetAllBoardLabels() {},
      screenLabelsBoardScale: () => ({ far: true, scale: 2 }),
      SurfaceState: { boardRegionLabelScale: () => ({ far: true, scale: 2 }) },
      focusViewQuietChromeEntryScreenRect: () => { quietGbcrCalls += 1; return { x: 0, y: 0, width: 100, height: 100 }; },
      focusViewQuietChromeReadChromeRects: () => { quietGbcrCalls += 1; return []; },
    },
  );
  const emptyLayer = {
    querySelectorAll: (sel) => (sel === '.egd-board-region' ? [] : [{ isConnected: true, getBoundingClientRect() { quietGbcrCalls += 1; return { left: 0, top: 0, width: 100, height: 100 }; } }]),
  };
  assert.equal(resolveBoardLabels({ entries: new Map([['c1', { card: {} }]]), clusterButtons: new Map(), layer: emptyLayer, zoom: 0.35 }), true);
  assert.equal(quietGbcrCalls, 0, 'focusViewQuietChromeResolveBoardLabels skips all gBCR reads when 0 board regions exist');

  // 3) zoomLandmarksResolveOverlaps: 0 outlines, 0 markers, 0 regions -> 0 gBCR
  const zoomOverlapSrc = extractTopLevelFunction(surfaceJs, 'zoomLandmarksResolveOverlaps');
  let zoomChromeCalls = 0;
  const zoomLandmarksResolveOverlaps = runInNewContext(
    `const zoomLandmarksTrackedHeads = new Set();\n${zoomOverlapSrc}\nzoomLandmarksResolveOverlaps;`,
    {
      zoomContentLandmarksOn: () => true,
      zoomLandmarksResetHead() {},
      zoomLandmarksChromeRects: () => { zoomChromeCalls += 1; return []; },
      SurfaceState: {},
      document: { documentElement: null },
      state: {},
    },
  );
  const detailEntries = new Map([['c1', { card: { id: 'c1' }, level: 'detail', inView: true, rect: { x: 0, y: 0, width: 300, height: 200 } }]]);
  assert.equal(zoomLandmarksResolveOverlaps({ entries: detailEntries, clusterButtons: new Map(), layer: { querySelectorAll: () => [] }, pan: { x: 0, y: 0 }, zoom: 1, place: () => {} }), true);
  assert.equal(zoomChromeCalls, 0, 'zoomLandmarksResolveOverlaps skips chrome gBCR reads when 0 outlines/markers/regions exist');

  // 4) agentOnsiteSyncAllBadgeInsets: 0 cards with onsite badge -> 0 gBCR (does not read #egd-desk-rail)
  const syncAllBadgesSrc = extractTopLevelFunction(surfaceJs, 'agentOnsiteSyncAllBadgeInsets');
  let railReads = 0;
  const fakeLayerWithPlainCards = {
    querySelectorAll: () => [
      { isConnected: true, hidden: false, dataset: {}, children: [], querySelector: () => null },
      { isConnected: true, hidden: false, dataset: {}, children: [], querySelector: () => null },
    ],
  };
  const syncAllBadges = runInNewContext(
    `${syncAllBadgesSrc}\nagentOnsiteSyncAllBadgeInsets;`,
    {
      agentOnsitePresenceOn: () => true,
      cameraBatchMoving: false,
      document: { getElementById: (id) => (id === 'egd-canvas-layer' ? fakeLayerWithPlainCards : null) },
      agentOnsiteReadRect: () => { railReads += 1; return { bottom: 48 }; },
      AgentOn: { AGENT_ONSITE_CLASS: 'egd-agent-onsite' },
      agentOnsiteSyncBadgeInset: () => false,
    },
  );
  assert.equal(syncAllBadges(), 0);
  assert.equal(railReads, 0, 'agentOnsiteSyncAllBadgeInsets skips reading #egd-desk-rail when 0 cards carry an onsite badge');

  // 5) fitCodexChatCardToReadableViewport: zoomRect === null -> skips card.getBoundingClientRect()
  const fitChatSrc = extractTopLevelFunction(surfaceJs, 'fitCodexChatCardToReadableViewport');
  let chatCardGbcr = 0;
  const chatCard = {
    isConnected: true,
    classList: { contains: () => false },
    style: { height: '500px', maxHeight: '' },
    getBoundingClientRect() { chatCardGbcr += 1; return { left: 0, top: 0, right: 390, bottom: 500 }; },
  };
  const fitChat = runInNewContext(
    `const CHAT_ZOOM_GAP = 8;\nconst ZOOM_MAX = 2.5;\n${fitChatSrc}\nfitCodexChatCardToReadableViewport;`,
    {
      window: { getComputedStyle: () => ({ minHeight: '420px', boxSizing: 'border-box' }) },
      parsePxNumber: (v, f = 0) => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : f; },
      visibleChatZoomRect: () => null,
      state: { zoom: 1 },
    },
  );
  fitChat(chatCard, { height: 640 }, 14);
  assert.equal(chatCardGbcr, 0, 'fitCodexChatCardToReadableViewport skips card.getBoundingClientRect() when zoomRect is null');
});
