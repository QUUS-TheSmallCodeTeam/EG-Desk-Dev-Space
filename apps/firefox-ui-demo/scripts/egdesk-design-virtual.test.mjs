// Round m (L184): the 'virtual' look behind pref egdesk.design.virtual. Holds three things:
// (1) every rule of the look is scoped to the root class and sits after one marker, so off is the stylesheet as it was;
// (2) the pref toggle functions; (3) the performance, focus and contrast promises in docs/design/VIRTUAL_DESIGN.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DESIGN_VIRTUAL_CLASS, DESIGN_VIRTUAL_PREF, applyDesignVirtual, designVirtualOn, readDesignVirtual, watchDesignVirtual,
} from '../overlay/resources/EGDeskDesignVirtual.sys.mjs';
import {
  compositeOver, contrastRatio, readCssRules, readRootProperties, resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const script = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const moduleText = readFileSync(new URL('../overlay/resources/EGDeskDesignVirtual.sys.mjs', import.meta.url), 'utf8');
const BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const before = css.slice(0, begin), section = css.slice(begin, end + END.length);
const rules = readCssRules(section, { includeContainers: true });
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;

test('the look is one marked block at the end of the stylesheet', () => {
  assert.ok(begin > 0 && end > begin, 'both markers exist, in order');
  assert.equal(css.indexOf(BEGIN, begin + 1), -1, 'one begin marker');
  assert.equal(css.slice(end + END.length).trim(), '', 'nothing follows the end marker');
  assert.ok(rules.length > 40, `the block has rules (${rules.length})`);
});

test('off is the old stylesheet: nothing before the marker names the look', () => {
  assert.doesNotMatch(before, /egd-design-virtual/);
  assert.doesNotMatch(before, /egdv-/);
});

// A part only the new look shows is taken away from the old one by name; every other rule needs the root class.
const HIDDEN_WITHOUT_THE_LOOK = [':root:not(.egd-design-virtual) .egd-card-head-close', ':root:not(.egd-design-virtual) .egd-desk-port', ':root:not(.egd-design-virtual) *|*.egd-board-mini'];
test('every rule of the look is scoped to the root class', () => {
  for (const rule of rules) {
    for (const selector of rule.selectors) {
      if (HIDDEN_WITHOUT_THE_LOOK.includes(selector)) continue;
      assert.match(selector, SCOPED, `unscoped selector: ${selector}`);
    }
  }
  for (const selector of HIDDEN_WITHOUT_THE_LOOK) {
    assert.ok(section.includes(`${selector} { display: none; }`), `the old look only loses ${selector}`);
  }
  assert.equal(DESIGN_VIRTUAL_CLASS, 'egd-design-virtual');
});

// A narrow reader can be docked inside a wide window. Its existing
// panel queries must stay local and pass the same selector + focus audits.
function readerWidth(query) {
  const [, name, conditions] = /^(egd-reader(?:-activity)?)\s+(.+)$/.exec(query) ?? [];
  if (!name) return false;
  return conditions.split(/\s+or\s+/).every(c =>
    /^\((?:(?:min|max)-width:\s*|(?:\d+(?:px|em)\s*<=?\s*)?width\s*<\s*)\d+(?:px|em)\)$/.test(c));
}

test('panel queries are restricted to the two named reader widths', () => {
  const conditional = rules.filter(r => r.containers);
  assert.ok(conditional.length, 'the audit descends into reader queries');
  for (const rule of conditional) {
    for (const selector of rule.selectors) {
      assert.match(selector, /^:root\.egd-design-virtual\s+(?::is\()?\.(?:egd-ontology-reader|egd-reader-subjects)\b/);
    }
    assert.ok(rule.containers.every(readerWidth));
  }
  for (const invalid of ['(width < 70px)', 'egd-chat (width < 70px)',
    'egd-reader style(--test: 1)', 'egd-reader (width < 70px) or (height < 2px)']) {
    assert.equal(readerWidth(invalid), false, invalid);
  }
});

test('at-rules outside the reader are media and prefixed keyframes only', () => {
  const start = '/* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN */', stop = '/* EGD-DESIGN-V9-ONTOLOGY-READER-END */';
  const a = section.indexOf(start), b = section.indexOf(stop);
  assert.ok(a > 0 && b > a && a === section.lastIndexOf(start) && b === section.lastIndexOf(stop));
  const noComments = section.replace(/\/\*[\s\S]*?\*\//g, comment => ' '.repeat(comment.length));
  for (const match of noComments.matchAll(/@([\w-]+)\s*([^{;]*)/g)) {
    const name = match[1], rest = match[2].trim();
    if (name === 'container') {
      assert.ok(a < match.index && match.index < b && readerWidth(rest), `unexpected @container ${rest}`);
      continue;
    }
    assert.ok(name === 'media' || name === 'keyframes', `unexpected @${name}`);
    if (name === 'keyframes') assert.match(rest, /^egdv-/, `keyframes ${rest} must carry the egdv- prefix`);
  }
  for (const m of noComments.matchAll(/animation(?:-name)?\s*:\s*([^;]+);/g)) {
    assert.match(m[1].trim(), /^(?:none(?: !important)?|egdv-[\w-]+)$/, `animation ${m[1]}`);
  }
  for (const m of noComments.matchAll(/(--egdv?-[\w-]+)\s*:/g)) {
    assert.match(m[1], /^--egdv-/, `the look declares only its own tokens, found ${m[1]}`);
  }
});

test('no colour literal and no scheme block: the look is mixed from the approved tokens', () => {
  const noComments = section.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  assert.doesNotMatch(noComments, /prefers-color-scheme|data-egd-theme/);
});

test('shadows stay light: at most three layers on a resting card, no filter or blur on cards', () => {
  const tokens = Object.fromEntries(rules.find(r => r.selectors.length === 1 && r.selectors[0] === ':root.egd-design-virtual' && !r.media.length).declarations);
  for (const name of ['--egdv-shadow-rest', '--egdv-shadow-hover', '--egdv-shadow-lift', '--egdv-shadow-chrome']) {
    assert.equal(tokens[name].split(/,(?![^(]*\))/).length, 3, name);
  }
  for (const rule of rules) for (const [name] of rule.declarations) assert.notEqual(name, 'filter', rule.selectors[0]);
});

test('glass stays on small chrome: no backdrop blur on a card or its body', () => {
  const blurred = rules.filter(rule => rule.declarations.some(([name, value]) => /backdrop-filter$/.test(name) && value !== 'none'));
  assert.equal(blurred.length, 1);
  assert.deepEqual(blurred[0].selectors, [':root.egd-design-virtual :is(#egd-dock, #egd-preset-bag, #egd-zoom-indicator)']);
  const off = rules.filter(rule => rule.media.some(m => /prefers-contrast: more/.test(m) && /forced-colors: active/.test(m) && /prefers-reduced-transparency: reduce/.test(m))
    && rule.declarations.some(([name, value]) => name === 'backdrop-filter' && value === 'none'));
  assert.equal(off.length, 1, 'glass is turned off for more contrast, forced colours and reduced transparency');
});

test('focus marks change shape but are never removed', () => {
  for (const rule of rules) {
    for (const [name, value] of rule.declarations) {
      if (name === 'outline' || name === 'outline-width' || name === 'outline-style') assert.doesNotMatch(value, /^(?:none|0)\b/, `${rule.selectors[0]} removes an outline`);
    }
  }
  const active = rules.filter(rule => rule.selectors.includes(':root.egd-design-virtual .egd-canvas-card.egd-entity-active'));
  assert.equal(active.length, 1);
  assert.deepEqual(active[0].media, ['(prefers-contrast: no-preference)'], 'with more contrast the original solid ring stays');
  assert.match(Object.fromEntries(active[0].declarations).outline, /^calc\(1\.5px \/ var\(--egd-camera-zoom, 1\)\) solid var\(--egdv-focus-line\)$/);
  // Fields that lose their resting border still say where focus is.
  for (const selector of [':root.egd-design-virtual .egd-canvas-card .egd-card-omnibox:focus-within',
    ':root.egd-design-virtual .egd-codex-input-row:focus-within', ':root.egd-design-virtual .egd-rail-search:is(:focus-within, .egd-rail-search-open)']) {
    const rule = rules.find(r => r.selectors.includes(selector));
    assert.ok(rule, selector);
    const d = Object.fromEntries(rule.declarations);
    assert.ok(d['border-color'] && d['box-shadow'], `${selector} keeps a line and a ring`);
  }
});

test('motion is 150 to 220ms and yields to reduced motion', () => {
  const tokens = Object.fromEntries(rules.find(r => r.selectors.length === 1 && r.selectors[0] === ':root.egd-design-virtual' && !r.media.length).declarations);
  for (const name of ['--egdv-dur-fast', '--egdv-dur']) {
    const ms = Number(/^(\d+)ms$/.exec(tokens[name])?.[1]);
    assert.ok(ms >= 150 && ms <= 220, `${name} ${tokens[name]}`);
  }
  const reduced = rules.filter(rule => rule.media.includes('(prefers-reduced-motion: reduce)'));
  assert.equal(reduced.length, 1);
  assert.deepEqual(Object.fromEntries(reduced[0].declarations), { transition: 'none', animation: 'none' });
  assert.match(section, /\{ transition: none !important; animation: none !important; \}/);
  assert.ok(rules.some(rule => rule.selectors[0].startsWith(':root.egd-design-virtual[data-egd-motion="reduce"]')), "Settings '항상 줄이기' is followed too");
});

// Colours of the look, resolved against the real root tokens of each scheme.
function virtualProps(scheme) {
  const props = { ...readRootProperties(css, { scheme }) };
  for (const rule of rules) {
    const isBase = rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual' && !rule.media.length;
    if (isBase) for (const [name, value] of rule.declarations) if (name.startsWith('--')) props[name] = value;
  }
  return props;
}
const BLACK = { r: 0, g: 0, b: 0, a: 1 }, WHITE = { r: 255, g: 255, b: 255, a: 1 };

for (const scheme of ['light', 'dark']) {
  test(`text keeps 4.5:1 on the new wells and on glass over any page (${scheme})`, () => {
    const props = virtualProps(scheme);
    const color = name => { const c = resolveColor(`var(${name})`, props); assert.ok(c, `${name} resolves`); return c; };
    const paper = color('--egd-surface-elevated');
    for (const well of ['--egdv-well', '--egdv-well-hover', '--egdv-header-tint']) {
      for (const ink of ['--egd-on-surface', '--egd-on-surface-variant']) {
        const ratio = contrastRatio(color(ink), color(well), paper);
        assert.ok(ratio >= 4.5, `${scheme} ${ink} on ${well}: ${ratio.toFixed(2)}`);
      }
    }
    // Glass: words on it use the full ink; icons (non-text, 3:1) may use the quiet ink. Worst case is a black or white page behind.
    for (const behind of [BLACK, WHITE]) {
      const glass = compositeOver(color('--egdv-glass'), behind);
      const text = contrastRatio(color('--egd-on-surface'), glass);
      const icon = contrastRatio(color('--egd-on-surface-variant'), glass);
      assert.ok(text >= 4.5, `${scheme} ink on glass over ${behind.r ? 'white' : 'black'}: ${text.toFixed(2)}`);
      assert.ok(icon >= 3, `${scheme} icon on glass over ${behind.r ? 'white' : 'black'}: ${icon.toFixed(2)}`);
    }
  });
}

test('words on glass use the full ink', () => {
  const ink = selector => Object.fromEntries(rules.find(r => r.selectors.includes(selector) && !r.media.length).declarations).color;
  assert.equal(ink(':root.egd-design-virtual .egd-bag-chip'), 'var(--egd-on-surface)');
  assert.equal(ink(':root.egd-design-virtual #egd-zoom-indicator'), 'var(--egd-on-surface)');
  assert.equal(ink(':root.egd-design-virtual button.egd-bag-header.egd-bag-header-muted'), 'var(--egd-on-surface)');
});

// ---- pref toggle ----
function fakeRoot(initial = []) {
  const set = new Set(initial);
  return { set, classList: { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) } };
}
function fakePrefs(initial) {
  const store = new Map(initial === undefined ? [] : [[DESIGN_VIRTUAL_PREF, initial]]), observers = [];
  return { store, observers,
    getBoolPref(name, fallback) { const v = store.get(name); if (v === undefined) return fallback; if (typeof v !== 'boolean') throw new Error('NS_ERROR_UNEXPECTED'); return v; },
    addObserver(name, observer) { observers.push([name, observer]); },
    removeObserver(name, observer) { const i = observers.findIndex(([n, o]) => n === name && o === observer); if (i >= 0) observers.splice(i, 1); },
    set(name, value) { if (value === undefined) store.delete(name); else store.set(name, value); for (const [n, o] of [...observers]) if (n === name) o.observe(null, 'nsPref:changed', name); } };
}

// User decision 12-01 16:00: the look is the canonical default. Off only for an explicit boolean false (pref) or capability false.
test('readDesignVirtual: on unless the pref is an explicit boolean false (12-01 default on)', () => {
  assert.equal(DESIGN_VIRTUAL_PREF, 'egdesk.design.virtual');
  assert.equal(readDesignVirtual(fakePrefs()), true);
  assert.equal(readDesignVirtual(fakePrefs(false)), false);
  assert.equal(readDesignVirtual(fakePrefs(true)), true);
  assert.equal(readDesignVirtual(fakePrefs('true')), true, 'a string pref throws in getBoolPref and reads as unset (on)');
  assert.equal(readDesignVirtual(null), true);
  assert.equal(readDesignVirtual({}), true);
  assert.equal(readDesignVirtual({ getBoolPref: () => 1 }), true);
});

test('applyDesignVirtual: one class, nothing else on the root', () => {
  const root = fakeRoot(['other']);
  assert.equal(applyDesignVirtual(root, false), false);
  assert.deepEqual([...root.set], ['other'], 'off does not touch the root');
  assert.equal(applyDesignVirtual(root, true), true);
  assert.deepEqual([...root.set], ['other', DESIGN_VIRTUAL_CLASS]);
  assert.equal(applyDesignVirtual(root, true), true);
  assert.equal(applyDesignVirtual(root, 'yes'), false, 'only boolean true is on');
  assert.deepEqual([...root.set], ['other']);
  assert.equal(applyDesignVirtual(null, true), true, 'a missing root does not throw');
});

test('watchDesignVirtual: start value, live changes, stop', () => {
  const prefs = fakePrefs(), root = fakeRoot();
  let unload = null;
  const stop = watchDesignVirtual({ prefs, rootEl: root, onUnload: fn => { unload = fn; } });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true, 'default on (12-01): class present');
  assert.equal(prefs.observers.length, 1);
  assert.equal(prefs.observers[0][0], DESIGN_VIRTUAL_PREF);
  assert.equal(unload, stop, 'the host can register stop for unload');
  prefs.set(DESIGN_VIRTUAL_PREF, false);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), false, 'turning the pref off applies without a restart');
  prefs.set(DESIGN_VIRTUAL_PREF, true);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true, 'turning the pref on applies without a restart');
  prefs.observers[0][1].observe(null, 'nsPref:changed', 'egdesk.other');
  prefs.observers[0][1].observe(null, 'other-topic', DESIGN_VIRTUAL_PREF);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  prefs.set(DESIGN_VIRTUAL_PREF, false);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), false);
  prefs.set(DESIGN_VIRTUAL_PREF, undefined);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true, 'cleared pref is on (default)');
  stop(); stop();
  assert.equal(prefs.observers.length, 0);
  prefs.store.set(DESIGN_VIRTUAL_PREF, false);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true, 'after stop nothing follows (the class stays)');
});

