// W17 (same flag EGDESK_UNIFIED_DEBUG_DRAWER, no new flag): the scattered diagnostic/debug entry points
// (top bar 복구 기록 and Desk 작업, chat answer 기록 link, ontology card [디버그]) open the matching tab of
// the W11 drawer while W11 is on. Tests: entry -> tab mapping run against the real surface code, the earlier
// behavior with W11 off (zero DOM access, same closures), focus move/return, the V9 hook scope, and the
// git-show byte-identity proof of the off path against B (b4a3997aa9f0d78a9cf57769afb10e9d44cda35f).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as Inspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');

const BASE_COMMIT = 'b4a3997aa9f0d78a9cf57769afb10e9d44cda35f';
// Pinned in the second commit, right after the implementation commit (all zeros: the git-show proof skips).
const CANDIDATE_COMMIT = 'a43fc5da3940e0c8e85fe8584d191f5e31d1a665';

// The W17 merge's first parent includes the independent W11 off-path and W14 CSS fixes.
const INTEGRATED_W17 = '32a370147b81abce3de47eff79611f4bb56fd8a5';
const PRE_W17 = '3f2a1106204615547ca8a9516685290fa0958f05';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const MODULE_REL = 'overlay/resources/EGDeskDebugInspector.sys.mjs';
const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readApp(JS_REL);
const modSrc = readApp(MODULE_REL);
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const BLOCK_BEGIN = '\n  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN';
const BLOCK_END = '\n  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END';
function extractBlock(src) {
  const begin = src.indexOf(BLOCK_BEGIN);
  const end = src.indexOf(BLOCK_END);
  assert.ok(begin > 0 && end > begin, 'W11 JS block must exist');
  return src.slice(begin, end);
}
function removeBlock(src) {
  const begin = src.indexOf(BLOCK_BEGIN);
  const end = src.indexOf(BLOCK_END);
  assert.ok(begin > 0 && end > begin, 'W11 JS block must exist');
  return src.slice(0, begin) + src.slice(end + BLOCK_END.length);
}

// ---- Minimal DOM mock (attribute selector for the focus-key lookup) ----
function makeFakeEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const dataset = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    id: props.id || '',
    className: props.class ? String(props.class) : '',
    title: props.title || '',
    hidden: Boolean(props.hidden),
    isConnected: true,
    scrollTop: 0,
    style: {},
    children: [],
    parentNode: null,
    dataset,
    attrs,
    onclick: props.onclick || null,
    onkeydown: props.onkeydown || null,
    set textContent(v) { this.children = v ? [String(v)] : []; },
    get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
      if (k.startsWith('data-')) dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); if (k === 'hidden') this.hidden = false; },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'object') { child.parentNode = node; child.isConnected = true; }
      node.children.push(child);
      return child;
    },
    append(...cs) { for (const c of cs) node.appendChild(c); },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      ev.target ??= node;
      ev.currentTarget = node;
      ev.preventDefault ??= () => { ev._prevented = true; };
      ev.stopPropagation ??= () => { ev._stopped = true; };
      if (type === 'click' && typeof node.onclick === 'function') node.onclick(ev);
      if (type === 'keydown' && typeof node.onkeydown === 'function') node.onkeydown(ev);
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
      return ev;
    },
    focus() { node._ownerDoc?.setActive?.(node); },
    contains(other) { for (let c = other; c; c = c.parentNode) if (c === node) return true; return false; },
    closest(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      for (let cur = node; cur; cur = cur.parentNode) if (cls && cur.classList?.contains(cls)) return cur;
      return null;
    },
    querySelectorAll(sel) { return findAll(node, n => n !== node && matches(n, sel)); },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  node.classList = {
    _parts: () => String(node.className || '').split(/\s+/).filter(Boolean),
    contains: c => node.classList._parts().includes(c),
    add: (...cs) => { node.className = [...new Set([...node.classList._parts(), ...cs])].join(' '); },
    remove: (...cs) => { node.className = node.classList._parts().filter(c => !cs.includes(c)).join(' '); },
  };
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'onclick', 'onkeydown', 'data', 'style', 'hidden'].includes(k) || v == null || v === false) continue;
    node.setAttribute(k, v === true ? '' : v);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) node.setAttribute(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}
function matches(n, sel) {
  if (!n || typeof n !== 'object') return false;
  if (sel.startsWith('.')) return Boolean(n.classList?.contains(sel.slice(1)));
  if (sel.startsWith('#')) return n.id === sel.slice(1);
  const attr = /^\[data-focus-key="((?:[^"\\]|\\.)*)"\]$/.exec(sel);
  if (attr) return n.getAttribute?.('data-focus-key') === attr[1].replace(/\\(.)/g, '$1');
  return false;
}
function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const ch of root.children || []) findAll(ch, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, n => n?.dataset?.testid === id);

// A Proxy that records every property read (the "DOM access" count) on a host object.
function traced(target, label, log) {
  return new Proxy(target, {
    get(obj, key, recv) {
      if (typeof key === 'symbol' || key === 'then') return Reflect.get(obj, key, recv);
      log.push(`${label}.${String(key)}`);
      const val = Reflect.get(obj, key, obj);
      return typeof val === 'function' ? val.bind(obj) : val;
    },
  });
}

const SNAPSHOT_STATE = () => ({
  codex: {
    connected: true,
    protocolVersion: 2,
    lastBridgeLatency: 18,
    bridgeFailures: 0,
    engines: [{ id: 'codex', label: 'Codex', status: 'ready', version: '0.171.0', runtime: { residentProcesses: 1, residentLimit: 2 } }],
    activeThreadId: 'th-1',
    threads: [{ id: 'th-1', type: 'dm', title: '대화', engineId: 'codex', inputSources: [], briefingInputs: [] }],
    chatProtocol: { runs: {} },
  },
  boards: { activeBoardId: 'board-1', projections: {} },
  contextSuggest: { byThread: {} },
});

