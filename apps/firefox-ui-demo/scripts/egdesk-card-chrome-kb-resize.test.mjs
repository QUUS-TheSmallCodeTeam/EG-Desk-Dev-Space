// Lane KBRESIZE (임시 이름): flag-gated keyboard resize from Layer 2 chrome grip (.egd-card-chrome-grip)
// (overlay/resources/EGDeskCardChromeKbResize.sys.mjs) and surface wiring in overlay/JS/eg-desk-surface.uc.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as KbResize from '../overlay/resources/EGDeskCardChromeKbResize.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ChatFrame from '../overlay/resources/EGDeskChatFrame.sys.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const moduleSource = readFileSync(new URL('../overlay/resources/EGDeskCardChromeKbResize.sys.mjs', import.meta.url), 'utf8');

function makeCard({
  id = 'card-1',
  classes = ['egd-canvas-card'],
  dataset = {},
  x = 100,
  y = 80,
  width = 480,
  height = 360,
  minWidth = 320,
  minHeight = 250,
  shellMinSize = null,
  resizeHits = [{ isConnected: true }],
  parentNode = null,
  connected = true,
} = {}) {
  const cls = new Set(classes);
  const card = {
    id,
    isConnected: connected,
    parentNode,
    dataset: { ...dataset },
    style: { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px`, maxHeight: '' },
    computedMin: { minWidth: `${minWidth}px`, minHeight: `${minHeight}px` },
    classList: {
      contains: name => cls.has(name),
      add: name => cls.add(name),
      remove: name => cls.delete(name),
    },
    _deskWindowShell: {
      resizeHits,
      ...(shellMinSize ? { minSize: shellMinSize } : {}),
    },
  };
  return card;
}

function makeGrip(selector = '.egd-card-chrome-grip') {
  return {
    matches: sel => sel.split(',').map(s => s.trim()).includes(selector),
  };
}

function createKeydownHarness({ flagOn = false, card, layer, fullscreen = false } = {}) {
  const history = CanvasLayout.createLayoutHistory();
  const dirtyCalls = [];
  const statusNode = { textContent: '' };
  const rectOf = node => ({
    x: Number.parseFloat(node.style.left),
    y: Number.parseFloat(node.style.top),
    width: Number.parseFloat(node.style.width),
    height: Number.parseFloat(node.style.height),
  });
  const applyGeometry = (node, g) => {
    if (Number.isFinite(g.x)) node.style.left = `${Math.round(g.x)}px`;
    if (Number.isFinite(g.y)) node.style.top = `${Math.round(g.y)}px`;
    if (Number.isFinite(g.width)) node.style.width = `${Math.max(12, Math.round(g.width))}px`;
    if (Number.isFinite(g.height)) node.style.height = `${Math.max(12, Math.round(g.height))}px`;
  };
  const minCardSize = node => {
    const cssW = Number.parseFloat(node.computedMin.minWidth) || 320;
    const cssH = Number.parseFloat(node.computedMin.minHeight) || 250;
    const shellMin = node._deskWindowShell?.minSize;
    return {
      width: Number.isFinite(shellMin?.width) ? Math.max(cssW, shellMin.width) : cssW,
      height: Number.isFinite(shellMin?.height) ? Math.max(cssH, shellMin.height) : cssH,
    };
  };
  const env = { get: key => (key === KbResize.CARD_CHROME_KB_RESIZE_FLAG ? (flagOn ? 'on' : 'off') : '') };
  const isCardFullscreen = node => fullscreen && node === card;
  const MOVE_KEY_TARGET_SELECTOR = '.egd-card-header, .egd-chat-card-header, .egd-card-chrome-grip';

  const dispatchKey = ({ key, altKey = false, shiftKey = false, metaKey = false, ctrlKey = false, target = makeGrip(), isComposing = false } = {}) => {
    const ev = {
      key, altKey, shiftKey, metaKey, ctrlKey, target, isComposing, keyCode: 0,
      defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    const header = ev.target;
    if (ev.defaultPrevented || !header?.matches?.(MOVE_KEY_TARGET_SELECTOR)) return ev;
    if (!card || card.parentNode !== layer || isCardFullscreen(card)) return ev;

    // Mirrors handleCardChromeKbResizeKey in overlay/JS/eg-desk-surface.uc.js
    if (KbResize.isCardChromeKbResizeEnabled({ env }) && KbResize.isCardChromeKbResizeTarget(header)) {
      const resizeAction = KbResize.cardChromeKbResizeAction(ev);
      if (resizeAction) {
        if (!KbResize.canCardChromeKbResizeCard(card, { layer, isFullscreen: isCardFullscreen })) return ev;
        ev.preventDefault();
        ev.stopPropagation();
        const before = rectOf(card);
        const minSize = minCardSize(card);
        const step = KbResize.computeCardChromeKbResizeRect(before, resizeAction, {
          minWidth: minSize.width,
          minHeight: minSize.height,
          stepPx: CanvasLayout.CANVAS_GRID_PX,
        });
        if (!step || !step.changed) return ev;
        if (!history.record({ label: 'resize', items: [{ id: card.id, before, after: step.rect }] })) return ev;
        if (card.style.maxHeight && step.rect.height !== before.height) card.style.maxHeight = '';
        applyGeometry(card, step.rect);
        dirtyCalls.push('resize-card');
        statusNode.textContent = KbResize.cardChromeKbResizeStatus(step.rect);
        return ev;
      }
    }

    // Existing move path (SurfaceKeys.windowHeaderKeyAction)
    const action = SurfaceKeys.windowHeaderKeyAction(ev);
    if (!action || action.type !== 'move') return ev;
    ev.preventDefault();
    ev.stopPropagation();
    const before = rectOf(card);
    const point = SurfaceKeys.windowKeyMove(before, action, { grid: CanvasLayout.CANVAS_GRID_PX, snap: true });
    if (!point) return ev;
    const after = { ...before, x: point.x, y: point.y };
    if (!history.record({ label: 'move', items: [{ id: card.id, before, after }] })) return ev;
    applyGeometry(card, after);
    dirtyCalls.push('move-card');
    statusNode.textContent = SurfaceKeys.windowKeyMoveStatus(point, { snap: true, free: action.free });
    return ev;
  };

  const undo = () => {
    const result = history.undo(id => (id === card.id ? rectOf(card) : null));
    if (result.status === 'undone') {
      for (const item of result.rects) {
        if (item.id === card.id) applyGeometry(card, item);
      }
    }
    return result;
  };

  return { dispatchKey, undo, rectOf, history, dirtyCalls, statusNode };
}

test('flag defaults to OFF and accepts env or pref overrides cleanly', () => {
  assert.equal(KbResize.isCardChromeKbResizeEnabled(), false, 'default OFF');
  assert.equal(KbResize.isCardChromeKbResizeEnabled({ env: { get: () => '' } }), false);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({ env: { get: () => 'off' } }), false);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({ env: { get: () => 'on' } }), true);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({ env: { get: () => '1' } }), true);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({ readPref: () => 'on' }), true);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({
    env: { get: () => 'off' },
    readPref: () => 'on',
  }), false, 'explicit env=off overrides pref');
  assert.equal(KbResize.isCardChromeKbResizeEnabled({
    prefs: { PREF_BOOL: 128, getPrefType: () => 128, getBoolPref: () => true },
  }), true);
  assert.equal(KbResize.isCardChromeKbResizeEnabled({
    prefs: { PREF_STRING: 32, getPrefType: () => 32, getStringPref: () => 'on' },
  }), true);
});

test('key matcher accepts only Alt+Shift+Arrow without Cmd/Ctrl or IME composition', () => {
  assert.deepEqual(KbResize.cardChromeKbResizeAction({ key: 'ArrowRight', altKey: true, shiftKey: true }), { type: 'resize', dw: 1, dh: 0 });
  assert.deepEqual(KbResize.cardChromeKbResizeAction({ key: 'ArrowLeft', altKey: true, shiftKey: true }), { type: 'resize', dw: -1, dh: 0 });
  assert.deepEqual(KbResize.cardChromeKbResizeAction({ key: 'ArrowDown', altKey: true, shiftKey: true }), { type: 'resize', dw: 0, dh: 1 });
  assert.deepEqual(KbResize.cardChromeKbResizeAction({ key: 'ArrowUp', altKey: true, shiftKey: true }), { type: 'resize', dw: 0, dh: -1 });
  for (const ev of [
    { key: 'ArrowRight' },
    { key: 'ArrowRight', shiftKey: true },
    { key: 'ArrowRight', altKey: true },
    { key: 'ArrowRight', altKey: true, shiftKey: true, metaKey: true },
    { key: 'ArrowRight', altKey: true, shiftKey: true, ctrlKey: true },
    { key: 'ArrowRight', altKey: true, shiftKey: true, isComposing: true },
    { key: 'ArrowRight', altKey: true, shiftKey: true, keyCode: 229 },
    { key: 'ArrowRight', altKey: true, shiftKey: true, defaultPrevented: true },
    { key: 'z', metaKey: true },
    { key: ' ', altKey: true, shiftKey: true },
  ]) {
    assert.equal(KbResize.cardChromeKbResizeAction(ev), null, JSON.stringify(ev));
  }
});

test('ON: 4-direction 24 world px resize, top-left preserved, status value updated, and 1-step Cmd+Z undo', () => {
  const layer = {};
  const card = makeCard({ x: 120, y: 90, width: 480, height: 360, parentNode: layer });
  const h = createKeydownHarness({ flagOn: true, card, layer });

  const right = h.dispatchKey({ key: 'ArrowRight', altKey: true, shiftKey: true });
  assert.equal(right.defaultPrevented, true);
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 504, height: 360 });
  assert.equal(h.statusNode.textContent, '504 × 360');

  h.dispatchKey({ key: 'ArrowLeft', altKey: true, shiftKey: true });
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 480, height: 360 });
  assert.equal(h.statusNode.textContent, '480 × 360');

  h.dispatchKey({ key: 'ArrowDown', altKey: true, shiftKey: true });
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 480, height: 384 });
  assert.equal(h.statusNode.textContent, '480 × 384');

  h.dispatchKey({ key: 'ArrowUp', altKey: true, shiftKey: true });
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 480, height: 360 });
  assert.equal(h.statusNode.textContent, '480 × 360');

  assert.equal(h.history.size().undo, 4);
  assert.deepEqual(h.dirtyCalls, ['resize-card', 'resize-card', 'resize-card', 'resize-card']);

  // Each Cmd+Z undoes one resize step cleanly
  const u1 = h.undo();
  assert.equal(u1.status, 'undone');
  assert.equal(u1.label, 'resize');
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 480, height: 384 });

  const u2 = h.undo();
  assert.equal(u2.status, 'undone');
  assert.deepEqual(h.rectOf(card), { x: 120, y: 90, width: 480, height: 360 });
});

test('ON: minimum size boundaries follow mouse resize limits per card type and avoid no-op undo entries', () => {
  // Verify pure calculation matches ChatFrame.resizeFrameRect
  const viaChat = ChatFrame.resizeFrameRect({ left: 10, top: 20, width: 330, height: 430 }, { right: true, bottom: false }, -24, 0, { minWidth: 320, minHeight: 420 });
  const viaKb = KbResize.computeCardChromeKbResizeRect({ x: 10, y: 20, width: 330, height: 430 }, { type: 'resize', dw: -1, dh: 0 }, { minWidth: 320, minHeight: 420 });
  assert.deepEqual(viaKb.rect, { x: viaChat.left, y: viaChat.top, width: viaChat.width, height: viaChat.height });

  const layer = {};
  // Chat card: 320x420 minimum
  const chatCard = makeCard({ id: 'card-chat', classes: ['egd-canvas-card', 'egd-chat-card'], width: 330, height: 430, minWidth: 320, minHeight: 420, parentNode: layer });
  const chatH = createKeydownHarness({ flagOn: true, card: chatCard, layer });
  chatH.dispatchKey({ key: 'ArrowLeft', altKey: true, shiftKey: true });
  assert.equal(chatH.rectOf(chatCard).width, 320, 'clamps width at 320');
  chatH.dispatchKey({ key: 'ArrowUp', altKey: true, shiftKey: true });
  assert.equal(chatH.rectOf(chatCard).height, 420, 'clamps chat height at 420');
  assert.equal(chatH.history.size().undo, 2);

  // Already at min: pressing shrink again clamps with no change and pushes no extra undo step
  const atMin = chatH.dispatchKey({ key: 'ArrowLeft', altKey: true, shiftKey: true });
  assert.equal(atMin.defaultPrevented, true, 'resize chord is consumed so it does not fall through to 1px move');
  assert.equal(chatH.rectOf(chatCard).width, 320);
  assert.equal(chatH.rectOf(chatCard).x, 100, 'position did not move');
  assert.equal(chatH.history.size().undo, 2, 'no duplicate no-op history step');

  // Result card with shell minSize 360x280 > CSS 320x250
  const resultCard = makeCard({
    id: 'card-result',
    width: 370, height: 290, minWidth: 320, minHeight: 250,
    shellMinSize: { width: 360, height: 280 },
    parentNode: layer,
  });
  const resH = createKeydownHarness({ flagOn: true, card: resultCard, layer });
  resH.dispatchKey({ key: 'ArrowLeft', altKey: true, shiftKey: true });
  resH.dispatchKey({ key: 'ArrowUp', altKey: true, shiftKey: true });
  assert.deepEqual(resH.rectOf(resultCard), { x: 100, y: 80, width: 360, height: 280 }, 'respects shell minSize');
});

test('ON: ignored in focus view, side-dock, collapsed, agent-held, and non-resizable cards (no resize and no move fallthrough)', () => {
  const layer = {};
  const blockedCases = [
    { name: 'focus view (fullscreen flag)', card: makeCard({ parentNode: layer }), fullscreen: true },
    { name: 'focus view class', card: makeCard({ classes: ['egd-canvas-card', 'egd-card-fullscreen'], parentNode: layer }) },
    { name: 'focus split secondary', card: makeCard({ classes: ['egd-canvas-card', 'egd-card-focus-split-secondary'], parentNode: layer }) },
    { name: 'side-dock class', card: makeCard({ classes: ['egd-canvas-card', 'egd-side-dock-card'], parentNode: layer }) },
    { name: 'side-dock dataset', card: makeCard({ dataset: { sideDockPinned: 'true' }, parentNode: layer }) },
    { name: 'side-dock reparented outside layer', card: makeCard({ parentNode: { id: 'egd-side-dock' } }) },
    { name: 'collapsed card', card: makeCard({ classes: ['egd-canvas-card', 'egd-card-collapsed'], parentNode: layer }) },
    { name: 'agent card lease', card: makeCard({ dataset: { egdCardLease: 'agent' }, parentNode: layer }) },
    { name: 'agent operating control', card: makeCard({ dataset: { egdAgentControl: 'operating' }, parentNode: layer }) },
    { name: 'memo fixed frame', card: makeCard({ classes: ['egd-canvas-card', 'egd-memo-card'], parentNode: layer, resizeHits: [] }) },
  ];
  for (const tc of blockedCases) {
    const before = { x: 100, y: 80, width: 480, height: 360 };
    const h = createKeydownHarness({ flagOn: true, card: tc.card, layer, fullscreen: Boolean(tc.fullscreen) });
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
      h.dispatchKey({ key, altKey: true, shiftKey: true });
    }
    assert.deepEqual(h.rectOf(tc.card), before, `${tc.name}: neither size nor position changes`);
    assert.equal(h.history.size().undo, 0, `${tc.name}: no history recorded`);
  }

  // Sanity: user-paused browser agent control ('user') IS resizable
  const userCard = makeCard({ dataset: { egdAgentControl: 'user' }, parentNode: layer });
  assert.equal(KbResize.canCardChromeKbResizeCard(userCard, { layer }), true);
});

test('ON: only .egd-card-chrome-grip triggers resize; normal move arrows still move', () => {
  const layer = {};
  const card = makeCard({ x: 96, y: 96, width: 480, height: 360, parentNode: layer });
  const h = createKeydownHarness({ flagOn: true, card, layer });

  // Plain arrow on grip still moves by 24px
  h.dispatchKey({ key: 'ArrowRight' });
  assert.deepEqual(h.rectOf(card), { x: 120, y: 96, width: 480, height: 360 });

  // Alt+Shift+Arrow on legacy in-card header does NOT resize
  h.dispatchKey({ key: 'ArrowRight', altKey: true, shiftKey: true, target: makeGrip('.egd-card-header') });
  assert.equal(h.rectOf(card).width, 480, 'in-card header does not resize');
  assert.equal(h.rectOf(card).x, 121, 'in-card header keeps existing Alt 1px move');
});

test('OFF (default): Alt+Shift+Arrow does NOT resize and preserves exact existing key processing', () => {
  const layer = {};
  const card = makeCard({ x: 100, y: 80, width: 480, height: 360, parentNode: layer });
  const h = createKeydownHarness({ flagOn: false, card, layer });

  const ev = h.dispatchKey({ key: 'ArrowRight', altKey: true, shiftKey: true });
  assert.equal(ev.defaultPrevented, true, 'existing SurfaceKeys move handler handles it identically');
  assert.equal(h.rectOf(card).width, 480, 'width unchanged when flag is OFF');
  assert.equal(h.rectOf(card).height, 360, 'height unchanged when flag is OFF');
  assert.equal(h.rectOf(card).x, 101, 'existing Alt free 1px move behavior preserved');
  assert.deepEqual(h.dirtyCalls, ['move-card']);
  assert.equal(h.statusNode.textContent, '창 위치 101, 80 · 격자 해제');
});

test('surface wiring and temporary-name annotations are in place without breaking A11Y/SurfaceKeys', () => {
  assert.match(surfaceJs, /ChromeUtils\.importESModule\('chrome:\/\/userchrome\/content\/EGDeskCardChromeKbResize\.sys\.mjs'\)/);
  assert.match(surfaceJs, /const handleCardChromeKbResizeKey = \(ev, header, card, statusNode\) => \{/);
  assert.match(surfaceJs, /if \(typeof handleCardChromeKbResizeKey === 'function' && handleCardChromeKbResizeKey\(ev, header, card, keyStatus\) === true\) return;/);
  assert.match(surfaceJs, /minSize: \{ width: minWidth, height: minHeight \}, \/\/ 임시 이름 \(Lane KBRESIZE\)/);
  assert.match(surfaceJs, /history\.record\(\{ label: 'resize', items: \[\{ id: card\.id, before, after: step\.rect \}\] \}\)/);
  assert.match(surfaceJs, /markAgendaDirty\('resize-card', card\);/);
  assert.match(moduleSource, /import \{ resizeFrameRect \} from '\.\/EGDeskChatFrame\.sys\.mjs';/);
  assert.ok((moduleSource.match(/임시 이름/g) || []).length >= 3, 'new module and identifiers carry temporary-name notes');
  // No new Korean UI phrases invented in the status formatter
  assert.doesNotMatch(KbResize.cardChromeKbResizeStatus({ width: 504, height: 384 }), /[가-힣]/);
});
