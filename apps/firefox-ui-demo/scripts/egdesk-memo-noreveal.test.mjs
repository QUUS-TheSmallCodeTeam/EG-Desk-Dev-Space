// Round p batch 11 lane MEMONOREVEAL (Desk experience first, P11): a memo made by talk never moves the camera. When it lands off screen the FLY dot ends at the screen edge
// on the line to it. Holds: (1) the talk path never calls revealPlacedCanvasCard (static + behaviour with a stubbed placement off screen); (2) pure edge-point geometry;
// (3) an on-screen memo is flown to as before; (4) the hand-made memo still reveals; (5) off-identity against the base via git show of the lane commit; (6) hook scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as F from '../overlay/resources/EGDeskFlyFx.sys.mjs';
import { memoFlightSource, rectCentreWithin } from '../overlay/resources/EGDeskMemoByTalk.sys.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '0c3c2463';
const LANE = '0aee3c80';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', FLY_REL = 'overlay/resources/EGDeskFlyFx.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = read(JS_REL);
const mt = js.slice(js.indexOf('// EGD-DESIGN-V9-MEMOBYTALK-JS-BEGIN'), js.indexOf('// EGD-DESIGN-V9-MEMOBYTALK-JS-END'));
const fl = js.slice(js.indexOf('// EGD-DESIGN-V9-MEMOFLY-JS-BEGIN'), js.indexOf('// EGD-DESIGN-V9-MEMOFLY-JS-END'));
const decl = (name, src) => { const i = src.indexOf(`function ${name}(`); assert.ok(i >= 0, name); const j = src.indexOf('\n  }\n', i); return src.slice(i, j + 5); };
const rect = (left, top, width = 40, height = 20) => ({ left, top, width, height });
const SAFE = { left: 0, top: 50, right: 1000, bottom: 750 };

