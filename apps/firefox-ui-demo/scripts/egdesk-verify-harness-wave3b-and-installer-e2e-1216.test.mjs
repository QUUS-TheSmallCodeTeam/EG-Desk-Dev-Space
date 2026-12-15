// 임시 이름(승인 대기): Pure-Node regression suite for Wave 3B (final 14 verify-firefox-mcp-*.mjs harnesses)
// and full sandboxed E2E dry-run of install.sh + write-userjs.sh + uninstall.sh (Round 20261216).
// Zero real Firefox launches; zero live port/profile/system-path touches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const POSIX = { skip: process.platform === 'win32' };
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

const WAVE3B_DIRECT_MCP_SCRIPTS = Object.freeze([
  'verify-firefox-mcp-agenda-close-guard.mjs',
  'verify-firefox-mcp-agenda-history.mjs',
  'verify-firefox-mcp-agenda-lifecycle.mjs',
  'verify-firefox-mcp-agenda-persistence.mjs',
  'verify-firefox-mcp-agenda-switcher.mjs',
  'verify-firefox-mcp-minimap-drag.mjs',
  'verify-firefox-mcp-overlay.mjs',
  'verify-firefox-mcp-rail-search.mjs',
  'verify-firefox-mcp-shapes.mjs',
  'verify-firefox-mcp-sourceref.mjs',
  'verify-firefox-mcp-terminal.mjs',
]);

const WAVE3B_ALL_SCRIPTS = Object.freeze([
  ...WAVE3B_DIRECT_MCP_SCRIPTS,
  'verify-firefox-mcp-first-use-board.mjs',
  'verify-firefox-mcp-terminal-status.mjs',
  'verify-firefox-mcp-viewport-layout.mjs',
]);

const FXAC_REL_FILES = Object.freeze([
  'program/config.js',
  'program/defaults/pref/config-prefs.js',
  'profile/chrome/utils/boot.sys.mjs',
  'profile/chrome/utils/chrome.manifest',
  'profile/chrome/utils/fs.sys.mjs',
  'profile/chrome/utils/module_loader.mjs',
  'profile/chrome/utils/uc_api.sys.mjs',
  'profile/chrome/utils/utils.sys.mjs',
]);

function makeTemp(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeExecutable(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o700 });
}

