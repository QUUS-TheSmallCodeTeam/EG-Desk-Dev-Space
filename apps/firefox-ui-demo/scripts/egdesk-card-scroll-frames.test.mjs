// Q9: in Desk mode a wheel over an iframe of a Browser Card must pan the Desk
// canvas. The wheel lock and the hidden native scrollbar therefore have to live
// in EVERY frame of the card page (same-process, cross-origin, out-of-process,
// nested, dynamically created), and be released again in Focus / Side Dock.
//
// The child actor and the parent registry are exercised with fakes of the
// browser objects they touch (windows, window globals, sharedData). What the
// real engine does with them was checked separately in a real Firefox; the
// scroll behaviour of APZ itself is not something a unit test can show.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CARD_SCROLL_ACTOR_NAME,
  SET_WHEEL_LOCK_MESSAGE,
  WHEEL_LOCK_SHARED_KEY,
  browserBrowsingContexts,
  createCardWheelLockRegistry,
  isBrowserWheelLocked,
  lockedBrowserIdsFromShared,
  setBrowserWheelLock,
} from '../overlay/resources/EGDeskCardScrollFrames.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_JS = fs.readFileSync(path.resolve(HERE, '../overlay/JS/eg-desk-surface.uc.js'), 'utf8');

// ---- fakes for what the actor child sees inside a content process -------------

const SHEET_URI = 'data:text/css;charset=utf-8,*%7Bscrollbar-width%3Anone!important%3B%7D';

function makeFakeWindow({ withWindowUtils = true } = {}) {
  const sheetsByDocument = new WeakMap();
  const calls = { addListener: 0, removeListener: 0, loadSheet: 0, removeSheet: 0 };
  const win = {
    calls,
    document: { name: 'document-1' },
    listeners: [],
    addEventListener(type, fn, options) {
      calls.addListener += 1;
      const capture = typeof options === 'object' ? !!options.capture : !!options;
      const passive = typeof options === 'object' ? options.passive : undefined;
      if (win.listeners.some(l => l.type === type && l.fn === fn && l.capture === capture)) return;
      win.listeners.push({ type, fn, capture, passive });
    },
    removeEventListener(type, fn, options) {
      calls.removeListener += 1;
      const capture = typeof options === 'object' ? !!options.capture : !!options;
      win.listeners = win.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
    },
    // What `document.open()` does to a document's listeners.
    swapDocument(name, { keepListeners = false } = {}) {
      win.document = { name };
      if (!keepListeners) win.listeners = [];
    },
    sheetUris() { return [...(sheetsByDocument.get(win.document) || [])]; },
    wheel(init = {}) {
      const event = { type: 'wheel', ctrlKey: false, metaKey: false, defaultPrevented: false, ...init, preventDefault() { this.defaultPrevented = true; } };
      for (const listener of win.listeners.filter(l => l.type === 'wheel')) listener.fn(event);
      return event;
    },
  };
  if (withWindowUtils) {
    win.windowUtils = {
      USER_SHEET: 1,
      loadSheetUsingURIString(uri) {
        calls.loadSheet += 1;
        const set = sheetsByDocument.get(win.document) || new Set();
        if (set.has(uri)) throw new Error('sheet already loaded');
        set.add(uri);
        sheetsByDocument.set(win.document, set);
      },
      removeSheetUsingURIString(uri) {
        calls.removeSheet += 1;
        const set = sheetsByDocument.get(win.document);
        if (!set || !set.has(uri)) throw new Error('sheet not loaded');
        set.delete(uri);
      },
    };
  }
  return win;
}

const sharedStore = new Map();
globalThis.JSWindowActorChild = class JSWindowActorChild {
  get contentWindow() { return this.testWindow ?? null; }
  get browsingContext() { return this.testBrowsingContext ?? null; }
};
globalThis.Services = { cpmm: { sharedData: { get: key => sharedStore.get(key) } } };
const { EGDeskCardScrollChild } = await import('../overlay/resources/EGDeskCardScrollChild.sys.mjs');

