import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createEntityFrameStore,
  createEntityFrameController,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  createStorylineController,
} from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import {
  createCanvasConnectorController,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import {
  validateVisualWidgetSpec,
  renderVisualWidget,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  createDeskToolsHttpHandler,
  validateDeskArrangePayload,
  validateDeskConnectPayload,
  validateDeskAnnotatePayload,
  validateDeskChoreographPayload,
} from '../helper/egdesk-desk-tools-http.mjs';
import {
  SIDE_DOCK_TEXT,
  formatSideDockStackHeaderTitle,
} from '../overlay/resources/EGDeskSideDock.sys.mjs';
import {
  resolveMinimizedCardTile as describeMinimizedCard,
} from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import {
  askRow as buildRailSearchAskRow,
} from '../overlay/resources/EGDeskRailSearchView.sys.mjs';

function createFakeDom() {
  const makeNode = (tag, ns = null) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      namespaceURI: ns,
      id: '',
      type: '',
      hidden: false,
      disabled: false,
      textContent: '',
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      isConnected: true,
      get firstChild() { return node.children[0] || null; },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const cls of String(val || '').split(/\s+/).filter(Boolean)) classes.add(cls);
      },
      classList: {
        add(...list) { for (const c of list) classes.add(c); },
        remove(...list) { for (const c of list) classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c); else classes.delete(c);
          return next;
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') node.className = String(v);
        if (k === 'id') node.id = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      closest(sel) {
        if (sel.includes('input') && ['INPUT', 'TEXTAREA'].includes(node.tagName)) return node;
        return node.parentNode ? node.parentNode.closest(sel) : null;
      },
      contains(target) {
        if (target === node) return true;
        return node.children.some(c => c.contains(target));
      },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        const idx = node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      replaceChildren(...items) {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const item of items) node.appendChild(item);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.isConnected = false;
      },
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
      dispatch(type, ev = {}) {
        const event = { type, button: 0, preventDefault() {}, stopPropagation() {}, ...ev };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
            else if (sel.startsWith('[data-testid="') && c.getAttribute('data-testid') === sel.slice(14, -2)) out.push(c);
            else if (c.tagName.toLowerCase() === sel.toLowerCase()) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };

  const winListeners = new Map();
  const win = {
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
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
  };
  const documentElement = makeNode('html');
  const doc = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    documentElement,
    body: documentElement,
    activeElement: null,
  };
  return { doc, win, documentElement };
}

test('P0-3: EntityFrame controller reconciles collapsed card visibility across hydrate() undo/redo/restart and frame removal', () => {
  const { doc } = createFakeDom();
  const container = doc.createElement('div');
  const hiddenByCard = new Map([['card-a', false], ['card-b', false]]);
  const store = createEntityFrameStore({
    getCardRect: (id) => (id === 'card-a'
      ? { x: 100, y: 120, width: 320, height: 200 }
      : { x: 460, y: 120, width: 320, height: 200 }),
  });
  const ctrl = createEntityFrameController(doc, {
    store,
    container,
    onCardVisibilityChange: (cid, hidden) => {
      hiddenByCard.set(cid, Boolean(hidden));
    },
  });

  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-q4',
    label: 'Q4 정산',
    cardIds: ['card-a', 'card-b'],
  });
  const fid = promoted.frame.frameId;
  ctrl.syncAll();
  const expandedSnapshot = store.serialize();

  // Collapse hides both cards
  ctrl.toggleCollapse(fid, true);
  assert.equal(hiddenByCard.get('card-a'), true);
  assert.equal(hiddenByCard.get('card-b'), true);
  const collapsedSnapshot = store.serialize();

  // Simulate Cmd+Z Undo hydrating expanded snapshot -> cards MUST unhide immediately!
  store.hydrate(expandedSnapshot);
  ctrl.syncAll();
  assert.equal(hiddenByCard.get('card-a'), false);
  assert.equal(hiddenByCard.get('card-b'), false);

  // Simulate Cmd+Shift+Z Redo or Cold Restart hydrating collapsed snapshot -> cards MUST hide!
  store.hydrate(collapsedSnapshot);
  ctrl.syncAll();
  assert.equal(hiddenByCard.get('card-a'), true);
  assert.equal(hiddenByCard.get('card-b'), true);

  // Removing a collapsed frame MUST unhide its cards!
  store.removeFrame(fid);
  ctrl.syncAll();
  assert.equal(hiddenByCard.get('card-a'), false);
  assert.equal(hiddenByCard.get('card-b'), false);

  // Cross-realm duck-typed remapCardIds works with both Map and plain Object
  store.hydrate(expandedSnapshot);
  assert.equal(store.remapCardIds(new Map([['card-a', 'card-a-restored']])), 1);
  assert.deepEqual(store.getFrame(fid).cardIds, ['card-a-restored', 'card-b']);
  assert.equal(store.remapCardIds({ 'card-b': 'card-b-restored' }), 1);
  assert.deepEqual(store.getFrame(fid).cardIds, ['card-a-restored', 'card-b-restored']);

  ctrl.destroy();
});

test('P1-1 & P2-1: Storyline guards Korean IME Escape, yields to focused input, and skips closed target cards without leaving frames unfolded', () => {
  const { doc, win, documentElement } = createFakeDom();
  let camera = { pan: { x: 0, y: 0 }, zoom: 1 };
  const frameState = { id: 'ef-1', frameId: 'ef-1', collapsed: true, bounds: { x: 80, y: 80, width: 640, height: 360 } };
  const targets = {
    'card-1': { kind: 'card', id: 'card-1', rect: { x: 100, y: 120, width: 320, height: 220 } },
    // card-2 is closed (missing from targets) even though still listed in frameState
    'card-3': { kind: 'card', id: 'card-3', rect: { x: 800, y: 120, width: 320, height: 220 } },
  };
  const ctrl = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getCamera: () => camera,
    applyCamera: (next) => { camera = next; },
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 766 }),
    resolveTarget: (id) => targets[id] || null,
    getEntityFrames: () => ({
      getFrameForCard: (cid) => (cid === 'card-2' ? frameState : null),
      toggleCollapse: (id, force) => { if (id === 'ef-1') frameState.collapsed = Boolean(force); },
    }),
    reducedMotion: true,
  });

  ctrl.register({
    title: '닫힌 카드 건너뛰기',
    steps: [
      { targetId: 'card-1', zoom: 'micro', caption: '1단계' },
      { targetId: 'card-2', zoom: 'micro', caption: '닫힌 카드' },
      { targetId: 'card-3', zoom: 'micro', caption: '3단계' },
    ],
  });
  assert.equal(ctrl.start(0), true);
  assert.equal(ctrl.getStepIndex(), 0);

  // Korean IME composing Escape MUST NOT stop storyline
  win.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(ctrl.isPlaying(), true);
  win.dispatch('keydown', { key: 'Escape', keyCode: 229 });
  assert.equal(ctrl.isPlaying(), true);

  // Focused inline input Escape MUST yield to the input, not stop storyline
  doc.activeElement = doc.createElement('input');
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.isPlaying(), true);
  doc.activeElement = null;

  // Next skips closed card-2, rolls back ef-1 collapsed state, and lands cleanly on step 2 (card-3)!
  assert.equal(ctrl.next(), true);
  assert.equal(ctrl.getStepIndex(), 2);
  assert.equal(frameState.collapsed, true);

  // Normal Escape stops cleanly
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.isPlaying(), false);
  ctrl.dispose();
});

