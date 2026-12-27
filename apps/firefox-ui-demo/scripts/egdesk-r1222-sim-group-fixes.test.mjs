// A person can take a work group apart, name it and pull a card out of it, each with one undo.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = surface.indexOf(from);
  const end = start < 0 ? -1 : surface.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, `surface part not found: ${from.trim().slice(0, 60)}`);
  return surface.slice(start, end);
};
const evaluate = (scope, code) => new Function(...Object.keys(scope), code)(...Object.values(scope));

const makeStore = () => {
  const rects = {
    a: { x: 100, y: 200, width: 200, height: 100 },
    b: { x: 340, y: 200, width: 200, height: 100 },
    c: { x: 340, y: 340, width: 200, height: 100 },
  };
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: id => rects[id] || null,
    setCardPosition: (id, x, y) => { rects[id] = { ...rects[id], x, y }; },
  });
  store.promoteSubjectToFrame({ frameId: 'f1', subjectId: 'desk-group-1', label: '작업 묶음 1', cardIds: ['a', 'b', 'c'] });
  store.promoteSubjectToFrame({ frameId: 'f2', subjectId: 'desk-group-2', label: '작업 묶음 2', bounds: { x: 900, y: 200, width: 320, height: 180 } });
  store.setConceptLinks([{ fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: '다음' }]);
  return { rects, store };
};

const editor = ({ store, connectors, records, dirty = [] }) => evaluate({
  state: {
    entityFrames: {
      getFrame: store.getFrame, serialize: store.serialize, updateFrameMetadata: store.updateFrameMetadata,
      removeFrame: id => { store.removeFrame(id); connectors.splice(0); },
    },
    canvasConnectors: { serialize: () => ({ connectors: structuredClone(connectors) }), syncAll() {} },
    recordAtomicUndoGroup: (token, step) => records.push(step),
  },
  document: { getElementById: id => ({ id, dataset: id === 'a' ? { projectionId: 'board-1' } : {} }) },
  refreshDeskMinimap() {},
  markAgendaDirty: (reason, card) => dirty.push(card.id),
}, `${between('  function editEntityFrame(', '\n  }\n')}\n  }\nreturn editEntityFrame;`);

test('풀면 틀만 사라지고 카드는 그대로이며, 되돌리기 한 단계에 이름·소속·연결선이 모두 들어 있다', () => {
  const { rects, store } = makeStore();
  const connectors = [{ id: 'k1', from: { kind: 'frame', id: 'f1' }, to: { kind: 'card', id: 'z' } }];
  const records = [];
  const dirty = [];
  const cardsBefore = structuredClone(rects);
  const framesBefore = store.serialize();
  assert.equal(editor({ store, connectors, records, dirty })('f1', frames => frames.removeFrame('f1')), true);
  assert.equal(store.getFrame('f1'), null);
  assert.deepEqual(rects, cardsBefore);
  assert.deepEqual(dirty, ['a']);
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].before.frames, framesBefore);
  assert.equal(records[0].before.connectors.connectors.length, 1);
  assert.equal(records[0].after.connectors.connectors.length, 0);
  store.hydrate(records[0].before.frames);
  assert.deepEqual(store.serialize(), framesBefore);
  assert.deepEqual(rects, cardsBefore);
});

test('묶음의 머리와 빈 안쪽을 오른쪽 클릭하면 그 묶음의 차림표가 열린다', () => {
  const { store } = makeStore();
  const viewport = { on: {}, addEventListener(type, fn) { this.on[type] = fn; } };
  const layer = {};
  const opened = [];
  evaluate({
    viewport, layer, cardOf: target => target.card || null, HEADER_SELECTOR: '.head', selectedCards: () => [], selectGroupMembers() {},
    canvasMarquee: { isEmptyDeskTarget: target => target === viewport || target === layer },
    viewportToCanvasPoint: (x, y) => ({ x, y }),
    state: { entityFrames: { findFrameAtPoint: (x, y) => EntityFrames.findEntityFrameAtPoint(store.listFrames(), x, y) } },
    openPlacementMenu: (x, y, card, frameId) => opened.push([card, frameId]),
  }, `let preservedSelection = null;\n${between('    // The inside of a frame lets', '\n  }\n\n  function readSurfacePref(')}`);
  const press = (target, clientX, clientY) => {
    let prevented = false;
    viewport.on.contextmenu({ target, clientX, clientY, preventDefault() { prevented = true; }, stopPropagation() {} });
    return prevented;
  };
  const headerPart = { closest: sel => (sel === '.egd-entity-frame' ? { getAttribute: () => 'f1' } : null) };
  assert.equal(press(headerPart, 0, 0), true);
  assert.deepEqual(opened.pop(), [null, 'f1']);
  layer.closest = () => null;
  assert.equal(press(layer, 200, 400), true);
  assert.deepEqual(opened.pop(), [null, 'f1']);
  assert.equal(press(layer, 5000, 5000), true);
  assert.deepEqual(opened.pop(), [null, undefined], 'outside every frame it is the menu of the Desk');
  // The name field keeps the text menu of an input.
  const field = { closest: sel => (sel === 'input' ? {} : { getAttribute: () => 'f1' }) };
  press(field, 0, 0);
  assert.equal(opened.length, 0);
});

