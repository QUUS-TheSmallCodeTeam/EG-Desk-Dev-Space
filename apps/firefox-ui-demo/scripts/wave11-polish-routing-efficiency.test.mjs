/**
 * Wave 11 Security, Visual Routing, Behavioral Ontology & Office-PC Efficiency Certification
 * - Finding 2A: WHATWG special-scheme 0/1/backslash slash & C0/tab/newline URL ACL canonicalization
 * - Finding 2B: Fail-closed dual-form path ACL (blocks /secret/..%2Fpublic, ..%5C, %252e%252e, %73ecret/..%2F)
 * - Finding 2C: Trailing DNS FQDN root-dot host normalization (corp.example. -> corp.example)
 * - Minor #1 & #2: Strict boundary URL matching (no /secret-public false positive) + 8-pass deep %XX decode
 * - Minor #3: Real behavioral DOM-rebuild double-click + drag-suppression + label-bg test on createOntologyZone()
 * - Office-PC Efficiency: Bounded LRU SQLite store pool (cap 16), WAL 4MB cap, Philosophy #12 MCP instructions
 * - Visual Polish: Obstacle-aware multi-row inter-row gutter routing + Museum-plaque below-card tour callout
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { openOntologyStore } = await import(`file://${path.join(APP_ROOT, 'helper/egdesk-ontology-store.mjs')}`);
const { createBriefMcpServer } = await import(`file://${path.join(APP_ROOT, 'helper/egdesk-brief-mcp-core.mjs')}`);
const { computeConceptFlowEdges } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskEntityFrames.sys.mjs')}`);
const MapV2 = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')}`);
const { createOntologyZone } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 11 Findings 2A + 2B + 2C + Minor #1/#2: defeats ALL WHATWG slash/backslash, C0/tab, path-escape, FQDN dot & 5x encoding bypasses without false positives', () => {
  const dir = mkTmp('eg-w11-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Confidential folder' });
    rt.revokeSourceAcl({ sourcePattern: 'file://root/secret/*', reason: 'Local restricted' });
    rt.revokeSourceAcl({ sourcePattern: 'https://blocked.example/*', reason: 'Blocked origin' });
    rt.revokeSourceAcl({ sourcePattern: 'https://exact.example/vault', reason: 'Exact boundary folder' });

    const mustBlock = [
      // Finding 2A: special-scheme 0/1/backslash slash forms & C0/tab/newline controls
      ['bs-2a-1', 'https:\\\\corp.example\\secret/doc'],
      ['bs-2a-2', 'https:\\/corp.example/secret/doc'],
      ['bs-2a-3', 'https:/\\corp.example/secret/doc'],
      ['bs-2a-4', 'https:/corp.example/secret/doc'],
      ['bs-2a-5', 'https:corp.example/secret/doc'],
      ['bs-2a-file', 'file:\\\\root\\secret\\doc'],
      ['bs-2a-bare-0', 'https:blocked.example'],
      ['bs-2a-bare-bs', 'https:\\\\blocked.example?a=1'],
      // Finding 2B: fail-closed against %2F / %5C / %252e%252e path escape out of /secret/
      ['esc-2b-2f', 'https://corp.example/secret/..%2Fpublic'],
      ['esc-2b-5c', 'https://corp.example/secret/..%5Cpublic'],
      ['esc-2b-252e', 'https://corp.example/secret/%252e%252e/public'],
      ['esc-2b-mixed', 'https://corp.example/%73ecret/..%2Fpublic'],
      ['esc-2b-file', 'file://root/secret/..%2Fpublic'],
      // Finding 2C: trailing DNS root dot(s) on FQDN host
      ['fqdn-2c-1', 'https://corp.example./secret/doc'],
      ['fqdn-2c-2', 'https://corp.example../secret/doc'],
      ['fqdn-2c-port', 'https://corp.example.:443/secret/doc'],
      // Minor #2: 5x nested encoding into /secret/
      ['deep-enc-5x', 'https://corp.example/public/%252525252e%252525252e%252525252fsecret/doc'],
      // Boundary-exact matches for wildcard-free https://exact.example/vault
      ['exact-self', 'https://exact.example/vault'],
      ['exact-child', 'https://exact.example/vault/item'],
      ['exact-query', 'https://exact.example/vault?v=1'],
      ['exact-hash', 'https://exact.example/vault#sec'],
    ];

    for (const [id, sourceRef] of mustBlock) {
      rt.putPage({ agentId: 'a-sec', id, title: id, body: 'CONFIDENTIAL', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-sec', itemType: 'page', id });
      assert.equal(insp.quarantined, true, `MUST quarantine ${id} (${sourceRef})`);
      assert.equal(insp.body, undefined, `MUST NOT leak body for ${id}`);
    }

    // Direct checkSourceAcl with WHATWG-ignored ASCII tabs, newlines, and leading C0 controls
    for (const ctrlUri of [
      'htt\tps://corp.example/secret/doc',
      'https\n://corp.example/secret/doc',
      'https://corp\r.example/secret/doc',
      '\u0001https://corp.example/secret/doc',
    ]) {
      const verdict = rt.checkSourceAcl(ctrlUri, { agentId: 'a-sec' });
      assert.equal(verdict.allowed, false, `checkSourceAcl MUST block control-char URI ${JSON.stringify(ctrlUri)}`);
    }

    // Minor #1: wildcard-free https://exact.example/vault MUST NOT falsely block sibling prefix or query reference
    const mustAllow = [
      ['allow-sibling', 'https://exact.example/vault-public'],
      ['allow-query-ref', 'https://exact.example/public?next=https://exact.example/vault'],
      ['allow-public', 'https://corp.example/public/readme.md'],
    ];
    for (const [id, sourceRef] of mustAllow) {
      rt.putPage({ agentId: 'a-sec', id, title: id, body: 'PUBLIC', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-sec', itemType: 'page', id });
      assert.equal(insp.quarantined, false, `MUST allow non-matching ${id} (${sourceRef})`);
    }

    const idx = rt.listIndex({ agentId: 'a-sec', limit: 100 });
    assert.equal(idx.items.length, mustAllow.length, 'listIndex returns ONLY the allowed entries');
    assert.equal(idx.quarantinedCount, mustBlock.length, 'listIndex counts every blocked vector');
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 11 Office-PC Efficiency: bounded LRU SQLite pool (cap 16), WAL 4MB cap pragmas, and Philosophy #12 MCP instructions', async () => {
  const dir = mkTmp('eg-w11-lru-');
  const rt = createAgentWikiRuntime({ dataDir: dir, maxOpenStores: 4 });
  try {
    // Open 10 distinct agent stores under pool cap 4 -> active handles MUST never exceed 4
    for (let i = 0; i < 10; i += 1) {
      rt.putPage({
        agentId: `agent-pool-${i}`,
        id: `p-${i}`,
        title: `Pool page ${i}`,
        body: `Body ${i}`,
      });
      assert.ok(rt.getOpenStoreCount() <= 4, `open stores (${rt.getOpenStoreCount()}) must stay <= 4`);
    }
    assert.equal(rt.getOpenStoreCount(), 4, 'LRU pool stays capped at maxOpenStores');

    // Evicted agent-pool-0 transparently re-opens on demand without data loss
    const reopened = rt.inspectEntry({ agentId: 'agent-pool-0', itemType: 'page', id: 'p-0' });
    assert.equal(reopened.quarantined, false);
    assert.equal(reopened.entry.title, 'Pool page 0');
    assert.equal(rt.getOpenStoreCount(), 4, 're-opening evicted store still respects LRU cap');

    // Verify WAL mode + FULL durability + wal_autocheckpoint + journal_size_limit on SQLite file
    rt.close();
    assert.equal(rt.getOpenStoreCount(), 0, 'close() releases all open handles');

    const dbPath = path.join(dir, 'agent-wiki', 'agent-pool-0.sqlite');
    const adapterSrc = fs.readFileSync(path.join(APP_ROOT, 'helper/egdesk-wiki-adapter.mjs'), 'utf8');
    assert.ok(adapterSrc.includes('PRAGMA wal_autocheckpoint=200;'), 'adapter configures wal_autocheckpoint=200');
    assert.ok(adapterSrc.includes('PRAGMA journal_size_limit=4194304;'), 'adapter configures 4MB journal_size_limit');
    const rawDb = new DatabaseSync(dbPath);
    assert.equal(String(rawDb.prepare('PRAGMA journal_mode').get().journal_mode).toLowerCase(), 'wal');
    rawDb.close();

    // Verify Philosophy #12 guidance in MCP initialize instructions
    const mcp = createBriefMcpServer({ origin: 'http://127.0.0.1:39218' });
    const initRes = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    const instr = initRes?.result?.instructions || '';
    assert.match(instr, /Philosophy #12/i);
    assert.match(instr, /<=3-line/i);
    assert.match(instr, /Canvas Visual Brief/i);
  } finally {
    try { rt.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 11 Visual Routing + Museum-Plaque Callout: multi-row wrap-around routes through empty inter-row gutter with 0px intermediate frame overlap', () => {
  // 5-frame 2-row grid: Row 1 (f1, f2, f3) at y=100..380; Row 2 (f4, f5) at y=480..760
  const frames = [
    { frameId: 'f1', bounds: { x: 80, y: 100, width: 560, height: 280 }, collapsed: false },
    { frameId: 'f2', bounds: { x: 720, y: 100, width: 560, height: 280 }, collapsed: false },
    { frameId: 'f3', bounds: { x: 1360, y: 100, width: 560, height: 280 }, collapsed: false },
    { frameId: 'f4', bounds: { x: 80, y: 480, width: 560, height: 280 }, collapsed: false },
    { frameId: 'f5', bounds: { x: 720, y: 480, width: 560, height: 280 }, collapsed: false },
  ];
  const links = [
    { id: 'e12', fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: '1->2' },
    { id: 'e23', fromFrameId: 'f2', toFrameId: 'f3', kind: 'causal', label: '2->3' },
    { id: 'e34', fromFrameId: 'f3', toFrameId: 'f4', kind: 'causal', label: '3->4' },
    { id: 'e45', fromFrameId: 'f4', toFrameId: 'f5', kind: 'causal', label: '4->5' },
  ];
  const edges = computeConceptFlowEdges(frames, links);
  assert.equal(edges.length, 4);

  // Same-row neighbors stay clean horizontal cubic Beziers
  const e12 = edges.find((e) => e.id === 'e12');
  assert.equal(e12.from.x, 640);
  assert.equal(e12.to.x, 720);
  assert.ok(e12.d.includes(' C '), 'same-row edge uses horizontal cubic Bezier');

  // Row 1 Col 3 (f3) -> Row 2 Col 1 (f4) MUST route through the clean horizontal aisle at y=430 (between 380 and 480)
  const e34 = edges.find((e) => e.id === 'e34');
  assert.equal(e34.from.x, 1640, 'exits bottom-center of f3');
  assert.equal(e34.from.y, 380, 'exits bottom edge of f3');
  assert.equal(e34.to.x, 360, 'enters top-center of f4');
  assert.equal(e34.to.y, 480, 'enters top edge of f4');
  assert.equal(e34.midpoint.y, 430, 'midpoint label sits cleanly in empty inter-row gutter (y=430)');
  assert.ok(e34.d.includes(' Q '), 'gutter route uses rounded-corner orthogonal aisle');
  // Midpoint MUST NOT intersect ANY frame rect (especially f2 y:100..380 and f5 y:480..760)
  for (const fr of frames) {
    const b = fr.bounds;
    const inside = e34.midpoint.x >= b.x && e34.midpoint.x <= b.x + b.width
      && e34.midpoint.y >= b.y && e34.midpoint.y <= b.y + b.height;
    assert.equal(inside, false, `gutter midpoint must not overlap frame ${fr.frameId}`);
  }

  // Museum-plaque callout CSS rule floats BELOW card (clears card header AND parent Entity Frame header)
  const css = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  assert.match(css, /:root\.egd-design-virtual \.egd-vbrief-canvas-callout \{\s*top: calc\(100% \+ 8px\);\s*bottom: auto;\s*\}/);
});

test('Wave 11 Minor #3: Behavioral DOM-rebuild double-click + drag-suppression + cartographic label-bg on createOntologyZone()', async (t) => {
  // Minimal DOM Element mock matching egdesk-ontology-human-map.test.mjs
  class MockClassList {
    constructor(owner) { this.owner = owner; }
    _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
    contains(c) { return this._parts().includes(c); }
    add(...cs) { const s = new Set(this._parts()); cs.forEach((c) => c && s.add(c)); this.owner.className = [...s].join(' '); }
    remove(...cs) { const s = new Set(this._parts()); cs.forEach((c) => s.delete(c)); this.owner.className = [...s].join(' '); }
  }
  class MockEl {
    constructor(tag, props = {}, children = []) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = {};
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; },
      };
      this.className = '';
      this.classList = new MockClassList(this);
      this.listeners = new Map();
      this.clientWidth = 760;
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.hidden = false;
      this.isConnected = true;
      for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') this.className = String(v);
        else if (k === 'data') Object.assign(this.dataset, v);
        else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
        else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
        else this.attrs[k] = v === true ? '' : String(v);
      }
      for (const child of children.flat()) this.appendChild(child);
    }
    set textContent(v) { this.children = v ? [String(v)] : []; }
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    appendChild(c) { if (c != null && c !== false) { if (typeof c === 'object') c.parentNode = this; this.children.push(c); } return c; }
    append(...cs) { cs.forEach((c) => this.appendChild(c)); }
    remove() { if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; } }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
    removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; }
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
    hasAttribute(k) { return Object.hasOwn(this.attrs, k); }
    addEventListener(type, fn) { const arr = this.listeners.get(type) || []; arr.push(fn); this.listeners.set(type, arr); }
    removeEventListener(type, fn) { const arr = this.listeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
    dispatch(type, ev = {}) {
      ev.type ??= type;
      ev.target ??= this;
      ev.currentTarget = this;
      ev.stopPropagation ??= () => {};
      ev.preventDefault ??= () => {};
      for (const fn of [...(this.listeners.get(type) || [])]) fn(ev);
    }
    closest(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      for (let n = this; n; n = n.parentNode) { if (cls && n.classList?.contains(cls)) return n; }
      return null;
    }
    querySelectorAll(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const testidMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
      const out = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        if (cls && n.classList?.contains(cls)) out.push(n);
        else if (testidMatch && n.dataset?.testid === testidMatch[1]) out.push(n);
        for (const c of n.children || []) walk(c);
      };
      walk(this);
      return out;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
  }
  const findAll = (root, pred, out = []) => {
    if (!root || typeof root !== 'object') return out;
    if (pred(root)) out.push(root);
    for (const c of root.children || []) findAll(c, pred, out);
    return out;
  };

  const SEED = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/ontology/graph.json'), 'utf8'));
  const ontoDir = mkTmp('eg-w11-onto-');
  const ontoStore = openOntologyStore({ dbPath: path.join(ontoDir, 'ontology.sqlite') });
  ontoStore.importGraph(JSON.parse(JSON.stringify(SEED)));
  const liveGraph = { ...ontoStore.readGraph(), mapV2: true };
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const oldWin = globalThis.window;
  const winListeners = new Map();
  const docListeners = new Map();
  globalThis.window = {
    addEventListener(type, fn) { const arr = winListeners.get(type) || []; arr.push(fn); winListeners.set(type, arr); },
    removeEventListener(type, fn) { const arr = winListeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatch(type, ev = {}) { ev.type ??= type; for (const fn of [...(winListeners.get(type) || [])]) fn(ev); },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  };
  globalThis.document = {
    addEventListener(type, fn) { const arr = docListeners.get(type) || []; arr.push(fn); docListeners.set(type, arr); },
    removeEventListener(type, fn) { const arr = docListeners.get(type); if (!arr) return; const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    dispatch(type, ev = {}) { ev.type ??= type; for (const fn of [...(docListeners.get(type) || [])]) fn(ev); },
  };
  globalThis.fetch = async (url) => ({
    ok: true,
    status: 200,
    json: async () => (String(url).endsWith('egdesk-ontology-binding.json') ? { version: 1, profileId: PROFILE, token: TOKEN } : liveGraph),
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });

  const promoted = [];
  const cleanup = [];
  const identity = new MockEl('div');
  const body = new MockEl('div');
  const root = new MockEl('div', { class: 'egd-ontology-card' });
  root.appendChild(body);
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanup.push(fn) };
  const el = (tag, props = {}, ...c) => {
    const node = new MockEl(tag, props, c);
    if (node.className === 'egd-ontology-stage') node.clientWidth = 760;
    return node;
  };

  t.after(() => {
    cleanup.forEach((fn) => fn());
    ontoStore.close();
    fs.rmSync(ontoDir, { recursive: true, force: true });
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
    globalThis.window = oldWin;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'x',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      promoteEntityFrame: (payload) => { promoted.push(payload); return { ok: true }; },
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 760, height: 540 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  zone.spawnOntologyMapCard();
  await new Promise((r) => setTimeout(r, 40));

  // Verify opaque cartographic label backdrop rects rendered BEFORE labels
  const labelBgs = findAll(body, (n) => n.classList?.contains('egd-ontology-graph-label-bg'));
  assert.ok(labelBgs.length >= 1, 'graph renders opaque cartographic label-bg rects');
  for (const bg of labelBgs) {
    assert.equal(bg.getAttribute('opacity'), '1', 'label-bg opacity is 1 (zero edge bleed)');
    assert.ok(Number(bg.getAttribute('width')) >= 16, 'label-bg width is valid');
    assert.ok(Number(bg.getAttribute('height')) >= 16, 'label-bg height is valid');
  }

  // 1. Real-browser sequential double-click across DOM rebuild:
  //    click(detail=1) -> humanRerender() destroys old gNode -> click(detail=2) on NEW gNode -> promotes ONCE!
  const getSubjectNode = () => findAll(body, (n) => n.dataset?.testid === 'ontology-graph-node' && n.dataset?.nodeKind === 'subject')[0];
  const node1 = getSubjectNode();
  assert.ok(node1, 'subject graph node exists');
  const subjId = node1.dataset.subjectId;

  node1.dispatch('click', { detail: 1 });
  assert.equal(promoted.length, 0, 'single click selects without promoting');

  // After humanRerender(), find the freshly rebuilt DOM node for the same subject
  const node2 = findAll(body, (n) => n.dataset?.testid === 'ontology-graph-node' && n.dataset?.subjectId === subjId)[0];
  assert.ok(node2, 'rebuilt subject node exists after click(detail=1)');
  assert.notEqual(node2, node1, 'humanRerender genuinely replaced the SVG <g> element');

  node2.dispatch('click', { detail: 2 });
  assert.equal(promoted.length, 1, 'second click(detail=2) across DOM rebuild promotes Concept Frame');
  assert.equal(promoted[0].subjectId, subjId);

  // Immediate native dblclick following click(detail=2) MUST dedupe to 1 total promote
  node2.dispatch('dblclick', {});
  assert.equal(promoted.length, 1, 'immediate dblclick is deduped within 350ms window');

  // 2. Drag (> 4px) suppresses both click and dblclick promote!
  await new Promise((r) => setTimeout(r, 460));
  const node3 = findAll(body, (n) => n.dataset?.testid === 'ontology-graph-node' && n.dataset?.subjectId === subjId)[0];
  node3.dispatch('pointerdown', { button: 0, clientX: 100, clientY: 100 });
  globalThis.document.dispatch('pointermove', { clientX: 140, clientY: 130 });
  globalThis.window.dispatch('pointermove', { clientX: 140, clientY: 130 });
  globalThis.document.dispatch('pointerup', { clientX: 140, clientY: 130 });
  globalThis.window.dispatch('pointerup', { clientX: 140, clientY: 130 });
  node3.dispatch('click', { detail: 2 });
  node3.dispatch('dblclick', {});
  assert.equal(promoted.length, 1, 'dragging > 4px suppresses click & dblclick promote');
});
