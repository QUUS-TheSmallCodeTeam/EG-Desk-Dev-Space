// Round p lane MEMUSED2 (philosophy gap V14; flag EGDESK_MEMORY_USED_FACTS, capability memoryUsedFacts, default off). Holds: (1) flag off: no capability, no state key, no
// element, and outside the lane's lines the narrowed places equal the base commit; (2) the count comes from the run record's decisionContext rows only (attached), said in words (egdesk-memory-used-line.test.mjs holds the words and the list);
// (3) the last row of the line's unfolded list opens the Ontology window with those fact ids and moves nothing else; (4) the window finds the facts in its own graph, selects their concept, centres its own camera
// and rings them once; (5) the evidence-only mark behaves as before. No window, no bridge, no model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';
import * as Evidence from '../overlay/resources/EGDeskMemoryEvidence.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '7d3f51f0', LANE_COMMIT = 'fa809492';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', BRIDGE_REL = 'helper/codex-bridge-server.mjs', ONT_REL = 'overlay/resources/surface/EGDeskSurfaceOntology.mjs', MOD_REL = 'overlay/resources/EGDeskMemoryUsed.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = read(JS_REL), bridge = read(BRIDGE_REL), ont = read(ONT_REL);
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMUSED-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMUSED-JS-END\n';
const ONT_BEGIN = '  // EGD-DESIGN-V9-MEMUSEDFACTS-JS-BEGIN\n', ONT_END = '  // EGD-DESIGN-V9-MEMUSEDFACTS-JS-END\n';
const CAP_LINE = "        ...(process.env.EGDESK_MEMORY_USED_FACTS === 'on' && decisionUsable() ? { memoryUsedFacts: true } : {}),\n";
const ONT_HOOK = "    if (localState.pendingFactIds && typeof memFactsFocusApply === 'function') memFactsFocusApply(graph, model, localState); // EGDESK_MEMORY_USED_FACTS: only after the answer's mark asked for facts\n";
const section = (text, a, b) => text.slice(text.indexOf(a), text.indexOf(b) + b.length);
const wait = () => new Promise(resolve => setImmediate(resolve));

const el = (tag, props = {}, ...children) => ({ tag, props, children, isConnected: true, dataset: props.data || {}, setAttribute(k, v) { this.props[k] = v; }, appendChild(node) { this.children.push(node); node.parentNode = this; return node; },
  get text() { return this.children.map(c => typeof c === 'string' ? c : c.text).join(''); } });
const answer = (n, extra = {}) => ({ id: `m${n}`, role: 'assistant', answerId: `a${n}`, runId: `r${n}`, status: 'complete', conversationId: 'conv', ...extra });
const item = (id, source) => ({ id, time: '현재', title: id, ...(source ? { source } : {}) });
const factItem = id => item(`ontology:${id}`, `ontology/facts/${id}.md`);
const row = (items, detail = {}) => ({ id: 'decision-context-x', kind: 'decisionContext', status: 'completed', detail: { attached: true, mode: 'on', items, ...detail } });
const run = (n, activities) => ({ answerId: `a${n}`, runId: `r${n}`, conversationId: 'conv', activities });

