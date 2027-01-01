// Tests for Obsidian-style interactive Visual Graph as the visual-first default face of Ontology (기억 지도),
// prominent segmented view switcher (그래프 | 목록 | 기기·사용량), node-edge highlighting,
// floating node detail card ([관련 카드 묶기], [합치기], [목록에서 자세히]), SVG zoom/fit/pan/drag controls,
// explicit open routes (openResourceTimeline, focusSubjectId, humanMode), and P4/P15 + contract safety.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { handleOntologyHttp, productMapAccess } from '../helper/egdesk-ontology-http.mjs';
import {
  buildOntologyResourceNodes,
  projectResourceNodesIntoOntologyGraph,
} from '../helper/resource-utilization.mjs';
import * as BriefSchema from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import {
  compositeOver,
  contrastRatio,
  parseColor,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import * as Links from '../overlay/resources/surface/EGDeskSurfaceOntologyLinks.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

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

function makeFakeDomHarness({ width = 920, height = 620 } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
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
      clientHeight: height,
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
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height: Math.max(260, height - 96), right: width, bottom: Math.max(260, height - 96) }),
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
      addEventListener(type, fn, opts) {
        const capture = Boolean(opts === true || opts?.capture);
        listeners.set(type, [...(listeners.get(type) || []), { fn, capture }]);
      },
      removeEventListener(type, fn, opts) {
        const list = listeners.get(type);
        if (!list) return;
        const capture = Boolean(opts === true || opts?.capture);
        const idx = list.findIndex((entry) => entry.fn === fn && entry.capture === capture);
        if (idx >= 0) list.splice(idx, 1);
      },
      _listenersFor(type) { return listeners.get(type) || []; },
      dispatchEvent(ev) {
        const event = { target: elObj, currentTarget: elObj, stopPropagation() {}, preventDefault() {}, ...ev };
        for (const entry of (listeners.get(event.type) || []).slice()) entry.fn(event);
        if (event.type === 'click' && typeof elObj.onclick === 'function') elObj.onclick(event);
        if (event.type === 'keydown' && typeof elObj.onkeydown === 'function') elObj.onkeydown(event);
        if (event.type === 'input' && typeof elObj.oninput === 'function') elObj.oninput(event);
        return true;
      },
      dispatchEventWithPropagation(ev) {
        let stopped = false;
        let defaultPrevented = false;
        const chain = [];
        let cur = elObj;
        while (cur) { chain.push(cur); cur = cur.parentNode; }
        const event = {
          target: elObj,
          currentTarget: elObj,
          stopPropagation() { stopped = true; },
          preventDefault() { defaultPrevented = true; },
          get defaultPrevented() { return defaultPrevented; },
          get propagationStopped() { return stopped; },
          ...ev,
        };
        // Capture phase: root -> target
        for (let i = chain.length - 1; i >= 0 && !stopped; i -= 1) {
          const node = chain[i];
          event.currentTarget = node;
          for (const entry of (node._listenersFor?.(event.type) || []).slice()) {
            if (entry.capture) entry.fn(event);
          }
        }
        // Target & bubble phase: target -> root
        for (let i = 0; i < chain.length && !stopped; i += 1) {
          const node = chain[i];
          event.currentTarget = node;
          for (const entry of (node._listenersFor?.(event.type) || []).slice()) {
            if (!entry.capture) entry.fn(event);
          }
          if (event.type === 'click' && typeof node.onclick === 'function') node.onclick(event);
          if (event.type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(event);
          if (event.type === 'input' && typeof node.oninput === 'function') node.oninput(event);
        }
        return event;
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
    docListenerCount(type) {
      return (docListeners.get(type) || []).length;
    },
    defaultView: {
      addEventListener(type, fn) { winListeners.set(type, [...(winListeners.get(type) || []), fn]); },
      removeEventListener(type, fn) {
        const list = winListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchWinEvent(ev) {
        for (const fn of (winListeners.get(ev.type) || []).slice()) fn(ev);
      },
      winListenerCount(type) {
        return (winListeners.get(type) || []).length;
      },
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
      else if (k === 'ondblclick') node.addEventListener('dblclick', v);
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

test('제품 개념에 초점을 주면 공개된 양 방향을 한 번씩 보여 주고 요청한 이웃은 한도 안에 남는다', () => {
  const root = 'egdesk.card', peer = 'source.ref';
  const nodes = [root, ...Array.from({ length: 32 }, (_, i) => 'item' + i), peer].map(id => ({
    id, label: id === root ? 'Card' : id === peer ? 'SourceRef' : 'Item ' + id.slice(4),
    path: 'ontology/concepts/' + id + '.md', type: 'product_concept', layer: 'runtime',
  }));
  const edges = nodes.slice(1).map(n => ({ id: 'has-' + n.id, source: root, target: n.id, relation: n.id === peer ? 'binds' : 'uses' }));
  edges.push({ id: 'back', source: peer, target: root, relation: 'represents' });
  edges.push({ id: 'again', source: root, target: peer, relation: 'binds' });
  const graph = { mapV2: true, nodes, edges, productAccess: { nodes: nodes.map(n => n.id), edges: edges.map(e => e.id) } };
  const view = (a, b) => MapV2.buildOntologyVisualGraphModel(graph, { focusedSubjectId: a, relatedId: b });
  for (const [a, b] of [[root, peer], [peer, root]]) {
    const result = view(a, b);
    assert.equal(result.selectedNodeId, a);
    assert.ok(result.nodes.length <= 28 && result.nodes.some(n => n.id === b));
    const both = result.edges.filter(edge => edge.source === root && edge.target === peer);
    assert.equal(both.length, 1);
    assert.deepEqual(both[0].relations, [
      { source: root, target: peer, relation: 'binds' },
      { source: peer, target: root, relation: 'represents' },
    ]);
  }
  assert.equal(MapV2.productConceptView(graph, peer, 'item1'), null, 'an indirect neighbour is not an edge');
  graph.productAccess.edges = graph.productAccess.edges.filter(id => !['has-' + peer, 'back', 'again'].includes(id));
  assert.equal(MapV2.productConceptView(graph, root, peer), null);
  assert.ok(view(root, peer).nodes.every(n => n.id !== peer));
  assert.equal(MapV2.productConceptView({ ...graph, readerOnly: true }, root), null);
  assert.equal(MapV2.productConceptView({ ...graph, productAccess: null }, root), null);
});

test('한 쌍의 다른 관계는 남기고 같은 뜻을 가진 역방향 기록만 한 줄로 묶는다', () => {
  const usedBy = { source: 'a', target: 'b', relation: 'used_by' };
  const uses = { source: 'b', target: 'a', relation: 'uses' };
  const contains = { source: 'b', target: 'a', relation: 'contains' };
  const doc = { source: 'a', target: 'b', relation: 'wiki_link' };
  const pair = [usedBy, uses, contains, doc];
  for (const input of [pair, [...pair].reverse()]) {
    const rows = MapV2.productRelationFacts(input, 'a');
    assert.equal(rows.length, 3);
    const usage = rows.find(r => r.primary === uses);
    assert.equal(usage.direction, '←');
    assert.deepEqual(new Set(usage.links), new Set([uses, usedBy]));
    assert.equal(rows.at(-1).primary, doc);
    assert.equal(MapV2.productRelationFacts(input, 'b').find(r => r.primary === uses).direction, '→');
  }
  const mutual = MapV2.productRelationFacts([uses, { ...usedBy, relation: 'uses' }], 'a');
  assert.equal(mutual.length, 1);
  assert.equal(mutual[0].direction, '↔');
  assert.equal(MapV2.productRelationFacts([usedBy], 'a')[0].primary, usedBy);
});

test('주제가 그림에 다 못 들어갈 만큼 많으면 보고 있는 주제와 이어진 주제부터 놓이고, 다 들어가면 차례는 그대로다', () => {
  const of = (count, ends) => ({ schemaVersion: 3, nodes: Array.from({ length: count }, (_, i) => makeNode(`t${i}`, `주제 ${String(i).padStart(3, '0')}`)),
    edges: ends.map(i => ({ id: `e${i}`, source: 't0', target: `t${i}`, relation: 'uses' })), snapshots: [], occurrences: [], referenceEdges: [] });
  const seen = (graph, id) => MapV2.buildOntologyVisualGraphModel(graph, { width: 820, height: 640, focusedSubjectId: id });
  const subjects = model => model.nodes.filter(node => node.kind === 'subject').map(node => node.id);
  const many = of(600, [41, 199, 350, 599]), model = seen(many, 't0');
  assert.deepEqual(subjects(model).slice(0, 5), ['t0', 't41', 't199', 't350', 't599']);
  assert.equal(subjects(model).length, 28);
  assert.equal(model.edgeCount, 4, '이어진 선 넷이 다 보인다');
  assert.ok(subjects(seen(many, 't599')).includes('t0'), '다른 끝에서 열어도 같다');
  const few = of(20, [15, 17]), order = MapV2.buildOntologyHumanModel(few, { subjectId: 't0' }).topics.map(topic => topic.id);
  assert.deepEqual(subjects(seen(few, 't0')), order);
});

test('지도에서 찾은 주제가 그림에 못 들어간 것이면 그 주제를 놓고 센다: 위 줄에 나온 것을 그림이 없다고 말하지 않는다', () => {
  const nodes = Array.from({ length: 600 }, (_, i) => makeNode(`t${i}`, `주제 ${String(i).padStart(3, '0')}`));
  const graph = { schemaVersion: 3, nodes, edges: [41, 350].map(i => ({ id: `e${i}`, source: 't0', target: `t${i}`, relation: 'uses' })), snapshots: [], occurrences: [], referenceEdges: [] };
  const look = query => MapV2.buildOntologyVisualGraphModel(graph, { width: 820, height: 640, focusedSubjectId: 't0', query });
  const subjects = model => model.nodes.filter(node => node.kind === 'subject').map(node => node.id);
  const listed = MapV2.buildOntologyHumanModel(graph, { query: '주제 51' }).topics.map(topic => topic.id), found = look('주제 51');
  assert.equal(listed.length, 16);
  assert.deepEqual([...found.searchMatchNodeIds].sort(), [...listed].sort(), '위 줄의 주제가 그림에도 다 있다');
  assert.deepEqual(subjects(found).slice(0, 1), ['t0'], '가운데는 그대로다');
  assert.ok(subjects(found).includes('t350'), '남은 자리에는 이어진 주제가 먼저다');
  assert.equal(subjects(found).length, 28);
  assert.equal(look('주제 599').searchMatchCount, 1);
  assert.equal(look('없는 것').searchMatchCount, 0);
  // What is there already is found where it lies: nothing is dealt out again.
  const still = look(''), seen = look('주제 041');
  assert.deepEqual(seen.nodes.map(node => [node.id, node.x, node.y]), still.nodes.map(node => [node.id, node.x, node.y]));
  assert.equal(seen.searchMatchCount, 1);
});

test('기본 온톨로지의 모든 공개 연결을 어느 끝에서 열어도 같은 원문 방향이 남는다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-map-pairs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const raw = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'));
  store.importGraph(JSON.parse(raw.toString('utf8')), { rawGraphJson: raw, sourceDocuments: [] });
  const { graph, checked } = store.readGraphForMap();
  graph.productAccess = productMapAccess(graph, checked);
  graph.mapV2 = true;
  const allowed = new Set(graph.productAccess.edges);
  const edges = graph.edges.filter(e => allowed.has(e.id));
  const pairs = Map.groupBy(edges, e => JSON.stringify([e.source, e.target].sort()));
  assert.ok(pairs.size > 0 && pairs.size < edges.length);
  const named = new Map();
  for (const subjectId of graph.productAccess.nodes) {
    const view = MapV2.productConceptView(graph, subjectId);
    assert.deepEqual(view.edges.map(e => e.id), edges.filter(e => [e.source, e.target].includes(subjectId)).map(e => e.id));
    for (const { id, label, originalLabel } of view.nodes) named.set(id, { label, originalLabel });
  }
  // The map speaks to someone who never saw the names in the files. What everyone calls so already stays, and the name in the file is still kept beside the Korean one.
  const own = [...named].filter(([, { label }]) => !/\p{Script=Hangul}/u.test(label)).map(([, { label }]) => label);
  assert.deepEqual(own.filter(label => !['CPU', 'RAM', 'MacBook', 'macOS', 'Windows OS'].includes(label)), []);
  assert.deepEqual([...named.values()].map(({ label }) => label).filter(label => [...label].length > 14), [], 'a name is read whole under its dot');
  assert.equal(named.size, new Set([...named.values()].map(({ label }) => label)).size, 'no two are called the same');
  assert.deepEqual(named.get('egdesk.run_bubble'), { label: '실행 기록', originalLabel: 'Run Bubble' });
  for (const [key, records] of pairs) {
    const [a, b] = JSON.parse(key);
    for (const [subjectId, relatedId] of [[a, b], [b, a]]) {
      const hvm = MapV2.buildOntologyHumanModel(graph, { productFocus: true, subjectId, relatedId });
      const model = MapV2.buildOntologyVisualGraphModel(graph, { hvm, focusedSubjectId: subjectId, relatedId, selectedNodeId: subjectId });
      assert.equal(model.selectedNodeId, subjectId);
      const spokes = model.edges.filter(e => [e.source, e.target].includes(relatedId));
      assert.equal(spokes.length, 1, key);
      const facts = MapV2.productRelationFacts(spokes[0].relations, subjectId);
      const triple = e => JSON.stringify([e.source, e.relation, e.target]);
      const shown = facts.flatMap(f => f.links.map(triple));
      assert.deepEqual(new Set(shown), new Set(records.map(triple)), key);
      assert.equal(shown.length, new Set(shown).size);
      const small = MapV2.buildOntologyVisualGraphModel(graph, {
        hvm, focusedSubjectId: subjectId, relatedId, selectedNodeId: subjectId, width: 430, height: 260, fitProductDetails: true,
      });
      assert.deepEqual(new Set(small.nodes.map(n => n.id)), new Set([subjectId, relatedId]));
      // A low, wide map lies above its list: the neighbours are in the picture, not only the pair that is read.
      const low = MapV2.buildOntologyVisualGraphModel(graph, {
        hvm, focusedSubjectId: subjectId, relatedId, selectedNodeId: subjectId, width: 664, height: 374, fitProductDetails: true,
      });
      const known = MapV2.productConceptView(graph, subjectId).nodes.length;
      assert.equal(low.nodes.length, Math.min(7, known), key);
      assert.ok(low.nodes.some(n => n.id === relatedId), key);
      assert.ok(low.contentBounds.minX >= low.viewBox.x && low.contentBounds.maxX <= low.viewBox.x + low.viewBox.width
        && low.contentBounds.minY >= low.viewBox.y && low.contentBounds.maxY <= low.viewBox.y + low.viewBox.height, key + ' stays inside the map');
      assert.ok(374 / low.viewBox.height * 14 >= 11, key + ' is still easy to read');
      const available = (small.productIndex?.edges || small.edges).flatMap(e => e.relations.map(triple));
      assert.deepEqual(new Set(available), new Set(edges.filter(e => [e.source, e.target].includes(subjectId)).map(triple)));
    }
  }
  t.diagnostic(JSON.stringify({ concepts: graph.productAccess.nodes.length, pairs: pairs.size, directedReads: pairs.size * 2, edges: edges.length }));
});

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
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]').textContent, '기기·사용량');
  assert.equal(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]').getAttribute('aria-pressed'), 'true');

  // Deliverable 1: 기기·사용량 appears ONCE only (in primary switcher, never duplicated in slice row),
  // and in graph mode the secondary slice filter row + duplicated 3-column list panel are hidden so SVG takes full height
  const rtButtonsAll = cardBody.querySelectorAll('button').filter((b) => b.textContent.trim() === '기기·사용량');
  assert.equal(rtButtonsAll.length, 1, '기기·사용량 button must appear only once (no duplicate in secondary row)');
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

  // 1-click [관련 카드 묶기] from floating node card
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

  // 6. 1-click switch to 기기·사용량 -> loads and renders 3-band timeline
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

  // 8. Re-open existing card with openResourceTimeline: true -> jumps straight to 기기·사용량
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

test('Visual Graph retains the paid credit reference date without an expiry countdown', async (t) => {
  const { extractBridgeQuotas } = await import('../helper/resource-utilization.mjs');
  const nowMs = Date.UTC(2026, 11, 12);
  const resetsAt = nowMs + 75 * 60 * 1000;
  const quotas = extractBridgeQuotas({
    nowMs,
    codexAuth: { isLoggedIn: true, authMode: 'apikey', rateLimits: {
      observedAt: nowMs, primary: { usedPercent: 32, resetsAt, windowMinutes: 1440 },
    } },
  });
  const base = makeRichGraph();
  const projection = buildOntologyResourceNodes({ nowMs, quotas });
  const resourceGraph = projectResourceNodesIntoOntologyGraph(base, projection.nodes);
  const source = resourceGraph.nodes.find(n => n.type === 'resource' && n.isPaidCredit);
  assert.equal(source.perishable, false);
  for (const input of [resourceGraph, { nodes: [{ ...source, isPaidCredit: undefined }] }]) {
    const model = MapV2.buildOntologyVisualGraphModel(base, { resourceGraph: input, nowMs });
    const item = model.nodes.find(n => n.id === source.id);
    assert.equal(item.perishable, false);
    assert.equal(item.resetsAt, new Date(resetsAt).toISOString());
    assert.equal(Date.parse(item.resetsAt), resetsAt);
    assert.equal(item.remainingPct, 68);
    assert.equal(item.countdownText, '');
    assert.equal(item.liveBadge, '만료 없음');
    assert.doesNotMatch([item.subLabel, item.liveStatus, item.liveDetail].join(' '), /초기화/);
  }

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness();
  const oldFetch = globalThis.fetch, oldDoc = globalThis.document, cleanups = [];
  t.after(() => {
    for (const fn of cleanups) fn();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });
  globalThis.document = fakeDoc;
  globalThis.fetch = async url => String(url).endsWith('egdesk-ontology-binding.json')
    ? okJson({ version: 1, profileId: PROFILE, token: TOKEN })
    : okJson(String(url).includes('includeResources=1') ? resourceGraph : base);
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph', allocCardSeq: () => 1, el,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, revealPlacedCanvasCard() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => true, worldLoopOn: () => true },
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    singletonSourceRef: () => ({ kind: 'ontology-map-live-res' }),
    spawnDeskWindowShell: () => ({ root: cardEl, slots: { identity: identitySlot, content: cardBody },
      onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
    svgEl: el, syncOntologyPresentationState() {},
  });
  zone.spawnOntologyMapCard();
  await settled(10);
  clickEl(cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find(n => n.dataset.nodeKind === 'resource-quota'));
  const card = cardBody.querySelector('[data-testid="ontology-graph-node-card"]').textContent;
  assert.match(card, /만료 없음/);
  assert.match(card, /남은 사용량 68%/);
  assert.doesNotMatch(card, /초기화/);
});

test('Visual Graph keeps the current quota classification when a persisted quota shares the same ID', () => {
  const base = makeRichGraph();
  const nowMs = Date.UTC(2026, 11, 12);
  const project = (isPaidCredit, graph = base) => projectResourceNodesIntoOntologyGraph(graph,
    buildOntologyResourceNodes({ nowMs, quotas: [{ engineId: 'shared', label: '주기 초기화 대상 확인', usedRatio: 0.32,
      resetsAtMs: nowMs + 75 * 60000, isPaidCredit, perishable: !isPaidCredit }] }).nodes);
  for (const paid of [true, false]) {
    const prior = project(!paid).nodes.find(n => n.id === 'resource:quota:shared');
    const note = '주기 초기화 대상 여부 확인 · 만료 없음 여부 확인 · 남은 사용량 확인';
    const saved = { ...prior, ephemeralResourceProjection: false, summary: prior.summary + ' · ' + note };
    const resourceGraph = project(paid, { ...base, nodes: [...base.nodes, saved] });
    const original = structuredClone(resourceGraph);
    const item = MapV2.buildOntologyVisualGraphModel(base, { resourceGraph, nowMs }).nodes.find(n => n.id === saved.id);
    assert.equal(item.label, saved.label);
    assert.equal(item.liveBadge, paid ? '만료 없음' : '초기화 예정');
    assert.equal(item.countdownText, paid ? '' : '1시간 15분 후 초기화');
    assert.equal(item.perishable, !paid);
    assert.equal(item.liveDetail, note);
    assert.deepEqual(item.topSnippets, [item.liveStatus, note]);
    assert.deepEqual(resourceGraph, original);
  }
});

test('Visual Graph orders changed quotas by the current reset fact and displays only the matching capacity', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = makeRichGraph();
  const quota = (engineId, paid, minutes, usedPct) => ({ engineId, isPaidCredit: paid, perishable: !paid,
    usedPct, resetsAtMs: nowMs + minutes * 60000 });
  const project = (quotas, graph = base) => projectResourceNodesIntoOntologyGraph(graph,
    buildOntologyResourceNodes({ nowMs, quotas }).nodes);
  const id = 'resource:quota:shared';
  for (const paid of [true, false]) for (const oldMinutes of [240, 75]) {
    const prior = project([quota('shared', !paid, oldMinutes, 92)]).nodes.find(n => n.id === id);
    const saved = { ...prior, ephemeralResourceProjection: false, summary: prior.summary + ' · 보존할 메모' };
    const resourceGraph = project([quota('other', false, 120, 55), quota('shared', paid, 75, 32)],
      { ...base, nodes: [...base.nodes, saved] });
    const original = structuredClone(resourceGraph);
    const opts = { nowMs, resourceGraph };
    const nodes = MapV2.buildOntologyVisualGraphModel(base, opts).nodes.filter(n => n.kind === 'resource-quota');
    const timeline = MapV2.buildResourceTimelineModel(base, opts);
    const items = timeline.bands[1].items.filter(n => n.id.startsWith('resource:quota:'));
    for (const rows of [nodes, items]) {
      assert.deepEqual(rows.map(n => n.id), [id, 'resource:quota:other']);
      assert.equal(rows[0].resetsAt, new Date(nowMs + 75 * 60000).toISOString());
      assert.equal(rows[0].remainingPct, 68);
      assert.equal(rows[0].perishable, !paid);
      assert.equal(rows[0].countdownText, paid ? '' : '1시간 15분 후 초기화');
    }
    assert.equal(items[0].resetsAtMs, nowMs + 75 * 60000);
    assert.equal(timeline.quotaResetCount, paid ? 1 : 2);
    assert.equal(nodes[0].liveStatus, items[0].summary);
    assert.equal(nodes[0].liveDetail, '보존할 메모');
    assert.equal(items[0].detail, '보존할 메모');
    assert.match(nodes[0].liveStatus, /남은 사용량 68%/);
    assert.deepEqual(resourceGraph, original);
  }
});

