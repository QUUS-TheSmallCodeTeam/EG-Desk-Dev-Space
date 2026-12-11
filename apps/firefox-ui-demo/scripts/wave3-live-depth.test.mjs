import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEntityFrameController, createEntityFrameStore } from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs';
import { createBriefMcpServer, VISUAL_BRIEF_ROUTING_POLICY } from '../helper/egdesk-brief-mcp-core.mjs';
import { ONTOLOGY_HUMAN_MAP_TEXT } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createAgentWikiRuntime } from '../helper/agent-wiki-runtime.mjs';

function makeMinimalDom() {
  const makeNode = (tag, ns = null) => {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classes = new Set();
    const dataset = {};
    const node = {
      tagName: String(tag).toUpperCase(),
      namespaceURI: ns,
      children,
      style: {},
      dataset,
      hidden: false,
      disabled: false,
      parentNode: null,
      _text: '',
      get textContent() {
        return this._text || children.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        children.length = 0;
      },
      get className() {
        return [...classes].join(' ');
      },
      set className(v) {
        classes.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
      },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') this.className = v;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          dataset[camel] = String(v);
        }
      },
      getAttribute(k) {
        if (k === 'class') return this.className;
        return attrs.has(k) ? attrs.get(k) : null;
      },
      removeAttribute(k) {
        attrs.delete(k);
      },
      appendChild(child) {
        if (!child) return child;
        child.parentNode = this;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const i = children.indexOf(child);
        if (i >= 0) children.splice(i, 1);
        if (child) child.parentNode = null;
        return child;
      },
      replaceChildren(...next) {
        for (const c of children) c.parentNode = null;
        children.length = 0;
        for (const n of next) this.appendChild(n);
      },
      get firstChild() {
        return children[0] || null;
      },
      remove() {
        this.parentNode?.removeChild?.(this);
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      click() {
        if (this.disabled) return;
        for (const fn of listeners.get('click') || []) fn({ stopPropagation() {}, preventDefault() {}, currentTarget: this });
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (matches(ch, sel)) out.push(ch);
            walk(ch);
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect() {
        return {
          left: parseFloat(this.style.left) || 0,
          top: parseFloat(this.style.top) || 0,
          width: parseFloat(this.style.width) || 320,
          height: parseFloat(this.style.height) || 200,
        };
      },
    };
    return node;
  };
  const matches = (el, sel) => {
    const s = sel.trim();
    if (s.startsWith('.')) return el.classList.contains(s.slice(1));
    const m = /^\[data-testid="([^"]+)"\]$/.exec(s);
    if (m) return el.getAttribute('data-testid') === m[1];
    return el.tagName.toLowerCase() === s.toLowerCase();
  };
  const doc = {
    createElement: (tag) => makeNode(tag, null),
    createElementNS: (ns, tag) => makeNode(tag, ns),
    getElementById: () => null,
  };
  return { doc, container: makeNode('div') };
}

test('Wave 3 Upgrade 1: Live SVG Concept-to-Card Causal/Temporal Flow Edges render, track movement/collapse, and clean up', () => {
  const { doc, container } = makeMinimalDom();
  const cardRects = {
    'c-web': { x: 100, y: 120, width: 320, height: 220 },
    'c-memo': { x: 760, y: 140, width: 300, height: 220 },
  };
  const store = createEntityFrameStore({
    getCardRect: (id) => cardRects[id] || null,
    setCardPosition: (id, x, y) => { if (cardRects[id]) { cardRects[id].x = x; cardRects[id].y = y; } },
  });
  const ctrl = createEntityFrameController(doc, { store, container });
  const a = store.promoteSubjectToFrame({ subjectId: 'subj-a', label: '자료 조사', cardIds: ['c-web'] }).frame;
  const b = store.promoteSubjectToFrame({ subjectId: 'subj-b', label: '견적 검토', cardIds: ['c-memo'] }).frame;
  ctrl.syncAll();

  const edges = ctrl.setConceptLinks([
    { id: 'flow-1', fromFrameId: a.frameId, toFrameId: b.frameId, kind: 'causal', label: '단가 반영' },
    { id: 'flow-2', fromFrameId: b.frameId, toFrameId: a.frameId, kind: 'temporal', label: '재확인' },
  ]);
  assert.equal(edges.length, 2);
  assert.equal(ctrl.getConceptLinks().length, 2);

  const svg = container.querySelector('[data-testid="entity-frame-flow-svg"]');
  assert.ok(svg && svg.hidden === false);
  const paths = svg.querySelectorAll('[data-testid="entity-frame-flow-edge"]');
  assert.equal(paths.length, 2);
  assert.equal(paths[0].getAttribute('data-flow-kind'), 'causal');
  assert.equal(paths[1].getAttribute('data-flow-kind'), 'temporal');
  const dBefore = paths[0].getAttribute('d');

  const labels = container.querySelectorAll('[data-testid="entity-frame-flow-label"]');
  assert.equal(labels.length, 2);
  assert.equal(labels[0].textContent, '단가 반영');
  assert.equal(labels[1].textContent, '재확인');

  // Moving frame B must recompute the live SVG path coordinates automatically
  ctrl.beginFrameDrag(b.frameId, 0, 0);
  ctrl.stepFrameDrag(200, 80, { zoom: 1 });
  ctrl.endFrameDrag();
  const dAfterDrag = container.querySelectorAll('[data-testid="entity-frame-flow-edge"]')[0].getAttribute('d');
  assert.notEqual(dAfterDrag, dBefore);

  // Collapsing frame A keeps SVG edge attached to collapsed tile rect
  ctrl.toggleCollapse(a.frameId, true);
  const dAfterCollapse = container.querySelectorAll('[data-testid="entity-frame-flow-edge"]')[0].getAttribute('d');
  assert.notEqual(dAfterCollapse, dAfterDrag);

  // Clearing links hides layers cleanly; destroy removes DOM nodes
  ctrl.setConceptLinks([]);
  assert.equal(svg.hidden, true);
  ctrl.destroy();
  assert.equal(container.querySelector('[data-testid="entity-frame-flow-svg"]'), null);
});

