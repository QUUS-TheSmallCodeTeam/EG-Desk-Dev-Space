// 임시 이름: egdesk-esc-clear-selection.test.mjs (기본 꺼짐 플래그 egdesk.escClearSelection 뒤의 최하위 Esc 선택 해제 층 검증).
// Compiles the real selection helpers, readSurfacePref, and installEscapeLayers from overlay/JS/eg-desk-surface.uc.js
// alongside the real EGDeskLayerStack.sys.mjs and EGDeskSurfaceKeys.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as SpatialTour from '../overlay/resources/EGDeskSpatialTour.sys.mjs';

const surfaceSource = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  const end = src.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `expected markers ${startMarker} .. ${endMarker}`);
  return src.slice(start, end);
}

function matchesSimple(node, rawSelector) {
  const sel = rawSelector.trim();
  if (!sel || !node) return false;
  // Support tag, .class, [attr], [attr="val"], and simple compound chains (e.g. .a.b)
  const parts = sel.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
  if (!parts || parts.join('') !== sel) return false;
  for (const part of parts) {
    if (part.startsWith('.')) {
      if (!node.classList?.contains?.(part.slice(1))) return false;
    } else if (part.startsWith('#')) {
      if (node.id !== part.slice(1)) return false;
    } else if (part.startsWith('[')) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
      if (!m) return false;
      const val = node.getAttribute?.(m[1]);
      if (m[2] === undefined) {
        if (val == null) return false;
      } else if (val !== m[2]) {
        return false;
      }
    } else {
      if (String(node.localName || '').toLowerCase() !== part.toLowerCase()) return false;
    }
  }
  return true;
}

function mountSurfaceEscSelection({ rawPref = '' } = {}) {
  const selectionSlice = sliceBetween(
    surfaceSource,
    '  function setActiveEntity(entity) {',
    '\n  function viewportToCanvasPoint(',
  );
  const escHelperSlice = sliceBetween(
    surfaceSource,
    '  const ESC_CLEAR_SELECTION_PREF =',
    '\n  // ---- Escape layers (UX-06) ----',
  );
  const installSlice = sliceBetween(
    surfaceSource,
    '  function installEscapeLayers() {',
    '\n  installEscapeLayers();',
  );
  const readPrefSlice = sliceBetween(
    surfaceSource,
    '  function readSurfacePref(key) {',
    '\n  function writeSurfacePref(',
  );

  let prefValue = rawPref;
  const log = [];
  const listeners = [];
  const ids = new Map();
  const selectors = new Map();
  const allNodes = [];

  const document = {
    activeElement: null,
    body: null,
    documentElement: null,
    getElementById: (id) => ids.get(id) || null,
    querySelector: (selector) => {
      if (selectors.has(selector)) {
        const hit = selectors.get(selector);
        return (typeof hit === 'function' ? hit() : hit) || null;
      }
      const list = document.querySelectorAll(selector);
      return list[0] || null;
    },
    querySelectorAll: (selector) => {
      const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
      return allNodes.filter(n => n.isConnected && alts.some(alt => matchesSimple(n, alt)));
    },
  };

  function makeNode(localName = 'div', { id = '', classes = [], attrs = {}, parent = null, isContentEditable = false, ownerDocument = document } = {}) {
    const cls = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    const children = [];
    const node = {
      id,
      localName,
      ownerDocument,
      parentNode: parent,
      children,
      isConnected: true,
      isContentEditable,
      dataset: {},
      classList: {
        add: (...names) => names.forEach(n => cls.add(n)),
        remove: (...names) => names.forEach(n => cls.delete(n)),
        contains: (name) => cls.has(name),
        toggle: (name, force) => {
          const next = force === undefined ? !cls.has(name) : !!force;
          if (next) cls.add(name);
          else cls.delete(name);
          return next;
        },
        toArray: () => [...cls],
      },
      getAttribute: (name) => (attrMap.has(name) ? attrMap.get(name) : null),
      setAttribute: (name, value) => { attrMap.set(name, String(value)); },
      appendChild: (child) => {
        child.parentNode = node;
        children.push(child);
        return child;
      },
      contains: (other) => {
        let cur = other;
        while (cur) {
          if (cur === node) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      closest: (selector) => {
        const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
        let cur = node;
        while (cur) {
          if (alts.some(alt => matchesSimple(cur, alt))) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      focus() {
        document.activeElement = node;
        log.push(`focus:${node.id || localName}`);
      },
      blur() {
        if (document.activeElement === node) document.activeElement = document.body;
        log.push(`blur:${node.id || localName}`);
      },
      querySelector: () => null,
    };
    if (parent) parent.appendChild(node);
    if (id) ids.set(id, node);
    allNodes.push(node);
    return node;
  }

  document.documentElement = makeNode('html');
  document.body = makeNode('body', { parent: document.documentElement });
  document.activeElement = document.body;

  const window = {
    addEventListener: (type, handler, capture = false) => {
      listeners.push({ type, handler, capture: capture === true });
    },
  };

  let railSyncs = 0;
  let overlaySyncs = 0;
  let agendaSyncs = 0;
  let wheelResets = 0;
  let browserLockSyncs = 0;
  const state = {
    activeEntityId: null,
    canvasSelectionRevision: 0,
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
    railSearch: { open: false },
    agenda: { switcherOpen: false },
    codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
    codexBridge: {
      closeMemberMenu() { state.codex.memberMenu = null; },
      closeThreadMenu() { if (state.codex.threadMenu) log.push('close:thread-menu'); state.codex.threadMenu = null; },
      closeEngineMenu() { state.codex.engineMenu = null; },
      closeMessageMenu() { state.codex.messageMenu = null; },
      closeAgentPeek() { state.codex.agentPeek = null; },
    },
    resetWheelSession() { wheelResets += 1; },
    cardScrollRail: { sync() { railSyncs += 1; } },
    cardChromeOverlays: { scheduleSync() { overlaySyncs += 1; } },
  };

  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const registerEscapeLayer = (layer) => {
    SurfaceKeys.registeredEscapeLayer(layer.id, layer.kind);
    const id = escapeLayers.push(layer);
    return () => escapeLayers.remove(id);
  };
  const closers = {};
  const closer = (name) => (...args) => { log.push(`close:${name}`); return closers[name]?.(...args); };
  const servicesRef = () => ({
    prefs: {
      getStringPref: (_key, fallback = '') => (prefValue == null ? fallback : prefValue),
    },
  });

  const env = {
    window,
    document,
    state,
    EscapeLayerStack,
    escapeLayers,
    registerEscapeLayer,
    SurfaceKeys,
    servicesRef,
    syncViewportAgendaRail: () => { agendaSyncs += 1; },
    syncBrowserCardWheelLock: () => { browserLockSyncs += 1; },
    boardRegionMenu: null,
    deskMenu: null,
    closeBoardRegionMenu: closer('board-menu'),
    closeDeskMenu: closer('desk-menu'),
    closeMinimapStack: closer('minimap-stack'),
    closeAgendaCloseGuard: closer('close-guard'),
    closeRailSearchPanel: closer('rail-search'),
    closeAgendaSwitcher: closer('board-switcher'),
    closeBoardHistoryPanel: closer('board-history'),
    closeDeskHistoryPanel: closer('desk-history'),
    closeDeskMinimap: closer('minimap'),
    setHudPresentationHidden: closer('hud-hidden'),
    exitCardFullscreen: closer('fullscreen'),
    closeMaximizeHudPeek: closer('chat-peek'),
    memoRelink: null,
    forwardingEscape: false,
    closeBoardAgentAsk: closer('board-agent-ask'),
    closeReviewDialog: closer('review-dialog'),
    KeyboardEvent: class {
      constructor(type, init) { Object.assign(this, { type, ...init, defaultPrevented: false }); }
      preventDefault() { this.defaultPrevented = true; }
      stopPropagation() {}
    },
  };

  const compiled = new Function(
    ...Object.keys(env),
    `${readPrefSlice}\n${selectionSlice}\n${escHelperSlice}\n${installSlice}\ninstallEscapeLayers();\nreturn { setActiveEntity, setSelectedEntities, escClearSelectionOn, canvasEscSelectionZone, hasCanvasSelectionForEsc, clearCanvasSelectionByEsc, ESC_CLEAR_SELECTION_PREF };`,
  )(...Object.values(env));

  const fire = (type, capture, event) => {
    for (const entry of listeners) {
      if (entry.type === type && entry.capture === capture) entry.handler(event);
    }
  };
  const pressEsc = (target = document.body, { own = null, ...extra } = {}) => {
    const event = {
      key: 'Escape',
      target,
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      ...extra,
    };
    fire('keydown', true, event);
    if (!event.stopped) own?.(event);
    if (!event.stopped) fire('keydown', false, event);
    return event;
  };
  const selectedIds = () => document.querySelectorAll('.egd-entity-selected').map(n => n.id);
  const activeIds = () => document.querySelectorAll('.egd-entity-active').map(n => n.id);

  return {
    ...compiled,
    setRawPref: (next) => { prefValue = next; },
    log,
    state,
    document,
    ids,
    selectors,
    makeNode,
    closers,
    escapeLayers,
    pressEsc,
    selectedIds,
    activeIds,
    counts: () => ({ railSyncs, overlaySyncs, agendaSyncs, wheelResets, browserLockSyncs }),
  };
}

test('1. EGDeskLayerStack: selection kind sits strictly below fullscreen and refuses zone=field in capture and bubble', () => {
  assert.deepEqual([...EscapeLayerStack.ESCAPE_ORDER], ['menu', 'confirm', 'panel', 'peek', 'fullscreen']);
  assert.equal(EscapeLayerStack.escapeRank('fullscreen'), 4);
  assert.equal(EscapeLayerStack.escapeRank('selection'), 5);
  assert.ok(EscapeLayerStack.escapeRank('selection') > EscapeLayerStack.escapeRank('fullscreen'));
  assert.equal(EscapeLayerStack.escapeRank('unknown-kind'), 2, 'unknown kinds remain panel rank');

  const route = (extra = {}) => EscapeLayerStack.escapeRoute({ key: 'Escape', kind: 'selection', phase: 'bubble', zone: 'chrome', ...extra });
  assert.deepEqual(route({ phase: 'capture' }), { act: false, reason: 'after-focused' });
  assert.deepEqual(route({ phase: 'bubble' }), { act: true, reason: 'top-layer' });
  assert.deepEqual(route({ phase: 'capture', zone: 'field' }), { act: false, reason: 'field-owns-key' });
  assert.deepEqual(route({ phase: 'bubble', zone: 'field', fieldEnded: false }), { act: false, reason: 'field-owns-key' });
  assert.deepEqual(route({ phase: 'bubble', zone: 'content' }), { act: false, reason: 'content-owns-key' });
  assert.deepEqual(route({ composing: true }), { act: false, reason: 'composing' });
  assert.deepEqual(route({ repeat: true }), { act: false, reason: 'held' });
  assert.deepEqual(route({ defaultPrevented: true }), { act: false, reason: 'already-handled' });
});

test('2. flag default OFF: marquee 3-card selection and single active selection stay untouched on Esc (baseline parity)', () => {
  const env = mountSurfaceEscSelection();
  const c1 = env.makeNode('div', { id: 'card-1', classes: ['egd-canvas-card'], parent: env.document.body });
  const c2 = env.makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: env.document.body });
  const c3 = env.makeNode('div', { id: 'card-3', classes: ['egd-canvas-card'], parent: env.document.body });

  for (const offRaw of ['', null, JSON.stringify('off'), JSON.stringify('0'), JSON.stringify('false'), 'off', '0', 'false']) {
    env.setRawPref(offRaw);
    assert.equal(env.escClearSelectionOn(), false, `off pref ${String(offRaw)}`);
  }

  env.setRawPref('');
  env.setSelectedEntities([c1, c2, c3], c1);
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3']);
  assert.equal(env.state.activeEntityId, 'card-1');
  assert.equal(env.escapeLayers.size(), 0, 'flag OFF keeps selection layer closed');

  const ev = env.pressEsc(env.document.body);
  assert.equal(ev.defaultPrevented, false);
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], 'flag OFF preserves 3-card marquee selection');
  assert.equal(env.state.activeEntityId, 'card-1');

  env.setActiveEntity(c2);
  const ev2 = env.pressEsc(env.document.body);
  assert.equal(ev2.defaultPrevented, false);
  assert.deepEqual(env.selectedIds(), ['card-2'], 'flag OFF preserves single active selection');
  assert.equal(env.state.activeEntityId, 'card-2');
});

