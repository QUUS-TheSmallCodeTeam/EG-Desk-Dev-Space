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
import {
  buildOntologyResourceNodes,
  projectResourceNodesIntoOntologyGraph,
} from '../helper/resource-utilization.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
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
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height: 524, right: width, bottom: 524 }),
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
        if (event.type === 'input' && typeof elObj.oninput === 'function') elObj.oninput(event);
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
      else if (k === 'oninput') node.oninput = v;
      else if (k === 'value') node.value = String(v);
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
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]').textContent, '실물 · 시간축');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]').getAttribute('aria-pressed'), 'true');

  // Deliverable 1: 실물 · 시간축 appears ONCE only (in primary switcher, never duplicated in slice row),
  // and in graph mode the secondary slice filter row + duplicated 3-column list panel are hidden so SVG takes full height
  const rtButtonsAll = cardBody.querySelectorAll('button').filter((b) => b.textContent.trim() === '실물 · 시간축');
  assert.equal(rtButtonsAll.length, 1, '실물 · 시간축 button must appear only once (no duplicate in secondary row)');
  const filtersRowInGraph = cardBody.querySelector('[data-testid="ontology-human-filters"]');
  if (filtersRowInGraph) {
    assert.equal(filtersRowInGraph.hidden, true, 'secondary list filter bar is hidden while in graph mode');
    assert.equal(filtersRowInGraph.style.display, 'none');
  }
  const listPanelInGraph = cardBody.querySelector('[data-testid="ontology-human-list-panel"]');
  assert.ok(listPanelInGraph);
  assert.equal(listPanelInGraph.hidden, true, 'duplicated 3-column list panel is hidden while in graph mode');
  assert.equal(listPanelInGraph.style.display, 'none');
  const graphWrap = cardBody.querySelector('[data-testid="ontology-visual-graph"]');
  assert.equal(graphWrap.dataset.fullHeight, 'true');
  assert.equal(graphWrap.style.flex, '1 1 auto');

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

  // 5. 1-click switch to 목록 -> hides SVG visual graph and reveals clean reading view + list filter row
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-list"]'));
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  assert.equal(cardBody.querySelector('[data-testid="ontology-visual-graph"]'), null, '목록 hides SVG graph');
  assert.ok(cardBody.querySelector('[data-testid="ontology-human-timeline"]'), '목록 renders Human Map reading view');
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-list-panel"]').hidden, false, '목록 reveals list panel');
  const filtersRowInList = cardBody.querySelector('[data-testid="ontology-human-filters"]');
  if (filtersRowInList) assert.equal(filtersRowInList.hidden, false, '목록 reveals list slice filter bar');

  // 6. 1-click switch to 실물 · 시간축 -> loads and renders 3-band timeline
  clickEl(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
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

test('Dense-hub satellite spacing expands ring radius, staggers inner/outer rings when >= 5 satellites, and offsets labels radially away from hub', () => {
  const denseGraph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버', { layer: 'physical' }),
      makeNode('orion-qa', '오리온-QA', { layer: 'virtual' }),
      makeNode('deploy-rule', '배포 규칙', { layer: 'virtual' }),
      makeFact('f1', 'company-server', '메모리 64GB 증설 완료', { layer: 'physical' }),
      makeFact('f2', 'company-server', 'SSH 포트 2222 사용', { layer: 'physical' }),
      makeFact('f3', 'company-server', 'GPU RTX 4090 장착', { layer: 'physical' }),
      makeFact('f4', 'company-server', 'NVMe SSD 4TB 구성', { layer: 'physical' }),
      makeFact('f5', 'company-server', '백업 매일 03시 자동 실행', { layer: 'virtual' }),
      makeFact('f6', 'company-server', '헬스체크 포트 5432 점검', { layer: 'virtual' }),
      makeFact('f7', 'company-server', '방화벽 사내 VPN 전용', { layer: 'virtual' }),
      makeFact('f8', 'company-server', '우분투 24.04 LTS 운영', { layer: 'virtual' }),
    ],
    edges: [
      { id: 'e1', source: 'company-server', target: 'orion-qa', relation: 'uses' },
      { id: 'e2', source: 'company-server', target: 'deploy-rule', relation: 'follows' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const sparseGvm = MapV2.buildOntologyVisualGraphModel(denseGraph, {
    focusedSubjectId: 'company-server',
    width: 920,
    height: 480,
    maxSatellites: 3,
  });
  const denseGvm = MapV2.buildOntologyVisualGraphModel(denseGraph, {
    focusedSubjectId: 'company-server',
    width: 920,
    height: 480,
    maxSatellites: 8,
  });

  const sparseSats = sparseGvm.nodes.filter((n) => n.kind === 'fact' || n.kind === 'part');
  const denseSats = denseGvm.nodes.filter((n) => n.kind === 'fact' || n.kind === 'part');
  assert.equal(sparseSats.length, 3);
  assert.equal(denseSats.length, 8);

  const innerSats = denseSats.filter((n) => n.satelliteRing === 'inner');
  const outerSats = denseSats.filter((n) => n.satelliteRing === 'outer');
  assert.equal(innerSats.length, 4, 'alternating inner ring holds 4 satellites');
  assert.equal(outerSats.length, 4, 'alternating outer ring holds 4 satellites');
  assert.ok(innerSats[0].satelliteOrbit > sparseSats[0].satelliteOrbit, 'dense hub inner orbit expands beyond sparse hub orbit');
  assert.ok(outerSats[0].satelliteOrbit >= innerSats[0].satelliteOrbit + 30, 'outer ring staggers cleanly beyond inner ring');

  // Every satellite label is radially offset outward away from hub center (no label crossing inward edge)
  const hub = denseGvm.nodes.find((n) => n.id === 'company-server');
  for (const sat of denseSats) {
    const vx = sat.x - hub.x;
    const vy = sat.y - hub.y;
    const dot = vx * sat.labelDx + vy * sat.labelDy;
    assert.ok(dot > 0, `satellite ${sat.label} label (${sat.labelDx},${sat.labelDy}) must point away from hub (${vx.toFixed(1)},${vy.toFixed(1)})`);
    if (sat.labelAnchor === 'start') assert.ok(sat.labelDx > 0);
    if (sat.labelAnchor === 'end') assert.ok(sat.labelDx < 0);
  }
});

test('Live physical & expiring-quota nodes render inside Visual Graph via GET /ontology/graph?includeResources=1 with [현황 브리프] and race guard', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-vis-live-res-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const baseGraph = makeRichGraph();
  store.importGraph(baseGraph, { rawGraphJson: JSON.stringify(baseGraph), sourceDocuments: [] });

  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 27, memUsedRatio: 0.64, diskFreeGb: 188, batteryPct: 91 },
    quotas: [
      {
        engineId: 'claude',
        label: 'Claude 주간 한도',
        usedRatio: 0.32,
        perishable: true,
        resetsAtMs: nowMs + 75 * 60 * 1000,
      },
      {
        engineId: 'codex',
        label: 'Codex 주간 한도',
        usedRatio: 0.55,
        perishable: true,
        resetsAtMs: nowMs + 4 * 60 * 60 * 1000,
      },
    ],
  });

  // 1. Pure model check: resource-machine + resource-quota nodes + dashed edges + P4 safe
  const projectedResourceGraph = projectResourceNodesIntoOntologyGraph(baseGraph, liveResourceNodes);
  const modelGvm = MapV2.buildOntologyVisualGraphModel(baseGraph, {
    resourceGraph: projectedResourceGraph,
    nowMs,
    width: 920,
    height: 480,
  });
  assert.equal(modelGvm.liveResourceCount, 3);
  const machineNode = modelGvm.nodes.find((n) => n.kind === 'resource-machine');
  const quotaNodes = modelGvm.nodes.filter((n) => n.kind === 'resource-quota');
  assert.ok(machineNode, 'machine node renders inside visual graph model');
  assert.equal(quotaNodes.length, 2, 'both quota nodes render inside visual graph model');
  assert.equal(quotaNodes[0].label, 'Claude 주간 한도', 'soonest-expiring quota is ordered first');
  assert.match(machineNode.liveStatus, /CPU 27% · RAM 64% · 디스크 여유 188GB/);
  assert.match(quotaNodes[0].liveStatus, /후 초기화/);
  assert.ok(modelGvm.edges.some((e) => e.kind === 'resource-machine' && e.dashed === true));
  assert.ok(modelGvm.edges.some((e) => e.kind === 'resource-quota' && e.dashed === true));
  assert.equal(JSON.stringify(modelGvm).includes('SENSITIVE-GRAPH-SECRET-999'), false);

  // 2. Full DOM + HTTP E2E check: graph mode auto-fetches ?includeResources=1, renders nodes, and wires [현황 브리프]
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  const requestedUrls = [];
  const briefPayloads = [];
  let holdResourceResolve = null;

  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr, init = {}) => {
    const u = String(urlStr);
    requestedUrls.push(u);
    if (u.endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    if (holdResourceResolve && u.includes('includeResources=1')) {
      return new Promise((resolve) => {
        holdResourceResolve = () => resolve(okJson(projectedResourceGraph));
      });
    }
    const parsed = new URL(u);
    const req = Readable.from([]);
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
      readResourceNodes: async () => liveResourceNodes,
      send: (status, data) => { out = { status, data }; },
    });
    return okJson(out.data);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onOpenResourceBrief: (payload, rtModel) => briefPayloads.push({ payload, rtModel }),
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-live-res' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await settled(10);

  assert.equal(requestedUrls.some((u) => u.endsWith('/ontology/graph?includeResources=1')), true, 'graph mode enriches via GET /ontology/graph?includeResources=1');

  const svgMachine = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'resource-machine');
  const svgQuota = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'resource-quota');
  assert.ok(svgMachine, 'emerald live machine node renders inside SVG graph');
  assert.ok(svgQuota, 'amber expiring quota node renders inside SVG graph');
  assert.equal(svgMachine.dataset.liveResource, 'true');
  assert.equal(svgQuota.dataset.liveResource, 'true');

  const dashedResEdges = cardBody.querySelectorAll('[data-testid="ontology-graph-edge"]').filter(
    (e) => (e.dataset.kind === 'resource-machine' || e.dataset.kind === 'resource-quota') && e.dataset.dashed === 'true',
  );
  assert.ok(dashedResEdges.length >= 2, 'live resource nodes connect via dashed edges');

  // Click expiring quota node -> floating card displays live status + [현황 브리프] action
  clickEl(svgQuota);
  const floatCard = cardBody.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.ok(floatCard);
  assert.equal(floatCard.dataset.liveResource, 'true');
  assert.match(floatCard.textContent, /Claude 주간 한도/);
  assert.match(floatCard.textContent, /후 초기화/);
  const briefBtn = cardBody.querySelector('[data-testid="ontology-graph-resource-brief"]');
  assert.ok(briefBtn, 'floating card exposes [현황 브리프] action on live resource nodes');
  assert.equal(briefBtn.textContent, '현황 브리프');
  clickEl(briefBtn);
  assert.equal(briefPayloads.length, 1);
  const check = BriefSchema.validateVisualBrief(briefPayloads[0].payload);
  assert.equal(check.ok, true, `brief valid: ${JSON.stringify(check.errors)}`);
  assert.deepEqual(check.warnings, []);

  // 3. Async race guard: switching to 목록 while ?includeResources=1 is in flight discards stale graph render
  const { fakeDoc: doc2, cardEl: card2, cardBody: body2, identitySlot: id2, el: el2 } = makeFakeDomHarness({ width: 920 });
  globalThis.document = doc2;
  holdResourceResolve = () => {};
  const zone2 = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 2,
    el: el2,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 2,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-race' }),
    spawnDeskWindowShell: () => ({
      root: card2,
      slots: { identity: id2, content: body2 },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el2,
    syncOntologyPresentationState() {},
  });
  zone2.spawnOntologyMapCard();
  await settled(4);
  // Switch to 목록 before deferred ?includeResources=1 resolves
  clickEl(body2.querySelector('[data-testid="ontology-view-tab-list"]'));
  assert.equal(body2.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list');
  // Resolve stale in-flight resource enrichment
  const finishStale = holdResourceResolve;
  holdResourceResolve = null;
  finishStale();
  await settled(6);
  assert.equal(body2.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'list', 'stale graph resource enrichment must not clobber 목록 mode');
  assert.equal(body2.querySelector('[data-testid="ontology-visual-graph"]'), null);
});

