import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createSideDock } from '../overlay/resources/EGDeskSideDock.sys.mjs';
import {
  VISUAL_BRIEF_CARD_ID,
  VISUAL_BRIEF_PRESENTER_EVENT,
  VISUAL_BRIEF_RING_CLASS,
  VISUAL_BRIEF_TAB_ID,
  collectBriefCardDescriptors,
  computeSpotlightCameraTarget,
  createVisualBriefHost,
  isSafeBriefExternalUrl,
  resolveBriefHostMode,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.resolve(HERE, '..');
const SURFACE_JS = path.join(DEMO_DIR, 'overlay', 'JS', 'eg-desk-surface.uc.js');
const HOST_MJS = path.join(DEMO_DIR, 'overlay', 'resources', 'EGDeskVisualBriefHost.sys.mjs');

function miniDOM({ innerWidth = 1440, innerHeight = 900 } = {}) {
  const byId = new Map();
  const makeClassList = (node) => {
    const set = new Set();
    const sync = () => { node._className = [...set].join(' '); };
    return {
      add: (...cs) => { for (const c of cs) if (c) set.add(c); sync(); },
      remove: (...cs) => { for (const c of cs) set.delete(c); sync(); },
      toggle: (c, force) => {
        const on = force === undefined ? !set.has(c) : Boolean(force);
        if (on) set.add(c);
        else set.delete(c);
        sync();
        return on;
      },
      contains: (c) => set.has(c),
      _setFromString: (str) => {
        set.clear();
        for (const c of String(str || '').split(/\s+/).filter(Boolean)) set.add(c);
        sync();
      },
    };
  };

  function makeNode(tag) {
    const listeners = new Map();
    const attrs = new Map();
    const styleProps = new Map();
    const datasetObj = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      parentNode: null,
      children: [],
      _id: '',
      _className: '',
      _text: '',
      hidden: false,
      disabled: false,
      value: '',
      dataset: datasetObj,
      get id() { return this._id; },
      set id(v) {
        if (this._id && byId.get(this._id) === this) byId.delete(this._id);
        this._id = String(v || '');
        if (this._id) byId.set(this._id, this);
      },
      get className() { return this._className; },
      set className(v) { this.classList._setFromString(v); },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this._text + this.children.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
      },
      get isConnected() {
        let p = this;
        while (p) {
          if (p === doc.documentElement) return true;
          p = p.parentNode;
        }
        return false;
      },
      style: {
        setProperty: (k, v) => styleProps.set(k, String(v)),
        removeProperty: (k) => styleProps.delete(k),
        getPropertyValue: (k) => styleProps.get(k) || '',
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === 'id') return this._id || null;
        if (k === 'class') return this._className || null;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      hasAttribute(k) { return attrs.has(k) || (k === 'id' && Boolean(this._id)); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        if (!child) return child;
        if (typeof child === 'string') {
          this._text += child;
          return child;
        }
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) this.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      replaceChildren(...nodes) {
        for (const c of [...this.children]) c.parentNode = null;
        this.children = [];
        this._text = '';
        for (const n of nodes) if (n) this.appendChild(n);
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev) {
        const event = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
        for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
      },
      click() { this.dispatchEvent({ type: 'click', button: 0 }); },
      focus() { doc.activeElement = this; },
      scrollIntoView() {},
      querySelectorAll(selector) {
        const out = [];
        const matchOne = (el, sel) => {
          const s = sel.trim();
          const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(s);
          if (testIdMatch) return el.dataset?.testid === testIdMatch[1];
          if (s.startsWith('.')) return el.classList.contains(s.slice(1));
          if (s.startsWith('#')) return el.id === s.slice(1);
          return el.tagName === s.toUpperCase();
        };
        const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
        const walk = (n) => {
          for (const c of n.children || []) {
            if (selectors.some(sel => matchOne(c, sel))) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
      },
    };
    node.classList = makeClassList(node);
    return node;
  }

  const doc = {
    documentElement: null,
    activeElement: null,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (text) => String(text),
    getElementById: (id) => {
      const n = byId.get(id) || null;
      return n && n.isConnected ? n : null;
    },
  };
  doc.documentElement = makeNode('html');
  const canvasLayer = makeNode('div');
  canvasLayer.id = 'egd-canvas-layer';
  doc.documentElement.appendChild(canvasLayer);

  const winListeners = new Map();
  const win = {
    innerWidth,
    innerHeight,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };

  const el = (tag, attrs = {}, ...kids) => {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k === 'class') n.className = v;
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) n.dataset[dk] = String(dv);
      } else if (k === 'hidden') n.hidden = Boolean(v);
      else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
      else n.setAttribute(k, v);
    }
    for (const k of kids) if (k !== null && k !== undefined && k !== false) n.appendChild(k);
    return n;
  };
  const deskIcon = (name) => el('span', { class: `icon-${name}` });

  return { doc, win, el, deskIcon, canvasLayer };
}

function sampleBrief(overrides = {}) {
  return {
    schemaVersion: 2,
    id: 'brief-arch-01',
    title: 'Side-Dock + Brief 아키텍처 요약',
    subtitle: '실시간 캔버스 스포트라이트 연동',
    summary: '외부 에이전트가 구조화된 브리프를 EG-Desk로 푸시합니다.',
    layout: 'story',
    displayMode: 'auto',
    source: { agent: 'antigravity', label: 'Antigravity' },
    blocks: [
      { id: 'b-hero', type: 'hero', headline: 'Visual Brief v2 준비 완료', lead: '사이드 패널과 캔버스 양쪽에서 즉시 표시됩니다.' },
      {
        id: 'b-spot',
        type: 'spotlight',
        title: '관련 캔버스 카드',
        targets: [
          { label: '온톨로지 카드 보기', cardId: 'card-onto-1', cardType: 'ontology', emphasis: 'spotlight' },
          { label: '채팅 카드 보기', cardId: 'card-chat-1', cardType: 'chat', emphasis: 'spotlight' },
        ],
      },
    ],
    ...overrides,
  };
}

