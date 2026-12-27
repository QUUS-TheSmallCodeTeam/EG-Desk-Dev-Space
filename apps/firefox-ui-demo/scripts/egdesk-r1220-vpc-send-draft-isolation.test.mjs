import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createDeferred,
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-VPC-2a: search auto-select invalidates in-flight send/feed responses so A success never hijacks B and A failure never writes A draft into B composer', async () => {
  const dom = createStrictMockDom();
  let sendDeferred = null;
  let feedDeferred = null;
  const sessions = [{
    vpcId: 'vpc:send-iso',
    label: 'Send Isolation',
    status: 'active',
    leaseRevision: 1,
    lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
  }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) return { ok: true, sessions };
    if (endpoint.includes('/chat/messages')) return await sendDeferred.promise;
    if (endpoint.includes('/chat/feed-turn')) return await feedDeferred.promise;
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
          threads: [{ clientThreadId: 'th-b', title: 'B 대화', messageCount: 1 }],
        };
      }
      return {
        ok: true,
        status: 'active',
        total: 4,
        matchedTotal: 4,
        hasMore: false,
        threads: [
          { clientThreadId: 'th-a', title: 'A 대화', messageCount: 1 },
          { clientThreadId: 'th-b', title: 'B 대화', messageCount: 1 },
          { clientThreadId: 'th-c', title: 'C 대화', messageCount: 1 },
          { clientThreadId: 'th-d', title: 'D 대화', messageCount: 1 },
        ],
      };
    }
    if (endpoint.includes('/history')) {
      const tid = endpoint.includes('th-b') ? 'th-b' : 'th-a';
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: `msg:${tid}`, seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:send-iso');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const searchInput = overlay.querySelector('.egd-vpc-chat-search-input');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const sendBtn = overlay.querySelector('.egd-vpc-chat-send-btn');
  const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

  // Case 1: A sends message -> search auto-selects th-b -> A fails -> B composer stays empty & no A error!
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-a');
  sendDeferred = createDeferred();
  input.value = 'A의 실패 초안';
  sendBtn.click();
  await flushMicrotasks(2);
  assert.equal(input.value, '');

  searchInput.value = 'only-B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-b');

  sendDeferred.resolve({ ok: false, status: 500, error: 'A 전송 실패 오류' });
  await flushMicrotasks(12);
  assert.equal(input.value, '', 'A failed draft must NOT be restored into B empty composer');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null, 'A send error must NOT appear on B screen');

  // Case 2: Reset to th-a -> A sends message -> search auto-selects th-b -> A succeeds -> must NOT hijack back to th-a!
  searchInput.value = '';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-a"]').click();
  await flushMicrotasks(12);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-a');

  sendDeferred = createDeferred();
  input.value = 'A의 지연 성공 메시지';
  sendBtn.click();
  await flushMicrotasks(2);

  searchInput.value = 'only-B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-b');

  sendDeferred.resolve({ ok: true, threadId: 'th-a', messageId: 'm-a-99' });
  await flushMicrotasks(12);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-b', 'A late send success must NOT hijack B selection');

  // Case 3: Reset to th-a -> A starts feed turn -> search auto-selects th-b -> A feed fails -> B composer stays empty!
  searchInput.value = '';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);
  overlay.querySelector('.egd-vpc-chat-thread-item[data-thread-id="th-a"]').click();
  await flushMicrotasks(12);

  feedDeferred = createDeferred();
  input.value = 'A의 실패 피드 질의';
  feedBtn.click();
  await flushMicrotasks(2);

  searchInput.value = 'only-B';
  searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
  await flushMicrotasks(12);
  assert.equal(vpcHost.chatView.getState().selectedThreadId, 'th-b');

  feedDeferred.resolve({ ok: false, status: 503, error: 'A 피드 오류' });
  await flushMicrotasks(12);
  assert.equal(input.value, '', 'A failed feed draft must NOT be restored into B empty composer');
  assert.equal(helper.getAttribute('data-vpc-send-error'), null, 'A feed error must NOT appear on B screen');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-2b: sendMessage returns committedThreadId even if user switches thread during post-send loadThreads', async () => {
  const dom = createStrictMockDom();
  let holdThreadsAfterSend = false;
  const postSendThreads = createDeferred();
  const postSendStarted = createDeferred();

  const sessions = [{ vpcId: 'vpc:send-ret', label: 'Send Return', status: 'active', leaseRevision: 1 }];
  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) return { ok: true, sessions };
    if (endpoint.includes('/chat/messages')) {
      holdThreadsAfterSend = true;
      return { ok: true, threadId: 'th-new-77', messageId: 'msg-77' };
    }
    if (endpoint.includes('/threads?')) {
      if (holdThreadsAfterSend) {
        holdThreadsAfterSend = false;
        postSendStarted.resolve();
        return await postSendThreads.promise;
      }
      return {
        ok: true,
        status: 'active',
        total: 1,
        matchedTotal: 1,
        hasMore: false,
        threads: [{ clientThreadId: 'th-1', title: 'T1', messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:send-ret');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  overlay.querySelector('.egd-vpc-chat-new-btn').click();
  assert.equal(vpcHost.chatView.getState().selectedThreadId, null);

  const sendPromise = vpcHost.chatView.sendMessage('신규 대화 첫 메시지', { vpcId: 'vpc:send-ret', fetchImpl });
  await postSendStarted.promise;

  // User clicks "+ 새 대화" while post-send loadThreads is in flight
  overlay.querySelector('.egd-vpc-chat-new-btn').click();
  assert.equal(vpcHost.chatView.getState().selectedThreadId, null);

  postSendThreads.resolve({
    ok: true,
    status: 'active',
    total: 2,
    matchedTotal: 2,
    hasMore: false,
    threads: [{ clientThreadId: 'th-new-77', title: '신규', messageCount: 1 }],
  });
  const sendRes = await sendPromise;
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.threadId, 'th-new-77', 'sendMessage must return committedThreadId, not mutated global selection');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-2c: handleFeedTurn does not overwrite post-feed loadThreads read error with fake completion notice', async () => {
  const dom = createStrictMockDom();
  let failNextThreads = false;
  const sessions = [{
    vpcId: 'vpc:feed-err',
    label: 'Feed Err',
    status: 'active',
    leaseRevision: 1,
    lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
  }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) return { ok: true, sessions };
    if (endpoint.includes('/chat/feed-turn')) {
      failNextThreads = true;
      return {
        ok: true,
        threadId: 'th-1',
        feedSummary: { targetLabel: '온톨로지', bytesFed: 128 },
      };
    }
    if (endpoint.includes('/threads?')) {
      if (failNextThreads) {
        failNextThreads = false;
        return { ok: false, status: 503, error: '목록 재조회 일시 오류' };
      }
      return {
        ok: true,
        status: 'active',
        total: 1,
        matchedTotal: 1,
        hasMore: false,
        threads: [{ clientThreadId: 'th-1', title: 'T1', messageCount: 1 }],
      };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:feed-err');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

  input.value = '피드 후 재조회 실패 테스트';
  feedBtn.click();
  await flushMicrotasks(24);

  assert.equal(
    helper.textContent.includes('브로커 피드 완료'),
    false,
    'Failed post-feed loadThreads read error must NOT be overwritten with completion copy',
  );
  assert.equal(helper.getAttribute('data-vpc-send-error'), 'true', 'Read error flag must remain intact');
  assert.equal(dom.getSinkViolations(), 0);
});
