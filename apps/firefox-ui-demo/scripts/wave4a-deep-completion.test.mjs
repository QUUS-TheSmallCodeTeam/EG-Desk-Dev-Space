import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createEntityFrameStore,
  buildConceptLinksFromOntologyGraph,
} from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import { summarizeBriefApprovals } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';
import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs';
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs';
import { createBriefMcpServer } from '../helper/egdesk-brief-mcp-core.mjs';
import { createAgentWikiRuntime, createAgentWikiHttpHandler } from '../helper/agent-wiki-runtime.mjs';
import { ONTOLOGY_HUMAN_MAP_TEXT } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

test('Wave 4A Upgrade B: conceptLinks persist across serialize/hydrate, prune on frame removal, and auto-map from Ontology graph', () => {
  const store1 = createEntityFrameStore();
  const a = store1.promoteSubjectToFrame({
    subjectId: 'subj-research',
    label: '자료 조사',
    bounds: { x: 100, y: 100, width: 320, height: 220 },
  }).frame;
  const b = store1.promoteSubjectToFrame({
    subjectId: 'subj-quote',
    label: '견적 검토',
    bounds: { x: 700, y: 100, width: 320, height: 220 },
  }).frame;
  const c = store1.promoteSubjectToFrame({
    subjectId: 'subj-send',
    label: '최종 발송',
    bounds: { x: 1300, y: 100, width: 320, height: 220 },
  }).frame;

  const autoLinks = buildConceptLinksFromOntologyGraph(store1.listFrames(), {
    edges: [
      { from: 'subj-research', to: 'subj-quote', kind: 'produces', label: '단가 반영' },
      { from: 'subj-quote', to: 'subj-send', kind: 'next_step', label: '승인 후 발송' },
      { from: 'subj-research', to: 'subj-send', kind: 'related', label: '근거 참조' },
    ],
  });
  assert.equal(autoLinks.length, 3);
  assert.equal(autoLinks[0].kind, 'causal');
  assert.equal(autoLinks[1].kind, 'temporal');
  assert.equal(autoLinks[2].kind, 'reference');

  store1.setConceptLinks(autoLinks);
  const snap = store1.serialize();
  assert.equal(snap.conceptLinks.length, 3);

  const store2 = createEntityFrameStore();
  const hydrated = store2.hydrate(snap);
  assert.equal(hydrated.ok, true);
  assert.equal(store2.listConceptLinks().length, 3);

  // Removing frame C prunes links touching C while keeping A -> B
  store2.removeFrame(c.frameId);
  assert.equal(store2.listConceptLinks().length, 1);
  assert.equal(store2.listConceptLinks()[0].fromFrameId, a.frameId);
  assert.equal(store2.listConceptLinks()[0].toFrameId, b.frameId);
});

