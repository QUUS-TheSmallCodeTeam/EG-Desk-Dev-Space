// Cycle F Part 4 regression tests (임시 이름, 승인 대기):
// Extracts and executes production functions from overlay/JS/eg-desk-surface.uc.js
// across Zones H (Canvas Answer Briefing, Chat Choice Composer, Long-Wait & Browser-Wait),
// I-1 (Native File Pickers, Board Canvas Export, Review Store/Board/Flow, Portable File Read),
// and I-2 (Prezi Arc Camera Glide, Ontology Card Match, Entity Frames Geometry/Sync/Lifecycle).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as TextFilePickers from '../overlay/resources/EGDeskNativeFilePickers.sys.mjs';
import * as BoardExport from '../overlay/resources/EGDeskBoardExport.sys.mjs';
import * as ReviewHandoff from '../overlay/resources/EGDeskReviewHandoff.sys.mjs';
import * as PreziTour from '../overlay/resources/EGDeskPreziTour.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SURFACE_PATH = path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js');
const SURFACE_PATH = process.env.EGDESK_AUDIT_SURFACE_PATH || DEFAULT_SURFACE_PATH;
const SOURCE = fs.readFileSync(SURFACE_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractFn(name) {
  const sigs = [`  function ${name}(`, `  async function ${name}(`];
  let start = -1;
  for (const sig of sigs) {
    start = SOURCE.indexOf(sig);
    if (start >= 0) break;
  }
  assert.ok(start >= 0, `missing top-level function ${name}`);
  const end = SOURCE.indexOf('\n  }\n', start);
  assert.ok(end > start, `unterminated top-level function ${name}`);
  return SOURCE.slice(start, end + 4);
}

function extractSection(beginMark, endMark) {
  const start = SOURCE.indexOf(beginMark);
  assert.ok(start >= 0, `missing section begin: ${beginMark}`);
  const end = SOURCE.indexOf(endMark, start);
  assert.ok(end > start, `missing section end: ${endMark}`);
  return SOURCE.slice(start, end + endMark.length);
}

function makeEl(tag = 'div', props = {}, ...children) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const dataset = {};
  const style = {};
  const node = {
    tagName: String(tag).toUpperCase(),
    localName: String(tag).toLowerCase(),
    nodeType: 1,
    id: '',
    hidden: false,
    disabled: false,
    isConnected: true,
    value: '',
    textContent: '',
    title: '',
    parentNode: null,
    parentElement: null,
    dataset,
    style,
    children: [],
    offsetWidth: 400,
    offsetHeight: 300,
    classList: {
      add: (...list) => { for (const c of list) if (c) classes.add(c); },
      remove: (...list) => { for (const c of list) classes.delete(c); },
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c),
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/)) if (c) classes.add(c); },
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k === 'id') node.id = s;
      if (k === 'class') node.className = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = s;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    _listeners: listeners,
    dispatchEvent(ev) {
      const e = { preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(listeners.get(e.type) || [])]) fn(e);
      return true;
    },
    appendChild(child) {
      if (!child || typeof child !== 'object') {
        if (typeof child === 'string') node.textContent += child;
        return child;
      }
      child.parentNode = node;
      child.parentElement = node;
      node.children.push(child);
      return child;
    },
    append(...items) { for (const item of items.flat()) if (item != null && item !== false) node.appendChild(item); },
    prepend(child) {
      if (!child || typeof child !== 'object') return;
      child.parentNode = node;
      child.parentElement = node;
      node.children.unshift(child);
    },
    after(sibling) {
      if (!node.parentNode || !sibling) return;
      const idx = node.parentNode.children.indexOf(node);
      sibling.parentNode = node.parentNode;
      sibling.parentElement = node.parentNode;
      node.parentNode.children.splice(idx + 1, 0, sibling);
    },
    insertBefore(child, ref) {
      if (!child || typeof child !== 'object') return child;
      child.parentNode = node;
      child.parentElement = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    replaceChildren(...items) {
      for (const ch of node.children) { ch.parentNode = null; ch.parentElement = null; }
      node.children.length = 0;
      for (const item of items.flat()) if (item != null && item !== false) node.appendChild(item);
    },
    remove() {
      node.isConnected = false;
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
      node.parentNode = null;
      node.parentElement = null;
    },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === node) return true; cur = cur.parentNode; }
      return false;
    },
    matches(sel) {
      const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
      return parts.some(part => {
        const clean = part.replace(/^:scope\s*>\s*/, '');
        const tokens = clean.match(/(#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|[a-zA-Z0-9_-]+)/g) || [];
        if (!tokens.length) return false;
        for (const tok of tokens) {
          if (tok.startsWith('#')) { if (node.id !== tok.slice(1)) return false; }
          else if (tok.startsWith('.')) { if (!classes.has(tok.slice(1))) return false; }
          else if (tok.startsWith('[')) {
            const m = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(tok);
            if (!m) return false;
            const val = node.getAttribute(m[1]);
            if (m[2] !== undefined) { if (val !== m[2]) return false; }
            else if (val === null) return false;
          } else {
            if (node.localName !== tok.toLowerCase()) return false;
          }
        }
        return true;
      });
    },
    closest(sel) {
      let cur = node;
      while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentNode; }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      if (sel.startsWith(':scope > ')) {
        const rest = sel.slice(':scope > '.length);
        for (const ch of node.children) if (ch.matches?.(rest)) out.push(ch);
        return out;
      }
      const walk = cur => {
        for (const ch of cur.children || []) {
          if (ch.matches?.(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    focus() { node._focused = true; },
    setSelectionRange() {},
    getBoundingClientRect() { return node._rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'id') node.id = String(v);
    else if (k === 'class') node.className = String(v);
    else if (k === 'hidden') node.hidden = Boolean(v);
    else if (k === 'disabled') node.disabled = Boolean(v);
    else if (k === 'title') node.title = String(v);
    else if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv == null) continue;
        const attr = 'data-' + dk.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
        node.setAttribute(attr, String(dv));
      }
    } else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  node.append(...children);
  return node;
}

function makeDoc() {
  const root = makeEl('html');
  const doc = {
    documentElement: root,
    activeElement: null,
    createElement(tag) { return makeEl(tag); },
    createElementNS(_ns, tag) { return makeEl(tag); },
    getElementById(id) {
      let found = null;
      const walk = cur => {
        if (found) return;
        if (cur.id === id) { found = cur; return; }
        for (const ch of cur.children || []) walk(ch);
      };
      walk(root);
      return found;
    },
    querySelectorAll(sel) {
      if (sel.includes(' > ')) {
        const [parentSel, childSel] = sel.split(' > ').map(s => s.trim());
        const out = [];
        for (const parent of root.querySelectorAll(parentSel)) {
          for (const ch of parent.children) if (ch.matches?.(childSel)) out.push(ch);
        }
        return out;
      }
      return root.querySelectorAll(sel);
    },
    querySelector(sel) { return doc.querySelectorAll(sel)[0] || null; },
  };
  return doc;
}

function makeWin() {
  const listeners = new Map();
  let rafSeq = 0;
  const rafs = new Map();
  return {
    innerWidth: 1280,
    innerHeight: 800,
    closed: false,
    browsingContext: { owned: true },
    _listeners: listeners,
    listenerCount(type) { return listeners.get(type)?.size || 0; },
    addEventListener(type, fn, opts) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
      fn._once = Boolean(opts && typeof opts === 'object' && opts.once);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatchEvent(ev) {
      const set = listeners.get(ev.type);
      if (!set) return;
      for (const fn of [...set]) {
        if (fn._once) set.delete(fn);
        fn({ preventDefault() {}, stopPropagation() {}, ...ev });
      }
    },
    requestAnimationFrame(fn) { const id = ++rafSeq; rafs.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafs.delete(id); },
    _rafs: rafs,
    flushRaf(ts = 100) {
      const batch = [...rafs.entries()];
      rafs.clear();
      for (const [, fn] of batch) fn(ts);
    },
  };
}

// ============================================================================
// Test 1: Zone H-1 — Canvas Answer Briefing Privacy & Finite Geometry Guards
// ============================================================================
test('ZH-1: Canvas Answer Briefing blocks private/auth/sensitive cards from chips/glide and rejects Infinity/NaN geometry', () => {
  const section = extractSection('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN', '  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END');
  const doc = makeDoc();
  const win = makeWin();
  const layer = makeEl('div', { id: 'egd-canvas-layer' });
  doc.documentElement.appendChild(layer);

  const cameraCalls = [];
  const state = {
    pan: { x: NaN, y: Infinity },
    panTarget: { x: NaN, y: 0 },
    zoom: -2,
    zoomTarget: 0,
    codex: { activeThreadId: 't1', authCardEntityId: 'card-auth-id', chatProtocol: {} },
    sourceRefs: { defaultProfileId: 'prof-1' },
    setCanvasViewportTarget(cam) { cameraCalls.push(cam); },
  };
  const geomMap = new Map();
  const api = new Function(
    'document', 'window', 'state', 'designVirtualWatch', 'ChromeUtils', 'TAG', 'console', 'el',
    'performance', 'prefersReducedMotion', 'persistentEntityGeometry', 'safeViewportRect',
    `${section}\nreturn { bridgeCanvasAnswerBriefingField, canvasAnswerBriefingCardPrivateOrSensitive, canvasAnswerBriefingCollectCards, canvasAnswerBriefingGeometryMap, canvasAnswerBriefingPlaceChips, canvasAnswerBriefingSelectStep, canvasAnswerBriefingRenderLayer };`,
  )(
    doc, win, state, { isOn: () => true },
    { importESModule: () => BriefingFlow }, '[audit]', { warn() {} }, makeEl,
    { now: () => 1000 }, () => true, card => geomMap.get(card.id) || null,
    () => ({ left: 100, top: 60, width: 1000, height: 640 }),
  );
  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  // Private/sensitive vectors previously missed by canvasAnswerBriefingCardPrivateOrSensitive
  const pbUse = makeEl('article', { id: 'c-usepb', class: 'egd-canvas-card egd-browser-card' });
  pbUse._xulBrowser = { browsingContext: { usePrivateBrowsing: true } };
  assert.equal(api.canvasAnswerBriefingCardPrivateOrSensitive(pbUse), true, 'usePrivateBrowsing must be private');

  const attrAuth = makeEl('article', { id: 'c-attrauth', class: 'egd-canvas-card egd-browser-card' });
  attrAuth.getAttribute = k => (k === 'data-codex-role' ? 'auth' : null);
  assert.equal(api.canvasAnswerBriefingCardPrivateOrSensitive(attrAuth), true, 'attribute-only data-codex-role=auth must be private');

  const srcUrlLogin = makeEl('article', { id: 'c-srclogin', class: 'egd-canvas-card egd-browser-card' });
  srcUrlLogin._sourceRef = { url: 'https://bank.example/login' };
  assert.equal(api.canvasAnswerBriefingCardPrivateOrSensitive(srcUrlLogin), true, '_sourceRef.url login URL must be sensitive');

  const nestedPb = makeEl('article', { id: 'c-nestedpb', class: 'egd-canvas-card egd-browser-card' });
  nestedPb._browserIdentity = { originAttributes: { privateBrowsingId: 1 } };
  assert.equal(api.canvasAnswerBriefingCardPrivateOrSensitive(nestedPb), true, '_browserIdentity.originAttributes.privateBrowsingId must be private');

  // Infinity geometry card + private card on canvas
  const pubCard = makeEl('article', { id: 'c-pub', class: 'egd-canvas-card egd-browser-card', data: { title: 'Public Doc' } });
  const infCard = makeEl('article', { id: 'c-inf', class: 'egd-canvas-card egd-browser-card', data: { title: 'Inf Geom' } });
  const privCard = makeEl('article', { id: 'c-priv', class: 'egd-canvas-card egd-browser-card', data: { title: 'Secret Bank' } });
  privCard._xulBrowser = { browsingContext: { usePrivateBrowsing: true } };
  layer.append(pubCard, infCard, privCard);
  geomMap.set('c-pub', { x: 100, y: 120, width: 400, height: 300 });
  geomMap.set('c-inf', { x: 0, y: 0, width: Infinity, height: 300 });
  geomMap.set('c-priv', { x: 500, y: 120, width: 400, height: 300 });

  const collected = api.canvasAnswerBriefingCollectCards('t1');
  const infEntry = collected.find(c => c.id === 'c-inf');
  const privEntry = collected.find(c => c.id === 'c-priv');
  assert.equal(infEntry.geometry, null, 'Infinity width geometry must be dropped');
  assert.equal(privEntry.private, true, 'private flag preserved for live-read receipt contract');
  assert.equal(privEntry.title, '', 'private card title redacted');
  assert.equal(privEntry.geometry, null, 'private card geometry redacted');

  // canvasAnswerBriefingPlaceChips must NOT emit chips referencing a private card via explicit briefing.steps
  const stack = makeEl('div');
  const row = api.canvasAnswerBriefingPlaceChips(stack, { id: 't1' }, {
    id: 'm1', role: 'assistant', status: 'done',
    briefing: { steps: [{ id: 's1', targetCardId: 'c-priv', label: 'Secret Step' }] },
  }, null);
  assert.equal(row, null, 'private card must never leak into explicit briefing step chips');

  // canvasAnswerBriefingSelectStep refuses a card that became private and sanitizes poisoned camera state
  const refused = api.canvasAnswerBriefingSelectStep({ answerId: 'a1', steps: [{ id: 's1', targetCardId: 'c-priv', stepNumber: 1, label: 'Secret' }] }, { id: 't1' }, 0);
  assert.equal(refused, null, 'selectStep refuses private target card');

  const okFlow = api.canvasAnswerBriefingSelectStep({ answerId: 'a2', steps: [{ id: 's1', targetCardId: 'c-pub', stepNumber: 1, label: 'Public' }] }, { id: 't1' }, 0);
  assert.ok(okFlow && okFlow.originCamera && Number.isFinite(okFlow.originCamera.pan.x) && okFlow.originCamera.zoom > 0, 'poisoned camera state sanitized');
  assert.ok(cameraCalls.length === 1 && Number.isFinite(cameraCalls[0].pan.x) && cameraCalls[0].zoom > 0);

  // canvasAnswerBriefingRenderLayer skips non-finite annotations
  const rendered = api.canvasAnswerBriefingRenderLayer({
    answerId: 'a3', reducedMotion: true, steps: [], activeIndex: 0,
    annotations: [
      { kind: 'box', stepId: 's1', targetCardId: 'c-pub', rect: { x: NaN, y: 10, width: 100, height: 100 } },
      { kind: 'label', stepId: 's1', targetCardId: 'c-pub', at: { x: Infinity, y: 10 }, label: 'Bad', badge: '1/1', stepNumber: 1, totalSteps: 1 },
    ],
  });
  assert.equal(rendered.children.length, 0, 'non-finite annotations must not render NaNpx/Infinitypx DOM');
});

// ============================================================================
// Test 2: Zone H-2 — Canvas Briefing Listener/rAF/Observer Teardown & Text Node UI
// ============================================================================
test('ZH-2: Canvas Answer Briefing preserves briefing on text-node UI clicks, cancels ask rAF on teardown, and cleans unload/observer leaks', () => {
  const section = extractSection('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN', '  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END');
  const doc = makeDoc();
  const win = makeWin();
  const layer = makeEl('div', { id: 'egd-canvas-layer' });
  const pubCard = makeEl('article', { id: 'c-1', class: 'egd-canvas-card egd-browser-card' });
  const composer = makeEl('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
  layer.appendChild(pubCard);
  doc.documentElement.append(layer, composer);

  let lookOn = true;
  let observeThrow = false;
  let observerDisconnects = 0;
  win.MutationObserver = class {
    observe() { if (observeThrow) throw new Error('observe failed'); }
    disconnect() { observerDisconnects += 1; }
  };

  const state = { pan: { x: 0, y: 0 }, zoom: 1, codex: { activeThreadId: 't1', chatProtocol: {} }, setCanvasViewportTarget() {} };
  const api = new Function(
    'document', 'window', 'state', 'designVirtualWatch', 'ChromeUtils', 'TAG', 'console', 'el',
    'performance', 'prefersReducedMotion', 'persistentEntityGeometry', 'safeViewportRect',
    `${section}\nreturn { bridgeCanvasAnswerBriefingField, syncCanvasAnswerBriefingActive, canvasAnswerBriefingSelectStep, canvasAnswerBriefingAskStep, canvasAnswerBriefingTeardown, canvasAnswerBriefingSyncLookObserver };`,
  )(
    doc, win, state, { isOn: () => lookOn },
    { importESModule: () => BriefingFlow }, '[audit]', { warn() {} }, makeEl,
    { now: () => 1000 }, () => true, () => ({ x: 100, y: 100, width: 400, height: 300 }),
    () => ({ left: 100, top: 60, width: 1000, height: 640 }),
  );

  // Observe failure must disconnect created observer
  observeThrow = true;
  api.canvasAnswerBriefingSyncLookObserver(true);
  assert.equal(observerDisconnects, 1, 'failed observe() must disconnect observer');
  observeThrow = false;

  // Enable, select step, then dispatch pointerdown on a Text node inside .egd-canvas-briefing-row
  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });
  const briefingRow = makeEl('div', { class: 'egd-canvas-briefing-row' });
  doc.documentElement.appendChild(briefingRow);
  const textNodeTarget = { nodeType: 3, parentElement: briefingRow };

  const flow = api.canvasAnswerBriefingSelectStep({ answerId: 'a1', steps: [{ id: 's1', targetCardId: 'c-1', stepNumber: 1, label: 'Card 1' }] }, { id: 't1' }, 0);
  assert.equal(flow.status, 'active');
  assert.equal(win.listenerCount('unload'), 1);

  win.dispatchEvent({ type: 'pointerdown', target: textNodeTarget });
  assert.equal(win.listenerCount('pointerdown'), 1, 'clicking text node inside briefing UI must NOT interrupt briefing');

  // Schedule follow-up ask rAF, then teardown BEFORE rAF fires: composer.value must NOT be overwritten
  api.canvasAnswerBriefingAskStep({ id: 's1', stepNumber: 1, targetCardId: 'c-1', label: 'Card 1' }, 't1');
  assert.equal(win._rafs.size, 1);

  // Look off FIRST, then cap off: unload listener must be removed (zero leak)
  lookOn = false;
  api.syncCanvasAnswerBriefingActive();
  api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: false } });
  assert.equal(win.listenerCount('unload'), 0, 'look-off -> cap-off must not leak unload listener');
  assert.equal(win._rafs.size, 0, 'ask rAF cancelled on disable/teardown');
  win.flushRaf();
  assert.equal(composer.value, '', 'cancelled ask rAF must not mutate composer');
});

