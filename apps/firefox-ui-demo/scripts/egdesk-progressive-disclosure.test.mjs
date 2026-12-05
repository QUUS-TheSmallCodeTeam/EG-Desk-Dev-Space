// S11 (EGDESK_PROGRESSIVE_DISCLOSURE, default off): unit tests, surface runtime tests,
// CSS/static/rules/hygiene guards, and git-show off-path byte-identity proof comparing
// BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as PD from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '3d51642d41a2bd884847376035bc9f4c20b9e00c';
const CANDIDATE_COMMIT = '1b23e6920eafeba2bd28cce0fca550b1489962d1';

const CSS_PATH = path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css');
const JS_PATH = path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js');
const BRIDGE_PATH = path.join(APP_DIR, 'helper/codex-bridge-server.mjs');
const MODULE_PATH = path.join(APP_DIR, 'overlay/resources/EGDeskProgressiveDisclosure.sys.mjs');
const DOC_PATH = path.join(APP_DIR, 'docs/design/EGDESK_PROGRESSIVE_DISCLOSURE.md');

const cssSrc = fs.readFileSync(CSS_PATH, 'utf8').replace(/\r\n/g, '\n');
const jsSrc = fs.readFileSync(JS_PATH, 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = fs.readFileSync(BRIDGE_PATH, 'utf8').replace(/\r\n/g, '\n');
const modSrc = fs.readFileSync(MODULE_PATH, 'utf8').replace(/\r\n/g, '\n');
const docSrc = fs.readFileSync(DOC_PATH, 'utf8').replace(/\r\n/g, '\n');

function extractJsBlock(src) {
  const begin = src.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN');
  const end = src.indexOf('  // EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END');
  assert.ok(begin > 0 && end > begin, 'PROGRESSIVEDISCLOSURE JS block must exist');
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
    tabIndex: props.tabindex != null ? Number(props.tabindex) : 0,
    onclick: props.onclick || null,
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
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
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
    focus() { node._focused = true; },
    querySelectorAll(sel) {
      const parts = sel.split(',').map(s => s.trim());
      const out = [];
      const walk = cur => {
        for (const ch of cur.children) {
          const matched = parts.some(p => {
            if (p.startsWith('.')) return ch.classList.contains(p.slice(1));
            return false;
          });
          if (matched) out.push(ch);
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
    if (['id', 'class', 'title', 'onclick', 'data', 'tabindex'].includes(k) || v == null) continue;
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

function createSurfaceRuntime({ virtualOn = true, initialPref = null, initialBrowserFocus = true, cards = [] } = {}) {
  const root = makeFakeEl('html');
  const prefs = new Map(initialPref != null ? [[PD.PROGRESSIVE_DISCLOSURE_PREF, initialPref]] : []);
  const prefWrites = [];
  let lookOn = virtualOn;
  let dockMenu = null;
  let activeElement = null;

  const servicesRef = () => ({
    prefs: {
      prefHasUserValue: k => prefs.has(k),
      getStringPref: (k, fb = '') => (prefs.has(k) ? prefs.get(k) : fb),
      setStringPref: (k, v) => { prefWrites.push(['set', k, v]); prefs.set(k, v); },
      clearUserPref: k => { prefWrites.push(['clear', k]); prefs.delete(k); },
    },
  });
  const state = {
    surface: { initialBrowserFocus },
    codex: { engines: null, threads: [] },
  };
  const document = {
    documentElement: root,
    get activeElement() { return activeElement; },
    getElementById: id => (id === 'egd-dock-menu' ? dockMenu : null),
    querySelectorAll: sel => (sel === '.egd-canvas-card' ? cards : []),
  };
  const el = (tag, props = {}, ...children) => makeFakeEl(tag, props, ...children);
  const deskIcon = name => makeFakeEl('span', { class: `egd-icon-${name}` });
  const ChromeUtils = { importESModule: () => PD };
  const designVirtualWatch = { isOn: () => lookOn };
  const block = extractJsBlock(jsSrc);
  const api = new Function(
    'ChromeUtils', 'servicesRef', 'state', 'document', 'el', 'deskIcon', 'designVirtualWatch', 'TAG', 'console',
    `${block}
    return {
      PROGRESSIVE_DISCLOSURE_ROOT_CLASS,
      progressiveDisclosureEnabled,
      progressiveDisclosureOn,
      progressiveDisclosureMountDockMenu,
      progressiveDisclosureSyncDockMenu,
      progressiveDisclosureHandleDockMenuKey,
      progressiveDisclosureOnSignal,
      bridgeProgressiveDisclosureField,
    };`
  )(ChromeUtils, servicesRef, state, document, el, deskIcon, designVirtualWatch, '[test]', console);

  function buildFakeDockMenu() {
    const menu = makeFakeEl('div', { id: 'egd-dock-menu', class: 'egd-dock-menu' });
    for (const id of ['shelf', 'ide', 'ontology', 'settings']) {
      menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item', data: { id } }));
    }
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-caption' }, 'draw'));
    const tools = makeFakeEl('div', { class: 'egd-dock-menu-tools' });
    tools.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-tool', data: { id: 'pencil' } }));
    menu.appendChild(tools);
    menu.appendChild(makeFakeEl('div', { class: 'egd-dock-menu-sep' }));
    menu.appendChild(makeFakeEl('button', { class: 'egd-dock-menu-item egd-dock-menu-toggle', data: { id: 'annotations' } }));
    dockMenu = menu;
    return menu;
  }

  return {
    api, root, prefs, prefWrites, state, buildFakeDockMenu,
    setLookOn: v => { lookOn = v; },
    setActiveElement: node => { activeElement = node; },
    getDockMenu: () => dockMenu,
  };
}

// ---- A. Pure state model unit tests ----

test('S11 default state keeps all 4 advanced groups hidden and serializes to null', () => {
  const s = PD.normalizeProgressiveState(null);
  assert.equal(PD.isDefaultProgressiveState(s), true);
  assert.equal(PD.serializeProgressiveState(s), null);

  const d = PD.evaluateDisclosure(s);
  assert.deepEqual(d, {
    workspaceTools: false,
    engineControl: false,
    ontologyMap: false,
    diagnosticsDebug: false,
    expandedAll: false,
    revealedCount: 0,
    totalCount: 4,
    allRevealed: false,
  });

  // Broken or non-object JSON safely falls back to defaults
  for (const broken of [null, '', '{', '[]', '"on"', '{"deskEntered":-5}']) {
    assert.equal(PD.isDefaultProgressiveState(PD.parseProgressiveState(broken)), true);
  }
});

test('S11 natural usage milestones progressively unlock workspace, engine, ontology, and diagnostics groups', () => {
  let s = PD.normalizeProgressiveState(null);

  // Entering desk alone keeps Stage 0 calm
  s = PD.recordProgressiveSignal(s, 'desk_entered');
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, false);

  // 2 cards after desk entry unlocks workspaceTools (Terminal, IDE, Draw tools, Minimap)
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'memo' });
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, false);
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'browser' });
  assert.equal(PD.evaluateDisclosure(s).workspaceTools, true);
  assert.equal(PD.evaluateDisclosure(s).engineControl, false);

  // 3 chat turns unlock engineControl
  s = PD.recordProgressiveSignal(s, 'chat_turn', { count: 3 });
  assert.equal(PD.evaluateDisclosure(s).engineControl, true);
  assert.equal(PD.evaluateDisclosure(s).ontologyMap, false);

  // 1 memory event unlocks ontologyMap (or 5 chat turns)
  s = PD.recordProgressiveSignal(s, 'memory_event');
  assert.equal(PD.evaluateDisclosure(s).ontologyMap, true);
  assert.equal(PD.evaluateDisclosure(s).diagnosticsDebug, false);

  // Sustained usage (deskEntered >= 2, chatTurnCount >= 8, cardCreatedCount >= 4) unlocks diagnosticsDebug
  s = PD.recordProgressiveSignal(s, 'desk_entered');
  s = PD.recordProgressiveSignal(s, 'chat_turn', { count: 5 });
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'browser' });
  s = PD.recordProgressiveSignal(s, 'card_created', { kind: 'memo' });
  const final = PD.evaluateDisclosure(s);
  assert.equal(final.diagnosticsDebug, true);
  assert.equal(final.revealedCount, 4);
  assert.equal(final.allRevealed, true);
});

