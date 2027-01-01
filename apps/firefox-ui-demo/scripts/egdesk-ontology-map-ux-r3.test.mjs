// Regression tests for Ontology Map UX defects A-D (T4 live tryout) and R3 Ontology-Code Links UI.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import * as Links from '../overlay/resources/surface/EGDeskSurfaceOntologyLinks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);

function okJson(body, { status = 200, profileId = PROFILE } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: {
      get: (name) => (String(name).toLowerCase() === 'x-egdesk-ontology-profile' ? profileId : null),
    },
  };
}

const settled = async (turns = 8) => {
  for (let i = 0; i < turns; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

function makeFakeDom({ width = 800, height = 580 } = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const makeNode = (tag, opts = {}) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const clsSet = new Set(String(opts.class || '').split(/\s+/).filter(Boolean));
    let _text = opts.textContent || '';
    const node = {
      tagName: String(tag).toUpperCase(),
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
      scrollWidth: width,
      scrollTop: 0,
      scrollLeft: 0,
      value: opts.value || '',
      get textContent() {
        if (!children.length) return _text;
        return children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        _text = String(v ?? '');
        for (const ch of children) ch.parentNode = null;
        children.length = 0;
      },
      classList: {
        add: (...cs) => cs.forEach((c) => clsSet.add(c)),
        remove: (...cs) => cs.forEach((c) => clsSet.delete(c)),
        contains: (c) => clsSet.has(c),
        toggle: (c, force) => (force === undefined ? (clsSet.has(c) ? clsSet.delete(c) : clsSet.add(c)) : (force ? clsSet.add(c) : clsSet.delete(c))),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => clsSet.add(c)); },
      getBoundingClientRect: () => ({ left: 0, top: 0, width, height: Math.max(260, height - 96), right: width, bottom: Math.max(260, height - 96) }),
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'string' || typeof child === 'number') {
          children.push({ nodeType: 3, textContent: String(child), parentNode: node });
          return child;
        }
        child.parentNode = node;
        child.ownerDocument = node.ownerDocument;
        children.push(child);
        return child;
      },
      append(...items) { for (const item of items) node.appendChild(item); },
      prepend(...items) { for (const item of items.reverse()) { if (item && typeof item === 'object') { item.parentNode = node; children.unshift(item); } } },
      remove() {
        if (!node.parentNode) return;
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
        node.parentNode = null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') node.className = String(v);
        if (k === 'hidden') node.hidden = true;
        if (k === 'disabled') node.disabled = true;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          node.dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === 'class') return node.className;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          if (Object.prototype.hasOwnProperty.call(node.dataset, camel)) return node.dataset[camel];
        }
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'hidden') node.hidden = false;
        if (k === 'disabled') node.disabled = false;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete node.dataset[camel];
        }
      },
      hasAttribute(k) { return attrs.has(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent(ev = {}) {
        const fullEv = { target: node, currentTarget: node, preventDefault() {}, stopPropagation() {}, ...ev };
        const prop = node[`on${fullEv.type}`];
        if (typeof prop === 'function') prop(fullEv);
        for (const fn of [...(listeners.get(fullEv.type) || [])]) fn(fullEv);
      },
      focus() { if (node.ownerDocument) node.ownerDocument.activeElement = node; },
      scrollIntoView() {},
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      matches(sel) {
        return sel.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
          const attrMatch = part.match(/^\[data-testid="([^"]+)"\]$/);
          if (attrMatch) return node.dataset?.testid === attrMatch[1];
          const clsMatch = part.match(/^\.([a-zA-Z0-9_-]+)$/);
          if (clsMatch) return clsSet.has(clsMatch[1]);
          const tagMatch = part.match(/^([a-zA-Z0-9_-]+)$/);
          if (tagMatch) return node.tagName === tagMatch[1].toUpperCase();
          return false;
        });
      },
      closest(sel) {
        let cur = node;
        while (cur) {
          if (typeof cur.matches === 'function' && cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (ch.nodeType === 3) continue;
            if (ch.matches?.(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    if (opts.style && typeof opts.style === 'object') Object.assign(node.style, opts.style);
    for (const [k, v] of Object.entries(opts)) {
      if (v === undefined || v === null) continue;
      if (k === 'class' || k === 'id' || k === 'style' || k === 'data' || k === 'textContent' || k === 'value') continue;
      if (k.startsWith('on') && typeof v === 'function') {
        node[k] = v;
      } else if (k === 'hidden') {
        node.hidden = Boolean(v);
      } else if (k === 'disabled') {
        node.disabled = Boolean(v);
      } else {
        node.setAttribute(k, v);
      }
    }
    return node;
  };
  const fakeWin = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };
  const fakeDoc = {
    activeElement: null,
    defaultView: fakeWin,
    documentElement: makeNode('html'),
    createElement: (tag) => { const n = makeNode(tag); n.ownerDocument = fakeDoc; return n; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    querySelectorAll: () => [],
  };
  const el = (tag, opts = {}, ...kids) => {
    const node = makeNode(tag, opts);
    node.ownerDocument = fakeDoc;
    for (const k of kids) {
      if (Array.isArray(k)) k.forEach((sub) => node.appendChild(sub));
      else node.appendChild(k);
    }
    return node;
  };
  const cardEl = el('article', { class: 'egd-canvas-card egd-ontology-card', id: 'egd-ontology-card-1' });
  const identitySlot = el('div', { class: 'egd-card-identity' });
  const cardBody = el('div', { class: 'egd-ontology-body' });
  cardEl.appendChild(identitySlot);
  cardEl.appendChild(cardBody);
  return { el, fakeDoc, fakeWin, cardEl, identitySlot, cardBody };
}

function clickEl(node, extra = {}) {
  assert.ok(node, 'target element must exist');
  node.dispatchEvent({ type: 'click', detail: 1, button: 0, clientX: 400, clientY: 300, ...extra });
}

function buildProductFixture({ extraSourcePeers = 0 } = {}) {
  const concepts = [
    ['egdesk.card', '카드', 'Card'],
    ['source.ref', '원본 참조', 'SourceRef'],
    ['architecture.runtime', '실행 환경', 'Architecture Runtime'],
    ['egdesk.agenda', '보드', 'Board'],
    ['egdesk.desk', '책상', 'Desk'],
    ['egdesk.ontology', '이지데스크 온톨로지', 'EGDesk Ontology'],
    ['chat.runtime', '채팅 실행 구성', 'Chat Runtime'],
    ['memory.history', '과거 기록', 'History'],
    ['structured.result', '구조화된 결과', 'Structured Result'],
    ['chat.memory', '대화 기억', 'Chat Memory'],
    ['runtime.layer', '실행 계층', 'Runtime Layer'],
    ['runtime.actor', '실행 주체', 'Actor'],
    ['storage.view', '저장 관점', 'Storage View'],
    ['real.world', '현실 세계', 'Real World'],
    ['present.state', '현재 상태', 'Present State'],
  ];
  for (let i = 1; i <= extraSourcePeers; i += 1) {
    concepts.push([`extra.concept.${i}`, `추가 개념 ${String(i).padStart(2, '0')}`, `Extra Concept ${i}`]);
  }
  const nodes = concepts.map(([id, label, orig]) => ({
    id,
    label,
    type: 'product_concept',
    layer: 'virtual',
    aliases: [orig],
    path: `ontology/concepts/${id}.md`,
    ontologyPath: `concepts/${id}.md`,
    relations: {},
    relationEdges: [],
    occurrences: [],
    referenceEdges: [],
  }));
  const edges = [
    { id: 'e-card-source', source: 'egdesk.card', target: 'source.ref', relation: 'binds' },
    { id: 'e-runtime-card', source: 'architecture.runtime', target: 'egdesk.card', relation: 'wiki_link' },
    { id: 'e-card-board-used', source: 'egdesk.card', target: 'egdesk.agenda', relation: 'used_by' },
    { id: 'e-board-card-contains', source: 'egdesk.agenda', target: 'egdesk.card', relation: 'contains' },
    { id: 'e-card-desk-inside', source: 'egdesk.card', target: 'egdesk.desk', relation: 'operates_inside' },
    { id: 'e-desk-card-contains', source: 'egdesk.desk', target: 'egdesk.card', relation: 'contains' },
    { id: 'e-onto-card-defines', source: 'egdesk.ontology', target: 'egdesk.card', relation: 'defines' },
    { id: 'e-onto-card-wiki', source: 'egdesk.ontology', target: 'egdesk.card', relation: 'wiki_link' },
    { id: 'e-chat-card-uses', source: 'chat.runtime', target: 'egdesk.card', relation: 'uses' },
    // 12 more direct neighbors of source.ref (total 13 direct neighbors including egdesk.card)
    { id: 'e-actor-source', source: 'runtime.actor', target: 'source.ref', relation: 'receives_constraints_from' },
    { id: 'e-board-source', source: 'egdesk.agenda', target: 'source.ref', relation: 'uses' },
    { id: 'e-desk-source', source: 'egdesk.desk', target: 'source.ref', relation: 'uses' },
    { id: 'e-onto-source', source: 'egdesk.ontology', target: 'source.ref', relation: 'wiki_link' },
    { id: 'e-chatmem-source', source: 'chat.memory', target: 'source.ref', relation: 'uses' },
    { id: 'e-storage-source-uses', source: 'storage.view', target: 'source.ref', relation: 'uses' },
    { id: 'e-storage-source-vis', source: 'storage.view', target: 'source.ref', relation: 'visualizes' },
    { id: 'e-layer-source', source: 'runtime.layer', target: 'source.ref', relation: 'uses' },
    { id: 'e-result-source', source: 'structured.result', target: 'source.ref', relation: 'uses' },
    { id: 'e-world-source-binds', source: 'source.ref', target: 'real.world', relation: 'binds' },
    { id: 'e-world-source-rep', source: 'real.world', target: 'source.ref', relation: 'represented_by' },
    { id: 'e-runtime-source', source: 'architecture.runtime', target: 'source.ref', relation: 'binds' },
    { id: 'e-history-source', source: 'source.ref', target: 'memory.history', relation: 'binds' },
    { id: 'e-present-source', source: 'present.state', target: 'source.ref', relation: 'binds' },
  ];
  for (let i = 1; i <= extraSourcePeers; i += 1) {
    edges.push({
      id: `e-extra-source-${i}`,
      source: `extra.concept.${i}`,
      target: 'source.ref',
      relation: 'uses',
    });
  }
  return {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes,
    edges,
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    productAccess: {
      nodes: nodes.map((n) => n.id),
      edges: edges.map((e) => e.id),
    },
  };
}

async function mountProductZone(t, { fixture, codeLinksOn = false, fetchHandler = null, width = 800, height = 580, codeActions = {}, startOpen = true } = {}) {
  const dom = makeFakeDom({ width, height });
  const prevFetch = globalThis.fetch;
  const prevDoc = globalThis.document;
  const cleanups = [];
  const requests = [];
  globalThis.document = dom.fakeDoc;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    requests.push({ url: u, opts });
    if (u.endsWith('egdesk-ontology-binding.json')) return okJson({ version: 1, profileId: PROFILE, token: TOKEN });
    if (fetchHandler) {
      const handled = await fetchHandler(u, opts);
      if (handled) return handled;
    }
    if (u.includes('/v1/agent-wiki/index')) return okJson({ ok: true, agentId: 'agent-main', items: [], aclEpoch: 1, stateEpoch: 1, quarantinedCount: 0 });
    if (u.includes('/v1/agent-wiki/health')) return okJson({ ok: true, agentId: 'agent-main', aclEpoch: 1, stateEpoch: 1, health: {} });
    return okJson(fixture);
  };
  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.fetch = prevFetch;
    globalThis.document = prevDoc;
  });
  const zone = createOntologyZone({
    ...codeActions,
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
    allocCardSeq: () => 1,
    el: dom.el,
    svgEl: dom.el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    onLoadResourceTimeline: async () => ({ nodes: [] }),
    ontologyRecordLinks: {
      copyText: codeActions.copyText,
      openCodeLinkMessage: codeActions.openCodeLinkMessage,
      hasCodeLinkMessage: codeActions.hasCodeLinkMessage,
      mapV2Module: () => MapV2,
      linksModule: () => Links,
      designOn: () => true,
      humanMapOn: () => true,
      ...(codeLinksOn ? { codeLinksOn: () => true } : {}),
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width, height }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({ kind: 'ontology-map' }),
    syncOntologyPresentationState() {},
    spawnDeskWindowShell: () => ({
      root: dom.cardEl,
      slots: { identity: dom.identitySlot, content: dom.cardBody },
      onResize() {},
      registerCleanup: (fn) => cleanups.push(fn),
    }),
  });
  if (startOpen) {
    const open = await zone.spawnOntologyMapCard.prepareProduct({ subjectId: 'egdesk.card', relatedId: 'source.ref' });
    assert.ok(open, 'prepareProduct should succeed for card -> source.ref');
    open();
    await settled();
  }
  const byTest = (id) => dom.cardBody.querySelector(`[data-testid="ontology-${id}"]`);
  const allByTest = (id) => dom.cardBody.querySelectorAll(`[data-testid="ontology-${id}"]`);
  return { ...dom, zone, requests, byTest, allByTest };
}

