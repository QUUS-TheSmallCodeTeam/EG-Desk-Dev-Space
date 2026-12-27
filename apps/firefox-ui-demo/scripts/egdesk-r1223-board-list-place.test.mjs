// The list of boards comes out of the button that opens it, so it stands right under it at any window width.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');

test('the list of boards opens under its button, with a side panel on either side too', async t => {
  let gecko;
  try { gecko = await launchHeadlessGecko({ prefix: 'egd-board-list-' }); }
  catch (error) { const reason = geckoSkipReason(error); if (reason) return t.skip(reason); throw error; }
  t.after(() => gecko.close());
  await gecko.exec(`
    const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
    document.documentElement.classList.add('egd-design-virtual', 'egd-ambient-desk-chrome');
    document.documentElement.setAttribute('data-egd-ambient-chrome', 'on');
    document.body.innerHTML = '<div id="egd-desk-rail" class="egd-edge"><button type="button" class="egd-rail-switcher">EG-Desk</button></div><div id="egd-agenda-switcher" class="egd-edge egd-frosted"><div class="egd-agenda-switch-list"></div></div>';`);
  for (const wide of [1100, 1440, 1920]) {
    await gecko.setViewport(wide, 900);
    assert.equal(await gecko.eval('window.innerWidth'), wide);
    for (const side of ['', 'egd-side-dock-open', 'egd-side-dock-open egd-side-dock-left']) {
      const got = await gecko.eval(`(() => {
        const root = document.documentElement;
        root.classList.remove('egd-side-dock-open', 'egd-side-dock-left'); for (const name of '${side}'.split(' ').filter(Boolean)) root.classList.add(name);
        const button = document.querySelector('.egd-rail-switcher').getBoundingClientRect(), list = document.getElementById('egd-agenda-switcher').getBoundingClientRect();
        return { from: Math.round(button.left), left: Math.round(list.left), gap: Math.round(list.top - button.bottom) };
      })()`);
      assert.equal(got.left, got.from, `${wide}px ${side || 'no panel'}: under the button`);
      assert.ok(got.gap >= 0 && got.gap <= 32, `${wide}px ${side || 'no panel'}: right below it (${got.gap}px)`);
    }
  }
});
