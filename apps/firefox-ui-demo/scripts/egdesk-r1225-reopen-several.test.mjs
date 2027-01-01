// Each name brings back its card. The shortcut and the layout history keep their order.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as DockLayout from '../overlay/resources/EGDeskDockLayout.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = file => fs.readFileSync(new URL(`../overlay/${file}`, import.meta.url), 'utf8');
const source = read('JS/eg-desk-surface.uc.js');
const cut = (from, to) => { const i = source.indexOf(from), j = source.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return source.slice(i, j); };

// The real closing, bringing back and history; the cards, the clock and the button are small stand-ins.
function desk() {
  const cards = new Map(), handlers = {}, timers = new Map(), frames = [], notices = []; let seq = 0, selected = [];
  const shown = node => (typeof node === 'string' ? node : node?.children ? node.children.map(shown).join(' ').trim() : '');
  const el = (tag, props, ...children) => { const node = { ...props, children, dataset: {}, isConnected: true, style: { ...props.style }, offsetWidth: 150, offsetHeight: 32, on: {}, classes: new Set(), classList: { add: name => node.classes.add(name), remove: name => node.classes.delete(name) },
    addEventListener: (type, run) => { node.on[type] = run; }, matches: () => node.hover === true, getBoundingClientRect: () => ({ left: 0, right: 150, top: 0, bottom: 32 }),
    setAttribute: (name, value) => { node[name] = value; }, replaceChildren: (...next) => { node.children = next; },
    removeAttribute: name => { delete node[name]; }, contains: other => other === node || node.children.some(child => child === other || child?.contains?.(other)),
    focus() { document.activeElement = node; }, click() { node.onclick({ stopPropagation() {} }); },
    remove() { node.isConnected = false; if (dock.chip === node) dock.chip = null; if (dock.panel === node) dock.panel = null; if (node.contains(document.activeElement)) document.activeElement = document.body; } }; return node; };
  const dock = { chip: null, panel: null, appendChild(node) { dock[node.id === 'egd-reopen-list' ? 'panel' : 'chip'] = node; } }, viewport = { focus() { document.activeElement = viewport; } };
  const document = { documentElement: {}, body: {}, activeElement: null, getElementById: id => (id === 'egd-dock' ? dock : id === 'egd-canvas-viewport' ? viewport : cards.get(id) || null),
    querySelector: () => null, querySelectorAll: q => (q.includes('selected') ? selected : [...cards.values()]) };
  const window = { addEventListener: (type, run, opts) => { if (!opts?.once && (type === 'click' || type === 'keydown')) handlers[type] = run; }, requestAnimationFrame: run => { frames.push(run); return 0; }, cancelAnimationFrame() {},
    setTimeout: (run, ms) => { timers.set(++seq, { run, ms }); return seq; }, clearTimeout: id => timers.delete(id) };
  const history = CanvasLayout.createLayoutHistory();
  const state = { codex: {}, agenda: {}, surface: {}, panTarget: { x: 0, y: 0 }, zoomTarget: 1, canvasLayoutHistory: history };
  const open = record => { const card = { id: record.id, x: record.x || 0, isConnected: true, dataset: {}, classList: { contains: name => name === 'egd-canvas-card' }, room: record.room || record.runtimeState?.activeThreadId, remove() { card.isConnected = false; cards.delete(card.id); } }; cards.set(card.id, card); return card; };
  const deps = { document, window, state, CanvasLayout, DockLayout, RailSearchView, MutationObserver: class { observe() {} disconnect() {} }, designVirtualWatch: { isOn: () => true }, el, deskIcon: () => ({ children: [] }),
    ViewportExtras: { sameCamera: () => true }, serializeCardState: card => ({ id: card.id, type: card.type || (card.room ? 'chat' : 'memo'), x: card.x, runtimeState: { activeThreadId: card.room, text: card.text } }),
    chatCardShowing: room => [...cards.values()].find(card => card.room === room) || null, restoreCardFromState: open, focusSwitcherCardTitle: card => card.title || `메모 · ${card.id}`,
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
    pick(index) { dock.panel.children[index].onclick({ stopPropagation() {} }); rest(); },
    key(extra = {}) { handlers.keydown({ key: 'T', metaKey: true, shiftKey: true, preventDefault() {}, stopImmediatePropagation() {}, ...extra }); rest(); },
    undo() { const ok = api.reopenBatchRun(false, () => step(false)); rest(); return ok; }, redo() { const ok = api.reopenBatchRun(true, () => step(true)); rest(); return ok; },
    // The eight seconds are over.
    expire() { const [id, timer] = [...timers].findLast(([, item]) => item.ms === 8000); timers.delete(id); timer.run(); } };
  return w;
}