// Loads the W11 JS block of `src` (the real surface source) with fakes. `exprs` are extra expressions evaluated in the
// block's own scope so that real hook text (`typeof unifiedDebugEntryOpen === 'function' ...`) resolves like in the surface.
function loadRuntime({ src = jsSrc, exprs = {}, traceLog = null, mod = Inspector } = {}) {
  const root = makeFakeEl('html');
  const railRight = makeFakeEl('div', { class: 'egd-rail-right' });
  root.appendChild(makeFakeEl('div', { id: 'egd-desk-rail' }, railRight));
  let lookOn = true;
  let activeElement = null;
  const calls = { recovery: 0, activity: 0, ontologySpawned: 0 };
  const docListeners = [];
  const baseDoc = {
    documentElement: root,
    get activeElement() { return activeElement; },
    setActive(n) { activeElement = n; },
    getElementById(id) { return findAll(root, n => n?.id === id)[0] || null; },
    querySelector(sel) {
      if (sel === '#egd-desk-rail .egd-rail-right') return railRight;
      return findAll(root, n => matches(n, sel))[0] || null;
    },
    addEventListener(type, fn, capture = false) { docListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener(type, fn, capture = false) {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const document = traceLog ? traced(baseDoc, 'document', traceLog) : baseDoc;
  const windowObj = { addEventListener() {}, removeEventListener() {} };
  const el = (tag, props = {}, ...children) => {
    traceLog?.push(`el.${tag}`);
    const n = makeFakeEl(tag, props, ...children);
    n._ownerDoc = baseDoc;
    return n;
  };
  const env = {
    ChromeUtils: { importESModule: () => mod },
    state: SNAPSHOT_STATE(),
    thread: { id: 'th-1' },
    document,
    window: windowObj,
    el,
    designVirtualWatch: { isOn: () => lookOn },
    resourceGadget: { _getSnapshot: () => null },
    recoveryStore: () => ({ list: () => [] }),
    deskHistory: { rows: [] },
    progressiveDisclosureOnSignal() {},
    spawnOntologyMapCard() { calls.ontologySpawned += 1; },
    openDeskRecoveryEntry() { calls.recovery += 1; },
    onOpenActivity() { calls.activity += 1; },
    TAG: '[test]',
    console,
  };
  const names = Object.keys(env);
  const exprNames = Object.keys(exprs);
  const exported = [
    'unifiedDebugDrawerOn', 'openUnifiedDebugDrawer', 'closeUnifiedDebugDrawer', 'toggleUnifiedDebugDrawer',
    'syncUnifiedDebugDrawerActive', 'bridgeUnifiedDebugDrawerField', 'unifiedDebugMountRailTrigger', 'unifiedDebugDetailButton',
    'unifiedDebugEntryOpen', 'unifiedDebugDeskMenuItem',
  ];
  const body = `${extractBlock(src)}
    const __api = {};
    ${exported.map(n => `__api.${n} = typeof ${n} === 'function' ? ${n} : undefined;`).join('\n    ')}
    const __exprs = {};
    ${exprNames.map(n => `__exprs[${JSON.stringify(n)}] = (${exprs[n]});`).join('\n    ')}
    return { api: __api, exprs: __exprs };`;
  const out = new Function(...names, body)(...names.map(n => env[n]));
  return {
    ...out, root, railRight, document: baseDoc, calls, env,
    setLook(v) { lookOn = v; },
    active: () => activeElement,
    enable: () => out.api.bridgeUnifiedDebugDrawerField({ capabilities: { unifiedDebugDrawer: true } }),
    drawer: () => baseDoc.getElementById('egd-unified-debug-drawer'),
  };
}

function makeOpener(rt, props = {}) {
  const n = makeFakeEl('button', { type: 'button', ...props });
  n._ownerDoc = rt.document;
  rt.root.appendChild(n);
  return n;
}

// Real hook text out of a surface source: the three entry-point handlers.
const RECOVERY_RE = /id: 'egd-recovery-open'[^\n]*? hidden: true, onclick: (.*?) \}, deskIcon\('recovery'\)\)/;
const ACTIVITY_RE = /onclick: (\(ev\) => \{ ev\.stopPropagation\(\);[^\n]*?\}),(?: \/\/[^\n]*)?\n      \}, (?:thread\?\.type === 'dm'|'기록'\))/;
function hookExprs(src) {
  const rec = RECOVERY_RE.exec(src);
  const act = ACTIVITY_RE.exec(src);
  assert.ok(rec, 'recovery rail handler found');
  assert.ok(act, 'chat answer 기록 handler found');
  return { recovery: rec[1], activity: act[1] };
}

// ---- A. mapping (module constants) ----

test('W17 mapping: one frozen entry table and one frozen copy constant; every entry maps to a real W11 tab', () => {
  assert.deepEqual({ ...Inspector.UNIFIED_DEBUG_ENTRY_TABS }, {
    recovery: 'diagnostics', deskWork: 'runtime', answerActivity: 'context', ontologyDebug: 'ontology',
  });
  assert.equal(Object.isFrozen(Inspector.UNIFIED_DEBUG_ENTRY_TABS), true);
  assert.equal(Object.isFrozen(Inspector.UNIFIED_DEBUG_ENTRY_COPY), true);
  for (const [entry, tab] of Object.entries(Inspector.UNIFIED_DEBUG_ENTRY_TABS)) {
    assert.ok(Inspector.UNIFIED_DEBUG_DRAWER_TABS.includes(tab), `${entry} -> ${tab} is a drawer tab`);
    assert.equal(Inspector.unifiedDebugEntryTab(entry), tab);
  }
  assert.equal(Inspector.unifiedDebugEntryTab('nope'), null);
  assert.equal(Inspector.unifiedDebugEntryTab('toString'), null);
  assert.equal(Inspector.unifiedDebugEntryTab('__proto__'), null);
  // The four diagnostic tabs are all reachable from some entry (ontology, context, runtime, diagnostics).
  assert.deepEqual([...new Set(Object.values(Inspector.UNIFIED_DEBUG_ENTRY_TABS))].sort(), [...Inspector.UNIFIED_DEBUG_DRAWER_TABS].sort());
  // Copy: Korean, short, and only here (the one new user-facing constant).
  for (const text of Object.values(Inspector.UNIFIED_DEBUG_ENTRY_COPY)) assert.match(text, /[가-힣]/);
  assert.equal(Object.keys(Inspector.UNIFIED_DEBUG_ENTRY_COPY).length, 3);
});