function harness({ capability = true, facts = true, runs = [], evidence = true } = {}) {
  const thread = { id: 'room', type: 'dm', conversationId: 'conv', messages: [{ id: 'u1', role: 'user', status: 'complete' }, answer(1)] };
  const state = { codex: { isSending: false, threads: [thread] } };
  const calls = { fetch: [], opened: [], ontology: [], defined: [], rendered: 0, evidenceOpened: [] };
  const MemoryEvidence = { ...Evidence, evidenceRoute: (t, codex) => (t && codex === state.codex ? { clientThreadId: 'binding', conversationId: t.conversationId, expectedProfileId: 'hana' } : null) };
  const fetchJson = async (url, options) => { calls.fetch.push(url); return evidence ? { rows: [{ id: 'r1', label: '장부', automatic: true }], recentId: 'r1' } : { rows: [], recentId: '' }; };
  state.codexBridge = { canOpenMemoryEvidence: t => !!MemoryEvidence.evidenceRoute(t, state.codex), openMemoryEvidence: (id, body) => calls.evidenceOpened.push([id, body]),
    readMemoryUsed: (threadId, answerId) => fns.memUsedRead(threadId, answerId, fetchJson, () => {}) };
  const card = { _ontologyState: { selectedConceptId: 'x' }, _ontologyRender() { calls.rendered += 1; } };
  const names = { codexRuns: () => runs, recordChatCard: () => null, recordWindowPlacement: () => null, spawnOntologyMapCard: (...args) => { calls.ontology.push(args); return card; },
    ontologyRecordLinks: { module: () => ({ recordCardShown: () => true }) }, persistentEntityGeometry: () => ({}), safeViewportWorldRect: () => ({}), revealOpenCanvasCard: () => { calls.ontology.push('reveal'); }, document: { querySelectorAll: () => [] } };
  const fns = new Function('ChromeUtils', 'TAG', 'state', 'MemoryEvidence', 'getCodexThreadById', 'el', ...Object.keys(names),
    `${section(js, JS_BEGIN, JS_END)}\nreturn { bridgeMemoryUsedField, memUsedRead, memUsedMark };`)({ importESModule: () => M }, 't', state, MemoryEvidence,
    (codex, id) => codex.threads.find(t => t.id === id) || null, el, ...Object.values(names));
  Object.assign(state.codex, fns.bridgeMemoryUsedField({ capabilities: { ...(capability ? { memoryUsedMark: true } : {}), ...(facts ? { memoryUsedFacts: true } : {}) } }));
  const draw = () => thread.messages.map(message => { const meta = el('div', {}); fns.memUsedMark(meta, message, thread, { name: 'body' }); return { message, meta }; });
  return { thread, state, calls, fns, draw, card, marks: drawn => drawn.flatMap(r => r.meta.children) };
}

test('flag off: the bridge adds no key, the screen no state key and no element; the capability needs a usable Decision model, the screen needs the mark', async () => {
  assert.equal(bridge.split(CAP_LINE).length - 1, 1); assert.equal(bridge.split('memoryUsedFacts').length - 1, 1); assert.equal(bridge.split('EGDESK_MEMORY_USED_FACTS').length - 1, 2);
  assert.equal(M.memoryUsedFactsEnabled({ capabilities: {} }), false); assert.equal(M.memoryUsedFactsEnabled({ capabilities: { memoryUsedFacts: 'on' } }), false); assert.equal(M.memoryUsedFactsEnabled({ capabilities: { memoryUsedFacts: true } }), true);
  const off = harness({ facts: false, runs: [run(1, [row([factItem('f1')])])] });
  assert.equal('memoryUsedFactsUi' in off.state.codex, false); assert.equal(off.state.codex.memoryUsedUi, true);
  off.draw(); await wait(); assert.deepEqual(off.marks(off.draw()).map(b => b.props.data.testid), ['chat-answer-memory-used'], 'evidence only, as before');
  // facts capability without the mark: nothing (the mark owns the gate)
  const noMark = harness({ capability: false, facts: true, runs: [run(1, [row([factItem('f1')])])] });
  assert.equal('memoryUsedFactsUi' in noMark.state.codex, false); noMark.draw(); await wait(); assert.deepEqual(noMark.marks(noMark.draw()), []); assert.deepEqual(noMark.calls.fetch, []);
  // once on, a later off is written as false and draws nothing
  const on = harness({ runs: [run(1, [row([factItem('f1')])])] }); assert.equal(on.state.codex.memoryUsedFactsUi, true);
  Object.assign(on.state.codex, on.fns.bridgeMemoryUsedField({ capabilities: { memoryUsedMark: true } })); assert.equal(on.state.codex.memoryUsedFactsUi, false);
  on.draw(); await wait(); assert.deepEqual(on.marks(on.draw()).map(b => b.props.data.testid), ['chat-answer-memory-used']);
});

