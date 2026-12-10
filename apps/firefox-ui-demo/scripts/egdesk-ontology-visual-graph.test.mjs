// Tests for Obsidian-style interactive Visual Graph as the visual-first default face of Ontology (기억 지도),
// prominent segmented view switcher (그래프 | 목록 | 실물 · 시간축), node-edge highlighting,
// floating node detail card ([캔버스에 묶기], [합치기], [목록에서 자세히]), SVG zoom/fit/pan/drag controls,
// explicit open routes (openResourceTimeline, focusSubjectId, humanMode), and P4/P15 + contract safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');

const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);

function makeNode(id, label, extra = {}) {
  return {
    id,
    label,
    type: 'world_subject',
    layer: 'virtual',
    summary: label,
    aliases: [],
    abbreviations: {},
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    viewCells: [],
    subjectId: null,
    snapshotId: null,
    timeSlice: null,
    snapshotStatus: null,
    continuesFrom: null,
    rootRef: null,
    occurrences: [],
    referenceEdges: [],
    wikiLinks: [],
    body: `# ${label}`,
    ...extra,
  };
}

function makeFact(id, subjectId, value, extra = {}) {
  return {
    id,
    type: 'fact',
    layer: 'virtual',
    label: value,
    value,
    about: subjectId,
    subjectId,
    timeSlice: 'present',
    path: `ontology/facts/${id}.md`,
    ontologyPath: `facts/${id}.md`,
    body: value,
    aliases: [],
    relations: {},
    relationEdges: [],
    occurrences: [],
    referenceEdges: [],
    ...extra,
  };
}

function makeFakeDomHarness({ width = 920 } = {}) {
  const docListeners = new Map();
  const makeFakeEl = (tag, opts = {}) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const clsSet = new Set(String(opts.class || '').split(/\s+/).filter(Boolean));
    let _text = opts.textContent || '';
    const elObj = {
      tagName: tag.toUpperCase(),
      id: opts.id || '',
      dataset: { ...(opts.data || {}) },
      style: {},
      children,
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      hidden: false,
      disabled: false,
      clientWidth: width,
      clientHeight: 620,
      scrollTop: 0,
      scrollLeft: 0,
      get textContent() {
        if (!children.length) return _text;
        return children.map((c) => (c.nodeType === 3 ? c.textContent : c.textContent)).join('');
      },
      set textContent(v) {
        _text = String(v ?? '');
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
      },
      value: opts.value || '',
      classList: {
        add: (...c) => c.forEach((x) => clsSet.add(x)),
        remove: (...c) => c.forEach((x) => clsSet.delete(x)),
        contains: (c) => clsSet.has(c),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((x) => clsSet.add(x)); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height: 390, right: width, bottom: 390 }),
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'string' || typeof child === 'number') {
          children.push({ nodeType: 3, textContent: String(child), parentNode: elObj });
          return child;
        }
        child.parentNode = elObj;
        child.ownerDocument = elObj.ownerDocument;
        children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      remove() {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'hidden') this.hidden = true; },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); if (k === 'hidden') this.hidden = false; },
      closest(sel) {
        let cur = elObj;
        const clsList = String(sel || '').split(',').map((s) => s.trim());
        while (cur) {
          for (const s of clsList) {
            if (s.startsWith('#') && cur.id === s.slice(1)) return cur;
            if (s.startsWith('.') && cur.classList?.contains?.(s.slice(1))) return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === elObj) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const event = { target: elObj, currentTarget: elObj, stopPropagation() {}, preventDefault() {}, ...ev };
        for (const fn of (listeners.get(event.type) || []).slice()) fn(event);
        if (event.type === 'click' && typeof elObj.onclick === 'function') elObj.onclick(event);
        if (event.type === 'keydown' && typeof elObj.onkeydown === 'function') elObj.onkeydown(event);
        return true;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const matchOne = (node, s) => {
          if (!node || node.nodeType === 3) return false;
          const t = s.trim();
          const mTest = t.match(/^\[data-testid="([^"]+)"\]$/);
          if (mTest) return node.dataset?.testid === mTest[1];
          if (t.startsWith('.')) return node.classList?.contains?.(t.slice(1));
          return node.tagName?.toLowerCase() === t.toLowerCase();
        };
        const selectors = sel.split(',').map((s) => s.trim());
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (ch.nodeType === 3) continue;
            if (selectors.some((s) => matchOne(ch, s))) out.push(ch);
            walk(ch);
          }
        };
        walk(elObj);
        return out;
      },
      focus() { if (elObj.ownerDocument) elObj.ownerDocument.activeElement = elObj; },
    };
    return elObj;
  };

  const fakeDoc = {
    activeElement: null,
    createElement: (tag) => { const n = makeFakeEl(tag); n.ownerDocument = fakeDoc; return n; },
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
    addEventListener(type, fn) { docListeners.set(type, [...(docListeners.get(type) || []), fn]); },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchDocEvent(ev) {
      for (const fn of (docListeners.get(ev.type) || []).slice()) fn(ev);
    },
    defaultView: {
      CustomEvent: class {
        constructor(type, init) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    },
  };

  const cardEl = makeFakeEl('div', { id: 'card-visual-graph', class: 'egd-canvas-card egd-ontology-card' });
  const cardBody = makeFakeEl('div', { class: 'egd-card-body' });
  const identitySlot = makeFakeEl('div');
  for (const n of [cardEl, cardBody, identitySlot]) n.ownerDocument = fakeDoc;
  cardEl.appendChild(cardBody);

  const el = (tag, props = {}, ...children) => {
    const node = fakeDoc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'data' && v) Object.assign(node.dataset, v);
      else if (k === 'onclick') node.onclick = v;
      else if (k === 'onkeydown') node.onkeydown = v;
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      node.appendChild(ch);
    }
    return node;
  };

  return { fakeDoc, cardEl, cardBody, identitySlot, el };
}

