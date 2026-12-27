// A folded card shows the same picture its head does, whatever kind of card it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const start = source.indexOf('  function syncCardMinimizedTile(');
const body = source.slice(start, source.indexOf('\n  }\n', start) + 4);

function pictureOf(headIcon) {
  let picture = null;
  const CardMinimize = { syncMinimizedCardTileDom: (_card, _doc, opts) => { picture = opts.createKindGlyph('square'); return {}; } };
  const deskIcon = (name, className) => ({ name, className });
  const fold = new Function('document', 'CardMinimize', 'deskIcon', 'TAG', 'console', `${body}\nreturn syncCardMinimizedTile;`)({}, CardMinimize, deskIcon, 'test', console);
  fold({ querySelector: sel => (sel === '.egd-window-kind-icon' ? headIcon : null) }, true);
  return picture;
}

test('a folded chart keeps the chart picture of its head', () => {
  const copy = { name: 'chart', setAttribute(key, value) { this[key] = value; } };
  const head = { cloneNode: () => copy };
  const picture = pictureOf(head);
  assert.equal(picture.name, 'chart');
  assert.notEqual(picture, head, 'the head keeps its own');
  assert.equal(picture.class, 'egd-minimized-tile-glyph-svg');
});

test('a card without a picture in its head keeps the one of its kind', () => {
  assert.deepEqual(pictureOf(null), { name: 'square', className: 'egd-minimized-tile-glyph-svg' });
});
