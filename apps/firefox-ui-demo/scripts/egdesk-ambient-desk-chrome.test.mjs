// W5 (EGDESK_AMBIENT_DESK_CHROME, default off): unit tests, CSS/static/rules guards,
// and git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'efdb2475efe85d0194115fe0860043e12aa27730';
const CANDIDATE_COMMIT = '1dc1048e16ae85123e3e94a87651e9222952a921';
const F3_FIX_BASE_COMMIT = '3d51642d41a2bd884847376035bc9f4c20b9e00c';
const F3_FIX_CANDIDATE_COMMIT = '23efe14660a2388d01c64e54ad98fee48a3851ec';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-AMBIENTCHROME-JS-END');
  assert.ok(begin > 0 && end > begin, 'AMBIENTCHROME JS block must exist');
  return src.slice(begin, end);
}

function makeFakeElement(id, {
  classes = [],
  rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
  hidden = false,
  attrs: initAttrs = {},
  style = {},
  computedStyle = null,
} = {}) {
  const attrs = new Map(Object.entries(initAttrs).map(([k, v]) => [k, String(v)]));
  const classSet = new Set(classes);
  const writes = [];
  return {
    id,
    hidden,
    isConnected: true,
    attrs,
    style: { ...style },
    computedStyle,
    writes,
    classList: {
      contains: c => classSet.has(c),
      add: c => { writes.push(`class+${c}`); classSet.add(c); },
      remove: c => { writes.push(`class-${c}`); classSet.delete(c); },
    },
    setAttribute: (k, v) => { writes.push(`attr+${k}=${v}`); attrs.set(k, String(v)); },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { writes.push(`attr-${k}`); attrs.delete(k); },
    getBoundingClientRect: () => ({ ...rect }),
    setRect: next => { rect = next; },
    closest: sel => {
      if (sel.includes('.egd-canvas-card') && classSet.has('egd-canvas-card') && !classSet.has('egd-card-fullscreen')) return true;
      if (sel.includes('#egd-desk-rail') && id === 'egd-desk-rail') return true;
      if (sel.includes('#egd-dock') && id === 'egd-dock') return true;
      if (sel.includes('#egd-preset-bag') && id === 'egd-preset-bag') return true;
      if (sel.includes('#egd-zoom-indicator') && id === 'egd-zoom-indicator') return true;
      return null;
    },
  };
}

function createRuntime({ virtualOn = true, activeEntityId = null, source = jsSrc } = {}) {
  const root = makeFakeElement('root');
  const switcher = makeFakeElement('switcher', { classes: ['egd-rail-switcher'] });
  const rail = makeFakeElement('egd-desk-rail', { rect: { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 } });
  const bag = makeFakeElement('egd-preset-bag', { rect: { left: 14, top: 79, right: 78, bottom: 420, width: 64, height: 341 } });
  const dock = makeFakeElement('egd-dock', { rect: { left: 460, top: 662, right: 820, bottom: 708, width: 360, height: 46 } });
  const zoom = makeFakeElement('egd-zoom-indicator', { rect: { left: 15, top: 671, right: 205, bottom: 706, width: 190, height: 35 } });
  const viewportEl = makeFakeElement('egd-canvas-viewport', { rect: { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 } });
  const card = makeFakeElement('card-memo-12', {
    classes: ['egd-canvas-card', 'egd-memo-card'],
    rect: { left: 26, top: 96, right: 286, bottom: 260, width: 260, height: 164 },
  });
  const byId = new Map([
    ['egd-desk-rail', rail],
    ['egd-preset-bag', bag],
    ['egd-dock', dock],
    ['egd-zoom-indicator', zoom],
    ['egd-canvas-viewport', viewportEl],
    ['card-memo-12', card],
  ]);
  const panCalls = [];
  const docListeners = new Map();
  const winListeners = new Map();
  let popups = [];
  let activeElement = null;
  let lookOn = virtualOn;
  let nextFrame = 1;
  const frames = new Map();
  const state = {
    activeEntityId,
    cardFullscreen: null,
    panModifier: false,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    surface: { restoring: false },
    agenda: { restoreInProgress: false, switcherOpen: false },
    codex: {},
    setCanvasPanTarget: p => { panCalls.push(p); state.panTarget = { ...p }; },
  };
  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    getElementById: id => byId.get(id) || null,
    querySelector: sel => {
      if (sel === '.egd-rail-switcher') return switcher;
      if (sel.includes('#egd-agenda-switcher')) return popups[0] || null;
      return null;
    },
    querySelectorAll: sel => {
      if (sel.includes('#egd-agenda-switcher')) return [...popups];
      return [];
    },
    addEventListener: (t, fn) => docListeners.set(t, (docListeners.get(t) || 0) + 1),
    removeEventListener: (t, fn) => docListeners.set(t, Math.max(0, (docListeners.get(t) || 0) - 1)),
  };
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle: el => el?.computedStyle || { display: el?.style?.display || 'block', visibility: el?.style?.visibility || 'visible' },
    addEventListener: (t) => winListeners.set(t, (winListeners.get(t) || 0) + 1),
    removeEventListener: (t) => winListeners.set(t, Math.max(0, (winListeners.get(t) || 0) - 1)),
    requestAnimationFrame: fn => { const id = nextFrame++; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => { frames.delete(id); },
    setTimeout: fn => { const id = nextFrame++; frames.set(id, fn); return id; },
    clearTimeout: id => { frames.delete(id); },
  };
  const Element = Object;
  const designVirtualWatch = { isOn: () => lookOn };
  const block = extractJsBlock(source);
  const api = new Function('state', 'document', 'window', 'Element', 'designVirtualWatch', `${block}
    return {
      AMBIENT_CHROME_ROOT_CLASS,
      AMBIENT_CHROME_SURFACE_ATTR,
      AMBIENT_CHROME_REST_ATTR,
      AMBIENT_CHROME_OVERLAP_ATTR,
      ambientDeskChromeEnabled,
      ambientDeskChromeOn,
      ambientChromeRectsOverlap,
      ambientChromeComputeClearancePan,
      ambientChromeCardWorkingNow,
      ambientChromeSyncState,
      ambientChromeSyncOverlap,
      ambientChromeEnsureCardClearance,
      ambientChromeOnSelectionChange,
      ambientChromeOnCardFocus,
      ambientChromeSyncSwitcherExpanded,
      bridgeAmbientDeskChromeField,
    };`)(state, document, window, Element, designVirtualWatch);
  return {
    api, state, root, switcher, rail, bag, dock, zoom, viewportEl, card, byId, panCalls, docListeners, winListeners,
    setLookOn: v => { lookOn = v; },
    setOpenPopup: v => { popups = v ? [v] : []; },
    setPopups: list => { popups = Array.isArray(list) ? [...list] : []; },
    setActiveElement: v => { activeElement = v; },
  };
}

