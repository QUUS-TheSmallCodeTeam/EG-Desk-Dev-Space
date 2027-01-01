import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeRailThumbMetrics,
  computeRailWorldGeometry,
  createDeskCardScrollRailController,
  findPrimaryScrollableElement,
} from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = fs.readFileSync(path.resolve(HERE, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const SURFACE_CSS = fs.readFileSync(path.resolve(HERE, '../overlay/CSS/eg-desk-surface.uc.css'), 'utf8');

function makeMockNode(tag, { id = '', className = '', style = {}, scrollHeight = 0, clientHeight = 0, clientWidth = 0, offsetWidth = 0, offsetHeight = 0 } = {}) {
  const classes = new Set(className.split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const children = [];
  const attrs = new Map();
  const node = {
    localName: tag,
    tagName: tag.toUpperCase(),
    id,
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c); },
    classList: {
      contains: c => classes.has(c),
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
    },
    dataset: {},
    style: {
      ...style,
      setProperty(k, v) { this[k] = v; },
    },
    isConnected: true,
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight,
    clientHeight,
    clientWidth,
    offsetWidth: offsetWidth || clientWidth,
    offsetHeight: offsetHeight || clientHeight,
    textContent: '',
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(child) { children.push(child); child.parentNode = node; return child; },
    append(...kids) { kids.forEach(k => node.appendChild(k)); },
    remove() { node.isConnected = false; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      const event = {
        type,
        button: 0,
        target: node,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...ev,
      };
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
      return event;
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: node.clientWidth || 14, height: node.clientHeight || 200 };
    },
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => {
        for (const c of n.children) {
          if (cls && c.classList.contains(cls)) return c;
          if (!cls && sel === `${c.localName}.${c.className.split(/\s+/).join('.')}`) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(node);
    },
    querySelectorAll() {
      const out = [];
      const walk = (n) => { for (const c of n.children) { out.push(c); walk(c); } };
      walk(node);
      return out;
    },
  };
  return node;
}

test('computeRailThumbMetrics computes proportional thumb and hides when no overflow', () => {
  const flat = computeRailThumbMetrics({ scrollTop: 0, scrollHeight: 400, clientHeight: 400, trackHeight: 200 });
  assert.equal(flat.scrollable, false);
  assert.equal(flat.thumbHeight, 0);

  const mid = computeRailThumbMetrics({ scrollTop: 500, scrollHeight: 1500, clientHeight: 500, trackHeight: 210 });
  assert.equal(mid.scrollable, true);
  assert.equal(mid.maxScroll, 1000);
  assert.equal(mid.ratio, 0.5);
  assert.equal(mid.thumbHeight, 70);
  assert.equal(mid.thumbTop, 70);

  const huge = computeRailThumbMetrics({ scrollTop: 99999, scrollHeight: 50000, clientHeight: 400, trackHeight: 200 });
  assert.equal(huge.thumbHeight, 24, 'respects minimum thumb height for ultra-long pages');
  assert.equal(huge.thumbTop, 176, 'clamps bottom travel cleanly');
});

test('Option A scroll rail hides when inactive, appears only when active & scrollable, and passes wheel through to canvas', async () => {
  const cards = new Map();
  const layer = makeMockNode('div', { id: 'egd-canvas-layer' });
  const doc = {
    createElement: (tag) => makeMockNode(tag),
    getElementById: (id) => cards.get(id) || null,
  };
  const win = {
    getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }),
  };

  // Scrollable chat card
  const chatCard = makeMockNode('section', {
    id: 'card-chat',
    className: 'egd-canvas-card egd-chat-card',
    style: { left: '120px', top: '100px', width: '420px', height: '480px', zIndex: '40010' },
    offsetWidth: 420,
    offsetHeight: 480,
  });
  const chatLog = makeMockNode('div', {
    className: 'egd-codex-messages',
    scrollHeight: 1400,
    clientHeight: 350,
    clientWidth: 400,
  });
  chatCard.appendChild(chatLog);
  cards.set('card-chat', chatCard);

  // Non-scrollable short widget card
  const shortCard = makeMockNode('section', {
    id: 'card-short',
    className: 'egd-canvas-card egd-widget-card',
    style: { left: '600px', top: '100px', width: '420px', height: '240px', zIndex: '40011' },
    offsetWidth: 420,
    offsetHeight: 240,
  });
  shortCard.appendChild(makeMockNode('div', { className: 'egd-widget-body', scrollHeight: 180, clientHeight: 180, clientWidth: 400 }));
  cards.set('card-short', shortCard);

  const state = { activeEntityId: null, zoom: 1, cardFullscreen: null, surface: {} };
  let canvasPans = 0;
  let canvasGlideActive = false;
  const ctrl = createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state,
    isCanvasWheelInProgress: () => canvasGlideActive,
    onWheelPassthrough: () => { canvasPans += 1; },
  });

  // 1. Inactive state -> completely hidden
  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '0');

  // 2. Active non-scrollable card -> stays hidden (no useless empty rail!)
  state.activeEntityId = 'card-short';
  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '0');

  // 3. Active scrollable card -> visible right beside card's right outer edge!
  state.activeEntityId = 'card-chat';
  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '1');
  assert.equal(ctrl.element.dataset.cardId, 'card-chat');
  assert.equal(ctrl.element.style.left, `${120 + 420 + 8}px`);

  // 4a. Mid-flight canvas glide grazing the rail STILL pans canvas (0% accidental scroll!)
  canvasGlideActive = true;
  const glideEv = ctrl.element.dispatch('wheel', { deltaY: 80 });
  assert.equal(glideEv.defaultPrevented, true);
  assert.equal(canvasPans, 1);
  assert.equal(chatLog.scrollTop, 0, 'in-flight canvas glide never accidentally scrolls card');

  // 4b. Pinch/Ctrl+wheel over the rail still passes to canvas zoom
  canvasGlideActive = false;
  const zoomEv = ctrl.element.dispatch('wheel', { deltaY: 60, ctrlKey: true });
  assert.equal(zoomEv.defaultPrevented, true);
  assert.equal(canvasPans, 2);
  assert.equal(chatLog.scrollTop, 0);

  // 4c. Deliberate hover + wheel/trackpad started on the active rail smoothly scrolls the card!
  const railWheelEv = ctrl.element.dispatch('wheel', { deltaY: 140 });
  assert.equal(railWheelEv.defaultPrevented, true);
  assert.equal(canvasPans, 2, 'deliberate rail wheel does not pan canvas');
  assert.equal(chatLog.scrollTop, 140, 'deliberate hover wheel on active rail scrolls card');

  // 5. Clicking ▼ step button scrolls card further downward
  const downBtn = ctrl.element.children[2];
  downBtn.dispatch('click');
  assert.ok(chatLog.scrollTop > 350, 'deliberate step click scrolls card downward');

  // 6. Entering Focus Mode hides rail cleanly
  state.cardFullscreen = { cardId: 'card-chat' };
  await ctrl.syncImmediate();
  assert.equal(ctrl.element.dataset.visible, '0');

  ctrl.dispose();
});

