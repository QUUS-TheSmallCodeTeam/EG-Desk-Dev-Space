// D3 prep hygiene fix verification:
// 1. W9 (EGDESK_STATE_TOKEN_UNIFICATION): stateTokenLookObserver lastLook change guard
//    prevents redundant DOM lookups on unrelated <html> class mutations, and default-off
//    state performs zero DOM lookups/mutations across designVirtual toggles.
// 2. W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT): bridgeZoomTileAndRailCraftField delegates
//    activation through EGDeskZoomTileRailCraft.sys.mjs zoomTileAndRailCraftEnabled()
//    (single path, no duplicate inline === true check).
// 3. V9 hook scope + git show off-path byte-identity proof vs BASE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as ZoomTileRailCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '9e02f292cc1a6ca1c104b27a53ad62472642d637';
const CANDIDATE_COMMIT = '004aa2a614cc3e37c3308f2cbbab7482dac76f2d';

const readApp = (rel) => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

function extractSection(src, beginMark, endMark) {
  const b = src.indexOf(beginMark);
  assert.ok(b >= 0, `found ${beginMark}`);
  const e = src.indexOf(endMark, b);
  assert.ok(e > b, `found ${endMark}`);
  return src.slice(b, e + endMark.length);
}

function extractBridgeDesignVirtual(src) {
  const start = src.indexOf('  function bridgeDesignVirtualField(bridgeState) {');
  assert.ok(start > 0, 'found bridgeDesignVirtualField');
  const end = src.indexOf('\n  }\n', start);
  assert.ok(end > start, 'found end of bridgeDesignVirtualField');
  return src.slice(start, end + 4);
}

function makeTrackedElement(id, { classes = [] } = {}) {
  const classSet = new Set(classes);
  const attrs = new Map();
  const writes = [];
  const reads = [];
  return {
    id,
    attrs,
    writes,
    reads,
    classList: {
      contains(c) {
        reads.push(`class?${c}`);
        return classSet.has(c);
      },
      add(...list) {
        for (const c of list) {
          writes.push(`class+${c}`);
          classSet.add(c);
        }
      },
      remove(...list) {
        for (const c of list) {
          writes.push(`class-${c}`);
          classSet.delete(c);
        }
      },
      get value() { return [...classSet].join(' '); },
    },
    getAttribute(k) {
      reads.push(`attr?${k}`);
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      reads.push(`has?${k}`);
      return attrs.has(k);
    },
    setAttribute(k, v) {
      writes.push(`attr+${k}=${v}`);
      attrs.set(k, String(v));
    },
    removeAttribute(k) {
      writes.push(`attr-${k}`);
      attrs.delete(k);
    },
    resetCounters() {
      writes.length = 0;
      reads.length = 0;
    },
  };
}