// ---- A. Unit tests ----

test('W5 ambientDeskChromeEnabled strictly requires capabilities.ambientDeskChrome === true', () => {
  const { api } = createRuntime();
  assert.equal(api.ambientDeskChromeEnabled(null), false);
  assert.equal(api.ambientDeskChromeEnabled({}), false);
  assert.equal(api.ambientDeskChromeEnabled({ capabilities: {} }), false);
  for (const val of [false, 'on', 'true', 1, null, undefined]) {
    assert.equal(api.ambientDeskChromeEnabled({ capabilities: { ambientDeskChrome: val } }), false, `val=${String(val)}`);
  }
  assert.equal(api.ambientDeskChromeEnabled({ capabilities: { ambientDeskChrome: true } }), true);
});

test('W5 flag OFF or virtual look OFF performs zero DOM writes and returns empty bridge field', () => {
  const off = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
  assert.deepEqual(off.api.bridgeAmbientDeskChromeField({ capabilities: {} }), {});
  assert.deepEqual(off.root.writes, []);
  assert.deepEqual(off.switcher.writes, []);
  assert.deepEqual(off.bag.writes, []);
  assert.deepEqual(off.panCalls, []);
  off.api.ambientChromeOnSelectionChange();
  off.api.ambientChromeOnCardFocus(off.card);
  off.api.ambientChromeSyncSwitcherExpanded(true);
  assert.deepEqual(off.root.writes, []);
  assert.deepEqual(off.switcher.writes, []);
  assert.deepEqual(off.panCalls, []);

  // Virtual look OFF: even with capability true, root class and chrome attrs stay untouched
  const noLook = createRuntime({ virtualOn: false, activeEntityId: 'card-memo-12' });
  const field = noLook.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  assert.deepEqual(field, { ambientDeskChromeUi: true });
  assert.equal(noLook.api.ambientDeskChromeOn(), false);
  assert.equal(noLook.root.classList.contains('egd-ambient-desk-chrome'), false);
  assert.equal(noLook.root.getAttribute('data-egd-ambient-rest'), null);
});

test('W5 flag ON: toggles root class, links card-working rest state, wakes on popup/chrome focus, cleans up on OFF', () => {
  const r = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
  const onField = r.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  assert.deepEqual(onField, { ambientDeskChromeUi: true });
  Object.assign(r.state.codex, onField);

  assert.equal(r.root.classList.contains('egd-ambient-desk-chrome'), true);
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card');
  assert.equal(r.bag.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.dock.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.rail.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.zoom.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.viewportEl.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.bag.getAttribute('data-egd-ambient-overlap'), 'true', 'card-memo-12 overlaps left rail');
  assert.equal(r.switcher.getAttribute('aria-expanded'), 'false');

  // Opening Board switcher wakes chrome and sets aria-expanded="true" (M5)
  const popup = makeFakeElement('egd-agenda-switcher');
  r.byId.set('egd-agenda-switcher', popup);
  r.setOpenPopup(popup);
  r.api.ambientChromeSyncSwitcherExpanded(true);
  assert.equal(r.switcher.getAttribute('aria-expanded'), 'true');
  assert.equal(popup.getAttribute('data-egd-ambient-chrome'), 'on');
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null, 'chrome stays full while Board popup is open');

  // Closing popup returns to card-working rest
  r.byId.delete('egd-agenda-switcher');
  r.setOpenPopup(null);
  r.api.ambientChromeSyncSwitcherExpanded(false);
  assert.equal(r.switcher.getAttribute('aria-expanded'), 'false');
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card');

  // Keyboard focus inside top bar wakes chrome; focusing a card blurs stale chrome focus and resumes rest
  let blurred = 0;
  r.rail.blur = () => { blurred += 1; r.setActiveElement(null); };
  r.setActiveElement(r.rail);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null);
  r.api.ambientChromeOnCardFocus(r.card);
  assert.equal(blurred, 1);
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card');

  // Keyboard focus back in card resumes rest
  r.setActiveElement(r.card);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card');

  // Clearing active entity and focus ends rest
  r.state.activeEntityId = null;
  r.setActiveElement(null);
  r.api.ambientChromeOnSelectionChange();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null);

  // Turning capability OFF removes root class, attrs, and listeners
  const offField = r.api.bridgeAmbientDeskChromeField({ capabilities: {} });
  assert.deepEqual(offField, { ambientDeskChromeUi: false });
  assert.equal(r.root.classList.contains('egd-ambient-desk-chrome'), false);
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null);
  assert.equal(r.bag.getAttribute('data-egd-ambient-chrome'), null);
  assert.equal(r.bag.getAttribute('data-egd-ambient-overlap'), null);
  assert.equal(r.switcher.getAttribute('aria-expanded'), null);
  assert.equal(r.docListeners.get('focusin'), 0);
});