// ============================================================================
// Test 3: Zone H-3 — mountChatChoiceComposer Feature-Off Gate & Null Binding
// ============================================================================
test('ZH-3: mountChatChoiceComposer aborts in-flight session on feature disable and survives null attach', async () => {
  const fnSrc = extractFn('mountChatChoiceComposer');
  const mount = new Function(`${fnSrc}\nreturn mountChatChoiceComposer;`)();
  let featureOn = true;
  let postCount = 0;
  let readCalls = 0;
  let resolveMode;
  const input = Object.assign(makeEl('textarea'), { isConnected: true, value: '어느 쪽이 나을까요?', dataset: { threadId: 'r1' } });
  const choice = mount({
    el: makeEl,
    readMode: signal => { readCalls += 1; return new Promise(r => { resolveMode = { r, signal }; }); },
    postChoice: async () => { postCount += 1; return { status: 'recommended', index: 0 }; },
    openSettings: () => {},
    makeController: () => new AbortController(),
    makeRequestId: () => 'req-1',
    enabled: () => featureOn,
  });

  // Null/empty attach must not throw
  assert.doesNotThrow(() => choice.attach(null));
  assert.doesNotThrow(() => choice.attach({}));

  choice.attach({
    input,
    readScope: () => ({ key: 'k1', editKey: 'e1', clientThreadId: 'r1', conversationId: 'c1', profileId: 'p1', question: input.value }),
    setDraft: () => {},
  });
  choice.sync();
  const triggerEl = choice.trigger;
  const panelEl = choice.panel;
  triggerEl.dispatchEvent({ type: 'click' });
  const fields = panelEl.querySelectorAll('[data-testid="chat-choice-option"]');
  assert.equal(fields.length, 2);
  fields[0].value = 'A'; fields[0].dispatchEvent({ type: 'input' });
  fields[1].value = 'B'; fields[1].dispatchEvent({ type: 'input' });
  panelEl.querySelector('[data-testid="chat-choice-review"]').dispatchEvent({ type: 'click' });
  assert.equal(readCalls, 1);
  assert.equal(resolveMode.signal.aborted, false);

  // Capability turns OFF while check is in-flight -> sync() MUST abort controller & hide panel!
  featureOn = false;
  choice.sync();
  assert.equal(resolveMode.signal.aborted, true, 'feature disable must abort active choice controller');
  assert.equal(panelEl.hidden, true, 'panel must hide when feature turns off');
  assert.equal(panelEl.children.length, 0, 'panel children must be cleared when feature turns off');
  resolveMode.r({ configured: true, mode: 'on', boardRevision: 'a'.repeat(64) });
  await new Promise(r => setImmediate(r));
  assert.equal(postCount, 0);
});

