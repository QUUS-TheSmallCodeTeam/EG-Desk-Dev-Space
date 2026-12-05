// W10 live-read receipt (EGDESK_CANVAS_ANSWER_BRIEFING, default off): builder, surface wiring,
// privacy/sensitivity blocking, real spawnBrowserCard identity, thread isolation, server packet
// coexistence, navigation upsert, ChatState context.bound/snapshot preservation, Claude briefing
// delivery verification, orphan packet cleanup, per-run cap, W11 debug drawer labeling, and off-path guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SURFACE = () => fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const { buildLiveReadReceipt, BRIEFING_MAX_LIVE_READ_RECEIPTS } = BriefingFlow;

const baseCard = { id: 'c1', kind: 'browser', url: 'https://example.test/a', sourceId: 'src-1', title: 'A' };
const baseIds = { answerId: 'a1', runId: 'r1', conversationId: 'cv1' };

function createFakeEl(tag, props = {}, children = []) {
  const attrs = new Map();
  const classes = new Set(String(props.class || '').split(/\s+/).filter(Boolean));
  const node = {
    tagName: String(tag).toUpperCase(),
    id: props.id || '',
    isConnected: true,
    hidden: false,
    disabled: false,
    value: '',
    textContent: '',
    children: [],
    parentNode: null,
    style: {},
    dataset: {},
    classList: {
      add: (...cs) => cs.forEach(c => { if (c) classes.add(c); }),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k === 'id') node.id = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        node.dataset[camel] = s;
      }
    },
    getAttribute: k => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: k => attrs.has(k),
    removeAttribute: k => { attrs.delete(k); },
    appendChild(child) {
      if (child == null) return child;
      if (typeof child === 'string') { node.textContent += child; return child; }
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!child) return child;
      child.parentNode = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, child);
      else node.children.push(child);
      return child;
    },
    remove() {
      if (node.parentNode) node.parentNode.children = node.parentNode.children.filter(c => c !== node);
      node.parentNode = null;
      node.isConnected = false;
    },
    querySelectorAll(sel) {
      const out = [];
      const directOnly = sel.startsWith(':scope > ');
      const clean = directOnly ? sel.slice(':scope > '.length) : sel;
      const matches = (el) => {
        if (clean.startsWith('.')) return el.classList?.contains(clean.slice(1));
        if (clean.startsWith('#')) return el.id === clean.slice(1);
        const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(clean);
        if (attrMatch) {
          const val = el.getAttribute?.(attrMatch[1]);
          return attrMatch[2] !== undefined ? val === attrMatch[2] : val !== null;
        }
        return false;
      };
      const walk = (parent, direct) => {
        for (const ch of parent.children || []) {
          if (matches(ch)) out.push(ch);
          if (!direct) walk(ch, false);
        }
      };
      walk(node, directOnly);
      return out;
    },
    querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || ['id', 'class'].includes(k)) continue;
    if (k === 'data' && typeof v === 'object') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv == null) continue;
        node.dataset[dk] = String(dv);
        attrs.set('data-' + dk.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`), String(dv));
      }
    } else if (k === 'onclick') node.onclick = v;
    else if (k === 'hidden') node.hidden = Boolean(v);
    else node.setAttribute(k, v);
  }
  for (const ch of children.flat()) if (ch != null && ch !== false) node.appendChild(ch);
  return node;
}

function compileSurfaceBriefingHarness(overrides = {}) {
  const src = SURFACE();
  const b = src.indexOf('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-BEGIN');
  const e = src.indexOf('  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END', b);
  const w10Block = src.slice(b, e + '  // EGD-DESIGN-V9-CANVASBRIEFING-JS-END'.length);
  const proofHooks = src.slice(src.indexOf('  function visibleInputAnswer('), src.indexOf('  function inputDeliveryMatches('));
  const canvasLayer = createFakeEl('div', { id: 'egd-canvas-layer' });
  const rootEl = createFakeEl('html', {}, [canvasLayer]);
  const doc = {
    documentElement: rootEl,
    getElementById: id => (id === 'egd-canvas-layer' ? canvasLayer : canvasLayer.querySelector(`#${id}`)),
    querySelectorAll: sel => rootEl.querySelectorAll(sel),
    querySelector: sel => rootEl.querySelector(sel),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 760,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: fn => { fn(16); return 1; },
    cancelAnimationFrame() {},
  };
  const state = overrides.state || {
    codex: { activeThreadId: 't1', threads: [], chatProtocol: { runs: {} } },
    sourceRefs: { defaultProfileId: 'profile-default' },
    contextSuggestSettings: { value: { neverSuggest: [] } },
  };
  const browserToolUserSelections = overrides.browserToolUserSelections || new Map();
  const zoomLandmarksSensitiveUrls = overrides.zoomLandmarksSensitiveUrls || new Map();
  const engineByThread = overrides.engineByThread || {};
  const chatStateStub = {
    ...ChatState,
    chatThreadEngineId: (thread, codex) => engineByThread[thread?.id] || ChatState.chatThreadEngineId(thread, codex),
  };
  const el = (tag, props = {}, ...children) => createFakeEl(tag, props, children);
  const compiled = compileFunction(
    `${proofHooks}\n${w10Block}\nreturn {
      bridgeCanvasAnswerBriefingField,
      canvasAnswerBriefingOn,
      canvasAnswerBriefingCardPrivateOrSensitive,
      canvasAnswerBriefingCollectCards,
      canvasAnswerBriefingPlaceChips,
      canvasAnswerBriefingLiveReadDelivered,
      liveReadHash,
      liveReadResolveRun,
      recordLiveReadReceipt,
      inputDeliveryProof,
    };`,
    [
      'ChromeUtils', 'TAG', 'console', 'window', 'document', 'performance', 'state',
      'designVirtualWatch', 'prefersReducedMotion', 'el', 'svgEl',
      'persistentEntityGeometry', 'minimapEntityTitle', 'safeViewportRect',
      'getCodexThreadDraft', 'syncAllDeskWindowBoardMetadata', 'getCodexThreadById',
      'ChatState', 'briefingInputReferences', 'browserToolRoomKeyFor',
      'browserToolUserSelections', 'zoomLandmarksSensitiveUrls', 'zoomLandmarksMaskModule',
      'ContextSuggestSettings', 'acceptedInputReceipt', 'historyReadReferenceCurrent',
    ],
  );
  const api = compiled(
    { importESModule: () => BriefingFlow },
    '[w10-test]',
    { warn() {} },
    win,
    doc,
    { now: () => 1000 },
    state,
    { isOn: () => overrides.lookOn ?? true },
    () => true,
    el,
    el,
    card => card._geometry || { x: 100, y: 100, width: 520, height: 360 },
    overrides.minimapEntityTitle || (card => card._minimapTitle || ''),
    () => ({ left: 80, top: 40, right: 1200, bottom: 720, width: 1120, height: 680 }),
    () => '',
    () => {},
    (codex, id) => (codex.threads || []).find(t => t.id === id) || null,
    chatStateStub,
    overrides.briefingInputReferences || ((thread, message) => (message.contextCaptures || []).map(c => ({ ...c, localSource: thread?.origins?.get?.(c.sourceId) || null }))),
    overrides.browserToolRoomKeyFor || (id => `room:${id}`),
    browserToolUserSelections,
    zoomLandmarksSensitiveUrls,
    () => ScreenshotMask,
    overrides.ContextSuggestSettings || {
      siteHostFromUrl: u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } },
      siteExcluded: (host, list) => Array.isArray(list) && list.includes(host),
    },
    overrides.acceptedInputReceipt || (() => null),
    overrides.historyReadReferenceCurrent || (() => false),
  );
  return { api, state, canvasLayer, browserToolUserSelections, zoomLandmarksSensitiveUrls };
}

