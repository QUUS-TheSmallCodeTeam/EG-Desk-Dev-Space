import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

function makeBroker(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-fx-resbroker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const { vpcId, leaseRevision } = registry.createSession({
    vpcId: 'vpc:fx-resbroker', label: 'FX resbroker', agentProfileId: 'qa', computeAccount: 'acct:fx-resbroker',
    lease: { allowTools: ['desk_inspect', 'board_read', 'ontology_read'], allowBoardIds: ['board-a'], allowPaths: [dir] },
  });
  let payload;
  const broker = createOwnerResourceBroker({
    registry, persistReceipts: false, deskInspector: () => payload, ontologyReader: () => payload,
  });
  return async (tool, raw, redacted = true) => {
    payload = raw;
    const params = tool === 'board_read' ? { boardId: 'board-a' } : {};
    const res = await broker.executeFeed({ vpcId, leaseRevision, tool, params });
    assert.equal(res.ok, true, res.code);
    assert.equal(res.redacted, redacted);
    return res.data;
  };
}

const card = (id, extra = {}) => ({ id, boardId: 'board-a', title: `T_${id}`, ...extra });
const good = card('good');
const node = { id: 'public' };
const hidden = (entry, key, value) => Object.defineProperty(entry, key, { value });
function inherited(entry, proto) {
  for (let i = 1; i < 8; i++) proto = Object.create(proto);
  return Object.setPrototypeOf(entry, proto);
}

test('fx-resbroker F5: own false shadows inherited true; unrelated getters are never evaluated', async (t) => {
  const read = makeBroker(t);
  let calls = 0;
  const lazy = Object.defineProperty(card('lazy'), 'detail', {
    enumerable: true, get() { calls++; throw new Error('not loaded'); },
  });
  const shadow = Object.setPrototypeOf(card('shadow', { authOpaque: false }), { authOpaque: true });
  const data = await read('desk_inspect', { cards: [shadow, lazy] }, false);
  assert.equal(calls, 0);
  assert.deepEqual(data.cards, [card('shadow', { authOpaque: false }), card('lazy')]);
});

test('fx-resbroker F5: distant marker data and getters use the same spelling rules', async (t) => {
  const read = makeBroker(t);
  const cards = [good, inherited(card('hidden'), hidden({}, 'auth\u200bOpaque', true)),
    inherited(card('getter'), { get ['OWNER_PRIVATE_DM']() { return true; } })];
  assert.deepEqual((await read('board_read', { cards })).cards, [good]);
});

for (const [tool, key] of [['desk_inspect', 'cards'], ['ontology_read', 'nodes']]) {
  test(`fx-resbroker F6: ${tool} preserves primitive and boxed empty flags without redaction`, async (t) => {
    const read = makeBroker(t);
    const records = [];
    for (const field of ['opaque', 'authOpaque', 'privateDm', 'isOwnerPrivateDm', 'ownerPrivateDm']) {
      for (const value of [false, null, 0, '', new Boolean(false), new String(''), new Number(0)]) {
        records.push(card(`c${records.length}`, { [field]: value }));
      }
    }
    const raw = { [key]: records };
    assert.deepEqual(await read(tool, raw, false), JSON.parse(JSON.stringify(raw)));
  });
}

test('fx-resbroker F4: public cards survive intact while scope and visibility variants are removed', async (t) => {
  const read = makeBroker(t);
  const keep = [card('one', { url: 'https://example.test/page', scope: 'desk_public', note: 'hello', opaque: false }),
    card('two', { kind: 'memo', type: 'note', extra: { meta: { weight: 3, authOpaque: false } } })];
  const cards = [...keep, card('private', { authOpaque: true })];
  for (const field of ['scope', 'visibility', 'kind', 'type']) {
    for (const sep of ['#', '・', ';']) {
      cards.push(card(`c${cards.length}`, { [field]: new String(['owner', 'private', 'dm'].join(sep)) }));
    }
  }
  assert.deepEqual((await read('desk_inspect', { cards })).cards, keep);
});

test('fx-resbroker F4: ontology direct, hidden, inherited and normalized markers remove only their records', async (t) => {
  const read = makeBroker(t);
  const nodes = [node, { id: 'a', authOpaque: true }, hidden({ id: 'b' }, 'AUTH_OPAQUE', true),
    inherited({ id: 'c' }, { opaque: true }), { id: 'd', scope: new String('owner;private;dm') },
    { id: 'e', status: 'for\u200bbidden' }, { id: 'f', scope: { kind: 'owner#private#dm' } }];
  const edges = nodes.slice(1).map(({ id }) => ({ from: id, to: 'public' }));
  assert.deepEqual(await read('ontology_read', { nodes, edges }), { nodes: [node], edges: [] });
});

