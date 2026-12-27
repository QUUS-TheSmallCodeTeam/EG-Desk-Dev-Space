import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeferred,
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-REV-3a: ABA switch th-A -> th-B -> th-A blocks stale connected th-A proposeBtn while new th-A history is pending', async () => {
  const dom = createStrictMockDom();
  const proposeCalls = [];
  let deferNextA = null;
  let deferNextB = null;

  const sessions = [{
    vpcId: 'vpc:aba-prop',
    label: 'ABA Propose',
    status: 'active',
    leaseRevision: 2,
    lease: { allowTools: ['ontology_propose'], allowBoardIds: ['agenda-default'] },
  }];

  const fetchImpl = async (endpoint, opts = {}) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/ontology/propose')) {
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
      proposeCalls.push(body);
      return { ok: true, queued: true, proposal: { proposalId: `prop-${proposeCalls.length}` } };
    }
    if (endpoint.includes('/threads?')) {
      return {
        ok: true,
        status: 'active',
        total: 2,
        matchedTotal: 2,
        hasMore: false,
        threads: [
          { clientThreadId: 'th-A', title: 'A 대화', messageCount: 1 },
          { clientThreadId: 'th-B', title: 'B 대화', messageCount: 1 },
        ],
      };
    }
    if (endpoint.includes('/threads/th-A/history')) {
      if (deferNextA) {
        const d = deferNextA;
        deferNextA = null;
        return await d.promise;
      }
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'A 초기 답변', seq: 1 }] };
    }
    if (endpoint.includes('/threads/th-B/history')) {
      if (deferNextB) {
        const d = deferNextB;
        deferNextB = null;
        return await d.promise;
      }
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'B 답변', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:aba-prop');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const staleBtnA = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(staleBtnA);

  // ABA navigation: th-A -> th-B (deferred) -> th-A (deferred)
  const dB = createDeferred();
  const dA2 = createDeferred();
  deferNextB = dB;
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-B"]').click();
  await flushMicrotasks(2);
  deferNextA = dA2;
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-A"]').click();
  await flushMicrotasks(2);

  // staleBtnA is still connected AND chatSelectedThreadId === 'th-A', but contextSeq changed!
  assert.equal(staleBtnA.isConnected, true);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-A');
  staleBtnA.click();
  await flushMicrotasks(8);
  assert.equal(proposeCalls.length, 0, 'Stale th-A proposeBtn from earlier contextSeq must NOT submit after ABA switch');

  // Once the fresh th-A history resolves, the newly rendered proposeBtn works cleanly
  dB.resolve({ ok: true, status: 'active', messages: [{ role: 'assistant', text: 'B 답변', seq: 1 }] });
  dA2.resolve({ ok: true, status: 'active', messages: [{ role: 'assistant', text: 'A 최신 답변', seq: 2 }] });
  await flushMicrotasks(12);

  const freshBtnA = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(freshBtnA && freshBtnA !== staleBtnA);
  freshBtnA.click();
  await flushMicrotasks(10);
  assert.equal(proposeCalls.length, 1);
  assert.equal(proposeCalls[0].fact.text, 'A 최신 답변');
  assert.equal(proposeCalls[0].transcriptRef.threadId, 'th-A');
  assert.equal(proposeCalls[0].transcriptRef.seq, 2);
  assert.equal(dom.getSinkViolations(), 0);
});
