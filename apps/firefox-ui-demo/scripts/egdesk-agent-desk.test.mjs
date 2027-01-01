// What an Agent lays on the Desk: seen, beside what it is about, never on top of
// what is there, and taken back without the person's own changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import * as AgentDesk from '../overlay/resources/EGDeskAgentDesk.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { createEntityFrameStore } from '../overlay/resources/EGDeskEntityFrames.sys.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import { nearestFreeCanvasSpot } from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

const SAFE = { left: 122, top: 106, right: 1416, bottom: 818 }; // 1440x900 with the rail and the Dock
const right = r => r.x + r.width, bottom = r => r.y + r.height;
const apart = (a, b, gap = 0) => a.x >= right(b) + gap || right(a) + gap <= b.x || a.y >= bottom(b) + gap || bottom(a) + gap <= b.y;
const seen = r => r.x >= SAFE.left && r.y >= SAFE.top && right(r) <= SAFE.right && bottom(r) <= SAFE.bottom;

test('카드는 보이는 빈 자리에서, 말하는 카드 바로 옆에 놓이고 아무것도 덮지 않는다', () => {
  const page = { x: 500, y: 162, width: 518, height: 432 }, memo = { x: 126, y: 154, width: 240, height: 160 };
  const place = AgentDesk.placeInSight({ size: { width: 300, height: 200 }, near: page, safe: SAFE, occupied: [page, memo] });
  assert.ok(seen(place) && apart(place, page, 24) && apart(place, memo, 24), JSON.stringify(place));
  assert.equal(place.side, 'right');
  assert.equal(place.y, page.y, '옆에 놓이면 위 끝이 나란하다');
  const under = AgentDesk.placeInSight({ size: { width: 300, height: 180 }, near: page, side: 'below', safe: SAFE, occupied: [page, memo] });
  assert.equal(under.side, 'below');
  assert.equal(under.x, page.x, '아래에 놓이면 왼쪽 끝이 나란하다');
  assert.equal(under.y, bottom(page) + 32, '위아래로는 카드의 머리만큼 더 띄운다');
  const low = { size: { width: 300, height: 198 }, near: page, side: 'below', safe: SAFE, occupied: [page, memo] };
  assert.notEqual(AgentDesk.placeInSight(low).side, 'below', '그만큼 못 띄우면 다른 쪽에 놓인다');
  const tight = AgentDesk.placeInSight({ ...low, tight: true });
  assert.ok(seen(tight) && tight.side === 'below' && tight.y === SAFE.bottom - 198 && tight.y >= bottom(page) + 16, '메모는 부탁한 쪽에 남으려고 덜 띄운다: ' + JSON.stringify(tight));
  const far = AgentDesk.placeOutOfSight({ sizes: [{ width: 300, height: 400 }], near: page, side: 'below', safe: SAFE, occupied: [page, memo], spot: nearestFreeCanvasSpot })[0];
  assert.equal(far.y, bottom(page) + 32, '화면 밖에서도 같다');
});

test('자리가 모자라면 읽을 수 있는 만큼만 줄이고, 그래도 안 되면 자리가 없다고 말한다', () => {
  const page = { x: 720, y: 162, width: 518, height: 432 }, folder = { x: 115, y: 495, width: 518, height: 270 };
  const occupied = [page, folder, { x: 126, y: 154, width: 376, height: 274 }];
  const place = AgentDesk.placeInSight({ size: { width: 460, height: 320 }, least: { width: 320, height: 170 }, near: page, safe: SAFE, occupied });
  assert.ok(seen(place) && occupied.every(r => apart(place, r, 16)), JSON.stringify(place));
  assert.ok(place.height < 320 && place.height >= 170);
  assert.equal(AgentDesk.placeInSight({ size: { width: 700, height: 440 }, safe: SAFE, occupied }), null);
  assert.deepEqual(AgentDesk.emptyPlaces({ safe: null, occupied }), []);
});

test('한 번에 여는 여러 장은 나란히 서고, 보이는 자리가 없으면 한눈에 드는 모양으로 가장 가까운 바깥에 놓인다', () => {
  const sizes = Array.from({ length: 3 }, () => ({ width: 480, height: 560 })), leasts = sizes.map(() => ({ width: 320, height: 300 }));
  const row = AgentDesk.placeSetInSight({ sizes, leasts, safe: SAFE, occupied: [] });
  assert.equal(row.length, 3);
  assert.equal(new Set(row.map(r => r.y)).size, 1, '한 줄');
  assert.ok(row.every(seen) && apart(row[0], row[1], 24) && apart(row[1], row[2], 24));
  const occupied = [{ x: 122, y: 106, width: 1294, height: 500 }];
  assert.equal(AgentDesk.placeSetInSight({ sizes, leasts, safe: SAFE, occupied }), null);
  const away = AgentDesk.placeOutOfSight({ sizes, leasts, safe: SAFE, occupied, spot: nearestFreeCanvasSpot });
  assert.ok(away.every(r => r.inView === false && apart(r, occupied[0], 24)));
  const box = AgentDesk.around(away);
  assert.ok(box.width <= SAFE.right - SAFE.left && box.height <= SAFE.bottom - SAFE.top, '한 번 옮겨 가면 모두 보인다');
});

test('화면 밖에 있으면 어느 쪽인지, 무엇을 얼마나 덮는지 말한다', () => {
  assert.deepEqual(AgentDesk.whereSeen({ x: 200, y: 200, width: 300, height: 200 }, SAFE), { inView: true });
  assert.deepEqual(AgentDesk.whereSeen({ x: 1500, y: 200, width: 300, height: 200 }, SAFE), { inView: false, side: '오른쪽' });
  assert.deepEqual(AgentDesk.whereSeen({ x: 200, y: 718, width: 300, height: 200 }, SAFE), { inView: false, side: '아래쪽', seenPart: 0.5 });
  const covered = AgentDesk.coveredBy({ x: 0, y: 0, width: 100, height: 100 }, [{ id: 'a', rect: { x: 50, y: 0, width: 100, height: 100 } }, { id: 'b', rect: { x: 99, y: 99, width: 100, height: 100 } }]);
  assert.deepEqual(covered.map(o => [o.id, o.part]), [['a', 0.5]]);
});

test('메모는 글이 다 보이는 크기로 놓인다', () => {
  assert.deepEqual(AgentDesk.memoSizeFor('한 줄'), { width: 240, height: 160 });
  const long = AgentDesk.memoSizeFor('- 견본 상자 두 개와 도면 한 장을 챙겨 주세요\n'.repeat(7));
  assert.ok(long.height > 200 && long.width <= 360, JSON.stringify(long));
  const five = '가온 상자\n단가 1,200원\n최소 500개\n납기 7일\n배송비 무료', asked = { width: 200, height: 100 };
  assert.ok(AgentDesk.memoSizeFor(five, { asked }).height >= 182, '부탁한 크기에 글이 안 들어가면 잘리지 않을 만큼 커진다');
  assert.equal(AgentDesk.memoSizeFor(five, { asked }).width, 240);
  assert.deepEqual(AgentDesk.memoSizeFor('초안', { asked: { width: 320, height: 224 } }), { width: 320, height: 224 }, '넉넉하면 부탁한 그대로');
  assert.ok(AgentDesk.memoSizeFor(five, { tied: true }).height > AgentDesk.memoSizeFor(five).height, '카드에 붙은 메모는 그 이름 한 줄이 더 든다');
});

test('보이는 자리가 낮으면 메모가 넓은 종이로 바뀌어 화면 안에 놓인다', () => {
  const text = '공방 방문 핵심\n금요일 오후 2시, 여덟 명까지 (예약)\n준비물: 견본 상자 2개, 도면 1장\n3번 출구에서 7분, 주차 2대';
  const usual = AgentDesk.memoSizeFor(text, { tied: true }), others = AgentDesk.memoShapes(text, { tied: true });
  assert.ok(others.length && others.every(size => (size.width > usual.width ? size.height < usual.height : size.height < 420)), JSON.stringify(others));
  const { hand, all } = desk([{ ...page, rect: { x: 720, y: 162, width: 518, height: 432 } }, { id: 'left', rect: { x: 122, y: 106, width: 511, height: 712 } }]);
  const [memo] = hand.lay([{ kind: 'memo', text, near: ['page'] }], { agent: claude }).created, at = all.get(memo.id).rect;
  assert.ok(seen(at) && at.width > usual.width && at.height < usual.height && at.y >= 594 + 16, JSON.stringify(at));
  const named = hand.lay([{ kind: 'memo', text, geometry: { width: 240 } }], { agent: claude }).created[0];
  assert.equal(all.get(named.id).rect.width, 240, '크기를 말했으면 그 크기다');
});

test('누가 언제 놓았는지만 남기고, 저장된 다른 것은 버린다', () => {
  const now = new Date(2026, 11, 30, 9, 5).getTime(), day = 86400000;
  assert.equal(AgentDesk.whenSaid(now, now), '오늘 09:05');
  assert.equal(AgentDesk.whenSaid(now - day, now), '어제 09:05');
  assert.equal(AgentDesk.whenSaid(now - 6 * day, now), '12월 24일 09:05');
  assert.equal(AgentDesk.agentName('claude-code'), 'Claude');
  assert.equal(AgentDesk.agentName('codex-mcp-client'), 'Codex');
  assert.equal(AgentDesk.agentName('something else'), 'AI');
  const kept = AgentDesk.normalizeAgentMark({ by: 'Claude', run: 'ab12cd34ef', at: now, place: ['a1'], words: ['b2'], why: ' 견적  비교 ', near: ['egd-card-1', '<x>'], extra: { any: 1 } });
  assert.deepEqual(kept, { by: 'Claude', run: 'ab12cd34ef', at: now, place: ['a1'], words: ['b2'], why: '견적 비교', near: ['egd-card-1'] });
  assert.equal(AgentDesk.normalizeAgentMark({ ...kept, placement: 'unknown' }).placement, undefined);
  for (const bad of [null, [], {}, { ...kept, at: 0 }, { ...kept, place: [] }, { ...kept, words: 'b2' }]) assert.equal(AgentDesk.normalizeAgentMark(bad), null);
});

