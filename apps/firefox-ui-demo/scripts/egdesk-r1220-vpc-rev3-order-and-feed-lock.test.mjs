import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';
import { createVpcHttpHandler } from '../helper/egdesk-vpc-http.mjs';
import {
  createStrictMockDom,
  createVpcSandbox,
  flushMicrotasks,
} from './egdesk-r1220-vpc-harness.support.mjs';

test('R1220-REV3-F1-3: regular rowid threads table without timestamp columns preserves rowid DESC ordering', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-rev3-f13-'));
  fs.chmodSync(root, 0o700);
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry });
  const vpc = registry.createSession({
    vpcId: 'vpc:no-ts-rowid',
    label: 'No TS Rowid',
    agentProfileId: 'qa',
    computeAccount: 'acct:local',
    lease: { allowTools: [] },
  });

  const dbPath = registry.resolveTranscriptPath(vpc.vpcId);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE threads (
      local_conversation_id TEXT PRIMARY KEY,
      client_thread_id TEXT,
      title TEXT
    );
  `);
  const ins = db.prepare('INSERT INTO threads (local_conversation_id, client_thread_id, title) VALUES (?, ?, ?)');
  ins.run('conv-z', 'thr-z', 'Older insert (lexicographically larger ID)');
  ins.run('conv-a', 'thr-a', 'Newer insert (lexicographically smaller ID)');
  db.close();
  fs.chmodSync(dbPath, 0o600);

  const handler = createVpcHttpHandler({
    registry,
    broker,
    dataDir,
    send: (res, code, body) => {
      res.writeHead(code);
      res.end(JSON.stringify(body));
    },
  });

  let status = 200;
  let bodyText = '';
  const urlPath = `/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/threads?limit=10&offset=0`;
  await handler(
    { method: 'GET', url: urlPath, headers: { host: '127.0.0.1:19999' } },
    { writeHead(code) { status = code; }, end(chunk) { bodyText = String(chunk || ''); } },
    new URL(`http://127.0.0.1:19999${urlPath}`),
  );
  assert.equal(status, 200);
  const parsed = JSON.parse(bodyText);
  assert.deepEqual(
    parsed.threads.map((x) => x.localConversationId),
    ['conv-a', 'conv-z'],
    'Regular rowid table without updated_at/created_at must preserve rowid DESC ordering',
  );
});

test('R1220-REV3-F2-1: handleFeedTurn does not overwrite lock notice when post-feed /threads returns empty locked list', async () => {
  const cases = [
    { name: 'archived-empty', threadsResp: { ok: true, status: 'archived', readOnly: true, total: 0, matchedTotal: 0, hasMore: false, threads: [] } },
    { name: 'revoked-empty', threadsResp: { ok: true, status: 'revoked', readOnly: true, total: 0, matchedTotal: 0, hasMore: false, threads: [] } },
    { name: 'expired-empty', threadsResp: { ok: true, status: 'expired', leaseExpired: true, readOnly: true, total: 0, matchedTotal: 0, hasMore: false, threads: [] } },
    { name: 'active-readonly-empty', threadsResp: { ok: true, status: 'active', readOnly: true, total: 0, matchedTotal: 0, hasMore: false, threads: [] } },
  ];

  for (const tc of cases) {
    const dom = createStrictMockDom();
    let returnLockedEmpty = false;
    const sessions = [{
      vpcId: 'vpc:feed-lock',
      label: 'Feed Lock',
      status: 'active',
      leaseRevision: 1,
      lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
    }];

    const fetchImpl = async (endpoint) => {
      if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
        return { ok: true, sessions };
      }
      if (endpoint.includes('/chat/feed-turn')) {
        returnLockedEmpty = true;
        return { ok: true, feedSummary: { targetLabel: '결제', bytesFed: 50 } };
      }
      if (endpoint.includes('/threads?')) {
        if (returnLockedEmpty) {
          returnLockedEmpty = false;
          return tc.threadsResp;
        }
        return { ok: true, status: 'active', total: 0, matchedTotal: 0, hasMore: false, threads: [] };
      }
      return { ok: true };
    };

    const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
    await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
    vpcHost.setActiveHost('vpc:feed-lock');
    await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

    const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
    const input = overlay.querySelector('.egd-vpc-chat-input');
    const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
    const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

    input.value = `빈 잠금 ${tc.name}`;
    feedBtn.click();
    await flushMicrotasks(24);

    assert.equal(
      helper.textContent.includes('브로커 피드 완료'),
      false,
      `${tc.name}: must NOT overwrite lock notice with fake completion (got "${helper.textContent}")`,
    );
    assert.equal(dom.getSinkViolations(), 0);
  }
});

test('R1220-REV3-F2-3: handleFeedTurn does not show fake completion when /threads reports readOnly:true even if /history omits readOnly', async () => {
  const dom = createStrictMockDom();
  let returnReadOnlyThreads = false;
  const sessions = [{
    vpcId: 'vpc:feed-ro',
    label: 'Feed RO',
    status: 'active',
    leaseRevision: 1,
    lease: { allowTools: ['ontology_read'], allowBoardIds: ['agenda-default'] },
  }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/chat/feed-turn')) {
      returnReadOnlyThreads = true;
      return { ok: true, threadId: 'th-1', feedSummary: { targetLabel: '결제', bytesFed: 64 } };
    }
    if (endpoint.includes('/threads?')) {
      const ro = returnReadOnlyThreads;
      returnReadOnlyThreads = false;
      return {
        ok: true,
        status: 'active',
        ...(ro ? { readOnly: true } : {}),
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
  vpcHost.setActiveHost('vpc:feed-ro');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const input = overlay.querySelector('.egd-vpc-chat-input');
  const feedBtn = overlay.querySelector('.egd-vpc-feed-turn-btn');
  const helper = overlay.querySelector('.egd-vpc-chat-composer-helper');

  input.value = 'readOnly 불일치 테스트';
  feedBtn.click();
  await flushMicrotasks(24);

  assert.equal(
    helper.textContent.includes('브로커 피드 완료'),
    false,
    `/threads readOnly:true must block fake completion even when /history omits readOnly (got "${helper.textContent}")`,
  );
  assert.equal(dom.getSinkViolations(), 0);
});
