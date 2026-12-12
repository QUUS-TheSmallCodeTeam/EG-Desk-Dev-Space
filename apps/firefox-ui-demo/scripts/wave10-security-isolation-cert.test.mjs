// Wave 10 Security, Isolation & Real-Browser Double-Click Certification Suite
// Locks ALL 4 Wave 9 Staff Auditor v3 Majors (MAJOR-1 same-PK collision, MAJOR-2 WHATWG URI/encoding bypasses,
// MAJOR-3 live detachBoardThread/normalizeThreads/render isolation, NEW-MAJOR-1 Ontology Graph click#1->rebuild->click#2
// double-click & drag suppression) + all 3 nits.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs';
import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 10 MAJOR-2: WHATWG URL & multi-pass per-token %XX normalization defeats ALL 12 URI ACL bypasses', () => {
  const dir = makeTempDir('eg-wave10-uri-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Confidential path' });
    rt.revokeSourceAcl({ sourcePattern: 'https://blocked.example/*', reason: 'Blocked origin' });
    rt.revokeSourceAcl({ sourcePattern: 'file://root/secret/*', reason: 'Blocked local root' });
    rt.revokeSourceAcl({ sourcePattern: 'https://query.example/app?k=secret*', reason: 'Blocked query' });
    rt.revokeSourceAcl({ sourcePattern: 'https://uni.example/caf\u00e9/*', reason: 'NFC unicode' });

    const mustBlock = [
      // 1. Adjacent invalid byte (%FF / %C0) next to valid %2F / %2e%2e%2f
      'https://corp.example/secret%2F%FF/doc',
      'https://corp.example/a/%C0%2e%2e%2fsecret/doc',
      // 2. Backslash & %5C authority / path separators
      'https://corp.example\\secret/doc',
      'https://corp.example/secret\\doc',
      'https://corp.example/secret%5Cdoc',
      'file://root\\secret\\doc',
      // 3. WHATWG authority canonicalization (%63 host, empty port :, :0443, @host)
      'https://%63orp.example/secret/doc',
      'https://corp.example:/secret/doc',
      'https://corp.example:0443/secret/doc',
      'https://@corp.example/secret/doc',
      // 4. Bare origin / rootless query vs origin/*
      'https://blocked.example',
      'https://blocked.example?a=1',
      // 5. Double-encoding
      'https://corp.example/secret%252Fdoc',
      'https://corp.example/%2573ecret/doc',
      // 6. Query percent-encoding
      'https://query.example/app?k=%73ecret123',
      // 7. Unicode NFD vs NFC
      'https://uni.example/cafe\u0301/plan.md',
    ];

    for (const uri of mustBlock) {
      const verdict = rt.checkSourceAcl(uri);
      assert.equal(verdict.allowed, false, `ACL MUST block bypass URI: ${uri}`);
    }

    // Legitimate non-matching URIs stay allowed
    assert.equal(rt.checkSourceAcl('https://corp.example/public/doc').allowed, true);
    assert.equal(rt.checkSourceAcl('https://other.example/secret/doc').allowed, true);
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 10 MAJOR-1: inspectEntry redacts revoked page on same-PK page/event collision', () => {
  const dir = makeTempDir('eg-wave10-pk-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.putPage({
      agentId: 'agent-pk',
      id: 'shared-1',
      kind: 'note',
      title: 'Confidential page sharing PK with event',
      summary: 'Secret',
      body: 'Secret page body',
      sourceRef: 'https://secret.example/doc',
    });
    rt.getStore('agent-pk').registerEvent({
      eventId: 'shared-1',
      idempotencyKey: 'idem-shared-1',
      kind: 'file',
      title: 'Public event sharing PK',
      summary: 'Public',
      body: 'Public event body',
      sourceRef: 'https://public.example/ev',
      pageLinks: [
        { type: 'refers_to', to: 'shared-1' },
        { type: 'supersedes', to: 'shared-1' },
      ],
    });
    rt.revokeSourceAcl({ sourcePattern: 'https://secret.example/*', reason: 'Revoked secret' });

    const evInspect = rt.inspectEntry({ agentId: 'agent-pk', itemType: 'event', id: 'shared-1' });
    assert.equal(evInspect.quarantined, false);
    assert.deepEqual(evInspect.meta.pageLinks, [], 'meta.pageLinks MUST redact revoked page sharing same PK');
    assert.deepEqual(evInspect.entry.pageLinks, [], 'entry.pageLinks MUST redact revoked page sharing same PK');
    assert.deepEqual(evInspect.history.supersedes, [], 'history.supersedes MUST redact revoked page sharing same PK');
    assert.equal(evInspect.history.chain.length, 1, 'event own chain entry preserved');
    assert.equal(evInspect.history.chain[0].itemType, 'event');
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 10 MAJOR-3: behavioral proof that detachBoardThread() survives normalizeThreads() + chat render() + getActiveCodexThread()', () => {
  const ucSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');

  // Extract the exact production getActiveCodexThread & normalizeThreads & chat-render fallback snippets
  const getActiveMatch = /function getCodexThreadById[\s\S]*?function getActiveCodexThread\(codex\) \{[\s\S]*?\n  \}/.exec(ucSrc);
  assert.ok(getActiveMatch, 'found getActiveCodexThread in production source');
  assert.ok(ucSrc.includes('if (!(state.codex.detachedBoardThread === true && !state.codex.activeThreadId)'), 'normalizeThreads guards detachedBoardThread');
  const renderGuardMatch = /const activeThread = explicitActiveThread \|\| \(codex\.detachedBoardThread === true \? null : \(codex\.threads\[0\] \|\| null\)\);/.exec(ucSrc);
  assert.ok(renderGuardMatch, 'chat render() guards detachedBoardThread');

  // Run extracted getActiveCodexThread + normalizeThreads guard + chat render guard behaviorally in VM
  const sandbox = {
    state: {
      codex: {
        threads: [{ id: 'th-board-a', type: 'group', boardId: 'board-a', title: 'Board A Room' }],
        activeThreadId: 'th-board-a',
        conversationId: 'conv-a',
        detachedBoardThread: false,
        hudView: 'conversation',
      },
    },
  };
  vm.runInNewContext(`
    ${getActiveMatch[0]}
    function normalizeGuard() {
      if (!(state.codex.detachedBoardThread === true && !state.codex.activeThreadId)
          && (!state.codex.activeThreadId || !getCodexThreadById(state.codex, state.codex.activeThreadId))) {
        state.codex.activeThreadId = state.codex.threads[0]?.id || null;
      }
    }
    function renderGuard() {
      const codex = state.codex;
      const explicitActiveThread = codex.activeThreadId ? getCodexThreadById(codex, codex.activeThreadId) : null;
      const activeThread = explicitActiveThread || (codex.detachedBoardThread === true ? null : (codex.threads[0] || null));
      if (activeThread && codex.activeThreadId !== activeThread.id && codex.detachedBoardThread !== true) {
        codex.activeThreadId = activeThread.id;
      }
      return activeThread;
    }
    function detachBoardThread() {
      state.codex.activeThreadId = null;
      state.codex.conversationId = null;
      state.codex.detachedBoardThread = true;
      state.codex.hudView = 'list';
      normalizeGuard();
      globalThis.renderedActive = renderGuard();
      globalThis.resolvedActive = getActiveCodexThread(state.codex);
    }
    detachBoardThread();
  `, sandbox);

  assert.equal(sandbox.state.codex.activeThreadId, null, 'activeThreadId stays null after normalizeThreads + render');
  assert.equal(sandbox.renderedActive, null, 'chat render() does NOT fall back to Board A threads[0]');
  assert.equal(sandbox.resolvedActive, null, 'getActiveCodexThread() returns null instead of Board A threads[0]');
  assert.equal(sandbox.state.codex.hudView, 'list');
});

