import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveConceptZoomLod,
  buildConceptMacroTileModel,
  computeConceptFlowEdges,
  createEntityFrameStore,
  createEntityFrameController,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  AGENT_FOLLOW_EVENTS,
  AGENT_WRITE_ATTR,
  AGENT_WRITE_PAUSED_ATTR,
  createAgentCameraFollowController,
} from '../overlay/resources/EGDeskAgentCameraFollow.sys.mjs';
import {
  validateVisualBrief,
  detectApprovalReceiptJargon,
  briefToMarkdown,
} from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import { createVisualBriefView } from '../overlay/resources/EGDeskBriefRenderer.sys.mjs';

function makeDom() {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    return {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      id: '',
      className: '',
      dataset: {},
      style: {},
      hidden: false,
      disabled: false,
      textContent: '',
      children: [],
      parentNode: null,
      isConnected: true,
      classList: {
        _s: new Set(),
        add(...c) { c.forEach(x => this._s.add(x)); },
        remove(...c) { c.forEach(x => this._s.delete(x)); },
        contains(c) { return this._s.has(c); },
        toggle(c, f) { const on = f === undefined ? !this._s.has(c) : Boolean(f); if (on) this._s.add(c); else this._s.delete(c); return on; },
      },
      setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') this.id = String(v); if (k === 'class') this.className = String(v); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(ch) { if (ch) { ch.parentNode = this; this.children.push(ch); } return ch; },
      replaceChildren(...ns) { this.children = []; ns.forEach(n => this.appendChild(n)); },
      remove() {},
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(fn); },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      dispatchEvent(ev) { for (const fn of [...(listeners.get(ev.type) || [])]) fn(ev); },
      querySelector(sel) {
        const match = (n) => {
          if (sel.startsWith('[data-testid="')) {
            const want = sel.slice(14, -2);
            return n.dataset?.testid === want || n.getAttribute?.('data-testid') === want;
          }
          if (sel.startsWith('.')) return String(n.className || '').split(' ').includes(sel.slice(1));
          return false;
        };
        const q = [...this.children];
        while (q.length) {
          const cur = q.shift();
          if (match(cur)) return cur;
          if (Array.isArray(cur.children)) q.push(...cur.children);
        }
        return null;
      },
    };
  };
  const byId = new Map();
  const doc = {
    documentElement: makeNode('html'),
    body: makeNode('body'),
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: (id) => byId.get(id) || null,
    registerCard(id) {
      const n = makeNode('div');
      n.id = id;
      n.className = 'egd-canvas-card';
      byId.set(id, n);
      return n;
    },
  };
  return { doc, makeNode };
}

test('Philosophy #3 Concept-to-Card Flow Zoom: hysteresis LOD, Pin-Open override, real mini-card stack (zero cartoon metaphors), and causal Flow Edges', () => {
  assert.equal(resolveConceptZoomLod(0.50, { currentLod: 'meso' }), 'macro');
  // Hysteresis prevents jitter between 0.55 and 0.58
  assert.equal(resolveConceptZoomLod(0.56, { currentLod: 'macro' }), 'macro');
  assert.equal(resolveConceptZoomLod(0.59, { currentLod: 'macro' }), 'meso');
  assert.equal(resolveConceptZoomLod(1.20, { currentLod: 'meso' }), 'micro');
  // Pin-Open prevents folding into macro
  assert.equal(resolveConceptZoomLod(0.42, { currentLod: 'meso', pinOpen: true }), 'meso');

  const model = buildConceptMacroTileModel(
    { frameId: 'f-quote', subjectId: 'quote-q4', label: '4분기 견적 검토', cardIds: ['c1', 'c2', 'c3'] },
    [
      { id: 'c1', kind: 'browser', title: 'ERP 단가표', active: true },
      { id: 'c2', kind: 'file', title: 'Q4-quote.xlsx' },
      { id: 'c3', kind: 'chat', title: '견적 검토 대화' },
    ],
  );
  assert.equal(model.cardCount, 3);
  assert.equal(model.pulseActive, true);
  assert.deepEqual(model.kindSummary.map(k => `${k.label} ${k.count}`), ['웹 1', '파일 1', '대화 1']);

  const edges = computeConceptFlowEdges(
    [
      { frameId: 'f1', collapsed: false, bounds: { x: 100, y: 100, width: 320, height: 220 } },
      { frameId: 'f2', collapsed: false, bounds: { x: 540, y: 120, width: 320, height: 220 } },
    ],
    [{ fromFrameId: 'f1', toFrameId: 'f2', kind: 'causal', label: '단가 확정 후 발송' }],
  );
  assert.equal(edges.length, 1);
  assert.equal(edges[0].from.x, 420);
  assert.equal(edges[0].to.x, 540);
  assert.match(edges[0].d, /^M 420 210 C /);

  // Controller syncZoomLod + Pin-Open
  const { doc, makeNode } = makeDom();
  const container = makeNode('div');
  const store = createEntityFrameStore();
  const created = store.promoteSubjectToFrame({
    subjectId: 'proj-alpha',
    label: '알파 프로젝트',
    cardIds: ['c1', 'c2'],
    cardRects: { c1: { x: 120, y: 120, width: 300, height: 200 }, c2: { x: 460, y: 120, width: 300, height: 200 } },
  });
  const ctrl = createEntityFrameController(doc, { store, container, autoMacroFold: true });
  ctrl.syncAll();
  ctrl.syncZoomLod(0.45, { resolveMemberCards: () => [{ id: 'c1', kind: 'browser' }, { id: 'c2', kind: 'file' }] });
  assert.equal(ctrl.getZoomLod(created.frame.frameId), 'macro');
  const rootEl = ctrl.getElement(created.frame.frameId);
  assert.equal(rootEl.getAttribute('data-zoom-lod'), 'macro');
  ctrl.togglePinOpen(created.frame.frameId, true);
  assert.equal(ctrl.getZoomLod(created.frame.frameId), 'meso');
  assert.equal(rootEl.getAttribute('data-pin-open'), 'true');
});