test('S11 direct actions and multi-engine readiness unlock their target group immediately', () => {
  const viaTerminal = PD.recordProgressiveSignal(null, 'card_created', { kind: 'terminal' });
  assert.equal(PD.evaluateDisclosure(viaTerminal).workspaceTools, true);

  const viaEngines = PD.recordProgressiveSignal(null, 'engines_synced', { readyCount: 2 });
  assert.equal(PD.evaluateDisclosure(viaEngines).engineControl, true);

  const viaOntology = PD.recordProgressiveSignal(null, 'ontology_opened');
  assert.equal(PD.evaluateDisclosure(viaOntology).ontologyMap, true);

  let viaSettings = PD.recordProgressiveSignal(null, 'card_created', { kind: 'settings' });
  assert.equal(PD.evaluateDisclosure(viaSettings).diagnosticsDebug, false);
  viaSettings = PD.recordProgressiveSignal(viaSettings, 'card_created', { kind: 'settings' });
  assert.equal(PD.evaluateDisclosure(viaSettings).diagnosticsDebug, true);
});

test('S11 escape hatch expands all 4 groups immediately and collapses back without losing milestones', () => {
  let s = PD.recordProgressiveSignal(null, 'desk_entered');
  s = PD.recordProgressiveSignal(s, 'chat_turn'); // unlocks workspaceTools only (1/4)
  let d = PD.evaluateDisclosure(s);
  assert.equal(d.revealedCount, 1);
  let view = PD.disclosureEscapeHatchView(d);
  assert.equal(view.checked, false);
  assert.equal(view.label, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeExpandLabel);
  assert.equal(view.detail, `1/4 ${PD.PROGRESSIVE_DISCLOSURE_COPY.escapeCountSuffix}`);

  // Expand all
  s = PD.recordProgressiveSignal(s, 'toggle_expanded');
  d = PD.evaluateDisclosure(s);
  assert.equal(d.allRevealed, true);
  assert.equal(d.expandedAll, true);
  view = PD.disclosureEscapeHatchView(d);
  assert.equal(view.checked, true);
  assert.equal(view.label, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeCollapseLabel);
  assert.equal(view.detail, PD.PROGRESSIVE_DISCLOSURE_COPY.escapeAllOpenDetail);

  // Collapse back: workspaceTools milestone stays unlocked
  s = PD.recordProgressiveSignal(s, 'toggle_expanded');
  d = PD.evaluateDisclosure(s);
  assert.equal(d.expandedAll, false);
  assert.equal(d.workspaceTools, true);
  assert.equal(d.diagnosticsDebug, false);
});

