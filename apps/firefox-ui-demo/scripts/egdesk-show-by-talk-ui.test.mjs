// Lane SHOWBYTALK (round o, flag EGDESK_SHOW_BY_TALK): the screen side, against the real surface source. The person asked to see a card, so the camera may move,
// and only by the smallest pan the surface's own reveal helper computes; no card place or size is written; the card goes to the front; one ring; no receipt line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as ShowByTalk from '../overlay/resources/EGDeskShowByTalk.sys.mjs';

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const BEGIN = '  // EGD-DESIGN-V9-SHOWBYTALK-JS-BEGIN';
const END = '  // EGD-DESIGN-V9-SHOWBYTALK-JS-END';
const section = source.slice(source.indexOf(BEGIN), source.indexOf(END));
const decl = name => { const start = section.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return section.slice(start, section.indexOf('\n  }', start) + 4); };

const chatCards = ['chatCardsOnDesk', 'chatCardRoom', 'chatCardShowing', 'chatCardIdOf'].map(name => { const start = source.indexOf(`  function ${name}(`); assert.ok(start >= 0, `found: ${name}`); return source.slice(start, source.indexOf('\n  }', start) + 4); }).join('\n');

function card(id, classes, box) {
  const writes = [];
  const style = new Proxy({ left: `${box.x}px`, top: `${box.y}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: '3' }, {
    set(target, key, value) { writes.push([String(key), value]); target[key] = value; return true; },
  });
  return { id, style, writes, isConnected: true, offsetLeft: box.x, offsetTop: box.y, offsetWidth: box.width, offsetHeight: box.height, classList: { contains: name => classes.includes(name) } };
}
function world({ look = true, panModifier = false, fullscreen = null } = {}) {
  const cards = {
    near: card('near', ['egd-desk-window', 'egd-memo-card'], { x: 100, y: 100, width: 200, height: 100 }),
    far: card('far', ['egd-desk-window', 'egd-memo-card'], { x: 1200, y: 100, width: 200, height: 100 }),
    huge: card('huge', ['egd-desk-window', 'egd-browser-card'], { x: 1200, y: 100, width: 1600, height: 100 }),
    shape: card('shape', ['egd-desk-window', 'egd-canvas-shape'], { x: 0, y: 0, width: 10, height: 10 }),
  };
  const pans = [];
  const rings = [];
  const timers = [];
  const stateObj = { panTarget: Object.freeze({ x: 0, y: 0 }), zoomTarget: 1, panModifier, activeEntityId: 'near', codex: { chatCardEntityId: null }, setCanvasPanTarget: pan => pans.push(pan), setCanvasViewportTarget: () => assert.fail('the zoom is never moved') };
  const deps = {
    ShowByTalk, SurfaceState, state: stateObj, TAG: 'x', normalizeHudView: view => view,
    document: { getElementById: id => cards[id] || null, querySelectorAll: selector => Object.values(cards).filter(node => selector !== '.egd-chat-card' || node.classList.contains('egd-chat-card')) },
    persistentEntityGeometry: node => ({ x: parseInt(node.style.left, 10), y: parseInt(node.style.top, 10), width: parseInt(node.style.width, 10), height: parseInt(node.style.height, 10), zIndex: 0 }),
    safeViewportRect: () => ({ left: 0, top: 0, right: 1000, bottom: 700 }),
    isCardFullscreen: node => node.id === fullscreen,
    cardKindForPersistence: node => (node.classList.contains('egd-memo-card') ? 'memo' : 'browser'),
    designVirtualWatch: { isOn: () => look },
    talkFxApplied: (kind, facts) => rings.push([kind, facts.view.id]),
    recordCameraSettleMs: () => 420,
    window: { setTimeout: (fn, ms) => { timers.push(ms); fn(); return 1; } },
  };
  const names = Object.keys(deps);
  const api = new Function(...names, `let cardZ = 100;\n${chatCards}\n${['showByTalkCards', 'showByTalkPlan', 'applyShowByTalk'].map(decl).join('\n')}\nreturn { showByTalkCards, showByTalkPlan, applyShowByTalk, zOf: () => cardZ };`)(...names.map(name => deps[name]));
  return { cards, pans, rings, timers, state: stateObj, api };
}
const boxes = w => Object.fromEntries(Object.entries(w.cards).map(([id, node]) => [id, ['left', 'top', 'width', 'height'].map(key => node.style[key]).join('|')]));

test('a card off screen: the pan is the one the surface\'s reveal helper computes; zoom, places and sizes stay; the card goes to the front; one ring after the camera settles', () => {
  const w = world();
  const before = boxes(w);
  const expected = SurfaceState.revealRectPan({ x: 1200, y: 100, width: 200, height: 100 }, { left: 0, top: 0, right: 1000, bottom: 700 }, { pan: { x: 0, y: 0 }, zoom: 1 });
  assert.equal(w.api.applyShowByTalk({ cardId: 'far' }), true);
  assert.deepEqual(w.pans, [expected]);
  assert.deepEqual(w.pans[0], { x: -400, y: 0 });
  assert.equal(w.state.zoomTarget, 1);
  assert.deepEqual(boxes(w), before, 'no coordinate or size change');
  assert.deepEqual(w.cards.far.writes, [['zIndex', '101']], 'only the stacking order of the shown card is written');
  assert.deepEqual(w.cards.near.writes, []);
  assert.deepEqual(w.rings, [['show', 'far']]);
  assert.deepEqual(w.timers, [420], 'the ring waits for the camera');
});

test('a card already wholly on screen: no camera move, only the ring (and the front)', () => {
  const w = world();
  assert.equal(w.api.applyShowByTalk({ cardId: 'near' }), true);
  assert.deepEqual(w.pans, []);
  assert.deepEqual(w.rings, [['show', 'near']]);
  assert.deepEqual(w.timers, [], 'no camera move: the ring starts at once');
});

test('a card that cannot fit at this zoom: the surface\'s own rule (near edge), zoom unchanged', () => {
  const w = world();
  w.api.applyShowByTalk({ cardId: 'huge' });
  assert.deepEqual(w.pans, [{ x: -1200, y: 0 }]);
  assert.equal(w.state.zoomTarget, 1);
});

test('look off: the camera still moves (the person asked), but no ring and no timer; a shape, a missing card or a pan in progress change nothing', () => {
  const off = world({ look: false });
  assert.equal(off.api.applyShowByTalk({ cardId: 'far' }), true);
  assert.deepEqual(off.pans.length, 1); assert.deepEqual(off.rings, []); assert.deepEqual(off.timers, []);
  for (const other of [world(), world({ panModifier: true })]) {
    assert.equal(other.api.applyShowByTalk({ cardId: 'shape' }), false);
    assert.equal(other.api.applyShowByTalk({ cardId: 'missing' }), false);
    assert.equal(other.api.applyShowByTalk({}), false);
  }
  const busy = world({ panModifier: true });
  assert.equal(busy.api.applyShowByTalk({ cardId: 'far' }), false); assert.deepEqual(busy.pans, []);
  const full = world({ fullscreen: 'far' });
  full.api.applyShowByTalk({ cardId: 'far' });
  assert.deepEqual(full.pans, []); assert.deepEqual(full.cards.far.writes, []); // a card shown large already fills the screen
});

test('the facts the screen sends are numbers-ready: id, kind, focus; never a name', () => {
  const w = world();
  const cards = w.api.showByTalkCards();
  assert.deepEqual(cards.map(c => [c.id, c.kind, c.focused, c.self]), [['near', 'memo', true, false], ['far', 'memo', false, false], ['huge', 'browser', false, false]]);
  assert.equal(JSON.stringify(cards).includes('title'), false);
});

test("'this conversation' is the card of the room that was asked, also when its answer ends while the person writes on another", () => {
  const w = world(), chat = (id, room) => { w.cards[id] = Object.assign(card(id, ['egd-desk-window', 'egd-chat-card'], { x: 0, y: 0, width: 10, height: 10 }), { _chatRoom: { id: room, view: 'conversation' } }); };
  chat('chat-a', 'a'); chat('chat-b', 'b');
  Object.assign(w.state.codex, { chatCardEntityId: 'chat-b', activeThreadId: 'b', hudView: 'conversation' });
  const self = room => w.api.showByTalkCards(room).filter(item => item.self).map(item => item.id);
  assert.deepEqual([self('a'), self('b'), self('nowhere')], [['chat-a'], ['chat-b'], ['chat-b']]);
  assert.match(source, /facts: boardMembershipTalkFacts\(activeThread\.id\) \}\)/, 'putting this conversation into a Board asks for the same card');
  assert.match(source, /selfId: chatCardIdOf\(threadId\) \}\);\n  \} \/\/ \(EGDESK_BOARD_MEMBERSHIP_BY_TALK\)/);
});

test('the one allowed camera mover: this section writes no card place or size, no Board, no selection, no scroll; its camera call is the pan target only', () => {
  const apply = decl('applyShowByTalk');
  assert.doesNotMatch(section, /applyPersistentEntityGeometry\(|style\.(left|top|width|height|transform)\s*=|focusCanvasCard\(|setActiveEntity\(|setCanvasViewportTarget|zoomTarget\s*=[^=]|panTarget\s*=[^=]|scrollIntoView|addViewToBoard|removeViewFromBoard/);
  assert.equal((apply.match(/setCanvasPanTarget/g) || []).length, 1);
  assert.equal((apply.match(/\+\+cardZ/g) || []).length, 1);
  assert.doesNotMatch(decl('showByTalkPlan') + decl('showByTalkCards'), /setCanvasPanTarget|\+\+cardZ|\.style\./, 'planning and listing only read');
  assert.match(decl('showByTalkPlan'), /revealRectPan: SurfaceState\.revealRectPan/, 'the existing reveal helper');
  assert.match(source, /if \(kind === 'show'\) return fx\.pulse\(facts\.view, \{ quiet: facts\.reopened === true \}\);/, 'the TALKFX ring, quieter for a card that was just reopened');
  assert.doesNotMatch(section, /appendChild|textContent|innerText|boardNotice|createElement/, 'no receipt sentence and no new element');
});

test('wiring: the capability reaches the screen only through a guarded hook; the draw hook is one guarded line; with the flag off the bridge adds no key', () => {
  assert.equal((source.match(/\.\.\.\(typeof bridgeShowByTalkField === 'function' \? bridgeShowByTalkField\(bridgeState\) : \{\}\),/g) || []).length, 2);
  assert.equal((source.match(/^ *if \(typeof showByTalkDraw === 'function'\) showByTalkDraw\(codex, run, activeThread\);.*$/gm) || []).length, 1);
  const field = new Function('ShowByTalk', 'state', `${decl('bridgeShowByTalkField')}\nreturn bridgeShowByTalkField;`);
  const read = (cap, codex) => field(ShowByTalk, { codex })({ capabilities: cap });
  assert.deepEqual(read({}, {}), {});
  assert.deepEqual(read({ showByTalk: true }, {}), { showTalkUi: true });
  assert.deepEqual(read({}, { showTalkUi: true }), { showTalkUi: false });
  // the draw hook reads codex.showTalkUi first: off, nothing else is touched
  assert.match(decl('showByTalkDraw'), /if \(codex\?\.showTalkUi !== true \|\| !ShowByTalk/);
  assert.equal(css.includes('SHOWBYTALK'), false, 'no new paint: the ring is the TALKFX one');
});

test('off identity: every line of the surface outside this lane\'s marked section and hook lines is the base', t => {
  const git = commit => { try { return execGitSyncCached(['show', `${commit}:apps/firefox-ui-demo/overlay/JS/eg-desk-surface.uc.js`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const base = git('bd306cdd');
  if (!base) return t.skip('base commit not in this checkout');
  const strip = text => text.split('\n').filter(line => !/showByTalk|ShowByTalk|kind === 'show'/.test(line));
  const baseLines = base.split('\n');
  // Round o (Main, after merging): the lane's own commit, not the merged tree (other lanes change this file too)
  const source = git('5ff47cec');
  if (!source) return t.skip('lane commit not in this checkout');
  const mine = strip(source.slice(0, source.indexOf(BEGIN)) + source.slice(source.indexOf(END) + END.length));
  // the lane commit may sit on a moving base: every base line that is gone must be absent only because of another lane; here the base IS bd306cdd, so none is removed
  const have = new Set(mine);
  assert.deepEqual(baseLines.filter(line => !have.has(line)), [], 'no base line was changed or removed');
});
