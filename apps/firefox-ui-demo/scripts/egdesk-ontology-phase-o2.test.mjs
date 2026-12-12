import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { createOntologyHttpHandler, handleOntologyHttp } from '../helper/egdesk-ontology-http.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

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

function openFixtureStore(t, graph) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'egdesk-onto-o2-'));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.importGraph(graph, { rawGraphJson: JSON.stringify(graph), sourceDocuments: [] });
  return store;
}

function makeFakeDomHarness({ width = 760, sideDock = false } = {}) {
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
      scrollTop: 0,
      scrollLeft: 0,
      get textContent() { return _text; },
      set textContent(v) {
        _text = String(v ?? '');
        if (_text === '') {
          for (const ch of children) ch.parentNode = null;
          children.length = 0;
        }
      },
      value: opts.value || '',
      classList: {
        add: (...c) => c.forEach((x) => clsSet.add(x)),
        remove: (...c) => c.forEach((x) => clsSet.delete(x)),
        contains: (c) => clsSet.has(c),
      },
      get className() { return [...clsSet].join(' '); },
      set className(v) { clsSet.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((x) => clsSet.add(x)); },
      appendChild(child) {
        if (child && typeof child === 'object') {
          child.parentNode = elObj;
          child.ownerDocument = elObj.ownerDocument;
          children.push(child);
        }
        return child;
      },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) this.appendChild(n); },
      remove() {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      closest(sel) {
        let cur = elObj;
        const clsList = sel.split(',').map((s) => s.trim());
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
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
        if (ev.type === 'click' && typeof elObj.onclick === 'function') elObj.onclick(ev);
        return true;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const matchOne = (node, s) => {
          const t = s.trim();
          const mTest = t.match(/^\[data-testid="([^"]+)"\]$/);
          if (mTest) return node.dataset?.testid === mTest[1];
          if (t.startsWith('.')) return node.classList?.contains?.(t.slice(1));
          return node.tagName?.toLowerCase() === t.toLowerCase();
        };
        const selectors = sel.split(',').map((s) => s.trim());
        const walk = (node) => {
          for (const ch of node.children || []) {
            if (selectors.some((s) => {
              const tail = s.includes('>') ? s.split('>').pop().trim() : s;
              return matchOne(ch, tail);
            })) out.push(ch);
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
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
    defaultView: { CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } } },
  };

  const cardEl = makeFakeEl('div', {
    id: 'card-onto-o2',
    class: `egd-canvas-card egd-ontology-card${sideDock ? ' egd-side-dock-card' : ''}`,
  });
  const cardBody = makeFakeEl('div', { class: 'egd-card-body' });
  const identitySlot = makeFakeEl('div');
  for (const n of [cardEl, cardBody, identitySlot]) n.ownerDocument = fakeDoc;
  cardEl.appendChild(cardBody);

  const el = (tag, props = {}, ...children) => {
    const node = fakeDoc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') node.className = v;
      else if (k === 'data' && v) Object.assign(node.dataset, v);
      else if (k === 'onclick') node.onclick = v;
      else if (k === 'onkeydown') node.onkeydown = v;
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
      else if (typeof v === 'string') node.setAttribute(k, v);
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') node.textContent += String(ch);
      else node.appendChild(ch);
    }
    return node;
  };

  return { fakeDoc, cardEl, cardBody, identitySlot, el };
}

