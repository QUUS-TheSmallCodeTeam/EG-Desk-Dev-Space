// S11 (EGDESK_PROGRESSIVE_DISCLOSURE, default off): unit tests, surface runtime tests,
// CSS/static/rules/hygiene guards, and git-show off-path byte-identity proof comparing
// BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'aa7d942b7f90776c3d97b03a59cd1dc38688568c';
const CANDIDATE_COMMIT = '09fab7646521b2fc864bdef8d509ff91e4272e6b';
const POLISH_BASE_COMMIT = '705da1a17ebc75c311ab3e41796e56edc8816336';
const POLISH_CANDIDATE_COMMIT = '172858355847063ba14a9583a7cc2173f9a4fe9f';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const MODULE_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs');
const DOC_PATH = path.join(APP_DIR, 'docs/design/EGDESK_PROGRESSIVE_DISCLOSURE.md');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const modSrc = fs.readFileSync(MODULE_PATH, 'utf8').replace(/\r\n/g, '\n');
const docSrc = fs.readFileSync(DOC_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END');
  assert.ok(begin > 0 && end > begin, 'PROGRESSIVEDISCLOSURE JS block must exist');
  return src.slice(begin, end);
}

function makeFakeEl(tag, props = {}, ...children) {
  const attrs = new Map();
  const classSet = new Set();
  const dataset = {};
  const node = {
    tagName: tag.toUpperCase(),
    id: props.id || '',
    title: props.title || '',
    textContent: '',
    tabIndex: props.tabindex != null ? Number(props.tabindex) : 0,
    onclick: props.onclick || null,
    children: [],
    parentNode: null,
    dataset,
    attrs,
    classList: {
      add: (...cs) => cs.forEach(c => classSet.add(c)),
      remove: (...cs) => cs.forEach(c => classSet.delete(c)),
      contains: c => classSet.has(c),
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) {
      if (!child) return child;
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    remove() {
      if (!node.parentNode) return;
      node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
    },
    get previousElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx > 0 ? node.parentNode.children[idx - 1] : null;
    },
    get nextElementSibling() {
      if (!node.parentNode) return null;
      const idx = node.parentNode.children.indexOf(node);
      return idx >= 0 && idx + 1 < node.parentNode.children.length ? node.parentNode.children[idx + 1] : null;
    },
    focus() { node._focused = true; },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim());
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          const matched = parts.some(p => {
            if (p.startsWith('.')) return ch.classList.contains(p.slice(1));
            return false;
          });
          if (matched) out.push(ch);
          walk(ch);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  if (props.class) {
    for (const c of String(props.class).split(/\s+/).filter(Boolean)) classSet.add(c);
  }
  for (const [k, v] of Object.entries(props)) {
    if (['id', 'class', 'title', 'onclick', 'data', 'tabindex'].includes(k) || v == null) continue;
    node.setAttribute(k, v);
  }
  if (props.data && typeof props.data === 'object') {
    for (const [k, v] of Object.entries(props.data)) {
      dataset[k] = String(v);
      node.setAttribute(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const ch of children.flat()) {
    if (ch == null) continue;
    if (typeof ch === 'string') node.textContent += ch;
    else node.appendChild(ch);
  }
  return node;
}

function createSurfaceRuntime({ virtualOn = true, initialPref = null, initialBrowserFocus = true, cards = [] } = {}) {
  const root = makeFakeEl('html');
  const prefs = new Map(initialPref != null ? [[PD.PROGRESSIVE_DISCLOSURE_PREF, initialPref]] : []);
  const prefWrites = [];
  let lookOn = virtualOn;
  let dockMenu = null;
  let activeElement = null;
  const docListeners = [];

  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => { prefWrites.push(['set', k, v]); prefs.set(k, v); },
      clearUserPref: k => { prefWrites.push(['clear', k]); prefs.delete(k); },
    },
  });
  const state = {
    surface: { initialBrowserFocus },
    codex: { engines: null, threads: [] },
  };
  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    getElementById: id => (id === 'egd-dock-menu' ? dockMenu : null),
    querySelectorAll: sel => (sel === '.egd-canvas-card' ? cards : []),
    addEventListener: (type, fn, capture = false) => { docListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener: (type, fn, capture = false) => {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const el = (tag, props = {}, ...children) => makeFakeEl(tag, props, ...children);
  const deskIcon = name => makeFakeEl('span', { class: `egd-icon-${name}` });
  const ChromeUtils = { importESModule: () => PD };
  const designVirtualWatch = { isOn: () => lookOn };
  const block = extractJsBlock(jsSrc);
  const api = new Function(
    'ChromeUtils', 'servicesRef', 'state', 'document', 'el', 'deskIcon', 'designVirtualWatch', 'ChatState', 'TAG', 'console',
    `${block}
    return {
      PROGRESSIVE_DISCLOSURE_ROOT_CLASS,
      progressiveDisclosureEnabled,
      progressiveDisclosureOn,
      progressiveDisclosureMountDockMenu,
      progressiveDisclosureSyncDockMenu,
      progressiveDisclosureHandleDockMenuKey,
      progressiveDisclosureOnSignal,
      progressiveDisclosureSyncEngines,
      progressiveDisclosureMarkEngineChip,
      progressiveDisclosureNoteMemoryEvent,
      bridgeProgressiveDisclosureField,
    };`
  )(ChromeUtils, servicesRef, state, document, el, deskIcon, designVirtualWatch, ChatState, '[test]', console);

  function buildFakeDockMenu() {
    const menu = makeFakeEl('div', { id: 'egd-dock-menu', class: 'egd-dock-menu' });
    for (const id of ['shelf', 'ide', 'ontology', 'settings']) {
      menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item', data: { id } }));
    }
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-caption' }, 'draw'));
    const tools = makeFakeEl('div', { class: 'egd-dock-menu-tools' });
    tools.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-tool', data: { id: 'pencil' } }));
    menu.appendChild(tools);
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item egd-dock-menu-toggle', data: { id: 'annotations' } }));
    dockMenu = menu;
    return menu;
  }

  return {
    api, root, prefs, prefWrites, state, buildFakeDockMenu, docListeners,
    dispatchDocClick: target => {
      for (const l of docListeners.slice()) {
        if (l.type === 'click') l.fn({ target });
      }
    },
    setLookOn: v => { lookOn = v; },
    setActiveElement: node => { activeElement = node; },
    getDockMenu: () => dockMenu,
  };
}

// ---- A. Pure state model unit tests ----

test('S11 default state keeps all 4 advanced groups hidden and serializes to null', () => {
  const s = PD.normalizeProgressiveState(null);
  assert.equal(PD.isDefaultProgressiveState(s), true);
  assert.equal(PD.serializeProgressiveState(s), null);

  const d = PD.evaluateDisclosure(s);
  assert.deepEqual(d, {
    workspaceTools: false,
    engineControl: false,
    ontologyMap: false,
    diagnosticsDebug: false,
    expandedAll: false,
    revealedCount: 0,
    totalCount: 4,
    allRevealed: false,
  });

  // Broken or non-object JSON safely falls back to defaults
  for (const broken of [null, '', '{', '[]', '"on"', '{"deskEntered":-5}']) {
    assert.equal(PD.isDefaultProgressiveState(PD.parseProgressiveState(broken)), true);
  }
});

test('S11 natural usage milestones progressively unlock workspace, engine, ontology, and diagnostics groups', () => {
  let s = PD.normalizeProgressiveState(null);

  // Entering desk alone keeps Stage 0 calm
  s = PD.recordProgressiveSignal(s, 'desk_entered');
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, false);

  // 2 cards after desk entry unlocks workspaceTools (Terminal, IDE, Draw tools, Minimap)
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'memo' });
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, false);
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'browser' });
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, true);
  assert.equal(PD.evaluateDisclosure(s).engineControl, false);

  // 3 chat turns unlock engineControl
  s = PD.recordProgressiveSignal(s, 'chat_turn', { count: 3 });
  assert.equal(PD.evaluateDisclosure(s).engineControl, true);
  assert.equal(PD.evaluateDisclosure(s).ontologyMap, false);

  // 1 memory event unlocks ontologyMap (or 5 chat turns)
  s = PD.recordProgressiveSignal(s, 'memory_event');
  assert.equal(PD.evaluateDisclosure(s).ontologyMap, true);
  assert.equal(PD.evaluateDisclosure(s).diagnosticsDebug, false);

  // Sustained usage (deskEntered >= 2, chatTurnCount >= 8, cardCreatedCount >= 4) unlocks diagnosticsDebug
  s = PD.recordProgressiveSignal(s, 'desk_entered');
  s = PD.recordProgressiveSignal(s, 'chat_turn', { count: 5 });
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'browser' });
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'memo' });
  const final = PD.evaluateDisclosure(s);
  assert.equal(final.diagnosticsDebug, true);
  assert.equal(final.revealedCount, 4);
  assert.equal(final.allRevealed, true);
});

