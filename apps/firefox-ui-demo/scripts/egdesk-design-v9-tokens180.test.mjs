// Round p batch 3 (lane TOKENS180; gap V3): one set of durations. The five private 180ms tokens now come from the shared
// token, and the ontology card open times use the fast token. Holds: (1) no 180ms/160ms/140ms literal duration remains in
// those blocks; (2) each private token resolves to --egdv-dur and does not leak outside its own block; (3) the ontology
// attribute rules appear once and use --egdv-dur-fast; (4) reduced-motion rules still exist and win by !important;
// (5) outside the edited blocks the stylesheet equals the base commit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'd22e5323';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n');
const BLOCKS = {
  T: ['/* EGD-DESIGN-V3-T-BEGIN', '/* EGD-DESIGN-V3-T-END */', '--egdv-t-dur'],
  A1: ['/* EGD-DESIGN-V3-A1-BEGIN', '/* EGD-DESIGN-V3-A1-END */', '--egdv-a1-dur'],
  V5: ['/* EGD-DESIGN-V5-BEGIN', '/* EGD-DESIGN-V5-END */', '--egdv-v5-dur'],
  V6: ['/* EGD-DESIGN-V6-BEGIN', '/* EGD-DESIGN-V6-END */', '--egdv-v6-dur'],
  V7: ['/* EGD-DESIGN-V7-BEGIN', '/* EGD-DESIGN-V7-END */', '--egdv-v7-dur'],
  ONTOCARD: ['/* EGD-DESIGN-V9-ONTOCARD-BEGIN */', '/* EGD-DESIGN-V9-ONTOCARD-END */', null],
};
const span = (text, [b, e]) => { const s = text.indexOf(b), f = text.indexOf(e); return s < 0 || f < s ? null : [s, f + e.length]; };
const strip = (text) => {
  const spans = Object.values(BLOCKS).map(def => span(text, def)).filter(Boolean).sort((a, b) => b[0] - a[0]);
  let out = text; for (const [s, f] of spans) out = out.slice(0, s) + out.slice(f); return out;
};
const body = (name) => { const [s, f] = span(css, BLOCKS[name]); return css.slice(s, f); };
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');

test('every edited block exists and has no 180ms, 160ms or 140ms literal duration', () => {
  for (const name of Object.keys(BLOCKS)) {
    assert.ok(span(css, BLOCKS[name]), name);
    assert.doesNotMatch(stripComments(body(name)), /(?:^|[^\d.])(?:180|160|140)ms\b/, name);
  }
});

test('each private token is the shared token and stays inside its own block', () => {
  assert.match(css, /--egdv-dur: 190ms;/);
  assert.match(css, /--egdv-dur-fast: 150ms;/);
  for (const name of ['T', 'A1', 'V5', 'V6', 'V7']) {
    const token = BLOCKS[name][2];
    assert.ok(body(name).includes(`${token}: var(--egdv-dur);`), `${token} from the shared token`);
    assert.equal(strip(css).includes(token), false, `${token} does not leak`);
  }
});

test('the ontology card open times use the fast token and the attribute appears once', () => {
  assert.equal(css.split('data-egd-onto-open').length - 1 >= 1, true);
  const hits = css.split('\n').filter(l => l.includes('[data-egd-onto-open]') && l.includes('animation-duration'));
  assert.equal(hits.length, 1);
  assert.match(hits[0], /animation-duration: var\(--egdv-dur-fast\);/);
  const log = css.split('\n').filter(l => l.includes('[data-egd-onto-log-open]') && l.includes('animation-duration'));
  assert.equal(log.length, 1);
  assert.match(log[0], /animation-duration: var\(--egdv-dur-fast\);/);
  assert.match(body('ONTOCARD'), /:root\.egd-design-virtual:not\(\[data-egd-motion="reduce"\]\) \.egd-ontology-card/);
});

test('reduced motion still exists and wins by !important', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/);
  assert.match(css, /:root\.egd-design-virtual\[data-egd-motion="reduce"\][^{]*\{[^}]*(?:transition|animation): none !important/);
  for (const name of ['T', 'A1', 'V5', 'V6', 'V7', 'ONTOCARD']) assert.doesNotMatch(stripComments(body(name)), /transition: all|animation-delay|transition-delay/, name);
});

test('outside the edited blocks the stylesheet equals the base commit', (t) => {
  let base;
  try { base = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/${CSS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { t.skip('base commit not in this checkout'); return; }
  // After the merge the working tree also carries other lanes: this lane's own commit is compared with the base (git show, never the working tree).
  let lane;
  try { lane = execGitSyncCached(['show', `07257fdc:apps/firefox-ui-demo/${CSS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { t.skip('lane commit not in this checkout'); return; }
  assert.equal(strip(lane), strip(base));
});