test('3. flag ON: marquee 3-card selection -> Esc clears multi-selection and active selection to 0; next Esc is untouched', () => {
  for (const onRaw of [JSON.stringify('on'), 'on']) {
    const env = mountSurfaceEscSelection({ rawPref: onRaw });
    assert.equal(env.escClearSelectionOn(), true, `flag ON for ${onRaw}`);

    const c1 = env.makeNode('div', { id: 'card-1', classes: ['egd-canvas-card'], parent: env.document.body });
    const c2 = env.makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: env.document.body });
    const c3 = env.makeNode('div', { id: 'card-3', classes: ['egd-canvas-card'], parent: env.document.body });

    env.setSelectedEntities([c1, c2, c3], c1);
    const revBefore = env.state.canvasSelectionRevision;
    const beforeCounts = env.counts();
    assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3']);
    assert.deepEqual(env.activeIds(), ['card-1']);
    assert.equal(env.state.activeEntityId, 'card-1');
    assert.equal(env.escapeLayers.top()?.id, 'canvas-selection');

    const ev = env.pressEsc(env.document.body);
    assert.equal(ev.defaultPrevented, true);
    assert.equal(ev.stopped, true);
    assert.deepEqual(env.selectedIds(), [], 'all 3 marquee-selected cards cleared');
    assert.deepEqual(env.activeIds(), [], 'active class cleared');
    assert.equal(env.state.activeEntityId, null, 'activeEntityId cleared');
    assert.ok(env.state.canvasSelectionRevision > revBefore, 'canvasSelectionRevision incremented');
    assert.ok(env.counts().railSyncs > beforeCounts.railSyncs, 'scroll rail synced');
    assert.ok(env.counts().overlaySyncs > beforeCounts.overlaySyncs, 'chrome overlays synced');

    // Second Esc with nothing selected must not be consumed.
    const idle = env.pressEsc(env.document.body);
    assert.equal(idle.defaultPrevented, false);

    // Selection without activeEntityId (selected class only) also clears and bumps revision.
    c2.classList.add('egd-entity-selected');
    const revSelectedOnly = env.state.canvasSelectionRevision;
    const evSelectedOnly = env.pressEsc(env.document.body);
    assert.equal(evSelectedOnly.defaultPrevented, true);
    assert.deepEqual(env.selectedIds(), []);
    assert.ok(env.state.canvasSelectionRevision > revSelectedOnly);
  }
});

