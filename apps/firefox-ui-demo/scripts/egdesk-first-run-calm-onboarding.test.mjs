// W12 (EGDESK_FIRST_RUN_CALM_ONBOARDING, default off): unit tests, surface runtime tests,
// CSS/static/rules/hygiene guards, and git-show off-path byte-identity proof comparing
// BASE_COMMIT vs pinned CANDIDATE_COMMIT (safely skipped under gate-d.sh EGUARD).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import * as ShowNotTell from '../overlay/resources/EGDeskShowNotTell.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'e0fcbb1cc6a1865d4aa94f2a8abfb953f24d0a9f';
const CANDIDATE_COMMIT = 'f4052df7fc0646fbbcc43765cda96844e57444e1';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const SHOW_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskShowNotTell.sys.mjs');
const FIRST_RUN_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskFirstRun.sys.mjs');
const PD_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const showSrc = fs.readFileSync(SHOW_PATH, 'utf8').replace(/\r\n/g, '\n');
const firstRunSrc = fs.readFileSync(FIRST_RUN_PATH, 'utf8').replace(/\r\n/g, '\n');
const pdSrc = fs.readFileSync(PD_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractNamedJsBlock(src, name) {
  const beginMark = `  // EGD-DESIGN-V9-${name}-JS-BEGIN`;
  const endMark = `  // EGD-DESIGN-V9-${name}-JS-END`;
  const begin = src.indexOf(beginMark);
  const end = src.indexOf(endMark);
  assert.ok(begin > 0 && end > begin, `${name} JS block must exist`);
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
    hidden: Boolean(props.hidden),
    style: props.style ? { ...props.style } : {},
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
      if (k === 'id') node.id = String(v);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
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
    matches(sel) {
      return matchesSelector(node, sel);
    },
    closest(sel) {
      let cur = node;
      while (cur) {
        if (matchesSelector(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          if (matchesSelector(ch, sel)) out.push(ch);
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
    if (['id', 'class', 'title', 'hidden', 'style', 'data', 'onclick'].includes(k) || v == null) continue;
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

function matchesSimple(node, part) {
  if (!node || !part) return false;
  let rest = part.trim();
  const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
  if (tagMatch) {
    if (node.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  const tokens = rest.match(/#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]/g) || [];
  for (const tok of tokens) {
    if (tok.startsWith('#')) {
      if (node.id !== tok.slice(1)) return false;
    } else if (tok.startsWith('.')) {
      if (!node.classList.contains(tok.slice(1))) return false;
    } else if (tok.startsWith('[')) {
      const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(tok);
      if (!m) return false;
      const [, attr, val] = m;
      if (val === undefined) {
        if (!node.hasAttribute(attr)) return false;
      } else if (node.getAttribute(attr) !== val) {
        return false;
      }
    }
  }
  return true;
}

function matchesChain(node, selector) {
  const parts = selector.trim().split(/\s*>\s*/);
  if (parts.length > 1) {
    if (!matchesChain(node, parts[parts.length - 1])) return false;
    return node.parentNode ? matchesChain(node.parentNode, parts.slice(0, -1).join(' > ')) : false;
  }
  const desc = selector.trim().split(/\s+/);
  if (desc.length === 1) return matchesSimple(node, desc[0]);
  if (!matchesSimple(node, desc[desc.length - 1])) return false;
  const prefix = desc.slice(0, -1).join(' ');
  let cur = node.parentNode;
  while (cur) {
    if (matchesChain(cur, prefix)) return true;
    cur = cur.parentNode;
  }
  return false;
}

function matchesSelector(node, sel) {
  return String(sel || '').split(',').some(s => matchesChain(node, s.trim()));
}

function createSurfaceRuntime({ virtualOn = true, initialBrowserFocus = true, recoveryCount = 0 } = {}) {
  const root = makeFakeEl('html');
  const rail = makeFakeEl('div', { id: 'egd-desk-rail' });
  const minimapBtn = makeFakeEl('button', { class: 'egd-rail-icon', title: 'Minimap', 'aria-label': 'Minimap' });
  const deskMenuBtn = makeFakeEl('button', { id: 'egd-desk-menu-open', class: 'egd-rail-icon' });
  const recoveryBtn = makeFakeEl('button', { id: 'egd-recovery-open', class: 'egd-rail-icon', hidden: true });
  const resourceGadget = makeFakeEl('div', { class: 'egd-resource-gadget' });
  rail.appendChild(minimapBtn);
  rail.appendChild(deskMenuBtn);
  rail.appendChild(recoveryBtn);
  rail.appendChild(resourceGadget);

  const dock = makeFakeEl('div', { id: 'egd-dock' });
  const createBtn = makeFakeEl('button', { class: 'egd-dock-btn', data: { id: 'create' } });
  dock.appendChild(createBtn);

  const dockMenu = makeFakeEl('div', { id: 'egd-dock-menu', class: 'egd-dock-menu' });
  const terminalBtn = makeFakeEl('button', { class: 'egd-dock-menu-item', data: { id: 'terminal' } });
  const ontologyItem = makeFakeEl('button', { class: 'egd-dock-menu-item', data: { id: 'ontology' } });
  dockMenu.appendChild(terminalBtn);
  dockMenu.appendChild(ontologyItem);

  const engineChip = makeFakeEl('button', { class: 'egd-codex-engine-chip', data: { engine: 'codex' } });
  const firstEntryNotice = makeFakeEl('div', { id: 'egd-first-entry-notice' });
  const card = makeFakeEl('div', {
    id: 'card-browser-1',
    class: 'egd-canvas-card egd-browser-card',
    style: { left: '120px', top: '240px', width: '640px', height: '480px' },
  });

  // 5 empty-state places + loading & error states
  const boardEmpty = makeFakeEl('div', { class: 'egd-agenda-switch-empty' }, '저장한 Board가 없습니다');
  const memoThread = makeFakeEl('div', { class: 'egd-memo-thread' });
  const memoEmpty = makeFakeEl('p', { class: 'egd-memo-thread-empty' }, '아직 답글이 없습니다.');
  memoThread.appendChild(memoEmpty);
  const searchEmpty = makeFakeEl('div', { class: 'egd-rail-search-empty' }, '결과 없음');
  const ontologyEmpty = makeFakeEl('div', { class: 'egd-ontology-empty' }, '표시할 composite snapshot이 없습니다.');
  const ontologyLoading = makeFakeEl('div', { class: 'egd-ontology-loading' }, '온톨로지 그래프를 불러오는 중...');
  const ontologyError = makeFakeEl('div', { class: 'egd-ontology-error', role: 'alert' }, '불러오지 못했습니다.');
  const chatPureEmpty = makeFakeEl('div', { class: 'egd-codex-empty-state egd-codex-empty-state-dm', 'data-egd-show': 'true' });
  const chatAuthError = makeFakeEl('div', { class: 'egd-codex-empty-state egd-codex-empty-state-dm' },
    makeFakeEl('div', { class: 'egd-codex-auth-card' }, '로그인 필요'));

  for (const child of [
    rail, dock, dockMenu, engineChip, firstEntryNotice, card,
    boardEmpty, memoThread, searchEmpty, ontologyEmpty, ontologyLoading, ontologyError, chatPureEmpty, chatAuthError,
  ]) {
    root.appendChild(child);
  }

  let lookOn = virtualOn;
  const prefs = new Map();
  const winListeners = [];
  const docListeners = [];
  const scheduledTimers = [];
  const openedTools = [];
  let nextTimerId = 1;

  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => { prefs.set(k, v); },
      clearUserPref: k => { prefs.delete(k); },
    },
  });
  const state = {
    surface: { initialBrowserFocus, recoveryProtected: false, recoveryBackupKey: null, recoveryAcknowledged: false },
    codex: { engines: [], threads: [], activeThreadId: 'room-1', connected: true, authStatus: { isLoggedIn: true } },
  };
  const document = {
    documentElement: root,
    getElementById: id => root.querySelector(`#${id}`),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    addEventListener: (type, fn, capture = false) => { docListeners.push({ type, fn, capture: Boolean(capture) }); },
    removeEventListener: (type, fn, capture = false) => {
      const idx = docListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === Boolean(capture));
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const windowObj = {
    addEventListener: (type, fn, opt = false) => {
      const capture = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      winListeners.push({ type, fn, capture });
    },
    removeEventListener: (type, fn, opt = false) => {
      const capture = typeof opt === 'boolean' ? opt : Boolean(opt?.capture);
      const idx = winListeners.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };
  const fakeSetTimeout = (fn, ms) => {
    const id = nextTimerId++;
    scheduledTimers.push({ id, fn, ms, cleared: false });
    return id;
  };
  const fakeClearTimeout = id => {
    const row = scheduledTimers.find(t => t.id === id);
    if (row) row.cleared = true;
  };
  const el = (tag, props = {}, ...children) => makeFakeEl(tag, props, ...children);
  const deskIcon = name => makeFakeEl('span', { class: `egd-icon-${name}` });
  const ChromeUtils = {
    importESModule: uri => {
      if (uri.includes('EGDeskProgressiveDisclosure')) return PD;
      if (uri.includes('EGDeskFirstRun')) return FirstRun;
      if (uri.includes('EGDeskShowNotTell')) return ShowNotTell;
      throw new Error(`unexpected import ${uri}`);
    },
  };
  const designVirtualWatch = { isOn: () => lookOn };
  const recoveryStore = () => ({ list: () => Array.from({ length: recoveryCount }, (_, i) => ({ key: `rec-${i}` })) });

  const pdBlock = extractNamedJsBlock(jsSrc, 'PROGRESSIVEDISCLOSURE');
  const w12Block = extractNamedJsBlock(jsSrc, 'FIRSTRUNCALMONBOARDING');
  const api = new Function(
    'ChromeUtils', 'servicesRef', 'state', 'document', 'window', 'el', 'deskIcon',
    'designVirtualWatch', 'ChatState', 'ShowNotTell', 'FirstRun', 'recoveryStore',
    'spawnTerminalCard', 'openIdeFromUserAction', 'toggleDeskMinimap', 'spawnOntologyMapCard',
    'openDeskRecoveryEntry', 'toggleDeskMenu', 'spawnSettingsCard',
    'setTimeout', 'clearTimeout', 'TAG', 'console',
    `${pdBlock}
    ${w12Block}
    return {
      bridgeProgressiveDisclosureField,
      progressiveDisclosureOnSignal,
      progressiveDisclosureOn,
      bridgeFirstRunCalmOnboardingField,
      firstRunCalmOn,
      firstRunCalmSyncEmptyStates,
      firstRunCalmSyncP7Facts,
      firstRunCalmSyncRecoveryFact,
      firstRunCalmMarkEngineChip,
      firstRunCalmSearchToolRows,
      firstRunCalmOnRailSearchExecuted,
      firstRunCalmUnlockToolAction,
      firstRunCalmOnUnload,
    };`
  )(
    ChromeUtils, servicesRef, state, document, windowObj, el, deskIcon,
    designVirtualWatch, ChatState, ShowNotTell, FirstRun, recoveryStore,
    opts => { openedTools.push(['terminal', opts]); return { id: 'term-1' }; },
    () => { openedTools.push(['ide']); return { id: 'ide-1' }; },
    () => { openedTools.push(['minimap']); return { id: 'minimap' }; },
    () => { openedTools.push(['ontology']); return { id: 'onto-1' }; },
    () => { openedTools.push(['recovery']); return { id: 'rec-panel' }; },
    anchor => { openedTools.push(['desk-menu', anchor?.id]); return { id: 'desk-menu' }; },
    () => { openedTools.push(['settings']); return { id: 'settings-1' }; },
    fakeSetTimeout, fakeClearTimeout, '[test]', console,
  );

  return {
    api, root, state, prefs, winListeners, docListeners, scheduledTimers, openedTools,
    nodes: {
      rail, minimapBtn, deskMenuBtn, recoveryBtn, resourceGadget,
      dock, terminalBtn, createBtn, dockMenu, ontologyItem,
      engineChip, firstEntryNotice, card,
      boardEmpty, memoEmpty, searchEmpty, ontologyEmpty, ontologyLoading, ontologyError, chatPureEmpty, chatAuthError,
    },
    setLookOn: v => { lookOn = v; },
    setRecoveryCount: n => { recoveryCount = n; },
    flushTimers: () => {
      for (const t of scheduledTimers.slice()) {
        if (!t.cleared) { t.cleared = true; t.fn(); }
      }
    },
    dispatchKeydown: ev => {
      for (const l of winListeners.slice()) {
        if (l.type === 'keydown') l.fn(ev);
      }
    },
  };
}

// ---- A. Pure module tests (V10, P14, P17, P10, P7, shortcuts/search) ----

test('W12 V10 & P14: empty, loading, and factual error states are strictly classified and never confused', () => {
  assert.deepEqual([...ShowNotTell.CALM_EMPTY_PLACES], ['board', 'memo', 'search', 'ontology', 'chat']);
  assert.equal(ShowNotTell.CALM_EMPTY_SPEC.length, 5);

  // Pure empty -> empty
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true }), 'empty');
  // Loading -> loading (even if empty is true)
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true, loading: true }), 'loading');
  assert.equal(ShowNotTell.classifyCalmPlaceholderState({ empty: true, connecting: true }), 'loading');
  // P7/P14: factual errors ALWAYS classify as error, never empty or loading
  for (const fact of [
    { empty: true, error: true },
    { empty: true, failed: true },
    { empty: true, unavailable: true },
    { empty: true, disconnected: true },
    { empty: true, permissionDenied: true },
    { empty: true, authNeeded: true },
    { empty: true, needsLogin: true },
    { empty: true, bindingBlocked: true },
    { empty: true, projectBlock: true },
    { empty: true, loading: true, disconnected: true },
  ]) {
    assert.equal(ShowNotTell.classifyCalmPlaceholderState(fact), 'error', JSON.stringify(fact));
  }

  // View model for all 5 places
  for (const place of ShowNotTell.CALM_EMPTY_PLACES) {
    const emptyView = FirstRun.calmEmptyStateView(place);
    assert.equal(emptyView.state, 'empty');
    assert.equal(emptyView.isEmpty, true);
    assert.equal(emptyView.isError, false);
    assert.equal(emptyView.role, 'status');
    assert.ok(emptyView.shape, `${place} has an empty outline shape`);
    assert.equal(emptyView.factLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.emptyFact[place]);
    assert.equal(emptyView.cueLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.emptyCue[place]);

    const loadingView = FirstRun.calmEmptyStateView(place, { loading: true });
    assert.equal(loadingView.state, 'loading');
    assert.equal(loadingView.shape, 'loading-dots');
    assert.equal(loadingView.factLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.loadingLabel);

    const errView = FirstRun.calmEmptyStateView(place, { disconnected: true });
    assert.equal(errView.state, 'error');
    assert.equal(errView.shape, null, 'errors never render an empty outline shape');
    assert.equal(errView.role, 'alert');
    assert.equal(errView.factLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.disconnected);
  }

  const permView = FirstRun.calmEmptyStateView('chat', { permissionDenied: true });
  assert.equal(permView.state, 'error');
  assert.equal(permView.factLine, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.permission);

  // Single frozen copy constant, zero beginner-toggle / tutorial-tour copy
  assert.equal(Object.isFrozen(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY), true);
  assert.doesNotMatch(JSON.stringify(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY), /초보자|튜토리얼|투어|둘러보기|가이드/);
});

test('W12 P10: diffNewlyUnlockedGroups detects only false->true transitions and never flashes on returning-user boot', () => {
  const stage0 = PD.evaluateDisclosure(PD.normalizeProgressiveState(null));
  assert.deepEqual(PD.diffNewlyUnlockedGroups(null, stage0), [], 'initial boot never triggers unlock flash');

  const returning = PD.evaluateDisclosure(PD.mergePassiveProgressiveState(null, {
    deskVisible: true, cardCount: 4, chatTurnCount: 5, memoryEventCount: 1, readyEngineCount: 2,
  }));
  assert.deepEqual(PD.diffNewlyUnlockedGroups(null, returning), [], 'returning user passive boot never flashes');

  let s = PD.recordProgressiveSignal(null, 'desk_entered');
  s = PD.recordProgressiveSignal(s, 'chat_turn');
  const stage1 = PD.evaluateDisclosure(s);
  assert.deepEqual(PD.diffNewlyUnlockedGroups(stage0, stage1), ['workspaceTools']);
  assert.deepEqual(PD.diffNewlyUnlockedGroups(stage1, stage1), [], 'unchanged disclosure produces zero unlocks');

  // Escape hatch expansion is not a surprise milestone flash by default
  const expanded = PD.evaluateDisclosure(PD.recordProgressiveSignal(s, 'toggle_expanded'));
  assert.deepEqual(PD.diffNewlyUnlockedGroups(stage1, expanded), []);
  assert.deepEqual(
    PD.diffNewlyUnlockedGroups(stage1, expanded, { allowExpandedAll: true }),
    ['engineControl', 'ontologyMap', 'diagnosticsDebug'],
  );
});

test('W12 P7 & shortcut/search: P7 fact exceptions cover error/disconnect/permission/recovery, and shortcuts + ⌘K map cleanly', () => {
  // Healthy state -> zero P7 exceptions
  const healthyCodex = {
    connected: true,
    error: null,
    bridgeError: null,
    authStatus: { isLoggedIn: true, access: { state: 'ok' } },
    engines: [{ id: 'codex', status: 'ready', installed: true }],
  };
  const ok = PD.evaluateP7FactExceptions({
    thread: { id: 'r1', engineId: 'codex' },
    codex: healthyCodex,
    readiness: { engineId: 'codex', ready: true },
    recoveryRecordCount: 0,
  });
  assert.equal(ok.anyFact, false);
  assert.equal(ok.engineChipExempt, false);
  assert.equal(ok.recoveryExempt, false);

  // Disconnected, permission denied, auth failed, and recovery needed -> all exempt at Stage 0
  assert.equal(
    PD.evaluateP7FactExceptions({ codex: { ...healthyCodex, connected: false }, thread: { engineId: 'codex' } }).connectionLost,
    true,
  );
  assert.equal(
    PD.evaluateP7FactExceptions({
      codex: { ...healthyCodex, authStatus: { isLoggedIn: true, access: { state: 'permissionDenied' } } },
      thread: { engineId: 'codex' },
    }).permissionMissing,
    true,
  );
  assert.equal(
    PD.evaluateP7FactExceptions({ codex: { engines: [{ id: 'claude', status: 'disconnected' }] }, thread: { engineId: 'claude' } }).engineChipExempt,
    true,
  );
  assert.equal(
    PD.evaluateP7FactExceptions({ recoveryRecordCount: 2 }).recoveryExempt,
    true,
  );
  assert.equal(
    PD.evaluateP7FactExceptions({ recoveryProtected: true, recoveryAcknowledged: false }).recoveryExempt,
    true,
  );
  assert.equal(
    PD.evaluateP7FactExceptions({ recoveryBackupKey: 'b1', recoveryAcknowledged: true }).recoveryExempt,
    false,
  );

  // Tool action mapping
  assert.equal(PD.disclosureSignalForToolAction('terminal').group, 'workspaceTools');
  assert.equal(PD.disclosureSignalForToolAction('minimap').group, 'workspaceTools');
  assert.equal(PD.disclosureSignalForToolAction('pencil').payload.kind, 'draw');
  assert.equal(PD.disclosureSignalForToolAction('engine').group, 'engineControl');
  assert.equal(PD.disclosureSignalForToolAction('ontology').group, 'ontologyMap');
  assert.equal(PD.disclosureSignalForToolAction('recovery').group, 'diagnosticsDebug');

  // Shortcuts
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 't' }), 'terminal');
  assert.equal(PD.shortcutToolActionFromKeyEvent({ ctrlKey: true, altKey: true, code: 'KeyM', key: 'm' }), 'minimap');
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyO', key: 'o' }), 'ontology');
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyI', key: 'i' }), 'ide');
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyD', key: 'd' }), 'debug');
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, code: 'KeyT', key: 't' }, { isEditable: true }), null);
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, shiftKey: true, code: 'KeyT', key: 't' }), null);
  assert.equal(PD.shortcutToolActionFromKeyEvent({ metaKey: true, altKey: true, repeat: true, code: 'KeyT', key: 't' }), null);

  // ⌘K search tool command matching
  assert.equal(FirstRun.matchCalmSearchToolCommands('t').length, 0, 'single-char noise ignored');
  assert.ok(FirstRun.matchCalmSearchToolCommands('터미널').some(c => c.id === 'terminal'));
  assert.ok(FirstRun.matchCalmSearchToolCommands('minimap').some(c => c.id === 'minimap'));
  assert.ok(FirstRun.matchCalmSearchToolCommands('온톨로지').some(c => c.id === 'ontology'));
  assert.ok(FirstRun.matchCalmSearchToolCommands('복구').some(c => c.id === 'recovery'));
});