// ── A small Desk: cards are plain objects with the few parts the module reads. ──
function desk(cards = [], tools = [], edges = {}, view = {}) {
  const all = new Map(), notices = [], closed = [], groups = [];
  const classes = names => ({ contains: name => names.includes(name) });
  const add = ({ id, kind = 'widget', rect, ...rest }) => {
    const card = { id, kind, rect: { ...rect }, title: rest.title || id, hidden: false, dataset: {}, classList: classes(['egd-canvas-card']), offsetWidth: rect.width, offsetHeight: rect.height,
      querySelector: () => null, ...(kind === 'widget' ? { _widgetRecord: { title: rest.title || id } } : {}), ...rest };
    all.set(id, card);
    return card;
  };
  let made = 0;
  const lines = [], frames = [], names = [], shapes = [];
  const document = {
    hasFocus: () => true, documentElement: { getAttribute: () => null },
    getElementById: id => all.get(id) || edges[id] || shapes.find(shape => shape.id === id) || null,
    querySelectorAll: selector => (selector.includes('.egd-canvas-card') ? [...all.values()] : selector === '.egd-reopen-chip' ? tools : selector === '.egd-desk-connector-pill' ? names : selector.includes('.egd-canvas-shape') ? [...shapes] : []),
  };
  const say = text => { // one notice at a time, as on the Desk
    const notice = { text, children: [], lastChild: null, setAttribute(name, value) { this[name] = value; }, remove() { this.gone = true; },
      insertBefore(node) { this.children.push(Object.defineProperty(node, 'isConnected', { get: () => !this.gone && notices.at(-1) === this })); } };
    notices.push(notice);
    return notice;
  };
  const went = [], looks = [], watchers = new Set();
  class MutationObserver { constructor(run) { this.run = run; } observe() { watchers.add(this); } disconnect() { watchers.delete(this); } }
  const tell = type => { for (const watcher of [...watchers]) watcher.run([{ type }]); }, drop = id => { all.delete(id); tell('childList'); };
  // The person moves the view by hand: one picture after another, and then it stands still.
  const goThere = (x, y = 0) => { for (const part of [0.5, 1]) { state.sight = { left: SAFE.left + x * part, right: SAFE.right + x * part, top: SAFE.top + y * part, bottom: SAFE.bottom + y * part }; tell('attributes'); } };
  const state = { zoom: 1, surface: {}, recordAtomicUndoGroup: (id, group) => groups.push(group),
    canvasConnectors: { list: ({ targetId } = {}) => lines.filter(line => !targetId || line.from.id === targetId || line.to.id === targetId), remove: id => lines.splice(lines.findIndex(line => line.id === id), 1) },
    entityFrames: { listFrames: () => frames, getFrame: id => frames.find(frame => frame.frameId === id) || null, getFrameForCard: id => frames.find(frame => frame.cardIds.includes(id)) || null, serialize: () => ({ frames: structuredClone(frames) }), removeFrame: id => frames.splice(frames.findIndex(frame => frame.frameId === id), 1) } };
  // A memo tied to a card goes where that card goes, at the next frame. Given its tie it stays at the place it is given.
  const ground = () => [...all.values()].filter(card => card.kind !== 'memo').map(card => ({ id: card.id, label: card.title, rect: { ...card.rect } }));
  const follow = () => { for (const card of all.values()) { const at = card._memoRecord && MemoState.memoPosition(card._memoRecord, ground()); if (at?.attached) Object.assign(card.rect, { x: at.x, y: at.y }); } };
  const repin = (card, at, tie) => {
    const memo = card._memoRecord, same = ground().find(item => item.id === tie?.anchor?.cardId);
    card._memoRecord = same ? MemoState.attachMemoToCard(memo, same, at) : tie?.anchor?.kind === 'canvas' ? { ...memo, anchor: { ...tie.anchor, ...at } }
      : tie?.missing ? { ...memo, anchor: { ...tie.anchor, at } } : MemoState.moveMemo(memo, at, ground());
  };
  const sizes = { browser: [520, 430], file: [480, 400], ontology: [860, 620], memo: [240, 160] };
  const hand = AgentDesk.createAgentDesk({
    document, window: { getComputedStyle: node => node.look || {}, MutationObserver, setTimeout: (...args) => setTimeout(...args), clearTimeout: id => clearTimeout(id), ...view.window }, state, el: (tag, props, ...kids) => ({ tag, ...props, kids }),
    MemoState: { editMemoText: (memo, text) => ({ ...memo, text }), memoPosition: MemoState.memoPosition },
    isCard: card => !!card?.classList?.contains('egd-canvas-card'), isLarge: card => card.large === true, kindOf: card => card.kind,
    geometry: card => ({ ...card.rect }), setGeometry: (card, rect) => { card.rect = { ...card.rect, ...rect }; },
    safeWorld: () => ({ ...(state.sight || SAFE) }), toWorld: view.toWorld || ((x, y) => ({ x, y })), clientRectInSight: view.clientRectInSight, spot: nearestFreeCanvasSpot,
    viewSize: kind => { const [width, height] = sizes[kind]; return { width, height, minWidth: Math.round(width * 0.65), minHeight: Math.round(height * 0.5) }; },
    frames: () => frames.map(frame => ({ id: frame.frameId, rect: frame.rect, whole: frame.whole })), titleOf: card => card.title, labelOf: card => card.title, clean: text => String(text),
    notice: say, goTo: card => { went.push(card.id); looks.push(card._minimapWorldRect || card.rect); }, pageOf: card => (card.url ? [card.url] : []),
    spawnMemo: options => add({ id: `egd-memo-card-${++made}`, kind: 'memo', title: '메모', rect: { ...options.point, width: 240, height: 160 }, options,
      _memoRecord: { text: options.text, author: options.author, anchor: options.target ? { kind: 'card', cardId: options.target.id, x: 1, y: 0, offset: { x: 24, y: 0 } } : { kind: 'canvas', ...options.point } } }),
    spawnBrowser: (url, options) => add({ id: `egd-browser-card-${++made}`, kind: 'browser', title: url, url, rect: options.placement }),
    spawnFile: options => add({ id: `egd-file-card-${++made}`, kind: 'file', title: options.record.fileId, rect: options.placement, _fileView: { snapshot: () => ({ fileId: options.record.fileId, dirty: false }) } }),
    updateMemo: (card, memo) => { card._memoRecord = memo; }, repin, dirty: () => {}, clone: structuredClone, shapeRecord: shape => ({ id: shape.id, rect: { ...shape.rect }, text: shape._labelText }),
    together: (run, closing) => { run(); return closing; }, closeCard: card => { closed.push(card.id); drop(card.id); },
    resolveFile: async ({ rootId, path }) => { if (path.includes('지운')) throw new Error('gone'); return { kind: 'file', id: `${rootId}:${path}` }; },
    activate: card => { state.activeEntityId = card.id; }, savedCards: async generation => state.kept?.[generation] || Promise.reject(new Error('gone')),
    mount: (board, { record }) => {
      assert.equal(state.surface.restoring, true, '책상이 켜질 때처럼 조용히 세운다');
      const card = add({ id: record.id, kind: record.type, rect: record.geometry, title: record.runtimeState.title || record.id, ...(record.type === 'memo' ? { _memoRecord: record.runtimeState } : {}) });
      state.activeEntityId = record.id;
      if (record.broken) Object.assign(card, { classList: classes(['egd-canvas-card', 'egd-board-missing']), remove: () => all.delete(card.id) });
      return card;
    },
  });
  cards.forEach(add);
  return { hand, add, all, lines, frames, names, shapes, notices, closed, groups, went, looks, state, drop, goThere, follow, repin };
}
const claude = { name: 'claude-code', run: 'aaaa1111' }, page = { id: 'page', kind: 'browser', title: '공방 방문 안내', url: 'http://gongbang.example/visit', rect: { x: 500, y: 162, width: 518, height: 432 } };

test('자리를 말하지 않은 메모는 그 페이지 옆 빈 자리에 놓이고, 놓은 AI와 까닭이 남는다', () => {
  const { hand, all, notices } = desk([page]);
  const { created } = hand.lay([{ kind: 'memo', text: '금요일 오후 2시 시작', near: ['page'], topic: '핵심 세 줄' }], { agent: claude });
  const memo = all.get(created[0].id);
  assert.ok(seen(memo.rect) && apart(memo.rect, page.rect, 24), JSON.stringify(memo.rect));
  assert.equal(memo.options.target.id, 'page', '그 페이지와 선으로 이어진다');
  assert.deepEqual(memo._memoRecord.author, { kind: 'agent', agentId: 'claude', name: 'Claude' });
  const [place] = hand.whereAre([memo.id]);
  assert.equal(place.inView, true);
  assert.equal(place.covers, undefined);
  assert.equal(hand.sayWhere([place]), null);
  assert.equal(notices.length, 0, '보이는 카드는 알리지 않는다');
  const told = hand.about(memo);
  assert.equal(told.laidBy, 'Claude');
  assert.match(told.laidAt, /^오늘 \d\d:\d\d$/);
  assert.equal(told.why, '핵심 세 줄');
  assert.deepEqual(told.near, ['page']);
  assert.equal(hand.about(all.get('page')).laidBy, undefined, '사람이 놓은 카드에는 붙지 않는다');
});

test('떠 있는 단추 아래로는 다른 자리가 없을 때에만 들어간다', () => {
  const chip = (left, top) => ({ hidden: false, look: { display: 'flex', visibility: 'visible', opacity: '1' }, getBoundingClientRect: () => ({ left, top, width: 190, height: 32 }) });
  const under = tools => { const { hand } = desk([page], tools); return hand.lay([{ kind: 'memo', text: '한 줄', near: ['page'], side: 'below' }], { agent: claude }).created[0].geometry; };
  assert.deepEqual([under([]).x, under([]).y], [500, 626]);
  const beside = under([chip(540, 700)]);
  assert.ok(beside.y === 626 && apart(beside, { x: 540, y: 700, width: 190, height: 32 }, 16), JSON.stringify(beside));
  const { hand } = desk([{ id: 'wall', rect: { x: 500, y: 106, width: 916, height: 712 } }, { id: 'floor', rect: { x: 122, y: 330, width: 354, height: 488 } }], [chip(200, 190)]);
  assert.ok(seen(hand.lay([{ kind: 'memo', text: '한 줄' }], { agent: claude }).created[0].geometry), '화면 밖보다는 낫다');
});

test('이미 펼친 주소는 한 장 더 열지 않는다', () => {
  const { hand, all } = desk([page]);
  const laid = hand.lay([{ kind: 'browser', url: 'http://gongbang.example/visit' }, { kind: 'browser', url: 'http://gongbang.example/other' }], { agent: claude });
  assert.deepEqual(laid.open, ['page']);
  assert.equal(laid.created.length, 1);
  assert.equal(all.size, 2);
});

test('화면에 자리가 없으면 카메라를 움직이지 않고, 어디에 두었는지 알리고 단추로 데려간다', () => {
  const { hand, notices, went, all } = desk([{ id: 'wall', rect: { x: 122, y: 106, width: 1294, height: 700 } }]);
  const { created } = hand.lay([{ kind: 'memo', text: '볼 것' }], { agent: claude });
  const places = hand.whereAre([created[0].id]);
  assert.equal(places[0].inView, false);
  assert.ok(apart(all.get(created[0].id).rect, all.get('wall').rect), '덮지 않는다');
  assert.match(hand.sayWhere(places), /쪽 화면 밖에 있어요/);
  assert.equal(notices.length, 1);
  assert.deepEqual(went, []);
  notices[0].children[0].onclick();
  assert.deepEqual(went, [created[0].id]);
});

test('여러 번에 나눠 화면 밖에 놓은 카드는 한 알림이 모두 데려가고, 본 것은 다시 세지 않는다', () => {
  const { hand, notices, looks, all } = desk([{ id: 'wall', rect: { x: 122, y: 106, width: 1294, height: 700 } }]);
  const lay = text => { const [made] = hand.lay([{ kind: 'memo', text }], { agent: claude }).created; hand.sayWhere(hand.whereAre([made.id])); return all.get(made.id).rect; };
  const both = [lay('하나'), lay('둘')];
  assert.match(notices.at(-1).text, /^카드 2장 · /);
  const { width, height } = AgentDesk.around(both);
  assert.ok(width <= SAFE.right - SAFE.left && height <= SAFE.bottom - SAFE.top, '아직 못 본 카드 곁에 놓아 한눈에 들어온다: ' + JSON.stringify(both));
  notices.at(-1).children[0].onclick();
  assert.deepEqual(looks, [AgentDesk.around(both)], '두 장이 함께 보이는 자리로 간다');
  assert.equal(notices.length, 2, '다 본 것은 더 알리지 않는다');
  lay('셋째 메모는 첫 줄이 길어서 알림에는 앞부분만 보인다\n둘째 줄');
  assert.equal(notices.at(-1).text.split(' · ')[0], '‘셋째 메모는 첫 줄이 길어서 알림에는 앞부…’');
  assert.equal(hand.whereAre([[...all.keys()].at(-1)])[0].title, '셋째 메모는 첫 줄이 길어서 알림에는 앞부분만 보인다');
  assert.equal(all.size, 4);
});

test('한눈에 다 안 들어오면 방금 놓은 것이 통째로 보이고, 남은 것은 이어서 알린다', () => {
  const { hand, add, notices, went, looks } = desk();
  const lay = (id, title, rect) => { add({ id, title, rect }); return hand.sayWhere(hand.whereAre([id])); };
  lay('note', '핵심', { x: 1262, y: 162, width: 290, height: 221 });
  lay('week', '이번 주 할 일', { x: 390, y: -87, width: 836, height: 225 });
  assert.match(lay('flow', '상자 주문 흐름', { x: 1576, y: 384, width: 852, height: 210 }), /^오른쪽 화면 밖에 있어요/);
  assert.equal(notices.at(-1).text, '카드 3장 · 화면 밖');
  assert.equal(notices.at(-1)['data-egd-leads'], hand.toSee().map(id => `card:${id}`).join(' '), '짚으면 드러날 카드도 그 셋이다');
  assert.equal(hand.toSee().length, 3);
  notices.at(-1).children[0].onclick();
  const contains = (look, rect) => look.x <= rect.x && look.y <= rect.y && look.x + look.width >= rect.x + rect.width && look.y + look.height >= rect.y + rect.height;
  assert.ok(contains(looks[0], { x: 1576, y: 384, width: 852, height: 210 }) && contains(looks[0], { x: 1262, y: 162, width: 290, height: 221 }), JSON.stringify(looks[0]));
  assert.ok(looks[0].width <= SAFE.right - SAFE.left && looks[0].height <= SAFE.bottom - SAFE.top, '한 화면에 들어간다');
  assert.equal(notices.at(-1).text, '‘이번 주 할 일’ · 왼쪽 화면 밖');
  assert.match(notices.at(-1)['data-egd-leads'], /^card:\S+$/, '본 것은 빠진다');
  notices.at(-1).children[0].onclick();
  assert.equal(went.at(-1), 'week');
  assert.deepEqual(AgentDesk.sightAt({ x: 1262, y: 162, width: 290, height: 221 }, SAFE), { left: SAFE.left + 1552 - SAFE.right, right: 1552, top: SAFE.top, bottom: SAFE.bottom });
});

test('한 번에 알린 카드가 대각선으로 멀리 떨어져도 보기를 누르면 마지막 카드부터 보인다', () => {
  const { hand, add, notices, looks } = desk();
  const first = add({ id: '먼저', rect: { x: 3000, y: -1200, width: 300, height: 200 } });
  const last = add({ id: '마지막', rect: { x: -1200, y: 2000, width: 300, height: 200 } });
  hand.sayWhere(hand.whereAre([first.id, last.id]));
  notices.at(-1).children[0].onclick();
  assert.equal(AgentDesk.whereSeen(last.rect, AgentDesk.sightAt(looks[0], SAFE)).inView, true);
  assert.deepEqual(hand.toSee(), [first.id]);
  notices.at(-1).children[0].onclick();
  assert.deepEqual(looks[1], first.rect);
  assert.deepEqual(hand.toSee(), []);
});

test('화면 밖 카드를 치우거나 되돌리면 그 카드를 보러 가는 알림도 사라지고, 남은 것이 있으면 그것만 알린다', () => {
  const { hand, add, all, notices, drop } = desk();
  const lay = (id, x) => { add({ id, title: id, rect: { x, y: 200, width: 300, height: 200 } }); hand.sayWhere(hand.whereAre([id])); };
  const up = () => notices.at(-1).children[0].isConnected;
  lay('왼쪽 것', -900); lay('오른쪽 것', 1900);
  assert.equal(notices.at(-1).text, '카드 2장 · 화면 밖');
  drop('왼쪽 것');
  assert.deepEqual([notices.at(-1).text, up()], ['‘오른쪽 것’ · 오른쪽 화면 밖', true]);
  drop('오른쪽 것');
  assert.equal(up(), false, '갈 곳이 없어진 알림은 남지 않는다');
  hand.lay([{ kind: 'memo', text: '화면 밖 메모', geometry: { x: 5000, y: 300 } }], { agent: claude });
  hand.sayWhere(hand.whereAre([[...all.keys()].at(-1)]));
  assert.equal(up(), true);
  hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([all.size, up()], [0, false]);
});

