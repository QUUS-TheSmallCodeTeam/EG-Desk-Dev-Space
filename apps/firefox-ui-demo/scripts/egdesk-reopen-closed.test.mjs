import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { execGitSyncCached } from './egdesk-git-show-cache.support.mjs';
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
test('chip is icon only, replaced, expires at 8 s, stale clicks do nothing, using it removes it', () => {
  const w = world(); w.close([w.card('a')]); const old = w.chips[0]; w.close([w.card('b')]); assert.ok(old.removed); w.press(old); assert.equal(w.events.length, 0);
  const current = w.chips[1]; assert.equal(current.icon, 'reopen'); // Main: its own shape (P13) assert.equal(current.title, current['aria-label']);
  assert.equal(w.timers.size, 0); w.paint(); const timer = [...w.timers.values()][0]; assert.equal(timer.ms, 8000); timer.f(); assert.ok(current.removed); assert.equal(w.api.session().stack.length, 2);
  w.close([w.card('c')]); w.press(); assert.ok(w.chips.at(-1).removed); assert.equal(w.events[0].id, 'c');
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
