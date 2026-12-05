// Off-path pin: git show based (fixed commits, no HEAD / branch names). With EGDESK_CANVAS_ANSWER_BRIEFING off the implementation
// commit differs from the base only by added lines that are unreachable: one flag-gated call, helpers without DOM, and a ChatState
// merge that re-adds nothing when no live-read receipt exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const IMPL_COMMIT = '6b8c51f7083061c559ad2eba3cf0b6939cea9cf0';
const APP = 'apps/firefox-ui-demo/';
const show = (commit, rel) => execFileSync('git', ['show', `${commit}:${APP}${rel}`], { maxBuffer: 1 << 28 }).toString().split(/\r?\n/);
const FILES = ['overlay/JS/eg-desk-surface.uc.js', 'overlay/resources/EGDeskChatState.sys.mjs', 'overlay/resources/EGDeskBriefingFlow.sys.mjs'];
function added(rel) {
  const base = show(BASE_COMMIT, rel), cur = show(IMPL_COMMIT, rel); let i = 0; const out = [];
  for (const line of cur) { if (i < base.length && line === base[i]) i++; else out.push(line); }
  return { kept: i === base.length, out };
}
test('implementation commit touches only the three overlay files and the new tests', () => {
  const names = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, IMPL_COMMIT]).toString().trim().split('\n').sort();
  assert.deepEqual(names, [...FILES.map(f => APP + f), APP + 'scripts/egdesk-' + 'w10-live-read-receipt.test.mjs'].sort());
});
test('every base line survives in order in all three files (pure additions)', () => {
  for (const rel of FILES) assert.equal(added(rel).kept, true, rel);
});
test('surface: single call, gated by the W10 capability only, helpers touch no DOM or timers', () => {
  const { out } = added(FILES[0]);
  const calls = out.filter(l => /recordLiveReadReceipt\(request/.test(l) && !/function recordLiveReadReceipt/.test(l));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /canvasAnswerBriefingCap === true\) recordLiveReadReceipt/);
  assert.doesNotMatch(calls[0], /designVirtualWatch/);
  assert.doesNotMatch(out.join('\n'), /\bdocument\b|\bwindow\b|querySelector|createElement|addEventListener|setTimeout|MutationObserver|designVirtualWatch/);
});
test('ChatState: additions only filter on live-read markers and re-add nothing when none exist', () => {
  const text = added(FILES[1]).out.join('\n');
  assert.match(text, /origin === 'live-read'/); assert.match(text, /if \(!list\.length\) continue;/);
});
