// The file card says each thing once and offers only what the folder can do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const view = read('../overlay/resources/EGDeskFileView.sys.mjs'), css = read('../overlay/CSS/eg-desk-surface.uc.css');

test("a folder outside git has no '변경', and no lone '파일' tab stays behind", () => {
  const source = view.slice(view.indexOf('  function showChangesTab('), view.indexOf('  function setSearchMode('));
  const run = (shown, activeTab) => { const tabs = { hidden: false }, picked = []; new Function('tabs', 'activeTab', 'selectTab', `${source}; showChangesTab(${shown})`)(tabs, activeTab, name => picked.push(name)); return [tabs.hidden, picked]; };
  assert.deepEqual(run(false, 'files'), [true, []]);
  assert.deepEqual(run(false, 'changes'), [true, ['files']], 'whoever stood on it lands on the files');
  assert.deepEqual(run(true, 'files'), [false, []]);
  const rule = view.match(/showChangesTab\((.*)\)\n    for \(const item of tree/)[1];
  const shown = result => new Function('result', `return ${rule}`)(result);
  assert.deepEqual([{ available: true, isRepo: false }, { available: true, isRepo: true }, { available: false, isRepo: false }, null].map(shown), [false, true, true, true],
    'when git is missing or did not answer the tab stays and says so');
});

test('an opened file says once, on the screen, that the original stays as it is', () => {
  assert.match(view, /'작업사본을 열었습니다\. 원본은 유지됩니다\.', \{ heardOnly: !different && !disconnected \}\)/);
  assert.match(view, /heardOnly \? ' egdesk-file-visually-hidden' : ''/);
  assert.match(view, /'egdesk-file-visually-hidden', '텍스트 작업사본'/);
  assert.match(view, /el\('p', 'egdesk-file-source-save-notice'\)/, 'the sentence that also says what to do stays');
});

test('wider file cards offer more space for the receiving conversation name', () => {
  const block = css.slice(css.indexOf('EGD-DESIGN-V9-R1222-POLISH-BEGIN'), css.indexOf('EGD-DESIGN-V9-R1222-POLISH-END'));
  const wide = ':root.egd-design-virtual .egd-file-card:has(.egd-file-card-mount:not(.egd-file-card-narrow)) > .egd-card-header .egd-file-chat-attach:not(:disabled)';
  assert.ok(block.includes(`${wide} { max-width: 190px; }`));
  assert.match(css, /\.egd-file-chat-attach \.egd-file-attach-target \{[\s\S]{0,75}text-overflow: ellipsis/);
});
