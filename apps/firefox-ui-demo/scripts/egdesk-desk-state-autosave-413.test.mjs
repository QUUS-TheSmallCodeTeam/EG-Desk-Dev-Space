import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDeskStore, MAX_DESK_STATE_BYTES } from '../helper/egdesk-desk-store.mjs';
import { handleDeskHttp } from '../helper/egdesk-desk-http.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.test.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(APP_ROOT, '../..');
const BASE_COMMIT = '15a033e005931e30094d853514d4d24ddd141df7';
const PREV_MAIN_COMMIT = 'e0311904b85919221ff6d7e734768fa613674a44';
const CANDIDATE_COMMIT = '2479ad323e7cc3551d9dae8714fe14abec5b3bc7';
const FLAG = 'EGDESK_DESK_AUTOSAVE_413_NOTICE';

const FILES = {
  recovery: 'overlay/resources/EGDeskRecoveryState.sys.mjs',
  bridge: 'helper/codex-bridge-server.mjs',
  check: 'helper/egdesk-real-engine-check.mjs',
};
const SURFACE_REL = 'overlay/JS/eg-desk-surface.uc.js';

const readApp = rel => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8');
const gitShow = (sha, rel) => execFileSync('git', ['show', `${sha}:apps/firefox-ui-demo/${rel}`], {
  cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20,
});

function gitOnly(fn) {
  return async t => {
    try { return await fn(t); } catch (error) {
      if (error?.code === 'EGUARD') { t.skip('git is blocked by guard.mjs'); return; }
      throw error;
    }
  };
}

function stripOptIn(source) {
  return source
    .replace(/^[ \t]*\/\/ EGD-DESK-AUTOSAVE-413-NOTICE-BEGIN\n[\s\S]*?^[ \t]*\/\/ EGD-DESK-AUTOSAVE-413-NOTICE-END\n/gm, '')
    .replace(/^.*EGDESK_DESK_AUTOSAVE_413_NOTICE.*\n/gm, '');
}

function makeBoardSnapshot(boardIdx, cardsPerBoard = 10) {
  const boardId = `board-${String(boardIdx).padStart(4, '0')}`;
  const cards = [];
  const memberCardIds = [];
  const kinds = ['browser', 'memo', 'result', 'file', 'terminal'];
  for (let c = 0; c < cardsPerBoard; c++) {
    const id = `egd-card-${boardIdx}-${c}`;
    const type = kinds[c % kinds.length];
    memberCardIds.push(id);
    const runtimeState = type === 'browser'
      ? {
        url: `https://example.test/project/${boardIdx}/doc/${c}?tab=overview&section=architecture`,
        title: `Project ${boardIdx} Spec Document ${c} - Reference Page`,
        favicon: '',
        scroll: { x: 0, y: c * 120 },
        history: Array.from({ length: 6 }, (_, i) => `https://example.test/project/${boardIdx}/doc/${c}/rev/${i}?view=full&panel=outline`),
        summary: 'Browser document context snippet for synthetic desk state benchmark. '.repeat(4),
      }
      : type === 'memo'
      ? {
        text: `Board ${boardIdx} card ${c}: synthetic memo notes describing workflow state, milestones, and review checklist items. `.repeat(6),
        updatedAt: 1730000000000 + boardIdx * 1000 + c,
        anchor: c > 0 ? { kind: 'card', cardId: `egd-card-${boardIdx}-${c - 1}` } : null,
        replies: [],
      }
      : type === 'result'
      ? {
        title: `Result ${boardIdx}-${c}`,
        summary: `Generated analysis summary for board ${boardIdx} item ${c}. `.repeat(6),
        body: `Detailed structured output payload line for board ${boardIdx} item ${c}.\n`.repeat(9),
        status: 'done',
      }
      : type === 'file'
      ? {
        path: `/workspace/project-${boardIdx}/src/module-${c}.mjs`,
        name: `module-${c}.mjs`,
        preview: `export function handler_${boardIdx}_${c}(input) { return { ok: true, id: "${boardIdx}-${c}", input }; }\n`.repeat(8),
      }
      : {
        cwd: `/workspace/project-${boardIdx}`,
        command: `npm test -- --grep board-${boardIdx}-${c}`,
        title: `Terminal ${boardIdx}-${c}`,
        outputTail: `PASS suite ${boardIdx}-${c} (12ms) verified assertions and fixture checks.\n`.repeat(10),
      };
    cards.push({
      id,
      type,
      geometry: { x: (c % 5) * 380, y: Math.floor(c / 5) * 260, width: 340, height: 220 },
      sourceRef: { kind: type, label: `${type}-${boardIdx}-${c}`, uri: `egdesk://${boardId}/${id}` },
      runtimeState,
    });
  }
  return {
    version: 1,
    savedAt: 1730000000000 + boardIdx * 100,
    agenda: {
      id: boardId,
      title: `Board ${boardIdx}`,
      memberCardIds,
      contextBindings: [],
      ...(boardIdx % 3 === 1 && boardIdx > 0 ? { parentBoardId: `board-${String(boardIdx - 1).padStart(4, '0')}` } : {}),
    },
    cards,
    shapes: [],
    groups: [],
  };
}