function makeSpawnBrowserCard({ id, uri, title, cardEpoch, profileId = 'profile-default', accountId = '', geometry = { x: 100, y: 100, width: 520, height: 360 } }) {
  const card = createFakeEl('div', { id, class: 'egd-canvas-card egd-browser-card' });
  card._browserState = { uri, title };
  card._sourceRef = { kind: 'browser-url', uri, profileId, accountId };
  card._geometry = geometry;
  card._browserControls = {
    toolBinding: () => ({ cardId: id, cardEpoch, profileId, accountId, url: uri }),
  };
  return card;
}

test('pure builder ties receipt to answer, run, card instance and rejects missing identity, failed reads, and private/sensitive inputs', () => {
  const r = buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, cardEpoch: 'ep-1' }, read: { ok: true, hash: 'h' } });
  assert.equal(r.sourceId, 'src-1');
  assert.equal(r.runId, 'r1');
  assert.equal(r.origin, 'live-read');
  assert.equal(r.sourceRef.viewId, 'c1');
  assert.equal(r.sourceRef.cardEpoch, 'ep-1');

  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, sourceId: '' }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: baseCard, read: { ok: false, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, isPrivate: true }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, sensitive: true }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, privateBrowsingId: 1 }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, url: 'https://accounts.google.com/signin' }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, card: { ...baseCard, url: 'https://example.test/page?token=abc' }, read: { ok: true, hash: 'h' } }), null);
  assert.equal(buildLiveReadReceipt({ ...baseIds, runId: '', card: baseCard, read: { ok: true, hash: 'h' } }), null);
});

