// W15 (EGDESK_ZOOM_TILE_AND_RAIL_CRAFT, default off): unit tests, surface runtime
// integration (20% narrow chat & settings text normalization, 35% memo preview &
// sensitive protection, left-rail single-line ellipsis, stale vs active memo ask
// distinction), CSS/JS invariants, and git-show off-path byte-identity proof
// comparing BASE_COMMIT (34bb26b9265a84f422fa6eaccd476950c80dc5f7) vs pinned CANDIDATE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { compileFunction } from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as ZoomTileRailCraft from '../overlay/resources/EGDeskZoomTileRailCraft.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ScreenshotMask from '../overlay/resources/EGDeskScreenshotMask.sys.mjs';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { BRIDGE_COMPOSITION } from '../helper/egdesk-real-engine-check.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(APP_DIR, '..', '..');
const BASE_COMMIT = '34bb26b9265a84f422fa6eaccd476950c80dc5f7';
const CANDIDATE_COMMIT = '874925cab9f6db11cf25e7e18c21a8d17b1619a8';

const readApp = rel => fs.readFileSync(path.join(APP_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        maxBuffer: 1 << 28,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, guarded: true, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    return { ok: false, guarded: false, reason: String(err?.message || err).split('\n')[0] };
  }
}

function gitShow(commit, relFromApp) {
  const relFromRepo = path.posix.join('apps/firefox-ui-demo', relFromApp);
  const res = safeGit(['show', `${commit}:${relFromRepo}`]);
  if (!res.ok) return res;
  return { ok: true, out: res.out.replace(/\r\n/g, '\n') };
}

// =========================================================================
// Fake DOM helper for runtime integration tests
// =========================================================================

function makeEl(tag, props = {}, ...children) {
  const classes = new Set();
  const attrs = new Map();
  const style = {};
  const dataset = {};
  const listeners = new Map();
  const node = {
    tagName: String(tag || 'div').toUpperCase(),
    tag: String(tag || 'div').toLowerCase(),
    nodeType: 1,
    id: '',
    hidden: false,
    value: '',
    parentNode: null,
    children: [],
    get childNodes() { return this.children; },
    dataset,
    style,
    classList: {
      add: (...list) => list.forEach(c => { if (c) classes.add(c); }),
      remove: (...list) => list.forEach(c => classes.delete(c)),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return Boolean(force);
      },
      contains: c => classes.has(c),
      get value() { return [...classes].join(' '); },
    },
    setAttribute(k, v) {
      const val = String(v);
      attrs.set(k, val);
      if (k === 'id') this.id = val;
      if (k === 'class') { classes.clear(); val.split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); }
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = val;
      }
    },
    getAttribute(k) {
      if (k === 'class') return [...classes].join(' ');
      if (k === 'id') return this.id || null;
      if (attrs.has(k)) return attrs.get(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (Object.prototype.hasOwnProperty.call(dataset, camel)) return String(dataset[camel]);
      }
      return null;
    },
    hasAttribute(k) { return this.getAttribute(k) !== null; },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete dataset[camel];
      }
    },
    appendChild(child) {
      if (child == null || child === false) return child;
      if (typeof child === 'string' || typeof child === 'number') {
        const txt = { nodeType: 3, nodeValue: String(child), data: String(child), textContent: String(child), parentNode: this };
        this.children.push(txt);
        return txt;
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    replaceChildren(...next) {
      this.children = [];
      for (const item of next.flat()) this.appendChild(item);
    },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(c => c !== this);
      this.parentNode = null;
    },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    get isConnected() { return true; },
    get textContent() {
      return this.children.map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join('');
    },
    set textContent(v) {
      this.children = [];
      if (v !== '' && v != null) this.appendChild(String(v));
    },
    all() {
      const out = [this];
      for (const c of this.children) {
        if (c && c.nodeType === 1) out.push(...c.all());
      }
      return out;
    },
    matchesSimple(sel) {
      const s = sel.trim();
      if (!s) return false;
      if (s.startsWith(':scope > ')) return this.matchesSimple(s.slice(9));
      if (s === '[data-private]') return this.hasAttribute('data-private');
      if (s.startsWith('.')) {
        const parts = s.split(/(?=\[|\.)/).filter(Boolean);
        return parts.every(p => {
          if (p.startsWith('.')) return classes.has(p.slice(1));
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(p);
          if (!m) return false;
          const got = this.getAttribute(m[1]);
          return m[2] === undefined ? got !== null : got === m[2];
        });
      }
      return this.tag === s.toLowerCase();
    },
    querySelector(selector) {
      const list = selector.split(',').map(s => s.trim()).filter(Boolean);
      const scopeOnly = list.every(s => s.startsWith(':scope > '));
      const pool = scopeOnly
        ? this.children.filter(c => c && c.nodeType === 1)
        : this.all().slice(1);
      for (const cand of pool) {
        if (list.some(sel => cand.matchesSimple(sel))) return cand;
      }
      return null;
    },
    querySelectorAll(selector) {
      const list = selector.split(',').map(s => s.trim()).filter(Boolean);
      return this.all().slice(1).filter(cand => list.some(sel => cand.matchesSimple(sel)));
    },
  };
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'data') {
      for (const [dk, dv] of Object.entries(v)) {
        if (dv !== undefined) dataset[dk] = String(dv);
      }
    } else if (k === 'class') {
      node.setAttribute('class', v);
    } else if (k === 'style' && typeof v === 'object') {
      Object.assign(style, v);
    } else if (k === 'hidden') {
      node.hidden = Boolean(v);
    } else if (k === 'value') {
      node.value = String(v);
    } else if (k.startsWith('on') && typeof v === 'function') {
      node[k] = v;
    } else {
      node.setAttribute(k, v);
    }
  }
  for (const ch of children.flat()) node.appendChild(ch);
  return node;
}

