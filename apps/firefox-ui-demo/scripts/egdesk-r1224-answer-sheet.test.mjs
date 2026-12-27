// An answer laid on the Desk, in a real page with the real stylesheet: the card says it as the conversation did, line for line, and is as large as the sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const words = /class: '(egd-result-card-text[^']*)'/.exec(surface)[1];
const [, minWidth, minHeight] = /bodyClassName: 'egd-result-card-body', minWidth: (\d+), minHeight: (\d+)/.exec(surface).map(Number);
const table = (cells) => `<div class="egd-codex-table-wrap"><table class="egd-codex-table"><thead><tr>${cells.map(cell => `<th>${cell}</th>`).join('')}</tr></thead><tbody><tr>${cells.map(cell => `<td>${cell} 9,200,000원</td>`).join('')}</tr></tbody></table></div>`;
const answers = {
  short: '<p>네, 확인했어요.</p>',
  quote: '<p>메일에 이렇게 적혀 있어요.</p><blockquote class="egd-codex-blockquote"><p>설치비는 별도로 120만 원입니다.</p><p>납기는 3주입니다.</p></blockquote><p>그래서 다시 물어보셔야 해요.</p>',
  report: `<p>두 견적을 비교했어요. <strong>바다산업이 130만 원 낮고 1주 빨라요.</strong> 유효기간이 12월 31일이라 이번 주 안에 정하시면 좋아요.</p>${table(['업체', '금액'])}<ol><li>하늘테크는 설치비가 따로 붙어요.</li><li>바다산업은 설치까지 포함이에요.</li></ol><h4>남은 일</h4><blockquote class="egd-codex-blockquote"><p>설치비 별도</p></blockquote><p>전화로 <code class="egd-codex-inline-code">확인</code>해 주세요.</p>`,
  wide: `<p>넓은 표예요.</p>${table(['업체', '품목', '수량', '단가', '금액', '납기', '담당자', '비고'])}<p>끝이에요.</p>`,
  code: `<p>코드예요.</p><div class="egd-codex-code-wrap"><pre class="egd-codex-code-block"><code>const quotes = [{ company: "haneul", price: 12800000 }, { company: "bada", price: 11500000 }, { company: "hanbit", price: 13900000 }];</code></pre></div><p>끝이에요.</p>`,
  long: Array.from({ length: 40 }, (_, i) => `<p>${i + 1}번째 거래는 제어반 교체 건이고 금액은 ${i + 3}00만 원이에요. 설치비는 따로 적혀 있지 않아서 업체에 전화로 확인해야 해요.</p>`).join(''),
};
const chat = Object.entries(answers).map(([id, html]) => `<div class="egd-codex-message-row egd-codex-message-row-assistant"><div class="egd-codex-message-stack"><div class="egd-codex-message-line"><div class="egd-codex-bubble egd-codex-bubble-assistant" data-egd-answer-sheet="true" data-answer="${id}"><div class="egd-codex-bubble-content egd-codex-richtext">${html}</div></div></div></div></div>`).join('');
const room = '하늘테크와 바다산업의 견적 두 개를 비교해서 정리해 줘';
const card = id => `<div class="egd-canvas-card egd-desk-window egd-result-card" id="${id}" style="position:absolute"><div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><div class="egd-desk-window-identity"><strong class="egd-result-card-title" data-repeats-answer="${id === 'short'}">견적 비교</strong></div></div></div>
  <div class="egd-card-body egd-desk-window-body egd-result-card-body"><div class="${words}">${answers[id]}</div><footer class="egd-result-card-source"><span class="egd-result-card-source-line"><span class="egd-result-card-source-room">${room}</span><span class="by"> · Codex · 오전 7:00</span></span><button class="egd-result-card-back" type="button">대화에서 보기</button></footer></div></div>`;
const page = `<!doctype html><html class="egd-design-virtual egd-desk-wide-table-clip egd-type-scale-integer"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0;transform-origin:0 0}</style></head><body><div id="egd-canvas-layer"><div class="egd-canvas-card egd-desk-window egd-chat-card" style="position:absolute;left:0;top:0;width:420px;height:600px"><div class="egd-chat-card-body"><div class="egd-codex-chat-main" data-kind="dm"><div class="egd-codex-messages">${chat}</div></div></div></div>${Object.keys(answers).map(card).join('')}</div>
<script>window.answerBlankAt = new Function(${JSON.stringify(cut('  const ANSWER_WORD_SLOP', '  function holdAnswer('))} + '; return answerBlankAt;')();window.fitCardToPaper = new Function(${JSON.stringify(cut('  function fitCardToPaper(', '  // The answer already has its card on the Desk:')).replaceAll('<', '\\u003c')} + '; window.fitCardToWords = fitCardToWords; return fitCardToPaper;')();</script></body></html>`;