test('P1-1, P2-2 & Flow 41 P2: Connectors ignore IME Escape during drag; VisualWidgets generate unique same-ms IDs and settle Approval cleanly', () => {
  const { doc, win } = createFakeDom();
  const canvasLayer = doc.createElement('div');
  const cardA = doc.createElement('div');
  const ctrl = createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer,
    getTargetRect: () => ({ x: 80, y: 120, width: 240, height: 140 }),
    listTargets: () => [{ kind: 'card', id: 'card-a', element: cardA, rect: { x: 80, y: 120, width: 240, height: 140 } }],
    clientToWorld: (x, y) => ({ x, y }),
  });
  ctrl.attachMagneticPorts(cardA, 'card', 'card-a');
  cardA.querySelector('[data-testid="desk-port-right"]').dispatch('pointerdown', { clientX: 320, clientY: 190 });
  assert.equal(ctrl.isDragging(), true);
  win.dispatch('keydown', { key: 'Escape', isComposing: true });
  assert.equal(ctrl.isDragging(), true);
  win.dispatch('keydown', { key: 'Escape', keyCode: 229 });
  assert.equal(ctrl.isDragging(), true);
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.isDragging(), false);
  ctrl.dispose();

  // Same-millisecond widget specs produce unique IDs & approval requestIds
  const w1 = validateVisualWidgetSpec({ widgetType: 'approval', headline: '건 A', targetLabel: '팀 A', previewLines: ['1'] }, { now: 1700000000000 });
  const w2 = validateVisualWidgetSpec({ widgetType: 'approval', headline: '건 B', targetLabel: '팀 B', previewLines: ['2'] }, { now: 1700000000000 });
  assert.equal(w1.ok, true);
  assert.equal(w2.ok, true);
  assert.notEqual(w1.widget.id, w2.widget.id);
  assert.notEqual(w1.widget.requestId, w2.widget.requestId);

  // A settled approval has nothing left to press: its row of buttons goes, and the stamp says the decision once
  const rendered = renderVisualWidget(doc, w1.widget);
  const approveBtn = rendered.element.querySelector('[data-testid="wgt-approval-approve"]');
  const cancelBtn = rendered.element.querySelector('[data-testid="wgt-approval-cancel"]');
  assert.equal(approveBtn.hidden, false);
  assert.equal(cancelBtn.hidden, false);
  approveBtn.dispatch('click');
  assert.equal(approveBtn.hidden, false);
  assert.equal(approveBtn.getAttribute('data-chosen'), 'true');
  assert.match(approveBtn.textContent, /승인 완료됨/);
  assert.equal(cancelBtn.hidden, true);
  assert.equal(cancelBtn.disabled, true);
  assert.equal(rendered.element.querySelector('.egd-widget-approval-actions').hidden, true, 'nothing is left to press');

  // The stamp takes the focus so the keyboard is not left on a button that went. Pressed with the mouse, it draws no ring.
  for (const [detail, ring] of [[1, false], [0, undefined]]) {
    const again = renderVisualWidget(doc, w2.widget);
    const asked = [];
    again.element.querySelector('[data-testid="wgt-approval-status"]').focus = (options) => { asked.push(options?.focusVisible); };
    again.element.querySelector('[data-testid="wgt-approval-approve"]').dispatch('click', { detail });
    assert.deepEqual(asked, [ring]);
  }
});

test('Bridge Defense-in-Depth: empty update patch rejected, frame self-loop caught, prototype keys stripped, safe IDs enforced, live inspect redacted', async () => {
  // Reject empty connect update patch
  assert.equal(validateDeskConnectPayload({ action: 'update', id: 'c1' }).ok, false);

  // Reject mixed string/object frame self-loop ("ef-1" vs { kind: 'frame', id: 'ef-1' })
  assert.equal(validateDeskConnectPayload({ from: 'ef-1', to: { kind: 'frame', id: 'ef-1' }, label: '순환' }).ok, false);

  // Strip prototype pollution keys & sanitize malicious DOM ID characters
  const polluted = JSON.parse('{"kind":"widget","id":"bad\\"][<script>","undoGroupId":"u 1<x>","spec":{"widgetType":"chart","__proto__":{"polluted":true},"items":[{"label":"A","value":10}]}}');
  const checked = validateDeskAnnotatePayload(polluted);
  assert.equal(checked.ok, true);
  assert.equal(checked.payload.id, 'badscript');
  assert.equal(checked.payload.undoGroupId, 'u1x');
  assert.equal(Object.prototype.hasOwnProperty.call(checked.payload.spec, '__proto__'), false);

  // Live /v1/desk/inspect redacts local paths, emails, and secrets even if overlay returns raw strings
  let lastEvent = null;
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: (res, status, data) => { res.status = status; res.data = data; },
    readBody: async (req) => req._body || {},
    clientCount: () => 1,
    dispatchEvent: (ev) => { lastEvent = ev; return { ok: true, transportId: 't-1' }; },
    rpcTimeoutMs: 2000,
  });
  const fakePath = '/Users/' + 'corp/private/salary.xlsx';
  const fakeEmail = ['ceo', 'corp.example'].join('@');
  const fakeSecret = 'sk-' + 'LiveLeakSecretToken123456';
  const rRes = {};
  const p = handler({ method: 'GET' }, rRes, new URL('http://127.0.0.1:39218/v1/desk/inspect'));
  await handler({
    method: 'POST',
    _body: {
      requestId: lastEvent.requestId,
      transportId: 't-1',
      ok: true,
      result: {
        cards: [{ id: 'c1', title: `file=${fakePath} mail=${fakeEmail} tok=${fakeSecret}` }],
      },
    },
  }, {}, new URL('http://127.0.0.1:39218/v1/desk/respond'));
  await p;
  assert.equal(rRes.status, 200);
  const title = rRes.data.cards[0].title;
  assert.equal(title.includes('salary.xlsx'), false);
  assert.equal(title.includes(fakeEmail), false);
  assert.equal(title.includes(fakeSecret), false);
  handler.dispose();
});

