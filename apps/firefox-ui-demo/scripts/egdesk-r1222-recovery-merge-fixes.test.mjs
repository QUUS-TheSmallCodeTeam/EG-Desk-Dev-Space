// Two windows on one Desk record: deletions hold, both windows' work stays, and lines stay on their own cards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as Recovery from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { CANVAS_CONNECTOR_MAX_COUNT } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { CANVAS_GROUP_MAX_DEPTH } from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('  function persistDeskSession(');
const persist = source.slice(start, source.indexOf('\n  }', start) + 4);
const copy = value => JSON.parse(JSON.stringify(value));
const at = (x = 0, zIndex = 10) => ({ x, y: 0, width: 240, height: 160, zIndex });
const memo = (n, id, text, more = {}) => ({ id: `egd-memo-card-${n}`, type: 'memo', geometry: at(n * 10), sourceRef: null,
  runtimeState: { version: 1, id, seq: n, anchor: { kind: 'canvas', x: n * 10, y: 0 }, expanded: false, author: { kind: 'user' }, text, revision: 1, resolved: false, replies: [], asks: [], links: [], ...more } });
const label = (n, text, x = n) => ({ id: `egd-shape-${n}`, type: 'label', geometry: at(x), sourceRef: null, runtimeState: { transform: '', text } });
const browser = (uri, title) => ({ id: 'egd-browser-card-3', type: 'browser', geometry: at(), sourceRef: null, runtimeState: { uri, title, firstUseBrowser: false, fixedLogicalHeight: null } });
const chart = { id: 'chart', type: 'widget', geometry: at(), sourceRef: null, runtimeState: { title: '차트', items: [] } };
const line = (id, from, to, name = '') => ({ id, from: { kind: 'card', id: from }, to: { kind: 'card', id: to }, label: name, state: 'idle', direction: 'forward', kind: 'causal' });
const frame = (cardIds, title = '업체') => ({ frameId: 'eframe:a', subjectId: 'a', label: title, cardIds, bounds: { x: 0, y: 0, width: 9, height: 9 }, collapsed: false, updatedAt: 1 });
const deskOf = (cards = [], more = {}) => ({ version: 1, savedAt: 1, desk: { pan: { x: 0, y: 0 }, zoom: 1, activeCardId: null, collapsedViewIds: [] },
  agenda: { id: 'desk', memberCardIds: [], contextBindings: [] }, cards, shapes: [], annotations: [], groups: [], surface: { mode: 'desk' },
  boardProjections: { projections: {}, activeProjectionId: null }, entityFrames: { version: 1, frames: [] }, canvasConnectors: { version: 1, connectors: [] },
  chat: { threads: [], activeThreadId: null, threadDrafts: {} }, ...more });

function profile(first) {
  let raw = JSON.stringify(first), clock = 1;
  const copies = new Map();
  const open = () => {
    const notices = [], d = JSON.parse(raw);
    const recovery = Recovery.createDeskRecoveryStore({ read: key => copies.get(key) ?? null, write: (key, value) => copies.set(key, value), listKeys: () => [...copies.keys()] });
    const store = { windowGuard: Recovery.createDeskWindowGuard({ read: () => raw, recovery, notify: kept => notices.push(kept) }), saveDesk() {} };
    const save = runInNewContext(`(${persist})`, { SurfaceState: { canPersistDeskSession: () => true }, state: { surface: {}, codex: {} },
      document: { getElementById: () => ({}) }, deskStoreSync: () => store, DESK_SESSION_PREF: 'desk', noteDeskRecord() {},
      serializeDeskSnapshot: () => { d.savedAt = ++clock; return copy(d); }, writeSurfacePref: (_, snapshot) => { raw = JSON.stringify(snapshot); return true; } });
    return { d, notices, save: () => save(), remove(id) { d.cards = d.cards.filter(card => card.id !== id); d.shapes = d.shapes.filter(item => item.id !== id); } };
  };
  return { open, read: () => JSON.parse(raw), copies: () => [...copies.values()].map(value => JSON.parse(JSON.parse(value).raw)) };
}
const texts = desk => [...desk.cards, ...desk.shapes].map(view => view.runtimeState.text ?? view.runtimeState.title).sort();
const idOf = (desk, text) => [...desk.cards, ...desk.shapes].find(view => view.runtimeState.text === text)?.id;

