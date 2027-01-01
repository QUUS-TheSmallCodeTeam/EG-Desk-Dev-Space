// A closing cross shows the button that will bring the card back, and that button shows the card where it will stand. Neither changes anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createReopenPreview, watchReopenPreview, placeInSight, REOPEN_PLACE_WORDS } from '../overlay/resources/EGDeskReopenPreview.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

function desk({ chip = null, seen = { left: 0, top: 0, right: 1000, bottom: 800 } } = {}) {
  const el = (tag, props = {}, ...children) => {
    const node = { tag, props, attrs: new Set(), style: { values: {}, setProperty(name, value) { this.values[name] = value; } }, children: children.filter(Boolean), parent: null, offsetWidth: 80,
      get text() { return this.children.map(child => (typeof child === 'string' ? child : child.text || '')).join(' ').trim(); },
      setAttribute(name) { this.attrs.add(name); }, removeAttribute(name) { this.attrs.delete(name); },
      appendChild(child) { child.parent = this; this.children.push(child); }, remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; } };
    return node;
  };
  const dock = el('div'), layer = el('div'), timers = new Map(); let id = 0;
  const cross = { closes: { control: 'cross', name: '메모 · 일정 메모' } }, other = { closes: { control: 'other', name: '안내 페이지' } }, ground = {};
  const rect = { x: 100, y: 120, width: 320, height: 200 };
  const button = { returns: { control: 'button', kind: 'memo', name: '메모 · 일정 메모', words: '일정 메모\n시연은 금요일 오전', rect, folded: false } };
  const asked = [];
  const preview = createReopenPreview({ el, icon: () => el('i'), again: '다시 열기', dock: () => dock, layer: () => layer, chip: () => chip, seen: () => seen,
    closing: node => { asked.push(node); return node.closes || null; }, returning: node => node.returns || null,
    setTimer: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimer: key => timers.delete(key) });
  const pass = () => { for (const [key, { fn }] of [...timers]) { timers.delete(key); fn(); } };
  const on = host => host.children.filter(node => node.attrs.has('data-shown'));
  return { preview, dock, layer, cross, other, ground, button, on, pass, timers, asked };
}

test('the cross shows the button that will bring the card back, over the Dock, by the name of the card', () => {
  const d = desk();
  d.preview.over(d.cross);
  const [seat] = d.on(d.dock);
  assert.deepEqual([seat.props.class, seat.props['aria-hidden'], seat.tag, seat.text], ['egd-reopen-seat', 'true', 'span', '메모 · 일정 메모 다시 열기']);
  assert.equal(d.on(d.layer).length, 0);
  d.preview.over(d.cross); assert.equal(d.on(d.dock)[0], seat, 'drawn once while the hand stays');
  d.preview.over(d.other); assert.equal(d.dock.children.length, 1); assert.equal(d.on(d.dock)[0].text, '안내 페이지 다시 열기');
  d.preview.over(d.ground); assert.equal(d.on(d.dock).length, 0); d.pass(); assert.equal(d.dock.children.length, 0, 'and nothing is left of it');
});

test('beside a card closed before it stands over the button of that one', () => {
  const d = desk({ chip: { offsetHeight: 30 } });
  d.preview.over(d.cross);
  assert.equal(d.on(d.dock)[0].style.values['--egdv-reopen-under'], '34px');
});

test('the button shows the card where it stood, a memo with its words', () => {
  const d = desk();
  d.preview.over(d.button);
  const [place] = d.on(d.layer);
  assert.deepEqual(place.props.style, { left: '100px', top: '120px', width: '320px', height: '200px' });
  assert.equal(place.text, '일정 메모\n시연은 금요일 오전'); assert.equal(place.props.data.kind, 'memo');
  d.button.returns = { ...d.button.returns, words: '', name: '빈 메모' }; d.preview.over(d.button); assert.equal(d.on(d.layer)[0].text, '빈 메모');
  d.button.returns = { ...d.button.returns, words: '글', folded: true, name: '메모 · 글' }; d.preview.over(d.button);
  assert.equal(d.on(d.layer)[0].props.style.height, undefined, 'a folded card is a head and nothing under it'); assert.equal(d.on(d.layer)[0].text, '메모 · 글');
  d.preview.pressed(); d.button.returns = { ...d.button.returns, words: '가'.repeat(5000), folded: false }; d.preview.over(d.button); assert.equal(d.on(d.layer)[0].text.length, REOPEN_PLACE_WORDS);
});

test('a place out of sight is not drawn, and one that was drawn goes', () => {
  assert.equal(placeInSight({ x: 990, y: 0, width: 50, height: 50 }, { left: 0, top: 0, right: 1000, bottom: 800 }), true);
  for (const rect of [{ x: 1000, y: 0, width: 50, height: 50 }, { x: -50, y: 0, width: 50, height: 50 }, { x: 0, y: 0, width: 0, height: 50 }, { x: NaN, y: 0, width: 9, height: 9 }, null]) assert.equal(placeInSight(rect, { left: 0, top: 0, right: 1000, bottom: 800 }), false);
  const d = desk(); d.preview.over(d.button); d.button.returns = { ...d.button.returns, rect: { x: 5000, y: 0, width: 10, height: 10 } }; d.preview.over(d.button);
  assert.equal(d.on(d.layer).length, 0);
});

