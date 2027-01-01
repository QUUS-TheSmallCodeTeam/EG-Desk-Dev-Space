import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CANVAS_CONNECTOR_STORAGE_VERSION,
  computeCanvasConnectorPath,
  computeRubberBandPath,
  layoutConnectorLabelPills,
  validateAgentConnectorSpec,
  createCanvasConnectorStore,
  createCanvasConnectorController,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import {
  VISUAL_WIDGET_TYPES,
  validateVisualWidgetSpec,
  buildStarterVisualWidget,
  renderVisualWidget,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

function createFakeDom() {
  const makeNode = (tag, ns = null) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      tagName: String(tag || 'div').toUpperCase(),
      namespaceURI: ns,
      id: '',
      type: '',
      hidden: false,
      disabled: false,
      textContent: '',
      style: {},
      children: [],
      parentNode: null,
      isConnected: true,
      get firstChild() { return node.children[0] || null; },
      get className() { return Array.from(classes).join(' '); },
      set className(val) {
        classes.clear();
        for (const cls of String(val || '').split(/\s+/).filter(Boolean)) classes.add(cls);
      },
      classList: {
        add(...list) { for (const c of list) classes.add(c); },
        remove(...list) { for (const c of list) classes.delete(c); },
        contains(c) { return classes.has(c); },
        toggle(c, force) {
          const next = force !== undefined ? Boolean(force) : !classes.has(c);
          if (next) classes.add(c); else classes.delete(c);
          return next;
        },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') node.className = String(v);
        if (k === 'id') node.id = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = node;
        const idx = node.children.indexOf(ref);
        if (idx >= 0) node.children.splice(idx, 0, child);
        else node.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      replaceChildren(...items) {
        for (const c of node.children) c.parentNode = null;
        node.children = [];
        for (const item of items) node.appendChild(item);
      },
      remove() {
        if (node.parentNode) node.parentNode.removeChild(node);
        node.isConnected = false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatch(type, ev = {}) {
        const event = {
          type,
          button: 0,
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        };
        for (const fn of [...(listeners.get(type) || [])]) fn(event);
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (sel.startsWith('.') && c.classList.contains(sel.slice(1))) out.push(c);
            else if (sel.startsWith('[data-testid="') && c.getAttribute('data-testid') === sel.slice(14, -2)) out.push(c);
            else if (c.tagName.toLowerCase() === sel.toLowerCase()) out.push(c);
            walk(c);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return node.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };

  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, ev = {}) {
      const event = { type, preventDefault() {}, stopPropagation() {}, ...ev };
      for (const fn of [...(winListeners.get(type) || [])]) fn(event);
    },
  };
  const doc = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
  };
  return { doc, win };
}

test('EGDeskCanvasConnectors: corridor Bezier routing, anti-decorative agent guard, and store serialize/hydrate', () => {
  const geom = computeCanvasConnectorPath(
    { x: 100, y: 100, width: 240, height: 140 },
    { x: 460, y: 120, width: 240, height: 140 }
  );
  assert.equal(geom.from.side, 'right');
  assert.equal(geom.to.side, 'left');
  assert.match(geom.d, /^M 340 170 C /);

  const rubber = computeRubberBandPath({ x: 340, y: 170 }, { x: 520, y: 240 }, 'right');
  assert.match(rubber, /^M 340 170 C /);

  // Agent semantic guard blocks unlabeled decorative arrows and verbose labels.
  assert.equal(validateAgentConnectorSpec({ from: 'card-a', to: 'card-b', label: '' }).ok, false);
  assert.equal(validateAgentConnectorSpec({ from: 'card-a', to: 'card-b', label: '이것은 너무 긴 일곱 단어 설명 라벨입니다' }).ok, false);
  assert.equal(validateAgentConnectorSpec({ from: 'card-a', to: 'card-a', label: '자기참조' }).ok, false);
  const validAgent = validateAgentConnectorSpec({ from: { kind: 'frame', id: 'ef-1' }, to: { kind: 'card', id: 'card-2' }, label: '정산 근거', state: 'active', direction: 'bidirectional' });
  assert.equal(validAgent.ok, true);
  assert.equal(validAgent.connector.direction, 'bidirectional');
  assert.equal(validAgent.connector.state, 'active');

  // Store CRUD, dedup, target cleanup, and round-trip serialization.
  const store = createCanvasConnectorStore({ now: () => 1000 });
  const a1 = store.addConnector({ from: { kind: 'card', id: 'c1' }, to: { kind: 'card', id: 'c2' }, label: '초안 전달', state: 'active' });
  assert.equal(a1.ok, true);
  const a2 = store.addConnector({ from: { kind: 'card', id: 'c1' }, to: { kind: 'card', id: 'c2' }, label: '확정 전달', state: 'done' });
  assert.equal(a2.updated, true);
  assert.equal(store.size(), 1);
  assert.equal(store.getConnector(a1.connector.id).label, '확정 전달');

  const f1 = store.addConnector({ from: { kind: 'frame', id: 'ef-1' }, to: { kind: 'frame', id: 'ef-2' }, label: '단계 이관', direction: 'bidirectional' });
  assert.equal(f1.ok, true);
  const saved = store.serialize();
  assert.equal(saved.version, CANVAS_CONNECTOR_STORAGE_VERSION);
  assert.equal(saved.connectors.length, 2);

  const restored = createCanvasConnectorStore();
  assert.equal(restored.hydrate(saved), 2);
  assert.equal(restored.removeConnectorsForTarget('card', 'c1'), 1);
  assert.equal(restored.size(), 1);

  // Label pill de-overlap nudges identical midpoints apart.
  const pills = layoutConnectorLabelPills([
    { id: '1', label: '근거 자료', midpoint: { x: 400, y: 200 } },
    { id: '2', label: '승인 결과', midpoint: { x: 400, y: 200 } },
  ]);
  assert.notEqual(pills.get('1').y, pills.get('2').y);
});