test('Defect A: switching to 기억 (wiki) and 목록 tabs preserves top relation heading and meaning sentence', async (t) => {
  const fixture = buildProductFixture();
  const h = await mountProductZone(t, { fixture });

  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '카드 → 원본 참조 · 원본 참조 연결');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '카드를 원본 참조로 실제 자료에 연결합니다.');

  // Switch to 기억 (wiki) tab with 0 records
  clickEl(h.byTest('view-tab-wiki'));
  await settled();
  assert.equal(h.byTest('agent-wiki-empty') !== null, true, 'empty agent wiki state shown');
  assert.match(h.byTest('agent-wiki-status')?.textContent || '', /기록 0건/);
  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '카드 → 원본 참조 · 원본 참조 연결');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '카드를 원본 참조로 실제 자료에 연결합니다.');

  // Switch to 목록 tab and back to 그래프 tab
  clickEl(h.byTest('view-tab-list'));
  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '카드 → 원본 참조 · 원본 참조 연결');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '카드를 원본 참조로 실제 자료에 연결합니다.');

  clickEl(h.byTest('view-tab-graph'));
  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '카드 → 원본 참조 · 원본 참조 연결');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '카드를 원본 참조로 실제 자료에 연결합니다.');
});

test('Defect B: selecting relations in left list keeps list order fixed and updates natural Korean meaning', async (t) => {
  const fixture = buildProductFixture();
  const h = await mountProductZone(t, { fixture });

  const rowKeys = () => h.allByTest('graph-relation').map((btn) => `${btn.dataset.peer}:${btn.dataset.relation}`);
  const initialOrder = rowKeys();
  assert.equal(initialOrder[0], 'source.ref:binds', 'initial default order leads with pinned source.ref');
  assert.ok(initialOrder.length >= 9);
  const peerCount = new Set(h.allByTest('graph-relation').map(btn => btn.dataset.peer)).size;
  assert.ok(peerCount < initialOrder.length, 'at least one peer is connected in more than one way');
  assert.equal(h.byTest('graph-node-card-counts')?.textContent, `연결 대상 ${peerCount}개 · 관계 ${initialOrder.length}개`);
  assert.equal(h.byTest('graph-open-list')?.textContent, '목록으로 보기');

  // Click 실행 환경 ← 문서 참조 (wiki_link)
  const runtimeRow = h.allByTest('graph-relation').find((btn) => btn.dataset.peer === 'architecture.runtime' && btn.dataset.relation === 'wiki_link');
  assert.ok(runtimeRow);
  clickEl(runtimeRow);
  assert.deepEqual(rowKeys(), initialOrder, 'clicking a relation keeps the left list order fixed in place');
  assert.equal(h.allByTest('graph-relation').find((btn) => btn.dataset.peer === 'architecture.runtime')?.getAttribute('aria-pressed'), 'true');
  assert.equal(h.allByTest('graph-relation')[0].getAttribute('aria-pressed'), 'false');
  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '실행 환경 → 카드 · 문서 참조');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '실행 환경 문서에서 카드를 참고합니다.');

  // Click 보드 → 사용 주체 (used_by)
  const boardUsedBy = h.allByTest('graph-relation').find((btn) => btn.dataset.peer === 'egdesk.agenda' && btn.dataset.relation === 'used_by');
  assert.ok(boardUsedBy);
  clickEl(boardUsedBy);
  assert.deepEqual(rowKeys(), initialOrder, 'selecting another row still preserves original order');
  assert.equal(h.byTest('graph-relation-heading')?.querySelector('h2')?.textContent, '카드 → 보드 · 사용 주체');
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '보드가 카드를 사용합니다.');

  // Click 이지데스크 온톨로지 ← 정의 (defines)
  const definesRow = h.allByTest('graph-relation').find((btn) => btn.dataset.peer === 'egdesk.ontology' && btn.dataset.relation === 'defines');
  assert.ok(definesRow);
  clickEl(definesRow);
  assert.deepEqual(rowKeys(), initialOrder);
  assert.equal(h.byTest('graph-relation-meaning')?.textContent, '이지데스크 온톨로지가 카드 개념을 정의합니다.');

  // Edge description/summary overrides default template and unknown relation keys never leak raw snake_case
  assert.equal(
    MapV2.ONTOLOGY_AGENCY_TEXT.productRelationMeaning({
      relation: 'custom_internal_key',
      description: '사용자 정의 관계 설명입니다.',
      sourceLabel: '카드',
      targetLabel: '보드',
    }),
    '사용자 정의 관계 설명입니다.',
  );
  const fallback = MapV2.ONTOLOGY_AGENCY_TEXT.productRelationMeaning({
    relation: 'custom_internal_key',
    sourceLabel: '카드',
    targetLabel: '보드',
  });
  assert.ok(fallback && fallback.includes('카드') && fallback.includes('보드'));
  assert.doesNotMatch(fallback, /custom_internal_key/);
});

