// The two halves of a split trade places, and on leaving it each card goes back to its own; which one went where has to be seen.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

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
