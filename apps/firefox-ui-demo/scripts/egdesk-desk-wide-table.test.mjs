// 임시 이름 (Lane D5C, 2026-12-15): wide tables and unwrapped wide blocks in a Desk card clip horizontally
// instead of breaking character-by-character behind EGDESK_DESIGN_DESK_WIDE_TABLE_CLIP (default off).
// The names (flag, capability designDeskWideTableClip, root class egd-desk-wide-table-clip, attribute data-egd-desk-h-overflow,
// block DESKWIDETABLE, module EGDeskDeskWideTable.sys.mjs, this file) are place holders, not a feature name.
// Off proof (negative control): one marked V9 block sits right before EGD-DESIGN-VIRTUAL-END, every selector starts with
// :root.egd-design-virtual.egd-desk-wide-table-clip, nothing outside the block names that class, and off state touches
// zero DOM classes, zero attributes, and zero observers (identical to base HEAD).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  deskWideTableClipOn,
  deskWideTableSignature,
  hasHorizontalOverflow,
  isDeskModeWideTableCard,
  isWideTableOverflowCandidate,
  syncDeskWideTableOverflow,
} from '../overlay/resources/EGDeskDeskWideTable.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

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

function screenHarness({ mountLayersLate = false } = {}) {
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
  const canvasEl = { id: 'egd-canvas-layer' };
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

  const api = new Function('DeskWideTable', 'document', 'window', 'MutationObserver', `${blockSource}\nreturn { bridgeDeskWideTableClipField };`)(
    wrappedMod,
    doc,
    win,
    FakeObserver,
  );

  return {
    api,
    classes,
    observers,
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