test('Defect C: graph node click syncs left list immediately, pins focus & related in topic strip, and aligns list tab pills with explicit 더 보기', async (t) => {
  const fixture = buildProductFixture();
  const h = await mountProductZone(t, { fixture });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 20000 });

  const sourceDot = h.allByTest('graph-node').find((n) => n.dataset.nodeId === 'source.ref');
  assert.ok(sourceDot);
  const transformBefore = sourceDot.getAttribute('transform');

  // Click 원본 참조 circle in graph -> immediate frame 0 check BEFORE timer ticks!
  clickEl(sourceDot);
  const immediateRows = h.allByTest('graph-relation');
  assert.ok(immediateRows.length >= 13, `expected immediate full left list on frame 0, got ${immediateRows.length}`);
  assert.equal(immediateRows[0].dataset.peer, 'egdesk.card');
  const immediateKeys = immediateRows.map((btn) => btn.dataset.relationKey);
  assert.equal(
    h.allByTest('graph-node').find((n) => n.dataset.nodeId === 'source.ref')?.getAttribute('transform'),
    transformBefore,
    'dot stays steady during double-click recognition window',
  );

  // Top subject strip immediately puts focused 원본 참조 first and related 카드 second with scrollLeft 0
  const topicIds = h.allByTest('human-topic').map((btn) => btn.dataset.subjectId);
  assert.deepEqual(topicIds.slice(0, 2), ['source.ref', 'egdesk.card'], 'core focused and related concepts stay visible at start of topic row');
  assert.equal(h.byTest('human-topics')?.scrollLeft, 0);

  // After double-click timer expires, left list stays completely stable without jumping
  t.mock.timers.tick(600);
  assert.deepEqual(h.allByTest('graph-relation').map((btn) => btn.dataset.relationKey), immediateKeys);
  t.mock.timers.reset();

  // Switch to 목록 tab: all 13 direct neighbors of source.ref appear as pills (not capped at 9!)
  clickEl(h.byTest('view-tab-list'));
  const listChips = h.allByTest('human-related-chip');
  assert.equal(listChips.length, 13, 'list tab shows all 13 direct neighbors matching the graph');
  assert.equal(listChips[0].dataset.subjectId, 'egdesk.card');
  assert.equal(h.byTest('human-related-more'), null, 'no overflow toggle when all 13 fit under limit');

  // Dense hub (> 18 direct neighbors) shows explicit 더 보기 (+N) toggle and expands/collapses cleanly
  const denseFixture = buildProductFixture({ extraSourcePeers: 9 }); // 13 + 9 = 22 direct neighbors
  const dense = await mountProductZone(t, { fixture: denseFixture });
  clickEl(dense.allByTest('graph-node').find((n) => n.dataset.nodeId === 'source.ref'));
  clickEl(dense.byTest('view-tab-list'));
  assert.equal(dense.allByTest('human-related-chip').length, 18);
  const moreBtn = dense.byTest('human-related-more');
  assert.ok(moreBtn, 'dense hub renders explicit 더 보기 toggle');
  assert.equal(moreBtn.textContent, '더 보기 (+4)');
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');

  clickEl(moreBtn);
  assert.equal(dense.allByTest('human-related-chip').length, 22, 'clicking 더 보기 reveals all 22 direct neighbors');
  assert.equal(dense.byTest('human-related-more')?.textContent, '접기');
  assert.equal(dense.byTest('human-related-more')?.getAttribute('aria-expanded'), 'true');

  clickEl(dense.byTest('human-related-more'));
  assert.equal(dense.allByTest('human-related-chip').length, 18);
});

