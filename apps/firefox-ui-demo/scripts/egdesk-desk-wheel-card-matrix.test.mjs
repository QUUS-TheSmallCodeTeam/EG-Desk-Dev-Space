// Desk wheel / scrollbar matrix (round 20261215, lane D2; Q11).
//
// Pins the Desk-mode wheel and scrollbar rules for EVERY card kind, so a kind that misses the unified
// rule (the 2732dac1 chat-card miss) fails here:
//   1. Desk mode: a wheel over a card pans the canvas (ctrl zooms, meta pans); the card never scrolls
//      and its scrollbars are hidden (the right-side rail takes over).
//   2. Focus, Side-Dock and the Focus split's second pane: the card scrolls and its scrollbars are back.
//      In Focus (both panes of a Focus split) a plain wheel never pans the canvas: the pane under the pointer
//      scrolls itself, active or not.
//   3. `egdesk.deskWheelUnified = off` restores the old wheel behaviour.
// The wheel half runs the real routing code cut out of the loaded surface source against a fake DOM;
// the scrollbar half runs the real stylesheet in an isolated headless Gecko page. Card kinds are read
// from the source: a new kind has to be classified below before the suite passes again.
// 임시 이름: 이 파일과 support 파일의 이름(데스크 휠 매트릭스)·도우미 함수 이름은 모두 임시 이름이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFileSync(path.join(appDir, relative), 'utf8').replace(/\r\n/g, '\n');
const src = M.surfaceSource();
const core = M.cutWheelCore(src);
const roots = M.collectCardRoots(src);
const css = read('overlay/CSS/eg-desk-surface.uc.css');

// How each card kind takes the wheel. `router` kinds rely on the document-level router alone; the rest add
// their own listener or surface, which must follow the same rule.
const KINDS = {
  'egd-host-activity-card': 'router',
  'egd-input-evidence-card': 'router',
  'egd-result-card': 'router',
  'egd-widget-card': 'router',
  'egd-joint-window': 'router',
  'egd-visual-brief-card': 'router',
  'egd-memo-card': 'router',
  'egd-file-card': 'router',
  'egd-settings-card': 'router',
  'egd-board-missing': 'router',
  'egd-chat-card': 'own listener (routeWheelToCanvas)',
  'egd-browser-card': 'own listener (routeWheelToCanvas) + page actor lock',
  'egd-terminal-card': 'iframe frame route (routeTerminalFrameWheel)',
  'egd-ontology-card': 'stage prefilter in the router',
};

const mismatchReport = (rows) => rows.slice(0, 25).map(r => `  ${r}`).join('\n') + (rows.length > 25 ? `\n  ... +${rows.length - 25}` : '');

const observe = (consumed, calls) => (!consumed ? 'native' : calls.zoom ? 'zoom' : calls.pan ? 'pan' : 'swallowed');

test('1. every card kind in the source is classified in the wheel matrix', () => {
  const found = roots.map(r => r.rootClass).sort();
  assert.deepEqual(found, Object.keys(KINDS).sort(),
    'a card kind was added or removed: classify it in KINDS (and give it a scroller chain below) so the Desk wheel rule covers it');
});

test('2. every per-card wheel handler carries the unified Desk wheel gate, and the document router does too', () => {
  assert.ok(core.cardHandlers.length >= 2, 'Chat and Browser define their own routeWheelToCanvas');
  for (const text of core.cardHandlers) {
    assert.match(text, /deskCanvasWheelUnifiedOn/, 'per-card wheel handler consults the unified wheel pref');
    assert.match(text, /isCardInFocusOrSideDock\(card\)/, 'per-card wheel handler lets Focus/Side-Dock cards scroll');
    assert.match(text, /fullscreenPaneTakesWheel\(card\)/, 'per-card wheel handler lets a Focus pane scroll itself, active or not');
  }
  assert.match(core.router, /fullscreenPaneTakesWheel\(ev\.target\.closest\('\.egd-canvas-card'\)\)/, 'the document router leaves a Focus pane its own wheel instead of panning the stage');
  assert.match(core.allowActive, /deskCanvasWheelUnifiedOn\(\)[\s\S]*isCardInFocusOrSideDock\(activeEntity\)/, 'router gate in shouldAllowActiveEntityScroll');
  // The right-side rail takes over exactly where the native scrollbar is hidden: same pref, same Focus-surface predicate.
  assert.match(src, /createDeskCardScrollRailController\(\{[\s\S]*?isEnabled: \(\) => deskCanvasWheelUnifiedOn\(\),\s*isCardInFocusOrSideDock,/, 'rail is gated by the unified pref and the Focus-surface predicate');
  assert.match(core.browserLock.sync, /deskCanvasWheelUnifiedOn\(\) && !isCardInFocusOrSideDock\(card\)/, 'Browser page lock uses the same predicate');
  assert.match(core.browserLock.query, /deskCanvasWheelUnifiedOn\(\) && !isCardInFocusOrSideDock\(card\)/, 'Browser page scrollbar hiding uses the same predicate');
  // Any other named wheel router would need the same treatment: only the known ones may exist.
  const names = new Set([...src.matchAll(/\bconst (route\w*Wheel\w*) = /g)].map(m => m[1]));
  assert.deepEqual([...names].sort(), ['routeCanvasWheel', 'routeWheelToCanvas'],
    'a new wheel router exists: add it to this matrix (gate it with deskCanvasWheelUnifiedOn / isCardInFocusOrSideDock)');
});

test('3. the unified pref reads on unless it is off / 0 / false', () => {
  const card = M.buildCard('egd-memo-card', 'c1');
  const read = (pref) => M.makeRouter(core, { pref, state: { activeEntityId: 'c1' }, cards: [card.root] }).deskCanvasWheelUnifiedOn();
  for (const on of ['', 'on', '1', 'true', 'anything']) assert.equal(read(on), true, `pref "${on}"`);
  for (const off of ['off', '0', 'false']) assert.equal(read(off), false, `pref "${off}"`);
});

test('3b. the stored pref is a JSON string: "off" / "0" / "false" turn the unified wheel off; unset or "on" keep it on', () => {
  const card = M.buildCard('egd-memo-card', 'c1');
  const read = (rawPref) => M.makeRouter(core, { rawPref, state: { activeEntityId: 'c1' }, cards: [card.root] }).deskCanvasWheelUnifiedOn();
  assert.equal(read(null), true, 'unset reads on');
  assert.equal(read(JSON.stringify('on')), true);
  for (const off of ['off', '0', 'false']) assert.equal(read(JSON.stringify(off)), false, `stored ${JSON.stringify(off)}`);
});

test('4. isCardInFocusOrSideDock: Focus, Side-Dock and the Focus split second pane are Focus surfaces; the Desk is not', () => {
  const rows = [];
  for (const { rootClass } of roots) {
    for (const mode of M.MODES) {
      const card = M.buildCard(rootClass, 'card');
      const other = M.buildCard('egd-memo-card', 'other');
      M.classesFor(mode).forEach(c => card.root.classList.add(c));
      const r = M.makeRouter(core, { state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
      const got = r.isCardInFocusOrSideDock(card.root);
      if (got !== (mode !== 'desk')) rows.push(`${rootClass} ${mode}: isCardInFocusOrSideDock=${got}`);
      // state alone (class not yet applied) must classify the split second pane too
      if (mode === 'split-secondary') {
        card.root._classes.delete('egd-card-focus-split-secondary');
        if (!r.isCardInFocusOrSideDock(card.root)) rows.push(`${rootClass} split state without class: not a Focus surface`);
      }
    }
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
});

test('5. document router: wheel result for every card kind x mode x pref x active x modifier', () => {
  const rows = [];
  let cases = 0;
  for (const { rootClass } of roots) {
    for (const mode of M.MODES) {
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of [{}, { ctrl: true }, { meta: true }]) {
            for (const where of ['content', 'header']) {
              const card = M.buildCard(rootClass, 'card');
              const other = M.buildCard('egd-memo-card', 'other');
              M.classesFor(mode).forEach(c => card.root.classList.add(c));
              const r = M.makeRouter(core, {
                pref,
                state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) },
                cards: [card.root, other.root],
              });
              const target = where === 'content' ? card.content : card.header;
              const got = observe(r.routeCanvasWheel(M.wheelEvent(target, mods)), r.calls);
              const want = M.expectedWheel({ mode, unified: pref !== 'off', active, mods, onBody: where === 'content', ontologyStage: rootClass === 'egd-ontology-card' && where === 'content' });
              cases++;
              if (got !== want) rows.push(`${rootClass} ${mode} pref=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}: got ${got}, want ${want}`);
            }
          }
        }
      }
    }
  }
  assert.ok(cases >= roots.length * M.MODES.length * 2 * 2 * 3 * 2, 'the whole matrix ran');
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
});

