// 임시 이름 (Lane D5C, 2026-12-15): wide tables and unwrapped wide blocks in a Desk card clip horizontally
// instead of breaking character-by-character behind EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP (default off).
// The names (flag, capability designDeskWideTableClip, root class egd-desk-wide-table-clip, attribute data-egd-desk-h-overflow,
// block DESKWIDETABLE, module EGDeskDeskWideTable.sys.mjs, this file) are place holders, not a feature name.
// Off proof (negative control): one marked V9 block sits right before EGD-DESIGN-VIRTUAL-END, every selector starts with
// :root.egd-design-virtual.egd-desk-wide-table-clip, nothing outside the block names that class, and off state touches
// zero DOM classes, zero attributes, and zero observers (identical to base HEAD).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as WideTableModule from '../overlay/resources/EGDeskDeskWideTable.sys.mjs';
import {
  DESK_WIDE_TABLE_BLOCK_SELECTOR,
  DESK_WIDE_TABLE_CLIP_CAPABILITY,
  DESK_WIDE_TABLE_CLIP_CLASS,
  DESK_WIDE_TABLE_CLIP_FLAG,
  DESK_WIDE_TABLE_FULLSCREEN_CLASS,
  DESK_WIDE_TABLE_OVERFLOW_ATTR,
  DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX,
  applyDeskWideTableClip,
  canvasLayerNonCameraStyleSignature,
  deskWideTableClipOn,
  deskWideTableSignature,
  evaluateDeskWideTableCanvasMutations,
  hasHorizontalOverflow,
  isDeskModeWideTableCard,
  isWideTableOverflowCandidate,
  syncDeskWideTableOverflow,
} from '../overlay/resources/EGDeskDeskWideTable.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const css = read('../overlay/CSS/eg-desk-surface.uc.css');
const script = read('../overlay/JS/eg-desk-surface.uc.js');
const bridge = read('../helper/codex-bridge-server.mjs');
const moduleText = read('../overlay/resources/EGDeskDeskWideTable.sys.mjs');