test('1: a card pressed to the front, renumbered or renamed is still deleted', () => {
  const p = profile(deskOf([memo(1, 'm', '원본')])), a = p.open(), b = p.open();
  b.save(); a.save();
  a.d.cards[0].geometry.zIndex = 50; a.save();
  assert.equal(p.read().cards[0].geometry.zIndex, 50);
  a.remove('egd-memo-card-1'); a.save();
  assert.deepEqual(texts(p.read()), []);
  // Pressing or moving it in the window that still draws it does not bring it back.
  b.d.cards[0].geometry.zIndex = 99; b.d.cards[0].geometry.x = 300; b.save();
  assert.deepEqual(texts(p.read()), []);

  for (const n of [5, 6]) {
    const q = profile(deskOf()), one = q.open(), two = q.open();
    two.d.cards.push(memo(5, 'b', '둘째 창')); two.save();
    one.d.cards.push({ ...memo(n, 'a', '첫 창'), runtimeState: { ...memo(5, 'a', '첫 창').runtimeState } }); one.save();
    assert.deepEqual(texts(q.read()), ['둘째 창', '첫 창']);
    one.remove(`egd-memo-card-${n}`); one.save(); two.save();
    assert.deepEqual(texts(q.read()), ['둘째 창']);
  }
});

test('1: a card whose text the other window changed is kept when it is deleted here', () => {
  const p = profile(deskOf([memo(1, 'm', '원본')])), a = p.open(), b = p.open();
  b.d.cards[0].runtimeState.text = '고친 글'; b.save();
  a.remove('egd-memo-card-1'); a.save(); a.save();
  assert.deepEqual(texts(p.read()), ['고친 글']);
});

test('2: shapes, marks, lines, groups, frames, rooms and drafts of both windows are saved', () => {
  const p = profile(deskOf([chart, memo(1, 'm', '원본'), memo(2, 'n', '둘')])), a = p.open(), b = p.open();
  const work = (own, n, name) => {
    own.d.shapes.push(label(7, `${name} 도형`, n * 100));
    own.d.annotations.push({ id: `mark-${n}`, items: [{ id: 'i', status: 'kept', text: name }] });
    own.d.canvasConnectors.connectors.push(line(`line-${n}`, 'chart', `egd-memo-card-${n}`, name));
    own.d.chat.threads.push({ id: `room-${n}`, title: name, messages: [] });
    own.d.chat.threadDrafts[`room-${n}`] = `${name} 초안`;
  };
  work(a, 1, '첫 창'); a.d.groups.push({ id: 'g1', viewIds: ['chart', 'egd-memo-card-1'], groupIds: [] }); a.save();
  work(b, 2, '둘째 창'); b.d.entityFrames.frames.push(frame(['egd-memo-card-2'])); b.save();
  a.save(); b.save();
  const saved = p.read();
  assert.deepEqual(saved.shapes.map(item => item.runtimeState.text).sort(), ['둘째 창 도형', '첫 창 도형']);
  assert.equal(new Set(saved.shapes.map(item => item.id)).size, 2);
  assert.deepEqual(saved.annotations.map(item => item.id), ['mark-1', 'mark-2']);
  assert.deepEqual(saved.canvasConnectors.connectors.map(item => item.id), ['line-1', 'line-2']);
  assert.deepEqual(saved.groups.map(item => item.id), ['g1']);
  assert.deepEqual(saved.entityFrames.frames.map(item => item.cardIds), [['egd-memo-card-2']]);
  assert.deepEqual(saved.chat.threadDrafts, { 'room-1': '첫 창 초안', 'room-2': '둘째 창 초안' });
  assert.deepEqual([a.notices, b.notices, p.copies()], [[], [], []]);
  // Each window deletes only its own.
  b.remove('egd-shape-7'); b.save(); a.save();
  assert.deepEqual(p.read().shapes.map(item => item.runtimeState.text), ['첫 창 도형']);
});

