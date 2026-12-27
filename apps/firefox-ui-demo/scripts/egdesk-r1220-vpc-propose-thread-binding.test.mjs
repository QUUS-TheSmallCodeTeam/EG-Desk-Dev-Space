import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeferred,
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-VPC-3a: clicking stale A proposeBtn after thread click or search auto-select to B never submits A answer text with B threadId', async () => {
  const dom = createStrictMockDom();
  const proposeCalls = [];
  let thBHistoryDeferred = null;

  const sessions = [{
    vpcId: 'vpc:prop-bind',
    label: 'Propose Binding',
    status: 'active',
    leaseRevision: 3,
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
      const u = new URL(`http://local${endpoint}`);
      const q = u.searchParams.get('q') || '';
      if (q === 'only-B') {
        return {
          ok: true,
          status: 'active',
          total: 4,
          matchedTotal: 1,
          hasMore: false,
          threads: [{ clientThreadId: 'th-B', title: 'B 대화', messageCount: 1 }],
        };
      }
      return {
        ok: true,
        status: 'active',
        total: 4,
        matchedTotal: 4,
        hasMore: false,
        threads: [
          { clientThreadId: 'th-A', title: 'A 대화', messageCount: 1 },
          { clientThreadId: 'th-B', title: 'B 대화', messageCount: 1 },
          { clientThreadId: 'th-C', title: 'C 대화', messageCount: 1 },
          { clientThreadId: 'th-D', title: 'D 대화', messageCount: 1 },
        ],
      };
    }
    if (endpoint.includes('/threads/th-B/history')) {
      if (thBHistoryDeferred) {
        const d = thBHistoryDeferred;
        thBHistoryDeferred = null;
        return await d.promise;
      }
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'assistant', text: 'B 대화의 답변 본문', seq: 7 }],
      };
    }
    if (endpoint.includes('/threads/th-A/history')) {
      return {
        ok: true,
        status: 'active',
        messages: [{ role: 'assistant', text: 'A 대화의 답변 본문', seq: 4 }],
      };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:prop-bind');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-A');

  // 1) Direct click to th-B while th-B history is deferred -> clicking old A proposeBtn must NOT send A text with th-B!
  const proposeBtnA = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(proposeBtnA);
  const d1 = createDeferred();
  thBHistoryDeferred = d1;
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-B"]').click();
  await flushMicrotasks(2);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-B');

  proposeBtnA.click();
  await flushMicrotasks(8);
  assert.equal(
    proposeCalls.length,
    0,
    `Stale A proposeBtn must NOT fire after switching to th-B (got payload: ${JSON.stringify(proposeCalls[0])})`,
  );

  // Resolve th-B history -> now click th-B's own proposeBtn -> sends B text with th-B and seq 7
  d1.resolve({
    ok: true,
    status: 'active',
    messages: [{ role: 'assistant', text: 'B 대화의 답변 본문', seq: 7 }],
  });
  await flushMicrotasks(10);

  const proposeBtnB = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(proposeBtnB);
  proposeBtnB.click();
  await flushMicrotasks(10);
  assert.equal(proposeCalls.length, 1);
  assert.equal(proposeCalls[0].fact.text, 'B 대화의 답변 본문');
  assert.equal(proposeCalls[0].transcriptRef.threadId, 'th-B');
  assert.equal(proposeCalls[0].transcriptRef.seq, 7);

  // 2) Switch back to th-A -> trigger search 'only-B' (auto-selects th-B while th-B history is deferred)
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-A"]').click();
  await flushMicrotasks(10);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-A');
  const proposeBtnA2 = overlay.querySelector('.egd-vpc-msg-propose-btn');
  assert.ok(proposeBtnA2);

  const d2 = createDeferred();
  thBHistoryDeferred = d2;
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  searchInput.value = 'only-B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(4);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-B');

  // Clicking old A proposeBtn while B history is in flight must NOT mix A body + th-B!
  proposeBtnA2.click();
  await flushMicrotasks(8);
  assert.equal(
    proposeCalls.length,
    1,
    `Search auto-select to th-B must block stale A proposeBtn (got extra: ${JSON.stringify(proposeCalls[1])})`,
  );

  d2.resolve({
    ok: true,
    status: 'active',
    messages: [{ role: 'assistant', text: 'B 대화의 답변 본문', seq: 7 }],
  });
  await flushMicrotasks(10);
  assert.equal(dom.getSinkViolations(), 0);
});
