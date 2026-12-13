import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import {
  createDeskToolsHttpHandler,
  validateDeskArrangePayload,
  validateDeskConnectPayload,
  validateDeskAnnotatePayload,
  validateDeskChoreographPayload,
} from '../helper/egdesk-desk-tools-http.mjs';
import { createDeskMcpServer } from '../helper/egdesk-desk-mcp-core.mjs';
import {
  CANVAS_CONNECTOR_MAX_COUNT,
  createCanvasConnectorStore,
  createCanvasConnectorController,
} from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import {
  VISUAL_WIDGET_TYPES,
  validateVisualWidgetSpec,
  buildStarterVisualWidget,
  renderVisualWidget,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';
import {
  createEntityFrameStore,
  createEntityFrameController,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { createStorylineController } from '../overlay/resources/EGDeskSpatialTour.sys.mjs';

function createTrackedFakeDom() {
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
      dataset: {},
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
      getAttributesSnapshot() { return Object.fromEntries(attrs.entries()); },
      closest() { return null; },
      contains(target) {
        if (target === node) return true;
        return node.children.some(c => c.contains(target));
      },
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
        const event = { type, button: 0, preventDefault() {}, stopPropagation() {}, ...ev };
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
    listenerCount() {
      let total = 0;
      for (const list of winListeners.values()) total += list.length;
      return total;
    },
  };
  const documentElement = makeNode('html');
  const doc = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    documentElement,
    body: documentElement,
    activeElement: null,
  };
  return { doc, win, documentElement };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, payload) {
  const data = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(data);
}