test('Visual Graph incomplete resets cannot reuse stored usage, while a quota without a reset fact is unchanged', () => {
  const nowMs = Date.UTC(2026, 11, 12);
  const base = makeRichGraph();
  const id = 'resource:quota:shared';
  const saved = { id, label: '등록명', type: 'resource', ephemeralResourceProjection: false,
    capacity: { usedRatio: 0.92, resetsAt: new Date(nowMs + 240 * 60000).toISOString() }, summary: '보존할 메모' };
  const other = { type: 'resource', id: 'resource:quota:other', resetsAt: new Date(nowMs + 300 * 60000).toISOString() };
  const read = nodes => MapV2.buildOntologyVisualGraphModel(base, { nowMs, resourceGraph: { nodes } }).nodes
    .filter(n => n.kind === 'resource-quota');
  const [unchanged] = read([saved]);
  assert.equal(unchanged.remainingPct, 8);
  assert.equal(unchanged.countdownText, '4시간 후 초기화');
  for (const paid of [true, false]) {
    const prior = { ...saved, isPaidCredit: !paid, perishable: paid,
      resourceKind: paid ? 'perishable_resetting' : 'non_perishable_paid' };
    const reset = { type: 'fact', predicate: 'resets_at', subjectId: id, id: 'fact:' + id + ':reset',
      ephemeralResourceProjection: true, isPaidCredit: paid, perishable: !paid, timeSlice: 'future',
      resourceKind: paid ? 'non_perishable_paid' : 'perishable_resetting' };
    const list = read([prior, reset, other]);
    assert.deepEqual(list.map(n => n.id), [other.id, id]);
    const item = list[1];
    assert.equal(item.remainingPct, null);
    assert.equal(item.resetsAt, null);
    assert.equal(item.countdownText, '');
    assert.equal(item.label, saved.label);
    assert.equal(item.liveDetail, saved.summary);
    assert.equal(item.liveStatus, '미상');
    assert.doesNotMatch([item.subLabel, ...item.topSnippets].join(' '), /%|4시간|04:00/);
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
  assert.equal(modelGvm.edges.some((e) => e.kind === 'resource-machine'), false, 'no line to a topic nothing ties to this computer');
  assert.equal(modelGvm.edges.some((e) => e.kind === 'resource-quota'), false, 'a limit belongs to an account, not to this computer');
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
  const ground = cardBody.querySelector('.egd-ontology-graph-bg');
  assert.equal(ground.getAttribute('fill'), 'transparent', 'the ground takes the press without a grid that stays put while the map moves');

  const dashedResEdges = cardBody.querySelectorAll('[data-testid="ontology-graph-edge"]').filter(
    (e) => (e.dataset.kind === 'resource-machine' || e.dataset.kind === 'resource-quota') && e.dataset.dashed === 'true',
  );
  assert.equal(dashedResEdges.length, 0, 'no line is drawn to a live resource node');

  // Click expiring quota node -> floating card displays live status + [현황 브리프] action
  clickEl(svgQuota);
  const floatCard = cardBody.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.ok(floatCard);
  assert.equal(floatCard.dataset.liveResource, 'true');
  assert.match(floatCard.textContent, /Claude 주간 한도/);
  assert.match(floatCard.textContent, /후 초기화/);
  assert.doesNotMatch(floatCard.textContent, /초기화 예정|연결 \d/, 'the card does not name the countdown under it, nor count links nothing records');
  const briefBtn = cardBody.querySelector('[data-testid="ontology-graph-resource-brief"]');
  assert.ok(briefBtn, 'floating card exposes [현황 브리프] action on live resource nodes');
  assert.equal(briefBtn.textContent, '현황 브리프');
  clickEl(briefBtn);
  assert.equal(briefPayloads.length, 1);
  clickEl(cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'resource-machine'));
  const machineCard = cardBody.querySelector('[data-testid="ontology-graph-node-card"]').textContent;
  assert.match(machineCard, /실시간 기기 · 물리/, 'the kind already says 실시간');
  assert.doesNotMatch(machineCard, /연결 \d/);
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


function makeNineSubjectDenseGraph() {
  return {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      makeNode('company-server', '회사 서버', { layer: 'physical' }),
      makeNode('orion-qa', '오리온-QA', { layer: 'virtual' }),
      makeNode('deploy-rule', '배포 규칙', { layer: 'virtual' }),
      makeNode('alarm-system', '장애 알람 체계', { layer: 'virtual' }),
      makeNode('backup-storage', '백업 스토리지', { layer: 'physical' }),
      makeNode('db-cluster', '데이터베이스 클러스터', { layer: 'physical' }),
      makeNode('vpn-gateway', '사내 VPN 게이트웨이', { layer: 'physical' }),
      makeNode('ci-runner', 'CI 빌드 러너', { layer: 'virtual' }),
      makeNode('oncall-duty', '온콜 당직 체계', { layer: 'virtual' }),
      makeFact('f-1', 'company-server', '메모리는 64GB로 증설 완료', { layer: 'physical' }),
      makeFact('f-2', 'company-server', 'SSH 포트는 2222번만 허용', { layer: 'physical' }),
      makeFact('f-3', 'company-server', 'GPU RTX 4090 2장 장착됨', { layer: 'physical' }),
      makeFact('f-4', 'company-server', '매일 새벽 03:00 자동 스냅샷', { layer: 'virtual' }),
      makeFact('f-5', 'company-server', '읽기 전용 레플리카 상시 대기', { layer: 'physical' }),
      makeFact('f-6', 'company-server', '방화벽 사내 VPN 전용 규칙', { layer: 'virtual' }),
      makeFact('f-7', 'company-server', '우분투 24.04 LTS 운영 중', { layer: 'virtual' }),
      makeFact('f-8', 'company-server', 'NVMe SSD 4TB RAID1 구성', { layer: 'physical' }),
      makeFact('f-9', 'company-server', '정기 배포 윈도우는 매주 수요일', { layer: 'virtual' }),
      makeFact('f-10', 'company-server', '디스크 임계치 85% 경고 발송', { layer: 'virtual' }),
      makeFact('f-11', 'company-server', '커널 보안 패치 월 1회 적용', { layer: 'virtual' }),
      makeFact('f-orion', 'orion-qa', '주간 점검은 매주 목요일 14시'),
      makeFact('f-deploy', 'deploy-rule', '정기 배포는 수동 승인 후 진행'),
      makeFact('f-alarm', 'alarm-system', '장애 알람은 배포 직후 30분 감시'),
      makeFact('f-backup', 'backup-storage', '오프사이트 백업 30일 보관', { layer: 'physical' }),
    ],
    edges: [
      { id: 'ed-1', source: 'company-server', target: 'orion-qa', relation: 'uses' },
      { id: 'ed-2', source: 'company-server', target: 'deploy-rule', relation: 'follows' },
      { id: 'ed-3', source: 'company-server', target: 'alarm-system', relation: 'monitors' },
      { id: 'ed-4', source: 'company-server', target: 'backup-storage', relation: 'backs_up_to' },
      { id: 'ed-5', source: 'company-server', target: 'db-cluster', relation: 'hosts' },
      { id: 'ed-6', source: 'orion-qa', target: 'deploy-rule', relation: 'verifies' },
      { id: 'ed-7', source: 'alarm-system', target: 'oncall-duty', relation: 'notifies' },
      { id: 'ed-8', source: 'ci-runner', target: 'deploy-rule', relation: 'triggers' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
}

test('Fix 4: 9-subject + 11-fact + 3-live-resource dense graph has 0 overlapping circle pairs, sublabel clearance, and auto-fit viewBox bounds', () => {
  const denseGraph = makeNineSubjectDenseGraph();
  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 17, memUsedRatio: 0.76, diskFreeGb: 210, batteryPct: 88 },
    quotas: [
      { engineId: 'claude', label: 'Claude 주간', usedRatio: 0.21, perishable: true, resetsAtMs: nowMs + 14 * 60 * 60 * 1000 },
      { engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.42, perishable: true, resetsAtMs: nowMs + 36 * 60 * 60 * 1000 },
    ],
  });
  const projectedRes = projectResourceNodesIntoOntologyGraph(denseGraph, liveResourceNodes);

  for (const dims of [
    { name: 'large-1202x786', width: 1156, height: 610 },
    { name: 'medium-880x560', width: 848, height: 464 },
  ]) {
    const gvm = MapV2.buildOntologyVisualGraphModel(denseGraph, {
      resourceGraph: projectedRes,
      focusedSubjectId: 'company-server',
      nowMs,
      width: dims.width,
      height: dims.height,
      maxSatellites: 6,
    });

    assert.equal(gvm.subjectCount, 9, `${dims.name}: 9 subjects rendered`);
    assert.equal(gvm.liveResourceCount, 3, `${dims.name}: 3 live resource nodes rendered`);
    assert.ok(gvm.nodes.length >= 18, `${dims.name}: 9 subjects + 6 satellites + 3 live resources`);

    // 1. ZERO overlapping pairs: dist >= rA + rB + 22 for EVERY pair of nodes
    let overlappingPairs = 0;
    for (let i = 0; i < gvm.nodes.length; i += 1) {
      const a = gvm.nodes[i];
      for (let j = i + 1; j < gvm.nodes.length; j += 1) {
        const b = gvm.nodes[j];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const minAllowed = a.radius + b.radius + 22;
        if (dist < minAllowed) {
          overlappingPairs += 1;
        }
      }
    }
    assert.equal(overlappingPairs, 0, `${dims.name}: zero circle pairs closer than rA + rB + 22`);

    // 2. Generous vertical sublabel clearance below 로컬 컴퓨터
    const machineNode = gvm.nodes.find((n) => n.kind === 'resource-machine');
    assert.ok(machineNode, `${dims.name}: machine node present`);
    for (const other of gvm.nodes) {
      if (other.id === machineNode.id) continue;
      if (Math.abs(other.x - machineNode.x) < 110 && other.y >= machineNode.y - 4) {
        assert.ok(
          (other.y - machineNode.y) >= (machineNode.radius + other.radius + 42),
          `${dims.name}: ${other.label} sits cleanly below ${machineNode.label} sublabel (vGap=${(other.y - machineNode.y).toFixed(1)})`,
        );
      }
    }

    // 3. Auto-fit viewBox encloses EVERY node + halo + label/sublabel with zero bottom clipping
    const vb = gvm.viewBox;
    assert.ok(vb && vb.width >= dims.width && vb.height >= dims.height);
    for (const n of gvm.nodes) {
      const hr = n.radius + 8;
      const ly = Number.isFinite(n.labelDy) ? n.labelDy : (n.radius + (n.kind === 'subject' ? 15 : 14));
      const nodeTop = Math.min(n.y - hr, n.y + ly - 12);
      const nodeBottom = Math.max(n.y + hr, n.y + ly + (n.isLiveResource && n.subLabel ? 18 : 6));
      assert.ok(nodeTop >= vb.y, `${dims.name}: ${n.label} top (${nodeTop.toFixed(1)}) fits inside viewBox.y (${vb.y})`);
      assert.ok(nodeBottom <= vb.y + vb.height, `${dims.name}: ${n.label} bottom (${nodeBottom.toFixed(1)}) fits inside viewBox bottom (${(vb.y + vb.height).toFixed(1)})`);
      assert.ok(n.x - hr >= vb.x, `${dims.name}: ${n.label} left fits inside viewBox.x`);
      assert.ok(n.x + hr <= vb.x + vb.width, `${dims.name}: ${n.label} right fits inside viewBox right`);
    }
  }
});

test('Fix 1 & Fix 2: live capture-phase wheel zoom reaches visual graph while blocking outer canvas, and drag cleans up on blur/pointercancel/rerender/close with pointer-mouse dedupe', async (t) => {
  const graph = makeRichGraph();
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920, height: 620 });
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

  let outerCanvasWheelCount = 0;
  cardEl.addEventListener('wheel', () => { outerCanvasWheelCount += 1; });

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
    singletonSourceRef: () => ({ kind: 'ontology-map-wheel-drag' }),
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

  // Fix 1: Capture-phase propagation from cardEl -> cardBody -> stage -> wrap -> svg
  const svg = cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  assert.ok(svg);
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '100%');

  const zoomInEv = svg.dispatchEventWithPropagation({ type: 'wheel', deltaY: -120 });
  assert.equal(zoomInEv.defaultPrevented, true, 'visual graph wheel listener receives wheel event past stage capture handler');
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '112%');
  assert.equal(outerCanvasWheelCount, 0, 'visual graph wheel stops propagation before reaching outer Desk canvas');

  svg.dispatchEventWithPropagation({ type: 'wheel', deltaY: 120 });
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-zoom-label"]').textContent, '100%');
  assert.equal(outerCanvasWheelCount, 0);

  // Fix 2a: Pointer + synthetic mouse dedupe + blur cleanup
  const baseDocPtrMove = fakeDoc.docListenerCount('pointermove');
  const baseDocMouseMove = fakeDoc.docListenerCount('mousemove');
  const baseWinBlur = fakeDoc.defaultView.winListenerCount('blur');

  svg.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, target: svg });
  // Real browsers fire mousedown immediately after pointerdown -> must NOT double-bind mousemove
  svg.dispatchEvent({ type: 'mousedown', button: 0, clientX: 100, clientY: 100, target: svg });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove + 1);
  assert.equal(fakeDoc.docListenerCount('mousemove'), baseDocMouseMove, 'pointerdown suppresses duplicate mousemove binding');
  assert.equal(fakeDoc.defaultView.winListenerCount('blur'), baseWinBlur + 1, 'blur listener bound during active drag');

  fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 140, clientY: 120 });
  // Stray mousemove while pointer drag is active must not double-move
  fakeDoc.dispatchDocEvent({ type: 'mousemove', clientX: 300, clientY: 300 });
  const camGroup = cardBody.querySelector('.egd-ontology-v2-camera');
  assert.equal(camGroup.dataset.panY, '20', 'mousemove ignored while pointer drag owns interaction');

  // Window blur cleans up all listeners immediately
  fakeDoc.defaultView.dispatchWinEvent({ type: 'blur' });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove, 'blur removes document pointermove listener');
  assert.equal(fakeDoc.defaultView.winListenerCount('blur'), baseWinBlur, 'blur removes window blur listener');
  fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 400, clientY: 400 });
  assert.equal(camGroup.dataset.panY, '20', 'post-blur pointermove cannot mutate camera');

  // Fix 2b: pointercancel cleanup during node drag
  const orionNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'orion-qa');
  orionNode.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 200, clientY: 200, target: orionNode });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove + 1);
  fakeDoc.dispatchDocEvent({ type: 'pointercancel' });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove, 'pointercancel removes drag listeners');

  // Fix 2c: Rerender mid-drag invokes v2._stopVisualGraphDrag
  svg.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, target: svg });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove + 1);
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-list"]'));
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove, 'rerender stops active visual graph drag cleanly');
  assert.equal(fakeDoc.defaultView.winListenerCount('blur'), baseWinBlur);

  // Fix 2d: Card close (deskWindow.registerCleanup) mid-drag cleans up listeners
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]'));
  const svg2 = cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  svg2.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 100, clientY: 100, target: svg2 });
  assert.equal(fakeDoc.docListenerCount('pointermove'), baseDocPtrMove + 1);
  for (const fn of cleanups.splice(0)) fn();
  assert.equal(fakeDoc.docListenerCount('pointermove'), 0, 'card cleanup removes all document pointermove listeners');
  assert.equal(fakeDoc.defaultView.winListenerCount('blur'), 0, 'card cleanup removes window blur listener');
});

test('Fix 3: rapid view switching (그래프 -> 목록 -> 실물·시간축 -> 그래프) & transient error never permanently lock graphResourceLoading', async (t) => {
  const baseGraph = makeRichGraph();
  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 22, memUsedRatio: 0.61, diskFreeGb: 180, batteryPct: 90 },
    quotas: [
      { engineId: 'claude', label: 'Claude 주간 한도', usedRatio: 0.25, perishable: true, resetsAtMs: nowMs + 2 * 60 * 60 * 1000 },
    ],
  });
  const projectedRes = projectResourceNodesIntoOntologyGraph(baseGraph, liveResourceNodes);

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  const deferredResourceFetches = [];
  let failNextResourceFetch = false;

  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr) => {
    const u = String(urlStr);
    if (u.endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    if (u.includes('includeResources=1')) {
      if (failNextResourceFetch) {
        failNextResourceFetch = false;
        throw new Error('transient-bridge-offline');
      }
      return new Promise((resolve) => {
        deferredResourceFetches.push(() => resolve(okJson(projectedRes)));
      });
    }
    return okJson(baseGraph);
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
    onLoadResourceTimeline: async () => ({ nodes: [] }),
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-res-recovery' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  // 1. Mount in 그래프 -> fetch #1 starts in flight
  zone.spawnOntologyMapCard();
  await settled(4);
  assert.equal(deferredResourceFetches.length, 1, 'initial graph mount starts includeResources fetch #1');

  // 2. Rapidly switch 그래프 -> 목록 -> 실물·시간축 -> 그래프 while fetch #1 is still pending
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-list"]'));
  clickEl(cardBody.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  await settled(2);
  clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]'));
  await settled(4);

  // Returning to 그래프 MUST launch fresh fetch #2 (NOT locked out!)
  assert.equal(deferredResourceFetches.length, 2, 'returning to 그래프 after rapid view switch triggers fresh fetch #2');

  // Resolve stale fetch #1 first -> must be ignored without clearing fetch #2
  deferredResourceFetches[0]();
  await settled(3);

  // Resolve fresh fetch #2 -> live machine & quota nodes render cleanly!
  deferredResourceFetches[1]();
  await settled(6);

  assert.ok(
    cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-machine'),
    'live machine node renders cleanly after rapid view-switch recovery',
  );
  assert.ok(
    cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-quota'),
    'live quota node renders cleanly after rapid view-switch recovery',
  );

  // 3. Transient fetch failure must not permanently lock graphResourceLoadedFor
  const { fakeDoc: doc2, cardEl: card2, cardBody: body2, identitySlot: id2, el: el2 } = makeFakeDomHarness({ width: 920 });
  globalThis.document = doc2;
  failNextResourceFetch = true;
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
    singletonSourceRef: () => ({ kind: 'ontology-map-res-error-retry' }),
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
  await settled(6);
  assert.equal(body2.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-machine'), false);

  // Switch 목록 -> 그래프 -> retries cleanly and renders live nodes!
  clickEl(body2.querySelector('[data-testid="ontology-view-tab-list"]'));
  clickEl(body2.querySelector('[data-testid="ontology-view-tab-graph"]'));
  await settled(4);
  assert.equal(deferredResourceFetches.length, 3, 'transient error clears lock so returning to 그래프 retries cleanly');
  deferredResourceFetches[2]();
  await settled(6);
  assert.ok(
    body2.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-machine'),
    'retry after transient error renders live machine node',
  );
});

test('Fix 5 & Fix 6: stale card dismissal + clamped search pan, compact card above zoom controls, 주제로 묶기 during search, single Escape on satellite, and non-wrapping header actions', async (t) => {
  const denseGraph = makeNineSubjectDenseGraph();
  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 17, memUsedRatio: 0.76, diskFreeGb: 210, batteryPct: 88 },
    quotas: [
      { engineId: 'claude', label: 'Claude 주간', usedRatio: 0.21, perishable: true, resetsAtMs: nowMs + 14 * 60 * 60 * 1000 },
      { engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.42, perishable: true, resetsAtMs: nowMs + 36 * 60 * 60 * 1000 },
    ],
  });
  const projectedRes = projectResourceNodesIntoOntologyGraph(denseGraph, liveResourceNodes);

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920, height: 620 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  const promotedDetails = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (urlStr) => {
    const u = String(urlStr);
    if (u.endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    if (u.includes('includeResources=1')) return okJson(projectedRes);
    return okJson(denseGraph);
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
    onPromoteEntityFrame: (detail) => promotedDetails.push(detail),
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-fix56' }),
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

  // Fix 6: Non-wrapping header action group on 9-subject dense graph
  const bar = cardBody.querySelector('[data-testid="ontology-human-bar"]');
  const topicsStrip = cardBody.querySelector('[data-testid="ontology-human-topics"]');
  const actionGroup = cardBody.querySelector('[data-testid="ontology-human-bar-actions"]');
  assert.ok(bar && topicsStrip && actionGroup);
  assert.equal(bar.style.flexWrap, 'nowrap', 'medium/wide header stays on a single clean row');
  assert.equal(topicsStrip.style.overflowX, 'auto', '9-subject topic strip flexes and scrolls horizontally');
  assert.equal(topicsStrip.style.minWidth, '0');
  assert.equal(actionGroup.style.flexWrap, 'nowrap', 'search + quick-add + more stay grouped without wrapping');
  assert.equal(actionGroup.style.marginLeft, 'auto', 'action group pinned right');
  assert.ok(actionGroup.querySelector('[data-testid="ontology-human-search"]'));
  assert.ok(actionGroup.querySelector('[data-testid="ontology-human-quick-add"]'));
  assert.ok(actionGroup.querySelector('[data-testid="ontology-human-more-wrap"]'));

  // Fix 5a: Click Claude 주간 -> search '배포' -> stale unrelated card auto-dismisses & pan is clamped
  const quotaNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'resource-quota');
  assert.ok(quotaNode);
  clickEl(quotaNode);
  assert.ok(cardBody.querySelector('[data-testid="ontology-graph-node-card"]'), 'floating card opens on Claude 주간');

  const searchInput = cardBody.querySelector('[data-testid="ontology-human-search"]');
  searchInput.value = '배포';
  searchInput.dispatchEvent({ type: 'input', target: searchInput });

  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-node-card"]'), null, 'stale unrelated Claude 주간 floating card closes automatically when search excludes it');
  const svgAfterSearch = cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  const vbParts = String(svgAfterSearch.getAttribute('viewBox') || '').split(/\s+/).map(Number);
  const camAfterSearch = cardBody.querySelector('.egd-ontology-v2-camera');
  const panY = Number(camAfterSearch.dataset.panY);
  const machineEl = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'resource-machine');
  const mMatch = String(machineEl.getAttribute('transform') || '').match(/translate\(([-\d.]+)\s+([-\d.]+)\)/);
  assert.ok(mMatch, 'machine node has transform coordinates');
  const machineScreenY = Number(mMatch[2]) + panY;
  assert.ok(machineScreenY - 13 >= vbParts[1], `clamped search pan keeps top live machine node inside SVG top edge (machineTop=${(machineScreenY - 13).toFixed(1)}, vbTop=${vbParts[1]})`);

  // Fix 5b: While searching '배포', click non-matching node 오리온-QA -> click [주제로 묶기] -> resolves 'orion-qa' (NOT 'deploy-rule')!
  const orionNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'orion-qa');
  assert.ok(orionNode);
  clickEl(orionNode);
  const promoteBtn = cardBody.querySelector('[data-testid="ontology-graph-promote-frame"]');
  assert.ok(promoteBtn);
  clickEl(promoteBtn);
  assert.equal(promotedDetails.length, 1);
  assert.equal(promotedDetails[0].subjectId, 'orion-qa', '주제로 묶기 promotes selectedNode.subjectId even during active search');

  // Clear search for satellite Escape test
  const searchClear = cardBody.querySelector('[data-testid="ontology-human-search"]');
  searchClear.value = '';
  searchClear.dispatchEvent({ type: 'input', target: searchClear });

  // Fix 5c: Click satellite fact node (sets both graphCardOpen & humanSelectedKey) -> FIRST Escape closes card & clears humanSelectedKey
  const satNode = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeKind === 'fact');
  assert.ok(satNode, 'satellite fact node renders around focused hub');
  clickEl(satNode);
  assert.ok(cardBody.querySelector('[data-testid="ontology-graph-node-card"]'), 'satellite click opens floating card');
  const humanRoot = cardBody.querySelector('[data-testid="ontology-human-map"]');
  humanRoot.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-node-card"]'), null, 'single Escape press closes satellite floating card');
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.provenanceOpen, 'false', 'single Escape clears humanSelectedKey too');

  // Fix 5d: Compact / Side-Dock narrow card places floating card cleanly above zoom controls
  const { fakeDoc: docC, cardEl: cardC, cardBody: bodyC, identitySlot: idC, el: elC } = makeFakeDomHarness({ width: 420, height: 520 });
  cardC.classList.add('egd-side-dock-card');
  globalThis.document = docC;
  const zoneC = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 3,
    el: elC,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 3,
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 420, height: 520 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-compact-card' }),
    spawnDeskWindowShell: () => ({
      root: cardC,
      slots: { identity: idC, content: bodyC },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: elC,
    syncOntologyPresentationState() {},
  });
  zoneC.spawnOntologyMapCard();
  await settled(8);
  const compactNode = bodyC.querySelectorAll('[data-testid="ontology-graph-node"]').find((n) => n.dataset.nodeId === 'orion-qa');
  assert.ok(compactNode);
  clickEl(compactNode);
  const compactCard = bodyC.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.ok(compactCard);
  assert.equal(compactCard.style.bottom, '56px', 'compact floating card clears bottom zoom controls bar');
  assert.equal(compactCard.style.maxHeight, 'calc(100% - 104px)');
  assert.equal(compactCard.style.overflowY, 'hidden');
  assert.equal(compactCard.querySelector('[data-testid="ontology-graph-node-card-scroll"]').style.overflowY, 'auto');
});