test('S11 direct actions and multi-engine readiness unlock their target group immediately', () => {
  const viaTerminal = PD.recordProgressiveSignal(null, 'card_created', { kind: 'terminal' });
  assert.equal(PD.evaluateDisclosure(viaTerminal).workspaceTools, true);

  const viaEngines = PD.recordProgressiveSignal(null, 'engines_synced', { readyCount: 2 });
  assert.equal(PD.evaluateDisclosure(viaEngines).engineControl, true);

  const viaOntology = PD.recordProgressiveSignal(null, 'ontology_opened');
  assert.equal(PD.evaluateDisclosure(viaOntology).ontologyMap, true);

  let viaSettings = PD.recordProgressiveSignal(null, 'card_created', { kind: 'settings' });
  assert.equal(PD.evaluateDisclosure(viaSettings).diagnosticsDebug, false);
  viaSettings = PD.recordProgressiveSignal(viaSettings, 'card_created', { kind: 'settings' });
  assert.equal(PD.evaluateDisclosure(viaSettings).diagnosticsDebug, true);
});

test('S11 escape hatch expands all 4 groups immediately and collapses back without losing milestones', () => {
  let s = PD.recordProgressiveSignal(null, 'desk_entered');
  s = PD.recordProgressiveSignal(s, 'chat_turn'); // unlocks workspaceTools only (1/4)
  let d = PD.evaluateDisclosure(s);
  assert.equal(d.revealedCount, 1);
  let view = PD.disclosureEscapeHatchView(d);
  assert.equal(view.checked, false);
  assert.equal(view.label, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeExpandLabel);
  assert.equal(view.detail, `1/4 ${PD.PROGRESSIVE_DISCLOSURE_COPY.escapeCountSuffix}`);

  // Expand all
  s = PD.recordProgressiveSignal(s, 'toggle_expanded');
  d = PD.evaluateDisclosure(s);
  assert.equal(d.allRevealed, true);
  assert.equal(d.expandedAll, true);
  view = PD.disclosureEscapeHatchView(d);
  assert.equal(view.checked, true);
  assert.equal(view.label, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseLabel);
  assert.equal(view.detail, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeAllOpenDetail);

  // Collapse back: workspaceTools milestone stays unlocked
  s = PD.recordProgressiveSignal(s, 'toggle_expanded');
  d = PD.evaluateDisclosure(s);
  assert.equal(d.expandedAll, false);
  assert.equal(d.workspaceTools, true);
  assert.equal(d.diagnosticsDebug, false);
});

