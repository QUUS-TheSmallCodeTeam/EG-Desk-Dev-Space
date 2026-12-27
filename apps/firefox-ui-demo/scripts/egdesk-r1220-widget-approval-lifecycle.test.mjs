import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractBalancedBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `signature not found: ${signature}`);
  const braceStart = signature.endsWith('{') ? start + signature.length - 1 : source.indexOf('{', start);
  assert.ok(braceStart >= 0, `brace not found for: ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) { if (ch === '\n') inLineComment = false; continue; }
    if (inBlockComment) { if (ch === '*' && next === '/') { inBlockComment = false; i += 1; } continue; }
    if (inSingle) { if (ch === '\\') { i += 1; continue; } if (ch === "'") inSingle = false; continue; }
    if (inDouble) { if (ch === '\\') { i += 1; continue; } if (ch === '"') inDouble = false; continue; }
    if (inTemplate) { if (ch === '\\') { i += 1; continue; } if (ch === '`') inTemplate = false; continue; }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unbalanced block for: ${signature}`);
}

class FakeNode {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.localName = String(tag).toLowerCase();
    this.id = '';
    this.className = '';
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.listeners = new Map();
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this._text = '';
    this._classes = new Set();
    this.classList = {
      add: (...xs) => xs.forEach(x => this._classes.add(x)),
      remove: (...xs) => xs.forEach(x => this._classes.delete(x)),
      contains: (x) => this._classes.has(x),
      toggle: (x, force) => {
        if (force === undefined) {
          if (this._classes.has(x)) this._classes.delete(x);
          else this._classes.add(x);
        } else if (force) this._classes.add(x);
        else this._classes.delete(x);
      },
    };
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = []; this._text = String(v ?? ''); }
  appendChild(c) {
    if (c.parentNode) c.remove();
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  append(...xs) { xs.forEach(x => { if (typeof x === 'string') this._text += x; else if (x) this.appendChild(x); }); }
  replaceChildren(...xs) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    this.append(...xs);
  }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'class') { this.className = String(v); this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    if (k === 'value') this.value = String(v);
    if (k === 'disabled') this.disabled = true;
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[key] = String(v);
    }
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) {
    this.attributes.delete(k);
    if (k === 'disabled') this.disabled = false;
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    ev.preventDefault ||= () => {};
    ev.stopPropagation ||= () => {};
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
  }
  click() { this.dispatchEvent({ type: 'click' }); }
  focus() { this.ownerDocument.activeElement = this; }
  select() {}
  closest() { return null; }
  querySelectorAll(sel) {
    const out = [];
    const match = (n) => {
      if (sel.startsWith('.')) return n._classes.has(sel.slice(1));
      const attr = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      if (attr) return n.getAttribute('data-testid') === attr[1] || n.dataset.testid === attr[1];
      return false;
    };
    const walk = (node) => {
      for (const ch of node.children) {
        if (match(ch)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function buildRuntime() {
  const cardsById = new Map();
  const doc = {
    activeElement: null,
    documentElement: null,
    createElement(tag) { return new FakeNode(doc, tag); },
    createElementNS(_ns, tag) { return new FakeNode(doc, tag); },
    createTextNode(t) { const n = new FakeNode(doc, '#text'); n._text = String(t); return n; },
    getElementById(id) { return cardsById.get(id) || null; },
  };
  doc.body = new FakeNode(doc, 'body');
  doc.documentElement = new FakeNode(doc, 'html');
  doc.documentElement.appendChild(doc.body);

  const el = (tag, props = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') n.setAttribute('class', v);
      else if (k === 'data') Object.entries(v || {}).forEach(([dk, dv]) => { n.dataset[dk] = String(dv); n.setAttribute(`data-${dk.replace(/[A-Z]/g, m => '-' + m.toLowerCase())}`, dv); });
      else if (k === 'style') Object.assign(n.style, v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = String(v);
      else n.setAttribute(k, v);
    }
    n.append(...children);
    return n;
  };

  let cardSeq = 0;
  const events = [];
  const state = { canvasConnectors: { list: () => [], update: () => {}, syncAll: () => {} } };
  const spawnDeskWindowShell = (opts) => {
    const root = doc.createElement('article');
    root.id = opts.id;
    root.setAttribute('class', `egd-canvas-card ${opts.className || ''}`);
    const identity = doc.createElement('div');
    const content = doc.createElement('div');
    const header = doc.createElement('header');
    header.appendChild(identity);
    root.appendChild(header);
    root.appendChild(content);
    doc.body.appendChild(root);
    cardsById.set(root.id, root);
    return { root, slots: { header, identity, content } };
  };

  const spawnSrc = extractBalancedBlock(surfaceSource, '  function spawnVisualWidgetCard(options = {}) {');
  const undoApplySrc = extractBalancedBlock(surfaceSource, '    state.applyAtomicUndoGroup = (payload) => {');

  const compiled = new Function(
    'document', 'window', 'CustomEvent', 'Element', 'VisualWidgets', 'el', 'state',
    'cloneJson', 'spawnDeskWindowShell', 'resolveCanvasCardPlacement', 'revealPlacedCanvasCard',
    'markAgendaDirty', 'scheduleDeskSessionSave', 'focusCanvasCard', 'revealOpenCanvasCard',
    'isDeskCanvasCard', 'closeCanvasCard', 'refreshDeskMinimap', 'cardSeq', 'cardZ', 'boardNotice', 'makeSourceRef',
    `${spawnSrc}\n${undoApplySrc};\nreturn { spawnVisualWidgetCard, state };`,
  )(
    doc,
    { dispatchEvent: (ev) => events.push(ev) },
    class FakeCustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    FakeNode,
    VisualWidgets,
    el,
    state,
    (v) => JSON.parse(JSON.stringify(v)),
    spawnDeskWindowShell,
    () => ({ x: 100, y: 100, width: 380, height: 260, quiet: true }),
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    (c) => Boolean(c?.isConnected),
    () => {},
    () => {},
    cardSeq,
    10,
    () => {},
    (kind, ref) => ({ kind, ...ref }),
  );

  return { ...compiled, doc, events };
}

test('renaming pending approval widget from A to B then approving preserves title B in _widgetRecord and keeps headline unchanged', () => {
  const { spawnVisualWidgetCard, events } = buildRuntime();
  const card = spawnVisualWidgetCard({
    id: 'wgt-approval-1',
    spec: {
      widgetType: 'approval',
      id: 'req-widget-1',
      requestId: 'approval-req-42',
      title: '초안 승인 A',
      headline: '고객 안내 메일 발송',
      actionType: 'send-email',
      status: 'pending',
    },
  });

  // Inline rename A -> B
  const titleEl = card.querySelector('.egd-widget-card-title');
  assert.equal(titleEl.textContent, '초안 승인 A');
  titleEl.dispatchEvent({ type: 'dblclick' });
  const input = card.querySelector('.egd-widget-title-input');
  assert.ok(input);
  input.value = '수정된 제목 B';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false });
  assert.equal(card._widgetRecord.title, '수정된 제목 B');
  assert.equal(titleEl.textContent, '수정된 제목 B');

  // Click Approve without re-rendering first
  const approveBtn = card.querySelector('[data-testid="wgt-approval-approve"]');
  assert.ok(approveBtn);
  approveBtn.click();

  assert.equal(card._widgetRecord.status, 'approved');
  assert.equal(card._widgetRecord.title, '수정된 제목 B', 'approval decision must preserve renamed title B instead of reverting to A');
  assert.equal(card._widgetRecord.headline, '고객 안내 메일 발송', 'original approval headline must remain untouched');
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.status, 'approved');
});

test('atomic undo/redo after approving an approval widget does not resurrect pending approval buttons', () => {
  const { spawnVisualWidgetCard, state, events } = buildRuntime();
  const specA = {
    widgetType: 'diagram',
    id: 'diag-1',
    title: '이전 흐름도',
    nodes: [
      { id: 'n1', label: '단계 1' },
      { id: 'n2', label: '단계 2' },
    ],
    edges: [{ from: 'n1', to: 'n2' }],
  };
  const specBPending = {
    widgetType: 'approval',
    id: 'req-widget-2',
    requestId: 'approval-req-99',
    title: '발송 승인 B',
    headline: '외부 공지 발송',
    actionType: 'send-email',
    status: 'pending',
  };

  const card = spawnVisualWidgetCard({ id: 'wgt-approval-2', spec: specA });
  assert.equal(card._renderWidgetRecord(specBPending), true);
  const snapshotBeforeDecision = JSON.parse(JSON.stringify(card._widgetRecord));

  // User approves B
  card.querySelector('[data-testid="wgt-approval-approve"]').click();
  assert.equal(card._widgetRecord.status, 'approved');
  assert.equal(events.length, 1);

  // Undo A<-B, then Redo A->B using stale pending snapshot from placement history
  state.applyAtomicUndoGroup({
    atomicUndoGroup: true,
    direction: 'undo',
    restoreWidgets: [{ id: card.id, widget: specA }],
  });
  assert.equal(card._widgetRecord.widgetType, 'diagram');

  state.applyAtomicUndoGroup({
    atomicUndoGroup: true,
    direction: 'redo',
    restoreWidgets: [{ id: card.id, widget: snapshotBeforeDecision }],
  });

  assert.equal(card._widgetRecord.widgetType, 'approval');
  assert.equal(card._widgetRecord.status, 'approved', 'redo must not resurrect already-approved widget back to pending');
  const approveAfterRedo = card.querySelector('[data-testid="wgt-approval-approve"]');
  assert.equal(approveAfterRedo.disabled, true, 'approve button must stay disabled after redo');
  approveAfterRedo.click();
  assert.equal(events.length, 1, 'clicking redo button must not emit duplicate approval event');
});
