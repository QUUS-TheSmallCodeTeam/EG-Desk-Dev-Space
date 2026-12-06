// Round y O-24 acceptance and regression tests (O-1 audit P3-01, P3-02):
// - P3-01: Returning to the original chat card via "원래 대화로 가기" / openSource
//   automatically dismisses the floating "대화로 돌아가기" return cue (#egd-chat-return).
// - P3-02a: Board topic chips (.egd-board-region-topic) keep a visible token-only
//   chip boundary (border, background, border-radius, padding) distinct from metadata text.
// - P3-02b: Map V2 change log section toggle button reflects expand/collapse state
//   ("펼치기" / "접기") instead of duplicating the "변경 로그" heading label.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as ChatCanvasLinks from '../overlay/resources/EGDeskChatCanvasLinks.sys.mjs';
import {
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { createOntologyZone } from '../overlay/resources/surface/EGDeskSurfaceOntology.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
const SURFACE_JS = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const SURFACE_CSS = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const ONTOLOGY_MJS = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8').replace(/\r\n/g, '\n');

const FAKE_PROFILE = 'a'.repeat(64);
const FAKE_TOKEN = 'b'.repeat(64);

function okJsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => (String(k).toLowerCase() === 'x-egdesk-ontology-profile' ? FAKE_PROFILE : 'application/json') },
    json: async () => payload,
  };
}

function extractFunction(src, name) {
  const marker = `  function ${name}(`;
  const start = src.indexOf(marker);
  assert.ok(start > 0, `missing function ${name}`);
  const end = src.indexOf('\n  }\n', start);
  assert.ok(end > start, `missing closing brace for ${name}`);
  return src.slice(start, end + 4);
}

function makeClassList(node) {
  const split = () => String(node.className || '').split(/\s+/).filter(Boolean);
  return {
    add(...names) {
      const s = new Set(split());
      for (const n of names) if (n) s.add(n);
      node.className = [...s].join(' ');
    },
    remove(...names) {
      const s = new Set(split());
      for (const n of names) s.delete(n);
      node.className = [...s].join(' ');
    },
    contains(name) { return split().includes(name); },
    toggle(name, force) {
      const has = split().includes(name);
      const want = force === undefined ? !has : Boolean(force);
      if (want) this.add(name); else this.remove(name);
      return want;
    },
  };
}

class FakeElement {
  constructor(tagName, props = {}, children = []) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.id = '';
    this.className = '';
    this.dataset = {};
    this.attrs = {};
    this.style = {};
    this.children = [];
    this.listeners = new Map();
    this.parentNode = null;
    this.isConnected = true;
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.clientWidth = 1150;
    this._text = '';
    this.classList = makeClassList(this);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') this.className = String(v);
      else if (k === 'data' && typeof v === 'object') Object.assign(this.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(this.style, v);
      else if (k === 'id') { this.id = String(v); this.attrs.id = String(v); }
      else if (k.startsWith('on') && typeof v === 'function') this.addEventListener(k.slice(2).toLowerCase(), v);
      else this.setAttribute(k, v);
    }
    for (const child of children.flat()) this.appendChild(child);
  }
  setAttribute(k, v) {
    if (k === 'class') { this.className = String(v); return; }
    if (k === 'id') this.id = String(v);
    if (k === 'hidden') this.hidden = true;
    this.attrs[k] = String(v);
  }
  getAttribute(k) {
    if (k === 'class') return this.className;
    return k in this.attrs ? this.attrs[k] : null;
  }
  removeAttribute(k) {
    if (k === 'hidden') this.hidden = false;
    delete this.attrs[k];
  }
  addEventListener(type, fn, opts) {
    let list = this.listeners.get(type);
    if (!list) { list = []; this.listeners.set(type, list); }
    list.push(fn);
    if (opts && typeof opts === 'object' && opts.signal) {
      opts.signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
    }
  }
  removeEventListener(type, fn) {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    const list = [...(this.listeners.get(ev.type) || [])];
    for (const fn of list) fn(ev);
    return true;
  }
  appendChild(child) {
    if (child === null || child === undefined || child === false) return child;
    if (typeof child === 'string' || typeof child === 'number') {
      this.children.push({ nodeType: 3, textContent: String(child), parentNode: this });
      return child;
    }
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }
  append(...kids) { for (const k of kids) this.appendChild(k); }
  insertBefore(child, ref) {
    if (!child) return child;
    child.parentNode = this;
    child.isConnected = true;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
    this.isConnected = false;
  }
  get textContent() {
    if (!this.children.length) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.children = [];
    this._text = String(v ?? '');
  }
  querySelectorAll(sel) {
    const out = [];
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    const walk = (n) => {
      if (!n || n.nodeType === 3) return;
      if (cls && n.classList?.contains?.(cls)) out.push(n);
      for (const c of n.children || []) walk(c);
    };
    for (const c of this.children) walk(c);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) {
    const cls = sel.startsWith('.') ? sel.slice(1) : null;
    for (let cur = this; cur; cur = cur.parentNode) {
      if (cls && cur.classList?.contains?.(cls)) return cur;
    }
    return null;
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
  focus() { if (globalThis.document) globalThis.document.activeElement = this; }
  scrollIntoView() {}
}

