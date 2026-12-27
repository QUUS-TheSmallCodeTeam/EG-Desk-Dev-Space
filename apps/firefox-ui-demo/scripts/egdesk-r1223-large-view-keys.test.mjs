// In the large view the cards left on the desk are covered. Tab goes round what the view shows, and one Escape ends it
// wherever the focus is. A field being written in still has its own Escape first.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as EscapeLayerStack from '../overlay/resources/EGDeskLayerStack.sys.mjs';
import * as SurfaceKeys from '../overlay/resources/surface/EGDeskSurfaceKeys.mjs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const between = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start + 1);
  assert.ok(start > 0 && end > start, `${from.trim()} is present`);
  return surface.slice(start, end);
};

// A desk of four cards with the brief presented over the others, then the bar under the view.
function desk({ question = false } = {}) {
  const order = [];
  const node = (id, { cls = '', name = 'button', tab = 0, parent = null, hidden = false } = {}) => {
    const self = {
      id, cls: cls.split(' '), localName: name, tabIndex: tab, parent, hidden, isConnected: true, isContentEditable: false, ownerDocument: null,
      is: part => part.startsWith('#') ? self.id === part.slice(1) : part.startsWith('.') ? self.cls.includes(part.slice(1)) : self.localName === part,
      matches: list => list.split(',').some(part => self.is(part.trim())),
      closest(list) { for (let at = self; at; at = at.parent) if (at.matches(list)) return at; return null; },
      contains(other) { for (let at = other; at; at = at.parent) if (at === self) return true; return false; },
      compareDocumentPosition: other => order.indexOf(other) > order.indexOf(self) ? 4 : other === self ? 0 : 2,
      checkVisibility: () => !self.hidden,
      focus() { document.activeElement = self; fire('focusin', true, { target: self }); },
    };
    order.push(self);
    self.ownerDocument = document;
    return self;
  };
  const listeners = [];
  const window = { addEventListener: (type, handler, capture = false) => listeners.push({ type, handler, capture: capture === true }) };
  const document = {
    activeElement: null, body: null, documentElement: null,
    getElementById: id => order.find(at => at.id === id) || null,
    querySelector: () => null,
    querySelectorAll: () => order.filter(at => ['button', 'textarea', 'browser', 'g'].includes(at.localName)),
  };
  const fire = (type, capture, extra = {}) => {
    const event = { type, defaultPrevented: false, stopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
    for (const entry of [...listeners]) if (entry.type === type && entry.capture === capture && !event.stopped) entry.handler(event);
    return event;
  };
  document.documentElement = node('root', { name: 'html' });
  document.body = node('body', { name: 'body', parent: document.documentElement });
  if (question) { const panel = node('question', { name: 'panel', parent: document.body }); node('block', { parent: panel }); node('allow', { parent: panel }); }
  const viewport = node('egd-canvas-viewport', { name: 'div', parent: document.body });
  const card = (id, ...inside) => { const at = node(id, { cls: 'egd-canvas-card', name: 'div', parent: viewport }); for (const [name, options] of inside) node(name, { parent: at, ...options }); return at; };
  card('web', ['web-head'], ['web-page', { name: 'browser', tab: -1 }]);
  card('chat', ['chat-head'], ['chat-input', { name: 'textarea' }]);
  card('brief', ['brief-root', { name: 'article', tab: -1 }], ['present'], ['folded', { hidden: true }], ['exit']);
  card('map', ['map-node', { name: 'g' }]);
  const bar = node('egd-focus-capsule', { name: 'div', parent: document.body });
  node('bar-split', { parent: bar }); node('bar-dock', { parent: bar });
  const state = { cardFullscreen: { cardId: 'brief', mode: 'focus' }, activeEntityId: 'brief' };
  const at = id => document.getElementById(id);

  const code = `${between('  function isBehindCardFullscreen(', '\n  // 집중 보기: 상단 바·Dock까지')}
    let disposed = false;
${between('    // Tab passes over the covered cards', '    const dispose = () => {')}
    return { isBehindCardFullscreen, cardFullscreenTabStop };`;
  const api = new Function('window', 'document', 'state', code)(window, document, state);
  // One Tab: the listeners, then the browser's own step when none of them took it. A page moves on without a key event here.
  const tab = (back = false, { own = null } = {}) => {
    const key = { key: 'Tab', shiftKey: back, target: document.activeElement };
    const stopped = fire('keydown', true, key);
    own?.(stopped);
    const event = fire('keydown', false, { ...key, defaultPrevented: stopped.defaultPrevented });
    if (!event.defaultPrevented) {
      const stops = order.filter(stop => ['button', 'textarea', 'browser', 'g'].includes(stop.localName) && !stop.hidden);
      const from = document.activeElement ? order.indexOf(document.activeElement) : -1;
      const next = back ? stops.findLast(stop => order.indexOf(stop) < from) || stops.at(-1) : stops.find(stop => order.indexOf(stop) > from) || stops[0];
      next.focus();
    }
    return document.activeElement.id;
  };
  return { document, state, at, tab, fire, api, listeners, window };
}

test('Tab in the large view goes round the card and the bar under it, first and last joined, both ways', () => {
  const { at, tab, document } = desk();
  at('brief-root').focus();
  assert.deepEqual([tab(), tab(), tab(), tab(), tab(), tab()], ['present', 'exit', 'bar-split', 'bar-dock', 'present', 'exit']);
  document.activeElement = at('present');
  assert.deepEqual([tab(true), tab(true), tab(true), tab(true)], ['bar-dock', 'bar-split', 'exit', 'present']);
});

test('With the focus nowhere, or left in a covered card, Tab starts at the card on show', () => {
  const { at, tab, document } = desk();
  assert.equal(tab(), 'present');
  document.activeElement = document.body;
  assert.equal(tab(), 'present');
  document.activeElement = at('chat-input');
  assert.equal(tab(), 'present');
  document.activeElement = at('chat-input');
  assert.equal(tab(true), 'bar-dock');
});

test('A page on show keeps its own Tab, and what it hands on does not land in a covered card', () => {
  const { at, tab, state, document } = desk();
  Object.assign(state, { cardFullscreen: { cardId: 'web', mode: 'focus' }, activeEntityId: 'web' });
  document.activeElement = at('web-head');
  assert.equal(tab(), 'web-page');
  assert.equal(tab(), 'bar-split');
  assert.equal(tab(true), 'web-page');
});

test('A terminal, an editor or a menu that uses Tab itself still has it', () => {
  const { at, tab, document } = desk();
  document.activeElement = at('exit');
  assert.equal(tab(false, { own: event => event.preventDefault() }), 'exit');
});

test('What a page asks in a Firefox panel over the view keeps Tab among its own buttons', () => {
  const { at, document, fire } = desk({ question: true });
  for (const shiftKey of [false, true]) {
    document.activeElement = at('allow');
    assert.equal(fire('keydown', false, { key: 'Tab', shiftKey, target: at('allow') }).defaultPrevented, false);
    assert.equal(document.activeElement.id, 'allow');
  }
});

test('A card the person pressed beside the view, and the second card of a split, are walked like the view', () => {
  const { at, tab, state, document } = desk();
  state.activeEntityId = 'chat';
  document.activeElement = at('chat-head');
  assert.equal(tab(), 'chat-input');
  assert.equal(tab(), 'present');
  Object.assign(state, { cardFullscreen: { cardId: 'brief', mode: 'focus', split: { cardId: 'map' } }, activeEntityId: 'brief' });
  document.activeElement = at('exit');
  assert.equal(tab(), 'map-node');
  assert.equal(tab(), 'bar-split');
});

test('A move of the focus that is not Tab is left alone, and so is the desk with no large view', () => {
  const { at, tab, state, document, fire } = desk();
  fire('pointerdown', true, { target: at('map-node') });
  at('map-node').focus();
  assert.equal(document.activeElement.id, 'map-node');
  state.cardFullscreen = null;
  document.activeElement = at('web-page');
  assert.equal(tab(), 'chat-head');
});

function escapeIn(target, { own = null, ...extra } = {}) {
  const { document, state, at, api, listeners, window, fire } = desk();
  const closed = [];
  const escapeLayers = EscapeLayerStack.createLayerStack({ rank: EscapeLayerStack.escapeRank });
  const nothing = () => {};
  const names = { window, document, state, EscapeLayerStack, SurfaceKeys, escapeLayers, registerEscapeLayer: layer => escapeLayers.push(layer),
    isBehindCardFullscreen: api.isBehindCardFullscreen, exitCardFullscreen: () => { closed.push('view'); state.cardFullscreen = null; return true; },
    boardRegionMenu: null, deskMenu: null, memoRelink: null, forwardingEscape: false };
  for (const name of ['closeBoardRegionMenu', 'closeDeskMenu', 'closeMinimapStack', 'closeAgendaCloseGuard', 'closeRailSearchPanel', 'closeAgendaSwitcher', 'closeBoardHistoryPanel', 'closeDeskHistoryPanel', 'closeDeskMinimap', 'setHudPresentationHidden', 'closeMaximizeHudPeek', 'closeBoardAgentAsk', 'closeReviewDialog', 'KeyboardEvent']) names[name] = nothing;
  state.surface = { initialBrowserFocus: false };
  new Function(...Object.keys(names), `${between('  function installEscapeLayers() {', '\n  installEscapeLayers();')}\ninstallEscapeLayers();`)(...Object.values(names));
  document.activeElement = at(target);
  const key = { key: 'Escape', target: at(target), ...extra };
  const event = fire('keydown', true, key);
  if (!event.stopped) own?.(event);
  if (!event.stopped) fire('keydown', false, { ...key, defaultPrevented: event.defaultPrevented });
  assert.ok(listeners.length > 0);
  return closed;
}

test('One Escape ends the view from a covered card too, before that card uses the key for itself', () => {
  const usesEscape = event => event.preventDefault();
  assert.deepEqual(escapeIn('map-node', { own: usesEscape }), ['view']);
  assert.deepEqual(escapeIn('chat-head'), ['view']);
  assert.deepEqual(escapeIn('exit'), ['view']);
});

test('A field, and a word being composed in it, has Escape first as before', () => {
  assert.deepEqual(escapeIn('chat-input', { own: event => event.preventDefault() }), [], 'the field used it');
  assert.deepEqual(escapeIn('chat-input'), ['view'], 'the field left it');
  assert.deepEqual(escapeIn('chat-input', { isComposing: true }), []);
  assert.deepEqual(escapeIn('map-node', { keyCode: 229 }), []);
  assert.deepEqual(escapeIn('exit', { own: event => event.preventDefault() }), [], 'something open in the card on show closes first');
});