test('the talk path never calls revealPlacedCanvasCard (static)', () => {
  assert.doesNotMatch(mt, /revealPlacedCanvasCard\(/);
  assert.doesNotMatch(decl('memoByTalkSpawn', mt), /revealPlacedCanvasCard|setCanvasPanTarget|scrollIntoView/);
  assert.match(decl('memoByTalkReveal', mt), /setCanvasPanTarget/, 'the receipt link still brings the memo into view');
});
test('behaviour: a stubbed placement off screen places the memo and the camera stays', () => {
  const calls = { reveal: 0, spawn: [], pan: 0 };
  const chat = { dataset: {}, style: {} };
  const root = { style: {} };
  const body = decl('memoByTalkSpawn', mt);
  const fn = new Function('recordChatCard', 'MemoState', 'safeViewportWorldRect', 'document', 'persistentEntityGeometry', 'SurfaceState', 'MemoByTalk', 'spawnMemoCard', 'revealPlacedCanvasCard', 'setCanvasPanTarget', 'cardZ',
    `${body}\nreturn memoByTalkSpawn;`)(
    () => chat, { MEMO_FRAME: { folded: { width: 220, height: 120 } } }, () => ({ left: 0, top: 0, right: 1000, bottom: 700 }),
    { querySelectorAll: () => [], activeElement: null, body: {} }, () => ({ x: 100, y: 100, width: 400, height: 400 }),
    { placeCanvasView: () => ({ x: 4000, y: 100, inView: false }) }, { memoViewSpot: () => null, memoTalkFocusLost: () => false },
    o => { calls.spawn.push(o); return root; }, () => { calls.reveal++; }, () => { calls.pan++; }, 1);
  assert.equal(fn('m1', 'text'), root);
  assert.deepEqual([calls.reveal, calls.pan], [0, 0]);
  assert.deepEqual([calls.spawn[0].point.x, calls.spawn[0].point.y], [4000, 100], 'placed at the standard spot, off screen');
});
test('edge point: left / right / top / bottom / corner, inside the safe area by the inset', () => {
  const from = rect(480, 380, 40, 40); // centre 500, 400
  const inset = F.FLY_EDGE_INSET;
  const right = F.edgePointToward(from, rect(3000, 380, 40, 40), SAFE);
  assert.deepEqual([right.x, right.y], [1000 - inset, 400]);
  const left = F.edgePointToward(from, rect(-2000, 380, 40, 40), SAFE);
  assert.deepEqual([left.x, left.y], [inset, 400]);
  const top = F.edgePointToward(from, rect(480, -2000, 40, 40), SAFE);
  assert.deepEqual([top.x, top.y], [500, 50 + inset]);
  const bottom = F.edgePointToward(from, rect(480, 2000, 40, 40), SAFE);
  assert.deepEqual([bottom.x, bottom.y], [500, 750 - inset]);
  const corner = F.edgePointToward(rect(990 - 40, 740 - 40 - 100, 40, 40), rect(2000, 2000, 40, 40), SAFE); // aims past the bottom right corner
  assert.ok(corner.x <= 1000 - inset && corner.y <= 750 - inset && (corner.x === 1000 - inset || corner.y === 750 - inset));
  const diag = F.edgePointToward(from, rect(3000 - 20, 2400 - 20, 40, 40), SAFE); // centre 3000,2400: slope 0.8
  assert.ok(Math.abs((diag.y - 400) / (diag.x - 500) - 2000 / 2500) < 0.01, 'on the straight line to the centre');
  assert.ok(diag.x <= 1000 - inset && diag.y <= 750 - inset);
});
test('edge point: none when the target is in view, the source is outside, or the input is no rect', () => {
  const from = rect(480, 380, 40, 40);
  assert.equal(F.edgePointToward(from, rect(600, 400), SAFE), null);
  assert.equal(F.edgePointToward(rect(2000, 380), rect(3000, 380), SAFE), null);
  assert.equal(F.edgePointToward(from, rect(3000, 380, 0, 0), SAFE), null);
  assert.equal(F.edgePointToward(from, rect(3000, 380), null), null);
});
function fly({ memoRect, bubble = rect(300, 300, 100, 40), reduced = false, edge = true }) {
  const tokens = [], timers = [];
  const mk = r => ({ getBoundingClientRect: () => r, classList: { add() {}, remove() {} } });
  const fx = F.createFlyFx({ isOn: () => true, isReduced: () => reduced, viewport: () => ({ width: 1000, height: 800 }),
    makeToken: plan => { tokens.push(plan); return { remove() {} }; }, setTimer: (f, ms) => { timers.push(ms); return 1; }, clearTimer() {} });
  const ok = fx.fly({ from: mk(bubble), to: mk(memoRect), kind: 'memory', ...(edge ? { edge: () => SAFE } : {}) });
  return { ok, tokens, timers };
}
test('an on-screen memo is flown to at its centre, as before; an off-screen one ends at the edge with the same timing', () => {
  const on = fly({ memoRect: rect(600, 100, 220, 120) });
  assert.equal(on.ok, true);
  assert.deepEqual([on.tokens[0].x + on.tokens[0].dx, on.tokens[0].y + on.tokens[0].dy], [710, 160]);
  const off = fly({ memoRect: rect(4000, 100, 220, 120) });
  assert.equal(off.ok, true);
  const p = off.tokens[0];
  assert.equal(Math.round(p.x + p.dx), 1000 - F.FLY_EDGE_INSET);
  assert.ok(p.ms >= F.FLY_MIN_MS && p.ms <= F.FLY_MAX_MS && p.ms === F.flyDuration(Math.hypot(p.dx, p.dy)), 'the same duration rule');
  assert.equal(fly({ memoRect: rect(4000, 100, 220, 120), edge: false }).ok, false, 'without the edge option: no flight, as before');
  assert.equal(fly({ memoRect: rect(4000, 100, 220, 120), reduced: true }).tokens.length, 0, 'reduced motion: no token');
  assert.equal(fly({ memoRect: rect(4000, 100, 220, 120), bubble: rect(5000, 300) }).ok, false, 'source off screen: no flight');
  assert.equal(fly({ memoRect: rect(4000, 100, 0, 0) }).ok, false, 'a hidden memo has no line to follow');
});
test('memoFlyStart passes the safe rect as the edge; no new time or colour', () => {
  assert.match(fl, /edge: \(\) => safeViewportRect\(\)/);
  assert.doesNotMatch(fl, /\b\d+\s*ms\b|setTimeout|#[0-9a-fA-F]{3,6}\b|rgba?\(/);
});
test('the hand-made memo still reveals; the other reveals are untouched', () => {
  const own = js.slice(js.indexOf('const root = spawnMemoCard({ point, target });') - 900, js.indexOf('const root = spawnMemoCard({ point, target });') + 300);
  assert.match(own, /revealPlacedCanvasCard\(root, placement, \{ kind: 'memo' \}\)/);
});
test('flag-off identity: outside the marked sections the lane commit equals the base (git show)', (t) => {
  const lane = LANE.startsWith('LANE_') ? null : gitFile(LANE, JS_REL), base = gitFile(BASE, JS_REL);
  if (!lane || !base) return t.skip('commit not in this checkout');
  const strip = s => s.replace(/  \/\/ EGD-DESIGN-V9-MEMOBYTALK-JS-BEGIN[\s\S]*?EGD-DESIGN-V9-MEMOBYTALK-JS-END\n/, '').replace(/  \/\/ EGD-DESIGN-V9-MEMOFLY-JS-BEGIN[\s\S]*?EGD-DESIGN-V9-MEMOFLY-JS-END\n/, '');
  assert.equal(strip(lane), strip(base));
  const lf = gitFile(LANE, FLY_REL), bf = gitFile(BASE, FLY_REL);
  assert.ok(lf.includes('edge = null') && !bf.includes('edge = null'));
  // the board and receipt flights pass no edge: their behaviour is the base's
  assert.equal((lf.match(/arriveAt\(\)/g) || []).length, (bf.match(/arriveAt\(\)/g) || []).length);
});
test('hook scope', () => { assert.deepEqual(scopeProblems(js).problems, []); });