test('S11 passive derivation preserves returning users existing stage instead of regressing to Stage 0', () => {
  const merged = PD.mergePassiveProgressiveState(null, {
    deskVisible: true,
    cardCount: 3,
    chatTurnCount: 4,
    memoryEventCount: 1,
    readyEngineCount: 2,
    hasTerminalOrIde: false,
    hasOntologyCard: false,
  });
  const d = PD.evaluateDisclosure(merged);
  assert.equal(d.workspaceTools, true);
  assert.equal(d.engineControl, true);
  assert.equal(d.ontologyMap, true);
  assert.equal(d.diagnosticsDebug, false);
});

test('S11-fix regression: countReadyEngines recognizes real /v1/state { id, status: "ready", installed: true } schema', () => {
  const realThreeReady = [
    { id: 'codex', status: 'ready', installed: true },
    { id: 'claude', status: 'ready', installed: true },
    { id: 'antigravity', status: 'ready', installed: true },
  ];
  assert.equal(PD.countReadyEngines(realThreeReady), 3);

  const realTwoReady = [
    { id: 'codex', status: 'ready', installed: true },
    { id: 'claude', status: ' READY ', installed: true },
    { id: 'antigravity', status: 'offline', installed: false },
  ];
  assert.equal(PD.countReadyEngines(realTwoReady), 2);

  const mergedTwo = PD.mergePassiveProgressiveState(null, { readyEngineCount: PD.countReadyEngines(realTwoReady) });
  assert.equal(mergedTwo.multiEngineReady, true);
  assert.equal(PD.evaluateDisclosure(mergedTwo).engineControl, true);

  const onlyOneReady = [
    { id: 'codex', status: 'ready', installed: true },
    { id: 'claude', status: 'unauthenticated', installed: true },
    { id: 'antigravity', status: 'offline', installed: false },
  ];
  assert.equal(PD.countReadyEngines(onlyOneReady), 1);
  const mergedOne = PD.mergePassiveProgressiveState(null, { readyEngineCount: PD.countReadyEngines(onlyOneReady) });
  assert.equal(mergedOne.multiEngineReady, false);
  assert.equal(PD.evaluateDisclosure(mergedOne).engineControl, false);

  // Legacy boolean schema continues to work
  assert.equal(PD.countReadyEngines([{ available: true }, { selectable: true }]), 2);
});

