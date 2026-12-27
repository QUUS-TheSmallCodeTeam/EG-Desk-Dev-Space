// 임시 이름(승인 대기): egdesk-jfr-audit-1216.test.mjs
// Deterministic Pure-Node regression tests for Round 20261216 Joint-Board,
// Multi-Agent Conflict, Forget-Queue, Recovery, Card-Sleep, RestoreCard,
// Downloads, Profile-Transfer, Portable-State & NativeFilePickers security,
// concurrency, state-integrity, and ReDoS fixes.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { crc32, deflateSync } from 'node:zlib';

import {
  createJointPresence,
  checkedPresence,
  createShareStore,
} from '../overlay/resources/EGDeskJointPresence.sys.mjs';
import { nextAppStates } from '../overlay/resources/EGDeskJointMiniappSchema.sys.mjs';
import {
  checkedView,
  jointSnapshot,
  scrubJointSession,
} from '../overlay/resources/EGDeskJointBoardClient.sys.mjs';
import { createUI as createJointUI } from '../overlay/resources/EGDeskJointBoardView.sys.mjs';
import { createPresentationController } from '../overlay/resources/EGDeskJointPresentation.sys.mjs';
import {
  hasBatchim,
  contendJoin,
  createCardContention,
  createMultiAgentConflictController,
} from '../overlay/resources/EGDeskMultiAgentConflict.sys.mjs';
import { createJointStore, JointError } from '../helper/egdesk-joint-board-store.mjs';
import { createJointPresence as createJointPresenceHub } from '../helper/egdesk-joint-presence.mjs';
import { createForgetQueue } from '../overlay/resources/EGDeskForgetQueue.sys.mjs';
import {
  hydrateCompactedDeskSnapshot,
  missingDeskRecoveryViews,
  deskImportBody,
  deskStoreTime,
  deskStatePreview,
  deskGenerationRows,
  boardRevisionRows,
  createDeskStoreSync,
} from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { visibleSize, createCardSleeper } from '../overlay/resources/EGDeskCardSleep.sys.mjs';
import {
  readableAddress,
  restoreCardTitle,
  restoreCardReasonKey,
  restoreCardView,
} from '../overlay/resources/EGDeskRestoreCard.sys.mjs';
import { planDeskRetention } from '../helper/egdesk-recovery-journal.mjs';
import {
  portableTimeText,
  portableOmittedNotes,
  portableErrorText,
  createPortableFlow,
  createEGDeskPortableState,
  PORTABLE_MAX_FILE_BYTES,
} from '../overlay/resources/EGDeskPortableState.sys.mjs';
import { profileTransferFilename } from '../overlay/resources/EGDeskProfileTransfer.sys.mjs';
import { createEGDeskTextFilePickers } from '../overlay/resources/EGDeskNativeFilePickers.sys.mjs';
import { openDownloadsAdapter } from '../overlay/resources/EGDeskDownloads.sys.mjs';
import { importAgentFile } from '../helper/egdesk-profile-file.mjs';
import { sanitizeAvatarImage } from '../helper/egdesk-profile-store.mjs';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const UUID_4 = '44444444-4444-4444-8444-444444444444';
const UUID_5 = '55555555-5555-4555-8555-555555555555';
const ALIAS_SELF = 'm-0000000000000001';
const ALIAS_PEER = 'm-0000000000000002';

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};

// ── Group 1: Joint-Board & Multi-Agent Conflict ──

test('JFR-01: JointPresence setShare("off") during in-flight tick immediately sends withdrawal before idle() resolves', async () => {
  let time = 10_000;
  const sent = [];
  const firstGate = Promise.withResolvers();
  const secondGate = Promise.withResolvers();
  const presence = createJointPresence({
    now: () => time,
    initialShare: { [UUID_1]: 'region' },
    self: () => ({
      member: 'me',
      active: true,
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      focusCard: null,
      lastInputAgeMs: 100,
    }),
    boards: () => [{ id: UUID_1, offset: { x: 0, y: 0 }, region: { x: 0, y: 0, width: 500, height: 500 } }],
    send: async (body) => {
      sent.push(body);
      if (sent.length === 1) await firstGate.promise;
      else await secondGate.promise;
      return { version: 1, board: UUID_1, self: ALIAS_SELF, share: body.share, staleMs: 10_000, expireMs: 30_000, members: [] };
    },
  });

  const tickPromise = presence.tick();
  await Promise.resolve();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].share, 'region');

  // Turn sharing off while the region publish is still in flight.
  assert.equal(presence.setShare(UUID_1, 'off'), true);
  let idleResolved = false;
  const idlePromise = presence.idle().then(() => { idleResolved = true; });

  firstGate.resolve();
  await flush();
  assert.equal(sent.length, 2, 'withdrawal request must be dispatched immediately after in-flight publish');
  assert.equal(sent[1].share, 'off');
  assert.equal(idleResolved, false, 'idle() must wait until the share withdrawal finishes');

  secondGate.resolve();
  await tickPromise;
  await idlePromise;
  assert.equal(idleResolved, true);
});

