// W9 (EGDESK_STATE_TOKEN_UNIFICATION, default off): unit, runtime, specificity/cascade,
// V6 accent separation, V7 5-level state hierarchy (M1-M9), V1 craft polish, WCAG AA
// contrast across light/dark/high-contrast, W4/W5/W6 coexistence, and git-show off-path
// byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import {
  contrastRatio,
  mediaApplies,
  readCssRules,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '705da1a17ebc75c311ab3e41796e56edc8816336';
const CANDIDATE_COMMIT = 'd7364d37e56b724b81437fff01aeba240b3dd9c4';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const CHECK_PATH = path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const cssRules = readCssRules(cssSrc);

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function extractFlagBlock(src, flagName) {
  const begin = `/* EGD-FLAG-BEGIN ${flagName} */`;
  const end = `/* EGD-FLAG-END ${flagName} */`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end);
  assert.ok(i >= 0 && j > i, `missing flag block ${flagName}`);
  return src.slice(i, j + end.length);
}

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-STATETOKEN-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-STATETOKEN-JS-END');
  assert.ok(begin > 0 && end > begin, 'STATETOKEN JS block must exist');
  return src.slice(begin, end);
}

// ---- Narrow CSS selector specificity & cascade resolver ----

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
  let a = 0;
  let b = 0;
  let c = 0;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ':') {
      const m = s.slice(i).match(/^:(is|not|where|has)\(/);
      if (m) {
        const fn = m[1];
        let depth = 1;
        let j = i + m[0].length;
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
            if (sp[0] > best[0] || (sp[0] === best[0] && (sp[1] > best[1] || (sp[1] === best[1] && sp[2] > best[2])))) {
              best = sp;
            }
          }
          a += best[0];
          b += best[1];
          c += best[2];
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
    } else if (/[a-zA-Z]/.test(ch)) {
      const tm = s.slice(i).match(/^[a-zA-Z][\w-]*/);
      if (tm) { c += 1; i += tm[0].length; continue; }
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
  const { tag = null, classes = new Set(), id = null, attrs = {}, pseudos = new Set(), hasMatches = new Set(), isRoot = false } = el;
  let rest = compound.trim();
  while (rest.length > 0) {
    if (rest.startsWith(':root')) {
      if (!isRoot) return false;
      rest = rest.slice(5);
    } else if (rest.startsWith(':where(') || rest.startsWith(':is(') || rest.startsWith(':not(')) {
      const isNot = rest.startsWith(':not(');
      const open = rest.indexOf('(');
      let depth = 1;
      let j = open + 1;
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
      let depth = 1;
      let j = open + 1;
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
    } else if (/^[a-zA-Z]/.test(rest)) {
      const m = rest.match(/^([a-zA-Z][\w-]*)/);
      if (!m || tag !== m[1].toLowerCase()) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function splitSelectorChain(sel) {
  const tokens = [];
  let depth = 0;
  let cur = '';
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

function ruleMediaMatches(media, env = {}) {
  if (!media.length) return true;
  return media.every(group => splitTopLevelCommas(group).some(branch => {
    const b = branch.trim();
    if (b === '(prefers-contrast: no-preference)') {
      return !env.contrast && !env.forcedColors;
    }
    if (b === '(prefers-reduced-motion: reduce)') {
      return env.reducedMotion === true;
    }
    return mediaApplies([b], env);
  }));
}

function resolveCssProp(rules, chain, propName, env = {}) {
  let winner = null;
  for (let idx = 0; idx < rules.length; idx++) {
    const rule = rules[idx];
    if (!ruleMediaMatches(rule.media, env)) continue;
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

function computeInheritedCustomProps(rules, chain, env = {}) {
  let inherited = {};
  for (let depth = 0; depth < chain.length; depth++) {
    const subChain = chain.slice(0, depth + 1);
    const ownRaw = {};
    const bestByProp = new Map();
    for (let idx = 0; idx < rules.length; idx++) {
      const rule = rules[idx];
      if (!ruleMediaMatches(rule.media, env)) continue;
      for (const sel of rule.selectors) {
        if (!matchesElementChain(sel, subChain)) continue;
        const spec = selectorSpecificity(sel);
        for (const [name, value] of rule.declarations) {
          if (!name.startsWith('--')) continue;
          const prev = bestByProp.get(name);
          if (!prev || cmpSpec(spec, prev.spec) >= 0) {
            bestByProp.set(name, { value, spec, idx });
          }
        }
      }
    }
    for (const [k, entry] of bestByProp) ownRaw[k] = entry.value;

    const merged = { ...inherited, ...ownRaw };
    const subst = (val, seen = new Set()) => val.replace(/var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\s*\)/g, (full, name, fb) => {
      if (seen.has(name)) return full;
      if (!Object.hasOwn(merged, name)) return fb != null ? subst(fb.trim(), seen) : full;
      return subst(merged[name], new Set([...seen, name]));
    });
    const nextComputed = { ...inherited };
    for (const k of Object.keys(ownRaw)) {
      nextComputed[k] = subst(ownRaw[k], new Set([k]));
    }
    inherited = nextComputed;
  }
  return inherited;
}

// ---- Surface JS runtime harness ----

function makeFakeElement(id, { classes = [], attrs: initAttrs = {} } = {}) {
  const attrs = new Map(Object.entries(initAttrs).map(([k, v]) => [k, String(v)]));
  const classSet = new Set(classes);
  const writes = [];
  return {
    id,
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
  };
}

function createRuntime({ virtualOn = true, switcherOpen = false, source = jsSrc } = {}) {
  const root = makeFakeElement('root');
  const switcher = makeFakeElement('switcher', { classes: ['egd-rail-switcher'] });
  const ids = [
    'egd-canvas-viewport',
    'egd-desk-rail',
    'egd-preset-bag',
    'egd-dock',
    'egd-zoom-indicator',
    'egd-agenda-switcher',
    'egd-desk-minimap',
  ];
  const byId = new Map(ids.map(id => [id, makeFakeElement(id)]));
  let lookOn = virtualOn;
  let observerCount = 0;
  let observerActive = 0;
  const unloadListeners = [];

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; observerCount += 1; }
    observe() { observerActive += 1; }
    disconnect() { observerActive = Math.max(0, observerActive - 1); }
  }

  const state = {
    agenda: { switcherOpen },
    codex: {},
  };
  const document = {
    documentElement: root,
    getElementById: id => byId.get(id) || null,
    querySelector: sel => (sel === '.egd-rail-switcher' ? switcher : null),
  };
  const window = {
    addEventListener: (type, fn) => { if (type === 'unload') unloadListeners.push(fn); },
  };
  const designVirtualWatch = { isOn: () => lookOn };
  const block = extractJsBlock(source);
  const api = new Function('state', 'document', 'window', 'MutationObserver', 'designVirtualWatch', `${block}
    return {
      STATE_TOKEN_ROOT_CLASS,
      STATE_TOKEN_ROOT_ATTR,
      STATE_TOKEN_SURFACE_IDS,
      STATE_TOKEN_COPY,
      stateTokenUnificationEnabled,
      stateTokenUnificationOn,
      stateTokenSyncSurfaceAttrs,
      stateTokenSyncSwitcherExpanded,
      syncStateTokenUnificationActive,
      bridgeStateTokenUnificationField,
    };`)(state, document, window, FakeMutationObserver, designVirtualWatch);
  return {
    api,
    state,
    root,
    switcher,
    byId,
    setLookOn: v => { lookOn = v; },
    getObserverStats: () => ({ observerCount, observerActive }),
    fireUnload: () => { for (const fn of unloadListeners.splice(0)) fn(); },
  };
}

// =========================================================================
// 1. Flag registration, capability exposure, hook scope & runtime tests
// =========================================================================

test('W9 flag is registered in BRIDGE_COMPOSITION and conditionally exposed by codex-bridge-server.mjs', () => {
  assert.ok(
    BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_STATE_TOKEN_UNIFICATION'),
    'EGDESK_STATE_TOKEN_UNIFICATION must be registered in BRIDGE_COMPOSITION.notReproduced.flags',
  );
  assert.match(
    bridgeSrc,
    /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_STATE_TOKEN_UNIFICATION\) \? \{ stateTokenUnification: true \} : \{\}\),/,
    'codex-bridge-server.mjs exposes stateTokenUnification: true via isDefaultOnFlag (D3 default on, opt out =off/0/false)',
  );
});

test('W9 JS invariants: hook scope clean, onCodexChange pinned first line preserved, single copy constant, bridgeDesignVirtualField order', () => {
  assert.deepEqual(scopeProblems(jsSrc).problems, []);

  // Pinned first line of onCodexChange untouched
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\s*\n\s*refreshDecisionOnTurnEnd\(\);/);

  // bridgeDesignVirtualField runs before bridgeStateTokenUnificationField at both bridge spread sites
  const dvIdx = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)].map(m => m.index);
  const w9Idx = [...jsSrc.matchAll(/\? bridgeStateTokenUnificationField\(bridgeState\)/g)].map(m => m.index);
  assert.equal(dvIdx.length, 2);
  assert.equal(w9Idx.length, 2);
  for (let i = 0; i < 2; i += 1) {
    assert.ok(dvIdx[i] < w9Idx[i], `site ${i + 1}: bridgeDesignVirtualField must run before bridgeStateTokenUnificationField`);
  }

  // Single copy constant exists and is frozen
  const { api } = createRuntime();
  assert.ok(Object.isFrozen(api.STATE_TOKEN_COPY));
});

