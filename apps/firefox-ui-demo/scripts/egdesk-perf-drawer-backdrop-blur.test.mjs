import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const surfaceCss = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const surfaceRules = readCssRules(surfaceCss);

// Split a selector list on top-level commas (outside parentheses/brackets).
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

// Parse simple + :where(...) + :not(...) + :is(...) compound selectors for DOM-state matching and specificity.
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

function addSpec(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function maxSpec(specs) {
  return specs.reduce((best, cur) => (compareSpec(cur, best) > 0 ? cur : best), [0, 0, 0]);
}

function compareSpec(a, b) {
  return (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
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
      if (!(tok.name in el.attrs)) return null;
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
        const matched = branches.some(branch => matchCompound(branch, el) !== null);
        if (!matched) return null;
        // :where() always contributes 0 specificity.
      } else if (tok.name === 'is') {
        const branchSpecs = [];
        let matched = false;
        for (const branch of branches) {
          const s = compoundSpecificity(branch);
          if (s) branchSpecs.push(s);
          if (matchCompound(branch, el) !== null) matched = true;
        }
        if (!matched) return null;
        spec = addSpec(spec, maxSpec(branchSpecs));
      } else if (tok.name === 'not') {
        const branchSpecs = [];
        for (const branch of branches) {
          const s = compoundSpecificity(branch);
          if (s) branchSpecs.push(s);
          if (matchCompound(branch, el) !== null) return null;
        }
        spec = addSpec(spec, maxSpec(branchSpecs));
      } else {
        return null;
      }
    }
  }
  return spec;
}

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

// Match single compound or `:root... <compound>` descendant selector against (root, target).
function matchSelector(selector, root, target) {
  const trimmed = selector.trim();
  // Split top-level whitespace outside parentheses/brackets.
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

  if (parts.length === 1) {
    return matchCompound(parts[0], target);
  }
  if (parts.length === 2) {
    const rootSpec = matchCompound(parts[0], root);
    if (!rootSpec) return null;
    const targetSpec = matchCompound(parts[1], target);
    if (!targetSpec) return null;
    return addSpec(rootSpec, targetSpec);
  }
  return null;
}

function resolveBackdropFilter(target, root = { isRoot: true, tag: 'html', id: '', classes: new Set(), attrs: {} }) {
  const winners = { 'backdrop-filter': null, '-webkit-backdrop-filter': null };
  surfaceRules.forEach((rule, order) => {
    if (rule.media.length > 0) return;
    const relevant = rule.declarations.filter(([name]) => name === 'backdrop-filter' || name === '-webkit-backdrop-filter');
    if (!relevant.length) return;
    let bestSpec = null;
    for (const sel of rule.selectors) {
      const spec = matchSelector(sel, root, target);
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
  return {
    backdropFilter: winners['backdrop-filter']?.value ?? 'none',
    webkitBackdropFilter: winners['-webkit-backdrop-filter']?.value ?? 'none',
  };
}

function makeEl({ id = '', classes = [], attrs = {} } = {}) {
  return { isRoot: false, tag: 'div', id, classes: new Set(classes), attrs: { ...attrs } };
}

test('CSS rules: .egd-frosted base has no blur(16px); blur(16px) is scoped to open state only', () => {
  const baseFrosted = surfaceRules.filter(rule => rule.media.length === 0 && rule.selectors.includes('.egd-frosted'));
  assert.ok(baseFrosted.length >= 1, '.egd-frosted base rule exists');
  for (const rule of baseFrosted) {
    for (const [name, value] of rule.declarations) {
      if (name === 'backdrop-filter' || name === '-webkit-backdrop-filter') {
        assert.equal(value, 'none', `base .egd-frosted must not apply blur: got ${name}: ${value}`);
      }
    }
  }

  const blur16Rules = surfaceRules.filter(rule =>
    rule.declarations.some(([name, value]) =>
      (name === 'backdrop-filter' || name === '-webkit-backdrop-filter') && /blur\(\s*16px\s*\)/.test(value)));
  assert.ok(blur16Rules.length >= 1, 'open-state blur(16px) rule exists');

  const closedHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted', 'egd-hud-hidden'] });
  const closingHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted', 'egd-closing'] });
  const attrHidden = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { hidden: '' } });
  const ariaHidden = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'aria-hidden': 'true' } });
  const dataClosing = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'data-closing': 'true' } });
  const openHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'data-app': 'chat' } });
  const root = { isRoot: true, tag: 'html', id: '', classes: new Set(), attrs: {} };

  for (const rule of blur16Rules) {
    for (const sel of rule.selectors) {
      assert.equal(matchSelector(sel, root, closedHud), null, `${sel} must not match hidden drawer`);
      assert.equal(matchSelector(sel, root, closingHud), null, `${sel} must not match closing drawer`);
      assert.equal(matchSelector(sel, root, attrHidden), null, `${sel} must not match [hidden] drawer`);
      assert.equal(matchSelector(sel, root, ariaHidden), null, `${sel} must not match [aria-hidden="true"] drawer`);
      assert.equal(matchSelector(sel, root, dataClosing), null, `${sel} must not match [data-closing="true"] drawer`);
    }
  }
  assert.ok(
    blur16Rules.some(rule => rule.selectors.some(sel => matchSelector(sel, root, openHud) !== null)),
    'open drawer matches the blur(16px) rule',
  );

  // .egd-hud-hidden explicitly keeps backdrop-filter: none and #egd-hud does not transition backdrop-filter.
  const hiddenRule = surfaceRules.find(rule => rule.media.length === 0 && rule.selectors.includes('.egd-hud-hidden'));
  assert.ok(hiddenRule, '.egd-hud-hidden rule exists');
  const hiddenDecls = Object.fromEntries(hiddenRule.declarations);
  assert.equal(hiddenDecls['backdrop-filter'], 'none');
  assert.equal(hiddenDecls['-webkit-backdrop-filter'], 'none');

  const hudRule = surfaceRules.find(rule => rule.media.length === 0 && rule.selectors.includes('#egd-hud')
    && rule.declarations.some(([name]) => name === 'transition'));
  assert.ok(hudRule, '#egd-hud transition rule exists');
  const hudTransition = hudRule.declarations.find(([name]) => name === 'transition')[1];
  assert.doesNotMatch(hudTransition, /backdrop-filter/, 'closing transition must drop backdrop-filter immediately');
});

