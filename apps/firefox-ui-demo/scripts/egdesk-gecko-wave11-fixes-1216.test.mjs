// 임시 이름(승인 대기): Wave 11 Live Headless Gecko P1/P2 Fixes Regression Suite (W11-01, W11-03..W11-08)
// Pure-Node regression suite (0 browser launches; supports EGDESK_W11_APP_DIR for positive vs negative control against 3a091ece).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_W11_APP_DIR
  ? path.resolve(process.env.EGDESK_W11_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const ontologyJs = readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8').replace(/\r\n/g, '\n');
const fileViewJs = readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskFileView.sys.mjs'), 'utf8').replace(/\r\n/g, '\n');

const { createEGDeskFileView } = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskFileView.sys.mjs')).href);
const EntityFrames = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskEntityFrames.sys.mjs')).href);
const CanvasLayout = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasLayout.sys.mjs')).href);
const Connectors = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs')).href);
const CardChromeLayer = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const ax2 = a.x + a.width;
  const ay2 = a.y + a.height;
  const bx2 = b.x + b.width;
  const by2 = b.y + b.height;
  const ow = Math.max(0, Math.min(ax2, bx2) - Math.max(a.x, b.x));
  const oh = Math.max(0, Math.min(ay2, by2) - Math.max(a.y, b.y));
  return ow * oh;
}