// =========================================================================
// A. Pure module unit tests (EGDeskZoomTileRailCraft.sys.mjs)
// =========================================================================

test('W15 capability gate, copy constant, and untouched root when off', () => {
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled(null), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({}), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: {} }), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: { zoomTileAndRailCraft: false } }), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: { zoomTileAndRailCraft: 'on' } }), false);
  assert.equal(ZoomTileRailCraft.zoomTileAndRailCraftEnabled({ capabilities: { zoomTileAndRailCraft: true } }), true);

  assert.ok(Object.isFrozen(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY));
  for (const val of Object.values(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY)) {
    assert.equal(typeof val, 'string');
    assert.ok(val.length > 0);
    assert.doesNotMatch(val, /\u2014/, 'zero em-dash in copy');
  }

  let adds = 0, removes = 0, attrWrites = 0;
  const set = new Set();
  const attrs = new Map();
  const root = {
    classList: {
      contains: c => set.has(c),
      add: c => { adds++; set.add(c); },
      remove: c => { removes++; set.delete(c); },
    },
    getAttribute: k => attrs.get(k) ?? null,
    setAttribute: (k, v) => { attrWrites++; attrs.set(k, v); },
    removeAttribute: k => { attrWrites++; attrs.delete(k); },
  };
  assert.equal(ZoomTileRailCraft.applyZoomTileAndRailCraftClass(root, false), false);
  assert.equal(adds, 0);
  assert.equal(removes, 0);
  assert.equal(attrWrites, 0);

  assert.equal(ZoomTileRailCraft.applyZoomTileAndRailCraftClass(root, true), true);
  assert.equal(set.has(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS), true);
  assert.equal(attrs.get(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR), '1');

  assert.equal(ZoomTileRailCraft.applyZoomTileAndRailCraftClass(root, false), false);
  assert.equal(set.has(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS), false);
  assert.equal(attrs.has(ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR), false);
});

test('W15 20% narrow chat layout and settings element-boundary whitespace normalization', () => {
  // Narrow chat tile at 20% zoom (e.g. 84 x 140) keeps summary line + bubbles
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatSummary({ model: { kind: 'chat' }, layoutMode: 'compact', height: 140 }), true);
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatBubbles({ model: { kind: 'chat' }, layoutMode: 'compact', height: 140 }), true);
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatSummary({ model: { kind: 'chat' }, layoutMode: 'compact', height: 64 }), true);
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatBubbles({ model: { kind: 'chat' }, layoutMode: 'compact', height: 64 }), false);
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatSummary({ model: { kind: 'chat' }, layoutMode: 'marker', height: 36 }), false);
  assert.equal(ZoomTileRailCraft.shouldRenderCompactChatSummary({ model: { kind: 'browser' }, layoutMode: 'compact', height: 140 }), false);

  // Settings card DOM: adjacent elements must be separated by spaces, not "상세 설정계정Agent"
  const settingsBody = makeEl('div', { class: 'egd-card-body' },
    makeEl('div', { class: 'egd-settings-shell' },
      makeEl('div', { class: 'egd-settings-header' },
        makeEl('div', { class: 'egd-settings-header-title' }, '상세 설정'),
      ),
      makeEl('div', { class: 'egd-settings-tabs' },
        makeEl('button', {}, '계정'),
        makeEl('button', {}, 'Agent'),
        makeEl('button', {}, '화면'),
        makeEl('button', {}, '데이터'),
      ),
      makeEl('div', { hidden: true }, '숨김 내용'),
      makeEl('div', { 'data-private': 'true' }, '비공개 키'),
      makeEl('input', { type: 'password', value: 'secret-pass' }),
    ),
  );
  // Raw textContent reproduces the exact V2 bug
  assert.ok(settingsBody.textContent.startsWith('상세 설정계정Agent'));
  const normalized = ZoomTileRailCraft.extractNormalizedElementText(settingsBody);
  assert.equal(normalized, '상세 설정 계정 Agent 화면 데이터');
  assert.doesNotMatch(normalized, /설정계정|계정Agent|숨김|비공개|secret-pass/);

  // Inline secret assignment redaction in generic element text
  const secretBody = makeEl('div', {},
    makeEl('span', {}, '연결 확인'),
    makeEl('code', {}, 'API_KEY=demo_value_98765'),
  );
  const cleanSecret = ZoomTileRailCraft.extractNormalizedElementText(secretBody);
  assert.equal(cleanSecret, '연결 확인 API_KEY=***');
  assert.doesNotMatch(cleanSecret, /demo_value_98765/);
});

