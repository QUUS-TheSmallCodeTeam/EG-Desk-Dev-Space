import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as EntityFrames from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as MapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const surfaceJs = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const surfaceCss = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

function createFakeDom() {
  function makeClassList() {
    const set = new Set();
    return {
      add(...names) { for (const n of names) if (n) set.add(n); },
      remove(...names) { for (const n of names) set.delete(n); },
      contains(name) { return set.has(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (set.has(name)) { set.delete(name); return false; }
          set.add(name);
          return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return !!force;
      },
      toArray() { return Array.from(set); },
    };
  }

  function createElement(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      style: {},
      dataset: {},
      hidden: false,
      parentNode: null,
      isConnected: true,
      children,
      childNodes: children,
      get textContent() {
        return children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      set textContent(val) {
        children.length = 0;
        if (val !== undefined && val !== null && String(val) !== '') children.push(String(val));
      },
      get className() { return node.classList.toArray().join(' '); },
      set className(val) {
        for (const existing of node.classList.toArray()) node.classList.remove(existing);
        for (const part of String(val || '').split(/\s+/).filter(Boolean)) node.classList.add(part);
      },
      setAttribute(name, value) {
        const key = String(name);
        const str = String(value);
        attrs.set(key, str);
        if (key === 'class') node.className = str;
        if (key === 'hidden') node.hidden = true;
        if (key.startsWith('data-')) {
          const camel = key.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          node.dataset[camel] = str;
        }
      },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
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
      insertBefore(child, ref) {
        if (child == null || child === false) return child;
        if (typeof child === 'object') {
          if (child.parentNode && child.parentNode !== node) child.parentNode.removeChild(child);
          child.parentNode = node;
        }
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        if (child && typeof child === 'object') child.parentNode = null;
        return child;
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        const event = ev && typeof ev === 'object' ? ev : { type: String(ev) };
        event.target ??= node;
        event.currentTarget = node;
        event.stopPropagation ??= () => {};
        event.preventDefault ??= () => {};
        for (const fn of [...(listeners.get(event.type) || [])]) fn(event);
        return true;
      },
      querySelectorAll(sel) {
        const out = [];
        const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(sel);
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        const walk = (item) => {
          if (!item || typeof item !== 'object') return;
          if (testIdMatch && item.dataset?.testid === testIdMatch[1]) out.push(item);
          else if (cls && item.classList?.contains(cls)) out.push(item);
          for (const c of item.children || []) walk(c);
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
      _listeners: listeners,
    };
    node.classList = makeClassList();
    return node;
  }

  const doc = { createElement, body: createElement('body'), querySelectorAll: () => [], querySelector: () => null };
  const el = (tag, props = {}, ...children) => {
    const node = createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') node.className = String(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'data' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv == null) continue;
          const attrName = `data-${dk.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
          node.setAttribute(attrName, String(dv));
        }
      } else if (k.startsWith('on') && typeof v === 'function') {
        node[k] = v;
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      if (typeof child === 'object') node.appendChild(child);
      else node.textContent += String(child);
    }
    return node;
  };
  return { doc, el };
}

function buildResourceUtilizationHarness({ fetchImpl, portOverride = null, nowRef, visualBriefHost = null, spawnSettingsCardImpl = null }) {
  const block = surfaceJs.match(/\/\/ EGD-RESOURCE-UTILIZATION-INSIGHT-BEGIN[\s\S]*?\/\/ EGD-RESOURCE-UTILIZATION-INSIGHT-END/)?.[0];
  assert.ok(block, 'resource-utilization insight block must exist in eg-desk-surface.uc.js');
  assert.doesNotMatch(block, /innerHTML/, 'resource-utilization row must never use innerHTML');

  const { doc, el } = createFakeDom();
  const spawnedCards = [];
  const spawnedSettings = [];
  const revealed = [];
  let renderCalls = 0;
  let syncDockTriggerCalls = 0;
  const fakeOntologyCard = {
    _ontologyState: { _mapV2: { debugMode: true } },
    _ontologyGraph: { nodes: [] },
    _ontologyRender() { renderCalls += 1; },
  };
  const fakeDate = { now: () => nowRef.value, parse: (s) => Date.parse(s) };
  const fakeWindow = { setTimeout: () => 1, clearTimeout() {} };
  const bridgePortModule = {
    DEFAULT_BRIDGE_PORT: 39218,
    bridgeOrigin: (port = 39218) => `http://127.0.0.1:${port}`,
  };
  const spawnSettingsCard = spawnSettingsCardImpl || ((opts) => {
    spawnedSettings.push(opts);
    return null;
  });
  const api = new Function(
    'el', 'document', 'window', 'fetch', 'Date', 'AbortController',
    'BRIDGE_PORT_MODULE', 'bridgePortOverride', 'bridgeUrl',
    'spawnOntologyMapCard', 'openOntologyCardSnapshot', 'revealOpenOntologyCard',
    'sideDockInstance', 'transitionFocusForTargetCard',
    'deskVisualBriefHost', 'syncSideDockTriggers', 'spawnSettingsCard',
    `${block}\nreturn { RESOURCE_UTILIZATION_TTL_MS, resolveResourceUtilizationUrl, resolveResourceUtilizationBriefUrl, syncResourceUtilizationPopoverInsight, openResourceUtilizationBrief, openResourceUtilizationQuotaSettings, openResourceUtilizationOntologyMap };`,
  )(
    el, doc, fakeWindow, fetchImpl, fakeDate, AbortController,
    bridgePortModule, portOverride, (url) => url,
    (init) => { spawnedCards.push(init); return fakeOntologyCard; },
    () => new Set(),
    (card) => { revealed.push(card); },
    null,
    () => {},
    () => visualBriefHost,
    () => { syncDockTriggerCalls += 1; },
    spawnSettingsCard,
  );
  return { api, doc, el, spawnedCards, spawnedSettings, revealed, fakeOntologyCard, getRenderCalls: () => renderCalls, getSyncDockTriggerCalls: () => syncDockTriggerCalls };
}

test('1. Resource Gadget popover insight renders 1-line Korean explanation, caches for 15s, gates action button, and fails silently', async () => {
  const nowRef = { value: 100000 };
  const fetchedUrls = [];
  const queue = [
    {
      ok: true,
      json: async () => ({
        ok: true,
        evaluation: {
          initiative: 0.12,
          explanation: '지금 노트북 여유가 충분합니다.',
          suggestedBacklogActions: [],
        },
      }),
    },
    {
      ok: true,
      json: async () => ({
        ok: true,
        evaluation: {
          initiative: 0.42,
          explanation: '주간 할당량 잔여분이 초기화되기 전에 밀린 기억 정리를 진행할 수 있습니다.',
          suggestedBacklogActions: [{ backlogKey: 'consolidate', nonDestructive: true, reversible: true }],
        },
      }),
    },
  ];

  const { api, el, spawnedCards, fakeOntologyCard, getRenderCalls } = buildResourceUtilizationHarness({
    portOverride: 39228,
    nowRef,
    fetchImpl: async (url) => {
      fetchedUrls.push(String(url));
      const next = queue.shift();
      if (!next) throw new Error('network down');
      return next;
    },
  });

  assert.equal(api.RESOURCE_UTILIZATION_TTL_MS, 15000);
  assert.equal(api.resolveResourceUtilizationUrl(), 'http://127.0.0.1:39228/v1/resource-utilization');

  const detail = el('section', { class: 'egd-resource-detail' });
  let closedCount = 0;
  const closePopover = () => { closedCount += 1; };

  // 1a. Low initiative -> explanation visible, action button hidden
  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  assert.equal(fetchedUrls.length, 1);
  const row = detail.querySelector('.egd-resource-utilization-row');
  const textEl = detail.querySelector('.egd-resource-utilization-text');
  const actionBtn = detail.querySelector('.egd-resource-utilization-action');
  assert.ok(row && textEl && actionBtn);
  assert.equal(row.hidden, false);
  assert.equal(textEl.textContent, '지금 노트북 여유가 충분합니다.');
  assert.equal(actionBtn.hidden, true);
  assert.equal(actionBtn.textContent, '기억 지도 보기');

  // 1b. Within 15s TTL -> uses cache, zero extra fetch
  nowRef.value += 10000;
  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  assert.equal(fetchedUrls.length, 1);
  assert.equal(row.hidden, false);
  assert.equal(actionBtn.hidden, true);

  // 1c. After 15s TTL -> refetches; initiative >= 0.25 with backlog shows calm action button
  nowRef.value += 6000;
  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  assert.equal(fetchedUrls.length, 2);
  assert.equal(row.hidden, false);
  assert.match(textEl.textContent, /주간 할당량 잔여분/);
  assert.equal(actionBtn.hidden, false);

  // Clicking action closes popover and opens Ontology Human Map (debugMode: false)
  actionBtn.dispatchEvent({ type: 'click' });
  assert.equal(closedCount, 1);
  assert.equal(spawnedCards.length, 1);
  assert.equal(fakeOntologyCard._ontologyState._mapV2.debugMode, false);
  assert.equal(getRenderCalls(), 1);

  // 1d. Endpoint failure after TTL -> silently hides row with zero throw
  nowRef.value += 16000;
  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  assert.equal(fetchedUrls.length, 3);
  assert.equal(row.hidden, true);
  assert.equal(actionBtn.hidden, true);
});

test('2. Drag any ungrouped Canvas card into an existing Entity Frame via findEntityFrameAtPoint, setDropHighlight, and adoptCardIntoFrame', () => {
  const { doc } = createFakeDom();
  const layer = doc.createElement('div');
  doc.body.appendChild(layer);

  const cardRects = new Map([
    ['card-browser-1', { x: 100, y: 120, width: 360, height: 240 }],
    ['card-memo-2', { x: 220, y: 180, width: 280, height: 180 }],
    ['card-file-3', { x: 520, y: 160, width: 300, height: 220 }],
  ]);
  const changeEvents = [];

  const store = EntityFrames.createEntityFrameStore({
    getCardRect: (id) => cardRects.get(id) || null,
    onChange: (ev) => changeEvents.push(ev),
  });
  const controller = EntityFrames.createEntityFrameController(doc, { store, container: layer });

  // Create outer & inner nested frames + a collapsed frame
  const outer = store.promoteSubjectToFrame({
    subjectId: 'subj-infra',
    label: '인프라',
    bounds: { x: 0, y: 0, width: 1000, height: 800 },
  }).frame;
  const inner = store.promoteSubjectToFrame({
    subjectId: 'subj-server',
    label: '서버',
    cardIds: ['card-browser-1'],
    factCount: 2,
  }).frame;
  const collapsed = store.promoteSubjectToFrame({
    subjectId: 'subj-billing',
    label: '결제',
    bounds: { x: 60, y: 60, width: 400, height: 300 },
  }).frame;
  store.toggleFrameCollapsed(collapsed.frameId, true);
  controller.syncAll();

  const frames = store.listFrames();

  // 2a. findEntityFrameAtPoint prefers smallest expanded frame, skips collapsed, and skips frame already owning excludeCardId
  const hitInner = EntityFrames.findEntityFrameAtPoint(frames, 250, 200, 'card-memo-2');
  assert.equal(hitInner?.frameId, inner.frameId);
  assert.equal(hitInner?.id, inner.frameId);

  // Exclude card already inside inner -> falls through to outer expanded frame
  const hitOuterWhenExcluded = EntityFrames.findEntityFrameAtPoint(frames, 250, 200, 'card-browser-1');
  assert.equal(hitOuterWhenExcluded?.frameId, outer.frameId);

  // Collapsed frame is ignored even if point is inside its bounds
  const collapsedSnapshot = store.getFrame(collapsed.frameId);
  assert.equal(collapsedSnapshot.collapsed, true);
  const hitSkippingCollapsed = EntityFrames.findEntityFrameAtPoint([collapsedSnapshot], 100, 100, 'card-memo-2');
  assert.equal(hitSkippingCollapsed, null);

  // Outside all frames or NaN -> null
  assert.equal(EntityFrames.findEntityFrameAtPoint(frames, 1500, 1500, 'card-memo-2'), null);
  assert.equal(EntityFrames.findEntityFrameAtPoint(frames, Number.NaN, 200, 'card-memo-2'), null);

  // 2b. setDropHighlight toggles data-drop-target="true" on hovered frame
  const innerEl = controller.getElement(inner.frameId);
  const outerEl = controller.getElement(outer.frameId);
  assert.equal(innerEl.getAttribute('data-drop-target'), null);

  controller.setDropHighlight(inner.frameId);
  assert.equal(innerEl.getAttribute('data-drop-target'), 'true');
  assert.equal(innerEl.getAttribute('data-drop-active'), 'true');
  assert.equal(outerEl.getAttribute('data-drop-target'), null);

  controller.setDropHighlight(outer.frameId);
  assert.equal(innerEl.getAttribute('data-drop-target'), null);
  assert.equal(outerEl.getAttribute('data-drop-target'), 'true');

  // 2c. adoptCardIntoFrame adds card, recomputes bounds, triggers persist callback, clears drop highlight
  const prevChangeCount = changeEvents.length;
  const adopted = controller.adoptCardIntoFrame(inner.frameId, 'card-file-3', { cardRect: cardRects.get('card-file-3') });
  assert.equal(adopted.adopted, true);
  assert.equal(adopted.frameId, inner.frameId);
  assert.equal(adopted.cardId, 'card-file-3');
  assert.deepEqual(adopted.frame.cardIds, ['card-browser-1', 'card-file-3']);
  assert.ok(adopted.frame.bounds.width > inner.bounds.width, 'frame bounds expand to wrap newly adopted card');
  assert.ok(changeEvents.length > prevChangeCount, 'adopt triggers store onChange persist callback');
  assert.equal(outerEl.getAttribute('data-drop-target'), null, 'adopt clears active drop highlight');
  assert.equal(innerEl.querySelector('[data-testid="entity-frame-card-count"]').textContent, '2개 카드');

  // Missing frame fails cleanly
  const bad = controller.adoptCardIntoFrame('eframe:missing', 'card-memo-2');
  assert.equal(bad.adopted, false);
  controller.destroy();

  // Verify surface card drag wiring uses findEntityFrameAtPoint + setDropHighlight + adoptCardIntoFrame + zero-frame fast path
  assert.match(surfaceJs, /EntityFrames\?\.findEntityFrameAtPoint\?\.\(frames, centerX, centerY, drag\.card\.id\)/);
  assert.match(surfaceJs, /state\.entityFrames\?\.adoptCardIntoFrame\?\.\(/);
  assert.match(surfaceJs, /state\.entityFrames\?\.setDropHighlight\?\.\(null\)/);
  assert.match(surfaceJs, /const frames = store\.listFrames\(\);\s*if \(!frames\.length\)/);
});

test('3. Clickable Chat memory citation resolves owning subject and opens Ontology Human Map focused directly on that subject', () => {
  const { el } = createFakeDom();
  const worldLoopBlock = surfaceJs.match(/\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-BEGIN[\s\S]*?\/\/ EGD-DESIGN-V9-ONTOWORLDLOOP-JS-END/)?.[0];
  assert.ok(worldLoopBlock, 'ONTOWORLDLOOP JS block present');

  const predStart = surfaceJs.indexOf('  function isOntologyVisualGraphView(');
  const inspectStart = surfaceJs.indexOf('  function inspectOntologySubjectFromEntityFrame(');
  const inspectEnd = surfaceJs.indexOf('\n  const promotedEntityFrameDetails =', inspectStart);
  assert.ok(predStart > 0 && inspectStart > predStart && inspectEnd > inspectStart, 'inspectOntologySubjectFromEntityFrame block present');
  const inspectBlock = surfaceJs.slice(predStart, inspectEnd);

  const spawned = [];
  const inspectedCalls = [];
  let renderCount = 0;
  const ontologyGraph = {
    nodes: [
      { id: 'subj-server', type: 'concept', label: '서버 인프라' },
      { id: 'fact-db-seoul', type: 'fact', about: 'subj-server', label: 'DB 리전', value: '서울 리전' },
    ],
    snapshots: [],
    edges: [],
  };
  const fakeOntologyCard = {
    className: 'egd-ontology-card',
    _ontologyGraph: ontologyGraph,
    _ontologyState: { _mapV2: { debugMode: true, humanSubjectId: 'subj-other' } },
    _ontologyRender() { renderCount += 1; },
  };
  const fakeDoc = {
    querySelector: (sel) => (sel === '.egd-ontology-card' ? fakeOntologyCard : null),
    querySelectorAll: (sel) => (sel === '.egd-ontology-card' ? [fakeOntologyCard] : []),
  };

  const api = new Function(
    'state', 'designVirtualWatch', 'window', 'document', 'el', 'Event',
    'ontologyMapV2Module', 'recordChatCard', 'recordWindowPlacement', 'spawnOntologyMapCard',
    'openOntologyCardSnapshot', 'revealOpenOntologyCard', 'sideDockInstance', 'transitionFocusForTargetCard',
    'ontologyRecordLinks', 'persistentEntityGeometry', 'safeViewportWorldRect', 'revealOpenCanvasCard',
    'ontologyFitCardWidthToViewport', '__onInspect',
    `${inspectBlock}\nconst _origInspect = inspectOntologySubjectFromEntityFrame;\nfunction _wrappedInspect(a, b, c) { __onInspect([a, b, c]); return _origInspect(a, b, c); }\n${worldLoopBlock.replace(/inspectOntologySubjectFromEntityFrame/g, '_wrappedInspect')}\nreturn { drawOntologyWorldLoopReceipt, openOntologyWorldLoopUsedMemories, inspectOntologySubjectFromEntityFrame };`,
  )(
    { codex: { ontologyWorldLoopUi: true, threads: [{ id: 't1', conversationId: 'conv-1' }] } },
    { isOn: () => true },
    { setTimeout: (fn) => fn() },
    fakeDoc,
    el,
    function FakeEvent(type) { this.type = type; },
    () => MapV2,
    () => ({ id: 'chat-1' }),
    () => null,
    (init) => { spawned.push(init); return fakeOntologyCard; },
    () => new Set([fakeOntologyCard]),
    () => {},
    null,
    () => {},
    { module: () => ({ recordCardShown: () => true }) },
    () => ({ x: 100, y: 100, width: 700, height: 500 }),
    () => ({ left: 0, top: 0, right: 1200, bottom: 700 }),
    () => {},
    () => true,
    (args) => inspectedCalls.push(args),
  );

  const stack = el('div', { class: 'egd-codex-message-stack' });
  const bubbleLine = el('div', { class: 'egd-codex-message-line' });
  stack.appendChild(bubbleLine);

  const run = {
    conversationId: 'conv-1',
    runId: 'run-1',
    answerId: 'ans-1',
    activities: [{
      kind: 'decisionContext',
      detail: {
        attached: true,
        items: [{ id: 'ontology:fact-db-seoul', title: '서울 리전', source: 'ontology/facts/fact-db-seoul.md' }],
      },
    }],
  };

  const block = api.drawOntologyWorldLoopReceipt({
    activeThread: { id: 't1', conversationId: 'conv-1' },
    message: { role: 'assistant', answerId: 'ans-1', conversationId: 'conv-1' },
    messageStack: stack,
    receiptBlock: null,
    after: bubbleLine,
    run,
  });
  assert.ok(block);
  const link = block.querySelector('[data-testid="chat-used-memory-receipt-link"]');
  assert.ok(link);
  assert.equal(link.dataset.subjectId, 'subj-server', 'resolves owning subject from graph for cited fact');
  assert.equal(link.dataset.subjectLabel, '서버 인프라');

  // Click the citation chip -> delegates to inspectOntologySubjectFromEntityFrame and focuses Human Map on subj-server
  link.dispatchEvent({ type: 'click' });
  assert.equal(inspectedCalls.length, 1);
  assert.equal(inspectedCalls[0][0], 'subj-server');
  assert.equal(inspectedCalls[0][1], '서버 인프라');
  assert.equal(fakeOntologyCard._ontologyState._mapV2.debugMode, false);
  assert.equal(fakeOntologyCard._ontologyState._mapV2.humanSubjectId, 'subj-server');
  assert.equal(fakeOntologyCard._ontologyState._mapV2.pendingHumanFocus.subjectId, 'subj-server');
  assert.equal(fakeOntologyCard._ontologyState.pendingConceptId, 'fact-db-seoul');
  assert.equal(renderCount, 1);

  // Direct standalone call to inspectOntologySubjectFromEntityFrame(subjectId, subjectLabel) also focuses Human Map
  const directCard = api.inspectOntologySubjectFromEntityFrame('subj-billing', '결제');
  assert.equal(directCard, fakeOntologyCard);
  assert.equal(fakeOntologyCard._ontologyState._mapV2.debugMode, false);
  assert.equal(fakeOntologyCard._ontologyState._mapV2.humanSubjectId, 'subj-billing');
  assert.equal(fakeOntologyCard._ontologyState._mapV2.pendingHumanFocus.label, '결제');
  assert.equal(spawned.at(-1).subjectId, 'subj-billing');

  // Verify openOntologyRecord also wires inspectOntologySubjectFromEntityFrame
  const openRecordBlock = surfaceJs.slice(
    surfaceJs.indexOf('  function openOntologyRecord(request)'),
    surfaceJs.indexOf('  function recordChatCard()'),
  );
  assert.match(openRecordBlock, /inspectOntologySubjectFromEntityFrame\(/);
});

test('4. CSS inside EGD-DESIGN-V9-WAVE34CRAFT enforces dashed drop-target hairline, calm insight footer, HC/reduced-motion parity, and zero forbidden tokens', () => {
  const waveStart = surfaceCss.indexOf('/* EGD-DESIGN-V9-WAVE34CRAFT-BEGIN */');
  const waveEnd = surfaceCss.indexOf('/* EGD-DESIGN-V9-WAVE34CRAFT-END */');
  assert.ok(waveStart > 0 && waveEnd > waveStart, 'WAVE34CRAFT block exists');
  const waveBlock = surfaceCss.slice(waveStart, waveEnd);

  assert.match(waveBlock, /\.egd-entity-frame\[data-drop-target="true"\]\s*\{[\s\S]*border:\s*1px dashed var\(--egd-primary\);/);
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-row\s*\{/);
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-action\s*\{/);
  assert.match(waveBlock, /@media \(prefers-contrast: more\), \(forced-colors: active\)[\s\S]*\.egd-entity-frame\[data-drop-target="true"\]\s*\{[\s\S]*border:\s*2px dashed var\(--egd-primary\);/);
  assert.match(waveBlock, /@media \(prefers-contrast: more\), \(forced-colors: active\)[\s\S]*\.egd-resource-detail \.egd-resource-utilization-action/);
  assert.match(waveBlock, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.egd-resource-utilization-action/);

  // Zero forbidden CSS constructs in WAVE34CRAFT
  assert.doesNotMatch(waveBlock, /!important/);
  assert.doesNotMatch(waveBlock, /backdrop-filter/);
  assert.doesNotMatch(waveBlock, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(waveBlock, /\brgba?\(|\bhsla?\(/);
  assert.doesNotMatch(waveBlock, /\u2014/);

  // Resource gadget hook present without adding any extra 127.0.0.1:39218 literal
  assert.match(surfaceJs, /syncResourceUtilizationPopoverInsight\(detail, \{ closePopover: close \}\)/);

  // Resource-utilization actions flex row + 1-click "현황 브리프" button CSS rules
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-actions\s*\{[\s\S]*display:\s*flex;[\s\S]*flex-wrap:\s*wrap;/);
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-brief-btn,/);
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-brief-btn:focus-visible/);
  assert.match(waveBlock, /\.egd-resource-detail \.egd-resource-utilization-brief-btn\[disabled\]:not\(:focus-visible\)\s*\{[\s\S]*opacity:\s*var\(--egd-opacity-disabled\);/);
  assert.match(waveBlock, /@media \(prefers-contrast: more\), \(forced-colors: active\)[\s\S]*\.egd-resource-detail \.egd-resource-utilization-brief-btn/);
  assert.match(waveBlock, /@media \(prefers-reduced-motion: no-preference\)[\s\S]*\.egd-resource-utilization-brief-btn/);
});

test('5. 1-click "현황 브리프" inside Resource Gadget popover shows loading state, closes popover only after presentBrief succeeds, and surfaces error feedback when offline', async () => {
  const nowRef = { value: 200000 };
  const fetchedUrls = [];
  const presentedBriefs = [];
  const sampleSpatialBrief = {
    id: 'brief-resource-util-1',
    title: '자원 활용 현황 브리프',
    displayMode: 'spatial-canvas',
    blocks: [{ id: 'hero-res', type: 'hero', headline: '여유 자원 요약' }],
  };

  let briefShouldFail = false;
  let observedDuringFetch = null;
  let closedCount = 0;
  let briefBtnRef = null;
  const { api, el, getSyncDockTriggerCalls } = buildResourceUtilizationHarness({
    portOverride: 39228,
    nowRef,
    visualBriefHost: {
      presentBrief: (brief) => {
        presentedBriefs.push(brief);
        return { ok: true, brief, spatialExpanded: true };
      },
    },
    fetchImpl: async (url) => {
      const target = String(url);
      fetchedUrls.push(target);
      if (target.endsWith('/v1/resource-utilization/brief')) {
        observedDuringFetch = {
          closedCount,
          disabled: briefBtnRef?.disabled,
          textContent: briefBtnRef?.textContent,
          ariaBusy: briefBtnRef?.getAttribute?.('aria-busy'),
        };
        if (briefShouldFail) throw new Error('bridge offline');
        return {
          ok: true,
          json: async () => ({ ok: true, brief: sampleSpatialBrief }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          evaluation: {
            initiative: 0.12,
            explanation: '지금 노트북 여유가 충분합니다.',
            suggestedBacklogActions: [],
          },
        }),
      };
    },
  });

  assert.equal(api.resolveResourceUtilizationBriefUrl(), 'http://127.0.0.1:39228/v1/resource-utilization/brief');

  const detail = el('section', { class: 'egd-resource-detail' });
  const closePopover = () => { closedCount += 1; };

  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  const actionsRow = detail.querySelector('.egd-resource-utilization-actions');
  const briefBtn = detail.querySelector('[data-testid="resource-utilization-brief-btn"]');
  const actionBtn = detail.querySelector('[data-testid="resource-utilization-action"]');
  const feedbackEl = detail.querySelector('[data-testid="resource-utilization-brief-feedback"]');
  briefBtnRef = briefBtn;
  assert.ok(actionsRow, '.egd-resource-utilization-actions container exists');
  assert.ok(briefBtn, '.egd-resource-utilization-brief-btn exists inside actions row');
  assert.ok(feedbackEl, 'feedback status element exists inside insight row');
  assert.equal(feedbackEl.hidden, true);
  assert.equal(briefBtn.classList.contains('egd-resource-utilization-brief-btn'), true);
  assert.equal(briefBtn.textContent, '현황 브리프');
  assert.equal(briefBtn.hidden, false, '"현황 브리프" is visible whenever insight row is shown');
  assert.equal(actionBtn.hidden, true, '"기억 지도 보기" stays gated by initiative >= 0.25');

  // Clicking "현황 브리프" keeps popover open with loading label while fetching, then closes popover after presentBrief succeeds
  briefBtn.dispatchEvent({ type: 'click' });
  for (let i = 0; i < 8; i += 1) await Promise.resolve();

  assert.deepEqual(observedDuringFetch, {
    closedCount: 0,
    disabled: true,
    textContent: '불러오는 중…',
    ariaBusy: 'true',
  });
  assert.equal(closedCount, 1, 'popover closes only after presentBrief succeeds');
  assert.equal(fetchedUrls.at(-1), 'http://127.0.0.1:39228/v1/resource-utilization/brief');
  assert.equal(presentedBriefs.length, 1);
  assert.equal(presentedBriefs[0].id, 'brief-resource-util-1');
  assert.equal(presentedBriefs[0].displayMode, 'spatial-canvas');
  assert.equal(getSyncDockTriggerCalls(), 1);
  assert.equal(briefBtn.disabled, false);
  assert.equal(briefBtn.textContent, '현황 브리프');
  assert.equal(feedbackEl.hidden, true);

  // Offline failure keeps popover open, restores button label/state, and surfaces concise Korean error feedback
  briefShouldFail = true;
  const offlineRes = await api.openResourceUtilizationBrief({ closePopover, briefBtn });
  assert.equal(offlineRes, null);
  assert.equal(closedCount, 1, 'popover stays open on fetch failure');
  assert.equal(presentedBriefs.length, 1);
  assert.equal(briefBtn.disabled, false);
  assert.equal(briefBtn.textContent, '현황 브리프');
  assert.equal(feedbackEl.hidden, false);
  assert.equal(feedbackEl.textContent, '현황 브리프를 불러오지 못했습니다.');
});

test('6. Resource Popover reflects macOS vm_stat active memory (data-pressure="high" only >= 0.88), renders expiring quota countdown above [현황 브리프], and exposes openResourceUtilizationBrief cleanly', async () => {
  const nowRef = { value: Date.UTC(2026, 11, 10, 10, 0, 0) };
  const activeMemUpdates = [];
  const queue = [
    {
      ok: true,
      json: async () => ({
        ok: true,
        telemetry: {
          cpuPct: 18,
          memUsedRatio: 0.7012,
          memBasis: 'macos-vm-stat-active',
        },
        quotas: [
          {
            engineId: 'paid-api',
            label: 'Paid API',
            remainingRatio: 0.9,
            perishable: false,
            isPaidCredit: true,
            resetsAtMs: nowRef.value + 2 * 3600 * 1000,
          },
          {
            engineId: 'codex',
            label: 'Codex',
            usedRatio: 0.21,
            remainingRatio: 0.79,
            perishable: true,
            isPaidCredit: false,
            resetsAtMs: nowRef.value + 14 * 3600 * 1000,
          },
        ],
        evaluation: {
          initiative: 0.15,
          explanation: '기기 여유가 충분해 차분히 진행하고 있습니다.',
          suggestedBacklogActions: [],
        },
      }),
    },
    {
      ok: true,
      json: async () => ({
        ok: true,
        telemetry: {
          cpuPct: 72,
          memUsedRatio: 0.91,
          memBasis: 'macos-vm-stat-active',
        },
        evaluation: {
          initiative: 0.0,
          explanation: '기기 부담이 매우 높아 배경 작업을 잠시 멈춥니다.',
          suggestedBacklogActions: [],
          breakdown: {
            quotas: [
              {
                engineId: 'claude',
                label: 'Claude',
                remainingRatio: 0.65,
                perishable: true,
                isPaidCredit: false,
                resetsAt: new Date(nowRef.value + 45 * 60 * 1000).toISOString(),
              },
            ],
          },
        },
      }),
    },
  ];

  const { api, el } = buildResourceUtilizationHarness({
    portOverride: 39228,
    nowRef,
    fetchImpl: async () => queue.shift(),
  });

  // Case A: 70% macOS active memory -> NO false high-pressure alarm, expiring quota line sits right above [현황 브리프]
  const detail = el('section', { class: 'egd-resource-detail' });
  detail._setActiveMemoryTelemetry = (info) => {
    activeMemUpdates.push(info);
    if (info?.highPressure) detail.setAttribute('data-pressure', 'high');
    else detail.removeAttribute('data-pressure');
  };
  await api.syncResourceUtilizationPopoverInsight(detail);

  assert.equal(activeMemUpdates.length, 1);
  assert.deepEqual(activeMemUpdates[0], {
    basis: 'macos-vm-stat-active',
    ratio: 0.7012,
    activePct: 70,
    highPressure: false,
  });
  assert.equal(detail.getAttribute('data-pressure'), null, '70% active macOS memory must NOT trigger high pressure alarm');

  const row = detail.querySelector('[data-testid="resource-utilization-row"]');
  const quotaEl = detail.querySelector('[data-testid="resource-utilization-quota"]');
  const actionsRow = detail.querySelector('[data-testid="resource-utilization-actions"]');
  assert.ok(row && quotaEl && actionsRow);
  assert.equal(quotaEl.hidden, false);
  assert.equal(quotaEl.textContent, '초기화 예정: Codex 79% 남음 · 14시간 후');
  assert.ok(
    row.children.indexOf(quotaEl) < row.children.indexOf(actionsRow),
    'expiring quota line renders directly above [현황 브리프] actions row',
  );

  // Case B: 91% macOS active memory (>= 0.88) -> sets data-pressure="high", reads fallback evaluation.breakdown.quotas
  nowRef.value += 20000;
  await api.syncResourceUtilizationPopoverInsight(detail);
  assert.equal(activeMemUpdates.length, 2);
  assert.equal(activeMemUpdates[1].activePct, 91);
  assert.equal(activeMemUpdates[1].highPressure, true);
  assert.equal(detail.getAttribute('data-pressure'), 'high');
  assert.equal(quotaEl.hidden, false);
  assert.equal(quotaEl.textContent, '초기화 예정: Claude 65% 남음 · 45분 후');

  // Case C: Standalone detail without _setActiveMemoryTelemetry also sets data-mem-basis / data-mem-active-pct / data-pressure cleanly
  const standaloneDetail = el('section', { class: 'egd-resource-detail' });
  await api.syncResourceUtilizationPopoverInsight(standaloneDetail);
  assert.equal(standaloneDetail.getAttribute('data-mem-basis'), 'macos-vm-stat-active');
  assert.equal(standaloneDetail.getAttribute('data-mem-active-pct'), '91');
  assert.equal(standaloneDetail.getAttribute('data-pressure'), 'high');

  // Case D: Multiple expiring quotas keep (외 1건) together with NBSP + .egd-resource-quota-more span so 1건) never orphan-wraps
  queue.push({
    ok: true,
    json: async () => ({
      ok: true,
      telemetry: { cpuPct: 18, memUsedRatio: 0.72, memBasis: 'macos-vm-stat-active' },
      quotas: [
        {
          engineId: 'claude-weekly',
          label: 'Claude 주간',
          remainingRatio: 0.79,
          perishable: true,
          isPaidCredit: false,
          resetsAtMs: nowRef.value + 14 * 3600 * 1000,
        },
        {
          engineId: 'codex-weekly',
          label: 'Codex 주간',
          remainingRatio: 0.52,
          perishable: true,
          isPaidCredit: false,
          resetsAtMs: nowRef.value + 26 * 3600 * 1000,
        },
      ],
      evaluation: {
        initiative: 0.2,
        explanation: '기기 여유가 충분해 차분히 진행하고 있습니다.',
        suggestedBacklogActions: [],
      },
    }),
  });
  nowRef.value += 20000;
  await api.syncResourceUtilizationPopoverInsight(detail);
  const moreSpan = quotaEl.querySelector('.egd-resource-quota-more');
  const tailSpan = quotaEl.querySelector('.egd-resource-quota-tail');
  assert.ok(moreSpan, 'wraps (외 N건) suffix in .egd-resource-quota-more span');
  assert.ok(tailSpan, 'wraps countdown + (외 N건) in .egd-resource-quota-tail span to prevent orphan wrap');
  assert.equal(moreSpan.textContent, '(외\u00A01건)');
  assert.equal(tailSpan.textContent, '· 14시간 후 (외\u00A01건)');
  assert.equal(quotaEl.textContent, '초기화 예정: Claude 주간 79% 남음 · 14시간 후 (외\u00A01건)');

  // Verify surface exposes openResourceUtilizationBrief cleanly on state.visualBrief & onOpenVisualBrief without altering 38-key deps
  assert.match(surfaceJs, /openResourceUtilizationBrief:\s*\(opts\)\s*=>\s*openResourceUtilizationBrief\(opts\)/);
  assert.match(surfaceJs, /onOpenVisualBrief\.openResourceBrief\s*=\s*\(opts\)\s*=>\s*openResourceUtilizationBrief\(opts\)/);
});

test('7. Flow 10 UX polish: Resource Popover renders [할당량 설정] secondary CTA beside [현황 브리프], closes popover, and opens Settings [계정] tab', async () => {
  const nowRef = { value: Date.UTC(2026, 11, 10, 12, 0, 0) };
  const settingsCalls = [];
  let scrolledArgs = null;
  const fakeSettingsCard = {
    querySelector: (sel) => {
      if (sel.includes('settings-local-quotas')) {
        return {
          scrollIntoView: (opts) => { scrolledArgs = opts; },
        };
      }
      return null;
    },
  };
  const { api, el } = buildResourceUtilizationHarness({
    portOverride: 39228,
    nowRef,
    spawnSettingsCardImpl: (opts) => {
      settingsCalls.push(opts);
      return fakeSettingsCard;
    },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        evaluation: {
          initiative: 0.15,
          explanation: '기기 여유가 충분해 차분히 진행하고 있습니다.',
          suggestedBacklogActions: [],
        },
        quotas: [
          { engineId: 'codex', label: 'Codex 주간', remainingRatio: 0.72, perishable: true, isPaidCredit: false, resetsAtMs: nowRef.value + 10 * 3600 * 1000 },
          { engineId: 'claude', label: 'Claude 주간', remainingRatio: 0.55, perishable: true, isPaidCredit: false, resetsAtMs: nowRef.value + 20 * 3600 * 1000 },
          { engineId: 'gemini', label: 'Gemini 주간', remainingRatio: 0.80, perishable: true, isPaidCredit: false, resetsAtMs: nowRef.value + 30 * 3600 * 1000 },
        ],
      }),
    }),
  });

  const detail = el('section', { class: 'egd-resource-detail' });
  let closedCount = 0;
  const closePopover = () => { closedCount += 1; };

  await api.syncResourceUtilizationPopoverInsight(detail, { closePopover });
  const actionsRow = detail.querySelector('[data-testid="resource-utilization-actions"]');
  const briefBtn = detail.querySelector('[data-testid="resource-utilization-brief-btn"]');
  const quotaSettingsBtn = detail.querySelector('[data-testid="resource-utilization-quota-settings-btn"]');
  assert.ok(actionsRow && briefBtn && quotaSettingsBtn);
  assert.equal(quotaSettingsBtn.textContent, '할당량 설정');
  assert.equal(quotaSettingsBtn.classList.contains('egd-resource-utilization-settings-btn'), true);
  assert.equal(quotaSettingsBtn.hidden, false);
  assert.equal(
    actionsRow.children.indexOf(quotaSettingsBtn),
    actionsRow.children.indexOf(briefBtn) + 1,
    '[할당량 설정] sits right beside [현황 브리프]',
  );

  // Clicking [할당량 설정] closes popover, opens Settings directly on [계정] tab, and scrolls local quotas into view
  quotaSettingsBtn.dispatchEvent({ type: 'click' });
  assert.equal(closedCount, 1, 'popover closes on [할당량 설정] click');
  assert.deepEqual(settingsCalls, [{ tab: 'account' }], 'opens Settings directly on account tab');
  assert.deepEqual(scrolledArgs, { block: 'nearest' }, 'scrolls quota schedule section into view');
});
