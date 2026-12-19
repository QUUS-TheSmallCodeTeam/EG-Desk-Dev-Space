import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createAgentWikiRuntime,
  createAgentWikiHttpHandler,
} from '../helper/agent-wiki-runtime.mjs';
import {
  evaluateResourceUtilization,
  buildSurplusSandboxLintPlan,
} from '../helper/resource-utilization.mjs';
import {
  BRIEF_MCP_TOOLS,
  createBriefMcpServer,
} from '../helper/egdesk-brief-mcp-core.mjs';
import {
  classifyKeycastTarget,
  createKeycastStateMachine,
  mountKeycastHud,
} from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import {
  createEntityFrameStore,
  createEntityFrameController,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  createVisualBriefHost,
} from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');

function makeTempDir(t, prefix = 'egdesk-wave5-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return dir;
}

function makeFakeElement(tag, attrs = {}) {
  const attrMap = new Map(Object.entries(attrs).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
  const children = [];
  const classes = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
  const listeners = new Map();
  let replaceCount = 0;
  const el = {
    tagName: String(tag).toUpperCase(),
    localName: String(tag).toLowerCase(),
    id: attrs.id || '',
    type: attrs.type || '',
    name: attrs.name || '',
    className: attrs.class || '',
    hidden: false,
    textContent: '',
    style: {},
    dataset: {},
    parentElement: null,
    parentNode: null,
    children,
    classList: {
      contains: (c) => String(el.className || '').split(/\s+/).includes(c),
      add: (c) => {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.add(c);
        el.className = [...set].join(' ');
      },
      remove: (c) => {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        set.delete(c);
        el.className = [...set].join(' ');
      },
      toggle: (c, force) => {
        const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        const next = force === undefined ? !set.has(c) : Boolean(force);
        if (next) set.add(c);
        else set.delete(c);
        el.className = [...set].join(' ');
        return next;
      },
    },
    getAttribute: (k) => {
      const key = String(k).toLowerCase();
      return attrMap.has(key) ? attrMap.get(key) : null;
    },
    setAttribute: (k, v) => { attrMap.set(String(k).toLowerCase(), String(v)); },
    removeAttribute: (k) => { attrMap.delete(String(k).toLowerCase()); },
    appendChild: (child) => {
      if (!child) return child;
      child.parentElement = el;
      child.parentNode = el;
      children.push(child);
      return child;
    },
    removeChild: (child) => {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      return child;
    },
    replaceChildren: (...next) => {
      replaceCount += 1;
      children.length = 0;
      for (const c of next) {
        if (c) {
          c.parentElement = el;
          c.parentNode = el;
          children.push(c);
        }
      }
    },
    getReplaceChildrenCount: () => replaceCount,
    remove: () => {
      if (el.parentElement) el.parentElement.removeChild(el);
    },
    querySelectorAll: (sel) => {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          const list = String(c.className || '').split(/\s+/).filter(Boolean);
          if (cls && (c.classList?.contains(cls) || list.includes(cls))) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector: (sel) => el.querySelectorAll(sel)[0] || null,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => {
      listeners.get(ev)?.delete(fn);
    },
    dispatchEvent: (ev) => {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
  };
  return el;
}

function makeFakeDoc() {
  const byId = new Map();
  const body = makeFakeElement('body');
  const listeners = new Map();
  return {
    body,
    documentElement: body,
    activeElement: body,
    hidden: false,
    createElement: (tag) => makeFakeElement(tag),
    createElementNS: (_ns, tag) => makeFakeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    registerById: (id, node) => { node.id = id; byId.set(id, node); },
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => { listeners.get(ev)?.delete(fn); },
    dispatch: (ev) => {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
  };
}

test('Audit #1 & #2 & #5 & #10: Agent Wiki Read-Time ACL on correct/org-share, secret guard on summary/source & token classes, listIndex kind+query+limit, persisted org ownership, URL case & loopback guard', async (t) => {
  const dataDir = makeTempDir(t, 'egdesk-w5-wiki-');
  const runtime = createAgentWikiRuntime({ dataDir });
  t.after(() => { try { runtime.close(); } catch {} });

  // #5: putPage succeeds when summary is omitted
  const created = runtime.putPage({
    agentId: 'egdesk-local',
    title: 'Payroll Architecture',
    kind: 'decision',
    body: 'Quarterly payroll ledger resides in shared drive.',
    sourceRef: 'https://Docs.Example.com/team/payroll.xlsx',
  });
  assert.equal(created.ok, true);
  assert.ok(created.page?.id);

  // #10: case-insensitive URL revocation blocks uppercase/mixed-case sourceRef
  runtime.revokeSourceAcl({ sourcePattern: 'https://docs.example.com/team/', reason: 'acl-tightened' });

  // #1: correctPage refuses quarantined page with 403 SOURCE_ACL_REVOKED (no exfiltration)
  assert.throws(
    () => runtime.correctPage({
      agentId: 'egdesk-local',
      pageId: created.page.id,
      reason: 'attempt-read-via-correct',
    }),
    (err) => err?.httpStatus === 403 && err?.code === 'SOURCE_ACL_REVOKED',
  );

  // #1: shareToOrg refuses quarantined page with 403 SOURCE_ACL_REVOKED
  assert.throws(
    () => runtime.shareToOrg({
      agentId: 'egdesk-local',
      orgId: 'org-alpha',
      itemType: 'page',
      id: created.page.id,
      approvedBy: 'owner',
    }),
    (err) => err?.httpStatus === 403 && err?.code === 'SOURCE_ACL_REVOKED',
  );

  // #2: ingestWorkflowEvent scans busEvent.summary & busEvent.source AND catches Bearer / AKIA / github_pat_
  const bearerTok = ['Bearer ', 'eyJhbGciOiJIUzI1NiJ9.payload123456.sig789'].join('');
  const awsTok = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
  const ghPat = ['github_', 'pat_', '11ABCDEF1234567890abcdef'].join('');

  const r1 = runtime.ingestWorkflowEvent({
    id: 'evt-secret-1',
    topic: 'file.changed',
    summary: `Updated header with ${bearerTok}`,
    source: 'file-watcher',
    payload: { path: '/workspace/notes.md' },
  });
  assert.equal(r1.skipped, true);
  assert.equal(r1.reason, 'SECRET_POLICY_VIOLATION');

  const r2 = runtime.ingestWorkflowEvent({
    id: 'evt-secret-2',
    topic: 'terminal.exit',
    summary: 'build finished',
    source: `env=${awsTok}`,
    payload: { command: 'npm test', exitCode: 0 },
  });
  assert.equal(r2.skipped, true);
  assert.equal(r2.reason, 'SECRET_POLICY_VIOLATION');

  const r3 = runtime.ingestWorkflowEvent({
    id: 'evt-secret-3',
    topic: 'browser.loaded',
    summary: `token=${ghPat}`,
    source: 'browser',
    payload: { url: 'https://example.org/docs' },
  });
  assert.equal(r3.skipped, true);
  assert.equal(r3.reason, 'SECRET_POLICY_VIOLATION');

  // #5: listIndex honors kind + query + applies limit AFTER filtering
  for (let i = 0; i < 6; i += 1) {
    runtime.putPage({
      agentId: 'egdesk-local',
      title: `Filler Note ${i}`,
      kind: 'note',
      body: `General filler content ${i}`,
      sourceRef: `file://notes/filler-${i}.md`,
    });
  }
  for (let i = 0; i < 4; i += 1) {
    runtime.putPage({
      agentId: 'egdesk-local',
      title: `Contract Decision ${i}`,
      kind: 'decision',
      body: `Signed vendor renewal clause ${i}`,
      sourceRef: `file://contracts/decision-${i}.md`,
    });
  }
  const filtered = runtime.listIndex({
    agentId: 'egdesk-local',
    kind: 'decision',
    query: 'contract',
    limit: 2,
  });
  assert.equal(filtered.items.length, 2, 'limit must apply after kind and query filtering');
  assert.ok(filtered.items.every((it) => it.kind === 'decision'));

  // #10: AGENT_ID_RE forbids colon
  assert.throws(
    () => runtime.putPage({ agentId: 'bad:agent', title: 'Bad', body: 'Should fail' }),
    (err) => err?.httpStatus === 400 || err?.code === 'AGENT_WIKI_INVALID_INPUT',
  );

  // #10: ownership persists across restart & refuses org -> personal downgrade
  const orgPage = runtime.putPage({
    agentId: 'team-finance',
    ownership: 'org',
    title: 'Org Expense Policy',
    kind: 'note',
    body: 'Receipts over 50k require manager signoff.',
    sourceRef: 'file://finance/policy.md',
  });
  assert.equal(orgPage.ok, true);
  runtime.close();

  const runtime2 = createAgentWikiRuntime({ dataDir });
  t.after(() => { try { runtime2.close(); } catch {} });
  assert.equal(runtime2.listIndex({ agentId: 'team-finance' }).ownership, 'org');

  const forgetRes = runtime2.forgetEntry({
    agentId: 'team-finance',
    ownership: 'personal',
    itemType: 'page',
    id: orgPage.page.id,
    reason: 'attempted-downgrade',
  });
  assert.equal(forgetRes.ownership, 'org', 'org agent must never downgrade to personal on forget');
  assert.equal(forgetRes.tombstoneRecorded, true);

  // #10: createAgentWikiHttpHandler supports defense-in-depth guard check
  let statusSeen = 0;
  let payloadSeen = null;
  const handler = createAgentWikiHttpHandler({
    runtime: runtime2,
    port: 39218,
    guard: () => false,
    send: (_res, code, body) => { statusSeen = code; payloadSeen = body; },
  });
  const handled = await handler({ method: 'GET', url: '/v1/agent-wiki/health' }, {}, new URL('http://127.0.0.1:39218/v1/agent-wiki/health'));
  assert.equal(handled, true);
  assert.equal(statusSeen, 403);
  assert.equal(payloadSeen?.code, 'LOOPBACK_REQUIRED');
});

test('Audit #6 & #12: resource-utilization paid-credit conservation guard, health.superseded.staleReferences path, and MCP labels/descriptions', async () => {
  const now = Date.parse('2026-12-12T04:00:00.000Z');
  const evaluation = evaluateResourceUtilization({
    nowMs: now,
    telemetry: {
      cpuLoadRatio: 0.15,
      memUsedRatio: 0.30,
      diskUsedRatio: 0.25,
      activeWorkers: 0,
      userForegroundActive: false,
    },
    quotas: [
      {
        engineId: 'paid-api',
        label: 'Paid API Credits',
        perishable: false,
        isPaidCredit: true,
        usedRatio: 0.40,
      },
      {
        engineId: 'claude-weekly',
        label: 'Claude Weekly',
        perishable: true,
        isPaidCredit: false,
        usedRatio: 0.20,
        resetsAtMs: now + 3 * 3600 * 1000,
      },
    ],
  });
  assert.equal(evaluation.hasPaidCreditPressure, true);
  const blockedPlan = buildSurplusSandboxLintPlan({
    evaluation,
    wikiHealth: {
      health: {
        expired: { count: 1 },
        superseded: { staleReferences: [{ from: 'p1', to: 'p0' }] },
      },
      quarantinedCount: 2,
      revokedRuleCount: 2,
    },
    policy: { autonomy: 'auto' },
  });
  assert.equal(blockedPlan.eligible, false);
  assert.ok(blockedPlan.blockedReasons.includes('conservation-required'));

  // Without paid credit pressure, staleReferences + revokedRuleCount surface properly with non-empty labels in MCP
  const freeEval = evaluateResourceUtilization({
    nowMs: now,
    telemetry: {
      cpuLoadRatio: 0.10,
      memUsedRatio: 0.25,
      diskUsedRatio: 0.20,
      activeWorkers: 0,
      userForegroundActive: false,
    },
    quotas: [
      {
        engineId: 'claude-weekly',
        label: 'Claude Weekly',
        perishable: true,
        isPaidCredit: false,
        usedRatio: 0.05,
        windowStartMs: now - 23.5 * 3600 * 1000,
        resetsAtMs: now + 30 * 60 * 1000,
      },
    ],
  });
  assert.equal(freeEval.hasPaidCreditPressure, false);
  const openPlan = buildSurplusSandboxLintPlan({
    evaluation: freeEval,
    wikiHealth: {
      health: {
        expired: { count: 1 },
        superseded: { staleReferences: [{ from: 'p1', to: 'p0' }] },
      },
      quarantinedCount: 2,
      revokedRuleCount: 2,
    },
    policy: { autonomy: 'auto' },
  });
  assert.equal(openPlan.eligible, true);
  assert.equal(openPlan.wikiSummary.staleRefsCount, 1);
  assert.equal(openPlan.wikiSummary.quarantinedCount, 2);
  assert.ok(openPlan.tasks.some((t) => t.id === 'agent-wiki-lint' && t.summary.includes('오래된 참조 1건')));

  // MCP tool call maps task.summary -> task.label cleanly
  const mcp = createBriefMcpServer({
    port: 39218,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        evaluation: freeEval,
        telemetry: {},
        quotas: [],
        backlog: {},
        policy: { autonomy: 'auto' },
        surplusSandboxPlan: openPlan,
      }),
    }),
  });
  const mcpRes = await mcp.callTool('egdesk_resource_utilization', {});
  assert.equal(Boolean(mcpRes.isError), false);
  const parsed = JSON.parse(mcpRes.content[0].text);
  assert.ok(parsed.surplusSandboxPlan.tasks.length >= 2);
  assert.ok(parsed.surplusSandboxPlan.tasks.every((task) => typeof task.label === 'string' && task.label.length > 0));

  // #12: MCP tool schema descriptions match 16 blocks + approvalSummary
  const templatesTool = BRIEF_MCP_TOOLS.find((x) => x.name === 'egdesk_brief_templates');
  const getTool = BRIEF_MCP_TOOLS.find((x) => x.name === 'egdesk_brief_get');
  assert.match(templatesTool.description, /16 visual block types/);
  assert.match(getTool.description, /approvalSummary/);
});

