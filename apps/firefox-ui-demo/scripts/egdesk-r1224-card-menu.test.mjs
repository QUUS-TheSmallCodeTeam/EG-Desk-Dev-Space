// The menu under the other button speaks of what was pressed, in short groups, with closing last. What is done to the Desk stands on the empty Desk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

const src = readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, from); return src.slice(a, b); };

function desk({ boards = 0, groups = [], snap = true, undo = true, redo = false } = {}) {
  const did = [], cards = [];
  const card = (id, { memo = null, pin = true, classes = [] } = {}) => {
    const node = { id, isConnected: true, _memoRecord: memo, classList: { contains: name => name === 'egd-canvas-card' || classes.includes(name) }, focus() {},
      _deskWindowShell: { setCollapsed: () => did.push('fold'), requestClose: () => did.push('close') },
      querySelector: q => (q.includes('dot-min') ? {} : q.includes('pin-side') ? pin && {} : q.startsWith('.egd-memo-') ? memo && { click() {} } : q === '.head' ? null : {}) || null };
    cards.push(node);
    return node;
  };
  const el = (tag, attrs, ...kids) => ({ tag, attrs, kids, disabled: attrs?.disabled === 'true', isConnected: true, focus() {}, remove() {}, contains: () => false, addEventListener() {} });
  let chosen = [];
  const scope = {
    el, CanvasLayout, registerEscapeLayer() {}, placementDialog: null, selectedCards: () => chosen, isCardFullscreen: () => false,
    selectedGroupMembers: () => ({ groupIds: groups.length && chosen.length > 1 ? ['g'] : [], viewIds: groups.length ? [] : chosen.map(one => one.id) }),
    state: { canvasGroups: groups, activeEntityId: null, canvasSnapEnabled: snap, setCanvasSnapEnabled: on => did.push(['snap', on]), codex: { hudView: 'list' },
      boards: { projections: Object.fromEntries(Array.from({ length: boards }, (_, i) => [i, {}])) }, cardDragToChat: { canAttach: one => !one.classList.contains('egd-chat-card') } },
    ViewportExtras: { snapToggleView: on => ({ menuLabel: on ? '격자 맞춤 끄기' : '격자 맞춤 켜기', menuTitle: '' }) },
    history: { canUndo: () => undo, canRedo: () => redo }, HEADER_SELECTOR: '.head', viewport: { focus() {} },
    window: { innerWidth: 1440, innerHeight: 900, addEventListener() {}, removeEventListener() {} },
    document: { activeElement: null, documentElement: { appendChild() {} }, querySelector: () => null }, getComputedStyle: () => ({}),
    editEntityFrame() {}, arrangeSelection() {}, createNewAgenda() {}, groupSelection() {}, openGroupEditor() {}, ungroupSelection() {}, openPlacementDialog() {}, undoLayout: () => did.push('undo'), redoLayout() {}, closePlacementDialog() {},
    reopenPersonClose: (one, close) => close(), closeCanvasCard() {}, toggleCardFocusView() {}, pinCardToSideDock() {},
    chatListMenuRows: () => ['집중 보기', '최소화', '사이드 패널에 고정'].map(label => ({ label, title: label, testid: label, run() {} })),
  };
  const open = new Function(...Object.keys(scope), `${cut('  const cardFold = card =>', '  // Rows of the room menu that stand')}
${cut('    let placementMenu = null;', "    window.addEventListener('contextmenu', ev => {")}\nreturn openPlacementMenu;`)(...Object.values(scope));
  // '-' is the thin line between two groups.
  const words = (pressed, picked = pressed ? [pressed] : [], frame = null) => { chosen = picked; return (open(10, 10, pressed, frame)?.kids || []).map(kid => (kid.attrs.role === 'separator' ? '-' : kid.kids[0])).join(' '); };
  return { did, card, words, open: (pressed, picked, frame = null) => { chosen = picked; return open(10, 10, pressed, frame); } };
}

