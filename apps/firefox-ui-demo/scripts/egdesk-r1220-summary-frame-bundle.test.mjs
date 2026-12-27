import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const SURFACE_SRC = fs.readFileSync(path.join(APP_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js'), 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `start marker not found: ${startMarker}`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.ok(e > s, `end marker not found: ${endMarker}`);
  return src.slice(s, e);
}

function makeFakeCard({
  id,
  x = 100,
  y = 120,
  width = 360,
  height = 240,
  title = id,
  classes = ['egd-canvas-card', 'egd-browser-card'],
  dataset = {},
  hidden = false,
  extraProps = {},
} = {}) {
  const classSet = new Set(classes);
  const attrs = new Map();
  const card = {
    id,
    tagName: 'DIV',
    hidden,
    isConnected: true,
    dataset: { title, ...dataset },
    style: { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` },
    children: [],
    parentNode: null,
    classList: {
      add(...cs) { cs.forEach((c) => classSet.add(c)); },
      remove(...cs) { cs.forEach((c) => classSet.delete(c)); },
      contains(c) { return classSet.has(c); },
      toggle(c, f) { const on = f === undefined ? !classSet.has(c) : Boolean(f); if (on) classSet.add(c); else classSet.delete(c); return on; },
    },
    get className() { return [...classSet].join(' '); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    remove() { this.isConnected = false; },
    ...extraProps,
  };
  return card;
}

function makeCanvasDoc(children = []) {
  const layer = {
    id: 'egd-canvas-layer',
    isConnected: true,
    children: [...children],
    querySelectorAll(sel) {
      return this.children.filter((n) => matchesSimpleSelector(n, sel));
    },
  };
  for (const ch of layer.children) ch.parentNode = layer;
  const doc = {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    getElementById(id) {
      if (id === 'egd-canvas-layer') return layer;
      return layer.children.find((n) => n.id === id) || null;
    },
    querySelectorAll(sel) {
      if (sel.includes('#egd-canvas-layer >')) {
        const sub = sel.split('>')[1].trim();
        return layer.children.filter((n) => matchesSimpleSelector(n, sub));
      }
      return layer.children.filter((n) => matchesSimpleSelector(n, sel));
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  return { doc, layer };
}

function matchesSimpleSelector(node, sel) {
  if (!node) return false;
  const parts = sel.split(',').map((s) => s.trim());
  return parts.some((part) => {
    const classes = [...part.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    return classes.length > 0 && classes.every((c) => node.classList?.contains?.(c));
  });
}

test('Ontology collectOpenCanvasCards excludes hidden, side-dock, auth, private, excluded, joint-managed, and locked cards', async () => {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  const cards = [
    makeFakeCard({ id: 'card-ok', title: '알파 배포 문서' }),
    makeFakeCard({ id: 'card-hidden', title: '알파 배포 숨김', hidden: true }),
    makeFakeCard({ id: 'card-dock', title: '알파 배포 도크', classes: ['egd-canvas-card', 'egd-side-dock-card'] }),
    makeFakeCard({ id: 'card-auth', title: '알파 배포 로그인', dataset: { codexRole: 'auth' } }),
    makeFakeCard({ id: 'card-private', title: '알파 배포 비밀', dataset: { private: 'true' } }),
    makeFakeCard({ id: 'card-excluded', title: '알파 배포 제외', extraProps: { _contextUserExcluded: true } }),
    makeFakeCard({ id: 'card-joint', title: '알파 배포 공동', dataset: { jointManaged: 'true' } }),
    makeFakeCard({ id: 'card-dragging', title: '알파 배포 드래그', classes: ['egd-canvas-card', 'egd-card-dragging'] }),
  ];
  const { doc } = makeCanvasDoc(cards);
  const profileId = 'a'.repeat(64);
  const graph = {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    nodes: [
      { id: 'subj-alpha', type: 'world_subject', label: '알파 배포', layer: 'virtual' },
      { id: 'fact-1', type: 'fact', subjectId: 'subj-alpha', label: '알파 배포 확인', value: '알파 배포 확인', timeSlice: 'present', layer: 'virtual' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    referenceEdges: [],
    membrainLog: [],
  };
  const makeEl = (tag, props = {}, ...kids) => {
    const cls = new Set(String(props.class || '').split(/\s+/).filter(Boolean));
    const n = {
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      dataset: { ...(props.data || {}) },
      attrs: {},
      style: {},
      children: [],
      isConnected: true,
      hidden: Boolean(props.hidden),
      disabled: Boolean(props.disabled),
      onclick: props.onclick,
      classList: {
        add(...cs) { cs.forEach((c) => cls.add(c)); },
        remove(...cs) { cs.forEach((c) => cls.delete(c)); },
        contains(c) { return cls.has(c); },
        toggle(c, f) { const on = f === undefined ? !cls.has(c) : Boolean(f); if (on) cls.add(c); else cls.delete(c); return on; },
      },
      get className() { return [...cls].join(' '); },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      removeAttribute(k) { delete this.attrs[k]; },
      appendChild(c) { if (c && typeof c === 'object') c.parentNode = this; this.children.push(c); return c; },
      append(...ks) { ks.forEach((k) => this.appendChild(k)); },
      replaceChildren(...ks) { this.children = []; ks.forEach((k) => this.appendChild(k)); },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() { return true; },
      closest() { return null; },
      querySelectorAll(sel) {
        const out = [];
        const m = /^\[data-testid="([^"]+)"\]$/.exec(sel);
        const walk = (x) => {
          for (const c of x.children || []) {
            if (!c || typeof c !== 'object') continue;
            if (m && c.dataset?.testid === m[1]) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    for (const k of kids.flat()) if (k != null && k !== false) n.appendChild(k);
    return n;
  };
  const body = makeEl('div');
  const root = makeEl('div', { class: 'egd-ontology-card' }, body);
  const promotedDetails = [];
  const cleanups = [];
  globalThis.document = doc;
  globalThis.fetch = async (u) => ({
    ok: true,
    status: 200,
    headers: { get: () => profileId },
    json: async () => (String(u).endsWith('egdesk-ontology-binding.json') ? { version: 1, profileId, token: 'b'.repeat(64) } : graph),
  });
  try {
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'http://127.0.0.1:39218/ontology/graph',
      allocCardSeq: () => 1,
      el: makeEl,
      svgEl: makeEl,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 900, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({ kind: 'ontology' }),
      spawnDeskWindowShell: () => ({ root, slots: { identity: makeEl('div'), content: body }, onResize() {}, registerCleanup: (f) => cleanups.push(f) }),
      syncOntologyPresentationState() {},
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        mapV2On: () => true,
        humanMapOn: () => true,
        designOn: () => true,
        promoteEntityFrame: (detail) => { promotedDetails.push(detail); },
      },
    });
    zone.spawnOntologyMapCard({ viewMode: 'list', subjectId: 'subj-alpha' });
    for (let i = 0; i < 12; i++) await Promise.resolve();
    const promoteBtn = body.querySelector('[data-testid="ontology-promote-frame"]');
    assert.ok(promoteBtn, 'promote button must render');
    promoteBtn.onclick({ stopPropagation() {} });
    assert.equal(promotedDetails.length, 1);
    assert.deepEqual(promotedDetails[0].cardIds, ['card-ok'], 'only eligible normal card may be matched for frame promotion');
  } finally {
    cleanups.forEach((fn) => { try { fn(); } catch {} });
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});

test('promoteEntityFrameFromDetail protects foreign/private/existing-frame cards, avoids unrelated fallback, and records 1-step atomic undo with left-rail nudge', () => {
  const cardProtected = makeFakeCard({ id: 'card-joint-1', x: 300, y: 120, dataset: { projectionId: 'proj-joint' } });
  const cardInOtherFrame = makeFakeCard({ id: 'card-owned-1', x: 320, y: 120 });
  const cardUnrelatedSelected = makeFakeCard({
    id: 'card-unrelated-sel',
    x: 500,
    y: 120,
    classes: ['egd-canvas-card', 'egd-browser-card', 'egd-entity-selected'],
  });
  const cardNearLeftRail = makeFakeCard({ id: 'card-near-left', x: 20, y: 140 });
  const { doc } = makeCanvasDoc([cardProtected, cardInOtherFrame, cardUnrelatedSelected, cardNearLeftRail]);

  const geomOf = (card) => ({
    x: Number.parseFloat(card.style.left) || 0,
    y: Number.parseFloat(card.style.top) || 0,
    width: Number.parseFloat(card.style.width) || 360,
    height: Number.parseFloat(card.style.height) || 240,
  });
  const applyGeom = (card, g) => {
    if (g.x !== undefined) card.style.left = `${g.x}px`;
    if (g.y !== undefined) card.style.top = `${g.y}px`;
    if (g.width !== undefined) card.style.width = `${g.width}px`;
    if (g.height !== undefined) card.style.height = `${g.height}px`;
  };

  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => {
      const n = doc.getElementById(id);
      return n ? geomOf(n) : null;
    },
    setCardPosition: (id, x, y) => {
      const n = doc.getElementById(id);
      if (!n) return;
      applyGeom(n, { x, y });
    },
    getSafeMinLeft: () => 220,
  });

  // Pre-existing frame owning card-owned-1
  const existingOther = store.promoteSubjectToFrame({
    subjectId: 'subj-existing',
    label: '기존 프레임',
    cardIds: ['card-owned-1'],
    skipLeftNudge: true,
  }).frame;

  const controller = { syncAll() {}, toggleCollapse() {}, setPreziActive() {} };
  const recordedUndoCalls = [];
  const state = {
    zoom: 1,
    pan: { x: 0, y: 0 },
    boards: { projections: { 'proj-joint': { id: 'proj-joint', jointAccess: true } } },
    canvasConnectors: { serialize: () => [{ id: 'conn-1', from: 'a', to: 'b' }] },
    recordAtomicUndoGroup: (token, payload) => {
      recordedUndoCalls.push({ token, payload });
      return { ok: true, undoGroupId: token };
    },
  };

  const start = SURFACE_SRC.indexOf('  function getEntityFrameSafeMinLeft(');
  const end = SURFACE_SRC.indexOf('  function installEntityFrames(', start);
  const { promote } = new Function(
    'document', 'state', 'EntityFrames', 'entityFramesRuntime', 'safeViewportRect',
    'persistentEntityGeometry', 'glideCameraWithPreziArc',
    `${SURFACE_SRC.slice(start, end)}\nreturn { promote: promoteEntityFrameFromDetail };`,
  )(
    doc,
    state,
    EntityFrames,
    { store, controller },
    () => ({ left: 100, top: 60, width: 1280, height: 760 }),
    geomOf,
    () => {},
  );

  // 1. Auto-matched detail targeting joint-board card + card already in another frame:
  //    must reject BOTH and must NOT steal unrelated selected card!
  const detailFiltered = {
    subjectId: 'subj-new-b',
    label: '새 주제 B',
    cardIds: ['card-joint-1', 'card-owned-1'],
    matchedCards: [{ cardId: 'card-joint-1' }, { cardId: 'card-owned-1' }],
  };
  const res1 = promote(detailFiltered, { recordUndo: true });
  assert.ok(res1?.frame);
  assert.deepEqual(res1.frame.cardIds, [], 'foreign joint card and other-frame auto-matched card must be excluded without stealing unrelated selected card');
  assert.deepEqual(store.getFrame(existingOther.frameId).cardIds, ['card-owned-1'], 'existing frame keeps its original member');

  // 2. Ontology promotion with left-rail nudge records 1 atomic undo step with movedItems & omits unchanged connectors
  const beforeX = geomOf(cardNearLeftRail).x;
  const detailNudge = {
    subjectId: 'subj-nudge',
    label: '좌측 보정 주제',
    cardIds: ['card-near-left'],
    matchedCards: [{ cardId: 'card-near-left' }],
  };
  recordedUndoCalls.length = 0;
  const res2 = promote(detailNudge, { recordUndo: true });
  // Duplicate call with same detail object (event after callback) must be deduplicated
  const res2Dup = promote(detailNudge, { recordUndo: true });
  assert.equal(res2Dup, null);
  assert.ok(res2?.frame);
  const afterX = geomOf(cardNearLeftRail).x;
  assert.ok(afterX > beforeX, 'left-rail nudge shifted card right');
  assert.equal(recordedUndoCalls.length, 1, 'ontology promotion records exactly 1 atomic undo group');
  const rec = recordedUndoCalls[0].payload;
  assert.equal(rec.after.createdCards.length, 0, 'existing cards must never be listed in createdCards');
  assert.equal(rec.before.connectors, null, 'unchanged connectors must be omitted from undo snapshot');
  assert.equal(rec.after.connectors, null, 'unchanged connectors must be omitted from redo snapshot');
  assert.equal(rec.movedItems.length, 1, 'left-rail nudged card must be recorded in movedItems');
  assert.equal(rec.movedItems[0].id, 'card-near-left');
  assert.equal(rec.movedItems[0].before.x, beforeX);
  assert.equal(rec.movedItems[0].after.x, afterX);

  // 3. Graph jump to existing frame must NOT push an undo step
  recordedUndoCalls.length = 0;
  promote({ subjectId: 'subj-nudge', label: '좌측 보정 주제', subjectEdges: [], graphJump: true }, { recordUndo: true });
  assert.equal(recordedUndoCalls.length, 0, 'graph jump to existing frame must not push an undo step');
});

test('Design Bar groupBtn: selecting highlight shape only never grabs arbitrary last-2 cards, and left-rail nudge records movedItems', () => {
  const shapeSelected = makeFakeCard({
    id: 'shape-1',
    classes: ['egd-canvas-shape', 'egd-entity-selected'],
  });
  const cardX = makeFakeCard({ id: 'card-x', x: 40, y: 120 });
  const cardY = makeFakeCard({ id: 'card-y', x: 420, y: 120 });
  const { doc } = makeCanvasDoc([cardX, cardY, shapeSelected]);

  const notices = [];
  const promoteCalls = [];
  const undoCalls = [];
  const geomOf = (card) => ({
    x: Number.parseFloat(card.style.left) || 0,
    y: Number.parseFloat(card.style.top) || 0,
    width: Number.parseFloat(card.style.width) || 360,
    height: Number.parseFloat(card.style.height) || 240,
  });

  const groupBtnSrc = sliceBetween(SURFACE_SRC, '    const groupBtn = makeToolBtn({', '    const memoBtn = makeToolBtn({');
  const buildGroupBtn = (stateObj, docObj) => new Function(
    'makeToolBtn', 'closeWidgetMenu', 'state', 'document', 'boardNotice', 'boardDoneNotice', 'persistentEntityGeometry',
    `${groupBtnSrc}\nreturn groupBtn;`,
  )(
    (cfg) => cfg,
    () => {},
    stateObj,
    docObj,
    (msg) => notices.push(msg),
    (msg) => notices.push(msg),
    geomOf,
  );

  const state1 = {
    canvasConnectors: { setConnectMode() {}, serialize: () => [{ id: 'c1' }], attachPortsToAll() {}, syncAll() {} },
    entityFrames: {
      listFrames: () => [],
      serialize: () => [],
      store: { getFrameForCard: () => null },
      promoteSubject: (d) => { promoteCalls.push(d); return { frame: { frameId: 'f1', label: d.label } }; },
    },
    recordAtomicUndoGroup: (token, payload) => { undoCalls.push({ token, payload }); return { ok: true, undoGroupId: token }; },
    boards: { projections: {} },
  };
  const btn1 = buildGroupBtn(state1, doc);
  btn1.onclick();
  assert.equal(promoteCalls.length, 0, 'selecting only a highlight shape must NOT fall back to grouping last-2 unrelated cards');
  assert.equal(undoCalls.length, 0);

  // Now clear shape selection -> select cardX explicitly, simulate left-rail nudge during promoteSubject
  shapeSelected.classList.remove('egd-entity-selected');
  cardX.classList.add('egd-entity-selected');
  state1.entityFrames.promoteSubject = (d) => {
    promoteCalls.push(d);
    cardX.style.left = '220px'; // simulated left-rail nudge
    return { frame: { frameId: 'f2', label: d.label, cardIds: d.cardIds } };
  };
  btn1.onclick();
  assert.equal(promoteCalls.length, 1);
  assert.equal(undoCalls.length, 1);
  assert.equal(undoCalls[0].payload.movedItems.length, 1, 'toolbar groupBtn must record left-rail nudge in movedItems');
  assert.equal(undoCalls[0].payload.movedItems[0].before.x, 40);
  assert.equal(undoCalls[0].payload.movedItems[0].after.x, 220);
  assert.equal(undoCalls[0].payload.before.connectors, null, 'unchanged connectors must not be snapshotted into toolbar group undo');
});

test('recordAtomicUndoGroup: non-contiguous token X1 -> Y -> X2 -> X3 coalesces X2+X3 without dropping X1', () => {
  const history = CanvasLayout.createLayoutHistory();
  const undoBlockSrc = sliceBetween(
    SURFACE_SRC,
    '    const atomicUndoSnapshots = new Map();',
    '    state.applyAtomicUndoGroup = (payload) => {',
  );
  const state = {};
  new Function('state', 'history', 'CanvasLayout', undoBlockSrc)(state, history, CanvasLayout);

  const snap = (tag) => ({
    before: { frames: [{ id: `${tag}-before` }], connectors: null },
    after: { frames: [{ id: `${tag}-after` }], connectors: null, createdCards: [], createdShapes: [] },
    movedItems: [],
  });

  state.recordAtomicUndoGroup('tok-X', snap('X1'));
  state.recordAtomicUndoGroup('tok-Y', snap('Y'));
  state.recordAtomicUndoGroup('tok-X', snap('X2'));
  state.recordAtomicUndoGroup('tok-X', snap('X3'));

  assert.equal(history.size().undo, 3, 'coalescing contiguous X2+X3 must preserve earlier non-contiguous X1 (stack size = 3)');
  const u1 = history.undo(() => null);
  assert.equal(u1.extra.frames[0].id, 'X2-before', 'undo 1 reverts coalesced X2+X3 to X2-before');
  const u2 = history.undo(() => null);
  assert.equal(u2.extra.frames[0].id, 'Y-before', 'undo 2 reverts Y');
  const u3 = history.undo(() => null);
  assert.equal(u3.extra.frames[0].id, 'X1-before', 'undo 3 still has preserved X1!');
});