function createMiniDom() {
  const allNodes = [];
  const doc = {
    activeElement: null,
    documentElement: null,
    body: null,
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null, parentElement: null }; },
    getElementById(id) { return allNodes.find(n => n.isConnected && n.id === id) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    elementFromPoint() { return null; },
  };

  function matchesSimple(node, raw) {
    if (!node || node.nodeType !== 1) return false;
    const sel = String(raw || '').trim().replace(/^:scope\s*>\s*/, '');
    if (!sel) return false;
    const parts = sel.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
    if (!parts || parts.join('') !== sel) return false;
    for (const part of parts) {
      if (part.startsWith('.')) { if (!node.classList.contains(part.slice(1))) return false; }
      else if (part.startsWith('#')) { if (node.id !== part.slice(1)) return false; }
      else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined ? val == null : val !== m[2]) return false;
      } else {
        if (node.localName !== part.toLowerCase()) return false;
      }
    }
    return true;
  }

  function makeEl(tag) {
    const attrs = new Map();
    const classSet = new Set();
    const listeners = new Map();
    const styleProps = new Map();
    const childNodes = [];
    const style = new Proxy({
      cssText: '',
      setProperty(k, v) { styleProps.set(String(k), String(v)); },
      getPropertyValue(k) { return styleProps.get(String(k)) || ''; },
      removeProperty(k) { styleProps.delete(String(k)); },
    }, {
      get(target, prop) {
        if (prop === 'cssText') return target.cssText;
        if (prop in target) return target[prop];
        return styleProps.get(String(prop)) ?? '';
      },
      set(target, prop, value) {
        if (prop === 'cssText') { target.cssText = String(value ?? ''); return true; }
        if (prop in target) { target[prop] = value; return true; }
        styleProps.set(String(prop), String(value));
        return true;
      },
    });
    const datasetObj = {};
    const dataset = new Proxy(datasetObj, {
      set(target, prop, value) {
        const sv = String(value);
        target[prop] = sv;
        const kebab = String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        attrs.set(`data-${kebab}`, sv);
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        const kebab = String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
        attrs.delete(`data-${kebab}`);
        return true;
      },
    });
    const el = {
      nodeType: 1,
      localName: String(tag || 'div').toLowerCase(),
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      parentElement: null,
      isConnected: true,
      hidden: false,
      disabled: false,
      value: '',
      title: '',
      tabIndex: 0,
      scrollTop: 0,
      scrollCalls: [],
      dataset,
      style,
      get children() { return childNodes.filter(c => c && c.nodeType === 1); },
      get childNodes() { return childNodes; },
      get firstChild() { return childNodes[0] || null; },
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v || '')); },
      get className() { return [...classSet].join(' '); },
      set className(v) {
        classSet.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c);
        attrs.set('class', [...classSet].join(' '));
      },
      classList: {
        add(...cs) { for (const c of cs) if (c) classSet.add(c); attrs.set('class', [...classSet].join(' ')); },
        remove(...cs) { for (const c of cs) classSet.delete(c); attrs.set('class', [...classSet].join(' ')); },
        contains(c) { return classSet.has(c); },
        toggle(c, force) {
          const next = force === undefined ? !classSet.has(c) : Boolean(force);
          if (next) classSet.add(c); else classSet.delete(c);
          attrs.set('class', [...classSet].join(' '));
          return next;
        },
      },
      get textContent() {
        return childNodes.map(c => (typeof c === 'string' ? c : c.textContent || '')).join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        if (v !== '' && v != null) childNodes.push(doc.createTextNode(String(v)));
      },
      get offsetLeft() { return parseFloat(style.left) || 0; },
      get offsetTop() { return parseFloat(style.top) || 0; },
      get offsetWidth() { return parseFloat(style.width) || 320; },
      get offsetHeight() { return parseFloat(style.height) || 240; },
      setAttribute(k, v) {
        const sv = String(v);
        attrs.set(String(k), sv);
        if (k === 'class') el.className = sv;
        if (k === 'style') el.style.cssText = sv;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[camel] = sv;
        }
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      removeAttribute(k) {
        attrs.delete(String(k));
        if (k === 'style') el.style.cssText = '';
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete el.dataset[camel];
        }
      },
      getAttributeNames() { return [...attrs.keys()]; },
      hasAttribute(k) { return attrs.has(String(k)); },
      append(...items) {
        for (const item of items) {
          if (item == null) continue;
          const child = typeof item === 'string' ? doc.createTextNode(item) : item;
          if (child.parentNode && child.parentNode !== el) {
            const idx = child.parentNode.childNodes.indexOf(child);
            if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
          }
          child.parentNode = el;
          child.parentElement = el;
          childNodes.push(child);
        }
      },
      appendChild(child) { el.append(child); return child; },
      insertBefore(child, ref) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== el) {
          const prev = child.parentNode.childNodes.indexOf(child);
          if (prev >= 0) child.parentNode.childNodes.splice(prev, 1);
        }
        const curIdx = childNodes.indexOf(child);
        if (curIdx >= 0) childNodes.splice(curIdx, 1);
        const refIdx = ref ? childNodes.indexOf(ref) : -1;
        child.parentNode = el;
        child.parentElement = el;
        if (refIdx >= 0) childNodes.splice(refIdx, 0, child);
        else childNodes.push(child);
        return child;
      },
      replaceChildren(...items) { childNodes.length = 0; el.append(...items); },
      remove() {
        el.isConnected = false;
        if (el.parentNode) {
          const idx = el.parentNode.childNodes.indexOf(el);
          if (idx >= 0) el.parentNode.childNodes.splice(idx, 1);
          el.parentNode = null;
          el.parentElement = null;
        }
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(sel) {
        return String(sel || '').split(',').some(alt => matchesSimple(el, alt));
      },
      closest(sel) {
        let cur = el;
        while (cur && cur.nodeType === 1) {
          if (cur.matches(sel)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.matches(sel)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      addEventListener(type, fn) {
        const list = listeners.get(type) || [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type) || [];
        listeners.set(type, list.filter(f => f !== fn));
      },
      dispatchEvent(ev) {
        const event = {
          type: ev.type,
          target: ev.target || el,
          currentTarget: el,
          bubbles: ev.bubbles !== false,
          cancelable: ev.cancelable !== false,
          defaultPrevented: false,
          propagationStopped: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
          stopImmediatePropagation() { this.propagationStopped = true; },
          ...ev,
        };
        let cur = el;
        while (cur && cur.nodeType === 1) {
          event.currentTarget = cur;
          const list = (cur._listeners?.get(event.type) || []).slice();
          for (const fn of list) fn(event);
          if (!event.bubbles || event.propagationStopped) break;
          cur = cur.parentElement;
        }
        return !event.defaultPrevented;
      },
      _listeners: listeners,
      click() {
        if (el.disabled) return;
        el.dispatchEvent({ type: 'click', bubbles: true, cancelable: true });
        if (el.localName === 'button' && el.type === 'submit') {
          const form = el.closest('form');
          form?.dispatchEvent({ type: 'submit', bubbles: true, cancelable: true });
        }
      },
      focus() { doc.activeElement = el; },
      blur() { if (doc.activeElement === el) doc.activeElement = doc.body; },
      scrollIntoView(opts) { el.scrollCalls.push(opts || {}); },
      getBoundingClientRect() {
        const x = parseFloat(style.left) || 0;
        const y = parseFloat(style.top) || 0;
        const w = parseFloat(style.width) || 320;
        const h = parseFloat(style.height) || 240;
        return { left: x, top: y, width: w, height: h, right: x + w, bottom: y + h };
      },
    };
    allNodes.push(el);
    return el;
  }

  doc.documentElement = makeEl('html');
  doc.body = makeEl('body');
  doc.documentElement.append(doc.body);
  doc.activeElement = doc.body;

  const winListeners = [];
  const win = {
    document: doc,
    innerWidth: 1440,
    innerHeight: 900,
    devicePixelRatio: 1,
    getComputedStyle(node) {
      return {
        display: node?.hidden ? 'none' : 'block',
        visibility: 'visible',
        opacity: '1',
        minWidth: '320px',
        minHeight: '250px',
      };
    },
    requestAnimationFrame(fn) { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout(fn) { return setTimeout(fn, 0); },
    clearTimeout(id) { clearTimeout(id); },
    addEventListener(type, fn, opts = false) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener(type, fn, opts = false) {
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
      const idx = winListeners.findIndex(e => e.type === type && e.fn === fn && e.capture === capture);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    dispatch(type, init = {}) {
      const ev = {
        type,
        target: init.target || doc.activeElement || doc.body,
        defaultPrevented: false,
        propagationStopped: false,
        immediateStopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        stopImmediatePropagation() { this.propagationStopped = true; this.immediateStopped = true; },
        ...init,
      };
      for (const e of winListeners.slice()) {
        if (e.type === type && e.capture) {
          if (ev.immediateStopped) break;
          e.fn(ev);
        }
      }
      if (!ev.propagationStopped) {
        for (const e of winListeners.slice()) {
          if (e.type === type && !e.capture) {
            if (ev.immediateStopped) break;
            e.fn(ev);
          }
        }
      }
      return ev;
    },
  };
  return { doc, win, makeEl };
}

function makeFileViewFixture() {
  const { doc } = createMiniDom();
  let diskText = '# 체크리스트\n1. 멱등성 키 TTL 24시간 확인\n2. 카나리 25% 유지\n';
  let draftState = {
    id: 'draft-w11-1',
    fileId: 'file-w11-1',
    rootId: 'root-w11-1',
    name: '결제_배포_체크리스트.md',
    text: diskText,
    baseText: diskText,
    sourceHash: 'a'.repeat(64),
    sourceRevision: 1,
    head: 1,
    bufferRevision: 1,
    dirty: false,
    saveAsAvailable: false,
  };
  const service = {
    async listDirectory() {
      return {
        entries: [{ id: 'file-w11-1', name: '결제_배포_체크리스트.md', kind: 'file' }],
        nextCursor: null,
      };
    },
    async readFile() {
      return {
        id: 'file-w11-1',
        name: '결제_배포_체크리스트.md',
        kind: 'text',
        text: diskText,
        size: Buffer.byteLength(diskText, 'utf8'),
        sha256: 'a'.repeat(64),
        diskRevision: 1,
      };
    },
    async createDraft({ fileId }) {
      draftState = { ...draftState, fileId };
      return { ...draftState };
    },
    async openDraft() {
      return { draft: { ...draftState } };
    },
    async updateDraft({ text }) {
      draftState = { ...draftState, text, head: draftState.head + 1, bufferRevision: draftState.bufferRevision + 1, dirty: text !== draftState.baseText };
      return { ...draftState };
    },
    async saveDraft() {
      draftState = { ...draftState, dirty: false };
      return { draft: { ...draftState } };
    },
    async saveAs() {
      return { resourceId: 'file-w11-copy', targetName: 'copy.md' };
    },
    async diffDraft() {
      return {
        hunks: [{ baseStartLine: 1, baseLines: diskText.split('\n'), currentStartLine: 1, currentLines: draftState.text.split('\n') }],
      };
    },
    async searchContents() {
      return {
        matches: [
          {
            fileId: 'file-w11-1',
            relativePath: '결제_배포_체크리스트.md',
            lineNumber: 3,
            lineContent: '1. 멱등성 키 TTL 24시간 확인 (Redis 클러스터)',
            matchRanges: [{ start: 3, end: 6 }],
          },
          {
            fileId: 'file-w11-2',
            relativePath: 'src/결제_가드_모듈.mjs',
            lineNumber: 1,
            lineContent: '// 결제API v2 멱등성 가드 모듈',
            matchRanges: [{ start: 12, end: 15 }],
          },
        ],
        truncated: false,
      };
    },
    async search() { return { matches: [], truncated: false }; },
  };
  const view = createEGDeskFileView({ document: doc, service, loadCodeEditor: () => Promise.resolve(null), parts: { diffView: null } });
  doc.body.append(view.element);
  return { doc, view, setDiskText: (t) => { diskText = t; } };
}

// =============================================================================
// 1. W11-01 [P1]: File Card Diff View Toggle, Close Button, Escape + Focus Restore, Scroll-Into-View
// =============================================================================
test('W11-01 [P1]: 원본과 비교 scrolls diff view into view, toggles cleanly, renders 닫기 button, and closes on non-composing Escape with focus restore', async () => {
  const { doc, view } = makeFileViewFixture();
  await view.openRoot({ rootId: 'root-w11-1', directoryId: 'dir-w11-1', name: 'wave11-workspace' });
  await view.openFile('file-w11-1');

  const editor = view.element.querySelector('.egdesk-file-editor');
  editor.value += '3. [Wave11 수정] 카나리 차단\n';
  editor.dispatchEvent({ type: 'input' });

  const reviewBtn = view.element.querySelector('.egdesk-file-review-button');
  const reviewPanel = view.element.querySelector('.egdesk-file-review');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'false', 'aria-pressed starts false');

  // 1) Click 원본과 비교 -> opens, aria-pressed=true, scrolls into view, renders 닫기 button & exact heading
  reviewBtn.click();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(reviewPanel.hidden, false, 'diff panel opens on first click');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'true', 'aria-pressed flips to true when open');
  assert.ok(reviewPanel.scrollCalls.length >= 1, 'reviewPanel.scrollIntoView called on open');
  assert.equal(reviewPanel.scrollCalls.at(-1)?.block, 'nearest', 'scrollIntoView uses block: nearest');
  assert.equal(
    reviewPanel.querySelector('.egdesk-file-review-heading')?.textContent,
    '원본과 비교 · 현재 디스크 원본 ↔ 작업사본',
    'heading text stays intact',
  );
  const closeBtn = reviewPanel.querySelector('.egdesk-file-review-close');
  assert.ok(closeBtn, '닫기 button rendered inside diff review header');
  assert.equal(closeBtn.getAttribute('aria-label'), '닫기');

  // 2) Composing Escape inside diff panel must NOT dismiss it
  closeBtn.focus();
  closeBtn.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, keyCode: 229, bubbles: true, cancelable: true });
  assert.equal(reviewPanel.hidden, false, 'composing Escape does not close diff view');

  // 3) Plain Escape inside diff panel closes it and restores focus to 원본과 비교
  const escNotPrevented = closeBtn.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, bubbles: true, cancelable: true });
  assert.equal(escNotPrevented, false, 'plain Escape calls preventDefault');
  assert.equal(reviewPanel.hidden, true, 'plain Escape hides diff panel');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'false', 'aria-pressed resets to false after Escape');
  assert.equal(doc.activeElement, reviewBtn, 'Escape restores focus to 원본과 비교 button');

  // 4) Re-open then click 원본과 비교 a second time -> toggles closed cleanly
  reviewBtn.click();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(reviewPanel.hidden, false, 'diff panel reopens');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'true');
  reviewBtn.click();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(reviewPanel.hidden, true, 'second click on 원본과 비교 toggles diff panel closed');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'false');

  // 5) Re-open then click 닫기 button -> closes and restores focus
  reviewBtn.click();
  await new Promise(r => setTimeout(r, 30));
  const closeBtn2 = reviewPanel.querySelector('.egdesk-file-review-close');
  closeBtn2.click();
  assert.equal(reviewPanel.hidden, true, '닫기 button closes diff panel');
  assert.equal(reviewBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(doc.activeElement, reviewBtn, '닫기 button restores focus to 원본과 비교 button');

  view.destroySync();
});

