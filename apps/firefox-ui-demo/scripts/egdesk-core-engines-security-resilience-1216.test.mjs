// 임시 이름(승인 대기): Cycle AZ (Round 2026-12-16) Core Overlay State & Engine Security/Resilience Regression Suite
// Covers all 9 core overlay `.sys.mjs` engines:
//   EGDeskOntologyMapV2, EGDeskChatState, EGDeskSurfaceState, EGDeskBriefSpatialCanvas,
//   EGDeskCardChromeLayer, EGDeskCardChromeOverlays, EGDeskSideDock, EGDeskCardScrollRail, EGDeskFocusStage.
// Pure Node ESM (zero Firefox/Gecko launch, zero external deps).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as Ontology from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as Chat from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as Surface from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BriefSpatial from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import * as ChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as ScrollRail from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';
import * as FocusStage from '../overlay/resources/EGDeskFocusStage.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESOURCES_DIR = path.resolve(__dirname, '../overlay/resources');

const BIDI_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

function makeMiniDom() {
  const byId = new Map();
  const makeClassList = (node) => {
    const set = new Set();
    const sync = () => { node._className = [...set].join(' '); };
    return {
      add(...cls) { for (const c of cls) if (c) set.add(c); sync(); },
      remove(...cls) { for (const c of cls) set.delete(c); sync(); },
      toggle(c, force) {
        if (force === undefined) { if (set.has(c)) set.delete(c); else set.add(c); }
        else if (force) set.add(c);
        else set.delete(c);
        sync();
        return set.has(c);
      },
      contains(c) { return set.has(c); },
      _setFromString(s) {
        set.clear();
        for (const p of String(s || '').split(/\s+/)) if (p) set.add(p);
        sync();
      },
    };
  };

  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const styleStore = {};
    const style = new Proxy(styleStore, {
      set(t, k, v) { t[k] = v; return true; },
      get(t, k) {
        if (k === 'setProperty') return (p, v) => { t[p] = v; };
        if (k === 'removeProperty') return (p) => { delete t[p]; };
        return t[k] ?? '';
      },
    });
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      parentNode: null,
      parentElement: null,
      children: [],
      childNodes: [],
      style,
      dataset: {},
      hidden: false,
      disabled: false,
      tabIndex: -1,
      value: '',
      scrollTop: 0,
      scrollHeight: 100,
      clientHeight: 100,
      clientWidth: 300,
      offsetWidth: 300,
      offsetHeight: 200,
      offsetLeft: 0,
      offsetTop: 0,
      isConnected: false,
      _id: '',
      _className: '',
      _textContent: '',
      _listeners: listeners,
      get id() { return this._id; },
      set id(v) {
        if (this._id && byId.get(this._id) === this) byId.delete(this._id);
        this._id = String(v || '');
        if (this._id) byId.set(this._id, this);
        attrs.set('id', this._id);
      },
      get className() { return this._className; },
      set className(v) { this.classList._setFromString(v); },
      get textContent() {
        if (this.children.length === 0) return this._textContent;
        return this._textContent + this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._textContent = String(v ?? '');
        for (const ch of this.children) { ch.parentNode = null; ch.parentElement = null; ch.isConnected = false; }
        this.children.length = 0;
        this.childNodes.length = 0;
      },
      get firstElementChild() { return this.children[0] || null; },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') this.id = val;
        if (key === 'class') this.className = val;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = val;
        }
      },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete this.dataset[camel];
        }
      },
      appendChild(ch) {
        if (!ch || typeof ch !== 'object') return ch;
        if (ch.parentNode && ch.parentNode !== this) ch.parentNode.removeChild?.(ch);
        if (!this.children.includes(ch)) {
          this.children.push(ch);
          this.childNodes.push(ch);
        }
        ch.parentNode = this;
        ch.parentElement = this;
        const markConn = (n, val) => {
          n.isConnected = val;
          for (const sub of n.children || []) markConn(sub, val);
        };
        markConn(ch, this.isConnected);
        return ch;
      },
      append(...items) { for (const it of items) if (it && typeof it === 'object') this.appendChild(it); },
      insertBefore(ch, ref) {
        if (!ch) return ch;
        if (ch.parentNode) ch.parentNode.removeChild?.(ch);
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) {
          this.children.splice(idx, 0, ch);
          this.childNodes.splice(idx, 0, ch);
        } else {
          this.children.push(ch);
          this.childNodes.push(ch);
        }
        ch.parentNode = this;
        ch.parentElement = this;
        ch.isConnected = this.isConnected;
        return ch;
      },
      removeChild(ch) {
        const idx = this.children.indexOf(ch);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          this.childNodes.splice(idx, 1);
          ch.parentNode = null;
          ch.parentElement = null;
          ch.isConnected = false;
        }
        return ch;
      },
      remove() { if (this.parentNode) this.parentNode.removeChild(this); },
      replaceChildren(...items) {
        for (const ch of [...this.children]) this.removeChild(ch);
        this._textContent = '';
        for (const it of items) {
          if (typeof it === 'string') this._textContent += it;
          else if (it && typeof it === 'object') this.appendChild(it);
        }
      },
      contains(target) {
        if (!target) return false;
        if (target === this) return true;
        return this.children.some((c) => c.contains?.(target));
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
      dispatch(type, ev) {
        for (const fn of [...(listeners.get(type) || [])]) fn(ev);
      },
      focus() { doc.activeElement = this; },
      blur() { if (doc.activeElement === this) doc.activeElement = null; },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: this.offsetWidth || 300, bottom: this.offsetHeight || 200, width: this.offsetWidth || 300, height: this.offsetHeight || 200 };
      },
      matches(sel) {
        if (!sel || typeof sel !== 'string') return false;
        for (const part of sel.split(',').map((s) => s.trim()).filter(Boolean)) {
          if (part.startsWith('.')) {
            if (part.slice(1).split('.').every((c) => this.classList.contains(c))) return true;
          } else if (part.startsWith('#')) {
            if (this.id === part.slice(1)) return true;
          } else if (part.startsWith('[') && part.endsWith(']')) {
            const inner = part.slice(1, -1);
            const eq = inner.indexOf('=');
            if (eq < 0) { if (this.hasAttribute(inner)) return true; }
            else {
              const k = inner.slice(0, eq).trim();
              const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
              if (this.getAttribute(k) === v) return true;
            }
          } else if (this.tagName === part.toUpperCase()) {
            return true;
          }
        }
        return false;
      },
      closest(sel) {
        let cur = this;
        let depth = 0;
        while (cur && depth < 128) {
          if (cur.matches?.(sel)) return cur;
          cur = cur.parentNode;
          depth += 1;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel.startsWith(':scope > ')) {
              if (ch.matches?.(sel.slice(9))) out.push(ch);
              continue;
            }
            if (ch.matches?.(sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    node.classList = makeClassList(node);
    return node;
  };

  const root = makeNode('html');
  root.isConnected = true;
  const head = makeNode('head');
  const body = makeNode('body');
  root.appendChild(head);
  root.appendChild(body);
  const docListeners = new Map();
  const doc = {
    documentElement: root,
    head,
    body,
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    getElementById: (id) => byId.get(id) || null,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { docListeners.get(type)?.delete(fn); },
    _docListeners: docListeners,
  };
  const winListeners = new Map();
  let rafSeq = 0;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: doc,
    _winListeners: winListeners,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    requestAnimationFrame() { rafSeq += 1; return rafSeq; },
    cancelAnimationFrame() {},
    setTimeout(fn) { return setTimeout(fn, 0); },
    clearTimeout(id) { clearTimeout(id); },
    setInterval(fn, ms) { return setInterval(fn, ms); },
    clearInterval(id) { clearInterval(id); },
  };
  const el = (tag, props = {}, ...children) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') n.className = v;
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          n.dataset[dk] = String(dv);
          n.setAttribute(`data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(dv));
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        n.addEventListener(k.slice(2), v);
        n[k] = v;
      } else if (k === 'hidden' || k === 'disabled') {
        n[k] = Boolean(v);
      } else {
        n.setAttribute(k, String(v));
      }
    }
    for (const ch of children.flat()) {
      if (ch == null || ch === false) continue;
      if (typeof ch === 'string' || typeof ch === 'number') n.textContent += String(ch);
      else n.appendChild(ch);
    }
    return n;
  };
  return { doc, win, el, root, body };
}

test('EGDeskOntologyMapV2: NFC/NFD dedup, prototype-key IDs, throwing splitTextBySearchQuery', () => {
  const nfcTitle = '운영 서버 배포 규칙'.normalize('NFC');
  const nfdTitle = '운영 서버 배포 규칙'.normalize('NFD');
  const used = Ontology.extractUsedMemoriesFromRun({
    usedMemories: [
      { id: 'ontology:n1', nodeId: 'n1', kind: 'fact', title: nfcTitle },
      { id: 'ontology:n2', nodeId: 'n2', kind: 'fact', title: nfdTitle },
    ],
  });
  assert.equal(used.length, 1);

  const hostileText = { toString() { throw new Error('hostile toString'); } };
  assert.deepEqual(Ontology.splitTextBySearchQuery(hostileText, '규칙'), []);

  const graph = {
    nodes: [
      { id: '__proto__', type: 'world_subject', label: '프로토 주제' },
      { id: 'toString', type: 'fact', subjectId: '__proto__', label: '프로토 사실', timeSlice: 'present' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    membrainLog: [],
  };
  const world = Ontology.buildOntologyWorldModel(graph);
  assert.ok(world.subjects.some((s) => s.id === '__proto__'));
  const md = Ontology.formatAllMemoriesMarkdown(graph);
  assert.ok(md.includes('프로토 주제'));
  assert.ok(!md.includes('native code'));
});

test('EGDeskOntologyMapV2: prohibited/tombstone cache invalidation, Korean NFD tombstone, direct export guards', () => {
  const g = {
    nodes: [
      { id: 'topic-safe', type: 'world_subject', label: '정상 주제' },
      { id: 'fact-safe', type: 'fact', subjectId: 'topic-safe', label: '정상 사실' },
      { id: 'topic-secret', type: 'world_subject', label: '비밀 주제' },
      { id: 'fact-secret', type: 'fact', subjectId: 'topic-secret', label: '비밀 사실' },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    membrainLog: [],
  };
  const v1 = Ontology.buildOntologyVisualGraphModel(g, { width: 920, height: 420 });
  assert.ok(v1.nodes.some((n) => n.id === 'topic-secret'));
  g.nodes[2].doNotRemember = true;
  g.tombstones = ['topic-secret'];
  const v2 = Ontology.buildOntologyVisualGraphModel(g, { width: 920, height: 420 });
  assert.ok(!v2.nodes.some((n) => n.id === 'topic-secret'));

  const nfcId = '주제-기밀정보'.normalize('NFC');
  const nfdId = '주제-기밀정보'.normalize('NFD');
  const filtered = Ontology.filterProhibitedGraph({
    nodes: [
      { id: 'topic-ok', type: 'world_subject', label: '공개 업무' },
      { id: nfcId, type: 'world_subject', label: '기밀 프로젝트' },
    ],
    tombstones: [nfdId],
    edges: [],
    snapshots: [],
    occurrences: [],
    membrainLog: [],
  });
  assert.ok(!filtered.nodes.some((n) => n.id === nfcId));

  assert.equal(Ontology.formatSingleMemoryCopyText({ title: '절대 노출 금지', doNotRemember: true }, '비밀'), '');
  const fakeHvm = {
    topics: [{ id: 't1', label: '주제1' }],
    focusedTopic: {
      id: 't1',
      label: '주제1',
      slices: [{ slice: 'present', entries: [{ id: 'f1', title: '절대금지내용', forbidden: true }, { id: 'f2', title: '정상내용' }] }],
      extras: [{ id: 'x1', title: '숨김메모', doNotRemember: true }],
    },
  };
  const mdOut = Ontology.formatSubjectMemoryMarkdown(fakeHvm, 't1');
  assert.ok(!mdOut.includes('절대금지내용'));
  assert.ok(!mdOut.includes('숨김메모'));
  const briefOut = Ontology.buildSubjectVisualBrief(fakeHvm, 't1');
  assert.ok(briefOut && !JSON.stringify(briefOut).includes('절대금지내용'));
  assert.ok(!JSON.stringify(briefOut).includes('숨김메모'));
});

test('EGDeskOntologyMapV2: non-finite geometry/Date/radii & throwing graph getters', () => {
  assert.equal(Ontology.fitOntologyCardWidth({ width: Infinity }, { width: 1000 }, { zoom: 1 }), null);
  assert.equal(Ontology.fitOntologyCardWidth({ width: 900 }, { width: 1000 }, { zoom: Infinity }), null);
  assert.ok(Number.isFinite(Ontology.resolveOntologyGraphLabelY({ radius: Infinity })));
  assert.ok(!Ontology.formatHumanTime(1e20, Date.now()).includes('NaN'));

  const timeline = Ontology.buildResourceTimelineModel({
    nodes: [
      null,
      { id: 'res-1', type: 'resource', ephemeralResourceProjection: true, label: '크레딧', isPaidCredit: true, resetsAt: 1e20, remainingPct: 80 },
    ],
  });
  assert.ok(timeline && typeof timeline === 'object');

  const hostileNode = { id: 'n-hostile', type: 'project' };
  Object.defineProperty(hostileNode, 'label', { enumerable: true, get() { throw new Error('hostile getter'); } });
  const hostileGraph = {
    nodes: [{ id: 'n-ok', type: 'project', label: '정상 주제' }, hostileNode],
    edges: [],
    snapshots: [],
    occurrences: [],
    membrainLog: [],
  };
  Object.defineProperty(hostileGraph, 'prohibitions', { enumerable: true, get() { throw new Error('hostile proh'); } });
  const world = Ontology.buildOntologyWorldModel(hostileGraph);
  assert.ok(Array.isArray(world.subjects));
  const vg = Ontology.buildOntologyVisualGraphModel(hostileGraph);
  assert.ok(Array.isArray(vg.nodes));
});

test('EGDeskOntologyMapV2: Gate 120 secret masking (NFC+NFD) + BiDi/surrogate + formatAllMemoriesMarkdown < 10ms perf', () => {
  const nfdPw = '비밀번호'.normalize('NFD');
  const secretGraph = {
    nodes: [
      { id: 's1', type: 'project', label: '운영\u202E서버' },
      {
        id: 'f1',
        type: 'fact',
        subjectId: 's1',
        label: `키 sk-live-secret1234567890abcdef 토큰 Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig1234 ${nfdPw}: mySecret999`,
        timeSlice: 'present',
      },
      {
        id: 'f2',
        type: 'fact',
        subjectId: 's1',
        label: '사용량 13,579토큰: PG / 3.4k토큰: PG / 10만토큰: PG',
        timeSlice: 'present',
      },
    ],
    edges: [],
    snapshots: [],
    occurrences: [],
    membrainLog: [],
  };
  const md = Ontology.formatSubjectMemoryMarkdown(secretGraph, 's1');
  assert.ok(!md.includes('sk-live-secret1234567890abcdef'));
  assert.ok(!md.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!md.includes('mySecret999'));
  assert.ok(!BIDI_CTRL_RE.test(md));
  assert.ok(md.includes('13,579토큰: PG'));
  assert.ok(md.includes('3.4k토큰: PG'));
  assert.ok(md.includes('10만토큰: PG'));

  const single = Ontology.formatSingleMemoryCopyText({
    title: `테스트 ${'가'.repeat(235)}😀비밀 ghp${'_'}abcdefghijklmnopqrstuvwxyz123456`,
  }, '주제\u202E');
  assert.ok(!single.includes('ghp_' + 'abcdefghijklmnopqrstuvwxyz123456'));
  assert.ok(!BIDI_CTRL_RE.test(single));
  assert.ok(!LONE_SURROGATE_RE.test(single));

  const talk = Ontology.buildMemoryTalkPrompt({
    action: 'correct',
    topicLabel: '서버\u202E',
    title: 'https://admin:hunter2@api.internal/v1 접속정보',
  });
  assert.ok(!talk.promptText.includes('hunter2'));
  assert.ok(!BIDI_CTRL_RE.test(talk.promptText));

  // Performance budget guard (25 topics / 120 facts)
  const nodes = [];
  for (let t = 0; t < 25; t += 1) {
    nodes.push({ id: `perf-t${t}`, type: 'world_subject', label: `주제 ${t}` });
    for (let f = 0; f < 5; f += 1) {
      nodes.push({ id: `perf-f${t}-${f}`, type: 'fact', subjectId: `perf-t${t}`, label: `사실 내용 ${t}-${f}`, timeSlice: 'present' });
    }
  }
  const perfGraph = { nodes, edges: [], snapshots: [], occurrences: [], membrainLog: [] };
  Ontology.formatAllMemoriesMarkdown(perfGraph); // warm-up
  const t0 = performance.now();
  const out = Ontology.formatAllMemoriesMarkdown(perfGraph);
  const elapsed = performance.now() - t0;
  assert.ok(out.length > 500);
  assert.ok(elapsed < 50, `formatAllMemoriesMarkdown unexpectedly slow: ${elapsed.toFixed(2)}ms`);
});

test('EGDeskChatState: prototype-key lookups, NFC/NFD threadDrafts, corrupt pages, pinned nativeBindingHeld, Gate 120 secrets', () => {
  const res = Chat.normalizeContextResolution({
    policy: 'suggest-only',
    resolutionId: '11111111-2222-3333-4444-555555555555',
    board: { boardId: 'b1', matchedBy: 'toString' },
    candidates: [{ ref: 'card-1', kind: 'toString', reasons: ['constructor'] }],
  });
  assert.equal(res.board, null);
  assert.equal(res.candidates.length, 0);
  assert.equal(Chat.contextReasonText(['toString']), '');
  assert.equal(Chat.contextBoardText({ matchedBy: 'constructor' }), null);
  assert.equal(Chat.contextResolverErrorText('toString'), null);

  const gate = Chat.taskGateView({ gateId: 'g1', kind: 'task', taskId: 'toString', status: 'waiting' }, { taskNames: {} });
  assert.ok(!gate.text.includes('native code'));

  const nfcId = '회의방-1'.normalize('NFC');
  const nfdId = '회의방-1'.normalize('NFD');
  const recs = Chat.extractLegacyChatRecords({
    chat: {
      threads: [{ id: nfcId, title: '회의', messages: [] }, { id: 'toString', title: 'P', messages: [] }],
      threadDrafts: { [nfdId]: '한글 초안' },
    },
  });
  assert.equal(recs.find((r) => r.clientThreadId === nfcId)?.draft, '한글 초안');
  assert.equal(recs.find((r) => r.clientThreadId === 'toString')?.draft, '');

  const norm = Chat.normalizeLocalHistoryPage({
    protocolVersion: 1,
    thread: { clientThreadId: 't1', localConversationId: 'lc1' },
    messages: [null, { id: 'm1', role: 'user', content: 'hi' }],
    runs: [null, { localRunId: 'r1', pendingApprovals: 'invalid' }],
    events: [null, { seq: 1, event: 'run.started', details: {} }],
  }, 't1');
  assert.equal(norm.messages.length, 1);

  assert.ok(Chat.hydrateLocalChatThread(
    { id: 't1', messages: [null, { id: 'm1', role: 'user', content: 'hi' }], localRuns: [null] },
    { clientThreadId: 't1', localConversationId: 'lc1', messages: [null], runs: [null] },
  ));
  assert.equal(Chat.canAdmitChatEvent(Chat.createChatProtocolState(), [null], { conversationId: 'c1' }), false);
  assert.equal(Chat.findForkSourceThread([null], { conversationId: 'c1' }), null);
  assert.equal(Chat.formatResetClock(1e20, Date.now()), null);
  assert.ok(!Chat.computerUseView({ computerUse: { calls: 1, lastAt: 1e20 } }).text.includes('NaN'));

  const hostileThread = { id: 't1' };
  Object.defineProperty(hostileThread, 'bad', { enumerable: true, get() { throw new Error('boom'); } });
  assert.ok(Chat.compactDeskChatForRecord({ chat: { threads: [hostileThread] } }).chat);

  // Pinned quarantine contract: canKeepResultCard === false when nativeBindingHeld(thread) is true
  assert.equal(
    Chat.canKeepResultCard(
      { id: 't1', conversationId: null, retainedNativeBinding: { conversationId: 'conv-1' } },
      { id: 'm1', role: 'assistant', status: 'complete', content: 'answer' },
    ),
    false,
  );

  const n1 = Chat.runErrorNotice(`Failed: Bearer sk-live-secret1234567890abcdef https://u:hunter2@api.test ${'비밀번호'.normalize('NFD')}: mySecret999`);
  assert.ok(!n1.text.includes('sk-live-secret1234567890abcdef'));
  assert.ok(!n1.text.includes('hunter2'));
  assert.ok(!n1.text.includes('mySecret999'));
  const n2 = Chat.runErrorNotice({ code: 'UNKNOWN', message: 'Upstream ghp_' + 'abcdefghijklmnopqrstuvwxyz123456 failed' });
  assert.ok(!n2.text.includes('ghp_' + 'abcdefghijklmnopqrstuvwxyz123456'));
  const nGate = Chat.runErrorNotice('13,579토큰: PG / 3.4k토큰: PG / 10만토큰: PG 처리 완료');
  assert.ok(nGate.text.includes('13,579토큰: PG') && nGate.text.includes('3.4k토큰: PG') && nGate.text.includes('10만토큰: PG'));
  const op = Chat.chatOperationalNotice('오류: API_KEY=supersecret999999 발생');
  assert.ok(!op.text.includes('supersecret999999') && !(op.detail && op.detail.includes('supersecret999999')));

  const restored = Chat.restoreResultCardRecord({
    version: 1,
    title: `${'가'.repeat(79)}😀\u202E제목`,
    text: `${'a'.repeat(Chat.RESULT_CARD_TEXT_LIMIT - 1)}😀tail`,
    source: { threadId: 't1', messageId: 'm1', threadTitle: '방\u202E이름', author: '봇\u202E' },
  });
  assert.ok(restored);
  assert.ok(!BIDI_CTRL_RE.test(restored.title));
  assert.ok(!BIDI_CTRL_RE.test(restored.source.threadTitle));
  assert.ok(!LONE_SURROGATE_RE.test(restored.title));
  assert.ok(!LONE_SURROGATE_RE.test(restored.text));
});