const BEGIN = '/* EGD-DESIGN-V9-DESKWIDETABLE-BEGIN */';
const END = '/* EGD-DESIGN-V9-DESKWIDETABLE-END */';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const begin = css.indexOf(BEGIN);
const end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const outside = css.slice(0, begin) + css.slice(end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = readCssRules(block);
const ROOT = ':root.egd-design-virtual.egd-desk-wide-table-clip';
const DESK_ONLY = ':not(.egd-card-fullscreen-active) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-fullscreen, .egd-side-dock-card)';

test('CSS block placement, markers, blank line, and 임시 이름 comment', () => {
  assert.ok(begin > 0 && end > begin, 'both markers, in order');
  assert.equal(css.split(BEGIN).length - 1, 1);
  assert.equal(css.split(END).length - 1, 1);
  const lookEnd = css.indexOf(LOOK_END);
  assert.ok(lookEnd > end, 'block ends before EGD-DESIGN-VIRTUAL-END');
  const tail = css.slice(end + END.length, lookEnd);
  assert.ok(tail.startsWith('\n\n'), 'blank line follows DESKWIDETABLE-END');
  assert.equal(
    tail.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(),
    '',
    'only later V9 blocks sit between DESKWIDETABLE-END and EGD-DESIGN-VIRTUAL-END',
  );
  assert.equal(css.slice(lookEnd + LOOK_END.length).trim(), '', 'nothing follows EGD-DESIGN-VIRTUAL-END');
  assert.ok(block.split('\n').some((line) => /^\/\* .*임시 이름/.test(line)), 'comment marks 임시 이름');
});

test('CSS hygiene: scoped under flag root class, --egd-* tokens only, no color literals, no outline:none, HC pair present', () => {
  assert.ok(rules.length >= 10, `expected table and overflow cue rules (${rules.length})`);
  assert.doesNotMatch(outside, /egd-desk-wide-table-clip/, 'stylesheet names flag class only inside DESKWIDETABLE block');
  assert.doesNotMatch(outside, /data-egd-desk-h-overflow/, 'stylesheet names overflow attr only inside DESKWIDETABLE block');
  assert.equal(script.split('egd-desk-wide-table-clip').length - 1, 0, 'screen script never hardcodes root class');
  assert.doesNotMatch(block, /\u2014|\/Users\//, 'no em-dash or home path');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'no raw color literals');
  assert.doesNotMatch(bare, /outline\s*:\s*(?:none|0)\b|!important|@keyframes|backdrop-filter|transition\s*:\s*all/i, 'no forbidden declarations');

  let hasContrastPair = false;
  for (const rule of rules) {
    if (rule.media.includes('(prefers-contrast: more), (forced-colors: active)')) hasContrastPair = true;
    for (const sel of rule.selectors) {
      assert.ok(sel.startsWith(ROOT), `must be scoped under flag root class: ${sel}`);
      assert.match(sel, /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/);
    }
  }
  assert.equal(hasContrastPair, true, 'includes high-contrast / forced-colors media pair');
});

test('CSS behavior: wide tables keep intact readable columns; overflow cue & existing focus-btn highlight apply only in Desk mode', () => {
  const plain = rules.filter((r) => r.media.length === 0);
  const findBySub = (sub) => plain.find((r) => r.selectors.some((s) => s.includes(sub)));

  const codexCells = findBySub('.egd-codex-table, .egd-codex-bubble-content table, .egd-codex-bubble-text table) :is(th, td)');
  assert.ok(codexCells, 'chat table cell rule');
  assert.equal(Object.fromEntries(codexCells.declarations)['overflow-wrap'], 'normal');
  assert.equal(Object.fromEntries(codexCells.declarations)['word-break'], 'keep-all');

  const matrixTable = plain.find((r) => r.selectors.some((s) => s.endsWith('.egd-widget-matrix')));
  assert.ok(matrixTable, 'widget matrix table rule');
  assert.equal(Object.fromEntries(matrixTable.declarations)['table-layout'], 'auto');

  const matrixLabel = findBySub('.egd-widget-matrix-label');
  assert.ok(matrixLabel, 'widget matrix label rule');
  assert.equal(Object.fromEntries(matrixLabel.declarations).width, 'auto');
  assert.equal(Object.fromEntries(matrixLabel.declarations)['overflow-wrap'], 'normal');

  const overflowCue = plain.find((r) => r.selectors.some((s) => s.includes('[data-egd-desk-h-overflow="1"]') && s.includes('.egd-codex-table-wrap')));
  assert.ok(overflowCue, 'Desk-only overflow cue rule');
  assert.ok(overflowCue.selectors[0].includes(DESK_ONLY), 'overflow cue excludes Focus view and Side-Dock');

  const chromeFocusBtn = plain.find((r) => r.selectors.some((s) => s.includes('.egd-card-chrome-btn-max')));
  assert.ok(chromeFocusBtn, 'existing Focus-view chrome button highlight rule');
  assert.ok(chromeFocusBtn.selectors[0].includes(':not(.egd-card-fullscreen-active)'), 'chrome button highlight excludes Focus view');
  assert.ok(chromeFocusBtn.selectors[0].includes(':not([data-fullscreen="1"])'), 'chrome button highlight excludes fullscreen card');
  assert.equal(Object.fromEntries(chromeFocusBtn.declarations).background, 'var(--egd-primary-container)');
  assert.equal(Object.fromEntries(chromeFocusBtn.declarations).color, 'var(--egd-primary)');
});

test('module: pure, system-scope, strict capability check, off negative control touches nothing', () => {
  assert.equal(DESK_WIDE_TABLE_CLIP_FLAG, 'EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP');
  assert.equal(DESK_WIDE_TABLE_CLIP_CAPABILITY, 'designDeskWideTableClip');
  assert.equal(DESK_WIDE_TABLE_CLIP_CLASS, 'egd-desk-wide-table-clip');
  assert.equal(DESK_WIDE_TABLE_FULLSCREEN_CLASS, 'egd-card-fullscreen-active');
  assert.equal(DESK_WIDE_TABLE_OVERFLOW_ATTR, 'data-egd-desk-h-overflow');
  assert.equal(DESK_WIDE_TABLE_OVERFLOW_TOLERANCE_PX, 4);
  assert.ok(DESK_WIDE_TABLE_BLOCK_SELECTOR.includes('.egd-codex-table-wrap'));
  assert.ok(DESK_WIDE_TABLE_BLOCK_SELECTOR.includes('.egd-widget-matrix-wrap'));

  for (const val of [undefined, null, false, 'on', 1, {}, 'true']) {
    assert.equal(deskWideTableClipOn(val), false);
  }
  assert.equal(deskWideTableClipOn(true), true);

  const touched = [];
  const set = new Set();
  const root = {
    classList: {
      add: (c) => { touched.push(['add', c]); set.add(c); },
      remove: (c) => { touched.push(['remove', c]); set.delete(c); },
      contains: (c) => set.has(c),
    },
  };
  for (const val of [undefined, false, null, 'on']) {
    assert.equal(applyDeskWideTableClip(root, val), false);
  }
  assert.deepEqual(touched, [], 'off on clean root writes nothing');
  assert.equal(applyDeskWideTableClip(root, true), true);
  assert.equal(applyDeskWideTableClip(root, true), false);
  assert.equal(deskWideTableSignature(root), 'true|false');
  set.add(DESK_WIDE_TABLE_FULLSCREEN_CLASS);
  assert.equal(deskWideTableSignature(root), 'true|true');
  set.delete(DESK_WIDE_TABLE_FULLSCREEN_CLASS);
  assert.equal(applyDeskWideTableClip(root, undefined), true);
  assert.equal(applyDeskWideTableClip(root, undefined), false);
  assert.deepEqual(touched, [['add', DESK_WIDE_TABLE_CLIP_CLASS], ['remove', DESK_WIDE_TABLE_CLIP_CLASS]]);
  assert.equal(applyDeskWideTableClip(null, true), false);

  assert.doesNotMatch(
    moduleText.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ''),
    /\b(?:setTimeout|clearTimeout|fetch|window|document)\b/,
    'system scope: no window/document/timer/fetch globals',
  );
});

test('module: overflow detection and syncDeskWideTableOverflow mark Desk overflowing blocks/cards/chrome and clear on Focus view or off', () => {
  assert.equal(hasHorizontalOverflow({ clientWidth: 365, scrollWidth: 1200 }), true);
  assert.equal(hasHorizontalOverflow({ clientWidth: 365, scrollWidth: 369 }), false, 'within 4px tolerance');
  assert.equal(hasHorizontalOverflow({ clientWidth: 365, scrollWidth: 370 }), true, 'above 4px tolerance');
  assert.equal(hasHorizontalOverflow({ clientWidth: 0, scrollWidth: 500 }), false, 'hidden zero-width element');

  const mkEl = ({ id = '', classes = [], attrs = {}, clientWidth = 0, scrollWidth = 0, hidden = false, blocks = [], hasTableOrPre = false } = {}) => {
    const cls = new Set(classes);
    const attrMap = new Map(Object.entries(attrs));
    let writes = 0;
    return {
      id,
      hidden,
      clientWidth,
      scrollWidth,
      classList: {
        add: (c) => cls.add(c),
        remove: (c) => cls.delete(c),
        contains: (c) => cls.has(c),
      },
      getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
      setAttribute: (k, v) => { writes += 1; attrMap.set(k, String(v)); },
      removeAttribute: (k) => { writes += 1; attrMap.delete(k); },
      querySelector: (sel) => (sel === 'table, pre' && hasTableOrPre ? {} : null),
      querySelectorAll: (sel) => (sel === DESK_WIDE_TABLE_BLOCK_SELECTOR ? blocks : []),
      get _writes() { return writes; },
    };
  };

  const root = mkEl({ classes: ['egd-design-virtual'] });
  const wideChatTable = mkEl({ classes: ['egd-codex-table-wrap'], clientWidth: 365, scrollWidth: 1280 });
  const narrowChatTable = mkEl({ classes: ['egd-codex-table-wrap'], clientWidth: 365, scrollWidth: 365 });
  const wideMatrix = mkEl({ classes: ['egd-widget-matrix-wrap'], clientWidth: 492, scrollWidth: 740 });
  const plainFileViewer = mkEl({ classes: ['egdesk-file-viewer'], clientWidth: 400, scrollWidth: 600, hasTableOrPre: false });
  const tableFileViewer = mkEl({ classes: ['egdesk-file-viewer'], clientWidth: 400, scrollWidth: 600, hasTableOrPre: true });
  const dockWideTable = mkEl({ classes: ['egd-codex-table-wrap'], clientWidth: 320, scrollWidth: 900 });

  assert.equal(isWideTableOverflowCandidate(plainFileViewer), false);
  assert.equal(isWideTableOverflowCandidate(tableFileViewer), true);
  assert.equal(isWideTableOverflowCandidate(wideChatTable), true);

  const chatCard = mkEl({ id: 'card-chat', classes: ['egd-canvas-card', 'egd-chat-card'], blocks: [wideChatTable, narrowChatTable] });
  const matrixCard = mkEl({ id: 'card-matrix', classes: ['egd-canvas-card', 'egd-widget-card'], blocks: [wideMatrix] });
  const fileCard = mkEl({ id: 'card-file', classes: ['egd-canvas-card', 'egd-file-card'], blocks: [plainFileViewer] });
  const dockCard = mkEl({ id: 'card-dock', classes: ['egd-canvas-card', 'egd-side-dock-card'], blocks: [dockWideTable] });
  const chromeChat = mkEl({ classes: ['egd-card-chrome-item'], attrs: { 'data-card-id': 'card-chat' } });
  const chromeMatrix = mkEl({ classes: ['egd-card-chrome-item'], attrs: { 'data-card-id': 'card-matrix' } });
  const chromeFile = mkEl({ classes: ['egd-card-chrome-item'], attrs: { 'data-card-id': 'card-file' } });
  const chromeDock = mkEl({ classes: ['egd-card-chrome-item'], attrs: { 'data-card-id': 'card-dock' } });

  const allNodes = [wideChatTable, narrowChatTable, wideMatrix, plainFileViewer, dockWideTable, chatCard, matrixCard, fileCard, dockCard, chromeChat, chromeMatrix, chromeFile, chromeDock];
  const doc = {
    documentElement: root,
    querySelectorAll: (sel) => {
      if (sel === `[${DESK_WIDE_TABLE_OVERFLOW_ATTR}]`) return allNodes.filter((n) => n.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR) !== null);
      if (sel === '#egd-canvas-layer > .egd-canvas-card') return [chatCard, matrixCard, fileCard, dockCard];
      if (sel === '#egd-card-chrome-layer .egd-card-chrome-item[data-card-id]') return [chromeChat, chromeMatrix, chromeFile, chromeDock];
      return [];
    },
  };

  // Off: zero writes
  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 0, overflowCards: 0 });
  assert.equal(allNodes.reduce((sum, n) => sum + n._writes, 0), 0, 'flag off writes nothing');

  // Turn ON
  root.classList.add(DESK_WIDE_TABLE_CLIP_CLASS);
  assert.equal(isDeskModeWideTableCard(root, chatCard), true);
  assert.equal(isDeskModeWideTableCard(root, dockCard), false, 'Side-Dock excluded');

  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 2, overflowCards: 2 });
  assert.equal(wideChatTable.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(narrowChatTable.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(wideMatrix.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(plainFileViewer.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(dockWideTable.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(chatCard.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(matrixCard.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(fileCard.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(dockCard.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(chromeChat.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(chromeMatrix.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');
  assert.equal(chromeFile.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);
  assert.equal(chromeDock.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null);

  // Idempotent second call: zero additional DOM writes
  const writesAfterFirst = allNodes.reduce((sum, n) => sum + n._writes, 0);
  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 2, overflowCards: 2 });
  assert.equal(allNodes.reduce((sum, n) => sum + n._writes, 0), writesAfterFirst, 'idempotent sync writes nothing when unchanged');

  // Focus view clears all Desk overflow cues
  root.classList.add(DESK_WIDE_TABLE_FULLSCREEN_CLASS);
  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 0, overflowCards: 0 });
  for (const node of allNodes) {
    assert.equal(node.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null, 'Focus view removes Desk overflow markers');
  }

  // Exit Focus view restores Desk overflow cues
  root.classList.remove(DESK_WIDE_TABLE_FULLSCREEN_CLASS);
  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 2, overflowCards: 2 });
  assert.equal(wideChatTable.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), '1');

  // Flag OFF clears all cues cleanly
  root.classList.remove(DESK_WIDE_TABLE_CLIP_CLASS);
  assert.deepEqual(syncDeskWideTableOverflow(doc), { overflowBlocks: 0, overflowCards: 0 });
  for (const node of allNodes) {
    assert.equal(node.getAttribute(DESK_WIDE_TABLE_OVERFLOW_ATTR), null, 'flag off removes Desk overflow markers');
  }
});

test('wiring: bridge capability sits behind default-off flag; screen applies on both state reads; registries updated', () => {
  const line = `...(process.env.EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP === 'on' ? { designDeskWideTableClip: true } : {}),`;
  assert.ok(bridge.includes(line), 'bridge capability spread present');
  assert.equal(bridge.split('EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP').length - 1, 2, 'comment and condition');
  const spread = (env) => new Function('process', `return { ${line.replace(/,$/, '')} };`)({ env });
  assert.deepEqual(spread({}), {}, 'unset: no key (default off)');
  assert.deepEqual(spread({ EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP: 'on' }), { designDeskWideTableClip: true });
  for (const value of ['off', '0', '1', 'true', 'ON', '', 'yes']) {
    assert.deepEqual(spread({ EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP: value }), {}, `${value}: off`);
  }

  assert.equal(script.split('...bridgeDeskWideTableClipField(bridgeState),').length - 1, 2, 'both state read sites');
  assert.equal(script.split('EGDeskDeskWideTable.sys.mjs').length - 1, 1);
  assert.ok(
    script.indexOf('let DeskWideTable = null;') > 0
      && script.indexOf('let DeskWideTable = null;') < script.indexOf('function bridgeDeskWideTableClipField'),
    'declared before bridgeDeskWideTableClipField (TDZ safe)',
  );
  assert.match(read('../helper/egdesk-real-engine-check.mjs'), /'EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP'/);
  assert.match(read('./egdesk-round-m-off-path.test.mjs'), /'designDeskWideTableClip'/);
  assert.match(read('./egdesk-design-v9-detail-polish.test.mjs'), /EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'DESKWIDETABLE'[^\]]*\]/);
});

