import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeferred,
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-REV-1a: off-host loadThreads and rejected fetch never deadlock chatListFullLoadInFlight or disable active loadMoreBtn', async () => {
  const dom = createStrictMockDom();
  let throwNextThreads = false;
  const sessions = [
    { vpcId: 'vpc:active-1', label: 'Active 1', status: 'active', leaseRevision: 1 },
    { vpcId: 'vpc:old-1', label: 'Old 1', status: 'active', leaseRevision: 1 },
  ];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      if (throwNextThreads) {
        throwNextThreads = false;
        throw new Error('synthetic-fetch-crash');
      }
      const u = new URL(`http://local${endpoint}`);
      const offset = Number(u.searchParams.get('offset') || '0');
      if (offset === 0) {
        return {
          ok: true,
          status: 'active',
          total: 6,
          matchedTotal: 6,
          offset: 0,
          hasMore: true,
          threads: [
            { clientThreadId: 'th-1', title: 'T1', messageCount: 1 },
            { clientThreadId: 'th-2', title: 'T2', messageCount: 1 },
          ],
        };
      }
      return {
        ok: true,
        status: 'active',
        total: 6,
        matchedTotal: 6,
        offset,
        hasMore: false,
        threads: [{ clientThreadId: 'th-3', title: 'T3', messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:active-1');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(loadMoreBtn.disabled, false);

  // CE-1a: off-host loadThreads('vpc:old-1') while activeHost is 'vpc:active-1'
  const offHostRes = await vpcHost.chatView.loadThreads('vpc:old-1', { append: false });
  assert.equal(offHostRes.stale, true);
  assert.equal(loadMoreBtn.disabled, false, 'Off-host loadThreads must NOT disable active host loadMoreBtn');

  // Verify Load More still works (chatListFullLoadInFlight not deadlocked)
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 3, 'Load More must still append after off-host loadThreads');

  // Adjacent 1: rejected fetchImpl during full load must still release chatListFullLoadInFlight & re-enable loadMoreBtn
  await vpcHost.chatView.loadThreads('vpc:active-1', { offset: 0, append: false });
  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(loadMoreBtn.disabled, false);
  throwNextThreads = true;
  await vpcHost.chatView.loadThreads('vpc:active-1', { offset: 0, append: false });
  assert.equal(loadMoreBtn.disabled, false, 'Failed/thrown full load must not leave loadMoreBtn permanently disabled');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-REV-1b: clicking + 새 대화 during in-flight full search restores loadMoreBtn.disabled and allows subsequent Load More', async () => {
  const dom = createStrictMockDom();
  const searchB = createDeferred();
  const sessions = [{ vpcId: 'vpc:new-btn', label: 'New Btn', status: 'active', leaseRevision: 1 }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      const u = new URL(`http://local${endpoint}`);
      const q = u.searchParams.get('q') || '';
      const offset = Number(u.searchParams.get('offset') || '0');
      if (q === 'pending-B') return await searchB.promise;
      if (offset === 0) {
        return {
          ok: true,
          status: 'active',
          total: 10,
          matchedTotal: 10,
          offset: 0,
          hasMore: true,
          threads: [
            { clientThreadId: 'th-1', title: 'T1', messageCount: 1 },
            { clientThreadId: 'th-2', title: 'T2', messageCount: 1 },
            { clientThreadId: 'th-3', title: 'T3', messageCount: 1 },
            { clientThreadId: 'th-4', title: 'T4', messageCount: 1 },
          ],
        };
      }
      return {
        ok: true,
        status: 'active',
        total: 10,
        matchedTotal: 10,
        offset,
        hasMore: false,
        threads: [{ clientThreadId: 'th-5', title: 'T5', messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:new-btn');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  const newBtn = overlay.querySelector('.egd-vpc-chat-new-btn');

  // Start in-flight full search (disables loadMoreBtn)
  searchInput.value = 'pending-B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(2);
  assert.equal(loadMoreBtn.disabled, true);

  // Click "+ 새 대화" to cancel search B
  newBtn.click();
  searchB.resolve({ ok: true, status: 'active', total: 10, matchedTotal: 0, hasMore: false, threads: [] });
  await flushMicrotasks(10);

  assert.equal(loadMoreBtn.hidden, false);
  assert.equal(loadMoreBtn.disabled, false, '+ 새 대화 must restore loadMoreBtn.disabled after cancelling full search');
  loadMoreBtn.click();
  await flushMicrotasks(10);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 5, 'Load More must still work after + 새 대화 cancelled search B');
  assert.equal(dom.getSinkViolations(), 0);
});