test('S11 passive derivation preserves returning users existing stage instead of regressing to Stage 0', () => {
  const merged = PD.mergePassiveProgressiveState(null, {
    deskVisible: true,
    cardCount: 3,
    chatTurnCount: 4,
    memoryEventCount: 1,
    readyEngineCount: 2,
    hasTerminalOrIde: false,
    hasOntologyCard: false,
  });
  const d = PD.evaluateDisclosure(merged);
  assert.equal(d.workspaceTools, true);
  assert.equal(d.engineControl, true);
  assert.equal(d.ontologyMap, true);
  assert.equal(d.diagnosticsDebug, false);
});

// ---- B. Surface runtime integration tests ----

test('S11 surface runtime: off path and look-off path leave zero class, attributes, prefs, or DOM changes', () => {
  const r = createSurfaceRuntime({ virtualOn: true });
  assert.deepEqual(r.api.bridgeProgressiveDisclosureField({ capabilities: {} }), {});
  assert.equal(r.api.progressiveDisclosureOn(), false);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(r.prefWrites.length, 0);

  const menu = r.buildFakeDockMenu();
  r.api.progressiveDisclosureMountDockMenu(menu);
  assert.equal(menu.querySelector('.egd-pd-escape-toggle'), null);

  // Capability on, but designVirtualWatch off => still inactive
  r.setLookOn(false);
  assert.deepEqual(r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true } }), { progressiveDisclosureUi: true });
  assert.equal(r.api.progressiveDisclosureOn(), false);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(r.prefWrites.length, 0);
});