// Slice bridgeDeskWideTableClipField block from eg-desk-surface.uc.js to verify real screen behavior in isolation.
const blockStart = script.indexOf('  let deskWideTableRootObserver = null, deskWideTableCanvasObserver = null, deskWideTableChromeObserver = null, deskWideTableRaf = 0;');
const fnStart = script.indexOf('  function bridgeDeskWideTableClipField(bridgeState) {');
const blockEnd = script.indexOf('    return {};\n  }\n', fnStart) + '    return {};\n  }\n'.length;
const blockSource = script.slice(blockStart, blockEnd);

function screenHarness({ mountLayersLate = false, source = blockSource, initialCanvasStyle = '' } = {}) {
  const classes = new Set(['egd-design-virtual']);
  const root = {
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
    },
  };
  let canvasMounted = !mountLayersLate;
  let chromeMounted = !mountLayersLate;
  let canvasStyleAttr = initialCanvasStyle;
  const canvasEl = {
    id: 'egd-canvas-layer',
    getAttribute: (name) => (name === 'style' ? (canvasStyleAttr || null) : null),
    setAttribute: (name, value) => { if (name === 'style') canvasStyleAttr = String(value); },
  };
  const chromeEl = { id: 'egd-card-chrome-layer' };
  const observers = [];
  const rafQueue = [];
  let syncCalls = 0;

  class FakeObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }

  const wrappedMod = {
    ...WideTableModule,
    syncDeskWideTableOverflow: (doc) => {
      syncCalls += 1;
      return WideTableModule.syncDeskWideTableOverflow(doc);
    },
  };

  const doc = {
    documentElement: root,
    getElementById: (id) => {
      if (id === 'egd-canvas-layer') return canvasMounted ? canvasEl : null;
      if (id === 'egd-card-chrome-layer') return chromeMounted ? chromeEl : null;
      return null;
    },
    querySelectorAll: () => [],
  };
  const win = {
    requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
  };

  const api = new Function('DeskWideTable', 'document', 'window', 'MutationObserver', `${source}\nreturn { bridgeDeskWideTableClipField };`)(
    wrappedMod,
    doc,
    win,
    FakeObserver,
  );

  return {
    api,
    classes,
    observers,
    canvasEl,
    chromeEl,
    rafQueue,
    setCanvasStyle: (s) => { canvasStyleAttr = String(s || ''); },
    mountLayers: () => { canvasMounted = true; chromeMounted = true; },
    flushRaf: () => { while (rafQueue.length) rafQueue.shift()(); },
    get syncCalls() { return syncCalls; },
  };
}