function clickEl(node) {
  assert.ok(node, 'target element must exist');
  node.dispatchEvent({ type: 'click', target: node, currentTarget: node });
}

async function settled(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 8));
}

function okJson(data) {
  return {
    ok: true,
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    json: async () => data,
  };
}

function makeRichGraph() {
  return {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버', { layer: 'physical' }),
      makeNode('company-server-dup', '회사서버', { layer: 'physical' }),
      makeNode('orion-qa', '오리온-QA', { layer: 'virtual' }),
      makeNode('deploy-rule', '배포 규칙', { layer: 'virtual' }),
      makeFact('f-srv-ram', 'company-server', '메모리는 64GB로 증설됨', { layer: 'physical' }),
      makeFact('f-srv-ssh', 'company-server', 'SSH 포트는 2222번이다', { layer: 'physical' }),
      makeFact('f-dup-gpu', 'company-server-dup', 'GPU는 RTX 4090이다', { layer: 'physical' }),
      makeFact('f-orion-day', 'orion-qa', '주간 점검은 매주 목요일 14시다'),
      makeFact('f-deploy-manual', 'deploy-rule', '배포는 수동 승인 후 진행한다'),
      makeFact('f-secret', 'company-server', 'SENSITIVE-GRAPH-SECRET-999', { prohibited: true }),
    ],
    edges: [
      { id: 'e-srv-orion', source: 'company-server', target: 'orion-qa', relation: 'uses' },
      { id: 'e-orion-deploy', source: 'orion-qa', target: 'deploy-rule', relation: 'follows' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
}

test('buildOntologyVisualGraphModel builds P4-safe constellation with connected edge highlights and drag offsets', () => {
  const graph = makeRichGraph();
  const gvm = MapV2.buildOntologyVisualGraphModel(graph, {
    focusedSubjectId: 'company-server',
    selectedNodeId: 'company-server',
    width: 900,
    height: 390,
  });

  assert.equal(gvm.isEmpty, false);
  assert.equal(gvm.subjectCount, 4);
  assert.ok(gvm.nodes.some((n) => n.id === 'company-server' && n.kind === 'subject'));
  assert.ok(gvm.nodes.some((n) => n.id === 'orion-qa' && n.kind === 'subject'));
  assert.ok(gvm.edges.some((e) => e.kind === 'related'));
  assert.ok(gvm.edges.some((e) => e.kind === 'duplicate'));
  assert.ok(gvm.highlightedEdgeIds.length >= 2, 'selected subject highlights connected edges');

  // Unrelated node deploy-rule is dimmed when company-server is selected
  const deployNode = gvm.nodes.find((n) => n.id === 'deploy-rule');
  assert.equal(deployNode.isDimmed, true);

  // P4 prohibited fact NEVER leaks into nodes, edges, or snippets
  const dump = JSON.stringify(gvm);
  assert.equal(dump.includes('SENSITIVE-GRAPH-SECRET-999'), false);

  // Drag offset shifts node deterministically
  const baseSrv = gvm.nodes.find((n) => n.id === 'company-server');
  const shifted = MapV2.buildOntologyVisualGraphModel(graph, {
    focusedSubjectId: 'company-server',
    selectedNodeId: 'company-server',
    width: 900,
    height: 390,
    nodeOffsets: { 'company-server': { dx: 45, dy: -20 } },
  });
  const movedSrv = shifted.nodes.find((n) => n.id === 'company-server');
  assert.equal(Math.round(movedSrv.x - baseSrv.x), 45);
  assert.equal(Math.round(movedSrv.y - baseSrv.y), -20);
});

test('Visual Graph is default primary face with 1-click segmented switcher, node click highlight + floating card, zoom/fit/pan, and direct launch routes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-vis-graph-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const baseGraph = makeRichGraph();
  store.importGraph(baseGraph, { rawGraphJson: JSON.stringify(baseGraph), sourceDocuments: [] });

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  const promotedDetails = [];
  let timelineLoads = 0;

  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr, init = {}) => {
    if (String(urlStr).endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    const parsed = new URL(String(urlStr));
    const bodyBuf = typeof init.body === 'string' && init.body ? [Buffer.from(init.body, 'utf8')] : [];
    const req = Readable.from(bodyBuf);
    req.method = (init.method || 'GET').toUpperCase();
    req.url = parsed.pathname + parsed.search;
    req.headers = {
      host: parsed.host,
      ...Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await handleOntologyHttp(req, parsed, {
      binding: { profileId: PROFILE, token: TOKEN },
      store,
      runtime: {},
      port: 39218,
      windowLog: () => true,
      mapV2: () => true,
      send: (status, data) => { out = { status, data }; },
    });
    return okJson(out.data);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  let openCard = null;
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => openCard,
    onPromoteEntityFrame: (detail) => promotedDetails.push(detail),
    onLoadResourceTimeline: async () => {
      timelineLoads += 1;
      return { nodes: [] };
    },
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  // 1. Default normal launch -> visual-first 그래프 view with SVG constellation & top-bar segmented switcher
  openCard = zone.spawnOntologyMapCard();
  await settled();

  const root = cardBody.querySelector('[data-testid="ontology-human-map"]');
  assert.ok(root);
  assert.equal(root.dataset.viewMode, 'graph', 'default face is visual graph');

  const switcher = cardBody.querySelector('[data-testid="ontology-view-switch"]');
  assert.ok(switcher, 'segmented switcher renders in top bar (never buried in ⋯)');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]').textContent, '그래프');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-list"]').textContent, '목록');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-timeline"]').textContent, '실물 · 시간축');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]').getAttribute('aria-pressed'), 'true');

  const svg = cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  assert.ok(svg, 'interactive SVG graph renders immediately on default open');
  assert.ok(svg.classList.contains('egd-ontology-v2-svg'));
  assert.equal(cardBody.textContent.includes('SENSITIVE-GRAPH-SECRET-999'), false);

  // Zero inline edit forms/inputs/selects inside .egd-ontology-human (only search input allowed)
  const badForms = cardBody.querySelectorAll('form, input, textarea, select').filter(
    (n) => !(n.tagName === 'INPUT' && n.dataset?.testid === 'ontology-human-search'),
  );
  assert.equal(badForms.length, 0);

  // 2. Click a graph node -> highlights connected edges + shows calm floating Korean detail card (no raw JSON)
  const orionNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'orion-qa');
  assert.ok(orionNode, '오리온-QA node renders in SVG');
  clickEl(orionNode);

  const nodeCard = cardBody.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.ok(nodeCard, 'clicking a graph node opens calm floating detail card');
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-node-card-title"]').textContent, '오리온-QA');
  assert.doesNotMatch(nodeCard.textContent, /"schemaVersion"|"nodes"|chg-/);
  const hlEdges = cardBody.querySelectorAll('[data-testid="ontology-graph-edge"]').filter((e) => e.dataset.highlighted === 'true');
  assert.ok(hlEdges.length >= 2, 'clicking 오리온-QA highlights its connected edges');

  // 1-click [캔버스에 묶기] from floating node card
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-promote-frame"]'));
  assert.equal(promotedDetails.length, 1);
  assert.equal(promotedDetails[0].subjectId, 'orion-qa');

  // 3. Clean Korean zoom/fit controls (+, 맞춤, −) and wheel zoom work smoothly on SVG camera
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '100%');
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-zoom-in"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '120%');
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-zoom-out"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '100%');
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-zoom-in"]'));
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-fit"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '100%');

  // Pan via SVG background drag updates camera panX/panY (viewBox-scaled)
  const liveSvg = cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  liveSvg.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, target: liveSvg });
  fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 160, clientY: 130 });
  fakeDoc.dispatchDocEvent({ type: 'pointerup' });
  const camGroup = cardBody.querySelector('.egd-ontology-v2-camera');
  assert.ok(Number(camGroup.dataset.panX) >= 55 && Number(camGroup.dataset.panX) <= 62, `panX scaled cleanly: ${camGroup.dataset.panX}`);
  assert.equal(camGroup.dataset.panY, '30');
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-fit"]'));
  assert.equal(camGroup.dataset.panX, '0');
  assert.equal(camGroup.dataset.panY, '0');

  // Dragging a graph node updates its transform and connected edge paths
  const draggableNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'orion-qa');
  const beforeTransform = draggableNode.getAttribute('transform');
  draggableNode.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 200, target: draggableNode });
  fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 250, clientY: 225 });
  fakeDoc.dispatchDocEvent({ type: 'pointerup' });
  assert.notEqual(draggableNode.getAttribute('transform'), beforeTransform, 'dragging a node updates its SVG position');

  // 4. Click duplicate-bearing subject node -> floating card shows 1-click [합치기] and [목록에서 자세히]
  const srvNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'company-server');
  assert.ok(srvNode);
  clickEl(srvNode);
  const graphMergeBtn = cardBody.querySelector('[data-testid="ontology-graph-merge-btn"]');
  assert.ok(graphMergeBtn, 'floating node card offers 1-click [합치기] for near-duplicate subject');
  assert.equal(graphMergeBtn.textContent, '합치기');
  const openListBtn = cardBody.querySelector('[data-testid="ontology-graph-open-list"]');
  assert.ok(openListBtn, 'floating node card offers 1-click [목록에서 자세히]');
  clickEl(openListBtn);
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-topic-title"]').textContent, '회사 서버');
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]'));

  // 5. 1-click switch to 목록 -> hides SVG visual graph and shows clean reading view
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-list"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(cardBody.querySelector('[data-testid="ontology-visual-graph"]'), null, '목록 hides SVG graph');
  assert.ok(cardBody.querySelector('[data-testid="ontology-human-timeline"]'), '목록 renders Human Map reading view');

  // 6. 1-click switch to 실물 · 시간축 -> loads and renders 3-band timeline
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-timeline"]'));
  await settled();
  assert.equal(timelineLoads, 1);
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'timeline');
  assert.ok(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-visual-graph"]'), null);

  // 7. 1-click switch back to 그래프 -> restores interactive SVG constellation
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'graph');
  assert.ok(cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]'));

  // 8. Re-open existing card with openResourceTimeline: true -> jumps straight to 실물 · 시간축
  zone.spawnOntologyMapCard({ openResourceTimeline: true });
  await settled();
  assert.equal(timelineLoads, 2);
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'timeline');
  assert.ok(cardBody.querySelector('[data-testid="ontology-resource-timeline"]'));

  // 9. Re-open existing card with focusSubjectId -> switches straight to 목록 on that subject
  zone.spawnOntologyMapCard({ focusSubjectId: 'deploy-rule' });
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-topic-title"]').textContent, '배포 규칙');
});

