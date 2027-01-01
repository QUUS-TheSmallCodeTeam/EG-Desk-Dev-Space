import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as Status from '../overlay/resources/EGDeskRecordStatus.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function persistDeskSession(');
const persist = source.slice(start, source.indexOf('\n  }', start) + 4);
const retry = source.match(/class: 'egd-agenda-switch-action egd-switcher-desk-retry'[^]*?onclick: (.*),/)[1];
const card = id => ({ id, type: 'memo', geometry: { x: 4, y: 8, width: 240, height: 160 }, runtimeState: { id, text: id } });
function setup({ board = true, saveJournal = null } = {}) {
  const base = { version: 1, savedAt: 1, agenda: { id: 'desk' }, desk: { zoom: 1 }, cards: [card('original')], shapes: [],
    chat: { threads: [{ id: 'thread', messages: [] }], threadDrafts: {} }, boardProjections: { projections: board ? { a: { members: [{ viewId: 'original' }] } } : {} } };
  let raw = JSON.stringify(base), local = structuredClone(base), fail = false, diskFull = false;
  const copies = new Map(), journal = [], notices = [];
  const recovery = Recovery.createDeskRecoveryStore({ read: k => copies.get(k) ?? null, listKeys: () => [...copies.keys()],
    write: (k, v) => { if (fail) throw Error('disk full'); copies.set(k, v); } });
  const store = { windowGuard: Recovery.createDeskWindowGuard({ read: () => raw, recovery, notify: kept => notices.push(kept) }),
    saveDesk: s => {
      journal.push(JSON.parse(JSON.stringify(s)));
      return saveJournal?.();
    } };
  const context = { SurfaceState: { canPersistDeskSession: () => true }, state: { surface: {}, codex: {} },
    document: { getElementById: () => ({}) }, deskStoreSync: () => store, DESK_SESSION_PREF: 'desk',
    serializeDeskSnapshot: () => structuredClone(local), deskRecordStatus: Status.RECORD_STATUS_INITIAL,
    writeSurfacePref: (_, s) => { if (fail) return false; raw = JSON.stringify(s); return true; },
    servicesRef: () => ({ prefs: { savePrefFile() { if (diskFull) throw Error('disk full'); } } }),
    noteDeskRecord: (saved, { copy } = {}) => {
      context.deskRecordStatus = Status.nextRecordStatus(context.deskRecordStatus, { saved, copy, at: 100 });
      return context.deskRecordStatus;
    },
    boardNotice: text => { if (text) notices.push(text); } };
  const api = runInNewContext(`${persist}\n({save:persistDeskSession, click:${retry}})`, context);
  return { save: api.save, retry: () => api.click({ stopPropagation() {} }), notices, journal, recovery,
    status: () => Status.recordStatusView(context.deskRecordStatus), read: () => JSON.parse(raw),
    outage: active => { fail = active; }, diskFull: active => { diskFull = active; }, add: id => local.cards.push(card(id)),
    edit: fn => fn(local), change: fn => { const s = JSON.parse(raw); fn(s); raw = JSON.stringify(s); } };
}

test('a verified window copy is a local record but never a successful primary save', () => {
  const p = setup();
  p.change(s => s.cards.push(card('remote')));
  p.add('phone');
  assert.equal(p.save(), false);
  assert.equal(p.status().state, 'copy');
  assert.equal(p.status().retry, false);
  assert.deepEqual(p.notices, [true]);
  assert.deepEqual(p.read().cards.map(c => c.id), ['original', 'remote']);
  assert.equal(JSON.parse(p.recovery.list()[0].raw).cards.at(-1).id, 'phone');
  assert.equal(p.journal.length, 0);
});

test('failed window copy keeps retry; a successful retry does not issue a second failure or overwrite the other window', () => {
  const p = setup();
  p.change(s => s.cards.push(card('remote')));
  p.add('phone');
  p.outage(true);
  assert.equal(p.save(), false);
  assert.equal(p.status().state, 'failed');
  assert.equal(p.status().retry, true);
  assert.equal(p.status().title, '책상을 저장하지 못했습니다.', 'no copy was made, and none is claimed');
  assert.equal(p.recovery.list().length, 0);
  p.outage(false);
  p.retry();
  assert.equal(p.status().state, 'copy');
  assert.deepEqual(p.notices, [false, true]);
  assert.equal(p.read().cards.at(-1).id, 'remote');
  assert.equal(JSON.parse(p.recovery.list()[0].raw).cards.at(-1).id, 'phone');
  assert.equal(p.journal.length, 0);
});

