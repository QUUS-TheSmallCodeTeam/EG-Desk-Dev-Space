// A card sent to the side panel and back crosses the window; where it went has to be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const surface = read('../overlay/JS/eg-desk-surface.uc.js');
const helper = read('./egdesk-side-dock-focus-stage.test.mjs');
const miniDOM = new Function(`${helper.slice(helper.indexOf('function miniDOM()'), helper.indexOf('\ntest('))}\nreturn miniDOM;`)();

function desk({ reduced = false, inPanel = true, round } = {}) {
  const attrs = new Set(), presses = new Set(), runs = [];
  const panel = { setAttribute: name => attrs.add(name), removeAttribute: name => attrs.delete(name) };
  const card = { isConnected: true, hidden: false, box: { left: 130, top: 546, width: 254, height: 166 }, offsetWidth: 254, offsetHeight: 166,
    getBoundingClientRect() { return this.box; }, closest: () => (inPanel ? panel : null),
    animate(frames, timing) { let done; const run = { frames, timing, cancelled: 0, cancel() { this.cancelled += 1; }, finished: new Promise(resolve => { done = resolve; }) }; run.finish = done; runs.push(run); return run; } };
  const ctx = { designVirtualWatch: { isOn: () => true }, prefersReducedMotion: () => reduced, state: {}, document: { documentElement: {} },
    window: { getComputedStyle: () => ({ borderTopLeftRadius: round, getPropertyValue: name => ({ '--egdv-dur': '190ms', '--egdv-ease': 'cubic-bezier(.2, .8, .2, 1)' })[name] ?? '' }),
      requestAnimationFrame() {}, addEventListener: (type, fn) => presses.add(fn), removeEventListener: (type, fn) => presses.delete(fn) } };
  const start = surface.indexOf('  const travelling = new Set();');
  assert.ok(start > 0);
  const end = surface.indexOf('  function endTravels()');
  vm.runInNewContext(`${surface.slice(start, surface.indexOf('\n', end))}\nglobalThis.cardTravel = cardTravel;`, ctx);
  const move = () => { const go = ctx.cardTravel([card]); card.box = { left: 1021, top: 112, width: 418, height: 787 }; card.offsetWidth = 418; card.offsetHeight = 787; go?.(); };
  return { move, runs, attrs, presses };
}

test('옆 패널로 보낸 카드는 있던 자리에서 있던 크기로 떠난다', () => {
  const { move, runs, attrs } = desk();
  move();
  assert.equal(runs.length, 1);
  const [from, to] = runs[0].frames;
  assert.equal(from.translate, '-891px 434px');
  assert.ok(Math.abs(Number(from.scale) - 254 / 418) < 1e-9);
  assert.ok(Math.abs((787 - parseFloat(from.clipPath.split(' ')[2])) * Number(from.scale) - 166) < 0.01, 'as tall as it was on the desk');
  assert.deepEqual([to.translate, to.scale], ['0px 0px', '1']);
  assert.deepEqual([runs[0].timing.duration, runs[0].timing.easing], [190, 'cubic-bezier(.2, .8, .2, 1)']);
  assert.ok(attrs.has('data-egd-card-arriving'), 'the panel does not cut it off on the way');
});

test('움직임 줄이기에서는 바로 놓이고, 누르면 그 자리에서 끝난다', async () => {
  const still = desk({ reduced: true });
  still.move();
  assert.equal(still.runs.length, 0);
  const d = desk();
  d.move();
  for (const press of [...d.presses]) press();
  assert.deepEqual([d.runs[0].cancelled, d.attrs.size, d.presses.size], [1, 0, 0]);
  const e = desk();
  e.move(); e.runs[0].finish(); await null; await null;
  assert.deepEqual([e.attrs.size, e.presses.size], [0, 0], 'nothing is left once it has arrived');
});

test('옆 패널은 카드를 옮기기 전에 자리를 묻고 옮긴 뒤에 떠나보낸다', () => {
  const { doc, canvas, el } = miniDOM();
  const log = [];
  const win = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
  const where = card => (card.parentNode === canvas ? 'desk' : 'panel');
  const dock = SideDock.createSideDock({ window: win, document: doc, el, readPref: () => ({}), onRequestCanvasHost: () => canvas,
    onCardTravel: card => { log.push(`from ${where(card)}`); return () => log.push(`to ${where(card)}`); } });
  const card = el('div', { id: 'a', class: 'egd-canvas-card' });
  canvas.appendChild(card);
  dock.pinCard(card);
  dock.unpinCard(card, { focus: false });
  assert.deepEqual(log, ['from desk', 'to panel', 'from panel', 'to desk']);
  dock.pinCard(card); log.length = 0;
  dock.unpinCard(card, { focus: false, travel: false });
  assert.deepEqual(log, [], 'a card that fills the view next has its own way there');
});

test('옮겨 가는 중에 크게 보면 옮겨 가기를 끝내고 내린다', () => {
  const src = surface.match(/  function unpinCardBeforeFullscreen\(card\) \{[\s\S]*?\n  \}\n/)[0];
  const log = [];
  const go = new Function('sideDockInstance', 'endTravels', `${src}; return unpinCardBeforeFullscreen;`)({ isPinned: card => card.pinned, unpinCard: () => log.push('unpin') }, () => log.push('end'));
  go({ pinned: true });
  go({ pinned: false });
  assert.deepEqual(log, ['end', 'unpin', 'end']);
});

test('나눈 옆 패널도 들어오는 카드를 자르지 않는다', () => {
  const css = read('../overlay/CSS/eg-desk-surface.uc.css').replace(/\/\*[\s\S]*?\*\//g, '');
  // ids, then classes and attributes: enough for these selectors, where :is() holds one simple part.
  const weight = sel => [(sel.match(/#/g) || []).length, (sel.replace(/:is\([^)]*\)/g, '.x').match(/\.[\w-]+|\[|:root/g) || []).length];
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, head, body]) => head.split(/,(?![^(]*\))/).map(sel => [sel.trim(), body]));
  for (const part of ['egd-side-dock-stage', 'egd-side-dock-stack-item', 'egd-side-dock-stack-body']) {
    const last = sel => sel.split(/\s+(?![^([]*[)\]])/).at(-1);
    const own = rules.filter(([sel, body]) => last(sel).includes(part) && /overflow(-[xy])?:/.test(body) && !sel.includes('::'));
    const open = own.filter(([sel, body]) => sel.includes('[data-egd-card-arriving]') && /overflow: visible/.test(body)).map(([sel]) => weight(sel));
    assert.ok(open.length, part);
    for (const [sel] of own.filter(([sel]) => !sel.includes('[data-egd-card-arriving]'))) {
      const w = weight(sel);
      assert.ok(open.some(o => o[0] > w[0] || (o[0] === w[0] && o[1] >= w[1])), `${part} is still cut by ${sel}`);
    }
  }
});

test('옆 패널로 가는 카드는 책상에서처럼 모서리가 둥근 채 떠나 패널의 각진 모서리로 놓인다', () => {
  const { move, runs } = desk({ round: '18px' });
  move();
  const [from, to] = runs[0].frames, corner = Number(from.clipPath.match(/ round ([\d.]+)px\)$/)[1]);
  assert.ok(Math.abs(corner * Number(from.scale) - 18) < 1e-9, 'as round on the screen as it was on the desk');
  assert.equal(to.clipPath, 'inset(0px 0px 0px 0px round 0px)');
  const back = desk({ round: '18px', inPanel: false });
  back.move();
  assert.equal(back.runs[0].frames[0].clipPath, undefined, 'on the desk its own corners do');
});
