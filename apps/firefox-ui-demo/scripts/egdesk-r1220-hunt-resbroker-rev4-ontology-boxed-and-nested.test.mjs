import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev4-p6-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterOntologyPayload unboxes boxed String IDs/kinds and cascades blocked nested referenceEdges/relationEdges IDs', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-p6',
    label: 'Rev4 P6',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-p6',
    lease: { allowTools: ['ontology_read'] },
  });

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      forbidRules: [
        // eslint-disable-next-line no-new-wrappers
        { documentId: new String('doc-boxed') },
      ],
      membrainLog: [
        // eslint-disable-next-line no-new-wrappers
        { kind: 'memory_forbid', targetId: new String('n-log-boxed-id') },
        // eslint-disable-next-line no-new-wrappers
        { kind: new String('memory_forbid'), targetId: 'n-log-boxed-kind' },
      ],
      nodes: [
        { id: 'n-doc-boxed', documentId: 'doc-boxed', label: 'LEAK_DOC_BOXED' },
        { id: 'n-log-boxed-id', label: 'LEAK_LOG_ID' },
        { id: 'n-log-boxed-kind', label: 'LEAK_LOG_KIND' },
        {
          id: 'n-safe',
          label: 'SAFE',
          referenceEdges: [
            { id: 'e-nested-doc', documentId: 'doc-boxed', from: 'n-safe', to: 'n-safe' },
            { id: 'e-nested-safe', from: 'n-safe', to: 'n-safe' },
          ],
          relationEdges: [
            { id: 'e-nested-rel', documentId: 'doc-boxed', from: 'n-safe', to: 'n-safe' },
          ],
        },
      ],
      edges: [
        { id: 'e-from-nested-doc', from: 'e-nested-doc', to: 'n-safe' },
        { id: 'e-from-nested-rel', from: 'e-nested-rel', to: 'n-safe' },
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
  assert.deepEqual(res.data.nodes.map((n) => n.id), ['n-safe']);
  assert.deepEqual(res.data.nodes[0].referenceEdges.map((e) => e.id), ['e-nested-safe']);
  assert.deepEqual(res.data.nodes[0].relationEdges, []);
  assert.deepEqual(res.data.edges.map((e) => e.id), ['e-safe']);
});
