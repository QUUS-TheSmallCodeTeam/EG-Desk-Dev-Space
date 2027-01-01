// What a card can do stands on the card: closing at the end of its head, the rest under the other button. The bar over the desk comes only where a head cannot help.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';
import { createEdgeContextBar } from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

const src = readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, from); return src.slice(a, b); };

test('막대는 머리에서 할 수 없을 때만 돕는다: 멀리 볼 때, 접었을 때, 머리가 없는 카드', () => {
  const held = (zoom, classes, has = '.egd-card-head-close') => new Function('state', `${cut('const headHoldsActions = (card)', 'state.edgeContextBar = mod')}\nreturn headHoldsActions;`)({ zoom })({
    classList: { contains: name => classes.includes(name) }, querySelector: selector => (selector === has ? {} : null) });
  for (const kind of ['egd-browser-card', 'egd-file-card', 'egd-memo-card', 'egd-widget-card', 'egd-result-card', 'egd-terminal-card']) {
    assert.equal(held(1, [kind]), true, kind);
    assert.equal(held(.5, [kind]), false, `${kind} 멀리서`);
    assert.equal(held(1, [kind, 'egd-card-collapsed']), false, `${kind} 접음`);
  }
  assert.equal(held(1, ['egd-widget-chromeless']), false, '머리 없는 그림판');
  assert.equal(held(1, ['egd-canvas-shape'], ''), false, '강조와 도형은 카드가 아니라 머리가 없다');
});

test('카드의 머리가 화면을 벗어난 동안에는 어느 카드든 막대가 돕고, 여러 장은 늘 뜬다', () => {
  const { doc, body, documentElement } = createStrictMockDom();
  documentElement.setAttribute('data-egd-edge-context-bar', '1');
  const watched = new Map();
  doc.defaultView = { IntersectionObserver: class { constructor(on) { this.on = on; }
    observe(node) { watched.set(node, (share, wide = 1) => this.on([{ target: node, isIntersecting: share * wide > 0, intersectionRect: { height: 30 * share, width: 300 * wide }, boundingClientRect: { height: 30, width: 300 } }])); } disconnect() {} } };
  const make = (id, ...parts) => { const card = doc.createElement('div'); card.id = id; card.className = `egd-canvas-card egd-${id}-card`; body.appendChild(card);
    for (const name of parts) { const part = doc.createElement('div'); part.className = name; card.appendChild(part); card[name] = part; } return card; };
  const TITLE = 'egd-desk-window-titlebar', ROW = 'egd-desk-window-toolbar';
  const web = make('browser', TITLE, ROW), long = make('file', TITLE), memo = make('memo', TITLE), chat = make('chat', TITLE);
  let chosen = [long], held = true;
  const bar = createEdgeContextBar({ document: doc, getSelectedCards: () => chosen, headHoldsActions: () => held });
  bar.sync();
  const up = () => !bar.getElement().hidden, look = (card, name, ...share) => watched.get(card[name])(...share);
  assert.equal(up(), false, '고르기만 해서는 뜨지 않는다');
  look(long, TITLE, 0); assert.equal(up(), true, '긴 카드를 내려 보면 닫기가 있는 머리가 없다');
  look(long, TITLE, 1, .3); assert.equal(up(), false, '옆으로 잘린 머리는 아직 눌린다');
  look(long, TITLE, 0); chosen = [web]; bar.sync(); assert.equal(up(), false, '다른 카드를 고르면 그 카드의 머리를 본다');
  look(web, ROW, 1); look(web, TITLE, .2); assert.equal(up(), true, '주소 줄만 남아도 닫기는 없다');
  assert.equal(bar.getElement().getAttribute('data-card-row-seen'), '1', '카드에 주소가 보이면 막대는 주소를 되풀이하지 않는다');
  look(web, ROW, 0); assert.equal(bar.getElement().getAttribute('data-card-row-seen'), null);
  look(web, TITLE, 1); assert.equal(up(), false);
  chosen = [memo]; bar.sync(); assert.equal(up(), false, '메모');
  chosen = [chat]; bar.sync(); assert.equal(watched.has(chat[TITLE]), false, '대화 카드는 보지 않는다');
  chosen = [memo]; held = false; bar.sync(); assert.equal(up(), true, '멀리 보면 돕는다');
  held = true; chosen = [web, memo]; bar.sync(); assert.equal(up(), true, '두 장');
  bar.destroy();
});

