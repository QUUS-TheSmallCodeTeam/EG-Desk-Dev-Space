// egdesk-ime-kbd-chaos-1216.test.mjs — 임시 이름(승인 대기)
// Pure-Node regression tests for bugs caught by real Headless Gecko Korean IME,
// Keyboard Navigation & Live Interaction Chaos verification (lane gecko-ime-kbd-chaos-1216).
//
// Bugs verified:
//   1) Alt+Shift+Arrow keyboard resize, Arrow keyboard move, and Cmd+Z/Cmd+Shift+Z undo/redo
//      must call state.cardChromeLayer.syncNow() synchronously after mutating card geometry
//      (prevents Layer-2 chrome bar dw=24px / dl=24px lag).
//   2) Legacy Board Switcher search input (.egd-agenda-switch-search-input) must not trap
//      Escape when query is already empty (''), allowing Escape to bubble to escapeLayers
//      and close #egd-agenda-switcher cleanly.
//   3) File card search input (.egdesk-file-search-input) must guard Korean IME composition
//      Enter (and <60ms post-compositionend boundary) against premature <form> submission
//      without calling preventDefault() on non-Enter IME keys (e.g., Hangul Jamo / Escape).
//   4) File card content search (contentMatchRanges + searchContents walk & git-grep fallback)
//      must match Korean NFC <-> NFD queries cleanly with exact UTF-16 highlight offsets.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createEGDeskFileView } from '../overlay/resources/EGDeskFileView.sys.mjs';
import { createEGDeskFileService } from '../helper/egdesk-file-service.mjs';
import { contentMatchRanges } from '../helper/egdesk-git-review.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS_PATH = path.resolve(THIS_DIR, '../overlay/JS/eg-desk-surface.uc.js');
const SURFACE_SRC = fsSync.readFileSync(SURFACE_JS_PATH, 'utf8');

function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.notEqual(s, -1, `start marker not found: ${startMarker}`);
  const e = src.indexOf(endMarker, s + startMarker.length);
  assert.notEqual(e, -1, `end marker not found: ${endMarker}`);
  return src.slice(s, e);
}

// ---------------------------------------------------------------------------
// 1. Synchronous Layer-2 chrome bar sync on keyboard resize, move, and undo/redo
// ---------------------------------------------------------------------------