test('Live Obsidian-style graph search highlights matching nodes and edges, dims non-matches, and smoothly centers SVG camera on top match', async (t) => {
  const graph = makeRichGraph();

  // 1. Pure model check: keeps all subjects, highlights deploy-rule & its edge, dims non-matching nodes
  const searchGvm = MapV2.buildOntologyVisualGraphModel(graph, {
    focusedSubjectId: 'company-server',
    query: '배포',
    width: 900,
    height: 460,
  });
  assert.equal(searchGvm.searchActive, true);
  assert.equal(searchGvm.subjectCount, 4, 'all constellation subjects remain visible in place during graph search');
  assert.equal(searchGvm.searchTopMatchNodeId, 'deploy-rule');
  assert.ok(searchGvm.searchMatchNodeIds.includes('deploy-rule'));

  const deployNode = searchGvm.nodes.find((n) => n.id === 'deploy-rule');
  const srvNode = searchGvm.nodes.find((n) => n.id === 'company-server');
  assert.equal(deployNode.isSearchMatch, true);
  assert.equal(deployNode.isDimmed, false);
  assert.equal(srvNode.isSearchMatch, false);
  assert.equal(srvNode.isDimmed, true, 'non-matching node softly dims during graph search');
  const deployEdge = searchGvm.edges.find((e) => e.source === 'deploy-rule' || e.target === 'deploy-rule');
  assert.equal(deployEdge.isHighlighted, true, 'edge connected to matching node highlights');

  // 2. Full DOM E2E check: typing into 기억 검색 on 그래프 view highlights, dims, and centers camera on deploy-rule
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okJson({ version: 1, profileId: PROFILE, token: TOKEN })
    : okJson(graph));
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-search' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  zone.spawnOntologyMapCard();
  await settled();

  const searchInput = cardBody.querySelector('[data-testid="ontology-human-search"]');
  assert.ok(searchInput);
  // Before search, camera is centered at (0, 0)
  const camBefore = cardBody.querySelector('.egd-ontology-v2-camera');
  assert.equal(camBefore.dataset.panX, '0');
  assert.equal(camBefore.dataset.panY, '0');

  // Type '오리온' (off-center constellation node) while in 그래프 mode
  searchInput.value = '오리온';
  searchInput.dispatchEvent({ type: 'input', target: searchInput });

  const graphWrap = cardBody.querySelector('[data-testid="ontology-visual-graph"]');
  assert.equal(graphWrap.dataset.searchActive, 'true');
  assert.equal(graphWrap.dataset.topMatchNodeId, 'orion-qa');
  assert.ok(Number(graphWrap.dataset.searchMatches) >= 1);

  const domNodes = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]');
  const domOrion = domNodes.find((n) => n.dataset.nodeId === 'orion-qa');
  const domDeploy = domNodes.find((n) => n.dataset.nodeId === 'deploy-rule');
  assert.equal(domOrion.dataset.searchMatch, 'true');
  assert.equal(domOrion.dataset.dimmed, 'false');
  assert.equal(domOrion.getAttribute('opacity'), '1');
  assert.equal(domDeploy.dataset.searchMatch, 'false');
  assert.equal(domDeploy.dataset.dimmed, 'true');
  assert.equal(domDeploy.getAttribute('opacity'), '0.24');

  const camAfter = cardBody.querySelector('.egd-ontology-v2-camera');
  assert.ok(
    Number(camAfter.dataset.panX) !== 0 || Number(camAfter.dataset.panY) !== 0,
    `SVG camera smoothly pans to center top matching node orion-qa (got panX=${camAfter.dataset.panX}, panY=${camAfter.dataset.panY})`,
  );
  assert.match(cardBody.querySelector('[data-testid="ontology-graph-search-summary"]').textContent, /검색 일치/);

  // Clear search -> restores constellation & smoothly re-centers camera to (0, 0)
  const searchInput2 = cardBody.querySelector('[data-testid="ontology-human-search"]');
  searchInput2.value = '';
  searchInput2.dispatchEvent({ type: 'input', target: searchInput2 });
  const camReset = cardBody.querySelector('.egd-ontology-v2-camera');
  assert.equal(camReset.dataset.panX, '0');
  assert.equal(camReset.dataset.panY, '0');
  assert.equal(cardBody.querySelector('[data-testid="ontology-visual-graph"]').dataset.searchActive, 'false');
});
