// The scroll bar beside a chosen card belongs to something on screen, never to the inside of a part that is folded shut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { findPrimaryScrollableElement } from '../overlay/resources/EGDeskCardScrollRail.sys.mjs';

const part = (shown, extra = {}) => ({ localName: 'div', clientHeight: 143, scrollHeight: 1752, clientWidth: 36, checkVisibility: () => shown, ...extra });
const cardOf = (...parts) => ({ querySelector: () => null, querySelectorAll: () => parts, contains: node => parts.includes(node) });
const style = () => ({ display: 'block', visibility: 'visible', overflowY: 'auto' });

test('a folded 자세히 whose inside is longer than its box brings no scroll bar', () => {
  const folded = part(false);
  assert.equal(findPrimaryScrollableElement(cardOf(folded), style), null);
  assert.equal(findPrimaryScrollableElement(cardOf(folded), style, folded), null, 'nor when it was the last one pressed');
});

test('an open part keeps its bar, and wins over a larger folded one', () => {
  const open = part(true, { clientWidth: 20 });
  assert.equal(findPrimaryScrollableElement(cardOf(part(false), open), style), open);
  const older = part(true, { checkVisibility: undefined });
  assert.equal(findPrimaryScrollableElement(cardOf(older), style), older);
});