function menu({ boards = 1 } = {}) {
  const did = [];
  const card = (id, { memo = null, pin = true, fold = true, classes = [] } = {}) => ({ id, _memoRecord: memo, classList: { contains: name => classes.includes(name) },
    _deskWindowShell: { setCollapsed: value => did.push([id, 'fold', value]), requestClose: () => did.push([id, 'close']) },
    querySelector: selector => (selector.includes('dot-min') ? fold && {} : selector.includes('pin-side') ? pin && {} : selector.startsWith('.egd-memo-') ? memo && { click: () => did.push([id, selector]) } : {}) || null });
  const rows = new Function('state', 'reopenPersonClose', 'closeCanvasCard', 'toggleCardFocusView', 'pinCardToSideDock', 'chatListMenuRows', 'reopenTogether', 'recordFoldStep',
    `${cut('  const cardFold = card =>', '  // Rows of the room menu that stand')}\nreturn cardMenuRows;`)({ boards: { projections: Object.fromEntries(Array.from({ length: boards }, (_, i) => [i, {}])) }, toggleViewBoardMenu: one => did.push([one.id, 'board']) },
    (one, close) => { did.push([one.id, 'person']); close(); }, () => {}, one => did.push([one.id, 'focus']), one => did.push([one.id, 'side']), () => ['list'], run => run(), () => {});
  return { did, card, rows };
}

test('막대에 있던 일이 모두 카드의 메뉴에 있고, 닫은 카드는 되돌릴 수 있다', () => {
  const m = menu(), web = m.card('web'), rows = m.rows(web, [web]);
  assert.deepEqual(rows.map(row => row.label), ['집중 보기', '최소화', '사이드 패널에 고정', '소속 보드', '닫기']);
  rows.forEach(row => row.run());
  assert.deepEqual(m.did, [['web', 'focus'], ['web', 'fold', true], ['web', 'side'], ['web', 'board'], ['web', 'person'], ['web', 'close']]);
  const none = menu({ boards: 0 });
  assert.deepEqual(none.rows(none.card('x', { pin: false, fold: false })).map(row => row.label), ['집중 보기', '닫기'], '할 수 없는 일은 적지 않는다');
  const shared = m.card('shared'), find = shared.querySelector;
  shared.querySelector = selector => (selector === '.egd-desk-window-board-menu:not([hidden])' ? null : find(selector));
  assert.equal(m.rows(shared).some(row => row.label === '소속 보드'), false, '사람과 공유한 카드는 보드 단추를 숨긴다: 눌러도 바뀌지 않는다');
  assert.deepEqual(m.rows(m.card('folded', { classes: ['egd-card-collapsed'] })), [], '접은 카드는 막대가 돕는다');
  assert.deepEqual(m.rows(m.card('chat', { classes: ['egd-chat-card'] })).map(row => row.label || row), ['list', '닫기'], '대화 카드는 제 줄 뒤에 닫기');
});

test('메모의 연결과 펼치기는 메뉴에 있고, 하던 단추를 그대로 누른다', () => {
  const m = menu(), one = m.card('memo', { memo: { expanded: false } });
  const rows = m.rows(one);
  assert.deepEqual(rows.map(row => row.label), ['집중 보기', '최소화', '사이드 패널에 고정', '펼치기', '연결…', '소속 보드', '닫기']);
  rows[3].run(); rows[4].run();
  assert.deepEqual(m.did, [['memo', '.egd-memo-toggle'], ['memo', '.egd-memo-links']]);
  assert.equal(m.rows(m.card('open', { memo: { expanded: true } }))[3].label, '접기');
});

test('여러 장을 골랐으면 고른 카드 모두에게 한다', () => {
  const m = menu(), a = m.card('a'), b = m.card('b', { classes: ['egd-chat-card'] }), other = m.card('other');
  const rows = m.rows(a, [a, b]);
  assert.deepEqual(rows.map(row => row.label), ['선택 2개 최소화', '선택 2개 사이드 패널에 고정', '선택 2개 닫기']);
  rows[0].run(); rows[2].run();
  assert.deepEqual(m.did, [['a', 'fold', true], ['b', 'fold', true], ['a', 'person'], ['a', 'close'], ['b', 'person'], ['b', 'close']]);
  assert.equal(m.rows(other, [a, b])[0].label, '집중 보기', '고르지 않은 카드의 메뉴는 그 카드의 것');
});

test('여럿의 줄에 적힌 수는 실제로 바뀌는 카드의 수다', () => {
  const m = menu(), a = m.card('a'), settings = m.card('settings', { pin: false }), folded = m.card('folded', { classes: ['egd-card-collapsed'] }), brief = m.card('brief', { pin: false, fold: false });
  const rows = m.rows(a, [a, settings, folded, brief]);
  assert.deepEqual(rows.map(row => row.label), ['선택 2개 최소화', '선택 2개 사이드 패널에 고정', '선택 4개 닫기']);
  rows[0].run(); rows[1].run();
  assert.deepEqual(m.did, [['a', 'fold', true], ['settings', 'fold', true], ['a', 'side'], ['folded', 'side']]);
});

