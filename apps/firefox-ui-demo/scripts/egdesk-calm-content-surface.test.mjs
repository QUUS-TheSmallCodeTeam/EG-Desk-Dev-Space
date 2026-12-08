// Z-S5 (Z-S1 G1-01) acceptance tests for EGDESK_CALM_CONTENT_SURFACE (default off):
// Removes residual backdrop-filter blur and frosted translucency on the open HUD drawer,
// modals, and content-reading panels under :root.egd-design-virtual[data-egd-calm-content-surface="1"].
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgePath = path.join(appDir, 'helper/codex-bridge-server.mjs');
const jsPath = path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js');
const cssPath = path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css');

const bridgeSrc = readFileSync(bridgePath, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = readFileSync(jsPath, 'utf8').replace(/\r\n/g, '\n');
const cssSrc = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const CSS_BEGIN = '/* EGD-DESIGN-V9-CALMSURFACE-BEGIN */';
const CSS_END = '/* EGD-DESIGN-V9-CALMSURFACE-END */';
const JS_BEGIN_RE = /  \/\/ EGD-DESIGN-V9-CALMSURFACE-JS-BEGIN[^\n]*\n/;
const JS_END_MARK = '  // EGD-DESIGN-V9-CALMSURFACE-JS-END';
const SCOPE_PREFIX = ':root.egd-design-virtual[data-egd-calm-content-surface="1"]';

const allRules = readCssRules(cssSrc);

function extractJsSection(source) {
  const m = JS_BEGIN_RE.exec(source);
  assert.ok(m, 'JS section EGD-DESIGN-V9-CALMSURFACE-JS-BEGIN must exist');
  const end = source.indexOf(JS_END_MARK, m.index);
  assert.ok(end > m.index, 'JS section EGD-DESIGN-V9-CALMSURFACE-JS-END must exist');
  return source.slice(m.index, end + JS_END_MARK.length);
}

function makeMockHarness({ lookOn = true } = {}) {
  let look = lookOn;
  const attrs = {};
  const writes = [];

  const dataset = new Proxy({}, {
    get(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      return attrs[attr];
    },
    set(_, k, v) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      attrs[attr] = String(v);
      writes.push(['dataset.set', attr, String(v)]);
      return true;
    },
    deleteProperty(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      delete attrs[attr];
      writes.push(['dataset.delete', attr]);
      return true;
    },
    has(_, k) {
      const attr = `data-${String(k).replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)}`;
      return Object.hasOwn(attrs, attr);
    },
  });

  const root = {
    dataset,
    getAttribute: (name) => (Object.hasOwn(attrs, name) ? attrs[name] : null),
    hasAttribute: (name) => Object.hasOwn(attrs, name),
    setAttribute: (name, val) => {
      attrs[name] = String(val);
      writes.push(['setAttribute', name, String(val)]);
    },
    removeAttribute: (name) => {
      delete attrs[name];
      writes.push(['removeAttribute', name]);
    },
  };

  const doc = { documentElement: root };
  const state = { codex: {} };
  const designVirtualWatch = { isOn: () => look };

  const block = extractJsSection(jsSrc);
  const api = new Function(
    'document',
    'state',
    'designVirtualWatch',
    `${block}\nreturn { calmContentSurfaceEnabled, calmContentSurfaceOn, syncCalmContentSurfaceActive, bridgeCalmContentSurfaceField };`,
  )(doc, state, designVirtualWatch);

  return {
    api,
    attrs,
    root,
    writes,
    state,
    setLook(next) {
      look = next;
    },
  };
}