test('닫은 카드가 둘이면 다시 열기 단추에서 장수를 알 수 있다', () => {
  const w = desk(); w.add('견적', '일정'); w.close('견적'); w.close('일정');
  assert.equal(w.says(), '닫은 카드 2개 다시 열기');
  assert.equal(w.dock.chip['aria-expanded'], 'false');
});

test('닫은 순서와 무관하게 이름으로 골라 열고 남은 한 장도 같은 자리에서 연다', () => {
  const w = desk(); w.add('견적', '일정'); w.close('견적'); w.close('일정');
  const button = w.dock.chip;
  w.press(0); assert.equal(button['aria-expanded'], 'true');
  assert.deepEqual(w.dock.panel.children.filter(row => row._reopenRecord).map(row => row['aria-label']), ['메모 · 일정 다시 열기', '메모 · 견적 다시 열기']);
  assert.equal(w.document.activeElement, w.dock.panel.children[0]);
  let stopped = false;
  w.dock.panel.onkeydown({ key: 'Tab', target: w.document.activeElement, preventDefault() { stopped = true; }, stopPropagation() {} });
  assert.equal(stopped, true);
  assert.equal(w.document.activeElement, w.dock.panel.children[1]);
  w.dock.panel.onkeydown({ key: 'ArrowDown', target: w.document.activeElement, preventDefault() {}, stopPropagation() {} });
  assert.equal(w.document.activeElement, w.dock.panel.children[0]);
  w.key({ key: 'Escape' });
  assert.equal(w.dock.panel, null);
  assert.equal(w.document.activeElement, button);
  w.press();
  w.dock.panel.onfocusout({ relatedTarget: w.dock });
  w.pick(1); assert.equal(w.ids(), '견적');
  assert.equal(w.dock.chip, button);
  assert.equal(w.dock.panel, null);
  assert.equal(w.says(), '메모 · 일정 다시 열기');
  assert.equal(button.title, '메모 · 일정 다시 열기 (⌘⇧T)');
  w.press(); assert.equal(w.ids(), '견적 일정'); assert.equal(w.dock.chip, null, 'nothing is left to bring back'); assert.deepEqual(w.notices, []);
});

test('닫은 카드 검색은 이름과 종류, 메모·답변 본문만 찾고, 함께 닫은 카드 중 고른 한 장만 연다', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd');
  Object.assign(w.cards.get('a'), { title: '메모 · 일정', text: '일정\n부품 재고 확인' });
  Object.assign(w.cards.get('b'), { title: '거래처 포털', type: 'browser', text: '비공개' });
  Object.assign(w.cards.get('c'), { title: '담당자 답변', type: 'result', text: '부품 재고는 충분합니다' });
  Object.assign(w.cards.get('d'), { title: 'April' });
  w.close('a', 'b', 'c', 'd'); w.press(0);
  const panel = w.dock.panel, [bar, results] = panel.children, [input, status] = bar.children, rows = results.children;
  const search = text => { input.value = text; input.oninput(); return rows.filter(row => !row.hidden).map(row => row.title); };
  const key = (key, extra = {}) => panel.onkeydown({ key, target: w.document.activeElement, preventDefault() {}, stopPropagation() {}, ...extra });
  assert.equal(w.document.activeElement, input);
  assert.equal(input['aria-controls'], results.id);
  assert.equal(input['aria-describedby'], status.id);
  assert.deepEqual(search('  april  '), ['April']);
  assert.deepEqual(search('브라우저'), ['거래처 포털']);
  assert.deepEqual(search('결과'), ['담당자 답변']);
  assert.deepEqual(search('메모'), ['April', '메모 · 일정']);
  assert.deepEqual(search('browser'), []);
  assert.deepEqual(search('비공개'), []); assert.equal(status.textContent, '검색 결과 없음');
  key('Enter'); key('ArrowDown'); assert.equal(w.ids(), ''); assert.equal(w.document.activeElement, input);
  assert.deepEqual(search('부품재고'), ['담당자 답변', '메모 · 일정']); assert.equal(status.textContent, '2개');
  key('ArrowDown'); assert.equal(w.document.activeElement, rows[1]);
  key('Tab'); assert.equal(w.document.activeElement, rows[3]);
  key('ArrowDown'); assert.equal(w.document.activeElement, rows[1]);
  key('Tab', { shiftKey: true }); assert.equal(w.document.activeElement, input);
  assert.equal(search('').length, 4);
  search('확인'); key('Enter', { isComposing: true }); key('Enter', { keyCode: 229 }); key('Enter', { repeat: true });
  assert.equal(w.ids(), '');
  key('Enter'); assert.equal(w.ids(), 'a'); assert.equal(w.document.activeElement, w.dock.chip);
  assert.equal(w.says(), '닫은 카드 3개 다시 열기');
  w.key(); assert.equal(w.ids(), 'a b c d'); assert.deepEqual(w.notices, []);
});

