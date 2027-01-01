// What a person added to a memo the Agent laid down is theirs: the Agent's own undo leaves that memo alone, and the person's undo and redo bring it back whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const src = fs.readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b); };

// One memo the Agent laid down as its last step, on a Desk that keeps memos by id.
function desk() {
  const nodes = {}, at = { x: 200, y: 120, width: 240, height: 160 };
  const lay = (id, memo) => (nodes[id] = { id, isConnected: true, dataset: {}, style: {}, classList: { contains: c => c === 'egd-canvas-card' }, _memoRecord: memo,
    querySelector: q => (q === 'textarea' ? { value: memo.text } : null) });
  const history = CanvasLayout.createLayoutHistory(), state = { canvasLayoutHistory: history, boards: {} };
  let made = 0;
  const notices = [];
  const scope = { CanvasLayout, history, state, console, TAG: '', window: { addEventListener() {}, crypto: globalThis.crypto }, document: { getElementById: id => nodes[id] || null, querySelectorAll: () => [] },
    isCardFullscreen: () => false, isDeskCanvasCard: card => Boolean(card), readLiveRect: id => (nodes[id] ? { ...at } : null), persistentEntityGeometry: () => ({ ...at }), applyPersistentEntityGeometry() {},
    closeCanvasCard: card => { card.isConnected = false; delete nodes[card.id]; },
    spawnMemoCard: ({ record, text, point }) => lay('fresh', record ? MemoState.normalizeMemoRecord(record, { now: 5 }) : MemoState.createMemoRecord({ id: `memo-${++made}`, point: point || at, text, now: 5 })),
    retargetRestoredEntityId: (node, id) => { delete nodes[node.id]; node.id = id; nodes[id] = node; },
    cloneJson: v => JSON.parse(JSON.stringify(v)), serializeShapeState: () => null, markAgendaDirty() {}, scheduleGroupFrames() {}, scheduleDeskSessionSave() {}, refreshDeskMinimap() {}, boardNotice: text => notices.push(text), applyHistoryStep: () => false,
    reopenHistoryStep: result => { scope.closeCanvasCard(result.token.view.deref()); return true; } };
  const api = new Function(...Object.keys(scope), `${between('    const atomicUndoSnapshots = new Map();', '    state.undoCanvasLayout = undoLayout;')}\nreturn { undoLayout, redoLayout };`)(...Object.values(scope));
  const memo = lay('m', MemoState.createMemoRecord({ id: 'memo-ai', point: at, text: 'A안과 B안 중 어느 쪽으로 할까요?', now: 1 }));
  const { undoReceipt } = state.recordAtomicUndoGroup('run', { rollbackBoardId: 'b', before: {}, after: { createdCards: [{ id: 'm', kind: 'memo', text: memo._memoRecord.text, geometry: { ...at } }], createdShapes: [] }, movedItems: [] });
  return { ...api, nodes, notices, history, lay, undoReceipt, agentUndo: () => state.undoDeskArrangement(undoReceipt, 'b', () => false),
    record: (...step) => state.recordAtomicUndoGroup(...step), reply: text => { nodes.m._memoRecord = MemoState.appendMemoReply(nodes.m._memoRecord, { author: { kind: 'user' }, text }, { now: 2 }).memo; } };
}

test('AI가 놓은 메모에 사람이 답글을 달면 AI의 되돌리기는 그 메모를 거두지 않는다', () => {
  const untouched = desk();
  assert.ok(untouched.undoReceipt);
  assert.equal(untouched.agentUndo(), true, '아무도 만지지 않은 메모는 거둔다');
  assert.equal(untouched.nodes.m, undefined);

  const answered = desk();
  answered.reply('A안으로 하고 금요일까지');
  assert.equal(answered.agentUndo(), false);
  assert.deepEqual(answered.nodes.m._memoRecord.replies.map(r => r.text), ['A안으로 하고 금요일까지']);

  // Written in the reply line and not sent yet: it is nowhere but on that memo, also after the person went to look at another card.
  const writing = desk();
  let draft = 'A안으로 하';
  writing.nodes.m._egdWriting = () => Boolean(draft);
  assert.equal(writing.agentUndo(), false);
  assert.ok(writing.nodes.m);
  draft = '';
  assert.equal(writing.agentUndo(), true, '쓰던 답글을 지웠으면 다시 거둔다');
});

test('사람이 ⌘Z로 거둔 AI 메모는 ⇧⌘Z로 답글까지 그대로 돌아온다', () => {
  const d = desk();
  d.reply('A안으로 하고 금요일까지');
  d.undoLayout();
  assert.equal(d.nodes.m, undefined);
  d.redoLayout();
  assert.deepEqual([d.nodes.m._memoRecord.id, d.nodes.m._memoRecord.text, d.nodes.m._memoRecord.replies.map(r => r.text)],
    ['memo-ai', 'A안과 B안 중 어느 쪽으로 할까요?', ['A안으로 하고 금요일까지']]);
});

test('쓰다 둔 답글이 있는 메모는 사람의 ⌘Z로도 닫히지 않고, 까닭을 말한다', () => {
  const why = '저장하지 않은 글을 편집 중인 카드가 있어 되돌리지 않았습니다. 글을 저장하거나, 그 카드를 닫기 단추로 닫아 주세요.';
  const d = desk();
  let draft = 'A안으로 하';
  d.nodes.m._egdWriting = () => Boolean(draft);
  assert.equal(d.undoLayout(), true, '눌린 것은 받았다');
  assert.ok(d.nodes.m, '메모가 그대로 있다');
  assert.deepEqual(d.notices, [why]);
  draft = ''; // sent or cleared
  d.undoLayout();
  assert.equal(d.nodes.m, undefined, '걸음은 남아 있어 다시 누르면 거둔다');
  assert.equal(d.notices.length, 1);

  // A memo the person opened: its ⌘Z step closes it as well.
  const own = desk(), mine = own.lay('mine', MemoState.createMemoRecord({ id: 'memo-mine', point: { x: 0, y: 0 }, text: '', now: 1 }));
  own.history.record({ label: 'open-card', extra: { before: { closed: true }, after: { closed: false } }, token: { view: { deref: () => mine } } });
  draft = '금요일까지';
  mine._egdWriting = () => Boolean(draft);
  own.undoLayout();
  assert.ok(own.nodes.mine);
  assert.deepEqual(own.notices, [why]);
  draft = '';
  own.undoLayout();
  assert.equal(own.nodes.mine, undefined);
});

test('AI가 고친 승인 카드에 쓰다 둔 사유는 사람의 ⌘Z로 지워지지 않는다', () => {
  const d = desk(), at = { x: 0, y: 0, width: 460, height: 340 }, drawn = [];
  const card = d.lay('w', { text: '' });
  Object.assign(card, { _memoRecord: null, _widgetRecord: { title: '메일 두 통 보내기' }, _renderWidgetRecord: widget => { drawn.push(widget.title); card._widgetRecord = widget; } });
  const kept = title => ({ id: 'w', widget: { title }, geometry: at });
  d.record('edit', { rollbackBoardId: 'b', before: { updatedWidgets: [kept('메일 보내기')] }, after: { createdCards: [], createdShapes: [], updatedWidgets: [kept('메일 두 통 보내기')] }, movedItems: [] });
  let reason = '금액을 다시 확인';
  card._egdWriting = () => Boolean(reason);
  d.undoLayout();
  assert.deepEqual([drawn, d.notices.length], [[], 1], '다시 그리지 않는다');
  reason = '';
  d.undoLayout();
  assert.deepEqual(drawn, ['메일 보내기']);
});