function zoomedDesk() {
  const window = { innerWidth: 1280, innerHeight: 776 };
  const bag = { getBoundingClientRect: () => ({ left: 14, top: 79, right: 98, bottom: 147, width: 84, height: 68 }) };
  const document = { getElementById: id => id === 'egd-preset-bag' ? bag : null };
  const src = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('  function clientRectInSight('), src.indexOf('  function canvasCardInSight('));
  const clientRectInSight = new Function('document', 'window', body + '\nreturn clientRectInSight;')(document, window);
  const zoom = 0.758, toWorld = (x, y) => ({ x: (x - 217) / zoom, y: (y - 106) / zoom });
  const testDesk = desk([], [], {}, { window, toWorld, clientRectInSight });
  testDesk.state.zoom = zoom;
  testDesk.state.sight = { left: toWorld(122, 106).x, top: 0, right: toWorld(1256, 694).x, bottom: toWorld(1256, 694).y };
  return { ...testDesk, toWorld, zoom };
}

test('파일 카드 버튼 아래의 여백은 보인다. 창 밖으로 잘리거나 버튼에 가린 메모와 구분한다', () => {
  const { hand, state, add, notices } = zoomedDesk();
  const note = add({ id: 'memo', kind: 'memo', rect: { x: -286, y: 309, width: 264, height: 162 } });
  const check = (inView, seenPart) => {
    const places = hand.whereAre([note.id]);
    for (const p of [places[0], hand.about(note)]) {
      assert.equal(p.inView, inView);
      assert.equal(p.seenPart, seenPart);
      assert.equal(p.side, inView ? undefined : '왼쪽');
    }
    return hand.sayWhere(places);
  };
  assert.equal(check(true, undefined), null);
  assert.equal(notices.length, 0);
  assert.ok(hand.emptyNow()[0].x >= state.sight.left, '빈자리는 배치 여백을 지킨다');
  note.rect.x = -430;
  assert.match(check(false, 0.46), /왼쪽 화면 밖/);
  note.rect.x = -286;
  assert.equal(check(true, undefined), null);
  assert.deepEqual(hand.toSee(), []);
  note.rect.y = -32;
  assert.match(check(false, 0.31), /왼쪽 화면 밖/);
});

test('보기를 눌러 두 메모가 양쪽 가장자리에 함께 들어오면 먼저 놓은 메모를 다시 알리지 않는다', () => {
  const { hand, add, notices, went, toWorld, zoom } = zoomedDesk();
  for (const [id, x] of [['먼저', 1500], ['방금', 2556]]) {
    add({ id, kind: 'memo', rect: { ...toWorld(x, 340), width: 200 / zoom, height: 124 / zoom } });
    hand.sayWhere(hand.whereAre([id]));
  }
  assert.deepEqual(hand.toSee(), ['먼저', '방금']);
  notices.at(-1).children[0].onclick();
  assert.deepEqual(went, ['방금']);
  assert.deepEqual(hand.toSee(), []);
});

test('다른 카드를 닫아도 이동을 마친 뒤 보이는 카드는 화면 밖 알림에서 빠진다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { hand, add, notices, drop, goThere } = desk();
  add({ id: '지도', title: '지도', rect: { x: 1600, y: 200, width: 300, height: 200 } });
  add({ id: '메모', title: '메모', rect: { x: 300, y: 200, width: 240, height: 160 } });
  hand.sayWhere(hand.whereAre(['지도']));
  const show = notices.at(-1).children[0];
  goThere(900);
  t.mock.timers.tick(349);
  drop('메모');
  assert.equal(show.isConnected, true);
  t.mock.timers.tick(1);
  assert.equal(show.isConnected, false);
});

test('화면 밖 카드로 손으로 가서 보면 알림의 수가 못 본 것만 남고, 다 보면 알림도 사라진다', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { hand, add, all, notices, goThere } = desk();
  const lay = (id, x, y = 200) => { add({ id, title: id, rect: { x, y, width: 300, height: 200 } }); hand.sayWhere(hand.whereAre([id])); };
  const up = () => notices.at(-1).children[0].isConnected, stop = () => t.mock.timers.tick(350);
  lay('하나', 1600); lay('둘', 1950); lay('셋', 3400);
  assert.equal(notices.at(-1).text, '카드 3장 · 오른쪽 화면 밖');
  goThere(100); stop();
  assert.equal(notices.length, 3, '아직 아무것도 안 보이면 알림을 새로 띄우지 않는다');
  goThere(900);
  assert.equal(notices.length, 3, '옮기는 동안에는 수를 바꾸지 않는다');
  stop();
  assert.deepEqual([notices.at(-1).text, up()], ['‘셋’ · 오른쪽 화면 밖', true], '눈에 들어온 두 장은 뺀다');
  goThere(5000); stop();
  assert.equal(notices.at(-1).text, '‘셋’ · 왼쪽 화면 밖', '지나쳐 가면 어느 쪽인지도 바뀐다');
  goThere(2600); stop();
  assert.equal(up(), false, '다 보았으면 알릴 것이 없다');
  goThere(0); stop();
  assert.equal(notices.length, 5, '본 것은 돌아와도 다시 알리지 않는다');
  lay('넷', 1600);
  Object.assign(all.get('넷').rect, { x: 500 });
  assert.equal(hand.sayWhere(hand.whereAre(['넷'])), null);
  assert.equal(up(), false, 'AI가 보이는 자리로 옮겨 놓아도 사라진다');
});

test('치워 달라면 놓은 것만 닫고, 사람이 옮기거나 고치거나 쓰거나 잇거나 보드에 넣은 카드는 까닭과 함께 남긴다', () => {
  const { hand, all, lines, closed, groups } = desk([page]);
  const { created } = hand.lay(Array.from({ length: 8 }, (_, i) => ({ kind: 'memo', text: `${i + 1}번` })), { agent: claude });
  const [plain, moved, written, linked, busy, plainToo, unsent, onBoard] = created.map(item => all.get(item.id));
  unsent._egdWriting = () => true; // a reply that was not sent yet, and the person is at another card now
  onBoard.dataset.projectionId = 'egd-board-1'; // it lies where it was laid, and is on the person's Board now
  moved.rect.x += 60;
  written._memoRecord = { ...written._memoRecord, text: '사람이 고친 글' };
  lines.push({ id: 'line-1', from: { kind: 'card', id: linked.id }, to: { kind: 'card', id: 'page' } });
  const result = hand.takeBack(['all'], { agent: claude, locked: card => card === busy, boardId: 'b' });
  assert.deepEqual(result.takenBack.map(item => item.id).sort(), [plain.id, plainToo.id].sort());
  assert.deepEqual(closed.sort(), [plain.id, plainToo.id].sort());
  assert.deepEqual(Object.fromEntries(result.kept.map(item => [item.id, item.why])),
    { [moved.id]: AgentDesk.KEPT.moved, [written.id]: AgentDesk.KEPT.changed, [linked.id]: AgentDesk.KEPT.linked, [busy.id]: AgentDesk.KEPT.busy, [unsent.id]: AgentDesk.KEPT.busy, [onBoard.id]: AgentDesk.KEPT.board });
  assert.ok(all.has('page'), '사람의 카드는 그대로');
  assert.equal(groups.length, 0, '닫기만 했으면 따로 묶을 것이 없다');
});

test('사람이 제 묶음에 넣은 AI의 메모는 자리가 그대로여도 남고, AI가 스스로 묶음에 둔 메모는 거둔다', () => {
  const { hand, all, frames, closed } = desk([page]);
  const [mine, its, older, loose] = hand.lay(['하나', '둘', '셋', '넷'].map(text => ({ kind: 'memo', text })), { agent: claude }).created.map(item => item.id);
  frames.push({ frameId: 'p', label: '이번 주', cardIds: ['page', mine] }); // the person's, drawn around cards that stay where they lay
  const before = { frames: structuredClone(frames) };
  frames[0].cardIds.push(its); // the Agent puts one of its own in there
  hand.noteFrames(['p'], before, claude);
  for (const id of [mine, its]) { const card = all.get(id), saved = JSON.parse(JSON.stringify(hand.field(card))); delete card._agentMark; hand.restore(card, saved); } // the window is opened again
  for (const id of [mine, its]) assert.equal(all.get(id)._agentMark.placement, 'new');
  const { frames: _, ...then } = all.get(older)._agentMark; // saved before it was kept who put a card in a frame
  all.get(older)._agentMark = then;
  frames.push({ frameId: 'q', label: '지난 주', cardIds: [older] });
  const result = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual(closed.sort(), [its, loose].sort());
  assert.deepEqual(result.kept.map(item => [item.id, item.why]), [[mine, AgentDesk.KEPT.grouped], [older, AgentDesk.KEPT.groupedMaybe]]);
  assert.match(AgentDesk.KEPT.grouped, /사용자가 묶음에 넣은/);
  assert.match(AgentDesk.KEPT.groupedMaybe, /묶음에 넣었을 수 있/, '모르는 것은 모른다고 한다');
});

test('사람의 카드를 옮겼으면 처음 자리로 돌려놓고, 선과 묶음도 거둔다', () => {
  const { hand, all, lines, frames, groups } = desk([page, { id: 'memo', kind: 'widget', rect: { x: 126, y: 154, width: 240, height: 160 } }]);
  const step = (id, x) => { const card = all.get(id), before = { ...card.rect }; card.rect.x = x; hand.noteMoves([{ id, before, after: { ...card.rect } }], null, claude); };
  step('memo', 200); step('memo', 240);
  lines.push({ id: 'l', from: { kind: 'card', id: 'page' }, to: { kind: 'card', id: 'memo' }, label: '근거' });
  hand.noteLines([{ id: 'l', after: lines[0] }], claude);
  frames.push({ frameId: 'f', cardIds: ['page', 'memo'], rect: { x: 100, y: 100, width: 950, height: 520 } });
  hand.noteFrames(['f'], { frames: [] }, claude);
  const result = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual(result.putBack.map(item => item.id), ['memo']);
  assert.equal(all.get('memo').rect.x, 126, '두 번 옮겼어도 처음 자리');
  assert.equal(result.lines, 1);
  assert.equal(result.frames, 1);
  assert.deepEqual([lines.length, frames.length], [0, 0]);
  assert.equal(groups.length, 1, '⌘Z 한 번에 되돌아온다');
  assert.equal(groups[0].movedItems[0].after.x, 126);
});

test('사람의 메모를 다른 카드 위로 옮겼다가 돌려놓으면, 처음에 붙어 있던 카드에 붙은 채다', () => {
  const other = { id: 'other', rect: { x: 126, y: 400, width: 300, height: 300 } }, at = { x: 1050, y: 200, width: 240, height: 160 };
  const { hand, all, repin } = desk([page, other, { id: 'memo', kind: 'memo', rect: at, _memoRecord: { text: '안내의 요점', updatedAt: 1, anchor: MemoState.memoAnchorBeside(at, { id: 'page', rect: page.rect }) } }]);
  const memo = all.get('memo'), first = memo._memoRecord.anchor;
  for (const y of [420, 460]) {
    const before = { ...memo.rect }, ties = new Map([['memo', { anchor: memo._memoRecord.anchor }]]);
    Object.assign(memo.rect, { x: 200, y });
    repin(memo, { x: 200, y });
    hand.noteMoves([{ id: 'memo', before, after: { ...memo.rect } }], ties, claude);
  }
  assert.equal(memo._memoRecord.anchor.cardId, 'other');
  hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([memo.rect.x, memo.rect.y, memo._memoRecord.anchor.cardId], [at.x, at.y, 'page']);
  assert.deepEqual(memo._memoRecord.anchor.offset, first.offset);
});

test('사람이 그은 선은 AI가 이름을 고쳐 주어도 사람의 것이라, 거둘 때 그 선도 거기 이어진 카드도 남는다', () => {
  const { hand, all, lines } = desk([page]), end = id => ({ kind: 'card', id, side: null });
  const [memo, note] = hand.lay([{ kind: 'memo', text: '하나' }, { kind: 'memo', text: '둘' }], { agent: claude }).created.map(item => item.id);
  const change = (id, label) => { const at = lines.findIndex(line => line.id === id), before = { ...lines[at] }; lines[at] = { ...before, label }; return { id, before, after: lines[at] }; };
  lines.push({ id: 'mine', from: end('page'), to: end(memo), label: '근거' }); // the person's
  hand.noteLines([change('mine', '단가 근거')], claude); // "call that line 단가 근거"
  const drawn = (id, label) => { const after = { id, from: end('page'), to: end(note), label }; lines.push(after); return { id, before: null, after }; };
  hand.noteLines([drawn('its-own', '참고')], claude);
  hand.noteLines([change('its-own', '자료')], claude);
  hand.noteLines([drawn('renamed', '초안')], claude);
  change('renamed', '확인함'); // the person, over the Agent's word
  hand.noteLines([change('renamed', '확인')], claude);
  assert.equal(hand.touched(all.get(memo)), AgentDesk.KEPT.linked);
  const result = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual(result.kept.map(item => [item.id, item.title, item.why]), [[memo, '하나', AgentDesk.KEPT.linked], [note, '둘', AgentDesk.KEPT.relined], ['renamed', '확인', AgentDesk.KEPT.line]], '카드를 닫으면 사람이 고친 선도 함께 사라진다. 남긴 선도 까닭을 말한다');
  assert.deepEqual(lines.map(line => line.id).filter(id => id !== 'its-own'), ['mine', 'renamed']);
});