// ============================================================================
// Test 4: Zone H-4 — Long-Wait & Browser-Wait Timer/Unload Leaks & NaN Clock
// ============================================================================
test('ZH-4: longWait & browserWait prevent NaN:NaN, reject disconnected cards, clear timers on feature-off and window unload', () => {
  const longSec = extractSection('  // EGD-DESIGN-V9-LONGWAIT-JS-BEGIN', '  // EGD-DESIGN-V9-LONGWAIT-JS-END');
  const browserSec = extractSection('  // EGD-DESIGN-V9-BROWSERWAIT-JS-BEGIN', '  // EGD-DESIGN-V9-BROWSERWAIT-JS-END');
  const win = makeWin();
  const state = {};
  let look = true;
  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'browserDisplayHost',
    `${longSec}\n${browserSec}\nreturn { bridgeLongWaitField, longWaitClock, longWaitBegin, browserWaitHold, browserWaitEnd, browserWaitSync };`,
  )(state, { isOn: () => look }, win, u => u);

  assert.equal(api.longWaitClock(NaN), '0:00', 'NaN clock must not render NaN:NaN');
  assert.equal(api.longWaitClock(Infinity), '0:00', 'Infinity clock must not render Infinity:NaN');

  const timers = new Map();
  let seq = 0, nowMs = 0;
  const env = {
    now: () => nowMs,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: nowMs + ms, every: 0 }); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: (fn, ms) => { const id = ++seq; timers.set(id, { fn, at: nowMs + ms, every: ms }); return id; },
    clearInterval: id => timers.delete(id),
  };

  api.bridgeLongWaitField({ capabilities: { longWaitLine: true } });

  // Already-disconnected card must not arm timer
  const deadCard = Object.assign(makeEl('article'), { isConnected: false, ownerDocument: makeDoc() });
  assert.equal(api.longWaitBegin(deadCard, 'dead.txt', env), null);
  assert.equal(timers.size, 0, 'disconnected card must arm 0 timers');

  // Active browserWait + hold safety timer: turning feature OFF clears timers + data attribute
  const card = Object.assign(makeEl('article'), { ownerDocument: makeDoc() });
  const bState = { loading: true, uri: 'https://slow.example/' };
  api.browserWaitSync(card, bState, env);
  assert.equal(api.browserWaitHold(card, bState, () => { throw new Error('must not fire after disable'); }, env), true);
  assert.equal(timers.size, 2, '10s long-wait + 112s safety timers armed');
  assert.equal(win.listenerCount('unload'), 1);

  api.bridgeLongWaitField({ capabilities: { longWaitLine: false } });
  assert.equal(timers.size, 0, 'disabling longWaitLine must clear all long-wait and browser-wait timers');
  assert.equal(card.getAttribute('data-egd-browserwait'), null);
  assert.equal(win.listenerCount('unload'), 0);

  // Active browserWait on window unload clears all timers & attributes
  api.bridgeLongWaitField({ capabilities: { longWaitLine: true } });
  api.browserWaitSync(card, bState, env);
  api.browserWaitHold(card, bState, () => { throw new Error('must not fire after unload'); }, env);
  assert.equal(timers.size, 2);
  win.dispatchEvent({ type: 'unload' });
  assert.equal(timers.size, 0, 'window unload must clear browserWait & longWait timers');
  assert.equal(card._egdBrowserWait, undefined);
});