test('EGDeskSurfaceState: prototype keys, regex injection, throwing snapshots, Gate 120 secrets, BiDi/surrogate', () => {
  const rows = Surface.browserAgentTimelineRows([{
    id: 'r1',
    action: { type: 'toString', direction: 'constructor', key: 'valueOf', waitFor: 'toString' },
    target: { role: 'toString', tag: 'constructor', label: 'ok' },
    outcome: 'confirmed',
  }]);
  assert.equal(rows.length, 1);
  assert.ok(!String(rows[0].action).includes('native code'));
  assert.ok(!String(rows[0].target).includes('native code'));

  const classified = Surface.classifyBoardPlace(
    { id: 'b1', title: '보드' },
    { topics: [{ title: '주제A', timeSlice: 'toString' }, { title: '주제B', label: 'bad([regex*' }] },
  );
  assert.equal(classified.topics.length, 2);

  const switcher = Surface.buildLightweightPlaceSwitcherModel({
    entries: [null, { id: 'toString', title: '보드T' }],
    placeTopicsByBoard: {},
  });
  assert.equal(switcher.rows.length, 1);
  assert.equal(switcher.rows[0].topicSummary, '');

  const hostileSnap = { cards: [], shapes: [] };
  Object.defineProperty(hostileSnap, 'agenda', { enumerable: true, get() { throw new Error('hostile agenda'); } });
  const rec1 = Surface.recoverDeskSnapshot(hostileSnap, () => true);
  assert.deepEqual({ restored: rec1.restored, protected: rec1.protected }, { restored: false, protected: true });

  const validSnap = { agenda: { id: 'a1' }, cards: [], shapes: [] };
  const rec2 = Surface.recoverDeskSnapshot(validSnap, () => { throw null; });
  assert.equal(rec2.protected, true);
  const rec3 = Surface.recoverDeskSnapshot(validSnap, () => { throw new Error('Bearer sk-live-secret1234567890abcdef'); });
  assert.ok(!String(rec3.reason || '').includes('sk-live-secret1234567890abcdef'));

  const ov = Surface.landmarkRectOverlapPx({ x: Infinity, y: 0, width: 100, height: 100 }, { x: 0, y: 0, width: 100, height: 100 });
  assert.equal(ov.area, 0);
  assert.ok(Array.isArray(Surface.resolveLandmarkRailClearance([null, { id: 't1', x: 0, y: 0, width: 50, height: 50 }], [{ x: 0, y: 0, width: 20, height: 100 }])));
  assert.ok(Array.isArray(Surface.resolveLandmarkMarkerPlacements([null, { id: 'm1', x: 0, y: 0, width: 20, height: 20 }], [])));
  assert.ok(Array.isArray(Surface.resolveLandmarkBoardLabelPlacements([null, { id: 'l1', rect: { x: 0, y: 0, width: 40, height: 20 } }], [])));
  assert.ok(Array.isArray(Surface.resolveFocusQuietBoardLabelPlacements([null, { id: 'f1', rect: { x: 0, y: 0, width: 40, height: 20 } }], [])));

  const bn = Surface.bridgeConnectionNotice({
    connected: false,
    failures: 5,
    error: 'Auth fail Bearer sk-live-secret1234567890abcdef 비밀번호: mySecret999 13,579토큰: PG',
    bridge: { startedAt: 1e20 },
  });
  const bnText = bn.details.join('\n');
  assert.ok(!bnText.includes('sk-live-secret1234567890abcdef'));
  assert.ok(!bnText.includes('mySecret999'));
  assert.ok(bnText.includes('13,579토큰: PG'));

  const term = Surface.extractTerminalLandmark({
    bufferText: [
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig1234',
      'ghp_' + 'abcdefghijklmnopqrstuvwxyz123456',
      '비밀번호: mySecret999',
      '$ echo "13,579토큰: PG"',
    ].join('\n'),
  });
  const termAll = `${term.prompt}\n${term.lines.map((l) => l.text).join('\n')}`;
  assert.ok(!termAll.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!termAll.includes('ghp_' + 'abcdefghijklmnopqrstuvwxyz123456'));
  assert.ok(!termAll.includes('mySecret999'));
  assert.ok(termAll.includes('13,579토큰: PG'));

  const lbl = Surface.normalizeCanvasLabelText(`${'a'.repeat(9)}😀\u202Eb`, 10);
  assert.ok(!BIDI_CTRL_RE.test(lbl) && !LONE_SURROGATE_RE.test(lbl));
  const proj = Surface.boardProjectReference({ projectId: 'p1', title: `${'a'.repeat(119)}😀\u202E` });
  assert.ok(!BIDI_CTRL_RE.test(proj.title) && !LONE_SURROGATE_RE.test(proj.title));
});

