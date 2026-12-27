// A table of many columns in an answer keeps its words readable and slides inside its own place, in the Chat and on a card laid on the Desk.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const a = surface.indexOf(from), b = surface.indexOf(to, a); assert.ok(a > 0 && b > a, from); return surface.slice(a, b); };
const draw = cut('  function answerTableRoom(rows) {', '  function formatMessageTime(');
const wheel = cut('    const tableSwipe = {', '    const routeCanvasWheel = (ev) => {');
const { answerTableRoom } = new Function(`${draw}\nreturn { answerTableRoom };`)();

test('three columns are left as they were; from the fourth on each column has room for its words', () => {
  assert.equal(answerTableRoom([['업체', '금액', '납기'], ['하늘테크', '1,280만 원', '3주']]), null);
  const room = answerTableRoom([['번호', '업체', '금액', '비고'], ['1', '하늘테크', '12,800,000원', '설치비가 따로 붙어서 합계에 넣지 않았습니다']]);
  assert.deepEqual(room.columns, [2, 4, 6, 6]);
  assert.ok(room.reading > room.least, 'long words read in a wider column once the table slides anyway');
  assert.deepEqual(answerTableRoom([['a', 'b', 'c', 'd'], ['x'.repeat(200), '', '', '']]).columns, [10, 2, 2, 2], 'one endless word does not take the table');
});

const row = cells => `| ${cells.join(' | ')} |`;
const md = (head, ...rows) => [row(head), row(head.map(() => '---')), ...rows.map(row)].join('\n');
const three = md(['업체', '금액', '납기'], ['하늘테크', '1,280만 원', '3주'], ['바다산업', '1,150만 원', '2주']);
const five = md(['업체', '금액', '납기', '담당', '설치'], ['하늘테크', '1,280만 원', '3주', '김대리', '별도'], ['바다산업', '1,150만 원', '2주', '박과장', '포함']);
const nine = md(['업체', '품목', '수량', '단가', '금액', '납기', '담당자', '연락 방법', '비고'],
  ['하늘테크', '제어반 교체', '2', '4,600,000원', '9,200,000원', '3주', '김대리', '메일로 먼저', '설치비가 따로 붙어서 합계에 넣지 않았습니다']);
const page = `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html,body{margin:0}.egd-canvas-card{position:absolute!important;top:20px;width:460px;height:600px}#chat{left:20px}#laid{left:520px;zoom:1}.words{padding:16px;font-size:14px}</style></head>
<body><div id="egd-canvas-viewport"><div id="egd-canvas-layer"><div class="egd-canvas-card egd-chat-card" id="chat"><div class="egd-codex-messages" id="log"></div></div>
<div class="egd-canvas-card egd-result-card" id="laid"><div class="egd-result-card-text egd-codex-richtext egd-codex-bubble-text words" id="sheet"></div></div></div></div></body></html>`;