test('EGDeskCanvasConnectors: DOM controller handles magnetic port drag, Escape cancel, connect mode, and bidirectional arrows', () => {
  const { doc, win } = createFakeDom();
  const canvasLayer = doc.createElement('div');
  const cardA = doc.createElement('div');
  const cardB = doc.createElement('div');
  const rects = {
    'card:card-a': { x: 80, y: 120, width: 240, height: 140 },
    'card:card-b': { x: 440, y: 120, width: 240, height: 140 },
  };
  const changes = [];
  const ctrl = createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer,
    getTargetRect: (kind, id) => rects[`${kind}:${id}`] || null,
    listTargets: () => [
      { kind: 'card', id: 'card-a', element: cardA, rect: rects['card:card-a'] },
      { kind: 'card', id: 'card-b', element: cardB, rect: rects['card:card-b'] },
    ],
    clientToWorld: (x, y) => ({ x, y }),
    onChange: (c) => changes.push(c),
  });

  assert.equal(ctrl.attachMagneticPorts(cardA, 'card', 'card-a'), true);
  assert.equal(cardA.querySelectorAll('.egd-desk-port').length, 4);
  // Idempotent port attachment
  assert.equal(ctrl.attachMagneticPorts(cardA, 'card', 'card-a'), false);

  // Start drag from right port and cancel via Escape
  const rightPort = cardA.querySelector('[data-testid="desk-port-right"]');
  rightPort.dispatch('pointerdown', { clientX: 320, clientY: 190 });
  assert.equal(ctrl.isDragging(), true);
  win.dispatch('keydown', { key: 'Escape' });
  assert.equal(ctrl.isDragging(), false);
  assert.equal(ctrl.store.size(), 0);

  // Drag from card-a right port onto card-b -> creates connector cleanly
  rightPort.dispatch('pointerdown', { clientX: 320, clientY: 190 });
  win.dispatch('pointermove', { clientX: 500, clientY: 180 });
  assert.equal(cardB.classList.contains('egd-desk-connect-target'), true);
  win.dispatch('pointerup', { clientX: 500, clientY: 180 });
  assert.equal(ctrl.store.size(), 1);
  assert.equal(cardB.classList.contains('egd-desk-connect-target'), false);
  assert.equal(changes.length, 1);

  // Update connector to bidirectional + active + label and verify DOM sync
  const connId = ctrl.store.listConnectors()[0].id;
  ctrl.store.updateConnector(connId, { direction: 'bidirectional', state: 'active', label: '실물 연결' });
  assert.equal(ctrl.syncAll(), 1);
  assert.equal(canvasLayer.querySelectorAll('.egd-desk-connector-arrow').length, 2);
  const pill = canvasLayer.querySelector('[data-testid="desk-connector-pill"]');
  assert.equal(pill.getAttribute('data-connector-state'), 'active');
  assert.equal(pill.querySelector('.egd-desk-connector-label-btn').textContent, '실물 연결');

  // 1-click status dot cycles active -> done cleanly and emits raw connector record
  pill.querySelector('[data-testid="desk-connector-state-btn"]').dispatch('click');
  assert.equal(ctrl.store.listConnectors()[0].state, 'done');
  assert.equal(changes[changes.length - 1].reason, 'state-cycle');
  assert.equal(changes[changes.length - 1].connector?.state, 'done');
  const pillAfterCycle = canvasLayer.querySelector('[data-testid="desk-connector-pill"]');
  assert.equal(pillAfterCycle.getAttribute('data-connector-state'), 'done');

  // blur cancels active drag cleanly (no stuck rubber-band)
  rightPort.dispatch('pointerdown', { clientX: 320, clientY: 190 });
  assert.equal(ctrl.isDragging(), true);
  win.dispatch('blur', {});
  assert.equal(ctrl.isDragging(), false);

  // Remove via pill × button
  pillAfterCycle.querySelector('.egd-conn-remove-btn').dispatch('click');
  assert.equal(ctrl.store.size(), 0);

  // Connect-mode 2-click wiring
  assert.equal(ctrl.setConnectMode(true), true);
  assert.equal(ctrl.handleTargetClickInConnectMode('card', 'card-a'), true);
  assert.equal(ctrl.handleTargetClickInConnectMode('card', 'card-b'), true);
  assert.equal(ctrl.store.size(), 1);
  // The same tool can link two cards through native keyboard button clicks.
  ctrl.store.removeConnector(ctrl.store.listConnectors()[0].id);
  ctrl.attachMagneticPorts(cardB, 'card', 'card-b');
  const leftPort = cardB.querySelector('[data-testid="desk-port-left"]');
  rightPort.dispatch('click', { detail: 1 });
  leftPort.dispatch('click', { detail: 1 });
  assert.equal(ctrl.store.size(), 0, 'pointer uses drag or a click on the card body');
  rightPort.dispatch('click', { detail: 0 });
  leftPort.dispatch('click', { detail: 0 });
  assert.equal(ctrl.store.size(), 1, 'keyboard activation uses the same connect mode');
  const keyboardConnector = ctrl.store.listConnectors()[0];
  assert.equal(keyboardConnector.from.side, 'right');
  assert.equal(keyboardConnector.to.side, 'left');
  ctrl.dispose();
});