test('Critical #1: blocks data-private, data-sensitive, descendants, private browsing, login-only, user-excluded, sensitive URLs and snapshot flags (fail-closed)', () => {
  const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1' };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: { activeThreadId: 't1', authCardEntityId: 'card-auth-id', threads: [{ id: 't1', conversationId: 'cv1', messages: [] }], chatProtocol: { runs: { 'cv1:r1': run } } },
      sourceRefs: { defaultProfileId: 'p1' },
      contextSuggestSettings: { value: { neverSuggest: ['excluded.example.test'] } },
    },
  });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const cases = [
    ['data-private attr on card', () => { const c = makeSpawnBrowserCard({ id: 'p1', uri: 'https://example.test/1', title: 'P1', cardEpoch: 'ep-p1' }); c.setAttribute('data-private', 'true'); return [c, { text: 'ok' }]; }],
    ['data-sensitive attr on card', () => { const c = makeSpawnBrowserCard({ id: 'p2', uri: 'https://example.test/2', title: 'P2', cardEpoch: 'ep-p2' }); c.setAttribute('data-sensitive', 'true'); return [c, { text: 'ok' }]; }],
    ['data-private on descendant', () => { const c = makeSpawnBrowserCard({ id: 'p3', uri: 'https://example.test/3', title: 'P3', cardEpoch: 'ep-p3' }); c.appendChild(createFakeEl('div', { data: { private: 'true' } })); return [c, { text: 'ok' }]; }],
    ['data-sensitive on descendant', () => { const c = makeSpawnBrowserCard({ id: 'p4', uri: 'https://example.test/4', title: 'P4', cardEpoch: 'ep-p4' }); c.appendChild(createFakeEl('div', { data: { sensitive: '' } })); return [c, { text: 'ok' }]; }],
    ['private browsing xul originAttributes', () => { const c = makeSpawnBrowserCard({ id: 'p5', uri: 'https://example.test/5', title: 'P5', cardEpoch: 'ep-p5' }); c._xulBrowser = { browsingContext: { originAttributes: { privateBrowsingId: 1 } } }; return [c, { text: 'ok' }]; }],
    ['private browsing _browserIdentity', () => { const c = makeSpawnBrowserCard({ id: 'p6', uri: 'https://example.test/6', title: 'P6', cardEpoch: 'ep-p6' }); c._browserIdentity = { privateBrowsingId: 1 }; return [c, { text: 'ok' }]; }],
    ['login-only codexRole=auth', () => { const c = makeSpawnBrowserCard({ id: 'p7', uri: 'https://example.test/7', title: 'P7', cardEpoch: 'ep-p7' }); c.dataset.codexRole = 'auth'; return [c, { text: 'ok' }]; }],
    ['login-only authCardEntityId match', () => { const c = makeSpawnBrowserCard({ id: 'card-auth-id', uri: 'https://example.test/8', title: 'P8', cardEpoch: 'ep-p8' }); return [c, { text: 'ok' }]; }],
    ['user excluded _contextUserExcluded', () => { const c = makeSpawnBrowserCard({ id: 'p9', uri: 'https://example.test/9', title: 'P9', cardEpoch: 'ep-p9' }); c._contextUserExcluded = true; return [c, { text: 'ok' }]; }],
    ['user excluded neverSuggest host', () => { const c = makeSpawnBrowserCard({ id: 'p10', uri: 'https://excluded.example.test/doc', title: 'P10', cardEpoch: 'ep-p10' }); return [c, { text: 'ok' }]; }],
    ['sensitive login URL', () => { const c = makeSpawnBrowserCard({ id: 'p11', uri: 'https://example.test/login', title: 'Login', cardEpoch: 'ep-p11' }); return [c, { text: 'ok' }]; }],
    ['snapshot marked sensitive', () => { const c = makeSpawnBrowserCard({ id: 'p12', uri: 'https://example.test/12', title: 'P12', cardEpoch: 'ep-p12' }); return [c, { text: 'ok', sensitive: true }]; }],
    ['card object marked opaque', () => { const c = makeSpawnBrowserCard({ id: 'p13', uri: 'https://example.test/13', title: 'P13', cardEpoch: 'ep-p13' }); c.opaque = true; return [c, { text: 'ok' }]; }],
  ];

  for (const [label, make] of cases) {
    const [card, snap] = make();
    const res = h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: card.id }, card, snap, { binding: { cardEpoch: `ep-${card.id}` } });
    assert.equal(res, null, `${label} must return null`);
    assert.equal(h.api.canvasAnswerBriefingCardPrivateOrSensitive(card, snap), true, `${label} flagged private/sensitive`);
  }
  assert.equal(run.contextCaptures, undefined, 'no capture recorded for any blocked card');
  assert.equal(run.contextPackets, undefined, 'no packet recorded for any blocked card');

  // Unified privacy check in canvasAnswerBriefingCollectCards also filters data-sensitive and private browsing cards
  const sensCard = makeSpawnBrowserCard({ id: 'cs1', uri: 'https://example.test/s1', title: 'S1', cardEpoch: 'ep-s1' });
  sensCard.setAttribute('data-sensitive', 'true');
  const pbCard = makeSpawnBrowserCard({ id: 'cs2', uri: 'https://example.test/s2', title: 'S2', cardEpoch: 'ep-s2' });
  pbCard._browserIdentity = { privateBrowsingId: 1 };
  h.canvasLayer.appendChild(sensCard);
  h.canvasLayer.appendChild(pbCard);
  const collected = h.api.canvasAnswerBriefingCollectCards('t1');
  assert.equal(collected.length, 2);
  assert.equal(collected[0].private, true);
  assert.equal(collected[1].private, true);
});