function shQuote(value) {
  return `'${String(value).replaceAll("'", `'\\''`)}'`;
}

function makeFakeChild({ pid = undefined, exitCode = null, signalCode = null } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.exitCode = exitCode;
  child.signalCode = signalCode;
  child.stdin = { ended: false, end() { this.ended = true; } };
  child.kills = [];
  child.kill = (sig) => {
    child.kills.push(sig);
    return true;
  };
  return child;
}

async function safeImportVerifier(fileName) {
  const url = new URL(`./${fileName}`, import.meta.url);
  const src = fs.readFileSync(url, 'utf8');
  assert.match(src, /fileURLToPath\(import\.meta\.url\)/, `${fileName} must guard top-level CLI execution`);
  assert.doesNotMatch(src, /^const proc = spawn\(/m, `${fileName} must not spawn MCP at module top-level`);
  assert.doesNotMatch(src, /^await runUiFlow\(/m, `${fileName} must not invoke runUiFlow at module top-level`);
  assert.doesNotMatch(src, /EGDESK_MARIONETTE_PORT\s*\|\|\s*['"]2828['"]/, `${fileName} must never default to live port 2828`);
  return import(url.href);
}

// ============================================================================
// PART 1 — ALL 14 WAVE 3B VERIFY HARNESSES
// ============================================================================

test('1.0 all 14 Wave 3B verify scripts are import-safe and never default to live port 2828', async () => {
  for (const name of WAVE3B_ALL_SCRIPTS) {
    const mod = await safeImportVerifier(name);
    assert.equal(typeof mod, 'object', `${name} imported cleanly`);
  }
});

test('1.1 all 11 direct-MCP Wave 3B scripts: default QA port 2829, reject live ports/flags/traversal, bound stdout, safe stopMcpChild', async () => {
  for (const name of WAVE3B_DIRECT_MCP_SCRIPTS) {
    const mod = await safeImportVerifier(name);
    const isOverlay = name === 'verify-firefox-mcp-overlay.mjs';

    const defaults = mod.validateConfig([], {});
    assert.equal(defaults.marionettePort, '2829', `${name}: default port must be QA 2829`);

    for (const badPort of ['2828', '6000', '39218', '39219', '80', '70000', '02829', '--evil']) {
      assert.throws(
        () => mod.validateConfig([], { EGDESK_MARIONETTE_PORT: badPort }),
        `${name}: must reject EGDESK_MARIONETTE_PORT=${badPort}`,
      );
    }

    for (const badPkg of ['-evil', '--upload-pack=x', 'pkg\0bad', 'pkg\nbad']) {
      assert.throws(
        () => mod.validateConfig([], { EGDESK_FIREFOX_MCP_PACKAGE: badPkg }),
        `${name}: must reject EGDESK_FIREFOX_MCP_PACKAGE=${JSON.stringify(badPkg)}`,
      );
    }

    for (const badShot of ['relative.png', '/tmp/../etc/x.png', '/tmp/a\0b.png', '/tmp/a\nb.png']) {
      const argv = isOverlay ? ['설정', badShot] : [badShot];
      assert.throws(
        () => mod.validateConfig(argv, {}),
        `${name}: must reject unsafe screenshot path ${JSON.stringify(badShot)}`,
      );
    }

    // Bounded stdout consumer: malformed JSON tolerance + valid response + overflow rejection
    const pending = new Map();
    let gotValue = null;
    pending.set(7, {
      resolve: (v) => { gotValue = v; },
      reject: () => assert.fail(`${name}: valid RPC must not reject`),
    });
    let overflowErr = null;
    const consume = mod.createBoundedStdoutConsumer(pending, (err) => { overflowErr = err; }, 128);
    assert.doesNotThrow(() => consume('{malformed-json-line\n'));
    consume(`${JSON.stringify({ jsonrpc: '2.0', id: 7, result: { ok: true } })}\n`);
    assert.deepEqual(gotValue, { ok: true }, `${name}: valid JSON-RPC line must resolve`);
    consume('x'.repeat(200));
    assert.match(overflowErr?.message || '', /maximum buffer size/i, `${name}: stdout overflow must trigger callback`);

    // stopMcpChild: unspawned/exited returns null without killing; live child schedules unref'd timer
    const unspawned = makeFakeChild({ pid: undefined });
    assert.equal(mod.stopMcpChild(unspawned, 50), null, `${name}: unspawned child must return null`);
    assert.equal(unspawned.stdin.ended, true);
    assert.deepEqual(unspawned.kills, []);

    const exited = makeFakeChild({ pid: 99999, exitCode: 0 });
    assert.equal(mod.stopMcpChild(exited, 50), null, `${name}: exited child must return null`);
    assert.deepEqual(exited.kills, []);

    // parseToolJson: Error: prefix must throw, fenced JSON must parse
    assert.throws(() => mod.parseToolJson('Error: privileged eval failed'), /Error:/, `${name}: parseToolJson must reject Error:`);
    assert.deepEqual(mod.parseToolJson('```json\n{"a":1}\n```'), { a: 1 });
  }
});

test('1.2 agenda-close-guard: catches cardCountAfterClose!=0, missing restore, unchecked discard button, NaN coords, undefined cleanup', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-agenda-close-guard.mjs');
  const passing = () => ({
    guardCheck: {
      closeResult: false, guardOpen: true, closeGuardOpenState: true, dirty: true, cardCount: 1,
      primaryText: '저장 후 닫기', discardText: '저장하지 않고 닫기', continueText: '취소',
    },
    continueCheck: { guardOpen: false, closeGuardOpenState: false, dirty: true, cardCount: 1 },
    discardCheck: { guardOpen: false, closeGuardOpenState: false, dirty: false, cardCount: 0, hasSavedState: false, restoreButtonHidden: true },
    saveCloseCheck: {
      guardOpen: false, closeGuardOpenState: false, dirty: false, cardCountAfterClose: 0, restoredCardCount: 1,
      hasSavedState: true, restoreButtonHidden: false, saveButtonHidden: true, restored: true,
      restoredUri: 'https://example.com/egdesk-close-save', restoredLeft: 260, restoredTop: 210,
    },
    cleanup: { hasSavedState: false, dirty: false, cardCount: 0 },
  });
  assert.deepEqual(mod.evaluateAgendaCloseGuardFailures(passing()), []);

  const mutations = [
    ['cardCountAfterClose not zero before restore', (d) => { d.saveCloseCheck.cardCountAfterClose = 1; }, 'save-close state'],
    ['restored=false', (d) => { d.saveCloseCheck.restored = false; }, 'save-close state'],
    ['discard restoreButtonHidden=false', (d) => { d.discardCheck.restoreButtonHidden = false; }, 'discard action'],
    ['restoredLeft=NaN', (d) => { d.saveCloseCheck.restoredLeft = NaN; }, 'save-close restore geometry'],
    ['cleanup.dirty=undefined', (d) => { delete d.cleanup.dirty; }, 'cleanup'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateAgendaCloseGuardFailures(data).includes(expected), label);
  }
});

test('1.3 agenda-history: catches undefined===undefined betaId, missing reopenedClosedAt, undefined cleanup booleans', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-agenda-history.mjs');
  const passing = () => ({
    history: {
      betaId: 'agenda-beta',
      closedList: [{ id: 'agenda-beta', title: 'History Beta', closed: true }],
      closedAtSet: true,
      reopenedClosedAt: null,
      reopenedLastOpenedAt: true,
      reopenedUri: 'https://example.com/egdesk-history-beta',
      searchRows: ['History Alpha'],
      recentRows: ['History Beta', 'History Alpha'],
      closedRowsAfterReopen: [],
      activeFilter: 'closed',
      switcherOpen: true,
    },
    cleanup: { dirty: false, hasSavedState: false, cardCount: 0 },
  });
  assert.deepEqual(mod.evaluateAgendaHistoryFailures(passing()), []);

  const mutations = [
    ['undefined betaId matching undefined entry', (d) => { d.history.betaId = undefined; d.history.closedList = [{ id: undefined, closed: true }]; }, 'closed history'],
    ['missing reopenedClosedAt (undefined)', (d) => { delete d.history.reopenedClosedAt; }, 'reopen clears closed state'],
    ['undefined cleanup.hasSavedState', (d) => { delete d.cleanup.hasSavedState; }, 'cleanup'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateAgendaHistoryFailures(data).includes(expected), label);
  }
});

test('1.4 agenda-lifecycle: catches NaN/undefined/Infinity rowActions bypass and missing boolean fields', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-agenda-lifecycle.mjs');
  const passing = () => ({
    lifecycle: {
      renamed: 'Renamed Lifecycle',
      afterDuplicate: { duplicateId: 'dup-1', activeTitle: 'Lifecycle Copy', uri: 'https://example.com/egdesk-lifecycle-a', dirty: false },
      afterDeleteInactive: { hasOriginal: false },
      afterDeleteActive: { cardCount: 0, dirty: false },
      switcherOpen: true,
      rowActions: 3,
    },
    cleanup: { dirty: false, hasSavedState: false, cardCount: 0 },
  });
  assert.deepEqual(mod.evaluateAgendaLifecycleFailures(passing()), []);

  const mutations = [
    ['rowActions=NaN', (d) => { d.lifecycle.rowActions = NaN; }, 'switcher action buttons'],
    ['rowActions=undefined', (d) => { delete d.lifecycle.rowActions; }, 'switcher action buttons'],
    ['rowActions=Infinity', (d) => { d.lifecycle.rowActions = Infinity; }, 'switcher action buttons'],
    ['afterDeleteInactive.hasOriginal=undefined', (d) => { delete d.lifecycle.afterDeleteInactive.hasOriginal; }, 'inactive delete'],
    ['afterDeleteActive.dirty=undefined', (d) => { delete d.lifecycle.afterDeleteActive.dirty; }, 'active delete fallback'],
    ['afterDuplicate.dirty=true', (d) => { d.lifecycle.afterDuplicate.dirty = true; }, 'duplicate active title'],
    ['cleanup.dirty=undefined', (d) => { delete d.cleanup.dirty; }, 'cleanup'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateAgendaLifecycleFailures(data).includes(expected), label);
  }
});

test('1.5 agenda-persistence: catches previously-unchecked cleanup failures, undefined booleans, null coords', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-agenda-persistence.mjs');
  const passing = () => ({
    saveCheck: { saved: true, dirtyAfterSave: false, hasSavedState: true, savedCards: 1 },
    secondRemount: { hasApi: true, hasSavedState: true, restoredCards: 1 },
    restoreCheck: {
      dirty: false, hasSavedState: true, restoredCardCount: 1,
      restored: { uri: 'https://example.com/egdesk-agenda-persist', left: 240, top: 190 },
      saveButtonHidden: true, restoreButtonHidden: false,
    },
    cleanup: { hasSavedState: false, cardCount: 0, dirty: false },
  });
  assert.deepEqual(mod.evaluateAgendaPersistenceFailures(passing()), []);

  const mutations = [
    ['leaked card after cleanup', (d) => { d.cleanup.cardCount = 1; }, 'cleanup'],
    ['cleanup.hasSavedState=true', (d) => { d.cleanup.hasSavedState = true; }, 'cleanup'],
    ['cleanup.dirty=undefined', (d) => { delete d.cleanup.dirty; }, 'cleanup'],
    ['restoreCheck.dirty=undefined', (d) => { delete d.restoreCheck.dirty; }, 'dirty should be clean after restore'],
    ['restoreCheck.restored.left=null', (d) => { d.restoreCheck.restored.left = null; }, 'restored geometry'],
    ['saveCheck.dirtyAfterSave=undefined', (d) => { delete d.saveCheck.dirtyAfterSave; }, 'save state'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateAgendaPersistenceFailures(data).includes(expected), label);
  }
});

test('1.6 agenda-switcher: catches NaN/undefined visualCheck.rowCount bypass and missing boolean fields', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-agenda-switcher.mjs');
  const passing = () => ({
    setupCheck: { switcherOpen: true, rows: [{ id: 'agenda-alpha' }, { id: 'agenda-beta' }], storeAgendaIds: ['agenda-alpha', 'agenda-beta'] },
    switchCheck: { activeId: 'agenda-alpha', uri: 'https://example.com/egdesk-agenda-alpha', dirty: false, cardCount: 1, switcherOpen: false },
    guardCheck: { guardOpen: true, stillAlpha: true, dirty: true, guardAfterContinue: false },
    discardSwitchCheck: { activeTitle: 'Beta Agenda', uri: 'https://example.com/egdesk-agenda-beta', dirty: false, guardOpen: false },
    visualCheck: { switcherOpen: true, rowCount: 2 },
    cleanup: { dirty: false, hasSavedState: false, cardCount: 0 },
  });
  assert.deepEqual(mod.evaluateAgendaSwitcherFailures(passing()), []);

  const mutations = [
    ['visualCheck.rowCount=NaN', (d) => { d.visualCheck.rowCount = NaN; }, 'visual switcher state'],
    ['visualCheck.rowCount=undefined', (d) => { delete d.visualCheck.rowCount; }, 'visual switcher state'],
    ['guardCheck.guardAfterContinue=undefined', (d) => { delete d.guardCheck.guardAfterContinue; }, 'dirty switch guard continue'],
    ['discardSwitchCheck.guardOpen=true', (d) => { d.discardSwitchCheck.guardOpen = true; }, 'dirty switch discard'],
    ['switchCheck.cardCount=0', (d) => { d.switchCheck.cardCount = 0; }, 'switch to alpha'],
    ['cleanup.dirty=undefined', (d) => { delete d.cleanup.dirty; }, 'cleanup'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateAgendaSwitcherFailures(data).includes(expected), label);
  }
});

test('1.7 first-use-board: rejects live ports/traversal/conflicting modes, forwards env to loopbackJson, rejects null/0/[] geometry & missing 2px edge', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-first-use-board.mjs');

  assert.equal(mod.validateFirstUseBoardConfig(['--case', 'first-use'], {}).scenario, 'first-use');
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => mod.validateFirstUseBoardConfig(['--case', 'first-use'], { EGDESK_MARIONETTE_PORT: livePort }));
    assert.throws(() => mod.validateFirstUseBoardConfig(['--case', 'terminal-unknown'], {
      EGDESK_QA_STATE_FIXTURES: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_TOKEN: 'tok', EGDESK_QA_FIXTURE_PORT: livePort,
    }));
  }
  assert.throws(() => mod.validateFirstUseBoardConfig(['--case', 'first-use', '--profile', '/tmp/../etc'], {}));
  assert.throws(() => mod.validateFirstUseBoardConfig(['--case', 'terminal-real-exit'], {
    EGDESK_QA_STATE_FIXTURES: '1', EGDESK_QA_REAL_TERMINAL: '1', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_PORT: '49320',
  }));

  // Every loopbackJson call in first-use-board.mjs must forward explicit env
  const src = fs.readFileSync(new URL('./verify-firefox-mcp-first-use-board.mjs', import.meta.url), 'utf8');
  const calls = [...src.matchAll(/\bloopbackJson\(([^\n]+)/g)].map((m) => m[1]);
  assert.equal(calls.length, 4, `expected 4 loopbackJson calls, got ${calls.length}`);
  for (const call of calls) {
    assert.match(call, /\benv\b/, `loopbackJson call must pass explicit env: ${call}`);
  }

  // Geometry false-green negative controls
  const goodFocus = {
    cardId: 'card-1', focusedCardId: 'card-1',
    cardRect: { left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 },
    windowSize: { width: 1280, height: 800 },
    shellVisible: [false, false, false],
  };
  assert.equal(mod.isFirstUseFocused(goodFocus), true);
  assert.equal(mod.isFirstUseFocused({ ...goodFocus, windowSize: { width: 0, height: 0 }, cardRect: { left: 0, top: 0, right: 0, bottom: 0 } }), false);
  assert.equal(mod.isFirstUseFocused({ ...goodFocus, cardRect: { ...goodFocus.cardRect, left: null } }), false);
  assert.equal(mod.isFirstUseFocused({ ...goodFocus, shellVisible: [] }), false);

  const beforeZoom = { cardId: 'card-1', uri: 'about:blank', logicalWidth: 1280, logicalHeight: 800, fixedLogicalHeight: 800, cardWidth: 1280, zoom: 1 };
  const afterZoom = {
    mode: 'desk', canvasVisible: true, separateFirstUse: false, mandatoryDeskEntry: false,
    shellVisible: [true, true, true], zoom: 0.7,
    cardRect: { width: 900, height: 560 }, windowSize: { width: 1280, height: 800 },
    cardId: 'card-1', sameCardNode: true, sameBrowserObject: true, uri: 'about:blank',
    logicalWidth: 1280, logicalHeight: 800, fixedLogicalHeight: 800,
  };
  assert.equal(mod.isFirstUseZoomOutValid(beforeZoom, afterZoom), true);
  assert.equal(mod.isFirstUseZoomOutValid(beforeZoom, { ...afterZoom, zoom: null }), false, 'null zoom must not pass zoom < before.zoom');
  assert.equal(mod.isFirstUseZoomOutValid(beforeZoom, { ...afterZoom, cardRect: { width: 0, height: 560 } }), false, 'collapsed card width=0 must fail');
  assert.equal(mod.isFirstUseZoomOutValid(beforeZoom, { ...afterZoom, shellVisible: [] }), false, 'empty shellVisible must fail');

  assert.equal(mod.isFirstUseIdentityRetained(beforeZoom, afterZoom), true);
  assert.equal(mod.isFirstUseIdentityRetained({ ...beforeZoom, cardId: null }, { ...afterZoom, cardId: null }), false, 'null===null cardId must fail');
  assert.equal(mod.isFirstUseIdentityRetained({ ...beforeZoom, logicalWidth: undefined }, { ...afterZoom, logicalWidth: undefined }), false);

  assert.equal(mod.isBoardMarksValid({ active: true, current: '현재 Board', name: 'QA', directActions: 0, edge: '2px' }, 'QA'), true);
  assert.equal(mod.isBoardMarksValid({ active: true, current: '현재 Board', name: 'QA', directActions: 0, edge: '2.5px' }, 'QA'), true);
  assert.equal(mod.isBoardMarksValid({ active: true, current: '현재 Board', name: 'QA', directActions: 0, edge: '1px' }, 'QA'), false, 'inactive 1px edge must fail');
  assert.equal(mod.isBoardMarksValid({ active: true, current: '현재 Board', name: 'QA', directActions: 0, edge: null }, 'QA'), false, 'missing edge must fail');
});

test('1.8 minimap-drag: catches NaN/Infinity marker/zoom/spread bypasses, undefined===undefined board/free IDs, undefined cleanup booleans', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-minimap-drag.mjs');
  const passingDrag = () => ({
    dragged: true, panDelta: { x: 40, y: 20 }, markerCount: 2, dragClassCleared: true,
    zoomBoxResponds: true, dynamicSize: true,
    zoomOutSnapshot: { viewportBoxRect: { width: 120, height: 80 } },
    zoomInSnapshot: { viewportBoxRect: { width: 40, height: 30 } },
    spreadSnapshot: { dimensions: { mapWidth: 300, mapHeight: 160 }, spreadRatio: 1.5 },
  });
  assert.deepEqual(mod.evaluateMinimapDragFailures(passingDrag()), []);
  assert.ok(mod.evaluateMinimapDragFailures({ ...passingDrag(), markerCount: NaN }).includes('entity markers'));
  assert.ok(mod.evaluateMinimapDragFailures({ ...passingDrag(), markerCount: undefined }).includes('entity markers'));
  assert.ok(mod.evaluateMinimapDragFailures({ ...passingDrag(), zoomInSnapshot: { viewportBoxRect: { width: null, height: 30 } } }).includes('viewport box zoom response'));
  assert.ok(mod.evaluateMinimapDragFailures({ ...passingDrag(), spreadSnapshot: { dimensions: { mapWidth: Infinity, mapHeight: 160 }, spreadRatio: 1.5 } }).includes('dynamic sparsity sizing'));

  const passingBoard = () => ({
    projectionId: 'proj-1', freeId: 'free-1', regionName: '미니맵 확인 Board로 이동',
    byRegion: { stackOpened: false, cameraMoved: true, onScreen: true, selected: true },
    byName: { onScreen: true, selected: true },
    stackTitle: '이 위치의 2개', stackRows: ['board:proj-1', 'view:free-1'],
    stackClosedAfterPick: true, pickedView: true,
  });
  assert.deepEqual(mod.evaluateMinimapBoardFailures(passingBoard()), []);
  assert.ok(mod.evaluateMinimapBoardFailures({
    ...passingBoard(), projectionId: undefined, freeId: undefined, stackRows: ['board:undefined,view:undefined'],
  }).includes('overlap list'));
  assert.ok(mod.evaluateMinimapBoardFailures({
    ...passingBoard(), byRegion: { stackOpened: undefined, cameraMoved: true, onScreen: true, selected: true },
  }).includes('pressing the Board region goes to the Board'));

  assert.deepEqual(mod.evaluateCleanupFailures({ cardCount: 0, shapeCount: 0, minimapOpen: false, boardRegionLeft: false, dirty: false }), []);
  assert.ok(mod.evaluateCleanupFailures({ cardCount: 0, shapeCount: 0, minimapOpen: undefined, boardRegionLeft: false, dirty: false }).includes('minimapOpen'));
});

test('1.9 overlay: catches previously-total false-green (missing rail/dock, empty/corrupt cards) and rejects control-byte button label', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-overlay.mjs');
  assert.throws(() => mod.validateConfig(['\x00bad', '/tmp/ok.png'], {}));
  assert.throws(() => mod.validateConfig(['   ', '/tmp/ok.png'], {}));

  const good = {
    before: { hasRail: true, hasDock: true, cardCount: 0 },
    after: { cardCount: 1, cards: [{ id: 'c1', className: 'egd-canvas-card' }] },
  };
  assert.deepEqual(mod.evaluateOverlayFailures(good), []);
  assert.ok(mod.evaluateOverlayFailures({ before: { hasRail: false, hasDock: true, cardCount: 0 }, after: good.after }).includes('overlay rail/dock mounted'));
  assert.ok(mod.evaluateOverlayFailures({ before: good.before, after: { cardCount: 0, cards: [] } }).includes('dock button opened or preserved a canvas card'));
  assert.ok(mod.evaluateOverlayFailures({ before: good.before, after: { cardCount: NaN, cards: [] } }).includes('after cardCount'));
  assert.ok(mod.evaluateOverlayFailures({ before: good.before, after: { cardCount: 1, cards: [] } }).includes('after cards list'));
});

test('1.10 rail-search: catches NaN rowCount, null+1===1 card count, undefined===undefined IDs, undefined boolean flags', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-rail-search.mjs');
  const passing = () => ({
    setup: { panelOpen: true, rowCount: 3, results: [{ type: 'agenda' }] },
    agendaCheck: { hadAgenda: true, executed: true, activeTitle: 'Rail Alpha', uri: 'https://example.com/rail-alpha' },
    historyCheck: { hadHistory: true, executed: true, before: 1, after: 2, activeUri: 'https://example.com/rail-beta', panelOpen: false },
    cardCheck: { hadCard: true, executed: true, cardId: 'card-1', activeEntityId: 'card-1' },
    tabCheck: { prevented: true, cardId: 'card-2', activeEntityId: 'card-2', inputValue: '', panelOpen: false },
    webCheck: { prevented: true, before: 2, after: 3, activeUri: 'https://example.com/rail-new-card', panelOpen: false },
    threadCheck: { hadThread: true, executed: true, activeThreadId: 'thread-rail-design', hudOpen: true, hudApp: 'chat', hudView: 'conversation' },
    fileCheck: { hadFile: true, executed: true, activeUri: 'file:///repo/verify-firefox-mcp-rail-search.mjs', panelOpen: false },
    visualCheck: { panelOpen: true, rowCount: 3, activeCount: 1, overlapsHud: false },
    cleanup: { dirty: false, hasSavedState: false, cardCount: 0, panelOpen: false },
  });
  assert.deepEqual(mod.evaluateRailSearchFailures(passing()), []);

  const mutations = [
    ['setup.rowCount=NaN', (d) => { d.setup.rowCount = NaN; }, 'initial result panel'],
    ['historyCheck before=null after=1', (d) => { d.historyCheck.before = null; d.historyCheck.after = 1; }, 'history execution'],
    ['cardCheck undefined===undefined', (d) => { d.cardCheck.cardId = undefined; d.cardCheck.activeEntityId = undefined; }, 'card execution'],
    ['tabCheck null===null', (d) => { d.tabCheck.cardId = null; d.tabCheck.activeEntityId = null; }, 'tab focus existing'],
    ['webCheck before=null after=1', (d) => { d.webCheck.before = null; d.webCheck.after = 1; }, 'enter opens web card'],
    ['visualCheck.rowCount=undefined', (d) => { delete d.visualCheck.rowCount; }, 'visual panel state'],
    ['visualCheck.overlapsHud=undefined', (d) => { delete d.visualCheck.overlapsHud; }, 'visual panel state'],
    ['cleanup.panelOpen=undefined', (d) => { delete d.cleanup.panelOpen; }, 'cleanup'],
  ];
  for (const [label, mutate, expected] of mutations) {
    const data = passing();
    mutate(data);
    assert.ok(mod.evaluateRailSearchFailures(data).includes(expected), label);
  }
});

test('1.11 shapes: catches NaN/undefined/Infinity shape dims, Infinity pathPoints, Error: parseToolJson, preserves existing test contracts', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-shapes.mjs');
  const passing = () => ({
    activeTool: 'select', rootTool: 'select', shapeCount: 7,
    dragMoved: true, deleteSelectedWorked: true,
    labelEdit: { createdText: '로그인', editedText: '로그인 버튼' },
    roundTrip: { count: 4, same: true, pathPoints: 6, labelText: '로그인 버튼', restoredLabelText: '로그인 버튼' },
    types: ['rect', 'ellipse', 'line', 'arrow', 'path', 'highlight', 'label'],
    shapes: ['rect', 'ellipse', 'line', 'arrow', 'path', 'highlight', 'label'].map((type, i) => ({
      id: `s${i}`, type, width: 100, height: 50,
    })),
  });
  assert.equal(mod.evaluateShapesResult(passing()).ok, true);

  for (const badDim of [NaN, undefined, Infinity, -5, 0]) {
    const data = passing();
    data.shapes[0].width = badDim;
    const res = mod.evaluateShapesResult(data);
    assert.equal(res.ok, false, `width=${String(badDim)} must fail`);
    assert.equal(res.invalidSize.length, 1);
  }
  const infPath = passing();
  infPath.roundTrip.pathPoints = Infinity;
  assert.equal(mod.evaluateShapesResult(infPath).ok, false, 'Infinity pathPoints must fail');

  const src = fs.readFileSync(new URL('./verify-firefox-mcp-shapes.mjs', import.meta.url), 'utf8');
  assert.match(src, /^function prepareShapeDesk\(/m);
  assert.ok(src.includes('context: privilegedContext'));
});

test('1.12 sourceref: catches NaN/undefined/Infinity dirtyRevision, undefined===undefined IDs, and guarantees cleanup', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-sourceref.mjs');
  const passing = () => ({
    firstBrowserId: 'b1', secondBrowserId: 'b1', thirdBrowserId: 'b2',
    focusReusedBrowser: true, explicitNewCreatedBrowser: true, browserSameSourceCount: 2,
    settingsSingleton: true, settingsSameSourceCount: 1,
    terminalsDistinct: true, terminalCount: 2,
    dirty: true, dirtyRevision: 2, dirtyBadgeVisible: true,
  });
  assert.deepEqual(mod.evaluateSourceRefFailures(passing()), []);

  for (const badRev of [NaN, undefined, Infinity, 0]) {
    assert.ok(mod.evaluateSourceRefFailures({ ...passing(), dirtyRevision: badRev }).includes('agenda dirty'));
  }
  assert.ok(mod.evaluateSourceRefFailures({
    ...passing(), firstBrowserId: undefined, secondBrowserId: undefined,
  }).includes('focus-existing browser'));

  const src = fs.readFileSync(new URL('./verify-firefox-mcp-sourceref.mjs', import.meta.url), 'utf8');
  assert.match(src, /finally\s*\{\s*if\s*\(!cleanupRan\)/, 'sourceref must run terminal/card cleanup in finally');
});

test('1.13 terminal-status: rejects live ports/traversal/flag-as-value, handles null shell & undefined connected safely, writes result.json with wx/0600', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-terminal-status.mjs');

  assert.deepEqual(
    mod.parseTerminalStatusCli(['--profile', '/tmp/egdesk-chat-test-1', '--expect', 'connected', '--retry', '1']),
    { profile: '/tmp/egdesk-chat-test-1', expected: 'connected', retry: true },
  );
  assert.throws(() => mod.parseTerminalStatusCli(['--profile', '--expect', 'connected']));
  assert.throws(() => mod.parseTerminalStatusCli(['--profile', '/tmp/../etc', '--expect', 'connected']));
  assert.throws(() => mod.parseTerminalStatusCli(['--profile', '/tmp/a\0b', '--expect', 'connected']));
  assert.throws(() => mod.parseTerminalStatusCli(['--profile', '/tmp/p', '--expect', 'connected', '--retry', '2']));

  const validEnv = { EGDESK_QA_REAL_TURN: '0', EGDESK_QA_FIXTURE_TRANSPORT: '1', EGDESK_QA_FIXTURE_PORT: '49325', EGDESK_MARIONETTE_PORT: '2829' };
  assert.equal(mod.assertTerminalStatusEnvironment(validEnv).port, 49325);
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => mod.assertTerminalStatusEnvironment({ ...validEnv, EGDESK_MARIONETTE_PORT: livePort }));
    assert.throws(() => mod.assertTerminalStatusEnvironment({ ...validEnv, EGDESK_QA_FIXTURE_PORT: livePort }));
  }

  // Must not throw TypeError on null shell and must not pass !undefined for failed/disconnected
  assert.equal(mod.matchesTerminalStatus({ count: 1, connected: true, sessionLabel: 'zsh', header: 'zsh', shell: null }, 'connected'), false);
  assert.equal(mod.matchesTerminalStatus({ count: 1, connected: undefined, header: '연결 실패', shell: '연결 실패' }, 'failed'), false);
  assert.equal(mod.matchesTerminalStatus({ count: 1, connected: undefined, header: '연결 끊김' }, 'disconnected'), false);
  assert.equal(mod.matchesTerminalStatus({ count: 1, connected: false, header: '연결 실패', shell: '연결 실패' }, 'failed'), true);
  assert.equal(mod.matchesTerminalStatus({ count: 1, connected: true, sessionLabel: 'zsh', header: 'zsh', shell: 'zsh · 80x24' }, 'connected'), true);

  assert.equal(mod.retryTerminalStatusObserved({ transitions: ['연결 중'], events: [{ type: 'terminal-ready', sourceIsNull: false, origin: 'chrome://userchrome', keyMatches: true }] }, { expected: 'connected', retry: true }), false);
  assert.equal(mod.retryTerminalStatusObserved({ transitions: ['연결 중'], events: [{ type: 'terminal-ready', sourceIsNull: true, origin: 'chrome://userchrome', keyMatches: true }] }, { expected: 'connected', retry: true }), true);

  const src = fs.readFileSync(new URL('./verify-firefox-mcp-terminal-status.mjs', import.meta.url), 'utf8');
  assert.match(src, /flag:\s*'wx',\s*mode:\s*0o600/, 'result.json must be written with wx + 0600');
});

test('1.14 terminal: catches undefined connectedAfterKill, dirtyAfterCleanup=true/undefined, NaN asciiCount, and enforces try/finally PTY kill', async () => {
  const mod = await safeImportVerifier('verify-firefox-mcp-terminal.mjs');
  const passing = () => ({
    ptyId: 'pty-1', iframeSrc: 'chrome://userchrome/content/terminal.html',
    asciiCount: 1, hangulPresent: true, resizeOk: true, killOk: true,
    connectedAfterKill: false, dirtyAfterCleanup: false,
  });
  assert.deepEqual(mod.evaluateTerminalFailures(passing()), []);
  assert.ok(mod.evaluateTerminalFailures({ ...passing(), connectedAfterKill: undefined }).includes('kill disconnected state'));
  assert.ok(mod.evaluateTerminalFailures({ ...passing(), dirtyAfterCleanup: true }).includes('cleanup dirty state'));
  assert.ok(mod.evaluateTerminalFailures({ ...passing(), dirtyAfterCleanup: undefined }).includes('cleanup dirty state'));
  assert.ok(mod.evaluateTerminalFailures({ ...passing(), asciiCount: NaN }).some((f) => f.startsWith('ascii duplicate')));

  const src = fs.readFileSync(new URL('./verify-firefox-mcp-terminal.mjs', import.meta.url), 'utf8');
  assert.match(src, /finally\s*\{\s*if\s*\(!cleaned\)\s*await cleanupNow\(\);/, 'terminal script must guarantee PTY kill in finally');
});

test('1.15 viewport-layout: rejects live ports/traversal, null Math.abs(null)<=1 false-greens, Infinity/null drag metrics, prototype pollution & symlinked checkpoint', async (t) => {
  const mod = await safeImportVerifier('verify-firefox-mcp-viewport-layout.mjs');

  assert.equal(mod.validateViewportLayoutConfig(['--phase', 'before-drag'], {}).phase, 'before-drag');
  assert.throws(() => mod.validateViewportLayoutConfig(['--phase', 'bogus'], {}));
  for (const livePort of ['2828', '6000', '39218', '39219']) {
    assert.throws(() => mod.validateViewportLayoutConfig([], { EGDESK_MARIONETTE_PORT: livePort }));
  }
  assert.throws(() => mod.validateViewportLayoutConfig(['--profile', '/tmp/../etc'], {}));

  const goodInitial = {
    mode: 'desk', normalWindow: true, searchFocused: false,
    rect: { top: 0, left: 0, right: 1280, bottom: 44, width: 1280, height: 44 },
    viewport: { width: 1280, height: 800 },
    radius: { topLeft: '0px', topRight: '0px' },
    blank: { x: 900, y: 22, clearance: 40 },
    pan: { x: 0, y: 0 }, zoom: 1, windowPosition: { x: 100, y: 100 },
  };
  assert.equal(mod.isFlushTopbar(goodInitial), true);
  assert.equal(mod.isFlushTopbar({
    ...goodInitial, rect: { top: null, left: null, right: null, height: 44 }, viewport: { width: null, height: 800 },
  }), false, 'Math.abs(null)===0 must NOT pass flush topbar check');
  assert.equal(mod.hasSafeDragPoint({ blank: { x: 100, y: 20, clearance: Infinity } }), false);

  const goodFocused = { ...goodInitial, searchFocused: true };
  assert.equal(mod.isSearchFocusStable(goodInitial, goodFocused), true);
  assert.equal(mod.isSearchFocusStable({ ...goodInitial, pan: null }, { ...goodFocused, pan: null }), false, 'null pan must not pass');
  assert.equal(mod.isSearchFocusStable({ ...goodInitial, zoom: null }, { ...goodFocused, zoom: null }), false, 'null zoom must not pass');
  assert.equal(mod.isSearchFocusStable({ ...goodInitial, windowPosition: { x: null, y: null } }, { ...goodFocused, windowPosition: { x: null, y: null } }), false);

  const beforeCp = {
    kind: mod.CHECKPOINT_KIND, profile: '/tmp/p1', profileCssSha256: 'abc',
    windowPosition: { x: 100, y: 100 }, pan: { x: 0, y: 0 }, zoom: 1,
  };
  const movedInitial = { ...goodInitial, windowPosition: { x: 140, y: 100 } };
  assert.deepEqual(mod.isAfterDragValid(beforeCp, movedInitial, { expectedProfile: '/tmp/p1', expectedCssSha: 'abc' }), { identityOk: true, movementOk: true });
  assert.equal(mod.isAfterDragValid(
    { ...beforeCp, profileCssSha256: undefined }, movedInitial, { expectedProfile: '/tmp/p1', expectedCssSha: undefined },
  ).identityOk, false, 'undefined===undefined profileCssSha256 must fail');
  assert.equal(mod.isAfterDragValid(
    { ...beforeCp, pan: { x: null, y: null } }, { ...movedInitial, pan: { x: null, y: null } }, { expectedProfile: '/tmp/p1', expectedCssSha: 'abc' },
  ).movementOk, false, 'null pan must not pass drag movement check');
  assert.equal(mod.isAfterDragValid(
    beforeCp, { ...movedInitial, windowPosition: { x: Infinity, y: 100 } }, { expectedProfile: '/tmp/p1', expectedCssSha: 'abc' },
  ).movementOk, false, 'Infinity windowPosition must not pass drag movement check');

  // readTopbarCheckpoint rejects prototype pollution, symlinks, and root escapes
  const dir = makeTemp(t, 'egd-vp-cp-');
  const polluted = path.join(dir, 'polluted.json');
  fs.writeFileSync(polluted, '{"__proto__":{"polluted":true},"kind":"x"}\n', { mode: 0o600 });
  assert.throws(() => mod.readTopbarCheckpoint(polluted, dir), /forbidden key/i);

  const target = path.join(dir, 'real.json');
  fs.writeFileSync(target, '{"kind":"ok"}\n', { mode: 0o600 });
  const link = path.join(dir, 'link.json');
  fs.symlinkSync(target, link);
  assert.throws(() => mod.readTopbarCheckpoint(link, dir), /canonical|regular/i);

  const outsideDir = makeTemp(t, 'egd-vp-out-');
  const outsideFile = path.join(outsideDir, 'out.json');
  fs.writeFileSync(outsideFile, '{"kind":"ok"}\n', { mode: 0o600 });
  assert.throws(() => mod.readTopbarCheckpoint(outsideFile, dir), /escaped/i);
});

// ============================================================================
// PART 2 — FULL SANDBOXED INSTALLER / WRITE-USERJS / UNINSTALLER E2E DRY-RUN
// ============================================================================

function createLocalPinnedRepo(root, { extraUtilsFile = null } = {}) {
  const repoDir = path.join(root, 'mock-fxac-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  const emptyGitConfig = path.join(root, 'empty-gitconfig');
  fs.writeFileSync(emptyGitConfig, '');
  const gitEnv = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: emptyGitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => {
    const r = spawnSync('git', [
      '-c', 'user.name=sandbox-test',
      '-c', 'user.email=sandbox@example.invalid',
      '-c', 'commit.gpgsign=false',
      '-c', 'init.defaultBranch=main',
      ...args,
    ], { cwd: repoDir, encoding: 'utf8', env: gitEnv });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout.trim();
  };

  git('init', '-q');
  const sha256Map = {};
  for (const rel of FXAC_REL_FILES) {
    const dst = path.join(repoDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const body = `// pinned mock ${rel}\n`;
    fs.writeFileSync(dst, body);
    sha256Map[rel] = sha256(body);
  }
  if (extraUtilsFile) {
    fs.writeFileSync(path.join(repoDir, 'profile', 'chrome', 'utils', extraUtilsFile), '// stray\n');
  }
  git('add', '.');
  git('commit', '-qm', 'pinned-loader');
  const pinnedCommit = git('rev-parse', 'HEAD');

  // Add a later unpinned commit so we prove checkout lands on pinnedCommit, not HEAD
  fs.writeFileSync(path.join(repoDir, 'program', 'config.js'), '// UNPINNED LATER COMMIT - MUST NOT BE INSTALLED\n');
  git('commit', '-qam', 'later-unpinned');
  return { repoDir, repoUrl: pathToFileURL(repoDir).href, pinnedCommit, sha256Map };
}