test('O2-1: buildOntologyWorldLoopModel exposes nearDuplicatePeers per topic without extra RPCs', () => {
  const graph = {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeNode('company-server-dup', '회사서버'),
      makeNode('orion-qa', '오리온-QA'),
      makeNode('orion-qa-dup', '오리온 QA'),
      makeNode('secret-dup', '회사 서버', { prohibited: true }),
      makeNode('board:ops', '회사 서버', { type: 'place', layer: 'runtime' }),
      makeNode('fact-1', '회사 서버 · 사실', { type: 'fact', about: 'company-server', subjectId: 'company-server', timeSlice: 'present', value: 'GPU는 RTX 4090이다' }),
      makeNode('fact-2', '회사서버 · 사실', { type: 'fact', about: 'company-server-dup', subjectId: 'company-server-dup', timeSlice: 'present', value: 'SSH 포트는 2222번이다' }),
    ],
    edges: [
      { id: 'fact-1:about:company-server', source: 'fact-1', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'fact-2:about:company-server-dup', source: 'fact-2', target: 'company-server-dup', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const wlm = MapV2.buildOntologyWorldLoopModel(graph, { subjectId: 'company-server' });
  const serverTopic = wlm.topics.find((t) => t.id === 'company-server');
  const orionTopic = wlm.topics.find((t) => t.id === 'orion-qa');
  assert.ok(serverTopic);
  assert.equal(serverTopic.nearDuplicatePeers.length, 1);
  assert.equal(serverTopic.nearDuplicatePeers[0].id, 'company-server-dup');
  assert.equal(serverTopic.nearDuplicatePeers[0].label, '회사서버');
  assert.equal(wlm.focusedTopic.nearDuplicatePeers[0].id, 'company-server-dup');
  assert.equal(orionTopic.nearDuplicatePeers.length, 1);
  assert.equal(orionTopic.nearDuplicatePeers[0].id, 'orion-qa-dup');
  // Pinned O-16 contract: exact 18 keys on ONTOLOGY_WORLD_LOOP_COPY
  assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
});

test('O2-2: Human Map 1-click [합치기] -> POST /ontology/subject/merge -> [방금 작업 되돌리기] restores exact split graph byte-for-byte', async (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeNode('company-server-dup', '회사서버'),
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });
  store.recordPersonFact({ subjectId: 'company-server', factText: 'GPU는 RTX 4090이다' });
  store.recordPersonFact({ subjectId: 'company-server-dup', factText: 'SSH 포트는 2222번이다' });

  const pre = store.readGraph();
  const preState = JSON.stringify({
    nodes: pre.nodes,
    edges: pre.edges,
    snapshots: pre.snapshots,
    occurrences: pre.occurrences,
    referenceEdges: pre.referenceEdges,
  });

  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 820 });

  const callBridge = async (urlStr, init = {}) => {
    const parsed = new URL(urlStr);
    const method = (init.method || 'GET').toUpperCase();
    const bodyBuf = typeof init.body === 'string' && init.body ? [Buffer.from(init.body, 'utf8')] : [];
    const req = Readable.from(bodyBuf);
    req.method = method;
    req.url = parsed.pathname + parsed.search;
    req.headers = {
      host: parsed.host,
      ...Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
    };
    req.socket = { remoteAddress: '127.0.0.1' };
    let out = null;
    await handleOntologyHttp(req, parsed, {
      binding,
      store,
      runtime: {},
      port: Number(parsed.port) || 39218,
      windowLog: () => true,
      mapV2: () => true,
      send: (status, data, headers) => { out = { status, data, headers: headers || {} }; },
    });
    return {
      ok: out.status >= 200 && out.status < 300,
      status: out.status,
      headers: {
        get: (name) => {
          const hit = Object.entries(out.headers).find(([k]) => k.toLowerCase() === String(name).toLowerCase());
          return hit ? hit[1] : null;
        },
      },
      json: async () => out.data,
      text: async () => JSON.stringify(out.data),
    };
  };

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  try {
    globalThis.document = fakeDoc;
    globalThis.fetch = async (url, init = {}) => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ version: 1, ...binding }) };
      }
      return callBridge(String(url), init);
    };

    const cleanups = [];
    t.after(() => cleanups.forEach((fn) => { try { fn(); } catch {} }));
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      bridgeUrl: (p) => p,
      el,
      focusCanvasCard: () => {},
      focusOpenSourceCard: () => {},
      onOpenVisualBrief: () => {},
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 820, height: 560 }),
      revealPlacedCanvasCard: () => {},
      singletonSourceRef: (k) => k,
      spawnDeskWindowShell: () => ({
        root: cardEl,
        body: cardBody,
        slots: { identity: identitySlot, content: cardBody },
        onResize: () => {},
        registerCleanup: (fn) => cleanups.push(fn),
      }),
      svgEl: el,
      syncOntologyPresentationState: () => {},
    });

    zone.spawnOntologyMapCard();
    await new Promise((r) => setTimeout(r, 35));

    const suggestion = cardBody.querySelector('[data-testid="ontology-merge-suggestion"]');
    const mergeBtn = cardBody.querySelector('[data-testid="ontology-merge-subject-btn"]');
    assert.ok(suggestion, 'inline merge hint must render for near-duplicate subject');
    assert.ok(mergeBtn, 'merge button must render');
    const hintTextEl = suggestion.querySelector('.egd-ontology-human-merge-hint-text');
    assert.ok(hintTextEl && hintTextEl.textContent.includes('비슷한 주제가 있어요:'));
    assert.equal(mergeBtn.textContent, '합치기');
    assert.equal(
      cardBody.querySelectorAll('form').length + cardBody.querySelectorAll('textarea').length + cardBody.querySelectorAll('select').length,
      0,
      'zero inline form/textarea/select inside .egd-ontology-human',
    );

    // Click [합치기] -> merges via POST /ontology/subject/merge and refreshes onto merged topic
    const mergedTargetId = mergeBtn.dataset.targetId;
    const mergedSourceId = mergeBtn.dataset.sourceId;
    assert.ok(mergedTargetId && mergedSourceId && mergedTargetId !== mergedSourceId);
    mergeBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(cardBody.querySelector('[data-testid="ontology-merge-suggestion"]'), null, 'merge hint disappears after merge');
    assert.equal(store.readGraph().nodes.some((n) => n.id === mergedSourceId), false);
    assert.equal(store.readGraph().nodes.some((n) => n.id === mergedTargetId), true);
    assert.equal(store.readGraph().nodes.filter((n) => n.type === 'fact' && n.about === mergedTargetId).length, 2);
    const banner = cardBody.querySelector('[data-testid="ontology-human-banner-status"]');
    const undoBtn = cardBody.querySelector('[data-testid="ontology-human-banner-undo"]');
    assert.ok(banner, 'merge completion banner must render');
    assert.ok(undoBtn, '1-click [방금 작업 되돌리기] button must render immediately after merge');
    assert.equal(undoBtn.textContent, '방금 작업 되돌리기');

    // Click [방금 작업 되돌리기] -> reverts via POST /ontology/log/revert byte-for-byte
    undoBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 60));

    const post = store.readGraph();
    const postState = JSON.stringify({
      nodes: post.nodes,
      edges: post.edges,
      snapshots: post.snapshots,
      occurrences: post.occurrences,
      referenceEdges: post.referenceEdges,
    });
    assert.equal(postState, preState, '1-click undo after merge must restore split subjects, facts, and edges byte-for-byte');
    assert.ok(cardBody.querySelector('[data-testid="ontology-merge-suggestion"]'), 'merge suggestion reappears after revert');
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