test('fx-resbroker F4: throwing ontology markers leave public siblings and remove dependent edges', async (t) => {
  const read = makeBroker(t);
  for (const key of ['prohibited', 'scope', 'status', 'type', 'snapshotStatus']) {
    const bad = Object.defineProperty({ id: 'bad' }, key, { get() { throw new Error('not loaded'); } });
    const raw = { nodes: [node, bad], edges: [{ from: 'bad', to: 'public' }] };
    assert.deepEqual(await read('ontology_read', raw), { nodes: [node], edges: [] }, key);
  }
});

test('fx-resbroker F7: root and deep relation maps and arrays preserve only allowed IDs', async (t) => {
  const read = makeBroker(t);
  const relations = { a: { b: { c: new String('doc-x'), good: new String('public') } },
    list: [[new String('doc-x'), 'public']], 'doc-x': ['public'] };
  const clean = { a: { b: { good: 'public' } }, list: [['public']] };
  const raw = { forbidRules: ['doc-x'], relations, nodes: [{ ...node, relations }] };
  assert.deepEqual(await read('ontology_read', raw), { relations: clean, nodes: [{ ...node, relations: clean }] });
});

test('fx-resbroker F7: blocked edge refId and fact occurrence edge id propagate to later references', async (t) => {
  const read = makeBroker(t);
  const safe = { id: 'safe', from: 'public' };
  const facts = [{ id: 'fact', occurrences: [{ id: 'occ', referenceEdges: [{ id: 'nested', from: 'doc-x' }] }] }];
  const edges = [safe, { id: 'dep', from: 'alias' }, { id: 'other', to: 'nested' },
    { id: 'blocked', from: 'doc-x', refId: new String('alias') }];
  const data = await read('ontology_read', { forbidRules: ['doc-x'], facts, edges });
  assert.deepEqual(data.edges, [safe]);
  assert.deepEqual(data.facts, [{ id: 'fact', occurrences: [{ id: 'occ', referenceEdges: [] }] }]);
});

test('fx-resbroker F8: both IDs of each board must agree after unboxing and trimming', async (t) => {
  const read = makeBroker(t);
  const keep = [{ id: 'board-a' }, { boardId: 'board-a', id: ' board-a ' }];
  const boards = [...keep, { boardId: 'board-a', id: new String('board-b') }, { id: 'board-a', boardId: 'board-b' }];
  assert.deepEqual((await read('desk_inspect', { boards })).boards, keep);
});

test('fx-resbroker F4: ontology flag names and policy text share compact normalization', async (t) => {
  const read = makeBroker(t);
  const nodes = [node, { id: 'a', 'Prohi\u200bbited': true }, { id: 'b', status: 'do#not#remember' },
    hidden({ id: 'c' }, 'Ｓｔａｔｕｓ', 'forbidden'), inherited({ id: 'd' }, { 'memory.policy': 'memory;forbid' })];
  assert.deepEqual(await read('ontology_read', { nodes }), { nodes: [node] });
});

test('fx-resbroker F7: deeper occurrences and relation edges propagate through reverse-ordered chains', async (t) => {
  const read = makeBroker(t);
  const safe = { id: 'safe', from: 'public' };
  const blocked = { id: 'blocked', refId: 'alias', from: 'doc-x' };
  const facts = [{ id: 'fact', occurrences: [{ id: 'a', occurrences: [{ id: 'b', referenceEdges: [blocked] }] }] }];
  const chain = Array.from({ length: 22 }, (_, i) => ({ id: `e${i}`, from: i ? `e${i - 1}` : 'alias' })).reverse();
  for (const field of [{ facts }, { relations: [blocked] }, { nodes: [{ ...node, relations: [blocked] }] }]) {
    const raw = { ...field, forbidRules: ['doc-x'], edges: [safe, ...chain] };
    const data = await read('ontology_read', raw);
    assert.deepEqual(data.edges, [safe]);
    assert.equal(JSON.stringify(data).includes('doc-x'), false);
  }
});

