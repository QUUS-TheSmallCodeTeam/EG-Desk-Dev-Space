import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as CardMinimize from '../overlay/resources/EGDeskCardMinimize.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function between(first, last) {
  const i = source.indexOf(first), j = source.indexOf(last, i);
  assert.ok(i >= 0 && j > i);
  return source.slice(i, j);
}
const setup = between('    const atomicUndoSnapshots = new Map();', '    const undoLayout = () =>');
const connect = between("    if (op === 'connect') {", "    if (op === 'annotate' || op === 'annotate_target') {");
const geometry = between('  function applyPersistentEntityGeometry(', '  function cardKindForPersistence(');
const edge = (id, from = 'a', to = 'b') => ({ id, from: { kind: 'card', id: from }, to: { kind: 'card', id: to }, label: id });
function fixture(card = null) {
  const raw = CanvasConnectors.createCanvasConnectorStore();
  const store = { list: raw.listConnectors, add: raw.addConnector, remove: raw.removeConnector,
    update: raw.updateConnector, serialize: raw.serialize, hydrate: raw.hydrate };
  const state = { canvasConnectors: store };
  const history = CanvasLayout.createLayoutHistory();
  const { tool, runHistoryStep } = new Function('state', 'history', 'CanvasConnectors', 'CanvasLayout', 'CardMinimize', 'document', `
    const window = globalThis;
    const cloneJson = structuredClone, stripProtoKeys = structuredClone, sanitizeDeskSafeId = x => x;
    const refreshDeskMinimap = () => {}, scheduleDeskSessionSave = () => {}, scheduleGroupFrames = () => {};
    const isCardFullscreen = () => false, markAgendaDirty = () => {};
    ${geometry}
    ${setup}
    return { runHistoryStep, tool(safePayload, token) {
      const op = 'connect', activeBoardId = 'board', rollbackBoardId = 'board', hand = null, isCardHumanLocked = () => false, enforceVpcBoardScope = () => null, safeUndoGroupId = () => token;
      const isDeskCanvasCard = () => true; // every card joined here is on the desk
      ${connect}
    }};`)(state, history, CanvasConnectors, CanvasLayout, CardMinimize, { getElementById: () => card });
  const apply = (dir, rect) => {
    const step = history[dir](() => rect);
    if (step.extra) assert.equal(runHistoryStep(step), true);
    return step.status;
  };
  const run = (payload, token = 'group') => assert.equal(tool(payload, token).ok, true);
  const labels = () => store.list().map(c => [c.id, c.label]).sort();
  return { store, history, apply, run, labels, record: state.recordAtomicUndoGroup };
}

