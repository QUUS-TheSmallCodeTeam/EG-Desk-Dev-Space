// 임시 이름 (Lane P7CHROME-C, 2026-12-15, 결정 문서 추가 43-3 '카드 아래 모서리·외곽선·그림자'):
// EGDESK_CARD_EDGE_SCREEN_PX (capability cardEdgeScreenPx, root attr data-egd-card-edge-screen="1", CSS block EGD-DESIGN-V9-CARDEDGE, 기본 꺼짐).
//
// Verifies:
//   1. Flag wiring: the bridge lists the key only for === 'on'; the real-engine check names the flag; the round m off-path list carries the key.
//   2. Screen wiring (uc.js): capability absent -> zero DOM writes; listed -> one attribute write (idempotent); unlisted again -> removed. Both bridge
//      field lists call the function.
//   3. Negative control (off = baseline): every selector of the block needs the look class and the flag attribute, so with the attribute absent the
//      block matches nothing; stripping the block leaves no reference to the attribute or the new token; the block sits inside the look end area, one blank line
//      between it and the V9 blocks or the look end around it (WIDGETC pins its own block as the last one).
//   4. ON rules pinned: --egdv-ce-k = 1/zoom from the existing --egd-camera-zoom; the talkfx factor --egdv-fx-s follows it; the bottom two corners of
//      the card and its body take the state-token-unification radius token times 1/zoom; every max(1, 1/zoom) shadow factor on the viewport is
//      deliberately left as it is (the look may declare only --egdv- tokens, lane A, T, v6, v7 names stay in their lane blocks, --egd-physics-k
//      also sets connector thickness); no outline (the look keeps one focus outline), no border width (no reflow on zoom), no at-rule.
//   5. Screen-pixel arithmetic: with the flag the bottom corner radii keep their 100% screen size at 0.25/0.4/1/2; the kept shadow factors still
//      follow the zoom above 100% (recorded, not changed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8');
const realEngineSrc = readFileSync(path.join(appDir, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8');
const offPathTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-round-m-off-path.test.mjs'), 'utf8');

const FLAG = 'EGDESK_CARD_EDGE_SCREEN_PX';
const CAP = 'cardEdgeScreenPx';
const ATTR = 'data-egd-card-edge-screen';
const SCOPE = ':root.egd-design-virtual[data-egd-card-edge-screen="1"]';
const BEGIN = '/* EGD-DESIGN-V9-CARDEDGE-BEGIN */';
const END = '/* EGD-DESIGN-V9-CARDEDGE-END */';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
// Left as they are on purpose: the look may declare only --egdv- tokens (design-virtual test), lane A, T, v6 and v7 names may only appear inside
// their own lane blocks (design-v2-a, v3-t, v6, v7 tests), and --egd-physics-k also sets connector line thickness and end dots (layout).
const KEPT_FACTORS = ['--egd-ambient-k', '--egd-physics-k', '--egd-stu-k', '--egdv-a-k', '--egdv-t-k', '--egdv-v6-s', '--egdv-v7-k'];
const LANE_NAMES = /--egdv-(?:a|t|v6|v7)-/;

const stripComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '');
function splitTop(str, sep) {
  const out = []; let depth = 0, cur = '';
  for (const ch of str) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map(s => s.trim()).filter(Boolean);
}
/** Flat list of { selectors, decls, media } for a CSS text (one level of @media). */
function parseRules(text) {
  const src = stripComments(text);
  const rules = []; const stack = []; let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      const prelude = src.slice(start, i).trim();
      if (prelude.startsWith('@media')) { stack.push(prelude); start = i + 1; continue; }
      let depth = 1, j = i + 1;
      while (depth && j < src.length) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; }
      const decls = splitTop(src.slice(i + 1, j - 1), ';').map(d => { const k = d.indexOf(':'); return [d.slice(0, k).trim(), d.slice(k + 1).trim().replace(/\s+/g, ' ')]; });
      rules.push({ selectors: splitTop(prelude.replace(/\s+/g, ' '), ','), decls, media: [...stack] });
      i = j - 1; start = j;
    } else if (ch === '}') { stack.pop(); start = i + 1; }
  }
  return rules;
}
function block() {
  const b = css.indexOf(BEGIN); const e = css.indexOf(END);
  assert.ok(b > 0 && e > b, 'CARDEDGE block present');
  return css.slice(b, e + END.length);
}