test('모든 카드의 머리 끝에 닫기가 있고, 사이드 패널과 접은 카드와 크게 본 카드에서는 비킨다', () => {
  assert.equal(src.split('cardHeadCloseButton(').length - 1, 3, '카드 틀, 설정 카드, 만드는 곳');
  assert.match(css, /#egd-canvas-layer > \.egd-canvas-card:not\(\.egd-card-collapsed, \.egd-card-fullscreen, \.egd-side-dock-card\) > \.egd-card-header > \.egd-desk-window-titlebar > \.egd-card-head-close \{ display: inline-flex;/);
  // The look gives every close button of this kind a display of its own (three classes deep); what hides it must weigh more, or a folded card keeps its close.
  assert.match(css, /^:root\.egd-design-virtual \.egd-card-head-close\.egd-card-head-close \{ display: none; \}$/m);
  // Written after the marker: the lines before it are the base's, byte for byte (egdesk-round-m-off-path, egdesk-css-token-audit-1216).
  assert.match(css.slice(css.indexOf('EGD-DESIGN-VIRTUAL-BEGIN')), /^:root:not\(\.egd-design-virtual\) \.egd-card-head-close \{ display: none; \}$/m, '옛 모습에는 이 단추가 없다');
});

test('닫기 단추의 말풍선과 화면 낭독기 이름에 카드 종류가 나온다', () => {
  const close = new Function('el', 'deskIcon', `${cut('  function cardHeadCloseButton(', '  const cardFold')}; return cardHeadCloseButton;`)(
    (_tag, props) => props, () => null);
  for (const title of ['메모 닫기', '웹 카드 닫기', '파일 닫기', '표 닫기', '기억 지도 닫기']) {
    const button = close(() => {}, title);
    assert.equal(button.title, title);
    assert.equal(button['aria-label'], title);
    assert.equal(button.data.testid, 'card-head-close');
  }
});

test('집중 보기의 머리에는 보드에 넣는 단추가 남는다: 그때는 메뉴가 없다', () => {
  const hides = css.split('\n').filter(line => line.includes('.egd-desk-window-board-menu') && line.includes('data-egd-edge-context-bar="1"') && line.includes('> .egd-card-header .egd-desk-window-board-menu'));
  assert.equal(hides.length, 2);
  for (const line of hides) assert.match(line, /:not\([^)]*\.egd-card-fullscreen\)/);
});

test('막 놓은 빈 메모에서 ⌘Z는 메모를 거두고, 글을 쓴 적이 있으면 글부터 되돌린다', () => {
  const memo = { contains: node => node.matches('.egd-memo-text') }, text = { value: '', editor: { canUndo: false }, matches: s => s === '.egd-memo-text', closest: () => null };
  const has = (step, active = text) => new Function('document', 'history', `${cut('    const closeDockHasFocus = redo => {', '    const applyHistoryStep =')}\nreturn closeDockHasFocus(false);`)({ activeElement: active }, { top: () => step });
  const opened = { label: 'open-card', token: { view: { deref: () => memo } } };
  assert.equal(has(opened), true);
  assert.equal(has(opened, { ...text, value: '내일' }), false, '쓴 글이 있다');
  assert.equal(has(opened, { ...text, editor: { canUndo: true } }), false, '쓰고 지운 글이 있다');
  assert.equal(has(opened, { ...text, editor: { canUndo: false, canRedo: true } }), false, '⌘Z로 다 되돌린 글이 ⌘⇧Z를 기다린다');
  // 메모는 제 걸음으로 글을 되돌리고, 그 뒤에는 편집기의 역사가 비어 있다.
  const steps = (undo, redo) => ({ getControllerForCommand: name => ({ isCommandEnabled: asked => asked === name && (name === 'cmd_undo' ? undo : redo) }) });
  assert.equal(has(opened, { ...text, controllers: steps(false, true) }), false, '⌘Z로 다 되돌린 글이 메모의 역사에 남아 있다');
  assert.equal(has(opened, { ...text, controllers: steps(true, false) }), false, '쓰고 지운 글이 메모의 역사에 남아 있다');
  assert.equal(has(opened, { ...text, controllers: steps(false, false) }), true, '메모에 아무것도 쓴 적이 없다');
  assert.equal(has({ label: 'open-card', token: { view: { deref: () => ({ contains: () => false }) } } }), false, '마지막에 연 것이 다른 카드다');
  assert.equal(has({ label: 'move', token: null }), false, '그 뒤에 다른 일을 했다');
});

