// A card takes the room it needs: a file card with no folder is small, a note that hangs on nothing begins at the top of its paper,
// and a name that lies on a small note is whole and leaves the writing readable under it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as FileCardState from '../overlay/resources/EGDeskFileCardState.sys.mjs';
import * as Memo from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as Labels from '../overlay/resources/EGDeskScreenLabels.sys.mjs';
import { askRow } from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import { createFileCardZone } from '../overlay/resources/surface/EGDeskSurfaceFileCard.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

async function fileCard(t, options = {}, place = { x: 40, y: 50, width: 720, height: 640 }) {
  const node = () => {
    const names = new Set();
    return { style: {}, dataset: {}, isConnected: true, classList: { add: n => names.add(n), remove: n => names.delete(n), contains: n => names.has(n), toggle: (n, on) => (on ? names.add(n) : names.delete(n)) },
      setAttribute() {}, toggleAttribute() {}, append() {}, appendChild() {}, replaceChildren() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false };
  };
  const reveals = [], observers = [];
  let view = null;
  const globals = { document: { querySelector: () => null, querySelectorAll: () => [], documentElement: { dataset: {} } },
    window: { addEventListener() {} }, ResizeObserver: class { constructor(run) { observers.push(run); } observe() {} disconnect() {} },
    ChromeUtils: { importESModule: () => ({ createEGDeskFileServiceCallbacks: () => ({}), createEGDeskNativeFilePickers: () => ({ chooseRoot: async () => ({ rootId: 'r', name: '견적', directoryId: 'd' }) }),
      createEGDeskFileView: deps => (view = { deps, element: node(), snapshot: () => ({}), close: async () => true }) }) } };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => { for (const [key, was] of saved) if (was) Object.defineProperty(globalThis, key, was); else delete globalThis[key]; });
  const zone = createFileCardZone({ FileCardState, allocCardSeq: () => 1, boardNotice() {}, chatBindingNonce: () => 'n', chatInputSourceForView() {}, cloneJson: structuredClone, el: node,
    focusCanvasCard() {}, getCodexThreadById() {}, getProjectTarget: () => null, markAgendaDirty() {}, openChatInputPanel() {}, spawnTerminalCard() {}, state: { codex: {} },
    resolveCanvasCardPlacement: () => ({ ...place }), revealPlacedCanvasCard: (card, at) => reveals.push([at.width, at.height]),
    spawnDeskWindowShell: ({ style }) => { const root = node(); Object.assign(root.style, style); return { root, slots: { identity: node(), actions: node(), content: node() } }; } });
  const card = zone.spawnFileCard(options);
  await card._fileReady;
  const size = () => [card.style.left, card.style.top, card.style.width, card.style.height].map(parseFloat);
  return { card, size, reveals, connect: async () => { await view.deps.chooseRoot(); view.deps.onState({ rootId: 'r' }); }, state: snapshot => view.deps.onState(snapshot), measured: () => observers[0]([{ contentRect: { width: 700 } }]) };
}

test('a file card opens small while it holds one button, and takes its usual size at the first folder', async t => {
  const h = await fileCard(t);
  assert.deepEqual(h.size(), [40, 50, 360, 240]);
  await h.connect();
  assert.deepEqual(h.size(), [40, 50, 720, 640], 'from the same corner, into the place found for it');
  assert.deepEqual(h.reveals.at(-1), [720, 640], 'and the whole of it is brought into view');
  Object.assign(h.card.style, { width: '360px', height: '240px' });
  await h.connect();
  assert.deepEqual(h.size().slice(2), [360, 240], 'another folder changes no size');
});

test('a size the person gave the card stays when the folder is connected', async t => {
  const h = await fileCard(t);
  h.card.style.width = '500px';
  await h.connect();
  assert.deepEqual(h.size().slice(2), [500, 240]);
});