test('the count comes from the run record: attached decisionContext rows, ontology fact items only, each once', () => {
  assert.deepEqual(M.factIdsOfRun(run(1, [row([factItem('f1'), factItem('f2'), factItem('f1')])])), ['f1', 'f2']);
  // a concept, a snapshot, a place, a document that is not a fact, an item without a source: not facts
  assert.deepEqual(M.factIdsOfRun(run(1, [row([item('ontology:c1', 'ontology/concepts/c1.md'), item('ontology-snapshot:s', 'x'), item('place:b1'), item('memrow:1'), item('ontology:nosource'), item('ontology:'), factItem('f9')])])), ['f9']);
  // recorded only (advisory) or not attached: nothing was given to the turn
  assert.deepEqual(M.factIdsOfRun(run(1, [row([factItem('f1')], { attached: false })])), []);
  assert.deepEqual(M.factIdsOfRun(run(1, [{ ...row([factItem('f1')]), detail: { items: [factItem('f1')], mode: 'advisory' } }])), []);
  assert.deepEqual(M.factIdsOfRun(run(1, [row([factItem('a')]), { kind: 'plan' }, row([factItem('b'), factItem('a')])])), ['a', 'b'], 'every row that rode with the turn');
  for (const bad of [undefined, null, {}, { activities: 'x' }, run(1, [null, { kind: 'decisionContext' }, row('x')])]) assert.deepEqual(M.factIdsOfRun(bad), []);
  assert.equal(M.factIdsOfRun(run(1, [row(Array.from({ length: 300 }, (_, i) => factItem(`f${i}`)))])).length, M.FACT_ID_MAX);
});

test('the newest answer says in words what it was given; the evidence rows stay beside it, in their own words; another answer or run gets none', async () => {
  const line = h => h.marks(h.draw()).filter(b => b.props.data?.testid === 'chat-answer-used');
  const h = harness({ evidence: false, runs: [run(1, [row([factItem('f1'), factItem('f2')])])] });
  h.draw(); await wait();
  const drawn = h.marks(h.draw()); assert.equal(drawn.length, 1); assert.equal(drawn[0].props.class, M.USED_LINE_CLASS); assert.equal(drawn[0].text, '기억 2개를 보고 답했습니다');
  const both = harness({ evidence: true, runs: [run(1, [row([factItem('f1')])])] }); both.draw(); await wait();
  assert.deepEqual(both.marks(both.draw()).map(b => [b.props.data.testid, b.text]), [['chat-answer-used', '기억 1개를 보고 답했습니다'], ['chat-answer-memory-used', '직전 답에 전달된 근거 1']]);
  // the run of another answer or conversation does not count
  const other = harness({ evidence: false, runs: [run(2, [row([factItem('f1')])]), { ...run(1, [row([factItem('f1')])]), conversationId: 'elsewhere' }, { ...run(1, [row([factItem('f1')])]), runId: 'r9' }] }); other.draw(); await wait();
  assert.deepEqual(other.marks(other.draw()), []);
  // an older answer keeps its own line and says it is not the newest: the screen shows it with the hand
  const older = harness({ evidence: false, runs: [run(1, [row([factItem('f1')])])] }); older.thread.messages.push({ id: 'u2', role: 'user', status: 'complete' }, answer(2)); older.draw(); await wait();
  assert.deepEqual(line(older).map(b => [b.props.data.answerId, b.props.data.latest]), [['a1', 'false']]);
  const none = harness({ evidence: false, runs: [run(1, [row([])])] }); none.draw(); await wait(); assert.deepEqual(none.marks(none.draw()), []);
});

