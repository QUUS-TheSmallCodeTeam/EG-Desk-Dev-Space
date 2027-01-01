// W3 (flag EGDESK_DESK_OBJECT_PHYSICS, capability deskObjectPhysics, default off):
// Unit tests, runtime drag/snap/relation tests (canvasSnapEnabled default false, Shift
// temporary snap during drag, .egd-card-dragging lift + body inert + no-select + 150ms
// no-bounce settle, 1-subject direct relation lines 150ms in / 100ms out, reduced motion),
// rules compliance (BRIDGE_COMPOSITION, V9 hook scope, designVirtualWatch, single copy
// constant, no backdrop-filter/color/opacity literals/bounce), and git-show off-path
// byte-identity proof vs B (fb7e6915).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '../..');
const BASE_COMMIT = 'fb7e691576d99d90a3034a4bce28f8911b927d7d';
const CANDIDATE_COMMIT = '21d5526617e3f49960837875f98eca0f2ba6feab';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

// ---- A. Pure module unit tests ----

test('deskObjectPhysicsEnabled is true only for explicit capabilities.deskObjectPhysics === true', () => {
  assert.equal(MemoLink.deskObjectPhysicsEnabled(null), false);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({}), false);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: {} }), false);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: { deskObjectPhysics: false } }), false);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: { deskObjectPhysics: 'on' } }), false);
  assert.equal(MemoLink.deskObjectPhysicsEnabled({ capabilities: { deskObjectPhysics: true } }), true);
});

test('applyDeskObjectPhysicsClass never mutates an untouched root when off', () => {
  let adds = 0, removes = 0;
  const classes = new Set();
  const root = {
    classList: {
      add: c => { adds++; classes.add(c); },
      remove: c => { removes++; classes.delete(c); },
      contains: c => classes.has(c),
    },
  };
  assert.equal(MemoLink.applyDeskObjectPhysicsClass(root, false), false);
  assert.equal(adds, 0);
  assert.equal(removes, 0);
  assert.equal(MemoLink.applyDeskObjectPhysicsClass(root, true), true);
  assert.equal(adds, 1);
  assert.ok(classes.has(MemoLink.DESK_OBJECT_PHYSICS_CLASS));
  assert.equal(MemoLink.applyDeskObjectPhysicsClass(root, false), false);
  assert.equal(removes, 1);
  assert.equal(classes.has(MemoLink.DESK_OBJECT_PHYSICS_CLASS), false);
});

test('resolveDeskPhysicsSnap defaults snap to false when enabled unless explicitly toggled by user', () => {
  // Off-path preserves legacy default-true semantics
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: false, requested: true, persist: false, userExplicit: false }), { snap: true, userExplicit: false });
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: false, requested: false, persist: true, userExplicit: false }), { snap: false, userExplicit: false });
  // On-path keeps free placement default on snapshot restore (persist: false) until user explicitly toggles
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: true, requested: true, persist: false, userExplicit: false }), { snap: false, userExplicit: false });
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: true, requested: true, persist: true, userExplicit: false }), { snap: true, userExplicit: true });
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: true, requested: true, persist: false, userExplicit: true }), { snap: true, userExplicit: true });
  assert.deepEqual(MemoLink.resolveDeskPhysicsSnap({ enabled: true, requested: false, persist: true, userExplicit: true }), { snap: false, userExplicit: true });
});

test('shouldTempSnapDuringDrag activates only when physics is on, dragging, snap is off, Shift held, and Alt not held', () => {
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: true, dragging: true, snapEnabled: false, shiftKey: true, altKey: false }), true);
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: false, dragging: true, snapEnabled: false, shiftKey: true, altKey: false }), false);
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: true, dragging: false, snapEnabled: false, shiftKey: true, altKey: false }), false);
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: true, dragging: true, snapEnabled: true, shiftKey: true, altKey: false }), false);
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: true, dragging: true, snapEnabled: false, shiftKey: false, altKey: false }), false);
  assert.equal(MemoLink.shouldTempSnapDuringDrag({ physicsOn: true, dragging: true, snapEnabled: false, shiftKey: true, altKey: true }), false);
});