test('W17 new surface code carries no user-facing literal (copy lives in the single constant) and adds no flag', () => {
  const begin = jsSrc.indexOf('  function unifiedDebugEntryOpen(');
  const end = jsSrc.indexOf(BLOCK_END);
  assert.ok(begin > 0 && end > begin);
  const code = jsSrc.slice(begin, end).replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(code, /[가-힣]/, 'no Hangul literal in new W17 functions');
  const fallbackBtn = jsSrc.slice(jsSrc.indexOf('const entryFallback = unifiedDebugEntryFallback;'), jsSrc.indexOf('const tabpanel = el(\'div\', {'));
  assert.doesNotMatch(fallbackBtn.replace(/\/\/[^\n]*/g, ''), /[가-힣]/, 'no Hangul literal in the fallback button');
  // No new flag: BRIDGE_COMPOSITION still carries W11 and nothing like a W17 flag was added.
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_UNIFIED_DEBUG_DRAWER'));
  assert.ok(!BRIDGE_COMPOSITION.notReproduced.flags.some(f => /DEBUG_ENTRY|ENTRY_UNIFY|W17/i.test(f)));
});

// ---- B. W11 on: each entry opens the matching tab, moves focus to it and gives it back ----

test('W17 recovery rail 복구 기록 opens 복구 진단 (diagnostics), focuses its tab, Esc returns focus to the rail button', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc) });
  rt.enable();
  const handler = rt.exprs.recovery;
  const railBtn = makeOpener(rt, { id: 'egd-recovery-open' });
  assert.equal(rt.drawer(), null);
  handler({ currentTarget: railBtn, preventDefault() {}, stopPropagation() {} });
  const drawer = rt.drawer();
  assert.ok(drawer, 'drawer opened');
  assert.equal(drawer.dataset.activeTab, 'diagnostics');
  assert.equal(rt.calls.recovery, 0, 'earlier panel is not also opened');
  assert.equal(rt.active()?.id, 'egd-unified-debug-tab-diagnostics', 'focus moved to the matching tab');
  assert.equal(rt.active()?.getAttribute('aria-selected'), 'true');
  // The earlier 복구 기록 list stays reachable from the drawer's own button.
  const openRecovery = byTest(drawer, 'unified-debug-open-recovery')[0];
  assert.ok(openRecovery, 'fallback to the earlier recovery panel is kept in the drawer');
  openRecovery.dispatch('click');
  assert.equal(rt.calls.recovery, 1);
  // Escape closes and returns focus to the calling element.
  drawer.dispatch('keydown', { key: 'Escape' });
  assert.equal(rt.drawer(), null);
  assert.equal(rt.active(), railBtn, 'focus returned to the 복구 기록 button');
});

test('W17 Desk 작업 menu gets one extra item (W11 on only) that opens 엔진/MCP/자원 (runtime); closing returns focus to the Desk 작업 button', () => {
  const rt = loadRuntime();
  const menuItems = [];
  const item = (label, title, testid, action) => { const it = { label, title, testid, action }; menuItems.push(it); return it; };
  const anchor = makeOpener(rt, { id: 'egd-desk-menu-open' });
  // Off first: no item, and the item factory is never called.
  assert.equal(rt.api.unifiedDebugDeskMenuItem(item, anchor), null);
  assert.equal(menuItems.length, 0);
  rt.enable();
  const made = rt.api.unifiedDebugDeskMenuItem(item, anchor);
  assert.ok(made, 'item built while on');
  assert.equal(made.testid, 'desk-debug-drawer-open');
  assert.equal(made.label, Inspector.UNIFIED_DEBUG_ENTRY_COPY.deskMenuLabel);
  assert.equal(made.title, Inspector.UNIFIED_DEBUG_ENTRY_COPY.deskMenuTitle);
  made.action();
  const drawer = rt.drawer();
  assert.ok(drawer);
  assert.equal(drawer.dataset.activeTab, 'runtime');
  assert.equal(rt.active()?.id, 'egd-unified-debug-tab-runtime');
  rt.api.closeUnifiedDebugDrawer({ restoreFocus: true });
  assert.equal(rt.active(), anchor, 'focus returned to the Desk 작업 button');
  // The real toggleDeskMenu call site places the item after the three earlier items (their order and testids are untouched).
  const menuSrc = jsSrc.slice(jsSrc.indexOf('function toggleDeskMenu(anchor)'), jsSrc.indexOf('function openPortableExport('));
  const order = ['desk-export', 'desk-import', 'desk-review-open', 'unifiedDebugDeskMenuItem(item, anchor)'].map(s => menuSrc.indexOf(s));
  assert.ok(order.every(i => i > 0) && [...order].sort((a, b) => a - b).join() === order.join(), 'new item is last');
});