// ============================================================================
// Test 5: Zone I-1 — Native Pickers & readPortableFile Symlink / Oversize / Abort
// ============================================================================
test('ZI1-1: pickNativeTextOpenFile, pickNativeTextSaveFile, and readPortableFile block symlinks, TOCTOU oversize, and abort hangs', async () => {
  const openSrc = extractFn('pickNativeTextOpenFile');
  const saveSrc = extractFn('pickNativeTextSaveFile');
  const readPortSrc = extractFn('readPortableFile');
  const win = makeWin();
  const Ci = { nsIFilePicker: { modeOpen: 1, modeSave: 2, returnOK: 0, returnCancel: 1, returnReplace: 2, filterAll: 1 } };
  const pickers = [];
  const Cc = {
    '@mozilla.org/filepicker;1': {
      createInstance() {
        const p = {
          filters: [],
          init() {},
          appendFilter(...args) { this.filters.push(args); },
          appendFilters() {},
          open(cb) { this.cb = cb; pickers.push(this); },
        };
        return p;
      },
    },
  };
  let readBytesReturn = new Uint8Array(10);
  const IOUtils = { async read() { return readBytesReturn; } };
  const PortableState = { PORTABLE_MAX_FILE_BYTES: 1024, PORTABLE_EXTENSION: '.egdesk' };

  const api = new Function(
    'Cc', 'Ci', 'window', 'IOUtils', 'PortableState',
    `${openSrc}\n${saveSrc}\n${readPortSrc}\nreturn { pickNativeTextOpenFile, pickNativeTextSaveFile, readPortableFile };`,
  )(Cc, Ci, win, IOUtils, PortableState);

  // 1. Symlink rejected in pickNativeTextOpenFile
  const pOpenSym = api.pickNativeTextOpenFile({ accept: '.md' });
  const openPicker = pickers.at(-1);
  openPicker.file = { path: '/tmp/link.md', leafName: 'link.md', isSymlink: () => true };
  openPicker.cb(Ci.nsIFilePicker.returnOK);
  await assert.rejects(pOpenSym, /File selection unavailable/, 'open picker must reject symlinks');

  // 2. Abort settles pickNativeTextOpenFile immediately without hanging
  const ac1 = new AbortController();
  const pOpenAbort = api.pickNativeTextOpenFile({ accept: '.md', signal: ac1.signal });
  ac1.abort();
  assert.deepEqual(await pOpenAbort, { cancelled: true });

  // 3. Symlink rejected in pickNativeTextSaveFile + extensionless filename doesn't add *.README
  const pSaveNoExt = api.pickNativeTextSaveFile({ fileName: 'README', contentType: 'text/markdown' });
  const savePicker = pickers.at(-1);
  assert.equal(savePicker.filters.length, 0, 'extensionless filename must not fabricate bogus filter');
  savePicker.file = { path: '/tmp/README', leafName: 'README', isSymlink: () => true };
  savePicker.cb(Ci.nsIFilePicker.returnOK);
  await assert.rejects(pSaveNoExt, /File selection unavailable/, 'save picker must reject symlinks');

  // 4. readPortableFile rejects TOCTOU oversized read (fileSize <= maxBytes, actual bytes = maxBytes + 1)
  readBytesReturn = new Uint8Array(101);
  const pPortBig = api.readPortableFile({ maxBytes: 100 });
  const portPicker1 = pickers.at(-1);
  portPicker1.file = { path: '/tmp/a.egdesk', leafName: 'a.egdesk', fileSize: 50, isSymlink: () => false };
  portPicker1.cb(Ci.nsIFilePicker.returnOK);
  await assert.rejects(pPortBig, { code: 'PORTABLE_FILE_TOO_LARGE' }, 'TOCTOU oversized read must reject');

  // 5. readPortableFile rejects symlinks and settles null immediately on abort
  const pPortSym = api.readPortableFile({ maxBytes: 100 });
  const portPicker2 = pickers.at(-1);
  portPicker2.file = { path: '/tmp/sym.egdesk', leafName: 'sym.egdesk', fileSize: 10, isSymlink: () => true };
  portPicker2.cb(Ci.nsIFilePicker.returnOK);
  await assert.rejects(pPortSym, /File selection unavailable/, 'readPortableFile must reject symlinks');

  const ac2 = new AbortController();
  const pPortAbort = api.readPortableFile({ maxBytes: 100, signal: ac2.signal });
  ac2.abort();
  assert.equal(await pPortAbort, null, 'readPortableFile must settle null on abort while picker is open');
});

