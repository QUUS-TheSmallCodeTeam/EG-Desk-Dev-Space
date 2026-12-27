import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLayoutHistory } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const section = (a, b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
function desk() {
  const history = createLayoutHistory(), cards = new Map(), timers = new Map(), handlers = {}, frames = [];
  const state = { canvasLayoutHistory: history }, viewport = {}, dock = { id: 'egd-dock', appendChild(node) { this.chip = node; } };
  const document = { activeElement: dock, getElementById: id => id === dock.id ? dock : cards.get(id), querySelector: () => null,
    querySelectorAll: () => [...cards.values()] };
  const window = { addEventListener: (key, fn) => { handlers[key] = fn; }, requestAnimationFrame: fn => frames.push(fn),
    cancelAnimationFrame() {}, setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout: fn => timers.delete(fn) };
  const open = record => {
    const card = { ...record, isConnected: true, dataset: {}, _deskWindowShell: { requestClose: () => closeCanvasCard(card) } };
    cards.set(record.id, card); return card;
  };
  function closeCanvasCard(card) { api.reopenKeep(card); cards.delete(card.id); card.isConnected = false; return true; }
  const deps = { state, window, document, viewport, history, closeCanvasCard, designVirtualWatch: { isOn: () => true },
    serializeCardState: ({ id, type, geometry, text }) => ({ id, type, geometry, text }), restoreCardFromState: open,
    persistentEntityGeometry: c => c.geometry, safeViewportWorldRect: () => ({ left: 0, right: 500, top: 0, bottom: 500 }),
    deskIcon: () => null, memoCards: () => [], talkFxApplied() {}, markAgendaDirty() {},
    el: () => ({ style: {}, classes: new Set(), get classList() { return { add: name => this.classes.add(name), remove: name => this.classes.delete(name) }; }, listeners: {}, addEventListener(k, f) { this.listeners[k] = f; }, remove() { this.removed = true; },
      matches() { return this.hover; }, getBoundingClientRect: () => ({ left: 10, right: 42, top: 10, bottom: 42 }) }) };
  const api = new Function(...Object.keys(deps), `
    ${section('// EGD-DESIGN-V9-REOPEN-JS-BEGIN', '// EGD-DESIGN-V9-REOPEN-JS-END')}
    ${section('const viewBarHasFocus =', 'const applyHistoryStep =')}
    ${section('const runHistoryStep =', 'const undoLayout =')}
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { reopenKeep, reopenNewest, closeDockHasFocus: typeof closeDockHasFocus === "function" ? closeDockHasFocus : viewBarHasFocus, runHistoryStep };
  `)(...Object.values(deps));
  function close(type) {
    const card = open({ id: 'target', type, geometry: { x: 47, y: 12, width: 155, height: 190 }, text: '내용' });
    const event = { eventPhase: 1, target: { closest: q => q.includes('#egd-dock') } };
    handlers.click(event); closeCanvasCard(card); event.eventPhase = 0; frames.shift()();
    return card;
  }
  return { close, cards, history, api, dock, document, handlers, open, expire() { [...timers].find(([,ms]) => ms === 8000)[0](); } };
}
for (const type of ['memo', 'chat']) test(`${type}: closing comes after chart creation and redo closes only the restored instance`, () => {
  const w = desk(), h = w.history;
  h.record({ label: 'create', extra: { before: {}, after: {} } });
  const old = w.close(type);
  assert.equal(h.size().undo, 2);
  assert.ok(w.api.closeDockHasFocus());
  assert.ok(w.api.runHistoryStep(h.undo()));
  assert.deepEqual(w.cards.get(old.id).geometry, old.geometry);
  assert.equal(w.cards.get(old.id).text, old.text);
  assert.equal(w.api.reopenNewest(), false);
  assert.ok(w.api.closeDockHasFocus(true));
  assert.ok(w.api.runHistoryStep(h.redo()));
  assert.equal(w.cards.size, 0);
  assert.equal(h.size().undo, 2);
  assert.ok(w.api.reopenNewest());
  assert.equal(h.top().label, 'create', 'brought back by the button, the next undo is for what was done before the closing');
});
test('a different view with the same id cannot be closed by redo', () => {
  const w = desk(), old = w.close('memo'); assert.ok(w.history.canUndo()); w.api.runHistoryStep(w.history.undo());
  const replacement = w.open(old);
  assert.equal(w.history.redo().status, 'stale'); assert.equal(w.cards.get(old.id), replacement);
});
test('the top close button forwards the trusted gesture to its own card only', () => {
  const w = desk(), card = w.open({ id: 'c', type: 'chat' });
  const host = { dataset: { cardId: card.id } };
  const button = { closest: q => q.includes('#egd-edge-context-bar') ? host : q.includes('egd-ecb-btn-close') ? button : null };
  const dot = { closest: q => q === '.egd-card-dot-close' ? dot : q === '.egd-canvas-card' ? card : null };
  const event = { eventPhase: 1, target: button, isTrusted: true };
  w.handlers.click(event); w.handlers.click({ target: dot, isTrusted: false }); w.api.reopenKeep(card);
  event.eventPhase = 0; assert.equal(w.history.top()?.label, 'close-card');
});
test('the restore button does not go: after eight seconds it rests, once the pointer or focus has left it', () => {
  for (const mode of ['hover', 'focus', null]) {
    const w = desk(); w.close('memo'); const chip = w.dock.chip;
    if (mode === 'hover') chip.hover = true; else if (mode) w.document.activeElement = chip;
    w.expire(); assert.equal(chip.classes.has('egd-reopen-chip-rest'), !mode);
    const type = mode === 'hover' ? 'pointerleave' : 'blur';
    if (mode) chip.listeners[type]({ type });
    assert.ok(chip.classes.has('egd-reopen-chip-rest')); assert.ok(!chip.removed); assert.ok(w.api.reopenNewest()); assert.ok(chip.removed);
  }
});