// ---- B. Surface runtime integration tests ----

test('S11 surface runtime: off path and look-off path leave zero class, attributes, prefs, or DOM changes', () => {
  const r = createSurfaceRuntime({ virtualOn: true });
  assert.deepEqual(r.api.bridgeProgressiveDisclosureField({ capabilities: {} }), {});
  assert.equal(r.api.progressiveDisclosureOn(), false);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(r.prefWrites.length, 0);

  const menu = r.buildFakeDockMenu();
  r.api.progressiveDisclosureMountDockMenu(menu);
  assert.equal(menu.querySelector('.egd-pd-escape-toggle'), null);

  // Capability on, but designVirtualWatch off => still inactive
  r.setLookOn(false);
  assert.deepEqual(r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } }), { progressiveDisclosureUi: true });
  assert.equal(r.api.progressiveDisclosureOn(), false);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(r.prefWrites.length, 0);
});

test('S11 surface runtime: active path syncs root attributes, pref persistence, escape hatch, keyboard nav, and clean teardown', () => {
  const r = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  assert.deepEqual(
    r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] }),
    { progressiveDisclosureUi: true }
  );
  assert.equal(r.api.progressiveDisclosureOn(), true);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), true);
  assert.equal(r.root.getAttribute('data-egd-pd'), 'on');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-debug'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-expanded'), '0');

  // Mount Dock [새 카드] menu: escape hatch added, drawing section marked
  const menu = r.buildFakeDockMenu();
  r.api.progressiveDisclosureMountDockMenu(menu);
  const toggle = menu.querySelector('.egd-pd-escape-toggle');
  assert.ok(toggle, 'escape hatch toggle mounted inside #egd-dock-menu');
  assert.equal(toggle.getAttribute('data-testid'), 'progressive-disclosure-toggle');
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(menu.querySelector('.egd-dock-menu-toggle').classList.contains('egd-pd-draw-section'), true);

  // Keyboard nav skips undisclosed items (ide, ontology, draw tools, annotations toggle)
  const shelfItem = menu.children.find(c => c.dataset?.id === 'shelf');
  const settingsItem = menu.children.find(c => c.dataset?.id === 'settings');
  r.setActiveElement(shelfItem);
  let prevented = false;
  const handled = r.api.progressiveDisclosureHandleDockMenuKey(
    { key: 'ArrowDown', preventDefault: () => { prevented = true; }, stopPropagation: () => {} },
    menu
  );
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(settingsItem._focused, true, 'ArrowDown jumps from shelf directly to settings, skipping undisclosed ide & ontology');

  // Click escape hatch => all 4 groups open immediately and persist to pref
  toggle.onclick();
  assert.equal(r.root.getAttribute('data-egd-pd-expanded'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-debug'), '1');
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  assert.ok(r.prefs.has(PD.PROGRESSIVE_DISCLOSURE_PREF), 'persisted to pref');

  // Turning capability off cleans up root class, attributes, and escape hatch DOM
  r.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(menu.querySelector('.egd-pd-escape-toggle'), null);
  assert.equal(r.docListeners.length, 0, 'capture click listener removed on teardown');
});

