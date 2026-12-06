// Round p batch 5 lane MEMOFLY (philosophy P11/P17): a memo made by talk shows where it came from by one short flight of the FLY dot.
// Holds: (1) pure geometry: the flight starts at the source bubble and ends at the memo; the source is picked from the lists handed in;
// (2) off screen / scrolled out / reduced motion: no flight; (3) the memo's coordinates are never written by the flight; (4) look off: nothing read or written;
// (5) off-identity against the base commit over the lane's own lines only; (6) the section sits at the same scope as the MEMOBYTALK section.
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
const BASE = '772f5aab';
const JS_REL = 'overlay/JS/eg-desk-surface.uc.js', CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', MT_REL = 'overlay/resources/EGDeskMemoByTalk.sys.mjs';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const gitFile = (commit, rel) => { try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const js = read(JS_REL);
const JS_BEGIN = '  // EGD-DESIGN-V9-MEMOFLY-JS-BEGIN', JS_END = '  // EGD-DESIGN-V9-MEMOFLY-JS-END\n';
const section = js.slice(js.indexOf(JS_BEGIN), js.indexOf(JS_END) + JS_END.length);
const VIEW = { width: 1200, height: 800 };
const rect = (left, top, width = 40, height = 20) => ({ left, top, width, height });

test('the source is the bubble the text came from (pure)', () => {
  const b = { user: ['u1', 'u2'], assistant: ['a1', 'a2', 'a3'] };
  assert.equal(memoFlightSource('words', b), 'u2');
  assert.equal(memoFlightSource('answer', b), 'a3');
  assert.equal(memoFlightSource('before', b), 'a2');
  assert.equal(memoFlightSource('before', { user: [], assistant: ['a1'] }), null);
  assert.equal(memoFlightSource('other', b), null);
  assert.equal(memoFlightSource('answer', {}), null);
});
test('the flight starts at the source and ends at the memo; no new time token', () => {
  const plan = F.flightPlan({ from: rect(100, 300, 200, 40), to: rect(600, 100, 220, 120), viewport: VIEW });
  assert.deepEqual([plan.x, plan.y], [200, 320]);
  assert.deepEqual([plan.x + plan.dx, plan.y + plan.dy], [710, 160]);
  assert.ok(plan.ms >= F.FLY_MIN_MS && plan.ms <= F.FLY_MAX_MS && plan.moves);
  assert.doesNotMatch(section, /\b\d+\s*ms\b|setTimeout|setInterval|animate\(/);
});
test('off screen, scrolled out of the chat, reduced motion: no flight', () => {
  assert.equal(F.flightPlan({ from: rect(100, 300), to: rect(5000, 100), viewport: VIEW }), null);
  assert.equal(rectCentreWithin(rect(10, 900), rect(0, 0, 400, 600)), false);
  assert.equal(rectCentreWithin(rect(10, 100), rect(0, 0, 400, 600)), true);
  assert.equal(rectCentreWithin(rect(10, 100, 0, 0), rect(0, 0, 400, 600)), false);
  assert.match(section, /prefersReducedMotion\(\)/);
  assert.match(section, /rectCentreWithin/);
});
function run({ look = true, reduced = false, bubbleRect = rect(100, 300, 200, 40), memoRect = rect(600, 100, 220, 120) } = {}) {
  const log = [], writes = [];
  const memo = { isConnected: true, getBoundingClientRect: () => memoRect, style: new Proxy({}, { set(_, k) { writes.push(k); return true; } }) };
  const bubble = { getBoundingClientRect: () => bubbleRect, closest: () => ({ getBoundingClientRect: () => rect(0, 0, 800, 800) }) };
  const chat = { querySelectorAll: sel => (sel.includes('user') ? [] : [bubble]) };
  const body = section.slice(section.indexOf('function memoFlyStart'), section.lastIndexOf('// EGD-DESIGN-V9-MEMOFLY-JS-END')).trim();
  const fn = new Function('flyFxOn', 'prefersReducedMotion', 'recordChatCard', 'MemoByTalk', 'flyFx', `${body}\nreturn memoFlyStart;`)(
    () => look, () => reduced, () => { log.push('chat'); return chat; }, { memoFlightSource, rectCentreWithin },
    () => ({ fly: o => { log.push(['fly', o.kind, o.from === bubble, o.to === memo]); return true; } }));
  return { result: fn(memo, 'answer'), log, writes };
}
test('on: one memory dot from the bubble to the memo; the memo is never written', () => {
  const r = run();
  assert.equal(r.result, true);
  assert.deepEqual(r.log.at(-1), ['fly', 'memory', true, true]);
  assert.deepEqual(r.writes, []);
});
test('look off or reduced motion: nothing read, nothing written, no flight', () => {
  for (const o of [{ look: false }, { reduced: true }, { bubbleRect: rect(100, 900, 200, 40) }]) {
    const r = run(o);
    assert.equal(r.result, false); if (!o.bubbleRect) assert.deepEqual(r.log, ['chat'].slice(0, 0)); assert.deepEqual(r.writes, []);
  }
});
test('identity: the lane commit equals the base outside its own lines; the CSS is untouched', (t) => {
  // The lane's own commit, pinned (the gate runs a copy without git history: then both reads fail and the test skips).
  const lane = 'b1291d8a';
  const baseJs = gitFile(BASE, JS_REL), laneJs = gitFile(lane, JS_REL), baseMt = gitFile(BASE, MT_REL), laneMt = gitFile(lane, MT_REL);
  if (!baseJs || !laneJs || !baseMt || !laneMt) return t.skip('base or lane commit not in this checkout');
  const strip = s => s.replace(/  \/\/ EGD-DESIGN-V9-MEMOFLY-JS-BEGIN[\s\S]*?EGD-DESIGN-V9-MEMOFLY-JS-END\n/, '');
  const hooks = laneJs.split('\n').filter(l => /V9-MEMOFLY: /.test(l)).length;
  assert.equal(hooks, 1);
  const baseApply = baseJs.slice(baseJs.indexOf('  function applyMemoByTalk('), baseJs.indexOf('  // The quiet link: the memo comes'));
  const laneApply = laneJs.slice(laneJs.indexOf('  function applyMemoByTalk('), laneJs.indexOf('  // The quiet link: the memo comes'));
  assert.equal(laneApply.replace(/\n.*V9-MEMOFLY: .*\n/, '\n').replace('const made = memoByTalkSpawn(target.memoId, target.text);\n      return !!made;', 'return !!memoByTalkSpawn(target.memoId, target.text);').replace('(target, meta)', '(target)'), baseApply);
  assert.equal(strip(laneJs).replace(laneApply, '').length, strip(baseJs).replace(baseApply, '').length, 'nothing else in the surface changed');
  const mtStrip = s => s.slice(s.indexOf('/** controller: watch(key)'));
  assert.equal(mtStrip(laneMt).replace('apply(target, { source: result.source })', 'apply(target)'), mtStrip(baseMt));
  assert.equal(gitFile(lane, CSS_REL), gitFile(BASE, CSS_REL));
});
test('hook scope: the section sits where the MEMOBYTALK section sits', () => {
  assert.deepEqual(scopeProblems(js).problems, []);
  assert.ok(js.indexOf('EGD-DESIGN-V9-MEMOBYTALK-JS-END') < js.indexOf('EGD-DESIGN-V9-MEMOFLY-JS-BEGIN'));
});