// ---- B. Surface runtime integration tests ----

test('W12 surface runtime: off path and look-off path write zero classes, attributes, listeners, or search rows', () => {
  const r = createSurfaceRuntime({ virtualOn: true });
  assert.deepEqual(r.api.bridgeFirstRunCalmOnboardingField({ capabilities: {} }), {});
  assert.equal(r.api.firstRunCalmOn(), false);
  assert.equal(r.root.classList.contains('egd-first-run-calm-onboarding'), false);
  assert.equal(r.root.getAttribute('data-egd-calm-onboarding'), null);
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-tool'), null);
  assert.equal(r.nodes.boardEmpty.getAttribute('data-egd-calm-state'), null);
  assert.equal(r.winListeners.length, 0);
  assert.deepEqual(r.api.firstRunCalmSearchToolRows('터미널'), []);

  // Capability on, but designVirtualWatch off -> still inactive
  r.setLookOn(false);
  assert.deepEqual(
    r.api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true } }),
    { firstRunCalmOnboardingUi: true },
  );
  assert.equal(r.api.firstRunCalmOn(), false);
  assert.equal(r.root.classList.contains('egd-first-run-calm-onboarding'), false);
  assert.equal(r.winListeners.length, 0);
  assert.deepEqual(r.api.firstRunCalmSearchToolRows('터미널'), []);
});

