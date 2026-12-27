// A card sent to the side panel and back is the same card: a running terminal in it goes on, and the tab says what the card's head says.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as SideDock from '../overlay/resources/EGDeskSideDock.sys.mjs';

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const surface = read('../overlay/JS/eg-desk-surface.uc.js');
const helper = read('./egdesk-side-dock-focus-stage.test.mjs');
const miniDOM = new Function(`${helper.slice(helper.indexOf('function miniDOM()'), helper.indexOf('\ntest('))}\nreturn miniDOM;`)();

function panel({ label = () => '터미널 · sh', prefs = {} } = {}) {
  const { doc, canvas, el } = miniDOM();
  const Node = canvas.constructor;
  // Like the browser: a node taken out of the page loses what runs in its iframe; moveBefore refuses a place that is not on the page.
  const lose = node => { if (node.runs) node.runs = false; node.children.forEach(lose); };
  const removeChild = Node.prototype.removeChild;
  let moving = false;
  Node.prototype.removeChild = function (child) { if (!moving && child.isConnected) lose(child); return removeChild.call(this, child); };
  Node.prototype.insertBefore = function (child, before) { child.parentNode?.removeChild(child); child.parentNode = this; this.children.splice(this.children.indexOf(before), 0, child); return child; };
  Node.prototype.moveBefore = function (child, before) {
    if (!this.isConnected || !child.isConnected) throw new Error('HierarchyRequestError');
    moving = true;
    try { if (before) this.insertBefore(child, before); else this.appendChild(child); } finally { moving = false; }
  };
  const win = { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} };
  const dock = SideDock.createSideDock({ window: win, document: doc, el, readPref: () => prefs, onCardLabel: label, onRequestCanvasHost: () => canvas });
  const card = (id, kind) => { const node = el('div', { id, class: `egd-canvas-card egd-${kind}-card` }); node.dataset.deskWindowKind = kind; const frame = el('iframe'); frame.runs = true; node.appendChild(frame); canvas.appendChild(node); return { node, frame }; };
  return { dock, canvas, doc, card };
}

test('도는 터미널을 옆 패널로 보냈다가 책상으로 되돌려도 끊기지 않는다', () => {
  const p = panel(), term = p.card('t', 'terminal');
  assert.equal(p.dock.pinCard(term.node), true);
  assert.notEqual(term.node.parentNode, p.canvas);
  assert.equal(term.frame.runs, true);
  p.dock.unpinCard(term.node);
  assert.deepEqual([term.node.parentNode === p.canvas, term.frame.runs], [true, true]);
});

test('옆 패널에서 위아래로 나눠 보거나 다시 탭으로 보아도 끊기지 않는다', () => {
  const p = panel(), one = p.card('a', 'terminal'), two = p.card('b', 'terminal');
  p.dock.pinCard(one.node); p.dock.pinCard(two.node);
  for (const mode of ['stack', 'tabs', 'stack']) {
    p.dock.setLayoutMode(mode);
    assert.deepEqual([one.frame.runs, two.frame.runs], [true, true], mode);
  }
  p.dock.unpinCard(one.node);
  assert.deepEqual([one.node.parentNode === p.canvas, one.frame.runs, two.frame.runs], [true, true, true]);
});

test('터미널이 이어지면 옆 패널의 탭 이름도 머리의 이름을 따라간다', () => {
  let session = '연결 중';
  const p = panel({ label: () => `터미널 · ${session}` }), term = p.card('t', 'terminal');
  p.dock.pinCard(term.node);
  const tab = () => { const all = []; const walk = n => { if (n.classList.contains('egd-side-dock-tab-label')) all.push(n.textContent); n.children.forEach(walk); }; walk(p.doc.documentElement); return all; };
  assert.deepEqual(tab(), ['터미널 · 연결 중']);
  session = 'sh';
  assert.equal(p.dock.refreshTabLabel(term.node), true);
  assert.deepEqual(tab(), ['터미널 · sh']);
  const zone = read('../overlay/resources/surface/EGDeskSurfaceTerminal.mjs');
  assert.match(zone, /state\.sideDock\?\.refreshTabLabel\?\.\(card\)/);
  assert.match(surface, /refreshTabLabel: \(card\) => sideDockInstance\?\.refreshTabLabel\?\.\(card\) === true/);
});