test('DOM drawer lifecycle: closed/closing states resolve backdrop-filter: none; open resolves blur(16px)', () => {
  const toggleSrc = surfaceJs.slice(surfaceJs.indexOf('  function toggleHUD('), surfaceJs.indexOf('  function detachCodexChatFromHud('));
  const presentationSrc = surfaceJs.slice(surfaceJs.indexOf('  function setHudPresentationHidden('), surfaceJs.indexOf('  function syncCardFullscreenLayout('));
  const buildMatch = surfaceJs.match(/const hud = el\('div', \{ id: 'egd-hud', class: '([^']+)' \}\);/);
  assert.ok(buildMatch, 'buildHUD initializes #egd-hud classes');

  const initialClasses = buildMatch[1].split(/\s+/).filter(Boolean);
  const classes = new Set(initialClasses);
  const attrs = {};
  const dataset = new Proxy({}, {
    get(_, k) { return attrs[`data-${String(k)}`] ?? ''; },
    set(_, k, v) { attrs[`data-${String(k)}`] = String(v); return true; },
  });
  const hudNode = {
    id: 'egd-hud',
    dataset,
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      contains: name => classes.has(name),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return !!force;
      },
    },
    querySelector: () => ({ textContent: '' }),
  };
  const bodyNode = { textContent: '', appendChild() {} };
  const state = { hudOpen: false, hudApp: null, codex: { chatDockMode: 'hud' }, codexBridge: null };
  const { toggleHUD, setHudPresentationHidden } = runInNewContext(
    `${toggleSrc}\n${presentationSrc}\n({ toggleHUD, setHudPresentationHidden })`,
    {
      state,
      el: () => ({}),
      document: { getElementById: id => (id === 'egd-hud' ? hudNode : id === 'egd-hud-body' ? bodyNode : null) },
      revealPresentationHiddenHud: () => false,
      drawerReuseOn: () => false,
      syncHudViewportFit() {},
      syncMaximizeHudAfterToggle() {},
    },
  );
  const currentHud = () => ({ isRoot: false, tag: 'div', id: 'egd-hud', classes, attrs });

  // 1. Initial closed state
  assert.deepEqual(resolveBackdropFilter(currentHud()), {
    backdropFilter: 'none',
    webkitBackdropFilter: 'none',
  });

  // 2. Opened state
  toggleHUD('chat', '대화');
  assert.equal(state.hudOpen, true);
  assert.equal(classes.has('egd-hud-hidden'), false);
  assert.deepEqual(resolveBackdropFilter(currentHud()), {
    backdropFilter: 'blur(16px) saturate(160%)',
    webkitBackdropFilter: 'blur(16px) saturate(160%)',
  });

  // 3. Presentation-hidden during maximize (data-app stays "chat" while hidden)
  setHudPresentationHidden(true);
  assert.equal(classes.has('egd-hud-hidden'), true);
  assert.deepEqual(resolveBackdropFilter(currentHud()), {
    backdropFilter: 'none',
    webkitBackdropFilter: 'none',
  });

  // 4. Revealed again (e.g., maximize peek or restore)
  setHudPresentationHidden(false);
  assert.deepEqual(resolveBackdropFilter(currentHud()), {
    backdropFilter: 'blur(16px) saturate(160%)',
    webkitBackdropFilter: 'blur(16px) saturate(160%)',
  });

  // 5. Closing / closed via toggleHUD(null)
  toggleHUD(null);
  assert.equal(state.hudOpen, false);
  assert.equal(classes.has('egd-hud-hidden'), true);
  assert.deepEqual(resolveBackdropFilter(currentHud()), {
    backdropFilter: 'none',
    webkitBackdropFilter: 'none',
  });
});

test('CSS cascade overrides: flatFrost and non-blurred chrome keep backdrop-filter: none', () => {
  const flatRoot = { isRoot: true, tag: 'html', id: '', classes: new Set(), attrs: { 'egd-perf-flat-frost': '' } };
  const openHud = makeEl({ id: 'egd-hud', classes: ['egd-edge', 'egd-frosted'], attrs: { 'data-app': 'chat' } });
  assert.deepEqual(resolveBackdropFilter(openHud, flatRoot), {
    backdropFilter: 'none',
    webkitBackdropFilter: 'none',
  });

  for (const id of ['egd-desk-rail', 'egd-dock', 'egd-rail-search-results']) {
    const chrome = makeEl({ id, classes: ['egd-edge', 'egd-frosted'] });
    assert.deepEqual(resolveBackdropFilter(chrome), {
      backdropFilter: 'none',
      webkitBackdropFilter: 'none',
    }, `${id} keeps backdrop-filter: none`);
  }
});