test('pure helpers: resolveBriefHostMode, collectBriefCardDescriptors, computeSpotlightCameraTarget', () => {
  assert.equal(resolveBriefHostMode({ displayMode: 'auto' }, { preferSideDock: true }), 'side-dock');
  assert.equal(resolveBriefHostMode({ displayMode: 'auto' }, { preferSideDock: false }), 'canvas');
  assert.equal(resolveBriefHostMode({ displayMode: 'canvas' }, { preferSideDock: true }), 'canvas');
  assert.equal(resolveBriefHostMode({ displayMode: 'side-dock' }, { preferSideDock: false }), 'canvas');

  const { doc, canvasLayer } = miniDOM();
  const c1 = doc.createElement('div');
  c1.id = 'card-onto-1';
  c1.dataset.deskWindowKind = 'ontology';
  const ident = doc.createElement('div');
  ident.className = 'egd-desk-window-identity';
  ident.textContent = '기억 지도';
  c1.appendChild(ident);
  canvasLayer.appendChild(c1);

  const c2 = doc.createElement('div');
  c2.id = 'card-chat-room';
  c2.className = 'egd-chat-card';
  const roomTitle = doc.createElement('div');
  roomTitle.className = 'egd-codex-thread-active-title';
  roomTitle.childNodes = [
    { nodeType: 3, nodeValue: '  물류 보드 대화  ' },
    { nodeType: 1, textContent: '보드 스레드' },
    { nodeType: 1, textContent: '이어진 대화' },
  ];
  roomTitle.textContent = '물류 보드 대화보드 스레드이어진 대화';
  c2.appendChild(roomTitle);
  canvasLayer.appendChild(c2);

  const briefSelf = doc.createElement('div');
  briefSelf.id = VISUAL_BRIEF_CARD_ID;
  canvasLayer.appendChild(briefSelf);

  const descriptors = collectBriefCardDescriptors([c1, c2, briefSelf], {
    getGeometry: () => ({ x: 400, y: 200, width: 640, height: 480 }),
  });
  assert.equal(descriptors.length, 2);
  assert.equal(descriptors[0].id, 'card-onto-1');
  assert.equal(descriptors[0].type, 'ontology');
  assert.equal(descriptors[0].title, '기억 지도');
  assert.equal(descriptors[1].id, 'card-chat-room');
  assert.equal(descriptors[1].type, 'chat');
  assert.equal(descriptors[1].title, '물류 보드 대화', 'excludes nested badge spans from Chat room title');
  assert.deepEqual(descriptors[0].geometry, { x: 400, y: 200, width: 640, height: 480 });

  const cam = computeSpotlightCameraTarget(
    { x: 400, y: 200, width: 600, height: 400 },
    { left: 0, top: 0, width: 1000, height: 800 },
    { zoom: 1 }
  );
  // Center of rect is (700, 400); center of viewport is (500, 400) -> pan.x = -200, pan.y = 0 at zoom 1
  assert.equal(cam.zoom, 1);
  assert.deepEqual(cam.pan, { x: -200, y: 0 });

  // Oversized rect zooms out cleanly so it fits inside safe viewport
  const zoomedOut = computeSpotlightCameraTarget(
    { x: 0, y: 0, width: 2000, height: 1200 },
    { left: 0, top: 0, width: 1000, height: 700 },
    { zoom: 1 }
  );
  assert.ok(zoomedOut.zoom < 0.6 && zoomedOut.zoom >= 0.45);
});

test('VisualBriefHost full lifecycle: SSE push -> Side-Dock <-> Canvas -> Spotlight + Jump-Back -> POST dismiss', async () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  // Live Canvas ontology card & pinned chat card
  const ontoCard = el('div', { id: 'card-onto-1', class: 'egd-canvas-card', data: { deskWindowKind: 'ontology' } });
  ontoCard._windowTitle = '기억 지도';
  canvasLayer.appendChild(ontoCard);

  const chatCard = el('div', { id: 'card-chat-1', class: 'egd-canvas-card egd-chat-card', data: { deskWindowKind: 'chat' } });
  chatCard._windowTitle = '대화';
  canvasLayer.appendChild(chatCard);
  dock.pinCard(chatCard);

  const camera = { pan: { x: 10, y: 20 }, zoom: 1 };
  const focused = [];
  const fetchCalls = [];
  const notices = [];
  let spawnedCanvasBrief = null;

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = el('div', { id: cardId, class: 'egd-canvas-card egd-visual-brief-card' });
      const content = el('div', { class: 'egd-visual-brief-card-body' });
      content.appendChild(viewEl);
      card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle: () => {} };
      card._cleanup = onClose;
      canvasLayer.appendChild(card);
      spawnedCanvasBrief = card;
      return card;
    },
    closeCanvasCard: (card) => {
      card._cleanup?.();
      card.remove();
      if (spawnedCanvasBrief === card) spawnedCanvasBrief = null;
    },
    listCanvasCards: () => [ontoCard, chatCard],
    getCardGeometry: (card) => (card === ontoCard ? { x: 900, y: 300, width: 600, height: 420 } : { x: 0, y: 0, width: 420, height: 600 }),
    getCamera: () => ({ pan: { ...camera.pan }, zoom: camera.zoom }),
    setCamera: (next) => { camera.pan = { ...next.pan }; camera.zoom = next.zoom; },
    getSafeViewport: () => ({ left: 0, top: 44, width: 1000, height: 800 }),
    focusCard: (card) => focused.push(card.id),
    notify: (msg) => notices.push(msg),
    ringDurationMs: 0,
    fetchJson: async (p, opts) => {
      fetchCalls.push({ path: p, method: opts?.method || 'GET', body: opts?.body });
      return { ok: true };
    },
  });

  // 1. SSE brief.presented -> renders inside Side-Dock tab
  const handled = host.handleBridgeEvent({
    type: 'brief.presented',
    brief: sampleBrief(),
    replaceActive: true,
    seq: 1,
  });
  assert.equal(handled, true);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  assert.equal(dock.isVisible(), true);
  assert.equal(host.getActive().id, 'brief-arch-01');

  const renderedBrief = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  assert.ok(renderedBrief, 'Rendered Visual Brief root should be mounted in Side-Dock');
  assert.equal(renderedBrief.dataset.egdBriefHost, 'side-dock');

  // 2. Spotlight on Canvas card -> focuses card, adds ring, moves camera, enables Jump-Back
  const spotlightBtns = renderedBrief.querySelectorAll('[data-testid="vbrief-spotlight-btn"]');
  assert.equal(spotlightBtns.length, 2);
  spotlightBtns[0].click();
  assert.equal(focused.at(-1), 'card-onto-1');
  assert.equal(ontoCard.classList.contains(VISUAL_BRIEF_RING_CLASS), true);
  assert.notDeepEqual(camera.pan, { x: 10, y: 20 });

  const jumpBackBtn = renderedBrief.querySelector('[data-testid="vbrief-jump-back"]');
  assert.equal(jumpBackBtn.hidden, false);
  jumpBackBtn.click();
  assert.deepEqual(camera.pan, { x: 10, y: 20 });
  assert.equal(ontoCard.classList.contains(VISUAL_BRIEF_RING_CLASS), false);

  // 3. Spotlight on a Side-Dock pinned card -> activates that Side-Dock tab!
  spotlightBtns[1].click();
  assert.equal(dock.activeEntry().id, 'card-chat-1');
  assert.equal(chatCard.classList.contains(VISUAL_BRIEF_RING_CLASS), true);

  // Switch back to brief tab and test 1-click Unpin to Canvas <-> Pin to Side-Dock
  dock.selectTab(VISUAL_BRIEF_TAB_ID);
  const unpinBtn = renderedBrief.querySelector('[data-testid="vbrief-unpin-canvas"]');
  assert.ok(unpinBtn);
  unpinBtn.click();
  assert.equal(host.getHostMode(), 'canvas');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), false);
  assert.ok(spawnedCanvasBrief && spawnedCanvasBrief.isConnected);
  assert.equal(renderedBrief.dataset.egdBriefHost, 'canvas');

  const pinBtn = renderedBrief.querySelector('[data-testid="vbrief-pin-side-dock"]');
  assert.ok(pinBtn);
  pinBtn.click();
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  assert.equal(spawnedCanvasBrief, null);

  // 4. Dismiss via rendered button -> MUST send POST /v1/brief/:id/dismiss (NEVER DELETE!)
  const dismissBtn = renderedBrief.querySelector('[data-testid="vbrief-dismiss"]');
  assert.ok(dismissBtn);
  dismissBtn.click();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(host.getActive(), null);
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), false);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].method, 'POST');
  assert.equal(fetchCalls[0].path, '/v1/brief/brief-arch-01/dismiss');

  // 5. SSE brief.dismissed closes active brief without sending a duplicate HTTP request
  host.handleBridgeEvent({ type: 'brief.presented', brief: sampleBrief({ id: 'brief-arch-02' }), seq: 2 });
  assert.equal(host.getActive().id, 'brief-arch-02');
  host.handleBridgeEvent({ type: 'brief.dismissed', id: 'brief-arch-02' });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(host.getActive(), null);
  assert.equal(fetchCalls.length, 1, 'SSE brief.dismissed must not loop back an HTTP dismiss');

  // 6. Startup syncFromBridge fetches /v1/brief/latest?includeHistory=1 & respects capability disable
  const syncHost = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    fetchJson: async (p) => {
      if (p.startsWith('/v1/brief/latest')) {
        return {
          ok: true,
          seq: 5,
          brief: sampleBrief({ id: 'brief-synced-5', title: '복원된 브리프' }),
          history: [{ id: 'brief-synced-5', title: '복원된 브리프' }],
        };
      }
      return { ok: false, status: 404 };
    },
  });
  const synced = await syncHost.syncFromBridge();
  assert.equal(synced, true);
  assert.equal(syncHost.getActive().id, 'brief-synced-5');
  syncHost.setCapabilities({ visualBrief: false });
  assert.equal(syncHost.getActive(), null);
  assert.equal(syncHost.present(sampleBrief({ id: 'brief-blocked' })).ok, false);

  host.dispose();
  syncHost.dispose();
  dock.dispose();
});