function buildSandboxHarness(root, { osMode = 'Darwin', pinnedCommit = null, sha256Map = null } = {}) {
  const fakeAppRepo = path.join(root, 'egdesk-app');
  const fakeScripts = path.join(fakeAppRepo, 'scripts');
  const fakeOverlay = path.join(fakeAppRepo, 'overlay');
  fs.mkdirSync(fakeScripts, { recursive: true });
  fs.mkdirSync(path.join(fakeOverlay, 'JS'), { recursive: true });
  fs.mkdirSync(path.join(fakeOverlay, 'CSS'), { recursive: true });
  fs.mkdirSync(path.join(fakeOverlay, 'resources', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(fakeOverlay, 'JS', 'eg-desk-surface.uc.js'), '// sandbox overlay js\n');
  fs.writeFileSync(path.join(fakeOverlay, 'CSS', 'eg-desk-surface.uc.css'), '/* sandbox overlay css */\n');
  fs.writeFileSync(path.join(fakeOverlay, 'resources', 'EGDeskSandbox.sys.mjs'), 'export const ok = true;\n');
  fs.writeFileSync(path.join(fakeOverlay, 'resources', 'sub', 'meta.json'), '{"v":1}\n');

  const fakeHome = path.join(root, 'home');
  fs.mkdirSync(fakeHome, { recursive: true, mode: 0o700 });

  // Fake app install dir + fake profile dir strictly inside sandbox
  let appInstallDir;
  let profilesRoot;
  if (osMode === 'Darwin') {
    appInstallDir = path.join(fakeHome, 'Applications', 'Firefox.app', 'Contents', 'Resources');
    profilesRoot = path.join(fakeHome, 'Library', 'Application Support', 'Firefox', 'Profiles');
  } else {
    appInstallDir = path.join(root, 'linux-usr-lib-ff');
    profilesRoot = path.join(fakeHome, '.mozilla', 'firefox');
  }
  const profileDir = path.join(profilesRoot, 'abc123.default-release');
  fs.mkdirSync(appInstallDir, { recursive: true });
  fs.mkdirSync(path.join(profileDir, 'chrome', 'JS'), { recursive: true });
  fs.mkdirSync(path.join(profileDir, 'chrome', 'CSS'), { recursive: true });
  // Pre-existing unrelated files that installer/uninstaller must NEVER clobber or delete
  fs.writeFileSync(path.join(appInstallDir, 'unrelated.txt'), 'KEEP_APP_FILE\n');
  fs.writeFileSync(path.join(profileDir, 'prefs.js'), 'user_pref("existing.pref", 42);\n');
  fs.writeFileSync(path.join(profileDir, 'chrome', 'JS', 'user-custom.uc.js'), '// KEEP USER JS\n');
  fs.writeFileSync(path.join(profileDir, 'chrome', 'CSS', 'user-custom.uc.css'), '/* KEEP USER CSS */\n');

  const nonexistentSystemDir = path.join(root, 'nonexistent-system-app');
  const patchSystemPaths = (src) => {
    let out = src.replaceAll('"/Applications/Firefox.app/Contents/Resources"', `"${nonexistentSystemDir}"`);
    if (osMode === 'Linux') {
      out = out
        .replaceAll('/usr/lib/firefox', appInstallDir)
        .replaceAll('/opt/firefox', path.join(root, 'nonexistent-opt'))
        .replaceAll('/usr/lib64/firefox', path.join(root, 'nonexistent-lib64'));
    }
    return out;
  };

  let installSrc = patchSystemPaths(fs.readFileSync(path.join(HERE, 'install.sh'), 'utf8'));
  if (pinnedCommit && sha256Map) {
    installSrc = installSrc.replace(
      /^FXAC_COMMIT="[0-9a-f]{40}".*$/m,
      `FXAC_COMMIT="${pinnedCommit}"`,
    );
    const table = FXAC_REL_FILES.map((rel) => `${rel} ${sha256Map[rel]}`).join('\n');
    installSrc = installSrc.replace(
      /^FXAC_SHA256="\n[\s\S]*?\n"$/m,
      `FXAC_SHA256="\n${table}\n"`,
    );
  }
  const installCopy = path.join(fakeScripts, 'install.sh');
  writeExecutable(installCopy, installSrc);

  const uninstallSrc = patchSystemPaths(fs.readFileSync(path.join(HERE, 'uninstall.sh'), 'utf8'));
  const uninstallCopy = path.join(fakeScripts, 'uninstall.sh');
  writeExecutable(uninstallCopy, uninstallSrc);

  // Stub PATH tools so TARGET_HOME always resolves strictly to fakeHome inside sandbox
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  writeExecutable(path.join(bin, 'uname'), `#!/bin/sh\necho ${osMode}\n`);
  writeExecutable(path.join(bin, 'dscl'), `#!/bin/sh\nprintf 'NFSHomeDirectory: %s\\n' ${shQuote(fakeHome)}\n`);
  writeExecutable(path.join(bin, 'getent'), `#!/bin/sh\nprintf 'sandboxuser:x:1000:1000::%s:/bin/sh\\n' ${shQuote(fakeHome)}\n`);
  writeExecutable(path.join(bin, 'chown'), '#!/bin/sh\nexit 0\n');

  const baseEnv = {
    PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: fakeHome,
    TMPDIR: root,
    SUDO_USER: 'sandboxuser',
  };
  return { fakeHome, appInstallDir, profilesRoot, profileDir, installCopy, uninstallCopy, baseEnv };
}

test('2.1 unmodified install.sh --check-loader fails closed on local repo missing pinned commit without touching anything', POSIX, (t) => {
  const root = makeTemp(t, 'egd-e2e-check-');
  const repo = createLocalPinnedRepo(root);
  const res = spawnSync('/bin/bash', [path.join(HERE, 'install.sh'), '--check-loader'], {
    encoding: 'utf8',
    env: {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
      HOME: root,
      TMPDIR: root,
      EGDESK_FX_AUTOCONFIG_URL: repo.repoUrl,
    },
  });
  assert.notEqual(res.status, 0, '--check-loader must fail closed when pinned commit is absent');
  assert.match(res.stderr, /고정 커밋|찾을 수 없습니다|커밋/);
});

test('2.2 sandboxed install.sh fails closed on SHA-256 mismatch and stray utils file BEFORE touching fake app or profile', POSIX, (t) => {
  const root1 = makeTemp(t, 'egd-e2e-hashbad-');
  const repo1 = createLocalPinnedRepo(root1);
  const badShaMap = { ...repo1.sha256Map, 'program/config.js': '0'.repeat(64) };
  const sb1 = buildSandboxHarness(root1, { osMode: 'Darwin', pinnedCommit: repo1.pinnedCommit, sha256Map: badShaMap });
  const env1 = { ...sb1.baseEnv, EGDESK_FX_AUTOCONFIG_URL: repo1.repoUrl };

  const res1 = spawnSync('/bin/bash', [sb1.installCopy], { encoding: 'utf8', env: env1 });
  assert.notEqual(res1.status, 0, 'install.sh must fail closed on SHA-256 mismatch');
  assert.match(res1.stderr, /SHA-256/);
  assert.equal(fs.existsSync(path.join(sb1.appInstallDir, 'config.js')), false, 'app dir must stay untouched on hash mismatch');
  assert.equal(fs.existsSync(path.join(sb1.profileDir, 'chrome', 'utils')), false, 'profile must stay untouched on hash mismatch');
  assert.equal(fs.existsSync(path.join(sb1.profileDir, 'chrome', 'userChrome.css')), false);

  // Stray unexpected file inside profile/chrome/utils must also fail closed before touching app/profile
  const root2 = makeTemp(t, 'egd-e2e-stray-');
  const repo2 = createLocalPinnedRepo(root2, { extraUtilsFile: 'evil-extra.mjs' });
  const sb2 = buildSandboxHarness(root2, { osMode: 'Darwin', pinnedCommit: repo2.pinnedCommit, sha256Map: repo2.sha256Map });
  const env2 = { ...sb2.baseEnv, EGDESK_FX_AUTOCONFIG_URL: repo2.repoUrl };

  const res2 = spawnSync('/bin/bash', [sb2.installCopy], { encoding: 'utf8', env: env2 });
  assert.notEqual(res2.status, 0, 'install.sh must fail closed on stray utils file');
  assert.match(res2.stderr, /utils 폴더 구성/);
  assert.equal(fs.existsSync(path.join(sb2.appInstallDir, 'config.js')), false);
  assert.equal(fs.existsSync(path.join(sb2.profileDir, 'chrome', 'utils')), false);
});

test('2.3 sandboxed full E2E lifecycle: install.sh (macOS + Linux, idempotent) -> uninstall.sh preserves unrelated user files', POSIX, (t) => {
  for (const osMode of ['Darwin', 'Linux']) {
    const root = makeTemp(t, `egd-e2e-full-${osMode.toLowerCase()}-`);
    const repo = createLocalPinnedRepo(root);
    const sb = buildSandboxHarness(root, { osMode, pinnedCommit: repo.pinnedCommit, sha256Map: repo.sha256Map });
    const env = { ...sb.baseEnv, EGDESK_FX_AUTOCONFIG_URL: repo.repoUrl };

    // 1) Clean install from local git pinned commit
    const inst1 = spawnSync('/bin/bash', [sb.installCopy], { encoding: 'utf8', env });
    assert.equal(inst1.status, 0, `${osMode} install failed: stdout=${inst1.stdout} stderr=${inst1.stderr}`);
    assert.equal(fs.readFileSync(path.join(sb.appInstallDir, 'config.js'), 'utf8'), '// pinned mock program/config.js\n',
      'must install exact pinned commit bytes, never later HEAD');
    assert.equal(fs.readFileSync(path.join(sb.appInstallDir, 'defaults', 'pref', 'config-prefs.js'), 'utf8'),
      '// pinned mock program/defaults/pref/config-prefs.js\n');
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'utils', 'boot.sys.mjs')), true);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'JS', 'eg-desk-surface.uc.js')), true);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'CSS', 'eg-desk-surface.uc.css')), true);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'resources', 'EGDeskSandbox.sys.mjs')), true);
    const userChrome = fs.readFileSync(path.join(sb.profileDir, 'chrome', 'userChrome.css'), 'utf8');
    assert.match(userChrome, /@import url\("CSS\/eg-desk-surface\.uc\.css"\);/);

    // 2) Idempotent second install does not nest chrome/utils/utils
    const inst2 = spawnSync('/bin/bash', [sb.installCopy], { encoding: 'utf8', env });
    assert.equal(inst2.status, 0, `${osMode} second install failed: ${inst2.stderr}`);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'utils', 'utils')), false, 're-install must not nest utils/utils');

    // 3) Clean uninstall removes ONLY EG-Desk files and preserves unrelated files
    const uninst = spawnSync('/bin/bash', [sb.uninstallCopy], { encoding: 'utf8', env });
    assert.equal(uninst.status, 0, `${osMode} uninstall failed: ${uninst.stderr}`);
    assert.equal(fs.existsSync(path.join(sb.appInstallDir, 'config.js')), false);
    assert.equal(fs.existsSync(path.join(sb.appInstallDir, 'defaults', 'pref', 'config-prefs.js')), false);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'utils')), false);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'JS', 'eg-desk-surface.uc.js')), false);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'CSS', 'eg-desk-surface.uc.css')), false);
    assert.equal(fs.existsSync(path.join(sb.profileDir, 'chrome', 'userChrome.css')), false);

    // Unrelated user & app files survive untouched
    assert.equal(fs.readFileSync(path.join(sb.appInstallDir, 'unrelated.txt'), 'utf8'), 'KEEP_APP_FILE\n');
    assert.equal(fs.readFileSync(path.join(sb.profileDir, 'prefs.js'), 'utf8'), 'user_pref("existing.pref", 42);\n');
    assert.equal(fs.readFileSync(path.join(sb.profileDir, 'chrome', 'JS', 'user-custom.uc.js'), 'utf8'), '// KEEP USER JS\n');
    assert.equal(fs.readFileSync(path.join(sb.profileDir, 'chrome', 'CSS', 'user-custom.uc.css'), 'utf8'), '/* KEEP USER CSS */\n');
  }
});