function splitTopLevelCommas(text) {
  const parts = [];
  let paren = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === ',' && paren === 0 && bracket === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

function parseTokens(compound) {
  const tokens = [];
  let i = 0;
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === '#' || ch === '.') {
      let j = i + 1;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      tokens.push({ type: ch === '#' ? 'id' : 'class', name: compound.slice(i + 1, j) });
      i = j;
    } else if (ch === '[') {
      const end = compound.indexOf(']', i);
      if (end < 0) return null;
      const inner = compound.slice(i + 1, end).trim();
      const eq = inner.indexOf('=');
      if (eq < 0) {
        tokens.push({ type: 'attr', name: inner, value: null });
      } else {
        const name = inner.slice(0, eq).trim();
        const rawVal = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        tokens.push({ type: 'attr', name, value: rawVal });
      }
      i = end + 1;
    } else if (ch === ':') {
      let j = i + 1;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      const name = compound.slice(i + 1, j);
      if (compound[j] === '(') {
        let depth = 0;
        let k = j;
        for (; k < compound.length; k++) {
          if (compound[k] === '(') depth++;
          else if (compound[k] === ')' && --depth === 0) break;
        }
        tokens.push({ type: 'pseudo-fn', name, arg: compound.slice(j + 1, k) });
        i = k + 1;
      } else {
        tokens.push({ type: 'pseudo', name });
        i = j;
      }
    } else if (/[A-Za-z*]/.test(ch)) {
      let j = i + 1;
      while (j < compound.length && /[\w-]/.test(compound[j])) j++;
      tokens.push({ type: 'tag', name: compound.slice(i, j).toLowerCase() });
      i = j;
    } else {
      return null;
    }
  }
  return tokens;
}

const addSpec = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const compareSpec = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
const maxSpec = (specs) => specs.reduce((best, cur) => (compareSpec(cur, best) > 0 ? cur : best), [0, 0, 0]);

function compoundSpecificity(compound) {
  const tokens = parseTokens(compound);
  if (!tokens) return null;
  let spec = [0, 0, 0];
  for (const tok of tokens) {
    if (tok.type === 'id') spec = addSpec(spec, [1, 0, 0]);
    else if (tok.type === 'class' || tok.type === 'attr' || (tok.type === 'pseudo' && tok.name === 'root')) spec = addSpec(spec, [0, 1, 0]);
    else if (tok.type === 'tag' && tok.name !== '*') spec = addSpec(spec, [0, 0, 1]);
    else if (tok.type === 'pseudo-fn' && (tok.name === 'is' || tok.name === 'not')) {
      const branchSpecs = splitTopLevelCommas(tok.arg).map(compoundSpecificity).filter(Boolean);
      spec = addSpec(spec, maxSpec(branchSpecs));
    }
  }
  return spec;
}

function matchCompound(compound, el) {
  const tokens = parseTokens(compound);
  if (!tokens) return null;
  let spec = [0, 0, 0];
  for (const tok of tokens) {
    if (tok.type === 'id') {
      if (el.id !== tok.name) return null;
      spec = addSpec(spec, [1, 0, 0]);
    } else if (tok.type === 'class') {
      if (!el.classes.has(tok.name)) return null;
      spec = addSpec(spec, [0, 1, 0]);
    } else if (tok.type === 'attr') {
      if (!Object.hasOwn(el.attrs, tok.name)) return null;
      if (tok.value !== null && String(el.attrs[tok.name]) !== tok.value) return null;
      spec = addSpec(spec, [0, 1, 0]);
    } else if (tok.type === 'tag') {
      if (tok.name !== '*' && el.tag !== tok.name) return null;
      if (tok.name !== '*') spec = addSpec(spec, [0, 0, 1]);
    } else if (tok.type === 'pseudo') {
      if (tok.name === 'root') {
        if (!el.isRoot) return null;
        spec = addSpec(spec, [0, 1, 0]);
      } else {
        return null;
      }
    } else if (tok.type === 'pseudo-fn') {
      const branches = splitTopLevelCommas(tok.arg);
      if (tok.name === 'where') {
        if (!branches.some(b => matchCompound(b, el) !== null)) return null;
      } else if (tok.name === 'is') {
        const branchSpecs = [];
        let matched = false;
        for (const b of branches) {
          const s = compoundSpecificity(b);
          if (s) branchSpecs.push(s);
          if (matchCompound(b, el) !== null) matched = true;
        }
        if (!matched) return null;
        spec = addSpec(spec, maxSpec(branchSpecs));
      } else if (tok.name === 'not') {
        const branchSpecs = [];
        for (const b of branches) {
          const s = compoundSpecificity(b);
          if (s) branchSpecs.push(s);
          if (matchCompound(b, el) !== null) return null;
        }
        spec = addSpec(spec, maxSpec(branchSpecs));
      } else {
        return null;
      }
    }
  }
  return spec;
}