test('surface wiring contracts: distinct pin icon (#159), SSE brief hooks, zero innerHTML', () => {
  const hostSrc = fs.readFileSync(HOST_MJS, 'utf8');
  assert.doesNotMatch(hostSrc, /\b(?:innerHTML|outerHTML|insertAdjacentHTML)\b/, 'EGDeskVisualBriefHost must stay 100% XSS-safe');
  assert.match(hostSrc, /\/v1\/brief\/\$\{encodeURIComponent\(targetId\)\}\/dismiss/);
  assert.doesNotMatch(hostSrc, /method:\s*['"]DELETE['"]/i, 'Firefox overlay must never call DELETE on /v1/brief');

  const surfaceSrc = fs.readFileSync(SURFACE_JS, 'utf8');
  assert.match(surfaceSrc, /EGDeskVisualBriefHost\.sys\.mjs/);
  assert.match(surfaceSrc, /event\?\.type === 'brief\.presented' \|\| event\?\.type === 'brief\.updated' \|\| event\?\.type === 'brief\.dismissed' \|\| event\?\.type === 'brief\.checklist\.updated'/);
  assert.match(surfaceSrc, /syncVisualBriefFromBridge/);
  assert.match(surfaceSrc, /bridgeVisualBriefField/);
  assert.match(surfaceSrc, /onAskAboutBrief:/);
  assert.match(surfaceSrc, /retryDelaysMs: \[150, 500, 1200, 2500\]/);
  assert.match(surfaceSrc, /presentStarterGuide\?\.\(\{ port \}\)/);
  assert.match(surfaceSrc, /n\.nodeType === 3/);

  // #159 UX catch: window-pin-side-dock must use distinct 'pin' icon, NOT 'sidepanel' next to chat-move-to-panel
  const chatPinBlock = surfaceSrc.slice(
    surfaceSrc.indexOf("testid: 'window-pin-side-dock'"),
    surfaceSrc.indexOf("testid: 'chat-move-to-panel'")
  );
  assert.match(chatPinBlock, /deskIcon\('pin'\)/, 'Chat Side-Dock pin button must use distinct pin icon');
  assert.doesNotMatch(chatPinBlock, /deskIcon\('sidepanel'\)/, 'Chat Side-Dock pin button must not duplicate sidepanel icon');

  // Phase 3 (#176): Chat assistant ⋯ menu exposes '브리프로 보기' -> state.visualBrief.presentLocal
  assert.match(surfaceSrc, /testid: 'chat-message-visual-brief'/);
  assert.match(surfaceSrc, /state\.visualBrief\.presentLocal\(/);
  assert.match(surfaceSrc, /beforeSpotlightCard:/);
  // Phase 8: Visual Brief v4 actionable callbacks wired in surface
  assert.match(surfaceSrc, /onOpenUrl:/);
  assert.match(surfaceSrc, /onOpenFile:/);
  assert.match(surfaceSrc, /triggerAction:\s*\(action\)/);
});

test('VisualBriefHost presentLocal converts Chat Markdown offline and invokes beforeSpotlightCard for Canvas targets only', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const ontoCard = el('div', { id: 'card-onto-p3', class: 'egd-canvas-card', data: { deskWindowKind: 'ontology' } });
  const ontoIdent = el('div', { class: 'egd-desk-window-identity' }, '기억 지도');
  ontoCard.appendChild(ontoIdent);
  canvasLayer.appendChild(ontoCard);

  const chatCard = el('div', { id: 'card-chat-p3', class: 'egd-canvas-card egd-chat-card', data: { deskWindowKind: 'chat' } });
  chatCard._windowTitle = '대화';
  canvasLayer.appendChild(chatCard);
  dock.pinCard(chatCard);

  const beforeSpotlightCalls = [];
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [ontoCard, chatCard],
    getCardGeometry: () => ({ x: 500, y: 120, width: 640, height: 480 }),
    beforeSpotlightCard: (card) => beforeSpotlightCalls.push(card?.id || null),
    ringDurationMs: 0,
  });

  const md = [
    '# EG-Desk Phase 3 요약',
    '',
    '입력 -> 브릿지 -> 사이드 패널',
    '',
    '- [x] 사이드 패널 빈 상태 빠른 고정',
    '- [x] 채팅 답변 브리프 변환',
    '',
    '> [!TIP] 로컬 마크다운도 오프라인으로 즉시 렌더링됩니다.',
  ].join('\n');

  const res = host.presentLocal(md, { title: 'Phase 3 요약' });
  assert.equal(res.ok, true);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  const rendered = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  assert.ok(rendered);
  assert.ok(rendered.textContent.includes('Phase 3 요약'));
  assert.ok(rendered.textContent.includes('사이드 패널 빈 상태 빠른 고정'));

  // Spotlighting pinned Chat card does NOT call beforeSpotlightCard (keeps Focus Mode intact!)
  assert.equal(host.spotlight({ label: '채팅', cardId: 'card-chat-p3' }), true);
  assert.deepEqual(beforeSpotlightCalls, []);

  // Spotlighting Canvas Ontology card by titleMatch DOES invoke beforeSpotlightCard so Focus Mode transitions cleanly
  assert.equal(host.spotlight({ label: '기억 지도', titleMatch: '기억 지도' }), true);
  assert.deepEqual(beforeSpotlightCalls, ['card-onto-p3']);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost presentInFocus unpins to Canvas before Focus Mode and saveAsMemo emits clean Markdown', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const focusCalls = [];
  const savedMemos = [];
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = el('div', { id: cardId, class: 'egd-canvas-card egd-visual-brief-card' });
      const content = el('div', { class: 'egd-visual-brief-card-body' });
      content.appendChild(viewEl);
      card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle: () => {} };
      card._cleanup = onClose;
      canvasLayer.appendChild(card);
      return card;
    },
    closeCanvasCard: (card) => { card._cleanup?.(); card.remove(); },
    onPresentFocus: (card, brief) => focusCalls.push({ cardId: card.id, briefId: brief.id }),
    onSaveAsMemo: (markdown, brief) => savedMemos.push({ markdown, briefId: brief.id }),
  });

  host.present(sampleBrief({ id: 'brief-p4-demo', displayMode: 'side-dock' }));
  assert.equal(host.getHostMode(), 'side-dock');

  // saveAsMemo converts active brief into clean Markdown
  assert.equal(host.saveAsMemo(), true);
  assert.equal(savedMemos.length, 1);
  assert.equal(savedMemos[0].briefId, 'brief-p4-demo');
  assert.ok(savedMemos[0].markdown.includes('Side-Dock + Brief 아키텍처 요약'));

  // presentInFocus automatically switches host from Side-Dock -> Canvas and enters Focus Mode
  assert.equal(host.presentInFocus(), true);
  assert.equal(host.getHostMode(), 'canvas');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), false);
  assert.deepEqual(focusCalls, [{ cardId: VISUAL_BRIEF_CARD_ID, briefId: 'brief-p4-demo' }]);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 5: askAboutBrief prefill, POST /v1/brief/:id/checklist persistence, and SSE brief.checklist.updated', async () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const asked = [];
  const fetchCalls = [];
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    onAskAboutBrief: (brief, prompt) => asked.push({ briefId: brief.id, prompt }),
    fetchJson: async (p, opts) => {
      fetchCalls.push({ path: p, method: opts?.method || 'GET', body: opts?.body });
      return { ok: true };
    },
  });

  const checklistBrief = sampleBrief({
    id: 'brief-p5-chk',
    blocks: [
      { id: 'b-hero', type: 'hero', headline: '체크리스트 영속성 테스트' },
      {
        id: 'b-chk',
        type: 'checklist',
        title: '할 일',
        items: [
          { id: 'i1', label: '첫 항목', status: 'todo' },
          { id: 'i2', label: '둘째 항목', status: 'done' },
        ],
      },
    ],
  });
  host.present(checklistBrief);

  // 1. askAboutBrief forwards contextual Korean starter prompt
  assert.equal(host.askAboutBrief(), true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].briefId, 'brief-p5-chk');
  assert.match(asked[0].prompt, /\[브리프: Side-Dock \+ Brief 아키텍처 요약\]/);

  // 2. updateChecklist posts to POST /v1/brief/:id/checklist and updates cached item
  const updated = await host.updateChecklist('brief-p5-chk', 'b-chk', 0, 'done');
  assert.equal(updated, true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].method, 'POST');
  assert.equal(fetchCalls[0].path, '/v1/brief/brief-p5-chk/checklist');
  assert.deepEqual(fetchCalls[0].body, { blockId: 'b-chk', itemIndex: 0, itemId: 'i1', status: 'done' });
  assert.equal(host.getActive().blocks[1].items[0].status, 'done');

  // 3. SSE brief.checklist.updated syncs active brief without redundant POST
  const sseBrief = structuredClone(checklistBrief);
  sseBrief.blocks[1].items[1].status = 'todo';
  assert.equal(host.handleBridgeEvent({ type: 'brief.checklist.updated', id: 'brief-p5-chk', brief: sseBrief, seq: 9 }), true);
  assert.equal(host.getActive().blocks[1].items[1].status, 'todo');
  assert.equal(fetchCalls.length, 1);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 6: SSE brief.updated updates in-place preserving step index, scroll position, and host mode', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
  });

  const initialBrief = sampleBrief({
    id: 'brief-p6-live',
    title: '초기 분석 브리프',
    steps: [
      { id: 's1', title: '1단계', caption: '첫 단계', blockIds: ['b-hero'] },
      { id: 's2', title: '2단계', caption: '둘째 단계', blockIds: ['b-spot'] },
    ],
  });
  host.present(initialBrief);
  const root = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  root.scrollTop = 180;
  // Advance to step 2 (index 1)
  root.querySelector('[data-testid="vbrief-step-next"]').click();
  assert.equal(root.querySelector('[data-testid="vbrief-step-counter"]').textContent, '2 / 2');

  // Receive SSE brief.updated with refined title & extra block
  const updatedBrief = sampleBrief({
    id: 'brief-p6-live',
    title: '최종 분석 브리프',
    steps: [
      { id: 's1', title: '1단계', caption: '첫 단계', blockIds: ['b-hero'] },
      { id: 's2', title: '2단계', caption: '둘째 단계 (업데이트)', blockIds: ['b-spot'] },
    ],
  });
  assert.equal(host.handleBridgeEvent({ type: 'brief.updated', id: 'brief-p6-live', brief: updatedBrief, seq: 12 }), true);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(host.getActive().title, '최종 분석 브리프');
  assert.equal(root.querySelector('[data-testid="vbrief-step-counter"]').textContent, '2 / 2', 'preserves active step index on in-place update');
  assert.equal(root.scrollTop, 180, 'preserves scroll position on in-place update');
  assert.equal(dock.activeEntry().label, '브리프: 최종 분석 브리프');
  assert.equal(host.getHistory()[0].title, '최종 분석 브리프');

  // Updating a different brief in background updates cache/history without yanking active brief
  const otherBrief = sampleBrief({ id: 'brief-p6-other', title: '다른 브리프' });
  assert.equal(host.handleBridgeEvent({ type: 'brief.updated', id: 'brief-p6-other', brief: otherBrief, seq: 13 }), true);
  assert.equal(host.getActive().id, 'brief-p6-live');
  assert.ok(host.getHistory().some(h => h.id === 'brief-p6-other'));

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 7: presentStarterGuide shows zero-dead-end connect guide Brief in Side-Dock', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
  });

  const res = host.presentStarterGuide({ port: 39228 });
  assert.equal(res.ok, true);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  const rendered = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  assert.ok(rendered);
  assert.ok(rendered.textContent.includes('39228') || rendered.textContent.includes('Antigravity'));

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 8: isSafeBriefExternalUrl allowlist and triggerAction callbacks (open-url, open-file, spotlight-card, ask-chat)', () => {
  assert.equal(isSafeBriefExternalUrl('https://example.com/docs?q=1'), true);
  assert.equal(isSafeBriefExternalUrl('http://127.0.0.1:8080/health'), true);
  assert.equal(isSafeBriefExternalUrl('javascript:alert(1)'), false);
  assert.equal(isSafeBriefExternalUrl('chrome://browser/content/browser.xhtml'), false);
  assert.equal(isSafeBriefExternalUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeBriefExternalUrl('file:///etc/passwd'), false);
  assert.equal(isSafeBriefExternalUrl(''), false);
  assert.equal(isSafeBriefExternalUrl(null), false);

  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const ontoCard = el('div', { id: 'card-onto-p8', class: 'egd-canvas-card', data: { deskWindowKind: 'ontology' } });
  ontoCard._windowTitle = '기억 지도';
  canvasLayer.appendChild(ontoCard);

  const openedUrls = [];
  const openedFiles = [];
  const asked = [];
  const focused = [];
  const customActions = [];

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [ontoCard],
    getCardGeometry: () => ({ x: 200, y: 120, width: 640, height: 480 }),
    focusCard: (card) => focused.push(card.id),
    onOpenUrl: (url) => { openedUrls.push(url); return true; },
    onOpenFile: (filePath, meta) => { openedFiles.push({ filePath, line: meta?.line }); return true; },
    onAskAboutBrief: (brief, prompt) => { asked.push({ briefId: brief?.id, prompt }); return true; },
    onAction: (action) => { customActions.push(action); return true; },
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-p8-actions' }));

  // 1. open-url allows https/http and strictly blocks javascript:/file:/chrome:
  assert.equal(host.triggerAction({ type: 'open-url', url: 'https://example.org/guide' }), true);
  assert.equal(host.triggerAction({ type: 'open-url', url: 'javascript:alert(1)' }), false);
  assert.equal(host.triggerAction({ type: 'open-url', url: 'chrome://settings' }), false);
  assert.deepEqual(openedUrls, ['https://example.org/guide']);

  // 2. open-file forwards clean path + line and rejects null bytes / empty path
  assert.equal(host.triggerAction({ type: 'open-file', path: 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js', line: 42 }), true);
  assert.equal(host.triggerAction({ type: 'open-file', path: 'bad\0path.js' }), false);
  assert.equal(host.triggerAction({ type: 'open-file', path: '   ' }), false);
  assert.deepEqual(openedFiles, [{ filePath: 'apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js', line: 42 }]);

  // 3. spotlight-card focuses matching card & applies canvas ring
  assert.equal(host.triggerAction({ type: 'spotlight-card', cardId: 'card-onto-p8' }), true);
  assert.deepEqual(focused, ['card-onto-p8']);
  assert.equal(ontoCard.classList.contains(VISUAL_BRIEF_RING_CLASS), true);

  // 4. ask-chat forwards custom prompt into Chat prefill
  assert.equal(host.triggerAction({ type: 'ask-chat', prompt: '이 구조를 단계별로 설명해 주세요.' }), true);
  assert.deepEqual(asked, [{ briefId: 'brief-p8-actions', prompt: '이 구조를 단계별로 설명해 주세요.' }]);

  // 5. Unknown custom action delegates cleanly to onAction hook
  assert.equal(host.triggerAction({ type: 'custom-noop', payload: 1 }), true);
  assert.equal(customActions.length, 1);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 9: focus-split action resolves two distinct cards, keeps Brief pinned, and notifies if missing', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const browserCard = el('div', { id: 'card-browser-p9', class: 'egd-canvas-card egd-browser-card', data: { deskWindowKind: 'browser' } });
  browserCard._windowTitle = 'GitHub PR';
  canvasLayer.appendChild(browserCard);

  const fileCard = el('div', { id: 'card-file-p9', class: 'egd-canvas-card egd-file-card', data: { deskWindowKind: 'file' } });
  fileCard._windowTitle = 'app.js';
  canvasLayer.appendChild(fileCard);

  const splitCalls = [];
  const notices = [];
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [browserCard, fileCard],
    getCardGeometry: () => ({ x: 100, y: 100, width: 640, height: 480 }),
    onFocusSplit: (primary, secondary, meta) => {
      splitCalls.push({ primaryId: primary.id, secondaryId: secondary.id, ratio: meta?.ratio });
      return true;
    },
    notify: (msg) => notices.push(msg),
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-p9-split' }));
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);

  // Valid focus-split action resolves both cards and keeps Brief pinned in Side-Dock
  assert.equal(host.triggerAction({
    type: 'focus-split',
    primary: { cardType: 'browser' },
    secondary: { titleMatch: 'app.js' },
    ratio: 0.45,
  }), true);
  assert.deepEqual(splitCalls, [{ primaryId: 'card-browser-p9', secondaryId: 'card-file-p9', ratio: 0.45 }]);
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  assert.equal(notices.length, 0);

  // Missing secondary card notifies user cleanly instead of failing silently
  assert.equal(host.triggerAction({
    type: 'focus-split',
    primary: { cardId: 'card-browser-p9' },
    secondary: { cardId: 'card-does-not-exist' },
  }), false);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /분할 보기할 두 카드/);

  // Duplicate card reference (same card twice) returns false and notifies
  assert.equal(host.triggerAction({
    type: 'focus-split',
    primary: { cardId: 'card-browser-p9' },
    secondary: { cardId: 'card-browser-p9' },
  }), false);
  assert.equal(notices.length, 2);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 10: on-site guided callout badge mounts on spotlighted Canvas card, advances nextStep, and clears cleanly', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const ontoCard = el('div', { id: 'card-onto-p10', class: 'egd-canvas-card', data: { deskWindowKind: 'ontology' } });
  ontoCard._windowTitle = '기억 지도';
  canvasLayer.appendChild(ontoCard);

  const escapeSyncEvents = [];
  let nextStepClicks = 0;
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [ontoCard],
    getCardGeometry: () => ({ x: 200, y: 120, width: 640, height: 480 }),
    onCalloutEscapeLayerSync: (open) => escapeSyncEvents.push(open),
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-p10-callout' }));

  // Spotlight with guided tour callout meta mounts floating badge directly inside spotlighted Canvas card
  assert.equal(host.spotlight(
    { cardId: 'card-onto-p10' },
    {
      stepIndex: 1,
      totalSteps: 4,
      callout: '이 카드에서 주제 연결 구조를 확인하세요.',
      nextStep: () => { nextStepClicks += 1; },
    }
  ), true);

  assert.equal(host.hasCallout(), true);
  assert.equal(host.getState().hasCallout, true);
  assert.deepEqual(escapeSyncEvents, [true]);
  const callout = ontoCard.querySelector('[data-testid="vbrief-canvas-callout"]');
  assert.ok(callout, 'floating guided callout must mount inside spotlighted card');
  assert.equal(callout.dataset.noWindowDrag, 'true');
  assert.equal(callout.querySelector('[data-testid="vbrief-callout-step"]').textContent, '2/4');
  assert.ok(callout.textContent.includes('이 카드에서 주제 연결 구조를 확인하세요.'));

  // Clicking "다음 →" clears current callout and invokes nextStep
  const nextBtn = callout.querySelector('[data-testid="vbrief-callout-next"]');
  assert.ok(nextBtn);
  nextBtn.click();
  assert.equal(nextStepClicks, 1);
  assert.equal(host.hasCallout(), false);
  assert.deepEqual(escapeSyncEvents, [true, false]);

  // Final step omits "다음 →" button, and "×" closes callout cleanly
  host.spotlight(
    { cardId: 'card-onto-p10' },
    { stepIndex: 3, totalSteps: 4, callout: '마지막 단계입니다.', nextStep: () => { nextStepClicks += 1; } }
  );
  const lastCallout = ontoCard.querySelector('[data-testid="vbrief-canvas-callout"]');
  assert.ok(lastCallout);
  assert.equal(lastCallout.querySelector('[data-testid="vbrief-callout-next"]'), null, 'final step must omit next button');
  lastCallout.querySelector('[data-testid="vbrief-callout-close"]').click();
  assert.equal(host.hasCallout(), false);
  assert.equal(ontoCard.querySelector('[data-testid="vbrief-canvas-callout"]'), null);

  // Dismissing brief also cleans up any open callout
  host.spotlight({ cardId: 'card-onto-p10' }, { callout: '브리프 닫기 시 자동 정리' });
  assert.equal(host.hasCallout(), true);
  host.dispose();
  assert.equal(host.hasCallout(), false);
  assert.equal(ontoCard.querySelector('[data-testid="vbrief-canvas-callout"]'), null);
  dock.dispose();
});