test('screen, off (negative control): unset or false touches zero classes, zero observers, zero syncs', () => {
  assert.ok(blockStart > 0 && fnStart > blockStart && blockEnd > fnStart, 'block sliced');
  const h = screenHarness();
  for (const state of [undefined, null, {}, { capabilities: {} }, { capabilities: { designDeskWideTableClip: false } }, { capabilities: { designDeskWideTableClip: 'on' } }]) {
    assert.deepEqual(h.api.bridgeDeskWideTableClipField(state), {});
  }
  assert.equal(h.classes.has(DESK_WIDE_TABLE_CLIP_CLASS), false);
  assert.equal(h.observers.length, 0);
  assert.equal(h.syncCalls, 0);
});

test('screen, on: attaches root/canvas/chrome observers (even if layers mount late), coalesces syncs, and disconnects on off', () => {
  const h = screenHarness({ mountLayersLate: true });
  h.api.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
  assert.equal(h.classes.has(DESK_WIDE_TABLE_CLIP_CLASS), true);
  assert.equal(h.observers.length, 1, 'root observer attached first when layers not yet mounted');
  assert.equal(h.syncCalls, 1);

  h.mountLayers();
  h.flushRaf();
  assert.equal(h.observers.length, 3, 'canvas and chrome observers attach automatically once layers mount');
  assert.equal(h.syncCalls, 2);

  // Triggering multiple observer callbacks coalesces into a single rAF sync
  h.observers[0].cb();
  h.observers[1].cb();
  h.observers[2].cb();
  assert.equal(h.syncCalls, 2);
  h.flushRaf();
  assert.equal(h.syncCalls, 3);

  // Repeated bridge poll with same ON capability does not duplicate observers or re-sync
  h.api.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
  assert.equal(h.observers.length, 3);
  assert.equal(h.syncCalls, 3);

  // Turning flag OFF disconnects all observers and runs cleanup sync
  h.api.bridgeDeskWideTableClipField({ capabilities: {} });
  assert.equal(h.classes.has(DESK_WIDE_TABLE_CLIP_CLASS), false);
  assert.ok(h.observers.every((o) => o.disconnected), 'all observers disconnected');
  assert.equal(h.syncCalls, 4);
});