function createW9Harness(surfaceSrc, { initialLookOn = true, switcherOpen = false } = {}) {
  const root = makeTrackedElement('root');
  const switcher = makeTrackedElement('switcher', { classes: ['egd-rail-switcher'] });
  const surfaceIds = [
    'egd-canvas-viewport',
    'egd-desk-rail',
    'egd-preset-bag',
    'egd-dock',
    'egd-zoom-indicator',
    'egd-agenda-switcher',
    'egd-desk-minimap',
  ];
  const byId = new Map(surfaceIds.map((id) => [id, makeTrackedElement(id)]));
  let lookOn = initialLookOn;
  let getElementByIdCalls = 0;
  let querySelectorCalls = 0;
  const observers = [];
  const unloadListeners = [];

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.disconnected = false;
      this.observed = [];
      observers.push(this);
    }
    observe(target, opts) {
      this.observed.push({ target, opts });
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) this.cb([]);
    }
  }

  const doc = {
    documentElement: root,
    getElementById(id) {
      getElementByIdCalls += 1;
      return byId.get(id) || null;
    },
    querySelector(sel) {
      querySelectorCalls += 1;
      return sel === '.egd-rail-switcher' ? switcher : null;
    },
  };
  const win = {
    MutationObserver: FakeMutationObserver,
    addEventListener(type, fn) {
      if (type === 'unload') unloadListeners.push(fn);
    },
  };
  const state = {
    agenda: { switcherOpen },
    codex: {},
  };
  const designVirtualWatch = {
    isOn: () => lookOn,
    setCapability(val) {
      if (val === true) lookOn = true;
      else if (val === false) lookOn = false;
    },
  };

  const w9Block = extractSection(
    surfaceSrc,
    '  // EGD-DESIGN-V9-STATETOKEN-JS-BEGIN',
    '  // EGD-DESIGN-V9-STATETOKEN-JS-END',
  );
  const bridgeDvFn = extractBridgeDesignVirtual(surfaceSrc);

  const compiled = compileFunction(`
    ${w9Block}
    ${bridgeDvFn}
    return {
      STATE_TOKEN_ROOT_CLASS,
      STATE_TOKEN_ROOT_ATTR,
      STATE_TOKEN_SURFACE_IDS,
      stateTokenUnificationEnabled,
      stateTokenUnificationOn,
      stateTokenSyncSurfaceAttrs,
      stateTokenSyncSwitcherExpanded,
      syncStateTokenUnificationActive,
      bridgeStateTokenUnificationField,
      bridgeDesignVirtualField,
    };
  `, [
    'document', 'window', 'MutationObserver', 'state', 'designVirtualWatch',
    'syncAllDeskWindowBoardMetadata',
  ]);

  const api = compiled(doc, win, FakeMutationObserver, state, designVirtualWatch, () => {});

  const resetDomCounters = () => {
    getElementByIdCalls = 0;
    querySelectorCalls = 0;
    root.resetCounters();
    switcher.resetCounters();
    for (const el of byId.values()) el.resetCounters();
  };

  const totalWrites = () => (
    root.writes.length
    + switcher.writes.length
    + [...byId.values()].reduce((acc, el) => acc + el.writes.length, 0)
  );

  return {
    api,
    root,
    switcher,
    byId,
    state,
    observers,
    unloadListeners,
    resetDomCounters,
    totalWrites,
    get getElementByIdCalls() { return getElementByIdCalls; },
    get querySelectorCalls() { return querySelectorCalls; },
    setLookOn(next) { lookOn = Boolean(next); },
    fireUnload() { for (const fn of unloadListeners.splice(0)) fn(); },
  };
}

function createW15Harness(surfaceSrc, { initialLookOn = true, modOverride = ZoomTileRailCraft, importImpl = null } = {}) {
  const root = makeTrackedElement('root');
  let lookOn = initialLookOn;
  let refreshCalls = 0;
  let renderMemoCalls = 0;
  const observers = [];
  const winListeners = new Map();

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }

  const doc = {
    documentElement: root,
    getElementById: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    MutationObserver: FakeMutationObserver,
    addEventListener(t, fn) {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener(t, fn) {
      const list = winListeners.get(t);
      if (list) winListeners.set(t, list.filter((x) => x !== fn));
    },
  };
  const state = {
    codex: { connected: true, chatProtocol: { runs: {} }, threads: [] },
    refreshSemanticProjections() { refreshCalls += 1; },
  };
  const designVirtualWatch = {
    isOn: () => lookOn,
    setCapability(val) {
      if (val === true) lookOn = true;
      else if (val === false) lookOn = false;
    },
  };

  const w15Block = extractSection(
    surfaceSrc,
    '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN',
    '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-END',
  );
  const bridgeDvFn = extractBridgeDesignVirtual(surfaceSrc);

  const compiled = compileFunction(`
    ${w15Block}
    ${bridgeDvFn}
    return {
      bridgeZoomTileAndRailCraftField,
      bridgeDesignVirtualField,
      zoomTileAndRailCraftOn,
      syncZoomTileAndRailCraftActive,
    };
  `, [
    'document', 'window', 'state', 'designVirtualWatch', 'ZoomTileRailCraft',
    'memoCards', 'renderMemoCard', 'syncAllDeskWindowBoardMetadata',
    'ChromeUtils', 'TAG', 'console',
  ]);

  const warnings = [];
  const api = compiled(
    doc,
    win,
    state,
    designVirtualWatch,
    modOverride,
    () => [],
    () => { renderMemoCalls += 1; },
    () => {},
    { importESModule: importImpl || (() => modOverride) },
    '[W15-d3-prep]',
    { warn: (...args) => warnings.push(args) },
  );

  return {
    api,
    root,
    state,
    observers,
    warnings,
    get refreshCalls() { return refreshCalls; },
    get renderMemoCalls() { return renderMemoCalls; },
    unloadCount: () => (winListeners.get('unload') || []).length,
  };
}