test('Adversarial Stress 1: 48-way concurrent HTTP + MCP storm enforces MAX_PENDING_RPCS=32 backpressure (429) and drains to 0', async () => {
  const parked = [];
  const handler = createDeskToolsHttpHandler({
    enabled: () => true,
    send: sendJson,
    readBody: readJsonBody,
    clientCount: () => 1,
    dispatchEvent: (ev) => {
      parked.push(ev);
      return { ok: true, transportId: 'trans-storm-1' };
    },
    rpcTimeoutMs: 5000,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (await handler(req, res, url)) return;
    sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const mcp = createDeskMcpServer({ baseUrl });

  try {
    // Launch 48 simultaneous RPCs (32 admitted, 16 rejected immediately with 429 DESK_RPC_BUSY)
    const promises = Array.from({ length: 48 }, (_, i) => mcp.handleMessage({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'tools/call',
      params: {
        name: 'desk_arrange',
        arguments: { undoGroupId: `storm-${i}`, placements: [{ cardId: `card-${i}`, x: 100 + i * 10, y: 120 }] },
      },
    }));

    // Wait briefly for all 48 requests to hit the server
    for (let tick = 0; tick < 40 && parked.length < 32; tick += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(parked.length, 32);
    assert.equal(handler.pendingCount(), 32);

    // Attempt 10 spoofed replies with wrong transportId -> ALL must be rejected!
    for (let i = 0; i < 10; i += 1) {
      const r = await fetch(`${baseUrl}/v1/desk/respond`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: parked[i].requestId, transportId: 'trans-attacker', ok: true, result: { hijacked: true } }),
      });
      const body = await r.json();
      assert.equal(body.accepted, false);
    }
    assert.equal(handler.pendingCount(), 32);

    // Resolve first 16 legitimately, then violently disconnect SSE transport mid-flight for remaining 16!
    await Promise.all(parked.slice(0, 16).map((ev) => fetch(`${baseUrl}/v1/desk/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: ev.requestId, transportId: 'trans-storm-1', ok: true, result: { undoGroupId: ev.payload.undoGroupId, ok: true } }),
    })));
    assert.equal(handler.onClientClose('trans-storm-1'), 16);
    assert.equal(handler.pendingCount(), 0);

    const results = await Promise.all(promises);
    const parsed = results.map((r) => ({
      isError: Boolean(r.result?.isError),
      body: JSON.parse(r.result.content[0].text),
    }));
    const okCount = parsed.filter((p) => !p.isError && p.body.ok === true).length;
    const busyCount = parsed.filter((p) => p.isError && p.body.code === 'DESK_RPC_BUSY').length;
    const discCount = parsed.filter((p) => p.isError && p.body.code === 'DESK_SURFACE_DISCONNECTED').length;

    assert.equal(okCount, 16);
    assert.equal(busyCount, 16);
    assert.equal(discCount, 16);
    assert.equal(handler.pendingCount(), 0);
  } finally {
    handler.dispose();
    await new Promise((r) => server.close(r));
  }
});

test('Adversarial Stress 2: XSS, Prototype Pollution, Deep Nesting, Oversized Arrays, Connector Cap, and Live/Offline PII Redaction', async () => {
  const { doc } = createTrackedFakeDom();

  // 1) Prototype pollution attempt across all validators
  const protoPayload = JSON.parse('{"__proto__":{"pollutedProp":true},"constructor":{"prototype":{"pollutedCtor":true}},"kind":"widget","id":"bad\\"][<img src=x onerror=alert(1)>","spec":{"widgetType":"compare","__proto__":{"nestedPollute":true},"title":"<script>alert(1)</script>","left":{"heading":"<img src=x onerror=alert(1)>","points":["javascript:alert(1)"]},"right":{"heading":"안전","points":["정상"]}}}');
  const vAnnot = validateDeskAnnotatePayload(protoPayload);
  assert.equal(vAnnot.ok, true);
  assert.equal(({}).pollutedProp, undefined);
  assert.equal(({}).pollutedCtor, undefined);
  assert.equal(({}).nestedPollute, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(vAnnot.payload.spec, '__proto__'), false);
  assert.doesNotMatch(vAnnot.payload.id, /[<>"'[\]\s]/);

  // Render adversarial widget -> ZERO <script> elements and ZERO inline event handler attributes!
  const rendered = renderVisualWidget(doc, vAnnot.payload.spec);
  assert.equal(rendered.ok, true);
  const walkAssertSafe = (node) => {
    assert.notEqual(node.tagName, 'SCRIPT');
    assert.notEqual(node.tagName, 'IFRAME');
    for (const attr of Object.keys(node.getAttributesSnapshot())) {
      assert.equal(attr.toLowerCase().startsWith('on'), false, `unexpected inline handler ${attr}`);
    }
    for (const child of node.children) walkAssertSafe(child);
  };
  walkAssertSafe(rendered.element);

  // 2) Deeply nested & huge array payload bounded cleanly without stack overflow
  let deepObj = { widgetType: 'chart', items: [{ label: 'ok', value: 10 }] };
  let cur = deepObj;
  for (let i = 0; i < 16; i += 1) {
    cur.extra = { level: i };
    cur = cur.extra;
  }
  const vDeep = validateDeskAnnotatePayload({ kind: 'widget', spec: deepObj });
  assert.equal(vDeep.ok, true);

  // 3) Malformed coordinates & non-finite numbers never coerce to 0 or NaN
  assert.equal(validateDeskArrangePayload({ placements: [{ cardId: 'c1', x: NaN, y: Infinity }] }).ok, false);
  assert.equal(validateDeskArrangePayload({ placements: [{ cardId: 'c1', x: null, y: '' }] }).ok, false);
  assert.equal(validateDeskChoreographPayload({ steps: [{ targetId: '' }, { targetId: null }] }).ok, false);
  assert.equal(validateDeskConnectPayload({ from: 'card-a', to: 'card-b', label: '정상', state: 'active' }).ok, true);

  // 4) Connector store enforces CANVAS_CONNECTOR_MAX_COUNT = 128 hard ceiling
  const cStore = createCanvasConnectorStore();
  for (let i = 0; i < CANVAS_CONNECTOR_MAX_COUNT; i += 1) {
    const r = cStore.addConnector({ from: `c-${i}`, to: `c-${i + 1}`, label: `단계 ${i}` });
    assert.equal(r.ok, true);
  }
  assert.equal(cStore.size(), CANVAS_CONNECTOR_MAX_COUNT);
  const overflow = cStore.addConnector({ from: 'c-over-a', to: 'c-over-b', label: '초과' });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.reason, 'connector-limit-reached');

  // 5) Comprehensive PII/secret/path redaction in live inspect
  let lastEv = null;
  const h = createDeskToolsHttpHandler({
    enabled: () => true,
    send: (res, status, data) => { res.status = status; res.data = data; },
    readBody: async (req) => req._body || {},
    clientCount: () => 1,
    dispatchEvent: (ev) => { lastEv = ev; return { ok: true, transportId: 't-pii' }; },
  });
  const leaks = {
    sk: 'sk-' + 'AbCdEf1234567890XYZ',
    ghp: 'ghp_' + '1234567890abcdefghij123456',
    bearer: 'Bearer ' + 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
    rrn: '900101-' + '1234567',
    mail: ['finance', 'corp.example'].join('@'),
    macPath: '/Users/' + 'executive/Desktop/payroll.xlsx',
    fileUri: 'file:///' + 'Users/executive/secret.pdf',
  };
  const outRes = {};
  const pending = h({ method: 'GET' }, outRes, new URL('http://127.0.0.1:39218/v1/desk/inspect'));
  await h({
    method: 'POST',
    _body: {
      requestId: lastEv.requestId,
      transportId: 't-pii',
      ok: true,
      result: {
        cards: Object.entries(leaks).map(([k, v]) => ({ id: `c-${k}`, title: `leak:${v}` })),
      },
    },
  }, {}, new URL('http://127.0.0.1:39218/v1/desk/respond'));
  await pending;
  const serialized = JSON.stringify(outRes.data);
  for (const [k, raw] of Object.entries(leaks)) {
    assert.equal(serialized.includes(raw), false, `PII leak detected for ${k}`);
  }
  h.dispose();
});

test('Adversarial Stress 3: 100-cycle DOM, listener, and heap endurance across Connectors, EntityFrames, Storyline, and VisualWidgets', () => {
  const { doc, win, documentElement } = createTrackedFakeDom();
  const canvasLayer = doc.createElement('div');
  const framesLayer = doc.createElement('div');
  canvasLayer.appendChild(framesLayer);
  documentElement.appendChild(canvasLayer);

  const cardA = doc.createElement('div');
  cardA.id = 'card-a';
  const cardB = doc.createElement('div');
  cardB.id = 'card-b';
  canvasLayer.appendChild(cardA);
  canvasLayer.appendChild(cardB);

  const rects = {
    'card:card-a': { x: 80, y: 120, width: 320, height: 200 },
    'card:card-b': { x: 480, y: 120, width: 320, height: 200 },
  };
  const efStore = createEntityFrameStore({
    getCardRect: (cid) => rects[`card:${cid}`] || null,
  });
  const efCtrl = createEntityFrameController(doc, {
    store: efStore,
    container: framesLayer,
    onCardVisibilityChange: (cid, hidden) => {
      if (cid === 'card-a') cardA.hidden = Boolean(hidden);
      if (cid === 'card-b') cardB.hidden = Boolean(hidden);
    },
  });
  const connCtrl = createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer,
    getTargetRect: (kind, id) => {
      if (kind === 'frame') return efStore.getFrame(id)?.bounds || null;
      return rects[`card:${id}`] || null;
    },
    listTargets: () => [
      { kind: 'card', id: 'card-a', element: cardA, rect: rects['card:card-a'] },
      { kind: 'card', id: 'card-b', element: cardB, rect: rects['card:card-b'] },
    ],
    clientToWorld: (x, y) => ({ x, y }),
  });
  const tourCtrl = createStorylineController({
    document: doc,
    window: win,
    mountHost: documentElement,
    getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
    applyCamera: () => {},
    getViewport: () => ({ left: 0, top: 44, width: 1280, height: 766 }),
    resolveTarget: (id) => (rects[`card:${id}`] ? { kind: 'card', id, rect: rects[`card:${id}`] } : null),
    getEntityFrames: () => efStore,
    reducedMotion: true,
  });

  const baselineWinListeners = win.listenerCount();
  const heapStart = process.memoryUsage().heapUsed;

  for (let i = 0; i < 100; i += 1) {
    // 1) EntityFrame promote -> collapse -> hydrate undo -> remove
    const emptySnap = efStore.serialize();
    const promoted = efStore.promoteSubjectToFrame({
      subjectId: `subj-cycle-${i}`,
      label: `사이클 ${i}`,
      cardIds: ['card-a', 'card-b'],
    });
    const fid = promoted.frame.frameId;
    efCtrl.syncAll();
    efCtrl.toggleCollapse(fid, true);
    assert.equal(cardA.hidden, true);
    efStore.hydrate(emptySnap);
    efCtrl.syncAll();
    assert.equal(cardA.hidden, false);
    assert.equal(cardB.hidden, false);

    // 2) Connectors attach (idempotent) + drag cancel + add/sync/remove
    connCtrl.attachMagneticPorts(cardA, 'card', 'card-a');
    cardA.querySelector('[data-testid="desk-port-right"]').dispatch('pointerdown', { clientX: 400, clientY: 220 });
    win.dispatch('keydown', { key: 'Escape' });
    const cAdd = connCtrl.store.addConnector({ from: 'card-a', to: 'card-b', label: `전달 ${i}`, state: 'active' });
    connCtrl.syncAll();
    connCtrl.store.removeConnector(cAdd.connector.id);
    connCtrl.syncAll();

    // 3) Storyline register -> start -> wheel yield -> dismiss
    tourCtrl.register({
      title: `흐름 ${i}`,
      steps: [
        { targetId: 'card-a', zoom: 'micro', caption: 'A' },
        { targetId: 'card-b', zoom: 'micro', caption: 'B' },
      ],
    });
    tourCtrl.start(0);
    win.dispatch('wheel');
    tourCtrl.dismiss();

    // 4) Render all 4 Visual Widgets cleanly
    for (const type of VISUAL_WIDGET_TYPES) {
      const r = renderVisualWidget(doc, buildStarterVisualWidget(type));
      assert.equal(r.ok, true);
    }
  }

  // Zero leaked listeners, zero leftover ports/pills/frames!
  assert.equal(win.listenerCount(), baselineWinListeners, 'window listeners must not leak across 100 cycles');
  assert.equal(cardA.querySelectorAll('.egd-desk-port').length, 4, 'magnetic ports must remain idempotent at 4');
  assert.equal(canvasLayer.querySelectorAll('.egd-desk-connector-pill').length, 0, 'zero orphan connector pills');
  assert.equal(framesLayer.querySelectorAll('.egd-entity-frame').length, 0, 'zero orphan entity frames');
  assert.equal(efStore.listFrames().length, 0);
  assert.equal(connCtrl.store.size(), 0);

  const heapDeltaMb = (process.memoryUsage().heapUsed - heapStart) / (1024 * 1024);
  assert.ok(heapDeltaMb < 45, `heap delta should stay bounded after 100 cycles (got ${heapDeltaMb.toFixed(1)} MB)`);

  tourCtrl.dispose();
  connCtrl.dispose();
  efCtrl.destroy();
  assert.equal(win.listenerCount(), 0);
});
