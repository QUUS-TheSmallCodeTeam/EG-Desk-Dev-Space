import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { createCanvasConnectorStore } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { createEntityFrameStore } from '../overlay/resources/EGDeskEntityFrames.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SURFACE_SRC = fs.readFileSync(
  path.resolve(__dirname, '../overlay/JS/eg-desk-surface.uc.js'),
  'utf8',
);

function buildUndoAndConnectHarness() {
  const atomicStart = SURFACE_SRC.indexOf('    const atomicUndoSnapshots = new Map();');
  assert.notEqual(atomicStart, -1, 'must find atomicUndoSnapshots');
  const atomicEnd = SURFACE_SRC.indexOf('    const undoLayout = () =>', atomicStart);
  assert.notEqual(atomicEnd, -1, 'must find undoLayout');
  const atomicBlock = SURFACE_SRC.slice(atomicStart, atomicEnd);

  const connectStart = SURFACE_SRC.indexOf("    if (op === 'connect') {");
  assert.notEqual(connectStart, -1, 'must find op === connect');
  const connectEnd = SURFACE_SRC.indexOf("    if (op === 'annotate' || op === 'annotate_target') {", connectStart);
  assert.notEqual(connectEnd, -1, 'must find op === annotate');
  const connectBlock = SURFACE_SRC.slice(connectStart, connectEnd);

  const rawConns = createCanvasConnectorStore();
  const rawFrames = createEntityFrameStore();
  let frameHydrateCalls = 0;
  let connHydrateCalls = 0;

  const state = {
    activeEntityId: null,
    canvasConnectors: {
      list: (f) => rawConns.listConnectors(f),
      add: (spec) => rawConns.addConnector(spec),
      update: (id, patch) => rawConns.updateConnector(id, patch),
      remove: (id) => rawConns.removeConnector(id),
      serialize: () => rawConns.serialize(),
      hydrate: (d) => { connHydrateCalls += 1; return rawConns.hydrate(d); },
      syncAll: () => {},
    },
    entityFrames: {
      listFrames: () => rawFrames.listFrames(),
      createFrame: (opts) => rawFrames.promoteSubjectToFrame(opts),
      toggleCollapse: (id, collapsed) => rawFrames.toggleFrameCollapsed(id, collapsed),
      getFrame: (id) => rawFrames.getFrame(id),
      serialize: () => rawFrames.serialize(),
      hydrate: (d) => { frameHydrateCalls += 1; return rawFrames.hydrate(d); },
      syncAll: () => {},
    },
    cardChromeLayer: { syncNow: () => {} },
    cardChromeOverlays: { scheduleSync: () => {} },
    canvasDesignBar: { scheduleClearance: () => {} },
  };

  const history = CanvasLayout.createLayoutHistory();
  const doc = { getElementById: () => null };
  let seq = 0;

  const factory = new Function(
    'state', 'history', 'CanvasLayout', 'CanvasConnectors', 'document', 'cloneJson',
    'readLiveRect', 'isDeskCanvasCard', 'closeCanvasCard', 'reopenSpawnUndone',
    'spawnVisualWidgetCard', 'spawnMemoCard', 'retargetRestoredEntityId',
    'applyPersistentEntityGeometry', 'spawnBrowserCard', 'registerSourceRefCard',
    'restoreShapeFromState', 'markAgendaDirty', 'refreshDeskMinimap',
    'scheduleDeskSessionSave', 'applyHistoryStep', 'isCardFullscreen',
    'repinMemoCard', 'scheduleGroupFrames',
    `
    ${atomicBlock}
    const runConnectOp = (safePayload, activeBoardId = 'board-P') => {
      const op = 'connect';
      const enforceVpcBoardScope = () => null;
      const safeUndoGroupId = () => 'ugrp-connect-' + (++seq);
      const rollbackBoardId = null, hand = null, agent = null, whereLaid = () => ({});
      const isDeskCanvasCard = () => true; // every card joined here is on the desk
      const sanitizeDeskSafeId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
      const stripProtoKeys = (v) => JSON.parse(JSON.stringify(v));
      ${connectBlock}
      return { ok: false };
    };
    let seq = 0;
    return {
      runConnectOp,
      undo: () => runHistoryStep(history.undo(readLiveRect), '되돌릴'),
      redo: () => runHistoryStep(history.redo(readLiveRect), '다시 실행할'),
      history,
    };
    `,
  );

  const api = factory(
    state, history, CanvasLayout, null, doc, (v) => JSON.parse(JSON.stringify(v)),
    () => null, () => false, () => {}, () => {},
    () => null, () => null, () => {},
    () => {}, () => null, () => {},
    () => {}, () => {}, () => {},
    () => {}, () => false, () => false,
    () => {}, () => {},
  );

  return {
    api,
    state,
    getFrameHydrateCalls: () => frameHydrateCalls,
    getConnHydrateCalls: () => connHydrateCalls,
  };
}

