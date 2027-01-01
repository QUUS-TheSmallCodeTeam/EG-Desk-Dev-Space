import test from 'node:test';
import assert from 'node:assert/strict';

import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const EXPECTED_PROMOTE_EVENT = ['egdesk', 'ontology', 'promote', 'frame'].join('-');

function createFakeDocument() {
  function makeClassList(owner) {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name);
          return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return !!force;
      },
      toArray() { return Array.from(set); },
      _owner: owner,
    };
  }

  const doc = {
    defaultView: {
      CustomEvent: class FakeCustomEvent {
        constructor(type, init = {}) {
          this.type = type;
          this.bubbles = Boolean(init.bubbles);
          this.cancelable = Boolean(init.cancelable);
          this.detail = init.detail;
        }
      },
    },
  };

  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      style: {},
      dataset: {},
      hidden: false,
      parentNode: null,
      isConnected: true,
      clientWidth: 720,
      children,
      childNodes: children,
      get textContent() {
        return children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      set textContent(val) {
        children.length = 0;
        if (val !== undefined && val !== null && String(val) !== '') children.push(String(val));
      },
      get className() { return el.classList.toArray().join(' '); },
      set className(val) {
        for (const existing of el.classList.toArray()) el.classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) el.classList.add(part);
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'class') el.className = str;
        if (key === 'hidden') el.hidden = true;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          el.dataset[camel] = str;
        }
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) {
        const key = String(name);
        attrs.delete(key);
        if (key === 'hidden') el.hidden = false;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete el.dataset[camel];
        }
      },
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'object') {
          if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild(child);
          child.parentNode = el;
        }
        children.push(child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) el.appendChild(n);
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
        el.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        event.target ??= el;
        let stopped = false;
        event.stopPropagation ??= () => { stopped = true; };
        event.preventDefault ??= () => {};
        let cur = el;
        while (cur) {
          event.currentTarget = cur;
          const list = cur._listeners?.get(event.type) || [];
          for (const fn of [...list]) fn(event);
          if (stopped || !event.bubbles) break;
          cur = cur.parentNode;
        }
        return true;
      },
      closest(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        for (let n = el; n; n = n.parentNode) {
          if (cls && n.classList?.contains(cls)) return n;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (node) => {
          if (!node || typeof node !== 'object') return;
          if (testIdMatch && node.dataset?.testid === testIdMatch[1]) out.push(node);
          else if (cls && node.classList?.contains(cls)) out.push(node);
          for (const c of node.children || []) walk(c);
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      _listeners: listeners,
    };
    el.classList = makeClassList(el);
    return el;
  }

  doc.createElement = createElement;
  doc.body = createElement('body');
  doc.documentElement = createElement('html');
  doc.documentElement.appendChild(doc.body);
  doc.addEventListener = () => {};
  doc.removeEventListener = () => {};
  return doc;
}