test('1. Flag registration (default OFF): bridge key only for === "on", real-engine check and off-path list carry it', () => {
  const lines = bridgeSrc.split('\n').map(l => l.trim()).filter(l => l.startsWith('...(') && l.includes(`process.env.${FLAG}`));
  assert.equal(lines.length, 1, 'exactly one capability line');
  assert.equal(lines[0], `...(process.env.${FLAG} === 'on' ? { ${CAP}: true } : {}),`);
  const evalCap = env => vm.runInNewContext(`({ ${lines[0].replace(/,$/, '')} })`, { process: { env } });
  for (const off of [undefined, '', 'off', '0', 'false', 'no', 'disabled', 'ON', '1', 'true', 'yes']) {
    assert.deepEqual({ ...evalCap(off === undefined ? {} : { [FLAG]: off }) }, {}, `${String(off)} lists nothing`);
  }
  assert.deepEqual({ ...evalCap({ [FLAG]: 'on' }) }, { [CAP]: true });
  assert.match(realEngineSrc, new RegExp(`'${FLAG}', // Lane P7CHROME-C \\(임시 이름\\)`));
  assert.ok(offPathTestSrc.includes(`'cardChromeTranslate', '${CAP}', `), 'round m off-path capability list carries the key in order');
  assert.ok(/EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'CARDEDGE'\]/.test(polishTestSrc), 'detail-polish strips the block');
});

function extractFunction(name) {
  const start = surfaceJs.indexOf(`function ${name}(`);
  assert.ok(start > 0, `${name} present`);
  let i = surfaceJs.indexOf('{', start), depth = 0;
  for (; i < surfaceJs.length; i++) { if (surfaceJs[i] === '{') depth++; else if (surfaceJs[i] === '}') { depth--; if (!depth) break; } }
  return surfaceJs.slice(start, i + 1);
}
function fakeRoot() {
  const attrs = new Map(); const writes = [];
  return {
    writes, attrs,
    getAttribute: n => (attrs.has(n) ? attrs.get(n) : null),
    hasAttribute: n => attrs.has(n),
    setAttribute: (n, v) => { writes.push(['set', n, String(v)]); attrs.set(n, String(v)); },
    removeAttribute: n => { writes.push(['remove', n]); attrs.delete(n); },
  };
}