test('Audit #4: Input Keycast classifies plain canvas elements as none (Space/Tab/Arrows work) and catches Shadow DOM password inputs via composedPath', () => {
  const canvasDiv = makeFakeElement('div', { id: 'egd-canvas-layer', class: 'egd-canvas-layer' });
  assert.equal(classifyKeycastTarget(canvasDiv), 'none', 'plain div without contenteditable must be none');

  const ceEmpty = makeFakeElement('div', { contenteditable: '' });
  const ceTrue = makeFakeElement('div', { contenteditable: 'true' });
  const cePlain = makeFakeElement('div', { contenteditable: 'plaintext-only' });
  const ceFalse = makeFakeElement('div', { contenteditable: 'false' });
  assert.equal(classifyKeycastTarget(ceEmpty), 'editable');
  assert.equal(classifyKeycastTarget(ceTrue), 'editable');
  assert.equal(classifyKeycastTarget(cePlain), 'editable');
  assert.equal(classifyKeycastTarget(ceFalse), 'none');

  // Space, Tab, and ArrowRight emit chips on canvas!
  let now = 1000;
  const sm = createKeycastStateMachine({ now: () => now });
  sm.onKeyDown({ key: ' ', code: 'Space' }, { target: canvasDiv });
  assert.equal(sm.snapshot().some((c) => c.tokens.includes('Space')), true);
  sm.onKeyUp({ key: ' ', code: 'Space' });
  now += 200;
  sm.onKeyDown({ key: 'ArrowRight', code: 'ArrowRight' }, { target: canvasDiv });
  assert.equal(sm.snapshot().some((c) => c.tokens.includes('→')), true);

  // Shadow DOM password input via composedPath() must clear HUD & suppress all echo
  const doc = makeFakeDoc();
  const winListeners = new Map();
  const win = {
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, new Set());
      winListeners.get(ev).add(fn);
    },
    removeEventListener: (ev, fn) => { winListeners.get(ev)?.delete(fn); },
    setTimeout: () => 1,
    clearTimeout: () => {},
  };
  const hud = mountKeycastHud({ doc, win });
  const shadowHost = makeFakeElement('div', { id: 'shadow-auth-host' });
  const shadowPwd = makeFakeElement('input', { type: 'password' });
  const keydownHandlers = [...(winListeners.get('keydown') || [])];
  for (const fn of keydownHandlers) {
    fn({ key: 'k', code: 'KeyK', metaKey: true, target: canvasDiv, composedPath: () => [canvasDiv] });
  }
  assert.equal(hud.stateMachine.snapshot().length, 1);

  for (const fn of keydownHandlers) {
    fn({ key: 'a', code: 'KeyA', metaKey: true, target: shadowHost, composedPath: () => [shadowPwd, shadowHost] });
  }
  assert.equal(hud.stateMachine.snapshot().length, 0, 'Shadow DOM password via composedPath must clear & suppress HUD');
  hud.dispose();
});