test('JFR-02: JointPresence reset() fences in-flight send so stale session data cannot repopulate feeds', async () => {
  let time = 10_000;
  const gate = Promise.withResolvers();
  const presence = createJointPresence({
    now: () => time,
    self: () => ({
      member: 'me',
      active: true,
      viewport: { x: 0, y: 0, width: 800, height: 600 },
      focusCard: null,
      lastInputAgeMs: 100,
    }),
    boards: () => [{ id: UUID_1, offset: { x: 0, y: 0 }, region: { x: 0, y: 0, width: 500, height: 500 } }],
    send: async () => {
      await gate.promise;
      return {
        version: 1,
        board: UUID_1,
        self: ALIAS_SELF,
        share: 'off',
        staleMs: 10_000,
        expireMs: 30_000,
        members: [{ member: ALIAS_PEER, active: true, inputAgeMs: 0, ageMs: 0, viewport: null, focusCard: null }],
      };
    },
  });

  const p = presence.tick();
  await Promise.resolve();
  presence.reset();
  gate.resolve();
  await p;
  assert.equal(presence.aliasOn(UUID_1), null, 'stale alias must not be written after reset');
  assert.equal(presence.seated(UUID_1, ALIAS_PEER), false);
  assert.equal(presence.snapshot().length, 1, 'only own row must remain after reset');
});

test('JFR-03: checkedPresence rejects non-string raw.self and createShareStore resists prototype-key scopes', () => {
  assert.throws(
    () =>
      checkedPresence(
        {
          version: 1,
          board: UUID_1,
          self: { toString: () => ALIAS_SELF },
          share: 'off',
          staleMs: 10_000,
          expireMs: 30_000,
          members: [],
        },
        UUID_1,
      ),
    /invalid-presence/,
  );

  let writes = 0;
  let stored = {};
  const store = createShareStore({
    read: () => stored,
    write: (v) => { writes++; stored = v; },
  });
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString']) {
    assert.deepEqual(store.load(key, [{ id: UUID_1, epoch: UUID_2 }]), {});
    assert.deepEqual(store.prune(key, [{ id: UUID_1, epoch: UUID_2 }]), {});
  }
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.equal(store.save(key, { [UUID_1]: 'region' }, [{ id: UUID_1, epoch: UUID_2 }]), false);
  }
  assert.equal(writes, 0, 'prototype-key scopes must never trigger spurious writes or pollute stored object');
});

test('JFR-04: EGDeskJointMiniappSchema nextAppStates ignores prototype keys', () => {
  for (const type of ['shipment', 'inspection', 'constructor', 'toString']) {
    for (const state of ['toString', 'constructor', 'valueOf', '__proto__']) {
      assert.deepEqual(nextAppStates(type, state), []);
    }
  }
});

test('JFR-05: EGDeskJointBoardClient validates reply/invite numbers, null items, NaN poses, and null entries in scrubJointSession', () => {
  const baseView = () => ({
    version: 1,
    instance: UUID_1,
    self: { id: 'alice', name: 'Alice' },
    appCatalog: [],
    boards: [
      {
        id: UUID_2,
        title: 'Board',
        epoch: UUID_3,
        role: 'founder',
        cards: [
          {
            id: UUID_4,
            access: UUID_5,
            author: 'alice',
            title: 'Card',
            body: 'Body',
            kind: 'note',
            version: 1,
            layoutVersion: 0,
            own: true,
            claimed: false,
            replied: false,
            grants: [],
            replies: [{ id: UUID_1, src: 'bob', body: 'hi', at: 1000, rev: 1 }],
          },
        ],
        links: [],
        people: [{ person: 'alice', role: 'founder' }],
      },
    ],
    singles: [],
    invites: [{ id: UUID_1, kind: 'form', title: 'Invite', from: 'bob', expires: 2000 }],
    sent: [],
  });

  // Non-finite reply timestamp / rev and invite expires must fail with invalid-response.
  const badReplyAt = baseView();
  badReplyAt.boards[0].cards[0].replies[0].at = 'not-a-number';
  assert.throws(() => checkedView(badReplyAt), /invalid-response/);

  const badReplyRev = baseView();
  badReplyRev.boards[0].cards[0].replies[0].rev = NaN;
  assert.throws(() => checkedView(badReplyRev), /invalid-response/);

  const badInviteExp = baseView();
  badInviteExp.invites[0].expires = Infinity;
  assert.throws(() => checkedView(badInviteExp), /invalid-response/);

  const nullSelf = baseView();
  nullSelf.self = null;
  assert.throws(() => checkedView(nullSelf), /invalid-response/);

  const nullCard = baseView();
  nullCard.boards[0].cards.push(null);
  assert.throws(() => checkedView(nullCard), /invalid-response/);

  // jointSnapshot must ignore NaN/non-positive persisted poses.
  const snap = jointSnapshot(UUID_1, baseView().boards[0], {
    [`${UUID_5}:${UUID_4}`]: { x: NaN, y: Infinity, width: -10, height: NaN, zIndex: 0 },
  });
  assert.equal(Number.isFinite(snap.cards[0].geometry.x), true);
  assert.equal(Number.isFinite(snap.cards[0].geometry.y), true);
  assert.equal(snap.cards[0].geometry.width, 342);
  assert.equal(snap.cards[0].geometry.height, 228);
  assert.equal(snap.cards[0].runtimeState.localPose, false);

  // scrubJointSession must tolerate null projections/cards and prototype activeProjectionId.
  const scrubbed = scrubJointSession({
    boardProjections: {
      activeProjectionId: 'toString',
      projections: {
        corrupt: null,
        joint1: { boardId: `joint-${UUID_1}-${UUID_2}`, jointAccess: UUID_3, members: [null, { viewId: 'v-joint' }] },
      },
    },
    agenda: { id: `joint-${UUID_1}-${UUID_2}`, title: 'J', memberCardIds: ['v-joint', 'keep'] },
    desk: { activeAgendaId: `joint-${UUID_1}-${UUID_2}`, activeCardId: 'v-joint', collapsedViewIds: [] },
    cards: [null, { id: 'v-joint', type: 'joint-item' }, { id: 'keep', type: 'memo' }],
  });
  assert.equal(scrubbed.boardProjections.projections.joint1, undefined);
  assert.equal(scrubbed.agenda.id, 'agenda-default');
  assert.deepEqual(scrubbed.cards.filter(Boolean).map((c) => c.id), ['keep']);
});