function splitWhitespaceParts(selector) {
  const trimmed = selector.trim();
  const parts = [];
  let paren = 0;
  let bracket = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (/\s/.test(ch) && paren === 0 && bracket === 0) {
      if (i > start) parts.push(trimmed.slice(start, i));
      while (i + 1 < trimmed.length && /\s/.test(trimmed[i + 1])) i++;
      start = i + 1;
    }
  }
  if (start < trimmed.length) parts.push(trimmed.slice(start));
  return parts;
}

function matchChain(selector, chain) {
  const parts = splitWhitespaceParts(selector);
  if (!parts.length || parts.some(p => p === '>' || p === '+' || p === '~')) return null;
  const targetSpec = matchCompound(parts[parts.length - 1], chain[chain.length - 1]);
  if (!targetSpec) return null;
  let total = targetSpec;
  let elIdx = chain.length - 2;
  for (let pIdx = parts.length - 2; pIdx >= 0; pIdx--) {
    let matchedSpec = null;
    while (elIdx >= 0) {
      const s = matchCompound(parts[pIdx], chain[elIdx]);
      elIdx -= 1;
      if (s) {
        matchedSpec = s;
        break;
      }
    }
    if (!matchedSpec) return null;
    total = addSpec(total, matchedSpec);
  }
  return total;
}

function resolveProps(chain, propNames) {
  const winners = Object.fromEntries(propNames.map(p => [p, null]));
  allRules.forEach((rule, order) => {
    if (rule.media.length > 0) return;
    const relevant = rule.declarations.filter(([name]) => propNames.includes(name));
    if (!relevant.length) return;
    let bestSpec = null;
    for (const sel of rule.selectors) {
      const spec = matchChain(sel, chain);
      if (spec && (!bestSpec || compareSpec(spec, bestSpec) > 0)) bestSpec = spec;
    }
    if (!bestSpec) return;
    for (const [name, value] of relevant) {
      const prev = winners[name];
      if (!prev || compareSpec(bestSpec, prev.spec) >= 0) {
        winners[name] = { value, spec: bestSpec, order };
      }
    }
  });
  return Object.fromEntries(propNames.map(p => [p, winners[p]?.value ?? null]));
}

function makeEl({ id = '', classes = [], attrs = {}, tag = 'div', isRoot = false } = {}) {
  return { isRoot, tag, id, classes: new Set(classes), attrs: { ...attrs } };
}

function evalBridgeCapability(envVal) {
  const helperDecl = bridgeSrc.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const lineMatch = bridgeSrc.match(/\.\.\.\((isDefaultOnFlag\(process\.env\.EGDESK_CALM_CONTENT_SURFACE\)\s*\?\s*\{\s*calmContentSurface:\s*true\s*\}\s*:\s*\{\})\),/);
  assert.ok(lineMatch, 'codex-bridge-server.mjs must expose calmContentSurface behind isDefaultOnFlag(process.env.EGDESK_CALM_CONTENT_SURFACE)');
  const caps = new Function('process', `${helperDecl}; return { ...(${lineMatch[1]}) };`)({
    env: envVal === undefined ? {} : { EGDESK_CALM_CONTENT_SURFACE: envVal },
  });
  return caps;
}