test('Responsive polish: 680px-820px Ontology header wraps into 2 tidy rows (>=840px nowrap) and 450px/420px-tall Visual Graph keeps bottom label breathing margin inside viewBox', async (t) => {
  const denseGraph = makeNineSubjectDenseGraph();
  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 19, memUsedRatio: 0.72, diskFreeGb: 200, batteryPct: 86 },
    quotas: [
      { engineId: 'claude', label: 'Claude 주간', usedRatio: 0.25, perishable: true, resetsAtMs: nowMs + 12 * 60 * 60 * 1000 },
      { engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.4, perishable: true, resetsAtMs: nowMs + 30 * 60 * 60 * 1000 },
    ],
  });
  const projectedRes = projectResourceNodesIntoOntologyGraph(denseGraph, liveResourceNodes);

  // 1. Model-level viewBox bottom margin guarantee at 450px-tall (graphH=354) and 420px-tall (graphH=324) cards
  for (const dims of [
    { name: '880x450 card (graphH=354)', width: 848, height: 354 },
    { name: '880x420 card (graphH=324)', width: 848, height: 324 },
    { name: '680x420 card (graphH=324)', width: 648, height: 324 },
  ]) {
    const gvm = MapV2.buildOntologyVisualGraphModel(denseGraph, {
      resourceGraph: projectedRes,
      focusedSubjectId: 'company-server',
      selectedNodeId: 'company-server',
      width: dims.width,
      height: dims.height,
    });
    const vb = gvm.viewBox;
    const vbBottom = vb.y + vb.height;
    let lowestLabelBottom = -Infinity;
    let lowestNodeName = '';
    for (const n of gvm.nodes) {
      const fontSize = n.kind === 'subject' ? 12.5 : (n.isLiveResource ? 11 : 10);
      const ly = Number.isFinite(n.labelDy) ? n.labelDy : (n.radius + (n.kind === 'subject' ? 15 : (n.isLiveResource ? 16 : 14)));
      const labelBottomPad = (n.isLiveResource && n.subLabel) ? 29 : Math.ceil(fontSize * 0.72);
      const nodeLabelBottom = Math.max(n.y + n.radius + 8, n.y + ly + labelBottomPad);
      if (nodeLabelBottom > lowestLabelBottom) {
        lowestLabelBottom = nodeLabelBottom;
        lowestNodeName = n.label;
      }
    }
    const bottomMargin = vbBottom - lowestLabelBottom;
    assert.ok(
      bottomMargin >= 48,
      `${dims.name}: lowest node (${lowestNodeName}) keeps >=48px breathing margin above viewBox bottom (got ${bottomMargin.toFixed(1)}px)`,
    );
  }

  // 2. DOM-level header wrapping at 680px & 820px vs single-row nowrap at 840px, plus 450px/420px SVG framing
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.fetch = async (urlStr) => {
    const u = String(urlStr);
    if (u.endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    if (u.includes('includeResources=1')) return okJson(projectedRes);
    return okJson(denseGraph);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  const mountAtSize = async (width, height, seq) => {
    const harness = makeFakeDomHarness({ width, height });
    globalThis.document = harness.fakeDoc;
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => seq,
      el: harness.el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        designOn: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => seq,
      resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width, height }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: `ontology-map-resp-${width}x${height}` }),
      spawnDeskWindowShell: () => ({
        root: harness.cardEl,
        slots: { identity: harness.identitySlot, content: harness.cardBody },
        onResize() {},
        registerCleanup: (fn) => cleanups.push(fn),
      }),
      svgEl: harness.el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await settled(8);
    return harness;
  };

  // 680x450 narrow non-compact canvas card: bar wraps cleanly into 2 rows + short graph wrap + meet aspect ratio
  const h680 = await mountAtSize(680, 450, 10);
  const bar680 = h680.cardBody.querySelector('[data-testid="ontology-human-bar"]');
  const topics680 = h680.cardBody.querySelector('[data-testid="ontology-human-topics"]');
  const actions680 = h680.cardBody.querySelector('[data-testid="ontology-human-bar-actions"]');
  const wrap680 = h680.cardBody.querySelector('[data-testid="ontology-visual-graph"]');
  const svg680 = h680.cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]');
  assert.equal(bar680.dataset.barWrap, 'true', '680px card sets data-bar-wrap=true');
  assert.equal(bar680.style.flexWrap, 'wrap', '680px header wraps into 2 tidy rows instead of clipping');
  assert.equal(topics680.style.flex, '1 1 calc(100% - 240px)', '680px topic strip takes full remaining width on row 1');
  assert.equal(topics680.style.overflowX, 'auto');
  assert.equal(actions680.style.marginLeft, 'auto', 'row 2 action group aligns cleanly right');
  assert.equal(wrap680.style.minHeight, '240px', 'short 450px card graph wrap does not force 420px overflow');
  assert.equal(svg680.getAttribute('preserveAspectRatio'), 'xMidYMid meet');
  const vb680 = String(svg680.getAttribute('viewBox') || '').split(/\s+/).map(Number);
  assert.equal(vb680.length, 4);
  const renderedNodes680 = h680.cardBody.querySelectorAll('[data-testid="ontology-graph-node"]');
  let maxRenderedY680 = -Infinity;
  for (const gNode of renderedNodes680) {
    const m = String(gNode.getAttribute('transform') || '').match(/translate\(([-\d.]+)\s+([-\d.]+)\)/);
    assert.ok(m, 'rendered graph node has numeric translate');
    const ny = Number(m[2]);
    if (ny > maxRenderedY680) maxRenderedY680 = ny;
  }
  assert.ok(
    (vb680[1] + vb680[3]) - maxRenderedY680 >= 72,
    `680x450 SVG viewBox bottom (${(vb680[1] + vb680[3]).toFixed(1)}) clears bottom-most node center (${maxRenderedY680.toFixed(1)}) for radius + Korean label + breathing room`,
  );

  // 820x420 still wraps cleanly
  const h820 = await mountAtSize(820, 420, 11);
  const bar820 = h820.cardBody.querySelector('[data-testid="ontology-human-bar"]');
  assert.equal(bar820.dataset.barWrap, 'true', '820px card (<840px) still wraps cleanly');
  assert.equal(bar820.style.flexWrap, 'wrap');

  // 840x560 switches back to single-row nowrap
  const h840 = await mountAtSize(840, 560, 12);
  const bar840 = h840.cardBody.querySelector('[data-testid="ontology-human-bar"]');
  const topics840 = h840.cardBody.querySelector('[data-testid="ontology-human-topics"]');
  assert.equal(bar840.dataset.barWrap, 'false', '840px card keeps single-row nowrap');
  assert.equal(bar840.style.flexWrap, 'nowrap');
  assert.equal(topics840.style.flex, '1 1 140px');
});

test('Sim 6 polish: auto-fit viewBox padTop clears SVG top edge and floating legend pill for top-most node circle at 680x450 and 680x420', () => {
  const nowMs = Date.now();
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 20, memUsedRatio: 0.78, diskFreeGb: 200, batteryPct: 86 },
    quotas: [
      { engineId: 'codex-day', label: 'Codex 일간', usedRatio: 0.2, perishable: true, resetsAtMs: nowMs + 6 * 3600000 },
      { engineId: 'claude', label: 'Claude 주간', usedRatio: 0.25, perishable: true, resetsAtMs: nowMs + 14 * 3600000 },
      { engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.4, perishable: true, resetsAtMs: nowMs + 140 * 3600000 },
    ],
  });

  // Both the 5-subject + 4-live-resource Sim 6 constellation and the 9-subject dense constellation
  const fiveSubjectGraph = {
    nodes: [
      makeNode('company-server', '회사 서버', { layer: 'physical' }),
      makeNode('backup-store', '새벽 백업 저장소', { layer: 'virtual' }),
      makeNode('orion-qa', '오리온-QA', { layer: 'virtual' }),
      makeNode('deploy-rule', '배포 규칙', { layer: 'virtual' }),
      makeNode('billing-sys', '결제 시스템', { layer: 'virtual' }),
      makeFact('f-pg', 'company-server', 'uses', 'PostgreSQL 16'),
      makeFact('f-disk', 'company-server', 'has_part', 'Disk', { layer: 'physical' }),
      makeFact('f-ram', 'company-server', 'has_part', 'RAM', { layer: 'physical' }),
      makeFact('f-cpu', 'company-server', 'has_part', 'CPU', { layer: 'physical' }),
      makeFact('f-mac', 'company-server', 'runs_on', 'MacBook', { layer: 'physical' }),
      makeFact('f-pc', 'company-server', 'has_part', '컴퓨터', { layer: 'physical' }),
      makeFact('f-bak', 'backup-store', 'uses', 'S3'),
      makeFact('f-qa', 'orion-qa', 'uses', 'QA'),
      makeFact('f-ci', 'deploy-rule', 'uses', 'CI'),
      makeFact('f-pay', 'billing-sys', 'uses', 'PG'),
    ],
    edges: [
      { source: 'company-server', target: 'backup-store', kind: 'uses' },
      { source: 'company-server', target: 'orion-qa', kind: 'uses' },
      { source: 'company-server', target: 'deploy-rule', kind: 'uses' },
      { source: 'company-server', target: 'billing-sys', kind: 'uses' },
    ],
  };

  for (const [graphName, baseGraph] of [
    ['5-subject Sim 6 graph', fiveSubjectGraph],
    ['9-subject dense graph', makeNineSubjectDenseGraph()],
  ]) {
    const projectedRes = projectResourceNodesIntoOntologyGraph(baseGraph, liveResourceNodes);
    for (const dims of [
      { name: '680x450 card (svgH=302)', width: 648, height: 354, svgH: 302 },
      { name: '680x420 card (svgH=292)', width: 648, height: 324, svgH: 292 },
    ]) {
      const gvm = MapV2.buildOntologyVisualGraphModel(baseGraph, {
        resourceGraph: projectedRes,
        focusedSubjectId: 'company-server',
        selectedNodeId: 'company-server',
        width: dims.width,
        height: dims.height,
      });
      const vb = gvm.viewBox;
      let topCircleY = Infinity;
      let topNodeLabel = '';
      for (const n of gvm.nodes) {
        const circleTop = n.y - n.radius;
        if (circleTop < topCircleY) {
          topCircleY = circleTop;
          topNodeLabel = n.label;
        }
      }
      const vbTopClearance = topCircleY - vb.y;
      assert.ok(
        vbTopClearance >= 96,
        `${graphName} @ ${dims.name}: top-most node (${topNodeLabel}) keeps >=96 viewBox units above circle top (got ${vbTopClearance.toFixed(1)})`,
      );
      // Projected screen pixel distance from SVG top edge with preserveAspectRatio="xMidYMid meet"
      const scale = Math.min(dims.width / vb.width, dims.svgH / vb.height);
      const yOff = (dims.svgH - vb.height * scale) * 0.5;
      const screenCircleTopPx = yOff + vbTopClearance * scale;
      assert.ok(
        screenCircleTopPx >= 40,
        `${graphName} @ ${dims.name}: top-most node (${topNodeLabel}) circle clears floating top-left legend pill (~38px) in screen px (got ${screenCircleTopPx.toFixed(1)}px)`,
      );
    }
  }
});

