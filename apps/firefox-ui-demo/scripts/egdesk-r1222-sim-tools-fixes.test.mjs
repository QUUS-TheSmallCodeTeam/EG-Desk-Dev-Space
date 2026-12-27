import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

// The chrome is screen-fixed. The arc inside a card must target the same
// resize handle as the outside corner, without stealing the adjoining edges.
test('Every card with the corner arc: the visible corner routes pointer hits to resize at 100% and 50%', async t => {
  let gecko;
  try { gecko = await launchHeadlessGecko(); }
  catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1024, 800);
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  const hits = await gecko.call(css => {
    const style = document.createElement('style');
    style.textContent = css;
    document.head.appendChild(style);
    document.documentElement.classList.add('egd-design-virtual');
    document.body.innerHTML = `<div id="egd-card-chrome-layer">
      <div class="egd-card-chrome-item" data-card-kind="file" data-active="1" style="left:60px;top:80px">
        <div class="egd-card-chrome-resize egd-card-chrome-resize-e"></div>
        <div class="egd-card-chrome-resize egd-card-chrome-resize-s"></div>
        <div class="egd-card-chrome-resize egd-card-chrome-resize-se"></div>
      </div></div>`;
    const item = document.querySelector('.egd-card-chrome-item');
    return ['file', 'browser', 'chat', 'widget', 'terminal', 'ontology'].flatMap(kind => [1, 0.5].map(zoom => {
      item.dataset.cardKind = kind;
      item.style.width = `${722 * zoom}px`;
      item.style.height = `${642 * zoom}px`;
      const { right, bottom } = item.getBoundingClientRect();
      const at = (x, y) => getComputedStyle(document.elementFromPoint(right + x, bottom + y)).cursor;
      return {
        outer: at(2, 2), east: at(2, -14), south: at(-14, 2),
        body: at(-22, -22) === 'nwse-resize',
        grip: [8, 10, 14].map(d => at(-d, -d)),
      };
    }));
  }, css);
  assert.deepEqual(hits, Array.from({ length: 12 }, () => ({
    outer: 'nwse-resize', east: 'ew-resize', south: 'ns-resize', body: false,
    grip: ['nwse-resize', 'nwse-resize', 'nwse-resize'],
  })));
});