test('High #1: real spawnBrowserCard (no dataset.sourceId/title) records receipt via cardEpoch/_browserState.title and grounds briefing chips', () => {
  const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1', messages: [{ id: 'm1', role: 'assistant', content: 'done' }] };
  const thread = { id: 't1', conversationId: 'cv1', messages: [] };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: { activeThreadId: 't1', threads: [thread], chatProtocol: { runs: { 'cv1:r1': run } } },
      sourceRefs: { defaultProfileId: 'profile-default' },
    },
    minimapEntityTitle: card => (card.id === 'bc-2' ? 'Minimap Title 2' : ''),
  });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const card1 = makeSpawnBrowserCard({ id: 'bc-1', uri: 'https://example.test/one', title: 'Real Browser One', cardEpoch: 'epoch-bc-1' });
  const card2 = makeSpawnBrowserCard({ id: 'bc-2', uri: 'https://example.test/two', title: '', cardEpoch: 'epoch-bc-2', geometry: { x: 700, y: 100, width: 520, height: 360 } });
  // Neither card has dataset.sourceId or dataset.title
  assert.equal(card1.dataset.sourceId, undefined);
  assert.equal(card1.dataset.title, undefined);
  h.canvasLayer.appendChild(card1);
  h.canvasLayer.appendChild(card2);

  const r1 = h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'bc-1' }, card1, { text: 'one' }, { binding: { cardEpoch: 'epoch-bc-1', profileId: 'profile-default', accountId: '' } });
  const r2 = h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'bc-2' }, card2, { text: 'two' }, { binding: { cardEpoch: 'epoch-bc-2', profileId: 'profile-default', accountId: '' } });
  assert.equal(r1.sourceId, 'epoch-bc-1');
  assert.equal(r1.label, 'Real Browser One');
  assert.equal(r2.sourceId, 'epoch-bc-2');
  assert.equal(r2.label, 'Minimap Title 2');
  assert.equal(r1.sourceRef.cardEpoch, 'epoch-bc-1');

  // Fallback to browserToolUserSelections sourceId when cardEpoch is absent
  const selCard = createFakeEl('div', { id: 'bc-3', class: 'egd-canvas-card egd-browser-card' });
  selCard._browserState = { uri: 'https://example.test/three', title: 'Sel Title' };
  selCard._sourceRef = { kind: 'browser-url', uri: 'https://example.test/three', profileId: 'profile-default', accountId: '' };
  h.browserToolUserSelections.set('tok-3', { sourceId: 'input-sel-3' });
  const r3 = h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'bc-3' }, selCard, { text: 'three' }, { selectionToken: 'tok-3', binding: {} });
  assert.equal(r3.sourceId, 'input-sel-3');

  // Project onto assistant answer and verify 2 briefing chips for bc-1 and bc-2
  const answer = {
    id: 'm1', role: 'assistant', status: 'complete',
    conversationId: 'cv1', runId: 'r1', answerId: 'a1',
    contextCaptures: [...run.contextCaptures],
    contextPackets: [...run.contextPackets],
  };
  thread.messages = [answer];
  const stack = createFakeEl('div');
  const row = h.api.canvasAnswerBriefingPlaceChips(stack, thread, answer, null);
  assert.ok(row, 'real spawnBrowserCard receipts render briefing chips');
  const chips = row.querySelectorAll('.egd-canvas-briefing-chip');
  assert.deepEqual(chips.map(c => c.dataset.targetCardId), ['bc-1', 'bc-2']);

  // Replacement browser card at same id and URL with a new cardEpoch must fail closed
  card1._browserControls = { toolBinding: () => ({ cardId: 'bc-1', cardEpoch: 'epoch-bc-1-REPLACED', profileId: 'profile-default', accountId: '', url: 'https://example.test/one' }) };
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, answer, null), null, 'replaced cardEpoch is blocked');
});

test('High #2: run lookup requires clientThreadId match and exact single run (multi-thread same runId isolation)', () => {
  const runA = { runId: 'r-shared', answerId: 'a-A', conversationId: 'conv-A', clientThreadId: 'thread-A' };
  const runB = { runId: 'r-shared', answerId: 'a-B', conversationId: 'conv-B', clientThreadId: 'thread-B' };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: {
        activeThreadId: 'thread-B',
        threads: [{ id: 'thread-A', conversationId: 'conv-A' }, { id: 'thread-B', conversationId: 'conv-B' }],
        chatProtocol: { runs: { 'conv-A:r-shared': runA, 'conv-B:r-shared': runB } },
      },
      sourceRefs: { defaultProfileId: 'p1' },
    },
  });
  const card = makeSpawnBrowserCard({ id: 'c1', uri: 'https://example.test/x', title: 'X', cardEpoch: 'ep-x' });

  // Missing clientThreadId/conversationId -> refused
  assert.equal(h.api.recordLiveReadReceipt({ runId: 'r-shared', cardId: 'c1' }, card, { text: 'hi' }), null);
  assert.equal(runA.contextCaptures, undefined);
  assert.equal(runB.contextCaptures, undefined);

  // Thread B request writes ONLY to runB, never runA
  const recB = h.api.recordLiveReadReceipt({ runId: 'r-shared', clientThreadId: 'thread-B', cardId: 'c1' }, card, { text: 'hi' });
  assert.equal(recB.conversationId, 'conv-B');
  assert.equal(runA.contextCaptures, undefined);
  assert.equal(runB.contextCaptures.length, 1);

  // Ambiguous duplicate runs for same thread+runId -> refused
  h.state.codex.chatProtocol.runs['conv-B2:r-shared'] = { runId: 'r-shared', answerId: 'a-B2', conversationId: 'conv-B2', clientThreadId: 'thread-B' };
  const card2 = makeSpawnBrowserCard({ id: 'c2', uri: 'https://example.test/y', title: 'Y', cardEpoch: 'ep-y' });
  assert.equal(h.api.recordLiveReadReceipt({ runId: 'r-shared', clientThreadId: 'thread-B', cardId: 'c2' }, card2, { text: 'hi2' }), null);
});