// =============================================================================
// 2. W11-07 [P2]: File Content-Search `file:line` Cleanly Separated From Snippet Text
// =============================================================================
test('W11-07 [P2]: File content-search rows separate file:line from matched snippet text (no :31. concatenation)', async () => {
  const { view } = makeFileViewFixture();
  await view.openRoot({ rootId: 'root-w11-1', directoryId: 'dir-w11-1', name: 'wave11-workspace' });

  const contentModeBtn = view.element.querySelector('.egdesk-file-search-mode[data-mode="contents"]');
  contentModeBtn.click();
  const input = view.element.querySelector('.egdesk-file-search-input');
  input.value = '멱등성';
  const form = view.element.querySelector('form');
  form.dispatchEvent({ type: 'submit', bubbles: true, cancelable: true });
  await new Promise(r => setTimeout(r, 30));

  const results = view.element.querySelectorAll('.egdesk-file-content-result');
  assert.equal(results.length, 2, 'renders 2 content search matches');

  const firstText = results[0].textContent.replace(/\s+/g, ' ').trim();
  const secondText = results[1].textContent.replace(/\s+/g, ' ').trim();
  assert.equal(firstText, '결제_배포_체크리스트.md:3 1. 멱등성 키 TTL 24시간 확인 (Redis 클러스터)', 'line 3 is separated from "1." instead of ":31."');
  assert.equal(secondText, 'src/결제_가드_모듈.mjs:1 // 결제API v2 멱등성 가드 모듈', 'line 1 is separated from "//" instead of ":1//"');

  const locEl = results[0].querySelector('.egdesk-file-content-location');
  assert.match(locEl.style.cssText, /display:\s*block/, 'location header stacks cleanly above snippet');
  view.destroySync();
});