test('EGDeskBriefSpatialCanvas: prototype keys, unsafe URL filtering, throwing SSE getters, BiDi/surrogate, dispose & IME', () => {
  const plan = BriefSpatial.projectBriefToSpatialPlan({
    id: 'brief-proto',
    title: '브리프',
    blocks: [
      { id: 'b1', type: 'toString' },
      { id: 'b2', type: 'flow', title: '흐름', nodes: [{ id: 'n1', label: 'A', kind: 'toString' }, { id: 'n2', label: 'B', kind: 'constructor' }], edges: [{ from: 'n1', to: 'n2' }] },
      { id: 's1', type: 'spotlight', targets: [{ label: 'X', urlMatch: 'javascript:alert(1)' }, { label: 'Y', urlMatch: 'data:text/html,1' }] },
    ],
  }, {
    openCanvasCards: [
      { id: 'c-js', kind: 'toString', url: 'javascript:alert(1)', title: 'JS', geometry: { x: 0, y: 0, width: 200, height: 150 } },
      { id: 'c-file', kind: 'browser', url: 'file:///etc/passwd', title: 'File', geometry: { x: 0, y: 0, width: 200, height: 150 } },
      { id: 'c-chrome', kind: 'browser', url: 'chrome://browser/content/', title: 'Chrome', geometry: { x: 0, y: 0, width: 200, height: 150 } },
    ],
  });
  for (const n of plan.nodes) assert.ok(!String(n.title || '').includes('native code'));
  const spot = plan.nodes.find((n) => n.blockId === 's1');
  assert.ok(!spot.cardRefs.some((r) => /(?:javascript|data):/i.test(String(r.urlMatch || ''))));

  const hostileBrief = { id: 'b-hostile' };
  Object.defineProperty(hostileBrief, 'title', { enumerable: true, get() { throw new Error('sse boom'); } });
  Object.defineProperty(hostileBrief, 'blocks', { enumerable: true, get() { throw new Error('blocks boom'); } });
  assert.ok(Array.isArray(BriefSpatial.projectBriefToSpatialPlan(hostileBrief, null).nodes));
  assert.ok(BriefSpatial.buildSpatialBriefChatPrompt(hostileBrief).length > 0);

  const bidiPlan = BriefSpatial.projectBriefToSpatialPlan({
    id: 'b-bidi',
    title: `${'가'.repeat(139)}😀\u202E제목`,
    blocks: [{ id: 'h1', type: 'hero', headline: '헤드\u202E라인' }],
  });
  assert.ok(!BIDI_CTRL_RE.test(bidiPlan.frame.title) && !LONE_SURROGATE_RE.test(bidiPlan.frame.title));
  assert.ok(!BIDI_CTRL_RE.test(bidiPlan.nodes[0].title));

  const { doc, body } = makeMiniDom();
  const ctrl = BriefSpatial.createSpatialBriefController({ doc, worldLayer: body });
  const protoRes = ctrl.expand({ id: '__proto__', title: 'Proto', blocks: [{ id: 'b1', type: 'hero', headline: 'H' }] });
  const st = ctrl.getState();
  assert.ok(Object.hasOwn(st.nodesByBrief, protoRes.briefId) && Object.hasOwn(st.frameBounds, protoRes.briefId));

  const hostileIdBrief = {};
  Object.defineProperty(hostileIdBrief, 'id', { enumerable: true, get() { throw new Error('id boom'); } });
  assert.ok(ctrl.update(hostileIdBrief).plan);

  ctrl.expand({ id: 'b-tour', title: 'Tour', blocks: [{ id: 'b1', type: 'hero', headline: 'S1' }, { id: 'b2', type: 'callout', title: 'S2', body: 'B' }] });
  ctrl.startTour('b-tour');
  const before = ctrl.getTourState('b-tour').stepIndex;
  for (const fn of [...(doc._docListeners.get('keydown') || [])]) {
    fn({ key: 'ArrowRight', which: 229, keyCode: 0, isComposing: false, preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(ctrl.getTourState('b-tour').stepIndex, before);

  ctrl.dispose();
  assert.equal(body.children.length, 0);
  assert.equal(doc._docListeners.get('keydown')?.size || 0, 0);
  // Pinned reusability contract: re-expanding after dispose() starts fresh with 0 stale card-ref edges
  const reExp = ctrl.expand({ id: 'b-after', title: 'After', blocks: [{ id: 'b1', type: 'hero', headline: 'H' }] });
  assert.equal(reExp.ok, true);
  assert.equal(reExp.plan.edges.filter((e) => e.kind === 'card-ref').length, 0);
  ctrl.dispose();
});

test('EGDeskCardChromeLayer & EGDeskCardChromeOverlays: prototype kinds, BiDi, non-finite rects, post-destroy blocks', () => {
  assert.equal(ChromeLayer.extractCardTitle(null, 'toString'), '');
  const { doc, win, root, body } = makeMiniDom();
  root.classList.add('egd-design-virtual');
  const card = doc.createElement('div');
  card.className = 'egd-canvas-card';
  const titleNode = doc.createElement('span');
  titleNode.className = 'egd-chat-card-title';
  titleNode.textContent = '채팅\u202E방\u0007\u009B제목';
  card.appendChild(titleNode);
  assert.ok(!BIDI_CTRL_RE.test(ChromeLayer.extractCardTitle(card, 'chat')));

  const infCard = { getBoundingClientRect: () => ({ left: 0, top: 0, width: Infinity, height: 200 }) };
  assert.equal(ChromeLayer.computeCardScreenRect(infCard), null);
  assert.equal(ChromeLayer.readOccluderScreenRect(infCard), null);
  assert.equal(ChromeLayer.computeChromeLayoutState({ left: NaN, top: NaN, right: NaN, bottom: NaN, width: 300, height: 200 }).visible, false);
  const resized = ChromeLayer.computeResizedWorldRect({ left: 10, top: 20, width: 400, height: 300 }, { right: true, bottom: true }, NaN, Infinity);
  assert.ok(Number.isFinite(resized.width) && Number.isFinite(resized.height));

  const viewport = doc.createElement('div');
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  body.appendChild(viewport);
  const chromeCtrl = ChromeLayer.createCardChromeLayerController({
    window: win,
    document: doc,
    viewport,
    layer,
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    initialEnabled: true,
  });
  chromeCtrl.destroy();
  assert.equal(chromeCtrl.isEnabled(), false);
  chromeCtrl.setFocusTabPolicyEnabled(true);
  chromeCtrl.setLowZoomGripHybrid(true);
  chromeCtrl.setTopClampEnabled(true);
  assert.equal(root.hasAttribute(ChromeLayer.CARD_CHROME_LAYER_ROOT_ATTR), false);
  assert.equal(chromeCtrl.host._listeners.get('focusin')?.size || 0, 0);

  // Overlays
  assert.equal(ChromeOverlays.computeOverlayCardScreenRect(infCard), null);
  assert.equal(ChromeOverlays.computeScrollRailScreenGeometry({ style: {} }, { left: 0, top: 0, width: 1280, height: 720 }, { pan: { x: 0, y: 0 }, zoom: 1 }, { screenRect: { left: NaN, top: 0, right: NaN, bottom: 200, width: 300, height: 200 } }), null);
  assert.equal(ChromeOverlays.isCardVisibleEnoughForQuickbar({ left: -Infinity, top: 0, right: Infinity, bottom: 100, width: Infinity, height: 100 }, 1280, 720), false);
  assert.equal(ChromeOverlays.computeQuickbarPlacement({ left: NaN, top: NaN, right: NaN, bottom: NaN, width: 300, height: 200 }), null);
  const occ = ChromeOverlays.computeOverlayElementOcclusion({ card: {}, z: 1, order: 0 }, { left: 0, top: 0, width: Infinity, height: 100 }, [], { computeOcclusion: () => { throw new Error('must not run'); } });
  assert.deepEqual(occ, { region: null, holes: [], clipPath: '', occluded: false });

  const chromeHost = doc.createElement('div');
  viewport.appendChild(chromeHost);
  let railEvents = 0;
  const ovCtrl = ChromeOverlays.createCardChromeOverlaysController({
    window: win,
    document: doc,
    viewport,
    layer,
    chromeLayerHost: chromeHost,
    state: { pan: { x: 0, y: 0 }, zoom: 1 },
    onRailHostChange: () => { railEvents += 1; },
    initialEnabled: true,
  });
  ovCtrl.destroy();
  railEvents = 0;
  assert.equal(ovCtrl.setEnabled(true), false);
  assert.equal(ovCtrl.isEnabled(), false);
  assert.equal(railEvents, 0);
});

test('EGDeskSideDock, EGDeskCardScrollRail & EGDeskFocusStage: prototype keys, BiDi/surrogate, NaN/Infinity, IME 229, dispose', () => {
  // SideDock
  assert.ok(!String(SideDock.formatSideDockStackHeaderTitle('제목', 'toString')).includes('native code'));
  const normPrefs = SideDock.normalizeSideDockPrefs(JSON.parse('{"stackWeights":{"__proto__":0.5,"constructor":0.5,"prototype":0.5,"card-a":0.6}}'));
  assert.equal(Object.hasOwn(normPrefs.stackWeights, '__proto__'), false);
  assert.equal(Object.hasOwn(normPrefs.stackWeights, 'constructor'), false);
  assert.equal(Object.hasOwn(normPrefs.stackWeights, 'prototype'), false);
  assert.equal(Object.hasOwn(SideDock.resizeSideDockStackPair({ 'card-a': 0.5 }, 'card-a', 'toString', 0.1), 'toString'), false);
  assert.ok(!BIDI_CTRL_RE.test(SideDock.formatSideDockStackHeaderTitle('파일\u202E.exe\u0007', 'file')));
  assert.equal(SideDock.computeSideDockMenuBounds({ left: 0, right: 400, width: NaN }), null);
  assert.equal(SideDock.sideDockCycleKeyDelta({ altKey: true, code: 'BracketRight', which: 229, isComposing: false, keyCode: 0 }), 0);

  const { doc, win, el, body } = makeMiniDom();
  const dock = SideDock.createSideDock({ window: win, document: doc, el, readPref: () => { throw new Error('corrupt pref'); } });
  assert.equal(dock.getWidth(), SideDock.SIDE_DOCK_DEFAULT_WIDTH);
  assert.equal(dock.restoreSavedSession({ listCards: () => [], retryDelaysMs: [Infinity, NaN] }).restored, 0);
  const cBidi = doc.createElement('div');
  cBidi.id = 'c-bidi';
  body.appendChild(cBidi);
  dock.pinCard(cBidi, { label: `${'가'.repeat(20)}😀\u202E끝` });
  assert.ok(!BIDI_CTRL_RE.test(dock.activeEntry().label) && !LONE_SURROGATE_RE.test(dock.activeEntry().label));
  dock.dispose();

  // ScrollRail
  assert.equal(ScrollRail.projectRailScreenGeometryFromWorld({ left: 0, top: 0, width: Infinity, height: 300 }, { pan: { x: 0, y: 0 }, zoom: Infinity }), null);
  const metrics = ScrollRail.computeRailThumbMetrics({ scrollTop: 0, scrollHeight: Infinity, clientHeight: 100, trackHeight: 200 });
  assert.ok(Number.isFinite(metrics.thumbHeight) && Number.isFinite(metrics.thumbTop));
  assert.equal(ScrollRail.computeRailWorldGeometry({ style: { left: '0px', top: '0px' }, offsetWidth: Infinity, offsetHeight: 240 }), null);

  const layer = doc.createElement('div');
  body.appendChild(layer);
  const sCard = doc.createElement('div');
  sCard.id = 'c-scroll';
  sCard.className = 'egd-canvas-card';
  sCard.style.left = '10px';
  sCard.style.top = '20px';
  sCard.style.width = '300px';
  sCard.style.height = '240px';
  const sTitle = doc.createElement('div');
  sTitle.className = 'egd-card-title';
  sTitle.textContent = `${'가'.repeat(46)}😀\u202E끝`;
  const sBody = doc.createElement('div');
  sBody.className = 'egd-card-body';
  sBody.clientHeight = 200;
  sBody.scrollHeight = 900;
  sCard.append(sTitle, sBody);
  layer.appendChild(sCard);
  const rail = ScrollRail.createDeskCardScrollRailController({
    document: doc,
    window: win,
    layer,
    state: { activeEntityId: 'c-scroll', pan: { x: 0, y: 0 }, zoom: 1 },
  });
  rail.syncImmediate();
  const track = rail.element.querySelector('.egd-card-scroll-rail-track');
  assert.ok(!BIDI_CTRL_RE.test(track.getAttribute('aria-label')) && !LONE_SURROGATE_RE.test(track.getAttribute('aria-label')));
  const prevTop = sBody.scrollTop;
  track.dispatch('keydown', { key: 'ArrowDown', which: 229, keyCode: 0, isComposing: false, preventDefault() {} });
  assert.equal(sBody.scrollTop, prevTop);
  rail.dispose();
  rail.syncGeometry({ cardId: 'c-scroll', left: 100, top: 100, height: 200, zIndex: 40050 });
  assert.equal(rail.element.parentNode, null);

  // FocusStage
  assert.equal(FocusStage.focusSplitPaneKeyTarget({ altKey: true, code: 'Digit1', which: 229, isComposing: false, keyCode: 0 }), null);
  const sw = FocusStage.createFocusCardSwitcher({
    window: win,
    document: doc,
    el,
    listCards: () => [null, { id: 'c1', title: '카드\u202E제목', kindLabel: '종류\u202E' }],
  });
  body.append(sw.buttonEl, sw.menuEl);
  sw.sync({ visible: true, currentTitle: `${'가'.repeat(20)}😀\u202E끝` });
  const swLbl = sw.buttonEl.querySelector('.egd-focus-switcher-label').textContent;
  assert.ok(!BIDI_CTRL_RE.test(swLbl) && !LONE_SURROGATE_RE.test(swLbl));
  assert.equal(sw.open(), true);
  assert.ok(!BIDI_CTRL_RE.test(sw.menuEl.querySelector('.egd-focus-switcher-item-title')?.textContent || ''));
  sw.dispose();

  const split = FocusStage.createFocusSplitControls({
    window: win,
    document: doc,
    el,
    listCandidates: () => [null, { id: 'c2', title: '보조\u202E카드' }],
  });
  body.append(split.buttonEl, split.swapBtnEl, split.menuEl, split.dividerEl);
  split.sync({ visible: true, isSplit: false });
  assert.equal(split.openMenu(), true);
  assert.ok(!BIDI_CTRL_RE.test(split.menuEl.querySelector('.egd-focus-switcher-item-title')?.textContent || ''));
  split.sync({ visible: true, isSplit: true, safeRect: { left: Infinity, width: Infinity }, dividerRect: { left: NaN, top: Infinity, width: NaN, height: 400 } });
  assert.equal(split.dividerEl.hidden, true);
  assert.ok(!String(split.dividerEl.style.left || '').includes('NaN'));
  split.dispose();
});

test('Static hygiene: zero innerHTML/outerHTML/insertAdjacentHTML and zero cross-realm built-in instanceof across all 9 core engines', () => {
  const owned = [
    'EGDeskOntologyMapV2.sys.mjs',
    'EGDeskCardChromeLayer.sys.mjs',
    'EGDeskBriefSpatialCanvas.sys.mjs',
    'EGDeskChatState.sys.mjs',
    'EGDeskSurfaceState.sys.mjs',
    'EGDeskCardChromeOverlays.sys.mjs',
    'EGDeskSideDock.sys.mjs',
    'EGDeskCardScrollRail.sys.mjs',
    'EGDeskFocusStage.sys.mjs',
  ];
  for (const name of owned) {
    const src = fs.readFileSync(path.join(RESOURCES_DIR, name), 'utf8');
    // Strip single-line comments before checking dangerous DOM sinks
    const codeOnly = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\.(?:innerHTML|outerHTML|insertAdjacentHTML)\b/.test(codeOnly), `${name} contains unsafe HTML sink`);
    assert.ok(!/\binstanceof\s+(?:Array|Map|Set|Error|Date|RegExp)\b/.test(codeOnly), `${name} contains cross-realm built-in instanceof`);
  }
});
