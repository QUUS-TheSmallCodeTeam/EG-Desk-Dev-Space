import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function persistDeskSession(');
const persist = source.slice(start, source.indexOf('\n  }', start) + 4);
const geometry = x => ({ x, y: 220, width: 240, height: 160, zIndex: 10 });
const memo = (text, id, n = 2) => ({ id: `egd-memo-card-${n + 3}`, type: 'memo', geometry: geometry(n * 260),
  runtimeState: { id, seq: n, text, anchor: { kind: 'canvas', x: n * 260, y: 220 } } });
const desk = (x, ...notes) => ({ version: 1, savedAt: 10, desk: { zoom: 1, pan: { x: 0, y: 0 } },
  agenda: { id: 'desk' }, cards: [{ type: 'widget', id: 'chart', runtimeState: { title: '업체별 견적' }, geometry: geometry(x) }, ...notes], shapes: [] });
const order = memo('둘째 창: 발주서 초안', 'order');
const phone = memo('첫째 창: 전화 3시', 'phone');
const contract = memo('둘째 창: 계약서 확인', 'contract', 3);
function profile() {
  let primary = JSON.stringify(desk(40));
  const sent = [];
  function open() {
    const store = { windowGuard: Recovery.createDeskWindowGuard({ read: () => primary,
      recovery: { saveWindowCopy() {} }, notify() {} }), saveDesk: s => sent.push(structuredClone(s)) };
    let local;
    const save = runInNewContext(`(${persist})`, {
      SurfaceState: { canPersistDeskSession: () => true }, state: { surface: {}, codex: {} },
      document: { getElementById: () => ({}) }, deskStoreSync: () => store,
      serializeDeskSnapshot: () => structuredClone(local), DESK_SESSION_PREF: 'desk',
      writeSurfacePref: (_, snapshot) => { primary = JSON.stringify(snapshot); return true; }, noteDeskRecord() {},
    });
    return (snapshot, options) => { local = snapshot; return save(options); };
  }
  return { open, read: () => JSON.parse(primary), sent };
}

test('two windows, identical view ids and timestamps: all three memos and the most recent chart move survive both unloads', () => {
  for (const reverse of [true, false]) {
    const p = profile(), first = p.open(), second = p.open();
    second(desk(40, order));
    first(desk(40, memo('', 'phone')));
    first(desk(40, phone));
    first(desk(240, phone));
    second(desk(40, order, contract));
    const exits = [() => first(desk(240, phone), { type: 'unload' }), () => second(desk(40, order, contract), { type: 'unload' })];
    for (const exit of reverse ? exits.reverse() : exits) exit();
    const saved = p.read();
    const notes = saved.cards.filter(c => c.type === 'memo');
    assert.deepEqual(notes.map(c => c.runtimeState.text).sort(), [phone, order, contract].map(c => c.runtimeState.text).sort());
    assert.equal(new Set(notes.map(c => c.id)).size, 3);
    assert.equal(new Set(notes.map(c => c.runtimeState.seq)).size, 3);
    assert.equal(saved.cards.find(c => c.id === 'chart').geometry.x, 240);
    assert.deepEqual(p.sent.at(-1), saved);
    second(desk(100, order, contract));
    first(desk(240, phone));
    assert.equal(p.read().cards.find(c => c.id === 'chart').geometry.x, 100);
  }
});

test('manual history merge preserves a different memo behind an occupied id and does not repeat it', () => {
  const old = desk(240, phone), latest = desk(40, order, contract);
  const incoming = Recovery.prepareDeskRecoveryMerge(old, latest);
  const added = Recovery.missingDeskRecoveryViews(incoming, latest.cards.map(c => c.id)).cards;
  assert.equal(added.length, 1);
  assert.equal(added[0].runtimeState.text, phone.runtimeState.text);
  assert.equal(added[0].runtimeState.seq, 4);
  latest.cards.push(...added);
  assert.equal(Recovery.missingDeskRecoveryViews(Recovery.prepareDeskRecoveryMerge(old, latest), latest.cards.map(c => c.id)).cards.length, 0);
  assert.equal(old.cards[1].id, order.id);
});

test('history merge keeps different content and types while ignoring a geometry-only change', () => {
  const latest = desk(40, order);
  const changed = { ...order, runtimeState: { ...order.runtimeState, id: 'another', text: 'a distinct note' } };
  for (const card of [changed, { ...order, type: 'widget', runtimeState: { title: 'chart' } }]) {
    const incoming = Recovery.prepareDeskRecoveryMerge(desk(240, card), latest);
    const add = Recovery.missingDeskRecoveryViews(incoming, latest.cards.map(c => c.id));
    assert.equal(add.cards.length, 1);
    assert.equal(add.cards[0].type, card.type);
    assert.notEqual(add.cards[0].id, order.id);
  }
});

test('one window keeps the unmodified drawing and does not revive a removed card', () => {
  const p = profile(), save = p.open();
  assert.equal(save(desk(40, order)), true);
  assert.deepEqual(p.read(), desk(40, order));
  assert.equal(save(desk(80)), true);
  assert.deepEqual(p.read(), desk(80));
});

test('two independent edits to the same original note keep both bodies on subsequent saves', () => {
  const p = profile();
  p.open()(desk(40, order));
  const a = p.open(), b = p.open();
  const change = text => desk(40, { ...order, runtimeState: { ...order.runtimeState, text } });
  a(change('A'));
  b(change('B'));
  b(change('B2'));
  a(change('A'));
  assert.deepEqual(p.read().cards.filter(c => c.type === 'memo').map(c => c.runtimeState.text).sort(), ['A', 'B2']);
});
