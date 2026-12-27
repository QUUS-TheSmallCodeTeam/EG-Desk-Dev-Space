// The memory line under an answer, measured in a headless Firefox with the stylesheet itself and drawn by the functions the Chat draws it with.
// With the value of the record in it (EGDESK_RECEIPT_VALUE) it is one line in a conversation with an Agent too: the end of the words is cut and '되돌리기' stands beside them.
// A failed undo says so in whole words under that line. Without a value (the switch off) the line is as it was.
// What was not kept for being unsure (EGDESK_MEMBRAIN_UNSURE) ends with '기록하기', seen and pressed like that undo; when it cannot be kept the line stays a line among the others.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { linkReceipt, placeReceipts, placeReceiptUndo, placeUnsure, receiptLines } from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const dashed = name => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
/** What the drawing functions ask of a node, and its markup for the page. */
function el(tag, props = {}, ...children) {
  const attrs = new Map(), node = { tag, dataset: { ...props.data }, style: {}, childNodes: [], parentNode: null,
    get children() { return node.childNodes.filter(kid => typeof kid !== 'string'); }, get firstElementChild() { return node.children[0] || null; }, get firstChild() { return node.childNodes[0] || null; },
    get textContent() { return node.childNodes.map(kid => (typeof kid === 'string' ? kid : kid.textContent)).join(''); },
    setAttribute(name, value) { attrs.set(name, value); }, addEventListener() {}, classList: { add(name) { attrs.set('class', [attrs.get('class'), name].filter(Boolean).join(' ')); } },
    insertBefore(kid, before) { kid.parentNode = node; node.childNodes.splice(before ? node.childNodes.indexOf(before) : node.childNodes.length, 0, kid); }, appendChild(kid) { node.insertBefore(kid, null); },
    html() { return `<${tag}${[...attrs, ...Object.entries(node.dataset).map(([name, value]) => [`data-${dashed(name)}`, value])].map(([name, value]) => ` ${name}="${value}"`).join('')}>${node.childNodes.map(kid => (typeof kid === 'string' ? kid : kid.html())).join('')}</${tag}>`; } };
  for (const [name, value] of Object.entries(props)) if (name !== 'data' && value !== null && typeof value !== 'function') attrs.set(name, value);
  for (const kid of children.flat()) if (typeof kid === 'string') node.childNodes.push(kid); else if (kid) node.appendChild(kid);
  return node;
}

const TEXT = '기억 지도에 기록했습니다: 프린터 토너 · 새 대상 · 사실', VALUE = '참고로 프린터 토너는 3층 창고 왼쪽 선반에 있어. 다 쓰면 총무팀에 말하고 새로 주문하면 돼.';
const stored = extra => ({ state: 'recorded', text: TEXT, changeId: 'c1', detail: `프린터 토너: ${VALUE}`, target: { conceptId: 'k1' }, ...extra });
/** One answer with its memory line, as the Chat puts it together: the lines, then the undo, then the link. `entry`: the line of what was not kept, over the line of a changed setting. */
function answer(record, { undo = true, entry = null } = {}) {
  const words = el('div', { class: 'egd-codex-message-line' }, el('div', { class: 'egd-codex-bubble egd-codex-bubble-assistant' }, el('div', { class: 'egd-codex-message-text' }, '확인했습니다.')));
  const stack = el('div', { class: 'egd-codex-message-stack' }, words, el('div', { class: 'egd-codex-message-meta egd-codex-message-meta-foot' }, el('span', { class: 'egd-codex-message-time' }, '오후 3:12')));
  const block = placeReceipts(stack, receiptLines({ membrain: record, talk: entry && { text: '이 대화는 더 꼼꼼하게 답하도록 바꿨습니다' } }), { el, after: null, answerId: 'a1' });
  stack.childNodes.splice(stack.childNodes.indexOf(block), 1); stack.childNodes.splice(1, 0, block);
  if (entry) placeUnsure(stack, block, { el, answerId: 'a1', entry, keep() {}, dismiss() {} });
  else { if (undo) placeReceiptUndo(block, record, { el, undo() {} }); linkReceipt(block, record, () => {}); }
  return el('div', { class: 'egd-codex-message-row egd-codex-message-row-assistant' }, stack).html();
}
const page = (width, kind, row) => `<!doctype html><html class="egd-design-virtual" data-egd-motion="reduce"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="egd-canvas-viewport"><div id="egd-canvas-layer">
  <div class="egd-canvas-card egd-chat-card" style="position:absolute;left:10px;top:10px;width:${width}px;height:420px"><div class="egd-chat-card-body" style="width:100%;height:100%"><div class="egd-codex-chat-main" data-kind="${kind}" style="width:100%;height:100%">
  <div class="egd-codex-messages">${row}</div></div></div></div></div></div></body></html>`;

