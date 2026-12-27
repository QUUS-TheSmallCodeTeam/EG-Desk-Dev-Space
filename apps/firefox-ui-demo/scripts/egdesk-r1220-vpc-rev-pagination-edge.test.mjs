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

test('R1220-REV-5a: null/empty/false data.offset falls back to requested offset instead of coercing to 0', async () => {
  for (const badOffset of [null, '', false]) {
    const dom = createStrictMockDom();
    const requestedOffsets = [];
    const sessions = [{ vpcId: 'vpc:bad-off', label: 'Bad Offset', status: 'active', leaseRevision: 1 }];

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
            offset: badOffset,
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
    vpcHost.setActiveHost('vpc:bad-off');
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
      `data.offset=${JSON.stringify(badOffset)} must fall back to requested offset (got ${JSON.stringify(requestedOffsets)})`,
    );
    assert.equal(dom.getSinkViolations(), 0);
  }
});

test('R1220-REV-5b: overlapping non-advancing append response hides loadMoreBtn to prevent infinite stall', async () => {
  const dom = createStrictMockDom();
  const sessions = [{ vpcId: 'vpc:no-adv', label: 'No Advance', status: 'active', leaseRevision: 1 }];

  const fetchImpl = async (endpoint) => {
    if (endpoint === '/v1/vpc/sessions' || endpoint.startsWith('/v1/vpc/sessions?')) {
      return { ok: true, sessions };
    }
    if (endpoint.includes('/threads?')) {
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
      // Regressed overlapping response: offset: 0 with 2 rows -> cursor stays at 2 (no advance!)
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
    if (endpoint.includes('/history')) {
      return { ok: true, status: 'active', messages: [{ role: 'assistant', text: 'ok', seq: 1 }] };
    }
    return { ok: true };
  };

  const { vpcHost, hudBody, railLeft } = createVpcSandbox({ dom, fetchImpl });
  await vpcHost.syncFromBridge({ container: railLeft, fetchImpl });
  vpcHost.setActiveHost('vpc:no-adv');
  await vpcHost.chatView.syncDrawer({ fetchImpl, container: hudBody });

  const overlay = dom.doc.querySelector('.egd-vpc-chat-overlay');
  const loadMoreBtn = overlay.querySelector('.egd-vpc-chat-load-more-btn');
  assert.equal(loadMoreBtn.hidden, false);

  loadMoreBtn.click();
  await flushMicrotasks(10);
  assert.equal(loadMoreBtn.hidden, true, 'Non-advancing append response must hide loadMoreBtn');
  assert.equal(dom.getSinkViolations(), 0);
});

test('R1220-REV-5c: legacy SQLite table without local_conversation_id and duplicate client_thread_id breaks ties deterministically with rowid DESC', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-r1220-rev-5c-'));
  fs.chmodSync(root, 0o700);
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });

  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const registry = openVpcSessionRegistry({ dataDir });
  const broker = createOwnerResourceBroker({ registry });
  const vpc = registry.createSession({
    vpcId: 'vpc:legacy-tie',
    label: 'Legacy Tie',
    agentProfileId: 'qa',
    computeAccount: 'acct:local',
    lease: { allowTools: [] },
  });

  const dbPath = registry.resolveTranscriptPath(vpc.vpcId);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE threads (
      client_thread_id TEXT NOT NULL,
      title TEXT,
      updated_at INTEGER NOT NULL
    );
  `);
  const ins = db.prepare('INSERT INTO threads (client_thread_id, title, updated_at) VALUES (?, ?, ?)');
  const ts = 1760000000000;
  ins.run('dup-id', 'first', ts);
  ins.run('dup-id', 'second', ts);
  ins.run('dup-id', 'third', ts);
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
    parsed.threads.map((x) => x.title),
    ['third', 'second', 'first'],
    'Duplicate client_thread_id ties must break deterministically by rowid DESC',
  );
});
