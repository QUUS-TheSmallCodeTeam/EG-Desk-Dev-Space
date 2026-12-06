// W10 (EGDESK_CANVAS_ANSWER_BRIEFING) / W11 (EGDESK_UNIFIED_DEBUG_DRAWER) off-path isolation fix:
// 1. With the flag never enabled, init (bridge field reads) and designVirtual OFF->ON->OFF transitions run
//    ZERO DOM lookups/writes, MutationObserver constructions, timers and listener registrations
//    (spy document/window; the same sequence is shown to be non-zero on the base commit, so the test detects the defect).
// 2. W7 (EGDESK_ONTOLOGY_WORLD_LOOP) already carries its off-path guard on the base commit; pinned here as zero-call too.
// 3. Enabled behavior and the on->off cleanup are preserved (candidate trace == base trace; cleanup effects asserted).
// 4. V9 hook scope + git show based off-path identity vs BASE_COMMIT (no HEAD / branch names).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'a8ec4935aaaa8a5a4373f0cb15cfcb84a85f4787';
const CANDIDATE_COMMIT = '9ad9dd8a2ade7c9e88fce0f4ed8d3729c589e764'; // implementation commit

const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const readApp = (rel) => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    return { ok: false, reason: String(err?.message || err).split('\n')[0] };
  }
}
function gitShow(commit, relFromApp) {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const res = safeGit(['show', `${commit}:${path.posix.join('apps/firefox-ui-demo', relFromApp)}`]);
  return res.ok ? { ok: true, out: res.out.replace(/\r\n/g, '\n') } : res;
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

// ---------------------------------------------------------------------------
// Spy DOM: every lookup/write/listener/timer/observer is recorded by name.
// ---------------------------------------------------------------------------
function createSpyEnv(src, { lookOn = false } = {}) {
  const log = [];
  const rec = (name) => log.push(name);
  let look = lookOn;
  const observers = [];
  const winListeners = [];
  const docListeners = [];
  const timers = [];

  function makeNode(tag, props = {}, children = []) {
    const attrs = new Map();
    const classes = new Set(String(props.class || '').split(/\s+/).filter(Boolean));
    const node = {
      tagName: String(tag).toUpperCase(),
      id: props.id || '',
      children: [],
      parentNode: null,
      dataset: {},
      style: {},
      isConnected: true,
      classList: {
        contains(c) { rec('classList.contains'); return classes.has(c); },
        add(...cs) { rec('classList.add'); for (const c of cs) classes.add(c); },
        remove(...cs) { rec('classList.remove'); for (const c of cs) classes.delete(c); },
      },
      hasClass: (c) => classes.has(c),
      get className() { return [...classes].join(' '); },
      attrs,
      setAttribute(k, v) { rec('setAttribute'); attrs.set(k, String(v)); if (k === 'id') node.id = String(v); },
      getAttribute(k) { rec('getAttribute'); return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { rec('hasAttribute'); return attrs.has(k); },
      removeAttribute(k) { rec('removeAttribute'); attrs.delete(k); },
      appendChild(child) { if (child && typeof child === 'object') child.parentNode = node; node.children.push(child); return child; },
      append(...cs) { for (const c of cs) node.appendChild(c); },
      insertBefore(child) { return node.appendChild(child); },
      remove() {
        rec('node.remove');
        if (node.parentNode) node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
        node.parentNode = null;
        node.isConnected = false;
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
    };
    for (const [k, v] of Object.entries(props)) {
      if (['id', 'class', 'onclick', 'onkeydown', 'data', 'style', 'title'].includes(k) || v == null || v === false) continue;
      attrs.set(k, v === true ? '' : String(v));
    }
    if (props.data) Object.assign(node.dataset, props.data);
    for (const ch of children.flat()) if (ch != null && ch !== false) node.appendChild(ch);
    return node;
  }
  const walk = (cur, pred, out = []) => {
    for (const ch of cur.children || []) {
      if (!ch || typeof ch !== 'object') continue;
      if (pred(ch)) out.push(ch);
      walk(ch, pred, out);
    }
    return out;
  };

  const root = makeNode('html');
  const railRight = makeNode('div', { class: 'egd-rail-right' });
  const rail = makeNode('div', { id: 'egd-desk-rail' }, [railRight]);
  root.appendChild(rail);

  const byClass = (sel) => (sel.startsWith('.') ? walk(root, (n) => n.hasClass?.(sel.slice(1))) : []);
  const document = {
    documentElement: root,
    getElementById(id) { rec('getElementById'); return walk(root, (n) => n.id === id)[0] || null; },
    querySelector(sel) {
      rec('querySelector');
      if (sel === '#egd-desk-rail .egd-rail-right') return railRight;
      return byClass(sel)[0] || null;
    },
    querySelectorAll(sel) { rec('querySelectorAll'); return byClass(sel); },
    addEventListener(type, fn, capture) { rec('document.addEventListener'); docListeners.push({ type, fn, capture }); },
    removeEventListener(type, fn) {
      rec('document.removeEventListener');
      const i = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) docListeners.splice(i, 1);
    },
  };

  class SpyMutationObserver {
    constructor(cb) { rec('MutationObserver'); this.cb = cb; this.active = false; observers.push(this); }
    observe() { rec('MutationObserver.observe'); this.active = true; }
    disconnect() { rec('MutationObserver.disconnect'); this.active = false; }
  }
  const win = {
    MutationObserver: SpyMutationObserver,
    addEventListener(type, fn, opts) { rec('window.addEventListener'); winListeners.push({ type, fn, opts }); },
    removeEventListener(type, fn) {
      rec('window.removeEventListener');
      const i = winListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) winListeners.splice(i, 1);
    },
    setTimeout(fn) { rec('setTimeout'); timers.push(fn); return timers.length; },
    requestAnimationFrame() { rec('requestAnimationFrame'); return 1; },
    cancelAnimationFrame() { rec('cancelAnimationFrame'); },
  };
  const state = { codex: {} };
  const designVirtualWatch = {
    isOn: () => look,
    setCapability(val) { if (val === true) look = true; else if (val === false) look = false; },
  };
  const ChromeUtils = {
    importESModule(url) {
      rec('ChromeUtils.importESModule');
      if (String(url).includes('EGDeskBriefingFlow')) return BriefingFlow;
      if (String(url).includes('EGDeskDebugInspector')) return Inspector;
      throw new Error(`unexpected module ${url}`);
    },
  };
  const el = (tag, props = {}, ...children) => makeNode(tag, props, children);

  const w7 = extractSection(src, '  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN', '  // EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END');
  const w10 = extractSection(src, '  // EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN', '  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END');
  const w11 = extractSection(src, '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN', '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END');
  const bridgeDv = extractBridgeDesignVirtual(src);

  const compiled = compileFunction(`
    ${w7}
    ${w10}
    ${w11}
    ${bridgeDv}
    return {
      bridgeDesignVirtualField,
      bridgeOntologyWorldLoopField, syncOntologyWorldLoopActive,
      bridgeCanvasAnswerBriefingField, syncCanvasAnswerBriefingActive, canvasAnswerBriefingTeardown,
      bridgeUnifiedDebugDrawerField, syncUnifiedDebugDrawerActive, unifiedDebugOnUnload,
      openUnifiedDebugDrawer, closeUnifiedDebugDrawer,
    };
  `, [
    'document', 'window', 'state', 'designVirtualWatch', 'ChromeUtils', 'TAG', 'console', 'el',
    'performance', 'prefersReducedMotion', 'syncAllDeskWindowBoardMetadata', 'resourceGadget',
    'recoveryStore', 'deskHistory', 'progressiveDisclosureOnSignal', 'spawnOntologyMapCard', 'openDeskRecoveryEntry',
  ]);
  const api = compiled(
    document, win, state, designVirtualWatch, ChromeUtils, '[w10-w11-offpath]', { warn() {}, log() {} }, el,
    { now: () => 1000 }, () => false, () => {}, { _getSnapshot: () => null },
    () => ({ list: () => [] }), { rows: [] }, () => {}, () => {}, () => {},
  );

  const counts = () => {
    const out = {};
    for (const name of log) out[name] = (out[name] || 0) + 1;
    return out;
  };
  return {
    api, state, root, railRight, document, el, observers, winListeners, docListeners, timers, log, counts,
    reset: () => { log.length = 0; },
    setLook: (v) => { look = Boolean(v); },
    mutationObserverFire: () => { for (const o of observers) if (o.active) o.cb([]); },
    // Mirrors the production bridge state merge.
    poll(caps) {
      const bridgeState = { capabilities: caps };
      const f = {
        ...api.bridgeOntologyWorldLoopField(bridgeState),
        ...api.bridgeCanvasAnswerBriefingField(bridgeState),
        ...api.bridgeUnifiedDebugDrawerField(bridgeState),
      };
      Object.assign(state.codex, f);
      api.bridgeDesignVirtualField(bridgeState);
      return f;
    },
    snapshot() {
      return {
        rootClass: root.className,
        rootAttrs: [...root.attrs.entries()].sort(),
        observers: observers.map((o) => o.active),
        winListeners: winListeners.map((l) => l.type).sort(),
        docListeners: docListeners.map((l) => l.type).sort(),
        timers: timers.length,
        railChildren: railRight.children.length,
        codex: { ...state.codex },
      };
    },
  };
}

// Init (first poll) and designVirtual OFF->ON->OFF->ON->OFF transitions with every W7/W10/W11 flag never enabled.
function runOffSequence(src, { lookOn }) {
  const h = createSpyEnv(src, { lookOn });
  h.reset();
  h.poll({}); // init: first state read, no flag capability, no designVirtual key
  h.poll({ designVirtual: true });
  h.poll({ designVirtual: false });
  h.poll({ designVirtual: true });
  h.poll({ designVirtual: false });
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: true } });
  h.api.bridgeDesignVirtualField({ capabilities: { designVirtual: false } });
  h.mutationObserverFire();
  return h;
}

