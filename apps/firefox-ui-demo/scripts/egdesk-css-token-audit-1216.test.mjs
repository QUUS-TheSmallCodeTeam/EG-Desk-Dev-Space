// 임시 이름(승인 대기): scripts/egdesk-css-token-audit-1216.test.mjs (Lane css-token-var-audit-1216)
// Pure-Node deterministic regression & static/runtime audit for:
//   1) Zero undefined CSS custom properties without fallback in post-frozen CSS (L17857..EOF)
//   2) Zero Look-Off unsafe var(--egdv-*) without fallback in JS/MJS modules (incl. EGDeskVisualWidgets runtime)
//   3) Post-frozen CSS & JS-injected Look-Off CSS builders syntax hygiene (calc(), color-mix(), braces, semicolons, units, keyframes, cycles)
//   4) Runtime chained token resolution across Light, Dark, High-Contrast, and Forced-Colors
//   5) Negative / mutation controls proving every invariant catches reintroduced defects

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
      stack.push({ header, bodyStart: i + 1, hasChild: false });
      if (stack.length >= 2) stack[stack.length - 2].hasChild = true;
      braceDepth++;
      buf = '';
      continue;
    }
    if (ch === '}') {
      braceDepth--;
      if (braceDepth < 0) { issues.push({ type: 'unbalanced-brace', detail: 'extra }' }); braceDepth = 0; buf = ''; continue; }
      const f = stack.pop();
      if (f && !f.hasChild) blocks.push({ selector: f.header, body: cleaned.slice(f.bodyStart, i) });
      buf = '';
      continue;
    }
    if (ch === ';' && stack.length === 0) { buf = ''; continue; }
    buf += ch;
  }
  if (braceDepth !== 0) issues.push({ type: 'unbalanced-brace', detail: `unclosed { (${braceDepth})` });
  if (parenDepth !== 0) issues.push({ type: 'unbalanced-paren', detail: `unclosed ( (${parenDepth})` });
  if (bracketDepth !== 0) issues.push({ type: 'unbalanced-bracket', detail: `unclosed [ (${bracketDepth})` });

  const localDefs = new Set();
  const undefinedNoFb = [];
  const depGraph = new Map();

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
        const trimmed = body.slice(start, i).trim();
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
        if (prop.startsWith('--')) {
          if (!depGraph.has(prop)) depGraph.set(prop, new Set());
          for (const c of calls) depGraph.get(prop).add(c.name);
        }
        for (const c of calls) {
          if (!c.hasFallback && !definedTokens.has(c.name)) {
            undefinedNoFb.push({ name: c.name, prop, selector: blk.selector, raw: c.raw });
          }
        }
      }
    }
  }

  return { issues, undefinedNoFb, localDefs, keyframes, depGraph };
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

test('1. Post-frozen CSS (L17857..EOF) has zero undefined CSS custom properties without fallback', async () => {
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const lines = cssRaw.split('\n');
  assert.ok(lines[FROZEN_END_LINE].startsWith(LOOK_BEGIN_MARKER), `L${FROZEN_END_LINE + 1} must remain EGD-DESIGN-VIRTUAL-BEGIN`);
  const postCss = lines.slice(FROZEN_END_LINE).join('\n');
  const defined = await buildDefinedTokenSet(cssRaw);
  const res = auditCssSlice(postCss, defined);

  assert.deepEqual(res.undefinedNoFb, [], 'zero undefined var(--*) without fallback in post-frozen CSS');
  assert.doesNotMatch(postCss, /--egd-on-surface-muted/, 'removed undefined --egd-on-surface-muted typo');
  assert.doesNotMatch(postCss, /--egdv-c-shadow-rest/, 'removed undefined --egdv-c-shadow-rest typo');
  assert.deepEqual(res.issues, [], 'zero CSS syntax/calc/color-mix/semicolon/unit issues in post-frozen CSS');
});

test('2. Zero circular custom property definitions across eg-desk-surface.uc.css', async () => {
  const cssRaw = fs.readFileSync(CSS_PATH, 'utf8');
  const defined = await buildDefinedTokenSet(cssRaw);
  const res = auditCssSlice(cssRaw, defined);
  const visited = new Set();
  const inStack = new Set();
  const cycles = [];
  function dfs(node, trail) {
    visited.add(node);
    inStack.add(node);
    const deps = res.depGraph.get(node);
    if (deps) {
      for (const nxt of deps) {
        if (nxt === node) cycles.push([node, node]);
        else if (inStack.has(nxt)) cycles.push([...trail.slice(trail.indexOf(nxt)), nxt]);
        else if (!visited.has(nxt)) dfs(nxt, [...trail, nxt]);
      }
    }
    inStack.delete(node);
  }
  for (const k of res.depGraph.keys()) if (!visited.has(k)) dfs(k, [k]);
  assert.deepEqual(cycles, [], 'zero circular var() dependency cycles');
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
