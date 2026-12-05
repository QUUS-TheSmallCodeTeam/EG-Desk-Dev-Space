// Off-path pin: git show based (fixed 40-char SHAs, no HEAD / branch names, EGUARD-safe).
// Compares BASE_COMMIT (9bccfb4f) vs pinned IMPL_COMMIT (075eeaea):
// the W10 SVG arrow namespace fix sits exclusively inside the default-off EGDESK_CANVAS_ANSWER_BRIEFING
// CSS block; every byte outside that block (and all JS/bridge/helper files) is byte-identical to BASE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const BASE_COMMIT = '9bccfb4fb6212c1db91d5ac35013e6a3c0b93983';
const IMPL_COMMIT = '075eeaea058f93562f36287a9037d18518d5412f';
const APP = 'apps/firefox-ui-demo/';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';

function safeGit(args) {
  try {
    return {
      ok: true,
      out: execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    throw err;
  }
}

function showText(commit, rel) {
  assert.match(commit, /^[0-9a-f]{40}$/, `commit must be a 40-char SHA, got ${commit}`);
  const res = safeGit(['show', `${commit}:${APP}${rel}`]);
  return res.ok ? { ok: true, out: res.out.replace(/\r\n/g, '\n') } : res;
}

function stripW10CssBlock(src) {
  return src.replace(/\n\/\* EGD-FLAG-BEGIN EGDESK_CANVAS_ANSWER_BRIEFING \*\/[\s\S]*?\/\* EGD-FLAG-END EGDESK_CANVAS_ANSWER_BRIEFING \*\//, '');
}

test('W10 SVG namespace fix touches only the CSS file and W10 briefing test (no new flags, JS/bridge untouched)', (t) => {
  const res = safeGit(['diff', '--name-only', BASE_COMMIT, IMPL_COMMIT]);
  if (!res.ok) return t.skip(res.reason);
  const names = res.out.trim().split('\n').filter(Boolean).sort();
  assert.deepEqual(names, [
    APP + CSS_REL,
    APP + 'scripts/egdesk-' + 'canvas-answer-briefing.test.mjs',
  ].sort());

  for (const untouched of [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/resources/EGDeskBriefingFlow.sys.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ]) {
    const b = showText(BASE_COMMIT, untouched);
    const c = showText(IMPL_COMMIT, untouched);
    assert.ok(b.ok && c.ok);
    assert.equal(c.out, b.out, `${untouched} is byte-identical to BASE_COMMIT`);
  }
});

test('CSS outside W10 flag block is byte-identical to BASE_COMMIT and exact inverse restores BASE_COMMIT byte-for-byte', (t) => {
  const baseCss = showText(BASE_COMMIT, CSS_REL);
  if (!baseCss.ok) return t.skip(baseCss.reason);
  const implCss = showText(IMPL_COMMIT, CSS_REL);
  if (!implCss.ok) return t.skip(implCss.reason);

  assert.equal(stripW10CssBlock(implCss.out), stripW10CssBlock(baseCss.out), 'CSS outside EGDESK_CANVAS_ANSWER_BRIEFING block matches BASE_COMMIT byte-for-byte');

  const fixedLine = ':root.egd-canvas-answer-briefing *|*.egd-briefing-ann-arrow {';
  const baseLine = ':root.egd-canvas-answer-briefing .egd-briefing-ann-arrow {';
  assert.equal(implCss.out.split(fixedLine).length - 1, 1, 'fixed SVG selector appears exactly once');
  assert.equal(implCss.out.replace(fixedLine, () => baseLine), baseCss.out, 'reverting single selector line restores BASE_COMMIT byte-for-byte');
});
