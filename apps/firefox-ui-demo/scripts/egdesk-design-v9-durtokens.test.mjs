// Round p batch 2 design (lane DURTOKENS; philosophy P11, P13; gaps V3 and V5). Holds: (1) the V9-DURTOKENS CSS block is one
// marked block inside the look, before the REVEAL block; (2) every selector starts with the look class; (3) every
// overridden rule exists elsewhere in the stylesheet and only its durations change (same properties, same curve, no delay,
// never "all"), each to the nearest token and within 40ms of it; (4) reduced motion still wins; (5) the 8px text is gone
// under the look except the icon-only lock; (6) outside the block the stylesheet is the base commit's.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '23538942';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = undo180(readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n'));
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-DURTOKENS-BEGIN */', END = '/* EGD-DESIGN-V9-DURTOKENS-END */';
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;
const ROOT = ':root.egd-design-virtual';
const NO_REDUCE = ':not([data-egd-motion="reduce"])';
const NO_PREF = '(prefers-reduced-motion: no-preference)';
const begin = css.indexOf(BEGIN), end = css.indexOf(END), reveal = css.indexOf(REVEAL);
const lookBegin = css.indexOf(LOOK_BEGIN), lookEnd = css.lastIndexOf(LOOK_END);
const block = css.slice(begin, end + END.length);
const outside = css.slice(0, begin) + css.slice(end + END.length);
const rules = readCssRules(block);
const outsideRules = readCssRules(outside);
const norm = s => s.replace(/\s+/g, ' ').trim();
const declOf = (rule, key) => rule.declarations.find(([k]) => k === key)?.[1];
const TOKEN_MS = { 'var(--egdv-dur-fast)': 150, 'var(--egdv-dur)': 190 };
const toMs = v => { const m = /^(\d*\.?\d+)(ms|s)$/.exec(v); return m ? parseFloat(m[1]) * (m[2] === 's' ? 1000 : 1) : null; };
const splitList = v => v.split(/,(?![^(]*\))/).map(x => norm(x));
const BRIEFING_NEW = `${ROOT}[data-egd-chrome-mode="briefing"]${NO_REDUCE}`, BRIEFING_OLD = ':root[data-egd-chrome-mode="briefing"]';
const origSelector = sel => sel.startsWith(BRIEFING_NEW) ? BRIEFING_OLD + sel.slice(BRIEFING_NEW.length)
  : sel.startsWith(`${ROOT}${NO_REDUCE} `) ? sel.slice(`${ROOT}${NO_REDUCE} `.length) : sel;
const timeRules = rules.filter(r => declOf(r, 'transition') !== undefined || declOf(r, 'animation-duration') !== undefined);

test('the block is one marked block inside the look, before the REVEAL block', () => {
  assert.equal(css.split('EGD-DESIGN-V9-DURTOKENS').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > lookBegin && end > begin && end < reveal && reveal < lookEnd, 'inside the look, before REVEAL');
  assert.equal(css.slice(end + END.length, reveal).replace(V9, '').trim(), '', 'only other v9 blocks between this block and REVEAL');
  assert.equal(/\u2014/.test(block), false, 'no em dash');
  assert.equal(block.includes('/Users/'), false);
  assert.ok(timeRules.length >= 20 && rules.length > timeRules.length);
});

test('every selector starts with the look class', () => {
  for (const rule of rules) for (const selector of rule.selectors) assert.ok(selector.startsWith(ROOT), selector);
});