// ---------------------------------------------------------------------------
// 1. flag OFF: zero calls on init and designVirtual transitions
// ---------------------------------------------------------------------------
for (const lookOn of [false, true]) {
  test(`W7/W10/W11 flag OFF (look starts ${lookOn ? 'on' : 'off'}): init and designVirtual OFF->ON->OFF run zero DOM/observer/timer/listener calls`, () => {
    const h = runOffSequence(readApp(JS_REL), { lookOn });
    assert.deepEqual(h.counts(), {}, `no spied call at all, got ${JSON.stringify(h.counts())}`);
    assert.equal(h.observers.length, 0, 'no MutationObserver');
    assert.equal(h.timers.length, 0, 'no setTimeout');
    assert.equal(h.winListeners.length + h.docListeners.length, 0, 'no listener');
    assert.equal(h.root.className, '', 'root class untouched');
    assert.equal(h.root.attrs.size, 0, 'root attributes untouched');
    assert.deepEqual(h.state.codex, {}, 'no state field is emitted while the flags are off');
  });
}

const PER_FLAG = [
  ['W7', 'bridgeOntologyWorldLoopField', 'syncOntologyWorldLoopActive'],
  ['W10', 'bridgeCanvasAnswerBriefingField', 'syncCanvasAnswerBriefingActive'],
  ['W11', 'bridgeUnifiedDebugDrawerField', 'syncUnifiedDebugDrawerActive'],
];
const CAP_SEQUENCE = [{}, { designVirtual: true }, { designVirtual: false }, { designVirtual: true }, { designVirtual: false }];