// ============================================================================
// Test 6: Zone I-1 — Board Canvas Export TOCTOU Profile Guard, Error Recovery & Unload
// ============================================================================
test('ZI1-2: createBoardCanvasExportSession handles latestBoard rejection, fences profile switch, guards prototype IDs, and disposes on unload', async () => {
  const createSrc = extractFn('createBoardCanvasExportSession');
  const openSrc = extractFn('openBoardCanvasExport');
  const doc = makeDoc();
  const win = makeWin();
  const projection = { id: 'proj-1', boardId: 'board-1', title: 'Board 1', dirty: false };
  const region = makeEl('section', { id: 'proj-1', data: { boardId: 'board-1' } });
  doc.documentElement.appendChild(region);

  const state = { boards: { projections: { 'proj-1': projection } } };
  let activeProfile = '/profiles/A';
  let knownHead = null;
  let latestImpl = async () => { throw new Error('bridge disconnected'); };
  let pickerCb = null;
  let writes = 0;

  const adapter = TextFilePickers.createEGDeskTextFilePickers({
    pickOpenFile: async () => ({ cancelled: true }),
    pickSaveFile: () => new Promise(resolve => { pickerCb = resolve; }),
    stat: async () => ({ type: 'regular', size: 0 }),
    readBytes: async () => new Uint8Array(),
    writeNewFile: async (_p, bytes) => { writes += 1; return bytes.byteLength; },
  });

  const api = new Function(
    'deskStoreSync', 'nativeTextFilePickers', 'state', 'el', 'document', 'window', 'BoardExport',
    'deskStoreRequest', 'deskIcon', 'reviewProfilePath', 'boardVersionHistoryReady',
    `let boardCanvasExportRef = null;\n${createSrc}\n${openSrc}\nreturn { createBoardCanvasExportSession, openBoardCanvasExport };`,
  )(
    () => ({ status: () => ({ ready: true }), knownHead: () => knownHead, latestBoard: () => latestImpl() }),
    () => adapter, state, makeEl, doc, win, BoardExport,
    async () => ({ status: 200, body: { canvas: { nodes: [], edges: [] }, report: { nodes: 0, edges: 0, omitted: [] } } }),
    () => makeEl('svg'), () => activeProfile, () => true,
  );

  // 1. Prototype key rejected by openBoardCanvasExport
  const protoEl = makeEl('section', { id: 'constructor' });
  doc.documentElement.appendChild(protoEl);
  assert.equal(api.openBoardCanvasExport('constructor'), undefined);

  // 2. latestBoard rejection transitions UI to failed (aria-busy=false) instead of hanging busy
  const s1 = api.createBoardCanvasExportSession(projection, region);
  await s1.start();
  const panel1 = doc.querySelector('[data-testid="board-canvas-export"]');
  assert.ok(panel1, 'export panel rendered');
  assert.equal(panel1.dataset.state, 'failed', 'latestBoard throw must leave panel failed, not stuck fetching');
  assert.equal(panel1.getAttribute('aria-busy'), 'false');
  s1.dispose();

  // 3. Profile switch while OS save picker is open fences beginWrite -> 0 writes!
  knownHead = 2;
  const s2 = api.createBoardCanvasExportSession(projection, region);
  const pSave = s2.start();
  await new Promise(r => setImmediate(r));
  assert.ok(pickerCb, 'save picker opened');
  activeProfile = '/profiles/B';
  pickerCb({ path: '/tmp/out.canvas', filename: 'out.canvas' });
  await pSave;
  assert.equal(writes, 0, 'profile switch mid-picker must fence beginWrite with 0 writes');
  s2.dispose();

  // 4. Window unload disposes active session and removes panel
  activeProfile = '/profiles/A';
  const s3 = api.createBoardCanvasExportSession(projection, region);
  void s3.start();
  await new Promise(r => setImmediate(r));
  assert.ok(doc.querySelector('[data-testid="board-canvas-export"]'));
  win.dispatchEvent({ type: 'unload' });
  assert.equal(doc.querySelector('[data-testid="board-canvas-export"]'), null, 'unload must dispose export session and remove panel');
});

