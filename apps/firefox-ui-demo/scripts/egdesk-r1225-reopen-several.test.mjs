// Several cards closed one after another come back one after another: the button stays for the next one and says which it is,
// and ⌘Z after it goes on to the card closed before, never closing the one just brought back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };

// The real closing, bringing back and history; the cards, the clock and the button are small stand-ins.
function desk() {
  const cards = new Map(), handlers = {}, timers = new Map(), frames = [], notices = []; let seq = 0, selected = [];
  const shown = node => (typeof node === 'string' ? node : node?.children ? node.children.map(shown).join(' ').trim() : '');
  const el = (tag, props, ...children) => { const node = { ...props, children, dataset: {}, isConnected: true, style: { ...props.style }, offsetWidth: 150, on: {}, classes: new Set(), classList: { add: name => node.classes.add(name), remove: name => node.classes.delete(name) },
    addEventListener: (type, run) => { node.on[type] = run; }, matches: () => node.hover === true, getBoundingClientRect: () => ({ left: 0, right: 150, top: 0, bottom: 32 }),
    setAttribute: (name, value) => { node[name] = value; }, replaceChildren: (...next) => { node.children = next; },
    remove() { node.isConnected = false; if (dock.chip === node) dock.chip = null; if (document.activeElement === node) document.activeElement = document.body; } }; return node; };
  const dock = { chip: null, appendChild(node) { dock.chip = node; } }, viewport = { focus() { document.activeElement = viewport; } };
  const document = { documentElement: {}, body: {}, activeElement: null, getElementById: id => (id === 'egd-dock' ? dock : id === 'egd-canvas-viewport' ? viewport : cards.get(id) || null),
    querySelector: () => null, querySelectorAll: q => (q.includes('selected') ? selected : [...cards.values()]) };
  const window = { addEventListener: (type, run, opts) => { if (!opts?.once && (type === 'click' || type === 'keydown')) handlers[type] = run; }, requestAnimationFrame: run => { frames.push(run); return 0; }, cancelAnimationFrame() {},
    setTimeout: (run, ms) => { timers.set(++seq, { run, ms }); return seq; }, clearTimeout: id => timers.delete(id) };
  const history = CanvasLayout.createLayoutHistory();
  const state = { codex: {}, agenda: {}, surface: {}, panTarget: { x: 0, y: 0 }, zoomTarget: 1, canvasLayoutHistory: history };
  const open = record => { const card = { id: record.id, x: record.x || 0, isConnected: true, dataset: {}, classList: { contains: name => name === 'egd-canvas-card' }, room: record.room || record.runtimeState?.activeThreadId, remove() { card.isConnected = false; cards.delete(card.id); } }; cards.set(card.id, card); return card; };
  const deps = { document, window, state, CanvasLayout, MutationObserver: class { observe() {} disconnect() {} }, designVirtualWatch: { isOn: () => true }, el, deskIcon: () => ({ children: [] }),
    ViewportExtras: { sameCamera: () => true }, serializeCardState: card => ({ id: card.id, type: card.room ? 'chat' : 'memo', x: card.x, runtimeState: { activeThreadId: card.room } }), chatCardShowing: room => [...cards.values()].find(card => card.room === room) || null, restoreCardFromState: open, focusSwitcherCardTitle: card => `메모 · ${card.id}`,
    persistentEntityGeometry: () => ({ x: 0, y: 0, width: 10, height: 10 }), safeViewportWorldRect: () => ({ left: -99, top: -99, right: 99, bottom: 99 }), memoCards: () => [], markAgendaDirty() {}, talkFxApplied() {},
    boardNotice: text => notices.push(text), closeCanvasCard: card => { api.reopenKeep(card); card.remove(); } };
  const api = new Function(...Object.keys(deps), `${cut('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
    bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
    return { reopenKeep, reopenTogether, reopenBatchRun, reopenHistoryStep, reopenOpened };`)(...Object.values(deps));
  const rest = () => { while (frames.length) frames.shift()(); };
  const step = redo => {
    const result = (redo ? history.redo : history.undo)(id => { const card = cards.get(id); return card ? { x: card.x, y: 0, width: 10, height: 10 } : null; });
    if (result.status === 'empty') return false;
    if (result.status === 'stale') { notices.push('stale'); return true; }
    if (result.extra) return api.reopenHistoryStep(result, '되돌릴');
    for (const rect of result.rects) cards.get(rect.id).x = rect.x;
    return true;
  };
  const w = { cards, history, notices, document, viewport, dock, timers,
    ids: () => [...cards.keys()].sort().join(' '), says: () => (dock.chip ? shown(dock.chip) : null), rests: () => dock.chip?.classes.has('egd-reopen-chip-rest') === true,
    add: (...names) => names.forEach(id => open({ id })),
    opens(id, room) { const done = api.reopenOpened(); open({ id, room }); done(); }, chat: (id, room) => open({ id, room }),
    move(id, x) { const card = cards.get(id), before = { x: card.x, y: 0, width: 10, height: 10 }; card.x = x; history.record({ label: 'move', items: [{ id, before, after: { ...before, x } }] }); },
    close(...ids) {
      selected = ids.map(id => cards.get(id));
      const event = { eventPhase: 1, target: { closest: q => (q.includes('#egd-dock') ? {} : null) } };
      handlers.click(event); api.reopenTogether(() => { for (const card of selected) deps.closeCanvasCard(card); }); event.eventPhase = 0; selected = []; rest();
    },
    press(detail = 1) { const chip = dock.chip; assert.ok(chip, 'the button is there'); document.activeElement = chip; handlers.click({ detail, target: { closest: q => (q === '.egd-reopen-chip' ? chip : null) }, stopPropagation() {} }); rest(); },
    key() { handlers.keydown({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() {} }); rest(); },
    undo() { const ok = api.reopenBatchRun(false, () => step(false)); rest(); return ok; }, redo() { const ok = api.reopenBatchRun(true, () => step(true)); rest(); return ok; },
    // The eight seconds are over.
    expire() { const [id, timer] = [...timers].findLast(([, item]) => item.ms === 8000); timers.delete(id); timer.run(); } };
  return w;
}