test('S11-fix surface runtime: 5 behavioral signals (chat_turn, memory_event, ontology_opened, debug_opened, engines_synced) unlock milestones only when flag is on', () => {
  // Off path: zero listeners, zero signals applied
  const offRun = createSurfaceRuntime({ virtualOn: true });
  offRun.api.bridgeProgressiveDisclosureField({
    capabilities: {},
    engines: [
      { id: 'codex', status: 'ready', installed: true },
      { id: 'claude', status: 'ready', installed: true },
    ],
  });
  assert.equal(offRun.docListeners.length, 0);
  assert.equal(offRun.api.progressiveDisclosureSyncEngines([{ id: 'codex', status: 'ready' }, { id: 'claude', status: 'ready' }]), null);
  assert.equal(offRun.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1'), null);
  assert.equal(offRun.prefWrites.length, 0);

  // Active path: real /v1/state 2+ ready engines unlocks engineControl via multiEngineReady
  const r = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  r.api.bridgeProgressiveDisclosureField({
    capabilities: { progressiveDisclosure: true },
    engines: [{ id: 'codex', status: 'ready', installed: true }],
    threads: [],
  });
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '0');
  assert.equal(r.docListeners.length, 1, 'capture click listener bound when active');
  assert.equal(r.docListeners[0].capture, true);

  // 1) engines_synced with real schema 2+ ready unlocks engineControl
  r.api.progressiveDisclosureSyncEngines([
    { id: 'codex', status: 'ready', installed: true },
    { id: 'claude', status: 'ready', installed: true },
    { id: 'antigravity', status: 'ready', installed: true },
  ]);
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '1');
  assert.equal(JSON.parse(r.prefs.get(PD.PROGRESSIVE_DISCLOSURE_PREF)).multiEngineReady, true);

  // 2) chat_turn advances chatTurnCount and unlocks workspaceTools after desk_entered
  r.api.progressiveDisclosureOnSignal('desk_entered');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '0');
  r.api.progressiveDisclosureOnSignal('chat_turn');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(JSON.parse(r.prefs.get(PD.PROGRESSIVE_DISCLOSURE_PREF)).chatTurnCount, 1);

  // 3) memory_event deduplicates per key and unlocks ontologyMap
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '0');
  r.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1');
  r.api.progressiveDisclosureNoteMemoryEvent('receipt/c1/a1'); // duplicate render ignored
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '1');
  assert.equal(JSON.parse(r.prefs.get(PD.PROGRESSIVE_DISCLOSURE_PREF)).memoryEventCount, 1);

  // 4) ontology_opened directly unlocks ontologyMap in fresh runtime
  const r2 = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  r2.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  assert.equal(r2.root.getAttribute('data-egd-pd-ontology'), '0');
  r2.api.progressiveDisclosureOnSignal('ontology_opened');
  assert.equal(r2.root.getAttribute('data-egd-pd-ontology'), '1');

  // 5) debug_opened triggered by clicking .egd-ontology-human-debug-btn (or nested span), ignored for unrelated clicks
  assert.equal(r2.root.getAttribute('data-egd-pd-debug'), '0');
  const otherBtn = makeFakeEl('button', { class: 'egd-other-btn' });
  r2.dispatchDocClick(otherBtn);
  assert.equal(r2.root.getAttribute('data-egd-pd-debug'), '0');
  const debugBtn = makeFakeEl('button', { class: 'egd-ontology-human-debug-btn' });
  const innerSpan = makeFakeEl('span');
  debugBtn.appendChild(innerSpan);
  r2.dispatchDocClick(innerSpan);
  assert.equal(r2.root.getAttribute('data-egd-pd-debug'), '1');
});