function makeElHelper(doc) {
  return function el(tag, props = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv == null) continue;
          const attrName = `data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          node.setAttribute(attrName, String(dv));
        }
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    const flat = children.flat(Infinity);
    const textParts = [];
    let hasElementChild = false;
    for (const child of flat) {
      if (child == null || child === false) continue;
      if (typeof child === 'object') {
        hasElementChild = true;
        node.appendChild(child);
      } else {
        textParts.push(String(child));
      }
    }
    if (!hasElementChild && textParts.length) {
      node.textContent = textParts.join('');
    }
    return node;
  };
}

test('computeEntityFrameBounds computes exact padded bounding box around bound cards', () => {
  const supabase = { x: 100, y: 200, width: 420, height: 320 };
  const vercel = { x: 560, y: 240, width: 400, height: 300 };

  const bounds = EntityFrames.computeEntityFrameBounds([supabase, vercel]);
  // minX = 100, minY = 200, maxX = 960, maxY = 540
  assert.equal(EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop, 64);
  assert.deepEqual(bounds, {
    x: 100 - 24,
    y: 200 - 64,
    width: (960 - 100) + 48,
    height: (540 - 200) + 64 + 24,
  });

  // Accepts Map / plain dict and { left, top, right, bottom } format
  const fromMap = EntityFrames.computeEntityFrameBounds(
    new Map([['c1', { left: 50, top: 60, right: 250, bottom: 160 }]]),
    { padX: 16, padTop: 32, padBottom: 20, minWidth: 300 },
  );
  assert.deepEqual(fromMap, { x: 34, y: 28, width: 300, height: 152 });

  // Empty input falls back cleanly
  assert.equal(EntityFrames.computeEntityFrameBounds([]), null);
  assert.deepEqual(
    EntityFrames.computeEntityFrameBounds([], { fallbackRect: { x: 10, y: 20, width: 320, height: 180 } }),
    { x: 10, y: 20, width: 320, height: 180 },
  );
});

test('hitTestEntityFrameForCard tests dragged card center and prefers innermost frame', () => {
  const outer = {
    frameId: 'eframe:infra',
    subjectId: 'infra',
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
    collapsed: false,
    updatedAt: 10,
  };
  const inner = {
    frameId: 'eframe:server',
    subjectId: 'server',
    bounds: { x: 100, y: 100, width: 400, height: 300 },
    collapsed: false,
    updatedAt: 5,
  };

  // Card center at (250, 200) -> hits smaller inner frame
  const hitInner = EntityFrames.hitTestEntityFrameForCard([outer, inner], { x: 150, y: 150, width: 200, height: 100 });
  assert.equal(hitInner?.frameId, 'eframe:server');

  // Card center at (800, 600) -> hits outer frame only
  const hitOuter = EntityFrames.hitTestEntityFrameForCard([outer, inner], { x: 700, y: 550, width: 200, height: 100 });
  assert.equal(hitOuter?.frameId, 'eframe:infra');

  // Card center outside all frames -> null
  const miss = EntityFrames.hitTestEntityFrameForCard([outer, inner], { x: 1100, y: 900, width: 200, height: 100 });
  assert.equal(miss, null);
});

test('store supports promoteSubjectToFrame, hit-tested bind, single-owner rebind, unbind, group move, collapse, and JSON roundtrip', () => {
  const cardPositions = new Map([
    ['card-supabase', { x: 100, y: 200, width: 420, height: 300 }],
    ['card-vercel', { x: 560, y: 220, width: 400, height: 280 }],
    ['card-terminal', { x: 300, y: 260, width: 360, height: 240 }],
    ['card-far', { x: 2400, y: 1800, width: 320, height: 220 }],
  ]);
  const events = [];

  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => cardPositions.get(id) || null,
    setCardPosition: (id, x, y) => {
      const prev = cardPositions.get(id);
      if (prev && Number.isFinite(x) && Number.isFinite(y)) {
        cardPositions.set(id, { ...prev, x, y });
      }
    },
    onChange: (ev) => events.push(ev),
    now: () => 1700000000000,
  });

  // 1. Promote '서버' wrapping Supabase + Vercel cards
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '서버',
    cardIds: ['card-supabase', 'card-vercel'],
    factCount: 4,
    factSummary: 'Supabase DB · Vercel 프론트 배포',
  });
  assert.equal(promoted.created, true);
  assert.equal(promoted.frame.label, '서버');
  assert.deepEqual(promoted.frame.cardIds, ['card-supabase', 'card-vercel']);
  assert.equal(promoted.frame.factCount, 4);
  assert.deepEqual(promoted.frame.bounds, {
    x: 76,
    y: 136,
    width: 908,
    height: 388,
  });

  // Re-promoting same subject updates metadata without duplicating frame
  const rePromoted = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '서버 인프라',
    factCount: 5,
    factSummary: 'Supabase DB · Vercel 배포 · 서울 리전',
  });
  assert.equal(rePromoted.created, false);
  assert.equal(rePromoted.frame.frameId, promoted.frame.frameId);
  assert.equal(rePromoted.frame.label, '서버 인프라');
  assert.equal(rePromoted.frame.factCount, 5);
  assert.equal(store.listFrames().length, 1);

  // 2. Hit-tested bind rejects card outside frame and accepts card dropped inside
  const outsideBind = store.bindCardToFrame(promoted.frame.frameId, 'card-far', { requireHitTest: true });
  assert.equal(outsideBind.bound, false);
  assert.equal(outsideBind.reason, 'outside-frame');

  const dropRes = store.bindCardByDrop('card-terminal', cardPositions.get('card-terminal'));
  assert.equal(dropRes.action, 'bound');
  assert.deepEqual(dropRes.frame.cardIds, ['card-supabase', 'card-vercel', 'card-terminal']);

  // 3. Moving frame moves frame AND all bound cards together by exact (dx, dy)
  const moveRes = store.moveFrameWithCards(promoted.frame.frameId, 120, -40);
  assert.equal(moveRes.moved, true);
  assert.equal(moveRes.movedCards.length, 3);
  assert.equal(moveRes.frame.bounds.x, 196);
  assert.equal(moveRes.frame.bounds.y, 96);
  assert.deepEqual(cardPositions.get('card-supabase'), { x: 220, y: 160, width: 420, height: 300 });
  assert.deepEqual(cardPositions.get('card-vercel'), { x: 680, y: 180, width: 400, height: 280 });
  assert.deepEqual(cardPositions.get('card-terminal'), { x: 420, y: 220, width: 360, height: 240 });

  // 4. Single-owner transfer: binding card-terminal to a second frame removes it from '서버 인프라'
  const billing = store.promoteSubjectToFrame({
    subjectId: 'subj-billing',
    label: '결제',
    origin: { x: 1400, y: 300 },
  });
  const movedToBilling = store.bindCardToFrame(billing.frame.frameId, 'card-terminal');
  assert.equal(movedToBilling.bound, true);
  assert.equal(movedToBilling.previousFrameId, promoted.frame.frameId);
  assert.deepEqual(store.getFrame(promoted.frame.frameId).cardIds, ['card-supabase', 'card-vercel']);
  assert.deepEqual(store.getFrame(billing.frame.frameId).cardIds, ['card-terminal']);

  // 5. Unbind card-terminal from billing
  const unbindRes = store.unbindCardFromFrame(billing.frame.frameId, 'card-terminal');
  assert.equal(unbindRes.unbound, true);
  assert.deepEqual(unbindRes.frame.cardIds, []);

  // 6. Collapse & Expand preserves expanded bounds losslessly
  const expandedBounds = { ...store.getFrame(promoted.frame.frameId).bounds };
  const collapsed = store.toggleFrameCollapsed(promoted.frame.frameId);
  assert.equal(collapsed.collapsed, true);
  assert.deepEqual(collapsed.hiddenCardIds, ['card-supabase', 'card-vercel']);
  assert.deepEqual(collapsed.displayRect, {
    x: expandedBounds.x,
    y: expandedBounds.y,
    width: EntityFrames.ENTITY_FRAME_COLLAPSED_SIZE.width,
    height: EntityFrames.ENTITY_FRAME_COLLAPSED_SIZE.height,
  });
  assert.deepEqual(collapsed.frame.bounds, expandedBounds);

  const expanded = store.toggleFrameCollapsed(promoted.frame.frameId);
  assert.equal(expanded.collapsed, false);
  assert.deepEqual(expanded.revealedCardIds, ['card-supabase', 'card-vercel']);
  assert.deepEqual(expanded.displayRect, expandedBounds);

  // 7. JSON persistence snapshot roundtrip & ontology sync payload
  const syncPayload = store.buildOntologySyncPayload(promoted.frame.frameId);
  assert.equal(syncPayload.kind, 'entity_frame_sync');
  assert.equal(syncPayload.subjectId, 'subj-server');
  assert.deepEqual(syncPayload.boundCardIds, ['card-supabase', 'card-vercel']);

  const serialized = JSON.stringify(store.serialize());
  const store2 = EntityFrames.createEntityFrameStore();
  const hydrated = store2.hydrate(serialized);
  assert.equal(hydrated.ok, true);
  assert.equal(hydrated.count, 2);
  assert.deepEqual(store2.getFrame(promoted.frame.frameId), store.getFrame(promoted.frame.frameId));
  assert.equal(store2.hydrate('{not-json').ok, false);
  assert.ok(events.some((e) => e.type === 'promote'));
  assert.ok(events.some((e) => e.type === 'move'));
  assert.ok(events.some((e) => e.type === 'collapse'));
});

test('DOM controller renders entity-frame contract, semantic tile collapse, drop-target feedback, and zoom-scaled dragging', () => {
  const doc = createFakeDocument();
  const layer = doc.createElement('div');
  doc.body.appendChild(layer);

  const rects = new Map([
    ['card-a', { x: 100, y: 120, width: 320, height: 220 }],
    ['card-b', { x: 460, y: 140, width: 320, height: 220 }],
  ]);
  const visibilityLog = [];
  const openedSubjects = [];

  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => rects.get(id) || null,
    setCardPosition: (id, x, y) => {
      const cur = rects.get(id);
      if (cur && Number.isFinite(x) && Number.isFinite(y)) rects.set(id, { ...cur, x, y });
    },
  });

  const controller = EntityFrames.createEntityFrameController(doc, {
    store,
    container: layer,
    onCardVisibilityChange: (cardId, hidden) => visibilityLog.push({ cardId, hidden }),
    onOpenSubject: (frame) => openedSubjects.push(frame.subjectId),
  });

  const { frame } = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '서버',
    cardIds: ['card-a', 'card-b'],
    factCount: 3,
    factSummary: 'Supabase + Vercel',
  });
  controller.syncAll();

  const frameEl = controller.getElement(frame.frameId);
  assert.ok(frameEl);
  assert.equal(frameEl.classList.contains('egd-entity-frame'), true);
  assert.equal(frameEl.dataset.testid, 'entity-frame');
  assert.equal(frameEl.dataset.entityId, 'subj-server');
  assert.equal(frameEl.dataset.collapsed, 'false');
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-title"]').textContent, '서버');
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-card-count"]').textContent, '2개 카드');
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-fact-count"]').textContent, '사실 3건');
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-summary"]').hidden, true);
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-empty"]').hidden, true);

  // Drop-target visual state
  controller.setDropTarget(frame.frameId);
  assert.equal(frameEl.dataset.dropActive, 'true');
  assert.equal(frameEl.classList.contains('egd-entity-frame-drop-target'), true);
  controller.setDropTarget(null);
  assert.equal(frameEl.dataset.dropActive, 'false');

  // Click fact badge -> notifies onOpenSubject
  frameEl.querySelector('[data-testid="entity-frame-fact-count"]').dispatchEvent({ type: 'click' });
  assert.deepEqual(openedSubjects, ['subj-server']);

  // Click collapse toggle -> semantic entity tile with summary visible + cards hidden
  frameEl.querySelector('[data-testid="entity-frame-collapse-toggle"]').dispatchEvent({ type: 'click' });
  assert.equal(frameEl.dataset.collapsed, 'true');
  assert.equal(frameEl.classList.contains('egd-entity-frame-collapsed'), true);
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-summary"]').hidden, false);
  assert.equal(frameEl.querySelector('[data-testid="entity-frame-summary"]').textContent, 'Supabase + Vercel');
  assert.deepEqual(visibilityLog, [
    { cardId: 'card-a', hidden: true },
    { cardId: 'card-b', hidden: true },
  ]);

  // Dragging frame at 0.5x zoom shifts world coords by 2x pointer delta
  const startLeft = parseInt(frameEl.style.left, 10);
  const startTop = parseInt(frameEl.style.top, 10);
  assert.equal(controller.beginFrameDrag(frame.frameId, 100, 100), true);
  const step = controller.stepFrameDrag(150, 130, { zoom: 0.5 });
  assert.equal(step.moved, true);
  assert.equal(step.dx, 100);
  assert.equal(step.dy, 60);
  assert.equal(parseInt(frameEl.style.left, 10), startLeft + 100);
  assert.equal(parseInt(frameEl.style.top, 10), startTop + 60);
  assert.equal(rects.get('card-a').x, 200);
  assert.equal(rects.get('card-b').y, 200);
  controller.endFrameDrag();

  controller.destroy();
  assert.equal(layer.children.length, 0);
});

test('EGDeskSurfaceOntology Human Map renders [관련 카드 묶기] next to [브리프로 요약] and dispatches promote event', async () => {
  const doc = createFakeDocument();
  const el = makeElHelper(doc);
  const cardBody = doc.createElement('div');
  const cardEl = doc.createElement('div');
  cardEl.className = 'egd-ontology-card';
  cardEl.appendChild(cardBody);
  doc.body.appendChild(cardEl);

  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-server', type: 'concept', label: '서버', summary: '운영 인프라' },
      { id: 'fact-db', type: 'fact', about: 'subj-server', label: 'DB', value: 'Supabase 서울 리전 사용' },
      { id: 'fact-web', type: 'fact', about: 'subj-server', label: '웹 배포', value: 'Vercel 프로덕션 연결' },
    ],
    snapshots: [],
    occurrences: [],
    edges: [],
    referenceEdges: [],
    membrainLog: [
      {
        changeId: 'chg-1',
        kind: 'fact_note',
        at: '2026-12-09T10:00:00.000Z',
        subjectId: 'subj-server',
        added: [{ collection: 'nodes', key: 'fact-db', record: { id: 'fact-db', type: 'fact', about: 'subj-server', value: 'Supabase 서울 리전 사용' } }],
        provenance: { roomName: '인프라 방' },
      },
      {
        changeId: 'chg-2',
        kind: 'fact_note',
        at: '2026-12-09T10:05:00.000Z',
        subjectId: 'subj-server',
        added: [{ collection: 'nodes', key: 'fact-web', record: { id: 'fact-web', type: 'fact', about: 'subj-server', value: 'Vercel 프로덕션 연결' } }],
        provenance: { roomName: '인프라 방' },
      },
    ],
  };

  const originalFetch = globalThis.fetch;
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = (body) => ({
    ok: true,
    status: 200,
    headers: { get: (n) => (String(n).toLowerCase() === ['x', 'egdesk', 'ontology', 'profile'].join('-') ? PROFILE : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('egdesk-ontology-binding.json')) {
      return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
    }
    return okRes(graph);
  };

  const dispatchedEvents = [];
  const callbackPayloads = [];
  cardEl.addEventListener(EXPECTED_PROMOTE_EVENT, (ev) => dispatchedEvents.push(ev.detail));

  try {
    const identitySlot = doc.createElement('div');
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:19999/ontology/graph',
      allocCardSeq: () => 1,
      bridgeUrl: (p) => `http://127.0.0.1:19999${p}`,
      el,
      focusCanvasCard: () => {},
      focusOpenSourceCard: () => {},
      onOpenVisualBrief: () => true,
      onPromoteEntityFrame: (detail) => callbackPayloads.push(detail),
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        worldLoopOn: () => true,
      },
      raiseCardZ: () => 10,
      resolveCanvasCardPlacement: () => ({ x: 40, y: 40, width: 720, height: 520 }),
      revealPlacedCanvasCard: () => {},
      singletonSourceRef: (k) => k,
      spawnDeskWindowShell: () => ({
        root: cardEl,
        body: cardBody,
        slots: { identity: identitySlot, content: cardBody },
        onResize: () => {},
        registerCleanup: () => {},
      }),
      svgEl: (tag, props = {}, ...children) => el(tag, props, ...children),
      syncOntologyPresentationState: () => {},
    });

    zone.spawnOntologyMapCard();
    await new Promise((r) => setTimeout(r, 25));

    const briefBtn = cardBody.querySelector('[data-testid="ontology-human-brief-summary"]');
    const promoteBtn = cardBody.querySelector('[data-testid="ontology-promote-frame"]');
    assert.ok(briefBtn, 'brief button renders on topic header');
    assert.ok(promoteBtn, 'promote-frame button renders on topic header');
    assert.equal(promoteBtn.classList.contains('egd-ontology-human-promote-frame'), true);
    assert.equal(promoteBtn.classList.contains('egd-ontology-human-ghost-btn'), true);
    assert.equal(promoteBtn.textContent, '관련 카드 묶기');
    assert.equal(promoteBtn.dataset.subjectId, 'subj-server');
    assert.equal(briefBtn.parentNode, promoteBtn.parentNode, 'promote button sits next to brief button in topic actions');

    // Click [관련 카드 묶기] -> dispatches promote event & invokes callback with exact shape
    promoteBtn.dispatchEvent({ type: 'click' });
    assert.equal(dispatchedEvents.length, 1);
    assert.equal(callbackPayloads.length, 1);
    const detail = dispatchedEvents[0];
    assert.equal(detail.subjectId, 'subj-server');
    assert.equal(detail.label, '서버');
    assert.equal(detail.factCount, 2);
    assert.equal(typeof detail.summary, 'string');
    assert.ok(detail.summary.includes('Supabase') || detail.summary.includes('Vercel'));

    // End-to-end: promote event feeds EntityFrameStore cleanly
    const store = EntityFrames.createEntityFrameStore();
    const { frame } = store.promoteSubjectToFrame({
      ...detail,
      cardIds: ['browser-supabase', 'browser-vercel'],
      cardRects: {
        'browser-supabase': { x: 80, y: 100, width: 400, height: 300 },
        'browser-vercel': { x: 520, y: 100, width: 400, height: 300 },
      },
    });
    assert.equal(frame.subjectId, 'subj-server');
    assert.equal(frame.label, '서버');
    assert.equal(frame.factCount, 2);
    assert.deepEqual(frame.cardIds, ['browser-supabase', 'browser-vercel']);

    // Contract invariants: ONTOLOGY_WORLD_LOOP_COPY exact 18 keys & zero inline forms
    assert.equal(Object.keys(MapV2.ONTOLOGY_WORLD_LOOP_COPY).length, 18);
    assert.equal(
      cardBody.querySelectorAll('form').length + cardBody.querySelectorAll('textarea').length + cardBody.querySelectorAll('select').length,
      0,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

// Sample the emitted SVG, independently of the router's control points and collision tests.
function assertFlowClear(d, frames, margin = 8) {
  const tokens = d.replaceAll(',', ' ').split(/\s+/);
  assert.equal(tokens.shift(), 'M');
  const point = () => [Number(tokens.shift()), Number(tokens.shift())];
  let start = point();
  while (tokens.length) {
    const command = tokens.shift();
    assert.ok(['L', 'Q', 'C'].includes(command));
    const points = [start, ...Array.from({ length: { L: 1, Q: 2, C: 3 }[command] }, point)];
    for (let i = 0; i <= 256; i++) {
      const t = i / 256;
      let row = points;
      while (row.length > 1) {
        row = row.slice(1).map(([x, y], j) => [
          row[j][0] * (1 - t) + x * t, row[j][1] * (1 - t) + y * t,
        ]);
      }
      const [[x, y]] = row;
      for (const { frameId, bounds: b } of frames) {
        assert.ok(x <= b.x - margin || x >= b.x + b.width + margin
          || y <= b.y - margin || y >= b.y + b.height + margin, `${frameId} intersects ${d}`);
      }
    }
    start = points.at(-1);
  }
}

test('a folded group lies in the pile as high as the cards inside it, and is the ground under them again once it opens', () => {
  const doc = createFakeDocument(), layer = doc.createElement('div');
  doc.body.appendChild(layer);
  const cards = Object.fromEntries([['memo-a', '40003'], ['memo-b', '40006']].map(([id, zIndex]) => [id, { id, style: { zIndex, top: '100px' } }]));
  doc.getElementById = id => cards[id] || null;
  const store = EntityFrames.createEntityFrameStore({ getCardRect: id => (cards[id] ? { x: 100, y: 100, width: 200, height: 120 } : null) });
  const controller = EntityFrames.createEntityFrameController(doc, { store, container: layer });
  const { frame } = store.promoteSubjectToFrame({ subjectId: 'memos', label: '메모', cardIds: ['memo-a', 'memo-b'] });
  controller.syncAll();
  const strip = controller.getElement(frame.frameId);
  assert.equal(strip.style.zIndex, '');
  controller.toggleCollapse(frame.frameId, true);
  assert.equal(strip.style.zIndex, '40006');
  cards['memo-a'].style.zIndex = '40011'; // the pile has moved while it was folded
  controller.syncAll();
  assert.equal(strip.style.zIndex, '40011');
  controller.toggleCollapse(frame.frameId, false);
  assert.equal(strip.style.zIndex, '');
});

test('Concept flow: 148px 회의실 예약 drag clears both 안건 전달 path and pill, then restores the aisle', () => {
  // 1440x920 app capture at displayed 85%: 330 world px = 279.4 screen px.
  // Venue moved from (704.7,184.4) to (704.7,332.5), covering the original
  // y=389 aisle and [809,372.9,70.7,26] screen pill. No frame was resized.
  const zoom = 279.4 / 330;
  const frames = [
    ['budget', 145, 128], ['venue', 564, 128], ['agenda', 983, 128],
    ['minutes', 145, 477], ['share', 564, 477],
  ].map(([frameId, x, y]) => ({ frameId, bounds: { x, y, width: 330, height: 172 } }));
  const links = [
    ['budget', 'venue', '한도'], ['venue', 'agenda', '일정'],
    ['agenda', 'minutes', '안건 전달'], ['minutes', 'share', '회의록'],
  ].map(([fromFrameId, toFrameId, label]) => ({ fromFrameId, toFrameId, label, kind: 'temporal' }));
  const doc = createFakeDocument();
  const measured = new Map([['한도', 46.8], ['일정', 46.8], ['안건 전달', 70.7], ['회의록', 57.2]]);
  const makeElement = doc.createElement;
  doc.createElement = tag => {
    const el = makeElement(tag);
    if (tag === 'span') Object.defineProperty(el, 'offsetWidth', { get: () => measured.get(el.textContent) });
    return el;
  };
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({ frames, conceptLinks: links });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const host = doc.body.querySelector('[data-testid="entity-frame-flow-labels"]');
  Object.defineProperty(host, 'firstChild', { get: () => host.children[0] });
  ctrl.syncZoomLod(zoom);
  const read = () => {
    const paths = doc.body.querySelectorAll('[data-testid="entity-frame-flow-edge"]');
    const labels = doc.body.querySelectorAll('[data-testid="entity-frame-flow-label"]');
    assert.equal(paths.length, 4);
    assert.equal(labels.length, 4);
    assert.equal(paths[2].dataset.flowKind, 'temporal');
    assert.equal(paths[2].getAttribute('marker-end'), 'url(#egd-entity-flow-arrow)');
    assert.equal(labels[2].textContent, '안건 전달');
    for (const label of labels) assert.notEqual(label.style.visibility, 'hidden', label.textContent);
    return {
      d: paths.map(p => p.getAttribute('d')),
      pills: labels.map(n => ({ x: parseFloat(n.style.left), y: parseFloat(n.style.top), text: n.textContent })),
    };
  };
  const before = read();
  assert.equal(before.d[2], 'M 1148 300 L 1148 371 Q 1148 389 1130 389 L 328 389 Q 310 389 310 407 L 310 477');
  assert.equal(before.pills[2].y, 389);
  ctrl.beginFrameDrag('venue', 748, 209);
  ctrl.stepFrameDrag(748, 357, { zoom });
  const moved = read();
  assert.equal(Math.round(store.getFrame('venue').bounds.y), 303);
  assert.equal(moved.d[3], before.d[3]);
  const collisions = [];
  const current = store.listFrames();
  for (const { x, y, text } of moved.pills) {
    const cy = y - 10 - 26 / 2; // transform origin at pill center, before inverse camera scale
    for (const { frameId, bounds: b } of current) {
      if (Math.abs(x - b.x - b.width / 2) < b.width / 2 + measured.get(text) / (2 * zoom) + 8
        && Math.abs(cy - b.y - b.height / 2) < b.height / 2 + 26 / (2 * zoom) + 8) {
        collisions.push(`${text} pill: ${frameId}`);
      }
    }
  }
  for (const [i, link] of links.entries()) {
    const others = current.filter(f => ![link.fromFrameId, link.toFrameId].includes(f.frameId));
    try { assertFlowClear(moved.d[i], others); } catch (e) { collisions.push(e.message); }
  }
  assert.deepEqual(collisions, []);
  ctrl.stepFrameDrag(748, 209, { zoom });
  ctrl.endFrameDrag();
  assert.deepEqual(read(), before);
  ctrl.destroy();
});

test('Concept flow: both axes, reverse direction and off-center obstructions keep a deterministic clear route', () => {
  const link = { fromFrameId: 'a', toFrameId: 'b', kind: 'reference' };
  for (const vertical of [true, false]) {
    const frames = [
      ['a', 0, 0, 120, 100], ['b', 640, 0, 120, 100],
      ['c', 175, 25, 10, 70], ['d', 440, -97, 60, 95],
    ].map(([frameId, x, y, width, height]) => ({ frameId, bounds: vertical
      ? { x: y, y: x, width: height, height: width } : { x, y, width, height } }));
    for (const relation of [link, { ...link, fromFrameId: 'b', toFrameId: 'a' }]) {
      const route = list => EntityFrames.computeConceptFlowEdges(list, [relation]);
      const edges = route(frames);
      assert.equal(edges.length, 1);
      assert.equal(edges[0].kind, 'reference');
      assert.match(edges[0].d, / Q /);
      assertFlowClear(edges[0].d, frames.slice(2));
      assert.deepEqual(route(frames.toReversed()), edges);
    }
  }
});

test('Concept flow: label-only collision repositions measured box on zoom without rebuilding SVG; no exit hides only paint', () => {
  const doc = createFakeDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), tag === 'span' ? { offsetWidth: 100, offsetHeight: 28 } : {});
  const store = EntityFrames.createEntityFrameStore();
  const frames = [
    { frameId: 'a', bounds: { x: 0, y: 0, width: 120, height: 100 } },
    { frameId: 'b', bounds: { x: 500, y: 0, width: 120, height: 100 } },
    { frameId: 'c', bounds: { x: 375, y: 0, width: 20, height: 35 } },
  ];
  const conceptLinks = [{ id: 'ab', fromFrameId: 'a', toFrameId: 'b', label: '안건 전달', kind: 'causal' }];
  store.hydrate({ frames, conceptLinks });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const host = doc.body.querySelector('[data-testid="entity-frame-flow-labels"]');
  Object.defineProperty(host, 'firstChild', { get: () => host.children[0] });
  ctrl.syncZoomLod(1);
  const label = host.firstChild;
  const svg = doc.body.querySelector('[data-testid="entity-frame-flow-svg"]');
  const path = () => svg.querySelector('[data-testid="entity-frame-flow-edge"]');
  const initial = path();
  assert.equal(label.style.top, '50px');
  assert.equal(label.style.left, '310px');
  ctrl.syncZoomLod(0.75); // still meso; pill edge now reaches x=376.7, while path y=50 is clear
  assert.equal(path(), initial);
  assert.equal(host.firstChild, label);
  assert.notEqual(label.style.visibility, 'hidden');
  assert.ok(parseFloat(label.style.top) - 24 - 14 / 0.75 >= 35 + 8);
  ctrl.syncZoomLod(1);
  assert.equal(label.style.top, '50px');
  ctrl.getElement('c').offsetWidth = 800;
  ctrl.getElement('c').offsetHeight = 300;
  ctrl.syncFrame('c');
  assert.equal(path(), null);
  assert.equal(svg.hidden, true);
  assert.equal(host.hidden, true);
  assert.equal(host.children.length, 0);
  assert.deepEqual(store.listConceptLinks(), conceptLinks);
  ctrl.getElement('c').offsetWidth = 0;
  ctrl.getElement('c').offsetHeight = 0;
  ctrl.syncFrame('c');
  assert.equal(path().getAttribute('d'), initial.getAttribute('d'));
  assert.equal(host.firstChild.textContent, '안건 전달');
  ctrl.destroy();
});

