import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function extract(name) {
  const start = surface.indexOf(`  function ${name}(`);
  assert.ok(start >= 0);
  return surface.slice(start, surface.indexOf('\n  }', start) + 4);
}

function membership(owner) {
  const focused = [];
  const el = (_, props, ...items) => ({ ...props, dataset: props.data || {}, items,
    getAttribute(key) { return this[key] ?? null; }, setAttribute(key, value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; }, remove() {}, focus: props.focus || (() => {}), addEventListener(type, fn) { this[type] = fn; },
  });
  const control = el('button', { isConnected: true, getBoundingClientRect: () => ({}),
    focus() { focused.push(this.getAttribute('aria-label')); } });
  const view = { id: 'memo', dataset: {}, isConnected: true,
    _deskWindowShell: { boardMetadata: el('span', {}), boardMenu: control } };
  const projections = { a: { id: 'a', title: 'Alpha' }, b: { id: 'b', title: 'Beta' } };
  const make = Function('el', 'BoardMembership', 'view', 'control', 'projections', `
    let boardRegionMenu = null;
    const state = { boards: { projections, activeProjectionId: 'b' } }, recentBoardProjectionIds = [];
    const document = { documentElement: { appendChild() {} } }, window = { addEventListener() {}, removeEventListener() {} };
    const resolveFloatingMenuPlacement = () => ({ top: 0, left: 0 });
    ${extract('syncDeskWindowBoardMetadata')}
    ${extract('closeBoardRegionMenu')}
    ${extract('toggleViewBoardMenu')}
    const addViewToBoard = (v, id) => {
      v.dataset.projectionId = id;
      syncDeskWindowBoardMetadata(v, { owners: new Map([[v.id, id]]), projections: new Map(Object.entries(projections)) });
    };
    const removeViewFromBoard = v => addViewToBoard(v, null);
    return id => { addViewToBoard(view, id); return toggleViewBoardMenu(view, control); };
  `);
  const menu = make(el, BoardMembership, view, control, projections)(owner);
  return { menu, control, focused };
}

for (const [from, to, action] of [[null, 'b', 'add'], ['a', 'b', 'move'], ['b', null, 'remove']]) {
  test(`board ${action}: the returning focus reads the updated membership`, () => {
    const { menu, control, focused } = membership(from);
    const button = menu.items.find(item => item.dataset.action === action && item.dataset.projectionId === 'b');
    button.onclick({ stopPropagation() {} });
    assert.equal(control.dataset.owned, to ? 'owned' : 'none');
    assert.equal(control.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(focused, [control.getAttribute('aria-label')]);
  });
}

test('cancelling the membership menu restores focus with the original board name', () => {
  const { menu, control, focused } = membership('a');
  const name = control.getAttribute('aria-label');
  menu.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(control.getAttribute('aria-expanded'), 'false');
  assert.deepEqual(focused, [name]);
});
