// Round n design ninth pass (lane RCPTGAP; critique 2 #1, philosophy P2 quiet receipt, P5). Holds: (1) the V9-RCPTGAP CSS block is
// one marked block, after FOCUSHEAD, right before the end of the look (later v9 blocks may follow), every selector under the root
// class and inside the receipts block (data-testid="chat-receipts"); (2) lines sit 2 to 4px apart in the small secondary ink of
// the time line, and the block keeps the bubble-to-suggestions distance; (3) no other state row (running, failed, the row above
// the input) is named, and their rules equal the base commit; (4) look off: outside the marked range the lane commit equals
// the base commit, and the lane changed the stylesheet only.
import test from 'node:test';
import { undo180 } from './egdesk-design-undo-tokens180.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { placeReceipts } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '4a5fb5dd', LANE_COMMIT = 'd5b6bc4a';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css';
const css = undo180(readFileSync(path.join(appDir, CSS_REL), 'utf8').replace(/\r\n/g, '\n'));
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-RCPTGAP-BEGIN */', END = '/* EGD-DESIGN-V9-RCPTGAP-END */';
const PREV_END = '/* EGD-DESIGN-V9-FOCUSHEAD-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const ROOT = ':root.egd-design-virtual';
const BLOCK = `${ROOT} .egd-codex-message-stack > .egd-codex-receipts[data-testid="chat-receipts"]`;
const LINE = `${BLOCK} > .egd-codex-run-status`;
const decls = body => Object.fromEntries(body.split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; }));
const media = [...bare.matchAll(/@media([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ query: m[1].trim(), body: m[2] }));
const plainText = media.reduce((text, m) => text.replace(m.body, ''), bare).replace(/@media[^{]+\{\s*\}/g, '');
const read = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), decls: decls(m[2]) }));
const plain = read(plainText), inMedia = media.flatMap(m => read(m.body));
const only = (list, selector) => { const hit = list.filter(r => r.selector === selector); assert.equal(hit.length, 1, selector); return hit[0].decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};
const V9 = /\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g;

test('v9 rcptgap is one marked block after FOCUSHEAD, before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-RCPTGAP').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end < css.indexOf(LOOK_END));
  assert.equal(css.slice(css.indexOf(PREV_END) + PREV_END.length, begin).replace(V9, '').trim(), '', 'nothing but v9 blocks between FOCUSHEAD and this block');
  assert.equal(css.slice(end + END.length, css.indexOf(LOOK_END)).replace(V9, '').trim(), '', 'nothing but later v9 blocks follows it inside the look');
  assert.equal(css.indexOf(LOOK_END, css.indexOf(LOOK_END) + 1), -1);
});

test('every selector sits under the root class and inside the receipts block; no other state row is named', () => {
  assert.equal(plain.length, 2); assert.equal(inMedia.length, 1);
  assert.ok(readCssRules(block).length >= 2);
  for (const { selector } of [...plain, ...inMedia]) {
    assert.ok(selector.startsWith(`${BLOCK}`) && !selector.includes(','), selector);
    assert.ok(!selector.slice(ROOT.length).includes(':root'), selector);
    if (selector.includes('.egd-codex-run-status')) assert.ok(selector.indexOf('[data-testid="chat-receipts"] > ') < selector.indexOf('.egd-codex-run-status'), selector);
  }
  assert.doesNotMatch(bare, /data-status|data-rest|data-quiet|data-state|chat-membrain-ontology|egd-codex-notices|egd-codex-conversation-pane|\bbutton\b|\bp\./);
  assert.doesNotMatch(bare, /!important|transition|animation|visibility|opacity|display:\s*none|pointer-events|egd-design-(?!virtual)/);
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b/i, 'no colour literal');
  assert.deepEqual(media.map(m => m.query), ['(prefers-contrast: more), (forced-colors: active)']);
});