test('Audit #7: EGDeskEntityFrames delegates conceptLinks to store, unhides Macro-folded cards on unbind/remove/destroy, preserves summary, and avoids 60fps DOM thrashing', () => {
  const doc = makeFakeDoc();
  const container = makeFakeElement('div', { id: 'egd-entity-frames-layer' });
  doc.body.appendChild(container);
  const c1 = makeFakeElement('div', { id: 'card-1', class: 'egd-browser-card' });
  const c2 = makeFakeElement('div', { id: 'card-2', class: 'egd-file-card' });
  doc.registerById('card-1', c1);
  doc.registerById('card-2', c2);

  const rects = new Map([
    ['card-1', { x: 100, y: 100, width: 320, height: 220 }],
    ['card-2', { x: 460, y: 100, width: 320, height: 220 }],
  ]);
  const store = createEntityFrameStore({
    getCardRect: (id) => rects.get(id) || null,
  });
  const visibilityEvents = [];
  const controller = createEntityFrameController(doc, {
    store,
    container,
    autoMacroFold: true,
    onCardVisibilityChange: (cid, hidden) => {
      visibilityEvents.push({ cid, hidden });
    },
  });

  const f1 = store.promoteSubjectToFrame({
    subjectId: 'subj-a',
    label: 'Concept A',
    cardIds: ['card-1', 'card-2'],
    factSummary: 'Key architecture summary',
  }).frame;
  const f2 = store.promoteSubjectToFrame({
    subjectId: 'subj-b',
    label: 'Concept B',
    cardIds: [],
    origin: { x: 900, y: 100 },
  }).frame;
  controller.syncAll();

  // Delegate conceptLinks to store (no stale shadow copy after store.removeFrame / hydrate)
  controller.setConceptLinks([{ fromFrameId: f1.frameId, toFrameId: f2.frameId, label: 'feeds' }]);
  assert.equal(controller.getConceptLinks().length, 1);
  store.removeFrame(f2.frameId);
  assert.equal(controller.getConceptLinks().length, 0, 'removing target frame in store immediately prunes controller links');

  // Enter Macro zoom -> hides c1 & c2, keeps summary visible on subsequent syncFrame
  controller.syncZoomLod(0.45);
  assert.ok(visibilityEvents.some((e) => e.cid === 'card-1' && e.hidden === true));
  assert.ok(visibilityEvents.some((e) => e.cid === 'card-2' && e.hidden === true));

  const frameRoot = container.querySelector('.egd-entity-frame');
  const macroStack = frameRoot.querySelector('.egd-entity-frame-macro-stack');
  const summaryEl = frameRoot.querySelector('.egd-entity-frame-summary');
  assert.equal(summaryEl.hidden, false);

  // syncFrame while Macro-folded preserves summary visibility
  controller.syncFrame(f1.frameId);
  assert.equal(summaryEl.hidden, false, 'syncFrame must preserve Macro summary visibility');

  // 10 repeated pan frames at same zoom must NOT rebuild macroStackEl DOM
  const beforeCount = macroStack.getReplaceChildrenCount();
  for (let i = 0; i < 10; i += 1) controller.syncZoomLod(0.45);
  assert.equal(macroStack.getReplaceChildrenCount(), beforeCount, 'unchanged zoom/membership must not thrash macroStack DOM');

  // Unbinding card-1 while Macro-folded immediately restores card-1 visibility
  store.unbindCardFromFrame(f1.frameId, 'card-1');
  controller.syncZoomLod(0.45);
  assert.ok(visibilityEvents.some((e) => e.cid === 'card-1' && e.hidden === false), 'unbound card must unhide immediately');

  // destroy() restores remaining Macro-folded card-2 visibility
  controller.destroy();
  assert.ok(visibilityEvents.some((e) => e.cid === 'card-2' && e.hidden === false), 'destroy must unhide remaining Macro-folded cards');
});

