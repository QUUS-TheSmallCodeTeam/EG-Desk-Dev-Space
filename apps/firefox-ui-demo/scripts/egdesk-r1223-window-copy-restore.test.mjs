import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const fn = name => {
  const start = source.search(new RegExp(`  (async )?function ${name}\\(`));
  assert.ok(start >= 0, `missing ${name}`);
  return source.slice(start, source.indexOf('\n  }\n', start) + 5);
};
const clone = value => JSON.parse(JSON.stringify(value));
const memo = (id, x, text) => ({ id, type: 'memo', geometry: { x, y: 0, width: 240, height: 160, zIndex: 1 },
  runtimeState: { id: `note-${id}`, seq: Number(id.slice(2)), text, anchor: { kind: 'canvas', x, y: 0 } } });
const room = (id, ...lines) => ({ id, title: id, messages: lines.map((content, i) => ({ id: `${id}-${i}`, content })) });
// A Desk with an open Board: two windows that both changed it are not joined.
const desk = (a, b, text, ...threads) => ({ version: 1, savedAt: 1, agenda: { id: 'desk' }, desk: { zoom: 1, pan: { x: 0, y: 0 } },
  cards: [memo('m-1', a, text), memo('m-2', b, '납기')], shapes: [], chat: { threads },
  boardProjections: { projections: { p: { id: 'p', boardId: 'board', title: '보드', members: [], idMap: {}, source: { agenda: { id: 'board' } } } } } });
const spots = state => state.cards.map(card => card.geometry.x);

function profile(first, { store: online = false } = {}) {
  const prefs = new Map([['desk', JSON.stringify(first)]]);
  const sent = [];
  let made = 0;
  const open = () => {
    const w = { drawing: JSON.parse(prefs.get('desk')), notices: [], redraws: 0, closes: true };
    const recovery = Recovery.createDeskRecoveryStore({ read: key => prefs.get(key) ?? null, write: (key, raw) => prefs.set(key, raw),
      listKeys: prefix => [...prefs.keys()].filter(key => key.startsWith(prefix)), makeId: () => `copy${++made}`, now: () => made });
    const guard = Recovery.createDeskWindowGuard({ read: () => prefs.get('desk'), recovery, notify() {} });
    const store = { windowGuard: guard, saveDesk: async state => {
      if (!guard.current()) return { conflict: true };
      if (!online) return { stored: 'prefs' };
      sent.push(clone(state));
      return { stored: 'both' };
    } };
    const context = { deskHistory: { busy: false, rows: [] }, state: { surface: {}, codex: {}, boards: {} }, SurfaceState: { canPersistDeskSession: () => true },
      document: { getElementById: id => (id === 'egd-canvas-layer' ? {} : null) }, deskStoreSync: () => store, recoveryStore: () => recovery,
      rawDeskRecord: () => prefs.get('desk'), serializeDeskSnapshot: () => clone(w.drawing), DESK_SESSION_PREF: 'desk',
      writeSurfacePref: (key, value) => { prefs.set(key, JSON.stringify(value)); return true; }, noteDeskRecord() {}, renderDeskHistoryPanel() {},
      boardNotice: text => w.notices.push(text), portableImportHold: false,
      redrawDeskFromState: async state => {
        w.redraws += 1;
        if (!w.closes) return false;
        w.drawing = { ...clone(state), chat: w.drawing.chat };
        return true;
      } };
    const api = runInNewContext(`${fn('persistDeskSession')}\n${fn('restoreDeskWindowCopy')}\n${fn('restoreDeskGeneration')}\n({ persistDeskSession, restoreDeskGeneration })`, context);
    return Object.assign(w, { guard, save: () => api.persistDeskSession(), restore: key => api.restoreDeskGeneration(key), rows: () => guard.rows() });
  };
  return { open, sent, desk: () => JSON.parse(prefs.get('desk')) };
}

test('복구 기록: the copy of the window that saved late brings its moves and words back after a restart, and that can be undone', async () => {
  for (const online of [false, true]) {
    const p = profile(desk(0, 300, '견적'), { store: online });
    const first = p.open(), late = p.open();
    first.drawing = desk(0, 900, '견적');
    assert.equal(first.save(), true);
    late.drawing = desk(500, 300, '견적 다시');
    assert.equal(late.save(), false, 'the late window does not write over the first one');
    assert.deepEqual(spots(p.desk()), [0, 900]);

    const next = p.open(), [row] = next.rows();
    assert.equal(await next.restore(row.generation), true);
    assert.deepEqual(spots(p.desk()), [500, 300]);
    assert.equal(p.desk().cards[0].runtimeState.text, '견적 다시');
    assert.match(next.notices.at(-1), /되돌리기 전 상태도 복구 기록에 남아 있습니다/);

    // The Desk it took the place of is still there: in the journal, or as a copy while the journal cannot be reached.
    if (online) { assert.deepEqual(spots(p.sent.find(state => spots(state)[1] === 900)), [0, 900]); continue; }
    const before = next.rows().find(item => spots(next.guard.record(item.generation).state)[1] === 900);
    assert.equal(await next.restore(before.generation), true);
    assert.deepEqual(spots(p.desk()), [0, 900]);
  }
});