test('W9 runtime: OFF or designVirtual OFF performs zero DOM writes; ON activates scope & M5 aria-expanded; deactivation cleans up', () => {
  // Flag OFF: strict boolean check + zero DOM writes
  const off = createRuntime({ virtualOn: true });
  for (const val of [false, 'on', 'true', 1, null, undefined]) {
    assert.equal(off.api.stateTokenUnificationEnabled({ capabilities: { stateTokenUnification: val } }), false, `val=${String(val)}`);
  }
  assert.equal(off.api.stateTokenUnificationEnabled({ capabilities: { stateTokenUnification: true } }), true);
  assert.deepEqual(off.api.bridgeStateTokenUnificationField({ capabilities: {} }), {});
  off.api.stateTokenSyncSwitcherExpanded(true);
  assert.deepEqual(off.root.writes, []);
  assert.deepEqual(off.switcher.writes, []);
  for (const el of off.byId.values()) assert.deepEqual(el.writes, []);

  // designVirtual OFF with capability true: zero DOM writes
  const dvOff = createRuntime({ virtualOn: false });
  assert.deepEqual(dvOff.api.bridgeStateTokenUnificationField({ capabilities: { stateTokenUnification: true } }), { stateTokenUnificationUi: true });
  assert.equal(dvOff.api.stateTokenUnificationOn(), false);
  assert.deepEqual(dvOff.root.writes, []);
  assert.deepEqual(dvOff.switcher.writes, []);

  // Toggle ON -> sets root class/attr, surface attrs, and aria-expanded="false"
  const rt = createRuntime({ virtualOn: true, switcherOpen: false });
  const field = rt.api.bridgeStateTokenUnificationField({ capabilities: { stateTokenUnification: true } });
  Object.assign(rt.state.codex, field);
  assert.deepEqual(field, { stateTokenUnificationUi: true });
  assert.equal(rt.root.classList.contains('egd-state-token-unification'), true);
  assert.equal(rt.root.getAttribute('data-egd-state-token-unification'), '1');
  assert.equal(rt.switcher.getAttribute('aria-expanded'), 'false');
  for (const el of rt.byId.values()) {
    assert.equal(el.getAttribute('data-egd-state-token-unification'), '1', `${el.id} tagged`);
  }

  // M5 switcher open/close syncs aria-expanded
  rt.api.stateTokenSyncSwitcherExpanded(true);
  assert.equal(rt.switcher.getAttribute('aria-expanded'), 'true');
  rt.api.stateTokenSyncSwitcherExpanded(false);
  assert.equal(rt.switcher.getAttribute('aria-expanded'), 'false');

  // designVirtual flip OFF -> removes root class/attr, surface attrs, and aria-expanded
  rt.setLookOn(false);
  rt.api.syncStateTokenUnificationActive();
  assert.equal(rt.root.classList.contains('egd-state-token-unification'), false);
  assert.equal(rt.root.getAttribute('data-egd-state-token-unification'), null);
  assert.equal(rt.switcher.hasAttribute('aria-expanded'), false);
  for (const el of rt.byId.values()) {
    assert.equal(el.hasAttribute('data-egd-state-token-unification'), false, `${el.id} cleaned`);
  }

  // When W5 is also active on root, turning W9 off preserves W5's aria-expanded
  rt.setLookOn(true);
  rt.api.syncStateTokenUnificationActive();
  rt.root.classList.add('egd-ambient-desk-chrome');
  rt.api.stateTokenSyncSwitcherExpanded(true);
  rt.setLookOn(false);
  rt.api.syncStateTokenUnificationActive();
  assert.equal(rt.switcher.getAttribute('aria-expanded'), 'true', 'W9 cleanup preserves aria-expanded owned by active W5');

  // Unload disconnects look observer cleanly
  rt.fireUnload();
  assert.equal(rt.getObserverStats().observerActive, 0);
});