// =========================================================================
// 1. W9 ON: unrelated <html> class mutations cause zero redundant DOM lookups
// =========================================================================

test('W9 ON: stateTokenLookObserver lastLook guard skips syncStateTokenUnificationActive on unrelated <html> class mutations', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createW9Harness(surfaceSrc, { initialLookOn: true, switcherOpen: false });

  // Initial activation tags root, 7 surface IDs, and switcher aria-expanded
  const field = h.api.bridgeStateTokenUnificationField({ capabilities: { stateTokenUnification: true } });
  Object.assign(h.state.codex, field);
  assert.deepEqual(field, { stateTokenUnificationUi: true });
  assert.equal(h.api.stateTokenUnificationOn(), true);
  assert.equal(h.observers.length, 1);
  assert.equal(h.observers[0].disconnected, false);
  assert.equal(h.root.classList.contains('egd-state-token-unification'), true);
  assert.equal(h.getElementByIdCalls, 7, 'initial activation touches all 7 surface IDs');
  assert.equal(h.querySelectorCalls, 1, 'initial activation checks .egd-rail-switcher');

  // Reset counters and simulate D1(W1/W3/W5) & W14 mutating unrelated classes on <html>
  h.resetDomCounters();
  for (const cls of [
    'egd-desk-reveal-transition',
    'egd-desk-object-physics',
    'egd-ambient-desk-chrome',
    'egd-focus-view-quiet-chrome',
    'egd-zoom-tile-rail-craft',
  ]) {
    h.root.classList.add(cls);
    h.observers[0].trigger();
    h.root.classList.remove(cls);
    h.observers[0].trigger();
  }
  assert.equal(h.getElementByIdCalls, 0, '0 redundant getElementById calls when designVirtual look is unchanged');
  assert.equal(h.querySelectorCalls, 0, '0 redundant querySelector calls when designVirtual look is unchanged');

  // Direct pref flip (look true -> false) triggers real sync via observer
  h.setLookOn(false);
  h.observers[0].trigger();
  assert.equal(h.root.classList.contains('egd-state-token-unification'), false);
  assert.equal(h.root.getAttribute('data-egd-state-token-unification'), null);
  assert.equal(h.switcher.hasAttribute('aria-expanded'), false);
  for (const el of h.byId.values()) {
    assert.equal(el.hasAttribute('data-egd-state-token-unification'), false, `${el.id} cleaned on look OFF`);
  }

  // Subsequent unrelated class mutations while look stays false do zero lookups
  h.resetDomCounters();
  h.root.classList.add('egd-focus-view-quiet-chrome');
  h.observers[0].trigger();
  h.root.classList.remove('egd-focus-view-quiet-chrome');
  h.observers[0].trigger();
  assert.equal(h.getElementByIdCalls, 0, '0 lookups on unrelated class mutations while look stays false');
  assert.equal(h.querySelectorCalls, 0, '0 switcher lookups while look stays false');

  // Direct pref flip back ON (false -> true) re-activates via observer
  h.setLookOn(true);
  h.observers[0].trigger();
  assert.equal(h.root.classList.contains('egd-state-token-unification'), true);
  assert.equal(h.root.getAttribute('data-egd-state-token-unification'), '1');

  // bridgeDesignVirtualField toggling look OFF updates lastLook so the subsequent observer microtask is a no-op
  h.resetDomCounters();
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
  const lookupsAfterBridge = h.getElementByIdCalls;
  const switcherAfterBridge = h.querySelectorCalls;
  assert.equal(lookupsAfterBridge, 7, 'bridgeDesignVirtualField synced cleanup once');
  h.observers[0].trigger();
  assert.equal(h.getElementByIdCalls, lookupsAfterBridge, 'microtask observer does not repeat cleanup');
  assert.equal(h.querySelectorCalls, switcherAfterBridge, 'microtask observer does not repeat switcher lookup');

  // Unload while cap=on, designVirtual=off still disconnects observer cleanly
  h.fireUnload();
  assert.equal(h.observers[0].disconnected, true, 'unload disconnects observer even when designVirtual=off');
});