test('the file rail identifies what it scrolls, and disappears when the file and list fit', async () => {
  const card = makeMockNode('section', {
    id: 'file-card', className: 'egd-canvas-card egd-file-card',
    style: { left: '120px', top: '100px', width: '480px', height: '252px' },
  });
  const editor = makeMockNode('div', { id: 'file-editor', className: 'cm-scroller', clientHeight: 95, scrollHeight: 180 });
  const list = makeMockNode('section', { className: 'egdesk-file-tree-panel', clientHeight: 45, scrollHeight: 81 });
  card.append(editor, list);
  const ctrl = createDeskCardScrollRailController({
    document: { createElement: tag => makeMockNode(tag), getElementById: () => card },
    window: { getComputedStyle: () => ({ overflowY: 'auto' }) },
    layer: makeMockNode('div'), state: { activeEntityId: card.id, zoom: 1, surface: {} },
  });
  const rail = ctrl.element;
  const track = rail.children[1];
  try {
    await ctrl.syncImmediate();
    assert.equal(rail.hidden, false);
    assert.equal(rail.getAttribute('title'), '파일 본문 스크롤');
    assert.equal(track.getAttribute('aria-label'), '파일 본문 스크롤');
    assert.equal(track.getAttribute('aria-controls'), editor.id);
    editor.scrollHeight = editor.clientHeight;
    await ctrl.syncImmediate();
    assert.equal(rail.getAttribute('title'), '파일 목록 스크롤');
    list.scrollHeight = list.clientHeight;
    await ctrl.syncImmediate();
    assert.equal(rail.hidden, true);
    assert.equal(rail.getAttribute('title'), null);
  } finally {
    ctrl.dispose();
  }
});