test('directCardRelations returns only 1-hop factual direct connections for 1 subject card and never links by proximity', () => {
  const cards = [
    { id: 'chat-1', kind: 'chat', rect: { x: 0, y: 0, width: 420, height: 500 }, chatAttachedViewIds: ['browser-1'], chatArtifactPaths: ['/proj/plan.md'] },
    { id: 'browser-1', kind: 'browser', rect: { x: 600, y: 0, width: 420, height: 320 }, browserUri: 'https://example.com/spec' },
    // Unrelated browser sits right next to browser-1 (only 20px gap): must NEVER connect
    { id: 'browser-near', kind: 'browser', rect: { x: 1040, y: 0, width: 420, height: 320 }, browserUri: 'https://unrelated.example/' },
    { id: 'result-1', kind: 'result', rect: { x: 0, y: 660, width: 380, height: 300 }, resultChatCardId: 'chat-1', resultFilePaths: ['/proj/report.md'] },
    { id: 'file-report', kind: 'file', rect: { x: 560, y: 660, width: 380, height: 300 }, filePath: '/proj/report.md' },
    { id: 'file-plan', kind: 'file', rect: { x: 560, y: 360, width: 380, height: 240 }, filePath: '/proj/plan.md' },
    { id: 'evidence-1', kind: 'input-evidence', rect: { x: 1120, y: 420, width: 340, height: 240 }, evidenceSourceUri: 'https://example.com/spec', evidenceChatCardId: 'chat-1' },
    { id: 'memo-1', kind: 'memo', rect: { x: 1120, y: 740, width: 240, height: 160 }, memoAnchorCardId: 'browser-1', memoLinkIds: ['result-1'] },
  ];

  // Unrelated nearby card has zero lines
  assert.deepEqual(MemoLink.directCardRelations('browser-near', cards, { segment: MemoState.memoTetherSegment }), []);
  assert.deepEqual(MemoLink.directCardRelations(null, cards, { segment: MemoState.memoTetherSegment }), []);

  // Result card connects directly to chat-1, file-report, and memo-1 (NOT browser-1 which is 2 hops away via chat-1!)
  const fromResult = MemoLink.directCardRelations('result-1', cards, { segment: MemoState.memoTetherSegment });
  assert.deepEqual(fromResult.map(r => r.toId).sort(), ['chat-1', 'file-report', 'memo-1']);
  assert.ok(fromResult.every(r => r.segment && r.segment.length > 0));
  // With includeMemo: false, memo-managed edge is excluded (rendered by .egd-memo-tether instead)
  const fromResultNonMemo = MemoLink.directCardRelations('result-1', cards, { segment: MemoState.memoTetherSegment, includeMemo: false });
  assert.deepEqual(fromResultNonMemo.map(r => r.toId).sort(), ['chat-1', 'file-report']);

  // Browser-1 connects directly to chat-1 (attached), evidence-1 (uri), memo-1 (anchor) -- NOT browser-near, NOT result-1
  const fromBrowser = MemoLink.directCardRelationIds('browser-1', cards);
  assert.deepEqual([...fromBrowser].sort(), ['chat-1', 'evidence-1', 'memo-1']);

  // Chat-1 connects directly to browser-1, result-1, file-plan, evidence-1 (NOT file-report which is via result-1)
  const fromChat = MemoLink.directCardRelationIds('chat-1', cards);
  assert.deepEqual([...fromChat].sort(), ['browser-1', 'evidence-1', 'file-plan', 'result-1']);

  // Overlapping cards yield null segment and are omitted
  const overlapping = [
    { id: 'a', rect: { x: 0, y: 0, width: 400, height: 300 }, chatAttachedViewIds: ['b'] },
    { id: 'b', rect: { x: 100, y: 50, width: 400, height: 300 } },
  ];
  assert.deepEqual(MemoLink.directCardRelations('a', overlapping, { segment: MemoState.memoTetherSegment }), []);
});