test('카드 하나의 차림표는 그 카드의 일만 묶음으로 나누어 적고, 닫기가 맨 아래에 있다', () => {
  const d = desk({ boards: 1 });
  assert.equal(d.words(d.card('memo', { memo: { expanded: false } })), '집중 보기 최소화 사이드 패널에 고정 펼치기 - 연결… 소속 보드 대화에 첨부 - 이동… 크기… - 닫기');
  const none = desk();
  for (const kind of ['web', 'file', 'chart']) assert.equal(none.words(none.card(kind)), '집중 보기 최소화 사이드 패널에 고정 - 대화에 첨부 - 이동… 크기… - 닫기', kind);
  assert.equal(none.words(none.card('chat', { classes: ['egd-chat-card'] })), '집중 보기 최소화 사이드 패널에 고정 - 이동… 크기… - 닫기');
  assert.equal(none.words(none.card('folded', { classes: ['egd-card-collapsed'] })), '대화에 첨부 - 이동… 크기…', '접은 카드의 나머지는 막대에 있다');
});

test('여럿을 고르면 여럿에게 하는 일이 먼저 나온다', () => {
  const d = desk(), a = d.card('a'), b = d.card('b');
  assert.equal(d.words(a, [a, b]), '선택 2개 겹침 없이 정리 그룹으로 묶기 - 선택 2개 최소화 선택 2개 사이드 패널에 고정 - 대화에 첨부 보드로 저장 - 이동… 크기… - 선택 2개 닫기');
  const g = desk({ groups: [{ id: 'g' }] }), c = g.card('c'), e = g.card('e');
  assert.match(g.words(c, [c, e]), /^선택 2개 겹침 없이 정리 그룹 해제 상위 그룹… - /);
});

test('묶인 메모를 누르면 묶음의 일과 함께 그 메모의 펼치기와 연결도 나온다', () => {
  const d = desk({ boards: 1, groups: [{ id: 'g', viewIds: ['memo', 'web'], groupIds: [] }] }), memo = d.card('memo', { memo: { expanded: false } }), web = d.card('web'), other = d.card('other');
  assert.equal(d.words(memo, [memo, web]), '선택 2개 겹침 없이 정리 그룹 해제 상위 그룹… - 집중 보기 펼치기 선택 2개 최소화 선택 2개 사이드 패널에 고정 - 연결… 소속 보드 대화에 첨부 보드로 저장 - 이동… 크기… - 선택 2개 닫기');
  assert.doesNotMatch(d.words(memo, [memo, web, other]), / 집중 보기| 펼치기|연결…/, '손으로 고른 여럿은 여럿의 일만');
  assert.doesNotMatch(d.words(null, [memo, web]), / 집중 보기| 펼치기|연결…/, '빈 책상은 카드 하나를 누른 것이 아니다');
});

test('책상의 일은 빈 책상을 눌렀을 때 나오고, 할 수 없는 되돌리기는 적지 않는다', () => {
  const d = desk({ snap: false, redo: true });
  assert.equal(d.words(null), '격자 맞춤 켜기 배치 되돌리기 배치 다시 실행');
  const one = d.card('a'), two = d.card('b');
  assert.equal(d.words(null, [one]), '격자 맞춤 켜기 배치 되돌리기 배치 다시 실행', '골라 둔 카드 하나는 누른 것이 아니다');
  assert.equal(desk({ undo: false }).words(null), '격자 맞춤 끄기');
  assert.match(desk({ undo: false, groups: [{ id: 'g' }] }).words(null), /^상위 그룹… - 격자 맞춤 끄기$/);
  assert.match(d.words(null, [one, two]), /^선택 2개 겹침 없이 정리 그룹으로 묶기 - .* - 보드로 저장 - 격자 맞춤 켜기 배치 되돌리기 배치 다시 실행 - 선택 2개 닫기$/);
  d.open(null, []).kids[0].attrs.onclick({ stopPropagation() {} });
  assert.deepEqual(d.did, [['snap', true]]);
});

