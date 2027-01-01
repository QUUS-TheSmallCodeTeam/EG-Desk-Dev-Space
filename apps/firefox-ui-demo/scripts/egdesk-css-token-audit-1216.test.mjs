// 임시 이름(승인 대기): scripts/egdesk-css-token-audit-1216.test.mjs (Lane css-token-var-audit-1216)
// Pure-Node deterministic regression & static/runtime audit for:
//   1) Zero undefined CSS custom properties without fallback in post-frozen CSS (L17857..EOF)
//   2) Zero Look-Off unsafe var(--egdv-*) without fallback in JS/MJS modules (incl. EGDeskVisualWidgets runtime)
//   3) Post-frozen CSS & JS-injected Look-Off CSS builders syntax hygiene (calc(), color-mix(), braces, semicolons, units, keyframes, cycles)
//   4) Runtime chained token resolution across Light, Dark, High-Contrast, and Forced-Colors
//   5) Negative / mutation controls proving every invariant catches reintroduced defects
// A cycle counts only between declarations that can apply to one element together: the width, theme and
// attribute each rule asks for are read, and so is which value wins. A name used only by the reader's saved
// HTML is looked up in that page itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capabilityWorkspace, planCapabilityChange } from '../helper/egdesk-ontology-capabilities.mjs';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { renderWikiConversationSnapshot, renderWikiReaderDemo } from './egdesk-ontology-reader-export.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const OVERLAY_DIR = path.join(APP_DIR, 'overlay');
const CSS_PATH = path.join(OVERLAY_DIR, 'CSS/eg-desk-surface.uc.css');
const FROZEN_END_LINE = 17856;
const LOOK_BEGIN_MARKER = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';

function stripCssComments(css) {
  let out = '';
  let i = 0;
  let inStr = null;
  let unclosedComment = false;
  while (i < css.length) {
    const ch = css[i];
    if (inStr) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) { out += css[i + 1]; i += 2; continue; }
      if (ch === inStr) inStr = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; out += ch; i++; continue; }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) {
        unclosedComment = true;
        out += css.slice(i).replace(/[^\n]/g, ' ');
        break;
      }
      out += css.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2;
      continue;
    }
    out += ch;
    i++;
  }
  return { cleaned: out, unclosedComment };
}