test('two cards closed one after another: the button brings back the last, stays, says the next one and brings that back too', () => {
  const w = desk(); w.add('견적', '일정'); w.close('견적'); w.close('일정');
  assert.equal(w.says(), '메모 · 일정 다시 열기');
  const button = w.dock.chip;
  assert.equal(button.title, '메모 · 일정 다시 열기 (⌘⇧T)'); assert.equal(button['aria-label'], button.title);
  w.press(); assert.equal(w.ids(), '일정');
  assert.equal(w.dock.chip, button, 'the same button, under the same pointer'); assert.equal(w.says(), '메모 · 견적 다시 열기'); assert.equal(button.title, '메모 · 견적 다시 열기 (⌘⇧T)');
  w.press(); assert.equal(w.ids(), '견적 일정'); assert.equal(w.dock.chip, null, 'nothing is left to bring back'); assert.deepEqual(w.notices, []);
});

test('⌘Z after the button brings back the one closed before it, and ⇧⌘Z closes them again in the order they were closed', () => {
  const w = desk(); w.add('a', 'b'); w.close('a'); w.close('b');
  w.press(); assert.equal(w.ids(), 'b');
  assert.ok(w.undo()); assert.equal(w.ids(), 'a b', 'the one just brought back stays'); assert.equal(w.dock.chip, null);
  assert.equal(w.undo(), false); assert.equal(w.ids(), 'a b');
  assert.ok(w.redo()); assert.equal(w.ids(), 'b'); assert.equal(w.says(), '메모 · a 다시 열기');
  assert.ok(w.redo()); assert.equal(w.ids(), ''); assert.equal(w.redo(), false);
  assert.ok(w.undo()); assert.equal(w.ids(), 'b'); assert.equal(w.says(), '메모 · a 다시 열기', 'after ⌘Z too the button goes on to the next');
  assert.ok(w.undo()); assert.equal(w.ids(), 'a b'); assert.deepEqual(w.notices, []);
});