test('W17 chat answer 기록 link opens 실행 맥락 (context) with a way back to the activity panel; focus returns even after the chat redraws', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc) });
  rt.enable();
  const link = makeOpener(rt, { data: { testid: 'chat-answer-activity', focusKey: 'answer-activity-m"1' } });
  const ev = { altKey: true, currentTarget: link, preventDefault() {}, stopPropagation() { ev._stopped = (ev._stopped || 0) + 1; } };
  rt.exprs.activity(ev);
  assert.equal(ev._stopped, 1, 'stopPropagation still the first statement, once');
  const drawer = rt.drawer();
  assert.ok(drawer);
  assert.equal(drawer.dataset.activeTab, 'context');
  assert.equal(rt.calls.activity, 0, 'activity panel not opened on top of the drawer');
  assert.equal(rt.active()?.id, 'egd-unified-debug-tab-context');
  const fallback = byTest(drawer, 'unified-debug-entry-fallback')[0];
  assert.ok(fallback, 'the earlier activity panel stays reachable');
  assert.equal(fallback.textContent, Inspector.UNIFIED_DEBUG_ENTRY_COPY.activityFallbackLabel);
  // Another tab does not show the button; coming back to context does.
  byTest(drawer, 'unified-debug-tab-runtime')[0].dispatch('click');
  assert.equal(byTest(rt.drawer(), 'unified-debug-entry-fallback').length, 0);
  byTest(rt.drawer(), 'unified-debug-tab-context')[0].dispatch('click');
  assert.equal(byTest(rt.drawer(), 'unified-debug-entry-fallback').length, 1);
  // The chat redraws: the old link is gone, a new one with the same focus key takes its place.
  link.remove();
  const redrawn = makeOpener(rt, { data: { testid: 'chat-answer-activity', focusKey: 'answer-activity-m"1' } });
  const other = makeOpener(rt, { data: { focusKey: 'other' } });
  rt.api.closeUnifiedDebugDrawer({ restoreFocus: true });
  assert.equal(rt.active(), redrawn, 'focus returned to the redrawn 기록 link');
  assert.notEqual(rt.active(), other);

  // Fallback button: closes the drawer and opens the earlier activity panel once.
  rt.exprs.activity({ altKey: true, currentTarget: redrawn, preventDefault() {}, stopPropagation() {} });
  byTest(rt.drawer(), 'unified-debug-entry-fallback')[0].dispatch('click');
  assert.equal(rt.drawer(), null);
  assert.equal(rt.calls.activity, 1);
  // A stale fallback is not shown when the drawer is opened some other way.
  rt.exprs.activity({ altKey: true, currentTarget: redrawn, preventDefault() {}, stopPropagation() {} });
  rt.api.closeUnifiedDebugDrawer({ restoreFocus: false });
  rt.api.openUnifiedDebugDrawer({ tab: 'context', opener: redrawn });
  assert.equal(byTest(rt.drawer(), 'unified-debug-entry-fallback').length, 0);
});

test('a plain press on 기록 opens the activity record even while the drawer is on; the diagnostic drawer needs Alt', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc) });
  rt.enable();
  const link = makeOpener(rt, { data: { testid: 'chat-answer-activity' } });
  rt.exprs.activity({ currentTarget: link, stopPropagation() {} });
  assert.equal(rt.drawer(), null);
  assert.equal(rt.calls.activity, 1);
});

test('W17 already-open drawer: another entry switches the tab and moves focus; the last opener gets focus back', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc) });
  rt.enable();
  const a = makeOpener(rt, { id: 'egd-recovery-open' });
  const b = makeOpener(rt, { data: { testid: 'chat-answer-activity' } });
  rt.exprs.recovery({ currentTarget: a });
  assert.equal(rt.drawer().dataset.activeTab, 'diagnostics');
  rt.exprs.activity({ altKey: true, currentTarget: b, stopPropagation() {} });
  assert.equal(rt.drawer().dataset.activeTab, 'context');
  assert.equal(rt.active()?.id, 'egd-unified-debug-tab-context');
  rt.drawer().dispatch('keydown', { key: 'Escape' });
  assert.equal(rt.active(), b);
});

