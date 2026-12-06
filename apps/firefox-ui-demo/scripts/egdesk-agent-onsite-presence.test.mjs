// W4 (EGDESK_AGENT_ONSITE_PRESENCE, default off): unit tests, static guards, and
// git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { compileFunction } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '252a8f5799a897c5ce46c6b396e20fa447ab9bbb';
const CANDIDATE_COMMIT = 'bac8116d6fa2558da8c5699c175b084c5643b4f1';
const F2B_BASE_COMMIT = 'efdb2475efe85d0194115fe0860043e12aa27730';
const F2B_CANDIDATE_COMMIT = '6a03b4322c55a1679eb0bfd0a8724b5cc9f6fc40';
const R1_FIX_BASE_COMMIT = '64653080b6300c57be7c8506447d34c18f6751fa';
const R1_FIX_CANDIDATE_COMMIT = '3c32cdffe2441a47c4543f572acc540d72b32925';

const ev = (event, runId, details = {}) => ({ v: 2, event, runId, details });

function fakeNode(id = '', kind = 'card') {
  const n = { id, kind, attrs: new Map(), children: [], writes: [], parent: null, classes: new Set(), payload: null };
  n.classList = {
    contains: c => n.classes.has(c),
    add: c => { n.writes.push(`class+ ${c}`); n.classes.add(c); },
    remove: c => { n.writes.push(`class- ${c}`); n.classes.delete(c); },
  };
  n.setAttribute = (k, v) => { n.writes.push(`attr ${k}=${v}`); n.attrs.set(k, String(v)); };
  n.getAttribute = k => (n.attrs.has(k) ? n.attrs.get(k) : null);
  n.removeAttribute = k => { n.writes.push(`unattr ${k}`); n.attrs.delete(k); };
  n.style = new Proxy({}, { set: (t, k, v) => { n.writes.push(`style ${String(k)}=${v}`); t[k] = v; return true; } });
  n.appendChild = child => { n.writes.push('append'); child.parent = n; n.children.push(child); return child; };
  n.remove = () => {
    if (n.parent) {
      n.parent.writes.push('remove');
      n.parent.children = n.parent.children.filter(c => c !== n);
      n.parent = null;
    }
  };
  return n;
}

function createHarness(on = true) {
  const h = { t: 0, on, timers: new Map(), next: 1, cleared: [], made: [], updated: [], edgeChanges: 0 };
  h.ctrl = AgentOn.createOnsitePresence({
    isOn: () => h.on,
    setTimer: (fn, ms) => { const id = h.next++; h.timers.set(id, { fn, at: h.t + ms, ms }); return id; },
    clearTimer: id => { h.cleared.push(id); h.timers.delete(id); },
    face: (avatar, name) => ({ text: name.slice(0, 1), photo: avatar?.photo || null, toneClass: avatar?.tone != null ? ` egd-profile-avatar-tone-${avatar.tone}` : '' }),
    make: payload => {
      const m = fakeNode('', 'mark');
      m.classes.add(AgentOn.AGENT_ONSITE_CLASS);
      m.payload = payload;
      m.setAttribute('role', 'status');
      m.setAttribute('aria-live', 'polite');
      h.made.push(m);
      return m;
    },
    update: (mark, payload) => {
      mark.payload = payload;
      h.updated.push({ mark, payload });
    },
    onEdgeChange: () => { h.edgeChanges += 1; },
  });
  h.pass = ms => {
    h.t += ms;
    for (const [id, timer] of [...h.timers]) {
      if (timer.at <= h.t) {
        h.timers.delete(id);
        timer.fn();
      }
    }
  };
  return h;
}

// ---- A. P3 alert preservation and completion toast removal ----

test('W4 attention ON: completion toast is suppressed while P3 approval, input, blocked and failed alerts stay intact', () => {
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1'), { chatVisible: false, onsitePresence: true }), null);
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1', { status: 'completed' }), { chatVisible: false, onsitePresence: true }), null);

  // P3 alerts MUST remain even when onsitePresence is ON
  assert.equal(Attention.attentionReason(ev('approval.required', 'r2'), { chatVisible: false, onsitePresence: true }), 'approval');
  assert.equal(Attention.attentionReason(ev('userInput.required', 'r3'), { chatVisible: false, onsitePresence: true }), 'input');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r4', { status: 'blocked' }), { chatVisible: true, onsitePresence: true }), 'blocked');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r5', { status: 'failed' }), { chatVisible: false, onsitePresence: true }), 'failed');

  // Flag OFF retains exact legacy finished toast
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1'), { chatVisible: false }), 'finished');
  assert.equal(Attention.attentionReason(ev('run.completed', 'r1'), { chatVisible: false, onsitePresence: false }), 'finished');

  // Filtering model removes lingering finished items while keeping P3 items
  let model = Attention.emptyAttention();
  model = Attention.noteChatEvent(model, ev('run.completed', 'r-done'), { chatVisible: false, agentName: 'Codex' });
  model = Attention.noteChatEvent(model, ev('approval.required', 'r-p3'), { chatVisible: false, agentName: '리서치' });
  assert.equal(Attention.attentionNotice(model).count, 2);
  const filtered = Attention.filterOnsiteAttentionModel(model);
  assert.equal(Attention.attentionNotice(filtered).count, 1);
  assert.equal(Attention.attentionNotice(filtered).reason, 'approval');
  assert.equal(Attention.attentionNotice(filtered).agentName, '리서치');
});

test('W4 onsiteRunSignal maps started, completed, failed, interrupted, cancelled, blocked and unavailable', () => {
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.started', 'r1')), { runId: 'r1', state: 'working', kind: 'started' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.completed', 'r1', { status: 'completed' })), { runId: 'r1', state: 'done', kind: 'completed' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.completed', 'r2', { status: 'failed' })), { runId: 'r2', state: 'failed', kind: 'failed' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.completed', 'r3', { status: 'interrupted' })), { runId: 'r3', state: 'interrupted', kind: 'interrupted' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.completed', 'r4', { status: 'cancelled' })), { runId: 'r4', state: 'interrupted', kind: 'cancelled' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.completed', 'r5', { status: 'blocked' })), { runId: 'r5', state: 'interrupted', kind: 'blocked' });
  assert.deepEqual(Attention.onsiteRunSignal(ev('run.unavailable', 'r6')), { runId: 'r6', state: 'interrupted', kind: 'unavailable' });
  assert.equal(Attention.onsiteRunSignal(ev('message.delta', 'r7')), null);
});

// ---- B. Unified 5-card presence facts, agent color slots, and stream-interruption mapping ----

test('W4 onsiteCardFact normalizes all 5 card kinds (browser, file, chat, terminal, memo) with agent color slots and 1-line status', () => {
  const browser = AgentOn.onsiteCardFact('browser', {
    badgeView: { mode: 'operating', reading: false },
    identityView: { shown: true, name: 'Codex', profileId: 'agent-codex', avatar: null },
    stepLine: '검색 결과 읽는 중',
  });
  assert.equal(browser.kind, 'browser');
  assert.equal(browser.state, 'working');
  assert.equal(browser.name, 'Codex');
  assert.equal(browser.statusText, '검색 결과 읽는 중');
  assert.ok(browser.colorSlot >= 0 && browser.colorSlot < AgentOn.AGENT_ONSITE_COLOR_SLOTS);

  const file = AgentOn.onsiteCardFact('file', {
    badge: { busy: true, name: '하늘', profileId: 'agent-sky', files: ['src/app/index.ts'], avatar: { tone: 2 } },
  });
  assert.equal(file.kind, 'file');
  assert.equal(file.state, 'working');
  assert.equal(file.name, '하늘');
  assert.match(file.statusText, /index\.ts/);

  const chat = AgentOn.onsiteCardFact('chat', {
    name: '민지',
    agentKey: 'agent-minji',
    run: { status: 'running', activities: [{ kind: 'workNote', status: 'inProgress', title: '요약 정리 중' }] },
    connected: true,
  });
  assert.equal(chat.kind, 'chat');
  assert.equal(chat.state, 'working');
  assert.equal(chat.statusText, '요약 정리 중');

  const terminal = AgentOn.onsiteCardFact('terminal', {
    name: '빌더',
    agentKey: 'agent-builder',
    busy: true,
    command: 'npm test',
  });
  assert.equal(terminal.kind, 'terminal');
  assert.equal(terminal.state, 'working');
  assert.equal(terminal.statusText, 'npm test');

  const memo = AgentOn.onsiteCardFact('memo', {
    pending: [{ askId: 'a1', agentId: 'p-1' }],
    agentOf: () => ({ id: 'p-1', name: '리서치', avatar: { tone: 1 } }),
  });
  assert.equal(memo.kind, 'memo');
  assert.equal(memo.state, 'working');
  assert.equal(memo.name, '리서치');
  assert.equal(memo.statusText, AgentOn.AGENT_ONSITE_TEXT.memoWorking);

  // Idle / missing facts produce null (no fake LIVE)
  assert.equal(AgentOn.onsiteCardFact('browser', { badgeView: { mode: 'recent' }, identityView: { shown: true, name: 'Codex' } }), null);
  assert.equal(AgentOn.onsiteCardFact('file', { badge: { busy: false, name: '하늘' } }), null);
  assert.equal(AgentOn.onsiteCardFact('memo', { pending: [], failed: [] }), null);
  assert.equal(AgentOn.onsiteCardFact('terminal', { name: '빌더', busy: false }), null);
});