test('묶음 차림표의 그룹 해제는 그 묶음을 풀고, 닫으면 초점이 누르던 단추로 돌아간다', () => {
  const calls = [];
  const chosen = 1;
  const el = (tag, attrs, ...kids) => ({
    tag, attrs, kids, disabled: attrs?.disabled === 'true', isConnected: true, focus() {}, remove() {}, contains: () => false, addEventListener() {},
  });
  const button = { closest: sel => (sel === '.egd-entity-frame' ? {} : null), isConnected: true, focus() { calls.push('focus'); } };
  const api = evaluate({
    el, registerEscapeLayer: spec => { if (spec.id === 'placement-menu') calls.layer = spec; }, placementDialog: null,
    selectedCards: () => Array(chosen).fill({}), isCardFullscreen: () => false, selectedGroupMembers: () => ({ groupIds: [], viewIds: [] }),
    state: { canvasGroups: [], activeEntityId: 'a', canvasSnapEnabled: true }, ViewportExtras: { snapToggleView: () => ({ menuLabel: 's', menuTitle: 's' }) },
    history: { canUndo: () => false, canRedo: () => false }, HEADER_SELECTOR: '.head', viewport: { focus() {} },
    window: { innerWidth: 1000, innerHeight: 800, addEventListener() {}, removeEventListener() {} },
    document: { activeElement: button, documentElement: { appendChild() {} }, getElementById: () => { throw new Error('the active card is not what was clicked'); }, querySelector: () => null },
    editEntityFrame: (id, edit) => edit({ removeFrame: gone => calls.push(['remove', id, gone]) }),
    arrangeSelection() {}, createNewAgenda() {}, groupSelection() {}, openGroupEditor() {}, ungroupSelection: () => calls.push('selection'),
    openPlacementDialog() {}, undoLayout() {}, redoLayout() {}, closePlacementDialog() {}, getComputedStyle: () => ({}),
  }, `${between('    let placementMenu = null;', "    window.addEventListener('contextmenu', ev => {")}\nreturn { openPlacementMenu };`);
  const menu = api.openPlacementMenu(10, 10, null, 'f1');
  const item = menu.kids.find(kid => kid.kids[0] === '그룹 해제');
  assert.ok(item);
  assert.deepEqual(menu.kids.map(kid => kid.kids[0]), ['그룹 해제'], 'nothing here acts on something else than the frame');
  calls.layer.dismiss();
  assert.deepEqual(calls.splice(0), ['focus']);
  api.openPlacementMenu(10, 10, null, 'f1').kids.find(kid => kid.kids[0] === '그룹 해제').attrs.onclick({ stopPropagation() {} });
  assert.deepEqual(calls.splice(0), [['remove', 'f1', 'f1']]);
});