test('6. an agent-leased card hands its wheel to the canvas in every mode', () => {
  const rows = [];
  for (const { rootClass } of roots) {
    for (const mode of M.MODES) {
      const card = M.buildCard(rootClass, 'card');
      const other = M.buildCard('egd-memo-card', 'other');
      card.root.dataset.egdCardLease = 'agent';
      M.classesFor(mode).forEach(c => card.root.classList.add(c));
      const r = M.makeRouter(core, { state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
      const got = observe(r.routeCanvasWheel(M.wheelEvent(card.content)), r.calls);
      const want = M.expectedWheel({ mode, unified: true, active: true, leased: true, ontologyStage: rootClass === 'egd-ontology-card' });
      if (got !== want) rows.push(`${rootClass} ${mode}: got ${got}, want ${want}`);
    }
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
});

test('7. own wheel listeners (Chat, Browser) follow the same rule as the router', () => {
  const rows = [];
  const handlers = core.cardHandlers.map(text => ({ text, kind: /xulBrowser/.test(text) ? 'egd-browser-card' : 'egd-chat-card' }));
  assert.deepEqual(handlers.map(h => h.kind).sort(), ['egd-browser-card', 'egd-chat-card']);
  for (const { text, kind } of handlers) {
    for (const mode of M.MODES) {
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of [{}, { ctrl: true }, { meta: true }]) {
            for (const where of ['body', 'header']) {
              for (const leased of kind === 'egd-browser-card' ? [false, true] : [false]) {
                const card = M.buildCard(kind, 'card');
                const other = M.buildCard('egd-memo-card', 'other');
                if (leased) card.root.dataset.egdCardLease = 'agent';
                M.classesFor(mode).forEach(c => card.root.classList.add(c));
                const { handler, calls } = M.makeCardHandler(text, {
                  core, pref, card: card.root, body: card.body, wrap: card.wrap, page: card.page,
                  state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) },
                });
                const ev = M.wheelEvent(where === 'body' ? card.content : card.header, mods);
                handler(ev);
                const got = (mods.ctrl || mods.meta) ? (calls.pan || ev.defaultPrevented ? 'consumed' : 'defer')
                  : (calls.pan && ev.defaultPrevented ? 'pan' : (!calls.pan && !ev.defaultPrevented ? 'native' : 'half'));
                const wantRaw = M.expectedWheel({ mode, unified: pref !== 'off', active, mods: {}, onBody: where === 'body', leased });
                const want = (mods.ctrl || mods.meta) ? 'defer' : wantRaw;
                if (got !== want) rows.push(`${kind} ${mode} pref=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}${leased ? ' leased' : ''}: got ${got}, want ${want}`);
              }
            }
          }
        }
      }
    }
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
});