test('복구 기록: chosen in the late window itself, its screen becomes the Desk without closing anything; the other window is not overwritten in silence', async () => {
  const p = profile(desk(0, 300, '견적', room('r', '하나')));
  const first = p.open(), late = p.open();
  first.drawing = desk(0, 900, '견적', room('r', '하나', '둘'));
  first.save();
  late.drawing = desk(500, 300, '견적', room('r', '하나'));
  late.save();
  assert.equal(await late.restore(late.rows()[0].generation), true);
  assert.equal(late.redraws, 0);
  assert.deepEqual(spots(p.desk()), [500, 300]);
  assert.equal(p.desk().chat.threads[0].messages.length, 2, 'what was said in the other window stays');
  late.drawing.cards[0].geometry.x = 520;
  assert.equal(late.save(), true, 'the window saves normally again');
  assert.deepEqual(spots(p.desk()), [520, 300]);
  assert.equal(p.desk().chat.threads[0].messages.length, 2);

  first.drawing.cards[1].geometry.x = 950;
  assert.equal(first.save(), false);
  assert.deepEqual(spots(p.desk()), [520, 300]);
  const kept = first.rows().map(item => spots(first.guard.record(item.generation).state).join());
  assert.ok(kept.includes('0,900') && kept.includes('0,950') && kept.includes('500,300'), 'every version is still in the list');
});

test('복구 기록: when a screen cannot be closed the saved Desk stays as it was', async () => {
  const p = profile(desk(0, 300, '견적'));
  const first = p.open(), late = p.open();
  first.drawing = desk(0, 900, '견적'); first.save();
  late.drawing = desk(500, 300, '견적'); late.save();
  const next = p.open();
  next.closes = false;
  assert.equal(await next.restore(next.rows()[0].generation), false);
  assert.deepEqual(spots(p.desk()), [0, 900]);
  assert.match(next.notices.at(-1), /마치지 못했습니다/);
  assert.equal(await next.restore('egdesk.deskRecovery.v1.none'), false);
  assert.match(next.notices.at(-1), /지금 작업은 그대로입니다/);
});

test('복구 기록: a window copy offers the same two ways back as any other point', () => {
  const start = source.indexOf('  function deskHistoryPreviewView(');
  const body = source.slice(start, source.indexOf('\n  }\n', start));
  assert.doesNotMatch(body, /record\.local/);
});

test('two windows: chat joined on taking the Desk over does not hide a card the other window added', () => {
  const plain = (...cards) => ({ ...desk(0, 300, '견적', room('r', '하나')), cards, boardProjections: { projections: {} } });
  let raw = JSON.stringify(plain(memo('m-1', 0, '견적')));
  const recovery = { saveWindowCopy() {}, isWindowCopy: () => false, keepWindowCopy() {} };
  const open = () => {
    const guard = Recovery.createDeskWindowGuard({ read: () => raw, recovery, notify() {} });
    return drawing => {
      const next = guard.prepare(clone(drawing));
      if (guard.protect(next)) return false;
      raw = JSON.stringify(next);
      guard.accepted(next);
      return true;
    };
  };
  const first = open(), second = open();
  assert.equal(second(plain(memo('m-1', 0, '견적'), memo('m-2', 300, '둘째 창의 메모'))), true);
  assert.equal(first(plain(memo('m-1', 40, '견적'))), true, 'joined: the first window does not draw the new memo');
  const board = { ...plain(memo('m-1', 40, '견적')), boardProjections: desk(0, 0, '').boardProjections };
  first(board);
  assert.ok(JSON.parse(raw).cards.some(card => card.runtimeState.text === '둘째 창의 메모'), 'opening a Board does not drop it');
});

test('two windows: once the other window is closed, making a Board is saved as before instead of counting as a conflict', () => {
  const p = profile({ ...desk(0, 300, '견적', room('r', '하나')), boardProjections: { projections: {} } });
  const first = p.open(), second = p.open();
  second.drawing.chat.threads[0].clientBindingId = 'opened'; // opening a window rewrites this by itself
  assert.equal(second.save(), true);
  assert.equal(first.save(), true);
  first.drawing = { ...desk(120, 300, '견적', room('r', '하나')), agenda: { id: 'board', title: '견적보드' } };
  assert.equal(first.save(), true);
  first.drawing.cards[0].geometry.x = 140;
  assert.equal(first.save(), true);
  assert.deepEqual([p.desk().agenda.id, ...spots(p.desk())], ['board', 140, 300]);
  assert.deepEqual(first.rows(), []);

  second.drawing.cards[1].geometry.x = 700;
  assert.equal(second.save(), false, 'a window still on the earlier Desk keeps a copy');
  assert.equal(p.desk().agenda.id, 'board');
});