test('what was done between keeps its own turn, both ways', () => {
  const w = desk(); w.add('a', 'b'); w.move('a', 50); w.close('a'); w.move('b', 40); w.press();
  const look = () => ['a', 'b'].map(id => w.cards.get(id)?.x ?? '-').join(' ');
  assert.equal(look(), '50 40');
  const back = ['50 0', '0 0'], on = ['50 0', '50 40', '- 40'];
  for (let i = 0; i < 2; i += 1) {
    for (const at of i ? ['50 40', ...back] : back) { assert.ok(w.undo()); assert.equal(look(), at); }
    assert.equal(w.undo(), false);
    for (const at of on) { assert.ok(w.redo()); assert.equal(look(), at); }
    assert.equal(w.redo(), false);
  }
  assert.deepEqual(w.notices, []);
});

test('a card opened, closed and brought back is not closed by the ⌘Z that follows, however it was brought back before', () => {
  const w = desk(); w.add('a'); w.close('a'); w.opens('b'); w.close('b');
  w.press(); assert.equal(w.ids(), 'b'); w.undo(); assert.equal(w.ids(), 'a b');
  const v = desk(); v.add('a'); v.close('a'); v.opens('b'); v.close('b'); v.undo(); assert.equal(v.ids(), 'b');
  v.close('b'); v.press(); assert.equal(v.ids(), 'b'); v.undo(); assert.equal(v.ids(), 'a b');
  // Its opening was what ⌘Z took back.
  const u = desk(); u.add('a'); u.close('a'); u.opens('b'); u.undo(); assert.equal(u.ids(), ''); u.press(); assert.equal(u.ids(), 'b'); u.undo(); assert.equal(u.ids(), 'a b');
  assert.deepEqual([...w.notices, ...v.notices, ...u.notices], []);
});

test('cards closed by one press count as one, for the words and for the keys', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd'); w.close('d'); w.close('a', 'b', 'c');
  assert.equal(w.says(), '메모 · c 외 2개 다시 열기');
  w.press(); assert.equal(w.ids(), 'a b c'); assert.equal(w.says(), '메모 · d 다시 열기');
  w.undo(); assert.equal(w.ids(), 'a b c d'); w.redo(); assert.equal(w.ids(), 'a b c'); w.redo(); assert.equal(w.ids(), '');
  w.undo(); assert.equal(w.ids(), 'a b c'); assert.deepEqual(w.notices, []);
});

test('the button stays for as long as something is closed: after eight seconds it only takes up less room, and it goes with the last', () => {
  const w = desk(); w.add('a', 'b', 'c'); w.close('a'); w.close('b'); w.close('c');
  const chip = w.dock.chip; w.expire(); assert.equal(w.dock.chip, chip); assert.ok(w.rests());
  assert.equal(chip.title, '메모 · c 다시 열기 (⌘⇧T)', 'it still tells what comes back');
  w.press(); assert.equal(w.ids(), 'c'); assert.equal(w.dock.chip, chip); assert.equal(w.rests(), false, 'the next name is read for eight seconds'); assert.equal(w.document.activeElement, w.viewport);
  assert.equal([...w.timers.values()].filter(item => item.ms === 8000).length, 1, 'one clock, begun anew');
  // A hand or the focus on it at the end of the eight seconds keeps it as it is until it leaves.
  chip.hover = true; w.expire(); assert.equal(w.rests(), false); chip.on.pointerleave({ type: 'pointerleave' }); assert.ok(w.rests()); chip.hover = false;
  w.press(0); assert.equal(w.document.activeElement, chip); assert.equal(w.says(), '메모 · a 다시 열기');
  w.expire(); assert.equal(w.rests(), false); chip.on.blur({ type: 'blur' }); assert.ok(w.rests()); w.document.activeElement = null;
  w.key(); assert.equal(w.ids(), 'a b c'); assert.equal(w.dock.chip, null, 'nothing is closed any more'); assert.deepEqual(w.notices, []);
});