function makeFakeDoc() {
  const root = new FakeElement('html');
  const findById = (node, id) => {
    if (!node || node.nodeType === 3) return null;
    if (node.id === id) return node;
    for (const c of node.children || []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };
  return {
    documentElement: root,
    activeElement: null,
    getElementById: (id) => findById(root, id),
    createElement: (tag) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {},
  };
}

function findAll(root, pred, out = []) {
  if (!root || root.nodeType === 3) return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}

function byTest(root, testid) {
  return findAll(root, (n) => n.dataset?.testid === testid);
}

function click(node) {
  node.dispatchEvent({ type: 'click', target: node, currentTarget: node, stopPropagation() {}, preventDefault() {} });
}

function makeSampleGraph() {
  const convId = 'conv-o24-chat-236';
  const answerId = 'ans-o24-turn-1';
  return {
    schemaVersion: 3,
    mapV2: true,
    windowLog: true,
    factSplit: true,
    referenceEdges: [],
    nodes: [
      { id: 'company-server', type: 'subject', label: '회사 서버', layer: 'physical' },
      { id: 'ram', type: 'concept', label: 'RAM', layer: 'physical' },
      {
        id: 'fact-ram-64',
        type: 'fact',
        label: '사무실 서버 메모리를 64GB로 늘렸어.',
        displayFact: '사무실 서버의 RAM을 64GB로 늘렸다.',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        aboutConceptId: 'ram',
        timeSlice: 'present',
        layer: 'physical',
      },
    ],
    edges: [],
    snapshots: [
      {
        snapshotId: 'company-server@present',
        subjectId: 'company-server',
        timeSlice: 'present',
        label: '회사 서버 · 현재',
        rootRef: 'present.company-server',
      },
    ],
    occurrences: [
      {
        refId: 'present.company-server',
        snapshotId: 'company-server@present',
        conceptId: 'company-server',
        label: '회사 서버',
        parentRef: null,
        relation: 'root',
      },
      {
        refId: 'present.company-server.ram',
        snapshotId: 'company-server@present',
        conceptId: 'ram',
        label: 'RAM',
        parentRef: 'present.company-server',
        relation: 'has_part',
      },
    ],
    membrainLog: [
      {
        changeId: 'chg-o24-ram64',
        kind: 'fact_note',
        at: '2026-12-06T06:53:49.197Z',
        subjectId: 'company-server',
        snapshotId: 'company-server@present',
        aboutConceptId: 'ram',
        reason: '사무실 서버 메모리를 64GB로 늘렸어.',
        provenance: {
          conversationId: convId,
          answerId,
          roomName: 'Codex 236',
          turnId: 'turn-1',
          messageSnippet: '사무실 서버 메모리를 64GB로 늘렸어.',
          evidence: [{ turnId: 'turn-1', quote: '사무실 서버 메모리를 64GB로 늘렸어.' }],
        },
        changes: [
          { collection: 'nodes', op: 'create', key: 'fact-ram-64' },
        ],
      },
    ],
  };
}

async function mountOntology(t, graph, { doc = makeFakeDoc(), humanMapOn = true, openSource = () => true } = {}) {
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;
  globalThis.document = doc;
  globalThis.fetch = async (url) => (String(url).endsWith('egdesk-ontology-binding.json')
    ? okJsonResponse({ version: 1, profileId: FAKE_PROFILE, token: FAKE_TOKEN })
    : okJsonResponse(graph));

  const el = (tag, props = {}, ...kids) => new FakeElement(tag, props, kids);
  const identity = el('div');
  const body = el('div', { class: 'egd-card-body' });
  const root = el('div', { class: 'egd-canvas-card egd-ontology-card' }, body);
  doc.documentElement.appendChild(root);
  const cleanups = [];
  const desk = { root, slots: { identity, content: body }, onResize() {}, registerCleanup: (fn) => cleanups.push(fn) };

  t.after(() => {
    for (const fn of cleanups) try { fn(); } catch {}
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  });

  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'http://127.0.0.1/ontology/graph',
    allocCardSeq: () => 1,
    el,
    focusCanvasCard() {},
    focusOpenSourceCard: () => null,
    ontologyRecordLinks: {
      mapV2Module: () => MapV2,
      designOn: () => true,
      humanMapOn: () => humanMapOn,
      worldLoopOn: () => false,
      factSplitOn: () => true,
      roomNameFor: () => 'Codex 236',
      sourceExists: () => true,
      openSource,
      composeMemoryTalk: () => false,
    },
    raiseCardZ: () => 1,
    resolveCanvasCardPlacement: () => ({ x: 106, y: 74, width: 1150, height: 610 }),
    revealPlacedCanvasCard() {},
    singletonSourceRef: () => ({}),
    spawnDeskWindowShell: () => desk,
    svgEl: el,
    syncOntologyPresentationState() {},
  });
  const card = zone.spawnOntologyMapCard();
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 5));
  return { doc, card, body, root };
}