test('a wide table slides under two fingers, stops at its end, and never takes the Desk along', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-answer-table-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1100, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(async (draw, wheel, three, five, nine) => {
        const el = (tag, props = {}, ...children) => { const node = document.createElement(tag); for (const [key, value] of Object.entries(props)) if (value != null) node.setAttribute(key, value); node.append(...children); return node; };
        const { appendChatAnswerBlocks, keepTablesSlid } = new Function('el', 'Markdown', `${draw}\nreturn { appendChatAnswerBlocks, keepTablesSlid };`)(el, { appendMarkdown: (node, text) => node.append(text) });
        const log = document.getElementById('log'), sheet = document.getElementById('sheet');
        const write = () => { log.replaceChildren(...[three, five, nine].map((text, index) => { const row = el('div', { 'data-testid': 'chat-message', 'data-message-id': `m${index}` }), words = el('div', { class: 'egd-codex-bubble-content egd-codex-richtext words' }); appendChatAnswerBlocks(words, text, {}); row.append(words); return row; })); };
        write(); appendChatAnswerBlocks(sheet, nine, {});
        const frames = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        await frames();
        const lines = cell => { const range = document.createRange(); range.selectNodeContents(cell); return new Set([...range.getClientRects()].map(box => Math.round(box.top))).size; };
        const look = wrap => ({ slides: wrap.scrollWidth > wrap.clientWidth + 1, most: Math.max(...[...wrap.querySelectorAll('th, td')].map(lines)), more: wrap.dataset.egdTableMore ?? null, many: wrap.firstChild.dataset.columns ?? null });
        const [small, middle, wide] = log.querySelectorAll('.egd-codex-table-wrap'), laid = sheet.querySelector('.egd-codex-table-wrap');
        const looks = { small: look(small), middle: look(middle), wide: look(wide), laid: look(laid), plain: small.firstChild.getAttribute('style'), bars: [laid, small].map(wrap => getComputedStyle(wrap).scrollbarWidth) };
        let now = 1000;
        const cards = { docked: false };
        const swipes = new Function('performance', 'WHEEL_SESSION_IDLE_MS', 'normalizeWheelDelta', 'isCardInFocusOrSideDock', `${wheel}\nreturn swipesTable;`)({ now: () => now }, 140, () => 1, () => cards.docked);
        const push = (target, dx, dy = 0, more = {}) => { now += 16; return swipes({ target, deltaX: dx, deltaY: dy, ...more }); };
        const rest = () => { now += 400; };
        const cell = laid.querySelector('td'), did = {};
        did.first = [push(cell, 1), push(cell, 1, 1), laid.scrollLeft, push(cell, 38), laid.scrollLeft];
        await frames();
        did.between = laid.dataset.egdTableMore;
        did.end = [push(cell, 5000), push(cell, 60), push(cell, 60, 90), Math.abs(laid.scrollLeft - (laid.scrollWidth - laid.clientWidth)) <= 1];
        rest();
        did.endAgain = push(cell, 60);
        await frames();
        did.endMore = laid.dataset.egdTableMore;
        rest(); did.down = [push(cell, 2, 40), push(cell, 60, 2)];
        rest(); did.pinch = push(cell, 40, 0, { ctrlKey: true });
        rest(); did.passing = [push(document.body, 40), push(cell, 40)];
        rest(); did.small = push(small.querySelector('td'), 40);
        rest(); cards.docked = true; did.docked = push(cell, -40); cards.docked = false;
        rest(); laid.closest('.egd-canvas-card').dataset.egdCardLease = 'agent'; did.lease = push(cell, -40);
        // The log is drawn anew while it is being read, and while the fingers are on it.
        rest(); push(wide.querySelector('td'), 80);
        const back = keepTablesSlid(log); write(); back(log);
        const anew = log.querySelectorAll('.egd-codex-table-wrap')[2];
        did.anew = [wide.isConnected, anew.scrollLeft, push(anew.querySelector('td'), 20), anew.scrollLeft];
        return { looks, did };
      }, draw, wheel, three, five, nine);
    }, { prefix: 'egdesk-answer-table-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  const { looks, did } = seen;
  assert.deepEqual([looks.small, looks.plain], [{ slides: false, most: 1, more: null, many: null }, null], 'an ordinary table is drawn as before');
  assert.deepEqual([looks.middle.slides, looks.middle.most], [false, 1], 'five short columns still fit in the card');
  for (const name of ['wide', 'laid']) {
    assert.deepEqual([looks[name].slides, looks[name].more], [true, 'end'], name);
    assert.ok(looks[name].most <= 3, `${name}: the longest cell reads in ${looks[name].most} lines`);
  }
  assert.deepEqual(did.first, [true, true, 0, true, 40], 'the first pixels wait to see which way it goes');
  assert.equal(did.between, 'start end');
  assert.deepEqual(did.end, [true, true, true, true], 'at its end the table stops and the Desk stays');
  assert.deepEqual([did.endAgain, did.endMore], [true, 'start'], 'a new swipe at the end leaves the Desk where it is too');
  assert.deepEqual(did.down, [false, false], 'up and down is the Desk, to the end of that gesture');
  assert.equal(did.pinch, false);
  assert.deepEqual(did.passing, [false, false], 'a Desk being moved is not caught by a table passing under the fingers');
  assert.deepEqual([did.small, did.docked, did.lease], [false, false, false]);
  assert.deepEqual(did.anew, [false, 80, true, 100]);
  assert.deepEqual(looks.bars, ['thin', 'none'], 'a mouse has the bar of the table that slides');
});

test('the place a table was slid to is read once per drawing, where every way of drawing can put it back', () => {
  const line = "      const slideTablesBack = typeof keepTablesSlid === 'function' ? keepTablesSlid(body.querySelector('.egd-codex-messages')) : null;\n";
  const read = surface.indexOf(line), whole = surface.indexOf('      if (!lifecyclePatch) {\n', read);
  assert.ok(read > 0 && whole > read && whole - read < 400, 'read before the drawing takes the old log away, and not inside one of its two ways');
  assert.equal(surface.split("if (typeof slideTablesBack === 'function') slideTablesBack(").length - 1, 2, 'the rows drawn anew at the end of an answer, and the whole log');
});
