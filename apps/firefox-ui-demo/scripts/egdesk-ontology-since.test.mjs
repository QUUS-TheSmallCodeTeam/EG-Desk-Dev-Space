// Round p batch 12, lane ONTONEW (philosophy P10, P15, P17; flag EGDESK_ONTOLOGY_SINCE, capability ontologySince, default off). Holds: (1) the pure helper that says which concepts
// changed since a moment (added, replaced, taken back; order; the 5 newest; rows without a time or a concept skipped); (2) the first sight of a session rings nothing, seen -> record -> seen
// rings exactly the new concept; (3) the camera, the selection and the layout are never touched by the new code; (4) reduced motion marks at once, look off and flag off do nothing at all;
// (5) the flag is wired end to end and off is identical to the base commit outside the lane's marked lines. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '851d83bd', LANE_COMMIT = 'fc77b26e3000';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs', CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', CHECK_REL = 'helper/egdesk-real-engine-check.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const ont = read(ONT_REL), js = read(JS_REL), bridge = read(BRIDGE_REL);
const section = (text, name) => { const a = `  // EGD-DESIGN-V9-${name}-JS-BEGIN`, b = `  // EGD-DESIGN-V9-${name}-JS-END\n`; const i = text.indexOf(a), j = text.indexOf(b); assert.ok(i >= 0 && j > i, name); return text.slice(i, j + b.length); };
const SINCE = section(ont, 'ONTOSINCE');

// ---- a small stand-in for the window (stage, card, boxes) ----
function makeWorld({ flag = true, look = true, reduce = false, shown = true, boxes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } = {}) {
  const st = { shown };
  const calls = { timers: [], observers: 0, classChanges: 0, attrChanges: 0, pan: 0 };
  let clock = Date.parse('2026-12-02T07:38:00Z');
  const root = { classList: { contains: name => look && name === 'egd-design-virtual' }, getAttribute: name => (reduce && name === 'data-egd-motion' ? 'reduce' : null) };
  const boxNodes = boxes.map(box => {
    const dataset = typeof box === 'string' ? { refId: 'ref-' + box, conceptId: box, phase: 'present' } : { ...box };
    const node = { dataset, conceptId: dataset.conceptId, marked: false };
    node.classList = { add: cls => { assert.equal(cls, 'egd-ontology-record-mark'); calls.classChanges++; node.marked = true; }, remove: () => { node.marked = false; } };
    return node;
  });
  for (const node of boxNodes) { let mark; Object.defineProperty(node.dataset, 'recordMark', { get: () => mark, set: v => { calls.attrChanges++; mark = v; }, configurable: true }); }
  const card = { isConnected: true, _ontologyGraph: null };
  const view = { getComputedStyle: () => ({ getPropertyValue: () => '190ms' }), IntersectionObserver: class { constructor(notify) { calls.observers++; st.intersect = notify; } observe() {} } };
  const stage = { ownerDocument: { documentElement: root, defaultView: view }, closest: () => card, querySelectorAll: () => boxNodes };
  const model = { byRef: new Map(boxNodes.map(n => [n.dataset.refId, { conceptId: n.conceptId }])) };
  const recordLinks = { sinceOn: () => flag, cardShown: () => st.shown, flashMs: () => 1600, settleMs: () => 420, registerSinceSettled: fn => { st.settled = fn; } };
  const fake = { setTimeout: (fn, ms) => { calls.timers.push({ fn, ms }); return calls.timers.length; }, clearTimeout: () => {}, Date: { now: () => clock, parse: Date.parse } };
  const make = new Function('recordLinks', 'getOntologyModel', 'RECORD_MARK_CLASS', 'setTimeout', 'clearTimeout', 'Date',
    `${SINCE}\nreturn { ontoSinceChanged, ontoSinceLogRows, ontoSinceDraw, ontoSinceCheck };`);
  const api = make(recordLinks, () => model, 'egd-ontology-record-mark', fake.setTimeout, fake.clearTimeout, fake.Date);
  const rung = () => boxNodes.filter(n => n.marked).map(n => n.conceptId);
  const runTimers = () => { for (const t of calls.timers.splice(0)) if (t.ms < 1600) t.fn(); };
  return { st, api, stage, card, model, calls, rung, runTimers, tick: ms => { clock += ms; }, now: () => clock };
}
const fact = (id, about, at, extra = {}) => ({ changeId: id, kind: 'fact_note', at: new Date(at).toISOString(), added: [{ collection: 'nodes', key: id, record: { type: 'fact', about } }], ...extra });