test('desk_connect Undo on board P does not wipe or revert manual connector edits on board Q', () => {
  const { api, state } = buildUndoAndConnectHarness();

  // Board P already has connector X; Board Q already has connector Y
  const connX = state.canvasConnectors.add({
    id: 'conn-p-x',
    from: { kind: 'card', id: 'p-card-1' },
    to: { kind: 'card', id: 'p-card-2' },
    label: '초기 X',
    state: 'idle',
  }).connector;
  const connY = state.canvasConnectors.add({
    id: 'conn-q-y',
    from: { kind: 'card', id: 'q-card-1' },
    to: { kind: 'card', id: 'q-card-2' },
    label: '초기 Y',
    state: 'idle',
  }).connector;

  // Tool updates Board P connector X via desk_connect
  const res = api.runConnectOp({ action: 'update', id: connX.id, patch: { label: '도구 X', state: 'active' } }, 'board-P');
  assert.equal(res.ok, true);
  assert.equal(state.canvasConnectors.list().find(c => c.id === connX.id).label, '도구 X');

  // User manually edits Board Q connector Y AND adds a new connector Z on Board Q
  state.canvasConnectors.update(connY.id, { label: '수동 Y', state: 'done' });
  const connZ = state.canvasConnectors.add({
    id: 'conn-q-z',
    from: { kind: 'card', id: 'q-card-2' },
    to: { kind: 'card', id: 'q-card-3' },
    label: '새 Z',
    state: 'blocked',
  }).connector;

  // Undo the Board P desk_connect step
  assert.equal(api.undo(), true);

  // Board P connector X is reverted, while Board Q's Y and Z are completely preserved!
  const afterX = state.canvasConnectors.list().find(c => c.id === connX.id);
  const afterY = state.canvasConnectors.list().find(c => c.id === connY.id);
  const afterZ = state.canvasConnectors.list().find(c => c.id === connZ.id);
  assert.equal(afterX.label, '초기 X', 'board P connector X must revert to before label');
  assert.equal(afterX.state, 'idle', 'board P connector X must revert to before state');
  assert.ok(afterY, 'board Q connector Y must remain');
  assert.equal(afterY.label, '수동 Y', 'board Q connector Y manual label must not be reverted');
  assert.equal(afterY.state, 'done', 'board Q connector Y manual state must not be reverted');
  assert.ok(afterZ, 'board Q newly added connector Z must not be wiped by board P Undo');

  // Redo restores X without wiping Q's Y or Z
  assert.equal(api.redo(), true);
  assert.equal(state.canvasConnectors.list().find(c => c.id === connX.id).label, '도구 X');
  assert.equal(state.canvasConnectors.list().find(c => c.id === connY.id).label, '수동 Y');
  assert.ok(state.canvasConnectors.list().find(c => c.id === connZ.id));
});

test('desk_connect Undo refuses to silently overwrite connector X if X itself was manually modified after tool edit', () => {
  const { api, state } = buildUndoAndConnectHarness();
  const connX = state.canvasConnectors.add({
    id: 'conn-p-stale',
    from: { kind: 'card', id: 'p-1' },
    to: { kind: 'card', id: 'p-2' },
    label: '초기',
    state: 'idle',
  }).connector;

  const res = api.runConnectOp({ action: 'update', id: connX.id, patch: { label: '도구 변경' } }, 'board-P');
  assert.equal(res.ok, true);

  // User manually changes the same connector X after the tool edit
  state.canvasConnectors.update(connX.id, { label: '사용자 최신 편집' });

  // Undo must treat this step as stale and NOT overwrite the user's newer edit
  api.undo();
  assert.equal(state.canvasConnectors.list().find(c => c.id === connX.id).label, '사용자 최신 편집');
});

test('desk_connect Undo does not re-hydrate entityFrames or re-unfold a frame that collapsed after tour stop', () => {
  const { api, state, getFrameHydrateCalls } = buildUndoAndConnectHarness();

  // Frame X starts collapsed, then presentation tour temporarily auto-unfolds it
  const frameRes = state.entityFrames.createFrame({ frameId: 'frame-x', subjectId: 'subj-x', label: '프레임 X', cardIds: ['c1', 'c2'] });
  const frameId = frameRes.frame.frameId;
  state.entityFrames.toggleCollapse(frameId, true);
  assert.equal(state.entityFrames.getFrame(frameId).collapsed, true);

  // Tour auto-unfolds frame X
  state.entityFrames.toggleCollapse(frameId, false);
  assert.equal(state.entityFrames.getFrame(frameId).collapsed, false);

  // While frame X is temporarily unfolded, desk_connect adds a connector
  const res = api.runConnectOp({
    action: 'add',
    id: 'conn-tour-1',
    from: { kind: 'card', id: 'c1' },
    to: { kind: 'card', id: 'c2' },
    label: '연결',
  }, 'board-A');
  assert.equal(res.ok, true);

  // Tour stops and re-collapses frame X
  state.entityFrames.toggleCollapse(frameId, true);
  assert.equal(state.entityFrames.getFrame(frameId).collapsed, true);

  // Undo the desk_connect step: connector is removed, frame X MUST remain collapsed (no frame hydrate)
  assert.equal(api.undo(), true);
  assert.equal(state.canvasConnectors.list().find(c => c.id === 'conn-tour-1'), undefined);
  assert.equal(getFrameHydrateCalls(), 0, 'connector-only Undo must not hydrate entityFrames');
  assert.equal(state.entityFrames.getFrame(frameId).collapsed, true, 'frame X must remain collapsed after tour stop');
});
