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

test('R1220-VPC-5a: Load More advances offset by server returned count rather than deduplicated UI length and stops on 0-row non-progress', async () => {
  const dom = createStrictMockDom();
  const requestedOffsets = [];
  const sessions = [{ vpcId: 'vpc:page-cur', label: 'Page Cursor', status: 'active', leaseRevision: 1 }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
      const u = new URL(`http://local${endpoint}`);
      const offset = Number(u.searchParams.get('offset') || '0');
      requestedOffsets.push(offset);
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
      if (offset === 2) {
        // Boundary shift: server returns 2 rows where th-2 is already seen (net UI add = 1, raw returned = 2 -> next offset must be 4, NOT 3!)
        return {
          ok: true,
          status: 'active',
          total: 6,
          matchedTotal: 6,
          offset: 2,
          hasMore: true,
          threads: [
            { clientThreadId: 'th-2', title: 'T2 dup', messageCount: 1 },
            { clientThreadId: 'th-3', title: 'T3', messageCount: 1 },
          ],
        };
      }
      if (offset === 4) {
        // Non-progress empty page despite server claiming hasMore: true -> button must hide!
        return {
          ok: true,
          status: 'active',
          total: 6,
          matchedTotal: 6,
          offset: 4,
          hasMore: true,
          threads: [],
        };
      }
      return { ok: true, status: 'active', total: 6, matchedTotal: 6, offset, hasMore: false, threads: [] };
    }
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:page-cur');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false);
  requestedOffsets.length = 0;

  // Page 2 (offset=2): returns 1 dup + 1 new -> UI has 3 rows, server cursor is 4!
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.equal(overlay.querySelectorAll('.egd-vpc-chat-thread-item').length, 3);

  // Page 3: MUST request offset=4 (server cursor), NOT offset=3 (deduplicated length)!
  loadMoreBtn.click();
  await flushMicrotasks(12);
  assert.deepEqual(requestedOffsets, [2, 4], 'Next offset must advance by server returned row count (2 -> 4)');
  assert.equal(loadMoreBtn.hidden, true, 'Empty append page must hide loadMoreBtn to prevent infinite non-progress');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-VPC-5b: GET /v1/vpc/sessions/:id/threads uses deterministic tie-breaker on identical updated_at/created_at and handles schema without created_at', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-vpc-page-'));
  fs.chmodSync(root, 0o700);
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry });
  const vpc = registry.createSession({
    vpcId: 'vpc:tie-break',
    label: 'Tie Break',
    agentProfileId: 'qa',
    computeAccount: 'acct:local',
    lease: { allowTools: [] },
  });

  // Create a synthetic VPC SQLite DB with updated_at ONLY (no created_at) and identical timestamps across 4 rows!
  const dbPath = registry.resolveTranscriptPath(vpc.vpcId);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE threads (
      local_conversation_id TEXT PRIMARY KEY,
      client_thread_id TEXT NOT NULL,
      title TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  const insert = db.prepare('INSERT INTO threads (local_conversation_id, client_thread_id, title, updated_at) VALUES (?, ?, ?, ?)');
  const sameTs = 1760000000000;
  insert.run('lc-001', 'thr-001', 'Thread 1', sameTs);
  insert.run('lc-002', 'thr-002', 'Thread 2', sameTs);
  insert.run('lc-003', 'thr-003', 'Thread 3', sameTs);
  insert.run('lc-004', 'thr-004', 'Thread 4', sameTs);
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
  const callGet = async (urlPath) => {
    let status = 200;
    let bodyText = '';
    const req = { method: 'GET', url: urlPath, headers: { host: '127.0.0.1:19999' } };
    const res = {
      writeHead(code) { status = code; },
      end(chunk) { bodyText = String(chunk || ''); },
    };
    await handler(req, res, new URL(`http://127.0.0.1:19999${urlPath}`));
    return { status, json: JSON.parse(bodyText) };
  };

  const p1 = await callGet(`/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/threads?limit=2&offset=0`);
  const p2 = await callGet(`/v1/vpc/sessions/${encodeURIComponent(vpc.vpcId)}/threads?limit=2&offset=2`);
  assert.equal(p1.status, 200, `Expected 200 even without created_at column, got ${p1.status}: ${JSON.stringify(p1.json)}`);
  assert.equal(p2.status, 200);
  assert.deepEqual(
    p1.json.threads.map((x) => x.localConversationId),
    ['lc-004', 'lc-003'],
    'Page 1 must deterministically break updated_at ties by local_conversation_id DESC',
  );
  assert.deepEqual(
    p2.json.threads.map((x) => x.localConversationId),
    ['lc-002', 'lc-001'],
    'Page 2 must continue deterministically with zero duplicates or skips',
  );
});