test('이미 이어진 두 카드를 AI가 또 이어도 사람이 고친 이름과 상태는 그대로이고, 선이 겹쳐 그어지지 않는다', () => {
  const at = x => ({ x, y: 200, width: 200, height: 160 }), { hand, all, state } = desk([page, { id: 'b', rect: at(1100) }, { id: 'c', rect: at(1400) }]);
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const body = surface.slice(surface.indexOf("    if (op === 'connect') {"), surface.indexOf("    if (op === 'annotate' || op === 'annotate_target') {"));
  const store = CanvasConnectors.createCanvasConnectorStore(), lines = () => store.listConnectors().map(line => [line.to.id, line.label, line.state].join(' '));
  state.canvasConnectors = { list: store.listConnectors, add: store.addConnector, update: store.updateConnector, remove: store.removeConnector };
  const join = safePayload => {
    const scope = { op: 'connect', safePayload, hand, agent: claude, state, CanvasConnectors, enforceVpcBoardScope: () => null, safeUndoGroupId: () => 'u', rollbackBoardId: 'b', activeBoardId: 'b', isCardHumanLocked: () => false,
      cloneJson: structuredClone, stripProtoKeys: structuredClone, sanitizeDeskSafeId: id => id, document: { getElementById: id => all.get(id) || null }, isDeskCanvasCard: card => !!card };
    return new Function(...Object.keys(scope), body)(...Object.values(scope));
  };
  join({ from: 'page', to: 'b', label: '근거' });
  join({ from: 'page', to: 'b', label: '비용 근거' });
  assert.deepEqual(lines(), ['b 비용 근거 idle'], 'AI가 남긴 그대로면 전처럼 그 선을 고친다');
  store.updateConnector(store.listConnectors()[0].id, { label: '우리 기준', state: 'done' }); // the person
  const again = join({ from: 'page', to: 'b', label: '비용 근거' });
  assert.deepEqual(lines(), ['b 우리 기준 done']);
  assert.deepEqual([again.ok, again.result.connector.label, again.result.kept[0].id], [true, '우리 기준', again.result.connector.id]);
  assert.match(again.result.kept[0].why, /사용자가.*그대로 두었어요.*update/);
  const renamed = join({ action: 'update', id: again.result.connector.id, patch: { label: '최종 기준' } });
  assert.deepEqual([renamed.ok, lines()], [true, ['b 최종 기준 done']], '이름을 바꿔 달라는 부탁은 그대로 된다');
  store.addConnector({ from: { kind: 'card', id: 'page' }, to: { kind: 'card', id: 'c' }, state: 'done' }); // the person's, not named yet
  join({ from: 'page', to: 'c', label: '참고' });
  assert.deepEqual(lines(), ['b 최종 기준 done', 'c 참고 done'], '사람이 그은 선에 이름을 달고, 한 줄을 더 긋지 않는다');
  join({ from: 'c', to: 'page', label: '답' });
  assert.equal(lines().length, 3, '거꾸로 가는 선은 다른 선이다');
});

test('AI가 만든 묶음과 강조도 사람이 이름을 짓거나 글을 적었으면 거둘 때 남는다', () => {
  const { hand, frames, shapes } = desk([page, { id: 'a', rect: { x: 200, y: 200, width: 200, height: 160 } }]);
  const frame = (frameId, label) => { frames.push({ frameId, label, cardIds: ['page'] }); hand.noteFrames([frameId], { frames: frames.slice(0, -1).map(one => structuredClone(one)) }, claude); return frames.at(-1); };
  frame('plain', '견적'); frame('own', '일정').label = '이번 주 일정';
  const named = frame('named', '작업 묶음');
  named.label = '가온 견적'; // the person's word for it
  const before = { frames: structuredClone(frames) };
  named.cardIds.push('a'); // and the Agent puts one more in
  hand.noteFrames(['named'], before, claude);
  const mark = text => { const shape = { id: `mark-${shapes.length}`, rect: { x: 10, y: 10, width: 120, height: 60 }, classList: { contains: () => false }, _labelText: text, remove: () => shapes.splice(shapes.indexOf(shape), 1) }; shapes.push(shape); hand.noteShape(shape, claude); return shape; };
  mark('확인'); mark('확인')._labelText = '금요일까지 답할 것';
  const result = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([result.frames, result.drawings], [1, 1]);
  assert.deepEqual(frames.map(one => one.label), ['이번 주 일정', '가온 견적']);
  assert.deepEqual(shapes.map(one => one._labelText), ['금요일까지 답할 것']);
  assert.deepEqual(result.kept.map(item => [item.title, item.why]), [['이번 주 일정', AgentDesk.KEPT.frame], ['가온 견적', AgentDesk.KEPT.frame], ['금요일까지 답할 것', AgentDesk.KEPT.drawing]], '남긴 묶음과 강조도 이름과 까닭을 말한다');
  assert.equal(hand.takeBack(['page'], { agent: claude }).kept.length, 1, '카드를 짚어 거둘 때에는 그 카드 이야기만 한다');
});

test('말한 카드가 책상에 없으면 놓은 뒤에 그 id를 알려 준다', () => {
  const { hand, frames } = desk([page]);
  frames.push({ frameId: 'f', cardIds: ['page'], rect: { x: 480, y: 120, width: 560, height: 500 } });
  const laid = hand.lay([{ kind: 'memo', text: '하나', near: ['page', 'gone'] }, { kind: 'memo', text: '둘', near: ['gone', 'f', 'old'] }], { agent: claude });
  assert.deepEqual([laid.created.length, laid.notFound], [2, ['gone', 'old']]);
  assert.deepEqual(hand.lay([{ kind: 'memo', text: '셋', near: ['page'] }], { agent: claude }).notFound, []);
});

test('지난 대화에서 놓은 카드는 이름만 알려 주고, 부탁받은 때에만 거둔다', () => {
  const { hand, all, closed } = desk([page]);
  const [mine] = hand.lay([{ kind: 'memo', text: '어제 것' }], { agent: claude }).created;
  const later = { name: 'codex-mcp-client', run: 'bbbb2222' };
  const result = hand.takeBack(['all'], { agent: later });
  assert.deepEqual(result.takenBack, []);
  assert.deepEqual(result.laidEarlier.map(item => [item.id, item.laidBy]), [[mine.id, 'Claude']]);
  assert.deepEqual(hand.takeBack([mine.id, 'page', 'no-such-card'], { agent: later }).kept.map(item => item.why), [AgentDesk.KEPT.person, AgentDesk.KEPT.missing]);
  assert.deepEqual(closed, [mine.id]);
  assert.ok(all.has('page'));
});

test('AI가 놓은 메모는 고칠 수 있고, 사람이 손댄 글은 고치지 않는다', () => {
  const { hand, all } = desk([page]);
  const memo = all.get(hand.lay([{ kind: 'memo', text: '첫 글' }], { agent: claude }).created[0].id);
  memo.rect.x += 40;
  assert.equal(hand.wordsHeld(memo), null, '옮긴 메모도 글은 고칠 수 있다');
  hand.rewriteMemo(memo, '바꾼 글');
  assert.equal(memo._memoRecord.text, '바꾼 글');
  assert.equal(hand.touched(memo), AgentDesk.KEPT.moved, '고쳐도 사람이 옮긴 사실은 남는다');
  memo._memoRecord = { ...memo._memoRecord, text: '사람의 글' };
  assert.equal(hand.wordsHeld(memo), AgentDesk.KEPT.changed);
  assert.equal(hand.wordsHeld(all.get('page')), AgentDesk.KEPT.person);
});

// One window on a saved Desk: its stores as they are, and what is written of them. A drawing that comes back is a new one by the same id.
const at = x => ({ x, y: 200, width: 200, height: 160 }), five = ['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, rect: at(200 + i * 230) }));
const open = saved => {
  let tick = 1000;
  const one = desk(five), store = createEntityFrameStore({ getCardRect: id => one.all.get(id)?.rect, now: () => (tick += 1) }), lines = CanvasConnectors.createCanvasConnectorStore();
  one.state.entityFrames = { listFrames: store.listFrames, getFrame: store.getFrame, getFrameForCard: store.getFrameForCard, serialize: store.serialize,
    removeFrame: id => { const ok = store.removeFrame(id); lines.removeConnectorsForTarget('frame', id); return ok; },
    restoreFrame: spec => store.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }) };
  one.state.canvasConnectors = { list: lines.listConnectors, serialize: lines.serialize, remove: lines.removeConnector };
  const draw = ({ id, rect = { x: 10, y: 10, width: 120, height: 60 }, text }) => { const shape = { id, rect: { ...rect }, classList: { contains: () => false }, _labelText: text, remove: () => one.shapes.splice(one.shapes.indexOf(shape), 1) }; one.shapes.push(shape); return shape; };
  if (saved) { store.hydrate(saved.entityFrames); lines.hydrate(saved.canvasConnectors); (saved.shapes || []).forEach(draw); one.hand.recall(saved); }
  const records = () => ({ entityFrames: store.serialize(), canvasConnectors: lines.serialize(), shapes: one.shapes.map(({ id, rect, _labelText }) => ({ id, rect: { ...rect }, text: _labelText })) });
  return { ...one, store, lines, draw, records, save: () => JSON.parse(JSON.stringify(one.hand.signed(records()))) };
};

test('창을 다시 연 뒤에도 AI가 남긴 그대로인 선과 묶음은 거두고, 사람이 고친 것은 남는다', () => {
  const first = open(), { store, lines, hand } = first, mine = store.promoteSubjectToFrame({ label: '이번 주', cardIds: ['a', 'b'] }).frame.frameId;
  const frame = (label, cardIds) => { const before = store.serialize(), { frameId } = store.promoteSubjectToFrame({ label, cardIds }).frame; hand.noteFrames([frameId], before, claude); return frameId; };
  const join = (from, to, label) => { const { connector } = lines.addConnector({ from, to, label }); hand.noteLines([{ id: connector.id, before: null, after: connector }], claude); return connector.id; };
  frame('결산', ['b', 'c']); store.updateFrameMetadata(frame('급한 것', ['d']), { label: '금요일까지' }); // the person's word for it
  join('a', 'b', '근거'); lines.updateConnector(join('b', 'c', '참고'), { label: '우리 기준' });
  lines.addConnector({ from: 'c', to: 'd', label: '사람이 그음' });
  const older = open(first.records()); // saved before this was kept
  assert.deepEqual([older.hand.takeBack(['all'], { agent: claude }).lines, older.store.listFrames().length], [undefined, 3], '옛 기록은 그대로 열리고, 누가 만들었는지 모르는 것은 남는다');
  const again = open(open(first.save()).save()); // closed and opened twice
  const back = again.hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([back.lines, back.frames], [1, 1]);
  assert.deepEqual(back.kept.map(item => [item.title, item.why]), [['우리 기준', AgentDesk.KEPT.line], ['금요일까지', AgentDesk.KEPT.frame]], '다시 연 뒤에도 무엇을 왜 남겼는지 말한다');
  assert.deepEqual(again.lines.listConnectors().map(line => line.label), ['우리 기준', '사람이 그음']);
  assert.deepEqual(again.store.listFrames().map(one => [one.label, [...one.cardIds].sort().join('')]), [['이번 주', 'ab'], ['금요일까지', 'd']], '사람의 묶음에서 데려온 카드는 돌아간다');
  assert.equal(mine, again.store.listFrames()[0].frameId);
  const other = open(first.save());
  assert.equal(other.hand.takeBack(['all'], { agent: { name: 'codex', run: 'bbbb2222' } }).lines, undefined, '다른 대화가 만든 것은 거두지 않는다');
});

test('창을 다시 연 뒤에도 AI가 그린 그대로인 강조는 거두고, 사람이 글을 적거나 옮긴 강조는 남는다', () => {
  const first = open(), draw = (id, text) => { const shape = first.draw({ id, text }); first.hand.noteShape(shape, claude); return shape; };
  draw('plain', '확인'); draw('worded', '확인')._labelText = '금요일까지 답할 것'; draw('moved', '여기').rect.x += 60;
  first.draw({ id: 'mine', text: '사람이 그림' });
  const older = open(first.records()); // saved before this was kept
  assert.deepEqual([older.hand.takeBack(['all'], { agent: claude }).drawings, older.shapes.length], [undefined, 4], '옛 기록의 강조는 누가 그렸는지 몰라 그대로 남는다');
  const again = open(open(first.save()).save()), back = again.hand.takeBack(['all'], { agent: claude }); // closed and opened twice
  assert.equal(back.drawings, 1);
  assert.deepEqual(back.kept.map(item => [item.title, item.why]), [['금요일까지 답할 것', AgentDesk.KEPT.drawing], ['여기', AgentDesk.KEPT.drawing]]);
  assert.deepEqual(again.shapes.map(shape => shape.id), ['worded', 'moved', 'mine']);
  const other = open(first.save());
  assert.deepEqual([other.hand.takeBack(['all'], { agent: { name: 'codex', run: 'bbbb2222' } }).drawings, other.shapes.length], [undefined, 4], '다른 대화가 그린 것은 거두지 않는다');
});