const makeDoc = () => {
  const view = { on: new Map(), addEventListener(type, fn) { this.on.set(type, fn); }, removeEventListener(type) { this.on.delete(type); } };
  const doc = { defaultView: view, activeElement: null, getElementById: () => null };
  doc.createElement = tag => {
    const attrs = {};
    const node = {
      tagName: tag.toUpperCase(), children: [], dataset: {}, style: {}, on: {}, hidden: false, parentNode: null, className: '', textContent: '',
      classList: { toggle() {}, contains: () => false },
      setAttribute(name, value) { attrs[name] = String(value); }, getAttribute: name => attrs[name] ?? null, removeAttribute(name) { delete attrs[name]; },
      addEventListener(type, fn) { (this.on[type] ||= []).push(fn); },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      insertBefore(child, ref) { child.parentNode = this; this.children.splice(this.children.indexOf(ref), 0, child); return child; },
      remove() { this.parentNode?.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; },
      closest: () => null, focus() { doc.activeElement = this; }, select() {},
      fire(type, init = {}) {
        let stopped = false;
        const ev = { type, target: this, detail: 1, preventDefault() {}, stopPropagation() { stopped = true; }, ...init };
        for (let at = this; at && !stopped; at = at.parentNode) for (const fn of at.on[type] || []) fn(ev);
      },
    };
    return node;
  };
  doc.createElementNS = (ns, tag) => doc.createElement(tag);
  return doc;
};
const openFrame = () => {
  const doc = makeDoc();
  const { store } = makeStore();
  const renamed = [];
  const controller = EntityFrames.createEntityFrameController(doc, {
    store, container: doc.createElement('div'),
    onRename: (frame, label) => { renamed.push(label); store.updateFrameMetadata(frame.frameId, { label }); controller.syncFrame(frame.frameId); },
  });
  controller.syncAll();
  const header = controller.getElement('f1').children[0];
  const title = header.children.find(node => node.className === 'egd-entity-frame-title');
  const field = () => header.children.find(node => node.tagName === 'INPUT') || null;
  const twice = () => { title.fire('click', { detail: 1 }); title.fire('click', { detail: 2 }); title.fire('dblclick', { detail: 2 }); };
  return { doc, store, controller, renamed, title, field, twice };
};

test('이름을 두 번 누르면 그 자리에서 고치고 Enter는 저장, Escape와 빈 이름은 그대로 둔다', () => {
  const { doc, renamed, title, field, twice } = openFrame();
  twice();
  assert.equal(field()?.value, '작업 묶음 1');
  assert.equal(doc.activeElement, field());
  field().value = '  견적 메모 ';
  field().fire('keydown', { key: 'Enter' });
  assert.deepEqual(renamed, ['견적 메모']);
  assert.equal(title.textContent, '견적 메모');
  assert.equal(title.hidden, false);
  assert.equal(field(), null);
  for (const [value, key] of [['버릴 이름', 'Escape'], ['   ', 'Enter'], ['견적 메모', 'Enter']]) {
    twice();
    field().value = value;
    field().fire('keydown', { key });
    assert.equal(field(), null);
  }
  assert.deepEqual(renamed, ['견적 메모']);
});

