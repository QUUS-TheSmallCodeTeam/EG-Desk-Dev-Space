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

// Exercise the real gadget, settings mutations and graph notification together.
// A response body may still resolve after cancellation; never rely on abort alone.
async function resourceRaceFixture(t) {
  const ResourceReadout = await import('../overlay/resources/EGDeskResourceReadout.sys.mjs');
  const AccountSettingsView = await import('../overlay/resources/EGDeskAccountSettingsView.sys.mjs');
  const cut = (start, end) => {
    const a = surfaceJs.indexOf(start), b = surfaceJs.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a, start);
    return surfaceJs.slice(a, b);
  };
  const source = [
    cut('  function buildResourceGadget()', '  // ============ Top: Viewport Agenda Rail'),
    cut('  function idleQuietRegisterActivate(fn)', '  function idleQuietPollIntervalMs('),
    cut('  function isOntologyVisualGraphView(', '  function inspectOntologySubjectFromEntityFrame'),
    cut('  // EGD-RESOURCE-UTILIZATION-INSIGHT-BEGIN', '  // EGD-RESOURCE-UTILIZATION-INSIGHT-END'),
    cut('    const localQuotas = {', '    const renderLocalQuotaSection = () =>'),
  ].join('\n');
  const { doc, el: make } = createFakeDom();
  const reads = [], timers = new Map(), listeners = new Set(), activate = new Set(), deactivate = new Set();
  const graph = { _ontologyState: { _mapV2: { humanResourceTimeline: true } }, _ontologyGraph: {},
    isConnected: true, _ontologyRender() { paints++; } };
  let time = 1800000000000, serial = 0, paints = 0, events = 0, offline = false, detail;
  const target = () => ({
    addEventListener(type, fn, options) { listeners.add({ target: this, type, fn, options }); },
    removeEventListener(type, fn) {
      for (const e of listeners) if (e.target === this && e.type === type && e.fn === fn) listeners.delete(e);
    },
    fire(type) {
      for (const e of [...listeners]) if (e.target === this && type === e.type) {
        if (e.options?.once) listeners.delete(e);
        e.fn();
      }
    },
  });
  const window = { ...target(), setTimeout(fn, ms) { timers.set(++serial, { fn, ms }); return serial; },
    clearTimeout(id) { timers.delete(id); }, dispatchEvent(ev) { if (ev.type === 'egdesk:resource-quotas-changed') events++; } };
  const document = Object.assign(doc, target(), { hidden: false,
    getElementById: id => id === 'egd-resource-detail' && detail?.isConnected ? detail : null,
    querySelectorAll: sel => sel === '.egd-ontology-card' && graph.isConnected ? [graph] : [],
  });
  const el = (...args) => {
    const node = make(...args);
    node.style.setProperty = () => {};
    node.replaceChildren = (...children) => { node.children.length = 0; children.forEach(c => node.appendChild(c)); };
    node.removeEventListener = (key, fn) => {
      const group = node._listeners.get(key) || [];
      if (group.includes(fn)) group.splice(group.indexOf(fn), 1);
    };
    if (args[1]?.id === 'egd-resource-detail') detail = node;
    return node;
  };
  const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
  const fetch = async (url, init) => {
    if (url.includes('/system/resources')) return { ok: !offline, json: async () => ({
      version: 1, scope: 'host', sampledAt: new Date(time).toISOString(), memory: { status: 'ok', percent: 61 },
    }) };
    if (init.method !== 'GET') return { ok: true, json: async () => ({ ok: true,
      quotas: init.method === 'POST' ? [{ id: 'sample', label: 'sample' }] : [],
    }) };
    const request = Promise.withResolvers();
    request.signal = init.signal;
    reads.push(request);
    return { ok: true, json: () => request.promise };
  };
  const env = { el, document, window, fetch, ResourceReadout, AccountSettingsView, resourceGadget: null,
    Date: class extends Date { static now() { return time; } }, performance: { now: () => time },
    idleQuietActivateCallbacks: activate, idleQuietDeactivateCallbacks: deactivate,
    idleQuietPollingOn: () => true, idleQuietPollIntervalMs: () => 1000,
    state: { codex: { connected: true } }, card: { isConnected: true }, activeTab: 'account', renderAccountTab() {},
    BRIDGE_PORT_MODULE: { bridgeOrigin: () => 'synthetic:' }, bridgePortOverride: null, bridgeUrl: s => s,
    CustomEvent: class { constructor(type) { this.type = type; } },
  };
  const api = new Function(...Object.keys(env), `${source}\nreturn { buildResourceGadget, submitLocalQuota, deleteLocalQuota, resourceUtilizationState, localQuotas };`)(...Object.values(env));
  const gadget = api.buildResourceGadget();
  const button = gadget.querySelector('.egd-resource-button-memory');
  const click = () => button.dispatchEvent({ type: 'click' });
  await flush(); click(); await flush();
  assert.equal(reads.length, 1);
  const unload = async () => { window.fire('unload'); await flush(); };
  t.after(async () => {
    await unload();
    assert.deepEqual([listeners.size, activate.size, deactivate.size, gadget._listeners.get('mouseenter')?.length, timers.size], [0, 0, 0, 0, 0]);
  });
  const cache = api.resourceUtilizationState;
  const state = () => ({ cached: cache.payload?.evaluation?.explanation, shown: detail._resourceUtilizationUi.textEl.textContent,
    graph: graph._ontologyState._mapV2.resourceTimelineGraph?.nodes[0]?.id, paints, events, reads: reads.length });
  return { state, detail, graph, cache, reads, unload, button, click, timers,
    reopen: async (ms = 0) => { time += ms; click(); click(); await flush(); },
    failHost: async () => { offline = true; window.fire('focus'); await flush(); },
    recover: async () => { offline = false; gadget._wakeFromBridgeReconnect(); await flush(); },
    save: async () => { await api.submitLocalQuota({ name: 'sample', remainingPct: '57', resetHours: '2' });
      await flush(); assert.equal(api.localQuotas.items.length, 1); },
    remove: async () => { await api.deleteLocalQuota(api.localQuotas.items[0]); await flush(); assert.equal(api.localQuotas.items.length, 0); },
    respond: async (i, label) => {
      assert.ok(reads[i]);
      if (!label) reads[i].reject(new Error('fixture failure'));
      else if (typeof label === 'object') reads[i].resolve(label);
      else reads[i].resolve({ ok: true, evaluation: { explanation: label }, ontologyResourceNodes: [{ id: label }],
        telemetry: { memBasis: 'macos-vm-stat-active', memUsedRatio: label === 'old' ? 0.91 : 0.42 } });
      await flush();
    },
  };
}

test('Resource race: save supersedes owner and shared readers without refreshing the TTL on late completion', async t => {
  const h = await resourceRaceFixture(t);
  await h.reopen(); assert.equal(h.reads.length, 1);
  await h.save(); await h.respond(1, 'new');
  await h.reopen(14999); await h.respond(0, 'old');
  assert.deepEqual(h.state(), { cached: 'new', shown: 'new', graph: 'new', paints: 1, events: 1, reads: 2 });
  assert.match(h.button.getAttribute('aria-label'), /42%/);
  await h.reopen(1); await h.respond(2, 'later');
  assert.equal(h.state().shown, 'later');
  assert.equal(h.state().graph, 'new');
});

for (const late of ['success', 'failure', 'fallback']) test('Resource race: delete supersedes a late save ' + late, async t => {
  const h = await resourceRaceFixture(t);
  await h.respond(0, 'old'); await h.save();
  if (late === 'fallback') await h.respond(1, null);
  await h.remove(); await h.respond(late === 'fallback' ? 3 : 2, 'deleted');
  await h.respond(late === 'fallback' ? 2 : 1, late === 'failure' ? null : 'saved');
  assert.deepEqual(h.state(), { cached: 'deleted', shown: 'deleted', graph: 'deleted', paints: 1, events: 1, reads: late === 'fallback' ? 4 : 3 });
});

