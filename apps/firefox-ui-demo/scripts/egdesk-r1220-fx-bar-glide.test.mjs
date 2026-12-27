import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const glide = read('./egdesk-design-v9-glide.test.mjs');
const surface = read('../overlay/JS/eg-desk-surface.uc.js');
function section(text, start, end) {
  const i = text.indexOf(start), j = text.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return text.slice(i, j);
}

// Exercise the actual bar normalizer without depending on the unrelated geometry gate.
const body = section(surface, '    const applyGestureSnap = () => {', '    // --- undo / redo');
const { normalize, blocks } = vm.runInNewContext(`(() => {
  ${section(glide, '  const CHROME_HEADER = ', '\n')}
  ${section(glide, '  const BAR_HAS_MOVED_GUARD = ', '  for (const [start, endMark]')}
  return { normalize: withBaseBar, blocks: {
    BAR_HAS_MOVED_GUARD, BAR_HAS_MOVED_FIELD, BAR_END_CANCEL_INTERCEPT,
    BAR_OPT1_HEADER, BAR_ALT_GUARD, BAR_POINTERCANCEL_REG,
  } };
})()`, { assert });

const normalized = normalize(body);
test('all six current edits normalize; unrelated JS survives for byte comparison', () => {
  assert.ok(!normalized.includes('willInterceptDrop'));
  assert.ok(!normalized.includes('hasMoved'));
  assert.notEqual(normalize(body + '      return;\n'), normalized);
});

for (const [name, block] of Object.entries(blocks)) {
  test(`${name}: reject missing, duplicated and edited text`, () => {
    for (const replacement of ['', block + block, block.replace(/\S/, '!')]) {
      assert.throws(() => normalize(body.replace(block, () => replacement)), assert.AssertionError);
    }
  });
  test(`${name}: exact text in the wrong position is not an allowed edit`, () => {
    const anchor = name === 'BAR_END_CANCEL_INTERCEPT' ? '      const recorded = g.step.commit(after);\n'
      : name === 'BAR_ALT_GUARD' ? '    const onAltKey = ev => {\n' : '    const endGesture = ev => {\n';
    const moved = body.replace(block, '').replace(anchor, () => anchor + block);
    assert.notEqual(moved, body);
    assert.equal(moved.length, body.length);
    assert.throws(() => normalize(moved), assert.AssertionError);
  });
}
