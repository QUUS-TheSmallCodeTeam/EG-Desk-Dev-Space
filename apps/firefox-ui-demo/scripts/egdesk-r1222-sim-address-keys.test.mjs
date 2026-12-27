import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindRadioGroup, bindToolbar } from '../overlay/resources/EGDeskFocusNavigation.sys.mjs';

// The desk is an XHTML document: HTML elements report 'input' and 'button',
// not the upper case an HTML page reports.
class XhtmlElement {
  constructor(tag, attrs = {}) {
    this.localName = tag; this.tagName = tag; this.attributes = new Map(Object.entries(attrs)); this.children = [];
    this.listeners = []; this.parentNode = null; this.isConnected = true; this.focused = 0;
    if (tag === 'input') { this.type = attrs.type || 'text'; this.value = ''; this.selectionStart = this.selectionEnd = 0; }
  }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  removeAttribute(name) { this.attributes.delete(name); }
  hasAttribute(name) { return this.attributes.has(name); }
  addEventListener(type, fn, capture = false) { this.listeners.push({ type, fn, capture }); }
  removeEventListener() {}
  contains(node) { for (let n = node; n; n = n.parentNode) if (n === this) return true; return false; }
  get hidden() { return this.hasAttribute('hidden'); }
  focus() { this.focused++; }
}
function toolbar() {
  const root = new XhtmlElement('div');
  const address = new XhtmlElement('input'), home = new XhtmlElement('button'), copy = new XhtmlElement('button');
  for (const node of [home, address, copy]) { node.parentNode = root; root.children.push(node); }
  root.ownerDocument = { documentElement: root, activeElement: address, addEventListener() {} };
  for (const node of root.children) node.ownerDocument = root.ownerDocument;
  bindToolbar(root, { label: '브라우저 도구', items: () => root.children });
  const press = (target, key, init = {}) => {
    const event = { type: 'keydown', key, target, shiftKey: false, repeat: false, defaultPrevented: false, stopped: false, ...init,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    for (const l of root.listeners) if (l.type === 'keydown') l.fn(event);
    return event;
  };
  const write = (value, start, end = start) => Object.assign(address, { value, selectionStart: start, selectionEnd: end });
  return { root, home, address, copy, press, write };
}

test('the address field keeps its arrows on the real desk: a selected address and a caret between letters', () => {
  const bar = toolbar();
  bar.write('https://example.com/quote', 0, 25);
  assert.equal(bar.press(bar.address, 'ArrowRight').defaultPrevented, false, 'a selected address only drops the selection');
  bar.write('https://example.com/quote', 12);
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End']) assert.equal(bar.press(bar.address, key).defaultPrevented, false, key);
  assert.equal(bar.home.focused + bar.copy.focused, 0, 'the next letters still land in the field');
});

test('an arrow held down stops at the end of the address; a new press leaves the field', () => {
  const bar = toolbar();
  bar.write('abc', 3);
  bar.press(bar.address, 'ArrowRight', { repeat: true });
  assert.equal(bar.copy.focused, 0, 'running to the end does not run out of the field');
  bar.press(bar.address, 'ArrowRight');
  assert.equal(bar.copy.focused, 1);
});

test('a native button inside a radio group is left to its own Enter and Space', () => {
  const root = new XhtmlElement('div'), first = new XhtmlElement('button'), second = new XhtmlElement('button');
  for (const node of [first, second]) { node.parentNode = root; root.children.push(node); }
  root.ownerDocument = { documentElement: root, activeElement: first, addEventListener() {} };
  const chosen = [];
  bindRadioGroup(root, { items: () => root.children, onSelect: item => chosen.push(item) });
  const event = { key: ' ', target: first, preventDefault() { this.prevented = true; }, stopPropagation() {} };
  for (const l of root.listeners) if (l.type === 'keydown') l.fn(event);
  assert.equal(event.prevented, undefined, 'the button clicks once by itself');
  assert.deepEqual(chosen, []);
});

test('no desk code decides a field by an upper case tag name', () => {
  const upper = /tagName\s*[!=]==?\s*'[A-Z]+'/;
  for (const path of ['../overlay/JS/eg-desk-surface.uc.js', '../overlay/resources/EGDeskFocusNavigation.sys.mjs']) {
    const hit = readFileSync(new URL(path, import.meta.url), 'utf8').split('\n').find(line => upper.test(line));
    assert.equal(hit, undefined, path);
  }
});