test('카드를 여럿 골라 두었어도 책상의 일은 책상의 일이라고 줄마다 말한다', () => {
  const ofDesk = (d, ...pressed) => { const menu = d.open(...pressed); return menu.kids.filter(kid => menu.attrs.data.ofDesk || kid.attrs.data?.ofDesk).map(kid => kid.kids[0]).filter(Boolean); };
  const d = desk({ redo: true, groups: [{ id: 'g' }] }), one = d.card('a'), two = d.card('b'), own = ['상위 그룹…', '격자 맞춤 끄기', '배치 되돌리기', '배치 다시 실행'];
  assert.deepEqual(ofDesk(d, null, []), own);
  assert.deepEqual(ofDesk(d, null, [one]), own, '골라 둔 카드 하나가 있어도 같다');
  assert.deepEqual(ofDesk(d, null, [one, two]), own, '함께 고른 여럿에게 하는 일은 아니다');
  assert.deepEqual([ofDesk(d, one, [one]), ofDesk(d, one, [one, two])], [[], ['상위 그룹…']], '카드의 차림표');
  assert.deepEqual(ofDesk(d, null, [one], 'f1'), ['그룹 해제'], '묶음의 차림표');
});

test('묶음의 빈 곳에는 그 묶음의 일만 있다', () => {
  assert.equal(desk().words(null, [], 'f1'), '그룹 해제');
});

test('카드 머리를 오른쪽 단추로 누르면 그 카드가 골라지고, 묶인 카드면 묶음이 함께 골라진다', () => {
  const picked = new Set(), opened = [], ids = {}, on = {};
  const node = id => (ids[id] = { id, isConnected: true, dataset: {}, classList: { contains: name => name === 'egd-canvas-card' || (name === 'egd-entity-selected' && picked.has(id)), add: () => picked.add(id) } });
  const [a, b, c] = ['a', 'b', 'c'].map(node);
  const listen = name => ({ addEventListener: (type, run) => { on[name] = run; } });
  const scope = {
    window: listen('layer'), viewport: listen('card'), layer: {}, document: { getElementById: id => ids[id] }, isCardFullscreen: () => false, preservedSelection: null, HEADER_SELECTOR: '.head',
    state: { canvasGroups: [{ id: 'g', viewIds: ['b', 'c'], groupIds: [] }] }, CanvasLayout, mayGroup: () => true, cardOf: target => target.card, canvasMarquee: null,
    focusCanvasCard: card => { picked.clear(); picked.add(card.id); }, openPlacementMenu: (x, y, card) => opened.push([card.id, [...picked].sort().join('')]),
  };
  new Function(...Object.keys(scope), cut('    const isFrameHiddenCard = node =>', '    let preservedSelection = null;')
    + cut("    window.addEventListener('contextmenu', ev => {\n      const chromeBar", '\n  }\n\n  function readSurfacePref('))(...Object.values(scope));
  // The head stands on the layer over the cards, or in the card itself.
  const ways = { layer: id => ({ closest: q => (q === '.egd-card-chrome-bar' ? { closest: () => ({ dataset: { cardId: id } }) } : null) }), card: id => ({ card: ids[id], closest: q => (q === '.head' ? {} : null) }) };
  for (const [way, target] of Object.entries(ways)) {
    const press = (id, field = false) => {
      const at = target(id), node = { ...at, closest: q => (field && q.startsWith('input') ? {} : at.closest(q)) };
      let kept = true;
      on[way]({ target: node, clientX: 1, clientY: 1, preventDefault() { kept = false; }, stopPropagation() {} });
      return kept;
    };
    picked.clear();
    opened.length = 0;
    picked.add('a');
    press('b');
    press('a');
    picked.add('b');
    press('a');
    assert.deepEqual(opened, [['b', 'bc'], ['a', 'a'], ['a', 'ab']], `${way}: 고른 여럿 가운데 하나를 누르면 여럿이 그대로 골라져 있다`);
    assert.equal(press('b', true), true, `${way}: 주소 칸에서는 글의 복사와 붙여넣기 차림표가 나온다`);
    assert.equal(opened.length, 3);
  }
});
