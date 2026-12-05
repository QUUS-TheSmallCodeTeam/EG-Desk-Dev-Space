// R1-fix-a11y (H14, H15, H16 behind existing flags): accessibility, dark-mode,
// high-contrast, specificity/cascade, WCAG AA contrast regression tests, and
// git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  mediaApplies,
  mixSrgb,
  parseColor,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '64653080b6300c57be7c8506447d34c18f6751fa';
const CANDIDATE_COMMIT = 'a436d24d94cbac66b92e595febeb9d0f4aaff93d';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const START_HTML_PATH = path.join(APP_DIR, 'overlay/resources/egdesk-start.html');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const startHtmlSrc = fs.readFileSync(START_HTML_PATH, 'utf8').replace(/\r\n/g, '\n');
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

// ---- Narrow CSS selector specificity & cascade resolver (supports media envs, > combinator, :is/:not/:where/:has) ----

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

// Simulates CSS computed-value custom property inheritance along an element chain:
// each element evaluates var(--x) in declarations declared on THAT element using its
// own cascaded properties + already-substituted inherited properties from ancestors.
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

// =========================================================================
// H14: W5 dark-mode & high-contrast CSS custom property inheritance + Ontology active header contrast
// =========================================================================

test('H14 (1): W5 rail/chrome composite shadow variables update in dark mode and forced dark mode on chrome descendants', () => {
  const chromeIds = ['egd-desk-rail', 'egd-preset-bag', 'egd-dock', 'egd-zoom-indicator', 'egd-agenda-switcher'];
  const rootLight = { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on' } };
  const rootDarkMedia = { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on' } };
  const rootDarkForced = { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-theme': 'dark' } };

  for (const id of chromeIds) {
    const el = { id, classes: new Set(), attrs: { 'data-egd-ambient-chrome': 'on' } };
    const lightProps = computeInheritedCustomProps(cssRules, [rootLight, el], { scheme: 'light' });
    const darkMediaProps = computeInheritedCustomProps(cssRules, [rootDarkMedia, el], { scheme: 'dark' });
    const darkForcedProps = computeInheritedCustomProps(cssRules, [rootDarkForced, el], { scheme: 'light' });

    assert.notEqual(darkMediaProps['--egd-ambient-rail-shadow-rest'], lightProps['--egd-ambient-rail-shadow-rest'], `#${id} rail-shadow-rest updates in dark media`);
    assert.notEqual(darkMediaProps['--egd-ambient-rail-shadow-wake'], lightProps['--egd-ambient-rail-shadow-wake'], `#${id} rail-shadow-wake updates in dark media`);
    assert.notEqual(darkMediaProps['--egd-ambient-chrome-shadow-rest'], lightProps['--egd-ambient-chrome-shadow-rest'], `#${id} chrome-shadow-rest updates in dark media`);
    assert.notEqual(darkMediaProps['--egd-ambient-chrome-shadow-wake'], lightProps['--egd-ambient-chrome-shadow-wake'], `#${id} chrome-shadow-wake updates in dark media`);

    assert.equal(darkForcedProps['--egd-ambient-rail-shadow-rest'], darkMediaProps['--egd-ambient-rail-shadow-rest'], `#${id} forced dark matches media dark rail-shadow-rest`);
    assert.equal(darkForcedProps['--egd-ambient-chrome-shadow-wake'], darkMediaProps['--egd-ambient-chrome-shadow-wake'], `#${id} forced dark matches media dark chrome-shadow-wake`);
    assert.match(darkMediaProps['--egd-ambient-chrome-shadow-rest'], /14%, transparent/, `#${id} dark rim 14% applied in composite shadow`);
    assert.match(darkMediaProps['--egd-ambient-chrome-shadow-rest'], /22%, transparent/, `#${id} dark chrome ring 22% applied in composite shadow`);
  }

  // Base commit 64653080 reproduced the stale-root-inheritance bug where dark rim never reached chrome shadows
  let baseCss = null;
  try { baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'); } catch {}
  if (baseCss) {
    const baseRules = readCssRules(baseCss);
    const dockEl = { id: 'egd-dock', classes: new Set(), attrs: { 'data-egd-ambient-chrome': 'on' } };
    const baseDarkDock = computeInheritedCustomProps(baseRules, [rootDarkMedia, dockEl], { scheme: 'dark' });
    assert.doesNotMatch(baseDarkDock['--egd-ambient-chrome-shadow-rest'], /14%, transparent/, 'base commit froze light rim in :root shadow var');
  }
});

test('H14 (2): W5 high-contrast and forced-colors overrides defeat dark-mode descendant declarations', () => {
  const targets = ['egd-canvas-viewport', 'egd-desk-rail', 'egd-preset-bag', 'egd-dock', 'egd-zoom-indicator', 'egd-agenda-switcher'];
  const rootCases = [
    { label: 'dark media + prefers-contrast:more', root: { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on' } }, env: { scheme: 'dark', contrast: 'more' } },
    { label: 'dark media + forced-colors:active', root: { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on' } }, env: { scheme: 'dark', forcedColors: true } },
    { label: 'forced dark + prefers-contrast:more', root: { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-theme': 'dark' } }, env: { scheme: 'light', contrast: 'more' } },
    { label: 'forced dark + forced-colors:active', root: { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-theme': 'dark' } }, env: { scheme: 'light', forcedColors: true } },
  ];

  for (const { label, root, env } of rootCases) {
    for (const id of targets) {
      const el = { id, classes: new Set(), attrs: { 'data-egd-ambient-chrome': 'on' } };
      for (const token of ['--egd-ambient-dark-card-edge', '--egd-ambient-dark-ring', '--egd-ambient-dark-rim', '--egd-ambient-dark-chrome-ring']) {
        const res = resolveCssProp(cssRules, [root, el], token, env);
        assert.equal(res?.value, 'var(--egd-outline)', `${label} #${id} ${token} must resolve to var(--egd-outline)`);
      }
    }
  }
});

test('H14 (3): dark-mode active Ontology card header keeps light palette tint and >= 4.5:1 contrast', () => {
  for (const [label, rootAttrs, env] of [
    ['light', { 'data-egd-ambient-chrome': 'on' }, { scheme: 'light' }],
    ['dark media', { 'data-egd-ambient-chrome': 'on' }, { scheme: 'dark' }],
    ['forced dark', { 'data-egd-ambient-chrome': 'on', 'data-egd-theme': 'dark' }, { scheme: 'light' }],
  ]) {
    const root = { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: rootAttrs };
    const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };
    const ontoCard = { classes: new Set(['egd-canvas-card', 'egd-ontology-card', 'egd-entity-active']), attrs: {} };
    const props = computeInheritedCustomProps(cssRules, [root, layer, ontoCard], env);

    const tint = resolveColor(props['--egd-ambient-active-head-tint'], props);
    const ink = resolveColor(props['--egd-on-surface'], props);
    const variantInk = resolveColor(props['--egd-on-surface-variant'], props);
    assert.ok(tint && ink && variantInk, `${label}: colors resolve`);
    const inkRatio = contrastRatio(ink, tint);
    const variantRatio = contrastRatio(variantInk, tint);
    assert.ok(inkRatio >= 4.5, `${label}: Ontology active header ink contrast ${inkRatio}:1 >= 4.5:1`);
    assert.ok(variantRatio >= 4.5, `${label}: Ontology active header variant ink contrast ${variantRatio}:1 >= 4.5:1`);
  }

  // Base commit 64653080 reproduced the ~1.39:1 dark-mode Ontology active header contrast collapse
  let baseCss = null;
  try { baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'); } catch {}
  if (baseCss) {
    const baseRules = readCssRules(baseCss);
    const rootDark = { isRoot: true, classes: new Set(['egd-ambient-desk-chrome']), attrs: { 'data-egd-ambient-chrome': 'on' } };
    const ontoCard = { classes: new Set(['egd-canvas-card', 'egd-ontology-card', 'egd-entity-active']), attrs: {} };
    const baseProps = computeInheritedCustomProps(baseRules, [rootDark, ontoCard], { scheme: 'dark' });
    const baseRatio = contrastRatio(resolveColor(baseProps['--egd-on-surface'], baseProps), resolveColor(baseProps['--egd-ambient-active-head-tint'], baseProps));
    assert.ok(baseRatio < 2.0, `base commit Ontology dark active header contrast collapsed to ${baseRatio}:1`);
  }
});

// =========================================================================
// H15: W4 focus guard, W4 x W5 outline & reduced-motion done-glow, W6 tile borders
// =========================================================================

test('H15 (1): W4 browser working card preserves active, selected, and keyboard :focus-visible rings', () => {
  const root = { isRoot: true, classes: new Set(['egd-agent-onsite-presence', 'egd-design-virtual']), attrs: {} };
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };

  // Resting non-active/non-selected working browser card still suppresses legacy solid outline
  const restWorking = {
    classes: new Set(['egd-canvas-card', 'egd-browser-card']),
    attrs: { 'data-egd-task-working': 'true' },
  };
  assert.equal(resolveCssProp(cssRules, [root, layer, restWorking], 'outline')?.value, 'none');

  // Keyboard :focus-visible on working browser card (even with active W4 onsite badge) keeps canonical focus outline
  const focusedWorking = {
    classes: new Set(['egd-canvas-card', 'egd-browser-card']),
    attrs: { 'data-egd-task-working': 'true' },
    pseudos: new Set(['focus-visible']),
    hasMatches: new Set(['> .egd-agent-onsite[data-egd-onsite-state="working"]']),
  };
  assert.equal(resolveCssProp(cssRules, [root, layer, focusedWorking], 'outline')?.value, 'var(--egd-focus-outline)');
  assert.equal(resolveCssProp(cssRules, [root, layer, focusedWorking], 'outline-offset')?.value, 'var(--egd-focus-outline-offset)');

  // Active and selected working browser cards are NOT erased to outline: none
  for (const stateClass of ['egd-entity-active', 'egd-entity-selected']) {
    const card = {
      classes: new Set(['egd-canvas-card', 'egd-browser-card', stateClass]),
      attrs: { 'data-egd-task-working': 'true' },
    };
    const out = resolveCssProp(cssRules, [root, layer, card], 'outline');
    assert.notEqual(out?.value, 'none', `${stateClass} working browser card must not have outline: none`);
  }
});

test('H15 (2): W4 x W5 preserves W4 working/interrupted/failed outline on active cards and W4 done box-shadow under reduced motion', () => {
  const root = {
    isRoot: true,
    classes: new Set(['egd-agent-onsite-presence', 'egd-ambient-desk-chrome', 'egd-design-virtual']),
    attrs: { 'data-egd-ambient-chrome': 'on', 'data-egd-motion': 'reduce' },
  };
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };

  // W4 working / interrupted / failed on an active card wins outline over W5 active outline
  for (const [state, expectedStyle] of [
    ['working', 'dashed'],
    ['interrupted', 'dotted'],
    ['failed', 'solid'],
  ]) {
    const activeCard = {
      classes: new Set(['egd-canvas-card', 'egd-memo-card', 'egd-entity-active']),
      attrs: {},
      hasMatches: new Set([`> .egd-agent-onsite[data-egd-onsite-state="${state}"]`]),
    };
    const outline = resolveCssProp(cssRules, [root, layer, activeCard], 'outline');
    assert.ok(outline?.value.includes(expectedStyle), `W4+W5 active ${state} card outline should be ${expectedStyle}, got ${outline?.value}`);
    assert.doesNotMatch(outline?.value || '', /--egd-ambient-active-line/, `W5 must not overwrite W4 active ${state} outline`);
  }

  // Active card WITHOUT W4 working/interrupted/failed still gets W5 active outline
  const plainActive = { classes: new Set(['egd-canvas-card', 'egd-memo-card', 'egd-entity-active']), attrs: {} };
  assert.match(resolveCssProp(cssRules, [root, layer, plainActive], 'outline')?.value || '', /--egd-ambient-active-line/);

  // W4 done static completion box-shadow survives W5 across rest, hover, selected, selected:hover, and active states
  for (const [label, classes, pseudos] of [
    ['rest', ['egd-canvas-card', 'egd-browser-card'], []],
    ['hover', ['egd-canvas-card', 'egd-browser-card'], ['hover']],
    ['selected', ['egd-canvas-card', 'egd-browser-card', 'egd-entity-selected'], []],
    ['selected:hover', ['egd-canvas-card', 'egd-browser-card', 'egd-entity-selected'], ['hover']],
    ['active', ['egd-canvas-card', 'egd-browser-card', 'egd-entity-active'], []],
  ]) {
    const doneCard = {
      classes: new Set(classes),
      attrs: {},
      pseudos: new Set(pseudos),
      hasMatches: new Set(['> .egd-agent-onsite[data-egd-onsite-state="done"]']),
    };
    const shadow = resolveCssProp(cssRules, [root, layer, doneCard], 'box-shadow', { reducedMotion: true });
    assert.match(shadow?.value || '', /--egd-onsite-agent-line-soft/, `W4+W5 ${label} done card must keep W4 completion glow shadow`);
  }
});

test('H15 (3): W6 memo/terminal/restore landmark tiles preserve hover, selected/active, and high-contrast/forced-colors borders', () => {
  const root = { isRoot: true, classes: new Set(['egd-zoom-content-landmarks']), attrs: {} };
  const layer = { id: 'egd-canvas-layer', classes: new Set(), attrs: {} };

  for (const kind of ['memo', 'terminal', 'restore']) {
    const restingCard = { classes: new Set(['egd-canvas-card']), attrs: {} };
    const restingProxy = {
      classes: new Set(['egd-semantic-proxy']),
      attrs: { 'data-egd-landmark': 'true', 'data-egd-landmark-kind': kind },
    };
    const hoverProxy = { ...restingProxy, pseudos: new Set(['hover']) };

    // Hover border wins over material border
    assert.equal(
      resolveCssProp(cssRules, [root, layer, restingCard, hoverProxy], 'border-color')?.value,
      'var(--egd-landmark-edge-hover)',
      `W6 ${kind} hover border-color`,
    );

    // Active and selected borders win over material border
    for (const stateClass of ['egd-entity-active', 'egd-entity-selected']) {
      const stateCard = { classes: new Set(['egd-canvas-card', stateClass]), attrs: {} };
      assert.equal(
        resolveCssProp(cssRules, [root, layer, stateCard, restingProxy], 'border-color')?.value,
        'var(--egd-card-selection)',
        `W6 ${kind} ${stateClass} border-color`,
      );
      assert.equal(
        resolveCssProp(cssRules, [root, layer, stateCard, restingProxy], 'border-width')?.value,
        '2px',
        `W6 ${kind} ${stateClass} border-width`,
      );
    }

    // High-contrast and forced-colors borders defeat material rules
    for (const env of [{ scheme: 'light', contrast: 'more' }, { scheme: 'dark', contrast: 'more' }, { scheme: 'light', forcedColors: true }]) {
      const expectedRest = kind === 'terminal' ? 'var(--egd-terminal-ink)' : 'var(--egd-on-surface)';
      assert.equal(
        resolveCssProp(cssRules, [root, layer, restingCard, restingProxy], 'border-color', env)?.value,
        expectedRest,
        `W6 ${kind} rest high-contrast border-color (${JSON.stringify(env)})`,
      );
      assert.equal(
        resolveCssProp(cssRules, [root, layer, restingCard, restingProxy], 'border-width', env)?.value,
        '2px',
        `W6 ${kind} rest high-contrast border-width`,
      );
      const selectedCard = { classes: new Set(['egd-canvas-card', 'egd-entity-selected']), attrs: {} };
      assert.equal(
        resolveCssProp(cssRules, [root, layer, selectedCard, restingProxy], 'border-color', env)?.value,
        'var(--egd-card-selection)',
        `W6 ${kind} selected high-contrast border-color`,
      );
    }
  }
});

// =========================================================================
// H16: WCAG AA contrast for W1 buttons, W5 secondary icons (no nested opacity), W4 dark slots
// =========================================================================

test('H16 (1): W1 .egd-first-run-desk and egdesk-start.html #start-desk meet WCAG AA >= 4.5:1 in light and dark', () => {
  const root = { isRoot: true, classes: new Set(['egd-desk-reveal-transition', 'egd-initial-browser-focus']), attrs: {} };
  const browser = { classes: new Set(['egd-browser-card', 'egd-card-fullscreen']), attrs: {} };
  const btn = { classes: new Set(['egd-first-run-desk']), attrs: {} };

  // No resting opacity dimming on .egd-first-run-desk
  const opRule = resolveCssProp(cssRules, [root, browser, btn], 'opacity');
  const effOp = opRule ? Number(opRule.value) : 1;
  assert.equal(effOp, 1, `.egd-first-run-desk resting opacity must be 1, got ${effOp}`);

  const colorToken = resolveCssProp(cssRules, [root, browser, btn], 'color')?.value;
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const fg = resolveColor(colorToken, props);
    for (const bgToken of ['var(--egd-surface-elevated)', 'var(--egd-topbar)']) {
      const bg = resolveColor(bgToken, props);
      const ratio = contrastRatio(compositeOver({ ...fg, a: effOp }, bg), bg);
      assert.ok(ratio >= 4.5, `W1 .egd-first-run-desk ${scheme} on ${bgToken}: ${ratio}:1 >= 4.5:1`);
    }
  }

  // egdesk-start.html #start-desk under data-desk-reveal="on"
  const styleBody = startHtmlSrc.match(/<style>([\s\S]*?)<\/style>/)?.[1] || '';
  const startRules = readCssRules(styleBody);
  const startRoot = { isRoot: true, classes: new Set(), attrs: { 'data-desk-reveal': 'on' } };
  const startBtn = { id: 'start-desk', classes: new Set(), attrs: {} };
  const startOp = resolveCssProp(startRules, [startRoot, startBtn], 'opacity');
  assert.equal(startOp ? Number(startOp.value) : 1, 1, 'egdesk-start.html #start-desk must not dim opacity below 1');

  // Verify exact light-dark values of --eg-muted on --eg-window from egdesk-start.html
  const windowMatch = styleBody.match(/--eg-window:\s*light-dark\(\s*(#[0-9A-Fa-f]+)\s*,\s*(#[0-9A-Fa-f]+)\s*\)/);
  const mutedMatch = styleBody.match(/--eg-muted:\s*light-dark\(\s*(#[0-9A-Fa-f]+)\s*,\s*(#[0-9A-Fa-f]+)\s*\)/);
  assert.ok(windowMatch && mutedMatch, 'start page defines --eg-window and --eg-muted');
  assert.ok(contrastRatio(parseColor(mutedMatch[1]), parseColor(windowMatch[1])) >= 4.5, 'start #start-desk light >= 4.5:1');
  assert.ok(contrastRatio(parseColor(mutedMatch[2]), parseColor(windowMatch[2])) >= 4.5, 'start #start-desk dark >= 4.5:1');
});

test('H16 (2): W5 #egd-dock and topbar secondary controls remove nested opacity and meet WCAG contrast floors', () => {
  const w5Root = (rest = false) => ({
    isRoot: true,
    classes: new Set(['egd-ambient-desk-chrome']),
    attrs: { 'data-egd-ambient-chrome': 'on', ...(rest ? { 'data-egd-ambient-rest': 'card' } : {}) },
  });
  const dock = (overlap = false) => ({ id: 'egd-dock', classes: new Set(), attrs: overlap ? { 'data-egd-ambient-overlap': 'true' } : {} });
  const dockGroup = { classes: new Set(['egd-dock-group']), attrs: {} };
  const secondaryDockBtn = { classes: new Set(['egd-dock-btn']), attrs: { 'data-id': 'memo' } };
  const primaryDockBtn = { classes: new Set(['egd-dock-btn']), attrs: { 'data-id': 'chat' } };

  const resolveOpacityNumber = (chain, props) => {
    const r = resolveCssProp(cssRules, chain, 'opacity');
    if (!r) return 1;
    const m = r.value.match(/^var\((--[\w-]+)\)$/);
    return Number(m ? props[m[1]] : r.value);
  };

  for (const scheme of ['light', 'dark']) {
    const baseProps = computeInheritedCustomProps(cssRules, [w5Root(false)], { scheme });
    const elev = resolveColor(baseProps['--egd-surface-elevated'], baseProps);
    const topbar = resolveColor(baseProps['--egd-topbar'], baseProps);
    const ink = resolveColor(baseProps['--egd-on-surface'], baseProps);
    const muted = resolveColor(baseProps['--egd-on-surface-variant'], baseProps);

    // 1) Normal Desk (not resting): secondary dock button has NO opacity reduction -> >= 4.5:1
    const normGroupOp = resolveOpacityNumber([w5Root(false), dock(false), dockGroup], baseProps);
    const normSecOp = resolveOpacityNumber([w5Root(false), dock(false), dockGroup, secondaryDockBtn], baseProps);
    assert.equal(normSecOp, 1, `${scheme}: secondary dock btn must not apply nested opacity`);
    assert.ok(contrastRatio(compositeOver({ ...muted, a: normGroupOp * normSecOp }, elev), elev) >= 4.5, `${scheme}: normal secondary dock >= 4.5:1`);

    // 2) Card-working rest: group dims, secondary child stays 1 (no nesting!) -> >= 3.0:1 UI component, primary >= 4.5:1
    const restGroupOp = resolveOpacityNumber([w5Root(true), dock(false), dockGroup], baseProps);
    const restSecOp = resolveOpacityNumber([w5Root(true), dock(false), dockGroup, secondaryDockBtn], baseProps);
    const restPriOp = resolveOpacityNumber([w5Root(true), dock(false), dockGroup, primaryDockBtn], baseProps);
    assert.equal(restSecOp, 1, `${scheme}: resting secondary dock btn keeps opacity 1 (no nested opacity)`);
    assert.ok(contrastRatio(compositeOver({ ...muted, a: restGroupOp * restSecOp }, elev), elev) >= 3.0, `${scheme}: rest secondary dock >= 3.0:1`);
    assert.ok(contrastRatio(compositeOver({ ...ink, a: restGroupOp * restPriOp }, elev), elev) >= 4.5, `${scheme}: rest primary dock >= 4.5:1`);

    // 3) Overlap yield: still >= 3.0:1 secondary UI component, >= 4.5:1 primary
    const yieldGroupOp = resolveOpacityNumber([w5Root(true), dock(true), dockGroup], baseProps);
    assert.ok(contrastRatio(compositeOver({ ...muted, a: yieldGroupOp * restSecOp }, elev), elev) >= 3.0, `${scheme}: overlap yield secondary dock >= 3.0:1`);
    assert.ok(contrastRatio(compositeOver({ ...ink, a: yieldGroupOp * restPriOp }, elev), elev) >= 4.5, `${scheme}: overlap yield primary dock >= 4.5:1`);

    // 4) Topbar secondary icon: normal Desk >= 4.5:1, card rest >= 3.0:1
    const rail = { id: 'egd-desk-rail', classes: new Set(), attrs: {} };
    const railRight = { classes: new Set(['egd-rail-right']), attrs: {} };
    const railRestore = { classes: new Set(['egd-rail-icon', 'egd-rail-restore-btn']), attrs: {} };
    const normRailOp = resolveOpacityNumber([w5Root(false), rail, railRight, railRestore], baseProps);
    const restRailOp = resolveOpacityNumber([w5Root(true), rail, railRight, railRestore], baseProps);
    assert.ok(contrastRatio(compositeOver({ ...muted, a: normRailOp }, topbar), topbar) >= 4.5, `${scheme}: normal topbar secondary icon >= 4.5:1`);
    assert.ok(contrastRatio(compositeOver({ ...muted, a: restRailOp }, topbar), topbar) >= 3.0, `${scheme}: rest topbar secondary icon >= 3.0:1`);
  }
});

test('H16 (3): W4 agent slots 0..5 meet WCAG AA >= 4.5:1 on working and done pills in light and dark', () => {
  const w4Block = extractFlagBlock(cssSrc, 'EGDESK_AGENT_ONSITE_PRESENCE').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(w4Block, /--egd-onsite-slot-2:[^;]*--egd-danger-ink/, 'slot-2 uses bright dark-aware --egd-danger-ink');
  assert.doesNotMatch(w4Block, /--egd-onsite-slot-\d:[^;]*--egd-primary/, 'slots never use --egd-primary');

  for (const scheme of ['light', 'dark']) {
    const root = { isRoot: true, classes: new Set(['egd-agent-onsite-presence']), attrs: {} };
    const props = computeInheritedCustomProps(cssRules, [root], { scheme });
    const bg = resolveColor(props['--egd-surface-elevated'], props);
    assert.ok(bg, `${scheme}: elevated surface resolves`);

    for (let slot = 0; slot <= 5; slot++) {
      const slotColor = resolveColor(props[`--egd-onsite-slot-${slot}`], props);
      assert.ok(slotColor, `${scheme}: slot-${slot} resolves`);
      const doneBg = mixSrgb(slotColor, 12, bg, null);
      const workingRatio = contrastRatio(slotColor, bg);
      const doneRatio = contrastRatio(slotColor, doneBg);
      assert.ok(workingRatio >= 4.5, `${scheme} slot-${slot} working contrast ${workingRatio}:1 >= 4.5:1`);
      assert.ok(doneRatio >= 4.5, `${scheme} slot-${slot} done contrast ${doneRatio}:1 >= 4.5:1`);
    }
  }
});

// =========================================================================
// CSS invariants & hygiene
// =========================================================================

test('CSS invariants: pre-look purity, token-only rules, reduced-motion pairs, and hygiene', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(lookBegin > 0);
  const preLook = cssSrc.slice(0, lookBegin);
  assert.doesNotMatch(preLook, /egd-design-virtual|egdv-/, 'no virtual look references before EGD-DESIGN-VIRTUAL-BEGIN');

  for (const flag of ['EGDESK_DESK_REVEAL_TRANSITION', 'EGDESK_AGENT_ONSITE_PRESENCE', 'EGDESK_AMBIENT_DESK_CHROME', 'EGDESK_ZOOM_CONTENT_LANDMARKS']) {
    const block = extractFlagBlock(cssSrc, flag);
    const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(noComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${flag}: no color literals`);
    assert.match(noComments, /@media \(prefers-reduced-motion: reduce\)/, `${flag}: media reduced-motion present`);
    assert.match(noComments, /\[data-egd-motion="reduce"\]/, `${flag}: attr reduced-motion twin present`);
    assert.doesNotMatch(block, /\u2014|\/Users\//, `${flag}: hygiene clean`);
  }
});

// =========================================================================
// Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT)
// =========================================================================

test('R1-fix-a11y off-path byte-identity (git show 64653080 vs pinned implementation commit): all unflagged bytes match B byte-for-byte', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only existing flagged CSS and start HTML changed outside scripts/
  const changedFiles = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/resources/egdesk-start.html',
  ]);

  // 2. eg-desk-surface.uc.css outside the 4 existing flag blocks is byte-identical to B
  const stripCssFlags = css => css
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AMBIENT_DESK_CHROME \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AMBIENT_DESK_CHROME \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_CONTENT_LANDMARKS \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ZOOM_CONTENT_LANDMARKS \*\//, '');
  assert.equal(
    stripCssFlags(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCssFlags(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'eg-desk-surface.uc.css outside W1/W4/W5/W6 flag blocks matches B byte-for-byte',
  );

  // 3. egdesk-start.html outside the existing W1 flag block is byte-identical to B
  const stripStartFlag = html => html
    .replace(/\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_REVEAL_TRANSITION \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_REVEAL_TRANSITION \*\//, '');
  assert.equal(
    stripStartFlag(gitShow(CANDIDATE_COMMIT, 'overlay/resources/egdesk-start.html')),
    stripStartFlag(gitShow(BASE_COMMIT, 'overlay/resources/egdesk-start.html')),
    'egdesk-start.html outside EGDESK_DESK_REVEAL_TRANSITION flag block matches B byte-for-byte',
  );
});
