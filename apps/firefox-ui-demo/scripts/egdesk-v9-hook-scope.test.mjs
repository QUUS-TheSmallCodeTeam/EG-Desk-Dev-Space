import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitShowCached, resolveGitRepoRoot } from './egdesk-git-show-cache.support.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REL = 'overlay/JS/eg-desk-surface.uc.js';
const BASE = '106f1e84';

// Top-level function ranges (2-space indentation), one-liners and `  } // note` endings included.
function topLevelFunctions(lines) {
  const out = [];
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
    out.push({ name: m[1], start: i, end });
    i = end;
  }
  return out;
}

export function scopeProblems(source) {
  const lines = source.split('\n');
  const fns = topLevelFunctions(lines);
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
    const home = enclosing(s.start); // null: the section is at top level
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

test('the guard flags LONGWAIT and BROWSERWAIT on the base commit where they sat inside mountCodexHUD', (t) => {
  let base;
  try {
    const top = resolveGitRepoRoot(root);
    if (!top) throw new Error('git repo root not found');
    base = gitShowCached(BASE, path.relative(top, path.join(root, REL)), { cwd: root, repoRoot: top, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { t.skip('base commit not in this checkout'); return; }
  const { problems } = scopeProblems(base);
  assert.ok(problems.some(p => p.startsWith('LONGWAIT:')), problems.join('\n'));
  assert.ok(problems.some(p => p.startsWith('BROWSERWAIT:')), problems.join('\n'));
  assert.ok(!problems.some(p => /^(SHOWNOTTELL|SHOWBYTALK):/.test(p)), 'one-liners and "  } // note" endings are handled');
});