test('1. Explicit opt-out OFF (=off/0/false/no/disabled): capability inactive, root attribute absent, zero DOM writes, OFF CSS cascade & Z-C3 untouched', () => {
  // Bridge flag explicit opt-out OFF checks
  for (const val of ['off', 'false', '0', 'no', 'disabled', 'OFF', 'False', ' NO ', 'Disabled', ' off ', ' 0 ', ' false ', ' disabled ']) {
    const caps = evalBridgeCapability(val);
    assert.equal(Object.hasOwn(caps, 'calmContentSurface'), false, `OFF value ${String(val)} must not set calmContentSurface`);
    assert.equal(Boolean(caps.calmContentSurface), false, `OFF value ${String(val)} evaluates calmContentSurface to false`);
  }

  // JS OFF checks: unset or explicit false leaves root attribute absent with zero DOM writes
  const h = makeMockHarness({ lookOn: true });
  assert.deepEqual(h.api.bridgeCalmContentSurfaceField({ capabilities: {} }), {});
  assert.deepEqual(h.api.bridgeCalmContentSurfaceField({ capabilities: { calmContentSurface: false } }), {});
  assert.deepEqual(h.api.bridgeCalmContentSurfaceField(null), {});
  assert.equal(h.api.calmContentSurfaceOn(), false);
  assert.equal(h.root.dataset.egdCalmContentSurface, undefined);
  assert.equal(h.root.getAttribute('data-egd-calm-content-surface'), null);
  assert.deepEqual(h.writes, [], 'OFF path must perform zero DOM writes');

  // CSS OFF checks: root without data-egd-calm-content-surface="1" keeps original cascade and Z-C3 closed invariant
  const rootOff = makeEl({ isRoot: true, tag: 'html', classes: ['egd-design-virtual'], attrs: {} });
  const openHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'data-app': 'chat' } });
  const closedHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted', 'egd-hud-hidden'], attrs: { 'data-app': 'chat' } });
  const openOff = resolveProps([rootOff, openHud], ['backdrop-filter', '-webkit-backdrop-filter']);
  const closedOff = resolveProps([rootOff, closedHud], ['backdrop-filter', '-webkit-backdrop-filter']);
  assert.match(String(openOff['backdrop-filter']), /blur\(\s*16px\s*\)/, 'OFF path preserves existing open HUD blur cascade');
  assert.equal(closedOff['backdrop-filter'], 'none', 'OFF path preserves Z-C3 closed drawer backdrop-filter: none');
  assert.equal(closedOff['-webkit-backdrop-filter'], 'none', 'OFF path preserves Z-C3 closed drawer -webkit-backdrop-filter: none');
});

test('2. Flag ON (default unset & EGDESK_CALM_CONTENT_SURFACE=on): capability true, root attr=1, clean toggle-off and unload cleanup', () => {
  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON']) {
    const caps = evalBridgeCapability(onVal);
    assert.equal(caps.calmContentSurface, true, `ON value ${String(onVal)} must expose calmContentSurface: true`);
  }

  // Both bridge update sites wire bridgeCalmContentSurfaceField after bridgeDesignVirtualField
  let pos = 0;
  let sites = 0;
  while (true) {
    const dv = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', pos);
    if (dv < 0) break;
    const hook = jsSrc.indexOf('bridgeCalmContentSurfaceField(bridgeState)', dv);
    assert.ok(hook > dv && hook - dv < 6000, `bridgeCalmContentSurfaceField follows bridgeDesignVirtualField at offset ${dv}`);
    sites += 1;
    pos = dv + 1;
  }
  assert.equal(sites, 2, 'both bridge state update sites wire bridgeCalmContentSurfaceField');

  // JS ON -> look toggle -> OFF lifecycle
  const h = makeMockHarness({ lookOn: true });
  const fieldOn = h.api.bridgeCalmContentSurfaceField({ capabilities: { calmContentSurface: true } });
  Object.assign(h.state.codex, fieldOn);
  assert.deepEqual(fieldOn, { calmContentSurfaceUi: true });
  assert.equal(h.api.calmContentSurfaceOn(), true);
  assert.equal(h.root.dataset.egdCalmContentSurface, '1');
  assert.equal(h.root.getAttribute('data-egd-calm-content-surface'), '1');

  // If canonical virtual look turns off, next bridge sync removes the attribute cleanly
  h.setLook(false);
  h.api.bridgeCalmContentSurfaceField({ capabilities: { calmContentSurface: true } });
  assert.equal(h.api.calmContentSurfaceOn(), false);
  assert.equal(h.root.dataset.egdCalmContentSurface, undefined);
  assert.equal(h.root.getAttribute('data-egd-calm-content-surface'), null);

  // Look turns back on -> attribute restored
  h.setLook(true);
  h.api.bridgeCalmContentSurfaceField({ capabilities: { calmContentSurface: true } });
  assert.equal(h.api.calmContentSurfaceOn(), true);
  assert.equal(h.root.dataset.egdCalmContentSurface, '1');

  // Capability turns off -> attribute removed cleanly
  const fieldOff = h.api.bridgeCalmContentSurfaceField({ capabilities: {} });
  assert.deepEqual(fieldOff, { calmContentSurfaceUi: false });
  assert.equal(h.root.dataset.egdCalmContentSurface, undefined);
  assert.equal(h.root.getAttribute('data-egd-calm-content-surface'), null);
});