test('each flag in isolation: bridge field + sync*Active with the flag never on run zero calls (W7, W10, W11)', () => {
  const src = readApp(JS_REL);
  for (const [name, bridgeFn, syncFn] of PER_FLAG) {
    for (const lookOn of [false, true]) {
      const h = createSpyEnv(src, { lookOn });
      h.reset();
      for (const caps of CAP_SEQUENCE) {
        const b = { capabilities: caps };
        h.api.bridgeDesignVirtualField(b); // flips the look; its sync hooks must stay silent
        assert.deepEqual(h.api[bridgeFn](b), {}, `${name} emits no key while off`);
        assert.equal(h.api[syncFn](), false);
      }
      assert.deepEqual(h.counts(), {}, `${name} look=${lookOn}: ${JSON.stringify(h.counts())}`);
    }
  }
});

test('sensitivity: on BASE_COMMIT the same OFF sequence shows the W10/W11 defect and a clean W7 (the test would catch a regression)', (t) => {
  const base = gitShow(BASE_COMMIT, JS_REL);
  if (!base.ok) return t.skip(base.reason);
  const callsFor = (bridgeFn, syncFn) => {
    const h = createSpyEnv(base.out, { lookOn: true });
    h.reset();
    // direct sync calls: what init (first bridge read) and the designVirtual flip hook invoke
    for (let i = 0; i < 3; i += 1) { h.api[bridgeFn]({ capabilities: {} }); h.api[syncFn](); }
    return h.counts();
  };
  const c7 = callsFor('bridgeOntologyWorldLoopField', 'syncOntologyWorldLoopActive');
  const c10 = callsFor('bridgeCanvasAnswerBriefingField', 'syncCanvasAnswerBriefingActive');
  const c11 = callsFor('bridgeUnifiedDebugDrawerField', 'syncUnifiedDebugDrawerActive');
  assert.deepEqual(c7, {}, 'W7 off-path guard (ontologyWorldLoopWasActive) is already on BASE_COMMIT');
  assert.ok((c10.getElementById || 0) > 0 && (c10.querySelectorAll || 0) > 0, `W10 DOM lookups on base: ${JSON.stringify(c10)}`);
  assert.ok((c11.getElementById || 0) > 0 && (c11['classList.remove'] || 0) > 0, `W11 lookups + class write on base: ${JSON.stringify(c11)}`);
  const whole = runOffSequence(base.out, { lookOn: true }).counts();
  assert.ok(Object.keys(whole).length > 0, 'full init + OFF->ON->OFF sequence is non-zero on BASE_COMMIT');
});

