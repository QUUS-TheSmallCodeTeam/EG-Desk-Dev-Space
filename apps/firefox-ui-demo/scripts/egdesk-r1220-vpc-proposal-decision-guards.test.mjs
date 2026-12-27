import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeferred,
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-VPC-4a: decideProposal keeps approve/reject buttons disabled after success when refresh is stale, and blocks re-approve on PROPOSAL_ALREADY_DECIDED or VPC_PURGED', async () => {
  const dom = createStrictMockDom();
  const postCalls = [];
  let holdRefreshAfterApprove = false;
  const staleRefreshDeferred = createDeferred();
  const staleRefreshStarted = createDeferred();
  let approveMode = 'ok';

  const baseSessions = [
    { vpcId: 'vpc:prop-dec', label: 'Decision VPC', status: 'active', leaseRevision: 1 },
  ];
  const baseProposals = [
    {
      proposalId: 'prop-dec-1',
      vpcId: 'vpc:prop-dec',
      vpcLabel: 'Decision VPC',
      status: 'pending',
      candidateOnly: false,
      fact: { aboutConceptId: 'c-1', label: '결정 사실 1', text: '중복 승인 방지 검증' },
    },
    {
      proposalId: 'prop-dec-2',
      vpcId: 'vpc:prop-dec',
      vpcLabel: 'Decision VPC',
      status: 'pending',
      candidateOnly: false,
      fact: { aboutConceptId: 'c-1', label: '폐기 세션 사실 2', text: '정리된 세션 승인 차단 검증' },
    },
  ];

  const fetchImpl = async (endpoint, opts = {}) => {
    const method = (opts?.method || 'GET').toUpperCase();
    if (method === 'POST') {
      postCalls.push(endpoint);
      if (endpoint.includes('prop-dec-1/approve')) {
        if (approveMode === 'ok') {
          holdRefreshAfterApprove = true;
          return { ok: true, proposal: { proposalId: 'prop-dec-1', status: 'approved' } };
        }
        return {
          ok: false,
          status: 409,
          async json() { return { ok: false, code: 'PROPOSAL_ALREADY_DECIDED', error: 'Proposal is already approved' }; },
        };
      }
      if (endpoint.includes('prop-dec-2/approve')) {
        return {
          ok: false,
          status: 409,
          async json() { return { ok: false, code: 'VPC_PURGED', error: 'Cannot commit ontology proposal from a purged Virtual PC session' }; },
        };
      }
      if (endpoint.includes('prop-dec-2/reject')) {
        return { ok: true, proposal: { proposalId: 'prop-dec-2', status: 'rejected' } };
      }
      return { ok: true };
    }
    if (endpoint.startsWith('/v1/vpc/sessions')) {
      if (holdRefreshAfterApprove) {
        holdRefreshAfterApprove = false;
        staleRefreshStarted.resolve();
        return await staleRefreshDeferred.promise;
      }
      return { ok: true, sessions: baseSessions };
    }
    if (endpoint.startsWith('/v1/vpc/proposals')) {
      return { ok: true, pendingCount: baseProposals.length, proposals: baseProposals };
    }
    return { ok: true };
  };

  const { vpcHost } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.openManager({ tab: 'proposals', fetchImpl });

  const card1 = dom.doc.querySelector('.egd-vpc-proposal-card[data-proposal-id="prop-dec-1"]');
  const approveBtn1 = card1.querySelector('.egd-vpc-proposal-approve-btn');
  const rejectBtn1 = card1.querySelector('.egd-vpc-proposal-reject-btn');
  assert.ok(approveBtn1 && rejectBtn1);

  // 1) Approve prop-dec-1 succeeds; post-approve refreshManager becomes stale so card1 stays connected in DOM!
  approveBtn1.click();
  await staleRefreshStarted.promise;

  // Trigger a competing refresh so approveBtn1's refresh returns stale:true without replacing managerFetchImpl.
  const staleRace = vpcHost.refreshManager();
  staleRefreshDeferred.resolve({ ok: true, sessions: baseSessions });
  await Promise.all([staleRace, flushMicrotasks(20)]);

  // approveBtn1's decideProposal finished after its refresh returned stale:true.
  // Because prop-dec-1 already succeeded, approveBtn1 and rejectBtn1 MUST stay disabled!
  assert.equal(approveBtn1.disabled, true, 'Committed approveBtn must NOT be re-enabled in finally');
  assert.equal(rejectBtn1.disabled, true, 'Committed rejectBtn must NOT be re-enabled in finally');
  const callsAfterFirst = postCalls.length;
  approveBtn1.click();
  await flushMicrotasks(8);
  assert.equal(postCalls.length, callsAfterFirst, 'Second click on already-approved button must send 0 extra POSTs');

  // 2) Purged VPC proposal (prop-dec-2): 409 VPC_PURGED disables approveBtn2 while keeping rejectBtn2 enabled!
  const card2 = dom.doc.querySelector('.egd-vpc-proposal-card[data-proposal-id="prop-dec-2"]');
  assert.ok(card2);
  const approveBtn2 = card2.querySelector('.egd-vpc-proposal-approve-btn');
  const rejectBtn2 = card2.querySelector('.egd-vpc-proposal-reject-btn');
  approveBtn2.click();
  await flushMicrotasks(16);

  assert.equal(approveBtn2.disabled, true, '409 VPC_PURGED must disable approveBtn to prevent repeated futile approvals');
  assert.equal(rejectBtn2.disabled, false, '409 VPC_PURGED must keep rejectBtn enabled so owner can dismiss orphaned proposal');
  assert.equal(dom.getSinkViolations(), 0);
});