test('Audit P1 #4: Visual Graph uses theme-aware tokens (zero hardcoded #10B981/#F59E0B/#38BDF8) and passes WCAG AA >= 4.5:1 in Light & Dark', async (t) => {
  const baseGraph = makeRichGraph();
  const liveResourceNodes = buildOntologyResourceNodes({
    cpuPercent: 13,
    memoryPercent: 73,
    quotas: [
      { id: 'codex-daily', label: 'Codex 일간', remainingPercent: 60, resetAt: '2026-12-11T00:00:00Z' },
      { id: 'claude-weekly', label: 'Claude 주간', remainingPercent: 42, resetAt: '2026-12-14T00:00:00Z' },
    ],
  }, { nowMs: Date.parse('2026-12-10T18:00:00Z') });
  const projectedRes = projectResourceNodesIntoOntologyGraph(baseGraph, liveResourceNodes);

  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920, height: 620 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    if (s.includes('includeResources=1')) return okJson(projectedRes);
    return okJson(baseGraph);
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
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-contrast' }),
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

  // 1. Live physical & quota sublabels use theme-aware CSS vars and readable opacity when unselected
  const machineSub = cardBody.querySelector('.egd-ontology-graph-node-sublabel-machine');
  const quotaSub = cardBody.querySelector('.egd-ontology-graph-node-sublabel-quota');
  assert.ok(machineSub, 'live machine sublabel has dedicated class');
  assert.ok(quotaSub, 'live quota sublabel has dedicated class');
  assert.match(machineSub.getAttribute('fill') || '', /var\(--egdv-onto-graph-machine-ink/, 'machine sublabel uses theme-aware token');
  assert.match(quotaSub.getAttribute('fill') || '', /var\(--egdv-onto-graph-quota-ink/, 'quota sublabel uses theme-aware token');
  assert.doesNotMatch(machineSub.getAttribute('fill') || '', /#10B981/i);
  assert.doesNotMatch(quotaSub.getAttribute('fill') || '', /#F59E0B/i);

  const domNodes = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]');
  const liveNodes = domNodes.filter((n) => n.dataset.liveResource === 'true');
  assert.ok(liveNodes.length >= 2, 'live resource nodes rendered');
  for (const ln of liveNodes) {
    const op = Number(ln.getAttribute('opacity'));
    assert.ok(op >= 0.9, `unselected live resource node keeps readable opacity >= 0.9 (got ${op})`);
  }

  // 2. Search match badge uses theme-aware CSS var (never hardcoded #38BDF8)
  const searchInput = cardBody.querySelector('[data-testid="ontology-human-search"]');
  searchInput.value = '오리온';
  searchInput.dispatchEvent({ type: 'input', target: searchInput });
  const searchBadge = cardBody.querySelector('[data-testid="ontology-graph-search-summary"]');
  assert.ok(searchBadge, 'search match badge rendered');
  assert.equal(searchBadge.dataset.hasMatches, 'true');
  assert.ok(searchBadge.classList.contains('egd-ontology-graph-search-badge-match'));
  assert.match(String(searchBadge.style.color || ''), /var\(--egdv-onto-graph-search-ink/, 'search badge uses theme-aware token');
  assert.doesNotMatch(String(searchBadge.style.color || ''), /#38BDF8/i);

  // 3. Static token resolution: WCAG AA >= 4.5:1 in BOTH Light and Dark schemes (including at 0.9 live-resource opacity)
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const rules = readCssRules(css);
  for (const scheme of ['light', 'dark']) {
    const props = { ...readRootProperties(css, { scheme }) };
    for (const rule of rules) {
      if (rule.media.length === 0 && rule.selectors.includes(':root.egd-design-virtual')) {
        for (const [k, v] of rule.declarations) {
          if (k.startsWith('--')) props[k] = v;
        }
      }
    }
    const surface = resolveColor('var(--egd-surface)', props);
    const elevated = resolveColor('var(--egd-surface-elevated)', props);
    const onSurface = resolveColor('var(--egdv-onto-on-surface)', props);
    const machineInk = resolveColor('var(--egdv-onto-graph-machine-ink)', props);
    const quotaInk = resolveColor('var(--egdv-onto-graph-quota-ink)', props);
    const searchInk = resolveColor('var(--egdv-onto-graph-search-ink)', props);

    for (const [bgName, bg] of [['surface', surface], ['elevated', elevated]]) {
      assert.ok(contrastRatio(onSurface, bg) >= 4.5, `${scheme} label on ${bgName} >= 4.5`);
      assert.ok(contrastRatio(machineInk, bg) >= 4.5, `${scheme} machine sublabel on ${bgName} >= 4.5`);
      assert.ok(contrastRatio(quotaInk, bg) >= 4.5, `${scheme} quota sublabel on ${bgName} >= 4.5`);
      assert.ok(contrastRatio(searchInk, bg) >= 4.5, `${scheme} search badge on ${bgName} >= 4.5`);
      assert.ok(
        contrastRatio(compositeOver({ ...machineInk, a: 0.9 }, bg), bg) >= 4.5,
        `${scheme} machine sublabel @0.9 on ${bgName} >= 4.5`,
      );
      assert.ok(
        contrastRatio(compositeOver({ ...quotaInk, a: 0.9 }, bg), bg) >= 4.5,
        `${scheme} quota sublabel @0.9 on ${bgName} >= 4.5`,
      );
    }
  }
});

test('Headless Gecko proof: @namespace-safe SVG rules meet WCAG AA >= 4.5:1 in Light & Dark and Dark Browser card seals bottom seam', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'onto-graph-contrast-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const results = await gecko.eval(`(() => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);

    const root = document.documentElement;
    root.classList.add('egd-design-virtual');
    root.setAttribute('data-egd-motion', 'reduce');

    const NS_SVG = 'http://www.w3.org/2000/svg';
    const card = document.createElement('div');
    card.className = 'egd-canvas-card egd-ontology-card';
    card.dataset.ontologyHumanMap = 'true';
    const wrap = document.createElement('section');
    wrap.className = 'egd-ontology-visual-graph egd-ontology-graph-canvas';
    wrap.style.background = 'var(--egd-surface-elevated)';
    const svg = document.createElementNS(NS_SVG, 'svg');
    svg.setAttribute('class', 'egd-ontology-svg egd-ontology-v2-svg');
    svg.setAttribute('width', '320');
    svg.setAttribute('height', '160');
    svg.setAttribute('viewBox', '0 0 320 160');
    const gM = document.createElementNS(NS_SVG, 'g');
    gM.setAttribute('class', 'egd-ontology-graph-node egd-ontology-graph-node-resource-machine');
    gM.setAttribute('transform', 'translate(160 40)');
    gM.setAttribute('opacity', '0.9');
    const dotM = document.createElementNS(NS_SVG, 'circle');
    dotM.setAttribute('class', 'egd-ontology-graph-node-dot');
    dotM.setAttribute('r', '14');
    const lblM = document.createElementNS(NS_SVG, 'text');
    lblM.setAttribute('class', 'egd-ontology-graph-node-label');
    lblM.setAttribute('x', '0');
    lblM.setAttribute('y', '30');
    lblM.setAttribute('text-anchor', 'middle');
    lblM.setAttribute('font-size', '11');
    lblM.setAttribute('font-weight', '600');
    lblM.textContent = '로컬 컴퓨터';
    const subM = document.createElementNS(NS_SVG, 'text');
    subM.setAttribute('class', 'egd-ontology-graph-node-sublabel egd-ontology-graph-node-sublabel-machine');
    subM.setAttribute('x', '0');
    subM.setAttribute('y', '48');
    subM.setAttribute('text-anchor', 'middle');
    subM.setAttribute('font-size', '9.5');
    subM.setAttribute('font-weight', '600');
    subM.textContent = 'CPU 13% · RAM 73%';
    gM.append(dotM, lblM, subM);

    const gQ = document.createElementNS(NS_SVG, 'g');
    gQ.setAttribute('class', 'egd-ontology-graph-node egd-ontology-graph-node-resource-quota');
    gQ.setAttribute('opacity', '0.9');
    const dotQ = document.createElementNS(NS_SVG, 'circle');
    dotQ.setAttribute('class', 'egd-ontology-graph-node-dot');
    const subQ = document.createElementNS(NS_SVG, 'text');
    subQ.setAttribute('class', 'egd-ontology-graph-node-sublabel egd-ontology-graph-node-sublabel-quota');
    subQ.textContent = '6일 13시간 후 초기화';
    gQ.append(dotQ, subQ);

    const haloS = document.createElementNS(NS_SVG, 'circle');
    haloS.setAttribute('class', 'egd-ontology-graph-node-halo egd-ontology-graph-node-halo-search');

    svg.append(gM, gQ, haloS);
    const meta = document.createElement('div');
    meta.className = 'egd-ontology-graph-meta';
    meta.style.background = 'var(--egd-surface-elevated)';
    const badge = document.createElement('span');
    badge.className = 'egd-ontology-graph-search-badge egd-ontology-graph-search-badge-match';
    badge.dataset.hasMatches = 'true';
    badge.textContent = '검색 일치 1';
    meta.append(badge);
    wrap.append(svg, meta);
    const humanRoot = document.createElement('div');
    humanRoot.className = 'egd-ontology-human';
    const topicsBar = document.createElement('div');
    topicsBar.className = 'egd-ontology-human-topics';
    humanRoot.append(topicsBar, wrap);
    card.append(humanRoot);

    const bCard = document.createElement('div');
    bCard.className = 'egd-canvas-card egd-browser-card';
    bCard.style.width = '360px';
    bCard.style.height = '240px';
    bCard.style.display = 'flex';
    bCard.style.flexDirection = 'column';
    const bBody = document.createElement('div');
    bBody.className = 'egd-card-body egd-desk-window-body';
    bBody.style.position = 'relative';
    bBody.style.flex = '1';
    bCard.append(bBody);

    document.body.append(card, bCard);

    const out = {};
    for (const theme of ['light', 'dark']) {
      root.setAttribute('data-egd-theme', theme);
      root.style.setProperty('--egd-camera-zoom', '0.55');
      const csWrap = getComputedStyle(wrap);
      const csMeta = getComputedStyle(meta);
      const csLbl = getComputedStyle(lblM);
      const csSubM = getComputedStyle(subM);
      const csSubQ = getComputedStyle(subQ);
      const csDotM = getComputedStyle(dotM);
      const csDotQ = getComputedStyle(dotQ);
      const csHaloS = getComputedStyle(haloS);
      const csBadge = getComputedStyle(badge);
      const csBody = getComputedStyle(bBody);
      const csAfter = getComputedStyle(bBody, '::after');
      const csTopics = getComputedStyle(topicsBar);
      out[theme] = {
        wrapBg: csWrap.backgroundColor,
        metaBg: csMeta.backgroundColor,
        labelFill: csLbl.fill,
        machineSubFill: csSubM.fill,
        quotaSubFill: csSubQ.fill,
        machineDotFill: csDotM.fill,
        quotaDotFill: csDotQ.fill,
        searchHaloStroke: csHaloS.stroke,
        searchBadgeColor: csBadge.color,
        topicsPadEnd: csTopics.paddingInlineEnd,
        topicsMaskImage: csTopics.maskImage,
        browserBodyBg: csBody.backgroundColor,
        browserAfterContent: csAfter.content,
        browserAfterBg: csAfter.backgroundColor,
        browserAfterHeight: csAfter.height,
        browserAfterBottom: csAfter.bottom,
        browserAfterPointerEvents: csAfter.pointerEvents,
        machineLabelSubRectGapPx: subM.getBoundingClientRect().top - lblM.getBoundingClientRect().bottom,
      };
    }
    return out;
  })()`);

  const parseGeckoColor = (str) => {
    const parsed = parseColor(str);
    if (parsed) return parsed;
    const m = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/i.exec(String(str || '').trim());
    if (!m) return null;
    return {
      r: Number(m[1]) * 255,
      g: Number(m[2]) * 255,
      b: Number(m[3]) * 255,
      a: m[4] != null ? Number(m[4]) : 1,
    };
  };

  for (const theme of ['light', 'dark']) {
    const r = results[theme];
    const wrapBg = parseGeckoColor(r.wrapBg);
    const metaBg = parseGeckoColor(r.metaBg);
    const labelFg = parseGeckoColor(r.labelFill);
    const machineFg = parseGeckoColor(r.machineSubFill);
    const quotaFg = parseGeckoColor(r.quotaSubFill);
    const searchFg = parseGeckoColor(r.searchBadgeColor);
    const machineDot = parseGeckoColor(r.machineDotFill);
    const quotaDot = parseGeckoColor(r.quotaDotFill);

    assert.ok(wrapBg && labelFg && machineFg && quotaFg && searchFg, `${theme}: Gecko computed colors parsed`);
    assert.ok(contrastRatio(labelFg, wrapBg) >= 4.5, `${theme} Gecko label contrast=${contrastRatio(labelFg, wrapBg)}`);
    assert.ok(contrastRatio(machineFg, wrapBg) >= 4.5, `${theme} Gecko machine sublabel contrast=${contrastRatio(machineFg, wrapBg)}`);
    assert.ok(contrastRatio(quotaFg, wrapBg) >= 4.5, `${theme} Gecko quota sublabel contrast=${contrastRatio(quotaFg, wrapBg)}`);
    assert.ok(contrastRatio(searchFg, metaBg) >= 4.5, `${theme} Gecko search badge contrast=${contrastRatio(searchFg, metaBg)}`);
    assert.ok(
      contrastRatio(compositeOver({ ...machineFg, a: 0.9 }, wrapBg), wrapBg) >= 4.5,
      `${theme} Gecko machine sublabel @0.9 contrast=${contrastRatio(compositeOver({ ...machineFg, a: 0.9 }, wrapBg), wrapBg)}`,
    );
    assert.ok(
      contrastRatio(compositeOver({ ...quotaFg, a: 0.9 }, wrapBg), wrapBg) >= 4.5,
      `${theme} Gecko quota sublabel @0.9 contrast=${contrastRatio(compositeOver({ ...quotaFg, a: 0.9 }, wrapBg), wrapBg)}`,
    );
    assert.ok(contrastRatio(machineDot, wrapBg) >= 3.0, `${theme} Gecko machine dot >= 3.0 UI contrast`);
    assert.ok(contrastRatio(quotaDot, wrapBg) >= 3.0, `${theme} Gecko quota dot >= 3.0 UI contrast`);
    assert.equal(r.topicsPadEnd, '22px', `${theme} Gecko ontology topics padding-inline-end`);
    assert.match(String(r.topicsMaskImage || ''), /^linear-gradient\(to right,/, `${theme} Gecko ontology topics right-edge fade mask-image`);
  }

  // Token-driven Browser card 1px bottom seam guard blends with --egd-surface-elevated in both Light & Dark modes (zero scheme selectors)
  for (const theme of ['light', 'dark']) {
    const r = results[theme];
    assert.equal(r.browserAfterContent, '""', `${theme} mode activates token-driven bottom hairline seam guard`);
    assert.equal(r.browserAfterBg, r.browserBodyBg, `${theme} seam guard matches --egd-surface-elevated exactly`);
    assert.equal(r.browserAfterBottom, '0px');
    assert.equal(r.browserAfterPointerEvents, 'none');
    assert.ok(parseFloat(r.browserAfterHeight) >= 3.0, `${theme} seam guard scales at 55% zoom (got ${r.browserAfterHeight})`);
    assert.ok(
      r.machineLabelSubRectGapPx > 0,
      `${theme} Gecko getBoundingClientRect vertical gap between 로컬 컴퓨터 and CPU/RAM > 0 (got ${r.machineLabelSubRectGapPx.toFixed(2)}px)`,
    );
  }
});

test('Sim 9 micro-polish: live resource SVG labels keep subLabelY - labelY >= 14 and clear 680x450 / 680x420 viewBox bottom cleanly', async (t) => {
  const baseGraph = makeRichGraph();
  const nowMs = Date.parse('2026-12-10T18:00:00Z');
  const liveResourceNodes = buildOntologyResourceNodes({
    nowMs,
    telemetry: { cpuPct: 17, memUsedRatio: 0.74, diskFreeGb: 180, batteryPct: 89 },
    quotas: [
      { engineId: 'codex-day', label: 'Codex 일간', usedRatio: 0.2, perishable: true, resetsAtMs: nowMs + 5 * 3600000 },
      { engineId: 'claude', label: 'Claude 주간', usedRatio: 0.3, perishable: true, resetsAtMs: nowMs + 14 * 3600000 },
      { engineId: 'codex', label: 'Codex 주간 한도', usedRatio: 0.4, perishable: true, resetsAtMs: nowMs + 108 * 3600000 },
    ],
  });
  const projectedRes = projectResourceNodesIntoOntologyGraph(baseGraph, liveResourceNodes);

  // 1. Rendered SVG <text> baselines: every live resource node guarantees subLabelY - labelY >= 14
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 920, height: 620 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) {
      return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    if (s.includes('includeResources=1')) return okJson(projectedRes);
    return okJson(baseGraph);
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
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-sim9-micro' }),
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

  const liveDomNodes = cardBody
    .querySelectorAll('[data-testid="ontology-graph-node"]')
    .filter((n) => n.dataset.liveResource === 'true');
  assert.ok(liveDomNodes.length >= 4, `expected machine + 3 quota nodes, got ${liveDomNodes.length}`);
  for (const gNode of liveDomNodes) {
    const dot = gNode.querySelector('.egd-ontology-graph-node-dot');
    const label = gNode.querySelector('.egd-ontology-graph-node-label');
    const subLabel = gNode.querySelector('.egd-ontology-graph-node-sublabel');
    assert.ok(dot && label && subLabel, `node ${gNode.dataset.nodeId} renders dot, label, and sublabel`);
    const r = Number(dot.getAttribute('r'));
    const labelY = Number(label.getAttribute('y'));
    const subLabelY = Number(subLabel.getAttribute('y'));
    assert.ok(
      labelY >= r + 15,
      `${gNode.dataset.nodeId}: primary label baseline (${labelY}) clears circle+halo (r=${r})`,
    );
    assert.ok(
      subLabelY - labelY >= 18,
      `${gNode.dataset.nodeId}: subLabelY (${subLabelY}) - labelY (${labelY}) >= 18 for strict Gecko Hangul rect clearance`,
    );
  }

  // 2. Bottom-most live resource node clears SVG viewBox bottom cleanly at 680x450 and 680x420
  for (const dims of [
    { name: '680x450', width: 648, height: 354 },
    { name: '680x420', width: 648, height: 324 },
  ]) {
    const gvm = MapV2.buildOntologyVisualGraphModel(baseGraph, {
      resourceGraph: projectedRes,
      focusedSubjectId: 'company-server',
      selectedNodeId: 'company-server',
      width: dims.width,
      height: dims.height,
    });
    const vbBottom = gvm.viewBox.y + gvm.viewBox.height;
    for (const n of gvm.nodes) {
      if (!n.isLiveResource || !n.subLabel) continue;
      const subLabelDescenderY = n.y + n.radius + 16 + 18 + 4;
      assert.ok(
        vbBottom - subLabelDescenderY >= 50,
        `${dims.name}: live resource ${n.label} sublabel bottom (${subLabelDescenderY.toFixed(1)}) clears viewBox bottom (${vbBottom.toFixed(1)})`,
      );
    }
  }
});

test('Sim 16 Fix 1: Entity Frame "기억" jump (inspectOntologySubjectFromEntityFrame) syncs active Visual Graph node without clobbering list/timeline modes', async (t) => {
  const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');
  const predStart = surfaceJs.indexOf('  function isOntologyVisualGraphView(');
  const inspectStart = surfaceJs.indexOf('  function inspectOntologySubjectFromEntityFrame(');
  const inspectEnd = surfaceJs.indexOf('\n  const promotedEntityFrameDetails =', inspectStart);
  assert.ok(predStart > 0 && inspectStart > predStart && inspectEnd > inspectStart, 'inspectOntologySubjectFromEntityFrame block present');
  const inspectBlock = surfaceJs.slice(predStart, inspectEnd);

  const baseGraph = makeRichGraph();

  const { el, fakeDoc, cardEl, cardBody, identitySlot } = makeFakeDomHarness({ width: 920, height: 620 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    return okJson(baseGraph);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });

  let spawnedCard = null;
  const zoneFresh = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => spawnedCard,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-sim16-fix1' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  spawnedCard = zoneFresh.spawnOntologyMapCard({ subjectId: 'company-server' });
  await settled(10);

  // Sanity: Visual Graph initially selects company-server
  const initialNodes = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]');
  const initServer = initialNodes.find((n) => n.dataset.nodeId === 'company-server');
  const initOrion = initialNodes.find((n) => n.dataset.nodeId === 'orion-qa');
  assert.equal(initServer?.dataset.selected, 'true', 'initial graph selection is company-server');
  assert.notEqual(initOrion?.dataset.selected, 'true', 'orion-qa starts unselected');

  const inspectOntologySubjectFromEntityFrame = new Function(
    'document', 'spawnOntologyMapCard', 'openOntologyCardSnapshot', 'revealOpenOntologyCard',
    'sideDockInstance', 'transitionFocusForTargetCard',
    `${inspectBlock}\nreturn inspectOntologySubjectFromEntityFrame;`,
  )(
    { querySelectorAll: () => [spawnedCard] },
    (init) => zoneFresh.spawnOntologyMapCard(init),
    () => new Set([spawnedCard]),
    () => {},
    null,
    () => {},
  );

  // 1. Clicking "기억" on an Entity Frame while ontology card is open in Visual Graph view syncs graphSelectedNodeId
  inspectOntologySubjectFromEntityFrame({ subjectId: 'orion-qa', label: '오리온-QA' });
  assert.equal(spawnedCard._ontologyState._mapV2.humanSubjectId, 'orion-qa');
  assert.equal(spawnedCard._ontologyState._mapV2.graphSelectedNodeId, 'orion-qa');

  const afterNodes = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]');
  const afterServer = afterNodes.find((n) => n.dataset.nodeId === 'company-server');
  const afterOrion = afterNodes.find((n) => n.dataset.nodeId === 'orion-qa');
  assert.equal(afterOrion?.dataset.selected, 'true', 'Visual Graph immediately highlights/selects orion-qa');
  assert.notEqual(afterServer?.dataset.selected, 'true', 'previous company-server selection clears');

  // 2. When ontology card is in list-only mode, graphSelectedNodeId stays untouched
  spawnedCard._ontologyState._mapV2.viewMode = 'list';
  spawnedCard._ontologyState._mapV2.graphSelectedNodeId = 'orion-qa';
  inspectOntologySubjectFromEntityFrame({ subjectId: 'company-server', label: '회사 서버' }, '', { render: false });
  assert.equal(spawnedCard._ontologyState._mapV2.humanSubjectId, 'company-server');
  assert.equal(spawnedCard._ontologyState._mapV2.graphSelectedNodeId, 'orion-qa', 'list mode preserves graphSelectedNodeId');

  // 3. When ontology card is in humanResourceTimeline mode, graphSelectedNodeId stays untouched
  spawnedCard._ontologyState._mapV2.viewMode = 'timeline';
  spawnedCard._ontologyState._mapV2.humanResourceTimeline = true;
  spawnedCard._ontologyState._mapV2.graphSelectedNodeId = 'orion-qa';
  inspectOntologySubjectFromEntityFrame({ subjectId: 'company-server', label: '회사 서버' }, '', { render: false });
  assert.equal(spawnedCard._ontologyState._mapV2.humanSubjectId, 'company-server');
  assert.equal(spawnedCard._ontologyState._mapV2.graphSelectedNodeId, 'orion-qa', 'timeline mode preserves graphSelectedNodeId');
});

test('Sim 16 Fix 2: notifyResourceUtilizationChanged redraws side-by-side Visual Graph immediately on quota add/delete with monotonic graphResourceGen', async (t) => {
  const surfaceJs = fs.readFileSync(path.join(APP_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');
  const predStart = surfaceJs.indexOf('  function isOntologyVisualGraphView(');
  const predEnd = surfaceJs.indexOf('\n  function inspectOntologySubjectFromEntityFrame(', predStart);
  assert.ok(predStart > 0 && predEnd > predStart, 'isOntologyVisualGraphView block present');
  const predBlock = surfaceJs.slice(predStart, predEnd);
  const notifyStart = surfaceJs.indexOf('  async function notifyResourceUtilizationChanged() {');
  const notifyEnd = surfaceJs.indexOf('\n  // EGD-RESOURCE-UTILIZATION-INSIGHT-END', notifyStart);
  assert.ok(notifyStart > 0 && notifyEnd > notifyStart, 'notifyResourceUtilizationChanged block present');
  const notifyBlock = `${predBlock}\n${surfaceJs.slice(notifyStart, notifyEnd)}`;

  const nowMs = Date.parse('2026-12-10T18:00:00Z');
  const baseGraph = makeRichGraph();
  const telemetry = { cpuPct: 17, memUsedRatio: 0.74, diskFreeGb: 180, batteryPct: 89 };
  const buildProjection = (quotas) => buildOntologyResourceNodes({ telemetry, quotas, nowMs });

  let activeQuotas = [];
  let failResourceUtil = false;
  let includeResFetchCount = 0;

  const { el, fakeDoc, cardEl, cardBody, identitySlot } = makeFakeDomHarness({ width: 920, height: 620 });
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanups = [];
  globalThis.document = fakeDoc;
  globalThis.fetch = async (url) => {
    const s = String(url);
    if (s.endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    if (s.includes('/v1/resource-utilization')) {
      if (failResourceUtil) return { ok: false, status: 503, async json() { return { ok: false }; } };
      const proj = buildProjection(activeQuotas);
      return okJson({
        ok: true,
        ontologyResourceNodes: proj.nodes,
        ontologyResourceFacts: proj.facts,
      });
    }
    if (s.includes('includeResources=1')) {
      includeResFetchCount += 1;
      const proj = buildProjection(activeQuotas);
      return okJson(projectResourceNodesIntoOntologyGraph(baseGraph, proj));
    }
    return okJson(baseGraph);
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
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => true,
      worldLoopOn: () => true,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 920, height: 620 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map-sim16-fix2' }),
    spawnDeskWindowShell: () => ({
      root: cardEl,
      slots: { identity: identitySlot, content: cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
    svgEl: el,
    syncOntologyPresentationState() {},
  });

  const ontoCard = zone.spawnOntologyMapCard();
  await settled(10);

  const liveNodeIds = () => cardBody
    .querySelectorAll('[data-testid="ontology-graph-node"]')
    .filter((n) => n.dataset.liveResource === 'true')
    .map((n) => n.dataset.nodeId);

  const liveQuotaNodes = () => cardBody
    .querySelectorAll('[data-testid="ontology-graph-node"]')
    .filter((n) => n.dataset.nodeKind === 'resource-quota');

  assert.ok(
    cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-machine'),
    'initial graph shows local machine',
  );
  assert.equal(liveQuotaNodes().length, 0, 'initial graph has no quota nodes');

  const dispatchedEvents = [];
  const notifyResourceUtilizationChanged = new Function(
    'resourceUtilizationState', 'document', 'syncResourceUtilizationPopoverInsight',
    'fetch', 'resolveResourceUtilizationUrl', 'window', 'CustomEvent',
    `${notifyBlock}\nreturn notifyResourceUtilizationChanged;`,
  )(
    { fetchedAt: 0, inFlight: null, payload: null },
    {
      getElementById: () => null,
      querySelectorAll: (sel) => (sel === '.egd-ontology-card' ? [ontoCard] : []),
    },
    async () => null,
    globalThis.fetch,
    (p) => `http://127.0.0.1:39218${p}`,
    { dispatchEvent: (ev) => dispatchedEvents.push(ev) },
    function FakeCustomEvent(type, init) { this.type = type; this.detail = init?.detail; },
  );

  // 1. Quota ADD in Settings [계정] -> immediate side-by-side Visual Graph redraw adds amber quota node
  const v2 = ontoCard._ontologyState._mapV2;
  const genBeforeAdd = v2.graphResourceGen || 0;
  v2.graphResourceLoading = true; // simulate stale in-flight enrichment
  activeQuotas = [{
    engineId: 'codex-weekly',
    label: 'Codex 주간 한도',
    usedRatio: 0.4,
    perishable: true,
    resetsAtMs: nowMs + 108 * 3600000,
  }];
  await notifyResourceUtilizationChanged();
  assert.ok(v2.graphResourceGen > genBeforeAdd, 'graphResourceGen advances monotonically on quota add');
  assert.equal(v2.graphResourceLoading, false, 'stale graphResourceLoading flag cleared');
  assert.equal(liveQuotaNodes().length, 1, 'amber quota node appears immediately in Visual Graph on add');
  const addedQuotaId = liveQuotaNodes()[0].dataset.nodeId;
  assert.ok(liveNodeIds().includes(addedQuotaId));
  await settled(10);
  assert.equal(liveQuotaNodes().length, 1, 'amber quota node remains after background enrich settles');

  // 2. Quota DELETE in Settings [계정] -> immediate side-by-side Visual Graph redraw removes amber quota node
  const genBeforeDelete = v2.graphResourceGen;
  activeQuotas = [];
  await notifyResourceUtilizationChanged();
  assert.ok(v2.graphResourceGen > genBeforeDelete, 'graphResourceGen advances monotonically on quota delete');
  assert.equal(v2.graphResourceLoading, false, 'graphResourceLoading cleared on delete');
  assert.equal(liveQuotaNodes().length, 0, 'deleted amber quota node disappears immediately from Visual Graph');
  assert.ok(
    cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').some((n) => n.dataset.nodeKind === 'resource-machine'),
    'local machine node remains present',
  );
  await settled(10);
  assert.equal(liveQuotaNodes().length, 0, 'deleted quota stays absent after enrich settles');

  // 3. Fallback when /v1/resource-utilization is unavailable: resets graphResourceLoadedFor=null so Visual Graph refetches via ?includeResources=1
  const enrichBeforeFallback = includeResFetchCount;
  failResourceUtil = true;
  activeQuotas = [{
    engineId: 'claude-weekly',
    label: 'Claude 주간 한도',
    usedRatio: 0.25,
    perishable: true,
    resetsAtMs: nowMs + 72 * 3600000,
  }];
  const genBeforeFallback = v2.graphResourceGen;
  await notifyResourceUtilizationChanged();
  assert.ok(v2.graphResourceGen > genBeforeFallback, 'graphResourceGen advances monotonically on fallback');
  await settled(10);
  assert.ok(includeResFetchCount > enrichBeforeFallback, 'fallback triggers fresh ?includeResources=1 enrich');
  assert.equal(liveQuotaNodes().length, 1, 'fallback enrichment renders Claude quota node in Visual Graph');
  failResourceUtil = false;

  // 4. List mode: does NOT trigger redundant _ontologyRender() while still advancing graphResourceGen monotonically
  let listRenderCalls = 0;
  const origRender = ontoCard._ontologyRender;
  ontoCard._ontologyRender = () => { listRenderCalls += 1; return origRender(); };
  v2.viewMode = 'list';
  v2.humanResourceTimeline = false;
  v2.graphResourceLoadedFor = ontoCard._ontologyGraph;
  failResourceUtil = true;
  const genBeforeList = v2.graphResourceGen;
  await notifyResourceUtilizationChanged();
  assert.equal(listRenderCalls, 0, 'list mode skips redundant visual graph render');
  assert.ok(v2.graphResourceGen > genBeforeList, 'graphResourceGen stays monotonic in list mode');
  assert.equal(v2.graphResourceLoadedFor, null, 'graph resource cache invalidated when fresh payload absent');
  assert.ok(dispatchedEvents.length >= 4 && dispatchedEvents.every((e) => e.type === 'egdesk:resource-quotas-changed'));
});

// Run the real SVG handlers, promotion bridge and frame store together. No browser or live helper.
async function graphJumpHarness(t, { width = 1080, fixture = null, humanMapOn = null, loadBase = null, initialState = null, product = null } = {}) {
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width, height: 720 });
  const graph = fixture || makeRichGraph();
  if (!fixture) {
    graph.edges[1].label = '안건 전달';
    graph.edges.push(
      { source: 'orion-qa', target: 'company-server-dup', relation: 'uses', prohibited: true, label: 'blocked' },
      { source: 'orion-qa', target: 'company-server-dup', relation: 'discussed_at' },
      { source: 'orion-qa', target: 'missing', relation: 'uses' },
    );
  }
  const prev = { document: globalThis.document, fetch: globalThis.fetch };
  const cleanups = [];
  t.after(() => { for (const cleanup of cleanups) cleanup(); Object.assign(globalThis, prev); });
  globalThis.document = fakeDoc;
  globalThis.fetch = async url => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    return loadBase && !String(url).includes('includeResources=1') ? loadBase() : okJson(graph);
  };
  const obstacles = [{ x: 140, y: 90, width: 1524, height: 898 }, { x: 1714, y: 90, width: 1277, height: 898 }];
  const cards = [cardEl, el('article', { class: 'egd-canvas-card egd-browser-card' })];
  fakeDoc.querySelectorAll = selector => selector === '#egd-canvas-layer > .egd-canvas-card' ? cards : [];
  const store = EntityFrames.createEntityFrameStore();
  const pulses = [], flights = [], details = [];
  const layer = el('div');
  const frameDocument = { createElement(tag) {
    const n = fakeDoc.createElement(tag);
    const set = n.setAttribute;
    n.setAttribute = (key, value) => { if (key === 'class') n.className = value; set(key, value); };
    n.replaceChildren = (...children) => { n.textContent = ''; n.append(...children); };
    return n;
  } };
  const controller = EntityFrames.createEntityFrameController(frameDocument, { store, container: layer });
  cleanups.push(() => controller.destroy());
  const pulse = controller.setPreziActive;
  controller.setPreziActive = (id, options) => { pulses.push(id); return pulse(id, options); };
  const source = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const bridgeStart = source.indexOf('const ontologyRecordLinks = Object.freeze({');
  const bridgeSource = source.slice(bridgeStart, source.indexOf('\n  });', bridgeStart));
  assert.ok(bridgeSource.includes('syncGraphFrameLinks: edges => syncGraphFrameLinks(edges)'));
  const start = source.indexOf('  function getEntityFrameSafeMinLeft(');
  const end = source.indexOf('  function installEntityFrames(', start);
  assert.ok(start > 0 && end > start);
  const { promote, syncGraphFrameLinks } = new Function('document', 'state', 'EntityFrames', 'entityFramesRuntime', 'safeViewportRect',
    'persistentEntityGeometry', 'glideCameraWithPreziArc', `${source.slice(start, end)}\nreturn { promote: promoteEntityFrameFromDetail, syncGraphFrameLinks };`)(
    fakeDoc, { zoom: 0.85, pan: { x: 0, y: 0 } }, EntityFrames, { store, controller },
    () => ({ left: 110, top: 75, width: 1300, height: 764 }),
    card => obstacles[cards.indexOf(card)], bounds => flights.push(bounds));
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph', allocCardSeq: () => 1, el, svgEl: el,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, onLoadResourceTimeline: async () => ({ nodes: [] }),
    ontologyRecordLinks: { mapV2Module: () => MapV2, linksModule: () => Links, designOn: () => true, humanMapOn: () => true,
      ...(humanMapOn ? { humanMapOn } : {}), syncGraphFrameLinks, promoteEntityFrame(detail) { details.push(detail); promote(detail); promote(detail); } },
    raiseCardZ: () => 1, resolveCanvasCardPlacement: () => obstacles[0], revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }), syncOntologyPresentationState() {},
    spawnDeskWindowShell: () => ({ root: cardEl, slots: { identity: identitySlot, content: cardBody },
      onResize() {}, registerCleanup: fn => cleanups.push(fn) }),
  });
  if (product) {
    const open = await zone.spawnOntologyMapCard.prepareProduct(product);
    assert.ok(open);
    open();
  } else {
    zone.spawnOntologyMapCard(initialState ?? { subjectId: fixture ? 'share' : 'company-server' });
  }
  await settled();
  const node = id => cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find(n => n.dataset.nodeId === id);
  const jump = id => { clickEl(node(id)); const next = node(id); clickEl(next); next.dispatchEvent({ type: 'dblclick' }); };
  const reopen = async () => {
    const saved = JSON.parse(JSON.stringify(cardEl._ontologyState));
    for (const cleanup of cleanups.splice(1)) cleanup();
    cardBody.textContent = '';
    zone.spawnOntologyMapCard(saved);
    await settled();
  };
  return { node, jump, store, controller, layer, obstacles, details, flights, pulses, cardBody, fakeDoc, cardEl, reopen,
    prepareProduct: zone.spawnOntologyMapCard.prepareProduct };
}