// ---------------------------------------------------------------------------
// 2. Enabled behavior and on->off cleanup are preserved
// ---------------------------------------------------------------------------
function runOnSequence(src) {
  const h = createSpyEnv(src, { lookOn: true });
  h.reset();
  const on = { designVirtual: true, canvasAnswerBriefing: true, unifiedDebugDrawer: true, ontologyWorldLoop: true };
  const phases = {};
  h.poll(on);
  phases.enabled = h.snapshot();
  // W10 leftovers that the cleanup must remove: a briefing chip row and the on-site layer.
  const row = h.el('div', { class: 'egd-canvas-briefing-row' });
  const layer = h.el('div', { id: 'egd-briefing-onsite-layer' });
  h.root.appendChild(row);
  h.root.appendChild(layer);
  h.api.openUnifiedDebugDrawer?.();
  phases.opened = h.snapshot();
  // look pref flips off through the MutationObservers (class mutation on <html>)
  h.setLook(false);
  h.mutationObserverFire();
  phases.lookOff = h.snapshot();
  h.setLook(true);
  h.mutationObserverFire();
  phases.lookBackOn = h.snapshot();
  // capability off => full teardown
  h.poll({ designVirtual: true });
  phases.capOff = h.snapshot();
  return { h, phases, counts: h.counts(), rowRemoved: row.parentNode === null, layerRemoved: layer.parentNode === null };
}