test('S11 surface runtime: active path syncs root attributes, pref persistence, escape hatch, keyboard nav, and clean teardown', () => {
  const r = createSurfaceRuntime({ virtualOn: true, initialBrowserFocus: true });
  assert.deepEqual(
    r.api.bridgeProgressiveDisclosureField({ capabilities: { progressiveDisclosure: true }, engines: [], threads: [] }),
    { progressiveDisclosureUi: true }
  );
  assert.equal(r.api.progressiveDisclosureOn(), true);
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), true);
  assert.equal(r.root.getAttribute('data-egd-pd'), 'on');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-debug'), '0');
  assert.equal(r.root.getAttribute('data-egd-pd-expanded'), '0');

  // Mount Dock [새 카드] menu: escape hatch added, drawing section marked
  const menu = r.buildFakeDockMenu();
  r.api.progressiveDisclosureMountDockMenu(menu);
  const toggle = menu.querySelector('.egd-pd-escape-toggle');
  assert.ok(toggle, 'escape hatch toggle mounted inside #egd-dock-menu');
  assert.equal(toggle.getAttribute('data-testid'), 'progressive-disclosure-toggle');
  assert.equal(toggle.getAttribute('aria-checked'), 'false');
  assert.equal(menu.querySelector('.egd-dock-menu-toggle').classList.contains('egd-pd-draw-section'), true);

  // Keyboard nav skips undisclosed items (ide, ontology, draw tools, annotations toggle)
  const shelfItem = menu.children.find(c => c.dataset?.id === 'shelf');
  const settingsItem = menu.children.find(c => c.dataset?.id === 'settings');
  r.setActiveElement(shelfItem);
  let prevented = false;
  const handled = r.api.progressiveDisclosureHandleDockMenuKey(
    { key: 'ArrowDown', preventDefault: () => { prevented = true; }, stopPropagation: () => {} },
    menu
  );
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(settingsItem._focused, true, 'ArrowDown jumps from shelf directly to settings, skipping undisclosed ide & ontology');

  // Click escape hatch => all 4 groups open immediately and persist to pref
  toggle.onclick();
  assert.equal(r.root.getAttribute('data-egd-pd-expanded'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-workspace'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-engine'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-ontology'), '1');
  assert.equal(r.root.getAttribute('data-egd-pd-debug'), '1');
  assert.equal(toggle.getAttribute('aria-checked'), 'true');
  assert.ok(r.prefs.has(PD.PROGRESSIVE_DISCLOSURE_PREF), 'persisted to pref');

  // Turning capability off cleans up root class, attributes, and escape hatch DOM
  r.api.bridgeProgressiveDisclosureField({ capabilities: {} });
  assert.equal(r.root.classList.contains('egd-progressive-disclosure'), false);
  assert.equal(r.root.getAttribute('data-egd-pd'), null);
  assert.equal(menu.querySelector('.egd-pd-escape-toggle'), null);
});

// ---- C. Static, rules, CSS token, design doc, and hygiene guards ----