test('JFR-06: EGDeskJointBoardView resists prototype-key server errors and corrupt null layout records', async () => {
  const writtenLayouts = [];
  const notices = [];
  const fakeInputs = [];
  let connectHandler = null;
  let capturedWarn = '';
  let callCount = 0;
  const fakeWindow = {
    fetch: async () => {
      callCount++;
      if (callCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            version: 1,
            instance: UUID_1,
            self: { id: 'alice', name: 'Alice' },
            appCatalog: [],
            boards: [{ id: UUID_2, title: 'B', epoch: UUID_3, role: 'founder', cards: [], links: [], people: [{ person: 'alice', role: 'founder' }] }],
            singles: [],
            invites: [],
            sent: [],
          }),
        };
      }
      return { ok: false, status: 403, json: async () => ({ error: 'toString' }) };
    },
    AbortSignal: { timeout: () => new AbortController().signal },
    crypto: { randomUUID: () => UUID_1 },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener: () => {},
  };
  const fakeDoc = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: { append: () => {} },
  };
  const mkEl = (tag, attrs = {}, ...children) => {
    const node = {
      tag,
      attrs,
      children,
      value: '',
      setAttribute() {},
      addEventListener() {},
      replaceChildren(...c) { this.children = c; },
      append(...c) { this.children.push(...c); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      focus() {},
      remove() {},
    };
    if (tag === 'input') fakeInputs.push(node);
    if (attrs?.data?.testid === 'joint-connect') connectHandler = attrs.onclick;
    if (tag === 'p' && attrs?.role === 'status') capturedWarn = children[0];
    return node;
  };
  const ui = createJointUI({
    window: fakeWindow,
    document: fakeDoc,
    el: mkEl,
    readLayout: () => ({ [`${UUID_1}/alice`]: { [`b:${UUID_3}`]: null } }),
    writeLayout: (v) => writtenLayouts.push(JSON.parse(JSON.stringify(v))),
    allProjections: () => [],
    byId: () => null,
    selected: () => null,
    geometry: () => ({ x: 0, y: 0, width: 300, height: 200, zIndex: 1 }),
    updateRows: () => {},
    notice: (msg) => notices.push(msg),
    removeProjection: () => {},
    reconcile: () => {},
    dispose: () => {},
    memos: () => [],
  });
  ui.panel('hub');
  fakeInputs[0].value = 'http://127.0.0.1:47631';
  fakeInputs[1].value = 'jb1.' + 'a'.repeat(43);
  connectHandler();
  await flush();
  // First connect must succeed even though persisted layouts['b:'+UUID_3] was null (pruned cleanly instead of crashing apply()).
  assert.equal(ui.hasBoard(UUID_2), true, 'corrupt null layout record must be pruned rather than crashing apply()');
  // Second refresh returns { error: 'toString' } -> warn must be fallback string, NEVER Object.prototype.toString.
  await assert.rejects(() => ui.fresh(), /toString/);
  assert.equal(typeof capturedWarn, 'string');
  assert.doesNotMatch(capturedWarn, /native code|function toString/);
});

