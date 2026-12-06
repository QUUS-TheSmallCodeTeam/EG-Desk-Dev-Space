// Off-path pin: fixed Git blob comparison (fixed 40-char SHAs, no HEAD / branch names, EGUARD-safe).
// Compares BASE_COMMIT (9bccfb4f) vs pinned IMPL_COMMIT (075eeaea):
// the W10 SVG arrow namespace fix sits exclusively inside the default-off EGDESK_CANVAS_ANSWER_BRIEFING
// CSS block; every byte outside that block (and all JS/bridge/helper files) is byte-identical to BASE_COMMIT.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPinnedBlobs } from './egdesk-pinned-blobs.support.mjs';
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
      out: execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }),
    };
  } catch (err) {
    if (err?.code === 'EGUARD') return { ok: false, reason: 'git blocked by gate-d guard.mjs (EGUARD)' };
    throw err;
  }
}

function readPair(paths, t) {
  try {
    return readPinnedBlobs(REPO_ROOT, [BASE_COMMIT, IMPL_COMMIT], paths.map(rel => APP + rel));
  } catch (err) {
    if (err?.code !== 'EGUARD') throw err;
    t.skip('git blocked by gate-d guard.mjs (EGUARD)');
    return null;
  }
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

  const paths = [
    'overlay/JS/eg-desk-surface.uc.js',
    'overlay/resources/EGDeskBriefingFlow.sys.mjs',
    'helper/codex-bridge-server.mjs',
    'helper/egdesk-real-engine-check.mjs',
  ];
  const blobs = readPair(paths, t);
  if (!blobs) return;
  for (const untouched of paths) {
    assert.equal(blobs.get(IMPL_COMMIT + ':' + APP + untouched), blobs.get(BASE_COMMIT + ':' + APP + untouched), `${untouched} is byte-identical to BASE_COMMIT`);
  }
});

test('CSS outside W10 flag block is byte-identical to BASE_COMMIT and exact inverse restores BASE_COMMIT byte-for-byte', (t) => {
  const blobs = readPair([CSS_REL], t);
  if (!blobs) return;
  const baseCss = blobs.get(BASE_COMMIT + ':' + APP + CSS_REL);
  const implCss = blobs.get(IMPL_COMMIT + ':' + APP + CSS_REL);

  assert.equal(stripW10CssBlock(implCss), stripW10CssBlock(baseCss), 'CSS outside EGDESK_CANVAS_ANSWER_BRIEFING block matches BASE_COMMIT byte-for-byte');

  const fixedLine = ':root.egd-canvas-answer-briefing *|*.egd-briefing-ann-arrow {';
  const baseLine = ':root.egd-canvas-answer-briefing .egd-briefing-ann-arrow {';
  assert.equal(implCss.split(fixedLine).length - 1, 1, 'fixed SVG selector appears exactly once');
  assert.equal(implCss.replace(fixedLine, () => baseLine), baseCss, 'reverting single selector line restores BASE_COMMIT byte-for-byte');
});
