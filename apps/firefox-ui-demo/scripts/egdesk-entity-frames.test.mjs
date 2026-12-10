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
  assert.equal(EntityFrames.ENTITY_FRAME_DEFAULT_PAD.padTop, 54);
  assert.deepEqual(bounds, {
    x: 100 - 24,
    y: 200 - 54,
    width: (960 - 100) + 48,
    height: (540 - 200) + 54 + 24,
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
    y: 146,
    width: 908,
    height: 378,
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
  assert.equal(moveRes.frame.bounds.y, 106);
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

test('EGDeskSurfaceOntology Human Map renders [캔버스에 묶기] next to [브리프로 요약] and dispatches promote event', async () => {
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
    assert.equal(promoteBtn.textContent, '캔버스에 묶기');
    assert.equal(promoteBtn.dataset.subjectId, 'subj-server');
    assert.equal(briefBtn.parentNode, promoteBtn.parentNode, 'promote button sits next to brief button in topic actions');

    // Click [캔버스에 묶기] -> dispatches promote event & invokes callback with exact shape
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