function buildSyntheticDeskSnapshot(boardCount, { cardsPerBoard = 10, savedAt = 1730000999000 } = {}) {
  const projections = {};
  const liveCards = [];
  for (let b = 0; b < boardCount; b++) {
    const boardSnap = makeBoardSnapshot(b, cardsPerBoard);
    const projId = `egd-board-${b + 1}`;
    const proj = SurfaceState.planBoardProjection(boardSnap, projId);
    proj.offset = { x: (b % 10) * 2200, y: Math.floor(b / 10) * 800 };
    projections[projId] = proj;
    for (const m of proj.members) {
      const liveRecord = structuredClone(m.record);
      liveRecord.id = m.viewId;
      liveRecord.geometry = {
        ...liveRecord.geometry,
        x: liveRecord.geometry.x + proj.offset.x,
        y: liveRecord.geometry.y + proj.offset.y,
      };
      if (liveRecord.type === 'memo' && proj.idMap) {
        liveRecord.runtimeState = SurfaceState.remapMemberReferences(liveRecord.runtimeState, proj.idMap);
      }
      liveCards.push(liveRecord);
    }
  }
  return {
    version: 1,
    savedAt,
    desk: {
      pan: { x: 0, y: 0 },
      zoom: 1,
      snap: true,
      activeAgendaId: boardCount > 0 ? 'board-0000' : null,
      activeCardId: liveCards[0]?.id || null,
      collapsedViewIds: [],
    },
    agenda: {
      id: 'board-0000',
      title: 'Board 0',
      memberCardIds: liveCards.map(c => c.id),
      contextBindings: [],
    },
    cards: liveCards,
    shapes: [],
    annotations: [],
    groups: [],
    surface: {
      mode: 'desk',
      browserCardId: null,
      initialBrowserFocus: false,
      recoveryBackupKey: null,
      recoveryAcknowledged: false,
    },
    boardProjections: {
      projections,
      activeProjectionId: boardCount > 0 ? 'egd-board-1' : null,
    },
    chat: {
      threads: [],
      activeThreadId: null,
      codexAccountKey: null,
      unobservedPreviousRun: false,
      threadDrafts: {},
      hudView: 'conversation',
      recentEngineId: null,
      localHistoryBackupKey: null,
    },
  };
}