test('W15 35% memo preview line limits and sensitive content protection', () => {
  assert.equal(ZoomTileRailCraft.compactMemoPreviewLineLimit({ height: 56 }), 2);
  assert.equal(ZoomTileRailCraft.compactMemoPreviewLineLimit({ height: 42 }), 1);
  assert.equal(ZoomTileRailCraft.compactMemoPreviewLineLimit({ height: 30 }), 0);

  const normal = ZoomTileRailCraft.sanitizeMemoPreviewLines('회의 메모: 다음 주 화요일에 시제품 시험을 한다.\n장소는 2공장.');
  assert.deepEqual(normal, {
    sensitive: false,
    empty: false,
    lines: ['회의 메모: 다음 주 화요일에 시제품 시험을 한다.', '장소는 2공장.'],
  });

  const singleTwoSentences = ZoomTileRailCraft.sanitizeMemoPreviewLines('시제품 일정 확정. 장소는 2공장.');
  assert.deepEqual(singleTwoSentences.lines, ['시제품 일정 확정.', '장소는 2공장.']);

  const protectedMemo = ZoomTileRailCraft.sanitizeMemoPreviewLines('계좌 비밀번호 메모', { sensitive: true });
  assert.deepEqual(protectedMemo, {
    sensitive: true,
    empty: false,
    lines: [ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected],
  });

  const pemMemo = ZoomTileRailCraft.sanitizeMemoPreviewLines('-----BEGIN PRIVATE KEY-----\nMIIEvQIBADAN');
  assert.equal(pemMemo.sensitive, true);
  assert.deepEqual(pemMemo.lines, [ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected]);

  const dynToken = 'sk' + '-test' + 'a'.repeat(20);
  const inlineSecret = ZoomTileRailCraft.sanitizeMemoPreviewLines(`체크 항목\nTOKEN=${dynToken}`);
  assert.equal(inlineSecret.lines[0], '체크 항목');
  assert.equal(inlineSecret.lines[1], 'TOKEN=***');
  assert.doesNotMatch(inlineSecret.lines.join(' '), new RegExp(dynToken));
});

test('W15 stale pending memo ask vs actively running memo ask classification', () => {
  const now = Date.UTC(2026, 11, 5, 18, 0, 0);
  const threeDaysAgo = now - 3 * 24 * 60 * 60 * 1000;
  const twoMinutesAgo = now - 2 * 60 * 1000;

  // 1. 3-day-old pending ask with no active run -> stale
  const staleAsk = { askId: 'ask-old', agentId: 'agent-1', requestId: 'req-old', threadId: 't-1', status: 'pending', askedAt: threeDaysAgo };
  assert.deepEqual(
    ZoomTileRailCraft.classifyPendingMemoAsk(staleAsk, { runs: {}, connected: true, now }),
    { state: 'stale', reason: 'aged-out' },
  );

  // 2. Pending ask whose matching run already ended -> stale even if recent
  const endedAsk = { askId: 'ask-end', agentId: 'agent-1', requestId: 'req-end', threadId: 't-1', status: 'pending', askedAt: twoMinutesAgo };
  assert.deepEqual(
    ZoomTileRailCraft.classifyPendingMemoAsk(endedAsk, {
      runs: { r1: { requestId: 'req-end', status: 'completed' } },
      connected: true,
      now,
    }),
    { state: 'stale', reason: 'run-ended' },
  );

  // 3. Long-running ask WITH an actual live running run -> active
  const longLiveAsk = { askId: 'ask-live', agentId: 'agent-1', requestId: 'req-live', threadId: 't-2', status: 'pending', askedAt: threeDaysAgo };
  assert.deepEqual(
    ZoomTileRailCraft.classifyPendingMemoAsk(longLiveAsk, {
      runs: { r2: { requestId: 'req-live', status: 'running' } },
      connected: true,
      now,
    }),
    { state: 'active', reason: 'live-run' },
  );

  // 4. Freshly sent ask (2 min ago, run starting) -> active
  const freshAsk = { askId: 'ask-fresh', agentId: 'agent-1', requestId: 'req-fresh', threadId: 't-3', status: 'pending', askedAt: twoMinutesAgo };
  assert.deepEqual(
    ZoomTileRailCraft.classifyPendingMemoAsk(freshAsk, { runs: {}, connected: true, now }),
    { state: 'active', reason: 'recent-pending' },
  );

  // 5. Disconnected runtime with no active send -> stale
  assert.deepEqual(
    ZoomTileRailCraft.classifyPendingMemoAsk(freshAsk, { runs: {}, connected: false, now }),
    { state: 'stale', reason: 'disconnected' },
  );

  // 6. Partition mixed pending asks cleanly
  const part = ZoomTileRailCraft.partitionPendingMemoAsks([staleAsk, longLiveAsk, freshAsk], {
    runs: { r2: { requestId: 'req-live', status: 'inProgress' } },
    connected: true,
    now,
  });
  assert.deepEqual(part.active.map(a => a.askId), ['ask-live', 'ask-fresh']);
  assert.deepEqual(part.stale.map(a => a.askId), ['ask-old']);
  assert.equal(part.byAskId['ask-old'].state, 'stale');
  assert.equal(part.byAskId['ask-live'].state, 'active');
});

// =========================================================================
// B. Surface JS runtime integration tests (compiled from eg-desk-surface.uc.js)
// =========================================================================

function extractSection(src, beginMark, endMark) {
  const b = src.indexOf(beginMark);
  assert.ok(b >= 0, `found ${beginMark}`);
  const e = src.indexOf(endMark, b);
  assert.ok(e > b, `found ${endMark}`);
  return src.slice(b, e + endMark.length);
}

function extractFunction(src, signature) {
  const start = src.indexOf(signature);
  assert.ok(start >= 0, `found ${signature}`);
  const end = src.indexOf('\n  }\n', start);
  assert.ok(end > start, `found end of ${signature}`);
  return src.slice(start, end + 4);
}

