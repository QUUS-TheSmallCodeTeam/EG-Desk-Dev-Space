import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';
import { scopeProblems } from './egdesk-v9-hook-scope.support.mjs';

export { scopeProblems };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = 'overlay/JS/eg-desk-surface.uc.js';
const BASE = '106f1e84';

// Reference O(S * F * L) implementation used solely to prove zero false positives / false negatives.
function referenceScopeProblems(source) {
  const lines = source.split('\n');
  const fns = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^  (?:async )?function ([A-Za-z0-9_$]+)\(/.exec(lines[i]);
    if (!m) continue;
    const opens = (lines[i].match(/\{/g) || []).length, closes = (lines[i].match(/\}/g) || []).length;
    let end = i;
    if (!(opens > 0 && opens === closes)) {
      end = -1;
      for (let j = i + 1; j < lines.length; j++) if (/^  \}/.test(lines[j])) { end = j; break; }
      if (end < 0) end = lines.length - 1;
    }
    fns.push({ name: m[1], start: i, end });
    i = end;
  }
  const enclosing = (n) => fns.find(f => n >= f.start && n <= f.end) || null;
  const problems = [];
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const b = /EGD-DESIGN-V9-([A-Z0-9]+)-JS-BEGIN/.exec(lines[i]);
    if (!b) continue;
    let e = -1;
    for (let j = i + 1; j < lines.length; j++) if (lines[j].includes(`EGD-DESIGN-V9-${b[1]}-JS-END`)) { e = j; break; }
    if (e < 0) { problems.push(`${b[1]}: no END`); continue; }
    sections.push({ name: b[1], start: i, end: e });
  }
  for (const s of sections) {
    const declared = new Set();
    for (let i = s.start; i <= s.end; i++) {
      const m = /^\s*(?:async )?function ([A-Za-z0-9_$]+)\(/.exec(lines[i]);
      if (m) declared.add(m[1]);
    }
    const home = enclosing(s.start);
    for (const fn of declared) {
      const re = new RegExp(`typeof ${fn.replace(/\$/g, '\\$')} === 'function'`);
      for (let i = 0; i < lines.length; i++) {
        if (i >= s.start && i <= s.end) continue;
        if (!re.test(lines[i])) continue;
        const where = enclosing(i);
        if (home && where?.name !== home.name) {
          problems.push(`${s.name}: hook ${fn} at line ${i + 1} is in ${where?.name || 'no top-level function'}, section is inside ${home.name}`);
        }
      }
    }
  }
  return { problems, sectionCount: sections.length };
}

test('every V9 JS section is visible to its typeof hooks (top level, or the same top-level function)', () => {
  const { problems, sectionCount } = scopeProblems(fs.readFileSync(path.join(root, REL), 'utf8'));
  assert.ok(sectionCount > 5, 'sections were found');
  assert.deepEqual(problems, []);
});

test('O(L) line-indexed scopeProblems matches the original reference scan with zero false positives or false negatives', () => {
  const fixture = [
    '  function oneLiner() { return typeof nestedFn === \'function\' && typeof $dollarFn === \'function\'; }',
    '  async function hostA() {',
    '    // EGD-DESIGN-V9-NESTED1-JS-BEGIN',
    '    function nestedFn() {}',
    '    async function $dollarFn() {}',
    '    function nestedFn() {}',
    '    if (typeof nestedFn === \'function\') nestedFn(); // self hook inside section is ignored',
    '    // EGD-DESIGN-V9-NESTED1-JS-END',
    '    if (typeof nestedFn === \'function\') nestedFn(); // same enclosing fn: ok',
    '  } // note ending',
    '  function hostB() {',
    '    if (typeof nestedFn === \'function\' || typeof nestedFn === \'function\') {} // dup on same line counts once',
    '    if (typeof nestedFnExtra === \'function\') {} // prefix collision must not match nestedFn',
    '    if (typeof $dollarFn === \'function\') {} // cross-function flag',
    '    if (typeof topLevelFn === \'function\') {} // top-level section is visible everywhere',
    '  }',
    '  // top-level hook outside any function:',
    '  if (typeof nestedFn === \'function\') {}',
    '  // EGD-DESIGN-V9-TOP1-JS-BEGIN',
    '  function topLevelFn() {}',
    '  // EGD-DESIGN-V9-TOP1-JS-END',
    '  // EGD-DESIGN-V9-BROKEN1-JS-BEGIN',
    '  function orphanFn() {}',
  ].join('\n');

  const actual = scopeProblems(fixture);
  const expected = referenceScopeProblems(fixture);
  assert.deepEqual(actual, expected);
  assert.equal(actual.sectionCount, 2);
  assert.ok(actual.problems.includes('BROKEN1: no END'));
  assert.ok(actual.problems.some(p => p.includes('NESTED1: hook nestedFn at line 1 is in oneLiner, section is inside hostA')));
  assert.ok(actual.problems.some(p => p.includes('NESTED1: hook $dollarFn at line 1 is in oneLiner, section is inside hostA')));
  assert.ok(actual.problems.some(p => p.includes('NESTED1: hook nestedFn at line 12 is in hostB, section is inside hostA')));
  assert.ok(actual.problems.some(p => p.includes('NESTED1: hook $dollarFn at line 14 is in hostB, section is inside hostA')));
  assert.ok(actual.problems.some(p => p.includes('NESTED1: hook nestedFn at line 18 is in no top-level function, section is inside hostA')));
  assert.equal(actual.problems.length, 6);
});

test('the guard flags LONGWAIT and BROWSERWAIT on the base commit where they sat inside mountCodexHUD', (t) => {
  let base;
  try {
    const top = resolveGitRepoRoot(root);
    if (!top) throw new Error('git repo root not found');
    base = gitShowCached(BASE, path.relative(top, path.join(root, REL)), { cwd: root, repoRoot: top, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { t.skip('base commit not in this checkout'); return; }
  const actual = scopeProblems(base);
  const { problems } = actual;
  assert.ok(problems.some(p => p.startsWith('LONGWAIT:')), problems.join('\n'));
  assert.ok(problems.some(p => p.startsWith('BROWSERWAIT:')), problems.join('\n'));
  assert.ok(!problems.some(p => /^(SHOWNOTTELL|SHOWBYTALK):/.test(p)), 'one-liners and "  } // note" endings are handled');
  assert.deepEqual(actual, referenceScopeProblems(base), 'O(L) output must match reference scan 100% on real base commit 106f1e84');
});
