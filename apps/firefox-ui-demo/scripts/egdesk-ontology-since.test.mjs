// Round p batch 12, lane ONTONEW (philosophy P10, P15, P17; flag EGDESK_ONTOLOGY_SINCE, capability ontologySince, default off). Holds: (1) the pure helper that says which concepts
// changed since a moment (added, replaced, taken back; order; the 5 newest; rows without a time or a concept skipped); (2) the first sight of a session rings nothing, seen -> record -> seen
// rings exactly the new concept; (3) the camera, the selection and the layout are never touched by the new code; (4) reduced motion marks at once, look off and flag off do nothing at all;
// (5) the flag is wired end to end and off is identical to the base commit outside the lane's marked lines. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '883b679a', LANE_COMMIT = 'aaa901bd';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs', CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', CHECK_REL = 'helper/egdesk-real-engine-check.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execFileSync('git', ['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const ont = read(ONT_REL), js = read(JS_REL), bridge = read(BRIDGE_REL);
const section = (text, name) => { const a = `  // EGD-DESIGN-V9-${name}-JS-BEGIN`, b = `  // EGD-DESIGN-V9-${name}-JS-END\n`; const i = text.indexOf(a), j = text.indexOf(b); assert.ok(i >= 0 && j > i, name); return text.slice(i, j + b.length); };
const SINCE = section(ont, 'ONTOSINCE');
const LINES = /ontoSince|ontologySince|ONTOLOGY_SINCE|sinceOn|cardShown|settleMs|ONTONEW/;

// ---- a small stand-in for the window (stage, card, boxes) ----
function makeWorld({ flag = true, look = true, reduce = false, shown = true, boxes = ['a', 'b', 'c', 'd', 'e', 'f', 'g'] } = {}) {
  const st = { shown };
  const calls = { timers: [], observers: 0, classChanges: 0, attrChanges: 0, pan: 0 };
  let clock = 1_000_000;
  const root = { classList: { contains: name => look && name === 'egd-design-virtual' }, getAttribute: name => (reduce && name === 'data-egd-motion' ? 'reduce' : null) };
  const boxNodes = boxes.map(id => ({ dataset: { refId: `ref-${id}` }, conceptId: id, marked: false,
    classList: { add: () => { calls.classChanges++; boxNodes.find(n => n.dataset.refId === `ref-${id}`).marked = true; }, remove: () => { boxNodes.find(n => n.dataset.refId === `ref-${id}`).marked = false; } } }));
  for (const node of boxNodes) { let mark; Object.defineProperty(node.dataset, 'recordMark', { get: () => mark, set: v => { calls.attrChanges++; mark = v; }, configurable: true }); }
  const card = { isConnected: true, _ontologyGraph: null };
  const view = { getComputedStyle: () => ({ getPropertyValue: () => '190ms' }), IntersectionObserver: class { constructor() { calls.observers++; } observe() {} } };
  const stage = { ownerDocument: { documentElement: root, defaultView: view }, closest: () => card, querySelectorAll: () => boxNodes };
  const model = { byRef: new Map(boxNodes.map(n => [n.dataset.refId, { conceptId: n.conceptId }])) };
  const recordLinks = { sinceOn: () => flag, cardShown: () => st.shown, flashMs: () => 1600, settleMs: () => 420 };
  const fake = { setTimeout: (fn, ms) => { calls.timers.push({ fn, ms }); return calls.timers.length; }, clearTimeout: () => {}, Date: { now: () => clock, parse: Date.parse } };
  const make = new Function('recordLinks', 'getOntologyModel', 'RECORD_MARK_CLASS', 'setTimeout', 'clearTimeout', 'Date',
    `${SINCE}\nreturn { ontoSinceChanged, ontoSinceLogRows, ontoSinceDraw, ontoSinceCheck };`);
  const api = make(recordLinks, () => model, 'egd-ontology-record-mark', fake.setTimeout, fake.clearTimeout, fake.Date);
  const rung = () => boxNodes.filter(n => n.marked).map(n => n.conceptId);
  const runTimers = () => { for (const t of calls.timers.splice(0)) if (t.ms < 1600) t.fn(); };
  return { st, api, stage, card, model, calls, rung, runTimers, tick: ms => { clock += ms; }, now: () => clock };
}
const fact = (id, about, at, extra = {}) => ({ changeId: id, kind: 'create_present', at: new Date(at).toISOString(), added: [{ collection: 'nodes', key: id, record: { type: 'fact', about } }], ...extra });