function createSurfaceHarness(surfaceSrc, { initialLookOn = true } = {}) {
  const rootEl = makeEl('html');
  const byId = new Map();
  let lookOn = initialLookOn;
  let refreshCalls = 0;
  const memos = [];
  const onsiteSyncCalls = [];
  const observers = [];

  const doc = {
    documentElement: rootEl,
    activeElement: null,
    getElementById: id => byId.get(id) || null,
    querySelectorAll: sel => (sel === '.egd-memo-card' ? memos : []),
    createElement: tag => makeEl(tag),
  };
  class FakeMutationObserver {
    constructor(cb) { this.cb = cb; this.disconnected = false; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
    trigger() { if (!this.disconnected) this.cb([]); }
  }
  const win = {
    MutationObserver: FakeMutationObserver,
    addEventListener() {},
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
  };
  const state = {
    codex: { connected: true, chatProtocol: { runs: {} }, threads: [] },
    refreshSemanticProjections() { refreshCalls += 1; },
  };
  const designVirtualWatch = { isOn: () => lookOn };
  const deskIcon = name => makeEl('span', { class: 'egd-ui-icon', data: { icon: name } });
  const agentOnsitePresenceOn = () => true;
  const agentOnsiteController = () => ({
    sync(card, fact, opts) {
      onsiteSyncCalls.push({ cardId: card.id, fact, opts });
      return Boolean(fact);
    },
  });

  const zoomBlock = extractSection(surfaceSrc, '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMLANDMARKS-JS-END');
  const craftBlock = extractSection(surfaceSrc, '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN', '  // EGD-DESIGN-V9-ZOOMTILERAIL-JS-END');
  const onsiteMemoFn = extractFunction(surfaceSrc, '  function agentOnsiteMemo(');
  const waitingWordsFn = extractFunction(surfaceSrc, '  function memoWaitingWords(');
  const renderMemoFn = extractFunction(surfaceSrc, '  function renderMemoCard(');

  const compiled = compileFunction(`
    ${zoomBlock}
    ${craftBlock}
    ${onsiteMemoFn}
    ${waitingWordsFn}
    ${renderMemoFn}
    return {
      bridgeZoomContentLandmarksField,
      bridgeZoomTileAndRailCraftField,
      zoomTileAndRailCraftOn,
      zoomLandmarksSyncProxy,
      zoomLandmarksDetachProxy,
      zoomTileRailCraftSyncFallbackMemoProxy,
      zoomTileRailCraftDetachFallbackMemoProxy,
      zoomTileRailCraftFilterActiveMemoAsks,
      agentOnsiteMemo,
      renderMemoCard,
      zoomLandmarksSensitiveUrls,
    };
  `, [
    'document', 'window', 'state', 'el', 'deskIcon', 'designVirtualWatch',
    'SurfaceState', 'ScreenshotMask', 'ZoomTileRailCraft', 'AgentOn', 'MemoState',
    'MemoLink', 'ThreadRouting', 'agentOnsitePresenceOn', 'agentOnsiteController',
    'codexAgentProfile', 'memoCards', 'memoReplyRow', 'markMemoWaitOnce',
    'formatMessageTime', 'openMemoAskInChat', 'updateMemoRecord', 'askMemoAgent',
    'memoAgentChoices', 'DEFAULT_CODEX_AGENT_PROFILE_ID', 'memoAskSendReservations',
    'prefersReducedMotion', 'ChromeUtils', 'TAG', 'console',
  ]);

  const api = compiled(
    doc, win, state, makeEl, deskIcon, designVirtualWatch,
    SurfaceState, ScreenshotMask, ZoomTileRailCraft, AgentOn, MemoState,
    undefined, { resolveMemoAskAgent: () => ({ agent: { id: 'agent-1', name: 'Conversational Coding Agent' } }) },
    agentOnsitePresenceOn, agentOnsiteController,
    id => ({ id, name: id === 'agent-1' ? 'Conversational Coding Agent' : 'Codex', avatar: null }),
    () => memos,
    () => makeEl('div', { class: 'egd-memo-reply' }),
    () => {},
    () => '오후 3:29',
    () => {},
    () => {},
    async () => true,
    () => [],
    'agent-1',
    new Map(),
    () => false,
    { importESModule: () => ZoomTileRailCraft },
    '[W15-test]',
    console,
  );

  return {
    api, rootEl, byId, state, memos, onsiteSyncCalls, observers,
    get refreshCalls() { return refreshCalls; },
    setLookOn(next) { lookOn = Boolean(next); for (const obs of observers) obs.trigger(); },
  };
}

function buildMemoDomCard(id, memoRecord, { extraProps = {} } = {}) {
  const root = makeEl('div', { id, class: 'egd-canvas-card egd-memo-card', ...extraProps },
    makeEl('strong', { class: 'egd-memo-title' }, `메모 #${memoRecord.seq || 1}`),
    makeEl('button', { class: 'egd-memo-toggle' }, '펼치기'),
    makeEl('button', { class: 'egd-memo-resolve' }, '해결'),
    makeEl('textarea', { class: 'egd-memo-text', value: memoRecord.text || '' }),
    makeEl('div', { class: 'egd-memo-status' }),
    makeEl('div', { class: 'egd-memo-thread' }),
    makeEl('div', { class: 'egd-memo-ask-status' }),
    makeEl('div', { class: 'egd-memo-ask' },
      makeEl('input', { class: 'egd-memo-ask-question' }),
      makeEl('button', { class: 'egd-memo-ask-send' }, '묻기'),
    ),
  );
  root._memoRecord = memoRecord;
  root._deskWindowShell = {};
  return root;
}

test('W15 runtime: flag OFF leaves root/tiles/memo untouched; look OFF disables craft even if cap is on', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createSurfaceHarness(surfaceSrc, { initialLookOn: true });

  // Flag OFF: returns empty object, zero root class
  assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} }), {});
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), false);
  assert.equal(h.api.zoomTileAndRailCraftOn(), false);

  // Enable W6 only (W15 off): narrow chat at 20% zoom stays compact with no body
  h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  const chatCard = makeEl('div', { id: 'chat-1', class: 'egd-canvas-card egd-chat-card' },
    makeEl('strong', {}, 'Antigravity 219'),
    makeEl('div', { class: 'egd-codex-message-row' },
      makeEl('div', { class: 'egd-codex-bubble-content' }, '최근 카드 4개 요약 완료'),
    ),
  );
  const chatProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  const chatEntry = { card: chatCard, proxy: chatProxy, kind: 'chat', titleNode: chatCard.querySelector('strong') };
  h.api.zoomLandmarksSyncProxy(chatEntry, { level: 'outline', width: 84, height: 140 });
  assert.equal(chatProxy.dataset.egdLandmarkMode, 'compact');
  assert.equal(chatProxy.querySelector('.egd-landmark-chat-conclusion'), null, 'W15 off keeps W6 compact behavior');

  // Look OFF + capability ON: W15 stays inactive
  const hNoLook = createSurfaceHarness(surfaceSrc, { initialLookOn: false });
  assert.deepEqual(hNoLook.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } }), { zoomTileAndRailCraftUi: true });
  assert.equal(hNoLook.api.zoomTileAndRailCraftOn(), false);
  assert.equal(hNoLook.rootEl.classList.contains('egd-zoom-tile-rail-craft'), false);
});

