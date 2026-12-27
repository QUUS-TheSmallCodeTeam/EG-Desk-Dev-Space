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

test('R1220-REV2-CE4-1: GET /v1/vpc/sessions/:id/threads handles WITHOUT ROWID threads table without HTTP 500 while preserving tie-break order', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-rev2-ce41-'));
  fs.chmodSync(root, 0o700);
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry });
  const vpc = registry.createSession({
    vpcId: 'vpc:without-rowid',
    label: 'Without Rowid',
    agentProfileId: 'qa',
    computeAccount: 'acct:local',
    lease: { allowTools: [] },
  });

  const dbPath = registry.resolveTranscriptPath(vpc.vpcId);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE threads (
      client_thread_id TEXT PRIMARY KEY,
      title TEXT,
      updated_at INTEGER NOT NULL
    ) WITHOUT ROWID;
  `);
  const ins = db.prepare('INSERT INTO threads (client_thread_id, title, updated_at) VALUES (?, ?, ?)');
  const ts = 1760000000000;
  ins.run('thr-001', 'First', ts);
  ins.run('thr-002', 'Second', ts);
  ins.run('thr-003', 'Third', ts);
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
  assert.equal(status, 200, `WITHOUT ROWID table must return 200, got ${status}: ${bodyText}`);
  const parsed = JSON.parse(bodyText);
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.threads.map((x) => x.clientThreadId),
    ['thr-003', 'thr-002', 'thr-001'],
    'WITHOUT ROWID table must still break updated_at ties deterministically by client_thread_id DESC',
  );
});

test('R1220-REV2-CE4-2: unsafe integer data.offset (1e20) falls back to requested offset instead of polluting cursor', async () => {
  const dom = createStrictMockDom();
  const requestedOffsets = [];
  const sessions = [{ vpcId: 'vpc:unsafe-off', label: 'Unsafe Offset', status: 'active', leaseRevision: 1 }];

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
        return {
          ok: true,
          status: 'active',
          total: 6,
          matchedTotal: 6,
          offset: 1e20,
          hasMore: true,
          threads: [
            { clientThreadId: 'th-3', title: 'T3', messageCount: 1 },
            { clientThreadId: 'th-4', title: 'T4', messageCount: 1 },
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
  vpcHost.setActiveHost('vpc:unsafe-off');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  requestedOffsets.length = 0;

  loadMoreBtn.click();
  await flushMicrotasks(10);
  loadMoreBtn.click();
  await flushMicrotasks(10);

  assert.deepEqual(
    requestedOffsets,
    [2, 4],
    `Unsafe integer data.offset=1e20 must fall back to requested offset (got ${JSON.stringify(requestedOffsets)})`,
  );
  assert.equal(dom.getSinkViolations(), 0);
});