test('2: two drafts for one room, or one card put in two groups, stay apart with the notice', () => {
  const room = { threads: [{ id: 'room', title: '대화', messages: [] }], activeThreadId: 'room', threadDrafts: { room: '' } };
  const p = profile(deskOf([], { chat: room })), a = p.open(), b = p.open();
  a.d.chat.threadDrafts.room = '첫 창 초안'; assert.equal(a.save(), true);
  b.d.chat.threadDrafts.room = '둘째 창 초안'; assert.equal(b.save(), false);
  assert.equal(p.read().chat.threadDrafts.room, '첫 창 초안');
  assert.equal(p.copies()[0].chat.threadDrafts.room, '둘째 창 초안');
  assert.deepEqual(b.notices, [true]);

  const q = profile(deskOf([chart, memo(1, 'm', '하나'), memo(2, 'n', '둘')])), one = q.open(), two = q.open();
  one.d.groups.push({ id: 'g1', viewIds: ['chart', 'egd-memo-card-1'], groupIds: [] }); assert.equal(one.save(), true);
  two.d.groups.push({ id: 'g2', viewIds: ['chart', 'egd-memo-card-2'], groupIds: [] }); assert.equal(two.save(), false);
  assert.deepEqual([q.read().groups.map(item => item.id), q.copies()[0].groups.map(item => item.id), two.notices], [['g1'], ['g2'], [true]]);
});

test('2: opening a window alone (room fields, history moved to the bridge) is not a change; a new message is', () => {
  const thread = { id: 'room', title: 'Codex', messages: [{ id: 'm1', content: '질문' }], bindingState: 'verified' };
  const p = profile(deskOf([memo(1, 'm', '원본')], { chat: { threads: [thread], activeThreadId: 'room', threadDrafts: { room: '' } } })), a = p.open(), b = p.open();
  Object.assign(b.d.chat.threads[0], { messages: [], localConversationId: 'c1', coverage: { status: 'unknown' }, routing: { sharedIn: [] }, clientThreadId: 'room' }); b.save();
  a.d.chat.threads[0].messages.push({ id: 'm2', content: '다음 질문' }); a.d.chat.threads[0].updatedAt = 5;
  assert.equal(a.save(), true);
  assert.deepEqual(p.read().chat.threads[0].messages.map(item => item.id), ['m1', 'm2']);
  assert.equal(p.read().chat.threads[0].localConversationId, 'c1');
  // Deleting the room is not undone by that opening.
  const q = profile(deskOf([], { chat: { threads: [thread], activeThreadId: 'room', threadDrafts: {} } })), one = q.open(), two = q.open();
  Object.assign(two.d.chat.threads[0], { messages: [], localConversationId: 'c1', coverage: {} }); two.save();
  one.d.chat.threads = []; one.save();
  assert.deepEqual(q.read().chat.threads, []);
});

test('3: lines, groups, frames, folding, links and pins of a renamed memo go with it', () => {
  const p = profile(deskOf([chart])), a = p.open(), b = p.open();
  b.d.cards.push(memo(5, 'b', '둘째 창')); b.save();
  a.d.cards.push(memo(5, 'a', '첫 창'), memo(6, 'c', '이은 메모', { links: [{ targetViewId: 'egd-memo-card-5' }], anchor: { kind: 'card', cardId: 'egd-memo-card-5', x: 0, y: 0 } }));
  a.d.canvasConnectors.connectors.push(line('l', 'egd-memo-card-5', 'chart'));
  a.d.groups.push({ id: 'g', viewIds: ['egd-memo-card-5', 'chart'], groupIds: [] });
  a.d.entityFrames.frames.push(frame(['egd-memo-card-5']));
  Object.assign(a.d.desk, { collapsedViewIds: ['egd-memo-card-5'], activeCardId: 'egd-memo-card-5' });
  a.save(); a.save();
  const saved = p.read(), mine = idOf(saved, '첫 창'), linked = saved.cards.find(card => card.runtimeState.text === '이은 메모').runtimeState;
  assert.notEqual(mine, 'egd-memo-card-5');
  assert.equal(idOf(saved, '둘째 창'), 'egd-memo-card-5');
  assert.deepEqual([saved.canvasConnectors.connectors[0].from.id, saved.groups[0].viewIds, saved.entityFrames.frames[0].cardIds, saved.desk.collapsedViewIds, saved.desk.activeCardId,
    linked.links[0].targetViewId, linked.anchor.cardId], [mine, [mine, 'chart'], [mine], [mine], mine, mine, mine]);
  // Deleting it takes only its own line and group.
  a.remove('egd-memo-card-5'); a.d.canvasConnectors.connectors = []; a.d.groups = []; a.save();
  assert.equal(idOf(p.read(), '둘째 창'), 'egd-memo-card-5');
  assert.equal(p.read().canvasConnectors.connectors.length + p.read().groups.length, 0);
});