test('connected in the focus view or the side panel, the card grows when it is back on the desk', async t => {
  const h = await fileCard(t);
  h.card.classList.add('egd-card-fullscreen');
  await h.connect();
  assert.deepEqual(h.size().slice(2), [360, 240]);
  h.card.classList.remove('egd-card-fullscreen');
  h.measured();
  assert.deepEqual(h.size().slice(2), [720, 640]);
});

test('a saved card opens in its own size and a card opened with a folder is not small', async t => {
  const own = { x: 5, y: 6, width: 720, height: 640 };
  assert.deepEqual((await fileCard(t, { openMode: 'new', restore: true })).size(), [40, 50, 720, 640], 'its saved size is laid on it by the board');
  assert.deepEqual((await fileCard(t, { openMode: 'new', restore: true, placement: own })).size(), [5, 6, 720, 640]);
});

test('an empty note offers nothing to be done with; the first letter brings the button', () => {
  const i = surface.indexOf('  function syncMemoResolve('); assert.ok(i > 0);
  const sync = Function(`${surface.slice(i, surface.indexOf('\n  }\n', i) + 5)}return syncMemoResolve;`)();
  const hidden = change => { const button = {}; sync({ _memoRecord: { ...Memo.createMemoRecord({ id: 'memo-a', seq: 1, point: { x: 0, y: 0 }, text: '', now: 1 }), ...change } }, button); return button.hidden; };
  assert.equal(hidden({}), true); assert.equal(hidden({ text: ' \n' }), true);
  assert.equal(hidden({ text: '가' }), false); assert.equal(hidden({ replies: [{}] }), false); assert.equal(hidden({ asks: [{}] }), false);
  assert.equal(hidden({ resolved: true }), false, 'the way back never hides');
  assert.match(surface, /syncMemoName\(root\);\n\s+if \(typeof syncMemoResolve === 'function'\) syncMemoResolve\(root\);/, 'while typing');
});

test('the request row says what a press does', () => {
  assert.equal(askRow('견적', { threadId: 't', name: 'Codex', label: 'Codex에게 요청' }).help, '‘Codex’ 대화를 열고 이 글을 입력칸에 넣습니다. 보내기는 직접 누릅니다.');
});

test('at 18% the name of a small card under another card stands whole on two lines; with room for one line it stays one', () => {
  const { CARD_NAME, nameTextWidth, nameTwoLineWidth, placeCardNames } = Labels;
  assert.equal(nameTwoLineWidth('견적서', 10), 0, 'one word is not broken');
  assert.equal(nameTwoLineWidth('바다산업 담당자', 10), nameTextWidth('바다산업', 10));
  const named = (text, box) => ({ z: 1, ...box, text: nameTextWidth(text, CARD_NAME.fontPx) + CARD_NAME.padX * 2, pair: nameTwoLineWidth(text, CARD_NAME.pairFontPx) + CARD_NAME.pairPadX * 2 });
  const at = zoom => { const k = n => n * zoom, box = (id, x, y, width, height) => ({ id, x: k(x), y: k(y), width: k(width), height: k(height) });
    return placeCardNames({ cards: [{ z: 1, text: 0, ...box('web', 0, 0, 600, 400) }, named('바다산업 담당자', box('note', 0, 424, 240, 160)), named('업체별 견적', box('chart', 264, 424, 326, 232)), { z: 1, text: 0, ...box('chat', 620, 0, 420, 700) }] }); };
  for (const id of ['note', 'chart']) { const spot = at(0.18).get(id); assert.deepEqual([spot.at, spot.near, spot.cut, spot.pair], ['inside', false, false, true], id); }
  assert.deepEqual([at(0.4).get('note').cut, at(0.4).get('note').pair], [false, undefined]);
  const long = placeCardNames({ cards: [{ id: 'up', x: 0, y: 0, width: 45, height: 80, z: 1, text: 0 }, named('제어반교체공사 견적', { id: 'note', x: 0, y: 84, width: 45, height: 29 }), { id: 'side', x: 47, y: 0, width: 80, height: 200, z: 1, text: 0 }] }).get('note');
  assert.deepEqual([long.cut, long.pair], [true, undefined], 'two lines that would be cut too only cover more of the card');
});