test('Graph jump: a nonselected subject stays under the pointer through click one and promotes exactly once', async t => {
  const { node, store, cardBody, flights, pulses } = await graphJumpHarness(t);
  const position = () => [node('orion-qa').getAttribute('transform'),
    cardBody.querySelector('[data-testid="ontology-visual-graph-svg"]').getAttribute('viewBox'),
    cardBody.querySelector('.egd-ontology-v2-camera').getAttribute('transform')];
  const start = position();
  assert.equal(node('orion-qa').dataset.selected, 'false');
  clickEl(node('orion-qa'));
  assert.equal(node('orion-qa').dataset.selected, 'true');
  assert.equal(cardBody.querySelector('[data-testid="ontology-graph-node-card-title"]').textContent, '오리온-QA');
  assert.equal(store.listFrames().length, 0);
  assert.deepEqual(position(), start);
  const next = node('orion-qa');
  clickEl(next);
  next.dispatchEvent({ type: 'dblclick' });
  assert.deepEqual(pulses, [store.getFrameBySubject('orion-qa').frameId]);
  assert.equal(flights.length, 1);
});

test('카드에서 원본을 짚고 주제 이름으로 돌아와도 공개 지도에 머문다', async t => {
  const fixture = makeRichGraph();
  const card = 'egdesk.card', source = 'source.ref', architecture = 'architecture.runtime', board = 'egdesk.agenda';
  const published = [
    { id: card, label: 'Card' },
    { id: source, label: 'SourceRef' },
    { id: board, label: 'Board' },
    { id: architecture, label: 'Architecture Runtime', aliases: ['한국어 환경 이름'] },
  ].map(row => ({ ...row, path: 'ontology/concepts/public.md', type: 'product_concept', layer: 'runtime' }));
  const edges = [
    { id: 'card-source', source: card, target: source, relation: 'binds' },
    { id: 'card-board', source: card, target: board, relation: 'used_by' },
    { id: 'card-visualizes-board', source: card, target: board, relation: 'visualizes' },
    { id: 'source-environment', source, target: architecture, relation: 'binds' },
  ];
  fixture.nodes.push(...published);
  fixture.edges.push(...edges);
  fixture.productAccess = { nodes: published.map(n => n.id), edges: edges.map(e => e.id) };
  const pendingReads = [];
  let slow = false;
  const { node, cardBody, cardEl, reopen, prepareProduct } = await graphJumpHarness(t, {
    fixture,
    product: { subjectId: card, relatedId: source },
    loadBase: () => slow ? new Promise(resolve => pendingReads.push(resolve)) : okJson(fixture),
  });
  const view = name => cardBody.querySelector(`[data-testid="ontology-${name}"]`);
  const tab = id => cardBody.querySelectorAll('[data-testid="ontology-human-topic"]').find(n => n.dataset.subjectId === id);
  const expectPublicFocus = id => {
    assert.equal(view('visual-graph')?.dataset.productView, 'true');
    assert.equal(view('visual-graph').dataset.selectedNodeId, id);
    assert.equal(tab(id)?.getAttribute('aria-selected'), 'true');
    assert.equal(node('company-server'), undefined);
  };
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  expectPublicFocus(card);
  assert.equal(view('graph-node-card-meta').textContent, '화면·기록 속 대상');
  assert.equal(view('graph-node-card-scroll')?.style.overflowY, 'auto');
  assert.ok(view('graph-node-card-scroll').querySelector('[data-testid="ontology-graph-relation"]'));
  assert.equal(view('graph-node-card-scroll').querySelector('[data-testid="ontology-graph-open-list"]'), null);
  assert.ok(view('graph-node-card-actions').querySelector('[data-testid="ontology-graph-open-list"]'));
  assert.ok(view('graph-node-card-actions').querySelector('[data-testid="ontology-graph-promote-frame"]'));
  const menu = view('human-more-menu');
  assert.equal(menu.hidden, true);
  assert.ok(menu.querySelector('[data-testid="ontology-human-quick-add"]'));
  assert.equal(menu.querySelector('[data-testid="ontology-human-resource-timeline-toggle"]')?.textContent, '기기·사용량');
  assert.match(view('graph-relation-heading')?.textContent || '', /^카드 → 원본 참조/);
  assert.equal(view('human-map').children[0]?.dataset?.testid, 'ontology-graph-relation-heading');
  assert.equal(view('graph-edge-label')?.textContent, '원본 참조 연결');
  assert.equal(view('graph-edge-label')?.dataset.source, card);
  assert.equal(view('graph-edge-label')?.dataset.target, source);
  const relationRow = id => cardBody.querySelectorAll('[data-testid="ontology-graph-relation"]')
    .find(row => row.dataset.peer === id);
  const activeEdge = () => cardBody.querySelectorAll('[data-testid="ontology-graph-edge"]')
    .filter(edge => edge.dataset.relationActive === 'true');
  const otherRow = relationRow(board);
  otherRow.dispatchEvent({ type: 'mouseenter' });
  otherRow.dispatchEvent({ type: 'pointermove', movementX: 0, movementY: 0 });
  assert.equal(otherRow.dataset.relationPreview, undefined);
  assert.equal(activeEdge().length, 1);
  assert.equal(view('graph-edge-label').dataset.target, source);
  otherRow.dispatchEvent({ type: 'pointermove', movementX: 1, movementY: 0 });
  assert.equal(otherRow.dataset.relationPreview, 'true');
  otherRow.dispatchEvent({ type: 'focus' });
  assert.equal(otherRow.dataset.relationActive, undefined);
  assert.equal(relationRow(source).getAttribute('aria-pressed'), 'true');
  assert.equal(view('graph-edge-label').dataset.target, source);
  otherRow.dispatchEvent({ type: 'pointerleave' });
  assert.equal(otherRow.dataset.relationPreview, undefined);
  const meaning = () => view('graph-relation-meaning');
  const expectMeaning = () => assert.equal(meaning()?.textContent, '카드를 원본 참조로 실제 자료에 연결합니다.');
  expectMeaning();
  for (const press of [() => activeEdge()[0], () => view('graph-edge-label'), () => relationRow(source)]) {
    clickEl(press());
    expectMeaning();
  }
  const visualizes = cardBody.querySelectorAll('[data-testid="ontology-graph-relation"]')
    .find(row => row.dataset.peer === board && row.dataset.relation === 'visualizes');
  assert.ok(visualizes, 'each relation to the same topic can be read on its own');
  clickEl(visualizes);
  assert.equal(view('graph-relation-heading').querySelector('h2').textContent, '카드 → 보드 · 시각화');
  assert.equal(view('graph-edge-label').textContent, '시각화');
  assert.equal(meaning().textContent, '앞의 화면이 뒤의 개념이나 관계를 그림으로 보여 줍니다.');
  clickEl(relationRow(source));
  expectMeaning();
  const tabs = () => view('view-switch').children.map(el => el.dataset.viewMode);
  assert.deepEqual(tabs(), ['graph', 'list', 'wiki']);
  clickEl(view('graph-open-list'));
  assert.deepEqual(tabs(), ['graph', 'list', 'wiki']);
  assert.equal(view('human-more').getAttribute('aria-label'), '기억 지도 도구 더 보기');
  assert.ok(view('human-more-menu').querySelector('[data-testid="ontology-human-resource-timeline-toggle"]'));
  assert.match(view('graph-relation-heading')?.textContent || '', /^카드 → 원본 참조 · 원본 참조 연결/);
  const linkedSource = cardBody.querySelectorAll('[data-testid="ontology-human-related-chip"]')
    .find(chip => chip.dataset.subjectId === source);
  assert.match(linkedSource?.textContent || '', /원본 참조.*→ 원본 참조 연결/);
  assert.equal(linkedSource.getAttribute('aria-current'), 'true');
  expectMeaning();
  assert.equal(view('human-topic-empty-add'), null);
  clickEl(view('view-tab-graph'));
  assert.equal(relationRow(source).getAttribute('aria-pressed'), 'true');
  const before = node(source).getAttribute('transform');
  clickEl(node(source));
  expectPublicFocus(source);
  assert.equal(node(source).getAttribute('transform'), before);
  // From the other end, the list still opens on the relation being read.
  clickEl(view('graph-open-list'));
  const chips = cardBody.querySelectorAll('[data-testid="ontology-human-related-chip"]');
  assert.deepEqual([chips[0].dataset.subjectId, chips.filter(chip => chip.getAttribute('aria-current')).length], [card, 1]);
  assert.match(view('graph-relation-heading')?.textContent || '', /^카드 → 원본 참조 · 원본 참조 연결/);
  clickEl(view('view-tab-graph'));
  clickEl(tab(card));
  clickEl(node(board));
  expectPublicFocus(board);
  t.mock.timers.tick(1000);
  expectPublicFocus(board);
  clickEl(tab(card));
  clickEl(node(source));
  t.mock.timers.tick(1000);
  expectPublicFocus(source);
  clickEl(tab(card));
  expectPublicFocus(card);
  t.mock.timers.reset();
  slow = true;
  const refresh = cardEl._ontologyReload();
  await settled();
  expectPublicFocus(card);
  pendingReads.shift()({ ok: false });
  await refresh;
  expectPublicFocus(card);
  const loadError = cardBody.querySelector('.egd-ontology-error');
  assert.match(loadError?.textContent || '', /기억 지도를 새로 불러오지 못했습니다/);
  assert.equal(loadError.querySelector('button')?.textContent, '다시 시도');
  const older = cardEl._ontologyReload();
  await settled(1);
  clickEl(tab(source));
  const newer = cardEl._ontologyReload();
  await settled(1);
  expectPublicFocus(source);
  pendingReads[1](okJson(fixture));
  await newer;
  expectPublicFocus(source);
  pendingReads[0](okJson(makeRichGraph()));
  await older;
  expectPublicFocus(source);
  assert.equal(Boolean(cardBody.querySelector('.egd-ontology-error')), false);
  const collapse = view('graph-node-card-close');
  assert.equal(collapse.textContent, '상세 접기');
  assert.equal(collapse.getAttribute('aria-label'), '상세 접기');
  clickEl(collapse);
  expectPublicFocus(source);
  assert.equal(view('graph-node-card-title'), null);
  slow = false;
  const old = cardEl._ontologyNavigation();
  const next = await prepareProduct({ subjectId: card, relatedId: board }, cardEl);
  assert.ok(next);
  next();
  assert.equal(cardEl._ontologyProductFocus().relatedId, board);
  assert.equal(cardEl._restoreOntologyNavigation(old), true);
  const heading = view('graph-relation-heading').textContent;
  const edge = { ...view('graph-edge-label').dataset };
  await reopen();
  expectPublicFocus(source);
  assert.equal(view('graph-relation-heading').textContent, heading);
  assert.deepEqual(view('graph-edge-label').dataset, edge);
  assert.equal(view('graph-node-card-title'), null);
  const find = query => {
    const input = view('human-search');
    input.value = query;
    input.dispatchEvent({ type: 'input', target: input });
  };
  find('SourceRef');
  assert.equal(view('graph-relation-heading'), null);
  assert.equal(activeEdge().length, 0);
  find('');
  assert.equal(view('graph-relation-heading').textContent, heading);
  assert.deepEqual(view('graph-edge-label').dataset, edge);
});

// The page would tell the map where the pointer and the keyboard are; here the test does.
function pointer(cardBody) {
  const all = name => cardBody.querySelectorAll(`[data-testid="ontology-${name}"]`);
  const move = (target, by = 1) => target.dispatchEventWithPropagation({ type: 'pointermove', movementX: by, movementY: 0, buttons: 0 });
  return {
    all, move,
    map: () => all('visual-graph')[0],
    words: () => all('graph-link-word').map(word => word.textContent),
    joined: () => Object.fromEntries(all('graph-node').filter(n => n.dataset.link).map(n => [n.dataset.nodeId, n.dataset.link])),
    places: () => Object.fromEntries(all('graph-node').map(n => [n.dataset.nodeId, n.getAttribute('transform')])),
    ground: () => cardBody.querySelectorAll('.egd-ontology-graph-bg')[0],
    line: (a, b) => all('graph-edge').find(e => [e.dataset.source, e.dataset.target].sort().join() === [a, b].sort().join()),
  };
}

function publicMapFixture() {
  const [card, source, board, chat] = ['egdesk.card', 'source.ref', 'egdesk.agenda', 'chat.session'];
  const published = [[card, 'Card'], [source, 'SourceRef'], [board, 'Board'], [chat, 'Chat Session']]
    .map(([id, label]) => ({ id, label, path: 'ontology/concepts/public.md', type: 'product_concept', layer: 'runtime' }));
  const edges = [
    { id: 'card-source', source: card, target: source, relation: 'binds' },
    { id: 'card-board', source: card, target: board, relation: 'used_by' },
    { id: 'board-shows-card', source: board, target: card, relation: 'contains' },
    { id: 'card-chat', source: card, target: chat, relation: 'uses' },
    { id: 'board-source', source: board, target: source, relation: 'contains' },
  ];
  const fixture = makeRichGraph();
  fixture.nodes.push(...published);
  fixture.edges.push(...edges);
  fixture.productAccess = { nodes: published.map(n => n.id), edges: edges.map(e => e.id) };
  return { fixture, card, source, board, chat };
}

test('지도의 점에 마우스를 올리면 이어진 점과 선이 앞으로 나오고 뜻이 선 위에 적히며, 떼면 보던 관계로 돌아온다', async t => {
  const { fixture, card, source, board, chat } = publicMapFixture();
  const { node, cardBody } = await graphJumpHarness(t, { fixture, product: { subjectId: card, relatedId: source } });
  const at = pointer(cardBody);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  assert.equal(at.map().dataset.linkOn, 'held', 'the relation being read is forward from the start');
  assert.deepEqual(at.joined(), { [card]: 'with', [source]: 'with' });
  const places = at.places();
  at.move(node(board), 0);
  assert.equal(at.map().dataset.linkOn, 'held', 'a map drawn again under a mouse that never moved asks nothing');
  at.move(node(board));
  assert.equal(at.map().dataset.linkOn, 'point');
  assert.deepEqual(at.joined(), { [board]: 'self', [card]: 'with', [source]: 'with' });
  assert.equal(node(chat).dataset.link, undefined);
  assert.equal(at.line(card, board).dataset.link, 'with');
  assert.equal(at.line(card, source).dataset.link, undefined);
  const kept = at.all('graph-edge-label')[0];
  assert.deepEqual([kept.textContent, kept.style.opacity], ['원본 참조 연결', '0'], 'the word of the relation being read makes room');
  assert.deepEqual(at.words().filter(word => word === '사용 주체' || word === '포함'), ['사용 주체', '포함', '포함'], 'both meanings of one line are written out: ' + at.words());
  const said = at.all('graph-link-word').filter(word => [word.dataset.source, word.dataset.target].sort().join() === [board, card].sort().join());
  const ways = cardBody.querySelectorAll('.egd-ontology-graph-link-way').map(head => head.getAttribute('transform').match(/translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\)/).slice(1).map(Number));
  assert.deepEqual(said.map(word => [word.getAttribute('text-anchor'), word.getAttribute('x')]), Array(2).fill(['start', said[0].getAttribute('x')]), 'rows that show their way begin at one edge');
  assert.deepEqual(ways.map(([x, y]) => [Math.round(Number(said[0].getAttribute('x')) - x), y]), said.map(word => [9, Number(word.getAttribute('y'))]), 'and each head stands right before its own word');
  assert.equal(Math.abs(ways[0][2] - ways[1][2]), 180, 'one goes each way');
  assert.deepEqual(cardBody.querySelectorAll('.egd-ontology-graph-link-way').map(head => head.getAttribute('stroke-width')), said.map(word => word.getAttribute('stroke-width')), 'the line stops as far from a head as from its word');
  assert.ok(at.words().includes('포함'), 'the neighbours say their own relation: ' + at.words());
  assert.equal(at.all('graph-link-between').length, 1);
  const rows = peer => at.all('graph-relation').filter(row => row.dataset.peer === peer);
  assert.ok(rows(board).length === 2 && rows(board).every(row => row.dataset.relationPreview === 'true'), 'the same subject answers in the list');
  assert.ok(rows(chat).every(row => !row.dataset.relationPreview));
  at.move(at.ground());
  assert.equal(at.map().dataset.linkOn, 'point', 'it waits a moment before it goes');
  t.mock.timers.tick(Links.LINK_WAIT_MS);
  assert.equal(at.map().dataset.linkOn, 'held');
  assert.equal(kept.style.opacity, '');
  t.mock.timers.tick(Links.LINK_FADE_MS);
  assert.deepEqual(at.words(), []);
  assert.equal(at.all('graph-link-between').length, 0);
  assert.ok(rows(board).every(row => !row.dataset.relationPreview));
  assert.deepEqual(at.places(), places, 'pointing moves no dot');
});

