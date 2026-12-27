import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makePrivateTmpDir(t, prefix = 'egd-hunt-resbroker-rev4-p4p5-') {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  fs.chmodSync(base, 0o700);
  t.after(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  return base;
}

test('isForbiddenScopeToken normalizes NFKC fullwidth, invisible formatting chars, and pipe/comma/plus/semicolon separators', async (t) => {
  const dir = makePrivateTmpDir(t);
  const leased = path.join(dir, 'leased');
  fs.mkdirSync(leased, { mode: 0o700 });
  fs.writeFileSync(path.join(leased, 'secret-note.txt'), 'ok');

  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-p4',
    label: 'Rev4 P4',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-p4',
    lease: { allowTools: ['file_read'], allowPaths: [leased] },
  });

  const broker = createOwnerResourceBroker({ registry, persistReceipts: false });
  const variants = [
    'owner\u2060private\u2060dm',
    'owner\u00adprivate\u00addm',
    'owner\u034fprivate\u034fdm',
    'owner\u202eprivate\u202cdm',
    'owner|private|dm',
    'owner,private,dm',
    'owner+private+dm',
    'owner;private;dm',
    'ｏｗｎｅｒ＿ｐｒｉｖａｔｅ＿ｄｍ',
  ];
  for (const tool of variants) {
    const res = await broker.executeFeed({
      vpcId: session.vpcId,
      leaseRevision: session.leaseRevision,
      tool,
      params: { path: path.join(leased, 'secret-note.txt') },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'TOOL_NOT_PERMITTED');
    assert.equal(res.receipt.targetLabel, '[forbidden-scope]', `tool ${JSON.stringify(tool)} must tag [forbidden-scope]`);
  }
});

test('desk and ontology payload filtering closes P5 dotted/colon/invisible keys, padded/zwsp true flags, extra.meta, prototype getters, and ontology private fields', async (t) => {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:rev4-p5',
    label: 'Rev4 P5',
    agentProfileId: 'qa',
    computeAccount: 'acct:rev4-p5',
    lease: { allowTools: ['desk_inspect', 'ontology_read'], allowBoardIds: ['board-a'] },
  });

  class NonCanonicalProtoCard {
    constructor(id) {
      this.id = id;
      this.boardId = 'board-a';
      this.title = 'L_PROTO_NONCANON';
    }
    get ['auth\u200bOpaque']() {
      return true;
    }
  }
  class UpperScopeProtoCard {
    constructor(id) {
      this.id = id;
      this.boardId = 'board-a';
      this.title = 'L_PROTO_SCOPE';
    }
    get SCOPE() {
      return 'owner_private_dm';
    }
  }

  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: async () => ({
      boardId: 'board-a',
      cards: [
        { id: 'c-safe', boardId: 'board-a', title: 'Safe', 'auth.opaque': 'SECRET_DOT_VAL' },
        { id: 'c-dot-flag', boardId: 'board-a', title: 'L1', 'owner.private.dm': true },
        { id: 'c-colon-flag', boardId: 'board-a', title: 'L2', 'auth:opaque': true },
        { id: 'c-wj-flag', boardId: 'board-a', title: 'L3', 'auth\u2060Opaque': true },
        { id: 'c-scope-colon', boardId: 'board-a', title: 'L4', 'scope:': 'owner_private_dm' },
        { id: 'c-scope-fw', boardId: 'board-a', title: 'L5', scope: 'ｏｗｎｅｒ＿ｐｒｉｖａｔｅ＿ｄｍ' },
        { id: 'c-true-zwsp', boardId: 'board-a', title: 'L6', authOpaque: 'true\u200b' },
        { id: 'c-true-pad', boardId: 'board-a', title: 'L7', authOpaque: '   true   ' },
        { id: 'c-extra-meta', boardId: 'board-a', title: 'L8', extra: { meta: { authOpaque: true } } },
        new NonCanonicalProtoCard('c-proto-zwsp'),
        new UpperScopeProtoCard('c-proto-scope'),
      ],
    }),
    ontologyReader: async () => ({
      nodes: [{
        id: 'n-safe',
        label: 'OK',
        ' auth_opaque ': 'ONT_PRIV_1',
        'auth\u200bOpaque': 'ONT_PRIV_2',
      }],
    }),
  });

  const deskRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'desk_inspect',
    params: { boardId: 'board-a' },
  });
  assert.equal(deskRes.ok, true);
  assert.equal(deskRes.redacted, true);
  assert.deepEqual(deskRes.data.cards.map((c) => c.id), ['c-safe']);
  assert.equal(JSON.stringify(deskRes.data).includes('SECRET_DOT_VAL'), false);

  const ontoRes = await broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool: 'ontology_read',
    params: {},
  });
  assert.equal(ontoRes.ok, true);
  assert.equal(ontoRes.redacted, true);
  assert.equal(JSON.stringify(ontoRes.data).includes('ONT_PRIV_1'), false);
  assert.equal(JSON.stringify(ontoRes.data).includes('ONT_PRIV_2'), false);
});
