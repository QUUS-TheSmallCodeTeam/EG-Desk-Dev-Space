import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = name => readFileSync(new URL(`../overlay/${name}`, import.meta.url), 'utf8');
const css = read('CSS/eg-desk-surface.uc.css');
const layerSource = read('resources/EGDeskCardChromeLayer.sys.mjs').replace(/^export /gm, '');
const surface = read('JS/eg-desk-surface.uc.js');
const backAction = surface.match(/class: 'egd-codex-conversation-back',[^]*?onclick: (\(\) => \{[^}]+\})/)[1];

test('single-line chat header: the grip moves the card and the back button opens the list', async () => {
  await withHeadlessGecko(async browser => {
    const result = await browser.call((css, layerSource, backAction) => {
      document.documentElement.className = 'egd-design-virtual';
      document.documentElement.dataset.egdChatHeaderSingleLine = '1';
      document.documentElement.dataset.egdEdgeContextBar = '1';
      document.head.appendChild(document.createElement('style')).textContent = css;
      document.body.innerHTML = `<div id="egd-canvas-viewport"><div id="egd-canvas-layer">
        <div id="chat" class="egd-canvas-card egd-chat-card egd-entity-active" style="position:absolute;left:50px;top:80px;width:420px;height:400px">
          <div class="egd-chat-card-head"><div class="egd-chat-card-header">
            <div class="egd-chat-card-title-group"><span class="egd-window-grip"></span></div>
            <button class="egd-desk-window-board-menu" data-owned="none"></button>
          </div></div>
          <div class="egd-chat-card-body"><div class="egd-codex-conversation-pane"><div class="egd-codex-conversation-hud-head">
            <button class="egd-codex-conversation-back"></button><div class="egd-codex-conversation-hud-center">Codex</div>
          </div></div></div>
        </div></div></div>`;
      const layer = document.getElementById('egd-canvas-layer');
      const card = document.getElementById('chat');
      const create = window.eval(`(() => {${layerSource}\nreturn createCardChromeLayerController;})()`);
      const controller = create({ window, document, state: {}, layer, viewport: layer.parentElement });
      const grip = card.querySelector('.egd-window-grip');
      const back = card.querySelector('.egd-codex-conversation-back');
      const calls = [];
      back.onclick = window.eval(`(choice, codexBridge) => ${backAction}`)(
        { leaveForList: () => calls.push('leave') }, { setHudView: value => calls.push(value) });
      function mouse(type, rect, dx = 0, dy = 0) {
        const x = rect.left + rect.width / 2 + dx, y = rect.top + rect.height / 2 + dy;
        const hit = document.elementFromPoint(x, y);
        hit.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }));
        return hit.className;
      }
      const initial = grip.getBoundingClientRect();
      const left = card.offsetLeft, top = card.offsetTop;
      const start = mouse('mousedown', initial);
      mouse('mousemove', initial, 48, 20);
      mouse('mouseup', initial, 48, 20);
      const moved = [card.offsetLeft - left, card.offsetTop - top];
      const click = mouse('click', back.getBoundingClientRect());
      const gap = back.getBoundingClientRect().left - grip.getBoundingClientRect().right;
      const other = ['file', 'terminal', 'widget', 'memo'].map(kind => {
        const node = document.createElement('div');
        node.className = `egd-canvas-card egd-${kind}-card`;
        node.innerHTML = '<div class="egd-card-header"><div class="egd-desk-window-titlebar"><span class="egd-window-grip"></span></div></div>';
        layer.append(node);
        const handle = node.querySelector('.egd-window-grip');
        const geometry = () => [handle.offsetLeft, handle.offsetTop, handle.offsetWidth, handle.offsetHeight];
        const before = geometry();
        document.documentElement.dataset.egdChatHeaderSingleLine = '0';
        const after = geometry();
        document.documentElement.dataset.egdChatHeaderSingleLine = '1';
        return { before, after };
      });
      controller.destroy();
      return { moved, start, click, calls, gap, other };
    }, css, layerSource, backAction);
    assert.equal(result.start, 'egd-window-grip');
    assert.deepEqual(result.moved, [48, 20]);
    assert.deepEqual(result.calls, ['leave', 'list'], `back center hit ${result.click}`);
    assert.ok(result.gap >= 0);
    for (const { before, after } of result.other) {
      assert.ok(before[2] > 0 && before[3] > 0);
      assert.deepEqual(before, after);
    }
  });
});
