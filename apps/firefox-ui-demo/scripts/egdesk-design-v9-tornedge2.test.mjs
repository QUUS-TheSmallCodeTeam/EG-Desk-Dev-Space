// Round p batch 7 (lane TORNEDGE2; user 12-02, P7, P17). The Board room's member-history partial fact gets the same torn edge at the top of the log
// (attribute on the log, TORNEDGE's CSS rule reused), its sentence row is kept in the DOM but not painted. Look off is byte-identical to base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '67c95450', LANE = process.env.EGD_TORNEDGE2_COMMIT || '2f940f2e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const show = (rev, rel) => { try { return execGitSyncCached(['show', `${rev}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const BEGIN = '/* EGD-DESIGN-V9-TORNEDGE2-BEGIN */', END = '/* EGD-DESIGN-V9-TORNEDGE2-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const jsSection = (src, name) => { const a = src.indexOf(`EGD-DESIGN-V9-${name}-JS-BEGIN`), b = src.indexOf(`EGD-DESIGN-V9-${name}-JS-END`); return src.slice(src.lastIndexOf('\n', a) + 1, src.indexOf('\n', b) + 1); };

test('one block, inside the look, before REVEAL (other V9 blocks may sit between); root class; no words', () => {
  assert.ok(begin > css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====') && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-TORNEDGE2').length - 1, 2);
  assert.ok(end < css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */'));
  assert.equal(css.slice(end + END.length, css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '');
  const selectors = [...bare.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(selectors.length >= 1);
  for (const s of selectors) assert.ok(s.startsWith(':root.egd-design-virtual'), s);
  assert.doesNotMatch(bare, /[가-힣]|content:|display: none|visibility|!important|animation|transition/);
});

test('row not painted under the look; words stay in the DOM; the torn-edge rule of TORNEDGE is reused untouched', () => {
  assert.match(bare, /p\[data-testid="chat-board-member-history-partial"\]\[data-egd-gap="partial"\] \{\s*height: 0;\s*padding-block: 0;\s*margin-block: 0;\s*overflow: hidden;\s*\}/);
  assert.ok(js.includes("'이 방의 멤버 답변 기록을 모두 불러오지 못했습니다. 표시된 대화는 유지됩니다.'"));
  assert.match(css, /\.egd-codex-messages\[data-egd-gap="partial"\]::before \{/);
  const hook = js.split('\n').filter(l => l.includes('typeof markMemberHistoryGap'));
  assert.equal(hook.length, 1); assert.match(hook[0], /typeof markMemberHistoryGap === 'function'/);
});

test('JS: attribute only when the member-history row is present; no tooltip; look off writes nothing', () => {
  const fn = jsSection(js, 'TORNEDGE2').match(/function markMemberHistoryGap[\s\S]*?\n  \}\n/)[0];
  const run = (lookOn, hasRow, preMarked) => {
    const log = { dataset: preMarked ? { egdGap: 'partial' } : {}, title: '' }, row = { dataset: {}, title: '' };
    const conversation = { querySelector: (s) => s === ':scope > [data-testid="chat-board-member-history-partial"]' ? (hasRow ? row : null) : s === ':scope > .egd-codex-messages' ? log : null };
    new Function('designLookOn', `${fn}\nmarkMemberHistoryGap(arguments[1]);`)(() => lookOn, conversation);
    return { log, row };
  };
  const on = run(true, true);
  assert.equal(on.log.dataset.egdGap, 'partial'); assert.equal(on.row.dataset.egdGap, 'partial'); assert.equal(on.log.title, ''); assert.equal(on.row.title, '');
  assert.equal(run(true, true, true).log.dataset.egdGap, 'partial', 'already marked by the local-history path: same value, nothing doubles');
  assert.equal(run(true, false).log.dataset.egdGap, undefined, 'no row, no attribute');
  const off = run(false, true); assert.equal(off.log.dataset.egdGap, undefined); assert.equal(off.row.dataset.egdGap, undefined);
});

test('off identity: lane commit vs base, outside the marked ranges and the hook line', (t) => {
  const bc = show(BASE, CSS_REL), bj = show(BASE, JS_REL), lc = show(LANE, CSS_REL), lj = show(LANE, JS_REL);
  if (!bc || !bj || !lc || !lj) { t.skip('base or lane commit not in this checkout'); return; }
  const lb = lc.indexOf(BEGIN);
  assert.ok(lb >= 0);
  assert.ok(lc.replace(lc.slice(lb, lc.indexOf(END) + END.length) + '\n\n', '') === bc, 'css outside the block equals base');
  const sec = jsSection(lj, 'TORNEDGE2');
  const stripped = lj.replace(sec, '').split('\n').filter(l => !l.includes('typeof markMemberHistoryGap')).join('\n');
  assert.ok(stripped === bj, 'surface js outside the section and the hook line equals base');
});

test('hygiene: no em dash, no personal path in the added parts', () => {
  for (const text of [block, jsSection(js, 'TORNEDGE2')]) assert.doesNotMatch(text, /\u2014|\/Users\/[A-Za-z0-9._-]+/);
});