test('Concept flow: detour cannot return through the opposite endpoint to dodge a narrow blocker', () => {
  const frames = [
    ['a', 0, 0, 100, 100], ['b', 200, 20, 100, 100],
    ['c', 145, 40, 10, 18], ['d', 220, -400, 50, 390], ['e', 240, 130, 25, 190],
  ].map(([frameId, x, y, width, height]) => ({ frameId, bounds: { x, y, width, height } }));
  const [edge] = EntityFrames.computeConceptFlowEdges(frames, [{ fromFrameId: 'a', toFrameId: 'b' }]);
  assert.ok(edge, 'a clear inner lane exists');
  assertFlowClear(edge.d, frames.slice(2));
  assertFlowClear(edge.d, frames.slice(0, 2), -1);
});

test('Concept flow: reciprocal labels avoid one another and a too-wide pill does not cover a frame', () => {
  const doc = createFakeDocument();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), tag === 'span' ? { offsetWidth: 90, offsetHeight: 26 } : {});
  const store = EntityFrames.createEntityFrameStore();
  const frames = [
    { frameId: 'a', bounds: { x: 0, y: 0, width: 200, height: 160 } },
    { frameId: 'b', bounds: { x: 500, y: 0, width: 200, height: 160 } },
  ];
  const conceptLinks = [
    { fromFrameId: 'a', toFrameId: 'b', label: '안건 전달' },
    { fromFrameId: 'b', toFrameId: 'a', label: '회의록' },
  ];
  store.hydrate({ frames, conceptLinks });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const host = doc.body.querySelector('[data-testid="entity-frame-flow-labels"]');
  Object.defineProperty(host, 'firstChild', { get: () => host.children[0] });
  const [a, b] = host.children;
  assert.notEqual(a.style.visibility, 'hidden');
  assert.notEqual(b.style.visibility, 'hidden');
  assert.ok(Math.abs(parseFloat(a.style.top) - parseFloat(b.style.top)) >= 26 + 8);
  ctrl.beginFrameDrag('b', 500, 0);
  ctrl.stepFrameDrag(255, 0);
  assert.equal(host.children.length, 2);
  assert.ok(host.children.every(node => node.style.visibility === 'hidden'));
  assert.equal(doc.body.querySelectorAll('[data-testid="entity-frame-flow-edge"]').length, 2);
  ctrl.endFrameDrag();
  ctrl.destroy();
});