function makeActor({ browserId = 7, win = makeFakeWindow() } = {}) {
  const actor = new EGDeskCardScrollChild();
  actor.testWindow = win;
  actor.testBrowsingContext = { top: { browserId } };
  return { actor, win };
}
const lockMessage = locked => ({ name: SET_WHEEL_LOCK_MESSAGE, data: { locked } });
const publish = (...ids) => sharedStore.set(WHEEL_LOCK_SHARED_KEY, ids);
const unpublish = () => sharedStore.delete(WHEEL_LOCK_SHARED_KEY);

// ---- child actor: one frame's own lock -----------------------------------------

test('lock message puts a non-passive capture wheel listener and the scrollbar sheet into that frame', () => {
  const { actor, win } = makeActor();
  assert.deepEqual(actor.receiveMessage(lockMessage(true)), { ok: true, locked: true });
  const wheel = win.listeners.filter(l => l.type === 'wheel');
  assert.equal(wheel.length, 1);
  assert.equal(wheel[0].capture, true);
  assert.equal(wheel[0].passive, false, 'a passive listener could not stop the frame from scrolling');
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  // The lock message repeating itself must not stack listeners or fail on the loaded sheet.
  actor.receiveMessage(lockMessage(true));
  assert.equal(win.listeners.filter(l => l.type === 'wheel').length, 1);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
});

test('a locked frame swallows a plain wheel and leaves ctrl/meta (zoom) alone', () => {
  const { actor, win } = makeActor();
  actor.receiveMessage(lockMessage(true));
  assert.equal(win.wheel().defaultPrevented, true);
  assert.equal(win.wheel({ ctrlKey: true }).defaultPrevented, false);
  assert.equal(win.wheel({ metaKey: true }).defaultPrevented, false);
});