test('JFR-07: EGDeskJointPresentation guards non-finite topZ, null/duplicate offer targets, and expired modelChoice without checkAtHost', () => {
  let time = 1000;
  const commits = [];
  const scene = {
    revision: 'rev-1',
    ready: true,
    overall: true,
    topZ: Infinity,
    viewport: { x: 0, y: 0, width: 1200, height: 800 },
    camera: { x: 0, y: 0, zoom: 1, minZoom: 0.25, maxZoom: 2 },
    obstacles: [],
    links: [null],
    cards: [
      null,
      { id: 'c1', visible: true, canRead: true, revision: 'r1', rect: { x: 20, y: 20, width: 300, height: 200 }, z: 5, movable: true, pinned: false, maySendDescriptor: true, kind: '메모' },
      { id: 'c2', visible: true, canRead: true, revision: 'r2', rect: { x: 400, y: 20, width: 300, height: 200 }, z: 6, movable: true, pinned: false, maySendDescriptor: true, kind: '메모' },
    ],
    folds: [{ id: 'f1', collapsed: false }],
    decision: { available: true, mode: 'on', revision: 'd1', provider: 'openai', model: 'gpt-6-luna' },
  };
  const ctrl = createPresentationController({
    now: () => time,
    read: () => scene,
    commit: (key, data) => { commits.push({ key, data }); return true; },
  });
  assert.equal(ctrl.open('b1'), true);
  // topZ: Infinity must sanitize to 0, so front plan produces finite z = 7, not Infinity.
  ctrl.choose('front');
  assert.equal(ctrl.view().plan.targets[0].z, 7);

  // Null / duplicate items in offerRedesign and offerRetrieval must return false instead of throwing.
  assert.equal(ctrl.offerRedesign({ option: 'redesign', targets: [null] }), false);
  assert.equal(ctrl.offerRedesign({
    option: 'redesign',
    targets: [
      { id: 'c1', rect: { x: 10, y: 10, width: 300, height: 200 } },
      { id: 'c1', rect: { x: 50, y: 50, width: 300, height: 200 } },
    ],
  }), false);
  assert.equal(ctrl.offerRetrieval({ option: 'retrieval', collapse: [null] }), false);

  // Valid offerRedesign expires after RESULT_TTL_MS even when checkAtHost is false.
  assert.equal(ctrl.offerRedesign({
    option: 'redesign',
    targets: [{ id: 'c1', rect: { x: 30, y: 30, width: 300, height: 200 } }],
  }), true);
  time += 60_001;
  assert.equal(ctrl.apply(), false, 'expired modelChoice must be rejected even without checkAtHost');
  assert.equal(commits.length, 0);
});

test('JFR-08: EGDeskMultiAgentConflict eliminates hasBatchim ReDoS and prunes disconnected single-agent cards', () => {
  const start = performance.now();
  assert.equal(hasBatchim(' '.repeat(40_000) + '김'), true);
  assert.equal(hasBatchim(' '.repeat(40_000) + '나...'), false);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 150, `hasBatchim must stay linear time, took ${elapsed.toFixed(1)}ms`);

  // Non-finite now must not poison timestamps.
  const st = contendJoin(createCardContention(), { agentKey: 'a1', name: '에이전트' }, NaN);
  assert.equal(Number.isFinite(st.active.startedAt), true);
  assert.equal(Number.isFinite(st.active.lastBeatAt), true);

  // Disconnected single-agent card (no mounted DOM node) must be pruned from states on subsequent render.
  const mkCard = () => ({
    isConnected: true,
    children: [],
    attrs: new Map(),
    appendChild(n) { this.children.push(n); },
    hasAttribute(k) { return this.attrs.has(k); },
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    setAttribute(k, v) { this.attrs.set(k, v); },
    removeAttribute(k) { this.attrs.delete(k); },
  });
  const ctrl = createMultiAgentConflictController({
    isOn: () => true,
    make: () => ({ attrs: new Map(), getAttribute(k) { return this.attrs.get(k); }, setAttribute(k, v) { this.attrs.set(k, v); }, remove() {} }),
  });
  const card1 = mkCard();
  const card2 = mkCard();
  ctrl.join(card1, { agentKey: 'a1', name: '하나' }, 1);
  assert.equal(ctrl.viewFor(card1).totalAgents, 1);
  // Disconnect card1 (never mounted a node because P5 hides single agent).
  card1.isConnected = false;
  // Rendering card2 triggers pruneDisconnected().
  ctrl.join(card2, { agentKey: 'a2', name: '둘' }, 2);
  // Re-checking card1 after re-marking isConnected=true proves its stale state was deleted, not leaked.
  card1.isConnected = true;
  assert.equal(ctrl.viewFor(card1).totalAgents, 0, 'disconnected single-agent card state must be pruned');
});

test('JFR-09: egdesk-joint-board-store rejects non-string a.request with JointError(400, invalid-id) instead of SQLite TypeError', () => {
  const store = createJointStore(':memory:');
  try {
    store.issueAccount('alice', 'Alice');
    assert.throws(
      () => store.mutate('alice', { request: {}, action: 'propose', to: 'alice', title: 'X' }),
      (err) => err instanceof JointError && err.status === 400 && err.code === 'invalid-id',
    );
    assert.throws(
      () => store.mutate('alice', { request: ['not-a-string'], action: 'propose' }),
      (err) => err instanceof JointError && err.status === 400 && err.code === 'invalid-id',
    );
  } finally {
    store.close();
  }
});