test('Concept flow: a clear 40px channel keeps the edge mounted through a neighboring frame drag and restore', () => {
  const frames = [['a', 0, 0], ['b', 816, 0], ['c', 408, 0], ['d', 0, -220], ['e', 816, 220]]
    .map(([frameId, x, y]) => ({ frameId, bounds: { x, y, width: 320, height: 180 } }));
  const doc = createFakeDocument();
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({ frames, conceptLinks: [{ fromFrameId: 'a', toFrameId: 'b', label: '안건' }] });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const read = () => {
    assert.equal(store.listConceptLinks().length, 1);
    const paths = doc.body.querySelectorAll('[data-testid="entity-frame-flow-edge"]');
    assert.equal(paths.length, 1);
    const d = paths[0].getAttribute('d');
    assertFlowClear(d, store.listFrames().slice(2));
    assertFlowClear(d, frames.slice(0, 2), -0.5);
    return d;
  };
  const before = read();
  assert.match(before, / Q \d+ (-20|200) /);
  ctrl.beginFrameDrag('e', 0, 0);
  ctrl.stepFrameDrag(0, 500);
  assert.equal(read(), before, 'moving the lower neighbor must not disrupt a free upper channel');
  ctrl.stepFrameDrag(0, 0);
  assert.equal(read(), before);
  ctrl.endFrameDrag();
  ctrl.destroy();

  // A taller middle obstacle leaves only the outer 24px of each channel free.
  frames[2].bounds = { x: 408, y: -16, width: 320, height: 212 };
  const [edge] = EntityFrames.computeConceptFlowEdges(frames, store.listConceptLinks());
  assert.ok(edge);
  assertFlowClear(edge.d, frames.slice(2));
});