// =========================================================================
// 2. CSS purity, tokens, dark/high-contrast/reduced-motion pairs
// =========================================================================

test('W9 CSS invariants: pre-look purity, token-only declarations, no backdrop-filter, reduced-motion & dark twins, hygiene', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(lookBegin > 0);
  const preLook = cssSrc.slice(0, lookBegin);
  assert.doesNotMatch(preLook, /egd-design-virtual|egdv-/, 'no virtual look references before EGD-DESIGN-VIRTUAL-BEGIN');

  const block = extractFlagBlock(cssSrc, 'EGDESK_STATE_TOKEN_UNIFICATION');
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no color literals in W9 block');
  assert.doesNotMatch(noComments, /backdrop-filter/i, 'no backdrop-filter in W9 block');
  assert.doesNotMatch(noComments, /\bopacity\s*:\s*\d/, 'no literal opacity in W9 block');
  assert.match(noComments, /@media \(prefers-color-scheme: dark\)/, 'dark media block present');
  assert.match(noComments, /:root\[data-egd-theme="dark"\]/, 'forced dark twin present');
  assert.match(noComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/, 'high-contrast & forced-colors block present');
  assert.match(noComments, /@media \(prefers-reduced-motion: reduce\)/, 'reduced-motion media block present');
  assert.match(noComments, /\[data-egd-motion="reduce"\]/, 'forced reduced-motion twin present');
  assert.doesNotMatch(block, /\u2014|\/Users\//, 'hygiene clean (no em-dash or home path)');

  // Zero geometry/position/size mutations inside W9 block (paint, radius, shadow, outline, scrollbar, caret only)
  const w9Rules = readCssRules(block);
  for (const rule of w9Rules) {
    for (const [prop] of rule.declarations) {
      assert.ok(
        !/^(?:width|height|min-width|max-width|min-height|max-height|padding|margin|transform|top|left|right|bottom|inset|border-width)$/.test(prop),
        `W9 must not mutate layout geometry (${prop} in ${rule.selectors.join(', ')})`,
      );
    }
  }
});

// =========================================================================
// 3. V6 accent separation: decorative washes & pointer hover borders -> neutral
// =========================================================================

const w9Root = (extraClasses = [], extraAttrs = {}) => ({
  isRoot: true,
  classes: new Set(['egd-design-virtual', 'egd-state-token-unification', ...extraClasses]),
  attrs: { 'data-egd-state-token-unification': '1', ...extraAttrs },
});

