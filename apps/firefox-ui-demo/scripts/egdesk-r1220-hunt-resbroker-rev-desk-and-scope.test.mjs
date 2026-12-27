import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev-desk-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('hasOpaqueOrPrivateMarker drops cards with last_observed_url, currentUrl, nested runtimeState.sourceRef, meta flags, hyphen/uppercase keys, or string true flags', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev-desk',
    label: 'Rev Desk',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev-desk',
    lease: {
      allowTools: ['desk_inspect'],
      allowBoardIds: ['board-a'],
    },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      // Non-boolean string field on root must still be stripped without blocking the root payload.
      owner_private_dm: 'ROOT_ONLY_DM_TEXT',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Public Card', meta: { tag: 'ok' } },
        { id: 'c-last-snake', boardId: 'board-a', title: 'L1', runtimeState: { last_observed_url: 'https://claude.ai/login' } },
        { id: 'c-top-last-snake', boardId: 'board-a', title: 'L2', last_observed_url: 'https://claude.ai/login' },
        { id: 'c-cur-url', boardId: 'board-a', title: 'L3', runtimeState: { currentUrl: 'https://claude.ai/login' } },
        { id: 'c-rs-sr', boardId: 'board-a', title: 'L4', runtimeState: { sourceRef: { scope: 'owner_private_dm' } } },
        { id: 'c-meta', boardId: 'board-a', title: 'L5', meta: { authOpaque: true } },
        { id: 'c-hyphen', boardId: 'board-a', title: 'L6', 'owner-private-dm': true },
        { id: 'c-upper', boardId: 'board-a', title: 'L7', AUTH_OPAQUE: true },
        { id: 'c-strbool', boardId: 'board-a', title: 'L8', authOpaque: 'true' },
        { id: 'c-scope-hyphen', boardId: 'board-a', title: 'L9', scope: 'owner-private-dm' },
      ],
    }),
  });

  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });

  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  assert.equal(res.data.owner_private_dm, undefined);
  assert.deepEqual(
    res.data.cards.map((c) => c.id),
    ['c-safe'],
    'all private/opaque bypass variants must drop the entire card',
  );
});

test('requestsForbiddenScope normalizes hyphen and control-char tool variants so denied receipts tag [forbidden-scope]', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'secret-note.txt'), 'ok');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev-scope',
    label: 'Rev Scope',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev-scope',
    lease: {
      allowTools: ['file_read'],
      allowPaths: [leased],
    },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  for (const tool of ['owner-private-dm', 'owner\u0000_private_dm', 'browser-cookies', 'external-send']) {
    const res = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool,
      params: { path: path.join(leased, 'secret-note.txt') },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'TOOL_NOT_PERMITTED');
    assert.equal(res.receipt.targetLabel, '[forbidden-scope]', `tool ${JSON.stringify(tool)} must tag [forbidden-scope]`);
  }
});