test('3. CSS block sits inside EGD-DESIGN-VIRTUAL before REVEAL, strictly scoped, token-only, zero hex/important/transition:all', () => {
  const lookBegin = cssSrc.indexOf(LOOK_BEGIN);
  const lookEnd = cssSrc.lastIndexOf(LOOK_END);
  const revealBegin = cssSrc.indexOf(REVEAL_BEGIN);
  const begin = cssSrc.indexOf(CSS_BEGIN);
  const end = cssSrc.indexOf(CSS_END);

  assert.ok(begin > lookBegin && end > begin && end < revealBegin && revealBegin < lookEnd,
    'EGD-DESIGN-V9-CALMSURFACE block must sit inside EGD-DESIGN-VIRTUAL before EGD-DESIGN-V9-REVEAL');
  assert.equal(cssSrc.split('EGD-DESIGN-V9-CALMSURFACE').length - 1, 2, 'block marker appears once as BEGIN/END pair');

  const block = cssSrc.slice(begin, end + CSS_END.length);
  assert.equal(/\u2014/.test(block), false, 'no em-dash in block');
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/!important/i.test(noComments), false, 'no !important in calm surface block');
  assert.equal(/transition\s*:\s*all\b/i.test(noComments), false, 'no transition: all in calm surface block');
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(noComments), false, 'no hardcoded hex colors in calm surface block');
  assert.equal(/\b(?:rgba?|hsla?)\(/i.test(noComments), false, 'no hardcoded rgb/hsl colors in calm surface block');

  const blockRules = readCssRules(block);
  assert.ok(blockRules.length >= 6, `expected >= 6 rules in calm surface block, got ${blockRules.length}`);
  for (const rule of blockRules) {
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(SCOPE_PREFIX), `selector must start strictly with ${SCOPE_PREFIX}: ${sel}`);
    }
    for (const [prop, val] of rule.declarations) {
      if (prop === 'backdrop-filter' || prop === '-webkit-backdrop-filter') {
        assert.equal(val, 'none', `backdrop-filter in calm surface block must be none, got ${val}`);
      }
      if (prop === 'background' || prop === 'background-color') {
        assert.match(val, /^var\(--egd-[a-z0-9-]+\)$/, `background must use semantic token, got ${val}`);
        assert.notEqual(val, 'var(--egd-frosted-bg)', 'background must not reuse translucent --egd-frosted-bg');
      }
    }
  }
});

