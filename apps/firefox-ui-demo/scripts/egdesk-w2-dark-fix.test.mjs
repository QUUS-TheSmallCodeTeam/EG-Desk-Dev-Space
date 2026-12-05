// W2-dark-fix: dark-mode token inheritance + WCAG AA contrast tests for W2 Ontology
// human memory card (wide 3-col, narrow 1-col, provenance, debug toggle, high-contrast,
// forced-colors, light/dark), W4 top edge indicator card-border clearance tests,
// CSS/JS invariants, and git-show off-path byte-identity proof comparing fixed baseline
// commit B (8d11e2ab) against pinned implementation commit c447ee26.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import {
  SYSTEM_COLOR_KEYWORDS,
  compositeOver,
  contrastRatio,
  formatHex,
  mediaApplies,
  mixSrgb,
  readCssRules,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');

const BASE_COMMIT = '8d11e2abc97cd5d9a1a09df0292b4f94946ca981';
const CANDIDATE_COMMIT = 'c447ee264e02bee23642bb252f81c764112d0072';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const SURFACE_JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const ONTO_JS_PATH = path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');
const AGENTON_JS_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskAgentOn.sys.mjs');
const SEED = JSON.parse(fs.readFileSync(path.join(APP_DIR, 'overlay/resources/ontology/graph.json'), 'utf8'));

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const cssRules = readCssRules(cssSrc);

// ---- Narrow CSS specificity + cascade + custom-property inheritance resolver ----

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
  const { classes = new Set(), id = null, attrs = {}, pseudos = new Set(), isRoot = false } = el;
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
  return media.every(q => splitTopLevelCommas(q).some(branch => mediaApplies([branch], env)));
}

function computeDeclaredProps(rules, chain, env = {}) {
  const winners = new Map();
  let order = 0;
  for (const rule of rules) {
    order++;
    if (!ruleMediaMatches(rule.media, env)) continue;
    let bestSpec = null;
    for (const sel of rule.selectors) {
      if (!matchesElementChain(sel, chain)) continue;
      const sp = selectorSpecificity(sel);
      if (!bestSpec || cmpSpec(sp, bestSpec) > 0) bestSpec = sp;
    }
    if (!bestSpec) continue;
    for (const [prop, rawVal] of rule.declarations) {
      const important = /!important\s*$/i.test(rawVal);
      const val = rawVal.replace(/\s*!important\s*$/i, '').trim();
      const prev = winners.get(prop);
      if (!prev
        || (important && !prev.important)
        || (important === prev.important && (cmpSpec(bestSpec, prev.spec) > 0 || (cmpSpec(bestSpec, prev.spec) === 0 && order >= prev.order)))) {
        winners.set(prop, { val, spec: bestSpec, order, important });
      }
    }
  }
  const out = {};
  for (const [k, v] of winners) out[k] = v.val;
  return out;
}

// Resolves custom properties down an element chain honoring CSS `inherit` and `unset`
// on custom properties (so parent computed values flow cleanly into descendants).
function computeCascadedCustomProps(rules, chain, env = {}) {
  let inherited = {};
  for (let i = 0; i < chain.length; i++) {
    const declared = computeDeclaredProps(rules, chain.slice(0, i + 1), env);
    const next = { ...inherited };
    for (const [k, v] of Object.entries(declared)) {
      if (!k.startsWith('--')) continue;
      if (v === 'inherit' || v === 'unset') {
        if (Object.hasOwn(inherited, k)) next[k] = inherited[k];
        else delete next[k];
      } else {
        next[k] = v;
      }
    }
    inherited = next;
  }
  return inherited;
}

function extractFlagBlock(src, flagName) {
  const begin = `/* EGD-FLAG-BEGIN ${flagName} */`;
  const end = `/* EGD-FLAG-END ${flagName} */`;
  const i = src.indexOf(begin);
  const j = src.indexOf(end);
  assert.ok(i >= 0 && j > i, `missing flag block ${flagName}`);
  return src.slice(i, j + end.length);
}

// =========================================================================
// 1. W2 Dark Mode Cascade & Token Inheritance
// =========================================================================

