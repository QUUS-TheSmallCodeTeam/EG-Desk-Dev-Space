// The foot of an answer with 'what this answer was given from' in it, measured in a headless Firefox with the stylesheet itself: the project name over the answer keeps its width,
// the suggestions stay whole, an older answer keeps its one row, and in a log of several conversations only the newest answer says it unasked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { replyProjectHead } from '../overlay/resources/EGDeskAgentTalkStreamView.sys.mjs';
import { USED_LINE_CLASS, usedLineText } from '../overlay/resources/EGDeskMemoryUsed.sys.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const dashed = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const el = (tag, props = {}, ...children) => `<${tag}${Object.entries(props || {}).flatMap(([name, value]) => (name === 'data' ? Object.entries(value).map(([key, item]) => [`data-${dashed(key)}`, item]) : typeof value === 'function' ? [] : [[name, value]]))
  .map(([name, value]) => ` ${name}="${value}"`).join('')}>${children.flat().filter(Boolean).join('')}</${tag}>`;

const PROJECT = '하늘테크 제어반 교체 공사', USED = usedLineText([{ kind: 'memory' }, { kind: 'memory' }, { kind: 'file' }]);
// One answer as the Chat draws it: name, project, words, suggestions, time line. `used`: null, 'folded' or 'open'. `latest`: the newest answer of its own conversation. `chips: 'file'`: a file to open stands before the suggestions.
const answer = (id, { project = null, chips = true, used = null, latest = false } = {}) => el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant', id },
  el('div', { class: 'egd-codex-message-stack' },
    project && replyProjectHead({ el, icon: (name, className) => el('span', { class: className }) }, { project: { projectId: 'p', title: project }, threadId: 'r', messageId: id, onPress() {} }),
    el('div', { class: 'egd-codex-message-line' }, el('div', { class: 'egd-codex-bubble egd-codex-bubble-assistant' }, el('div', { class: 'egd-codex-message-text' }, '확인했습니다. 차단기 두 개를 바꾸면 됩니다.'))),
    chips && el('div', { class: 'egd-codex-result-chips' }, chips === 'file' && el('button', { class: 'egd-codex-result-chip egd-codex-result-chip-file', type: 'button' }, '견적.md'), el('button', { class: 'egd-codex-result-chip egd-codex-result-chip-card', type: 'button' }, '카드로 보기'),
      el('button', { class: 'egd-codex-result-chip', type: 'button', data: { testid: 'briefing-request' } }, '브리핑 요청')),
    el('div', { class: 'egd-codex-message-meta egd-codex-message-meta-foot' },
      used && el('button', { class: USED_LINE_CLASS, type: 'button', 'aria-expanded': String(used === 'open'), data: { testid: 'chat-answer-used', latest: String(latest) } }, USED),
      el('span', { class: 'egd-codex-message-time' }, '오후 3:12'), el('button', { class: 'egd-codex-message-activity', type: 'button' }, '기록'),
      used === 'open' && el('ul', { class: 'egd-codex-used-list' }, el('li', {}, el('button', { class: 'egd-codex-used-row', type: 'button' }, el('span', { class: 'egd-codex-used-what' }, '차단기는 30A로 바꾼다')))))));
const asked = words => el('div', { class: 'egd-codex-message-row egd-codex-message-row-user' }, el('div', { class: 'egd-codex-message-stack' }, el('div', { class: 'egd-codex-message-line' }, el('div', { class: 'egd-codex-bubble egd-codex-bubble-user' }, words))));
const page = (width, rows, look) => `<!doctype html><html class="${look ? 'egd-design-virtual' : ''}" data-egd-motion="reduce"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="egd-canvas-viewport"><div id="egd-canvas-layer">
  <div class="egd-canvas-card egd-chat-card" style="position:absolute;left:10px;top:10px;width:${width}px;height:640px"><div class="egd-chat-card-body" style="width:100%;height:100%"><div class="egd-codex-chat-main" data-kind="dm" style="width:100%;height:100%">
  <div class="egd-codex-messages">${rows.join('')}</div></div></div></div></div></div></body></html>`;

// Runs in the page: what of an answer can be read, and which parts share a line.
const measure = id => {
  const row = document.getElementById(id), stack = row.querySelector('.egd-codex-message-stack'), box = node => node.getBoundingClientRect(), of = name => row.querySelector(`.egd-codex-${name}`);
  const words = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
  // whole: no box on the way up to the answer cuts the words
  const whole = node => { const at = words(node); for (let up = node; up && up !== row.parentElement; up = up.parentElement) { const edge = box(up); if (getComputedStyle(up).overflowX !== 'visible' && (at.right > edge.right + 1 || at.left < edge.left - 1)) return false; } return at.width > 0 && at.right <= box(stack).right + 1; };
  const overlap = (a, b) => { const p = box(a), q = box(b); return p.top < q.bottom - 1 && q.top < p.bottom - 1; };
  const chips = of('result-chips'), meta = of('message-meta'), used = of('used'), head = of('projects-reply-head'), name = of('projects-reply-tag-name'), log = row.parentElement;
  const lit = node => (node ? Number(getComputedStyle(node).opacity) : null);
  return { stack: Math.round(box(stack).width), log: Math.round(box(log).width), sideways: log.scrollWidth > log.clientWidth + 1, head: head && Math.round(box(head).width), nameWhole: name && whole(name), chipsWhole: chips && [...chips.children].every(whole), oneRow: chips && overlap(chips, meta),
    chipsFirst: chips && box(chips).top < box(meta).top, timeWhole: whole(of('message-time')) && whole(of('message-activity')), used: lit(used), usedWhole: used && used.scrollWidth <= used.clientWidth + 1, usedWidth: used && Math.round(box(used).width) };
};
async function inPage(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-used-line-draw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(760, 760);
      let n = 0;
      const show = async (width, rows, { look = true } = {}) => { const file = path.join(dir, `${n += 1}.html`); fs.writeFileSync(file, page(width, rows, look)); await session.navigate(pathToFileURL(file).href); };
      await run({ show, at: id => session.call(measure, id), call: (...args) => session.call(...args) });
    }, { prefix: 'egdesk-used-line-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
}

test('the foot of an answer with what it was given from, in one Firefox', async t => inPage(t, async ({ show, at, call }) => {
  await t.test('the newest answer: its project name has the width of the answer, the suggestions a row before the time line, and their words are whole', async () => {
    for (const width of [320, 420, 520]) for (const used of ['folded', 'open']) {
      await show(width, [asked('차단기 확인해 줘'), answer('new', { project: PROJECT, used, latest: true })]);
      const got = await at('new'), where = `${width}px, ${used}`;
      assert.equal(got.head, got.stack, `${where}: the project line is as wide as the answer (${got.head} of ${got.stack})`);
      assert.deepEqual({ name: got.nameWhole, chips: got.chipsWhole, time: got.timeWhole, sideways: got.sideways }, { name: true, chips: true, time: true, sideways: false }, where);
      assert.ok(width === 320 ? got.usedWidth > 160 : got.usedWhole, `${where}: the line is read whole, on the narrowest card up to its last words (${got.usedWidth}px)`);
      assert.deepEqual({ oneRow: got.oneRow, chipsFirst: got.chipsFirst, used: got.used }, { oneRow: false, chipsFirst: true, used: 1 }, where);
    }
  });

  await t.test('an older answer keeps one row with its suggestions whole; unfolded it has two', async () => {
    for (const width of [320, 420, 520]) {
      const newest = answer('new', { used: 'folded', latest: true });
      await show(width, [asked('차단기 확인해 줘'), answer('old', { project: PROJECT, used: 'folded' }), asked('그럼 언제 되나요'), newest]);
      const old = await at('old');
      assert.deepEqual({ oneRow: old.oneRow, chips: old.chipsWhole, time: old.timeWhole, sideways: old.sideways, name: old.nameWhole }, { oneRow: true, chips: true, time: true, sideways: false, name: true }, `${width}px`);
      assert.ok(old.usedWidth >= 24, `${width}px: the line can still be pressed (${old.usedWidth})`);
      await show(width, [asked('차단기 확인해 줘'), answer('old', { used: 'open' }), asked('그럼 언제 되나요'), newest]);
      const open = await at('old');
      assert.deepEqual({ oneRow: open.oneRow, chips: open.chipsWhole, used: open.used, line: open.usedWhole }, { oneRow: false, chips: true, used: 1, line: true }, `${width}px, unfolded`);
    }
  });

  await t.test('a file to open among the suggestions keeps its row over the time line, in the newest answer and in an older one', async () => {
    for (const width of [320, 420, 520]) {
      await show(width, [asked('차단기 확인해 줘'), answer('old', { chips: 'file', used: 'folded' }), asked('그럼 언제 되나요'), answer('new', { chips: 'file', used: 'folded', latest: true })]);
      for (const id of ['old', 'new']) { const got = await at(id); assert.deepEqual([got.oneRow, got.chipsFirst, got.timeWhole, got.sideways], [false, true, true, false], `${id}, ${width}px`); }
    }
  });

  await t.test('one log of several conversations: only the newest answer of the log says it unasked, the last answer of an earlier one waits for the hand or the keys', async () => {
    await show(420, [asked('하늘테크 단가는?'), answer('sky', { project: PROJECT, used: 'folded', latest: true }), asked('바다산업 배선은?'), answer('sea', { project: '바다산업 배선', used: 'folded', latest: true })]);
    assert.equal(await call(() => matchMedia('(prefers-contrast: no-preference) and (hover: hover)').matches), true, 'the screen of a person with a mouse');
    assert.deepEqual([(await at('sky')).used, (await at('sea')).used], [0, 1]);
    await call(() => document.querySelector('#sky .egd-codex-used').focus());
    assert.deepEqual([(await at('sky')).used, (await at('sea')).used], [1, 1]);
  });

  await t.test('without the line in it, and without the canonical look, the foot of an answer is as it was: suggestions and time on one row', async () => {
    for (const width of [320, 420, 520]) {
      await show(width, [asked('차단기 확인해 줘'), answer('old', { project: PROJECT }), asked('그럼 언제 되나요'), answer('new', { project: PROJECT })]);
      for (const id of ['old', 'new']) { const got = await at(id); assert.deepEqual([got.oneRow, got.chipsWhole, got.head], [true, true, got.stack], `${id}, ${width}px`); }
    }
    await show(420, [asked('차단기 확인해 줘'), answer('new', { used: 'folded', latest: true })], { look: false });
    assert.equal((await at('new')).oneRow, false);
  });
}));
