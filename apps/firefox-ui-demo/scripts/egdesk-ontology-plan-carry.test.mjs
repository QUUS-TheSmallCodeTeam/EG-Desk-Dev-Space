// A fact told in a conversation makes a new present. What the plan says about a part that is still there has to go on from the new record, and a record
// made before those lines were written has to read the same. Nothing is said about a part that was left out, added now, or cannot be told from another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { buildOntologyHumanModel, buildOntologyVisualGraphModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const SEED = JSON.parse(readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8'));
const SUBJECT = 'company-server';
let turn = 0;
const said = () => ({ confirmationId: 'plan-carry-' + (turn += 1) });

function place(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-plan-carry-')));
  const opened = [];
  t.after(() => { for (const store of opened) store.close(); rmSync(dir, { recursive: true, force: true }); });
  return (name, graph = null) => {
    const store = openOntologyStore({ dbPath: path.join(dir, name + '.sqlite') });
    opened.push(store);
    if (graph) store.importGraph(graph);
    return store;
  };
}
const tell = (store, extra = {}) => store.applySnapshotCreate({ mode: 'present', subject: { existingId: SUBJECT }, components: [],
  body: '# 회사 서버\n\n메모리를 늘렸다.', provenance: said(), ...extra });
const reader = graph => buildOntologyHumanModel({ ...graph, mapV2: true, windowLog: true }, { subjectId: SUBJECT }).focusedTopic.reader;
const plan = graph => reader(graph).timeline.find(frame => frame.planned);
const now = graph => reader(graph).columns.find(column => column.slice === 'present').frames[0];
const lines = frame => [...frame.changes, ...frame.continued].filter(link => link.before && link.after)
  .map(link => [link.before.label, link.kind, link.after.label].join(' ')).sort();
const PLANNED = ['MacBook replaced_by 서버랙', 'macOS migrates_to Windows OS', '컴퓨터 reconfigured_as 컴퓨터 / PC'];
const KEPT = ['CPU', 'Disk', 'MacBook', 'RAM', 'macOS', '컴퓨터'].map(label => label + ' continues_as ' + label);

// The record as it was made before: the new present says only that the whole goes on.
function asWrittenBefore(graph) {
  const made = structuredClone(graph);
  for (const snapshot of made.snapshots) {
    if (!/@present-\d+$/.test(snapshot.snapshotId)) continue;
    const own = new Set(snapshot.occurrences.map(item => item.refId));
    const keep = edge => own.has(edge.targetRef) && (own.has(edge.sourceRef) || edge.targetRef === snapshot.rootRef);
    snapshot.referenceEdges = snapshot.referenceEdges.filter(keep);
    const doc = made.nodes.find(node => node.id === snapshot.id);
    doc.referenceEdges = doc.referenceEdges.filter(keep);
    made.referenceEdges = made.referenceEdges.filter(edge => edge.declaredBy !== snapshot.id || keep(edge));
  }
  return made;
}

test('a new present keeps what the plan says about every part it took along', t => {
  const store = place(t)('told', SEED);
  assert.deepEqual(lines(plan(store.readGraph())), PLANNED, 'before anything is told');
  const before = store.readGraph();
  const made = tell(store, { components: [{ key: 'nas', parentKey: null, relation: 'runs_on', kind: 'hardware', newConcept: { label: 'NAS', body: '# NAS\n\n본문' } }] });
  const graph = store.readGraph();
  const next = plan(graph);
  assert.equal(next.basis, now(graph).key, 'the plan goes on from the new present');
  assert.deepEqual(lines(next), PLANNED);
  assert.deepEqual(lines(now(graph)), KEPT, 'and each part it took along is the same part as before');
  assert.ok(!graph.referenceEdges.some(edge => /nas/i.test(edge.sourceRef + edge.targetRef)), 'nothing is said about the part added now');
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });
  store.revertChange(made.changeId);
  const back = store.readGraph();
  for (const name of ['nodes', 'edges', 'snapshots', 'occurrences', 'referenceEdges']) assert.deepEqual(back[name], before[name], name);
});