test('Resource race: repeated host outages invalidate old responses while recovery still shares one read', async t => {
  const h = await resourceRaceFixture(t);
  await h.failHost(); await h.failHost(); await h.recover(); await h.reopen();
  assert.equal(h.reads.length, 2);
  await h.respond(0, 'old');
  assert.equal(h.cache.payload, null);
  assert.equal(h.cache.fetchedAt, -Infinity);
  assert.ok(h.cache.inFlight);
  await h.respond(1, 'recovered');
  assert.equal(h.state().shown, 'recovered');
});

for (const end of ['detach', 'unload']) test('Resource race: no late writes after ' + end, async t => {
  const h = await resourceRaceFixture(t);
  await h.reopen();
  if (end === 'detach') h.detail.isConnected = false;
  else await h.unload();
  await h.respond(0, 'old');
  assert.equal(h.cache.payload, null);
  assert.equal(h.cache.inFlight, null);
  assert.equal(h.state().shown, '');
});

for (const order of ['ordered', 'success', 'failure', 'fallback']) test('Resource race: closed popover after delete ' + order, async t => {
  const h = await resourceRaceFixture(t);
  const empty = { ok: true, evaluation: { explanation: 'empty' }, quotas: [], ontologyResourceNodes: [],
    telemetry: { memBasis: 'macos-vm-stat-active', memUsedRatio: 0.42 } };
  const full = { ok: true, evaluation: { explanation: 'added' }, ontologyResourceNodes: [{ id: 'sample' }],
    quotas: [{ label: 'sample', remainingRatio: 0.57, resetsAtMs: 1800007200000 }],
    telemetry: { memBasis: 'macos-vm-stat-active', memUsedRatio: 0.91 } };
  h.click(); await h.respond(0, empty); await h.save();
  if (order === 'ordered') {
    await h.respond(1, full);
    assert.match(h.button.getAttribute('aria-label'), /91%/);
    assert.match(h.detail._resourceUtilizationUi.quotaEl.textContent, /57%/);
  }
  if (order === 'fallback') await h.respond(1, null);
  await h.remove(); await h.respond(order === 'fallback' ? 3 : 2, empty);
  const afterDelete = h.state();
  assert.equal(afterDelete.cached, 'empty');
  if (order !== 'ordered') await h.respond(order === 'fallback' ? 2 : 1, order === 'failure' ? null : full);
  assert.equal(h.detail.hidden, true);
  assert.deepEqual(h.state(), afterDelete);
  h.click();
  assert.equal(h.detail.hidden, false);
  assert.equal(h.state().shown, 'empty');
  assert.match(h.button.getAttribute('aria-label'), /42%/);
  assert.equal(h.detail._resourceUtilizationUi.quotaEl.hidden, true);
  assert.equal(h.detail._resourceUtilizationUi.quotaEl.textContent, '');
});

test('Resource race: graph fallback is independent of the failed popover TTL, then recovers', async t => {
  const h = await resourceRaceFixture(t);
  await h.respond(0, 'old'); await h.save(); await h.respond(1, null); await h.respond(2, 'graph');
  await h.reopen(14999);
  assert.deepEqual(h.state(), { cached: undefined, shown: '', graph: 'graph', paints: 1, events: 1, reads: 3 });
  await h.reopen(1); await h.respond(3, 'fresh');
  assert.equal(h.state().shown, 'fresh');
  assert.equal(h.state().graph, 'graph');
});

for (const end of ['clear', 'unload', 'detach']) test('Resource race: pending graph fallback after ' + end, async t => {
  const h = await resourceRaceFixture(t);
  await h.respond(0, 'old'); await h.save(); await h.respond(1, null);
  if (end === 'unload') await h.unload();
  if (end === 'clear') await h.failHost();
  if (end === 'detach') h.graph.isConnected = false;
  await h.respond(2, 'late');
  assert.equal(h.state().graph, undefined);
  assert.equal(h.state().paints, 0);
  if (end !== 'detach') assert.equal(h.state().events, 0);
});

for (const key of ['graphResourceGen', 'resourceTimelineGen']) for (const fallback of [false, true]) test('Resource race: newer independent ' + key + ' survives ' + (fallback ? 'fallback' : 'save'), async t => {
  const h = await resourceRaceFixture(t);
  await h.respond(0, 'old'); await h.save();
  if (fallback) await h.respond(1, null);
  const v2 = h.graph._ontologyState._mapV2;
  v2[key] = (v2[key] || 0) + 1;
  v2.resourceTimelineGraph = { nodes: [{ id: 'independent' }] };
  await h.respond(fallback ? 2 : 1, 'earlier');
  assert.equal(h.state().graph, 'independent');
  assert.equal(h.state().paints, 0);
  assert.equal(h.state().events, 1);
  await h.remove(); await h.respond(fallback ? 3 : 2, 'deleted');
  assert.equal(h.state().graph, 'deleted');
  assert.equal(h.state().paints, 1);
});

test('Resource race: unload releases the read timer and listeners before a delayed body settles', async t => {
  const h = await resourceRaceFixture(t);
  await h.unload(); await h.unload();
  assert.equal(h.timers.size, 0);
  assert.equal(h.reads[0].signal.aborted, true);
  assert.equal(h.cache.inFlight, null);
  await h.respond(0, 'late');
  assert.equal(h.cache.fetchedAt, -Infinity);
});

test('Resource race: a completed mutation retires an earlier timeline read', async t => {
  const h = await resourceRaceFixture(t);
  await h.respond(0, 'old');
  const v2 = h.graph._ontologyState._mapV2;
  v2.resourceTimelineGen = 3;
  v2.resourceTimelineLoading = true;
  await h.save(); await h.respond(1, 'new');
  assert.ok(v2.resourceTimelineGen > 3);
  assert.equal(v2.resourceTimelineLoading, false);
  assert.equal(h.state().graph, 'new');
});

// Drive the actual tab handler, both readers and the graph refresh scheduler.
// A tab change can bump resourceTimelineGen even when neither reader runs.
async function resourceTabsFixture(t) {
  const h = await resourceRaceFixture(t);
  const { buildOntologyResourceNodes } = await import('../helper/resource-utilization.mjs');
  const ontology = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
  const cut = (start, end) => {
    const a = ontology.indexOf(start), b = ontology.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a, start);
    return ontology.slice(a, b);
  };
  const source = [
    cut('  function extractResourceGraphPayload(', '  function buildResourceTimelineModelForGraph('),
    cut('  function exitResourceTimelineToMode(', '  function visualGraphNodeColors('),
    cut('        const loadResourceTimelineHandler =', '        const agentWikiBridgeFetch ='),
    cut('        const switchViewMode =', '        const viewSwitchEl ='),
    cut('        if (v2.humanResourceTimeline === true && v2.pendingResourceTimelineLoad === true', '        const agencyCopy ='),
  ].join('\n');
  const nowMs = 1800000000000;
  const payload = (id) => {
    const telemetry = { cpuPct: 7, memBasis: 'macos-vm-stat-active', memUsedRatio: 0.42 };
    const quotas = id ? [{ engineId: id, label: id, remainingRatio: 0.57, perishable: true, resetsAtMs: nowMs + 7200000 }] : [];
    const { nodes, facts } = buildOntologyResourceNodes({ nowMs, telemetry, quotas });
    return { ok: true, evaluation: { explanation: id || 'empty' }, telemetry, quotas,
      ontologyResourceNodes: nodes, ontologyResourceFacts: facts };
  };
  const graph = Object.assign(h.graph._ontologyGraph, { mapV2: true, nodes: [] });
  const v2 = Object.assign(h.graph._ontologyState._mapV2, { viewMode: 'graph', humanResourceTimeline: false });
  const requests = [];
  const load = () => { const p = Promise.withResolvers(); requests.push(p); return p.promise; };
  const flush = async () => { for (let n = 0; n < 8; n++) await Promise.resolve(); };
  let select, visible;
  const render = () => {
    const graphViewActive = v2.viewMode === 'graph';
    if (graphViewActive) visible = MapV2.buildOntologyVisualGraphModel(graph, { resourceGraph: v2.resourceTimelineGraph, nowMs })
      .nodes.filter(node => node.kind === 'resource-quota').map(node => [node.id, node.remainingPct]);
    const env = { v2, graph, hvm: { productView: false }, humanCard: h.graph, localState: h.graph._ontologyState, stage: { isConnected: true },
      activeViewMode: v2.viewMode, graphViewActive, deps: { onLoadResourceTimeline: load }, recordLinks: { loadGraphResources: load },
      humanRerender: render, renderOntologyMap: render, cancelAgentWikiPending() {}, cancelGraphPendingClick() {} };
    select = new Function(...Object.keys(env), source + '\nreturn switchViewMode;')(...Object.values(env));
  };
  const settle = async (index, id) => {
    const data = payload(id);
    requests[index].resolve({ nodes: [...data.ontologyResourceNodes, ...data.ontologyResourceFacts] });
    await flush();
  };
  h.graph._ontologyRender = render;
  render(); await flush(); await settle(0, null);
  assert.equal(v2.graphResourceLoadedFor, graph);
  assert.equal(v2.graphResourceLoading, false);
  await h.respond(0, payload(null)); h.click();
  return { h, v2, requests, payload, settle, visible: () => visible, render,
    tab: async mode => { select(mode); await flush(); } };
}

