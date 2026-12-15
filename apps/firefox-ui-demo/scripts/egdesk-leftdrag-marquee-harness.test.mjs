// 임시 이름(승인 대기) (Round 20261216, Lane leftdrag-harness-1216 / nextround T7):
// Pure Node unit + production-pointer-block tests for empty-canvas marquee drag harness support
// across EGDESK_LEFT_DRAG_PAN OFF (100% identical plain drag) and ON (Shift+drag).
// No product-code or default-value changes.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as CanvasMarquee from '../overlay/resources/EGDeskCanvasMarquee.sys.mjs';
import {
  MARQUEE_DRAG_MODES,
  normalizeMarqueeDragMode,
  resolveEmptyCanvasMarqueeShift,
  buildEmptyCanvasMarqueeEventInit,
  buildEmptyCanvasMarqueeDragSteps,
  buildChromeDetectLeftDragPanScript,
} from './egdesk-leftdrag-marquee-harness.support.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

function makeNode(tag, { id = '', class: cls = '', style = {}, rect = null } = {}) {
  const classes = new Set(String(cls || '').split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id,
    style: { ...style },
    dataset: {},
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    listeners,
    classList: {
      add(...names) { for (const n of names) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      contains(name) { return classes.has(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return !!force;
      },
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) || [];
      list.push(fn);
      listeners.set(type, list);
    },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
    getBoundingClientRect() { return rect || { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; },
    matches(selector) {
      return selector.split(',').map((s) => s.trim()).some((part) => {
        const parts = part.split('.').slice(1);
        return parts.length > 0 && parts.every((c) => this.classList.contains(c));
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children) {
          if (c.isConnected && c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
  };
  return node;
}

function mountProductionPointerBlock({ envValue = '', prefValue = null, cardFullscreenId = null } = {}) {
  const start = surfaceJs.indexOf('    const beginCanvasPan = (ev) => {');
  const end = surfaceJs.indexOf('\n    // Global wheel capture:', start);
  assert.ok(start > 0 && end > start, 'viewport pointer block must be locatable in eg-desk-surface.uc.js');
  const block = surfaceJs.slice(start, end);

  const viewport = makeNode('div', { id: 'egd-canvas-viewport' });
  const layer = makeNode('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);
  const card1 = makeNode('div', { id: 'card-1', class: 'egd-canvas-card', rect: { left: 100, top: 100, right: 260, bottom: 220, width: 160, height: 120 } });
  const card2 = makeNode('div', { id: 'card-2', class: 'egd-canvas-card', rect: { left: 300, top: 110, right: 460, bottom: 230, width: 160, height: 120 } });
  const card3 = makeNode('div', { id: 'card-3', class: 'egd-canvas-card', rect: { left: 900, top: 500, right: 1060, bottom: 620, width: 160, height: 120 } });
  const cards = [card1, card2, card3];
  for (const c of cards) layer.appendChild(c);
  const marquee = makeNode('div', { id: 'egd-selection-marquee', style: { display: 'none' } });

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    fire(type, ev = {}) {
      const event = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...ev,
      };
      for (const fn of winListeners.get(type) || []) fn(event);
      return event;
    },
  };
  const fireViewport = (type, ev = {}) => {
    const event = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      target: viewport,
      ...ev,
    };
    for (const fn of viewport.listeners.get(type) || []) fn(event);
    return event;
  };
  const doc = {
    documentElement: { dataset: {} },
    querySelectorAll: (sel) => layer.querySelectorAll(sel),
    querySelector: (sel) => layer.querySelector(sel),
    getElementById: (id) => cards.find((n) => n.id === id) || null,
  };
  const state = {
    activeTool: 'select',
    panModifier: false,
    panTarget: { x: 0, y: 0 },
    zoomTarget: 1,
    activeEntityId: 'card-3',
    cardFullscreen: cardFullscreenId ? { cardId: cardFullscreenId } : null,
    codex: { boardDrawUi: true },
    expandCanvasSelection: (hits) => hits,
  };
  card3.classList.add('egd-entity-selected', 'egd-entity-active');

  const servicesMock = {
    env: { get: (k) => (k === CanvasMarquee.LEFT_DRAG_PAN_FLAG ? envValue : '') },
    prefs: {
      PREF_BOOL: 128,
      PREF_STRING: 32,
      getPrefType: (k) => {
        if (k !== CanvasMarquee.LEFT_DRAG_PAN_PREF || prefValue === null || prefValue === undefined) return 0;
        if (typeof prefValue === 'boolean') return 128;
        if (typeof prefValue === 'string') return 32;
        return 0;
      },
      getBoolPref: (k, d) => (k === CanvasMarquee.LEFT_DRAG_PAN_PREF && typeof prefValue === 'boolean' ? prefValue : d),
      getStringPref: (k, d) => (k === CanvasMarquee.LEFT_DRAG_PAN_PREF && typeof prefValue === 'string' ? prefValue : d),
    },
  };

  const prevServices = globalThis.Services;
  globalThis.Services = servicesMock;
  try {
    const deps = {
      viewport, layer, marquee, window: win, document: doc, state,
      ChromeUtils: { importESModule: () => CanvasMarquee },
      SurfaceState: { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: (pts) => pts },
      DOCK_ANNOTATION_SELECTOR: '.egd-canvas-shape, .egd-memo-card',
      dockAnnotationsHidden: () => false,
      isCardFullscreen: () => false,
      syncPanModeCursor: () => {},
      scheduleAnimate: () => {},
      finishCanvasLabelEdits: () => false,
      setActiveEntity: (entity) => {
        for (const c of cards) c.classList.remove('egd-entity-selected', 'egd-entity-active');
        if (entity) {
          entity.classList.add('egd-entity-selected', 'egd-entity-active');
          state.activeEntityId = entity.id;
        } else {
          state.activeEntityId = null;
        }
      },
      setSelectedEntities: (entities, active) => {
        for (const c of cards) c.classList.remove('egd-entity-selected', 'egd-entity-active');
        for (const e of entities) e.classList.add('egd-entity-selected');
        if (active) active.classList.add('egd-entity-active');
        state.activeEntityId = active?.id || null;
      },
      boardDrawBegins: () => false,
      activeToolIsShape: () => false,
      shapeTypeForTool: () => 'rect',
      viewportToCanvasPoint: (x, y) => ({ x, y }),
      createCanvasShape: () => makeNode('div', { class: 'egd-canvas-shape' }),
      beginCanvasLabelEdit: () => {},
      updateCanvasPathGeometry: () => {},
      updateCanvasShapeGeometry: () => {},
      markAgendaDirty: () => {},
      readSurfacePref: (key) => {
        if (key !== CanvasMarquee.LEFT_DRAG_PAN_PREF) return null;
        if (typeof prefValue !== 'string') return null;
        try { return JSON.parse(prefValue); } catch { return null; }
      },
    };
    new Function(...Object.keys(deps), block)(...Object.values(deps));
  } finally {
    if (prevServices === undefined) delete globalThis.Services;
    else globalThis.Services = prevServices;
  }

  const runDragSequence = (seq) => {
    const saved = globalThis.Services;
    globalThis.Services = servicesMock;
    try {
      for (const ev of seq.down) fireViewport(ev.type, ev.init);
      const displayAfterDown = marquee.style.display;
      let sawVisibleDuringMove = false;
      let midRect = null;
      for (const step of seq.moves) {
        for (const ev of step.events) win.fire(ev.type, ev.init);
        if (marquee.style.display === 'block') {
          sawVisibleDuringMove = true;
          midRect = {
            left: parseFloat(marquee.style.left),
            top: parseFloat(marquee.style.top),
            width: parseFloat(marquee.style.width),
            height: parseFloat(marquee.style.height),
          };
        }
      }
      const panDraggingBeforeUp = doc.documentElement.dataset.egdPanDragging || null;
      for (const ev of seq.up) win.fire(ev.type, ev.init);
      return {
        displayAfterDown,
        sawVisibleDuringMove,
        displayAfterUp: marquee.style.display,
        midRect,
        panDraggingBeforeUp,
        panTarget: { ...state.panTarget },
        selectedIds: cards.filter((c) => c.classList.contains('egd-entity-selected')).map((c) => c.id),
      };
    } finally {
      if (saved === undefined) delete globalThis.Services;
      else globalThis.Services = saved;
    }
  };

  return { state, marquee, runDragSequence, servicesMock };
}

test('1. normalizeMarqueeDragMode validates accepted aliases and rejects unknown modes', () => {
  assert.deepEqual(MARQUEE_DRAG_MODES, ['auto', 'plain', 'shift']);
  assert.equal(normalizeMarqueeDragMode(), 'auto');
  assert.equal(normalizeMarqueeDragMode(''), 'auto');
  assert.equal(normalizeMarqueeDragMode('AUTO'), 'auto');
  for (const v of ['plain', 'off', 'OFF', 'false', '0']) {
    assert.equal(normalizeMarqueeDragMode(v), 'plain', `alias ${v}`);
  }
  for (const v of ['shift', 'on', 'ON', 'true', '1']) {
    assert.equal(normalizeMarqueeDragMode(v), 'shift', `alias ${v}`);
  }
  assert.throws(() => normalizeMarqueeDragMode('ctrl'), /Invalid marquee drag mode/);
});

test('2. resolveEmptyCanvasMarqueeShift matches EGDeskCanvasMarquee.isLeftDragPanEnabled across env/pref matrix and explicit overrides', () => {
  const envTokens = ['', 'on', 'true', '1', 'yes', 'enabled', 'ON', 'off', 'false', '0', 'no', 'disabled', 'bogus'];
  const prefCases = [undefined, null, false, true, 'on', 'off', '1', '0', 'bogus'];

  for (const envVal of envTokens) {
    for (const prefVal of prefCases) {
      const envReader = { get: (k) => (k === CanvasMarquee.LEFT_DRAG_PAN_FLAG ? envVal : '') };
      const prefsReader = {
        PREF_BOOL: 128,
        PREF_STRING: 32,
        getPrefType: (k) => {
          if (k !== CanvasMarquee.LEFT_DRAG_PAN_PREF || prefVal === undefined || prefVal === null) return 0;
          return typeof prefVal === 'boolean' ? 128 : 32;
        },
        getBoolPref: (k, d) => (k === CanvasMarquee.LEFT_DRAG_PAN_PREF && typeof prefVal === 'boolean' ? prefVal : d),
        getStringPref: (k, d) => (k === CanvasMarquee.LEFT_DRAG_PAN_PREF && typeof prefVal === 'string' ? prefVal : d),
      };
      const expected = CanvasMarquee.isLeftDragPanEnabled({ env: envReader, prefs: prefsReader });
      const fromReaders = resolveEmptyCanvasMarqueeShift({ mode: 'auto', env: envReader, prefs: prefsReader });
      assert.equal(fromReaders.leftDragPanEnabled, expected, `readers env=${envVal} pref=${prefVal}`);
      assert.equal(fromReaders.useShift, expected, `readers useShift env=${envVal} pref=${prefVal}`);

      // Plain Node process.env / plain pref object adapters must match identically.
      const fromPlain = resolveEmptyCanvasMarqueeShift({
        mode: 'auto',
        env: envVal ? { [CanvasMarquee.LEFT_DRAG_PAN_FLAG]: envVal } : {},
        prefs: prefVal !== undefined ? { [CanvasMarquee.LEFT_DRAG_PAN_PREF]: prefVal } : {},
      });
      assert.equal(fromPlain.leftDragPanEnabled, expected, `plain env=${envVal} pref=${prefVal}`);
      assert.equal(fromPlain.useShift, expected, `plain useShift env=${envVal} pref=${prefVal}`);
    }
  }

  // Default OFF when nothing passed
  assert.deepEqual(resolveEmptyCanvasMarqueeShift(), {
    mode: 'auto',
    leftDragPanEnabled: false,
    useShift: false,
    reason: 'auto-left-drag-pan-off',
  });

  // Explicit overrides
  assert.deepEqual(resolveEmptyCanvasMarqueeShift({ mode: 'plain', leftDragPan: true }), {
    mode: 'plain',
    leftDragPanEnabled: true,
    useShift: false,
    reason: 'explicit-plain',
  });
  assert.deepEqual(resolveEmptyCanvasMarqueeShift({ mode: 'shift', leftDragPan: false }), {
    mode: 'shift',
    leftDragPanEnabled: false,
    useShift: true,
    reason: 'explicit-shift',
  });

  // Fullscreen forces plain drag in auto mode (matches uc.js:57984)
  assert.deepEqual(resolveEmptyCanvasMarqueeShift({ mode: 'auto', leftDragPan: true, cardFullscreen: true }), {
    mode: 'auto',
    leftDragPanEnabled: true,
    useShift: false,
    reason: 'auto-fullscreen-off',
  });
});

test('3. Default-OFF event payload identity: useShift=false emits exact unmodified plain-drag init objects', () => {
  const baselineDownPointer = {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 1, clientX: 80, clientY: 80,
  };
  const baselineDownMouse = {
    bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 80, clientY: 80,
  };
  const baselineUpPointer = {
    bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons: 0, clientX: 480, clientY: 260,
  };
  const baselineUpMouse = {
    bubbles: true, cancelable: true, button: 0, buttons: 0, clientX: 480, clientY: 260,
  };

  const seqOff = buildEmptyCanvasMarqueeDragSteps({ startX: 80, startY: 80, endX: 480, endY: 260, steps: 4, useShift: false });
  assert.equal(seqOff.useShift, false);
  assert.deepEqual(seqOff.down[0].init, baselineDownPointer);
  assert.deepEqual(seqOff.down[1].init, baselineDownMouse);
  assert.equal('shiftKey' in seqOff.down[0].init, false, 'OFF path must not inject shiftKey key');
  assert.equal('shiftKey' in seqOff.down[1].init, false, 'OFF path must not inject shiftKey key');
  assert.deepEqual(seqOff.up[0].init, baselineUpPointer);
  assert.deepEqual(seqOff.up[1].init, baselineUpMouse);
  assert.equal(seqOff.moves.length, 4);
  for (const m of seqOff.moves) {
    assert.equal('shiftKey' in m.events[0].init, false);
    assert.equal('shiftKey' in m.events[1].init, false);
  }

  const seqOn = buildEmptyCanvasMarqueeDragSteps({ startX: 80, startY: 80, endX: 480, endY: 260, steps: 4, useShift: true });
  assert.equal(seqOn.useShift, true);
  assert.deepEqual(seqOn.down[0].init, { ...baselineDownPointer, shiftKey: true });
  assert.deepEqual(seqOn.down[1].init, { ...baselineDownMouse, shiftKey: true });
  assert.deepEqual(seqOn.up[0].init, { ...baselineUpPointer, shiftKey: true });
  assert.deepEqual(seqOn.up[1].init, { ...baselineUpMouse, shiftKey: true });
  for (const m of seqOn.moves) {
    assert.equal(m.events[0].init.shiftKey, true);
    assert.equal(m.events[1].init.shiftKey, true);
  }

  assert.throws(() => buildEmptyCanvasMarqueeEventInit({ kind: 'touch' }), /Invalid event kind/);
  assert.throws(() => buildEmptyCanvasMarqueeEventInit({ phase: 'cancel' }), /Invalid event phase/);
});

test('4. Production uc.js pointer handler: auto marquee drag selects identical cards with zero pan for both EGDESK_LEFT_DRAG_PAN OFF and ON', () => {
  // (a) Default OFF
  const hOff = mountProductionPointerBlock({ envValue: '', prefValue: null });
  const rOff = resolveEmptyCanvasMarqueeShift({ mode: 'auto', env: hOff.servicesMock.env, prefs: hOff.servicesMock.prefs });
  assert.equal(rOff.useShift, false);
  const resOff = hOff.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rOff.useShift,
  }));
  assert.equal(resOff.displayAfterDown, 'block', 'OFF: marquee opens on mousedown');
  assert.equal(resOff.sawVisibleDuringMove, true, 'OFF: marquee visible during drag');
  assert.equal(resOff.displayAfterUp, 'none', 'OFF: marquee closes on mouseup');
  assert.deepEqual(resOff.midRect, { left: 80, top: 80, width: 400, height: 180 });
  assert.equal(resOff.panDraggingBeforeUp, null, 'OFF: no pan dragging');
  assert.deepEqual(resOff.panTarget, { x: 0, y: 0 }, 'OFF: zero canvas pan');
  assert.deepEqual(resOff.selectedIds, ['card-1', 'card-2'], 'OFF: selects covered cards');

  // (b) ON via env EGDESK_LEFT_DRAG_PAN=on
  const hEnvOn = mountProductionPointerBlock({ envValue: 'on', prefValue: null });
  const rEnvOn = resolveEmptyCanvasMarqueeShift({ mode: 'auto', env: hEnvOn.servicesMock.env, prefs: hEnvOn.servicesMock.prefs });
  assert.equal(rEnvOn.useShift, true);
  const resEnvOn = hEnvOn.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rEnvOn.useShift,
  }));
  assert.deepEqual(resEnvOn, resOff, 'ON (env) auto Shift+drag must match OFF marquee result byte-for-byte');

  // (c) ON via bool pref egdesk.leftDragPan=true + Shift keydown (panModifier=true)
  const hPrefOn = mountProductionPointerBlock({ envValue: '', prefValue: true });
  hPrefOn.state.panModifier = true;
  const rPrefOn = resolveEmptyCanvasMarqueeShift({ mode: 'auto', env: hPrefOn.servicesMock.env, prefs: hPrefOn.servicesMock.prefs });
  assert.equal(rPrefOn.useShift, true);
  const resPrefOn = hPrefOn.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rPrefOn.useShift,
  }));
  assert.deepEqual(resPrefOn, resOff, 'ON (pref + panModifier) auto Shift+drag must match OFF marquee result');

  // (d) ON + cardFullscreen active -> auto mode uses plain drag (uc.js disables leftDragPan in fullscreen)
  const hFs = mountProductionPointerBlock({ envValue: 'on', cardFullscreenId: 'card-1' });
  const rFs = resolveEmptyCanvasMarqueeShift({
    mode: 'auto',
    env: hFs.servicesMock.env,
    prefs: hFs.servicesMock.prefs,
    cardFullscreen: true,
  });
  assert.equal(rFs.useShift, false);
  const resFs = hFs.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rFs.useShift,
  }));
  assert.deepEqual(resFs, resOff, 'ON + fullscreen falls back cleanly to plain marquee drag');
});