test('Surface & CSS hardening contracts: IME guards, Korean Cmd+Z, board cleanup, narrow Side-Dock HUD/Menu, curved resize grip', () => {
  const jsSrc = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const cssSrc = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const fileViewSrc = fs.readFileSync(new URL('../overlay/resources/EGDeskFileView.sys.mjs', import.meta.url), 'utf8');

  assert.match(jsSrc, /ev\.code === 'KeyZ' \|\| String\(ev\.key \|\| ''\)\.toLowerCase\(\) === 'z'/);
  assert.match(jsSrc, /function boardConnectorsForMembers\(/);
  assert.match(jsSrc, /function boardEntityFramesForMembers\(/);
  assert.match(jsSrc, /function restoreBoardEntityFrames\(/);
  assert.match(jsSrc, /onCanvasConnectModeMouseDown/);
  assert.match(jsSrc, /if \(typeof reopenSpawnUndone === 'function'\) reopenSpawnUndone\(card\);/);
  assert.match(jsSrc, /try \{ state\.entityFrames\?\.unbindCard\?\.\(card\.id\); \} catch \{\}/);
  assert.match(fileViewSrc, /flex: 1 1 6rem; min-width: 0;/);

  const canvasToolsStart = cssSrc.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-BEGIN */');
  assert.ok(canvasToolsStart > 0);
  const canvasToolsCss = cssSrc.slice(canvasToolsStart);
  assert.match(canvasToolsCss, /\.egd-side-dock-collapsed:not\(\.egd-side-dock-left\) #egd-canvas-design-bar/);
  assert.match(canvasToolsCss, /#egd-canvas-design-bar:has\(#egd-canvas-widget-menu\)/);
  assert.match(canvasToolsCss, /\.egd-side-dock-left:not\(\.egd-side-dock-collapsed\) #egd-storyline-hud[\s\S]*max-width:/);
  assert.match(canvasToolsCss, /\.egd-card-resize-hit-se::after[\s\S]*border-bottom-right-radius: 10px/);
});

test('Macro-Fold connector sync & Storyline playback auto-pin-open from 0.42x Macro zoom', () => {
  const { doc, win, documentElement } = createFakeDom();
  const container = doc.createElement('div');
  const hiddenByCard = new Map([['card-m1', false], ['card-m2', false]]);
  const layoutEvents = [];
  const store = createEntityFrameStore({
    getCardRect: (id) => (id === 'card-m1'
      ? { x: 100, y: 120, width: 320, height: 200 }
      : { x: 460, y: 120, width: 320, height: 200 }),
  });
  const frameCtrl = createEntityFrameController(doc, {
    store,
    container,
    autoMacroFold: true,
    onCardVisibilityChange: (cid, hidden) => {
      hiddenByCard.set(cid, Boolean(hidden));
    },
    onLayoutOrVisibilityChange: (ev) => {
      layoutEvents.push(ev);
    },
  });

  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-macro',
    label: '거시 접기 주제',
    cardIds: ['card-m1', 'card-m2'],
  });
  const fid = promoted.frame.frameId;
  frameCtrl.syncAll();

  // Zoom out to Macro (0.42x) -> frame macro-folds, cards hide, onLayoutOrVisibilityChange fires once for connector rerouting
  frameCtrl.syncZoomLod(0.42);
  assert.equal(frameCtrl.isMacroFolded(fid), true);
  assert.equal(hiddenByCard.get('card-m1'), true);
  assert.equal(hiddenByCard.get('card-m2'), true);
  assert.equal(layoutEvents.some((e) => e.reason === 'zoom-lod'), true);

  // Storyline starting from Macro-Folded state auto-pins-open the frame so hidden member card becomes visible & resolvable!
  let camera = { pan: { x: 0, y: 0 }, zoom: 0.42 };
  const tour = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getCamera: () => camera,
    applyCamera: (next) => { camera = next; },
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 766 }),
    resolveTarget: (id) => {
      if (id === 'card-ext') return { kind: 'card', id, rect: { x: 960, y: 120, width: 320, height: 220 } };
      if ((id === 'card-m1' || id === 'card-m2') && !hiddenByCard.get(id)) {
        return { kind: 'card', id, rect: { x: 100, y: 120, width: 320, height: 200 } };
      }
      return null;
    },
    getEntityFrames: () => ({
      getFrame: (id) => store.getFrame(id),
      getFrameForCard: (cid) => store.getFrameForCard(cid),
      toggleCollapse: (id, force) => frameCtrl.toggleCollapse(id, force),
      togglePinOpen: (id, force) => frameCtrl.togglePinOpen(id, force),
      isPinnedOpen: (id) => frameCtrl.isPinnedOpen(id),
      isMacroFolded: (id) => frameCtrl.isMacroFolded(id),
    }),
    reducedMotion: true,
  });

  tour.register({
    title: '거시 접기에서 카드 진입',
    steps: [
      { targetId: 'card-m1', zoom: 'micro', caption: '거시 접기 안쪽 카드' },
      { targetId: 'card-ext', zoom: 'micro', caption: '바깥 카드' },
    ],
  });
  assert.equal(tour.start(0), true);
  assert.equal(tour.getStepIndex(), 0);
  assert.equal(frameCtrl.isPinnedOpen(fid), true);
  assert.equal(frameCtrl.isMacroFolded(fid), false);
  assert.equal(hiddenByCard.get('card-m1'), false);

  // Moving to external card unpins the frame cleanly so it returns to Macro-Fold at 0.42x!
  assert.equal(tour.next(), true);
  assert.equal(tour.getStepIndex(), 1);
  assert.equal(frameCtrl.isPinnedOpen(fid), false);
  assert.equal(frameCtrl.isMacroFolded(fid), true);
  assert.equal(hiddenByCard.get('card-m1'), true);

  // Manual toggleCollapse also triggers onLayoutOrVisibilityChange
  const countBeforeCollapse = layoutEvents.length;
  frameCtrl.toggleCollapse(fid, true);
  assert.ok(layoutEvents.length > countBeforeCollapse);
  assert.equal(layoutEvents[layoutEvents.length - 1].reason, 'toggle-collapse');

  // Staff Audit P1-3: destroying controller while frame is collapsed MUST unhide all collapsed member cards!
  assert.equal(hiddenByCard.get('card-m1'), true);
  assert.equal(hiddenByCard.get('card-m2'), true);
  frameCtrl.destroy();
  assert.equal(hiddenByCard.get('card-m1'), false);
  assert.equal(hiddenByCard.get('card-m2'), false);

  tour.dispose();
});