test('release removes the listener and the sheet; a stale listener reference does nothing', () => {
  const { actor, win } = makeActor();
  actor.receiveMessage(lockMessage(true));
  const stale = win.listeners.find(l => l.type === 'wheel').fn;
  assert.deepEqual(actor.receiveMessage(lockMessage(false)), { ok: true, locked: false });
  assert.equal(win.listeners.filter(l => l.type === 'wheel').length, 0);
  assert.deepEqual(win.sheetUris(), []);
  const event = { ctrlKey: false, metaKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
  stale(event);
  assert.equal(event.defaultPrevented, false, 'a released frame scrolls normally again');
});

test('a frame that was never locked is not touched by a release', () => {
  const { actor, win } = makeActor();
  actor.receiveMessage(lockMessage(false));
  actor.receiveMessage(lockMessage(false));
  assert.deepEqual(win.calls, { addListener: 0, removeListener: 0, loadSheet: 0, removeSheet: 0 });
});

test('a lock message before the frame has a window is remembered and applied when the window appears', () => {
  unpublish();
  const { actor } = makeActor({ win: null });
  actor.testWindow = null;
  assert.deepEqual(actor.receiveMessage(lockMessage(true)), { ok: true, locked: true });
  const win = makeFakeWindow();
  actor.testWindow = win;
  actor.handleEvent({ type: 'DOMWindowCreated' });
  assert.equal(win.listeners.filter(l => l.type === 'wheel').length, 1);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
});

test('a frame or document appearing in a locked Browser Card reads the published lock by itself', () => {
  publish(7, 31);
  const { actor, win } = makeActor({ browserId: 7 });
  actor.handleEvent({ type: 'DOMDocElementInserted' });
  assert.equal(win.wheel().defaultPrevented, true);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  unpublish();
});

test('pages outside a locked Browser Card stay untouched by every document event', () => {
  publish(31);
  const { actor, win } = makeActor({ browserId: 7 });
  for (const type of ['DOMWindowCreated', 'DOMDocElementInserted']) actor.handleEvent({ type });
  actor.handleEvent({ type: 'pageshow', persisted: true });
  assert.deepEqual(win.calls, { addListener: 0, removeListener: 0, loadSheet: 0, removeSheet: 0 });
  assert.equal(win.wheel().defaultPrevented, false);
  unpublish();
  actor.handleEvent({ type: 'DOMWindowCreated' });
  assert.deepEqual(win.calls, { addListener: 0, removeListener: 0, loadSheet: 0, removeSheet: 0 });
});

test('a published lock never releases a frame; only the parent message does', () => {
  publish(7);
  const { actor, win } = makeActor({ browserId: 7 });
  actor.handleEvent({ type: 'DOMWindowCreated' });
  unpublish();
  actor.handleEvent({ type: 'DOMDocElementInserted' });
  assert.equal(win.wheel().defaultPrevented, true, 'an empty published set is not a release');
  actor.receiveMessage(lockMessage(false));
  assert.equal(win.wheel().defaultPrevented, false);
});

test('a same-window document swap (about:blank to the real document, document.write) is locked again', () => {
  publish(7);
  const { actor, win } = makeActor({ browserId: 7 });
  actor.handleEvent({ type: 'DOMWindowCreated' });
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  win.swapDocument('document-2');
  assert.deepEqual(win.sheetUris(), [], 'the new document starts without the sheet and without listeners');
  actor.handleEvent({ type: 'DOMDocElementInserted' });
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  assert.equal(win.wheel().defaultPrevented, true);
  unpublish();
});

test('a later lock message repairs a document whose listener the page dropped', () => {
  const { actor, win } = makeActor();
  actor.receiveMessage(lockMessage(true));
  win.swapDocument('document-2');
  actor.receiveMessage(lockMessage(true));
  assert.equal(win.wheel().defaultPrevented, true);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
});

test('pageshow only counts when the page came back from the back/forward cache', () => {
  publish(7);
  const { actor, win } = makeActor({ browserId: 7 });
  actor.handleEvent({ type: 'pageshow', persisted: false });
  assert.equal(win.calls.addListener, 0);
  actor.handleEvent({ type: 'pageshow', persisted: true });
  assert.equal(win.listeners.filter(l => l.type === 'wheel').length, 1);
  unpublish();
});

test('a page restored from the back/forward cache follows the published set, locked or released', () => {
  const { actor, win } = makeActor({ browserId: 7 });
  actor.receiveMessage(lockMessage(true)); // locked, then stored in the cache
  assert.equal(win.wheel().defaultPrevented, true);
  unpublish(); // the card went to Focus meanwhile; the release never reached the stored page
  actor.handleEvent({ type: 'pageshow', persisted: false });
  assert.equal(win.wheel().defaultPrevented, true, 'a plain pageshow decides nothing');
  actor.handleEvent({ type: 'pageshow', persisted: true });
  assert.equal(win.wheel().defaultPrevented, false);
  assert.deepEqual(win.sheetUris(), []);
  publish(7); // back to Desk while stored again
  actor.handleEvent({ type: 'pageshow', persisted: true });
  assert.equal(win.wheel().defaultPrevented, true);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  unpublish();
});

test('when the published lock cannot be read, a cache restore keeps what the page has', () => {
  const { actor, win } = makeActor({ browserId: 7 });
  actor.receiveMessage(lockMessage(true));
  const saved = globalThis.Services;
  globalThis.Services = {}; // no cpmm: reading the set throws
  try { actor.handleEvent({ type: 'pageshow', persisted: true }); } finally { globalThis.Services = saved; }
  assert.equal(win.wheel().defaultPrevented, true);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
});

test('destroying the actor releases whatever it put on the page', () => {
  const { actor, win } = makeActor();
  actor.receiveMessage(lockMessage(true));
  actor.didDestroy();
  assert.equal(win.listeners.filter(l => l.type === 'wheel').length, 0);
  assert.deepEqual(win.sheetUris(), []);
});

test('the top frame keeps its scrollbar metrics message and hides the scrollbar once per document', () => {
  const { actor, win } = makeActor();
  const metrics = actor.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: true } });
  assert.deepEqual(Object.keys(metrics).sort(), ['clientHeight', 'maxScroll', 'scrollHeight', 'scrollTop', 'scrollable']);
  assert.deepEqual(win.sheetUris(), [SHEET_URI]);
  const loadsAfterFirst = win.calls.loadSheet;
  actor.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: true } });
  assert.equal(win.calls.loadSheet, loadsAfterFirst, 'the rail polls often; the sheet is not reloaded each time');
  actor.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: false } });
  assert.deepEqual(win.sheetUris(), []);
  // Focus / Side Dock polling with hide=false on a page that never hid anything does nothing.
  const { actor: other, win: otherWin } = makeActor();
  other.receiveMessage({ name: 'EGDeskCardScroll:Metrics', data: { hideNativeScrollbar: false } });
  assert.equal(otherWin.calls.removeSheet, 0);
});

