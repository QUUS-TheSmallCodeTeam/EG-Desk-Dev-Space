// The rail, the Board list and the task list are read by their shape and answer to a touch: the real modules and the real styles in a real page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const read = path => readFileSync(new URL(`../overlay/${path}`, import.meta.url), 'utf8');
const css = read('CSS/eg-desk-surface.uc.css'), surface = read('JS/eg-desk-surface.uc.js');
const between = (start, end) => { const i = surface.indexOf(start), j = surface.indexOf(end, i); assert.ok(i >= 0 && j > i, start); return surface.slice(i, j); };
// A module that takes something from another one finds it in the page under the name that one has here.
const module = (file, ...names) => `(() => { ${read(`resources/${file}`).replace(/^import \{([^}]+)\} from '\.\/EGDesk(\w+)\.sys\.mjs';$/gm, 'const {$1} = $2;').replace(/^export /gm, '')}\nreturn { ${names.join(', ')} }; })()`;

const after = (taskId, status = 'waiting') => ({ gateId: `after-${taskId}`, kind: 'task', status, taskId });
const task = (taskId, status, gates = []) => ({ taskId, status, approvalRequested: false, gates });
const boardOf = (titles, tasks) => ({ seen: 1, graphs: [{ graphId: 'g', order: 1, boardId: 'now', titles, planTitle: '창고 이전 준비', approvals: [], scope: null,
  graph: { graphId: 'g', runId: 'r', activated: true, cancelRequested: false, recoveryHold: false, tasks } }] });
const BOARDS = {
  several: boardOf({ a: '견적 받기', b: '비교표 만들기', c: '업체 고르기', d: '날짜 알리기', e: '짐 목록 쓰기', f: '사이트에 신청하기', g: '열쇠 받기' }, [
    task('a', 'completed'), task('b', 'running', [after('a', 'satisfied')]), task('c', 'waiting-on-dependency', [after('b')]),
    task('d', 'waiting-on-dependency', [after('c')]), task('e', 'failed'),
    task('f', 'queued', [{ gateId: 'login', kind: 'oauth', status: 'waiting', origin: 'https://move.example.com' }]),
    task('g', 'queued', [{ gateId: 'key', kind: 'userAction', status: 'waiting', label: '관리실에 들르기' }])]),
  busy: boardOf({ a: '카드 내역 붙이기' }, [{ ...task('a', 'queued'), queueReason: 'local-host-pressure' }]),
  one: boardOf({ a: '견적 받기', b: '업체 고르기' }, [task('a', 'completed'),
    task('b', 'waiting-on-dependency', [after('a', 'satisfied'), { gateId: 'pick', kind: 'userAction', status: 'waiting', label: '한 곳 고르기' }])]),
};