test('a conversation opened again another way is not what the button says, nor is another card brought back under its name', () => {
  const w = desk(); w.add('a'); w.chat('b', '견적 상담'); w.close('a'); w.close('b'); assert.equal(w.says(), '메모 · b 다시 열기');
  w.opens('b2', '견적 상담'); assert.equal(w.says(), '메모 · a 다시 열기', 'from the bubble under the Desk, as a card of its own');
  w.press(); assert.equal(w.ids(), 'a b2'); assert.equal(w.dock.chip, null);
  // The only one closed: there is nothing to bring back, and no button to say otherwise.
  const v = desk(); v.chat('b', '견적 상담'); v.close('b'); v.opens('b2', '견적 상담'); assert.equal(v.dock.chip, null);
  // Chosen from the list in a card that lies there already: no card is new. The name is right before the hand or the focus can press.
  for (const type of ['pointerenter', 'focus']) {
    const u = desk(); u.add('a'); u.chat('b', '견적 상담'); u.chat('c', '일정 상담'); u.close('a'); u.close('b');
    u.cards.get('c').room = '견적 상담'; u.dock.chip.on[type]({ type }); assert.equal(u.says(), '메모 · a 다시 열기'); u.press(); assert.equal(u.ids(), 'a c');
    assert.deepEqual([...w.notices, ...v.notices, ...u.notices], []);
  }
});

test('the name is read in the button, a long one is cut and what the button does is not', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-reopen-chip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const icon = '<svg class="egd-ui-icon" viewBox="0 0 24 24" width="18" height="18"></svg>', key = `<button class="egd-dock-btn">${icon}</button>`;
  const chip = (id, name, rest = '') => `<button id="${id}" type="button" class="egd-dock-btn egd-reopen-chip${rest}" style="display:none">${icon}${name ? `<span class="egd-reopen-chip-name">${name}</span>` : ''}<span class="egd-reopen-chip-again">다시 열기</span></button>`;
  const page = body => `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${read('CSS/eg-desk-surface.uc.css')}</style><style>html,body{margin:0;height:100%}</style></head><body><div id="egd-dock" class="egd-edge egd-frosted"><div class="egd-dock-group">${key.repeat(7)}</div>${body}</div></body></html>`;
  const chips = { short: '메모 · 납기 확인', long: '하늘테크 2026년 12월 견적서와 바다산업 견적서를 나란히 놓고 견준 표 외 12개', none: '' };
  for (const [id, name] of Object.entries(chips)) fs.writeFileSync(path.join(dir, `${id}.html`), page(chip(id, name)));
  fs.writeFileSync(path.join(dir, 'rest.html'), page(chip('rest', chips.short, ' egd-reopen-chip-rest')));
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      const out = {};
      await session.setViewport(1280, 720);
      for (const id of [...Object.keys(chips), 'rest']) {
        await session.navigate(`file://${path.join(dir, `${id}.html`)}`);
        out[id] = await session.call(id => {
          const box = node => { const at = node.getBoundingClientRect(); return { left: at.left, right: at.right, top: at.top, bottom: at.bottom, width: at.width, height: at.height }; };
          const chip = document.getElementById(id), name = chip.querySelector('.egd-reopen-chip-name'), again = chip.querySelector('.egd-reopen-chip-again');
          return { shadow: getComputedStyle(chip).boxShadow, color: getComputedStyle(chip).color, chip: box(chip), dock: box(document.getElementById('egd-dock')), again: { ...box(again), cut: again.scrollWidth > again.clientWidth + 1 }, name: name && { ...box(name), cut: name.scrollWidth > name.clientWidth } };
        }, id);
      }
      return out;
    }, { prefix: 'egdesk-reopen-chip-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  for (const [id, one] of Object.entries(seen)) {
    const where = `${id}: ${JSON.stringify(one)}`;
    assert.ok(one.chip.height >= 28 && one.chip.height <= 36 && one.chip.bottom <= one.dock.top, `one line, over the Dock, ${where}`);
    assert.ok(one.chip.left >= one.dock.left - 1 && one.chip.right <= one.dock.right + 1, `no wider than the Dock, ${where}`);
    assert.ok(!one.again.cut && one.again.left > one.chip.left && one.again.right < one.chip.right && one.again.height < 24, `what it does is read in full, ${where}`);
  }
  assert.equal(seen.rest.name.width, 0, 'at rest the name waits for the hand'); assert.equal(seen.rest.shadow, 'none'); assert.notEqual(seen.rest.color, seen.short.color);
  assert.ok(seen.rest.chip.width < seen.short.chip.width && Math.abs(seen.rest.chip.right - seen.short.chip.right) < 1 && seen.rest.chip.top === seen.short.chip.top, 'smaller, in the same corner');
  assert.equal(seen.short.name.cut, false); assert.equal(seen.long.name.cut, true); assert.ok(seen.long.name.right <= seen.long.again.left);
});
