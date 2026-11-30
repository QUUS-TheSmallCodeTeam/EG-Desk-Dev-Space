import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { takesEuro, withRo, boardGoLabel, leafTitle, attachedPlaces, placeNavChips, PLACE_NAV_TEXT } from '../overlay/resources/EGDeskPlaceNav.sys.mjs';
import { boardRailRows } from '../overlay/resources/EGDeskLeftRail.sys.mjs';

const ctxRow = (items, id = 'decision-context-x') => ({ id, kind: 'decisionContext', status: 'completed', title: 'x', detail: { items }, sourceRefs: [] });
const run = (...rows) => ({ runId: 'r1', activities: rows });
const titles = { 'agenda-it': '전산', 'agenda-co': 'A사' };

test('particle: final consonant picks 으로, no final or ㄹ picks 로', () => {
  assert.equal(withRo('전산'), '전산으로');
  assert.equal(withRo('A사'), 'A사로');
  assert.equal(withRo('서울'), '서울로');
  assert.equal(withRo('견적 검토'), '견적 검토로');
  assert.equal(withRo('회의실'), '회의실로');
  assert.equal(withRo('영업팀'), '영업팀으로');
  assert.equal(withRo('Board 3'), 'Board 3으로');
  assert.equal(withRo('2팀 (본사)'), '2팀 (본사)로');
  assert.equal(withRo('Team M'), 'Team M으로');
  assert.equal(withRo('Plan A'), 'Plan A로');
  assert.equal(takesEuro(''), false);
  assert.equal(takesEuro(null), false);
});

test('label follows the rail wording with the particle matched', () => {
  assert.equal(boardGoLabel('전산'), 'Board 전산으로 이동');
  assert.equal(boardGoLabel('A사'), 'Board A사로 이동');
  assert.equal(boardGoLabel(''), 'Board Board로 이동');
  assert.equal(PLACE_NAV_TEXT.goPrefix + PLACE_NAV_TEXT.goSuffix, 'Board  이동');
});

test('rail aria label uses the same particle helper; the pinned 견적 검토 string is unchanged', () => {
  const rows = boardRailRows([{ id: 'a', title: '전산', saved: true }, { id: 'b', title: '견적 검토', saved: true }, { id: 'c', title: 'A사', saved: true }], { openBoardIds: ['a', 'b', 'c'], activeBoardId: null });
  const by = Object.fromEntries(rows.map(r => [r.id, r.ariaLabel]));
  assert.equal(by.a, 'Board 전산으로 이동');
  assert.equal(by.b, 'Board 견적 검토로 이동');
  assert.equal(by.c, 'Board A사로 이동');
});

test('leafTitle takes the last step of a path title', () => {
  assert.equal(leafTitle('A사 › 전산'), '전산');
  assert.equal(leafTitle('전산'), '전산');
  assert.equal(leafTitle(null), '');
});

test('attachedPlaces reads only place: ids of decisionContext rows, once each, in order', () => {
  const r = run(
    ctxRow([{ id: 'place:agenda-it', title: 'A사 › 전산' }, { id: 'ontology:x', title: 'n' }, { id: 'place:agenda-it', title: 'dup' }, { id: 'place:agenda-co', title: 'A사' }]),
    { id: 'other', kind: 'commandExecution', detail: { items: [{ id: 'place:agenda-zz', title: 'nope' }] } });
  assert.deepEqual(attachedPlaces(r), [{ boardId: 'agenda-it', title: 'A사 › 전산' }, { boardId: 'agenda-co', title: 'A사' }]);
  assert.deepEqual(attachedPlaces(null), []);
  assert.deepEqual(attachedPlaces(run(ctxRow([{ id: 'place:', title: '' }, { title: 'no id' }, null]))), []);
  assert.deepEqual(attachedPlaces({ activities: [{ kind: 'decisionContext', detail: {} }] }), []);
});

test('chips: attached Board shows; the Board in view does not; unknown Board gets none', () => {
  const r = run(ctxRow([{ id: 'place:agenda-it', title: 'A사 › 전산' }, { id: 'place:agenda-co', title: 'A사' }, { id: 'place:gone', title: '없는 곳' }]));
  const base = { on: true, run: r, lastOfRun: true, boardTitles: titles };
  assert.deepEqual(placeNavChips({ ...base, activeBoardId: null }).map(c => c.label), ['Board 전산으로 이동', 'Board A사로 이동']);
  assert.deepEqual(placeNavChips({ ...base, activeBoardId: 'agenda-it' }).map(c => c.boardId), ['agenda-co']);
  assert.deepEqual(placeNavChips({ ...base, activeBoardId: 'agenda-co' }).map(c => c.boardId), ['agenda-it']);
  const both = placeNavChips({ ...base, activeBoardId: 'other' });
  assert.equal(both.every(c => c.ariaLabel === c.label && c.title === c.label), true);
});

test('chips: the current stored title wins; the path leaf is the fallback', () => {
  const r = run(ctxRow([{ id: 'place:agenda-it', title: 'A사 › 전산' }]));
  assert.equal(placeNavChips({ on: true, run: r, boardTitles: { 'agenda-it': '전산실' } })[0].label, 'Board 전산실로 이동');
  assert.equal(placeNavChips({ on: true, run: r, boardTitles: { 'agenda-it': '' } })[0].label, 'Board 전산으로 이동');
});

test('chips: only the last answer of a run carries them', () => {
  const r = run(ctxRow([{ id: 'place:agenda-it', title: '전산' }]));
  assert.deepEqual(placeNavChips({ on: true, run: r, lastOfRun: false, boardTitles: titles }), []);
});

test('flag off or nothing attached: no chip, whatever the run holds', () => {
  const r = run(ctxRow([{ id: 'place:agenda-it', title: '전산' }]));
  assert.deepEqual(placeNavChips({ on: false, run: r, boardTitles: titles }), []);
  assert.deepEqual(placeNavChips({ run: r, boardTitles: titles }), []);
  assert.deepEqual(placeNavChips({ on: 'true', run: r, boardTitles: titles }), []);
  assert.deepEqual(placeNavChips({ on: true, run: run(ctxRow([])), boardTitles: titles }), []);
  assert.deepEqual(placeNavChips({ on: true, run: null, boardTitles: titles }), []);
  assert.deepEqual(placeNavChips(), []);
});

test('the code never picks a Board: an unattached saved Board gets no chip', () => {
  const r = run(ctxRow([{ id: 'ontology:srv', title: '회사 서버' }]));
  assert.deepEqual(placeNavChips({ on: true, run: r, boardTitles: titles }), []);
});

// -------------------------------------------------------------- screen wiring (source)
const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');

test('screen: the chip row is drawn only under the placeContextUi flag, from the run record, and moves through switchAgenda', () => {
  assert.match(surface, /message\.role === 'assistant' && state\.codex\.placeContextUi === true \? placeNavRowFor\(/);
  const fn = surface.slice(surface.indexOf('function placeNavRowFor('), surface.indexOf('function syncPlaceNavChips('));
  assert.match(fn, /PlaceNav\.placeNavChips\(\{ on: state\.codex\.placeContextUi === true/);
  assert.match(fn, /switchAgenda\(chip\.boardId\)/);
  assert.match(surface, /messageStack\.insertBefore\(placeNavRow, resultRow\?\.parentNode/);
  assert.match(surface, /syncBoardRail\(\);\n      syncPlaceNavChips\(\);/);
});