test('JFR-10: egdesk-joint-presence clamps negative age on backward wall-clock skew so checkedPresence succeeds', () => {
  let time = 100_000;
  const hub = createJointPresenceHub({
    now: () => time,
    access: (person, board) => (board === UUID_1 ? { epoch: UUID_2, visible: [] } : null),
  });
  hub.exchange('alice', { board: UUID_1, share: 'active', inputAgeMs: 0 });
  // Wall clock steps backward by 5 seconds (e.g. NTP adjustment).
  time = 95_000;
  const res = hub.exchange('bob', { board: UUID_1, share: 'off' });
  assert.equal(res.members.length, 1);
  assert.equal(res.members[0].ageMs, 0);
  assert.equal(res.members[0].inputAgeMs, 0);
  assert.doesNotThrow(() => checkedPresence(res, UUID_1));
});

// ── Group 2: Forget-Queue, Recovery, Card-Sleep, RestoreCard ──

test('JFR-11: EGDeskForgetQueue never leaks timers after stop() or when enqueue() arrives during backoff', async () => {
  // Part A: stop() while retryable send is in flight must not schedule a new retry timer.
  const gate = Promise.withResolvers();
  const timersA = [];
  const qA = createForgetQueue({
    load: () => [],
    save: () => {},
    send: () => gate.promise,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timersA.push(t); return t; },
    clearTimer: (t) => { t.live = false; },
  });
  qA.enqueue('conv-1');
  await Promise.resolve();
  qA.stop();
  gate.reject({ status: 503 });
  await flush();
  assert.equal(timersA.length, 0, 'stop() during in-flight retryable send must not schedule a retry timer');
  assert.equal(qA.idle(), true, 'stopped queue must report idle after in-flight failure settles');

  // Part B: enqueue() during retry backoff must not bypass backoff or orphan the existing timer.
  const timersB = [];
  let sends = 0;
  const qB = createForgetQueue({
    load: () => [],
    save: () => {},
    send: async () => { sends++; throw { status: 503 }; },
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timersB.push(t); return t; },
    clearTimer: (t) => { t.live = false; },
  });
  qB.enqueue('c1');
  await flush();
  assert.equal(sends, 1);
  assert.equal(timersB.filter((t) => t.live).length, 1);

  qB.enqueue('c2');
  qB.enqueue('c3');
  await flush();
  assert.equal(sends, 1, 'enqueue during backoff must not bypass backoff timer');
  assert.equal(timersB.filter((t) => t.live).length, 1, 'only one retry timer may be live');
  assert.deepEqual(qB.pending(), ['c1', 'c2', 'c3']);

  qB.stop();
  assert.equal(timersB.filter((t) => t.live).length, 0, 'stop() must cancel every scheduled timer with zero orphans');
});