test('V6 (1): decorative background washes and active card headers move off --egd-primary to neutral --egd-on-surface mixes', () => {
  const root = w9Root();
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
  const minimap = { id: 'egd-desk-minimap', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };

  // Canvas group & active board region
  const groupBg = resolveCssProp(cssRules, [root, layer, { classes: new Set(['egd-canvas-group']), attrs: {} }], 'background');
  assert.equal(groupBg?.value, 'var(--egd-stu-group-face)');
  const regionBg = resolveCssProp(cssRules, [root, layer, { classes: new Set(['egd-board-region']), attrs: { 'data-active': 'true' } }], 'background');
  assert.equal(regionBg?.value, 'var(--egd-stu-group-face)');

  // Minimap map grid & border
  const mapBorder = resolveCssProp(cssRules, [root, minimap, { classes: new Set(['egd-minimap-map']), attrs: {} }], 'border-color');
  assert.equal(mapBorder?.value, 'var(--egd-stu-minimap-edge)');
  const mapBg = resolveCssProp(cssRules, [root, minimap, { classes: new Set(['egd-minimap-map']), attrs: {} }], 'background');
  assert.match(mapBg?.value || '', /--egd-stu-minimap-grid/);
  assert.doesNotMatch(mapBg?.value || '', /--egd-primary/);

  // Suggested card dotted outline uses neutral --egd-stu-suggest-line (not primary)
  const suggestedCard = { classes: new Set(['egd-canvas-card', 'egd-memo-card', 'egd-entity-suggested']), attrs: {} };
  const sugOutline = resolveCssProp(cssRules, [root, layer, suggestedCard], 'outline');
  assert.match(sugOutline?.value || '', /dotted var\(--egd-stu-suggest-line\)/);

  // M7: Active card headers use neutral --egd-stu-head-* tokens and consistent header icon ink
  for (const kind of ['egd-browser-card', 'egd-file-card', 'egd-ontology-card']) {
    const card = { classes: new Set(['egd-canvas-card', kind, 'egd-entity-active']), attrs: {} };
    const head = { classes: new Set(['egd-card-header']), attrs: {} };
    const bg = resolveCssProp(cssRules, [root, layer, card, head], 'background');
    assert.match(bg?.value || '', /--egd-stu-head-tint/, `${kind} active header uses neutral tint`);
  }
  const ontoIcon = resolveCssProp(cssRules, [
    root,
    layer,
    { classes: new Set(['egd-canvas-card', 'egd-ontology-card', 'egd-entity-active']), attrs: {} },
    { classes: new Set(['egd-card-header']), attrs: {} },
    { classes: new Set(['egd-window-kind-icon']), attrs: {} },
  ], 'color');
  assert.equal(ontoIcon?.value, 'var(--egd-on-surface)', 'M7: Ontology header kind icon uses --egd-on-surface (not primary)');

  // Verify W9 tint tokens themselves never mix --egd-primary
  const w9Block = extractFlagBlock(cssSrc, 'EGDESK_STATE_TOKEN_UNIFICATION');
  for (const token of ['--egd-stu-head-tint', '--egd-stu-head-note', '--egd-stu-head-term', '--egd-stu-group-face', '--egd-stu-minimap-grid', '--egd-stu-fact-bg', '--egd-stu-current-row-bg', '--egd-stu-open-bg']) {
    const m = w9Block.match(new RegExp(`${token}:([^;]+);`));
    assert.ok(m, `token ${token} declared`);
    assert.doesNotMatch(m[1], /--egd-primary/, `${token} must be neutral (no --egd-primary)`);
  }
});

