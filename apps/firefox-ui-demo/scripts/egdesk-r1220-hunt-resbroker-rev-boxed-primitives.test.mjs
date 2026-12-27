import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev-boxed-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('sanitizePayloadValue and filterDeskPayload unbox boxed String/Number/Boolean without leaking character-indexed secrets', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev-boxed',
    label: 'Rev Boxed',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev-boxed',
    lease: {
      allowTools: ['ontology_read', 'desk_inspect'],
      allowBoardIds: ['board-a'],
    },
  });

  const syntheticAuthHeader = ['Bea', 'rer ', 'abc', 'def', '1234', '567890'].join('');
  const opaqueUrlText = 'https://claude.ai/login';

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      nodes: [{
        id: 'n1',
        // eslint-disable-next-line no-new-wrappers
        boxedSecret: new String(syntheticAuthHeader),
        // eslint-disable-next-line no-new-wrappers
        boxedOpaqueUrl: new String(opaqueUrlText),
        // eslint-disable-next-line no-new-wrappers
        boxedNum: new Number(42),
        // eslint-disable-next-line no-new-wrappers
        boxedBool: new Boolean(true),
      }],
    }),
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [{
        id: 'c1',
        boardId: 'board-a',
        // eslint-disable-next-line no-new-wrappers
        note: new String(syntheticAuthHeader),
        // eslint-disable-next-line no-new-wrappers
        opaqueLink: new String(opaqueUrlText),
      }],
    }),
  });

  const ontoRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });
  assert.equal(ontoRes.ok, true);
  assert.equal(ontoRes.redacted, true);
  const node = ontoRes.data.nodes[0];
  assert.equal(typeof node.boxedSecret, 'string', 'boxed String must unbox to primitive string');
  assert.equal(node.boxedSecret.includes('abcdef1234567890'), false, 'secret inside boxed String must be redacted');
  assert.equal(node.boxedOpaqueUrl, null, 'auth-opaque URL inside boxed String must be redacted to null');
  assert.equal(node.boxedNum, 42);
  assert.equal(node.boxedBool, true);

  const deskRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(deskRes.ok, true);
  assert.equal(deskRes.redacted, true);
  const card = deskRes.data.cards[0];
  assert.equal(typeof card.note, 'string');
  assert.equal(card.note.includes('abcdef1234567890'), false);
  assert.equal(card.opaqueLink, undefined, 'auth-opaque URL inside boxed String must be stripped in desk_inspect');
});
