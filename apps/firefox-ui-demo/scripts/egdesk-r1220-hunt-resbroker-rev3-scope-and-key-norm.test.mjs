import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev3-norm-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('isForbiddenScopeToken catches mixed control-char, colon, backslash, and zero-width variants', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'secret-note.txt'), 'ok');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev3-scope',
    label: 'Rev3 Scope',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev3-scope',
    lease: { allowTools: ['file_read'], allowPaths: [leased] },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const variants = [
    'owner\npriv\u0000ate_dm',
    'owner:private:dm',
    'owner\\private\\dm',
    'owner\u200bprivate\u200bdm',
    'owner\u200bpriv\u200bate_dm',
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
      `tool ${JSON.stringify(tool)} must tag [forbidden-scope]`,
    );
  }
});

test('hasDirectOpaqueOrPrivateMarker normalizes scope/url keys and filterDeskPayload strips padded/zero-width forbidden keys', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev3-keys',
    label: 'Rev3 Keys',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev3-keys',
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-a'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        {
          id: 'c-safe',
          boardId: 'board-a',
          title: 'Safe Card',
          ' auth_opaque ': 'PRIVATE_VAL_1',
          'auth\u200bOpaque': 'PRIVATE_VAL_2',
        },
        { id: 'c-scope-sp', boardId: 'board-a', title: 'L1', ' scope ': 'owner_private_dm' },
        { id: 'c-scope-zw', boardId: 'board-a', title: 'L2', 'scope\u200b': 'owner_private_dm' },
        { id: 'c-scope-up', boardId: 'board-a', title: 'L3', SCOPE: 'owner_private_dm' },
        { id: 'c-url-sp', boardId: 'board-a', title: 'L4', ' url ': 'https://claude.ai/login' },
        { id: 'c-last-zw', boardId: 'board-a', title: 'L5', 'last_observed_url\u200b': 'https://claude.ai/login' },
        { id: 'c-url-up', boardId: 'board-a', title: 'L6', URL: 'https://claude.ai/login' },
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
  const serialized = JSON.stringify(res.data);
  assert.equal(serialized.includes('PRIVATE_VAL_1'), false, 'padded forbidden field must be stripped');
  assert.equal(serialized.includes('PRIVATE_VAL_2'), false, 'zero-width forbidden field must be stripped');
});
