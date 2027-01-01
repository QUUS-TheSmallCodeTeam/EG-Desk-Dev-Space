// What an Agent reads back after it arranges the Desk is what the person sees: a card or a frame that is not there is named, not counted as done.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as VisualWidgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

const src = fs.readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return src.slice(a, b); };
const plain = value => JSON.parse(JSON.stringify(value));

// Two cards side by side in a frame of their own, a third on its own, and one the person has open in full.
function desk() {
  const nodes = {}, layer = { id: 'egd-canvas-layer' }, recorded = [], lines = CanvasConnectors.createCanvasConnectorStore();
  const lay = (id, x, ...marks) => { nodes[id] = { id, isConnected: true, parentElement: layer, dataset: {}, geometry: { x, y: 100, width: 300, height: 200 },
    classList: { contains: name => ['egd-canvas-card', ...marks].includes(name) } }; };
  lay('card-a', 100); lay('card-b', 500); lay('card-c', 1000); lay('card-full', 1500, 'egd-card-fullscreen');
  const store = EntityFrames.createEntityFrameStore({ getCardRect: id => nodes[id]?.geometry || null });
  store.promoteSubjectToFrame({ frameId: 'frame-1', subjectId: 'plan', label: '계획', cardIds: ['card-a', 'card-b'], skipLeftNudge: true });
  const state = { agenda: { activeAgendaId: 'board' }, zoom: 1, pan: { x: 0, y: 0 },
    canvasConnectors: { serialize: () => [], syncAll() {}, list: () => lines.listConnectors(), add: spec => lines.addConnector(spec) },
    entityFrames: { serialize: () => ({ frames: store.listFrames() }), getFrame: store.getFrame, removeFrame: store.removeFrame, updateFrameMetadata: store.updateFrameMetadata,
      promoteSubject: store.promoteSubjectToFrame, bindCard: store.bindCardToFrame, unbindCard: (cardId, frameId) => store.unbindCardFromFrame(frameId, cardId), toggleCollapse: store.toggleFrameCollapsed,
      syncAll: () => store.listFrames().forEach(frame => { if (!frame.collapsed) store.recomputeFrameBounds(frame.frameId); }) },
    recordAtomicUndoGroup: (id, step) => { recorded.push(plain(step)); return { undoGroupId: id, undoReceipt: 'receipt' }; } };
  const scope = { CanvasConnectors, CanvasLayout, VisualWidgets, state, window: { innerWidth: 1600, innerHeight: 900 }, document: { getElementById: id => nodes[id] || null, querySelectorAll: () => Object.values(nodes) },
    isCardFullscreen: card => card.classList.contains('egd-card-fullscreen'), persistentEntityGeometry: card => ({ ...card.geometry }),
    applyPersistentEntityGeometry: (card, geometry) => { card.geometry = { ...card.geometry, ...geometry }; }, cardKindForPersistence: () => 'memo',
    collectLiveDeskTopographyState: () => ({ rawTopography: null }), markAgendaDirty() {}, refreshDeskMinimap() {}, cloneJson: plain };
  state.undoDeskArrangement = () => false;
  const run = new Function(...Object.keys(scope), `${between('  function isDeskCanvasCard(', '  function sanitizeInspectText(')}\n${between('  function executeDeskToolCommand(', '  async function lookAtProjectDesk(')}\nreturn executeDeskToolCommand;`)(...Object.values(scope));
  return { nodes, store, recorded, lines, arrange: payload => plain(run('arrange', payload)), connect: payload => plain(run('connect', payload)), ask: (op, payload) => plain(run(op, payload)) };
}
const to = (cardId, x = 40) => ({ cardId, x, y: 60 });

test('이 보드에 없는 카드나 묶음만 고치라고 하면 됐다고 하지 않고 되돌릴 걸음도 만들지 않는다', () => {
  for (const payload of [
    { placements: [to('card-gone')] },
    { mode: 'storyline', cardIds: ['card-gone'] },
    { frames: [{ action: 'create', label: '없는 카드', cardIds: ['card-gone'] }] },
    { frames: [{ action: 'bind', frameId: 'frame-1', cardId: 'card-gone' }] },
    { frames: [{ action: 'unbind', cardId: 'card-gone' }] },
    ...['bind', 'collapse', 'expand', 'remove'].map(action => ({ frames: [{ action, frameId: 'frame-gone', cardId: 'card-c' }] })),
  ]) {
    const d = desk(), before = plain(d.store.listFrames()), reply = d.arrange(payload);
    assert.deepEqual([reply.ok, reply.status, reply.code], [false, 404, 'DESK_TARGET_NOT_FOUND'], JSON.stringify(payload));
    assert.match(reply.error, /(card|frame)-gone\. desk_inspect/);
    assert.deepEqual([d.recorded.length, plain(d.store.listFrames())], [0, before], 'the Desk is as it was, with no empty frame on it');
  }
});

