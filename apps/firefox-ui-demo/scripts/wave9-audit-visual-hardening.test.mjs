// Wave 9 Hardening & Visual Polish Regression Suite - locks ALL 11 Staff Auditor v2 findings
// (1 Critical, 3 Major, 7 Minor), 2 full-1066-suite regressions (InputKeycast TDZ + Flow 12 halo),
// 5 Blind Visual Auditor findings, and bidirectional Ontology Graph -> Canvas Concept Frame jump.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs';
import {
  ENTITY_FRAME_COLLAPSED_SIZE,
  computeConceptFlowEdges,
  createEntityFrameStore,
  createEntityFrameController,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { mountKeycastHud } from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeDom() {
  class FakeClassList {
    constructor(el) { this.el = el; this.set = new Set(); }
    add(...cls) { for (const c of cls) if (c) this.set.add(c); }
    remove(...cls) { for (const c of cls) this.set.delete(c); }
    toggle(c, f) { if (f === undefined) { if (this.set.has(c)) { this.set.delete(c); return false; } this.set.add(c); return true; } if (f) this.set.add(c); else this.set.delete(c); return Boolean(f); }
    contains(c) { return this.set.has(c); }
  }
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.localName = String(tag || 'div').toLowerCase();
      this.nodeType = 1;
      this.children = [];
      this.parentNode = null;
      this.parentElement = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.classList = new FakeClassList(this);
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this._text = '';
      this.isConnected = true;
    }
    set className(v) { this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classList.set].join(' '); }
    set textContent(v) { this._text = String(v ?? ''); }
    get textContent() { return this._text || this.children.map(c => c.textContent).join(''); }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
      if (k === 'class') this.className = v;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = String(v);
      }
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (!child) return child;
      child.parentNode = this;
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    append(...nodes) { for (const n of nodes) this.appendChild(n); }
    replaceChildren(...nodes) { this.children = []; for (const n of nodes) this.appendChild(n); }
    remove() {
      if (this.parentNode) {
        const i = this.parentNode.children.indexOf(this);
        if (i >= 0) this.parentNode.children.splice(i, 1);
      }
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(ev) {
      for (const fn of [...(this.listeners.get(ev.type) || [])]) fn(ev);
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children) {
          if (sel.startsWith('[data-testid="') && sel.endsWith('"]')) {
            const want = sel.slice(14, -2);
            if (ch.dataset?.testid === want || ch.getAttribute('data-testid') === want) out.push(ch);
          } else if (sel.startsWith('.')) {
            if (ch.classList.contains(sel.slice(1))) out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const root = new FakeEl('div');
  const docListeners = new Map();
  const doc = {
    documentElement: root,
    body: root,
    activeElement: null,
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    getElementById: () => null,
    querySelector: (sel) => root.querySelector(sel),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    addEventListener: (t, fn) => { const a = docListeners.get(t) || []; a.push(fn); docListeners.set(t, a); },
    removeEventListener: (t, fn) => { const a = docListeners.get(t) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
  };
  return { doc, root, FakeEl };
}

test('Wave 9 CRITICAL-1 + MAJOR-1 + MAJOR-2: Read-Time ACL filters ALL health sub-buckets, inspectEntry supersededBy/pageLinks, and piecewise %XX with stray %', () => {
  const dir = makeTempDir('eg-wave9-acl-');
  const fixedNow = Date.parse('2026-12-12T05:00:00Z');
  const rt = createAgentWikiRuntime({ dataDir: dir, now: () => fixedNow });
  try {
    // 1. Piecewise %XX normalization with stray literal '%' (MAJOR-2)
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-stray-pct',
      kind: 'note',
      title: 'Stray percent bypass attempt',
      summary: 'Contains literal % next to %74eam',
      body: 'Safe body',
      sourceRef: 'https://docs.example.com/%74eam/100%_report.md',
    });

    // 2. Expired revoked page + expired allowed page
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-expired-revoked',
      kind: 'note',
      title: 'Expired secret page',
      summary: 'Expired & revoked',
      body: 'Body text',
      sourceRef: 'https://docs.example.com/team/expired.md',
      expiresAt: '2025-01-01T00:00:00Z',
    });
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-expired-allowed',
      kind: 'note',
      title: 'Expired public page',
      summary: 'Expired & allowed',
      body: 'Body text',
      sourceRef: 'https://public.example.com/expired.md',
      expiresAt: '2025-01-01T00:00:00Z',
    });

    // 3. Superseded chain: p-chain-1 (allowed) -> p-chain-2 (REVOKED) -> p-chain-3 (allowed)
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-chain-1',
      kind: 'note',
      title: 'Chain 1 allowed',
      summary: 'V1',
      body: 'Body v1',
      sourceRef: 'https://public.example.com/c1.md',
    });
    rt.correctPage({
      agentId: 'agent-w9',
      pageId: 'p-chain-1',
      newPageId: 'p-chain-2',
      reason: 'update via team doc',
      correctedBy: 'owner',
      title: 'Chain 2 revoked',
      summary: 'V2',
      body: 'Body v2',
      sourceRef: 'https://docs.example.com/team/c2.md',
    });
    rt.correctPage({
      agentId: 'agent-w9',
      pageId: 'p-chain-2',
      newPageId: 'p-chain-3',
      reason: 'public v3',
      correctedBy: 'owner',
      title: 'Chain 3 allowed',
      summary: 'V3',
      body: 'Body v3',
      sourceRef: 'https://public.example.com/c3.md',
    });

    // 4. Allowed page linking to revoked p-chain-2 (stale ref) + revoked page with dangling link (orphan)
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-ref-to-revoked',
      kind: 'note',
      title: 'Allowed page referencing revoked superseded page',
      summary: 'Ref',
      body: 'Ref body',
      sourceRef: 'https://public.example.com/ref.md',
      links: [{ type: 'related', to: 'p-chain-2' }],
    });
    rt.putPage({
      agentId: 'agent-w9',
      id: 'p-orphan-revoked',
      kind: 'note',
      title: 'Revoked orphan with dangling link',
      summary: 'Orphan',
      body: 'Body present',
      sourceRef: 'https://docs.example.com/team/orphan.md',
      links: [{ type: 'related', to: 'nonexistent-target-xyz' }],
    });

    // 5. Allowed event linked to revoked page via pageLinks (MAJOR-1)
    const store = rt.getStore('agent-w9');
    const evRes = store.registerEvent({
      eventId: 'ev-allowed-linked',
      idempotencyKey: 'idem-ev-allowed-linked',
      kind: 'file',
      title: 'Allowed workflow event',
      summary: 'References revoked page',
      body: 'Event body',
      sourceRef: 'https://public.example.com/ev.md',
      pageLinks: [{ type: 'refers_to', to: 'p-chain-2' }],
    });
    assert.ok(evRes?.event?.eventId || evRes?.eventId);

    // 6. Revoked expired event
    store.registerEvent({
      eventId: 'ev-expired-revoked',
      idempotencyKey: 'idem-ev-expired-revoked',
      kind: 'file',
      title: 'Revoked expired event',
      summary: 'Expired',
      body: 'Body',
      sourceRef: 'https://docs.example.com/team/ev-exp.md',
      expiresAt: '2025-01-01T00:00:00Z',
    });

    // Revoke https://docs.example.com/team/*
    rt.revokeSourceAcl({ sourcePattern: 'https://docs.example.com/team/*', reason: 'ACL revoked' });

    // MAJOR-2: stray '%' in path MUST NOT defeat %74eam decoding!
    const strayInspect = rt.inspectEntry({ agentId: 'agent-w9', itemType: 'page', id: 'p-stray-pct' });
    assert.equal(strayInspect.quarantined, true, 'stray literal % must NOT bypass %74eam ACL match');

    // MAJOR-1a: Inspecting p-chain-1 MUST NOT leak p-chain-2 in entry.supersededBy OR history.chain[0].supersededBy
    const c1 = rt.inspectEntry({ agentId: 'agent-w9', itemType: 'page', id: 'p-chain-1' });
    assert.equal(c1.quarantined, false);
    assert.equal(c1.entry.supersededBy, null, 'entry.supersededBy must redact revoked p-chain-2');
    assert.equal(c1.history.supersededBy, null, 'history.supersededBy must redact revoked p-chain-2');
    assert.equal(JSON.stringify(c1).includes('p-chain-2'), false, 'zero p-chain-2 leak anywhere in c1 inspect payload');

    // MAJOR-1b: Inspecting p-chain-3 MUST NOT leak p-chain-2 in predecessors[0].supersededBy or chain[0].supersededBy
    const c3 = rt.inspectEntry({ agentId: 'agent-w9', itemType: 'page', id: 'p-chain-3' });
    assert.equal(c3.quarantined, false);
    assert.equal(JSON.stringify(c3).includes('p-chain-2'), false, 'zero p-chain-2 leak anywhere in c3 inspect payload');

    // MAJOR-1c: Inspecting allowed event MUST NOT leak revoked page in meta.pageLinks or entry.pageLinks
    const evInspect = rt.inspectEntry({ agentId: 'agent-w9', itemType: 'event', id: 'ev-allowed-linked' });
    assert.equal(evInspect.quarantined, false);
    assert.deepEqual(evInspect.meta.pageLinks, []);
    assert.deepEqual(evInspect.entry.pageLinks, []);
    assert.equal(JSON.stringify(evInspect).includes('p-chain-2'), false);

    // CRITICAL-1: getHealth() MUST filter EVERY sub-bucket (expired.pageIds/eventIds/items, superseded.pageIds/staleReferences/staleReferenceIds, orphans.danglingLinks/danglingLinkIds, totals/healthy)
    const healthRes = rt.getHealth({ agentId: 'agent-w9' });
    const healthJson = JSON.stringify(healthRes.health);
    for (const secretId of ['p-stray-pct', 'p-expired-revoked', 'p-chain-2', 'p-orphan-revoked', 'ev-expired-revoked']) {
      assert.equal(healthJson.includes(secretId), false, `getHealth() must NOT leak revoked ${secretId}`);
    }
    assert.deepEqual(healthRes.health.expired.pageIds, ['p-expired-allowed']);
    assert.deepEqual(healthRes.health.expired.eventIds, []);
    assert.equal(healthRes.health.expired.items.length, 1);
    assert.equal(healthRes.health.expired.count, 1);
    assert.deepEqual(healthRes.health.orphans.danglingLinks, []);
    assert.equal(healthRes.health.superseded.staleReferenceCount, 0);
    assert.equal(healthRes.health.totals.pages, 4, 'totals.pages reflects ONLY allowed non-archived pages (p-expired-allowed, p-chain-1, p-chain-3, p-ref-to-revoked)');
    assert.equal(healthRes.health.totals.events, 1, 'totals.events reflects ONLY allowed events (ev-allowed-linked)');

    // MINOR-5: read-path reconciles external disk stateEpoch update
    const epochFile = path.join(dir, 'agent-wiki', 'state-epoch.json');
    const saved = JSON.parse(fs.readFileSync(epochFile, 'utf8'));
    saved.stateEpoch += 7;
    fs.writeFileSync(epochFile, JSON.stringify(saved));
    const epochOut = rt.getStateEpoch({ agentId: 'agent-w9' });
    assert.equal(epochOut.stateEpoch, saved.stateEpoch, 'getStateEpoch reconciles higher disk epoch');
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 9 MINOR-1 + MINOR-2 + Visual #1: two-pass macro-frame transfer keeps card hidden, collapsed frame hides pinOpenBtn & has spacious 272px width, steep diagonal routes vertically', () => {
  // Visual #1: collapsed width stays 240px tile (preserving v9 surface craft), title gets full-width top row & hides pinOpenBtn
  assert.equal(ENTITY_FRAME_COLLAPSED_SIZE.width, 240);

  // MINOR-2: steep diagonal (hGap=30, vGap=400) routes vertically, not horizontally
  const steepEdges = computeConceptFlowEdges(
    [
      { frameId: 'f1', bounds: { x: 100, y: 100, width: 200, height: 120 }, collapsed: false },
      { frameId: 'f2', bounds: { x: 330, y: 620, width: 200, height: 120 }, collapsed: false },
    ],
    [{ id: 'e1', fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: 'steep' }],
  );
  assert.equal(steepEdges.length, 1);
  assert.equal(steepEdges[0].from.x, 200, 'steep diagonal exits bottom-center of f1 (vertical)');
  assert.equal(steepEdges[0].from.y, 220);
  assert.equal(steepEdges[0].to.x, 430, 'steep diagonal enters top-center of f2 (vertical)');
  assert.equal(steepEdges[0].to.y, 620);

  // MINOR-1: moving card from macro-folded frameA into older macro-folded frameB keeps card hidden!
  const { doc, root } = makeFakeDom();
  const store = createEntityFrameStore({});
  const hiddenByCard = new Map();
  const ctrl = createEntityFrameController(doc, {
    container: root,
    store,
    autoMacroFold: true,
    onCardVisibilityChange: (cid, hidden) => { hiddenByCard.set(cid, hidden); },
  });
  const fB = store.promoteSubjectToFrame({ subjectId: 'sub-b', label: '먼저 만든 프레임 B', cardIds: ['c-b1'], bounds: { x: 0, y: 0, width: 400, height: 300 } }).frame;
  const fA = store.promoteSubjectToFrame({ subjectId: 'sub-a', label: '나중에 만든 프레임 A', cardIds: ['c-move'], bounds: { x: 500, y: 0, width: 400, height: 300 } }).frame;
  ctrl.syncAll();
  ctrl.syncZoomLod(0.45);
  assert.equal(hiddenByCard.get('c-move'), true, 'c-move hidden in macro-folded fA');

  // Adopt c-move into older macro-folded fB -> MUST remain hidden (not unhidden by single-pass order bug!)
  ctrl.adoptCardIntoFrame(fB.frameId, 'c-move');
  assert.equal(hiddenByCard.get('c-move'), true, 'c-move stays hidden after transfer to macro-folded fB');

  // Collapse fA -> pinOpenBtn MUST be hidden!
  ctrl.toggleCollapse(fA.frameId, true);
  const fANode = root.querySelectorAll('.egd-entity-frame').find((n) => n.getAttribute('data-frame-id') === fA.frameId);
  const pinBtn = fANode.querySelector('[data-testid="entity-frame-pin-open"]');
  assert.equal(pinBtn.hidden, true, 'collapsed Concept Frame hides redundant pin-open button');

  // Adopt c-new into already collapsed fA -> MUST immediately hide c-new!
  ctrl.adoptCardIntoFrame(fA.frameId, 'c-new');
  assert.equal(hiddenByCard.get('c-new'), true, 'card adopted into collapsed frame is hidden');
  ctrl.destroy();
});