test('같은 이름 두 장도 내용으로 구분하고 한글 조합을 마치는 Enter는 카드를 열지 않는다', () => {
  const w = desk(); w.add('a', 'b');
  for (const id of ['a', 'b']) Object.assign(w.cards.get(id), { title: '메모 · 일정', text: id === 'a' ? '수요일' : '목요일' });
  w.close('a'); w.close('b'); w.press();
  const panel = w.dock.panel, input = w.document.activeElement;
  const enter = () => panel.onkeydown({ key: 'Enter', target: input, preventDefault() {}, stopPropagation() {} });
  input.oncompositionstart(); input.value = '수요일'; input.oninput(); enter();
  w.key({ key: 'Escape', target: input }); assert.equal(w.dock.panel, panel);
  input.oncompositionend(); enter();
  assert.equal(w.ids(), ''); assert.equal(w.dock.panel, panel);
  w.key({ key: 'Escape', target: input }); assert.equal(w.document.activeElement, w.dock.chip);
  w.press(); assert.equal(w.dock.panel.children[1].children.filter(row => !row.hidden).length, 2);
});

test('검색 중 다른 단축키로 카드를 다시 열면 이미 연 카드가 목록에 남지 않는다', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd');
  for (const id of ['a', 'b', 'c', 'd']) w.close(id);
  w.press();
  const input = w.document.activeElement;
  input.value = '메모'; input.oninput();
  w.dock.panel.onkeydown({ key: 'ArrowDown', target: input, preventDefault() {}, stopPropagation() {} });
  w.key({ target: w.document.activeElement });
  assert.equal(w.ids(), 'd'); assert.equal(w.dock.panel, null);
  assert.equal(w.document.activeElement, w.dock.chip);
  w.press(); assert.deepEqual(w.dock.panel.children.filter(row => row._reopenRecord).map(row => row.title), ['메모 · c', '메모 · b', '메모 · a']);
});

test('여러 장 선택으로 서로 다른 때 닫은 카드만 골라 열고 나머지는 단축키로 연다', () => {
  const w = desk(); w.add('a', 'b', 'c'); w.close('a'); w.close('b'); w.close('c'); w.press();
  const panel = w.dock.panel, [c, b, a, actions] = panel.children, [mode, apply] = actions.children;
  const key = key => panel.onkeydown({ key, target: w.document.activeElement, preventDefault() {}, stopPropagation() {} });
  assert.equal(mode.children[0], '여러 장 선택');
  const synthetic = { isTrusted: false, stopPropagation() {} };
  mode.onclick(synthetic); assert.equal(c['aria-pressed'], undefined);
  key('End'); key('Tab'); assert.equal(w.document.activeElement, mode);
  mode.click(); assert.equal(w.document.activeElement, c);
  assert.equal(apply.disabled, true); apply.click(); assert.equal(w.dock.panel, panel);
  c.click(); b.click(); b.click(); a.click();
  b.onclick(synthetic); apply.onclick(synthetic);
  assert.deepEqual([c, b, a].map(row => row['aria-pressed']), ['true', 'false', 'true']);
  assert.equal(c['aria-label'], c.title);
  assert.equal(w.ids(), ''); assert.equal(apply.disabled, false);
  assert.equal(apply.textContent, '2장 다시 열기');
  key('End'); assert.equal(w.document.activeElement, apply);
  apply.click(); assert.equal(w.ids(), 'a c'); assert.equal(w.dock.panel, null);
  assert.equal(w.document.activeElement, w.dock.chip);
  assert.equal(w.says(), '메모 · b 다시 열기');
  w.key(); assert.equal(w.ids(), 'a b c'); assert.deepEqual(w.notices, []);
});