test('Concept flow: exposed ports avoid either endpoint for overlapping, touching and 1px-separated rectangles', () => {
  for (const [x, y] of [[60, 60], [320, 0], [321, 0], [0, 180], [0, 181]]) {
    const frames = [
      { frameId: 'a', bounds: { x: 0, y: 0, width: 320, height: 180 } },
      { frameId: 'b', bounds: { x, y, width: 320, height: 180 } },
    ];
    for (const [fromFrameId, toFrameId] of [['a', 'b'], ['b', 'a']]) {
      const [edge] = EntityFrames.computeConceptFlowEdges(frames, [{ fromFrameId, toFrameId }]);
      assert.ok(edge, `${x},${y} has accessible outer borders`);
      assert.ok(Math.hypot(edge.from.x - edge.to.x, edge.from.y - edge.to.y) > 10);
      assertFlowClear(edge.d, frames, -0.5);
    }
  }
});

test('Concept flow: 55→54→40→60 overlap drag keeps a clear arrow and label through restore in both directions', () => {
  for (const [fromFrameId, toFrameId] of [['a', 'b'], ['b', 'a']]) {
    const frames = ['a', 'b'].map((frameId, index) => ({ frameId,
      bounds: { x: index * 60, y: index * 60, width: 320, height: 180 } }));
    const doc = createFakeDocument();
    const store = EntityFrames.createEntityFrameStore();
    store.hydrate({ frames, conceptLinks: [{ fromFrameId, toFrameId, kind: 'temporal', label: '안건' }] });
    const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
    ctrl.syncAll();
    const host = doc.body.querySelector('[data-testid="entity-frame-flow-labels"]');
    Object.defineProperty(host, 'firstChild', { get: () => host.children[0] });
    ctrl.beginFrameDrag('b', 60, 60);
    let original;
    for (const offset of [60, 56, 55, 54, 50, 45, 40, 60]) {
      ctrl.stepFrameDrag(offset, offset);
      const paths = doc.body.querySelectorAll('[data-testid="entity-frame-flow-edge"]');
      assert.equal(store.listConceptLinks().length, 1);
      assert.equal(paths.length, 1, `${fromFrameId}→${toFrameId} at ${offset}px`);
      const d = paths[0].getAttribute('d');
      assertFlowClear(d, store.listFrames(), -0.5);
      assert.equal(host.children.length, 1);
      const pill = host.firstChild;
      assert.equal(pill.textContent, '안건');
      assert.notEqual(pill.style.visibility, 'hidden');
      assert.ok(parseFloat(pill.style.top) - 10 <= -8);
      if (offset === 60) { original ??= d; assert.equal(d, original); }
      if (offset === 40) {
        const restored = EntityFrames.createEntityFrameStore();
        restored.hydrate(store.serialize());
        const [edge] = EntityFrames.computeConceptFlowEdges(restored.listFrames(), restored.listConceptLinks());
        assert.equal(edge.d, d);
        assert.equal(edge.midpoint.y, -56);
        assert.deepEqual(fromFrameId === 'a' ? edge.to : edge.from, { x: 340, y: 40 });
      }
    }
    ctrl.endFrameDrag();
    ctrl.destroy();
  }
});