test('the last row of the list opens the Ontology window with the fact ids and nothing else; the evidence rows still open their panel', async () => {
  const h = harness({ runs: [run(1, [row([factItem('f1'), factItem('f2')])])] }); h.draw(); await wait();
  const drawn = h.draw(), [line, evidenceMark] = h.marks(drawn), meta = drawn.at(-1).meta; let stopped = 0;
  const ev = target => ({ stopPropagation: () => { stopped += 1; }, currentTarget: target });
  line.props.onclick(ev(line)); assert.equal(stopped, 1); assert.deepEqual(h.calls.ontology, [], 'unfolding opens nothing');
  const all = node => [node, ...(node?.children || []).flatMap(c => (c && typeof c === 'object' ? all(c) : []))], map = all(meta).find(n => n.dataset?.testid === 'chat-answer-used-map');
  map.props.onclick(ev(map));
  assert.equal(stopped, 2); assert.deepEqual(h.calls.ontology, [[{}, null]]); assert.deepEqual(h.card._ontologyState.pendingFactIds, ['f1', 'f2']); assert.equal(h.calls.rendered, 1);
  assert.equal(Object.keys(h.card._ontologyState).includes('pendingFactIds'), false, 'not saved with the window'); assert.deepEqual(h.calls.evidenceOpened, []);
  evidenceMark.props.onclick(ev(evidenceMark)); assert.equal(h.calls.evidenceOpened.length, 1); assert.equal(h.calls.ontology.length, 1);
  assert.match(section(js, JS_BEGIN, JS_END), /spawnOntologyMapCard\(\{\}, chatCard \? \{ \.\.\.\(placement \? \{ placement \} : \{\}\), reveal: \{ opener: chatCard, kind: 'ontology' \} \} : null\)/, 'the existing reveal rule for opening the window, no camera call of its own');
  assert.doesNotMatch(section(js, JS_BEGIN, JS_END), /setCanvasPanTarget|panTarget|moveCard|setCardPosition|\.style\.(left|top)/);
});

function windowHarness(nodes, occurrences) {
  const calls = { selected: [], camera: { x: 9, y: 9 } };
  const model = { occurrences };
  const names = { lintGoOccurrence: (m, local, id) => m.occurrences.find(o => o.conceptId === id) || null, selectOntologyOccurrence: (local, m, refId) => { calls.selected.push(refId); return true; },
    getOntologyCamera: () => calls.camera, recordLinks: { flashMs: () => 500 } };
  const { memFactsFocusApply } = new Function(...Object.keys(names), `${section(ont, ONT_BEGIN, ONT_END)}\nreturn { memFactsFocusApply };`)(...Object.values(names));
  const local = {}; Object.defineProperty(local, 'pendingFactIds', { enumerable: false, writable: true, configurable: true, value: ['f1', 'f2', 'gone'] });
  return { calls, model, local, run: () => memFactsFocusApply({ nodes }, model, local) };
}

test('the window finds the facts in its own graph, selects the first concept, centres its own camera and rings every concept and fact row once', () => {
  const w = windowHarness([{ id: 'f1', type: 'fact', about: 'server' }, { id: 'f2', type: 'fact', about: 'disk' }, { id: 'server', type: 'concept_handle' }, { id: 'f3', type: 'fact', about: 'server' }],
    [{ conceptId: 'disk', refId: 'ref-disk' }, { conceptId: 'server', refId: 'ref-server' }]);
  assert.equal(w.run(), true);
  assert.deepEqual(w.calls.selected, ['ref-server']); assert.deepEqual(w.calls.camera, { x: 0, y: 0 }); assert.equal(w.local.pendingFactIds, null);
  const mark = w.local.logLinkMark; assert.deepEqual([...mark.conceptIds].sort(), ['disk', 'server']); assert.deepEqual([...mark.factIds].sort(), ['f1', 'f2']); assert.equal(mark.factId, 'f1');
  assert.ok(mark.flashUntil > Date.now() && mark.flashUntil <= Date.now() + 500); assert.equal(Object.keys(w.local).includes('logLinkMark'), false, 'not saved with the window');
  // facts the graph no longer has, or whose concept has no place here: nothing selected, the ask is consumed
  const none = windowHarness([{ id: 'f1', type: 'concept_handle', about: 'server' }, { id: 'f2', type: 'fact', about: 'ghost' }], [{ conceptId: 'server', refId: 'r' }]);
  assert.equal(none.run(), false); assert.deepEqual(none.calls.selected, []); assert.equal(none.local.pendingFactIds, null); assert.equal(none.local.logLinkMark, undefined);
  // the existing CONFLICT2 draw also rings the other fact rows
  assert.match(ont, /row\.dataset\?\.factId === mark\.factId \|\| mark\.factIds\?\.has\(row\.dataset\?\.factId\)/);
});