function createRealBridgeHarness(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-autosave-413-'));
  const dataDir = path.join(dir, 'desk-store');
  const store = openDeskStore({ dataDir, ownerScope: 'test-autosave-413' });
  t.after(() => {
    try { store.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const requests = [];
  async function request(method, reqPath, body) {
    const rawText = body === undefined ? null : JSON.stringify(body);
    const rawBuf = rawText === null ? null : Buffer.from(rawText, 'utf8');
    const req = Readable.from(rawBuf ? [rawBuf] : []);
    req.method = method;
    req.url = reqPath;
    req.socket = { remoteAddress: '127.0.0.1' };
    req.headers = {
      host: '127.0.0.1:39218',
      ...(rawBuf ? { 'content-type': 'application/json', 'content-length': String(rawBuf.length) } : {}),
    };
    let status = 0;
    let resBody = null;
    await handleDeskHttp(req, new URL(`http://127.0.0.1:39218${reqPath}`), {
      store,
      port: 39218,
      send: (s, data) => { status = s; resBody = data; },
    });
    requests.push({ method, path: reqPath, rawText, reqBytes: rawBuf ? rawBuf.length : 0, status, code: resBody?.code || null });
    return { status, body: resBody };
  }
  return { dir, dataDir, store, request, requests };
}

test('Step 1 reproduction (flag OFF): 150 boards exceeds MAX_DESK_STATE_BYTES via 3x card duplication, fails 413, notifies once then suppresses, has no auto-retry, and keeps prior generation intact', async t => {
  const harness = createRealBridgeHarness(t);
  const notices = [];
  const sync = RecoveryState.createDeskStoreSync({
    request: harness.request,
    onNotice: msg => notices.push(msg),
  });
  await sync.observeBridge({ deskStorageReady: true });

  const snap10 = buildSyntheticDeskSnapshot(10);
  const saved10 = await sync.saveDesk(snap10, { reason: 'autosave' });
  assert.deepEqual(saved10, { stored: 'both', generation: 1, unchanged: false });
  const baselineHead = harness.store.current();
  assert.equal(baselineHead.generation, 1);

  const snap150 = buildSyntheticDeskSnapshot(150);
  const fullBytes = Buffer.byteLength(JSON.stringify(snap150));
  assert.ok(fullBytes > MAX_DESK_STATE_BYTES, `150-board snapshot (${fullBytes} B) must exceed 4 MiB`);

  const fail1 = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.deepEqual(fail1, { stored: 'prefs', error: 'BODY_TOO_LARGE' });
  const put1 = harness.requests.at(-1);
  assert.equal(put1.status, 413);
  assert.equal(put1.code, 'BODY_TOO_LARGE');

  assert.deepEqual(notices, [RecoveryState.DESK_STORE_NOTICES.deskTooLarge]);
  const fail2 = await sync.saveDesk(snap150, { reason: 'explicit' });
  assert.deepEqual(fail2, { stored: 'prefs', error: 'BODY_TOO_LARGE' });
  assert.equal(notices.length, 1, 'default-off suppresses subsequent 413 notices permanently in the session');

  const snapEdge = buildSyntheticDeskSnapshot(10, { savedAt: 1730001000001 });
  snapEdge.cards[0].geometry.x += 17;
  const padBytes = MAX_DESK_STATE_BYTES - Buffer.byteLength(JSON.stringify(snapEdge)) + 128;
  snapEdge.desk.pad = 'p'.repeat(padBytes);
  const failEdge = await sync.saveDesk(snapEdge, { reason: 'autosave' });
  assert.deepEqual(failEdge, { stored: 'prefs', error: 'DESK_STATE_TOO_LARGE' });
  assert.equal(harness.requests.at(-1).status, 413);

  const puts = harness.requests.filter(r => r.method === 'PUT' && r.path === '/v1/desk/current');
  assert.equal(puts.length, 4);

  const headAfter = harness.store.current();
  assert.equal(headAfter.generation, 1);
  assert.equal(headAfter.stateHash, baselineHead.stateHash);
  assert.equal(JSON.stringify(headAfter.state), JSON.stringify(RecoveryState.storeSafeCopy(snap10)));
});

test('Part (A) EGDESK_DESK_AUTOSAVE_413_NOTICE=on: re-alerts on explicit save and post-recovery recurrence, skips unchanged 413 autosave spam, recovers on non-layout shrink, resets on restore/reload/connect, and alerts on oversized import', async t => {
  const harness = createRealBridgeHarness(t);
  const notices = [];
  const sync = RecoveryState.createDeskStoreSync({
    request: harness.request,
    onNotice: msg => notices.push(msg),
  });
  await sync.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });

  const snap10 = buildSyntheticDeskSnapshot(10);
  await sync.saveDesk(snap10, { reason: 'explicit' });
  const healthyHead = harness.store.current();
  assert.equal(healthyHead.generation, 1);

  // 150-board Desk hits 413 and surfaces existing DESK_STORE_NOTICES.deskTooLarge
  const snap150 = buildSyntheticDeskSnapshot(150);
  const r1 = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(r1.stored, 'prefs');
  assert.equal(r1.error, 'BODY_TOO_LARGE');
  assert.deepEqual(notices, [RecoveryState.DESK_STORE_NOTICES.deskTooLarge]);

  // Same-state autosave skips redundant >4 MiB HTTP PUT spam
  const callsBeforeSkip = harness.requests.length;
  const r2 = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(r2.skipped, 'too-large-unchanged');
  assert.equal(harness.requests.length, callsBeforeSkip);

  // Explicit save on 413 ALWAYS re-alerts existing DESK_STORE_NOTICES.deskTooLarge
  const rExplicit = await sync.saveDesk(snap150, { reason: 'explicit' });
  assert.equal(rExplicit.error, 'BODY_TOO_LARGE');
  assert.equal(notices.length, 2);
  assert.equal(notices[1], RecoveryState.DESK_STORE_NOTICES.deskTooLarge);

  // Previous healthy generation stays 100% intact
  assert.equal(harness.store.current().stateHash, healthyHead.stateHash);

  // Non-layout field (chat.threads) causing 413 recovers on next autosave once shrunk
  const hugeChat = buildSyntheticDeskSnapshot(2, { savedAt: 1730002111000 });
  hugeChat.chat.threads = [{ id: 't-big', messages: [{ role: 'assistant', text: 'M'.repeat(MAX_DESK_STATE_BYTES + 150_000) }] }];
  const rChat413 = await sync.saveDesk(hugeChat, { reason: 'autosave' });
  assert.equal(rChat413.error, 'BODY_TOO_LARGE');
  const shrunkChat = { ...hugeChat, savedAt: 1730002112000, chat: { ...hugeChat.chat, threads: [] } };
  const rChatOk = await sync.saveDesk(shrunkChat, { reason: 'autosave' });
  assert.equal(rChatOk.stored, 'both', 'shrinking non-layout chat field must auto-recover without sticking in too-large-unchanged');
  assert.equal(rChatOk.generation, 2);

  // After 2xx recovery, noticed is cleared so a subsequent 413 alerts again
  const rAgain = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(rAgain.error, 'BODY_TOO_LARGE');
  assert.equal(notices.length, 3, 'after recovery, a subsequent 413 notifies again');

  // restoreGeneration clears lastTooLargeKey
  const restored = await sync.restoreGeneration(1);
  assert.equal(restored.restored, true);
  const callsBeforeAfterRestore = harness.requests.length;
  const rAfterRestore = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(rAfterRestore.error, 'BODY_TOO_LARGE');
  assert.equal(harness.requests.length, callsBeforeAfterRestore + 1, 'restoreGeneration cleared lastTooLargeKey');

  // reloadAfterImport clears lastTooLargeKey
  const reloaded = await sync.reloadAfterImport({ desk: true });
  assert.equal(reloaded.reloaded, true);
  const callsBeforeAfterReload = harness.requests.length;
  const rAfterReload = await sync.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(rAfterReload.error, 'BODY_TOO_LARGE');
  assert.equal(harness.requests.length, callsBeforeAfterReload + 1, 'reloadAfterImport cleared lastTooLargeKey');

  // Offline reconnect preserves notice413Enabled when saveDesk passes { deskStorageReady: true } without capabilities
  let clock = 1000;
  const reconnectHarness = createRealBridgeHarness(t);
  let offline = false;
  const reconnectNotices = [];
  const syncReconnect = RecoveryState.createDeskStoreSync({
    request: (m, p, b) => (offline ? Promise.reject(new Error('offline')) : reconnectHarness.request(m, p, b)),
    now: () => clock,
    onNotice: msg => reconnectNotices.push(msg),
  });
  await syncReconnect.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });
  await syncReconnect.saveDesk(snap150, { reason: 'autosave' });
  assert.equal(reconnectNotices.length, 1);
  offline = true;
  await syncReconnect.saveDesk(buildSyntheticDeskSnapshot(1));
  assert.equal(syncReconnect.status().mode, 'offline');
  offline = false;
  clock += 31_000;
  await syncReconnect.saveDesk(snap150, { reason: 'explicit' });
  assert.equal(reconnectNotices.length, 2, 'notice413Enabled survives offline reconnect and re-alerts on explicit 413');

  // Oversized rawDesk on initial import alerts via existing DESK_STORE_NOTICES.deskTooLarge (0 boards case)
  const importZeroHarness = createRealBridgeHarness(t);
  const importZeroNotices = [];
  const snap150Raw = JSON.stringify(snap150);
  const importZeroSync = RecoveryState.createDeskStoreSync({
    request: importZeroHarness.request,
    readRawDesk: () => snap150Raw,
    onNotice: msg => importZeroNotices.push(msg),
  });
  await importZeroSync.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });
  assert.deepEqual(importZeroNotices, [RecoveryState.DESK_STORE_NOTICES.deskTooLarge]);

  // Oversized rawDesk on initial import WITH valid boards: alerts for oversized Desk AND still imports the valid boards
  const importBoardsHarness = createRealBridgeHarness(t);
  const importBoardsNotices = [];
  const board0 = makeBoardSnapshot(0, 2);
  const importBoardsSync = RecoveryState.createDeskStoreSync({
    request: importBoardsHarness.request,
    readRawDesk: () => snap150Raw,
    readAgendaStore: () => ({ agendas: { 'board-0000': board0 }, meta: { 'board-0000': { title: 'Board 0', updatedAt: 100 } } }),
    onNotice: msg => importBoardsNotices.push(msg),
  });
  await importBoardsSync.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });
  assert.deepEqual(importBoardsNotices, [RecoveryState.DESK_STORE_NOTICES.deskTooLarge]);
  assert.equal(importBoardsHarness.store.listBoards().boards.length, 1, 'valid boards still import even when rawDesk exceeds 4 MiB');
});