test('3: a line or link to a card the other window deleted goes with that card', () => {
  const p = profile(deskOf([chart, memo(1, 'm', '하나'), memo(2, 'n', '둘')])), a = p.open(), b = p.open();
  a.remove('chart'); a.save();
  b.d.canvasConnectors.connectors.push(line('l', 'chart', 'egd-memo-card-1'));
  b.d.cards[1].runtimeState.links = [{ targetViewId: 'chart' }];
  b.save();
  assert.deepEqual([p.read().canvasConnectors.connectors, p.read().cards.map(card => card.id), p.read().cards[0].runtimeState.links], [[], ['egd-memo-card-1', 'egd-memo-card-2'], []]);
});

test('4: after the other window only opened and closed, a new board and later work still reach the main record', () => {
  const p = profile(deskOf([memo(1, 'm', '원본'), browser('https://a', 'A')])), a = p.open(), b = p.open();
  b.d.cards[1].runtimeState.title = 'B'; b.d.desk.pan = { x: 5, y: 5 }; b.save();
  a.save(); a.d.cards[0].geometry.zIndex = 50; a.save();
  a.d.boardProjections = { projections: { b: { id: 'b', members: [] } }, activeProjectionId: 'b' };
  assert.equal(a.save(), true);
  a.d.cards.push(memo(2, 'n', '보드 뒤 메모'));
  assert.equal(a.save(), true);
  assert.deepEqual([p.read().cards.length, Object.keys(p.read().boardProjections.projections), p.copies().length, a.notices], [3, ['b'], 0, []]);
});

test('4: a board is never joined with another window\'s real change', () => {
  for (const change of [d => d.cards.push(memo(9, 'z', '다른 창')), d => { d.cards[0].geometry.x = 900; }, d => d.shapes.push(label(3, '도형')), d => { d.groups = [{ id: 'g', viewIds: ['egd-memo-card-1', 'chart'] }]; }]) {
    const p = profile(deskOf([memo(1, 'm', '원본'), chart])), a = p.open(), b = p.open();
    change(b.d); b.save();
    a.d.boardProjections = { projections: { b: { id: 'b', members: [] } }, activeProjectionId: 'b' };
    assert.equal(a.save(), false);
    assert.deepEqual([a.notices, Object.keys(p.copies()[0].boardProjections.projections), p.read().boardProjections.projections], [[true], ['b'], {}]);
  }
});