test('T13: scrolling to a late relation survives the graph settling and selecting it, but not a change of subject', async (t) => {
  const h = await mountProductZone(t, { fixture: buildProductFixture({ extraSourcePeers: 9 }) });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 20000 });
  const list = () => h.byTest('graph-node-card-scroll');
  const dot = id => h.allByTest('graph-node').find(n => n.dataset.nodeId === id);
  clickEl(dot('source.ref'));
  assert.ok(h.allByTest('graph-relation').length >= 22);
  list().scrollTop = 320;
  t.mock.timers.tick(600);
  assert.equal(list().scrollTop, 320);
  const last = h.allByTest('graph-relation').at(-1);
  clickEl(last, { detail: 0 });
  assert.equal(list().scrollTop, 320, 'the focused row remains in view after rebuilding the list');
  assert.equal(h.allByTest('graph-relation').at(-1).getAttribute('aria-pressed'), 'true');
  assert.equal(list().style.overscrollBehaviorY, 'contain');
  clickEl(dot(last.dataset.peer));
  assert.equal(h.byTest('graph-node-card').dataset.nodeId, last.dataset.peer);
  assert.equal(list().scrollTop, 0);
});

test('Defect D: openFileFromUserAction prefers visible free space for empty file card and bounds camera pan to protect open Ontology Map', () => {
  const surfaceSource = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const extract = (startMarker, endMarker) => {
    const a = surfaceSource.indexOf(startMarker);
    const b = surfaceSource.indexOf(endMarker, a);
    assert.ok(a > 0 && b > a, `missing slice ${startMarker}`);
    return surfaceSource.slice(a, b);
  };
  const placementSrc = extract('  function resolveCanvasCardPlacement(kind, options = {}) {', '  // Cycle 12 (EGDeskWorkPlacement.sys.mjs).');
  const revealSrc = extract('  function revealPlacedCanvasCard(card, placement, options = {}) {', '\n  // The opening Chat card');
  const openFileSrc = extract('  function openFileFromUserAction() {', '\n  let ideProjectIntent = 0;');

  const safeWorld = { left: 100, top: 72, right: 1416, bottom: 816 };
  const safeClient = { left: 100, top: 72, right: 1416, bottom: 816 };

  // Case 1 (Desk 2 layout): Table card on top-left + Ontology Map on right. Full 720x540 File does not fit,
  // but initial empty 360x240 File DOES fit below Table card -> placed inView with 0 camera shift.
  const tableCard = { id: 'table-1', isConnected: true, hidden: false, dataset: {}, classList: { contains: () => false }, rect: { x: 130, y: 190, width: 440, height: 220 } };
  const ontoCard = { id: 'onto-1', isConnected: true, hidden: false, dataset: {}, classList: { contains: (c) => c === 'egd-ontology-card' }, rect: { x: 600, y: 108, width: 800, height: 690 } };
  const deskCards = [tableCard, ontoCard];
  const state1 = { zoom: 1, zoomTarget: 1, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, activeEntityId: null, panModifier: false, surface: { restoring: false }, agenda: { restoreInProgress: false } };
  const pans1 = [];
  state1.setCanvasPanTarget = (p) => { pans1.push(p); state1.panTarget = p; };
  const timers1 = [];
  const doc1 = {
    activeElement: null,
    documentElement: { getAttribute: () => '0' },
    querySelector: (sel) => (sel === '.egd-file-card' ? deskCards.find((c) => c.classList.contains('egd-file-card')) || null : null),
    querySelectorAll: () => deskCards,
  };
  let placedResult = null;
  const run1 = new Function(
    'document', 'state', 'window', 'SurfaceState', 'safeViewportWorldRect', 'safeViewportRect', 'persistentEntityGeometry', 'viewportToCanvasPoint', 'spawnFileCard',
    `${placementSrc}\n${revealSrc}\n${openFileSrc}\nreturn { openFileFromUserAction, resolveCanvasCardPlacement, revealPlacedCanvasCard };`,
  );
  const api1 = run1(
    doc1,
    state1,
    { setTimeout: (fn) => timers1.push(fn) },
    SurfaceState,
    () => safeWorld,
    () => safeClient,
    (el) => el.rect,
    (x, y) => ({ x, y }),
    () => {
      placedResult = api1.resolveCanvasCardPlacement('file', {});
      const emptyCard = {
        id: 'file-1',
        isConnected: true,
        hidden: false,
        dataset: {},
        classList: { contains: (c) => c === 'egd-file-card' },
        rect: { x: placedResult.x, y: placedResult.y, width: Math.min(placedResult.width, 360), height: Math.min(placedResult.height, 240) },
        _fileReady: Promise.resolve(true),
      };
      deskCards.push(emptyCard);
      api1.revealPlacedCanvasCard(emptyCard, placedResult, {});
      return emptyCard;
    },
  );
  api1.openFileFromUserAction();
  for (const fn of timers1) fn();
  assert.equal(placedResult.inView, true, 'empty file card fits in visible free space below table card');
  assert.ok(placedResult.x >= safeWorld.left && placedResult.x + 360 <= safeWorld.right);
  assert.ok(placedResult.y >= safeWorld.top && placedResult.y + 240 <= safeWorld.bottom);
  assert.equal(pans1.length, 0, 'camera does not shift when empty file card fits in visible space');

  // Case 2 (Crowded viewport): even 360x240 must open outside safe to the left, and Ontology Map sits near the right edge.
  // Conservative pan clamps dx so Ontology Map right edge is NEVER pushed past safeClient.right!
  const crowdedLeft = { id: 'card-l', isConnected: true, hidden: false, dataset: {}, classList: { contains: () => false }, rect: { x: 110, y: 80, width: 470, height: 720 } };
  const crowdedOnto = { id: 'onto-2', isConnected: true, hidden: false, dataset: {}, classList: { contains: (c) => c === 'egd-ontology-card' }, rect: { x: 604, y: 90, width: 800, height: 710 } };
  const cards2 = [crowdedLeft, crowdedOnto];
  const state2 = { zoom: 1, zoomTarget: 1, pan: { x: 0, y: 0 }, panTarget: { x: 0, y: 0 }, activeEntityId: null, panModifier: false, surface: { restoring: false }, agenda: { restoreInProgress: false } };
  const pans2 = [];
  state2.setCanvasPanTarget = (p) => { pans2.push(p); state2.panTarget = p; };
  const timers2 = [];
  const doc2 = {
    activeElement: null,
    documentElement: { getAttribute: () => '0' },
    querySelector: () => null,
    querySelectorAll: () => cards2,
  };
  let placed2 = null;
  const api2 = run1(
    doc2,
    state2,
    { setTimeout: (fn) => timers2.push(fn) },
    SurfaceState,
    () => safeWorld,
    () => safeClient,
    (el) => el.rect,
    (x, y) => ({ x, y }),
    () => {
      placed2 = api2.resolveCanvasCardPlacement('file', {});
      const emptyCard = {
        id: 'file-2',
        isConnected: true,
        hidden: false,
        dataset: {},
        classList: { contains: (c) => c === 'egd-file-card' },
        rect: { x: placed2.x, y: placed2.y, width: Math.min(placed2.width, 360), height: Math.min(placed2.height, 240) },
        _fileReady: Promise.resolve(true),
      };
      cards2.push(emptyCard);
      api2.revealPlacedCanvasCard(emptyCard, placed2, {});
      return emptyCard;
    },
  );
  api2.openFileFromUserAction();
  for (const fn of timers2) fn();
  assert.equal(placed2.preserveVisibleCards, true);
  const finalOntoRight = crowdedOnto.rect.x + crowdedOnto.rect.width + state2.panTarget.x;
  const finalOntoLeft = crowdedOnto.rect.x + state2.panTarget.x;
  assert.ok(finalOntoRight <= safeClient.right + 1, `Ontology Map right (${finalOntoRight}) must not be clipped past safe right (${safeClient.right})`);
  assert.ok(finalOntoLeft >= safeClient.left - 1, `Ontology Map left (${finalOntoLeft}) must stay inside safe left`);
});