function stripJsComments(js) {
  let out = '';
  let i = 0;
  while (i < js.length) {
    const ch = js[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch;
      out += ch;
      i++;
      while (i < js.length) {
        const c = js[i];
        out += c;
        if (c === '\\' && i + 1 < js.length) { out += js[i + 1]; i += 2; continue; }
        i++;
        if (c === q) break;
      }
      continue;
    }
    if (ch === '/' && js[i + 1] === '/') {
      while (i < js.length && js[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (ch === '/' && js[i + 1] === '*') {
      const end = js.indexOf('*/', i + 2);
      if (end === -1) { out += js.slice(i).replace(/[^\n]/g, ' '); break; }
      out += js.slice(i, end + 2).replace(/[^\n]/g, ' ');
      i = end + 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function parseVarCalls(text) {
  const calls = [];
  const broken = [];
  const re = /\bvar\s*\(/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > 0 && /[a-zA-Z0-9_-]/.test(text[m.index - 1])) continue;
    let i = m.index + m[0].length;
    let depth = 1;
    let inStr = null;
    let commaPos = -1;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (inStr) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === inStr) inStr = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = ch; i++; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) break;
      } else if (ch === ',' && depth === 1 && commaPos === -1) {
        commaPos = i;
      }
      i++;
    }
    if (depth !== 0) {
      broken.push({ reason: 'unclosed-var', snippet: text.slice(m.index, m.index + 60) });
      continue;
    }
    const inner = text.slice(m.index + m[0].length, i);
    const name = (commaPos === -1 ? inner : text.slice(m.index + m[0].length, commaPos)).trim();
    const fallback = commaPos === -1 ? null : text.slice(commaPos + 1, i).trim();
    if (name.includes('${')) continue;
    if (!/^--[a-zA-Z0-9_-]+$/.test(name) || name.startsWith('---')) {
      broken.push({ reason: `invalid-name:${name}`, snippet: text.slice(m.index, i + 1) });
      continue;
    }
    calls.push({ name, hasFallback: fallback !== null, fallback, raw: text.slice(m.index, i + 1) });
  }
  return { calls, broken };
}

function collapseInnerFunctions(str) {
  let out = '';
  let i = 0;
  while (i < str.length) {
    const m = str.slice(i).match(/^(var|env|min|max|clamp|calc|abs|sign|round|mod|rem|sin|cos|tan|attr)\s*\(/i);
    if (m) {
      const fn = m[1].toLowerCase();
      let j = i + m[0].length;
      let d = 1;
      while (j < str.length && d > 0) {
        if (str[j] === '(') d++;
        else if (str[j] === ')') d--;
        j++;
      }
      if (fn === 'var' || fn === 'env' || fn === 'attr') out += '__V__';
      else out += '(' + collapseInnerFunctions(str.slice(i + m[0].length, j - 1)) + ')';
      i = j;
      continue;
    }
    out += str[i];
    i++;
  }
  return out;
}

function auditCssSlice(cssText, definedTokens) {
  const { cleaned, unclosedComment } = stripCssComments(cssText);
  const issues = [];
  if (unclosedComment) issues.push({ type: 'unclosed-comment', detail: 'unclosed /* comment' });

  // Balance & leaf-block extraction
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let inStr = null;
  let buf = '';
  const stack = [];
  const blocks = [];
  const keyframes = new Set();

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      buf += ch;
      if (ch === '\\' && i + 1 < cleaned.length) { buf += cleaned[i + 1]; i++; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = ch; buf += ch; continue; }
    if (ch === '(') parenDepth++;
    else if (ch === ')') { parenDepth--; if (parenDepth < 0) { issues.push({ type: 'unbalanced-paren', detail: 'extra )' }); parenDepth = 0; } }
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') { bracketDepth--; if (bracketDepth < 0) { issues.push({ type: 'unbalanced-bracket', detail: 'extra ]' }); bracketDepth = 0; } }

    if (ch === '{') {
      const header = buf.trim().replace(/\s+/g, ' ');
      const kfm = header.match(/^@(?:-webkit-)?keyframes\s+([^\s{]+)/i);
      if (kfm) keyframes.add(kfm[1].replace(/^['"]|['"]$/g, ''));
      // A nested rule after a declaration without its semicolon is lost with it.
      if (stack.length && /^(?:--[\w-]+|[a-z-]+)\s*:\s/i.test(header)) issues.push({ type: 'missing-semicolon', detail: header.slice(0, 80) });
      stack.push({ header, bodyStart: i + 1, hasChild: false, own: [] });
      if (stack.length >= 2) stack[stack.length - 2].hasChild = true;
      braceDepth++;
      buf = '';
      continue;
    }
    if (ch === '}') {
      braceDepth--;
      if (braceDepth < 0) { issues.push({ type: 'unbalanced-brace', detail: 'extra }' }); braceDepth = 0; buf = ''; continue; }
      const f = stack.pop();
      if (f) {
        const headers = [...stack.map(s => s.header), f.header];
        // A rule that holds other rules still has declarations of its own.
        if (f.hasChild) for (const own of [...f.own, { at: i - buf.length, body: buf }]) blocks.push({ headers, ...own });
        else blocks.push({ headers, at: f.bodyStart, body: cleaned.slice(f.bodyStart, i) });
      }
      buf = '';
      continue;
    }
    if (ch === ';' && stack.length === 0) { buf = ''; continue; }
    if (ch === ';' && parenDepth === 0 && bracketDepth === 0) { stack[stack.length - 1].own.push({ at: i - buf.length, body: buf }); buf = ''; continue; }
    buf += ch;
  }
  if (braceDepth !== 0) issues.push({ type: 'unbalanced-brace', detail: `unclosed { (${braceDepth})` });
  if (parenDepth !== 0) issues.push({ type: 'unbalanced-paren', detail: `unclosed ( (${parenDepth})` });
  if (bracketDepth !== 0) issues.push({ type: 'unbalanced-bracket', detail: `unclosed [ (${bracketDepth})` });

  const localDefs = new Set();
  const undefinedNoFb = [];
  const customProps = [];

  for (const blk of blocks) {
    const body = blk.body;
    let start = 0;
    let pd = 0;
    let q = null;
    for (let i = 0; i <= body.length; i++) {
      const ch = body[i];
      if (i < body.length) {
        if (q) { if (ch === '\\') { i++; continue; } if (ch === q) q = null; continue; }
        if (ch === '"' || ch === "'") { q = ch; continue; }
        if (ch === '(') pd++;
        else if (ch === ')') pd = Math.max(0, pd - 1);
      }
      if (i === body.length || (ch === ';' && pd === 0)) {
        const trimmed = body.slice(start, i).trim(), at = blk.at + start;
        start = i + 1;
        if (!trimmed) continue;
        const colonIdx = trimmed.indexOf(':');
        if (colonIdx === -1) {
          issues.push({ type: 'missing-colon', detail: trimmed.slice(0, 60) });
          continue;
        }
        const prop = trimmed.slice(0, colonIdx).trim();
        const val = trimmed.slice(colonIdx + 1).trim();

        if (!/^(--[a-zA-Z0-9_-]+|-?[a-z][a-z0-9-]*)$/i.test(prop)) {
          issues.push({ type: 'invalid-prop-name', detail: prop });
        }
        if (prop.startsWith('--')) localDefs.add(prop);

        // Missing semicolon check (any unquoted colon outside parens inside value)
        {
          let vpd = 0;
          let vq = null;
          for (let k = 0; k < val.length; k++) {
            const c = val[k];
            if (vq) { if (c === '\\') { k++; continue; } if (c === vq) vq = null; continue; }
            if (c === '"' || c === "'") { vq = c; continue; }
            if (c === '(') vpd++;
            else if (c === ')') vpd = Math.max(0, vpd - 1);
            if (c === ':' && vpd === 0) {
              issues.push({ type: 'missing-semicolon', detail: `${prop}: ${val.slice(0, 80)}` });
              break;
            }
          }
        }

        // Double unit check
        const dbl = val.match(/\b\d+(?:\.\d+)?(pxpx|remrem|emem|msms|%%|pxrem|rempx|vhvh|vwvw|degdeg)\b/i);
        if (dbl) issues.push({ type: 'double-unit', detail: `${prop}: ${dbl[0]}` });

        // calc()/min()/max()/clamp() whitespace check
        const calcRe = /\b(calc|min|max|clamp)\s*\(/gi;
        let cm;
        while ((cm = calcRe.exec(val)) !== null) {
          let j = cm.index + cm[0].length;
          let cd = 1;
          while (j < val.length && cd > 0) {
            if (val[j] === '(') cd++;
            else if (val[j] === ')') cd--;
            if (cd === 0) break;
            j++;
          }
          if (cd !== 0) { issues.push({ type: 'calc-unclosed', detail: val.slice(cm.index, cm.index + 60) }); continue; }
          const inner = val.slice(cm.index + cm[0].length, j);
          const simp = collapseInnerFunctions(inner);
          for (let k = 0; k < simp.length; k++) {
            const c = simp[k];
            if (c !== '+' && c !== '-') continue;
            if (k >= 2 && /[0-9]/.test(simp[k - 2]) && /[eE]/.test(simp[k - 1])) continue;
            const prev = k > 0 ? simp[k - 1] : '';
            const next = k + 1 < simp.length ? simp[k + 1] : '';
            const prevWs = prev === '' || /\s/.test(prev);
            const nextWs = next === '' || /\s/.test(next);
            let p = k - 1;
            while (p >= 0 && /\s/.test(simp[p])) p--;
            const prevNonWs = p >= 0 ? simp[p] : '';
            if (prevNonWs === '' || '(*,/+-'.includes(prevNonWs)) continue;
            if (!prevWs || !nextWs) {
              issues.push({ type: 'calc-missing-space', detail: `${cm[1]}(${inner}) in ${prop}` });
            }
          }
          if (/(?:%|px|rem|em|vh|vw|ch|ex|vmin|vmax)\s*[+-]\s*0(?:\s|\)|,|$)/.test(simp)) {
            issues.push({ type: 'calc-unitless-zero', detail: `${cm[1]}(${inner}) in ${prop}` });
          }
        }

        // color-mix() check
        const cmixRe = /\bcolor-mix\s*\(/gi;
        let mm;
        while ((mm = cmixRe.exec(val)) !== null) {
          let j = mm.index + mm[0].length;
          let cd = 1;
          while (j < val.length && cd > 0) {
            if (val[j] === '(') cd++;
            else if (val[j] === ')') cd--;
            if (cd === 0) break;
            j++;
          }
          if (cd !== 0) { issues.push({ type: 'color-mix-unclosed', detail: val.slice(mm.index, mm.index + 60) }); continue; }
          const inner = val.slice(mm.index + mm[0].length, j);
          const parts = [];
          let sd = 0;
          let st = 0;
          for (let k = 0; k < inner.length; k++) {
            if (inner[k] === '(') sd++;
            else if (inner[k] === ')') sd--;
            else if (inner[k] === ',' && sd === 0) { parts.push(inner.slice(st, k).trim()); st = k + 1; }
          }
          parts.push(inner.slice(st).trim());
          if (parts.length !== 3 || !/^in\s+(srgb|srgb-linear|lab|oklab|xyz|xyz-d50|xyz-d65|hsl|hwb|lch|oklch)\b/i.test(parts[0])) {
            issues.push({ type: 'color-mix-invalid', detail: `color-mix(${inner})` });
          }
        }

        // var() checks
        const { calls, broken } = parseVarCalls(val);
        for (const b of broken) issues.push({ type: 'broken-var', detail: `${b.reason}: ${b.snippet}` });
        if (prop.startsWith('--')) customProps.push({ name: prop, deps: new Set(calls.map(c => c.name)), headers: blk.headers, at, important: /!\s*important$/i.test(val) });
        for (const c of calls) {
          if (!c.hasFallback && !definedTokens.has(c.name)) {
            undefinedNoFb.push({ name: c.name, prop, selector: selectorsOf(blk.headers).join(', '), raw: c.raw });
          }
        }
      }
    }
  }

  return { issues, undefinedNoFb, localDefs, keyframes, customProps };
}

function splitTop(text, isBreak) {
  const parts = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && isBreak(ch)) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map(part => part.trim()).filter(Boolean);
}

// The whole selectors a block stands for, with each & and each nested rule written out.
function selectorsOf(headers) {
  let parents = null;
  for (const header of headers) {
    if (header.startsWith('@')) continue;
    const own = splitTop(header, ch => ch === ',');
    parents = parents ? own.flatMap(s => parents.map(p => s.includes('&') ? s.replaceAll('&', p) : p + ' ' + s)) : own;
  }
  return parents || [];
}

// What the element of a selector itself must be, and must not be. A part that is
// not understood adds no limit, so it never rules two selectors out.
function subjectOf(selector) {
  const compound = splitTop(selector, ch => /[\s>+~]/.test(ch)).at(-1) || '';
  const has = new Map(), not = [];
  const attribute = text => {
    const m = /^\[\s*([\w-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([\w-]+))\s*)?\]$/.exec(text);
    return m && [m[1], m[2] ?? m[3] ?? m[4] ?? null];
  };
  let rest = compound.replace(/:not\(((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*)\)/g, (_, list) => {
    for (const item of splitTop(list, ch => ch === ',')) { const a = attribute(item); if (a) not.push(a); }
    return '';
  });
  rest = rest.replace(/:(?:is|where|has|host|nth-[\w-]+)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
  for (const text of rest.match(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g) || []) { const a = attribute(text); if (a) has.set(...a); }
  return { has, not, type: /^(?:[\w*]*\|)?([a-z][\w-]*)/i.exec(rest)?.[1].toLowerCase() || null,
    pseudo: /::[\w-]+/.exec(rest)?.[0] || null };
}

// Two states of a reader table that no page draws at once. Test 2 checks the reason for each in the code that draws them.
const NEVER_TOGETHER = [
  // A capture is the one frame of a "this Mac" page. A plan is laid over a second, measured frame.
  [['data-capture', 'true'], ['data-plan-parts', 'true']],
];

function selectorsMeet(a, b) {
  const left = subjectOf(a), right = subjectOf(b);
  const holds = (one, [name, value]) => one.has.get(name) === value;
  if (NEVER_TOGETHER.some(([x, y]) => (holds(left, x) && holds(right, y)) || (holds(left, y) && holds(right, x)))) return false;
  if (left.pseudo !== right.pseudo || (left.type && right.type && left.type !== right.type)) return false;
  for (const [name, value] of left.has) {
    const other = right.has.get(name);
    if (value != null && other != null && value !== other) return false;
  }
  const refused = (one, two) => one.not.some(([name, value]) => two.has.has(name) && (value == null || two.has.get(name) === value));
  return !refused(left, right) && !refused(right, left);
}

// An @media or @container condition as the limits it sets; null when it is not one plain `and` list.
function conditionOf(header) {
  const m = /^@(media|container)\s+(.*)$/i.exec(header);
  if (!m) return null;
  const plain = m[2].replace(/\([^()]*\)/g, ' ').trim(), queries = [...m[2].matchAll(/\(([^()]*)\)/g)].map(q => q[1].trim().toLowerCase());
  const words = plain.split(/\s+/).filter(Boolean), name = m[1].toLowerCase() === 'container' && words[0] !== 'and' ? words.shift() || '' : '';
  if (!queries.length || /[(),]/.test(plain) || words.some(word => word !== 'and')) return null;
  const limits = [];
  for (const query of queries) {
    let q;
    if ((q = /^(min|max)-width:\s*([\d.]+)px$/.exec(query))) limits.push({ of: 'width', ...(q[1] === 'min' ? { from: +q[2] } : { to: +q[2] }) });
    else if ((q = /^(?:([\d.]+)px\s*(<=?)\s*)?width(?:\s*(<=?)\s*([\d.]+)px)?$/.exec(query)) && (q[1] || q[4])) {
      limits.push({ of: 'width', ...(q[1] && { from: +q[1], fromOpen: q[2] === '<' }), ...(q[4] && { to: +q[4], toOpen: q[3] === '<' }) });
    } else if ((q = /^(prefers-color-scheme|prefers-contrast|prefers-reduced-motion|forced-colors):\s*([\w-]+)$/.exec(query))) limits.push({ of: q[1], is: q[2] });
  }
  return { on: m[1].toLowerCase() + ' ' + name, limits };
}

function conditionsMeet(a, b) {
  if (!a || !b || a.on !== b.on) return true;
  const before = (x, y) => x.to != null && y.from != null && (x.to < y.from || (x.to === y.from && Boolean(x.toOpen || y.fromOpen)));
  return !a.limits.some(x => b.limits.some(y => x.of === y.of && (x.is ? x.is !== y.is : before(x, y) || before(y, x))));
}

// Whether one element can take both declarations at the same time.
function applyTogether(a, b) {
  const conditions = d => d.conditions ??= d.headers.map(conditionOf).filter(Boolean);
  const selectors = d => d.selectors ??= selectorsOf(d.headers);
  return conditions(a).every(x => conditions(b).every(y => conditionsMeet(x, y))) &&
    (!selectors(a).length || !selectors(b).length || selectors(a).some(x => selectors(b).some(y => selectorsMeet(x, y))));
}

// [ids, classes and attributes, types] of a selector, as in Selectors 4.
function weightOf(selector) {
  const total = [0, 0, 0], add = w => w.forEach((n, i) => { total[i] += n; });
  let text = selector.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, () => { total[1]++; return ''; });
  for (let i = 0; i < text.length; i++) {
    const m = /^:(is|not|has|where)\(/.exec(text.slice(i));
    if (!m) continue;
    let end = i + m[0].length, depth = 1;
    for (; end < text.length && depth; end++) depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
    if (m[1] !== 'where') add(splitTop(text.slice(i + m[0].length, end - 1), ch => ch === ',').map(weightOf).sort(byWeight).at(-1) || total.map(() => 0));
    text = text.slice(0, i) + text.slice(end);
    i--;
  }
  text = text.replace(/::[\w-]+(?:\([^)]*\))?/g, () => { total[2]++; return ''; })
    .replace(/:[\w-]+(?:\([^)]*\))?/g, () => { total[1]++; return ''; })
    .replace(/\.[\w-]+/g, () => { total[1]++; return ''; }).replace(/#[\w-]+/g, () => { total[0]++; return ''; });
  total[2] += (text.match(/[a-z][\w-]*/gi) || []).length;
  return total;
}
const byWeight = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Whether `d` never counts where `other` applies: a rule for the same selectors, under no
// condition that `other` lacks, sets the same name with more weight or later.
function overruled(d, other, byName) {
  const wide = x => x.headers.filter(h => h.startsWith('@')), where = selectorsOf(other.headers);
  return byName.get(d.name).some(by => {
    if (by === d || by.important !== d.important || !wide(by).every(h => wide(other).includes(h))) return false;
    const own = selectorsOf(by.headers);
    if (!where.length || !where.every(selector => own.includes(selector))) return false;
    const least = own.map(weightOf).sort(byWeight)[0], most = selectorsOf(d.headers).map(weightOf).sort(byWeight).at(-1);
    return Boolean(least && most) && (byWeight(least, most) || by.at - d.at) > 0;
  });
}

// var() makes a cycle on one element, from declarations that all apply to it. A name
// set from another under one width, attribute or theme and the other way round under
// a different one never meet, so each step is checked against the ones before it. Nor
// does a value count that another rule always replaces wherever the rest of the chain holds.
function findCycles(customProps) {
  const byName = new Map();
  for (const d of customProps) { if (!byName.has(d.name)) byName.set(d.name, []); byName.get(d.name).push(d); }
  // Names that no chain of names leads back to cannot take part.
  const live = new Set(byName.keys());
  for (let changed = true; changed;) {
    changed = false;
    const used = new Set();
    for (const name of live) for (const d of byName.get(name)) for (const dep of d.deps) used.add(dep);
    for (const name of [...live]) {
      if (used.has(name) && byName.get(name).some(d => [...d.deps].some(dep => live.has(dep)))) continue;
      live.delete(name);
      changed = true;
    }
  }
  const cycles = [];
  const walk = trail => {
    for (const dep of trail.at(-1).deps) {
      if (dep === trail[0].name) {
        if (trail.some(d => trail.some(other => other !== d && overruled(d, other, byName)))) continue;
        cycles.push(trail.map(d => `${d.name} in ${d.headers.join(' { ')}`));
      } else if (live.has(dep) && dep > trail[0].name && !trail.some(d => d.name === dep)) {
        for (const next of byName.get(dep)) if (trail.every(d => applyTogether(d, next))) walk([...trail, next]);
      }
    }
  };
  for (const name of live) for (const d of byName.get(name)) walk([d]);
  return cycles;
}

function collectOverlayJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'vendor' || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectOverlayJsFiles(full, out);
    else if (/\.(js|mjs)$/.test(ent.name)) out.push(full);
  }
  return out;
}

function findUnfallbackEgdvInJs(jsText) {
  const cleaned = stripJsComments(jsText);
  const { calls } = parseVarCalls(cleaned);
  return calls.filter(c => c.name.startsWith('--egdv-') && !c.hasFallback);
}

async function buildDefinedTokenSet(fullCss) {
  const { cleaned } = stripCssComments(fullCss);
  const defs = new Set();
  for (const m of cleaned.matchAll(/(?:[{;\s])(--[a-zA-Z0-9_-]+)\s*:/g)) defs.add(m[1]);
  for (const file of collectOverlayJsFiles(OVERLAY_DIR)) {
    const cleanedJs = stripJsComments(fs.readFileSync(file, 'utf8'));
    for (const m of cleanedJs.matchAll(/setProperty(?:\?\.)?\s*\(\s*(['"`])(--[^'"`]+)\1/g)) {
      if (!m[2].includes('${')) defs.add(m[2]);
    }
    for (const m of cleanedJs.matchAll(/(?:[{;\s"'`])(--[a-zA-Z0-9_-]+)\s*:/g)) {
      defs.add(m[1]);
    }
  }
  // Include runtime reveal vars emitted via Object.entries -> setProperty
  const RevealMod = await import('../overlay/resources/EGDeskRevealTransition.sys.mjs');
  for (const k of Object.keys(RevealMod.revealStyleVars(0.5))) defs.add(k);
  return defs;
}

// A few rules in the sheet are only for the reader's saved HTML: their selectors start from
// its <main>. The app draws that panel as a <div>, so such a rule reaches nothing there.
const SAVED_PANEL = 'egd-ontology-human-list-panel';
const savedCopyOnly = selector => splitTop(selector, ch => ch === ',').every(one =>
  splitTop(one, ch => /[\s>+~]/.test(ch)).some(part => part.startsWith('main.' + SAVED_PANEL)));

// The page that carries those rules: one input of a conversation beside one public observation.
function savedConversationPage(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'css-audit-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'checkout'), profiles = path.join(dir, 'profiles'), profile = 'b'.repeat(64);
  for (const folder of [root, path.join(profiles, profile)]) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const at = ms => new Date(Date.parse('2026-12-20T01:02:03.000Z') + ms).toISOString();
  const workspace = capabilityWorkspace(root);
  const graph = { schemaVersion: 1, nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [], wikiWorkspaces: [workspace] };
  const plan = planCapabilityChange(graph, { provider: 'nodejs', target: 'node', feature: 'runtime', version: '24.7.3',
    environment: 'session', aspect: 'presence', kind: 'observation', source: 'runtime', layer: 'virtual', state: 'yes',
    timeSlice: 'present', sourceHash: 'd'.repeat(64), at: at(-3_600_000) }, workspace);
  for (const { collection, record } of plan.added) graph[collection].push(record);
  const store = openOntologyStore({ dbPath: path.join(profiles, profile, 'ontology.sqlite') });
  try { store.importGraph(graph); } finally { store.close(); }
  return renderWikiConversationSnapshot({
    env: { EGDESK_DEV_WIKI_READER_ROOT: root, EGDESK_DEV_WIKI_ONTOLOGY_DIR: profiles, EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: profile },
    trace: { status: 'available', hostAvailable: true, trimmed: false, entries: [{ status: 'matched', at: at(0), preparedAt: at(10),
      route: 'local', pick_s1: 'none', pick_s2: 'none', classify_turn: 'none', selected: 1, included: 1, submittedAt: at(20), receivedAt: at(30) }] },
  });
}

// Every name a saved page uses against the names that same page defines, in its own <style> and script.
function auditSavedPage(html) {
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
  const script = stripJsComments([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n'));
  const defined = new Set([...auditCssSlice(css, new Set()).localDefs, ...[...script.matchAll(/["'`{;\s](--[\w-]+)["'`]?\s*[:,]/g)].map(m => m[1])]);
  return { css, defined, missing: auditCssSlice(css, defined).undefinedNoFb };
}

test('1. Post-frozen CSS (L17857..EOF) has zero undefined CSS custom properties without fallback', async t => {
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const lines = cssRaw.split('\n');
  assert.ok(lines[FROZEN_END_LINE].startsWith(LOOK_BEGIN_MARKER), `L${FROZEN_END_LINE + 1} must remain EGD-DESIGN-VIRTUAL-BEGIN`);
  const postCss = lines.slice(FROZEN_END_LINE).join('\n');
  const defined = await buildDefinedTokenSet(cssRaw);
  const res = auditCssSlice(postCss, defined);

  const inApp = res.undefinedNoFb.filter(row => !savedCopyOnly(row.selector)), inSaved = res.undefinedNoFb.filter(row => !inApp.includes(row));
  assert.deepEqual(inApp, [], 'zero undefined var(--*) without fallback in post-frozen CSS');

  // The names left belong to the saved conversation. The app must not draw that panel as a <main>,
  // and the saved page itself must define each of them next to the rule that uses it.
  const panels = collectOverlayJsFiles(OVERLAY_DIR).flatMap(file => [...stripJsComments(fs.readFileSync(file, 'utf8'))
    .matchAll(new RegExp(`(\\S+)\\s*\\{\\s*class: *'[^']*${SAVED_PANEL}\\b|${SAVED_PANEL}`, 'g'))].map(m => m[1] ?? m[0]));
  assert.deepEqual(panels, ["el('div',"], 'the app draws the reader panel once, as a <div>');
  const page = auditSavedPage(savedConversationPage(t));
  assert.ok(inSaved.length > 0 && inSaved.every(row => page.css.includes(row.raw)), 'the saved conversation carries the rules that are only for it');
  assert.deepEqual(page.missing, [], 'zero undefined var(--*) without fallback in the saved conversation');
  // The other saved pages have no conversation, so those rules reach nothing there either.
  for (const html of [renderWikiReaderDemo(), renderWikiReaderDemo('plan')]) {
    assert.doesNotMatch(html, /mountConversationTrace/);
    assert.deepEqual(auditSavedPage(html).missing.filter(row => !savedCopyOnly(row.selector)), [], 'zero undefined var(--*) without fallback in the practice page');
  }
  assert.doesNotMatch(postCss, /--egd-on-surface-muted/, 'removed undefined --egd-on-surface-muted typo');
  assert.doesNotMatch(postCss, /--egdv-c-shadow-rest/, 'removed undefined --egdv-c-shadow-rest typo');
  assert.deepEqual(res.issues, [], 'zero CSS syntax/calc/color-mix/semicolon/unit issues in post-frozen CSS');
});

test('2. Zero circular custom property definitions across eg-desk-surface.uc.css', async () => {
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const defined = await buildDefinedTokenSet(cssRaw);
  const res = auditCssSlice(cssRaw, defined);
  assert.ok(res.customProps.length > 1000, `the sheet's custom properties are read (${res.customProps.length})`);
  assert.deepEqual(findCycles(res.customProps), [], 'zero circular var() dependency cycles');

  // Why a capture and a plan's parts are never one table (NEVER_TOGETHER): only the "this Mac" page marks
  // a frame as a capture, it holds that one frame, and a plan's parts need a second frame that was measured.
  const reader = fs.readFileSync(path.join(OVERLAY_DIR, 'resources/surface/EGDeskSurfaceOntologyReader.mjs'), 'utf8');
  const saved = fs.readFileSync(path.join(__dirname, 'egdesk-ontology-reader-export.mjs'), 'utf8');
  for (const file of collectOverlayJsFiles(OVERLAY_DIR)) assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\bframe\.capture\s*=[^=]/, path.basename(file));
  assert.deepEqual(saved.match(/\.capture\s*=[^=].*/g), ['.capture = true']);
  assert.match(saved, /topics\[0\]\.frames\.length !== 1\) invalid\(\)[^}]*frame\.capture = true/);
  assert.match(reader, /if \(plans\.length !== 1 \|\| observations\.length !== 1\) return \{ ambiguous: true \};[\s\S]*?details: planParts\(/);
  assert.equal(reader.match(/dataset\.planParts = /g)?.length, 1);
});

test('3. JS/MJS modules never emit Look-Off-unsafe var(--egdv-*) without fallback (incl. EGDeskVisualWidgets runtime)', async () => {
  const violations = [];
  for (const file of collectOverlayJsFiles(OVERLAY_DIR)) {
    const raw = fs.readFileSync(file, 'utf8');
    const bad = findUnfallbackEgdvInJs(raw);
    for (const b of bad) violations.push(`${path.relative(APP_DIR, file)}: ${b.raw}`);
  }
  assert.deepEqual(violations, [], 'all JS/MJS var(--egdv-*) references must provide a base fallback for Look-Off mode');

  // Runtime check on EGDeskVisualWidgets neutral flow node & quadrant SVG paint
  const Widgets = await import('../overlay/resources/EGDeskVisualWidgets.sys.mjs');
  const makeNode = (tag) => ({
    tagName: tag,
    attributes: new Map(),
    style: {},
    children: [],
    dataset: {},
    textContent: '',
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    appendChild(c) { this.children.push(c); return c; },
    querySelectorAll(cls) {
      const want = cls.replace(/^\./, '');
      const found = [];
      const walk = (n) => {
        if ((n.attributes.get('class') || '').split(/\s+/).includes(want)) found.push(n);
        for (const ch of n.children) walk(ch);
      };
      walk(this);
      return found;
    },
  });
  const doc = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
  };

  const quadRes = Widgets.renderVisualWidget(doc, {
    widgetType: 'compare',
    variant: 'quadrant',
    title: '우선순위 사분면',
    quadrants: ['빠른 승리', '핵심 투자', '후순위', '재검토'],
    points: [{ label: '항목 A', x: 70, y: 80, tone: 'good' }],
  });
  assert.equal(quadRes.ok, true, 'quadrant widget rendered ok');
  const quadBg = quadRes.element.querySelectorAll('.egd-widget-quad-bg')[0];
  const quadAxes = quadRes.element.querySelectorAll('.egd-widget-quad-axis');
  assert.ok(quadBg, 'quadrant background rect rendered');
  assert.equal(quadBg.style.fill, 'var(--egdv-well, var(--egd-surface))');
  assert.equal(quadBg.style.stroke, 'var(--egdv-edge, var(--egd-outline))');
  assert.equal(quadAxes.length, 2, 'two quadrant axis lines rendered');
  for (const ax of quadAxes) {
    assert.equal(ax.style.stroke, 'var(--egdv-edge, var(--egd-outline))');
  }

  const flowRes = Widgets.renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'flow',
    title: '중립 노드 흐름',
    nodes: [{ id: 'n1', label: '시작' }, { id: 'n2', label: '완료', tone: 'good' }],
    edges: [{ from: 'n1', to: 'n2' }],
  });
  assert.equal(flowRes.ok, true, 'diagram/flow widget rendered ok');
  const flowBoxes = flowRes.element.querySelectorAll('.egd-widget-flow-box');
  assert.equal(flowBoxes.length, 2, 'two flow boxes rendered');
  assert.equal(flowBoxes[0].style.fill, 'var(--egdv-well, var(--egd-surface))');
});

test('4. JS-injected Look-Off CSS builders (FocusStage & CardChromeLayer) are syntactically clean and non-virtual token-only', async () => {
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const frozenCss = cssRaw.split('\n').slice(0, FROZEN_END_LINE).join('\n');
  const { cleaned } = stripCssComments(frozenCss);
  const frozenDefs = new Set([...cleaned.matchAll(/(?:[{;\s])(--[a-zA-Z0-9_-]+)\s*:/g)].map(m => m[1]));

  const FocusStage = await import('../overlay/resources/EGDeskFocusStage.sys.mjs');
  const ChromeLayer = await import('../overlay/resources/EGDeskCardChromeLayer.sys.mjs');

  for (const [label, built] of [
    ['buildFocusLookOffCss', FocusStage.buildFocusLookOffCss()],
    ['buildCardChromeLookOffCss', ChromeLayer.buildCardChromeLookOffCss()],
  ]) {
    assert.ok(built.length > 500, `${label} produces non-empty CSS`);
    assert.doesNotMatch(built, /--egdv-/, `${label} must not reference virtual-only --egdv-* tokens`);
    const audit = auditCssSlice(built, frozenDefs);
    assert.deepEqual(audit.undefinedNoFb, [], `${label} uses only defined non-virtual tokens`);
    assert.deepEqual(audit.issues, [], `${label} has zero syntax/calc/semicolon/unit issues`);
  }
});

test('5. Runtime chained token resolution across Light, Dark, High-Contrast, and Forced-Colors has zero unresolved tokens', async () => {
  const tokensMod = await import('../overlay/resources/EGDeskDesignTokens.sys.mjs');
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const rules = tokensMod.readCssRules(cssRaw);

  const envs = [
    { label: 'light', scheme: 'light', contrast: 'no-preference', forcedColors: false },
    { label: 'dark', scheme: 'dark', contrast: 'no-preference', forcedColors: false },
    { label: 'light+more-contrast', scheme: 'light', contrast: 'more', forcedColors: false },
    { label: 'dark+more-contrast', scheme: 'dark', contrast: 'more', forcedColors: false },
    { label: 'forced-colors', scheme: 'light', contrast: 'no-preference', forcedColors: true },
  ];

  for (const env of envs) {
    const props = { ...tokensMod.readRootProperties(cssRaw, env) };
    for (const r of rules) {
      const mediaOk = r.media.every(m => {
        const ml = m.toLowerCase();
        if (ml.includes('prefers-color-scheme: dark')) return env.scheme === 'dark';
        if (ml.includes('prefers-color-scheme: light')) return env.scheme === 'light';
        if (ml.includes('prefers-contrast: more') && ml.includes('forced-colors: active')) {
          return env.contrast === 'more' || env.forcedColors === true;
        }
        if (ml.includes('prefers-contrast: more')) return env.contrast === 'more';
        if (ml.includes('forced-colors: active')) return env.forcedColors === true;
        if (ml.includes('prefers-reduced-motion: reduce')) return false;
        return true;
      });
      if (!mediaOk) continue;
      if (r.selectors.some(s => s.trim() === ':root.egd-design-virtual')) {
        for (const [k, v] of r.declarations) if (k.startsWith('--')) props[k] = v;
      }
    }
    const keys = Object.keys(props);
    assert.ok(keys.length >= 250, `${env.label} resolved token map is populated (${keys.length})`);
    for (const [tok, val] of Object.entries(props)) {
      const { calls } = parseVarCalls(val);
      for (const c of calls) {
        if (!c.hasFallback) {
          assert.ok(Object.prototype.hasOwnProperty.call(props, c.name), `${env.label}: ${tok} references undefined ${c.name}`);
        }
      }
    }
  }
});

test('6. Negative / mutation controls: audit catches reintroduced undefined tokens, broken calc(), missing semicolons, double units, and unsafe JS --egdv-*', () => {
  const baseDefs = new Set(['--egd-on-surface', '--egd-surface', '--egdv-sheen', '--egdv-shadow-rest']);

  // Mutation A: reintroduced --egd-on-surface-muted without fallback
  const mutA = auditCssSlice(':root.egd-design-virtual .x { color: var(--egd-on-surface-muted); }', baseDefs);
  assert.equal(mutA.undefinedNoFb.length, 1);
  assert.equal(mutA.undefinedNoFb[0].name, '--egd-on-surface-muted');

  // Mutation B: reintroduced --egdv-c-shadow-rest without fallback
  const mutB = auditCssSlice(':root.egd-design-virtual .x { box-shadow: var(--egdv-sheen), var(--egdv-c-shadow-rest); }', baseDefs);
  assert.equal(mutB.undefinedNoFb.length, 1);
  assert.equal(mutB.undefinedNoFb[0].name, '--egdv-c-shadow-rest');

  // Mutation C: broken calc() missing spaces around binary minus
  const mutC = auditCssSlice(':root.egd-design-virtual .x { width: calc(100%-8px); }', baseDefs);
  assert.ok(mutC.issues.some(i => i.type === 'calc-missing-space'), 'catches calc(100%-8px)');

  // Mutation D: missing semicolon swallowing next declaration
  const mutD = auditCssSlice(':root.egd-design-virtual .x {\n  color: var(--egd-on-surface)\n  background: var(--egd-surface);\n}', baseDefs);
  assert.ok(mutD.issues.some(i => i.type === 'missing-semicolon'), 'catches missing semicolon');

  // Mutation E: double unit typo
  const mutE = auditCssSlice(':root.egd-design-virtual .x { padding: 12pxpx; }', baseDefs);
  assert.ok(mutE.issues.some(i => i.type === 'double-unit'), 'catches 12pxpx');

  // Mutation F: Look-Off unsafe JS var(--egdv-well) without fallback
  const mutF = findUnfallbackEgdvInJs("const s = { fill: 'var(--egdv-well)', stroke: 'var(--egdv-edge)' };");
  assert.equal(mutF.length, 2, 'catches unfallback --egdv-well and --egdv-edge in JS');
});

test('7. Cycle check controls: declarations that can meet on one element are caught, and ones that cannot are not', () => {
  const cycles = css => findCycles(auditCssSlice(css, new Set()).customProps).length;
  const at = (query, css) => `@container card ${query} { ${css} }`;
  const a = '--a: calc(var(--b) + 1px);', b = '--b: calc(var(--a) * 2);';
  for (const [why, css, count] of [
    ['one rule', `.x { ${a} ${b} }`, 1],
    ['a name set from itself', '.x { --a: calc(var(--a) + 1px); }', 1],
    ['a chain of three', `.x { --a: var(--b); } .x { --b: var(--c); } .x { --c: var(--a); }`, 1],
    ['a rule that holds other rules', `.x { ${a} & > .y { color: red; } ${b} }`, 1],
    ['a nested rule for the same element', `.x { ${a} &[data-on="true"] { ${b} } }`, 1],
    ['widths that overlap', at('(max-width: 620px)', `.x { ${a} }`) + at('(min-width: 600px)', `.x { ${b} }`), 1],
    ['widths that share an edge', at('(max-width: 620px)', `.x { ${a} }`) + at('(min-width: 620px)', `.x { ${b} }`), 1],
    ['a condition that is not understood', at('(max-width: 620px)', `.x { ${a} }`) + at('not (max-width: 620px)', `.x { ${b} }`), 1],
    ['two containers', at('(max-width: 620px)', `.x { ${a} }`) + '@container desk (min-width: 621px) { .x { ' + b + ' } }', 1],
    ['two attributes', `.x[data-dial="true"] { ${a} } .x[data-open="false"] { ${b} }`, 1],
    ['a list that shares one state', `.x[data-dial="true"] { ${a} } .x:is([data-dial="false"]), .x[data-dial="true"] { ${b} }`, 1],
    ['a value replaced only when narrow', `.x[data-on="true"] { ${a} } .x { ${b} } ` + at('(max-width: 620px)', '.x[data-on="true"] { --b: 1px; }'), 1],
    ['a later but lighter value', `.x[data-on="true"] { ${a} ${b} } .x { --b: 1px; }`, 1],

    ['widths that do not meet', at('(max-width: 620px)', `.x { ${a} }`) + at('(min-width: 621px)', `.x { ${b} }`), 0],
    ['an open edge', at('(max-width: 620px)', `.x { ${a} }`) + at('(620px < width < 901px)', `.x { ${b} }`), 0],
    ['two themes', `@media (prefers-color-scheme: dark) { .x { ${a} } } @media (prefers-color-scheme: light) { .x { ${b} } }`, 0],
    ['two values of one attribute', `.x[data-dial="true"] { ${a} } .x[data-dial="false"] { ${b} }`, 0],
    ['a state and its refusal', `.x[data-dial="true"] { ${a} } .x:not([data-dial="true"]) { ${b} }`, 0],
    ['an element and its ::before', `.x { ${a} } .x::before { ${b} }`, 0],
    ['a value that is always replaced', `.x { ${a} } .x[data-on="true"] { ${b} --a: 1px; }`, 0],
  ]) assert.equal(cycles(css), count, why);
  // The pair behind NEVER_TOGETHER is told apart by both states, not by one of them.
  assert.equal(cycles(`.x[data-capture="true"] { ${a} } .x[data-plan-parts="true"] { ${b} }`), 0);
  assert.equal(cycles(`.x[data-capture="true"] { ${a} } .x[data-plan-desk="true"] { ${b} }`), 1);

  // A rule only for the saved HTML starts from its <main> in every selector. Any other is the app's.
  assert.equal(savedCopyOnly('main.egd-ontology-human-list-panel > .y'), true);
  assert.equal(savedCopyOnly('main.egd-ontology-human-list-panel > .y, .z'), false);
  assert.equal(savedCopyOnly('.egd-ontology-human-list-panel > .y'), false);
  // A name the saved page forgot, and one used beside a nested rule, are both reported.
  const page = '<style>:root{--egd-reader-ink:red}main{color:var(--egd-reader-ink);& > p{margin:0}fill:var(--egd-reader-gone)}</style><script>0</script>';
  assert.deepEqual(auditSavedPage(page).missing.map(row => row.name), ['--egd-reader-gone']);
});
