// W4 (EGDESK_AGENT_ONSITE_PRESENCE, default off): unit tests, static guards, and
// git-show off-path byte-identity proof comparing BASE_COMMIT vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '252a8f5799a897c5ce46c6b396e20fa447ab9bbb';
const CANDIDATE_COMMIT = '0000000000000000000000000000000000000000';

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

// ---- C. Static guards ----

test('static guards: BRIDGE_COMPOSITION, bridge capability, single copy constant, CSS tokens, no prohibited patterns', () => {
  const bridgeSrc = fs.readFileSync(path.join(APP_DIR, 'helper/codex-bridge-server.mjs'), 'utf8');
  const checkSrc = fs.readFileSync(path.join(APP_DIR, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  const agentOnSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/EGDeskAgentOn.sys.mjs'), 'utf8');
  const attentionSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceAttention.mjs'), 'utf8');
  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  assert.match(checkSrc, /'EGDESK_AGENT_ONSITE_PRESENCE'/);
  assert.match(bridgeSrc, /process\.env\.EGDESK_AGENT_ONSITE_PRESENCE === 'on' \? \{ agentOnsitePresence: true \} : \{\}/);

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
  return execFileSync('git', ['show', `${ref}:apps/firefox-ui-demo/${rel}`], {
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
