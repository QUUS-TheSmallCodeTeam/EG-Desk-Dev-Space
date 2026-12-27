// Drawing a Board: how to do it and the name being typed are not hidden by a card, and a name already typed is kept when the hand goes on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

function naming({ saves = true } = {}) {
  const start = surface.indexOf('  function boardDrawName('), source = surface.slice(start, surface.indexOf('\n  }', start) + 4);
  const on = {}, saved = [];
  let ended = 0, input;
  const node = () => ({ style: {}, classList: { add() {} }, children: [], attrs: {}, listeners: {}, removeAttribute() {}, focus() {},
    setAttribute(name, value) { this.attrs[name] = value; }, addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { this.children.push(child); }, contains(target) { return target === this || target === input; } });
  const box = node();
  new Function('BoardDraw', 'window', 'document', 'el', 'deskIcon', 'syncBoardDrawBanner', 'boardDrawEnd', 'boardDrawCommit', `return ${source.trim()};`)(
    BoardDraw, { addEventListener: (type, fn) => { on[type] = fn; }, removeEventListener() {} }, { documentElement: { dataset: {} } },
    tag => { const made = node(); if (tag === 'input') { input = made; input.value = ''; } return made; }, () => null, () => {},
    () => { ended += 1; }, (rect, name) => { saved.push(name); return saves; })({ box }, { x: 0, y: 0, width: 300, height: 200 });
  return { input, saved, press: target => on.mousedown({ target }), ended: () => ended };
}

test('보드 이름을 쓰고 다른 곳을 누르면 그 이름으로 저장된다', () => {
  const typed = naming();
  typed.input.value = ' 견적 비교 ';
  typed.press(typed.input);
  assert.deepEqual([typed.saved, typed.ended()], [[], 0], 'a press on the name itself goes on writing');
  typed.press({});
  assert.deepEqual([typed.saved, typed.ended()], [['견적 비교'], 1]);

  const empty = naming();
  empty.press({});
  assert.deepEqual([empty.saved, empty.ended()], [[], 1], 'with no name nothing is made');

  const refused = naming({ saves: false });
  refused.input.value = '견적';
  refused.press({});
  assert.deepEqual([refused.ended(), refused.input.attrs['aria-invalid']], [0, 'true'], 'a name that could not be saved stays to be tried again');

  const escaped = naming();
  escaped.input.value = '견적';
  escaped.input.listeners.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  assert.deepEqual([escaped.saved, escaped.ended()], [[], 1]);
});

test('보드를 그리는 동안 안내 글과 이름 칸이 카드에 가리지 않는다', () => {
  const head = css.match(/:root\.egd-design-virtual \.egd-board-draw-head \{([^}]*)\}/)?.[1] || '';
  assert.ok(Number(head.match(/z-index: (\d+)/)?.[1]) > 2147480000, 'above the cards and the names of Boards');
  assert.match(head, /background: var\(--egd-surface-elevated\)/);
  assert.match(head, /scale\(calc\(1 \/ var\(--egd-camera-zoom, 1\)\)\)/);
  assert.match(css, /:has\([^{]*#egd-board-draw-banner\) #egd-edge-context-bar \{\s*display: none !important;/);
});

test('멀리서도 보드 이름은 화면에서 같은 크기이고, 카드 이름보다 한 줄 위에 선다', () => {
  const rule = css.match(/\n:root[^{\n]*\.egd-board-region\[data-drawn="true"\] > \.egd-board-region-head > \.egd-board-region-title \{\n([^}]*)\}/)?.[1] || '';
  const k = zoom => Math.max(1, 1 / zoom);
  assert.match(rule, /--egdv-name-k: max\(1, 1 \/ var\(--egd-camera-zoom, 1\)\);/);
  assert.match(rule, /[^-]scale: var\(--egdv-name-k\);/);
  assert.match(rule, /max-width: calc\(100% \/ var\(--egdv-name-k\)\);/, 'cut with … at the edge of its Board');
  const [, most, slope] = rule.match(/translate: 0 calc\(-1 \* min\((\d+)px, \(var\(--egdv-name-k\) - 1\) \* (\d+)px\) \* var\(--egdv-name-k\)\);/) || [];
  const lift = zoom => Math.min(Number(most), (k(zoom) - 1) * Number(slope));
  assert.equal(lift(1), 0, 'nothing moves at 100% and closer');
  for (const zoom of [0.45, 0.18, 0.1]) assert.ok(lift(zoom) >= 14 + 4, `the name of a card (14px, 4px above it) stays free at ${zoom}`);
});