// ---- B. Runtime tests against the production V9 JS block ----

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    _set: set,
    add: (...cs) => cs.forEach(c => set.add(c)),
    remove: (...cs) => cs.forEach(c => set.delete(c)),
    contains: c => set.has(c),
  };
}

function makeFakeElement(tag, attrs = {}) {
  const classes = makeClassList((attrs.class || '').split(/\s+/).filter(Boolean));
  const styleProps = new Map();
  const node = {
    tagName: tag.toUpperCase(),
    id: attrs.id || '',
    classList: classes,
    dataset: { ...(attrs.data || {}) },
    style: new Proxy({}, {
      get: (_t, prop) => {
        if (prop === 'setProperty') return (k, v) => styleProps.set(k, String(v));
        if (prop === 'removeProperty') return k => styleProps.delete(k);
        if (prop === 'getPropertyValue') return k => styleProps.get(k) || '';
        return styleProps.get(String(prop)) || '';
      },
      set: (_t, prop, v) => { styleProps.set(String(prop), String(v)); return true; },
    }),
    _styleProps: styleProps,
    children: [],
    parentNode: null,
    isConnected: true,
    hidden: false,
    inert: false,
    title: '',
    attrs: new Map(),
    listeners: new Map(),
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    },
    emit(type, ev) {
      for (const fn of this.listeners.get(type) || []) fn(ev);
    },
    appendChild(child) {
      child.parentNode = this;
      child.isConnected = true;
      this.children.push(child);
      return child;
    },
    insertBefore(child, before) {
      child.parentNode = this;
      child.isConnected = true;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    },
    remove() {
      this.isConnected = false;
      if (this.parentNode) {
        this.parentNode.children = this.parentNode.children.filter(c => c !== this);
        this.parentNode = null;
      }
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(sel) {
      const parts = sel.split(',').map(s => s.trim());
      return parts.some(p => {
        if (p.startsWith('.')) return this.classList.contains(p.slice(1));
        if (p.startsWith('[')) return false;
        return this.tagName.toLowerCase() === p.toLowerCase();
      });
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      if (sel.startsWith(':scope > ')) {
        const sub = sel.slice(':scope > '.length);
        return this.children.filter(c => c.matches?.(sub));
      }
      const out = [];
      const walk = n => {
        for (const c of n.children || []) {
          if (c.matches?.(sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    },
  };
  return node;
}

function createPhysicsHarness({ reducedMotion = false, designOn = true, withLinks = false } = {}) {
  const js = readApp('overlay/JS/eg-desk-surface.uc.js');
  const begin = js.indexOf('  // EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN');
  const end = js.indexOf('  // EGD-DESIGN-V9-DESKPHYSICS-JS-END');
  assert.ok(begin > 0 && end > begin, 'V9 DESKPHYSICS JS block exists');
  const linksAt = js.indexOf('  let deskLinksMounted = null;', end), linksEnd = js.indexOf('\n  }\n', js.indexOf('  function deskLinks() {', linksAt)) + 4;
  assert.ok(linksAt > end && linksEnd > linksAt, 'the place that mounts what a card is joined to exists');
  const block = js.slice(begin, end) + (withLinks ? js.slice(linksAt, linksEnd) : '');
  const links = { mounted: null }, look = { on: designOn };

  const rootEl = makeFakeElement('html');
  const viewport = makeFakeElement('div', { id: 'egd-canvas-viewport' });
  const layer = makeFakeElement('div', { id: 'egd-canvas-layer' });
  viewport.appendChild(layer);

  const byId = new Map([['egd-canvas-layer', layer], ['egd-canvas-viewport', viewport]]);
  const makeCard = (id, kind, rect, extra = {}) => {
    const card = makeFakeElement('div', { id, class: `egd-canvas-card egd-${kind}-card`, data: { deskWindowKind: kind } });
    const header = makeFakeElement('div', { class: kind === 'chat' ? 'egd-chat-card-header' : 'egd-card-header' });
    const body = makeFakeElement('div', { class: kind === 'chat' ? 'egd-chat-card-body' : 'egd-card-body' });
    card.appendChild(header);
    card.appendChild(body);
    card._rect = { ...rect };
    Object.assign(card, extra);
    layer.appendChild(card);
    byId.set(id, card);
    return { card, header, body };
  };

  const chat = makeCard('chat-1', 'chat', { x: 0, y: 0, width: 420, height: 500 });
  const browser = makeCard('browser-1', 'browser', { x: 620, y: 0, width: 420, height: 320 });
  const unrelated = makeCard('browser-2', 'browser', { x: 1060, y: 0, width: 420, height: 320 });
  const result = makeCard('result-1', 'result', { x: 0, y: 660, width: 380, height: 300 }, {
    _resultRecord: { source: { threadId: 't1', conversationId: 'c1' }, artifacts: [] },
  });
  const memo = makeCard('memo-1', 'memo', { x: 620, y: 500, width: 240, height: 160 }, {
    dataset: { deskWindowKind: 'memo', memoAnchor: 'attached' },
    _memoRecord: { id: 'm1', anchor: { kind: 'card', cardId: 'browser-1' }, links: [] },
  });
  const tether = makeFakeElement('div', { class: 'egd-memo-tether', data: { testid: 'memo-tether', memoId: 'm1' } });
  tether._memoRoot = memo.card;
  memo.card._memoTether = tether;
  layer.insertBefore(tether, memo.card);

  let now = 1000;
  let nextId = 1;
  const rafs = new Map();
  const timers = new Map();
  const winListeners = new Map();
  let selectionCleared = 0;
  const windowObj = {
    requestAnimationFrame: fn => { const id = nextId++; rafs.set(id, fn); return id; },
    cancelAnimationFrame: id => rafs.delete(id),
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id),
    addEventListener: (type, fn) => {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    emit(type, ev) {
      for (const fn of winListeners.get(type) || []) fn(ev);
    },
    getSelection: () => ({ removeAllRanges: () => { selectionCleared++; } }),
  };

  const snapBtn = makeFakeElement('button');
  const state = {
    canvasSnapEnabled: undefined,
    canvasGroups: [],
    panModifier: false,
    activeEntityId: null,
    codex: {
      chatCardEntityId: 'chat-1',
      activeThreadId: 't1',
      threads: [{ id: 't1', inputSources: [{ sourceRef: { viewId: 'browser-1' } }], briefingInputs: [], messages: [] }],
    },
    setCanvasSnapEnabled(enabled, { persist = true } = {}) {
      enabled = api.deskPhysicsBeforeSetSnap(enabled, { persist });
      state.canvasSnapEnabled = enabled !== false;
      api.deskPhysicsAfterSyncSnapToggle(snapBtn);
      return state.canvasSnapEnabled;
    },
  };
  const documentObj = {
    documentElement: rootEl,
    getElementById: id => byId.get(id) || null,
  };
  const api = compileFunction(
    `${block}\nreturn { deskObjectPhysicsOn, bridgeDeskObjectPhysicsField, deskPhysicsBeforeSetSnap, deskPhysicsAfterSyncSnapToggle, deskPhysicsHandleShiftKey, deskPhysicsInstallCanvas, deskPhysicsOnSelectionChange, deskPhysicsOnMemoTetherSync, deskPhysicsSyncRelations };`,
    ['MemoLink', 'MemoState', 'CanvasLayout', 'window', 'document', 'state', 'el', 'persistentEntityGeometry',
      'isCardFullscreen', 'prefersReducedMotion', 'designVirtualWatch', 'getCodexThreadById', 'ChromeUtils'],
  )(
    MemoLink, MemoState, { expandCanvasGroupSelection: (_g, ids) => ids },
    windowObj, documentObj, state, (tag, attrs) => makeFakeElement(tag, attrs),
    node => node._rect, () => false, () => reducedMotion, { isOn: () => look.on },
    (codex, id) => (codex?.threads || []).find(t => t.id === id) || null,
    { importESModule: () => ({ mountDeskLinks: desk => { links.mounted = desk; return { layer: desk.layer, pointCard() {}, destroy() { links.mounted = null; } }; } }) },
  );
  api.deskPhysicsInstallCanvas(viewport, layer);

  const flushRaf = () => {
    const batch = [...rafs.entries()];
    rafs.clear();
    for (const [, fn] of batch) fn(now);
  };
  const flushTimers = (ms = 500) => {
    now += ms;
    for (const [id, entry] of [...timers.entries()]) {
      if (entry.at <= now) { timers.delete(id); entry.fn(); }
    }
  };
  return {
    api, state, rootEl, viewport, layer, snapBtn, windowObj,
    chat, browser, unrelated, result, memo, tether, links, look,
    flushRaf, flushTimers, get selectionCleared() { return selectionCleared; },
  };
}

test('runtime: flag off leaves root, snap, drag visuals, inert and relation lines untouched', () => {
  const h = createPhysicsHarness();
  assert.deepEqual(h.api.bridgeDeskObjectPhysicsField({ capabilities: {} }), {});
  assert.equal(h.api.deskObjectPhysicsOn(), false);
  assert.equal(h.rootEl.classList.contains(MemoLink.DESK_OBJECT_PHYSICS_CLASS), false);
  assert.equal(h.state.canvasSnapEnabled, undefined);
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.browser.header, clientX: 100, clientY: 100 });
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), false);
  assert.equal(h.browser.body.inert, false);
  assert.equal(h.api.deskPhysicsHandleShiftKey(true, { altKey: false }), false);
  h.layer.emit('pointerover', { target: h.result.card });
  assert.equal(h.layer.querySelector('#egd-relation-layer'), null);
  assert.equal(h.tether.dataset.relationVisible, undefined);
});