for (const operation of ['save', 'delete']) for (const mode of ['ordered', 'same', 'out', 'roundtrip', 'after', 'fallback-roundtrip']) {
  test(`Resource tabs: ${operation} during ${mode} updates the loaded visual graph without another reader`, async t => {
    const { h, v2, requests, payload, visible, tab, render } = await resourceTabsFixture(t);
    const deleting = operation === 'delete', fallback = mode === 'fallback-roundtrip';
    const added = [['resource:quota:old', 57]];
    await h.save();
    if (deleting) {
      await h.respond(1, payload('old'));
      assert.deepEqual(visible(), added);
      await h.remove();
    }
    const i = deleting ? 2 : 1;
    if (fallback) await h.respond(i, null);
    if (mode === 'same') await tab('graph');
    if (mode === 'out' || mode.endsWith('roundtrip')) await tab('list');
    if (mode.endsWith('roundtrip')) await tab('graph');
    await h.respond(fallback ? i + 1 : i, payload(deleting ? null : 'old'));
    if (mode === 'after') await tab('list');
    if (mode === 'out' || mode === 'after') await tab('graph');
    h.click();
    assert.equal(h.state().cached, fallback ? undefined : deleting ? 'empty' : 'old');
    assert.equal(h.detail._resourceUtilizationUi.quotaEl.hidden, deleting || fallback);
    assert.deepEqual(visible(), deleting ? [] : added);
    for (let n = 0; n < 3; n++) { render(); await Promise.resolve(); }
    assert.deepEqual(visible(), deleting ? [] : added);
    assert.equal(v2.graphResourceLoadedFor, h.graph._ontologyGraph);
    assert.equal(requests.length, 1);
  });
}

for (const order of ['earlier', 'pending', 'completed', 'cancelled']) {
  test(`Resource tabs: ${order} timeline reader across delete and graph reentry`, async t => {
    const { h, v2, requests, payload, visible, tab, settle } = await resourceTabsFixture(t);
    await h.save(); await h.respond(1, payload('old'));
    if (order === 'earlier') await tab('timeline');
    await h.remove();
    if (order !== 'earlier') await tab('timeline');
    if (order === 'completed') await settle(1, 'later');
    if (order === 'completed' || order === 'cancelled') await tab('graph');
    await h.respond(2, payload(null));
    if (order === 'pending') assert.equal(v2.resourceTimelineLoading, true);
    if (order !== 'completed') await settle(1, 'later');
    if (v2.viewMode === 'timeline') await tab('graph');
    assert.equal(requests.length, 2);
    assert.deepEqual(visible(), ['pending', 'completed'].includes(order) ? [['resource:quota:later', 57]] : []);
  });
}

for (const reader of ['graph', 'timeline']) test(`Resource tabs: pre-delete ${reader} reply followed by tab reentry is not a newer read`, async t => {
  const { h, v2, requests, payload, visible, tab, settle, render } = await resourceTabsFixture(t);
  await h.save(); await h.respond(1, payload('old'));
  if (reader === 'timeline') await tab('timeline');
  else { v2.graphResourceLoadedFor = null; render(); await Promise.resolve(); }
  assert.equal(requests.length, 2);
  await h.remove(); await settle(1, 'old'); await tab('graph');
  await h.respond(2, payload(null));
  assert.equal(requests.length, reader === 'graph' ? 3 : 2);
  if (reader === 'graph') await settle(2, null);
  assert.deepEqual(visible(), []);
});

for (const order of ['pending', 'completed']) test(`Resource tabs: ${order} graph read started after delete survives tab reentry`, async t => {
  const { h, v2, requests, payload, visible, tab, settle } = await resourceTabsFixture(t);
  await h.save(); await h.respond(1, payload('old'));
  await h.remove(); v2.graphResourceLoadedFor = null; await tab('graph');
  assert.equal(requests.length, 2);
  if (order === 'completed') await settle(1, 'later');
  await h.respond(2, payload(null));
  if (order === 'pending') {
    assert.equal(v2.graphResourceLoading, true);
    await settle(1, 'later');
  }
  assert.deepEqual(visible(), [['resource:quota:later', 57]]);
});

// A reader that starts after POST/DELETE need not publish a result. Keep the
// confirmed snapshot through rejection, malformed data and a cancelled load.
for (const operation of ['save', 'delete']) for (const route of ['direct', 'fallback']) {
  for (const outcome of ['early-fail', 'late-fail', 'malformed', 'early-cancel', 'late-cancel',
    'early-success', 'late-success', 'replacement', 'retry']) {
    test(`Resource snapshot: ${operation} ${route} with ${outcome} timeline read`, async t => {
      const { h, v2, requests, tab, settle, payload, visible, render } = await resourceTabsFixture(t);
      const deleting = operation === 'delete', fallback = route === 'fallback';
      await h.save();
      if (deleting) {
        await h.respond(1, payload('old'));
        assert.deepEqual(visible(), [['resource:quota:old', 57]]);
        await h.remove();
      }
      const index = deleting ? 2 : 1;
      if (fallback) await h.respond(index, null);
      await tab('timeline');
      assert.equal(v2.resourceTimelineLoading, true);
      const fail = async () => { requests[1].reject(new Error('offline')); await Promise.resolve(); };
      if (outcome === 'early-fail') await fail();
      if (outcome === 'early-success') await settle(1, 'new');
      if (outcome === 'early-cancel') await tab('graph');
      if (outcome === 'replacement') { await tab('list'); await tab('timeline'); await settle(1, 'old'); }
      await h.respond(fallback ? index + 1 : index, payload(deleting ? null : 'saved'));
      if (!outcome.startsWith('early-')) assert.equal(v2.resourceTimelineLoading, true);
      if (outcome === 'late-cancel') await tab('graph');
      if (outcome.endsWith('-cancel')) await settle(1, 'old');
      if (outcome === 'late-fail' || outcome === 'retry') await fail();
      if (outcome === 'malformed') { requests[1].resolve({ nodes: null }); await Promise.resolve(); }
      if (outcome === 'late-success') await settle(1, 'new');
      if (outcome === 'retry') { await tab('graph'); await tab('timeline'); }
      const replaced = outcome === 'replacement' || outcome === 'retry';
      if (replaced) await settle(2, 'new');
      if (v2.viewMode !== 'graph') await tab('graph');
      h.click();
      assert.equal(h.state().cached, fallback ? undefined : deleting ? 'empty' : 'saved');
      assert.equal(h.detail._resourceUtilizationUi.quotaEl.hidden, deleting || fallback);
      const expected = replaced || outcome.endsWith('-success') ? [['resource:quota:new', 57]]
        : deleting ? [] : [['resource:quota:saved', 57]];
      assert.deepEqual(visible(), expected);
      for (let n = 0; n < 3; n++) { render(); await Promise.resolve(); }
      assert.deepEqual(visible(), expected);
      assert.equal(requests.length, replaced ? 3 : 2);
      assert.equal(v2.resourceTimelineLoading, false);
    });
  }
}