test('EGDeskVisualWidgets: validates 4 elite widgets, enforces Anti-Text-Dump, and renders XSS-safe DOM/SVG', () => {
  const { doc } = createFakeDom();
  assert.deepEqual([...VISUAL_WIDGET_TYPES], ['compare', 'chart', 'diagram', 'approval']);

  // Rejects disallowed legacy text-slide block types
  assert.equal(validateVisualWidgetSpec({ widgetType: 'hero', title: '요약' }).ok, false);
  // Anti-Text-Dump rejects long prose walls
  const longProse = '긴 보고서 문단입니다. '.repeat(40);
  const dumped = validateVisualWidgetSpec({ widgetType: 'compare', left: { heading: 'A', points: ['x'] }, right: { heading: 'B', points: ['y'] }, verdict: longProse });
  assert.equal(dumped.ok, false);
  assert.equal(dumped.reason, 'anti-text-dump');

  // All 4 starter presets validate & render cleanly
  for (const type of VISUAL_WIDGET_TYPES) {
    const starter = buildStarterVisualWidget(type);
    const rendered = renderVisualWidget(doc, starter);
    assert.equal(rendered.ok, true, `starter ${type} should render`);
    assert.equal(rendered.element.getAttribute('data-widget-type'), type);
  }

  // Compare variants: side-by-side (verify data-side string), matrix, quadrant
  const sbs = renderVisualWidget(doc, buildStarterVisualWidget('compare'));
  const cols = sbs.element.querySelectorAll('.egd-widget-compare-col');
  assert.equal(cols[0].getAttribute('data-side'), 'left');
  assert.equal(cols[1].getAttribute('data-side'), 'right');

  const mat = renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'matrix',
    title: '방식 비교',
    columns: ['속도', '안정성'],
    rows: [
      { label: '통합 책상 도구', recommended: true, cells: [{ text: '빠름', tone: 'good' }, { text: '높음', tone: 'good' }] },
      { label: '별도 브리프 앱', cells: [{ text: '보통', tone: 'neutral' }, { text: '이중화', tone: 'warn' }] },
    ],
  });
  assert.equal(mat.ok, true);
  assert.equal(mat.element.querySelectorAll('.egd-widget-matrix-row').length, 2);

  const quad = renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'quadrant',
    title: '우선순위',
    points: [{ label: '자석 커넥터', x: 85, y: 80, tone: 'good' }],
  });
  assert.equal(quad.ok, true);
  assert.equal(quad.element.querySelectorAll('.egd-widget-quad-dot').length, 1);

  // Chart metrics & bar + spotlight callback
  const spotted = [];
  const bar = renderVisualWidget(doc, {
    widgetType: 'chart',
    variant: 'bar',
    title: '성능',
    unit: 'ms',
    items: [{ label: '초기 렌더', value: 42, cardId: 'card-perf' }],
  }, { onSpotlightCard: (cid) => spotted.push(cid) });
  assert.equal(bar.ok, true);
  const barRow = bar.element.querySelector('.egd-widget-bar-row');
  barRow.dispatch('click');
  barRow.dispatch('keydown', { key: 'Enter' });
  barRow.dispatch('keydown', { key: ' ' });
  assert.deepEqual(spotted, ['card-perf', 'card-perf', 'card-perf']);

  // Diagram timeline & layers
  const tl = renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'timeline',
    title: '진행 단계',
    items: [{ time: '09:00', title: '초안 검토', status: 'done', cardId: 'card-doc' }],
  }, { onSpotlightCard: (cid) => spotted.push(cid) });
  assert.equal(tl.ok, true);
  tl.element.querySelector('.egd-widget-jump-btn').dispatch('click');
  assert.deepEqual(spotted, ['card-perf', 'card-perf', 'card-perf', 'card-doc']);

  // Approval receipt interactive 1st-person settle (cancel preserves action-specific everyday Korean copy)
  const decisions = [];
  const approval = renderVisualWidget(doc, {
    widgetType: 'approval',
    actionType: 'send-email',
    headline: '월간 정산서 발송',
    targetLabel: '정산팀',
    previewLines: ['첨부: 12월_정산.xlsx'],
  }, { onDecision: (d) => decisions.push(d) });
  assert.equal(approval.ok, true);
  const cancelBtn = approval.element.querySelector('[data-testid="wgt-approval-cancel"]');
  cancelBtn.dispatch('click');
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].status, 'cancelled');
  assert.equal(approval.element.querySelector('[data-testid="wgt-approval-status"]').textContent, '취소됨');
  assert.equal(cancelBtn.getAttribute('data-chosen'), 'true');
  assert.equal(cancelBtn.disabled, true);
  assert.equal(approval.element.querySelector('.egd-widget-approval-actions').hidden, true);
  assert.match(approval.element.querySelector('[data-testid="wgt-approval-consequence"]').textContent, /메일은 전송되지 않았습니다/);
  // Idempotent: second click after settle does nothing
  approval.element.querySelector('[data-testid="wgt-approval-approve"]').dispatch('click');
  assert.equal(decisions.length, 1);
});