test('선과 목록의 줄은 어느 쪽을 짚어도 같은 관계를 보이고, 누르면 머물고, 빈 곳을 누르면 점의 자리는 그대로 두고 풀린다', async t => {
  const { fixture, card, source, board } = publicMapFixture();
  const { node, cardBody, fakeDoc } = await graphJumpHarness(t, { fixture, product: { subjectId: card, relatedId: source } });
  const at = pointer(cardBody);
  const row = (peer, relation) => at.all('graph-relation').find(item => item.dataset.peer === peer && item.dataset.relation === relation);
  const places = at.places();
  at.move(at.line(card, board));
  const spelled = at.words();
  assert.equal(spelled.length, 2, 'a line that is pointed at says everything it means: ' + spelled);
  assert.ok(['used_by', 'contains'].every(relation => row(board, relation).dataset.relationPreview === 'true'));
  at.move(row(board, 'contains'));
  assert.deepEqual(at.words(), ['포함'], 'a row says its own meaning only');
  assert.deepEqual(at.joined(), { [card]: 'with', [board]: 'with' });
  clickEl(at.line(card, board));
  assert.equal(at.all('graph-relation-heading').length, 1);
  assert.deepEqual(at.places(), places, 'reading another relation leaves every dot where it was');
  assert.equal(at.map().dataset.linkOn, 'held');
  clickEl(at.ground());
  assert.equal(at.map().dataset.linkOn, undefined);
  assert.equal(at.all('graph-edge').filter(edge => edge.dataset.relationActive).length, 0);
  assert.equal(at.all('graph-relation-heading').length, 0);
  assert.match(at.all('graph-subject-heading')[0]?.textContent || '', /^카드이웃 3개$/);
  assert.equal(at.all('graph-meta').length, 0, 'the row above the map does not come back and push it down');
  assert.ok(at.all('graph-relation').length > 0, 'the list stays open');
  assert.deepEqual(at.places(), places);
  assert.equal(node(card).dataset.selected, 'true');
  const hand = (type, clientX, svg = at.map().querySelector('svg')) => (type === 'pointerdown' ? svg.dispatchEvent({ type, button: 0, clientX, clientY: 90, target: svg }) : fakeDoc.dispatchDocEvent({ type, clientX, clientY: 90 }));
  const pull = () => { hand('pointerdown', 90); hand('pointermove', 180); hand('pointerup', 180); }, held = () => at.map().dataset.linkOn;
  clickEl(at.line(card, board));
  pull();
  clickEl(at.ground());
  assert.equal(held(), 'held', 'moving the map is not a press on its ground');
  pull(); // let go of outside the map: no click reaches the ground
  hand('pointerdown', 90);
  hand('pointerup', 90);
  clickEl(at.ground());
  assert.equal(held(), undefined, 'the next press on the ground is heard the first time');
  clickEl(at.line(card, board));
  assert.equal(held(), 'held');
  const stage = cardBody.querySelector('.egd-ontology-stage'); // a press on the drawing leaves the keyboard here
  stage.dispatchEventWithPropagation({ type: 'keydown', key: 'Escape', isComposing: true });
  assert.equal(held(), 'held', 'a key that only ends a syllable lets nothing go');
  stage.dispatchEventWithPropagation({ type: 'keydown', key: 'Escape' });
  assert.equal(held(), undefined, 'Escape lets go of a line that was pressed with the mouse');
});

test('자판으로 점에 서면 마우스와 같은 것이 드러나고, Enter로 머물고 Escape로 풀며 서 있던 점을 잃지 않는다', async t => {
  const { fixture, card, source, board } = publicMapFixture();
  const { node, cardBody, fakeDoc } = await graphJumpHarness(t, { fixture, product: { subjectId: card, relatedId: source } });
  const at = pointer(cardBody);
  const stand = target => { target.focus(); target.dispatchEventWithPropagation({ type: 'focusin' }); };
  const press = (target, key) => target.dispatchEventWithPropagation({ type: 'keydown', key });
  stand(node(board));
  assert.equal(at.map().dataset.linkOn, 'point');
  assert.deepEqual(at.joined(), { [board]: 'self', [card]: 'with', [source]: 'with' });
  press(node(board), 'Enter');
  assert.equal(at.map().dataset.selectedNodeId, board);
  assert.equal(at.map().dataset.linkOn, 'held');
  assert.equal(at.joined()[board], 'self');
  assert.equal(fakeDoc.activeElement, node(board), 'the dot is drawn again and keeps the keyboard');
  press(node(board), 'Escape');
  assert.equal(at.map().dataset.linkOn, undefined, 'the first Escape lets go');
  assert.ok(at.all('graph-relation').length > 0, 'and leaves the list open');
  assert.equal(fakeDoc.activeElement, node(board));
});

test('책상에서 카드를 짚으면 지도의 점이 드러나고, 포인터가 지도를 떠났다는 말이 그 뒤에 와도 지워지지 않는다', async t => {
  const { node, cardBody } = await graphJumpHarness(t);
  const at = pointer(cardBody), leave = () => node('orion-qa').dispatchEventWithPropagation({ type: 'pointerleave' });
  const map = at.map()._egdMap;
  assert.ok(map.dots().some(dot => dot.id === 'orion-qa'));
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  at.move(node('company-server'));
  map.point(['orion-qa']);
  leave();
  t.mock.timers.tick(Links.LINK_WAIT_MS);
  assert.equal(at.map().dataset.linkOn, 'point');
  assert.deepEqual(at.joined(), { 'orion-qa': 'with' }, 'the dot that is joined to the card, and no other');
  assert.deepEqual(at.words(), [], 'what joins them lies outside the map');
  map.point(null);
  assert.equal(at.map().dataset.linkOn, 'point', 'it waits a moment before it goes');
  t.mock.timers.tick(Links.LINK_WAIT_MS);
  assert.equal(at.map().dataset.linkOn, undefined);
  assert.deepEqual(at.joined(), {});
});

test('책상의 선이 멈출 수 있게 점은 가운데와 함께 제 바깥 고리까지의 크기를 알려 준다', async t => {
  const { node, cardBody } = await graphJumpHarness(t);
  const map = pointer(cardBody).map()._egdMap;
  const lies = (el, size) => { el.getBoundingClientRect = () => ({ left: 100 - size / 2, right: 100 + size / 2, top: 60 - size / 2, bottom: 60 + size / 2, width: size, height: size }); };
  const hub = node('company-server'), peer = node('orion-qa');
  lies(hub.querySelector('.egd-ontology-graph-node-dot'), 30);
  lies(hub.querySelector('.egd-ontology-graph-node-halo'), 46);
  lies(peer.querySelector('.egd-ontology-graph-node-dot'), 20);
  assert.equal(peer.querySelector('.egd-ontology-graph-node-halo'), null);
  assert.deepEqual(map.at('company-server'), { x: 100, y: 60, reach: 23 });
  assert.deepEqual(map.at('orion-qa'), { x: 100, y: 60, reach: 10 });
});

test('바닥에 선 것의 이름과 사용량은 가만히 있을 때도, 다른 것을 짚어 물러났을 때도 4.5 대 1로 읽힌다', () => {
  const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const rules = readCssRules(css), map = ':root.egd-design-virtual .egd-ontology-visual-graph', behind = '*|*:is(.egd-ontology-graph-edge, .egd-ontology-graph-node):not([data-link])';
  const tokens = selector => Object.fromEntries(rules.filter(r => !r.media.length && r.selectors.includes(selector)).flatMap(r => r.declarations).filter(([name]) => name.startsWith('--')));
  for (const scheme of ['light', 'dark']) {
    const rest = { ...readRootProperties(css, { scheme }), ...tokens(':root.egd-design-virtual'), ...tokens(map) };
    const held = { ...rest, ...tokens(`${map}[data-link-on] ${behind}`) }, point = { ...held, ...tokens(`${map}[data-link-on="point"] ${behind}`) };
    assert.ok(held['--egdv-link-back-name'] > point['--egdv-link-back-name'], 'a press lets the rest fall back less far');
    for (const [state, props] of Object.entries({ rest, held, point })) {
      const ground = resolveColor('var(--egdv-onto-ground)', props);
      for (const ink of ['--egd-on-surface', '--egdv-onto-graph-machine-ink', '--egdv-onto-graph-quota-ink']) {
        // A computer that is measured live is drawn at nine tenths.
        const seen = compositeOver({ ...resolveColor(`var(${ink})`, props), a: 0.9 * (props['--egdv-link-back-name'] || 1) }, ground), ratio = contrastRatio(seen, ground);
        assert.ok(ratio >= 4.5, `${scheme} ${state} ${ink}: ${ratio.toFixed(2)}`);
      }
    }
  }
});

// The records the app is shipped with, as the map reads them.
function shippedGraph(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-map-layers-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  const raw = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'));
  store.importGraph(JSON.parse(raw.toString('utf8')), { rawGraphJson: raw, sourceDocuments: [] });
  return store.readGraphForMap().graph;
}

test('가운데에서 내려가는 선의 뜻은 가운데 이름에 붙지 않고, 이름과 아래 점 사이에 선다', async t => {
  const { node, cardBody } = await graphJumpHarness(t, { fixture: { ...shippedGraph(t), mapV2: true }, initialState: { subjectId: 'company-server' } });
  const at = pointer(cardBody), hub = node('company-server'), first = node('sat:part:present.server.computer');
  const top = n => Number(n.getAttribute('transform').match(/-?[\d.]+/g)[1]);
  const sheet = hub.querySelector('.egd-ontology-graph-label-bg'), name = top(hub) + Number(sheet.getAttribute('y')) + Number(sheet.getAttribute('height'));
  const dot = top(first) - Number(first.querySelector('.egd-ontology-graph-node-dot').getAttribute('r'));
  for (const pointed of [hub, first]) {
    at.move(pointed);
    const word = at.all('graph-link-word').find(n => n.textContent === '실행 환경'), y = Number(word.getAttribute('y')), half = Number(word.getAttribute('font-size')) / 2;
    assert.ok(y - half - name >= 12 && dot - y - half >= 12, `${name} ${y} ${dot}`);
  }
});

test('몸이 있는 것은 바닥선 아래, 없는 것은 위에 놓이고, 부품의 선은 기록된 위쪽 부품에서 나온다', t => {
  const graph = shippedGraph(t);
  const { nodes: resources } = buildOntologyResourceNodes({ nowMs: Date.UTC(2026, 11, 30), telemetry: { cpuPct: 17, memUsedRatio: 0.74 } });
  for (const [width, height] of [[1270, 590], [648, 354]]) {
    const map = MapV2.buildOntologyVisualGraphModel(graph, { focusedSubjectId: 'present.server', width, height, resourceGraph: { nodes: resources } });
    const at = new Map(map.nodes.map(n => [n.label, n]));
    const under = map.nodes.filter(n => n.y > map.ground).map(n => n.label).sort();
    assert.deepEqual(under, ['CPU', 'Disk', 'MacBook', 'RAM', '로컬 컴퓨터', '컴퓨터'], 'only what has a body is under the line');
    assert.ok(['회사 서버', 'macOS'].every(label => at.get(label).y + at.get(label).radius < map.ground));
    const upper = label => map.edges.filter(e => e.target === at.get(label).id).map(e => map.nodes.find(n => n.id === e.source).label);
    assert.deepEqual(['컴퓨터', 'MacBook', 'macOS', 'CPU', 'RAM', 'Disk'].map(upper).flat(),
      ['회사 서버', '컴퓨터', 'MacBook', 'MacBook', 'MacBook', 'MacBook'], 'every line starts where the record has it');
    assert.deepEqual(map.between, []);
    // A thing that others hang from has its name beside it: the lines down from it, and the words on them, are clear of it.
    for (const label of ['컴퓨터', 'MacBook']) assert.deepEqual([at.get(label).labelAnchor, at.get(label).labelDx > at.get(label).radius], ['start', true], label);
    for (const label of ['CPU', 'RAM', 'Disk']) assert.deepEqual([at.get(label).labelAnchor, at.get(label).labelDx], ['middle', 0], label);
    assert.equal(at.get('컴퓨터').x, at.get('회사 서버').x, 'one alone stands right under the thing it hangs from');
    assert.ok(at.get('MacBook').y - at.get('컴퓨터').y >= 50, 'with room for a word between them');
    const hub = at.get('회사 서버'), first = at.get('컴퓨터'), seen = first.y - first.radius - hub.y - MapV2.resolveOntologyGraphLabelY(hub);
    if (height > 440) assert.ok(seen >= 50, `a word on the line down from the middle has room under its name: ${seen}`);
    for (const a of map.nodes) for (const b of map.nodes) {
      if (a.id < b.id) assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= a.radius + b.radius + 20, `${a.label} and ${b.label} stand apart`);
    }
  }
  const rich = makeRichGraph();
  const physical = MapV2.buildOntologyVisualGraphModel(rich, { focusedSubjectId: 'company-server', width: 920, height: 480 });
  for (const n of physical.nodes) {
    const about = n.kind === 'fact' ? 'company-server' : n.id;
    assert.equal(n.y > physical.ground, about.startsWith('company-server'), `${n.label} stays with what it is about`);
  }
  assert.equal(MapV2.buildOntologyVisualGraphModel(rich, { focusedSubjectId: 'company-server', width: 920, height: 480 }).ground, physical.ground, 'the map drawn again keeps the line');
  const { fixture, card } = publicMapFixture();
  assert.equal(MapV2.buildOntologyVisualGraphModel(MapV2.productConceptView(fixture, card), { focusedSubjectId: card }).ground, undefined, 'one layer needs no line');
});

test('점과 선은 종류가 달라도 한 가지로 그려지고, 고른 점만 다른 색이며 바닥선에는 두 층의 이름만 적힌다', async t => {
  const { cardBody } = await graphJumpHarness(t);
  const at = pointer(cardBody);
  const nodes = at.all('graph-node');
  assert.ok(new Set(nodes.map(n => n.dataset.nodeKind)).size > 1 && new Set(nodes.map(n => n.dataset.layer)).size > 1);
  const fills = nodes.filter(n => n.dataset.selected !== 'true').map(n => n.querySelector('.egd-ontology-graph-node-dot').getAttribute('fill'));
  assert.equal(new Set(fills).size, 1, 'neither the kind nor the layer picks a colour: ' + [...new Set(fills)]);
  const chosen = nodes.find(n => n.dataset.selected === 'true').querySelector('.egd-ontology-graph-node-dot').getAttribute('fill');
  assert.notEqual(chosen, fills[0]);
  assert.equal(new Set(at.all('graph-edge').map(line => line.getAttribute('stroke'))).size, 1);
  const ground = at.all('graph-ground');
  assert.equal(ground.length, 1);
  assert.equal(ground[0].textContent, '가상물리');
  assert.equal(ground[0].getAttribute('pointer-events'), 'none');
  assert.ok(nodes.some(n => n.dataset.onGround === 'true') && nodes.some(n => !n.dataset.onGround));
  // The sheet is painted by names: what lies on the element itself is stronger than the style sheet of the Desk.
  for (const n of nodes) {
    assert.match(n.querySelector('.egd-ontology-graph-label-bg').getAttribute('fill'), /^var\(--egdv-onto-graph-back, /);
    if (!n.dataset.liveResource) assert.match(n.getAttribute('opacity'), n.dataset.dimmed === 'true' ? /^var\(--egdv-onto-graph-rest, / : /^1$/);
  }
});

test('바닥선의 층 이름을 짚으면 그 층에 놓인 점만 앞으로 나오고, 떼면 돌아온다. 누르는 것은 빈 바닥을 누르는 것과 같다', async t => {
  const { node, cardBody } = await graphJumpHarness(t);
  const at = pointer(cardBody);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  assert.deepEqual(at.all('graph-layer').map(n => [n.dataset.layer, n.textContent, n.getAttribute('pointer-events')]), [['virtual', '가상', 'all'], ['physical', '물리', 'all']]);
  const places = at.places();
  for (const name of at.all('graph-layer')) {
    at.move(name);
    assert.equal(at.map().dataset.linkOn, 'point');
    const there = at.all('graph-node').filter(n => (n.dataset.onGround === 'true') === (name.dataset.layer === 'physical')).map(n => n.dataset.nodeId);
    assert.ok(there.length);
    assert.deepEqual(at.joined(), Object.fromEntries(there.map(id => [id, 'with'])), name.textContent);
    assert.deepEqual(at.words(), [], 'where they lie needs no word');
    at.move(at.ground());
    t.mock.timers.tick(Links.LINK_WAIT_MS + Links.LINK_FADE_MS + 10);
    assert.equal(at.map().dataset.linkOn, undefined);
  }
  clickEl(at.line('company-server', 'orion-qa'));
  at.move(at.ground());
  t.mock.timers.tick(Links.LINK_WAIT_MS + 10);
  assert.equal(at.map().dataset.linkOn, 'held');
  clickEl(at.all('graph-layer')[1]);
  assert.equal(at.map().dataset.linkOn, undefined, 'a press there lets go');
  assert.deepEqual(at.places(), places);
  assert.ok(node('company-server'));
});

test('내 기억의 지도에서도 점을 짚으면 기록에 적힌 이름이 선 위에 나온다', async t => {
  const { node, cardBody } = await graphJumpHarness(t);
  const at = pointer(cardBody);
  assert.equal(at.map().dataset.linkOn, undefined);
  at.move(node('orion-qa'));
  assert.equal(at.map().dataset.linkOn, 'point');
  assert.equal(at.joined()['orion-qa'], 'self');
  assert.ok(at.words().includes('안건 전달'), 'the name written with the relation: ' + at.words());
  assert.match(node('orion-qa').getAttribute('aria-description'), /안건 전달/, 'and it is told to someone who hears the map');
  const memory = at.all('graph-node').find(n => n.dataset.nodeKind === 'fact');
  at.move(memory);
  assert.deepEqual(at.words(), ['기억'], 'a memory says what it is to the subject');
  at.move(node('company-server'));
  assert.ok(!at.words().includes('기억'), 'the subject does not say it of every memory');
  clickEl(at.line('company-server', 'orion-qa'));
  assert.equal(at.map().dataset.linkOn, 'point');
  at.move(at.ground());
  await new Promise(resolve => setTimeout(resolve, Links.LINK_WAIT_MS + 30));
  assert.equal(at.map().dataset.linkOn, 'held', 'a pressed line stays');
  clickEl(at.ground());
  assert.equal(at.map().dataset.linkOn, undefined);
});

for (const listed of [false, true]) test(`${listed ? '목록' : '지도'}에서 보던 개념이나 관계가 기억에서 빠지면 그 초점만 풀고 지도는 그대로 남는다`, async t => {
  const card = 'egdesk.card', source = 'source.ref', board = 'egdesk.agenda';
  const memory = (...gone) => {
    const graph = makeRichGraph(), kept = id => !gone.includes(id);
    const nodes = [card, source, board].filter(kept)
      .map(id => ({ id, label: id, path: 'ontology/concepts/public.md', type: 'product_concept', layer: 'runtime' }));
    const edges = [{ id: 'card-source', source: card, target: source, relation: 'binds' },
      { id: 'card-board', source: card, target: board, relation: 'used_by' }].filter(e => kept(e.source) && kept(e.target));
    graph.nodes.push(...nodes);
    graph.edges.push(...edges);
    return Object.assign(graph, { productAccess: { nodes: nodes.map(n => n.id), edges: edges.map(e => e.id) } });
  };
  let now = memory();
  const { node, cardBody, cardEl, prepareProduct } = await graphJumpHarness(t, {
    fixture: now, product: { subjectId: card, relatedId: source }, loadBase: () => okJson(now),
  });
  const view = name => cardBody.querySelector(`[data-testid="ontology-${name}"]`);
  const read = async graph => {
    if (listed) clickEl(view('view-tab-list'));
    now = graph;
    await cardEl._ontologyReload();
    if (listed) clickEl(view('view-tab-graph'));
    assert.equal(cardBody.querySelector('.egd-ontology-error'), null);
    assert.equal(cardEl._ontologyGraph.nodes.length, graph.nodes.length, 'the map is the one just read');
  };
  assert.equal(cardEl._ontologyProductFocus()?.relatedId, source);
  await read(memory(source));
  assert.deepEqual([view('visual-graph').dataset.productView, view('visual-graph').dataset.selectedNodeId], ['true', card], 'the concept is still open');
  assert.equal(cardEl._ontologyProductFocus().relatedId, undefined);
  assert.equal(view('graph-relation-heading'), null);
  await read(memory(card, source));
  assert.equal(view('visual-graph').dataset.productView, undefined, 'the whole map');
  assert.ok(node('company-server'));
  // An Agent that asks for the concept that has gone is still told no, and the map does not change.
  assert.equal(await prepareProduct({ subjectId: card }, cardEl), null);
  assert.ok(node('company-server'));
  now = memory();
  (await prepareProduct({ subjectId: card, relatedId: board }, cardEl))();
  assert.equal(cardEl._ontologyProductFocus().relatedId, board);
});

test('공개 지도는 한국어 이름을 앞에 두고 두 이름으로 찾는다', () => {
  const nodes = [
    { id: 'egdesk.card', label: 'Card' },
    { id: 'source.ref', label: 'SourceRef' },
    { id: 'architecture.runtime', label: 'Architecture Runtime', aliases: ['/' + ['Users', 'fixture', '숨김'].join('/'), '시스템 환경'] },
  ].map(row => ({ ...row, path: 'ontology/concepts/public.md', type: 'product_concept', layer: 'runtime' }));
  const edges = nodes.slice(1).map(({ id }) => ({ id: 'link-' + id, source: 'egdesk.card', target: id, relation: 'binds' }));
  const graph = { nodes, edges, productAccess: { nodes: nodes.map(n => n.id), edges: edges.map(e => e.id) } };
  const projected = MapV2.productConceptView(graph, 'egdesk.card');
  assert.deepEqual(projected.nodes.map(n => n.label), ['카드', '원본 참조', '시스템 환경']);
  for (const query of ['원본 참조', 'SourceRef']) {
    const result = MapV2.buildOntologyVisualGraphModel(graph, { focusedSubjectId: 'egdesk.card', query });
    assert.deepEqual(result.searchMatchNodeIds, ['source.ref']);
    assert.equal(result.nodes.find(n => n.id === 'source.ref').originalLabel, 'SourceRef');
    const human = MapV2.buildOntologyHumanModel(graph, { subjectId: 'egdesk.card', query });
    assert.deepEqual(human.topics.map(n => n.id), ['source.ref']);
  }
  assert.equal(graph.nodes[1].label, 'SourceRef');
  nodes[2] = { ...nodes[2], label: '실행 환경', aliases: ['Architecture Runtime'] };
  assert.equal(MapV2.productConceptView(graph, 'architecture.runtime').nodes[0].originalLabel, 'Architecture Runtime');
  assert.equal(MapV2.ONTOLOGY_AGENCY_TEXT.productRelationMeaning({ relation: 'wiki_link' }), '앞의 문서나 개념이 뒤의 개념을 참고합니다.');
  assert.equal(MapV2.ONTOLOGY_AGENCY_TEXT.productRelationMeaning({ relation: 'unknown_internal_relation' }), undefined);
});

test('Graph jump: landing clears map, neighboring card and prior frames without moving a folded destination', async t => {
  const { jump, obstacles, store, pulses, flights } = await graphJumpHarness(t);
  for (const id of ['orion-qa', 'deploy-rule']) {
    jump(id);
    const { bounds } = store.getFrameBySubject(id);
    assert.deepEqual(flights.at(-1), bounds);
    for (const r of obstacles) assert.ok(bounds.x >= r.x + r.width || bounds.x + bounds.width <= r.x
      || bounds.y >= r.y + r.height || bounds.y + bounds.height <= r.y, `overlap: ${id}`);
    obstacles.push(bounds);
  }
  const id = store.getFrameBySubject('orion-qa').frameId;
  store.moveFrameWithCards(id, 84, 110);
  store.toggleFrameCollapsed(id, true);
  const before = store.getFrame(id).bounds;
  jump('orion-qa');
  assert.equal(store.listFrames().length, 2);
  assert.deepEqual(store.getFrame(id).bounds, before);
  assert.equal(store.getFrame(id).collapsed, false);
  assert.equal(pulses.at(-1), id);
});

test('Graph jump: only actual visible directional relations between present frames merge, manual links win', async t => {
  const { jump, store, details, layer } = await graphJumpHarness(t);
  jump('deploy-rule');
  assert.equal(store.listFrames().length, 1);
  assert.deepEqual(store.listConceptLinks(), []);
  jump('orion-qa');
  const frame = id => store.getFrameBySubject(id).frameId;
  const link = { fromFrameId: frame('orion-qa'), toFrameId: frame('deploy-rule'), kind: 'temporal', label: '안건 전달' };
  assert.deepEqual(store.listConceptLinks().map(({ id, ...rest }) => rest), [link]);
  const paths = layer.querySelectorAll('.egd-entity-frame-flow-path');
  assert.equal(paths.length, 1);
  assert.equal(paths[0].getAttribute('data-from-frame'), link.fromFrameId);
  assert.equal(paths[0].getAttribute('data-to-frame'), link.toFrameId);
  assert.match(paths[0].getAttribute('d'), /^M /);
  assert.equal(layer.querySelector('.egd-entity-frame-flow-label').textContent, link.label);
  const manual = { ...link, id: 'manual', kind: 'reference', label: 'keep' };
  store.setConceptLinks([manual]);
  jump('company-server-dup');
  jump('orion-qa');
  assert.deepEqual(store.listConceptLinks(), [manual]);
  assert.doesNotMatch(JSON.stringify(details), /blocked|SENSITIVE-GRAPH|missing/);
  jump('company-server');
  assert.equal(store.listConceptLinks().length, 2);
  assert.deepEqual(store.listConceptLinks()[0], manual);
  assert.equal(store.listConceptLinks()[1].fromFrameId, frame('company-server'));
});

test('Graph jump: one click still reveals focused satellites, drag and a single Enter do not promote', async t => {
  const { node, store, cardBody, fakeDoc, cardEl } = await graphJumpHarness(t);
  clickEl(node('deploy-rule'));
  await settled(65);
  assert.equal(cardEl._ontologyState._mapV2.humanSubjectId, 'deploy-rule');
  const satellite = cardBody.querySelectorAll('[data-testid="ontology-graph-node"]').find(n => n.dataset.nodeKind === 'fact');
  assert.equal(satellite.dataset.subjectId, 'deploy-rule');
  satellite.dispatchEvent({ type: 'dblclick' });
  node('orion-qa').dispatchEvent({ type: 'keydown', key: 'Enter' });
  const drag = node('orion-qa');
  drag.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 32, clientY: 48 });
  fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 74, clientY: 78 });
  fakeDoc.dispatchDocEvent({ type: 'pointerup' });
  clickEl(drag);
  drag.dispatchEvent({ type: 'dblclick' });
  assert.deepEqual(store.listFrames(), []);
});