test('W15 runtime ON: 20% narrow chat summary, settings spacing, 35% memo preview, and sensitive blocking', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createSurfaceHarness(surfaceSrc, { initialLookOn: true });
  h.api.bridgeZoomContentLandmarksField({ capabilities: { zoomContentLandmarks: true } });
  Object.assign(h.state.codex, h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } }));
  assert.equal(h.api.zoomTileAndRailCraftOn(), true);
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), true);

  // 1a. 20% narrow chat tile (84 x 140) renders latest conversation summary line and bubbles
  const chatCard = makeEl('div', { id: 'chat-narrow', class: 'egd-canvas-card egd-chat-card' },
    makeEl('strong', {}, 'Antigravity 219'),
    makeEl('div', { class: 'egd-codex-message-row egd-codex-message-row-user' },
      makeEl('div', { class: 'egd-codex-bubble-content' }, '열린 브라우저 카드 정리해 줘'),
    ),
    makeEl('div', { class: 'egd-codex-message-row' },
      makeEl('div', { class: 'egd-codex-bubble-content' }, '브라우저 카드 4건의 핵심 내용을 정리했습니다.'),
    ),
  );
  const chatProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  const chatEntry = { card: chatCard, proxy: chatProxy, kind: 'chat', titleNode: chatCard.querySelector('strong') };
  h.api.zoomLandmarksSyncProxy(chatEntry, { level: 'outline', width: 84, height: 140 });
  assert.equal(chatProxy.dataset.egdLandmarkMode, 'compact');
  assert.equal(chatProxy.dataset.egdCraftCompactBody, 'chat');
  const conclusion = chatProxy.querySelector('.egd-landmark-chat-conclusion');
  assert.ok(conclusion, 'narrow 20% chat tile renders latest conversation summary line');
  assert.equal(conclusion.textContent, '브라우저 카드 4건의 핵심 내용을 정리했습니다.');
  assert.ok(chatProxy.querySelector('.egd-landmark-chat-bubbles'), 'tall narrow chat tile keeps bubble rhythm');

  // 1b. 20% settings tile normalizes whitespace between element text nodes
  const settingsCard = makeEl('div', { id: 'settings-1', class: 'egd-canvas-card egd-settings-card' },
    makeEl('strong', { class: 'egd-settings-title' }, '설정'),
    makeEl('div', { class: 'egd-card-body' },
      makeEl('div', { class: 'egd-settings-shell' },
        makeEl('div', { class: 'egd-settings-header' },
          makeEl('div', { class: 'egd-settings-header-title' }, '상세 설정'),
        ),
        makeEl('div', { class: 'egd-settings-tabs' },
          makeEl('button', {}, '계정'),
          makeEl('button', {}, 'Agent'),
          makeEl('button', {}, '화면'),
        ),
      ),
    ),
  );
  const settingsProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  const settingsEntry = { card: settingsCard, proxy: settingsProxy, kind: 'settings', titleNode: settingsCard.querySelector('.egd-settings-title') };
  h.api.zoomLandmarksSyncProxy(settingsEntry, { level: 'outline', width: 115, height: 120 });
  const settingsSnippet = settingsProxy.querySelector('.egd-landmark-snippet');
  assert.ok(settingsSnippet);
  assert.equal(settingsSnippet.textContent, '상세 설정 계정 Agent 화면');
  assert.doesNotMatch(settingsSnippet.textContent, /설정계정|계정Agent/);

  // 2a. 35% folded memo tile (84 x 56) renders 2 quiet body preview lines
  const memoCard = buildMemoDomCard('memo-4', {
    id: 'memo-4', seq: 4, expanded: false, resolved: false,
    text: '회의 메모: 다음 주 화요일에 시제품 시험을 한다.\n장소는 2공장.',
    replies: [], asks: [], anchor: { kind: 'canvas', x: 0, y: 0 },
  });
  const memoProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  const memoEntry = { card: memoCard, proxy: memoProxy, kind: 'memo', titleNode: memoCard.querySelector('.egd-memo-title') };
  h.api.zoomLandmarksSyncProxy(memoEntry, { level: 'outline', width: 84, height: 56 });
  assert.equal(memoProxy.dataset.egdLandmarkMode, 'compact');
  assert.equal(memoProxy.dataset.egdCraftCompactBody, 'memo');
  assert.equal(memoProxy.dataset.egdLandmarkSensitive, 'false');
  const memoLines = memoProxy.querySelectorAll('.egd-landmark-memo-line').map(n => n.textContent);
  assert.deepEqual(memoLines, ['회의 메모: 다음 주 화요일에 시제품 시험을 한다.', '장소는 2공장.']);

  // 2b. 35% sensitive memo (anchored to sensitive browser login card) blocks body leak
  const bankCard = makeEl('div', { id: 'browser-login', class: 'egd-canvas-card egd-browser-card' });
  bankCard._browserState = { uri: 'https://accounts.google.com/signin/v2' };
  h.byId.set('browser-login', bankCard);
  const sensitiveMemo = buildMemoDomCard('memo-priv', {
    id: 'memo-priv', seq: 9, expanded: false, resolved: false,
    text: '복구 코드 8291-4402 절대 공유 금지',
    replies: [], asks: [], anchor: { kind: 'card', cardId: 'browser-login', x: 0.5, y: 0.5 },
  });
  const privProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  const privEntry = { card: sensitiveMemo, proxy: privProxy, kind: 'memo', titleNode: sensitiveMemo.querySelector('.egd-memo-title') };
  h.api.zoomLandmarksSyncProxy(privEntry, { level: 'outline', width: 84, height: 56 });
  assert.equal(privProxy.dataset.egdLandmarkSensitive, 'true');
  const privLines = privProxy.querySelectorAll('.egd-landmark-memo-line').map(n => n.textContent);
  assert.deepEqual(privLines, [ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected]);
  assert.doesNotMatch(privProxy.textContent, /8291|4402|복구 코드/);

  // 2c. Direct [data-private] memo also blocks body leak
  const dataPrivMemo = buildMemoDomCard('memo-dp', {
    id: 'memo-dp', seq: 10, expanded: false, resolved: false,
    text: '사내 급여 정보 초안',
    replies: [], asks: [], anchor: { kind: 'canvas', x: 10, y: 10 },
  }, { extraProps: { 'data-private': 'true' } });
  const dpProxy = makeEl('button', { class: 'egd-semantic-proxy' });
  h.api.zoomLandmarksSyncProxy({ card: dataPrivMemo, proxy: dpProxy, kind: 'memo', titleNode: dataPrivMemo.querySelector('.egd-memo-title') }, { level: 'outline', width: 84, height: 56 });
  assert.equal(dpProxy.dataset.egdLandmarkSensitive, 'true');
  assert.doesNotMatch(dpProxy.textContent, /급여/);

  // 2d. Fallback memo proxy (W6 off, W15 on) renders and cleans up cleanly
  const fbProxy = makeEl('button', { class: 'egd-semantic-proxy' }, makeEl('span', { class: 'egd-semantic-center' }));
  const fbEntry = { card: memoCard, proxy: fbProxy, kind: 'memo' };
  assert.equal(h.api.zoomTileRailCraftSyncFallbackMemoProxy(fbEntry, { level: 'outline', width: 84, height: 56 }), true);
  assert.equal(fbProxy.querySelectorAll('.egd-craft-memo-preview-line').length, 2);
  h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} });
  assert.equal(fbProxy.querySelector('.egd-craft-memo-preview'), null, 'fallback preview removed on flag off');
});

