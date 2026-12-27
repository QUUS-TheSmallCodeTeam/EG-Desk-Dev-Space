import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const MARK = '.egd-settings-readiness-item-done .egd-settings-readiness-mark';
// The last rule wins here: the later one is also the heavier one.
const painted = (selector, name) => readCssRules(css).filter(rule => !rule.media.length && rule.selectors.some(one => one === selector || one === `:root.egd-design-virtual ${selector}`))
  .flatMap(rule => rule.declarations).filter(([prop]) => prop === name).at(-1)[1];

test('설정: the tick of a filled row is seen on its green, on the light desk and on the dark one', () => {
  const ink = painted(`${MARK}::after`, 'border').match(/var\(--egd-[\w-]+\)/)[0], green = painted(MARK, 'background');
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, { scheme });
    assert.ok(contrastRatio(resolveColor(ink, props), resolveColor(green, props)) >= 4.5, scheme);
  }
  assert.deepEqual(resolveColor(green, readRootProperties(css, { scheme: 'light' })), resolveColor('var(--egd-success)', readRootProperties(css, { scheme: 'light' })), 'the light desk is as it was');
});