test('W4 mapRunPresenceState never leaves disconnected, unavailable, interrupted, or failed runs stuck in working', () => {
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'running' }, { connected: false }), {
    state: 'interrupted',
    statusText: AgentOn.AGENT_ONSITE_TEXT.disconnected,
  });
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'running', error: { code: 'RUNTIME_LOST' } }, { connected: true }), {
    state: 'interrupted',
    statusText: AgentOn.AGENT_ONSITE_TEXT.disconnected,
  });
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'unavailable' }, { connected: true }), {
    state: 'interrupted',
    statusText: AgentOn.AGENT_ONSITE_TEXT.disconnected,
  });
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'interrupted' }, { connected: true }), {
    state: 'interrupted',
    statusText: AgentOn.AGENT_ONSITE_TEXT.interrupted,
  });
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'failed' }, { connected: true }), {
    state: 'failed',
    statusText: AgentOn.AGENT_ONSITE_TEXT.failed,
  });
  assert.deepEqual(AgentOn.mapRunPresenceState({ status: 'completed' }, { connected: true }), {
    state: 'done',
    statusText: AgentOn.AGENT_ONSITE_TEXT.done,
  });
});

test('W4 controller: updates in place for aria-live, removes legacy agent-on duplicate, emits done glow and off-screen edge trace, never writes to card itself', () => {
  const h = createHarness(true);
  const card = fakeNode('egd-browser-card-1', 'card');
  const legacy = fakeNode('', 'legacy');
  legacy.classes.add(AgentOn.AGENTON_CLASS);
  card.appendChild(legacy);
  card.writes.length = 0;

  // Start working: replaces legacy mark, mounts unified onsite mark
  const f1 = AgentOn.onsiteCardFact('browser', {
    badgeView: { mode: 'operating' },
    identityView: { shown: true, name: 'Codex', profileId: 'codex' },
    stepLine: '페이지 읽는 중',
  });
  assert.equal(h.ctrl.sync(card, f1), true);
  assert.equal(card.children.length, 1);
  assert.equal(h.made.length, 1);
  const mark = card.children[0];
  assert.equal(mark.getAttribute('role'), 'status');
  assert.equal(mark.getAttribute('aria-live'), 'polite');
  assert.equal(mark.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working');
  assert.equal(mark.getAttribute(AgentOn.AGENT_ONSITE_COLOR_ATTR), String(f1.colorSlot));
  assert.equal(h.ctrl.edgeInfo('egd-browser-card-1')?.state, 'working');

  // Update 1-line action: updates the SAME node in place (preserves aria-live)
  const f2 = AgentOn.onsiteCardFact('browser', {
    badgeView: { mode: 'operating' },
    identityView: { shown: true, name: 'Codex', profileId: 'codex' },
    stepLine: '표 정리 중',
  });
  assert.equal(h.ctrl.sync(card, f2), true);
  assert.equal(h.made.length, 1, 'node kept in place for aria-live');
  assert.equal(h.updated.length, 1);
  assert.equal(card.children[0].payload.statusText, '표 정리 중');

  // Finish work: gentle done glow for AGENT_ONSITE_DONE_MS + off-screen edge trace for AGENT_ONSITE_EDGE_MS
  assert.equal(h.ctrl.sync(card, null), true);
  assert.equal(card.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'done');
  assert.equal(card.children[0].payload.statusText, AgentOn.AGENT_ONSITE_TEXT.done);
  assert.equal(h.ctrl.edgeInfo('egd-browser-card-1')?.state, 'done');

  // After DONE_MS, card mark recedes while off-screen edge trace stays briefly
  h.pass(AgentOn.AGENT_ONSITE_DONE_MS);
  assert.equal(card.children.length, 0, 'card done glow receded');
  assert.equal(h.ctrl.edgeInfo('egd-browser-card-1')?.state, 'done', 'edge completion cue still available');

  // Clicking edge cue clears edge trace and triggers arrival pulse on card
  const info = h.ctrl.edgeInfo('egd-browser-card-1');
  assert.equal(h.ctrl.clearEdgeTrace('egd-browser-card-1'), true);
  assert.equal(h.ctrl.edgeInfo('egd-browser-card-1'), null);
  assert.equal(h.ctrl.pulseArrival(card, info), true);
  assert.equal(card.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'done');
  h.pass(AgentOn.AGENT_ONSITE_DONE_MS);
  assert.equal(card.children.length, 0);

  // Card itself had zero style/class/attribute writes (only append/remove of children)
  assert.deepEqual(card.writes.filter(w => w !== 'append' && w !== 'remove'), []);
});

test('W4 controller: disconnect transitions working cards to interrupted and flag OFF writes nothing', () => {
  const off = createHarness(false);
  const idleCard = fakeNode('egd-chat-card-1');
  assert.equal(off.ctrl.sync(idleCard, AgentOn.onsiteCardFact('chat', { name: 'Codex', run: { status: 'running' } })), false);
  assert.deepEqual(idleCard.writes, []);
  assert.equal(off.timers.size, 0);
  assert.deepEqual(off.ctrl.activeEdgeIds(), []);

  const h = createHarness(true);
  const chatCard = fakeNode('egd-chat-card-2');
  h.ctrl.sync(chatCard, AgentOn.onsiteCardFact('chat', { name: 'Codex', run: { status: 'running' } }));
  assert.equal(chatCard.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working');
  assert.equal(h.ctrl.markCardInterrupted(chatCard), true);
  assert.equal(chatCard.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'interrupted');
  assert.equal(chatCard.children[0].payload.statusText, AgentOn.AGENT_ONSITE_TEXT.disconnected);

  // Turning off clears all marks and edge traces
  h.on = false;
  h.ctrl.clearAll();
  assert.equal(chatCard.children.length, 0);
  assert.deepEqual(h.ctrl.activeEdgeIds(), []);
});

// ---- B2. F1 regressions (#2 dock overlap, #3 regular edge-dot overlap, #5 working click state) ----

function assertZeroPairwiseOverlap(dots, measure, isOnsite, label = '') {
  const rects = dots.map(dot => ({
    dot,
    onsite: isOnsite(dot),
    rect: AgentOn.onsiteEdgeDotRect(dot, measure ? measure(dot) : null, isOnsite(dot)),
  }));
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const area = AgentOn.edgeRectsOverlapArea(rects[i].rect, rects[j].rect);
      assert.equal(area, 0, `${label}: expected 0px overlap between ${rects[i].dot.key} (${JSON.stringify(rects[i].rect)}) and ${rects[j].dot.key} (${JSON.stringify(rects[j].rect)}), got ${area}`);
    }
  }
  return rects;
}