test('Wave 3 Upgrade 2: Persistent Approval Receipt POST /v1/brief/:id/approval survives cold disk reload and fails closed on flip', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave3-approval-'));
  try {
    let clock = 1760000000000;
    const store1 = createVisualBriefStore({ dataDir: dir, now: () => (clock += 1000) });
    const presented = store1.present({
      id: 'wave3-apr-brief',
      title: '거래처 발송 승인',
      displayMode: 'spatial-canvas',
      blocks: [{
        id: 'apr-1',
        type: 'approval-receipt',
        actionType: 'send-email',
        headline: '주간 보고 메일 발송',
        targetLabel: '협력사 담당팀',
        previewLines: ['받는 사람: 협력사 담당팀', '제목: 주간 보고'],
        consequence: '외부 메일로 즉시 발송됩니다.',
        requestId: 'req-mail-42',
      }],
    });
    assert.equal(presented.ok, true);

    const events = [];
    const responses = [];
    const handler = createVisualBriefHttpHandler({
      store: store1,
      port: 39218,
      broadcast: (ev) => events.push(ev),
      send: (_res, status, payload) => responses.push({ status, payload }),
      readBody: async (req) => req._body,
    });

    // 1. Approve via HTTP route
    await handler(
      { method: 'POST', url: '/v1/brief/wave3-apr-brief/approval', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' }, _body: { blockId: 'apr-1', decision: 'approved' } },
      {},
      new URL('http://127.0.0.1:39218/v1/brief/wave3-apr-brief/approval'),
    );
    assert.equal(responses.at(-1).status, 200);
    assert.equal(responses.at(-1).payload.status, 'approved');
    assert.equal(responses.at(-1).payload.alreadySettled, false);
    assert.ok(responses.at(-1).payload.decidedAt > 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'brief.approval.updated');

    // 2. Idempotent same-decision replay succeeds without duplicating SSE broadcast
    await handler(
      { method: 'POST', url: '/v1/brief/wave3-apr-brief/approval', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' }, _body: { requestId: 'req-mail-42', decision: 'approved' } },
      {},
      new URL('http://127.0.0.1:39218/v1/brief/wave3-apr-brief/approval'),
    );
    assert.equal(responses.at(-1).status, 200);
    assert.equal(responses.at(-1).payload.alreadySettled, true);
    assert.equal(events.length, 1);

    // 3. Attempting opposite flip fails closed with 409 ALREADY_DECIDED
    await handler(
      { method: 'POST', url: '/v1/brief/wave3-apr-brief/approval', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' }, _body: { blockId: 'apr-1', decision: 'cancelled' } },
      {},
      new URL('http://127.0.0.1:39218/v1/brief/wave3-apr-brief/approval'),
    );
    assert.equal(responses.at(-1).status, 409);
    assert.equal(responses.at(-1).payload.code, 'ALREADY_DECIDED');

    // 4. Cold disk reload preserves status === 'approved' and decidedAt!
    const store2 = createVisualBriefStore({ dataDir: dir, now: () => (clock += 1000) });
    const reloaded = store2.get('wave3-apr-brief');
    assert.ok(reloaded);
    assert.equal(reloaded.blocks[0].status, 'approved');
    assert.ok(reloaded.blocks[0].decidedAt > 0);

    // 5. Spatial Canvas + VisualBriefHost round-trip triggers POST /v1/brief/:id/approval
    const fetchCalls = [];
    const { doc: hdoc, container: hcard } = makeMinimalDom();
    const host = createVisualBriefHost({
      document: hdoc,
      spawnCanvasBriefCard: () => ({ root: hcard, body: hcard }),
      fetchJson: async (routePath, opts) => { fetchCalls.push({ routePath, opts }); return { ok: true }; },
    });
    host.setCapabilities({ visualBrief: true });
    const freshBrief = {
      id: 'wave3-host-apr',
      title: '승인 테스트',
      displayMode: 'spatial-canvas',
      blocks: [{
        id: 'apr-host',
        type: 'approval-receipt',
        actionType: 'shared-write',
        headline: '공유 파일 저장',
        targetLabel: '영업팀 공유 폴더',
        previewLines: ['파일명: 요약.pdf'],
        status: 'pending',
        requestId: 'req-host-1',
      }],
    };
    host.present(freshBrief);
    await host.updateApprovalReceipt({ briefId: 'wave3-host-apr', blockId: 'apr-host', requestId: 'req-host-1', decision: 'approved' });
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].routePath, '/v1/brief/wave3-host-apr/approval');
    assert.equal(fetchCalls[0].opts.body.decision, 'approved');
    assert.equal(host.getActive().blocks[0].status, 'approved');

    // Verify Spatial Canvas controller fires onApprovalDecision on click
    const { doc: sdoc, container: sworld } = makeMinimalDom();
    const spatialCalls = [];
    const spatial = createSpatialBriefController({
      doc: sdoc,
      worldLayer: sworld,
      onApprovalDecision: (payload) => spatialCalls.push(payload),
    });
    spatial.expand({ ...freshBrief, blocks: [{ ...freshBrief.blocks[0], status: 'pending' }] });
    const approveBtn = sworld.querySelector('[data-testid="brief-approval-approve"]');
    assert.ok(approveBtn);
    approveBtn.click();
    assert.equal(spatialCalls.length, 1);
    assert.equal(spatialCalls[0].decision, 'approved');
    assert.equal(spatialCalls[0].blockId, 'apr-host');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 3 Upgrade 3: Ontology Agent Wiki friendly source labels, i18n copy, and ACL-safe live search filtering', () => {
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiFormatSource('file://repo/docs/release-checklist.md'), '문서 · release-checklist.md');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiFormatSource('drive://finance-restricted/q4-price.xlsx'), '공유 드라이브 · q4-price.xlsx');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiFormatSource('https://example.org/docs/guide'), '웹 · example.org');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiInspectOpen, '상세 보기');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiInspectClose, '접기');
  assert.match(ONTOLOGY_HUMAN_MAP_TEXT.wikiInspectRevisionLabel(3), /3/);
  assert.match(ONTOLOGY_HUMAN_MAP_TEXT.wikiSearchEmpty('견적'), /견적/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave3-wiki-search-'));
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.putPage({ title: '릴리스 사전 검수 체크리스트', summary: '배포 전 점검', body: '본문1', sourceRef: 'file://repo/docs/release.md' });
    rt.putPage({ title: '고객사 견적 발송 기준', summary: '견적 메일 승인', body: '본문2', sourceRef: 'file://repo/docs/quote.md' });
    rt.putPage({ title: '제한 견적 단가표', summary: '격리 대상', body: '본문3', sourceRef: 'drive://restricted/quote.xlsx' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/*', reason: 'test_acl' });

    const filtered = rt.listIndex({ query: '견적' });
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].title, '고객사 견적 발송 기준');
    assert.equal(filtered.quarantinedCount, 1);
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 3 Upgrade 4: MCP egdesk_present_brief returns Philosophy #12 1-line chatPointerLine and templates expose routingPolicy', async () => {
  const mcp = createBriefMcpServer({
    port: 39218,
    fetchImpl: async () => ({
      ok: true,
      status: 201,
      text: async () => JSON.stringify({
        ok: true,
        deliveredClients: 1,
        brief: {
          id: 'mcp-w3-1',
          title: '아키텍처 비교 요약',
          layout: 'compare',
          blocks: [{ id: 'b1', type: 'hero', headline: '비교 요약' }],
        },
      }),
    }),
  });

  const tplRes = await mcp.callTool('egdesk_brief_templates', {});
  const tplPayload = JSON.parse(tplRes.content[0].text);
  assert.equal(tplPayload.ok, true);
  assert.deepEqual(tplPayload.routingPolicy, VISUAL_BRIEF_ROUTING_POLICY);
  assert.ok(tplPayload.blockTypes.includes('approval-receipt'));
  assert.equal(tplPayload.blockTypes.length, 16);

  const dryRes = await mcp.callTool('egdesk_present_brief', {
    title: '아키텍처 비교 요약',
    displayMode: 'spatial-canvas',
    dryRun: true,
    blocks: [{ id: 'b1', type: 'hero', headline: '비교 요약' }],
  });
  const dryPayload = JSON.parse(dryRes.content[0].text);
  assert.equal(dryPayload.ok, true);
  assert.equal(dryPayload.chatPointerLine, '캔버스에 시각 브리프를 열었습니다: 아키텍처 비교 요약 (1개 시각 블록)');

  const liveRes = await mcp.callTool('egdesk_present_brief', {
    title: '아키텍처 비교 요약',
    displayMode: 'spatial-canvas',
    blocks: [{ id: 'b1', type: 'hero', headline: '비교 요약' }],
  });
  const livePayload = JSON.parse(liveRes.content[0].text);
  assert.equal(livePayload.ok, true);
  assert.equal(livePayload.chatPointerLine, '캔버스에 시각 브리프를 열었습니다: 아키텍처 비교 요약 (1개 시각 블록)');
});