test('W17 ontology [디버그] switch keeps opening the ontology tab with its W2 testids and falls back to the in-card debug view', async (t) => {
  const PROFILE = 'a'.repeat(64);
  const TOKEN = 'b'.repeat(64);
  const okRes = body => ({
    ok: true, status: 200, json: async () => body,
    headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
  });
  const graph = { ...SEED, mapV2: true, windowLog: true };
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const cleanup = [];
  t.after(() => { cleanup.forEach(fn => fn()); globalThis.fetch = oldFetch; globalThis.document = oldDoc; });
  globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okRes({ version: 1, profileId: PROFILE, token: TOKEN })
    : okRes(graph));

  async function mountZone(rt, { drawerOn }) {
    globalThis.document = rt.document;
    const identity = makeFakeEl('div');
    const body = makeFakeEl('div');
    const cardRoot = makeFakeEl('div', { class: 'egd-ontology-card' }, body);
    rt.root.appendChild(cardRoot);
    const desk = { root: cardRoot, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => { const n = makeFakeEl(tag, props, ...c); n._ownerDoc = rt.document; return n; };
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: {
        mapV2Module: () => MapV2,
        designOn: () => true,
        humanMapOn: () => true,
        unifiedDebugDrawerOn: () => drawerOn && rt.api.unifiedDebugDrawerOn(),
        openUnifiedDebugDrawer: opts => rt.api.openUnifiedDebugDrawer(opts),
        closeUnifiedDebugDrawer: opts => rt.api.closeUnifiedDebugDrawer(opts),
      },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 680, height: 540 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    await new Promise(resolve => setTimeout(resolve, 20));
    return body;
  }

  // W11 on: [디버그] opens the ontology tab (the W17 table's ontologyDebug entry) with the Map V2 testids kept.
  const on = loadRuntime();
  on.enable();
  const bodyOn = await mountZone(on, { drawerOn: true });
  const btnOn = byTest(bodyOn, 'ontology-human-debug-toggle')[0];
  assert.ok(btnOn);
  btnOn.dispatch('click');
  const drawer = on.drawer();
  assert.ok(drawer);
  assert.equal(drawer.dataset.activeTab, Inspector.UNIFIED_DEBUG_ENTRY_TABS.ontologyDebug);
  assert.equal(on.active()?.id, 'egd-unified-debug-tab-ontology');
  for (const tid of ['ontology-map-v2', 'ontology-map-v2-counts', 'ontology-map-v2-world', 'ontology-map-v2-evidence', 'ontology-map-v2-logs']) {
    assert.equal(byTest(byTest(drawer, 'unified-debug-ontology-host')[0], tid).length, 1, `${tid} preserved in the drawer`);
  }
  on.api.closeUnifiedDebugDrawer({ restoreFocus: true });
  assert.equal(on.active(), btnOn, 'focus returned to [디버그]');
  // The surface wiring still passes the same tab literal as the table.
  const ontoSrc = readApp('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  assert.match(ontoSrc, /openUnifiedDebugDrawer\(\{ tab: 'ontology', opener: ev\?\.currentTarget \|\| debugToggleBtn,/);

  // W11 off: [디버그] keeps its earlier in-card debug view; no drawer.
  const off = loadRuntime();
  const bodyOff = await mountZone(off, { drawerOn: false });
  byTest(bodyOff, 'ontology-human-debug-toggle')[0].dispatch('click');
  assert.equal(off.drawer(), null);
  assert.equal(byTest(bodyOff, 'ontology-map-v2').length, 1, 'earlier in-card debug view (W2 ontology-map-v2-* ids) is shown');
});

// ---- C. W11 off: earlier behavior, zero DOM access ----

test('W17 W11 off: the real entry handlers behave as before and read no DOM (no document/el access, event untouched)', () => {
  const log = [];
  const rt = loadRuntime({ exprs: hookExprs(jsSrc), traceLog: log });
  log.length = 0;
  // Capability off (never enabled).
  assert.equal(rt.api.unifiedDebugEntryOpen('recovery', { get currentTarget() { log.push('ev.currentTarget'); return {}; } }), false);
  assert.equal(rt.api.unifiedDebugEntryOpen('answerActivity', { opener: {} }, () => {}), false);
  assert.equal(rt.api.unifiedDebugDeskMenuItem(() => { log.push('item'); return {}; }, {}), null);
  const ev1 = { stopPropagation() { log.push('stop'); }, get currentTarget() { log.push('ev.currentTarget'); return {}; } };
  rt.exprs.recovery(ev1);
  rt.exprs.activity(ev1);
  assert.equal(rt.calls.recovery, 1, 'earlier 복구 기록 handler ran');
  assert.equal(rt.calls.activity, 1, 'earlier 기록 handler ran');
  assert.deepEqual(log, ['stop'], 'only the original stopPropagation; zero document/el/event-target reads');

  // Capability on but the look off (designVirtualWatch off) is also "off".
  const rt2 = loadRuntime({ exprs: hookExprs(jsSrc), traceLog: (log.length = 0, log) });
  rt2.enable();
  rt2.setLook(false);
  log.length = 0;
  assert.equal(rt2.api.unifiedDebugEntryOpen('recovery', {}), false);
  assert.equal(rt2.api.unifiedDebugDeskMenuItem(() => ({}), {}), null);
  rt2.exprs.recovery({});
  assert.equal(rt2.calls.recovery, 1);
  assert.deepEqual(log, []);
});

test('W17 W11 off: B and this commit run the same scripted off-path sequence with identical DOM traces and results (git show B, executed)', (t) => {
  let baseSrc;
  try { baseSrc = gitShow(BASE_COMMIT, JS_REL); } catch (err) { return t.skip(`B unavailable: ${err.message}`); }
  const script = (src) => {
    const log = [];
    const rt = loadRuntime({ src, exprs: hookExprs(src), traceLog: log });
    log.length = 0;
    const results = [];
    const ev = { stopPropagation() { results.push('stop'); } };
    results.push(JSON.stringify(rt.api.bridgeUnifiedDebugDrawerField({ capabilities: {} })));
    results.push(rt.api.syncUnifiedDebugDrawerActive());
    results.push(rt.api.openUnifiedDebugDrawer({ tab: 'runtime', opener: {} }));
    results.push(rt.api.toggleUnifiedDebugDrawer({}));
    results.push(rt.api.closeUnifiedDebugDrawer({ restoreFocus: true }));
    results.push(rt.api.unifiedDebugMountRailTrigger(null));
    results.push(rt.api.unifiedDebugDetailButton('context'));
    rt.exprs.recovery(ev);
    rt.exprs.activity(ev);
    results.push(`recovery=${rt.calls.recovery}`, `activity=${rt.calls.activity}`);
    return { log, results };
  };
  const base = script(baseSrc);
  const cand = script(gitShow(CANDIDATE_COMMIT, JS_REL));
  assert.deepEqual(cand.results, base.results, 'same results');
  assert.deepEqual(cand.log, base.log, 'same DOM access trace');
  assert.deepEqual(base.results.slice(-2), ['recovery=1', 'activity=1']);
  assert.deepEqual(script(gitShow(INTEGRATED_W17, JS_REL)), script(gitShow(PRE_W17, JS_REL)), 'W17 preserves the integrated off-path results and exact DOM trace');
});

// ---- D. static guards: V9 hook scope, pinned first lines, CSS reuse (dark / high-contrast / reduced-motion) ----

test('W17 V9 hook scope and pinned first lines; new hooks sit inside the existing flag section, after the fixed first lines', () => {
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  // Every call site is a typeof hook, none before a pinned first statement of its handler.
  assert.match(jsSrc, /onclick: \(ev\) => \{ ev\.stopPropagation\(\); if \(typeof unifiedDebugEntryOpen === 'function'/);
  assert.equal((jsSrc.match(/typeof unifiedDebugEntryOpen === 'function'/g) || []).length, 2);
  assert.equal((jsSrc.match(/typeof unifiedDebugDeskMenuItem === 'function'/g) || []).length, 1);
  assert.equal((jsSrc.match(/unifiedDebugEntryOpen\(/g) || []).length, 2 + 1 + 1 /* definition + desk item */ , 'call sites');
  // Shape is read through designVirtualWatch?.isOn?.() inside unifiedDebugDrawerOn (unchanged), the entry code only calls it.
  const entryFn = jsSrc.slice(jsSrc.indexOf('  function unifiedDebugEntryOpen('), jsSrc.indexOf('  function unifiedDebugDeskMenuItem('));
  assert.match(entryFn, /^\s*function unifiedDebugEntryOpen\(entryId, evOrOpts, fallback, thread\) \{\n    if \(!unifiedDebugDrawerOn\(\)\) return false;\n/m);
  assert.match(jsSrc, /designVirtualWatch\?\.isOn\?\.\(\) === true;\n  \}\n  function unifiedDebugSyncRootState/);
});

test('W17 adds no CSS: reused classes keep their dark / high-contrast / reduced-motion rules; no new flag in bridge or check list', (t) => {
  const css = readApp('overlay/CSS/eg-desk-surface.uc.css');
  // New surface elements reuse these classes only.
  for (const cls of ['egd-ud-btn', 'egd-board-menu-item']) assert.ok(css.includes(`.${cls}`), `${cls} styled`);
  const w11 = css.slice(css.indexOf('/* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER */'), css.indexOf('/* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER */'));
  assert.match(w11, /@media \(prefers-color-scheme: dark\) \{[\s\S]*?egd-ud-btn/);
  assert.match(w11, /@media \(prefers-contrast: more\), \(forced-colors: active\) \{[\s\S]*?egd-ud-btn/);
  assert.match(w11, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?egd-ud-btn/);
  const entrySrc = jsSrc.slice(jsSrc.indexOf('  function unifiedDebugEntryOpen('), jsSrc.indexOf(BLOCK_END));
  assert.doesNotMatch(entrySrc, /class: '(?!egd-ud-btn')/);
  const git = (() => { try { return gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'); } catch { return null; } })();
  if (git == null) return t.skip('B unavailable');
  assert.equal(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'), git, 'W17 CSS byte-identical to B');
  const firstCombo = '37c0c40838ffc220e5bb79919440cfe38c0ffaca';
  const qaBase = '330d31701c627893a01f7da9cd669ca3a1054b90';
  const qaFix = 'b33ae7c58c4e555587f6031044ec301c553566a6';
  const qaTip = 'c8f854ca72c7e79c747a59bfd0798d0bdf3f9029';
  const merged = 'e3162c70ee9e895771db5efe70547ba84b168635';
  const beforeMerge = '9b6b09e4ab4c61c3da842da804aa83fc3923d287';
  const cssFile = 'overlay/CSS/eg-desk-surface.uc.css';
  const ontology = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs';
  for (const ref of [INTEGRATED_W17, firstCombo]) {
    assert.equal(gitShow(ref, cssFile), gitShow(PRE_W17, cssFile), 'W17 preserves every byte of integrated CSS');
    for (const file of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs', ontology]) {
      assert.equal(gitShow(ref, file), gitShow(BASE_COMMIT, file));
    }
  }
  assert.equal(gitShow(qaTip, cssFile), gitShow(qaFix, cssFile));
  // Apply the exact QA drawer block to the independently pinned pre-merge sheet.
  const drawerBlock = ref => {
    const match = gitShow(ref, cssFile).match(/\/\* EGD-FLAG-BEGIN EGDESK_UNIFIED_DEBUG_DRAWER \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_UNIFIED_DEBUG_DRAWER \*\//g);
    assert.equal(match?.length, 1);
    return match[0];
  };
  const oldBlock = drawerBlock(qaBase), newBlock = drawerBlock(qaFix);
  assert.equal(drawerBlock(beforeMerge), oldBlock);
  assert.notEqual(oldBlock, newBlock);
  assert.equal(gitShow(merged, cssFile), gitShow(beforeMerge, cssFile).replace(oldBlock, () => newBlock));
  for (const file of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs']) {
    assert.equal(gitShow(qaTip, file), gitShow(qaBase, file));
    assert.equal(gitShow(merged, file), gitShow(qaBase, file));
  }
  assert.equal(gitShow(qaTip, ontology), gitShow(BASE_COMMIT, ontology));
  assert.equal(gitShow(merged, ontology), gitShow(BASE_COMMIT, ontology));
});

// ---- E. git show byte-identity proof of the off path (B vs the pinned implementation commit) ----

function isGuardError(err) {
  return err?.code === 'EGUARD' || String(err?.message || err?.stderr || err || '').includes('EGUARD');
}
function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a full commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}
function materializeWithDeps(ref, workDir, subDir, entries) {
  const seen = new Set();
  const copy = rel => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = gitShow(ref, rel);
    const dest = path.join(workDir, subDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, src, 'utf8');
    for (const m of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  };
  for (const e of entries) copy(e);
  return path.join(workDir, subDir);
}

// The exact text W17 adds or rewrites outside the W11 block (three hook sites) and its reverse.
const REC_OLD = "hidden: true, onclick: () => openDeskRecoveryEntry() }, deskIcon('recovery')),";
const REC_NEW = "hidden: true, onclick: (ev) => { if (typeof unifiedDebugEntryOpen === 'function' && unifiedDebugEntryOpen('recovery', ev) === true) return; openDeskRecoveryEntry(); } }, deskIcon('recovery')), // EGDESK_UNIFIED_DEBUG_DRAWER (default off)";
const ACT_OLD = '        onclick: (ev) => { ev.stopPropagation(); onOpenActivity(); },\n';
const ACT_NEW = "        onclick: (ev) => { ev.stopPropagation(); if (typeof unifiedDebugEntryOpen === 'function' && unifiedDebugEntryOpen('answerActivity', ev, onOpenActivity) === true) return; onOpenActivity(); }, // EGDESK_UNIFIED_DEBUG_DRAWER (default off)\n";
const MENU_NEW = "      typeof unifiedDebugDeskMenuItem === 'function' ? unifiedDebugDeskMenuItem(item, anchor) : null, // EGDESK_UNIFIED_DEBUG_DRAWER (default off)\n";

function revertW17Hooks(src) {
  for (const [neu, old] of [[REC_NEW, REC_OLD], [ACT_NEW, ACT_OLD], [MENU_NEW, '']]) {
    assert.equal(src.split(neu).length - 1, 1, `hook text present exactly once: ${neu.slice(0, 60)}`);
    src = src.replace(neu, () => old);
  }
  return src;
}

test('W17 off-path byte-identity (git show B vs pinned implementation commit): bytes outside the flagged code match B, outputs match when off', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after the implementation commit');
  try {
    gitShow(BASE_COMMIT, JS_REL);
    gitShow(CANDIDATE_COMMIT, JS_REL);
  } catch (err) {
    if (isGuardError(err)) return t.skip('git blocked by gate-d EGUARD');
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only the two flagged production files changed; no CSS / bridge / check-list / ontology change, no new flag.
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  const prod = changed.filter(f => !/\.test\.mjs$/.test(f)).sort();
  assert.deepEqual(prod, [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskDebugInspector.sys.mjs',
  ]);
  for (const untouched of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ]) assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} byte-identical to B`);

  // 2. Surface JS: undo the three hook rewrites, drop the W11 block: what is left is B byte for byte.
  const candJs = gitShow(CANDIDATE_COMMIT, JS_REL);
  const baseJs = gitShow(BASE_COMMIT, JS_REL);
  assert.equal(removeBlock(revertW17Hooks(candJs)), removeBlock(baseJs), 'surface JS outside the W11 block and the three flagged hooks is byte-identical to B');
  // The flagged block itself only grew inside the same section (markers intact, W11 text kept).
  assert.ok(candJs.includes(extractBlock(baseJs).slice(0, 200)));

  // 3. Inspector module: removing the one W17 segment gives B.
  const candMod = gitShow(CANDIDATE_COMMIT, MODULE_REL);
  const baseMod = gitShow(BASE_COMMIT, MODULE_REL);
  const segBegin = candMod.indexOf('// W17 (same flag EGDESK_UNIFIED_DEBUG_DRAWER');
  const segEnd = candMod.indexOf('export function unifiedDebugDrawerEnabled');
  assert.ok(segBegin > 0 && segEnd > segBegin);
  assert.equal(candMod.slice(0, segBegin) + candMod.slice(segEnd), baseMod, 'Inspector module outside the W17 segment is byte-identical to B');

  // 4. Executed: B's and the candidate's module and W11 block give the same outputs; the candidate's entry code is inert when off.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w17-off-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const baseDir = materializeWithDeps(BASE_COMMIT, tmpDir, 'base', [MODULE_REL]);
  const candDir = materializeWithDeps(CANDIDATE_COMMIT, tmpDir, 'cand', [MODULE_REL]);
  const [bm, cm] = await Promise.all([
    import(pathToFileURL(path.join(baseDir, MODULE_REL)).href),
    import(pathToFileURL(path.join(candDir, MODULE_REL)).href),
  ]);
  for (const key of Object.keys(bm)) {
    if (typeof bm[key] !== 'function') assert.deepEqual(cm[key], bm[key], `export ${key} equal`);
  }
  const input = {
    activeTab: 'diagnostics',
    engines: [{ id: 'codex', label: 'Codex', status: 'ready', version: '0.171.0', runtime: { residentProcesses: 1, residentLimit: 2 } }],
    resources: { cpu: { status: 'ok', percent: 12 }, memory: { status: 'warming' } },
    diagnostics: { connected: true, schemaMatch: true, latencyMs: 12, bridgeFailures: 0 },
  };
  assert.equal(JSON.stringify(cm.buildUnifiedDebugDrawerModel(input)), JSON.stringify(bm.buildUnifiedDebugDrawerModel(input)));
  assert.equal(cm.normalizeActiveTab('context'), bm.normalizeActiveTab('context'));
  assert.equal(cm.unifiedDebugDrawerEnabled({ capabilities: {} }), bm.unifiedDebugDrawerEnabled({ capabilities: {} }));

  const run = (src, mod) => {
    const log = [];
    const rt = loadRuntime({ src, mod, exprs: hookExprs(src), traceLog: log });
    log.length = 0;
    const results = [
      JSON.stringify(rt.api.bridgeUnifiedDebugDrawerField({ capabilities: {} })),
      rt.api.openUnifiedDebugDrawer({ tab: 'context' }),
      rt.api.closeUnifiedDebugDrawer({ restoreFocus: true }),
    ];
    rt.exprs.recovery({});
    rt.exprs.activity({ stopPropagation() {} });
    return { log, results: [...results, rt.calls.recovery, rt.calls.activity] };
  };
  const baseRun = run(baseJs, bm);
  const candRun = run(candJs, cm);
  assert.deepEqual(candRun.results, baseRun.results);
  assert.deepEqual(candRun.log, baseRun.log);
});

test('W17 selected answer keeps its run and never borrows current context', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc) });
  const codex = rt.env.state.codex;
  codex.threads[0].inputSources.push({ kind: 'file', label: 'live sample' });
  const run = (runId, label) => ({ localThreadId: 'th-1', conversationId: 'conversation', runId,
    contextPackets: [{ label, packetId: label, deliveryStatus: 'sent-to-app-server' }] });
  codex.chatProtocol.runs = { first: run('first', 'selected sample'), second: run('second', 'later sample'),
    other: { ...run('first', 'other sample'), conversationId: 'other' } };
  const link = makeOpener(rt, { data: { runId: 'first', conversationId: 'conversation' } });
  rt.enable();
  rt.exprs.activity({ altKey: true, currentTarget: link, stopPropagation() {} });
  assert.match(rt.drawer().textContent, /selected sample/);
  assert.doesNotMatch(rt.drawer().textContent, /later sample|other sample|live sample/);
  codex.activeThreadId = 'other thread';
  codex.threads.push({ id: codex.activeThreadId });
  codex.chatProtocol.runs.duplicate = { ...run('first', 'wrong thread sample'), localThreadId: codex.activeThreadId };
  byTest(rt.drawer(), 'unified-debug-refresh')[0].dispatch('click');
  assert.match(rt.drawer().textContent, /selected sample/);
  assert.doesNotMatch(rt.drawer().textContent, /wrong thread sample/);
  delete codex.chatProtocol.runs.first;
  byTest(rt.drawer(), 'unified-debug-refresh')[0].dispatch('click');
  assert.match(rt.drawer().textContent, /선택한 실행 자료가 없습니다/);
  assert.doesNotMatch(rt.drawer().textContent, /selected sample|later sample|other sample|live sample/);
});

test('W17 recovery falls through once after drawer render failure and resets open state', () => {
  const rt = loadRuntime({ exprs: hookExprs(jsSrc), mod: { ...Inspector,
    buildUnifiedDebugDrawerModel(input) { return { ...Inspector.buildUnifiedDebugDrawerModel(input), tabs: null }; },
  } });
  rt.enable();
  rt.exprs.recovery({ currentTarget: makeOpener(rt), stopPropagation() {} });
  assert.equal(rt.calls.recovery, 1);
  assert.equal(rt.drawer(), null);
  assert.equal(rt.root.getAttribute('data-egd-debug-drawer'), 'closed');
  assert.equal(rt.document.getElementById('egd-unified-debug-drawer-open').getAttribute('aria-expanded'), 'false');
  assert.equal(rt.api.closeUnifiedDebugDrawer(), false);
});

test('W17 review fix preserves bytes outside enabled sections and has no off-path effects', t => {
  const base = '674e1e685de2f5f645ddbb210028797c41519a90', fixed = '2846b7be854a5792ecdd4dc9dd4cb2ee5647690d';
  let before, after;
  try { before = gitShow(base, JS_REL); after = gitShow(fixed, JS_REL); }
  catch (error) { if (error?.code === 'EGUARD') return t.skip('git blocked by gate-d'); throw error; }
  const withoutSections = src => removeBlock(src).replace(/\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-END/, '');
  const oldCall = "unifiedDebugEntryOpen('answerActivity', ev, onOpenActivity)";
  const newCall = "unifiedDebugEntryOpen('answerActivity', ev, onOpenActivity, thread)";
  assert.equal(after.split(newCall).length, 2);
  assert.equal(withoutSections(after.replace(newCall, oldCall)), withoutSections(before));
  for (const rel of ['helper/codex-bridge-server.mjs', 'helper/egdesk-real-engine-check.mjs', 'overlay/CSS/eg-desk-surface.uc.css']) {
    assert.equal(gitShow(fixed, rel), gitShow(base, rel));
  }
  for (const src of [before, after]) {
    const log = [], rt = loadRuntime({ src, traceLog: log, exprs: hookExprs(src) });
    log.length = 0;
    assert.deepEqual(rt.api.bridgeUnifiedDebugDrawerField({ capabilities: {} }), {});
    assert.equal(rt.api.openUnifiedDebugDrawer({ tab: 'context' }), false);
    rt.exprs.activity({ stopPropagation() {} });
    rt.exprs.recovery({});
    assert.deepEqual([rt.calls.activity, rt.calls.recovery], [1, 1]);
    assert.deepEqual(log, []);
  }
});

test('W10 review follow-up keeps the off-path sender and the rest of the surface byte-identical', t => {
  const base = '46f180d38e386a43eeb6f434154782daa5012ddb', fixed = '5b6368702949df2f24b92599ed425367784727c2';
  let before, after;
  try { before = gitShow(base, JS_REL); after = gitShow(fixed, JS_REL); }
  catch (error) { if (error?.code === 'EGUARD') return t.skip('git blocked by gate-d'); throw error; }
  const withoutBriefing = src => src.replace(/\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-CANVASBRIEFING-JS-END/, '');
  const inactive = withoutBriefing(after)
    .replace("      const origins = typeof canvasAnswerBriefingOn === 'function' && canvasAnswerBriefingOn() ? new Map() : null;\n", '')
    .replace('        const origin = origins && canvasAnswerBriefingCaptureOrigin(source);\n', '')
    .replace('        if (origin) origins.set(source, origin());\n', '')
    .replace('InputContext.capturedInputReference(origins?.get(source) || source,', 'InputContext.capturedInputReference(source,');
  assert.equal(inactive, withoutBriefing(before));
  for (const ref of [base, fixed]) {
    const log = [], src = gitShow(ref, JS_REL), rt = loadRuntime({ src, traceLog: log, exprs: hookExprs(src) });
    log.length = 0;
    assert.equal(rt.api.openUnifiedDebugDrawer({ tab: 'diagnostics' }), false);
    assert.deepEqual(log, []);
  }
});