test('5. Negative & mutation controls: proves pre-fix plain drag fails when ON, and blind Shift+panModifier fails when OFF', () => {
  // Negative control 1 (pre-fix harness mutation): plain drag when EGDESK_LEFT_DRAG_PAN=on pans instead of selecting
  const hOn = mountProductionPointerBlock({ envValue: 'on' });
  const rBrokenPlain = resolveEmptyCanvasMarqueeShift({ mode: 'plain', env: hOn.servicesMock.env });
  assert.equal(rBrokenPlain.useShift, false);
  const resBrokenPlain = hOn.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rBrokenPlain.useShift,
  }));
  assert.equal(resBrokenPlain.displayAfterDown, 'none', 'Mutation control: plain drag under ON never opens marquee');
  assert.equal(resBrokenPlain.sawVisibleDuringMove, false, 'Mutation control: marquee never visible');
  assert.deepEqual(resBrokenPlain.selectedIds, [], 'Mutation control: 0 cards selected (reproduces allflags4 step 16)');
  assert.equal(resBrokenPlain.panDraggingBeforeUp, 'true', 'Mutation control: canvas enters pan drag');
  assert.deepEqual(resBrokenPlain.panTarget, { x: 400, y: 180 }, 'Mutation control: canvas pans instead of selecting');

  // Negative control 2 (blind always-Shift mutation): Shift+panModifier under OFF pans instead of selecting
  const hOff = mountProductionPointerBlock({ envValue: '' });
  hOff.state.panModifier = true; // real Shift keydown sets panModifier=true in uc.js
  const rBlindShift = resolveEmptyCanvasMarqueeShift({ mode: 'shift', env: hOff.servicesMock.env });
  assert.equal(rBlindShift.useShift, true);
  const resBlindShift = hOff.runDragSequence(buildEmptyCanvasMarqueeDragSteps({
    startX: 80, startY: 80, endX: 480, endY: 260, steps: 10, useShift: rBlindShift.useShift,
  }));
  assert.equal(resBlindShift.displayAfterDown, 'none', 'Mutation control: Shift+panModifier under OFF never opens marquee');
  assert.deepEqual(resBlindShift.selectedIds, [], 'Mutation control: 0 cards selected (pan deselects instead of marquee-selecting card-1/card-2)');
  assert.equal(resBlindShift.panDraggingBeforeUp, 'true', 'Mutation control: Shift under OFF pans canvas');
  assert.deepEqual(resBlindShift.panTarget, { x: 400, y: 180 }, 'Mutation control: canvas pans when blindly forcing Shift under OFF');
});

