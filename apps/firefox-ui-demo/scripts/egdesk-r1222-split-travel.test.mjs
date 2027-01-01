// The two halves of a split trade places, and on leaving it each card goes back to its own; which one went where has to be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const body = name => { const at = surface.indexOf(`  function ${name}(`); return surface.slice(at, surface.indexOf('\n  }\n', at)); };

for (const [name, moves] of [['enterFocusSplit', 'unpinCardBeforeFullscreen(secondCard)'], ['exitFocusSplit', 'applyCardRect(secondCard'], ['swapFocusSplit', 'oldPrimary.classList.remove']]) {
  test(`나란히 볼 때 두 카드가 어디로 갔는지 보인다: ${name}`, () => {
    const code = body(name);
    const asked = code.indexOf('cardTravel(['), laid = code.indexOf('syncCardFullscreenLayout({ reframe: true })'), sent = code.indexOf('travel?.()');
    assert.ok(asked > 0 && asked < code.indexOf(moves), 'the old places are read before anything moves');
    assert.ok(laid > asked && sent > laid, 'and the cards are sent off once they stand in the new ones');
  });
}

// Start just the canvas and focus controls in a fresh Firefox profile. Skip boot() so no
// saved Desk, bridge or session restore participates. Keep the real selection and Escape handlers.
test('Gecko에서 우클릭한 창을 왼쪽에 두고 분할 비율과 좌우 위치를 바꾼 뒤 Esc로 원래 자리에 돌려놓는다', async t => {
  const boot = surface.lastIndexOf("  if (document.readyState === 'complete') boot();");
  assert.ok(boot > 0);
  const fixture = surface.slice(0, boot) + `
    const layer = el('div', { id: 'egd-canvas-layer' });
    const viewport = el('div', { id: 'egd-canvas-viewport' }, layer);
    document.documentElement.append(viewport);
    installCanvasPanZoom(viewport, layer);
    const hud = el('div', { id: 'egd-hud', class: 'egd-hud-hidden' });
    document.documentElement.append(hud);
    installMaximizeHudControls(hud);
    ['검토할 항목', '회의 기록'].forEach((title, i) => {
      const shell = spawnDeskWindowShell({
        id: 'card-' + i, kind: 'result', className: 'egd-result-card', bodyClassName: 'egd-result-card-body',
        style: { left: (70 + 460 * i) + 'px', top: (120 + 50 * i) + 'px', width: '380px', height: '275px' },
      });
      shell.slots.identity.append(el('strong', { class: 'egd-result-card-title' }, title));
      shell.slots.content.append(el('p', {}, i ? '새 제품을 소개할 날짜를 4월 16일로 정했습니다.' : '발표 자료와 시연 화면을 준비합니다.'));
    });
  })();`;
  try {
    await withHeadlessGecko(async session => {
      const { send } = session;
      await session.setViewport(1160, 720);
      await send('Marionette:SetContext', { value: 'chrome' });
      const run = async (script, ...args) => (await send('WebDriver:ExecuteScript', { sandbox: 'system', script, args })).value;
      const file = pathToFileURL(session.profile + '/pair.js');
      fs.writeFileSync(file, fixture);
      await run(`
        const [overlay, file] = arguments;
        window.pairManifest = Cc['@mozilla.org/addons/addon-manager-startup;1'].getService(Ci.amIAddonManagerStartup)
          .registerChrome(Services.io.newURI(file), [['content', 'userchrome', overlay + 'resources/'], ['content', 'egdpair', './']]);
        window.windowUtils.loadSheetUsingURIString(overlay + 'CSS/eg-desk-surface.uc.css', window.windowUtils.AUTHOR_SHEET);
        Services.scriptloader.loadSubScript('chrome://egdpair/content/pair.js', window, 'UTF-8');
      `, new URL('../overlay/', import.meta.url).href, file.href);
      const pointer = async (selector, { button = 0, shift = false, twice = false, dragX = 0 } = {}) => {
        const [x, y] = await run(`
          const target = [...document.querySelectorAll(arguments[0])].find(node => node.getBoundingClientRect().width > 0);
          if (!target) throw Error('No visible target: ' + arguments[0]);
          const r = target.getBoundingClientRect();
          return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
        `, selector);
        const actions = [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
          { type: 'pointerMove', origin: 'viewport', x, y, duration: 0 }, { type: 'pointerDown', button },
          ...(dragX ? [{ type: 'pointerMove', origin: 'viewport', x: x + dragX, y, duration: 80 }] : []),
          { type: 'pointerUp', button },
        ] }];
        if (twice) actions[0].actions.push({ type: 'pointerDown', button }, { type: 'pointerUp', button });
        if (shift) actions.unshift({ type: 'key', id: 'shift', actions: [
          { type: 'keyDown', value: '\uE008' }, { type: 'pause' }, { type: 'pause' }, { type: 'keyUp', value: '\uE008' },
        ] });
        await send('WebDriver:PerformActions', { actions });
      };
      const head = id => `[data-card-id="${id}"] .egd-card-chrome-bar, #${id} .egd-card-header`;
      const rects = () => run(`return ['card-1', 'card-0'].map(id => {
        const { x, y, width, height } = document.getElementById(id).getBoundingClientRect();
        return { x, y, width, height };
      });`);
      const panes = () => run(`return ['.egd-card-fullscreen', '.egd-card-focus-split-secondary'].map(q => document.querySelector(q)?.id || null);`);
      const settled = async predicate => {
        const until = Date.now() + 3000;
        do {
          if (await predicate()) return;
          await new Promise(resolve => setTimeout(resolve, 35));
        } while (Date.now() < until);
        assert.fail('카드 위치가 제시간에 맞춰지지 않았습니다. ' + JSON.stringify(await rects()));
      };
      const before = await rects();
      await pointer(head('card-1'));
      await pointer(head('card-0'), { shift: true });
      assert.equal(await run("return document.querySelectorAll('.egd-canvas-card.egd-entity-selected').length;"), 2);
      await pointer(head('card-1'), { button: 2 });
      const row = '[data-testid="placement-split"]';
      assert.equal(await run('return document.querySelector(arguments[0])?.textContent;', row), '두 장 나란히 보기');
      await pointer(row);
      assert.deepEqual(await panes(), ['card-1', 'card-0']);
      const [width, height] = await run('return [window.innerWidth, window.innerHeight];');
      await settled(async () => {
        const [left, right] = await rects();
        return left.x >= -1 && left.width > width * 0.4 && left.x + left.width <= right.x
          && right.width > width * 0.4 && right.x + right.width <= width + 1
          && left.y === right.y && left.height === right.height && left.height > height / 2 && left.y >= -1 && left.y + left.height <= height + 1;
      });
      const divider = '#egd-focus-split-divider';
      const ratio = () => run("return document.querySelector(arguments[0]).getAttribute('aria-valuenow');", divider);
      assert.match(await run("return document.querySelector(arguments[0]).getAttribute('aria-description');", divider), /Enter/);
      await run('document.querySelector(arguments[0]).focus();', divider);
      assert.equal(await run('return document.activeElement.id;'), 'egd-focus-split-divider');
      await session.pressKey('ArrowRight');
      assert.equal(await ratio(), '54');
      await settled(async () => {
        const [left, right] = await rects();
        return Math.round(left.width / (left.width + right.width) * 100) === 54;
      });
      assert.equal(await run(`
        const divider = document.querySelector(arguments[0]);
        return [{ isComposing: true }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }].every(init =>
          divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, ...init })));
      `, divider), true);
      assert.equal(await ratio(), '54');
      await session.pressKey('Enter');
      assert.equal(await ratio(), '50');
      await settled(async () => {
        const [left, right] = await rects();
        return Math.abs(left.width - right.width) <= 1;
      });
      await session.pressKey('\uE011'); // Home
      assert.equal(await ratio(), '25');
      await session.pressKey('\uE010'); // End
      assert.equal(await ratio(), '75');
      await session.pressKey('ArrowLeft');
      assert.equal(await ratio(), '71');
      await pointer('#egd-focus-split-swap');
      assert.deepEqual(await panes(), ['card-0', 'card-1']);
      assert.equal(await ratio(), '71');
      await pointer('#egd-focus-split-swap');
      assert.deepEqual(await panes(), ['card-1', 'card-0']);
      await pointer(divider, { dragX: -100 });
      const dragged = Number(await ratio());
      assert.ok(dragged > 50 && dragged < 70);
      await pointer(divider, { twice: true });
      assert.equal(await ratio(), '50');
      await session.pressKey('Escape');
      assert.deepEqual(await panes(), ['card-1', null]);
      await session.pressKey('Escape');
      assert.deepEqual(await panes(), [null, null]);
      await settled(async () => isDeepStrictEqual(await rects(), before));
    });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
});