test('W2 dark mode: .egd-ontology-card[data-ontology-human-map="true"] inherits :root dark tokens in both forced dark and system dark, while legacy card stays light', () => {
  const cardOn = { classes: new Set(['egd-canvas-card', 'egd-ontology-card']), attrs: { 'data-ontology-human-map': 'true' } };
  const cardOff = { classes: new Set(['egd-canvas-card', 'egd-ontology-card']), attrs: {} };

  const scenarios = [
    {
      name: 'forced dark on light system',
      root: { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: { 'data-egd-theme': 'dark' } },
      env: { scheme: 'light' },
      expectSurface: '#262925',
      expectElev: '#363934',
      expectOnSurf: '#EDECE7',
      expectMuted: '#B5B9AE',
      expectPrimary: '#A9C5A9',
      expectColorScheme: 'dark',
    },
    {
      name: 'system dark without forced theme',
      root: { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: {} },
      env: { scheme: 'dark' },
      expectSurface: '#262925',
      expectElev: '#363934',
      expectOnSurf: '#EDECE7',
      expectMuted: '#B5B9AE',
      expectPrimary: '#A9C5A9',
      expectColorScheme: 'dark',
    },
    {
      name: 'forced light on dark system',
      root: { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: { 'data-egd-theme': 'light' } },
      env: { scheme: 'dark' },
      expectSurface: '#F4F3EE',
      expectElev: '#FFFEFA',
      expectOnSurf: '#252A26',
      expectMuted: '#646A61',
      expectPrimary: '#49634F',
      expectColorScheme: 'light',
    },
    {
      name: 'default light system',
      root: { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: {} },
      env: { scheme: 'light' },
      expectSurface: '#F4F3EE',
      expectElev: '#FFFEFA',
      expectOnSurf: '#252A26',
      expectMuted: '#646A61',
      expectPrimary: '#49634F',
      expectColorScheme: undefined,
    },
  ];

  for (const sc of scenarios) {
    const rootProps = computeCascadedCustomProps(cssRules, [sc.root], sc.env);
    const onProps = computeCascadedCustomProps(cssRules, [sc.root, cardOn], sc.env);
    const offProps = computeCascadedCustomProps(cssRules, [sc.root, cardOff], sc.env);

    // W2 ON card resolves to the exact :root palette
    assert.equal(formatHex(resolveColor('var(--egd-surface)', onProps)), sc.expectSurface, `${sc.name}: --egd-surface`);
    assert.equal(formatHex(resolveColor('var(--egd-surface-elevated)', onProps)), sc.expectElev, `${sc.name}: --egd-surface-elevated`);
    assert.equal(formatHex(resolveColor('var(--egd-on-surface)', onProps)), sc.expectOnSurf, `${sc.name}: --egd-on-surface`);
    assert.equal(formatHex(resolveColor('var(--egd-on-surface-variant)', onProps)), sc.expectMuted, `${sc.name}: --egd-on-surface-variant`);
    assert.equal(formatHex(resolveColor('var(--egd-primary)', onProps)), sc.expectPrimary, `${sc.name}: --egd-primary`);
    assert.equal(
      formatHex(resolveColor('var(--egd-primary-strong)', onProps)),
      formatHex(resolveColor('var(--egd-primary-strong)', rootProps)),
      `${sc.name}: --egd-primary-strong matches :root`,
    );
    assert.equal(
      formatHex(resolveColor('var(--egd-focus-outline-color)', onProps)),
      formatHex(resolveColor('var(--egd-focus-outline-color)', rootProps)),
      `${sc.name}: --egd-focus-outline-color matches :root`,
    );

    const cardDecl = computeDeclaredProps(cssRules, [sc.root, cardOn], sc.env);
    assert.equal(cardDecl['color-scheme'], sc.expectColorScheme, `${sc.name}: color-scheme`);

    // Legacy OFF card (no data-ontology-human-map) stays unchanged light
    assert.equal(formatHex(resolveColor('var(--egd-surface)', offProps)), '#F4F3EE', `${sc.name}: legacy card stays light`);
    assert.equal(formatHex(resolveColor('var(--egd-on-surface)', offProps)), '#252A26', `${sc.name}: legacy ink stays dark`);
  }
});

// =========================================================================
// 2. Comprehensive WCAG AA Contrast Matrix (Wide 3-col, Narrow 1-col, Provenance, Debug, High-Contrast, Forced-Colors)
// =========================================================================