test('AI가 묶음 속 카드를 옮기면 묶음 테두리가 함께 가고, 한 번에 되돌릴 걸음에도 함께 적힌다', () => {
  const around = (frame, cards) => cards.every(({ geometry: g }) => g.x >= frame.bounds.x && g.y >= frame.bounds.y
    && g.x + g.width <= frame.bounds.x + frame.bounds.width && g.y + g.height <= frame.bounds.y + frame.bounds.height);
  const d = desk(), cards = [d.nodes['card-a'], d.nodes['card-b']], was = plain(d.store.getFrame('frame-1').bounds);
  assert.equal(d.arrange({ placements: [to('card-a', 2000), to('card-b', 2400)] }).ok, true);
  const now = plain(d.store.getFrame('frame-1').bounds);
  assert.ok(around(d.store.getFrame('frame-1'), cards), 'both cards are inside');
  assert.deepEqual([now.width, now.height], [was.width, was.height], 'nothing empty is left behind them');
  assert.deepEqual([d.recorded[0].before.frames.frames[0].bounds, d.recorded[0].after.frames.frames[0].bounds], [was, now]);
});

test('고치거나 되돌리지 못했으면 다음에 부를 것을 말한다', () => {
  const spec = { widgetType: 'approval', headline: '견적을 보낼까요?' }, d = desk();
  const gone = d.ask('annotate_target', { kind: 'widget', targetCardId: 'card-gone', spec });
  assert.deepEqual([gone.ok, gone.status, gone.code], [false, 409, 'DESK_EDIT_UNAVAILABLE'], gone.error);
  assert.match(gone.error, /이 보드에 없는.*card-gone.*desk_inspect.*targetCardId 없이/, '닫힌 카드');
  d.nodes['card-c'].hidden = true;
  assert.match(d.ask('annotate_target', { kind: 'memo', targetCardId: 'card-c', text: '글' }).error, /메모와 위젯.*desk_inspect/, '글을 고칠 수 없는 카드');
  const undone = d.ask('undo_arrangement', { undoReceipt: 'old' });
  assert.deepEqual([undone.ok, undone.status, undone.code], [false, 409, 'DESK_UNDO_UNAVAILABLE']);
  assert.match(undone.error, /desk_inspect.*takeBack.*id/);
});

test('있는 카드는 옮기고, 없는 것과 사람이 크게 보는 것은 따로 알린다', () => {
  const d = desk();
  const { ok, result } = d.arrange({ placements: [to('card-c'), to('card-gone'), to('card-full')], frames: [{ action: 'create', cardIds: ['card-c', 'card-lost'] }, { action: 'collapse', frameId: 'frame-lost' }] });
  assert.deepEqual([ok, result.movedCount, result.notFound, result.skippedMutex, result.frameIds.length], [true, 1, ['card-gone', 'card-lost', 'frame-lost'], ['card-full'], 1]);
  assert.deepEqual([d.nodes['card-c'].geometry.x, d.nodes['card-full'].geometry.x], [40, 1500]);
  assert.equal('notFound' in desk().arrange({ placements: [to('card-c')] }).result, false, 'nothing to say when all of it is there');
});

test('없는 카드를 이으라고 하면 됐다고 하지 않고, 묶음은 ID만 적어도 이어진다', () => {
  const d = desk(), group = d.store.promoteSubjectToFrame({ subjectId: 'week', label: '이번 주', cardIds: ['card-c'], skipLeftNudge: true }) && d.store.listFrames().at(-1).frameId;
  for (const to of ['card-gone', { kind: 'frame', id: 'frame-gone' }, { kind: 'frame', id: 'card-c' }]) {
    const reply = d.connect({ from: 'card-a', to, label: '근거' });
    assert.deepEqual([reply.ok, reply.status, reply.code], [false, 404, 'DESK_TARGET_NOT_FOUND'], JSON.stringify(to));
    assert.ok(reply.error.includes(to.id || to), 'the one that is not here is named');
  }
  assert.deepEqual([d.lines.listConnectors().length, d.recorded.length], [0, 0], 'no line nobody sees, and no step to take back');
  assert.ok(group.startsWith('eframe:'), group);
  assert.deepEqual(d.connect({ from: 'card-a', to: group, label: '근거' }).result.connector.to, { kind: 'frame', id: group, side: null });
  assert.equal(d.connect({ from: 'card-a', to: 'card-b', label: '다음' }).ok, true);
  assert.equal(d.lines.listConnectors().length, 2);
});