test('8. Terminal frame wheel goes through the same router, then the same rule', () => {
  assert.match(core.terminalRoute, /routeCanvasWheel\(\{\s*target: terminalFrame/, 'frame events enter routeCanvasWheel with the iframe as target');
  assert.match(core.terminalRoute, /ctrlKey: ev\.ctrlKey, metaKey: ev\.metaKey/, 'frame events keep their modifiers');
  const init = read('overlay/resources/egdesk-terminal-init.js');
  assert.match(init, /window\.addEventListener\('wheel'/, 'the Terminal page forwards its wheel');
  const terminalSurface = read('overlay/resources/surface/EGDeskSurfaceTerminal.mjs');
  assert.match(terminalSurface, /routeTerminalFrameWheel/, 'the Terminal surface hands frame wheel to the router');
  // the iframe is just the target of the generic router rule: Desk pans, Focus / Side-Dock scroll
  const rows = [];
  for (const mode of M.MODES) {
    const card = M.buildCard('egd-terminal-card', 'card');
    const other = M.buildCard('egd-memo-card', 'other');
    M.classesFor(mode).forEach(c => card.root.classList.add(c));
    const r = M.makeRouter(core, { state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
    const got = observe(r.routeCanvasWheel(M.wheelEvent(card.content)), r.calls);
    const want = mode === 'desk' ? 'pan' : 'native';
    if (got !== want) rows.push(`terminal iframe ${mode}: got ${got}, want ${want}`);
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
});

test('9. Browser page: wheel lock and hidden scrollbar follow the Desk / Focus surface (page actor payloads)', async () => {
  const rows = [];
  for (const mode of M.MODES) {
    for (const pref of ['', 'off']) {
      const card = M.buildCard('egd-browser-card', 'card');
      const other = M.buildCard('egd-memo-card', 'other');
      card.root.classList.add('egd-browser-card');
      M.classesFor(mode).forEach(c => card.root.classList.add(c));
      card.root.isConnected = true;
      const sent = [];
      const actor = { sendAsyncMessage: (name, data) => sent.push({ name, ...data }), sendQuery: async (name, data) => { sent.push({ name, ...data }); return {}; } };
      const router = M.makeRouter(core, { pref, state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
      // D3 (all frames): the lock goes to every frame of the card page through EGDeskCardScrollFrames; record it like the actor message.
      const frames = { setBrowserWheelLock: (_browser, locked) => { sent.push({ name: 'EGDeskCardScroll:SetWheelLock', locked, via: 'all-frames' }); return { ok: true }; } };
      const env = { getCardScrollActor: () => actor, ensureCardScrollActor: () => true, ChromeUtils: { importESModule: () => frames }, deskCanvasWheelUnifiedOn: router.deskCanvasWheelUnifiedOn, isCardInFocusOrSideDock: router.isCardInFocusOrSideDock };
      const lock = M.compileInEnv('', `${core.browserLock.sync}\n${core.browserLock.query}\nreturn { syncBrowserCardWheelLock, queryBrowserCardScroll };`, env);
      lock.syncBrowserCardWheelLock(card.root);
      await lock.queryBrowserCardScroll(card.root);
      const want = pref !== 'off' && mode === 'desk';
      const lockMsg = sent.find(s => s.name === 'EGDeskCardScroll:SetWheelLock');
      const metricsMsg = sent.find(s => s.name === 'EGDeskCardScroll:Metrics');
      if (lockMsg?.locked !== want) rows.push(`${mode} pref=${pref || 'default'}: SetWheelLock.locked=${lockMsg?.locked}, want ${want}`);
      if (metricsMsg?.hideNativeScrollbar !== want) rows.push(`${mode} pref=${pref || 'default'}: Metrics.hideNativeScrollbar=${metricsMsg?.hideNativeScrollbar}, want ${want}`);
    }
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);
  // the page actor couples the wheel lock and the scrollbar sheet: both on in Desk mode, both off otherwise
  const child = read('overlay/resources/EGDeskCardScrollChild.sys.mjs');
  // D3: the lock is recorded first; the only early exit is a release on a page with neither our listener nor our sheet.
  assert.match(child, /#syncWheelLock\(locked\)\s*\{\s*const next = locked === true;\s*this\.#wheelLocked = next;\s*if \(!next && !this\.#listenerAttached && this\.#sheetDocument === null\) \{[^{}]*?return;\s*\}\s*this\.#syncHideNativeScrollbar\(next, true\);/);
  assert.match(child, /ev\.preventDefault\(\)/, 'a locked page refuses the remote wheel scroll');
  assert.match(child, /if \(ev\.ctrlKey \|\| ev\.metaKey\) return;/, 'ctrl/meta stay with the canvas zoom/pan');
});

// Everything that changes whether a card is a Desk card or a Focus/Side-Dock card must re-sync the
// Browser page's wheel lock; the page is re-created when a card moves in or out of the Side-Dock.
test('10. surface transitions re-sync the Browser page lock (Focus, Focus split, Side-Dock pin/unpin, activation)', () => {
  const body = (header) => M.cutBlock(src, header).text;
  for (const header of ['function enterCardFullscreen(card) {', 'function exitCardFullscreen(card = null, options = {}) {']) {
    assert.match(body(header), /syncAllBrowserCardWheelLocks\(\)/, `${header} re-syncs the page locks`);
  }
  for (const header of ['function enterFocusSplit(secondCard, { ratio } = {}) {', 'function exitFocusSplit({ reframe = true, restoreRect = true } = {}) {', 'function swapFocusSplit() {']) {
    assert.match(body(header), /syncAllBrowserCardWheelLocks\(\)/, `${header} re-syncs the page locks`);
  }
  assert.match(body('function setActiveEntity(entity) {'), /syncBrowserCardWheelLock\(entity\)/, 'activation re-syncs the page lock');
  const dock = M.cutBlock(src, 'onLayoutChange: (info = {}) => {').text;
  assert.match(dock, /\['pin', 'unpin'[^\]]*\]\.includes\(info\?\.reason/, 'Side-Dock pin / unpin re-sync the page locks');
  assert.match(dock, /syncAllBrowserCardWheelLocks\(\)/);
  assert.match(dock, /\[400, 1400\]/, 'the moved page is re-created: sync again after it exists');
  assert.match(dock, /setTimeout/, 'the later syncs are timed');
  assert.match(src, /function syncAllBrowserCardWheelLocks\(\) \{[\s\S]*egd-browser-card\.egd-card-fullscreen[\s\S]*egd-browser-card\.egd-side-dock-card/, 'the sweep reaches Focus and Side-Dock browser cards');
});

// The Focus split's other pane: before this, a wheel over the pane that was not active handed its wheel to the
// canvas and dragged the whole stage away (both panes slid up 276px per notch in the isolated window). The rule is
// written out here on its own, not through `expectedWheel`, so a wrong oracle cannot hide it.
test('10b. Focus: a plain wheel over a pane never pans the canvas, even over the pane that is not active', () => {
  const rows = [];
  const focusModes = ['focus', 'split-primary', 'split-secondary'];
  for (const { rootClass } of roots) {
    for (const mode of focusModes) {
      for (const active of [true, false]) {
        for (const where of ['content', 'header']) {
          if (rootClass === 'egd-ontology-card' && where === 'content') continue; // the map stage keeps its own wheel (test 5)
          const card = M.buildCard(rootClass, 'card');
          const other = M.buildCard('egd-memo-card', 'other');
          M.classesFor(mode).forEach(c => card.root.classList.add(c));
          const r = M.makeRouter(core, { state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
          const got = observe(r.routeCanvasWheel(M.wheelEvent(where === 'content' ? card.content : card.header)), r.calls);
          if (got !== 'native' || r.calls.pan) rows.push(`router ${rootClass} ${mode} ${active ? 'active' : 'inactive'} ${where}: got ${got}, canvas pans ${r.calls.pan}`);
        }
      }
    }
  }
  const handlers = core.cardHandlers.map(text => ({ text, kind: /xulBrowser/.test(text) ? 'egd-browser-card' : 'egd-chat-card' }));
  for (const { text, kind } of handlers) {
    for (const mode of focusModes) {
      for (const active of [true, false]) {
        for (const where of ['body', 'header']) {
          const card = M.buildCard(kind, 'card');
          const other = M.buildCard('egd-memo-card', 'other');
          M.classesFor(mode).forEach(c => card.root.classList.add(c));
          const { handler, calls } = M.makeCardHandler(text, {
            core, card: card.root, body: card.body, wrap: card.wrap, page: card.page,
            state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) },
          });
          const ev = M.wheelEvent(where === 'body' ? card.content : card.header);
          handler(ev);
          if (calls.pan || ev.defaultPrevented) rows.push(`own listener ${kind} ${mode} ${active ? 'active' : 'inactive'} ${where}: canvas pans ${calls.pan}, prevented ${!!ev.defaultPrevented}`);
        }
      }
    }
  }
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);

  // what stays as it was: unified wheel off, a card the Agent holds, and a pane outside the Focus split
  const kept = [];
  for (const mode of ['split-primary', 'split-secondary']) {
    const card = M.buildCard('egd-result-card', 'card');
    const other = M.buildCard('egd-memo-card', 'other');
    M.classesFor(mode).forEach(c => card.root.classList.add(c));
    const off = M.makeRouter(core, { pref: 'off', state: { activeEntityId: 'other', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
    if (observe(off.routeCanvasWheel(M.wheelEvent(card.content)), off.calls) !== 'pan') kept.push(`${mode} inactive, unified wheel off: the old canvas pan is gone`);
    card.root.dataset.egdCardLease = 'agent';
    const leased = M.makeRouter(core, { state: { activeEntityId: 'card', ...M.stateFor(mode, card.root, other.root) }, cards: [card.root, other.root] });
    if (observe(leased.routeCanvasWheel(M.wheelEvent(card.content)), leased.calls) !== 'pan') kept.push(`${mode} agent-leased: the canvas pan is gone`);
  }
  {
    const card = M.buildCard('egd-result-card', 'card');
    const dockedOnly = M.makeRouter(core, { state: { activeEntityId: 'other', cardFullscreen: { cardId: 'unrelated', mode: 'focus', split: null } }, cards: [card.root] });
    if (observe(dockedOnly.routeCanvasWheel(M.wheelEvent(card.content)), dockedOnly.calls) !== 'pan') kept.push('a card that is not in the Focus view lost its canvas pan');
  }
  assert.equal(kept.length, 0, `\n${mismatchReport(kept)}`);
});

// R3-M1: the window buttons and title bar of a card live in the screen-fixed chrome layer (#egd-card-chrome-layer), outside the
// card, bound to it by data-card-id. Before this, a plain wheel over that bar in Focus / maximized / a Focus split found no card
// and dragged the stage away from the card the camera framed. A wheel over the bar follows the rule of that card's header:
// it never pans the stage in Focus, maximized and both split panes; on the Desk it pans like the card does. The unified wheel
// off and the chrome layer off keep the old route. The bar -> card mapping is the layer module's own function, imported here.
test('10c. a wheel over a card chrome bar (screen-fixed layer outside the card) follows that card\'s header rule', () => {
  const layerSrc = read('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  assert.match(layerSrc, /item\.className = 'egd-card-chrome-item';\s*item\.dataset\.cardId = card\.id;/, 'a chrome item carries its card id');
  assert.match(layerSrc, /bar\.className = 'egd-card-chrome-bar';/, 'the bar class the fake bar uses');
  assert.match(layerSrc, /titleEl\.className = 'egd-card-chrome-title';/, 'the title class the fake bar uses');
  assert.match(layerSrc, /host\.id = CARD_CHROME_LAYER_ID;[\s\S]*?viewport\.appendChild\(host\);/, 'the layer hangs off the viewport, outside every card');
  // The Chat / Browser own listeners sit on nodes inside their card, so a chrome bar wheel never reaches them: the router alone decides.
  const receivers = [...src.matchAll(/(\w+)\.addEventListener\('wheel', routeWheelToCanvas/g)].map(m => m[1]);
  assert.deepEqual([...new Set(receivers)].sort(), ['body', 'bodyCapture', 'target'], 'own wheel listeners hang on the card body, its capture shield and the loop below');
  const loops = [...src.matchAll(/for \(const target of \[([\w, ]+)\]\) \{\n(?: {6}.*\n)*? {6}target\.addEventListener\('wheel', routeWheelToCanvas/g)].map(m => m[1].split(/,\s*/));
  assert.equal(loops.length, 2, 'Chat and Browser each attach their wheel listener in one loop');
  for (const names of loops) for (const name of names) assert.ok(['card', 'header', 'body', 'wrap', 'xulBrowser'].includes(name), `own wheel listener on ${name}: a node inside the card`);

  const modes = [...M.MODES, 'maximized'];
  const stateOf = (mode, card, other) => (mode === 'maximized' ? { cardFullscreen: { cardId: card.id, mode: 'maximized', split: null } } : M.stateFor(mode, card, other));
  const classesOf = (mode) => (mode === 'maximized' ? ['egd-card-fullscreen'] : M.classesFor(mode));
  const run = ({ rootClass = 'egd-result-card', mode, pref = '', active = true, mods = {}, where = 'title', layerOn = true, leased = false }) => {
    const card = M.buildCard(rootClass, 'card');
    const other = M.buildCard('egd-memo-card', 'other');
    if (leased) card.root.dataset.egdCardLease = 'agent';
    classesOf(mode).forEach(c => card.root.classList.add(c));
    const chrome = M.buildChromeBar('card');
    assert.equal(card.root.contains(chrome[where]), false, 'the bar is not inside its card');
    const r = M.makeRouter(core, {
      pref,
      state: { activeEntityId: active ? 'card' : 'other', ...stateOf(mode, card.root, other.root) },
      cards: [card.root, other.root],
      env: { cardChromeLayerOn: () => layerOn, cardChromeLayerModule: ChromeLayer },
    });
    const got = observe(r.routeCanvasWheel(M.wheelEvent(chrome[where], mods)), r.calls);
    return { got, pans: r.calls.pan };
  };

  // the whole matrix, against the header oracle (layer on) or the old route (layer off: no bar maps to a card)
  const rows = [];
  let cases = 0;
  for (const { rootClass } of roots) {
    for (const mode of modes) {
      const fullscreen = mode !== 'desk' && mode !== 'side-dock';
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of [{}, { ctrl: true }, { meta: true }]) {
            for (const where of ['title', 'button']) {
              for (const layerOn of [true, false]) {
                const { got } = run({ rootClass, mode, pref, active, mods, where, layerOn });
                const want = layerOn
                  ? M.expectedWheel({ mode: mode === 'maximized' ? 'focus' : mode, unified: pref !== 'off', active, mods, onBody: false })
                  : (((fullscreen && (mods.ctrl || mods.meta)) || mods.ctrl) ? 'zoom' : 'pan');
                cases++;
                if (got !== want) rows.push(`${rootClass} ${mode} pref=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} chrome-${where} layer=${layerOn ? 'on' : 'off'}: got ${got}, want ${want}`);
              }
            }
          }
        }
      }
    }
  }
  assert.equal(cases, roots.length * modes.length * 2 * 2 * 3 * 2 * 2, 'the whole chrome bar matrix ran');
  assert.equal(rows.length, 0, `\n${mismatchReport(rows)}`);

  // written out on its own (not through expectedWheel): the default settings, a plain wheel over the bar
  const explicit = [];
  for (const { rootClass } of roots) {
    for (const mode of ['focus', 'maximized', 'split-primary', 'split-secondary']) {
      for (const active of [true, false]) {
        for (const where of ['title', 'grip', 'button', 'bar']) {
          const { got, pans } = run({ rootClass, mode, active, where });
          if (got !== 'native' || pans) explicit.push(`${rootClass} ${mode} ${active ? 'active' : 'inactive'} chrome-${where}: got ${got}, stage pans ${pans} (want native, 0)`);
        }
      }
    }
    const desk = run({ rootClass, mode: 'desk' });
    if (desk.got !== 'pan' || desk.pans !== 1) explicit.push(`${rootClass} desk chrome-title: got ${desk.got} (want pan, as over the card)`);
  }
  assert.equal(explicit.length, 0, `\n${mismatchReport(explicit)}`);

  // what stays as it was: unified wheel off, chrome layer off (capability or look), a card the Agent holds, a bar of a card outside the view
  const kept = [];
  for (const mode of ['focus', 'maximized', 'split-primary', 'split-secondary']) {
    if (run({ mode, pref: 'off' }).got !== 'pan') kept.push(`${mode} unified wheel off: the old stage pan is gone`);
    if (run({ mode, layerOn: false }).got !== 'pan') kept.push(`${mode} chrome layer off: the old stage pan is gone`);
    if (run({ mode, leased: true }).got !== 'pan') kept.push(`${mode} agent-leased: the stage pan is gone`);
    if (run({ mode, mods: { ctrl: true } }).got !== 'zoom') kept.push(`${mode} ctrl: not the camera zoom`);
    if (run({ mode, mods: { meta: true } }).got !== 'zoom') kept.push(`${mode} meta: not the camera zoom`);
  }
  {
    const card = M.buildCard('egd-result-card', 'card');
    const chrome = M.buildChromeBar('card');
    const r = M.makeRouter(core, { state: { activeEntityId: 'card', cardFullscreen: { cardId: 'unrelated', mode: 'focus', split: null } }, cards: [card.root],
      env: { cardChromeLayerOn: () => true, cardChromeLayerModule: ChromeLayer } });
    if (observe(r.routeCanvasWheel(M.wheelEvent(chrome.title)), r.calls) !== 'pan') kept.push('the bar of a card that is not in the Focus view lost its stage pan');
    const orphan = M.buildChromeBar('gone');
    const r2 = M.makeRouter(core, { state: { activeEntityId: 'card', cardFullscreen: { cardId: 'card', mode: 'focus', split: null } }, cards: [card.root],
      env: { cardChromeLayerOn: () => true, cardChromeLayerModule: ChromeLayer } });
    if (observe(r2.routeCanvasWheel(M.wheelEvent(orphan.title)), r2.calls) !== 'pan') kept.push('a bar whose card is gone no longer takes the old route');
  }
  assert.equal(kept.length, 0, `\n${mismatchReport(kept)}`);
  // the source shape the rows above ran: the layer module's mapping, gated on the layer's real state (capability && look)
  assert.match(core.router, /typeof cardChromeLayerOn === 'function' && cardChromeLayerOn\(\)[\s\S]*?fullscreenPaneTakesWheel\(\(typeof cardChromeLayerModule !== 'undefined' \? cardChromeLayerModule : null\)\?\.resolveCardFromChromeTarget\?\.\(ev\.target, document\)\?\.card \|\| null\)\) return false;/,
    'the router maps a chrome bar target to its card only while the layer is really on');
});

// ---------------------------------------------------------------- scrollbars (real stylesheet, headless Gecko)

// Scrollers inside each kind, outer to inner, as seen in the live Desk (the class chain from the card body down).
const SCROLLERS = {
  'egd-file-card': { chain: [['egd-file-card-mount'], ['egdesk-file-view'], ['egdesk-file-tree-panel']] },
  'egd-chat-card': { body: ['egd-chat-card-body'], chain: [['egd-codex-chat-shell', 'egd-codex-chat-shell-canvas'], ['egd-codex-chat-main', 'egd-codex-chat-main-conversation'], ['egd-codex-conversation-pane'], ['egd-codex-messages']] },
  'egd-memo-card': { chain: [['egd-memo-body']], leaf: 'textarea', leafClass: 'egd-memo-text' },
  'egd-settings-card': { body: ['egd-card-body'], chain: [['egd-settings-shell'], ['egd-settings-content']] },
  'egd-result-card': { chain: [['egd-result-card-text']] },
  'egd-ontology-card': { chain: [['egd-ontology-stage']] },
  'egd-browser-card': { chain: [['egd-card-wrap']] },
};
const DEFAULT_ROOT = ['egd-design-virtual'];
// The flags a default profile turns on at mount (live capture of the isolated Desk).
const LIVE_ROOT = ['egd-design-virtual', 'egd-agent-onsite-presence', 'egd-ambient-desk-chrome', 'egd-zoom-content-landmarks', 'egd-progressive-disclosure',
  'egd-state-token-unification', 'egd-canvas-answer-briefing', 'egd-unified-debug-drawer', 'egd-first-run-calm-onboarding', 'egd-chat-first-composer',
  'egd-focus-view-quiet-chrome', 'egd-zoom-tile-rail-craft', 'egd-board-switcher-calm', 'egd-accent-role-discipline', 'egd-zoom-rail-card-clearance',
  'egd-perf-zoom-composite', 'egd-type-scale-integer', 'egd-desk-reveal-transition', 'egd-desk-object-physics'];

function scrollbarCases() {
  const out = [];
  for (const [variant, rootBase] of [['minimal', DEFAULT_ROOT], ['live-default', LIVE_ROOT]]) {
    for (const { rootClass } of roots) {
      const cardBase = ['egd-canvas-card', ...(rootClass === 'egd-settings-card' || rootClass === 'egd-board-missing' ? [] : ['egd-desk-window']),
        rootClass, ...(rootClass === 'egd-widget-card' ? ['egd-widget-card-compare'] : [])];
      const spec = SCROLLERS[rootClass] || { chain: [] };
      const base = { variant, kind: rootClass, body: spec.body || ['egd-card-body', 'egd-desk-window-body'], chain: spec.chain, leaf: spec.leaf || 'div', leafClass: spec.leafClass || '' };
      out.push({ ...base, mode: 'desk', rootClasses: rootBase, cardClasses: cardBase, dock: false, want: 'none' });
      out.push({ ...base, mode: 'focus', rootClasses: [...rootBase, 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-stage'],
        cardClasses: [...cardBase, 'egd-card-fullscreen', 'egd-card-focus-framed'], dock: false, want: 'visible' });
      out.push({ ...base, mode: 'split-secondary', rootClasses: [...rootBase, 'egd-card-fullscreen-active', 'egd-card-focus-active', 'egd-card-focus-stage', 'egd-card-focus-split'],
        cardClasses: [...cardBase, 'egd-card-focus-split-secondary'], dock: false, want: 'visible' });
      out.push({ ...base, mode: 'side-dock', rootClasses: [...rootBase, 'egd-side-dock-open'],
        cardClasses: [...cardBase, 'egd-side-dock-card', 'egd-side-dock-active-pane'], dock: true, want: 'visible' });
    }
  }
  return out;
}

async function computedScrollbarWidths(cases, sheetText = css) {
  return withHeadlessGecko(session => session.call(fixture, sheetText, cases), { prefix: 'desk-wheel-matrix-', timeoutMs: 60000 });
}

// Runs inside the isolated Gecko page (serialized by session.call): no closure over the module.
async function fixture(sheetText, cases) {
  const style = document.createElement('style');
  style.textContent = sheetText;
  document.head.append(style);
  const node = (tag, classes = [], attrs = {}) => {
    const n = document.createElement(tag);
    if (classes.length) n.className = classes.join(' ');
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const results = [];
  for (const c of cases) {
    document.documentElement.className = c.rootClasses.join(' ');
    document.body.innerHTML = '';
    const viewport = node('div', [], { id: 'egd-canvas-viewport' });
    const layer = node('div', [], { id: 'egd-canvas-layer' });
    viewport.append(layer);
    document.body.append(viewport);
    let host = layer;
    if (c.dock) {
      const dock = node('aside', ['egd-edge', 'egd-frosted'], { id: 'egd-side-dock' });
      const stage = node('div', ['egd-side-dock-stage']);
      dock.append(stage);
      document.body.append(dock);
      host = stage;
    }
    const card = node('div', c.cardClasses, { id: 'card-under-test' });
    host.append(card);
    const body = node('div', c.body);
    card.append(node('div', ['egd-card-header']), body);
    const scrollers = [body];
    let at = body;
    for (const classes of c.chain) {
      const n = node('div', classes);
      at.append(n);
      scrollers.push(n);
      at = n;
    }
    if (c.leaf !== 'div') { const n = node(c.leaf, c.leafClass ? [c.leafClass] : []); at.append(n); scrollers.push(n); }
    // a deep, unclassed scroller as well: the hide rule must reach any depth
    const deep = node('div'); deep.style.overflowY = 'auto'; at.append(deep); scrollers.push(deep);
    results.push({ variant: c.variant, kind: c.kind, mode: c.mode, want: c.want, widths: scrollers.map(n => getComputedStyle(n).scrollbarWidth), cardWidth: getComputedStyle(card).scrollbarWidth });
  }
  style.remove();
  return results;
}

test('11. scrollbars: hidden on the Desk, back in Focus / the Focus split second pane / Side-Dock, for every card kind (real stylesheet)', async (t) => {
  let rows;
  try {
    rows = await computedScrollbarWidths(scrollbarCases());
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
  const bad = [];
  for (const r of rows) {
    const widths = [...r.widths, r.cardWidth];
    const ok = r.want === 'none' ? widths.every(w => w === 'none') : widths.every(w => w !== 'none');
    if (!ok) bad.push(`${r.variant} ${r.kind} ${r.mode}: scrollbar-width ${JSON.stringify(widths)} (want ${r.want === 'none' ? 'all none' : 'none of them none'})`);
  }
  assert.equal(rows.length, scrollbarCases().length, 'every case measured');
  assert.equal(bad.length, 0, `\n${mismatchReport(bad)}`);
});

test('12. pref off restores the Desk scrollbars (root class bridge, runtime observer, real stylesheet, negative control)', async (t) => {
  // 12a. Surface JS pref reader toggles the root class when egdesk.deskWheelUnified is off / 0 / false,
  // and clears it when unset / "on". Run the real cut-out code against a fake documentElement.
  const fakeRoot = new M.FakeEl('html');
  let rawPrefVal = null;
  let clock = 0;
  const readPrefFn = M.compileInEnv('', `${core.readPref}\nreturn readSurfacePref;`, {
    servicesRef: () => ({ prefs: { getStringPref: (_key, fallback) => (rawPrefVal === null ? fallback : rawPrefVal) } }),
  });
  const observerBlock = M.cutBlock(src, 'function installDeskWheelUnifiedPrefObserver() {').text;
  let registeredObserver = null;
  let removedObserver = null;
  let unloadHandler = null;
  let browserSyncs = 0;
  let railSyncs = 0;
  const prefBridge = M.compileInEnv('', [
    core.unified,
    'let deskWheelUnifiedPrefObserver = null;',
    observerBlock,
    'return { deskCanvasWheelUnifiedOn, installDeskWheelUnifiedPrefObserver, DESK_WHEEL_UNIFIED_OFF_CLASS };',
  ].join('\n'), {
    document: { documentElement: fakeRoot },
    window: { addEventListener: (name, fn) => { if (name === 'unload') unloadHandler = fn; } },
    performance: { now: () => (clock += 10) }, // stays inside 1500ms cache so observer invalidation is genuinely proven
    readSurfacePref: readPrefFn,
    servicesRef: () => ({
      prefs: {
        addObserver: (key, obs) => { if (key === 'egdesk.deskWheelUnified') registeredObserver = obs; },
        removeObserver: (key, obs) => { if (key === 'egdesk.deskWheelUnified') removedObserver = obs; },
      },
    }),
    syncAllBrowserCardWheelLocks: () => { browserSyncs += 1; },
    state: { cardScrollRail: { sync: () => { railSyncs += 1; } } },
  });

  const offClass = prefBridge.DESK_WHEEL_UNIFIED_OFF_CLASS;
  assert.ok(typeof offClass === 'string' && offClass.length > 0, 'root class constant defined');
  assert.match(src, /installDeskWheelUnifiedPrefObserver\(\);/, 'boot wires the pref observer');

  // Initial state: pref unset -> unified ON, root class absent
  prefBridge.installDeskWheelUnifiedPrefObserver();
  assert.equal(prefBridge.deskCanvasWheelUnifiedOn(), true, 'default pref reads unified ON');
  assert.equal(fakeRoot.classList.contains(offClass), false, 'default pref keeps off class absent');
  assert.ok(registeredObserver, 'pref observer attached on egdesk.deskWheelUnified');

  // Runtime pref change to "off" -> immediate reflection without waiting 1500ms cache
  for (const offVal of ['off', '0', 'false']) {
    rawPrefVal = JSON.stringify(offVal);
    const prevBrowserSyncs = browserSyncs;
    const prevRailSyncs = railSyncs;
    registeredObserver.observe(null, 'nsPref:changed', 'egdesk.deskWheelUnified');
    assert.equal(prefBridge.deskCanvasWheelUnifiedOn(), false, `runtime ${JSON.stringify(offVal)} turns unified OFF immediately`);
    assert.equal(fakeRoot.classList.contains(offClass), true, `runtime ${JSON.stringify(offVal)} adds ${offClass}`);
    assert.equal(browserSyncs, prevBrowserSyncs + 1, 'runtime change re-syncs browser card wheel locks');
    assert.equal(railSyncs, prevRailSyncs + 1, 'runtime change re-syncs scroll rail');
  }

  // Runtime pref restored to unset / "on" -> class removed immediately
  for (const onVal of [null, JSON.stringify('on')]) {
    rawPrefVal = onVal;
    registeredObserver.observe(null, 'nsPref:changed', 'egdesk.deskWheelUnified');
    assert.equal(prefBridge.deskCanvasWheelUnifiedOn(), true, `runtime ${String(onVal)} restores unified ON`);
    assert.equal(fakeRoot.classList.contains(offClass), false, `runtime ${String(onVal)} removes ${offClass}`);
  }

  assert.ok(typeof unloadHandler === 'function', 'unload cleanup registered');
  unloadHandler();
  assert.equal(removedObserver, registeredObserver, 'unload detaches pref observer');

  // 12b. Headless Gecko computed scrollbar-width for every card kind with pref off vs negative controls
  const deskCasesWithOffClass = scrollbarCases()
    .filter(c => c.mode === 'desk')
    .map(c => ({ ...c, rootClasses: [...c.rootClasses, offClass], want: 'visible' }));
  const deskCasesDefault = scrollbarCases()
    .filter(c => c.mode === 'desk');
  const focusCasesWithOffClass = scrollbarCases()
    .filter(c => c.mode !== 'desk')
    .map(c => ({ ...c, rootClasses: [...c.rootClasses, offClass], want: 'visible' }));

  const sbprefRe = /\n\/\* EGD-DESIGN-V9-SBPREF-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-SBPREF-END \*\/\n/;
  assert.match(css, sbprefRe, 'EGD-DESIGN-V9-SBPREF block exists in stylesheet');
  const cssWithoutSbpref = css.replace(sbprefRe, '\n');

  let measured;
  try {
    measured = await withHeadlessGecko(async (session) => {
      const restored = await session.call(fixture, css, deskCasesWithOffClass);
      const focusStillVisible = await session.call(fixture, css, focusCasesWithOffClass);
      const negDefault = await session.call(fixture, css, deskCasesDefault);
      const negWithoutBlock = await session.call(fixture, cssWithoutSbpref, deskCasesWithOffClass);
      return { restored, focusStillVisible, negDefault, negWithoutBlock };
    }, { prefix: 'desk-wheel-sbpref-', timeoutMs: 60000 });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }

  const badRestored = [];
  for (const r of measured.restored) {
    const widths = [...r.widths, r.cardWidth];
    if (!widths.every(w => w !== 'none')) {
      badRestored.push(`${r.variant} ${r.kind} desk+offClass: scrollbar-width ${JSON.stringify(widths)} (want none of them none)`);
    }
  }
  assert.equal(measured.restored.length, deskCasesWithOffClass.length, 'every Desk pref-off case measured');
  assert.equal(badRestored.length, 0, `\n${mismatchReport(badRestored)}`);

  const badFocus = [];
  for (const r of measured.focusStillVisible) {
    const widths = [...r.widths, r.cardWidth];
    if (!widths.every(w => w !== 'none')) {
      badFocus.push(`${r.variant} ${r.kind} ${r.mode}+offClass: scrollbar-width ${JSON.stringify(widths)} (want none of them none)`);
    }
  }
  assert.equal(badFocus.length, 0, `\n${mismatchReport(badFocus)}`);

  // Negative control 1: without the off class (default pref), Desk scrollbars remain hidden
  const badNegDefault = [];
  for (const r of measured.negDefault) {
    const widths = [...r.widths, r.cardWidth];
    if (!widths.every(w => w === 'none')) {
      badNegDefault.push(`${r.variant} ${r.kind} desk-default: scrollbar-width ${JSON.stringify(widths)} (want all none)`);
    }
  }
  assert.equal(badNegDefault.length, 0, `negative control (default pref):\n${mismatchReport(badNegDefault)}`);

  // Negative control 2: stripping EGD-DESIGN-V9-SBPREF leaves Desk scrollbars hidden even with the off class
  const badNegStrip = [];
  for (const r of measured.negWithoutBlock) {
    const widths = [...r.widths, r.cardWidth];
    if (!widths.every(w => w === 'none')) {
      badNegStrip.push(`${r.variant} ${r.kind} desk+offClass without SBPREF: scrollbar-width ${JSON.stringify(widths)} (want all none)`);
    }
  }
  assert.equal(badNegStrip.length, 0, `negative control (SBPREF block stripped):\n${mismatchReport(badNegStrip)}`);
});

// Lane SIDEDOCKWHEEL (임시 이름: egdesk.sideDockWheel, 기본 꺼짐):
// 플래그가 꺼져 있을 때는 위 1~12 행이 고정한 기존 계약 그대로다.
// 플래그가 켜져 있을 때만 사이드 독의 비활성 카드(본문·머리줄·크롬 바·스택 머리줄) 위 일반 휠이
// 캔버스를 팬하지 않고 그 카드를 스크롤(또는 스크롤할 곳 없으면 정지)하게 된다.
test('13. side-dock inactive wheel flag (egdesk.sideDockWheel, default off): when on, plain wheel over Side-Dock card body/header/chrome bar/stack head stays on the card without panning', async () => {
  // 13a. Pref parsing (default off; JSON and raw string values) + runtime observer + boot wiring.
  const card0 = M.buildCard('egd-memo-card', 'c1');
  const readParsed = (sideDockWheelPref) => M.makeRouter(core, { sideDockWheelPref, state: { activeEntityId: 'c1' }, cards: [card0.root] }).sideDockInactiveWheelOn();
  const readRaw = (rawSideDockWheelPref) => M.makeRouter(core, { rawSideDockWheelPref, state: { activeEntityId: 'c1' }, cards: [card0.root] }).sideDockInactiveWheelOn();
  for (const off of ['', null, undefined, 'off', '0', 'false', false, 'anything']) {
    assert.equal(readParsed(off), false, `parsed pref ${JSON.stringify(off)} must stay off`);
  }
  for (const on of ['on', 'ON', '1', 'true', true]) {
    assert.equal(readParsed(on), true, `parsed pref ${JSON.stringify(on)} must turn on`);
  }
  assert.equal(readRaw(null), false, 'unset pref defaults to off');
  for (const off of [JSON.stringify('off'), JSON.stringify('0'), JSON.stringify('false'), JSON.stringify(false), 'off', '0', 'false', 'corrupt']) {
    assert.equal(readRaw(off), false, `raw pref ${JSON.stringify(off)} must stay off`);
  }
  for (const on of [JSON.stringify('on'), JSON.stringify('1'), JSON.stringify('true'), JSON.stringify(true), 'on', '1', 'true']) {
    assert.equal(readRaw(on), true, `raw pref ${JSON.stringify(on)} must turn on`);
  }

  // Runtime pref observer invalidates 1500ms cache immediately and detaches on unload.
  let rawSdVal = null;
  let clock = 0;
  let registeredObs = null;
  let removedObs = null;
  let unloadFn = null;
  const readPrefFn = M.compileInEnv('', `${core.readPref}\nreturn readSurfacePref;`, {
    servicesRef: () => ({ prefs: { getStringPref: (_k, fb) => (rawSdVal === null ? fb : rawSdVal) } }),
  });
  const obsBridge = M.compileInEnv('', [
    core.sideDockWheel,
    'let sideDockWheelPrefObserver = null;',
    core.sideDockObserver,
    'return { sideDockInactiveWheelOn, installSideDockWheelPrefObserver };',
  ].join('\n'), {
    performance: { now: () => (clock += 10) },
    readSurfacePref: readPrefFn,
    window: { addEventListener: (name, fn) => { if (name === 'unload') unloadFn = fn; } },
    servicesRef: () => ({
      prefs: {
        getStringPref: (_k, fb) => (rawSdVal === null ? fb : rawSdVal),
        addObserver: (key, obs) => { if (key === 'egdesk.sideDockWheel') registeredObs = obs; },
        removeObserver: (key, obs) => { if (key === 'egdesk.sideDockWheel') removedObs = obs; },
      },
    }),
  });
  assert.match(src, /installSideDockWheelPrefObserver\(\);/, 'boot wires the side-dock wheel pref observer');
  obsBridge.installSideDockWheelPrefObserver();
  assert.equal(obsBridge.sideDockInactiveWheelOn(), false, 'default off on boot');
  assert.ok(registeredObs, 'pref observer attached on egdesk.sideDockWheel');
  rawSdVal = JSON.stringify('on');
  registeredObs.observe(null, 'nsPref:changed', 'egdesk.sideDockWheel');
  assert.equal(obsBridge.sideDockInactiveWheelOn(), true, 'runtime change to "on" reflects immediately inside cache window');
  rawSdVal = 'off';
  registeredObs.observe(null, 'nsPref:changed', 'egdesk.sideDockWheel');
  assert.equal(obsBridge.sideDockInactiveWheelOn(), false, 'runtime change to "off" reflects immediately');
  assert.ok(typeof unloadFn === 'function', 'unload cleanup registered');
  unloadFn();
  assert.equal(removedObs, registeredObs, 'unload detaches side-dock wheel pref observer');

  // 13b. Document router matrix with egdesk.sideDockWheel="on": every card kind x (desk, side-dock) x unified x active x mods x target.
  const routerRows = [];
  let routerCases = 0;
  for (const { rootClass } of roots) {
    for (const mode of ['desk', 'side-dock']) {
      for (const pref of ['', 'off']) {
        for (const active of [true, false]) {
          for (const mods of [{}, { ctrl: true }, { meta: true }]) {
            for (const where of ['content', 'header', 'chrome-title', 'chrome-button', 'stack-head']) {
              if (where === 'stack-head' && mode !== 'side-dock') continue;
              const card = M.buildCard(rootClass, 'card');
              const other = M.buildCard('egd-memo-card', 'other');
              M.classesFor(mode).forEach(c => card.root.classList.add(c));
              let target;
              let extraEnv = {};
              if (where === 'content') {
                target = card.content;
              } else if (where === 'header') {
                target = card.header;
              } else if (where === 'chrome-title' || where === 'chrome-button') {
                const chrome = M.buildChromeBar('card');
                target = where === 'chrome-title' ? chrome.title : chrome.button;
                extraEnv = { cardChromeLayerOn: () => true, cardChromeLayerModule: ChromeLayer };
              } else {
                const stack = M.buildSideDockStackItem(card.root);
                target = stack.title;
              }
              const r = M.makeRouter(core, {
                pref,
                sideDockWheelPref: 'on',
                state: { activeEntityId: active ? 'card' : 'other', ...M.stateFor(mode, card.root, other.root) },
                cards: [card.root, other.root],
                env: extraEnv,
              });
              const got = observe(r.routeCanvasWheel(M.wheelEvent(target, mods)), r.calls);
              const want = M.expectedWheel({
                mode,
                unified: pref !== 'off',
                active,
                mods,
                onBody: where === 'content',
                ontologyStage: rootClass === 'egd-ontology-card' && where === 'content',
                sideDockWheel: true,
              });
              routerCases++;
              if (got !== want) {
                routerRows.push(`${rootClass} ${mode} unified=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}: got ${got}, want ${want}`);
              }
            }
          }
        }
      }
    }
  }
  assert.ok(routerCases >= roots.length * (4 + 5) * 2 * 2 * 3, 'full side-dock flag-on router matrix ran');
  assert.equal(routerRows.length, 0, `\n${mismatchReport(routerRows)}`);

  // 13c. Explicit non-oracle checks (flag ON vs OFF, dataset.sideDockPinned, agent-leased, chrome layer off, unified off).
  const explicit = [];
  for (const { rootClass } of roots) {
    for (const where of ['content', 'header', 'chrome-title', 'stack-head']) {
      if (rootClass === 'egd-ontology-card' && where === 'content') continue;
      for (const sdOn of [false, true]) {
        const card = M.buildCard(rootClass, 'card');
        const other = M.buildCard('egd-memo-card', 'other');
        card.root.classList.add('egd-side-dock-card');
        const chrome = M.buildChromeBar('card');
        const stack = M.buildSideDockStackItem(card.root);
        const target = where === 'content' ? card.content : where === 'header' ? card.header : where === 'chrome-title' ? chrome.title : stack.head;
        const r = M.makeRouter(core, {
          sideDockWheelPref: sdOn ? 'on' : '',
          state: { activeEntityId: 'other', cardFullscreen: null },
          cards: [card.root, other.root],
          env: { cardChromeLayerOn: () => true, cardChromeLayerModule: ChromeLayer },
        });
        const got = observe(r.routeCanvasWheel(M.wheelEvent(target)), r.calls);
        const want = sdOn ? 'native' : 'pan';
        if (got !== want || (sdOn ? r.calls.pan !== 0 : r.calls.pan !== 1)) {
          explicit.push(`${rootClass} side-dock inactive ${where} flag=${sdOn ? 'on' : 'off'}: got ${got} (pan=${r.calls.pan}), want ${want}`);
        }
      }
    }
  }
  // Agent-leased, unified off, chrome layer off, dataset.sideDockPinned without class, and Desk card with flag on.
  {
    const leased = M.buildCard('egd-result-card', 'card');
    leased.root.classList.add('egd-side-dock-card');
    leased.root.dataset.egdCardLease = 'agent';
    const stack = M.buildSideDockStackItem(leased.root);
    const r = M.makeRouter(core, { sideDockWheelPref: 'on', state: { activeEntityId: 'other', cardFullscreen: null }, cards: [leased.root] });
    if (observe(r.routeCanvasWheel(M.wheelEvent(leased.content)), r.calls) !== 'pan') explicit.push('leased side-dock body must still pan');
    if (observe(r.routeCanvasWheel(M.wheelEvent(stack.head)), r.calls) !== 'pan') explicit.push('leased side-dock stack-head must still pan');

    const chromeOffCard = M.buildCard('egd-result-card', 'card');
    chromeOffCard.root.classList.add('egd-side-dock-card');
    const chrome = M.buildChromeBar('card');
    const rOff = M.makeRouter(core, {
      sideDockWheelPref: 'on',
      state: { activeEntityId: 'other', cardFullscreen: null },
      cards: [chromeOffCard.root],
      env: { cardChromeLayerOn: () => false, cardChromeLayerModule: ChromeLayer },
    });
    if (observe(rOff.routeCanvasWheel(M.wheelEvent(chrome.title)), rOff.calls) !== 'pan') explicit.push('chrome bar with chrome layer off must still pan');

    const pinnedByData = M.buildCard('egd-memo-card', 'card');
    pinnedByData.root.dataset.sideDockPinned = 'true';
    const rPin = M.makeRouter(core, { sideDockWheelPref: 'on', state: { activeEntityId: 'other', cardFullscreen: null }, cards: [pinnedByData.root] });
    if (observe(rPin.routeCanvasWheel(M.wheelEvent(pinnedByData.content)), rPin.calls) !== 'native') explicit.push('dataset.sideDockPinned="true" card must scroll when flag on');

    const deskCard = M.buildCard('egd-memo-card', 'desk1');
    const rDesk = M.makeRouter(core, { sideDockWheelPref: 'on', state: { activeEntityId: 'desk1', cardFullscreen: null }, cards: [deskCard.root] });
    if (observe(rDesk.routeCanvasWheel(M.wheelEvent(deskCard.content)), rDesk.calls) !== 'pan') explicit.push('Desk card must still pan when sideDockWheel flag is on');
  }
  assert.equal(explicit.length, 0, `\n${mismatchReport(explicit)}`);

  // 13d. Own wheel listeners (Chat, Browser) with egdesk.sideDockWheel="on".
  const ownRows = [];
  const handlers = core.cardHandlers.map(text => ({ text, kind: /xulBrowser/.test(text) ? 'egd-browser-card' : 'egd-chat-card' }));
  for (const { text, kind } of handlers) {
    for (const pref of ['', 'off']) {
      for (const active of [true, false]) {
        for (const mods of [{}, { ctrl: true }, { meta: true }]) {
          for (const where of ['body', 'header']) {
            for (const leased of kind === 'egd-browser-card' ? [false, true] : [false]) {
              const card = M.buildCard(kind, 'card');
              card.root.classList.add('egd-side-dock-card');
              if (leased) card.root.dataset.egdCardLease = 'agent';
              const { handler, calls } = M.makeCardHandler(text, {
                core, pref, sideDockWheelPref: 'on', card: card.root, body: card.body, wrap: card.wrap, page: card.page,
                state: { activeEntityId: active ? 'card' : 'other', cardFullscreen: null },
              });
              const ev = M.wheelEvent(where === 'body' ? card.content : card.header, mods);
              handler(ev);
              const got = (mods.ctrl || mods.meta) ? (calls.pan || ev.defaultPrevented ? 'consumed' : 'defer')
                : (calls.pan && ev.defaultPrevented ? 'pan' : (!calls.pan && !ev.defaultPrevented ? 'native' : 'half'));
              const wantRaw = M.expectedWheel({ mode: 'side-dock', unified: pref !== 'off', active, mods: {}, onBody: where === 'body', leased, sideDockWheel: true });
              const want = (mods.ctrl || mods.meta) ? 'defer' : wantRaw;
              if (got !== want) ownRows.push(`${kind} side-dock unified=${pref || 'default'} ${active ? 'active' : 'inactive'} ${Object.keys(mods)[0] || 'plain'} ${where}${leased ? ' leased' : ''}: got ${got}, want ${want}`);
            }
          }
        }
      }
    }
  }
  assert.equal(ownRows.length, 0, `\n${mismatchReport(ownRows)}`);

  // 13e. Browser card capture shield (.egd-card-body-capture) on an inactive Side-Dock Browser card:
  // flag OFF pans canvas; flag ON drives browser scroll without panning (and respects lease, unified off, ctrl/meta, no double-fire).
  {
    const browserHandlerText = handlers.find(h => h.kind === 'egd-browser-card').text;
    const runCapture = ({ sdOn = true, pref = '', leased = false, mods = {}, deltaY = 120, deltaMode = 0, onCaptureTarget = true, splitPane = false /* 임시 이름 (R7FIX) */ }) => {
      const card = M.buildCard('egd-browser-card', 'b1');
      if (!splitPane) card.root.classList.add('egd-side-dock-card');
      if (leased) card.root.dataset.egdCardLease = 'agent';
      const driven = [];
      const { handler, calls } = M.makeCardHandler(browserHandlerText, {
        core, pref, sideDockWheelPref: sdOn ? 'on' : '',
        card: card.root, body: card.body, wrap: card.wrap, page: card.page, bodyCapture: card.capture,
        state: splitPane
          ? { activeEntityId: 'p1', cardFullscreen: { cardId: 'p1', mode: 'focus', split: { cardId: 'b1' } } }
          : { activeEntityId: 'other', cardFullscreen: null },
        env: { driveBrowserCardScroll: (c, payload) => driven.push({ cardId: c.id, ...payload }) },
      });
      const ev = M.wheelEvent(card.capture, mods);
      ev.deltaY = deltaY;
      ev.deltaMode = deltaMode;
      ev.currentTarget = onCaptureTarget ? card.capture : card.body;
      handler(ev);
      return { calls, driven, ev };
    };
    const offRes = runCapture({ sdOn: false });
    assert.equal(offRes.calls.pan, 1, 'flag off over bodyCapture pans canvas');
    assert.equal(offRes.driven.length, 0, 'flag off over bodyCapture does not drive browser scroll');

    const onPixel = runCapture({ sdOn: true, deltaY: 120, deltaMode: 0 });
    assert.equal(onPixel.calls.pan, 0, 'flag on over bodyCapture does not pan canvas');
    assert.deepEqual(onPixel.driven, [{ cardId: 'b1', mode: 'by', value: 120 }], 'flag on forwards pixel deltaY to browser scroll channel');
    assert.equal(onPixel.ev.defaultPrevented, true, 'flag on prevents outer chrome scroll after forwarding');

    const onLine = runCapture({ sdOn: true, deltaY: 3, deltaMode: 1 });
    assert.deepEqual(onLine.driven, [{ cardId: 'b1', mode: 'by', value: 60 }], 'flag on converts DOM_DELTA_LINE to px');

    const onCapturePhase = runCapture({ sdOn: true, onCaptureTarget: false });
    assert.equal(onCapturePhase.calls.pan, 0, 'capture phase on card/body does not pan');
    assert.equal(onCapturePhase.driven.length, 0, 'capture phase on card/body does not double-fire scroll');

    const onLeased = runCapture({ sdOn: true, leased: true });
    assert.equal(onLeased.calls.pan, 1, 'agent-leased browser card over bodyCapture still pans');
    assert.equal(onLeased.driven.length, 0);

    const onUnifiedOff = runCapture({ sdOn: true, pref: 'off' });
    assert.equal(onUnifiedOff.calls.pan, 1, 'unified wheel off over bodyCapture still pans');
    assert.equal(onUnifiedOff.driven.length, 0);

    const onCtrl = runCapture({ sdOn: true, mods: { ctrl: true } });
    assert.equal(onCtrl.calls.pan, 0, 'ctrl+wheel defers to document zoom');
    assert.equal(onCtrl.driven.length, 0);
    assert.equal(Boolean(onCtrl.ev.defaultPrevented), false);

    // R7FIX(R7-M1): 집중 보기 2분할의 보조 칸(비활성 Browser) 방패 위 휠.
    // 플래그 꺼짐은 SIDEDOCKWHEEL 이전과 같아야 한다: 팬 없음, 전달 없음, preventDefault 없음.
    const splitOff = runCapture({ sdOn: false, splitPane: true });
    assert.equal(splitOff.calls.pan, 0, 'flag off: 2-split secondary inactive Browser pane over bodyCapture does not pan the canvas');
    assert.equal(splitOff.driven.length, 0, 'flag off: 2-split secondary inactive Browser pane over bodyCapture does not drive browser scroll (pre-SIDEDOCKWHEEL parity)');
    assert.equal(Boolean(splitOff.ev.defaultPrevented), false, 'flag off: 2-split secondary pane wheel is not prevented (pre-SIDEDOCKWHEEL parity)');
    // 플래그 켬은 지금 동작 유지: 방패 위 휠을 그 칸의 페이지 스크롤로 전달.
    const splitOn = runCapture({ sdOn: true, splitPane: true });
    assert.equal(splitOn.calls.pan, 0, 'flag on: 2-split secondary pane over bodyCapture does not pan the canvas');
    assert.deepEqual(splitOn.driven, [{ cardId: 'b1', mode: 'by', value: 120 }], 'flag on: 2-split secondary inactive Browser pane forwards the wheel to its page scroll');
    assert.equal(splitOn.ev.defaultPrevented, true, 'flag on: 2-split secondary pane wheel is prevented after forwarding');
  }

  // 13f. Terminal iframe wheel & Browser page wheel lock (D3 all-frames) in Side-Dock with flag ON.
  {
    const term = M.buildCard('egd-terminal-card', 't1');
    term.root.classList.add('egd-side-dock-card');
    const rTermOff = M.makeRouter(core, { sideDockWheelPref: '', state: { activeEntityId: 'other', cardFullscreen: null }, cards: [term.root] });
    assert.equal(observe(rTermOff.routeCanvasWheel(M.wheelEvent(term.content)), rTermOff.calls), 'pan', 'terminal side-dock inactive pans when flag off');
    const rTermOn = M.makeRouter(core, { sideDockWheelPref: 'on', state: { activeEntityId: 'other', cardFullscreen: null }, cards: [term.root] });
    assert.equal(observe(rTermOn.routeCanvasWheel(M.wheelEvent(term.content)), rTermOn.calls), 'native', 'terminal side-dock inactive scrolls when flag on');

    const browserCard = M.buildCard('egd-browser-card', 'b2');
    browserCard.root.classList.add('egd-side-dock-card');
    browserCard.root.isConnected = true;
    const sent = [];
    const actor = { sendAsyncMessage: (name, data) => sent.push({ name, ...data }), sendQuery: async (name, data) => { sent.push({ name, ...data }); return {}; } };
    const frames = { setBrowserWheelLock: (_b, locked) => { sent.push({ name: 'EGDeskCardScroll:SetWheelLock', locked, via: 'all-frames' }); return { ok: true }; } };
    const router = M.makeRouter(core, { sideDockWheelPref: 'on', state: { activeEntityId: 'other', cardFullscreen: null }, cards: [browserCard.root] });
    const lock = M.compileInEnv('', `${core.browserLock.sync}\n${core.browserLock.query}\nreturn { syncBrowserCardWheelLock, queryBrowserCardScroll };`, {
      getCardScrollActor: () => actor,
      ensureCardScrollActor: () => true,
      ChromeUtils: { importESModule: () => frames },
      deskCanvasWheelUnifiedOn: router.deskCanvasWheelUnifiedOn,
      isCardInFocusOrSideDock: router.isCardInFocusOrSideDock,
    });
    lock.syncBrowserCardWheelLock(browserCard.root);
    await lock.queryBrowserCardScroll(browserCard.root);
    assert.equal(sent.find(s => s.name === 'EGDeskCardScroll:SetWheelLock')?.locked, false, 'Side-Dock Browser page lock remains unlocked with flag on');
    assert.equal(sent.find(s => s.name === 'EGDeskCardScroll:Metrics')?.hideNativeScrollbar, false, 'Side-Dock Browser scrollbar remains visible with flag on');
  }
});