test('Concept flow: nearly coincident frames can use adjacent sides but never cross a third frame', () => {
  for (const [dx, dy] of [[5, 10], [-10, 5], [0, -5], [10, -10], [-5, -5]]) {
    for (const [width, height] of [[320, 180], [180, 320]]) {
      const frames = [
        { frameId: 'a', bounds: { x: 0, y: 0, width, height } },
        { frameId: 'b', bounds: { x: dx, y: dy, width, height } },
      ];
      for (const [fromFrameId, toFrameId] of [['a', 'b'], ['b', 'a']]) {
        const links = [{ fromFrameId, toFrameId, label: '안건' }];
        const [edge] = EntityFrames.computeConceptFlowEdges(frames, links);
        assert.ok(edge, `${dx},${dy} has exposed adjacent sides`);
        assertFlowClear(edge.d, frames, -0.5);
        const blocker = { frameId: 'c', bounds: { x: edge.midpoint.x - 12, y: edge.midpoint.y - 12, width: 24, height: 24 } };
        const [alternate] = EntityFrames.computeConceptFlowEdges([...frames, blocker], links);
        assert.ok(alternate, 'the opposite corner is still open');
        assertFlowClear(alternate.d, frames, -0.5);
        assertFlowClear(alternate.d, [blocker]);
      }
    }
  }
});

