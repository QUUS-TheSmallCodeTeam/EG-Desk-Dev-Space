import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev3-ont-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterOntologyPayload harvests boxed Map keys, reads real Map/Set size, strips zero-width root keys, and cascades blocked edge IDs', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev3-ont',
    label: 'Rev3 Ont',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev3-ont',
    lease: { allowTools: ['ontology_read'] },
  });

  // 1. Standalone spoofed size=0 Map with zero matching nodes must STILL set redacted:true
  const spoofSizeOnly = vm.runInNewContext(
    "const m = new Map([['unused-id', true]]); Object.defineProperty(m, 'size', { value: 0 }); m",
  );
  const sizeBroker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: spoofSizeOnly,
      nodes: [{ id: 'n-safe', label: 'SAFE' }],
    }),
  });
  const sizeRes = await sizeBroker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });
  assert.equal(sizeRes.ok, true);
  assert.equal(sizeRes.redacted, true, 'stripped non-empty Map with spoofed size=0 must report redacted:true');
  assert.equal(sizeRes.data.prohibitions, undefined);

  // 2. Boxed String Map key + zero-width forbidRules root key + edge-to-edge documentId cascade
  const boxedMap = vm.runInNewContext(
    "const m = new Map([[new String('n-xmap-boxed'), true]]); Object.defineProperty(m, 'size', { value: 0 }); m",
  );
  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: boxedMap,
      'forbidRules\u200b': [{ documentId: 'doc-zwsp' }],
      forbidRules: [{ documentId: 'doc-secret' }],
      nodes: [
        { id: 'n-xmap-boxed', label: 'LEAK_BOXED_KEY' },
        { id: 'n-doc-zwsp', documentId: 'doc-zwsp', label: 'LEAK_ZWSP_RULE' },
        { id: 'n-safe', label: 'SAFE_NODE' },
      ],
      edges: [
        { id: 'e-doc-secret', documentId: 'doc-secret', from: 'n-safe', to: 'n-safe' },
        { id: 'e-from-doc-edge', from: 'e-doc-secret', to: 'n-safe' },
        { id: 'e-safe', from: 'n-safe', to: 'n-safe' },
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
  assert.equal(Object.hasOwn(res.data, 'forbidRules\u200b'), false, 'zero-width forbidRules root key must be stripped');
  assert.deepEqual(res.data.nodes.map((n) => n.id), ['n-safe']);
  assert.deepEqual(res.data.edges.map((e) => e.id), ['e-safe']);
});