test('한글을 조합하는 동안의 Enter는 저장하지 않고, 바깥을 누르면 저장한다', () => {
  const { doc, renamed, field, twice } = openFrame();
  twice();
  const input = field();
  input.value = '견적';
  input.fire('compositionstart');
  input.fire('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  input.fire('compositionend');
  input.fire('keydown', { key: 'Enter' });
  assert.equal(field(), input, 'the Enter that ends a composition is not an answer');
  assert.deepEqual(renamed, []);
  doc.defaultView.on.get('pointerdown')({ target: input });
  assert.equal(field(), input);
  doc.defaultView.on.get('pointerdown')({ target: {} });
  assert.deepEqual(renamed, ['견적']);
  assert.equal(field(), null);
  assert.equal(doc.defaultView.on.has('pointerdown'), false);
});

test('접힌 묶음을 두 번 누르면 펼쳐질 뿐 이름 칸이 열리지 않는다', () => {
  const { store, controller, field, twice } = openFrame();
  controller.toggleCollapse('f1', true);
  twice();
  assert.equal(store.getFrame('f1').collapsed, false);
  assert.equal(field(), null);
  twice();
  assert.ok(field());
});

test('이름을 누르다 손이 1~3px 흔들려도 카드가 밀리지 않는다', () => {
  const { rects, store } = makeStore();
  const before = structuredClone(rects);
  const boundsBefore = { ...store.getFrame('f1').bounds };
  store.moveFrameWithCards('f1', 2, 1);
  evaluate({
    store, state: {}, persistEntityFrames() {}, controller: { endFrameDrag() {}, syncAll() {} },
  }, `let draggingFrame = { frameId: 'f1', frameEl: { dataset: {} }, startBounds: ${JSON.stringify(boundsBefore)}, startCardRects: new Map(), moved: false };
  ${between('    const onFramePointerUp = (ev = null) => {', "    framesLayer.addEventListener('pointerdown'")}
  onFramePointerUp({ type: 'pointerup' });`);
  assert.deepEqual(rects, before);
  assert.deepEqual(store.getFrame('f1').bounds, boundsBefore);
});

const drop = ({ store, rects }, held, others, dx, dy) => {
  const node = id => ({ id, isConnected: true, classList: { contains: () => false } });
  const history = CanvasLayout.createLayoutHistory();
  const startFrames = store.serialize();
  const before = structuredClone(rects);
  const start = { ...rects[held] };
  for (const id of [held, ...others]) rects[id] = { ...rects[id], x: rects[id].x + dx, y: rects[id].y + dy };
  history.record({ label: 'move', items: [held, ...others].map(id => ({ id, before: before[id], after: rects[id] })) });
  const drag = { card: node(held), members: others.map(node), start, startFrames };
  store.recomputeFrameBounds('f1');
  evaluate({
    drag, EntityFrames, cardRect: card => rects[card.id], cancelPendingDragMoveRaf() {}, flushPendingDragMove() {},
    setCanvasChatDropHighlight: () => null, setDraggedCardOverChat() {}, edgePanLoop: null, dragSnapPreview: null,
    state: {
      canvasLayoutHistory: history,
      entityFrames: {
        serialize: store.serialize, listFrames: store.listFrames, getFrameForCard: store.getFrameForCard, recomputeFrameBounds: store.recomputeFrameBounds,
        adoptCardIntoFrame: store.adoptCardIntoFrame, unbindCard: (id, frameId) => store.unbindCardFromFrame(frameId, id),
      },
    },
  }, `let activeDrag = drag;\n${between('    const endCardDrag = (ev = null) => {', '    const onPointerDown = (ev) => {')}\nendCardDrag({ type: 'pointerup' });`);
  return { history, startFrames };
};

test('묶음 밖으로 끌어낸 카드는 빠지고 틀은 남은 카드에 맞으며, 한 번에 되돌아온다', () => {
  const world = makeStore();
  const { history, startFrames } = drop(world, 'c', [], 0, 600);
  assert.deepEqual(world.store.getFrame('f1').cardIds, ['a', 'b']);
  assert.equal(world.store.getFrameForCard('c'), null);
  const { bounds } = world.store.getFrame('f1');
  assert.ok(bounds.y + bounds.height < world.rects.c.y);
  const undone = history.undo(id => world.rects[id]);
  assert.equal(undone.status, 'undone');
  world.rects.c = undone.rects[0];
  // A frame an Agent made after the drop outlives the undo.
  world.store.promoteSubjectToFrame({ frameId: 'f3', subjectId: 'agent-1', label: 'Agent', bounds: { x: 2000, y: 200, width: 320, height: 180 } });
  const restore = (result) => evaluate({
    result, entityFramesRuntime: null, syncGraphFrameLinks() {}, state: { entityFrames: { serialize: world.store.serialize, hydrate: world.store.hydrate } },
  }, `${between('          if (result.extra?.entityFrames) {', '          state.entityFrames?.syncAll?.();')}`);
  restore(undone);
  const live = world.store.serialize().frames;
  assert.deepEqual(live.filter(f => f.frameId !== 'f3'), startFrames.frames);
  assert.ok(live.some(f => f.frameId === 'f3'));
  restore(history.redo(id => world.rects[id]));
  assert.deepEqual(world.store.getFrame('f1').cardIds, ['a', 'b']);
  assert.ok(world.store.getFrame('f3'));
});

test('묶음 안에서 옮긴 카드와 통째로 함께 옮긴 카드는 묶음에 남는다', () => {
  const inside = makeStore();
  const moved = drop(inside, 'c', [], -60, 10);
  assert.deepEqual(inside.store.getFrame('f1').cardIds, ['a', 'b', 'c']);
  assert.equal(moved.history.undo(id => inside.rects[id]).extra, null);
  const together = makeStore();
  drop(together, 'c', ['a', 'b'], 0, 900);
  assert.deepEqual(together.store.getFrame('f1').cardIds, ['a', 'b', 'c']);
  const pair = makeStore();
  drop(pair, 'c', ['b'], 0, 900);
  assert.deepEqual(pair.store.getFrame('f1').cardIds, ['a']);
});