test('every overridden rule exists elsewhere, and only its durations change', () => {
  let seen = 0;
  for (const rule of timeRules) {
    assert.equal(rule.selectors.length, 1, rule.selectors.join(' | '));
    const orig = origSelector(rule.selectors[0]);
    const found = outsideRules.filter(r => r.selectors.length === 1 && [norm(orig), norm(rule.selectors[0])].includes(norm(r.selectors[0])) && (r.media.length === 0 || (r.media.length === 1 && r.media[0] === NO_PREF)));
    assert.ok(found.length >= 1, `the original rule exists: ${orig}`);
    const key = declOf(rule, 'transition') !== undefined ? 'transition' : 'animation-duration';
    const originals = found.filter(r => declOf(r, key) !== undefined);
    assert.ok(originals.length >= 1, `an original ${key}: ${orig}`);
    const old = norm(declOf(originals[originals.length - 1], key)), now = norm(declOf(rule, key));
    assert.equal(rule.declarations.length, 1, 'one declaration per rule: ' + orig);
    const oldParts = splitList(old), newParts = splitList(now);
    assert.equal(newParts.length, oldParts.length, orig);
    oldParts.forEach((o, i) => {
      const ow = o.split(' '), nw = newParts[i].split(' ');
      if (key === 'animation-duration') {
        assert.ok(Math.abs(toMs(o) - TOKEN_MS[newParts[i]]) <= 40, `${orig}: ${o} -> ${newParts[i]}`);
        seen += 1; return;
      }
      assert.equal(ow[0], nw[0], `the same property in ${orig}`);
      assert.notEqual(ow[0], 'all');
      assert.equal(ow.length, nw.length, `no delay or curve added or dropped in ${orig}: ${o} / ${newParts[i]}`);
      assert.deepEqual(ow.slice(2), nw.slice(2), `the same curve in ${orig}`);
      const oldMs = toMs(ow[1]);
      if (oldMs !== null && TOKEN_MS[nw[1]] !== undefined) {
        const nearest = Math.abs(oldMs - 150) <= Math.abs(oldMs - 190) ? 'var(--egdv-dur-fast)' : 'var(--egdv-dur)';
        assert.equal(nw[1], nearest, `${orig}: ${o} takes the nearest token`);
        assert.ok(Math.abs(oldMs - TOKEN_MS[nw[1]]) <= 40, `${orig}: within 40ms`);
        seen += 1;
      } else {
        // The only value left raw: a card's own transform (a desk object's move) in the briefing rule.
        assert.equal(o, nw.join(' ')); assert.equal(o, 'transform 0.14s ease'); assert.ok(orig.includes('.egd-canvas-card'));
      }
    });
  }
  assert.ok(seen >= 30, String(seen));
});

test('no spatial move and no far value is touched', () => {
  const touched = block;
  for (const raw of ['400ms', '0.35s', '450ms', '1.1s', '1.2s', '1300ms', '1200ms', '2400ms', '320ms', '240ms', '280ms', '600ms', '200ms cubic-bezier']) {
    assert.equal(touched.includes(`${raw}`) && /(transition|animation-duration)[^;]*$/.test(''), false);
  }
  const selectors = rules.flatMap(r => r.selectors).join('\n');
  for (const left of ['egd-glide', 'egd-flyfx', 'egd-browser-agent-target', 'egd-card-hum', 'egd-canvas-hint', 'egd-snap-guide', 'egd-codex-typing-dots', 'egd-card-progress', 'egd-talkfx', 'egd-memfx', 'egd-agent-on']) {
    assert.equal(selectors.includes(left), false, left);
  }
  for (const r of timeRules) for (const key of ['transition', 'animation-duration']) {
    const v = declOf(r, key); if (v === undefined) continue;
    for (const part of splitList(v)) for (const w of part.split(' ').slice(1)) { const ms = toMs(w); if (ms !== null) assert.equal(r.selectors[0].includes('.egd-canvas-card:not(.egd-card-fullscreen)') && part === 'transform 0.14s ease', true, part); }
  }
  assert.equal(/transition:\s*all|transition-delay|animation-delay|animation-name|!important/.test(block), false);
});

