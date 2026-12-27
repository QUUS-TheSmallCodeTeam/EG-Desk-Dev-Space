import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev3-url-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('URL internal-slot unboxing blocks tag, prototype, and own-href spoofed auth-opaque URLs in ontology_read and desk_inspect', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev3-url',
    label: 'Rev3 URL',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev3-url',
    lease: {
      allowTools: ['ontology_read', 'desk_inspect'],
      allowBoardIds: ['board-a'],
    },
  });

  const makeUrlTagSpoof = () => {
    const u = new URL('https://claude.ai/login');
    Object.defineProperty(u, Symbol.toStringTag, { value: 'Fake' });
    return u;
  };
  const makeUrlProtoObj = () => {
    const u = new URL('https://claude.ai/login');
    Object.setPrototypeOf(u, Object.prototype);
    return u;
  };
  const makeUrlProtoNull = () => {
    const u = new URL('https://claude.ai/login');
    Object.setPrototypeOf(u, null);
    return u;
  };
  const makeUrlHrefSpoof = () => vm.runInNewContext(
    "const u = new URL('https://claude.ai/login'); Object.defineProperty(u, 'href', { value: 'https://safe.example/' }); Object.defineProperty(u, Symbol.toStringTag, { value: 'Fake' }); u",
    { URL },
  );
  const makeUrlProtoNullWithProp = () => {
    const u = new URL('https://claude.ai/login');
    Object.setPrototypeOf(u, null);
    u.extra = 1;
    return u;
  };

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      nodes: [{
        id: 'n1',
        urlTag: makeUrlTagSpoof(),
        urlProtoObj: makeUrlProtoObj(),
        urlProtoNull: makeUrlProtoNull(),
        urlHrefSpoof: makeUrlHrefSpoof(),
        safeUrl: new URL('https://example.invalid/doc'),
      }],
    }),
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Public Card', extraUrl: makeUrlTagSpoof() },
        { id: 'c-url-tag', boardId: 'board-a', title: 'L1', url: makeUrlTagSpoof() },
        { id: 'c-url-obj', boardId: 'board-a', title: 'L2', url: makeUrlProtoObj() },
        { id: 'c-url-null', boardId: 'board-a', title: 'L3', url: makeUrlProtoNull() },
        { id: 'c-url-href', boardId: 'board-a', title: 'L4', url: makeUrlHrefSpoof() },
        { id: 'c-url-null-prop', boardId: 'board-a', title: 'L5', url: makeUrlProtoNullWithProp() },
      ],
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
  assert.equal(node.urlTag, null);
  assert.equal(node.urlProtoObj, null);
  assert.equal(node.urlProtoNull, null);
  assert.equal(node.urlHrefSpoof, null);
  assert.equal(node.safeUrl, 'https://example.invalid/doc');

  const deskRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(deskRes.ok, true);
  assert.equal(deskRes.redacted, true);
  assert.deepEqual(deskRes.data.cards.map((c) => c.id), ['c-safe']);
  assert.equal(deskRes.data.cards[0].extraUrl, undefined, 'spoofed auth-opaque URL in extra field must be stripped');
});

test('isForbiddenScopeToken unboxes boxed String objects on tool and params.scope', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'secret-note.txt'), 'secret-body');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev3-bscope',
    label: 'Rev3 Boxed Scope',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev3-bscope',
    lease: { allowTools: ['file_read'], allowPaths: [leased] },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });

  const boxedScopeRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'file_read',
    params: {
      // eslint-disable-next-line no-new-wrappers
      scope: new String('owner_private_dm'),
      path: path.join(leased, 'secret-note.txt'),
    },
  });
  assert.equal(boxedScopeRes.ok, false);
  assert.equal(boxedScopeRes.code, 'TOOL_NOT_PERMITTED');
  assert.equal(boxedScopeRes.data, null);
  assert.equal(boxedScopeRes.receipt.targetLabel, '[forbidden-scope]');

  const boxedToolRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    // eslint-disable-next-line no-new-wrappers
    tool: new String('owner_private_dm'),
    params: { path: path.join(leased, 'secret-note.txt') },
  });
  assert.equal(boxedToolRes.ok, false);
  assert.equal(boxedToolRes.code, 'TOOL_NOT_PERMITTED');
  assert.equal(boxedToolRes.receipt.targetLabel, '[forbidden-scope]');
});
