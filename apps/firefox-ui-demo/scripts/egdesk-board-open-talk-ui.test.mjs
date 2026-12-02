// Lane BOARDOPEN (round p, flag EGDESK_BOARD_OPEN_BY_TALK): the screen side, against the real surface source. A Board is opened through switchAgenda, the function the
// left rail's Board chip calls; this section moves no card, no camera, makes no element and no sentence; the turn gate (watch / due / skip) applies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as BoardOpenTalk from '../overlay/resources/EGDeskBoardOpenTalk.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const BEGIN = '  // EGD-DESIGN-V9-BOARDOPEN-JS-BEGIN';
const END = '  // EGD-DESIGN-V9-BOARDOPEN-JS-END';
const section = source.slice(source.indexOf(BEGIN), source.indexOf(END));
const decl = name => { const start = section.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return section.slice(start, section.indexOf('\n  }', start) + 4); };

function world({ switchResult = true } = {}) {
  const switched = [];
  const entries = [
    { id: 'b-logi', title: '물류 Board', current: false, saved: true },
    { id: 'b-memo', title: '회의', current: true, saved: true },
  ];
  const deps = {
    BoardOpenTalk, LeftRail, TAG: 'x',
    state: { boards: { projections: { p1: { boardId: 'b-memo' } }, activeProjectionId: 'p1' }, codex: {} },
    agendaListEntries: () => entries,
    switchAgenda: id => { switched.push(id); return switchResult; },
  };
  const names = Object.keys(deps);
  const api = new Function(...names, `${['bridgeBoardOpenTalkField', 'boardOpenTalkFacts', 'applyBoardOpenTalk'].map(decl).join('\n')}\nreturn { bridgeBoardOpenTalkField, boardOpenTalkFacts, applyBoardOpenTalk };`)(...names.map(name => deps[name]));
  return { switched, api, state: deps.state };
}

test('the facts are the rail\'s own rows: the same names, the one in view; nothing else', () => {
  const w = world();
  assert.deepEqual(w.api.boardOpenTalkFacts(), { boards: [{ id: 'b-logi', title: '물류 Board' }, { id: 'b-memo', title: '회의' }], currentBoardId: 'b-memo' });
  assert.match(decl('boardOpenTalkFacts'), /LeftRail\.boardRailRows\(agendaListEntries\(\{ filter: 'all', query: '' \}\)/, 'same list as syncBoardRail');
});

test('uses the rail\'s own switch function: the chip calls switchAgenda(row.id), this section calls switchAgenda(boardId) once and nothing else', () => {
  assert.match(source, /onclick: \(\) => switchAgenda\(row\.id\),/, 'the rail chip');
  const w = world();
  assert.equal(w.api.applyBoardOpenTalk({ boardId: 'b-logi' }), true);
  assert.deepEqual(w.switched, ['b-logi']);
  assert.equal((decl('applyBoardOpenTalk').match(/switchAgenda\(/g) || []).length, 1);
  assert.equal(world({ switchResult: false }).api.applyBoardOpenTalk({ boardId: 'b-logi' }), false);
  for (const bad of [{ boardId: 'unlisted' }, { boardId: '' }, {}, null]) { const x = world(); assert.equal(x.api.applyBoardOpenTalk(bad), false); assert.deepEqual(x.switched, []); }
});

test('no new card move, camera move, element, sentence, Board edit or saved state in this section', () => {
  assert.doesNotMatch(section, /applyPersistentEntityGeometry\(|style\.|setCanvas\w*Target|panTarget\s*=[^=]|zoomTarget\s*=[^=]|\+\+cardZ|focusCanvasCard\(|setActiveEntity\(|addViewToBoard|removeViewFromBoard|chatCardEntityId\s*=[^=]|\.remove\(|appendChild|textContent|innerText|boardNotice|createElement|localStorage|setTimeout|classList\.(add|remove|toggle)|setAttribute/);
  assert.equal(css.includes('BOARDOPEN'), false, 'no new paint');
});

test('turn gate: the draw hook watches a running turn, asks a finished one once only if it was watched, skips when there is nothing to ask, builds the request inside try', () => {
  const draw = decl('boardOpenTalkDraw');
  assert.match(draw, /if \(run\.status !== 'completed' && run\.localHistory !== true\) \{ boardOpenTalkChat\.watch\(key\); return; \}/);
  assert.match(draw, /if \(!boardOpenTalkChat\.due\(key\)\) return;/);
  assert.match(draw, /if \(body\) void boardOpenTalkChat\.ensure\(key, body\); else boardOpenTalkChat\.skip\(key\);/);
  assert.ok(draw.indexOf('try {') < draw.indexOf('boardOpenRequest('), 'request built inside try');
  assert.match(draw, /BoardThread\.isBoardRoom\(activeThread\)\) return;/, 'DM only');
  assert.match(draw, /dm: true/);
  assert.match(draw, /if \(codex\?\.boardOpenTalkUi !== true \|\| !BoardOpenTalk/, 'off: only a read of the flag');
});

test('wiring: capability field in both bridge-state spreads, one guarded draw line; off adds no key', () => {
  assert.equal((source.match(/\.\.\.\(typeof bridgeBoardOpenTalkField === 'function' \? bridgeBoardOpenTalkField\(bridgeState\) : \{\}\),/g) || []).length, 2);
  assert.equal((source.match(/^ *if \(typeof boardOpenTalkDraw === 'function'\) boardOpenTalkDraw\(codex, run, activeThread\);.*$/gm) || []).length, 1);
  const w = world();
  const read = (cap, codex) => { w.state.codex = codex; return w.api.bridgeBoardOpenTalkField({ capabilities: cap }); };
  assert.deepEqual(read({}, {}), {});
  assert.deepEqual(read({ boardOpenByTalk: true }, {}), { boardOpenTalkUi: true });
  assert.deepEqual(read({}, { boardOpenTalkUi: true }), { boardOpenTalkUi: false });
});

test('off identity: every line of the surface outside this lane\'s marked section and hook lines is the base (lane commit vs 38dd025c)', t => {
  const git = commit => { try { return execFileSync('git', ['show', `${commit}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const base = git('38dd025c');
  if (!base) return t.skip('base commit not in this checkout');
  const head = git('lane/p-boardopen');
  if (!head || !head.includes(BEGIN)) return t.skip('lane commit not in this checkout');
  const strip = text => text.split('\n').filter(line => !/boardOpenTalk|BoardOpenTalk/.test(line));
  const mine = new Set(strip(head.slice(0, head.indexOf(BEGIN)) + head.slice(head.indexOf(END) + END.length)));
  assert.deepEqual(base.split('\n').filter(line => !mine.has(line)), [], 'no base line was changed or removed');
});