test('Concept flow: a short pill can use a clear exterior lane instead of disappearing into a 20px gap', () => {
  const doc = createFakeDocument();
  const store = EntityFrames.createEntityFrameStore();
  const frames = ['a', 'b'].map((frameId, index) => ({ frameId,
    bounds: { x: index * 340, y: 0, width: 320, height: 180 } }));
  store.hydrate({ frames, conceptLinks: [{ fromFrameId: 'a', toFrameId: 'b', label: '안건' }] });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const pill = doc.body.querySelector('[data-testid="entity-frame-flow-label"]');
  assert.notEqual(pill.style.visibility, 'hidden');
  const path = doc.body.querySelector('[data-testid="entity-frame-flow-edge"]');
  assertFlowClear(path.getAttribute('d'), frames, -0.5);
  assert.ok(parseFloat(pill.style.top) <= 0 || parseFloat(pill.style.top) >= 180 + 36 + 8);
  const barriers = [
    { frameId: 'c', bounds: { x: -50, y: -150, width: 760, height: 135 } },
    { frameId: 'd', bounds: { x: -50, y: 195, width: 760, height: 135 } },
  ];
  const [retained] = EntityFrames.computeConceptFlowEdges([...frames, ...barriers], store.listConceptLinks());
  assert.ok(retained, 'no room for a pill must not remove the only safe path');
  assertFlowClear(retained.d, barriers);
  assertFlowClear(retained.d, frames, -0.5);
  ctrl.destroy();
});

test('Concept flow: at Macro-Fold 42% zoom, inverse-scaled Korean flow labels float cleanly above narrow horizontal corridors instead of hiding', () => {
  const doc = createFakeDocument();
  const makeElement = doc.createElement;
  doc.createElement = tag => {
    const el = makeElement(tag);
    if (tag === 'span') Object.defineProperty(el, 'offsetWidth', { get: () => 116 });
    return el;
  };
  const frames = [
    { frameId: 'f1', bounds: { x: 120, y: 160, width: 556, height: 274 } },
    { frameId: 'f2', bounds: { x: 780, y: 160, width: 556, height: 274 } },
    { frameId: 'f3', bounds: { x: 1440, y: 160, width: 556, height: 274 } },
  ];
  const links = [
    { fromFrameId: 'f1', toFrameId: 'f2', label: '문의 정리 → 비교' },
    { fromFrameId: 'f2', toFrameId: 'f3', label: '비교 → 최종 배포' },
  ];
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({ frames, conceptLinks: links });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  const host = doc.body.querySelector('[data-testid="entity-frame-flow-labels"]');
  Object.defineProperty(host, 'firstChild', { get: () => host.children[0] });
  ctrl.syncZoomLod(0.42);
  const pills = doc.body.querySelectorAll('[data-testid="entity-frame-flow-label"]');
  assert.equal(pills.length, 2);
  for (const pill of pills) {
    assert.notEqual(pill.style.visibility, 'hidden', `${pill.textContent} stays visible at 42% Macro-Fold zoom`);
    const topY = parseFloat(pill.style.top);
    assert.ok(topY < 160 || topY > 434, `pill floats cleanly outside frame band (got y=${topY})`);
  }
  ctrl.destroy();
});