test('코드 근거는 하나로 식별되는 사용자 발언만 열고 자동 재개나 중복 행으로 가지 않는다', () => {
  const source = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const start = source.indexOf('  function openCodeLinkMessage(');
  const message = { id: 'm', localMessageId: 'local', role: 'user' };
  const thread = { id: 't', messages: [message] }, state = { codex: { threads: [thread] } };
  const opened = [], timers = [];
  const open = new Function('state', 'window', 'ChatState', 'openCodexThreadFromRailSearch',
    source.slice(start, source.indexOf('\n  }', start) + 4) + '\nreturn openCodeLinkMessage;')(
    state, { setTimeout: fn => timers.push(fn) },
    { awaitResumeMessageView: m => m.resume, systemNoticeMessageView: m => m.notice }, id => opened.push(id));
  assert.equal(open('local', { checkOnly: true }), true);
  assert.equal(state.codex.revealMessage, undefined);
  assert.equal(open('local'), true);
  assert.deepEqual(state.codex.revealMessage, { threadId: 't', messageId: 'm' });
  timers.pop()();
  assert.equal(state.codex.revealMessage, null);
  thread.messages.unshift({ role: 'assistant', id: 'm' });
  assert.equal(open('local'), false);
  thread.messages.shift();
  for (const prop of ['resume', 'notice', 'deleted']) {
    message[prop] = true;
    assert.equal(open('m'), false);
    delete message[prop];
  }
  state.codex.threads.push({ id: 'other', messages: [{ ...message }] });
  assert.equal(open('m'), false);
  assert.deepEqual(opened, ['t']);
});

test('파일 조회만으로 지도를 만들지 않고 선택한 개념을 열 때 처음 표시한다', async t => {
  const file = { boardId: 'b', projectId: 'p', rootId: 'r', relativePath: 'example.mjs' };
  const links = [{ id: 'one', conceptId: 'egdesk.card', conceptTitle: 'Card', relation: 'implemented_in' }];
  let shown;
  const h = await mountProductZone(t, {
    fixture: buildProductFixture(), codeLinksOn: true, startOpen: false,
    codeActions: { deskOntologyCard: () => shown, revealOpenCanvasCard: card => { shown = card; } },
    fetchHandler: url => url.includes('/for-file?') ? okJson({ ...file, links }) : null,
  });
  const [entry] = await h.zone.fileConcepts(file, () => true);
  assert.equal(h.cardEl._ontologyGraph, undefined);
  assert.equal(await entry.open(), true);
  await settled();
  assert.equal(shown, h.cardEl);
  assert.equal(shown._ontologyNavigation().view.humanSubjectId, 'egdesk.card');
});