test('module: canvasLayerNonCameraStyleSignature and evaluateDeskWideTableCanvasMutations skip camera/semantic noise and catch layout mutations', () => {
  const mkLayer = (styleText) => ({
    id: 'egd-canvas-layer',
    getAttribute: (k) => (k === 'style' ? styleText : null),
  });
  const mkNode = (classes = [], insideOverlay = false) => {
    const cls = new Set(classes);
    return {
      classList: { contains: (c) => cls.has(c) },
      closest: (sel) => (insideOverlay && sel.includes('.egd-semantic-proxy') ? {} : null),
    };
  };

  // Pure camera style properties normalize to empty signature
  assert.equal(canvasLayerNonCameraStyleSignature(mkLayer('')), '');
  assert.equal(canvasLayerNonCameraStyleSignature(mkLayer('transform: translate(-120px, 40px) scale(0.75);')), '');
  assert.equal(
    canvasLayerNonCameraStyleSignature(mkLayer('transform: translate(10px, 20px) scale(1.5); --egd-board-label-scale: 1.25;')),
    '',
  );
  // Non-camera inline properties are preserved deterministically
  assert.equal(
    canvasLayerNonCameraStyleSignature(mkLayer('transform: translate(0px, 0px) scale(1); display: none; font-size: 16px;')),
    'display:none;font-size:16px',
  );
  assert.equal(
    canvasLayerNonCameraStyleSignature(mkLayer('--egd-text-base: 15px; --egd-board-label-scale: 2;')),
    '--egd-text-base:15px',
  );

  // Pure camera pan/zoom style mutations on #egd-canvas-layer skip sync
  const layer = mkLayer('transform: translate(-300px, -120px) scale(0.5); --egd-board-label-scale: 2;');
  assert.deepEqual(
    evaluateDeskWideTableCanvasMutations(
      [{ type: 'attributes', target: layer, attributeName: 'style' }],
      layer,
      '',
    ),
    { shouldSync: false, canvasStyleSig: '' },
  );

  // Non-camera style change on #egd-canvas-layer (e.g. display: none -> cleared) MUST trigger sync both ways
  const hiddenLayer = mkLayer('transform: translate(0px, 0px) scale(1); display: none;');
  const hideRes = evaluateDeskWideTableCanvasMutations(
    [{ type: 'attributes', target: hiddenLayer, attributeName: 'style' }],
    hiddenLayer,
    '',
  );
  assert.deepEqual(hideRes, { shouldSync: true, canvasStyleSig: 'display:none' });
  const showRes = evaluateDeskWideTableCanvasMutations(
    [{ type: 'attributes', target: layer, attributeName: 'style' }],
    layer,
    hideRes.canvasStyleSig,
  );
  assert.deepEqual(showRes, { shouldSync: true, canvasStyleSig: '' });

  // Mixed batch (card resize + canvasLayer display: none) updates canvasStyleSig so subsequent display:'' still triggers sync
  const card = mkNode(['egd-canvas-card']);
  const mixedHide = evaluateDeskWideTableCanvasMutations(
    [
      { type: 'attributes', target: card, attributeName: 'style' },
      { type: 'attributes', target: hiddenLayer, attributeName: 'style' },
    ],
    hiddenLayer,
    '',
  );
  assert.deepEqual(mixedHide, { shouldSync: true, canvasStyleSig: 'display:none' });
  assert.deepEqual(
    evaluateDeskWideTableCanvasMutations(
      [{ type: 'attributes', target: layer, attributeName: 'style' }],
      layer,
      mixedHide.canvasStyleSig,
    ),
    { shouldSync: true, canvasStyleSig: '' },
  );

  // Semantic zoom overlay mutations (proxy style/hidden, proxy childList, cluster add/remove) skip sync
  const proxy = mkNode(['egd-semantic-proxy']);
  const proxyLabel = mkNode([], true);
  const cluster = mkNode(['egd-semantic-cluster']);
  assert.equal(
    evaluateDeskWideTableCanvasMutations(
      [
        { type: 'attributes', target: layer, attributeName: 'style' },
        { type: 'attributes', target: proxy, attributeName: 'style' },
        { type: 'attributes', target: proxy, attributeName: 'hidden' },
        { type: 'childList', target: proxyLabel, addedNodes: [], removedNodes: [] },
        { type: 'childList', target: layer, addedNodes: [cluster], removedNodes: [] },
      ],
      layer,
      '',
    ).shouldSync,
    false,
  );

  // Card resize, card class/hidden, canvas class/hidden, new table insertion, new card insertion, mixed camera+card, empty records all MUST sync
  const bubble = mkNode(['egd-codex-bubble-content']);
  for (const [label, recs] of [
    ['card resize', [{ type: 'attributes', target: card, attributeName: 'style' }]],
    ['card class toggle', [{ type: 'attributes', target: card, attributeName: 'class' }]],
    ['card hidden toggle', [{ type: 'attributes', target: card, attributeName: 'hidden' }]],
    ['canvas class toggle', [{ type: 'attributes', target: layer, attributeName: 'class' }]],
    ['canvas hidden toggle', [{ type: 'attributes', target: layer, attributeName: 'hidden' }]],
    ['table childList inside card', [{ type: 'childList', target: bubble, addedNodes: [mkNode(['egd-codex-table-wrap'])], removedNodes: [] }]],
    ['card added to canvasLayer', [{ type: 'childList', target: layer, addedNodes: [card], removedNodes: [] }]],
    ['mixed cluster + card on canvasLayer', [{ type: 'childList', target: layer, addedNodes: [cluster, card], removedNodes: [] }]],
    ['mixed camera transform + card resize', [
      { type: 'attributes', target: layer, attributeName: 'style' },
      { type: 'attributes', target: card, attributeName: 'style' },
    ]],
    ['fail-open empty records', []],
    ['fail-open undefined records', undefined],
  ]) {
    assert.equal(evaluateDeskWideTableCanvasMutations(recs, layer, '').shouldSync, true, `${label} must trigger sync`);
  }
});