test('JFR-12..16: EGDeskRecoveryState guards Invalid Date, prototype keys, URL traversal, explicit save downgrade, and null entries', async () => {
  // JFR-12: finite out-of-range timestamp
  assert.equal(deskStoreTime(1e20), '시각을 알 수 없음');
  assert.equal(deskStoreTime(-1e20), '시각을 알 수 없음');

  // JFR-13: prototype keys in cardKindsText, deskGenerationRows, hydrateCompactedDeskSnapshot, deskImportBody
  assert.equal(deskStatePreview({ cards: [{ type: 'toString' }, { type: 'constructor' }, { type: 'browser' }] }).kinds, '브라우저 1');
  const rows = deskGenerationRows({
    head: 1,
    generations: [null, { generation: 1, createdAt: 0, reason: 'constructor', cardCount: 0, shapeCount: 0 }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, '저장');
  assert.equal(boardRevisionRows({ headRevision: 1, revisions: [null, { revision: 1, createdAt: 0 }] }).length, 1);

  const hydratedProto = hydrateCompactedDeskSnapshot(JSON.parse(
    '{"_deskCompact":{"v":1,"projections":{"__proto__":{}}},"boardProjections":{"projections":{}}}',
  ));
  assert.equal(hydratedProto.unreadable, true);
  assert.equal(hydratedProto.compactError, 'COMPACT_PROJECTION_MISSING');

  // JFR-16: missingDeskRecoveryViews tolerates null entries
  const missing = missingDeskRecoveryViews({ cards: [null, { id: 'c1' }], shapes: [null, { id: 's1' }] }, []);
  assert.deepEqual(missing.cards.map((c) => c.id), ['c1']);
  assert.deepEqual(missing.shapes.map((s) => s.id), ['s1']);

  // deskImportBody handles NaN updatedAt and prototype boardId in meta
  const imp = deskImportBody({
    agendaStore: {
      agendas: { constructor: { savedAt: 'bad' }, board1: { savedAt: 100 } },
      meta: { board1: { updatedAt: 'NaN', title: 'B1' } },
    },
  });
  assert.equal(imp.body.boards.length, 2);

  // JFR-14 & JFR-15: createDeskStoreSync URL traversal prevention & explicit save preservation
  const calls = [];
  const firstSave = Promise.withResolvers();
  const sync = createDeskStoreSync({
    request: async (method, path, body) => {
      calls.push({ method, path, body });
      if (method === 'GET' && path === '/v1/desk/current') return { status: 200, body: { generation: 1, lastImport: 1 } };
      if (method === 'GET' && path === '/v1/boards') return { status: 200, body: { boards: [] } };
      if (method === 'PUT' && path === '/v1/desk/current') {
        if (calls.filter((c) => c.method === 'PUT').length === 1) await firstSave.promise;
        return { status: 200, body: { generation: 2 } };
      }
      return { status: 200, body: {} };
    },
  });
  await sync.observeBridge({ deskStorageReady: true });
  const beforeInvalid = calls.length;
  assert.deepEqual(await sync.generation('../current'), { missing: true });
  assert.deepEqual(await sync.generation(0), { missing: true });
  assert.deepEqual(await sync.boardRevision('board-1', '../../desk/current'), { missing: true });
  assert.deepEqual(await sync.boardRevision('board-1', -1), { missing: true });
  assert.equal(calls.length, beforeInvalid, 'invalid generation/revision IDs must never issue HTTP requests');

  // Explicit save queued behind an in-flight autosave must NOT be downgraded to autosave by a later autosave.
  const sameState = { cards: [{ id: 'c1' }], shapes: [] };
  const p1 = sync.saveDesk(sameState, { reason: 'autosave' });
  await Promise.resolve();
  const p2 = sync.saveDesk(sameState, { reason: 'explicit' });
  const p3 = sync.saveDesk(sameState, { reason: 'autosave' });
  firstSave.resolve();
  await p1;
  const [r2, r3] = await Promise.all([p2, p3]);
  const puts = calls.filter((c) => c.method === 'PUT' && c.path === '/v1/desk/current');
  assert.equal(puts.length, 2, 'explicit save must not be skipped as same-layout after trailing autosave');
  assert.equal(puts[1].body.reason, 'explicit', 'queued explicit reason must be preserved');
  assert.equal(r2.stored, 'both');
  assert.equal(r3.stored, 'both');
});

test('JFR-17: EGDeskCardSleep guards NaN visibleSize and cleans up cancelled in-flight prepareSleep frame', async () => {
  assert.deepEqual(visibleSize({ left: NaN, right: 500, top: 0, bottom: 500 }, { width: 1200, height: 800 }), { width: 0, height: 0 });
  assert.deepEqual(visibleSize({ left: 0, right: 500, top: 0, bottom: 500 }, { width: NaN, height: 800 }), { width: 0, height: 0 });

  let t = 1000;
  let rect = { left: 3000, top: 0, right: 4200, bottom: 800 };
  let awake = true;
  const awakeLog = [];
  const captureGate = Promise.withResolvers();
  const sleeper = createCardSleeper({
    now: () => t,
    viewport: () => ({ width: 1440, height: 900 }),
    cards: () => [
      {
        id: 'card-1',
        rect: () => rect,
        excluded: () => false,
        prepareSleep: () => captureGate.promise,
        setAwake: (a) => { awake = a; awakeLog.push(a); },
      },
    ],
  });
  for (let i = 0; i < 5; i++) { t += 500; sleeper.tick(); }
  assert.equal(sleeper.states()[0].preparing, true);

  // User pans the card fully back onto screen while prepareSleep is still in flight.
  rect = { left: 0, top: 0, right: 1200, bottom: 800 };
  t += 500;
  sleeper.tick();
  assert.equal(sleeper.states()[0].preparing, false, 'becoming visible must cancel in-flight prepareSleep');

  // Snapshot finishes late and placed a sleep-frame canvas -> sleeper must stay awake AND call setAwake(true) to remove orphan frame.
  captureGate.resolve({ framed: true });
  await flush();
  assert.equal(awake, true, 'visible card must never be put to sleep by stale prepareSleep');
  assert.equal(sleeper.isAsleep('card-1'), false);
  assert.deepEqual(awakeLog, [true], 'setAwake(true) must fire to clear the orphaned sleep frame');
});

test('JFR-18: EGDeskRestoreCard resists prototype keys and readableAddress avoids polynomial ReDoS', () => {
  assert.deepEqual(restoreCardTitle({ type: 'constructor' }), { title: 'constructor', full: '' });
  assert.equal(restoreCardReasonKey('toString'), 'failed');
  assert.equal(restoreCardReasonKey('constructor'), 'failed');
  const view = restoreCardView({ type: 'constructor' }, 'toString');
  assert.equal(typeof view.line, 'string');
  assert.ok(view.line.length > 0);

  const start = performance.now();
  const addr = readableAddress('https://example.com/' + '/'.repeat(40_000) + 'x');
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 150, `readableAddress must stay linear time, took ${elapsed.toFixed(1)}ms`);
  assert.ok(addr.short.startsWith('example.com/'));
});

test('JFR-19: egdesk-recovery-journal does not keep corrupt NaN createdAt rows in daily bucket', () => {
  const day = 86_400_000;
  const now = 100 * day;
  const plan = planDeskRetention(
    [
      { generation: 3, createdAt: now, bytes: 10, shared: false },
      { generation: 2, createdAt: NaN, bytes: 10, shared: false },
      { generation: 1, createdAt: now - 40 * day, bytes: 10, shared: false },
    ],
    { rule: { recent: 1, dailyDays: 30, maxBytes: 1000 }, now },
  );
  assert.deepEqual(plan.keep, [3]);
  assert.deepEqual(plan.remove, [2, 1]);
});

// ── Group 3: Downloads, Profile Transfer, Portable State, Native File Pickers ──

test('JFR-20..24: EGDeskPortableState guards Invalid Date, prototype keys, ArrayBuffer size check, and close/cancel races', async () => {
  // JFR-20: finite out-of-range timestamp
  assert.equal(portableTimeText(1e20), null);

  // JFR-21: prototype keys in portableOmittedNotes and portableErrorText
  assert.deepEqual(portableOmittedNotes({ attachments: [{ reason: 'toString' }, { reason: '__proto__' }] }), [
    '첨부 2개는 빼고 저장했습니다.',
  ]);
  const errText = portableErrorText({ code: 'toString', status: 500 });
  assert.equal(typeof errText, 'string');
  assert.doesNotMatch(errText, /native code/);

  // JFR-23: oversized ArrayBuffer reports PORTABLE_FILE_TOO_LARGE (not PORTABLE_FILE_DAMAGED)
  const hugeAb = new ArrayBuffer(PORTABLE_MAX_FILE_BYTES + 1);
  const flowSize = createPortableFlow({
    request: async () => ({ status: 200, body: {} }),
    readFile: async () => ({ fileName: 'huge.egdesk', bytes: hugeAb }),
  });
  await flowSize.openImport({ exportsList: false });
  const sizeState = await flowSize.chooseFile();
  assert.match(sizeState.error, /최대 64MB/);

  // JFR-22: close() while beforeImport is awaiting must NOT send POST /v1/portable/import.
  const beforeGate = Promise.withResolvers();
  const requests = [];
  const flowRace = createPortableFlow({
    request: async (method, path, body) => {
      requests.push({ method, path, body });
      if (path === '/v1/portable/inspect') return { status: 200, body: { scope: 'desk', desk: true, boards: 1, cards: 1, chats: 0 } };
      return { status: 201, body: {} };
    },
    readFile: async () => ({ fileName: 'ok.egdesk', bytes: new Uint8Array([1, 2, 3]) }),
    beforeImport: () => beforeGate.promise,
  });
  await flowRace.openImport({ exportsList: false });
  await flowRace.chooseFile();
  const confirmPromise = flowRace.confirmImport();
  await Promise.resolve();
  flowRace.close();
  beforeGate.resolve({ ok: true });
  await confirmPromise;
  assert.equal(
    requests.filter((r) => r.path === '/v1/portable/import').length,
    0,
    'closing flow during beforeImport must prevent dispatching /v1/portable/import',
  );

  // JFR-24: cancel() during clearPreviews() in createEGDeskPortableState must abort prepareExport / inspectSelectedImport.
  const cancelGate = Promise.withResolvers();
  let planCalls = 0;
  const ps = createEGDeskPortableState({
    bundleService: {
      planExport: async () => { planCalls++; return { planId: `p-${planCalls}` }; },
      exportPlan: async () => ({}),
      cancelExport: async () => { await cancelGate.promise; return true; },
      inspectImport: async () => ({ importId: 'i-1', mode: 'new-copy' }),
      applyNewCopy: async () => ({ status: 'imported-and-reopened' }),
      cancelImport: async () => true,
    },
    chooseExportSink: async () => null,
    chooseImportSource: async () => null,
  });
  await ps.prepareExport(['root-1']);
  assert.equal(planCalls, 1);
  // Start a second prepareExport (which awaits cancelExport('p-1') inside clearPreviews), then cancel() before it finishes.
  const p2 = ps.prepareExport(['root-2']);
  await Promise.resolve();
  const c = ps.cancel();
  cancelGate.resolve();
  await Promise.all([p2, c]);
  assert.equal(planCalls, 1, 'cancelled prepareExport must not call planExport after clearPreviews resolves');
  assert.equal(ps.snapshot().phase, 'idle');
});

test('JFR-25: EGDeskProfileTransfer profileTransferFilename avoids polynomial ReDoS on dots and repeated .md', () => {
  const start = performance.now();
  const a = profileTransferFilename('a' + '.'.repeat(40_000) + 'b', 'md');
  const b = profileTransferFilename('.md'.repeat(20_000) + 'x', 'md');
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 150, `profileTransferFilename must stay linear time, took ${elapsed.toFixed(1)}ms`);
  assert.ok(a.endsWith('.md'));
  assert.ok(b.endsWith('.md'));
  assert.equal(profileTransferFilename('  ..demo.md.toml ', 'codex-toml'), 'demo.toml');
});