test('검색으로 가려진 선택은 지우고 같은 이름이어도 화면에서 고른 기록만 연다', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd');
  for (const id of ['a', 'b', 'c', 'd']) Object.assign(w.cards.get(id), { title: '일정', text: id === 'b' || id === 'd' ? '월요일' : '화요일' });
  w.close('a'); w.close('b', 'c', 'd'); w.press();
  const panel = w.dock.panel, [bar, results, group, actions] = panel.children, [input] = bar.children;
  const [mode, apply] = actions.children, [d, c, b] = results.children;
  const search = text => { input.value = text; input.oninput(); };
  mode.click(); assert.equal(group.hidden, true); group.click();
  c.click(); b.click(); search('월요일'); assert.equal(c['aria-pressed'], 'false');
  assert.equal(apply.textContent, '1장 다시 열기');
  search(''); assert.equal(c['aria-pressed'], 'false'); assert.equal(group.hidden, true);
  search('없음'); assert.equal(apply.disabled, true); apply.click(); assert.equal(w.ids(), '');
  search('월요일');
  panel.onkeydown({ key: 'Enter', target: input, preventDefault() {}, stopPropagation() {} });
  assert.equal(d['aria-pressed'], 'true'); assert.equal(w.ids(), '');
  b.click(); apply.click(); assert.equal(w.ids(), 'b d');
  w.key(); assert.equal(w.ids(), 'b c d'); assert.deepEqual(w.notices, []);
});

test('선택 취소와 Escape는 복원하지 않고 이전 선택을 버린다', () => {
  const w = desk(); w.add('a', 'b'); w.close('a', 'b'); w.press();
  const [b, a, group, actions] = w.dock.panel.children, [mode, apply] = actions.children;
  mode.click(); a.click(); mode.click();
  assert.equal(w.ids(), ''); assert.equal(apply.hidden, true); assert.equal(group.hidden, false);
  assert.equal(mode.textContent, '여러 장 선택');
  assert.equal(a['aria-label'], '메모 · a 다시 열기'); assert.equal(a['aria-pressed'], undefined);
  mode.click(); assert.equal(apply.disabled, true); b.click();
  w.key({ key: 'Escape' }); assert.equal(w.document.activeElement, w.dock.chip);
  w.press(); apply.click(); assert.equal(w.ids(), '');
  w.pick(1); assert.equal(w.ids(), 'a');
});

test('⌘Z after the button brings back the one closed before it, and ⇧⌘Z closes them again in the order they were closed', () => {
  const w = desk(); w.add('a', 'b'); w.close('a'); w.close('b');
  w.press(); w.pick(0); assert.equal(w.ids(), 'b');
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
  w.press(); w.pick(0); assert.equal(w.ids(), 'b'); w.undo(); assert.equal(w.ids(), 'a b');
  const v = desk(); v.add('a'); v.close('a'); v.opens('b'); v.close('b'); v.undo(); assert.equal(v.ids(), 'b');
  v.close('b'); v.press(); v.pick(0); assert.equal(v.ids(), 'b'); v.undo(); assert.equal(v.ids(), 'a b');
  // Its opening was what ⌘Z took back.
  const u = desk(); u.add('a'); u.close('a'); u.opens('b'); u.undo(); assert.equal(u.ids(), ''); u.press(); u.pick(0); assert.equal(u.ids(), 'b'); u.undo(); assert.equal(u.ids(), 'a b');
  assert.deepEqual([...w.notices, ...v.notices, ...u.notices], []);
});