test('W12 surface runtime: V10/P14 empty vs loading vs error states, P10 quiet one-shot milestone glow, returning-user protection, and clean teardown', () => {
  const r = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  const initialCardPos = { ...r.nodes.card.style };

  r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  r.api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true }, engines: [], threads: [] });

  assert.equal(r.api.firstRunCalmOn(), true);
  assert.equal(r.root.classList.contains('egd-first-run-calm-onboarding'), true);
  assert.equal(r.root.getAttribute('data-egd-calm-onboarding'), 'on');

  // Language-neutral minimap tool marker applied without Korean aria-label dependency
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-tool'), 'minimap');
  assert.equal(r.nodes.deskMenuBtn.getAttribute('data-egd-pd-tool'), 'desk-menu');
  assert.equal(r.nodes.recoveryBtn.getAttribute('data-egd-pd-tool'), 'recovery');
  assert.equal(r.nodes.resourceGadget.getAttribute('data-egd-pd-tool'), 'resources');

  // V10 / P14: all 5 empty places + loading vs error distinction
  assert.equal(r.nodes.boardEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(r.nodes.boardEmpty.getAttribute('data-egd-calm-place'), 'board');
  assert.equal(r.nodes.memoEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(r.nodes.memoEmpty.getAttribute('data-egd-calm-place'), 'memo');
  assert.equal(r.nodes.searchEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(r.nodes.searchEmpty.getAttribute('data-egd-calm-place'), 'search');
  assert.equal(r.nodes.ontologyEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(r.nodes.ontologyEmpty.getAttribute('data-egd-calm-place'), 'ontology');
  assert.equal(r.nodes.ontologyLoading.getAttribute('data-egd-calm-state'), 'loading');
  assert.equal(r.nodes.ontologyError.getAttribute('data-egd-calm-state'), 'error');
  assert.equal(r.nodes.chatPureEmpty.getAttribute('data-egd-calm-state'), 'empty');
  assert.equal(r.nodes.chatAuthError.getAttribute('data-egd-calm-state'), 'error', 'auth-needed chat is never classified as empty');

  // No spurious unlock glow at Stage 0
  assert.equal(r.nodes.terminalBtn.getAttribute('data-egd-pd-just-unlocked'), null);
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-just-unlocked'), null);

  // Natural milestone unlock (desk_entered + chat_turn -> workspaceTools opens)
  r.api.progressiveDisclosureOnSignal('desk_entered');
  assert.equal(r.nodes.terminalBtn.getAttribute('data-egd-pd-just-unlocked'), null);
  r.api.progressiveDisclosureOnSignal('chat_turn');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(r.nodes.terminalBtn.getAttribute('data-egd-pd-just-unlocked'), 'workspaceTools');
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-just-unlocked'), 'workspaceTools');
  const live = r.root.querySelector('#egd-calm-unlock-live');
  assert.ok(live, 'polite screen-reader live region created (no visible toast)');
  assert.equal(live.getAttribute('aria-live'), 'polite');
  assert.equal(live.textContent, FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.workspaceTools);
  assert.deepEqual(r.nodes.card.style, initialCardPos, 'Desk card coordinates stay 0px unchanged');

  // Auto-clears after glow duration
  r.flushTimers();
  assert.equal(r.nodes.terminalBtn.getAttribute('data-egd-pd-just-unlocked'), null);
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-just-unlocked'), null);

  // Returning user boot: passive derivation with existing turns/cards triggers zero spurious glow
  const rReturning = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: false });
  rReturning.api.bridgeProgressiveDisclosureField({
    capabilities: { progressiveDisclosure: true },
    engines: [{ id: 'codex', status: 'ready' }, { id: 'claude', status: 'ready' }],
    threads: [{ id: 't1', messages: [{ role: 'user' }, { role: 'user' }, { role: 'user' }] }],
  });
  rReturning.api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true } });
  assert.equal(rReturning.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(rReturning.root.getAttribute('data-egd-pd-engine'), '1');
  assert.equal(rReturning.nodes.terminalBtn.getAttribute('data-egd-pd-just-unlocked'), null);
  assert.equal(rReturning.nodes.engineChip.getAttribute('data-egd-pd-just-unlocked'), null);

  // Teardown cleans root class, attributes, live region, timers, and W12 listeners
  r.api.bridgeFirstRunCalmOnboardingField({ capabilities: {} });
  assert.equal(r.root.classList.contains('egd-first-run-calm-onboarding'), false);
  assert.equal(r.root.getAttribute('data-egd-calm-onboarding'), null);
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-tool'), null);
  assert.equal(r.nodes.boardEmpty.getAttribute('data-egd-calm-state'), null);
  assert.equal(r.root.querySelector('#egd-calm-unlock-live'), null);
  assert.equal(r.winListeners.filter(l => l.type === 'keydown').length, 0, 'W12 keydown listener removed on teardown');
  r.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(r.winListeners.length, 0, 'all window listeners removed after both flags off');
});