test('JFR-26: EGDeskNativeFilePickers rejects ".." path segments and spoofed Symbol.toStringTag views', async () => {
  const baseCallbacks = {
    pickOpenFile: () => ({ path: '/safe/dir/../../etc/passwd.md', filename: 'passwd.md' }),
    pickSaveFile: () => ({ path: '/safe/dir/../out.md', filename: 'out.md' }),
    stat: () => ({ type: 'regular', size: 4 }),
    readBytes: () => new Uint8Array([65, 66, 67, 68]),
    writeNewFile: () => 4,
  };
  const pickersTraversal = createEGDeskTextFilePickers(baseCallbacks);
  await assert.rejects(
    () => pickersTraversal.readText({ accept: '.md', encoding: 'utf-8', maxBytes: 1024 }),
    (err) => err.code === 'TEXT_FILE_SELECTION_INVALID',
  );
  await assert.rejects(
    () => pickersTraversal.saveText({ fileName: 'out.md', text: 'hi', contentType: 'text/markdown', beginWrite: () => true }),
    (err) => err.code === 'TEXT_FILE_SELECTION_INVALID',
  );

  // Spoofed Uint16Array claiming Symbol.toStringTag === 'Uint8Array' must be rejected; genuine cross-realm Uint8Array must pass.
  const spoof = new Uint16Array([0x4142]);
  Object.defineProperty(spoof, Symbol.toStringTag, { value: 'Uint8Array' });
  const pickersSpoof = createEGDeskTextFilePickers({
    ...baseCallbacks,
    pickOpenFile: () => ({ path: '/safe/dir/ok.md', filename: 'ok.md' }),
    readBytes: () => spoof,
  });
  await assert.rejects(
    () => pickersSpoof.readText({ accept: '.md', encoding: 'utf-8', maxBytes: 1024 }),
    (err) => err.code === 'TEXT_FILE_READ_FAILED',
  );

  const foreignBytes = vm.runInNewContext('new Uint8Array([72, 105])');
  const pickersForeign = createEGDeskTextFilePickers({
    ...baseCallbacks,
    pickOpenFile: () => ({ path: '/safe/dir/ok.md', filename: 'ok.md' }),
    stat: () => ({ type: 'regular', size: 2 }),
    readBytes: () => foreignBytes,
  });
  assert.deepEqual(await pickersForeign.readText({ accept: '.md', encoding: 'utf-8', maxBytes: 1024 }), {
    text: 'Hi',
    filename: 'ok.md',
  });
});

