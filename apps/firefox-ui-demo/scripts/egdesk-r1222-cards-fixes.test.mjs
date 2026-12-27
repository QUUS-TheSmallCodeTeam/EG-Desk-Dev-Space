import test from 'node:test';
import assert from 'node:assert/strict';
import { isOption1VisibleTitleTarget } from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

const doc = { documentElement: { getAttribute: () => '1' } };
function node(cls, parentElement, tag = 'div') {
  const classes = new Set(cls.split(' '));
  const item = {
    children: [], parentElement, classList: { contains: c => classes.has(c) },
    contains(other) { return Boolean(other && (other === this || this.contains(other.parentElement))); },
    closest(selector) {
      return selector.split(', ').some(s => s === tag || (s.startsWith('.') && classes.has(s.slice(1))))
        ? this : parentElement?.closest?.(selector) || null;
    },
  };
  parentElement?.children?.push(item);
  return item;
}
for (const kind of ['file', 'terminal', 'widget']) {
  test(`window header padding starts dragging ${kind}, not controls or body`, () => {
    const card = node(`egd-canvas-card egd-${kind}-card`, { id: 'egd-canvas-layer' });
    const header = node('egd-card-header egd-desk-window-header', card);
    const title = node('egd-desk-window-titlebar', header);
    for (const excluded of [node('egd-desk-window-toolbar', header), node('egd-card-resize-hit', title),
      node('egd-desk-port', title, 'button'), node('egd-desk-window-action', title, 'button'), node('body', card)]) {
      assert.equal(isOption1VisibleTitleTarget(excluded, doc), false);
    }
    assert.equal(isOption1VisibleTitleTarget(title, doc), true);
    assert.equal(isOption1VisibleTitleTarget(header, doc), true);
  });
}

import { computeQuickbarPlacement } from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const chat = box(567, 158, 405, 578);
const options = { viewportWidth: 1440, viewportHeight: 900, barWidth: 194, barHeight: 36 };
test('a visible status badge cannot be covered by the quickbar', () => {
  const badge = box(567, 91, 176, 29);
  const result = computeQuickbarPlacement(chat, { ...options, onsiteRects: [badge] });
  assert.equal(result.placement, 'below');
  assert.ok(result.top >= chat.bottom);
});
test('the badge slot keeps the same button target before, during and after a run', () => {
  const reserved = { ...options, reserveOnsite: true, zoom: 0.96 };
  const idle = computeQuickbarPlacement(chat, reserved);
  assert.equal(idle.placement, 'below');
  for (const width of [136, 208, 0]) {
    assert.deepEqual(computeQuickbarPlacement(chat, { ...reserved, onsiteRects: [box(567, 91, width, 29)] }), idle);
  }
});
test('pinned and below candidates also respect status badges', () => {
  const result = computeQuickbarPlacement(box(440, 40, 300, 490), {
    ...options, onsiteRects: [box(440, 56, 270, 28), box(440, 536, 270, 28)],
  });
  assert.equal(result.placement, 'pinned-top');
  assert.ok(result.top >= 88);
});

test('an approval bar prefers a free existing slot to the chart body', () => {
  const approval = box(130, 400, 420, 285);
  const chart = box(130, 119, 400, 240);
  const opts = { ...options, viewportHeight: 1050, contentBoxes: [chart] };
  assert.equal(computeQuickbarPlacement(approval, opts).placement, 'below');
  assert.equal(computeQuickbarPlacement(approval, { ...opts, neighborBoxes: [box(130, 678, 780, 32)] }).placement, 'pinned-top');
  assert.equal(computeQuickbarPlacement(approval, { ...opts, contentBoxes: [box(0, 0, 1440, 1050)] }).placement, 'above');
});

