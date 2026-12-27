import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev2-ont-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('filterOntologyPayload harvests cross-realm Map/Set prohibitions and blocks edges and occurrences matching forbidden documentId', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev2-ont',
    label: 'Rev2 Ont',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev2-ont',
    lease: { allowTools: ['ontology_read'] },
  });

  const crossRealmMap = vm.runInNewContext("new Map([['n-xmap', { reason: 'forbid' }]])");
  const crossRealmSet = vm.runInNewContext("new Set(['n-xset'])");
  const crossRealmLog = vm.runInNewContext("new Map([['row1', { kind: 'memory_forbid', targetId: 'n-xlog' }]])");

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    ontologyReader: async () => ({
      prohibitions: crossRealmMap,
      tombstones: crossRealmSet,
      membrainLog: crossRealmLog,
      forbidRules: [{ documentId: 'doc-secret' }],
      nodes: [
        { id: 'n-xmap', label: 'LEAK_XMAP' },
        { id: 'n-xset', label: 'LEAK_XSET' },
        { id: 'n-xlog', label: 'LEAK_XLOG' },
        { id: 'n-doc-secret', documentId: 'doc-secret', label: 'LEAK_NODE_DOC' },
        { id: 'n-safe', label: 'SAFE_NODE' },
      ],
      edges: [
        { id: 'e-doc-secret', documentId: 'doc-secret', from: 'n-safe', to: 'n-safe' },
        { id: 'e-safe', from: 'n-safe', to: 'n-safe' },
      ],
      occurrences: [
        { id: 'o-doc-secret', documentId: 'doc-secret', text: 'LEAK_OCC_DOC' },
        { id: 'o-safe', text: 'SAFE_OCC' },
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
  assert.deepEqual(res.data.edges.map((e) => e.id), ['e-safe']);
  assert.deepEqual(res.data.occurrences.map((o) => o.id), ['o-safe']);
});
