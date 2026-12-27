import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';
import * as VisualBriefHost from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const surfaceCss = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

function createMiniDOM({ innerWidth = 1440, innerHeight = 900 } = {}) {
  const byId = new Map();
  const winListeners = new Map();
  const doc = {
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth,
    innerHeight,
    document: doc,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (fn) => { fn(0); return 1; },
    cancelAnimationFrame: () => {},
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
  };
  doc.defaultView = win;

  function makeClassList(owner) {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        const next = force === undefined ? !set.has(name) : Boolean(force);
        if (next) set.add(name);
        else set.delete(name);
        return next;
      },
      toArray() { return Array.from(set); },
      _owner: owner,
    };
  }

  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const styleProps = new Map();
    const children = [];
    let _id = '';
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      children,
      childNodes: children,
      dataset: {},
      hidden: false,
      disabled: false,
      offsetLeft: 100,
      offsetTop: 120,
      offsetWidth: 440,
      offsetHeight: 360,
      clientWidth: 440,
      clientHeight: 360,
      style: {
        setProperty(k, v) { styleProps.set(k, String(v)); },
        getPropertyValue(k) { return styleProps.get(k) || ''; },
        removeProperty(k) { styleProps.delete(k); },
      },
      get isConnected() {
        let cur = node;
        while (cur) {
          if (cur === doc.documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      get id() { return _id; },
      set id(val) {
        if (_id && byId.get(_id) === node) byId.delete(_id);
        _id = String(val || '');
        if (_id) byId.set(_id, node);
      },
      get className() { return node.classList.toArray().join(' '); },
      set className(val) {
        for (const existing of node.classList.toArray()) node.classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) node.classList.add(part);
      },
      get textContent() {
        return children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      set textContent(val) {
        children.length = 0;
        if (val !== undefined && val !== null && String(val) !== '') children.push(String(val));
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'id') node.id = str;
        if (key === 'class') node.className = str;
        if (key === 'hidden') node.hidden = true;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          node.dataset[camel] = str;
        }
      },
      getAttribute(name) {
        if (name === 'id') return _id || null;
        if (name === 'class') return node.className;
        return attrs.has(name) ? attrs.get(name) : null;
      },
      hasAttribute(name) { return attrs.has(name) || (name === 'id' && Boolean(_id)); },
      removeAttribute(name) {
        const key = String(name);
        attrs.delete(key);
        if (key === 'hidden') node.hidden = false;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete node.dataset[camel];
        }
      },
      appendChild(child) {
        if (child == null || child === false) return child;
        if (typeof child === 'object') {
          if (child.parentNode && child.parentNode !== node) child.parentNode.removeChild(child);
          child.parentNode = node;
        }
        children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) node.appendChild(n); },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentNode = null;
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      replaceChildren(...nodes) {
        for (const c of [...children]) node.removeChild(c);
        for (const n of nodes.flat(Infinity)) {
          if (n == null || n === false) continue;
          if (typeof n === 'string') children.push(n);
          else node.appendChild(n);
        }
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        event.target ??= node;
        let stopped = false;
        event.stopPropagation ??= () => { stopped = true; };
        event.preventDefault ??= () => {};
        let cur = node;
        while (cur) {
          event.currentTarget = cur;
          const list = cur._listeners?.get(event.type) || [];
          for (const fn of [...list]) fn(event);
          if (stopped || !event.bubbles) break;
          cur = cur.parentNode;
        }
        return true;
      },
      focus() { doc.activeElement = node; },
      getBoundingClientRect() {
        return { left: node.offsetLeft, top: node.offsetTop, width: node.offsetWidth, height: node.offsetHeight, right: node.offsetLeft + node.offsetWidth, bottom: node.offsetTop + node.offsetHeight };
      },
      querySelectorAll(sel) {
        const out = [];
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (n) => {
          if (!n || typeof n !== 'object') return;
          if (testIdMatch && n.dataset?.testid === testIdMatch[1]) out.push(n);
          else if (cls && n.classList?.contains?.(cls)) out.push(n);
          for (const c of n.children || []) walk(c);
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      _listeners: listeners,
    };
    node.classList = makeClassList(node);
    return node;
  }

  doc.createElement = createElement;
  doc.documentElement = createElement('html');
  doc.body = createElement('body');
  doc.documentElement.appendChild(doc.body);

  function el(tag, props = {}, ...children) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'id') node.id = String(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv == null) continue;
          const attrName = `data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          node.setAttribute(attrName, String(dv));
        }
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      if (typeof child === 'object') node.appendChild(child);
      else node.children.push(String(child));
    }
    return node;
  }

  const deskIcon = (name, cls = 'egd-ui-icon') => el('span', { class: cls, data: { icon: name } });
  return { win, doc, el, deskIcon };
}

test('1. Live 2-way Ontology <-> Canvas Entity Frames: auto-matching cards, 0-match fallback, and 2-way inspect', () => {
  const { doc } = createMiniDOM();
  const layer = doc.createElement('div');
  doc.body.appendChild(layer);

  // Open cards across Browser, File, Memo, Chat, and unrelated Browser
  const openCards = [
    { id: 'card-supabase', kind: 'browser', title: 'Supabase Studio - DB', url: 'https://supabase.com/dashboard/project/abc' },
    { id: 'card-deploy', kind: 'file', title: 'vercel.json', filePath: '/repo/infra/vercel.json' },
    { id: 'card-memo', kind: 'memo', title: '배포 메모', text: 'Supabase 서울 리전과 Vercel 배포 체크리스트' },
    { id: 'card-chat', kind: 'chat', title: '서버 인프라 대화', text: 'Supabase 연결 상태 확인' },
    { id: 'card-lunch', kind: 'browser', title: '점심 메뉴 추천', url: 'https://maps.example.com/lunch' },
  ];
  const subjectModel = {
    id: 'subj-server',
    label: '서버 인프라',
    aliases: ['Supabase', 'Vercel'],
    slices: [{ slice: 'present', entries: [{ title: 'Supabase 서울 리전 DB', note: 'Vercel 배포 연결' }] }],
  };

  // Match open Canvas cards automatically
  const matched = MapV2.matchCanvasCardsForSubject(subjectModel, openCards);
  assert.ok(matched.matchedCardIds.includes('card-supabase'), 'matches Supabase browser card');
  assert.ok(matched.matchedCardIds.includes('card-deploy'), 'matches Vercel file card');
  assert.ok(matched.matchedCardIds.includes('card-memo'), 'matches memo card');
  assert.ok(matched.matchedCardIds.includes('card-chat'), 'matches chat card');
  assert.equal(matched.matchedCardIds.includes('card-lunch'), false, 'excludes unrelated browser card');

  const cardRects = new Map([
    ['card-supabase', { x: 100, y: 120, width: 400, height: 280 }],
    ['card-deploy', { x: 540, y: 140, width: 360, height: 260 }],
    ['card-memo', { x: 120, y: 440, width: 340, height: 220 }],
    ['card-chat', { x: 500, y: 440, width: 420, height: 320 }],
  ]);

  const inspectedSubjects = [];
  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => cardRects.get(id) || null,
  });
  const controller = EntityFrames.createEntityFrameController(doc, {
    store,
    container: layer,
    onInspectSubject: (frame) => inspectedSubjects.push(frame.subjectId),
  });

  // Promote with auto-matched cards
  const res = store.promoteSubjectToFrame({
    subjectId: subjectModel.id,
    label: subjectModel.label,
    cardIds: matched.matchedCardIds,
    factCount: 3,
    factSummary: 'Supabase DB · Vercel 배포',
  });
  controller.syncAll();
  assert.equal(res.created, true);
  assert.equal(res.frame.cardIds.length, matched.matchedCardIds.length);
  const frameEl = controller.getElement(res.frame.frameId);
  assert.ok(frameEl);

  // Clicking fact badge opens Ontology Human Map focused on that subject
  const factBadge = frameEl.querySelector('[data-testid="entity-frame-fact-count"]');
  const inspectBtn = frameEl.querySelector('[data-testid="entity-frame-inspect-subject"]');
  assert.equal(factBadge.hidden, false);
  assert.equal(inspectBtn.hidden, true, 'no duplicate inspect button when fact badge is visible');
  factBadge.dispatchEvent({ type: 'click' });
  assert.deepEqual(inspectedSubjects, ['subj-server']);

  // 0-match subject still creates a clean titled Entity Frame near viewport center & exposes inspect button
  const zeroMatch = MapV2.matchCanvasCardsForSubject({ id: 'subj-new', label: '신규 마케팅 캠페인' }, openCards);
  assert.deepEqual(zeroMatch.matchedCardIds, []);
  const emptyRes = store.promoteSubjectToFrame({
    subjectId: 'subj-new',
    label: '신규 마케팅 캠페인',
    cardIds: zeroMatch.matchedCardIds,
    factCount: 0,
    origin: { x: 560, y: 360 },
  });
  controller.syncAll();
  assert.equal(emptyRes.created, true);
  assert.equal(emptyRes.frame.bounds.x, 560);
  assert.equal(emptyRes.frame.bounds.y, 360);
  const emptyFrameEl = controller.getElement(emptyRes.frame.frameId);
  const emptyFactBadge = emptyFrameEl.querySelector('[data-testid="entity-frame-fact-count"]');
  const emptyInspectBtn = emptyFrameEl.querySelector('[data-testid="entity-frame-inspect-subject"]');
  assert.equal(emptyFactBadge.hidden, true);
  assert.equal(emptyInspectBtn.hidden, false, 'inspect button shown when factCount is 0 for 2-way inspection');
  emptyInspectBtn.dispatchEvent({ type: 'click' });
  assert.deepEqual(inspectedSubjects, ['subj-server', 'subj-new']);

  // Verify surface JS wires matchCanvasCardsForSubject + collectOpenCanvasCardsForOntologyMatch + 2-way inspect
  assert.match(surfaceJs, /function collectOpenCanvasCardsForOntologyMatch\(/);
  assert.match(surfaceJs, /mapV2\.matchCanvasCardsForSubject\(subjectModel, openCards\)/);
  assert.match(surfaceJs, /function inspectOntologySubjectFromEntityFrame\(/);
  assert.match(surfaceJs, /humanSubjectId:\s*subjectId/);
  assert.match(surfaceJs, /onInspectSubject:\s*\(frame\)\s*=>/);
  controller.destroy();
});

test('2. Prezi Spatial Brief camera arcs respect reducedMotion and briefly highlight matching Canvas Entity Frame', async () => {
  const { win, doc } = createMiniDOM();
  const layer = doc.createElement('div');
  doc.body.appendChild(layer);

  // Set up Entity Frame controller with a '서버' frame
  const store = EntityFrames.createEntityFrameStore();
  const controller = EntityFrames.createEntityFrameController(doc, { store, container: layer });
  const { frame } = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '서버',
    cardIds: ['card-api'],
    cardRects: { 'card-api': { x: 200, y: 180, width: 420, height: 300 } },
    factCount: 2,
  });
  controller.syncAll();

  const frameEl = controller.getElement(frame.frameId);
  assert.equal(frameEl.getAttribute('data-prezi-active'), 'false');

  // Highlight via parentRef (subjectId) with short auto-clear duration
  const activeId = controller.setPreziActive('subj-server', { durationMs: 40 });
  assert.equal(activeId, frame.frameId);
  assert.equal(frameEl.getAttribute('data-prezi-active'), 'true');
  assert.equal(frameEl.classList.contains('egd-entity-frame-prezi-active'), true);

  await new Promise((r) => setTimeout(r, 70));
  assert.equal(frameEl.getAttribute('data-prezi-active'), 'false', 'auto-clears after durationMs');
  assert.equal(frameEl.classList.contains('egd-entity-frame-prezi-active'), false);

  // Also test VisualBriefHost emitting onPreziCameraArc under normal motion vs reduced motion
  const targetCard = doc.createElement('div');
  targetCard.id = 'card-api';
  targetCard.className = 'egd-canvas-card egd-browser-card';
  doc.body.appendChild(targetCard);

  const arcEvents = [];
  const camEvents = [];
  let reducedFlag = false;
  const host = VisualBriefHost.createVisualBriefHost({
    document: doc,
    window: win,
    listCanvasCards: () => [targetCard],
    getCardGeometry: () => ({ x: 200, y: 180, width: 420, height: 300 }),
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    getSafeViewport: () => ({ left: 0, top: 0, width: 1440, height: 900 }),
    reducedMotion: () => reducedFlag,
    onPreziCameraArc: (arc, info) => {
      arcEvents.push({ arc, info });
      if (info.level === 'entity' || info.parentRef) {
        controller.setPreziActive(info.parentRef || info.target?.label, { durationMs: 2400 });
      }
    },
    setCamera: (cam, meta) => camEvents.push({ cam, meta }),
  });

  // Normal motion: durationMs > 0 and Entity Frame gets highlighted via parentRef
  const okNormal = host.spotlight(
    { cardId: 'card-api', label: 'API 서버', level: 'entity', parentRef: 'subj-server', zoomHint: 0.9 },
    { title: '서버 계층', level: 'entity', parentRef: 'subj-server' },
  );
  assert.equal(okNormal, true);
  assert.equal(arcEvents.length, 1);
  assert.ok(arcEvents[0].arc.durationMs > 0, 'normal motion computes smooth Prezi arc duration > 0');
  assert.equal(arcEvents[0].info.level, 'entity');
  assert.equal(arcEvents[0].info.parentRef, 'subj-server');
  assert.equal(frameEl.getAttribute('data-prezi-active'), 'true', 'matching Entity Frame highlighted on entity-level Prezi stop');
  assert.ok(camEvents[0].meta?.preziArc, 'setCamera receives preziArc metadata');

  // Reduced motion: durationMs === 0 (instant jump)
  reducedFlag = true;
  const okReduced = host.spotlight(
    { cardId: 'card-api', label: 'API 서버', level: 'detail', parentRef: 'subj-server', zoomHint: 1.2 },
    { title: '상세 보기', level: 'detail', parentRef: 'subj-server' },
  );
  assert.equal(okReduced, true);
  assert.equal(arcEvents.length, 2);
  assert.equal(arcEvents[1].arc.durationMs, 0, 'reducedMotion yields instant jump durationMs === 0');
  assert.equal(arcEvents[1].arc.reducedMotion, true);

  // Verify surface JS wires onPreziCameraArc, reducedMotion, and Entity Frame highlight
  assert.match(surfaceJs, /function handleVisualBriefPreziCameraArc\(/);
  assert.match(surfaceJs, /function findEntityFrameForPreziBrief\(/);
  assert.match(surfaceJs, /reducedMotion:\s*\(\)\s*=>\s*isBriefPreziReducedMotion\(null\)/);
  assert.match(surfaceJs, /onPreziCameraArc:\s*\(arc, info\)\s*=>\s*handleVisualBriefPreziCameraArc\(arc, info\)/);

  host.dispose();
  controller.destroy();
});

test('3. Dual-Chat Ergonomics: Canvas Chat <-> Side Space KakaoTalk Stack 1-click handoff without losing state', () => {
  const { win, doc, el, deskIcon } = createMiniDOM();
  const canvasLayer = doc.createElement('div');
  canvasLayer.id = 'egd-canvas-layer';
  doc.body.appendChild(canvasLayer);

  const memoCard = el('div', { id: 'egd-memo-1', class: 'egd-canvas-card egd-memo-card', data: { deskWindowKind: 'memo' } },
    el('div', { class: 'egd-memo-title' }, '회의 메모'));
  memoCard.style.left = '80px';
  memoCard.style.top = '90px';
  memoCard.style.width = '360px';
  memoCard.style.height = '280px';
  canvasLayer.appendChild(memoCard);

  const chatCard = el('div', { id: 'egd-chat-card-1', class: 'egd-canvas-card egd-chat-card', data: { deskWindowKind: 'chat' } },
    el('div', { class: 'egd-chat-card-title' }, '프로젝트 대화'),
    el('div', { class: 'egd-codex-message-text' }, '보존되어야 하는 대화 히스토리'));
  chatCard.style.left = '480px';
  chatCard.style.top = '120px';
  chatCard.style.width = '520px';
  chatCard.style.height = '600px';
  canvasLayer.appendChild(chatCard);

  const unpinnedCalls = [];
  const dock = SideDock.createSideDock({
    window: win,
    document: doc,
    el,
    deskIcon,
    onRequestCanvasHost: () => canvasLayer,
    onUnpinCard: (card, opts) => unpinnedCalls.push({ id: card.id, focus: opts.focus }),
  });

  // Pin memo first -> starts in default tabs mode
  assert.equal(dock.pinCard(memoCard), true);
  assert.equal(dock.getLayoutMode(), 'tabs');

  // Send Chat to Side Space with preferStack: true -> auto-enters vertical KakaoTalk stack mode!
  assert.equal(dock.pinCard(chatCard, { activate: true, preferStack: true }), true);
  assert.equal(dock.getLayoutMode(), 'stack', 'preferStack switches to stack mode when another pane is already open');
  assert.equal(dock.isPinned(chatCard), true);
  assert.equal(chatCard.querySelector('.egd-codex-message-text')?.textContent, '보존되어야 하는 대화 히스토리', 'live DOM & history preserved');

  // Stack header for Chat shows calm "캔버스로 꺼내기" button, while non-chat Memo hides it
  const panel = dock.getElement();
  const stackItems = panel.querySelectorAll('.egd-side-dock-stack-item');
  assert.equal(stackItems.length, 2);
  const memoPopBtn = stackItems[0].querySelector('[data-testid="side-dock-pop-to-canvas"]');
  const chatPopBtn = stackItems[1].querySelector('[data-testid="side-dock-pop-to-canvas"]');
  assert.equal(memoPopBtn.hidden, true, 'non-chat stack item keeps minimal header');
  assert.equal(chatPopBtn.hidden, false, 'chat stack item offers 1-click pop to canvas');
  assert.equal(chatPopBtn.textContent, '캔버스로 꺼내기');

  // Clicking "캔버스로 꺼내기" cleanly pops Chat back to Canvas with coordinates & history intact
  chatPopBtn.dispatchEvent({ type: 'click' });
  assert.equal(dock.isPinned(chatCard), false);
  assert.equal(chatCard.parentNode, canvasLayer);
  assert.equal(chatCard.style.left, '480px');
  assert.equal(chatCard.style.top, '120px');
  assert.equal(chatCard.querySelector('.egd-codex-message-text')?.textContent, '보존되어야 하는 대화 히스토리');
  assert.deepEqual(unpinnedCalls, [{ id: 'egd-chat-card-1', focus: true }]);

  // Tabs mode with Chat active updates unpin button label to "캔버스로 꺼내기"
  dock.setLayoutMode('tabs');
  dock.pinCard(chatCard, { activate: true, preferStack: false });
  const tabsUnpinBtn = panel.querySelector('[data-testid="side-dock-unpin"]');
  assert.equal(tabsUnpinBtn.hidden, false);
  assert.equal(tabsUnpinBtn.getAttribute('aria-label'), '캔버스로 꺼내기');
  // This fixture has no pin on its head, so the dock's own button is its way back. A card whose pressed pin is in view needs no second one, however many are pinned.
  assert.equal(chatCard.querySelector('.egd-desk-window-pin-side'), null);
  assert.ok(surfaceCss.includes(':root.egd-design-virtual #egd-side-dock:has(.egd-side-dock-active-pane .egd-desk-window-pin-side[aria-pressed="true"]) .egd-side-dock-controls > .egd-side-dock-unpin-btn { display: none; }'));

  // Verify surface JS wires ⋯ menu transition without adding duplicate top-level Chat header buttons
  assert.match(surfaceJs, /chat-send-to-side-stack/);
  assert.match(surfaceJs, /chat-pop-to-canvas/);
  assert.match(surfaceJs, /function sendChatCardToSideStack\(/);
  assert.match(surfaceJs, /function popChatCardToCanvas\(/);
  assert.match(surfaceJs, /sendToSideStackButton \|\| '사이드 패널에 고정'/);
  assert.match(surfaceJs, /캔버스로 꺼내기/);

  dock.dispose();
});

test('4. Native macOS CSS Polish in EGD-DESIGN-VIRTUAL: Prezi chips, Ontology merge bar, Entity Frame Prezi ring, strict token hygiene', () => {
  const virtualStart = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const virtualEnd = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  assert.ok(virtualStart > 0 && virtualEnd > virtualStart);

  // Extract our three existing edited blocks inside EGD-DESIGN-VIRTUAL (all L25208+)
  const sliceBlock = (name) => {
    const start = surfaceCss.indexOf(`/* EGD-DESIGN-V9-${name}-BEGIN */`);
    const end = surfaceCss.indexOf(`/* EGD-DESIGN-V9-${name}-END */`);
    assert.ok(start > virtualStart && end > start && end < virtualEnd, `block ${name} sits inside EGD-DESIGN-VIRTUAL`);
    return surfaceCss.slice(start, end);
  };

  const ontoBlock = sliceBlock('ONTOV2AGENCY');
  const briefBlock = sliceBlock('VISUALBRIEF');
  const wave34Block = sliceBlock('WAVE34CRAFT');

  // 1. Prezi breadcrumb chips in VISUALBRIEF
  for (const sel of ['.vbrief-tour-prezi-crumb', '.vbrief-step-prezi-crumb', '.vbrief-spotlight-level', '.vbrief-callout-prezi-crumb', '.egd-vbrief-prezi-crumb']) {
    assert.ok(briefBlock.includes(sel), `VISUALBRIEF styles ${sel}`);
  }
  assert.match(briefBlock, /font-size:\s*11px/);

  // 2. Ontology Phase O2 merge suggestion bar in ONTOV2AGENCY
  for (const sel of ['.egd-ontology-human-merge-hint', '.egd-ontology-human-merge-list', '.egd-ontology-human-merge-btn']) {
    assert.ok(ontoBlock.includes(sel), `ONTOV2AGENCY styles ${sel}`);
  }
  assert.match(ontoBlock, /prefers-contrast:\s*more[\s\S]*egd-ontology-human-merge-hint/);

  // 3. Entity Frame Prezi highlight state + inspect button + Side Dock stack pop button in WAVE34CRAFT
  assert.ok(wave34Block.includes('.egd-entity-frame[data-prezi-active="true"]'), 'WAVE34CRAFT styles Prezi active entity frame');
  assert.ok(wave34Block.includes('.egd-entity-frame-inspect-btn'), 'WAVE34CRAFT styles entity frame inspect button');
  assert.ok(wave34Block.includes('.egd-side-dock-stack-pop'), 'WAVE34CRAFT styles side dock chat pop button');
  assert.match(wave34Block, /prefers-contrast:\s*more[\s\S]*\[data-prezi-active="true"\]/);
  assert.match(wave34Block, /prefers-reduced-motion:\s*no-preference[\s\S]*egd-side-dock-stack-pop/);

  // Strict CSS hygiene across all 3 touched blocks: zero !important, zero raw hex/rgb, zero backdrop-filter
  for (const [name, css] of [['ONTOV2AGENCY', ontoBlock], ['VISUALBRIEF', briefBlock], ['WAVE34CRAFT', wave34Block]]) {
    const codeOnly = css.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(codeOnly, /!important/, `${name}: zero !important`);
    assert.doesNotMatch(codeOnly, /backdrop-filter/, `${name}: zero backdrop-filter`);
    assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, `${name}: zero raw hex colors or #NNN in comments`);
    assert.doesNotMatch(codeOnly, /\brgba?\s*\(/, `${name}: zero raw rgb/rgba`);
    assert.doesNotMatch(codeOnly, /\bhsla?\s*\(/, `${name}: zero raw hsl/hsla`);
  }
});
