// A file opened from an answer, from what an answer was given or from the search stands on the Desk only after its folder was asked for: that opening is one step of ⌘Z like any other card's.
// The real openers, the real recording of what was opened and the real history; the folders and the cards are small stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoryUsed from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };
const declaration = name => { const i = source.indexOf(`  function ${name}(`), j = source.indexOf('\n  }\n', i); assert.ok(i >= 0 && j > i, name); return source.slice(i, j + 4); };
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve)); };

// `folder`: what the run's own folder answers ('opened', 'unavailable', 'stale'); `project`: what the folder of the Board answers. Both ask first, then make their card, and answer when let go. `held`: the folder has its card already.
function desk({ folder = 'opened', project = 'opened', verified = true, moves = null, held = false } = {}) {
  const cards = new Map(), hands = new Set(), answers = [], notices = [], history = CanvasLayout.createLayoutHistory();
  const open = id => { const card = { id, isConnected: true, dataset: {}, classList: { contains: name => name === 'egd-canvas-card' }, _fileView: { snapshot: () => ({ fileId: `file-${id}` }) },
    remove() { card.isConnected = false; cards.delete(id); } }; cards.set(id, card); return card; };
  const input = { value: '견적', closest: () => null, matches: () => false }, viewport = { focus() { document.activeElement = viewport; } };
  const document = { documentElement: {}, body: {}, activeElement: input, getElementById: id => (id === 'egd-canvas-viewport' ? viewport : cards.get(id) || null), querySelector: selector => (selector === '.egd-rail-search-input' ? input : null),
    querySelectorAll: selector => (selector === '.egd-canvas-card' ? [...cards.values()] : []) };
  const window = { setTimeout: run => { run(); return 1; }, clearTimeout() {}, requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    addEventListener: (type, run, opts) => { if (!opts?.once) return; const hand = { type, run }; hands.add(hand); opts.signal?.addEventListener('abort', () => hands.delete(hand)); } };
  const state = { codex: { memoryUsedFactsUi: true, activeThreadId: 'room', threads: [{ id: 'room', conversationId: 'talk' }] }, agenda: {}, surface: {}, railSearch: { query: '견적' }, panTarget: { x: 0, y: 0 }, zoomTarget: 1, canvasLayoutHistory: history,
    codexBridge: { readRunOrigin: async () => ({ verified, status: verified ? 'verified' : 'unknown' }) } };
  let made = 0;
  const later = async status => { await new Promise(resolve => setImmediate(resolve)); const card = status === 'outside' ? null : held ? cards.get('memo') : open(`file-${made += 1}`); return new Promise(resolve => answers.push(() => resolve({ status, ...(card && status !== 'stale' ? { cardId: card.id } : {}) }))); };
  const deps = { MemoryUsed, document, window, state, CanvasLayout, MutationObserver: class { observe() {} disconnect() {} }, designVirtualWatch: { isOn: () => false }, el: () => ({}), deskIcon: () => ({}), ViewportExtras: { sameCamera: () => true },
    serializeCardState: card => ({ id: card.id, type: 'file' }), restoreCardFromState: record => open(record.id), focusSwitcherCardTitle: card => card.id, persistentEntityGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    safeViewportWorldRect: () => ({ left: -99, top: -99, right: 99, bottom: 99 }), memoCards: () => [], markAgendaDirty() {}, talkFxApplied() {}, chatCardShowing: () => null, boardNotice: text => notices.push(text),
    closeCanvasCard: card => { api.reopenKeep(card); card.remove(); }, ChatState: { usableArtifact: () => true }, railSearchNsFileFromPath: () => ({ exists: () => true }), chatRefFileCards: new Map(), findConnectedFileCardForPath: () => null, localPathInsideRoot: () => true,
    clearFileOpenNotice() {}, focusCanvasCard() {}, revealOpenCanvasCard() {}, transitionFocusForTargetCard: () => false, closeRailSearchPanel() {}, getCodexThreadById: (codex, id) => codex.threads.find(thread => thread.id === id) || null,
    openVerifiedRunFile: async () => { moves?.(open); return later(folder); }, openBoardProjectFileAt: () => later(project), openBoardProjectFile: () => later(project) };
  const api = new Function(...Object.keys(deps), `${cut('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    ${['revealExistingFileCard', 'openChatFileReference', 'openCodexResultLink', 'openRailSearchFile', 'executeRailSearchResult'].map(declaration).join('\n')}
    ${cut('  const memUsedFiles = new Map();', '  // In a room of several the time line stands')}
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { reopenKeep, reopenBatchRun, reopenHistoryStep, openCodexResultLink, openRailSearchFile, executeRailSearchResult, memUsedOpenFile };`)(...Object.values(deps));
  hands.clear();
  const step = redo => api.reopenBatchRun(redo, () => { const result = (redo ? history.redo : history.undo)(() => null); return result.status === 'empty' ? false : result.status === 'stale' ? 'stale' : api.reopenHistoryStep(result, '되돌릴'); });
  return { cards, notices, hands, open, document, viewport, ids: () => [...cards.keys()].join(' '), undo: () => step(false), redo: () => step(true),
    press: name => api.openCodexResultLink({ type: 'file', target: { path: `/일/${name}` }, conversationId: 'talk', runId: 'run', answerId: 'answer' }),
    given: name => { void api.memUsedOpenFile(`/일/${name}`, { conversationId: 'talk', runId: 'run', answerId: 'answer' }, 'room', null); },
    find: (name, type = 'file') => api.executeRailSearchResult({ key: name, type: 'file', execute: () => api.openRailSearchFile({ name, path: `/일/${name}`, type }) }),
    answer: async () => { await settle(); for (const go of answers.splice(0)) go(); await settle(); } };
}