// Runs in the page: where the parts of the memory line stand, and what of them can be read.
const measure = () => {
  const line = document.querySelector('[data-testid="chat-membrain-receipt"]'), words = line.querySelector(':scope > span'), alert = line.querySelector('[role="alert"]'), undo = line.querySelector('button');
  const box = node => node.getBoundingClientRect(), row = box(line), log = document.querySelector('.egd-codex-messages');
  const beside = (a, b) => { const p = box(a), q = box(b); return p.right <= q.left + 0.5 && Math.abs((p.top + p.bottom) - (q.top + q.bottom)) < 6; };
  const text = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
  const whole = node => { const at = text(node), edge = box(node); return node.scrollWidth <= node.clientWidth + 1 && at.right <= Math.min(edge.right, row.right) + 1 && at.bottom <= row.bottom + 1; };
  return { height: Math.round(row.height), sideways: log.scrollWidth > log.clientWidth + 1, wordRows: Math.round(box(words).height / parseFloat(getComputedStyle(words).lineHeight)), cut: words.scrollWidth > words.clientWidth + 1, wordsWidth: Math.round(box(words).width),
    undoBeside: undo && beside(words, undo), undoInside: undo && box(undo).right <= row.right + 0.5, alertWhole: alert && whole(alert), alertUnder: alert && box(alert).top >= box(words).bottom - 1 };
};
// Runs in the page: the line of what was not kept, beside the undo of a recorded line and over the line of a changed setting.
const measureUnsure = () => {
  const line = document.querySelector('[data-testid="chat-membrain-unsure"]'), other = line.parentElement.querySelector('[data-testid="chat-settings-talk-receipt"]'), words = line.querySelector(':scope > span'), undo = document.querySelector('.egd-codex-receipt-undo');
  const box = node => node.getBoundingClientRect(), row = box(line), of = getComputedStyle, middle = node => (box(node).top + box(node).bottom) / 2;
  const text = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
  const press = [...line.children].slice(1).map(node => {
    const face = of(node); node.focus(); const ring = of(node);
    return { words: node.textContent, cursor: face.cursor, asUndo: [face.color, face.fontSize, face.fontWeight].join() === [of(undo).color, of(undo).fontSize, of(undo).fontWeight].join(), plain: face.color === of(words).color, tall: box(node).height >= 24, ring: ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) > 0,
      beside: box(words).right <= box(node).left + 0.5 && Math.abs(middle(words) - middle(node)) < 6, inside: box(node).right <= row.right + 0.5 };
  });
  return { press, words: words.textContent, whole: text(words).right <= box(words).right + 1 && words.scrollWidth <= words.clientWidth + 1, sameEdge: Math.abs(text(words).left - text(other.querySelector('span')).left) < 1, sameSize: of(words).fontSize === of(other).fontSize && of(words).color === of(other).color,
    paper: of(line).backgroundColor === of(other).backgroundColor && parseFloat(of(line).borderInlineStartWidth) === 0, height: Math.round(row.height), role: line.getAttribute('role') };
};
// Runs in the page: the keys go to what has the key of '기록하기' while it is being kept, as the Chat gives them back after a draw.
const measureKeeping = () => {
  const line = document.querySelector('[data-testid="chat-membrain-unsure"]'), held = [...document.querySelectorAll('[data-focus-key]')].filter(node => node.dataset.focusKey === 'memory-keep-a1');
  const before = line.getBoundingClientRect().height; held[0]?.focus({ preventScroll: true });
  const ring = getComputedStyle(line);
  return { places: held.length, onLine: document.activeElement === line, ring: ring.outlineStyle !== 'none' && parseFloat(ring.outlineWidth) > 0, still: line.getBoundingClientRect().height === before, words: line.textContent, height: Math.round(before) };
};
async function inPage(t, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-receipt-line-draw-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(900, 520);
      let n = 0;
      await run(async (width, kind, row, look = measure) => { const file = path.join(dir, `${n += 1}.html`); fs.writeFileSync(file, page(width, kind, row)); await session.navigate(pathToFileURL(file).href); return session.call(look); });
    }, { prefix: 'egdesk-receipt-line-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
}