// ============================================================================
// Test 7: Zone I-1 — Review Store Rollback, Corrupt Key Resilience & Cross-Profile Guard
// ============================================================================
test('ZI1-3: reviewStore rolls back on savePrefFile error; forgetReviewBoards survives corrupt keys; reviewBoard blocks cross-profile & JSON string trap', () => {
  const fns = [
    extractFn('reviewStore'), extractFn('forgetReviewBoards'), extractFn('reviewProfilePath'),
    extractFn('reviewContext'), extractFn('isReviewContextCurrent'), extractFn('reviewBoard'),
    extractFn('findReviewBoard'), extractFn('isReviewBoardCurrent'), extractFn('reviewFlow'),
  ].join('\n');

  const doc = makeDoc();
  const win = makeWin();
  const canvasLayer = makeEl('div', { id: 'egd-canvas-layer' });
  const region = makeEl('section', { id: 'proj-1', data: { boardId: 'board-a' } });
  canvasLayer.appendChild(region);
  doc.documentElement.appendChild(canvasLayer);

  const projection = { id: 'proj-1', boardId: 'board-a', title: 'Board A' };
  const state = {
    surface: { restoring: false },
    agenda: { restoreInProgress: false },
    boards: { projections: { 'proj-1': projection }, activeProjectionId: 'proj-1' },
  };
  const prefsMap = new Map();
  let failSavePref = false;
  let currentProfile = '/profiles/alpha';
  const notices = [];
  const prefStore = {
    getStringPref: (k, def = '') => (prefsMap.has(k) ? prefsMap.get(k) : def),
    setStringPref: (k, v) => { prefsMap.set(k, v); },
    savePrefFile: () => { if (failSavePref) throw new Error('disk full'); },
  };
  const api = new Function(
    'ReviewHandoff', 'servicesRef', 'Ci', 'document', 'window', 'state', 'boardNotice',
    'boardCloseInFlight', 'coerceAgendaStore', 'BoardLifecycle', 'boardProjectionsFor',
    'reviewHandoffReady', 'deskStoreRequest', 'readPortableFile', 'renderReviewDialog',
    `const REVIEW_PREF = 'egdesk.review.handoff.local.v1';
     let reviewContextEpoch = 0, reviewFlowRef = null, reviewFlowUnloadBound = false, reviewStoreRef = null, reviewOpener = null;
     const blockedReviewBoardIds = new Set();
     ${fns}
     return { reviewStore, forgetReviewBoards, isReviewContextCurrent, reviewBoard, findReviewBoard, isReviewBoardCurrent, reviewFlow, blockedReviewBoardIds };`,
  )(
    ReviewHandoff,
    () => ({ prefs: prefStore, dirsvc: { get: () => ({ path: currentProfile }) } }),
    { nsIFile: {} }, doc, win, state, m => notices.push(m),
    new Set(), () => ({ meta: { 'board-a': { createdAt: 1700000000000 } } }),
    { isBoardTrashed: () => false },
    id => (id === 'board-a' ? [projection] : []),
    () => true, async () => ({ status: 200, body: {} }), async () => null, () => {},
  );

  // 1. Seed store with 1 valid row + 1 row whose boardId string is corrupt non-JSON
  const validRow = { boardId: JSON.stringify(['board-a', 1700000000000]), requestId: '11111111-1111-4111-8111-111111111111', requestDigest: 'a'.repeat(64), at: 1000, answer: null };
  const corruptKeyRow = { boardId: 'not-json-at-all', requestId: '22222222-2222-4222-8222-222222222222', requestDigest: 'b'.repeat(64), at: 1001, answer: null };
  prefsMap.set('egdesk.review.handoff.local.v1', JSON.stringify({ version: 1, rows: [validRow, corruptKeyRow] }));

  assert.equal(api.forgetReviewBoards(['board-a']), true, 'corrupt non-JSON row boardId must not crash forgetReviewBoards');
  assert.equal(api.blockedReviewBoardIds.has('board-a'), false);
  const remaining = JSON.parse(prefsMap.get('egdesk.review.handoff.local.v1')).rows;
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].boardId, 'not-json-at-all');

  // 2. reviewStore write rolls back in-memory pref when savePrefFile throws
  const beforePref = prefsMap.get('egdesk.review.handoff.local.v1');
  failSavePref = true;
  assert.throws(() => api.reviewStore().reset(), /disk full/);
  assert.equal(prefsMap.get('egdesk.review.handoff.local.v1'), beforePref, 'in-memory pref must roll back when savePrefFile fails');
  failSavePref = false;

  // 3. isReviewContextCurrent(null) returns false safely; findReviewBoard('"ab"') returns null
  assert.equal(api.isReviewContextCurrent(null), false);
  assert.equal(api.findReviewBoard('"board-a"'), null, 'JSON string literal must not destructure in findReviewBoard');

  // 4. Cross-profile contamination blocked even when boardId + createdAt match
  const boardAlpha = api.reviewBoard(projection);
  assert.ok(boardAlpha && api.isReviewBoardCurrent(boardAlpha));
  currentProfile = '/profiles/beta';
  assert.equal(api.isReviewBoardCurrent(boardAlpha), false, 'board bound to Profile Alpha must be rejected in Profile Beta');

  // 5. reviewFlow registers unload handler to close/abort on window teardown
  currentProfile = '/profiles/alpha';
  const flow = api.reviewFlow();
  flow.openFile();
  assert.ok(flow.view(), 'review flow open');
  assert.equal(win.listenerCount('unload'), 1);
  win.dispatchEvent({ type: 'unload' });
  assert.equal(flow.view(), null, 'window unload must close review flow');
});