// Two Boards on the Desk (a memo and a page on one, a memo on the other), one empty, one put away, one known only by its name.
const PAGE = `
  document.documentElement.classList.add('egd-design-virtual');
  const style = document.createElement('style'); style.textContent = ${JSON.stringify(css)}; document.head.append(style);
  ${between('  function el(tag, props = {}, ...children) {', '  // Local, original 24-unit outline geometry')}
  const deskIcon = (name, className = 'egd-ui-icon') => svgEl('svg', { class: className, width: '18', height: '18', viewBox: '0 0 24 24' });
  const BoardMini = ${module('EGDeskBoardMini.sys.mjs', 'createBoardMinis', 'boardMiniModel', 'drawBoardMini', 'papersOfBody', 'papersFrame')}, TaskSlips = ${module('EGDeskTaskSlips.sys.mjs', 'boardsAtWork', 'dressTaskBoard', 'slipEnds', 'slipsOfCard')}, TouchLinks = ${module('EGDeskTouchLinks.sys.mjs', 'createDeskTouchLinks')}, TalkRooms = ${module('EGDeskTalkRooms.sys.mjs', 'dressRoom')}, ThenAndNow = ${module('EGDeskThenAndNow.sys.mjs', 'createThenAndNow', 'changedPapers', 'drawSides')}, AskPictures = ${module('EGDeskAskPictures.sys.mjs', 'createAskPictures')}, BoardMenuFold = ${module('EGDeskBoardMenuFold.sys.mjs', 'foldBoardMenu')};
  const TextSanitizer = ${module('EGDeskTextSanitizer.sys.mjs', 'clipSingleLineText', 'extractSafeFileBaseName')}, SideDock = ${module('EGDeskSideDock.sys.mjs', 'createSideDock')}, SidePlace = ${module('EGDeskSidePlace.sys.mjs', 'createSidePlace')};
  const boards = ${JSON.stringify(BOARDS)}, views = ${JSON.stringify(Object.fromEntries(Object.entries(BOARDS).map(([name, board]) => [name, ChatState.taskBoardView(board)])))};
  const ChatState = { taskBoardView: board => views[Object.keys(boards).find(name => boards[name] === board)] };
  let pictures = true, work = new Map();
  const pictureLookOn = () => pictures;
  ${between('  function chatTaskLine(view) {', "  // CHAT-06 Await: an Agent's plan waits")}
  const at = (left, top, width, height) => ({ position: 'absolute', left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' });
  const card = (id, type, place, holds) => Object.assign(el('section', { id, class: 'egd-canvas-card egd-' + type + '-card', style: at(...place) }), holds);
  const region = (id, boardId, place) => el('div', { id, class: 'egd-board-region', data: { boardId }, style: at(...place) }, el('div', { class: 'egd-board-region-head' }, boardId));
  const cards = [card('m1', 'memo', [500, 60, 200, 120], { _memoRecord: { text: '첫 줄\\n둘째 줄' } }), card('w1', 'browser', [640, 120, 300, 200], { _browserState: { uri: 'https://move.example.com/form', title: '신청' } }), card('m2', 'memo', [980, 60, 200, 120], { _memoRecord: { text: '다른 보드' } })];
  const projections = { p1: { id: 'region-1', boardId: 'now', members: [{ kind: 'card', viewId: 'm1' }, { kind: 'card', viewId: 'w1' }] }, p2: { id: 'region-2', boardId: 'other', members: [{ kind: 'card', viewId: 'm2' }] } };
  const store = { agendas: { now: {}, other: {}, bare: { savedAt: 1, cards: [], shapes: [] }, kept: { savedAt: 2, cards: [{ type: 'memo', geometry: { x: 0, y: 0, width: 200, height: 120, zIndex: 1 }, runtimeState: { text: '지난 일' } }], shapes: [] } } };
  store.agendas.kept.cards[0].id = 'old';
  const minis = BoardMini.createBoardMinis({ document, projections: () => projections, saved: () => store, on: pictureLookOn, nowAt: id => work.get(id), roomOf: id => (id === 'talk-now' ? { boardId: 'now', talk: [{ mine: true, text: '세 곳을 견줘 줘' }, { mine: false, text: '표로 만들었습니다. 가장 싼 곳은 둘째 업체이고 보험을 넣으면 순서가 바뀝니다.' }] } : null), kindOf: node => (node.classList.contains('egd-memo-card') ? 'memo' : 'browser'),
    geometryOf: node => ({ x: parseFloat(node.style.left), y: parseFloat(node.style.top), width: parseFloat(node.style.width), height: parseFloat(node.style.height), zIndex: 1 }) });
  const entries = [['now', '이번 달', true], ['other', '다음 달'], ['bare', '새로 시작'], ['kept', '지난달'], ['shared', '함께 쓰는 보드']].map(([id, title, current]) => ({ id, title, current: current === true }));
  const rail = el('div', { id: 'egd-bag-boards', class: 'egd-bag-list' }), panel = el('div', {}), pane = el('div', { class: 'egd-codex-conversation-pane', style: { ...at(120, 340, 400, 440), display: 'flex', flexDirection: 'column' } });
  const desk = { document, bound: [] };
  const links = TouchLinks.createDeskTouchLinks({ window, projections: () => projections, slipEnds: node => TaskSlips.slipEnds(node, desk), slipsOfCard: one => TaskSlips.slipsOfCard(one, desk), cardsOfRoom: id => (id === 'move' ? ['w1', 'talk'].map(one => document.getElementById(one)).filter(Boolean) : []), roomOfCard: one => (one.id === 'talk' && !one.dataset.list ? { id: 'move', boardId: 'now' } : null), quiet: on => { window.quieted = on; } });
  document.body.replaceChildren(el('div', { id: 'egd-preset-bag', style: at(0, 0, 90, 700) }, rail), panel, region('region-1', 'now', [480, 40, 480, 300]), region('region-2', 'other', [970, 40, 230, 300]), ...cards, pane);
  Object.assign(window, {
    rail, minis, entries, links, asked: null, el, at, card, cards, projections, deskIcon, pictureLookOn, BoardMini, AskPictures, BoardMenuFold, SideDock, SidePlace,
    drawRail() { rail.replaceChildren(...entries.map(entry => el('button', { class: 'egd-bag-chip egd-bag-board', data: { boardId: entry.id } }, deskIcon('board'), el('span', {}, entry.title)))); minis.dressRail(rail, entries); },
    drawList() { panel.replaceChildren(...entries.map(entry => el('div', { class: 'egd-agenda-switch-row', data: { boardId: entry.id } }, el('button', { class: 'egd-switcher-calm-row-open' }, el('span', { class: 'egd-agenda-switch-row-title' }, entry.title), el('span', { class: 'egd-agenda-switch-row-meta' }, '항목 1개'))))); minis.dressList(panel, entries); },
    drawTasks(name, open) { pane.replaceChildren(renderChatTaskBoard({ taskBoard: boards[name], taskBoardOpen: open }, new Proxy({}, { get: (_, action) => () => { window.asked = action; } }), () => null)); links.refresh(); },
    drawRooms() {
      const row = (id, name, words, more = {}) => TalkRooms.dressRoom(el('div', { class: 'egd-codex-thread-item', role: 'button', tabindex: '0', 'aria-label': name }, el('div', { class: 'egd-codex-thread-item-row' }, el('div', { class: 'egd-codex-thread-item-body' }, el('div', { class: 'egd-codex-thread-title' }, name), el('div', { class: 'egd-codex-thread-preview' }, ...words)))),
        { id, ...more, picture: more.boardId ? minis.pictureOf(more.boardId, 'pane:' + id) : null });
      pane.replaceChildren(el('div', { class: 'egd-codex-thread-section' }, row('move', '창고 이전', ['답변 작성 중', ' · ', '세 곳을 견줍니다'], { doing: { word: '답변 작성 중', waits: false }, boardId: 'now' }),
        row('close', '정산', [el('span', { class: 'egd-codex-thread-waits' }, '답변 대기'), ' · ', '어느 쪽인가요?'], { doing: { word: '답변 대기', waits: true }, boardId: 'now' }),
        row('hire', '면접', ['작업 실패', ' · ', '다시 찾아 주세요'], { doing: { word: '작업 실패', waits: false }, lost: true, boardId: 'kept' }), row('calm', '안부', ['고맙습니다'])));
      links.refresh();
    },
    drawFound(rows) {
      const panel = el('div', { id: 'egd-rail-search-results', style: { ...at(420, 60, 420, 480) } }, el('div', { class: 'egd-rail-search-list' }, ...rows.flatMap(([key, title, under, section], index) => [
        section ? el('div', { class: 'egd-rail-search-section' }, section) : null, el('button', { class: 'egd-rail-search-result', data: { index: String(index), key } }, el('span', { class: 'egd-rail-search-main' }, el('span', { class: 'egd-rail-search-title' }, title), el('span', { class: 'egd-rail-search-subtitle' }, under)))])));
      document.getElementById('egd-rail-search-results')?.remove(); document.body.append(panel); minis.dressFound(panel, rows.map(([key]) => ({ key }))); return panel;
    },
    goTo(index) { links.attend(document.querySelectorAll('.egd-rail-search-result')[index] || null); return linked(); },
    drawPoints(chosen = null) {
      const point = (cards, reason) => ({ body: { cards }, reason }), memo = (id, x, y, text = id) => ({ id, type: 'memo', geometry: { x, y, width: 200, height: 120, zIndex: 1 }, runtimeState: { text } });
      window.points ||= { 5: point([memo('m1', 500, 60), memo('m2', 980, 60)], '자동 저장'), 4: point([memo('m1', 500, 260), memo('m2', 980, 60), memo('lost', 700, 60)], '직접 저장'), 3: null };
      window.readPoints ||= []; window.then ||= ThenAndNow.createThenAndNow({ document, window, mini: BoardMini, on: pictureLookOn, common: '자동 저장', now: () => structuredClone(points[5].body), read: async key => { readPoints.push(key); return points[key]?.body || null; } });
      const keys = [5, 4, 3], sheet = el('section', { id: 'egd-desk-history', class: 'egd-store-panel', style: { ...at(420, 40, 520, 640) } }, el('p', { class: 'egd-store-panel-copy' }, '시점을 골라 미리 봅니다'),
        el('div', { class: 'egd-store-list' }, ...keys.map(key => el('button', { class: 'egd-store-row', 'aria-pressed': String(key === chosen) }, el('span', { class: 'egd-store-row-time' }, '시각 ' + key), el('span', { class: 'egd-store-row-tag' }, points[key]?.reason || '저장'), el('span', { class: 'egd-store-row-meta' }, '카드 2개')))),
        chosen ? el('div', { class: 'egd-store-preview' }, el('strong', {}, '시각 ' + chosen + ' 시점'), el('p', {}, '카드 3개'), el('div', { class: 'egd-store-actions' }, el('button', {}, '이 시점으로 복원'))) : null);
      document.getElementById('egd-desk-history')?.remove(); document.body.append(sheet); then.dress(sheet, keys, points[chosen]?.body); return sheet;
    },
    turnPictures(on) { pictures = on; },
    goOn(name) { work = name ? TaskSlips.boardsAtWork([], views[name], boards[name]) : new Map(); minis.dressRail(rail, entries); },
    slip: id => document.querySelector('.egd-task-row[data-task-id="' + id + '"]'),
    look: (node, ...names) => names.map(name => getComputedStyle(node).getPropertyValue(name)),
    point: (selector, more = {}) => { document.querySelector(selector).dispatchEvent(new PointerEvent('pointerover', { bubbles: true, ...more })); return linked(); },
    leave: selector => { document.querySelector(selector).dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })); return linked(); },
    linked: () => [...new Set([...document.querySelectorAll('[data-egd-linked=""]')].map(node => (node.classList.contains('egd-mini-paper') ? 'paper of ' + node.getAttribute('data-card') : node.classList.contains('egd-board-mini') ? 'picture of ' + node.closest('[data-board-id]').dataset.boardId : node.dataset.from ? 'cord of ' + node.dataset.from : node.matches('.egd-task-group, .egd-task-strip-run') ? 'steps of ' + node.dataset.boardId : node.dataset.room ? 'room ' + node.dataset.room : node.matches('.egd-minimap-board') ? 'place of ' + node.dataset.projectionId : node.id || node.dataset.taskId)))].sort(),
  });
  drawRail(); drawTasks('several', true);`;

