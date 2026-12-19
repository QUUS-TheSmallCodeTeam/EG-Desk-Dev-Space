// Round p batch 6 (lane TORNEDGE; user 12-02, Desk experience, P5, P7, P17). The partial-history fact is a torn paper edge at the TOP of the log
// (CSS only, inside the log's own padding), the bottom dashed line no longer paints, words stay in the DOM, look off is byte-identical to base.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The lane's own commit, pinned (after the merge HEAD carries other lanes); the merge on int/n then dropped the tooltip on the whole log.
const BASE = 'e1f78e77', LANE = process.env.EGD_TORNEDGE_COMMIT || '03bab2d8';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const show = (rev, rel) => { try { return execGitSyncCached(['show', `${rev}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); } catch { return null; } };
const BEGIN = '/* EGD-DESIGN-V9-TORNEDGE-BEGIN */', END = '/* EGD-DESIGN-V9-TORNEDGE-END */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const jsSection = (src, name) => { const a = src.indexOf(`EGD-DESIGN-V9-${name}-JS-BEGIN`), b = src.indexOf(`EGD-DESIGN-V9-${name}-JS-END`); return src.slice(src.lastIndexOf('\n', a) + 1, src.indexOf('\n', b) + 1); };

test('one block, inside the look, before REVEAL (other V9 blocks may sit between); selectors under the root class; tokens only; no words', () => {
  assert.ok(begin > css.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====') && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-TORNEDGE-').length - 1, 2);
  assert.ok(end < css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */'));
  assert.equal(css.slice(end + END.length, css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')).replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '');
  const selectors = [...bare.matchAll(/(?:^|[{}])\s*([^{}@]+)\{/g)].map(m => m[1].trim()).filter(Boolean);
  assert.ok(selectors.length >= 4);
  for (const s of selectors) assert.ok(s.startsWith(':root.egd-design-virtual'), s);
  assert.doesNotMatch(bare, /[가-힣]/);
  assert.doesNotMatch(bare, /content: "[^"]/, 'no words');
  assert.doesNotMatch(bare, /display: none|visibility|!important|animation|transition/);
  assert.doesNotMatch(bare.replace(/var\(--[a-z0-9-]+\)/g, ''), /#[0-9a-f]{3,8}\b|rgba?\(/i, 'tokens only');
});

test('torn edge: an overlay at the top of the log, zig-zag from gradients, inside the log padding, pushes nothing', () => {
  assert.match(bare, /\.egd-codex-messages\[data-egd-gap="partial"\] \{\s*position: relative;\s*\}/);
  const m = bare.match(/\.egd-codex-messages\[data-egd-gap="partial"\]::before \{([^}]*)\}/);
  assert.ok(m, 'torn edge rule exists');
  assert.match(m[1], /position: absolute;/); assert.match(m[1], /inset-block-start: 0;/); assert.match(m[1], /pointer-events: none;/);
  const h = Number(m[1].match(/height: (\d+)px/)[1]);
  assert.ok(h >= 8 && h <= 10 && h <= 18, 'about 8-10px, inside the 18px top padding of the log');
  assert.equal((m[1].match(/linear-gradient\(/g) || []).length, 2, 'two opposed gradients make the zig-zag');
  assert.match(m[1], /var\(--egd-outline\)/);
  assert.match(css, /\.egd-codex-messages \{[^}]*padding: 18px 18px 22px;/, 'the existing top padding it sits in');
});

test('bottom dashed line no longer paints; the row stays in the accessible tree', () => {
  assert.match(bare, /p\[data-testid="chat-local-history-coverage"\]\[data-egd-gap="partial"\]::before \{\s*content: none;\s*\}/);
  assert.match(bare, /p\[data-testid="chat-local-history-coverage"\]\[data-egd-gap="partial"\] \{\s*height: 0;\s*padding-block: 0;\s*overflow: hidden;\s*\}/);
  assert.ok(js.includes("'로컬 기록 일부를 확인하지 못했습니다. 표시된 대화는 유지됩니다.'"), 'the words stay in the DOM');
});

test('JS: the attribute lands on the log only where SHOWNOTTELL2 decides; look off writes nothing', () => {
  const fn = jsSection(js, 'SHOWNOTTELL2').match(/function markHistoryGap[\s\S]*?\n  \}\n/)[0];
  const make = (rest) => {
    const log = { dataset: {}, title: '' };
    const row = { dataset: { testid: 'chat-local-history-coverage', ...(rest ? { rest } : {}) }, textContent: 'SENTENCE', title: '' };
    const conversation = { lastElementChild: row, querySelector: (s) => s === ':scope > .egd-codex-messages' ? log : null };
    return { log, row, conversation };
  };
  const run = (lookOn, status, rest) => {
    const o = make(rest);
    new Function('designLookOn', 'lastConversationRow', `${fn}\nmarkHistoryGap(arguments[2], arguments[3]);`)(
      () => lookOn, (c, id) => c.lastElementChild?.dataset?.testid === id ? c.lastElementChild : null, o.conversation, { localHistoryCoverage: { status } });
    return o;
  };
  const p = run(true, 'partial');
  assert.equal(p.log.dataset.egdGap, 'partial'); assert.equal(p.log.title, '', 'no tooltip over the whole log'); assert.equal(p.row.textContent, 'SENTENCE');
  assert.equal(run(true, 'unknown').log.dataset.egdGap, 'partial', 'unknown with a row that is not local-only (reasons) is marked');
  assert.equal(run(false, 'partial').log.dataset.egdGap, undefined, 'look off: read only');
  assert.equal(run(false, 'partial').log.title, '');
  assert.equal(run(true, 'complete').log.dataset.egdGap, undefined);
  assert.equal(run(true, 'unknown', 'local-only').log.dataset.egdGap, undefined);
});

test('off identity: lane commit vs base, outside the marked ranges and hook lines', (t) => {
  const bc = show(BASE, CSS_REL), bj = show(BASE, JS_REL), lc = show(LANE, CSS_REL), lj = show(LANE, JS_REL);
  if (!bc || !bj || !lc || !lj) { t.skip('base or lane commit not in this checkout'); return; }
  if (!lc.includes(BEGIN)) { t.skip('lane commit not made yet'); return; }
  assert.ok(lc.replace(lc.slice(lc.indexOf(BEGIN), lc.indexOf(END) + END.length) + '\n\n', '') === bc, 'css outside the block equals base');
  const sec = jsSection(lj, 'SHOWNOTTELL2'), bsec = jsSection(bj, 'SHOWNOTTELL2');
  assert.ok(lj.replace(sec, '') === bj.replace(bsec, ''), 'surface js outside the SHOWNOTTELL2 section equals base');
  const added = sec.split('\n').filter(l => !bsec.split('\n').includes(l));
  assert.ok(added.every(l => /egdGap|V9-TORNEDGE|const log = /.test(l)), added.join('\n'));
});

test('hygiene: no em dash, no personal path in the added parts', () => {
  for (const text of [block, jsSection(js, 'SHOWNOTTELL2')]) assert.doesNotMatch(text, /\u2014|\/Users\/[A-Za-z0-9._-]+/);
});