test('4. flag ON: open menu / popover / panel / peek / Focus view always take Esc before canvas selection', () => {
  const env = mountSurfaceEscSelection({ rawPref: JSON.stringify('on') });
  const c1 = env.makeNode('div', { id: 'card-1', classes: ['egd-canvas-card'], parent: env.document.body });
  const c2 = env.makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: env.document.body });
  const c3 = env.makeNode('div', { id: 'card-3', classes: ['egd-canvas-card'], parent: env.document.body });
  env.setSelectedEntities([c1, c2, c3], c1);

  // 4a. Menu open -> Esc closes ONLY menu, 3 cards stay selected
  env.state.codex.threadMenu = { threadId: 't1' };
  const evMenu = env.pressEsc(env.document.body);
  assert.equal(evMenu.defaultPrevented, true);
  assert.equal(env.state.codex.threadMenu, null, 'menu closed');
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], 'selection kept after closing menu');

  // 4b. Focus view active -> Esc exits ONLY Focus view, 3 cards stay selected
  env.closers.fullscreen = () => { env.state.cardFullscreen = null; return true; };
  env.state.cardFullscreen = { cardId: 'card-1', mode: 'focus', hudMode: 'hidden' };
  const evFocus = env.pressEsc(env.document.body);
  assert.equal(evFocus.defaultPrevented, true);
  assert.equal(env.state.cardFullscreen, null, 'focus view exited');
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], 'selection kept after exiting focus view');

  // 4c. Full stack above selection: menu -> confirm -> search -> minimap -> peek -> fullscreen -> selection
  const hud = env.makeNode('div', { id: 'egd-hud', parent: env.document.body });
  env.makeNode('section', { id: 'egd-desk-minimap', parent: env.document.body });
  env.makeNode('div', { id: 'egd-agenda-close-guard', parent: env.document.body });
  env.state.codex.threadMenu = { threadId: 't1' };
  env.state.railSearch.open = true;
  env.state.cardFullscreen = { cardId: 'card-1', mode: 'maximized', hudMode: 'peek' };
  env.closers['close-guard'] = () => env.ids.delete('egd-agenda-close-guard');
  env.closers['rail-search'] = () => { env.state.railSearch.open = false; };
  env.closers.minimap = () => env.ids.delete('egd-desk-minimap');
  env.closers['chat-peek'] = () => { env.state.cardFullscreen.hudMode = 'hidden'; hud.classList.add('egd-hud-hidden'); return true; };

  for (let i = 0; i < 6; i += 1) {
    const ev = env.pressEsc(env.document.body);
    assert.equal(ev.defaultPrevented, true, `upper layer ${i + 1} consumed Esc`);
    assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], `selection still intact after layer ${i + 1}`);
  }
  // 7th press finally clears the canvas selection
  const evClear = env.pressEsc(env.document.body);
  assert.equal(evClear.defaultPrevented, true);
  assert.deepEqual(env.selectedIds(), [], 'selection cleared only after all higher layers closed');
  assert.equal(env.state.activeEntityId, null);

  // First-run Browser focus screen must never clear selection via Esc.
  env.setSelectedEntities([c1, c2, c3], c1);
  env.state.surface.initialBrowserFocus = true;
  const evFirstRun = env.pressEsc(env.document.body);
  assert.equal(evFirstRun.defaultPrevented, false);
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3']);
});

test('5. flag ON: Esc is ignored while focused in input, editor, terminal, browser page, IME composing, repeat, or own-handled target', () => {
  const env = mountSurfaceEscSelection({ rawPref: JSON.stringify('on') });
  const c1 = env.makeNode('div', { id: 'card-1', classes: ['egd-canvas-card'], parent: env.document.body });
  const c2 = env.makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: env.document.body });
  const c3 = env.makeNode('div', { id: 'card-3', classes: ['egd-canvas-card'], parent: env.document.body });
  env.setSelectedEntities([c1, c2, c3], c1);

  const input = env.makeNode('input', { parent: c1 });
  const textarea = env.makeNode('textarea', { classes: ['egd-memo-text'], parent: c1 });
  const select = env.makeNode('select', { parent: c1 });
  const editable = env.makeNode('div', { isContentEditable: true, attrs: { contenteditable: 'true' }, parent: c1 });
  const cmEditor = env.makeNode('div', { classes: ['cm-editor'], parent: c1 });
  const cmLine = env.makeNode('div', { classes: ['cm-line'], parent: cmEditor });
  const roleTextbox = env.makeNode('div', { attrs: { role: 'textbox' }, parent: c1 });
  const terminalIframe = env.makeNode('iframe', { parent: c2 });
  const terminalBody = env.makeNode('div', { classes: ['egd-terminal-body'], parent: c2 });
  const terminalInner = env.makeNode('div', { classes: ['xterm-screen'], parent: terminalBody });
  const browserEl = env.makeNode('browser', { parent: c3 });
  const webviewEl = env.makeNode('webview', { parent: c3 });
  const crossDocNode = env.makeNode('div', { ownerDocument: { other: true } });

  const blockedTargets = [
    ['input', input],
    ['textarea', textarea],
    ['select', select],
    ['contenteditable', editable],
    ['CodeMirror .cm-editor child', cmLine],
    ['role=textbox', roleTextbox],
    ['terminal iframe', terminalIframe],
    ['terminal .egd-terminal-body child', terminalInner],
    ['browser', browserEl],
    ['webview', webviewEl],
    ['cross-document page node', crossDocNode],
  ];

  for (const [label, target] of blockedTargets) {
    env.document.activeElement = target;
    const ev = env.pressEsc(target);
    assert.equal(ev.defaultPrevented, false, `${label}: Esc not consumed`);
    assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], `${label}: selection kept`);
    assert.equal(env.state.activeEntityId, 'card-1', `${label}: active card kept`);

    // Even if Esc targets body while focus remains inside the blocked element, selection must stay.
    const evViaBody = env.pressEsc(env.document.body);
    assert.equal(evViaBody.defaultPrevented, false, `${label} via activeElement: Esc not consumed`);
    assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], `${label} via activeElement: selection kept`);
  }

  // Restore focus to body and verify IME composing, key repeat, and own handler preventDefault keep selection.
  env.document.activeElement = env.document.body;
  assert.equal(env.pressEsc(env.document.body, { isComposing: true }).defaultPrevented, false);
  assert.equal(env.pressEsc(env.document.body, { keyCode: 229 }).defaultPrevented, false);
  assert.equal(env.pressEsc(env.document.body, { repeat: true }).defaultPrevented, false);
  env.pressEsc(env.document.body, { own: (ev) => ev.preventDefault() });
  assert.deepEqual(env.selectedIds(), ['card-1', 'card-2', 'card-3'], 'IME / repeat / own-handled preserve selection');

  // Plain chrome Esc now clears all 3 cards.
  const finalEv = env.pressEsc(env.document.body);
  assert.equal(finalEv.defaultPrevented, true);
  assert.deepEqual(env.selectedIds(), []);
  assert.equal(env.state.activeEntityId, null);
});