test('Normal-size saved-byte identity (1, 5, 10, 20 boards): flag ON saved bytes match flag OFF 100% byte-for-byte with zero format change', async t => {
  for (const count of [1, 5, 10, 20]) {
    const snap = buildSyntheticDeskSnapshot(count);
    const offHarness = createRealBridgeHarness(t);
    const onHarness = createRealBridgeHarness(t);
    const syncOff = RecoveryState.createDeskStoreSync({ request: offHarness.request });
    const syncOn = RecoveryState.createDeskStoreSync({ request: onHarness.request });
    await syncOff.observeBridge({ deskStorageReady: true });
    await syncOn.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });

    await syncOff.saveDesk(snap, { reason: 'autosave' });
    await syncOn.saveDesk(snap, { reason: 'autosave' });

    const offPut = offHarness.requests.at(-1);
    const onPut = onHarness.requests.at(-1);
    assert.equal(onPut.rawText, offPut.rawText, `boards=${count}: PUT wire body must be byte-identical`);
    assert.equal(onPut.reqBytes, offPut.reqBytes);

    const offCur = offHarness.store.current();
    const onCur = onHarness.store.current();
    assert.equal(onCur.bytes, offCur.bytes);
    assert.equal(onCur.stateHash, offCur.stateHash);
    assert.equal(JSON.stringify(onCur.state), JSON.stringify(offCur.state));
  }
});