test('Graph jump: a linked subject lands beside its peer when the map is centered again', async t => {
  const { node, cardBody, store, jump } = await graphJumpHarness(t);
  clickEl(node('orion-qa'));
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-promote-frame"]'));
  const first = store.getFrameBySubject('orion-qa');
  jump('deploy-rule');
  const next = store.getFrameBySubject('deploy-rule');
  assert.equal(next.bounds.y, first.bounds.y);
  assert.ok(next.bounds.x > first.bounds.x + first.bounds.width);
  assert.deepEqual(store.getFrameBySubject('orion-qa'), first);
  assert.equal(store.listConceptLinks().length, 1);
});

test('Graph jump: the floating card must not intercept a second click near the bottom left', async t => {
  const { node, store, cardBody } = await graphJumpHarness(t);
  node('orion-qa').dispatchEvent({ type: 'click', detail: 1, clientX: 120, clientY: 525 });
  const card = cardBody.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.equal(card.style.right, '12px');
  assert.notEqual(card.style.left, '12px');
  node('orion-qa').dispatchEvent({ type: 'click', detail: 2, clientX: 120, clientY: 525 });
  assert.equal(store.listFrames().length, 1);
});

test('Graph jump: a selected member stays with its original frame on both first and return jump', async t => {
  const { jump, store, fakeDoc, controller } = await graphJumpHarness(t);
  const member = fakeDoc.createElement('article');
  member.id = 'member';
  member.className = 'egd-canvas-card egd-entity-selected';
  const original = store.promoteSubjectToFrame({ subjectId: 'company-server', label: 'original', cardIds: [member.id],
    bounds: { x: 456, y: 1120, width: 320, height: 184 } }).frame;
  const query = fakeDoc.querySelectorAll;
  fakeDoc.querySelectorAll = selector => selector.endsWith('.egd-entity-selected') ? [member] : query(selector);
  jump('orion-qa');
  assert.deepEqual(store.getFrame(original.frameId), original);
  assert.deepEqual(store.getFrameBySubject('orion-qa').cardIds, []);
  controller.toggleCollapse(original.frameId, true);
  jump('company-server');
  const restored = store.getFrame(original.frameId);
  assert.equal(restored.label, 'original');
  assert.equal(restored.collapsed, false);
  assert.deepEqual(restored.bounds, original.bounds);
  assert.deepEqual(restored.cardIds, ['member']);
  assert.equal(controller.getPreziActive(), original.frameId);
  assert.deepEqual(EntityFrames.createEntityFrameStore().hydrate(store.serialize()).conceptLinks, []);
});

test('Graph jump: five actual subjects create only their four directed links, regardless of visit order', async t => {
  const ids = ['budget', 'venue', 'agenda', 'minutes', 'share'];
  const labels = ['예산 검토', '회의장 예약', '회의 준비 메모', '회의록 정리', '자료 공유'];
  const fixture = { ...makeRichGraph(),
    nodes: ids.flatMap((id, i) => [makeNode(id, labels[i]), makeFact(`f-${id}`, id, `${labels[i]} 확인`)]),
    edges: ['한도', '일정', '안건 전달', '회의록'].map((label, i) => ({
      source: ids[i], target: ids[i + 1], relation: 'follows', label,
    })),
  };
  const { node, jump, store, layer, obstacles } = await graphJumpHarness(t, { fixture });
  assert.equal(node('share').dataset.selected, 'true');
  for (const id of ['agenda', 'minutes', 'share', 'budget', 'venue']) {
    jump(id);
    const b = store.getFrameBySubject(id).bounds;
    for (const r of obstacles) assert.ok(b.x + b.width <= r.x || b.x >= r.x + r.width
      || b.y + b.height <= r.y || b.y >= r.y + r.height, `collision: ${id}`);
    obstacles.push(b);
  }
  assert.equal(store.listFrames().length, 5);
  assert.equal(layer.querySelectorAll('.egd-entity-frame-flow-path').length, 4);
  for (const { source, target, label } of fixture.edges) {
    const link = store.listConceptLinks().find(e => e.label === label);
    assert.equal(store.getFrame(link.fromFrameId).subjectId, source);
    assert.equal(store.getFrame(link.toFrameId).subjectId, target);
  }
});

test('Graph jump: a compact full-width detail must clear a lower-right pointer', async t => {
  const { node, cardBody } = await graphJumpHarness(t, { width: 420 });
  node('orion-qa').dispatchEvent({ type: 'click', detail: 1, clientX: 340, clientY: 500 });
  const card = cardBody.querySelector('[data-testid="ontology-graph-node-card"]');
  assert.equal(card.dataset.compactCard, 'true');
  assert.equal(card.style.top, '44px');
});

test('Graph jump: reload replaces the entire authorized projection without a second visit or camera motion', async t => {
  const g = makeRichGraph();
  const edge = { source: 'orion-qa', target: 'deploy-rule', relation: 'follows', label: 'old' };
  g.edges = [edge];
  const { jump, store, cardEl, layer, flights, controller } = await graphJumpHarness(t, { fixture: g });
  jump('orion-qa'); jump('deploy-rule'); jump('company-server');
  const id = sid => store.getFrameBySubject(sid).frameId;
  const manual = { id: 'user', fromFrameId: id('deploy-rule'), toFrameId: id('company-server'), kind: 'reference', label: 'keep' };
  controller.setConceptLinks([...controller.getConceptLinks(), manual]);
  const before = store.listFrames();
  const reload = async edges => {
    globalThis.fetch = async url => okJson(String(url).endsWith('egdesk-ontology-binding.json')
      ? { version: 1, profileId: PROFILE, token: TOKEN } : structuredClone({ ...g, edges }));
    await cardEl._ontologyReload();
  };
  const labels = () => layer.querySelectorAll('.egd-entity-frame-flow-label').map(n => n.textContent).sort();
  await reload([{ ...edge, relation: 'related', label: 'new' }]);
  assert.deepEqual(labels(), ['keep', 'new']);
  assert.equal(store.listConceptLinks().find(l => l.label === 'new').kind, 'reference');
  await reload([{ ...edge, source: edge.target, target: edge.source, label: 'reverse' }]);
  assert.deepEqual(labels(), ['keep', 'reverse']);
  const reversed = store.listConceptLinks().find(l => l.label === 'reverse');
  assert.equal(reversed.fromFrameId, id(edge.target));
  assert.equal(reversed.toFrameId, id(edge.source));
  for (const bad of [[], [{ ...edge, prohibited: true }], [{ ...edge, kind: 'duplicate' }], [{ ...edge, source: 'f-orion-day' }]]) {
    await reload([edge]);
    assert.deepEqual(labels(), ['keep', 'old']);
    await reload(bad);
    assert.deepEqual(labels(), ['keep']);
    assert.deepEqual(store.listConceptLinks(), [manual]);
  }
  assert.equal(flights.length, 3);
  assert.deepEqual(store.listFrames(), before);
});

test('Graph jump: restoring or losing authority cannot reveal a cached edge; only a current response can reauthorize', async t => {
  const { node, store, controller, jump, cardBody, cardEl, layer, details } = await graphJumpHarness(t);
  jump('orion-qa'); jump('deploy-rule');
  const link = store.listConceptLinks()[0];
  assert.equal(link.label, '안건 전달');
  const manual = { ...link, id: 'manual', fromFrameId: link.toFrameId, toFrameId: link.fromFrameId, label: 'mine' };
  controller.setConceptLinks([link, manual]);
  const serialized = JSON.stringify(store.serialize());
  assert.ok(!serialized.includes(link.label));
  assert.deepEqual(EntityFrames.createEntityFrameStore().hydrate(serialized).conceptLinks, [manual]);
  store.hydrate(serialized); controller.syncAll();
  assert.deepEqual(store.listConceptLinks(), [manual]);
  await cardEl._ontologyReload();
  assert.deepEqual(store.listConceptLinks(), [manual, link]);
  const valid = globalThis.fetch;
  let resolve;
  globalThis.fetch = () => new Promise(r => { resolve = r; });
  const pending = cardEl._ontologyReload();
  assert.deepEqual(store.listConceptLinks(), [manual]);
  assert.equal(layer.querySelectorAll('.egd-entity-frame-flow-path').length, 1);
  const stale = node('deploy-rule');
  resolve({ ok: false }); await pending;
  const count = details.length;
  // The grant is gone, and the graph with it. A node kept from the old stage
  // has nothing left to open.
  assertGraphRevoked(cardEl, cardBody);
  clickEl(stale); clickEl(stale); stale.dispatchEvent({ type: 'dblclick' });
  assert.equal(details.length, count);
  assert.deepEqual(store.listConceptLinks(), [manual]);
  globalThis.fetch = valid;
  await cardEl._ontologyReload();
  assert.deepEqual(store.listConceptLinks(), [manual, link]);
  jump('deploy-rule');
  assert.equal(details.length, count + 1, 'the restored graph opens again');
});

// Losing the profile takes every trace of the graph off the card.
function assertGraphRevoked(cardEl, cardBody) {
  assert.equal(cardEl._ontologyGraph, null);
  for (const id of ['ontology-graph-node', 'ontology-visual-graph', 'ontology-human-map']) {
    assert.equal(cardBody.querySelectorAll(`[data-testid="${id}"]`).length, 0, id);
  }
  const [stage] = cardBody.querySelectorAll('.egd-ontology-stage');
  assert.equal(stage.textContent, '');
  assert.ok(stage.hidden && stage.inert);
  assert.match(cardBody.querySelector('.egd-ontology-error').textContent, /다시 시도/);
}

for (const action of ['close', 'switch', 'Enter then click', 'Enter twice', 'click then Enter', 'Space twice', 'zero detail']) {
  test(`Graph jump: ${action} does not pair unrelated activations`, async t => {
    const { node, cardBody, store } = await graphJumpHarness(t);
    const key = name => node('orion-qa').dispatchEvent({ type: 'keydown', key: name });
    const tap = (detail = 1) => node('orion-qa').dispatchEvent({ type: 'click', detail, clientX: 715, clientY: 619 });
    if (action.startsWith('Enter')) key('Enter');
    else if (action.startsWith('Space')) key(' ');
    else tap();
    if (action === 'close') clickEl(cardBody.querySelector('[data-testid="ontology-graph-node-card-close"]'));
    if (action === 'switch') {
      clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-list"]'));
      clickEl(cardBody.querySelector('[data-testid="ontology-view-tab-graph"]'));
    }
    if (action.endsWith('Enter') || action === 'Enter twice') key('Enter');
    else if (action === 'Space twice') key(' ');
    else tap(action === 'zero detail' ? 0 : 1);
    assert.deepEqual(store.listFrames(), []);
  });
}

test('Graph jump: stale success cannot override a newer denial, a rejected click cannot consume the next valid pair', async t => {
  const { node, store, cardBody, cardEl, jump, details, layer } = await graphJumpHarness(t);
  jump('orion-qa'); jump('deploy-rule');
  const old = node('company-server');
  const valid = globalThis.fetch;
  let finish;
  globalThis.fetch = async url => String(url).endsWith('egdesk-ontology-binding.json')
    ? valid(url) : new Promise(resolve => { finish = resolve; });
  const stale = cardEl._ontologyReload();
  await settled(1);
  globalThis.fetch = async url => String(url).endsWith('egdesk-ontology-binding.json')
    ? valid(url) : { ...okJson(makeRichGraph()), headers: { get: () => 'not-the-requested-profile' } };
  await cardEl._ontologyReload();
  finish(okJson(makeRichGraph())); await stale;
  assert.deepEqual(store.listConceptLinks(), []);
  assert.equal(layer.querySelectorAll('.egd-entity-frame-flow-path').length, 0);
  assertGraphRevoked(cardEl, cardBody);
  clickEl(old);
  assert.equal(details.length, 2);
  assert.equal(store.getFrameBySubject('company-server'), null);
  globalThis.fetch = valid;
  await cardEl._ontologyReload();
  assert.equal(cardBody.querySelector('[data-testid="ontology-human-map"]').dataset.viewMode, 'graph');
  assert.notEqual(node('company-server'), old);
  jump('company-server');
  assert.equal(details.length, 3);
  assert.equal(store.listConceptLinks().length, 2);
});

test('Graph jump: an explicit relation is authoritative even when an edge also has a generic record kind', async t => {
  const g = makeRichGraph();
  g.edges = [{ ...g.edges[1], kind: 'observation', label: 'step' }];
  const { store, cardEl, jump } = await graphJumpHarness(t, { fixture: g });
  jump('orion-qa'); jump('deploy-rule');
  assert.equal(store.listConceptLinks()[0].kind, 'temporal');
  g.edges[0].relation = 'related';
  await cardEl._ontologyReload();
  assert.equal(store.listConceptLinks()[0].kind, 'reference');
  g.nodes.find(n => n.id === 'deploy-rule').prohibited = true;
  await cardEl._ontologyReload();
  assert.deepEqual(store.listConceptLinks(), []);
});

test('Graph jump: a trailing native event cannot pair across a closed detail', async t => {
  const { node, cardBody, store } = await graphJumpHarness(t);
  node('orion-qa').dispatchEvent({ type: 'click', detail: 1 });
  clickEl(cardBody.querySelector('[data-testid="ontology-graph-node-card-close"]'));
  const next = node('orion-qa');
  next.dispatchEvent({ type: 'click', detail: 2 });
  next.dispatchEvent({ type: 'dblclick', detail: 2 });
  assert.deepEqual(store.listFrames(), []);
});

test('Graph jump: appending a manual replacement to the displayed links must not lose user input', async t => {
  const { jump, controller, store, cardEl } = await graphJumpHarness(t);
  jump('orion-qa'); jump('deploy-rule');
  const [original] = controller.getConceptLinks();
  const manual = { ...original, id: 'edited', label: 'mine' };
  controller.setConceptLinks([original, manual]);
  await cardEl._ontologyReload();
  assert.deepEqual(controller.getConceptLinks(), [manual]);
  assert.deepEqual(store.serialize().conceptLinks, [manual]);
});

test('Graph jump: a previously read automatic link cannot become manual when a pending edit completes after denial', async t => {
  const { jump, controller, store, cardEl } = await graphJumpHarness(t);
  jump('orion-qa'); jump('deploy-rule');
  const pending = controller.getConceptLinks();
  const manual = { ...pending[0], fromFrameId: pending[0].toFrameId, toFrameId: pending[0].fromFrameId, id: 'edited', label: 'mine' };
  globalThis.fetch = async () => ({ ok: false });
  await cardEl._ontologyReload();
  controller.setConceptLinks([...pending, manual]);
  assert.deepEqual(controller.getConceptLinks(), [manual]);
  assert.deepEqual(store.serialize().conceptLinks, [manual]);
});

test('Graph jump: revisiting an endpoint replaces its incident edges without dropping an unrelated pair', async t => {
  const graph = makeRichGraph();
  const { jump, store, layer } = await graphJumpHarness(t, { fixture: graph });
  jump('orion-qa'); jump('deploy-rule'); jump('company-server');
  const frame = key => store.getFrameBySubject(key).frameId;
  const unrelated = store.listConceptLinks().find(l => l.fromFrameId === frame('company-server'));
  assert.ok(unrelated);
  graph.edges[1] = { source: 'deploy-rule', target: 'orion-qa', relation: 'related', label: 'updated' };
  jump('deploy-rule');
  assert.equal(store.listConceptLinks().length, 2);
  const updated = store.listConceptLinks().find(l => l.label === 'updated');
  assert.equal(updated.fromFrameId, frame('deploy-rule'));
  assert.equal(updated.toFrameId, frame('orion-qa'));
  graph.edges[1].prohibited = true;
  jump('company-server'); jump('deploy-rule');
  assert.deepEqual(store.listConceptLinks(), [unrelated]);
  assert.equal(layer.querySelectorAll('.egd-entity-frame-flow-path').length, 1);
  store.removeFrame(frame('company-server'));
  assert.deepEqual(store.listConceptLinks(), []);
});

async function graphCapabilityHarness(t, initial, loadBase = null, initialState = null) {
  const state = { codex: { ontologyHumanMapUi: initial } };
  const h = await graphJumpHarness(t, { humanMapOn: () => state.codex.ontologyHumanMapUi, loadBase, initialState });
  const src = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const start = src.indexOf('  function bridgeOntologyHumanMapField(');
  const end = src.indexOf('  function ontologyHumanRoomName(', start);
  assert.ok(start > 0 && end > start);
  const bridge = new Function('state', 'document', 'window', `${src.slice(start, end)}\nreturn bridgeOntologyHumanMapField;`)(
    state, { querySelectorAll: selector => selector === '.egd-ontology-card' ? [h.cardEl] : [] }, { setTimeout });
  const toggle = on => Object.assign(state.codex, bridge({ capabilities: { ontologyHumanMap: on } }));
  return { ...h, toggle };
}

test('Graph authority: delayed enable and re-enable each fetch once; hide removes only automatic links synchronously', async t => {
  const { toggle, node, jump, cardEl, store, controller, layer, details } = await graphCapabilityHarness(t, false);
  assert.ok(!node('orion-qa'));
  let reads = 0;
  const valid = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).endsWith('egdesk-ontology-binding.json') || String(url).includes('includeResources=1')) return valid(url);
    reads++;
    const g = makeRichGraph(); g.edges[1].label = `revision${reads}`;
    return okJson(g);
  };
  toggle(true); toggle(true); await settled();
  assert.equal(reads, 1);
  jump('orion-qa'); jump('deploy-rule');
  assert.equal(details.length, 2);
  assert.equal(store.listConceptLinks()[0].label, 'revision1');
  const [auto] = controller.getConceptLinks();
  const manual = { ...auto, fromFrameId: auto.toFrameId, toFrameId: auto.fromFrameId, id: 'mine', label: 'manual' };
  controller.setConceptLinks([auto, manual]);
  const frames = store.listFrames();
  toggle(false);
  assert.deepEqual(store.listConceptLinks(), [manual]);
  assert.equal(layer.querySelectorAll('.egd-entity-frame-flow-path').length, 1);
  await settled();
  assert.ok(!node('orion-qa'));
  assert.equal(reads, 1);
  toggle(true); toggle(false); toggle(true); await settled();
  assert.equal(reads, 2);
  assert.deepEqual(store.listConceptLinks().map(l => l.label), ['manual', 'revision2']);
  assert.deepEqual(store.listFrames(), frames);
  assert.equal(cardEl._ontologyReloading, false);
});

test('Graph authority: disabling invalidates an in-flight response even across a later enable', async t => {
  const { toggle, jump, store, cardEl, node } = await graphCapabilityHarness(t, true);
  jump('orion-qa'); jump('deploy-rule');
  const valid = globalThis.fetch;
  let release;
  globalThis.fetch = async url => String(url).endsWith('egdesk-ontology-binding.json') ? valid(url)
    : new Promise(resolve => { release = resolve; });
  const pending = cardEl._ontologyReload(); await settled(1);
  toggle(false);
  assert.equal(cardEl._ontologyReloading, false);
  await settled();
  globalThis.fetch = valid;
  toggle(true); await settled();
  const old = makeRichGraph(); old.edges[1].label = 'expired';
  release(okJson(old)); await pending;
  assert.ok(node('orion-qa'));
  assert.deepEqual(store.listConceptLinks().map(l => l.label), ['안건 전달']);
});