test('거둔 것을 사람이 되돌린 뒤 다시 거둬 달라고 하면 선과 묶음, 강조도 다시 거둔다', () => {
  const one = open(), { hand, store, lines, groups, shapes } = one, before = store.serialize();
  hand.noteFrames([store.promoteSubjectToFrame({ label: '결산', cardIds: ['a', 'b'] }).frame.frameId], before, claude);
  const { connector } = lines.addConnector({ from: 'c', to: 'd', label: '근거' });
  hand.noteLines([{ id: connector.id, before: null, after: connector }], claude);
  hand.noteShape(one.draw({ id: 'mark', text: '확인' }), claude);
  const back = () => { const { lines: line, frames, drawings } = hand.takeBack(['all'], { agent: claude }); return [line, frames, drawings]; };
  const undo = () => { const { frames, connectorChanges, createdShapes } = groups.at(-1).before; store.hydrate(frames); for (const change of connectorChanges) lines.addConnector(change.before); createdShapes.forEach(one.draw); };
  assert.deepEqual(back(), [1, 1, 1]);
  assert.deepEqual([lines.listConnectors().length, store.listFrames().length, shapes.length], [0, 0, 0]);
  undo();
  assert.deepEqual([lines.listConnectors().length, store.listFrames().length, shapes.length], [1, 1, 1]);
  assert.deepEqual(back(), [1, 1, 1], '한 번 되돌렸다고 사람의 것이 되지는 않는다');
  undo(); shapes[0]._labelText = '금요일까지';
  assert.deepEqual(back(), [1, 1, undefined], '되돌린 뒤에 사람이 글을 적은 강조는 남는다');
  store.promoteSubjectToFrame({ label: '결산', cardIds: ['a', 'b'] }); // the person's own, by the name of the one that is gone: it gets the same id
  assert.equal(store.listFrames()[0].frameId, groups[0].before.frames.frames[0].frameId);
  assert.deepEqual([back(), store.listFrames().length], [[undefined, undefined, undefined], 1], '사람이 다시 만든 묶음은 사람의 것이다');
});

test('사람이 선을 이은 AI 묶음은 거두지 않고, 다른 대화 AI가 이은 선은 ⌘Z로 돌아온다', () => {
  const codex = { name: 'codex-mcp-client', run: 'bbbb2222' };
  const setup = () => {
    const one = open(), { hand, store, lines } = one;
    const frame = (label, cardIds) => { const before = store.serialize(), { frameId } = store.promoteSubjectToFrame({ label, cardIds }).frame; hand.noteFrames([frameId], before, claude); return frameId; };
    const userLinked = frame('견적', ['a', 'b']);
    const relined = frame('검토', ['c']);
    const crossRun = frame('정리', ['d']);
    const userLine = lines.addConnector({ from: { kind: 'frame', id: userLinked }, to: 'e', label: '금요일에 물어볼 것' }).connector;
    const editedLine = lines.addConnector({ from: { kind: 'frame', id: relined }, to: 'e', label: '초안' }).connector;
    hand.noteLines([{ id: editedLine.id, before: null, after: editedLine }], claude);
    lines.updateConnector(editedLine.id, { label: '확인함' });
    const otherLine = lines.addConnector({ from: { kind: 'frame', id: crossRun }, to: 'e', label: '다른 대화 참고' }).connector;
    hand.noteLines([{ id: otherLine.id, before: null, after: otherLine }], codex);
    const ownLine = lines.addConnector({ from: { kind: 'frame', id: crossRun }, to: 'a', label: '같은 대화 근거' }).connector;
    hand.noteLines([{ id: ownLine.id, before: null, after: ownLine }], claude);
    return { one, userLinked, relined, crossRun, userLine, editedLine, otherLine, ownLine };
  };
  for (const reopened of [false, true]) {
    const built = setup();
    const cur = reopened ? open(built.one.save()) : built.one;
    const back = cur.hand.takeBack(['all'], { agent: claude });
    assert.deepEqual([back.frames, back.lines], [1, 1], reopened ? '다시 연 뒤' : '같은 창');
    assert.deepEqual(back.kept.map(item => [item.id, item.why]), [
      [built.editedLine.id, AgentDesk.KEPT.line],
      [built.userLinked, AgentDesk.KEPT.linked],
      [built.relined, AgentDesk.KEPT.relined],
    ]);
    assert.deepEqual(cur.store.listFrames().map(f => f.label).sort(), ['검토', '견적']);
    assert.deepEqual(cur.lines.listConnectors().map(l => l.label).sort(), ['금요일에 물어볼 것', '확인함']);
    const undo = cur.groups.at(-1).before;
    assert.deepEqual(undo.connectorChanges.map(c => c.before.label).sort(), ['같은 대화 근거', '다른 대화 참고']);
    cur.store.hydrate(undo.frames);
    for (const change of undo.connectorChanges) cur.lines.addConnector(change.before);
    assert.deepEqual(cur.store.listFrames().map(f => f.label).sort(), ['검토', '견적', '정리']);
    assert.deepEqual(cur.lines.listConnectors().map(l => l.label).sort(), ['같은 대화 근거', '금요일에 물어볼 것', '다른 대화 참고', '확인함']);
  }
});

test('사용자가 상태나 방향, 종류를 바꾼 선과 허락 카드에 답해 바뀐 선은 남고 까닭을 말한다', () => {
  const setup = () => {
    const one = open(), { hand, store, lines, add } = one;
    const join = (id, from, to, more) => { const { connector } = lines.addConnector({ id, from, to, ...more }); hand.noteLines([{ id: connector.id, before: null, after: connector }], claude); return connector; };
    join('done-line', 'a', 'b', { label: '근거', state: 'idle' });
    lines.updateConnector('done-line', { state: 'done' });
    join('dir-line', 'b', 'c', { label: '흐름', direction: 'forward' });
    lines.updateConnector('dir-line', { direction: 'bidirectional' });
    join('kind-line', 'c', 'd', { label: '전달', kind: 'causal' });
    lines.updateConnector('kind-line', { kind: 'deliverable' });
    join('plain-line', 'd', 'e', { label: '참고' });
    const before = store.serialize(), { frameId } = store.promoteSubjectToFrame({ label: '견적', cardIds: ['a'] }).frame;
    hand.noteFrames([frameId], before, claude);
    join('frame-done', { kind: 'frame', id: frameId }, 'e', { label: '승인 대기', state: 'blocked' });
    lines.updateConnector('frame-done', { state: 'done' });
    // Approval card decision updates attached connectors' state (and default labels) to reflect the user's answer.
    const ap1 = add({ id: 'ap1', rect: at(200), _widgetRecord: { id: 'w1', widgetType: 'approval', title: '메일 발송', status: 'pending', decidedAt: null } });
    const ap2 = add({ id: 'ap2', rect: at(500), _widgetRecord: { id: 'w2', widgetType: 'approval', title: '결재 요청', status: 'pending', decidedAt: null } });
    hand.mark(ap1, { agent: claude }); hand.mark(ap2, { agent: claude });
    join('ap-default', 'a', 'ap1', { label: '승인 대기', state: 'active' });
    join('ap-custom', 'b', 'ap2', { label: '발송 대상', state: 'blocked' });
    Object.assign(ap1._widgetRecord, { status: 'approved', decidedAt: 1 });
    lines.updateConnector('ap-default', { state: 'done', label: '승인 완료' });
    Object.assign(ap2._widgetRecord, { status: 'approved', decidedAt: 2 });
    lines.updateConnector('ap-custom', { state: 'done' });
    return { one, frameId };
  };
  for (const reopened of [false, true]) {
    const { one, frameId } = setup();
    let cur = one;
    if (reopened) {
      const saved = one.save();
      const marks = Object.fromEntries([...one.all.values()].map(c => [c.id, one.hand.field(c)]));
      cur = open(saved);
      for (const id of ['ap1', 'ap2']) {
        const src = one.all.get(id), card = cur.add({ id, rect: src.rect, _widgetRecord: structuredClone(src._widgetRecord) });
        cur.hand.restore(card, marks[id]);
      }
    }
    const back = cur.hand.takeBack(['all'], { agent: claude });
    assert.deepEqual([back.lines, back.frames], [1, undefined], reopened ? '다시 연 뒤' : '같은 창');
    assert.deepEqual(cur.lines.listConnectors().map(l => l.id).sort(), ['ap-custom', 'ap-default', 'dir-line', 'done-line', 'frame-done', 'kind-line']);
    const keptById = Object.fromEntries(back.kept.map(item => [item.id, item.why]));
    for (const id of ['done-line', 'dir-line', 'kind-line', 'frame-done', 'ap-default', 'ap-custom']) assert.equal(keptById[id], AgentDesk.KEPT.line);
    assert.equal(keptById[frameId], AgentDesk.KEPT.relined);
    assert.equal(keptById.ap1, '사용자가 이미 승인했어요');
    assert.equal(keptById.ap2, '사용자가 이미 승인했어요');
  }
});

test('사용자가 보드에 넣은 카드들의 선과 묶음도 남기고 보드 모양을 지킨다', () => {
  const build = () => {
    const one = open(), { hand, store, lines } = one;
    const made = hand.lay([{ kind: 'memo', text: '하나' }, { kind: 'memo', text: '둘' }, { kind: 'memo', text: '셋' }], { agent: claude }).created.map(m => m.id);
    const frame = (label, cardIds) => { const before = store.serialize(), { frameId } = store.promoteSubjectToFrame({ label, cardIds }).frame; hand.noteFrames([frameId], before, claude); return frameId; };
    const boardFrame = frame('견적', made.slice(0, 2));
    const mixedFrame = frame('섞인 묶음', [made[2], 'a']);
    const join = (id, from, to, label) => { const { connector } = lines.addConnector({ id, from, to, label }); hand.noteLines([{ id: connector.id, before: null, after: connector }], claude); return connector.id; };
    join('in-board', made[0], made[1], '근거');
    join('frame-to-board', { kind: 'frame', id: boardFrame }, made[2], '연결');
    join('half-board', made[0], 'b', '바깥 연결');
    return { one, made, boardFrame, mixedFrame };
  };
  for (const reopened of [false, true]) {
    const { one, made, boardFrame, mixedFrame } = build();
    let cur = one;
    if (reopened) {
      const saved = one.save();
      const memos = made.map(id => { const c = one.all.get(id); return { id, kind: 'memo', rect: { ...c.rect }, _memoRecord: structuredClone(c._memoRecord), field: one.hand.field(c) }; });
      cur = open(saved);
      for (const m of memos) { const card = cur.add({ id: m.id, kind: 'memo', rect: m.rect, _memoRecord: m._memoRecord }); cur.hand.restore(card, m.field); }
      // re-recall with restored cards present
      cur.hand.recall(saved);
    }
    for (const id of made) cur.all.get(id).dataset.projectionId = 'egd-board-1';
    const back = cur.hand.takeBack(['all'], { agent: claude });
    assert.deepEqual([back.takenBack.length, back.lines, back.frames], [0, 1, 1], reopened ? '다시 연 뒤' : '같은 창');
    assert.deepEqual(cur.lines.listConnectors().map(l => l.id).sort(), ['frame-to-board', 'in-board']);
    assert.deepEqual(cur.store.listFrames().map(f => f.frameId), [boardFrame]);
    const keptById = Object.fromEntries(back.kept.map(item => [item.id, item.why]));
    for (const id of made) assert.equal(keptById[id], AgentDesk.KEPT.board);
    assert.equal(keptById['in-board'], AgentDesk.KEPT.boardLine);
    assert.equal(keptById['frame-to-board'], AgentDesk.KEPT.boardLine);
    assert.equal(keptById[boardFrame], AgentDesk.KEPT.boardFrame);
    assert.equal(keptById[mixedFrame], undefined);
  }
});

test('사용자가 오른쪽 누르기의 그룹으로 묶은 AI 메모도 남고 까닭을 말한다', () => {
  const { hand, all, state, closed } = desk([page]);
  const [flat, nested, loose] = hand.lay(['하나', '둘', '셋'].map(text => ({ kind: 'memo', text })), { agent: claude }).created.map(m => m.id);
  state.canvasGroups = [
    { id: 'g1', viewIds: ['page', flat], groupIds: [] },
    { id: 'g2', viewIds: [nested], groupIds: ['g1'] },
  ];
  assert.equal(hand.about(all.get(flat)).since, AgentDesk.KEPT.grouped);
  assert.equal(hand.about(all.get(nested)).since, AgentDesk.KEPT.grouped);
  const back = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual(closed, [loose]);
  assert.deepEqual(back.kept.map(item => [item.id, item.why]), [[flat, AgentDesk.KEPT.grouped], [nested, AgentDesk.KEPT.grouped]]);
});

test('AI가 놓고 묶은 메모를 되돌렸다가 다시 하기로 살려도 거둘 수 있고, 사람이 넣은 메모는 다시 열어도 남는다', () => {
  const one = open(), { hand, store, all } = one;
  const [memo, dragged] = hand.lay([{ kind: 'memo', text: '하나' }, { kind: 'memo', text: '둘' }], { agent: claude }).created;
  const before = store.serialize(), { frameId } = store.promoteSubjectToFrame({ label: '견적', cardIds: ['a', memo.id] }).frame;
  hand.noteFrames([frameId], before, claude);
  // Redo of step 1 restores the mark written before step 2 added frameId to frames.
  const card = all.get(memo.id);
  delete card._agentMark;
  hand.restore(card, { agentMark: memo.agentMark });
  assert.equal(hand.touched(card), null, 'AI 묶음의 원래 구성원이면 다시 하기 뒤에도 거둘 수 있다');
  // Reopening while the frame is still untouched preserves that.
  const savedClean = one.save(), cleanField = hand.field(card), again = open(savedClean);
  const cardAgain = again.add({ id: memo.id, kind: 'memo', rect: { ...card.rect }, _memoRecord: structuredClone(card._memoRecord) });
  again.hand.restore(cardAgain, cleanField);
  assert.equal(again.hand.touched(cardAgain), null);
  assert.deepEqual(again.hand.takeBack(['all'], { agent: claude }).takenBack.map(c => c.id), [memo.id]);

  // By contrast, a memo the person dragged into the AI's frame stays KEPT.grouped before and after reopen.
  const draggedCard = all.get(dragged.id);
  store.bindCardToFrame(frameId, dragged.id);
  assert.equal(hand.touched(draggedCard), AgentDesk.KEPT.grouped);
  const savedDirty = one.save(), dirtyField = hand.field(draggedCard), reopened = open(savedDirty);
  const draggedAgain = reopened.add({ id: dragged.id, kind: 'memo', rect: { ...draggedCard.rect }, _memoRecord: structuredClone(draggedCard._memoRecord) });
  reopened.hand.restore(draggedAgain, dirtyField);
  assert.equal(reopened.hand.touched(draggedAgain), AgentDesk.KEPT.grouped);
});