test('Audit #9: VisualBriefHost handleApprovalDecision refuses already-decided receipts, rolls back on 409/error, and reconciles res.brief', async () => {
  const sampleBrief = {
    id: 'brief-w5-1',
    title: 'Send Vendor Quote',
    blocks: [
      {
        id: 'app-1',
        type: 'approval-receipt',
        requestId: 'req-1',
        title: 'Send email to vendor',
        actionSummary: 'Send quote PDF to vendor contact',
        targetArtifact: { kind: 'email', label: 'Vendor Quote' },
        status: 'pending',
      },
    ],
  };

  let mode = 'reject409';
  let currentRenderedBrief = null;
  const fakeDoc = makeFakeDoc();
  const fakeSideDock = {
    mountCustomTab: () => true,
    unmountCustomTab: () => true,
    openTab: () => true,
    activateTab: () => true,
    closeTab: () => true,
    hasTab: () => true,
    isOpen: () => true,
  };
  const host = createVisualBriefHost({
    document: fakeDoc,
    getSideDock: () => fakeSideDock,
    renderer: {
      createVisualBriefView: (_doc, opts) => {
        if (opts?.brief) currentRenderedBrief = opts.brief;
        const viewEl = makeFakeElement('div', { class: 'egd-vbrief-view' });
        return {
          ok: true,
          brief: opts?.brief || sampleBrief,
          element: viewEl,
          updateBrief: (nextBrief) => {
            currentRenderedBrief = nextBrief;
            return { ok: true, brief: nextBrief };
          },
          setHostMode: () => {},
          setSpatialExpanded: () => {},
          dispose: () => {},
        };
      },
      resolveBriefTargetCard: () => null,
    },
    fetchJson: async (route) => {
      if (route.endsWith('/approval')) {
        if (mode === 'reject409') return { ok: false, status: 409, code: 'ALREADY_DECIDED' };
        if (mode === 'throw') throw new Error('network down');
        return {
          ok: true,
          brief: {
            ...sampleBrief,
            blocks: [{ ...sampleBrief.blocks[0], status: 'approved', decidedAt: 999999 }],
          },
        };
      }
      return { ok: true, briefs: [sampleBrief] };
    },
  });

  const pres = host.present(sampleBrief);
  assert.equal(pres.ok, true);
  assert.equal(host.getActive()?.id, 'brief-w5-1');

  // 409 rejection must roll back optimistic status to pending
  const res409 = await host.updateApprovalReceipt({ briefId: 'brief-w5-1', blockId: 'app-1', decision: 'approved' });
  assert.equal(res409, false);
  assert.equal(host.getActive().blocks[0].status, 'pending');

  // Thrown error must roll back optimistic status to pending
  mode = 'throw';
  const resErr = await host.updateApprovalReceipt({ briefId: 'brief-w5-1', blockId: 'app-1', decision: 'cancelled' });
  assert.equal(resErr, false);
  assert.equal(host.getActive().blocks[0].status, 'pending');

  // Success reconciles server brief and refuses subsequent flip
  mode = 'ok';
  const resOk = await host.updateApprovalReceipt({ briefId: 'brief-w5-1', blockId: 'app-1', decision: 'approved' });
  assert.equal(resOk, true);
  assert.equal(host.getActive().blocks[0].status, 'approved');

  const flipAttempt = await host.updateApprovalReceipt({ briefId: 'brief-w5-1', blockId: 'app-1', decision: 'cancelled' });
  assert.equal(flipAttempt, false, 'already-decided receipt must refuse local flip');
  assert.equal(host.getActive().blocks[0].status, 'approved');
  host.dispose();
});

