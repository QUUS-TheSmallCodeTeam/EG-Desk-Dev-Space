// Wave 8 Audit Hardening Regression Suite - locks all 17 Staff Code & Security Auditor
// findings (4 Critical, 9 Major, 4 Minor) plus 120Hz Keycast render memoization.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentWikiRuntime, containsTechnicalSecret } from '../helper/agent-wiki-runtime.mjs';
import { buildSurplusSandboxLintPlan } from '../helper/resource-utilization.mjs';
import {
  classifyKeycastTarget,
  createKeycastStateMachine,
  mountKeycastHud,
} from '../overlay/resources/EGDeskInputKeycast.sys.mjs';
import {
  createEntityFrameStore,
  createEntityFrameController,
  computeConceptFlowEdges,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import {
  resolveBoardSwitchAgentContinuity,
  planBoardSwitchThreadTransition,
} from '../overlay/resources/EGDeskBoardAgents.sys.mjs';
import { createVisualBriefHost } from '../overlay/resources/EGDeskVisualBriefHost.sys.mjs';
import { createSpatialBriefController } from '../overlay/resources/EGDeskBriefSpatialCanvas.sys.mjs';
import {
  createSeededRng,
  generateSeededChaosSchedule,
  evaluateChaosInvariantLedger,
} from './chaos-action-interleaver.mjs';

const SURFACE_JS = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const ONTO_SURFACE_JS = fs.readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
const ZOOM_DOC = fs.readFileSync(new URL('../docs/design/EGDESK_SEMANTIC_METAPHOR_ZOOM.md', import.meta.url), 'utf8');

function makeTempDir(prefix = 'egdesk-wave8-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeMiniDoc() {
  const mkNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    const classes = new Set();
    let hidden = false;
    let textContent = '';
    const node = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      style: {},
      dataset: {},
      children,
      childNodes: children,
      get firstChild() { return children[0] || null; },
      get hidden() { return hidden; },
      set hidden(v) { hidden = Boolean(v); },
      get textContent() { return textContent; },
      set textContent(v) { textContent = String(v ?? ''); },
      className: '',
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: (c) => { c.parentElement = node; c.parentNode = node; children.push(c); return c; },
      removeChild: (c) => { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); },
      replaceChildren: (...ns) => { children.length = 0; for (const n of ns) node.appendChild(n); },
      remove: () => { if (node.parentNode) node.parentNode.removeChild(node); },
      addEventListener: (t, fn) => { const s = listeners.get(t) || []; s.push(fn); listeners.set(t, s); },
      removeEventListener: (t, fn) => { const s = listeners.get(t) || []; const i = s.indexOf(fn); if (i >= 0) s.splice(i, 1); },
      dispatchEvent: (ev) => { for (const fn of listeners.get(ev.type) || []) fn(ev); },
      querySelector: (sel) => {
        const match = (n) => {
          if (sel.startsWith('[data-testid=')) {
            const want = sel.slice(14, -2);
            if (n.getAttribute('data-testid') === want || n.dataset?.testid === want) return n;
          }
          if (sel.startsWith('.') && String(n.className || '').includes(sel.slice(1))) return n;
          for (const ch of n.children || []) { const r = match(ch); if (r) return r; }
          return null;
        };
        return match(node);
      },
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180 }),
      isConnected: true,
    };
    return node;
  };
  const root = mkNode('div');
  const winListeners = new Map();
  const doc = {
    documentElement: root,
    body: root,
    hidden: false,
    activeElement: null,
    createElement: (tag) => mkNode(tag),
    createElementNS: (_ns, tag) => mkNode(tag),
    getElementById: () => null,
    addEventListener: (t, fn) => { const s = winListeners.get(`doc:${t}`) || []; s.push(fn); winListeners.set(`doc:${t}`, s); },
    removeEventListener: (t, fn) => { const s = winListeners.get(`doc:${t}`) || []; const i = s.indexOf(fn); if (i >= 0) s.splice(i, 1); },
  };
  const win = {
    addEventListener: (t, fn) => { const s = winListeners.get(`win:${t}`) || []; s.push(fn); winListeners.set(`win:${t}`, s); },
    removeEventListener: (t, fn) => { const s = winListeners.get(`win:${t}`) || []; const i = s.indexOf(fn); if (i >= 0) s.splice(i, 1); },
    emit: (t, ev) => { for (const fn of winListeners.get(`win:${t}`) || []) fn(ev); },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  return { doc, win, root };
}