test('unbindCardFromFrame(null, cardId) removes card from any bound frame and collapseBtn reads fresh store state after hydrate', () => {
  const doc = createFakeDocument();
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [{
      frameId: 'frm-audit-unbind',
      label: 'Audit Frame',
      bounds: { x: 100, y: 120, width: 420, height: 280 },
      cardIds: ['card-alpha', 'card-beta'],
    }],
  });
  assert.deepEqual(store.getFrame('frm-audit-unbind').cardIds, ['card-alpha', 'card-beta']);

  const unboundAny = store.unbindCardFromFrame(null, 'card-alpha');
  assert.equal(unboundAny.unbound, true);
  assert.deepEqual(store.getFrame('frm-audit-unbind').cardIds, ['card-beta']);

  const unboundExact = store.unbindCardFromFrame('frm-audit-unbind', 'card-beta');
  assert.equal(unboundExact.unbound, true);
  assert.deepEqual(store.getFrame('frm-audit-unbind').cardIds, []);

  // Verify collapseBtn reads fresh collapsed state from store even when macro-folded at low zoom
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container: doc.body });
  ctrl.syncAll();
  ctrl.syncZoomLod(0.42);
  const collapseBtn = doc.body.querySelector('[data-testid="entity-frame-collapse-toggle"]');
  assert.ok(collapseBtn, 'collapse button mounted');
  assert.equal(store.getFrame('frm-audit-unbind').collapsed, false);
  store.toggleFrameCollapsed('frm-audit-unbind', true);
  assert.equal(store.getFrame('frm-audit-unbind').collapsed, true);
  // Clicking collapseBtn while macro-folded + collapsed MUST uncollapse (false), NOT take the pin-open branch
  collapseBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(store.getFrame('frm-audit-unbind').collapsed, false);
  ctrl.syncZoomLod(1.0);
  collapseBtn.dispatchEvent({ type: 'click', bubbles: true });
  assert.equal(store.getFrame('frm-audit-unbind').collapsed, true);
  ctrl.destroy();
});

test('Wave 38 Defect #2: computeEntityFrameHeaderZoomOffset & syncZoomLod lift expanded Entity Frame header cleanly above member Layer-2 chrome bars at low zoom', () => {
  // Pure math verification across zoom levels
  assert.equal(
    EntityFrames.computeEntityFrameHeaderZoomOffset({ frameTop: 424, minMemberY: 520, zoom: 1.0 }),
    0,
    'At 100% zoom, 96px top pad leaves ample space above 32px chrome bar (0px shift)',
  );
  assert.equal(
    EntityFrames.computeEntityFrameHeaderZoomOffset({ frameTop: 424, minMemberY: 520, zoom: 0.75 }),
    0,
    'At 75% zoom, 32/0.75 = 42.7px chrome bar still clears header bottom (0px shift)',
  );
  const shift44 = EntityFrames.computeEntityFrameHeaderZoomOffset({ frameTop: 424, minMemberY: 520, zoom: 0.443 });
  assert.ok(shift44 >= 30 && shift44 <= 50, `At 44.3% zoom, header must shift up cleanly above 72.2px world chrome bar (got ${shift44}px)`);
  // Verify exact clearance: shifted header bottom <= member chrome bar top - 6px screen clearance
  const headerBottomWorld = 44 - shift44;
  const chromeBarTopWorld = (520 - 424) - (32 / 0.443);
  assert.ok(headerBottomWorld <= chromeBarTopWorld - (6 / 0.443) + 0.01, 'Shifted header clears member chrome bar by >= 6px screen');

  // Controller DOM verification: pinned-open expanded frame shifts header at 0.443x and resets at 1.0x or collapsed
  const doc = createFakeDocument();
  const store = EntityFrames.createEntityFrameStore();
  store.hydrate({
    frames: [{
      frameId: 'frm-zoom-header',
      label: '핵심 개발 진행',
      bounds: { x: 96, y: 424, width: 696, height: 336 },
      cardIds: ['card-h2', 'card-h3'],
    }],
  });
  const cardRects = {
    'card-h2': { x: 120, y: 520, width: 268, height: 212 },
    'card-h3': { x: 424, y: 520, width: 344, height: 212 },
  };
  const ctrl = EntityFrames.createEntityFrameController(doc, {
    store,
    container: doc.body,
    getCardRect: (cid) => cardRects[cid] || null,
  });
  ctrl.syncAll();
  const frameEl = ctrl.getElement('frm-zoom-header');
  const headerEl = frameEl.querySelector('[data-testid="entity-frame-header"]');
  assert.ok(headerEl, 'header element must exist');

  // At 1.0x zoom -> no transform
  ctrl.syncZoomLod(1.0);
  assert.equal(headerEl.style.transform || '', '');

  // Pin open so it remains expanded at 0.443x zoom -> shifts upward!
  const pinBtn = frameEl.querySelector('[data-testid="entity-frame-pin-open"]');
  pinBtn.dispatchEvent({ type: 'click', bubbles: true });
  ctrl.syncZoomLod(0.443);
  assert.match(headerEl.style.transform || '', /^translateY\(-\d+px\)$/, 'Expanded pinned-open frame must lift header at 0.443x');

  // Collapse frame -> resets header transform cleanly
  store.toggleFrameCollapsed('frm-zoom-header', true);
  ctrl.syncZoomLod(0.443, { force: true });
  assert.equal(headerEl.style.transform || '', '', 'Collapsed frame must clear header zoom offset');

  // Uncollapse & restore 1.0x zoom -> remains 0 offset
  store.toggleFrameCollapsed('frm-zoom-header', false);
  ctrl.syncZoomLod(1.0, { force: true });
  assert.equal(headerEl.style.transform || '', '', '1.0x zoom must clear header zoom offset');
  ctrl.destroy();
});