test('AI가 제 묶음에서 카드를 빼고 다른 카드를 넣어도 사람이 만진 묶음으로 보지 않는다', () => {
  const one = open(), { hand, store } = one;
  let before = store.serialize();
  const f = store.promoteSubjectToFrame({ label: '견적', cardIds: ['a', 'b'] }).frame.frameId;
  hand.noteFrames([f], before, claude);
  before = store.serialize();
  store.unbindCardFromFrame(f, 'b');
  hand.noteFrames([], before, claude);
  before = store.serialize();
  store.bindCardToFrame(f, 'c');
  hand.noteFrames([f], before, claude);
  const back = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([back.frames, back.kept], [1, []]);
  assert.equal(store.listFrames().length, 0);

  // If the person added a card before AI added another, the frame still stays.
  const two = open();
  before = two.store.serialize();
  const g = two.store.promoteSubjectToFrame({ label: '견적', cardIds: ['a', 'b'] }).frame.frameId;
  two.hand.noteFrames([g], before, claude);
  two.store.bindCardToFrame(g, 'd'); // person adds d
  before = two.store.serialize();
  two.store.bindCardToFrame(g, 'c'); // AI adds c
  two.hand.noteFrames([g], before, claude);
  const keptBack = two.hand.takeBack(['all'], { agent: claude });
  assert.equal(keptBack.frames, undefined);
  assert.deepEqual(keptBack.kept.map(item => [item.id, item.why]), [[g, AgentDesk.KEPT.frame]]);
});

test('있는 묶음에 카드를 더 넣으며 이름을 말하지 않으면, 사람이 지은 이름이 그대로 남는다', () => {
  const at = x => ({ x, y: 200, width: 200, height: 160 }), { all, state } = desk(['a', 'b', 'c'].map((id, i) => ({ id, rect: at(200 + i * 230) })));
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const body = surface.slice(surface.indexOf('      const touchedFrames = [];'), surface.indexOf('      // The outline of a frame follows its cards here too'));
  const store = createEntityFrameStore({ getCardRect: id => all.get(id)?.rect }), named = () => store.listFrames().map(one => [one.label, [...one.cardIds].sort().join(' ')].join(': '));
  state.entityFrames = { promoteSubject: spec => store.promoteSubjectToFrame(spec), getFrame: id => store.getFrame(id), getFrameBySubject: id => store.getFrameBySubject(id) };
  const frames = (...list) => new Function('safePayload', 'state', 'document', 'sanitizeDeskSafeId', 'isDeskCanvasCard', 'notFound', 'beforeRectById', 'persistentEntityGeometry', body)(
    { frames: list }, state, { getElementById: id => all.get(id) || null }, id => id || null, card => !!card, new Set(), new Map(), card => ({ ...card.rect }));
  const { frameId } = store.promoteSubjectToFrame({ subjectId: 'quotes', label: '가온 견적', cardIds: ['a'] }).frame;
  frames({ frameId, cardIds: ['b'] });
  assert.deepEqual(named(), ['가온 견적: a b']);
  frames({ subjectId: 'quotes', cardIds: ['c'] });
  assert.deepEqual(named(), ['가온 견적: a b c']);
  frames({ frameId, label: '최종 견적' });
  assert.deepEqual(named(), ['최종 견적: a b c'], '이름을 바꿔 달라는 부탁은 그대로 된다');
  frames({ cardIds: ['c'] });
  assert.deepEqual(named(), ['최종 견적: a b', '작업 묶음: c'], '새 묶음은 전처럼 이름을 받는다');
});

test('AI가 새로 묶으며 사람의 묶음에서 가져간 카드는, 거두면 사람의 묶음으로 돌아간다', () => {
  const at = x => ({ x, y: 200, width: 200, height: 160 }), { hand, all, state, groups } = desk(['a', 'b', 'c', 'd'].map((id, i) => ({ id, rect: at(200 + i * 230) })));
  const store = createEntityFrameStore({ getCardRect: id => all.get(id)?.rect });
  state.entityFrames = { listFrames: () => store.listFrames(), getFrame: id => store.getFrame(id), serialize: () => store.serialize(), removeFrame: id => store.removeFrame(id), restoreFrame: spec => store.promoteSubjectToFrame({ skipLeftNudge: true, ...spec }) };
  const frame = (label, cardIds) => store.promoteSubjectToFrame({ label, cardIds }).frame.frameId, inFrame = id => [...(store.getFrame(id)?.cardIds || [])].sort();
  const mine = frame('이번 주', ['a', 'b', 'c']);
  let before = store.serialize();
  const first = frame('결산', ['b', 'c', 'd']);
  hand.noteFrames([first], before, claude);
  before = store.serialize();
  const second = frame('급한 것', ['c']); // and once more, out of its own
  hand.noteFrames([second], before, claude);
  assert.deepEqual([inFrame(mine), inFrame(first), inFrame(second)], [['a'], ['b', 'd'], ['c']]);
  assert.equal(hand.takeBack(['all'], { agent: claude }).frames, 2);
  assert.deepEqual(store.listFrames().map(one => [one.label, inFrame(one.frameId)]), [['이번 주', ['a', 'b', 'c']]]);
  assert.deepEqual(groups.at(-1).after.frames.frames.map(one => one.cardIds.length), [3], '되돌리기도 그 모양을 안다');
  store.hydrate(groups.at(-1).before.frames); // the person's undo
  assert.equal(hand.takeBack(['all'], { agent: claude }).frames, 2);
  assert.deepEqual(store.listFrames().map(one => [one.label, inFrame(one.frameId)]), [['이번 주', ['a', 'b', 'c']]], '되돌린 뒤에 다시 거두어도 사람의 묶음으로 돌아간다');
});

test('사람이 고친 표는 AI가 기억하던 글로 덮지 않는다: 짚어 말하면 먼저 읽게 하고, 짐작한 것이면 옆에 놓는다', () => {
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const from = surface.indexOf("const updateCardId = placementDecision?.action === 'update-existing'"), body = surface.slice(from, surface.indexOf('if (targetCardId) return unavailableTarget();', from));
  const { hand, all } = desk([{ id: 'table', rect: { x: 200, y: 200, width: 460, height: 260 }, _widgetRecord: { title: '견적 비교', rows: [['단가', '1,200원']] } }]), table = all.get('table');
  table._renderWidgetRecord = widget => { table._widgetRecord = structuredClone(widget); return true; };
  hand.mark(table, { agent: claude });
  const write = (rows, targetCardId = null) => {
    const scope = { hand, targetCardId, placementDecision: { action: 'update-existing', updateCardId: 'table' }, validated: { widget: { title: '견적 비교', rows } }, document: { getElementById: id => all.get(id) || null },
      isDeskCanvasCard: card => !!card, isCardHumanLocked: () => false, cloneJson: value => structuredClone(value ?? null), persistentEntityGeometry: card => ({ ...card.rect }), unavailableTarget: () => ({ ok: false }),
      chromeless: false, recommendedSize: null, liveTopography: null, layoutMod: null, cleanIntent: null, runWidgetPostPlacementSelfAudit: () => ({}), markAgendaDirty() {}, refreshDeskMinimap() {}, scheduleDeskSessionSave() {},
      state: {}, undoGroupId: 'u', rollbackBoardId: 'b', activeBoardId: 'b', widgetWarnings: [], whereLaid: () => ({}) };
    return new Function(...Object.keys(scope), `${body}}\nreturn 'beside';`)(...Object.values(scope));
  };
  const cells = () => table._widgetRecord.rows.map(row => row.join(' '));
  assert.equal(write([['단가', '1,200원'], ['납기', '7일']], 'table').ok, true, 'AI가 놓은 그대로면 전처럼 고친다');
  table._widgetRecord.rows[0][1] = '1,150원'; // the person, over the old price
  const more = [['단가', '1,200원'], ['납기', '7일'], ['배송비', '무료']];
  const refused = write(more, 'table');
  assert.deepEqual([refused.ok, refused.status, refused.code], [false, 409, 'DESK_EDIT_UNAVAILABLE']);
  assert.match(refused.error, /사용자가 고쳤어요.*egdesk_read_card/);
  assert.equal(write(more), 'beside', '이름을 대지 않았으면 고친 표는 두고 새 표를 옆에 놓는다');
  assert.deepEqual(cells(), ['단가 1,150원', '납기 7일']);
  assert.equal(write([['단가', '1,150원'], ...more.slice(1)], 'table').ok, true, '읽고 다시 보낸 것은 받는다');
  assert.equal(write([['단가', '1,150원'], ...more.slice(1), ['최소', '500개']], 'table').ok, true, '그 뒤로 사람이 손대지 않았으면 또 묻지 않는다');
  assert.deepEqual(cells(), ['단가 1,150원', '납기 7일', '배송비 무료', '최소 500개']);
  assert.equal(hand.touched(table), AgentDesk.KEPT.changed, '사람의 글이 든 표라서 거둘 때에는 남는다');
  table._widgetRecord.rows[1][1] = '5일';
  assert.equal(write(more, 'table').ok, false, '사람이 또 고치면 다시 읽게 한다');
});

// What the surface does with a widget an Agent sends: write a card again, refuse, or `null` for "lay a new one".
const writeWidget = ({ hand, all }, widget, more) => {
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const from = surface.indexOf("if (targetCardId) {\n            placementDecision = { action: 'update-existing'"), body = surface.slice(from, surface.indexOf('if (targetCardId) return unavailableTarget();', from));
  const scope = { hand, placementDecision: null, validated: { widget }, document: { getElementById: id => all.get(id) || null }, isDeskCanvasCard: card => !!card, isCardHumanLocked: () => false,
    cloneJson: value => structuredClone(value ?? null), persistentEntityGeometry: card => ({ ...card.rect }), unavailableTarget: () => ({ ok: false }), chromeless: false, recommendedSize: null, targetCardId: null, cleanIntent: null,
    solverIntent: null, liveTopography: null, layoutMod: null, runWidgetPostPlacementSelfAudit: () => ({}), markAgendaDirty() {}, refreshDeskMinimap() {}, scheduleDeskSessionSave() {}, state: {}, undoGroupId: 'u',
    rollbackBoardId: 'b', activeBoardId: 'b', widgetWarnings: [], whereLaid: () => ({}), ...more };
  return new Function(...Object.keys(scope), `${body}}\nreturn null;`)(...Object.values(scope));
};
const paper = card => Object.assign(card, { _renderWidgetRecord: widget => { card._widgetRecord = structuredClone(widget); return true; } });

test('사람이 답한 허락 카드는 AI가 몇 번을 다시 써도 승인 대기로 돌아가지 않고, 무엇이라고 답했는지를 말한다', () => {
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const from = surface.indexOf("const updateCardId = placementDecision?.action === 'update-existing'"), body = surface.slice(from, surface.indexOf('if (targetCardId) return unavailableTarget();', from));
  const asked = { widgetType: 'approval', title: '메일 보내기', headline: '가온에 견적 요청 메일을 보낼까요?', status: 'pending', cancelLabel: '취소', decidedAt: null };
  const { hand, all, closed } = desk(['yes', 'no', 'back', 'waits'].map((id, i) => ({ id, rect: { x: 126 + i * 330, y: 200, width: 300, height: 260 }, _widgetRecord: { ...asked, id } })));
  for (const card of all.values()) { card._renderWidgetRecord = widget => { card._widgetRecord = structuredClone(widget); return true; }; hand.mark(card, { agent: claude }); }
  const write = (id, targetCardId = id) => {
    const scope = { hand, targetCardId, placementDecision: { action: 'update-existing', updateCardId: id }, validated: { widget: { ...asked, id } }, document: { getElementById: one => all.get(one) || null },
      isDeskCanvasCard: card => !!card, isCardHumanLocked: () => false, cloneJson: value => structuredClone(value ?? null), persistentEntityGeometry: card => ({ ...card.rect }), unavailableTarget: () => ({ ok: false }),
      chromeless: false, recommendedSize: null, liveTopography: null, layoutMod: null, cleanIntent: null, runWidgetPostPlacementSelfAudit: () => ({}), markAgendaDirty() {}, refreshDeskMinimap() {}, scheduleDeskSessionSave() {},
      state: {}, undoGroupId: 'u', rollbackBoardId: 'b', activeBoardId: 'b', widgetWarnings: [], whereLaid: () => ({}) };
    return new Function(...Object.keys(scope), `${body}}\nreturn 'beside';`)(...Object.values(scope));
  };
  const answer = (id, more) => Object.assign(all.get(id)._widgetRecord, { decidedAt: 1, ...more }); // the person presses
  answer('yes', { status: 'approved' }); answer('no', { status: 'cancelled' }); answer('back', { status: 'cancelled', rejectMode: true, cancelLabel: '반려' });
  for (const [id, said] of [['yes', '승인'], ['no', '취소'], ['back', '반려']]) {
    for (let time = 0; time < 3; time += 1) {
      const refused = write(id);
      assert.deepEqual([refused.ok, refused.status, refused.code], [false, 409, 'DESK_EDIT_UNAVAILABLE']);
      assert.match(refused.error, new RegExp(`사용자가 이미 ${said}했어요.*targetCardId 없이`));
    }
    assert.equal(write(id, null), 'beside', '카드를 말하지 않았으면 옆에 새로 묻는다');
    assert.notEqual(all.get(id)._widgetRecord.status, 'pending');
    assert.equal(hand.about(all.get(id)).since, `사용자가 이미 ${said}했어요`);
  }
  assert.equal(write('waits').ok, true, '아직 답하지 않은 카드는 전처럼 고친다');
  const { kept } = hand.takeBack(['all'], { agent: claude });
  assert.deepEqual([closed, kept.map(item => item.why)], [['waits'], ['사용자가 이미 승인했어요', '사용자가 이미 취소했어요', '사용자가 이미 반려했어요']]);
});