test('Audit #1 & #8 & #15: deskRevealZoomStep no ReferenceError, Cmd+K deep shadow/focus guard, agenda switcher maximized parity', () => {
  const zoomStepStart = SURFACE_JS.indexOf('function deskRevealZoomStep(');
  const zoomStepEnd = SURFACE_JS.indexOf('function deskRevealHandleEscape(', zoomStepStart);
  assert.ok(zoomStepStart > 0 && zoomStepEnd > zoomStepStart);
  const zoomStepBody = SURFACE_JS.slice(zoomStepStart, zoomStepEnd);
  assert.doesNotMatch(zoomStepBody, /Boolean\(commitOnDone/, 'deskRevealZoomStep must not reference out-of-scope commitOnDone/returnToFocus');
  assert.match(zoomStepBody, /deskReveal\.exiting = false;/, 'deskRevealZoomStep clears deskReveal.exiting cleanly');
  assert.match(SURFACE_JS, /const deskReveal = \{\s*enabled: false,\s*active: false,\s*exiting: false,/, 'deskReveal initializes exiting: false');

  const cmdkStart = SURFACE_JS.indexOf('function installRailSearchShortcut()');
  const cmdkEnd = SURFACE_JS.indexOf('function closeAgendaSwitcher(', cmdkStart);
  const cmdkBody = SURFACE_JS.slice(cmdkStart, cmdkEnd);
  assert.match(cmdkBody, /state\.cardFullscreen\?\.mode === 'focus'/, 'Cmd+K blocks Focus mode explicitly');
  assert.match(cmdkBody, /anchorRect\.width === 0 \|\| anchorRect\.height === 0/, 'Cmd+K checks width===0 || height===0');
  assert.match(cmdkBody, /originalTarget|shadowRoot\?\.activeElement/, 'Cmd+K penetrates Shadow DOM active targets');

  const agendaStart = SURFACE_JS.indexOf('function toggleAgendaSwitcher(');
  const agendaBody = SURFACE_JS.slice(agendaStart, agendaStart + 500);
  assert.match(agendaBody, /state\.cardFullscreen\?\.mode === 'focus' \|\| state\.surface\?\.initialBrowserFocus/, 'Agenda switcher allows maximized mode while guarding Focus mode');
});

test('Audit #2, #3, #5, #6, #13, #17: Agent Wiki security, org downgrade lock, itemType null guard, ACL history/health/URI, secrets, stateEpoch', () => {
  const dir = makeTempDir();
  try {
    let rt = createAgentWikiRuntime({ dataDir: dir });

    // #2: org -> personal downgrade blocked even via putPage / null / "" / org-* prefix
    rt.putPage({ agentId: 'team-fin', ownership: 'org', id: 'p-org', title: '재무 규정', body: '조직 관리 대상' });
    rt.putPage({ agentId: 'team-fin', ownership: 'personal', id: 'p-org-2', title: '다운그레이드 시도', body: '무시되어야 함' });
    rt.putPage({ agentId: 'team-fin', ownership: null, id: 'p-org-3', title: '널 소유권 시도', body: '무시되어야 함' });
    rt.putPage({ agentId: 'org-legal', ownership: 'personal', id: 'p-legal', title: '법무 규정', body: 'org- 접두사 보호' });
    const f1 = rt.forgetEntry({ agentId: 'team-fin', ownership: 'personal', itemType: 'page', id: 'p-org' });
    assert.equal(f1.ownership, 'org');
    assert.equal(f1.tombstoneRecorded, true);
    const f2 = rt.forgetEntry({ agentId: 'org-legal', ownership: 'personal', itemType: 'page', id: 'p-legal' });
    assert.equal(f2.ownership, 'org');
    assert.equal(f2.tombstoneRecorded, true);

    // #3: itemType: null type-confusion bypass blocked; invalid itemType rejected
    const evRes = rt.ingestWorkflowEvent({
      id: 'evt-secret-1',
      topic: 'file.changed',
      summary: '비공개 폴더 수정',
      payload: { rootId: 'r1', relativePath: 'secret/payroll.csv' },
    });
    const evId = evRes.event.eventId || evRes.event.id;
    rt.putPage({ id: evId, title: '동일 PK 공개 페이지', body: '공개 내용', sourceRef: 'https://public.example/ok' });
    rt.revokeSourceAcl({ sourcePattern: 'file://r1/secret/*' });
    // Calling shareToOrg with itemType: null must normalize to 'page' (NOT confuse to revoked event!)
    const sharedPage = rt.shareToOrg({ orgId: 'org-1', itemType: null, id: evId, reason: '' });
    assert.equal(sharedPage.ok, true);
    assert.equal(sharedPage.shared.itemType, 'page');
    // Explicitly trying to share the revoked event MUST throw 403 SOURCE_ACL_REVOKED
    assert.throws(() => rt.shareToOrg({ orgId: 'org-1', itemType: 'event', id: evId }), (e) => e.code === 'SOURCE_ACL_REVOKED');
    assert.throws(() => rt.shareToOrg({ orgId: 'org-1', itemType: 'bogus', id: evId }), (e) => e.code === 'AGENT_WIKI_INVALID_INPUT');

    // #5: URI normalization (default port, dot-segments, percent encoding) + history/health ACL filtering
    rt.putPage({ id: 'p-revoked-uri', title: '기밀 문서', body: '절대 노출 금지', sourceRef: 'HTTPS://Docs.Example.COM:443/ok/../%74eam/secret.md' });
    rt.putPage({
      id: 'p-public-linker',
      title: '공개 요약',
      body: '링크 테스트',
      sourceRef: 'https://public.example/doc',
      links: [{ type: 'supersedes', to: 'p-revoked-uri' }],
    });
    rt.revokeSourceAcl({ sourcePattern: 'https://docs.example.com/team/*' });
    const inspectedRevoked = rt.inspectEntry({ itemType: 'page', id: 'p-revoked-uri' });
    assert.equal(inspectedRevoked.quarantined, true);
    const inspectedPublic = rt.inspectEntry({ itemType: 'page', id: 'p-public-linker' });
    assert.equal(inspectedPublic.quarantined, false);
    const leakedInChain = JSON.stringify(inspectedPublic.history || {}).includes('p-revoked-uri');
    assert.equal(leakedInChain, false, 'Revoked page must NOT leak through inspectEntry history.chain');
    const health = rt.getHealth();
    assert.ok(health.quarantinedCount >= 2);
    const healthJson = JSON.stringify(health.health || {});
    assert.equal(healthJson.includes('p-revoked-uri'), false, 'Revoked page ID must NOT leak in getHealth()');

    // #17: case-normalized grantSourceAcl removes revoked rule + surplus plan uses quarantinedCount
    const grantRes = rt.grantSourceAcl({ sourcePattern: 'HTTPS://DOCS.EXAMPLE.COM:443/team/*' });
    assert.equal(grantRes.restoredCount, 1);
    const plan = buildSurplusSandboxLintPlan({
      evaluation: { physicalLoad: 0.2, expiryPressure: 0.8, depletionRisk: 0.1, hasPaidCreditPressure: false, shouldPauseBackground: false },
      wikiHealth: { aclEpoch: 2, revokedRuleCount: 9, quarantinedCount: 0, health: { expired: { count: 0 }, superseded: { staleReferences: [] } } },
    });
    assert.equal(plan.wikiSummary.quarantinedCount, 0, 'Must not conflate revokedRuleCount with quarantinedCount');

    // #6: object keys, key=value pairs, Bearer trailing hyphen, correctPage/shareToOrg fields
    const syntheticSkKey = ['sk', '1234567890abcdefghijkl'].join('-');
    assert.equal(containsTechnicalSecret({ password: 'MySuperSecretPassword123' }), true);
    assert.equal(containsTechnicalSecret({ aws_secret_access_key: 'wJalrXUtnFEMI/K7MDENG' }), true);
    assert.equal(containsTechnicalSecret({ [syntheticSkKey]: true }), true);
    assert.equal(containsTechnicalSecret('Authorization: Bearer abcdef0123456789-'), true);
    assert.throws(() => rt.correctPage({ pageId: 'p-public-linker', correctedBy: syntheticSkKey, body: 'ok' }), (e) => e.code === 'SECRET_POLICY_VIOLATION');
    assert.throws(() => rt.shareToOrg({ orgId: 'org-1', itemType: 'page', id: 'p-public-linker', reason: 'Bearer abcdef0123456789-' }), (e) => e.code === 'SECRET_POLICY_VIOLATION');

    // #13: failed putPage does NOT advance stateEpoch; cross-agent entryEpochs do not collide; SQLite observedEpoch survives state-epoch.json deletion
    const epBeforeFail = rt.getStateEpoch().stateEpoch;
    assert.throws(() => rt.putPage({ title: '', body: '' }));
    assert.equal(rt.getStateEpoch().stateEpoch, epBeforeFail, 'Failed putPage validation must not bump stateEpoch');

    rt.putPage({ agentId: 'agent-a', id: 'shared-id', title: 'A 페이지', body: 'A 내용' });
    const epA = rt.inspectEntry({ agentId: 'agent-a', itemType: 'page', id: 'shared-id' }).entryEpoch;
    rt.putPage({ agentId: 'agent-b', id: 'shared-id', title: 'B 페이지', body: 'B 내용' });
    rt.forgetEntry({ agentId: 'agent-b', itemType: 'page', id: 'shared-id' });
    const inspAAfterBForget = rt.inspectEntry({ agentId: 'agent-a', itemType: 'page', id: 'shared-id' });
    assert.equal(inspAAfterBForget.entryEpoch, epA, 'Agent B forgetting same id must not erase Agent A entryEpoch');
    assert.equal(inspAAfterBForget.freshness, 'epoch-behind');

    rt.close();
    // Delete state-epoch.json and verify SQLite provenance.observedEpoch fallback survives!
    fs.rmSync(path.join(dir, 'agent-wiki', 'state-epoch.json'), { force: true });
    rt = createAgentWikiRuntime({ dataDir: dir });
    const inspAfterEpochLoss = rt.inspectEntry({ agentId: 'agent-a', itemType: 'page', id: 'shared-id' });
    assert.equal(inspAfterEpochLoss.entryEpoch, epA, 'SQLite provenance.observedEpoch must survive state-epoch.json loss');
    rt.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit #4 & #10: Spatial Canvas approval POSTs to bridge, rolls back DOM + Host on failure, and clearActivePresentation fires onTourEnd + fresh post-unfold geometry', async () => {
  const { doc, win } = makeMiniDoc();
  let fetchCalls = [];
  let shouldFailFetch = false;
  let tourEndFired = 0;
  let beforeSpotlightMetas = [];
  let lastCameraRect = null;
  let unfolded = false;

  const sampleBrief = {
    id: 'brief-audit-4',
    title: '승인 테스트 브리프',
    displayMode: 'spatial-canvas',
    blocks: [
      {
        id: 'blk-appr',
        type: 'approval-receipt',
        actionType: 'external-post',
        headline: '외부 전송 승인',
        targetLabel: '파트너 포털',
        previewLines: ['항목 1'],
        status: 'pending',
        requestId: 'req-4',
      },
    ],
  };

  let spatialCtrl = null;
  const host = createVisualBriefHost({
    document: doc,
    window: win,
    listCanvasCards: () => [{
      id: 'card-inside-frame',
      isConnected: true,
      className: 'egd-memo-card',
      classList: { contains: () => false, add: () => {}, remove: () => {} },
      dataset: {},
      appendChild: () => {},
    }],
    getCardGeometry: () => (unfolded ? { x: 100, y: 100, width: 480, height: 320 } : { x: 100, y: 100, width: 120, height: 40 }),
    setCamera: (cam) => { lastCameraRect = cam; },
    beforeSpotlightCard: (_card, meta) => {
      beforeSpotlightMetas.push(meta);
      unfolded = true;
    },
    onTourEnd: () => { tourEndFired += 1; },
    fetchJson: async (url, opts) => {
      fetchCalls.push({ url, opts });
      if (shouldFailFetch) return { ok: false, status: 500 };
      const updated = structuredClone(sampleBrief);
      updated.blocks[0].status = opts.body.decision;
      return { ok: true, brief: updated };
    },
  });

  await host.present(sampleBrief);
  // Mount Spatial Canvas sharing the exact brief object from host.getActive()
  spatialCtrl = createSpatialBriefController({
    document: doc,
    window: win,
    worldLayer: doc.documentElement,
    onApprovalDecision: (change) => host.updateApprovalReceipt(change),
  });
  spatialCtrl.expand(host.getActive());
  const approveBtn = doc.documentElement.querySelector('[data-testid="brief-approval-approve"]');
  assert.ok(approveBtn, 'Spatial Canvas approval button rendered');

  // First test failure -> rollback MUST revert Spatial Canvas DOM AND Host cache!
  shouldFailFetch = true;
  approveBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCalls.length, 1, 'Spatial Canvas approval click MUST invoke fetchJson even when sharing activeBrief reference');
  assert.equal(host.getActive().blocks[0].status, 'pending', 'Host cache rolled back to pending');
  assert.equal(approveBtn.disabled, false, 'Spatial Canvas approve button re-enabled after rollback');

  // Now test success -> POSTs and updates status
  shouldFailFetch = false;
  approveBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCalls.length, 2);
  assert.equal(host.getActive().blocks[0].status, 'approved');

  // Standalone spotlight -> passes { tourActive: false } & computes post-unfold geometry (not collapsed 120x40!)
  host.spotlight({ cardId: 'card-inside-frame' });
  assert.equal(beforeSpotlightMetas.at(-1)?.tourActive, false);
  assert.ok(lastCameraRect && lastCameraRect.zoom < 2, 'Camera targeted unfolded 480x320 rect, not tiny 120x40 collapsed rect');

  // Active tour + dispose() -> MUST fire onTourEnd exactly once!
  const beforeEndCount = tourEndFired;
  host.spotlight({ cardId: 'card-inside-frame' }, {
    callout: '투어 진행 중',
    stepIndex: 0,
    totalSteps: 2,
    nextStep: () => {},
  });
  assert.equal(beforeSpotlightMetas.at(-1)?.tourActive, true);
  host.dispose();
  assert.equal(tourEndFired, beforeEndCount + 1, 'dispose() during active tour MUST fire onTourEnd');
});

test('Audit #7: Keycast treats <browser>/<iframe> as editable, penetrates originalTarget, catches contenteditable secrets, and memoizes 120Hz drags', () => {
  assert.equal(classifyKeycastTarget({ tagName: 'browser', localName: 'browser' }), 'editable');
  assert.equal(classifyKeycastTarget({ tagName: 'IFRAME', localName: 'iframe' }), 'editable');
  assert.equal(classifyKeycastTarget({
    tagName: 'DIV',
    isContentEditable: true,
    getAttribute: (k) => (k === 'aria-label' ? 'API Token input' : null),
  }), 'sensitive');

  const sm = createKeycastStateMachine();
  const browserNode = { tagName: 'browser', localName: 'browser' };
  const shiftedPwd = sm.onKeyDown({ key: 'P', code: 'KeyP', shiftKey: true }, { target: browserNode });
  assert.equal(shiftedPwd.suppressed, true, 'Shift+letter inside <browser> must NOT echo');
  const cmdCombo = sm.onKeyDown({ key: 'k', code: 'KeyK', metaKey: true }, { target: browserNode });
  assert.equal(cmdCombo.suppressed, false, 'Cmd+K inside <browser> still shows');

  const { doc, win } = makeMiniDoc();
  let replaceCount = 0;
  const hud = mountKeycastHud({ doc, win });
  const origReplace = hud.element.replaceChildren;
  hud.element.replaceChildren = (...args) => { replaceCount += 1; return origReplace(...args); };
  win.emit('keydown', { key: 'Shift', code: 'ShiftLeft', shiftKey: true, target: doc.documentElement });
  win.emit('pointerdown', { button: 0, clientX: 10, clientY: 10, shiftKey: true, target: doc.documentElement });
  const countAfterDown = replaceCount;
  for (let i = 0; i < 30; i += 1) {
    win.emit('pointermove', { clientX: 20 + i * 2, clientY: 10, shiftKey: true, target: doc.documentElement });
  }
  assert.ok(replaceCount <= countAfterDown + 2, `120Hz drag should not reallocate DOM per frame (got ${replaceCount - countAfterDown} renders for 30 moves)`);
  hud.dispose();
});

test('Audit #9, #11, #12, #14, #16: Ontology save re-enable, EntityFrames unstrand + diagonal edges, Board C isolation, Chaos NaN guard, Doc thresholds', () => {
  // #9: Ontology save clears agentWikiEditSavingId before rendering error & guards inspectGen
  assert.match(ONTO_SURFACE_JS, /if \(v2\.agentWikiEditSavingId === entryId\) v2\.agentWikiEditSavingId = null;\s*if \(v2\.viewMode !== 'wiki' \|\| stage\.isConnected === false\) return;/);
  assert.match(ONTO_SURFACE_JS, /v2\.agentWikiInspectGen/);
  assert.match(ONTO_SURFACE_JS, /state: 'error', entryId/);

  // #11: EntityFrames macro-folded detach + toggleCollapse never strands hidden cards
  const { doc } = makeMiniDoc();
  const vis = new Map([['c1', false], ['c2', false]]);
  const store = createEntityFrameStore();
  const ctrl = createEntityFrameController(doc, {
    store,
    container: doc.documentElement,
    autoMacroFold: true,
    onCardVisibilityChange: (cid, hidden) => { vis.set(cid, Boolean(hidden)); },
  });
  const f1 = store.promoteSubjectToFrame({ subjectId: 's1', label: 'F1', cardIds: ['c1'], bounds: { x: 0, y: 0, width: 300, height: 200 } }).frame;
  const f2 = store.promoteSubjectToFrame({ subjectId: 's2', label: 'F2', cardIds: ['c2'], bounds: { x: 500, y: 0, width: 300, height: 200 } }).frame;
  ctrl.syncAll();
  ctrl.syncZoomLod(0.45);
  assert.equal(vis.get('c1'), true);
  // Move c1 to f2 and immediately collapse f1 -> c1 must be reconciled, and c2 must never be stranded
  ctrl.adoptCardIntoFrame(f2.frameId, 'c1');
  ctrl.toggleCollapse(f1.frameId, true);
  ctrl.togglePinOpen(f2.frameId, true);
  assert.equal(vis.get('c1'), false, 'Moved card c1 must not stay stranded hidden');
  assert.equal(vis.get('c2'), false);
  ctrl.destroy();

  // #11b: Diagonal frames with tiny hGap (5px) & huge vGap (260px) route vertically (not stabbing horizontally!)
  const diagEdges = computeConceptFlowEdges(
    [
      { frameId: 'fa', bounds: { x: 0, y: 0, width: 300, height: 150 }, collapsed: false },
      { frameId: 'fb', bounds: { x: 305, y: 410, width: 300, height: 150 }, collapsed: false },
    ],
    [{ fromFrameId: 'fa', toFrameId: 'fb', label: '대각' }],
  );
  assert.equal(diagEdges.length, 1);
  assert.equal(diagEdges[0].from.y, 150, 'Should exit bottom of frame A through open 260px vertical gap');
  assert.equal(diagEdges[0].to.y, 410, 'Should enter top of frame B');

  // #11b: Identical-center overlapping frames produce non-zero-width graceful arc
  const overlapEdges = computeConceptFlowEdges(
    [
      { frameId: 'fa', bounds: { x: 100, y: 100, width: 300, height: 200 }, collapsed: false },
      { frameId: 'fb', bounds: { x: 100, y: 100, width: 300, height: 200 }, collapsed: false },
    ],
    [{ fromFrameId: 'fa', toFrameId: 'fb', label: '겹침' }],
  );
  assert.ok(Math.abs(overlapEdges[0].to.x - overlapEdges[0].from.x) >= 40, 'Identical overlapping frames must not collapse to 0-width spike');

  // #12: Board A -> Board B never leaks Board C's thread; detaches Board A thread when no personal DM exists
  const continuity = resolveBoardSwitchAgentContinuity({
    fromBoard: { boardId: 'board-a', source: { agenda: { agents: [{ profileId: 'agent-a', scope: 'board' }] } } },
    toBoard: { boardId: 'board-b', source: { agenda: { agents: [{ profileId: 'agent-b', scope: 'board' }] } } },
    currentThreadScope: 'board',
  });
  const planNoLeak = planBoardSwitchThreadTransition({
    continuity,
    threads: [
      { id: 'th-a', type: 'group', boardId: 'board-a', agentProfileId: 'agent-a' },
      { id: 'th-c', type: 'group', boardId: 'board-c', agentProfileId: 'agent-b' },
    ],
    activeThreadId: 'th-a',
    fromBoardId: 'board-a',
    toBoardId: 'board-b',
    boardThreadBindUi: true,
  });
  assert.notEqual(planNoLeak.targetThreadId, 'th-c', 'Must NEVER open unrelated Board C thread');
  assert.equal(planNoLeak.action, 'detach-board-thread');
  assert.equal(planNoLeak.clearActiveBoardThread, true);

  // #14: Chaos interleaver rejects NaN / negative sentinels & differentiates seeds 0, 1, strings
  const r0 = createSeededRng(0)();
  const r1 = createSeededRng(1)();
  const rStrA = createSeededRng('alpha')();
  const rStrB = createSeededRng('beta')();
  assert.notEqual(r0, r1);
  assert.notEqual(rStrA, rStrB);
  const sched = generateSeededChaosSchedule({ seed: 0, length: 12, minInterruptions: 3 });
  assert.ok(sched.interruptionCount >= 3, `Expected deterministic >=3 interruptions, got ${sched.interruptionCount}`);
  const ledger = evaluateChaosInvariantLedger([
    { step: 0, action: 'test', escStepsToExitFocus: Number.NaN, tickBoxVariancePx: -1, strandedHiddenCards: Number.NaN },
  ]);
  assert.equal(ledger.ok, false);
  assert.equal(ledger.violationCount, 3, 'NaN and negative sentinels must trigger explicit invariant violations');

  // #16: Doc matches code thresholds
  assert.match(ZOOM_DOC, /macroExit: 0\.58/);
  assert.doesNotMatch(ZOOM_DOC, /mesoEnter|microExit/);
});