test('VisualBriefHost Phase 13: listens to egdesk-brief-tour-step / egdesk-brief-tour-end and syncs callout + endCanvasTour', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const ontoCard = el('div', { id: 'card-onto-p13', class: 'egd-canvas-card', data: { deskWindowKind: 'ontology' } });
  ontoCard._windowTitle = '기억 지도';
  canvasLayer.appendChild(ontoCard);

  let nextCalled = 0;
  let endTourCalls = 0;
  const mockViewEl = el('section', { class: 'egd-vbrief', data: { testid: 'egd-visual-brief' } });
  const mockRenderer = {
    createVisualBriefView: ({ brief }) => ({
      element: mockViewEl,
      getBrief: () => brief,
      getHostMode: () => 'side-dock',
      setHostMode() {},
      updateBrief: (b) => ({ ok: true, brief: b }),
      endCanvasTour: () => { endTourCalls += 1; },
      destroy() {},
    }),
  };

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [ontoCard],
    getCardGeometry: () => ({ x: 180, y: 90, width: 640, height: 480 }),
    renderer: mockRenderer,
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-p13-tour' }));

  // 1. Dispatch egdesk-brief-tour-step on view.element -> spotlights card & mounts floating callout
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-p13-tour',
      cardRef: { cardId: 'card-onto-p13' },
      title: '기억 지도',
      note: '1단계: 연결된 주제를 먼저 확인합니다.',
      stepIndex: 0,
      totalSteps: 3,
      nextStep: () => { nextCalled += 1; },
      prevStep: null,
    },
  });
  assert.equal(ontoCard.classList.contains(VISUAL_BRIEF_RING_CLASS), true);
  assert.equal(host.hasCallout(), true);
  const callout = ontoCard.querySelector('[data-testid="vbrief-canvas-callout"]');
  assert.ok(callout);
  assert.equal(callout.querySelector('[data-testid="vbrief-callout-step"]').textContent, '1/3');
  assert.ok(callout.textContent.includes('1단계: 연결된 주제를 먼저 확인합니다.'));

  // Clicking "다음 →" advances tour without calling endCanvasTour
  callout.querySelector('[data-testid="vbrief-callout-next"]').click();
  assert.equal(nextCalled, 1);
  assert.equal(endTourCalls, 0);

  // 2. Re-enter step 2 and close via "×" -> syncs view.endCanvasTour({ silent: true })
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-p13-tour',
      cardRef: { cardId: 'card-onto-p13' },
      title: '기억 지도',
      note: '2단계: 출처 확인',
      stepIndex: 1,
      totalSteps: 3,
    },
  });
  assert.equal(host.hasCallout(), true);
  ontoCard.querySelector('[data-testid="vbrief-callout-close"]').click();
  assert.equal(host.hasCallout(), false);
  assert.equal(endTourCalls, 1);

  // 3. egdesk-brief-tour-end clears both callout and spotlight ring
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-p13-tour',
      cardRef: { cardId: 'card-onto-p13' },
      title: '기억 지도',
      note: '3단계: 마무리',
      stepIndex: 2,
      totalSteps: 3,
    },
  });
  assert.equal(host.hasCallout(), true);
  mockViewEl.dispatchEvent({ type: 'egdesk-brief-tour-end', detail: { briefId: 'brief-p13-tour' } });
  assert.equal(host.hasCallout(), false);
  assert.equal(ontoCard.classList.contains(VISUAL_BRIEF_RING_CLASS), false);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 15: egdesk-brief-select switches session history & presentLocal handles Smart Markdown tables/diffs', async () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    ringDurationMs: 0,
  });

  // 1. Rich Chat Markdown (table + diff + timeline) converts cleanly via Smart Markdown Auto-Designer
  const richMd = [
    '# Phase 15 스마트 마크다운 테스트',
    '',
    '| 항목 | 수정 전 | 수정 후 |',
    '| --- | --- | --- |',
    '| 헤더 더블클릭 | 1회만 동작 | ON/OFF 토글 |',
    '',
    '```diff',
    '- exitCardFullscreen(card);',
    '+ exitCardFullscreen(card, { deskRevealCommit: true });',
    '```',
  ].join('\n');
  const localRes = host.presentLocal(richMd, { id: 'brief-p15-first', title: '첫 번째 브리프' });
  assert.equal(localRes.ok, true);
  const firstBriefId = localRes.brief.id;
  assert.ok(firstBriefId);
  assert.ok(localRes.brief.blocks.some(b => b.type === 'compare'), '3-col Before/After table compiles to compare block');
  assert.ok(localRes.brief.blocks.some(b => b.type === 'code'), 'diff fence compiles to code block');

  // 2. Present a second brief, then dispatch egdesk-brief-select on view.element to flip back to first
  host.present(sampleBrief({ id: 'brief-p15-second', title: '두 번째 브리프' }));
  assert.equal(host.getActive().id, 'brief-p15-second');
  const viewEl = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  assert.ok(viewEl);
  viewEl.dispatchEvent({ type: 'egdesk-brief-select', detail: { briefId: firstBriefId } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(host.getActive().id, firstBriefId, 'egdesk-brief-select switches active brief in 1 click');

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 17: seamless Side-Dock <-> Focus Presenter round-trip via presenter-change event & Focus exit', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const focusEnters = [];
  const focusExits = [];
  const presenterModes = [];
  const mockViewEl = el('article', { class: 'egd-vbrief', data: { testid: 'egd-visual-brief' } });
  let mockPresenter = false;
  const mockRenderer = {
    createVisualBriefView: ({ brief }) => ({
      element: mockViewEl,
      getBrief: () => brief,
      getHostMode: () => 'side-dock',
      setHostMode() {},
      updateBrief: (b) => ({ ok: true, brief: b }),
      setPresenterMode: (active) => { mockPresenter = Boolean(active); presenterModes.push(mockPresenter); },
      isPresenterMode: () => mockPresenter,
      destroy() {},
    }),
  };

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = el('div', { id: cardId, class: 'egd-canvas-card egd-visual-brief-card' });
      const content = el('div', { class: 'egd-visual-brief-card-body' });
      content.appendChild(viewEl);
      card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle: () => {} };
      card._cleanup = onClose;
      canvasLayer.appendChild(card);
      return card;
    },
    closeCanvasCard: (card) => { card._cleanup?.(); card.remove(); },
    onPresentFocus: (card, brief) => focusEnters.push({ cardId: card.id, briefId: brief.id }),
    onExitPresentFocus: (card, brief) => focusExits.push({ cardId: card?.id || null, briefId: brief?.id || null }),
    renderer: mockRenderer,
    ringDurationMs: 0,
  });

  // 1. Brief starts in Side-Dock
  host.present(sampleBrief({ id: 'brief-p17-pres', displayMode: 'side-dock' }));
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);

  // 2. Dispatch presenter-change { active: true } -> unpins to Canvas + enters Focus Presenter
  mockViewEl.dispatchEvent({ type: VISUAL_BRIEF_PRESENTER_EVENT, detail: { active: true, briefId: 'brief-p17-pres' } });
  assert.equal(host.isPresenting(), true);
  assert.equal(host.getState().isPresenting, true);
  assert.equal(host.getHostMode(), 'canvas');
  assert.equal(focusEnters.length, 1);
  assert.equal(mockPresenter, true);

  // 3. Dispatch presenter-change { active: false } -> exits Focus AND smoothly restores back to Side-Dock!
  mockViewEl.dispatchEvent({ type: VISUAL_BRIEF_PRESENTER_EVENT, detail: { active: false, briefId: 'brief-p17-pres' } });
  assert.equal(host.isPresenting(), false);
  assert.equal(focusExits.length, 1);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  assert.equal(mockPresenter, false);

  // 4. Starting on Canvas: Focus exit (fromFocusExit: true) keeps Brief on Canvas without forcing Side-Dock
  host.unpinToCanvas();
  assert.equal(host.getHostMode(), 'canvas');
  host.presentInFocus();
  assert.equal(host.isPresenting(), true);
  host.exitPresentFocus({ fromFocusExit: true });
  assert.equal(host.isPresenting(), false);
  assert.equal(host.getHostMode(), 'canvas', 'Canvas-origin brief stays on Canvas after Presenter exit');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), false);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Phase 19: Chat assistant turn presentLocal({ markdown, title }) auto-designs tables, diffs, GFM alerts & checklists in 1 click', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    ringDurationMs: 0,
  });

  const chatMarkdown = [
    '# 채팅 답변 자동 브리프',
    '',
    '> [!IMPORTANT] 핵심 변경 사항을 1클릭으로 시각화합니다.',
    '',
    '| 항목 | 수정 전 | 수정 후 |',
    '| --- | --- | --- |',
    '| 키보드 탐색 | 마우스 의존 | 화살표/Enter 완비 |',
    '',
    '- [x] Focus Switcher 키보드 지원',
    '- [ ] 사용자 최종 확인',
    '',
    '```diff',
    '- items[next]?.focus();',
    '+ syncFocusMenuActiveItem(items, next, { focus: true });',
    '```',
  ].join('\n');

  const res = host.presentLocal({ markdown: chatMarkdown, title: '채팅 답변 요약' });
  assert.equal(res.ok, true);
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  const blockTypes = new Set(res.brief.blocks.map(b => b.type));
  assert.ok(blockTypes.has('callout'), 'GFM [!IMPORTANT] alert compiles to callout');
  assert.ok(blockTypes.has('compare'), '3-col Before/After table compiles to compare');
  assert.ok(blockTypes.has('checklist'), 'task list compiles to interactive checklist');
  assert.ok(blockTypes.has('code'), 'diff block compiles to code');

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Wave 2-B: Side-Dock mounts inspector surface, syncs scroll cues on mount/update, and switches to deck on Canvas', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const rafQueue = [];
  win.requestAnimationFrame = (fn) => { rafQueue.push(fn); return rafQueue.length; };

  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = el('div', { id: cardId, class: 'egd-canvas-card egd-visual-brief-card' });
      const content = el('div', { class: 'egd-visual-brief-card-body' });
      content.appendChild(viewEl);
      card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle: () => {} };
      card._cleanup = onClose;
      canvasLayer.appendChild(card);
      return card;
    },
    closeCanvasCard: (card) => { card._cleanup?.(); card.remove(); },
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-w2b-host', displayMode: 'side-dock' }));
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(host.getState().surface, 'inspector');

  const root = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
  assert.ok(root);
  assert.equal(root.dataset.briefSurface, 'inspector');
  assert.equal(rafQueue.length, 1, 'schedules post-mount rAF scroll cue sync');

  // Simulate laid-out scrollable Side-Dock container before rAF runs
  root.clientHeight = 420;
  root.scrollHeight = 1100;
  root.scrollTop = 0;
  rafQueue.shift()();
  assert.equal(root.dataset.scrollable, 'true');
  assert.equal(root.dataset.scrollTop, 'false');
  assert.equal(root.dataset.scrollBottom, 'true');

  // In-place brief.updated preserves scrollTop and refreshes scroll cues immediately
  root.scrollTop = 220;
  host.handleBridgeEvent({
    type: 'brief.updated',
    id: 'brief-w2b-host',
    brief: sampleBrief({ id: 'brief-w2b-host', title: '업데이트된 브리프' }),
    seq: 20,
  });
  assert.equal(root.scrollTop, 220);
  assert.equal(root.dataset.scrollTop, 'true');
  assert.equal(root.dataset.scrollBottom, 'true');

  // Unpin via overflow menu item switches surface cleanly to deck
  const unpinBtn = root.querySelector('[data-testid="vbrief-unpin-canvas"]');
  assert.ok(unpinBtn);
  unpinBtn.click();
  assert.equal(host.getHostMode(), 'canvas');
  assert.equal(host.getState().surface, 'deck');
  assert.equal(root.dataset.briefSurface, 'deck');

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost Round 3 Prezi Spatial Choreography: plans EGDeskPreziTour arcs, respects zoomHint/level, mounts breadcrumb chip, and frames Desk overview', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const serverCard = el('div', { id: 'card-supa-r3', class: 'egd-canvas-card', data: { deskWindowKind: 'browser' } });
  serverCard._windowTitle = 'Supabase Dashboard';
  canvasLayer.appendChild(serverCard);

  const schemaCard = el('div', { id: 'card-schema-r3', class: 'egd-canvas-card', data: { deskWindowKind: 'file' } });
  schemaCard._windowTitle = 'schema.sql';
  canvasLayer.appendChild(schemaCard);

  let currentCamera = { pan: { x: 0, y: 0 }, zoom: 1.0 };
  const cameraCalls = [];
  const arcCallbacks = [];
  let reduced = false;

  const mockViewEl = el('section', { class: 'egd-vbrief', data: { testid: 'egd-visual-brief' } });
  const mockRenderer = {
    createVisualBriefView: ({ brief }) => ({
      element: mockViewEl,
      getBrief: () => brief,
      getHostMode: () => 'side-dock',
      setHostMode() {},
      updateBrief: (b) => ({ ok: true, brief: b }),
      endCanvasTour() {},
      destroy() {},
    }),
  };

  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    listCanvasCards: () => [serverCard, schemaCard],
    getCardGeometry: (card) => (card === serverCard
      ? { x: 900, y: 300, width: 640, height: 480 }
      : { x: 1800, y: 420, width: 520, height: 400 }),
    getCamera: () => currentCamera,
    setCamera: (cam, opts) => {
      cameraCalls.push({ cam, opts });
      currentCamera = cam;
    },
    getSafeViewport: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    onPreziCameraArc: (arc, meta) => arcCallbacks.push({ arc, meta }),
    reducedMotion: () => reduced,
    renderer: mockRenderer,
    ringDurationMs: 0,
  });

  host.present(sampleBrief({ id: 'brief-r3-prezi' }));

  // 1. Desk overview stop without card match frames all open cards at desk zoomHint (0.28) with 3-phase Prezi arc
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-r3-prezi',
      cardRef: { label: '전체 보기', level: 'desk', zoomHint: 0.28 },
      title: '전체 책상',
      note: '전체 작업 공간을 조망합니다',
      level: 'desk',
      zoomHint: 0.28,
      breadcrumb: '전체 보기',
      stepIndex: 0,
      totalSteps: 3,
    },
  });
  assert.equal(cameraCalls.length, 1);
  assert.equal(cameraCalls[0].cam.zoom, 0.28);
  assert.ok(cameraCalls[0].opts?.preziArc);
  assert.equal(cameraCalls[0].opts.preziArc.phases.length, 3);
  assert.equal(cameraCalls[0].opts.level, 'desk');
  assert.equal(arcCallbacks.length, 1);
  assert.equal(host.getLastPreziArc(), cameraCalls[0].opts.preziArc);

  // 2. Card-level stop glides to Supabase card with breadcrumb chip mounted in floating callout
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-r3-prezi',
      cardRef: { label: 'Supabase', cardType: 'browser', titleMatch: 'Supabase', level: 'card', parentRef: '서버 그룹', zoomHint: 1.0 },
      title: 'Supabase',
      note: '라이브 DB 상태 확인',
      level: 'card',
      parentRef: '서버 그룹',
      zoomHint: 1.0,
      breadcrumb: '전체 보기 › 서버 그룹 › Supabase',
      stepIndex: 1,
      totalSteps: 3,
    },
  });
  assert.equal(cameraCalls.length, 2);
  assert.equal(cameraCalls[1].cam.zoom, 1.0);
  assert.equal(cameraCalls[1].opts.breadcrumb, '전체 보기 › 서버 그룹 › Supabase');
  assert.ok(cameraCalls[1].opts.preziArc.durationMs > 0);
  const crumbChip = serverCard.querySelector('[data-testid="vbrief-callout-prezi-crumb"]');
  assert.ok(crumbChip);
  assert.equal(crumbChip.getAttribute('data-prezi-level'), 'card');
  assert.equal(crumbChip.textContent, '전체 보기 › 서버 그룹 › Supabase');

  // 3. Detail-level stop under reducedMotion collapses Prezi arc to instant cut (durationMs: 0) at 1.55x zoom
  reduced = true;
  mockViewEl.dispatchEvent({
    type: 'egdesk-brief-tour-step',
    detail: {
      briefId: 'brief-r3-prezi',
      cardRef: { label: 'schema.sql', cardType: 'file', titleMatch: 'schema', level: 'detail', parentRef: 'Supabase', zoomHint: 1.55 },
      title: 'DB 스키마 세부',
      note: '세부 라인 점검',
      level: 'detail',
      parentRef: 'Supabase',
      zoomHint: 1.55,
      breadcrumb: '전체 보기 › Supabase › DB 스키마 세부',
      stepIndex: 2,
      totalSteps: 3,
    },
  });
  assert.equal(cameraCalls.length, 3);
  assert.equal(cameraCalls[2].cam.zoom, 1.55);
  assert.equal(cameraCalls[2].opts.preziArc.reducedMotion, true);
  assert.equal(cameraCalls[2].opts.preziArc.durationMs, 0);

  host.dispose();
  dock.dispose();
});

