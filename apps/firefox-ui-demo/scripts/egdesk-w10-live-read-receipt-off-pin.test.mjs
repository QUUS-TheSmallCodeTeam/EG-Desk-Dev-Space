// Off-path pin: git show based (fixed commits, no HEAD / branch names). With EGDESK_CANVAS_ANSWER_BRIEFING off the implementation
// commit differs from the base only by added lines that are unreachable: one flag-gated call, helpers without DOM, and a ChatState
// merge that re-adds nothing when no live-read receipt exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE_COMMIT = 'c4c5e2ab5ebc5e821f32bfed91caf5ea8ac9df43';
const IMPL_COMMIT = '6b8c51f7083061c559ad2eba3cf0b6939cea9cf0';
const APP = 'apps/firefox-ui-demo/';
function safeGit(args) {
  try {
    return {
      ok: true,
      out: execGitSyncCached(args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    throw err;
  }
}
const show = (commit, rel) => {
  const res = safeGit(['show', `${commit}:${APP}${rel}`]);
  return res.ok ? { ok: true, lines: res.out.split(/\r?\n/) } : res;
};
const FILES = ['overlay/JS/eg-desk-surface.uc.js', 'overlay/resources/EGDeskChatState.sys.mjs', 'overlay/resources/EGDeskBriefingFlow.sys.mjs'];
function added(rel) {
  const b = show(BASE_COMMIT, rel); if (!b.ok) return b;
  const c = show(IMPL_COMMIT, rel); if (!c.ok) return c;
  const base = b.lines, cur = c.lines; let i = 0; const out = [];
  for (const line of cur) { if (i < base.length && line === base[i]) i++; else out.push(line); }
  return { ok: true, kept: i === base.length, out };
}
test('implementation commit touches only the three overlay files and the new tests', (t) => {
  const res = safeGit(['diff', '--name-only', BASE_COMMIT, IMPL_COMMIT]);
  if (!res.ok) return t.skip(res.reason);
  const names = res.out.trim().split('\n').sort();
  assert.deepEqual(names, [...FILES.map(f => APP + f), APP + 'scripts/egdesk-' + 'w10-live-read-receipt.test.mjs'].sort());
});
test('every base line survives in order in all three files (pure additions)', (t) => {
  for (const rel of FILES) {
    const r = added(rel);
    if (!r.ok) return t.skip(r.reason);
    assert.equal(r.kept, true, rel);
  }
});
test('surface: single call, gated by the W10 capability only, helpers touch no DOM or timers', (t) => {
  const r = added(FILES[0]);
  if (!r.ok) return t.skip(r.reason);
  const { out } = r;
  const calls = out.filter(l => /recordLiveReadReceipt\(request/.test(l) && !/function recordLiveReadReceipt/.test(l));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /canvasAnswerBriefingCap === true\) recordLiveReadReceipt/);
  assert.doesNotMatch(calls[0], /designVirtualWatch/);
  assert.doesNotMatch(out.join('\n'), /\bdocument\b|\bwindow\b|querySelector|createElement|addEventListener|setTimeout|MutationObserver|designVirtualWatch/);
});
test('ChatState: additions only filter on live-read markers and re-add nothing when none exist', (t) => {
  const r = added(FILES[1]);
  if (!r.ok) return t.skip(r.reason);
  const text = r.out.join('\n');
  assert.match(text, /origin === 'live-read'/); assert.match(text, /if \(!list\.length\) continue;/);
});