test('screen, on: camera pan/zoom triggers 0 rescans while card resize, insertion, class/visibility, and non-camera canvas style still resync (with negative mutation control)', () => {
  const h = screenHarness();
  h.api.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
  h.flushRaf();
  const baseSyncCalls = h.syncCalls;
  const canvasObserver = h.observers.find((o) => o.target === h.canvasEl);
  assert.ok(canvasObserver, 'canvas observer attached');

  // 60 simulated pan/zoom camera frames + semantic proxy updates -> 0 rescans, 0 rAFs queued
  const proxy = { classList: { contains: (c) => c === 'egd-semantic-proxy' } };
  const cluster = { classList: { contains: (c) => c === 'egd-semantic-cluster' } };
  for (let i = 1; i <= 60; i += 1) {
    const zoom = (0.5 + (i / 60)).toFixed(3);
    h.setCanvasStyle(`transform: translate(${-i * 15}px, ${-i * 5}px) scale(${zoom}); --egd-board-label-scale: ${(1 / Number(zoom)).toFixed(3)};`);
    canvasObserver.cb([
      { type: 'attributes', target: h.canvasEl, attributeName: 'style' },
      { type: 'attributes', target: proxy, attributeName: 'style' },
      { type: 'childList', target: h.canvasEl, addedNodes: [cluster], removedNodes: [] },
    ]);
    assert.equal(h.rafQueue.length, 0, `frame ${i}: pure camera/semantic mutation must not schedule rAF`);
  }
  assert.equal(h.syncCalls, baseSyncCalls, '60 camera pan/zoom frames produce 0 wide-table syncs');

  // Card resize -> triggers sync
  const card = { classList: { contains: (c) => c === 'egd-canvas-card' } };
  canvasObserver.cb([{ type: 'attributes', target: card, attributeName: 'style' }]);
  assert.equal(h.rafQueue.length, 1);
  h.flushRaf();
  assert.equal(h.syncCalls, baseSyncCalls + 1, 'card resize triggers resync');

  // New table DOM insertion -> triggers sync
  const bubble = { classList: { contains: () => false } };
  canvasObserver.cb([{ type: 'childList', target: bubble, addedNodes: [{}], removedNodes: [] }]);
  h.flushRaf();
  assert.equal(h.syncCalls, baseSyncCalls + 2, 'DOM insertion triggers resync');

  // Card class / hidden toggle -> triggers sync
  canvasObserver.cb([{ type: 'attributes', target: card, attributeName: 'class' }]);
  h.flushRaf();
  assert.equal(h.syncCalls, baseSyncCalls + 3, 'card class change triggers resync');

  // Non-camera style change on #egd-canvas-layer (display: none -> cleared) -> triggers sync both ways
  h.setCanvasStyle('transform: translate(-900px, -300px) scale(1.5); display: none;');
  canvasObserver.cb([{ type: 'attributes', target: h.canvasEl, attributeName: 'style' }]);
  h.flushRaf();
  assert.equal(h.syncCalls, baseSyncCalls + 4, 'non-camera canvas display:none triggers resync');

  h.setCanvasStyle('transform: translate(-900px, -300px) scale(1.5);');
  canvasObserver.cb([{ type: 'attributes', target: h.canvasEl, attributeName: 'style' }]);
  h.flushRaf();
  assert.equal(h.syncCalls, baseSyncCalls + 5, 'non-camera canvas display restore triggers resync');

  // Negative mutation control: reverting the canvas mutation filter (unfixed pre-fix behavior) causes all 60 pan/zoom frames to schedule syncs
  const unfixedSource = blockSource.replace(
    /deskWideTableCanvasObserver = new MutationObserver\(\(records\) => \{[\s\S]*?deskWideTableScheduleSync\(\);\s*\}\);/,
    'deskWideTableCanvasObserver = new MutationObserver(() => { deskWideTableScheduleSync(); });',
  );
  assert.notEqual(unfixedSource, blockSource, 'negative control mutation must actually remove the filter');
  const unfixed = screenHarness({ source: unfixedSource });
  unfixed.api.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
  unfixed.flushRaf();
  const unfixedBase = unfixed.syncCalls;
  const unfixedCanvasObs = unfixed.observers.find((o) => o.target === unfixed.canvasEl);
  for (let i = 1; i <= 10; i += 1) {
    unfixed.setCanvasStyle(`transform: translate(${-i * 15}px, ${-i * 5}px) scale(1);`);
    unfixedCanvasObs.cb([{ type: 'attributes', target: unfixed.canvasEl, attributeName: 'style' }]);
    unfixed.flushRaf();
  }
  assert.equal(unfixed.syncCalls - unfixedBase, 10, 'negative control: unfixed observer rescans on every camera pan/zoom frame');
});