test('W15 runtime ON: stale 3-day memo ask drops live "정리 중" while actively running memo keeps live presence', () => {
  const surfaceSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const h = createSurfaceHarness(surfaceSrc, { initialLookOn: true });
  Object.assign(h.state.codex, h.api.bridgeZoomTileAndRailCraftField({ capabilities: { zoomTileAndRailCraft: true } }));

  const now = Date.now();
  const threeDaysAgo = now - 3 * 24 * 60 * 60 * 1000;

  // Stale 3-day-old memo ask (no active run in chatProtocol.runs)
  const staleMemo = buildMemoDomCard('memo-stale', {
    id: 'memo-stale', seq: 1, expanded: true, resolved: false,
    text: '회의 메모: 다음 주 화요일 시제품 시험',
    replies: [],
    asks: [{ askId: 'ask-3d', agentId: 'agent-1', requestId: 'req-3d', threadId: 't-1', status: 'pending', askedAt: threeDaysAgo }],
    anchor: { kind: 'canvas', x: 100, y: 100 },
  });
  h.memos.push(staleMemo);
  h.api.renderMemoCard(staleMemo);

  assert.equal(staleMemo.dataset.egdMemoAskState, 'stale');
  const staleRow = staleMemo.querySelector('.egd-memo-ask-pending');
  assert.equal(staleRow.dataset.egdMemoAskStale, 'true');
  assert.equal(staleRow.querySelector('.egd-memo-ask-fact').textContent, ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoStaleWait);
  assert.equal(staleMemo.querySelector('.egd-memo-status').querySelector('.egd-memo-ask-fact').textContent, ZoomTileRailCraft.ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoStaleWait);
  // W4 onsite presence must receive fact === null (no live "메모 답 정리 중" badge or edge cue)
  const staleOnsite = h.onsiteSyncCalls.at(-1);
  assert.equal(staleOnsite.cardId, 'memo-stale');
  assert.equal(staleOnsite.fact, null, 'stale 3-day memo must not emit live "메모 답 정리 중" presence');

  // Actively running memo ask (live running run in chatProtocol.runs)
  h.state.codex.chatProtocol.runs = {
    'run-live-1': { runId: 'run-live-1', requestId: 'req-live', localThreadId: 't-2', status: 'running' },
  };
  const liveMemo = buildMemoDomCard('memo-live', {
    id: 'memo-live', seq: 2, expanded: true, resolved: false,
    text: '방금 질문한 메모',
    replies: [],
    asks: [{ askId: 'ask-live', agentId: 'agent-1', requestId: 'req-live', threadId: 't-2', status: 'pending', askedAt: now - 30000 }],
    anchor: { kind: 'canvas', x: 200, y: 200 },
  });
  h.memos.push(liveMemo);
  h.api.renderMemoCard(liveMemo);

  assert.equal(liveMemo.dataset.egdMemoAskState, 'active');
  const liveRow = liveMemo.querySelector('.egd-memo-ask-pending');
  assert.equal(liveRow.dataset.egdMemoAskStale, undefined);
  assert.equal(liveRow.querySelector('.egd-memo-ask-fact').textContent, '답 기다리는 중');
  const liveOnsite = h.onsiteSyncCalls.at(-1);
  assert.equal(liveOnsite.cardId, 'memo-live');
  assert.equal(liveOnsite.fact?.state, 'working');
  assert.equal(liveOnsite.fact?.statusText, AgentOn.AGENT_ONSITE_TEXT.memoWorking);
});