// =============================================================================
// 3. W11-03 [P1]: Entity Frame Group Drag Records on canvasLayoutHistory & Cmd+Z Restores Frame + Members
// =============================================================================
test('W11-03 [P1]: Entity Frame group drag records on canvasLayoutHistory and undo/redo restores both frame bounds and all member cards', () => {
  const { doc, win, makeEl } = createMiniDom();
  const framesLayer = makeEl('div');
  framesLayer.id = 'egd-entity-frames-layer';
  const cardA = makeEl('div');
  cardA.id = 'card-a';
  cardA.style.left = '555px'; cardA.style.top = '227px'; cardA.style.width = '380px'; cardA.style.height = '230px';
  const cardB = makeEl('div');
  cardB.id = 'card-b';
  cardB.style.left = '555px'; cardB.style.top = '491px'; cardB.style.width = '380px'; cardB.style.height = '260px';
  doc.body.append(framesLayer, cardA, cardB);

  const persistentEntityGeometry = (node) => ({
    x: parseFloat(node.style.left) || 0,
    y: parseFloat(node.style.top) || 0,
    width: parseFloat(node.style.width) || 320,
    height: parseFloat(node.style.height) || 240,
  });
  const applyPersistentEntityGeometry = (node, g) => {
    if (Number.isFinite(g.x)) node.style.left = `${g.x}px`;
    if (Number.isFinite(g.y)) node.style.top = `${g.y}px`;
    if (Number.isFinite(g.width)) node.style.width = `${g.width}px`;
    if (Number.isFinite(g.height)) node.style.height = `${g.height}px`;
  };

  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (cid) => {
      const n = doc.getElementById(cid);
      return n ? persistentEntityGeometry(n) : null;
    },
    setCardPosition: (cid, nextX, nextY) => {
      const n = doc.getElementById(cid);
      if (n) applyPersistentEntityGeometry(n, { x: nextX, y: nextY });
    },
  });
  assert.equal(typeof store.setFrameBounds, 'function', 'store.setFrameBounds exported for undo/redo');

  const controller = EntityFrames.createEntityFrameController(doc, { store, container: framesLayer });
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-pay',
    label: '결제API v2 배포 묶음',
    cardIds: ['card-a', 'card-b'],
  });
  const frameId = promoted.frame.frameId;
  store.recomputeFrameBounds(frameId);
  controller.syncAll();

  const preBounds = { ...store.getFrame(frameId).bounds };
  const history = CanvasLayout.createLayoutHistory();
  let connectorSyncs = 0;
  let chromeSyncs = 0;

  const state = {
    zoom: 1,
    canvasLayoutHistory: history,
    canvasConnectors: { isConnectMode: () => false, syncAll: () => { connectorSyncs += 1; } },
    cardChromeLayer: { syncNow: () => { chromeSyncs += 1; } },
    cardChromeOverlays: { scheduleSync: () => {} },
    cardDragToChat: null,
    entityFrames: {
      store,
      controller,
      setFrameBounds: (fid, bounds) => { const r = store.setFrameBounds(fid, bounds); controller.syncAll(); return r; },
      syncAll: () => controller.syncAll(),
      getFrame: (fid) => store.getFrame(fid),
    },
  };

  // Extract real production onFramePointerDown..onFramePointerUp and runHistoryStep slices
  const frameDragSlice = sliceBetween(
    surfaceJs,
    '    let draggingFrame = null;',
    '\n    framesLayer.addEventListener(\'pointerdown\', onFramePointerDown);',
  );
  const runHistorySlice = sliceBetween(
    surfaceJs,
    '    const runHistoryStep = (result, verb) => {',
    '\n    const undoLayout = () =>',
  );

  const runtime = new Function(
    'document', 'state', 'store', 'controller', 'CanvasLayout',
    'persistentEntityGeometry', 'applyPersistentEntityGeometry', 'persistEntityFrames',
    'scheduleSpatialBriefCardEdgesRefresh', 'applyHistoryStep', 'isCardFullscreen',
    `let destroyed = false;
     ${frameDragSlice}
     ${runHistorySlice}
     return { onFramePointerDown, onFramePointerMove, onFramePointerUp, runHistoryStep };`,
  )(
    doc, state, store, controller, CanvasLayout,
    persistentEntityGeometry, applyPersistentEntityGeometry, () => {},
    () => {},
    (result) => {
      if (!result || result.status === 'empty' || result.status === 'stale') return false;
      for (const item of result.rects || []) {
        const node = doc.getElementById(item.id);
        if (node) applyPersistentEntityGeometry(node, item);
      }
      return true;
    },
    () => false,
  );

  const frameEl = framesLayer.querySelector(`[data-frame-id="${frameId}"]`);
  const headerEl = frameEl.querySelector('.egd-entity-frame-header');
  assert.ok(frameEl && headerEl, 'frame DOM mounted');

  assert.deepEqual(history.size(), { undo: 0, redo: 0 });
  runtime.onFramePointerDown({ button: 0, clientX: 600, clientY: 160, target: headerEl, altKey: false, preventDefault() {}, stopPropagation() {} });
  runtime.onFramePointerMove({ clientX: 760, clientY: 215, altKey: false });
  runtime.onFramePointerUp({ type: 'pointerup' });

  // Verify moved + recorded on history!
  const afterDragBounds = store.getFrame(frameId).bounds;
  assert.equal(afterDragBounds.x, preBounds.x + 160);
  assert.equal(afterDragBounds.y, preBounds.y + 55);
  assert.equal(persistentEntityGeometry(cardA).x, 715);
  assert.equal(persistentEntityGeometry(cardB).y, 546);
  assert.deepEqual(history.size(), { undo: 1, redo: 0 }, 'Entity Frame drag pushes 1 atomic undo entry');

  // Execute Cmd+Z undo -> both frame bounds AND both member cards return with 0px drift!
  const readLiveRect = (id) => {
    const n = doc.getElementById(id);
    return n ? CanvasLayout.toWorldRect(persistentEntityGeometry(n)) : null;
  };
  assert.equal(runtime.runHistoryStep(history.undo(readLiveRect), '되돌릴'), true);
  assert.deepEqual(store.getFrame(frameId).bounds, preBounds, 'frame bounds snap back with 0px drift');
  assert.equal(persistentEntityGeometry(cardA).x, 555, 'member card A x restored');
  assert.equal(persistentEntityGeometry(cardA).y, 227, 'member card A y restored');
  assert.equal(persistentEntityGeometry(cardB).x, 555, 'member card B x restored');
  assert.equal(persistentEntityGeometry(cardB).y, 491, 'member card B y restored');
  assert.deepEqual(history.size(), { undo: 0, redo: 1 });
  assert.ok(chromeSyncs >= 1 && connectorSyncs >= 1, 'chrome & connectors synced on undo');

  // Redo restores dragged pose cleanly
  assert.equal(runtime.runHistoryStep(history.redo(readLiveRect), '다시 실행할'), true);
  assert.deepEqual(store.getFrame(frameId).bounds, afterDragBounds, 'redo restores frame bounds');
  assert.equal(persistentEntityGeometry(cardA).x, 715, 'redo restores member card A');
});