// ============================================================================
// Test 8: Zone I-2 — Prezi Arc Camera Safety/Race/Unload & Ontology Match Privacy
// ============================================================================
test('ZI2-1/2: glideCameraWithPreziArc sanitizes zoom/pan, cancels running arc on immediate jump & unload; collectOpenCanvasCardsForOntologyMatch excludes detached/private cards', () => {
  const ensureSrc = extractFn('ensurePreziArcPlayer');
  const glideSrc = extractFn('glideCameraWithPreziArc');
  const collectSrc = extractFn('collectOpenCanvasCardsForOntologyMatch');
  const inspectSrc = extractFn('inspectOntologySubjectFromEntityFrame');

  const doc = makeDoc();
  const win = makeWin();
  const layer = makeEl('div', { id: 'egd-canvas-layer' });
  doc.documentElement.appendChild(layer);

  const camCalls = [];
  const state = {
    pan: { x: NaN, y: Infinity },
    zoom: -3,
    codex: { authCardEntityId: 'card-auth-id', threads: [] },
    setCanvasViewportTarget(cam) { camCalls.push(cam); },
  };
  let reduced = false;
  const api = new Function(
    'window', 'document', 'state', 'PreziTour', 'safeViewportRect', 'prefersReducedMotion',
    'spawnOntologyMapCard', 'isOntologyVisualGraphView',
    `let preziArcPlayerInstance = null;\n${ensureSrc}\n${glideSrc}\n${collectSrc}\n${inspectSrc}\nreturn { ensurePreziArcPlayer, glideCameraWithPreziArc, collectOpenCanvasCardsForOntologyMatch, inspectOntologySubjectFromEntityFrame };`,
  )(
    win, doc, state, PreziTour,
    () => ({ left: 0, top: 0, width: 1280, height: 800 }), () => reduced,
    () => null, () => true,
  );

  // 1. Invalid rect rejected; null options + poisoned state.pan/zoom sanitized
  assert.equal(api.glideCameraWithPreziArc({ x: NaN, y: 0, width: 300, height: 200 }, null), null);
  const arc1 = api.glideCameraWithPreziArc({ x: 400, y: 300, width: 320, height: 220 }, null);
  assert.ok(arc1 && Number.isFinite(arc1.fromCamera.pan.x) && arc1.fromCamera.zoom > 0);
  assert.equal(win._rafs.size, 1, 'animated Prezi arc scheduled rAF');

  // 2. Immediate glide MUST cancel running rAF arc so next frame doesn't overwrite camera
  const beforeImmediate = camCalls.length;
  api.glideCameraWithPreziArc({ x: 900, y: 600, width: 300, height: 200 }, { immediate: true });
  assert.equal(win._rafs.size, 0, 'immediate glide must cancel running Prezi arc rAF');
  assert.equal(camCalls.length, beforeImmediate + 1);

  // 3. Unload cancels running Prezi arc rAF
  api.glideCameraWithPreziArc({ x: 200, y: 100, width: 300, height: 200 });
  assert.equal(win._rafs.size, 1);
  win.dispatchEvent({ type: 'unload' });
  assert.equal(win._rafs.size, 0, 'window unload must cancel active Prezi arc rAF');

  // 4. collectOpenCanvasCardsForOntologyMatch skips detached/closing/private/auth/excluded cards & survives throwing fileView
  const okCard = makeEl('article', { id: 'c-ok', class: 'egd-canvas-card egd-file-card', data: { title: 'Public Spec' } });
  okCard._fileView = { snapshot() { throw new Error('disposed file view'); } };
  const detachedCard = Object.assign(makeEl('article', { id: 'c-det', class: 'egd-canvas-card egd-memo-card', data: { memoText: 'Detached' } }), { isConnected: false });
  const authCard = makeEl('article', { id: 'c-auth', class: 'egd-canvas-card egd-browser-card', data: { codexRole: 'auth', title: 'Login' } });
  const pbCard = makeEl('article', { id: 'c-pb', class: 'egd-canvas-card egd-browser-card', data: { title: 'Private' } });
  pbCard._xulBrowser = { browsingContext: { usePrivateBrowsing: true } };
  const exclCard = makeEl('article', { id: 'c-excl', class: 'egd-canvas-card egd-memo-card', data: { egdExcluded: 'true', memoText: 'Excluded' } });
  layer.append(okCard, detachedCard, authCard, pbCard, exclCard);

  const matched = api.collectOpenCanvasCardsForOntologyMatch();
  assert.deepEqual(matched.map(c => c.id), ['c-ok'], 'only connected non-private card collected');

  // 5. inspectOntologySubjectFromEntityFrame refuses detached provided card
  const deadOnto = Object.assign(makeEl('article', { id: 'onto-dead' }), { isConnected: false, _ontologyState: {} });
  assert.equal(api.inspectOntologySubjectFromEntityFrame('subj-1', 'S1', { card: deadOnto }), null);
});