test('2.4 write-userjs.sh E2E: preserves unrelated prefs, toggles automation <-> normal, rejects unmarked profiles & port collisions', POSIX, (t) => {
  const root = makeTemp(t, 'egd-e2e-ujs-');
  const nodePath = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
  const writer = path.join(HERE, 'write-userjs.sh');

  // 1) Unmarked alternate profile must be rejected before creating or editing user.js
  const unmarked = path.join(root, 'unmarked-profile');
  fs.mkdirSync(unmarked, { recursive: true, mode: 0o700 });
  const unmarkedEnv = { PATH: nodePath, HOME: root, EGDESK_FIREFOX_PROFILE: unmarked, EGDESK_FIREFOX_MODE: 'automation' };
  const badRes = spawnSync('/bin/bash', [writer], { encoding: 'utf8', env: unmarkedEnv });
  assert.notEqual(badRes.status, 0, 'unmarked alternate profile must be rejected');
  assert.match(badRes.stderr, /EGDESK_DEDICATED_FIREFOX_PROFILE_V1/);
  assert.equal(fs.existsSync(path.join(unmarked, 'user.js')), false, 'unmarked profile must not get a user.js');

  // 2) Dedicated marked profile: preserve unrelated user prefs across automation <-> normal toggles
  const dedicated = path.join(root, 'dedicated-profile');
  fs.mkdirSync(dedicated, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dedicated, '.egdesk-dedicated-firefox-profile'), 'EGDESK_DEDICATED_FIREFOX_PROFILE_V1\n', { mode: 0o600 });
  const userJs = path.join(dedicated, 'user.js');
  const unrelatedPref = 'user_pref("custom.user.keep", "한글설정유지");\nuser_pref("custom.user.count", 7);\n';
  fs.writeFileSync(userJs, unrelatedPref, { mode: 0o600 });

  const autoEnv = {
    PATH: nodePath, HOME: root, EGDESK_FIREFOX_PROFILE: dedicated, EGDESK_FIREFOX_MODE: 'automation',
    EGDESK_FIREFOX_MARIONETTE_PORT: '2829', EGDESK_FIREFOX_REMOTE_AGENT_PORT: '6001', EGDESK_BRIDGE_PORT: '49321',
  };
  const autoRes = spawnSync('/bin/bash', [writer], { encoding: 'utf8', env: autoEnv });
  assert.equal(autoRes.status, 0, autoRes.stderr);
  const autoText = fs.readFileSync(userJs, 'utf8');
  assert.match(autoText, /user_pref\("custom\.user\.keep", "한글설정유지"\);/);
  assert.match(autoText, /user_pref\("custom\.user\.count", 7\);/);
  assert.match(autoText, /user_pref\("marionette\.enabled", true\);/);
  assert.match(autoText, /user_pref\("marionette\.port", 2829\);/);
  assert.match(autoText, /user_pref\("devtools\.debugger\.remote-enabled", true\);/);
  assert.match(autoText, /user_pref\("devtools\.debugger\.remote-port", 6001\);/);
  assert.match(autoText, /user_pref\("devtools\.debugger\.prompt-connection", false\);/);
  assert.match(autoText, /user_pref\("egdesk\.bridge\.port", 49321\);/);

  // Toggle to normal mode
  const normEnv = { PATH: nodePath, HOME: root, EGDESK_FIREFOX_PROFILE: dedicated, EGDESK_FIREFOX_MODE: 'normal' };
  const normRes = spawnSync('/bin/bash', [writer], { encoding: 'utf8', env: normEnv });
  assert.equal(normRes.status, 0, normRes.stderr);
  const normText = fs.readFileSync(userJs, 'utf8');
  assert.match(normText, /user_pref\("custom\.user\.keep", "한글설정유지"\);/);
  assert.match(normText, /user_pref\("custom\.user\.count", 7\);/);
  assert.match(normText, /user_pref\("marionette\.enabled", false\);/);
  assert.match(normText, /user_pref\("devtools\.debugger\.remote-enabled", false\);/);
  assert.match(normText, /user_pref\("devtools\.debugger\.prompt-connection", true\);/);
  assert.doesNotMatch(normText, /egdesk\.bridge\.port/);
  assert.equal(normText.match(/EG-Desk remote automation/g)?.length, 1, 'marker must not duplicate across toggles');

  // Toggle back to automation mode
  const autoRes2 = spawnSync('/bin/bash', [writer], { encoding: 'utf8', env: autoEnv });
  assert.equal(autoRes2.status, 0, autoRes2.stderr);
  const autoText2 = fs.readFileSync(userJs, 'utf8');
  assert.match(autoText2, /user_pref\("marionette\.enabled", true\);/);
  assert.equal(autoText2.match(/EG-Desk remote automation/g)?.length, 1);
  assert.equal(autoText2.match(/"marionette\.port"/g)?.length, 1);

  // Colliding marionette & remote-agent ports must be rejected
  const collideEnv = {
    PATH: nodePath, HOME: root, EGDESK_FIREFOX_PROFILE: dedicated, EGDESK_FIREFOX_MODE: 'automation',
    EGDESK_FIREFOX_MARIONETTE_PORT: '2829', EGDESK_FIREFOX_REMOTE_AGENT_PORT: '2829',
  };
  const collideRes = spawnSync('/bin/bash', [writer], { encoding: 'utf8', env: collideEnv });
  assert.notEqual(collideRes.status, 0, 'identical automation ports must fail');
});

