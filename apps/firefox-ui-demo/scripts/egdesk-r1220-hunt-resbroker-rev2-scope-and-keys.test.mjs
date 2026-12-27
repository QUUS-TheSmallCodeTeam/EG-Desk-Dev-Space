import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev2-scope-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('requestsForbiddenScope maps newline, double-underscore, zero-width, dot, and slash variants to [forbidden-scope]', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'secret-note.txt'), 'ok');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev2-scope',
    label: 'Rev2 Scope',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev2-scope',
    lease: { allowTools: ['file_read'], allowPaths: [leased] },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const variants = [
    'OWNER\nPRIVATE\rDM',
    'owner__private__dm',
    'owner\u200b_private_dm',
    'owner.private.dm',
    'owner/private/dm',
    'own\u0000er_private_dm',
  ];
  for (const tool of variants) {
    const res = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool,
      params: { path: path.join(leased, 'secret-note.txt') },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'TOOL_NOT_PERMITTED');
    assert.equal(
      res.receipt.targetLabel,
      '[forbidden-scope]',
      `variant ${JSON.stringify(tool)} must tag [forbidden-scope]`,
    );
  }
});

test('hasOpaqueOrPrivateMarker drops cards with padded/zero-width private keys, runtimeState.meta, and prototype getters', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev2-keys',
    label: 'Rev2 Keys',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev2-keys',
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-a'] },
  });

  class ProtoOpaqueCard {
    constructor() {
      this.id = 'c-proto-opaque';
      this.boardId = 'board-a';
      this.title = 'L_PROTO';
    }
    get authOpaque() {
      return true;
    }
  }

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Safe Card' },
        { id: 'c-spaced-key', boardId: 'board-a', title: 'L1', ' auth_opaque ': true },
        { id: 'c-zwsp-key', boardId: 'board-a', title: 'L2', 'auth\u200bOpaque': true },
        { id: 'c-rs-meta', boardId: 'board-a', title: 'L3', runtimeState: { meta: { authOpaque: true } } },
        { id: 'c-scope-dot', boardId: 'board-a', title: 'L4', scope: 'owner.private.dm' },
        new ProtoOpaqueCard(),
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
  assert.deepEqual(res.data.cards.map((c) => c.id), ['c-safe']);
});