test('5: the merge button does not add an older version of a memo that is here now, and keeps lines on their cards', () => {
  const now = deskOf([memo(1, 'm', '새 글'), memo(5, 'b', '다른 메모')]);
  const old = deskOf([memo(5, 'a', '그때 메모'), memo(1, 'm', '옛 글'), chart], { groups: [{ id: 'g', viewIds: ['egd-memo-card-5', 'chart'], groupIds: [] }],
    canvasConnectors: { version: 1, connectors: [line('l', 'egd-memo-card-5', 'egd-memo-card-1')] } });
  const merged = Recovery.prepareDeskRecoveryMerge(old, now);
  const added = Recovery.missingDeskRecoveryViews(merged, now.cards.map(card => card.id)).cards;
  assert.deepEqual(added.map(card => card.runtimeState.text ?? card.id), ['그때 메모', 'chart']);
  assert.deepEqual(merged.groups[0].viewIds, [added[0].id, 'chart']);
  assert.deepEqual([merged.canvasConnectors.connectors[0].from.id, merged.canvasConnectors.connectors[0].to.id], [added[0].id, 'egd-memo-card-1']);
  // The same memo under another number is still the same memo.
  const moved = Recovery.prepareDeskRecoveryMerge(deskOf([memo(8, 'm', '옛 글')]), now);
  assert.equal(Recovery.missingDeskRecoveryViews(moved, now.cards.map(card => card.id)).cards.length, 0);
});

test('5: a card an Agent laid is the same card when only what is kept about that differs', () => {
  const mark = (more = {}) => ({ by: 'Claude', at: 1, place: ['p'], words: ['w'], ...more }), laid = (view, agentMark) => ({ ...view, ...(agentMark ? { agentMark } : {}) });
  const added = (then, now) => Recovery.missingDeskRecoveryViews(Recovery.prepareDeskRecoveryMerge(deskOf(then), deskOf(now)), now.map(card => card.id)).cards.map(card => card.type);
  const page = browser('https://a', '단가표');
  for (const card of [chart, page]) {
    assert.deepEqual(added([laid(card, mark())], [card]), [], 'the window was closed and opened since');
    assert.deepEqual(added([laid(card, mark())], [laid(card, mark({ lines: ['line'] }))]), [], 'a line was drawn to it since');
  }
  assert.deepEqual(added([laid(chart, mark())], [{ ...chart, runtimeState: { title: '다른 차트', items: [] } }]), ['widget'], 'another chart behind the same id is still kept');
  const file = more => ({ id: 'egd-file-card-7', type: 'file', geometry: { ...chart.geometry }, runtimeState: { version: 1, root: { rootId: 'r', directoryId: 'd', name: '견적 비교' }, fileId: 'f', ...more } });
  assert.deepEqual(added([file()], [file({ name: '가온 견적.md' })]), [], 'the name of its file was not kept yet');

  // Two windows: the Agent's note about its card is no edit of the person, so both windows' work goes into one card.
  const p = profile(deskOf([laid(chart, mark())])), a = p.open(), b = p.open();
  a.d.cards[0].agentMark = mark({ lines: ['a'] }); a.d.cards[0].runtimeState.title = '연 차트'; a.save();
  b.d.cards[0].agentMark = mark({ lines: ['b'] }); b.d.cards[0].geometry.x = 300; b.save();
  assert.deepEqual([texts(p.read()), p.read().cards[0].geometry.x, b.notices.length], [['연 차트'], 300, 0]);

  // Nor is what is kept about the lines and frames it drew: a name the person gave in one window takes that away there.
  const frame = { frameId: 'f', subjectId: 's', label: '견적', cardIds: ['chart'], bounds: { x: 0, y: 0, width: 9, height: 9 } };
  const q = profile(deskOf([chart, page], { canvasConnectors: { version: 1, connectors: [{ ...line('l', 'chart', page.id), agentMark: { run: 'aaaa1111' } }] }, entityFrames: { version: 1, frames: [{ ...frame, agentMark: { run: 'aaaa1111', from: [] } }] } }));
  const one = q.open(), two = q.open(), rows = desk => [desk.canvasConnectors.connectors[0], desk.entityFrames.frames[0]];
  for (const row of rows(one.d)) { row.label = '사람이 지은 이름'; delete row.agentMark; }
  one.save();
  for (const row of rows(two.d)) row.agentMark = { run: 'bbbb2222' };
  two.d.cards[0].geometry.x = 300; two.save();
  assert.deepEqual([rows(q.read()).map(row => row.label), q.read().cards[0].geometry.x, two.notices.length], [['사람이 지은 이름', '사람이 지은 이름'], 300, 0]);

  // Nor about a drawing it made: the words the person wrote on it in one window stay the person's.
  const drawn = { id: 'egd-shape-9', type: 'highlight', geometry: { x: 10, y: 10, width: 90, height: 60, zIndex: 0 }, sourceRef: null, runtimeState: { text: '확인' }, agentMark: { run: 'aaaa1111' } };
  const r = profile(deskOf([chart], { shapes: [drawn] })), here = r.open(), there = r.open();
  Object.assign(here.d.shapes[0], { runtimeState: { text: '금요일까지' }, agentMark: { run: 'aaaa1111', changed: true } }); here.save();
  there.d.cards[0].geometry.x = 300; there.save();
  assert.deepEqual([r.read().shapes.map(shape => [shape.runtimeState.text, shape.agentMark.changed]), r.read().cards[0].geometry.x, there.notices.length], [[['금요일까지', true]], 300, 0]);
});