test('flag ON behavior and on->off cleanup: candidate trace is identical to BASE_COMMIT (class, attributes, observers, listeners, rail trigger)', (t) => {
  const base = gitShow(BASE_COMMIT, JS_REL);
  const cand = readApp(JS_REL);
  const c = runOnSequence(cand);

  // Hard expectations on the candidate itself.
  assert.ok(c.phases.enabled.rootClass.includes('egd-canvas-answer-briefing'), 'W10 root class applied when active');
  assert.ok(c.phases.enabled.rootClass.includes('egd-unified-debug-drawer'), 'W11 root class applied when active');
  assert.ok(c.phases.enabled.rootAttrs.some(([k, v]) => k === 'data-egd-debug-drawer' && v === 'closed'), 'W11 drawer attr closed');
  assert.ok(c.phases.enabled.docListeners.includes('keydown'), 'W11 key listener bound');
  assert.ok(c.phases.enabled.observers.length >= 3 && c.phases.enabled.observers.every(Boolean), 'W7/W10/W11 look observers live');
  assert.equal(c.phases.enabled.railChildren, 1, 'W11 rail trigger mounted');
  assert.deepEqual(c.phases.enabled.codex, {
    ontologyWorldLoopUi: true, canvasAnswerBriefingUi: true, unifiedDebugDrawerUi: true,
  });
  assert.equal(c.rowRemoved && c.layerRemoved, true, 'W10 leftover chip row and on-site layer removed on the first cleanup');
  assert.ok(!c.phases.lookOff.rootClass.includes('egd-canvas-answer-briefing'), 'W10 class removed when the look goes off');
  assert.ok(!c.phases.lookOff.rootClass.includes('egd-unified-debug-drawer'), 'W11 class removed when the look goes off');
  assert.ok(!c.phases.lookOff.rootAttrs.some(([k]) => k === 'data-egd-debug-drawer'), 'W11 attr removed when the look goes off');
  assert.equal(c.phases.lookOff.docListeners.includes('keydown'), false, 'W11 key listener unbound');
  assert.equal(c.phases.lookOff.railChildren, 0, 'W11 rail trigger removed when the look goes off');
  assert.ok(c.phases.lookBackOn.rootClass.includes('egd-canvas-answer-briefing'), 're-activation after off works (W10)');
  assert.ok(c.phases.lookBackOn.rootClass.includes('egd-unified-debug-drawer'), 're-activation after off works (W11)');
  assert.equal(c.phases.lookBackOn.railChildren, 1, 're-activation re-mounts the W11 trigger');
  assert.ok(!c.phases.capOff.rootClass.includes('egd-canvas-answer-briefing'), 'capability off cleans W10');
  assert.ok(!c.phases.capOff.rootClass.includes('egd-unified-debug-drawer'), 'capability off cleans W11');
  assert.equal(c.phases.capOff.railChildren, 0, 'capability off removes the W11 trigger');
  assert.deepEqual(c.phases.capOff.codex, {
    ontologyWorldLoopUi: false, canvasAnswerBriefingUi: false, unifiedDebugDrawerUi: false,
  }, 'explicit false written once because the fields were previously set');

  if (!base.ok) return t.skip(base.reason);
  const b = runOnSequence(base.out);
  assert.deepEqual(c.phases, b.phases, 'every phase snapshot equals BASE_COMMIT');
  // W11 intentionally swaps an unconditional classList.remove for contains()+remove-when-present (no-op removals dropped),
  // and w-E3b High 16 adds conditional aria-controls on drawer open (+1 setAttribute) / close (+2 removeAttribute).
  const { 'classList.contains': cContains = 0, 'classList.remove': cRemove = 0, setAttribute: cSetAttr = 0, removeAttribute: cRemAttr = 0, ...cRest } = c.counts;
  const { 'classList.contains': bContains = 0, 'classList.remove': bRemove = 0, setAttribute: bSetAttr = 0, removeAttribute: bRemAttr = 0, ...bRest } = b.counts;
  assert.deepEqual(cRest, bRest, 'every other spied call count of the enabled->disabled sequence equals BASE_COMMIT');
  assert.equal(cSetAttr, bSetAttr + 1, `W11 High 16 conditional aria-controls on open adds 1 setAttribute (${bSetAttr}->${cSetAttr})`);
  assert.equal(cRemAttr, bRemAttr + 2, `W11 High 16 conditional aria-controls on close adds 2 removeAttribute (${bRemAttr}->${cRemAttr})`);
  assert.ok(cRemove < bRemove && cContains > bContains, `no-op class removals replaced by checks (remove ${bRemove}->${cRemove}, contains ${bContains}->${cContains})`);
});

test('after a full on->off cleanup the guard re-arms: further off syncs are no-ops, and the next activation still works', () => {
  const h = createSpyEnv(readApp(JS_REL), { lookOn: true });
  const on = { designVirtual: true, canvasAnswerBriefing: true, unifiedDebugDrawer: true };
  h.poll(on);
  h.poll({ designVirtual: true });
  h.reset();
  for (let i = 0; i < 3; i += 1) {
    h.api.syncCanvasAnswerBriefingActive();
    h.api.syncUnifiedDebugDrawerActive();
    h.poll({ designVirtual: true });
  }
  assert.deepEqual(h.counts(), {}, `idle after cleanup: ${JSON.stringify(h.counts())}`);
  h.poll(on);
  assert.ok(h.root.className.includes('egd-canvas-answer-briefing'));
  assert.ok(h.root.className.includes('egd-unified-debug-drawer'));
});

test('W11 unifiedDebugSyncRootState: class removal write only when the class is present', () => {
  const src = readApp(JS_REL);
  const block = extractSection(src, '  function unifiedDebugSyncRootState() {', '\n  }\n');
  assert.match(block, /if \(root\.classList\?\.contains\?\.\(UNIFIED_DEBUG_ROOT_CLASS\)\) root\.classList\.remove\(UNIFIED_DEBUG_ROOT_CLASS\);/);
  assert.doesNotMatch(block, /root\.classList\?\.remove\?\./);
});

