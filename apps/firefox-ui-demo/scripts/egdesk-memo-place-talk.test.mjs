// Round p batch 6 lane MEMOPLACE: a memo made by talk takes a free spot already in view beside the Chat card and the camera stays; only without such a spot today's
// way (standard spot + reveal) runs. Holds: (1) pure helper; (2) full view: none; (3) hand-made memo path unchanged; (4) no other card's style written;
// (5) flag-off identity against the base commit; (6) hook scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoViewSpot } from '../overlay/resources/EGDeskMemoByTalk.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'c6387501';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const git = (args) => { try { return execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = read(JS_REL);
const spawn = js.slice(js.indexOf('  function memoByTalkSpawn('), js.indexOf('  function applyMemoByTalk('));
const SIZE = { width: 220, height: 120 };
const SAFE = { left: 80, top: 60, right: 1200, bottom: 740 };
const R = (x, y, width, height) => ({ x, y, width, height });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test('the spot is in view, free of every card, and the closest to the Chat', () => {
  const chat = R(300, 150, 500, 500);
  const old = [R(80, 60, 200, 120), R(80, 190, 200, 120)];
  const spot = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, ...old], chat });
  assert.ok(spot && spot.inView);
  assert.deepEqual([spot.width, spot.height], [220, 120]);
  assert.ok(spot.x >= SAFE.left && spot.y >= SAFE.top && spot.x + 220 <= SAFE.right && spot.y + 120 <= SAFE.bottom);
  for (const r of [chat, ...old]) assert.equal(overlaps(spot, r), false);
  assert.equal(spot.x, 812); // right of the Chat (800 + 12 gap), the nearest free column
});
test('crowded sides: still the closest free spot, never over a card', () => {
  const chat = R(340, 150, 500, 500);
  const right = R(852, 60, 340, 680);
  const spot = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, right], chat });
  assert.ok(spot);
  for (const r of [chat, right]) assert.equal(overlaps(spot, r), false);
  assert.ok(spot.x + 220 <= 340 - 12 || spot.y >= 650 + 12 || spot.y + 120 <= 150 - 12);
});
test('the view is full: none (the caller keeps today\'s spot and reveal)', () => {
  const chat = R(80, 60, 1120, 680);
  assert.equal(memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat], chat }), null);
  assert.equal(memoViewSpot({ size: { width: 2000, height: 100 }, safe: SAFE, occupied: [], chat }), null);
  assert.equal(memoViewSpot({ size: SIZE, safe: SAFE, occupied: [], chat: null }), null);
  assert.equal(memoViewSpot({}), null);
});
test('an empty desk beside the Chat: right of it, level near its top', () => {
  const chat = R(300, 150, 500, 500);
  const spot = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat], chat });
  assert.deepEqual([spot.x, spot.y], [812, 198]);
});
test('the spawn uses the helper only when the standard spot is off screen; no reveal at all (V11 MEMONOREVEAL)', () => {
  assert.match(spawn, /chatCard && placement && !placement\.inView/);
  assert.match(spawn, /MemoByTalk\.memoViewSpot\(/);
  assert.doesNotMatch(spawn, /revealPlacedCanvasCard\(/); // updated by MEMONOREVEAL: the fallback no longer reveals either
});
test('a memo made by hand stays in the view a person has, without moving the Desk and without the helper', () => {
  const from = js.indexOf('  function spawnMemoFromDock('), own = js.slice(from, js.indexOf('\n  }\n', from));
  assert.match(own, /SurfaceState\.nearestFreeCanvasSpot\(\{ \.\.\.folded, target: near, bounds: safe,/);
  assert.match(own, /MemoState\.leastCoveredMemoPoint\(safe, near,/);
  assert.match(own, /focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(own, /revealPlacedCanvasCard|memoViewSpot/);
  // Round q (Main): lane q-FLOWMAP reuses the free-spot finder in its own section for the flow diagram; outside that section it is still used once.
  const flowFrom = js.indexOf('  // EGD-DESIGN-V9-FLOWMAP-JS-BEGIN'), flowTo = js.indexOf('  // EGD-DESIGN-V9-FLOWMAP-JS-END');
  const outsideFlow = flowFrom >= 0 && flowTo > flowFrom ? js.slice(0, flowFrom) + js.slice(flowTo) : js;
  assert.equal(outsideFlow.split('memoViewSpot').length - 1, 1);
});
test('no other card is moved or styled by the spawn', () => {
  assert.doesNotMatch(spawn, /\.style\.(left|top|width|height|transform)\s*=/);
  assert.doesNotMatch(spawn, /setCanvasPanTarget|setCanvasViewportTarget|setCanvasViewTarget/);
  assert.equal((spawn.match(/\.style\.[a-zA-Z]+\s*=/g) || []).length, 1); // the new memo's own zIndex
  assert.match(spawn, /root\.style\.zIndex = String\(\+\+cardZ\)/);
});
test('flag-off identity: outside the spawn the file equals the base', t => {
  const base = git(['show', `${BASE}:./${JS_REL}`]);
  // The lane's own commit, pinned (after the merge HEAD carries other lanes).
  const LANE = '8d472c89';
  const lane = git(['show', `${LANE}:./${JS_REL}`]);
  if (base == null || lane == null || git(['rev-parse', '--verify', `${BASE}^{commit}`]) == null) return t.skip('no history in this checkout');
  const cut = text => { const a = text.indexOf('  function memoByTalkSpawn('); const b = text.indexOf('  function applyMemoByTalk('); return [text.slice(0, a), text.slice(b)]; };
  assert.deepEqual(cut(lane), cut(base));
  const moduleBase = git(['show', `${BASE}:./overlay/resources/EGDeskMemoByTalk.sys.mjs`]), moduleLane = git(['show', `${LANE}:./overlay/resources/EGDeskMemoByTalk.sys.mjs`]);
  const i = moduleLane.indexOf('// A memo made by talk must not make the desk move'), j = moduleLane.indexOf('export function createMemoByTalkController');
  assert.equal(moduleLane.slice(0, i) + moduleLane.slice(j), moduleBase);
});
test('hook scope holds', () => { assert.deepEqual(scopeProblems(js).problems, []); });
test('public hygiene of the added text', () => {
  assert.doesNotMatch(spawn, /\u2014/);
});