for (const mode of ['separate', 'grouped', 'rename', 'remove', 'retarget']) {
  test(`parallel labels round trip: ${mode}`, () => {
    const { store, run, apply, labels } = fixture();
    run(edge('x'), mode === 'grouped' ? 'group' : 'first');
    if (mode === 'rename' || mode === 'remove') assert.ok(store.add(edge('y')).ok);
    if (mode === 'retarget') assert.ok(store.add(edge('y', 'c', 'd')).ok);
    const before = mode === 'grouped' ? [] : labels();
    if (mode === 'rename') run({ action: 'update', id: 'y', patch: { label: 'changed' } });
    else if (mode === 'remove') run({ action: 'remove', id: 'y' });
    else if (mode === 'retarget') run({ action: 'update', id: 'y', patch: edge('y') });
    else run(edge('y'));
    const after = labels();
    assert.deepEqual(after, mode === 'remove' ? [['x', 'x']] : [['x', 'x'], ['y', mode === 'rename' ? 'changed' : 'y']]);
    assert.equal(apply('undo'), 'undone');
    assert.deepEqual(labels(), before);
    if (mode === 'retarget') assert.equal(store.list().find(c => c.id === 'y').from.id, 'c');
    assert.equal(apply('redo'), 'redone');
    assert.deepEqual(labels(), after);
    assert.ok(store.list().every(c => c.from.id === 'a' && c.to.id === 'b'));
  });
}
for (const mode of ['new', 'changed', 'undo', 'during merge', 'changed during merge']) {
  test(`reject manual pair without partial writes: ${mode}`, () => {
    const { store, run, apply } = fixture();
    if (mode.startsWith('changed')) assert.ok(store.add(edge('manual')).ok);
    if (mode === 'undo' || mode.endsWith('merge')) {
      assert.ok(store.add(edge('y')).ok);
      run({ action: 'remove', id: 'y' });
    } else {
      run(edge('y'));
      assert.equal(apply('undo'), 'undone');
    }
    if (mode.startsWith('changed')) assert.ok(store.update('manual', { label: 'edited' }).ok);
    else assert.ok(store.add(edge('manual')).ok);
    if (mode.endsWith('merge')) run(edge('z', 'c', 'd'));
    const before = store.serialize();
    assert.equal(apply(mode === 'undo' || mode.endsWith('merge') ? 'undo' : 'redo'), 'stale');
    assert.deepEqual(store.serialize(), before);
  });
}
for (const mode of ['snapshot', 'timestamp', 'before', 'after', 'unchanged frames']) {
  test(`keep Redo on no change: ${mode}`, () => {
    const { store, history, record, run, apply, labels } = fixture();
    assert.ok(store.add(edge('other', 'c', 'd')).ok);
    run(edge('x'));
    assert.equal(apply('undo'), 'undone');
    const before = { connectors: store.serialize() }, after = structuredClone(before);
    if (mode === 'timestamp') after.connectors.connectors[0].updatedAt += 1;
    if (mode === 'unchanged frames') { before.frames = []; after.frames = []; }
    const input = mode === 'before' || mode === 'after' ? { [mode]: { connectorChanges: [] } } : { before, after };
    assert.ok(record('empty', input).ok);
    assert.deepEqual(history.size(), { undo: 0, redo: 1 });
    assert.equal(apply('redo'), 'redone');
    assert.deepEqual(labels(), [['other', 'other'], ['x', 'x']]);
  });
}

test('empty edge delta preserves move and resize through collapse, Undo, Redo and expand', () => {
  const card = { isConnected: true, style: { width: '460px', height: '320px' } };
  const { record, apply } = fixture(card);
  const before = { x: 10, y: 20, width: 300, height: 200 }, after = { x: 30, y: 40, width: 460, height: 320 };
  CardMinimize.syncMinimizedCardTileDom(card, null, { collapsed: true });
  assert.ok(record('move', { before: {}, after: { connectorChanges: [] }, movedItems: [{ id: 'card', before, after }] }).ok);
  assert.equal(apply('undo', after), 'undone');
  assert.deepEqual([card.style.left, card.style.top, card.style.width, card.style.height], ['10px', '20px', '300px', '200px']);
  assert.equal(apply('redo', before), 'redone');
  CardMinimize.syncMinimizedCardTileDom(card, null, { collapsed: false });
  assert.deepEqual([card.style.left, card.style.top, card.style.width, card.style.height], ['30px', '40px', '460px', '320px']);
});

test('room switch leaves the delayed composer untouched', () => {
  const state = { codex: { chatCardEntityId: 'chat', activeThreadId: 'a' }, boardRoomSelectionRevision: 4 };
  const tasks = [], input = { value: 'draft', focus() {}, dispatchEvent() {} };
  let mounted = false;
  const card = { isConnected: true, querySelector: () => mounted ? input : null };
  const handlers = new Function('state', 'document', 'window', `
    const sideDockInstance = null, visualBriefHostInstance = null;
    const focusCanvasCard = () => {}, revealOpenCanvasCard = () => {};
    return { ${between('      onAskAboutBrief: (brief, prompt) => {', '      onOpenUrl:')} };`)(state,
    { getElementById: () => card }, { setTimeout: fn => tasks.push(fn), requestAnimationFrame: fn => tasks.push(fn) });
  handlers.onAskAboutBrief({}, 'question');
  assert.equal(tasks.length, 1);
  state.codex.activeThreadId = 'b';
  mounted = true;
  while (tasks.length) tasks.shift()();
  assert.equal(input.value, 'draft');
});