test('BUG-1: handleCardChromeKbResizeKey, keyboard move, and runHistoryStep call cardChromeLayer.syncNow() synchronously', () => {
  // 1a) Execute real handleCardChromeKbResizeKey extracted from eg-desk-surface.uc.js
  const kbResizeBlock = sliceBetween(
    SURFACE_SRC,
    'const handleCardChromeKbResizeKey = (ev, header, card, statusNode) => {',
    'const mayGroup = card =>',
  );
  const calls = [];
  const card = { id: 'card-1', style: { maxHeight: '' } };
  const statusNode = { textContent: '' };
  const state = {
    cardChromeLayer: { syncNow: () => calls.push('chrome.syncNow') },
    cardChromeOverlays: { scheduleSync: () => calls.push('overlays.scheduleSync') },
    cardScrollRail: { syncGeometry: () => calls.push('rail.syncGeometry') },
    entityFrames: { syncAll: () => calls.push('frames.syncAll') },
    canvasConnectors: { syncAll: () => calls.push('connectors.syncAll') },
  };
  const fn = new Function(
    'cardChromeKbResize', 'readSurfacePref', 'layer', 'isCardFullscreen', 'rectOf',
    'minCardSize', 'CanvasLayout', 'history', 'applyPersistentEntityGeometry',
    'markAgendaDirty', 'scheduleGroupFrames', 'deskPhysicsScheduleRelations',
    'state', 'scheduleSpatialBriefCardEdgesRefresh',
    `${kbResizeBlock}\nreturn handleCardChromeKbResizeKey;`,
  )(
    {
      isCardChromeKbResizeEnabled: () => true,
      isCardChromeKbResizeTarget: () => true,
      cardChromeKbResizeAction: () => ({ type: 'resize', dw: 1, dh: 0 }),
      canCardChromeKbResizeCard: () => true,
      computeCardChromeKbResizeRect: (before) => ({ rect: { ...before, width: before.width + 24 }, changed: true }),
      cardChromeKbResizeStatus: (r) => `${r.width} × ${r.height}`,
    },
    null,
    {},
    () => false,
    () => ({ x: 100, y: 80, width: 330, height: 280 }),
    () => ({ width: 240, height: 180 }),
    { CANVAS_GRID_PX: 24 },
    { record: () => true },
    () => calls.push('applyGeometry'),
    () => calls.push('markDirty'),
    () => calls.push('scheduleGroupFrames'),
    undefined,
    state,
    undefined,
  );
  const ev = { key: 'ArrowRight', altKey: true, shiftKey: true, preventDefault() {}, stopPropagation() {} };
  assert.equal(fn(ev, {}, card, statusNode), true);
  assert.ok(calls.includes('chrome.syncNow'), `expected cardChromeLayer.syncNow() during keyboard resize, got: ${calls.join(', ')}`);
  assert.ok(calls.indexOf('applyGeometry') < calls.indexOf('chrome.syncNow'), 'chrome.syncNow must run after applyPersistentEntityGeometry');
  assert.ok(calls.includes('overlays.scheduleSync'), 'expected cardChromeOverlays.scheduleSync() during keyboard resize');
  assert.ok(calls.includes('rail.syncGeometry'), 'expected cardScrollRail.syncGeometry() during keyboard resize');

  // 1b) Post-move capture listener (outside v9-glide pinned slice) syncs Layer-2 chrome bar & connectors on keyboard move
  const postMoveBlock = sliceBetween(
    SURFACE_SRC,
    '// Sync Layer-2 chrome bar, overlays, frames, and connectors immediately after a window-header keyboard move',
    '// --- 임시 이름 (Lane MARQUEESHAPE',
  );
  const moveSyncCalls = [];
  const moveListeners = [];
  const moveWindow = { addEventListener: (type, fn, capture) => { if (type === 'keydown' && capture === true) moveListeners.push(fn); } };
  new Function('window', 'MOVE_KEY_TARGET_SELECTOR', 'SurfaceKeys', 'state', postMoveBlock)(
    moveWindow,
    '.egd-card-chrome-grip',
    { windowHeaderKeyAction: (e) => (e.key === 'ArrowRight' ? { type: 'move', dx: 1, dy: 0 } : null) },
    {
      cardChromeLayer: { syncNow: () => moveSyncCalls.push('chrome.syncNow') },
      cardChromeOverlays: { scheduleSync: () => moveSyncCalls.push('overlays.scheduleSync') },
      entityFrames: { syncAll: () => moveSyncCalls.push('frames.syncAll') },
      canvasConnectors: { syncAll: () => moveSyncCalls.push('connectors.syncAll') },
    },
  );
  assert.equal(moveListeners.length, 1, 'post-move capture listener must register on window');
  moveListeners[0]({
    key: 'ArrowRight',
    defaultPrevented: true,
    altKey: false,
    shiftKey: false,
    target: { matches: (sel) => sel === '.egd-card-chrome-grip' },
  });
  assert.deepEqual(
    moveSyncCalls,
    ['chrome.syncNow', 'overlays.scheduleSync', 'frames.syncAll', 'connectors.syncAll'],
    'keyboard move post-sync listener must synchronously update chrome bar, overlays, frames, and connectors',
  );

  // 1c) Undo/redo runHistoryStep block
  const undoRedoBlock = sliceBetween(
    SURFACE_SRC,
    'const runHistoryStep = (result, verb) => {',
    'const undoLayout = () =>',
  );
  const syncMatches = undoRedoBlock.match(/state\.cardChromeLayer\?\.syncNow\?\.\(\)/g) || [];
  assert.equal(syncMatches.length, 2, 'runHistoryStep must call state.cardChromeLayer?.syncNow?.() on both standard and atomic undo/redo paths');
});

