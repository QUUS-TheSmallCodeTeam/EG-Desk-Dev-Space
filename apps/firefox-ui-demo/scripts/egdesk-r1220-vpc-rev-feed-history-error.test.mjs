import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-REV-2a: handleFeedTurn does not overwrite post-feed /history 503 or 404 read errors with fake completion notice', async () => {
  for (const [status, errText] of [[503, 'history-503'], [404, 'history-404']]) {
    const dom = createStrictMockDom();
    let failNextHistory = false;
    const sessions = [{
      vpcId: 'vpc:feed-hist',
      label: 'Feed Hist',
      status: 'active',
      leaseRevision: 1,
      lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
    }];

    const fetchImpl = async (endpoint) => {
      if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
        return { ok: true, sessions };
      }
      if (endpoint.includes('/chat/feed-turn')) {
        failNextHistory = true;
        return {
          ok: true,
          threadId: 'th-1',
          feedSummary: { targetLabel: '결제', bytesFed: 120 },
        };
      }
      if (endpoint.includes('/threads?')) {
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
        if (failNextHistory) {
          failNextHistory = false;
          return {
            ok: false,
            status,
            async json() { return { ok: false, error: errText }; },
          };
        }
        return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'initial', seq: 1 }] };
      }
      return { ok: true };
    };

    const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
    await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
    vpcHost.setActiveHost('vpc:feed-hist');
    await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

    const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
    const input = overlay.querySelector('.egd-vpc-chat-input');
    const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
    const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

    input.value = `피드 본문 실패 ${status}`;
    feedBtn.click();
    await flushMicrotasks(24);

    assert.equal(
      helper.textContent.includes('브로커 피드 완료'),
      false,
      `HTTP ${status} on post-feed /history must NOT show fake completion (got "${helper.textContent}")`,
    );
    if (status === 503) {
      assert.equal(helper.getAttribute('data-vpc-send-error'), 'true', '503 history read error flag must remain intact');
    }
    assert.equal(dom.getSinkViolations(), 0);
  }
});
