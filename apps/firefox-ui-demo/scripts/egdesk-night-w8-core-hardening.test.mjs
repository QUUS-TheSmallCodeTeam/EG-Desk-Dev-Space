import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';
import * as DragSnap from '../overlay/resources/EGDeskDragSnap.sys.mjs';
import * as EdgePan from '../overlay/resources/EGDeskEdgePan.sys.mjs';
import * as TextSanitizer from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { sanitizeCanvasContext } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import { createLocalQuotaWindowStore } from '../helper/resource-utilization.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SURFACE_JS_PATH = path.join(REPO_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const LAUNCHER_SH_PATH = path.join(REPO_ROOT, 'scripts/run-firefox-mcp-target.sh');
const surfaceJs = fs.readFileSync(SURFACE_JS_PATH, 'utf8');
const launcherSh = fs.readFileSync(LAUNCHER_SH_PATH, 'utf8');

function extractFunctionSource(source, name) {
  const sig = `  function ${name}(`;
  const start = source.indexOf(sig);
  assert.ok(start >= 0, `Could not find ${sig}`);
  let parenDepth = 0;
  let paramsEnd = -1;
  for (let i = start + sig.length - 1; i < source.length; i += 1) {
    if (source[i] === '(') parenDepth += 1;
    else if (source[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        paramsEnd = i;
        break;
      }
    }
  }
  assert.ok(paramsEnd > start, `Could not find parameter list end for ${name}`);
  const openBrace = source.indexOf('{', paramsEnd);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inSingle) {
      if (ch === '\\') escaped = true;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '\\') escaped = true;
      else if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unterminated function ${name}`);
}

function createFakeDom() {
  const byId = new Map();
  const winListeners = new Map();
  let rafSeq = 0;
  const rafQueue = new Map();

  function makeClassList(node) {
    const set = new Set();
    return {
      add(...cls) { cls.forEach(c => c && set.add(c)); },
      remove(...cls) { cls.forEach(c => set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c);
          return true;
        }
        if (force) set.add(c);
        else set.delete(c);
        return Boolean(force);
      },
      contains(c) { return set.has(c); },
      toString() { return Array.from(set).join(' '); },
      _set: set,
    };
  }

  function matchesSimpleSelector(node, sel) {
    const trimmed = sel.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('#')) return node.id === trimmed.slice(1);
    if (trimmed.startsWith('.')) {
      const classes = trimmed.split('.').filter(Boolean);
      return classes.every(c => node.classList.contains(c));
    }
    const attrMatch = trimmed.match(/^\[([^\]=]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = node.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return node.tagName.toLowerCase() === trimmed.toLowerCase();
  }

  function matchesSelector(node, selector) {
    return String(selector || '')
      .split(',')
      .some(part => matchesSimpleSelector(node, part));
  }

  function makeElement(tag = 'div') {
    const attrs = new Map();
    const listeners = new Map();
    const classList = makeClassList();
    const styleProps = new Map();
    const style = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'setProperty') return (k, v) => styleProps.set(k, String(v));
        if (prop === 'removeProperty') return (k) => styleProps.delete(k);
        if (prop === 'getPropertyValue') return (k) => styleProps.get(k) || '';
        return styleProps.get(String(prop)) ?? '';
      },
      set(_t, prop, value) {
        styleProps.set(String(prop), value == null ? '' : String(value));
        return true;
      },
    });

    const node = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      _id: '',
      get id() { return this._id; },
      set id(val) {
        if (this._id && byId.get(this._id) === this) byId.delete(this._id);
        this._id = String(val || '');
        if (this._id) byId.set(this._id, this);
      },
      get className() { return classList.toString(); },
      set className(val) {
        classList._set.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach(c => classList.add(c));
      },
      classList,
      style,
      dataset: {},
      children: [],
      parentNode: null,
      hidden: false,
      textContent: '',
      value: '',
      get isConnected() {
        let cur = this;
        while (cur) {
          if (cur === doc.documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild?.(child);
        }
        child.parentNode = this;
        this.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      prepend(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== this) {
          child.parentNode.removeChild?.(child);
        }
        child.parentNode = this;
        this.children.unshift(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      after(sibling) {
        if (!this.parentNode || !sibling) return;
        sibling.parentNode = this.parentNode;
        const idx = this.parentNode.children.indexOf(this);
        this.parentNode.children.splice(idx + 1, 0, sibling);
        if (sibling.id) byId.set(sibling.id, sibling);
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        if (k === 'class') return this.className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase());
          delete this.dataset[camel];
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      closest(selector) {
        let cur = this;
        while (cur) {
          if (matchesSelector(cur, selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      querySelectorAll(selector) {
        const out = [];
        const walk = (root) => {
          for (const child of root.children) {
            if (matchesSelector(child, selector)) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const eventObj = {
          target: this,
          currentTarget: this,
          defaultPrevented: false,
          preventDefault() { this.defaultPrevented = true; },
          stopPropagation() { this.propagationStopped = true; },
          ...ev,
        };
        for (const fn of Array.from(listeners.get(eventObj.type) || [])) {
          fn(eventObj);
        }
        return !eventObj.defaultPrevented;
      },
      getBoundingClientRect() {
        const left = Number.parseFloat(this.style.left) || 0;
        const top = Number.parseFloat(this.style.top) || 0;
        const width = Number.parseFloat(this.style.width) || 320;
        const height = Number.parseFloat(this.style.height) || 240;
        return { left, top, right: left + width, bottom: top + height, width, height };
      },
    };
    return node;
  }

  const docListeners = new Map();
  const doc = {
    documentElement: null,
    defaultView: null,
    createElement: (tag) => makeElement(tag),
    createElementNS: (_ns, tag) => makeElement(tag),
    getElementById: (id) => {
      const hit = byId.get(id) || null;
      return hit && hit.isConnected ? hit : null;
    },
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const eventObj = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...ev,
      };
      for (const fn of Array.from(docListeners.get(eventObj.type) || [])) {
        fn(eventObj);
      }
      return !eventObj.defaultPrevented;
    },
  };
  doc.documentElement = makeElement('html');

  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    document: doc,
    getComputedStyle: (node) => ({
      display: node?.style?.display || 'block',
      visibility: node?.style?.visibility || 'visible',
      opacity: node?.style?.opacity || '1',
    }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const eventObj = {
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.propagationStopped = true; },
        ...ev,
      };
      for (const fn of Array.from(winListeners.get(eventObj.type) || [])) {
        fn(eventObj);
      }
      return !eventObj.defaultPrevented;
    },
    requestAnimationFrame(fn) {
      rafSeq += 1;
      rafQueue.set(rafSeq, fn);
      return rafSeq;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    flushRaf(ts = 16) {
      const items = Array.from(rafQueue.values());
      rafQueue.clear();
      for (const fn of items) fn(ts);
    },
  };

  doc.defaultView = win;
  return { doc, win };
}

test('P1 #1: focusStageCleanup clears secondary pane active attr on normal exit AND syncCardFullscreenLayout cleans secondary card on primary disconnect', () => {
  const { doc } = createFakeDom();
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(layer);

  const primaryCard = doc.createElement('article');
  primaryCard.id = 'card-primary';
  primaryCard.className = 'egd-canvas-card egd-card-fullscreen egd-card-focus-framed';
  layer.appendChild(primaryCard);

  const secondCard = doc.createElement('article');
  secondCard.id = 'card-secondary';
  secondCard.className = `egd-canvas-card ${FocusStage.FOCUS_SPLIT_SECONDARY_CLASS}`;
  secondCard.style.left = '720px';
  secondCard.style.top = '0px';
  secondCard.style.width = '720px';
  secondCard.style.height = '900px';
  secondCard.style.maxWidth = 'none';
  secondCard.style.maxHeight = 'none';
  secondCard.setAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR, 'true');
  layer.appendChild(secondCard);

  const sideDockPanel = doc.createElement('aside');
  sideDockPanel.id = 'egd-side-dock';
  sideDockPanel.setAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR, 'true');
  doc.documentElement.appendChild(sideDockPanel);

  const appliedRects = [];
  const state = {
    cardFullscreen: null,
    surface: { initialBrowserFocus: false },
  };
  const cleanupSrc = extractFunctionSource(surfaceJs, 'focusStageCleanup');
  const syncSrc = extractFunctionSource(surfaceJs, 'syncCardFullscreenLayout');
  const api = new Function(
    'document', 'state', 'FocusStage', 'focusStageAnimator', 'sideDockInstance',
    'applyCardRect', 'syncSideDockTriggers', 'syncViewportAgendaRail',
    `${cleanupSrc}\n${syncSrc}\nreturn { focusStageCleanup, syncCardFullscreenLayout };`,
  )(
    doc,
    state,
    FocusStage,
    { cancel() {} },
    { getElement: () => sideDockPanel },
    (node, rect) => {
      appliedRects.push({ id: node.id, rect });
      node.style.left = rect.left;
      node.style.top = rect.top;
      node.style.width = rect.width;
      node.style.height = rect.height;
    },
    () => {},
    () => {},
  );

  // 1a. Primary card disconnects while Focus Split is active -> syncCardFullscreenLayout passes fullscreen to focusStageCleanup
  state.cardFullscreen = {
    cardId: primaryCard.id,
    mode: 'focus',
    split: {
      cardId: secondCard.id,
      rect: { left: '300px', top: '120px', width: '480px', height: '360px' },
      _savedMaxWidth: '900px',
      _savedMaxHeight: '700px',
      activePane: 'secondary',
    },
  };
  primaryCard.remove();
  api.syncCardFullscreenLayout();

  assert.equal(state.cardFullscreen, null, 'cardFullscreen cleared on primary disconnect');
  assert.equal(secondCard.classList.contains(FocusStage.FOCUS_SPLIT_SECONDARY_CLASS), false, 'secondary split class cleared so card remains draggable');
  assert.equal(secondCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null, 'stale data-focus-pane-active cleared on secondary card');
  assert.equal(sideDockPanel.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null, 'stale data-focus-pane-active cleared on side-dock');
  assert.equal(secondCard.style.left, '300px');
  assert.equal(secondCard.style.width, '480px');
  assert.equal(secondCard.style.maxWidth, '900px');
  assert.equal(secondCard.style.maxHeight, '700px');
  assert.equal(appliedRects.length, 1);

  // 1b. Normal focusStageCleanup(primaryCard, fullscreen) also clears data-focus-pane-active on splitSecondCard
  layer.appendChild(primaryCard);
  secondCard.classList.add(FocusStage.FOCUS_SPLIT_SECONDARY_CLASS);
  secondCard.setAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR, 'true');
  const normalFullscreen = {
    cardId: primaryCard.id,
    mode: 'focus',
    _focusStageApplied: true,
    _savedMaxWidth: '800px',
    _savedMaxHeight: '600px',
    split: {
      cardId: secondCard.id,
      rect: { left: '320px', top: '140px', width: '500px', height: '380px' },
      _savedMaxWidth: '',
      _savedMaxHeight: '',
      activePane: 'secondary',
    },
  };
  api.focusStageCleanup(primaryCard, normalFullscreen);
  assert.equal(secondCard.classList.contains(FocusStage.FOCUS_SPLIT_SECONDARY_CLASS), false);
  assert.equal(secondCard.getAttribute(FocusStage.FOCUS_SPLIT_ACTIVE_PANE_ATTR), null, 'normal Focus Split exit clears data-focus-pane-active on secondary card');
  assert.equal(secondCard.style.width, '500px');
});

test('P1 #2: enterFocusSplit cleanly un-minimizes .egd-card-collapsed secondary cards before recording pre-split rect', () => {
  const { doc } = createFakeDom();
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(layer);

  const primaryCard = doc.createElement('article');
  primaryCard.id = 'card-main';
  primaryCard.className = 'egd-canvas-card';
  layer.appendChild(primaryCard);

  const shellCard = doc.createElement('article');
  shellCard.id = 'card-min-shell';
  shellCard.className = 'egd-canvas-card egd-card-collapsed';
  shellCard.style.left = '200px';
  shellCard.style.top = '100px';
  shellCard.style.width = '96px';
  shellCard.style.height = '96px';
  let shellExpandCalls = 0;
  shellCard._deskWindowShell = {
    isCollapsed: () => shellCard.classList.contains('egd-card-collapsed'),
    setCollapsed(next, opts) {
      shellExpandCalls += 1;
      assert.equal(next, false);
      assert.equal(opts?.quiet, true);
      shellCard.classList.remove('egd-card-collapsed');
      shellCard.style.width = '640px';
      shellCard.style.height = '480px';
    },
  };
  layer.appendChild(shellCard);

  const settingsCard = doc.createElement('article');
  settingsCard.id = 'card-min-settings';
  settingsCard.className = 'egd-canvas-card egd-card-collapsed';
  settingsCard.style.left = '260px';
  settingsCard.style.top = '140px';
  settingsCard.style.width = '96px';
  settingsCard.style.height = '96px';
  let settingsExpandCalls = 0;
  settingsCard._setWindowCollapsed = (next, opts) => {
    settingsExpandCalls += 1;
    assert.equal(next, false);
    assert.equal(opts?.quiet, true);
    settingsCard.classList.remove('egd-card-collapsed');
    settingsCard.style.width = '560px';
    settingsCard.style.height = '420px';
  };
  layer.appendChild(settingsCard);

  const bareCollapsedCard = doc.createElement('article');
  bareCollapsedCard.id = 'card-min-bare';
  bareCollapsedCard.className = 'egd-canvas-card egd-card-collapsed';
  bareCollapsedCard.style.left = '300px';
  bareCollapsedCard.style.top = '180px';
  bareCollapsedCard.style.width = '96px';
  bareCollapsedCard.style.height = '96px';
  layer.appendChild(bareCollapsedCard);

  const state = {
    cardFullscreen: { cardId: primaryCard.id, mode: 'focus', split: null },
    surface: { initialBrowserFocus: false },
  };
  let tileSyncCalls = 0;
  const enterSrc = extractFunctionSource(surfaceJs, 'enterFocusSplit');
  const enterFocusSplit = new Function(
    'state', 'FocusStage', 'unpinCardBeforeFullscreen', 'exitFocusSplit',
    'getCardRect', 'syncCardFullscreenLayout', 'syncCardMinimizedTile',
    `${enterSrc}\nreturn enterFocusSplit;`,
  )(
    state,
    FocusStage,
    () => {},
    () => { state.cardFullscreen.split = null; },
    (node) => ({ left: node.style.left, top: node.style.top, width: node.style.width, height: node.style.height }),
    () => {},
    (node, collapsed) => {
      tileSyncCalls += 1;
      assert.equal(collapsed, false);
      node.style.width = '520px';
      node.style.height = '390px';
    },
  );

  // 2a. DeskWindowShell collapsed card un-minimizes and saves full 640x480 rect (never 96x96)
  assert.equal(enterFocusSplit(shellCard), true);
  assert.equal(shellExpandCalls, 1);
  assert.equal(shellCard.classList.contains('egd-card-collapsed'), false);
  assert.deepEqual(state.cardFullscreen.split.rect, { left: '200px', top: '100px', width: '640px', height: '480px' });

  // 2b. _setWindowCollapsed card un-minimizes cleanly
  assert.equal(enterFocusSplit(settingsCard), true);
  assert.equal(settingsExpandCalls, 1);
  assert.equal(settingsCard.classList.contains('egd-card-collapsed'), false);
  assert.deepEqual(state.cardFullscreen.split.rect, { left: '260px', top: '140px', width: '560px', height: '420px' });

  // 2c. Bare collapsed card fallback removes class and calls syncCardMinimizedTile(card, false)
  assert.equal(enterFocusSplit(bareCollapsedCard), true);
  assert.equal(tileSyncCalls, 1);
  assert.equal(bareCollapsedCard.classList.contains('egd-card-collapsed'), false);
  assert.deepEqual(state.cardFullscreen.split.rect, { left: '300px', top: '180px', width: '520px', height: '390px' });
});

test('P1 #3: spatialBriefEmptyHintObserver sets flag only after observe() succeeds and disconnects cleanly in teardownWave34Runtimes()', () => {
  const { doc, win } = createFakeDom();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(canvasLayer);

  let shouldThrowObserve = true;
  const createdObservers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.observed = [];
      this.disconnected = false;
      createdObservers.push(this);
    }
    observe(target, opts) {
      if (shouldThrowObserve) throw new Error('transient observe error');
      this.observed.push({ target, opts });
    }
    disconnect() {
      this.disconnected = true;
    }
  }

  const ensureSrc = extractFunctionSource(surfaceJs, 'ensureSpatialBriefLayer');
  const teardownSrc = extractFunctionSource(surfaceJs, 'teardownWave34Runtimes');
  let hintSyncCount = 0;
  const api = new Function(
    'document', 'window', 'MutationObserver', 'el', 'syncEmptyCanvasHint',
    `let spatialBriefLayerEl = null;
     let spatialBriefEmptyHintObserver = null;
     let wave34UnloadBound = true;
     let spatialCardEdgeRefreshRaf = 0;
     let preziArcPlayerInstance = null;
     let spatialBriefControllerInstance = null;
     let agentCameraFollowInstance = null;
     let entityFramesRuntime = null;
     let cardDragSnapRuntime = null;
     ${ensureSrc}
     ${teardownSrc}
     return {
       ensureSpatialBriefLayer,
       teardownWave34Runtimes,
       getObserver: () => spatialBriefEmptyHintObserver,
     };`,
  )(
    doc,
    win,
    FakeMutationObserver,
    (tag, attrs = {}) => {
      const node = doc.createElement(tag);
      if (attrs.id) node.id = attrs.id;
      if (attrs.class) node.className = attrs.class;
      return node;
    },
    () => { hintSyncCount += 1; },
  );

  // First call: observe() throws -> _egdEmptyHintObserved stays false/falsy
  const layerEl = api.ensureSpatialBriefLayer(canvasLayer);
  assert.ok(layerEl);
  assert.notEqual(layerEl._egdEmptyHintObserved, true, 'flag must NOT be set when observe() throws');
  assert.equal(api.getObserver(), null);

  // Subsequent retry on the same canvasLayer succeeds and attaches observer
  shouldThrowObserve = false;
  const layerEl2 = api.ensureSpatialBriefLayer(canvasLayer);
  assert.equal(layerEl2, layerEl);

  assert.equal(layerEl2._egdEmptyHintObserved, true, 'flag set only after observe() succeeds');
  const activeObs = api.getObserver();
  assert.ok(activeObs, 'observer handle stored');
  assert.equal(activeObs.disconnected, false);

  // Teardown disconnects observer, nulls handle, clears _egdEmptyHintObserved
  api.teardownWave34Runtimes();
  assert.equal(activeObs.disconnected, true, 'teardownWave34Runtimes disconnects spatialBriefEmptyHintObserver');
  assert.equal(api.getObserver(), null, 'observer handle nulled after teardown');
  assert.equal(layerEl2._egdEmptyHintObserved, false, '_egdEmptyHintObserved cleared on teardown');
  assert.ok(hintSyncCount >= 1);
});

test('P2 #1: SPACE_PAN_BLOCKED_SELECTOR covers all interactive ARIA roles, summary, and plaintext-only contenteditable', () => {
  const selMatch = surfaceJs.match(/const SPACE_PAN_BLOCKED_SELECTOR\s*=\s*'([^']+)'/);
  assert.ok(selMatch, 'SPACE_PAN_BLOCKED_SELECTOR must exist');
  const tokens = selMatch[1].split(',').map(s => s.trim());
  for (const required of [
    '[role="link"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[role="option"]',
    '[role="combobox"]',
    '[role="searchbox"]',
    'summary',
    '[contenteditable="plaintext-only"]',
    '.egd-minimized-tile',
    '.egd-brief-spatial-node',
  ]) {
    assert.ok(tokens.includes(required), `SPACE_PAN_BLOCKED_SELECTOR missing ${required}`);
  }
});

test('P2 #2: EGDeskBriefSpatialCanvas standalone resolveChatDropTarget skips docked .egd-chat-card when dock is open on non-chat tab', () => {
  const { doc, win } = createFakeDom();
  const hostEl = doc.createElement('div');
  hostEl.id = 'egd-spatial-brief-layer';
  doc.documentElement.appendChild(hostEl);

  // Open, uncollapsed Side-Dock showing Ontology tab, with a docked .egd-chat-card descendant inside
  const sideDock = doc.createElement('aside');
  sideDock.id = 'egd-side-dock';
  sideDock.getBoundingClientRect = () => ({ left: 1000, top: 0, right: 1440, bottom: 900, width: 440, height: 900 });

  const ontologyPane = doc.createElement('article');
  ontologyPane.className = 'egd-ontology-card egd-side-dock-card egd-side-dock-active-pane';
  ontologyPane.getBoundingClientRect = () => ({ left: 1000, top: 40, right: 1440, bottom: 900, width: 440, height: 860 });
  sideDock.appendChild(ontologyPane);

  // Even if a docked chat card lacks hidden=true (e.g. offscreen or CSS-tabbed), standalone fallback MUST skip it!
  const dockedChatCard = doc.createElement('article');
  dockedChatCard.id = 'egd-chat-docked';
  dockedChatCard.className = 'egd-canvas-card egd-chat-card egd-side-dock-card';
  dockedChatCard.getBoundingClientRect = () => ({ left: 1000, top: 40, right: 1440, bottom: 900, width: 440, height: 860 });
  sideDock.appendChild(dockedChatCard);
  doc.documentElement.appendChild(sideDock);

  // Standalone canvas chat card outside Side-Dock
  const standaloneChat = doc.createElement('article');
  standaloneChat.id = 'egd-chat-canvas';
  standaloneChat.className = 'egd-canvas-card egd-chat-card';
  standaloneChat.getBoundingClientRect = () => ({ left: 50, top: 500, right: 450, bottom: 860, width: 400, height: 360 });
  doc.documentElement.appendChild(standaloneChat);

  const discussed = [];
  const ctrl = createSpatialBriefController({
    document: doc,
    window: win,
    worldLayer: hostEl,
    // Intentionally omit findChatDropTarget to exercise the standalone fallback!
    clientToWorld: (x, y) => ({ x, y }),
    onContinueInChat: (payload) => discussed.push(payload),
  });

  const expanded = ctrl.expand({
    id: 'brief-drop-test',
    title: 'Drop Guard Brief',
    blocks: [{ id: 'b1', type: 'hero', headline: 'Guard', lead: 'Test' }],
  }, { originX: 100, originY: 100 });
  assert.equal(expanded.ok, true);

  const frameHeader = hostEl.querySelector('.egd-brief-spatial-frame-header');
  assert.ok(frameHeader, 'spatial brief frame header rendered');

  // Drag over open non-chat Side-Dock -> MUST NOT highlight or drop onto dockedChatCard
  frameHeader.dispatchEvent({ type: 'mousedown', button: 0, clientX: 140, clientY: 120, target: frameHeader });
  doc.dispatchEvent({ type: 'mousemove', clientX: 1150, clientY: 320 });
  assert.equal(sideDock.classList.contains('egd-chat-drop-active'), false, 'non-chat Side-Dock does not glow');
  assert.equal(dockedChatCard.classList.contains('egd-chat-drop-active'), false, 'docked .egd-chat-card skipped in standalone fallback');
  doc.dispatchEvent({ type: 'mouseup', clientX: 1150, clientY: 320 });
  assert.equal(discussed.length, 0, 'dropping over non-chat Side-Dock does not trigger chat drop');

  // Drag over standalone canvas .egd-chat-card -> STILL matches and triggers onContinueInChat
  frameHeader.dispatchEvent({ type: 'mousedown', button: 0, clientX: 140, clientY: 120, target: frameHeader });
  doc.dispatchEvent({ type: 'mousemove', clientX: 200, clientY: 640 });
  assert.equal(standaloneChat.classList.contains('egd-chat-drop-active'), true, 'standalone canvas .egd-chat-card still glows');
  doc.dispatchEvent({ type: 'mouseup', clientX: 200, clientY: 640 });
  assert.equal(discussed.length, 1, 'standalone canvas .egd-chat-card triggers discuss callback');
  ctrl.dispose();
});

test('P2 #3 & P2 #4: Entity Frame Drag-to-Chat supports Alt/Escape cancel + .egd-card-dragging-over-chat lift, and calm Korean fallbacks replace raw IDs', () => {
  const { doc, win } = createFakeDom();
  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  // Side-Dock with active Chat pane
  const sideDockEl = doc.createElement('aside');
  sideDockEl.id = 'egd-side-dock';
  sideDockEl.getBoundingClientRect = () => ({ left: 1020, top: 0, right: 1440, bottom: 900, width: 420, height: 900 });
  const dockChatCard = doc.createElement('article');
  dockChatCard.id = 'egd-chat-dock-ef';
  dockChatCard.className = 'egd-canvas-card egd-chat-card egd-side-dock-card egd-side-dock-active-pane';
  dockChatCard.getBoundingClientRect = () => ({ left: 1020, top: 40, right: 1440, bottom: 900, width: 420, height: 860 });
  const dockInput = doc.createElement('textarea');
  dockInput.className = 'egd-codex-input';
  dockInput.focus = () => {};
  dockInput.setSelectionRange = () => {};
  dockChatCard.appendChild(dockInput);
  sideDockEl.appendChild(dockChatCard);
  doc.documentElement.appendChild(sideDockEl);

  const state = {
    pan: { x: 0, y: 0 },
    zoom: 1,
    panModifier: false,
    canvasGroups: [],
    cardFullscreen: null,
    codex: { chatCardEntityId: dockChatCard.id },
    setCanvasPanTarget: (nextPan) => { state.pan = { ...nextPan }; },
    sideDock: {
      getElement: () => sideDockEl,
      getSide: () => 'right',
      reservedWidth: () => 420,
      isVisible: () => true,
      listEntries: () => [{ id: dockChatCard.id, kind: 'chat' }],
      setCollapsed: () => {},
      selectTab: () => {},
    },
    agentCameraFollow: { onUserInput: () => {} },
  };

  // Install cardDragToChat via real installCardDragSnapAndEdgePan
  const findDropTargetSrc = extractFunctionSource(surfaceJs, 'findSurfaceChatDropTarget');
  const dragSnapSrc = extractFunctionSource(surfaceJs, 'installCardDragSnapAndEdgePan');
  const installDragSnap = new Function(
    'window', 'document', 'state', 'DragSnap', 'EdgePan', 'TextSanitizer', 'CanvasLayout',
    'isCardFullscreen', 'persistentEntityGeometry', 'applyPersistentEntityGeometry',
    'enterCardFocusView', 'pinCardToSideDock', 'sideDockReservedInsetsNow',
    `let cardDragSnapRuntime = null;\n${findDropTargetSrc}\n${dragSnapSrc}\nreturn installCardDragSnapAndEdgePan;`,
  )(
    win, doc, state, DragSnap, EdgePan, TextSanitizer, { expandCanvasGroupSelection: (_g, ids) => ids },
    () => false,
    (node) => ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 400,
      height: Number.parseFloat(node.style.height) || 300,
    }),
    (node, geom) => {
      if (geom.x !== undefined) node.style.left = `${geom.x}px`;
      if (geom.y !== undefined) node.style.top = `${geom.y}px`;
    },
    () => {},
    () => {},
    () => ({ left: 0, right: 420 }),
  );
  installDragSnap(viewport, layer);

  // P2 #4: Calm Korean fallback titles (never raw internal frameId / card.id)
  const untitledFrame = doc.createElement('section');
  untitledFrame.className = 'egd-entity-frame';
  untitledFrame.setAttribute('data-frame-id', 'ef-internal-99');
  const framePrompt = state.cardDragToChat.buildCardPrompt(untitledFrame, { frameId: 'ef-internal-99' });
  assert.ok(framePrompt.includes('선택한 영역'), 'untitled Entity Frame uses calm Korean fallback');
  assert.equal(framePrompt.includes('ef-internal-99'), false, 'raw frameId must not leak into prompt');

  const untitledCard = doc.createElement('article');
  untitledCard.id = 'egd-card-internal-42';
  untitledCard.className = 'egd-canvas-card';
  const cardPrompt = state.cardDragToChat.buildCardPrompt(untitledCard);
  assert.ok(cardPrompt.includes('선택한 카드'), 'untitled card uses calm Korean fallback');
  assert.equal(cardPrompt.includes('egd-card-internal-42'), false, 'raw card.id must not leak into prompt');

  // Night W12 UX: File card Drag-to-Chat prefills active open filename + workspace cleanly without leaking /Users/ or secrets
  const makeFileCard = ({ rootTitle = 'eg-qa-nsim11-ws', openFile = '', detailTitle = '', filePath = '', snippet = '' } = {}) => {
    const card = doc.createElement('article');
    card.id = 'egd-file-card-w12';
    card.className = 'egd-canvas-card egd-file-card';
    card.dataset.deskWindowKind = 'file';
    if (rootTitle) {
      const rootEl = doc.createElement('strong');
      rootEl.className = 'egd-file-card-title';
      rootEl.textContent = rootTitle;
      card.appendChild(rootEl);
    }
    const modeTab = doc.createElement('button');
    modeTab.className = 'egdesk-file-tab';
    modeTab.dataset.tab = 'files';
    modeTab.setAttribute('aria-selected', 'true');
    modeTab.textContent = '파일';
    card.appendChild(modeTab);
    if (openFile) {
      const openEl = doc.createElement('h2');
      openEl.className = 'egdesk-file-title';
      openEl.textContent = openFile;
      card.appendChild(openEl);
    }
    if (detailTitle) {
      const detailEl = doc.createElement('span');
      detailEl.className = 'egd-file-card-detail-title';
      detailEl.textContent = detailTitle;
      card.appendChild(detailEl);
    }
    if (filePath) card.dataset.filePath = filePath;
    if (snippet) card._fileSnippet = snippet;
    return card;
  };

  // 1. Open file release-plan.md inside eg-qa-nsim11-ws -> [파일: release-plan.md (eg-qa-nsim11-ws)]
  const openFileCard = makeFileCard({ rootTitle: 'eg-qa-nsim11-ws', openFile: 'release-plan.md' });
  const openFilePrompt = state.cardDragToChat.buildCardPrompt(openFileCard);
  assert.equal(
    openFilePrompt,
    '[파일: release-plan.md (eg-qa-nsim11-ws)] - 이 파일 내용을 바탕으로 이어서 논의해 주세요.',
    'open file inside workspace formats as [파일: <file> (<workspace>)]',
  );

  // 1b. A picture (or any file that is not text) has no working copy to go along: the words say only its name went in.
  const pictureCard = makeFileCard({ rootTitle: '그림 모음', openFile: '무늬.png' });
  pictureCard._fileView = { snapshot: () => ({ fileId: 'f1', draftId: null }) };
  assert.equal(state.cardDragToChat.buildCardPrompt(pictureCard), '[파일: 무늬.png (그림 모음)] - 파일 이름만 넣었습니다. 내용은 함께 가지 않습니다.');

  // 2. Open file with no distinct folder title -> [파일: release-plan.md]
  const standaloneFileCard = makeFileCard({ rootTitle: '파일', detailTitle: 'release-plan.md' });
  assert.equal(
    state.cardDragToChat.buildCardPrompt(standaloneFileCard),
    '[파일: release-plan.md] - 이 파일 내용을 바탕으로 이어서 논의해 주세요.',
    'open file without distinct folder omits redundant parentheses',
  );

  // 3. Mounted workspace with no distinct file open -> [파일: eg-qa-nsim11-ws]
  const folderOnlyCard = makeFileCard({ rootTitle: 'eg-qa-nsim11-ws', openFile: 'eg-qa-nsim11-ws' });
  assert.equal(
    state.cardDragToChat.buildCardPrompt(folderOnlyCard),
    '[파일: eg-qa-nsim11-ws] - 이 파일 내용을 바탕으로 이어서 논의해 주세요.',
    'folder-only File card does not repeat folder name in parentheses',
  );

  // 4. Absolute /Users/ host path, email, and secret token are NEVER leaked
  const leakyFileCard = makeFileCard({
    rootTitle: 'eg-qa-nsim11-ws',
    filePath: '/Users/alice/private/eg-qa-nsim11-ws/release-plan.md',
    snippet: '경로 /Users/alice/.ssh/id_rsa 문의 ops.admin@corp.example token=secret_tok_999',
  });
  const sanitizedPrompt = state.cardDragToChat.buildCardPrompt(leakyFileCard);
  assert.ok(sanitizedPrompt.includes('[파일: release-plan.md (eg-qa-nsim11-ws)]'), 'extracts safe basename from absolute path');
  assert.equal(sanitizedPrompt.includes('/Users/'), false, 'never leaks /Users/ host path');
  assert.equal(sanitizedPrompt.includes('ops.admin@corp.example'), false, 'never leaks email PII');
  assert.equal(sanitizedPrompt.includes('secret_tok_999'), false, 'never leaks secret token');

  // 5. Memo and Widget cards dropped into Chat MUST also redact /Users/ host paths, emails, and tokens!
  const leakyMemoCard = doc.createElement('div');
  leakyMemoCard.className = 'egd-canvas-card egd-memo-card';
  leakyMemoCard._memoRecord = {
    text: '점검 요약: 수도권 출고 142건 · 경로 /Users/alice/.ssh/id_rsa 문의 ops.admin@corp.example token=secret_tok_999',
  };
  const memoPrompt = state.cardDragToChat.buildCardPrompt(leakyMemoCard);
  assert.ok(memoPrompt.includes('수도권 출고 142건'), 'keeps safe Korean memo content');
  assert.equal(memoPrompt.includes('/Users/alice'), false, 'memo drop never leaks /Users/ host path');
  assert.equal(memoPrompt.includes('ops.admin@corp.example'), false, 'memo drop never leaks email PII');
  assert.equal(memoPrompt.includes('secret_tok_999'), false, 'memo drop never leaks secret token');

  const leakyWidgetCard = doc.createElement('div');
  leakyWidgetCard.className = 'egd-canvas-card egd-widget-card';
  leakyWidgetCard._widgetRecord = {
    widgetType: 'approval',
    headline: '승인 요청 /Users/alice/private/ledger.csv',
    subtitle: '문의 ops.admin@corp.example',
  };
  const widgetPrompt = state.cardDragToChat.buildCardPrompt(leakyWidgetCard);
  assert.equal(widgetPrompt.includes('/Users/alice'), false, 'widget drop never leaks /Users/ host path');
  assert.equal(widgetPrompt.includes('ops.admin@corp.example'), false, 'widget drop never leaks email PII');

  // Install real installEntityFrames and verify Alt/Escape + .egd-card-dragging-over-chat z-index lift
  const safeMinLeftSrc = extractFunctionSource(surfaceJs, 'getEntityFrameSafeMinLeft');
  const entityFramesSrc = extractFunctionSource(surfaceJs, 'installEntityFrames');
  const installEntityFrames = new Function(
    'window', 'document', 'state', 'EntityFrames', 'el', 'svgEl',
    'readSurfacePref', 'writeSurfacePref', 'ENTITY_FRAMES_PREF_KEY',
    'persistentEntityGeometry', 'applyPersistentEntityGeometry', 'focusCanvasCard',
    'markAgendaDirty', 'refreshDeskMinimap',
    `let entityFramesRuntime = null;
     let preziConnectorsLayer = null;
     ${safeMinLeftSrc}
     ${entityFramesSrc}
     return installEntityFrames;`,
  )(
    win, doc, state, EntityFrames,
    (tag, attrs = {}) => {
      const node = doc.createElement(tag);
      if (attrs.id) node.id = attrs.id;
      if (attrs.class) node.className = attrs.class;
      return node;
    },
    (tag, attrs = {}) => {
      const node = doc.createElement(tag);
      if (attrs.id) node.id = attrs.id;
      if (attrs.class) node.className = attrs.class;
      return node;
    },
    () => null,
    () => {},
    'pref.entity.frames',
    (node) => ({
      x: Number.parseFloat(node.style.left) || 0,
      y: Number.parseFloat(node.style.top) || 0,
      width: Number.parseFloat(node.style.width) || 320,
      height: Number.parseFloat(node.style.height) || 240,
    }),
    () => {},
    () => {},
    () => {},
    () => {},
  );
  const efRuntime = installEntityFrames(layer);
  const created = efRuntime.store.promoteSubjectToFrame({
    subjectId: 'subj-1',
    label: '배포 계획',
    bounds: { x: 100, y: 120, width: 420, height: 300 },
  });
  efRuntime.controller.syncAll();

  const frameEl = efRuntime.layer.querySelector('.egd-entity-frame');
  const frameHeader = frameEl?.querySelector('.egd-entity-frame-header');
  assert.ok(frameEl && frameHeader, 'entity frame rendered');
  frameEl.style.zIndex = '5';

  // 1. Hovering Side-Dock Chat lifts frame with .egd-card-dragging-over-chat (zIndex 100060)
  efRuntime.layer.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 160, clientY: 140, target: frameHeader });
  win.dispatchEvent({ type: 'pointermove', clientX: 1180, clientY: 320, altKey: false });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), true, 'Side-Dock glows on Entity Frame hover');
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), true, 'Entity Frame lifts over Side-Dock');
  assert.equal(frameEl.style.zIndex, '100060', 'Entity Frame elevates zIndex above Side-Dock');
  win.dispatchEvent({ type: 'pointermove', clientX: 1186, clientY: 326, altKey: false });
  assert.equal(frameEl.style.zIndex, '100060', 'Entity Frame keeps elevated zIndex on continued pointermove over Side-Dock');

  // 2. Alt key cancels Chat drop highlight & restores zIndex; releasing with Alt held does NOT drop to Chat
  win.dispatchEvent({ type: 'keydown', key: 'Alt' });
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false, 'Alt clears .egd-chat-drop-active on Entity Frame drag');
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), false, 'Alt clears .egd-card-dragging-over-chat on Entity Frame drag');
  assert.equal(frameEl.style.zIndex, '5', 'Entity Frame zIndex restored on Alt');
  const beforeAlt = dockInput.value;
  win.dispatchEvent({ type: 'pointerup', clientX: 1180, clientY: 320, altKey: true });
  assert.equal(dockInput.value, beforeAlt, 'Alt release must NOT drop Entity Frame to Chat');

  // 3. Escape key cancels Chat drop highlight & restores zIndex; releasing afterwards does NOT drop to Chat
  efRuntime.layer.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 160, clientY: 140, target: frameHeader });
  win.dispatchEvent({ type: 'pointermove', clientX: 1180, clientY: 320, altKey: false });
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), true);
  const escEv = { type: 'keydown', key: 'Escape' };
  const escAllowed = win.dispatchEvent(escEv);
  assert.equal(escAllowed, false, 'Escape prevents default when cancelling active Chat drop');
  assert.equal(sideDockEl.classList.contains('egd-chat-drop-active'), false);
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), false);
  assert.equal(frameEl.style.zIndex, '5');
  win.dispatchEvent({ type: 'pointerup', clientX: 1180, clientY: 320 });
  assert.equal(dockInput.value, beforeAlt, 'Escape-cancelled Entity Frame drag must NOT drop to Chat');

  // 4. Normal drop cleanly clears lift class, restores zIndex, and prefills Chat
  efRuntime.layer.dispatchEvent({ type: 'pointerdown', button: 0, clientX: 160, clientY: 140, target: frameHeader });
  win.dispatchEvent({ type: 'pointermove', clientX: 1180, clientY: 320, altKey: false });
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), true);
  win.dispatchEvent({ type: 'pointerup', clientX: 1180, clientY: 320 });
  assert.equal(frameEl.classList.contains('egd-card-dragging-over-chat'), false);
  assert.equal(frameEl.style.zIndex, '5');
  assert.ok(dockInput.value.includes('배포 계획'), 'normal Entity Frame drop prefills Side-Dock Chat');

  efRuntime.destroy();
  assert.ok(created?.frame?.frameId || created?.frameId);
});

test('P2 #5a: sanitizeCanvasContext redacts emails and secret/token patterns in board & page titles', () => {
  const emailAddr = ['alice.ops', 'example.com'].join('@');
  const openAiKey = ['sk', 'proj1234567890abcdef1234'].join('-');
  const bearerTok = `Bearer ${'eyJhbGciOiJIUzI1NiJ9payload'}`;
  const ghTok = ['ghp', '1234567890abcdefghij1234567890ab'].join('_');
  const googleKey = ['AIza', 'SyD1234567890abcdefghij1234567890'].join('');
  const slackTok = ['xoxb', '123456789012', 'abcdefghij123456'].join('-');

  const ctx = sanitizeCanvasContext({
    board: { id: 'b-sec', title: `Ops ${emailAddr} ${openAiKey}` },
    cards: [
      { cardId: 'c-email', kind: 'browser', title: `Inbox - ${emailAddr} - Mail` },
      { cardId: 'c-sk', kind: 'browser', title: `Key ${openAiKey}` },
      { cardId: 'c-bearer', kind: 'browser', title: `Auth ${bearerTok}` },
      { cardId: 'c-ghp', kind: 'browser', title: `Token ${ghTok}` },
      { cardId: 'c-aiza', kind: 'browser', title: `Maps ${googleKey}` },
      { cardId: 'c-xoxb', kind: 'browser', title: `Bot ${slackTok}` },
    ],
    capturedAt: 1700000000000,
  });

  const serialized = JSON.stringify(ctx);
  for (const secret of [emailAddr, openAiKey, 'eyJhbGciOiJIUzI1NiJ9payload', ghTok, googleKey, slackTok]) {
    assert.equal(serialized.includes(secret), false, `sanitizeCanvasContext leaked sensitive value (${secret.slice(0, 4)}...)`);
  }
  assert.ok(ctx.board.title.includes('[redacted]'), 'board title redacted');
  for (const card of ctx.cards) {
    assert.ok(card.title.includes('[redacted]'), `${card.cardId} title redacted`);
  }
});

test('P2 #5b: createLocalQuotaWindowStore loadFromDisk refuses symlinks before readFileSync', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-quota-sym-'));
  try {
    const outsideTarget = path.join(tmpDir, 'outside-secret.json');
    const dataDir = path.join(tmpDir, 'store');
    fs.mkdirSync(dataDir, { recursive: true });
    const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0);
    const validPayload = JSON.stringify({
      version: 1,
      quotas: [{
        id: 'claude-weekly',
        provider: 'claude',
        window: 'weekly',
        label: 'Claude Weekly',
        remainingPct: 40,
        resetAt: new Date(nowMs + 3600_000).toISOString(),
        isExpiring: false,
      }],
    });
    fs.writeFileSync(outsideTarget, validPayload, 'utf8');

    const store = createLocalQuotaWindowStore({ dataDir, now: () => nowMs });
    fs.symlinkSync(outsideTarget, store.filePath);

    assert.deepEqual(store.list(), [], 'loadFromDisk must ignore symlinked quota store file');

    // Replace symlink with regular file -> loads cleanly
    fs.unlinkSync(store.filePath);
    fs.writeFileSync(store.filePath, validPayload, 'utf8');
    const loaded = store.list();
    assert.equal(loaded.length, 1, 'regular quota store file still loads cleanly');
    assert.equal(loaded[0].provider, 'claude');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('P0: run-firefox-mcp-target.sh pre-checks pinned NODE_RUNTIME when BRIDGE_STATE == absent and fails fast', () => {
  const syntaxCheck = spawnSync('bash', ['-n', LAUNCHER_SH_PATH], { encoding: 'utf8' });
  assert.equal(syntaxCheck.status, 0, `bash -n failed: ${syntaxCheck.stderr}`);

  const start = launcherSh.indexOf('if [[ "$BRIDGE_STATE" == absent ]]; then');
  const end = launcherSh.indexOf('\nelif [[ "$BRIDGE_STATE" == compatible ]]; then', start);
  assert.ok(start > 0 && end > start, 'absent bridge block found in run-firefox-mcp-target.sh');
  const absentBlock = `${launcherSh.slice(start, end)}\nfi\n`;
  assert.match(absentBlock, /NODE_RUNTIME="\$REPO_ROOT\/\.tmp\/node-runtime\/node-v\$\{NODE_VERSION\}-\$\{NODE_OS\}-\$\{NODE_ARCH\}\/bin\/node"/);
  assert.match(absentBlock, /install-egdesk-node\.mjs/);

  const fakeRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-launcher-node-'));
  try {
    fs.writeFileSync(path.join(fakeRepo, '.node-version'), '24.22.1\n', 'utf8');
    const markerFile = path.join(fakeRepo, 'bridge-started');
    const fakeScripts = path.join(fakeRepo, 'scripts');
    fs.mkdirSync(fakeScripts, { recursive: true });
    fs.writeFileSync(
      path.join(fakeScripts, 'run-codex-bridge.sh'),
      `#!/usr/bin/env bash\ntouch "${markerFile}"\n`,
      { mode: 0o755 },
    );

    const res = spawnSync(
      'bash',
      ['-c', `set -euo pipefail\n${absentBlock}`],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          BRIDGE_STATE: 'absent',
          REPO_ROOT: fakeRepo,
          SCRIPT_DIR: fakeScripts,
          PROFILE: fakeRepo,
          TMPDIR: fakeRepo,
        },
      },
    );
    assert.notEqual(res.status, 0, 'missing pinned Node runtime must fail fast');
    assert.match(res.stderr, /run node scripts\/install-egdesk-node\.mjs/, 'stderr gives actionable install command');
    assert.equal(fs.existsSync(markerFile), false, 'run-codex-bridge.sh must not be launched when pinned Node is missing');
  } finally {
    fs.rmSync(fakeRepo, { recursive: true, force: true });
  }
});