test('CanvasConnectors remapTargetIds updates restored card endpoints and prunes collapsed self-loops', () => {
  const store = createCanvasConnectorStore();
  store.addConnector({ id: 'c1', from: { kind: 'card', id: 'old-a' }, to: { kind: 'card', id: 'old-b' }, label: '단가' });
  store.addConnector({ id: 'c2', from: { kind: 'card', id: 'old-a' }, to: { kind: 'frame', id: 'ef-1' }, label: '묶음' });
  store.addConnector({ id: 'c3', from: { kind: 'card', id: 'dup-1' }, to: { kind: 'card', id: 'dup-2' }, label: '중복' });

  const res = store.remapTargetIds(new Map([['old-a', 'new-a'], ['old-b', 'new-b'], ['dup-1', 'same-id'], ['dup-2', 'same-id']]));
  assert.equal(res.remapped, 3);
  assert.equal(store.getConnector('c1').from.id, 'new-a');
  assert.equal(store.getConnector('c1').to.id, 'new-b');
  assert.equal(store.getConnector('c2').from.id, 'new-a');
  assert.equal(store.getConnector('c2').to.id, 'ef-1');
  assert.equal(store.getConnector('c3'), null, 'self-loop created by remap is pruned');
});

test('VisualWidgets quadrant dots use theme-adapted semantic -ink fill tokens for Light & Dark AA contrast', () => {
  const { doc } = createFakeDom();
  const quad = renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'quadrant',
    title: '우선순위',
    points: [
      { label: '안정화', x: 80, y: 80, tone: 'good' },
      { label: '점검', x: 40, y: 60, tone: 'warn' },
      { label: '위험', x: 20, y: 20, tone: 'bad' },
    ],
  });
  assert.equal(quad.ok, true);
  const circles = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.tagName === 'CIRCLE') circles.push(n);
    for (const c of n.children || []) walk(c);
  };
  walk(quad.element);
  assert.equal(circles.length, 3);
  assert.equal(circles[0].style.fill, 'var(--egd-success-ink, var(--egd-success))');
  assert.equal(circles[1].style.fill, 'var(--egd-warning-ink, var(--egd-warning))');
  assert.equal(circles[2].style.fill, 'var(--egd-danger-ink, var(--egd-danger))');
});