test('without windowUtils the scrollbar falls back to a style element and still releases', () => {
  const style = { id: '', textContent: '', remove() { doc.head.children = doc.head.children.filter(c => c !== this); } };
  const doc = {
    head: { children: [], appendChild(node) { this.children.push(node); } },
    getElementById(id) { return this.head.children.find(c => c.id === id) || null; },
    createElement() { return { ...style, remove() { doc.head.children = doc.head.children.filter(c => c !== this); } }; },
  };
  const win = makeFakeWindow({ withWindowUtils: false });
  win.document = doc;
  const { actor } = makeActor({ win });
  actor.receiveMessage(lockMessage(true));
  assert.equal(doc.head.children.length, 1);
  assert.match(doc.head.children[0].textContent, /scrollbar-width:none/);
  actor.receiveMessage(lockMessage(false));
  assert.equal(doc.head.children.length, 0);
});

// ---- pure helpers of the published set -----------------------------------------

test('published browser ids are read defensively', () => {
  assert.deepEqual(lockedBrowserIdsFromShared([3, 5, 3, 'x', -1, 0, 1.5, null]), [3, 5]);
  assert.deepEqual(lockedBrowserIdsFromShared(undefined), []);
  assert.deepEqual(lockedBrowserIdsFromShared({ 0: 3 }), []);
  assert.equal(isBrowserWheelLocked([3, 5], 5), true);
  assert.equal(isBrowserWheelLocked([3, 5], 4), false);
  assert.equal(isBrowserWheelLocked([3, 5], undefined), false);
  assert.equal(isBrowserWheelLocked(undefined, 3), false);
});

// ---- parent side: fakes of a <browser> with a frame tree -----------------------

function makeWindowGlobal(name, { remoteType = 'webIsolated=http://a.test', actorThrows = false } = {}) {
  const sent = [];
  return {
    name,
    domProcess: { remoteType },
    sent,
    getActor(actorName) {
      if (actorThrows) throw new Error(`actor ${actorName} does not match this process`);
      return { sendAsyncMessage(message, data) { sent.push({ actorName, message, data }); } };
    },
  };
}
function makeContext(name, windowGlobal, children = []) {
  return { name, currentWindowGlobal: windowGlobal, children };
}
function makeBrowser(browserId, top) {
  top.browserId = browserId;
  return { browsingContext: top, isConnected: true };
}
function makeSharedData() {
  const sets = [];
  let flushes = 0;
  return { sets, get flushes() { return flushes; }, set(key, value) { sets.push({ key, value }); }, flush() { flushes += 1; } };
}

function makeCardTree() {
  const globals = {
    top: makeWindowGlobal('top'),
    same: makeWindowGlobal('same-process iframe'),
    cross: makeWindowGlobal('cross-origin iframe', { remoteType: 'webIsolated=http://b.test' }),
    nested: makeWindowGlobal('iframe in the cross-origin iframe', { remoteType: 'webIsolated=http://b.test' }),
    extension: makeWindowGlobal('extension page frame', { remoteType: 'extension', actorThrows: true }),
  };
  const nested = makeContext('nested', globals.nested);
  const cross = makeContext('cross', globals.cross, [nested]);
  const same = makeContext('same', globals.same);
  const extension = makeContext('extension', globals.extension);
  const loading = makeContext('still-loading', null);
  const top = makeContext('top', globals.top, [same, cross, extension, loading]);
  return { top, globals, all: [top, same, cross, nested, extension, loading] };
}