test('VisualBriefHost spatial-canvas Side-Dock dedup: collapses solo Brief dock BEFORE onSpatialExpand for full viewport width, switches away when other tabs exist, and restores on collapse', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  win.innerWidth = 1440;
  win.innerHeight = 900;

  const dock = createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
  });

  const expandSnapshots = [];
  const collapseLog = [];
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    getSideDock: () => dock,
    getSafeViewport: () => ({
      left: 0,
      top: 0,
      width: win.innerWidth - dock.reservedWidth(),
      height: win.innerHeight,
    }),
    onSpatialExpand: (brief, ctx) => {
      expandSnapshots.push({
        briefId: brief.id,
        dockCollapsed: dock.isCollapsed(),
        dockVisible: dock.isVisible(),
        dockActiveId: dock.activeEntry()?.id || null,
        safeViewportWidth: ctx.getSafeViewport().width,
      });
    },
    onSpatialCollapse: (briefId) => {
      collapseLog.push(briefId);
    },
    ringDurationMs: 0,
  });

  // Case 1: Brief is the ONLY tab in Side-Dock -> presenting displayMode:'spatial-canvas' collapses Side-Dock
  // BEFORE onSpatialExpand runs so getSafeViewport() reflects the full 1440px canvas width!
  const spatialBrief = sampleBrief({ id: 'brief-dedup-solo', displayMode: 'spatial-canvas' });
  const r1 = host.present(spatialBrief);
  assert.equal(r1.ok, true);
  assert.equal(r1.spatialExpanded, true);
  assert.equal(dock.isPinned(VISUAL_BRIEF_TAB_ID), true);
  assert.equal(dock.isCollapsed(), true, 'solo Brief Side-Dock collapses so no duplicate side panel appears');
  assert.equal(dock.isVisible(), false);
  assert.equal(dock.reservedWidth(), 0);
  assert.equal(expandSnapshots.length, 1);
  assert.equal(expandSnapshots[0].dockCollapsed, true, 'Side-Dock collapsed before onSpatialExpand');
  assert.equal(expandSnapshots[0].safeViewportWidth, 1440, 'getSafeViewport sees full 1440px width');

  // Clicking [카드로 접기] restores Side-Dock cleanly into Mode A shell
  host.collapseFromSpatialCanvas('brief-dedup-solo');
  assert.equal(collapseLog.length, 1);
  assert.equal(dock.isCollapsed(), false, 'collapse restores Side-Dock shell');
  assert.equal(dock.isVisible(), true);
  assert.equal(dock.activeEntry()?.id, VISUAL_BRIEF_TAB_ID);

  // Case 2: Another user tab (Chat) is pinned alongside Brief -> spatial expand switches to Chat (never forces duplicate Brief open)
  const chatCard = el('div', { id: 'card-chat-dedup', class: 'egd-canvas-card egd-chat-card', data: { deskWindowKind: 'chat' } });
  chatCard.style.left = '80px';
  chatCard.style.top = '80px';
  chatCard.style.width = '420px';
  chatCard.style.height = '480px';
  canvasLayer.appendChild(chatCard);
  assert.equal(dock.pinCard(chatCard, { activate: true }), true);
  assert.equal(dock.activeEntry()?.id, 'card-chat-dedup');

  // Presenting a new spatial-canvas brief keeps Chat active instead of duplicating Brief
  const r2 = host.present(sampleBrief({ id: 'brief-dedup-multi', displayMode: 'spatial-canvas' }));
  assert.equal(r2.ok, true);
  assert.equal(r2.spatialExpanded, true);
  assert.equal(dock.isCollapsed(), false, 'Side-Dock remains open for user Chat tab');
  assert.equal(dock.activeEntry()?.id, 'card-chat-dedup', 'Chat stays active instead of showing duplicate Brief tab');

  // Collapsing spatial brief folds smoothly back into the Brief tab in Side-Dock
  host.collapseFromSpatialCanvas('brief-dedup-multi');
  assert.equal(dock.isCollapsed(), false);
  assert.equal(dock.activeEntry()?.id, VISUAL_BRIEF_TAB_ID);

  // Manually expanding from Mode A Brief tab while Chat is also pinned switches Side-Dock to Chat
  assert.equal(host.expandToSpatialCanvas(), true);
  assert.equal(dock.isCollapsed(), false);
  assert.equal(dock.activeEntry()?.id, 'card-chat-dedup', 'manual expand switches Side-Dock away from duplicate Brief tab to Chat');

  host.dispose();
  dock.dispose();
});