test('High #3: live-observing a card that already has a valid server capture/packet keeps proofs.size === 1 and preserves briefing chips', () => {
  const srvCap1 = {
    sourceId: 'src-1', snapshotId: 'src-1', hash: 'h-srv-1', kind: 'browser', label: 'Doc 1',
    sourceRef: { viewId: 'c1', sourceId: 'src-1', kind: 'browser', url: 'https://example.test/1', browserProfileId: 'p1', siteAccount: '' },
  };
  const srvCap2 = {
    sourceId: 'src-2', snapshotId: 'src-2', hash: 'h-srv-2', kind: 'browser', label: 'Doc 2',
    sourceRef: { viewId: 'c2', sourceId: 'src-2', kind: 'browser', url: 'https://example.test/2', browserProfileId: 'p1', siteAccount: '' },
  };
  const srvPkt1 = { packetId: 'pkt-srv-1', sourceId: 'src-1', receiptId: 'rcpt-srv-1', hash: 'h-srv-1', mode: 'direct', coverage: { complete: true }, deliveryStatus: 'sent-to-app-server' };
  const srvPkt2 = { packetId: 'pkt-srv-2', sourceId: 'src-2', receiptId: 'rcpt-srv-2', hash: 'h-srv-2', mode: 'direct', coverage: { complete: true }, deliveryStatus: 'sent-to-app-server' };
  const run = {
    runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1',
    contextCaptures: [srvCap1, srvCap2],
    contextPackets: [srvPkt1, srvPkt2],
  };
  const thread = { id: 't1', conversationId: 'cv1', messages: [] };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: { activeThreadId: 't1', threads: [thread], chatProtocol: { runs: { 'cv1:r1': run } } },
      sourceRefs: { defaultProfileId: 'p1' },
    },
  });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const c1 = createFakeEl('div', { id: 'c1', class: 'egd-canvas-card egd-browser-card', data: { sourceId: 'src-1', title: 'Doc 1' } });
  c1._browserState = { uri: 'https://example.test/1', title: 'Doc 1' };
  c1._sourceRef = { profileId: 'p1', accountId: '', sourceId: 'src-1' };
  const c2 = createFakeEl('div', { id: 'c2', class: 'egd-canvas-card egd-browser-card', data: { sourceId: 'src-2', title: 'Doc 2' } });
  c2._browserState = { uri: 'https://example.test/2', title: 'Doc 2' };
  c2._sourceRef = { profileId: 'p1', accountId: '', sourceId: 'src-2' };
  c2._geometry = { x: 700, y: 100, width: 520, height: 360 };
  h.canvasLayer.appendChild(c1);
  h.canvasLayer.appendChild(c2);

  // Live observe on c1 (same sourceId as srvCap1) must NOT create a 2nd packet for src-1
  h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'c1' }, c1, { text: 'live text' });
  assert.equal(run.contextPackets.filter(p => p.sourceId === 'src-1').length, 1, 'no duplicate packet added for existing server sourceId');

  const answer = {
    id: 'm1', role: 'assistant', status: 'complete',
    conversationId: 'cv1', runId: 'r1', answerId: 'a1',
    contextCaptures: [...run.contextCaptures],
    contextPackets: [...run.contextPackets],
  };
  thread.messages = [answer];
  assert.ok(h.api.inputDeliveryProof('t1', srvCap1, answer), 'inputDeliveryProof still valid with proofs.size === 1');
  const row = h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, answer, null);
  assert.ok(row, 'existing 2-step briefing chips remain intact');
  assert.equal(row.querySelectorAll('.egd-canvas-briefing-chip').length, 2);
});

test('High #4: same card navigating /page1 -> /page2 upserts receipt and packet in place while preserving card order', () => {
  const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1' };
  const thread = { id: 't1', conversationId: 'cv1', messages: [] };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: { activeThreadId: 't1', threads: [thread], chatProtocol: { runs: { 'cv1:r1': run } } },
      sourceRefs: { defaultProfileId: 'p1' },
    },
  });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const c1 = makeSpawnBrowserCard({ id: 'c1', uri: 'https://example.test/page1', title: 'Page 1', cardEpoch: 'ep-1', profileId: 'p1' });
  const c2 = makeSpawnBrowserCard({ id: 'c2', uri: 'https://example.test/other', title: 'Other', cardEpoch: 'ep-2', profileId: 'p1', geometry: { x: 700, y: 100, width: 520, height: 360 } });
  h.canvasLayer.appendChild(c1);
  h.canvasLayer.appendChild(c2);

  h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'c1' }, c1, { text: 'p1 body' });
  h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'c2' }, c2, { text: 'other body' });
  const hash1 = run.contextCaptures[0].hash;

  // Navigate c1 to /page2 and re-observe
  c1._browserState.uri = 'https://example.test/page2';
  c1._browserState.title = 'Page 2';
  h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'c1' }, c1, { text: 'p2 body' });

  assert.equal(run.contextCaptures.length, 2, 'upserted in place, no duplicate');
  assert.equal(run.contextPackets.length, 2, 'packet upserted in place, no duplicate');
  assert.deepEqual(run.contextCaptures.map(c => c.sourceId), ['ep-1', 'ep-2'], 'original card order preserved');
  assert.equal(run.contextCaptures[0].sourceRef.url, 'https://example.test/page2');
  assert.equal(run.contextCaptures[0].label, 'Page 2');
  assert.notEqual(run.contextCaptures[0].hash, hash1);
  assert.equal(run.contextPackets[0].hash, run.contextCaptures[0].hash);
  assert.equal(run.contextPackets[0].label, 'Page 2');

  const answer = {
    id: 'm1', role: 'assistant', status: 'complete',
    conversationId: 'cv1', runId: 'r1', answerId: 'a1',
    contextCaptures: [...run.contextCaptures],
    contextPackets: [...run.contextPackets],
  };
  thread.messages = [answer];
  const row = h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, answer, null);
  assert.ok(row, 'briefing chips match updated /page2 URL');
  assert.deepEqual(row.querySelectorAll('.egd-canvas-briefing-chip').map(ch => ch.dataset.targetCardId), ['c1', 'c2']);
});