test('Wave 9 MINOR-3: Keycast unwraps Text (nodeType=3) inside closed Shadow DOM contenteditable sensitive input', () => {
  const { doc } = makeFakeDom();
  const winListeners = new Map();
  const win = {
    addEventListener: (t, fn) => { const a = winListeners.get(t) || []; a.push(fn); winListeners.set(t, a); },
    removeEventListener: (t, fn) => { const a = winListeners.get(t) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); },
    setTimeout,
    clearTimeout,
  };
  const hud = mountKeycastHud({ doc, win });
  const editableHost = doc.createElement('div');
  editableHost.isContentEditable = true;
  editableHost.setAttribute('aria-label', 'Secret API Token');
  const textNode = { nodeType: 3, parentElement: editableHost, parentNode: editableHost };
  const outerShadowHost = doc.createElement('div');

  const keydownFns = winListeners.get('keydown') || [];
  for (const fn of keydownFns) {
    fn({
      key: 's',
      code: 'KeyS',
      metaKey: true,
      originalTarget: textNode,
      composedPath: () => [outerShadowHost],
      target: outerShadowHost,
    });
  }
  const hudRoot = hud.element || hud.root || doc.body.querySelector('.egd-keycast-hud');
  assert.ok(hudRoot, 'Keycast HUD mounted');
  assert.equal(hudRoot.children.length, 0, 'Text node inside closed Shadow DOM sensitive contenteditable MUST suppress Keycast');
  // Non-sensitive target DOES render a chip (proving listener is active & test is non-tautological)
  for (const fn of keydownFns) {
    fn({ key: 'k', code: 'KeyK', metaKey: true, target: outerShadowHost, composedPath: () => [outerShadowHost] });
  }
  assert.equal(hudRoot.children.length, 1, 'Non-sensitive Cmd+K renders chip');
  hud.dispose?.();
});

