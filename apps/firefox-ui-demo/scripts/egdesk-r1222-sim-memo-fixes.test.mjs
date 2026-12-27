// The name on a memo leads somewhere, a tool left with Esc looks off, and a line follows a memo that changed size.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = surface.indexOf(from);
  const end = start < 0 ? -1 : surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `surface part not found: ${from.trim()}`);
  return surface.slice(start, end);
};
const fn = name => `${between(`  function ${name}(`, '\n  }\n')}\n  }\n`;
const evaluate = (scope, code) => new Function(...Object.keys(scope), code)(...Object.values(scope));

const desk = (rect, memo, dataset) => {
  const log = { selected: null, pans: [], focused: 0 };
  const card = { id: 'quote', isConnected: true, classList: { contains: name => name === 'egd-canvas-card' },
    querySelector: () => ({ tabIndex: 0, focus() { log.focused += 1; } }) };
  const state = { panTarget: { x: 0, y: 0 }, zoomTarget: 1, setCanvasPanTarget(pan) { log.pans.push(pan); this.panTarget = pan; } };
  const go = evaluate({ state, SurfaceState, document: { getElementById: id => (id === 'quote' ? card : null) },
    focusCanvasCard: node => { log.selected = node.id; }, persistentEntityGeometry: () => rect,
    safeViewportRect: () => ({ left: 100, top: 100, right: 1300, bottom: 800 }) }, `${fn('revealRecordChatCard')}\n${fn('goToMemoTarget')}\nreturn goToMemoTarget;`);
  return { log, press: () => go({ _memoRecord: memo, dataset }) };
};
const pinned = { anchor: { kind: 'card', cardId: 'quote' }, links: [] };
const linked = { anchor: { kind: 'canvas' }, links: [{ targetViewId: 'gone' }, { targetViewId: 'quote' }] };

test('메모의 이름표를 누르면 그 카드를 고르고, 화면 밖일 때만 보이게 옮긴다', () => {
  for (const [memo, memoAnchor] of [[pinned, 'attached'], [linked, 'free']]) {
    const near = desk({ x: 200, y: 200, width: 600, height: 400 }, memo, { memoAnchor });
    assert.equal(near.press(), true);
    assert.deepEqual([near.log.selected, near.log.pans, near.log.focused], ['quote', [], 1]);
    const far = desk({ x: 1500, y: 200, width: 600, height: 400 }, memo, { memoAnchor });
    far.press();
    assert.deepEqual(far.log.pans, [{ x: -800, y: 0 }]);
    far.press();
    assert.equal(far.log.pans.length, 1, 'once it is in view the next press moves nothing');
  }
  const loose = desk({ x: 1500, y: 200, width: 600, height: 400 }, { anchor: { kind: 'canvas' }, links: [] }, { memoAnchor: 'free' });
  assert.equal(loose.press(), false);
  const missing = desk({ x: 1500, y: 200, width: 600, height: 400 }, pinned, { memoAnchor: 'missing' });
  assert.equal(missing.press(), false);
  assert.deepEqual([loose.log.selected, missing.log.selected], [null, null]);
});

test('이름표는 갈 곳이 있을 때만 단추로 읽히고 Tab이 닿는다', () => {
  const badge = { dataset: {}, attrs: { role: 'note' }, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { if (k === 'tabindex') this.tabIndex = -1; delete this.attrs[k]; }, tabIndex: -1 };
  const code = between('      const goTo = anchorState', '      badge.title = anchorState');
  const paint = (anchorState, label, linkedNames = []) => evaluate({ badge, anchorState, label, linked: linkedNames }, code);
  paint('attached', '하늘테크 견적서');
  assert.deepEqual([badge.attrs.role, badge.tabIndex, badge.attrs['aria-label']], ['button', 0, '하늘테크 견적서 위치로 이동']);
  paint('free', '', ['업체별 견적']);
  assert.equal(badge.attrs['aria-label'], '업체별 견적 위치로 이동');
  paint('missing', '');
  assert.deepEqual([badge.attrs, badge.tabIndex], [{ role: 'note' }, -1]);
});

test('마우스로 고른 도구를 Esc로 끝내면 초점이 책상으로 가고, 자판으로 고른 도구는 제자리에 남는다', () => {
  const focused = [];
  const document = { activeElement: null, getElementById: id => ({ focus() { focused.push(id); } }) };
  const makers = evaluate({ document, el: (tag, attrs) => attrs, syncBarState() {}, deskIcon: () => null },
    `${between('    let pointerTool = null;', '    const connectBtn = makeToolBtn(')}\nreturn { makeToolBtn, leaveToolButton };`);
  const button = { focus() { document.activeElement = button; } };
  const tool = makers.makeToolBtn({ id: 'connector', onclick() {} });
  tool.onclick({ detail: 1, currentTarget: button, stopPropagation() {} });
  makers.leaveToolButton();
  assert.deepEqual(focused, ['egd-canvas-viewport']);
  tool.onclick({ detail: 0, currentTarget: button, stopPropagation() {} });
  makers.leaveToolButton();
  assert.equal(focused.length, 1);
  const keys = between('    const onDesignBarKeyDown = (ev) => {', '    const syncDesignBarClearance');
  assert.equal(keys.split('leaveToolButton()').length - 1, 2, 'the connector and the highlighter both leave');
});

test('메모를 펼치거나 접으면 선과 이름을 새 크기에 맞춰 다시 놓는다', () => {
  let syncs = 0;
  const update = evaluate({ MemoState, state: { canvasConnectors: { scheduleSyncAll() { syncs += 1; } } },
    syncMemoCardFrame: root => { root.dataset.memoExpanded = String(root._memoRecord.expanded); },
    renderMemoCard() {}, syncMemoCardPosition() {}, syncMemoLinkUi() {}, markAgendaDirty() {} }, `${fn('updateMemoRecord')}\nreturn updateMemoRecord;`);
  const root = { isConnected: true, dataset: { memoExpanded: 'false' }, _memoRecord: { expanded: false } };
  update(root, { expanded: true });
  assert.equal(syncs, 1);
  update(root, { expanded: true, resolved: true });
  assert.equal(syncs, 1, 'nothing moved');
  update(root, { expanded: false });
  assert.equal(syncs, 2);
});

// b and z are windows, m is the memo; the step wrapper, the re-pin and the undo path are the surface's own.
const undoDesk = memoX => {
  const at = { b: { x: 0, y: 0, width: 100, height: 80 }, z: { x: 900, y: 0, width: 100, height: 80 }, m: { x: memoX, y: 0, width: 90, height: 60 } };
  const memo = { id: 'm', isConnected: true, dataset: {}, style: {}, _memoRecord: MemoState.createMemoRecord({ id: 'memo-m', point: at.m, now: 1 }) };
  const nodes = { b: { id: 'b', isConnected: true, dataset: {} }, z: { id: 'z', isConnected: true, dataset: {} }, m: memo };
  const history = CanvasLayout.createLayoutHistory();
  const windows = () => ['b', 'z'].filter(id => nodes[id]).map(id => ({ id, label: id, rect: { ...at[id] } }));
  const scope = { CanvasLayout, MemoState, history, TAG: '', state: { canvasLayoutHistory: history, applyAtomicUndoGroup() {} }, console, window: { addEventListener() {} },
    document: { getElementById: id => nodes[id] || null, querySelectorAll: () => [memo] }, rectOf: node => ({ ...at[node.id] }), isCardFullscreen: () => false, memoAnchorCandidates: windows,
    updateMemoRecord: (root, next) => { root._memoRecord = next; }, markAgendaDirty() {},
    selected: [], selectedCards: () => scope.selected, mayGroup: () => true, liveCards: () => Object.values(nodes), liveRegions: () => [], safeWorldBox: () => ({ left: 0, top: 0, right: 2000, bottom: 1200 }), boardNotice() {}, persistentEntityGeometry: node => ({ ...at[node.id] }), cloneJson: structuredClone, isDeskCanvasCard: () => true,
    applyPersistentEntityGeometry: (node, next) => Object.assign(at[node.id], next), scheduleGroupFrames() {}, applyMemoLinkStep() {}, applyConnectorStep() {}, reopenHistoryStep() {},
    applyHistoryStep: result => { for (const { id, ...rect } of result.rects) Object.assign(at[id], rect); return result.status !== 'empty'; } };
  const api = evaluate(scope, `${fn('repinMemoCard')}
    ${between('    let gestureCancelPending = false;', '    const worldBox = client')}
    ${between('    const runHistoryStep = ', '    const undoLayout = ')}
    ${between('    const atomicUndoSnapshots = new Map();', '    state.applyAtomicUndoGroup = ')}
    ${between('  const memoTieNow = ', '\n\n')}
    ${between('    const arrangeSelection = () => {', '    // --- [그룹으로 묶기]')}
    return { repinMemoCard, runHistoryStep, memoTiesNow, arrangeSelection };`);
  const read = id => (nodes[id] ? { ...at[id] } : null);
  return { at, memo, nodes, history, tie: () => memo._memoRecord.anchor.cardId || null,
    pin(id) { memo._memoRecord = MemoState.attachMemoToCard(memo._memoRecord, windows().find(item => item.id === id), at.m); },
    keys(x) { const before = read('m'); history.record({ label: 'move', items: [{ id: 'm', before, after: { ...before, x } }] }); at.m.x = x; api.repinMemoCard(memo, at.m); },
    drag(x) { const step = history.startGesture('move', [{ id: 'm', rect: read('m') }]); at.m.x = x; api.repinMemoCard(memo, at.m); step.commit([{ id: 'm', rect: read('m') }]); },
    // What the Canvas does whenever any window moves: a tied memo goes to its place beside its window.
    follow() { const place = MemoState.memoPosition(memo._memoRecord, windows()); if (place?.attached) Object.assign(at.m, { x: place.x, y: place.y }); },
    arrange(...ids) { scope.selected.splice(0, 9, ...ids.map(id => nodes[id])); assert.equal(api.arrangeSelection(), true); },
    // Windows and the memo put elsewhere in one step, the way each caller records it.
    step(how, places) {
      const before = Object.fromEntries(Object.keys(places).map(id => [id, read(id)]));
      const items = () => Object.keys(places).map(id => ({ id, before: before[id], after: { ...before[id], ...places[id] } }));
      const place = () => { for (const [id, to] of Object.entries(places)) Object.assign(at[id], to); };
      if (how === 'arrange') { history.record({ label: 'arrange', items: items() }); return place(); }
      if (how === 'resize') { const held = history.startGesture('resize', items().map(({ id, before: rect }) => ({ id, rect }))); place(); return held.commit(items().map(({ id, after: rect }) => ({ id, rect }))); }
      const tiesBefore = api.memoTiesNow(); place(); api.repinMemoCard(memo, at.m);
      scope.state.recordAtomicUndoGroup('agent', { before: {}, after: {}, movedItems: items(), tiesBefore });
    },
    undo: () => api.runHistoryStep(history.undo(read), ''), redo: () => api.runHistoryStep(history.redo(read), '') };
};

test('옮긴 메모를 되돌리면 원래 이은 카드로 돌아오고, 다시 하면 놓았던 카드로 간다', () => {
  for (const how of ['drag', 'keys']) {
    const w = undoDesk(600);
    w.pin('b');
    const anchor = structuredClone(w.memo._memoRecord.anchor);
    w[how](910);
    assert.equal(w.tie(), 'z', how);
    w.undo();
    assert.deepEqual([w.at.m.x, w.memo._memoRecord.anchor], [600, anchor], how);
    w.redo();
    assert.deepEqual([w.at.m.x, w.tie()], [910, 'z'], how);
  }
});

test('되돌린 메모는 그 자리에 겹친 카드에 붙지 않고, 이은 카드가 닫혔으면 전처럼 자리로 정한다', () => {
  for (const how of ['drag', 'keys']) {
    const free = undoDesk(910);
    free[how](500);
    free.undo();
    assert.deepEqual([free.at.m.x, free.tie()], [910, null], how);
    const closed = undoDesk(600);
    closed.pin('b');
    closed[how](910);
    delete closed.nodes.b;
    closed.undo();
    assert.deepEqual([closed.at.m.x, closed.tie()], [600, null], how);
  }
});

test('크기 바꾸기, 정리, Agent 배치를 되돌려도 메모는 이은 카드에 그대로 이어져 있다', () => {
  const steps = { resize: { m: { x: 560, width: 130 } }, arrange: { m: { x: 400 }, b: { x: 200 } }, agent: { m: { x: 910 }, b: { x: 200 } } };
  for (const [how, places] of Object.entries(steps)) {
    const w = undoDesk(600);
    w.pin('b');
    const anchor = structuredClone(w.memo._memoRecord.anchor);
    w.step(how, places);
    const tied = w.tie();
    for (let i = 0; i < 2; i += 1) {
      w.undo();
      assert.deepEqual([w.at.m.x, w.at.b.x, w.memo._memoRecord.anchor], [600, 0, anchor], how);
      w.redo();
      assert.deepEqual([w.at.m.x, w.tie()], [places.m.x, tied], how);
    }
  }
});

test('자리만 겹쳤던 메모는 그 걸음들을 되돌려도 카드에 붙지 않는다', () => {
  for (const how of ['resize', 'arrange', 'agent']) {
    const w = undoDesk(910);
    w.step(how, { m: { x: 500 } });
    w.undo();
    assert.deepEqual([w.at.m.x, w.tie()], [910, null], how);
  }
});

test('정리하거나 크기를 바꾼 메모는 놓인 자리에 머물고, 되돌리기가 건너뛰지 않는다', async () => {
  for (const [how, act] of [['arrange', w => { Object.assign(w.at.m, { x: 40, y: 30 }); w.pin('b'); w.arrange('b', 'm'); }], ['resize', w => { w.pin('b'); w.step('resize', { m: { x: 560, width: 130 } }); }]]) {
    const w = undoDesk(600);
    act(w);
    await null;
    const placed = { ...w.at.m }, before = how === 'arrange' ? 40 : 600;
    w.follow();
    assert.deepEqual([w.at.m, w.tie()], [placed, 'b'], how);
    assert.equal(w.undo() !== false, true, how);
    w.follow();
    assert.deepEqual([w.at.m.x, w.tie()], [before, 'b'], how);
    w.redo(); w.follow();
    assert.deepEqual([w.at.m, w.tie()], [placed, 'b'], how);
  }
});

test('카드가 앞으로 나와도 그 위에 이은 메모는 카드보다 앞에 남고, 메모끼리와 다른 카드의 앞뒤는 그대로다', () => {
  const layer = { children: [] }, state = {};
  const add = (id, z, x, { tie = null, width = 100, classes = [], ...more } = {}) => {
    const node = { id, parentNode: layer, style: { zIndex: String(z) }, dataset: tie ? { memoAnchor: 'attached' } : {}, classList: { contains: name => classes.includes(name) },
      offsetWidth: width, offsetHeight: 80, at: { x, y: 0, width, height: 80 }, ...(tie ? { _memoRecord: { anchor: { kind: 'card', cardId: tie } } } : {}), ...more };
    layer.children.push(node);
    return node;
  };
  const card = add('card', 5, 0, { width: 400 }), low = add('low', 7, 20, { tie: 'card' }), high = add('high', 9, 60, { tie: 'card' });
  const other = add('other', 8, 200), beside = add('beside', 6, 900, { tie: 'card' }), loose = add('loose', 4, 30);
  const order = () => [...layer.children].sort((a, b) => a.style.zIndex - b.style.zIndex).map(node => node.id).join(' ');
  const memos = [low, high, beside];
  const api = evaluate({ state, document: { getElementById: id => layer.children.find(node => node.id === id) || null }, persistentEntityGeometry: node => node.at,
    parsePxNumber: (value, fallback) => (Number.isFinite(parseFloat(value)) ? parseFloat(value) : fallback) },
  `let cardZ = 9; ${fn('keepTiedMemosInFront')} return { keep: keepTiedMemosInFront, raise: node => { node.style.zIndex = String(++cardZ); } };`);
  const settle = () => { api.keep(memos); const once = order(); api.keep(memos); assert.equal(order(), once); return once; };

  const before = layer.children.map(node => node.style.zIndex);
  api.keep(memos);
  assert.deepEqual(layer.children.map(node => node.style.zIndex), before, 'nothing is written while every memo is in front');
  api.raise(card);
  assert.equal(settle(), 'loose beside other card low high', 'a memo beside its card and an untied memo stay where they were');
  api.raise(other);
  assert.equal(settle(), 'loose beside card low high other');
  // Two cards raised in one turn: the memos go between them, not over the later one.
  api.raise(card); api.raise(other);
  assert.equal(settle(), 'loose beside card low high other');
  // A maximized card covers its memos on purpose; coming back, they are in front again.
  state.cardFullscreen = { cardId: 'card' }; api.raise(card);
  assert.equal(settle(), 'loose beside low high other card');
  state.cardFullscreen = null;
  assert.equal(settle(), 'loose beside other card low high');
  // Being dragged, or kept in the side panel: left alone.
  low._memoDragging = true; high.dataset.sideDockPinned = 'true'; api.raise(card);
  assert.equal(settle(), 'loose beside other low high card');
});

test('메모의 앞뒤는 카드가 달라진 그 화면에서 바로 맞춘다', () => {
  assert.match(fn('ensureMemoAnchorObserver'), /if \(full && typeof keepTiedMemosInFront === 'function'\) keepTiedMemosInFront\(roots\);/);
});

test('숫자로 옮긴 메모는 손으로 놓은 것처럼 새 자리에서 이어지고, 끌어 놓은 메모는 한 번 더 건드리지 않는다', async () => {
  const card = { id: 'card', label: '견적', rect: { x: 0, y: 0, width: 600, height: 400 } };
  const at = { x: 270, y: 218, width: 252, height: 164 };
  const node = { id: 'memo', at, _memoRecord: MemoState.attachMemoToCard(MemoState.createMemoRecord({ id: 'memo', point: at, now: 1 }), card, at) };
  const other = { id: 'other', at: { x: 0, y: 900, width: 100, height: 80 } };
  const nodes = { memo: node, other }, recorded = [], dropped = [];
  let full = false;
  const history = evaluate({ MemoState, document: { getElementById: id => nodes[id] || null }, rectOf: it => ({ ...it.at }), isCardFullscreen: () => full, memoAnchorCandidates: () => [card],
    history: { record: step => { recorded.push(step); return true; } },
    repinMemoCard: (it, to, tie) => { dropped.push([it.id, to, tie]); it._memoRecord = tie ? it._memoRecord : MemoState.moveMemo(it._memoRecord, to, [card]); },
  }, `${between('    const memoTieOf = id =>', '    const rawStartGesture = ')}\nreturn history;`);
  const move = async (item, to, place = true) => {
    const before = { ...item.at }, after = { ...item.at, ...to };
    history.record({ label: 'move', items: [{ id: item.id, before, after }] });
    if (place) item.at = after;
    await null; await null;
    return dropped.splice(0);
  };
  const place = () => { const { x, y } = MemoState.memoPosition(node._memoRecord, [card]); return [Math.round(x), Math.round(y)]; };

  assert.deepEqual(await move(node, { x: 310, y: 230 }), [['memo', { x: 310, y: 230 }, undefined]]);
  assert.deepEqual(place(), [310, 230], 'the next sync finds it where the person put it');
  assert.deepEqual(recorded[0].items[0].tie.before, recorded[0].items[0].tie.after, 'the step itself is recorded as before');
  node._memoRecord = MemoState.moveMemo(node._memoRecord, { x: 40, y: 50 }, [card]);
  assert.deepEqual(await move(node, { x: 40, y: 50 }), [], 'a drop has tied it already');
  assert.deepEqual(await move(node, { x: 80, y: 90 }, false), [], 'it is somewhere else by now');
  assert.deepEqual(await move(other, { x: 5 }), []);
  full = true; assert.deepEqual(await move(node, { x: 120, y: 130 }), []);
});

test('이동 창이 열려 있는 동안 방향키로 옮기는 메모는 카드가 도로 끌고 가지 않고, 창이 닫히면 풀린다', () => {
  const memo = { id: 'memo', _memoRecord: {} }, mate = { id: 'mate', _memoRecord: {} }, chart = { id: 'chart' }, all = { memo, mate, chart };
  const calls = [];
  const hold = evaluate({ CanvasLayout: { expandCanvasGroupSelection: () => ['mate', 'chart'] }, state: {}, document: { getElementById: id => all[id] || null } },
    `${between('    const holdPlacedMemos = ', '    // The answer closes the row, as in the other windows.')}\nreturn holdPlacedMemos;`);
  const dialog = { _revert: () => calls.push(memo._memoDragging) };
  hold(memo, dialog);
  assert.deepEqual([memo._memoDragging, mate._memoDragging, '_memoDragging' in chart], [true, true, false]);
  dialog._revert();
  assert.deepEqual([calls, '_memoDragging' in memo, '_memoDragging' in mate], [[true], false, false], 'let go only after everything is back in place');
  assert.match(surface, /if \(dialog && mode === 'move' && typeof holdPlacedMemos === 'function'\) holdPlacedMemos\(card, dialog\);/);
});

test("'방향키로 옮기기'를 마우스로 눌러도 초점이 그 단추에 가서 방향키가 듣는다", () => {
  const on = {}, focused = [];
  const nudge = { addEventListener: (type, run) => { on[type] = run; }, focus() { focused.push('nudge'); } };
  const dialog = { querySelector: selector => (selector === '[data-testid="placement-nudge"]' ? nudge : null) };
  const open = evaluate({ openPlacementDialog: () => dialog, holdPlacedMemos() {} }, `${between('    const openPlacementWindow = ', '\n    };\n')}\n    };\nreturn openPlacementWindow;`);
  assert.equal(open({}, 'move'), dialog);
  on.click({ currentTarget: nudge });
  assert.deepEqual(focused, ['nudge']);
});

test('카드에 붙은 메모를 다른 카드와 함께 골라 끌면 놓은 자리에 남고, ⌘Z 한 번에 둘 다 돌아간다', () => {
  const card = { id: 'card', label: '견적', rect: { x: 0, y: 0, width: 600, height: 400 } };
  const at = { x: 270, y: 218, width: 252, height: 164 };
  const memo = { id: 'memo', isConnected: true, at, _memoRecord: MemoState.attachMemoToCard(MemoState.createMemoRecord({ id: 'memo', point: at, now: 1 }), card, at), _egdOnChromeDragEnd() {} };
  const free = { id: 'free', isConnected: true, at: { ...at, x: 900 }, _memoRecord: MemoState.createMemoRecord({ id: 'free', point: { x: 900, y: 218 }, now: 1 }) };
  const other = { id: 'other', isConnected: true, at: { x: 0, y: 900, width: 100, height: 80 } };
  const nodes = { memo, free, other }, repinned = [];
  const history = evaluate({ MemoState, state: {}, gestureCancelPending: false, document: { getElementById: id => nodes[id] || null }, rectOf: it => ({ ...it.at }), isCardFullscreen: () => false,
    memoAnchorCandidates: () => [card], history: CanvasLayout.createLayoutHistory(),
    repinMemoCard: (it, to) => { repinned.push(it.id); it._memoRecord = MemoState.moveMemo(it._memoRecord, to, [card]); },
  }, `${between('    const memoTieOf = id =>', '          return step.cancel();\n        },\n      };\n    };\n')}          return step.cancel();\n        },\n      };\n    };\nreturn history;`);
  const all = [other, memo, free], rects = () => all.map(node => ({ id: node.id, rect: { ...node.at } }));
  // The window brings a tied memo back beside it at the next sync.
  const sync = () => { const place = MemoState.memoPosition(memo._memoRecord, [card]); memo.at = { ...memo.at, x: Math.round(place.x), y: Math.round(place.y) }; };
  const drag = (dx, dy) => { const step = history.startGesture('move', rects()); for (const node of all) node.at = { ...node.at, x: node.at.x + dx, y: node.at.y + dy }; const done = step.commit(rects()); sync(); return done; };

  assert.equal(drag(40, 30), true);
  assert.deepEqual([memo.at.x, memo.at.y], [310, 248], 'the memo stays where it was put');
  assert.deepEqual(repinned, ['memo'], 'a memo tied to nothing is left alone');
  const undone = history.undo(id => nodes[id].at);
  assert.equal(undone.status, 'undone');
  assert.deepEqual(undone.rects.map(({ id, x, y }) => [id, x, y]), [['other', 0, 900], ['memo', 270, 218], ['free', 900, 218]]);
  assert.notDeepEqual(undone.ties.memo.anchor, memo._memoRecord.anchor, 'and it is tied again the way it was');
});

test('함께 끌린 메모는 멈췄다 놓아도 놓은 자리에 남고, 어떻게 끝나든 다시 카드를 따라다닌다', () => {
  const card = { id: 'card', label: '견적', rect: { x: 0, y: 0, width: 600, height: 400 } };
  const start = { x: 270, y: 218, width: 252, height: 164 };
  const world = () => {
    const memo = { id: 'memo', isConnected: true, at: { ...start }, _memoRecord: MemoState.attachMemoToCard(MemoState.createMemoRecord({ id: 'memo', point: start, now: 1 }), card, start) };
    const other = { id: 'other', isConnected: true, at: { x: 0, y: 900, width: 100, height: 80 } }, nodes = { memo, other };
    const { history, blur } = evaluate({ MemoState, state: {}, document: { getElementById: id => nodes[id] || null }, rectOf: it => ({ ...it.at }), isCardFullscreen: () => false,
      memoAnchorCandidates: () => [card], history: CanvasLayout.createLayoutHistory(), repinMemoCard: (it, to) => { it._memoRecord = MemoState.moveMemo(it._memoRecord, to, [card]); },
    }, `let gestureCancelPending = false;${between('    const memoTieOf = id =>', '          return step.cancel();\n        },\n      };\n    };\n')}          return step.cancel();\n        },\n      };\n    };\nreturn { history, blur: () => { gestureCancelPending = true; } };`);
    // What the surface does on every frame.
    const frame = () => { if (memo._memoDragging) return; const place = MemoState.memoPosition(memo._memoRecord, [card]); memo.at = { ...memo.at, x: Math.round(place.x), y: Math.round(place.y) }; };
    const rects = () => [other, memo].map(node => ({ id: node.id, rect: { ...node.at } }));
    const by = (dx, dy) => { for (const node of [other, memo]) node.at = { ...node.at, x: node.at.x + dx, y: node.at.y + dy }; frame(); };
    return { memo, history, blur, frame, rects, by, place: () => [memo.at.x, memo.at.y] };
  };
  const stays = (w, name) => {
    w.frame();
    assert.deepEqual([w.place(), '_memoDragging' in w.memo], [[310, 248], false], name);
    assert.equal(w.history.undo(id => (id === 'memo' ? w.memo.at : { x: 40, y: 930, width: 100, height: 80 })).status, 'undone', name);
  };
  const drop = world(), first = drop.history.startGesture('move', drop.rects());
  drop.by(40, 30);
  assert.deepEqual(drop.place(), [310, 248], 'held still for a moment, it stays under the hand');
  first.commit(drop.rects()); stays(drop, 'a drop');

  const away = world(), lost = away.history.startGesture('move', away.rects());
  away.by(40, 30); away.blur(); lost.commit(away.rects()); stays(away, 'the window lost the focus');

  const esc = world(), given = esc.history.startGesture('move', esc.rects());
  esc.by(40, 30); given.cancel(); esc.frame();
  assert.deepEqual([esc.place(), '_memoDragging' in esc.memo, esc.history.size().undo], [[270, 218], false, 0], 'Esc or a lost pointer');

  // With shapes in the selection a second step takes over before the first one is given up.
  const ride = world(), one = ride.history.startGesture('move', ride.rects()), two = ride.history.startGesture('move', ride.rects());
  one.cancel(); ride.by(40, 30); two.commit(ride.rects()); stays(ride, 'a step that took over');

  const size = world(); size.history.startGesture('resize', size.rects());
  assert.equal('_memoDragging' in size.memo, false);
  const inHand = world(); inHand.memo._memoDragging = true;
  inHand.history.startGesture('move', inHand.rects()).cancel();
  assert.equal(inHand.memo._memoDragging, true, 'the memo in the hand is let go by its own drop');
});

test('이은 카드가 닫힌 뒤에 옮긴 메모를 되돌리면 닫힌 카드를 가리키던 표시도 돌아온다', () => {
  for (const how of ['drag', 'keys']) {
    const w = undoDesk(600);
    w.pin('b');
    const b = w.nodes.b, anchor = structuredClone(w.memo._memoRecord.anchor);
    delete w.nodes.b; w.memo.dataset.memoAnchor = 'missing';
    w[how](1300);
    assert.equal(w.tie(), null, how);
    w.memo.dataset.memoAnchor = 'free';
    w.undo();
    assert.deepEqual([w.at.m.x, w.memo._memoRecord.anchor], [600, { ...anchor, at: { x: 600, y: 0 } }], how);
    assert.equal(MemoState.memoPosition(w.memo._memoRecord, []).missing, true, how);
    w.redo(); assert.deepEqual([w.at.m.x, w.tie()], [1300, null], how);
    // The window is back by the time of the undo: tied to it again.
    w.nodes.b = b; w.undo(); assert.deepEqual([w.at.m.x, w.memo._memoRecord.anchor], [600, anchor], how);
  }
});