// ============================================================================
// P3-01: Returning to chat via "원래 대화로 가기" / revealChatAnswer dismisses #egd-chat-return
// ============================================================================

test('P3-01: clicking "원래 대화로 가기" dismisses the floating "대화로 돌아가기" return banner', async (t) => {
  const doc = makeFakeDoc();
  const el = (tag, props = {}, ...kids) => new FakeElement(tag, props, kids);
  const chatCard = el('div', { id: 'chat-card-1', class: 'egd-canvas-card' }, el('div', { class: 'egd-codex-messages' }));
  doc.documentElement.appendChild(chatCard);

  const calls = [];
  const state = {
    panTarget: { x: 100, y: 200 },
    zoomTarget: 1,
    codex: {
      activeThreadId: 'thread-236',
      hudView: 'conversation',
      threads: [{ id: 'thread-236', conversationId: 'conv-o24-chat-236', title: 'Codex 236' }],
    },
    setCanvasViewportTarget() {},
    focusChatDockIfCompact: () => false,
  };

  const fnSrc = [
    extractFunction(SURFACE_JS, 'dismissChatReturnCue'),
    extractFunction(SURFACE_JS, 'showChatReturnCue'),
    extractFunction(SURFACE_JS, 'revealChatAnswer'),
    'return { dismissChatReturnCue, showChatReturnCue, revealChatAnswer };',
  ].join('\n');

  const build = new Function(
    'document', 'el', 'deskIcon', 'state', 'ChatCanvasLinks',
    'persistentEntityGeometry', 'safeViewportRect', 'focusCanvasCard',
    'recordChatCard', 'spawnCodexChatCard', 'openCodexThreadFromRailSearch',
    'revealRecordChatCard', 'applyChatAnswerReveal', 'recordCameraSettleMs', 'window',
    fnSrc,
  );

  const { showChatReturnCue, revealChatAnswer } = build(
    doc,
    el,
    (name) => el('span', { class: 'egd-ui-icon', data: { icon: name } }),
    state,
    ChatCanvasLinks,
    () => ({ x: 0, y: 0, width: 420, height: 560 }),
    () => ({ left: 0, top: 0, right: 1280, bottom: 720 }),
    () => calls.push('focus'),
    () => chatCard,
    () => calls.push('front'),
    () => calls.push('open'),
    () => true,
    () => calls.push('apply'),
    () => 420,
    { setTimeout: () => 0 },
  );

  // 1. Receipt jump opened ontology card alone -> floating "대화로 돌아가기" banner is visible.
  const cue = showChatReturnCue(chatCard);
  assert.equal(cue.id, 'egd-chat-return');
  assert.equal(doc.getElementById('egd-chat-return'), cue);

  // 2. Mount real Human Memory Card wired to real revealChatAnswer via openSource.
  const { body } = await mountOntology(t, makeSampleGraph(), {
    doc,
    humanMapOn: true,
    openSource: (source) => revealChatAnswer(source),
  });

  // 3. Click the 64GB fact item to open provenance -> click "원래 대화로 가기"
  const factBtn = findAll(body, (n) => n.tagName === 'BUTTON' && n.textContent.includes('64GB'))[0];
  assert.ok(factBtn, 'fact button should be rendered');
  click(factBtn);

  const jumpBtn = byTest(body, 'ontology-human-jump-source')[0];
  assert.ok(jumpBtn, '"원래 대화로 가기" button should be rendered');
  assert.equal(jumpBtn.textContent, '원래 대화로 가기');
  assert.ok(doc.getElementById('egd-chat-return'), 'banner is still mounted before jumping back');

  click(jumpBtn);

  // 4. After jumping back to original chat card, the floating banner must be automatically dismissed.
  assert.equal(doc.getElementById('egd-chat-return'), null, 'floating "대화로 돌아가기" banner must be removed after returning to chat');
  assert.equal(cue.isConnected, false);
  assert.ok(calls.includes('front') && calls.includes('apply'), 'revealChatAnswer still reveals chat answer');

  // 5. Failed jump (deleted conversation) does NOT dismiss the return banner.
  const cue2 = showChatReturnCue(chatCard);
  assert.equal(doc.getElementById('egd-chat-return'), cue2);
  assert.equal(revealChatAnswer({ conversationId: 'deleted-conv', answerId: 'ans-missing' }), false);
  assert.equal(doc.getElementById('egd-chat-return'), cue2, 'failed jump keeps existing return banner');
});