test('2.5 uninstall.sh E2E: refuses symlinked profile dir, symlinked chrome dir, and symlink inside chrome/utils BEFORE touching app config.js', POSIX, (t) => {
  // Case A: symlinked profile directory itself (previously silently skipped and exited 0!)
  const rootA = makeTemp(t, 'egd-e2e-symprof-');
  const sbA = buildSandboxHarness(rootA, { osMode: 'Darwin' });
  fs.writeFileSync(path.join(sbA.appInstallDir, 'config.js'), 'KEEP_BOOTSTRAP\n');
  fs.rmSync(sbA.profileDir, { recursive: true, force: true });
  const outsideProf = path.join(rootA, 'outside-profile');
  fs.mkdirSync(path.join(outsideProf, 'chrome', 'utils'), { recursive: true });
  fs.writeFileSync(path.join(outsideProf, 'chrome', 'utils', 'keep.txt'), 'KEEP_OUTSIDE\n');
  fs.symlinkSync(outsideProf, sbA.profileDir);

  const resA = spawnSync('/bin/bash', [sbA.uninstallCopy], { encoding: 'utf8', env: sbA.baseEnv });
  assert.notEqual(resA.status, 0, 'uninstall.sh must refuse symlinked profile directory (must not silently skip and exit 0)');
  assert.match(resA.stderr, /심볼릭 링크/, `expected symlink refusal stderr, got: ${resA.stderr}`);
  assert.equal(fs.readFileSync(path.join(sbA.appInstallDir, 'config.js'), 'utf8'), 'KEEP_BOOTSTRAP\n',
    'app config.js must not be deleted when refusing symlinked profile');
  assert.equal(fs.readFileSync(path.join(outsideProf, 'chrome', 'utils', 'keep.txt'), 'utf8'), 'KEEP_OUTSIDE\n');

  // Case B: symlinked chrome dir
  const rootB = makeTemp(t, 'egd-e2e-symchrome-');
  const sbB = buildSandboxHarness(rootB, { osMode: 'Darwin' });
  fs.writeFileSync(path.join(sbB.appInstallDir, 'config.js'), 'KEEP_BOOTSTRAP_B\n');
  fs.rmSync(path.join(sbB.profileDir, 'chrome'), { recursive: true, force: true });
  const outsideChrome = path.join(rootB, 'outside-chrome');
  fs.mkdirSync(path.join(outsideChrome, 'utils'), { recursive: true });
  fs.writeFileSync(path.join(outsideChrome, 'utils', 'keep.txt'), 'KEEP_CHROME\n');
  fs.symlinkSync(outsideChrome, path.join(sbB.profileDir, 'chrome'));

  const resB = spawnSync('/bin/bash', [sbB.uninstallCopy], { encoding: 'utf8', env: sbB.baseEnv });
  assert.notEqual(resB.status, 0, 'uninstall.sh must refuse symlinked chrome dir');
  assert.match(resB.stderr, /심볼릭 링크/, `expected symlink refusal stderr, got: ${resB.stderr}`);
  assert.equal(fs.readFileSync(path.join(sbB.appInstallDir, 'config.js'), 'utf8'), 'KEEP_BOOTSTRAP_B\n');
  assert.equal(fs.readFileSync(path.join(outsideChrome, 'utils', 'keep.txt'), 'utf8'), 'KEEP_CHROME\n');

  // Case C: symlink nested inside chrome/utils
  const rootC = makeTemp(t, 'egd-e2e-symutils-');
  const sbC = buildSandboxHarness(rootC, { osMode: 'Darwin' });
  fs.writeFileSync(path.join(sbC.appInstallDir, 'config.js'), 'KEEP_BOOTSTRAP_C\n');
  fs.mkdirSync(path.join(sbC.profileDir, 'chrome', 'utils'), { recursive: true });
  const outsideTarget = path.join(rootC, 'outside-target.txt');
  fs.writeFileSync(outsideTarget, 'KEEP_TARGET\n');
  fs.symlinkSync(outsideTarget, path.join(sbC.profileDir, 'chrome', 'utils', 'linked.mjs'));

  const resC = spawnSync('/bin/bash', [sbC.uninstallCopy], { encoding: 'utf8', env: sbC.baseEnv });
  assert.notEqual(resC.status, 0, 'uninstall.sh must refuse symlinks nested inside chrome/utils');
  assert.match(resC.stderr, /심볼릭 링크/, `expected symlink refusal stderr, got: ${resC.stderr}`);
  assert.equal(fs.readFileSync(path.join(sbC.appInstallDir, 'config.js'), 'utf8'), 'KEEP_BOOTSTRAP_C\n');
  assert.equal(fs.readFileSync(outsideTarget, 'utf8'), 'KEEP_TARGET\n');
});