test('static guards: BRIDGE_COMPOSITION, capability, V9 hook scope, designVirtualWatch, copy constant, CSS tokens, doc, and hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_PROGRESSIVE_DISCLOSURE'), 'registered in BRIDGE_COMPOSITION');
  assert.match(bridgeSrc, /process\.env\.EGDESK_PROGRESSIVE_DISCLOSURE === 'on' \? \{ progressiveDisclosure: true \} : \{\}/);

  // V9 hook scope check
  const { problems } = scopeProblems(jsSrc);
  assert.deepEqual(problems, []);

  // Pinned first line of onCodexChange intact
  assert.match(jsSrc, /const onCodexChange = \(\) => \{\n\s*refreshDecisionOnTurnEnd\(\);/);

  // JS block uses designVirtualWatch?.isOn?.(), zero hardcoded Korean in code lines
  const jsBlock = extractJsBlock(jsSrc);
  assert.match(jsBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  const jsCodeOnly = jsBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(jsCodeOnly, /[가-힣]/, 'no hardcoded Korean in surface JS block; all copy lives in PROGRESSIVE_DISCLOSURE_COPY');

  // Single copy constant in pure module
  assert.match(modSrc, /export const PROGRESSIVE_DISCLOSURE_COPY = Object\.freeze\(/);
  assert.equal(Object.isFrozen(PD.PROGRESSIVE_DISCLOSURE_COPY), true);

  // CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < lookBegin, 'CSS flag block sits before virtual design');

  const cssBlock = cssSrc.slice(cssBegin, cssEnd + '/* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE */'.length);
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');

  // Strict CSS token & Do-Not rules
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no backdrop-filter');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no bounce/overshoot easing');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private tokens');
  assert.doesNotMatch(cssNoComments, /egd-design-virtual/, 'no virtual-look class reference before virtual marker');

  // Accessibility rules & reduced-motion twin
  assert.match(cssNoComments, /@media \(prefers-contrast: more\), \(forced-colors: active\)/);
  assert.match(cssNoComments, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(cssNoComments, /\[data-egd-motion="reduce"\]/);

  // Design memo covers required topics and coexistence with all 5 flags
  for (const required of [
    'EGDESK_PROGRESSIVE_DISCLOSURE',
    'EGDESK_AMBIENT_DESK_CHROME',
    'EGDESK_ONTOLOGY_HUMAN_MAP',
    'EGDESK_DESK_REVEAL_TRANSITION',
    'EGDESK_DESK_OBJECT_PHYSICS',
    'EGDESK_AGENT_ONSITE_PRESENCE',
    'workspaceTools',
    'engineControl',
    'ontologyMap',
    'diagnosticsDebug',
  ]) {
    assert.ok(docSrc.includes(required), `design memo mentions ${required}`);
  }

  // Hygiene: no em-dash or home path
  for (const text of [jsBlock, cssBlock, modSrc, docSrc]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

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
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_PROGRESSIVE_DISCLOSURE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_PROGRESSIVE_DISCLOSURE \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-PROGRESSIVEDISCLOSURE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_PROGRESSIVE_DISCLOSURE \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ S11 \(EGDESK_PROGRESSIVE_DISCLOSURE[^\n]*\n +\.\.\.\(process\.env\.EGDESK_PROGRESSIVE_DISCLOSURE === 'on' \? \{ progressiveDisclosure: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_PROGRESSIVE_DISCLOSURE',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  const stripOffTest = gitShow(CANDIDATE_COMMIT, 'scripts/egdesk-round-m-off-path.test.mjs')
    .replace("'progressiveDisclosure', ", '')
    .replace('; progressiveDisclosure (EGDESK_PROGRESSIVE_DISCLOSURE, default off, S11) too', '');
  assert.equal(stripOffTest, gitShow(BASE_COMMIT, 'scripts/egdesk-round-m-off-path.test.mjs'));
});