for (const field of ['nodes', 'facts', 'snapshots', 'occurrences', 'edges', 'referenceEdges', 'relationEdges']) {
  test(`fx-resbroker F7: ${field} getter returns fresh records`, async (t) => {
    const read = makeBroker(t);
    let calls = 0;
    const raw = {
      get [field]() {
        calls += 1;
        return [{ ...node }, { id: 'blocked', prohibited: true }, { id: 'private', authOpaque: true }];
      },
    };
    assert.deepEqual(await read('ontology_read', raw), { [field]: [node] });
    assert.equal(calls, 1);
  });
}

for (const field of ['occurrences', 'referenceEdges', 'relationEdges']) {
  test(`fx-resbroker F7: nested ${field} getter returns fresh references`, async (t) => {
    const read = makeBroker(t);
    let calls = 0;
    const parent = {
      ...node,
      get [field]() {
        calls += 1;
        return [{ id: 'blocked', targetId: 'doc-x' }];
      },
    };
    const raw = { forbidRules: ['doc-x'], nodes: [parent] };
    assert.deepEqual(await read('ontology_read', raw), { nodes: [{ ...node, [field]: [] }] });
    const bad = { id: 'bad', get [field]() { throw new Error('not loaded'); } };
    const mixed = { nodes: [node, bad], edges: [{ from: 'bad' }] };
    assert.deepEqual(await read('ontology_read', mixed), { nodes: [node], edges: [] });
    assert.equal(calls, 1);
  });
}

test('fx-resbroker F7: indexed getter returns fresh records', async (t) => {
  const read = makeBroker(t);
  const nodes = [node];
  let calls = 0;
  Object.defineProperty(nodes, 1, {
    get() {
      calls += 1;
      return { id: 'blocked', authOpaque: true };
    },
  });
  assert.deepEqual(await read('ontology_read', { nodes }), { nodes: [node] });
  assert.equal(calls, 1);

  const partial = [node];
  Object.defineProperty(partial, 1, { get() { throw new Error('not loaded'); } });
  assert.deepEqual(await read('ontology_read', { nodes: partial }), { nodes: [node] });

  const shared = [];
  let sharedCalls = 0;
  Object.defineProperty(shared, 0, { get() { sharedCalls += 1; return { ...node }; } });
  const raw = { nodes: shared, facts: shared };
  assert.deepEqual(await read('ontology_read', raw, false), { nodes: [node], facts: [node] });
  assert.equal(sharedCalls, 1);
  assert.deepEqual(await read('ontology_read', raw, false), { nodes: [node], facts: [node] });
  assert.equal(sharedCalls, 2, 'snapshots must not cross reads');
});

test('fx-resbroker F2: collecting relations does not turn a Proxy into a plain list', async (t) => {
  const read = makeBroker(t);
  const raw = { nodes: [{ ...node, relations: new Proxy([{ id: 'blocked' }], {}) }] };
  assert.deepEqual(await read('ontology_read', raw), { nodes: [node] });

  let traps = 0;
  const proxy = new Proxy([{ id: 'blocked' }], {
    get(target, key, receiver) {
      traps += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  const mixed = { nodes: [{ ...node, referenceEdges: proxy }], edges: proxy };
  assert.deepEqual(await read('ontology_read', mixed), { nodes: [{ ...node, referenceEdges: [] }], edges: [] });
  assert.equal(traps, 0);
});

for (const field of ['nodes', 'facts']) {
  for (const accessor of [false, true]) {
    test(`fx-resbroker F7: ${field} sharing snapshots propagates every ID, accessor=${accessor}`, async (t) => {
      const read = makeBroker(t);
      const makeItem = () => ({ id: 'blocked', targetId: 'doc-x', snapshotId: 'ss', documentId: 'doc' });
      const shared = [makeItem()];
      let calls = 0;
      if (accessor) Object.defineProperty(shared, 0, { get() { calls++; return makeItem(); } });
      const safe = { id: 'safe', from: 'public' };
      const edges = [safe, { id: 'later', from: 'first' }, { id: 'first', from: 'ss' }, { id: 'second', to: 'doc' }];
      const raw = { forbidRules: ['doc-x'], [field]: shared, snapshots: shared, edges };
      assert.deepEqual(await read('ontology_read', raw), { [field]: [], snapshots: [], edges: [safe] });
      assert.equal(calls, accessor ? 1 : 0);
      const allowed = { id: 'good', targetId: 'public', snapshotId: 'ss', documentId: 'doc' };
      const kept = [allowed];
      const clean = { [field]: kept, snapshots: kept, edges };
      assert.deepEqual(await read('ontology_read', clean, false), clean);
    });
  }
}