test('W2 WCAG AA contrast matrix: wide 3-col, narrow 1-col, provenance, debug toggle, header/shell pass >= 4.5:1 text and >= 3:1 UI borders in light, dark, and high-contrast', () => {
  const cardOn = { classes: new Set(['egd-canvas-card', 'egd-ontology-card']), attrs: { 'data-ontology-human-map': 'true' } };
  const envs = [
    { label: 'light', rootAttrs: {}, env: { scheme: 'light' } },
    { label: 'dark (system)', rootAttrs: {}, env: { scheme: 'dark' } },
    { label: 'dark (forced)', rootAttrs: { 'data-egd-theme': 'dark' }, env: { scheme: 'light' } },
    { label: 'light+more', rootAttrs: {}, env: { scheme: 'light', contrast: 'more' } },
    { label: 'dark+more', rootAttrs: { 'data-egd-theme': 'dark' }, env: { scheme: 'light', contrast: 'more' } },
  ];

  // Confirm narrow 1-col responsive container rule exists inside W2 CSS block
  const w2Css = extractFlagBlock(cssSrc, 'EGDESK_ONTOLOGY_HUMAN_MAP');
  assert.match(w2Css, /@container egd-ontology-human \(max-width: 740px\)[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(w2Css, /\.egd-ontology-human-slice-present\s*\{\s*border-left-color:\s*var\(--egd-primary\);/);

  const summary = [];

  for (const cfg of envs) {
    const rootBase = { isRoot: true, classes: new Set(), attrs: cfg.rootAttrs };
    const rootVirt = { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: cfg.rootAttrs };
    const props = computeCascadedCustomProps(cssRules, [rootVirt, cardOn], cfg.env);
    const propsBase = computeCascadedCustomProps(cssRules, [rootBase, cardOn], cfg.env);

    const resolve = (expr, bag = props) => {
      const col = resolveColor(expr, bag);
      assert.ok(col, `${cfg.label}: failed to resolve ${expr}`);
      return col;
    };

    const surf = resolve('var(--egd-surface)');
    const elev = resolve('var(--egd-surface-elevated)');
    const topbar = resolve('var(--egd-topbar)');
    const walt = resolve('var(--egd-window-alt)');
    const hover = resolve('var(--egd-hover)');
    const onSurf = resolve('var(--egd-on-surface)');
    const onVar = resolve('var(--egd-on-surface-variant)');
    const pri = resolve('var(--egd-primary)');
    const priStr = resolve('var(--egd-primary-strong)');
    const acct = resolve('var(--egd-account)');
    const out = resolve('var(--egd-outline)');
    const warnInk = resolve('var(--egd-warning-ink)');

    // Header (base look & virtual look)
    const headerBase = { classes: new Set(['egd-card-header', 'egd-ontology-header']), attrs: {} };
    const headerDeclBase = computeDeclaredProps(cssRules, [rootBase, cardOn, headerBase], cfg.env);
    assert.equal(headerDeclBase.background, 'var(--egd-card-topband-bg)', `${cfg.label}: base header uses token`);
    const headerBgBase = resolve(headerDeclBase.background, propsBase);

    const lensEl = { classes: new Set(['egd-ontology-header-lens']), attrs: {} };
    const lensDeclBase = computeDeclaredProps(cssRules, [rootBase, cardOn, headerBase, lensEl], cfg.env);
    const lensColorBase = resolve(lensDeclBase.color, propsBase);

    const titleRestVirt = resolve('var(--egdv-b-title-rest)');
    const stageEl = { classes: new Set(['egd-ontology-stage']), attrs: {} };
    const stageDeclBase = computeDeclaredProps(cssRules, [rootBase, cardOn, stageEl], cfg.env);
    assert.equal(stageDeclBase.background, 'var(--egd-surface)', `${cfg.label}: stage uses --egd-surface`);

    // Human view computed surfaces & inks (wide 3-col + narrow 1-col share these tokens)
    const presentBg = mixSrgb(pri, 5, surf, null);
    const partPhysBg = mixSrgb(pri, 9, elev, null);
    const partVirtBg = mixSrgb(acct, 9, elev, null);
    const selEntryBg = mixSrgb(pri, 12, elev, null);
    const selPartBg = mixSrgb(pri, 14, elev, null);
    const jumpBg = compositeOver(mixSrgb(pri, 10, { r: 0, g: 0, b: 0, a: 0 }, null), elev);
    const jumpHoverBg = compositeOver(mixSrgb(pri, 16, { r: 0, g: 0, b: 0, a: 0 }, null), elev);
    const jumpBtnDecl = computeDeclaredProps(cssRules, [rootVirt, cardOn, { classes: new Set(['egd-ontology-human-jump-btn']), attrs: {} }], cfg.env);
    const jumpBorderRaw = jumpBtnDecl['border-color']
      || jumpBtnDecl.border?.replace(/^1px\s+solid\s+/, '');
    const jumpBorderCol = compositeOver(resolve(jumpBorderRaw), elev);

    const contradictsDecl = computeDeclaredProps(cssRules, [rootVirt, cardOn, { classes: new Set(['egd-ontology-human-contradicts']), attrs: {} }], cfg.env);
    assert.match(contradictsDecl['box-shadow'], /--egd-warning-ink/, `${cfg.label}: contradicts uses --egd-warning-ink`);

    // Debug view (.egd-ontology-mapv2) computed surfaces & inks
    const mapv2PhysBg = compositeOver(mixSrgb(pri, 16, { r: 0, g: 0, b: 0, a: 0 }, null), elev);
    const mapv2VirtBg = compositeOver(mixSrgb(acct, 16, { r: 0, g: 0, b: 0, a: 0 }, null), elev);
    const mapv2VirtEl = { classes: new Set(['egd-ontology-mapv2-layer-virtual']), attrs: {} };
    const mapv2TagEl = { classes: new Set(['egd-ontology-mapv2-layer-tag']), attrs: {} };
    const mapv2VirtDecl = computeDeclaredProps(cssRules, [rootVirt, cardOn, mapv2VirtEl, mapv2TagEl], cfg.env);
    const mapv2VirtFg = resolve(mapv2VirtDecl.color);

    const mapv2ActiveBg = compositeOver(mixSrgb(pri, 12, { r: 0, g: 0, b: 0, a: 0 }, null), elev);
    const miniBadgeEl = { classes: new Set(['egd-ontology-mapv2-mini-badge']), attrs: {} };
    const miniBadgeDecl = computeDeclaredProps(cssRules, [rootVirt, cardOn, miniBadgeEl], cfg.env);
    const miniBadgeBg = compositeOver(resolve(miniBadgeDecl.background), elev);
    const miniBadgeFg = resolve(miniBadgeDecl.color);

    const supEl = { classes: new Set(['egd-ontology-mapv2-item', 'egd-ontology-mapv2-superseded']), attrs: {} };
    const supDecl = computeDeclaredProps(cssRules, [rootVirt, cardOn, supEl], cfg.env);
    assert.equal(supDecl.opacity, 'initial', `${cfg.label}: debug superseded does not fade via opacity 0.6`);
    const supFg = resolve(supDecl.color);

    const checks = [
      // Outer shell & header
      ['header title (active) on elev', onSurf, headerBgBase, 4.5],
      ['header title (rest virtual) on elev', titleRestVirt, elev, 4.5],
      ['header lens on elev', lensColorBase, headerBgBase, 4.5],
      // Wide 3-col & narrow 1-col human view
      ['human body/title on surf', onSurf, surf, 4.5],
      ['human tab/muted/empty on surf', onVar, surf, 4.5],
      ['human debug-btn hover on hover', onSurf, hover, 4.5],
      ['human present label on presentBg', priStr, presentBg, 4.5],
      ['human present entry on presentBg', onSurf, presentBg, 4.5],
      ['human present note on presentBg', onVar, presentBg, 4.5],
      ['human part chip on elev', onSurf, elev, 4.5],
      ['human part physical on physBg', onSurf, partPhysBg, 4.5],
      ['human part virtual on virtBg', onSurf, partVirtBg, 4.5],
      ['human selected entry on selBg', onSurf, selEntryBg, 4.5],
      ['human selected part on selPartBg', onSurf, selPartBg, 4.5],
      // Provenance & [원래 대화로 가기]
      ['provenance title/quote on elev', onSurf, elev, 4.5],
      ['provenance origin/close/missing on elev', onVar, elev, 4.5],
      ['jump btn text on jumpBg', priStr, jumpBg, 4.5],
      ['jump btn hover text on jumpHoverBg', priStr, jumpHoverBg, 4.5],
      // [디버그] view (.egd-ontology-mapv2)
      ['debug pill on topbar', onSurf, topbar, 4.5],
      ['debug return/refresh pill-btn on topbar', pri, topbar, 4.5],
      ['debug sidebar muted on window-alt', onVar, walt, 4.5],
      ['debug active room on activeBg', onSurf, mapv2ActiveBg, 4.5],
      ['debug time-col heading on topbar', onVar, topbar, 4.5],
      ['debug physical tag on physBg', priStr, mapv2PhysBg, 4.5],
      ['debug virtual tag on virtBg', mapv2VirtFg, mapv2VirtBg, 4.5],
      ['debug superseded item on elev', supFg, elev, 4.5],
      ['debug mini-badge on miniBadgeBg', miniBadgeFg, miniBadgeBg, 4.5],
      // UI borders / accents (>= 3.0:1)
      ['UI active tab / present accent on surf', pri, surf, 3.0],
      ['UI jump btn border on elev', jumpBorderCol, elev, 3.0],
      ['UI contradicts bar (warning-ink) on surf', warnInk, surf, 3.0],
      ['UI focus outline on surf', resolve('var(--egd-focus-outline-color)'), surf, 3.0],
      ['UI focus outline on elev', resolve('var(--egd-focus-outline-color)'), elev, 3.0],
    ];

    if (cfg.env.contrast === 'more') {
      checks.push(['HC outline border on surf', out, surf, 4.5]);
      checks.push(['HC outline border on elev', out, elev, 4.5]);
    }

    let minText = Infinity;
    let minUi = Infinity;
    for (const [name, fg, bg, min] of checks) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= min,
        `${cfg.label} | ${name}: ${ratio}:1 < ${min}:1 (fg=${formatHex(fg)} bg=${formatHex(bg)})`,
      );
      if (min >= 4.5) minText = Math.min(minText, ratio);
      else minUi = Math.min(minUi, ratio);
    }
    summary.push(`${cfg.label}: minText=${minText}:1, minUI=${minUi}:1`);
  }

  // Forced-colors: active resolves to system color keywords on W2 card
  for (const scheme of ['light', 'dark']) {
    const root = { isRoot: true, classes: new Set(['egd-design-virtual']), attrs: scheme === 'dark' ? { 'data-egd-theme': 'dark' } : {} };
    const fcProps = computeCascadedCustomProps(cssRules, [root, cardOn], { scheme, forcedColors: true });
    for (const token of ['--egd-surface', '--egd-surface-elevated', '--egd-on-surface', '--egd-outline', '--egd-primary', '--egd-on-primary']) {
      assert.ok(SYSTEM_COLOR_KEYWORDS.includes(fcProps[token]), `forced-colors ${scheme} ${token}=${fcProps[token]}`);
    }
  }

  assert.equal(summary.length, 5);
});

// =========================================================================
// 3. DOM Lifecycle for data-ontology-human-map (spawn -> human -> debug -> human, and OFF path)
// =========================================================================

class ClassList {
  constructor(owner) { this.owner = owner; }
  _parts() { return String(this.owner.className || '').split(/\s+/).filter(Boolean); }
  contains(c) { return this._parts().includes(c); }
  add(...cs) { const s = new Set(this._parts()); cs.forEach(c => c && s.add(c)); this.owner.className = [...s].join(' '); }
  remove(...cs) { const s = new Set(this._parts()); cs.forEach(c => s.delete(c)); this.owner.className = [...s].join(' '); }
}

class Element {
  constructor(tag, props = {}, children = []) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attrs = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.classList = new ClassList(this);
    this.listeners = new Map();
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 960;
    this.hidden = false;
    this.isConnected = true;
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
      else this.attrs[k] = v === true ? '' : String(v);
    }
    for (const child of children.flat()) this.appendChild(child);
  }
  set textContent(v) { this.children = v ? [String(v)] : []; }
  get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
  appendChild(c) { if (c == null || c === false) return c; if (typeof c === 'object') c.parentNode = this; this.children.push(c); return c; }
  append(...cs) { cs.forEach(c => this.appendChild(c)); }
  remove() { if (!this.parentNode) return; const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
  removeAttribute(k) { delete this.attrs[k]; if (k === 'hidden') this.hidden = false; }
  getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null; }
  addEventListener(t, fn) { let list = this.listeners.get(t); if (!list) { list = []; this.listeners.set(t, list); } list.push(fn); }
  removeEventListener(t, fn) { const list = this.listeners.get(t); if (!list) return; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); }
  dispatch(t, ev = {}) { ev.target ??= this; ev.currentTarget = this; ev.stopPropagation ??= () => {}; ev.preventDefault ??= () => {}; for (const fn of [...(this.listeners.get(t) || [])]) fn(ev); }
  closest(sel) { const cls = sel.startsWith('.') ? sel.slice(1) : null; for (let n = this; n; n = n.parentNode) if (cls && n.classList?.contains(cls)) return n; return null; }
  querySelectorAll(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const out = [];
    const walk = n => { if (!n || typeof n !== 'object') return; if (cls && n.classList?.contains(cls)) out.push(n); for (const c of n.children || []) walk(c); };
    walk(this);
    return out;
  }
}

