// W18 (flag EGDESK_ACCENT_ROLE_DISCIPLINE, capability accentRoleDiscipline, default on with =off/0/false/no/disabled opt-out):
// Reserves --egd-primary strictly for selection and keyboard focus across three remaining
// accent-mixed surfaces from V2 section 2 #4:
//   1) Search popup (#egd-rail-search-results): Board/Canvas/File/Agent type badges, current chip, hover.
//   2) Memo card ask row (#egd-canvas-layer .egd-memo-card): neutral ask send button, bounded long
//      Agent name so the optional question input stays readable, and neutral open/cancel links.
//   3) Topbar save button (#egd-desk-rail .egd-rail-icon.egd-rail-save-btn): neutral action surface.
// Verifies flag registration, V9 hook scope, CSS token/a11y/reduced-motion rules, zero DOM access
// when off (including designVirtual toggling), on/off lifecycle cleanup, isolated headless browser
// cascade/contrast/layout, and pinned git show off-path byte-identity against B.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { contrastRatio, parseColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const CANDIDATE_COMMIT = '011cd2ba94b199bc23ebc5e720526c69aac4aeb4';
const FIX_BASE_COMMIT = '9bccfb4fb6212c1db91d5ac35013e6a3c0b93983';
const FIX_CANDIDATE_COMMIT = '9dad2e47c03cd0c712982d61dd1a9a37c649e65b';

const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const BRIDGE_REL = 'helper/codex-bridge-server.mjs';
const CHECK_REL = 'helper/egdesk-real-engine-check.mjs';

