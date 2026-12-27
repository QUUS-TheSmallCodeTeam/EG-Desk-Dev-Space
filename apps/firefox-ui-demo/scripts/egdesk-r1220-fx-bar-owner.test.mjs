import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as edge from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const start = surface.indexOf('  var edgeContextBarModule = null;');
const end = surface.indexOf('  function screenLabelsGadgetSync(', start);
assert.ok(start > 0 && end > start);

// Keep connection and ancestry independent: moving a control into body keeps it connected.
function node(tag = 'div') {
  const attrs = new Map(), handlers = new Map();
  return {
    tagName: tag.toUpperCase(), dataset: {}, children: [], parentNode: null,
    classList: { contains: () => false },
    get firstChild() { return this.children[0]; },
    get isConnected() { return tag === 'html' || Boolean(this.parentNode?.isConnected); },
    contains(el) { return el === this || this.children.some(child => child.contains(el)); },
    appendChild(child) { child.remove(); this.children.push(child); child.parentNode = this; return child; },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; },
    remove() { this.parentNode?.removeChild(this); },
    getAttribute: key => attrs.get(key) ?? null,
    setAttribute: (key, value) => attrs.set(key, String(value)),
    removeAttribute: key => attrs.delete(key), hasAttribute: key => attrs.has(key),
    addEventListener: (type, fn) => handlers.set(type, fn),
    fire: type => handlers.get(type)({ key: 'Enter', preventDefault() {}, stopPropagation() {} }),
    find(id) {
      if (attrs.get('data-testid') === id) return this;
      for (const child of this.children) { const hit = child.find(id); if (hit) return hit; }
    },
  };
}

function setup({ dataOnly = false, multi = false } = {}) {
  const root = node('html'), body = root.appendChild(node()), layer = body.appendChild(node());
  const card = layer.appendChild(node()), calls = [];
  card.id = dataOnly ? '' : 'a';
  card.dataset.cardKind = 'browser';
  card.setAttribute('data-card-id', 'a');
  card.closest = sel => sel === '#egd-canvas-layer' ? layer : null;
  card._browserControls = { navigate: url => calls.push(url) };
  card.querySelector = sel => sel === '.egd-card-dot-close' ? { click: () => calls.push('close') } : null;
  const selected = [card];
  if (multi) selected.push(Object.assign(layer.appendChild(node()), { id: 'b', closest: card.closest }));
  const document = {
    documentElement: root, body, createElement: node,
    getElementById: id => id === card.id ? card : null,
    querySelector: sel => sel === '#egd-canvas-layer [data-card-id="a"]' ? card : null,
    querySelectorAll: sel => sel === '#egd-canvas-layer .egd-entity-selected' ? selected : [],
  };
  const state = {};
  vm.runInNewContext(surface.slice(start, end) + '\nensureOption1EdgeContextBar();', {
    document, state, ChromeUtils: { importESModule: () => edge }, CSS: { escape: String },
    setSelectedEntities: () => calls.push('deselect'),
  });
  const bar = state.edgeContextBar.getElement();
  const fire = control => {
    if (control.getAttribute('data-testid') === 'egd-ecb-url-input') {
      control.value = 'example.test';
      control.fire('keydown');
    } else control.fire('click');
  };
  return { calls, body, bar, fire, document, card, selected, sync: state.edgeContextBar.sync };
}

for (const dataOnly of [false, true]) {
  test(`current close and URL Enter route once through the real surface, data-only=${dataOnly}`, () => {
    const { bar, calls, fire } = setup({ dataOnly });
    fire(bar.find('egd-ecb-close'));
    fire(bar.find('egd-ecb-url-input'));
    assert.deepEqual(calls, ['close', 'example.test']);
  });
}

test('data-only lookup must resolve to the selected node, not a stale proxy or another card', () => {
  for (const replacement of [null, node()]) {
    const { bar, document, fire, calls } = setup({ dataOnly: true });
    document.querySelector = () => replacement;
    fire(bar.find('egd-ecb-url-input'));
    assert.deepEqual(calls, []);
  }
});

test('multi-selection order changes do not invalidate a current deselect', () => {
  const { selected, bar, fire, calls } = setup({ multi: true });
  selected.reverse();
  fire(bar.find('egd-ecb-deselect'));
  assert.deepEqual(calls, ['deselect']);
});

for (const name of ['close', 'url-input', 'deselect']) {
  for (const mutation of ['inner', 'control', 'reparent']) {
    test(`stale ${name}: ${mutation} before next sync cannot dispatch`, () => {
      const { body, bar, fire, calls } = setup({ multi: name === 'deselect' });
      const control = bar.find(`egd-ecb-${name}`);
      if (mutation === 'inner') bar.firstChild.remove();
      else if (mutation === 'control') control.remove();
      else body.appendChild(control);
      fire(control);
      assert.deepEqual(calls, []);
    });
  }
}
