// '겹침 없이 정리' moves chosen cards; the way each one went has to be seen on a chosen card too.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('선택된 카드도 정리할 때 자리를 옮겨 가는 것이 보인다', () => {
  const quiet = [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(m => /#egd-canvas-layer > \.egd-canvas-card:is\(\.egd-entity-active, \.egd-entity-selected\)/.test(m[1]));
  assert.ok(quiet.length, 'the rule that quiets the edge of a chosen card is there');
  for (const [, selector, body] of quiet) assert.doesNotMatch(body, /(^|[;\s])transition\b/, `it outweighs .egd-glide and would drop its travel: ${selector.trim()}`);
});

test('카드를 고를 때 옛 테두리는 비치지 않고 바로 걷힌다', () => {
  const light = css.match(/:where\(:root\.egd-design-virtual[^{]*#egd-canvas-layer\) > \.egd-canvas-card:is\(\.egd-entity-active, \.egd-entity-selected\) \{([^}]*)\}/);
  assert.ok(light, 'the edge of a chosen card keeps its own times, below the weight of .egd-glide');
  assert.match(light[1], /transition:/);
  assert.doesNotMatch(light[1], /outline/);
});