test('5: one memo changed differently in two windows stays twice, each with its own memo id', () => {
  const p = profile(deskOf([memo(1, 'm', '원본')])), a = p.open(), b = p.open();
  a.d.cards[0].runtimeState.text = '첫 창 글'; a.save();
  b.d.cards[0].runtimeState.text = '둘째 창 글'; b.save();
  b.d.cards[0].runtimeState.text = '둘째 창 글 2'; b.save(); a.save(); b.save();
  assert.deepEqual(texts(p.read()), ['둘째 창 글 2', '첫 창 글']);
  assert.equal(new Set(p.read().cards.map(card => card.runtimeState.id)).size, 2);
  assert.equal(p.read().cards[0].runtimeState.id, 'm');
  b.remove('egd-memo-card-1'); b.save();
  assert.deepEqual(texts(p.read()), ['첫 창 글']);
});

test('6: a page title alone never makes a second browser card; a different address does', () => {
  const p = profile(deskOf([browser('https://a', '처음')])), a = p.open(), b = p.open();
  a.d.cards[0].runtimeState.title = '제목 A'; a.save();
  b.d.cards[0].runtimeState.title = '제목 B'; b.save(); a.save();
  assert.equal(p.read().cards.length, 1);
  a.d.cards = []; a.save();
  assert.equal(p.read().cards.length, 0);
  const q = profile(deskOf([browser('https://a', '처음')])), one = q.open(), two = q.open();
  one.d.cards[0].runtimeState.uri = 'https://b'; one.save();
  two.d.cards[0].runtimeState.uri = 'https://c'; two.save(); two.save();
  assert.deepEqual(q.read().cards.map(card => card.runtimeState.uri).sort(), ['https://b', 'https://c']);
  const same = Recovery.prepareDeskRecoveryMerge(deskOf([browser('https://a', '옛 제목')]), deskOf([browser('https://a', '새 제목')]));
  assert.equal(same.cards[0].id, 'egd-browser-card-3');
});

test('what the canvas would drop on opening is not joined: too many lines, groups nested too deep', () => {
  const lines = (from, count) => Array.from({ length: count }, (_, i) => line(`${from}-${i}`, `${from}-${i}`, 'chart'));
  const p = profile(deskOf([chart])), a = p.open(), b = p.open();
  a.d.canvasConnectors.connectors = lines('a', CANVAS_CONNECTOR_MAX_COUNT); assert.equal(a.save(), true);
  b.d.canvasConnectors.connectors = lines('b', 1); assert.equal(b.save(), false);
  assert.deepEqual(b.notices, [true]);
  const nested = depth => Array.from({ length: depth }, (_, i) => ({ id: `g${i}`, viewIds: [`x${i}`, `y${i}`], groupIds: i ? [`g${i - 1}`] : [] }));
  for (const [depth, joins] of [[CANVAS_GROUP_MAX_DEPTH, true], [CANVAS_GROUP_MAX_DEPTH + 1, false]]) {
    const q = profile(deskOf([chart])), one = q.open(), two = q.open();
    one.d.shapes.push(label(1, '도형')); one.save();
    two.d.groups = nested(depth);
    assert.equal(two.save(), joins);
  }
});
