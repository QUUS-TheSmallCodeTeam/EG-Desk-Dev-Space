// A step recorded as one group (an Agent's arrange, making a group) brings a memo back to the card it was tied to, not to whatever lies under it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';

const src = fs.readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b); };
const ties = src.includes('  const memoTieNow = ') ? between('  const memoTieNow = ', '\n\n') : '';

// a is the tied card, c lies under the memo's first place, z is where the step puts the memo.
function desk() {
  const at = { a: { x: 0, y: 0, width: 100, height: 80 }, c: { x: 590, y: 0, width: 200, height: 160 }, z: { x: 900, y: 0, width: 200, height: 160 }, m: { x: 600, y: 10, width: 90, height: 60 } };
  const has = (...names) => ({ contains: c => names.includes(c) });
  const memo = { id: 'm', isConnected: true, dataset: {}, style: {}, classList: has('egd-canvas-card', 'egd-memo-card', 'egd-entity-selected'), _memoRecord: MemoState.createMemoRecord({ id: 'memo-m', point: at.m, now: 1 }) };
  const nodes = { m: memo };
  for (const id of 'acz') nodes[id] = { id, isConnected: true, dataset: {}, classList: has('egd-canvas-card') };
  const history = CanvasLayout.createLayoutHistory(), state = { canvasLayoutHistory: history, boards: {} };
  const windows = () => [...'caz'].filter(id => nodes[id]).map(id => ({ id, label: id, rect: { ...at[id] } }));
  const read = id => (nodes[id] ? { ...at[id] } : null), geometry = node => ({ ...at[node.id] });
  const document = { getElementById: id => nodes[id] || null, querySelectorAll: q => (/selected|memo-card/.test(q) ? [memo] : Object.values(nodes)) };
  const scope = { CanvasLayout, MemoState, history, state, document, console, TAG: '', window: { addEventListener() {} }, isCardFullscreen: () => false, memoAnchorCandidates: windows,
    updateMemoRecord: (root, next) => { root._memoRecord = next; }, applyPersistentEntityGeometry: (node, r) => Object.assign(at[node.id], r), persistentEntityGeometry: geometry,
    cloneJson: v => JSON.parse(JSON.stringify(v)), markAgendaDirty() {}, scheduleGroupFrames() {}, scheduleDeskSessionSave() {}, refreshDeskMinimap() {}, boardNotice() {}, closeWidgetMenu() {}, makeToolBtn: c => c };
  const api = new Function(...Object.keys(scope), `${ties}
    ${between('  function repinMemoCard(', '\n  }\n')}\n  }
    ${between('    const atomicUndoSnapshots = new Map();', '    const undoLayout = ')}
    ${between('    const groupBtn = makeToolBtn({', '    const memoBtn = makeToolBtn({')}
    return { repinMemoCard, runHistoryStep, groupBtn, ties: typeof memoTiesNow === 'function' ? memoTiesNow : () => null };`)(...Object.values(scope));
  memo._memoRecord = MemoState.attachMemoToCard(memo._memoRecord, windows().find(w => w.id === 'a'), at.m);
  const go = (id, x) => { at[id].x = x; if (id === 'm') api.repinMemoCard(memo, at.m); };
  const step = (name, moves, tiesBefore = api.ties()) => {
    const before = Object.fromEntries(Object.keys(moves).map(id => [id, read(id)]));
    for (const [id, x] of Object.entries(moves)) go(id, x);
    state.recordAtomicUndoGroup(name, { before: {}, after: {}, movedItems: Object.keys(moves).map(id => ({ id, before: before[id], after: read(id) })), tiesBefore });
  };
  state.entityFrames = { listFrames: () => [], serialize: () => null, syncAll() {}, promoteSubject: d => { go('m', 910); return { frame: { frameId: 'f', label: d.label } }; } };
  return { at, memo, nodes, step, group: () => api.groupBtn.onclick(), tie: () => memo._memoRecord.anchor.cardId || null,
    undo: () => api.runHistoryStep(history.undo(read), ''), redo: () => api.runHistoryStep(history.redo(read), '') };
}

test('묶음 걸음을 되돌리면 메모가 원래 이은 카드로, 다시 하면 놓였던 카드로 간다', () => {
  for (const how of ['step', 'group']) {
    const d = desk(), first = structuredClone(d.memo._memoRecord.anchor);
    if (how === 'step') d.step('s', { m: 910 }); else d.group();
    assert.deepEqual([d.at.m.x, d.tie()], [910, 'z'], how);
    d.undo(); assert.deepEqual([d.at.m.x, d.memo._memoRecord.anchor], [600, first], how);
    d.redo(); assert.deepEqual([d.at.m.x, d.tie()], [910, 'z'], how);
    d.undo(); assert.equal(d.tie(), 'a', how);
  }
});