test('surface JS wires Option A unified canvas wheel, Focus exemption, actor registration, and CSS rail contract', () => {
  assert.match(SURFACE_JS, /function deskCanvasWheelUnifiedOn\(\)/);
  assert.match(SURFACE_JS, /EGDeskCardScrollRail\.sys\.mjs/);
  assert.match(SURFACE_JS, /EGDeskCardScrollChild\.sys\.mjs/);
  assert.match(SURFACE_JS, /EGDeskCardScrollParent\.sys\.mjs/);
  assert.match(SURFACE_JS, /isCardInFocusOrSideDock/);
  // Chat card routeWheelToCanvas must ALSO obey deskCanvasWheelUnifiedOn() (no forgotten allowCardScroll bypass!)
  const chatCanvasIdx = SURFACE_JS.indexOf("mode: 'canvas',\n        onMoveToHud: () => dockCodexChatToHud()");
  const chatWheelIdx = SURFACE_JS.indexOf('const routeWheelToCanvas = (ev) => {', chatCanvasIdx);
  const chatWheelBlock = SURFACE_JS.slice(chatWheelIdx, chatWheelIdx + 900);
  assert.match(chatWheelBlock, /if \(allowCardScroll && \(typeof deskCanvasWheelUnifiedOn !== 'function' \|\| !deskCanvasWheelUnifiedOn\(\) \|\| isCardInFocusOrSideDock\(card\)\)\) return;/);
  // Universal Desk-Mode scrollbar suppression covers ALL card descendants while restoring in Focus / Side-Dock
  assert.match(SURFACE_CSS, /:root\.egd-design-virtual:not\(\.egd-card-fullscreen-active\) #egd-canvas-layer > \.egd-canvas-card:not\(\.egd-card-fullscreen, \.egd-side-dock-card\) \*\s*\{\s*scrollbar-width:\s*none !important;/);
  assert.match(SURFACE_CSS, /#egd-card-scroll-rail\.egd-card-scroll-rail\[data-visible="1"\]/);
  assert.match(SURFACE_CSS, /:root\.egd-design-virtual\.egd-card-fullscreen-active #egd-card-scroll-rail\.egd-card-scroll-rail/);

  const geom = computeRailWorldGeometry({ style: { left: '100px', top: '80px', zIndex: '40005' }, offsetWidth: 500, offsetHeight: 400 });
  assert.deepEqual(geom, { left: 608, top: 80, height: 400, zIndex: 40050 });
  assert.equal(findPrimaryScrollableElement(null), null);

  // Multi-pane priority: explicit preferredPaneScroller wins when still scrollable inside card
  const treePane = { clientHeight: 400, scrollHeight: 1100 };
  const editorPane = { clientHeight: 400, scrollHeight: 3000 };
  const fakeFileCard = {
    contains: (n) => n === treePane || n === editorPane,
    querySelector: (sel) => (sel === '.cm-scroller' ? editorPane : sel === '.egdesk-file-tree-panel' ? treePane : null),
  };
  assert.equal(findPrimaryScrollableElement(fakeFileCard, null), editorPane, 'defaults to CodeMirror editor when file is open');
  assert.equal(findPrimaryScrollableElement(fakeFileCard, null, treePane), treePane, 'respects interacted File Tree pane');
});

// Lane P1F-d (임시 이름: P1F-d rail hidden test, R2-M2): every rail rule sits under :root.egd-design-virtual, so the rail must carry
// hidden whenever it is not shown (the UA [hidden] rule then hides it with no rail rule), and with the look off it never shows.
test('P1F-d (R2-M2): rail.hidden follows the shown state whatever the look, and with the look off the rail never shows', async () => {
  const cards = new Map();
  const layer = makeMockNode('div', { id: 'egd-canvas-layer' });
  const doc = {
    createElement: (tag) => makeMockNode(tag),
    getElementById: (id) => cards.get(id) || null,
  };
  const win = { getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible' }) };
  const chatCard = makeMockNode('section', {
    id: 'card-chat',
    className: 'egd-canvas-card egd-chat-card',
    style: { left: '120px', top: '100px', width: '420px', height: '480px', zIndex: '40010' },
    offsetWidth: 420,
    offsetHeight: 480,
  });
  chatCard.appendChild(makeMockNode('div', { className: 'egd-codex-messages', scrollHeight: 1400, clientHeight: 350, clientWidth: 400 }));
  cards.set('card-chat', chatCard);
  const state = { activeEntityId: null, zoom: 1, cardFullscreen: null, surface: {} };

  // Without a look gate (module default): hidden mirrors data-visible.
  const plain = createDeskCardScrollRailController({ document: doc, window: win, layer, state });
  assert.equal(plain.element.hidden, true, 'created hidden');
  await plain.syncImmediate();
  assert.equal(plain.element.dataset.visible, '0');
  assert.equal(plain.element.hidden, true, 'not shown -> hidden');
  state.activeEntityId = 'card-chat';
  await plain.syncImmediate();
  assert.equal(plain.element.dataset.visible, '1');
  assert.equal(plain.element.hidden, false, 'shown -> not hidden');
  state.cardFullscreen = { cardId: 'card-chat' };
  await plain.syncImmediate();
  assert.equal(plain.element.dataset.visible, '0');
  assert.equal(plain.element.hidden, true, 'Focus view hides it again');
  plain.hide();
  assert.equal(plain.element.hidden, true);
  plain.dispose();

  // With the look gate: look off -> never shown, even for an active scrollable card.
  state.cardFullscreen = null;
  let look = false;
  const gated = createDeskCardScrollRailController({ document: doc, window: win, layer, state, isLookOn: () => look });
  await gated.syncImmediate();
  assert.equal(gated.element.dataset.visible, '0', 'look off: not shown');
  assert.equal(gated.element.hidden, true, 'look off: hidden');
  look = true;
  await gated.syncImmediate();
  assert.equal(gated.element.dataset.visible, '1', 'look on: shown for the active scrollable card');
  assert.equal(gated.element.hidden, false);
  look = false;
  await gated.syncImmediate();
  assert.equal(gated.element.dataset.visible, '0', 'look turned off: shown no more');
  assert.equal(gated.element.hidden, true);
  gated.dispose();

  // The surface passes the look to the rail.
  const railInit = SURFACE_JS.slice(SURFACE_JS.indexOf('state.cardScrollRail = ScrollRailMod.createDeskCardScrollRailController({'));
  assert.match(railInit.slice(0, railInit.indexOf('        });')), /isLookOn: \(\) => typeof designVirtualWatch !== 'undefined' && designVirtualWatch\?\.isOn\?\.\(\) === true,/);
});
