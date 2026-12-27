import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-ont-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterOntologyPayload harvests blocked IDs from object-map prohibitions and tombstones before stripping them', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:ont-map',
    label: 'Ont Map',
    agentProfileId: 'qa',
    computeAccount: 'acct:ont-map',
    lease: { allowTools: ['ontology_read'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: {
        'fact-secret-by-key': { reason: 'forbid' },
        'rule-1': { targetId: 'fact-secret-by-target' },
      },
      tombstones: {
        'node-tomb-key': true,
      },
      nodes: [
        { id: 'fact-secret-by-key', label: 'LEAK_MAP_KEY' },
        { id: 'fact-secret-by-target', label: 'LEAK_MAP_TARGET' },
        { id: 'node-tomb-key', label: 'LEAK_TOMB_KEY' },
        { id: 'node-safe', label: 'SAFE_NODE' },
      ],
      edges: [
        { id: 'e-bad', from: 'fact-secret-by-key', to: 'node-safe' },
        { id: 'e-safe', from: 'node-safe', to: 'node-safe' },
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
  assert.deepEqual(res.data.nodes.map((n) => n.id), ['node-safe']);
  assert.deepEqual(res.data.edges.map((e) => e.id), ['e-safe']);
});

test('filterOntologyPayload cascades refId and snapshot documentId across multi-hop blocked nodes and handles top-level arrays', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:ont-cascade',
    label: 'Ont Cascade',
    agentProfileId: 'qa',
    computeAccount: 'acct:ont-cascade',
    lease: { allowTools: ['ontology_read'] },
  });

  const graphBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: ['c-root-secret'],
      nodes: [
        { id: 'n-hop1', aboutConceptId: 'c-root-secret', refId: 'ref-hop1', label: 'HOP1' },
        { id: 'n-snap-hop1', type: 'snapshot', aboutConceptId: 'c-root-secret', documentId: 'doc-hop1', label: 'SNAP_HOP1' },
        { id: 'n-safe', label: 'SAFE' },
      ],
      edges: [
        { id: 'e-via-ref', fromRef: 'ref-hop1', toRef: 'n-safe', label: 'LEAK_REF_EDGE' },
        { id: 'e-via-doc', snapshotDocId: 'doc-hop1', from: 'n-safe', to: 'n-safe', label: 'LEAK_DOC_EDGE' },
        { id: 'e-safe', from: 'n-safe', to: 'n-safe', label: 'SAFE_EDGE' },
      ],
    }),
  });

  const graphRes = await graphBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });

  assert.equal(graphRes.ok, true);
  assert.deepEqual(graphRes.data.nodes.map((n) => n.id), ['n-safe']);
  assert.deepEqual(graphRes.data.edges.map((e) => e.id), ['e-safe']);

  const arrayBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ([
      { id: 'c-secret', status: 'prohibited', label: 'SECRET' },
      { id: 'c-child', aboutConceptId: 'c-secret', label: 'LEAK_ARRAY_CASCADE' },
      { id: 'c-ok', label: 'OK', occurrences: [{ id: 'o-tomb', status: 'tombstoned', text: 'LEAK_ARRAY_NESTED' }] },
    ]),
  });

  const arrayRes = await arrayBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });

  assert.equal(arrayRes.ok, true);
  assert.equal(arrayRes.redacted, true);
  assert.deepEqual(arrayRes.data, [{ id: 'c-ok', label: 'OK', occurrences: [] }]);
});

test('sanitizePayloadValue handles Buffer, Date, and URL safely in ontology_read without leaking raw binary bytes', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:ont-builtins',
    label: 'Ont Builtins',
    agentProfileId: 'qa',
    computeAccount: 'acct:ont-builtins',
    lease: { allowTools: ['ontology_read'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      nodes: [{
        id: 'n1',
        createdAt: new Date('2026-12-20T00:00:00.000Z'),
        rawBuf: Buffer.from('BINARY_PAYLOAD_DO_NOT_EXPAND'),
        opaqueUrl: new URL('https://claude.ai/login'),
        publicUrl: new URL('https://example.invalid/doc'),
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
  assert.equal(node.createdAt, '2026-12-20T00:00:00.000Z');
  assert.equal(node.rawBuf, null, 'Buffer must be redacted to null instead of byte-indexed object');
  assert.equal(node.opaqueUrl, null, 'auth-opaque URL must be redacted to null');
  assert.equal(node.publicUrl, 'https://example.invalid/doc');
});