test('함께 닫은 카드 다시 열기는 검색 중에 숨기고 검색을 지우면 다시 쓸 수 있다', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd'); w.close('d'); w.close('a', 'b', 'c');
  w.press();
  const panel = w.dock.panel, [bar, results, group] = panel.children, input = bar.children[0];
  const key = key => panel.onkeydown({ key, target: w.document.activeElement, preventDefault() {}, stopPropagation() {} });
  assert.equal(group.children[0], '함께 닫은 카드 3개 다시 열기');
  input.value = '메모'; input.oninput();
  assert.equal(group.hidden, true);
  group.click(); assert.equal(w.ids(), '');
  key('End'); assert.equal(w.document.activeElement, input, 'the field keeps its editing keys');
  input.value = ''; input.oninput();
  key('ArrowDown'); assert.equal(w.document.activeElement, results.children[0]);
  key('End'); assert.equal(w.document.activeElement, group);
  key('Home'); assert.equal(w.document.activeElement, results.children[0]);
  key('End'); w.document.activeElement.click();
  assert.equal(w.ids(), 'a b c');
  assert.equal(w.says(), '메모 · d 다시 열기');
  assert.equal(w.dock.panel, null);
  assert.equal(w.document.activeElement, w.dock.chip);
  w.undo(); assert.equal(w.ids(), 'a b c d');
  w.redo(); w.redo(); assert.equal(w.ids(), '');
  assert.deepEqual(w.notices, []);
});

test('두 장을 함께 닫은 뒤 한 장만 고르면 남은 카드 한 장도 다시 열 수 있다', () => {
  const w = desk(); w.add('a', 'b'); w.close('a', 'b'); w.press();
  const group = w.dock.panel.children.find(child => child.class === 'egd-reopen-batch');
  assert.equal(group.children[0], '함께 닫은 카드 2개 다시 열기');
  w.pick(0); assert.equal(w.ids(), 'b');
  group.click(); assert.equal(w.ids(), 'b', 'a detached control cannot bring other cards back');
  w.press(); assert.equal(w.ids(), 'a b');
  assert.deepEqual(w.notices, []);
});

test('cards closed by one press count as one, for the words and for the keys', () => {
  const w = desk(); w.add('a', 'b', 'c', 'd'); w.close('d'); w.close('a', 'b', 'c');
  assert.equal(w.says(), '닫은 카드 4개 다시 열기');
  w.key(); assert.equal(w.ids(), 'a b c'); assert.equal(w.says(), '메모 · d 다시 열기');
  w.undo(); assert.equal(w.ids(), 'a b c d'); w.redo(); assert.equal(w.ids(), 'a b c'); w.redo(); assert.equal(w.ids(), '');
  w.undo(); assert.equal(w.ids(), 'a b c'); assert.deepEqual(w.notices, []);
});

test('the button stays for as long as something is closed: after eight seconds it only takes up less room, and it goes with the last', () => {
  const w = desk(); w.add('a', 'b', 'c'); w.close('a'); w.close('b'); w.close('c');
  const chip = w.dock.chip; w.expire(); assert.equal(w.dock.chip, chip); assert.ok(w.rests());
  assert.equal(chip.title, '닫은 카드 3개 다시 열기');
  w.press(); w.pick(0); assert.equal(w.ids(), 'c'); assert.equal(w.dock.chip, chip); assert.equal(w.rests(), false, 'the updated count is lit for eight seconds'); assert.equal(w.document.activeElement, chip);
  w.document.activeElement = w.viewport;
  assert.equal([...w.timers.values()].filter(item => item.ms === 8000).length, 1, 'one clock, begun anew');
  // A hand or the focus on it at the end of the eight seconds keeps it as it is until it leaves.
  chip.hover = true; w.expire(); assert.equal(w.rests(), false); chip.on.pointerleave({ type: 'pointerleave' }); assert.ok(w.rests()); chip.hover = false;
  w.press(0); w.pick(0); assert.equal(w.document.activeElement, chip); assert.equal(w.says(), '메모 · a 다시 열기');
  w.expire(); assert.equal(w.rests(), false); chip.on.blur({ type: 'blur' }); assert.ok(w.rests()); w.document.activeElement = null;
  w.key(); assert.equal(w.ids(), 'a b c'); assert.equal(w.dock.chip, null, 'nothing is closed any more'); assert.deepEqual(w.notices, []);
});