test('helper: added, replaced and taken-back records after the moment; newest wins; order; cap 5; unusable rows skipped', () => {
  const w = makeWorld();
  const { ontoSinceChanged: changed } = w.api;
  assert.deepEqual(changed([{ conceptId: 'a', at: 100 }, { conceptId: 'b', at: 50 }], 60), [{ conceptId: 'a', at: 100, reverted: false }]);
  // replaced: two records of one concept after the moment give one entry at the newer time
  assert.deepEqual(changed([{ conceptId: 'a', at: 100 }, { conceptId: 'a', at: 200 }], 60), [{ conceptId: 'a', at: 200, reverted: false }]);
  // taken back after the moment
  assert.deepEqual(changed([{ conceptId: 'a', at: 10, revertedAt: 300 }], 60), [{ conceptId: 'a', at: 300, reverted: true }]);
  // recorded and taken back after the moment: the later moment counts
  assert.deepEqual(changed([{ conceptId: 'a', at: 100, revertedAt: 300 }], 60), [{ conceptId: 'a', at: 300, reverted: true }]);
  // ISO times and order of change
  const iso = ms => new Date(ms).toISOString();
  assert.deepEqual(changed([{ conceptId: 'x', at: iso(300) }, { conceptId: 'y', at: iso(200) }], 100).map(i => i.conceptId), ['y', 'x']);
  // not after the moment (equal), no time, no concept
  assert.deepEqual(changed([{ conceptId: 'a', at: 100 }, { conceptId: 'b' }, { at: 500 }, { conceptId: '', at: 500 }, { conceptId: 'c', at: 'not a time' }, null, 7], 100), []);
  // cap 5, the 5 newest, in the order they changed
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => ({ conceptId: id, at: 1000 + i }));
  assert.deepEqual(changed(many, 0).map(i => i.conceptId), ['c', 'd', 'e', 'f', 'g']);
  assert.deepEqual(changed(many, 0, 5, id => id !== 'g').map(i => i.conceptId), ['b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(changed(null, 0), []);
  assert.deepEqual(changed(many, NaN), []);
});

test('log rows: the concept of a fact, of a created concept, of a moved occurrence; rows without a concept give none', () => {
  const w = makeWorld();
  const graph = { nodes: [{ id: 'f1', type: 'fact', about: 'ram' }, { id: 'ram', type: 'concept' }], membrainLog: [
    fact('f1', undefined, 1000), // the concept comes from the graph node
    { kind: 'create_present', at: new Date(2000).toISOString(), added: [{ collection: 'nodes', key: 'gpu', record: { type: 'concept', label: 'GPU' } }, { collection: 'nodes', key: 's1', record: { type: 'snapshot', snapshotId: 's' } }] },
    { kind: 'change', at: new Date(3000).toISOString(), changes: [{ collection: 'occurrences', before: { conceptId: 'a' }, after: { conceptId: 'ssd' } }] },
    { kind: 'change', at: new Date(4000).toISOString(), subjectId: 'ram', revertedAt: new Date(5000).toISOString() },
    { kind: 'change', at: new Date(6000).toISOString() }, null, 'x'] };
  const rows = w.api.ontoSinceLogRows(graph);
  assert.deepEqual(rows.map(r => r.conceptId), ['ram', 'gpu', 'ssd', 'ram']);
  assert.equal(rows[3].revertedAt, new Date(5000).toISOString());
  assert.deepEqual(w.api.ontoSinceLogRows(null), []);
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
  assert.equal(bridge.split("...(process.env.EGDESK_ONTOLOGY_SINCE === 'on' ? { ontologySince: true } : {}),").length - 1, 1);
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
  assert.match(read('scripts/egdesk-round-m-off-path.test.mjs'), /'ontologyLogLink', 'ontologySince', 'procedureByTalk'/);
});

test('flag off is identical to the base commit outside the lane\'s marked sections and its single lines', t => {
  const files = [ONT_REL, JS_REL, BRIDGE_REL, CHECK_REL, CSS_REL];
  const lane = Object.fromEntries(files.map(f => [f, gitFile(LANE_COMMIT, f)])), base = Object.fromEntries(files.map(f => [f, gitFile(BASE_COMMIT, f)]));
  if (Object.values(lane).some(v => !v)) return t.skip('lane commit not in this checkout');
  if (Object.values(base).some(v => !v)) return t.skip('base commit not in this checkout');
  for (const rel of files) {
    const stripped = lane[rel].replace(/ {2}\/\/ EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN[\s\S]*? {2}\/\/ EGD-DESIGN-V9-ONTOSINCE-JS-END\n/, '').split('\n').filter(line => !LINES.test(line)).join('\n');
    assert.equal(stripped, base[rel].split('\n').filter(line => !LINES.test(line)).join('\n'), rel);
  }
  assert.equal(lane[CSS_REL], base[CSS_REL], 'the ring is the existing record-mark CSS; no new CSS');
});

test('the section sits outside the window-log block (that block holds no timer of its own)', () => {
  const log = ont.split('// window-log:begin')[1].split('// window-log:end')[0];
  assert.ok(!log.includes('EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN'));
  assert.ok(ont.indexOf('// window-log:end') < ont.indexOf('EGD-DESIGN-V9-ONTOSINCE-JS-BEGIN'));
});