for (const route of ['direct', 'fallback']) for (const outcome of ['fail', 'malformed', 'success']) {
  test(`Resource snapshot: ${route} delete while graph reload ends in ${outcome}`, async t => {
    const { h, v2, requests, payload, tab, settle, visible, render } = await resourceTabsFixture(t);
    await h.save(); await h.respond(1, payload('old')); await h.remove();
    v2.graphResourceLoadedFor = null;
    await tab('graph');
    if (route === 'fallback') await h.respond(2, null);
    await h.respond(route === 'fallback' ? 3 : 2, payload(null));
    assert.equal(v2.graphResourceLoading, true);
    assert.deepEqual(visible(), []);
    if (outcome === 'success') await settle(1, 'new');
    else {
      if (outcome === 'fail') requests[1].reject(new Error('offline'));
      else requests[1].resolve({});
      await Promise.resolve();
      assert.equal(v2.graphResourceLoading, false);
      render(); await Promise.resolve();
      assert.deepEqual(visible(), []);
      await settle(2, 'new');
    }
    assert.deepEqual(visible(), [['resource:quota:new', 57]]);
  });
}

for (const replacement of ['state', 'graph']) test(`Resource snapshot: late result cannot mark a replaced ${replacement} as loaded`, async t => {
  const { h, v2, payload } = await resourceTabsFixture(t);
  await h.save();
  const original = v2.resourceTimelineGraph;
  if (replacement === 'state') h.graph._ontologyState = { _mapV2: { viewMode: 'graph' } };
  else h.graph._ontologyGraph = { mapV2: true, nodes: [] };
  await h.respond(1, payload('old'));
  assert.equal(v2.resourceTimelineGraph, original);
  assert.notEqual(h.graph._ontologyState._mapV2.graphResourceLoadedFor, h.graph._ontologyGraph);
});

// The ontology endpoint can return a valid 200 base graph when resource
// collection fails. This is distinct from an observed machine with no quotas.
async function resourceGraphReply(kind, payload) {
  const { projectResourceNodesIntoOntologyGraph } = await import('../helper/resource-utilization.mjs');
  const { productMapAccess } = await import('../helper/egdesk-ontology-http.mjs');
  const http = readFileSync(new URL('../helper/egdesk-ontology-http.mjs', import.meta.url), 'utf8');
  const start = http.indexOf('        let responseBody = baseBody');
  const end = http.indexOf('\n      }\n    } catch { send(503', start);
  assert.ok(start >= 0 && end > start);
  const baseBody = { schemaVersion: 3, mapV2: true, snapshots: [], occurrences: [], referenceEdges: [],
    nodes: [{ id: 'topic:test', type: 'concept', label: 'test' }] };
  if (kind === 'stored') baseBody.nodes.push({ id: 'resource:quota:past', type: 'resource', ephemeralResourceProjection: false });
  let reply, reads = 0;
  const env = { baseBody, url: { search: '?includeResources=1' }, activeBinding: {}, projectResourceNodesIntoOntologyGraph,
    mapOn: false, storedReaderFields: [], withoutReaderFields: v => v, graph: baseBody, mapRead: null, productMapAccess,
    async readResourceNodes() {
      reads++;
      if (kind === 'absent' || kind === 'stored') throw new Error('no sample');
      return payload(kind === 'machine' ? null : 'new').ontologyResourceNodes;
    },
    send(status, body) { assert.equal(status, 200); reply = structuredClone(body); },
  };
  await new Function(...Object.keys(env), `return (async () => {${http.slice(start, end)}\n})();`)(...Object.values(env));
  assert.equal(reads, 1);
  assert.equal(reply.nodes.some(n => n.ephemeralResourceProjection === true), kind === 'machine' || kind === 'new');
  return reply;
}

for (const reader of ['graph', 'timeline']) for (const operation of ['save', 'delete']) {
  for (const route of ['direct', 'fallback']) for (const timing of ['before', 'after']) {
    for (const kind of ['absent', 'stored', 'machine', 'new']) {
      test(`Resource 200: ${reader} ${kind} ${timing} ${operation} ${route}`, async t => {
        const { h, v2, requests, tab, payload, visible, render } = await resourceTabsFixture(t);
        const deleting = operation === 'delete', index = deleting ? 2 : 1;
        await h.save();
        if (deleting) { await h.respond(1, payload('old')); await h.remove(); }
        if (route === 'fallback') await h.respond(index, null);
        if (reader === 'graph') v2.graphResourceLoadedFor = null;
        await tab(reader);
        assert.equal(requests.length, 2);
        const reply = await resourceGraphReply(kind, payload);
        const publish = async () => { requests[1].resolve(reply); await Promise.resolve(); };
        if (timing === 'before') await publish();
        await h.respond(index + Number(route === 'fallback'), payload(deleting ? null : 'saved'));
        if (timing === 'after') await publish();
        if (reader === 'timeline') await tab('graph');
        const expected = kind === 'new' ? [['resource:quota:new', 57]]
          : deleting || kind === 'machine' ? [] : [['resource:quota:saved', 57]];
        assert.deepEqual(visible(), expected);
        assert.ok(v2.resourceTimelineGraph.nodes.some(n => n.id === 'resource:local-machine'));
        for (let i = 0; i < 3; i++) { render(); await Promise.resolve(); }
        assert.deepEqual(visible(), expected);
        assert.equal(h.state().cached, route === 'fallback' ? undefined : deleting ? 'empty' : 'saved');
        assert.equal(h.state().events, deleting ? 2 : 1);
        if (v2.graphResourceLoading) { requests.at(-1).reject(new Error('offline')); await Promise.resolve(); }
      });
    }
  }
}

for (const reader of ['graph', 'timeline']) test(`Resource 200: ${reader} can recover after a base-only response`, async t => {
  const { h, v2, requests, payload, visible, tab } = await resourceTabsFixture(t);
  await h.save(); await h.respond(1, payload('saved'));
  if (reader === 'graph') v2.graphResourceLoadedFor = null;
  await tab(reader);
  requests[1].resolve(await resourceGraphReply('absent', payload));
  await Promise.resolve();
  await tab('list'); await tab(reader);
  assert.equal(requests.length, 3);
  if (reader === 'graph') assert.deepEqual(visible(), [['resource:quota:saved', 57]]);
  requests[2].resolve(await resourceGraphReply('new', payload));
  await Promise.resolve();
  if (reader === 'timeline') await tab('graph');
  assert.deepEqual(visible(), [['resource:quota:new', 57]]);
});

for (const result of ['absent', 'success', 'failure']) test(`Resource 200: retired graph ${result} cannot clear a newer read marker`, async t => {
  const { h, v2, requests, payload, settle, tab, visible } = await resourceTabsFixture(t);
  await h.save(); await h.respond(1, payload('saved'));
  v2.graphResourceLoadedFor = null; await tab('graph');
  await tab('list'); await tab('graph');
  await settle(2, 'new');
  if (result === 'failure') requests[1].reject(new Error('offline'));
  else if (result === 'success') await settle(1, 'old');
  else requests[1].resolve(await resourceGraphReply('absent', payload));
  await Promise.resolve();
  assert.equal(v2.graphResourceLoadedFor, h.graph._ontologyGraph);
  await tab('graph');
  assert.equal(requests.length, 3);
  assert.deepEqual(visible(), [['resource:quota:new', 57]]);
});

test('Resource 200: a base-only graph without a prior sample does not reload on every render', async t => {
  const { v2, requests, tab, payload, render } = await resourceTabsFixture(t);
  v2.resourceTimelineGraph = null;
  v2.graphResourceLoadedFor = null;
  await tab('graph');
  requests[1].resolve(await resourceGraphReply('absent', payload));
  await Promise.resolve();
  for (let i = 0; i < 3; i++) { render(); await Promise.resolve(); }
  assert.equal(v2.resourceTimelineGraph, null);
  assert.equal(requests.length, 2);
  assert.equal(v2.graphResourceLoading, false);
});

