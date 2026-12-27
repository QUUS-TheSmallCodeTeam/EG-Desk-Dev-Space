import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-desk-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterDeskPayload drops entire cards marked private/opaque via runtimeState, sourceRef, snake_case flags, or lastObservedUrl', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:desk-iso',
    label: 'Desk Iso',
    agentProfileId: 'qa',
    computeAccount: 'acct:desk-iso',
    lease: {
      allowTools: ['desk_inspect', 'board_read'],
      allowBoardIds: ['board-public'],
    },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-public',
      // Non-boolean forbidden field on root must still be stripped without dropping the whole root.
      owner_private_dm: { secret: 'ROOT_DM_FIELD_ONLY' },
      cards: [
        { id: 'c-safe', boardId: 'board-public', title: 'Public Card' },
        { id: 'c-rs-opaque', boardId: 'board-public', title: 'LEAK_RS_OPAQUE', runtimeState: { authOpaque: true } },
        { id: 'c-rs-dm', boardId: 'board-public', title: 'LEAK_RS_DM', runtimeState: { privateDm: true } },
        { id: 'c-sr-scope', boardId: 'board-public', title: 'LEAK_SR_SCOPE', sourceRef: { scope: 'owner_private_dm' } },
        { id: 'c-snake-dm', boardId: 'board-public', title: 'LEAK_SNAKE_DM', owner_private_dm: true },
        { id: 'c-snake-opaque', boardId: 'board-public', title: 'LEAK_SNAKE_OPAQUE', auth_opaque: true },
        { id: 'c-last-url', boardId: 'board-public', title: 'LEAK_LAST_URL', runtimeState: { lastObservedUrl: 'https://claude.ai/login' } },
      ],
    }),
  });

  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-public' },
  });

  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  assert.equal(res.data.owner_private_dm, undefined);
  assert.deepEqual(
    res.data.cards.map((c) => c.id),
    ['c-safe'],
    'every card carrying nested runtimeState/sourceRef private markers, snake_case flags, or auth-opaque lastObservedUrl must be dropped',
  );
  const serialized = JSON.stringify(res.data);
  for (const marker of [
    'ROOT_DM_FIELD_ONLY',
    'LEAK_RS_OPAQUE',
    'LEAK_RS_DM',
    'LEAK_SR_SCOPE',
    'LEAK_SNAKE_DM',
    'LEAK_SNAKE_OPAQUE',
    'LEAK_LAST_URL',
  ]) {
    assert.equal(serialized.includes(marker), false, `output must not contain ${marker}`);
  }
});

test('requestsForbiddenScope normalizes tool casing/whitespace so denied receipts tag [forbidden-scope] instead of leaking params.path', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'private-notes.txt'), 'ok');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:scope-case',
    label: 'Scope Case',
    agentProfileId: 'qa',
    computeAccount: 'acct:scope-case',
    lease: {
      allowTools: ['file_read'],
      allowPaths: [leased],
    },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: '  OWNER_PRIVATE_DM  ',
    params: { path: path.join(leased, 'private-notes.txt') },
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'TOOL_NOT_PERMITTED');
  assert.equal(res.receipt.targetLabel, '[forbidden-scope]');
});

test('runDeskOrBoardRead rejects non-string params.boardId (array or null-prototype object) with BOARD_NOT_PERMITTED', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:board-type',
    label: 'Board Type',
    agentProfileId: 'qa',
    computeAccount: 'acct:board-type',
    lease: {
      allowTools: ['board_read', 'desk_inspect'],
      allowBoardIds: ['board-a'],
    },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async ({ boardId }) => ({ boardId, cards: [] }),
  });

  const arrayRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'board_read',
    params: { boardId: ['board-a'] },
  });
  assert.equal(arrayRes.ok, false);
  assert.equal(arrayRes.code, 'BOARD_NOT_PERMITTED');

  const nullProtoRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'board_read',
    params: { boardId: Object.create(null) },
  });
  assert.equal(nullProtoRes.ok, false);
  assert.equal(nullProtoRes.code, 'BOARD_NOT_PERMITTED');
});