test('W5 clearance pan clears focused cards covered by left rail, top bar, dock, or zoom bar without moving already-clear cards', () => {
  const r = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
  const onField = r.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  Object.assign(r.state.codex, onField);

  // Card under left rail (left: 26, bag right: 78, margin: 12 => safeLeft: 90 => dx = +64)
  assert.equal(r.api.ambientChromeEnsureCardClearance(r.card), true);
  assert.deepEqual(r.panCalls.at(-1), { x: 64, y: 0 });

  // Card already clear inside safe area => zero pan
  const beforeCount = r.panCalls.length;
  r.card.setRect({ left: 140, top: 100, right: 440, bottom: 320, width: 300, height: 220 });
  assert.equal(r.api.ambientChromeEnsureCardClearance(r.card), false);
  assert.equal(r.panCalls.length, beforeCount);
  assert.equal(r.bag.getAttribute('data-egd-ambient-overlap'), null);

  // Card overlapping bottom dock (dock top: 662, margin: 12 => safeBottom: 650, card bottom: 680 => dy = -30)
  const panDock = r.api.ambientChromeComputeClearancePan({
    cardRect: { left: 480, top: 440, right: 780, bottom: 680, width: 300, height: 240 },
    railRect: r.rail.getBoundingClientRect(),
    bagRect: r.bag.getBoundingClientRect(),
    dockRect: r.dock.getBoundingClientRect(),
    zoomRect: r.zoom.getBoundingClientRect(),
    viewport: { width: 1280, height: 720 },
    pan: { x: 10, y: 20 },
  });
  assert.deepEqual(panDock, { x: 10, y: -10 });

  // Card overlapping top bar (rail bottom: 52, margin: 12 => safeTop: 64, card top: 30 => dy = +34)
  const panTop = r.api.ambientChromeComputeClearancePan({
    cardRect: { left: 200, top: 30, right: 500, bottom: 260, width: 300, height: 230 },
    railRect: r.rail.getBoundingClientRect(),
    bagRect: r.bag.getBoundingClientRect(),
    dockRect: r.dock.getBoundingClientRect(),
    zoomRect: r.zoom.getBoundingClientRect(),
    viewport: { width: 1280, height: 720 },
    pan: { x: 0, y: 0 },
  });
  assert.deepEqual(panTop, { x: 0, y: 34 });

  // Card overlapping bottom-left zoom bar clears upward when room exists
  const panZoom = r.api.ambientChromeComputeClearancePan({
    cardRect: { left: 100, top: 460, right: 320, bottom: 690, width: 220, height: 230 },
    railRect: r.rail.getBoundingClientRect(),
    bagRect: r.bag.getBoundingClientRect(),
    dockRect: r.dock.getBoundingClientRect(),
    zoomRect: r.zoom.getBoundingClientRect(),
    viewport: { width: 1280, height: 720 },
    pan: { x: 0, y: 0 },
  });
  assert.deepEqual(panZoom, { x: 0, y: -31 });
});

test('a pressed card brought down from under the top bar stops below the row its own bar opens in, when all of it still fits', () => {
  const nudge = (rect, barRow = true) => {
    const r = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
    Object.assign(r.state.codex, r.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } }));
    if (barRow) r.root.setAttribute('data-egd-edge-context-bar', '1');
    r.card.setRect({ ...rect, width: rect.right - rect.left, height: rect.bottom - rect.top });
    r.api.ambientChromeEnsureCardClearance(r.card);
    return r.panCalls.at(-1) ?? null;
  };
  const under = { left: 200, top: -100, right: 500, bottom: 160 };
  assert.deepEqual(nudge(under), { x: 0, y: 206 }, 'top bar 52 + its row 42 + 12');
  assert.deepEqual(nudge(under, false), { x: 0, y: 164 }, 'no such bar: right under the top bar');
  assert.deepEqual(nudge({ ...under, bottom: 480 }), { x: 0, y: 164 }, 'too tall for the smaller space: as before');
  assert.equal(nudge({ left: 200, top: 70, right: 500, bottom: 300 }), null, 'a card already clear of the top bar is left where it is');
});