test('watchDesignVirtual: starts on, and works without an observer service', () => {
  const root = fakeRoot();
  watchDesignVirtual({ prefs: fakePrefs(true), rootEl: root });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  const plain = fakeRoot();
  const stop = watchDesignVirtual({ prefs: { getBoolPref: () => true }, rootEl: plain });
  assert.equal(plain.set.has(DESIGN_VIRTUAL_CLASS), true);
  assert.doesNotThrow(stop);
  assert.doesNotThrow(() => watchDesignVirtual());
  const throwing = fakeRoot();
  assert.doesNotThrow(() => watchDesignVirtual({ prefs: { getBoolPref: () => true, addObserver() { throw new Error('x'); }, removeObserver() {} }, rootEl: throwing }));
  assert.equal(throwing.set.has(DESIGN_VIRTUAL_CLASS), true);
});

test('the surface only toggles the class through the module', () => {
  const uses = script.split('EGDeskDesignVirtual.sys.mjs').length - 1;
  assert.equal(uses, 1, 'imported once');
  assert.match(script, /let designVirtualWatch = null;[^\n]*\n  try \{\n    const DesignVirtual = ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskDesignVirtual\.sys\.mjs'\);\n    designVirtualWatch = DesignVirtual\.watchDesignVirtual\(\{ prefs: globalThis\.Services\?\.prefs, rootEl: document\.documentElement,/);
  assert.equal(script.split('egd-design-virtual').length - 1, 0, 'the class name lives in the module, not in the surface script');
  assert.equal(script.split('DesignVirtual.watchDesignVirtual(').length - 1, 1, 'one call');
  assert.doesNotMatch(moduleText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''), /\b(?:setTimeout|clearTimeout|fetch|window|document)\b/, 'system scope: no window globals');
});

// Round m (L187), changed 12-01 (user decision 16:00): default on; only pref false or capability false turns it off.
const l187Root = () => { const set = new Set(); return { set, classList: { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) } }; };
const l187Prefs = value => ({ getBoolPref: (_n, d) => value === undefined ? d : value });
test('12-01 neither pref nor capability: on', () => {
  const root = l187Root();
  const stop = watchDesignVirtual({ prefs: l187Prefs(undefined), rootEl: root });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  assert.equal(stop.setCapability(undefined), true);
  assert.equal(designVirtualOn(l187Prefs(undefined), undefined), true);
  assert.equal(designVirtualOn(l187Prefs(undefined), true), true);
});
test('12-01 explicit pref false: off, also against capability true', () => {
  const root = l187Root();
  const stop = watchDesignVirtual({ prefs: l187Prefs(false), rootEl: root });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), false);
  assert.equal(stop.setCapability(true), false);
  assert.equal(designVirtualOn(l187Prefs(false), undefined), false);
  assert.equal(designVirtualOn(l187Prefs(false), true), false);
});
test('12-01 capability false (EGDESK_DESIGN_VIRTUAL=off): off, also when it arrives later, on again when withdrawn', () => {
  const root = l187Root();
  const stop = watchDesignVirtual({ prefs: l187Prefs(undefined), rootEl: root });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  assert.equal(stop.setCapability(false), false);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), false);
  assert.equal(stop.setCapability(undefined), true, 'a report without the key is on again');
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  assert.equal(stop.setCapability('false'), true, 'only boolean false turns it off');
});
test('12-01 pref true: on, and a capability false does not turn it off', () => {
  const root = l187Root();
  const stop = watchDesignVirtual({ prefs: l187Prefs(true), rootEl: root });
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  stop.setCapability(false);
  assert.equal(root.set.has(DESIGN_VIRTUAL_CLASS), true);
  assert.equal(designVirtualOn(l187Prefs(true), false), true);
});
test('L187 the screen and the bridge wire the capability, default on', () => {
  const bridge = readFileSync(new URL('../helper/codex-bridge-server.mjs', import.meta.url), 'utf8');
  assert.match(bridge, /process\.env\.EGDESK_DESIGN_VIRTUAL === 'off' \? \{ designVirtual: false \} : process\.env\.EGDESK_DESIGN_VIRTUAL === 'on' \? \{ designVirtual: true \} : \{\}/);
  assert.equal((script.match(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g) || []).length, 2, 'every state read applies the capability');
  assert.match(script, /setCapability\?\.\(bridgeState\?\.capabilities\?\.designVirtual\)/);
  assert.match(readFileSync(new URL('../helper/egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_DESIGN_VIRTUAL'/);
});

// Lane n-memo2: isOn() reads what the root shows now (used for words that differ with the look). It never changes the root.
test('watchDesignVirtual: isOn follows the pref and the capability, and only reads', () => {
  const root = l187Root();
  const stop = watchDesignVirtual({ prefs: l187Prefs(undefined), rootEl: root });
  assert.equal(stop.isOn(), true, 'default on');
  stop.setCapability(false);
  assert.equal(stop.isOn(), false, 'EGDESK_DESIGN_VIRTUAL=off');
  assert.equal(root.set.size, 0, 'reading adds nothing');
  stop.setCapability(undefined);
  assert.equal(stop.isOn(), true);
  assert.equal(watchDesignVirtual({ prefs: l187Prefs(false), rootEl: l187Root() }).isOn(), false, 'pref false');
  assert.equal(watchDesignVirtual({ prefs: { getBoolPref: () => true }, rootEl: l187Root() }).isOn(), true, 'no observer service');
  assert.equal(watchDesignVirtual().isOn(), false, 'no root: nothing shows the look');
  assert.equal(watchDesignVirtual({ rootEl: { classList: { add() {}, contains() { throw new Error('x'); } } } }).isOn(), false);
});

test('round n: with the real pref service (a fallback is turned into a boolean), an unset pref does not count as explicitly on, so the capability decides', async () => {
  const mod = await import(new URL('../overlay/resources/EGDeskDesignVirtual.sys.mjs', import.meta.url));
  // what the XPCOM service does: getBoolPref(name, fallback) returns Boolean(fallback) when the pref is missing; getPrefType says 0 (missing), 32 (string), 128 (bool)
  const xpcom = value => ({ PREF_BOOL: 128, getPrefType: () => (value === undefined ? 0 : typeof value === 'boolean' ? 128 : 32),
    getBoolPref: (_n, d) => { if (value === undefined) return Boolean(d); if (typeof value !== 'boolean') throw new Error('NS_ERROR_UNEXPECTED'); return value; } });
  assert.equal(mod.designVirtualOn(xpcom(undefined), false), false, 'EGDESK_DESIGN_VIRTUAL=off turns the look off when the pref is not set');
  assert.equal(mod.designVirtualOn(xpcom(undefined), null), true, 'nothing reported: on (the default)');
  assert.equal(mod.designVirtualOn(xpcom(undefined), true), true);
  assert.equal(mod.designVirtualOn(xpcom(true), false), true, 'an explicit pref true still wins');
  assert.equal(mod.designVirtualOn(xpcom(false), true), false, 'an explicit pref false still wins');
  assert.equal(mod.designVirtualOn(xpcom('true'), false), false, 'a string pref reads as unset');
  assert.equal(mod.readDesignVirtual(xpcom(undefined)), true);
  const root = { classList: new Set(), }; root.classList.contains = root.classList.has; root.classList.remove = root.classList.delete;
  const watch = mod.watchDesignVirtual({ prefs: xpcom(undefined), rootEl: root });
  assert.equal(watch.isOn(), true);
  watch.setCapability(false);
  assert.equal(watch.isOn(), false, 'a late capability false takes the class off');
});
