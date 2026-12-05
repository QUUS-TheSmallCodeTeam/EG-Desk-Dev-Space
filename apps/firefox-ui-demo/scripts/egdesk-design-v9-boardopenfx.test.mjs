// Lane BOARDOPENFX (round p batch 9, P10 / P11 / P12): after a Board is opened by talking, the two places that changed (the top bar's Board name and the opened Board's
// rail chip) are marked once with the TALKFX mark. Holds: the mark is asked only when the open went through and the Board in view really changed; the draws of the name and
// the rail continue it; flag or look off = the base; hooks in scope; no new copy, no new CSS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as BoardOpenTalk from '../overlay/resources/EGDeskBoardOpenTalk.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = 'overlay/JS/eg-desk-surface.uc.js', CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const BASE = '5d489ff0';
const source = readFileSync(path.join(appDir, REL), 'utf8');
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8');
const BEGIN = '  // EGD-DESIGN-V9-BOARDOPEN-JS-BEGIN', END = '  // EGD-DESIGN-V9-BOARDOPEN-JS-END';
const section = source.slice(source.indexOf(BEGIN), source.indexOf(END));
const decl = name => { const start = section.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return section.slice(start, section.indexOf('\n  }', start) + 4); };
const git = args => { try { return execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };

function world({ switchResult = true, changes = true, look = true } = {}) {
  const marks = [], schedules = [], painted = [];
  const state = { boards: { projections: { p1: { boardId: 'b-memo' } }, activeProjectionId: 'p1' }, codex: {} };
  const entries = [{ id: 'b-logi', title: 'A', current: false, saved: true }, { id: 'b-memo', title: 'B', current: true, saved: true }];
  const deps = {
    BoardOpenTalk, LeftRail, TAG: 'x', state,
    agendaListEntries: () => entries,
    activeBoardIdNow: () => state.boards.projections[state.boards.activeProjectionId]?.boardId || null,
    switchAgenda: id => { if (switchResult && changes) state.boards.projections.p1.boardId = id; return switchResult; },
    talkFx: () => (look ? { mark: id => { marks.push(id); return true; } } : null),
    scheduleViewportBoardSync: () => schedules.push(1),
    talkFxPaint: (element, id) => { painted.push([element, id]); return element; },
  };
  const names = Object.keys(deps);
  const body = ['bridgeBoardOpenTalkField', 'boardOpenTalkFacts', 'applyBoardOpenTalk', 'boardOpenFxMark', 'boardOpenFxPaintName', 'boardOpenFxPaintRail'].map(decl).join('\n');
  const api = new Function(...names, `${body}\nreturn { applyBoardOpenTalk, boardOpenFxPaintName, boardOpenFxPaintRail };`)(...names.map(n => deps[n]));
  return { api, marks, schedules, painted };
}

test('a Board opened by talk asks the mark for the top bar name and the opened Board\'s rail chip', () => {
  const w = world();
  assert.equal(w.api.applyBoardOpenTalk({ boardId: 'b-logi' }), true);
  assert.deepEqual(w.marks, ['boardopen/name', 'boardopen/chip/b-logi']);
});

test('no mark when the open returns false, the id is not listed, the Board in view did not change, or the look is off', () => {
  for (const [label, w, arg] of [
    ['switch false', world({ switchResult: false }), { boardId: 'b-logi' }],
    ['unlisted', world(), { boardId: 'nope' }],
    ['no change', world({ changes: false }), { boardId: 'b-logi' }],
    ['same Board', world(), { boardId: 'b-memo' }],
  ]) { w.api.applyBoardOpenTalk(arg); assert.deepEqual(w.marks, [], label); }
  const off = world({ look: false });
  assert.equal(off.api.applyBoardOpenTalk({ boardId: 'b-logi' }), true, 'the open itself is unaffected');
  assert.deepEqual(off.marks, []);
});

test('the draws continue the mark: the name element and each rail chip by its own id; nothing else', () => {
  const w = world();
  const name = { n: 1 };
  assert.equal(w.api.boardOpenFxPaintName(name), name);
  const chips = [{ dataset: { boardId: 'b-logi' } }, { dataset: { boardId: 'b-memo' } }, { dataset: {} }];
  w.api.boardOpenFxPaintRail({ children: chips });
  assert.deepEqual(w.painted.map(([, id]) => id), ['boardopen/name', 'boardopen/chip/b-logi', 'boardopen/chip/b-memo']);
  assert.match(source, /syncViewportBoardName\(\) \{[\s\S]{0,700}typeof boardOpenFxPaintName === 'function'/, 'hook in the name sync');
  assert.match(source, /function renderBoardRail\([\s\S]{0,400}typeof boardOpenFxPaintRail === 'function'/, 'hook in the rail draw');
  assert.match(source, /class: 'egd-rail-desk-name egd-rail-agenda-name'/, 'the top bar name selector is the one the sync writes');
  assert.match(source, /testid: 'rail-board-open'/, 'rail chips carry data-board-id');
});

test('no card move, no camera, no element, no sentence, no timer of its own in the lane code', () => {
  const code = ['applyBoardOpenTalk', 'boardOpenFxMark', 'boardOpenFxPaintName', 'boardOpenFxPaintRail'].map(decl).join('\n');
  assert.doesNotMatch(code, /setTimeout|setInterval|createElement|el\(|textContent|innerText|style\.|classList|moveCard|camera|boardNotice|focus\(/);
  assert.doesNotMatch(code, /[가-힣]/, 'no new copy');
});

test('no new CSS: the TALKFX classes already cover these elements', () => {
  assert.match(css, /:root\.egd-design-virtual \.egd-talkfx-pulse \{/);
});

test('hook scope: the section declares only functions whose hooks sit in the same scope (scripts/egdesk-v9-hook-scope.test.mjs runs the full check)', () => {
  assert.equal(source.slice(0, source.indexOf(BEGIN)).split('\n').filter(l => /^  (async )?function /.test(l)).length > 0, true);
  for (const fn of ['boardOpenFxPaintName', 'boardOpenFxPaintRail']) assert.ok(new RegExp(`typeof ${fn} === 'function'`).test(source), fn);
});

test('off identity: lane commit vs base, outside the lane section and its hook lines', (t) => {
  const lane = git(['show', `6af2442a:./${REL}`]), base = git(['show', `${BASE}:./${REL}`]);
  if (lane === null || base === null) return t.skip('commit not in this checkout');
  const strip = text => text.split('\n').filter(l => !/V9-BOARDOPENFX/.test(l));
  const cut = text => { const a = text.indexOf(BEGIN), b = text.indexOf(END); return text.slice(0, a) + text.slice(b); };
  assert.deepEqual(strip(cut(lane)), strip(cut(base)));
  const laneCss = git(['show', `6af2442a:./${CSS_REL}`]), baseCss = git(['show', `${BASE}:./${CSS_REL}`]);
  assert.equal(laneCss, baseCss);
  // the added lines of the lane carry no new visible copy
  const baseLines = new Set(base.split('\n'));
  const added = lane.split('\n').filter(l => !baseLines.has(l));
  assert.ok(added.every(l => !/[가-힣]/.test(l) || /^\s*\/\//.test(l)), 'no Korean outside comments');
});
