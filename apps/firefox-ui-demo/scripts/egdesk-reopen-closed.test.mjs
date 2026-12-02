import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const jsPath = 'overlay/JS/eg-desk-surface.uc.js', cssPath = 'overlay/CSS/eg-desk-surface.uc.css';
const read = p => readFileSync(root + p, 'utf8');
const js = read(jsPath), css = read(cssPath);
const block = js.match(/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN[\s\S]+?^  \/\/ EGD-DESIGN-V9-REOPEN-JS-END/m)[0];
const rect = { x: 8, y: 9, width: 30, height: 21, zIndex: 7 };
function world(on = true, look = true) {
  const events = [], handlers = {}, timers = new Map(), chips = []; let seq = 0, selected = [];
  const state = { codex: {}, agenda: {}, surface: {}, panTarget: { x: 11, y: 15 }, zoomTarget: 2,
    rememberCanvasReturnView: () => events.push('remember'), setCanvasPanTarget: p => events.push(p) };
  const document = { documentElement: { classList: { contains: () => look } }, querySelector: () => null, querySelectorAll: () => selected,
    getElementById: id => id === 'egd-dock' ? { appendChild: c => chips.push(c) } : null };
  const window = { addEventListener: (k, f, opts) => { handlers[k] = f; opts.signal.addEventListener('abort', () => delete handlers[k]); },
    setTimeout: (f, ms) => (timers.set(++seq, { f, ms }), seq), clearTimeout: id => timers.delete(id) };
  const designVirtualWatch = { isOn: () => look }; // Main: the look is read through its module (the class name lives there)
  const deps = { state, document, window, designVirtualWatch, serializeCardState: c => c.record, persistentEntityGeometry: c => c.geometry,
    restoreCardFromState: r => { events.push(r); return { ...r, isConnected: true }; }, safeViewportWorldRect: () => ({ left: 0, top: 0, right: 100, bottom: 100 }),
    recordCameraSettleMs: () => 250, talkFxApplied: kind => events.push(kind), markAgendaDirty() {}, deskIcon: k => k,
    el: (tag, props, icon) => ({ ...props, icon, remove() { this.removed = true; } }) };
  const api = new Function(...Object.keys(deps), block + '\nreturn {bridgeReopenClosedField,reopenKeep,reopenSpawnUndone,reopenBindClose,session:()=>reopenSession}')( ...Object.values(deps));
  const cap = value => Object.assign(state.codex, api.bridgeReopenClosedField({ capabilities: { reopenClosed: value } })); cap(on);
  function card(id, geometry = rect) { return { record: { id, type: 'memo', runtimeState: { text: '두 줄\n메모' }, geometry } }; }
  function gesture(cards, kind, action) {
    selected = cards;
    const ev = { eventPhase: 1, target: { closest: q => q === '.egd-card-dot-close' && kind === 'dot' ? { closest: () => cards[0] } : q.includes('#egd-dock') && kind === 'dock' } };
    handlers.click?.(ev); action(); ev.eventPhase = 0;
  }
  function close(cards, kind = 'dot') { gesture(cards, kind, () => cards.forEach(api.reopenKeep)); }
  function key(extra = {}) { let stopped = false; handlers.keydown?.({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() { stopped = true; }, ...extra }); return stopped; }
  return { api, events, timers, chips, state, handlers, document, cap, card, gesture, close, key };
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
  const w = world(); w.close([w.card('a')]); const old = w.chips[0]; w.close([w.card('b')]); assert.ok(old.removed); old.onclick(); assert.equal(w.events.length, 0);
  const current = w.chips[1]; assert.equal(current.icon, 'reopen'); // Main: its own shape (P13) assert.equal(current.title, current['aria-label']);
  const timer = [...w.timers.values()][0]; assert.equal(timer.ms, 8000); timer.f(); assert.ok(current.removed); assert.equal(w.api.session().stack.length, 2);
  w.close([w.card('c')]); w.chips.at(-1).onclick(); assert.ok(w.chips.at(-1).removed); assert.equal(w.events[0].id, 'c');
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
  const show = (hash,p) => execFileSync('git',['show',`${hash}:apps/firefox-ui-demo/${p}`], {cwd:root,encoding:'utf8',maxBuffer:1<<27,stdio:['ignore','pipe','ignore']});
  for (const [p,begin,end] of [[jsPath,'  // EGD-DESIGN-V9-JUMPBACK-JS-BEGIN','  function installEmergencyStopShortcut'],[cssPath,'/* EGD-DESIGN-V9-REOPEN-BEGIN */','/* EGD-DESIGN-V9-REVEAL-BEGIN */'],['helper/codex-bridge-server.mjs','        // Flag EGDESK_SPAWN_BACK','\n      },'],['overlay/resources/surface/EGDeskSurfaceTerminal.mjs','    const closeWindow =','    // ---- Cleanup ----']]) {
    let base,lane; try { base=show('55536602',p); lane=show('09fb8e30',p); } catch { return t.skip('lane or base history unavailable'); }
    const range = text => p === cssPath ? text.slice(text.indexOf('/* EGD-DESIGN-V9-REVEAL-BEGIN */')-1000,text.indexOf(end)) : text.slice(text.indexOf(begin),text.indexOf(end,text.indexOf(begin)+1));
    if(p===cssPath) { lane=lane.replace(/\/\* EGD-DESIGN-V9-REOPEN-BEGIN \*\/[\s\S]+?\/\* EGD-DESIGN-V9-REOPEN-END \*\/\n/,''); }
    else lane=lane.replace(/^  \/\/ EGD-DESIGN-V9-REOPEN-JS-BEGIN[\s\S]+?^  \/\/ EGD-DESIGN-V9-REOPEN-JS-END\n/m,'').replace(/^.*EGDESK_REOPEN_CLOSED.*\n/gm,'');
    assert.equal(range(lane),range(base),p);
  }
});