test('look on: lines 2 to 4px apart, small secondary ink like the time line, bubble-to-suggestions distance around the block', () => {
  const group = only(plain, BLOCK);
  assert.deepEqual(group, { display: 'flex', 'flex-direction': 'column', 'align-items': 'stretch', gap: '3px', margin: '8px 0 0', padding: '0' });
  const gap = Number.parseFloat(group.gap); assert.ok(gap >= 2 && gap <= 4);
  const line = only(plain, LINE);
  assert.deepEqual(line, { 'min-height': '0', padding: '0 11px', background: 'transparent', color: 'var(--egd-on-surface-variant)', 'font-size': '11px', 'line-height': '1.5' });
  assert.deepEqual(only(inMedia, LINE), { color: 'var(--egd-on-surface)' });
  // What the numbers stand on (rules outside the look): the time line's size and ink, the suggestion row's own top margin, the bubble's side padding.
  assert.match(css, /\n\.egd-codex-message-time \{ font-size: 11px; color: var\(--egd-on-surface-variant\); \}/);
  assert.match(css, /\n\.egd-codex-result-chips \{ gap: 6px; margin-top: 8px; \}/);
  assert.match(css, /\n\.egd-codex-bubble \{ padding: 9px 11px; /);
  assert.match(css, /\n\.egd-codex-message-stack \{ gap: 5px; \}/);
});

test('the rule meets what the surface draws: one line or three, each a state row directly inside the block, the block directly inside the stack', () => {
  const el = (tag, props = {}, ...children) => ({ tag, cls: props.class, data: props.data || {}, children });
  for (const count of [1, 3]) {
    const stack = { kids: [], firstChild: null, insertBefore(node) { node.parentNode = stack; stack.kids.push(node); } };
    const made = placeReceipts(stack, Array.from({ length: count }, (_, i) => ({ testid: 'chat-membrain-receipt', text: `t${i}`, state: 'recorded' })), { el, answerId: 'a1' });
    assert.equal(made.parentNode, stack);
    assert.equal(made.cls, 'egd-codex-receipts'); assert.equal(made.data.testid, 'chat-receipts'); assert.equal(made.data.count, String(count));
    assert.equal(made.children.length, count);
    for (const row of made.children) { assert.equal(row.cls, 'egd-codex-run-status'); assert.equal(row.children.length, 1); assert.equal(row.children[0].tag, 'span'); }
  }
});

test('other state rows are untouched: the rules of the running, failed and above-the-input rows equal the base commit', t => {
  const base = gitFile(BASE_COMMIT, CSS_REL);
  if (!base) return t.skip('base commit not in this checkout');
  const lines = src => src.split('\n').filter(line => line.includes('.egd-codex-run-status') && !line.includes('[data-testid="chat-receipts"]')
    && !line.includes('.egd-chat-project-where')); // the folder a request ran in stands under this line when the keyboard is on it: a line of its own, not a row's rule
  assert.deepEqual(lines(css.slice(0, begin) + css.slice(end + END.length)), lines(base));
  const cut = (src, a, b) => { const from = src.indexOf(a), to = src.indexOf(b, from); assert.ok(from > 0 && to > from, a); return src.slice(from, to); };
  for (const [a, b] of [['\n.egd-codex-run-status {\n  flex: 0 0 auto;', '\n/* B32:'], ['\n.egd-codex-run-status[data-status="submitting"],', '\n.egd-codex-run-status[data-status="failed"],'],
    ['\n.egd-codex-run-status[data-status="failed"],', '}\n'], ['/* EGD-DESIGN-V9-STATUS-BEGIN', '/* EGD-DESIGN-V9-STATUS-END */'], ['\n:root.egd-design-virtual .egd-codex-run-status[data-testid="chat-membrain-ontology"] {', '}\n']]) {
    assert.equal(cut(css, a, b), cut(base, a, b), a);
  }
});

test('with the look off nothing applies: the lane commit changed the stylesheet only, and outside the marked range it equals the base commit', t => {
  const base = gitFile(BASE_COMMIT, CSS_REL), lane = gitFile(LANE_COMMIT, CSS_REL);
  if (!base || !lane) return t.skip('base or lane commit not in this checkout');
  assert.equal(base.includes('RCPTGAP'), false);
  const from = lane.indexOf(BEGIN), to = lane.indexOf(END) + END.length;
  assert.ok(from > 0 && to > from);
  assert.equal(lane.slice(to, to + 2), '\n\n');
  assert.equal(lane.slice(0, from) + lane.slice(to + 2), base, 'the lane commit minus its block is the base file, byte for byte');
  for (const m of lane.slice(from, to).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?:^|[}{])\s*([^{}@]+)\{/g)) assert.ok(m[1].trim().startsWith(`${ROOT} `), m[1]);
  const names = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, LANE_COMMIT], { cwd: appDir, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(names, [`apps/firefox-ui-demo/${CSS_REL}`], 'no surface or module change: with the look off the root class is absent, so no rule of the block matches');
  // Range comparison on the moving tree: the look range without v9 blocks the base does not have.
  const range = src => src.slice(src.indexOf(LOOK_BEGIN), src.indexOf(LOOK_END) + LOOK_END.length);
  const known = new Set([...range(base).matchAll(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN/g)].map(m => m[1]));
  const dropNew = src => src.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\/\n\n/g, (all, name) => known.has(name) ? all : '');
  assert.equal(dropNew(range(css)), range(base));
});
