import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const jsPath = 'overlay/JS/eg-desk-surface.uc.js', cssPath = 'overlay/CSS/eg-desk-surface.uc.css';
const read = p => readFileSync(root + p, 'utf8');
const js = read(jsPath), css = read(cssPath);
const block = js.match(/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN[\s\S]+?^  \/\/ EGD-DESIGN-V9-REOPEN-JS-END/m)[0];
const rect = { x: 8, y: 9, width: 30, height: 21, zIndex: 7 };
function world(on = true, look = true, overrides = {}) {
  const frames = new Map(), observers = new Set(), memos = [], events = [], handlers = {}, timers = new Map(), chips = []; let seq = 0, selected = [];
  const state = { codex: {}, agenda: {}, surface: {}, panTarget: { x: 11, y: 15 }, zoomTarget: 2,
    rememberCanvasReturnView: () => events.push('remember'), setCanvasPanTarget: p => events.push(p) };
  const document = { documentElement: { classList: { contains: () => look } }, querySelector: () => null, querySelectorAll: () => selected,
    getElementById: id => id === 'egd-dock' ? { appendChild: c => chips.push(c) } : null };
  const window = { addEventListener: (k, f, opts) => { handlers[k] = f; opts.signal.addEventListener('abort', () => delete handlers[k]); },
    requestAnimationFrame: f => (frames.set(++seq, f), seq), cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (f, ms) => (timers.set(++seq, { f, ms }), seq), clearTimeout: id => timers.delete(id) };
  const designVirtualWatch = { isOn: () => look }; // Main: the look is read through its module (the class name lives there)
  class MutationObserver {
    constructor(callback) { this.callback = callback; } observe() { observers.add(this); } disconnect() { observers.delete(this); }
  }
  const deps = { MutationObserver, memoCards: () => memos, deskWindowBoardIndex: () => ({ owners: new Map(), projections: new Map() }),
    syncRestoredMemoReferences: rows => events.push(...rows), syncMemoLinkUi() {}, state, document, window, designVirtualWatch, serializeCardState: c => c.record, persistentEntityGeometry: c => c.geometry,
    restoreCardFromState: r => { events.push(r); return { ...r, dataset: {}, isConnected: true }; }, safeViewportWorldRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    recordCameraSettleMs: () => 250, talkFxApplied: kind => events.push(kind), markAgendaDirty() {}, deskIcon: k => k,
    el: (tag, props, icon) => ({ ...props, icon, remove() { this.removed = true; } }), ...overrides };
  const api = new Function(...Object.keys(deps), block + '\nreturn {bridgeReopenClosedField,reopenKeep,reopenSpawnUndone,reopenBindClose,session:()=>reopenSession}')( ...Object.values(deps));
  const cap = value => Object.assign(state.codex, api.bridgeReopenClosedField({ capabilities: { reopenClosed: value } })); cap(on);
  function card(id, geometry = rect) { return { record: { id, type: 'memo', runtimeState: { text: '두 줄\n메모' }, geometry } }; }
  function gesture(cards, kind, action) {
    selected = cards;
    const ev = { eventPhase: 1, target: { closest: q => q === '.egd-card-dot-close' && kind === 'dot' ? { closest: () => cards[0] } : q.includes('#egd-dock') && kind === 'dock' } };
    handlers.click?.(ev); action(); ev.eventPhase = 0;
  }
  function paint() { for (const [id, fn] of frames) { frames.delete(id); fn(); } }
  function press(chip = chips.at(-1)) { handlers.click?.({ target: { closest: q => q === '.egd-reopen-chip' ? chip : null }, stopPropagation() {} }); }
  function close(cards, kind = 'dot') { gesture(cards, kind, () => cards.forEach(api.reopenKeep)); }
  function key(extra = {}) { let stopped = false; handlers.keydown?.({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() { stopped = true; }, ...extra }); return stopped; }
  return { api, memos, paint, press, observers, events, timers, chips, state, handlers, document, cap, card, gesture, close, key };
}
test('off has no stack, listeners, chip, timer or key; turning it off forgets the session', () => {
  const w = world(false); w.close([w.card('a')]); assert.deepEqual(w.state.codex, {}); assert.equal(w.api.session(), null); assert.deepEqual(w.handlers, {}); assert.equal(w.chips.length + w.timers.size, 0);
  w.cap(true); w.close([w.card('b')]); w.cap(false); assert.deepEqual(w.handlers, {}); assert.equal(w.api.session(), null); assert.ok(w.chips[0].removed);
});
test('dot and selected dock cards only; Agent, Board, restore, SPAWNBACK and null records add nothing', () => {
  const w = world(), a = w.card('a'), b = w.card('b'), c = w.card('c'); w.close([a]); w.close([b,c], 'dock');
  w.api.reopenKeep(c); w.close([b], 'agent'); w.state.agenda.restoreInProgress = true; w.close([a]); w.state.agenda.restoreInProgress = false;
  w.state.surface.restoring = true; w.close([a]); w.state.surface.restoring = false; w.api.reopenSpawnUndone(a); w.close([a]); w.close([{}]);
  assert.deepEqual(w.api.session().stack.map(r => r.id), ['a','b','c']);
});
test('accepted delayed confirmation retains exactly its card; cancellation does not tag later closes', () => {
  const w = world(), a = w.card('a'), b = w.card('b'); let approved;
  w.gesture([a], 'dot', () => { approved = w.api.reopenBindClose(a, () => { w.api.reopenKeep(a); w.api.reopenKeep(b); }); });
  w.api.reopenKeep(a); assert.equal(w.api.session().stack.length, 0); approved(); assert.deepEqual(w.api.session().stack, [a.record]);
});
test('10 records newest last; shortcut restores geometry, text and ring once, with no pan', () => {
  const w = world(); for (let i = 0; i < 12; i++) w.close([w.card(i)]);
  assert.equal(w.api.session().stack.length, 10); assert.equal(w.api.session().stack[0].id, 2);
  assert.equal(w.key(), true); assert.deepEqual(w.events, [w.card(11).record, 'show']); assert.equal(w.api.session().stack.length, 9);
});
test('any visible part leaves the view still; completely outside remembers first and pans minimally, including oversized cards', () => {
  for (const [g, pan] of [[{ x: 99 }, null], [{x:100}, {x:-49,y:15}], [{x:-140,width:120,y:-10,height:140}, {x:251,y:15}]]) {
    const w = world(), c = w.card('a', { ...rect, ...g }); w.close([c]); w.key();
    if (!pan) assert.deepEqual(w.events, [c.record, 'show']); else { assert.deepEqual(w.events, [c.record,'remember',pan]); [...w.timers.values()][0].f(); assert.equal(w.events.at(-1), 'show'); }
  }
});
test('chip is replaced, still there after 8 s, stale clicks do nothing, used it stays for the ones closed before and goes with the last', () => {
  const w = world(); w.close([w.card('a')]); const old = w.chips[0]; w.close([w.card('b')]); assert.ok(old.removed); w.press(old); assert.equal(w.events.length, 0);
  const current = w.chips[1]; assert.equal(current.icon, 'reopen'); // Main: its own shape (P13) assert.equal(current.title, current['aria-label']);
  assert.equal(w.timers.size, 0); w.paint(); const timer = [...w.timers.values()][0]; assert.equal(timer.ms, 8000); timer.f(); assert.equal(current.removed, undefined); assert.equal(w.api.session().stack.length, 2);
  w.close([w.card('c')]); w.press(); assert.equal(w.chips.at(-1).removed, undefined); assert.equal(w.events[0].id, 'c');
  w.press(); w.press(); assert.ok(w.chips.at(-1).removed); assert.deepEqual(w.events.filter(event => event.id).map(event => event.id), ['c', 'b', 'a']);
});
test('look off leaves keyboard working; text fields, content, terminal, composition and other chords retain their key', () => {
  const w = world(true,false); w.close([w.card('a')]); for (const extra of [{target:{closest:()=>true}}, {target:{isContentEditable:true}}, {target:{ownerDocument:{}}}, {isComposing:true}, {ctrlKey:true}, {metaKey:false}, {shiftKey:false}]) assert.equal(w.key(extra), false);
  assert.equal(w.chips.length + w.timers.size, 0); assert.equal(w.key(), true); assert.equal(w.events.length, 1);
});
test('inside the look, before REVEAL; no fade under reduced motion; hooks resolve at top level', () => {
  const b = css.match(/\/\* EGD-DESIGN-V9-REOPEN-BEGIN \*\/[\s\S]+?\/\* EGD-DESIGN-V9-REOPEN-END \*\//)[0];
  assert.ok(css.indexOf(b) < css.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')); assert.match(b,/data-egd-motion="reduce"[^\n]+transition: none/);
  for (const l of b.split('\n').filter(l => l.endsWith('{') || l.includes('{ transition'))) assert.match(l,/^:root\.egd-design-virtual/);
  assert.match(js,/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN/m); assert.equal(js.match(/typeof bridgeReopenClosedField === 'function'/g).length,2);
  assert.match(js,/spawnBackOnClose\(card\);[^\n]+\n +if \(typeof reopenKeep/); assert.match(js,/restoreChatCardThreadBinding\(runtime.threadBinding\)/); assert.match(js,/spawnTerminalCard\(\{ idle: true \}\)/);
});
test('off identity outside marked hooks: fixed lane and base blobs only', t => {
  const show = (hash,p) => execGitSyncCached(['show',`${hash}:apps/firefox-ui-demo/${p}`], {cwd:root,encoding:'utf8',maxBuffer:1<<27,stdio:['ignore','pipe','ignore']});
  for (const [p,begin,end] of [[jsPath,'  // EGD-DESIGN-V9-JUMPBACK-JS-BEGIN','  function installEmergencyStopShortcut'],[cssPath,'/* EGD-DESIGN-V9-REOPEN-BEGIN */','/* EGD-DESIGN-V9-REVEAL-BEGIN */'],['helper/codex-bridge-server.mjs','        // Flag EGDESK_SPAWN_BACK','\n      },'],['overlay/resources/surface/EGDeskSurfaceTerminal.mjs','    const closeWindow =','    // ---- Cleanup ----']]) {
    let base,lane; try { base=show('55536602',p); lane=show('09fb8e30',p); } catch { return t.skip('lane or base history unavailable'); }
    const range = text => p === cssPath ? text.slice(text.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')-1000,text.indexOf(end)) : text.slice(text.indexOf(begin),text.indexOf(end,text.indexOf(begin)+1));
    if(p===cssPath) { lane=lane.replace(/\/\* EGD-DESIGN-V9-REOPEN-BEGIN \*\/[\s\S]+?\/\* EGD-DESIGN-V9-REOPEN-END \*\/\n/,''); }
    else lane=lane.replace(/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN[\s\S]+?^  \/\/ EGD-DESIGN-V9-REOPEN-JS-END\n/m,'').replace(/^.*EGDESK_REOPEN_CLOSED.*\n/gm,'');
    assert.equal(range(lane),range(base),p);
  }
});

test('one kept close, one chip, one restore after a delayed Chat removal even if both inputs fire', () => {
  const w = world(), c = w.card('chat-1'); c.record.type = 'chat'; c.isConnected = true;
  w.close([c]); w.close([c]); w.api.reopenKeep(w.card('other'));
  assert.equal(w.chips.length, 1); assert.equal(w.chips[0].removed, undefined);
  w.press(); w.key(); assert.equal(w.observers.size, 1); assert.deepEqual(w.events, []);
  c.isConnected = false; for (const o of w.observers) o.callback();
  assert.deepEqual(w.events, [c.record, 'show']); assert.equal(w.observers.size, 0); assert.equal(w.api.session().stack.length, 0);
});
test('impossible removal, occupied id and existing Chat retain the record for the same shortcut', () => {
  const w = world(), c = w.card('chat-2'); c.record.type = 'chat'; c.isConnected = true; w.close([c]); w.press();
  const wait = [...w.timers.values()].find(t => t.ms === 2000); wait.f(); assert.equal(w.observers.size, 0);
  c.isConnected = false; w.document.getElementById = () => ({}); w.key(); w.document.getElementById = () => null;
  w.document.querySelector = () => ({}); w.key(); assert.deepEqual(w.events, []); assert.deepEqual(w.api.session().stack, [c.record]);
  w.document.querySelector = () => null; w.key(); assert.deepEqual(w.events, [c.record, 'show']);
});
test('click capture and Desk shortcut use reopenNewest without a second chip handler', () => {
  for (const fn of ['reopenClick','reopenKey']) assert.match(block.split('function '+fn+'(')[1].split('\n  function ')[0], /reopenNewest\(\)/);
  assert.doesNotMatch(block.split("const chip = el('button'")[1].split('dock.appendChild')[0], /onclick/);
});
test('refresh only memos still anchored to the restored id', () => {
  const w = world(), c = w.card('c'), memo = id => ({ _memoRecord: { anchor: { kind: 'card', cardId: id } } });
  w.memos.push(memo('different'), memo('c')); w.close([c]); w.press(); assert.deepEqual(w.events, [c.record,w.memos[1],'show']);
});
test('REOPEN2 off identity: unchanged neighbors and hooks in lane and base commits', t => {
  const show = (hash,p) => execGitSyncCached(['show',hash+':apps/firefox-ui-demo/'+p], {cwd:root,encoding:'utf8',maxBuffer:1<<27,stdio:['ignore','pipe','ignore']});
  for (const [p,start,end] of [[jsPath,'  // EGD-DESIGN-V9-REOPEN-JS-BEGIN','  // EGD-DESIGN-V9-REOPEN-JS-END'],[cssPath,'/* EGD-DESIGN-V9-REOPEN-BEGIN */','/* EGD-DESIGN-V9-REOPEN-END */']]) {
    let base, lane; try { base = show('2d283ec2', p); lane = show('75fdc0db', p); } catch { return t.skip('history unavailable'); }
    const outside = text => { const i = text.indexOf(start), j = text.indexOf(end,i); assert.ok(i > 0 && j > i);
      return [text.slice(i-800,i),text.slice(j,j+800),...text.split('\n').filter(l => l.includes('// EGDESK_REOPEN_CLOSED'))]; };
    assert.deepEqual(outside(lane),outside(base));
  }
});

test('a null or throwing restorer does not spend the close; retry succeeds', () => {
  let attempt = 0;
  const w = world(true, true, { restoreCardFromState: r => {
    if (++attempt === 1) throw Error();
    return attempt === 2 ? null : { ...r, isConnected: true };
  } });
  const c = w.card('retry'); w.close([c]); w.press(); w.key();
  assert.deepEqual(w.api.session().stack, [c.record]); assert.equal(w.chips.at(-1).removed, undefined);
  w.press(); assert.deepEqual(w.api.session().stack, []); assert.equal(w.chips.at(-1).removed, true);
});
test('waiting stops when another kept card arrives or the flag turns off', () => {
  const w = world(), a = w.card('a'), b = w.card('b'); a.isConnected = b.isConnected = true;
  w.close([a]); w.press(); w.close([b]); assert.equal(w.observers.size, 0); assert.ok(w.chips[0].removed);
  w.press(); assert.equal(w.observers.size, 1); w.cap(false); assert.equal(w.observers.size, 0); assert.equal(w.timers.size, 0);
  assert.deepEqual(w.events, []);
});
test('a Board-scoped anchor reuses the existing recorded owner, never guesses an owner', () => {
  const member = { viewId: 'chat' }, board = { members: [member] }, binds = [];
  const w = world(true,true,{ deskWindowBoardIndex: () => ({ owners: new Map([['chat','b']]), projections: new Map([['b', board]]) }),
    bindViewToBoard: (view, owner, row) => binds.push([view.id,owner,row]) });
  w.memos.push({ _memoRecord: { anchor: { kind: 'card', cardId: 'chat' } } });
  const c = w.card('chat'); c.record.type = 'chat'; w.close([c]); w.press(); assert.deepEqual(binds,[['chat', board, member]]);
});

test('chrome bar close button (trusted click forwarding to untrusted dot.click) keeps only its card and supports delayed confirmation', () => {
  const cardsById = new Map();
  const w = world(true, true);
  const baseGetById = w.document.getElementById;
  w.document.getElementById = id => cardsById.get(id) || baseGetById(id);

  const a = w.card('chrome-a'), b = w.card('chrome-b');
  cardsById.set('chrome-a', a); cardsById.set('chrome-b', b);

  // Outer trusted click on .egd-card-chrome-btn-close -> inner untrusted source.click() on .egd-card-dot-close
  const itemA = { dataset: { cardId: 'chrome-a' } };
  const chromeBtnA = { closest: q => q.includes('.egd-card-chrome-btn-close') ? chromeBtnA : q.includes('.egd-card-chrome-item') ? itemA : null };
  const dotA = { closest: q => q === '.egd-card-dot-close' ? dotA : q === '.egd-canvas-card' ? a : null };
  const dotB = { closest: q => q === '.egd-card-dot-close' ? dotB : q === '.egd-canvas-card' ? b : null };

  const outerEv = { isTrusted: true, eventPhase: 2, target: chromeBtnA };
  w.handlers.click(outerEv);
  // Forwarded untrusted click on the same card's legacy dot MUST preserve outer trusted click
  const innerEv = { isTrusted: false, eventPhase: 1, target: dotA };
  w.handlers.click(innerEv);
  w.api.reopenKeep(a);
  // A linked cleanup closing another card during the same click MUST NOT be kept
  w.api.reopenKeep(b);
  innerEv.eventPhase = 0;
  // An untrusted forwarded click on a DIFFERENT card MUST NOT keep that card either
  const otherInner = { isTrusted: false, eventPhase: 1, target: dotB };
  w.handlers.click(otherInner);
  w.api.reopenKeep(b);
  otherInner.eventPhase = 0;
  outerEv.eventPhase = 0;

  assert.deepEqual(w.api.session().stack.map(r => r.id), ['chrome-a']);
  cardsById.delete('chrome-a'); // card.remove()
  assert.equal(w.key(), true);
  assert.equal(w.events[0].id, 'chrome-a');

  // Delayed confirmation from chrome bar close retains exact card; cancellation cannot poison later Agent close
  cardsById.set('chrome-a', a);
  let approved;
  const confirmEv = { isTrusted: true, eventPhase: 2, target: chromeBtnA };
  w.handlers.click(confirmEv);
  const confirmInner = { isTrusted: false, eventPhase: 1, target: dotA };
  w.handlers.click(confirmInner);
  approved = w.api.reopenBindClose(a, () => { w.api.reopenKeep(a); w.api.reopenKeep(b); });
  confirmInner.eventPhase = 0;
  confirmEv.eventPhase = 0;
  // Direct Agent close before confirmation must NOT keep
  w.api.reopenKeep(a);
  assert.equal(w.api.session().stack.length, 0);
  // Confirming keeps only a, not b (reset kept WeakSet via new card instance)
  const c = w.card('chrome-c');
  cardsById.set('chrome-c', c);
  const itemC = { dataset: { cardId: 'chrome-c' } };
  const chromeBtnC = { closest: q => q.includes('.egd-card-chrome-btn-close') ? chromeBtnC : q.includes('.egd-card-chrome-item') ? itemC : null };
  const dotC = { closest: q => q === '.egd-card-dot-close' ? dotC : q === '.egd-canvas-card' ? c : null };
  const cEv = { isTrusted: true, eventPhase: 2, target: chromeBtnC };
  w.handlers.click(cEv);
  const cInner = { isTrusted: false, eventPhase: 1, target: dotC };
  w.handlers.click(cInner);
  approved = w.api.reopenBindClose(c, () => { w.api.reopenKeep(c); w.api.reopenKeep(b); });
  cInner.eventPhase = 0;
  cEv.eventPhase = 0;
  approved();
  assert.deepEqual(w.api.session().stack.map(r => r.id), ['chrome-c']);
});

test('the close button in the head of a conversation is a person close: the chip shows and the step can be undone', () => {
  const w = world(true, true), chat = w.card('chat-head');
  chat.classList = { contains: name => name === 'egd-canvas-card' };
  // The head stands in no bar over the Desk: the only host above the button is the card itself.
  const button = { closest: q => q.includes('.egd-codex-conversation-close') ? button : q === '.egd-canvas-card' ? chat : null };
  const press = { isTrusted: true, eventPhase: 1, target: button };
  w.handlers.click(press);
  w.api.reopenKeep(chat);
  press.eventPhase = 0;
  assert.deepEqual(w.api.session().stack.map(r => r.id), ['chat-head']);
  assert.equal(w.chips.length, 1);
  assert.match(js, /class: 'egd-codex-conversation-close'/, 'the head still draws the button this rule names');
});

test('chrome bar close button keyboard (Enter/Space) and quickbar close button are recognized as person closes', () => {
  const cardsById = new Map();
  const w = world(true, true);
  const baseGetById = w.document.getElementById;
  w.document.getElementById = id => cardsById.get(id) || baseGetById(id);

  // 1) Keyboard Enter on chrome close button triggering untrusted click -> forwarded untrusted dot.click()
  const a = w.card('kbd-enter'); cardsById.set('kbd-enter', a);
  const itemA = { dataset: { cardId: 'kbd-enter' } };
  const btnA = { closest: q => q.includes('.egd-card-chrome-btn-close') ? btnA : q.includes('.egd-card-chrome-item') ? itemA : null };
  const dotA = { closest: q => q === '.egd-card-dot-close' ? dotA : q === '.egd-canvas-card' ? a : null };
  const keyEv = { isTrusted: true, eventPhase: 1, key: 'Enter', target: btnA };
  w.handlers.keydown(keyEv);
  const clickEv = { isTrusted: false, eventPhase: 2, target: btnA };
  w.handlers.click(clickEv);
  const innerEv = { isTrusted: false, eventPhase: 1, target: dotA };
  w.handlers.click(innerEv);
  w.api.reopenKeep(a);
  innerEv.eventPhase = clickEv.eventPhase = keyEv.eventPhase = 0;

  // 2) Keyboard Space native button activation (isTrusted: true click) -> forwarded untrusted dot.click()
  const b = w.card('kbd-space'); cardsById.set('kbd-space', b);
  const itemB = { dataset: { cardId: 'kbd-space' } };
  const btnB = { closest: q => q.includes('.egd-card-chrome-btn-close') ? btnB : q.includes('.egd-card-chrome-item') ? itemB : null };
  const dotB = { closest: q => q === '.egd-card-dot-close' ? dotB : q === '.egd-canvas-card' ? b : null };
  const spaceKey = { isTrusted: true, eventPhase: 1, key: ' ', target: btnB };
  w.handlers.keydown(spaceKey);
  spaceKey.eventPhase = 0;
  const spaceClick = { isTrusted: true, eventPhase: 2, target: btnB };
  w.handlers.click(spaceClick);
  const spaceInner = { isTrusted: false, eventPhase: 1, target: dotB };
  w.handlers.click(spaceInner);
  w.api.reopenKeep(b);
  spaceInner.eventPhase = spaceClick.eventPhase = 0;

  // 3) Quickbar close button (with data-card-id AND fallback to state.activeEntityId)
  const c = w.card('qb-direct'); cardsById.set('qb-direct', c);
  const qbHost = { id: 'egd-card-chrome-quickbar', dataset: { cardId: 'qb-direct' } };
  const qbBtn = { closest: q => q.includes('card-chrome-quickbar-close') ? qbBtn : q.includes('#egd-card-chrome-quickbar') ? qbHost : null };
  const qbEv = { isTrusted: true, eventPhase: 2, target: qbBtn };
  w.handlers.click(qbEv);
  w.api.reopenKeep(c);
  qbEv.eventPhase = 0;

  const d = w.card('qb-fallback'); cardsById.set('qb-fallback', d);
  w.state.activeEntityId = 'qb-fallback';
  const qbHostEmpty = { id: 'egd-card-chrome-quickbar', dataset: {} };
  const qbBtnEmpty = { closest: q => q.includes('card-chrome-quickbar-close') ? qbBtnEmpty : q.includes('#egd-card-chrome-quickbar') ? qbHostEmpty : null };
  const qbEv2 = { isTrusted: true, eventPhase: 2, target: qbBtnEmpty };
  w.handlers.click(qbEv2);
  w.api.reopenKeep(d);
  qbEv2.eventPhase = 0;

  assert.deepEqual(w.api.session().stack.map(r => r.id), ['kbd-enter', 'kbd-space', 'qb-direct', 'qb-fallback']);
});

test('R4-L4: unified reopenKey recognizes Enter/Space on legacy dot and quickbar close buttons identically', () => {
  const cardsById = new Map();
  const w = world(true, true);
  const baseGetById = w.document.getElementById;
  w.document.getElementById = id => cardsById.get(id) || baseGetById(id);

  // Legacy .egd-card-dot-close via trusted Enter -> untrusted dot.click()
  const a = w.card('dot-kbd-enter'); cardsById.set('dot-kbd-enter', a);
  const dotA = { closest: q => q.includes('.egd-card-dot-close') ? dotA : q === '.egd-canvas-card' ? a : null };
  const keyA = { isTrusted: true, eventPhase: 1, key: 'Enter', target: dotA };
  w.handlers.keydown(keyA);
  const clickA = { isTrusted: false, eventPhase: 2, target: dotA };
  w.handlers.click(clickA);
  w.api.reopenKeep(a);
  clickA.eventPhase = keyA.eventPhase = 0;

  // Quickbar close button via trusted Space -> untrusted click
  const b = w.card('qb-kbd-space'); cardsById.set('qb-kbd-space', b);
  const qbHost = { id: 'egd-card-chrome-quickbar', dataset: { cardId: 'qb-kbd-space' } };
  const qbBtn = { closest: q => q.includes('card-chrome-quickbar-close') ? qbBtn : q.includes('#egd-card-chrome-quickbar') ? qbHost : null };
  const keyB = { isTrusted: true, eventPhase: 1, key: ' ', target: qbBtn };
  w.handlers.keydown(keyB);
  const clickB = { isTrusted: false, eventPhase: 2, target: qbBtn };
  w.handlers.click(clickB);
  w.api.reopenKeep(b);
  clickB.eventPhase = keyB.eventPhase = 0;

  assert.deepEqual(w.api.session().stack.map(r => r.id), ['dot-kbd-enter', 'qb-kbd-space']);
});

test('negative control: untrusted chrome/quickbar/dot clicks, untrusted keydown and Agent closes never enter reopen stack', () => {
  const cardsById = new Map();
  const w = world(true, true);
  const baseGetById = w.document.getElementById;
  w.document.getElementById = id => cardsById.get(id) || baseGetById(id);

  const a = w.card('neg-chrome'), b = w.card('neg-qb'), c = w.card('neg-key'), d = w.card('neg-api');
  cardsById.set('neg-chrome', a); cardsById.set('neg-qb', b); cardsById.set('neg-key', c); cardsById.set('neg-api', d);

  const itemA = { dataset: { cardId: 'neg-chrome' } };
  const btnA = { closest: q => q.includes('.egd-card-chrome-btn-close') ? btnA : q.includes('.egd-card-chrome-item') ? itemA : null };
  const dotA = { closest: q => q === '.egd-card-dot-close' ? dotA : q === '.egd-canvas-card' ? a : null };
  const evA = { isTrusted: false, eventPhase: 2, target: btnA };
  w.handlers.click(evA);
  const evAInner = { isTrusted: false, eventPhase: 1, target: dotA };
  w.handlers.click(evAInner);
  w.api.reopenKeep(a);
  evAInner.eventPhase = evA.eventPhase = 0;

  const qbHost = { id: 'egd-card-chrome-quickbar', dataset: { cardId: 'neg-qb' } };
  const qbBtn = { closest: q => q.includes('card-chrome-quickbar-close') ? qbBtn : q.includes('#egd-card-chrome-quickbar') ? qbHost : null };
  const evB = { isTrusted: false, eventPhase: 2, target: qbBtn };
  w.handlers.click(evB);
  w.api.reopenKeep(b);
  evB.eventPhase = 0;

  const itemC = { dataset: { cardId: 'neg-key' } };
  const btnC = { closest: q => q.includes('.egd-card-chrome-btn-close') ? btnC : q.includes('.egd-card-chrome-item') ? itemC : null };
  const badKey = { isTrusted: false, eventPhase: 1, key: 'Enter', target: btnC };
  w.handlers.keydown(badKey);
  const evC = { isTrusted: false, eventPhase: 2, target: btnC };
  w.handlers.click(evC);
  w.api.reopenKeep(c);
  evC.eventPhase = badKey.eventPhase = 0;

  // Direct Agent close (no DOM click)
  w.api.reopenKeep(d);

  assert.deepEqual(w.api.session().stack, []);
  assert.equal(w.chips.length, 0);
  assert.equal(w.key(), false);
});

test('Headless Gecko proof: real EGDeskCardChromeLayer + REOPEN block recognizes trusted chrome/quickbar/legacy closes when source.click() is untrusted, and rejects programmatic closes', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'reopen-closed-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  const chromeLayerSrc = read('overlay/resources/EGDeskCardChromeLayer.sys.mjs');
  const chromeLayerDataUrl = `data:text/javascript;base64,${Buffer.from(chromeLayerSrc, 'utf8').toString('base64')}`;

  await gecko.eval(`(async () => {
    const mod = await import(${JSON.stringify(chromeLayerDataUrl)});
    document.documentElement.classList.add('egd-design-virtual');
    document.body.style.margin = '0';

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0;';
    const dock = document.createElement('div');
    dock.id = 'egd-dock';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);
    document.body.appendChild(dock);

    const state = { codex: {}, agenda: {}, surface: {}, pan: { x: 0, y: 0 }, zoom: 1, panTarget: { x: 0, y: 0 }, zoomTarget: 1, activeEntityId: null };
    const designVirtualWatch = { isOn: () => true };
    const probe = [];
    window.addEventListener('click', ev => {
      probe.push({
        isTrusted: ev.isTrusted,
        cls: typeof ev.target?.className === 'string' ? ev.target.className : '',
      });
    }, true);

    const makeCard = (id, left) => {
      const card = document.createElement('div');
      card.id = id;
      card.className = 'egd-canvas-card egd-desk-window egd-browser-card';
      card.style.cssText = 'position:absolute; left:' + left + 'px; top:100px; width:280px; height:200px; z-index:40010;';
      const header = document.createElement('div');
      header.className = 'egd-card-header';
      const dot = document.createElement('span');
      dot.className = 'egd-card-dot egd-card-dot-close egd-desk-window-control';
      dot.setAttribute('role', 'button');
      dot.setAttribute('tabindex', '0');
      dot.addEventListener('click', ev => { ev.stopPropagation(); closeCard(card); });
      dot.addEventListener('keydown', ev => {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        dot.click();
      });
      header.appendChild(dot);
      card.appendChild(header);
      card._record = { id, type: 'browser', geometry: { x: left, y: 100, width: 280, height: 200, zIndex: 40010 }, runtimeState: {} };
      layer.appendChild(card);
      return card;
    };

    const el = (tag, props = {}, child = null) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) {
        if (k === 'style' && v && typeof v === 'object') Object.assign(node.style, v);
        else if (k === 'class') node.className = v;
        else if (v != null) node.setAttribute(k, String(v));
      }
      if (child != null) node.append(child);
      return node;
    };

    const reopenApi = new Function(
      'state', 'document', 'window', 'designVirtualWatch', 'MutationObserver', 'memoCards',
      'deskWindowBoardIndex', 'syncRestoredMemoReferences', 'syncMemoLinkUi', 'serializeCardState',
      'persistentEntityGeometry', 'restoreCardFromState', 'safeViewportWorldRect', 'recordCameraSettleMs',
      'talkFxApplied', 'markAgendaDirty', 'deskIcon', 'el',
      ${JSON.stringify(block)} + '\\nreturn { bridgeReopenClosedField, reopenKeep, reopenNewest, session: () => reopenSession };'
    )(
      state, document, window, designVirtualWatch, MutationObserver, () => [],
      () => ({ owners: new Map(), projections: new Map() }), () => {}, () => {},
      c => c._record, c => c._record.geometry,
      r => makeCard(r.id, r.geometry.x),
      () => ({ left: 0, top: 0, right: 1280, bottom: 720 }),
      () => 0, () => {}, () => {}, k => k, el,
    );
    Object.assign(state.codex, reopenApi.bridgeReopenClosedField({ capabilities: { reopenClosed: true } }));

    function closeCard(card) {
      reopenApi.reopenKeep(card);
      card.remove();
    }

    const ctrl = mod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => ({ pan: { x: 0, y: 0 }, zoom: 1 }),
      isLookOn: () => mod.isCardChromeLookOn(document),
      initialEnabled: true,
    });

    // Quickbar fixture matching EGDeskCardChromeOverlays
    const quickbar = document.createElement('div');
    quickbar.id = 'egd-card-chrome-quickbar';
    quickbar.dataset.cardId = 'gecko-qb';
    const qbClose = document.createElement('button');
    qbClose.type = 'button';
    qbClose.setAttribute('data-testid', 'card-chrome-quickbar-close');
    qbClose.textContent = '닫기';
    qbClose.addEventListener('click', ev => {
      ev.stopPropagation();
      const target = document.getElementById(quickbar.dataset.cardId);
      if (target) closeCard(target);
    });
    quickbar.appendChild(qbClose);
    ctrl.host.appendChild(quickbar);

    makeCard('gecko-chrome', 60);
    makeCard('gecko-qb', 380);
    makeCard('gecko-legacy', 700);
    makeCard('gecko-neg-btn', 60);
    makeCard('gecko-neg-api', 380);
    ctrl.syncNow();

    window.__geckoReopen = { ctrl, reopenApi, closeCard, probe };
  })()`);

  // 1) Chrome bar close button activated by real Gecko keyboard Enter (fires trusted button click -> UNTRUSTED source.click() in content DOM)
  await gecko.eval(`(() => {
    window.__geckoReopen.probe.length = 0;
    const btn = document.querySelector('.egd-card-chrome-item[data-card-id="gecko-chrome"] .egd-card-chrome-btn-close');
    btn.focus();
    return document.activeElement === btn;
  })()`);
  await gecko.pressKey('Enter');
  const chromeRes = await gecko.eval(`(() => {
    const { reopenApi, probe } = window.__geckoReopen;
    const closed = !document.getElementById('gecko-chrome');
    const stackIds = reopenApi.session().stack.map(r => r.id);
    const chip = document.querySelector('.egd-reopen-chip');
    const reopened = reopenApi.reopenNewest();
    return { closed, stackIds, hasChip: Boolean(chip), reopened, restored: Boolean(document.getElementById('gecko-chrome')), probe: probe.slice() };
  })()`);
  assert.equal(chromeRes.closed, true);
  assert.equal(chromeRes.probe[0]?.isTrusted, true, 'outer chrome bar click must be trusted');
  assert.equal(chromeRes.probe[1]?.isTrusted, false, 'forwarded source.click() in standard DOM must be untrusted');
  assert.deepEqual(chromeRes.stackIds, ['gecko-chrome']);
  assert.equal(chromeRes.hasChip, true);
  assert.equal(chromeRes.reopened, true);
  assert.equal(chromeRes.restored, true);

  // 2) Quickbar close button activated by real Gecko keyboard Enter (trusted click, direct closeCard)
  await gecko.eval(`(() => {
    window.__geckoReopen.probe.length = 0;
    const btn = document.querySelector('[data-testid="card-chrome-quickbar-close"]');
    btn.focus();
  })()`);
  await gecko.pressKey('Enter');
  const qbRes = await gecko.eval(`(() => {
    const { reopenApi } = window.__geckoReopen;
    const closed = !document.getElementById('gecko-qb');
    const stackIds = reopenApi.session().stack.map(r => r.id);
    const reopened = reopenApi.reopenNewest();
    return { closed, stackIds, reopened, restored: Boolean(document.getElementById('gecko-qb')) };
  })()`);
  assert.equal(qbRes.closed, true);
  assert.deepEqual(qbRes.stackIds, ['gecko-qb']);
  assert.equal(qbRes.reopened, true);
  assert.equal(qbRes.restored, true);

  // 3) Negative controls while chrome layer is ON: untrusted chromeBtn.click() & direct Agent closeCard() MUST NOT enter stack
  const negRes = await gecko.eval(`(() => {
    const { reopenApi, closeCard, probe } = window.__geckoReopen;
    probe.length = 0;
    const btn = document.querySelector('.egd-card-chrome-item[data-card-id="gecko-neg-btn"] .egd-card-chrome-btn-close');
    btn.click();
    const apiCard = document.getElementById('gecko-neg-api');
    closeCard(apiCard);
    return {
      btnClosed: !document.getElementById('gecko-neg-btn'),
      apiClosed: !document.getElementById('gecko-neg-api'),
      stackIds: reopenApi.session().stack.map(r => r.id),
      reopened: reopenApi.reopenNewest(),
      probe: probe.slice(),
    };
  })()`);
  assert.equal(negRes.btnClosed, true);
  assert.equal(negRes.apiClosed, true);
  assert.equal(negRes.probe[0]?.isTrusted, false, 'programmatic chromeBtn.click() must be untrusted');
  assert.deepEqual(negRes.stackIds, []);
  assert.equal(negRes.reopened, false);

  // 4) Legacy dot path (chrome layer OFF): Enter on .egd-card-dot-close -> untrusted dot.click() inside trusted keydown
  await gecko.eval(`(() => {
    const { ctrl } = window.__geckoReopen;
    ctrl.setEnabled(false);
    const dot = document.querySelector('#gecko-legacy .egd-card-dot-close');
    dot.focus();
  })()`);
  await gecko.pressKey('Enter');
  const legacyRes = await gecko.eval(`(() => {
    const { reopenApi } = window.__geckoReopen;
    const closed = !document.getElementById('gecko-legacy');
    const stackIds = reopenApi.session().stack.map(r => r.id);
    const reopened = reopenApi.reopenNewest();
    return { closed, stackIds, reopened, restored: Boolean(document.getElementById('gecko-legacy')) };
  })()`);
  assert.equal(legacyRes.closed, true);
  assert.deepEqual(legacyRes.stackIds, ['gecko-legacy']);
  assert.equal(legacyRes.reopened, true);
  assert.equal(legacyRes.restored, true);
});