test('hooks are single guarded lines; sections have no timer, no loop, no new words; the lane touches no stylesheet', () => {
  assert.equal(ont.split(ONT_HOOK).length - 1, 1); assert.equal(ont.split(ONT_BEGIN).length - 1, 1);
  const code = [section(ont, ONT_BEGIN, ONT_END), section(js, JS_BEGIN, JS_END)].join('\n').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /setTimeout|setInterval|requestAnimationFrame|MutationObserver|while \(|for \(|[가-힣]|\u2014/);
  const mod = read(MOD_REL).replace(/^\s*\/\/.*$/gm, '');
  assert.equal(mod.split("'직전 답에 전달된 근거'").length, 2, 'the mark keeps the panel words; what the line says is held by egdesk-memory-used-line.test.mjs');
  assert.doesNotMatch(mod, /document|querySelector|setTimeout|fetch|\u2014/);
  assert.equal(/memFacts|memUsedFacts|memUsedOpenFacts|memoryUsedFacts/.test(ont.replace(section(ont, ONT_BEGIN, ONT_END), '').replace(ONT_HOOK, '').replace(/^.*memoryUsedFacts.*$/gm, '')), false);
});

test('flag off is the base: outside the lane lines the narrowed places equal the base commit', t => {
  const lane = { js: gitFile(LANE_COMMIT, JS_REL), bridge: gitFile(LANE_COMMIT, BRIDGE_REL), ont: gitFile(LANE_COMMIT, ONT_REL), mod: gitFile(LANE_COMMIT, MOD_REL) };
  const base = { js: gitFile(BASE_COMMIT, JS_REL), bridge: gitFile(BASE_COMMIT, BRIDGE_REL), ont: gitFile(BASE_COMMIT, ONT_REL), mod: gitFile(BASE_COMMIT, MOD_REL) };
  if (Object.values(lane).some(v => !v)) return t.skip('lane commit not in this checkout');
  if (Object.values(base).some(v => !v)) return t.skip('base commit not in this checkout');
  assert.equal(base.bridge.includes('EGDESK_MEMORY_USED_FACTS') || base.js.includes('memoryUsedFactsUi') || base.ont.includes('memFactsFocusApply'), false);
  // bridge: one comment line and one condition
  const at = lane.bridge.indexOf(CAP_LINE), from = lane.bridge.lastIndexOf('\n', at - 2) + 1;
  assert.match(lane.bridge.slice(from, at), /^        \/\/ Flag EGDESK_MEMORY_USED_FACTS \(default off;/);
  assert.equal(lane.bridge.slice(0, from) + lane.bridge.slice(at + CAP_LINE.length), base.bridge);
  // window: the section, the hook line and the one widened condition of the CONFLICT2 draw
  const o = lane.ont.slice(0, lane.ont.indexOf(ONT_BEGIN)) + lane.ont.slice(lane.ont.indexOf(ONT_END) + ONT_END.length);
  assert.equal(o.replace(ONT_HOOK, '').replace(' || mark.factIds?.has(row.dataset?.factId)', ''), base.ont);
  // module: only appended
  assert.ok(lane.mod.startsWith(base.mod));
  // surface script: the memory-used section is the only place that changed, hooks untouched
  const cut = text => text.slice(0, text.indexOf(JS_BEGIN)) + text.slice(text.indexOf(JS_END) + JS_END.length);
  assert.equal(cut(lane.js), cut(base.js));
});
