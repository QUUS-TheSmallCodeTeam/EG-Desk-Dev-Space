import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-REV2-CE2-1: handleFeedTurn does not overwrite purged or leaseExpired notice when post-feed /history returns ok:true with purged/expired state', async () => {
  const cases = [
    {
      name: 'purged',
      historyResp: { ok: true, status: 'purged', purged: true, readOnly: true, messages: [] },
      expectedSubstr: '정리됨',
    },
    {
      name: 'expired',
      historyResp: { ok: true, status: 'expired', leaseExpired: true, readOnly: true, messages: [{ role: 'assistant', text: 'old', seq: 1 }] },
      expectedSubstr: '만료',
    },
  ];

  for (const tc of cases) {
    const dom = createStrictMockDom();
    let triggerStateAfterFeed = false;
    const sessions = [{
      vpcId: 'vpc:feed-state',
      label: 'Feed State',
      status: 'active',
      leaseRevision: 1,
      lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
    }];

    const fetchImpl = async (endpoint) => {
      if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
        return { ok: true, sessions };
      }
      if (endpoint.includes('/chat/feed-turn')) {
        triggerStateAfterFeed = true;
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
        if (triggerStateAfterFeed) {
          triggerStateAfterFeed = false;
          return tc.historyResp;
        }
        return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'initial', seq: 1 }] };
      }
      return { ok: true };
    };

    const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
    await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
    vpcHost.setActiveHost('vpc:feed-state');
    await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

    const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
    const input = overlay.querySelector('.egd-vpc-chat-input');
    const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
    const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

    input.value = `피드 후 ${tc.name} 상태 전환`;
    feedBtn.click();
    await flushMicrotasks(24);

    assert.equal(
      helper.textContent.includes('브로커 피드 완료'),
      false,
      `${tc.name}: post-feed /history lock notice must NOT be overwritten with fake completion (got "${helper.textContent}")`,
    );
    assert.ok(
      helper.textContent.includes(tc.expectedSubstr),
      `${tc.name}: helper must preserve lock/purged notice containing "${tc.expectedSubstr}" (got "${helper.textContent}")`,
    );
    assert.equal(dom.getSinkViolations(), 0);
  }
});