function gitShow(ref, rel) {
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const baseText = rel => gitShow(BASE_COMMIT, rel);
const candidateText = rel => gitShow(CANDIDATE_COMMIT, rel);
const workingText = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8');

const BASE_JS = (() => {
  try { return baseText(JS_REL); }
  catch (error) {
    if (error.code !== 'EGUARD') throw error;
    return null;
  }
})();
const needsGit = { skip: BASE_JS === null && 'gate guard blocks git' };
const CAND_JS = workingText(JS_REL);
const CAND_CSS = workingText(CSS_REL);

function extractSection(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-ACCENTROLE-JS-BEGIN');
  const endMarker = '  // EGD-DESIGN-V9-ACCENTROLE-JS-END';
  const end = src.indexOf(endMarker, begin);
  assert.ok(begin > 0 && end > begin, 'ACCENTROLE V9 JS section found');
  return src.slice(begin, end + endMarker.length);
}

function extractCssBlock(css) {
  const m = css.match(/\/\* EGD-FLAG-BEGIN EGDESK_ACCENT_ROLE_DISCIPLINE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ACCENT_ROLE_DISCIPLINE \*\//);
  assert.ok(m, 'EGDESK_ACCENT_ROLE_DISCIPLINE CSS block found');
  return m[0];
}

function makeFakeButton({ textContent = 'Conversational Coding Agent에게 묻기', title = '선택한 Agent의 대화방으로 이 메모와 질문을 보냅니다. 저장만으로는 아무 Agent도 부르지 않습니다.', ariaLabel = null } = {}) {
  const attrs = new Map();
  if (title !== null) attrs.set('title', title);
  if (ariaLabel !== null) attrs.set('aria-label', ariaLabel);
  let reads = 0;
  let writes = 0;
  const datasetStore = {};
  const dataset = new Proxy(datasetStore, {
    get(target, prop) { reads += 1; return target[prop]; },
    set(target, prop, value) { writes += 1; target[prop] = String(value); return true; },
    deleteProperty(target, prop) { writes += 1; delete target[prop]; return true; },
  });
  return {
    textContent,
    dataset,
    getAttribute(k) { reads += 1; return attrs.has(k) ? attrs.get(k) : null; },
    setAttribute(k, v) { writes += 1; attrs.set(k, String(v)); },
    removeAttribute(k) { writes += 1; attrs.delete(k); },
    hasAttribute(k) { reads += 1; return attrs.has(k); },
    snapshot() {
      return {
        textContent: this.textContent,
        attrs: Object.fromEntries([...attrs.entries()].sort()),
        dataset: { ...datasetStore },
      };
    },
    counts() { return { reads, writes }; },
    resetCounts() { reads = 0; writes = 0; },
  };
}

function makeHarness(src, { lookOn = true, buttons = [] } = {}) {
  const section = extractSection(src);
  let look = lookOn;
  let domReads = 0;
  let domWrites = 0;
  let moCreated = 0;
  let moDisconnected = 0;
  let winAddCount = 0;
  let winRemoveCount = 0;
  const observers = [];
  const winListeners = new Map();

  const rootClasses = new Set();
  const rootAttrs = new Map();

  const root = {
    classList: {
      contains(c) { domReads += 1; return rootClasses.has(c); },
      add(c) { domWrites += 1; rootClasses.add(c); },
      remove(c) { domWrites += 1; rootClasses.delete(c); },
    },
    getAttribute(k) { domReads += 1; return rootAttrs.has(k) ? rootAttrs.get(k) : null; },
    setAttribute(k, v) { domWrites += 1; rootAttrs.set(k, String(v)); },
    removeAttribute(k) { domWrites += 1; rootAttrs.delete(k); },
    hasAttribute(k) { domReads += 1; return rootAttrs.has(k); },
  };

  const doc = {
    get documentElement() { domReads += 1; return root; },
    getElementById() { domReads += 1; return null; },
    querySelector() { domReads += 1; return buttons[0] || null; },
    querySelectorAll(sel) {
      domReads += 1;
      if (sel === '.egd-memo-card .egd-memo-ask-send') return buttons;
      return [];
    },
  };

  class FakeMO {
    constructor(cb) {
      moCreated += 1;
      this.cb = cb;
      this.observed = false;
      observers.push(this);
    }
    observe() { this.observed = true; }
    disconnect() {
      if (this.observed) moDisconnected += 1;
      this.observed = false;
    }
    trigger() {
      if (this.observed) this.cb([]);
    }
  }

  const win = {
    MutationObserver: FakeMO,
    addEventListener(type, fn) {
      winAddCount += 1;
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winRemoveCount += 1;
      winListeners.get(type)?.delete(fn);
    },
    fireUnload() {
      for (const fn of [...(winListeners.get('unload') || [])]) fn();
    },
  };

  const designVirtualWatch = {
    isOn() { return look; },
  };
  const state = { codex: {} };

  const fn = compileFunction(
    `${section}
    return {
      ACCENT_ROLE_DISCIPLINE_COPY,
      accentRoleDisciplineEnabled,
      accentRoleDisciplineOn,
      accentRoleDisciplineDecorateMemoAsk,
      syncAccentRoleDisciplineActive,
      bridgeAccentRoleDisciplineField,
      decoratedCount: () => accentRoleDecoratedButtons.size,
    };`,
    ['document', 'window', 'designVirtualWatch', 'state'],
  );

  const api = fn(doc, win, designVirtualWatch, state);
  return {
    api,
    state,
    rootClasses,
    rootAttrs,
    observers,
    win,
    setLook(next) {
      look = next === true;
      for (const obs of observers) obs.trigger();
    },
    setLookDirect(next) {
      look = next === true;
    },
    counts() {
      return { domReads, domWrites, moCreated, moDisconnected, winAddCount, winRemoveCount };
    },
    resetCounts() {
      domReads = 0;
      domWrites = 0;
      moCreated = 0;
      moDisconnected = 0;
      winAddCount = 0;
      winRemoveCount = 0;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// 1. Flag registration, V9 hook scope, fixed first lines, and single copy constant
// ---------------------------------------------------------------------------------------------------------------------
test('flag registration: BRIDGE_COMPOSITION lists EGDESK_ACCENT_ROLE_DISCIPLINE and bridge exposes isDefaultOnFlag conditional spread with opt-out', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ACCENT_ROLE_DISCIPLINE'));
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === 'EGDESK_ACCENT_ROLE_DISCIPLINE').length, 1);
  const bridge = workingText(BRIDGE_REL);
  assert.match(bridge, /^ {8}\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_ACCENT_ROLE_DISCIPLINE\) \? \{ accentRoleDiscipline: true \} : \{\}\),$/m);
  assert.equal((bridge.match(/EGDESK_ACCENT_ROLE_DISCIPLINE/g) || []).length, 2, 'comment + condition only');
  const helperDecl = bridge.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'isDefaultOnFlag helper must exist');
  const spread = '...(isDefaultOnFlag(process.env.EGDESK_ACCENT_ROLE_DISCIPLINE) ? { accentRoleDiscipline: true } : {})';
  const evalCap = envVal => new Function('process', `${helperDecl}; return { ${spread} };`)({
    env: envVal === undefined ? {} : { EGDESK_ACCENT_ROLE_DISCIPLINE: envVal },
  });
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap(onVal), { accentRoleDiscipline: true }, `ON value ${String(onVal)} enables accentRoleDiscipline`);
  }
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalCap(offVal);
    assert.deepEqual(caps, {}, `opt-out value ${offVal} must omit accentRoleDiscipline`);
    assert.equal(Object.hasOwn(caps, 'accentRoleDiscipline'), false);
  }
});