test('S11-fix static wiring guard: overlay hooks wire chat_turn, memory_event, ontology_opened, debug_opened, and engines_synced behind default-off guards', () => {
  assert.match(jsSrc, /run\.completed[\s\S]{0,160}progressiveDisclosureOnSignal\('chat_turn'\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /progressiveDisclosureNoteMemoryEvent\(`receipt\/.*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /progressiveDisclosureNoteMemoryEvent\(`chip\/.*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /function openOntologyConcept[\s\S]{0,600}progressiveDisclosureOnSignal\('ontology_opened'\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /function openOntologyRecord[\s\S]{0,2000}progressiveDisclosureOnSignal\('ontology_opened'\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(jsSrc, /progressiveDisclosureSyncEngines\(patch\.engines\).*EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);
  assert.match(extractJsBlock(jsSrc), /\.egd-ontology-human-debug-btn[\s\S]{0,220}progressiveDisclosureOnSignal\('debug_opened'\)/);
});

// ---- C. Static, rules, CSS token, design doc, and hygiene guards ----

test('static guards: BRIDGE_COMPOSITION, capability, V9 hook scope, designVirtualWatch, copy constant, CSS tokens, doc, and hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PROGRESSIVE_DISCLOSURE'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_PROGRESSIVE_DISCLOSURE\) \? \{ progressiveDisclosure: true \} : \{\}/);

  // V9 hook scope check
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);

  // Pinned first line of onCodexChange intact
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // JS block uses designVirtualWatch?.isOn?.(), zero hardcoded Korean in code lines
  const jsBlock = extractJsBlock(jsSrc);
  assert.match(jsBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  const jsCodeOnly = jsBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(jsCodeOnly, /[가-힣]/, 'no hardcoded Korean in surface JS block; all copy lives in PROGRESSIVE_DISCLOSURE_COPY');

  // Single copy constant in pure module
  assert.match(modSrc, /export const PROGRESSIVE_DISCLOSURE_COPY = Object\.freeze\(/);
  assert.equal(Object.isFrozen(PD.PROGRESSIVE_DISCLOSURE_COPY), true);

  // CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'CSS flag block sits before virtual design');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict CSS token & Do-Not rules
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no bounce/overshoot easing');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual/, 'no virtual-look class reference before virtual marker');

  // Accessibility rules & reduced-motion twin
  assert.match(cssNoComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]/);

  // Design memo covers required topics and coexistence with all 5 flags
  for (const required of [
    'EGDESK_PROGRESSIVE_DISCLOSURE',
    'EGDESK_AMBIENT_DESK_CHROME',
    'EGDESK_ONTOLOGY_HUMAN_MAP',
    'EGDESK_DESK_REVEAL_TRANSITION',
    'EGDESK_DESK_OBJECT_PHYSICS',
    'EGDESK_AGENT_ONSITE_PRESENCE',
    'workspaceTools',
    'engineControl',
    'ontologyMap',
    'diagnosticsDebug',
  ]) {
    assert.ok(docSrc.includes(required), `design memo mentions ${required}`);
  }

  // Hygiene: no em-dash or home path
  for (const text of [jsBlock, cssBlock, modSrc, docSrc]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('off-path byte-identity (git show B vs pinned implementation commit): all unflagged bytes match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  for (const untouched of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'scripts/egdesk-round-m-off-path.test.mjs',
  ]) {
    assert.equal(gitShow(CANDIDATE_COMMIT, untouched), gitShow(BASE_COMMIT, untouched), `${untouched} byte-identical to B`);
  }

  const stripSurfacePd = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurfacePd(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfacePd(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside EGDESK_PROGRESSIVE_DISCLOSURE is byte-identical to B'
  );
});

// ---- E. S11-polish P7 engine-chip error exception & S10-S11-polish git-show off-path proof ----

test('S11-polish unit: isEngineChipErrorState detects P7 engine error/warning/login-required states without false positives', () => {
  // Healthy Codex (even when unused Antigravity is notInstalled) -> false
  const healthyCodex = {
    connected: true,
    error: null,
    bridgeError: null,
    authStatus: { isLoggedIn: true },
    engines: [
      { id: 'codex', status: 'ready', installed: true },
      { id: 'antigravity', status: 'notInstalled', installed: false },
    ],
  };
  assert.equal(PD.isEngineChipErrorState({ id: 't1', engineId: 'codex' }, healthyCodex, { engineId: 'codex', ready: true, reason: null }), false);

  // Healthy Antigravity even when Codex is logged out (while bridge stays connected) -> false
  const healthyAgy = {
    connected: true,
    authStatus: { isLoggedIn: false },
    engines: [
      { id: 'codex', status: 'loginRequired', installed: true },
      { id: 'antigravity', status: 'ready', installed: true, profiles: [{ id: 'agy-1', active: true, auth: { status: 'signedIn' } }] },
    ],
  };
  assert.equal(PD.isEngineChipErrorState({ id: 't2', engineId: 'antigravity' }, healthyAgy, { engineId: 'antigravity', ready: true, reason: null }), false);
  // Bridge disconnected (connected === false) triggers P7 error state for non-Codex engines too
  assert.equal(PD.isEngineChipErrorState({ id: 't2', engineId: 'antigravity' }, { ...healthyAgy, connected: false }, { engineId: 'antigravity', ready: true, reason: null }), true);

  // P7 factual error / warning / login-required / disconnected states -> true
  assert.equal(PD.isEngineChipErrorState({ id: 't1', engineId: 'codex' }, { ...healthyCodex, authStatus: { isLoggedIn: false } }), true);
  assert.equal(PD.isEngineChipErrorState({ id: 't1', engineId: 'codex' }, { ...healthyCodex, connected: false }), true);
  assert.equal(PD.isEngineChipErrorState({ id: 't1', engineId: 'codex' }, { ...healthyCodex, error: 'Codex failure' }), true);
  assert.equal(PD.isEngineChipErrorState({ id: 't2', engineId: 'antigravity' }, { ...healthyAgy, bridgeError: 'Bridge offline' }), true);
  assert.equal(PD.isEngineChipErrorState({ id: 't2', engineId: 'antigravity' }, healthyAgy, { engineId: 'antigravity', ready: false, reason: 'Login required' }), true);

  for (const status of ['loginRequired', 'offline', 'error', 'warning', 'warn', 'unauthenticated', 'notInstalled', 'versionUnsupported', 'disabled']) {
    assert.equal(
      PD.isEngineChipErrorState({ id: 't3', engineId: 'claude' }, { engines: [{ id: 'claude', status }] }),
      true,
      `status ${status} must trigger P7 engine-chip error state`,
    );
  }
  assert.equal(
    PD.isEngineChipErrorState({ id: 't3', engineId: 'claude' }, { engines: [{ id: 'claude', status: 'ready', statusReason: 'CLAUDE_API_KEY_DETECTED' }] }),
    true,
  );
  assert.equal(
    PD.isEngineChipErrorState({ id: 't3', engineId: 'claude' }, { engines: [{ id: 'claude', status: 'ready', profiles: [{ id: 'p1', active: true, auth: { status: 'signedOut' } }] }] }),
    true,
  );
});

test('S11-polish surface runtime: progressiveDisclosureMarkEngineChip marks data-egd-engine-error only when active and in P7 error state', () => {
  const errCodex = {
    connected: true,
    authStatus: { isLoggedIn: false },
    engines: [{ id: 'codex', status: 'loginRequired', installed: true }],
  };
  const okCodex = {
    connected: true,
    authStatus: { isLoggedIn: true },
    engines: [{ id: 'codex', status: 'ready', installed: true }],
  };
  const thread = { id: 'room-1', engineId: 'codex' };

  // Flag OFF: never touches chip attributes even during an engine error
  const offRun = createSurfaceRuntime({ virtualOn: true });
  offRun.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  const offChip = makeFakeEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  offRun.api.progressiveDisclosureMarkEngineChip(offChip, thread, errCodex);
  assert.equal(offChip.getAttribute('data-egd-engine-error'), null, 'off path writes zero attributes');

  // Flag ON (Stage 0, data-egd-pd-engine="0"):
  const onRun = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  onRun.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: okCodex.engines, threads: [] });
  assert.equal(onRun.root.getAttribute('data-egd-pd-engine'), '0');

  // Healthy engine -> no error attribute (remains hidden by Group 2)
  const chip = makeFakeEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  onRun.api.progressiveDisclosureMarkEngineChip(chip, thread, okCodex);
  assert.equal(chip.getAttribute('data-egd-engine-error'), null);

  // Login required / error -> data-egd-engine-error="true" (exempt from hiding by Group 2 CSS)
  onRun.api.progressiveDisclosureMarkEngineChip(chip, thread, errCodex);
  assert.equal(chip.getAttribute('data-egd-engine-error'), 'true');

  // Recovery back to ready clears attribute
  onRun.api.progressiveDisclosureMarkEngineChip(chip, thread, okCodex);
  assert.equal(chip.getAttribute('data-egd-engine-error'), null);
});

test('S11-polish CSS & static guard: Group 2 preserves .egd-codex-engine-chip in P7 error/warning/login-required states', () => {
  assert.match(jsSrc, /progressiveDisclosureMarkEngineChip\(engineChip, thread, codex\); \/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)/);

  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */');
  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */'.length);
  const group2Match = cssBlock.match(/:root\.egd-progressive-disclosure\[data-egd-pd="on"\]\[data-egd-pd-engine="0"\]\s+\.egd-codex-engine-chip:not\(([^)]+)\)\s*\{\s*display:\s*none;\s*\}/);
  assert.ok(group2Match, 'Group 2 engine-chip hide rule must exist inside EGDESK_PROGRESSIVE_DISCLOSURE block');

  const exclusions = group2Match[1].split(',').map(s => s.trim());
  for (const required of [
    '.egd-codex-engine-chip-open',
    '[aria-expanded="true"]',
    '[data-egd-engine-error="true"]',
    '[data-egd-attention="true"]',
    '[data-state="error"]',
    '[data-state="warn"]',
    '[data-state="warning"]',
    '[data-state="unavailable"]',
    '[data-state="login-required"]',
    '.is-error',
    '.is-warning',
  ]) {
    assert.ok(exclusions.includes(required), `Group 2 :not(...) must exempt ${required}`);
  }
});