test('O2-3: Real local HTTP loopback server exposes POST /ontology/subject/merge via createOntologyHttpHandler', async (t) => {
  const store = openFixtureStore(t, {
    schemaVersion: 3,
    nodes: [makeNode('company-server', '회사 서버'), makeNode('company-server-dup', '회사서버')],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  });
  const binding = { profileId: 'c'.repeat(64), token: 'd'.repeat(64) };
  let port = 0;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const handler = createOntologyHttpHandler({
      binding,
      store,
      runtime: {},
      port,
      windowLog: () => true,
      mapV2: () => true,
    });
    const handled = await handler(req, res, url);
    if (!handled) { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const authHeaders = {
    'Content-Type': 'application/json',
    'X-EGDesk-Ontology-Profile': binding.profileId,
    'X-EGDesk-Ontology-Token': binding.token,
  };

  // Unauthorized request rejected with 403
  const unauth = await fetch(`http://127.0.0.1:${port}/ontology/subject/merge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-EGDesk-Ontology-Profile': binding.profileId },
    body: JSON.stringify({ targetId: 'company-server', sourceId: 'company-server-dup' }),
  });
  assert.equal(unauth.status, 403);

  // Authorized merge succeeds
  const res = await fetch(`http://127.0.0.1:${port}/ontology/subject/merge`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ targetId: 'company-server', sourceId: 'company-server-dup' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'merged');
  assert.ok(body.changeId);

  // Live GET /ontology/graph reflects merged state
  const gRes = await fetch(`http://127.0.0.1:${port}/ontology/graph`, { headers: authHeaders });
  assert.equal(gRes.status, 200);
  const gData = await gRes.json();
  assert.equal(gData.nodes.some((n) => n.id === 'company-server-dup'), false);

  // Revert via live HTTP restores source subject
  const revRes = await fetch(`http://127.0.0.1:${port}/ontology/log/revert`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ changeId: body.changeId }),
  });
  assert.equal(revRes.status, 200);
  assert.equal(store.readGraph().nodes.some((n) => n.id === 'company-server-dup'), true);
});