test('the card laid from an answer reads line for line as the answer did, at its width and height, with the held place under the hand', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-answer-sheet-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1400, 800);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call((minWidth, minHeight) => {
        const out = {}, layer = document.getElementById('egd-canvas-layer');
        for (const zoom of [1, 0.6]) {
          layer.style.transform = `scale(${zoom})`;
          for (const bubble of document.querySelectorAll('[data-answer]')) {
            const id = bubble.dataset.answer, root = document.getElementById(id), body = root.querySelector('.egd-card-body'), text = root.querySelector('.egd-result-card-text');
            const paper = { width: bubble.offsetWidth, height: Math.min(bubble.offsetHeight, 420) }, atX = 0.3, atY = 0.5, place = { x: 700 - atX * 560, y: 500 - atY * 560, width: 560, height: 560, dropped: { atX, atY, paper } };
            Object.assign(root.style, { left: `${place.x}px`, top: `${place.y}px`, width: '560px', height: '560px' });
            window.fitCardToPaper({ root, minSize: { width: minWidth, height: minHeight }, slots: { content: body } }, text, place);
            const at = text.getBoundingClientRect();
            const look = (host, base) => [...host.querySelectorAll('p, li, h4, th, td, pre, code, blockquote, strong')].map(node => {
              const box = node.getBoundingClientRect(), from = base.getBoundingClientRect(), css = getComputedStyle(node);
              return [node.localName, css.fontSize, css.lineHeight, css.fontWeight, ...[box.left - from.left, box.top - from.top, box.width, box.height].map(n => Math.round(n / zoom))].join(' ');
            });
            const content = bubble.firstElementChild, inner = { getBoundingClientRect: () => { const box = content.getBoundingClientRect(); return { left: box.left + 4 * zoom, top: box.top + 4 * zoom }; } }; // the margin the hand takes it by
            const wrap = text.querySelector('.egd-codex-table-wrap');
            out[`${id} ${zoom}`] = { chat: look(content, inner), card: look(text, text), size: [root.offsetWidth, root.offsetHeight], paper, inside: [body.scrollHeight - body.clientHeight, body.scrollWidth - body.clientWidth], textWidth: text.offsetWidth,
              hand: [at.left / zoom + atX * paper.width, at.top / zoom + atY * paper.height], reach: wrap ? [wrap.scrollWidth > wrap.clientWidth, getComputedStyle(wrap).overflowX] : null };
          }
        }
        layer.style.transform = '';
        // The sheet as the hand meets it: where a press takes the answer at once, and where it means the words.
        const at = (id, sel, spot) => { const bubble = document.querySelector(`[data-answer="${id}"]`); bubble.scrollIntoView({ block: 'center' });
          const node = bubble.querySelector(sel), words = document.createRange(); words.selectNodeContents(node);
          const [x, y] = spot({ words: words.getClientRects()[0], box: node.getBoundingClientRect(), next: node.nextElementSibling?.getBoundingClientRect() });
          const target = document.elementFromPoint(x, y); return bubble.contains(target) ? window.answerBlankAt(bubble, { target, clientX: x, clientY: y }) : 'outside'; };
        const mid = box => box.top + box.height / 2;
        out.hand = { word: at('short', 'p', ({ words }) => [words.left + 20, mid(words)]), justAfter: at('short', 'p', ({ words }) => [words.right + 4, mid(words)]), pastTheEnd: at('short', 'p', ({ words }) => [words.right + 60, mid(words)]),
          underTheLine: at('quote', 'p', ({ words }) => [words.left + 20, words.bottom + 1]), betweenParagraphs: at('quote', 'p', ({ box, next }) => [box.left + 30, (box.bottom + next.top) / 2]),
          cell: at('report', 'td', ({ words }) => [words.left + 10, mid(words)]), codeEnd: at('code', 'pre', ({ box }) => [box.right - 6, box.top + 10]), code: at('code', '.egd-codex-inline-code, code', ({ words }) => [words.left + 10, mid(words)]),
          tableFoot: at('wide', '.egd-codex-table-wrap', ({ box }) => [box.left + 40, box.bottom - 4]) };
        const gap = host => { const [a, quote, b] = host.children, words = document.createRange(); words.selectNodeContents(quote); const lines = [...words.getClientRects()].filter(box => box.height);
          return [Math.min(...lines.map(box => box.top)) - a.getBoundingClientRect().bottom, b.getBoundingClientRect().top - Math.max(...lines.map(box => box.bottom))]; };
        out.quote = [gap(document.querySelector('[data-answer="quote"] > .egd-codex-bubble-content')), gap(document.querySelector('#quote .egd-result-card-text'))];
        const small = document.getElementById('short'), long = document.getElementById('long'), box = (root, sel) => root.querySelector(sel).getBoundingClientRect();
        Object.assign(small.style, { left: '700px', top: '100px' }); Object.assign(long.style, { left: '700px', top: '100px' });
        const opened = id => { const root = document.getElementById(id), body = root.querySelector('.egd-card-body'); Object.assign(root.style, { width: '560px', height: '560px' });
          window.fitCardToWords({ root, minSize: { width: minWidth, height: minHeight }, slots: { content: body } }, 560); return [root.offsetWidth, root.offsetHeight, body.scrollHeight - body.clientHeight <= 0]; };
        out.menu = { short: opened('short'), report: opened('report'), long: opened('long') };
        out.foot = { under: box(small, '.egd-result-card-source').top - box(small, '.egd-result-card-text').bottom, by: [box(small, '.by').right <= box(small, 'button').left, box(small, '.by').height < 20, small.querySelector('.by').scrollWidth <= small.querySelector('.by').clientWidth + 1],
          names: [small, long].map(root => getComputedStyle(root.querySelector('.egd-result-card-title')).opacity), longFoot: long.getBoundingClientRect().bottom - box(long, '.egd-result-card-source').bottom, sheet: document.querySelector('[data-answer="short"]').offsetWidth };
        return out;
      }, minWidth, minHeight);
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
  const { hand, quote, foot, menu, ...laid } = seen;
  assert.deepEqual([menu.short, menu.long], [[562, minHeight + 2, true], [562, 562, false]], 'opened from the menu, a card is as high as what it says and no higher than before');
  assert.ok(menu.report[1] > 200 && menu.report[1] < 500 && menu.report[2], `all of it is seen ${menu.report}`);
  assert.deepEqual(hand, { word: false, justAfter: false, pastTheEnd: true, underTheLine: false, betweenParagraphs: true, cell: false, codeEnd: false, code: false, tableFoot: false }, 'beside the words and between the paragraphs the hand takes it at once');
  for (const side of quote.flat()) assert.ok(side > 4 && side < 14, `quoted words stand as close as any paragraph ${JSON.stringify(quote)}`);
  assert.ok(foot.under >= 0 && foot.longFoot < 4, `where it came from is at the foot, and stays there on a long answer ${JSON.stringify(foot)}`);
  assert.deepEqual(foot.names, ['0', '1'], 'a name that only says the first line again is not written twice');
  assert.deepEqual(foot.by, [true, true, true], 'a long room name leaves who answered and when in full, on one line');
  assert.ok(foot.sheet > 250, `a few words lie on a sheet there is room to take by ${foot.sheet}`);
  for (const [id, look] of Object.entries(laid)) { // a card's line of 1 px stands outside its size
    assert.deepEqual(look.card, look.chat, `${id}: the same words on the same lines`);
    assert.equal(look.textWidth, look.paper.width, `${id}: as wide as the sheet`);
    if (id.startsWith('short')) assert.equal(look.size[0], minWidth + 2, `${id}: a few words, in the smallest card that can be held`);
    assert.ok(Math.abs(look.hand[0] - 700) <= 1 && Math.abs(look.hand[1] - 500) <= 1, `${id}: under the hand ${look.hand}`);
    assert.ok(look.inside[1] <= 0, `${id}: nothing runs out at the side`);
    if (id.startsWith('long')) assert.ok(look.size[1] === 562 && look.inside[0] > 0, `${id}: no higher than before, the rest scrolls`);
    else assert.ok(look.inside[0] <= 0 && look.size[1] < 560, `${id}: all of it is seen ${look.size}`);
  }
  assert.ok(seen['short 1'].size[1] < 120, `a short answer is a short sheet ${seen['short 1'].size}`);
  assert.deepEqual(seen['wide 1'].reach, [true, 'auto'], 'a wide table is drawn sideways inside its own place');
});
