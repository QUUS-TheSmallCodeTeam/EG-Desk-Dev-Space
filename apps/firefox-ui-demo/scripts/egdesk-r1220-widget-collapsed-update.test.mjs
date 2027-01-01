import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

function extractBalancedBlock(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `signature not found: ${signature}`);
  const braceStart = signature.endsWith('{') ? start + signature.length - 1 : source.indexOf('{', start);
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
  get firstChild() { return this.children[0] || null; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this.children = []; this._text = String(v ?? ''); }
  appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; }
  removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
  append(...xs) { xs.forEach(x => { if (typeof x === 'string') this._text += x; else if (x) this.appendChild(x); }); }
  replaceChildren(...xs) { for (const c of this.children) c.parentNode = null; this.children = []; this._text = ''; this.append(...xs); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'class') { this.className = String(v); this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v);
  }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  removeAttribute(k) {
    this.attributes.delete(k);
    if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())];
  }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
  querySelectorAll(sel) {
    const out = [];
    const classes = sel.startsWith('.') ? [sel.slice(1)] : [];
    const walk = (node) => {
      for (const ch of node.children) {
        if (classes.length && (ch._classes.has(classes[0]) || String(ch.className || '').split(/\s+/).includes(classes[0]))) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() {
    return {
      left: parseFloat(this.style.left) || 0,
      top: parseFloat(this.style.top) || 0,
      width: parseFloat(this.style.width) || 320,
      height: parseFloat(this.style.height) || 200,
    };
  }
}

test('in-place update of an already-collapsed widget keeps it collapsed while syncing tile title and expanded restore geometry', () => {
  const cardsById = new Map();
  const doc = {
    createElement(tag) { return new FakeNode(doc, tag); },
    createElementNS(_ns, tag) { return new FakeNode(doc, tag); },
    createTextNode(t) { const n = new FakeNode(doc, '#text'); n._text = String(t); return n; },
    getElementById(id) { return cardsById.get(id) || null; },
    querySelectorAll() { return [...cardsById.values()]; },
  };
  doc.body = new FakeNode(doc, 'body');

  const card = doc.createElement('article');
  card.setAttribute('id', 'wgt-collapsed-1');
  card.setAttribute('class', 'egd-canvas-card egd-widget-card egd-card-collapsed');
  card.style.left = '120px';
  card.style.top = '140px';
  card.style.width = '300px';
  card.style.height = '180px';
  card._widgetRecord = {
    widgetType: 'diagram',
    id: 'diag-old',
    title: '기존 제목 Alpha',
    nodes: [{ id: 'n1', label: 'A' }, { id: 'n2', label: 'B' }],
    edges: [{ from: 'n1', to: 'n2' }],
  };
  card._placementMeta = { topic: 'alpha-topic', anchorIds: [] };
  card._renderWidgetRecord = (nextSpec) => {
    card._widgetRecord = JSON.parse(JSON.stringify(nextSpec));
    return true;
  };
  doc.body.appendChild(card);
  cardsById.set(card.id, card);

  // Initial collapsed tile displays Alpha and saves 300x180 restore geometry.
  const syncCardMinimizedTile = (targetCard, collapsed) => CardMinimize.syncMinimizedCardTileDom(targetCard, doc, { collapsed });
  syncCardMinimizedTile(card, true);
  assert.equal(card.querySelector('.egd-minimized-tile-title')?.textContent, '기존 제목 Alpha');
  assert.equal(card._egdMinimizedRestoreGeometry?.width, '300px');

  // Verify production in-place widget update branch invokes syncCardMinimizedTile and updates restore geometry.
  const startMarker = 'const updateCardId = placementDecision?.action === \'update-existing\'';
  const endMarker = 'if (targetCardId) return unavailableTarget();';
  const startIdx = surfaceSource.indexOf(startMarker);
  const endIdx = surfaceSource.indexOf(endMarker, startIdx);
  assert.ok(startIdx > 0 && endIdx > startIdx, 'update-existing widget branch must exist');
  const snippet = surfaceSource.slice(startIdx, endIdx) + '\n}\n';

  const runUpdate = new Function(
    'placementDecision', 'document', 'isDeskCanvasCard', 'isCardHumanLocked', 'cloneJson',
    'persistentEntityGeometry', 'validated', 'chromeless', 'isCardFullscreen', 'recommendedSize',
    'liveTopography', 'layoutMod', 'applyPersistentEntityGeometry', 'runWidgetPostPlacementSelfAudit',
    'cleanIntent', 'markAgendaDirty', 'state', 'refreshDeskMinimap', 'scheduleDeskSessionSave',
    'undoGroupId', 'beforeFrames', 'beforeConnectors', 'activeBoardId', 'widgetWarnings',
    'syncCardMinimizedTile', 'targetCardId', 'rollbackBoardId',
    `const hand = null, agent = null, whereLaid = () => ({});\n${snippet}\nreturn null;`,
  );

  const update = title => runUpdate(
    { action: 'update-existing', updateCardId: card.id },
    doc,
    (c) => Boolean(c?.isConnected),
    () => false,
    (v) => JSON.parse(JSON.stringify(v)),
    (c) => ({ x: parseFloat(c.style.left), y: parseFloat(c.style.top), width: parseFloat(c.style.width), height: parseFloat(c.style.height) }),
    {
      widget: {
        widgetType: 'diagram',
        id: 'diag-new',
        title,
        nodes: [{ id: 'n1', label: 'A' }, { id: 'n2', label: 'B' }, { id: 'n3', label: 'C' }],
        edges: [{ from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }],
      },
    },
    false,
    () => false,
    { width: 460, height: 260 },
    null,
    CanvasLayout,
    (c, g) => { c.style.left = `${g.x}px`; c.style.top = `${g.y}px`; c.style.width = `${g.width}px`; c.style.height = `${g.height}px`; },
    () => ({ autoRepaired: false, selfAudit: { ok: true } }),
    { topic: 'alpha-topic', anchorIds: [] },
    () => {},
    { canvasConnectors: { syncAll: () => {} }, recordAtomicUndoGroup: () => ({ undoGroupId: 'u-1' }) },
    () => {},
    () => {},
    'u-1', [], [], 'board-1', [],
    syncCardMinimizedTile, null, 'board-1',
  );
  const res = update('갱신 제목 Beta');

  assert.equal(res?.ok, true);
  assert.equal(res?.result?.updatedExisting, true);
  assert.equal(card.classList.contains('egd-card-collapsed'), true, 'collapsed card must stay collapsed');
  assert.equal(card.querySelector('.egd-minimized-tile-title')?.textContent, '갱신 제목 Beta', 'minimized tile title must sync to Beta');
  assert.equal(card._egdMinimizedRestoreGeometry?.width, '460px', 'restore geometry width must reflect expanded size');
  assert.equal(card._egdMinimizedRestoreGeometry?.height, '260px', 'restore geometry height must reflect expanded size');

  // Expanding restores the updated 460x260 size, not stale 300x180.
  card.style.width = '96px';
  card.style.height = '96px';
  syncCardMinimizedTile(card, false);
  assert.equal(card.style.width, '460px');
  assert.equal(card.style.height, '260px');

  // A reason the person is still writing in the card is not drawn over, also when another card has the focus.
  card._egdWriting = () => true;
  assert.equal(update('다시 고친 제목'), null);
  assert.equal(card._widgetRecord.title, '갱신 제목 Beta');
});