test('runtime: flag on defaults snap false, applies drag lift/inert/no-select, Shift temp snap, and 150ms no-bounce settle', () => {
  const h = createPhysicsHarness();
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  assert.equal(h.api.deskObjectPhysicsOn(), true);
  assert.equal(h.rootEl.classList.contains(MemoLink.DESK_OBJECT_PHYSICS_CLASS), true);
  assert.equal(h.state.canvasSnapEnabled, false);
  assert.equal(h.snapBtn.title, MemoLink.DESK_OBJECT_PHYSICS_TEXT.snapOffTitle);

  // Old snapshot restore with snap: true keeps free placement default
  assert.equal(h.state.setCanvasSnapEnabled(true, { persist: false }), false);

  // Drag start on browser header: 0px press keeps body non-inert; after >=2px move, .egd-card-dragging + body inert (header NOT inert) + drag-active root
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.browser.header, clientX: 100, clientY: 100 });
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), false);
  assert.equal(h.browser.body.inert, false);

  // Move >=2px activates drag visuals/inert and triggers text-selection clear; Shift enables temporary snap without triggering panModifier
  h.windowObj.emit('pointermove', { clientX: 140, clientY: 120, shiftKey: false, altKey: false });
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), true);
  assert.equal(h.rootEl.classList.contains(MemoLink.DESK_DRAG_ACTIVE_CLASS), true);
  assert.equal(h.browser.body.inert, true);
  assert.equal(h.browser.header.inert, false);
  assert.equal(h.selectionCleared, 1);
  assert.equal(h.state.canvasSnapEnabled, false);
  assert.equal(h.api.deskPhysicsHandleShiftKey(true, { altKey: false }), true);
  assert.equal(h.state.canvasSnapEnabled, true);
  assert.equal(h.api.deskPhysicsHandleShiftKey(false, { altKey: false }), false);
  assert.equal(h.state.canvasSnapEnabled, false);

  // Release: restores inert, removes dragging, adds 150ms settling class, clears after settle duration
  h.windowObj.emit('pointerup', { button: 0 });
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_DRAGGING_CLASS), false);
  assert.equal(h.rootEl.classList.contains(MemoLink.DESK_DRAG_ACTIVE_CLASS), false);
  assert.equal(h.browser.body.inert, false);
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), true);
  h.flushTimers(MemoLink.DESK_SETTLE_MS + 40);
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), false);

  // User explicit toggle (persist: true) is honored
  assert.equal(h.state.setCanvasSnapEnabled(true, { persist: true }), true);
  assert.equal(h.snapBtn.title, MemoLink.DESK_OBJECT_PHYSICS_TEXT.snapOnTitle);
});