test('V6 (2) + M4/M8/M9: pointer hover borders use neutral --egd-line-strong & --egd-hover; calm fact badges and quiet inline links', () => {
  const root = w9Root();
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
  const rail = { id: 'egd-desk-rail', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };
  const switcherPanel = { id: 'egd-agenda-switcher', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };
  const bag = { id: 'egd-preset-bag', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };

  const hoverCases = [
    ['rail card badge', [root, rail, { classes: new Set(['egd-rail-card-badge']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['switcher trash action', [root, switcherPanel, { classes: new Set(['egd-agenda-switch-trash-action']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['codex new message', [root, layer, { classes: new Set(['egd-codex-new-message']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['codex result chip', [root, layer, { classes: new Set(['egd-codex-result-chip']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['answer fold toggle', [root, layer, { tag: 'button', classes: new Set(['egd-codex-answer-fold-toggle']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['result card back', [root, layer, { tag: 'button', classes: new Set(['egd-result-card-back']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['memo ask send', [root, layer, { tag: 'button', classes: new Set(['egd-memo-ask-send']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['annotation action', [root, layer, { classes: new Set(['egd-annotation-action']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['bag add button', [root, bag, { classes: new Set(['egd-bag-add']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['close dialog field', [root, { classes: new Set(['egd-agenda-close-field']), attrs: {}, pseudos: new Set(['hover']) }]],
    ['close dialog btn', [root, { classes: new Set(['egd-agenda-close-btn']), attrs: {}, pseudos: new Set(['hover']) }]],
  ];

  for (const [label, chain] of hoverCases) {
    const border = resolveCssProp(cssRules, chain, 'border-color');
    const bg = resolveCssProp(cssRules, chain, 'background');
    assert.equal(border?.value, 'var(--egd-line-strong)', `M4 ${label} hover border-color is neutral --egd-line-strong`);
    assert.equal(bg?.value, 'var(--egd-hover)', `M4 ${label} hover background is neutral --egd-hover`);
  }

  // M8: resting fact badge & current board row drop primary selection fill
  const badgeChain = [root, rail, { classes: new Set(['egd-rail-card-badge']), attrs: {} }];
  assert.equal(resolveCssProp(cssRules, badgeChain, 'background')?.value, 'var(--egd-stu-fact-bg)');
  assert.equal(resolveCssProp(cssRules, badgeChain, 'color')?.value, 'var(--egd-on-surface)');
  const curRowChain = [root, switcherPanel, { classes: new Set(['egd-agenda-switch-row', 'egd-agenda-switch-row-current']), attrs: {} }];
  assert.equal(resolveCssProp(cssRules, curRowChain, 'background')?.value, 'var(--egd-stu-current-row-bg)');

  // M9: inline link aligns with quiet receipt links
  const linkRest = [root, layer, { classes: new Set(['egd-codex-inline-link']), attrs: {} }];
  const linkHover = [root, layer, { classes: new Set(['egd-codex-inline-link']), attrs: {}, pseudos: new Set(['hover']) }];
  assert.equal(resolveCssProp(cssRules, linkRest, 'color')?.value, 'var(--egd-on-surface)');
  assert.equal(resolveCssProp(cssRules, linkRest, 'text-decoration-color')?.value, 'var(--egd-stu-link-underline)');
  assert.equal(resolveCssProp(cssRules, linkHover, 'text-decoration-color')?.value, 'var(--egd-on-surface)');
});

// =========================================================================
// 4. V7 5-level state hierarchy (M1-M6) & W4/W5/W6 coexistence
// =========================================================================

test('V7 5-level hierarchy (M1, M2, M5, M6): rest < hover < focus < selected/active < working across cards and topbar', () => {
  const root = w9Root();
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
  const rail = { id: 'egd-desk-rail', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };

  // Level 1: Rest (ghost card cleanup: border-color is --egd-stu-card-edge = transparent in light; rest shadow)
  const restCard = { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: {} };
  assert.equal(resolveCssProp(cssRules, [root, layer, restCard], 'box-shadow')?.value, 'var(--egd-stu-shadow-rest)');
  assert.equal(resolveCssProp(cssRules, [root, layer, restCard], 'border-color')?.value, 'var(--egd-stu-card-edge)');

  // Level 2: Hover (1-step elevation lift, no accent border)
  const hoverCard = { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: {}, pseudos: new Set(['hover']) };
  assert.equal(resolveCssProp(cssRules, [root, layer, hoverCard], 'box-shadow')?.value, 'var(--egd-stu-shadow-hover)');
  assert.equal(resolveCssProp(cssRules, [root, layer, hoverCard], 'border-color')?.value, 'var(--egd-stu-card-edge)');

  // Level 3: Keyboard :focus-visible (canonical 2px solid + 2px offset ring, never erased)
  for (const [label, extraClasses, extraAttrs] of [
    ['rest card', [], {}],
    ['selected card', ['egd-entity-selected'], {}],
    ['active card', ['egd-entity-active'], {}],
    ['working browser card', [], { 'data-egd-task-working': 'true' }],
  ]) {
    const focused = {
      classes: new Set(['egd-canvas-card', 'egd-browser-card', ...extraClasses]),
      attrs: extraAttrs,
      pseudos: new Set(['focus-visible']),
    };
    assert.equal(resolveCssProp(cssRules, [root, layer, focused], 'outline')?.value, 'var(--egd-focus-outline)', `focus on ${label}`);
    assert.equal(resolveCssProp(cssRules, [root, layer, focused], 'outline-offset')?.value, 'var(--egd-focus-outline-offset)', `focus offset on ${label}`);
  }

  // Level 4a: Multi-selected card (2px solid primary at 0 offset, ordered elevation M6)
  const selectedCard = { classes: new Set(['egd-canvas-card', 'egd-browser-card', 'egd-entity-selected']), attrs: {} };
  assert.equal(resolveCssProp(cssRules, [root, layer, selectedCard], 'border-color')?.value, 'var(--egd-stu-selected-edge)');
  assert.match(resolveCssProp(cssRules, [root, layer, selectedCard], 'outline')?.value || '', /2px \/ var\(--egd-camera-zoom, 1\)\) solid var\(--egd-stu-selected-line\)/);
  assert.equal(resolveCssProp(cssRules, [root, layer, selectedCard], 'outline-offset')?.value, '0');
  assert.equal(resolveCssProp(cssRules, [root, layer, selectedCard], 'box-shadow')?.value, 'var(--egd-stu-shadow-selected)');

  // Level 4b: Active front card (M1: full 2px solid primary + highest lift shadow, never weaker than selected)
  const activeCard = { classes: new Set(['egd-canvas-card', 'egd-browser-card', 'egd-entity-active']), attrs: {} };
  assert.equal(resolveCssProp(cssRules, [root, layer, activeCard], 'border-color')?.value, 'var(--egd-stu-active-line)');
  assert.match(resolveCssProp(cssRules, [root, layer, activeCard], 'outline')?.value || '', /2px \/ var\(--egd-camera-zoom, 1\)\) solid var\(--egd-stu-active-line\)/);
  assert.equal(resolveCssProp(cssRules, [root, layer, activeCard], 'outline-offset')?.value, '0');
  assert.equal(resolveCssProp(cssRules, [root, layer, activeCard], 'box-shadow')?.value, 'var(--egd-stu-shadow-active)');

  // Level 5: Working / in-progress (M2: dashed non-primary outline distinct from solid keyboard focus)
  const workingCard = { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: { 'data-egd-task-working': 'true' } };
  const workOutline = resolveCssProp(cssRules, [root, layer, workingCard], 'outline');
  assert.match(workOutline?.value || '', /dashed var\(--egd-stu-working-line\)/);
  assert.doesNotMatch(workOutline?.value || '', /solid|primary/);

  // Reduced motion freezes working breathing animation while keeping static dashed outline
  const rootReduce = w9Root([], { 'data-egd-motion': 'reduce' });
  assert.equal(resolveCssProp(cssRules, [rootReduce, layer, workingCard], 'animation')?.value, 'none');
  assert.equal(resolveCssProp(cssRules, [root, layer, workingCard], 'animation', { reducedMotion: true })?.value, 'none');

  // M5: topbar switcher hover vs aria-expanded="true" open state are distinct
  const swHover = [root, rail, { classes: new Set(['egd-rail-switcher']), attrs: {}, pseudos: new Set(['hover']) }];
  const swOpen = [root, rail, { classes: new Set(['egd-rail-switcher']), attrs: { 'aria-expanded': 'true' } }];
  assert.equal(resolveCssProp(cssRules, swHover, 'background')?.value, 'var(--egd-hover)');
  assert.equal(resolveCssProp(cssRules, swOpen, 'background')?.value, 'var(--egd-stu-open-bg)');
  assert.match(resolveCssProp(cssRules, swOpen, 'box-shadow')?.value || '', /--egd-stu-open-border/);
});

test('W9 coexists cleanly with W4 (onsite presence), W5 (ambient chrome), and W6 (zoom landmarks)', () => {
  const rootAll = w9Root(
    ['egd-agent-onsite-presence', 'egd-ambient-desk-chrome', 'egd-zoom-content-landmarks'],
    { 'data-egd-ambient-chrome': 'on', 'data-egd-ambient-rest': 'card' },
  );
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };

  // W4 + W9: active card with W4 working/interrupted/failed keeps W4 outline
  for (const [state, expectedStyle] of [['working', 'dashed'], ['interrupted', 'dotted'], ['failed', 'solid']]) {
    const activeW4 = {
      classes: new Set(['egd-canvas-card', 'egd-memo-card', 'egd-entity-active']),
      attrs: {},
      hasMatches: new Set([`> .egd-agent-onsite[data-egd-onsite-state="${state}"]`]),
    };
    const outline = resolveCssProp(cssRules, [rootAll, layer, activeW4], 'outline');
    assert.ok(outline?.value.includes(expectedStyle), `W9+W4 active ${state} keeps W4 ${expectedStyle}, got ${outline?.value}`);
    assert.doesNotMatch(outline?.value || '', /--egd-stu-active-line/, `W9 must not overwrite W4 active ${state} outline`);
  }

  // W4 + W9: done completion glow shadow survives across rest, hover, selected, active
  for (const classes of [
    ['egd-canvas-card', 'egd-browser-card'],
    ['egd-canvas-card', 'egd-browser-card', 'egd-entity-selected'],
    ['egd-canvas-card', 'egd-browser-card', 'egd-entity-active'],
  ]) {
    const doneCard = {
      classes: new Set(classes),
      attrs: {},
      hasMatches: new Set(['> .egd-agent-onsite[data-egd-onsite-state="done"]']),
    };
    const shadow = resolveCssProp(cssRules, [rootAll, layer, doneCard], 'box-shadow');
    assert.match(shadow?.value || '', /--egd-onsite-agent-line-soft/, `W9+W4 ${classes.join('.')} keeps W4 done glow`);
  }

  // W4 + W9: working Browser card keyboard :focus-visible keeps canonical focus ring
  const focusedWork = {
    classes: new Set(['egd-canvas-card', 'egd-browser-card']),
    attrs: { 'data-egd-task-working': 'true' },
    pseudos: new Set(['focus-visible']),
    hasMatches: new Set(['> .egd-agent-onsite[data-egd-onsite-state="working"]']),
  };
  assert.equal(resolveCssProp(cssRules, [rootAll, layer, focusedWork], 'outline')?.value, 'var(--egd-focus-outline)');
  assert.equal(resolveCssProp(cssRules, [rootAll, layer, focusedWork], 'outline-offset')?.value, 'var(--egd-focus-outline-offset)');

  // W5 + W9: W5 ambient rest shadow on #egd-dock is not overwritten by W9 chrome shadow
  const dockShadow = resolveCssProp(cssRules, [rootAll, { id: 'egd-dock', classes: new Set(), attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-state-token-unification': '1' } }], 'box-shadow');
  assert.equal(dockShadow?.value, 'var(--egd-ambient-chrome-shadow-rest)', 'W9 yields chrome shadow to active W5');

  // W6 + W9: W6 memo/terminal/restore landmark tile borders remain intact
  const restingCard = { classes: new Set(['egd-canvas-card']), attrs: {} };
  const memoProxy = { classes: new Set(['egd-semantic-proxy']), attrs: { 'data-egd-landmark': 'true', 'data-egd-landmark-kind': 'memo' }, pseudos: new Set(['hover']) };
  assert.equal(resolveCssProp(cssRules, [rootAll, layer, restingCard, memoProxy], 'border-color')?.value, 'var(--egd-landmark-edge-hover)');
});

// =========================================================================
// 5. V1 Craft polish + Dark/High-contrast inheritance + WCAG AA >= 4.5:1
// =========================================================================

test('V1 craft polish: ghost-card edge, concentric corners, dark-mode boundary rings, scrollbar/selection/caret', () => {
  const rootLight = w9Root();
  const rootDarkMedia = w9Root();
  const rootDarkForced = w9Root([], { 'data-egd-theme': 'dark' });
  const viewport = { id: 'egd-canvas-viewport', classes: new Set(), attrs: { 'data-egd-state-token-unification': '1' } };
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };

  // Light ghost-card cleanup: card edge is transparent so shadow alone defines silhouette
  const lightProps = computeInheritedCustomProps(cssRules, [rootLight, viewport], { scheme: 'light' });
  assert.equal(lightProps['--egd-stu-card-edge'], 'transparent');
  assert.equal(lightProps['--egd-stu-dark-ring'], 'transparent');

  // Dark mode (media & forced): luminous edge & dark ring propagate into composite shadows
  const darkMediaProps = computeInheritedCustomProps(cssRules, [rootDarkMedia, viewport], { scheme: 'dark' });
  const darkForcedProps = computeInheritedCustomProps(cssRules, [rootDarkForced, viewport], { scheme: 'light' });
  assert.equal(darkForcedProps['--egd-stu-card-edge'], darkMediaProps['--egd-stu-card-edge']);
  assert.equal(darkForcedProps['--egd-stu-shadow-rest'], darkMediaProps['--egd-stu-shadow-rest']);
  assert.match(darkMediaProps['--egd-stu-shadow-rest'], /16%, transparent/, 'dark ring reaches card composite shadow');

  // High-contrast and forced-colors defeat dark-mode descendant declarations in both media-dark and forced-dark
  for (const [label, root, env] of [
    ['dark media + more', rootDarkMedia, { scheme: 'dark', contrast: 'more' }],
    ['forced dark + more', rootDarkForced, { scheme: 'light', contrast: 'more' }],
    ['dark media + forced-colors', rootDarkMedia, { scheme: 'dark', forcedColors: true }],
    ['forced dark + forced-colors', rootDarkForced, { scheme: 'light', forcedColors: true }],
  ]) {
    for (const token of ['--egd-stu-card-edge', '--egd-stu-dark-ring', '--egd-stu-dark-rim', '--egd-stu-dark-chrome-ring']) {
      assert.equal(resolveCssProp(cssRules, [root, viewport], token, env)?.value, 'var(--egd-outline)', `${label} ${token}`);
    }
  }

  // Concentric corners: inner = outer - border/padding
  assert.equal(lightProps['--egd-stu-radius-shell'], '14px');
  assert.equal(lightProps['--egd-stu-radius-shell-inner'], 'calc(14px - 1px)');
  assert.equal(lightProps['--egd-stu-radius-pad-lg'], 'calc(14px - 4px)');
  assert.equal(lightProps['--egd-stu-radius-pad-md'], 'calc(14px - 6px)');
  assert.equal(lightProps['--egd-stu-radius-pad-sm'], 'calc(10px - 3px)');
  assert.equal(
    resolveCssProp(cssRules, [rootLight, layer, { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: {} }], 'border-radius')?.value,
    'var(--egd-stu-radius-shell)',
  );
  assert.equal(
    resolveCssProp(cssRules, [rootLight, layer, { classes: new Set(['egd-canvas-card', 'egd-browser-card']), attrs: {} }, { classes: new Set(['egd-card-header']), attrs: {} }], 'border-radius')?.value,
    'var(--egd-stu-radius-shell-inner) var(--egd-stu-radius-shell-inner) 0 0',
  );

  // Scrollbar, ::selection, caret-color
  const msgList = [rootLight, layer, { classes: new Set(['egd-codex-messages']), attrs: {} }];
  assert.equal(resolveCssProp(cssRules, msgList, 'scrollbar-width')?.value, 'thin');
  assert.equal(resolveCssProp(cssRules, msgList, 'scrollbar-color')?.value, 'var(--egd-stu-scrollbar-thumb) var(--egd-stu-scrollbar-track)');
  assert.equal(resolveCssProp(cssRules, [rootLight, layer, { tag: 'textarea', classes: new Set(['egd-codex-input']), attrs: {} }], 'caret-color')?.value, 'var(--egd-stu-caret)');
  const w9Block = extractFlagBlock(cssSrc, 'EGDESK_STATE_TOKEN_UNIFICATION');
  assert.match(w9Block, /#egd-canvas-layer ::selection[\s\S]*?background:\s*var\(--egd-stu-selection-bg\);[\s\S]*?color:\s*var\(--egd-stu-selection-ink\);/);
});

test('WCAG AA >= 4.5:1 contrast across light, dark media, forced dark, and high-contrast themes', () => {
  const envs = [
    { label: 'light', root: w9Root(), env: { scheme: 'light' } },
    { label: 'dark media', root: w9Root(), env: { scheme: 'dark' } },
    { label: 'forced dark', root: w9Root([], { 'data-egd-theme': 'dark' }), env: { scheme: 'light' } },
    { label: 'light + high-contrast', root: w9Root(), env: { scheme: 'light', contrast: 'more' } },
    { label: 'dark + high-contrast', root: w9Root(), env: { scheme: 'dark', contrast: 'more' } },
  ];

  for (const { label, root, env } of envs) {
    const props = computeInheritedCustomProps(cssRules, [root], env);
    const ink = resolveColor(props['--egd-on-surface'], props);
    const variant = resolveColor(props['--egd-on-surface-variant'], props);
    const surface = resolveColor(props['--egd-surface'], props);
    const elev = resolveColor(props['--egd-surface-elevated'], props);

    // Active card header tint (Browser / File / Chat)
    const headTint = resolveColor(props['--egd-stu-head-tint'], props);
    assert.ok(contrastRatio(ink, headTint) >= 4.5, `${label} active header ink >= 4.5:1`);
    assert.ok(contrastRatio(variant, headTint) >= 4.5, `${label} active header variant >= 4.5:1`);

    // Memo active header tint
    const headNote = resolveColor(props['--egd-stu-head-note'], props);
    assert.ok(contrastRatio(ink, headNote) >= 4.5, `${label} memo active header ink >= 4.5:1`);
    assert.ok(contrastRatio(variant, headNote) >= 4.5, `${label} memo active header variant >= 4.5:1`);

    // M5 open switcher background
    const openBg = resolveColor(props['--egd-stu-open-bg'], props);
    assert.ok(contrastRatio(ink, openBg) >= 4.5, `${label} M5 open switcher >= 4.5:1`);

    // M8 fact badge & current board row
    const factBg = resolveColor(props['--egd-stu-fact-bg'], props);
    const curRowBg = resolveColor(props['--egd-stu-current-row-bg'], props);
    assert.ok(contrastRatio(ink, factBg) >= 4.5, `${label} M8 fact badge >= 4.5:1`);
    assert.ok(contrastRatio(ink, curRowBg) >= 4.5, `${label} M8 current row >= 4.5:1`);

    // M9 inline link on card paper
    assert.ok(contrastRatio(ink, elev) >= 4.5, `${label} M9 inline link >= 4.5:1`);

    // Working dashed outline on canvas surface (>= 4.5:1)
    const workLine = resolveColor(props['--egd-stu-working-line'], props);
    assert.ok(contrastRatio(workLine, surface) >= 4.5, `${label} working line on surface >= 4.5:1 (got ${contrastRatio(workLine, surface)})`);

    // Text selection palette
    const selBg = resolveColor(props['--egd-stu-selection-bg'], props);
    const selInk = resolveColor(props['--egd-stu-selection-ink'], props);
    assert.ok(contrastRatio(selInk, selBg) >= 4.5, `${label} selection contrast >= 4.5:1 (got ${contrastRatio(selInk, selBg)})`);

    // Ontology card keeps light palette contrast even under dark / forced dark
    const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
    const ontoCard = { classes: new Set(['egd-canvas-card', 'egd-ontology-card', 'egd-entity-active']), attrs: {} };
    const ontoProps = computeInheritedCustomProps(cssRules, [root, layer, ontoCard], env);
    const ontoInk = resolveColor(ontoProps['--egd-on-surface'], ontoProps);
    const ontoVar = resolveColor(ontoProps['--egd-on-surface-variant'], ontoProps);
    const ontoTint = resolveColor(ontoProps['--egd-stu-head-tint'], ontoProps);
    assert.ok(contrastRatio(ontoInk, ontoTint) >= 4.5, `${label} Ontology active header ink >= 4.5:1`);
    assert.ok(contrastRatio(ontoVar, ontoTint) >= 4.5, `${label} Ontology active header variant >= 4.5:1`);
  }
});

// =========================================================================
// 6. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT)
// =========================================================================

test('W9 off-path byte-identity (git show 705da1a1 vs pinned implementation commit): flag OFF matches B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable (or blocked by gate-d guard)`);
  }

  // 1. Only expected production files changed outside scripts/
  const changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
  ]);

  // 2. CSS outside EGD-FLAG-BEGIN EGDESK_STATE_TOKEN_UNIFICATION matches B byte-for-byte
  const stripW9Css = css => css.replace(
    /\n\n\/\* EGD-FLAG-BEGIN EGDESK_STATE_TOKEN_UNIFICATION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_STATE_TOKEN_UNIFICATION \*\//,
    '',
  );
  assert.equal(
    stripW9Css(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripW9Css(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside EGDESK_STATE_TOKEN_UNIFICATION is byte-identical to B',
  );

  // 3. JS outside EGD-DESIGN-V9-STATETOKEN-JS block and its gated hook lines matches B byte-for-byte
  const stripW9Js = js => js
    .replace(/\n  \/\/ EGD-DESIGN-V9-STATETOKEN-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-STATETOKEN-JS-END/, '')
    .replace(/\n[^\n]*EGDESK_STATE_TOKEN_UNIFICATION \(default off\)[^\n]*/g, '');
  assert.equal(
    stripW9Js(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripW9Js(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W9 block and gated hooks is byte-identical to B',
  );

  // 4. Bridge server outside the single conditional capability line matches B byte-for-byte
  const stripW9Bridge = src => src.replace(
    /\n        \/\/ W9 \(EGDESK_STATE_TOKEN_UNIFICATION, default off\):[^\n]*\n        \.\.\.\(process\.env\.EGDESK_STATE_TOKEN_UNIFICATION === 'on' \? \{ stateTokenUnification: true \} : \{\}\),/,
    '',
  );
  assert.equal(
    stripW9Bridge(gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')),
    stripW9Bridge(gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs')),
    'codex-bridge-server.mjs outside W9 capability spread is byte-identical to B',
  );

  // 5. Real engine check outside the single BRIDGE_COMPOSITION registration line matches B byte-for-byte
  const stripW9Check = src => src.replace(
    /\n           'EGDESK_STATE_TOKEN_UNIFICATION',[^\n]*/,
    '',
  );
  assert.equal(
    stripW9Check(gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')),
    stripW9Check(gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs')),
    'egdesk-real-engine-check.mjs outside W9 registration line is byte-identical to B',
  );
});
