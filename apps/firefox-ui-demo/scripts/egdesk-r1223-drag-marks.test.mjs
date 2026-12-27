// What a card shows while it is dragged, and where it cannot be dragged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';

const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const polish = readCssRules(css.slice(css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-BEGIN'), css.indexOf('/* EGD-DESIGN-V9-R1222-POLISH-END */')));
const find = (part, name) => polish.filter(rule => !rule.media.length && rule.selectors.some(s => s.includes(part)))
  .map(rule => rule.declarations.find(([key]) => key === name)?.[1]).filter(Boolean).at(-1);

test('a dragged card that is chosen keeps one edge, the one drawn over the cards', () => {
  assert.equal(find('.egd-canvas-card.egd-card-dragging:is(.egd-entity-active, .egd-entity-selected)', 'outline-color'), 'transparent');
});

test('a card that fills the view shows no handle to drag it by', () => {
  assert.equal(find('.egd-canvas-card.egd-card-fullscreen .egd-window-grip', 'display'), 'none');
});