test('the keyboard is heard where the hand is on nothing, and a press takes the picture away at once', () => {
  const d = desk();
  d.preview.focus(d.button); assert.equal(d.on(d.layer).length, 1);
  d.preview.over(d.cross); assert.deepEqual([d.on(d.layer).length, d.on(d.dock).length], [0, 1], 'the hand first');
  d.preview.over(d.ground); assert.deepEqual([d.on(d.layer).length, d.on(d.dock).length], [1, 0]);
  d.preview.pressed(); assert.deepEqual([d.on(d.layer).length, d.on(d.dock).length], [0, 0]);
  d.pass(); assert.deepEqual([d.layer.children.length, d.dock.children.length, d.timers.size], [0, 0, 0]);
  d.preview.over(d.button); assert.equal(d.on(d.layer).length, 1, 'the button that goes on to the next card shows that one');
});

test('the window is heard only while there is a button that brings cards back', () => {
  const heard = {}, said = []; let on = false;
  const window = { addEventListener: (type, fn) => { heard[type] = fn; } }, node = visible => ({ closest() {}, matches: () => visible });
  const preview = { over: value => said.push(['over', value]), focus: value => said.push(['focus', value]), pressed: () => said.push(['pressed']), clear: () => said.push(['clear']) };
  watchReopenPreview(window, preview, () => on);
  const target = node(true), hidden = node(false);
  heard.pointerover({ target }); on = true;
  heard.pointerover({ target }); heard.pointerover({ target, pointerType: 'touch' }); heard.pointerout({ relatedTarget: target }); heard.pointerout({ relatedTarget: null });
  heard.focusin({ target }); heard.focusin({ target: hidden }); heard.focusout({}); heard.click({});
  assert.deepEqual(said, [['clear'], ['over', target], ['over', null], ['focus', target], ['focus', null], ['focus', null], ['pressed']]);
});

test('the pictures are not for pressing, and are styled as places something is about to take', () => {
  const part = source.slice(source.indexOf('EGD-DESIGN-V9-REOPENPREVIEW-JS-BEGIN'), source.indexOf('EGD-DESIGN-V9-REOPENPREVIEW-JS-END'));
  assert.match(part, /serializeCardState\(card\) \? \{ control, name: focusSwitcherCardTitle\(card\) \} : null/, 'a card that could not come back shows no button');
  assert.match(source, /name\), \{ _reopenRecord: record \}\)/, 'each name in the list knows its card');
  const rule = css.slice(css.indexOf(':root.egd-design-virtual #egd-dock > .egd-reopen-seat,'), css.indexOf('.egd-reopen-seat[data-shown]'));
  for (const line of ['pointer-events: none;', 'opacity: 0;', 'dashed', 'var(--egdv-reveal-dur)', 'var(--egdv-reveal-out)']) assert.ok(rule.includes(line), line);
});

test('the picture of a card lies where the card will lie: in front of the others, as large as it is, its words in their place', () => {
  const rule = name => { const at = css.lastIndexOf(name); /* the first is what both pictures share */ assert.ok(at > 0, name); return css.slice(at, css.indexOf('}', at)); };
  const place = rule(':root.egd-design-virtual #egd-canvas-layer > .egd-reopen-place {');
  assert.match(source, /let cardZ = 40000;/, 'cards count up from here');
  assert.ok(Number(/z-index: (\d+);/.exec(place)?.[1]) >= 90000, 'a card that comes back comes to the front');
  assert.match(place, /box-sizing: content-box;/, 'the edge of a card is outside of its size');
  assert.match(css, /\.egd-reopen-place-words \{ padding: 40px 17px 0; font: 400 calc\(13px \/ var\(--egdv-place-from\)\)\/1\.45 /, 'the words of a memo, as large as one can read them from afar');
  assert.match(rule(':root.egd-design-virtual #egd-dock > .egd-reopen-seat {'), /min-height: 32px;/, 'as high as the button that comes');
});

test('in a narrow window the button over the Dock is not cut off, and keeps clear of the zoom control', () => {
  const at = css.indexOf('@media (min-width: 520px) and (max-width: 700px) {\n  :root.egd-design-virtual:not(.egd-side-dock-open) #egd-dock { overflow: visible; }');
  assert.ok(at > 0, 'the Dock that scrolls sideways cuts off what stands over it');
  assert.match(css.slice(at, at + 400), /#egd-dock > :is\(\.egd-dock-btn\.egd-reopen-chip, \.egd-reopen-seat\) \{ max-width: calc\(50vw \+ 50% - 251px\); \}/);
});