// =============================================================================
// 4. W11-04 [P1]: Mid-Drag Escape Cancels Drag, Reverts Coordinates & Edge-Pan, Zero Post-Esc Movement, Zero Undo
// =============================================================================
test('W11-04 [P1]: Mid-drag Escape cancels Layer-2 chrome drag + placement gesture, reverts card & edge-pan, stops post-Esc mousemove, and records 0 undo', () => {
  // Part A: EGDeskCardChromeLayer standalone Escape cancel
  const { doc, win, makeEl } = createMiniDom();
  const viewport = makeEl('div'); viewport.id = 'egd-canvas-viewport';
  const layer = makeEl('div'); layer.id = 'egd-canvas-layer';
  const card = makeEl('div');
  card.id = 'card-drag-1';
  card.className = 'egd-canvas-card egd-chat-card';
  card.style.left = '120px'; card.style.top = '120px'; card.style.width = '360px'; card.style.height = '400px';
  const cardHeader = makeEl('div');
  cardHeader.className = 'egd-chat-card-header';
  const cardTitle = makeEl('span');
  cardTitle.className = 'egd-chat-card-title';
  cardTitle.textContent = '대화방';
  cardHeader.append(cardTitle);
  card.append(cardHeader);
  viewport.style.width = '1440px'; viewport.style.height = '900px';
  viewport.append(layer);
  layer.append(card);
  doc.documentElement.classList.add('egd-design-virtual');
  doc.body.append(viewport);

  const chrome = CardChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    focusCard: () => {},
    markAgendaDirty: () => {},
    initialEnabled: true,
    isLookOn: () => true,
  });
  chrome.syncNow();
  const grip = chrome.host.querySelector('.egd-card-chrome-grip');
  assert.ok(grip, 'Layer-2 chrome grip mounted');

  grip.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 104, bubbles: true, cancelable: true });
  assert.equal(card._egdLayerChromeDragActive, true, 'chrome drag active after mousedown');
  win.dispatch('mousemove', { clientX: 320, clientY: 144 });
  assert.equal(card.style.left, '240px');
  assert.equal(card.style.top, '160px');

  // Composing Escape must NOT cancel
  win.dispatch('keydown', { key: 'Escape', isComposing: true, keyCode: 229, which: 229 });
  assert.equal(card._egdLayerChromeDragActive, true, 'composing Escape keeps drag active');
  assert.equal(card.style.left, '240px');

  // Plain Escape cancels drag & reverts to (120, 120)
  const escEv = win.dispatch('keydown', { key: 'Escape', isComposing: false, keyCode: 27, which: 27 });
  assert.equal(escEv.defaultPrevented, true, 'Escape consumed');
  assert.equal(Boolean(card._egdLayerChromeDragActive), false, '_egdLayerChromeDragActive cleared immediately');
  assert.equal(card.style.left, '120px', 'reverted left to 120px');
  assert.equal(card.style.top, '120px', 'reverted top to 120px');

  // Subsequent mousemove while pointer still held MUST NOT move the card
  win.dispatch('mousemove', { clientX: 420, clientY: 260 });
  assert.equal(card.style.left, '120px', 'card stays put after Escape');
  assert.equal(card.style.top, '120px', 'card stays put after Escape');
  chrome.destroy();

  // Part B: Execute production installCardDragSnapAndEdgePan onKeyEvent + verify cancelActivePlacementGesture wiring
  const cardKeySlice = sliceBetween(
    surfaceJs,
    '    const onKeyEvent = (ev) => {',
    "\n    window.addEventListener('pointerdown', onPointerDown, true);",
  );
  let cancelDragCalled = 0;
  let placementCancelled = 0;
  let panReverted = null;
  let chromeSynced = 0;
  let framesSynced = 0;
  let connectorsSynced = 0;
  const draggedCard = makeEl('div');
  draggedCard.id = 'card-drag-2';
  draggedCard.style.left = '340px';
  draggedCard.style.top = '180px';
  draggedCard._egdLayerChromeDragActive = true;
  draggedCard._egdCancelDrag = () => { cancelDragCalled += 1; };
  const memberCard = makeEl('div');
  memberCard.id = 'card-drag-member';
  memberCard.style.left = '640px';
  memberCard.style.top = '180px';
  const dragObj = {
    card: draggedCard,
    start: { x: 120, y: 120 },
    members: [memberCard],
    memberStarts: [{ node: memberCard, start: { x: 420, y: 120 } }],
    edgePanned: true,
    startPan: { x: -40, y: -20 },
    snapZone: { zone: 'focus' },
    chatDropTarget: null,
    snapCancelled: false,
    moved: true,
    free: false,
    lastClientX: 340,
    lastClientY: 180,
  };
  const dragSnapApi = new Function(
    'ctx', 'document', 'state', 'escTopOnlyYields',
    'setCanvasChatDropHighlight', 'setDraggedCardOverChat', 'dragSnapPreview', 'edgePanLoop',
    'evaluateDragSnap', 'isEligibleForChatDrop', 'findCanvasChatDropTarget', 'isSideDockChatDropTarget',
    `let activeDrag = ctx.drag;\n${cardKeySlice}\nreturn { onKeyEvent, getActiveDrag: () => activeDrag };`,
  )(
    { drag: dragObj },
    doc,
    {
      zoom: 1,
      setCanvasViewportTarget(v) { panReverted = v; },
      cancelActivePlacementGesture() { placementCancelled += 1; return true; },
      cardChromeLayer: { syncNow() { chromeSynced += 1; } },
      cardChromeOverlays: { scheduleSync() {} },
      entityFrames: { setDropHighlight() {}, syncAll() { framesSynced += 1; } },
      canvasConnectors: { syncAll() { connectorsSynced += 1; } },
    },
    () => false,
    (_p, next) => next,
    () => {},
    { hide() {}, isVisible: () => true },
    { stop() {}, isRunning: () => true },
    () => null,
    () => false,
    () => null,
    () => false,
  );

  const keyEv = {
    type: 'keydown',
    key: 'Escape',
    isComposing: false,
    keyCode: 27,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
  };
  dragSnapApi.onKeyEvent(keyEv);
  assert.equal(keyEv.defaultPrevented, true, 'production onKeyEvent consumes Escape');
  assert.equal(dragSnapApi.getActiveDrag(), null, 'activeDrag cleared immediately');
  assert.equal(cancelDragCalled, 1, 'card._egdCancelDrag invoked');
  assert.equal(placementCancelled, 1, 'state.cancelActivePlacementGesture invoked (cancels placement gesture & undo step)');
  assert.deepEqual(panReverted, { pan: { x: -40, y: -20 }, zoom: 1 }, 'edge-pan camera drift reverted');
  assert.equal(draggedCard.style.left, '120px', 'dragged card left reverted');
  assert.equal(draggedCard.style.top, '120px', 'dragged card top reverted');
  assert.equal(memberCard.style.left, '420px', 'member card left reverted');
  assert.equal(Boolean(draggedCard._egdLayerChromeDragActive), false, '_egdLayerChromeDragActive cleared');
  assert.equal(chromeSynced, 1, 'Layer-2 chrome synced synchronously');
  assert.equal(framesSynced, 1, 'entity frames synced synchronously');
  assert.equal(connectorsSynced, 1, 'connectors synced synchronously');

  assert.match(surfaceJs, /state\.cancelActivePlacementGesture = \(\) => \{/, 'installCanvasPlacementOps exposes cancelActivePlacementGesture without breaking shapeRide-only Esc contract');
  assert.match(surfaceJs, /if \(drag\.edgePanned && drag\.startPan\)/, 'cancelActiveDrag also reverts edge-pan camera drift');
});

