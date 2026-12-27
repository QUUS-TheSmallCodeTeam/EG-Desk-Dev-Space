import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev-ont-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterOntologyPayload harvests Map/Set prohibitions, object-map membrainLog, and documentId rules/peers', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev-ont-map',
    label: 'Rev Ont Map',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev-ont-map',
    lease: { allowTools: ['ontology_read'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: new Map([['n-map-proh', { reason: 'forbid' }]]),
      tombstones: new Set(['n-set-tomb']),
      membrainLog: {
        row1: { kind: 'memory_forbid', targetId: 'n-obj-log' },
      },
      forbidRules: [{ documentId: 'doc-secret' }],
      snapshots: [{ id: 'snap-bad', documentId: 'doc-shared', status: 'prohibited' }],
      nodes: [
        { id: 'n-map-proh', label: 'LEAK_MAP' },
        { id: 'n-set-tomb', label: 'LEAK_SET' },
        { id: 'n-obj-log', label: 'LEAK_OBJ_LOG' },
        { id: 'n-doc-rule', documentId: 'doc-secret', label: 'LEAK_DOC_RULE' },
        { id: 'n-doc-peer', documentId: 'doc-shared', label: 'LEAK_DOC_PEER' },
        { id: 'n-safe', label: 'SAFE_NODE' },
      ],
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
  assert.equal(res.data.prohibitions, undefined);
  assert.equal(res.data.tombstones, undefined);
  assert.equal(res.data.membrainLog, undefined);
  assert.deepEqual(res.data.nodes.map((n) => n.id), ['n-safe']);
});

test('filterOntologyPayload filters edges referencing blocked IDs inside top-level array responses', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev-ont-arr',
    label: 'Rev Ont Arr',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev-ont-arr',
    lease: { allowTools: ['ontology_read'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ([
      { id: 'n-bad', refId: 'ref-bad', status: 'prohibited' },
      { id: 'e-bad-ref', fromRef: 'ref-bad', toRef: 'n-safe' },
      { id: 'e-bad-from', from: 'n-bad', to: 'n-safe' },
      { id: 'n-safe', label: 'SAFE' },
    ]),
  });

  const res = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });

  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  assert.deepEqual(res.data.map((item) => item.id), ['n-safe']);
});
