// 임시 이름(승인 대기): Regression tests for Wave 3 Gecko A11y & Modal Fixes (P1-1..P1-7, P2-1, P2-2).
// Pure Node behavioral & CSS-contract verification (zero Firefox launch).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import { createDeskCardScrollRailController } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY = path.resolve(HERE, '../overlay');
const UC_JS_PATH = path.join(OVERLAY, 'JS/eg-desk-surface.uc.js');
const UC_CSS_PATH = path.join(OVERLAY, 'CSS/eg-desk-surface.uc.css');

const ucJs = fs.readFileSync(UC_JS_PATH, 'utf8');
const ucCss = fs.readFileSync(UC_CSS_PATH, 'utf8');

function extractBlock(source, signature, nextAnchor = null) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `Could not find ${signature}`);
  if (nextAnchor) {
    const end = source.indexOf(nextAnchor, start + signature.length);
    assert.ok(end > start, `Could not find end anchor ${nextAnchor}`);
    return source.slice(start, end);
  }
  let cursor = start + signature.length;
  const openParen = source.indexOf('(', start);
  if (openParen >= start) {
    let pDepth = 0;
    for (let i = openParen; i < source.length; i++) {
      if (source[i] === '(') pDepth++;
      else if (source[i] === ')') {
        pDepth--;
        if (pDepth === 0) { cursor = i + 1; break; }
      }
    }
  }
  const openBrace = source.indexOf('{', cursor);
  assert.ok(openBrace >= cursor, `No opening brace for ${signature}`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') { i++; continue; }
      if (ch === '\'') inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${signature}`);
}

function makeMockNode(tag, { id = '', className = '', attrs = {}, rect = { left: 10, top: 10, right: 110, bottom: 40, width: 100, height: 30 }, parentElement = null } = {}) {
  const attrMap = new Map(Object.entries(attrs));
  const classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const children = [];
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    disabled: false,
    isConnected: true,
    style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
    dataset: {},
    parentElement,
    get parentNode() { return this.parentElement; },
    get className() { return [...classSet].join(' '); },
    set className(v) {
      classSet.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c);
    },
    classList: {
      add: (...cs) => cs.forEach((c) => classSet.add(c)),
      remove: (...cs) => cs.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => (force === undefined ? (classSet.has(c) ? (classSet.delete(c), false) : (classSet.add(c), true)) : (force ? (classSet.add(c), true) : (classSet.delete(c), false))),
    },
    children,
    appendChild(child) {
      child.parentElement = node;
      children.push(child);
      return child;
    },
    append(...nodes) {
      for (const child of nodes) node.appendChild(child);
    },
    remove() {
      if (node.parentElement?.children) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
      }
      node.parentElement = null;
      node.isConnected = false;
    },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
    hasAttribute(k) { return attrMap.has(k); },
    removeAttribute(k) { attrMap.delete(k); },
    getBoundingClientRect: () => ({ ...rect }),
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((part) => {
        if (!part) return false;
        if (part === '[hidden]') return Boolean(node.hidden || attrMap.has('hidden'));
        if (part === '[inert]') return attrMap.has('inert');
        if (part.startsWith('#')) return node.id === part.slice(1);
        if (part.startsWith('.')) return classSet.has(part.slice(1));
        if (part === '[tabindex="0"]') return attrMap.get('tabindex') === '0';
        return node.tagName.toLowerCase() === part.toLowerCase();
      });
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    addEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      if (!listeners.has(key)) listeners.set(key, []);
      listeners.get(key).push(fn);
    },
    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      const arr = listeners.get(key);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    _listeners: listeners,
    _dispatch(type, ev, capture = false) {
      const key = `${type}:${Boolean(capture)}`;
      for (const fn of [...(listeners.get(key) || [])]) fn(ev);
    },
  };
  return node;
}

// ---------------------------------------------------------------------------
// P1-1: Rail Search results panel closes on keyboard Tab/focusout outside
// ---------------------------------------------------------------------------
test('P1-1: openRailSearchPanel closes on focusin/focusout outside rail search wrap and cleans up listeners', () => {
  const openSrc = extractBlock(ucJs, '  function openRailSearchPanel()');
  const closeSrc = extractBlock(ucJs, '  function closeRailSearchPanel(');

  const searchWrap = makeMockNode('div', { id: 'egd-rail-search-wrap', className: 'egd-rail-search' });
  const searchInput = makeMockNode('input', { className: 'egd-rail-search-input' });
  searchWrap.appendChild(searchInput);
  const dockBtn = makeMockNode('button', { id: 'egd-dock-btn', className: 'egd-dock-btn' });

  let panelNode = null;
  const winListeners = new Map();
  const docListeners = new Map();
  const capFlag = (c) => Boolean(c && typeof c === 'object' ? c.capture : c);
  const addMap = (m, type, fn, cap = false) => {
    const k = `${type}:${capFlag(cap)}`;
    if (!m.has(k)) m.set(k, new Set());
    m.get(k).add(fn);
  };
  const remMap = (m, type, fn, cap = false) => {
    const k = `${type}:${capFlag(cap)}`;
    m.get(k)?.delete(fn);
  };
  const fireMap = (m, type, ev, cap = false) => {
    const k = `${type}:${capFlag(cap)}`;
    for (const fn of [...(m.get(k) || [])]) fn(ev);
  };

  const doc = {
    body: makeMockNode('body'),
    documentElement: makeMockNode('html'),
    activeElement: searchInput,
    getElementById: (id) => (id === 'egd-rail-search-results' && panelNode?.isConnected ? panelNode : null),
    querySelector: (sel) => (sel === '.egd-rail-search-input' ? searchInput : sel === '.egd-rail-search' ? searchWrap : null),
    addEventListener: (t, fn, c) => addMap(docListeners, t, fn, c),
    removeEventListener: (t, fn, c) => remMap(docListeners, t, fn, c),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t, fn, c) => addMap(winListeners, t, fn, c),
    removeEventListener: (t, fn, c) => remMap(winListeners, t, fn, c),
  };
  const el = (tag, props = {}) => {
    const n = makeMockNode(tag, { id: props.id || '', className: props.class || '' });
    if (props.id === 'egd-rail-search-results') panelNode = n;
    return n;
  };
  const state = { railSearch: { open: false, query: '', previousFocus: null, activeIndex: -1, items: [] } };
  const api = new Function(
    'document', 'window', 'state', 'el', 'dismissTransientDeskPopovers', 'renderRailSearchPanel', 'updateRailSearchPanelPlacement', 'setTimeout',
    `${openSrc}\n${closeSrc}\nreturn { openRailSearchPanel, closeRailSearchPanel };`,
  )(doc, win, state, el, () => {}, () => {}, () => {}, () => 0);

  api.openRailSearchPanel();
  assert.equal(state.railSearch.open, true, 'panel opens');
  assert.ok(panelNode?.isConnected, 'panel mounted');

  // Focus moving inside the results panel must keep it open
  const resultRow = makeMockNode('button', { className: 'egd-rail-search-result' });
  panelNode.appendChild(resultRow);
  doc.activeElement = resultRow;
  fireMap(winListeners, 'focusin', { target: resultRow }, true);
  assert.equal(state.railSearch.open, true, 'panel stays open while focus moves inside results');

  // Keyboard Tab moving focus outside rail search wrap -> closes panel immediately
  doc.activeElement = dockBtn;
  fireMap(winListeners, 'focusin', { target: dockBtn }, true);
  assert.equal(state.railSearch.open, false, 'P1-1: panel closes when keyboard focus moves outside');
  assert.equal(winListeners.get('focusin:true')?.size || 0, 0, 'focusin listener cleaned up');
  assert.equal(winListeners.get('focusout:true')?.size || 0, 0, 'focusout listener cleaned up');

  // Reopen and verify focusout with outside relatedTarget also closes cleanly
  doc.activeElement = searchInput;
  api.openRailSearchPanel();
  assert.equal(state.railSearch.open, true);
  fireMap(winListeners, 'focusout', { target: searchInput, relatedTarget: dockBtn }, true);
  assert.equal(state.railSearch.open, false, 'P1-1: focusout with outside relatedTarget closes panel');

  // Reopen and verify unload cleans up listeners
  doc.activeElement = searchInput;
  api.openRailSearchPanel();
  fireMap(winListeners, 'unload', {}, false);
  assert.equal(state.railSearch.open, false, 'unload closes rail search cleanly');
  assert.equal(winListeners.get('focusin:true')?.size || 0, 0, 'unload removes focusin listener');
});

// ---------------------------------------------------------------------------
// P1-2a: Focus Split Escape layer closes split pane first before Focus exit
// ---------------------------------------------------------------------------
test('P1-2a: EGDeskSurfaceKeys registers focus-split before focus-view and installEscapeLayers closes split pane on 1st Escape', () => {
  const order = SurfaceKeys.escapeCloseOrder();
  const splitIdx = order.indexOf('focus-split');
  const focusIdx = order.indexOf('focus-view');
  assert.ok(splitIdx >= 0, 'focus-split exists in ESCAPE_LAYER_REGISTRY');
  assert.ok(splitIdx < focusIdx, `focus-split (${splitIdx}) must close before focus-view (${focusIdx})`);
  assert.deepEqual(order.slice(-3), ['chat-peek', 'view-fullscreen', 'focus-view'], 'tail Escape order contract preserved');

  const installSrc = extractBlock(ucJs, '  function installEscapeLayers()');
  const exitSplitSrc = extractBlock(ucJs, '  function exitFocusSplit(');
  assert.match(installSrc, /id:\s*'focus-split',\s*kind:\s*'peek'/, 'installEscapeLayers registers focus-split layer');
  assert.match(exitSplitSrc, /egd-focus-split-toggle/, 'exitFocusSplit restores focus to split toggle / primary card');

  const registered = [];
  const doc = {
    documentElement: makeMockNode('html'),
    activeElement: null,
    getElementById: () => null,
    querySelector: () => null,
  };
  let splitExited = 0;
  let focusExited = 0;
  const state = {
    cardFullscreen: { cardId: 'card-1', mode: 'focus', hudMode: 'hidden', split: { cardId: 'card-2' } },
    surface: { initialBrowserFocus: false },
    agenda: { switcherOpen: false },
    railSearch: { open: false },
  };
  const registerEscapeLayer = (layer) => registered.push(layer);
  new Function(
    'document', 'window', 'state', 'SurfaceKeys', 'escapeLayers', 'registerEscapeLayer', 'exitFocusSplit', 'exitCardFullscreen',
    'dismissTransientDeskPopovers', 'closeDeskMenu', 'closeBoardRegionMenu', 'closeMinimapStack',
    'closeAgendaCloseGuard', 'closeDeskMinimap', 'closeDeskHistoryPanel', 'closeBoardHistoryPanel',
    'closeAgendaSwitcher', 'closeRailSearchPanel', 'closeMaximizeHudPeek', 'closeBoardAgentAsk',
    'closeReviewDialog', 'boardRegionMenu', 'deskMenu', 'memoRelink', 'forwardingEscape',
    `${installSrc}\ninstallEscapeLayers();`,
  )(
    doc, { addEventListener() {}, removeEventListener() {} }, state, SurfaceKeys, [], registerEscapeLayer,
    (opts) => { splitExited++; state.cardFullscreen.split = null; return opts; },
    () => { focusExited++; state.cardFullscreen = null; return true; },
    () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {}, () => {},
    null, null, null, false,
  );

  const byId = new Map(registered.map((l) => [l.id, l]));
  assert.ok(byId.has('focus-split'), 'focus-split layer registered');
  assert.equal(byId.get('focus-split').isOpen(), true);
  assert.equal(byId.get('focus-view').isOpen(), true);

  // Follow official SurfaceKeys.escapeCloseOrder(): 1st Escape hits focus-split, 2nd hits focus-view
  const top1 = order.map((id) => byId.get(id)).find((l) => l && l.isOpen());
  assert.equal(top1.id, 'focus-split', '1st Escape selects focus-split');
  top1.dismiss('escape');
  assert.equal(splitExited, 1);
  assert.equal(focusExited, 0, 'Focus Mode stays active after 1st Escape');

  const top2 = order.map((id) => byId.get(id)).find((l) => l && l.isOpen());
  assert.equal(top2.id, 'focus-view', '2nd Escape selects focus-view');
  top2.dismiss('escape');
  assert.equal(focusExited, 1, 'Focus Mode exits on 2nd Escape');
});

// ---------------------------------------------------------------------------
// P1-2b: deskRevealCommit + exitCardFullscreen restore focus cleanly (never html:body)
// ---------------------------------------------------------------------------
test('P1-2b: deskRevealCommit uses skipPreviousFocusRestore and exitCardFullscreen restores focus to exited card chrome grip instead of body', () => {
  const commitSrc = extractBlock(ucJs, '  function deskRevealCommit(');
  assert.match(commitSrc, /skipPreviousFocusRestore:\s*true/, 'deskRevealCommit passes skipPreviousFocusRestore (not skipFocusRestore)');
  assert.doesNotMatch(commitSrc, /skipFocusRestore:\s*true/, 'deskRevealCommit must not skip focus-loss rescue');

  const exitSrc = extractBlock(ucJs, '  function exitCardFullscreen(');
  assert.match(exitSrc, /#egd-focus-view-exit/, 'exitCardFullscreen recognizes real #egd-focus-view-exit button');

  const body = makeMockNode('body');
  const html = makeMockNode('html');
  const capsule = makeMockNode('div', { id: 'egd-focus-capsule' });
  const exitBtn = makeMockNode('button', { id: 'egd-focus-view-exit' });
  capsule.appendChild(exitBtn);

  const card = makeMockNode('div', { id: 'card-qa-chat', className: 'egd-canvas-card egd-card-fullscreen' });
  const engineChip = makeMockNode('button', { className: 'egd-codex-engine-chip' });
  card.appendChild(engineChip);

  const chromeItem = makeMockNode('div', { className: 'egd-card-chrome-item' });
  chromeItem.dataset.cardId = 'card-qa-chat';
  const grip = makeMockNode('div', { className: 'egd-card-chrome-grip', attrs: { tabindex: '0' } });
  chromeItem.appendChild(grip);

  const doc = {
    body,
    documentElement: html,
    activeElement: exitBtn,
    getElementById: (id) => (id === 'card-qa-chat' ? card : id === 'egd-focus-capsule' ? capsule : id === 'egd-focus-view-exit' ? exitBtn : null),
    querySelector: (sel) => (sel.includes('data-card-id="card-qa-chat"') ? chromeItem : null),
    querySelectorAll: () => [],
  };
  chromeItem.querySelector = (sel) => (sel === '.egd-card-chrome-grip' ? grip : null);
  chromeItem.querySelectorAll = () => [];
  card.querySelectorAll = () => [engineChip];

  for (const node of [exitBtn, grip, engineChip, card]) {
    node.focus = () => { doc.activeElement = node; };
  }

  const state = {
    surface: { initialBrowserFocus: false },
    cardFullscreen: {
      cardId: 'card-qa-chat',
      mode: 'focus',
      rect: { left: '10px', top: '10px', width: '400px', height: '300px' },
      previousActiveElement: null,
      previousCamera: { pan: { x: 0, y: 0 }, zoom: 1 },
    },
  };
  const runExit = new Function(
    'document', 'window', 'state', 'CSS', 'getComputedStyle', 'applyCardRect', 'syncSideDockTriggers',
    'restoreHudAfterCardFullscreen', 'setActiveEntity', 'syncViewportAgendaRail', 'syncAllBrowserCardWheelLocks',
    'scheduleDeskSessionSave', 'requestAnimationFrame',
    `${exitSrc}\nreturn exitCardFullscreen;`,
  )(
    doc, { innerWidth: 1280, innerHeight: 720 }, state, { escape: (s) => s }, () => ({ display: 'flex', visibility: 'visible' }),
    () => {}, () => { capsule.hidden = true; }, () => {}, () => {}, () => {}, () => {}, () => {}, () => 0,
  );

  // Case 1: focus was on #egd-focus-view-exit (hidden on exit) under deskRevealCommit's skipPreviousFocusRestore
  doc.activeElement = exitBtn;
  runExit(card, { preserveCamera: true, deskRevealCommit: true, skipPreviousFocusRestore: true });
  assert.equal(doc.activeElement, grip, 'P1-2b: focus moves off hidden #egd-focus-view-exit onto exited card chrome grip');

  // Case 2: focus was already on a valid visible button inside the card (.egd-codex-engine-chip) -> preserved!
  capsule.hidden = false;
  state.cardFullscreen = { cardId: 'card-qa-chat', mode: 'focus', rect: null, previousActiveElement: body };
  doc.activeElement = engineChip;
  runExit(card, { preserveCamera: true, deskRevealCommit: true, skipPreviousFocusRestore: true });
  assert.equal(doc.activeElement, engineChip, 'existing valid card focus preserved on camera exit');
});

// ---------------------------------------------------------------------------
// P1-3a/b/c: Modals aria-modal="true", Tab focus trap, opener restore & Cmd+K guard
// ---------------------------------------------------------------------------
test('P1-3a: #egd-portable-dialog & #egd-desk-history set aria-modal="true", trap Tab/Shift+Tab, and restore visible opener', () => {
  const toggleDeskMenuSrc = extractBlock(ucJs, '  function toggleDeskMenu(');
  const portableOpenSrc = extractBlock(ucJs, '  function renderPortableDialog(');
  const portableCloseSrc = extractBlock(ucJs, '  function closePortableDialog(');
  const historySlice = extractBlock(ucJs, '  function closeDeskHistoryPanel(') + '\n' + extractBlock(ucJs, '  async function openDeskHistoryPanel(');

  // Desk menu restores focus BEFORE invoking action so portableOpener captures #egd-desk-menu-open, not body
  assert.match(toggleDeskMenuSrc, /closeDeskMenu\(\{\s*restoreFocus:\s*true\s*\}\);\s*action\(\);/, 'toggleDeskMenu restores trigger focus before action()');
  assert.match(portableOpenSrc, /'aria-modal':\s*'true'/, '#egd-portable-dialog sets aria-modal="true"');
  assert.match(portableOpenSrc, /ev\.key\s*===\s*'Tab'/, '#egd-portable-dialog installs Tab focus trap');
  assert.match(portableCloseSrc, /egd-desk-menu-open/, 'closePortableDialog falls back to visible egd-desk-menu-open');
  assert.match(historySlice, /'aria-modal':\s*'true'/, '#egd-desk-history sets aria-modal="true"');
  assert.match(historySlice, /ev\.key\s*===\s*'Tab'/, '#egd-desk-history installs Tab focus trap');
  assert.match(historySlice, /egd-desk-menu-open/, 'closeDeskHistoryPanel falls back when #egd-recovery-open is hidden');

  // Behavioral check: Tab/Shift+Tab wrap inside #egd-portable-dialog
  let builtPortable = null;
  const pBtnFirst = makeMockNode('button', { id: 'p-first' });
  const pBtnLast = makeMockNode('button', { id: 'p-last' });
  const pDoc = {
    body: makeMockNode('body'),
    documentElement: makeMockNode('html'),
    activeElement: pBtnLast,
    getElementById: (id) => (id === 'egd-portable-dialog' ? builtPortable : null),
  };
  pBtnFirst.focus = () => { pDoc.activeElement = pBtnFirst; };
  pBtnLast.focus = () => { pDoc.activeElement = pBtnLast; };
  const pEl = (tag, props = {}) => {
    const n = makeMockNode(tag, { id: props.id || '', className: props.class || '', attrs: props });
    if (props.id === 'egd-portable-dialog') {
      builtPortable = n;
      n.replaceChildren = () => {};
      n.querySelector = () => null;
      n.querySelectorAll = () => [pBtnFirst, pBtnLast];
      n.appendChild(pBtnFirst);
      n.appendChild(pBtnLast);
    }
    return n;
  };
  const renderPortableDialog = new Function(
    'document', 'el', 'getComputedStyle', 'portableFlow', 'portableDialogView', 'closePortableDialog', 'portableFlowRef', 'revealPortableFile',
    `${portableOpenSrc}\nreturn renderPortableDialog;`,
  )(
    pDoc, pEl, () => ({ display: 'inline-flex', visibility: 'visible' }),
    () => ({}), () => ({ label: '책상 내보내기', busy: false, children: [], focusNode: null }), () => {}, null, () => {},
  );
  renderPortableDialog({ open: true });
  assert.ok(builtPortable, 'portable dialog created');
  assert.equal(builtPortable.getAttribute('aria-modal'), 'true');
  let tabPrevented = false;
  pDoc.activeElement = pBtnLast;
  builtPortable._dispatch('keydown', { key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 9, preventDefault: () => { tabPrevented = true; }, stopPropagation: () => {} });
  assert.equal(tabPrevented, true, 'Tab at last control prevented');
  assert.equal(pDoc.activeElement, pBtnFirst, 'Tab wraps from last to first control inside dialog');
  let shiftTabPrevented = false;
  builtPortable._dispatch('keydown', { key: 'Tab', shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 9, preventDefault: () => { shiftTabPrevented = true; }, stopPropagation: () => {} });
  assert.equal(shiftTabPrevented, true, 'Shift+Tab at first control prevented');
  assert.equal(pDoc.activeElement, pBtnLast, 'Shift+Tab wraps from first to last control inside dialog');

  // Behavioral check on closeDeskHistoryPanel when #egd-recovery-open is hidden (V9 layout)
  const body = makeMockNode('body');
  const html = makeMockNode('html');
  const hiddenRecovery = makeMockNode('button', { id: 'egd-recovery-open', rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } });
  const visibleDeskMenuBtn = makeMockNode('button', { id: 'egd-desk-menu-open', rect: { left: 1110, top: 11, right: 1140, bottom: 41, width: 30, height: 30 } });
  const historyPanel = makeMockNode('div', { id: 'egd-desk-history' });
  const doc = {
    body,
    documentElement: html,
    activeElement: body,
    getElementById: (id) => (id === 'egd-desk-history' ? historyPanel : id === 'egd-recovery-open' ? hiddenRecovery : id === 'egd-desk-menu-open' ? visibleDeskMenuBtn : null),
    querySelector: (sel) => (sel === '#egd-recovery-open' ? hiddenRecovery : sel === '#egd-desk-menu-open' ? visibleDeskMenuBtn : null),
  };
  hiddenRecovery.focus = () => { doc.activeElement = hiddenRecovery; };
  visibleDeskMenuBtn.focus = () => { doc.activeElement = visibleDeskMenuBtn; };
  const closeHistSrc = extractBlock(ucJs, '  function closeDeskHistoryPanel(');
  const closeDeskHistoryPanel = new Function(
    'document', 'getComputedStyle', 'deskHistoryOpener', 'deskHistorySeq', 'deskHistory',
    `${closeHistSrc}\nreturn closeDeskHistoryPanel;`,
  )(doc, (n) => (n === hiddenRecovery ? { display: 'none', visibility: 'visible' } : { display: 'inline-flex', visibility: 'visible' }), null, 0, { loading: false });

  closeDeskHistoryPanel({ restoreFocus: true });
  assert.equal(historyPanel.isConnected, false, 'history panel removed');
  assert.equal(doc.activeElement, visibleDeskMenuBtn, 'P1-3b: falls back to visible #egd-desk-menu-open instead of hidden #egd-recovery-open or body');
});

test('P1-3c: installRailSearchShortcut blocks Cmd+K / Ctrl+K while a visible modal dialog is open', () => {
  const shortcutSrc = extractBlock(ucJs, '  function installRailSearchShortcut()');
  let keyHandler = null;
  let openedCount = 0;
  const searchWrap = makeMockNode('div', { className: 'egd-rail-search' });
  const searchInput = makeMockNode('input', { className: 'egd-rail-search-input' });
  searchWrap.appendChild(searchInput);
  searchInput.focus = () => {};
  const modal = makeMockNode('div', { id: 'egd-portable-dialog', attrs: { role: 'dialog', 'aria-modal': 'true' } });
  let modalOpen = true;

  const doc = {
    activeElement: null,
    querySelector: (sel) => (sel === '.egd-rail-search-input' ? searchInput : null),
    querySelectorAll: () => (modalOpen ? [modal] : []),
  };
  const win = {
    addEventListener: (t, fn) => { if (t === 'keydown') keyHandler = fn; },
    removeEventListener: () => {},
  };
  const state = { cardFullscreen: null, surface: { initialBrowserFocus: false }, railSearch: { previousFocus: null } };
  new Function(
    'document', 'window', 'state', 'getComputedStyle', 'openRailSearchPanel',
    `${shortcutSrc}\ninstallRailSearchShortcut();`,
  )(doc, win, state, () => ({ display: 'flex', visibility: 'visible', opacity: '1' }), () => { openedCount++; });

  assert.equal(typeof keyHandler, 'function');
  let prevented = false;
  keyHandler({ metaKey: true, ctrlKey: false, key: 'k', isComposing: false, keyCode: 75, preventDefault: () => { prevented = true; }, stopPropagation: () => {} });
  assert.equal(openedCount, 0, 'P1-3c: Cmd+K blocked while modal dialog is open');
  assert.equal(prevented, false, 'Cmd+K event ignored cleanly when modal open');

  modalOpen = false;
  keyHandler({ metaKey: true, ctrlKey: false, key: 'k', isComposing: false, keyCode: 75, preventDefault: () => { prevented = true; }, stopPropagation: () => {} });
  assert.equal(openedCount, 1, 'Cmd+K opens rail search normally when no modal is open');
  assert.equal(prevented, true);
});

// ---------------------------------------------------------------------------
// P1-5: Desk Menu placement clears #egd-desk-rail + id="egd-desk-menu" + z-index 100125
// ---------------------------------------------------------------------------
test('P1-5: resolveFloatingMenuPlacement clears #egd-desk-rail bottom, toggleDeskMenu sets id="egd-desk-menu", CSS lifts z-index above rail', () => {
  const placeSrc = extractBlock(ucJs, '  function resolveFloatingMenuPlacement(');
  const rail = makeMockNode('div', { id: 'egd-desk-rail', rect: { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 } });
  const doc = { getElementById: (id) => (id === 'egd-desk-rail' ? rail : null) };
  const resolveFloatingMenuPlacement = new Function(
    'window', 'document',
    `${placeSrc}\nreturn resolveFloatingMenuPlacement;`,
  )({ innerWidth: 1280, innerHeight: 720 }, doc);

  const pos = resolveFloatingMenuPlacement({ right: 1140, top: 11, bottom: 41 }, { width: 184, height: 102 });
  assert.ok(pos.top >= 58, `P1-5: Desk Menu top (${pos.top}) must be >= railBottom+6 (58), never buried at 47`);

  const toggleDeskMenuSrc = extractBlock(ucJs, '  function toggleDeskMenu(');
  assert.match(toggleDeskMenuSrc, /id:\s*'egd-desk-menu'/, 'toggleDeskMenu sets id="egd-desk-menu"');
});

// ---------------------------------------------------------------------------
// P1-7: Hidden 0px Layer-1 .egd-card-header suppressed from Tab order when Layer-2 chrome is active
// ---------------------------------------------------------------------------
test('P1-7: prepareWindowKeyboard sets tabindex="-1" on hidden Layer-1 .egd-card-header when Layer-2 chrome is active, and restores "0" when off or in Side-Dock', () => {
  const prepSrc = extractBlock(ucJs, '  function prepareWindowKeyboard(');
  const rootEl = makeMockNode('html', { attrs: { 'data-egd-card-chrome-layer': '1' } });
  const canvasLayer = makeMockNode('div', { id: 'egd-canvas-layer' });
  const card = makeMockNode('div', { id: 'card-1', className: 'egd-canvas-card' });
  const header = makeMockNode('div', { className: 'egd-card-header', attrs: { tabindex: '0' } });
  card.appendChild(header);
  canvasLayer.appendChild(card);
  card.querySelector = (sel) => (sel.includes('.egd-card-header') ? header : null);
  card.querySelectorAll = () => [];

  const doc = { documentElement: rootEl };
  const prepareWindowKeyboard = new Function(
    'document', 'SurfaceKeys', 'syncRovingGroup',
    `${prepSrc}\nreturn prepareWindowKeyboard;`,
  )(doc, SurfaceKeys, () => {});

  // Layer-2 chrome active on canvas card -> suppressed to -1
  prepareWindowKeyboard(card);
  assert.equal(header.getAttribute('tabindex'), '-1', 'P1-7: hidden Layer-1 header removed from Tab sequence when Layer-2 chrome is active');

  // Card pinned into Side-Dock -> Layer-1 header restored to 0
  card.classList.add('egd-side-dock-card');
  prepareWindowKeyboard(card);
  assert.equal(header.getAttribute('tabindex'), '0', 'Side-Dock card keeps focusable header');

  // Back on canvas with Layer-2 chrome OFF -> Layer-1 header stays 0
  card.classList.remove('egd-side-dock-card');
  rootEl.setAttribute('data-egd-card-chrome-layer', '0');
  prepareWindowKeyboard(card);
  assert.equal(header.getAttribute('tabindex'), '0', 'Layer-2 chrome OFF restores tabindex="0"');
});

// ---------------------------------------------------------------------------
// P2-1: EGDeskCardScrollRail sets accessible name & aria-controls on track
// ---------------------------------------------------------------------------
test('P2-1: createDeskCardScrollRailController assigns dynamic aria-label & aria-controls to .egd-card-scroll-rail-track and resets on hide()', async () => {
  const layer = makeMockNode('div', { id: 'egd-canvas-layer' });
  const body = makeMockNode('div', { id: 'settings-scroll-body', className: 'egd-settings-content' });
  body.scrollHeight = 900;
  body.clientHeight = 300;
  body.scrollTop = 100;
  const titleNode = makeMockNode('span', { className: 'egd-card-title' });
  titleNode.textContent = '상세 설정';
  const card = makeMockNode('div', {
    id: 'card-settings',
    className: 'egd-canvas-card egd-settings-card',
    rect: { left: 120, top: 80, right: 620, bottom: 580, width: 500, height: 500 },
  });
  card.style.left = '120px';
  card.style.top = '80px';
  card.style.width = '500px';
  card.style.height = '500px';
  card.offsetLeft = 120;
  card.offsetTop = 80;
  card.offsetWidth = 500;
  card.offsetHeight = 500;
  card.querySelector = (sel) => {
    if (sel.includes('.egd-card-title')) return titleNode;
    if (sel.includes('.egd-settings-content')) return body;
    return null;
  };
  card.querySelectorAll = (sel) => (sel.includes('.egd-settings-content') || sel === '*' ? [body] : []);
  layer.appendChild(card);

  const win = {
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getComputedStyle: (n) => (n === body ? { display: 'block', visibility: 'visible', overflowY: 'auto' } : { display: 'block', visibility: 'visible', overflowY: 'visible' }),
  };
  const doc = {
    createElement: (tag) => makeMockNode(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: (id) => (id === 'card-settings' ? card : null),
  };
  const state = { activeEntityId: 'card-settings', zoom: 1, pan: { x: 0, y: 0 } };
  const rail = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    isEnabled: () => true,
  });
  const railEl = layer.children.find((n) => n.id === 'egd-card-scroll-rail');
  assert.ok(railEl, 'scroll rail element mounted');
  const track = railEl.children.find((n) => n.classList.contains('egd-card-scroll-rail-track'));
  assert.ok(track, 'scroll rail track element exists');
  assert.equal(track.getAttribute('role'), 'scrollbar');
  assert.equal(track.getAttribute('aria-label'), '활성 카드 스크롤 조절', 'P2-1: track initializes with accessible default aria-label');

  await rail.syncImmediate();
  assert.equal(track.getAttribute('aria-label'), '상세 설정 스크롤', 'P2-1: track gets dynamic card-scoped aria-label');
  assert.equal(track.getAttribute('aria-controls'), 'settings-scroll-body', 'P2-1: track links aria-controls to scroll body');

  rail.hide();
  assert.equal(track.getAttribute('aria-label'), '활성 카드 스크롤 조절', 'hide() resets track aria-label to default');
  assert.equal(track.getAttribute('aria-controls'), null, 'hide() clears stale aria-controls');
  rail.dispose();
});

// ---------------------------------------------------------------------------
// P1-4, P1-5, P1-6, P2-1, P2-2 + Frozen CSS & Design-Virtual Contract Guard
// ---------------------------------------------------------------------------
test('CSS contract (P1-4, P1-5, P1-6, P2-1, P2-2): Wave 3 A11y & Modal Fixes sit inside VISQAFIX after frozen L17856 with zero forbidden constructs', () => {
  const visqaBegin = ucCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const visqaEnd = ucCss.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  const beginMarker = '/* -- Wave 3 A11y & Modal Fixes BEGIN -- */';
  const endMarker = '/* -- Wave 3 A11y & Modal Fixes END -- */';
  const beginIdx = ucCss.indexOf(beginMarker);
  const endIdx = ucCss.indexOf(endMarker);
  assert.ok(visqaBegin > 0 && beginIdx > visqaBegin && endIdx > beginIdx && endIdx < visqaEnd, 'Wave 3 A11y subsection sits cleanly inside EGD-DESIGN-V9-VISQAFIX');

  const lineOfBegin = ucCss.slice(0, beginIdx).split('\n').length;
  assert.ok(lineOfBegin > 17856, `Wave 3 A11y subsection starts at line ${lineOfBegin} > 17856`);
  const virtualEndIdx = ucCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(visqaEnd < virtualEndIdx, 'EGD-DESIGN-V9-VISQAFIX sits inside EGD-DESIGN-VIRTUAL before END');

  const block = ucCss.slice(beginIdx, endIdx + endMarker.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');

  // Zero forbidden constructs
  assert.doesNotMatch(bare, /@container\b/, 'zero @container rules');
  assert.doesNotMatch(bare, /\[data-egd-semantic-level/, 'zero [data-egd-semantic-level] selectors');
  assert.doesNotMatch(bare, /#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(/, 'zero raw color literals');
  assert.doesNotMatch(bare, /!important\b/, 'zero !important overrides');
  assert.doesNotMatch(bare, /outline\s*:\s*none/, 'zero outline:none');
  assert.doesNotMatch(bare, /prefers-color-scheme|data-egd-theme/, 'zero theme selectors');

  // P1-4: Narrow File Card single-scroller + unclipped tree/actions
  assert.match(bare, /\.egd-file-card-narrow[\s\S]*grid-template-rows:\s*auto fit-content\(24%\) auto minmax\(0,\s*1fr\) auto auto;/, 'P1-4 flexible narrow grid rows');
  assert.match(bare, /\.egdesk-file-workspace:has\([\s\S]*overflow-y:\s*hidden;/, 'P1-4 eliminates outer workspace doubled scrollbar');
  assert.match(bare, /\.egdesk-file-editor-label[\s\S]*flex:\s*1 1 0;[\s\S]*min-height:\s*76px;/, 'P1-4 shrinks editor wrapper cleanly');
  assert.match(bare, /\.egdesk-file-actions[\s\S]*flex:\s*0 0 auto;/, 'P1-4 pins action buttons unclipped');

  // P1-5: Desk menu z-index > #egd-desk-rail (100110)
  assert.match(bare, /:root\.egd-design-virtual #egd-desk-menu\s*\{\s*z-index:\s*100125;/, 'P1-5 Desk Menu z-index 100125 > 100110');

  // P1-6: Sticky store panel header + narrow viewport clearance above #egd-zoom-indicator (60 + (600 - 184) = 476 < 491)
  assert.match(bare, /\.egd-store-panel > \.egd-store-panel-head\s*\{[\s\S]*position:\s*sticky;[\s\S]*top:\s*0;/, 'P1-6 sticky modal header keeps close button reachable');
  assert.match(bare, /@media \(max-width:\s*1080px\)\s*\{[\s\S]*top:\s*60px;[\s\S]*max-height:\s*calc\(100vh - 184px\);/, 'P1-6 800x600 clearance clears #egd-zoom-indicator by 15px');

  // P2-1: Scroll rail focus-visible ring
  assert.match(bare, /\.egd-card-scroll-rail-track:focus-visible\s*\{[\s\S]*outline:\s*var\(--egd-focus-outline\);/, 'P2-1 scroll rail track focus-visible ring');

  // P2-2: Vertical edge #egd-side-dock-collapsed-tab + right-bar clearance
  assert.match(bare, /#egd-side-dock-collapsed-tab\s*\{[\s\S]*writing-mode:\s*vertical-rl;[\s\S]*width:\s*28px;/, 'P2-2 vertical 28px edge collapsed tab');
  assert.match(bare, /\.egd-side-dock-collapsed:not\(\.egd-side-dock-left\) #egd-canvas-design-bar\s*\{\s*right:\s*40px;/, 'P2-2 canvas design bar clears vertical collapsed tab');
});