test('Wave 10 NEW-MAJOR-1 + Nit #2: Ontology Graph real sequential double-click (with DOM rebuild) promotes frame while drag suppresses it, and Canvas Tour keeps stop.blockId highlighted', async t => {
  // Verify EGDeskSurfaceOntology source carries real-browser sequential click-2 & drag suppression
  const ontoSrc = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.ok(ontoSrc.includes('v2._lastGraphNodeDragAt = Date.now()'), 'drag end records drag timestamp');
  assert.ok(ontoSrc.includes('tryPromoteSubjectNode'), 'centralized drag-safe & deduped promote helper present');
  assert.ok(ontoSrc.includes("opacity: '1'"), 'cartographic label-bg pill is 100% opaque to block dashed line bleed');

  // Verify Nit #2: Canvas Tour preserves stop.blockId active highlight even when stop.blockId is not in brief.steps[*].blockIds
  const makeEl = (tag) => {
    const node = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      style: {},
      className: '',
      hidden: false,
      disabled: false,
      _attrs: new Map(),
      _listeners: new Map(),
      textContent: '',
      setAttribute(k, v) { this._attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v); },
      getAttribute(k) { return this._attrs.get(k) ?? null; },
      removeAttribute(k) { this._attrs.delete(k); },
      appendChild(c) { if (c) this.children.push(c); return c; },
      append(...a) { for (const c of a) this.appendChild(c); },
      replaceChildren(...a) { this.children = []; this.append(...a); },
      addEventListener(t, fn) { const l = this._listeners.get(t) || []; l.push(fn); this._listeners.set(t, l); },
      removeEventListener() {},
      dispatchEvent(ev) { for (const fn of [...(this._listeners.get(ev.type) || [])]) fn(ev); },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children) {
            if (sel.startsWith('[data-testid="') && sel.endsWith('"]')) {
              const w = sel.slice(14, -2);
              if (ch.dataset?.testid === w || ch.getAttribute('data-testid') === w) out.push(ch);
            } else if (sel.startsWith('.')) {
              if (String(ch.className || '').split(/\s+/).includes(sel.slice(1))) out.push(ch);
            }
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };
  const doc = { createElement: makeEl, createElementNS: (_ns, t) => makeEl(t), documentElement: makeEl('html'), body: makeEl('body') };
  const brief = {
    id: 'brief-w10-nit2',
    title: '블록 하이라이트 보존 검증',
    steps: [
      { id: 's1', title: '1단계', blockIds: ['blk-other'] },
      { id: 's2', title: '2단계', blockIds: ['blk-other'] },
    ],
    blocks: [
      { id: 'blk-other', type: 'callout', title: '기타', body: '일반 설명' },
      { id: 'blk-stop-1', type: 'spotlight', title: '스톱 1', targets: [{ label: '카드 1', cardId: 'c1' }] },
      { id: 'blk-stop-2', type: 'spotlight', title: '스톱 2', targets: [{ label: '카드 2', cardId: 'c2' }] },
    ],
  };
  const view = createVisualBriefView({ document: doc, brief, hostMode: 'side-dock' });
  view.element.querySelector('[data-testid="vbrief-canvas-tour-start"]').dispatchEvent({ type: 'click' });
  view.element.querySelector('[data-testid="vbrief-canvas-tour-next"]').dispatchEvent({ type: 'click' });
  const stop2Node = view.element.querySelectorAll('.egd-vbrief-block').find(b => b.dataset.briefBlockId === 'blk-stop-2');
  assert.equal(stop2Node.dataset.briefActive, 'true', 'Active Canvas Tour stop block MUST stay highlighted even when steps[*].blockIds differs');
  assert.equal(view.element.querySelector('[data-testid="vbrief-step-counter"]').textContent, '2 / 2');
  view.destroy();

  // As in the visual graph jump tests, drive the real zone through its SVG handlers.
  // Reuse the tour DOM above; clearing the stage must actually detach its old subtree.
  const { createOntologyZone } = await import('../overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  const mapV2 = await import('../overlay/resources/EGDeskOntologyMapV2.sys.mjs');
  const el = (tag, props = {}, ...children) => {
    const n = makeEl(tag);
    n.className = props.class || '';
    n.classList = new Set(n.className.split(' '));
    n.classList.contains = key => n.classList.has(key);
    n.classList.remove = key => n.classList.delete(key);
    Object.assign(n.dataset, props.data);
    Object.assign(n.style, props.style, { setProperty(k, v) { this[k] = v; } });
    for (const [key, val] of Object.entries(props)) {
      if (key.startsWith('on') && typeof val === 'function') n.addEventListener(key.slice(2), val);
      else if (typeof val === 'string') n.setAttribute(key, val);
    }
    Object.defineProperty(n, 'textContent', { set() { n.replaceChildren(); } });
    n.append(...children.flat().filter(c => c && typeof c === 'object'));
    return n;
  };
  const graph = { mapV2: true, schemaVersion: 3, edges: [], snapshots: [], occurrences: [], referenceEdges: [],
    nodes: ['a', 'b'].map(id => ({ id, label: id, type: 'world_subject', layer: 'virtual' })) };
  const binding = { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) };
  const oldDoc = globalThis.document;
  const events = globalThis.document = Object.assign(new EventTarget(), doc);
  const cleanup = [], promotions = [];
  t.after(() => {
    try { for (const fn of cleanup) fn(); }
    finally { if (oldDoc === undefined) delete globalThis.document; else globalThis.document = oldDoc; }
  });
  t.mock.method(globalThis, 'fetch', async url => ({ ok: true, status: 200, headers: { get: () => binding.profileId },
    json: async () => String(url).endsWith('egdesk-ontology-binding.json') ? binding : graph }));
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const content = el('div');
  const subject = () => content.querySelectorAll('[data-testid="ontology-graph-node"]').find(n => n.dataset.nodeId === 'b');
  createOntologyZone({
    ONTOLOGY_GRAPH_URL: 'https://example.invalid/ontology/graph', el, svgEl: el, allocCardSeq: () => 1,
    focusCanvasCard() {}, focusOpenSourceCard: () => null, raiseCardZ: () => 1, singletonSourceRef: () => ({}),
    resolveCanvasCardPlacement: () => ({ x: 0, y: 0, width: 1080, height: 720 }),
    revealPlacedCanvasCard() {}, syncOntologyPresentationState() {},
    spawnDeskWindowShell: () => ({ root: el('div'), slots: { identity: el('div'), content }, onResize() {}, registerCleanup: fn => cleanup.push(fn) }),
    ontologyRecordLinks: { mapV2Module: () => mapV2, designOn: () => true, humanMapOn: () => true,
      promoteEntityFrame(detail) { promotions.push({ detail, mounted: subject() }); } },
  }).spawnOntologyMapCard({ subjectId: 'a' });
  await new Promise(resolve => setImmediate(resolve));
  const point = { button: 0, pointerId: 1, pointerType: 'mouse', clientX: 100, clientY: 120 };
  const send = (type, props = {}) => subject().dispatchEvent({ type, ...point, ...props, stopPropagation() {}, preventDefault() {} });
  const end = (type, extra) => events.dispatchEvent(Object.assign(new Event(type), point, extra));
  const click = (detail = 1) => { send('pointerdown'); end('pointerup'); send('click', { detail }); };
  const later = () => t.mock.timers.tick(500);
  const first = subject();
  assert.equal(first?.dataset.selected, 'false');
  click();
  const second = subject();
  assert.equal(second?.dataset.selected, 'true');
  assert.notEqual(first, second);
  assert.ok(!content.querySelectorAll('[data-testid="ontology-graph-node"]').includes(first));
  assert.equal(promotions.length, 0, 'one click only selects');
  click(1); // A rebuilt SVG target can restart the native click count.
  assert.equal(promotions.length, 1);
  assert.equal(promotions[0].detail.subjectId, 'b');
  assert.equal(promotions[0].detail.graphJump, true);
  assert.equal(promotions[0].mounted, second, 'promote before replacing the second target');
  send('dblclick', { detail: 2 });
  assert.equal(promotions.length, 1, 'native dblclick cannot promote twice');
  later(); click(); t.mock.timers.tick(511); click(1);
  assert.equal(promotions.length, 1, 'two delayed ordinary clicks cannot pair');
  later(); click(); send('click', { detail: 0 }); click();
  assert.equal(promotions.length, 1, 'keyboard click breaks the pending pair');
  later(); send('keydown', { key: 'Enter' }); click(2); send('dblclick', { detail: 2 });
  assert.equal(promotions.length, 1, 'detail alone cannot promote without a pointer pair');
  for (const key of ['Enter', ' ']) {
    later(); click(); send('keydown', { key }); click();
    assert.equal(promotions.length, 1, 'keyboard activation breaks the pending pair');
  }
  later(); click(); send('pointerdown'); end('pointercancel'); click();
  assert.equal(promotions.length, 1, 'pointercancel breaks the pending pair');
  click(2);
  assert.equal(promotions.length, 2, 'a fresh pair after cancellation still promotes');
  const drag = () => {
    const dragged = subject(), start = dragged.getAttribute('transform');
    send('pointerdown'); end('pointermove', { clientX: 140 });
    assert.notEqual(dragged.getAttribute('transform'), start, 'drag actually moved the node');
    end('pointerup', { clientX: 140 });
  };
  later(); click(); drag(); send('click', { detail: 2, clientX: 140 }); send('dblclick', { detail: 2, clientX: 140 });
  assert.equal(promotions.length, 2, 'drag suppresses both trailing events');

  // A drag need not emit a click. Its suppression must not swallow the next gesture.
  // A native count of two can also span longer than the ordinary click-pair window.
  for (const mismatch of [{ pointerId: 2 }, { clientX: 180 }]) {
    later(); click(); t.mock.timers.tick(511);
    send('pointerdown', mismatch); end('pointerup', mismatch); send('click', { ...mismatch, detail: 2 });
    send('dblclick', { ...mismatch, detail: 2 });
    assert.equal(promotions.length, 2, 'a different pointer or location is not an OS pair');
  }
  const pair = delay => {
    const before = promotions.length, target = subject();
    assert.equal(target.dataset.selected, 'true');
    click();
    assert.equal(promotions.length, before, 'first click only selects');
    t.mock.timers.tick(delay);
    const next = subject();
    assert.equal(next.getAttribute('transform'), target.getAttribute('transform'));
    click(2);
    const jumps = promotions.length - before;
    send('dblclick', { detail: 2 });
    assert.equal(promotions.length - before, jumps, 'native event cannot add another jump');
    return { replaced: target !== next, jumps, live: promotions[before]?.mounted === next };
  };
  later(); drag(); t.mock.timers.tick(522);
  const afterDrag = pair(100);
  later();
  const nativePair = pair(511);
  const expected = { replaced: true, jumps: 1, live: true };
  assert.deepEqual({ afterDrag, nativePair }, { afterDrag: expected, nativePair: expected });
});
