// Round n design ninth pass (lane TOPBAR, critique n #11). CSS only. Holds: (1) the V9-TOPBAR block is one marked block,
// the last one inside the look, every selector under the root class and the top bar; (2) what rests out of sight is only
// the quiet record time and a CPU or memory ring with no measurement; a failed record, its retry, the '저장 안 됨' badge,
// Save, measured rings and the drive and network glyphs are never matched; (3) pointing at the bar (or keyboard focus)
// brings them back, and nothing is removed from layout; (4) '복구 기록' is told apart from '저장된 Board 열기';
// (5) no new words; (6) outside the block the lane commit equals the base (look off: same bytes, same screen).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import * as RecordStatus from '../overlay/resources/EGDeskRecordStatus.sys.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE_COMMIT = 'b16780b5';
// Other lanes change the same files after the merge, so "outside the block equals the base" is proved from this lane's own commit.
const LANE_COMMIT = '92f98090';
const read = rel => readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');
const css = read('overlay/CSS/eg-desk-surface.uc.css'), js = read('overlay/JS/eg-desk-surface.uc.js');
const BEGIN = '/* EGD-DESIGN-V9-TOPBAR-BEGIN', END = '/* EGD-DESIGN-V9-TOPBAR-END */', LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const begin = css.indexOf(BEGIN), end = css.indexOf(END);
const block = css.slice(begin, end + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...bare.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map(m => ({ selectors: m[1].trim().split(/,\s*\n/).map(s => s.trim()), body: m[2] }))
  .filter(rule => !rule.selectors[0].startsWith('('));
const selectors = rules.flatMap(rule => rule.selectors);
const hiding = rules.filter(rule => /opacity:\s*0\s*;/.test(rule.body)).flatMap(rule => rule.selectors);
const gitFile = (rel, commit) => {
  try { return execGitSyncCached(['show', `${commit}:./${rel}`], { cwd: appDir, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n'); }
  catch { return null; }
};

test('v9 top bar is one marked block, after every other v9 block, right before the end of the look', () => {
  assert.ok(begin > 0 && end > begin);
  assert.equal(css.split(BEGIN).length, 2); assert.equal(css.split(END).length, 2);
  assert.ok(begin > css.indexOf('/* EGD-DESIGN-V8-END */'), 'after v8');
  assert.ok(end < css.indexOf(LOOK_END), 'inside the look');
  assert.ok(selectors.length >= 5);
  for (const selector of selectors) assert.ok(selector.startsWith(':root.egd-design-virtual #egd-desk-rail'), selector);
  assert.doesNotMatch(bare, /!important|display:\s*none|visibility/, 'nothing leaves layout, nothing is forced');
  assert.ok(readCssRules(block).length >= 5);
});

test('only the quiet record time and an unmeasured CPU or memory ring rest out of sight', () => {
  assert.equal(hiding.length, 2);
  const [record, ring] = hiding;
  assert.match(record, /> \.egd-rail-record-status\[data-state="saved"\]$/);
  assert.match(ring, /> \.egd-resource-button:has\(> \.egd-resource-unmeasured:is\(\.egd-resource-cpu, \.egd-resource-memory\)\):not\(\[aria-expanded="true"\]\)$/);
  // Facts are never matched by any rule of the block.
  assert.doesNotMatch(bare, /failed|egd-rail-dirty-badge|egd-rail-record-retry|egd-rail-save-btn|egd-rail-restore-btn|egd-rail-close-agenda-btn|egd-resource-disk|egd-resource-network/);
  for (const selector of selectors.filter(s => s.includes('egd-rail-record-status'))) assert.match(selector, /\.egd-rail-record-status\[data-state="saved"\]/, selector);
  for (const selector of selectors.filter(s => s.includes('egd-resource'))) assert.match(selector, /\.egd-resource-unmeasured:is\(\.egd-resource-cpu, \.egd-resource-memory\)/, selector);
});

test('the states the surface writes: only a good record is "saved"; a failure and "nothing yet" are other states', () => {
  const saved = RecordStatus.nextRecordStatus(RecordStatus.RECORD_STATUS_INITIAL, { saved: true, at: 1_800_000_000_000 });
  assert.equal(RecordStatus.recordStatusView(saved).state, 'saved');
  assert.match(RecordStatus.recordStatusView(saved).text, /^이 컴퓨터에 기록됨 \d\d:\d\d$/);
  const failed = RecordStatus.recordStatusView(RecordStatus.nextRecordStatus(saved, { saved: false }));
  assert.equal(failed.state, 'failed'); assert.equal(failed.retry, true); assert.equal(failed.text, '기록 실패');
  assert.equal(RecordStatus.recordStatusView(RecordStatus.RECORD_STATUS_INITIAL).state, 'none');
  assert.match(js, /status\.dataset\.state = view\.state;/);
  // The badge and the retry button are not inside what rests: the badge is in the switcher, the retry shows only when failed.
  assert.match(js, /el\('span', \{ class: 'egd-rail-dirty-badge', hidden: !state\.agenda\.dirty \}, '저장 안 됨'\),\n\s+el\('span', \{ class: 'egd-rail-chevron' \}/);
  assert.match(js, /status\.querySelector\('\.egd-rail-record-retry'\)\.hidden = !view\.retry;/);
});

test('a good record says nothing, also under the pointer; a failed one is not touched by that rule', () => {
  const polish = css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */'));
  const naming = readCssRules(polish).filter(rule => rule.selectors.some(selector => selector.includes('egd-rail-record-status')));
  assert.deepEqual(naming.map(rule => [rule.selectors, rule.declarations, rule.media]),
    [[[':root.egd-design-virtual #egd-desk-rail .egd-rail-left > .egd-rail-record-status[data-state="saved"]'], [['display', 'none']], []]]);
});

test('pointing at the bar, keyboard focus or an open popup brings them back', () => {
  const [record, ring] = hiding;
  assert.ok(record.startsWith(':root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-rail-left:not(:focus-within) > '), record);
  assert.ok(ring.startsWith(':root.egd-design-virtual #egd-desk-rail:not(:hover) .egd-resource-gadget:not(:focus-within) > '), ring);
  // The structure those selectors lean on.
  assert.match(js, /const left = el\('div', \{ class: 'egd-rail-section egd-rail-left' \},/);
  assert.match(js, /el\('span', \{ class: `egd-resource-ring egd-resource-\$\{spec\.id\} egd-resource-unmeasured`/);
  assert.match(js, /buttons\.set\(spec\.id, button\);\n\s+gadget\.appendChild\(button\);/);
  assert.match(js, /put\(`\$\{spec\.id\}:unmeasured`, !measured, \(off\) => ring\.classList\.toggle\('egd-resource-unmeasured', off\)\);/);
  // Motion is a short fade; reduced motion is the one rule the look already has (no second one here).
  assert.doesNotMatch(bare, /@media/);
  assert.match(css.slice(0, begin), /\{ transition: none !important; animation: none !important; \}/);
});

test('the two turning arrows are told apart: only the history one gets clock hands, no new words', () => {
  const marks = rules.filter(rule => rule.selectors.some(s => s.includes('::after')));
  assert.equal(marks.length, 1);
  assert.deepEqual(marks[0].selectors, [':root.egd-design-virtual #egd-desk-rail #egd-recovery-open::after']);
  assert.match(marks[0].body, /content: "";/); assert.match(marks[0].body, /currentColor/); assert.match(marks[0].body, /pointer-events: none;/);
  assert.equal(js.split("deskIcon('recovery')").length, 3, 'two buttons draw the same arrow');
  assert.match(js, /id: 'egd-recovery-open', class: 'egd-rail-icon', 'aria-label': '복구 기록', title: '복구 기록'/);
  assert.doesNotMatch(bare, /[가-힣]|—/, 'no words on screen from this block');
});

test('look off: outside the block the lane commit equals the base', { skip: (gitFile('overlay/CSS/eg-desk-surface.uc.css', BASE_COMMIT) === null || gitFile('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT) === null) && 'base or lane commit not reachable' }, () => {
  const lane = gitFile('overlay/CSS/eg-desk-surface.uc.css', LANE_COMMIT);
  const a = lane.indexOf(BEGIN), b = lane.indexOf(END);
  assert.ok(a > 0 && b > a);
  assert.equal(lane.slice(b + END.length), `\n\n${LOOK_END}${lane.slice(lane.indexOf(LOOK_END) + LOOK_END.length)}`, 'the block is the last thing before the end of the look');
  assert.equal(lane.slice(0, a) + lane.slice(b + END.length + 2), gitFile('overlay/CSS/eg-desk-surface.uc.css', BASE_COMMIT));
  for (const rel of ['overlay/JS/eg-desk-surface.uc.js', 'overlay/resources/EGDeskRecordStatus.sys.mjs', 'overlay/resources/EGDeskDesignVirtual.sys.mjs']) {
    assert.equal(gitFile(rel, LANE_COMMIT), gitFile(rel, BASE_COMMIT), rel);
  }
});