test('Staff Audit P1-1, P1-2, P1-4 & P2-4: quiet restoreFrame with canonical subjectId, post-hydrate board refresh, memo tether dedup, and anti-text-dump shadow defense', () => {
  // P1-1: allowDuplicateSubject lets two projections share canonical subjectId with distinct frameIds
  const store = createEntityFrameStore();
  const r1 = store.promoteSubjectToFrame({ frameId: 'ef-q4-egd-board-1', subjectId: 'subj-q4', label: 'Q4', cardIds: ['c1'], allowDuplicateSubject: true });
  const r2 = store.promoteSubjectToFrame({ frameId: 'ef-q4-egd-board-2', subjectId: 'subj-q4', label: 'Q4', cardIds: ['c2'], allowDuplicateSubject: true });
  assert.equal(r1.created, true);
  assert.equal(r2.created, true);
  assert.equal(r1.frame.subjectId, 'subj-q4');
  assert.equal(r2.frame.subjectId, 'subj-q4');
  assert.notEqual(r1.frame.frameId, r2.frame.frameId);
  // P2-1: remapCardIds ignores non-string / blank mapped values
  assert.equal(store.remapCardIds({ c1: '   ', c2: 42 }), 0);

  // P2-4: empty top-level string cannot shadow oversized spec.headline in Anti-Text-Dump
  const shadowed = validateDeskAnnotatePayload({
    kind: 'widget',
    headline: '',
    spec: {
      widgetType: 'approval',
      headline: '가'.repeat(500),
      targetLabel: '운영팀',
      previewLines: ['1'],
    },
  });
  assert.equal(shadowed.ok, false);
  assert.equal(shadowed.reason, 'anti-text-dump');

  // P1-1, P1-2, P1-4, P2-2, P2-3 source contracts
  const jsSrc = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  assert.match(jsSrc, /const restoreFn = state\?\.entityFrames\?\.restoreFrame;/);
  assert.match(jsSrc, /allowDuplicateSubject: true/);
  assert.match(jsSrc, /state\.entityFrames\?\.syncAll\?\.\(\);\s*\n\s*for \(const projection of Object\.values\(state\.boards\.projections \|\| \{\}\)\) \{\s*\n\s*try \{ refreshBoardRegion\(projection\); \}/);
  assert.match(jsSrc, /const syncMemoTethers = \(\) =>/);
  assert.match(jsSrc, /if \(ev\.target\?\.closest\?\.\('button, input, a'\)\) return;\s*\n\s*if \(state\.canvasConnectors\?\.isConnectMode\?\.\(\)\) return;/);
  assert.match(jsSrc, /ev\.which === 229 \|\| ev\.key === 'Process'/);
  assert.match(jsSrc, /if \(Number\.isFinite\(geometry\.zIndex\) && geometry\.zIndex > 0\)/);

  // Staff Re-Audit P1-1: Korean Hangul Entity Frame IDs MUST survive cleanSafeId intact while XSS chars are stripped
  const krArrange = validateDeskArrangePayload({
    frames: [{ action: 'collapse', frameId: 'eframe:법인카드-정산', subjectId: 'subject:결재-승인' }],
  });
  assert.equal(krArrange.ok, true);
  assert.equal(krArrange.payload.frames[0].frameId, 'eframe:법인카드-정산');
  assert.equal(krArrange.payload.frames[0].subjectId, 'subject:결재-승인');

  const krConnect = validateDeskConnectPayload({
    from: { kind: 'frame', id: 'eframe:법인카드-정산' },
    to: { kind: 'frame', id: 'eframe:결재-승인' },
    label: '정산 전달',
  });
  assert.equal(krConnect.ok, true);
  assert.equal(krConnect.payload.from.id, 'eframe:법인카드-정산');
  assert.equal(krConnect.payload.to.id, 'eframe:결재-승인');

  const krChoreo = validateDeskChoreographPayload({
    title: '한글 프레임 투어',
    steps: [{ targetId: 'eframe:법인카드-정산<script>', targetKind: 'frame', zoom: 'meso', caption: '1단계' }],
  });
  assert.equal(krChoreo.ok, true);
  assert.equal(krChoreo.payload.steps[0].targetId, 'eframe:법인카드-정산script');
});

test('Visual Widget 1st-class integration: Side-Dock label/kind, Cmd+K subtitle, Edge Dots, Focus Switcher, and Drop-to-Discuss', () => {
  assert.equal(SIDE_DOCK_TEXT.kindLabels.widget, '위젯');
  assert.equal(formatSideDockStackHeaderTitle('위젯 · Q4 운송사 정산 비교', 'widget'), 'Q4 운송사 정산 비교');

  const jsSrc = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const sdSrc = fs.readFileSync(new URL('../overlay/resources/EGDeskSideDock.sys.mjs', import.meta.url), 'utf8');
  assert.match(sdSrc, /widget: '위젯'/);
  assert.match(sdSrc, /\.egd-widget-card-title/);
  assert.match(jsSrc, /if \(card\.classList\.contains\('egd-widget-card'\)\) \{\s*\n\s*const wType =/);
  assert.match(jsSrc, /\['egd-widget-card', 'widget'\]/);
  assert.match(jsSrc, /if \(kind === 'widget'\)/);
  assert.match(jsSrc, /card\._widgetRecord\?\.title/);

  // Focus Mode / 2-Pane Split isolation: hide connectors/frames/storyline/ports/design-bar on focus enter and sync back on exit
  const cssSrc = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const canvasToolsCss = cssSrc.slice(cssSrc.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-BEGIN */'));
  assert.match(canvasToolsCss, /\.egd-card-focus-split[\s\S]*#egd-canvas-connectors-layer/);
  assert.match(canvasToolsCss, /\.egd-card-focus-split[\s\S]*#egd-entity-frames-layer/);
  assert.match(canvasToolsCss, /\.egd-card-focus-split[\s\S]*#egd-storyline-hud/);
  assert.match(canvasToolsCss, /\.egd-card-focus-split[\s\S]*\.egd-desk-port/);
  assert.match(canvasToolsCss, /#egd-side-dock \.egd-desk-port/);
  assert.match(jsSrc, /try \{ state\.canvasConnectors\?\.setConnectMode\?\.\(false\); \} catch \{\}/);
});

test('Card Minimize recognizes 1st-class Visual Widgets, connectors/frames use collapsed 96x96 rect, and Macro-Fold hides duplicate pinOpen button', async () => {
  const CardMinimize = await import('../overlay/resources/EGDeskCardMinimize.sys.mjs');
  const widgetCard = {
    classList: { contains: (c) => c === 'egd-widget-card' || c === 'egd-canvas-card' },
    dataset: { widgetType: 'approval' },
    _widgetRecord: { title: 'Q4 배차 확정 승인', widgetType: 'approval' },
  };
  assert.equal(CardMinimize.detectMinimizedCardKind(widgetCard), 'widget');
  const model = CardMinimize.resolveMinimizedCardTile(widgetCard);
  assert.equal(model.kind, 'widget');
  assert.equal(model.title, 'Q4 배차 확정 승인');
  assert.equal(model.subtitle, '승인 위젯');

  const diagramCard = {
    id: 'w-diag-min',
    classList: { contains: (c) => c === 'egd-widget-card' },
    dataset: { widgetType: 'diagram' },
    _widgetRecord: { title: '발주 프로세스 도식', widgetType: 'diagram' },
  };
  assert.equal(CardMinimize.resolveMinimizedCardTile(diagramCard).subtitle, '도식 위젯');

  const protoCard = {
    id: 'w-proto-min',
    classList: { contains: (c) => c === 'egd-widget-card' },
    dataset: { widgetType: 'constructor' },
    _widgetRecord: { title: '안전 폴백 위젯', widgetType: 'constructor' },
  };
  assert.equal(CardMinimize.resolveMinimizedCardTile(protoCard).subtitle, '위젯');

  // Verify surface collapsed rect & setCollapsed connector/frame sync wiring + Connect Mode Design Bar sync + Terminal port unclipping
  const jsSrc = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const cssSrc = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const canvasToolsCss = cssSrc.slice(cssSrc.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-BEGIN */'));
  assert.match(jsSrc, /if \(card\.classList\?\.contains\?\.\('egd-card-collapsed'\) && !card\.classList\?\.contains\?\.\('egd-card-fullscreen'\)\)/);
  assert.match(jsSrc, /try \{ state\.canvasConnectors\?\.syncAll\?\.\(\); \} catch \{\}/);
  assert.match(jsSrc, /setConnectMode: \(active\) => \{\s*\n\s*const res = controller\.setConnectMode\(active\);\s*\n\s*try \{ state\.canvasDesignBar\?\.sync\?\.\(\); \} catch \{\}/);
  assert.match(jsSrc, /moveFrameWithCards: \(frameId, dx, dy, opts\) => \{\s*\n\s*const res = store\.moveFrameWithCards\(frameId, dx, dy, opts\);\s*\n\s*controller\.syncAll\(\);\s*\n\s*try \{ state\.canvasConnectors\?\.syncAll\?\.\(\); \} catch \{\}/);
  assert.match(jsSrc, /const safeSubjectId = sanitizeDeskSafeId\(fOp\.subjectId, 96\)\s*\n\s*\|\| \(safeFrameId \? `subj:\$\{safeFrameId\}` : `desk-frame-\$\{Date\.now\(\)\.toString\(36\)\}-\$\{frameCreateSeq\}`\);/);
  assert.match(jsSrc, /state\.spatialStoryline\?\.stop\?\.\(\{ reason: 'board-restore', keepHud: false \}\);/);
  assert.match(jsSrc, /state\.spatialStoryline\.stop\(\{ reason: 'board-switch', keepHud: false \}\);/);
  assert.match(jsSrc, /onUnpinCard: \(card, \{ focus \}\) => \{[\s\S]*?state\.canvasConnectors\?\.syncAll\?\.\(\);/);
  assert.match(jsSrc, /function pinCardToSideDock\(card, options = \{\}\) \{[\s\S]*?state\.canvasConnectors\?\.syncAll\?\.\(\);/);
  assert.match(jsSrc, /const storylineHud = document\.getElementById\('egd-storyline-hud'\);[\s\S]*?top = Math\.max\(top, stRect\.bottom \+ margin\);/);
  assert.match(canvasToolsCss, /:is\(\.egd-terminal-card, \.egd-ontology-card\):not\(\.egd-card-fullscreen, \.egd-card-collapsed, \.egd-side-dock-card\) \{\s*\n\s*overflow: visible;/);
  assert.match(canvasToolsCss, /\[data-desk-connect-mode="true"\], \[data-desk-connecting="true"\][\s\S]*\.egd-zoom-out-controls \{\s*\n\s*display: none;/);
  assert.match(canvasToolsCss, /\.egd-side-dock-collapsed:not\(\.egd-side-dock-left\) #egd-canvas-design-bar \{\s*\n\s*right: 106px;/);
  assert.match(canvasToolsCss, /:root\.egd-design-virtual \*\|\*\.egd-canvas-connectors-svg \{\s*\n[\s\S]*?z-index: 4;/);
  assert.match(canvasToolsCss, /:has\(> #egd-storyline-hud:not\(\[hidden\]\)\) #egd-desk-minimap \{\s*\n\s*top: 114px;/);
  assert.match(canvasToolsCss, /:has\(#egd-rail-search-results, #egd-agenda-switcher\) #egd-storyline-hud \{\s*\n\s*display: none;/);
  assert.match(canvasToolsCss, /#egd-side-dock\[data-layout="stack"\] :is\(\.egd-widget-card, \.egd-file-card\)\.egd-side-dock-card > \.egd-card-header \{\s*\n\s*display: none;/);

  // Behavioral test: EGDeskSpatialTour goToStep auto-unfold for meso/auto vs preserve folded for macro overview
  const SpatialTour = await import('../overlay/resources/EGDeskSpatialTour.sys.mjs');
  const { doc: tourDoc } = createFakeDom();
  const frameState = { id: 'eframe:test-tour', collapsed: true, pinnedOpen: false };
  const toggleCalls = [];
  const fakeFrames = {
    getFrame: (id) => (id === frameState.id ? frameState : null),
    getFrameForCard: () => null,
    toggleCollapse: (id, next) => { toggleCalls.push(['collapse', id, next]); frameState.collapsed = next; },
    isMacroFolded: () => false,
    isPinnedOpen: () => frameState.pinnedOpen,
    togglePinOpen: (id, next) => { toggleCalls.push(['pin', id, next]); frameState.pinnedOpen = next; },
  };
  const tourCtrl = SpatialTour.createStorylineController({
    document: tourDoc,
    window: { addEventListener() {}, removeEventListener() {}, performance: { now: () => 0 } },
    mountHost: tourDoc.documentElement,
    getEntityFrames: () => fakeFrames,
    resolveTarget: (id) => (id === frameState.id ? { kind: 'frame', id, rect: { x: 100, y: 100, width: 400, height: 260 }, element: null } : null),
    reducedMotion: true,
  });
  tourCtrl.register({
    title: '프레임 줌 검증',
    steps: [
      { targetId: frameState.id, targetKind: 'frame', zoom: 'macro', caption: '거시 조감' },
      { targetId: frameState.id, targetKind: 'frame', zoom: 'meso', caption: '중간 펼침' },
      { targetId: frameState.id, zoom: 'micro', caption: '자동 종류 펼침' },
    ],
  });
  assert.equal(tourCtrl.goToStep(0), true);
  assert.equal(frameState.collapsed, true, 'macro overview step MUST NOT unfold a collapsed Entity Frame');
  assert.equal(tourCtrl.goToStep(1), true);
  assert.equal(frameState.collapsed, false, 'meso frame step MUST auto-unfold a collapsed Entity Frame');
  tourCtrl.stop({ reason: 'reset', keepHud: true });
  assert.equal(frameState.collapsed, true, 'stop MUST restore auto-unfolded Entity Frame');
  assert.equal(tourCtrl.goToStep(2), true);
  assert.equal(frameState.collapsed, false, 'targetKind=auto non-macro step targeting a frame MUST auto-unfold it');
  tourCtrl.dispose();

  // Behavioral test: Storyline with reducedMotion=false MUST actually run multi-frame parabolic arc (fromCamera/toCamera contract!)
  const { doc: arcDoc } = createFakeDom();
  const appliedCameras = [];
  let fakeNow = 1000;
  const rafQueue = [];
  const arcCtrl = SpatialTour.createStorylineController({
    document: arcDoc,
    window: {
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: (cb) => { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame: () => {},
      performance: { now: () => fakeNow },
    },
    mountHost: arcDoc.documentElement,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 0.9 }),
    applyCamera: (cam) => { appliedCameras.push(cam); },
    resolveTarget: () => ({ kind: 'card', id: 'c-far', rect: { x: 1400, y: 600, width: 420, height: 260 }, element: null }),
    reducedMotion: () => false,
  });
  arcCtrl.register({ title: '부드러운 곡선 이동', steps: [{ targetId: 'c-far', zoom: 'micro', caption: '원거리 이동' }] });
  assert.equal(arcCtrl.start(0), true);
  assert.ok(rafQueue.length >= 1, 'non-reducedMotion Storyline MUST schedule requestAnimationFrame arc instead of instant cut');
  for (let step = 0; step < 8 && rafQueue.length > 0; step += 1) {
    const cb = rafQueue.shift();
    fakeNow += 120;
    cb(fakeNow);
  }
  assert.ok(appliedCameras.length >= 4, `expected >= 4 animated arc frames, got ${appliedCameras.length}`);
  arcCtrl.dispose();

  // Verify Macro-Fold hides redundant pinOpenBtn while collapseBtn shows '펼치기'
  const EntityFrames = await import('../overlay/resources/EGDeskEntityFrames.sys.mjs');
  const { doc } = createFakeDom();
  const container = doc.createElement('div');
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: () => ({ x: 100, y: 100, width: 320, height: 220 }),
  });
  const ctrl = EntityFrames.createEntityFrameController(doc, { store, container, autoMacroFold: true });
  const promoted = store.promoteSubjectToFrame({
    subjectId: 'subj-macro-btn',
    label: '거시 버튼 테스트',
    cardIds: ['c1', 'c2'],
    bounds: { x: 100, y: 100, width: 520, height: 280 },
  });
  ctrl.syncAll();
  const frameNode = container.querySelector('.egd-entity-frame');
  const pinBtn = frameNode.querySelector('[data-testid="entity-frame-pin-open"]');
  const collapseBtn = frameNode.querySelector('[data-testid="entity-frame-collapse-toggle"]');
  assert.equal(pinBtn.hidden, false, 'expanded frame shows pinOpenBtn');
  assert.equal(collapseBtn.textContent, '접기');
  ctrl.syncZoomLod(0.42);
  assert.equal(pinBtn.hidden, true, 'macro-folded frame hides redundant pinOpenBtn beside 펼치기');
  assert.equal(collapseBtn.textContent, '펼치기');
  ctrl.togglePinOpen(promoted.frame.frameId, true);
  assert.equal(pinBtn.hidden, false, 'pinned-open frame restores pinOpenBtn so user can unpin');
  ctrl.destroy();
});

test('Flow 58 a11y: SpatialTour 1st Escape pauses playback, 2nd Escape yields to open overlays, and dismisses paused HUD when clear', () => {
  const { doc, win, documentElement } = createFakeDom();
  doc.getElementById = (id) => {
    const walk = (n) => {
      if (!n) return null;
      if (n.id === id) return n;
      for (const c of n.children || []) {
        const hit = walk(c);
        if (hit) return hit;
      }
      return null;
    };
    return walk(documentElement) || walk(doc.body);
  };
  const cardA = doc.createElement('div');
  cardA.id = 'wgt-esc-a';
  doc.body.appendChild(cardA);

  const tour = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 756 }),
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    resolveTarget: (id) => (id === 'wgt-esc-a' ? { kind: 'card', id, rect: { x: 100, y: 100, width: 320, height: 220 } } : null),
    reducedMotion: () => true,
  });

  tour.register({ title: 'ESC 검수', steps: [{ targetId: 'wgt-esc-a', caption: '1단계' }] });
  assert.equal(tour.start(0), true);
  assert.equal(tour.isPlaying(), true);

  // 1st Escape pauses playback while keeping HUD mounted
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isPlaying(), false, '1st Escape pauses active Storyline playback');
  assert.equal(tour.isRegistered(), true, '1st Escape keeps paused HUD registered');
  const hud = doc.getElementById('egd-storyline-hud');
  assert.equal(hud.hidden, false, 'paused HUD stays visible after 1st Escape');

  // When a higher overlay (#egd-agenda-switcher) is open, 2nd Escape yields without dismissing Storyline
  const switcher = doc.createElement('div');
  switcher.id = 'egd-agenda-switcher';
  doc.body.appendChild(switcher);
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isRegistered(), true, 'Escape yields while #egd-agenda-switcher is open');

  // Once overlay closes, 2nd Escape dismisses the paused Storyline HUD cleanly
  switcher.remove();
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isRegistered(), false, '2nd Escape dismisses paused Storyline HUD');
  assert.equal(hud.hidden, true, 'dismissed Storyline HUD is hidden');
  tour.dispose();
});

test('Flow 56 minimize: Idle Terminal card uses "터미널" instead of "세션 없음", while active session keeps its name', () => {
  const { doc } = createFakeDom();
  const idleTerm = doc.createElement('div');
  idleTerm.className = 'egd-canvas-card egd-terminal-card';
  idleTerm.dataset.deskWindowKind = 'terminal';
  const idleSession = doc.createElement('span');
  idleSession.className = 'egd-terminal-session';
  idleSession.setAttribute('data-egd-empty', 'true');
  idleSession.textContent = '세션 없음';
  idleTerm.appendChild(idleSession);
  const idleDesc = describeMinimizedCard(idleTerm);
  assert.equal(idleDesc.title, '터미널', 'idle minimized Terminal falls back to 터미널 instead of 세션 없음');

  const liveTerm = doc.createElement('div');
  liveTerm.className = 'egd-canvas-card egd-terminal-card';
  liveTerm.dataset.deskWindowKind = 'terminal';
  const liveSession = doc.createElement('span');
  liveSession.className = 'egd-terminal-session';
  liveSession.textContent = 'deploy-prod';
  liveTerm.appendChild(liveSession);
  const liveDesc = describeMinimizedCard(liveTerm);
  assert.equal(liveDesc.title, 'deploy-prod', 'active minimized Terminal preserves real session name');
});

test('Flow 55/56 connectors: vertical intra-frame pills stay centered (no -24px straddle), while narrow horizontal gaps clamp maxWidth', () => {
  const { doc, win } = createFakeDom();
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  doc.body.appendChild(layer);

  const rects = new Map([
    ['card-top', { x: 100, y: 100, width: 400, height: 200 }],
    ['card-bot', { x: 100, y: 360, width: 400, height: 200 }],
    ['card-left', { x: 700, y: 100, width: 300, height: 200 }],
    ['card-right', { x: 1090, y: 100, width: 300, height: 200 }],
  ]);
  const ctrl = createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer: layer,
    getTargetRect: (_kind, id) => rects.get(id) || null,
    listTargets: () => [],
  });
  ctrl.store.addConnector({ from: 'card-top', to: 'card-bot', label: '수주 실적', state: 'done' });
  ctrl.store.addConnector({ from: 'card-left', to: 'card-right', label: '문서 → 도식 정리', state: 'active' });
  ctrl.syncAll();

  const pills = layer.querySelectorAll('.egd-desk-connector-pill');
  assert.equal(pills.length, 2);
  const vertPill = pills[0];
  const horizPill = pills[1];
  assert.equal(vertPill.getAttribute('data-connector-tight'), null, 'vertical connector never triggers isTightHoriz');
  assert.equal(vertPill.style.maxWidth || '', '', 'vertical connector never clamps maxWidth to vertical gap distance');
  assert.equal(parseFloat(vertPill.style.top), 330, 'vertical connector pill centers at midpoint y=330 without -24px upper-border shift');
  assert.equal(horizPill.getAttribute('data-connector-tight'), 'true', 'narrow 90px horizontal corridor triggers tight pill layout');
  assert.ok(parseFloat(horizPill.style.maxWidth) >= 64 && parseFloat(horizPill.style.maxWidth) <= 80,
    `narrow horizontal corridor clamps pill maxWidth inside gap (got ${horizPill.style.maxWidth})`);
  ctrl.dispose();
});

test('Flow 55/57/53 contracts: RailSearch Ask copy fits without truncation, Undo/Redo syncs EntityFrames, and Minimap jump clears open Minimap', () => {
  const askRow = buildRailSearchAskRow('물류', { threadId: 'dm-1', label: 'Codex에게 요청' });
  assert.ok(askRow, 'Agent ask row exists for non-empty Korean query');
  assert.match(askRow.subtitle, /초안/);
  assert.match(askRow.subtitle, /보내기는 직접/);
  assert.ok(askRow.subtitle.length <= 28, `Agent ask subtitle stays compact to avoid Cmd+K truncation (len=${askRow.subtitle.length})`);

  const surfaceJs = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const undoMatch = surfaceJs.match(/const runHistoryStep = \(result, verb\) => \{[\s\S]*?const undoLayout =/);
  assert.ok(undoMatch, 'runHistoryStep located in surface runtime');
  assert.equal((undoMatch[0].match(/state\.entityFrames\?\.syncAll\?\.\(\)/g) || []).length, 2,
    'both normal and atomic Undo/Redo branches sync EntityFrame bounds before connectors');
  assert.match(surfaceJs, /function moveCameraToMinimapNode[\s\S]{0,900}egd-desk-minimap/,
    'moveCameraToMinimapNode accounts for open #egd-desk-minimap width when framing target card');
});

test('Staff Audit P1-1: SpatialTour Escape respects repeat, Focus View, protected content targets, higher overlays, and detaches on HUD removal', () => {
  const { doc, win, documentElement } = createFakeDom();
  let higherOpen = false;
  let keydownCount = 0;
  const origAdd = win.addEventListener.bind(win);
  const origRemove = win.removeEventListener.bind(win);
  win.addEventListener = (t, fn, cap) => { if (t === 'keydown') keydownCount += 1; return origAdd(t, fn, cap); };
  win.removeEventListener = (t, fn, cap) => { if (t === 'keydown') keydownCount = Math.max(0, keydownCount - 1); return origRemove(t, fn, cap); };

  const cardA = doc.createElement('div');
  cardA.id = 'wgt-p1-a';
  doc.body.appendChild(cardA);

  const tour = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 756 }),
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    resolveTarget: (id) => (id === 'wgt-p1-a' ? { kind: 'card', id, rect: { x: 100, y: 100, width: 320, height: 220 } } : null),
    hasHigherOverlay: () => higherOpen,
    reducedMotion: () => true,
  });

  tour.register({ title: 'Staff P1-1', steps: [{ targetId: 'wgt-p1-a', caption: '1단계' }] });
  tour.start(0);

  // Key repeat Escape must not pause/dismiss
  win.dispatch('keydown', { key: 'Escape', repeat: true });
  assert.equal(tour.isPlaying(), true, 'repeated Escape ignored while playing');

  // 1st Escape pauses playback cleanly
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isPlaying(), false);
  assert.equal(tour.isRegistered(), true);

  // Higher overlay open -> paused Escape yields
  higherOpen = true;
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isRegistered(), true, 'paused Escape yields when hasHigherOverlay() is true');
  higherOpen = false;

  // Focus View root class active -> paused Escape yields
  documentElement.classList.add('egd-card-fullscreen-active');
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(tour.isRegistered(), true, 'paused Escape yields while Focus View hides Storyline HUD');
  documentElement.classList.remove('egd-card-fullscreen-active');

  // Embedded <browser> / .xterm target -> paused Escape yields
  const browserEl = doc.createElement('browser');
  win.dispatch('keydown', { key: 'Escape', target: browserEl });
  assert.equal(tour.isRegistered(), true, 'paused Escape yields when target is <browser>');

  // External HUD removal cleans up dangling window keydown listener without throwing
  const hud = documentElement.children.find((n) => n.id === 'egd-storyline-hud');
  assert.ok(hud);
  hud.remove();
  hud.isConnected = false;
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(keydownCount, 0, 'dangling window keydown listener unbound after external HUD detach');
  tour.dispose();
});

test('Staff Audit P1-2/P2-1/P2-2 & Flows 60/61 contracts: Side-Dock/Focus getCardRect isolation, batch syncAll, Desk Menu/Export popover dismissal, and Cmd+K design-bar yield', () => {
  const surfaceJs = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const surfaceCss = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

  assert.match(surfaceJs, /egd-card-focus-split-secondary[\s\S]{0,60}split\?\.cardId === card\.id[\s\S]{0,920}egd-side-dock-card[\s\S]{0,200}egd-card-fullscreen/,
    'EntityFrame getCardRect preserves saved canvas snapshot for Side-Dock, Fullscreen, and verified Focus Split Secondary cards');
  assert.match(surfaceJs, /batchSyncing = true;[\s\S]{0,1200}if \(batchNeedsPersist\)/,
    'EntityFrame syncAll batches persistEntityFrames() once per pass');
  assert.match(surfaceJs, /function toggleDeskMenu[\s\S]{0,3900}dismissTransientDeskPopovers\(\{ except: 'desk-menu' \}\)/,
    'toggleDeskMenu dismisses open Board Switcher and other transient popovers');
  assert.match(surfaceJs, /function toggleDeskMenu[\s\S]{0,3900}getElementById\('egd-board-notice'\)\?\.remove\?\.\(\)/,
    'toggleDeskMenu clears #egd-board-notice so toast never covers the Desk menu');
  assert.match(surfaceJs, /function toggleDeskMenu[\s\S]{0,3900}hasLiveAnchorRect/,
    'toggleDeskMenu guards against zero-rect anchors and clamps menu cleanly inside right viewport edge');
  assert.match(surfaceJs, /function openPortableExport[\s\S]{0,300}dismissTransientDeskPopovers\(\)/,
    'openPortableExport dismisses open popovers before showing #egd-portable-dialog');
  assert.match(surfaceJs, /setAttribute\?\.\('data-egd-rail-search-open', 'true'\)/,
    'openRailSearchPanel marks root with data-egd-rail-search-open');
  assert.match(surfaceJs, /removeAttribute\?\.\('data-egd-rail-search-open'\)/,
    'closeRailSearchPanel clears data-egd-rail-search-open');
  assert.match(surfaceCss, /:root\.egd-design-virtual\[data-egd-rail-search-open="true"\] #egd-canvas-design-bar/,
    'CSS yields #egd-canvas-design-bar when Cmd+K search popover is open');
  assert.match(surfaceCss, /:root\.egd-design-virtual \.egd-store-panel input\[type="checkbox"\][\s\S]{0,180}box-shadow: inset 0 0 0 1\.5px/,
    'CSS ensures high-contrast checkbox inner border inside modal store panels without violating focus outline tokens');
  const virtualStart = surfaceCss.indexOf('EGD-DESIGN-VIRTUAL-BEGIN');
  assert.ok(virtualStart > 0);
  assert.doesNotMatch(surfaceCss.slice(virtualStart), /prefers-color-scheme|data-egd-theme/,
    'EGD-DESIGN-VIRTUAL block stays 100% zero-scheme-selector (tokens-only)');
});

test('Flows 62/64 contracts: Board/Desk History & Conflict dismiss transient popovers, Storyline playback suppresses left-rail yield, and empty-desk cues clear WCAG AA', () => {
  const surfaceJs = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const surfaceCss = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

  assert.match(surfaceJs, /function showBoardConflict[\s\S]{0,220}dismissTransientDeskPopovers\(\{ except: 'board-conflict' \}\)/,
    'showBoardConflict dismisses open transient popovers before mounting #egd-board-conflict');
  assert.match(surfaceJs, /async function openBoardHistoryPanel[\s\S]{0,220}dismissTransientDeskPopovers\(\{ except: 'board-history' \}\)/,
    'openBoardHistoryPanel dismisses open #egd-agenda-switcher and other popovers before mounting #egd-board-history');
  assert.match(surfaceJs, /async function openDeskHistoryPanel[\s\S]{0,220}dismissTransientDeskPopovers\(\{ except: 'desk-history' \}\)/,
    'openDeskHistoryPanel dismisses open #egd-agenda-switcher and other popovers before mounting #egd-desk-history');
  assert.match(surfaceJs, /data-egd-chrome-mode.*briefing[\s\S]{0,160}state\.spatialStoryline\?\.isPlaying\?\.\(\)/,
    'zoomRailCardClearanceSync treats active Storyline playback as focusMode without lexical TDZ coupling so #egd-preset-bag never amputates mid-tour');
  assert.match(surfaceJs, /spatialStorylineBoardId = null;[\s\S]{0,160}zoomRailCardClearanceSync\(\)/,
    'installSpatialStoryline re-syncs zoomRailCardClearance on playback state transitions');
  const canvasToolsCss = surfaceCss.slice(surfaceCss.indexOf('/* EGD-DESIGN-V9-CANVASTOOLS-BEGIN */'));
  assert.match(canvasToolsCss, /:root\.egd-design-virtual #egd-canvas-hint\[data-visible="true"\][\s\S]{0,80}opacity: 0\.96;/,
    'Empty-desk hint raises resting opacity so onboarding cues pass Dark Mode WCAG AA (>= 4.5:1)');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual #egd-canvas-hint \.egd-canvas-hint-cue[\s\S]{0,180}color-mix\(in srgb, var\(--egd-on-surface\) 88%, var\(--egd-on-surface-variant\)\)/,
    'Empty-desk cue text uses high-contrast semantic token mix inside CANVASTOOLS');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual \.egd-file-card \.egdesk-file-search\s*\{\s*min-width: min\(100%, 288px\) !important;/,
    'File Card search row forces clean wrap before search placeholder can be crushed to "파일 이"');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual \.egd-file-card \.egdesk-file-search-input\s*\{\s*min-width: 118px !important;/,
    'File Card search input enforces minimum readable placeholder width');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual \.egd-codex-message-avatar:not\(\[class\*="egd-profile-avatar-tone-"\]\)\s*\{\s*color: var\(--egd-on-surface\);/,
    'Default assistant avatar uses --egd-on-surface ink to clear Dark Mode WCAG AA');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual #egd-side-dock-toggle \.egd-side-dock-count-badge\s*\{\s*background: var\(--egd-primary-strong\);/,
    'Side-Dock count badge uses strong primary fill for Light/Dark WCAG AA');
  assert.match(canvasToolsCss, /:not\(:hover, :focus-within, :has\(\[aria-expanded="true"\]\)\) \.egd-codex-conversation-hud-head\[data-kind="dm"\] \.egd-codex-conversation-hud-badges > :is\(span\.egd-codex-thread-kind-dm/,
    'Side-Dock single-line Chat collapses only ordinary resting hidden DM badges so thread title keeps full width while preserving non-ordinary badges and memory button');
  assert.match(canvasToolsCss, /:root\.egd-design-virtual \.egd-canvas-shape:is\(\.egd-entity-active, \.egd-entity-selected\)::after\s*\{\s*border: 1\.5px dashed var\(--egd-primary\);/,
    'Active/selected canvas shapes render >= 3:1 dashed primary outline in Dark and Light modes');
  assert.match(canvasToolsCss, /\.egd-ontology-human-search::placeholder[\s\S]{0,260}opacity: 1;/,
    'Ontology V2 search placeholder clears WCAG AA in Light and Dark themes');
  assert.match(canvasToolsCss, /\.egd-widget-timeline-item\[data-status="done"\] \.egd-widget-timeline-dot\s*\{\s*background: var\(--egd-success-ink\);/,
    'Timeline completed status dot uses adaptive --egd-success-ink for Dark Mode WCAG 1.4.11');
  assert.match(canvasToolsCss, /#egd-dock > \.egd-dock-btn\.egd-reopen-chip[\s\S]{0,220}prefers-contrast: more[\s\S]{0,200}#egd-dock > \.egd-dock-btn\.egd-reopen-chip/,
    'Floating reopen-chip maintains crisp WCAG 1.4.11 and High-Contrast borders');
  assert.match(surfaceJs, /for \(const rightObstacleId of \['egd-side-dock', 'egd-canvas-design-bar'\]\)[\s\S]{0,1400}viewport: \{ width: effectiveViewportWidth, height: window\.innerHeight \}/,
    'ambientChromeNudgeFocusedCard caps effective viewport width at right-side #egd-side-dock / #egd-canvas-design-bar so focusing a narrow-window card never shoves it underneath side panels');
  assert.match(surfaceJs, /function syncMemoCardPosition[\s\S]{0,2700}egd-card-focus-split-secondary/,
    'syncMemoCardPosition skips attached-anchor repositioning while a memo is in Focus View or 50/50 Focus Split Secondary pane');
  assert.match(surfaceJs, /function syncMemoTether[\s\S]{0,1600}egd-card-collapsed/,
    'syncMemoTether hides memo tethers when either the memo or its anchored card is minimized to a 96x96 tile');
  assert.match(surfaceJs, /memoAnchorObserver\.observe\(layer,\s*\{[^}]*attributeFilter:\s*\['style',\s*'class'\][^}]*attributeOldValue:\s*true/,
    'memoAnchorObserver tracks egd-card-collapsed class toggles so memo tethers disappear cleanly on card minimize');
  assert.match(canvasToolsCss, /#egd-portable-dialog\.egd-store-panel\[role="dialog"\]\[data-testid="portable-dialog"\][\s\S]{0,180}100vmax var\(--egd-scrim\)/,
    'Portable Export modal dialog renders token-backed viewport scrim with high specificity above calm-surface');
  assert.match(canvasToolsCss, /#egd-dock \.egd-dock-btn\.egd-dock-btn-active\s*\{\s*box-shadow: inset 0 0 0 2px var\(--egd-primary\);/,
    'Bottom Dock active tool circle renders 2px full-strength primary ring to avoid horizontal subpixel dilution');
});