test('Rollback compatibility with actual previous main (e0311904) via git show: (A) saved SQLite generations read back 100% losslessly in e0311904, and proof why (B) compaction is deferred', gitOnly(async t => {
  assert.equal(execFileSync('git', ['rev-parse', `${PREV_MAIN_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), PREV_MAIN_COMMIT);

  // Extract actual e0311904 DeskStore helper modules into a temp directory and load them
  const tmpPrev = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-e0311904-'));
  t.after(() => fs.rmSync(tmpPrev, { recursive: true, force: true }));
  const archive = execFileSync('git', ['archive', PREV_MAIN_COMMIT, 'apps/firefox-ui-demo/helper', 'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs'], {
    cwd: REPO_ROOT, maxBuffer: 1 << 28,
  });
  execFileSync('tar', ['-x', '-C', tmpPrev], { input: archive });

  const prevStoreMod = await import(pathToFileURL(path.join(tmpPrev, 'apps/firefox-ui-demo/helper/egdesk-desk-store.mjs')).href);
  const prevSurfaceMod = await import(pathToFileURL(path.join(tmpPrev, 'apps/firefox-ui-demo/overlay/resources/EGDeskSurfaceState.sys.mjs')).href);

  // Save a 10-board Desk with Part (A) flag ON into a real SQLite store
  const harness = createRealBridgeHarness(t);
  const syncOn = RecoveryState.createDeskStoreSync({ request: harness.request });
  await syncOn.observeBridge({ deskStorageReady: true, capabilities: { deskAutosaveNotice: true } });
  const snap10 = buildSyntheticDeskSnapshot(10);
  const saved = await syncOn.saveDesk(snap10, { reason: 'explicit' });
  assert.deepEqual(saved, { stored: 'both', generation: 1, unchanged: false });
  const expectedState = harness.store.current().state;
  harness.store.close();

  // Open the exact same SQLite directory using actual e0311904 openDeskStore and validate with e0311904 recoverDeskSnapshot
  const oldStore = prevStoreMod.openDeskStore({ dataDir: harness.dataDir, ownerScope: 'test-autosave-413' });
  try {
    const oldCurrent = oldStore.current();
    assert.equal(oldCurrent.generation, 1);
    assert.deepEqual(oldCurrent.state, expectedState, 'actual e0311904 DeskStore reads back Part (A) generation 100% losslessly');
    assert.deepEqual(prevSurfaceMod.recoverDeskSnapshot(oldCurrent.state, () => true), { restored: true, protected: false, reason: null });
  } finally {
    oldStore.close();
  }

  // Documented architectural proof why Part (B) compaction is deferred:
  // e0311904 desk_generations enforces CHECK (bytes <= MAX_DESK_STATE_BYTES) at SQLite DDL level
  // and e0311904 overlay/store has zero boardProjections hydration code.
  const prevStoreSrc = gitShow(PREV_MAIN_COMMIT, 'helper/egdesk-desk-store.mjs');
  const prevSurfaceSrc = gitShow(PREV_MAIN_COMMIT, SURFACE_REL);
  assert.match(prevStoreSrc, /bytes INTEGER NOT NULL CHECK \(bytes > 0 AND bytes <= \$\{MAX_DESK_STATE_BYTES\}\)/);
  assert.doesNotMatch(prevSurfaceSrc, /hydrateCompactedDeskSnapshot/);
  assert.doesNotMatch(prevStoreSrc, /hydrateCompactedDeskSnapshot/);
}));

test('Default-on (Z-C2): EGDESK_DESK_AUTOSAVE_413_NOTICE defaults ON when unset and opts out for off/0/false/no/disabled (case-insensitive, trimmed)', async t => {
  const bridge = readApp(FILES.bridge);
  const helperDecl = bridge.match(/^const isDefaultOnFlag = .+$/m)?.[0];
  assert.ok(helperDecl, 'codex-bridge-server.mjs must define isDefaultOnFlag');
  const capLine = bridge
    .split('\n')
    .map(l => l.trim())
    .find(l => l.startsWith('...(') && l.includes(`process.env.${FLAG}`) && l.includes('{ deskAutosaveNotice: true }'));
  assert.ok(capLine, `capability line for ${FLAG} -> deskAutosaveNotice must exist`);
  const evalCap = env => new Function('process', `${helperDecl}; return { ${capLine.replace(/,$/, '')} };`)({ env });

  for (const onVal of [undefined, '', 'on', '1', 'true', 'ON', 'yes']) {
    const env = onVal === undefined ? {} : { [FLAG]: onVal };
    assert.deepEqual(evalCap(env), { deskAutosaveNotice: true }, `${FLAG}=${String(onVal)} must enable deskAutosaveNotice`);
  }
  const offValues = ['off', '0', 'false', 'no', 'disabled', 'OFF', 'False', 'NO', 'DISABLED', ' off ', ' 0 ', ' false ', ' no ', ' disabled ', '\tDisabled\n'];
  for (const offVal of offValues) {
    assert.deepEqual(evalCap({ [FLAG]: offVal }), {}, `${FLAG}=${JSON.stringify(offVal)} must omit deskAutosaveNotice`);
  }

  // Runtime end-to-end check with real DeskStore: default unset env enables 413 re-alert & unchanged skip
  const snap10 = buildSyntheticDeskSnapshot(10);
  const snap150 = buildSyntheticDeskSnapshot(150);
  {
    const harness = createRealBridgeHarness(t);
    const notices = [];
    const sync = RecoveryState.createDeskStoreSync({
      request: harness.request,
      onNotice: msg => notices.push(msg),
    });
    await sync.observeBridge({ deskStorageReady: true, capabilities: evalCap({}) });
    await sync.saveDesk(snap10, { reason: 'autosave' });
    const r1 = await sync.saveDesk(snap150, { reason: 'autosave' });
    assert.equal(r1.error, 'BODY_TOO_LARGE');
    assert.equal(notices.length, 1);
    const rSkip = await sync.saveDesk(snap150, { reason: 'autosave' });
    assert.equal(rSkip.skipped, 'too-large-unchanged');
    const rExplicit = await sync.saveDesk(snap150, { reason: 'explicit' });
    assert.equal(rExplicit.error, 'BODY_TOO_LARGE');
    assert.equal(notices.length, 2, 'default unset env must re-alert on explicit 413');
  }

  // Runtime end-to-end check: explicit opt-out values restore off-path suppression
  for (const offVal of ['off', '0', 'false', 'no', 'disabled', ' No ', ' DISABLED ']) {
    const harness = createRealBridgeHarness(t);
    const notices = [];
    const sync = RecoveryState.createDeskStoreSync({
      request: harness.request,
      onNotice: msg => notices.push(msg),
    });
    await sync.observeBridge({ deskStorageReady: true, capabilities: evalCap({ [FLAG]: offVal }) });
    await sync.saveDesk(snap10, { reason: 'autosave' });
    const r1 = await sync.saveDesk(snap150, { reason: 'autosave' });
    assert.equal(r1.error, 'BODY_TOO_LARGE');
    assert.equal(notices.length, 1);
    const r2 = await sync.saveDesk(snap150, { reason: 'explicit' });
    assert.equal(r2.error, 'BODY_TOO_LARGE');
    assert.equal(notices.length, 1, `${FLAG}=${JSON.stringify(offVal)} must suppress subsequent 413 notices`);
    const r3 = await sync.saveDesk(snap150, { reason: 'autosave' });
    assert.notEqual(r3.skipped, 'too-large-unchanged', `${FLAG}=${JSON.stringify(offVal)} must not skip autosave as too-large-unchanged`);
  }
});

test('Static invariants: BRIDGE_COMPOSITION, bridge capability spread, V9 hook scope, onCodexChange first line, MAX_DESK_STATE_BYTES unchanged, zero new user strings', () => {
  assert.equal(MAX_DESK_STATE_BYTES, 4 * 1024 * 1024);
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === FLAG).length, 1);

  const bridge = readApp(FILES.bridge);
  assert.match(bridge, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_DESK_AUTOSAVE_413_NOTICE\) \? \{ deskAutosaveNotice: true \} : \{\}\),/);

  const surface = readApp(SURFACE_REL);
  assert.deepEqual(scopeProblems(surface).problems, []);
  const onCodexIdx = surface.indexOf('const onCodexChange = () => {');
  assert.ok(onCodexIdx > 0);
  const firstLineAfter = surface.slice(onCodexIdx).split('\n')[1].trim();
  assert.equal(firstLineAfter, 'refreshDecisionOnTurnEnd();');

  assert.deepEqual(Object.keys(RecoveryState.DESK_STORE_NOTICES), [
    'importFailed', 'importSkipped', 'deskTooLarge', 'deskPrivate', 'deskFailed', 'boardFailed',
  ]);
});

test('Off-path byte-identity against pinned BASE_COMMIT via git show (no HEAD or branch refs)', gitOnly(() => {
  assert.equal(execFileSync('git', ['rev-parse', `${BASE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), BASE_COMMIT);
  assert.equal(execFileSync('git', ['rev-parse', `${CANDIDATE_COMMIT}^{commit}`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(), CANDIDATE_COMMIT);
  execFileSync('git', ['merge-base', '--is-ancestor', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT });

  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(changed, Object.values(FILES).map(f => `apps/firefox-ui-demo/${f}`).sort());

  for (const rel of Object.values(FILES)) {
    const baseText = gitShow(BASE_COMMIT, rel);
    const candText = gitShow(CANDIDATE_COMMIT, rel);
    assert.equal(stripOptIn(candText), baseText, `${rel}: stripping flagged additions must equal ${BASE_COMMIT} byte-for-byte`);
  }

  // Overlay surface file is 100% untouched relative to BASE_COMMIT
  assert.equal(gitShow(CANDIDATE_COMMIT, SURFACE_REL), gitShow(BASE_COMMIT, SURFACE_REL));
}));