test('S10-S11-polish off-path byte-identity (git show 705da1a1 vs pinned implementation commit): all unflagged bytes and MCP_LIVE-off outputs match B byte-for-byte', async (t) => {
  if (/^0+$/.test(POLISH_CANDIDATE_COMMIT)) return t.skip('POLISH_CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(POLISH_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(POLISH_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${POLISH_BASE_COMMIT} / ${POLISH_CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected flagged production files changed outside test files
  const changed = execFileSync('git', ['diff', '--name-only', POLISH_BASE_COMMIT, POLISH_CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter(f => !f.endsWith('.test.mjs')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/antigravity-card-mcp-server.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskProgressiveDisclosure.sys.mjs',
  ]);

  // 2. Core/unflagged files remain byte-identical to POLISH_BASE_COMMIT
  for (const untouched of [
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
    'helper/antigravity-engine-bridge.mjs',
  ]) {
    assert.equal(gitShow(POLISH_CANDIDATE_COMMIT, untouched), gitShow(POLISH_BASE_COMMIT, untouched), `${untouched} byte-identical to B`);
  }

  // 3. eg-desk-surface.uc.css outside EGDESK_PROGRESSIVE_DISCLOSURE block is byte-identical to B
  const stripCssPd = src => src.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE \*\//,
    '',
  );
  assert.equal(
    stripCssPd(gitShow(POLISH_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssPd(gitShow(POLISH_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside EGDESK_PROGRESSIVE_DISCLOSURE matches B byte-for-byte',
  );

  // 4. eg-desk-surface.uc.js outside EGDESK_PROGRESSIVE_DISCLOSURE block & default-off hooks is byte-identical to B
  const stripSurfacePd = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurfacePd(gitShow(POLISH_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurfacePd(gitShow(POLISH_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside EGDESK_PROGRESSIVE_DISCLOSURE matches B byte-for-byte',
  );

  // 5. Materialize helper/antigravity-card-mcp-server.mjs from git show B vs pinned commit and prove MCP_LIVE-off outputs are byte-for-byte identical
  const tmpRoot = process.env.TMPDIR || os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(tmpRoot, 's10-s11-off-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

  function materialize(ref, subDir, entry) {
    const seen = new Set();
    const copy = rel => {
      if (seen.has(rel)) return;
      seen.add(rel);
      const src = gitShow(ref, rel);
      const dest = path.join(workDir, subDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, src, 'utf8');
      for (const m of src.matchAll(/\bfrom\s+['"](\.\.?\/[^'"]+\.mjs)['"]/g)) {
        copy(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
      }
    };
    copy(entry);
    return path.join(workDir, subDir, entry);
  }

  const baseMcpPath = materialize(POLISH_BASE_COMMIT, 'base', 'helper/antigravity-card-mcp-server.mjs');
  const candMcpPath = materialize(POLISH_CANDIDATE_COMMIT, 'cand', 'helper/antigravity-card-mcp-server.mjs');
  const baseMod = await import(pathToFileURL(baseMcpPath).href);
  const candMod = await import(pathToFileURL(candMcpPath).href);

  const deskFixture = {
    current: () => ({
      state: {
        cards: [
          { id: 'c-br', type: 'browser', title: 'Docs', runtimeState: { uri: 'https://docs.example.test/page', title: 'Docs' } },
          { id: 'c-auth', type: 'browser', title: 'Sign in', runtimeState: { uri: 'https://accounts.google.com/signin/v2', title: 'Sign in' } },
          { id: 'c-memo', type: 'memo', title: 'Note', runtimeState: { text: 'Hello memo' } },
        ],
        memos: [{ id: 'm-standalone', title: 'Standalone', text: 'Standalone body' }],
      },
    }),
  };
  const screenFixture = {
    windows: [
      { id: 'c-br', kind: 'browser', title: 'Docs', board: 'Main', focused: true, selected: false },
      { id: 'w-only', kind: 'terminal', title: 'Term', focused: false, selected: false },
    ],
  };

  const baseReader = baseMod.createEgdeskReadOnlyCardReader({ getDeskStore: () => deskFixture, getScreenSnapshot: () => screenFixture });
  const candReader = candMod.createEgdeskReadOnlyCardReader({ getDeskStore: () => deskFixture, getScreenSnapshot: () => screenFixture });

  assert.equal(
    JSON.stringify(await candReader.listCards({ threadId: 't1' })),
    JSON.stringify(await baseReader.listCards({ threadId: 't1' })),
    'egdesk_list_cards with MCP_LIVE off is byte-for-byte identical to B',
  );
  for (const id of ['c-br', 'c-auth', 'c-memo', 'm-standalone', 'w-only']) {
    assert.equal(
      JSON.stringify(await candReader.readCard(id, { threadId: 't1' })),
      JSON.stringify(await baseReader.readCard(id, { threadId: 't1' })),
      `egdesk_read_card(${id}) with MCP_LIVE off is byte-for-byte identical to B`,
    );
  }
});