test('4. Flag ON cascade removes backdrop-filter on open HUD, chat body, modals, popups, and keeps >= 4.5:1 light/dark contrast', () => {
  const rootOn = makeEl({
    isRoot: true,
    tag: 'html',
    classes: ['egd-design-virtual'],
    attrs: { 'data-egd-calm-content-surface': '1' },
  });

  const openHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'data-app': 'chat' } });
  const closedHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted', 'egd-hud-hidden'], attrs: { 'data-app': 'chat' } });
  const chatMain = makeEl({ classes: ['egd-codex-chat-main'] });
  const chatMessages = makeEl({ classes: ['egd-codex-messages'] });
  const chatInputRow = makeEl({ classes: ['egd-codex-input-row'] });
  const storePanel = makeEl({ id: 'egd-desk-history', classes: ['egd-store-panel'] });
  const conflictPanel = makeEl({ id: 'egd-board-conflict', classes: ['egd-store-panel'] });
  const closeGuard = makeEl({ classes: ['egd-agenda-close-guard'] });
  const closePanel = makeEl({ classes: ['egd-agenda-close-panel'] });
  const switcher = makeEl({ id: 'egd-agenda-switcher', classes: ['egd-edge', 'egd-frosted'] });
  const boardScope = makeEl({ id: 'egd-board-scope', classes: ['egd-edge', 'egd-frosted'] });
  const enginePanel = makeEl({ classes: ['egd-codex-engine-panel'] });
  const inputStatus = makeEl({ id: 'egd-input-helper-status' });

  const surfaces = [
    ['open HUD chat drawer', [rootOn, openHud], 'var(--egd-surface-elevated)'],
    ['closed HUD drawer (Z-C3)', [rootOn, closedHud], 'var(--egd-surface-elevated)'],
    ['HUD chat main', [rootOn, openHud, chatMain], 'var(--egd-surface-elevated)'],
    ['HUD chat messages', [rootOn, openHud, chatMessages], 'var(--egd-surface-elevated)'],
    ['HUD chat input row', [rootOn, openHud, chatInputRow], 'var(--egd-window-alt)'],
    ['recovery history .egd-store-panel', [rootOn, storePanel], 'var(--egd-surface-elevated)'],
    ['conflict .egd-store-panel', [rootOn, conflictPanel], 'var(--egd-note-soft)'],
    ['modal scrim .egd-agenda-close-guard', [rootOn, closeGuard], 'var(--egd-scrim)'],
    ['modal panel .egd-agenda-close-panel', [rootOn, closePanel], 'var(--egd-surface-elevated)'],
    ['board scope #egd-board-scope', [rootOn, boardScope], 'var(--egd-surface-elevated)'],
    ['engine settings .egd-codex-engine-panel', [rootOn, enginePanel], 'var(--egd-surface-elevated)'],
    ['bottom-left #egd-input-helper-status', [rootOn, inputStatus], 'var(--egd-surface-elevated)'],
  ];

  for (const [label, chain, expectedBg] of surfaces) {
    const resolved = resolveProps(chain, ['backdrop-filter', '-webkit-backdrop-filter', 'background']);
    assert.equal(resolved['backdrop-filter'], 'none', `${label}: backdrop-filter must resolve to none`);
    assert.equal(resolved['-webkit-backdrop-filter'], 'none', `${label}: -webkit-backdrop-filter must resolve to none`);
    assert.equal(resolved.background, expectedBg, `${label}: background must resolve to ${expectedBg}`);
  }

  // Board switcher #egd-agenda-switcher drops backdrop-filter without repainting background directly
  // (preserving W16 boardSwitcherCalm solid-background ownership invariant).
  const switcherResolved = resolveProps([rootOn, switcher], ['backdrop-filter', '-webkit-backdrop-filter', 'border-color', 'box-shadow']);
  assert.equal(switcherResolved['backdrop-filter'], 'none', 'board switcher: backdrop-filter must resolve to none');
  assert.equal(switcherResolved['-webkit-backdrop-filter'], 'none', 'board switcher: -webkit-backdrop-filter must resolve to none');
  assert.equal(switcherResolved['border-color'], 'var(--egd-outline)', 'board switcher: border-color uses --egd-outline');
  assert.equal(switcherResolved['box-shadow'], 'var(--egd-shadow)', 'board switcher: box-shadow uses --egd-shadow');

  // Light and dark contrast check on every opaque content surface token used
  const paperTokens = ['--egd-surface', '--egd-surface-elevated', '--egd-window-alt', '--egd-note-soft'];
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(cssSrc, { scheme });
    const fg = resolveColor('var(--egd-on-surface)', props);
    const fgMuted = resolveColor('var(--egd-on-surface-variant)', props);
    for (const tok of paperTokens) {
      const bg = resolveColor(`var(${tok})`, props);
      assert.ok(bg && bg.a === 1, `${scheme} ${tok} must resolve to an opaque color (alpha=1)`);
      const primaryRatio = contrastRatio(compositeOver(fg, bg), bg);
      const mutedRatio = contrastRatio(compositeOver(fgMuted, bg), bg);
      assert.ok(primaryRatio >= 4.5, `${scheme} --egd-on-surface on ${tok}: ${primaryRatio.toFixed(2)} < 4.5`);
      assert.ok(mutedRatio >= 4.5, `${scheme} --egd-on-surface-variant on ${tok}: ${mutedRatio.toFixed(2)} < 4.5`);
    }
  }
});
