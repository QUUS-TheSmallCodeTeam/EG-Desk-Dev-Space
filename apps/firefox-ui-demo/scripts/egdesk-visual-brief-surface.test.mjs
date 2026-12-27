import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { summarizeBriefApprovals } from '../helper/egdesk-brief-schema.mjs';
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

test('VisualBriefHost approval receipt: deferred cancellation respects live updates, dismissal and selection', async t => {
  const id = 'brief-receipt', other = 'brief-other';
  const receipt = (version = 1, status = 'pending') => sampleBrief({
    id, title: `문서 ${version}`, displayMode: 'side-dock',
    blocks: [
      { id: 'overview', type: 'hero', headline: '요약' },
      { id: 'receipt', type: 'approval-receipt', requestId: 'req-local', actionType: 'external-post',
        headline: '문서 변경', targetLabel: '테스트 문서', previewLines: [`변경안 ${version}`], consequence: '문서 내용이 변경됩니다.', status },
    ],
    steps: [{ id: 'one', title: '요약', blockIds: ['overview'] }, { id: 'two', title: '확인', blockIds: ['receipt'] }],
  });
  for (const [scenario, outcome] of [
    ['updated', 'error'], ['updated', 'conflict'], ['updated', 'success'],
    ['dismiss', 'error'], ['dismiss', 'success'], ['remote-dismiss', 'conflict'],
    ['other', 'error'], ['reselect', 'error'], ['reopen', 'success'], ['normal', 'success'],
  ]) await t.test(`${scenario} then ${outcome}`, async t => {
    const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
    const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
    const response = Promise.withResolvers(), calls = [];
    const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
      fetchJson(path, options) {
        calls.push({ path, ...options });
        return path.endsWith('/approval') ? response.promise : Promise.resolve({ ok: true });
      },
    });
    t.after(() => { host.dispose(); dock.dispose(); });
    const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
    const root = () => dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
    assert.ok(host.present(receipt()).ok);
    get('step-next').click();
    root().scrollTop = 135;
    root().parentNode.scrollTop = 41;
    get('approval-cancel').click();
    assert.deepEqual(calls, [{ path: `/v1/brief/${id}/approval`, method: 'POST',
      body: { blockId: 'receipt', requestId: 'req-local', decision: 'cancelled' } }]);
    assert.equal(await host.updateApprovalReceipt({ briefId: id, blockId: 'receipt', decision: 'cancelled' }), false);
    if (scenario === 'updated') {
      host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 12, brief: receipt(2, 'cancelled') });
      assert.equal(host.getActive().title, '문서 2');
    } else if (scenario === 'other') {
      host.handleBridgeEvent({ type: 'brief.updated', seq: 13, brief: sampleBrief({ id: other }) });
    } else if (scenario === 'reselect') {
      host.present(sampleBrief({ id: other }));
      assert.ok(await host.selectBrief(id));
    } else if (scenario === 'dismiss' || scenario === 'remote-dismiss' || scenario === 'reopen') {
      if (scenario === 'remote-dismiss') host.handleBridgeEvent({ type: 'brief.dismissed', id, seq: 13 });
      else get('dismiss').click();
      assert.equal(host.getActive(), null);
      assert.deepEqual(host.getHistory(), []);
      assert.ok(host.present(scenario === 'reopen' ? receipt(3) : sampleBrief({ id: other })).ok);
    }
    if (scenario === 'dismiss' || scenario === 'remote-dismiss' || scenario === 'reopen') {
      host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 12, brief: receipt(2, 'cancelled') });
    }
    if (outcome === 'error') response.reject(new Error('offline'));
    else if (outcome === 'conflict') response.resolve({ ok: false, status: 409, brief: receipt() });
    else response.resolve({ ok: true, brief: receipt(1, 'cancelled') });
    await new Promise(resolve => setImmediate(resolve));
    if (scenario === 'dismiss' || scenario === 'remote-dismiss' || scenario === 'reopen') {
      host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 12, brief: receipt(2, 'cancelled') });
    }
    assert.equal(calls.filter(call => call.path.endsWith('/approval')).length, 1);
    if (scenario === 'dismiss' || scenario === 'remote-dismiss') {
      assert.equal(host.getActive().id, other);
      assert.deepEqual(host.getHistory().map(item => item.id), [other]);
      get('more-menu-btn').click();
      assert.ok(!root().querySelectorAll('[data-testid="vbrief-history-item"]').some(item => item.dataset.briefId === id));
      return;
    }
    const version = scenario === 'updated' ? 2 : scenario === 'reopen' ? 3 : 1;
    const status = scenario === 'updated' || scenario === 'normal' ? 'cancelled' : 'pending';
    assert.equal(host.getActive().blocks[1].status, status);
    assert.equal(host.getHistory().find(item => item.id === id).title, `문서 ${version}`);
    assert.equal(get('approval-preview').textContent, `변경안 ${version}`);
    assert.equal(get('approval-receipt').dataset.status, status);
    if (scenario === 'updated') {
      const cancel = get('approval-cancel');
      assert.ok(cancel.disabled || cancel.hasAttribute('disabled') || cancel.parentNode.hidden);
      assert.equal(get('step-counter').textContent, '2 / 2');
      assert.deepEqual([root().scrollTop, root().parentNode.scrollTop, host.getHostMode()], [135, 41, 'side-dock']);
    }
  });

  for (const mode of ['sse', 'http', 'error', 'duplicate', 're-expand', 'invalid', 'sync', 'local',
    'wrong-response', 'stale-response', 'mixed']) {
    await t.test(`approval update preserves presentation: ${mode}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      win.CustomEvent = class { constructor(type, opts) { this.type = type; Object.assign(this, opts); } };
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const calls = [], expansions = [];
      const spatial = (requestId = 'req-local') => {
        const brief = receipt();
        brief.displayMode = 'spatial-canvas';
        brief.blocks[1].requestId = requestId;
        if (mode === 'mixed') {
          brief.blocks.push({ ...brief.blocks[1], id: 'other-receipt', requestId: 'unchanged' });
          brief.steps[1].blockIds.push('other-receipt');
        }
        return brief;
      };
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        onSpatialExpand: (_, ctx) => expansions.push(Boolean(ctx.isUpdate)),
        fetchJson(path, { body }) {
          if (path.endsWith('includeHistory=1')) return Promise.resolve({ ok: true, seq: 13, brief: spatial('new') });
          assert.equal(body.decision, 'cancelled');
          const d = Promise.withResolvers();
          calls.push(d);
          return d.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
      const click = key => get(key).click();
      const fresh = mode === 'sync' || mode === 'local' || mode === 'mixed';
      const requestId = fresh ? 'new' : 'req-local';
      const brief = spatial(requestId);
      const decision = { status: 'cancelled', decidedAt: 1700000000014 };
      Object.assign(brief.blocks[1], decision);
      const update = { blockId: 'receipt', requestId, ...decision, brief, seq: 14 };
      const event = { type: 'brief.approval.updated', id, ...update };
      host.handleBridgeEvent({ type: 'brief.presented', seq: 10, brief: spatial() });
      if (fresh) {
        await host.dismiss(id, { remote: false });
        host.handleBridgeEvent(event);
        assert.deepEqual(host.getHistory(), []);
        if (mode === 'sync') assert.ok(await host.syncFromBridge());
        else assert.ok(host.present(spatial(requestId)).ok);
      }
      click('spatial-toggle');
      click('step-next');
      assert.equal(host.isSpatialExpanded(), false);
      let before = expansions.length;
      if (mode === 'invalid') {
        const changed = structuredClone(brief);
        changed.blocks[1].requestId = 'another';
        for (const mismatch of [{ id: other }, { brief: { ...brief, id: other } }, { brief: changed },
          { blockId: 'other' }, { requestId: 'other' }, { status: 'pending' }, { decidedAt: 1 },
          { seq: 9 }, { seq: 10 }, { seq: undefined }, { seq: 14.5 }]) {
          host.handleBridgeEvent({ ...event, ...mismatch });
          assert.equal(host.getActive().blocks[1].status, 'pending');
          assert.deepEqual(host.getHistory().map(h => h.id), [id]);
        }
      }
      const invalidResponse = mode === 'wrong-response' || mode === 'stale-response';
      if (invalidResponse || ['http', 'error', 'duplicate'].includes(mode)) {
        click('approval-cancel');
        if (mode === 'duplicate') {
          host.handleBridgeEvent({ type: 'brief.updated', id, seq: 11, brief: spatial() });
          if (host.isSpatialExpanded()) click('spatial-toggle');
          before = expansions.length;
          click('approval-cancel');
          assert.equal(host.isSpatialExpanded(), false);
        }
        assert.equal(calls.length, 1);
        if (mode === 'error') calls[0].reject(new Error('offline'));
        else if (mode === 'wrong-response') calls[0].resolve({ ok: true, ...update, requestId: other });
        else if (mode === 'stale-response') calls[0].resolve({ ok: true, ...update, seq: 9 });
        else calls[0].resolve({ ok: true, alreadySettled: false, ...update });
        await new Promise(resolve => setImmediate(resolve));
      } else {
        if (mode === 're-expand') click('spatial-toggle');
        host.handleBridgeEvent(event);
      }
      assert.equal(host.isSpatialExpanded(), mode === 're-expand');
      assert.equal(get('spatial-toggle').getAttribute('aria-pressed'), String(mode === 're-expand'));
      assert.equal(expansions.length, before + (mode === 're-expand' ? 2 : 0));
      assert.equal(get('step-counter').textContent, '2 / 2');
      assert.equal(get('approval-receipt').dataset.status, invalidResponse || mode === 'error' ? 'pending' : 'cancelled');
    });
  }

  for (const change of ['add', 'remove', 'replace']) {
    for (const channel of ['http', 'echo', 'invalid', 'other-error']) {
      await t.test(`receipt cancellation before sibling update: ${change}, ${channel}`, async t => {
        const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
        const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
        const calls = [];
        const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
          fetchJson(path, { body }) {
            assert.equal(body.decision, 'cancelled');
            const deferred = Promise.withResolvers();
            calls.push(deferred);
            return deferred.promise;
          },
        });
        t.after(() => { host.dispose(); dock.dispose(); });
        const make = ids => {
          const brief = receipt();
          for (const [index, requestId] of ids.entries()) {
            const block = { ...brief.blocks[1], id: `peer-${index}`, requestId };
            brief.blocks.push(block);
            brief.steps[1].blockIds.push(block.id);
          }
          return brief;
        };
        const nextIds = change === 'add' ? ['second', 'third'] : change === 'remove' ? [] : ['replacement'];
        const all = key => Array.from(dock.getElement().querySelectorAll(`[data-testid="vbrief-${key}"]`));
        host.handleBridgeEvent({ type: 'brief.presented', seq: 1, brief: make(['second']) });
        all('step-next')[0].click();
        all('approval-cancel')[0].click();
        if (channel === 'other-error') all('approval-cancel')[1].click();
        const decision = { status: 'cancelled', decidedAt: 1700000000003 };
        const snapshot = make(nextIds);
        snapshot.title = 'Unverified changes';
        Object.assign(snapshot.blocks[1], decision, { previewLines: ['Unverified preview'] });
        const message = { seq: 3, brief: snapshot, blockId: 'receipt', requestId: 'req-local', ...decision };
        const event = { type: 'brief.approval.updated', id, ...message };
        if (channel === 'echo') {
          assert.ok(host.handleBridgeEvent(event));
          calls[0].reject(new Error('offline'));
        } else if (channel === 'invalid') {
          for (const mismatch of [{ id: other }, { requestId: 'second' }, { status: 'pending' },
            { blockId: 'peer-0' }, { decidedAt: 1 }, { seq: 1 }, { seq: 2.5 }]) {
            assert.equal(host.handleBridgeEvent({ ...event, ...mismatch }), false);
          }
          calls[0].resolve({ ok: true, ...message, requestId: 'wrong' });
        } else calls[0].resolve({ ok: true, ...message });
        await new Promise(resolve => setImmediate(resolve));
        if (channel === 'other-error') {
          calls[1].reject(new Error('offline'));
          await new Promise(resolve => setImmediate(resolve));
        }
        const check = (ids, status) => {
          const active = host.getActive();
          assert.equal(active.title, '문서 1');
          assert.deepEqual(active.blocks[1].previewLines, ['변경안 1']);
          assert.deepEqual(active.blocks.slice(2).map(b => b.requestId), ids);
          const states = [status, ...ids.map(() => 'pending')];
          assert.deepEqual(active.blocks.slice(1).map(b => b.status), states);
          assert.deepEqual(all('approval-receipt').map(el => el.dataset.status), states);
          if (status === 'cancelled') assert.equal(active.blocks[1].decidedAt, decision.decidedAt);
          assert.equal(calls.length, channel === 'other-error' ? 2 : 1);
        };
        if (channel === 'invalid') {
          check(['second'], 'pending');
          assert.ok(host.handleBridgeEvent(event));
        }
        check(['second'], 'cancelled');
        host.handleBridgeEvent({ type: 'brief.updated', id, seq: 2, brief: make(nextIds) });
        check(nextIds, 'cancelled');
        host.handleBridgeEvent(event);
        check(nextIds, 'cancelled');
      });
    }
  }

  for (const scenario of ['add', 'replace', 'remove', 'sync-note', 'changed-target', 'closed', 'reopened', 'away']) {
    await t.test(`latest snapshot while cancellation is pending: ${scenario}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const latest = Promise.withResolvers(), cancel = Promise.withResolvers(), calls = [];
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, options) {
          calls.push(path);
          if (path.endsWith('includeHistory=1')) return latest.promise;
          assert.equal(options.body.decision, 'cancelled');
          return cancel.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const snapshot = (version, peerIds) => {
        const brief = receipt(version);
        brief.displayMode = 'spatial-canvas';
        for (const [index, requestId] of peerIds.entries()) {
          const block = { ...brief.blocks[1], id: `other-${index}`, requestId };
          brief.blocks.push(block);
          brief.steps[1].blockIds.push(block.id);
        }
        return brief;
      };
      const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
      host.handleBridgeEvent({ type: 'brief.presented', seq: 1, brief: snapshot(1, ['peer']) });
      host.collapseFromSpatialCanvas(id);
      get('step-next').click();
      get('approval-cancel').click();
      const syncing = host.syncFromBridge();
      const peers = scenario === 'remove' ? [] : scenario === 'add' ? ['peer', 'third']
        : scenario === 'sync-note' ? ['peer'] : ['replacement'];
      const updated = snapshot(2, peers);
      const noted = scenario === 'sync-note';
      const history = [{ id, title: updated.title }];
      const reply = { ok: true, blockId: 'receipt', requestId: 'req-local', seq: noted ? 4 : 3,
        status: 'cancelled', decidedAt: 1700000000004, brief: structuredClone(updated) };
      Object.assign(reply.brief.blocks[1], { status: reply.status, decidedAt: reply.decidedAt });
      if (scenario === 'closed' || scenario === 'reopened') {
        await host.dismiss(id, { remote: false });
        if (scenario === 'reopened') host.present(receipt(5));
      }
      if (scenario === 'away') host.present(sampleBrief({ id: other }));
      if (scenario === 'changed-target') updated.blocks[1].requestId = 'different';
      if (!noted && scenario !== 'changed-target') {
        host.handleBridgeEvent({ type: 'brief.approval.updated', id, ...reply });
        cancel.resolve(reply);
        await new Promise(resolve => setImmediate(resolve));
      }
      latest.resolve({ ok: true, brief: updated, seq: 2, history });
      await syncing;
      if (scenario === 'closed') {
        assert.equal(host.getActive(), null);
        assert.deepEqual(host.getHistory(), []);
        return;
      }
      if (scenario === 'reopened') {
        assert.equal(host.getActive().title, '문서 5');
        assert.equal(host.getActive().blocks[1].status, 'pending');
        return;
      }
      if (scenario === 'away') {
        assert.equal(host.getActive().id, other);
        assert.ok(await host.selectBrief(id));
      } else {
        assert.equal(host.isSpatialExpanded(), false);
        assert.equal(get('step-counter').textContent, '2 / 2');
      }
      if (noted) {
        const note = { blockIndex: 1, blockId: 'receipt', text: '검토', updatedAt: 1700000000003 };
        reply.brief.userNotes = [note];
        host.handleBridgeEvent({ type: 'brief.note.updated', id, seq: 3, brief: { ...updated, userNotes: [note] } });
      }
      if (noted || scenario === 'changed-target') {
        cancel.resolve(reply);
        await new Promise(resolve => setImmediate(resolve));
      }
      const active = host.getActive();
      assert.equal(active.title, updated.title);
      assert.equal(active.blocks[1].requestId, updated.blocks[1].requestId);
      assert.deepEqual(active.blocks.slice(2).map(b => b.requestId), peers);
      assert.equal(active.blocks[1].status, scenario === 'changed-target' ? 'pending' : 'cancelled');
      assert.equal(get('approval-receipt').dataset.status, active.blocks[1].status);
      if (noted) assert.equal(active.userNotes[0].text, '검토');
      assert.deepEqual(calls, [`/v1/brief/${id}/approval`, '/v1/brief/latest?includeHistory=1']);
    });
  }

  await t.test('latest keeps the local presentation through re-selection, a note and overlapping reads', async t => {
    const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
    const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
    const reads = [];
    const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
      fetchJson(path, { method }) {
        assert.equal(method, 'GET');
        assert.equal(path, '/v1/brief/latest?includeHistory=1');
        const read = Promise.withResolvers();
        reads.push(read);
        return read.promise;
      },
    });
    t.after(() => { host.dispose(); dock.dispose(); });
    host.present(receipt());
    const older = host.syncFromBridge(), newer = host.syncFromBridge();
    host.present(sampleBrief({ id: other }));
    assert.ok(await host.selectBrief(id));
    host.handleBridgeEvent({ type: 'brief.note.updated', id, seq: 2, brief: receipt(2) });
    reads[0].resolve({ ok: true, seq: 3, brief: receipt(3) });
    assert.ok(await older);
    reads[1].resolve({ ok: true, seq: 4, brief: receipt(4, 'cancelled') });
    assert.ok(await newer);
    assert.equal(host.getActive().title, '문서 4');
    assert.equal(host.getActive().blocks[1].status, 'cancelled');
  });

  for (const scenario of ['empty', 'reverse', 'background', 'away', 'closed', 'remote-close',
    'reopened', 'new-sync', 'local-before-close', 'event-before-close', 'cancel-error', 'cancel-409']) {
    await t.test(`overlapping first latest reads: ${scenario}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const reads = [], writes = [], cancel = Promise.withResolvers();
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, options) {
          if (path === '/v1/brief/latest?includeHistory=1' && options.method === 'GET') {
            const read = Promise.withResolvers();
            reads.push(read);
            return read.promise;
          }
          writes.push({ path, ...options });
          return cancel.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
      const snapshot = (seq, status) => {
        const brief = receipt(seq, status);
        return { ok: true, seq, brief, history: [{ id, title: brief.title }] };
      };
      if (scenario === 'background') host.present(sampleBrief({ id: other }));
      const first = host.syncFromBridge(), second = host.syncFromBridge();
      assert.equal(reads.length, 2);
      if (scenario === 'local-before-close' || scenario === 'event-before-close') {
        if (scenario === 'local-before-close') host.present(receipt(5));
        else host.handleBridgeEvent({ type: 'brief.presented', id, seq: 5, brief: receipt(5) });
        await host.dismiss(id, { remote: false });
        reads[0].resolve(snapshot(1, 'pending'));
        reads[1].resolve(snapshot(2, 'cancelled'));
        assert.deepEqual([await first, await second], [false, false]);
        assert.equal(host.getActive(), null);
        assert.deepEqual(host.getHistory(), []);
        return;
      }
      if (scenario === 'reverse') {
        reads[1].resolve(snapshot(2, 'cancelled'));
        assert.ok(await second);
        reads[0].resolve(snapshot(1, 'pending'));
        assert.equal(await first, false);
      } else {
        reads[0].resolve(snapshot(1, 'pending'));
        assert.ok(await first);
        if (scenario === 'away') host.present(sampleBrief({ id: other }));
        if (scenario === 'remote-close') host.handleBridgeEvent({ type: 'brief.dismissed', id });
        if (['closed', 'reopened', 'new-sync'].includes(scenario)) await host.dismiss(id, { remote: false });
        if (scenario === 'reopened') host.present(receipt(5));
        if (scenario === 'new-sync') {
          const fresh = host.syncFromBridge();
          reads[2].resolve(snapshot(2, 'pending'));
          assert.ok(await fresh);
        }
        if (scenario.startsWith('cancel-')) {
          get('step-next').click();
          get('approval-cancel').click();
          assert.deepEqual(writes, [{ path: `/v1/brief/${id}/approval`, method: 'POST',
            body: { blockId: 'receipt', requestId: 'req-local', decision: 'cancelled' } }]);
        }
        reads[1].resolve(snapshot(scenario === 'new-sync' ? 3 : 2, 'cancelled'));
        const applied = await second;
        if (scenario.startsWith('cancel-')) {
          if (scenario === 'cancel-error') cancel.reject(Error('offline'));
          else cancel.resolve({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(get('step-counter').textContent, '2 / 2');
        }
        if (scenario === 'closed' || scenario === 'remote-close') {
          assert.equal(host.getActive(), null);
          assert.deepEqual(host.getHistory(), []);
          assert.equal(applied, false);
          return;
        }
        if (scenario === 'reopened' || scenario === 'new-sync') {
          assert.equal(host.getActive().title, scenario === 'reopened' ? '문서 5' : '문서 2');
          assert.equal(host.getActive().blocks[1].status, 'pending');
          assert.equal(applied, false);
          return;
        }
        if (scenario === 'background' || scenario === 'away') {
          assert.equal(host.getActive().id, other);
          assert.ok(await host.selectBrief(id));
        }
        assert.equal(host.getActive().blocks[1].status, 'cancelled');
        assert.ok(applied);
      }
      assert.equal(host.getActive().title, '문서 2');
      assert.equal(get('approval-receipt').dataset.status, 'cancelled');
    });
  }

  for (const scenario of ['presented', 'same-seq', 'older', 'replaced', 'ordinary-local', 'remote-close',
    'close-present', 'close-retry', 'close-other', 'http-error', 'http-409', 'echo',
    'repeated-event', 'late-event', 'later-request', 'ordinary-away']) {
    await t.test(`first latest read across bridge events: ${scenario}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const reads = [], writes = [], cancel = Promise.withResolvers();
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, options) {
          if (path === '/v1/brief/latest?includeHistory=1' && options.method === 'GET') {
            const read = Promise.withResolvers();
            reads.push(read);
            return read.promise;
          }
          writes.push({ path, ...options });
          return cancel.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
      const show = (seq, brief) => host.handleBridgeEvent({ type: 'brief.presented', seq, id, brief });
      const first = host.syncFromBridge();
      assert.equal(reads.length, 1);
      if (scenario === 'remote-close' || scenario.startsWith('close-')) {
        host.handleBridgeEvent({ type: 'brief.dismissed', id });
        if (scenario === 'close-present') show(1, receipt(5));
        if (scenario === 'close-retry') {
          const retry = host.syncFromBridge();
          reads[1].resolve({ ok: true, seq: 1, brief: receipt(5) });
          assert.ok(await retry);
        }
        const different = scenario === 'close-other';
        const brief = different ? { ...receipt(6), id: other } : receipt(2, 'cancelled');
        reads[0].resolve({ ok: true, seq: 2, brief, history: [{ id, title: '문서 2' }] });
        assert.equal(await first, different);
        assert.deepEqual(writes, []);
        if (scenario === 'remote-close') {
          assert.equal(host.getActive(), null);
          assert.deepEqual(host.getHistory(), []);
        } else {
          assert.equal(host.getActive().title, different ? '문서 6' : '문서 5');
          assert.equal(host.getActive().blocks[1].status, 'pending');
          assert.deepEqual(host.getHistory().map(item => item.id), [different ? other : id]);
        }
        return;
      }
      if (scenario.startsWith('ordinary-')) {
        host.present(sampleBrief({ id, title: '별도 문서' }));
        if (scenario === 'ordinary-away') host.present(sampleBrief({ id: other }));
      } else show(scenario === 'same-seq' ? 2 : scenario === 'older' ? 3 : 1, receipt(1));
      if (scenario === 'repeated-event') show(1, receipt(1));
      if (scenario === 'replaced') show(2, receipt(5));
      if (scenario.startsWith('http-')) {
        get('step-next').click();
        get('approval-cancel').click();
        assert.deepEqual(writes, [{ path: `/v1/brief/${id}/approval`, method: 'POST',
          body: { blockId: 'receipt', requestId: 'req-local', decision: 'cancelled' } }]);
      }
      const updated = receipt(2, 'cancelled');
      reads[0].resolve({ ok: true, seq: scenario === 'replaced' ? 3 : 2, brief: updated });
      const accepted = await first;
      if (scenario.startsWith('http-')) {
        if (scenario === 'http-error') cancel.reject(Error('offline'));
        else cancel.resolve({ ok: false, status: 409, code: 'ALREADY_DECIDED' });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(get('step-counter').textContent, '2 / 2');
      } else assert.deepEqual(writes, []);
      if (scenario === 'echo') {
        assert.equal(host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 2, brief: updated }), false);
      }
      if (scenario === 'late-event') show(1, receipt(1));
      const blocked = ['same-seq', 'older', 'replaced'].includes(scenario) || scenario.startsWith('ordinary-');
      assert.equal(accepted, !blocked);
      if (scenario.startsWith('ordinary-')) {
        if (scenario === 'ordinary-away') {
          assert.equal(host.getActive().id, other);
          assert.ok(await host.selectBrief(id));
        }
        assert.equal(host.getActive().title, '별도 문서');
        return;
      }
      assert.equal(host.getActive().title, scenario === 'replaced' ? '문서 5' : blocked ? '문서 1' : '문서 2');
      assert.equal(host.getActive().blocks[1].status, blocked ? 'pending' : 'cancelled');
      assert.equal(get('approval-receipt').dataset.status, blocked ? 'pending' : 'cancelled');
      if (scenario === 'later-request') {
        const next = receipt(3);
        next.blocks[1].requestId = 'req-new';
        assert.ok(show(3, next));
        assert.equal(host.getActive().blocks[1].requestId, 'req-new');
        assert.equal(get('approval-receipt').dataset.status, 'pending');
      }
    });
  }

  for (const scenario of ['get-first', 'event-first', 'deferred', 'deferred-cache', 'other', 'selected',
    'cancelled', 'close-cache', 'close-active', 'close-fresh', 'during-close', 'after-close',
    'during-error', 'inactive', 'reselect', 'retry', 'round-trip', 'wrong-request', 'note-before', 'note-after']) {
    await t.test(`receipt presentation after latest: ${scenario}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const reads = [], writes = [], closing = Promise.withResolvers();
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, options) {
          if (path === '/v1/brief/latest?includeHistory=1' && options.method === 'GET') {
            const read = Promise.withResolvers();
            reads.push(read);
            return read.promise;
          }
          writes.push([path, options.method]);
          return closing.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const status = () => dock.getElement()?.querySelector('[data-testid="vbrief-approval-receipt"]')?.dataset.status;
      const show = (brief, seq, replaceActive = true) => host.handleBridgeEvent({
        type: 'brief.presented', id: brief.id, brief, seq, replaceActive,
      });
      const resolve = (seq, brief) => reads.shift().resolve({ ok: true, brief, seq, history: [{ id, title: brief.title }] });
      if (['during-close', 'after-close', 'during-error', 'retry'].includes(scenario)) {
        show(receipt(), 1);
        const dismissal = host.dismiss(id);
        assert.deepEqual(writes, [[`/v1/brief/${id}/dismiss`, 'POST']]);
        const pending = host.syncFromBridge();
        if (scenario === 'during-close') resolve(1, receipt());
        if (scenario === 'during-error' || scenario === 'retry') closing.reject(Error('offline'));
        else closing.resolve({ ok: true, deleted: true });
        await dismissal;
        if (scenario !== 'during-close') resolve(1, receipt());
        assert.equal(await pending, false);
        assert.equal(host.getActive(), null);
        assert.deepEqual(host.getHistory(), []);
        const fresh = host.syncFromBridge();
        const retry = scenario === 'retry';
        resolve(retry ? 1 : 3, receipt(retry ? 1 : 3));
        assert.ok(await fresh);
        assert.equal(host.getActive().title, retry ? '문서 1' : '문서 3');
        return;
      }
      const a = sampleBrief({ id: other });
      if (scenario === 'inactive' || scenario === 'reselect') {
        show(receipt(), 1);
        const pending = host.syncFromBridge();
        show(a, 3);
        if (scenario === 'reselect') assert.ok(await host.selectBrief(id));
        resolve(2, receipt(2, 'cancelled'));
        assert.ok(await pending);
        assert.equal(host.getActive().id, scenario === 'reselect' ? id : other);
        assert.ok(host.getHistory().some(item => item.id === other));
        assert.ok(await host.selectBrief(id));
        assert.equal(status(), 'cancelled');
        return;
      }
      show(a, 1);
      if (scenario === 'deferred-cache') show(receipt(1), 2, false);
      const pending = host.syncFromBridge();
      if (scenario === 'round-trip') {
        host.present(sampleBrief({ id: 'third-doc' }));
        assert.ok(await host.selectBrief(other));
      }
      if (scenario === 'event-first' || scenario === 'close-active') show(receipt(3), 3);
      const note = () => host.handleBridgeEvent({ type: 'brief.note.updated', id: other, seq: 4,
        brief: { ...a, userNotes: [{ text: '검토', blockIndex: 0, updatedAt: 1700000000004 }] } });
      if (scenario === 'note-before') note();
      resolve(3, receipt(3));
      await pending;
      if (scenario === 'note-after') note();
      if (scenario.startsWith('close-')) {
        await host.dismiss(id, { remote: false });
        assert.equal(show(receipt(3), 3), false);
        assert.ok(!host.getHistory().some(item => item.id === id));
        if (scenario === 'close-fresh') {
          assert.ok(show(receipt(4), 4));
          assert.equal(host.getActive().title, '문서 4');
        } else assert.equal(host.getActive()?.id ?? null, scenario === 'close-active' ? null : other);
        return;
      }
      if (scenario === 'other') show(sampleBrief({ id: 'third-doc' }), 4);
      if (scenario === 'selected') {
        await host.selectBrief(id);
        await host.selectBrief(other);
      }
      if (scenario === 'cancelled') {
        host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 4, brief: receipt(4, 'cancelled') });
      }
      if (scenario === 'wrong-request') {
        const unrelated = receipt(3);
        unrelated.blocks[1].requestId = 'unrelated';
        assert.equal(show(unrelated, 3), false);
        assert.equal(host.getActive().id, other);
      }
      const activate = ['get-first', 'deferred-cache', 'wrong-request', 'note-before', 'note-after'].includes(scenario);
      assert.equal(show(receipt(3), 3, scenario !== 'deferred'), activate);
      assert.equal(show(receipt(3), 3), false);
      const want = scenario === 'other' ? 'third-doc' : activate || scenario === 'event-first' ? id : other;
      assert.equal(host.getActive().id, want);
      if (scenario.startsWith('note-')) {
        assert.ok(await host.selectBrief(other));
        assert.equal(host.getActive().userNotes[0].text, '검토');
      }
      if (scenario === 'cancelled') {
        assert.ok(await host.selectBrief(id));
        assert.equal(status(), 'cancelled');
      }
      assert.deepEqual(writes, []);
    });
  }

  for (const scenario of ['global', 'confirmed', 'defer', 'older', 'wrong-key', 'expired', 'selected',
    'BGC', 'GBC', '12BC', '21BC', '1B2C', 'B12C', 'two-click', 'late-close', 'local-close',
    'wire-change-add', 'wire-change-remove', 'wire-change-title', 'wire-change-manual', 'wire-change-older',
    'wire-edit-check', 'wire-edit-check-menu', 'wire-edit-check-local', 'wire-edit-check-cancel',
    'wire-edit-title-check', 'wire-edit-title-check-menu', 'wire-edit-note-check', 'wire-edit-note-check-local',
    'wire-edit-preview', 'wire-edit-preview-menu', 'wire-edit-preview-local', 'wire-edit-preview-cancel',
    'wire-edit-preview-check', 'wire-edit-preview-check-gap', 'wire-edit-preview-note-gap',
    'wire-edit-check-close', 'wire-edit-preview-close', 'wire-edit-title-sse', 'wire-edit-title-local-sse',
    'wire-edit-check-invalid-status', 'wire-edit-check-invalid-id', 'wire-edit-check-invalid-block',
    'wire-edit-check-invalid-sibling', 'wire-edit-preview-invalid-content', 'wire-edit-preview-invalid-key',
    'wire-tail-erase-menu', 'wire-tail-card-menu', 'wire-tail-title-menu',
    'wire-tail-erase-local', 'wire-tail-card-local', 'wire-tail-title-local',
    'wire-tail-title-cancel', 'wire-tail-title-cancel-menu', 'wire-tail-title-cancel-local',
    'wire-tail-title-cancel-unstamped', 'wire-tail-title-cancel-earlier',
    'wire-tail-title-replay', 'wire-tail-title-local-close',
    'wire-tail-erase-close', 'wire-tail-card-close', 'wire-tail-title-close',
    'wire-tail-card-post', 'wire-tail-card-post-first', 'wire-tail-card-event-first',
    'wire-repeated-same', 'wire-repeated-later',
    'wire-choice-GDS', 'wire-choice-DGS', 'wire-choice-DSG', 'wire-choice-DSE', 'wire-choice-local',
    'wire-series-fresh', 'wire-series-same', 'wire-series-defer', 'wire-series-close', 'wire-series-choice',
    'wire-series-replay', 'wire-series-newer', 'wire-series-early-choice', 'wire-series-delete',
    'wire-delete-one', 'wire-delete-none', 'wire-delete-last', 'wire-delete-manual', 'wire-delete-older',
    'wire-delete-later', 'wire-delete-final-close', 'wire-delete-bad-count', 'wire-delete-bad-content',
    'wire-delete-target', 'wire-delete-defer', 'wire-delete-other', 'wire-delete-other-close',
    'wire-embedded', 'wire-before', 'wire-defer', 'wire-live', 'wire-note-last', 'wire-present-last',
    'wire-append', 'wire-other', 'wire-append-choice', 'wire-append-newer',
    'wire-erase', 'wire-erase-choice', 'wire-erase-older', 'wire-erase-newer',
    'wire-cold', 'wire-cold-cancel', 'wire-cold-note', 'wire-cold-replay', 'wire-cold-choice',
    'wire-cold-mismatch', 'wire-cold-twice', 'wire-cold-closed',
    'republish-EG', 'republish-GE', 'republish-cached', 'republish-older', 'republish-tied',
    'republish-defer', 'republish-select', 'republish-note', 'republish-cancel', 'republish-edited',
    'republish-confirmed', 'republish-deferred-first', 'republish-same',
    'preview-first', 'preview-deferred', 'preview-selected', 'preview-close', 'preview-later-choice',
    'initial-get-same', 'initial-get-preview', 'initial-get-replay', 'initial-get-selected', 'initial-get-double',
    'initial-get-cancel', 'initial-get-old-preview', 'initial-get-newer',
    'local-unstamped', 'local-before', 'local-after', 'local-tied', 'local-deferred', 'local-reselect', 'local-event-first', 'local-older-event',
    'repeat-now', 'repeat-defer', 'repeat-select', 'repeat-cancel', 'repeat-close-target', 'repeat-newer',
    'reopen-defer', 'reopen-defer-close', 'reopen-defer-select', 'reopen-defer-newer',
    'reopen-before-close', 'reopen-before-close-key', 'reopen-key', 'reopen-global', 'reopen-cancel', 'reopen-replay', 'reopen-stale', 'reopen-cold',
    'same-pair', 'fresh-key', 'same-key-reissue', 'old-title', 'wrong-close', 'repeat-close', 'newer-close']) {
    await t.test(`latest watermark and first presentation: ${scenario}`, async t => {
      let receiptReply;
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const reads = [];
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, options) {
          if (receiptReply && path.endsWith('/approval')) return receiptReply(path, options);
          assert.equal(path, '/v1/brief/latest?includeHistory=1');
          assert.equal(options.method, 'GET');
          const read = Promise.withResolvers();
          reads.push(read);
          return read.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const b = { ...receipt(2), createdAt: 1700000000002 };
      const c = { ...receipt(3), id: 'doc-next', createdAt: 1700000000003 };
      const show = (brief, seq, replaceActive = true) => host.handleBridgeEvent({
        type: 'brief.presented', seq, id: brief.id, replaceActive, brief: structuredClone(brief),
      });
      const load = () => {
        const result = host.syncFromBridge(), read = reads.at(-1);
        return (brief, seq) => {
          read.resolve({ ok: true, seq, brief: structuredClone(brief) });
          return result;
        };
      };
      if (scenario.startsWith('wire-')) {
        const base = b.createdAt;
        let now = base;
        const store = createVisualBriefStore({ dataDir: null, now: () => now });
        const issue = (brief, replaceActive = true) => {
          const result = store.present(brief, { replaceActive });
          assert.ok(result.ok);
          return { type: 'brief.presented', brief: result.brief, seq: result.seq, replaceActive };
        };
        const send = event => host.handleBridgeEvent(structuredClone(event));
        const note = text => {
          const result = store.upsertBriefUserNote(id, { blockIndex: 0, blockId: 'overview', text });
          assert.ok(result.ok);
          const { brief, seq, userNotes, userNotesCount } = result;
          return { type: 'brief.note.updated', action: 'upsert-note', id, blockIndex: 0, nodeId: null, brief, seq, userNotes, userNotesCount };
        };
        const resolve = async pending => {
          const brief = store.latest(), approvalSummary = summarizeBriefApprovals(brief);
          if (scenario === 'wire-cold-mismatch') approvalSummary.receipts[0].requestId = 'wrong';
          reads.at(-1).resolve({ ok: true, brief, seq: store.stats().seq, approvalSummary, history: store.list({ full: false }) });
          await pending;
        };
        const old = issue(receipt(), false);
        const next = receipt(2);
        next.blocks[1].requestId = 'fresh';
        if (scenario.startsWith('wire-edit-')) {
          const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
          const menu = () => {
            get('more-menu-btn').click();
            return Array.from(dock.getElement().querySelectorAll('[data-testid="vbrief-history-item"]'));
          };
          const pick = async item => {
            assert.ok(item);
            item.click();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(host.getActive().id, item.dataset.briefId);
          };
          const sseFirst = scenario.endsWith('-sse');
          const local = scenario.includes('-local');
          const manual = !local && (scenario.endsWith('-menu') || sseFirst);
          if (manual) send(issue(c));
          if (local || manual) send(issue(sampleBrief({ id: other })));
          const pending = host.syncFromBridge();
          assert.ok(store.dismiss(id));
          now += 10;
          if (scenario.includes('-check')) {
            next.blocks.push({ id: 'tasks', type: 'checklist', title: '할 일', items: [
              { id: 'one', label: '첫 항목', status: 'todo' }, { id: 'two', label: '둘째 항목', status: 'done' },
            ] });
            next.steps.push({ id: 'three', title: '목록', blockIds: ['tasks'] });
          }
          const fresh = issue(next);
          const edits = [];
          const update = patch => {
            const { ok, brief, seq } = store.updateBrief(id, patch);
            assert.ok(ok);
            edits.push({ type: 'brief.updated', id, brief, seq });
          };
          now += 10;
          if (scenario.includes('-title')) update({ title: '고친 제목' });
          if (scenario.includes('-note-check')) edits.push(note('새 메모'));
          if (scenario.includes('-preview')) {
            const blocks = store.get(id).blocks;
            blocks[1].previewLines = ['개정한 미리보기'];
            update({ blocks });
            if (scenario.endsWith('-gap')) edits.pop();
            if (scenario.endsWith('-note-gap')) {
              now += 10;
              edits.push(note('후속 메모'));
            }
          }
          if (scenario.includes('-check')) {
            now += 10;
            const opts = { blockId: 'tasks', itemIndex: 0, status: 'done' };
            const { ok, brief, seq } = store.updateChecklistItem(id, opts);
            assert.ok(ok);
            edits.push({ type: 'brief.checklist.updated', id, ...opts, brief, seq });
          }
          if (scenario.endsWith('-cancel')) {
            now += 10;
            const { ok, brief, seq } = store.setApprovalReceiptStatus(id, { blockId: 'receipt', requestId: 'fresh', decision: 'cancelled' });
            assert.ok(ok);
            edits.push({ type: 'brief.approval.updated', id, brief, seq });
          }
          if (!sseFirst) await resolve(pending);
          send({ type: 'brief.dismissed', id });
          send(fresh);
          if (manual) await pick(menu().find(item => item.dataset.briefId === c.id));
          if (local) assert.ok(host.presentLocal({ ...c, createdAt: now + 10 }).ok);
          if (local || manual) get('step-next').click();
          if (scenario.includes('-invalid-')) {
            const bad = structuredClone(edits[0]);
            if (scenario.endsWith('-status')) bad.status = 'todo';
            if (scenario.endsWith('-id')) bad.itemId = 'two';
            if (scenario.endsWith('-block')) bad.blockId = 'other';
            if (scenario.endsWith('-sibling')) bad.brief.blocks[2].items[1].status = 'todo';
            if (scenario.endsWith('-content')) bad.brief.blocks[1].previewLines = ['다른 미리보기'];
            if (scenario.endsWith('-key')) bad.brief.blocks[1].requestId = 'another';
            send(bad);
            assert.equal(host.getActive(), null);
            assert.deepEqual(host.getHistory(), []);
            return;
          }
          edits.forEach(send);
          if (scenario.endsWith('-gap')) {
            assert.equal(host.getActive(), null);
            assert.deepEqual(host.getHistory(), []);
            return;
          }
          if (sseFirst) await resolve(pending);
          if (scenario.endsWith('-close')) {
            assert.ok(store.dismiss(id));
            send({ type: 'brief.dismissed', id });
            edits.forEach(send);
            assert.equal(host.getActive(), null);
            assert.deepEqual(host.getHistory(), []);
            return;
          }
          const expected = store.get(id);
          const active = local || manual ? c.id : id;
          assert.equal(host.getHistory().find(item => item.id === id)?.title, expected.title);
          assert.equal(host.getActive()?.id, active);
          if (active === c.id) assert.equal(get('step-counter').textContent, '2 / 2');
          if (local || manual) {
            const entries = menu();
            assert.deepEqual(entries.filter(item => item.dataset.active === 'true').map(item => item.dataset.briefId), [active]);
            const item = entries.find(entry => entry.dataset.briefId === id);
            assert.equal(item?.textContent, expected.title);
            assert.equal(item.getAttribute('title'), expected.title);
            await pick(item);
          } else assert.deepEqual(host.getHistory().map(entry => entry.id), [id]);
          assert.equal(host.getActive().title, expected.title);
          assert.equal(host.getActive().blocks[1].requestId, 'fresh');
          assert.equal(get('approval-preview').textContent, expected.blocks[1].previewLines[0]);
          assert.equal(get('approval-receipt').dataset.status, expected.blocks[1].status);
          assert.deepEqual(host.getActive().blocks[2]?.items, expected.blocks[2]?.items);
          assert.deepEqual(host.getActive().userNotes, expected.userNotes);
          return;
        }
        if (scenario.startsWith('wire-tail-')) {
          const get = key => dock.getElement().querySelector(`[data-testid="vbrief-${key}"]`);
          const item = key => {
            get('more-menu-btn').click();
            return Array.from(dock.getElement().querySelectorAll('[data-testid="vbrief-history-item"]'))
              .find(node => node.dataset.briefId === key);
          };
          const pick = async key => {
            const target = item(key);
            assert.ok(target, 'rendered history item: ' + key);
            target.click();
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(host.getActive().id, key);
          };
          const cancel = () => {
            now += 10;
            const result = store.setApprovalReceiptStatus(id, { blockId: 'receipt', requestId: 'fresh', decision: 'cancelled' });
            assert.ok(result.ok);
            const { brief, seq } = result;
            return { type: 'brief.approval.updated', id, brief, seq, blockId: 'receipt', requestId: 'fresh',
              status: 'cancelled', decidedAt: brief.blocks[1].decidedAt };
          };
          send(issue(c));
          send(issue(sampleBrief({ id: other })));
          const pending = host.syncFromBridge();
          assert.ok(store.dismiss(id));
          now += 10;
          if (scenario.includes('-erase')) next.userNotes = [{ text: '메모', blockIndex: 0, blockId: 'overview' }];
          const fresh = issue(next);
          now += 10;
          let change;
          if (scenario.includes('-title')) {
            const { brief, seq } = store.updateBrief(id, { title: '수정한 제목' });
            change = { type: 'brief.updated', id, brief, seq };
          } else if (scenario.includes('-card')) {
            const added = store.appendBriefUserCard(id, { body: '카드 추가' });
            assert.ok(added.ok);
            change = { ...added, type: 'brief.note.updated', action: 'add-card', id };
          } else change = note('');
          const decision = scenario.includes('-cancel') ? cancel() : null;
          await resolve(pending);
          send({ type: 'brief.dismissed', id });
          send(fresh);
          if (scenario.endsWith('-unstamped') || scenario.endsWith('-earlier')) {
            change.brief = structuredClone(change.brief);
            if (scenario.endsWith('-earlier')) change.brief.updatedAt = fresh.brief.updatedAt - 1;
            else delete change.brief.updatedAt;
            send(change);
            send(decision);
            assert.equal(host.getActive().id, other);
            assert.ok(!host.getHistory().some(entry => entry.id === id));
            assert.ok(!item(id));
            return;
          }
          const local = scenario.endsWith('-local');
          if (local) assert.ok(host.presentLocal({ ...c, createdAt: now + 10 }).ok);
          else if (!scenario.endsWith('-cancel')) await pick(c.id);
          if (scenario.endsWith('-local-close')) await host.dismiss(id, { remote: false });
          send(change);
          if (decision) send(decision);
          assert.equal(host.getActive().id, scenario.endsWith('-cancel') ? id : c.id);
          if (scenario.endsWith('-close') || scenario.endsWith('-replay')) {
            assert.ok(store.dismiss(id));
            if (!scenario.endsWith('-local-close')) send({ type: 'brief.dismissed', id });
            if (scenario.endsWith('-replay')) send(change);
            assert.equal(host.getActive().id, c.id);
            assert.ok(!host.getHistory().some(entry => entry.id === id));
            assert.ok(!item(id));
            now += 10;
            send(issue(receipt(4)));
            assert.equal(host.getActive().title, receipt(4).title);
            return;
          }
          const expected = store.get(id);
          assert.equal(host.getHistory().find(entry => entry.id === id)?.title, expected.title);
          await pick(id);
          assert.equal(host.getActive().title, expected.title);
          assert.deepEqual(host.getActive().blocks.map(block => block.body), expected.blocks.map(block => block.body));
          assert.deepEqual(host.getActive().userNotes ?? [], expected.userNotes ?? []);
          assert.equal(get('approval-receipt').dataset.status, decision ? 'cancelled' : 'pending');
          if (scenario.endsWith('-post') || scenario.endsWith('-first')) {
            const reply = Promise.withResolvers(), calls = [];
            receiptReply = (path, options) => { calls.push({ path, ...options }); return reply.promise; };
            get('step-next').click();
            get('approval-cancel').click();
            assert.deepEqual(calls, [{ path: '/v1/brief/' + id + '/approval', method: 'POST',
              body: { blockId: 'receipt', requestId: 'fresh', decision: 'cancelled' } }]);
            const update = cancel();
            await pick(c.id);
            if (scenario.endsWith('-event-first')) send(update);
            reply.resolve({ ok: true, ...structuredClone(update) });
            await new Promise(resolve => setImmediate(resolve));
            if (scenario.endsWith('-post-first')) send(update);
            assert.equal(host.getActive().id, c.id);
            await pick(id);
            assert.equal(host.getActive().blocks[1].status, 'cancelled');
            assert.equal(get('approval-receipt').dataset.status, 'cancelled');
            assert.equal(calls.length, 1);
          }
          return;
        }
        if (scenario.startsWith('wire-repeated-')) {
          send(issue(c));
          send(issue(sampleBrief({ id: other })));
          const pending = host.syncFromBridge();
          const close = () => send({ type: 'brief.dismissed', id });
          assert.ok(store.dismiss(id));
          const first = issue(next);
          assert.ok(store.dismiss(id));
          if (scenario.endsWith('later')) now++;
          const last = issue(next);
          await resolve(pending);
          close();
          assert.ok(await host.selectBrief(c.id));
          send(first);
          close();
          send(last);
          assert.equal(host.getActive().id, c.id);
          assert.ok(host.getHistory().some(item => item.id === id));
          now++;
          send(issue(receipt(4)));
          assert.equal(host.getActive().title, receipt(4).title);
          return;
        }
        if (scenario.startsWith('wire-choice-')) {
          send(old);
          send(issue(c));
          send(issue(sampleBrief({ id: other })));
          const pending = host.syncFromBridge();
          assert.ok(store.dismiss(id));
          now += 10;
          const x = issue(next);
          const order = scenario.endsWith('local') ? 'DGS' : scenario.slice(-3);
          if (order === 'GDS') await resolve(pending);
          send({ type: 'brief.dismissed', id });
          if (order === 'DGS') await resolve(pending);
          if (scenario.endsWith('local')) assert.ok(host.presentLocal({ ...c, createdAt: now + 10 }).ok);
          else assert.ok(await host.selectBrief(c.id));
          if (order === 'DSG') await resolve(pending);
          send(x);
          if (order === 'DSE') await resolve(pending);
          assert.equal(host.getActive().id, c.id);
          assert.ok(host.getHistory().some(item => item.id === id));
          assert.ok(await host.selectBrief(id));
          assert.equal(host.getActive().title, next.title);
          return;
        }
        if (scenario.startsWith('wire-change-')) {
          send(old);
          send(issue(c));
          const pending = host.syncFromBridge();
          const early = scenario.endsWith('older');
          const local = () => assert.ok(host.presentLocal(sampleBrief({ id: other, createdAt: base + 10 })).ok);
          if (!early) local();
          now = base + (early ? 5 : 20);
          const x = issue(next);
          if (early) local();
          const events = [];
          if (scenario.endsWith('title')) {
            const { brief, seq } = store.updateBrief(id, { title: '제목 변경' });
            events.push({ type: 'brief.updated', id, brief, seq });
          } else {
            const add = store.appendBriefUserCard(id, { body: '추가' });
            assert.ok(add.ok);
            events.push({ ...add, type: 'brief.note.updated', action: 'add-card', id });
            if (scenario.endsWith('remove')) {
              const remove = store.removeBriefUserCard(id, add.block.id);
              assert.ok(remove.ok);
              events.push({ ...remove, type: 'brief.note.updated', action: 'remove-card', id });
            }
          }
          await resolve(pending);
          send(x);
          if (scenario.endsWith('manual')) assert.ok(await host.selectBrief(c.id));
          events.forEach(send);
          assert.equal(host.getActive().id, scenario.endsWith('manual') ? c.id : early ? other : id);
          assert.ok(await host.selectBrief(id));
          assert.equal(host.getActive().title, store.get(id).title);
          assert.deepEqual(host.getActive().blocks.map(v => v.id), store.get(id).blocks.map(v => v.id));
          return;
        }
        if (scenario.startsWith('wire-series-')) {
          const pending = host.syncFromBridge();
          const close = () => send({ type: 'brief.dismissed', id });
          assert.ok(store.dismiss(id));
          if (scenario === 'wire-series-delete') next.userNotes = [{ text: '메모', blockIndex: 0, blockId: 'overview' }];
          const first = issue(next, scenario !== 'wire-series-defer');
          now += 10;
          if (scenario === 'wire-series-close') assert.ok(store.dismiss(id));
          const update = scenario === 'wire-series-delete' ? note('') : null;
          const last = update || issue(scenario === 'wire-series-same' ? next : receipt(3));
          if (scenario === 'wire-series-early-choice') {
            close();
            assert.ok(host.presentLocal({ ...c, createdAt: now + 10 }).ok);
          }
          await resolve(pending);
          if (scenario !== 'wire-series-early-choice') close();
          if (scenario === 'wire-series-replay') assert.equal(send(old), false);
          send(first);
          if (scenario === 'wire-series-close') close();
          if (scenario === 'wire-series-choice') assert.ok(host.presentLocal(c).ok);
          if (scenario === 'wire-series-newer') show(c, 8);
          send(last);
          const selected = scenario.endsWith('choice') || scenario.endsWith('newer');
          const expected = selected ? c.title : scenario === 'wire-series-replay' ? null : store.latest().title;
          assert.equal(host.getActive()?.id ?? null, selected ? c.id : expected ? id : null);
          assert.equal(host.getActive()?.title ?? null, expected);
          if (update) assert.equal(host.getActive().userNotes?.length ?? 0, 0);
          else assert.equal(send(last), false);
          return;
        }
        if (scenario.startsWith('wire-delete-')) {
          send(old);
          now++;
          send(issue({ ...c, userNotes: [{ text: '별도 메모', blockIndex: 0, blockId: 'overview' }] }));
          const pending = host.syncFromBridge();
          const early = scenario === 'wire-delete-older';
          const choose = () => assert.ok(host.presentLocal(sampleBrief({ id: other, createdAt: base + 10 })).ok);
          const local = !['wire-delete-none', 'wire-delete-last'].includes(scenario);
          if (local && !early) choose();
          now = base + (early ? 5 : 20);
          next.userNotes = [{ text: '첫 메모', blockIndex: 0, blockId: 'overview' }];
          if (scenario !== 'wire-delete-last') next.userNotes.push({ text: '남길 메모', blockIndex: 1, blockId: 'receipt' });
          const x = issue(next, scenario !== 'wire-delete-defer');
          if (early) choose();
          now += 25;
          const events = [];
          if (!scenario.startsWith('wire-delete-other')) events.push(note(''));
          if (scenario.endsWith('-close')) {
            assert.ok(store.dismiss(c.id));
            events.push({ type: 'brief.dismissed', id: c.id });
          } else if (scenario.endsWith('-other') || scenario.endsWith('-later')) {
            const result = store.upsertBriefUserNote(c.id, { blockIndex: 0, blockId: 'overview', text: scenario.endsWith('-other') ? '' : '별도 변경' });
            assert.ok(result.ok);
            const { seq, brief, userNotes, userNotesCount } = result;
            events.push({ type: 'brief.note.updated', action: 'upsert-note', id: c.id, seq, brief, userNotes, userNotesCount });
          }
          await resolve(pending);
          send(x);
          if (scenario === 'wire-delete-manual') assert.ok(await host.selectBrief(c.id));
          if (scenario === 'wire-delete-target') await host.dismiss(id, { remote: false });
          if (scenario === 'wire-delete-bad-count') events[0].userNotesCount = 0;
          if (scenario === 'wire-delete-bad-content') events[0].brief.userNotes[0].text = '다른 메모';
          for (const event of events) send(event);
          const blocked = early || scenario.includes('-bad-') || scenario.endsWith('-target') || scenario.endsWith('-defer');
          assert.equal(host.getActive().id, scenario === 'wire-delete-manual' ? c.id : blocked ? other : id);
          assert.equal(send(x), false);
          if (scenario === 'wire-delete-target') assert.ok(!host.getHistory().some(item => item.id === id));
          if (host.getActive().id === id) assert.deepEqual(host.getActive().userNotes, store.get(id).userNotes);
          return;
        }
        if (scenario.startsWith('wire-cold')) {
          const pending = host.syncFromBridge();
          assert.ok(store.dismiss(id));
          now += 10;
          const fresh = issue(next);
          now++;
          if (scenario === 'wire-cold-cancel') assert.ok(store.setApprovalReceiptStatus(id, {
            blockId: 'receipt', requestId: 'fresh', decision: 'cancelled',
          }).ok);
          if (scenario === 'wire-cold-note') note('개정 메모');
          await resolve(pending);
          const close = () => send({ type: 'brief.dismissed', id });
          if (scenario === 'wire-cold-closed') send(fresh);
          close();
          if (scenario === 'wire-cold-twice') close();
          if (scenario === 'wire-cold-replay') assert.equal(send(old), false);
          if (scenario === 'wire-cold-choice') assert.ok(host.presentLocal(c).ok);
          const activate = ['wire-cold', 'wire-cold-note', 'wire-cold-cancel'].includes(scenario);
          assert.equal(send(fresh), activate);
          assert.equal(send(fresh), false);
          assert.equal(host.getActive()?.id ?? null, activate ? id : scenario === 'wire-cold-choice' ? c.id : null);
          if (scenario === 'wire-cold-cancel') assert.equal(host.getActive().blocks[1].status, 'cancelled');
          if (scenario === 'wire-cold-note') assert.equal(host.getActive().userNotes[0].text, '개정 메모');
          return;
        }
        send(old);
        now++;
        send(issue(c));
        const pending = host.syncFromBridge();
        const early = ['wire-before', 'wire-note-last', 'wire-erase-older'].includes(scenario);
        const erase = scenario.startsWith('wire-erase');
        now = base + 5;
        const previous = scenario === 'wire-present-last' ? note('이전 메모') : null;
        const publish = () => issue({ ...next, userNotes: [{ text: '동봉 메모', blockIndex: 0, blockId: 'overview',
          ...(erase ? { updatedAt: base + 2 } : {}) }] }, scenario !== 'wire-defer');
        let fresh = early ? publish() : null;
        assert.ok(host.presentLocal(sampleBrief({ id: other, createdAt: base + 10 })).ok);
        now = base + 20;
        fresh ??= publish();
        now += 10;
        const update = erase ? note('') : scenario === 'wire-note-last' || scenario.startsWith('wire-append') ? note('후속 메모') : null;
        let unrelated;
        if (scenario === 'wire-other') {
          const result = store.upsertBriefUserNote(c.id, { blockIndex: 0, blockId: 'overview', text: '다른 문서' });
          assert.ok(result.ok);
          unrelated = { type: 'brief.note.updated', id: c.id, seq: result.seq, brief: result.brief };
        }
        if (scenario === 'wire-live') send(fresh);
        await resolve(pending);
        if (previous) send(previous);
        if (scenario !== 'wire-live') send(fresh);
        if (scenario.endsWith('-choice')) assert.ok(await host.selectBrief(other));
        if (scenario.endsWith('-newer')) show(c, 8);
        if (update || unrelated) send(update || unrelated);
        const activate = ['wire-embedded', 'wire-live', 'wire-present-last', 'wire-erase', 'wire-append', 'wire-other'].includes(scenario);
        assert.equal(host.getActive().id, activate ? id : scenario.endsWith('-newer') ? c.id : other);
        assert.equal(send(fresh), false);
        assert.ok(await host.selectBrief(id));
        assert.equal(host.getActive().userNotes?.[0]?.text, erase ? undefined : update ? '후속 메모' : '동봉 메모');
        return;
      }
      if (scenario.startsWith('preview-')) {
        show(sampleBrief({ id: other }), 1);
        b.updatedAt = b.createdAt;
        assert.ok(await load()(b, 2));
        if (scenario === 'preview-selected' || scenario === 'preview-close') assert.ok(await host.selectBrief(other));
        const next = structuredClone(b);
        next.blocks[1].previewLines = ['개정 문구'];
        const get = load();
        if (scenario === 'preview-later-choice') assert.ok(await host.selectBrief(other));
        const seq = scenario === 'preview-close' ? 4 : 3;
        assert.ok(await get(next, seq));
        if (scenario === 'preview-close') host.handleBridgeEvent({ type: 'brief.dismissed', id });
        assert.equal(show(b, 2), false);
        assert.equal(host.getActive().id, other);
        const activate = scenario !== 'preview-deferred' && scenario !== 'preview-later-choice';
        assert.equal(show(next, seq, scenario !== 'preview-deferred'), activate);
        assert.equal(show(next, seq), false);
        assert.equal(host.getActive().id, activate ? id : other);
        if (activate) assert.deepEqual(host.getActive().blocks[1].previewLines, next.blocks[1].previewLines);
        return;
      }
      if (scenario.startsWith('initial-get-')) {
        b.updatedAt = b.createdAt;
        assert.ok(await load()(b, 1));
        const next = structuredClone(b);
        if (scenario !== 'initial-get-same') next.blocks[1].previewLines = ['개정 문구'];
        const snapshot = structuredClone(next);
        if (scenario === 'initial-get-cancel') {
          snapshot.blocks[1].status = 'cancelled';
          snapshot.blocks[1].decidedAt = ++snapshot.updatedAt;
        }
        assert.ok(await load()(snapshot, scenario === 'initial-get-cancel' ? 4 : 3));
        const close = () => host.handleBridgeEvent({ type: 'brief.dismissed', id });
        close();
        assert.equal(host.getActive(), null);
        assert.equal(show(b, 1), false);
        if (scenario === 'initial-get-old-preview') assert.equal(show(b, 3), false);
        if (scenario === 'initial-get-replay') assert.equal(show(next, 2), false);
        if (scenario === 'initial-get-double') close();
        if (scenario === 'initial-get-selected') assert.ok(host.presentLocal(c).ok);
        if (scenario === 'initial-get-newer') show(c, 5);
        const blocked = ['initial-get-double', 'initial-get-selected', 'initial-get-newer'].includes(scenario);
        assert.equal(show(next, 3), !blocked);
        assert.equal(show(next, 3), false);
        if (blocked) assert.equal(host.getActive()?.id ?? null, scenario === 'initial-get-double' ? null : c.id);
        else {
          assert.deepEqual(host.getActive().blocks[1].previewLines, next.blocks[1].previewLines);
          assert.equal(host.getActive().blocks[1].status, snapshot.blocks[1].status);
        }
        return;
      }
      if (scenario.startsWith('republish-')) {
        const start = b.createdAt;
        const cached = ['republish-cached', 'republish-older', 'republish-tied'].includes(scenario);
        b.updatedAt = start;
        if (cached) show(b, 1, false);
        show(c, 2);
        const get = load();
        const stamp = start + 10;
        assert.ok(host.presentLocal(sampleBrief({ id: other, createdAt: stamp, updatedAt: stamp })).ok);
        if (scenario === 'republish-deferred-first') show(b, 3, false);
        const next = structuredClone(b);
        if (scenario !== 'republish-same') next.blocks[1].requestId = 'second-key';
        const early = ['republish-older', 'republish-note', 'republish-cancel'].includes(scenario);
        next.updatedAt = early ? start + 5 : scenario === 'republish-tied' ? stamp : start + 20;
        if (scenario === 'republish-edited') next.userNotes = [{ text: '검토', blockIndex: 1, updatedAt: next.updatedAt }];
        const snapshot = structuredClone(next);
        if (scenario === 'republish-note') {
          snapshot.updatedAt = start + 30;
          snapshot.userNotes = [{ text: '검토', blockIndex: 1, updatedAt: snapshot.updatedAt }];
        }
        if (scenario === 'republish-cancel' || scenario === 'republish-confirmed') {
          snapshot.updatedAt = start + 30;
          snapshot.blocks[1].status = 'cancelled';
          snapshot.blocks[1].decidedAt = snapshot.updatedAt;
        }
        const eventFirst = ['republish-EG', 'republish-older', 'republish-tied'].includes(scenario);
        if (eventFirst) show(next, 4);
        await get(snapshot, 5);
        if (!eventFirst) {
          assert.equal(host.getActive().id, other);
          if (scenario === 'republish-select') assert.ok(await host.selectBrief(other));
          show(next, 4, scenario !== 'republish-defer');
        }
        const activate = ['republish-EG', 'republish-GE', 'republish-cached', 'republish-same',
          'republish-deferred-first', 'republish-confirmed'].includes(scenario);
        assert.equal(host.getActive().id, activate ? id : other);
        assert.equal(show(next, 4), false);
        assert.ok(await host.selectBrief(id));
        assert.equal(host.getActive().blocks[1].requestId, next.blocks[1].requestId);
        assert.equal(host.getActive().blocks[1].status, snapshot.blocks[1].status);
        if (scenario === 'republish-note') assert.equal(host.getActive().userNotes[0].text, '검토');
        return;
      }
      if (scenario.startsWith('reopen-defer')) {
        show({ ...receipt(), createdAt: b.createdAt }, 1);
        show(sampleBrief({ id: other }), 2);
        b.blocks[1].requestId = 'new-request';
        const latest = structuredClone(b);
        latest.blocks[1].status = 'cancelled';
        assert.ok(await load()(latest, 6));
        const close = () => host.handleBridgeEvent({ type: 'brief.dismissed', id });
        close();
        show(b, 4, false);
        assert.equal(show(b, 4), false);
        assert.equal(host.getActive().id, other);
        if (scenario === 'reopen-defer-close') close();
        if (scenario === 'reopen-defer-select') assert.ok(await host.selectBrief(other));
        if (scenario === 'reopen-defer-newer') show(c, 7);
        assert.equal(show(b, 5), scenario === 'reopen-defer');
        assert.equal(show(b, 5), false);
        if (scenario === 'reopen-defer') assert.equal(host.getActive().blocks[1].status, 'cancelled');
        else assert.equal(host.getActive().id, scenario === 'reopen-defer-newer' ? c.id : other);
        return;
      }
      if (scenario.startsWith('reopen-')) {
        const prior = { ...receipt(), createdAt: b.createdAt };
        if (scenario !== 'reopen-cold') show(prior, 1);
        if (scenario === 'reopen-replay' || scenario === 'reopen-before-close') Object.assign(b, prior);
        else b.blocks[1].requestId = 'next-key';
        const latest = structuredClone(b);
        if (scenario === 'reopen-cancel') latest.blocks[1].status = 'cancelled';
        assert.ok(await load()(latest, scenario === 'reopen-key' ? 3 : 4));
        host.handleBridgeEvent({ type: 'brief.dismissed', id });
        assert.equal(host.getActive(), null);
        assert.equal(show(prior, 1), false);
        if (scenario.startsWith('reopen-before-close')) {
          assert.equal(show(b, 2), false);
          assert.equal(host.getActive(), null);
          return;
        }
        if (scenario === 'reopen-stale' || scenario === 'reopen-cold') {
          assert.equal(show(b, scenario === 'reopen-stale' ? 1 : 3), false);
          assert.equal(host.getActive(), null);
          return;
        }
        assert.ok(show(b, 3));
        assert.equal(show(b, 3), false);
        assert.equal(host.getActive().blocks[1].status, latest.blocks[1].status);
        return;
      }
      if (scenario.startsWith('local-') && scenario !== 'local-close') {
        const get = load();
        const offset = scenario === 'local-tied' ? 0 : ['local-after', 'local-older-event'].includes(scenario) ? 1 : -1;
        const stamp = b.createdAt + offset;
        const local = scenario === 'local-unstamped' ? { id: other } : { id: other, createdAt: stamp, updatedAt: stamp };
        assert.ok(host.presentLocal(sampleBrief(local)).ok);
        if (['local-event-first', 'local-older-event', 'local-unstamped'].includes(scenario)) {
          show(b, 2);
          await get(b, 2);
        } else {
          assert.ok(await get(b, 3));
          assert.equal(host.getActive().id, other);
          if (scenario === 'local-reselect') assert.ok(await host.selectBrief(other));
          show(b, 2, scenario !== 'local-deferred');
        }
        assert.equal(host.getActive().id, ['local-before', 'local-event-first'].includes(scenario) ? id : other);
        assert.equal(show(b, 2), false);
        assert.ok(await host.selectBrief(id));
        return;
      }
      if (scenario.startsWith('repeat-') && scenario !== 'repeat-close') {
        show(sampleBrief({ id: other }), 1);
        const latest = structuredClone(b);
        if (scenario === 'repeat-cancel') latest.blocks[1].status = 'cancelled';
        assert.ok(await load()(latest, scenario === 'repeat-cancel' ? 4 : 3));
        assert.equal(show(b, 2, false), false);
        assert.equal(show(b, 2), false);
        assert.equal(host.getActive().id, other);
        if (scenario === 'repeat-select') assert.ok(await host.selectBrief(other));
        if (scenario === 'repeat-close-target') await host.dismiss(id, { remote: false });
        if (scenario === 'repeat-newer') show(c, 4);
        const activate = scenario === 'repeat-now' || scenario === 'repeat-cancel';
        assert.equal(show(b, 3, scenario !== 'repeat-defer'), activate);
        assert.equal(show(b, 3), false);
        assert.equal(host.getActive().id, activate ? id : scenario === 'repeat-newer' ? c.id : other);
        if (activate) assert.equal(host.getActive().blocks[1].status, latest.blocks[1].status);
        return;
      }
      if (scenario.endsWith('-close')) {
        show({ ...receipt(), createdAt: 1700000000001 }, 1);
        await host.dismiss(id, { remote: false });
        assert.ok(await load()(b, 3));
        if (scenario === 'local-close') await host.dismiss(id, { remote: false });
        else host.handleBridgeEvent({ type: 'brief.dismissed', id });
        if (scenario === 'wrong-close') b.blocks[1].requestId = 'wrong-key';
        if (scenario === 'repeat-close') await host.dismiss(id, { remote: false });
        if (scenario === 'newer-close') show(c, 4);
        assert.equal(show(b, 3), scenario === 'late-close');
        assert.equal(show(b, 3), false);
        const expected = scenario === 'late-close' ? b.title : scenario === 'newer-close' ? c.title : null;
        assert.equal(host.getActive()?.title ?? null, expected);
        return;
      }
      if (scenario === 'BGC' || scenario === 'GBC') {
        const get = load();
        if (scenario === 'BGC') show(b, 1);
        await get(c, 2);
        if (scenario === 'GBC') show(b, 1);
        show(c, 2);
        assert.equal(host.getActive().id, c.id);
        return;
      }
      show(sampleBrief({ id: other }), 1);
      const first = load();
      if (scenario.includes('C') || scenario === 'two-click') {
        const second = load();
        for (const step of scenario === 'two-click' ? '21UBC' : scenario) {
          if (step === '1') await first(b, 2);
          if (step === '2') await second(c, 3);
          if (step === 'U') assert.ok(await host.selectBrief(other));
          if (step === 'B') show(b, 2);
          if (step === 'C') show(c, 3, scenario !== '12BC');
        }
        assert.equal(host.getActive().id, scenario === 'two-click' ? other : scenario === '12BC' ? id : c.id);
        return;
      }
      if (['same-pair', 'fresh-key', 'same-key-reissue', 'old-title'].includes(scenario)) {
        const second = load();
        b.updatedAt = b.createdAt;
        const newer = structuredClone(b);
        if (scenario === 'same-pair') {
          assert.ok(await first(b, 2));
          assert.ok(await second(newer, 3));
          assert.ok(show(b, 2));
          assert.equal(show(b, 2), false);
        } else {
          if (scenario === 'fresh-key') newer.blocks[1].requestId = 'next-key';
          if (scenario === 'old-title') newer.title = '새 문서';
          if (scenario === 'same-key-reissue') newer.updatedAt += 1;
          assert.ok(await second(newer, 3));
          assert.equal(await first(b, 2), false);
          assert.equal(show(b, 2), false);
          assert.equal(host.getActive().id, other);
          assert.ok(show(newer, 3));
        }
        assert.equal(host.getActive().id, id);
        return;
      }
      const latest = structuredClone(b);
      if (scenario === 'confirmed') latest.blocks[1].status = 'cancelled';
      assert.ok(await first(latest, 3));
      if (scenario === 'selected') assert.ok(await host.selectBrief(other));
      if (scenario === 'expired') show(c, 4);
      const eventBrief = structuredClone(b);
      if (scenario === 'wrong-key') eventBrief.blocks[1].requestId = 'unrelated';
      const activate = scenario === 'global' || scenario === 'confirmed';
      assert.equal(show(eventBrief, scenario === 'older' ? 1 : 2, scenario !== 'defer'), activate);
      assert.equal(show(eventBrief, scenario === 'older' ? 1 : 2), false);
      assert.equal(host.getActive().id, activate ? id : scenario === 'expired' ? c.id : other);
      if (scenario === 'older') {
        assert.ok(show(eventBrief, 2));
        assert.equal(show(eventBrief, 2), false);
      }
      if (scenario === 'confirmed') assert.equal(host.getActive().blocks[1].status, 'cancelled');
    });
  }

  const sequenced = ['ordered', 'reverse', 'sse-first', 'reselect', 'background',
    'repeat-error', 'repeat-409', 'repeat-sse', 'repeat-success', 'brief.updated', 'brief.note.updated', 'replaced'];
  const cases = [[0, 'error'], [1, 'error'], [0, '409'], [1, 'retry'], [0, 'updated'],
    ...sequenced.flatMap(mode => [[0, mode], [1, mode]])];
  for (const [first, outcome] of cases) {
    await t.test(`two receipts: first ${first + 1}, ${outcome}`, async t => {
      const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
      const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
      const calls = [];
      const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock,
        fetchJson(path, { body }) {
          const deferred = Promise.withResolvers();
          calls.push({ ...deferred, ...body });
          return deferred.promise;
        },
      });
      t.after(() => { host.dispose(); dock.dispose(); });
      const pair = (version = 1) => {
        const brief = receipt(version);
        brief.blocks.push({ ...brief.blocks[1], id: 'second', requestId: 'req-second' });
        brief.steps[1].blockIds.push('second');
        return brief;
      };
      const all = key => Array.from(dock.getElement().querySelectorAll(`[data-testid="vbrief-${key}"]`));
      const click = index => all('approval-cancel')[index].click();
      const check = statuses => {
        assert.deepEqual(host.getActive().blocks.slice(1).map(b => b.status), statuses);
        assert.deepEqual(all('approval-receipt').map(el => el.dataset.status), statuses);
        assert.deepEqual(all('approval-cancel').map(el => !el.disabled && !el.hasAttribute('disabled') && !el.parentNode.hidden),
          statuses.map(status => status === 'pending'));
      };
      assert.ok(host.present(pair()).ok);
      all('step-next')[0].click();
      click(0);
      click(1);
      assert.deepEqual(calls.map(c => [c.blockId, c.requestId, c.decision]),
        [['receipt', 'req-local', 'cancelled'], ['second', 'req-second', 'cancelled']]);
      check(['cancelled', 'cancelled']);
      if (sequenced.includes(outcome)) {
        const snapshot = seq => {
          const brief = pair();
          brief.blocks[first + 1].status = 'cancelled';
          if (seq === 12) brief.blocks[2 - first].status = 'cancelled';
          return { ok: true, brief, seq };
        };
        const reply = async seq => {
          calls[seq === 11 ? first : 1 - first].resolve(snapshot(seq));
          await new Promise(resolve => setImmediate(resolve));
        };
        const sse = seq => host.handleBridgeEvent({ type: 'brief.approval.updated', id, ...snapshot(seq) });
        if (outcome === 'replaced') {
          const replaced = pair(3);
          replaced.blocks[2 - first].requestId = 'req-new';
          host.handleBridgeEvent({ type: 'brief.updated', id, seq: 10, brief: replaced });
          calls[first].reject(new Error('offline'));
          await reply(12);
          check(['pending', 'pending']);
          assert.equal(host.getActive().blocks[2 - first].requestId, 'req-new');
          return;
        }
        if (outcome === 'reverse') {
          await reply(12);
          await reply(11);
        } else {
          if (outcome.startsWith('brief.')) host.handleBridgeEvent({ type: outcome, id, seq: 10, brief: pair() });
          if (outcome === 'sse-first' || outcome === 'repeat-sse') sse(11);
          await reply(11);
          const partial = first === 0 ? ['cancelled', 'pending'] : ['pending', 'cancelled'];
          check(partial);
          if (outcome.startsWith('repeat-')) {
            click(1 - first);
            check(partial);
            assert.equal(calls.length, 2);
            if (outcome !== 'repeat-success') {
              if (outcome === 'repeat-409') calls[1 - first].resolve({ ok: false, status: 409 });
              else calls[1 - first].reject(new Error('offline'));
              await new Promise(resolve => setImmediate(resolve));
              check(partial);
              click(1 - first);
              assert.equal(calls.length, 3);
              calls[2].resolve(snapshot(12));
              await new Promise(resolve => setImmediate(resolve));
              check(['cancelled', 'cancelled']);
              return;
            }
          }
          if (outcome === 'reselect' || outcome === 'background') {
            host.handleBridgeEvent({ type: 'brief.presented', seq: 20, brief: sampleBrief({ id: other }) });
            if (outcome === 'reselect') await host.selectBrief(id);
          }
          await reply(12);
          if (outcome === 'background') {
            assert.equal(host.getActive().id, other);
            await host.selectBrief(id);
          }
        }
        check(['cancelled', 'cancelled']);
        sse(11);
        if (outcome.startsWith('brief.')) host.handleBridgeEvent({ type: outcome, id, seq: 10, brief: pair() });
        check(['cancelled', 'cancelled']);
        assert.equal(calls.length, 2);
        if (outcome === 'ordered') {
          host.handleBridgeEvent({ type: 'brief.presented', seq: 13, brief: pair(3) });
          sse(12);
          assert.equal(host.getActive().title, '문서 3');
          check(['pending', 'pending']);
        }
        return;
      }
      calls[first].reject(new Error('offline'));
      await new Promise(resolve => setImmediate(resolve));
      check(first === 0 ? ['pending', 'cancelled'] : ['cancelled', 'pending']);
      if (outcome === 'retry') click(first);
      if (outcome === 'updated') {
        const next = pair(2);
        next.blocks[2].status = 'cancelled';
        host.handleBridgeEvent({ type: 'brief.approval.updated', id, seq: 12, brief: next });
      }
      if (outcome === '409') calls[1 - first].resolve({ ok: false, status: 409 });
      else calls[1 - first].reject(new Error('offline'));
      await new Promise(resolve => setImmediate(resolve));
      if (outcome === 'updated') {
        assert.equal(host.getActive().title, '문서 2');
        check(['pending', 'cancelled']);
      } else {
        if (outcome === 'retry') {
          check(['pending', 'cancelled']);
          assert.equal(calls[2].requestId, calls[first].requestId);
          calls[2].reject(new Error('offline'));
          await new Promise(resolve => setImmediate(resolve));
        }
        check(['pending', 'pending']);
      }
      assert.equal(calls.length, outcome === 'retry' ? 3 : 2);
    });
  }
});

test('VisualBriefHost approval receipt: matrix checklist recreated history and same-id preview edit republish preserve history and focus', async () => {
    const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
    const dock = createSideDock({
      window: win,
      document: doc,
      el,
      deskIcon,
      onRequestCanvasHost: () => canvasLayer,
    });
    const reads = [];
    const host = createVisualBriefHost({
      document: doc,
      window: win,
      getSideDock: () => dock,
      fetchJson: (path) => {
        const d = Promise.withResolvers();
        if (path === '/v1/brief/latest?includeHistory=1') reads.push(d);
        else d.resolve({ ok: true });
        return d.promise;
      },
      ringDurationMs: 0,
    });
    const ts = 1700000000000;
    const makeReceiptBrief = (id, rev, opts = {}) => ({
      schemaVersion: 2,
      id,
      title: opts.title || `문서 ${id} ${rev}`,
      displayMode: 'side-dock',
      layout: 'story',
      source: { agent: 'cli', label: '회귀 점검' },
      createdAt: opts.createdAt ?? ts + rev * 10,
      updatedAt: opts.updatedAt ?? ts + rev * 10,
      blocks: [
        { id: 'heading', type: 'hero', headline: '요약', lead: `판본 ${rev}` },
        {
          id: 'item-1',
          type: 'approval-receipt',
          requestId: `req-${id}-${rev}`,
          actionType: 'external-post',
          headline: '승인 항목',
          targetLabel: '대상',
          previewLines: opts.previewLines || [`미리보기 ${rev}`],
          consequence: '회귀 검증',
          status: 'pending',
        },
        ...(opts.matrix ? [{
          id: 'compare',
          type: 'checklist',
          variant: 'matrix',
          title: '비교',
          columns: ['구분', '합계'],
          rows: [{ label: '안 1', cells: [{ text: '일반', tone: 'neutral' }, { text: '3', tone: 'neutral' }] }],
        }] : []),
      ],
      steps: [
        { id: 'step-1', title: '요약', blockIds: ['heading'] },
        { id: 'step-2', title: '승인', blockIds: ['item-1'] },
        ...(opts.matrix ? [{ id: 'step-3', title: '비교', blockIds: ['compare'] }] : []),
      ],
    });

    // Case 1: Recreated receipt brief with matrix checklist edited before GET keeps history + focus
    host.handleBridgeEvent({ type: 'brief.presented', seq: 1, brief: makeReceiptBrief('doc-m', 1) });
    host.handleBridgeEvent({ type: 'brief.presented', seq: 2, brief: makeReceiptBrief('doc-other', 1) });
    const sync1 = host.syncFromBridge();
    const publishedMatrix = makeReceiptBrief('doc-m', 2, { matrix: true, createdAt: ts + 20, updatedAt: ts + 20 });
    const editedMatrix = makeReceiptBrief('doc-m', 2, {
      matrix: true,
      title: '수정한 매트릭스 문서',
      createdAt: ts + 20,
      updatedAt: ts + 30,
    });
    reads.pop().resolve({
      ok: true,
      seq: 5,
      brief: editedMatrix,
      history: [
        { id: 'doc-m', title: editedMatrix.title, updatedAt: editedMatrix.updatedAt },
        { id: 'doc-other', title: '문서 doc-other 1', updatedAt: ts + 10 },
      ],
    });
    await sync1;
    host.handleBridgeEvent({ type: 'brief.dismissed', id: 'doc-m' });
    host.handleBridgeEvent({ type: 'brief.presented', seq: 4, brief: publishedMatrix });
    host.handleBridgeEvent({ type: 'brief.updated', id: 'doc-m', seq: 5, brief: editedMatrix });
    assert.equal(host.getActive()?.id, 'doc-m');
    assert.equal(host.getActive()?.title, '수정한 매트릭스 문서');
    assert.ok(host.getHistory().some(item => item.id === 'doc-m' && item.title === '수정한 매트릭스 문서'));

    // Case 2: Same-id republish without dismiss + previewLines edit restores focus after brief.updated
    const sync2 = host.syncFromBridge();
    const publishedSame = makeReceiptBrief('doc-m', 3, { createdAt: ts + 50, updatedAt: ts + 50, previewLines: ['원본 미리보기'] });
    const editedSame = makeReceiptBrief('doc-m', 3, { createdAt: ts + 50, updatedAt: ts + 60, previewLines: ['수정 미리보기'] });
    reads.pop().resolve({
      ok: true,
      seq: 8,
      brief: editedSame,
      history: [
        { id: 'doc-m', title: editedSame.title, updatedAt: editedSame.updatedAt },
        { id: 'doc-other', title: '문서 doc-other 1', updatedAt: ts + 10 },
      ],
    });
    await sync2;
    await host.selectBrief('doc-other');
    assert.equal(host.getActive()?.id, 'doc-other');

    const sync3 = host.syncFromBridge();
    const publishedSame2 = makeReceiptBrief('doc-m', 4, { createdAt: ts + 70, updatedAt: ts + 70, previewLines: ['원본 4'] });
    const editedSame2 = makeReceiptBrief('doc-m', 4, { createdAt: ts + 70, updatedAt: ts + 80, previewLines: ['수정 4'] });
    reads.pop().resolve({
      ok: true,
      seq: 11,
      brief: editedSame2,
      history: [
        { id: 'doc-m', title: editedSame2.title, updatedAt: editedSame2.updatedAt },
        { id: 'doc-other', title: '문서 doc-other 1', updatedAt: ts + 10 },
      ],
    });
    await sync3;
    assert.equal(host.getActive()?.id, 'doc-other');
    host.handleBridgeEvent({ type: 'brief.presented', seq: 10, brief: publishedSame2 });
    host.handleBridgeEvent({ type: 'brief.updated', id: 'doc-m', seq: 11, brief: editedSame2 });
    assert.equal(host.getActive()?.id, 'doc-m');
    assert.deepEqual(host.getActive()?.blocks[1]?.previewLines, ['수정 4']);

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

test('The connect guide says first that there is no brief, and only once the bridge has said so', async () => {
  const answers = {
    none: async () => ({ ok: true, brief: null, history: [] }),
    refused: async () => ({ ok: false }),
    offline: async () => { throw new Error('offline'); },
  };
  for (const [name, fetchJson] of Object.entries(answers)) {
    const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
    const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
    const host = createVisualBriefHost({ document: doc, window: win, getSideDock: () => dock, fetchJson });
    assert.equal(await host.syncFromBridge(), false, name);
    assert.equal(host.presentStarterGuide({ port: 39228 }).ok, true, name);
    const { textContent } = dock.getElement().querySelector('[data-testid="egd-visual-brief"]');
    const [none, guide, how] = ['표시할 최신 Visual Brief가 아직 없습니다.', 'EG-Desk Visual Brief 연결 가이드', '연결 구조'].map(words => textContent.indexOf(words));
    assert.ok(guide >= 0 && guide < how, `${name}: the guide is there`);
    if (name === 'none') assert.ok(none >= 0 && none < guide, 'that there is no brief comes first, how to connect one under it');
    else assert.equal(none, -1, `${name}: a read that failed does not say there is none`);
    // The guide keeps its own name wherever it outlives this showing.
    assert.match(dock.activeEntry().label, /^브리프: EG-Desk Visual/, name);
    assert.equal(host.presentLocal('# 견적 비교\n\n바다산업이 낮습니다.', { title: '견적 비교' }).ok, true, name);
    const list = [...dock.getElement().querySelectorAll('[data-testid="vbrief-history-item"]')].map(item => item.textContent).join(' ');
    assert.match(list, /EG-Desk Visual Brief 연결 가이드/, name);
    assert.doesNotMatch(list, /아직 없습니다/, `${name}: a brief has come since`);
    host.dispose();
    dock.dispose();
  }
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

test("The keys go into the show when '발표' is pressed, stay in it at the last step, and go back to '발표' when it ends", () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  win.CustomEvent = class { constructor(type, opts) { this.type = type; Object.assign(this, opts); } };
  const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
  const started = [];
  const host = createVisualBriefHost({
    document: doc, window: win, getSideDock: () => dock, ringDurationMs: 0,
    spawnCanvasBriefCard: (brief, viewEl, { cardId, onClose }) => {
      const card = el('div', { id: cardId, class: 'egd-canvas-card egd-visual-brief-card' });
      const content = el('div', { class: 'egd-visual-brief-card-body' });
      content.appendChild(viewEl); card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle: () => {} };
      card._cleanup = onClose; canvasLayer.appendChild(card);
      return card;
    },
    closeCanvasCard: (card) => { card._cleanup?.(); card.remove(); },
    onPresentFocus: (card, brief, options) => started.push(options),
    onExitPresentFocus: () => {},
  });
  const part = (name) => (host.getHostMode() === 'canvas' ? canvasLayer : dock.getElement()).querySelector(`[data-testid="${name}"]`);
  const press = (name) => { const node = part(name); node.focus(); node.click(); };
  const other = el('textarea', {}); other.matches = (list) => list.includes('textarea');

  host.present(sampleBrief({ id: 'brief-keys', displayMode: 'side-dock' }));
  press('vbrief-present-focus');
  assert.equal(host.isPresenting(), true);
  assert.deepEqual(started[0], { pressed: true }, 'the desk hears that a person pressed it');

  // The step button that is out at the last step does not take the keys with it.
  while (!part('vbrief-presenter-next').disabled) press('vbrief-presenter-next');
  assert.equal(doc.activeElement, part('egd-visual-brief'));

  press('vbrief-presenter-exit');
  assert.equal(host.getHostMode(), 'side-dock');
  assert.equal(doc.activeElement, part('vbrief-present-focus'), 'back where it was pressed, in the side panel');

  // Escape comes by way of the focus view, and ends in the same place.
  press('vbrief-present-focus');
  doc.activeElement = null;
  host.exitPresentFocus({ fromFocusExit: true });
  assert.equal(doc.activeElement, part('vbrief-present-focus'));

  // Words being written somewhere else keep the keys, and a show no person started moves nothing.
  press('vbrief-present-focus');
  other.focus();
  host.exitPresentFocus({ fromFocusExit: true });
  assert.equal(doc.activeElement, other);
  host.presentInFocus();
  assert.deepEqual(started.at(-1), { pressed: false });
  doc.activeElement = null;
  host.exitPresentFocus({ fromFocusExit: true });
  assert.equal(doc.activeElement, null);

  host.dispose();
  dock.dispose();
});

test('The guide\'s diagram fits the side panel at its own size, and is the wide one again on the desk', () => {
  const { doc, win, el, deskIcon, canvasLayer } = miniDOM();
  const dock = createSideDock({ window: win, document: doc, el, deskIcon, onRequestCanvasHost: () => canvasLayer });
  const host = createVisualBriefHost({
    document: doc, window: win, getSideDock: () => dock, ringDurationMs: 0,
    spawnCanvasBriefCard: (brief, viewEl, { cardId }) => { const card = el('div', { id: cardId }); card.appendChild(viewEl); canvasLayer.appendChild(card); return card; },
    closeCanvasCard: (card) => card.remove(),
  });
  const width = (root) => Number(root.querySelector('.egd-vbrief-flow-svg').getAttribute('width'));
  host.presentStarterGuide();
  assert.equal(host.getHostMode(), 'side-dock');
  assert.ok(width(dock.getElement()) <= 378, `${width(dock.getElement())}px`);
  host.unpinToCanvas();
  assert.equal(width(canvasLayer), 990);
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
