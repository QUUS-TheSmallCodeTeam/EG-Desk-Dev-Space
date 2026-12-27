import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = source.indexOf('function exitCardFullscreen(');
const end = source.indexOf('    if (fullscreenCard) {', start);
function leaveBrowser({ initial = true, value = '', composing = false, other = false } = {}) {
  const card = { id: 'first', _egdImeComposing: composing };
  const input = { value, matches: selector => selector === '.egd-card-url', closest: () => card,
    blur() { doc.activeElement = doc.body; } };
  card.querySelector = () => input;
  const doc = { body: {}, activeElement: other ? { ...input, matches: () => false } : input,
    documentElement: { classList: { remove() {} } }, getElementById: () => card };
  const state = { cardFullscreen: { cardId: card.id }, surface: { initialBrowserFocus: initial, browserCardId: card.id } };
  Function('document', 'state', source.slice(start, end) + '} exitCardFullscreen();')(doc, state);
  return doc.activeElement === doc.body;
}

test('first Desk entry releases the empty startup address so layout undo receives the key', () => {
  assert.equal(leaveBrowser(), true);
});

test('Desk entry does not interrupt edits, composition, another input or a later fullscreen session', () => {
  for (const options of [{value: '검색 중'}, {composing: true}, {other: true}, {initial: false}]) {
    assert.equal(leaveBrowser(options), false);
  }
});

import { validateVisualWidgetSpec } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

test('flow diagram keeps numeric node text consistently with string input, including zero', () => {
  const costs = [0, -3100, 987654321012345, null];
  const records = validateVisualWidgetSpec({ widgetType: 'diagram', variant: 'flow',
    nodes: costs.map((sublabel, index) => ({ id: `n${index}`, label: `구간 ${index}`, sublabel })) });
  assert.equal(records.ok, true);
  assert.deepEqual(records.widget.nodes.map(node => node.sublabel), ['0', '-3100', '987654321012345', '']);
});

test('bar chart does not turn arrays and boolean flags into false measurements', () => {
  const values = [true, false, [], [28], null, 0, '-3100', 987654321012345];
  const records = validateVisualWidgetSpec({ widgetType: 'chart', variant: 'bar',
    items: values.map((value, index) => ({ label: `항목 ${index}`, value })) });
  assert.equal(records.ok, true);
  assert.deepEqual(records.widget.items.map(item => item.value), [null, null, null, null, null, 0, -3100, 987654321012345]);
});