// ============================================================================
// P3-02a: Board topic chip CSS visual boundary (existing design tokens only)
// ============================================================================

test('P3-02a: Board topic chip (.egd-board-region-topic) keeps visible token-only boundary under W8 and base', () => {
  const begin = SURFACE_CSS.indexOf('/* EGD-FLAG-BEGIN EGDESK_PLACE_OBJECT_ONTOLOGY */');
  const end = SURFACE_CSS.indexOf('/* EGD-FLAG-END EGDESK_PLACE_OBJECT_ONTOLOGY */');
  assert.ok(begin > 0 && end > begin, 'W8 CSS block must exist');
  const w8Block = SURFACE_CSS.slice(begin, end);
  const w8Rules = readCssRules(w8Block);

  const chipRule = w8Rules.find((r) => r.selectors.includes(
    ':root.egd-place-object-ontology[data-egd-place-ontology="on"] #egd-canvas-layer .egd-board-region-head .egd-board-region-topic',
  ));
  assert.ok(chipRule, 'W8 board topic chip rule must exist');
  const decls = Object.fromEntries(chipRule.declarations);

  // Must NOT strip chip into plain text
  assert.notEqual(decls.border, '0', 'W8 chip must not strip border to 0');
  assert.notEqual(decls['border-radius'], '0', 'W8 chip must not strip border-radius to 0');
  assert.notEqual(decls.background, 'transparent', 'W8 chip must not strip background to transparent');
  assert.notEqual(decls.padding, '0', 'W8 chip must not strip padding to 0');

  // Must define visible boundary with existing --egd-* design tokens only
  assert.match(decls.border || '', /^1px solid var\(--egd-[a-z0-9-]+\)$/, 'border must use existing --egd-* token');
  assert.match(decls['border-radius'] || '', /^var\(--egd-radius-[a-z0-9-]+\)$/, 'border-radius must use existing --egd-radius-* token');
  assert.match(decls.background || '', /^var\(--egd-[a-z0-9-]+\)$/, 'background must use existing --egd-* token');
  assert.match(decls.padding || '', /^\d+px\s+\d+px$/, 'padding must provide chip breathing room');

  // Verify token contrast in both light and dark schemes
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(SURFACE_CSS, { scheme });
    const bg = resolveColor(decls.background, props);
    const ink = resolveColor('var(--egd-on-surface-variant)', props);
    const inkStrong = resolveColor('var(--egd-on-surface)', props);
    assert.ok(bg && ink && inkStrong, `${scheme}: chip tokens must resolve`);
    assert.ok(contrastRatio(ink, bg) >= 4.5, `${scheme}: chip text contrast >= 4.5:1`);
    assert.ok(contrastRatio(inkStrong, bg) >= 4.5, `${scheme}: chip strong text contrast >= 4.5:1`);
  }
});