test('6. R5 Low: escClearSelectionOn accepts about:config boolean true and string on/true without relying on JSON.parse exception', () => {
  const escHelperSlice = sliceBetween(
    surfaceSource,
    '  const ESC_CLEAR_SELECTION_PREF =',
    '\n  // ---- Escape layers (UX-06) ----',
  );
  const readPrefSlice = sliceBetween(
    surfaceSource,
    '  function readSurfacePref(key) {',
    '\n  function writeSurfacePref(',
  );

  // Gecko-faithful Services.prefs mock: getStringPref throws NS_ERROR_UNEXPECTED on bool/int prefs.
  const PREF_INVALID = 0;
  const PREF_STRING = 32;
  const PREF_INT = 64;
  const PREF_BOOL = 128;
  let prefEntry = { type: PREF_INVALID, value: undefined };
  let stringCalls = 0;
  let boolCalls = 0;
  let jsonParseCalls = 0;
  let jsonParseThrows = 0;

  const servicesRef = () => ({
    prefs: {
      PREF_INVALID,
      PREF_STRING,
      PREF_INT,
      PREF_BOOL,
      getPrefType: () => prefEntry.type,
      getBoolPref: (_key, fallback = false) => {
        boolCalls += 1;
        if (prefEntry.type === PREF_INVALID) return fallback;
        if (prefEntry.type !== PREF_BOOL) throw new Error('NS_ERROR_UNEXPECTED');
        return prefEntry.value;
      },
      getStringPref: (_key, fallback = '') => {
        stringCalls += 1;
        if (prefEntry.type === PREF_INVALID) return fallback;
        if (prefEntry.type !== PREF_STRING) throw new Error('NS_ERROR_UNEXPECTED');
        return prefEntry.value;
      },
    },
  });

  const trackedJSON = {
    parse(text) {
      jsonParseCalls += 1;
      try {
        return JSON.parse(text);
      } catch (err) {
        jsonParseThrows += 1;
        throw err;
      }
    },
    stringify: JSON.stringify,
  };

  const { escClearSelectionOn } = new Function(
    'servicesRef',
    'JSON',
    `${readPrefSlice}\n${escHelperSlice}\nreturn { escClearSelectionOn };`,
  )(servicesRef, trackedJSON);

  // Default unset (PREF_INVALID) -> OFF
  prefEntry = { type: PREF_INVALID, value: undefined };
  assert.equal(escClearSelectionOn(), false);

  // about:config boolean true -> ON (must use getBoolPref, never throw or call JSON.parse)
  stringCalls = 0; boolCalls = 0; jsonParseCalls = 0; jsonParseThrows = 0;
  prefEntry = { type: PREF_BOOL, value: true };
  assert.equal(escClearSelectionOn(), true, 'about:config boolean true turns flag ON');
  assert.equal(boolCalls, 1);
  assert.equal(stringCalls, 0);
  assert.equal(jsonParseCalls, 0);
  assert.equal(jsonParseThrows, 0);

  // about:config boolean false -> OFF
  prefEntry = { type: PREF_BOOL, value: false };
  assert.equal(escClearSelectionOn(), false, 'about:config boolean false stays OFF');

  // about:config int -> OFF (does not throw)
  prefEntry = { type: PREF_INT, value: 1 };
  assert.equal(escClearSelectionOn(), false, 'int pref stays OFF');

  // Plain strings "on" / "true" (including case/whitespace) -> ON without JSON.parse exception
  for (const plainOn of ['on', 'true', ' ON ', 'True']) {
    jsonParseCalls = 0; jsonParseThrows = 0;
    prefEntry = { type: PREF_STRING, value: plainOn };
    assert.equal(escClearSelectionOn(), true, `plain string ${JSON.stringify(plainOn)} turns flag ON`);
    assert.equal(jsonParseThrows, 0, `plain string ${JSON.stringify(plainOn)} must not throw in JSON.parse`);
    assert.equal(jsonParseCalls, 0, `plain string ${JSON.stringify(plainOn)} skips JSON.parse`);
  }

  // JSON-encoded strings '"on"' / '"true"' -> ON without exception
  for (const jsonOn of [JSON.stringify('on'), JSON.stringify('true'), JSON.stringify('ON'), JSON.stringify('True')]) {
    jsonParseThrows = 0;
    prefEntry = { type: PREF_STRING, value: jsonOn };
    assert.equal(escClearSelectionOn(), true, `JSON string ${jsonOn} turns flag ON`);
    assert.equal(jsonParseThrows, 0);
  }

  // Off / invalid string values -> OFF
  for (const offStr of ['', 'off', 'false', '0', '1', 'yes', JSON.stringify('off'), JSON.stringify('false'), JSON.stringify('0'), '"unterminated']) {
    prefEntry = { type: PREF_STRING, value: offStr };
    assert.equal(escClearSelectionOn(), false, `string ${JSON.stringify(offStr)} stays OFF`);
  }

  // Fallback when servicesRef is absent and only readSurfacePref is provided
  let fallbackVal = null;
  const fallbackOnly = new Function(
    'readSurfacePref',
    `${escHelperSlice}\nreturn { escClearSelectionOn };`,
  )(() => fallbackVal);
  for (const onVal of [true, 'on', 'true', ' ON ', 'True']) {
    fallbackVal = onVal;
    assert.equal(fallbackOnly.escClearSelectionOn(), true, `readSurfacePref fallback ${JSON.stringify(onVal)}`);
  }
  for (const offVal of [false, null, '', 'off', 'false', '0', { unreadable: true }]) {
    fallbackVal = offVal;
    assert.equal(fallbackOnly.escClearSelectionOn(), false, `readSurfacePref fallback ${JSON.stringify(offVal)}`);
  }
});