test('사람이 고친 표와 같은 이름으로 또 놓아도 표가 쌓이지 않는다: 한 번 옆에 놓고, 그 뒤로는 옆에 놓은 제 표를 고친다', async () => {
  const layoutMod = await import('../overlay/resources/EGDeskCanvasLayout.sys.mjs'), near = ['egd-browser-card-1'];
  const board = desk([{ ...page, id: near[0] }]), { hand, all, add } = board, tables = () => [...all.values()].filter(card => card._widgetRecord);
  const lay = rows => {
    const widget = { title: '견적 비교', rows }, solverIntent = { title: widget.title, anchorIds: near, size: { width: 460, height: 260 } };
    const liveTopography = { cards: [...all.values()].map(card => ({ id: card.id, kind: card.kind, title: card.title, rect: card.rect, anchorIds: card._placementMeta?.anchorIds })) };
    const done = writeWidget(board, widget, { layoutMod, liveTopography, solverIntent, cleanIntent: { anchorIds: near } });
    if (done) return done;
    const n = tables().length, table = paper(add({ id: `egd-widget-card-${n + 2}`, title: widget.title, rect: { x: 1100 + n * 500, y: 162, width: 460, height: 260 }, _widgetRecord: widget, _placementMeta: { anchorIds: near } }));
    hand.mark(table, { agent: claude });
    return table;
  };
  lay([['단가', '1,200원']]);
  lay([['단가', '1,200원'], ['납기', '7일']]);
  assert.equal(tables().length, 1, '사람이 손대지 않은 제 표는 전처럼 그 자리에서 고친다');
  tables()[0]._widgetRecord.rows[0][1] = '1,150원'; // the person
  for (const row of [['배송비', '무료'], ['최소', '500개'], ['결제', '월말']]) lay([['단가', '1,200원'], row]);
  assert.deepEqual(tables().map(card => card._widgetRecord.rows.map(row => row.join(' '))), [['단가 1,150원', '납기 7일'], ['단가 1,200원', '결제 월말']]);
});

test('누가 썼는지 적히지 않은 표(표식이 생기기 전 판에서 놓인 표)도 사람이 고쳤을 수 있으니 먼저 읽게 한다', () => {
  const board = desk([{ id: 'table', rect: { x: 200, y: 200, width: 460, height: 260 }, _widgetRecord: { title: '견적 비교', rows: [['단가', '1,150원']] } }, page]), table = paper(board.all.get('table')), { hand } = board;
  const write = (rows, more = { targetCardId: 'table' }) => writeWidget(board, { title: '견적 비교', rows }, more), cells = () => table._widgetRecord.rows.map(row => row.join(' '));
  const refused = write([['단가', '1,200원'], ['납기', '7일']]);
  assert.deepEqual([refused.ok, refused.status, refused.code], [false, 409, 'DESK_EDIT_UNAVAILABLE']);
  assert.match(refused.error, /^사용자가 고쳤을 수 있어요\..*egdesk_read_card/);
  assert.equal(write([['단가', '1,150원'], ['납기', '7일']]).ok, true, '읽고 다시 보낸 것은 받는다');
  assert.equal(write([['단가', '1,150원'], ['납기', '7일'], ['배송비', '무료']]).ok, true, 'AI가 쓴 그대로면 또 묻지 않는다');
  table._widgetRecord.rows[1][1] = '5일'; // the person
  assert.equal(write([['단가', '1,150원'], ['납기', '7일'], ['배송비', '무료'], ['최소', '500개']]).ok, false, '그 뒤로 사람이 고친 것도 지킨다');
  assert.deepEqual(cells(), ['단가 1,150원', '납기 5일', '배송비 무료']);
  assert.equal(hand.touched(table), AgentDesk.KEPT.person, '거둘 때에는 전처럼 사람의 카드다');
  assert.equal(write([], { targetCardId: 'page' }), null, '표가 아닌 카드를 표로 고치라는 말에는 읽으라고 하지 않는다');
});

test('폴더 카드에 보이는 파일만 이름으로 열고, 셋을 부탁하면 나란히 놓는다', async () => {
  const names = ['가온 견적.md', '나래 견적.md', '다온 견적.md'];
  const rows = [...names.map(name => ({ dataset: { kind: 'file', name, relativePath: `안/${name}` }, closest: () => null })), { dataset: { kind: 'file', name: '지운 것.md', relativePath: '지운 것.md' }, closest: () => null },
    { dataset: { kind: 'file', name: '접힌 것.md', relativePath: 'x' }, closest: () => ({}) }];
  const folder = { id: 'folder', kind: 'file', title: '견적 비교', rect: { x: 122, y: 600, width: 300, height: 200 }, _fileRecord: { root: { rootId: 'root-1', directoryId: 'd', name: '견적 비교' } },
    _fileView: { snapshot: () => ({}), element: { querySelectorAll: () => rows } } };
  const { hand, all } = desk([folder]);
  assert.deepEqual(hand.about(all.get('folder')).files, [...names, '지운 것.md'], '접힌 폴더 안은 알려 주지 않는다');
  const found = await hand.lookUp([...names, '접힌 것.md', '지운 것.md'].map(name => ({ kind: 'file', folder: 'folder', name })));
  const laid = hand.lay(found, { agent: claude });
  assert.deepEqual(laid.created.map(item => item.record.fileId), names.map(name => `root-1:안/${name}`));
  assert.deepEqual(laid.refused, [{ name: '접힌 것.md', why: AgentDesk.KEPT.unlisted }, { name: '지운 것.md', why: AgentDesk.KEPT.shut }]);
  assert.deepEqual(hand.whereAre(laid.created.map(item => item.id)).map(card => card.title), names, '폴더 이름이 아니라 연 파일 이름으로 말한다');
  const rects = laid.created.map(item => item.geometry);
  assert.ok(rects.every(seen) && rects.every((r, i) => rects.every((o, j) => i === j || apart(r, o, 16))) && rects.every(r => apart(r, folder.rect, 16)), JSON.stringify(rects));
  assert.deepEqual(hand.lay(found.slice(0, 1), { agent: claude }).open, [laid.created[0].id], '열린 파일은 또 열지 않는다');
});

test('이름이 디스크에 풀려 적힌 한글 파일도 AI가 붙여 쓴 이름으로 열리고, 목록은 붙은 이름을 알려 준다', async () => {
  const name = '가온 견적.md', onDisk = name.normalize('NFD'), row = { dataset: { kind: 'file', name: onDisk, relativePath: onDisk }, closest: () => null };
  const { hand, all } = desk([{ id: 'folder', kind: 'file', title: '견적', rect: { x: 122, y: 600, width: 300, height: 200 }, _fileRecord: { root: { rootId: 'root-1', directoryId: 'd', name: '견적' } },
    _fileView: { snapshot: () => ({}), element: { querySelectorAll: () => [row] } } }]);
  assert.deepEqual(hand.about(all.get('folder')).files, [name]);
  for (const said of [name, onDisk]) assert.equal((await hand.lookUp([{ kind: 'file', folder: 'folder', name: said }]))[0].record?.fileId, `root-1:${onDisk}`, '디스크에는 적힌 그대로 묻는다');
});

test('어제 닫은 카드는 두었던 자리로 돌아오고, 그 자리가 찼으면 보이는 빈 자리에 놓인다', async () => {
  const { hand, all, state, closed } = desk([page]);
  const memo = (id, x, y, more = {}) => ({ id, type: 'memo', geometry: { x, y, width: 240, height: 160 }, runtimeState: { id: `m-${id}`, text: `${id}의 글`, anchor: { kind: 'canvas' } }, ...more });
  state.kept = { 41: [memo('free', 1060, 200), memo('taken', 600, 200), memo('broken', 1060, 420, { broken: true }), { id: 'page-again', type: 'browser', geometry: { x: 0, y: 0, width: 400, height: 300 }, runtimeState: { uri: page.url } }] };
  state.activeEntityId = 'page';
  const ask = id => ({ kind: 'earlier', id, generation: 41, when: '어제 18:20' });
  const laid = hand.lay(await hand.lookUp(['free', 'taken', 'broken', 'page-again', 'never'].map(ask)), { agent: claude });
  assert.deepEqual(laid.created.map(item => item.id), ['free', 'taken']);
  for (const item of laid.created) {
    const saved = JSON.parse(JSON.stringify(hand.field(all.get(item.id))));
    assert.equal(item.agentMark.placement, 'reopened');
    assert.equal(AgentDesk.normalizeAgentMark(saved.agentMark).placement, 'reopened');
  }
  assert.deepEqual([all.get('free').rect.x, all.get('free').rect.y], [1060, 200]);
  assert.ok(seen(all.get('taken').rect) && apart(all.get('taken').rect, page.rect, 16) && apart(all.get('taken').rect, all.get('free').rect, 16), JSON.stringify(all.get('taken').rect));
  assert.deepEqual(laid.open, ['page'], '이미 펼친 페이지는 한 장 더 열지 않는다');
  assert.deepEqual(laid.refused, [{ id: 'never', why: AgentDesk.KEPT.unkept }, { id: 'broken', why: AgentDesk.KEPT.unopened }]);
  assert.ok(!all.has('broken'), '열지 못한 자리표시는 남기지 않는다');
  assert.equal(state.activeEntityId, 'page', '사람이 쓰던 카드가 그대로 골라져 있다');
  assert.equal(state.surface.restoring, false);
  assert.equal(hand.about(all.get('free')).why, '어제 18:20에 책상에 있던 카드');
  assert.equal(all.get('free')._memoRecord.text, 'free의 글');
  assert.deepEqual((await hand.lookUp([{ kind: 'earlier', id: 'free', generation: 7 }]))[0].saved, null, '기록을 못 읽으면 없는 것으로 다룬다');
  hand.takeBack(['all'], { agent: claude });
  assert.deepEqual(closed.sort(), ['free', 'taken']);
});

test('어제 닫은 여러 장을 함께 열면 사람이 겹쳐 두었던 모양 그대로 돌아오고, 자리가 바뀐 카드는 피한다', async () => {
  const memo = (id, x, y) => ({ id, type: 'memo', geometry: { x, y, width: 240, height: 160 }, runtimeState: { id: `m-${id}`, text: `${id}의 글`, anchor: { kind: 'canvas' } } });
  const kept = [memo('stayed', 160, 200), memo('over', 296, 314), { id: 'again', type: 'browser', geometry: { x: 720, y: 162, width: 518, height: 432 }, runtimeState: { uri: 'http://gongbang.example/visit' } }];
  const open = async stayed => {
    const { hand, all, state } = desk([{ id: 'stayed', kind: 'memo', rect: stayed }]);
    state.kept = { 41: kept };
    const laid = hand.lay(await hand.lookUp(['again', 'over'].map(id => ({ kind: 'earlier', id, generation: 41, when: '어제 18:20' }))), { agent: claude });
    assert.equal(laid.created.length, 2);
    return { hand, all, said: hand.whereAre(['over', 'again']) };
  };
  const before = await open({ x: 160, y: 200, width: 240, height: 160 });
  assert.deepEqual([before.all.get('over').rect.x, before.all.get('over').rect.y], [296, 314], '겹쳐 두었던 메모가 그 자리로 돌아온다');
  assert.deepEqual([before.all.get('again').rect.x, before.all.get('again').rect.y], [720, 162]);
  assert.ok(before.said.every(card => card.inView && !card.covers), '사람이 둔 모양이라 고치라고 말하지 않는다');
  before.all.get('over').rect.y = 210;
  assert.equal(before.hand.whereAre(['over'])[0].covers[0].id, 'stayed', '그 뒤 자리가 바뀌면 덮는다고 말한다');
  const moved = await open({ x: 330, y: 330, width: 240, height: 160 }), rects = [...moved.all.values()].map(card => card.rect);
  assert.ok(rects.every((a, i) => rects.every((b, j) => i === j || apart(a, b, 16))), JSON.stringify(rects));
  assert.ok(moved.said.every(card => card.inView && !card.covers));
});