function findAll(root, pred, out = []) {
  if (!root || typeof root !== 'object') return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}
const byTest = (root, id) => findAll(root, n => n.dataset?.testid === id);
const PROFILE = 'a'.repeat(64);
const TOKEN = 'b'.repeat(64);
const okRes = body => ({
  ok: true,
  status: 200,
  json: async () => body,
  headers: { get: n => (String(n).toLowerCase() === 'x-egdesk-ontology-profile' ? PROFILE : null) },
});
const settled = () => new Promise(r => setTimeout(r, 15));

function serializeTree(node) {
  if (typeof node === 'string') return node;
  return {
    tag: node.tagName,
    className: node.className,
    attrs: { ...node.attrs },
    dataset: { ...node.dataset },
    hidden: Boolean(node.hidden),
    children: node.children.map(serializeTree),
  };
}

test('W2 DOM lifecycle: data-ontology-human-map is set immediately on spawn, persists across wide/narrow/debug toggles, and is absent when flag is OFF', async (t) => {
  const graph = { ...JSON.parse(JSON.stringify(SEED)), mapV2: true, windowLog: true };
  const oldFetch = globalThis.fetch;
  const oldDoc = globalThis.document;
  const allCleanups = [];
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    for (const fn of allCleanups.splice(0)) fn();
    globalThis.fetch = oldFetch;
    globalThis.document = oldDoc;
  });
  const mount = async (humanMapOn, width = 960) => {
    let releaseGraph;
    const gate = new Promise(r => { releaseGraph = r; });
    globalThis.fetch = async url => {
      if (String(url).endsWith('egdesk-ontology-binding.json')) return okRes({ version: 1, profileId: PROFILE, token: TOKEN });
      await gate;
      return okRes(graph);
    };
    const identity = new Element('div');
    const body = new Element('div');
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.clientWidth = width;
    body.clientWidth = width;
    root.appendChild(body);
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => allCleanups.push(fn) };
    const el = (tag, props = {}, ...c) => {
      const node = new Element(tag, props, c);
      node.clientWidth = width;
      return node;
    };
    const zone = createOntologyZone({
      ONTOLOGY_GRAPH_URL: 'x',
      allocCardSeq: () => 1,
      el,
      focusCanvasCard() {},
      focusOpenSourceCard: () => null,
      ontologyRecordLinks: { mapV2Module: () => MapV2, designOn: () => true, humanMapOn: () => humanMapOn },
      raiseCardZ: () => 1,
      resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width, height: 600 }),
      revealPlacedCanvasCard() {},
      singletonSourceRef: () => ({}),
      spawnDeskWindowShell: () => desk,
      svgEl: el,
      syncOntologyPresentationState() {},
    });
    zone.spawnOntologyMapCard();
    return { root, body, releaseGraph };
  };

  // Flag ON: immediate attribute during loading, wide 3-col, debug toggle, return toggle
  const on = await mount(true, 960);
  assert.equal(on.root.dataset.ontologyHumanMap, 'true', 'dark-mode marker set immediately on spawn before fetch');
  on.releaseGraph();
  await settled();
  assert.equal(on.root.dataset.ontologyHumanMap, 'true', 'marker active in wide 3-col human view');
  assert.equal(byTest(on.body, 'ontology-human-map')[0]?.dataset.layout, 'horizontal');

  const debugBtn = byTest(on.body, 'ontology-human-debug-toggle')[0];
  debugBtn.dispatch('click', {});
  assert.equal(byTest(on.body, 'ontology-map-v2').length, 1, 'switched to debug view');
  assert.equal(on.root.dataset.ontologyHumanMap, 'true', 'dark-mode marker stays active in debug view');

  const returnBtn = byTest(on.body, 'ontology-human-debug-toggle')[0];
  returnBtn.dispatch('click', {});
  assert.equal(byTest(on.body, 'ontology-human-map').length, 1, 'returned to human view');
  assert.equal(on.root.dataset.ontologyHumanMap, 'true', 'dark-mode marker stays active after returning');

  // Narrow 1-col human view
  const narrow = await mount(true, 680);
  narrow.releaseGraph();
  await settled();
  assert.equal(narrow.root.dataset.ontologyHumanMap, 'true');
  assert.equal(byTest(narrow.body, 'ontology-human-map')[0]?.dataset.layout, 'vertical');

  // Flag OFF: never sets data-ontology-human-map
  const off = await mount(false, 960);
  assert.equal(off.root.dataset.ontologyHumanMap, undefined, 'flag OFF does not mark card on spawn');
  off.releaseGraph();
  await settled();
  assert.equal(off.root.dataset.ontologyHumanMap, undefined, 'flag OFF does not mark card after render');
});