test('7. R5 M1: flag ON + canvas selection + active chat card composer Esc collapses composer; outside Esc clears selection; higher layer wins first', () => {
  const cfcBlock = sliceBetween(
    surfaceSource,
    '  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-BEGIN',
    '  // EGD-DESIGN-V9-CHATFIRSTCOMPOSER-JS-END',
  );
  const selectionSlice = sliceBetween(
    surfaceSource,
    '  function setActiveEntity(entity) {',
    '\n  function viewportToCanvasPoint(',
  );
  const escHelperSlice = sliceBetween(
    surfaceSource,
    '  const ESC_CLEAR_SELECTION_PREF =',
    '\n  // ---- Escape layers (UX-06) ----',
  );
  const installSlice = sliceBetween(
    surfaceSource,
    '  function installEscapeLayers() {',
    '\n  installEscapeLayers();',
  );
  const readPrefSlice = sliceBetween(
    surfaceSource,
    '  function readSurfacePref(key) {',
    '\n  function writeSurfacePref(',
  );

  function mountIntegrated({ prefType = 128, prefValue = true } = {}) {
    const PREF_INVALID = 0;
    const PREF_STRING = 32;
    const PREF_INT = 64;
    const PREF_BOOL = 128;
    let curPref = { type: prefType, value: prefValue };

    const winListeners = [];
    const ids = new Map();
    const allNodes = [];

    const document = {
      activeElement: null,
      body: null,
      documentElement: null,
      getElementById: (id) => ids.get(id) || null,
      querySelector: (selector) => document.querySelectorAll(selector)[0] || null,
      querySelectorAll: (selector) => {
        const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
        return allNodes.filter(n => n.isConnected && alts.some(alt => matchesSimple(n, alt)));
      },
      createElement: (tag) => makeNode(tag),
      createElementNS: (_ns, tag) => makeNode(tag),
      createTextNode: (text) => ({ nodeType: 3, textContent: String(text ?? ''), isConnected: true }),
    };

    function makeNode(localName = 'div', { id = '', classes = [], attrs = {}, parent = null } = {}) {
      const cls = new Set(classes);
      const attrMap = new Map(Object.entries(attrs));
      const listeners = new Map();
      const children = [];
      const node = {
        id,
        localName: String(localName).toLowerCase(),
        tagName: String(localName).toUpperCase(),
        ownerDocument: document,
        parentNode: parent,
        children,
        isConnected: true,
        hidden: false,
        value: '',
        textContent: '',
        style: {},
        dataset: new Proxy({}, {
          get(_t, prop) {
            const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            return attrMap.has(attr) ? attrMap.get(attr) : undefined;
          },
          set(_t, prop, val) {
            const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            attrMap.set(attr, String(val));
            return true;
          },
          deleteProperty(_t, prop) {
            const attr = 'data-' + String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
            attrMap.delete(attr);
            return true;
          },
        }),
        classList: {
          add: (...names) => names.forEach(n => cls.add(n)),
          remove: (...names) => names.forEach(n => cls.delete(n)),
          contains: (name) => cls.has(name),
          toggle: (name, force) => {
            const next = force === undefined ? !cls.has(name) : !!force;
            if (next) cls.add(name); else cls.delete(name);
            return next;
          },
        },
        getAttribute: (name) => {
          if (name === 'id') return node.id || null;
          if (name === 'class') return [...cls].join(' ');
          return attrMap.has(name) ? attrMap.get(name) : null;
        },
        setAttribute: (name, value) => {
          if (name === 'id') { node.id = String(value); ids.set(node.id, node); return; }
          if (name === 'class') { cls.clear(); String(value).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); return; }
          if (name === 'hidden') node.hidden = true;
          attrMap.set(name, String(value));
        },
        removeAttribute: (name) => {
          if (name === 'hidden') node.hidden = false;
          attrMap.delete(name);
        },
        hasAttribute: (name) => attrMap.has(name),
        appendChild: (child) => {
          if (child && typeof child === 'object') {
            if (child.parentNode && Array.isArray(child.parentNode.children)) {
              const idx = child.parentNode.children.indexOf(child);
              if (idx >= 0) child.parentNode.children.splice(idx, 1);
            }
            child.parentNode = node;
            children.push(child);
          }
          return child;
        },
        insertBefore: (child, ref) => {
          if (!child) return child;
          if (child.parentNode && Array.isArray(child.parentNode.children)) {
            const oldIdx = child.parentNode.children.indexOf(child);
            if (oldIdx >= 0) child.parentNode.children.splice(oldIdx, 1);
          }
          child.parentNode = node;
          const idx = ref ? children.indexOf(ref) : -1;
          if (idx >= 0) children.splice(idx, 0, child);
          else children.push(child);
          return child;
        },
        replaceChildren: (...items) => {
          children.length = 0;
          for (const item of items) node.appendChild(item);
        },
        remove: () => {
          node.isConnected = false;
          if (node.parentNode && Array.isArray(node.parentNode.children)) {
            const idx = node.parentNode.children.indexOf(node);
            if (idx >= 0) node.parentNode.children.splice(idx, 1);
          }
          node.parentNode = null;
        },
        contains: (other) => {
          let cur = other;
          while (cur) {
            if (cur === node) return true;
            cur = cur.parentNode;
          }
          return false;
        },
        closest: (selector) => {
          const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
          let cur = node;
          while (cur) {
            if (alts.some(alt => matchesSimple(cur, alt))) return cur;
            cur = cur.parentNode;
          }
          return null;
        },
        querySelector: (selector) => node.querySelectorAll(selector)[0] || null,
        querySelectorAll: (selector) => {
          const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
          const out = [];
          const walk = (cur) => {
            for (const ch of cur.children || []) {
              if (ch && ch.nodeType !== 3) {
                if (alts.some(alt => matchesSimple(ch, alt))) out.push(ch);
                walk(ch);
              }
            }
          };
          walk(node);
          return out;
        },
        addEventListener: (type, fn, opts) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
          if (opts?.signal) {
            opts.signal.addEventListener?.('abort', () => node.removeEventListener(type, fn));
          }
        },
        removeEventListener: (type, fn) => {
          const arr = listeners.get(type);
          if (!arr) return;
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        },
        _listeners: listeners,
        focus: () => { document.activeElement = node; },
        blur: () => { if (document.activeElement === node) document.activeElement = document.body; },
        click: () => { node.onclick?.({ target: node, stopPropagation() {}, preventDefault() {} }); },
      };
      if (parent) parent.appendChild(node);
      if (id) ids.set(id, node);
      allNodes.push(node);
      return node;
    }

    function el(tag, attrs = {}, ...kids) {
      const node = makeNode(tag);
      for (const [k, v] of Object.entries(attrs || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') node.setAttribute('class', v);
        else if (k === 'data' && typeof v === 'object') {
          for (const [dk, dv] of Object.entries(v)) if (dv != null) node.dataset[dk] = dv;
        } else if (k === 'onclick') node.onclick = v;
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
      for (const kid of kids.flat()) {
        if (kid == null || kid === false) continue;
        if (typeof kid === 'string') node.textContent += kid;
        else node.appendChild(kid);
      }
      return node;
    }

    document.documentElement = makeNode('html');
    document.body = makeNode('body', { parent: document.documentElement });
    document.activeElement = document.body;

    const window = {
      addEventListener: (type, handler, capture = false) => {
        winListeners.push({ type, handler, capture: capture === true });
      },
      removeEventListener: (type, handler) => {
        const idx = winListeners.findIndex(e => e.type === type && e.handler === handler);
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };

    const state = {
      activeEntityId: null,
      canvasSelectionRevision: 0,
      cardFullscreen: null,
      surface: { initialBrowserFocus: false },
      railSearch: { open: false },
      agenda: { switcherOpen: false },
      codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
      codexBridge: {
        closeMemberMenu() { state.codex.memberMenu = null; },
        closeThreadMenu() { state.codex.threadMenu = null; },
        closeEngineMenu() { state.codex.engineMenu = null; },
        closeMessageMenu() { state.codex.messageMenu = null; },
        closeAgentPeek() { state.codex.agentPeek = null; },
      },
      resetWheelSession() {},
      cardScrollRail: { sync() {} },
      cardChromeOverlays: { scheduleSync() {} },
    };

    const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
    const registerEscapeLayer = (layer) => {
      SurfaceKeys.registeredEscapeLayer(layer.id, layer.kind);
      const id = escapeLayers.push(layer);
      return () => escapeLayers.remove(id);
    };
    const servicesRef = () => ({
      prefs: {
        PREF_INVALID,
        PREF_STRING,
        PREF_INT,
        PREF_BOOL,
        getPrefType: () => curPref.type,
        getBoolPref: (_key, fallback = false) => (curPref.type === PREF_BOOL ? curPref.value : fallback),
        getStringPref: (_key, fallback = '') => {
          if (curPref.type === PREF_INVALID) return fallback;
          if (curPref.type !== PREF_STRING) throw new Error('NS_ERROR_UNEXPECTED');
          return curPref.value;
        },
      },
    });

    const env = {
      window,
      document,
      state,
      el,
      designVirtualWatch: { isOn: () => true },
      ChromeUtils: { importESModule: () => ChatFirstComposer },
      console: { warn() {}, error() {} },
      TAG: 'escsel-m1-test',
      EscapeLayerStack,
      escapeLayers,
      registerEscapeLayer,
      SurfaceKeys,
      servicesRef,
      syncViewportAgendaRail: () => {},
      syncBrowserCardWheelLock: () => {},
      boardRegionMenu: null,
      deskMenu: null,
      closeBoardRegionMenu: () => {},
      closeDeskMenu: () => {},
      closeMinimapStack: () => {},
      closeAgendaCloseGuard: () => {},
      closeRailSearchPanel: () => { state.railSearch.open = false; },
      closeAgendaSwitcher: () => { state.agenda.switcherOpen = false; },
      closeBoardHistoryPanel: () => {},
      closeDeskHistoryPanel: () => {},
      closeDeskMinimap: () => {},
      setHudPresentationHidden: () => {},
      exitCardFullscreen: () => { state.cardFullscreen = null; },
      closeMaximizeHudPeek: () => {},
      memoRelink: null,
      forwardingEscape: false,
      closeBoardAgentAsk: () => {},
      closeReviewDialog: () => {},
      KeyboardEvent: class {
        constructor(type, init) { Object.assign(this, { type, ...init, defaultPrevented: false }); }
        preventDefault() { this.defaultPrevented = true; }
        stopPropagation() {}
      },
    };

    const api = new Function(
      ...Object.keys(env),
      `${readPrefSlice}\n${selectionSlice}\n${escHelperSlice}\n${installSlice}\n${cfcBlock}\ninstallEscapeLayers();\nreturn { setActiveEntity, setSelectedEntities, escClearSelectionOn, bridgeChatFirstComposerField, chatFirstComposerEnhance };`,
    )(...Object.values(env));

    // Build an active canvas Chat card + a second canvas card
    const chatCard = makeNode('div', { id: 'chat-card-1', classes: ['egd-canvas-card', 'egd-chat-card'], parent: document.body });
    const card2 = makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: document.body });
    const attachBtn = el('button', { type: 'button', data: { testid: 'chat-attach-open' } }, '+');
    const tray = el('div', { class: 'egd-chat-input-tray' }, attachBtn);
    const input = el('textarea', { class: 'egd-codex-input', data: { threadId: 't1' } });
    const inputRow = el('div', { class: 'egd-codex-input-row' }, tray, input);
    const footer = el('div', { class: 'egd-codex-footer' }, inputRow);
    chatCard.appendChild(footer);

    api.bridgeChatFirstComposerField({ capabilities: { chatFirstComposer: true } });
    api.chatFirstComposerEnhance({ footer, thread: { id: 't1', inputSources: [], briefingInputs: [] }, codex: state.codex });

    // Full DOM event dispatch: window capture -> target..ancestors bubble -> window bubble
    const dispatchKey = (target, type, init = {}) => {
      const ev = {
        type,
        key: 'Escape',
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...init,
      };
      for (const entry of winListeners) {
        if (entry.type === type && entry.capture) entry.handler(ev);
      }
      if (!ev.stopped) {
        let cur = target;
        while (cur && !ev.stopped) {
          const list = cur._listeners?.get?.(type) || [];
          for (const fn of list.slice()) {
            fn(ev);
            if (ev.stopped) break;
          }
          cur = cur.parentNode;
        }
      }
      if (!ev.stopped) {
        for (const entry of winListeners) {
          if (entry.type === type && !entry.capture) entry.handler(ev);
        }
      }
      return ev;
    };

    const selectedIds = () => document.querySelectorAll('.egd-entity-selected').map(n => n.id);
    const toggleBtn = footer.querySelector('.egd-cfc-toggle');
    return {
      ...api,
      state,
      document,
      escapeLayers,
      chatCard,
      card2,
      footer,
      inputRow,
      tray,
      input,
      toggleBtn,
      dispatchKey,
      selectedIds,
      setPref: (type, value) => { curPref = { type, value }; },
    };
  }

  // Test with both about:config boolean true and string "on"
  for (const [label, prefCfg] of [
    ['bool true', { prefType: 128, prefValue: true }],
    ['string on', { prefType: 32, prefValue: 'on' }],
  ]) {
    const rt = mountIntegrated(prefCfg);
    assert.equal(rt.escClearSelectionOn(), true, `${label}: flag ON`);

    // Active chat card + canvas selection -> selection layer is top of escapeLayers
    rt.setSelectedEntities([rt.chatCard, rt.card2], rt.chatCard);
    assert.equal(rt.escapeLayers.top()?.id, 'canvas-selection', `${label}: canvas-selection layer active`);

    // Reveal composer tray manually
    rt.toggleBtn.click();
    assert.equal(rt.inputRow.dataset.egdComposerRevealed, 'true', `${label}: composer revealed`);

    // 1) Esc inside active chat card input box -> collapses composer, keeps selection
    rt.input.focus();
    const evCollapse = rt.dispatchKey(rt.input, 'keydown', { key: 'Escape' });
    assert.equal(evCollapse.defaultPrevented, true, `${label}: composer handled Esc`);
    assert.equal(rt.inputRow.dataset.egdComposerRevealed, 'false', `${label}: composer collapsed on Esc`);
    assert.deepEqual(rt.selectedIds(), ['chat-card-1', 'card-2'], `${label}: canvas selection preserved`);
    assert.equal(rt.state.activeEntityId, 'chat-card-1', `${label}: active chat card preserved`);

    // 2) Second Esc while still focused in collapsed input box -> ignored, selection preserved
    const evInInput = rt.dispatchKey(rt.input, 'keydown', { key: 'Escape' });
    assert.equal(evInInput.defaultPrevented, false, `${label}: Esc in collapsed input not consumed`);
    assert.deepEqual(rt.selectedIds(), ['chat-card-1', 'card-2'], `${label}: selection preserved while focused in input`);

    // 3) Esc in speech hint while canvas selection active -> dismisses hint, returns focus to input, keeps selection
    rt.input.value = '이 브라우저 카드 참고해서';
    rt.dispatchKey(rt.input, 'input', { isComposing: false });
    const hint = rt.footer.querySelector('.egd-cfc-speech-hint');
    assert.ok(hint, `${label}: speech hint rendered`);
    const hintAction = hint.querySelector('.egd-cfc-speech-action');
    hintAction.focus();
    const evHint = rt.dispatchKey(hintAction, 'keydown', { key: 'Escape' });
    assert.equal(evHint.defaultPrevented, true, `${label}: hint dismissed on Esc`);
    assert.equal(rt.footer.querySelector('.egd-cfc-speech-hint'), null, `${label}: speech hint removed`);
    assert.equal(rt.document.activeElement, rt.input, `${label}: focus returned to chat input`);
    assert.deepEqual(rt.selectedIds(), ['chat-card-1', 'card-2'], `${label}: selection preserved after hint Esc`);

    // 4) Esc outside input box (canvas chrome) -> clears canvas selection
    rt.document.body.focus();
    const evOutside = rt.dispatchKey(rt.document.body, 'keydown', { key: 'Escape' });
    assert.equal(evOutside.defaultPrevented, true, `${label}: outside Esc consumed by selection layer`);
    assert.deepEqual(rt.selectedIds(), [], `${label}: canvas selection cleared on outside Esc`);
    assert.equal(rt.state.activeEntityId, null, `${label}: activeEntityId cleared`);

    // 5) Another layer (chat-menu) open + canvas selection + revealed composer -> menu closes first, composer yields, selection stays
    rt.setSelectedEntities([rt.chatCard, rt.card2], rt.chatCard);
    rt.toggleBtn.click();
    assert.equal(rt.inputRow.dataset.egdComposerRevealed, 'true');
    rt.state.codex.threadMenu = { threadId: 't1' };
    assert.equal(rt.escapeLayers.top()?.id, 'chat-menu', `${label}: chat-menu outranks selection`);
    rt.input.focus();
    const evMenu = rt.dispatchKey(rt.input, 'keydown', { key: 'Escape' });
    assert.equal(evMenu.defaultPrevented, true, `${label}: chat-menu consumed Esc`);
    assert.equal(rt.state.codex.threadMenu, null, `${label}: chat-menu closed first`);
    assert.equal(rt.inputRow.dataset.egdComposerRevealed, 'true', `${label}: composer yielded while menu was open`);
    assert.deepEqual(rt.selectedIds(), ['chat-card-1', 'card-2'], `${label}: selection stayed while menu closed`);

    // Next Esc (no menu open, only selection layer) collapses composer
    const evAfterMenu = rt.dispatchKey(rt.input, 'keydown', { key: 'Escape' });
    assert.equal(evAfterMenu.defaultPrevented, true);
    assert.equal(rt.inputRow.dataset.egdComposerRevealed, 'false', `${label}: composer collapsed after menu closed`);
    assert.deepEqual(rt.selectedIds(), ['chat-card-1', 'card-2'], `${label}: selection still intact after composer collapse`);

    // Final Esc outside input clears selection
    rt.document.body.focus();
    const evFinal = rt.dispatchKey(rt.document.body, 'keydown', { key: 'Escape' });
    assert.equal(evFinal.defaultPrevented, true);
    assert.deepEqual(rt.selectedIds(), []);
  }

  // Flag OFF parity: selection layer never opens, composer Esc collapses, outside Esc leaves selection untouched
  const offRt = mountIntegrated({ prefType: 0, prefValue: undefined });
  assert.equal(offRt.escClearSelectionOn(), false);
  offRt.setSelectedEntities([offRt.chatCard, offRt.card2], offRt.chatCard);
  assert.equal(offRt.escapeLayers.top(), null, 'flag OFF: no selection layer');
  offRt.toggleBtn.click();
  assert.equal(offRt.inputRow.dataset.egdComposerRevealed, 'true');
  offRt.input.focus();
  assert.equal(offRt.dispatchKey(offRt.input, 'keydown', { key: 'Escape' }).defaultPrevented, true);
  assert.equal(offRt.inputRow.dataset.egdComposerRevealed, 'false', 'flag OFF: composer still collapses');
  offRt.document.body.focus();
  assert.equal(offRt.dispatchKey(offRt.document.body, 'keydown', { key: 'Escape' }).defaultPrevented, false, 'flag OFF: outside Esc untouched');
  assert.deepEqual(offRt.selectedIds(), ['chat-card-1', 'card-2'], 'flag OFF: selection untouched');
});