test('Headless Gecko proof: pan/zoom on #egd-canvas-layer triggers 0 wide-table rescans & 0 layout reads while resize/insert/visibility/Focus still update accurately', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'egdesk-wide-table-gecko-', timeoutMs: 45000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-wide-table-doc-'));
  t.after(async () => {
    await gecko.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const cssFile = path.join(tmpDir, 'eg-desk-surface.uc.css');
  const htmlFile = path.join(tmpDir, 'fixture.html');
  writeFileSync(cssFile, css, 'utf8');
  writeFileSync(htmlFile, `<!DOCTYPE html>
<html class="egd-design-virtual">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="${pathToFileURL(cssFile).href}">
<style>
  html, body { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; }
  #egd-canvas-viewport { position: relative; width: 1280px; height: 720px; overflow: hidden; }
  #egd-canvas-layer { position: absolute; left: 0; top: 0; width: 1px; height: 1px; transform-origin: 0 0; }
  #egd-card-chrome-layer { position: fixed; inset: 0; pointer-events: none; }
  .egd-canvas-card { position: absolute; box-sizing: border-box; overflow: hidden; display: flex; flex-direction: column; }
  .egd-chat-card-body { flex: 1 1 auto; min-width: 0; overflow: hidden; padding: 12px; font-size: 13px; }
  .egd-codex-bubble-content { min-width: 0; }
</style>
</head>
<body>
<div id="egd-canvas-viewport"><div id="egd-canvas-layer"></div></div>
<div id="egd-card-chrome-layer"></div>
</body>
</html>`, 'utf8');

  const modDataUrl = `data:text/javascript;base64,${Buffer.from(moduleText, 'utf8').toString('base64')}`;
  const unfixedBlockSource = blockSource.replace(
    /deskWideTableCanvasObserver = new MutationObserver\(\(records\) => \{[\s\S]*?deskWideTableScheduleSync\(\);\s*\}\);/,
    'deskWideTableCanvasObserver = new MutationObserver(() => { deskWideTableScheduleSync(); });',
  );
  assert.notEqual(unfixedBlockSource, blockSource, 'Gecko negative control removes filter');

  await gecko.setViewport(1280, 720);
  await gecko.navigate(pathToFileURL(htmlFile).href);

  const report = await gecko.call(async (cfg) => {
    const DeskWideTableRaw = await import(cfg.modDataUrl);
    const canvasLayer = document.getElementById('egd-canvas-layer');
    const chromeLayer = document.getElementById('egd-card-chrome-layer');

    const makeWideTable = () => {
      const wrap = document.createElement('div');
      wrap.className = 'egd-codex-table-wrap';
      wrap.innerHTML = `<table class="egd-codex-table"><thead><tr>${
        Array.from({ length: 8 }, (_, i) => `<th>Specification_Column_${i + 1}</th>`).join('')
      }</tr></thead><tbody><tr>${
        Array.from({ length: 8 }, (_, i) => `<td>Unbroken_Cell_Value_Token_${i + 1}_ABCDEF</td>`).join('')
      }</tr></tbody></table>`;
      return wrap;
    };

    const makeNarrowTable = () => {
      const wrap = document.createElement('div');
      wrap.className = 'egd-codex-table-wrap';
      wrap.innerHTML = '<table class="egd-codex-table"><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';
      return wrap;
    };

    const addCard = (id, widthPx, extraClass, tableEl) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = `egd-canvas-card egd-chat-card${extraClass ? ` ${extraClass}` : ''}`;
      card.style.left = '40px';
      card.style.top = '40px';
      card.style.width = `${widthPx}px`;
      card.style.height = '260px';
      const body = document.createElement('div');
      body.className = 'egd-chat-card-body';
      const bubble = document.createElement('div');
      bubble.className = 'egd-codex-bubble-content';
      bubble.appendChild(tableEl);
      body.appendChild(bubble);
      card.appendChild(body);
      const proxy = document.createElement('button');
      proxy.type = 'button';
      proxy.className = 'egd-semantic-proxy';
      proxy.hidden = true;
      card.appendChild(proxy);
      canvasLayer.appendChild(card);

      const chrome = document.createElement('div');
      chrome.className = 'egd-card-chrome-item';
      chrome.setAttribute('data-card-id', id);
      chrome.innerHTML = '<div class="egd-card-chrome-bar"><button type="button" class="egd-card-chrome-btn-max"></button></div>';
      chromeLayer.appendChild(chrome);
      return { card, bubble, wrap: tableEl, proxy, chrome };
    };

    const wideCard = addCard('card-wide', 360, '', makeWideTable());
    const narrowCard = addCard('card-narrow', 360, '', makeNarrowTable());
    const dockCard = addCard('card-dock', 360, 'egd-side-dock-card', makeWideTable());

    const waitFrames = async (n = 3) => {
      for (let i = 0; i < n; i += 1) await new Promise((r) => requestAnimationFrame(r));
    };

    let syncCalls = 0;
    let cwReads = 0;
    let swReads = 0;
    let countReads = false;

    const cwDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
    const swDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollWidth');
    Object.defineProperty(Element.prototype, 'clientWidth', {
      configurable: true,
      get() { if (countReads) cwReads += 1; return cwDesc.get.call(this); },
    });
    Object.defineProperty(Element.prototype, 'scrollWidth', {
      configurable: true,
      get() { if (countReads) swReads += 1; return swDesc.get.call(this); },
    });

    const DeskWideTable = {
      ...DeskWideTableRaw,
      syncDeskWideTableOverflow(doc, opts) {
        syncCalls += 1;
        return DeskWideTableRaw.syncDeskWideTableOverflow(doc, opts);
      },
    };

    const api = new Function('DeskWideTable', 'document', 'window', 'MutationObserver', `${cfg.blockSource}\nreturn { bridgeDeskWideTableClipField };`)(
      DeskWideTable,
      document,
      window,
      MutationObserver,
    );

    // 1. Enable flag and settle initial sync
    api.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
    await waitFrames(3);
    const attr = DeskWideTableRaw.DESK_WIDE_TABLE_OVERFLOW_ATTR;
    const initial = {
      wideWrap: wideCard.wrap.getAttribute(attr),
      wideCard: wideCard.card.getAttribute(attr),
      wideChrome: wideCard.chrome.getAttribute(attr),
      narrowCard: narrowCard.card.getAttribute(attr),
      dockCard: dockCard.card.getAttribute(attr),
    };

    // 2. Empirical zoom invariance + 30 pan/zoom frames with semantic proxy updates
    const baseCW = wideCard.wrap.clientWidth;
    const baseSW = wideCard.wrap.scrollWidth;
    const syncBeforePanZoom = syncCalls;
    countReads = true;
    let maxZoomDeltaCW = 0;
    let maxZoomDeltaSW = 0;

    for (let f = 0; f < 30; f += 1) {
      const zoom = 0.3 + (f / 29) * 1.5;
      canvasLayer.style.transform = `translate(${-f * 20}px, ${-f * 8}px) scale(${zoom.toFixed(3)})`;
      canvasLayer.style.setProperty('--egd-board-label-scale', (1 / zoom).toFixed(3));
      wideCard.proxy.hidden = zoom >= 0.76;
      wideCard.proxy.style.transform = `translate(${f}px, ${f}px)`;
      await new Promise((r) => requestAnimationFrame(r));
    }
    await waitFrames(2);
    countReads = false;
    const panZoomSyncs = syncCalls - syncBeforePanZoom;
    const panZoomCWReads = cwReads;
    const panZoomSWReads = swReads;

    // Verify clientWidth/scrollWidth invariance at extreme zooms (outside read counter)
    for (const z of [0.25, 0.5, 1.0, 2.0]) {
      canvasLayer.style.transform = `translate(-100px, -50px) scale(${z})`;
      maxZoomDeltaCW = Math.max(maxZoomDeltaCW, Math.abs(wideCard.wrap.clientWidth - baseCW));
      maxZoomDeltaSW = Math.max(maxZoomDeltaSW, Math.abs(wideCard.wrap.scrollWidth - baseSW));
    }
    canvasLayer.style.transform = 'translate(0px, 0px) scale(1)';
    await waitFrames(2);

    // 3. Card resize wider -> overflow clears; resize narrower -> overflow restores
    const syncBeforeWiden = syncCalls;
    wideCard.card.style.width = `${baseSW + 240}px`;
    await waitFrames(3);
    const afterWiden = {
      syncDelta: syncCalls - syncBeforeWiden,
      wideWrap: wideCard.wrap.getAttribute(attr),
      wideCard: wideCard.card.getAttribute(attr),
      wideChrome: wideCard.chrome.getAttribute(attr),
    };

    const syncBeforeNarrow = syncCalls;
    wideCard.card.style.width = '360px';
    await waitFrames(3);
    const afterNarrow = {
      syncDelta: syncCalls - syncBeforeNarrow,
      wideWrap: wideCard.wrap.getAttribute(attr),
      wideCard: wideCard.card.getAttribute(attr),
      wideChrome: wideCard.chrome.getAttribute(attr),
    };

    // 4. Dynamic new wide table insertion into previously narrow card
    const syncBeforeInsert = syncCalls;
    const insertedTable = makeWideTable();
    narrowCard.bubble.appendChild(insertedTable);
    await waitFrames(3);
    const afterInsert = {
      syncDelta: syncCalls - syncBeforeInsert,
      insertedWrap: insertedTable.getAttribute(attr),
      narrowCard: narrowCard.card.getAttribute(attr),
      narrowChrome: narrowCard.chrome.getAttribute(attr),
    };

    // 5. Card class toggle (.egd-card-collapsed) -> clears, then restores
    wideCard.card.classList.add('egd-card-collapsed');
    await waitFrames(3);
    const collapsedState = {
      wideCard: wideCard.card.getAttribute(attr),
      wideChrome: wideCard.chrome.getAttribute(attr),
    };
    wideCard.card.classList.remove('egd-card-collapsed');
    await waitFrames(3);
    const restoredState = {
      wideCard: wideCard.card.getAttribute(attr),
      wideChrome: wideCard.chrome.getAttribute(attr),
    };

    // 6. Focus view toggle on root -> clears all, then restores
    document.documentElement.classList.add(DeskWideTableRaw.DESK_WIDE_TABLE_FULLSCREEN_CLASS);
    await waitFrames(3);
    const focusMarkedCount = document.querySelectorAll(`[${attr}="1"]`).length;
    document.documentElement.classList.remove(DeskWideTableRaw.DESK_WIDE_TABLE_FULLSCREEN_CLASS);
    await waitFrames(3);
    const postFocusMarkedCount = document.querySelectorAll(`[${attr}="1"]`).length;

    // 7. Turn OFF -> disconnects observers, clears markers, subsequent mutations cause 0 syncs
    api.bridgeDeskWideTableClipField({ capabilities: {} });
    await waitFrames(2);
    const offMarkedCount = document.querySelectorAll(`[${attr}="1"]`).length;
    const syncAfterOff = syncCalls;
    wideCard.card.style.width = '400px';
    await waitFrames(2);
    const syncAfterOffMutation = syncCalls - syncAfterOff;

    // 8. Negative control in real Gecko: unfixed observer rescans during 10 pan/zoom frames
    let unfixedSyncs = 0;
    const unfixedMod = {
      ...DeskWideTableRaw,
      syncDeskWideTableOverflow(doc, opts) {
        unfixedSyncs += 1;
        return DeskWideTableRaw.syncDeskWideTableOverflow(doc, opts);
      },
    };
    const unfixedApi = new Function('DeskWideTable', 'document', 'window', 'MutationObserver', `${cfg.unfixedBlockSource}\nreturn { bridgeDeskWideTableClipField };`)(
      unfixedMod,
      document,
      window,
      MutationObserver,
    );
    unfixedApi.bridgeDeskWideTableClipField({ capabilities: { designDeskWideTableClip: true } });
    await waitFrames(3);
    const unfixedBase = unfixedSyncs;
    for (let f = 0; f < 10; f += 1) {
      canvasLayer.style.transform = `translate(${-f * 25}px, ${-f * 10}px) scale(${(1 + f * 0.05).toFixed(2)})`;
      await new Promise((r) => requestAnimationFrame(r));
    }
    await waitFrames(2);
    const unfixedPanZoomSyncs = unfixedSyncs - unfixedBase;
    unfixedApi.bridgeDeskWideTableClipField({ capabilities: {} });

    Object.defineProperty(Element.prototype, 'clientWidth', cwDesc);
    Object.defineProperty(Element.prototype, 'scrollWidth', swDesc);

    return {
      initial,
      panZoomSyncs,
      panZoomCWReads,
      panZoomSWReads,
      maxZoomDeltaCW,
      maxZoomDeltaSW,
      afterWiden,
      afterNarrow,
      afterInsert,
      collapsedState,
      restoredState,
      focusMarkedCount,
      postFocusMarkedCount,
      offMarkedCount,
      syncAfterOffMutation,
      unfixedPanZoomSyncs,
    };
  }, { modDataUrl, blockSource, unfixedBlockSource });

  assert.deepEqual(report.initial, {
    wideWrap: '1',
    wideCard: '1',
    wideChrome: '1',
    narrowCard: null,
    dockCard: null,
  }, 'initial ON state marks wide card + chrome only');
  assert.equal(report.panZoomSyncs, 0, '30 real Gecko pan/zoom + semantic-proxy frames trigger 0 wide-table syncs');
  assert.equal(report.panZoomCWReads, 0, '0 clientWidth reads during pan/zoom');
  assert.equal(report.panZoomSWReads, 0, '0 scrollWidth reads during pan/zoom');
  assert.equal(report.maxZoomDeltaCW, 0, 'Gecko clientWidth invariant under #egd-canvas-layer transform scale');
  assert.equal(report.maxZoomDeltaSW, 0, 'Gecko scrollWidth invariant under #egd-canvas-layer transform scale');

  assert.ok(report.afterWiden.syncDelta >= 1, 'card resize wider triggers resync');
  assert.equal(report.afterWiden.wideWrap, null);
  assert.equal(report.afterWiden.wideCard, null);
  assert.equal(report.afterWiden.wideChrome, null);

  assert.ok(report.afterNarrow.syncDelta >= 1, 'card resize narrower triggers resync');
  assert.equal(report.afterNarrow.wideWrap, '1');
  assert.equal(report.afterNarrow.wideCard, '1');
  assert.equal(report.afterNarrow.wideChrome, '1');

  assert.ok(report.afterInsert.syncDelta >= 1, 'new wide table insertion triggers resync');
  assert.equal(report.afterInsert.insertedWrap, '1');
  assert.equal(report.afterInsert.narrowCard, '1');
  assert.equal(report.afterInsert.narrowChrome, '1');

  assert.equal(report.collapsedState.wideCard, null, 'collapsed card clears overflow marker');
  assert.equal(report.collapsedState.wideChrome, null, 'collapsed card clears chrome marker');
  assert.equal(report.restoredState.wideCard, '1', 'uncollapsed card restores overflow marker');
  assert.equal(report.restoredState.wideChrome, '1', 'uncollapsed card restores chrome marker');

  assert.equal(report.focusMarkedCount, 0, 'Focus view clears all Desk overflow markers');
  assert.ok(report.postFocusMarkedCount >= 6, 'exiting Focus view restores Desk overflow markers');
  assert.equal(report.offMarkedCount, 0, 'OFF clears all markers');
  assert.equal(report.syncAfterOffMutation, 0, 'OFF disconnects observers (0 syncs on subsequent mutation)');
  assert.ok(report.unfixedPanZoomSyncs >= 5, `Gecko negative control: unfixed observer rescans during pan/zoom (got ${report.unfixedPanZoomSyncs})`);
});