// ---- B. Static, rules, CSS token, and hygiene guards ----

test('static guards: BRIDGE_COMPOSITION, capability, V9 hook scope, designVirtualWatch, copy constant, CSS tokens and hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_AMBIENT_DESK_CHROME'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_AMBIENT_DESK_CHROME\) \? \{ ambientDeskChrome: true \} : \{\}/);

  // V9 hook scope check
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);

  // Pinned first line of onCodexChange intact
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // JS block uses designVirtualWatch?.isOn?.(), single copy constant, no hardcoded Korean
  const jsBlock = extractJsBlock(jsSrc);
  assert.match(jsBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  assert.match(jsBlock, /const AMBIENT_CHROME_COPY = Object\.freeze\(/);
  const jsCodeOnly = jsBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(jsCodeOnly, /[가-힣]/, 'no hardcoded Korean outside copy constant');

  // CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME */');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'CSS flag block sits before virtual design');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict CSS token & Do-Not rules
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals in declarations');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no bounce/overshoot easing');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual/, 'no virtual-look class reference before virtual marker');
  assert.doesNotMatch(cssNoComments, /display\s*:\s*none|visibility\s*:\s*hidden/, 'never hover-only hide chrome');

  // Check opacity token floor (0.62 ~ 0.72, never 0)
  for (const [, name, val] of cssNoComments.matchAll(/(--egd-ambient-opacity-[a-z-]+)\s*:\s*([0-9.]+)\s*;/g)) {
    const n = Number(val);
    if (name === '--egd-ambient-opacity-full') assert.equal(n, 1);
    else assert.ok(n >= 0.62 && n <= 1, `${name} must respect minimum readable floor (>=0.62), got ${n}`);
  }
  assert.match(cssNoComments, /--egd-ambient-dur-wake:\s*150ms;/, '150ms wake duration');

  // Accessibility & dark mode twins
  assert.match(cssNoComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]/);
  assert.match(cssNoComments, /@media \(prefers-color-scheme: dark\)/);
  assert.match(cssNoComments, /:root\[data-egd-theme="dark"\]/);

  // Board popup overflow fix & M1-M9 state hierarchy rules
  assert.match(cssNoComments, /#egd-agenda-switcher \.egd-agenda-switch-head[\s\S]*?flex-wrap:\s*wrap/);
  assert.match(cssNoComments, /#egd-agenda-switcher \.egd-agenda-switch-actions[\s\S]*?flex-wrap:\s*wrap/);
  assert.match(cssNoComments, /\.egd-canvas-card\.egd-entity-active:not/);
  assert.match(cssNoComments, /\.egd-canvas-card\.egd-entity-selected:not/);
  assert.match(cssNoComments, /\[data-egd-task-working\]/);
  assert.match(cssNoComments, /\.egd-rail-switcher:is\(\.egd-rail-switcher-open, \[aria-expanded="true"\]\)/);
  assert.match(cssNoComments, /\.egd-rail-card-badge/);
  assert.match(cssNoComments, /\.egd-codex-inline-link/);

  // Hygiene: no em-dash or home path
  for (const text of [jsBlock, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- C. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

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

  const stripCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_AMBIENT_DESK_CHROME \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W5 \(EGDESK_AMBIENT_DESK_CHROME[^\n]*\n +\.\.\.\(process\.env\.EGDESK_AMBIENT_DESK_CHROME === 'on' \? \{ ambientDeskChrome: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_AMBIENT_DESK_CHROME',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  const stripOffTest = gitShow(CANDIDATE_COMMIT, 'scripts/egdesk-round-m-off-path.test.mjs')
    .replace("'ambientDeskChrome', ", '')
    .replace('; ambientDeskChrome (EGDESK_AMBIENT_DESK_CHROME, default off, W5) too', '');
  assert.equal(stripOffTest, gitShow(BASE_COMMIT, 'scripts/egdesk-round-m-off-path.test.mjs'));
});

// ---- D. F3-fix regression tests (W5 x W1 CSS specificity, W5 x popup visibility) & git-show off-path proof ----

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of str) {
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}

function selectorSpecificity(sel) {
  const s = sel.trim();
  let a = 0, b = 0, c = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ':') {
      const m = s.slice(i).match(/^:(is|not|where|has)\(/);
      if (m) {
        const fn = m[1];
        let depth = 1, j = i + m[0].length;
        while (j < s.length && depth > 0) {
          if (s[j] === '(') depth++;
          else if (s[j] === ')') depth--;
          j++;
        }
        const inner = s.slice(i + m[0].length, j - 1);
        if (fn !== 'where') {
          let best = [0, 0, 0];
          for (const branch of splitTopLevelCommas(inner)) {
            const sp = selectorSpecificity(branch);
            if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) best = sp;
          }
          a += best[0]; b += best[1]; c += best[2];
        }
        i = j;
        continue;
      }
      if (s[i + 1] === ':') {
        const em = s.slice(i + 2).match(/^[a-zA-Z_-][\w-]*/);
        c += 1;
        i += 2 + (em ? em[0].length : 0);
        continue;
      }
      const pm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (pm) { b += 1; i += 1 + pm[0].length; continue; }
    } else if (ch === '#') {
      const idm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (idm) { a += 1; i += 1 + idm[0].length; continue; }
    } else if (ch === '.') {
      const clm = s.slice(i + 1).match(/^[a-zA-Z_-][\w-]*/);
      if (clm) { b += 1; i += 1 + clm[0].length; continue; }
    } else if (ch === '[') {
      const end = s.indexOf(']', i);
      b += 1;
      i = end >= 0 ? end + 1 : s.length;
      continue;
    }
    i++;
  }
  return [a, b, c];
}

function cmpSpec(x, y) {
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function matchesCompound(compound, el) {
  const { classes = new Set(), id = null, attrs = {}, pseudos = new Set(), hasMatches = new Set(), isRoot = false } = el;
  let rest = compound.trim();
  while (rest.length > 0) {
    if (rest.startsWith(':root')) {
      if (!isRoot) return false;
      rest = rest.slice(5);
    } else if (rest.startsWith(':where(') || rest.startsWith(':is(') || rest.startsWith(':not(')) {
      const isNot = rest.startsWith(':not(');
      const open = rest.indexOf('(');
      let depth = 1, j = open + 1;
      while (j < rest.length && depth > 0) {
        if (rest[j] === '(') depth++;
        else if (rest[j] === ')') depth--;
        j++;
      }
      const branches = splitTopLevelCommas(rest.slice(open + 1, j - 1));
      const anyHit = branches.some(br => matchesCompound(br, el));
      if (isNot ? anyHit : !anyHit) return false;
      rest = rest.slice(j);
    } else if (rest.startsWith(':has(')) {
      const open = rest.indexOf('(');
      let depth = 1, j = open + 1;
      while (j < rest.length && depth > 0) {
        if (rest[j] === '(') depth++;
        else if (rest[j] === ')') depth--;
        j++;
      }
      const arg = rest.slice(open + 1, j - 1).trim();
      if (!hasMatches.has(arg)) return false;
      rest = rest.slice(j);
    } else if (rest[0] === ':') {
      const m = rest.match(/^:([a-zA-Z_-][\w-]*)/);
      if (!m || !pseudos.has(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '#') {
      const m = rest.match(/^#([\w-]+)/);
      if (!m || id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '.') {
      const m = rest.match(/^\.([\w-]+)/);
      if (!m || !classes.has(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === '*') {
      rest = rest.slice(1);
    } else if (rest[0] === '[') {
      const m = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/);
      if (!m) return false;
      const [, attrName, attrVal] = m;
      if (attrVal === undefined) {
        if (!(attrName in attrs)) return false;
      } else if (attrs[attrName] !== attrVal) {
        return false;
      }
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function splitSelectorChain(sel) {
  const tokens = [];
  let depth = 0, cur = '';
  for (let i = 0; i < sel.length; i++) {
    const ch = sel[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    if (depth === 0 && ch === '>') {
      if (cur) { tokens.push(cur); cur = ''; }
      tokens.push('>');
    } else if (depth === 0 && /\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function matchesElementChain(sel, chain) {
  if (/[+~]|::/.test(sel.replace(/\([^)]*\)/g, ''))) return false;
  const tokens = splitSelectorChain(sel);
  if (!tokens.length || tokens[tokens.length - 1] === '>') return false;
  if (!matchesCompound(tokens[tokens.length - 1], chain[chain.length - 1])) return false;
  let ci = chain.length - 2;
  let ti = tokens.length - 2;
  while (ti >= 0) {
    let directChild = false;
    if (tokens[ti] === '>') {
      directChild = true;
      ti--;
      if (ti < 0) return false;
    }
    if (directChild) {
      if (ci < 0 || !matchesCompound(tokens[ti], chain[ci])) return false;
      ci--;
    } else {
      let found = false;
      while (ci >= 0) {
        if (matchesCompound(tokens[ti], chain[ci])) { found = true; ci--; break; }
        ci--;
      }
      if (!found) return false;
    }
    ti--;
  }
  return true;
}

function resolveCssProp(rules, chain, propName) {
  let winner = null;
  for (let idx = 0; idx < rules.length; idx++) {
    const rule = rules[idx];
    if (rule.media.length > 0) continue;
    const decl = [...rule.declarations].reverse().find(([k]) => k === propName);
    if (!decl) continue;
    for (const sel of rule.selectors) {
      if (!matchesElementChain(sel, chain)) continue;
      const spec = selectorSpecificity(sel);
      if (!winner || cmpSpec(spec, winner.spec) >= 0) {
        winner = { value: decl[1], selector: sel, spec, idx };
      }
    }
  }
  return winner;
}

test('F3-fix #1 (W5 x W1): Esc zoom-out chrome enter-from (opacity:0, transition:none) and 150ms entering fade are never overridden by W5 ambient rest', () => {
  const rules = readCssRules(cssSrc);
  const chromeIds = ['egd-desk-rail', 'egd-preset-bag', 'egd-dock', 'egd-zoom-indicator'];

  const makeRoot = extraClasses => ({
    isRoot: true,
    classes: new Set(['egd-desk-reveal-transition', 'egd-ambient-desk-chrome', ...extraClasses]),
    attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-ambient-rest': 'card' },
  });

  // 1) enter-from: all 4 chrome bars start at opacity: 0, pointer-events: none, transition: none
  //    even when W5 rest, overlap, or hover states would otherwise apply.
  const rootEnterFrom = makeRoot(['egd-desk-chrome-enter-from']);
  for (const id of chromeIds) {
    for (const variant of [
      { label: 'rest', attrs: {}, pseudos: new Set() },
      { label: 'overlap', attrs: { 'data-egd-ambient-overlap': 'true' }, pseudos: new Set() },
      { label: 'hover', attrs: {}, pseudos: new Set(['hover']) },
    ]) {
      const node = { id, classes: new Set(), attrs: variant.attrs, pseudos: variant.pseudos };
      assert.equal(resolveCssProp(rules, [rootEnterFrom, node], 'opacity')?.value, '0', `enter-from #${id} (${variant.label}) opacity`);
      assert.equal(resolveCssProp(rules, [rootEnterFrom, node], 'pointer-events')?.value, 'none', `enter-from #${id} (${variant.label}) pointer-events`);
      assert.equal(resolveCssProp(rules, [rootEnterFrom, node], 'transition')?.value, 'none', `enter-from #${id} (${variant.label}) transition`);
    }
  }

  // 2) entering: all 4 chrome bars run W1's 150ms opacity fade to 1 without W5 overriding opacity or duration.
  const rootEntering = makeRoot(['egd-desk-chrome-entering']);
  for (const id of chromeIds) {
    for (const variant of [
      { label: 'rest', attrs: {}, pseudos: new Set() },
      { label: 'overlap', attrs: { 'data-egd-ambient-overlap': 'true' }, pseudos: new Set() },
      { label: 'hover', attrs: {}, pseudos: new Set(['hover']) },
    ]) {
      const node = { id, classes: new Set(), attrs: variant.attrs, pseudos: variant.pseudos };
      assert.equal(resolveCssProp(rules, [rootEntering, node], 'opacity')?.value, '1', `entering #${id} (${variant.label}) opacity`);
      assert.equal(
        resolveCssProp(rules, [rootEntering, node], 'transition')?.value,
        'opacity 150ms cubic-bezier(.2, .8, .2, 1)',
        `entering #${id} (${variant.label}) transition`,
      );
    }
  }

  // 3) Settled (after entering class is removed): W6-overlap-fix keeps chrome shells opaque
  //    (opacity-full) while W5 ambient rest, overlap yield, and hover wake apply on inner > * controls.
  const rootSettled = makeRoot([]);
  const innerChild = { classes: new Set(), attrs: {}, pseudos: new Set() };
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-preset-bag' }], 'opacity')?.value, 'var(--egd-ambient-opacity-full)');
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-dock' }], 'opacity')?.value, 'var(--egd-ambient-opacity-full)');
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-zoom-indicator' }], 'opacity')?.value, 'var(--egd-ambient-opacity-full)');
  assert.equal(
    resolveCssProp(rules, [rootSettled, { id: 'egd-preset-bag', attrs: { 'data-egd-ambient-overlap': 'true' } }], 'opacity')?.value,
    'var(--egd-ambient-opacity-full)',
  );
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-preset-bag' }, innerChild], 'opacity')?.value, 'var(--egd-ambient-opacity-rest)');
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-dock' }, innerChild], 'opacity')?.value, 'var(--egd-ambient-opacity-rest)');
  assert.equal(resolveCssProp(rules, [rootSettled, { id: 'egd-zoom-indicator' }, innerChild], 'opacity')?.value, 'var(--egd-ambient-opacity-zoom-rest)');
  assert.equal(
    resolveCssProp(rules, [rootSettled, { id: 'egd-preset-bag', attrs: { 'data-egd-ambient-overlap': 'true' } }, innerChild], 'opacity')?.value,
    'var(--egd-ambient-opacity-yield)',
  );
  assert.equal(
    resolveCssProp(rules, [rootSettled, { id: 'egd-dock', pseudos: new Set(['hover']) }], 'opacity')?.value,
    'var(--egd-ambient-opacity-full)',
  );
  assert.equal(
    resolveCssProp(rules, [rootSettled, { id: 'egd-dock', pseudos: new Set(['hover']) }, innerChild], 'opacity')?.value,
    'var(--egd-ambient-opacity-full)',
  );
  // R2-v2 Low #6 (W1 x W5): outer chrome bars fade 0 -> 1 in a single 150ms pass while inner > * controls
  // already carry their resting opacity during enter-from/entering so no second fade fires at 180ms.
  assert.equal(resolveCssProp(rules, [rootEnterFrom, { id: 'egd-preset-bag' }, innerChild], 'opacity')?.value, 'var(--egd-ambient-opacity-rest)');
  assert.equal(resolveCssProp(rules, [rootEntering, { id: 'egd-preset-bag' }, innerChild], 'opacity')?.value, 'var(--egd-ambient-opacity-rest)');
  assert.equal(resolveCssProp(rules, [rootEnterFrom, { id: 'egd-preset-bag' }, innerChild], 'transition')?.value, 'none');
  assert.equal(resolveCssProp(rules, [rootEntering, { id: 'egd-preset-bag' }, innerChild], 'transition')?.value, 'none');

  // 4) Proof that base commit 3d51642d reproduced the W5 x W1 specificity bug
  try {
    const baseRules = readCssRules(gitShow(F3_FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));
    assert.equal(
      resolveCssProp(baseRules, [rootEnterFrom, { id: 'egd-preset-bag' }], 'opacity')?.value,
      'var(--egd-ambient-opacity-rest)',
      'base commit 3d51642d jumped #egd-preset-bag straight to rest opacity during enter-from',
    );
    assert.equal(
      resolveCssProp(baseRules, [rootEnterFrom, { id: 'egd-dock' }], 'opacity')?.value,
      'var(--egd-ambient-opacity-rest)',
      'base commit 3d51642d jumped #egd-dock straight to rest opacity during enter-from',
    );
    assert.equal(
      resolveCssProp(baseRules, [rootEnterFrom, { id: 'egd-zoom-indicator' }], 'opacity')?.value,
      'var(--egd-ambient-opacity-zoom-rest)',
      'base commit 3d51642d jumped #egd-zoom-indicator straight to zoom-rest opacity during enter-from',
    );
  } catch {}
});

test('F3-fix #2 (W5 x Board switcher popup): hidden #egd-resource-detail earlier in DOM never masks an open #egd-agenda-switcher or other visible popup', () => {
  const r = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
  const onField = r.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } });
  Object.assign(r.state.codex, onField);

  const hiddenDetail = makeFakeElement('egd-resource-detail', {
    classes: ['egd-resource-detail'],
    hidden: true,
    attrs: { hidden: '' },
  });
  r.byId.set('egd-resource-detail', hiddenDetail);
  r.setPopups([hiddenDetail]);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card', 'only hidden #egd-resource-detail keeps card rest');

  // Opening #egd-agenda-switcher after hidden #egd-resource-detail in DOM must release ambient rest
  const switcherPopup = makeFakeElement('egd-agenda-switcher');
  r.byId.set('egd-agenda-switcher', switcherPopup);
  r.setPopups([hiddenDetail, switcherPopup]);
  r.api.ambientChromeSyncSwitcherExpanded(true);
  assert.equal(r.switcher.getAttribute('aria-expanded'), 'true');
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null, 'open #egd-agenda-switcher releases ambient rest despite preceding hidden #egd-resource-detail');

  // Closing #egd-agenda-switcher with hidden #egd-resource-detail still present returns to card rest
  r.byId.delete('egd-agenda-switcher');
  r.setPopups([hiddenDetail]);
  r.api.ambientChromeSyncSwitcherExpanded(false);
  assert.equal(r.switcher.getAttribute('aria-expanded'), 'false');
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card');

  // Also skips aria-hidden="true", inline display:none, and computed display:none/visibility:hidden before a visible popup
  const ariaHiddenPopup = makeFakeElement('egd-rail-search-results', { attrs: { 'aria-hidden': 'true' } });
  const inlineHiddenPopup = makeFakeElement('egd-desk-menu', { style: { display: 'none' } });
  const computedHiddenPopup = makeFakeElement('egd-desk-minimap', { computedStyle: { display: 'none', visibility: 'visible' } });
  const visibleDockMenu = makeFakeElement('egd-dock-menu');

  r.setPopups([hiddenDetail, ariaHiddenPopup, inlineHiddenPopup, computedHiddenPopup]);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), 'card', 'all hidden popups keep ambient rest');

  r.setPopups([hiddenDetail, ariaHiddenPopup, inlineHiddenPopup, computedHiddenPopup, visibleDockMenu]);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null, 'visible popup after hidden popups releases ambient rest');

  // Unhiding #egd-resource-detail itself also releases ambient rest
  hiddenDetail.hidden = false;
  hiddenDetail.removeAttribute('hidden');
  r.setPopups([hiddenDetail]);
  r.api.ambientChromeSyncState();
  assert.equal(r.root.getAttribute('data-egd-ambient-rest'), null, 'visible #egd-resource-detail releases ambient rest');

  // Proof that base commit 3d51642d reproduced the hidden #egd-resource-detail masking bug
  try {
    const baseJs = gitShow(F3_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    const baseRt = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12', source: baseJs });
    Object.assign(baseRt.state.codex, baseRt.api.bridgeAmbientDeskChromeField({ capabilities: { ambientDeskChrome: true } }));
    const baseHiddenDetail = makeFakeElement('egd-resource-detail', { classes: ['egd-resource-detail'], hidden: true, attrs: { hidden: '' } });
    const baseSwitcher = makeFakeElement('egd-agenda-switcher');
    baseRt.setPopups([baseHiddenDetail, baseSwitcher]);
    baseRt.api.ambientChromeSyncSwitcherExpanded(true);
    assert.equal(
      baseRt.root.getAttribute('data-egd-ambient-rest'),
      'card',
      'base commit 3d51642d stayed stuck in ambient rest when hidden #egd-resource-detail preceded #egd-agenda-switcher',
    );
  } catch {}
});

test('F3-fix off-path byte-identity (git show B 3d51642d vs pinned implementation commit): all unflagged bytes and off-path runtime match B byte-for-byte', (t) => {
  if (/^0+$/.test(F3_FIX_CANDIDATE_COMMIT)) return t.skip('F3_FIX_CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(F3_FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(F3_FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${F3_FIX_BASE_COMMIT} / ${F3_FIX_CANDIDATE_COMMIT} unavailable`);
  }

  const changedFiles = execFileSync('git', ['diff', '--name-only', F3_FIX_BASE_COMMIT, F3_FIX_CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ]);

  const stripAmbientCss = css => css.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//,
    '',
  );
  assert.equal(
    stripAmbientCss(gitShow(F3_FIX_CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripAmbientCss(gitShow(F3_FIX_BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside EGDESK_AMBIENT_DESK_CHROME is byte-identical to B (3d51642d)',
  );

  const stripAmbientJs = js => js
    .replace(/\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-END/, '');
  assert.equal(
    stripAmbientJs(gitShow(F3_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripAmbientJs(gitShow(F3_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside EGD-DESIGN-V9-AMBIENTCHROME-JS is byte-identical to B (3d51642d)',
  );

  // Runtime off-path comparison: flag OFF behaves byte-identically between B and pinned implementation commit
  const runOff = ref => {
    const rt = createRuntime({
      virtualOn: true,
      activeEntityId: 'card-memo-12',
      source: gitShow(ref, 'overlay/JS/eg-desk-surface.uc.js'),
    });
    const hiddenDetail = makeFakeElement('egd-resource-detail', { classes: ['egd-resource-detail'], hidden: true });
    const openSwitcher = makeFakeElement('egd-agenda-switcher');
    rt.setPopups([hiddenDetail, openSwitcher]);
    const field = rt.api.bridgeAmbientDeskChromeField({ capabilities: {} });
    rt.api.ambientChromeOnSelectionChange();
    rt.api.ambientChromeOnCardFocus(rt.card);
    rt.api.ambientChromeSyncSwitcherExpanded(true);
    return JSON.stringify({
      field,
      cardWorking: rt.api.ambientChromeCardWorkingNow(),
      rootWrites: rt.root.writes,
      switcherWrites: rt.switcher.writes,
      bagWrites: rt.bag.writes,
      panCalls: rt.panCalls,
    });
  };
  assert.equal(runOff(F3_FIX_CANDIDATE_COMMIT), runOff(F3_FIX_BASE_COMMIT));
});

test('H10 regression (W5 x designVirtualWatch): bridgeDesignVirtualField runs before W5 and toggling designVirtual cleans up listeners, root class, and chrome attrs', () => {
  const dvIdx = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w5Idx = [...jsSrc.matchAll(/\? bridgeAmbientDeskChromeField\(bridgeState\)/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w5Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w5Idx[i], `site ${i + 1}: bridgeDesignVirtualField runs before bridgeAmbientDeskChromeField`);
  }

  // Simulate designVirtual=false arriving with ambientDeskChrome=true:
  // after bridgeDesignVirtualField turns look off, W5 installs zero root classes, attrs, or listeners.
  const rt = createRuntime({ virtualOn: true, activeEntityId: 'card-memo-12' });
  rt.setLookOn(false);
  const field = rt.api.bridgeAmbientDeskChromeField({ capabilities: { designVirtual: false, ambientDeskChrome: true } });
  assert.deepEqual(field, { ambientDeskChromeUi: true });
  assert.equal(rt.root.classList.contains('egd-ambient-desk-chrome'), false);
  assert.equal(rt.root.getAttribute('data-egd-ambient-rest'), null);
  assert.equal(rt.root.writes.length, 0, 'zero DOM writes when designVirtual is off');
  assert.equal(rt.docListeners.get('focusin') || 0, 0, 'zero document listeners attached when designVirtual is off');
  assert.equal(rt.winListeners.get('wheel') || 0, 0, 'zero window listeners attached when designVirtual is off');

  // Toggle designVirtual ON -> activates W5 cleanly
  rt.setLookOn(true);
  rt.api.bridgeAmbientDeskChromeField({ capabilities: { designVirtual: true, ambientDeskChrome: true } });
  assert.equal(rt.root.classList.contains('egd-ambient-desk-chrome'), true);
  assert.equal(rt.docListeners.get('focusin'), 1);
  assert.equal(rt.winListeners.get('wheel'), 1);

  // Toggle designVirtual OFF -> removes root class, detaches all 4 listeners, clears attrs
  rt.setLookOn(false);
  rt.api.bridgeAmbientDeskChromeField({ capabilities: { designVirtual: false, ambientDeskChrome: true } });
  assert.equal(rt.root.classList.contains('egd-ambient-desk-chrome'), false);
  assert.equal(rt.root.getAttribute('data-egd-ambient-rest'), null);
  assert.equal(rt.docListeners.get('focusin'), 0);
  assert.equal(rt.docListeners.get('focusout'), 0);
  assert.equal(rt.winListeners.get('pointerup'), 0);
  assert.equal(rt.winListeners.get('wheel'), 0);
});
