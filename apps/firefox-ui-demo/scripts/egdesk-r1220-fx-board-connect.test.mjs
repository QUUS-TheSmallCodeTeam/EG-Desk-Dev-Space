import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function between(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
const setup = between('    const atomicUndoSnapshots = new Map();', '    const undoLayout = () =>');
const connect = between("    if (op === 'connect') {", "    if (op === 'annotate' || op === 'annotate_target') {");
const edge = (id, from = 'a', to = 'b') => ({ id, from:{kind:'card', id:from}, to:{kind:'card', id:to}, label:'old' });
function fixture() {
  const raw = CanvasConnectors.createCanvasConnectorStore();
  const store = { list:raw.listConnectors, add:raw.addConnector, remove:raw.removeConnector,
    update:raw.updateConnector, serialize:raw.serialize, hydrate:raw.hydrate };
  const state = { canvasConnectors:store };
  const history = CanvasLayout.createLayoutHistory();
  const tool = new Function('state','history','CanvasConnectors','CanvasLayout', `
    const window = globalThis;
    const cloneJson = structuredClone, stripProtoKeys = structuredClone, sanitizeDeskSafeId = x => x;
    const refreshDeskMinimap = () => {}, scheduleDeskSessionSave = () => {};
    ${setup}
    return (safePayload, token) => {
      const op = 'connect', activeBoardId = 'board', rollbackBoardId = 'board', hand = null, isCardHumanLocked = () => false, enforceVpcBoardScope = () => null, safeUndoGroupId = () => token;
      const document = { getElementById: () => null }, isDeskCanvasCard = () => true; // every card joined here is on the desk
      ${connect}
    };`)(state,history,CanvasConnectors,CanvasLayout);
  const apply = dir => {
    const step = history[dir]();
    if (step.extra) assert.equal(state.applyAtomicUndoGroup(step.extra), true);
    return step.status;
  };
  function recordSnapshot(id, token) {
    const before = store.serialize();
    assert.ok(store.update(id,{label:'new'}).ok);
    state.recordAtomicUndoGroup(token,{rollbackBoardId:'board', before:{connectors:before}, after:{connectors:store.serialize()}}); // the same Board as the step it joins
  }
  return { store,history,apply,recordSnapshot,run: (payload, token = 'group') => assert.ok(tool(payload, token).ok) };
}
test('timestamp-only edit does not erase Redo', () => {
  const { store,history,run,apply } = fixture();
  store.add(edge('x'));
  const edit = label => run({ action:'update',id:'x',patch:{label} });
  edit('new'); assert.equal(apply('undo'),'undone'); edit('old');
  assert.deepEqual(history.size(),{undo:0,redo:1});
  assert.equal(apply('redo'),'redone'); assert.equal(store.list()[0].label,'new');
});
for (const first of [true,false]) {
  test(`snapshot and delta coalesce in both directions; snapshot first=${first}`, () => {
    const { store,recordSnapshot,run,apply,history } = fixture();
    store.add(edge('y','c','d'));
    if (first) recordSnapshot('y','group');
    run(edge('x'));
    if (!first) recordSnapshot('y','group');
    store.add(edge('other','e','f'));
    assert.deepEqual(history.size(),{undo:1,redo:0});
    assert.equal(apply('undo'),'undone');
    assert.deepEqual(store.list().map(c => [c.id,c.label]),[['y','old'],['other','old']]);
    assert.equal(apply('redo'),'redone');
    assert.equal(store.list().find(c => c.id === 'y').label,'new');
    assert.equal(store.list().length,3);
  });
}
for (const dir of ['undo','redo']) {
  for (const obstacle of ['pair','full']) {
    test(`${dir} fails before changing edges at ${obstacle}`, () => {
      const {store,run,apply} = fixture();
      if (dir === 'undo') { store.add(edge('x')); run({action:'remove',id:'x'}); }
      else { run(edge('x')); assert.equal(apply('undo'),'undone'); }
      if (obstacle === 'pair') store.add(edge('manual'));
      else for (let i=0;i<CanvasConnectors.CANVAS_CONNECTOR_MAX_COUNT;i++) assert.ok(store.add(edge('e'+i,'a'+i,'b'+i)).ok);
      const before = store.serialize();
      assert.equal(apply(dir),'stale');
      assert.deepEqual(store.serialize(),before);
    });
  }
}
test('full batch swaps one slot without erasing unrelated edges', () => {
  const {store,run,apply} = fixture();
  store.add(edge('old'));
  for (let i=1;i<128;i++) store.add(edge('e'+i,'a'+i,'b'+i));
  run({action:'remove', id:'old'}); run(edge('next','c','d'));
  assert.equal(apply('undo'),'undone');
  assert.ok(store.list().some(c => c.id === 'old'));
  assert.equal(apply('redo'),'redone');
  assert.ok(store.list().some(c => c.id === 'next'));
  assert.equal(store.list().length,128);
});
test('unrelated reversed pair does not stop Redo', () => {
  const {store,run,apply} = fixture();
  run(edge('x')); assert.equal(apply('undo'),'undone');
  store.add(edge('other','b','a')); assert.equal(apply('redo'),'redone');
  assert.equal(store.list().length,2);
});
test('add followed by remove in one group leaves no empty Undo entry', () => {
  const { history,run } = fixture();
  run(edge('x')); run({ action:'remove',id:'x' });
  assert.deepEqual(history.size(), { undo:0,redo:0 });
});