// =========================================================================
// C. Static CSS / JS / Bridge invariants & left-rail single-line ellipsis
// =========================================================================

test('W15 static invariants: BRIDGE_COMPOSITION, capability, hook scope, bridge ordering, pre-look CSS, left-rail ellipsis, reduced-motion pair', () => {
  // 1. BRIDGE_COMPOSITION registration
  assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes('EGDESK_ZOOM_TILE_AND_RAIL_CRAFT'), 'registered in BRIDGE_COMPOSITION');

  // 2. Conditional capability in codex-bridge-server.mjs
  const bridgeSrc = readApp('helper/codex-bridge-server.mjs');
  assert.match(bridgeSrc, /\.\.\.\(isDefaultOnFlag\(process\.env\.EGDESK_ZOOM_TILE_AND_RAIL_CRAFT\) \? \{ zoomTileAndRailCraft: true \} : \{\}\),/);

  // 3. V9 hook scope rules
  const jsSrc = readApp('overlay/JS/eg-desk-surface.uc.js');
  const scope = scopeProblems(jsSrc);
  assert.deepEqual(scope.problems, []);

  // 4. bridgeZoomTileAndRailCraftField appears AFTER bridgeDesignVirtualField at both bridge update sites
  let searchFrom = 0, sites = 0;
  while (true) {
    const dv = jsSrc.indexOf('...bridgeDesignVirtualField(bridgeState),', searchFrom);
    if (dv < 0) break;
    const w15 = jsSrc.indexOf('bridgeZoomTileAndRailCraftField(bridgeState)', dv);
    assert.ok(w15 > dv && w15 - dv < 4500, `bridgeZoomTileAndRailCraftField follows bridgeDesignVirtualField at offset ${dv}`);
    sites++;
    searchFrom = w15 + 1;
  }
  assert.equal(sites, 2, 'both bridge update sites wire bridgeZoomTileAndRailCraftField after bridgeDesignVirtualField');

  // 5. CSS pre-look invariants + left-rail single-line ellipsis + reduced-motion pair
  const cssSrc = readApp('overlay/CSS/eg-desk-surface.uc.css');
  const lookBegin = cssSrc.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const flagBegin = cssSrc.indexOf('/* EGD-FLAG-BEGIN EGDESK_ZOOM_TILE_AND_RAIL_CRAFT */');
  const flagEnd = cssSrc.indexOf('/* EGD-FLAG-END EGDESK_ZOOM_TILE_AND_RAIL_CRAFT */');
  assert.ok(flagBegin > 0 && flagEnd > flagBegin && flagEnd < lookBegin, 'W15 CSS block sits before EGD-DESIGN-VIRTUAL-BEGIN');

  const block = cssSrc.slice(flagBegin, flagEnd + '/* EGD-FLAG-END EGDESK_ZOOM_TILE_AND_RAIL_CRAFT */'.length);
  const noComments = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /egd-design-virtual|--egdv-|backdrop-filter/i);
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, 'zero hardcoded color literals');
  assert.doesNotMatch(noComments, /(?<![\w-])opacity\s*:\s*(?!var\()/i, 'zero literal opacity values');

  const rules = readCssRules(block);
  for (const r of rules) {
    for (const sel of r.selectors) {
      assert.match(sel, /^:root\.egd-zoom-tile-rail-craft\b/, `every W15 selector is scoped under :root.egd-zoom-tile-rail-craft (${sel})`);
    }
  }

  // Left-rail single-line ellipsis & safe padding verification
  const railLabelRule = rules.find(r => r.selectors.some(s => s.includes('#egd-preset-bag') && s.includes('.egd-bag-label')));
  assert.ok(railLabelRule, 'left-rail label ellipsis rule exists');
  const railDecl = Object.fromEntries(railLabelRule.declarations);
  assert.equal(railDecl['white-space'], 'nowrap');
  assert.equal(railDecl['text-overflow'], 'ellipsis');
  assert.equal(railDecl.overflow, 'hidden');
  assert.equal(railDecl['-webkit-line-clamp'], 'unset');

  const railBoardRule = rules.find(r => r.media.length === 0 && r.selectors.includes(':root.egd-zoom-tile-rail-craft #egd-preset-bag .egd-bag-chip.egd-bag-board'));
  assert.ok(railBoardRule, 'left-rail board chip safe padding rule exists');
  const boardDecl = Object.fromEntries(railBoardRule.declarations);
  assert.match(boardDecl.padding, /6px 4px 5px/);

  // Reduced-motion media + [data-egd-motion="reduce"] twin rule
  const reducedMedia = rules.filter(r => r.media.length === 1 && r.media[0] === '(prefers-reduced-motion: reduce)');
  assert.ok(reducedMedia.length >= 1, 'has @media (prefers-reduced-motion: reduce) rule');
  for (const r of reducedMedia) {
    const expectedSelectors = r.selectors.map(s => s.replace(':root.egd-zoom-tile-rail-craft', ':root.egd-zoom-tile-rail-craft[data-egd-motion="reduce"]'));
    const twin = rules.find(cand => cand.media.length === 0 && JSON.stringify(cand.selectors) === JSON.stringify(expectedSelectors));
    assert.ok(twin, 'matching [data-egd-motion="reduce"] twin rule exists');
    assert.deepEqual(twin.declarations, r.declarations);
  }
});

