import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'),
  'utf8',
);

function extractOnAskAboutBrief() {
  const start = SURFACE_SRC.indexOf('      onAskAboutBrief: (brief, prompt) => {');
  assert.notEqual(start, -1, 'onAskAboutBrief handler must exist in eg-desk-surface.uc.js');
  const end = SURFACE_SRC.indexOf('      onOpenUrl:', start);
  assert.notEqual(end, -1, 'onOpenUrl marker must follow onAskAboutBrief');
  const snippet = SURFACE_SRC.slice(start, end).trim().replace(/,\s*$/, '');
  return snippet;
}

test('onAskAboutBrief 60ms retry does not inject into room B or move focus after room switch', async () => {
  const snippet = extractOnAskAboutBrief();
  const events = [];
  const state = {
    codex: {
      chatCardEntityId: 'chat-card-1',
      hudView: 'list',
      activeThreadId: 'room-A',
      activityRoomGeneration: 10,
      boardRoomSelectionRevision: 3,
    },
  };
  let currentInput = null;
  const chatCard = {
    id: 'chat-card-1',
    isConnected: true,
    querySelector(sel) { return sel === '.egd-codex-input' ? currentInput : null; },
  };
  const timers = [];
  const rafs = [];
  const win = {
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    requestAnimationFrame(fn) { rafs.push(fn); return rafs.length; },
  };
  const doc = {
    getElementById(id) { return id === 'chat-card-1' ? chatCard : null; },
    querySelector() { return currentInput; },
  };
  const handlers = new Function(
    'state', 'document', 'window', 'sideDockInstance', 'visualBriefHostInstance',
    'spawnCodexChatCard', 'pinCardToSideDock', 'focusCanvasCard', 'revealOpenCanvasCard',
    `return { ${snippet} };`,
  )(state, doc, win, null, null, () => chatCard, () => {}, () => {}, () => {});

  // Start continue-in-chat while in thread list view (no composer yet) on room-A
  handlers.onAskAboutBrief({ id: 'brief-1' }, '요약 질문 A');
  assert.equal(timers.length, 1, 'schedules 60ms retry when composer is not mounted yet');

  // Before 60ms fires, user switches to room-B and room-B composer mounts with existing draft
  state.codex.activeThreadId = 'room-B';
  state.codex.activityRoomGeneration = 11;
  state.codex.boardRoomSelectionRevision = 4;
  currentInput = {
    value: '방 B 기존 초안',
    disabled: false,
    hidden: false,
    dataset: { threadId: 'room-B' },
    focused: false,
    selectionStart: 2,
    selectionEnd: 2,
    focus() { this.focused = true; },
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
    dispatchEvent(ev) { events.push(ev.type); },
  };

  timers[0].fn();
  while (rafs.length) rafs.shift()();

  assert.equal(currentInput.value, '방 B 기존 초안', 'must not append room-A brief prompt into room-B draft');
  assert.equal(events.length, 0, 'must not dispatch input event onto room-B composer');
  assert.equal(currentInput.focused, false, 'must not steal focus onto room-B composer');
  assert.equal(currentInput.selectionStart, 2, 'must not move room-B cursor to end');
});

test('EGDeskVisualBriefHost discards late spatial note save response after brief is dismissed', async () => {
  let resolveNoteFetch = null;
  const baseBrief = {
    id: 'brief-dismiss-race',
    title: '공동 브리프',
    summary: '요약',
    displayMode: 'spatial-canvas',
    blocks: [{ id: 'blk-1', type: 'hero', title: '핵심', lead: '본문' }],
    createdAt: 1000,
    updatedAt: 1000,
  };
  const host = createVisualBriefHost({
    enabled: true,
    fetchJson: (url, opts) => {
      if (url.includes('/note') && opts?.method === 'POST') {
        return new Promise((resolve) => { resolveNoteFetch = resolve; });
      }
      return Promise.resolve({ ok: true });
    },
    onSpatialExpand: () => {},
    onSpatialCollapse: () => {},
  });

  host.present(baseBrief, { seq: 1 });
  assert.equal(host.getHistory().length, 1);

  // Start note save while brief is open
  const savePromise = host.saveSpatialNodeNote('brief-dismiss-race', {
    nodeId: 'sb-brief-dismiss-race-blk-1',
    blockId: 'blk-1',
    blockIndex: 0,
    text: '편집 중 메모',
  });
  assert.ok(typeof resolveNoteFetch === 'function', 'note POST must be in flight');

  // Dismiss brief before note POST responds
  await host.dismiss('brief-dismiss-race', { remote: false });
  assert.equal(host.getActive(), null);
  assert.equal(host.getHistory().length, 0, 'history must be empty after dismiss');

  // Late note POST resolves with updated brief
  resolveNoteFetch({
    ok: true,
    seq: 2,
    brief: { ...baseBrief, updatedAt: 2000, userNotes: [{ nodeId: 'sb-brief-dismiss-race-blk-1', blockId: 'blk-1', text: '편집 중 메모', updatedAt: 2000 }] },
  });
  const saveResult = await savePromise;

  assert.equal(saveResult.ok, false, 'dismissed brief note save must not report ok');
  assert.equal(host.getHistory().length, 0, 'late note save must not resurrect dismissed brief into history');
  assert.equal(host.getActive(), null, 'dismissed brief must remain inactive');
});