test('High #5 & Medium #2: ChatState context.bound and mergeChatSnapshot preserve live-read receipts via explicit origin, prune orphans, and respect flag-off', () => {
  const protocol = ChatState.createChatProtocolState();
  const snap = (context) => ({ conversationId: 'cv1', runs: [{ runId: 'r1', answerId: 'a1', status: 'running', messages: [], context }] });
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv1' }], packets: [] }), 't1');
  const run = protocol.runs[ChatState.runKey('cv1', 'r1')];

  const receipt = buildLiveReadReceipt({ ...baseIds, card: baseCard, read: { ok: true, hash: 'h1' } });
  const livePacket = {
    packetId: `read-${receipt.receiptId}`, origin: 'live-read', receiptId: receipt.receiptId,
    sourceId: 'src-1', hash: 'h1', mode: 'direct', coverage: { live: true }, deliveryStatus: 'sent-to-app-server',
  };
  const orphanPacket = {
    packetId: 'read-live-r1-orphan', origin: 'live-read', receiptId: 'live-r1-orphan',
    sourceId: 'src-orphan', hash: 'h-orphan', mode: 'direct', coverage: { live: true }, deliveryStatus: 'sent-to-app-server',
  };
  assert.ok(!livePacket.packetId.startsWith('live-live-'), 'no live-live- double prefix');
  run.contextCaptures.push(receipt);
  run.contextPackets.push(livePacket, orphanPacket);

  // High #5: reduceChatEvent context.bound preserves live-read capture and prunes orphan packet
  const boundRun = ChatState.reduceChatEvent(protocol, {
    type: 'chat.event', v: 2, engineId: 'codex', streamId: 's1', seq: 1, ts: 1000, conversationId: 'cv1', runId: 'r1',
    event: 'context.bound', details: { captures: [{ sourceId: 'srv-bound' }], resolver: { ok: true } },
  }, ['codex'], { preserveLiveReadReceipts: true });
  assert.ok(boundRun, 'context.bound event accepted');
  assert.deepEqual(run.contextCaptures.map(c => c.sourceId), ['srv-bound', 'src-1'], 'context.bound keeps live-read capture');
  assert.deepEqual(run.contextPackets.map(p => p.sourceId), ['src-1'], 'orphan live packet pruned on context.bound');

  // mergeChatSnapshot preserves live-read capture and packet without duplicating
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv2' }], packets: [] }), 't1', { preserveLiveReadReceipts: true });
  assert.deepEqual(run.contextCaptures.map(c => c.sourceId), ['srv2', 'src-1']);
  assert.deepEqual(run.contextPackets.map(p => p.sourceId), ['src-1']);
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv2' }], packets: [] }), 't1', { preserveLiveReadReceipts: true });
  assert.equal(run.contextCaptures.length, 2, 'no duplicate on repeated snapshot');

  // Medium #2: flag-off (default preserveLiveReadReceipts unset/false) leaves zero restored live-read leftovers
  protocol.preserveLiveReadReceipts = false;
  ChatState.mergeChatSnapshot(protocol, snap({ captures: [{ sourceId: 'srv-off' }], packets: [] }), 't1');
  assert.deepEqual(run.contextCaptures.map(c => c.sourceId), ['srv-off']);
  assert.equal(run.contextPackets.length, 0);

  // Clean run without live-read receipts behaves identically with default off
  const plain = ChatState.createChatProtocolState();
  ChatState.mergeChatSnapshot(plain, snap({ captures: [{ sourceId: 'a' }], packets: [{ packetId: 'p' }] }), 't1');
  ChatState.mergeChatSnapshot(plain, snap({ captures: [{ sourceId: 'b' }], packets: [] }), 't1');
  const pr = plain.runs[ChatState.runKey('cv1', 'r1')];
  assert.deepEqual(pr.contextCaptures.map(c => c.sourceId), ['b']);
  assert.equal(pr.contextPackets.length, 0);
});

test('High #5 recovery: recordLiveReadReceipt restores missing contextCaptures entry even when packet already existed', () => {
  const run = {
    runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1',
    contextCaptures: [],
    contextPackets: [{ packetId: 'read-live-r1-ep-1', origin: 'live-read', receiptId: 'live-r1-ep-1', sourceId: 'ep-1', hash: 'old', mode: 'direct', coverage: { live: true }, deliveryStatus: 'sent-to-app-server' }],
  };
  const h = compileSurfaceBriefingHarness({
    state: { codex: { activeThreadId: 't1', threads: [{ id: 't1', conversationId: 'cv1' }], chatProtocol: { runs: { 'cv1:r1': run } } }, sourceRefs: { defaultProfileId: 'p1' } },
  });
  const card = makeSpawnBrowserCard({ id: 'c1', uri: 'https://example.test/recover', title: 'Recovered', cardEpoch: 'ep-1', profileId: 'p1' });
  const rec = h.api.recordLiveReadReceipt({ runId: 'r1', clientThreadId: 't1', cardId: 'c1' }, card, { text: 'fresh' });
  assert.ok(rec);
  assert.equal(run.contextCaptures.length, 1);
  assert.equal(run.contextPackets.length, 1);
  assert.equal(run.contextPackets[0].hash, rec.hash);
});

