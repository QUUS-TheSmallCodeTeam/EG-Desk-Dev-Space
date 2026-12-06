// Non-test helper for checking V9 JS section hook visibility (O(L) line-indexed scan).
// Re-exported by scripts/egdesk-v9-hook-scope.test.mjs for compatibility.

const TOP_LEVEL_FN_RE = /^  (?:async )?function ([A-Za-z0-9_$]+)\(/;
const SECTION_BEGIN_RE = /EGD-DESIGN-V9-([A-Z0-9]+)-JS-BEGIN/;
const DECLARED_FN_RE = /^\s*(?:async )?function ([A-Za-z0-9_$]+)\(/;
const HOOK_RE = /typeof ([A-Za-z0-9_$]+) === 'function'/g;

// Top-level function ranges (2-space indentation), one-liners and `  } // note` endings included.
function topLevelFunctions(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = TOP_LEVEL_FN_RE.exec(lines[i]);
    if (!m) continue;
    const opens = (lines[i].match(/\{/g) || []).length;
    const closes = (lines[i].match(/\}/g) || []).length;
    let end = i;
    if (!(opens > 0 && opens === closes)) {
      end = -1;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^  \}/.test(lines[j])) { end = j; break; }
      }
      if (end < 0) end = lines.length - 1;
    }
    out.push({ name: m[1], start: i, end });
    i = end;
  }
  return out;
}

function findEnclosing(fns, lineIdx) {
  let lo = 0;
  let hi = fns.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const f = fns[mid];
    if (lineIdx < f.start) hi = mid - 1;
    else if (lineIdx > f.end) lo = mid + 1;
    else return f;
  }
  return null;
}

function buildHookLineIndex(lines) {
  const index = new Map();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes('typeof ')) continue;
    HOOK_RE.lastIndex = 0;
    let m;
    while ((m = HOOK_RE.exec(line)) !== null) {
      const name = m[1];
      let list = index.get(name);
      if (!list) {
        list = [];
        index.set(name, list);
      }
      if (list[list.length - 1] !== i) list.push(i);
    }
  }
  return index;
}

export function scopeProblems(source) {
  const lines = source.split('\n');
  const fns = topLevelFunctions(lines);
  const problems = [];
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const b = SECTION_BEGIN_RE.exec(lines[i]);
    if (!b) continue;
    let e = -1;
    const endMarker = `EGD-DESIGN-V9-${b[1]}-JS-END`;
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].includes(endMarker)) { e = j; break; }
    }
    if (e < 0) { problems.push(`${b[1]}: no END`); continue; }
    sections.push({ name: b[1], start: i, end: e });
  }

  let hookIndex = null;
  for (const s of sections) {
    const home = findEnclosing(fns, s.start); // null: the section is at top level
    if (!home) continue;
    const declared = new Set();
    for (let i = s.start; i <= s.end; i++) {
      const m = DECLARED_FN_RE.exec(lines[i]);
      if (m) declared.add(m[1]);
    }
    if (declared.size === 0) continue;
    if (hookIndex === null) hookIndex = buildHookLineIndex(lines);
    for (const fn of declared) {
      const hitLines = hookIndex.get(fn);
      if (!hitLines) continue;
      for (let k = 0; k < hitLines.length; k++) {
        const i = hitLines[k];
        if (i >= s.start && i <= s.end) continue;
        const where = findEnclosing(fns, i);
        if (where?.name !== home.name) {
          problems.push(`${s.name}: hook ${fn} at line ${i + 1} is in ${where?.name || 'no top-level function'}, section is inside ${home.name}`);
        }
      }
    }
  }
  return { problems, sectionCount: sections.length };
}