test('Wave 4A Upgrade C: 2-way approvalSummary surfaces in HTTP routes and MCP egdesk_brief_get', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4a-apr-'));
  try {
    const store = createVisualBriefStore({ dataDir: dir });
    store.present({
      id: 'w4a-apr',
      title: '승인 2-Way 요약',
      displayMode: 'spatial-canvas',
      blocks: [
        {
          id: 'apr-mail',
          type: 'approval-receipt',
          actionType: 'send-email',
          headline: '메일 발송',
          targetLabel: '협력사 담당팀',
          previewLines: ['받는 사람: 협력사 담당팀'],
          requestId: 'req-1',
        },
        {
          id: 'apr-save',
          type: 'approval-receipt',
          actionType: 'shared-write',
          headline: '공유 문서 저장',
          targetLabel: '영업팀 공유 폴더',
          previewLines: ['파일명: 12월_요약.pdf'],
          requestId: 'req-2',
        },
      ],
    });

    const initialSummary = summarizeBriefApprovals(store.get('w4a-apr'));
    assert.equal(initialSummary.total, 2);
    assert.equal(initialSummary.pending, 2);
    assert.equal(initialSummary.allSettled, false);

    const replies = [];
    const handler = createVisualBriefHttpHandler({
      store,
      port: 39218,
      send: (_res, status, payload) => replies.push({ status, payload }),
      readBody: async (req) => req._body,
    });

    await handler(
      { method: 'POST', url: '/v1/brief/w4a-apr/approval', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' }, _body: { blockId: 'apr-mail', decision: 'approved' } },
      {},
      new URL('http://127.0.0.1:39218/v1/brief/w4a-apr/approval'),
    );
    assert.equal(replies.at(-1).status, 200);
    assert.equal(replies.at(-1).payload.approvalSummary.approved, 1);
    assert.equal(replies.at(-1).payload.approvalSummary.pending, 1);
    assert.equal(replies.at(-1).payload.approvalSummary.allSettled, false);

    await handler(
      { method: 'GET', url: '/v1/brief/w4a-apr', socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' } },
      {},
      new URL('http://127.0.0.1:39218/v1/brief/w4a-apr'),
    );
    const getPayload = replies.at(-1).payload;
    assert.equal(getPayload.approvalSummary.approved, 1);

    const mcp = createBriefMcpServer({
      port: 39218,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(getPayload),
      }),
    });
    const mcpRes = await mcp.callTool('egdesk_brief_get', { id: 'w4a-apr' });
    const mcpJson = JSON.parse(mcpRes.content[0].text);
    assert.equal(mcpJson.approvalSummary.total, 2);
    assert.equal(mcpJson.approvalSummary.approved, 1);
    assert.equal(mcpJson.approvalSummary.receipts[0].status, 'approved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 4A Upgrade D: POST /v1/agent-wiki/lint sandbox dry-run and MCP egdesk_resource_utilization surplusSandboxPlan', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4a-lint-'));
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    rt.putPage({ title: '주간 검수 절차', summary: '초안1', body: '본문1', sourceRef: 'file://repo/docs/a.md' });
    rt.putPage({ title: '주간 검수 절차', summary: '초안2', body: '본문2', sourceRef: 'file://repo/docs/b.md' });
    rt.putPage({ title: '제한 문서', summary: '격리', body: '제한 본문', sourceRef: 'drive://restricted/c.xlsx' });
    rt.revokeSourceAcl({ sourcePattern: 'drive://restricted/*', reason: 'lint_test' });

    const replies = [];
    const wikiHttp = createAgentWikiHttpHandler({
      runtime: rt,
      send: (_res, status, payload) => replies.push({ status, payload }),
      readBody: async (req) => req._body || {},
    });
    await wikiHttp(
      { method: 'POST', url: '/v1/agent-wiki/lint', _body: {} },
      {},
      new URL('http://127.0.0.1:39218/v1/agent-wiki/lint'),
    );
    const lintRes = replies.at(-1);
    assert.equal(lintRes.status, 200);
    assert.equal(lintRes.payload.writeGuard, 'sandbox-only-no-prod-merge');
    assert.equal(lintRes.payload.paidSpendKrw, 0);
    assert.equal(lintRes.payload.dryRun, true);
    assert.equal(lintRes.payload.summary.duplicateTitlesCount, 1);
    assert.equal(lintRes.payload.summary.quarantinedCount, 1);

    // MCP egdesk_resource_utilization forwards sanitized surplusSandboxPlan
    const mcp = createBriefMcpServer({
      port: 39218,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          sampledAt: '2026-12-12T03:00:00.000Z',
          evaluation: { physicalLoad: 0.15, expiryPressure: 0.82, depletionRisk: 0.05, initiative: 0.72 },
          telemetry: { cpuPct: 14, memUsedRatio: 0.35, diskFreeGb: 95, onAcPower: true, userForegroundActive: false },
          surplusSandboxPlan: {
            eligible: true,
            mode: 'sandbox-harvest',
            writeGuard: 'sandbox-only-no-prod-merge',
            blockedReasons: [],
            tasks: [{ id: 'wiki-lint', kind: 'lint', label: '에이전트 위키 무결성 점검', sandboxOnly: true }],
          },
        }),
      }),
    });
    const res = await mcp.callTool('egdesk_resource_utilization', {});
    const json = JSON.parse(res.content[0].text);
    assert.equal(json.surplusSandboxPlan.eligible, true);
    assert.equal(json.surplusSandboxPlan.writeGuard, 'sandbox-only-no-prod-merge');
    assert.equal(json.surplusSandboxPlan.tasks.length, 1);
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 4A Upgrade A: Ontology Agent Wiki inline edit i18n copy and secret-blocking correction guard', () => {
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiEditOpen, '수정');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiEditSave, '저장');
  assert.equal(ONTOLOGY_HUMAN_MAP_TEXT.wikiEditCancel, '취소');
  assert.ok(ONTOLOGY_HUMAN_MAP_TEXT.wikiEditSecretBlocked.length > 5);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-wave4a-edit-'));
  const rt = createAgentWikiRuntime({ dataDir: dir });
  try {
    const saved = rt.putPage({
      title: '검수 메모',
      summary: '초기 요약',
      body: '초기 본문',
      sourceRef: 'file://repo/docs/check.md',
    });
    const updated = rt.correctPage({
      pageId: saved.page.id,
      body: '수정된 검수 본문',
      summary: '수정된 검수 본문',
      reason: '사용자 직접 수정',
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.page.body, '수정된 검수 본문');

    // Philosophy #10: technical secret must be rejected with 0 bytes persisted
    const fakeToken = ['sk', 'live', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ123456'].join('-');
    assert.throws(
      () => rt.correctPage({ pageId: updated.page.id, body: `key=${fakeToken}` }),
      (err) => err?.code === 'SECRET_POLICY_VIOLATION',
    );
  } finally {
    rt.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