test('Medium #1: Claude room supports live-read briefing chips with hash/instance/run verification and fails closed on tampering', () => {
  const run = { runId: 'r-claude', answerId: 'a-claude', conversationId: 'cv-claude', clientThreadId: 't-claude', engineId: 'claude' };
  const thread = { id: 't-claude', conversationId: 'cv-claude', engineId: 'claude', messages: [] };
  const h = compileSurfaceBriefingHarness({
    state: {
      codex: { activeThreadId: 't-claude', threads: [thread], chatProtocol: { runs: { 'cv-claude:r-claude': run } } },
      sourceRefs: { defaultProfileId: 'p1' },
    },
    engineByThread: { 't-claude': 'claude' },
  });
  h.api.bridgeCanvasAnswerBriefingField({ capabilities: { canvasAnswerBriefing: true } });

  const c1 = makeSpawnBrowserCard({ id: 'cc-1', uri: 'https://example.test/c1', title: 'Claude Card 1', cardEpoch: 'ep-c1', profileId: 'p1' });
  const c2 = makeSpawnBrowserCard({ id: 'cc-2', uri: 'https://example.test/c2', title: 'Claude Card 2', cardEpoch: 'ep-c2', profileId: 'p1', geometry: { x: 700, y: 100, width: 520, height: 360 } });
  h.canvasLayer.appendChild(c1);
  h.canvasLayer.appendChild(c2);

  h.api.recordLiveReadReceipt({ runId: 'r-claude', clientThreadId: 't-claude', cardId: 'cc-1' }, c1, { text: 'c1 text' });
  h.api.recordLiveReadReceipt({ runId: 'r-claude', clientThreadId: 't-claude', cardId: 'cc-2' }, c2, { text: 'c2 text' });

  const answer = {
    id: 'm-claude', role: 'assistant', status: 'complete',
    conversationId: 'cv-claude', runId: 'r-claude', answerId: 'a-claude',
    contextCaptures: run.contextCaptures.map(x => ({ ...x })),
    contextPackets: run.contextPackets.map(x => ({ ...x })),
  };
  thread.messages = [answer];

  const row = h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, answer, null);
  assert.ok(row, 'Claude room renders briefing chips for live-read receipts');
  assert.deepEqual(row.querySelectorAll('.egd-canvas-briefing-chip').map(ch => ch.dataset.targetCardId), ['cc-1', 'cc-2']);

  // Tampered hash on message packet -> fail closed
  const tampered = { ...answer, contextPackets: [{ ...answer.contextPackets[0], hash: 'forged' }, answer.contextPackets[1]] };
  thread.messages = [tampered];
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, tampered, null), null, 'tampered hash blocked in Claude room');

  // Missing live packet on authoritative run -> fail closed
  thread.messages = [answer];
  const savedPackets = run.contextPackets;
  run.contextPackets = [];
  assert.equal(h.api.canvasAnswerBriefingPlaceChips(createFakeEl('div'), thread, answer, null), null, 'run mismatch blocked in Claude room');
  run.contextPackets = savedPackets;
});

