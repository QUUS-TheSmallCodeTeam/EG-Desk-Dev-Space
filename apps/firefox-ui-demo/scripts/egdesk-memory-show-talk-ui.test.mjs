// Lane MEMSHOW (round p, flag EGDESK_MEMORY_SHOW_BY_TALK): the screen side, against the real surface source. The window is opened through the existing record-link function
// (openOntologyRecord); this section moves no card and no camera itself, makes no element and no sentence; the turn gate (watch / due / skip) applies; the window focuses the concept itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import * as MemoryShowTalk from '../overlay/resources/EGDeskMemoryShowTalk.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const zone = readFileSync(new URL('../overlay/resources/surface/EGDeskSurfaceOntology.mjs', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const BEGIN = '  // EGD-DESIGN-V9-MEMSHOW-JS-BEGIN';
const END = '  // EGD-DESIGN-V9-MEMSHOW-JS-END';
const cut = (text) => text.slice(text.indexOf(BEGIN), text.indexOf(END));
const section = cut(source), zoneSection = cut(zone);
const decl = (text, name) => { const start = text.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return text.slice(start, text.indexOf('\n  }', start) + 4); };

function world({ card = true } = {}) {
  const opened = [], renders = [];
  const cardNode = { _ontologyState: { recordFocus: { changeId: '' } }, _ontologyRender() { renders.push(Object.keys(this._ontologyState).slice()); } };
  const deps = { MemoryShowTalk, TAG: 'x', state: { codex: {} }, openOntologyRecord: request => { opened.push(request); return card ? cardNode : null; } };
  const names = Object.keys(deps);
  const api = new Function(...names, `${['bridgeMemoryShowTalkField', 'applyMemoryShowTalk'].map(n => decl(section, n)).join('\n')}\nreturn { bridgeMemoryShowTalkField, applyMemoryShowTalk };`)(...names.map(n => deps[n]));
  return { opened, renders, api, cardNode, state: deps.state };
}

test('the window opens through openOntologyRecord with the picked concept only; the focus is left to the window; recordFocus is cleared (no way-back line)', () => {
  const w = world();
  assert.equal(w.api.applyMemoryShowTalk({ conceptId: 'company-server' }), true);
  assert.deepEqual(w.opened, [{ conceptId: 'company-server' }]);
  assert.equal(w.cardNode._ontologyState.recordFocus, null);
  assert.equal(w.cardNode._ontologyState.pendingShowConceptId, 'company-server');
  assert.equal(Object.keys(w.cardNode._ontologyState).includes('pendingShowConceptId'), false, 'not enumerable: the saved state never holds it');
  assert.equal(w.renders.length, 1);
  for (const bad of [{ conceptId: '' }, {}, null]) { const x = world(); assert.equal(x.api.applyMemoryShowTalk(bad), false); assert.deepEqual(x.opened, []); }
  assert.equal(world({ card: false }).api.applyMemoryShowTalk({ conceptId: 'a' }), false);
});