// =========================================================================
// 2. W9 OFF: toggling designVirtual performs zero DOM lookups and zero writes
// =========================================================================

test('W9 OFF: toggling designVirtual ON and OFF causes zero W9 DOM lookups, reads, or mutations', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createW9Harness(surfaceSrc, { initialLookOn: false });

  // Steady-state bridge poll with W9 off
  assert.deepEqual(h.api.bridgeStateTokenUnificationField({ capabilities: {} }), {});
  assert.equal(h.observers.length, 0, 'no MutationObserver created while W9 is off');
  assert.equal(h.unloadListeners.length, 0, 'no unload listener bound while W9 is off');

  // Toggle designVirtual ON -> OFF -> ON -> OFF through bridgeDesignVirtualField
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });

  // Direct switcher hooks while W9 is off
  h.api.stateTokenSyncSwitcherExpanded(true);
  h.api.stateTokenSyncSwitcherExpanded(false);

  assert.equal(h.getElementByIdCalls, 0, '0 getElementById calls while W9 never enabled');
  assert.equal(h.querySelectorCalls, 0, '0 querySelector calls while W9 never enabled');
  assert.equal(h.root.reads.length, 0, '0 root class/attr reads while W9 never enabled');
  assert.equal(h.totalWrites(), 0, '0 DOM mutations while W9 is off');
  assert.equal(h.observers.length, 0, 'still 0 MutationObservers');
});

// =========================================================================
// 3. W15 unified activation check via EGDeskZoomTileRailCraft.sys.mjs helper
// =========================================================================

test('W15 activation delegates through EGDeskZoomTileRailCraft.sys.mjs zoomTileAndRailCraftEnabled() single path', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');

  // Static check: no duplicate inline capabilities?.zoomTileAndRailCraft === true in eg-desk-surface.uc.js
  assert.doesNotMatch(
    surfaceSrc,
    /capabilities\?\.\s*zoomTileAndRailCraft\s*===\s*true/,
    'no duplicate inline capabilities?.zoomTileAndRailCraft === true check in eg-desk-surface.uc.js',
  );
  const w15Block = extractSection(
    surfaceSrc,
    '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN',
    '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-END',
  );
  assert.match(w15Block, /mod\.zoomTileAndRailCraftEnabled\(bridgeState\)\s*===\s*true/);
  assert.match(w15Block, /const on = zoomTileAndRailCraftEnabled\(bridgeState\);/);

  // Runtime spy proves every bridgeZoomTileAndRailCraftField call goes through module helper
  const calls = [];
  const spyMod = {
    ...ZoomTileRailCraft,
    zoomTileAndRailCraftEnabled(bridgeState) {
      calls.push(bridgeState);
      return ZoomTileRailCraft.zoomTileAndRailCraftEnabled(bridgeState);
    },
  };
  const h = createW15Harness(surfaceSrc, { initialLookOn: true, modOverride: spyMod });

  const offInputs = [
    null,
    undefined,
    {},
    { capabilities: {} },
    { capabilities: { zoomTileAndRailCraft: false } },
    { capabilities: { zoomTileAndRailCraft: 'on' } },
    { capabilities: { zoomTileAndRailCraft: 1 } },
  ];
  for (const input of offInputs) {
    assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField(input), {});
    assert.equal(h.api.zoomTileAndRailCraftOn(), false);
  }
  // Main-v-17..19 review fix (M1): while off and the module not yet loaded, the chrome:// module is not imported, so the helper is not consulted.
  assert.equal(calls.length, 0, 'OFF calls with the module never loaded do not import or consult the module helper');
  assert.equal(h.root.writes.length, 0, 'zero root mutations when OFF');
  assert.equal(h.observers.length, 0, 'zero observers when OFF');

  // Enable W15 -> helper returns true
  const onPayload = { capabilities: { zoomTileAndRailCraft: true } };
  const onField = h.api.bridgeZoomTileAndRailCraftField(onPayload);
  Object.assign(h.state.codex, onField);
  assert.deepEqual(onField, { zoomTileAndRailCraftUi: true });
  assert.equal(h.api.zoomTileAndRailCraftOn(), true);
  assert.equal(h.root.classList.contains('egd-zoom-tile-rail-craft'), true);
  assert.equal(calls.length, 1);
  assert.strictEqual(calls.at(-1), onPayload);

  // Disable W15 -> writes explicit false because zoomTileAndRailCraftUi was previously set
  const offAfterOn = h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
  assert.deepEqual(offAfterOn, { zoomTileAndRailCraftUi: false });
  assert.equal(h.api.zoomTileAndRailCraftOn(), false);
  assert.equal(h.root.classList.contains('egd-zoom-tile-rail-craft'), false);
  assert.equal(calls.length, 2, 'disable after enable consults the already loaded module once more');

  // Fail-closed when module import throws: stays OFF even if capability is true
  const hBroken = createW15Harness(surfaceSrc, {
    initialLookOn: true,
    modOverride: null,
    importImpl: () => { throw new Error('import unavailable'); },
  });
  assert.deepEqual(hBroken.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } }), {});
  assert.equal(hBroken.api.zoomTileAndRailCraftOn(), false);
  assert.equal(hBroken.root.writes.length, 0);
  assert.ok(hBroken.warnings.length >= 1);
});