// ============================================================================
// Test 9: Zone I-2 — Entity Frames Geometry, Sync Cache, Unload & Reinstall
// ============================================================================
test('ZI2-3/4: Entity Frames sanitize geometry, invalidate sync cache on frame swap, tear down all listeners on unload, and allow reinstall after destroy', () => {
  const safeMinSrc = extractFn('getEntityFrameSafeMinLeft');
  const originSrc = extractFn('graphFrameOrigin');
  const syncLinksSrc = extractFn('syncGraphFrameLinks');
  const promoteSrc = extractFn('promoteEntityFrameFromDetail');
  const syncOntoSrc = extractFn('syncEntityFramesFromOntologyGraph');
  const installSrc = extractFn('installEntityFrames');

  const doc = makeDoc();
  const win = makeWin();
  const rail = makeEl('aside', { id: 'egd-desk-rail' });
  rail._rect = { left: 0, right: NaN, width: 80, height: 600 };
  const canvasLayer = makeEl('div', { id: 'egd-canvas-layer' });
  const nanCard = makeEl('article', { id: 'c-nan', class: 'egd-canvas-card' });
  canvasLayer.appendChild(nanCard);
  doc.documentElement.append(rail, canvasLayer);

  const state = { pan: { x: Infinity, y: NaN }, zoom: Infinity, boards: { projections: {} }, refreshSemanticProjections() {} };
  const api = new Function(
    'window', 'document', 'state', 'el', 'svgEl', 'EntityFrames', 'PreziTour', 'CustomEvent',
    'safeViewportRect', 'prefersReducedMotion', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'markAgendaDirty', 'refreshDeskMinimap', 'writeSurfacePref', 'readSurfacePref', 'glideCameraWithPreziArc',
    `const ENTITY_FRAMES_PREF_KEY = 'egdesk.entityFrames.v1';
     let entityFramesRuntime = null, preziConnectorsLayer = null;
     let lastSyncedOntologyGraphRef = null, lastSyncedOntologyFrameCount = -1, lastSyncedOntologyRuntimeRef = null, lastSyncedOntologyFrameSig = '';
     const promotedEntityFrameDetails = new WeakSet();
     ${safeMinSrc}\n${originSrc}\n${syncLinksSrc}\n${promoteSrc}\n${syncOntoSrc}\n${installSrc}
     return { getEntityFrameSafeMinLeft, graphFrameOrigin, syncGraphFrameLinks, promoteEntityFrameFromDetail, syncEntityFramesFromOntologyGraph, installEntityFrames };`,
  )(
    win, doc, state, makeEl, makeEl, EntityFrames, PreziTour,
    class FakeCustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    () => ({ left: 0, top: 0, width: 1280, height: 800 }), () => true,
    () => ({ x: NaN, y: NaN, width: NaN, height: NaN }), () => {}, () => {}, () => {}, () => {}, () => null, () => null,
  );

  // 1. Poisoned railRect.right=NaN & state.zoom=Infinity / state.pan.x=Infinity -> finite safeMinLeft
  const minLeft = api.getEntityFrameSafeMinLeft();
  assert.ok(Number.isFinite(minLeft), `expected finite minLeft, got ${minLeft}`);

  // 2. graphFrameOrigin survives NaN card obstacle & returns finite coords (never undefined)
  const pos = api.graphFrameOrigin({ x: 100, y: 100 }, 112, [{ subjectId: 's1', bounds: { x: NaN, y: 0, width: 200, height: 150 } }], 's2', null);
  assert.ok(pos && Number.isFinite(pos.x) && Number.isFinite(pos.y), `expected finite origin, got ${JSON.stringify(pos)}`);

  // 3. Install, verify unload tears down ALL window listeners & clears runtime, and reinstall works!
  const rt1 = api.installEntityFrames(canvasLayer);
  assert.ok(rt1);
  assert.equal(win.listenerCount('pointermove'), 1);
  assert.equal(win.listenerCount('keydown'), 1);
  assert.equal(win.listenerCount('unload'), 1);
  assert.equal(win.listenerCount(EntityFrames.ENTITY_FRAME_EVENT_PROMOTE), 1);

  // promoteEntityFrameFromDetail(null) doesn't crash
  assert.doesNotThrow(() => api.promoteEntityFrameFromDetail(null));

  // syncEntityFramesFromOntologyGraph re-syncs when frame is replaced (same frame count = 1!)
  const graph = { mapV2: true };
  const mapV2 = { buildOntologyHumanModel: () => ({ topics: [{ id: 'subj-a', label: 'A', activeFactCount: 3 }, { id: 'subj-b', label: 'B', activeFactCount: 7 }] }) };
  const fA = rt1.store.promoteSubjectToFrame({ subjectId: 'subj-a', label: 'A', factCount: 0, origin: { x: 200, y: 200 } }).frame;
  assert.equal(api.syncEntityFramesFromOntologyGraph(graph, mapV2), 1);
  assert.equal(rt1.store.getFrame(fA.frameId).factCount, 3);
  rt1.store.removeFrame(fA.frameId);
  const fB = rt1.store.promoteSubjectToFrame({ subjectId: 'subj-b', label: 'B', factCount: 0, origin: { x: 200, y: 200 } }).frame;
  assert.equal(api.syncEntityFramesFromOntologyGraph(graph, mapV2), 1, 'same-count replaced frame must not be skipped by stale cache');
  assert.equal(rt1.store.getFrame(fB.frameId).factCount, 7);

  // Window unload cleans ALL listeners & clears entityFramesRuntime
  win.dispatchEvent({ type: 'unload' });
  assert.equal(win.listenerCount('pointermove'), 0, 'unload must remove pointermove');
  assert.equal(win.listenerCount('keydown'), 0, 'unload must remove keydown');
  assert.equal(win.listenerCount('keyup'), 0, 'unload must remove keyup');
  assert.equal(win.listenerCount('pointerup'), 0, 'unload must remove pointerup');
  assert.equal(win.listenerCount('pointercancel'), 0, 'unload must remove pointercancel');
  assert.equal(win.listenerCount('blur'), 0, 'unload must remove blur');
  assert.equal(win.listenerCount('pagehide'), 0, 'unload must remove pagehide');
  assert.equal(win.listenerCount('unload'), 0, 'unload must remove unload');
  assert.equal(win.listenerCount(EntityFrames.ENTITY_FRAME_EVENT_PROMOTE), 0, 'unload must remove promote listener');
  assert.equal(state.entityFrames, null, 'unload must clear state.entityFrames');

  // Reinstall after destroy/unload must return a FRESH working runtime (not the dead rt1)
  const rt2 = api.installEntityFrames(canvasLayer);
  assert.ok(rt2 && rt2 !== rt1, 'installEntityFrames after destroy/unload must create a fresh runtime');
  assert.equal(win.listenerCount('pointermove'), 1);
  rt2.destroy();
  assert.equal(win.listenerCount('pointermove'), 0);

  // Detached canvasLayer refused
  const deadLayer = Object.assign(makeEl('div', { id: 'dead-layer' }), { isConnected: false });
  assert.equal(api.installEntityFrames(deadLayer), null, 'detached canvasLayer must be rejected');
});