test('Audit #3, #8, #11: Surface & Ontology static contracts (ACL cache invalidation, revision history.chain, staleReferences, wiki exit, 2-arg beginAgentCardWork, keycast reset)', () => {
  const ontoSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs'), 'utf8');
  assert.match(ontoSrc, /v2\.agentWikiDetailCache = \{\}/, 'triggerAgentWikiLoad invalidates detail cache');
  assert.match(ontoSrc, /health\?\.superseded\?\.staleReferences\?\.length/, 'staleCount reads health.superseded.staleReferences');
  assert.match(ontoSrc, /detailData\?\.history\?\.chain/, 'revCount reads detailData.history.chain');
  assert.match(ontoSrc, /cancelAgentWikiPending/, 'tab switch cancels pending wiki timers and loads');
  assert.match(ontoSrc, /v2\.agentWikiEditSavingId/, 'inline edit Save has in-flight double-submit guard');

  const surfaceSrc = fs.readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.match(surfaceSrc, /v2\.viewMode !== 'wiki'/, 'isOntologyVisualGraphView excludes wiki mode');
  assert.match(surfaceSrc, /beginAgentCardWork: \(firstArg, extra\) => agentCameraFollowInstance\.beginAgentCardWork\(firstArg, extra\)/);
  assert.match(surfaceSrc, /if \(typeof saveKeycastMode === 'function'\) saveKeycastMode\('off'\)/);
});
