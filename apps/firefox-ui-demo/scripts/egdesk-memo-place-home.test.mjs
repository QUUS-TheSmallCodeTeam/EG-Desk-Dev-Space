// Round p batch 10 lane MEMOPLACE2: the Board region the Chat card belongs to is its home, not an obstacle, for the in-view memo spot (placement only).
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
const BASE = '38a46825';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const git = (args) => { try { return execGitSyncCached(args, { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = readFileSync(path.join(appDir, JS_REL), 'utf8').replace(/\r\n/g, '\n');
const spawn = js.slice(js.indexOf('  function memoByTalkSpawn('), js.indexOf('  function applyMemoByTalk('));
const SIZE = { width: 220, height: 120 };
const SAFE = { left: 80, top: 60, right: 1200, bottom: 740 };
const R = (x, y, width, height) => ({ x, y, width, height });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const chat = R(300, 150, 400, 400);
const home = R(250, 100, 800, 560); // the Board region around the Chat

test('with the home region counted as an obstacle there is no spot; without it the memo sits right of the Chat', () => {
  assert.equal(memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, home], chat }), null);
  const spot = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat], chat });
  assert.ok(spot && spot.inView);
  assert.equal(spot.x, 712); // 700 + 12 gap
  assert.equal(overlaps(spot, chat), false);
});
test('another Board region and a card still block the spot', () => {
  const other = R(712, 60, 488, 680);
  assert.equal(memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, other], chat })?.x === 712, false);
  const spot = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, other], chat });
  if (spot) assert.equal(overlaps(spot, other), false);
  const card = R(712, 100, 300, 300);
  const s2 = memoViewSpot({ size: SIZE, safe: SAFE, occupied: [chat, card], chat });
  assert.ok(s2); assert.equal(overlaps(s2, card), false);
});
test('the spawn drops only the Chat card\'s own region (projectionId) from the in-view list', () => {
  assert.match(spawn, /const home = chatCard\.dataset\.projectionId \|\| '';/);
  assert.match(spawn, /node\.id === home && node\.classList\.contains\('egd-board-region'\)/);
  assert.match(spawn, /memoViewSpot\(\{ size: folded, safe, occupied: viewOccupied,/);
  // the standard spot search still sees every region and card
  assert.match(spawn, /placeCanvasView\(\{ size: folded, safe, occupied, anchor: near, gap: 24 \}\)/);
  assert.match(spawn, /\.egd-canvas-card, \.egd-canvas-shape, \.egd-board-region/);
  assert.doesNotMatch(spawn, /addViewToBoard|removeViewFromBoard|\.style\.(left|top)\s*=/);
});
test('flag-off identity: outside the spawn the file equals the base; the helper module is unchanged', t => {
  const LANE = process.env.MEMOPLACE2_LANE || '8def49ff';
  const base = git(['show', `${BASE}:./${JS_REL}`]);
  const lane = git(['show', `${LANE}:./${JS_REL}`]);
  if (base == null || lane == null) return t.skip('no history in this checkout');
  const cut = text => { const a = text.indexOf('  function memoByTalkSpawn('); const b = text.indexOf('  function applyMemoByTalk('); return [text.slice(0, a), text.slice(b)]; };
  assert.deepEqual(cut(lane), cut(base));
  const m = 'overlay/resources/EGDeskMemoByTalk.sys.mjs';
  assert.equal(git(['show', `${LANE}:./${m}`]), git(['show', `${BASE}:./${m}`]));
});
test('hook scope and hygiene', () => {
  assert.deepEqual(scopeProblems(js).problems, []);
  assert.doesNotMatch(spawn, /\u2014/);
});