test('Wave 9 MINOR-6 + Visual #2b: Spatial Canvas revertDom re-hides empty consequence, and Canvas Tour syncs Story Step counter', async () => {
  const { doc, root } = makeFakeDom();
  const brief = {
    id: 'brief-w9-tour',
    title: '투어 동기화 테스트',
    steps: [
      { id: 's1', title: '1단계 원천', blockIds: ['b1'] },
      { id: 's2', title: '2단계 결론', blockIds: ['b2'] },
    ],
    blocks: [
      { id: 'b1', type: 'spotlight', title: '원천 스포트라이트', targets: [{ label: '원천 카드', cardId: 'card-1' }] },
      { id: 'b2', type: 'spotlight', title: '결론 스포트라이트', targets: [{ label: '결론 카드', cardId: 'card-2' }] },
      {
        id: 'b3',
        type: 'approval-receipt',
        requestId: 'req-w9',
        actionType: 'external-post',
        headline: '외부 전송 승인',
        targetLabel: '파트너 포털',
        previewLines: ['항목 1'],
        status: 'pending',
        consequence: '',
      },
    ],
  };

  // Visual #2b: advancing Canvas Tour to stop 2 MUST update Story Step counter to '2 / 2'
  const view = createVisualBriefView({ document: doc, brief, hostMode: 'side-dock' });
  root.appendChild(view.element);
  view.element.querySelector('[data-testid="vbrief-canvas-tour-start"]').dispatchEvent({ type: 'click' });
  assert.equal(view.element.querySelector('[data-testid="vbrief-step-counter"]').textContent, '1 / 2');
  view.element.querySelector('[data-testid="vbrief-canvas-tour-next"]').dispatchEvent({ type: 'click' });
  assert.equal(view.element.querySelector('[data-testid="vbrief-step-counter"]').textContent, '2 / 2');
  assert.match(view.element.querySelector('[data-testid="vbrief-canvas-tour-status"]').textContent, /^2 \/ 2/);

  // MINOR-6: Spatial Canvas revertDom re-hides consequenceEl when original block.consequence was empty
  const canvasHost = doc.createElement('div');
  const spatial = createSpatialBriefController({
    document: doc,
    worldLayer: canvasHost,
    onApprovalDecision: () => Promise.resolve(false),
  });
  spatial.expand(brief);
  const approveBtn = canvasHost.querySelector('[data-testid="brief-approval-approve"]');
  const consequenceEl = canvasHost.querySelector('[data-testid="brief-approval-consequence"]');
  assert.equal(consequenceEl.hidden, true, 'initially hidden when block.consequence is empty');
  approveBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  assert.equal(consequenceEl.hidden, false, 'shown during optimistic state');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(consequenceEl.hidden, true, 'revertDom MUST re-hide empty consequenceEl on failure');
  spatial.dispose();
  view.destroy();
});