test('EGDeskBriefSpatialCanvas ignores pointer events from a different pointerId during node drag', () => {
  const docListeners = new Map();
  const makeEl = (tag) => {
    const attrs = {};
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag).toUpperCase(),
      namespaceURI: '',
      style: {},
      dataset: {},
      children: [],
      parentNode: null,
      textContent: '',
      classList: {
        add: (...cs) => cs.forEach(c => classes.add(c)),
        remove: (...cs) => cs.forEach(c => classes.delete(c)),
        contains: (c) => classes.has(c),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true)) : (f ? classes.add(c) : classes.delete(c), !!f)),
      },
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return Object.hasOwn(attrs, k) ? attrs[k] : null; },
      removeAttribute(k) {
        delete attrs[k];
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete this.dataset[camel];
        }
      },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; return child; },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatch(type, ev) { for (const fn of [...(listeners.get(type) || [])]) fn(ev); },
      closest() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 280, height: 180, right: 280, bottom: 180 }; },
      setPointerCapture() {},
      releasePointerCapture() {},
    };
    return el;
  };
  const canvasLayer = makeEl('div');
  const doc = {
    createElement: (t) => makeEl(t),
    createElementNS: (_ns, t) => makeEl(t),
    addEventListener(type, fn) { if (!docListeners.has(type)) docListeners.set(type, new Set()); docListeners.get(type).add(fn); },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    dispatch(type, ev) { for (const fn of [...(docListeners.get(type) || [])]) fn(ev); },
    defaultView: { addEventListener() {}, removeEventListener() {} },
  };
  const chatTarget = makeEl('div');
  const continueCalls = [];
  const ctrl = createSpatialBriefController({
    document: doc,
    worldLayer: canvasLayer,
    findChatDropTarget: (_cx, _cy) => chatTarget,
    onContinueInChat: (briefId, prompt) => { continueCalls.push({ briefId, prompt }); return true; },
  });

  ctrl.expand({
    id: 'brief-mp',
    title: '멀티포인터 테스트',
    summary: '요약',
    blocks: [
      { id: 'b1', type: 'hero', title: '카드 1', lead: '본문 1' },
      { id: 'b2', type: 'callout', title: '카드 2', body: '본문 2' },
    ],
  }, { origin: { x: 100, y: 100 } });

  const nodes = canvasLayer.children.filter(c => typeof c.dataset?.nodeId === 'string' && c.dataset.nodeId);
  assert.ok(nodes.length >= 2, 'must render at least two spatial nodes');
  const [nodeA, nodeB] = nodes;

  // Start dragging nodeA with pointerId=1 and nodeB with pointerId=2
  nodeA.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100, target: nodeA, stopPropagation() {} });
  nodeB.dispatch('pointerdown', { button: 0, pointerId: 2, clientX: 300, clientY: 100, target: nodeB, stopPropagation() {} });

  // Only pointerId=1 moves and drops onto chat; pointerId=2 has NOT moved or released!
  doc.dispatch('pointermove', { pointerId: 1, clientX: 160, clientY: 160 });
  doc.dispatch('pointerup', { pointerId: 1, clientX: 160, clientY: 160 });

  assert.equal(continueCalls.length, 1, 'releasing pointerId=1 must not also finish pointerId=2 session');
  ctrl.dispose();
});