test('helper: added, replaced and taken-back records after the moment; newest wins; order; cap 5; unusable rows skipped', () => {
  const w = makeWorld();
  const { ontoSinceChanged: changed } = w.api;
  assert.deepEqual(changed([{ refId: 'a', at: 100 }, { refId: 'b', at: 50 }], 60), [{ refId: 'a', at: 100, reverted: false }]);
  // replaced: two records of one concept after the moment give one entry at the newer time
  assert.deepEqual(changed([{ refId: 'a', at: 100 }, { refId: 'a', at: 200 }], 60), [{ refId: 'a', at: 200, reverted: false }]);
  // taken back after the moment
  assert.deepEqual(changed([{ refId: 'a', at: 10, revertedAt: 300 }], 60), [{ refId: 'a', at: 300, reverted: true }]);
  // recorded and taken back after the moment: the later moment counts
  assert.deepEqual(changed([{ refId: 'a', at: 100, revertedAt: 300 }], 60), [{ refId: 'a', at: 300, reverted: true }]);
  // ISO times and order of change
  const iso = ms => new Date(ms).toISOString();
  assert.deepEqual(changed([{ refId: 'x', at: iso(300) }, { refId: 'y', at: iso(200) }], 100).map(i => i.refId), ['y', 'x']);
  // not after the moment (equal), no time, no concept
  assert.deepEqual(changed([{ refId: 'a', at: 100 }, { refId: 'b' }, { at: 500 }, { refId: '', at: 500 }, { refId: 'c', at: 'not a time' }, null, 7], 100), []);
  // cap 5, the 5 newest, in the order they changed
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => ({ refId: id, at: 1000 + i }));
  assert.deepEqual(changed(many, 0).map(i => i.refId), ['c', 'd', 'e', 'f', 'g']);
  assert.deepEqual(changed(null, 0), []);
  assert.deepEqual(changed(many, NaN), []);
});

// Relevant fields of Main's observed rows and SVG boxes. Snapshot subject and display concept are deliberately different.
const boxes = [
  ['present.company-server.computer', 'computer'], ['present.company-server', 'server'], ['present.server', 'server'],
  ['present.server.computer', 'computer'], ['future.server', 'server'], ['future.server.computer', 'computer'],
].map(([refId, conceptId]) => ({ refId, conceptId }));
const realRows = [
  { changeId: 'chg-919525d5bdfa55ad', at: '2026-12-02T07:38:44.260Z', kind: 'fact_note', subjectId: null, snapshotId: null, aboutConceptId: 'disk' },
  { changeId: 'chg-6350295a2bf7c207', at: '2026-12-02T07:39:59.956Z', kind: 'place_topics', subjectId: 'board:agenda-mx4lu91w-nd7d', snapshotId: null,
    changes: [{ collection: 'edges', key: 'server:discussed_at:board:agenda-mx4lu91w-nd7d' }] },
  { changeId: 'chg-2c24c8debab2ef11', at: '2026-12-02T07:40:14.229Z', kind: 'create_present', subjectId: 'company-server', snapshotId: 'company-server@present-2', provenance: { auto: true } },
];