test('W12 surface runtime: ⌘K search, keyboard shortcuts, and Stage 0 P7 fact protection work end-to-end', () => {
  const r = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true, recoveryCount: 0 });
  const initialCardPos = { ...r.nodes.card.style };
  r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] });
  r.api.bridgeFirstRunCalmOnboardingField({ capabilities: { firstRunCalmOnboarding: true }, engines: [], threads: [] });

  // Stage 0 starts with all 4 groups hidden
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-debug'), '0');

  // 1) ⌘K search for '온톨로지' -> executing immediately unlocks ontologyMap + opens ontology
  const ontoRows = r.api.firstRunCalmSearchToolRows('온톨로지');
  assert.ok(ontoRows.some(row => row.id === 'ontology'));
  ontoRows.find(row => row.id === 'ontology').execute();
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '1');
  assert.equal(r.nodes.ontologyItem.getAttribute('data-egd-pd-just-unlocked'), 'ontologyMap');
  assert.ok(r.openedTools.some(([name]) => name === 'ontology'));
  assert.deepEqual(r.nodes.card.style, initialCardPos, 'card coordinates invariant after ⌘K unlock');

  // 2) Keyboard shortcut Ctrl+Alt+M outside editable field -> unlocks workspaceTools + opens minimap
  let prevented = false;
  r.dispatchKeydown({
    ctrlKey: true,
    altKey: true,
    shiftKey: false,
    code: 'KeyM',
    key: 'm',
    target: { tagName: 'DIV' },
    preventDefault: () => { prevented = true; },
    stopPropagation: () => {},
  });
  assert.equal(prevented, true);
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(r.nodes.minimapBtn.getAttribute('data-egd-pd-just-unlocked'), 'workspaceTools');
  assert.ok(r.openedTools.some(([name]) => name === 'minimap'));

  // Editable target must NOT hijack shortcut
  const opensBefore = r.openedTools.length;
  r.dispatchKeydown({
    ctrlKey: true,
    altKey: true,
    shiftKey: false,
    code: 'KeyT',
    key: 't',
    target: { tagName: 'INPUT' },
    preventDefault: () => {},
    stopPropagation: () => {},
  });
  assert.equal(r.openedTools.length, opensBefore);

  // 3) Selecting an open terminal/ontology card in ⌘K search unlocks its S11 group
  const ontoCard = makeFakeEl('div', { id: 'card-onto-9', class: 'egd-canvas-card egd-ontology-card' });
  r.root.appendChild(ontoCard);
  const cardUnlock = r.api.firstRunCalmOnRailSearchExecuted({ type: 'card', key: 'card:card-onto-9' });
  assert.equal(cardUnlock?.group, 'ontologyMap');

  // 4) P7 Stage 0 protection: recovery needed & engine error/permission denied are never hidden
  r.setRecoveryCount(2);
  assert.equal(r.api.firstRunCalmSyncRecoveryFact(), true);
  assert.equal(r.nodes.recoveryBtn.getAttribute('data-egd-attention'), 'true');
  assert.equal(r.nodes.recoveryBtn.getAttribute('data-egd-p7-fact'), 'true');

  r.api.firstRunCalmMarkEngineChip(
    r.nodes.engineChip,
    { id: 'room-1', engineId: 'codex' },
    { connected: true, authStatus: { isLoggedIn: true, access: { state: 'permissionDenied' } } },
  );
  assert.equal(r.nodes.engineChip.getAttribute('data-egd-engine-error'), 'true');
  assert.equal(r.nodes.engineChip.getAttribute('data-egd-p7-fact'), 'true');

  // Recovery cleared -> p7 fact attribute removed cleanly
  r.setRecoveryCount(0);
  assert.equal(r.api.firstRunCalmSyncRecoveryFact(), false);
  assert.equal(r.nodes.recoveryBtn.getAttribute('data-egd-p7-fact'), null);
});

