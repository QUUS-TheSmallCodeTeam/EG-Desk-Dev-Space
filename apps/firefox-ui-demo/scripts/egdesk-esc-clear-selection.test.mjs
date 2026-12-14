// 임시 이름: egdesk-esc-clear-selection.test.mjs (기본 꺼짐 플래그 egdesk.escClearSelection 뒤의 최하위 Esc 선택 해제 층 검증).
// Compiles the real selection helpers, readSurfacePref, and installEscapeLayers from overlay/JS/eg-desk-surface.uc.js
// alongside the real EGDeskLayerStack.sys.mjs and EGDeskSurfaceKeys.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';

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