// =========================================================================
// 4. W4 Top Edge Indicator Card-Border Clearance (EGDESK_AGENT_ONSITE_PRESENCE)
// =========================================================================

function assertZeroPairwiseOverlap(dots, measure, isOnsite, label) {
  const rects = dots.map(dot => ({
    dot,
    rect: AgentOn.onsiteEdgeDotRect(dot, measure ? measure(dot) : null, isOnsite(dot)),
  }));
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const area = AgentOn.edgeRectsOverlapArea(rects[i].rect, rects[j].rect);
      assert.equal(area, 0, `${label}: ${rects[i].dot.key} overlaps ${rects[j].dot.key} by ${area}px`);
    }
  }
  return rects;
}

test('W4 top edge indicator: clears Ontology card top border in f4-dark-ontology geometry, slides horizontally around partial cards, and preserves F2B #2/#3/#5 invariants', () => {
  const viewport = { width: 1280, height: 720 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706, width: 175, height: 35 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };

  // 1) Exact f4-dark-ontology.png geometry: Ontology card at top=76 spanning x=100..1280
  const ontologyCard = { left: 100, top: 76, right: 1280, bottom: 684, width: 1180, height: 608 };
  const topPillRaw = { key: 'view:chat-conv', type: 'view', side: 'top', id: 'chat-conv', x: 742, y: 20, text: '', label: 'Conversation...' };

  for (const [label, measured] of [['measured 135.9x22', { width: 135.9, height: 22 }], ['unmeasured fallback', null]]) {
    const out = AgentOn.layoutOnsiteEdgeDots([topPillRaw], {
      isOnsite: d => d.id === 'chat-conv',
      measure: () => measured,
      viewport,
      safe,
      avoidTop: [rail],
      avoidCards: [ontologyCard],
    });
    const rect = AgentOn.onsiteEdgeDotRect(out[0], measured, true);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, rail), 0, `${label}: 0px overlap with #egd-desk-rail`);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, ontologyCard), 0, `${label}: 0px overlap with Ontology card top border`);
    assert.ok(rect.top >= rail.bottom + 1 && rect.bottom <= ontologyCard.top, `${label}: sits cleanly in gutter (${rect.top}..${rect.bottom})`);
  }

  // 2) Partial-width card tight under topbar (top=60, gutter only 8px): slides horizontally to open x-slot with 0px overlap
  const tightCard = { left: 100, top: 60, right: 650, bottom: 520, width: 550, height: 460 };
  const topMixed = [
    { key: 'view:chat-conv', type: 'view', side: 'top', id: 'chat-conv', x: 420, y: 58, text: '', label: 'Conversation...' },
    { key: 'view:reg-top', type: 'view', side: 'top', id: 'reg-top', x: 700, y: 58, text: '', label: 'Memo' },
  ];
  const measureMixed = d => (d.id === 'chat-conv' ? { width: 135.9, height: 22 } : { width: 22, height: 22 });
  const isMixedOnsite = d => d.id === 'chat-conv';
  const slid = AgentOn.layoutOnsiteEdgeDots(topMixed, {
    isOnsite: isMixedOnsite,
    measure: measureMixed,
    viewport,
    safe,
    avoidTop: [rail],
    avoidCards: [tightCard],
  });
  const slidRects = assertZeroPairwiseOverlap(slid, measureMixed, isMixedOnsite, 'partial-card-slide');
  const pillRect = slidRects.find(r => r.dot.id === 'chat-conv').rect;
  assert.equal(AgentOn.edgeRectsOverlapArea(pillRect, rail), 0, 'slid pill clears top rail');
  assert.equal(AgentOn.edgeRectsOverlapArea(pillRect, tightCard), 0, 'slid pill clears tight partial card');

  // 3) Card at top=86 with raw dot y=70 (70+22=92 > 86): lifts up to minTopY=58 (58..80) with 0px card overlap
  const lowCard = { left: 100, top: 86, right: 1280, bottom: 684, width: 1180, height: 598 };
  const rawLower = [{ key: 'view:chat-conv', type: 'view', side: 'top', id: 'chat-conv', x: 742, y: 70, text: '', label: 'Conversation...' }];
  const lifted = AgentOn.layoutOnsiteEdgeDots(rawLower, {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidCards: [lowCard],
  });
  const liftedRect = AgentOn.onsiteEdgeDotRect(lifted[0], { width: 135.9, height: 22 }, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(liftedRect, rail), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(liftedRect, lowCard), 0);
  assert.equal(liftedRect.top, 58, 'uses comfortable rail+6 margin when it fits');

  // 4) Full-width card pushed flush under rail (top=56): uses open 2D fallback space below card (0px rail & card overlap),
  //    and only tucks below rail as last resort when the entire viewport is covered.
  const flushCard = { left: 0, top: 56, right: 1280, bottom: 684, width: 1280, height: 628 };
  const tucked = AgentOn.layoutOnsiteEdgeDots(rawLower, {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidCards: [flushCard],
  });
  const tuckedRect = AgentOn.onsiteEdgeDotRect(tucked[0], { width: 135.9, height: 22 }, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(tuckedRect, rail), 0, 'flush card fallback stays clear of top rail');
  assert.equal(AgentOn.edgeRectsOverlapArea(tuckedRect, flushCard), 0, 'flush card fallback avoids card via 2D open strip');
  assert.ok(tuckedRect.top >= rail.bottom && tuckedRect.bottom <= viewport.height, 'flush card fallback stays inside viewport');
  const fullCoverCard = { left: 0, top: 56, right: 1280, bottom: 720, width: 1280, height: 664 };
  const lastResort = AgentOn.layoutOnsiteEdgeDots(rawLower, {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 22 }),
    viewport,
    safe,
    avoidTop: [rail],
    avoidCards: [fullCoverCard],
  });
  const lastResortRect = AgentOn.onsiteEdgeDotRect(lastResort[0], { width: 135.9, height: 22 }, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(lastResortRect, rail), 0, 'full-viewport last resort stays clear of top rail');
  assert.ok(lastResortRect.top >= rail.bottom && lastResortRect.top <= rail.bottom + 2, 'full-viewport last resort tucks cleanly below top rail');

  // 5) Simultaneous F2B #2/#3 preservation (bottom dock + regular dots on all sides + Ontology card)
  const combined = [
    { key: 'view:top-ons', type: 'view', side: 'top', id: 'top-ons', x: 742, y: 20, text: '', label: 'Conversation...' },
    { key: 'view:top-reg', type: 'view', side: 'top', id: 'top-reg', x: 760, y: 64, text: '', label: 'Memo' },
    { key: 'view:bot-ons', type: 'view', side: 'bottom', id: 'bot-ons', x: 420, y: 685, text: '', label: 'Antigravity' },
    { key: 'more:bottom', type: 'more', side: 'bottom', id: 'bot-m', count: 3, x: 440, y: 685, text: '+3', label: '+3' },
  ];
  const isCombOnsite = d => d.id === 'top-ons' || d.id === 'bot-ons';
  const measureComb = d => (d.id === 'top-ons' ? { width: 135.9, height: 22 }
    : d.id === 'bot-ons' ? { width: 112.23, height: 28 }
    : d.type === 'more' ? { width: 31, height: 22 } : { width: 22, height: 22 });
  const laid = AgentOn.layoutOnsiteEdgeDots(combined, {
    isOnsite: isCombOnsite,
    measure: measureComb,
    viewport,
    safe,
    dock,
    avoidLeft: [zoom],
    avoidTop: [rail],
    avoidCards: [ontologyCard],
  });
  const combRects = assertZeroPairwiseOverlap(laid, measureComb, isCombOnsite, 'combined-f2b-w4');
  const topOnsRect = combRects.find(r => r.dot.id === 'top-ons').rect;
  const botOnsRect = combRects.find(r => r.dot.id === 'bot-ons').rect;
  assert.equal(AgentOn.edgeRectsOverlapArea(topOnsRect, rail), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(topOnsRect, ontologyCard), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(botOnsRect, dock), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(botOnsRect, zoom), 0);

  // CSS rules for top W4 pill
  const w4Css = extractFlagBlock(cssSrc, 'EGDESK_AGENT_ONSITE_PRESENCE');
  assert.match(w4Css, /box-sizing:\s*border-box/);
  assert.match(w4Css, /\[data-agent-onsite\]\[data-side="top"\][\s\S]*?height:\s*22px/);
  assert.match(w4Css, /@media \(prefers-contrast: more\), \(forced-colors: active\)[\s\S]*?\[data-side="top"\]/);
});