// ---------------------------------------------------------------------------
// 2. Legacy Board Switcher search input must not trap Escape when query is empty
// ---------------------------------------------------------------------------

test('BUG-2: Legacy board switcher search input clears non-empty query on 1st Escape and bubbles 2nd empty Escape to close switcher', () => {
  const switcherBlock = sliceBetween(
    SURFACE_SRC,
    "class: 'egd-agenda-switch-search-input',",
    "class: 'egd-agenda-switch-filters'",
  );
  const onKeyMatch = switcherBlock.match(/onkeydown:\s*(\(ev\)\s*=>\s*\{[\s\S]*?\n\s*\}),/);
  assert.ok(onKeyMatch, 'expected switcher search onkeydown handler');

  const state = { agenda: { switcherQuery: '한글' } };
  let rerenders = 0;
  const onKeyDown = new Function('state', 'renderAgain', `return ${onKeyMatch[1]};`)(state, () => { rerenders += 1; });

  // 1) Escape during Korean IME composition: ignored completely
  const imeEsc = {
    key: 'Escape', isComposing: true, keyCode: 229, target: { value: '한글', _egdImeComposing: true },
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  onKeyDown(imeEsc);
  assert.equal(state.agenda.switcherQuery, '한글', 'IME Escape must not clear query');
  assert.equal(rerenders, 0);
  assert.equal(imeEsc.prevented, false);

  // 2) First post-composition Escape with non-empty query: clears query & consumes Escape
  const firstEsc = {
    key: 'Escape', isComposing: false, keyCode: 27, target: { value: '한글', _egdImeComposing: false },
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  onKeyDown(firstEsc);
  assert.equal(state.agenda.switcherQuery, '', '1st post-composition Escape clears query');
  assert.equal(rerenders, 1);
  assert.equal(firstEsc.prevented, true);
  assert.equal(firstEsc.stopped, true);

  // 3) Second Escape when query is ALREADY empty (''): MUST NOT consume or trap Escape!
  const secondEsc = {
    key: 'Escape', isComposing: false, keyCode: 27, target: { value: '', _egdImeComposing: false },
    prevented: false, stopped: false,
    preventDefault() { this.prevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  onKeyDown(secondEsc);
  assert.equal(rerenders, 1, 'empty Escape must not trigger redundant re-render');
  assert.equal(secondEsc.prevented, false, 'empty Escape must not preventDefault so escapeLayers closes switcher');
  assert.equal(secondEsc.stopped, false, 'empty Escape must not stopPropagation so escapeLayers closes switcher');
});

// ---------------------------------------------------------------------------
// 3. File Card search input Korean IME Enter guard (EGDeskFileView.sys.mjs)
// ---------------------------------------------------------------------------

function makeFakeElement(tag) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    localName: tag.toLowerCase(),
    children: [],
    parentNode: null,
    style: { cssText: '' },
    dataset: {},
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (x, f) => (f === undefined ? (classes.has(x) ? classes.delete(x) : classes.add(x)) : (f ? classes.add(x) : classes.delete(x))),
      contains: (x) => classes.has(x),
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c); },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'class') this.className = v; },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
    append(...kids) {
      for (const k of kids) {
        if (!k || typeof k === 'string') continue;
        k.parentNode = node;
        node.children.push(k);
      }
    },
    replaceChildren(...kids) { node.children = []; node.append(...kids); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (list) listeners.set(type, list.filter((f) => f !== fn));
    },
    fire(type, init = {}) {
      const ev = {
        type,
        target: node,
        currentTarget: node,
        defaultPrevented: false,
        stopped: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...init,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
      return ev;
    },
    querySelector(sel) {
      return node.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => {
        for (const ch of n.children || []) {
          if (cls && ch.classList?.contains(cls)) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    contains(other) {
      let cur = other;
      while (cur) { if (cur === node) return true; cur = cur.parentNode; }
      return false;
    },
    focus() {},
    remove() {
      if (node.parentNode) {
        node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
        node.parentNode = null;
      }
    },
  };
  return node;
}

test('BUG-3a: EGDeskFileView search input guards Korean IME composition Enter without blocking non-Enter IME keys', async () => {
  const doc = {
    body: makeFakeElement('body'),
    activeElement: null,
    createElement: (tag) => makeFakeElement(tag),
  };
  const searchCalls = [];
  const service = {
    listDirectory: async () => ({ entries: [], nextCursor: null }),
    search: async ({ query }) => { searchCalls.push(query); return { matches: [], truncated: false }; },
    searchContents: async ({ query }) => { searchCalls.push(['contents', query]); return { matches: [], truncated: false }; },
    readFile: async () => ({ name: 'a.txt', size: 0, sha256: '0'.repeat(64), diskRevision: 'r0', kind: 'text', text: '' }),
    createDraft: async () => ({ id: 'd0', fileId: 'f0', name: 'a.txt', head: 'h0', text: '', bufferRevision: 0, savedRevision: 0 }),
    readDraft: async () => ({ id: 'd0', fileId: 'f0', head: 'h0', text: '', bufferRevision: 0, savedRevision: 0 }),
    updateDraft: async () => ({ id: 'd0', fileId: 'f0', head: 'h1', text: '', bufferRevision: 1, savedRevision: 0 }),
    saveDraft: async () => ({ draft: {}, receipt: {} }),
    saveAs: async () => ({}),
    diffDraft: async () => ({ bufferRevision: 0, hunks: [] }),
    gitStatus: async () => ({ available: false, isRepo: false, entries: [] }),
    gitChanges: async () => ({ available: false, isRepo: false, files: [] }),
  };

  const view = createEGDeskFileView({ document: doc, service, loadCodeEditor: async () => null });
  doc.body.append(view.element);
  await view.openRoot({ rootId: 'r1', directoryId: 'd1', name: 'korean-project' });

  const searchInput = view.element.querySelector('.egdesk-file-search-input');
  const searchForm = view.element.querySelector('.egdesk-file-search');
  assert.ok(searchInput && searchForm, 'search input & form must exist');

  // 1) Start Korean composition
  searchInput.fire('compositionstart');
  searchInput.value = '한글';

  // Non-Enter IME key (keyCode: 229, e.g., Hangul Jamo or Escape) MUST NOT be preventDefault()'d!
  const jamoEv = searchInput.fire('keydown', { key: 'Process', code: 'KeyG', keyCode: 229, isComposing: true });
  assert.equal(jamoEv.defaultPrevented, false, 'non-Enter IME key must not be preventDefault()d');
  const escImeEv = searchInput.fire('keydown', { key: 'Escape', code: 'Escape', keyCode: 229, isComposing: true });
  assert.equal(escImeEv.defaultPrevented, false, 'Escape during IME composition must not be preventDefault()d');

  // Enter during composition MUST preventDefault() and block form submit!
  const enterImeEv = searchInput.fire('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
  assert.equal(enterImeEv.defaultPrevented, true, 'Enter during Korean IME composition must prevent form submit');
  searchForm.fire('submit');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(searchCalls.length, 0, 'form submit while composing must NOT execute search');

  // 2) Immediate (<60ms) post-compositionend committing Enter (macOS Gecko quirk) MUST be suppressed!
  searchInput.fire('compositionend');
  const postImmEnter = searchInput.fire('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
  assert.equal(postImmEnter.defaultPrevented, true, 'immediate post-compositionend Enter must be suppressed');

  // 3) After keyup(Enter), a real deliberate submit executes cleanly!
  searchInput.fire('keyup', { key: 'Enter', code: 'Enter', keyCode: 13 });
  const realEnter = searchInput.fire('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false });
  assert.equal(realEnter.defaultPrevented, false, 'deliberate Enter after keyup must not be blocked');
  searchForm.fire('submit');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(searchCalls, ['한글'], 'deliberate post-IME submit executes search cleanly');

  await view.close();
});

// ---------------------------------------------------------------------------
// 4. Korean NFC <-> NFD matching in File Card content search & filename search
// ---------------------------------------------------------------------------

test('BUG-3b: contentMatchRanges and searchContents match Korean NFD queries against NFC files (and vice versa) with exact UTF-16 ranges', async () => {
  const nfcLine = '가나다라 한글 본문 테스트';
  const nfdQuery = '한글 본문'.normalize('NFD');
  assert.notEqual(nfdQuery, '한글 본문'.normalize('NFC'), 'sanity: NFD differs from NFC');

  // 4a) Pure contentMatchRanges: NFD query against NFC line
  const ranges = contentMatchRanges(nfcLine, nfdQuery, false);
  assert.equal(ranges.length, 1, 'NFD query must match NFC line');
  assert.equal(nfcLine.slice(ranges[0].start, ranges[0].end), '한글 본문'.normalize('NFC'), 'UTF-16 slice must match exact substring');

  // 4b) Pure contentMatchRanges: NFC query against NFD line
  const nfdLine = nfcLine.normalize('NFD');
  const nfcQuery = '한글 본문'.normalize('NFC');
  const revRanges = contentMatchRanges(nfdLine, nfcQuery, false);
  assert.equal(revRanges.length, 1, 'NFC query must match NFD line');
  assert.equal(nfdLine.slice(revRanges[0].start, revRanges[0].end), '한글 본문'.normalize('NFD'));

  // 4c) End-to-end createEGDeskFileService: walk mode + git-grep fallback mode
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-ime-nfd-'));
  try {
    await fs.writeFile(path.join(tmpDir, '한글_테스트_문서.md'.normalize('NFC')), `# 제목\n${nfcLine}\n`, 'utf8');

    const stubDraftStore = { create: async () => ({}), get: async () => null, compareAndSwap: async () => ({}) };
    // Walk mode (no gitReview)
    const walkSvc = createEGDeskFileService({ draftStore: stubDraftStore, gitReview: null });
    const root = await walkSvc.registerRoot(tmpDir);
    const nameNfd = await walkSvc.search({ rootId: root.rootId, query: '한글_테스트'.normalize('NFD') });
    assert.equal(nameNfd.matches.length, 1, 'filename search matches NFD query');
    const contentNfd = await walkSvc.searchContents({ rootId: root.rootId, query: nfdQuery });
    assert.equal(contentNfd.matches.length, 1, 'walk searchContents matches NFD query against NFC file');
    assert.equal(contentNfd.matches[0].lineNumber, 2);
    assert.equal(contentNfd.matches[0].matchRanges.length, 1);

    // Git-grep mode (simulated git grep returning 0 for NFD, 1 for NFC)
    const seenGrepQueries = [];
    const mockGitReview = {
      grep: async (_rootPath, { query }) => {
        seenGrepQueries.push(query);
        if (query === '한글 본문'.normalize('NFC')) {
          return {
            matches: [{ relativePath: '한글_테스트_문서.md'.normalize('NFC'), lineNumber: 2, lineContent: nfcLine }],
            truncated: false,
          };
        }
        return { matches: [], truncated: false };
      },
    };
    const gitSvc = createEGDeskFileService({ draftStore: stubDraftStore, gitReview: mockGitReview });
    const gitRoot = await gitSvc.registerRoot(tmpDir);
    const gitNfd = await gitSvc.searchContents({ rootId: gitRoot.rootId, query: nfdQuery });
    assert.equal(gitNfd.source, 'git-grep');
    assert.equal(gitNfd.matches.length, 1, 'git-grep searchContents retries NFC normalized query on 0 hits');
    assert.equal(gitNfd.matches[0].matchRanges.length, 1, 'highlighted matchRanges populated for NFD query');
    assert.deepEqual(seenGrepQueries, [nfdQuery, '한글 본문'.normalize('NFC')]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