test('프로젝트 파일의 공개 개념만 모아 보여 주고 보드, 연결과 프로필이 그대로일 때 같은 기억 지도에서 연다', async t => {
  const file = { boardId: 'b1', projectId: 'p1', rootId: 'r1', relativePath: 'src/한글 & #1.mjs' };
  const link = { id: 'link:1', conceptId: 'egdesk.desk', conceptTitle: 'Desk', relation: 'documented_in',
    confirmation: 'proposed', status: 'stale' };
  const links = [link, { ...link, id: 'link:2', confirmation: 'confirmed', status: 'active', relation: 'tested_by' },
    { ...link, id: 'link:3', conceptId: 'egdesk.card', conceptTitle: undefined }];
  let existing, mode = 'ok', active = true, revealed = 0, reads = 0;
  const h = await mountProductZone(t, {
    fixture: buildProductFixture(), codeLinksOn: true,
    codeActions: {
      deskOntologyCard: () => existing,
      revealOpenCanvasCard: card => { assert.equal(card, existing); revealed++; },
    },
    fetchHandler: (url, opts) => {
      if (url.includes('/ontology/code-links?')) return okJson({ links: [] });
      if (!url.includes('/ontology/code-links/for-file?')) return null;
      reads++;
      assert.deepEqual(Object.fromEntries(new URL(url).searchParams), file);
      assert.equal(opts.method, 'GET');
      assert.equal(opts.credentials, 'omit');
      assert.equal(opts.redirect, 'error');
      assert.equal(opts.headers['X-EGDesk-Ontology-Profile'], PROFILE);
      assert.equal(opts.headers['X-EGDesk-Ontology-Token'], TOKEN);
      if (mode === 'switch') active = false;
      return okJson({ ...file, rootId: mode === 'other' ? 'r2' : 'r1', links: mode === 'unlinked' ? [] : links },
        { profileId: mode === 'missing' ? null : mode === 'profile' ? 'c'.repeat(64) : PROFILE });
    },
  });
  existing = h.cardEl;
  const lookup = () => h.zone.fileConcepts(file, () => active);
  const before = existing._ontologyNavigation().view;
  assert.equal(await h.zone.fileConcepts({ ...file, relativePath: '../elsewhere' }, () => true), null);
  assert.equal(reads, 0);
  for (mode of ['missing', 'profile', 'other']) assert.equal(await lookup(), null);
  mode = 'ok';
  const rows = await lookup();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, '책상');
  assert.equal(rows[0].detail, '문서 · 제안 · 오래됨 / 시험 · 확정됨');
  for (mode of ['unlinked', 'profile', 'other', 'switch']) {
    assert.equal(await rows[0].open(), false);
    assert.deepEqual(existing._ontologyNavigation().view, before);
  }
  assert.equal(revealed, 0);
  mode = 'ok';
  assert.equal(await rows[0].open(), false);
  active = true;
  assert.equal(await (await lookup())[0].open(), true);
  await settled();
  assert.equal(revealed, 1);
  const view = existing._ontologyNavigation().view;
  assert.equal(view.productFocus, true);
  assert.equal(view.humanSubjectId, 'egdesk.desk');
  assert.equal(view.graphSelectedNodeId, 'egdesk.desk');
  assert.equal(view.graphCardOpen, true);
});

test('기억 지도와 목록에서 코드 경로를 복사하고 현재 보드에서 확인한 파일과 줄만 연다', async t => {
  const copied = [], opened = [], requests = [];
  const relativePath = 'src/' + 'module/'.repeat(45) + '화면.mjs';
  const target = { boardId: 'board-1', selectionRevision: 1 };
  const location = { boardId: target.boardId, projectId: 'p1', rootId: 'r1', relativePath, line: 42 };
  let mode = 'open';
  const h = await mountProductZone(t, {
    fixture: buildProductFixture(), codeLinksOn: true,
    codeActions: {
      getProjectTarget: () => mode === 'none' ? null : { ...target },
      fileOpenAsked: () => 12,
      openBoardProjectFileAt: async (...args) => { opened.push(args); return { status: 'opened' }; },
      copyText: text => { copied.push(text); return true; },
    },
    fetchHandler: (url, opts) => {
      if (url.includes('/ontology/code-links?')) return okJson({ links: [
        { id: 'cl-one', filePath: relativePath, symbolName: 'main', confirmation: 'proposed' },
        { id: 'cl-two', filePath: '../outside.mjs' }, { id: 'cl-three', filePath: '/tmp/outside' },
      ] });
      if (!url.includes('/ontology/code-links/')) return null;
      requests.push([new URL(url).pathname, new URL(url).searchParams.get('boardId'), opts.method, opts.headers['X-EGDesk-Ontology-Profile']]);
      if (mode === 'switch') target.selectionRevision++;
      if (mode === 'wrong') return okJson({ code: 'CODE_LINK_OTHER_REPO' }, { status: 409 });
      return okJson({ location });
    },
  });
  await settled();
  assert.equal(h.allByTest('code-link-open').length, 1);
  clickEl(h.byTest('code-link-copy'));
  assert.deepEqual(copied, [relativePath]);
  assert.equal(requests.length, 0);
  for (mode of ['none', 'switch', 'wrong']) {
    clickEl(h.byTest('code-link-open'));
    await settled();
    assert.match(h.byTest('code-link-feedback').textContent, /보드|저장소/);
    assert.equal(opened.length, 0);
  }
  mode = 'open';
  for (const list of [false, true]) {
    if (list) { clickEl(h.byTest('view-tab-list')); await settled(); }
    clickEl(h.byTest('code-link-open'));
    clickEl(h.byTest('code-link-open'));
    await settled();
    assert.deepEqual(opened.at(-1)?.[0], { relativePath, line: 42 });
    assert.deepEqual(opened.at(-1)[1].expectedProject, { boardId: 'board-1', projectId: 'p1', rootId: 'r1' });
    assert.equal(opened.at(-1)[1].allowPicker, false);
    assert.equal(opened.at(-1)[1].asked, 12);
    assert.equal(h.byTest('code-link-confirm'), null, '근거 없는 제안은 파일을 열어도 확정할 수 없다');
    assert.match(h.byTest('code-link-hint').textContent, /대화 근거/);
  }
  assert.equal(opened.length, 2);
  assert.deepEqual(requests, Array(4).fill(['/ontology/code-links/cl-one/location', 'board-1', 'GET', PROFILE]));
});

