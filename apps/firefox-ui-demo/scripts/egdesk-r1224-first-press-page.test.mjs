// The first press on a web card that is not in use goes to the page itself. The layer over the page stays where a press means something else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const source = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const page = `<div id="egd-canvas-viewport"><div id="egd-canvas-layer"><div id="web" class="egd-canvas-card egd-browser-card" style="left:60px;top:60px;width:600px;height:400px">
  <div class="egd-card-header"></div><div class="egd-card-body" style="height:360px"><div class="egd-card-wrap" id="page" style="width:600px;height:360px"></div><div class="egd-card-body-capture"></div></div></div></div></div>`;

// Each state is put on, looked at with a real hit test, and taken off again.
const look = () => {
  const root = document.documentElement, web = document.getElementById('web'), layer = document.getElementById('egd-canvas-layer');
  const hit = () => { const r = web.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#page, .egd-card-body-capture')?.id === 'page' ? 'page' : 'card'; };
  const cls = (node, name) => { node.classList.add(name); const seen = hit(); node.classList.remove(name); return seen; };
  const att = (node, name, value = '') => { const was = node.getAttribute(name); node.setAttribute(name, value); const seen = hit(); if (was === null) node.removeAttribute(name); else node.setAttribute(name, was); return seen; };
  const seen = { idle: hit(), shift: cls(root, 'egd-pan-ready'), moving: cls(root, 'egd-pan-dragging'), picked: cls(web, 'egd-entity-selected'), asleep: att(web, 'data-egd-page-asleep'),
    far: att(root, 'data-egd-pages-far'), boardDraw: att(root, 'data-egd-board-draw', 'armed'), leased: att(web, 'data-egd-card-lease', 'agent'), agent: att(web, 'data-egd-agent-control', 'operating'), agentDone: att(web, 'data-egd-agent-control', 'recent'),
    connector: att(layer, 'data-desk-connect-mode', 'true'), connecting: att(layer, 'data-desk-connecting', 'true') };
  for (const tool of ['highlight', 'hand', 'label', 'square', 'arrow']) seen[tool] = att(root, 'data-egd-active-tool', tool);
  web.classList.add('egd-entity-selected', 'egd-entity-active'); seen.inUse = hit();
  return seen;
};

test('a readable, awake web card takes the first press in the page; Shift, a group, a tool, sleep, distance and an Agent keep the layer', async t => {
  let seen;
  try {
    seen = await withHeadlessGecko(async session => {
      await session.setViewport(1000, 700);
      await session.exec(`document.documentElement.classList.add('egd-design-virtual'); document.documentElement.setAttribute('data-egd-active-tool', 'select');
        const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.appendChild(style); document.body.innerHTML = ${JSON.stringify(page)};`);
      return session.call(look);
    }, { prefix: 'egdesk-first-press-' });
  } catch (error) { const reason = geckoSkipReason(error); if (!reason) throw error; return t.skip(reason); }
  const { idle, inUse, agentDone, ...kept } = seen;
  assert.deepEqual({ idle, inUse, agentDone }, { idle: 'page', inUse: 'page', agentDone: 'page' });
  assert.deepEqual(Object.entries(kept).filter(([, at]) => at !== 'card'), []);
});

test('a card says when its page is asleep and when it is awake again', () => {
  const cut = name => { const i = source.indexOf(`  function ${name}(`); return source.slice(i, source.indexOf('\n  }\n', i) + 5); };
  const marks = new Map(), did = [];
  const card = { id: 'web', _xulBrowser: {}, toggleAttribute: (name, on) => marks.set(name, on) };
  const entry = new Function('CardSleep', 'state', 'window', 'cardSleepFrames', `${cut('cardSleepEntry')}return cardSleepEntry;`)(
    { setBrowserAwake: (_, awake) => did.push(awake), wakeBrowserWithFrame() {} }, { zoom: 1 }, {}, new Map())(card);
  entry.setAwake(false); assert.equal(marks.get('data-egd-page-asleep'), true);
  entry.setAwake(true); assert.equal(marks.get('data-egd-page-asleep'), false);
  assert.deepEqual(did, [false, true]);
});

// Why the layer was there: a press used the card, and the wheel over a card not in use moved the Desk. Both have to hold without it.
test('without the layer the wheel over a card not in use still moves the Desk, and the page does not take it', () => {
  const start = source.indexOf('    const routeWheelToCanvas = (ev) => {\n      if (state.wheelByInputPassed'), end = source.indexOf('\n    };\n', start) + 8;
  assert.ok(start > 0);
  let moved = 0, held = 0;
  const page = {}, body = { contains: node => node === page }, card = { id: 'web', dataset: {} };
  const route = new Function('state', 'card', 'body', 'wrap', 'xulBrowser', `${source.slice(start, end)}return routeWheelToCanvas;`)(
    { activeEntityId: 'another', panCanvasByWheel: () => { moved += 1; } }, card, body, {}, page);
  route({ target: page, deltaY: 30, preventDefault: () => { held += 1; }, stopPropagation() {} });
  assert.deepEqual([moved, held], [1, 1]);
});

test('Shift, a zoom on its way out and a press that closes a menu are held back at the press itself; a card in use is as before', () => {
  const start = source.indexOf('    let idlePress = false;'), end = source.indexOf("    body.addEventListener?.('mousedown', keepFirstPress, true);\n", start);
  assert.ok(start > 0 && end > start, 'the press is asked');
  const press = ({ active = 'another', zoom = 1, shiftKey = false, open = [] } = {}) => {
    const on = {}, page = {}, part = name => ({ id: 'web', addEventListener: (type, handler) => { on[`${name} ${type}`] = handler; } });
    new Function('card', 'body', 'xulBrowser', 'state', `${source.slice(start, end)}body.addEventListener('mousedown', keepFirstPress, true);`)(part('card'), part('body'), page, { activeEntityId: active, zoom, openBeforePress: open });
    let held = false;
    on['card pointerdown']({ target: page });
    on['body mousedown']({ target: page, shiftKey, preventDefault() { held = true; }, stopPropagation() {} });
    return held ? 'card' : 'page';
  };
  const panel = seen => ({ isConnected: true, getClientRects: () => (seen ? [{}] : []) });
  assert.deepEqual([press(), press({ open: [panel(true)] })], ['page', 'page'], 'a panel that stays open is no reason');
  assert.deepEqual([press({ shiftKey: true }), press({ zoom: 0.4 }), press({ open: [panel(false)] }), press({ open: [{ isConnected: false }] })], ['card', 'card', 'card', 'card']);
  assert.equal(press({ active: 'web', shiftKey: true, open: [{ isConnected: false }] }), 'page');
});

test('the message menu of a chat counts as open before the press: the press that closes it does not press the page', async () => {
  const { createLayerStack } = await import('../overlay/resources/EGDeskLayerStack.sys.mjs');
  const from = (head, tail) => { const i = source.indexOf(head); assert.ok(i > 0, head); return source.slice(i, source.indexOf(tail, i) + tail.length); };
  const press = ({ closes }) => {
    const state = { activeEntityId: 'another', zoom: 1, codex: { messageMenu: { id: 'm' } } }, escapeLayers = createLayerStack(), on = {};
    const keys = from('const CHAT_MENU_KEYS = [', '];'), isOpen = from('isOpen: () => CHAT_MENU_KEYS.some(', '),\n');
    new Function('state', 'escapeLayers', `${keys} escapeLayers.push({ id: 'chat-menu', kind: 'menu', ${isOpen} });`)(state, escapeLayers);
    const page = { closest: () => ({}) }, part = name => ({ id: 'web', addEventListener: (type, handler) => { on[`${name} ${type}`] = handler; } });
    // The menu is a role="group", so the look at roles finds nothing.
    new Function('window', 'document', 'state', 'escapeLayers', from("    window.addEventListener('pointerdown', ev => {\n      state.openBeforePress", '    }, true);\n'))(part('window'), { querySelectorAll: () => [] }, state, escapeLayers);
    new Function('card', 'body', 'xulBrowser', 'state', 'escapeLayers', from('    let idlePress = false;', "    body.addEventListener?.('mousedown', keepFirstPress, true);\n"))(part('card'), part('body'), page, state, escapeLayers);
    on['window pointerdown']({ target: page });
    on['card pointerdown']({ target: page });
    if (closes) state.codex.messageMenu = null;
    let held = false;
    on['body mousedown']({ target: page, shiftKey: false, preventDefault() { held = true; }, stopPropagation() {} });
    return held ? 'card' : 'page';
  };
  assert.deepEqual([press({ closes: true }), press({ closes: false })], ['card', 'page']);
});