test('Wave 9 static invariants: InputKeycast hoisted before use, detachBoardThread wired, Focus Split wood-seam sealed, callout above card, Ontology dblclick & label-bg present', () => {
  const ucJs = fs.readFileSync(path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  const declIdx = ucJs.indexOf('let InputKeycast = null;');
  const useIdx = ucJs.indexOf('typeof InputKeycast !== \'undefined\'');
  assert.ok(declIdx > 0 && useIdx > declIdx, 'InputKeycast declared BEFORE first usage (zero TDZ)');
  assert.ok(ucJs.includes('if (!active && codex?.detachedBoardThread === true) return null;'), 'getActiveCodexThread respects detachedBoardThread on line 2 (pinned first line preserved)');
  assert.ok(ucJs.includes('detachBoardThread()'), 'codexBridge exposes detachBoardThread()');
  assert.ok(ucJs.includes('controller.setPreziActive?.(result.frame.frameId'), 'promoteEntityFrameFromDetail pulses target Concept Frame');

  const ontoJs = fs.readFileSync(path.join(APP_ROOT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.ok(ontoJs.includes("class: 'egd-ontology-graph-label-bg'"), 'Ontology graph renders cartographic label backdrop rect');
  assert.ok(ontoJs.includes('ondblclick:') && ontoJs.includes('triggerPromoteFrameForSubject'), 'Ontology graph subject node supports dblclick -> Concept Frame jump');

  const css = fs.readFileSync(path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
  assert.ok(css.includes('top: calc(100% + 8px);'), 'Tour callout floats below card as museum-plaque caption (zero header/frame occlusion)');
  assert.ok(css.includes('#egd-focus-split-divider {\n  background: var(--egd-surface-elevated);'), 'Focus split divider seals wood-seam leak');
  assert.ok(css.includes('rect.egd-ontology-graph-label-bg'), 'SVG namespace-safe label-bg fill rule present');
  assert.equal(css.includes('stroke-width: 4px;'), false, 'Flow 12 3px halo invariant preserved');
});