// =========================================================================
// D. git-show off-path byte-identity proof (BASE_COMMIT vs CANDIDATE_COMMIT)
// =========================================================================

test('W15 off-path byte-identity via git show (BASE_COMMIT vs pinned CANDIDATE_COMMIT, EGUARD-safe)', t => {
  if (/^0+$/.test(CANDIDATE_COMMIT)) return t.skip('CANDIDATE_COMMIT pinned right after implementation commit');

  const baseBridge = gitShow(BASE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!baseBridge.ok) return t.skip(baseBridge.reason);
  const candBridge = gitShow(CANDIDATE_COMMIT, 'helper/codex-bridge-server.mjs');
  if (!candBridge.ok) return t.skip(candBridge.reason);

  const diffFiles = safeGit(['diff', '--name-only', BASE_COMMIT, CANDIDATE_COMMIT]);
  if (!diffFiles.ok) return t.skip(diffFiles.reason);
  const prodChanged = diffFiles.out.trim().split('\n').filter(Boolean)
    .filter(f => !f.startsWith('apps/firefox-ui-demo/scripts/'))
    .sort();
  assert.deepEqual(prodChanged, [
    'apps/firefox-ui-demo/helper/codex-bridge-server.mjs',
    'apps/firefox-ui-demo/helper/egdesk-real-engine-check.mjs',
    'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css',
    'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js',
    'apps/firefox-ui-demo/overlay/resources/EGDeskZoomTileRailCraft.sys.mjs',
  ]);

  // 1. codex-bridge-server.mjs outside W15 capability line is byte-identical to BASE_COMMIT
  const stripBridgeW15 = src => src.replace(
    /\n        \/\/ W15 \(EGDESK_ZOOM_TILE_AND_RAIL_CRAFT[^\n]*\n        \.\.\.\(process\.env\.EGDESK_ZOOM_TILE_AND_RAIL_CRAFT === 'on' \? \{ zoomTileAndRailCraft: true \} : \{\}\),/,
    '',
  );
  assert.equal(stripBridgeW15(candBridge.out), baseBridge.out, 'codex-bridge-server.mjs outside W15 flag is byte-identical to B');

  // 2. egdesk-real-engine-check.mjs outside W15 BRIDGE_COMPOSITION entry is byte-identical to BASE_COMMIT
  const baseCheck = gitShow(BASE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  const candCheck = gitShow(CANDIDATE_COMMIT, 'helper/egdesk-real-engine-check.mjs');
  assert.ok(baseCheck.ok && candCheck.ok);
  const stripCheckW15 = src => src.replace(/\n           'EGDESK_ZOOM_TILE_AND_RAIL_CRAFT',[^\n]*/, '');
  assert.equal(stripCheckW15(candCheck.out), baseCheck.out, 'egdesk-real-engine-check.mjs outside W15 registration is byte-identical to B');

  // 3. eg-desk-surface.uc.css outside EGD-FLAG-BEGIN EGDESK_ZOOM_TILE_AND_RAIL_CRAFT block is byte-identical to BASE_COMMIT
  const baseCss = gitShow(BASE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  const candCss = gitShow(CANDIDATE_COMMIT, 'overlay/CSS/eg-desk-surface.uc.css');
  assert.ok(baseCss.ok && candCss.ok);
  const stripCssW15 = src => src.replace(/\n\n\/\* EGD-FLAG-BEGIN EGDESK_ZOOM_TILE_AND_RAIL_CRAFT \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_ZOOM_TILE_AND_RAIL_CRAFT \*\//, '');
  assert.equal(stripCssW15(candCss.out), baseCss.out, 'eg-desk-surface.uc.css outside W15 flag block is byte-identical to B');

  // 4. eg-desk-surface.uc.js outside W15 V9 block and guarded call sites is byte-identical to BASE_COMMIT
  const baseJs = gitShow(BASE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  const candJs = gitShow(CANDIDATE_COMMIT, 'overlay/JS/eg-desk-surface.uc.js');
  assert.ok(baseJs.ok && candJs.ok);
  const stripJsW15 = src => src
    .replace(/\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-BEGIN[\s\S]*?\n  \/\/ EGD-DESIGN-V9-ZOOMTILERAIL-JS-END/, '')
    .replace(/\n[^\n]*\/\/ EGDESK_ZOOM_TILE_AND_RAIL_CRAFT \(default off\)[^\n]*/g, '');
  assert.equal(stripJsW15(candJs.out), baseJs.out, 'eg-desk-surface.uc.js outside W15 flag block and guarded hooks is byte-identical to B');

  // 5. Runtime off-path check on pinned CANDIDATE_COMMIT: flag OFF produces zero DOM/root/state mutations
  const h = createSurfaceHarness(candJs.out, { initialLookOn: true });
  assert.deepEqual(h.api.bridgeZoomTileAndRailCraftField({ capabilities: {} }), {});
  assert.equal(h.rootEl.classList.contains('egd-zoom-tile-rail-craft'), false);
  assert.equal(h.refreshCalls, 0);
});