test('F1 #2 regression: bottom W4 pills (Antigravity 112.23px, Conversation... 135.9px, unmeasured fallback) have 0px overlap with #egd-dock and left chrome', () => {
  const viewport = { width: 1280, height: 720 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706, width: 175, height: 35 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };

  // Reproduce F1 #2: legacy margin=48 placed Antigravity pill at x=420, overlapping dock by 8.12px * 28px.
  const rawAntigravity = { key: 'view:chat-1', type: 'view', side: 'bottom', id: 'chat-1', x: 420, y: 685, text: '', label: '아래' };
  const legacyRect = AgentOn.onsiteEdgeDotRect(rawAntigravity, { width: 112.23, height: 28 }, true);
  assert.ok(AgentOn.edgeRectsOverlapArea(legacyRect, dock) > 200, 'pre-fix x=420 reproduces F1 #2 dock overlap');

  for (const [name, measured] of [
    ['Antigravity', { width: 112.23, height: 28 }],
    ['Conversation...', { width: 135.9, height: 28 }],
    ['unmeasured fallback', null],
  ]) {
    const out = AgentOn.layoutOnsiteEdgeDots([rawAntigravity], {
      isOnsite: d => d.id === 'chat-1',
      measure: () => measured,
      viewport,
      safe,
      dock,
      avoidLeft: [zoom],
    });
    const rect = AgentOn.onsiteEdgeDotRect(out[0], measured, true);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, dock), 0, `${name}: 0px overlap with dock`);
    assert.equal(AgentOn.edgeRectsOverlapArea(rect, zoom), 0, `${name}: 0px overlap with zoom indicator`);
    assert.ok(dock.left - rect.right >= 12, `${name}: at least 12px gap to dock, got ${dock.left - rect.right}`);
    assert.ok(rect.left >= 8 && rect.right <= viewport.width - 8, `${name}: clamped inside viewport`);
  }

  // Narrow left zone (800px window with wide zoom bar): spills cleanly to right of dock with 0px overlap
  const narrowDock = { left: 228, top: 542, right: 572, bottom: 588, width: 344, height: 46 };
  const narrowZoom = { left: 15, top: 551, right: 190, bottom: 586, width: 175, height: 35 };
  const spilledRight = AgentOn.layoutOnsiteEdgeDots([rawAntigravity], {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 28 }),
    viewport: { width: 800, height: 600 },
    dock: narrowDock,
    avoidLeft: [narrowZoom],
  });
  const rightRect = AgentOn.onsiteEdgeDotRect(spilledRight[0], { width: 135.9, height: 28 }, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(rightRect, narrowDock), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(rightRect, narrowZoom), 0);
  assert.ok(rightRect.left >= narrowDock.right + 12, 'spilled to right of dock with >=12px gap');
  assert.ok(rightRect.right <= 800 - 8, 'clamped inside narrow viewport');

  // Extreme narrow viewport (520px): neither side of dock fits -> moves cleanly above dock with 0px overlap
  const tinyDock = { left: 88, top: 542, right: 432, bottom: 588, width: 344, height: 46 };
  const tinyZoom = { left: 15, top: 551, right: 160, bottom: 586, width: 145, height: 35 };
  const aboveDock = AgentOn.layoutOnsiteEdgeDots([rawAntigravity], {
    isOnsite: () => true,
    measure: () => ({ width: 135.9, height: 28 }),
    viewport: { width: 520, height: 600 },
    dock: tinyDock,
    avoidLeft: [tinyZoom],
  });
  const aboveRect = AgentOn.onsiteEdgeDotRect(aboveDock[0], { width: 135.9, height: 28 }, true);
  assert.equal(AgentOn.edgeRectsOverlapArea(aboveRect, tinyDock), 0);
  assert.equal(AgentOn.edgeRectsOverlapArea(aboveRect, tinyZoom), 0);
  assert.ok(aboveRect.bottom <= tinyDock.top - 12, 'placed cleanly above dock');
  assert.ok(aboveRect.left >= 8 && aboveRect.right <= 520 - 8);
});