// ---------------------------------------------------------------------------
// 3. Registration, V9 hook scope, git show based identity
// ---------------------------------------------------------------------------
test('no new flag: W7/W10/W11 stay registered in BRIDGE_COMPOSITION (helper byte-identical to BASE_COMMIT, see identity test)', () => {
  const all = JSON.stringify(BRIDGE_COMPOSITION);
  for (const flag of ['EGDESK_ONTOLOGY_WORLD_LOOP', 'EGDESK_CANVAS_ANSWER_BRIEFING', 'EGDESK_UNIFIED_DEBUG_DRAWER']) {
    assert.ok(all.includes(flag), `${flag} registered`);
  }
});

test('V9 hook scope and pinned onCodexChange first line remain clean; no new user-facing copy', () => {
  const surfaceSrc = readApp(JS_REL);
  assert.deepEqual(scopeProblems(surfaceSrc).problems, []);
  assert.match(surfaceSrc, /const onCodexChange = \(\) => \{\s*\n\s*refreshDecisionOnTurnEnd\(\);/);
});

// Exact inverse of the implementation edits: applying it to the candidate must give BASE_COMMIT back byte for byte.
const GUARD_EDITS = [
  ['  // Off-path isolation: true only after the briefing has been active at least once, so a never-enabled flag runs no DOM lookup or write.\n  let canvasAnswerBriefingEverActive = false;\n', ''],
  ['    if (!active && !canvasAnswerBriefingEverActive) return false;\n    if (active) canvasAnswerBriefingEverActive = true;\n', ''],
  ['      canvasAnswerBriefingSyncRootFlowAttr();\n      canvasAnswerBriefingEverActive = false;\n    }\n', '      canvasAnswerBriefingSyncRootFlowAttr();\n    }\n'],
  ['    if (on || canvasAnswerBriefingEverActive) syncCanvasAnswerBriefingActive();\n', '    syncCanvasAnswerBriefingActive();\n'],
  ['  // Off-path isolation: true only after the drawer has been active at least once, so a never-enabled flag runs no DOM lookup or write.\n  let unifiedDebugEverActive = false;\n', ''],
  ['      if (root.classList?.contains?.(UNIFIED_DEBUG_ROOT_CLASS)) root.classList.remove(UNIFIED_DEBUG_ROOT_CLASS);\n', '      root.classList?.remove?.(UNIFIED_DEBUG_ROOT_CLASS);\n'],
  ['    if (!unifiedDebugDrawerOn()) return null;\n    unifiedDebugEverActive = true;\n    const mod = unifiedDebugModule();\n    if (!mod?.UNIFIED_DEBUG_DRAWER_COPY) return null;\n    const C = mod.UNIFIED_DEBUG_DRAWER_COPY;\n    const host', '    if (!unifiedDebugDrawerOn()) return null;\n    const mod = unifiedDebugModule();\n    if (!mod?.UNIFIED_DEBUG_DRAWER_COPY) return null;\n    const C = mod.UNIFIED_DEBUG_DRAWER_COPY;\n    const host'],
  ['    if (!unifiedDebugDrawerOn()) return null;\n    unifiedDebugEverActive = true;\n    const mod = unifiedDebugModule();\n    if (!mod?.UNIFIED_DEBUG_DRAWER_COPY) return null;\n    const C = mod.UNIFIED_DEBUG_DRAWER_COPY;\n    const btn', '    if (!unifiedDebugDrawerOn()) return null;\n    const mod = unifiedDebugModule();\n    if (!mod?.UNIFIED_DEBUG_DRAWER_COPY) return null;\n    const C = mod.UNIFIED_DEBUG_DRAWER_COPY;\n    const btn'],
  ['    if (!active && !unifiedDebugEverActive && !unifiedDebugOpen && !unifiedDebugKeyBound && !unifiedDebugDrawerEl && !unifiedDebugOntologyBinding) return false;\n    if (active) {\n      unifiedDebugEverActive = true;\n', '    if (active) {\n'],
  ['      unifiedDebugOntologyBinding = null;\n      unifiedDebugEverActive = false;\n    }\n', '      unifiedDebugOntologyBinding = null;\n    }\n'],
];
function revertGuards(src) {
  let out = src;
  for (const [guarded, original] of GUARD_EDITS) {
    assert.equal(out.split(guarded).length - 1, 1, `guard edit present exactly once: ${guarded.slice(0, 70).replace(/\n/g, '⏎')}`);
    out = out.replace(guarded, () => original);
  }
  return out;
}

test('reverting guards restores the exact standalone and integrated surface files', (t) => {
  const base = gitShow(BASE_COMMIT, JS_REL);
  if (!base.ok) return t.skip(base.reason);
  const source = (ref) => {
    const result = gitShow(ref, JS_REL);
    assert.ok(result.ok, result.reason);
    return result.out;
  };
  assert.equal(revertGuards(source(CANDIDATE_COMMIT)), base.out);
  // Rebuild the independent W8/W14, review, and W17 changes without the guard branch.
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'w10-expected-'));
  try {
    const refs = ['33ae3b419176c20803263c401a5a28c13e02fc93', 'b4a3997aa9f0d78a9cf57769afb10e9d44cda35f',
      '7139f5d920c74bb0a7685afe093e6e7a900f89e0', 'dfac579ed247842ca3dc9db4a284ba160204de10'];
    const [expected, common, review, w17] = refs.map((ref) => {
      const file = path.join(dir, ref);
      fs.writeFileSync(file, source(ref));
      return file;
    });
    for (const incoming of [review, w17]) {
      const merge = safeGit(['merge-file', expected, common, incoming]);
      assert.ok(merge.ok, merge.reason);
    }
    assert.equal(revertGuards(source('32a370147b81abce3de47eff79611f4bb56fd8a5')), fs.readFileSync(expected, 'utf8'));
    const integrated = source('37c0c40838ffc220e5bb79919440cfe38c0ffaca');
    assert.equal(revertGuards(integrated), fs.readFileSync(expected, 'utf8'));
    // Replay subsequent independent changes onto the guard-free expected file.
    fs.writeFileSync(common, integrated);
    fs.writeFileSync(review, source('b33ae7c58c4e555587f6031044ec301c553566a6'));
    const later = safeGit(['merge-file', expected, common, review]);
    assert.ok(later.ok, later.reason);
    assert.equal(revertGuards(source('c8f854ca72c7e79c747a59bfd0798d0bdf3f9029')), fs.readFileSync(expected, 'utf8'));
    // Replay the independent combo changes onto the QA guard-free expectation.
    fs.writeFileSync(common, source('330d31701c627893a01f7da9cd669ca3a1054b90'));
    fs.writeFileSync(review, source('9b6b09e4ab4c61c3da842da804aa83fc3923d287'));
    const combo = safeGit(['merge-file', expected, common, review]);
    assert.ok(combo.ok, combo.reason);
    assert.equal(revertGuards(source('e3162c70ee9e895771db5efe70547ba84b168635')), fs.readFileSync(expected, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('off-path identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');
  const baseJs = gitShow(BASE_COMMIT, JS_REL);
  if (!baseJs.ok) return t.skip(baseJs.reason);
  const candJs = gitShow(CANDIDATE_COMMIT, JS_REL);
  if (!candJs.ok) return t.skip(candJs.reason);

  // 1. only the surface JS changed outside scripts/
  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter((f) => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, ['apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js']);

  // 2. CSS, bridge, BRIDGE_COMPOSITION and the W10/W11 modules are byte-identical
  for (const untouched of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/EGDeskBriefingFlow.sys.mjs',
    'overlay/resources/EGDeskDebugInspector.sys.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    const b = gitShow(BASE_COMMIT, untouched);
    const c = gitShow(CANDIDATE_COMMIT, untouched);
    assert.ok(b.ok && c.ok);
    assert.equal(c.out, b.out, `${untouched} is byte-identical to BASE_COMMIT`);
  }

  // 3. the surface JS differs only by the guard edits
  assert.equal(revertGuards(candJs.out), baseJs.out, 'candidate minus guard edits == BASE_COMMIT');

  // 4. V9 hook scope invariant holds on the candidate
  assert.deepEqual(scopeProblems(candJs.out).problems, []);

  // 5. flag-off runtime state on the materialized candidate equals BASE_COMMIT (calls differ by design, state does not)
  const offState = (src) => {
    const out = [];
    for (const lookOn of [false, true]) {
      const h = runOffSequence(src, { lookOn });
      out.push(h.snapshot());
    }
    return JSON.stringify(out);
  };
  assert.equal(offState(candJs.out), offState(baseJs.out), 'flag-off observable state equals BASE_COMMIT');
  // and the candidate runs the sequence with zero calls
  assert.deepEqual(runOffSequence(candJs.out, { lookOn: true }).counts(), {});
});