for (const kind of ['absent', 'stored', 'machine', 'new']) for (const operation of ['save', 'delete']) {
  test(`Resource graph: ${operation} then ${kind} does not poll on redraw and retries only on return`, async t => {
    const { h, v2, requests, tab, payload, render, visible } = await resourceTabsFixture(t);
    await h.save();
    if (operation === 'delete') { await h.respond(1, payload('old')); await h.remove(); }
    v2.graphResourceLoadedFor = null;
    await tab('graph');
    await h.respond(operation === 'delete' ? 2 : 1, payload(operation === 'delete' ? null : 'saved'));
    const reply = await resourceGraphReply(kind, payload);
    requests[1].resolve(reply); await Promise.resolve();
    const missing = kind === 'absent' || kind === 'stored';
    const expected = kind === 'new' ? [['resource:quota:new', 57]]
      : !missing || operation === 'delete' ? [] : [['resource:quota:saved', 57]];
    for (let step = 0; step < 6; step++) {
      for (let n = 0; n < 5; n++) render();
      await Promise.resolve();
      assert.deepEqual(visible(), expected);
      assert.equal(requests.length, 2);
    }
    await tab('graph');
    assert.equal(requests.length, 2);
    await tab('list'); await tab('graph');
    assert.equal(requests.length, missing ? 3 : 2);
    if (missing) {
      assert.deepEqual(visible(), expected);
      requests[2].resolve(await resourceGraphReply('new', payload)); await Promise.resolve();
      assert.deepEqual(visible(), [['resource:quota:new', 57]]);
      await tab('list'); await tab('graph');
      assert.equal(requests.length, 3);
    }
  });
}

for (const source of ['timeline', 'save']) test(`Resource graph: a later ${source} sample supersedes a deferred retry`, async t => {
  const { h, v2, tab, requests, payload, settle, visible } = await resourceTabsFixture(t);
  v2.graphResourceLoadedFor = null;
  await tab('graph');
  requests[1].resolve(await resourceGraphReply('absent', payload)); await Promise.resolve();
  if (source === 'timeline') { await tab('timeline'); await settle(2, 'later'); }
  else { await h.save(); await h.respond(1, payload('later')); await tab('list'); }
  await tab('graph');
  assert.deepEqual(visible(), [['resource:quota:later', 57]]);
  assert.equal(requests.length, source === 'timeline' ? 3 : 2);
});

for (const error of ['invalid', 'rejected']) test(`Resource graph: ${error} reload gets one redraw retry, not one per input`, async t => {
  const { v2, requests, tab, render, settle, visible } = await resourceTabsFixture(t);
  const miss = async () => {
    if (error === 'invalid') requests.at(-1).resolve({});
    else requests.at(-1).reject(new Error('offline'));
    await Promise.resolve();
  };
  v2.graphResourceLoadedFor = null;
  await tab('graph'); await miss();
  render(); await Promise.resolve();
  assert.equal(requests.length, 3);
  await miss();
  for (let i = 0; i < 10; i++) { render(); await Promise.resolve(); }
  assert.equal(requests.length, 3);
  await tab('list'); await tab('graph');
  assert.equal(requests.length, 4);
  await settle(3, 'fresh');
  assert.deepEqual(visible(), [['resource:quota:fresh', 57]]);
});
// Extend this file's DOM only for the mounted card; the regular gadget tests
// continue using their own unmodified nodes and event registrations.
function resourceCardDom() {
  const { doc } = createFakeDom();
  const make = doc.createElement;
  doc.createElement = tag => {
    const node = make(tag);
    return Object.assign(node, {
      ownerDocument: doc, clientWidth: 860, scrollTop: 0, scrollLeft: 0,
      append(...children) { for (const child of children) node.appendChild(child); },
      replaceChildren(...children) {
        for (const child of [...node.children]) node.removeChild(child);
        node.append(...children);
      },
      removeEventListener(type, fn) {
        const listeners = node._listeners.get(type);
        if (listeners?.includes(fn)) listeners.splice(listeners.indexOf(fn), 1);
      },
      closest(selector) {
        const classes = selector.split(',').map(s => s.trim()).filter(s => s.startsWith('.'));
        for (let n = node; n; n = n.parentNode) {
          if (classes.some(s => n.classList?.contains(s.slice(1)))) return n;
        }
        return null;
      },
      contains(child) { for (let n = child; n; n = n.parentNode) if (n === node) return true; return false; },
      focus() { doc.activeElement = node; },
    });
  };
  Object.assign(doc, {
    activeElement: null, getElementById: () => null, addEventListener() {}, removeEventListener() {},
    createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
    createElementNS: (_ns, tag) => doc.createElement(tag),
  });
  const cardEl = doc.createElement('div'), identitySlot = doc.createElement('div'), cardBody = doc.createElement('div');
  cardEl.className = 'egd-canvas-card egd-ontology-card';
  cardBody.className = 'egd-card-body';
  cardEl.append(identitySlot, cardBody);
  return { cardEl, cardBody, identitySlot, fakeDoc: doc };
}

// Exercise the mounted card, not a direct call to an offscreen menu handler.
async function resourceRefreshFixture(t, http) {
  const { createOntologyZone } = await import('../overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  const { buildOntologyResourceNodes, projectResourceNodesIntoOntologyGraph } = await import('../helper/resource-utilization.mjs');
  const { cardEl, cardBody, identitySlot, fakeDoc } = resourceCardDom();
  const clickEl = node => {
    assert.ok(node, 'target element must exist before clicking');
    node.dispatchEvent({ type: 'click', target: node, currentTarget: node, stopPropagation() {}, preventDefault() {} });
  };
  const a = surfaceJs.indexOf('  function el(tag, props = {}, ...children) {'), b = surfaceJs.indexOf('  function svgEl(tag,', a);
  assert.ok(a >= 0 && b > a);
  const el = new Function('document', surfaceJs.slice(a, b) + '\nreturn el;')(fakeDoc);
  let baseGate;
  const hold = () => (baseGate = Promise.withResolvers());
  const prior = { fetch: globalThis.fetch, document: globalThis.document };
  const bases = [], reads = [], cleanup = [];
  const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
  const base = () => ({ schemaVersion: 3, mapV2: true, snapshots: [], occurrences: [], referenceEdges: [], edges: [],
    nodes: [{ id: 'work', type: 'world_subject', label: 'Work', layer: 'virtual' }] });
  const request = ({ graph }) => {
    const p = Promise.withResolvers();
    reads.push({ ...p, graph });
    return p.promise;
  };
  const profile = 'd'.repeat(64);
  const ok = data => ({ ok: true, status: 200, headers: { get: () => profile }, json: async () => data });
  globalThis.document = fakeDoc;
  globalThis.fetch = async url => {
    if (url.endsWith('egdesk-ontology-binding.json')) return ok({ version: 1, profileId: profile, token: 'b'.repeat(64) });
    if (url.endsWith('?includeResources=1')) return ok(await request({ graph: cardEl._ontologyGraph }));
    const graph = base(); bases.push(graph);
    if (baseGate) { const gate = baseGate; baseGate = null; await gate.promise; }
    return ok(graph);
  };
  t.after(() => {
    for (const r of reads) r.resolve(base());
    for (const f of cleanup.splice(0)) f();
    Object.assign(globalThis, prior);
  });
  const zone = createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'synthetic:/ontology/graph', bridgeUrl: url => url, el, svgEl: el, allocCardSeq: () => 1,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, revealPlacedCanvasCard() {},
    resolveCanvasCardPlacement: () => ({ x: 10, y: 10, width: 860, height: 620 }), singletonSourceRef: () => ({ kind: 'ontology-map' }),
    spawnDeskWindowShell: () => ({ root: cardEl, slots: { identity: identitySlot, content: cardBody }, onResize() {},
      registerCleanup: fn => cleanup.push(fn) }), syncOntologyPresentationState() {},
    ontologyRecordLinks: { mapV2Module: () => MapV2, mapV2On: () => true, humanMapOn: () => true, designOn: () => true,
      worldLoopOn: () => true, ...(http ? {} : { loadResourceTimeline: request, loadGraphResources: request }) },
  });
  const card = zone.spawnOntologyMapCard({ viewMode: 'list' }); await tick();
  const get = id => cardBody.querySelector(`[data-testid="ontology-${id}"]`);
  const click = async id => { clickEl(get(id)); await tick(); };
  const show = () => get('resource-timeline')?.textContent || '';
  const finish = async (i, id) => {
    const ids = Array.isArray(id) ? id : id ? [id] : [];
    const quotas = ids.map((label, index) => ({ engineId: label, label, perishable: true, remainingRatio: 0.57,
      resetsAtMs: Date.now() + (ids.length - index) * 3600000 }));
    if (id === 'reject') reads[i].reject(new Error('offline'));
    else reads[i].resolve(id === 'absent' ? base() : projectResourceNodesIntoOntologyGraph(base(), buildOntologyResourceNodes({ quotas })));
    await tick();
  };
  const refresh = async () => {
    await click('human-more');
    assert.equal(get('human-more-menu').hidden, false);
    await click('human-refresh');
    assert.equal(get('human-more-menu').hidden, true);
  };
  await click('human-resource-timeline-toggle');
  assert.equal(bases.length, 1); assert.equal(reads.length, 1);
  return { card, get, reads, bases, click, tick, show, refresh, finish, hold, dispose: () => cleanup.splice(0).forEach(f => f()), v2: card._ontologyState._mapV2 };
}