test('V9 hook scope, fixed first lines, designVirtualWatch look check, and single copy constant', () => {
  const { problems } = scopeProblems(CAND_JS);
  assert.deepEqual(problems, []);
  assert.match(CAND_JS, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);
  const section = extractSection(CAND_JS);
  assert.match(section, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  assert.match(section, /const ACCENT_ROLE_DISCIPLINE_COPY = Object\.freeze\(/);
  // Every user-facing Korean string inside the section lives inside ACCENT_ROLE_DISCIPLINE_COPY or the pure suffix helper.
  const withoutCopy = section
    .replace(/const ACCENT_ROLE_DISCIPLINE_COPY = Object\.freeze\(\{[\s\S]*?\}\);/, '')
    .replace(/const suffix = '에게 묻기';/, '');
  const commentsRemoved = withoutCopy.replace(/\/\/[^\n]*/g, '');
  assert.equal(/[가-힣]/.test(commentsRemoved), false, 'no stray Korean copy outside ACCENT_ROLE_DISCIPLINE_COPY');
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. CSS discipline, token purity, contrast/forced-colors/reduced-motion pairs
// ---------------------------------------------------------------------------------------------------------------------
test('CSS: pre-look flagged block is token-only with no color/opacity literals, no backdrop-filter, and full a11y/reduced-motion pairs', () => {
  const lookBegin = CAND_CSS.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const blockStart = CAND_CSS.indexOf('/* EGD-FLAG-BEGIN EGDESK_ACCENT_ROLE_DISCIPLINE */');
  const blockEnd = CAND_CSS.indexOf('/* EGD-FLAG-END EGDESK_ACCENT_ROLE_DISCIPLINE */');
  assert.ok(blockStart > 0 && blockEnd > blockStart && blockEnd < lookBegin, 'flag block sits strictly before look marker');

  const block = extractCssBlock(CAND_CSS);
  assert.doesNotMatch(block, /egd-design-virtual|egdv-/, 'pre-look pure');
  const rulesOnly = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rulesOnly, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(rulesOnly, /#[0-9a-fA-F]{3,8}\b/, 'no hex color literals');
  assert.doesNotMatch(rulesOnly, /\brgba?\s*\(/, 'no rgb/rgba literals');
  assert.doesNotMatch(rulesOnly, /\bopacity\s*:/, 'no numeric opacity literals');

  assert.match(block, /@media \(prefers-contrast: more\)/);
  assert.match(block, /@media \(forced-colors: active\)/);
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(block, /:root\.egd-accent-role-discipline\[data-egd-accent-role-discipline="1"\]\[data-egd-motion="reduce"\]/);

  // Verify all three V2 section 2 #4 targets are covered and do not paint with --egd-primary
  assert.match(rulesOnly, /#egd-rail-search-results \.egd-rail-search-type:is\(/);
  assert.match(rulesOnly, /\.egd-rail-search-type-agenda/);
  assert.match(rulesOnly, /\.egd-rail-search-type-card/);
  assert.match(rulesOnly, /\.egd-rail-search-type-ask/);
  assert.match(rulesOnly, /#egd-rail-search-results \.egd-rail-search-current/);
  assert.match(rulesOnly, /#egd-rail-search-results \.egd-rail-search-result:hover:not\(\.egd-rail-search-result-active\)/);
  assert.match(rulesOnly, /#egd-canvas-layer \.egd-memo-card button\.egd-memo-ask-send/);
  assert.match(rulesOnly, /#egd-canvas-layer \.egd-memo-card \.egd-memo-ask-question/);
  assert.match(rulesOnly, /#egd-desk-rail \.egd-rail-icon\.egd-rail-save-btn/);
  assert.doesNotMatch(rulesOnly, /var\(--egd-primary/, 'flag block never paints non-focus elements with --egd-primary');
  assert.match(rulesOnly, /outline: var\(--egd-focus-outline\);/, 'keyboard focus ring preserved');
});

// ---------------------------------------------------------------------------------------------------------------------
// 3. Runtime proof: zero DOM queries/mutations when off (including designVirtual toggle) + clean on/off lifecycle
// ---------------------------------------------------------------------------------------------------------------------
test('runtime OFF: zero DOM queries or mutations even while designVirtual toggles on and off', () => {
  const btn = makeFakeButton();
  const h = makeHarness(CAND_JS, { lookOn: true, buttons: [btn] });

  assert.deepEqual(h.api.bridgeAccentRoleDisciplineField({ capabilities: {} }), {});
  assert.equal(h.api.accentRoleDisciplineOn(), false);
  assert.equal(h.api.syncAccentRoleDisciplineActive(), false);
  assert.equal(h.api.accentRoleDisciplineDecorateMemoAsk(btn), false);

  // Simulate designVirtual toggling multiple times while capability is off
  for (const nextLook of [false, true, false, true]) {
    h.setLookDirect(nextLook);
    assert.equal(h.api.syncAccentRoleDisciplineActive(), false);
    assert.deepEqual(h.api.bridgeAccentRoleDisciplineField({ capabilities: { designVirtual: nextLook } }), {});
    assert.equal(h.api.accentRoleDisciplineDecorateMemoAsk(btn), false);
  }

  assert.deepEqual(h.counts(), {
    domReads: 0,
    domWrites: 0,
    moCreated: 0,
    moDisconnected: 0,
    winAddCount: 0,
    winRemoveCount: 0,
  });
  assert.deepEqual(btn.counts(), { reads: 0, writes: 0 });
  assert.equal(h.rootClasses.size, 0);
  assert.equal(h.rootAttrs.size, 0);
});

test('runtime ON/OFF: activates with capability + look, decorates long memo ask button, restores cleanly on look-off and cap-off', () => {
  const btn = makeFakeButton({ textContent: 'Conversational Coding Agent에게 묻기' });
  const beforeSnap = btn.snapshot();
  const h = makeHarness(CAND_JS, { lookOn: true, buttons: [btn] });

  // Turn capability ON
  const fieldOn = h.api.bridgeAccentRoleDisciplineField({ capabilities: { accentRoleDiscipline: true } });
  assert.deepEqual(fieldOn, { accentRoleDisciplineUi: true });
  h.state.codex.accentRoleDisciplineUi = true;
  assert.equal(h.rootClasses.has('egd-accent-role-discipline'), true);
  assert.equal(h.rootAttrs.get('data-egd-accent-role-discipline'), '1');
  assert.equal(btn.snapshot().dataset.egdAccentClipped, '1');
  assert.match(btn.snapshot().attrs.title, /Conversational Coding Agent에게 이 메모와 질문을 보냅니다/);
  assert.equal(btn.snapshot().attrs['aria-label'], 'Conversational Coding Agent에게 묻기');

  // Toggle designVirtual OFF via MutationObserver -> root and button restore cleanly
  h.setLook(false);
  assert.equal(h.api.accentRoleDisciplineOn(), false);
  assert.equal(h.rootClasses.has('egd-accent-role-discipline'), false);
  assert.equal(h.rootAttrs.has('data-egd-accent-role-discipline'), false);
  assert.deepEqual(btn.snapshot(), beforeSnap);

  // Toggle designVirtual back ON -> reactivates and re-decorates
  h.setLook(true);
  assert.equal(h.api.accentRoleDisciplineOn(), true);
  assert.equal(h.rootClasses.has('egd-accent-role-discipline'), true);
  assert.equal(btn.snapshot().dataset.egdAccentClipped, '1');

  // Turn capability OFF -> cleans up root, buttons, observer, and unload listener
  const fieldOff = h.api.bridgeAccentRoleDisciplineField({ capabilities: {} });
  assert.deepEqual(fieldOff, { accentRoleDisciplineUi: false });
  assert.equal(h.rootClasses.has('egd-accent-role-discipline'), false);
  assert.equal(h.rootAttrs.has('data-egd-accent-role-discipline'), false);
  assert.deepEqual(btn.snapshot(), beforeSnap);
  assert.equal(h.counts().moDisconnected, 1);
  assert.equal(h.counts().winRemoveCount, 1);

  // Subsequent OFF toggles touch zero DOM
  h.resetCounts();
  btn.resetCounts();
  h.setLookDirect(false);
  h.api.syncAccentRoleDisciplineActive();
  h.setLookDirect(true);
  h.api.syncAccentRoleDisciplineActive();
  assert.equal(h.counts().domReads, 0);
  assert.equal(h.counts().domWrites, 0);
  assert.deepEqual(btn.counts(), { reads: 0, writes: 0 });
});

test('review regressions (w-08): prunes detached buttons from Set, restores aria-label on empty text, and matches forced-colors box-shadow specificity', () => {
  // Medium #4a: detached buttons (isConnected === false) are pruned so closed memo subtrees do not leak
  const detachedButtons = Array.from({ length: 15 }, (_, i) => {
    const b = makeFakeButton({ textContent: `Agent${i}에게 묻기` });
    b.isConnected = true;
    return b;
  });
  const liveBtn = makeFakeButton({ textContent: 'Codex에게 묻기' });
  liveBtn.isConnected = true;
  const h = makeHarness(CAND_JS, { lookOn: true, buttons: [] });
  h.api.bridgeAccentRoleDisciplineField({ capabilities: { accentRoleDiscipline: true } });
  for (const b of detachedButtons) h.api.accentRoleDisciplineDecorateMemoAsk(b);
  assert.equal(h.api.decoratedCount(), 15);
  for (const b of detachedButtons) b.isConnected = false;
  h.api.accentRoleDisciplineDecorateMemoAsk(liveBtn);
  assert.equal(h.api.decoratedCount(), 1, 'all 15 detached buttons pruned on decorate');

  // Medium #4b: empty label restores original aria-label (or removes it when originally absent)
  assert.equal(liveBtn.getAttribute('aria-label'), 'Codex에게 묻기');
  liveBtn.textContent = '';
  h.api.accentRoleDisciplineDecorateMemoAsk(liveBtn);
  assert.equal(liveBtn.getAttribute('aria-label'), null, 'stale aria-label removed when text becomes empty');

  const btnWithOrigAria = makeFakeButton({ textContent: 'Codex에게 묻기', ariaLabel: '메모 질문 보내기' });
  btnWithOrigAria.isConnected = true;
  h.api.accentRoleDisciplineDecorateMemoAsk(btnWithOrigAria);
  assert.equal(btnWithOrigAria.getAttribute('aria-label'), 'Codex에게 묻기');
  btnWithOrigAria.textContent = '   ';
  h.api.accentRoleDisciplineDecorateMemoAsk(btnWithOrigAria);
  assert.equal(btnWithOrigAria.getAttribute('aria-label'), '메모 질문 보내기', 'restores original aria-label when text becomes empty');

  // Low #1: @media (forced-colors: active) selector specificity matches (1,5,0) type badge rules
  const cssBlock = extractCssBlock(CAND_CSS);
  const forcedStart = cssBlock.indexOf('@media (forced-colors: active)');
  const forcedEnd = cssBlock.indexOf('@media (prefers-reduced-motion: reduce)', forcedStart);
  assert.ok(forcedStart > 0 && forcedEnd > forcedStart);
  const forcedBlock = cssBlock.slice(forcedStart, forcedEnd);
  assert.match(forcedBlock, /\.egd-rail-search-type:is\([\s\S]*\.egd-rail-search-type-agenda[\s\S]*\.egd-rail-search-type-ask[\s\S]*\)/);
  assert.match(forcedBlock, /box-shadow:\s*none;/);
});

// ---------------------------------------------------------------------------------------------------------------------
// 4. Off-path byte-identity proof against B (git show, pinned commit SHAs only)
// ---------------------------------------------------------------------------------------------------------------------
function without(text, predicate) {
  return text.split('\n').filter(line => !predicate(line)).join('\n');
}

test('pinned commits: BASE_COMMIT is ancestor of CANDIDATE_COMMIT and only expected production files changed', needsGit, () => {
  const baseSha = execFileSync('git', ['rev-parse', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  const candSha = execFileSync('git', ['rev-parse', `${CANDIDATE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  assert.equal(baseSha, BASE_COMMIT);
  assert.equal(candSha, CANDIDATE_COMMIT);
  execFileSync('git', ['merge-base', '--is-ancestor', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT });
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).filter(f => !f.endsWith('.test.mjs')).sort();
  assert.deepEqual(changed, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ]);
});

test('off path (static via git show): stripping EGDESK_ACCENT_ROLE_DISCIPLINE additions yields BASE_COMMIT byte-for-byte', needsGit, () => {
  const candJs = candidateText(JS_REL);
  const lines = candJs.split('\n');
  const begin = lines.findIndex(l => l.includes('EGD-DESIGN-V9-ACCENTROLE-JS-BEGIN'));
  const end = lines.findIndex(l => l.includes('EGD-DESIGN-V9-ACCENTROLE-JS-END'));
  assert.ok(begin > 0 && end > begin);
  const outside = [...lines.slice(0, begin), ...lines.slice(end + 1)];
  const hookLines = outside.filter(l => /accentRoleDiscipline|AccentRoleDiscipline|ACCENT_ROLE_DISCIPLINE/.test(l));
  assert.equal(hookLines.length, 4, 'exactly four guarded hook lines outside the V9 section');
  const jsBack = outside.filter(l => !hookLines.includes(l)).join('\n');
  assert.equal(jsBack, BASE_JS, 'JS minus flagged additions === BASE_COMMIT');

  const cssBack = candidateText(CSS_REL).replace(
    /\/\* EGD-FLAG-BEGIN EGDESK_ACCENT_ROLE_DISCIPLINE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ACCENT_ROLE_DISCIPLINE \*\/\n\n/,
    '',
  );
  assert.equal(cssBack, baseText(CSS_REL), 'CSS minus flagged block === BASE_COMMIT');

  const bridgeBack = without(candidateText(BRIDGE_REL), l => /EGDESK_ACCENT_ROLE_DISCIPLINE/.test(l));
  assert.equal(bridgeBack, baseText(BRIDGE_REL), 'bridge minus flagged spread === BASE_COMMIT');

  const checkBack = without(candidateText(CHECK_REL), l => /EGDESK_ACCENT_ROLE_DISCIPLINE/.test(l));
  assert.equal(checkBack, baseText(CHECK_REL), 'BRIDGE_COMPOSITION minus flagged line === BASE_COMMIT');
});

test('off path (runtime via git show): candidate with flag off produces byte-identical memo ask button state as BASE_COMMIT', needsGit, () => {
  const pinnedCandJs = candidateText(JS_REL);
  const scenarios = [
    { label: 'Agent에게 묻기…', disabled: true },
    { label: 'Codex에게 묻기', disabled: false },
    { label: 'Conversational Coding Agent에게 묻기', disabled: false },
  ];
  for (const sc of scenarios) {
    const baseBtn = makeFakeButton({ textContent: sc.label });
    const candBtn = makeFakeButton({ textContent: sc.label });
    const h = makeHarness(pinnedCandJs, { lookOn: true, buttons: [candBtn] });
    h.api.bridgeAccentRoleDisciplineField({ capabilities: {} });
    h.api.accentRoleDisciplineDecorateMemoAsk(candBtn);
    assert.deepEqual(candBtn.snapshot(), baseBtn.snapshot(), `scenario ${sc.label}`);
    assert.deepEqual(candBtn.counts(), { reads: 0, writes: 0 });
  }
});

test('review-fix off-path byte-identity via git show (FIX_BASE_COMMIT vs pinned FIX_CANDIDATE_COMMIT, EGUARD-safe)', needsGit, t => {
  if (/^0+$/.test(FIX_CANDIDATE_COMMIT)) return t.skip('FIX_CANDIDATE_COMMIT pinned right after review-fix implementation commit');

  const fixBaseJs = gitShow(FIX_BASE_COMMIT, JS_REL);
  const fixCandJs = gitShow(FIX_CANDIDATE_COMMIT, JS_REL);
  const stripJs = src => src
    .replace(/  \/\/ EGD-DESIGN-V9-ACCENTROLE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ACCENTROLE-JS-END/, '')
    .replace(/  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMRAILCLEARANCE-JS-END/, '');
  assert.equal(stripJs(fixCandJs), stripJs(fixBaseJs), 'eg-desk-surface.uc.js outside both V9 blocks === 9bccfb4f');

  const fixBaseCss = gitShow(FIX_BASE_COMMIT, CSS_REL);
  const fixCandCss = gitShow(FIX_CANDIDATE_COMMIT, CSS_REL);
  const stripCss = src => src
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ACCENT_ROLE_DISCIPLINE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ACCENT_ROLE_DISCIPLINE \*\//, '')
    .replace(/\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_RAIL_CARD_CLEARANCE \*\//, '');
  assert.equal(stripCss(fixCandCss), stripCss(fixBaseCss), 'eg-desk-surface.uc.css outside both flag blocks === 9bccfb4f');

  const candBtn = makeFakeButton({ textContent: 'Conversational Coding Agent에게 묻기' });
  const beforeSnap = candBtn.snapshot();
  const h = makeHarness(fixCandJs, { lookOn: true, buttons: [candBtn] });
  assert.deepEqual(h.api.bridgeAccentRoleDisciplineField({ capabilities: {} }), {});
  h.setLookDirect(false);
  h.api.syncAccentRoleDisciplineActive();
  h.setLookDirect(true);
  h.api.syncAccentRoleDisciplineActive();
  assert.equal(h.api.accentRoleDisciplineDecorateMemoAsk(candBtn), false);
  assert.deepEqual(candBtn.snapshot(), beforeSnap);
  assert.equal(h.counts().domReads, 0);
  assert.equal(h.counts().domWrites, 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// 5. Isolated headless browser cascade, contrast, layout, dark mode, and reduced-motion proof
// ---------------------------------------------------------------------------------------------------------------------
function parseAnyColor(raw) {
  const direct = parseColor(raw);
  if (direct) return direct;
  const srgb = /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+))?\s*\)$/i.exec(String(raw || '').trim());
  if (!srgb) return null;
  const to255 = v => Math.max(0, Math.min(255, Math.round(Number(v) * 255)));
  return {
    r: to255(srgb[1]),
    g: to255(srgb[2]),
    b: to255(srgb[3]),
    a: srgb[4] !== undefined ? Number(srgb[4]) : 1,
  };
}

test('isolated browser: neutralizes search badges/hover, memo ask button/input layout, and topbar save fill across light and dark themes', async t => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'w18-accent-layout-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  const run = expression => gecko.eval(expression);

  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(CAND_CSS)};
    document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.body.innerHTML = \`
      <div id="egd-desk-rail">
        <div class="egd-rail-section egd-rail-right">
          <button type="button" class="egd-rail-icon egd-rail-save-btn">S</button>
        </div>
      </div>
      <div id="egd-rail-search-results">
        <div class="egd-rail-search-scopes">
          <button type="button" class="egd-rail-search-scope" aria-pressed="false">전체</button>
          <button type="button" class="egd-rail-search-scope" aria-pressed="true">Board</button>
        </div>
        <div class="egd-rail-search-list">
          <button type="button" class="egd-rail-search-result" id="res-hover">
            <span class="egd-rail-search-type egd-rail-search-type-agenda">Board</span>
            <span class="egd-rail-search-main"><span class="egd-rail-search-title">물류</span></span>
            <span class="egd-rail-search-current">현재</span>
          </button>
          <button type="button" class="egd-rail-search-result egd-rail-search-result-active" id="res-active">
            <span class="egd-rail-search-type egd-rail-search-type-card">Canvas</span>
            <span class="egd-rail-search-main"><span class="egd-rail-search-title">브라우저</span></span>
          </button>
          <button type="button" class="egd-rail-search-result" id="res-file">
            <span class="egd-rail-search-type egd-rail-search-type-file">파일</span>
            <span class="egd-rail-search-main"><span class="egd-rail-search-title">README</span></span>
          </button>
          <button type="button" class="egd-rail-search-result" id="res-ask">
            <span class="egd-rail-search-type egd-rail-search-type-ask">Agent</span>
            <span class="egd-rail-search-main"><span class="egd-rail-search-title">묻기</span></span>
          </button>
        </div>
      </div>
      <div id="egd-canvas-layer">
        <div class="egd-canvas-card egd-memo-card" style="width: 300px; padding: 10px; box-sizing: border-box;">
          <div class="egd-memo-detail">
            <div class="egd-memo-ask">
              <input type="text" class="egd-memo-ask-question" placeholder="질문 (선택)" />
              <button type="button" class="egd-memo-ask-send">Conversational Coding Agent에게 묻기</button>
            </div>
            <button type="button" class="egd-memo-ask-open">대화 열기</button>
          </div>
        </div>
      </div>
    \`;
  `);

  // Baseline (flag OFF): verify the three surfaces currently paint with primary/primary-container under virtual look
  const offSnap = await run(`(() => {
    const cs = sel => getComputedStyle(document.querySelector(sel));
    const rootCs = getComputedStyle(document.documentElement);
    return {
      primary: rootCs.getPropertyValue('--egd-primary').trim(),
      primaryContainer: rootCs.getPropertyValue('--egd-primary-container').trim(),
      agendaBg: cs('.egd-rail-search-type-agenda').backgroundColor,
      memoBtnBg: cs('button.egd-memo-ask-send').backgroundColor,
      saveBtnBg: cs('.egd-rail-save-btn').backgroundColor,
    };
  })()`);
  assert.deepEqual(parseColor(offSnap.agendaBg), parseColor(offSnap.primaryContainer));
  assert.deepEqual(parseColor(offSnap.memoBtnBg), parseColor(offSnap.primary));
  assert.deepEqual(parseColor(offSnap.saveBtnBg), parseColor(offSnap.primaryContainer));

  // Turn flag ON + reduced-motion attribute
  await gecko.exec(`
    document.documentElement.classList.add('egd-accent-role-discipline');
    document.documentElement.setAttribute('data-egd-accent-role-discipline', '1');
    document.documentElement.setAttribute('data-egd-motion', 'reduce');
  `);

  for (const theme of ['light', 'dark']) {
    await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: theme }]);
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(theme)})`);

    const onSnap = await run(`(() => {
      const cs = sel => getComputedStyle(document.querySelector(sel));
      const rootCs = getComputedStyle(document.documentElement);
      const qRect = document.querySelector('.egd-memo-ask-question').getBoundingClientRect();
      const bRect = document.querySelector('button.egd-memo-ask-send').getBoundingClientRect();
      const askRow = document.querySelector('.egd-memo-ask');
      const rowRect = askRow.getBoundingClientRect();
      const rowCs = getComputedStyle(askRow);
      return {
        primary: rootCs.getPropertyValue('--egd-primary').trim(),
        primaryContainer: rootCs.getPropertyValue('--egd-primary-container').trim(),
        agenda: { bg: cs('.egd-rail-search-type-agenda').backgroundColor, fg: cs('.egd-rail-search-type-agenda').color },
        card: { bg: cs('.egd-rail-search-type-card').backgroundColor, fg: cs('.egd-rail-search-type-card').color },
        file: { bg: cs('.egd-rail-search-type-file').backgroundColor, fg: cs('.egd-rail-search-type-file').color },
        ask: { bg: cs('.egd-rail-search-type-ask').backgroundColor, fg: cs('.egd-rail-search-type-ask').color },
        current: { bg: cs('.egd-rail-search-current').backgroundColor, fg: cs('.egd-rail-search-current').color },
        memoBtn: {
          bg: cs('button.egd-memo-ask-send').backgroundColor,
          fg: cs('button.egd-memo-ask-send').color,
          overflow: cs('button.egd-memo-ask-send').overflowX,
          ellipsis: cs('button.egd-memo-ask-send').textOverflow,
          transition: cs('button.egd-memo-ask-send').transitionDuration,
          width: bRect.width,
          right: bRect.right,
          maxWidth: cs('button.egd-memo-ask-send').maxWidth,
        },
        memoRow: {
          width: rowRect.width,
          contentRight: rowRect.right - parseFloat(rowCs.paddingRight) - parseFloat(rowCs.borderRightWidth),
        },
        memoQuestionWidth: qRect.width,
        memoOpenFg: cs('button.egd-memo-ask-open').color,
        saveBtn: {
          bg: cs('.egd-rail-save-btn').backgroundColor,
          fg: cs('.egd-rail-save-btn').color,
          shadow: cs('.egd-rail-save-btn').boxShadow,
          transition: cs('.egd-rail-save-btn').transitionDuration,
        },
      };
    })()`);

    const prim = parseAnyColor(onSnap.primary);
    const primCont = parseAnyColor(onSnap.primaryContainer);
    for (const [name, pair] of Object.entries({
      agenda: onSnap.agenda,
      card: onSnap.card,
      file: onSnap.file,
      ask: onSnap.ask,
      current: onSnap.current,
      memoBtn: onSnap.memoBtn,
      saveBtn: onSnap.saveBtn,
    })) {
      const bg = parseAnyColor(pair.bg);
      const fg = parseAnyColor(pair.fg);
      assert.ok(bg && fg, `${theme} ${name} colors parse (${pair.bg} / ${pair.fg})`);
      assert.notDeepEqual(bg, prim, `${theme} ${name} bg must not be --egd-primary`);
      assert.notDeepEqual(bg, primCont, `${theme} ${name} bg must not be --egd-primary-container`);
      assert.notDeepEqual(fg, prim, `${theme} ${name} fg must not be --egd-primary`);
      assert.ok(contrastRatio(fg, bg) >= 4.5, `${theme} ${name} WCAG AA >= 4.5`);
    }
    assert.notDeepEqual(parseAnyColor(onSnap.memoOpenFg), prim, `${theme} memo open link must not be --egd-primary`);
    assert.equal(onSnap.saveBtn.shadow, 'none', `${theme} save button drops primary glow`);
    assert.equal(onSnap.saveBtn.transition, '0s', `${theme} save button respects reduced motion`);
    assert.equal(onSnap.memoBtn.transition, '0s', `${theme} memo ask button respects reduced motion`);
    assert.equal(onSnap.memoBtn.overflow, 'hidden');
    assert.equal(onSnap.memoBtn.ellipsis, 'ellipsis');
    assert.ok(onSnap.memoQuestionWidth >= 84, `${theme} memo question input stays readable (${onSnap.memoQuestionWidth}px)`);
    // The 150px cap (this lane's 48% rule of the flag) is replaced on purpose: 258b61e3 wraps the ask row so the send button never clips off
    // the right edge, 050b4eb1 lifts its max-width to 100% and 31ec6ebc makes that win over this flag's rule. The bound is now the row: with the
    // flag on the cap is 100% (not the flag's 48%), the button is never wider than its row nor past its right edge, and (above) the question
    // input stays readable, now on a line of its own.
    assert.equal(onSnap.memoBtn.maxWidth, '100%', `${theme} memo ask button is capped by its row, not by the flag's 48%`);
    assert.ok(onSnap.memoBtn.width <= onSnap.memoRow.width, `${theme} memo ask button is no wider than its row (${onSnap.memoBtn.width}px of ${onSnap.memoRow.width}px)`);
    assert.ok(onSnap.memoBtn.right <= onSnap.memoRow.contentRight + 0.01, `${theme} memo ask button does not run past the right edge of its row (${onSnap.memoBtn.right}px, edge ${onSnap.memoRow.contentRight}px)`);
    // A label far longer than the card, to make the bound bite: it is cut with an ellipsis inside the row, the button stays inside the row's
    // right edge, and the question input is still readable.
    const longSnap = await run(`(() => {
      const btn = document.querySelector('button.egd-memo-ask-send');
      const label = btn.textContent;
      btn.textContent = label.repeat(4);
      const askRow = document.querySelector('.egd-memo-ask');
      const rowCs = getComputedStyle(askRow);
      const rect = btn.getBoundingClientRect();
      const rowRect = askRow.getBoundingClientRect();
      const out = {
        width: rect.width,
        right: rect.right,
        rowWidth: rowRect.width,
        rowContentRight: rowRect.right - parseFloat(rowCs.paddingRight) - parseFloat(rowCs.borderRightWidth),
        cut: btn.scrollWidth > btn.clientWidth,
        questionWidth: document.querySelector('.egd-memo-ask-question').getBoundingClientRect().width,
      };
      btn.textContent = label;
      return out;
    })()`);
    assert.ok(longSnap.width <= longSnap.rowWidth, `${theme} a very long memo ask label stays within its row (${longSnap.width}px of ${longSnap.rowWidth}px)`);
    assert.ok(longSnap.right <= longSnap.rowContentRight + 0.01, `${theme} a very long memo ask label does not run past the right edge (${longSnap.right}px, edge ${longSnap.rowContentRight}px)`);
    assert.equal(longSnap.cut, true, `${theme} a very long memo ask label is cut inside the button, not spilled`);
    assert.ok(longSnap.questionWidth >= 84, `${theme} memo question input stays readable beside a very long label (${longSnap.questionWidth}px)`);

    // Hover over a non-active search result row: pointer hover must use neutral --egd-hover, not --egd-primary wash
    const [hx, hy] = await run(`(() => { const r = document.querySelector('#res-hover').getBoundingClientRect(); return [r.left + 8, r.top + r.height / 2]; })()`);
    await gecko.mouseMove(hx, hy);
    const hoverSnap = await run(`(() => {
      const rootCs = getComputedStyle(document.documentElement);
      return {
        hoverToken: rootCs.getPropertyValue('--egd-hover').trim(),
        rowBg: getComputedStyle(document.querySelector('#res-hover')).backgroundColor,
        activeBg: getComputedStyle(document.querySelector('#res-active')).backgroundColor,
      };
    })()`);
    assert.deepEqual(parseAnyColor(hoverSnap.rowBg), parseAnyColor(hoverSnap.hoverToken), `${theme} search result hover uses neutral --egd-hover`);
    assert.notDeepEqual(parseAnyColor(hoverSnap.rowBg), parseAnyColor(hoverSnap.activeBg), `${theme} search result hover stays distinct from keyboard-active row`);
    await gecko.mouseMove(0, 0);
  }

  // Low #1: forced-colors active drops inset box-shadow on type badges (specificity >= 1,5,0)
  await gecko.setEmulatedMedia([{ name: 'forced-colors', value: 'active' }]);
  const forcedShadows = await run(`(() => {
    const cs = sel => getComputedStyle(document.querySelector(sel)).boxShadow;
    return {
      agenda: cs('.egd-rail-search-type-agenda'),
      ask: cs('.egd-rail-search-type-ask'),
      current: cs('.egd-rail-search-current'),
    };
  })()`);
  assert.equal(forcedShadows.agenda, 'none', 'forced-colors clears agenda badge box-shadow');
  assert.equal(forcedShadows.ask, 'none', 'forced-colors clears ask badge box-shadow');
  assert.equal(forcedShadows.current, 'none', 'forced-colors clears current badge box-shadow');
});