test('6. buildChromeDetectLeftDragPanScript matches EGDeskCanvasMarquee.isLeftDragPanEnabled on both module and fallback paths', () => {
  const script = buildChromeDetectLeftDragPanScript();
  const runInChrome = ({ withModule = true, envVal = '', prefType = 0, boolVal = false, strVal = '', cardFullscreen = false } = {}) => {
    const services = {
      env: { get: (k) => (k === 'EGDESK_LEFT_DRAG_PAN' ? envVal : '') },
      prefs: {
        PREF_BOOL: 128,
        PREF_STRING: 32,
        getPrefType: (k) => (k === 'egdesk.leftDragPan' ? prefType : 0),
        getBoolPref: (k, d) => (k === 'egdesk.leftDragPan' ? boolVal : d),
        getStringPref: (k, d) => (k === 'egdesk.leftDragPan' ? strVal : d),
      },
    };
    const ChromeUtils = {
      importESModule(uri) {
        if (uri.includes('Services.sys.mjs')) return { Services: services };
        if (withModule && uri.includes('EGDeskCanvasMarquee.sys.mjs')) return CanvasMarquee;
        throw new Error('module unavailable');
      },
    };
    const win = { __egdesk: { state: { cardFullscreen: cardFullscreen ? { cardId: 'card-1' } : null } } };
    const doc = { documentElement: { classList: { contains: (c) => cardFullscreen && c === 'egd-card-fullscreen' } } };
    return new Function('globalThis', 'ChromeUtils', 'window', 'document', `return ${script};`)(
      { Services: services },
      ChromeUtils,
      win,
      doc,
    );
  };

  for (const withModule of [true, false]) {
    const tag = withModule ? 'module' : 'fallback';
    assert.deepEqual(runInChrome({ withModule }), {
      enabled: false, cardFullscreen: false, effective: false, source: withModule ? 'module' : 'default-off',
    }, `${tag}: default off`);
    assert.equal(runInChrome({ withModule, envVal: 'on' }).effective, true, `${tag}: env on`);
    assert.equal(runInChrome({ withModule, envVal: 'off', prefType: 128, boolVal: true }).effective, false, `${tag}: env off overrides pref on`);
    assert.equal(runInChrome({ withModule, prefType: 128, boolVal: true }).effective, true, `${tag}: bool pref true`);
    assert.equal(runInChrome({ withModule, prefType: 32, strVal: 'on' }).effective, true, `${tag}: string pref "on"`);
    assert.equal(runInChrome({ withModule, prefType: 32, strVal: '"on"' }).effective, true, `${tag}: JSON string pref "\\"on\\""`);
    assert.deepEqual(runInChrome({ withModule, envVal: 'on', cardFullscreen: true }), {
      enabled: true, cardFullscreen: true, effective: false, source: withModule ? 'module' : 'env',
    }, `${tag}: cardFullscreen disables effective leftDragPan`);
  }
});