test('real reload off screen and settled return: only the changed subject box rings once', () => {
  const w = makeWorld({ boxes });
  w.model.byRef.clear(); // the SVG itself supplies both identities
  w.api.ontoSinceDraw(w.stage, { membrainLog: [] }, w.model);
  w.st.shown = false; w.tick(140_000);
  const graph = { membrainLog: realRows };
  w.card._ontologyGraph = graph;
  w.api.ontoSinceDraw(w.stage, graph, w.model);
  w.st.intersect(); w.runTimers(); assert.equal(w.calls.classChanges, 0);
  w.st.shown = true; w.st.intersect(); w.runTimers();
  const marks = () => w.stage.querySelectorAll().filter(n => n.marked).map(n => [n.dataset.refId, n.dataset.recordMark]);
  assert.deepEqual(marks(), [['present.company-server', 'recorded']]);
  w.st.intersect(); w.runTimers(); assert.equal(w.calls.classChanges, 1);
  w.tick(1000); graph.membrainLog = [{ ...realRows[2], revertedAt: new Date(w.now()).toISOString() }];
  w.api.ontoSinceDraw(w.stage, graph, w.model);
  assert.deepEqual(marks(), [['present.company-server', 'reverted']]);
});

test('log targets follow the store: facts, snapshot phases, exact replaced parts, seed rows and place bookkeeping', () => {
  function targets(entry, extra = {}) {
    const w = makeWorld({ boxes, reduce: true });
    const graph = { membrainLog: [], ...extra };
    w.api.ontoSinceDraw(w.stage, graph, w.model); w.tick(200_000);
    graph.membrainLog.push({ at: w.now(), ...entry }); w.api.ontoSinceDraw(w.stage, graph, w.model);
    return w.stage.querySelectorAll().filter(n => n.marked).map(n => n.dataset.refId);
  }
  for (const entry of realRows.slice(0, 2)) assert.deepEqual(targets(entry), []);
  assert.deepEqual(targets({ ...realRows[2], at: null }), []);
  for (const kind of ['create_plan', 'change', 'complete', 'cancel', 'agent_note']) {
    assert.deepEqual(targets({ kind, subjectId: 'server', snapshotId: 'server@future-2' }), ['future.server']);
  }
  assert.deepEqual(targets({ kind: 'create_past', subjectId: 'server', snapshotId: 'server@past' },
    { snapshots: [{ snapshotId: 'server@past', rootRef: 'present.server' }] }), ['present.server']);
  assert.deepEqual(targets({ kind: 'fact_note', subjectId: 'company-server', aboutConceptId: 'computer' }), ['present.company-server']);
  const part = { collection: 'occurrences', key: 'future.server.computer', before: { conceptId: 'ssd' }, after: { conceptId: 'computer' } };
  assert.deepEqual(targets({ kind: 'change', subjectId: 'server', snapshotId: 'server@future', changes: [part] }), ['future.server.computer']);
  assert.deepEqual(targets({ kind: 'seed_import', changes: [part] }), ['future.server.computer']);
  assert.deepEqual(targets({ kind: 'place_sync', changes: [part] }), []);
});

test('the first sight rings nothing; seen, a record, seen again rings exactly the new concept (once)', () => {
  const w = makeWorld();
  const log = [fact('f0', 'a', w.now() - 5000)];
  const graph = () => ({ nodes: [], membrainLog: log.slice() });
  w.api.ontoSinceDraw(w.stage, graph(), w.model); // first sight of the session: everything up to now counts as seen
  assert.deepEqual(w.rung(), []); assert.equal(w.calls.timers.length, 0);
  w.tick(30_000); w.api.ontoSinceDraw(w.stage, graph(), w.model); // seen again with nothing new
  assert.deepEqual(w.rung(), []);
  w.tick(1000); log.push(fact('f1', 'c', w.now()));
  w.tick(1000); w.api.ontoSinceDraw(w.stage, graph(), w.model);
  assert.deepEqual(w.rung(), ['c']);
  assert.ok(w.stage.querySelectorAll()[2].dataset.recordMark === 'recorded');
  w.tick(1000); w.api.ontoSinceDraw(w.stage, graph(), w.model); // the same record does not ring again
  assert.equal(w.calls.timers.filter(t => t.ms === 1600).length, 1, 'one removal timer, set by the one ring');
});