test('JFR-27: EGDeskDownloads start() preserves original addView error and clears state if removeView throws', async () => {
  let removeCalls = 0;
  const nativeList = {
    addView: async () => { throw new Error('addView-boom'); },
    removeView: async () => { removeCalls++; throw new Error('removeView-boom'); },
  };
  const adapter = await openDownloadsAdapter({
    downloads: { ALL: 'all', getList: async () => nativeList },
    ioUtils: { stat: async () => ({ type: 'regular', size: 1 }) },
  });
  await assert.rejects(() => adapter.start(), /addView-boom/);
  assert.equal(removeCalls, 1);
  // Subsequent stop() must not attempt to remove the failed view again.
  await adapter.stop();
  assert.equal(removeCalls, 1);
});

test('JFR-30: egdesk-profile-file importAgentFile avoids polynomial ReDoS in JSON flow mapping comment strip', () => {
  const input = '---\nname: a\negdesk: {' + ' '.repeat(40_000) + '}#x\n---\nhi';
  const start = performance.now();
  assert.throws(() => importAgentFile(input), (err) => err.code === 'AGENT_FILE_INVALID');
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 150, `importAgentFile must stay linear time, took ${elapsed.toFixed(1)}ms`);
});

test('JFR-31: egdesk-profile-store cleanPng rejects non-empty IEND chunks that smuggle hidden payload bytes', () => {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; // depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(Buffer.from([0, 255, 0, 0])); // filter 0 + 1 RGB pixel
  const validPng = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
  assert.equal(sanitizeAvatarImage(validPng, 'image/png').width, 1);

  const smuggledPng = Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.from('HIDDEN-PAYLOAD-DATA')),
  ]);
  assert.throws(
    () => sanitizeAvatarImage(smuggledPng, 'image/png'),
    (err) => err.code === 'INVALID_PROFILE_IMAGE',
  );
});