test('대화 근거 재확인은 인용이나 빈 ID를 노출하지 않고 확정 범위를 유지한다', async t => {
  const base = { status: 'active', confirmation: 'proposed', basis: 'chat:local-1 비공개 인용',
    commitSha: 'abcdef12', updatedAt: '2026-12-31T14:50:00.000Z' };
  const links = [{ basis: 'chat: 비공개 인용' }, { status: 'stale' }, { confirmation: 'confirmed' },
    { commitSha: null }, { updatedAt: null }, { basis: '검토 기록' }]
    .map((overrides, i) => ({ ...base, ...overrides, id: 'ref-' + i, filePath: 'src/' + i + '.js' }));
  const checks = [];
  const h = await mountProductZone(t, {
    fixture: buildProductFixture(), codeLinksOn: true,
    codeActions: {
      fetchCodeLinks: () => links,
      hasCodeLinkMessage(id) { checks.push(id); return true; },
      openCodeLinkMessage: () => false,
    },
  });
  await settled();
  const section = h.byTest('code-links');
  assert.deepEqual(checks, []);
  assert.doesNotMatch(section.textContent, /비공개 인용|chat:|local-1/);
  for (const details of section.querySelectorAll('details')) {
    details.open = true;
    details.dispatchEvent({ type: 'toggle' });
  }
  assert.deepEqual(checks, Array(4).fill('local-1'));
  assert.doesNotMatch(section.textContent, /비공개 인용|chat:|local-1/);
  assert.match(section.textContent, /검토 기록/);
  assert.deepEqual(h.allByTest('code-link-confirm').map(button => button.dataset.linkId), ['ref-5']);
  assert.equal(h.allByTest('code-link-conversation').length, 4);
  clickEl(h.byTest('code-link-conversation'));
  assert.equal(h.allByTest('code-link-retry').length, 2);
  assert.equal(h.allByTest('code-link-conversation').length, 3);
});

