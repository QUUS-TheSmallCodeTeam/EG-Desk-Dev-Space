// The way back to the list and what the card is held by stand side by side: each is pressed on all of itself, with the tools out as at rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const surface = read('JS/eg-desk-surface.uc.js');
// The drawings as the app makes them: 18 wide unless a rule says otherwise.
const shapes = new Function(`const DESK_ICON_SHAPES = {${surface.match(/\n    grip: .*/)[0]}${surface.match(/\n    back: .*/)[0]}\n  };\nreturn DESK_ICON_SHAPES;`)();
assert.match(surface, /class: className, viewBox: '0 0 24 24', width: '18', height: '18',/);
const icon = name => `<svg class="egd-ui-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8">${shapes[name].map(([tag, props]) => `<${tag} ${Object.entries(props).map(([key, value]) => `${key}="${value}"`).join(' ')}/>`).join('')}</svg>`;
const back = `<button class="egd-codex-conversation-back">${icon('back')}</button>`, menu = '<button class="egd-codex-conversation-menu-trigger" aria-expanded="false">m</button>';
const dm = `<div class="egd-codex-conversation-hud-head" data-kind="dm">${back}<div class="egd-codex-conversation-hud-center"><h2 class="egd-codex-conversation-hud-title">견적 두 개 비교해 줘</h2></div>${menu}</div>`;
const room = `<div class="egd-codex-thread-active-head">${back}<div class="egd-codex-thread-members-row"><div class="egd-codex-thread-members"></div></div><div class="egd-codex-thread-active-title">납품 준비</div>${menu}</div>`;
const card = (id, left, head) => `<div id="${id}" class="egd-canvas-card egd-desk-window egd-chat-card" style="position:absolute;left:${left}px;top:100px;width:420px;height:400px">
  <div class="egd-chat-card-head"><div class="egd-chat-card-header"><div class="egd-chat-card-title-group"><span class="egd-window-grip">${icon('grip')}</span><div class="egd-chat-card-title">x</div></div></div></div>
  <div class="egd-chat-card-body"><div class="egd-codex-conversation-pane">${head}<div class="egd-codex-messages"></div></div></div>${['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map(side => `<div class="egd-card-resize-hit egd-card-resize-hit-${side}"></div>`).join('')}</div>`;
const page = `<!doctype html><html class="egd-design-virtual" data-egd-edge-context-bar="1" data-egd-card-chrome-layer="1" data-egd-chat-header-single-line="1"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style>
<style>html{margin:0;height:100%}#egd-canvas-layer{position:absolute;inset:0}</style></head><body><div id="egd-canvas-layer">${card('dm', 40, dm)}${card('room', 520, room)}</div></body></html>`;

test('the arrow back to the list is pressed on all of its 24 px, and the points beside it are a place to hold the card by', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-back-grip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'page.html'), page);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1284, 700);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      const look = () => session.call(async () => {
        const settle = async () => { await new Promise(done => setTimeout(done, 350)); await Promise.all(document.getAnimations().map(fade => fade.finished.catch(() => {}))); }, out = {};
        for (const id of ['dm', 'room']) for (const state of ['rest', 'hand', 'chosen']) {
          const host = document.getElementById(id), arrow = host.querySelector('.egd-codex-conversation-back'), grip = host.querySelector('.egd-window-grip');
          host.classList.toggle('egd-entity-active', state === 'chosen');
          if (state === 'hand') host.querySelector('.egd-codex-conversation-menu-trigger').focus({ focusVisible: true, preventScroll: true }); else document.activeElement?.blur?.();
          await settle();
          const edge = host.getBoundingClientRect(), at = node => { const box = node.getBoundingClientRect(); return { left: box.left - edge.left, right: box.right - edge.left, width: box.width, height: box.height }; };
          // Every point of it, the round corners aside.
          const missed = (node) => { const box = node.getBoundingClientRect(), lost = {};
            for (let x = .5; x < box.width; x += 1) for (let y = .5; y < box.height; y += 1) {
              if ((x < 5 || x > box.width - 5) && (y < 5 || y > box.height - 5)) continue;
              const hit = document.elementFromPoint(box.left + x, box.top + y);
              if (hit !== node && !node.contains(hit)) { const name = hit?.closest('[class]')?.getAttribute('class') || 'none'; lost[name] = (lost[name] || 0) + 1; }
            } return lost; };
          const drawn = [...grip.querySelectorAll('circle')].map(at);
          out[`${id} ${state}`] = { arrow: at(arrow), grip: at(grip), mark: at(arrow.querySelector('path')), arrowLost: missed(arrow), gripLost: missed(grip), shown: Math.round(getComputedStyle(grip).opacity),
            points: { left: Math.min(...drawn.map(box => box.left)), right: Math.max(...drawn.map(box => box.right)) } };
        }
        return out;
      });
      const plain = await look();
      await session.setEmulatedMedia([{ name: 'prefers-contrast', value: 'more' }]);
      return { plain, lined: await look(), contrast: await session.call(() => matchMedia('(prefers-contrast: more)').matches) };
    }, { prefix: 'egdesk-back-grip-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  for (const [kind, heads] of [['', seen.plain], ...(seen.contrast ? [['lined ', seen.lined]] : [])]) for (const [name, one] of Object.entries(heads)) {
    const where = `${kind}${name}: ${JSON.stringify(one)}`;
    assert.ok(one.arrow.width >= 24 && one.arrow.height >= 24, where);
    assert.deepEqual(one.arrowLost, {}, `the arrow is pressed on all of itself, ${where}`);
    assert.ok(one.grip.right <= one.arrow.left, `the two do not lie over each other, ${where}`);
    assert.ok(one.grip.left >= 0 && one.grip.width >= 10 && one.grip.height >= 28, `there is something to hold, ${where}`);
    assert.deepEqual(one.gripLost, {}, `and all of it holds, ${where}`);
    assert.ok(one.points.left >= one.grip.left && one.points.right <= one.grip.right, `the points are drawn where they hold, ${where}`);
    assert.ok(one.mark.left - one.points.right >= 5, `and stand clear of the arrow, ${where}`);
  }
  // Here the sheet is the page's own; the app loads it as the user's, where the size written on the drawing would win.
  assert.match(read('CSS/eg-desk-surface.uc.css'), /\.egd-window-grip > \*\|\*\.egd-ui-icon \{ width: 16px !important; height: 16px !important;/);
  for (const id of ['dm', 'room']) {
    const [rest, hand, chosen] = ['rest', 'hand', 'chosen'].map(state => seen.plain[`${id} ${state}`]);
    assert.deepEqual([rest.shown, hand.shown], [0, 1], id);
    assert.deepEqual([hand.arrow, chosen.arrow, hand.grip, chosen.grip], [rest.arrow, rest.arrow, rest.grip, rest.grip], `nothing moves as the points come, ${id}`);
  }
});
