import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openVpcSessionRegistry } from '../helper/egdesk-vpc-session.mjs';
import { createOwnerResourceBroker } from '../helper/egdesk-resource-broker.mjs';

// Invariants of the resource broker filters:
// 1. A card or ontology record that is marked private or opaque is never handed on, whatever spelling, invisible
//    characters, boxing or property kind (enumerable, hidden, inherited) carries the marker.
// 2. Records without a marker come out exactly as they went in (no unrelated getter is run, no flag is rewritten).
// 3. Everything that refers to a forbidden ontology id is removed, wherever it sits in the payload.

function makePrivateTmpDir(t) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'egd-fx-resbroker-')));
  fs.chmodSync(base, 0o700);
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  return base;
}

function makeBroker(t, { desk, ontology } = {}) {
  const dir = makePrivateTmpDir(t);
  const registry = openVpcSessionRegistry({ dataDir: path.join(dir, 'data') });
  const session = registry.createSession({
    vpcId: 'vpc:fx-resbroker',
    label: 'FX resbroker',
    agentProfileId: 'qa',
    computeAccount: 'acct:fx-resbroker',
    lease: { allowTools: ['desk_inspect', 'ontology_read', 'file_read'], allowBoardIds: ['board-a'], allowPaths: [dir] },
  });
  const broker = createOwnerResourceBroker({
    registry,
    persistReceipts: false,
    deskInspector: desk ? async () => desk() : undefined,
    ontologyReader: ontology ? async () => ontology() : undefined,
  });
  const call = (tool, params = {}) => broker.executeFeed({
    vpcId: session.vpcId,
    leaseRevision: session.leaseRevision,
    tool,
    params,
  });
  return { call, dir };
}

const card = (id, extra = {}) => ({ id, boardId: 'board-a', title: `T_${id}`, ...extra });

function withHidden(base, key, value) {
  Object.defineProperty(base, key, { value, enumerable: false, configurable: true, writable: true });
  return base;
}