test('every frame of the page is found, nested and out-of-process ones included', () => {
  const tree = makeCardTree();
  tree.top.getAllBrowsingContextsInSubtree = () => tree.all;
  const browser = makeBrowser(11, tree.top);
  assert.deepEqual(browserBrowsingContexts(browser).map(c => c.name), ['top', 'same', 'cross', 'nested', 'extension', 'still-loading']);
  // Without the engine's own subtree call the children are walked, once each, cycle-safe.
  const plain = makeCardTree();
  plain.top.children.push(plain.top);
  assert.deepEqual(browserBrowsingContexts(makeBrowser(12, plain.top)).map(c => c.name), ['top', 'same', 'cross', 'nested', 'extension', 'still-loading']);
  assert.deepEqual(browserBrowsingContexts({ browsingContext: null }), []);
  assert.deepEqual(browserBrowsingContexts(null), []);
});

test('locking a Browser Card tells the actor of every frame that exists and publishes the id', () => {
  const tree = makeCardTree();
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  const result = registry.setLock(makeBrowser(11, tree.top), true);
  assert.deepEqual(result, { ok: true, locked: true, browserId: 11, frames: 6, sent: 4, skipped: 2 });
  for (const name of ['top', 'same', 'cross', 'nested']) {
    assert.deepEqual(tree.globals[name].sent, [{ actorName: CARD_SCROLL_ACTOR_NAME, message: SET_WHEEL_LOCK_MESSAGE, data: { locked: true } }], name);
  }
  assert.deepEqual(tree.globals.extension.sent, [], 'a frame the actor may not live in is left alone');
  assert.deepEqual(shared.sets, [{ key: WHEEL_LOCK_SHARED_KEY, value: [11] }]);
  assert.equal(shared.flushes, 1, 'new frames must be able to read it at once');
});

test('a frame that appeared since the last sync is told on the next one, nested frames of it too', () => {
  const tree = makeCardTree();
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  const browser = makeBrowser(11, tree.top);
  registry.setLock(browser, true);
  const lateNested = makeWindowGlobal('iframe inside a dynamic iframe');
  const lateGlobal = makeWindowGlobal('dynamically created iframe', { remoteType: 'webIsolated=http://c.test' });
  const late = makeContext('late', lateGlobal, [makeContext('late-nested', lateNested)]);
  tree.top.children.push(late);
  const result = registry.setLock(browser, true);
  assert.equal(result.frames, 8);
  assert.equal(result.sent, 6);
  assert.deepEqual(lateGlobal.sent.map(m => m.data.locked), [true]);
  assert.deepEqual(lateNested.sent.map(m => m.data.locked), [true]);
  assert.deepEqual(tree.globals.top.sent.map(m => m.data.locked), [true, true]);
  assert.equal(shared.sets.length, 1, 'the same locked set is not published again');
});

test('releasing sends the release to every frame and removes the id from the published set', () => {
  const tree = makeCardTree();
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  const browser = makeBrowser(11, tree.top);
  registry.setLock(browser, true);
  const result = registry.setLock(browser, false);
  assert.equal(result.ok, true);
  assert.equal(result.locked, false);
  assert.equal(result.sent, 4);
  assert.deepEqual(tree.globals.nested.sent.map(m => m.data.locked), [true, false]);
  assert.deepEqual(shared.sets.map(s => s.value), [[11], []]);
  assert.equal(registry.isLocked(browser), false);
});

test('the published set only changes when the set of locked cards changes', () => {
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  const a = makeBrowser(21, makeContext('a', makeWindowGlobal('a')));
  const b = makeBrowser(5, makeContext('b', makeWindowGlobal('b')));
  registry.setLock(a, true);
  registry.setLock(a, true);
  registry.setLock(b, false);
  assert.equal(shared.sets.length, 1, 'the surface syncs often; a repeat is not a change');
  registry.setLock(b, true);
  assert.deepEqual(shared.sets.map(s => s.value), [[21], [5, 21]]);
  assert.deepEqual(registry.lockedBrowserIds(), [5, 21]);
  registry.forget(a);
  assert.deepEqual(shared.sets.at(-1).value, [5]);
});