const actions = {
  edit: h => h.saveSpatialNodeNote('board', { blockId: 'hero', blockIndex: 0, text: 'old' }),
  add: h => h.addSpatialUserNoteCard('board', { blockId: 'user-note-b', body: 'old' }),
  remove: h => h.removeSpatialUserNoteCard('board', 'user-note-a'),
};
function noteFixture(t, mode) {
  const brief = { id: 'board', title: 'before', summary: 'summary', displayMode: 'spatial-canvas', blocks: [
    { type: 'hero', id: 'hero', title: 'First', lead: 'text' },
    { type: 'callout', id: 'user-note-a', title: 'Note', body: 'keep' },
  ] };
  const request = Promise.withResolvers();
  function reopen() {
    host.dismiss('board', { remote: false });
    host.present({ ...brief, title: 'after' }, { seq: 3 });
  }
  const notify = mode === 'callback' ? reopen : null;
  const host = createVisualBriefHost({ enabled: true, onSpatialExpand() {}, onSpatialCollapse() {},
    onSpatialNodeNoteSave: notify, onSpatialAddUserNote: notify, onSpatialRemoveUserNoteCard: notify,
    fetchJson: mode === 'offline' || notify ? null : url => url.endsWith('/note') ? request.promise : Promise.resolve({ ok: true }),
  });
  t.after(() => host.dispose());
  host.present(brief, { seq: 1 });
  const success = { ok: true, brief: { ...brief, title: 'saved' }, seq: 9 };
  return { host, request, reopen, success };
}
for (const [action, begin] of Object.entries(actions)) {
  for (const mode of ['offline', 'rejected', 'negative', 'remote']) {
    test(`normal note ${action}: ${mode}`, async t => {
      const { host, request, success } = noteFixture(t, mode);
      const pending = begin(host);
      if (mode === 'rejected') request.reject(new Error('offline'));
      if (mode === 'negative') request.resolve({ ok: false });
      if (mode === 'remote') request.resolve(success);
      const result = await pending;
      assert.equal(result.ok, true);
      assert.equal(result.persisted, mode === 'remote');
      const active = host.getActive();
      if (mode === 'remote') assert.equal(active.title, 'saved');
      else if (action === 'edit') assert.equal(active.userNotes[0].text, 'old');
      else if (action === 'add') assert.equal(active.blocks.find(b => b.id === 'user-note-b').body, 'old');
      else assert.deepEqual(active.blocks.map(b => b.id), ['hero']);
    });
  }
  for (const mode of ['offline', 'rejected', 'negative', 'late reject', 'late success', 'callback', 'disable']) {
    test(`reopened brief rejects prior ${action}: ${mode}`, async t => {
      const { host, request, reopen, success } = noteFixture(t, mode);
      const pending = begin(host);
      if (mode === 'rejected' || mode === 'negative') {
        if (mode === 'negative') request.resolve({ ok: false });
        else request.reject(new Error('offline'));
        // Let the POST continuation run, but not the caller's local fallback.
        await Promise.resolve();
      }
      if (mode === 'disable') {
        host.setCapabilities({ visualBrief: false });
        host.setCapabilities({ visualBrief: true });
        host.present({ ...success.brief, title: 'after' }, { seq: 3 });
      } else if (mode !== 'callback') reopen();
      assert.equal(host.getActive()?.title, 'after');
      const saved = structuredClone(host.getActive());
      if (mode === 'late reject') request.reject(new Error('offline'));
      if (mode === 'late success' || mode === 'disable') request.resolve(success);
      const result = await pending;
      assert.deepEqual(host.getActive(), saved);
      assert.deepEqual(result, { ok: false, reason: 'brief-not-found' });
    });
  }
}