test('no card move, Desk camera move, element, sentence or saved state in this section; the only window opener is openOntologyRecord', () => {
  assert.doesNotMatch(section, /applyPersistentEntityGeometry\(|style\.|setCanvas\w*Target|panTarget\s*=[^=]|zoomTarget\s*=[^=]|\+\+cardZ|focusCanvasCard\(|setActiveEntity\(|addViewToBoard|removeViewFromBoard|chatCardEntityId\s*=[^=]|\.remove\(|appendChild|textContent|innerHTML|createElement|spawnOntologyMapCard|revealOpenCanvasCard|revealPlacedCanvasCard/);
  assert.equal((section.match(/openOntologyRecord\(/g) || []).length, 1);
  assert.equal(css.includes('MEMSHOW'), false, 'no new paint');
});

test('turn gate: watches a running turn (never a restored run), asks a finished one once only if watched, skips when there is nothing to ask, builds the request inside try', () => {
  const draw = decl(section, 'memoryShowTalkDraw');
  assert.match(draw, /if \(run\.status !== 'completed' && run\.localHistory !== true\) \{ memoryShowTalkChat\.watch\(key\); return; \}/);
  assert.match(draw, /if \(!memoryShowTalkChat\.due\(key\)\) return;/);
  assert.match(draw, /if \(body\) void memoryShowTalkChat\.ensure\(key, body\); else memoryShowTalkChat\.skip\(key\);/);
  assert.ok(draw.indexOf('try {') < draw.indexOf('memoryShowRequest('));
  assert.match(draw, /dm: true/); assert.match(draw, /BoardThread\.isBoardRoom\(activeThread\)/);
  assert.match(draw, /if \(codex\?\.memoryShowTalkUi !== true \|\| !MemoryShowTalk/, 'off: only a read of the flag');
  // behaviour of the same decisions with a fake controller: a restored run (localHistory) is never asked
  const calls = []; const chat = { watch: k => calls.push(['watch', k]), due: () => false, ensure() {}, skip() {} };
  const fn = new Function('MemoryShowTalk', 'BoardThread', 'ChatState', 'createRef', `let memoryShowTalkChat = createRef();\n${draw}\nreturn memoryShowTalkDraw;`)(MemoryShowTalk, { isBoardRoom: () => false }, { localClientThreadId: () => 'room' }, () => chat);
  fn({ memoryShowTalkUi: true }, { runId: 'r1', status: 'inProgress', localHistory: true }, {}); assert.deepEqual(calls, [], 'a restored running run is not watched');
  fn({ memoryShowTalkUi: true }, { runId: 'r2', status: 'inProgress' }, {}); assert.deepEqual(calls, [['watch', 'room/r2']]);
  fn({ memoryShowTalkUi: false }, { runId: 'r3', status: 'inProgress' }, {}); assert.equal(calls.length, 1, 'off: nothing');
});

test('wiring: capability field in both bridge-state spreads, one guarded draw line; off adds no key', () => {
  assert.equal((source.match(/\.\.\.\(typeof bridgeMemoryShowTalkField === 'function' \? bridgeMemoryShowTalkField\(bridgeState\) : \{\}\),/g) || []).length, 2);
  assert.equal((source.match(/^ *if \(typeof memoryShowTalkDraw === 'function'\) memoryShowTalkDraw\(codex, run, activeThread\);.*$/gm) || []).length, 1);
  const w = world();
  const read = (cap, codex) => { w.state.codex = codex; return w.api.bridgeMemoryShowTalkField({ capabilities: cap }); };
  assert.deepEqual(read({}, {}), {});
  assert.deepEqual(read({ memoryShowByTalk: true }, {}), { memoryShowTalkUi: true });
  assert.deepEqual(read({}, { memoryShowTalkUi: true }), { memoryShowTalkUi: false });
});

test('the window focuses the concept: selection, the window camera to 0/0, ring of the concept and its facts once; a missing concept does nothing; the hook is one line', () => {
  assert.equal((zone.match(/^ *if \(localState\.pendingShowConceptId && typeof memShowFocusApply === 'function'\) memShowFocusApply\(graph, model, localState\);.*$/gm) || []).length, 1);
  const selected = [];
  const camera = { x: 5, y: 7, zoom: 1.4 };
  const occ = { refId: 'ref-1', conceptId: 'company-server' };
  const deps = { lintGoOccurrence: (m, s, id) => (id === 'company-server' ? occ : null), selectOntologyOccurrence: (s, m, ref) => selected.push(ref), getOntologyCamera: () => camera, recordLinks: { flashMs: () => 1200 } };
  const names = Object.keys(deps);
  const apply = new Function(...names, `${decl(zoneSection, 'memShowFocusApply')}\nreturn memShowFocusApply;`)(...names.map(n => deps[n]));
  const graph = { nodes: [{ id: 'f1', type: 'fact', about: 'company-server' }, { id: 'f2', type: 'fact', about: 'company-server' }, { id: 'f3', type: 'fact', about: 'other' }] };
  const local = { pendingShowConceptId: 'company-server' };
  assert.equal(apply(graph, {}, local), true);
  assert.deepEqual(selected, ['ref-1']); assert.deepEqual([camera.x, camera.y, camera.zoom], [0, 0, 1.4]);
  assert.equal(local.pendingShowConceptId, null);
  assert.deepEqual([...local.logLinkMark.conceptIds], ['company-server']); assert.deepEqual([...local.logLinkMark.factIds], ['f1', 'f2']);
  assert.ok(local.logLinkMark.flashUntil > Date.now()); assert.equal(Object.keys(local).includes('logLinkMark'), false, 'not enumerable');
  const gone = { pendingShowConceptId: 'missing' };
  assert.equal(apply(graph, {}, gone), false); assert.equal(gone.logLinkMark, undefined); assert.equal(selected.length, 1);
  assert.doesNotMatch(zoneSection.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n'), /setTimeout|appendChild|state\.pan|zoomTarget|panTarget/);
});

test('off identity: outside this lane\'s marked sections and hook lines the surface and the window module are the base (lane commit vs 17bf5640)', t => {
  const git = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/${rel}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  for (const [rel, re] of [['overlay/JS/eg-desk-surface.uc.js', /memoryShowTalk|MemoryShowTalk|memShow|MEMSHOW/], ['overlay/resources/surface/EGDeskSurfaceOntology.mjs', /pendingShowConceptId|memShowFocusApply/]]) {
    const base = git('17bf5640', rel);
    if (!base) return t.skip('base commit not in this checkout');
    const head = git('lane/p8-memshow', rel);
    if (!head || !head.includes(BEGIN)) return t.skip('lane commit not in this checkout');
    const strip = text => text.split('\n').filter(line => !re.test(line));
    const mine = new Set(strip(head.slice(0, head.indexOf(BEGIN)) + head.slice(head.indexOf(END) + END.length)));
    assert.deepEqual(base.split('\n').filter(line => !mine.has(line)), [], `${rel}: no base line was changed or removed`);
  }
  const bridgeBase = git('17bf5640', 'helper/codex-bridge-server.mjs'), bridgeHead = git('lane/p8-memshow', 'helper/codex-bridge-server.mjs');
  if (bridgeBase && bridgeHead) {
    // the one edited line is the Ontology handler's option list: with my one option removed it is the base line
    const keep = text => text.replace('...(memoryShowTalk ? { memoryShowTalk } : {}), ', '').split('\n').filter(line => !/memoryShow|MemoryShow|MEMORY_SHOW|MEMSHOW/.test(line));
    assert.deepEqual(keep(bridgeBase).filter(l => !new Set(keep(bridgeHead)).has(l)), [], 'bridge: no base line changed');
  }
});