// =============================================================================
// 5. W11-05 [P1]: macOS Korean Post-compositionend 60ms Ghost Enter Guard (Memo, Export Dialog, 1:1 DM Chat)
// =============================================================================
test('W11-05 [P1]: Post-compositionend 60ms ghost Enter is suppressed in Memo reply/question, Portable Export/Import dialog, and 1:1 DM Chat', () => {
  // 5a: Memo reply & question inputs (extracted from spawnMemoCard)
  const memoSlice = sliceBetween(
    surfaceJs,
    '    // Thread: replies by author, then a user reply box and the ask row.',
    '\n    const askButton = el(',
  );
  const { makeEl } = createMiniDom();
  const buildEl = (tag, props = {}, ...children) => {
    const node = makeEl(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'data' && v && typeof v === 'object') Object.assign(node.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (k === 'class') node.className = v;
      else node[k] = v;
    }
    for (const c of children) if (c != null) node.append(c);
    return node;
  };
  let nowMs = 10000;
  const FakeDate = { now: () => nowMs };
  let replyCount = 0;
  let askClicks = 0;
  const memoObjs = new Function(
    'el', 'MemoState', 'root', 'updateMemoRecord', 'boardNotice', 'ErrorText', 'renderMemoCard', 'state', 'askButton', 'Date',
    `${memoSlice}\nreturn { replyInput, question };`,
  )(
    buildEl,
    {
      MEMO_LIMITS: { reply: 200, question: 200 },
      appendMemoReply: (rec, entry) => ({ appended: true, memo: { ...rec, replies: [...(rec.replies || []), entry] } }),
    },
    { _memoRecord: { replies: [] }, dataset: {} },
    () => { replyCount += 1; },
    () => {},
    { extractErrorText: e => String(e) },
    () => {},
    { codex: {} },
    { disabled: false, click() { askClicks += 1; } },
    FakeDate,
  );

  // Memo reply ghost Enter at +15ms after compositionend -> BLOCKED; at +80ms -> ALLOWED
  memoObjs.replyInput.value = '답글 조합 중';
  memoObjs.replyInput.dispatchEvent({ type: 'compositionstart' });
  memoObjs.replyInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: true, keyCode: 229 });
  assert.equal(replyCount, 0, 'Memo reply active IME Enter blocked');
  memoObjs.replyInput.dispatchEvent({ type: 'compositionend' });
  nowMs += 15;
  memoObjs.replyInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(replyCount, 0, 'Memo reply post-compositionend ghost Enter (15ms) blocked');
  nowMs += 70;
  memoObjs.replyInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(replyCount, 1, 'Memo reply settled Enter (85ms) appends reply');

  // Memo question ghost Enter at +20ms -> BLOCKED; at +80ms -> ALLOWED
  memoObjs.question.value = '질문 조합 중';
  memoObjs.question.dispatchEvent({ type: 'compositionstart' });
  memoObjs.question.dispatchEvent({ type: 'compositionend' });
  nowMs += 20;
  memoObjs.question.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(askClicks, 0, 'Memo question post-compositionend ghost Enter (20ms) blocked');
  nowMs += 65;
  memoObjs.question.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(askClicks, 1, 'Memo question settled Enter (85ms) submits question');

  // 5b: Portable Export/Import password dialog (extracted from portableDialogView)
  const portableSlice = sliceBetween(
    surfaceJs,
    '  function portableDialogView(view, actions = {}) {',
    '\n  function syncDeskHistoryOpener()',
  );
  let exportSubmits = 0;
  let unlockSubmits = 0;
  const runPortable = new Function(
    'el', 'deskIcon', 'PortableState', 'Date',
    `${portableSlice}\nreturn portableDialogView;`,
  )(buildEl, () => null, { PORTABLE_PLAIN_WARNING: '', PORTABLE_EXTRAS_HINT: '' }, FakeDate);

  const exportView = runPortable(
    { mode: 'export', scope: 'desk', step: 'form', busy: false },
    { onSubmitExport: () => { exportSubmits += 1; } },
  );
  const findByTestid = (nodes, tid) => {
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      if (n.dataset?.testid === tid) return n;
      const hit = findByTestid(n.children || [], tid);
      if (hit) return hit;
    }
    return null;
  };
  const passInput = findByTestid(exportView.children, 'portable-passphrase');
  assert.ok(passInput, 'portable passphrase input built');
  passInput.value = '비밀번호테스트1';
  passInput.dispatchEvent({ type: 'compositionstart' });
  passInput.dispatchEvent({ type: 'compositionend' });
  nowMs += 10;
  passInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(exportSubmits, 0, 'Export dialog post-compositionend ghost Enter (10ms) blocked');
  nowMs += 70;
  passInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(exportSubmits, 1, 'Export dialog settled Enter (80ms) submits');

  const lockedView = runPortable(
    { mode: 'import', step: 'locked', busy: false },
    { onUnlock: () => { unlockSubmits += 1; } },
  );
  const unlockInput = findByTestid(lockedView.children, 'portable-unlockPassphrase');
  assert.ok(unlockInput, 'portable unlock input built');
  unlockInput.value = '비밀번호테스트1';
  unlockInput.dispatchEvent({ type: 'compositionstart' });
  unlockInput.dispatchEvent({ type: 'compositionend' });
  nowMs += 10;
  unlockInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(unlockSubmits, 0, 'Import unlock post-compositionend ghost Enter (10ms) blocked');
  nowMs += 70;
  unlockInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(unlockSubmits, 1, 'Import unlock settled Enter (80ms) submits');

  // 5c: 1:1 Agent DM Chat composer (boardDestination = null)
  const dmSlice = sliceBetween(
    surfaceJs,
    "            input.addEventListener('keydown', (ev) => {",
    '\n            let composerWidth = 0;',
  );
  const dmInput = makeEl('textarea');
  dmInput.value = '결제API 배포 확';
  let dmSubmits = 0;
  new Function(
    'input', 'boardDestination', 'sendButton', 'blockedSend', 'submitComposer',
    'composerViewport', 'choice', 'codexBridge', 'activeThread', 'resizeComposer', 'Date',
    `let compositionInProgress = false, boardCompositionEnded = -Infinity, deferredCodex = null;
     const beginBoardComposition = () => {}, finishBoardComposition = () => {};
     ${dmSlice}`,
  )(
    dmInput, null, { disabled: false, title: '보내기' }, { textContent: '' }, () => { dmSubmits += 1; },
    { cancel() {} }, { sync() {} }, { setDraft() {} }, { id: 'dm-1' }, () => {}, FakeDate,
  );

  dmInput.dispatchEvent({ type: 'compositionstart' });
  dmInput.dispatchEvent({ type: 'compositionend', data: '확' });
  nowMs += 15;
  dmInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(dmSubmits, 0, '1:1 DM Chat post-compositionend ghost Enter (15ms) blocked');
  nowMs += 70;
  dmInput.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(dmSubmits, 1, '1:1 DM Chat settled Enter (85ms) submits');
});

