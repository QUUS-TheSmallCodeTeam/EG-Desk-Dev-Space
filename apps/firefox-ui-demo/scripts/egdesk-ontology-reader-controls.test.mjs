// The two controls under a scene of 둘러보기: they cover no part, and a low card still shows all of the scene.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const CSS = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const from = CSS.indexOf('/* Beside its other times a scene stands over the names of those times.');
const RULES = CSS.slice(from, CSS.indexOf('/* A continuous layer shares one edge.', from));
const value = name => RULES.match(new RegExp(`${name}: ([^;]+);`))[1];
// What a length comes to in a reader this wide, in a room this high.
const pixels = (text, { card, room, over = 80, table = 0 }) => Function('min', 'max', 'clamp', 'return ' + text.replaceAll('calc', '').replace(/var\(--rows-over, 80px\)/g, `${over}px`)
  .replace(/([\d.]+)(cqi|cqb|%|px)/g, (_, n, unit) => unit === 'px' ? n : `(${n / 100} * ${unit === 'cqi' ? card : unit === 'cqb' ? room : table})`))(Math.min, Math.max, (a, b, c) => Math.max(a, Math.min(b, c)));

test('the controls stand between the end of the sheets and the names of the times, at every size', () => {
  assert.ok(from > 0);
  assert.ok(CSS.includes('--table-top: 55%;\n  --table-height: clamp(460px, 45cqi, 610px);\n  --table-plane: min(70%, calc((var(--table-height) - 112px) * 1.5));'), 'the scene these rules seat');
  const [front, device] = [RULES.match(/--sheets-end: 95%; --table-top: calc\(55% - 40px\);/), RULES.match(/--sheets-end: 84%;/)];
  assert.ok(front && device);
  for (let card = 621; card <= 1500; card += 7) for (const room of [300, 420, 482, 582, 700, 1000]) {
    const height = pixels(value('--table-height'), { card, room });
    const plane = Math.min(.7 * card, (height - 112) * 1.5), tall = plane * 540 / 800;
    for (const [end, centre] of [[.95, .55 * height - 40], [.84, .55 * height]]) {
      const top = centre - tall / 2 + end * tall + 4;
      // They are 36px high. The names of the times are 30px high, 5px above the edge.
      assert.ok(top + 36 <= height - 35, [card, room, end, top + 36, height - 35].join(' '));
    }
    // Seen from the front a side time is named 143 of the drawing's 800 units over its centre, in 44px. The dial ends at 67px.
    assert.ok(.55 * height - 40 - plane * 143 / 800 - 22 >= 67, [card, room].join(' '));
  }
});

test('a scene is as high as its card has room for, never higher than before, and never smaller than it can be read', () => {
  const height = value('--table-height'), before = 'clamp(460px, 45cqi, 610px)';
  assert.match(RULES, /\.egd-ontology-human-main:has\(> \.egd-ontology-human-list-panel \.egd-ontology-reader\) \{ container-type: size; \}/, 'the room is that of the part of the card that scrolls');
  for (const card of [621, 900, 1090, 1250, 1600]) {
    const was = pixels(before, { card });
    assert.equal(pixels(height, { card, room: 1200 }), was, 'a high card keeps the scene it had');
    for (const room of [300, 482, 582, 640]) {
      const now = pixels(height, { card, room });
      assert.ok(now <= was && now >= 360);
      // The title over the scene takes 80px. With the times to choose from and a word of new records it takes 154px.
      for (const over of [80, 116, 154]) if (room >= over + 372) assert.ok(over + pixels(height, { card, room, over }) <= room, [card, room, over].join(' '));
    }
  }
});