test('runtime: hover/select shows direct relation lines for 1 subject card only and hides cleanly on leave', () => {
  const h = createPhysicsHarness();
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  h.flushRaf();

  // At rest (no hover, no selection): zero relation lines
  assert.equal(h.tether.dataset.relationVisible, undefined);
  assert.equal(h.layer.querySelectorAll('.egd-relation-line').length, 0);

  // Hover unrelated card: still zero lines
  h.layer.emit('pointerover', { target: h.unrelated.card });
  assert.equal(h.tether.dataset.relationVisible, undefined);
  assert.equal(h.layer.querySelectorAll('.egd-relation-line').length, 0);

  // Hover browser-1: reveals its memo tether AND direct chat-1 relation line (150ms fade-in)
  h.layer.emit('pointerover', { target: h.browser.card });
  assert.equal(h.tether.dataset.relationVisible, 'true');
  const lines = h.layer.querySelectorAll('.egd-relation-line');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].dataset.fromId, 'browser-1');
  assert.equal(lines[0].dataset.toId, 'chat-1');
  assert.equal(lines[0].dataset.visible, 'false', 'starts hidden for 150ms CSS fade-in');
  h.flushRaf();
  assert.equal(lines[0].dataset.visible, 'true');

  // Leave card: fades out (data-visible="false") and removes after 100ms
  h.layer.emit('pointerout', { target: h.browser.card, relatedTarget: h.viewport });
  assert.equal(h.tether.dataset.relationVisible, undefined);
  assert.equal(lines[0].dataset.visible, 'false');
  h.flushTimers(MemoLink.DESK_RELATION_OUT_MS + 40);
  assert.equal(h.layer.querySelectorAll('.egd-relation-line').length, 0);

  // Select result-1: shows direct line to chat-1 only (memo tether stays hidden)
  h.state.activeEntityId = 'result-1';
  h.api.deskPhysicsOnSelectionChange();
  h.flushRaf();
  h.flushRaf();
  assert.equal(h.tether.dataset.relationVisible, undefined);
  const resLines = h.layer.querySelectorAll('.egd-relation-line');
  assert.equal(resLines.length, 1);
  assert.equal(resLines[0].dataset.toId, 'chat-1');
  assert.equal(resLines[0].dataset.visible, 'true');

  // Turning flag off clears everything immediately
  h.api.bridgeDeskObjectPhysicsField({ capabilities: {} });
  assert.equal(h.rootEl.classList.contains(MemoLink.DESK_OBJECT_PHYSICS_CLASS), false);
  assert.equal(h.layer.querySelector('#egd-relation-layer'), null);
});