test('a file opened from an answer goes with one ⌘Z and comes back with ⇧⌘Z, from the folder of its run and from the folder of the Board', async () => {
  for (const verified of [true, false]) {
    const at = desk({ verified }); at.open('memo');
    at.press('견적.md'); await settle();
    assert.equal(at.ids(), 'memo file-1');
    assert.equal(at.undo(), false, 'not opened yet: nothing to take back');
    await at.answer();
    assert.equal(at.undo(), true, verified ? 'the run' : 'the Board'); assert.equal(at.ids(), 'memo');
    assert.equal(at.redo(), true); assert.equal(at.ids(), 'memo file-1');
    assert.equal(at.undo(), true); assert.equal(at.undo(), false, 'one step, not two');
    assert.deepEqual(at.notices, []);
  }
});

test('a file opened from the list of what an answer was given is one step as well', async () => {
  const at = desk(); at.open('memo');
  at.given('견적.md'); await at.answer();
  assert.equal(at.ids(), 'memo file-1');
  assert.equal(at.undo(), true); assert.equal(at.ids(), 'memo'); assert.equal(at.redo(), true); assert.equal(at.ids(), 'memo file-1');
  // Pressed again, the card that still shows it only comes forward.
  assert.equal(at.undo(), true); at.redo(); at.given('견적.md'); await at.answer();
  assert.equal(at.undo(), true); assert.equal(at.undo(), false); assert.equal(at.hands.size, 0);
});

test('a card that came with the press is taken back though its file could not be shown in it', async () => {
  for (const [name, options, act] of [['the run', { folder: 'unavailable' }, 'press'], ['the Board', { verified: false, project: 'not-found' }, 'press'], ['the Board, unreadable', { verified: false, project: 'unavailable' }, 'press'],
    ['searched', { project: 'not-found' }, 'find'], ['searched, unreadable', { project: 'unavailable' }, 'find'], ['given', { folder: 'unavailable' }, 'given']]) {
    const at = desk(options); at.open('memo');
    at[act]('견적.md'); await at.answer();
    assert.equal(at.ids(), 'memo file-1', name);
    assert.equal(at.undo(), true, name); assert.equal(at.ids(), 'memo', name); assert.equal(at.undo(), false, name); assert.equal(at.hands.size, 0, name);
  }
  // The card stood there before: it stays, and nothing was opened.
  const held = desk({ project: 'not-found', held: true }); held.open('memo');
  held.find('견적.md'); await held.answer();
  assert.equal(held.undo(), false); assert.equal(held.ids(), 'memo');
});

test('a file or a folder chosen in the search is one step too, and the keys leave the search field so that ⌘Z reaches it', async () => {
  for (const type of ['file', 'folder']) {
    const at = desk(); at.open('memo');
    at.find('견적', type); await at.answer();
    assert.equal(at.ids(), 'memo file-1'); assert.equal(at.document.activeElement, at.viewport, type);
    assert.equal(at.undo(), true, type); assert.equal(at.ids(), 'memo'); assert.equal(at.undo(), false);
  }
  // The person has gone on to something else meanwhile: the keys stay there.
  const away = desk(), field = { matches: () => false };
  away.find('견적'); away.document.activeElement = field; await away.answer();
  assert.equal(away.document.activeElement, field);
});

test('only the file that was asked for is recorded, though other cards came in the meantime; two files are two steps', async () => {
  const at = desk({ moves: open => { if (!at.cards.has('by itself')) open('by itself'); } });
  at.press('견적.md'); await at.answer(); at.press('도면.md'); await at.answer();
  assert.equal(at.ids(), 'by itself file-1 file-2');
  at.undo(); assert.equal(at.ids(), 'by itself file-1'); at.undo(); assert.equal(at.ids(), 'by itself');
  assert.equal(at.undo(), false);
});

test('what was not opened leaves nothing behind: no step, and nothing goes on listening for the hand', async () => {
  for (const [name, options, act] of [['stale', { folder: 'stale' }], ['no folder', { verified: false, project: 'outside' }], ['given, stale', { folder: 'stale' }, 'given'], ['given, no folder', { folder: 'outside' }, 'given'],
    ['searched, stale', { project: 'stale' }, 'find'], ['searched, outside', { project: 'outside' }, 'find']]) {
    const at = desk(options);
    at[act || 'press']('견적.md');
    await at.answer();
    assert.equal(at.undo(), false, name);
    assert.equal(at.hands.size, 0, `${name}: ${[...at.hands].map(hand => hand.type)}`);
  }
});