test('O2-4: Temporal retraction/cancellation/deferral never masquerades as active present truth and shows crisp Korean cues', () => {
  const graph = {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeNode('fact-active', '회사 서버 · 사실', { type: 'fact', about: 'company-server', subjectId: 'company-server', timeSlice: 'present', value: '현재 DB는 PostgreSQL이다' }),
      makeNode('fact-cancelled', '회사 서버 · 일정', { type: 'fact', about: 'company-server', subjectId: 'company-server', timeSlice: 'present', status: 'cancelled', value: '금요일 야간 점검 일정' }),
      makeNode('fact-deferred', '회사 서버 · 계획', { type: 'fact', about: 'company-server', subjectId: 'company-server', timeSlice: 'present', status: 'deferred', value: '캐시 클러스터 증설 검토' }),
      makeNode('snap-cancelled-doc', '클라우드 이전 · 미래', {
        type: 'composite_snapshot',
        subjectId: 'company-server',
        snapshotId: 'company-server@cancelled',
        timeSlice: 'future',
        snapshotStatus: 'cancelled',
        rootRef: 'ref-cancel-root',
        occurrences: [{ refId: 'ref-cancel-root', conceptId: 'company-server', snapshotId: 'company-server@cancelled', snapshotDocId: 'snap-cancelled-doc', subjectId: 'company-server', timeSlice: 'future', status: 'cancelled', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' }],
        referenceEdges: [],
      }),
      makeNode('snap-deferred-doc', '리전 다중화 · 현재', {
        type: 'composite_snapshot',
        subjectId: 'company-server',
        snapshotId: 'company-server@deferred',
        timeSlice: 'present',
        snapshotStatus: 'on_hold',
        rootRef: 'ref-defer-root',
        occurrences: [{ refId: 'ref-defer-root', conceptId: 'company-server', snapshotId: 'company-server@deferred', snapshotDocId: 'snap-deferred-doc', subjectId: 'company-server', timeSlice: 'present', status: 'on_hold', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' }],
        referenceEdges: [],
      }),
    ],
    edges: [
      { id: 'fact-active:about:company-server', source: 'fact-active', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'fact-cancelled:about:company-server', source: 'fact-cancelled', target: 'company-server', relation: 'about', kind: 'fact' },
      { id: 'fact-deferred:about:company-server', source: 'fact-deferred', target: 'company-server', relation: 'about', kind: 'fact' },
    ],
    snapshots: [
      {
        snapshotId: 'company-server@cancelled',
        id: 'snap-cancelled-doc',
        label: '클라우드 이전 · 미래',
        subjectId: 'company-server',
        timeSlice: 'future',
        status: 'cancelled',
        continuesFrom: null,
        rootRef: 'ref-cancel-root',
        occurrences: [{ refId: 'ref-cancel-root', conceptId: 'company-server', snapshotId: 'company-server@cancelled', snapshotDocId: 'snap-cancelled-doc', subjectId: 'company-server', timeSlice: 'future', status: 'cancelled', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' }],
        referenceEdges: [],
      },
      {
        snapshotId: 'company-server@deferred',
        id: 'snap-deferred-doc',
        label: '리전 다중화 · 현재',
        subjectId: 'company-server',
        timeSlice: 'present',
        status: 'on_hold',
        continuesFrom: null,
        rootRef: 'ref-defer-root',
        occurrences: [{ refId: 'ref-defer-root', conceptId: 'company-server', snapshotId: 'company-server@deferred', snapshotDocId: 'snap-deferred-doc', subjectId: 'company-server', timeSlice: 'present', status: 'on_hold', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' }],
        referenceEdges: [],
      },
    ],
    occurrences: [
      { refId: 'ref-cancel-root', conceptId: 'company-server', snapshotId: 'company-server@cancelled', snapshotDocId: 'snap-cancelled-doc', subjectId: 'company-server', timeSlice: 'future', status: 'cancelled', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' },
      { refId: 'ref-defer-root', conceptId: 'company-server', snapshotId: 'company-server@deferred', snapshotDocId: 'snap-deferred-doc', subjectId: 'company-server', timeSlice: 'present', status: 'on_hold', parentRef: null, layer: 'virtual', relation: 'root', label: '회사 서버' },
    ],
    referenceEdges: [],
    membrainLog: [],
  };

  const hvm = MapV2.buildOntologyHumanModel(graph, { subjectId: 'company-server' });
  const bySlice = Object.fromEntries(hvm.focusedTopic.slices.map((s) => [s.slice, s.entries]));

  // Only active truth stays in 'present'
  assert.equal(bySlice.present.length, 1);
  assert.equal(bySlice.present[0].factId, 'fact-active');

  // Cancelled fact & cancelled future snapshot are demoted to 'past' with crisp '취소됨' cue
  const cancelledFact = bySlice.past.find((e) => e.factId === 'fact-cancelled');
  const cancelledSnap = bySlice.past.find((e) => e.itemKey === 'snapshot:company-server@cancelled');
  assert.ok(cancelledFact);
  assert.equal(cancelledFact.retracted, true);
  assert.equal(cancelledFact.superseded, true);
  assert.equal(cancelledFact.statusCue, '취소됨');
  assert.ok(cancelledFact.note.includes('취소됨'));
  assert.ok(cancelledSnap);
  assert.equal(cancelledSnap.retracted, true);
  assert.equal(cancelledSnap.statusCue, '취소됨');
  assert.ok(cancelledSnap.note.includes('취소됨'));

  // Deferred items move out of 'present' into 'future' with crisp '보류' cue
  const deferredFact = bySlice.future.find((e) => e.factId === 'fact-deferred');
  const deferredSnap = bySlice.future.find((e) => e.itemKey === 'snapshot:company-server@deferred');
  assert.ok(deferredFact);
  assert.equal(deferredFact.deferred, true);
  assert.equal(deferredFact.statusCue, '보류');
  assert.ok(deferredFact.note.includes('보류'));
  assert.ok(deferredSnap);
  assert.equal(deferredSnap.deferred, true);
  assert.equal(deferredSnap.statusCue, '보류');
  assert.ok(deferredSnap.note.includes('보류'));

  // Cancelled fact is excluded from activeFactCount
  assert.equal(hvm.topics[0].activeFactCount, 2);
});

test('O2-5: Compact KakaoTalk Stack-Mode resilience keeps topic body scrollable and preserves [+ 기억 추가] and [합치기]', async () => {
  const { fakeDoc, cardEl, cardBody, identitySlot, el } = makeFakeDomHarness({ width: 340, sideDock: true });
  const graph = {
    schemaVersion: 3,
    windowLog: true,
    mapV2: true,
    nodes: [
      makeNode('company-server', '회사 서버'),
      makeNode('company-server-dup', '회사서버'),
      makeNode('fact-1', '회사 서버 · 사실', { type: 'fact', about: 'company-server', subjectId: 'company-server', timeSlice: 'present', value: 'GPU는 RTX 4090이다' }),
    ],
    edges: [
      { id: 'fact-1:about:company-server', source: 'fact-1', target: 'company-server', relation: 'about', kind: 'fact' },
    ],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };

  const PROFILE = 'e'.repeat(64);
  const TOKEN = 'f'.repeat(64);
  const okRes = (body) => ({
    ok: true,
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

  const origFetch = globalThis.fetch;
  const origDoc = globalThis.document;
  try {
    globalThis.document = fakeDoc;
    globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
      ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
      : okRes(graph));

    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      bridgeUrl: (p) => p,
      el,
      focusCanvasCard: () => {},
      focusOpenSourceCard: () => {},
      onOpenVisualBrief: () => {},
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => {},
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 340, height: 320 }),
      revealPlacedCanvasCard: () => {},
      singletonSourceRef: (k) => k,
      spawnDeskWindowShell: () => ({
        root: cardEl,
        body: cardBody,
        slots: { identity: identitySlot, content: cardBody },
        onResize: () => {},
        registerCleanup: () => {},
      }),
      svgEl: el,
      syncOntologyPresentationState: () => {},
    });

    zone.spawnOntologyMapCard();
    await new Promise((r) => setTimeout(r, 35));

    const root = cardBody.querySelector('[data-testid="ontology-human-map"]');
    const bar = cardBody.querySelector('[data-testid="ontology-human-bar"]');
    const main = cardBody.querySelector('[data-testid="ontology-human-main"]');
    const quickAdd = cardBody.querySelector('[data-testid="ontology-human-quick-add"]');
    const mergeBtn = cardBody.querySelector('[data-testid="ontology-merge-subject-btn"]');

    assert.equal(root.dataset.compact, 'true');
    assert.equal(root.dataset.layout, 'vertical');
    assert.equal(root.dataset.stackResilient, 'true');
    assert.equal(root.style.minHeight, '0');
    assert.equal(bar.style.flexShrink, '0');
    assert.equal(main.style.minHeight, '0');
    assert.equal(main.style.overflowY, 'auto');
    assert.ok(quickAdd, '[+ 기억 추가] must stay reachable in compact stack pane');
    assert.ok(mergeBtn, '[합치기] must stay reachable in compact stack pane');
  } finally {
    globalThis.fetch = origFetch;
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

for (const action of ['edit', 'forbid']) {
  test(`undo: a delayed ${action} cannot target a new fact with the same label after reopen`, async t => {
    let store;
    t.after(() => store?.close());
    store = openFixtureStore(t, {
      schemaVersion: 3, nodes: [makeNode('a', '가상 문서함'), makeNode('b', '다른 자료')],
      edges: [], snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [],
    });
    const reopen = () => {
      const { dbPath } = store;
      store.close();
      store = openOntologyStore({ dbPath });
      assert.equal(store.integrity().ok, true);
    };
    const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
    const post = async (route, body) => {
      const url = new URL(`/ontology/${route}`, 'http://127.0.0.1:39641');
      const req = Readable.from([Buffer.from(JSON.stringify(body))]);
      req.method = 'POST';
      req.url = url.pathname;
      req.headers = { host: url.host, 'content-type': 'application/json',
        'x-egdesk-ontology-profile': binding.profileId, 'x-egdesk-ontology-token': binding.token };
      req.socket = { remoteAddress: '127.0.0.1' };
      let result;
      await handleOntologyHttp(req, url, { binding, port: Number(url.port), store, runtime: {},
        windowLog: () => true, mapV2: () => true, send: (status, data) => { result = { status, data }; } });
      return result;
    };
    const undo = changeId => post('log/revert', { changeId });
    const record = (factText, timeSlice) => post('fact/record', { subjectId: 'a', factText, timeSlice });
    store.recordPersonFact({ subjectId: 'a', factText: '기존 기록' });
    store.recordPersonFact({ subjectId: 'b', factText: '다른 기록' });
    const before = store.readGraph();
    const { data: old } = await record('지난주 일정', 'past');
    assert.equal(old.status, 'recorded');
    assert.equal((await undo(old.changeId)).data.status, 'reverted');
    reopen();
    const { data: next } = await record('다음주 계획', 'future');
    assert.equal(next.status, 'recorded');
    reopen();
    const current = store.readGraph();
    const fact = current.nodes.find(n => n.id === next.factId);
    assert.match(fact.id, /^fact-/);
    assert.equal(fact.label, '가상 문서함');
    assert.equal(fact.path, 'ontology/facts/' + fact.id + '.md');
    assert.equal(fact.ontologyPath, 'facts/' + fact.id + '.md');
    assert.equal(fact.timeSlice, 'future');
    const duplicate = await record('다음주 계획', 'future');
    assert.deepEqual([duplicate.status, duplicate.data.code, duplicate.data.existingFactId],
      [409, 'ONTOLOGY_DUPLICATE_FACT', next.factId]);
    assert.equal((await undo(old.changeId)).data.reason, 'already_reverted');
    const stale = await post(`fact/${action}`, { factId: old.factId, ...(action === 'edit' ? { newFactText: '지난주 정정' } : {}) });
    assert.deepEqual([old.factId === next.factId, stale.status, stale.data.code ?? stale.data.status],
      [false, 404, 'ONTOLOGY_CHANGE_REFUSED']);
    reopen();
    assert.deepEqual(store.readGraph(), current);
    if (action === 'edit') {
      const edit = () => post('fact/edit', { factId: next.factId, newFactText: '다음주 정정' });
      const { data: first } = await edit();
      assert.equal(first.status, 'edited');
      assert.equal((await undo(first.changeId)).data.status, 'reverted');
      reopen();
      const { data: second } = await edit();
      assert.equal(second.status, 'edited');
      assert.notEqual(first.factId, second.factId);
      assert.equal((await undo(second.changeId)).data.status, 'reverted');
      assert.equal((await undo(next.changeId)).data.status, 'reverted');
    } else {
      assert.equal((await post('fact/forbid', { factId: next.factId })).data.status, 'forbidden');
      reopen();
      assert.ok(!JSON.stringify(store.readGraph()).includes('다음주 계획'));
      assert.equal((await record('다음주 계획', 'future')).data.code, 'MEMORY_PROHIBITED');
      assert.equal((await undo(next.changeId)).data.reason, 'already_reverted');
    }
    reopen();
    assert.deepEqual(store.readGraph().nodes, before.nodes);
    assert.deepEqual(store.readGraph().edges, before.edges);
  });
}

test('undo: legacy ids stay editable and expired receipts do not let other fact writers recycle ids', t => {
  const legacy = makeNode('fact-topic', 'Topic', { type: 'fact', about: 'a', value: '이전 기록' });
  const store = openFixtureStore(t, {
    schemaVersion: 3, nodes: [makeNode('a', 'Topic'), legacy],
    edges: [{ id: 'fact-topic:about:a', source: legacy.id, target: 'a', relation: 'about', kind: 'fact' }],
    snapshots: [], occurrences: [], referenceEdges: [], membrainLog: [],
  });
  const edit = store.editPersonFact({ factId: legacy.id, newFactText: '정정 내용' });
  assert.equal(edit.previousFactId, legacy.id);
  store.revertChange(edit.changeId);
  const note = { aboutConceptId: 'a', label: 'Topic', text: '신규 기록' };
  const single = store.applyFactNote({ ...note, provenance: { confirmationId: 'one' } });
  store.revertChange(single.changeId);
  store.applyPlaceObservationsBatch(Array.from({ length: 201 }, (_, i) => ({
    boardId: 'b', boardTitle: '자료', topics: [{ conceptId: 'a' }], turnId: `turn-${i}`, at: i + 1,
  })));
  assert.ok(!store.changeLog().some(row => [edit.changeId, single.changeId].includes(row.changeId)));
  const multi = store.applyFactNotes({ things: [note], provenance: { confirmationId: 'two' } });
  const created = store.readGraph().nodes.find(n => n.value === note.text);
  assert.equal(new Set([legacy.id, edit.factId, single.nodeId, created.id]).size, 4);
  assert.throws(() => store.applyMemoryForbid({ factId: single.nodeId }), { httpStatus: 404 });
  store.revertChange(multi.changeId);
  assert.deepEqual(store.readGraph().nodes.filter(n => n.type === 'fact'), [legacy]);
  assert.equal(store.integrity().ok, true);
});
