import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev2-boxed-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('coerceSpecialDeskValue defeats Symbol.toStringTag and setPrototypeOf spoofing on boxed String and Date objects', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev2-spoof',
    label: 'Rev2 Spoof',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev2-spoof',
    lease: { allowTools: ['ontology_read'] },
  });

  const syntheticAuth = ['Bea', 'rer ', 'xyz', '987', '6543', '2100'].join('');
  // eslint-disable-next-line no-new-wrappers
  const tagSpoof = new String(syntheticAuth);
  Object.defineProperty(tagSpoof, Symbol.toStringTag, { value: 'Fake' });
  // eslint-disable-next-line no-new-wrappers
  const protoObjSpoof = new String(syntheticAuth);
  Object.setPrototypeOf(protoObjSpoof, Object.prototype);
  // eslint-disable-next-line no-new-wrappers
  const protoNullSpoof = new String(syntheticAuth);
  Object.setPrototypeOf(protoNullSpoof, null);

  const dateSpoof = new Date('2026-12-20T00:00:00.000Z');
  Object.defineProperty(dateSpoof, Symbol.toStringTag, { value: 'FakeDate' });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      nodes: [{
        id: 'n1',
        tagSpoof,
        protoObjSpoof,
        protoNullSpoof,
        dateSpoof,
      }],
    }),
  });

  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });

  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  const node = res.data.nodes[0];
  for (const field of ['tagSpoof', 'protoObjSpoof', 'protoNullSpoof']) {
    assert.equal(typeof node[field], 'string', `${field} must unbox to string`);
    assert.equal(node[field].includes('xyz98765432100'), false, `${field} secret must be redacted`);
  }
  assert.equal(node.dateSpoof, '2026-12-20T00:00:00.000Z');
});

test('hasOpaqueOrPrivateMarker drops desk cards carrying boxed String or Boolean wrappers in private/opaque/scope/url markers', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev2-desk-boxed',
    label: 'Rev2 Desk Boxed',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev2-desk-boxed',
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
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Public Card' },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-boxed-url', boardId: 'board-a', title: 'L1', url: new String('https://claude.ai/login') },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-boxed-last', boardId: 'board-a', title: 'L2', runtimeState: { lastObservedUrl: new String('https://claude.ai/login') } },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-boxed-bool', boardId: 'board-a', title: 'L3', authOpaque: new Boolean(true) },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-boxed-str-true', boardId: 'board-a', title: 'L4', owner_private_dm: new String('true') },
        // eslint-disable-next-line no-new-wrappers
        { id: 'c-boxed-scope', boardId: 'board-a', title: 'L5', scope: new String('owner_private_dm') },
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
  assert.deepEqual(
    res.data.cards.map((c) => c.id),
    ['c-safe'],
    'every card carrying boxed String/Boolean private or auth-opaque markers must be dropped',
  );
});
