// A link that opens a new page while a card is shown large, and the keys after an address is entered. The real functions run; only the DOM and the card factory are small stand-ins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(process.env.EGD_REOPEN_SOURCE || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => { const i = source.indexOf(`  function ${name}(`); assert.ok(i >= 0, name); return source.slice(i, source.indexOf('\n  }\n', i) + 5); };

function popup({ large, split = null, fromPage = true, keysInPage = false }) {
  const did = [];
  const state = { cardFullscreen: large ? { cardId: large, mode: 'focus', ...(split ? { split: { cardId: split } } : {}) } : null };
  const page = { id: 'egd-browser-card-1', dataset: {}, _xulBrowser: { browsingContext: { originAttributes: { userContextId: 0, privateBrowsingId: 0 } } } };
  const env = {
    state, document: { activeElement: keysInPage ? page._xulBrowser : null }, window: { setTimeout() {} }, boardNotice: text => did.push(text), reopenOpened: () => null,
    browserPopupSource: () => (fromPage ? page : null), browserPopupExternalAllowed: () => true,
    exitCardFullscreen(card, options) { did.push(['large view ends', card, { ...options }]); state.cardFullscreen = null; return true; },
    spawnBrowserCard(url, options) { did.push(['card', url, options.background === true ? 'behind' : 'in front']); return { id: 'egd-browser-card-2' }; },
  };
  const open = new Function(...Object.keys(env), `${fn('spawnBrowserPopup')}\nreturn spawnBrowserPopup`)(...Object.values(env));
  return { did, open, state };
}

const NEW = { spec: 'https://example.test/new' }, PRESSED = { hasValidUserGestureActivation: true };
for (const [name, view] of [['shown large', { large: 'egd-browser-card-1' }], ['beside the large card', { large: 'egd-memo-card-1', split: 'egd-browser-card-1' }]]) {
  test(`a link in the page ${name}: the large view ends first, the camera stays for the new card, and the new card is in front`, () => {
    const { did, open } = popup(view);
    assert.equal(open(NEW, PRESSED)?.id, 'egd-browser-card-2');
    assert.deepEqual(did, [['large view ends', null, { preserveCamera: true }], ['card', NEW.spec, 'in front']]);
  });
}

test('while a memo is shown large, a window opened by a page behind it leaves the view alone and waits behind it', () => {
  const { did, open, state } = popup({ large: 'egd-memo-card-1' });
  assert.equal(open(NEW, PRESSED)?.id, 'egd-browser-card-2');
  assert.deepEqual(did, [['card', NEW.spec, 'behind']]);
  assert.equal(state.cardFullscreen.cardId, 'egd-memo-card-1');
});

test('a link in the page the keys are in is shown at once: a web card in the side panel, beside a memo shown large', () => {
  const { did, open } = popup({ large: 'egd-memo-card-1', keysInPage: true });
  assert.equal(open(NEW, PRESSED)?.id, 'egd-browser-card-2');
  assert.deepEqual(did, [['large view ends', null, { preserveCamera: true }], ['card', NEW.spec, 'in front']]);
});

test('a link pressed in another app is shown at once, also while a memo is shown large', () => {
  const { did, open } = popup({ large: 'egd-memo-card-1', fromPage: false });
  assert.equal(open(NEW)?.id, 'egd-browser-card-2');
  assert.deepEqual(did, [['large view ends', null, { preserveCamera: true }], ['card', NEW.spec, 'in front']]);
});

test('with no large view, the new card opens in front as before', () => {
  const { did, open } = popup({ large: null });
  open(NEW, PRESSED);
  assert.deepEqual(did, [['card', NEW.spec, 'in front']]);
});

test('a window that is refused leaves the large view as it was', () => {
  const { did, open } = popup({ large: 'egd-browser-card-1', fromPage: false });
  assert.equal(open(NEW, null, null, { deferInitialLoad: true }), null);
  assert.equal(did.some(step => step[0] === 'large view ends'), false);
});

test('a page opened from a card shown large is made as seen from where the Desk was, not from close to that card', () => {
  const { did, open, state } = popup({ large: 'egd-browser-card-1' });
  state.cardFullscreen.previousCamera = { pan: { x: 10, y: 20 }, zoom: 1 };
  state.setCanvasViewportTarget = (camera, options) => did.push(['camera', camera, options]);
  open(NEW, PRESSED);
  assert.deepEqual(did.map(step => step[0]), ['large view ends', 'camera', 'card']);
  assert.deepEqual(did[1], ['camera', { pan: { x: 10, y: 20 }, zoom: 1 }, { immediate: true }]);
});

function addressBar(accepts) {
  const from = source.indexOf("    urlInput.addEventListener('keydown', (ev) => {"), to = source.indexOf("    urlInput.addEventListener('focus'", from);
  assert.ok(from > 0 && to > from);
  const did = [];
  let onKey = null;
  const env = {
    urlInput: { value: ' example.test ', addEventListener: (type, handler) => { onKey = handler; }, blur: () => did.push('blur') },
    card: { _xulBrowser: { focus: () => did.push('page has the keys') } }, browserState: { uri: 'https://before.test/' },
    browserVisibleAddress: uri => uri, navigateBrowser: url => { did.push(url); return accepts ? {} : null; },
  };
  new Function(...Object.keys(env), source.slice(from, to))(...Object.values(env));
  return { did, env, press: extra => onKey({ key: 'Enter', preventDefault() {}, stopPropagation() {}, ...extra }) };
}

test('Enter on an address gives the keys to the page', () => {
  const bar = addressBar(true);
  bar.press();
  assert.deepEqual(bar.did, ['example.test', 'page has the keys']);
});

test('a refused address, an empty one and a Korean letter still being composed keep the keys in the bar', () => {
  const refused = addressBar(false);
  refused.press();
  assert.deepEqual(refused.did, ['example.test']);
  const empty = addressBar(true);
  empty.env.urlInput.value = ' ';
  empty.press();
  assert.deepEqual(empty.did, []);
  const composing = addressBar(true);
  composing.press({ isComposing: true });
  assert.deepEqual(composing.did, []);
});