test('H5 Same-Card Write Mutex: touching another card keeps background agent running; touching exact active card pauses writes immediately', () => {
  const { doc } = makeDom();
  const cardA = doc.registerCard('egd-memo-card-1');
  const cardB = doc.registerCard('egd-browser-card-2');
  const yieldedEvents = [];

  const ctrl = createAgentCameraFollowController({
    document: doc,
    onSameCardYield: (detail) => yieldedEvents.push(detail),
  });

  // Agent starts editing cardA silently in background (camera follow NOT active)
  const started = ctrl.beginAgentCardWork({ cardId: 'egd-memo-card-1', agentId: 'codex', runId: 'run-1', label: '메모 정리 중' });
  assert.equal(started.ok, true);
  assert.equal(cardA.getAttribute(AGENT_WRITE_ATTR), 'true');
  assert.equal(ctrl.canAgentWriteCard('egd-memo-card-1'), true);

  // User clicks cardB (a DIFFERENT card) -> agent continues undisturbed on cardA!
  const otherClick = ctrl.onHumanCardInteraction({ cardId: 'egd-browser-card-2', reason: 'pointerdown' });
  assert.equal(otherClick.yielded, false);
  assert.equal(otherClick.backgroundContinues, true);
  assert.equal(ctrl.canAgentWriteCard('egd-memo-card-1'), true);
  assert.equal(yieldedEvents.length, 0);

  // User clicks/types inside exact cardA -> immediate same-card yield!
  const sameClick = ctrl.onHumanCardInteraction({ cardId: 'egd-memo-card-1', reason: 'keydown' });
  assert.equal(sameClick.yielded, true);
  assert.equal(sameClick.backgroundContinues, false);
  assert.equal(ctrl.canAgentWriteCard('egd-memo-card-1'), false);
  assert.equal(cardA.getAttribute(AGENT_WRITE_ATTR), null);
  assert.equal(cardA.getAttribute(AGENT_WRITE_PAUSED_ATTR), 'true');
  assert.equal(yieldedEvents.length, 1);
  assert.ok(AGENT_FOLLOW_EVENTS.sameCardYield.includes('yield'));

  // Subsequent write attempt while paused is blocked until explicit resume
  const blocked = ctrl.beginAgentCardWork({ cardId: 'egd-memo-card-1', agentId: 'codex' });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.paused, true);

  const resumed = ctrl.resumeAgentCardWork('egd-memo-card-1');
  assert.equal(resumed.ok, true);
  assert.equal(ctrl.canAgentWriteCard('egd-memo-card-1'), true);
  assert.equal(cardB.getAttribute(AGENT_WRITE_ATTR), null);
});

test('Philosophy #6 1st-Person Visual Approval Receipt: renders plain-language real artifact preview with 1-click approve/cancel and rejects raw dev jargon', () => {
  // Reject raw dev jargon / internal tokens
  assert.ok(detectApprovalReceiptJargon('tool_call_id: call_991'));
  assert.ok(detectApprovalReceiptJargon('{"tool": "send_mail", "args": {}}'));
  const rejected = validateVisualBrief({
    title: '승인 요청',
    blocks: [{
      id: 'apr-bad',
      type: 'approval-receipt',
      actionType: 'send-email',
      headline: 'tool_call_id execution',
      targetLabel: '영업팀',
      previewLines: ['JSON.stringify(payload)'],
    }],
  });
  assert.equal(rejected.ok, false);

  // Valid plain-language 1st-person receipt passes schema, Markdown export, and interactive 1-click DOM approval
  const valid = validateVisualBrief({
    id: 'brief-apr-1',
    title: '외부 발송 최종 확인',
    blocks: [{
      id: 'apr-1',
      type: 'approval-receipt',
      actionType: 'send-email',
      headline: '거래처 견적서 이메일 발송',
      targetLabel: '김담당 과장 (협력사 영업팀)',
      previewLines: [
        '제목: [견적서] 2026년 4분기 변압기 납품 단가 안내',
        '본문: 요청하신 4분기 표준 단가표 및 납기 일정을 첨부드립니다.',
        '첨부파일: 2026-Q4-견적서.pdf (248 KB)',
      ],
      consequence: '발송 후에는 메일을 회수할 수 없으며 첨부 문서가 외부로 전달됩니다.',
      requestId: 'req-mail-42',
    }],
  });
  assert.equal(valid.ok, true, valid.errors?.join('; '));
  const md = briefToMarkdown(valid.brief);
  assert.ok(md.includes('거래처 견적서 이메일 발송'));
  assert.ok(md.includes('2026-Q4-견적서.pdf'));

  // Interactive 1-click approve in DOM renderer
  const { doc } = makeDom();
  const decisions = [];
  const view = createVisualBriefView({
    document: doc,
    brief: valid.brief,
    onAction: (act) => decisions.push(act),
  });
  const approveBtn = view.element.querySelector('[data-testid="vbrief-approval-approve"]');
  const statusEl = view.element.querySelector('[data-testid="vbrief-approval-status"]');
  assert.ok(approveBtn, '1-click approve button renders');
  assert.equal(statusEl.textContent, '승인 대기');
  approveBtn.dispatchEvent({ type: 'click', stopPropagation() {} });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].type, 'approval-decision');
  assert.equal(decisions[0].decision, 'approve');
  assert.equal(decisions[0].requestId, 'req-mail-42');
  assert.equal(statusEl.textContent, '승인됨');
  assert.equal(approveBtn.disabled, true);
});