test('이은 카드가 같은 걸음에서 함께 옮겨져도 메모와의 간격까지 그대로 돌아온다', () => {
  const d = desk(), first = structuredClone(d.memo._memoRecord.anchor);
  d.step('s', { m: 910, a: 300 });
  d.undo();
  assert.deepEqual([d.at.a.x, d.at.m.x, d.memo._memoRecord.anchor], [0, 600, first]);
});

test('한 걸음으로 이어진 두 번의 정리도 처음 이은 카드로 돌아온다', () => {
  const d = desk();
  d.step('s', { m: 910 }); d.step('s', { m: 2000 });
  assert.equal(d.tie(), null);
  d.undo(); assert.deepEqual([d.at.m.x, d.tie()], [600, 'a']);
  d.redo(); assert.deepEqual([d.at.m.x, d.tie()], [2000, null]);
});

test('연결을 적지 않은 옛 걸음과 이은 카드가 닫힌 걸음은 전처럼 자리로 정한다', () => {
  const old = desk(); old.step('s', { m: 910 }, null); old.undo();
  assert.deepEqual([old.at.m.x, old.tie()], [600, 'c']);
  const closed = desk(); closed.step('s', { m: 910 }); delete closed.nodes.a; closed.undo();
  assert.deepEqual([closed.at.m.x, closed.tie()], [600, 'c']);
});

test('자리 정리, 묶음 만들기, 주제 묶기는 옮기기 전에 연결을 적어 걸음에 넘긴다', () => {
  const parts = [between("    if (op === 'arrange' || op === 'arrange_ontology') {\n      const boardDeny", '        movedItems,\n        tiesBefore,\n'), between('    const groupBtn = makeToolBtn({', '            movedItems,\n            tiesBefore,\n'),
    between('    const shouldRecordUndo = recordUndo === true && !destination', '          movedItems,\n          tiesBefore,\n')];
  for (const part of parts) assert.ok(/const tiesBefore = [^\n]*memoTiesNow\(\)/.test(part) && part.indexOf('const tiesBefore') < part.lastIndexOf('recordAtomicUndoGroup'));
});

test('옆 패널에 있는 카드를 옮기기 전으로 되돌려도 패널 안의 모습은 그대로고, 책상의 자리만 돌아간다', () => {
  const style = (x, more = {}) => ({ left: `${x}px`, top: '0px', width: '200px', height: '160px', ...more });
  const place = style(80), card = { id: 'w', isConnected: true, dataset: {}, classList: { contains: () => false }, style: { left: '', top: '', width: '', height: '', zIndex: '' }, _sideDockSnapshot: place };
  const loose = { id: 'l', isConnected: true, dataset: {}, classList: { contains: () => false }, style: style(300) };
  const nodes = { w: card, l: loose }, history = CanvasLayout.createLayoutHistory();
  const geometry = node => { const box = node._sideDockSnapshot || node.style; return { x: parseFloat(box.left), y: parseFloat(box.top), width: parseFloat(box.width), height: parseFloat(box.height) }; };
  const scope = { CanvasLayout, history, state: { canvasLayoutHistory: history, boards: {}, applyAtomicUndoGroup() {} }, document: { getElementById: id => nodes[id] || null }, isCardFullscreen: () => false, arrangeUI: null, cardZ: 0,
    persistentEntityGeometry: geometry, markAgendaDirty() {}, scheduleGroupFrames() {}, scheduleDeskSessionSave() {}, boardNotice() {}, atomicUndoSnapshots: new Map() };
  const run = new Function(...Object.keys(scope), `${between('  function applyPersistentEntityGeometry(', '\n  }\n')}\n  }
    ${between('    const applyHistoryStep = ', '    const readLiveRect = ')}
    ${between('    const runHistoryStep = ', '    const undoLayout = ')} return runHistoryStep;`)(...Object.values(scope));
  const read = id => geometry(nodes[id]);
  for (const extra of [null, { before: { atomicUndoGroup: true, direction: 'undo' }, after: { atomicUndoGroup: true, direction: 'redo' } }]) {
    const items = [['w', 20, 80], ['l', 250, 300]].map(([id, x, to]) => ({ id, before: { ...read(id), x }, after: { ...read(id), x: to } }));
    assert.ok(history.record({ label: 'move', items, extra }));
    for (const [step, w, l] of [['undo', '20px', '250px'], ['redo', '80px', '300px']]) {
      run(history[step](read), '');
      assert.deepEqual([place.left, place.width, loose.style.left], [w, '200px', l], step);
      assert.deepEqual([card.style.left, card.style.top, card.style.width, card.style.height], ['', '', '', ''], 'the panel still sizes the card');
    }
  }
});

test('만든 카드가 옆 패널에 있어도 만들기를 되돌리면 닫힌다', () => {
  assert.match(src, /if \(isDeskCanvasCard\(card\) \|\| card\?\._sideDockSnapshot\) \{\n\s+if \(typeof reopenSpawnUndone/);
});