test('8. ESCSELM1 follow-up: spatialStoryline hasHigherOverlay ignores selection layer only when egdesk.escClearSelection is ON (flag OFF parity + higher overlay negative controls)', () => {
  const selectionSlice = sliceBetween(
    surfaceSource,
    '  function setActiveEntity(entity) {',
    '\n  function viewportToCanvasPoint(',
  );
  const escHelperSlice = sliceBetween(
    surfaceSource,
    '  const ESC_CLEAR_SELECTION_PREF =',
    '\n  // ---- Escape layers (UX-06) ----',
  );
  const installSlice = sliceBetween(
    surfaceSource,
    '  function installEscapeLayers() {',
    '\n  installEscapeLayers();',
  );
  const readPrefSlice = sliceBetween(
    surfaceSource,
    '  function readSurfacePref(key) {',
    '\n  function writeSurfacePref(',
  );
  const storylineSlice = sliceBetween(
    surfaceSource,
    '  let spatialStorylineInstance = null;',
    '\n  let wave34UnloadBound = false;',
  );

  function mountStorylineEnv({ prefType = 0, prefValue = undefined } = {}) {
    const PREF_INVALID = 0;
    const PREF_STRING = 32;
    const PREF_INT = 64;
    const PREF_BOOL = 128;
    let curPref = { type: prefType, value: prefValue };

    const winListeners = [];
    const ids = new Map();
    const allNodes = [];
    let capturedHasHigherOverlay = null;

    const document = {
      activeElement: null,
      body: null,
      documentElement: null,
      getElementById: (id) => ids.get(id) || null,
      querySelector: (selector) => document.querySelectorAll(selector)[0] || null,
      querySelectorAll: (selector) => {
        const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
        return allNodes.filter(n => n.isConnected && alts.some(alt => matchesSimple(n, alt)));
      },
      createElement: (tag) => makeNode(tag),
    };

    function makeNode(localName = 'div', { id = '', classes = [], attrs = {}, parent = null, rect = { width: 240, height: 180 } } = {}) {
      const cls = new Set(classes);
      const attrMap = new Map(Object.entries(attrs));
      const children = [];
      const node = {
        id,
        localName: String(localName).toLowerCase(),
        tagName: String(localName).toUpperCase(),
        ownerDocument: document,
        parentNode: parent,
        children,
        isConnected: true,
        hidden: false,
        textContent: '',
        style: {},
        dataset: {},
        classList: {
          add: (...names) => names.forEach(n => cls.add(n)),
          remove: (...names) => names.forEach(n => cls.delete(n)),
          contains: (name) => cls.has(name),
          toggle: (name, force) => {
            const next = force === undefined ? !cls.has(name) : !!force;
            if (next) cls.add(name); else cls.delete(name);
            return next;
          },
        },
        getAttribute: (name) => {
          if (name === 'id') return node.id || null;
          if (name === 'class') return [...cls].join(' ');
          return attrMap.has(name) ? attrMap.get(name) : null;
        },
        setAttribute: (name, value) => {
          if (name === 'id') { node.id = String(value); ids.set(node.id, node); return; }
          if (name === 'class') { cls.clear(); String(value).split(/\s+/).filter(Boolean).forEach(c => cls.add(c)); return; }
          if (name === 'hidden') node.hidden = true;
          attrMap.set(name, String(value));
        },
        removeAttribute: (name) => {
          if (name === 'hidden') node.hidden = false;
          attrMap.delete(name);
        },
        appendChild: (child) => {
          if (child && typeof child === 'object') {
            child.parentNode = node;
            children.push(child);
          }
          return child;
        },
        replaceChildren: (...items) => {
          children.length = 0;
          for (const item of items) node.appendChild(item);
        },
        remove: () => {
          node.isConnected = false;
          if (node.id && ids.get(node.id) === node) ids.delete(node.id);
        },
        contains: (other) => {
          let cur = other;
          while (cur) {
            if (cur === node) return true;
            cur = cur.parentNode;
          }
          return false;
        },
        closest: (selector) => {
          const alts = String(selector).split(',').map(s => s.trim()).filter(Boolean);
          let cur = node;
          while (cur) {
            if (alts.some(alt => matchesSimple(cur, alt))) return cur;
            cur = cur.parentNode;
          }
          return null;
        },
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, ...rect, right: rect.width, bottom: rect.height }),
        focus: () => { document.activeElement = node; },
        blur: () => { if (document.activeElement === node) document.activeElement = document.body; },
      };
      if (parent) parent.appendChild(node);
      if (id) ids.set(id, node);
      allNodes.push(node);
      return node;
    }

    document.documentElement = makeNode('html');
    document.body = makeNode('body', { parent: document.documentElement });
    document.activeElement = document.body;

    let nextTimer = 1;
    const timers = new Map();
    const window = {
      innerWidth: 1280,
      innerHeight: 720,
      performance: { now: () => 1000 },
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
      clearTimeout: (id) => { timers.delete(id); },
      requestAnimationFrame: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; },
      cancelAnimationFrame: (id) => { timers.delete(id); },
      addEventListener: (type, handler, opts = false) => {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        winListeners.push({ type, handler, capture });
      },
      removeEventListener: (type, handler, opts = false) => {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture);
        const idx = winListeners.findIndex(e => e.type === type && e.handler === handler && e.capture === capture);
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };

    const state = {
      pan: { x: 0, y: 0 },
      zoom: 1,
      activeEntityId: null,
      canvasSelectionRevision: 0,
      cardFullscreen: null,
      canvasConnectors: { isConnectMode: () => false },
      surface: { initialBrowserFocus: false },
      railSearch: { open: false },
      agenda: { switcherOpen: false, activeAgendaId: 'board-1' },
      boards: { activeProjectionId: null, projections: {} },
      codex: { threadMenu: null, memberMenu: null, engineMenu: null, messageMenu: null, agentPeek: null },
      codexBridge: {
        closeMemberMenu() { state.codex.memberMenu = null; },
        closeThreadMenu() { state.codex.threadMenu = null; },
        closeEngineMenu() { state.codex.engineMenu = null; },
        closeMessageMenu() { state.codex.messageMenu = null; },
        closeAgentPeek() { state.codex.agentPeek = null; },
      },
      resetWheelSession() {},
      cardScrollRail: { sync() {} },
      cardChromeOverlays: { scheduleSync() {} },
      setCanvasViewportTarget(cam) {
        if (cam?.pan) state.pan = { ...cam.pan };
        if (Number.isFinite(cam?.zoom)) state.zoom = cam.zoom;
      },
      refreshSemanticProjections() {},
    };

    const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
    const registerEscapeLayer = (layer) => {
      SurfaceKeys.registeredEscapeLayer(layer.id, layer.kind);
      const id = escapeLayers.push(layer);
      return () => escapeLayers.remove(id);
    };
    const servicesRef = () => ({
      prefs: {
        PREF_INVALID,
        PREF_STRING,
        PREF_INT,
        PREF_BOOL,
        getPrefType: () => curPref.type,
        getBoolPref: (_key, fallback = false) => (curPref.type === PREF_BOOL ? curPref.value : fallback),
        getStringPref: (_key, fallback = '') => {
          if (curPref.type === PREF_INVALID) return fallback;
          if (curPref.type !== PREF_STRING) throw new Error('NS_ERROR_UNEXPECTED');
          return curPref.value;
        },
      },
    });
    const wrappedSpatialTour = {
      ...SpatialTour,
      createStorylineController(opts) {
        capturedHasHigherOverlay = opts.hasHigherOverlay;
        return SpatialTour.createStorylineController(opts);
      },
    };

    const env = {
      window,
      document,
      state,
      CSS: { escape: (s) => String(s) },
      SpatialTour: wrappedSpatialTour,
      EscapeLayerStack,
      escapeLayers,
      registerEscapeLayer,
      SurfaceKeys,
      servicesRef,
      isDeskCanvasCard: (el) => Boolean(el?.classList?.contains?.('egd-canvas-card')),
      persistentEntityGeometry: () => ({ x: 100, y: 100, width: 420, height: 320 }),
      refreshDeskMinimap: () => {},
      safeViewportRect: () => ({ left: 0, top: 44, width: 1280, height: 676 }),
      prefersReducedMotion: () => false,
      zoomRailCardClearanceSync: () => {},
      syncViewportAgendaRail: () => {},
      syncBrowserCardWheelLock: () => {},
      boardRegionMenu: null,
      deskMenu: null,
      closeBoardRegionMenu: () => {},
      closeDeskMenu: () => {},
      closeMinimapStack: () => {},
      closeAgendaCloseGuard: () => {},
      closeRailSearchPanel: () => { state.railSearch.open = false; },
      closeAgendaSwitcher: () => { state.agenda.switcherOpen = false; },
      closeBoardHistoryPanel: () => {},
      closeDeskHistoryPanel: () => {},
      closeDeskMinimap: () => {},
      setHudPresentationHidden: () => {},
      exitCardFullscreen: () => { state.cardFullscreen = null; },
      closeMaximizeHudPeek: () => {},
      memoRelink: null,
      forwardingEscape: false,
      closeBoardAgentAsk: () => {},
      closeReviewDialog: () => {},
      KeyboardEvent: class {
        constructor(type, init) { Object.assign(this, { type, ...init, defaultPrevented: false }); }
        preventDefault() { this.defaultPrevented = true; }
        stopPropagation() {}
      },
    };

    const api = new Function(
      ...Object.keys(env),
      `${readPrefSlice}\n${selectionSlice}\n${escHelperSlice}\n${installSlice}\n${storylineSlice}\ninstallEscapeLayers();\nconst storyline = installSpatialStoryline();\nreturn { setActiveEntity, setSelectedEntities, escClearSelectionOn, storyline };`,
    )(...Object.values(env));

    const c1 = makeNode('div', { id: 'card-1', classes: ['egd-canvas-card'], parent: document.body });
    const c2 = makeNode('div', { id: 'card-2', classes: ['egd-canvas-card'], parent: document.body });

    const pressEsc = (target = document.body) => {
      const ev = {
        type: 'keydown',
        key: 'Escape',
        target,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
      };
      for (const entry of winListeners.slice()) {
        if (entry.type === 'keydown' && entry.capture) entry.handler(ev);
      }
      if (!ev.stopped) {
        for (const entry of winListeners.slice()) {
          if (entry.type === 'keydown' && !entry.capture) entry.handler(ev);
        }
      }
      return ev;
    };

    const selectedIds = () => document.querySelectorAll('.egd-entity-selected').map(n => n.id);
    const registerAndPlay = () => {
      const reg = api.storyline.register({
        id: 'sl-esc-test',
        title: 'Storyline',
        steps: [
          { targetId: 'card-1', targetKind: 'card', dwellMs: 4000 },
          { targetId: 'card-2', targetKind: 'card', dwellMs: 4000 },
        ],
      });
      assert.equal(reg.ok, true);
      api.storyline.start();
      assert.equal(api.storyline.isPlaying(), true);
    };

    return {
      ...api,
      state,
      document,
      escapeLayers,
      c1,
      c2,
      makeNode,
      pressEsc,
      selectedIds,
      registerAndPlay,
      hasHigherOverlay: () => capturedHasHigherOverlay(),
      setPref: (type, value) => { curPref = { type, value }; },
    };
  }

  // 1. Flag OFF (default): exact baseline parity — selection layer is closed, and even a synthetic selection layer still counts as higher overlay when flag is OFF.
  const off = mountStorylineEnv({ prefType: 0, prefValue: undefined });
  assert.equal(off.escClearSelectionOn(), false);
  off.setSelectedEntities([off.c1, off.c2], off.c1);
  assert.equal(off.escapeLayers.top(), null);
  assert.equal(off.hasHigherOverlay(), false);

  const syntheticId = off.escapeLayers.push({ id: 'synthetic-selection', kind: 'selection', isOpen: () => true, dismiss: () => true });
  assert.equal(off.hasHigherOverlay(), true, 'flag OFF preserves baseline escapeLayers.top() behavior without selection exception');
  off.escapeLayers.remove(syntheticId);

  off.registerAndPlay();
  const offEv = off.pressEsc();
  assert.equal(offEv.defaultPrevented, true);
  assert.equal(off.storyline.isPlaying(), false, 'flag OFF: Esc stops playing storyline');
  assert.deepEqual(off.selectedIds(), ['card-1', 'card-2'], 'flag OFF: selection untouched');
  off.storyline.dispose();

  // 2. Flag ON (both about:config bool true and string "on"):
  for (const [label, prefCfg] of [
    ['bool true', { prefType: 128, prefValue: true }],
    ['string on', { prefType: 32, prefValue: 'on' }],
  ]) {
    const on = mountStorylineEnv(prefCfg);
    assert.equal(on.escClearSelectionOn(), true, `${label}: flag ON`);
    on.setSelectedEntities([on.c1, on.c2], on.c1);
    assert.equal(on.escapeLayers.top()?.id, 'canvas-selection', `${label}: selection layer is top`);
    assert.equal(on.hasHigherOverlay(), false, `${label}: selection layer alone is NOT a higher overlay`);

    // Playing storyline stops on Esc even with selected cards, preserving selection.
    on.registerAndPlay();
    const evPlay = on.pressEsc();
    assert.equal(evPlay.defaultPrevented, true, `${label}: playing storyline handled Esc`);
    assert.equal(on.storyline.isPlaying(), false, `${label}: playing storyline stopped on Esc despite selection`);
    assert.deepEqual(on.selectedIds(), ['card-1', 'card-2'], `${label}: selection preserved when stopping storyline`);

    // Negative control A: higher escape layer (menu) on top of selection still returns true and wins Esc before storyline.
    on.storyline.start();
    assert.equal(on.storyline.isPlaying(), true);
    on.state.codex.threadMenu = { threadId: 't1' };
    assert.equal(on.escapeLayers.top()?.id, 'chat-menu');
    assert.equal(on.hasHigherOverlay(), true, `${label}: menu layer above selection still counts as higher overlay`);
    const evMenu = on.pressEsc();
    assert.equal(evMenu.defaultPrevented, true);
    assert.equal(on.state.codex.threadMenu, null, `${label}: menu closed first`);
    assert.equal(on.storyline.isPlaying(), true, `${label}: storyline yielded while menu was open`);
    assert.deepEqual(on.selectedIds(), ['card-1', 'card-2'], `${label}: selection preserved`);

    // Next Esc (menu closed, only selection remains) stops storyline.
    assert.equal(on.hasHigherOverlay(), false);
    const evAfterMenu = on.pressEsc();
    assert.equal(evAfterMenu.defaultPrevented, true);
    assert.equal(on.storyline.isPlaying(), false, `${label}: storyline stops once higher layer is closed`);
    assert.deepEqual(on.selectedIds(), ['card-1', 'card-2']);

    // Negative control B: visible DOM blocking overlay (#egd-desk-minimap) still returns true even when only selection layer is open.
    const minimap = on.makeNode('section', { id: 'egd-desk-minimap', parent: on.document.body, rect: { width: 280, height: 200 } });
    assert.equal(on.hasHigherOverlay(), true, `${label}: visible DOM blocking overlay still counts as higher overlay`);
    minimap.remove();
    assert.equal(on.hasHigherOverlay(), false);

    // Negative control C: fullscreen or connect mode still returns true.
    on.state.cardFullscreen = { cardId: 'card-1', mode: 'focus' };
    assert.equal(on.hasHigherOverlay(), true, `${label}: fullscreen still counts as higher overlay`);
    on.state.cardFullscreen = null;
    assert.equal(on.hasHigherOverlay(), false);

    on.storyline.dispose();
  }
});

// 임시 이름 (Lane R10FIX): R10 검토 L2. hasCanvasSelectionForEsc 만 단독으로 잘라 써도(isStorylineHudOpenForEsc 없이)
// ReferenceError 없이 기존 판정을 돌려줘야 한다.
test('R10 L2: hasCanvasSelectionForEsc guards isStorylineHudOpenForEsc with typeof when extracted alone', () => {
  const slice = sliceBetween(surfaceSource, '  function hasCanvasSelectionForEsc() {', '\n  }\n') + '\n  }\n';
  assert.doesNotMatch(slice, /function isStorylineHudOpenForEsc/, 'slice holds only hasCanvasSelectionForEsc');
  const state = { surface: {}, activeEntityId: null };
  const document = { querySelector: () => null };
  const fn = new Function('state', 'document', `${slice}\nreturn hasCanvasSelectionForEsc;`)(state, document);
  assert.doesNotThrow(() => fn());
  assert.equal(fn(), false, 'no selection -> false');
  state.activeEntityId = 'card-1';
  assert.equal(fn(), true, 'active entity -> true');
  state.dragSnap = { isDragging: () => true };
  assert.equal(fn(), false, 'dragging still yields');
});
