/**
 * Wave 12 Final Security, Visual Craft & Multi-Board Certification
 * - Wave 11 Audit MAJOR-1: All 10 double/multi-encoded prefix + path-meta traversal-out ACL vectors blocked
 * - Wave 11 Audit MINOR-1: Zero false-positive quarantines on benign URLs with %2e/%2f/%5c/%25
 * - Wave 11 Audit MINOR-2: True fixpoint (<=64 passes) defeats 12x nested percent-encoding
 * - Wave 11 Audit MINOR-3: Multi-@ userinfo (RFC 3986 last @), opaque schemes (mailto:), wss:443/ws:80/ftp:21
 * - Wave 11 Audit MINOR-4: Zero bowtie kink in computeConceptFlowEdges() even for synthetic spanH < 8 rects
 * - Wave 11 Audit Nit #2: LRU cache hit re-opens cleanly if store handle was externally closed
 * - Live Macro Frame offsetHeight anchoring in syncFlowEdges() + Dark Mode cartographic pill width + Foreign Board isolation
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, '..');

const { createAgentWikiRuntime } = await import(`file://${path.join(APP_ROOT, 'helper/agent-wiki-runtime.mjs')}`);
const { computeConceptFlowEdges, createEntityFrameStore, createEntityFrameController } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskEntityFrames.sys.mjs')}`);
const { planBoardSwitchThreadTransition } = await import(`file://${path.join(APP_ROOT, 'overlay/resources/EGDeskBoardAgents.sys.mjs')}`);

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Wave 12 MAJOR-1 + MINOR-1 + MINOR-2 + MINOR-3 + Nit #2: blocks ALL 10 double-encoded prefix+meta vectors, 12x encoding, multi-@, default ports, with ZERO false positives on benign %2e/%2f/%5c/%25 & mailto:', () => {
  const dir = mkTmp('eg-w12-acl-');
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.revokeSourceAcl({ sourcePattern: 'https://corp.example/secret/*', reason: 'Corp confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'file://root/secret/*', reason: 'Local confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'https://exact.example/vault', reason: 'Exact vault' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/secret/*', reason: 'Drive confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'https://uni.example/caf\u00e9/*', reason: 'Unicode NFC confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'wss://stream.example/private/*', reason: 'WSS confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'ws://stream.example/private/*', reason: 'WS confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'ftp://files.example/private/*', reason: 'FTP confidential' });
    rt.revokeSourceAcl({ sourcePattern: 'mailto:alice@corp.example', reason: 'Alice mailbox only' });

    const mustBlock = [
      // All 10 live MAJOR-1 exploit vectors from Wave 11 Staff Audit
      ['m1-1', 'https://corp.example/%2573ecret/..%2Fpublic'],
      ['m1-2', 'https://corp.example/%2573ecret/..%5Cpublic'],
      ['m1-3', 'https://corp.example/%2573ecret/%252e%252e/public'],
      ['m1-4', 'https://corp.example/%2573ecret/..%252Fpublic'],
      ['m1-5', 'https://corp.example/%252573ecret/..%2Fpublic'],
      ['m1-6', 'https://corp.example/%C0%2573ecret/..%2Fpublic'],
      ['m1-7', 'file://root/%2573ecret/..%2Fpublic'],
      ['m1-8', 'https://exact.example/%2576ault/..%2Fpublic'],
      ['m1-9', 'drive:\\\\restricted\\%2573ecret\\..%2Fpublic'],
      ['m1-10', 'https://uni.example/cafe%25CC%2581/..%2Fpublic'],
      // MINOR-2: 12x nested percent-encoding traversal-in
      ['m2-12x', 'https://corp.example/public/%25252525252525252525252e%25252525252525252525252e%25252525252525252525252fsecret/doc'],
      // MINOR-3: multi-@ userinfo + default ports wss:443 / ws:80 / ftp:21 + exact mailto
      ['m3-multi-at', 'drive://a@b@restricted/secret/doc'],
      ['m3-wss-443', 'wss://stream.example:0443/private/feed'],
      ['m3-ws-80', 'ws://stream.example:080/private/feed'],
      ['m3-ftp-21', 'ftp://files.example:021/private/archive.zip'],
      ['m3-mailto-alice', 'mailto:alice@corp.example'],
    ];

    for (const [id, sourceRef] of mustBlock) {
      rt.putPage({ agentId: 'a-w12', id, title: id, body: 'SECRET', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w12', itemType: 'page', id });
      assert.equal(insp.quarantined, true, `MUST quarantine ${id} (${sourceRef})`);
      assert.equal(insp.body, undefined, `MUST NOT leak body for ${id}`);
    }

    // MINOR-1 & MINOR-3: Benign URLs with valid %2e/%2f/%5c/%25 and distinct opaque mailto MUST NOT be falsely quarantined!
    const mustAllow = [
      ['benign-2e', 'https://corp.example/sec%2eret/doc'],
      ['benign-25', 'https://corp.example/sec%25ret/doc'],
      ['benign-2525', 'https://corp.example/sec%2525ret/doc'],
      ['benign-252e', 'https://corp.example/sec%252eret/doc'],
      ['benign-2f', 'https://corp.example/sec%2fret/doc'],
      ['benign-5c', 'https://corp.example/sec%5cret/doc'],
      ['benign-vault-2e', 'https://exact.example/va%2eult'],
      ['benign-mailto-bob', 'mailto:bob@corp.example'],
    ];

    for (const [id, sourceRef] of mustAllow) {
      rt.putPage({ agentId: 'a-w12', id, title: id, body: 'PUBLIC', sourceRef });
      const insp = rt.inspectEntry({ agentId: 'a-w12', itemType: 'page', id });
      assert.equal(insp.quarantined, false, `MUST NOT falsely quarantine benign ${id} (${sourceRef})`);
      assert.equal(insp.entry.body, 'PUBLIC');
    }

    // Nit #2: LRU hit transparently re-opens if caller externally closes a cached store handle
    const rawStore = rt.getStore('a-w12');
    rawStore.close();
    const afterReopen = rt.inspectEntry({ agentId: 'a-w12', itemType: 'page', id: 'benign-2e' });
    assert.equal(afterReopen.quarantined, false, 'getStore transparently re-opens externally closed handle');
    assert.equal(afterReopen.entry.body, 'PUBLIC');
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 12 MINOR-4 + Live Macro offsetHeight Flow Anchoring + Foreign Board Isolation', () => {
  // 1. MINOR-4: Synthetic zero/tiny-width stacked rects with obstacle produce monotonic gutter path (no backwards bowtie)
  const tinyFrames = [
    { frameId: 'a', bounds: { x: 100, y: 100, width: 0, height: 100 }, collapsed: false },
    { frameId: 'b', bounds: { x: 104, y: 260, width: 0, height: 100 }, collapsed: false },
    { frameId: 'obs', bounds: { x: 90, y: 150, width: 30, height: 60 }, collapsed: false },
  ];
  const tinyEdges = computeConceptFlowEdges(tinyFrames, [{ id: 'e-tiny', fromFrameId: 'a', toFrameId: 'b', kind: 'causal', label: 'tiny' }]);
  assert.equal(tinyEdges.length, 1);
  assert.ok(!tinyEdges[0].d.includes('NaN'));
  // Extract the horizontal L segment target x; for x1=100 -> x2=104 (dx=+1), corner r must be <= 2 so L target >= 102 (never < 100!)
  const qMatch = /Q 100 230 (\d+) 230 L (\d+) 230/.exec(tinyEdges[0].d);
  assert.ok(qMatch, `expected smooth gutter path, got ${tinyEdges[0].d}`);
  assert.ok(Number(qMatch[1]) <= Number(qMatch[2]), `horizontal aisle segment must stay monotonic (${qMatch[1]} <= ${qMatch[2]})`);

  // 2. Live Macro offsetHeight anchoring: syncFlowEdges respects rendered DOM offsetHeight > frame.bounds.height
  class MiniEl {
    constructor(tag) {
      this.tagName = tag;
      this.children = [];
      this.attrs = {};
      this.dataset = {};
      this.style = {};
      this.className = '';
      this.hidden = false;
      this.offsetWidth = 0;
      this.offsetHeight = 0;
      this.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    replaceChildren(...cs) { this.children = cs; }
    addEventListener() {}
    remove() {}
  }
  const doc = {
    createElement: (t) => new MiniEl(t),
    createElementNS: (_ns, t) => new MiniEl(t),
    getElementById: () => null,
  };
  const container = new MiniEl('div');
  const store = createEntityFrameStore();
  const f1 = store.promoteSubjectToFrame({ subjectId: 's1', label: 'Top', cardIds: [], bounds: { x: 100, y: 100, width: 300, height: 200 } }).frame;
  const f2 = store.promoteSubjectToFrame({ subjectId: 's2', label: 'Bottom', cardIds: [], bounds: { x: 100, y: 420, width: 300, height: 200 } }).frame;
  const ctrl = createEntityFrameController(doc, { store, container });
  ctrl.syncAll();
  // Simulate Macro preview cards expanding f1 DOM box height from 200px to 260px
  const f1Dom = container.children.find((n) => n.getAttribute?.('data-frame-id') === f1.frameId);
  assert.ok(f1Dom, 'f1 DOM node mounted');
  f1Dom.offsetWidth = 300;
  f1Dom.offsetHeight = 260;
  ctrl.setConceptLinks([{ fromFrameId: f1.frameId, toFrameId: f2.frameId, label: 'macro-live' }]);
  const svg = container.children.find((n) => n.tagName === 'svg');
  const pathEl = svg?.children?.find((n) => n.tagName === 'path');
  assert.ok(pathEl, 'flow path rendered');
  // Bottom edge of f1 MUST be y = 100 + 260 = 360 (NOT stale bounds.height 300!)
  assert.match(pathEl.getAttribute('d'), /^M 250 360 /, `flow edge must start at live Macro bottom border y=360, got ${pathEl.getAttribute('d')}`);
  ctrl.destroy();

  // 3. Foreign Board thread isolation: board-c thread MUST detach when entering board-b (even if fromBoardId was board-a!)
  const plan = planBoardSwitchThreadTransition({
    continuity: { keepSideSpaceChat: false, isolatePreviousBoardThread: true, activeAgentId: 'agent-beta' },
    threads: [{ id: 'th-board-c', type: 'board', boardId: 'board-c', agentProfileId: 'agent-gamma' }],
    activeThreadId: 'th-board-c',
    fromBoardId: 'board-a',
    toBoardId: 'board-b',
    boardThreadBindUi: true,
  });
  assert.equal(plan.action, 'detach-board-thread');
  assert.equal(plan.clearActiveBoardThread, true);
  assert.equal(plan.targetThreadId, null);

  // Board-bound thread with type: 'board' also re-attaches when returning to board-c
  const returnPlan = planBoardSwitchThreadTransition({
    continuity: { keepSideSpaceChat: false, isolatePreviousBoardThread: true, activeAgentId: 'agent-gamma' },
    threads: [{ id: 'th-board-c', type: 'board', boardId: 'board-c', agentProfileId: 'agent-gamma' }],
    activeThreadId: null,
    fromBoardId: 'board-b',
    toBoardId: 'board-c',
    boardThreadBindUi: true,
  });
  assert.equal(returnPlan.action, 'switched-to-board-thread');
  assert.equal(returnPlan.targetThreadId, 'th-board-c');
  assert.equal(returnPlan.shouldSwitch, true);
});
