import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function fromOverlay(name) {
  const start = source.indexOf(`  function ${name}(`);
  if (start < 0) throw new Error(name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

function snapshot(fullscreen, initialBrowserFocus = false) {
  const state = {
    cardFullscreen: fullscreen, surface: { initialBrowserFocus }, panTarget: { x: -1639.333, y: -229.98 }, zoomTarget: 1.343333,
    codex: { threads: [], chatProtocol: {}, threadDrafts: { a: 'unsent' } }, agenda: {}, activeEntityId: 'a',
  };
  const serialize = runInNewContext(`(${fromOverlay('serializeDeskSnapshot')})`, {
    state, document: { querySelectorAll: selector => selector === '.egd-canvas-card' ? [{ id: 'a', x: 33.125, z: 5 }] : [] },
    currentViewportAgendaLabel: () => '', CanvasLayout: { pruneCanvasGroups: () => ({ groups: [] }) },
    serializeCardState: value => structuredClone(value), serializeShapeState: structuredClone, cloneJson: structuredClone,
    ChatState: { draftsForRecord: c => c.threadDrafts, compactDeskChatForRecord: value => value },
  });
  return structuredClone(serialize());
}

test('desk persistence keeps the camera behind temporary focus without moving the selected card', () => {
  const previousCamera = { pan: { x: -982.8181818181819, y: -6.890909090909076 }, zoom: 0.9636363636363636 };
  const focused = { mode: 'focus', cardId: 'a', previousCamera };
  const ordinary = snapshot(null);
  const saved = snapshot(focused);
  assert.deepEqual(saved, { ...ordinary, savedAt: saved.savedAt, desk: { ...ordinary.desk, ...previousCamera } });
  assert.equal(snapshot(focused, true).desk.zoom, ordinary.desk.zoom);
  assert.equal(snapshot({ ...focused, mode: 'maximized' }).desk.zoom, ordinary.desk.zoom);
  assert.equal(snapshot({ mode: 'focus' }).desk.zoom, ordinary.desk.zoom);
});

import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';

function journal() {
  let current = null;
  const messages = [];
  const state = { surface: {} };
  const document = { getElementById: id => id === 'egd-board-notice' ? current : null };
  const boardNotice = text => {
    messages.push(text);
    current = { firstChild: { textContent: text }, remove() { current = null; } };
  };
  const sync = RecoveryState.createDeskStoreSync({ request: async () => ({ status: 200, body: { generation: 1 } }) });
  const ctx = { state, document, boardNotice, RecoveryState, deskStoreSync: () => sync, syncDeskHistoryOpener() {},
    deskRecordStatus: { savedAt: 100, failed: false }, persistDeskSession() {}, openDeskHistoryPanel: () => 'history', renderDeskRecoveryNotice: () => 'legacy' };
  const observed = source.slice(source.indexOf('  async function deskStoreBridgeObserved('));
  const api = runInNewContext(`let deskStoreUnavailable = false, deskStoreNotice = null;
${fromOverlay('syncDeskStoreNotice')}
${observed.slice(0, observed.indexOf('\n  }') + 4)}\n${fromOverlay('openDeskRecoveryEntry')}\n({ observe: deskStoreBridgeObserved, open: openDeskRecoveryEntry, update: syncDeskStoreNotice })`, ctx);
  return { ...api, state, messages, ctx, boardNotice, current: () => current?.firstChild.textContent };
}

const unavailable = { deskStorageReady: false, capabilities: { desk: ['local-store-unavailable'] } };
const ready = { deskStorageReady: true };

test('one fallback warning per outage, only after a successful preference write; recovery clears its own notice', async () => {
  const j = journal();
  await j.observe(null);
  assert.equal(j.messages.length, 0);
  j.ctx.deskRecordStatus.failed = true;
  await j.observe(unavailable);
  assert.equal(j.messages.length, 0);
  j.ctx.deskRecordStatus.failed = false;
  j.update();
  await j.observe(unavailable);
  assert.deepEqual(j.messages, [RecoveryState.DESK_STORE_NOTICES.deskFailed]);
  await j.observe(ready);
  assert.equal(j.current(), undefined);
  await j.observe(unavailable);
  assert.equal(j.messages.length, 2);
  j.boardNotice('other');
  await j.observe(ready);
  assert.equal(j.current(), 'other');
});

test('an unavailable journal opens the history error path, without hiding protected originals', async () => {
  const j = journal();
  await j.observe(unavailable);
  assert.equal(j.open(), 'history');
  j.state.surface.recoveryProtected = true;
  assert.notEqual(j.open(), 'history');
});