test('a card whose browser was destroyed or replaced drops out of the published set', () => {
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  const gone = makeBrowser(21, makeContext('gone', makeWindowGlobal('gone')));
  const kept = makeBrowser(22, makeContext('kept', makeWindowGlobal('kept')));
  registry.setLock(gone, true);
  registry.setLock(kept, true);
  gone.browsingContext = null; // its frame loader was torn down
  assert.deepEqual(registry.lockedBrowserIds(), [22]);
  registry.setLock(kept, true);
  assert.deepEqual(shared.sets.at(-1).value, [22]);
  // Detached for a moment but still the same browsing context: the entry stays.
  kept.isConnected = false;
  assert.deepEqual(registry.lockedBrowserIds(), [22]);
});

test('a browser without a usable browser id is refused so the caller can use the single-frame path', () => {
  const shared = makeSharedData();
  const registry = createCardWheelLockRegistry({ sharedData: shared });
  for (const browser of [null, {}, { browsingContext: {} }, { browsingContext: { browserId: 0 } }, { browsingContext: { browserId: '7' } }]) {
    const result = registry.setLock(browser, true);
    assert.equal(result.ok, false);
    assert.equal(result.sent, 0);
  }
  assert.deepEqual(shared.sets, []);
});

test('the module-level entry point works against Services.ppmm.sharedData', () => {
  const shared = makeSharedData();
  globalThis.Services.ppmm = { sharedData: shared };
  const tree = makeCardTree();
  const result = setBrowserWheelLock(makeBrowser(41, tree.top), true);
  assert.equal(result.ok, true);
  assert.equal(result.sent, 4);
  assert.deepEqual(shared.sets, [{ key: WHEEL_LOCK_SHARED_KEY, value: [41] }]);
});

// ---- the surface wires it up ----------------------------------------------------

test('the surface registers the card scroll actor for all frames, with the document events the child reads the lock on', () => {
  const start = SURFACE_JS.indexOf('[CARD_SCROLL_ACTOR_NAME]: {');
  assert.ok(start > 0, 'actor registration present');
  const block = SURFACE_JS.slice(start, SURFACE_JS.indexOf('cardScrollActorReady = true;', start));
  assert.match(block, /esModuleURI: 'chrome:\/\/userchrome\/content\/EGDeskCardScrollParent\.sys\.mjs'/);
  assert.match(block, /esModuleURI: 'chrome:\/\/userchrome\/content\/EGDeskCardScrollChild\.sys\.mjs'/);
  assert.match(block, /allFrames: true,/);
  assert.match(block, /remoteTypes: \['web', 'file'\],/);
  assert.match(block, /safeForUntrustedWebProcess: true,/);
  for (const eventName of ['DOMWindowCreated', 'DOMDocElementInserted', 'pageshow']) {
    assert.match(block, new RegExp(`${eventName}: \\{`), `child listens to ${eventName}`);
  }
  assert.doesNotMatch(block, /allFrames: false/);
});

test('syncBrowserCardWheelLock locks the whole card page except in Focus and Side Dock', () => {
  const start = SURFACE_JS.indexOf('function syncBrowserCardWheelLock(card) {');
  assert.ok(start > 0);
  const body = SURFACE_JS.slice(start, SURFACE_JS.indexOf('function syncAllBrowserCardWheelLocks()', start));
  assert.match(body, /const locked = deskCanvasWheelUnifiedOn\(\) && !isCardInFocusOrSideDock\(card\);/);
  assert.match(body, /EGDeskCardScrollFrames\.sys\.mjs/);
  assert.match(body, /\.setBrowserWheelLock\(browser, locked\)/);
  // The single-frame message stays as the fallback when the frames module cannot be used.
  assert.match(body, /sendAsyncMessage\('EGDeskCardScroll:SetWheelLock', \{ locked \}\)/);
});

test('the frames module is plain data and messages: no page content, no URL, no network', () => {
  const source = fs.readFileSync(path.resolve(HERE, '../overlay/resources/EGDeskCardScrollFrames.sys.mjs'), 'utf8');
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|sendQuery)\b/);
  assert.doesNotMatch(source, /\b(documentURI|location\.href|innerHTML|textContent)\b/);
  const child = fs.readFileSync(path.resolve(HERE, '../overlay/resources/EGDeskCardScrollChild.sys.mjs'), 'utf8');
  assert.doesNotMatch(child, /\b(sendAsyncMessage|sendQuery)\b/, 'the child never sends anything out of the content process');
});