test('a conversation opened again another way is not what the button says, nor is another card brought back under its name', () => {
  const w = desk(); w.add('a'); w.chat('b', '견적 상담'); w.close('a'); w.close('b'); assert.equal(w.says(), '닫은 카드 2개 다시 열기');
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

test('a long reopen name wraps and the name stays visible at rest', async (t) => {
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
      await session.setViewport(1280, 800);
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
    assert.ok(one.chip.height >= 28 && one.chip.bottom <= one.dock.top, `over the Dock, ${where}`);
    assert.ok(one.chip.left >= 0 && one.chip.right <= one.dock.right + 1, `inside the window, ${where}`);
    assert.ok(!one.again.cut && one.again.left > one.chip.left && one.again.right < one.chip.right && one.again.height < 24, `what it does is read in full, ${where}`);
  }
  assert.equal(seen.rest.name.width, seen.short.name.width); assert.equal(seen.rest.shadow, 'none'); assert.notEqual(seen.rest.color, seen.short.color);
  assert.ok(seen.rest.chip.width === seen.short.chip.width && Math.abs(seen.rest.chip.right - seen.short.chip.right) < 1 && seen.rest.chip.top === seen.short.chip.top, 'same size and position at rest');
  assert.equal(seen.short.name.cut, false); assert.equal(seen.long.name.cut, false); assert.ok(seen.long.name.height > seen.short.name.height); assert.ok(seen.long.name.right <= seen.long.again.left);
});

test('a named reopen button never hides its name when it comes to rest', () => {
  const css = read('CSS/eg-desk-surface.uc.css');
  assert.doesNotMatch(css, /\.egd-reopen-chip-rest[^\n]*> \.egd-reopen-chip-name \{ display: none;/);
  assert.match(css, /\.egd-reopen-chip-name \{[^}]*overflow-wrap: anywhere;/);
});

test('브라우저가 겹쳐도 다시 열기 단추의 위, 가운데, 아래를 누르면 닫은 카드 목록이 열린다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-reopen-overlap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'overlap.html');
  fs.writeFileSync(file, `<!doctype html><html class="egd-design-virtual"><meta charset="utf-8">
    <style>${read('CSS/eg-desk-surface.uc.css')}</style>
    <body><div id="egd-canvas-viewport"><div id="egd-canvas-layer" style="transform:translate(217px,106px) scale(.76)">
      <div class="egd-canvas-card egd-browser-card egd-entity-active" style="left:0;top:0;width:1280px;height:778px">
        <div style="height:66px">EG-Desk</div><div class="egd-card-body">
          <iframe style="border:0;width:100%;height:100%" srcdoc="<body style='background:#dbe7ee'></body>"></iframe>
        </div>
      </div>
    </div></div>
    <div id="egd-dock" class="egd-edge egd-frosted" style="width:354px"><div class="egd-dock-group">
      ${['대화', '새 메모', '브라우저', '↖', '✥', '+'].map(label => `<button class="egd-dock-btn" style="width:auto;min-width:38px;white-space:nowrap;padding:0 10px">${label}</button>`).join('')}
    </div></div></body></html>`);
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(1280, 776);
      await session.navigate(`file://${file}`);
      await session.exec(`
        const state = {}, designVirtualWatch = { isOn: () => true };
        const serializeCardState = card => ({ id: card.id, type: 'memo' }), focusSwitcherCardTitle = card => card.id;
        ${cut('  function el(tag, props', '  function normalizeSourcePart(')}
        ${cut('  // EGD-DESIGN-V9-REOPEN-JS-BEGIN', '  // EGD-DESIGN-V9-REOPEN-JS-END')}
        bridgeReopenClosedField({ capabilities: { reopenClosed: true } });
        for (const id of ['견적', '일정']) {
          const card = el('div', { id, class: 'egd-canvas-card' });
          reopenPersonClose(card, () => reopenKeep(card));
        }
      `);
      // The page ends halfway down the button, then covers its whole footprint.
      for (const height of [778, 830]) {
        const points = await session.call(height => {
          document.querySelector('.egd-browser-card').style.height = height + 'px';
          const chip = document.querySelector('.egd-reopen-chip'), box = chip.getBoundingClientRect();
          const x = Math.round(box.left + box.width / 2);
          return [box.top + 2, box.top + box.height / 2, box.bottom - 2].map(Math.round).map(y => ({
            x, y, hit: chip.contains(document.elementFromPoint(x, y)),
            over: document.elementsFromPoint(x, y).includes(document.querySelector('iframe')),
          }));
        }, height);
        assert.equal(points[0].over, true, JSON.stringify(points));
        assert.equal(points[2].over, height === 830, JSON.stringify(points));
        if (height === 830) assert.ok(points[1].over, JSON.stringify(points));
        for (const { x, y, hit } of points) {
          assert.ok(hit, JSON.stringify(points));
          await session.send('WebDriver:PerformActions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions: [
            { type: 'pointerMove', origin: 'viewport', x, y, duration: 0 }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 },
          ] }] });
          assert.deepEqual(await session.call(() => [...document.querySelectorAll('#egd-reopen-list .egd-reopen-row')].map(row => {
            const box = row.getBoundingClientRect();
            return row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)) && row.title;
          })), ['일정', '견적']);
          await session.pressKey('Escape');
          assert.equal(await session.eval("!!document.getElementById('egd-reopen-list')"), false);
        }
      }
    }, { prefix: 'egdesk-reopen-overlap-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
});