test('Boards and steps are told apart by shape, and what is pointed at shows its other end', async t => {
  let gecko;
  try { gecko = await launchHeadlessGecko({ prefix: 'egd-desk-pictures-' }); }
  catch (error) { const reason = geckoSkipReason(error); if (reason) return t.skip(reason); throw error; }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 800);
  await gecko.exec(PAGE);

  await t.test('the rail shows each Board as it is, and only the picture of a Board that changed is new', async () => {
    assert.deepEqual(await gecko.eval(`[...rail.children].map(chip => [chip.dataset.boardId, chip.dataset.mini ?? null, chip.querySelectorAll('.egd-mini-paper').length, chip.querySelectorAll('.egd-ui-icon').length])`),
      [['now', 'open', 2, 0], ['other', 'open', 1, 0], ['bare', 'empty', 0, 0], ['kept', 'closed', 1, 0], ['shared', null, 0, 1]], 'a Board known only by its name keeps the plain look');
    assert.deepEqual(await gecko.eval(`(() => { const before = [...rail.querySelectorAll('.egd-board-mini')]; document.getElementById('m1').style.top = '200px'; minis.dressRail(rail, entries); return [...rail.querySelectorAll('.egd-board-mini')].map((picture, index) => picture === before[index]); })()`),
      [false, true, true, true], 'a moved card redraws its own Board');
    const [ground, memo, page] = await gecko.eval(`['.egd-board-mini[data-current] > .egd-mini-mat', '.egd-mini-paper[data-card="m1"] > .egd-mini-face', '.egd-mini-paper[data-card="w1"] > .egd-mini-face'].map(one => look(document.querySelector(one), 'fill')[0])`);
    assert.ok(new Set([ground, memo, page, 'rgb(0, 0, 0)']).size === 4, `the Board in use has its ground and a memo its own paper: ${[ground, memo, page].join(' / ')}`);
  });

  await t.test('a long Board name goes on in a second line, under a picture that stands as high as over a short one', async () => {
    const [short, long] = await gecko.eval(`(() => { const chip = rail.querySelector('.egd-bag-board[data-mini]'), name = chip.lastElementChild, picture = chip.querySelector('.egd-board-mini'); name.className = 'egd-bag-label'; chip.style.width = '70px';
      const read = words => { name.textContent = words; const box = chip.getBoundingClientRect(), under = picture.getBoundingClientRect(), text = document.createRange(); text.selectNodeContents(name);
        return { lines: new Set([...text.getClientRects()].map(line => Math.round(line.top))).size, cut: name.scrollHeight > name.clientHeight + 1 || name.scrollWidth > name.clientWidth + 1, picture: Math.round(under.bottom - box.top), under: Math.round(name.getBoundingClientRect().bottom - box.bottom) }; };
      const seen = [read('정산'), read('창고 이전 준비')]; drawRail(); return seen; })()`);
    assert.deepEqual([short.lines, short.cut, long.lines, long.cut], [1, false, 2, false], `all of the name is read: ${JSON.stringify([short, long])}`);
    assert.equal(long.picture, short.picture, 'the picture stays where it is over a short name');
    assert.ok(short.under <= 0 && long.under <= 0, `and the name stays inside its chip: ${JSON.stringify([short, long])}`);
  });

  await t.test('a Board that is being worked at moves at its edge, and one where something waits for the person says so', async () => {
    const now = await gecko.eval(`(() => { const before = [...rail.querySelectorAll('.egd-board-mini')], seen = () => [...rail.querySelectorAll('.egd-board-mini')].map((picture, index) => [picture === before[index], look(picture, 'outline-style')[0], picture.querySelectorAll('.egd-mini-waits').length, picture.closest('button').getAttribute('aria-description')]);
      const words = () => [...rail.querySelectorAll('.egd-bag-work')].map(item => item.textContent);
      goOn('several'); const during = seen(), both = words();
      goOn('one'); const waits = seen()[0], one = words();
      goOn(null); return { during, waits, over: seen()[0], both, one, none: words() }; })()`);
    assert.deepEqual(now.during, [[false, 'dashed', 1, '내 확인 있음 · Agent 작업 중'], [true, 'none', 0, null], [true, 'none', 0, null], [true, 'none', 0, null]]);
    assert.deepEqual(now.waits, [false, 'none', 1, '내 확인 있음']);
    assert.deepEqual(now.over, [false, 'none', 0, null], 'when it is over nothing is left of it');
    assert.deepEqual(now.both, ['확인 필요\n작업 중']);
    assert.deepEqual(now.one, ['확인 필요']);
    assert.deepEqual(now.none, []);
  });

  await t.test('steps differ in shape, and only a word the shape says is left out of sight', async () => {
    const rows = await gecko.eval(`['a', 'b', 'c', 'd', 'e', 'f'].map(id => { const node = slip(id), box = node.getBoundingClientRect(), word = node.querySelector('.egd-task-status').getBoundingClientRect(), [shadow, edge, paper, z] = look(node, 'box-shadow', 'outline-style', 'background-color', 'z-index');
      return { id, state: node.dataset.slip, top: box.top, left: box.left, bottom: box.bottom, word: word.width > 2, shadow: shadow !== 'none', edge, paper, z: Number(z), struck: look(node.querySelector('.egd-task-name'), 'text-decoration-line')[0] }; })`);
    const [done, running, next, later, failed, mine] = rows;
    assert.deepEqual(rows.map(row => row.state), ['done', 'running', 'waiting', 'waiting', 'failed', 'mine']);
    assert.ok(!done.shadow && done.struck === 'line-through' && done.bottom - done.top < running.bottom - running.top, 'a finished step lies flat, crossed out');
    assert.equal(running.edge, 'dashed', 'the one being done has the edge of a card at work');
    assert.ok(next.top < running.bottom && next.z < running.z && next.left > running.left, 'the next step is tucked under the one it waits for');
    assert.ok(later.top < next.bottom && later.z < next.z);
    assert.ok(mine.paper !== running.paper && mine.left < running.left && mine.z > failed.z, 'what waits for me lies on top, in its own paper');
    assert.deepEqual(rows.filter(row => row.word).map(row => row.id), ['e'], 'a failure keeps its word');
    assert.match(await gecko.eval(`slip('c').textContent`), /업체 고르기대기 중비교표 만들기 완료 대기/, 'a screen reader hears every word');
    const { name, reason, buttons } = await gecko.eval(`(() => { const pane = document.querySelector('.egd-codex-conversation-pane'), box = node => { const { top, bottom, right, width } = node.getBoundingClientRect(); return { top, bottom, right, width }; };
      pane.style.width = '300px'; drawTasks('busy', true); const [name, reason] = ['.egd-task-name', '.egd-task-status'].map(part => box(slip('a').querySelector(part)));
      drawTasks('several', true); const buttons = [...slip('f').querySelectorAll('button')].map(box); pane.style.width = '400px'; return { name, reason, buttons }; })()`);
    assert.ok(name.bottom - name.top < 26 && reason.width > 2 && reason.top >= name.bottom - 2, `in a narrow card the reason goes under the name, which stays in one piece: ${JSON.stringify([name, reason])}`);
    assert.ok(buttons.length === 2 && buttons[1].top >= buttons[0].bottom && Math.abs(buttons[1].right - buttons[0].right) < 1, `and the second button stands right under the first: ${JSON.stringify(buttons)}`);
  });

  await t.test('pointing shows the other end both ways, and leaves nothing behind', async () => {
    assert.deepEqual(await gecko.eval(`point('.egd-task-row[data-task-id="c"]')`), ['b', 'cord of b', 'cord of c', 'd', 'picture of now', 'region-1'], 'the step before, the step after, the cords between and the Board it is planned on');
    assert.deepEqual(await gecko.eval(`leave('.egd-task-row[data-task-id="c"]')`), []);
    assert.deepEqual(await gecko.eval(`point('.egd-task-row[data-task-id="f"]')`), ['paper of w1', 'picture of now', 'region-1', 'w1'], 'a step that waits for a sign-in shows the page of that site');
    assert.deepEqual(await gecko.eval(`point('#w1')`), ['f', 'paper of w1'], 'and that page shows the step');
    assert.deepEqual(await gecko.eval(`point('.egd-mini-paper[data-card="m2"]')`), ['m2', 'region-2']);
    assert.deepEqual(await gecko.eval(`point('.egd-bag-board[data-board-id="now"] > span')`), ['region-1', 'steps of now']);
    assert.deepEqual(await gecko.eval(`point('.egd-bag-board[data-board-id="kept"] > span')`), [], 'a Board that is not on the Desk has no other end');
    assert.deepEqual(await gecko.eval(`point('#region-1 > .egd-board-region-head')`), ['picture of now', 'steps of now']);
    const [group, inks, around, chosen] = await gecko.eval(`(() => { point('#w1'); point('#region-1 > .egd-board-region-head'); point('.egd-task-row[data-task-id="c"]');
      const seen = [document.querySelector('.egd-task-group').getAttribute('data-egd-linked'), [slip('b'), slip('d')].map(node => look(node, 'outline-color')[0])];
      point('.egd-mini-paper[data-card="m2"]'); document.getElementById('m2').getAnimations().forEach(one => one.finish()); const ink = look(document.getElementById('m2'), 'outline-color', 'outline-width', 'outline-offset');
      const probe = document.createElement('i'); probe.style.color = 'var(--egd-primary)'; document.body.append(probe); const chosen = getComputedStyle(probe).color; probe.remove(); return [...seen, ink, chosen]; })()`);
    assert.equal(group, 'leaving');
    const strength = ink => Number(/[/,]\s*([\d.]+)\)$/.exec(ink)?.[1] ?? 1);
    assert.ok(inks.every(ink => ink !== 'transparent' && strength(ink) > 0.5), `a step shows at once, also in a group whose own line is still going: ${inks.join(' / ')}`);
    assert.ok(new Set([...inks, around[0]]).size === 1 && around[0] !== chosen, `one ink for what is joined, whatever it is, and not the ink of what is chosen: ${[...inks, around[0], chosen].join(' / ')}`);
    assert.deepEqual(around.slice(1), ['2px', '3px'], 'the line stands where the other joining line of the Desk stands');
    assert.deepEqual(await gecko.eval(`(() => { const w1 = document.getElementById('w1'), frame = el('div', { class: 'egd-entity-frame' }), name = el('div', { class: 'egd-desk-connector-pill' }), all = [w1, frame, name]; leave('.egd-mini-paper[data-card="m2"]'); w1.getAnimations().forEach(one => one.finish()); w1.after(frame, name);
      for (const one of all) { one.setAttribute('data-connector-related', ''); one.getAnimations().forEach(move => move.finish()); } const seen = all.map(one => look(one, 'outline-color', 'outline-width', 'outline-offset')); w1.removeAttribute('data-connector-related'); frame.remove(); name.remove(); return seen; })()`), [around, around, [around[0], '2px', '2px']], 'what a line joins has that line too: the other card, its frame and the name of the line');
    assert.deepEqual(await gecko.eval(`(() => { const layer = document.createElement('div'), card = document.getElementById('m2'); layer.id = 'egd-canvas-layer'; card.before(layer); layer.append(card); card.classList.add('egd-entity-active'); point('.egd-mini-paper[data-card="m2"]'); card.getAnimations().forEach(one => one.finish());
      const seen = look(card, 'outline-style', 'outline-color', 'outline-offset'); card.classList.remove('egd-entity-active'); layer.replaceWith(card); return seen; })()`), ['solid', inks[0], '3px'], 'a chosen card that is joined has the grey line outside its own');
    assert.deepEqual(await gecko.eval(`(() => { const seen = [quieted], pane = document.querySelector('.egd-codex-conversation-pane'), talk = document.createElement('section'); talk.id = 'talk'; talk.className = 'egd-canvas-card egd-chat-card'; pane.before(talk); talk.append(pane); point('.egd-task-row[data-task-id="c"]'); seen.push(quieted); point('.egd-task-row[data-task-id="a"]'); seen.push(quieted);
      point('#w1'); seen.push(quieted); document.body.append(pane); talk.remove(); return seen; })()`), [false, true, true, false], 'a step on a conversation card speaks for itself: what the card is joined to steps back meanwhile');
    assert.deepEqual(await gecko.eval(`point('#w1', { buttons: 1 })`), [], 'nothing else asks for attention while something is dragged');
    assert.deepEqual(await gecko.eval(`(() => { point('.egd-task-row[data-task-id="c"]'); drawTasks('several', true); return linked(); })()`), [], 'a list drawn again starts clean');
  });

  await t.test('the folded line carries the same steps, small; the one thing to answer is a slip with its button', async () => {
    const line = await gecko.eval(`(() => { drawTasks('several', false); const words = document.querySelector('.egd-task-board-summary-text'); return { slips: [...document.querySelectorAll('.egd-task-strip-slip')].map(node => node.dataset.slip), least: Math.min(...[...document.querySelectorAll('.egd-task-strip-slip')].map(node => node.getBoundingClientRect().width)), seen: words.getBoundingClientRect().width > 2, spoken: words.textContent, mine: document.querySelector('.egd-task-board-mine').textContent }; })()`);
    assert.deepEqual(line.slips, ['done', 'running', 'waiting', 'waiting', 'failed', 'mine', 'mine']);
    assert.ok(line.least >= 14, `${line.least}px`);
    assert.deepEqual([line.seen, line.mine], [false, '내 확인 2건']);
    assert.match(line.spoken, /진행 1건/);
    assert.equal(await gecko.eval(`(() => { document.querySelector('.egd-task-strip-slip[data-slip="failed"]').click(); return asked; })()`), 'toggleTaskBoard');
    assert.deepEqual(await gecko.eval(`(() => { drawTasks('one', false); const slip = document.querySelector('.egd-task-line-slip'); return [slip.dataset.slip, slip.querySelector('.egd-task-name').textContent, slip.querySelectorAll('button').length, document.querySelectorAll('.egd-task-strip-slip').length]; })()`), ['mine', '업체 고르기', 1, 2]);
  });

  await t.test('rooms are told apart without a word, and a room and what it works with show each other', async () => {
    const rooms = await gecko.eval(`(() => { drawRooms(); return [...document.querySelectorAll('.egd-codex-thread-item')].map(row => { const [edge, paper, shadow] = look(row, 'outline-style', 'background-color', 'box-shadow'), said = row.querySelector('.egd-codex-thread-said'), box = row.getBoundingClientRect();
      return { id: row.dataset.room, state: row.dataset.roomState, edge, paper, shadow, height: Math.round(box.height), hushed: said ? [said.textContent, said.getBoundingClientRect().width < 2] : null, words: row.querySelector('.egd-codex-thread-preview').textContent, papers: row.querySelectorAll('.egd-mini-paper').length, busy: row.querySelectorAll('.egd-board-mini[data-working], .egd-mini-waits').length }; }); })()`);
    const [move, close, hire, calm] = rooms;
    assert.deepEqual(rooms.map(room => room.state), ['working', 'mine', 'failed', 'quiet']);
    assert.ok(move.edge === 'dashed' && rooms.filter(room => room.edge === 'dashed').length === 1, 'the room that is being worked in has the edge of a card at work');
    assert.ok(new Set([move, hire, calm].map(room => room.paper)).size === 1 && close.paper !== calm.paper && close.shadow !== 'none', 'the one that waits for me lies on top in its own paper');
    assert.ok(hire.shadow !== 'none' && hire.shadow !== close.shadow && calm.shadow === 'none' && calm.edge === 'none', 'a failure has its edge and a quiet room has nothing');
    assert.deepEqual(move.hushed, ['답변 작성 중 · ', false], 'the moving edge and the written status are visible together before pointing');
    assert.deepEqual([close.hushed, hire.hushed, calm.hushed, move.words], [null, null, null, '답변 작성 중 · 세 곳을 견줍니다'], 'the short preview keeps the status and the last line');
    assert.deepEqual(rooms.map(room => room.papers), [2, 2, 1, 0], 'the Board of the room lies at its end');
    assert.ok(rooms.every(room => room.busy === 0) && new Set(rooms.map(room => room.height)).size === 1, `no row is higher for it: ${rooms.map(room => room.height).join(' ')}`);
    assert.deepEqual(await gecko.eval(`point('[data-room="move"] .egd-codex-thread-title')`), ['paper of w1', 'picture of now', 'region-1', 'w1'], 'its Board and the page it works with; not its own small Board');
    assert.deepEqual(await gecko.eval(`point('[data-room="calm"]')`), []);
    assert.deepEqual(await gecko.eval(`point('#w1')`), ['paper of w1', 'room move']);
    assert.deepEqual(await gecko.eval(`point('.egd-bag-board[data-board-id="now"] > span')`), ['region-1', 'room close', 'room move']);
    assert.deepEqual(await gecko.eval(`(() => { point('#w1'); drawRooms(); return linked(); })()`), ['paper of w1', 'room move'], 'a list drawn again keeps the mark');
    assert.deepEqual(await gecko.eval(`leave('#w1')`), []);
  });

  await t.test('a working room shows its words under the pointer, on focus and while the edge is still, without moving the next row', async () => {
    const [x, y, top] = await gecko.eval(`(() => { drawRooms(); const box = document.querySelector('[data-room="move"]').getBoundingClientRect();
      return [box.left + 20, box.top + box.height / 2, document.querySelector('[data-room="close"]').getBoundingClientRect().top]; })()`);
    const read = () => gecko.eval(`(() => {
      const word = document.querySelector('[data-room="move"] .egd-codex-thread-said');
      return [word.getBoundingClientRect().width > 2 && getComputedStyle(word).clipPath === 'none', document.querySelector('[data-room="close"]').getBoundingClientRect().top];
    })()`);
    await gecko.mouseMove(x, y);
    assert.deepEqual(await read(), [true, top], 'pointer');
    await gecko.mouseMove(1200, 720);
    await gecko.exec(`document.querySelector('[data-room="move"]').focus({ focusVisible: true })`);
    assert.deepEqual(await read(), [true, top], 'keyboard');
    await gecko.exec('document.activeElement.blur()');
    assert.deepEqual(await read(), [true, top], 'at rest');
    await gecko.exec(`document.documentElement.dataset.egdMotion = 'reduce'`);
    try { assert.deepEqual(await read(), [true, top], 'reduced motion'); }
    finally { await gecko.exec('delete document.documentElement.dataset.egdMotion'); }
    await gecko.exec(`point('#w1')`);
    try { assert.deepEqual(await read(), [true, top], 'following the related page replaces the moving edge'); }
    finally { await gecko.exec(`leave('#w1')`); }
  });

  await t.test('what the search finds lies there as on the Desk, and the row the person goes to shows it there', async () => {
    const rows = await gecko.eval(`(() => { drawFound([['agenda:now', '이번 달', '현재 · 항목 2개', '보드'], ['card:m1', '메모 · 첫 줄', '메모 카드 · 이번 달 보드', '카드'], ['card:w1', '신청', 'move.example.com'], ['history:kept:old:memo', '지난 일', '지난달 · 메모 카드', '저장된 카드'], ['thread:talk-now', '견적', '대화', '대화'], ['web:1', '웹에서 찾기', '새 카드로 엽니다', '웹']]);
      const seen = node => node.getBoundingClientRect().width > 2; return { rows: [...document.querySelectorAll('.egd-rail-search-result')].map(row => { const picture = row.querySelector('.egd-board-mini'); return { state: row.dataset.mini ?? null, papers: row.querySelectorAll('.egd-mini-paper').length, wide: picture ? Math.round(row.querySelector('.egd-mini-face').getBoundingClientRect().width) : 0, start: Math.round(row.querySelector('.egd-rail-search-title').getBoundingClientRect().left),
        title: [...row.querySelector('.egd-rail-search-title').childNodes].filter(node => node.nodeType === 3).map(node => node.data).join(''), under: [...row.querySelector('.egd-rail-search-subtitle').childNodes].filter(node => node.nodeType === 3).map(node => node.data).join(''), said: row.querySelector('.egd-rail-search-main').textContent }; }), heads: [...document.querySelectorAll('.egd-rail-search-section')].map(seen) }; })()`);
    assert.deepEqual(rows.rows.map(row => [row.state, row.papers]), [['open', 2], ['paper', 1], ['paper', 1], ['closed', 1], ['paper', 1], [null, 0]], 'a Board, one sheet, one sheet, one in its folder, a talk, and a place that has no sheet');
    assert.ok(rows.rows[1].wide < rows.rows[2].wide, `a memo is a smaller sheet than the page beside it: ${rows.rows[1].wide} ${rows.rows[2].wide}`);
    assert.equal(new Set(rows.rows.map(row => row.start)).size, 1, 'the names stand in one line, also where nothing is drawn');
    assert.deepEqual(rows.heads, [false, false, false, false, true], 'a heading the drawings already say leaves the screen');
    assert.deepEqual([rows.rows[1].title, rows.rows[1].under, rows.rows[3].under], ['첫 줄', '이번 달 보드', '지난달']);
    assert.equal(rows.rows[1].said, '메모 · 첫 줄이번 달 보드 · 메모 카드', 'a screen reader still hears the kind');
    assert.deepEqual(await gecko.eval('goTo(1)'), ['m1', 'paper of m1']);
    assert.deepEqual(await gecko.eval('[goTo(0), quieted]'), [['picture of now', 'region-1'], true]);
    assert.deepEqual(await gecko.eval('goTo(3)'), ['picture of kept'], 'a Board that is put away is shown on the rail');
    assert.deepEqual(await gecko.eval(`(() => { const first = point('#w1'); return [first, goTo(1), point('#w1', { pointerId: 2 })]; })()`), [['paper of w1', 'room move'], ['m1', 'paper of m1'], ['m1', 'paper of m1']], 'the last one the person went to speaks; a pointer that rests does not take it back');
    assert.deepEqual(await gecko.eval(`(() => { goTo(-1); leave('#w1'); document.getElementById('egd-rail-search-results').remove(); return linked(); })()`), []);
  });

  await t.test('a saved point is the Desk as it lay, and what a return would change is seen before anything is pressed', async () => {
    const settle = 'new Promise(done => setTimeout(done, 400))';
    const tiles = await gecko.eval(`(async () => { drawPoints(); await ${settle}; return [[...document.querySelectorAll('#egd-desk-history .egd-store-row')].map(row => { const box = row.getBoundingClientRect(), seen = part => row.querySelector(part).getBoundingClientRect().width > 2;
      return { top: Math.round(box.top), papers: row.querySelectorAll('.egd-mini-paper').length, changed: [...row.querySelectorAll('[data-changed]')].map(paper => [paper.getAttribute('data-card'), paper.getAttribute('data-changed')]), why: seen('.egd-store-row-tag'), count: seen('.egd-store-row-meta'), spoken: row.textContent, title: row.title }; }), readPoints]; })()`);
    const [now, before, lost] = tiles[0];
    assert.ok(now.top === before.top && before.top === lost.top, 'the points lie side by side');
    assert.deepEqual([now.papers, before.papers, lost.papers], [2, 3, 0], 'and one that cannot be read stays a bare Desk with its words');
    assert.deepEqual([now.changed, before.changed], [[], [['m1', 'moved'], ['lost', 'gone']]]);
    assert.deepEqual([now.why, before.why, now.count, now.spoken, now.title], [false, true, false, '시각 5자동 저장카드 2개', '카드 2개'], 'only a reason that is not the common one is written out');
    assert.deepEqual(tiles[1], [5, 4, 3], 'each point is read once');
    const pair = await gecko.eval(`(async () => { drawPoints(4); await ${settle}; const pair = document.querySelector('.egd-then-pair'), [left, right] = pair.querySelectorAll('.egd-board-mini'), place = (picture, card) => { const node = picture.querySelector('[data-card="' + card + '"] > .egd-mini-face'); return node && [node.getAttribute('x'), node.getAttribute('y')]; };
      return { said: pair.getAttribute('aria-label'), names: [...pair.querySelectorAll('figcaption')].map(node => node.textContent), stayed: [place(left, 'm2'), place(right, 'm2')], moved: [place(left, 'm1'), place(right, 'm1')], lost: [place(left, 'lost'), !!place(right, 'lost')], back: look(right.querySelector('[data-card="m2"]'), 'opacity')[0] < look(right.querySelector('[data-card="m1"]'), 'opacity')[0],
        line: look(right.querySelector('[data-card="lost"] > .egd-mini-face'), 'stroke')[0] !== look(right.querySelector('[data-card="m2"] > .egd-mini-face'), 'stroke')[0], words: document.querySelector('.egd-store-preview > p').getBoundingClientRect().width > 2, reads: readPoints.length, same: !!pair.querySelector('.egd-then-same') }; })()`);
    assert.equal(pair.said, '지금과 고른 시점의 차이: 지금은 없는 것 1개 · 옮긴 것 1개');
    assert.deepEqual([pair.names, pair.lost, pair.words, pair.reads, pair.same], [['지금', '시각 4 시점'], [null, true], false, 3, false]);
    assert.deepEqual(pair.stayed[0], pair.stayed[1], 'what stays lies at the same place in both');
    assert.notDeepEqual(pair.moved[0], pair.moved[1]);
    assert.ok(pair.back && pair.line, 'what stays the same steps back, what changes has a line');
    assert.deepEqual(await gecko.eval(`(() => { const seen = point('.egd-then-pair figure:last-child [data-card="m1"]'); return [seen.filter(name => name === 'm1').length, document.querySelectorAll('.egd-then-pair figure:first-child [data-card="m1"][data-egd-linked=""]').length]; })()`), [1, 1], 'pointing at a paper shows it in the other picture and on the Desk');
    assert.equal(await gecko.eval(`(async () => { drawPoints(5); await ${settle}; return document.querySelector('.egd-then-same').textContent; })()`), '지금과 같습니다.');
    assert.deepEqual(await gecko.eval(`(async () => { points[5].body.cards[1].geometry.y = 200; drawPoints(4); await ${settle}; const marked = host => [...document.querySelectorAll(host + ' [data-changed]')].map(paper => paper.getAttribute('data-card')); return [marked('.egd-then-pair figure:first-child'), marked('.egd-store-row:nth-child(2)')]; })()`),
      [['m1', 'm2'], ['m1', 'm2', 'lost']], 'a card that was moved while the record was open counts as it lies now');
    assert.deepEqual(await gecko.eval(`(() => { const root = document.documentElement, seen = () => [...document.querySelectorAll('.egd-board-mini')].filter(picture => picture.getClientRects().length).length; const on = seen(); root.classList.remove('egd-design-virtual'); const off = seen(); root.classList.add('egd-design-virtual'); return [on > 0, off]; })()`), [true, 0], 'a picture that is still there when the look is turned off is not drawn');
    assert.deepEqual(await gecko.eval(`(() => { leave('#m1'); turnPictures(false); drawPoints(4); const plain = document.querySelectorAll('#egd-desk-history .egd-board-mini, #egd-desk-history [data-then]').length; turnPictures(true); document.getElementById('egd-desk-history').remove(); return [plain, linked()]; })()`), [0, []]);
  });

  await t.test('a conversation on the Desk where an answer is being made has the edge its row has, and leads where the row leads', async () => {
    const seen = await gecko.eval(`(() => { drawRooms(); const layer = document.createElement('div'), talk = card('talk', 'chat', [760, 380, 260, 300], {}); layer.id = 'egd-canvas-layer'; layer.append(talk); document.body.append(layer);
      const edge = () => ['outline-style', 'animation-name', 'animation-iteration-count'].map(name => getComputedStyle(talk, '::before').getPropertyValue(name)), quiet = edge(); talk.toggleAttribute('data-egd-at-work', true); talk.classList.add('egd-entity-active'); const work = edge(), row = look(document.querySelector('[data-room="move"]'), 'outline-style', 'animation-name', 'animation-iteration-count');
      document.documentElement.dataset.egdMotion = 'reduce'; const still = edge(); delete document.documentElement.dataset.egdMotion; document.documentElement.classList.remove('egd-design-virtual'); const plain = edge()[0]; document.documentElement.classList.add('egd-design-virtual');
      const led = [point('#talk'), point('[data-room="move"] .egd-codex-thread-title')]; leave('[data-room="move"] .egd-codex-thread-title');
      const from = () => { const seen = ['#w1', '.egd-bag-board[data-board-id="now"] > span', '#region-1 .egd-board-region-head', '#m2'].map(point).map(ends => ends.includes('talk')); leave('#m2'); return seen; }, back = [from()], dock = el('div', { id: 'egd-side-dock' });
      layer.before(dock); dock.append(talk); talk.classList.add('egd-side-dock-card'); back.push(from()); point('#w1'); const line = look(talk, 'outline-style', 'outline-width', 'outline-offset'); talk.dataset.list = 'true'; links.refresh(); back.push(from()); delete talk.dataset.list; talk.classList.remove('egd-side-dock-card'); layer.append(talk); dock.remove();
      const field = el('textarea', {}), key = el('button', {}, '뒤로'); talk.append(field, key); field.focus(); const writing = linked(); key.focus({ focusVisible: true }); const keys = linked(); key.blur(); layer.remove(); return { quiet, work, row, still, plain, led, back, line, writing, keys }; })()`);
    assert.deepEqual([seen.quiet[0], seen.work[0], seen.work], ['none', 'dashed', seen.row], 'the same moving edge as the row of that conversation, also on the chosen card');
    assert.deepEqual([seen.still[0], seen.still[1], seen.plain], ['dashed', 'none', 'none'], 'it stands still where the person asked for that, and is not there without the look');
    assert.deepEqual(seen.led, [['paper of w1', 'picture of now', 'region-1', 'room move', 'w1'], ['paper of w1', 'picture of now', 'region-1', 'talk', 'w1']]);
    assert.deepEqual(seen.back, [[true, true, true, false], [true, true, true, false], [false, false, false, false]], 'its card and its Board lead back to it, also in the Side Panel; another card does not, and a card that shows its list is no conversation');
    assert.deepEqual(seen.line, ['solid', '2px', '-3px'], 'a card fills its place in the Side Panel: its line stands inside, where it is not cut off');
    assert.deepEqual([seen.writing, seen.keys], [[], seen.led[0]], 'someone who writes is not asking; a key that reaches a button of the card is');
  });

  await t.test('a question about the Desk shows what an answer makes of it, and its lines lead to the cards', async () => {
    const seen = await gecko.eval(`(() => { const layer = document.createElement('div'); layer.id = 'egd-canvas-layer'; document.getElementById('m1').before(layer); layer.append(...cards);
      const asks = AskPictures.createAskPictures({ document, mini: BoardMini, deskPapers: () => minis.deskPapers(), on: pictureLookOn }), panel = el('section', { id: 'ask', style: at(840, 420, 330, 330) },
        asks.tidying({ world: { x: 480, y: 0, width: 760, height: 480 }, plan: { targets: [{ id: 'm1', rect: { x: 500, y: 330, width: 200, height: 120 } }] } }), el('div', { class: 'egd-joint-presentation-card-row', data: { egdLeads: 'card:m1' } }, '메모'));
      document.body.append(panel); const [left, right] = panel.querySelectorAll('.egd-board-mini'), faint = picture => [...picture.querySelectorAll('.egd-mini-paper')].map(paper => [paper.getAttribute('data-card'), Number(look(paper, 'opacity')[0]) < 1]), said = panel.querySelector('.egd-then-pair').getAttribute('aria-label');
      const led = point('.egd-joint-presentation-card-row'), both = panel.querySelectorAll('[data-card="m1"][data-egd-linked=""]').length; leave('.egd-joint-presentation-card-row');
      const seen = { said, faint: [faint(left), faint(right)], names: [...panel.querySelectorAll('figcaption')].map(node => node.textContent), led, both }; turnPictures(false); seen.plain = asks.tidying({ world: {}, plan: {} }); turnPictures(true); panel.remove(); layer.replaceWith(...cards); return seen; })()`);
    assert.deepEqual([seen.said, seen.names, seen.plain], ['지금, 적용한 뒤: 자리가 바뀌는 카드 1개', ['지금', '적용한 뒤'], null]);
    assert.deepEqual(seen.faint, Array(2).fill([['m1', false], ['w1', true], ['m2', true]]), 'only what an answer moves stands out');
    assert.deepEqual([seen.led, seen.both], [['m1', 'paper of m1'], 2], 'a line of the question shows its card on the Desk and in both pictures');
  });

  await t.test('a notice about cards out of sight shows their dots at the edge of the window, the one that stands for several too', async () => {
    const seen = await gecko.eval(`(() => { const dot = (...ids) => Object.assign(el('button', { class: 'egd-edge-dot', data: { targetId: ids[0] } }), { _egdStandsFor: ids });
      const dots = el('div', { id: 'egd-edge-dots' }, dot('far-1'), dot('far-2', 'far-3'), dot('other')), notice = el('div', { id: 'egd-board-notice', data: { egdLeads: 'card:far-1 card:far-3' } }, '카드 2장'); document.body.append(dots, notice);
      const lit = () => [...dots.children].map(node => node.getAttribute('data-egd-linked') === ''), reach = look(notice, 'pointer-events')[0]; point('#egd-board-notice'); const led = lit(); leave('#egd-board-notice'); const left = lit();
      delete notice.dataset.egdLeads; const words = look(notice, 'pointer-events')[0]; dots.remove(); notice.remove(); return { reach, led, left, words }; })()`);
    assert.deepEqual(seen, { reach: 'auto', led: [true, true, false], left: [false, false, false], words: 'none' }, 'words that lead nowhere still let the pointer through');
  });

  await t.test('the small map is the Desk drawn small; a Board on it and that Board on the Desk show each other', async () => {
    const seen = await gecko.eval(`(async () => { const place = (id, box, title) => el('div', { class: 'egd-minimap-board', data: { projectionId: id, active: String(id === 'p1') }, style: at(...box) }, el('button', { class: 'egd-minimap-board-label', data: { projectionId: id } }, title)), marker = (id, box) => el('span', { class: 'egd-minimap-entity egd-minimap-entity-card', title: id, data: { entityId: id }, style: at(...box) });
      projections.p1.id = 'p1'; projections.p2.id = 'p2'; document.getElementById('region-1').id = 'p1'; document.getElementById('region-2').id = 'p2';
      document.getElementById('w1').style.zIndex = '3'; document.getElementById('m1').style.zIndex = '7'; const frame = el('div', { class: 'egd-minimap-viewport', style: at(2, 2, 150, 90) });
      const map = el('div', { class: 'egd-minimap-map', style: { width: '240px', height: '120px' } }, place('p1', [10, 10, 120, 80], '이번 달'), place('p2', [150, 10, 80, 80], '다음 달'), marker('m1', [20, 30, 50, 30]), marker('w1', [55, 45, 60, 40]), marker('m2', [170, 30, 40, 24]), marker('frame-9', [180, 60, 20, 20]), frame);
      document.body.append(el('div', { id: 'egd-desk-minimap', style: { left: '620px', top: '440px', right: 'auto', width: '260px' } }, map)); const draw = () => minis.dressMap(map, [...cards, { id: 'frame-9', style: {} }], 240); draw();
      const sheets = [...map.querySelectorAll('.egd-minimap-entity')], first = sheets.map(one => one.firstChild), box = map.getBoundingClientRect(), under = (x, y) => document.elementFromPoint(box.left + x + 1, box.top + y + 1)?.closest('[data-card], .egd-minimap-board'), name = under => { const it = under; return it?.getAttribute('data-card') || it?.dataset.projectionId; };
      const tone = id => look(map.querySelector('[data-card="' + id + '"] > .egd-mini-face'), 'fill')[0], shown = () => [...map.querySelectorAll('.egd-minimap-board-label')].map(label => [label.textContent, Number(look(label, 'opacity')[0])]);
      const seen = { sheets: sheets.map(one => one.dataset.sheet ?? null), tones: [tone('m1') !== tone('w1'), tone('m1') === tone('m2')], top: name(under(60, 50)), through: name(under(100, 75)), place: name(under(15, 15)), rest: shown() };
      seen.fromMap = point('.egd-minimap-board[data-projection-id="p2"]'); seen.itself = document.querySelector('.egd-minimap-board[data-projection-id="p2"]').hasAttribute('data-egd-linked'); leave('.egd-minimap-board[data-projection-id="p2"]');
      seen.fromDesk = point('#p2 > .egd-board-region-head'); seen.named = shown(); seen.end = [...map.querySelectorAll('.egd-minimap-board')].map(one => one.dataset.side); leave('#p2 > .egd-board-region-head'); seen.card = point('.egd-minimap-map [data-card="m2"]'); leave('.egd-minimap-map [data-card="m2"]');
      draw(); seen.same = sheets.every((one, index) => one.firstChild === first[index]); document.getElementById('m2').style.width = '320px'; draw(); seen.redrawn = sheets.slice(0, 3).map((one, index) => one.firstChild === first[index]);
      document.getElementById('egd-desk-minimap').remove(); projections.p1.id = 'region-1'; projections.p2.id = 'region-2'; document.getElementById('p1').id = 'region-1'; document.getElementById('p2').id = 'region-2'; return seen; })()`);
    assert.deepEqual([seen.sheets, seen.tones], [['true', 'true', 'true', null], [true, true]], 'a memo has its own paper; what is no sheet keeps its look');
    assert.deepEqual([seen.top, seen.through, seen.place], ['m1', 'w1', 'p1'], 'the one that lies on top lies on top here, and the frame of the window lets the hand through');
    assert.deepEqual([seen.rest, seen.named], [[['이번 달', 0], ['다음 달', 0]], [['이번 달', 0], ['다음 달', 1]]], 'only the Board that is meant says its name');
    assert.deepEqual([seen.fromMap, seen.itself], [['p2', 'picture of other'], false]);
    assert.deepEqual([seen.fromDesk, seen.end], [['picture of other', 'place of p2'], ['start', 'end']]);
    assert.deepEqual(seen.card, ['m2', 'paper of m2']);
    assert.deepEqual([seen.same, seen.redrawn], [true, [true, true, false]], 'only the sheet of a card that changed is drawn again');
  });

  await t.test('the rest of the menu of a Board comes with one press and is there for the keys', async () => {
    const seen = await gecko.eval(`(() => { const item = (id, words) => el('button', { type: 'button', role: 'menuitem', class: 'egd-board-menu-item', data: { testid: id } }, words), items = [['board-save', '저장'], ['board-save-as', '다른 이름으로 저장'], ['board-history', '버전 기록'], ['board-attach-chat', '대화에 첨부'], ['board-export', '내보내기'], ['board-close', '보드 닫기']].map(one => item(...one));
      const fold = BoardMenuFold.foldBoardMenu(document, items, { title: '이번 달', icon: deskIcon('chevron') }), menu = el('div', { class: 'egd-board-menu', role: 'menu', style: { left: '400px', top: '80px', width: '200px' } }, ...fold.nodes); document.body.append(menu);
      const lines = () => [...menu.querySelectorAll('button')].filter(one => one.getClientRects().length).map(one => one.dataset.testid), press = key => fold.key(new KeyboardEvent('keydown', { key })), turned = () => look(menu.querySelector('.egd-board-menu-more > .egd-ui-icon'), 'transform')[0] !== 'none', seen = { shut: lines(), arrow: [turned()] };
      menu.querySelector('[data-testid="board-menu-more"]').click(); seen.arrow.push(turned()); seen.open = lines(); seen.at = document.activeElement.dataset.testid; const [some, first] = ['board-close', 'board-save-as'].map(id => Number(look(menu.querySelector('[data-testid="' + id + '"]'), 'font-weight')[0])); seen.quieter = first < some;
      const box = id => menu.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); seen.gaps = [box('board-history').top - box('board-save-as').bottom, box('board-export').top - box('board-history').bottom]; press('ArrowLeft'); seen.back = [lines().length, document.activeElement.dataset.testid]; menu.remove(); return seen; })()`);
    assert.deepEqual(seen.shut, ['board-save', 'board-attach-chat', 'board-close', 'board-menu-more']);
    assert.deepEqual([seen.open, seen.at], [['board-save', 'board-attach-chat', 'board-close', 'board-menu-more', 'board-save-as', 'board-history', 'board-export'], 'board-save-as']);
    assert.ok(seen.quieter && seen.gaps[1] > seen.gaps[0], `what is done less often is quieter, and a little room parts the lots: ${JSON.stringify(seen.gaps)}`);
    assert.deepEqual([seen.back, seen.arrow], [[4, 'board-menu-more'], [false, true]], 'the arrow turns when the rest is open');
  });

  await t.test('the empty panel is a place as large as the card, over the sheets one press puts there', async () => {
    const seen = await gecko.eval(`(() => { const layer = el('div', { id: 'egd-canvas-layer' }); document.getElementById('m1').before(layer); layer.append(...cards);
      const quickActions = [['chat', '대화 옆에 두기'], ['memo', '메모 옆에 두기'], ['ontology', '기억 지도 옆에 두기'], ['brief', 'Agent 브리프 보기']].map(([id, label]) => ({ id, label, icon: id, run() {} })), dock = SideDock.createSideDock({ window, document, el, deskIcon, quickActions });
      const place = SidePlace.createSidePlace({ document, minis: () => minis, on: pictureLookOn, cardOf: kind => (kind === 'memo' ? document.getElementById('m1') : null), sizeOf: (card, kind) => (card ? { width: parseFloat(card.style.width), height: parseFloat(card.style.height) } : kind === 'ontology' ? { width: 1760, height: 900 } : { width: 420, height: 600 }) });
      dock.openEmpty(); place.dress(); const panel = document.getElementById('egd-side-dock'), empty = document.getElementById('egd-side-dock-empty'), seat = empty.querySelector('.egd-side-place-seat'), buttons = [...empty.querySelectorAll('.egd-side-dock-quick-btn')];
      const near = Math.round, box = node => { const { left, top, width, height } = node.getBoundingClientRect(); return [left, top, width, height].map(near); }, size = () => box(seat).slice(2), feet = () => JSON.stringify(buttons.map(box)), mark = () => [look(seat, 'border-top-style')[0], look(seat, 'border-top-color')[0]], faint = () => Number(look(seat.firstElementChild, 'opacity')[0]) < 1;
      const [px, , pw, ph] = box(panel), foot = feet(), seen = { rest: size(), edge: mark()[0], middle: near(box(seat)[0] + box(seat)[2] / 2 - px - pw / 2), row: new Set(buttons.map(one => box(one)[1])).size, below: box(panel)[1] + ph - Math.max(...buttons.map(one => box(one)[1] + box(one)[3])) };
      seen.fits = buttons.every(one => one.scrollWidth <= one.clientWidth && one.querySelector('.egd-board-mini').getBoundingClientRect().height > 20); seen.words = [...empty.querySelectorAll('.egd-side-dock-empty-title, .egd-side-dock-empty-desc, .egd-ask-said')].map(node => [look(node, 'display')[0] !== 'none', box(node).slice(2).every(side => side <= 1)]); seen.icons = buttons.map(one => one.querySelector('.egd-ui-icon').getClientRects().length);
      seen.dashed = buttons.map(one => look(one.querySelector('.egd-mini-face'), 'stroke-dasharray')[0] !== 'none');
      const quick = kind => '.egd-side-dock-quick-btn[data-quick-action="' + kind + '"]'; seen.led = point(quick('memo')); seen.memo = [size(), faint(), feet() === foot]; leave(quick('memo')); point(quick('chat')); const [, , w, h] = box(seat); seen.chat = [w < 420, Math.abs(w / h - .7) < .02, feet() === foot]; leave(quick('chat')); seen.after = [size(), seat.childElementCount];
      const [plain] = [mark()[1]], out = place.hold(cards[1], { x: 300, y: 300 }), carried = [size(), mark()[1] === plain, faint()], on = place.hold(cards[1], { x: px + 20, y: 700 }); seen.carried = [out, carried, [near(on.width), near(on.height)], mark()[1] === plain, faint(), feet() === foot]; const answers = () => look(empty.querySelector('.egd-side-dock-quick-grid'), 'pointer-events')[0] !== 'none'; seen.still = [answers()]; place.rest(); seen.still.push(answers()); seen.let = [size(), mark()[1] === plain];
      dock.setWidth(320); seen.narrow = [box(panel)[2], buttons.every(one => one.scrollWidth <= one.clientWidth && box(one)[0] >= box(panel)[0]), new Set(buttons.map(one => box(one)[1])).size];
      turnPictures(false); place.dress(); seen.off = [empty.dataset.place ?? null]; turnPictures(true); dock.dispose(); layer.replaceWith(...cards); return seen; })()`);
    assert.deepEqual([seen.rest, seen.edge, seen.middle, seen.row], [[240, 160], 'dashed', 0, 1], JSON.stringify(seen));
    assert.ok(seen.below >= 0 && seen.below <= 24 && seen.fits, `the four sheets lie side by side at the foot: ${JSON.stringify(seen)}`);
    assert.deepEqual([seen.words, seen.icons, seen.dashed], [Array(6).fill([true, true]), [0, 0, 0, 0], [true, false, true, true]], 'the sentences are only heard; a sheet that is not on the Desk yet has a dashed edge');
    assert.deepEqual([seen.led, seen.memo, seen.chat, seen.after], [['m1', 'paper of m1'], [[200, 120], true, true], [true, true, true], [[240, 160], 0]], 'a sheet that is pointed at stands there in its size, and no sheet moves from under the hand');
    assert.deepEqual([seen.carried, seen.let], [[null, [[300, 200], true, true], [300, 200], false, false, true], [[240, 160], true]], 'a carried card has its place at once, and it is plain when the hand is over the panel');
    assert.deepEqual(seen.still, [false, true], 'the sheets do not answer to a hand that carries a card');
    assert.deepEqual([seen.narrow, seen.off], [[320, true, 1], [null]]);
  });

  await t.test('in the list a Board is its picture and its name; without the look everything stays as it was', async () => {
    assert.deepEqual(await gecko.eval(`(() => { drawList(); return [...document.querySelectorAll('.egd-agenda-switch-row')].map(row => [row.dataset.mini ?? null, row.querySelector('.egd-agenda-switch-row-meta').textContent, row.firstElementChild.getAttribute('aria-description'), row.firstElementChild.title]); })()`),
      [['open', '', '항목 1개', '이번 달 · 항목 1개'], ['open', '', '항목 1개', '다음 달 · 항목 1개'], ['empty', '', '항목 1개', '새로 시작 · 항목 1개'], ['closed', '', '항목 1개', '지난달 · 항목 1개'], [null, '항목 1개', null, '']]);
    assert.deepEqual(await gecko.eval(`(() => { turnPictures(false); drawRail(); drawList(); drawTasks('several', true); return [document.querySelectorAll('.egd-board-mini, .egd-task-cord, [data-slip], [data-slips], [data-mini]').length, rail.querySelectorAll('.egd-ui-icon').length]; })()`), [0, 5]);
  });
});