test('Direct fresh launch with openResourceTimeline, focusSubjectId, or humanMode opens directly on requested view', async (t) => {
  const graph = makeRichGraph();
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const mountWith = async (initialState) => {
    const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 880 });
    globalThis.document = fakeDoc;
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okJson({ version: 1, profileId: PROFILE, token: TOKEN })
      : okJson(graph));
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      onLoadResourceTimeline: async () => ({ nodes: [] }),
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        designOn: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 880, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: 'ontology-map-fresh' }),
      spawnDeskWindowShell: () => ({
        root: cardEl,
        slots: { identity: identitySlot, content: cardBody },
        onResize() {},
        registerCleanup: (fn) => cleanups.push(fn),
      }),
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard(initialState);
    await settled();
    await settled();
    return cardBody;
  };

  const rtBody = await mountWith({ openResourceTimeline: true });
  assert.equal(rtBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'timeline');
  assert.ok(rtBody.querySelector('[data-testid="ontology-resource-timeline"]'));
  assert.equal(rtBody.querySelector('[data-testid="ontology-visual-graph"]'), null);

  const focusBody = await mountWith({ focusSubjectId: 'orion-qa' });
  assert.equal(focusBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(focusBody.querySelector('[data-testid="ontology-human-topic-title"]').textContent, '오리온-QA');
  assert.equal(focusBody.querySelector('[data-testid="ontology-visual-graph"]'), null);

  const humanBody = await mountWith({ humanMode: true });
  assert.equal(humanBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(humanBody.querySelector('[data-testid="ontology-visual-graph"]'), null);
});