for (const http of [false, true]) {
  for (const first of ['pending', 'absent', 'reject', 'prior']) test(`Timeline menu: ${http ? 'HTTP' : 'injected'} refresh after ${first}`, async t => {
    const r = await resourceRefreshFixture(t, http);
    if (first !== 'pending') await r.finish(0, first);
    await r.refresh();
    assert.equal(r.bases.length, 2);
    assert.equal(r.reads.length, 2);
    assert.equal(r.reads[1].graph, r.card._ontologyGraph);
    await r.finish(1, 'renewed');
    if (first === 'pending') await r.finish(0, 'retired');
    assert.match(r.show(), /renewed/); assert.doesNotMatch(r.show(), /retired|prior/);
    assert.equal(r.v2.resourceTimelineLoading, false);
    for (let i = 0; i < 6; i++) { r.card._ontologyApplyWheelDelta(0, 2); await r.tick(); }
    assert.equal(r.reads.length, 2);
  });
  for (const type of ['focusin', 'pointerdown']) test(`Timeline menu: ${type} only reloads the base and retires its previous reader (${http})`, async t => {
    const r = await resourceRefreshFixture(t, http);
    r.v2.lastAutoReloadAt = Date.now() - 3000;
    r.card.dispatchEvent({ type, target: r.card, relatedTarget: null }); await r.tick();
    assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 1);
    await r.finish(0, 'retired'); assert.doesNotMatch(r.show(), /retired/);
    assert.equal(r.v2.resourceTimelineLoading, false);
    await r.click('view-tab-list'); await r.click('human-resource-timeline-toggle');
    await r.finish(1, 'renewed'); assert.match(r.show(), /renewed/);
  });
}

for (const via of ['keyboard', 'pointer']) test(`Timeline menu: ${via} activation after idle must not race a focus reload`, async t => {
  const r = await resourceRefreshFixture(t, false);
  await r.finish(0, 'confirmed');
  for (const id of ['human-more', 'human-refresh']) {
    const target = r.get(id);
    assert.equal(target.tagName, 'BUTTON');
    r.v2.lastAutoReloadAt = Date.now() - 3000;
    if (via === 'pointer') r.card.dispatchEvent({ type: 'pointerdown', target });
    r.card.dispatchEvent({ type: 'focusin', target, relatedTarget: null });
    await r.tick();
    assert.equal(r.bases.length, 1);
    assert.equal(r.get(id), target);
    target.dispatchEvent({ type: 'click', target, currentTarget: target, detail: via === 'keyboard' ? 0 : 1, stopPropagation() {} });
    await r.tick();
  }
  assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 2);
  await r.finish(1, 'renewed'); assert.match(r.show(), /renewed/);
});

for (const action of ['success', 'failure', 'leave', 'reenter', 'dispose']) test(`Timeline menu: delayed base, ${action}`, async t => {
  const r = await resourceRefreshFixture(t, false);
  const gate = r.hold(); await r.refresh();
  assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 1);
  await r.finish(0, 'obsolete'); assert.doesNotMatch(r.show(), /obsolete/);
  if (action === 'leave' || action === 'reenter') await r.click('view-tab-list');
  if (action === 'reenter') await r.click('human-resource-timeline-toggle');
  if (action === 'dispose') r.dispose();
  if (action === 'failure') gate.reject(new Error('offline')); else gate.resolve();
  await r.tick();
  assert.equal(r.reads.length, action === 'success' || action === 'reenter' ? 2 : 1);
  if (action === 'failure') await r.refresh();
  if (action === 'leave') await r.click('human-resource-timeline-toggle');
  if (action !== 'dispose') {
    assert.equal(r.reads.length, 2); await r.finish(1, 'latest'); assert.match(r.show(), /latest/);
  }
});

for (const http of [false, true]) {
  for (const failure of ['reject', 'absent']) test(`Timeline menu: ${failure} keeps the previous sample until explicit retry (${http})`, async t => {
    const r = await resourceRefreshFixture(t, http);
    await r.finish(0, 'confirmed'); await r.refresh(); await r.finish(1, failure);
    assert.match(r.show(), /confirmed/); assert.equal(r.v2.resourceTimelineOffline, true);
    for (let i = 0; i < 8; i++) { r.card._ontologyRender(); await r.tick(); }
    assert.equal(r.reads.length, 2); assert.equal(r.bases.length, 2);
    await r.refresh(); await r.finish(2, ['later', 'sooner']);
    assert.match(r.show(), /sooner.*later/); assert.doesNotMatch(r.show(), /confirmed/);
    assert.equal(r.v2.resourceTimelineOffline, false);
    assert.equal(r.bases.length, 3); assert.equal(r.reads.length, 3);
  });
  for (const action of ['repeat', 'reenter', 'dispose', 'invalidate']) test(`Timeline menu: ${action} while the fresh sample is pending (${http})`, async t => {
    const r = await resourceRefreshFixture(t, http);
    await r.finish(0, 'confirmed'); await r.refresh();
    assert.equal(r.v2.resourceTimelineLoading, true);
    if (action === 'dispose') r.dispose();
    if (action === 'invalidate') r.card._invalidateOntologyHumanMap();
    if (action === 'repeat') await r.refresh();
    if (action === 'reenter') { await r.click('view-tab-list'); await r.click('human-resource-timeline-toggle'); }
    const fresh = action === 'repeat' || action === 'reenter';
    if (fresh) await r.finish(2, 'winner');
    await r.finish(1, 'retired');
    assert.doesNotMatch(r.show(), /retired/); assert.match(r.show(), fresh ? /winner/ : /confirmed/);
    assert.equal(r.bases.length, action === 'repeat' ? 3 : 2);
    assert.equal(r.reads.length, fresh ? 3 : 2); assert.equal(r.v2.resourceTimelineLoading, false);
  });
}

test('Timeline menu: automatic failure does not strand a loading indicator', async t => {
  const r = await resourceRefreshFixture(t, false);
  const gate = r.hold();
  r.v2.lastAutoReloadAt = Date.now() - 3000;
  r.card.dispatchEvent({ type: 'focusin', target: r.card, relatedTarget: null }); await r.tick();
  gate.reject(new Error('offline')); await r.tick();
  await r.finish(0, 'late'); assert.equal(Boolean(r.get('resource-timeline-loading')), false);
  await r.refresh(); await r.finish(1, 'renewed'); assert.match(r.show(), /renewed/);
});

test('Timeline menu: closing before the reload getter does not drop the visible command', async t => {
  const r = await resourceRefreshFixture(t, false);
  await r.finish(0, 'confirmed'); await r.click('human-more');
  const button = r.get('human-refresh'), load = r.card._ontologyReload, states = [];
  Object.defineProperty(r.card, '_ontologyReload', { configurable: true, get() {
    states.push(r.v2.humanMoreOpen); return load;
  } });
  button.dispatchEvent({ type: 'click', target: button, currentTarget: button, stopPropagation() {
    r.v2.humanMoreOpen = false;
  } });
  await r.tick();
  assert.deepEqual(states, [false]); assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 2);
  await r.finish(1, 'renewed'); assert.match(r.show(), /renewed/);
});

