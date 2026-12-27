import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev4-p1p7-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('hasOpaqueOrPrivateMarker blocks plain cards carrying non-enumerable authOpaque, url, or scope markers', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-nonenum',
    label: 'Rev4 NonEnum',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-nonenum',
    lease: { allowTools: ['desk_inspect'], allowBoardIds: ['board-a'] },
  });

  const cAuth = { id: 'c-nonenum-auth', boardId: 'board-a', title: 'L1' };
  Object.defineProperty(cAuth, 'authOpaque', { value: true, enumerable: false });
  const cUrl = { id: 'c-nonenum-url', boardId: 'board-a', title: 'L2' };
  Object.defineProperty(cUrl, 'url', { value: 'https://claude.ai/login', enumerable: false });
  const cScope = { id: 'c-nonenum-scope', boardId: 'board-a', title: 'L3' };
  Object.defineProperty(cScope, 'scope', { value: 'owner_private_dm', enumerable: false });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Safe Card' },
        cAuth,
        cUrl,
        cScope,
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

test('coerceSpecialDeskValue and marker checks fail closed on Proxy-wrapped URL and boxed String secrets', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-proxy',
    label: 'Rev4 Proxy',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-proxy',
    lease: { allowTools: ['ontology_read', 'desk_inspect'], allowBoardIds: ['board-a'] },
  });

  const syntheticAuth = ['Bea', 'rer ', 'prox', 'ySec', 'ret123456'].join('');
  // eslint-disable-next-line no-new-wrappers
  const proxyStr = new Proxy(new String(syntheticAuth), {});
  const proxyUrl = new Proxy(new URL('https://claude.ai/login'), {});
  // eslint-disable-next-line no-new-wrappers
  const proxyBool = new Proxy(new Boolean(true), {});

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      nodes: [{ id: 'n1', pUrl: proxyUrl, pStr: proxyStr }],
    }),
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Safe', extraProxy: proxyStr },
        { id: 'c-proxy-url', boardId: 'board-a', title: 'L1', url: proxyUrl },
        { id: 'c-proxy-flag', boardId: 'board-a', title: 'L2', authOpaque: proxyBool },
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
  assert.equal(ontoRes.data.nodes[0].pUrl, null, 'Proxy(URL) must be redacted to null');
  assert.equal(ontoRes.data.nodes[0].pStr, null, 'Proxy(String) must be redacted to null without character expansion');

  const deskRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(deskRes.ok, true);
  assert.equal(deskRes.redacted, true);
  assert.deepEqual(deskRes.data.cards.map((c) => c.id), ['c-safe']);
  assert.equal(deskRes.data.cards[0].extraProxy, undefined);
});