test('F1 #3 regression: W4 edge pills have 0px overlap with awakened regular .egd-edge-dot on all 4 sides, crowded lanes, and corners', () => {
  const viewport = { width: 1280, height: 720 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const zoom = { left: 15, top: 671, right: 190, bottom: 706, width: 175, height: 35 };

  // Reproduce F1 #3 exact top-edge collision: Conversation... pill overlapping memo #11 (22x11) and +5 (30.6x11)
  const topDots = [
    { key: 'view:memo-11', type: 'view', side: 'top', id: 'memo-11', x: 791, y: 70, text: '', label: '메모 #11' },
    { key: 'view:memo-1', type: 'view', side: 'top', id: 'memo-1', x: 821, y: 70, text: '', label: '메모 #1' },
    { key: 'more:top', type: 'more', side: 'top', id: 'memo-99', count: 5, x: 853, y: 70, text: '+5', label: '+5' },
  ];
  const topSizes = {
    'view:memo-11': { width: 22, height: 22 },
    'view:memo-1': { width: 135.9, height: 28 },
    'more:top': { width: 30.6, height: 22 },
  };
  const isTopOnsite = d => d.id === 'memo-1';
  const rawPill = AgentOn.onsiteEdgeDotRect(topDots[1], topSizes['view:memo-1'], true);
  assert.ok(AgentOn.edgeRectsOverlapArea(rawPill, AgentOn.onsiteEdgeDotRect(topDots[0], topSizes['view:memo-11'], false)) > 200, 'reproduces F1 #3 memo #11 overlap');
  assert.ok(AgentOn.edgeRectsOverlapArea(rawPill, AgentOn.onsiteEdgeDotRect(topDots[2], topSizes['more:top'], false)) > 300, 'reproduces F1 #3 +5 overlap');

  const fixedTop = AgentOn.layoutOnsiteEdgeDots(topDots, {
    isOnsite: isTopOnsite,
    measure: d => topSizes[d.key],
    viewport,
    safe,
    avoidTop: [rail],
  });
  const topRects = assertZeroPairwiseOverlap(fixedTop, d => topSizes[d.key], isTopOnsite, 'F1 #3 top');
  for (const r of topRects) {
    assert.equal(AgentOn.edgeRectsOverlapArea(r.rect, rail), 0, 'top dots clear of top rail');
    assert.ok(r.rect.left >= 8 && r.rect.right <= viewport.width - 8);
  }

  // All 4 sides simultaneously with mixed W4 pills, regular view dots, and +N dots + corner proximity
  const allSides = [
    // top (including near top-left corner)
    { key: 'view:top-ons', type: 'view', side: 'top', id: 'top-ons', x: 120, y: 70, text: '', label: 'top' },
    { key: 'view:top-reg', type: 'view', side: 'top', id: 'top-reg', x: 146, y: 70, text: '', label: 'top-r' },
    // left (including near top-left corner)
    { key: 'view:left-ons', type: 'view', side: 'left', id: 'left-ons', x: 96, y: 80, text: '', label: 'left' },
    { key: 'view:left-reg', type: 'view', side: 'left', id: 'left-reg', x: 96, y: 106, text: '', label: 'left-r' },
    { key: 'more:left', type: 'more', side: 'left', id: 'left-m', count: 3, x: 96, y: 132, text: '+3', label: '+3' },
    // right
    { key: 'view:right-ons', type: 'view', side: 'right', id: 'right-ons', x: 1262, y: 300, text: '', label: 'right' },
    { key: 'view:right-ons2', type: 'view', side: 'right', id: 'right-ons2', x: 1262, y: 326, text: '', label: 'right2' },
    { key: 'view:right-reg', type: 'view', side: 'right', id: 'right-reg', x: 1262, y: 352, text: '', label: 'right-r' },
    // bottom beside dock
    { key: 'view:bot-ons', type: 'view', side: 'bottom', id: 'bot-ons', x: 420, y: 685, text: '', label: 'bot' },
    { key: 'view:bot-reg', type: 'view', side: 'bottom', id: 'bot-reg', x: 446, y: 685, text: '', label: 'bot-r' },
    { key: 'more:bottom', type: 'more', side: 'bottom', id: 'bot-m', count: 4, x: 830, y: 685, text: '+4', label: '+4' },
  ];
  const onsiteSet = new Set(['top-ons', 'left-ons', 'right-ons', 'right-ons2', 'bot-ons']);
  const isMultiOnsite = d => d.type === 'view' && onsiteSet.has(d.id);
  const measureMulti = d => isMultiOnsite(d) ? { width: 136, height: 28 } : (d.type === 'more' ? { width: 31, height: 22 } : { width: 22, height: 22 });

  const fixedAll = AgentOn.layoutOnsiteEdgeDots(allSides, {
    isOnsite: isMultiOnsite,
    measure: measureMulti,
    viewport,
    safe,
    dock,
    avoidLeft: [zoom],
    avoidTop: [rail],
  });
  const allRects = assertZeroPairwiseOverlap(fixedAll, measureMulti, isMultiOnsite, 'all-4-sides');
  for (const r of allRects) {
    if (r.dot.side === 'bottom') {
      assert.equal(AgentOn.edgeRectsOverlapArea(r.rect, dock), 0, `${r.dot.key} 0px dock overlap`);
      assert.equal(AgentOn.edgeRectsOverlapArea(r.rect, zoom), 0, `${r.dot.key} 0px zoom overlap`);
    }
  }

  // Crowded narrow viewport: forces perpendicular non-colliding inner lane fallback with 0px overlap
  const crowdedTop = [
    { key: 'view:c1', type: 'view', side: 'top', id: 'c1', x: 100, y: 70, text: '', label: 'c1' },
    { key: 'view:c2', type: 'view', side: 'top', id: 'c2', x: 126, y: 70, text: '', label: 'c2' },
    { key: 'view:c3', type: 'view', side: 'top', id: 'c3', x: 152, y: 70, text: '', label: 'c3' },
    { key: 'view:c4', type: 'view', side: 'top', id: 'c4', x: 178, y: 70, text: '', label: 'c4' },
    { key: 'more:top', type: 'more', side: 'top', id: 'c5', count: 6, x: 204, y: 70, text: '+6', label: '+6' },
  ];
  const crowdedOnsite = d => d.id === 'c2' || d.id === 'c3';
  const crowdedMeasure = d => crowdedOnsite(d) ? { width: 136, height: 28 } : { width: 31, height: 22 };
  const fixedCrowded = AgentOn.layoutOnsiteEdgeDots(crowdedTop, {
    isOnsite: crowdedOnsite,
    measure: crowdedMeasure,
    viewport: { width: 360, height: 480 },
    safe: { left: 12, top: 64, right: 348, bottom: 440 },
    avoidTop: [{ left: 0, top: 0, right: 360, bottom: 52 }],
  });
  assertZeroPairwiseOverlap(fixedCrowded, crowdedMeasure, crowdedOnsite, 'crowded-top-lane-fallback');

  // Untouched side: a side with zero W4 pills keeps its exact input coordinates
  const untouched = [
    { key: 'view:u1', type: 'view', side: 'left', id: 'u1', x: 96, y: 200, text: '', label: 'u1' },
    { key: 'view:b1', type: 'view', side: 'bottom', id: 'b1', x: 420, y: 685, text: '', label: 'b1' },
  ];
  const resUntouched = AgentOn.layoutOnsiteEdgeDots(untouched, {
    isOnsite: d => d.id === 'b1',
    measure: d => d.id === 'b1' ? { width: 136, height: 28 } : { width: 22, height: 22 },
    viewport,
    safe,
    dock,
  });
  assert.equal(resUntouched[0], untouched[0], 'side without W4 pills is returned untouched');
});

test('F1 #5 regression: clicking W4 edge pill keeps working/interrupted/failed trace active and only clears done completion trace', () => {
  const h = createHarness(true);
  const memoCard = fakeNode('egd-memo-card-1', 'card');
  const chatCard = fakeNode('egd-chat-card-1', 'card');
  const fileCard = fakeNode('egd-file-card-1', 'card');

  // 1. Working card: clicking its edge pill must NOT clear edge trace
  const workFact = AgentOn.onsiteCardFact('memo', {
    state: 'working',
    name: 'Conversation...',
    agentKey: 'conv-1',
    statusText: '메모 답 정리 중',
  });
  assert.equal(h.ctrl.sync(memoCard, workFact), true);
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1')?.state, 'working');
  assert.equal(h.ctrl.handleEdgeDotClick(memoCard), false, 'working state click must not dismiss edge trace');
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1')?.state, 'working', 'edge trace stays active after panning to card and panning back out');
  assert.ok(h.ctrl.activeEdgeIds().includes('egd-memo-card-1'));
  assert.equal(memoCard.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working');

  // 2. Interrupted / failed cards: clicking their edge pill must also preserve active trace
  assert.equal(h.ctrl.sync(chatCard, AgentOn.onsiteCardFact('chat', { state: 'interrupted', name: 'Antigravity', agentKey: 'ag' })), true);
  assert.equal(h.ctrl.handleEdgeDotClick(chatCard), false, 'interrupted click keeps edge trace');
  assert.equal(h.ctrl.edgeInfo('egd-chat-card-1')?.state, 'interrupted');

  assert.equal(h.ctrl.sync(fileCard, AgentOn.onsiteCardFact('file', { state: 'failed', name: 'Codex', agentKey: 'cx' })), true);
  assert.equal(h.ctrl.handleEdgeDotClick(fileCard), false, 'failed click keeps edge trace');
  assert.equal(h.ctrl.edgeInfo('egd-file-card-1')?.state, 'failed');

  // 3. Done card: clicking its edge pill clears the completion trace and pulses arrival WITHOUT re-creating the edge trace
  assert.equal(h.ctrl.sync(memoCard, null), true);
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1')?.state, 'done');
  assert.equal(h.ctrl.handleEdgeDotClick(memoCard), true, 'done completion trace is dismissed on click');
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1'), null, 'done edge trace stays cleared after arrival pulse');
  assert.ok(!h.ctrl.activeEdgeIds().includes('egd-memo-card-1'));
  assert.equal(memoCard.children[0].getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'done', 'arrival pulse shown on card');
  h.pass(AgentOn.AGENT_ONSITE_DONE_MS);
  assert.equal(memoCard.children.length, 0);
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1'), null);

  // 4. Subsequent working turn on the same card emits a fresh edge trace normally
  assert.equal(h.ctrl.sync(memoCard, workFact), true);
  assert.equal(h.ctrl.edgeInfo('egd-memo-card-1')?.state, 'working');
});

test('DOM refinement flow: decorate + measure + refine updates node styles to 0px dock and regular-dot overlap', () => {
  const viewport = { width: 1280, height: 720 };
  const dock = { left: 468, top: 662, right: 812, bottom: 708, width: 344, height: 46 };
  const rail = { left: 0, top: 0, right: 1280, bottom: 52, width: 1280, height: 52 };
  const safe = { left: 90, top: 64, right: 1268, bottom: 650 };

  const rawDots = [
    { key: 'view:bot-ag', type: 'view', side: 'bottom', id: 'bot-ag', x: 420, y: 685, text: '', label: '아래' },
    { key: 'view:top-m11', type: 'view', side: 'top', id: 'top-m11', x: 791, y: 70, text: '', label: '메모 #11' },
    { key: 'view:top-conv', type: 'view', side: 'top', id: 'top-conv', x: 821, y: 70, text: '', label: '메모 #1' },
    { key: 'more:top', type: 'more', side: 'top', id: 'top-m99', count: 5, x: 853, y: 70, text: '+5', label: '+5' },
  ];
  const onsiteIds = new Set(['bot-ag', 'top-conv']);
  const isOnsite = d => d.type === 'view' && onsiteIds.has(d.id);
  const measuredDims = {
    'view:bot-ag': { width: 112.23, height: 28 },
    'view:top-m11': { width: 22, height: 22 },
    'view:top-conv': { width: 135.9, height: 28 },
    'more:top': { width: 30.6, height: 22 },
  };

  // Pass 1: pre-decoration (unmeasured -> conservative 144px fallback)
  const pass1 = AgentOn.layoutOnsiteEdgeDots(rawDots, { isOnsite, measure: null, viewport, safe, dock, avoidTop: [rail] });
  const nodes = new Map();
  for (const dot of pass1) {
    const n = fakeNode(dot.key, 'button');
    n.style.left = `${Math.round(dot.x)}px`;
    n.style.top = `${Math.round(dot.y)}px`;
    n.getBoundingClientRect = () => measuredDims[dot.key];
    nodes.set(dot.key, n);
  }

  // Pass 2: post-decoration refinement using actual DOM node getBoundingClientRect()
  const pass2 = AgentOn.layoutOnsiteEdgeDots(rawDots, {
    isOnsite,
    measure: d => nodes.get(d.key)?.getBoundingClientRect() || null,
    viewport,
    safe,
    dock,
    avoidTop: [rail],
  });
  for (const dot of pass2) {
    const n = nodes.get(dot.key);
    n.style.left = `${Math.round(dot.x)}px`;
    n.style.top = `${Math.round(dot.y)}px`;
  }

  // Verify final DOM style positions have 0px overlap with dock and pairwise 0px overlap
  const finalDots = pass2.map(dot => ({
    ...dot,
    x: Number.parseInt(nodes.get(dot.key).style.left, 10),
    y: Number.parseInt(nodes.get(dot.key).style.top, 10),
  }));
  const rects = assertZeroPairwiseOverlap(finalDots, d => measuredDims[d.key], isOnsite, 'DOM-refined');
  const botRect = rects.find(r => r.dot.key === 'view:bot-ag').rect;
  assert.equal(AgentOn.edgeRectsOverlapArea(botRect, dock), 0);
  // Measured width (112.23px -> half 57px + 12px = 69px -> x=399) sits closer than unmeasured 144px fallback (x=384)
  assert.ok(finalDots[0].x > pass1[0].x, 'refined layout uses actual measured pill width instead of over-padded fallback');
});

// ---- C. Static guards ----

test('static guards: BRIDGE_COMPOSITION, bridge capability, single copy constant, CSS tokens, no prohibited patterns', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const agentOnSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskAgentOn.sys.mjs'), 'utf8');
  const attentionSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  assert.match(checkSrc, /'EGDESK_AGENT_ONSITE_PRESENCE'/);
  assert.match(bridgeSrc, /isDefaultOnFlag\(process\.env\.EGDESK_AGENT_ONSITE_PRESENCE\) \? \{ agentOnsitePresence: true \} : \{\}/);

  // Single copy constant in EGDeskAgentOn.sys.mjs; no Korean outside AGENT_ONSITE_TEXT
  const agentBlock = agentOnSrc.match(/\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/)?.[0];
  assert.ok(agentBlock, 'EGDESK_AGENT_ONSITE_PRESENCE block in EGDeskAgentOn.sys.mjs');
  assert.equal((agentBlock.match(/AGENT_ONSITE_TEXT = Object\.freeze/g) || []).length, 1);
  const agentWithoutTextConst = agentBlock
    .replace(/export const AGENT_ONSITE_TEXT = Object\.freeze\(\{[\s\S]*?\}\);/, '')
    .split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(agentWithoutTextConst, /[가-힣]/, 'all new W4 copy must live in AGENT_ONSITE_TEXT');

  // Zero Korean in new W4 JS block in eg-desk-surface.uc.js; reads virtual look via designVirtualWatch?.isOn?.()
  const surfaceBlock = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/)?.[0];
  assert.ok(surfaceBlock, 'ONSITEPRESENCE JS block in eg-desk-surface.uc.js');
  const surfaceCodeOnly = surfaceBlock.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(surfaceCodeOnly, /[가-힣]/, 'surface W4 block must not hardcode Korean');
  assert.match(surfaceBlock, /designVirtualWatch\?\.isOn\?\.\(\) === true/);
  assert.match(surfaceBlock, /AgentOn\.layoutOnsiteEdgeDots\(/, 'surface routes W4 edge layout through layoutOnsiteEdgeDots');
  assert.match(surfaceBlock, /function agentOnsiteRefineEdgeDotLayout\(/, 'post-decoration measurement refinement present');
  assert.match(surfaceBlock, /handleEdgeDotClick\(card\)/, 'edge dot click delegates done-only clearing to handleEdgeDotClick');
  assert.doesNotMatch(surfaceBlock, /clearEdgeTrace\(card\.id\)/, 'edge dot click must not unconditionally clear active working traces');

  // CSS flag block checks: no color literals, no opacity literals, no backdrop-filter, no primary in agent slots, M2 + reduced-motion present
  const cssBlock = cssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//)?.[0];
  assert.ok(cssBlock, 'EGDESK_AGENT_ONSITE_PRESENCE CSS block must exist');
  const cssNoComments = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(cssNoComments, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/, 'no color literals');
  assert.doesNotMatch(cssNoComments, /\bopacity\s*:\s*(?:0?\.\d+|\d+(?:\.\d+)?)\b/, 'no opacity literals');
  assert.doesNotMatch(cssNoComments, /backdrop-filter/, 'no glass/blur on content');
  assert.doesNotMatch(cssNoComments, /cubic-bezier\([^)]*-\d|cubic-bezier\([^)]*1\.[1-9]/, 'no overshoot/bounce easing');
  assert.doesNotMatch(cssNoComments, /--egdv-/, 'no virtual-look private token references');
  assert.doesNotMatch(cssNoComments, /--egd-onsite-slot-\d:\s*[^;]*--egd-primary/, 'agent color slots must not use --egd-primary');
  assert.match(cssNoComments, /\[data-egd-task-working\]/, 'M2 duplicate browser working border override');
  assert.match(cssNoComments, /\.egd-card-progress::before/, 'M2 duplicate browser progress bar suppression');
  assert.match(cssNoComments, /prefers-reduced-motion:\s*reduce/);
  assert.match(cssNoComments, /data-egd-motion="reduce"/);

  // Hygiene: no em-dash or home path in any new W4 block
  const attentionBlock = attentionSrc.match(/\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/)?.[0];
  assert.ok(attentionBlock);
  for (const text of [agentBlock, attentionBlock, surfaceBlock, cssBlock]) {
    assert.doesNotMatch(text, /\u2014|\/Users\//);
  }
});

// ---- D. Off-path byte-identity proof via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT) ----

function gitShow(ref, rel) {
  assert.match(ref, /^[0-9a-f]{8,40}$/, `ref must be a fixed commit hash, got ${ref}`);
  return execGitSyncCached(['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'],
  }).replace(/\r\n/g, '\n');
}

function materialize(ref, dir, files) {
  for (const rel of files) {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, gitShow(ref, rel), 'utf8');
  }
}

test('off-path byte-identity (git show B vs pinned implementation commit): flag-off outputs and all unflagged file contents match B byte-for-byte', async (t) => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
    gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
  } catch {
    return t.skip(`pinned commits ${BASE_COMMIT} / ${CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Structural byte-identity outside EGDESK_AGENT_ONSITE_PRESENCE blocks
  const stripCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css')
    .replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/\n[\s\S]*?\n\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//, '');
  assert.equal(stripCss, gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css'));

  const stripAgentOn = gitShow(CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')
    .replace(/\n\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '');
  assert.equal(stripAgentOn, gitShow(BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs'));

  const stripAttention = gitShow(CANDIDATE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs')
    .replace("if (status === 'completed') return context.onsitePresence === true ? null : 'finished'; // EGDESK_AGENT_ONSITE_PRESENCE (default off)", "if (status === 'completed') return 'finished';")
    .replace(/\n\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '');
  assert.equal(stripAttention, gitShow(BASE_COMMIT, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs'));

  const stripSurface = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '')
    .replace(
      "    const onsiteOn = typeof agentOnsitePresenceOn === 'function' && agentOnsitePresenceOn(); // EGDESK_AGENT_ONSITE_PRESENCE (default off)\n    const next = SurfaceAttention.noteChatEvent(attentionModel, event, {\n      chatVisible: chatVisibleForAttention(), agentName: attentionAgentNameFor(run),\n      ...(onsiteOn ? { onsitePresence: true } : {}) }); // EGDESK_AGENT_ONSITE_PRESENCE (default off)\n    if (typeof agentOnsiteChatEvent === 'function') agentOnsiteChatEvent(event, run); // EGDESK_AGENT_ONSITE_PRESENCE (default off)",
      "    const next = SurfaceAttention.noteChatEvent(attentionModel, event, {\n      chatVisible: chatVisibleForAttention(), agentName: attentionAgentNameFor(run) });",
    )
    .replace(
      "            if (card?.isConnected && card.classList.contains('egd-canvas-card')) {\n              if (typeof agentOnsiteOnEdgeDotClick === 'function') agentOnsiteOnEdgeDotClick(card); // EGDESK_AGENT_ONSITE_PRESENCE (default off)\n              moveCameraToMinimapNode(card);\n            }",
      "            if (card?.isConnected && card.classList.contains('egd-canvas-card')) moveCameraToMinimapNode(card);",
    )
    .replace(
      "        const onsiteEdge = typeof agentOnsiteDecorateEdgeDot === 'function' && agentOnsiteDecorateEdgeDot(node, dot); // EGDESK_AGENT_ONSITE_PRESENCE (default off)\n        if (!onsiteEdge && node.textContent !== dot.text) node.textContent = dot.text;\n        if (!onsiteEdge && node.title !== dot.label) {",
      "        if (node.textContent !== dot.text) node.textContent = dot.text;\n        if (node.title !== dot.label) {",
    )
    .replace(/\n[^\n]*\/\/ EGDESK_AGENT_ONSITE_PRESENCE \(default off\)[^\n]*/g, '');
  assert.equal(stripSurface, gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js'));

  const stripBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs')
    .replace(/\n +\/\/ W4 \(EGDESK_AGENT_ONSITE_PRESENCE[^\n]*\n +\.\.\.\(process\.env\.EGDESK_AGENT_ONSITE_PRESENCE === 'on' \? \{ agentOnsitePresence: true \} : \{\}\),/, '');
  assert.equal(stripBridge, gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs'));

  const stripCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs')
    .replace(/\n +'EGDESK_AGENT_ONSITE_PRESENCE',[^\n]*/, '');
  assert.equal(stripCheck, gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs'));

  // 2. Runtime off-path byte-identity: attention + legacy agentOn outputs match B byte-for-byte
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w4-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskAgentOn.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceAttention.mjs',
  ];
  materialize(BASE_COMMIT, baseDir, needed);
  materialize(CANDIDATE_COMMIT, candDir, needed);

  const runOff = async (sideDir) => {
    const modA = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskAgentOn.sys.mjs')));
    const modAtt = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs')));
    let m = modAtt.emptyAttention();
    const events = [
      [ev('run.completed', 'r1'), { chatVisible: false, agentName: 'Codex' }],
      [ev('approval.required', 'r2'), { chatVisible: false, agentName: '민지' }],
      [ev('userInput.required', 'r3'), { chatVisible: true, agentName: '하늘' }],
      [ev('run.completed', 'r4', { status: 'failed' }), { chatVisible: false, agentName: 'Codex' }],
      [ev('approval.resolved', 'r2'), { chatVisible: false }],
    ];
    const trace = [];
    for (const [e, ctx] of events) {
      m = modAtt.noteChatEvent(m, e, ctx);
      trace.push(modAtt.attentionNotice(m));
    }
    const card = fakeNode('b1');
    const fx = modA.createAgentOn({
      isOn: () => true,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: spec => { const el = fakeNode('', 'mark'); el.classes.add(modA.AGENTON_CLASS); el.spec = spec; return el; },
    });
    const synced = fx.sync(card, modA.browserFact({ mode: 'operating' }, { shown: true, name: 'Codex', avatar: null }));
    return JSON.stringify({ trace, synced, markAttrs: [...(card.children[0]?.attrs || [])] });
  };

  assert.equal(await runOff(candDir), await runOff(baseDir));
});

test('F2B off-path byte-identity (git show B efdb2475 vs pinned fix commit): flag-off outputs and all unflagged file contents match B byte-for-byte', async (t) => {
  if (/^0+$/.test(F2B_CANDIDATE_COMMIT)) return t.skip('F2B_CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(F2B_BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
    gitShow(F2B_CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs');
  } catch {
    return t.skip(`pinned commits ${F2B_BASE_COMMIT} / ${F2B_CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Untouched files remain byte-for-byte identical to B
  for (const rel of [
    'overlay/CSS/eg-desk-surface.uc.css',
    'overlay/resources/surface/EGDeskSurfaceAttention.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    assert.equal(gitShow(F2B_CANDIDATE_COMMIT, rel), gitShow(F2B_BASE_COMMIT, rel), `${rel} unchanged vs B`);
  }

  // 2. Modified files are byte-for-byte identical to B outside EGDESK_AGENT_ONSITE_PRESENCE flag blocks & guarded hooks
  const stripAgentOn = text => text.replace(/\n\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-BEGIN[\s\S]*?\n\/\/ EGDESK_AGENT_ONSITE_PRESENCE-END/, '');
  assert.equal(
    stripAgentOn(gitShow(F2B_CANDIDATE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
    stripAgentOn(gitShow(F2B_BASE_COMMIT, 'overlay/resources/EGDeskAgentOn.sys.mjs')),
  );

  const stripSurface = text => text
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_AGENT_ONSITE_PRESENCE \(default off\)[^\n]*/g, '');
  assert.equal(
    stripSurface(gitShow(F2B_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
    stripSurface(gitShow(F2B_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js')),
  );

  // 3. Runtime off-path byte-identity: flag OFF behavior matches B efdb2475 byte-for-byte
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-w4-f2b-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baseDir = path.join(dir, 'base');
  const candDir = path.join(dir, 'cand');
  const needed = [
    'overlay/resources/EGDeskAgentOn.sys.mjs',
    'overlay/resources/surface/EGDeskSurfaceAttention.mjs',
  ];
  materialize(F2B_BASE_COMMIT, baseDir, needed);
  materialize(F2B_CANDIDATE_COMMIT, candDir, needed);

  const runOff = async (sideDir) => {
    const modA = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/EGDeskAgentOn.sys.mjs')));
    const modAtt = await import(pathToFileURL(path.join(sideDir, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs')));
    let m = modAtt.emptyAttention();
    const trace = [];
    for (const [e, ctx] of [
      [ev('run.completed', 'r1'), { chatVisible: false, agentName: 'Antigravity' }],
      [ev('approval.required', 'r2'), { chatVisible: false, agentName: 'Codex' }],
      [ev('approval.resolved', 'r2'), { chatVisible: false }],
    ]) {
      m = modAtt.noteChatEvent(m, e, ctx);
      trace.push(modAtt.attentionNotice(m));
    }
    const card = fakeNode('egd-memo-card-1');
    const offCtrl = modA.createOnsitePresence({
      isOn: () => false,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: () => fakeNode('', 'mark'),
    });
    const offSync = offCtrl.sync(card, modA.onsiteCardFact('memo', { state: 'working', name: 'Antigravity' }));
    const offLegacy = modA.createAgentOn({
      isOn: () => true,
      setTimer: () => 1,
      clearTimer: () => {},
      face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
      make: spec => { const el = fakeNode('', 'mark'); el.classes.add(modA.AGENTON_CLASS); el.spec = spec; return el; },
    });
    const legacyCard = fakeNode('egd-browser-card-1');
    const legacySynced = offLegacy.sync(legacyCard, modA.browserFact({ mode: 'operating' }, { shown: true, name: 'Codex', avatar: null }));
    return JSON.stringify({
      trace,
      offSync,
      offWrites: card.writes,
      offActive: offCtrl.activeEdgeIds(),
      legacySynced,
      legacyAttrs: [...(legacyCard.children[0]?.attrs || [])],
    });
  };

  assert.equal(await runOff(candDir), await runOff(baseDir));
});

test('C3 regression: W4 border selectors beat designVirtual V9-STATESHAPE specificity and legacy agentOn skips mount when onsite presence is on', () => {
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  const cssBlock = cssSrc.match(/\/\* EGD-FLAG-BEGIN EGDESK_AGENT_ONSITE_PRESENCE \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE \*\//)?.[0];
  assert.ok(cssBlock, 'W4 CSS flag block exists');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  assert.ok(cssSrc.indexOf('/* EGD-FLAG-END EGDESK_AGENT_ONSITE_PRESENCE */') < lookBegin, 'W4 CSS stays before EGD-DESIGN-VIRTUAL-BEGIN');

  for (const stateName of ['working', 'done', 'interrupted', 'failed']) {
    const selRe = new RegExp(`:root\\.egd-agent-onsite-presence #egd-canvas-layer \\.egd-canvas-card:has\\(> \\.egd-agent-onsite\\[data-egd-onsite-state="${stateName}"\\]\\):not\\([^)]+\\)`);
    assert.match(cssBlock, selRe, `W4 ${stateName} border selector must include #egd-canvas-layer for (1, 6, 0) specificity`);
  }

  // Legacy agentOn section skips mounting when agentOnsitePresenceOn() is true, and drops existing legacy mark when toggled on.
  const agentOnSection = surfaceSrc.match(/\/\/ EGD-DESIGN-V9-AGENTON-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-AGENTON-JS-END/)?.[0];
  assert.ok(agentOnSection, 'V9-AGENTON JS section exists');
  assert.match(agentOnSection, /designVirtualWatch\?\.isOn\?\.\(\) === true && !\(typeof agentOnsitePresenceOn === 'function' && agentOnsitePresenceOn\(\)\)/);
  assert.match(agentOnSection, /function agentOnBrowser\([^)]*\) \{\s*if \(typeof agentOnsitePresenceOn === 'function' && agentOnsitePresenceOn\(\)\)/);
  assert.match(agentOnSection, /function agentOnFile\([^)]*\) \{\s*if \(typeof agentOnsitePresenceOn === 'function' && agentOnsitePresenceOn\(\)\)/);

  // Runtime check on createAgentOn: when isOn transitions to false (because onsite presence turned on),
  // existing legacy .egd-agent-on mark is immediately removed rather than left in DOM for V9-STATESHAPE :has().
  let onsiteOn = false;
  const legacyCard = fakeNode('egd-browser-card-c3', 'card');
  const legacyCtrl = AgentOn.createAgentOn({
    isOn: () => !onsiteOn,
    setTimer: () => 1,
    clearTimer: () => {},
    face: (_a, name) => ({ text: name.slice(0, 1), photo: null, toneClass: '' }),
    make: spec => { const n = fakeNode('', 'mark'); n.classes.add(AgentOn.AGENTON_CLASS); n.spec = spec; return n; },
  });
  const fact = AgentOn.browserFact({ mode: 'operating' }, { shown: true, name: 'Codex', avatar: null });
  assert.equal(legacyCtrl.sync(legacyCard, fact), true);
  assert.equal(legacyCard.children.length, 1);

  onsiteOn = true;
  assert.equal(legacyCtrl.sync(legacyCard, null), false);
  assert.equal(legacyCard.children.length, 0, 'legacy .egd-agent-on mark removed when onsite presence is active');
  assert.equal(legacyCtrl.sync(legacyCard, fact), false, 'legacy .egd-agent-on mark is not re-mounted while onsite presence is active');
  assert.equal(legacyCard.children.length, 0);
});

function compileOnsiteSurfaceHarness(source, { initialLookOn = true } = {}) {
  const block = source.match(/\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/)?.[0];
  assert.ok(block, 'W4 JS block exists');
  const dvFnStart = source.indexOf('  function bridgeDesignVirtualField(bridgeState) {');
  assert.ok(dvFnStart > 0, 'bridgeDesignVirtualField exists');
  const dvFnEnd = source.indexOf('\n  }\n', dvFnStart);
  const dvFn = source.slice(dvFnStart, dvFnEnd + 4);

  let lookOn = initialLookOn;
  let t = 0;
  let nextTimer = 1;
  const timers = new Map();
  const rootClasses = new Set();
  if (lookOn) rootClasses.add('egd-design-virtual');
  const rootWrites = [];
  const moObservers = [];

  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.active = false; }
    observe() { this.active = true; moObservers.push(this); }
    disconnect() { this.active = false; }
  }
  const notifyRootClassMutation = () => {
    for (const obs of [...moObservers]) if (obs.active) obs.cb();
  };

  const makeEl = (tag, props = {}, ...children) => {
    const node = fakeNode(props?.id || '', tag);
    node.isConnected = true;
    node.hidden = false;
    node.dataset = { ...(props?.data || {}) };
    if (props?.class) for (const c of String(props.class).split(/\s+/).filter(Boolean)) node.classes.add(c);
    for (const [k, v] of Object.entries(props || {})) {
      if (['id', 'class', 'data'].includes(k) || v == null) continue;
      node.attrs.set(k, String(v));
    }
    node.replaceChildren = (...next) => {
      node.children = [];
      for (const ch of next.flat()) {
        if (ch == null) continue;
        if (typeof ch === 'object') ch.parent = node;
        node.children.push(ch);
      }
    };
    node.querySelector = sel => {
      const m = /^:scope\s*>\s*\.([^\s]+)$/.exec(sel);
      if (m) return node.children.find(c => c?.classList?.contains?.(m[1])) || null;
      return null;
    };
    for (const ch of children.flat()) {
      if (ch == null) continue;
      if (typeof ch === 'object') ch.parent = node;
      node.children.push(ch);
    }
    return node;
  };

  const cards = [];
  const byId = new Map();
  const registerCard = (id, kindClass, extra = {}) => {
    const card = makeEl('div', { id, class: `egd-canvas-card ${kindClass}`, data: extra.data || {} });
    if (extra.hidden) card.hidden = true;
    cards.push(card);
    byId.set(id, card);
    return card;
  };

  const documentObj = {
    documentElement: {
      classList: {
        contains: c => rootClasses.has(c),
        add: c => { rootWrites.push(`add:${c}`); rootClasses.add(c); notifyRootClassMutation(); },
        remove: c => { rootWrites.push(`rem:${c}`); rootClasses.delete(c); notifyRootClassMutation(); },
      },
    },
    getElementById: id => byId.get(id) || null,
    querySelectorAll: sel => {
      if (sel === '.egd-terminal-card') return cards.filter(c => c.classList.contains('egd-terminal-card'));
      if (sel === '.egd-canvas-card') return [...cards];
      return [];
    },
  };
  let edgeRefreshes = 0;
  let noticeRenders = 0;
  const state = {
    activeEntityId: null,
    boards: { projections: {} },
    codex: {
      connected: true,
      activeThreadId: 't1',
      chatCardEntityId: null,
      threads: [
        { id: 't1', title: 'Thread 1' },
        { id: 't2', title: 'Thread 2' },
      ],
      chatProtocol: { runs: {} },
    },
    refreshCanvasEdgeDots: () => { edgeRefreshes += 1; },
  };
  const designVirtualWatch = {
    isOn: () => lookOn,
    setCapability: v => {
      if (v === false) { lookOn = false; documentObj.documentElement.classList.remove('egd-design-virtual'); }
      else if (v === true) { lookOn = true; documentObj.documentElement.classList.add('egd-design-virtual'); }
      return lookOn;
    },
  };
  const windowObj = {
    MutationObserver: FakeMutationObserver,
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: t + ms, ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
  };
  let attentionModel = Attention.noteChatEvent(
    Attention.emptyAttention(),
    ev('run.completed', 'pre-done'),
    { chatVisible: false, agentName: 'Codex' },
  );
  const api = compileFunction(
    `let attentionModel = initAttention;
    ${dvFn}
    ${block}
    return {
      bridgeDesignVirtualField,
      bridgeAgentOnsitePresenceField,
      syncAgentOnsitePresenceActive: typeof syncAgentOnsitePresenceActive === 'function' ? syncAgentOnsitePresenceActive : null,
      agentOnsitePresenceOn,
      agentOnsiteChatCardForRun,
      agentOnsiteTerminalCardsForRun,
      agentOnsiteChatEvent,
      agentOnsiteHandleDisconnect,
      agentOnsiteController,
      getAttentionModel: () => attentionModel,
    };`,
    [
      'AgentOn', 'SurfaceAttention', 'state', 'document', 'window', 'el', 'designVirtualWatch',
      'codexMessageAvatarFace', 'attentionAgentNameFor', 'getCodexThreadById', 'codexThreadAgentProfile',
      'browserToolCardPermission', 'BrowserStepsView', 'codexAgentProfile', 'renderAttentionNotice',
      'syncAllDeskWindowBoardMetadata', 'initAttention',
    ],
  )(
    AgentOn,
    Attention,
    state,
    documentObj,
    windowObj,
    makeEl,
    designVirtualWatch,
    (_a, name) => ({ text: String(name || 'A').slice(0, 1), photo: null, toneClass: '' }),
    run => run?.authorName || 'Codex',
    (codex, id) => (codex?.threads || []).find(item => item.id === id) || null,
    () => null,
    () => 'operate',
    { normalizeBrowserStep: () => null, browserStepLine: () => null },
    () => null,
    () => { noticeRenders += 1; },
    () => {},
    attentionModel,
  );
  const pass = ms => {
    t += ms;
    for (const [id, entry] of [...timers]) {
      if (entry.at <= t) {
        timers.delete(id);
        entry.fn();
      }
    }
  };
  const setLookViaPref = next => {
    lookOn = next;
    if (next) documentObj.documentElement.classList.add('egd-design-virtual');
    else documentObj.documentElement.classList.remove('egd-design-virtual');
  };
  return {
    api, state, documentObj, rootClasses, rootWrites, registerCard, pass, setLookViaPref, moObservers,
    edgeRefreshes: () => edgeRefreshes,
    noticeRenders: () => noticeRenders,
  };
}

test('H10 regression (W4 + bridge ordering): bridgeDesignVirtualField precedes W4/W5/W6/S11 at both update sites, gates W4 root class/toast filtering, and resyncs on designVirtualWatch change', () => {
  const jsSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');

  // 1. Static ordering check at both bridge state update sites
  const dvMatches = [...jsSrc.matchAll(/\.\.\.bridgeDesignVirtualField\(bridgeState\),/g)];
  assert.equal(dvMatches.length, 2, 'exactly 2 bridge state update sites call bridgeDesignVirtualField');
  for (const name of [
    'bridgeAgentOnsitePresenceField',
    'bridgeAmbientDeskChromeField',
    'bridgeZoomContentLandmarksField',
    'bridgeProgressiveDisclosureField',
  ]) {
    const matches = [...jsSrc.matchAll(new RegExp(`\\? ${name}\\(bridgeState\\)`, 'g'))];
    assert.equal(matches.length, 2, `${name} called at both update sites`);
    for (let i = 0; i < 2; i += 1) {
      assert.ok(dvMatches[i].index < matches[i].index, `site ${i + 1}: bridgeDesignVirtualField runs before ${name}`);
    }
  }

  // 2. Runtime: designVirtual starts ON (default), bridge reports { designVirtual: false, agentOnsitePresence: true }
  const h = compileOnsiteSurfaceHarness(jsSrc, { initialLookOn: true });
  const bridgeStateOffLook = { capabilities: { designVirtual: false, agentOnsitePresence: true } };
  h.api.bridgeDesignVirtualField(bridgeStateOffLook);
  const w4Field = h.api.bridgeAgentOnsitePresenceField(bridgeStateOffLook);
  Object.assign(h.state.codex, w4Field);

  assert.equal(h.api.agentOnsitePresenceOn(), false, 'W4 stays inactive when designVirtual is false');
  assert.equal(h.rootClasses.has(AgentOn.AGENT_ONSITE_ROOT_CLASS), false, 'W4 root class is NOT added while designVirtual is off');
  assert.equal(h.state.agentOnsitePresence, undefined, 'state.agentOnsitePresence is NOT installed while designVirtual is off');
  assert.equal(Attention.attentionNotice(h.api.getAttentionModel())?.reason, 'finished', 'completion toast is NOT silently swallowed while designVirtual is off');

  // 3. Flipping designVirtual ON at runtime activates W4 and filters lingering finished toast
  h.setLookViaPref(true);
  assert.equal(h.api.agentOnsitePresenceOn(), true);
  assert.equal(h.rootClasses.has(AgentOn.AGENT_ONSITE_ROOT_CLASS), true);
  assert.ok(h.state.agentOnsitePresence, 'state.agentOnsitePresence installed on look-on transition');
  assert.equal(Attention.attentionNotice(h.api.getAttentionModel()), null, 'lingering finished toast filtered once W4 is active');

  // 4. Flipping designVirtual OFF at runtime tears down W4 root class, marks, and state handle
  h.setLookViaPref(false);
  assert.equal(h.api.agentOnsitePresenceOn(), false);
  assert.equal(h.rootClasses.has(AgentOn.AGENT_ONSITE_ROOT_CLASS), false);
  assert.equal(h.state.agentOnsitePresence, undefined);

  // 5. Turning capability off disconnects look observer cleanly
  h.api.bridgeAgentOnsitePresenceField({ capabilities: {} });
  assert.equal(h.moObservers.every(o => !o.active), true, 'look observer disconnected when capability turns off');
});

test('H12 regression (W4 thread switch & terminal binding): Chat working badge and edge trace clear after switching threads, and Terminal cards match and clear cleanly', () => {
  const jsSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const h = compileOnsiteSurfaceHarness(jsSrc, { initialLookOn: true });
  const chatCard = h.registerCard('egd-chat-card-1', 'egd-chat-card', { data: { projectionId: 'proj-1' } });
  const termCard = h.registerCard('egd-terminal-card-1', 'egd-terminal-card', { data: { projectionId: 'proj-1' } });
  const otherTerm = h.registerCard('egd-terminal-card-2', 'egd-terminal-card', { data: { projectionId: 'proj-2' } });
  h.state.boards.projections['proj-1'] = { id: 'proj-1', boardId: 'board-1' };
  h.state.boards.projections['proj-2'] = { id: 'proj-2', boardId: 'board-2' };
  h.state.codex.chatCardEntityId = chatCard.id;
  h.state.codex.activeThreadId = 't1';

  const onBridge = { capabilities: { designVirtual: true, agentOnsitePresence: true } };
  h.api.bridgeDesignVirtualField(onBridge);
  Object.assign(h.state.codex, h.api.bridgeAgentOnsitePresenceField(onBridge));

  // 1. Run r1 starts on Thread 1 with a commandExecution activity
  const run1 = {
    runId: 'r1',
    localThreadId: 't1',
    status: 'running',
    authorName: 'Codex',
    activities: [{ kind: 'commandExecution', status: 'inProgress', title: 'npm test' }],
  };
  h.state.codex.chatProtocol.runs.r1 = run1;
  h.api.agentOnsiteChatEvent(ev('run.started', 'r1'), run1);

  assert.equal(chatCard._agentOnsiteRunId, 'r1', 'Chat card records _agentOnsiteRunId when working');
  assert.equal(termCard._agentOnsiteRunId, 'r1', 'Same-board Terminal card matches and records _agentOnsiteRunId');
  assert.equal(otherTerm._agentOnsiteRunId, undefined, 'Unrelated-board Terminal card is not falsely bound');
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working');
  assert.equal(termCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working');
  assert.equal(h.api.agentOnsiteController().edgeInfo(chatCard.id)?.state, 'working');
  assert.equal(h.api.agentOnsiteController().edgeInfo(termCard.id)?.state, 'working');

  // 2. User switches to Thread 2 while r1 is still running
  h.state.codex.activeThreadId = 't2';
  assert.equal(h.api.agentOnsiteChatCardForRun(run1, 'r1'), chatCard, 'agentOnsiteChatCardForRun still resolves bound Chat card after thread switch');

  // 3. Run r1 completes (even with empty activities on completion payload): both Chat and Terminal transition out of working and clear!
  const doneRun1 = { runId: 'r1', localThreadId: 't1', status: 'completed', authorName: 'Codex', activities: [] };
  h.api.agentOnsiteChatEvent(ev('run.completed', 'r1', { status: 'completed' }), doneRun1);
  assert.equal(chatCard._agentOnsiteRunId, undefined, 'Chat card unbinds _agentOnsiteRunId after completion');
  assert.equal(termCard._agentOnsiteRunId, undefined, 'Terminal card unbinds _agentOnsiteRunId after completion');
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'done');
  assert.equal(termCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'done');

  h.pass(AgentOn.AGENT_ONSITE_EDGE_MS + 100);
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS)), undefined, 'Chat working badge fully cleared after done TTL');
  assert.equal(termCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS)), undefined, 'Terminal working badge fully cleared after done TTL');
  assert.equal(h.api.agentOnsiteController().edgeInfo(chatCard.id), null, 'Chat edge trace cleared');
  assert.equal(h.api.agentOnsiteController().edgeInfo(termCard.id), null, 'Terminal edge trace cleared');

  // 4. Thread switch + failed run (even when run was already pruned from chatProtocol.runs): clears working without sticking
  h.state.codex.activeThreadId = 't1';
  const run2 = { runId: 'r2', localThreadId: 't1', status: 'running', authorName: 'Antigravity', activities: [] };
  h.api.agentOnsiteChatEvent(ev('run.started', 'r2'), run2);
  assert.equal(chatCard._agentOnsiteRunId, 'r2');
  h.state.codex.activeThreadId = 't2';
  h.api.agentOnsiteChatEvent(ev('run.completed', 'r2', { status: 'failed' }), null);
  assert.equal(chatCard._agentOnsiteRunId, undefined);
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'failed');
  h.pass(AgentOn.AGENT_ONSITE_STOPPED_MS + 100);
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS)), undefined);
  assert.equal(h.api.agentOnsiteController().edgeInfo(chatCard.id), null);

  // 5. Thread 1 starts r3, user switches to Thread 2 and starts r4: r3 finishing does NOT clobber r4 working state
  h.state.codex.activeThreadId = 't1';
  const run3 = { runId: 'r3', localThreadId: 't1', status: 'running', authorName: 'Codex', activities: [] };
  h.api.agentOnsiteChatEvent(ev('run.started', 'r3'), run3);
  h.state.codex.activeThreadId = 't2';
  const run4 = { runId: 'r4', localThreadId: 't2', status: 'running', authorName: 'Antigravity', activities: [] };
  h.api.agentOnsiteChatEvent(ev('run.started', 'r4'), run4);
  assert.equal(chatCard._agentOnsiteRunId, 'r4');
  h.api.agentOnsiteChatEvent(ev('run.completed', 'r3', { status: 'completed' }), { ...run3, status: 'completed' });
  assert.equal(chatCard._agentOnsiteRunId, 'r4', 'r3 completion does not unbind newer r4');
  assert.equal(chatCard.children.find(c => c.classList?.contains(AgentOn.AGENT_ONSITE_CLASS))?.getAttribute(AgentOn.AGENT_ONSITE_STATE_ATTR), 'working', 'r4 stays working');
});

test('R1-fix-ui off-path byte-identity (git show B 64653080 vs pinned implementation commit): all unflagged production bytes and flag-off runtime match B byte-for-byte', async (t) => {
  if (/^0+$/.test(R1_FIX_CANDIDATE_COMMIT)) return t.skip('R1_FIX_CANDIDATE_COMMIT is pinned right after implementation commit');
  try {
    gitShow(R1_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
    gitShow(R1_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  } catch {
    return t.skip(`pinned commits ${R1_FIX_BASE_COMMIT} / ${R1_FIX_CANDIDATE_COMMIT} unavailable`);
  }

  // 1. Only expected production files changed (no new flags, no CSS or bridge changes)
  const changedFiles = execFileSync('git', ['diff', '--name-only', R1_FIX_BASE_COMMIT, R1_FIX_CANDIDATE_COMMIT], {
    cwd: REPO_ROOT, encoding: 'utf8',
  }).trim().split('\n').filter(Boolean);
  const prodChanged = changedFiles.filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/')).sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskOntologyMapV2.sys.mjs',
  ]);

  // 2. EGDeskOntologyMapV2.sys.mjs outside EGDESK_ONTOLOGY_HUMAN_MAP is byte-identical to B
  const stripHumanMap = src => src.replace(/\n\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN[\s\S]*?\n\/\/ EGDESK_ONTOLOGY_HUMAN_MAP-END/, '');
  assert.equal(
    stripHumanMap(gitShow(R1_FIX_CANDIDATE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    stripHumanMap(gitShow(R1_FIX_BASE_COMMIT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs')),
    'EGDeskOntologyMapV2.sys.mjs outside W2 flag block is byte-identical to B',
  );

  // 3. eg-desk-surface.uc.js outside W1/W4/W5/W6 flag sections + guarded lines is byte-identical to B
  const normalizeSurfaceOff = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-DESKREVEAL-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ONSITEPRESENCE-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-AMBIENTCHROME-JS-END/, '')
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END/, '')
    .replace(/exitCardFullscreen\(null, \{ immediate: true \}\); \/\/ EGDESK_DESK_REVEAL_TRANSITION \(default off\)/g, 'exitCardFullscreen();')
    .replace(/\n[^\n]*syncAgentOnsitePresenceActive[^\n]*/g, '')
    .replace(/\n[^\n]*syncAmbientDeskChromeActive[^\n]*/g, '')
    .replace(/\n[^\n]*syncZoomContentLandmarksActive[^\n]*/g, '')
    .replace(/\n          \.\.\.bridgeDesignVirtualField\(bridgeState\),/g, '')
    .replace(/\n    try \{\n      if \(lookBefore !== null && \(designVirtualWatch\?\.isOn\?\.\(\) === true\) !== lookBefore\) \{\n      \}\n    \} catch \{\}/g, '');
  const baseSurface = gitShow(R1_FIX_BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candSurface = gitShow(R1_FIX_CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.equal(normalizeSurfaceOff(candSurface), normalizeSurfaceOff(baseSurface), 'eg-desk-surface.uc.js outside W1/W4/W5/W6 is byte-identical to B');

  // 4. Runtime off-path comparison: with all flags OFF, W4 and W2 outputs match B byte-for-byte
  const runW4Off = src => {
    const h = compileOnsiteSurfaceHarness(src, { initialLookOn: true });
    const chatCard = h.registerCard('egd-chat-card-1', 'egd-chat-card');
    h.state.codex.chatCardEntityId = chatCard.id;
    const f1 = h.api.bridgeDesignVirtualField({ capabilities: {} });
    const f2 = h.api.bridgeAgentOnsitePresenceField({ capabilities: {} });
    h.api.agentOnsiteChatEvent(ev('run.started', 'r-off'), { runId: 'r-off', localThreadId: 't1', status: 'running', authorName: 'Codex' });
    return JSON.stringify({
      f1, f2,
      on: h.api.agentOnsitePresenceOn(),
      rootClasses: [...h.rootClasses],
      cardChildren: chatCard.children.length,
      cardRunId: chatCard._agentOnsiteRunId ?? null,
      notice: Attention.attentionNotice(h.api.getAttentionModel()),
    });
  };
  assert.equal(runW4Off(candSurface), runW4Off(baseSurface), 'W4 runtime off-path matches B byte-for-byte');
});
