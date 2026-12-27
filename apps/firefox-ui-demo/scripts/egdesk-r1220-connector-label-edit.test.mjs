import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import {
  createCanvasConnectorStore,
  createCanvasConnectorController,
  deconflictConnectorPillPlacements,
  resolveConnectorPillPlacement,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const SURFACE_JS = fs.readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function extractConstFn(src, marker) {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, `marker not found: ${marker}`);
  const bodyStart = src.indexOf('{', start);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (let i = bodyStart; i < src.length; i += 1) {
    const ch = src[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const end = src[i + 1] === ';' ? i + 2 : i + 1;
        return src.slice(start, end);
      }
    }
  }
  throw new Error(`unterminated block for ${marker}`);
}

class FakeNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.id = '';
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.type = '';
    this.hidden = false;
    this.children = [];
    this.parentElement = null;
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = {};
    this.dataset = {};
  }
  get parentNode() { return this.parentElement; }
  get isConnected() {
    let n = this;
    while (n.parentElement) n = n.parentElement;
    return n.tagName === 'HTML' || n.tagName === 'BODY';
  }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    const sib = this.parentElement?.children || [];
    return sib[sib.indexOf(this) + 1] || null;
  }
  setAttribute(k, v) {
    this.attrs.set(k, String(v));
    if (k === 'class') this.className = String(v);
    if (k.startsWith('data-')) {
      const prop = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[prop] = String(v);
    }
  }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  getAttributeNames() { return [...this.attrs.keys()]; }
  removeAttribute(k) {
    this.attrs.delete(k);
    if (k.startsWith('data-')) {
      const prop = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      delete this.dataset[prop];
    }
  }
  appendChild(c) {
    c.remove();
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    c.remove();
    c.parentElement = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(c);
    else this.children.splice(i, 0, c);
    return c;
  }
  removeChild(c) { c.remove(); return c; }
  remove() {
    if (this.parentElement) {
      this.parentElement.children = this.parentElement.children.filter(x => x !== this);
      this.parentElement = null;
    }
  }
  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter(x => x !== fn));
  }
  dispatchEvent(ev) {
    ev.target = this;
    ev.currentTarget = this;
    ev.preventDefault ||= () => {};
    ev.stopPropagation ||= () => {};
    for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
  }
  focus() { if (this._doc) this._doc.activeElement = this; }
  select() {}
  get classList() {
    const n = this;
    return {
      add: (...cs) => { n.className = [...new Set([...String(n.className).split(/\s+/).filter(Boolean), ...cs])].join(' '); },
      remove: (...cs) => { n.className = String(n.className).split(/\s+/).filter(x => x && !cs.includes(x)).join(' '); },
      contains: (c) => String(n.className).split(/\s+/).includes(c),
    };
  }
  matchesSelector(sel) {
    const parts = sel.trim().split(/\s+/);
    const tail = parts[parts.length - 1];
    let rest = tail;
    const attrMatches = [...rest.matchAll(/\[([^=\]]+)(?:="([^"]*)")?\]/g)];
    rest = rest.replace(/\[[^\]]+\]/g, '');
    const classMatches = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map(m => m[1]);
    for (const cls of classMatches) {
      if (!this.classList.contains(cls)) return false;
    }
    for (const [, k, v] of attrMatches) {
      if (!this.attrs.has(k)) return false;
      if (v !== undefined && this.attrs.get(k) !== v) return false;
    }
    return true;
  }
  querySelectorAll(sel) {
    const out = [];
    const parts = sel.trim().split(/\s+/);
    const walk = (node, ancestors) => {
      for (const ch of node.children) {
        if (parts.length === 1) {
          if (ch.matchesSelector(parts[0])) out.push(ch);
        } else if (parts.length === 2) {
          if (ch.matchesSelector(parts[1]) && ancestors.some(a => a.matchesSelector(parts[0]))) out.push(ch);
        }
        walk(ch, [...ancestors, ch]);
      }
    };
    walk(this, [this]);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function makeFakeDoc({ worldFixed = true, edgeBar = true } = {}) {
  const html = new FakeNode('html');
  html.classList.add('egd-design-virtual');
  html.setAttribute('data-egd-card-chrome-layer', '1');
  if (worldFixed) html.setAttribute('data-egd-world-fixed-canvas', '1');
  if (edgeBar) html.setAttribute('data-egd-edge-context-bar', '1');
  const body = new FakeNode('body');
  html.appendChild(body);
  const canvasLayer = new FakeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  body.appendChild(canvasLayer);
  const doc = {
    documentElement: html,
    body,
    activeElement: null,
    createElement(tag) { const n = new FakeNode(tag); n._doc = doc; return n; },
    createElementNS(_ns, tag) { const n = new FakeNode(tag); n._doc = doc; return n; },
    getElementById(id) {
      let hit = null;
      const walk = n => { for (const c of n.children) { if (!hit && c.id === id) hit = c; walk(c); } };
      walk(html);
      return hit;
    },
    querySelector(sel) { return html.querySelector(sel); },
    querySelectorAll(sel) { return html.querySelectorAll(sel); },
  };
  html._doc = doc;
  body._doc = doc;
  canvasLayer._doc = doc;
  return { doc, html, body, canvasLayer };
}

test('R1220 connector §6: untouched blur or Enter does not overwrite concurrent external label update', () => {
  const editorSrc = extractConstFn(SURFACE_JS, 'const openInlineLabelEditor = (connector) => {');
  const { doc, body } = makeFakeDoc();
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-connectors-layer';
  body.appendChild(layer);

  let currentLabel = '초기 라벨 A';
  let updateCalls = 0;
  let persistCalls = 0;
  let syncAllCalls = 0;

  const pill = doc.createElement('div');
  pill.className = 'egd-desk-connector-pill';
  pill.setAttribute('data-connector-id', 'conn-1');
  pill.style.left = '200px';
  pill.style.top = '150px';
  const btn = doc.createElement('button');
  btn.className = 'egd-desk-connector-label-btn';
  btn.textContent = currentLabel;
  pill.appendChild(btn);
  layer.appendChild(pill);

  const el = (tag, props = {}) => {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') node.className = v;
      else if (k === 'data') {
        for (const [dk, dv] of Object.entries(v)) {
          node.setAttribute(`data-${dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(dv));
        }
      } else if (k === 'value') node.value = String(v);
      else node.setAttribute(k, String(v));
    }
    return node;
  };

  const ctx = {
    document: doc,
    window: {},
    el,
    CSS: { escape: s => String(s) },
    controller: {
      ensureLayer: () => layer,
      syncAll: () => { syncAllCalls += 1; },
      syncPillOcclusion: () => {},
    },
    store: {
      getConnector: (id) => (id === 'conn-1' ? { id: 'conn-1', label: currentLabel } : null),
      updateConnector: (_id, patch) => {
        updateCalls += 1;
        currentLabel = patch.label;
      },
    },
    persistConnectors: () => { persistCalls += 1; },
  };

  vm.runInNewContext(`
    let inlineEditorEl = null;
    const closeInlineLabelEditor = () => {
      if (!inlineEditorEl) return;
      inlineEditorEl.remove();
      inlineEditorEl = null;
      try { controller?.syncPillOcclusion?.(); } catch {}
    };
    ${editorSrc}
    globalThis.openInlineLabelEditor = openInlineLabelEditor;
  `, ctx);

  // Open editor while label is A
  ctx.openInlineLabelEditor({ id: 'conn-1', label: '초기 라벨 A' });
  const input = layer.querySelector('.egd-conn-inline-input');
  assert.ok(input);
  assert.equal(input.value, '초기 라벨 A');

  // External update changes connector label to B while editor is open
  currentLabel = '외부 갱신 B';

  // User blurs without editing the input -> B must be preserved, NOT overwritten with A
  input.dispatchEvent({ type: 'blur' });
  assert.equal(currentLabel, '외부 갱신 B', 'untouched blur must not overwrite external label update');
  assert.equal(updateCalls, 0, 'store.updateConnector should not be called when input was untouched');
  assert.equal(persistCalls, 0);

  // Now open again, user DOES edit the input to C, and presses Enter -> C must commit
  ctx.openInlineLabelEditor({ id: 'conn-1', label: currentLabel });
  const input2 = layer.querySelector('.egd-conn-inline-input');
  input2.value = '사용자 수정 C';
  input2.dispatchEvent({ type: 'input' });
  input2.dispatchEvent({ type: 'keydown', key: 'Enter', isComposing: false, keyCode: 13 });
  assert.equal(currentLabel, '사용자 수정 C');
  assert.equal(updateCalls, 1);

  // Open again and press Escape -> cancel must trigger syncAll so any editing layout changes recover immediately
  const syncBeforeCancel = syncAllCalls;
  ctx.openInlineLabelEditor({ id: 'conn-1', label: currentLabel });
  const input3 = layer.querySelector('.egd-conn-inline-input');
  input3.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27 });
  assert.ok(syncAllCalls > syncBeforeCancel, 'Escape cancel must resync connector pill layout');
});

test('R1220 connector §2: editing one of two crossing empty-label pills keeps them separated on zoom syncAll and keeps editor attached', () => {
  const { doc, canvasLayer } = makeFakeDoc({ worldFixed: true, edgeBar: true });
  let zoom = 1;
  const rects = new Map([
    ['c1', { x: 100, y: 250, width: 200, height: 100 }],
    ['c2', { x: 740, y: 450, width: 200, height: 100 }],
    ['c3', { x: 100, y: 450, width: 200, height: 100 }],
    ['c4', { x: 740, y: 250, width: 200, height: 100 }],
  ]);

  const store = createCanvasConnectorStore();
  const rA = store.addConnector({
    id: 'conn-a',
    from: { kind: 'card', id: 'c1', side: 'right' },
    to: { kind: 'card', id: 'c2', side: 'left' },
    label: '',
  });
  const rB = store.addConnector({
    id: 'conn-b',
    from: { kind: 'card', id: 'c3', side: 'right' },
    to: { kind: 'card', id: 'c4', side: 'left' },
    label: '',
  });
  assert.equal(rA.ok, true);
  assert.equal(rB.ok, true);

  let editorForm = null;
  const ctrl = createCanvasConnectorController({
    document: doc,
    window: {},
    canvasLayer,
    store,
    getZoom: () => zoom,
    getTargetRect: (_kind, id) => rects.get(id) || null,
    listTargets: () => [...rects.entries()].map(([id, rect]) => ({ kind: 'card', id, rect })),
    onLabelEdit: (conn) => {
      const layer = ctrl.ensureLayer();
      const pill = doc.querySelector(`.egd-desk-connector-pill[data-connector-id="${conn.id}"]`);
      const form = doc.createElement('div');
      form.className = 'egd-conn-inline-edit';
      form.setAttribute('data-connector-id', conn.id);
      form.style.left = pill.style.left;
      form.style.top = `${Math.round((parseFloat(pill.style.top) || 0) + 18)}px`;
      layer.appendChild(form);
      editorForm = form;
    },
  });

  ctrl.syncAll();
  const pillA = doc.querySelector('.egd-desk-connector-pill[data-connector-id="conn-a"]');
  const pillB = doc.querySelector('.egd-desk-connector-pill[data-connector-id="conn-b"]');
  assert.ok(pillA && pillB);
  const topA0 = parseFloat(pillA.style.top);
  const topB0 = parseFloat(pillB.style.top);
  assert.notEqual(topA0, topB0, 'crossing empty-label pills start separated');

  // Open inline editor on conn-b (the nudged pill)
  pillB.querySelector('.egd-desk-connector-label-btn').dispatchEvent({ type: 'click' });
  assert.ok(editorForm);
  const editorTop0 = parseFloat(editorForm.style.top);
  assert.equal(editorTop0, Math.round(topB0 + 18));

  // Zoom changes to 0.4 -> syncAll runs while conn-b is being edited
  zoom = 0.4;
  ctrl.syncAll();
  const topA1 = parseFloat(pillA.style.top);
  const topB1 = parseFloat(pillB.style.top);
  assert.notEqual(topA1, topB1, 'zoom syncAll during edit must NOT collapse both pills onto the same y');
  assert.equal(parseFloat(editorForm.style.top), Math.round(topB1 + 18), 'inline editor top must stay attached to its pill');

  // Now move cards so conn-b midpoint actually shifts -> editor must follow the moved pill
  rects.set('c3', { x: 100, y: 550, width: 200, height: 100 });
  rects.set('c4', { x: 740, y: 350, width: 200, height: 100 });
  ctrl.syncAll();
  const topB2 = parseFloat(pillB.style.top);
  assert.equal(parseFloat(editorForm.style.top), Math.round(topB2 + 18), 'inline editor must follow pill when endpoints move');
  ctrl.dispose();
});

test('R1220 connector §3: worldFixed=true keeps resolveConnectorPillPlacement invariant across zoom and ignores -96 phantom obstacle', () => {
  const geom = {
    axis: 'horizontal',
    from: { x: 300, y: 300, side: 'right' },
    to: { x: 420, y: 300, side: 'left' },
    midpoint: { x: 360, y: 300 },
  };
  // Place an obstacle ONLY at y = 204 (around -96 above midpoint), leaving +/-24 completely clear
  const phantomObstacle = [{ x: 300, y: 190, width: 120, height: 24 }];
  const at1x = resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '아주 긴 커넥터 전달물 라벨 텍스트',
    zoom: 1,
    cardRects: phantomObstacle,
    screenBelow: false,
    worldFixed: true,
  });
  const at22x = resolveConnectorPillPlacement(geom, geom.midpoint, {
    label: '아주 긴 커넥터 전달물 라벨 텍스트',
    zoom: 2.2,
    cardRects: phantomObstacle,
    screenBelow: false,
    worldFixed: true,
  });
  assert.equal(at1x.maxWidthPx, at22x.maxWidthPx, 'worldFixed maxWidthPx must not vary with zoom');
  assert.equal(at1x.placement, 'above', 'worldFixed must not avoid phantom -96 obstacle when -24 is clear');
});

test('R1220 connector §2: deconflictConnectorPillPlacements preserves editing connector as obstacle even with 2 total pills', () => {
  const a = { item: { id: 'a', label: '' }, resolvedPlacement: { x: 520, y: 400, tight: false, placement: 'center' } };
  const b = { item: { id: 'b', label: '' }, resolvedPlacement: { x: 520, y: 400, tight: false, placement: 'center' } };
  const nudged = deconflictConnectorPillPlacements([a, b], {
    zoom: 0.4,
    worldFixed: true,
    editingConnectorId: 'a',
  });
  assert.equal(nudged, 1, 'non-editing pill must nudge away from editing pill');
  assert.equal(a.resolvedPlacement.y, 400, 'editing pill stays pinned');
  assert.notEqual(b.resolvedPlacement.y, 400, 'sibling pill moves clear of editing pill');
});

test('커넥터 이름: after Enter the name keeps a ring only when it was opened with the keys', () => {
  const from = SURFACE_JS.indexOf('    const openInlineLabelEditor = (connector) => {');
  const source = SURFACE_JS.slice(from, SURFACE_JS.indexOf('    const syncMemoTethers = () => {', from));
  const focusedAfter = (key, ringed) => {
    const on = {}, focused = [];
    const name = { isConnected: true, focus: options => focused.push(options) };
    const pill = { style: {}, querySelector: what => (what === ':focus-visible' ? (ringed ? name : null) : name) };
    const el = () => ({ style: {}, value: '', focus() {}, select() {}, appendChild() {}, remove() {}, addEventListener: (type, fn) => { on[type] = fn; } });
    const doc = { querySelector: what => (what.endsWith('.egd-desk-connector-label-btn') ? name : pill) };
    new Function('document', 'CSS', 'el', 'controller', 'store', `let inlineEditorEl = null; const closeInlineLabelEditor = () => {}; ${source} return openInlineLabelEditor;`)(
      doc, { escape: String }, el, { syncAll() {}, ensureLayer: el }, { getConnector: () => ({ id: 'c1' }) })({ id: 'c1', label: '' });
    on.keydown({ key, stopPropagation() {}, preventDefault() {} });
    return focused;
  };
  for (const key of ['Enter', 'Escape']) {
    assert.deepEqual(focusedAfter(key, false), [{ preventScroll: true, focusVisible: false }], `${key}, opened with the mouse`);
    assert.deepEqual(focusedAfter(key, true), [{ preventScroll: true }], `${key}, opened with the keys`);
  }
});
