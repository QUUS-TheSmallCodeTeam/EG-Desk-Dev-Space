import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev4-p3-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterDeskPayload blocks cross-board root, card, and boards[] entries using boxed String boardId', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-boardid',
    label: 'Rev4 BoardId',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-boardid',
    lease: { allowTools: ['desk_inspect', 'board_read'], allowBoardIds: ['board-a'] },
  });

  // Case A: root boardId is boxed String('board-b')
  const rootBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      // eslint-disable-next-line no-new-wrappers
      boardId: new String('board-b'),
      cards: [{ id: 'c-secret', title: 'SECRET_ROOT_B' }],
    }),
  });
  const rootRes = await rootBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(rootRes.ok, false, 'root boxed foreign boardId must be blocked');
  assert.equal(rootRes.code, 'FORBIDDEN_BOARD_SCOPE');
  assert.equal(rootRes.data, null);

  // Case B: card boardId and boards[] boardId are boxed String('board-b')
  const cardBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'PUBLIC_A' },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-cross-board', boardId: new String('board-b'), title: 'SECRET_BOARD_B' },
      ],
      boards: [
        { id: 'board-a', title: 'Board A' },
        // eslint-disable-next-line no-new-wrappers
        { boardId: new String('board-b'), title: 'SECRET_BOARD_LIST_B' },
      ],
    }),
  });
  const cardRes = await cardBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(cardRes.ok, true);
  assert.equal(cardRes.redacted, true);
  assert.deepEqual(cardRes.data.cards.map((c) => c.id), ['c-safe']);
  assert.deepEqual(cardRes.data.boards.map((b) => b.id), ['board-a']);
  assert.equal(JSON.stringify(cardRes.data).includes('SECRET_BOARD'), false);
});