test('runtime: the card the keys stand on has the same lines as the one under the pointer', () => {
  const h = createPhysicsHarness({ withLinks: true });
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  h.flushRaf();
  const ends = () => h.layer.querySelectorAll('.egd-relation-line').filter(line => line.dataset.visible === 'true').map(line => [line.dataset.fromId, line.dataset.toId]);
  h.links.mounted.onKeys('browser-1');
  h.flushRaf(); h.flushRaf();
  assert.equal(h.tether.dataset.relationVisible, 'true', 'the thread of its memo');
  assert.deepEqual(ends(), [['browser-1', 'chat-1']]);

  // The hand speaks first, and the keys again when it is gone.
  h.layer.emit('pointerover', { target: h.result.card });
  h.flushRaf();
  assert.equal(h.tether.dataset.relationVisible, undefined);
  assert.deepEqual(ends(), [['result-1', 'chat-1']]);
  h.layer.emit('pointerout', { target: h.result.card, relatedTarget: h.viewport });
  h.flushRaf();
  assert.deepEqual(ends(), [['browser-1', 'chat-1']]);

  h.links.mounted.onKeys(null);
  h.flushRaf();
  assert.deepEqual([h.tether.dataset.relationVisible, ends()], [undefined, []]);

  // Without the look nothing tells when the keys leave: no line stays behind.
  h.links.mounted.onKeys('browser-1');
  h.flushRaf(); h.flushRaf();
  h.look.on = false;
  h.api.deskPhysicsSyncRelations(); h.api.deskPhysicsSyncRelations();
  assert.deepEqual([h.links.mounted, h.tether.dataset.relationVisible, ends()], [null, undefined, []]);
});