function tools() {
  const box = (left, top, width, height) => ({ left, top, right: left + width, bottom: top + height, width, height });
  const node = (r, more = {}) => ({ isConnected: true, hidden: false, dataset: {}, getBoundingClientRect: () => box(...r), getAttribute: () => null, ...more });
  const parts = { 'egd-desk-rail': node([0, 0, 1440, 52]), 'egd-preset-bag': node([14, 79, 84, 182]), 'egd-dock': node([549, 843, 342, 44]), 'egd-zoom-indicator': node([15, 846, 155, 40]) };
  let cards = [];
  const window = { innerWidth: 1440, innerHeight: 900 }, bar = { isConnected: true, hidden: false, dataset: {}, setAttribute() {}, style: { setProperty() {}, removeProperty() {} }, _setCompact(on) { bar.folded = on; } };
  const document = { documentElement: { getAttribute: () => null, classList: { contains: () => false } }, getElementById: id => parts[id] || null, querySelectorAll: q => (q.includes('.egd-canvas-card:not') ? cards : []) };
  const sync = new Function('bar', 'window', 'document', 'getComputedStyle', 'state', `${cut('    const syncDesignBarClearance = () => {', '    let designBarClearanceRaf = 0;')}\nreturn syncDesignBarClearance;`)(bar, window, document, () => ({ display: 'flex', visibility: 'visible', opacity: '1' }), { zoom: 1 });
  const card = (r, { chosen = false, buttons = [], asks = [], dots = [], pages = [] } = {}) => node(r, { classList: { contains: name => chosen && name === 'egd-entity-active' }, querySelectorAll: q => (q.startsWith(':is(button') ? [...buttons, ...(q.endsWith(':not(.egd-desk-port)') ? [] : dots), ...(/, browser, iframe\)/.test(q) ? pages : [])] : asks).map(b => node(b)) });
  return { window, bar, card, at(...next) { cards = next; sync(); return bar.dataset.egdAvoid || 'home'; } };
}

test('도구는 늘 한자리에 있고, 고른 카드의 단추나 승인 단추를 덮을 때만 비킨다', () => {
  const t = tools(), under = [1100, 500, 330, 390], send = [1380, 850, 30, 30];
  for (const cards of [[], [t.card([1200, 300, 200, 300])], [t.card([200, 60, 1230, 700])], [t.card(under, { buttons: [send] })]]) assert.equal(t.at(...cards), 'bottom-row');
  assert.equal(t.bar.folded, false);
  assert.equal(t.at(t.card(under, { chosen: true, buttons: [[1120, 520, 30, 30]] })), 'bottom-row', '고른 카드가 밑에 있어도 단추를 덮지 않으면 그대로');
  assert.notEqual(t.at(t.card(under, { chosen: true, buttons: [send] })), 'bottom-row', '고른 대화의 보내기를 덮는다');
  assert.equal(t.at(t.card(under, { chosen: true, dots: [send] })), 'bottom-row', '카드 둘레의 연결 점은 단추로 치지 않는다');
  const page = [1100, 560, 330, 330];
  assert.notEqual(t.at(t.card(under, { chosen: true, pages: [page] })), 'bottom-row', '고른 웹 카드와 터미널은 안이 다 누르는 곳이다');
  assert.equal(t.at(t.card(under, { pages: [page] })), 'bottom-row', '고르지 않은 웹 카드는 밑으로 지나간다');
  assert.equal(t.at(t.card([700, 100, 330, 700], { chosen: true, pages: [[700, 160, 330, 640]] })), 'bottom-row', '겹치지 않으면 그대로');
  assert.equal(t.at(t.card(under, { buttons: [send] })), 'bottom-row', '손을 떼면 제자리로');
  assert.notEqual(t.at(t.card(under, { asks: [send] })), 'bottom-row', '고르지 않았어도 승인을 기다리는 단추');
  t.window.innerWidth = 1000;
  assert.equal(t.at(), 'home', '아래 줄에 자리가 없는 좁은 창');
});

test('카드를 고르거나 놓으면 도구 자리를 다시 잰다', () => {
  let chosen = false;
  const card = { id: 'a', hidden: false, style: {}, dataset: {}, classList: { contains: name => name === 'egd-canvas-card' || (chosen && name === 'egd-entity-selected') } };
  const document = { documentElement: { className: '' }, getElementById: id => (id === 'egd-canvas-layer' ? { children: [card], querySelectorAll: () => [] } : null) };
  const sign = new Function('window', 'state', 'document', `${cut('    const computeDesignBarLayoutSignature = () => {', '    const runDesignBarClearanceNow =')}\nreturn computeDesignBarLayoutSignature;`)({ innerWidth: 1440, innerHeight: 900 }, { zoom: 1 }, document);
  const before = sign();
  assert.equal(sign(), before);
  chosen = true;
  assert.notEqual(sign(), before);
});

test('녹화하는 얼굴과 단축키 표시는 도구 줄보다 위에 뜬다', () => {
  for (const id of ['egd-recording-camera-hud', 'egd-keycast-hud']) assert.match(css, new RegExp(`:root\\.egd-design-virtual #${id} \\{\\n  position: fixed;\\n  right: \\d+px;\\n  bottom: 72px;`), id);
});