test('Timeline menu: a list refresh does not opt in to resources', async t => {
  const r = await resourceRefreshFixture(t, true);
  await r.click('view-tab-list'); await r.refresh(); await r.finish(0, 'retired');
  assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 1);
  assert.equal(r.get('resource-timeline'), null); assert.equal(r.v2.viewMode, 'list');
});

// Use the actual settings write handlers and notification path, but keep the
// post-write sample independently controllable from the ontology requests.
async function resourceWriteFixture(r) {
  const AccountSettingsView = await import('../overlay/resources/EGDeskAccountSettingsView.sys.mjs');
  const { buildOntologyResourceNodes } = await import('../helper/resource-utilization.mjs');
  const source = [
    ['  function isOntologyVisualGraphView(', '  function inspectOntologySubjectFromEntityFrame'],
    ['  // EGD-RESOURCE-UTILIZATION-INSIGHT-BEGIN', '  // EGD-RESOURCE-UTILIZATION-INSIGHT-END'],
    ['    const localQuotas = {', '    const renderLocalQuotaSection = () =>'],
  ].map(([start, end]) => {
    const a = surfaceJs.indexOf(start), b = surfaceJs.indexOf(end, a + 1);
    assert.ok(a >= 0 && b > a);
    return surfaceJs.slice(a, b);
  }).join('\n');
  const gets = [], writes = [], detail = { isConnected: true, _resourceUtilizationUi: {} };
  const document = r.card.ownerDocument;
  document.getElementById = id => id === 'egd-resource-detail' ? detail : null;
  document.querySelectorAll = sel => sel === '.egd-ontology-card' ? [r.card] : [];
  const fetch = async (url, init) => {
    assert.ok(url.includes('/v1/resource-utilization'));
    if (init.method === 'GET') {
      const p = Promise.withResolvers(); gets.push(p);
      return { ok: true, json: () => p.promise };
    }
    writes.push(init.method);
    return { ok: true, json: async () => ({ ok: true, quotas: init.method === 'POST' ? [{ id: 'saved', label: 'saved' }] : [] }) };
  };
  const env = { AccountSettingsView, document, fetch, window: {}, card: r.card, activeTab: 'account', renderAccountTab() {},
    BRIDGE_PORT_MODULE: { bridgeOrigin: () => 'synthetic:' }, bridgePortOverride: null, bridgeUrl: s => s,
    state: { codex: { connected: true } } };
  const api = new Function(...Object.keys(env), source + '\nreturn {submitLocalQuota, deleteLocalQuota, localQuotas, resourceUtilizationState};')(...Object.values(env));
  const write = async op => {
    const count = gets.length;
    if (op === 'save') await api.submitLocalQuota({ name: 'saved', remainingPct: '57', resetHours: '2' });
    else await api.deleteLocalQuota(api.localQuotas.items[0]);
    await r.tick(); assert.equal(api.localQuotas.feedback.phase, 'done');
    assert.equal(writes.at(-1), op === 'save' ? 'POST' : 'DELETE'); assert.equal(gets.length, count + 1);
  };
  const send = async (label, index = gets.length - 1) => {
    const quotas = label ? [{ engineId: label, label, remainingRatio: 0.57, perishable: true, resetsAtMs: Date.now() + 7200000 }] : [];
    const { nodes, facts } = buildOntologyResourceNodes({ quotas });
    if (label === 'reject') gets[index].reject(new Error('offline'));
    else gets[index].resolve({ ok: true, quotas, ontologyResourceNodes: nodes, ontologyResourceFacts: facts });
    await r.tick();
  };
  return { write, send, gets, writes, cache: api.resourceUtilizationState };
}

for (const http of [false, true]) for (const op of ['save', 'delete']) for (const route of ['direct', 'fallback']) {
  for (const step of ['earlier', 'before-base', 'after-base', 'after-sample']) for (const reply of ['absent', 'reject', 'valid']) {
    test(`Timeline quota: ${http ? 'HTTP' : 'injected'} ${op} ${route} ${step} ${reply}`, async t => {
      const r = await resourceRefreshFixture(t, http), w = await resourceWriteFixture(r);
      await r.finish(0, null);
      if (op === 'delete') { await w.write('save'); await w.send('saved'); }
      assert.equal(r.show().includes('saved'), op === 'delete');
      const previous = r.v2.resourceTimelineGraph, initial = r.card._ontologyGraph;
      const gate = r.hold();
      if (step === 'earlier') await w.write(op);
      await r.refresh();
      if (step !== 'earlier') await w.write(op);
      if (route === 'fallback') await w.send('reject');
      const result = op === 'save' ? 'saved' : null;
      if (step === 'before-base') await w.send(result);
      gate.resolve(); await r.tick();
      assert.notEqual(r.card._ontologyGraph, initial); assert.equal(r.reads.length, 2);
      assert.equal(r.reads[1].graph, r.card._ontologyGraph);
      if (step === 'after-base') await w.send(result);
      await r.finish(1, reply === 'valid' ? result : reply);
      if (step === 'earlier' || step === 'after-sample') await w.send(result);
      assert.equal(w.cache.pendingReads.size, 0); assert.equal(r.v2.resourceTimelineLoading, false);
      assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 2);
      assert.equal(w.gets.length, 1 + Number(op === 'delete') + Number(route === 'fallback'));
      assert.notEqual(r.v2.resourceTimelineGraph, previous);
      assert.equal(r.show().includes('saved'), op === 'save');
      assert.equal(r.show().includes('57%'), op === 'save');
      assert.notEqual(r.v2.graphResourceLoadedFor, r.card._ontologyGraph);
      await r.refresh(); await r.finish(2, result);
      assert.equal(r.show().includes('saved'), op === 'save'); assert.equal(r.v2.resourceTimelineOffline, false);
    });
  }
}

for (const http of [false, true]) for (const key of ['pointer', 'Enter', ' ']) {
  test(`Timeline activation: ${http ? 'HTTP' : 'injected'} ${key === ' ' ? 'Space' : key} from idle`, async t => {
    const r = await resourceRefreshFixture(t, http);
    for (const id of ['human-more', 'human-refresh']) {
      const target = r.get(id);
      assert.equal(target.tagName, 'BUTTON'); assert.ok(r.card.contains(target));
      assert.notEqual(target.getAttribute('disabled'), 'true');
      if (id === 'human-refresh') {
        assert.equal(target.getAttribute('role'), 'menuitem');
        assert.equal(r.get('human-more-menu').hidden, false);
      }
      const event = type => ({ type, key, target, relatedTarget: null,
        stopPropagation() { this.stopped = true; }, preventDefault() { this.defaultPrevented = true; } });
      r.v2.lastAutoReloadAt = Date.now() - 3000;
      if (key === 'pointer') r.card.dispatchEvent(event('pointerdown'));
      target.focus(); r.card.dispatchEvent(event('focusin')); await r.tick();
      assert.equal(r.get(id), target); assert.equal(r.bases.length, 1);
      if (key !== 'pointer') {
        const down = event('keydown');
        for (let n = target; n && !down.stopped; n = n.parentNode) n.dispatchEvent(down);
        assert.ok(!down.defaultPrevented);
        if (key === ' ') target.dispatchEvent(event('keyup'));
      }
      // Native buttons synthesize a click for keyboard activation.
      target.dispatchEvent({ ...event('click'), detail: key === 'pointer' ? 1 : 0 }); await r.tick();
    }
    assert.equal(r.bases.length, 2); assert.equal(r.reads.length, 2);
    await r.finish(1, 'winner'); await r.finish(0, 'late');
    assert.match(r.show(), /winner/); assert.doesNotMatch(r.show(), /late/);
  });
}

