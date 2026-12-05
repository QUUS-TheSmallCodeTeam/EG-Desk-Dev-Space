// W5 (EGDESK_AMBIENT_DESK_CHROME, default off): unit tests, CSS/static/rules guards,
// and git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = 'efdb2475efe85d0194115fe0860043e12aa27730';
const CANDIDATE_COMMIT = '24502c8197b43f0d5afb53736eee5d1f575b9dce';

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

function makeFakeElement(id, { classes = [], rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }, hidden = false } = {}) {
  const attrs = new Map();
  const classSet = new Set(classes);
  const writes = [];
  return {
    id,
    hidden,
    isConnected: true,
    attrs,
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

function createRuntime({ virtualOn = true, activeEntityId = null } = {}) {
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
  let openPopup = null;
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
      if (sel.includes('#egd-agenda-switcher')) return openPopup;
      return null;
    },
    addEventListener: (t, fn) => docListeners.set(t, (docListeners.get(t) || 0) + 1),
    removeEventListener: (t, fn) => docListeners.set(t, Math.max(0, (docListeners.get(t) || 0) - 1)),
  };
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t) => winListeners.set(t, (winListeners.get(t) || 0) + 1),
    removeEventListener: (t) => winListeners.set(t, Math.max(0, (winListeners.get(t) || 0) - 1)),
    requestAnimationFrame: fn => { const id = nextFrame++; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => { frames.delete(id); },
    setTimeout: fn => { const id = nextFrame++; frames.set(id, fn); return id; },
    clearTimeout: id => { frames.delete(id); },
  };
  const Element = Object;
  const designVirtualWatch = { isOn: () => lookOn };
  const block = extractJsBlock(jsSrc);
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
    setOpenPopup: v => { openPopup = v; },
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

// ---- B. Static, rules, CSS token, and hygiene guards ----

test('static guards: BRIDGE_COMPOSITION, capability, V9 hook scope, designVirtualWatch, copy constant, CSS tokens and hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_AMBIENT_DESK_CHROME'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /process\.env\.EGDESK_AMBIENT_DESK_CHROME === 'on' \? \{ ambientDeskChrome: true \} : \{\}/);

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
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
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