test('R3 UI: quietly hides on empty or 404 without error banners, renders calm 연결된 코드 section with Korean badges, and confirms proposed links', async (t) => {
  const fixture = buildProductFixture();

  // 1) 404 / unsupported -> completely hidden, zero error banner
  const h404 = await mountProductZone(t, {
    fixture,
    codeLinksOn: true,
    fetchHandler: (url) => (url.includes('/ontology/code-links') ? okJson({ code: 'ONTOLOGY_ROUTE_NOT_FOUND' }, { status: 404 }) : null),
  });
  await settled();
  assert.equal(h404.byTest('code-links'), null, '404 hides code-links section quietly');
  assert.equal(h404.cardBody.querySelector('.egd-ontology-error'), null, 'no error banner on 404');
  assert.equal(h404.byTest('human-banner-status'), null, 'no status error banner on 404');

  // 2) Populated links (all 7 relation types + active/stale + proposed/confirmed + confirm success & failure)
  let confirmShouldFail = true, sourceAvailable = false;
  const confirmCalls = [], messages = [];
  const sampleLinks = [
    { id: 'cl-01', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js', symbolName: 'spawnDeskWindowShell', relation: 'implemented_in', status: 'active', confirmation: 'confirmed' },
    { id: 'cl-02', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/docs/ONTOLOGY_CANVAS_RENDERING.md', symbolName: null, relation: 'documented_in', status: 'stale', confirmation: 'proposed', staleReason: '파일이 변경되었습니다.' },
    { id: 'cl-03', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/scripts/egdesk-ontology-visual-graph.test.mjs', symbolName: 'graphJumpHarness', relation: 'tested_by', status: 'active', confirmation: 'confirmed' },
    { id: 'cl-04', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/config.json', symbolName: null, relation: 'configured_in', status: 'active', confirmation: 'confirmed' },
    { id: 'cl-05', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs', symbolName: 'placeCanvasView', relation: 'affects', status: 'active', confirmation: 'confirmed' },
    { id: 'cl-06', conceptId: 'egdesk.card', filePath: 'apps/firefox-ui-demo/scripts/egdesk-design-virtual.test.mjs', symbolName: null, relation: 'verified_by', status: 'active', confirmation: 'confirmed' },
    { id: 'cl-07', conceptId: 'egdesk.card', filePath: 'ontology/concepts/egdesk-card.md', symbolName: null, relation: 'refers_to', status: 'active', confirmation: 'confirmed' },
  ];
  Object.assign(sampleLinks[2], { confirmation: 'proposed', basis: 'chat:msg-9 old quotation', commitSha: 'abcd1234', updatedAt: '2026-12-31T14:50:00.000Z' });
  const h = await mountProductZone(t, {
    fixture,
    codeLinksOn: true,
    codeActions: { openCodeLinkMessage(id) { messages.push(id); return true; },
      hasCodeLinkMessage: id => sourceAvailable && id === 'msg-9' },
    fetchHandler: (url, opts) => {
      if (url.includes('/ontology/code-links?') && (opts.method || 'GET') === 'GET') {
        assert.equal(opts.headers?.['X-EGDesk-Ontology-Profile'], PROFILE);
        assert.equal(opts.headers?.['X-EGDesk-Ontology-Token'], TOKEN);
        const parsed = new URL(url);
        assert.equal(parsed.searchParams.get('includeStale'), 'true');
        const cid = parsed.searchParams.get('conceptId');
        return okJson({ links: cid === 'egdesk.card' ? sampleLinks : [], count: cid === 'egdesk.card' ? sampleLinks.length : 0 });
      }
      if (url.includes('/ontology/code-links/cl-03/confirm') && opts.method === 'POST') {
        confirmCalls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
        if (confirmShouldFail) return okJson({ code: 'ONTOLOGY_ROUTE_NOT_FOUND' }, { status: 404 });
        return okJson({ link: { ...sampleLinks[2], confirmation: 'confirmed' } }, { status: 200 });
      }
      return null;
    },
  });
  await settled();

  const section = h.byTest('code-links');
  assert.ok(section, '연결된 코드 section mounts in concept detail when links >= 1');
  assert.equal(h.byTest('code-links-head')?.textContent, '연결된 코드');
  assert.equal(h.allByTest('code-link-item').length, 7);
  assert.deepEqual(
    h.allByTest('code-link-relation').map((n) => n.textContent),
    ['구현', '문서', '시험', '설정', '영향', '검증', '참조'],
  );
  assert.deepEqual(
    h.allByTest('code-link-status').slice(0, 2).map((n) => n.textContent),
    ['유효', '오래됨'],
  );
  assert.equal(h.allByTest('code-link-path')[0].textContent, 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js');
  assert.equal(h.allByTest('code-link-symbol')[0].textContent, 'spawnDeskWindowShell');

  const filter = h.byTest('code-links-filter');
  filter.value = 'graphjump 시험';
  filter.dispatchEvent({ type: 'input' });
  assert.deepEqual(h.allByTest('code-link-item').filter(row => !row.hidden).map(row => row.dataset.linkId), ['cl-03']);
  filter.value = 'no-match';
  filter.dispatchEvent({ type: 'input' });
  assert.match(h.byTest('code-links-count').textContent, /없습니다/);
  filter.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(h.allByTest('code-link-item').filter(row => !row.hidden).length, 7);
  const details = section.querySelector('details');
  details.open = true;
  details.dispatchEvent({ type: 'toggle' });
  assert.doesNotMatch(section.textContent, /old quotation|msg-9|삭제|로드/);
  assert.match(details.textContent, /근거 메시지를 확인할 수 없습니다/);
  assert.equal(h.byTest('code-link-conversation'), null);
  assert.equal(h.byTest('code-link-confirm'), null);
  clickEl(h.byTest('code-link-retry'));
  assert.deepEqual(messages, []);
  sourceAvailable = true;
  clickEl(h.byTest('code-link-retry'));
  assert.equal(h.byTest('code-link-retry'), null);
  assert.deepEqual(messages, []);
  assert.equal(confirmCalls.length, 0);
  sourceAvailable = false;
  clickEl(h.byTest('code-link-conversation'));
  assert.deepEqual(messages, []);
  assert.equal(h.byTest('code-link-confirm'), null);
  sourceAvailable = true;
  details.open = false;
  details.dispatchEvent({ type: 'toggle' });
  details.open = true;
  details.dispatchEvent({ type: 'toggle' });
  clickEl(h.byTest('code-link-conversation'));
  assert.deepEqual(messages, ['msg-9']);
  // Only an active proposal with evidence and a revision is actionable.
  const confirmButtons = h.allByTest('code-link-confirm');
  assert.equal(confirmButtons.length, 1);
  assert.equal(confirmButtons[0].dataset.linkId, 'cl-03');
  assert.equal(confirmButtons[0].textContent, '확정');

  sourceAvailable = false;
  clickEl(confirmButtons[0]);
  await settled();
  assert.equal(confirmCalls.length, 0);
  assert.equal(h.byTest('code-link-conversation'), null);
  assert.equal(h.byTest('code-link-confirm'), null);
  sourceAvailable = true;
  clickEl(h.byTest('code-link-retry'));
  // Confirm failure -> quiet inline notice, no global error banner, button stays retryable
  clickEl(h.byTest('code-link-confirm'));
  await settled();
  assert.equal(confirmCalls.length, 1);
  assert.deepEqual(confirmCalls[0].body, { basis: 'chat:msg-9', commitSha: 'abcd1234', expectedUpdatedAt: sampleLinks[2].updatedAt });
  assert.equal(confirmCalls[0].headers?.['X-EGDesk-Ontology-Profile'], PROFILE);
  assert.equal(confirmCalls[0].headers?.['X-EGDesk-Ontology-Token'], TOKEN);
  assert.match(h.byTest('code-link-error')?.textContent || '', /확정하지 못했습니다/);
  assert.equal(h.cardBody.querySelector('.egd-ontology-error'), null, 'confirm failure does not raise global alert');
  assert.equal(h.allByTest('code-link-confirm').length, 1);

  // Confirm success -> inline error clears and [확정] button disappears
  confirmShouldFail = false;
  clickEl(h.allByTest('code-link-confirm')[0]);
  await settled();
  assert.equal(confirmCalls.length, 2);
  assert.equal(h.byTest('code-link-error'), null);
  assert.equal(h.allByTest('code-link-confirm').length, 0, 'confirmed item no longer renders 확정 button');

  // Also visible in 목록 view detail panel
  clickEl(h.byTest('view-tab-list'));
  await settled();
  assert.ok(h.byTest('code-links'), '연결된 코드 section also renders calmly in list view detail');
  assert.equal(h.byTest('code-links').dataset.variant, 'list-detail');

  // Verify surface wiring exposes codeLinksOn
  const surfaceSource = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const bridgeStart = surfaceSource.indexOf('const ontologyRecordLinks = Object.freeze({');
  const bridgeBlock = surfaceSource.slice(bridgeStart, surfaceSource.indexOf('\n  });', bridgeStart));
  assert.ok(bridgeBlock.includes('codeLinksOn: () => true'), 'eg-desk-surface.uc.js wires R3 codeLinksOn');
});

test('productConceptLabel은 저장된 한글 이름, 한글 별칭, 기본 한국어 이름 순으로 표시한다', () => {
  assert.equal(MapV2.productConceptLabel('egdesk.card', '작업 카드', ['메모 카드']), '작업 카드');
  assert.equal(MapV2.productConceptLabel('egdesk.card', 'Card', ['Note', '메모 카드']), '메모 카드');
  assert.equal(MapV2.productConceptLabel('egdesk.card', 'Card'), '카드');
  assert.equal(MapV2.productConceptLabel('cpu', 'CPU'), 'CPU');
});

test('productConceptLabel은 원래 표기가 없으면 알려진 ID로도 이름을 추정하지 않는다', () => {
  for (const title of [undefined, null, '', '   ']) {
    assert.equal(MapV2.productConceptLabel('source.ref', title), '');
  }
});

test('productConceptView는 공개된 개념의 한글 별칭과 원래 이름을 보존하고 비공개 개념은 열지 않는다', () => {
  const graph = buildProductFixture();
  const card = graph.nodes.find(node => node.id === 'egdesk.card');
  card.label = 'Card';
  card.aliases = ['메모 카드'];
  const [subject] = MapV2.productConceptView(graph, card.id).nodes;
  assert.equal(subject.label, '메모 카드');
  assert.equal(subject.originalLabel, 'Card');
  card.private = true;
  assert.equal(MapV2.productConceptView(graph, card.id), null);
});