test('fx-resbroker F5: a card class with an unrelated throwing getter survives and the getter never runs', async (t) => {
  let unrelatedCalls = 0;
  class LazyCard {
    constructor() {
      this.id = 'c-lazy';
      this.boardId = 'board-a';
      this.title = 'T_lazy';
    }
    get lazyDetail() {
      unrelatedCalls += 1;
      throw new Error('not loaded');
    }
  }
  class OpaqueGetterCard {
    constructor(id) {
      this.id = id;
      this.boardId = 'board-a';
      this.title = `T_${id}`;
    }
    get authOpaque() { return true; }
  }
  class SpelledGetterCard {
    constructor(id) {
      this.id = id;
      this.boardId = 'board-a';
      this.title = `T_${id}`;
    }
    get ['AUTH_OPAQUE']() { return 'true'; }
  }
  class ThrowingMarkerGetterCard {
    constructor() {
      this.id = 'c-throwing-marker';
      this.boardId = 'board-a';
    }
    get scope() { throw new Error('boom'); }
  }
  const { call } = makeBroker(t, {
    desk: () => ({
      boardId: 'board-a',
      cards: [
        card('c-plain'),
        new LazyCard(),
        new OpaqueGetterCard('c-getter-opaque'),
        new SpelledGetterCard('c-getter-spelled'),
        new ThrowingMarkerGetterCard(),
      ],
    }),
  });
  const res = await call('desk_inspect', { boardId: 'board-a' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.cards.map((c) => c.id).sort(), ['c-lazy', 'c-plain']);
  assert.equal(unrelatedCalls, 0, 'unrelated getter must not be called');
});

test('fx-resbroker F1: hidden (non-enumerable) markers are found in any spelling', async (t) => {
  const hiddenMarkers = [
    ['AUTH_OPAQUE', true],
    ['auth\u200bOpaque', 'true'],
    ['auth.opaque', true],
    ['owner.private.dm', true],
    ['owner;private;dm', true],
    ['SCOPE', 'owner_private_dm'],
    ['visibility', 'owner private dm'],
    ['URL', 'https://claude.ai/login'],
    ['Last_Observed_URL', 'https://claude.ai/login'],
    ['sensitive', true],
  ];
  const cards = [card('c-ok')];
  for (const [key, value] of hiddenMarkers) {
    cards.push(withHidden(card(`c-hidden-${cards.length}`), key, value));
  }
  const { call } = makeBroker(t, { desk: () => ({ boardId: 'board-a', cards }) });
  const res = await call('desk_inspect', { boardId: 'board-a' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.cards.map((c) => c.id), ['c-ok']);
});

test('fx-resbroker F4: separators, fullwidth and padded flag values, and invisible characters in tool names cannot hide a marker', async (t) => {
  const marked = [
    { key: 'auth;opaque', value: true },
    { key: 'owner;private;dm', value: true },
    { key: 'auth#opaque', value: true },
    { key: 'auth opaque', value: true },
    { key: 'authOpaque', value: '\uff54\uff52\uff55\uff45' },
    { key: 'authOpaque', value: new String('\uff54\uff52\uff55\uff45') },
    { key: 'authOpaque', value: `${' '.repeat(65)}true` },
    { key: 'authOpaque', value: `true${'\u200b'.repeat(80)}` },
    { key: 'auth\u2061Opaque', value: true },
    { key: 'auth\u061cOpaque', value: true },
    { key: 'auth\u180eOpaque', value: true },
    { key: 'auth\u3164Opaque', value: true },
  ];
  const cards = [card('c-ok')];
  for (const { key, value } of marked) {
    cards.push(card(`c-marked-${cards.length}`, { [key]: value }));
  }
  const { call, dir } = makeBroker(t, { desk: () => ({ boardId: 'board-a', cards }) });
  const res = await call('desk_inspect', { boardId: 'board-a' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.cards.map((c) => c.id), ['c-ok']);

  fs.writeFileSync(path.join(dir, 'secret-note.txt'), 'ok');
  for (const tool of ['owner\u2061private\u2061dm', 'owner\u061cprivate\u061cdm', 'owner\u180eprivate\u180edm', 'owner\u3164private\u3164dm', 'owner;private;dm']) {
    const denied = await call(tool, { path: path.join(dir, 'secret-note.txt') });
    assert.equal(denied.ok, false);
    assert.equal(denied.receipt.targetLabel, '[forbidden-scope]', `tool ${JSON.stringify(tool)}`);
  }
});

test('fx-resbroker F6: ordinary ontology flags that are false come out unchanged and are not reported as redacted', async (t) => {
  const nodes = [
    { id: 'n1', label: 'Public', opaque: false, authOpaque: false },
    { id: 'n2', label: 'Plain', opaque: null, isOwnerPrivateDm: false, privateDm: 0 },
    { id: 'n3', label: 'Third' },
  ];
  const { call } = makeBroker(t, { ontology: () => ({ nodes: nodes.map((n) => ({ ...n })) }) });
  const res = await call('ontology_read', {});
  assert.equal(res.ok, true);
  assert.equal(res.redacted, false);
  assert.deepEqual(res.data.nodes, nodes);
});

test('fx-resbroker F6 counterpart: a private flag that carries content is still stripped from ontology records', async (t) => {
  const { call } = makeBroker(t, {
    ontology: () => ({
      nodes: [{ id: 'n-safe', label: 'OK', authOpaque: 'ONT_PRIV_A', 'auth;opaque': 'ONT_PRIV_B', ' owner_private_dm ': 'ONT_PRIV_C' }],
    }),
  });
  const res = await call('ontology_read', {});
  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  const text = JSON.stringify(res.data);
  for (const leaked of ['ONT_PRIV_A', 'ONT_PRIV_B', 'ONT_PRIV_C']) assert.equal(text.includes(leaked), false, leaked);
  assert.equal(res.data.nodes[0].id, 'n-safe');
});

test('fx-resbroker F7: boxed ids, top-level relationEdges, boxed snapshot type and boxed prohibition flags cannot carry forbidden ontology ids', async (t) => {
  const { call } = makeBroker(t, {
    ontology: () => ({
      forbidRules: ['doc-x'],
      nodes: [
        {
          id: 'n-keep',
          label: 'Keep',
          relations: {
            arr: [new String('doc-x'), 'n-safe'],
            single: new String('doc-x'),
            nested: { inner: new String('doc-x'), list: [new String('doc-x'), 'n-ok'], fine: 'n-fine' },
          },
        },
        { id: 'n-snap', type: new String('snapshot'), documentId: 'doc-x', snapshotId: 'snap-1' },
        { id: 'n-dep', label: 'Dependent', snapshotId: 'snap-1' },
        { id: 'n-prohibited', label: 'Prohibited', prohibited: new Boolean(true) },
        { id: 'n-forbidden', label: 'Forbidden', forbidden: new Boolean(true) },
        { id: 'n-other', label: 'Other' },
      ],
      relationEdges: [
        { id: 're-1', from: 'doc-x', to: 'n-keep' },
        { id: 're-2', from: 'n-keep', to: 'n-other' },
      ],
    }),
  });
  const res = await call('ontology_read', {});
  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  const text = JSON.stringify(res.data);
  assert.equal(text.includes('doc-x'), false, 'forbidden id leaked');
  assert.equal(text.includes('"0":"d"'), false, 'boxed string was spread into characters');
  assert.deepEqual(res.data.nodes.map((n) => n.id).sort(), ['n-keep', 'n-other']);
  assert.deepEqual(res.data.nodes.find((n) => n.id === 'n-keep').relations, {
    arr: ['n-safe'],
    nested: { list: ['n-ok'], fine: 'n-fine' },
  });
  assert.deepEqual(res.data.relationEdges.map((e) => e.id), ['re-2']);
});

test('fx-resbroker F2: an ontology payload that is itself a Proxy is not passed on', async (t) => {
  const { call } = makeBroker(t, {
    ontology: () => new Proxy({ nodes: [{ id: 'n-proxy-root', label: 'SECRET_ROOT_PROXY' }] }, {}),
  });
  const res = await call('ontology_read', {});
  assert.equal(res.ok, true);
  assert.equal(res.redacted, true);
  assert.equal(JSON.stringify(res.data ?? null).includes('SECRET_ROOT_PROXY'), false);
});

test('fx-resbroker: records without any marker come out the same as before (benign matrix)', async (t) => {
  const cards = [
    card('c-1', { url: 'https://example.test/page', scope: 'desk_public', note: 'hello', opaque: false }),
    card('c-2', { kind: 'memo', type: 'note', extra: { meta: { weight: 3, authOpaque: false } } }),
    card('c-3', { url: 'file:///tmp/example.txt', sensitive: false, visibility: 'board' }),
    card('c-4', { title: 'true', body: `${' '.repeat(70)}text`, authOpaque: 'false' }),
  ];
  const { call } = makeBroker(t, { desk: () => ({ boardId: 'board-a', cards }) });
  const res = await call('desk_inspect', { boardId: 'board-a' });
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.cards.map((c) => c.id), ['c-1', 'c-2', 'c-3', 'c-4']);
  assert.equal(res.data.cards[0].url, 'https://example.test/page');
  assert.equal(res.data.cards[1].extra.meta.weight, 3);
  assert.equal(res.data.cards[3].body.trim(), 'text');
});