test('좁은 폭에서도 긴 이름을 고르고 키보드로 선택한 두 장만 연다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-reopen-pick-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'pick.html');
  fs.writeFileSync(file, `<!doctype html><html class="egd-design-virtual"><meta charset="utf-8">
    <style>${read('CSS/eg-desk-surface.uc.css')}</style>
    <style>html,body{margin:0;height:100%}</style><body><div id="egd-dock" class="egd-edge egd-frosted" style="width:212px">
    <div class="egd-dock-group egd-dock-left">${'<button class="egd-dock-btn" style="width:60px">메모</button>'.repeat(3)}</div>
    <div class="egd-dock-group egd-dock-center">${'<button class="egd-dock-btn">+</button>'.repeat(3)}</div>
    <button class="egd-dock-btn egd-reopen-chip">닫은 카드 8개 다시 열기</button></div></body></html>`);
  try {
    await withHeadlessGecko(async session => {
      await session.setViewport(500, 560);
      await session.navigate(`file://${file}`);
      await session.exec(`
        ${cut('  function el(tag, props', '  function normalizeSourcePart(')}
        ${cut('  function reopenClosePanel(', '  // One came back:')}
        const records = Array.from({ length: 8 }, (_, id) => ({ id }));
        const reopenSession = { chip: document.querySelector('.egd-reopen-chip'), batches: [],
          names: new Map(records.map(r => [r, '긴이름'.repeat(10) + r.id])) };
        window.openedIds = [];
        const reopenNewest = (_, record) => window.openedIds.push(record.id);
        reopenChoose(reopenSession, records);
      `);
      const press = async (...keys) => { for (const key of keys) await session.pressKey(key); };
      const end = '\uE010'; // WebDriver End
      await press('ArrowDown', end, 'Tab', 'Enter', ' ', 'ArrowDown', 'ArrowDown', 'Enter', end);
      const seen = await session.call(() => {
        const panel = document.getElementById('egd-reopen-list');
        const box = panel.getBoundingClientRect();
        const actions = [...panel.querySelectorAll('.egd-reopen-actions button')].map(button => {
          const r = button.getBoundingClientRect();
          return button.scrollWidth <= button.clientWidth + 1 && button === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        });
        const dock = document.getElementById('egd-dock'), left = dock.querySelector('.egd-dock-left');
        left.scrollLeft = 30;
        return { scroll: left.scrollLeft > 0 && dock.scrollWidth <= dock.clientWidth + 1, inside: box.left >= 0 && box.right <= innerWidth && panel.scrollWidth <= panel.clientWidth + 1,
          actions, focus: document.activeElement.textContent, opened: window.openedIds };
      });
      assert.deepEqual(seen, { scroll: true, inside: true, actions: [true, true], focus: '2장 다시 열기', opened: [] });
      await press('Enter');
      assert.deepEqual(await session.eval('window.openedIds'), [7, 5]);
    }, { prefix: 'egdesk-reopen-pick-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
});