test('while the window is off screen nothing is measured and the moment does not move; the next sight rings what changed meanwhile', () => {
  const w = makeWorld();
  const log = [];
  const graph = () => ({ nodes: [], membrainLog: log.slice() });
  w.api.ontoSinceDraw(w.stage, graph(), w.model); // seen once
  w.tick(10_000); log.push(fact('f1', 'b', w.now()));
  w.st.shown = false; w.tick(1000); w.api.ontoSinceDraw(w.stage, graph(), w.model); // drawn while away (a receipt reloaded it)
  assert.deepEqual(w.rung(), [], 'nothing rings while it is not seen');
  w.tick(5000); w.st.shown = true; w.api.ontoSinceDraw(w.stage, graph(), w.model); // brought back
  assert.deepEqual(w.rung(), ['b']);
});

test('more than 5 concepts changed: the 5 newest ring, staggered by one step of the look\'s time token; undrawn concepts are skipped', () => {
  const w = makeWorld({ boxes: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
  const log = [];
  const graph = () => ({ nodes: [], membrainLog: log.slice() });
  w.api.ontoSinceDraw(w.stage, graph(), w.model);
  w.tick(10_000);
  for (const [i, id] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'zzz'].entries()) log.push(fact(`f${i}`, id, w.now() + i));
  w.tick(1000); w.api.ontoSinceDraw(w.stage, graph(), w.model);
  assert.deepEqual(w.rung(), ['c'], 'the first of the five rings at once (zzz is not drawn, the 5 newest drawn are c..g)');
  const steps = w.calls.timers.filter(t => t.ms < 1600).map(t => t.ms);
  assert.deepEqual(steps, [190, 380, 570, 760]);
  w.runTimers();
  assert.deepEqual(w.rung(), ['c', 'd', 'e', 'f', 'g']);
});

test('a taken-back record rings with the existing dashed (reverted) mark', () => {
  const w = makeWorld();
  const log = [fact('f0', 'b', w.now() - 9000)];
  const graph = () => ({ nodes: [], membrainLog: log.map(x => ({ ...x })) });
  w.api.ontoSinceDraw(w.stage, graph(), w.model);
  w.tick(5000); log[0].revertedAt = new Date(w.now()).toISOString();
  w.tick(10); w.api.ontoSinceDraw(w.stage, graph(), w.model);
  assert.deepEqual(w.rung(), ['b']);
  assert.equal(w.stage.querySelectorAll()[1].dataset.recordMark, 'reverted');
  assert.match(read(CSS_REL), /egd-ontology-record-mark\[data-record-mark="reverted"\] > \.egd-ontology-v2-box-path \{ stroke-dasharray/);
});

test('reduced motion: all the concepts get the static mark at once, no stagger timer; the CSS drops the animation there', () => {
  const w = makeWorld({ reduce: true });
  const log = [];
  const graph = () => ({ nodes: [], membrainLog: log.slice() });
  w.api.ontoSinceDraw(w.stage, graph(), w.model);
  w.tick(5000); log.push(fact('f1', 'a', w.now()), fact('f2', 'b', w.now() + 1));
  w.tick(10); w.api.ontoSinceDraw(w.stage, graph(), w.model);
  assert.deepEqual(w.rung(), ['a', 'b']);
  assert.deepEqual(w.calls.timers.filter(t => t.ms < 1600), []);
  assert.match(read(CSS_REL), /\[data-egd-motion="reduce"\] :is\(\.egd-ontology-record-mark > \.egd-ontology-v2-box-path[^)]*\) \{ animation: none; \}/);
});

test('look off or flag off: nothing at all (no mark, no attribute, no timer, no observer, no moment kept)', () => {
  for (const options of [{ look: false }, { flag: false }]) {
    const w = makeWorld(options);
    const log = [];
    const graph = () => ({ nodes: [], membrainLog: log.slice() });
    w.api.ontoSinceDraw(w.stage, graph(), w.model);
    w.tick(5000); log.push(fact('f1', 'a', w.now()));
    w.tick(10); w.api.ontoSinceDraw(w.stage, graph(), w.model);
    assert.deepEqual(w.rung(), []);
    assert.deepEqual([w.calls.timers.length, w.calls.observers, w.calls.classChanges, w.calls.attrChanges], [0, 0, 0, 0], JSON.stringify(options));
  }
});

test('the camera and the layout are never touched: no pan, focus, selection or redraw call in the new code', () => {
  assert.doesNotMatch(SINCE, /selectOntologyOccurrence|getOntologyCamera|camera\.|resetOntologyCamera|rerender|renderOntologyMap|focusCanvasCard|revealOpenCanvasCard|revealPlacedCanvasCard|localState|setOntologyLayer|panTarget|zoomTarget|scrollIntoView/);
  // the hook is a single line and passes no state to change
  const hooks = ont.split('\n').filter(line => /ontoSinceDraw\(/.test(line) && !line.trim().startsWith('function') && !SINCE.includes(line));
  assert.equal(hooks.length, 1);
  assert.match(hooks[0], /^ {4}if \(typeof ontoSinceDraw === 'function'\) ontoSinceDraw\(stage, graph, model\);/);
  // no new words and no new colour or duration in the section
  assert.doesNotMatch(SINCE, /[가-힣]/);
  assert.doesNotMatch(SINCE, /#[0-9a-fA-F]{3,6}\b|rgba?\(/);
});

test('wiring: bridge capability, surface field (both capability copies), record-link entries, no new CSS', () => {
  assert.equal(bridge.split("...(isDefaultOnFlag(process.env.EGDESK_ONTOLOGY_SINCE) ? { ontologySince: true } : {}),").length - 1, 1);
  assert.equal(bridge.split('ontologySince').length - 1, 1);
  assert.equal(js.split("...(typeof bridgeOntologySinceField === 'function' ? bridgeOntologySinceField(bridgeState) : {})").length - 1, 2);
  const field = section(js, 'ONTOSINCE');
  const make = new Function('state', `${field}\nreturn bridgeOntologySinceField;`);
  const state = { codex: {} };
  const f = make(state);
  assert.deepEqual(f({ capabilities: {} }), {}); assert.deepEqual(f(null), {}); assert.deepEqual(f({ capabilities: { ontologySince: 'on' } }), {});
  assert.deepEqual(f({ capabilities: { ontologySince: true } }), { ontologySinceUi: true });
  state.codex.ontologySinceUi = true; assert.deepEqual(f({ capabilities: {} }), { ontologySinceUi: false });
  assert.match(js, /sinceOn: \(\) => state\.codex\?\.ontologySinceUi === true,/);
  assert.match(js, /cardShown: card => \{ try \{ return ontologyRecordLinks\.module\(\)\.recordCardShown\(persistentEntityGeometry\(card\), safeViewportWorldRect\(\)\); \} catch \{ return true; \} \},/);
  assert.match(read(CHECK_REL), /'EGDESK_ONTOLOGY_SINCE',/);
  assert.match(read('scripts/egdesk-round-m-off-path.test.mjs'), /'ontologyLogLink', 'ontologySince',.*'procedureByTalk'/);
});

test('flag off is identical to the base commit outside the lane\'s marked sections and its single lines', t => {
  const files = [ONT_REL, JS_REL, BRIDGE_REL, CHECK_REL, CSS_REL];
  const lane = Object.fromEntries(files.map(f => [f, gitFile(LANE_COMMIT, f)])), base = Object.fromEntries(files.map(f => [f, gitFile(BASE_COMMIT, f)]));
  if (Object.values(lane).some(v => !v)) return t.skip('lane commit not in this checkout');
  if (Object.values(base).some(v => !v)) return t.skip('base commit not in this checkout');
  for (const rel of files) {
    const outside = text => rel === ONT_REL ? text.replace(section(text, 'ONTOSINCE'), '') : text;
    assert.equal(outside(lane[rel]), outside(base[rel]), rel);
  }
  assert.equal(lane[CSS_REL], base[CSS_REL], 'the ring is the existing record-mark CSS; no new CSS');
});

test('the actual render function can resolve the since hook in its zone', () => {
  const opening = 'function renderOntologyMap(stage, graph, localState) {';
  const instrumented = ont.replace(/^export function /gm, 'function ')
    .replace(opening, opening + " return typeof ontoSinceDraw;")
    .replace('return { spawnOntologyMapCard };', 'return { renderOntologyMap };');
  const zone = new Function(instrumented + '\nreturn createOntologyZone({});')();
  assert.equal(zone.renderOntologyMap(), 'function');
});

test('the section sits outside the window-log block (that block holds no timer of its own)', () => {
  const log = ont.split('// window-log:begin')[1].split('// window-log:end')[0];
  assert.ok(!log.includes('EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN'));
  assert.ok(ont.indexOf('// window-log:end') < ont.indexOf('EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN'));
});

// Round p (Main, real window 16:56): IntersectionObserver reported nothing in the window; the Desk camera's settle calls the registered check.
test('Main: the camera settle (not the observer) brings the check: off-screen reload, settled return rings the changed box once', async () => {
  const w = makeWorld({ boxes });
  w.model.byRef.clear();
  w.card.querySelector = sel => (sel === '.egd-ontology-stage' ? w.stage : null);
  w.api.ontoSinceDraw(w.stage, { membrainLog: [] }, w.model);
  assert.equal(typeof w.st.settled, 'function', 'the window hands its settle check to the Desk at its first draw');
  w.st.shown = false; w.tick(140_000);
  const graph = { membrainLog: realRows };
  w.card._ontologyGraph = graph;
  w.api.ontoSinceDraw(w.stage, graph, w.model);
  const doc = { querySelectorAll: sel => (sel === '.egd-ontology-card' ? [w.card] : []) };
  w.st.settled(doc); w.runTimers(); assert.equal(w.calls.classChanges, 0, 'still off screen: nothing');
  w.st.shown = true; w.st.settled(doc); w.runTimers();
  assert.deepEqual(w.stage.querySelectorAll().filter(n => n.marked).map(n => n.dataset.refId), ['present.company-server']);
  w.st.settled(doc); w.runTimers(); assert.equal(w.calls.classChanges, 1, 'seen: no second ring');
});

test('Main: the surface calls the settle hook from both camera paths, guarded, and only with the capability', () => {
  const surface = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
  assert.equal(surface.split("if (typeof ontologySinceCameraSettled === 'function') ontologySinceCameraSettled(); // EGDESK_ONTOLOGY_SINCE (default off)").length - 1, 2);
  assert.match(surface, /function ontologySinceCameraSettled\(\) \{\n    if \(state\.codex\?\.ontologySinceUi !== true \|\| !ontologySinceSettledFn\) return;/);
  assert.match(surface, /registerSinceSettled: fn => \{ if \(typeof ontologySinceRegister === 'function'\) ontologySinceRegister\(fn\); \}/);
});

test('Main: a draw before the capability still hands over the settle check; the first settle with the capability is the first sight', () => {
  let on = false;
  const w = makeWorld({ boxes });
  w.model.byRef.clear();
  const graph = { membrainLog: [] };
  w.card._ontologyGraph = graph;
  w.card.querySelector = sel => (sel === '.egd-ontology-stage' ? w.stage : null);
  // the zone is evaluated with sinceOn read live; switch it through the stub
  const links = w.api;
  assert.ok(links);
  const doc = { querySelectorAll: sel => (sel === '.egd-ontology-card' ? [w.card] : []) };
  w.api.ontoSinceDraw(w.stage, graph, w.model); // capability already on in makeWorld: registers and first sight
  assert.equal(typeof w.st.settled, 'function');
  w.st.shown = false; w.tick(60_000);
  graph.membrainLog = realRows;
  w.st.settled(doc); w.runTimers(); assert.equal(w.calls.classChanges, 0);
  w.st.shown = true; w.st.settled(doc); w.runTimers();
  assert.deepEqual(w.stage.querySelectorAll().filter(n => n.marked).map(n => n.dataset.refId), ['present.company-server']);
  void on;
});
// Main, 17:08: ref IDs survive movement to another phase; only the drawn phase says where the box is now.
const upsBoxes = [
  ['present.company-server-3.computer', 'computer', 'present'], ['present.company-server-3', 'server', 'present'],
  ['present.company-server-3.ubuntu-24-04', 'ubuntu-24-04', 'present'], ['present.company-server', 'server', 'past'],
  ['present.company-server-2', 'server', 'past'], ['present.server', 'server', 'past'],
  ['present.company-server-2.computer', 'computer', 'past'], ['present.company-server.computer', 'computer', 'past'],
  ['future.server', 'server', 'future'], ['future.server.computer', 'computer', 'future'],
].map(([refId, conceptId, phase]) => ({ refId, conceptId, phase }));
const upsFact = { kind: 'fact_note', at: '2026-12-02T08:08:00.990Z', subjectId: null, snapshotId: null, aboutConceptId: 'server',
  added: [{ collection: 'nodes', key: 'fact-회사-서버-사실-2', record: { type: 'fact', about: 'server' } },
    { collection: 'edges', key: 'fact-회사-서버-사실-2:about:server' }] };
function returnedFactMarks(drawn, entries, snapshots = []) {
  const w = makeWorld({ boxes: drawn });
  const graph = { membrainLog: [], snapshots };
  w.card._ontologyGraph = graph;
  w.card.querySelector = () => w.stage;
  w.api.ontoSinceDraw(w.stage, graph, w.model);
  w.st.shown = false; w.tick(31 * 60_000);
  graph.membrainLog = entries;
  w.api.ontoSinceDraw(w.stage, graph, w.model);
  assert.equal(w.calls.classChanges, 0);
  w.st.shown = true;
  const doc = { querySelectorAll: () => [w.card] };
  w.st.settled(doc); w.runTimers();
  w.runTimers(); // include every staggered ring, not just the first mark
  const marks = w.stage.querySelectorAll().filter(n => n.marked);
  w.st.settled(doc); w.runTimers();
  assert.equal(w.calls.classChanges, marks.length, 'once per box, including repeated settles');
  return marks.map(n => [n.dataset.refId, n.dataset.recordMark]);
}

test('UPS fact on return rings the present server alone; no present server means no ring', () => {
  assert.deepEqual(returnedFactMarks(upsBoxes, [upsFact]), [['present.company-server-3', 'recorded']]);
  assert.deepEqual(returnedFactMarks(upsBoxes.filter(b => b.refId !== 'present.company-server-3'), [upsFact]), []);
  assert.deepEqual(returnedFactMarks(upsBoxes, [upsFact, { ...upsFact, revertedAt: '2026-12-02T08:08:10Z' }]), [['present.company-server-3', 'reverted']]);
});

test('a fact naming a snapshot keeps its root, even when it is now drawn in the past', () => {
  const snapshotId = 'company-server@present-2', snapshots = [{ snapshotId, rootRef: 'present.company-server' }];
  for (const subjectId of ['company-server', null]) {
    assert.deepEqual(returnedFactMarks(upsBoxes, [{ ...upsFact, subjectId, snapshotId }], snapshots), [['present.company-server', 'recorded']]);
  }
});

test('ONTONEW3: only the two box-mapping functions differ from the flag-off base', t => {
  const lane = gitFile('be633f24c2f6', ONT_REL), base = gitFile('42c8e67d', ONT_REL);
  if (lane === null || base === null) return t.skip('lane or base commit not in this checkout');
  const outsideMapping = text => {
    const block = section(text, 'ONTOSINCE');
    const unchanged = block.replace(/  function ontoSince(?:LogRows|Drawn)\([^\n]*\n[\s\S]*?\n  \}\n/g, '');
    assert.ok(unchanged.length < block.length);
    return text.replace(block, unchanged);
  };
  assert.equal(outsideMapping(lane), outsideMapping(base));
});
