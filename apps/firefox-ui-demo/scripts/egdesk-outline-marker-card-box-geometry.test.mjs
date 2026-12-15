// Round 20261215 L4 (R8B): pins the CSS invariant the r6m1fix outline/marker card cache relies on:
// the outline/marker semantic-level card rule changes no box size/position property, so the cached card rect stays valid.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8');
const SELECTOR = '#egd-canvas-layer > .egd-canvas-card:is([data-egd-semantic-level="outline"], [data-egd-semantic-level="marker"])';
// size/position/box-model properties (임시 이름: test-local list)
const BOX_PROPS = /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|inset(?:-[a-z]+)*|top|left|right|bottom|margin(?:-[a-z]+)*|padding(?:-[a-z]+)*|border(?:-[a-z]+)*-width|border-width|border|transform|translate|scale|rotate|zoom|position|display|float|flex(?:-[a-z]+)*|grid(?:-[a-z]+)*|box-sizing|contain|aspect-ratio|outline-offset|outline-width)$/;

// rules whose selector list is exactly SELECTOR (card box itself, not child/pseudo rules)
function cardBoxBlocks(source = css) {
  const blocks = [];
  let from = 0;
  for (;;) {
    const at = source.indexOf(SELECTOR, from);
    if (at < 0) break;
    from = at + SELECTOR.length;
    const rest = source.slice(from);
    const m = /^\s*\{([^}]*)\}/.exec(rest);
    if (m) blocks.push(m[1]);
  }
  return blocks;
}
function propsOf(body) {
  return body.replace(/\/\*[\s\S]*?\*\//g, '').split(';').map((d) => d.split(':')[0].trim().toLowerCase()).filter(Boolean);
}

test('L4: the outline/marker card rule block is found by selector and sets no box size/position property', () => {
  const blocks = cardBoxBlocks();
  assert.ok(blocks.length >= 1, 'the outline/marker card rule exists');
  for (const body of blocks) {
    const props = propsOf(body);
    assert.ok(props.length > 0, 'the block has declarations');
    for (const p of props) assert.ok(!BOX_PROPS.test(p), `outline/marker card rule must not set box geometry property "${p}" (r6m1fix cache relies on it)`);
  }
});

test('L4 negative control: adding width to the block is detected', () => {
  const mutated = css.replace(`${SELECTOR} {`, `${SELECTOR} {\n  width: 10px;`);
  assert.notEqual(mutated, css);
  const bad = cardBoxBlocks(mutated).flatMap(propsOf).filter((p) => BOX_PROPS.test(p));
  assert.deepEqual(bad, ['width']);
});