test('어제 닫은 페이지를 다시 열어도 거기 붙은 메모는 사람이 둔 자리에 남고, 붙은 채다', async () => {
  const old = { x: 720, y: 162, width: 518, height: 432 }, lay = { x: 512, y: 422, width: 340, height: 202 }; // the memo lies across the corner of the page
  const tied = { text: '방문 핵심', updatedAt: 1, anchor: MemoState.memoAnchorBeside(lay, { id: 'again', rect: old, label: '공방 방문 안내' }) };
  const page = { id: 'again', type: 'browser', geometry: old, runtimeState: { uri: 'http://gongbang.example/visit' } };
  const open = async (kept, ids, cards) => {
    const set = desk(cards);
    set.state.kept = { 41: kept };
    const laid = set.hand.lay(await set.hand.lookUp(ids.map(id => ({ kind: 'earlier', id, generation: 41, when: '어제 18:20' }))), { agent: claude });
    assert.equal(laid.created.length, ids.length);
    set.follow();
    return { ...set, at: id => set.all.get(id).rect, anchor: id => set.all.get(id)._memoRecord.anchor };
  };
  const note = { id: 'note', kind: 'memo', rect: lay, _memoRecord: tied };
  const back = await open([page], ['again'], [note]);
  assert.deepEqual(back.at('again'), old, '그 위에 걸쳐 둔 메모 때문에 다른 자리로 가지 않는다');
  assert.deepEqual(back.at('note'), lay);
  assert.ok(back.hand.whereAre(['again', 'note']).every(card => !card.covers), '사람이 둔 모양이라 고치라고 말하지 않는다');

  const other = { id: 'other', rect: { x: 900, y: 200, width: 300, height: 300 } }, elsewhere = await open([page], ['again'], [note, other]);
  assert.notDeepEqual(elsewhere.at('again'), old, '그 자리에 새 카드가 있으면 다른 자리에 선다');
  assert.deepEqual(elsewhere.at('note'), lay, '페이지가 옮겨 간 만큼 메모가 끌려가지 않는다');
  assert.equal(elsewhere.anchor('note').cardId, 'again');
  for (const id of ['note', 'other']) assert.ok(apart(elsewhere.at('again'), elsewhere.at(id), 16), `${id} ${JSON.stringify(elsewhere.at('again'))}`);

  const own = desk([other]); // the same with a memo the Agent laid: it did not move, so it is still the Agent's to clear
  own.state.kept = { 41: [page] };
  own.add(note);
  own.hand.mark(own.all.get('note'), { agent: claude });
  own.hand.lay(await own.hand.lookUp([{ kind: 'earlier', id: 'again', generation: 41, when: '어제 18:20' }]), { agent: claude });
  own.follow();
  assert.deepEqual(own.all.get('note').rect, lay);
  assert.deepEqual(own.hand.takeBack(['all'], { agent: claude }).kept, []);

  const memo = { id: 'note', type: 'memo', geometry: lay, runtimeState: tied };
  for (const ids of [['note', 'again'], ['again', 'note']]) {
    const both = await open([page, memo], ids, []);
    assert.deepEqual([both.at('again'), both.at('note'), both.anchor('note').cardId], [old, lay, 'again'], `함께 돌아오면 둔 모양과 이음이 그대로다: ${ids}`);
  }
});

test('묶음을 기준으로 말하면 묶음 옆에 놓인다', () => {
  const { hand, all, frames } = desk([{ id: 'a', rect: { x: 160, y: 200, width: 240, height: 160 } }, { id: 'b', rect: { x: 160, y: 400, width: 240, height: 160 } }]);
  frames.push({ frameId: 'frame-1', cardIds: ['a', 'b'], rect: { x: 140, y: 150, width: 280, height: 430 } });
  const memo = all.get(hand.lay([{ kind: 'memo', text: '이 묶음의 결론', near: ['frame-1'] }], { agent: claude }).created[0].id);
  assert.ok(apart(memo.rect, frames[0].rect, 16) && memo.rect.x - right(frames[0].rect) <= 40, JSON.stringify(memo.rect));
});

test('상관없는 묶음의 빈 자리에는 놓지 않고, 말하는 카드가 든 묶음 안에는 다른 자리가 없을 때 놓인다', () => {
  const inside = { id: 'in', rect: { x: 160, y: 200, width: 240, height: 160 } }, group = { frameId: 'g', cardIds: ['in'], rect: { x: 122, y: 150, width: 1294, height: 668 } };
  for (const [near, seenThere] of [[[], false], [['in'], true]]) {
    const { hand, frames } = desk([inside]);
    frames.push(group);
    const at = hand.lay([{ kind: 'memo', text: '한 줄', near }], { agent: claude }).created[0].geometry;
    assert.equal(apart(at, group.rect), !seenThere, JSON.stringify(at));
    assert.ok(apart(at, inside.rect, 16) && seen(at) === seenThere, JSON.stringify(at));
  }
});

test('접힌 묶음 옆에 놓아도, 묶음을 펼쳤을 때 안의 카드와 겹치지 않는다', () => {
  const inside = [{ x: 300, y: 190, width: 420, height: 380 }, { x: 744, y: 190, width: 300, height: 380 }];
  const { hand, frames } = desk(inside.map((rect, i) => ({ id: 'in-' + i, rect, dataset: { egdEntityFrameHidden: 'true' } })));
  frames.push({ frameId: 'f', cardIds: ['in-0', 'in-1'], rect: { x: 276, y: 130, width: 240, height: 84 }, whole: { x: 276, y: 130, width: 792, height: 464 } });
  const at = hand.lay([{ kind: 'memo', text: '묶음 이야기', near: ['f'] }], { agent: claude }).created[0].geometry;
  assert.ok(seen(at) && inside.every(rect => apart(at, rect, 16)), JSON.stringify(at));
});

test('화면 밖에 둘 때는 위쪽 막대나 아래 도구줄 밑에 반쯤 걸치지 않는다', () => {
  const bar = (x, y, width, height) => ({ hidden: false, look: { display: 'block', visibility: 'visible', opacity: '1' }, getBoundingClientRect: () => ({ left: x, top: y, width, height }) });
  const edges = { 'egd-desk-rail': bar(0, 0, 1440, 52), 'egd-dock': bar(557, 843, 327, 44) };
  const row = { id: 'row', rect: { x: 122, y: 300, width: 1294, height: 300 } };
  for (const side of ['below', 'above', 'right']) {
    const { hand } = desk([row], [], edges);
    const [{ geometry: at }] = hand.lay([{ kind: 'browser', url: 'https://example.com/', near: ['row'], side }], { agent: claude }).created;
    for (const [name, { getBoundingClientRect }] of Object.entries(edges)) {
      const { left, top, width, height } = getBoundingClientRect();
      assert.ok(at.x >= left + width || at.x + at.width <= left || at.y >= top + height || at.y + at.height <= top, `${side}: ${name} 밑에 걸친다 ${JSON.stringify(at)}`);
    }
  }
});

test('저장한 보드에 놓는 카드는 보드에 넣을지 묻는 띠가 떠도 글이 잘리지 않는다', () => {
  const tall = board => {
    const { hand, add, state } = desk();
    if (board) state.boards = { activeProjectionId: 'board-1' };
    const card = add({ id: 'w', rect: { x: 0, y: 0, width: 668, height: 214 } });
    const paper = { matches: () => false, querySelectorAll: () => [], get clientHeight() { return card.rect.height - 39; }, get scrollHeight() { return Math.max(this.clientHeight, 151); }, clientWidth: 600, scrollWidth: 600 };
    card.querySelector = () => paper;
    hand.settle(card, { size: { width: 668, height: 214 }, least: { width: 320, height: 150 } });
    return card.rect.height;
  };
  assert.equal(tall(false), 214);
  assert.ok(tall(true) - 39 - 29 >= 151, `띠 29px 아래에도 글 151px이 들어간다: ${tall(true)}`);
});

test('자리에 맞춰 크기를 바꾼 카드는 다른 배율에서도 글이 잘리지 않게 여유를 둔다', () => {
  const settled = (floor, need) => {
    const { hand, add } = desk([{ id: 'floor', rect: { x: 122, y: 106 + floor, width: 1294, height: 712 - floor } }]);
    const card = add({ id: 'w', rect: { x: 0, y: 0, width: 470, height: 300 } });
    const paper = { matches: () => false, querySelectorAll: () => [], get clientHeight() { return card.rect.height - 60; }, get scrollHeight() { return Math.max(this.clientHeight, need); }, clientWidth: 400, scrollWidth: 400 };
    card.querySelector = () => paper;
    return { inSight: hand.settle(card, { size: { width: 470, height: 300 }, least: { width: 320, height: 200 } }), spare: card.rect.height - 60 - need, rect: card.rect };
  };
  assert.deepEqual(settled(500, 240), { inSight: true, spare: 0, rect: settled(500, 240).rect }, '부탁한 크기 그대로면 손대지 않는다');
  assert.deepEqual([settled(290, 180).inSight, settled(290, 180).spare >= 10], [true, true], '줄였으면 여유가 남는다');
  assert.ok(settled(500, 262).spare >= 10, '키웠을 때도 여유가 남는다');
  assert.equal(settled(290, 204).inSight, false, '여유까지 들어갈 자리가 아니면 보이는 척 욱여넣지 않는다');
});

test('글이 다 보이는 크기의 그림은 보이는 자리가 몇 px 모자라도 위 카드에 바짝 붙지 않는다', () => {
  const above = { x: 122, y: 106, width: 1294, height: 400 }, { hand, add } = desk([{ id: 'above', rect: above }]);
  const card = add({ id: 'w', rect: { x: 0, y: 0, width: 470, height: 292 } });
  const paper = { matches: () => false, querySelectorAll: () => [], get clientHeight() { return card.rect.height - 60; }, get scrollHeight() { return Math.max(this.clientHeight, 230); }, clientWidth: 400, scrollWidth: 400 };
  card.querySelector = () => paper;
  hand.settle(card, { size: { width: 470, height: 292 }, least: { width: 320, height: 150 } });
  assert.deepEqual([card.rect.width, card.rect.height], [470, 292]);
  assert.ok(card.rect.y >= bottom(above) + 32, JSON.stringify(card.rect));
});

test('멀리서 보고 있을 때 놓은 카드는 위 카드와 화면에서 32px 떨어진다', () => {
  for (const [zoom, room] of [[1, 32], [1.35, 32], [0.7, 46], [0.5, 64]]) {
    const { hand, state } = desk([{ id: 'above', rect: { x: 122, y: 106, width: 1294, height: 300 } }]);
    state.zoom = zoom;
    const at = hand.lay([{ kind: 'browser', url: 'https://example.com/', near: ['above'], side: 'below' }], { agent: claude }).created[0].geometry;
    assert.equal(at.y - 406, room, `배율 ${zoom}: ${JSON.stringify(at)}`);
  }
});

test('사람이 고른 카드를 여럿이면 여럿으로, 고르지 않았으면 없다고 말한다', () => {
  const at = x => ({ x, y: 200, width: 240, height: 160 }), { hand, all, state } = desk(['a', 'b', 'c'].map((id, i) => ({ id, rect: at(160 + i * 280) })));
  assert.deepEqual(hand.chosen(), { selectedCardId: null });
  for (const id of ['a', 'c']) all.get(id).classList = { contains: name => ['egd-canvas-card', 'egd-entity-selected'].includes(name) };
  state.activeEntityId = 'c';
  assert.deepEqual(hand.chosen(), { selectedCardId: 'c', selectedCardIds: ['a', 'c'] });
  all.get('a').classList = all.get('b').classList;
  assert.deepEqual(hand.chosen(), { selectedCardId: 'c' });
});

test('놓은 뒤 점검은 지금 룩에 없는 머리 막대와, 화면 밖 카드 위에 없는 도구로 겹쳤다고 말하지 않는다', () => {
  const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const from = surface.indexOf('const runWidgetPostPlacementSelfAudit = ('), body = surface.slice(from, surface.indexOf('\n        };\n', from) + 11);
  const node = (id, left, top, width, height) => ({ id, classList: { contains: () => false }, dataset: {}, querySelector: () => null,
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) });
  const card = node('new', 300, 424, 400, 200), above = node('above', 300, 200, 400, 200), dock = node('egd-dock', 200, 800, 600, 44);
  const measured = (edgeBar, inView) => {
    let got = null;
    const audit = { extractVisualElementInventory: (_, given) => ({ own: given.cardRect, elements: [] }), auditVisualRegionGeometry: (inventory, given) => { got = { own: inventory.own, ...given }; return { ok: true }; } };
    const document = { documentElement: { getAttribute: name => (name === 'data-egd-card-chrome-layer' ? '1' : name === 'data-egd-edge-context-bar' ? edgeBar : null) },
      getElementById: id => (id === 'egd-dock' ? dock : null), querySelectorAll: () => [card, above] };
    new Function('document', 'window', 'state', 'VisualAudit', 'hand', 'skipAutoAudit', 'persistentEntityGeometry', `${body}; return runWidgetPostPlacementSelfAudit;`)(
      document, {}, { zoom: 1 }, audit, { whereAre: () => [{ inView }] }, false, () => ({ x: 300, y: 424, width: 400, height: 200 }))(card, false, false);
    return { gap: got.own.top - got.neighborCardRects[0].rect.bottom, tools: got.hudRects.length };
  };
  assert.deepEqual(measured('1', true), { gap: 24, tools: 1 }, 'laid 24 px clear, and measured so');
  assert.deepEqual(measured(null, true), { gap: -8, tools: 1 }, 'the older look has a bar above each card');
  assert.deepEqual(measured('1', false), { gap: 24, tools: 0 });
});

test('이은 선의 이름이 카드에 가려 안 보이면 됐다고만 하지 않는다', () => {
  const { hand, names } = desk([]), name = (id, occluded) => names.push({ getAttribute: key => ({ 'data-connector-id': id, 'data-connector-occluded': occluded })[key] ?? null });
  name('seen', null);
  name('under', 'true');
  assert.deepEqual(hand.aboutLine('seen'), {});
  assert.deepEqual([hand.aboutLine('under').labelHidden, /이름은 카드에 가려/.test(hand.aboutLine('under').next)], [true, true]);
  assert.deepEqual([hand.aboutLine('gone'), hand.aboutLine(undefined)], [{}, {}]);
});