// ---- C. Static, rules, CSS token, bridge order, hook scope, and hygiene guards ----

test('W12 static guards: BRIDGE_COMPOSITION, capability, hook scope, bridgeDesignVirtualField order, CSS invariants, and hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_FIRST_RUN_CALM_ONBOARDING'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_FIRST_RUN_CALM_ONBOARDING\) \? \{ firstRunCalmOnboarding: true \} : \{\}/);

  // V9 hook scope & pinned first line of onCodexChange
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // bridgeDesignVirtualField precedes bridgeFirstRunCalmOnboardingField in BOTH bridge merge sites
  const dvMatches = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)];
  const w12Matches = [...jsSrc.matchAll(/\.\.\.\(typeof bridgeFirstRunCalmOnboardingField === 'function' \? bridgeFirstRunCalmOnboardingField\(bridgeState\) : \{\}\),/g)];
  assert.equal(dvMatches.length, 2, 'two bridgeDesignVirtualField merge sites');
  assert.equal(w12Matches.length, 2, 'two bridgeFirstRunCalmOnboardingField merge sites');
  for (let i = 0; i < 2; i++) {
    assert.ok(dvMatches[i].index < w12Matches[i].index, `site ${i}: bridgeDesignVirtualField must precede bridgeFirstRunCalmOnboardingField`);
  }

  // W12 JS block reads designVirtualWatch?.isOn?.() and has zero hardcoded Korean
  const w12JsBlock = extractNamedJsBlock(jsSrc, 'FIRSTRUNCALMONBOARDING');
  assert.match(w12JsBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  const jsCodeOnly = w12JsBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(jsCodeOnly, /[가-힣]/, 'all new user copy lives in FIRST_RUN_CALM_ONBOARDING_COPY');

  // CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN inside EGDESK_FIRST_RUN_CALM_ONBOARDING marker
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_FIRST_RUN_CALM_ONBOARDING */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_FIRST_RUN_CALM_ONBOARDING */');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'W12 CSS block sits before virtual design marker');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_FIRST_RUN_CALM_ONBOARDING */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict pre-look CSS invariants
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no bounce/overshoot easing');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual/, 'no virtual-look class reference before virtual marker');

  // Accessibility: contrast + forced-colors + reduced-motion twin pair (static ring on unlock glow)
  assert.match(cssNoComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]\s+\[data-egd-pd-just-unlocked\]\s*\{[^}]*animation:\s*none;[^}]*box-shadow:\s*0 0 0 2px var\(--egd-calm-glow-ring\);/);

  // Hygiene: zero em-dash or home path
  for (const text of [w12JsBlock, cssBlock, showSrc, firstRunSrc, pdSrc]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShowSafe(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('W12 off-path byte-identity (git show BASE_COMMIT vs pinned implementation commit): all unflagged bytes match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  let baseCss, candCss, baseJs, candJs, baseBridge, candBridge, baseCheck, candCheck;
  try {
    baseCss = gitShowSafe(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    candCss = gitShowSafe(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    baseJs = gitShowSafe(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    candJs = gitShowSafe(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    baseBridge = gitShowSafe(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
    candBridge = gitShowSafe(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
    baseCheck = gitShowSafe(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
    candCheck = gitShowSafe(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  } catch (err) {
    // Safely skip under gate-d.sh guard.mjs (EGUARD) or shallow checkout without failing
    return t.skip(`git show unavailable (${err?.code || 'git'}): skipping off-path git comparison`);
  }

  // 1. CSS outside EGD-FLAG-BEGIN/END EGDESK_FIRST_RUN_CALM_ONBOARDING is byte-identical to BASE_COMMIT
  const stripW12Css = src => src.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_FIRST_RUN_CALM_ONBOARDING \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_FIRST_RUN_CALM_ONBOARDING \*\//,
    '',
  );
  assert.equal(stripW12Css(candCss), baseCss, 'eg-desk-surface.uc.css outside W12 flag block is byte-identical to B');

  // 2. Surface JS outside W12 JS block and default-off hook lines is byte-identical to BASE_COMMIT
  const stripW12Js = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-FIRSTRUNCALMONBOARDING-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_FIRST_RUN_CALM_ONBOARDING \(default off\)[^\n]*/g, '');
  assert.equal(stripW12Js(candJs), baseJs, 'eg-desk-surface.uc.js outside W12 section & hooks is byte-identical to B');

  // 3. Bridge server outside the W12 conditional capability spread is byte-identical to BASE_COMMIT
  const stripW12Bridge = src => src.replace(
    /\n        \/\/ W12 \(EGDESK_FIRST_RUN_CALM_ONBOARDING[^\n]*\n        \.\.\.\(process\.env\.EGDESK_FIRST_RUN_CALM_ONBOARDING === 'on' \? \{ firstRunCalmOnboarding: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripW12Bridge(candBridge), baseBridge, 'codex-bridge-server.mjs outside W12 capability is byte-identical to B');

  // 4. BRIDGE_COMPOSITION registration outside W12 entry is byte-identical to BASE_COMMIT
  const stripW12Check = src => src.replace(
    /\n           'EGDESK_FIRST_RUN_CALM_ONBOARDING',[^\n]*/,
    '',
  );
  assert.equal(stripW12Check(candCheck), baseCheck, 'egdesk-real-engine-check.mjs outside W12 flag entry is byte-identical to B');
});