test('opening a second window changes boot metadata but not the board; the first window can still save', () => {
  const p = setup();
  p.change(s => { s.savedAt++; s.chat.threads[0].clientBindingId = null; s.chat.localHistoryBackupKey = 'previous'; });
  p.add('phone');
  assert.equal(p.save(), true);
  assert.equal(p.read().chat.localHistoryBackupKey, 'previous');
  assert.equal(p.read().cards.at(-1).id, 'phone');
  assert.equal(p.recovery.list().length, 0);
  assert.deepEqual(p.notices, []);
});

test('retry after a primary failure uses the latest remote drawing rather than overwriting it', () => {
  const p = setup({ board: false });
  p.add('phone');
  p.outage(true);
  p.save();
  assert.equal(p.status().state, 'failed');
  p.change(s => s.cards.push(card('remote')));
  p.outage(false);
  p.retry();
  assert.equal(p.status().state, 'saved');
  assert.deepEqual(p.read().cards.map(c => c.id), ['original', 'remote', 'phone']);
  assert.deepEqual(p.journal.at(-1), p.read());
});

test('a real draft change is not mistaken for window startup metadata', () => {
  const p = setup();
  p.change(s => { s.chat.threadDrafts.thread = 'new draft'; });
  p.add('phone');
  assert.equal(p.save(), false);
  assert.equal(p.read().chat.threadDrafts.thread, 'new draft');
  assert.deepEqual(p.notices, [true]);
  assert.equal(p.journal.length, 0);
});

test('losing focus to an untouched new window is not an edit or a reason to archive a copy', () => {
  const p = setup();
  p.change(s => { s.savedAt++; s.desk.activeCardId = 'original'; s.chat.threads[0].resuming = false; });
  assert.equal(p.save(), true);
  p.add('phone');
  assert.equal(p.save(), true);
  assert.equal(p.read().cards.at(-1).id, 'phone');
  assert.deepEqual(p.notices, []);
  assert.equal(p.recovery.list().length, 0);
});

test('a local board member can still be edited after an untouched window updated the bindings', () => {
  const p = setup();
  p.change(s => { s.savedAt++; s.chat.threads[0].preparingInput = false; });
  assert.equal(p.save(), true);
  p.edit(s => {
    s.cards[0].runtimeState.text = 'phone';
    s.boardProjections.projections.a.members[0].record = s.cards[0];
  });
  assert.equal(p.save(), true);
  assert.equal(p.read().boardProjections.projections.a.members[0].record.runtimeState.text, 'phone');
  assert.deepEqual(p.notices, []);
  p.change(s => { s.boardProjections.projections.a.members[0].record.runtimeState.text = 'remote'; });
  p.add('new');
  assert.equal(p.save(), false);
  assert.equal(p.read().boardProjections.projections.a.members[0].record.runtimeState.text, 'remote');
  assert.deepEqual(p.notices, [true]);
});

test('a preference accepted in memory can still fail to save to disk', async () => {
  let acknowledge;
  const p = setup({ saveJournal: () => new Promise(resolve => { acknowledge = resolve; }) });
  p.add('phone');
  p.diskFull(true);
  assert.equal(p.save(), false);
  assert.equal(p.status().state, 'failed');
  acknowledge({ stored: 'prefs', offline: true });
  await Promise.resolve();
  assert.equal(p.status().state, 'failed');

  assert.equal(p.save(), false);
  acknowledge({ stored: 'both' });
  await Promise.resolve();
  // The next start opens what the settings hold, not the recovery record: with a copy there, this Desk is still not saved.
  assert.deepEqual([p.status().state, p.status().retry], ['failed', true]);
  assert.match(p.status().title, /복구 기록에 저장됨 \d\d:\d\d:\d\d$/);
});