test('in a narrow window the quick actions sit just above the bottom controls, never under them', () => {
  const card = box(111, 128, 889, 562), dock = box(426, 710, 172, 45), zoom = box(15, 712, 234, 42), tools = box(730, 710, 280, 43);
  const narrow = { ...options, viewportWidth: 1024, viewportHeight: 768, dockRect: dock, fixedRects: [zoom, tools], neighborBoxes: [box(158, 0, 856, 115)] };
  const spot = computeQuickbarPlacement(card, narrow);
  assert.equal(spot.placement, 'below');
  for (const control of [dock, zoom, tools]) {
    assert.ok(spot.top + options.barHeight <= control.top || spot.left + options.barWidth <= control.left || control.right <= spot.left);
  }
  assert.ok(spot.top + options.barHeight > card.bottom - 2 * options.barHeight, 'it covers at most the lower edge of its own card');
  const wide = { ...narrow, viewportWidth: 1440, dockRect: box(567, 710, 306, 45), fixedRects: [zoom] };
  assert.deepEqual(computeQuickbarPlacement(card, wide), computeQuickbarPlacement(card, { ...wide, fixedRects: [] }), 'with room beside the dock nothing changes');
});

test('the quick actions slide past a board name instead of covering it, and go below when there is no room beside it', () => {
  const browser = box(202, 169, 1161, 652), name = box(657, 86, 45, 13);
  const plain = computeQuickbarPlacement(browser, options), past = computeQuickbarPlacement(browser, { ...options, nameBoxes: [name] });
  assert.equal(plain.placement, 'above');
  assert.deepEqual([past.placement, past.top], ['above', plain.top], 'the same row');
  assert.ok(past.left >= name.right && past.left + options.barWidth <= browser.right);
  const memo = box(829, 251, 266, 170);
  assert.equal(computeQuickbarPlacement(memo, { ...options, nameBoxes: [box(844, 203, 150, 13)] }).placement, 'below');
  assert.deepEqual(computeQuickbarPlacement(memo, { ...options, nameBoxes: [box(700, 203, 60, 13)] }), computeQuickbarPlacement(memo, options), 'a name beside the bar changes nothing');
});

test('the name of an open conversation takes hold of a chat card like its header, the buttons beside it do not', () => {
  for (const cls of ['egd-codex-conversation-hud-head', 'egd-codex-thread-active-head']) {
    const card = node('egd-canvas-card egd-chat-card', { id: 'egd-canvas-layer' });
    node('egd-chat-card-header', node('egd-chat-card-head', card));
    const body = node('egd-chat-card-body', card), head = node(cls, body);
    assert.equal(isOption1VisibleTitleTarget(node('egd-codex-conversation-hud-title', head, 'h2'), doc), true, cls);
    assert.equal(isOption1VisibleTitleTarget(node('egd-codex-conversation-back', head, 'button'), doc), false, cls);
    assert.equal(isOption1VisibleTitleTarget(node('egd-codex-messages', body), doc), false, cls);
  }
});

test('a press on that name starts the move that ⌘Z takes back, with Shift it picks the card', async () => {
  const layer = await import('../overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  const { readFileSync } = await import('node:fs');
  const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const at = surface.indexOf('    // The name of an open conversation is not in the window header');
  assert.ok(at > 0);
  const card = node('egd-canvas-card egd-chat-card', { id: 'egd-canvas-layer' });
  card.id = 'chat-1';
  node('egd-chat-card-header', node('egd-chat-card-head', card));
  const head = node('egd-codex-conversation-hud-head', node('egd-chat-card-body', card));
  const title = node('egd-codex-conversation-hud-title', head, 'h2'), back = node('egd-codex-conversation-back', head, 'button');
  const started = [];
  let press;
  const picked = new Function('window', 'document', 'cardChromeLayerModule', 'cardOf', 'state', 'beginGesture', 'isCardFullscreen', 'selectedCards', 'CanvasLayout',
    `let shiftPick = null; const cardChromeLayerOn = () => true; ${surface.slice(at, surface.indexOf('    }, true);\n', at) + 14)} return () => shiftPick;`)(
    { addEventListener: (type, fn) => { press = fn; } }, doc, layer, () => card, {}, (el, mode) => started.push([el.id, mode]), () => false, () => [], { expandCanvasGroupSelection: (_, ids) => ids });
  press({ target: back, button: 0 });
  assert.deepEqual(started, []);
  press({ target: title, button: 0 });
  assert.deepEqual(started, [['chat-1', 'move']]);
  press({ target: title, button: 0, shiftKey: true, preventDefault() {} });
  assert.equal(started.length, 1);
  assert.equal(picked().card, card);
});