test('Graph authority: a rejected response blocks the list grouping button and stale graph callbacks, a valid retry unblocks', async t => {
  const { node, store, cardEl, cardBody, details } = await graphJumpHarness(t);
  const btn = id => cardBody.querySelector(`[data-testid="${id}"]`);
  clickEl(node('orion-qa'));
  const oldGraphButton = btn('ontology-graph-promote-frame');
  clickEl(btn('ontology-view-tab-list'));
  const oldListButton = btn('ontology-promote-frame');
  const valid = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false });
  await cardEl._ontologyReload();
  clickEl(oldGraphButton); clickEl(oldListButton);
  assert.equal(details.length, 0);
  assert.equal(store.listFrames().length, 0);
  assert.ok(!btn('ontology-promote-frame') || btn('ontology-promote-frame').disabled);
  globalThis.fetch = valid;
  await cardEl._ontologyReload();
  clickEl(btn('ontology-promote-frame'));
  assert.equal(details.length, 1);
  assert.equal(store.listFrames().length, 1);
});

for (const action of ['cancel', 'moved cancel', 'card escape', 'inner escape']) {
  test(`Graph authority: ${action} breaks a pending pointer pair without consuming the next first click`, async t => {
    const { node, cardEl, cardBody, store, fakeDoc } = await graphJumpHarness(t);
    const tap = () => node('orion-qa').dispatchEvent({ type: 'click', detail: 1, button: 0, clientX: 714, clientY: 619 });
    tap();
    if (action.endsWith('cancel')) {
      node('orion-qa').dispatchEvent({ type: 'pointerdown', button: 0, clientX: 714, clientY: 619 });
      if (action.startsWith('moved')) fakeDoc.dispatchDocEvent({ type: 'pointermove', clientX: 799, clientY: 629 });
      fakeDoc.dispatchDocEvent({ type: 'pointercancel' });
    } else {
      const owner = action.startsWith('card') ? cardEl : cardBody.querySelector('[data-testid="ontology-human-map"]');
      owner.dispatchEvent({ type: 'keydown', key: 'Escape' });
    }
    tap(); assert.equal(store.listFrames().length, 0);
    tap(); assert.equal(store.listFrames().length, 1);
  });
}

for (const [method, copy] of Object.entries({ spread: links => links.map(l => ({ ...l })),
  structured: links => structuredClone(links), json: links => JSON.parse(JSON.stringify(links)) })) {
  test(`Graph authority: ${method} copies of automatic links are not user edits after denial`, async t => {
    const { controller, jump, store, cardEl } = await graphJumpHarness(t);
    jump('orion-qa'); jump('deploy-rule');
    const cached = copy(controller.getConceptLinks());
    const manual = { ...cached[0], id: 'my-edit', fromFrameId: cached[0].toFrameId, toFrameId: cached[0].fromFrameId, label: 'mine' };
    globalThis.fetch = async () => ({ ok: false });
    await cardEl._ontologyReload();
    controller.setConceptLinks([...cached, manual]);
    assert.deepEqual(store.listConceptLinks(), [manual]);
    const snap = store.serialize();
    assert.deepEqual(snap.conceptLinks, [manual]);
    const restored = EntityFrames.createEntityFrameStore();
    restored.hydrate({ ...snap, conceptLinks: [...cached, manual] });
    assert.deepEqual(restored.listConceptLinks(), [manual]);
  });
}

test('Graph authority: a failed enable leaves no automatic links, the next explicit refresh reauthorizes once', async t => {
  const { cardEl, controller, jump, toggle, store } = await graphCapabilityHarness(t, true);
  jump('orion-qa'); jump('deploy-rule');
  const first = controller.getConceptLinks()[0];
  const valid = globalThis.fetch;
  toggle(false); await settled();
  let reads = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith('egdesk-ontology-binding.json') || String(url).includes('includeResources=1')) return valid(url);
    reads++;
    return reads === 1 ? { ok: false } : valid(url);
  };
  toggle(true); await settled();
  assert.equal(reads, 1);
  assert.deepEqual(controller.getConceptLinks(), []);
  assert.equal(store.listFrames().length, 2);
  await cardEl._ontologyReload();
  assert.equal(reads, 2);
  assert.deepEqual(controller.getConceptLinks(), [first]);
});

test('Graph authority: unmarked legacy pair IDs and explicit user replacements survive a mixed snapshot', async t => {
  const { jump, store } = await graphJumpHarness(t);
  jump('orion-qa'); jump('deploy-rule');
  const automatic = store.listConceptLinks()[0];
  const pair = `${automatic.fromFrameId}->${automatic.toFrameId}`;
  assert.notEqual(automatic.id, pair);
  const original = { ...automatic, id: pair, label: 'legacy' };
  store.setConceptLinks([automatic, original]);
  const saved = store.serialize();
  assert.deepEqual(saved.conceptLinks, [original]);
  const restored = EntityFrames.createEntityFrameStore();
  restored.hydrate({ ...saved, conceptLinks: [automatic, original] });
  assert.deepEqual(restored.listConceptLinks(), [original]);
  const { id, ...unmarked } = original;
  restored.setConceptLinks([unmarked]);
  assert.deepEqual(restored.listConceptLinks(), [original]);
});

test('Graph authority: a late enable supersedes the pending startup read; focus must not start a duplicate request', async t => {
  let reads = 0, release;
  const { toggle, cardEl, jump, store } = await graphCapabilityHarness(t, false, () => {
    if (++reads === 1) return new Promise(resolve => { release = resolve; });
    const fresh = makeRichGraph(); fresh.edges[1].label = 'current';
    return okJson(fresh);
  });
  try {
    assert.equal(reads, 1);
    toggle(true); await settled();
    assert.equal(reads, 2);
    cardEl.dispatchEvent({ type: 'focusin' });
    await settled(1);
    assert.equal(reads, 2);
    jump('orion-qa'); jump('deploy-rule');
  } finally { release(okJson(makeRichGraph())); }
  await settled(1);
  assert.deepEqual(store.listConceptLinks().map(l => l.label), ['current']);
});

test('Graph authority: initial approved read, immediate focus, and stable capability need only one base request', async t => {
  let reads = 0;
  const { toggle, cardEl, jump, details } = await graphCapabilityHarness(t, true, () => {
    reads++; return okJson(makeRichGraph());
  });
  assert.equal(reads, 1);
  toggle(true);
  cardEl.dispatchEvent({ type: 'focusin' });
  await settled(1);
  assert.equal(reads, 1);
  jump('deploy-rule');
  assert.equal(details.length, 1);
});

for (const initial of [true, false]) {
  test(`Graph authority: OFF during startup (${initial ? 'enabled' : 'rapid ON/OFF'}) settles in diagnostics, not stale loading`, async t => {
    let reads = 0, release;
    const { toggle, cardEl, cardBody, node, store, details } = await graphCapabilityHarness(t, initial, () => {
      if (++reads === 1) return new Promise(resolve => { release = resolve; });
      return okJson({ ...makeRichGraph(), revision: reads });
    }, initial ? {} : { subjectId: 'company-server' });
    try {
      assert.equal(cardEl._ontologyReloading, true);
      if (!initial) toggle(true);
      toggle(false); toggle(false); await settled();
    } finally { release(okJson({ ...makeRichGraph(), revision: 'expired' })); }
    await settled(1);
    assert.equal(cardEl._ontologyReloading, false);
    assert.ok(cardBody.textContent.includes(MapV2.ONTOLOGY_MAP_V2_TEXT.title));
    assert.equal(cardEl._ontologyGraph.revision, 2);
    assert.ok(!node('orion-qa'));
    assert.deepEqual(store.listConceptLinks(), []);
    assert.equal(details.length, 0);
    cardEl.dispatchEvent({ type: 'focusin' });
    toggle(false); await settled(1);
    assert.equal(reads, 2);
    toggle(true); await settled();
    assert.equal(reads, 3);
    assert.equal(cardEl._ontologyGraph.revision, 3);
    assert.ok(node('orion-qa'));
  });
}

test('Graph authority: startup OFF failure shows the existing retry action, without boot retries or a stale grant', async t => {
  let reads = 0, release;
  const { toggle, cardEl, cardBody, details, store } = await graphCapabilityHarness(t, true, () => {
    if (++reads === 1) return new Promise(resolve => { release = resolve; });
    return reads === 2 ? { ok: false } : okJson(makeRichGraph());
  });
  toggle(false); await settled(); release(okJson(makeRichGraph()));
  await new Promise(resolve => setTimeout(resolve, 850));
  assert.equal(reads, 2);
  assert.equal(cardEl._ontologyReloading, false);
  assert.ok(!cardEl._ontologyGraph);
  const startupError = cardBody.querySelector('.egd-ontology-error');
  assert.match(startupError?.textContent || '', /기억 지도 저장소를 불러오지 못했습니다/);
  assert.deepEqual(store.listConceptLinks(), []);
  assert.equal(details.length, 0);
  toggle(true); await settled();
  assert.equal(reads, 3);
  assert.ok(!cardBody.querySelector('.egd-ontology-error'));
});

test('Graph authority: OFF after an initial error preserves the existing failure without repeating it', async t => {
  let reads = 0;
  const { toggle, cardBody } = await graphCapabilityHarness(t, true, () => { reads++; return { ok: false }; });
  assert.ok(cardBody.querySelector('.egd-ontology-error'));
  toggle(false); toggle(false); await settled();
  assert.equal(reads, 1);
  assert.ok(cardBody.querySelector('.egd-ontology-error'));
});

test('Graph authority: late startup and diagnostic replies cannot overwrite a newer authorized response', async t => {
  let reads = 0;
  const pending = [];
  const { cardEl, toggle, store, details, node } = await graphCapabilityHarness(t, true, () => {
    if (++reads <= 2) return new Promise(resolve => pending.push(resolve));
    return okJson({ ...makeRichGraph(), revision: reads });
  });
  toggle(false); await settled(1);
  toggle(true); await settled();
  for (const release of pending.reverse()) release(okJson({ ...makeRichGraph(), revision: 'expired' }));
  await settled(1);
  assert.equal(reads, 3);
  assert.equal(cardEl._ontologyGraph.revision, 3);
  assert.equal(cardEl._ontologyReloading, false);
  assert.ok(node('orion-qa'));
  assert.deepEqual(store.listConceptLinks(), []);
  assert.deepEqual(details, []);
});

// Exercise pointerdown/up as well as click: a native sequence may outlast the
// short window used to keep the old hub stationary after an SVG rebuild.
for (const action of ['omitted drag click', 'native', 'ordinary', 'expired', 'other pointer', 'other location',
  'other type', 'other subject', 'third click', 'no first count', 'cancel', 'close', 'switch', 'search',
  'reload', 'camera reset', 'relocated node', 'keyboard', 'drag click', 'topic tab', 'active search',
  'stationary matrix', 'moved matrix', 'missing matrix', 'mouse click', 'missing press', 'different release', 'blur']) {
  test(`Graph pointer pair: ${action}`, async t => {
    const { node, cardEl, cardBody, details, pulses, flights, fakeDoc } = await graphJumpHarness(t);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const tick = ms => t.mock.timers.tick(ms);
    const id = 'company-server';
    const point = { button: 0, pointerId: 7, pointerType: 'mouse', clientX: 400, clientY: 280 };
    const control = key => cardBody.querySelector(`[data-testid="ontology-${key}"]`);
    const press = (target, coords = point) => target.dispatchEvent({ type: 'pointerdown', ...coords });
    const release = (type, coords = point) => fakeDoc.dispatchDocEvent({ type, ...coords });
    const click = (detail, target = node(id), coords = point) => {
      if (action.endsWith('matrix')) {
        target.getScreenCTM = () => action === 'missing matrix' ? null
          : { a: 1, b: 0, c: 0, d: 1, e: action === 'moved matrix' && detail === 2 ? 430 : 400, f: 280 };
      }
      if (detail !== 2 || action !== 'missing press') {
        press(target, coords);
        release('pointerup', action === 'different release' && detail === 2 ? { ...coords, pointerId: 8 } : coords);
      }
      const event = { type: 'click', ...coords, detail };
      if (action === 'mouse click') { delete event.pointerId; delete event.pointerType; }
      target.dispatchEvent(event);
      return target;
    };
    assert.equal(node(id).dataset.selected, 'true');
    if (action.endsWith('drag click')) {
      const dragged = node(id), before = dragged.getAttribute('transform');
      const moved = { ...point, clientX: point.clientX + 40 };
      press(dragged); release('pointermove', moved); release('pointerup', moved);
      assert.notEqual(dragged.getAttribute('transform'), before);
      if (action === 'drag click') {
        dragged.dispatchEvent({ type: 'click', ...moved, detail: 1 });
        dragged.dispatchEvent({ type: 'dblclick', ...moved, detail: 2 });
        assert.equal(node(id), dragged, 'no rebuild on drag click');
        assert.equal(details.length, 0);
      }
      tick(522);
    }
    const search = value => {
      const input = control('human-search');
      input.value = value; input.dispatchEvent({ type: 'input' });
    };
    if (action === 'active search') search('서버');
    const first = click(action === 'no first count' ? 2 : 1);
    assert.notEqual(node(id), first, 'the next first click must not be swallowed');
    assert.equal(details.length, 0);
    if (action === 'cancel') { press(node(id)); release('pointercancel'); }
    if (action === 'close') clickEl(control('graph-node-card-close'));
    if (action === 'switch') { clickEl(control('view-tab-list')); clickEl(control('view-tab-graph')); }
    if (action === 'camera reset') { clickEl(control('graph-zoom-in')); clickEl(control('graph-fit')); }
    if (action === 'search') { search('서버'); search(''); }
    if (action === 'blur') { press(node(id)); fakeDoc.defaultView.dispatchWinEvent({ type: 'blur' }); }
    if (action === 'topic tab') {
      const tab = cardBody.querySelectorAll('[data-testid="ontology-human-topic"]').find(n => n.dataset.subjectId === id);
      assert.ok(tab); clickEl(tab);
    }
    if (action === 'reload') await cardEl._ontologyReload();
    if (action === 'keyboard') node(id).dispatchEvent({ type: 'keydown', key: 'Enter' });
    if (action === 'relocated node') {
      // A different hub can move the projected node even with identical pointer coordinates.
      tick(511);
      const before = click(1, node('orion-qa')).getAttribute('transform');
      tick(511);
      assert.notEqual(node('orion-qa').getAttribute('transform'), before);
    } else tick(action.endsWith('drag click') ? 100 : action === 'ordinary' ? 450 : 511);
    const coords = { ...point };
    if (action === 'other location') coords.clientX += 30;
    if (action === 'other pointer') coords.pointerId++;
    if (action === 'other type') coords.pointerType = 'pen';
    const count = ['ordinary', 'expired'].includes(action) ? 1 : action === 'third click' ? 3 : 2;
    const target = node(['other subject', 'relocated node'].includes(action) ? 'orion-qa' : id);
    click(count, target, coords);
    const expected = ['native', 'ordinary', 'drag click', 'omitted drag click', 'stationary matrix', 'mouse click'].includes(action) ? 1 : 0;
    assert.equal(details.length, expected, 'promotion occurs on the second click, never on dblclick');
    if (expected) {
      assert.equal(node(id), target, 'promotion does not replace the active target');
      assert.equal(details[0].subjectId, id);
      assert.equal(details[0].graphJump, true);
    }
    target.dispatchEvent({ type: 'dblclick', ...coords, detail: 2 });
    assert.deepEqual([details.length, pulses.length, flights.length], [expected, expected, expected]);
  });
}

// The conversation is the chosen card when the hand goes to the map, so its first press also has the memory read again.
for (const what of ['topic', 'pair', 'drag', 'view', 'search']) test(`Graph press that has the memory read again: ${what}`, async t => {
  let reads = 0, memory = makeRichGraph();
  const { node, cardEl, cardBody, fakeDoc, details } = await graphJumpHarness(t, { loadBase: () => { reads++; return okJson(structuredClone(memory)); } });
  const view = name => cardBody.querySelector(`[data-testid="ontology-${name}"]`);
  const point = { button: 0, pointerId: 7, pointerType: 'mouse', isPrimary: true, clientX: 430, clientY: 240 };
  const press = async target => { target.dispatchEventWithPropagation({ type: 'pointerdown', ...point }); await settled(3); };
  const letGo = at => fakeDoc.dispatchDocEvent({ type: 'pointerup', ...point, ...at });
  // The browser gives the click to what was pressed, if that is still there.
  const tap = async (find, detail = 1) => { const pressed = find(); await press(pressed); letGo(); if (find() === pressed) pressed.dispatchEvent({ type: 'click', ...point, detail }); };
  const readAgain = async () => { for (let i = 0; i < 100 && reads < 2; i++) await settled(1); await settled(2); assert.equal(reads, 2); };
  const v2 = cardEl._ontologyState._mapV2, middle = node('company-server').getAttribute('transform');
  v2.lastAutoReloadAt = 0;
  if (what === 'topic') {
    await tap(() => node('orion-qa'));
    await readAgain();
    assert.equal(node('orion-qa').getAttribute('transform'), middle, 'the map turns to the topic that was pressed');
    assert.equal(view('graph-promote-frame').disabled, false, 'its cards can be put together');
    return;
  }
  if (what === 'pair') {
    await tap(() => node('orion-qa')); await tap(() => node('orion-qa'), 2);
    assert.deepEqual(details.map(d => d.subjectId), ['orion-qa']);
    return readAgain();
  }
  memory = makeRichGraph();
  memory.nodes.push(makeFact('f-new', 'company-server', '점검표는 금요일에 낸다'));
  if (what === 'drag') {
    const dot = node('orion-qa'), before = dot.getAttribute('transform');
    await press(dot);
    fakeDoc.dispatchDocEvent({ type: 'pointermove', ...point, clientX: 480 }); letGo({ clientX: 480 });
    assert.equal(node('orion-qa'), dot, 'nothing is drawn anew under the hand');
    assert.notEqual(dot.getAttribute('transform'), before);
    await readAgain();
    assert.ok(v2.graphNodeOffsets['orion-qa'].dx > 0, 'the dot stays where it was put');
  } else if (what === 'view') {
    await tap(() => view('view-tab-list'));
    assert.equal(v2.viewMode, 'list');
    await readAgain();
    assert.match(cardBody.textContent, /점검표는 금요일에 낸다/);
  } else {
    await press(view('human-search'));
    assert.equal(reads, 2, 'a field is written in at once, so nothing waits for it');
  }
});

for (const action of ['forgotten release', 'unmatched release', 'delayed first click', 'missing first press',
  'missing first click', 'new press', 'other release position', 'other click pointer', 'blur after up', 'close after up']) {
  test(`Graph release: ${action} cannot authorize a later click`, async t => {
    const { node, cardBody, fakeDoc, details, pulses, flights } = await graphJumpHarness(t);
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const tick = ms => t.mock.timers.tick(ms);
    const target = () => node('company-server');
    const point = { button: 0, pointerId: 7, pointerType: 'mouse', isPrimary: true, clientX: 430, clientY: 240 };
    const fire = (type, detail, props) => target().dispatchEventWithPropagation({ type, ...point, detail, ...props });
    const pressAndRelease = props => {
      for (const type of ['pointerdown', 'mousedown']) fire(type, 1, props);
      for (const type of ['pointerup', 'mouseup']) fakeDoc.dispatchDocEvent({ type, ...point, ...props });
    };
    const blurListeners = fakeDoc.defaultView.winListenerCount('blur');
    if (action !== 'missing first press') pressAndRelease();
    if (action === 'delayed first click') tick(60000);
    if (action !== 'missing first click') fire('click', 1);
    const orphan = ['forgotten release', 'unmatched release', 'new press'].includes(action);
    tick(orphan ? 105 : 511);
    pressAndRelease(action === 'other release position' ? { clientX: 460 } : {});
    if (orphan) tick(action === 'forgotten release' ? 60000 : 511);
    if (action === 'new press') pressAndRelease();
    if (action === 'blur after up') fakeDoc.defaultView.dispatchWinEvent({ type: 'blur' });
    if (action === 'close after up') clickEl(cardBody.querySelector('[data-testid="ontology-graph-node-card-close"]'));
    fire('click', 2, action === 'other click pointer' ? { pointerId: 8 } : {});
    fire('dblclick', 2);
    assert.deepEqual([details.length, pulses.length, flights.length], [0, 0, 0]);
    tick(511);
    pressAndRelease(); fire('click', 1);
    assert.equal(details.length, 0);
    tick(511);
    pressAndRelease(); fire('click', 2); fire('dblclick', 2);
    assert.equal(fakeDoc.defaultView.winListenerCount('blur'), blurListeners);
    assert.deepEqual([details.length, pulses.length, flights.length], [1, 1, 1]);
  });
}

for (const action of ['expired', 'one minute', 'blur', 'immediate blur', 'missing click', 'escape',
  'detached first', 'detached second', 'detached during pair']) {
  test(`Graph continuation: ${action} cannot seed or consume the next pointer pair`, async t => {
    const { node, cardEl, toggle, fakeDoc, details, pulses, flights } = await graphCapabilityHarness(t, true, () => okJson(makeRichGraph()));
    const current = () => node('company-server');
    const old = current();
    const detached = action.startsWith('detached');
    if (detached) {
      toggle(false); await settled(); assert.ok(!current());
      toggle(true); await settled(); assert.ok(current() && current() !== old);
    }
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const tick = ms => t.mock.timers.tick(ms);
    const point = { button: 0, pointerId: 7, pointerType: 'mouse', isPrimary: true, clientX: 430, clientY: 240 };
    const fire = (target, type, detail) => target.dispatchEventWithPropagation({ type, ...point, detail });
    const press = target => {
      for (const type of ['pointerdown', 'mousedown']) fire(target, type, 1);
      for (const type of ['pointerup', 'mouseup']) fakeDoc.dispatchDocEvent({ type, ...point });
    };
    const tap = () => { press(current()); fire(current(), 'click', 1); };
    const during = action === 'detached during pair';
    if (!detached || during) tap();
    assert.equal(details.length, 0);
    if (detached) {
      const live = current();
      press(old); fire(old, 'click', action === 'detached first' ? 1 : 2);
      assert.equal(current(), live, 'a detached handler cannot render an old graph over the new one');
    } else {
      tick(105); press(current());
      if (action.endsWith('blur')) fakeDoc.defaultView.dispatchWinEvent({ type: 'blur' });
      if (action !== 'immediate blur') tick(action === 'one minute' ? 60000 : 511);
      if (action !== 'missing click') fire(current(), 'click', 2);
      if (action === 'escape') cardEl.dispatchEvent({ type: 'keydown', key: 'Escape' });
    }
    assert.equal(details.length, 0);
    tick(40); tap();
    assert.equal(details.length, during ? 1 : 0, 'only a fresh pair promotes');
    if (!during) { tick(40); tap(); }
    fire(current(), 'dblclick', 2);
    assert.deepEqual([details.length, pulses.length, flights.length], [1, 1, 1]);
  });
}