// =========================================================================
// 5. CSS Invariants & Hygiene
// =========================================================================

test('W2-dark-fix CSS invariants and hygiene: pre-look purity, token-only rules, dark/motion twins, no prohibited patterns', () => {
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(lookBegin > 0);
  const preLook = cssSrc.slice(0, lookBegin);
  assert.doesNotMatch(preLook, /egd-design-virtual|--egdv-/, 'no virtual look references before EGD-DESIGN-VIRTUAL-BEGIN');

  for (const flag of ['EGDESK_ONTOLOGY_HUMAN_MAP', 'EGDESK_AGENT_ONSITE_PRESENCE']) {
    const block = extractFlagBlock(cssSrc, flag);
    const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(noComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, `${flag}: no color literals`);
    assert.doesNotMatch(noComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, `${flag}: no opacity literals`);
    assert.doesNotMatch(noComments, /backdrop-filter/, `${flag}: no backdrop-filter`);
    assert.match(noComments, /@media \(prefers-reduced-motion: reduce\)/, `${flag}: media reduced-motion present`);
    assert.match(noComments, /\[data-egd-motion="reduce"\]/, `${flag}: attr reduced-motion twin present`);
    assert.doesNotMatch(block, /\u2014|\/Users\//, `${flag}: hygiene clean`);
  }
});

// =========================================================================
// 6. Off-Path Byte-Identity Proof via git show (8d11e2ab vs pinned c447ee26, EGUARD-safe)
// =========================================================================

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{40}$/, `ref must be a fixed 40-char commit hash, got ${ref}`);
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('W2-dark-fix off-path byte-identity (git show 8d11e2ab vs pinned c447ee26): unflagged bytes and flag-off runtime match B byte-for-byte', async (t) => {
  try {
    gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
    gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable (or blocked by gate-d guard.mjs)`);
  }

  // 1. Only existing W2/W4 production files changed (zero new flags, zero bridge/BRIDGE_COMPOSITION edits)
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changed.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskAgentOn.sys.mjs',
    'apps/firefox-ui-demo/overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ]);

  // 2. Every file outside EGDESK_ONTOLOGY_HUMAN_MAP and EGDESK_AGENT_ONSITE_PRESENCE blocks is byte-identical to B
  const stripCss = s => s
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ONTOLOGY_HUMAN_MAP \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_ONTOLOGY_HUMAN_MAP \*\//, '')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//, '');
  assert.equal(
    stripCss(gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    stripCss(gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')),
    'CSS outside W2/W4 flag blocks is byte-identical to B',
  );

  const stripSurface = s => s
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '');
  assert.equal(
    stripSurface(gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    'eg-desk-surface.uc.js outside W2/W4 blocks is byte-identical to B',
  );

  const stripOnto = s => s
    .replace(/\n    \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-BEGIN[\s\S]*?\n    \/\/ EGD-DESIGN-V9-ONTOHUMANMAP-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ONTOLOGY_HUMAN_MAP \(default off\)/g, '');
  assert.equal(
    stripOnto(gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    stripOnto(gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')),
    'EGDeskSurfaceOntology.mjs outside W2 blocks is byte-identical to B',
  );

  const stripAgentOn = s => s
    .replace(/\n\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '');
  assert.equal(
    stripAgentOn(gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    stripAgentOn(gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    'EGDeskAgentOn.sys.mjs outside W4 block is byte-identical to B',
  );

  // 3. Runtime DOM off-path byte-identity: W2 off renders byte-identical DOM tree to B
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w2-dark-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskOntologyMapV2.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceOntology.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const graph = { ...JSON.parse(JSON.stringify(SEED)), mapV2: true, windowLog: true };
  const renderOff = async sideDir => {
    const mapMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')));
    const zoneMod = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs')));
    const oldFetch = globalThis.fetch;
    const oldDoc = globalThis.document;
    globalThis.fetch = async url => (String(url).endsWith('egdesk-ontology-binding.json') ? okRes({ version: 1, profileId: PROFILE, token: TOKEN }) : okRes(graph));
    globalThis.document = { addEventListener() {}, removeEventListener() {} };
    const identity = new Element('div');
    const body = new Element('div');
    const root = new Element('div', { class: 'egd-ontology-card' });
    root.appendChild(body);
    const cleanup = [];
    const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: fn => cleanup.push(fn) };
    const el = (tag, props = {}, ...c) => new Element(tag, props, c);
    try {
      const zone = zoneMod.createOntologyZone({
        ONTOLOGY_GRAPH_URL: 'x',
        allocCardSeq: () => 1,
        el,
        focusCanvasCard() {},
        focusOpenSourceCard: () => null,
        ontologyRecordLinks: { mapV2Module: () => mapMod, designOn: () => true, humanMapOn: () => false },
        raiseCardZ: () => 1,
        resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 960, height: 600 }),
        revealPlacedCanvasCard() {},
        singletonSourceRef: () => ({}),
        spawnDeskWindowShell: () => desk,
        svgEl: el,
        syncOntologyPresentationState() {},
      });
      zone.spawnOntologyMapCard();
      await settled();
      return JSON.stringify(serializeTree(root));
    } finally {
      cleanup.forEach(fn => fn());
      globalThis.fetch = oldFetch;
      globalThis.document = oldDoc;
    }
  };

  assert.equal(await renderOff(candDir), await renderOff(baseDir), 'W2 flag-off full card DOM matches B byte-for-byte');
});