test('Low #1: enforces per-run live-read receipt cap (16) while allowing upsert, and W11 debug drawer labels live-read as browser card', () => {
  const run = { runId: 'r-cap', answerId: 'a-cap', conversationId: 'cv-cap', clientThreadId: 't-cap' };
  const h = compileSurfaceBriefingHarness({
    state: { codex: { activeThreadId: 't-cap', threads: [{ id: 't-cap', conversationId: 'cv-cap' }], chatProtocol: { runs: { 'cv-cap:r-cap': run } } }, sourceRefs: { defaultProfileId: 'p1' } },
  });
  assert.equal(BRIEFING_MAX_LIVE_READ_RECEIPTS, 16);
  for (let i = 1; i <= 16; i++) {
    const c = makeSpawnBrowserCard({ id: `cap-${i}`, uri: `https://example.test/${i}`, title: `Card ${i}`, cardEpoch: `ep-${i}`, profileId: 'p1' });
    assert.ok(h.api.recordLiveReadReceipt({ runId: 'r-cap', clientThreadId: 't-cap', cardId: c.id }, c, { text: `body-${i}` }));
  }
  assert.equal(run.contextCaptures.length, 16);
  // 17th distinct card is rejected by cap
  const extra = makeSpawnBrowserCard({ id: 'cap-17', uri: 'https://example.test/17', title: 'Card 17', cardEpoch: 'ep-17', profileId: 'p1' });
  assert.equal(h.api.recordLiveReadReceipt({ runId: 'r-cap', clientThreadId: 't-cap', cardId: 'cap-17' }, extra, { text: 'body-17' }), null);
  assert.equal(run.contextCaptures.length, 16);

  // Updating an existing card (cap-1) at cap still succeeds in place
  const updatedFirst = makeSpawnBrowserCard({ id: 'cap-1', uri: 'https://example.test/1-new', title: 'Card 1 Updated', cardEpoch: 'ep-1', profileId: 'p1' });
  const up = h.api.recordLiveReadReceipt({ runId: 'r-cap', clientThreadId: 't-cap', cardId: 'cap-1' }, updatedFirst, { text: 'body-1-new' });
  assert.ok(up);
  assert.equal(run.contextCaptures.length, 16);
  assert.equal(run.contextCaptures[0].label, 'Card 1 Updated');

  // W11 debug drawer distinguishes live-read packets from memory packets
  const src = SURFACE();
  const w11Start = src.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-BEGIN');
  const w11End = src.indexOf('  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END', w11Start);
  const w11Block = src.slice(w11Start, w11End + '  // EGD-DESIGN-V9-UNIFIEDDEBUGDRAWER-JS-END'.length);
  const collectFn = compileFunction(
    `${w11Block}\nreturn unifiedDebugCollectSnapshot;`,
    [
      'state', 'document', 'window', 'ChromeUtils', 'TAG', 'console', 'el',
      'designVirtualWatch', 'resourceGadget', 'recoveryStore', 'deskHistory',
      'contextCandidateLabel', 'progressiveDisclosureOnSignal', 'spawnOntologyMapCard', 'openDeskRecoveryEntry',
    ],
  )(
    {
      codex: {
        activeThreadId: 't1',
        threads: [{ id: 't1', title: 'Room', conversationId: 'cv1' }],
        chatProtocol: {
          runs: {
            'cv1:r1': {
              runId: 'r1', conversationId: 'cv1', localThreadId: 't1',
              contextCaptures: [{ origin: 'live-read', receiptId: 'live-r1-ep-1', kind: 'browser', label: 'Live Page', sourceRef: { url: 'https://example.test/live' } }],
              contextPackets: [
                { packetId: 'read-live-r1-ep-1', origin: 'live-read', receiptId: 'live-r1-ep-1', sourceId: 'ep-1', kind: 'browser', label: 'Live Page', mode: 'direct', deliveryStatus: 'sent-to-app-server' },
                { packetId: 'mem-packet-1', sourceId: 'mem-1', label: 'Memory Note', mode: 'direct', deliveryStatus: 'sent-to-app-server' },
              ],
            },
          },
        },
      },
      boards: { projections: {} },
    },
    null, {}, { importESModule: () => DebugInspector }, '[w11-test]', { warn() {} }, createFakeEl,
    { isOn: () => true }, null, null, { rows: [] }, null, () => {}, () => {}, () => {},
  );
  const snap = collectFn();
  const section = DebugInspector.buildExecutionContextTrace(snap);
  const liveRow = section.attached.find(a => a.id === 'read-live-r1-ep-1');
  const memRow = section.attached.find(a => a.id === 'mem-packet-1');
  assert.equal(liveRow.kind, DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.context.kinds.browser);
  assert.equal(liveRow.detail, 'live-read');
  assert.equal(liveRow.label, 'Live Page');
  assert.equal(memRow.kind, DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.context.kinds.memory);
  assert.equal(memRow.detail, 'direct');
});

test('W10 off + designVirtual on: observe gate leaves run untouched; W10 on records; designVirtual is not consulted', () => {
  const src = SURFACE();
  const gate = src.split(/\r?\n/).find(l => /canvasAnswerBriefingCap === true\) recordLiveReadReceipt\(request/.test(l)).trim().replace(/\/\/.*$/, '');
  assert.doesNotMatch(gate, /designVirtualWatch/);

  function runGate({ cap, designOn }) {
    const run = { runId: 'r1', answerId: 'a1', conversationId: 'cv1', clientThreadId: 't1' };
    const h = compileSurfaceBriefingHarness({
      lookOn: designOn,
      state: { codex: { activeThreadId: 't1', threads: [{ id: 't1', conversationId: 'cv1' }], chatProtocol: { runs: { 'cv1:r1': run } } }, sourceRefs: { defaultProfileId: 'p1' } },
    });
    const card = makeSpawnBrowserCard({ id: 'c1', uri: 'https://example.test/g', title: 'Gate', cardEpoch: 'ep-g', profileId: 'p1' });
    const before = JSON.stringify(run);
    let designConsulted = false;
    new Function('canvasAnswerBriefingCap', 'designVirtualWatch', 'recordLiveReadReceipt', 'request', 'card', 'snapshot', 'authorized', gate)(
      cap,
      { isOn: () => { designConsulted = true; return designOn; } },
      h.api.recordLiveReadReceipt,
      { runId: 'r1', clientThreadId: 't1', cardId: 'c1' },
      card,
      { text: 't' },
      { binding: { cardEpoch: 'ep-g', profileId: 'p1', accountId: '' } },
    );
    return { run, before, designConsulted };
  }

  const off = runGate({ cap: false, designOn: true });
  assert.equal(JSON.stringify(off.run), off.before);
  assert.equal(off.designConsulted, false);

  const undef = runGate({ cap: undefined, designOn: true });
  assert.equal(JSON.stringify(undef.run), undef.before);
  assert.equal(undef.designConsulted, false);

  const on = runGate({ cap: true, designOn: false });
  assert.equal(on.run.contextCaptures.length, 1);
  assert.equal(on.run.contextPackets.length, 1);
  assert.equal(on.run.contextPackets[0].origin, 'live-read');
  assert.equal(on.designConsulted, false);
});
