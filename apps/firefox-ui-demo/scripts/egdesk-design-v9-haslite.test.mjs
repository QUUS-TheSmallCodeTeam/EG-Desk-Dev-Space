// Round p batch 2 (lane HASPERF): audit of every :has( selector in the surface CSS (docs/design/EGDESK_HAS_AUDIT.md).
// Holds: (1) the audit doc exists and its counts match a grep of the CSS at the audited commit;
// (2) if a HASLITE block exists it sits inside the look, before REVEAL, root class on every selector, and each replacement
//     class or attribute is set by existing JS; this lane found no HIGH rule with an existing carrier, so the block is absent and the CSS
//     outside the doc is unchanged; (3) static off-identity against the base commit.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '23538942';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js', DOC_REL = 'docs/design/EGDESK_HAS_AUDIT.md';
const read = rel => undo180(readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n'));
const git = rel => {
  try { return execGitSyncCached(['show', `${BASE_COMMIT}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const BEGIN = '/* EGD-DESIGN-V9-HASLITE-BEGIN */', END = '/* EGD-DESIGN-V9-HASLITE-END */', REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const doc = read(DOC_REL);
const num = label => Number(new RegExp(`^- ${label}: (\\d+)$`, 'm').exec(doc)?.[1]);
const rowsOf = text => text.split('\n').filter(l => l.includes(':has('));

test('audit doc exists, has no em dash, and its counts match the grep of the audited CSS', t => {
  const base = git(CSS_REL);
  if (base === null) return t.skip('base commit absent in this checkout');
  assert.doesNotMatch(doc, /\u2014/);
  assert.doesNotMatch(doc, /\/Users\//);
  const lines = base.split('\n');
  const rows = rowsOf(base);
  assert.equal(num('전체 줄'), rows.length);
  const lookStart = lines.findIndex(l => l.includes(LOOK_BEGIN)), lookEnd = lines.findIndex(l => l.includes(LOOK_END));
  const virt = lines.filter((l, i) => l.includes(':has(') && (l.includes('egd-design-virtual') || (i > lookStart && i < lookEnd))).length;
  assert.equal(num('정본 룩\\(:root.egd-design-virtual\\)에 적용되는 줄'), virt);
  const table = doc.split('\n').filter(l => /^\| \d+ \|/.test(l));
  assert.equal(table.length, rows.length);
  const by = k => table.filter(l => l.split('|')[3].trim() === k).length;
  assert.equal(num('HIGH'), by('HIGH'));
  assert.equal(num('MEDIUM'), by('MEDIUM'));
  assert.equal(num('LOW'), by('LOW'));
  assert.equal(by('HIGH') + by('MEDIUM') + by('LOW'), rows.length);
  // every table row names the exact CSS line it lists
  for (const l of table) {
    const cells = l.split('|'); const n = Number(cells[1]);
    assert.ok(lines[n - 1].includes(':has('), `line ${n}`);
  }
});

test('HASLITE block: absent, or inside the look before REVEAL with root-class selectors and existing carriers', () => {
  const css = read(CSS_REL), js = read(JS_REL);
  if (!css.includes(BEGIN)) {
    assert.ok(!css.includes(END));
    return;
  }
  const b = css.indexOf(BEGIN), e = css.indexOf(END), r = css.indexOf(REVEAL);
  assert.ok(b > css.indexOf(LOOK_BEGIN) && e > b && e < r && r < css.indexOf(LOOK_END), 'inside the look, before REVEAL');
  const body = css.slice(b, e).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const sel of body.split('{').slice(0, -1).map(s => s.split('}').pop().trim()).filter(Boolean).flatMap(s => s.split(','))) {
    assert.match(sel.trim(), /^(?:@media[^{]*\{\s*)?:root\.egd-design-virtual/, sel);
  }
  assert.doesNotMatch(body, /:has\(/);
  for (const cls of new Set([...body.matchAll(/\.(egd-[\w-]+)/g)].map(m => m[1]))) assert.ok(js.includes(cls) || css.includes(cls), cls);
});

test('the audited HIGH rules stay as they were: no carrier exists, so none was rewritten', t => {
  const base = git(CSS_REL);
  if (base === null) return t.skip('base commit absent in this checkout');
  const css = read(CSS_REL);
  for (const sel of [':root.egd-design-virtual:has(.egd-canvas-card:hover) .egd-edge-dot', '.egd-chat-card:has([aria-haspopup][aria-expanded="true"]):not(:hover) .egd-context-suggest[data-collapsed="true"]']) assert.ok(css.includes(sel), sel);
});

test('static off-identity: outside the HASLITE block the CSS equals the base', t => {
  const base = git(CSS_REL);
  if (base === null) return t.skip('base commit absent in this checkout');
  const css = read(CSS_REL);
  const cut = text => text.includes(BEGIN) ? text.slice(0, text.indexOf(BEGIN)) + text.slice(text.indexOf(END) + END.length) : text;
  // other lanes insert blocks before REVEAL; compare the part before the look's tail blocks and the base-only region
  const stripFlags = src => src.replace(/\n?^[ \t]*\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^[ \t]*\/\* EGD-FLAG-END \1 \*\/\n?/gm, '');
  const head = text => stripFlags(text.slice(0, text.indexOf('/* EGD-DESIGN-V9-RCPTACTOR-BEGIN */')));
  assert.equal(head(cut(css)), head(base));
});
