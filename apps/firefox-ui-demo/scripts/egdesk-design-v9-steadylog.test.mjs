// Round n design ninth pass (lane STEADYLOG; philosophy P13, P14). Holds: (1) the V9-STEADYLOG CSS block is one marked block inside
// the look, before REVEAL, every selector under the root class; (2) with the look on the row of the three short states takes no
// room in the pane when it follows the log (fixed height, pulled up by the same amount) and the log keeps that much bottom space;
// (3) no other state row is named, and the words are never removed (clipped only, and only while motion is allowed);
// (4) look off: outside the marked block the lane commit equals the base commit, and the lane changed the stylesheet only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = '2ccedf6e', LANE_COMMIT = '15e8356e';
const CSS_REL = 'overlay/CSS/eg-desk-surface.uc.css', JS_REL = 'overlay/JS/eg-desk-surface.uc.js';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read(CSS_REL), js = read(JS_REL);
const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const BEGIN = '/* EGD-DESIGN-V9-STEADYLOG-BEGIN */', END = '/* EGD-DESIGN-V9-STEADYLOG-END */';
const REVEAL = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const ROOT = ':root.egd-design-virtual';
const ROW = '[data-testid="chat-run-status"]';
const SHORT = ':is([data-status="restoring"], [data-status="submitting"], [data-status="preparing-input"])';
const LOG = `${ROOT} .egd-codex-conversation-pane:not([data-task-answer-space="true"]) > .egd-codex-messages`;
const BAND = `${ROOT} .egd-codex-conversation-pane > .egd-codex-messages + ${ROW}${SHORT}`;
const SHAPE = `${ROOT}:not([data-egd-motion="reduce"]) .egd-codex-conversation-pane > ${ROW}[data-status="restoring"]`;
const decls = body => Object.fromEntries(body.split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf(':'); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; }));
const keyframes = [...bare.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ name: m[1], body: m[2] }));
const noFrames = bare.replace(/@keyframes\s+[\w-]+\s*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const media = [...noFrames.matchAll(/@media\s*([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map(m => ({ query: m[1].trim(), body: m[2] }));
const plainText = noFrames.replace(/@media\s*[^{]+\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '');
const rulesOf = text => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ selector: m[1].trim(), decls: decls(m[2]) }));
const plain = rulesOf(plainText), inMedia = media.flatMap(m => rulesOf(m.body));
const only = (list, selector) => { const hit = list.filter(r => r.selector === selector); assert.equal(hit.length, 1, selector); return hit[0].decls; };
const gitFile = (commit, rel) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

test('v9 steadylog is one marked block inside the look, before REVEAL', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split('EGD-DESIGN-V9-STEADYLOG').length - 1, 2, 'the name appears only in the two markers');
  assert.ok(begin > css.indexOf(LOOK_BEGIN) && end < css.indexOf(LOOK_END), 'inside the look');
  assert.ok(css.indexOf(REVEAL) > end, 'before REVEAL');
  assert.equal(css.indexOf(REVEAL, css.indexOf(REVEAL) + 1), -1);
  assert.ok(readCssRules(block).length >= 4);
});

test('every selector sits under the root class and names only the log and the short state row', () => {
  assert.equal(plain.length, 4); assert.equal(inMedia.length, 4);
  assert.deepEqual(media.map(m => m.query), ['(prefers-reduced-motion: no-preference)']);
  for (const { selector } of [...plain, ...inMedia]) {
    assert.ok(selector.startsWith(`${ROOT} `) || selector.startsWith(`${ROOT}:not([data-egd-motion="reduce"]) `), selector);
    assert.ok(!selector.includes(',') || selector.includes(SHORT), selector);
    assert.ok(!selector.slice(ROOT.length).includes(':root'), selector);
    assert.ok(selector === LOG || selector.includes(` > ${ROW}`) || selector.includes(` + ${ROW}`), selector);
  }
  for (const { selector } of plain.filter(r => r.selector !== LOG)) assert.ok(selector.startsWith(BAND), selector);
  for (const { selector } of inMedia) assert.ok(selector.startsWith(SHAPE), selector);
  // Running, waiting, failed, stopped, resting and quiet rows keep their own rules.
  assert.deepEqual([...new Set([...bare.matchAll(/data-status="([^"]+)"/g)].map(m => m[1]))].sort(), ['preparing-input', 'restoring', 'submitting']);
  // The row is named by its test id alone: receipt and notice lines share the class, and no rule here may reach them.
  assert.doesNotMatch(bare, /\.egd-codex-run-status/);
  assert.equal(js.split("testid: 'chat-run-status'").length - 1, 1, 'one row carries the test id');
  assert.doesNotMatch(bare, /data-rest|data-quiet|chat-receipts|chat-membrain-ontology|egd-codex-notices/);
  assert.doesNotMatch(bare, /!important|display:\s*none|visibility|opacity|transition|egd-design-(?!virtual)/);
  assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\b(?:white|black|gray|grey)\b(?!-)/i, 'no colour literal');
  assert.doesNotMatch(bare, /content:\s*"[^"]/, 'no new words');
  for (const token of bare.match(/var\(--[\w-]+/g)) assert.match(token, /^var\(--egdv?-/);
  for (const token of new Set(bare.match(/--egdv?-[\w-]+/g))) assert.ok(css.replace(block, '').includes(`${token}:`), `${token} is an existing token`);
});

test('the short state row takes no room in the pane and the log keeps that much bottom space', () => {
  assert.deepEqual(only(plain, LOG), { 'padding-block-end': '28px' });
  const band = only(plain, BAND);
  assert.deepEqual(band, {
    position: 'relative', 'z-index': '1', 'box-sizing': 'border-box', 'flex-wrap': 'nowrap', height: '28px', 'min-height': '28px',
    'margin-block': '-28px 0', 'padding-block': '0', overflow: 'hidden', background: 'var(--egd-chat-room)',
  });
  // Height minus the pull-up is zero: the log's height does not change when the row comes or goes.
  assert.equal(parseInt(band.height, 10) + parseInt(band['margin-block'], 10), 0);
  assert.equal(parseInt(only(plain, LOG)['padding-block-end'], 10), parseInt(band.height, 10), 'the reserved space is the height of the row');
  assert.deepEqual(only(plain, `${BAND} > span`), { overflow: 'hidden', 'overflow-wrap': 'normal', 'text-overflow': 'ellipsis', 'white-space': 'nowrap' });
  const button = only(plain, `${BAND} > button`);
  assert.deepEqual(button, { 'min-height': '24px', 'padding-block': '1px' });
  assert.ok(parseInt(button['min-height'], 10) <= parseInt(band.height, 10));
  // A row that follows a notice line is not laid over it: the band needs the log right before it.
  assert.ok(BAND.includes('> .egd-codex-messages + '));
});

test('checking a conversation: a sweeping line, the words clipped (not removed), only while motion is allowed', () => {
  const row = only(inMedia, SHAPE);
  assert.equal(parseInt(row.height, 10) + parseInt(row['margin-block'], 10), 0);
  assert.equal(row['min-height'], row.height);
  assert.equal(row.background, 'transparent'); assert.equal(row['pointer-events'], 'none');
  const words = only(inMedia, `${SHAPE} > span`);
  assert.deepEqual(words, { position: 'absolute', width: '1px', height: '1px', margin: '-1px', padding: '0', overflow: 'hidden', 'clip-path': 'inset(50%)', 'white-space': 'nowrap' });
  const button = only(inMedia, `${SHAPE} > button`);
  assert.equal(button['pointer-events'], 'auto'); assert.equal(button.background, 'var(--egd-chat-room)');
  const line = only(inMedia, `${SHAPE}::after`);
  assert.equal(line.content, '""'); assert.equal(line.height, '2px'); assert.equal(line.position, 'absolute');
  assert.equal(line['animation-name'], 'egdv-steadylog-sweep'); assert.equal(line['animation-duration'], 'calc(var(--egdv-dur) * 6)');
  assert.deepEqual(keyframes.map(k => k.name), ['egdv-steadylog-sweep']);
  assert.match(keyframes[0].body, /background-position/); assert.doesNotMatch(keyframes[0].body, /transform|height|margin|padding|top|bottom/);
  // No animation and no clipped words outside the motion-allowed media rule.
  assert.doesNotMatch(plainText, /animation|clip-path|::after/);
  // The words the row carries are still written by the surface (the accessible name of the line).
  for (const words of ['대화 상태 확인 중', '요청 보내는 중', '첨부 캡처 준비 중 · 아직 전송하지 않음']) assert.ok(js.includes(`'${words}'`), words);
  assert.match(js, /class: 'egd-codex-run-status', role: 'status', 'aria-live': 'polite',\n\s+data: \{ testid: 'chat-run-status', status,/);
});

test('the surface script has no steadylog section (paint only)', () => {
  assert.ok(!js.includes('STEADYLOG'));
});

test('look off: outside the marked block the lane commit equals the base commit', t => {
  const base = gitFile(BASE_COMMIT, CSS_REL), lane = gitFile(LANE_COMMIT, CSS_REL);
  if (base === null || lane === null) return t.skip('commits not in this clone');
  const b = lane.indexOf(BEGIN), e = lane.indexOf(END);
  assert.ok(b > 0 && e > b);
  assert.equal(lane.slice(b, e + END.length), block, 'the block is the one the lane committed');
  assert.equal(lane.slice(0, b) + lane.slice(e + END.length).replace(/^\n\n/, ''), base);
  assert.equal(gitFile(LANE_COMMIT, JS_REL), gitFile(BASE_COMMIT, JS_REL), 'the lane did not touch the surface script');
  const changed = execFileSync('git', ['diff', '--name-only', BASE_COMMIT, LANE_COMMIT], { cwd: appDir, encoding: 'utf8' }).trim().split('\n');
  assert.deepEqual(changed.map(f => path.basename(f)), ['eg-desk-surface.uc.css']);
});