// ============================================================================
// P3-02b: Map V2 change log section toggle button reflects expand/collapse state
// ============================================================================

test('P3-02b: Map V2 change log toggle button avoids duplicating "변경 로그" and reflects expand/collapse state', async (t) => {
  const graph = makeSampleGraph();
  const { body } = await mountOntology(t, graph, { humanMapOn: false });

  const headingCount = byTest(body, 'ontology-map-v2-log-count')[0];
  assert.ok(headingCount, 'top log summary button must exist');
  assert.equal(headingCount.textContent, `변경 로그 ${graph.membrainLog.length}`);

  const readToggle = () => byTest(body, 'ontology-map-v2-logs-toggle')[0];
  const toggleCollapsed = readToggle();
  assert.ok(toggleCollapsed, 'change log section toggle button must exist');

  // Initially collapsed: must NOT repeat "변경 로그"; must reflect collapsed state ("펼치기")
  assert.equal(toggleCollapsed.getAttribute('aria-expanded'), 'false');
  assert.notEqual(toggleCollapsed.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.sections.logs, 'toggle label must not duplicate section title');
  assert.equal(toggleCollapsed.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.expand);
  assert.match(toggleCollapsed.getAttribute('aria-label') || '', /변경 로그/);
  assert.match(toggleCollapsed.getAttribute('aria-label') || '', new RegExp(MapV2.ONTOLOGY_MAP_V2_TEXT.expand));
  assert.equal(byTest(body, 'ontology-map-v2-log-row').length, 0);

  // Click to expand: must switch to "접기" and aria-expanded="true"
  click(toggleCollapsed);
  const toggleExpanded = readToggle();
  assert.equal(toggleExpanded.getAttribute('aria-expanded'), 'true');
  assert.notEqual(toggleExpanded.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.sections.logs, 'expanded toggle label must not duplicate section title');
  assert.equal(toggleExpanded.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.collapse);
  assert.match(toggleExpanded.getAttribute('aria-label') || '', /변경 로그/);
  assert.match(toggleExpanded.getAttribute('aria-label') || '', new RegExp(MapV2.ONTOLOGY_MAP_V2_TEXT.collapse));
  assert.equal(byTest(body, 'ontology-map-v2-log-row').length, graph.membrainLog.length);

  // Click again to collapse: returns to "펼치기"
  click(toggleExpanded);
  const toggleCollapsedAgain = readToggle();
  assert.equal(toggleCollapsedAgain.getAttribute('aria-expanded'), 'false');
  assert.equal(toggleCollapsedAgain.textContent, MapV2.ONTOLOGY_MAP_V2_TEXT.expand);
  assert.equal(byTest(body, 'ontology-map-v2-log-row').length, 0);
});

// ============================================================================
// Static guardrails: v9 hook scope & single copy table
// ============================================================================

test('O-24 guardrails: v9 hook scope clean and Map V2 renderer has no hardcoded Korean text', () => {
  const { problems } = scopeProblems(SURFACE_JS);
  assert.deepEqual(problems, []);

  const v2Section = ONTOLOGY_MJS.slice(
    ONTOLOGY_MJS.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-BEGIN'),
    ONTOLOGY_MJS.indexOf('// EGD-DESIGN-V9-ONTOMAPV2-JS-END'),
  );
  assert.ok(v2Section.length > 200);
  const codeOnly = v2Section.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.doesNotMatch(codeOnly, /[가-힣]/);
});