// =============================================================================
// 6. W11-06 [P2]: Ontology Search Escape Respects v2.searchComposing (Both Human & MapV2 Inputs)
// =============================================================================
test('W11-06 [P2]: Ontology human-search and mapv2-search preserve v2.searchQuery on Escape while v2.searchComposing is true', () => {
  const humanSlice = sliceBetween(
    ontologyJs,
    "        const humanSearchInput = el('input', {",
    '\n        // Capture the visible menu command',
  );
  const mapV2Slice = sliceBetween(
    ontologyJs,
    "    const mapV2SearchInput = el('input', {",
    '\n    const roomFilter = el(',
  );

  const captureProps = (_tag, props) => props;

  // Human search
  const v2Human = { searchQuery: '결제', searchComposing: false, viewMode: 'graph', _graphNativeClick: null };
  let humanUpdates = 0;
  const humanProps = new Function(
    'el', 'H', 'v2', 'staleWikiInput', 'scheduleAgentWikiSearchReload', 'updateHumanSearch',
    `${humanSlice}\nreturn humanSearchInput;`,
  )(captureProps, { searchAriaLabel: '검색' }, v2Human, () => false, () => {}, () => { humanUpdates += 1; });

  humanProps.oncompositionstart();
  assert.equal(v2Human.searchComposing, true);
  humanProps.onkeydown({ key: 'Escape', keyCode: 27, which: 27, isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(v2Human.searchQuery, '결제', 'human search does NOT wipe query on Esc when v2.searchComposing is true');
  assert.equal(humanUpdates, 0);
  humanProps.oncompositionend({ target: { value: '결제', selectionStart: 2, selectionEnd: 2 } });
  assert.equal(v2Human.searchComposing, false);
  humanProps.onkeydown({ key: 'Escape', keyCode: 27, which: 27, isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(v2Human.searchQuery, '', 'human search clears query on plain Esc after compositionend');

  // Map V2 search
  const v2Debug = { searchQuery: '결제', searchComposing: false };
  let debugRerenders = 0;
  const debugProps = new Function(
    'el', 'T', 'v2', 'rerender',
    `${mapV2Slice}\nreturn mapV2SearchInput;`,
  )(captureProps, { searchPlaceholder: '검색', sections: { subjects: '주제' } }, v2Debug, () => { debugRerenders += 1; });

  debugProps.oncompositionstart();
  assert.equal(v2Debug.searchComposing, true);
  debugProps.onkeydown({ key: 'Escape', keyCode: 27, which: 27, isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(v2Debug.searchQuery, '결제', 'mapv2 search does NOT wipe query on Esc when v2.searchComposing is true');
  assert.equal(debugRerenders, 0);
  debugProps.oncompositionend({ target: { value: '결제', selectionStart: 2, selectionEnd: 2 } });
  assert.equal(v2Debug.searchComposing, false);
  debugProps.onkeydown({ key: 'Escape', keyCode: 27, which: 27, isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(v2Debug.searchQuery, '', 'mapv2 search clears query on plain Esc after compositionend');
});

// =============================================================================
// 7. W11-08 [P2]: Connector Pills Clear Neighbor Cards, Collapsed Frames & Minimized Tiles at 1.0x & 0.5x
// =============================================================================
test('W11-08 [P2]: Narrow-gap connector pills clear Chat, Collapsed Entity Frame (0.91x), and Minimized Tiles (0.5x) with 0px² overlap and zoom-settled sync', () => {
  // 7a: Exact Wave 11 w11-03 Collapsed Entity Frame geometry (zoom=0.91, screenLabels=true)
  const chat3 = { x: 48, y: 120, width: 340, height: 420 };
  const frame3 = { x: 486, y: 44, width: 240, height: 84 };
  const geom3 = Connectors.computeCanvasConnectorPath(chat3, frame3);
  const pill3 = Connectors.resolveConnectorPillPlacement(geom3, geom3.midpoint, {
    label: '운영 대시보드 참조',
    cardRects: [chat3, frame3],
  });
  const res3 = Connectors.resolveConnectorPillClearOfObstacles(pill3, geom3, {
    fromRect: chat3,
    toRect: frame3,
    cardRects: [chat3, frame3],
    obstacleRects: [{ x: 48, y: 84.8, width: 340, height: 35.2 }],
    label: '운영 대시보드 참조',
    zoom: 0.91,
    screenLabels: true,
  });
  const box3 = Connectors.computeConnectorPillWorldBox(res3, { label: '운영 대시보드 참조', zoom: 0.91, screenLabels: true });
  const rect3 = { x: box3.x - box3.halfWidth, y: box3.y - box3.halfHeight, width: box3.halfWidth * 2, height: box3.halfHeight * 2 };
  assert.equal(rectOverlapArea(rect3, chat3), 0, 'w11-03 pill achieves 0px² overlap with Chat card');
  assert.equal(rectOverlapArea(rect3, frame3), 0, 'w11-03 pill achieves 0px² overlap with collapsed Entity Frame');

  // Verify bridged Bezier passes dead-center through pill (0px detachment)
  const bridged3 = Connectors.buildNarrowGapOuterBridgeGeom(geom3, res3, chat3, frame3);
  const bez3 = Connectors.parseCubicBezierFromPath(bridged3.d);
  const mid3 = Connectors.evalCubicBezier(bez3, 0.5);
  assert.ok(Math.hypot(mid3.x - res3.x, mid3.y - res3.y) < 0.5, 'w11-03 bridged curve passes dead-center through pill');

  // 7b: Exact Wave 11 w11-08 Minimized Tiles at 0.50x zoom via full DOM controller!
  const { doc, win, makeEl } = createMiniDom();
  doc.documentElement.classList.add('egd-design-virtual');
  doc.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
  const layer = makeEl('div'); layer.id = 'egd-canvas-layer';
  const chatEl = makeEl('div'); chatEl.id = 'card-chat'; chatEl.className = 'egd-canvas-card';
  const brEl = makeEl('div'); brEl.id = 'card-br'; brEl.className = 'egd-canvas-card egd-card-collapsed';
  const fcEl = makeEl('div'); fcEl.id = 'card-fc'; fcEl.className = 'egd-canvas-card egd-card-collapsed';
  const memoEl = makeEl('div'); memoEl.id = 'card-memo'; memoEl.className = 'egd-canvas-card';
  layer.append(chatEl, brEl, fcEl, memoEl);
  doc.body.append(layer);

  const chat8 = { x: 60, y: 110, width: 360, height: 400 };
  const brMin8 = { x: 510, y: 130, width: 94, height: 94 };
  const fcMin8 = { x: 960, y: 220, width: 92, height: 94 };
  const memo8 = { x: 510, y: 480, width: 320, height: 180 };
  const targets = [
    { kind: 'card', id: 'card-chat', element: chatEl, rect: chat8 },
    { kind: 'card', id: 'card-br', element: brEl, rect: brMin8, collapsed: true },
    { kind: 'card', id: 'card-fc', element: fcEl, rect: fcMin8, collapsed: true },
    { kind: 'card', id: 'card-memo', element: memoEl, rect: memo8 },
  ];
  let liveZoom = 0.5;
  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer: layer,
    getTargetRect: (_k, id) => targets.find(t => t.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => liveZoom,
  });
  ctrl.store.addConnector({
    id: 'conn-w11-min',
    from: { kind: 'card', id: 'card-chat' },
    to: { kind: 'card', id: 'card-br' },
    label: '실시간 지표',
    state: 'active',
  });
  ctrl.syncAll();

  const pillEl = doc.querySelector('.egd-desk-connector-pill[data-connector-id="conn-w11-min"]');
  assert.ok(pillEl, 'minimized-endpoint connector pill rendered');
  assert.equal(pillEl.getAttribute('data-connector-occluded'), null, 'pill stays visible (not hidden)');
  const px = parseFloat(pillEl.style.left);
  const py = parseFloat(pillEl.style.top);
  // Real Firefox measured 86.5x23 screen px -> 173x46 world px at 0.5x zoom
  const pillWorldRect = { x: px - 86.5, y: py - 23, width: 173, height: 46 };
  assert.equal(rectOverlapArea(pillWorldRect, chat8), 0, `w11-08 0.5x pill (${px}, ${py}) achieves 0px² overlap with Chat`);
  assert.equal(rectOverlapArea(pillWorldRect, brMin8), 0, `w11-08 0.5x pill (${px}, ${py}) achieves 0px² overlap with minimized Browser tile`);
  assert.equal(rectOverlapArea(pillWorldRect, memo8), 0, `w11-08 0.5x pill (${px}, ${py}) achieves 0px² overlap with Memo`);
  ctrl.dispose();

  // 7c: Verify zoom-settled connector sync hook exists in eg-desk-surface.uc.js
  assert.match(surfaceJs, /syncConnectorsOnZoomSettled/, 'zoom-settled connector re-layout hook wired in pan/zoom controller');
});

// =============================================================================
// 8. Hygiene Check: Zero Unapproved Copy, Zero Forbidden Literals
// =============================================================================
test('Wave 11 hygiene: no forbidden live-profile or hardcoded port literals in changed file-view & connector code', () => {
  assert.doesNotMatch(fileViewJs, /39218|39219|egdesk-work/);
  assert.doesNotMatch(readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs'), 'utf8'), /39218|39219|egdesk-work/);
  assert.doesNotMatch(readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskEntityFrames.sys.mjs'), 'utf8'), /39218|39219|egdesk-work/);
});