// =========================================================================
// 4. V9 hook scope + git show off-path byte-identity proof (BASE vs CANDIDATE)
// =========================================================================

test('V9 hook scope and pinned onCodexChange first line remain clean', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(surfaceSrc).problems, []);
  assert.match(surfaceSrc, /const onCodexChange = \(\) => \{\s*\n\s*refreshDecisionOnTurnEnd\(\);/);
});

test('D3 prep off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  if (!baseJs.ok) return t.skip(baseJs.reason);
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  if (!candJs.ok) return t.skip(candJs.reason);

  // 1. Only eg-desk-surface.uc.js changed outside scripts/
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter((f) => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ]);

  // 2. CSS, bridge, BRIDGE_COMPOSITION, and W15 module are 100% byte-identical to BASE_COMMIT
  for (const untouched of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    const b = gitShow(BASE_COMMIT, untouched);
    const c = gitShow(CANDIDATE_COMMIT, untouched);
    assert.ok(b.ok && c.ok);
    assert.equal(c.out, b.out, `${untouched} is 100% byte-identical to BASE_COMMIT`);
  }

  // 3. eg-desk-surface.uc.js outside W9 and W15 default-off V9 sections is 100% byte-identical to BASE_COMMIT
  const stripW9W15 = (src) => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-STATETOKEN-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-STATETOKEN-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-END/, '');
  assert.equal(
    stripW9W15(candJs.out),
    stripW9W15(baseJs.out),
    'eg-desk-surface.uc.js outside W9/W15 default-off sections is byte-identical to BASE_COMMIT',
  );

  // 4. V9 hook scope invariant holds on CANDIDATE_COMMIT
  assert.deepEqual(scopeProblems(candJs.out).problems, []);

  // 5. Runtime flag-OFF execution on materialized CANDIDATE_COMMIT vs BASE_COMMIT matches byte-for-byte
  const runOff = (src) => {
    const w9 = createW9Harness(src, { initialLookOn: true });
    const f9 = w9.api.bridgeStateTokenUnificationField({ capabilities: {} });
    w9.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
    w9.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });
    w9.api.stateTokenSyncSwitcherExpanded(true);

    const w15 = createW15Harness(src, { initialLookOn: true });
    const f15 = w15.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
    w15.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
    w15.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });

    return JSON.stringify({
      f9,
      f15,
      w9On: w9.api.stateTokenUnificationOn(),
      w9Writes: w9.totalWrites(),
      w9Observers: w9.observers.length,
      w9Unloads: w9.unloadListeners.length,
      w9RootClasses: w9.root.classList.value,
      w15On: w15.api.zoomTileAndRailCraftOn(),
      w15Writes: w15.root.writes.length,
      w15Observers: w15.observers.length,
      w15Unloads: w15.unloadCount(),
      w15Refresh: w15.refreshCalls,
      w15RenderMemo: w15.renderMemoCalls,
      w15RootClasses: w15.root.classList.value,
    });
  };
  assert.equal(runOff(candJs.out), runOff(baseJs.out), 'runtime flag-OFF state matches BASE_COMMIT byte-for-byte');
});