test('a memory of a part stays with that part when a new present takes it along, and goes back to the whole when the part is left out', t => {
  const memory = (id, extra) => ({ id, type: 'fact', label: id, value: id, displayFact: id, layer: 'runtime', timeSlice: null, subjectId: null, snapshotId: null, aliases: [], relations: {},
    relationEdges: [], occurrences: [], referenceEdges: [], path: `ontology/facts/${id}.md`, ontologyPath: `facts/${id}.md`, ...extra });
  const holder = (graph, name) => {
    const told = { ...graph, mapV2: true, windowLog: true, nodes: [...graph.nodes, memory('RAM은 32GB', { about: 'ram' }),
      memory('Disk는 1TB', { about: 'disk', subjectId: SUBJECT, snapshotId: SUBJECT + '@present', timeSlice: 'present', occurrenceId: 'present.server.computer.macbook.disk' })] };
    const map = buildOntologyVisualGraphModel(told, { hvm: buildOntologyHumanModel(told, { subjectId: SUBJECT }), focusedSubjectId: SUBJECT, width: 760, height: 520 });
    const dot = map.nodes.find(node => node.label.endsWith(name));
    return map.nodes.find(node => node.id === map.edges.find(edge => edge.target === dot.id).source).label;
  };
  const store = place(t)('memory', SEED);
  for (let times = 0; times < 3; times += 1) {
    const graph = store.readGraph();
    for (const [name, one] of [['as it is written now', graph], ['as it was written before', asWrittenBefore(graph)]]) {
      assert.equal(holder(one, 'RAM은 32GB'), 'RAM', `${times} new presents, ${name}: by what it is about`);
      assert.equal(holder(one, 'Disk는 1TB'), 'Disk', `${times} new presents, ${name}: by the very part it was recorded of`);
    }
    tell(store);
  }
  const laptop = store.readGraph().occurrences.filter(item => /@present(-\d+)?$/.test(item.snapshotId) && item.label === 'MacBook').at(-1);
  tell(store, { drop: { refId: laptop.refId } });
  for (const name of ['RAM은 32GB', 'Disk는 1TB']) assert.equal(holder(store.readGraph(), name), '회사 서버', name);
});

test('a part left out of the new present has no line to the plan, and its neighbours keep theirs', t => {
  const store = place(t)('dropped', SEED);
  const laptop = store.readGraph().occurrences.find(item => item.snapshotId === SUBJECT + '@present' && item.label === 'MacBook');
  tell(store, { drop: { refId: laptop.refId } });
  const graph = store.readGraph();
  assert.deepEqual(lines(plan(graph)), ['컴퓨터 reconfigured_as 컴퓨터 / PC']);
  assert.deepEqual(lines(now(graph)), ['컴퓨터 continues_as 컴퓨터']);
  assert.deepEqual(lines(plan(asWrittenBefore(graph))), ['컴퓨터 reconfigured_as 컴퓨터 / PC'], 'the earlier record says no more than that either');
});

test('a record made before opens as it is, reads the same, and goes on when something is told over it', t => {
  const open = place(t);
  const first = open('first', SEED);
  tell(first);
  const old = asWrittenBefore(first.readGraph());
  assert.ok(old.referenceEdges.length < first.readGraph().referenceEdges.length);
  const store = open('old', old);
  assert.deepEqual(store.integrity(), { ok: true, issues: [] });
  assert.deepEqual(store.readGraph().referenceEdges, old.referenceEdges, 'nothing is written on opening');
  const again = open('old');
  assert.deepEqual(again.readGraph().referenceEdges, old.referenceEdges);
  assert.deepEqual(lines(plan(old)), PLANNED);
  assert.deepEqual(lines(now(old)), KEPT);
  tell(again);
  const twice = again.readGraph();
  assert.equal(now(twice).key, 'snapshot:' + SUBJECT + '@present-3');
  assert.deepEqual(lines(plan(twice)), PLANNED);
  assert.deepEqual(lines(plan(asWrittenBefore(twice))), PLANNED, 'two such records in a row');
  again.applySnapshotTransition({ kind: 'complete', snapshotId: SUBJECT + '@future', body: '# 옮김\n\n옮겼다.', provenance: said() });
  assert.deepEqual(lines(now(asWrittenBefore(again.readGraph()))), PLANNED, 'and when the plan has come true');
});

test('no line is made up where the record gives no ground for one', t => {
  const store = place(t)('apart', SEED);
  // An earlier state told on its own, with the same names. It was never the present that the parts were taken from.
  store.applySnapshotCreate({ mode: 'past', subject: { existingId: SUBJECT }, body: '# 처음\n\n맥북 한 대로 시작했다.', provenance: said(), components: [
    { key: 'pc', parentKey: null, relation: 'runs_on', kind: 'hardware', conceptId: 'computer' },
    { key: 'mac', parentKey: 'pc', relation: 'instance_of', kind: 'hardware', conceptId: 'macbook' }] });
  assert.equal(now(store.readGraph()).basis, 'snapshot:' + SUBJECT + '@past');
  assert.deepEqual(lines(now(store.readGraph())), []);
  // Two of a kind on one parent: which is which is not recorded.
  tell(store);
  const graph = asWrittenBefore(store.readGraph());
  const current = graph.snapshots.find(item => item.timeSlice === 'present');
  for (const rows of [graph.occurrences, current.occurrences]) for (const item of rows) {
    if (item.snapshotId !== undefined && item.snapshotId !== current.snapshotId) continue;
    if (item.refId.endsWith('.macbook') || item.parentRef?.endsWith('.macbook')) {
      if (item.refId.startsWith(current.rootRef)) { item.refId = item.refId.replace('.macbook', '.macbook-b'); if (item.parentRef.endsWith('.macbook')) item.parentRef += '-b'; }
    }
  }
  assert.deepEqual(lines(plan(graph)), ['컴퓨터 reconfigured_as 컴퓨터 / PC']);
});