test('runtime: prefers-reduced-motion skips settle animation class and toggles relation lines statically', () => {
  const h = createPhysicsHarness({ reducedMotion: true });
  h.api.bridgeDeskObjectPhysicsField({ capabilities: { deskObjectPhysics: true } });
  h.windowObj.emit('pointerdown', { button: 0, isPrimary: true, target: h.browser.header, clientX: 10, clientY: 10 });
  h.windowObj.emit('pointermove', { clientX: 30, clientY: 30, shiftKey: false, altKey: false });
  h.windowObj.emit('pointerup', { button: 0 });
  assert.equal(h.browser.card.classList.contains(MemoLink.DESK_CARD_SETTLING_CLASS), false);

  h.layer.emit('pointerover', { target: h.browser.card });
  const lines = h.layer.querySelectorAll('.egd-relation-line');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].dataset.visible, 'true', 'immediately visible without fade in reduced motion');
  h.layer.emit('pointerout', { target: h.browser.card, relatedTarget: h.viewport });
  assert.equal(h.layer.querySelectorAll('.egd-relation-line').length, 0, 'immediately removed in reduced motion');
});

// ---- C. Rules & philosophy compliance ----

test('rules: BRIDGE_COMPOSITION, V9 hook scope, designVirtualWatch, single copy constant, CSS token & motion hygiene', () => {
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_DESK_OBJECT_PHYSICS'));
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  const capLine = bridgeSrc.split('\n').map(l => l.trim()).filter(l => l.includes('EGDESK_DESK_OBJECT_PHYSICS') && !l.startsWith('//'));
  assert.deepEqual(capLine, ['...(isDefaultOnFlag(process.env.EGDESK_DESK_OBJECT_PHYSICS) ? { deskObjectPhysics: true } : {}),']);

  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  assert.deepEqual(scopeProblems(jsSrc).problems, []);
  const v9Begin = jsSrc.indexOf('  // EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN');
  const v9End = jsSrc.indexOf('  // EGD-DESIGN-V9-DESKPHYSICS-JS-END');
  assert.ok(v9Begin > 0 && v9End > v9Begin);
  const v9Block = jsSrc.slice(v9Begin, v9End);

  const modSrc = readApp('overlay/resources/surface/EGDeskSurfaceMemoLink.mjs');
  const modBegin = modSrc.indexOf('// EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS');
  const modEnd = modSrc.indexOf('// EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS');
  assert.ok(modBegin > 0 && modEnd > modBegin);
  const modBlock = modSrc.slice(modBegin, modEnd);

  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const cssBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS */');
  const cssEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS */');
  assert.ok(cssBegin > 0 && cssEnd > cssBegin && cssEnd < cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ===='), 'CSS flag block sits before virtual design');
  const cssBlock = cssSrc.slice(cssBegin, cssEnd);

  // Never read egd-design-virtual directly in JS; use designVirtualWatch?.isOn?.()
  assert.doesNotMatch(modBlock, /egd-design-virtual/);
  assert.doesNotMatch(v9Block, /egd-design-virtual/);
  assert.match(v9Block, /designVirtualWatch\?\.isOn\?\.\(\) === true/);

  // Single copy constant in module, zero hardcoded Korean in V9 JS block
  assert.equal((modBlock.match(/DESK_OBJECT_PHYSICS_TEXT = Object\.freeze/g) || []).length, 1);
  const v9CodeOnly = v9Block.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(v9CodeOnly, /[가-힣]/);

  // Philosophy Don'ts: no backdrop-filter, no @keyframes, no color literals, no opacity literals, no card tilt/rotate, no overshoot cubic-bezier
  const stripComments = s => s.replace(/\/\*[\s\S]*?\*\//g, '');
  const bareCss = stripComments(cssBlock);
  assert.doesNotMatch(bareCss, /backdrop-filter|@keyframes|#[0-9A-Fa-f]{3,8}\b|rgba?\(|hsla?\(|rotate\(/);
  assert.doesNotMatch(bareCss, /\bopacity\s*:\s*\d/, 'opacity rules must use var(--egd-...) tokens, never numeric literals');
  assert.match(bareCss, /--egd-physics-dur-settle:\s*150ms;/);
  assert.match(bareCss, /--egd-physics-dur-link-in:\s*150ms;/);
  assert.match(bareCss, /--egd-physics-dur-link-out:\s*100ms;/);
  assert.match(bareCss, /cubic-bezier\(\.2, \.8, \.2, 1\)/);
  assert.match(bareCss, /:hover:not\(\.egd-card-dragging, \.egd-card-fullscreen\)\s*\{\s*transform:\s*none;\s*\}/);
  assert.match(bareCss, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(bareCss, /\[data-egd-motion="reduce"\]/);

  // Hygiene: no em dash or personal home path
  for (const text of [modBlock, v9Block, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

test('off-path byte-identity (git show B vs pinned implementation commit): all modified files outside EGDESK_DESK_OBJECT_PHYSICS are byte-identical to B', (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned immediately after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. eg-desk-surface.uc.css outside EGD-FLAG block
  const strippedCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS \*\//, '');
  assert.equal(strippedCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  // 2. EGDeskSurfaceMemoLink.mjs outside EGD-FLAG block
  const strippedMemoLink = gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceMemoLink.mjs')
    .replace(/\n\n\/\/ EGD-FLAG-BEGIN EGDESK_DESK_OBJECT_PHYSICS\n[\s\S]*?\n\/\/ EGD-FLAG-END EGDESK_DESK_OBJECT_PHYSICS/, '');
  assert.equal(strippedMemoLink, gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceMemoLink.mjs'));

  // 3. eg-desk-surface.uc.js outside V9 DESKPHYSICS block and flagged hooks
  const strippedJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKPHYSICS-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_DESK_OBJECT_PHYSICS \(default off\)/g, '');
  assert.equal(strippedJs, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  // 4. codex-bridge-server.mjs outside capability line
  const strippedBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W3 \(EGDESK_DESK_OBJECT_PHYSICS[^\n]*\n +\.\.\.\(process\.env\.EGDESK_DESK_OBJECT_PHYSICS === 'on' \? \{ deskObjectPhysics: true \} : \{\}\),/, '');
  assert.equal(strippedBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  // 5. egdesk-real-engine-check.mjs outside flag registration
  const strippedCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_DESK_OBJECT_PHYSICS',[^\n]*/, '');
  assert.equal(strippedCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));
});