test('2. Screen wiring: no capability = no DOM write; listed = one write, idempotent; unlisted again = removed; both field lists call it', () => {
  const src = extractFunction('bridgeCardEdgeScreenField');
  const root = fakeRoot();
  const fn = vm.runInNewContext(`(${src})`, { document: { documentElement: root } });
  for (const state of [undefined, null, {}, { capabilities: {} }, { capabilities: { [CAP]: false } }, { capabilities: { [CAP]: 'on' } }, { capabilities: { [CAP]: 1 } }]) {
    assert.equal(JSON.stringify(fn(state)), '{}', 'adds no codex key');
  }
  assert.deepEqual(root.writes, [], 'off: zero DOM writes');
  fn({ capabilities: { [CAP]: true } });
  fn({ capabilities: { [CAP]: true } });
  assert.deepEqual(root.writes, [['set', ATTR, '1']], 'on: one write, then idempotent');
  fn({ capabilities: {} });
  assert.deepEqual(root.writes.at(-1), ['remove', ATTR]);
  assert.equal(root.getAttribute(ATTR), null);
  fn({ capabilities: {} });
  assert.equal(root.writes.length, 2, 'off again: no further writes');
  const calls = surfaceJs.split('\n').filter(l => l.includes('bridgeCardEdgeScreenField(bridgeState)') && !l.includes('function bridgeCardEdgeScreenField('));
  assert.equal(calls.length, 2, 'both bridge field lists call it');
  for (const l of calls) assert.match(l.trim(), /^\.\.\.\(typeof bridgeCardEdgeScreenField === 'function' \? bridgeCardEdgeScreenField\(bridgeState\) : \{\}\), \/\/ 임시 이름 \(Lane P7CHROME-C\)/);
  assert.equal(src.split(ATTR).length - 1, 4, 'the function reads/writes only its own attribute (get/set/has/remove)');
  const outsideLines = surfaceJs.replace(src, '').split('\n').filter(l => l.includes(ATTR));
  for (const l of outsideLines) assert.match(l.trim(), /^\/\//, `outside the function the attribute is only named in comments: ${l.trim().slice(0, 80)}`);
});

test('3. Negative control: the block is inert without the attribute, sits in the look end area, and strips to a CSS with no trace of it', () => {
  const text = block();
  const rules = parseRules(text);
  assert.equal(rules.length, 4, `rules parsed (${rules.length})`);
  for (const r of rules) for (const sel of r.selectors) assert.ok(sel.startsWith(SCOPE), `selector gated on look + flag: ${sel}`);
  // placement: after the frozen lines, inside the look, one blank line after the previous V9 block and one before the next V9 block or the look end
  const at = css.indexOf(BEGIN);
  assert.equal(css.slice(at - 2, at), '\n\n');
  assert.ok(/\/\* EGD-DESIGN-V9-[A-Z0-9]+-END \*\/\n\n$/.test(css.slice(0, at)), 'previous V9 block ends right before');
  const tail = css.slice(css.indexOf(END) + END.length);
  assert.match(tail, /^\n\n(?:\/\* EGD-DESIGN-V9-[A-Z0-9]+-BEGIN \*\/|\/\* ==== EGD-DESIGN-VIRTUAL-END ==== \*\/)/, 'next V9 block or the look end follows after one blank line');
  const lookEndAt = css.indexOf(LOOK_END);
  assert.ok(css.indexOf(END) < lookEndAt && !css.slice(css.indexOf(END), lookEndAt).includes('EGD-DESIGN-VIRTUAL-BEGIN'), 'inside the look');
  assert.ok(css.slice(0, at).split('\n').length > 17856, 'after the frozen lines');
  // stripping exactly the way detail-polish test 8 strips leaves nothing of the flag
  const stripped = css.replace(new RegExp(`\\n\\/\\* EGD-DESIGN-V9-CARDEDGE-BEGIN \\*\\/[\\s\\S]*?\\/\\* EGD-DESIGN-V9-CARDEDGE-END \\*\\/\\n`, 'g'), '');
  assert.equal(stripped.length, css.length - text.length - 2);
  for (const needle of [ATTR, '--egdv-ce-k', 'CARDEDGE']) assert.ok(!stripped.includes(needle), `no ${needle} outside the block`);
  // hygiene of the added lines
  assert.ok(!text.includes('\u2014'), 'no em dash');
  assert.ok(!text.includes('!important'), 'no !important');
  assert.doesNotMatch(text, /\/Users\//, 'no personal home path');
  assert.doesNotMatch(text, /@[\w.-]+\.[a-z]{2,}/i, 'no e-mail');
  const values = rules.flatMap(r => r.decls.map(([, v]) => v)).join(' ');
  assert.ok(!/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\bcolor\(srgb/i.test(values), 'no colour literals in values');
});

const UNIFY = '.egd-state-token-unification[data-egd-state-token-unification="1"]';
const CARD = `${SCOPE}${UNIFY} #egd-canvas-layer > .egd-canvas-card[id]:not(.egd-card-fullscreen, .egd-card-collapsed)`;
const RADIUS = 'calc(var(--egd-radius-xl) * var(--egdv-ce-k, 1))';
const RADIUS_INNER = 'calc((var(--egd-radius-xl) - 1px) * var(--egdv-ce-k, 1))';

test('4. ON rules pinned: --egdv-ce-k, talkfx factor and bottom corner radii only; no lane names, no --egd- declarations, no outline, no border', () => {
  const text = block();
  const rules = parseRules(text);
  const declared = rules.flatMap(r => r.decls.map(([p]) => p));
  for (const p of declared) assert.ok(/^--egdv-/.test(p) || /^border-bottom-(?:left|right)-radius$/.test(p), `--egdv- token or bottom corner radius only: ${p}`);
  assert.ok(rules.every(r => r.media.length === 0) && !/@[a-z-]+/i.test(stripComments(text)), 'no at-rule');
  assert.doesNotMatch(stripComments(text), LANE_NAMES, 'lane A, T, v6, v7 token names stay in their lane blocks');
  assert.doesNotMatch(stripComments(text), /\boutline|\bborder-(?:width|style|color)?\s*:|box-shadow/, 'no outline, no border, no box-shadow');
  const viewport = rules.find(r => r.selectors.length === 1 && r.selectors[0] === `${SCOPE} #egd-canvas-viewport`);
  assert.deepEqual(viewport?.decls, [['--egdv-ce-k', 'calc(1 / var(--egd-camera-zoom, 1))']], 'reads the existing camera zoom property');
  const fx = rules.find(r => r.selectors[0] === `${SCOPE} .egd-desk-window.egd-talkfx-pulse`);
  assert.deepEqual(fx?.decls, [['--egdv-fx-s', 'var(--egdv-ce-k, 1)']]);
  const outside = css.replace(text, '');
  assert.ok(/--egdv-fx-s: max\(1, 1 \/ var\(--egd-camera-zoom, 1\)\);/.test(outside), 'talkfx factor still defined on the card');
  const card = rules.find(r => r.selectors.length === 1 && r.selectors[0] === CARD);
  assert.deepEqual(card?.decls, [['border-bottom-left-radius', RADIUS], ['border-bottom-right-radius', RADIUS]]);
  const body = rules.find(r => r.selectors.length === 1 && r.selectors[0] === `${CARD} > :is(.egd-card-body, .egd-chat-card-body, .egd-terminal-body)`);
  assert.deepEqual(body?.decls, [['border-bottom-left-radius', RADIUS_INNER], ['border-bottom-right-radius', RADIUS_INNER]]);
  // the rules these follow are unchanged: same token, same children
  assert.ok(outside.includes(`:root${UNIFY} #egd-canvas-layer .egd-canvas-card:not(.egd-card-fullscreen) {\n  border-radius: var(--egd-stu-radius-shell);\n}`), 'card radius rule unchanged');
  assert.ok(outside.includes(`:root${UNIFY} #egd-canvas-layer .egd-canvas-card:not(.egd-card-fullscreen) > :is(.egd-card-body, .egd-chat-card-body, .egd-terminal-body) {\n  border-radius: 0 0 var(--egd-stu-radius-shell-inner) var(--egd-stu-radius-shell-inner);\n}`), 'body radius rule unchanged');
  assert.ok(outside.includes('--egd-stu-radius-shell: var(--egd-radius-xl);') && outside.includes('--egd-stu-radius-shell-inner: calc(var(--egd-stu-radius-shell) - 1px);'), 'shell radius source tokens unchanged');
  // every max(1, 1/zoom) factor declared on the viewport is deliberately kept (a new one shows up here)
  const viewportFactors = new Set();
  for (const r of parseRules(outside)) {
    if (!r.selectors.some(s => /#egd-canvas-viewport$/.test(s))) continue;
    for (const [p, v] of r.decls) if (p.startsWith('--') && /max\(1, 1 \/ var\(--egd-camera-zoom, 1\)\)/.test(v)) viewportFactors.add(p);
  }
  assert.deepEqual([...viewportFactors].sort(), [...KEPT_FACTORS].sort(), 'viewport shadow factors: all kept');
  assert.ok(declared.every(p => !KEPT_FACTORS.includes(p)), 'kept factors are not declared anywhere in the block');
});

test('5. Screen-pixel arithmetic: the bottom corner radii keep their 100% screen size at 0.25 / 0.4 / 1 / 2; kept shadow factors still follow the zoom above 100%', () => {
  const offK = z => Math.max(1, 1 / z); // the kept factor (max(1, 1/zoom))
  const onK = z => 1 / z; // --egdv-ce-k
  const round = v => Math.round(v * 1000) / 1000;
  const outside = css.replace(block(), '');
  assert.ok(/--egd-radius-xl: 14px;/.test(outside), 'the 14px shell radius');
  for (const z of [0.25, 0.4, 1, 2]) {
    assert.equal(round(14 * onK(z) * z), 14, `outer bottom radius at ${z}x is 14px on screen with the flag`);
    assert.equal(round((14 - 1) * onK(z) * z), 13, `inner bottom radius at ${z}x is 13px on screen with the flag`);
    if (z !== 1) assert.notEqual(round(14 * z), 14, `outer bottom radius at ${z}x without the flag follows the zoom`);
    for (const len of [1, 3, 10, 24]) assert.equal(round(len * offK(z) * z), z > 1 ? round(len * z) : len, `kept shadow length ${len}px at ${z}x`);
  }
});