test('the memory line under an answer, in one Firefox', async t => inPage(t, async show => {
  await t.test('with its value it is one line in every conversation, narrow or wide: the end is cut and the undo stands beside the words', async () => {
    for (const kind of ['dm', 'group']) for (const width of [320, 420, 760]) {
      const got = await show(width, kind, answer(stored({ value: VALUE }))), where = `${kind}, ${width}px (${JSON.stringify(got)})`;
      assert.deepEqual([got.wordRows, got.undoBeside, got.undoInside, got.sideways], [1, true, true, false], where);
      assert.ok(got.height <= 26, `one line high: ${where}`);
      if (width < 760) assert.ok(got.cut, `the end is cut: ${where}`);
    }
  });

  await t.test('an undo that failed says so in whole words under the line; the line itself stays one line with its undo', async () => {
    for (const kind of ['dm', 'group']) for (const width of [320, 420, 760]) {
      const got = await show(width, kind, answer(stored({ value: VALUE, undoFailed: true }))), where = `${kind}, ${width}px (${JSON.stringify(got)})`;
      assert.deepEqual([got.alertWhole, got.alertUnder, got.wordRows, got.undoBeside, got.sideways], [true, true, 1, true, false], where);
    }
  });

  await t.test('without a value (the switch off) nothing is cut and nothing is stretched: the line is as it was', async () => {
    for (const width of [320, 420, 760]) {
      const plain = await show(width, 'dm', answer(stored())); assert.equal(plain.cut, false, `${width}px`);
      const failed = await show(width, 'dm', answer(stored({ undoFailed: true }))); assert.deepEqual([failed.cut, failed.alertWhole], [false, true], `${width}px`);
    }
  });

  await t.test("'기록하기' is seen as something to press, like the undo of a recorded line, and stands at the end of its line", async () => {
    for (const kind of ['dm', 'group']) for (const width of [320, 420, 760]) {
      const got = await show(width, kind, answer(stored()) + answer(null, { entry: { status: 'unsure', token: 't' } }), measureUnsure), where = `${kind}, ${width}px (${JSON.stringify(got)})`;
      assert.deepEqual(got.press, [{ words: '기록하기', cursor: 'pointer', asUndo: true, plain: false, tall: true, ring: true, beside: true, inside: true }], where);
      assert.deepEqual([got.whole, got.sameEdge, got.sameSize, got.paper, got.role], [true, true, true, true, 'status'], where);
    }
  });

  await t.test('what could not be kept is said on a line like the others: no red box, the same edge, the same small words', async () => {
    for (const kind of ['dm', 'group']) for (const width of [320, 420, 760]) {
      const got = await show(width, kind, answer(stored()) + answer(null, { entry: { status: 'failed', kept: true } }), measureUnsure), where = `${kind}, ${width}px (${JSON.stringify(got)})`;
      assert.deepEqual([got.whole, got.sameEdge, got.sameSize, got.paper, got.role], [true, true, true, true, 'alert'], where);
      assert.deepEqual(got.press.map(({ words, cursor, beside, inside, ring }) => ({ words, cursor, beside, inside, ring })), [{ words: '닫기', cursor: 'pointer', beside: true, inside: true, ring: true }], where);
      assert.ok(got.height <= 34, where);
    }
  });

  await t.test('while it is being kept the line itself has the keys, and it is seen that it has them', async () => {
    for (const width of [320, 760]) {
      const got = await show(width, 'dm', answer(stored()) + answer(null, { entry: { status: 'running', kept: true } }), measureKeeping), where = `${width}px (${JSON.stringify(got)})`;
      assert.deepEqual([got.places, got.onLine, got.ring, got.still, got.words], [1, true, true, true, '반영 중…'], where); assert.ok(got.height <= 34, where);
    }
  });

  await t.test("what failed but can be pressed again keeps '기록하기' at the end of that same line", async () => {
    for (const kind of ['dm', 'group']) for (const width of [320, 420, 760]) {
      const got = await show(width, kind, answer(stored()) + answer(null, { entry: { status: 'failed', kept: true, token: 't' } }), measureUnsure), where = `${kind}, ${width}px (${JSON.stringify(got)})`;
      assert.deepEqual(got.press.map(({ words, cursor, beside, inside, asUndo }) => [words, cursor, beside, inside, asUndo]), [['닫기', 'pointer', true, true, false], ['기록하기', 'pointer', true, true, true]], where);
      assert.deepEqual([got.whole, got.sameEdge, got.sameSize, got.paper, got.role], [true, true, true, true, 'alert'], where); assert.ok(got.height <= 34, where);
    }
  });
}));