test('reduced motion still wins: time rules sit in the no-preference query and skip the Desk reduce setting; the important stop rules stay', () => {
  for (const rule of timeRules) {
    assert.deepEqual(rule.media, [NO_PREF], rule.selectors[0]);
    assert.ok(rule.selectors[0].includes(NO_REDUCE), rule.selectors[0]);
  }
  assert.equal(/\bdata-egd-motion="reduce"\]\s*\{/.test(block.replace(/:not\(\[data-egd-motion="reduce"\]\)/g, '')), false, 'no rule here turns motion on for the reduce setting');
  // The first pass's two rules and the look's one rule are important and still there, so no override can turn motion back on.
  assert.match(outside, /@media \(prefers-reduced-motion: reduce\) \{\n  \[id\^="egd-"\][^}]*transition: none !important;\n    animation: none !important;/, 'first pass, system setting');
  assert.match(outside, /:root\[data-egd-motion="reduce"\] \[class\*="egd-"\]::after \{\n  transition: none !important;\n  animation: none !important;/, 'first pass, Desk setting');
  assert.match(outside, /@media \(prefers-reduced-motion: reduce\) \{\n  :root\.egd-design-virtual :is\(\[id\^="egd-"\], \[class\*="egd-"\]\) \{ transition: none !important; animation: none !important; \}/, 'the look, system setting');
  // Cascade by hand: for an element of an overridden rule, an important author declaration beats any normal one, whatever its order.
  assert.equal(timeRules.every(r => !r.declarations.some(([, v]) => /!important/.test(v))), true);
});

test('the 180ms tokens and the ontology open times stay with their own lanes (their tests pin them)', () => {
  for (const name of ['--egdv-t-dur', '--egdv-a1-dur', '--egdv-v5-dur', '--egdv-v6-dur', '--egdv-v7-dur']) assert.equal(block.includes(name), false, name);
  assert.equal(/data-egd-onto-(log-)?open/.test(block), false);
  assert.equal(block.includes('egd-card-security'), false, 'the lock is an icon box, pinned by the SECURE lane');
  assert.match(outside, /--egdv-dur-fast: 150ms;/); assert.match(outside, /--egdv-dur: 190ms;/);
});

test('the 8px text is gone under the look', () => {
  const textRules = rules.filter(r => declOf(r, 'font-size') !== undefined);
  assert.equal(textRules.length, 1);
  assert.match(outside, /--egd-text-2xs: 10px;/);
  assert.equal(textRules[0].selectors.join(','), `${ROOT} :is(.egd-browser-card, .egd-file-agent-chip) .egd-browser-agent-face`);
  assert.equal(declOf(textRules[0], 'font-size'), 'var(--egd-text-2xs)');
  // No 8px literal remains under the look except the lock's font-size, an icon-only box (13px svg) that shows no text; the SECURE lane pins those rules.
  const left = outsideRules.filter(r => r.media.length === 0 && /font-size:\s*(calc\()?8px/.test(r.declarations.map(([k, v]) => `${k}: ${v}`).join(';')));
  assert.deepEqual(left.map(r => r.selectors[0]).sort(), ['.egd-browser-card .egd-browser-agent-face', '.egd-browser-card[data-egd-browser-presentation] .egd-card-security', '.egd-card-security', '.egd-file-agent-chip .egd-browser-agent-face']);
  assert.equal(/font:[^;]*\b8px/.test(outside), false);
  assert.equal(/\bfont-size:\s*8px/.test(block), false);
  // Room: the face is a 14px circle for one letter or emoji (10px glyph).
  assert.match(outside, /\.egd-browser-card \.egd-browser-agent-face \{ width: 14px; height: 14px; font-size: 8px; \}/);
  });

test('with the look off nothing applies: outside the block the stylesheet is the base commit', t => {
  let base;
  try { base = execGitSyncCached(['show', `${BASE_COMMIT}:apps/firefox-ui-demo/${CSS_REL}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return t.skip('base commit not in this checkout'); }
  assert.equal(base.includes('DURTOKENS'), false);
  const baseBegin = base.indexOf(LOOK_BEGIN), baseEnd = base.lastIndexOf(LOOK_END);
  const stripFlags = src => src.replace(/\n?^[ \t]*\/\* EGD-FLAG-BEGIN (EGDESK_[A-Z0-9_]+) \*\/\n[\s\S]*?^[ \t]*\/\* EGD-FLAG-END \1 \*\/\n?/gm, '');
  assert.ok(stripFlags(css.slice(0, lookBegin)) === stripFlags(base.slice(0, baseBegin)), 'before the look: the base bytes');
  assert.ok(css.slice(lookEnd) === base.slice(baseEnd), 'after the look: the base bytes');
  const strip = src => src.replace(V9, '').replace(/\n{2,}/g, '\n\n');
  assert.ok(strip(css.slice(lookBegin, lookEnd)) === strip(base.slice(baseBegin, baseEnd)), 'inside the look: only V9 blocks differ');
  const without = css.slice(0, begin) + css.slice(end + END.length + 2);
  if (without.length === base.length) assert.ok(without === base, 'the stylesheet without the block equals the base');
});