for (const action of ['disconnect', 'dispose', 'invalidate', 'leave', 'replace', 'newer', 'earlier', 'cancel',
  'fallback', 'double-fail', 'repeat']) test(`Timeline quota: current receiver only, ${action}`, async t => {
  const r = await resourceRefreshFixture(t, true), w = await resourceWriteFixture(r);
  await r.finish(0, 'old'); const prior = r.v2.resourceTimelineGraph;
  await w.write('save'); await r.refresh();
  if (action === 'earlier') { await w.send('saved'); await r.finish(1, 'winner'); }
  else {
    await r.finish(1, action === 'newer' ? 'winner' : 'absent');
    if (action === 'disconnect') r.card.isConnected = false;
    if (action === 'dispose') r.dispose();
    if (action === 'invalidate') r.card._invalidateOntologyHumanMap();
    if (action === 'leave') await r.click('view-tab-list');
    if (action === 'replace') { await r.card._ontologyReload(); await r.tick(); }
    if (action === 'cancel') { await w.write('delete'); await w.send(null); }
    if (action === 'repeat') { await r.refresh(); await r.finish(2, 'reject'); }
    if (action === 'fallback' || action === 'double-fail') {
      await w.send('reject'); assert.equal(w.gets.length, 2);
      await w.send(action === 'fallback' ? 'saved' : 'reject');
    } else await w.send('saved', 0);
  }
  assert.equal(w.cache.pendingReads.size, 0); assert.equal(r.card._pendingQuotaSample, undefined);
  // A second write made on this base owns it; an inherited read does not.
  assert.equal(r.v2.graphResourceLoadedFor === r.card._ontologyGraph, action === 'cancel');
  if (action === 'newer' || action === 'earlier') {
    assert.match(r.show(), /winner/); assert.doesNotMatch(r.show(), /saved/);
  } else if (action === 'fallback' || action === 'repeat') {
    assert.match(r.show(), /saved/); assert.doesNotMatch(r.show(), /old/);
  } else if (action === 'double-fail' || action === 'cancel') {
    assert.doesNotMatch(r.show(), /old|saved/);
    if (action === 'double-fail') assert.ok(r.get('resource-timeline-offline'));
  } else assert.equal(r.v2.resourceTimelineGraph, prior);
});

for (const mode of ['state', 'empty', 'late-error', 'automatic']) test(`Timeline quota: ${mode} cannot publish an obsolete sample`, async t => {
  const r = await resourceRefreshFixture(t, false), w = await resourceWriteFixture(r);
  await r.finish(0, 'old'); const previous = r.v2.resourceTimelineGraph;
  await w.write('save');
  if (mode === 'automatic') {
    r.v2.lastAutoReloadAt = Date.now() - 3000;
    r.card.dispatchEvent({ type: 'focusin', target: r.card, relatedTarget: null }); await r.tick();
  } else {
    await r.refresh(); await r.finish(1, mode === 'late-error' ? 'winner' : 'reject');
  }
  if (mode === 'state') r.card._ontologyState = { _mapV2: { viewMode: 'list' } };
  if (mode === 'empty') { w.gets[0].resolve({ ok: true, ontologyResourceNodes: [] }); await r.tick(); }
  else await w.send(mode === 'late-error' ? 'reject' : 'saved');
  assert.equal(w.gets.length, 1); assert.equal(w.cache.pendingReads.size, 0);
  assert.equal(r.bases.length, 2); assert.equal(r.reads.length, mode === 'automatic' ? 1 : 2);
  assert.equal(r.card._pendingQuotaSample, undefined);
  if (mode === 'late-error') assert.match(r.show(), /winner/);
  else if (mode === 'empty') { assert.doesNotMatch(r.show(), /old/); assert.ok(r.get('resource-timeline-offline')); }
  else assert.equal(r.v2.resourceTimelineGraph, previous);
});

// A second explicit refresh retires the previous timeline reader immediately.
// The post-write GET can finish before the next base graph is even available.
async function waitingTimelineRefresh(t, http, op, first, fallback) {
  const r = await resourceRefreshFixture(t, http), w = await resourceWriteFixture(r);
  await r.finish(0, null);
  if (op === 'delete') { await w.write('save'); await w.send('saved'); }
  assert.equal(r.show().includes('saved'), op === 'delete');
  const prior = r.v2.resourceTimelineGraph;
  await w.write(op);
  if (fallback) await w.send('reject');
  await r.refresh();
  if (first !== 'pending') await r.finish(1, first);
  const displayed = r.card._ontologyGraph;
  const gate = r.hold(); await r.refresh();
  assert.equal(r.bases.length, 3); assert.equal(r.reads.length, 2);
  assert.equal(r.card._ontologyGraph, displayed);
  return { r, w, gate, prior, displayed };
}

for (const http of [false, true]) for (const op of ['save', 'delete']) for (const fallback of [false, true]) {
  for (const first of ['absent', 'pending']) for (const second of ['absent', 'reject']) {
    test(`Timeline consecutive: ${http ? 'HTTP' : 'injected'} ${op} ${fallback ? 'fallback' : 'direct'} ${first} then ${second}`, async t => {
      const { r, w, gate, prior, displayed } = await waitingTimelineRefresh(t, http, op, first, fallback);
      await w.send(op === 'save' ? 'saved' : null);
      const confirmed = r.v2.resourceTimelineGraph;
      const during = r.show();
      gate.resolve(); await r.tick();
      assert.notEqual(r.card._ontologyGraph, displayed); assert.equal(r.reads.length, 3);
      assert.equal(r.reads[2].graph, r.card._ontologyGraph);
      await r.finish(2, second);
      if (first === 'pending') await r.finish(1, 'obsolete');
      assert.notEqual(confirmed, prior); assert.equal(r.v2.resourceTimelineGraph, confirmed);
      for (const text of [during, r.show()]) {
        assert.equal(text.includes('saved'), op === 'save'); assert.equal(text.includes('57%'), op === 'save');
        assert.doesNotMatch(text, /obsolete/);
      }
      assert.equal(r.bases.length, 3); assert.equal(r.reads.length, 3);
      assert.equal(w.gets.length, 1 + Number(op === 'delete') + Number(fallback));
      assert.equal(w.cache.pendingReads.size, 0); assert.equal(r.card._pendingQuotaSample, undefined);
      assert.notEqual(r.v2.graphResourceLoadedFor, r.card._ontologyGraph);
    });
  }
}

for (const action of ['leave', 'dispose', 'invalidate', 'reload', 'new-write', 'first-wins', 'second-wins',
  'fallback', 'base-error']) test(`Timeline consecutive: ${action} during the pending base`, async t => {
  const { r, w, gate, prior } = await waitingTimelineRefresh(t, false, 'save', action === 'first-wins' ? 'winner' : 'absent', false);
  if (action === 'leave') await r.click('view-tab-list');
  if (action === 'dispose') r.dispose();
  if (action === 'invalidate') r.card._invalidateOntologyHumanMap();
  if (action === 'reload') { await r.card._ontologyReload(); await r.tick(); }
  if (action === 'new-write') await w.write('delete');
  if (action === 'fallback') await w.send('reject');
  if (action === 'new-write') { await w.send(null, 1); await w.send('obsolete', 0); }
  else await w.send('saved');
  if (action === 'base-error') gate.reject(new Error('unavailable')); else gate.resolve();
  await r.tick();
  if (r.reads.length === 3) await r.finish(2, action === 'second-wins' ? 'winner' : 'absent');
  assert.equal(w.cache.pendingReads.size, 0); assert.equal(r.card._pendingQuotaSample, undefined);
  assert.equal(w.gets.length, ['new-write', 'fallback'].includes(action) ? 2 : 1);
  assert.equal(r.bases.length, action === 'reload' ? 4 : 3);
  assert.doesNotMatch(r.show(), /obsolete/);
  if (['leave', 'dispose', 'invalidate', 'reload'].includes(action)) {
    assert.equal(r.v2.resourceTimelineGraph, prior); assert.equal(r.reads.length, 2);
  } else if (action === 'new-write') {
    assert.notEqual(r.v2.resourceTimelineGraph, prior); assert.doesNotMatch(r.show(), /saved/);
  } else if (action.endsWith('-wins')) {
    assert.equal(r.reads.length, 3); assert.match(r.show(), /winner/); assert.doesNotMatch(r.show(), /saved/);
  } else {
    assert.equal(r.reads.length, action === 'fallback' ? 3 : 2); assert.match(r.show(), /saved/);
  }
});
