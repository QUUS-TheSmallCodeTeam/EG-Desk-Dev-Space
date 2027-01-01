// What the card, the frame or the dot of a map under the pointer is joined to on the Desk:
// what counts as joined, the word for it, where the word goes, and when it comes and goes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openOntologyStore } from '../helper/egdesk-ontology-store.mjs';
import { dreamSlice } from '../helper/egdesk-membrain-dream-schema.mjs';
import * as Links from '../overlay/resources/surface/EGDeskSurfaceDeskLinks.mjs';
import * as MemoLink from '../overlay/resources/surface/EGDeskSurfaceMemoLink.mjs';
import * as MemoState from '../overlay/resources/EGDeskMemoState.sys.mjs';
import * as CanvasConnectors from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';
import { buildOntologyHumanModel, buildOntologyVisualGraphModel } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';

const rect = (x, y, width = 200, height = 100) => ({ x, y, width, height });
const box = (left, top, width = 200, height = 100) => ({ left, top, right: left + width, bottom: top + height });
const near = (a, b, slack = 0.5) => assert.ok(Math.abs(a - b) <= slack, `${a} is not ${b}`);

const CARDS = [
  { id: 'chat', kind: 'chat', rect: rect(0, 0), talkId: 'talk-1', chatAttachedViewIds: ['page'], chatAttachedPaths: ['/work/plan.md'], chatArtifactPaths: ['/work/plan.md', '/work/report.md'] },
  { id: 'page', kind: 'browser', rect: rect(400, 0) },
  { id: 'plan', kind: 'file', rect: rect(400, 200), filePath: '/work/plan.md' },
  { id: 'report', kind: 'file', rect: rect(400, 400), filePath: '/work/report.md' },
  { id: 'result', kind: 'result', rect: rect(0, 400), resultChatCardId: 'chat', resultFilePaths: ['/work/report.md'] },
  { id: 'memo', kind: 'memo', rect: rect(0, 200), memoAnchorCardId: 'chat', memoLinkIds: [] },
  { id: 'input', kind: 'input-evidence', rect: rect(800, 0), evidenceSourceViewId: 'page', evidenceChatCardId: 'chat' },
  { id: 'near', kind: 'browser', rect: rect(610, 0) },
];
const joinsOf = id => {
  const card = CARDS.find(one => one.id === id);
  return Object.fromEntries(Links.joinedOnDesk(card, { cards: CARDS, relations: MemoLink.directCardRelations(id, CARDS) }).map(one => [one.id, one.word]));
};

test('카드를 짚으면 이어진 카드마다 그것이 짚은 카드에게 무엇인지 읽히고, 옆에 놓였을 뿐인 카드는 잇지 않는다', () => {
  assert.deepEqual(joinsOf('chat'), { page: '첨부', plan: '첨부', report: '가리킨 파일', result: '결과', memo: '메모', input: '당시 입력' });
  assert.deepEqual(joinsOf('result'), { chat: '결과가 나온 대화', report: '가리킨 파일' });
  assert.deepEqual(joinsOf('report'), { chat: '가리킨 대화', result: '가리킨 답변' }, 'an answer that names a file did not make it');
  assert.deepEqual(joinsOf('plan'), { chat: '첨부한 대화' });
  assert.deepEqual(joinsOf('memo'), { chat: '메모한 곳' });
  assert.deepEqual(joinsOf('page'), { chat: '첨부한 대화', input: '당시 입력' });
  assert.deepEqual(joinsOf('input'), { page: '원본', chat: '첨부한 대화' });
  assert.deepEqual(joinsOf('near'), {});
  // A disk may give the letters of a Korean name taken apart.
  const talk = { ...CARDS[0], chatAttachedPaths: ['/work/견적.md'], chatArtifactPaths: ['/work/견적.md'] }, file = { ...CARDS[2], filePath: '/work/견적.md'.normalize('NFD') };
  assert.deepEqual(MemoLink.directCardRelations('chat', [talk, file]).map(one => Links.wordOfRelation(one.relation, talk, file)), ['첨부']);
});

test('기억이 나온 대화와 같은 주제의 묶음만 지도의 점과 이어지고, 어느 쪽을 짚어도 같은 말이다', () => {
  const maps = [
    { id: 'map-1', dots: [{ id: 'delivery', talks: ['talk-1', 'talk-2'] }, { id: 'pricing', talks: [] }, { id: 'refund', talks: ['talk-1'] }] },
    { id: 'map-2', dots: [{ id: 'delivery', talks: [] }] },
  ];
  const frames = [{ id: 'frame', about: 'pricing', rect: rect(0, 700) }];
  const at = subject => Links.joinedOnDesk(subject, { cards: CARDS, frames, maps });
  assert.deepEqual(at(CARDS[0]), [{ id: 'map-1', word: '이 대화에서 기록', dots: ['delivery', 'refund'] }]);
  assert.deepEqual(at(frames[0]), [{ id: 'map-1', word: '같은 주제', dots: ['pricing'] }]);
  assert.deepEqual(at({ id: 'map-1', dot: maps[0].dots[0] }), [{ id: 'chat', word: '이 대화에서 기록', dots: [] }, { id: 'map-2', word: '같은 주제', dots: ['delivery'] }]);
  assert.deepEqual(at({ id: 'map-1', dot: maps[0].dots[1] }), [{ id: 'frame', word: '같은 주제', dots: [] }]);
  assert.deepEqual(at({ id: 'map-1', dot: { id: 'chat', talks: ['talk-9'] } }), [], 'a conversation that is not on the Desk, and a name that looks like a card');
  assert.deepEqual(at({ id: 'other', kind: 'chat', rect: rect(0, 0) }), [], 'a chat card without a conversation is joined to no memory');
  // Once the memory itself is on the map, it is what the conversation is joined to, and not its subject as well.
  maps[0].dots.push({ id: 'delivery:monday', talks: ['talk-1'], of: 'delivery' });
  assert.deepEqual(at(CARDS[0])[0].dots, ['refund', 'delivery:monday']);
  assert.deepEqual(at({ id: 'map-1', dot: maps[0].dots[0] })[0], { id: 'chat', word: '이 대화에서 기록', dots: [] }, 'the subject still knows where it was spoken of');
});

test('지도의 점은 그 기억이 기록된 대화를 알고 있고, 적힌 적이 없으면 비워 둔다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egdesk-desk-links-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = openOntologyStore({ dbPath: path.join(dir, 'ontology.sqlite') });
  t.after(() => store.close());
  store.importGraph(JSON.parse(fs.readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url), 'utf8')));
  const say = (conversationId, text, op) => {
    const turn = { id: `turn-${conversationId}`, answerId: `answer-${conversationId}`, text };
    store.applyDream({
      op: { ...op, timeSlice: 'present', evidence: [{ turnId: turn.id, start: 0, end: text.length, quote: text, mood: 'statement' }] },
      turns: [turn], freshIds: [turn.id], conversationId, profile: null, allowed: dreamSlice(store.readGraph(), [turn], null), reportedScopes: [],
    });
  };
  say('talk-1', '맥북 RAM은 지금 32GB야.', { kind: 'fact', subjectId: 'company-server', snapshotId: 'company-server@present', occurrenceId: 'present.server.computer.macbook.ram', attribute: '용량', value: '32GB', time: '지금' });
  say('talk-2', '납품 준비는 매주 월요일에 시작한다.', { kind: 'world_observation', topic: '납품 준비', statement: '납품 준비는 매주 월요일에 시작한다.', temporalBasis: 'ongoing', layer: 'virtual' });
  const graph = store.readGraph();
  const { nodes } = buildOntologyVisualGraphModel(graph, { hvm: buildOntologyHumanModel(graph, { subjectId: 'company-server' }), focusedSubjectId: 'company-server' });
  const told = nodes.filter(node => 'talks' in node).map(({ kind, label, talks }) => [kind, label, talks]);
  assert.deepEqual(told.sort(), [['fact', 'RAM 용량 · 32GB', ['talk-1']], ['subject', '납품 준비', ['talk-2']], ['subject', '회사 서버', ['talk-1']]].sort());
  assert.ok(nodes.some(node => node.kind === 'part'), 'and the parts, which nobody said, know of none');
});

test('뜻은 두 카드 사이의 선 위에 앉고, 24px 떨어진 카드 사이에서도 상대 카드를 가리키는 쪽에 있다', () => {
  const view = box(0, 0, 1000, 700), size = { width: 60, height: 24 };
  const line = Links.lineBetween(box(0, 100), box(400, 100));
  assert.deepEqual(line, { from: { x: 200, y: 150 }, to: { x: 400, y: 150 } });
  const wide = Links.placeDeskWord({ line, subject: box(0, 100), peer: box(400, 100), view, size });
  assert.deepEqual([wide.x, wide.y, wide.away], [300, 150, null]);
  const close = Links.placeDeskWord({ line: Links.lineBetween(box(0, 100), box(224, 100)), subject: box(0, 100), peer: box(224, 100), view, size });
  assert.ok(close.x >= 212 && close.x <= 254, `${close.x}: over the gap or on the card it names, not on the one that is pointed at`);
  assert.equal(Links.lineBetween(box(0, 0), box(150, 50)), null, 'cards that lie on each other have no line');
  const over = Links.placeDeskWord({ line: null, subject: box(0, 0), peer: box(150, 50), view, size });
  assert.ok(over.y >= 50 && over.y <= 162 && over.x >= 150, 'the word is at the rim of the card it names');
});

test('두 뜻이 같은 자리에 오면 하나가 비켜 가고, 화면 밖으로 나가지 않는다', () => {
  const view = box(0, 0, 1000, 700), size = { width: 100, height: 24 }, subject = box(0, 100);
  const first = Links.placeDeskWord({ line: Links.lineBetween(subject, box(500, 100)), subject, peer: box(500, 100), view, size });
  const second = Links.placeDeskWord({ line: Links.lineBetween(subject, box(500, 110)), subject, peer: box(500, 110), view, size, taken: [first.box] });
  const apart = first.box.right <= second.box.left || second.box.right <= first.box.left || first.box.bottom <= second.box.top || second.box.bottom <= first.box.top;
  assert.ok(apart, JSON.stringify([first.box, second.box]));
  const high = Links.placeDeskWord({ line: null, subject: box(300, 300), peer: box(300, -90), view, size: { width: 60, height: 40 } });
  assert.ok(high.box.top >= view.top && high.box.left >= view.left);
});

test('화면 밖의 카드는 그쪽으로 나가는 자리에서 방향을 가리킨다', () => {
  const view = box(0, 0, 1000, 700), size = { width: 120, height: 24 }, subject = box(400, 300);
  const to = peer => Links.placeDeskWord({ line: Links.lineBetween(subject, peer), subject, peer, view, size });
  const right = to(box(1600, 300)), left = to(box(-900, 300)), below = to(box(400, 1500)), corner = to(box(1600, 1500));
  near(right.away, 0);
  near(right.box.right, 1000);
  near(right.y, 350);
  near(Math.abs(left.away), 180);
  near(left.box.left, 0);
  near(below.away, 90);
  near(below.box.bottom, 700);
  assert.ok(corner.away > 10 && corner.away < 80 && corner.box.right <= 1000 && corner.box.bottom <= 700);
  assert.equal(to(box(940, 300)).away, null, 'enough of it is on the screen');
  assert.notEqual(to(box(990, 300)).away, null, 'ten pixels of it are not enough to find it');
});

const onDesk = (x, y, width = 300, height = 200) => ({ x, y, width, height });
const WAYS = { straight: MemoState.memoTetherRoute, round: CanvasConnectors.computeCanvasConnectorPath };
const under = (point, card) => point.x > card.x && point.x < card.x + card.width && point.y > card.y && point.y < card.y + card.height;
const aloft = (way, card) => way.legs.find(([a, b]) => a.y === b.y && Math.abs(b.x - a.x) >= card.width && (a.y < card.y || a.y > card.y + card.height));

test('이어진 두 카드 사이에 다른 카드가 있으면 실이 그 밑으로 지나가지 않는다: 곧게 비켜 가고, 그럴 수 없으면 돌아간다', () => {
  const from = onDesk(0, 100), to = onDesk(900, 100);
  const free = Links.threadBetween(from, to, [onDesk(400, 500)], WAYS);
  assert.deepEqual([free.d, free.x1, free.y1, free.x2, free.y2], [undefined, 300, 200, 900, 200], '사이에 아무것도 없으면 전처럼 가운데를 잇는다');
  const low = onDesk(450, 180), beside = Links.threadBetween(from, to, [low], WAYS);
  assert.equal(beside.d, undefined, '위로 비켜 갈 수 있으면 곧다');
  assert.ok(beside.x1 === 300 && beside.x2 === 900 && beside.y1 < 180 && beside.y2 < 180, JSON.stringify(beside));
  const wall = onDesk(450, 40, 300, 320), round = Links.threadBetween(from, to, [wall, onDesk(400, 900)], WAYS);
  const steps = round.legs.flatMap(([a, b]) => [0, 0.25, 0.5, 0.75, 1].map(t => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })));
  assert.ok(round.d && steps.every(point => ![wall, from, to].some(card => under(point, card))), '카드 셋 가운데 어느 것 밑으로도 가지 않는다');
  assert.deepEqual([round.x1, round.y1, round.x2, round.y2, round.angle], [300, 200, 900, 200, 0], '두 끝은 두 카드의 가장자리에 있다');
  assert.ok(round.legs.every(([, b], i) => i === round.legs.length - 1 || (b.x === round.legs[i + 1][0].x && b.y === round.legs[i + 1][0].y)), '토막이 차례로 이어진다');
  assert.ok(aloft(round, wall), '카드를 비켜 가는 쪽은 한 토막이다: 뜻이 설 자리');
});

// A Desk with just enough of a DOM: nodes with a place, classes and data, and a clock that is turned by hand.
function makeDesk({ still = false, cards = CARDS, frames = [], maps = {}, thread = null } = {}) {
  const jobs = new Map();
  let now = 0, count = 0;
  const later = (run, ms) => { jobs.set(++count, { run, at: now + ms }); return count; };
  const tick = ms => {
    for (const end = now + ms; ;) {
      const next = [...jobs].filter(([, job]) => job.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) { now = end; return; }
      jobs.delete(next[0]);
      now = next[1].at;
      next[1].run();
    }
  };
  const observers = new Set();
  const view = {
    setTimeout: later, clearTimeout: id => jobs.delete(id),
    requestAnimationFrame: run => later(run, 16), cancelAnimationFrame: id => jobs.delete(id),
    MutationObserver: class { constructor(run) { this.run = run; this.on = new Map(); } observe(target, how) { this.on.set(target, how); observers.add(this); } disconnect() { this.on.clear(); observers.delete(this); } },
  };
  const all = [];
  const node = (tag, attrs = {}, ...children) => {
    const heard = new Map(), style = { setProperty(name, value) { this[name] = value; } };
    const one = {
      tag, id: attrs.id || '', className: attrs.class || '', dataset: { ...attrs.data }, style, children: [], parentNode: null, hidden: false,
      get textContent() { return this.children.map(child => (typeof child === 'string' ? child : child.textContent)).join(''); },
      appendChild(child) { child.parentNode = one; one.children.push(child); return child; },
      remove() { if (one.parentNode) one.parentNode.children = one.parentNode.children.filter(child => child !== one); one.parentNode = null; },
      addEventListener(name, run) { heard.set(name, [...(heard.get(name) || []), run]); },
      removeEventListener(name, run) { heard.set(name, (heard.get(name) || []).filter(other => other !== run)); },
      emit(name, ev) { for (const run of heard.get(name) || []) run(ev); },
      listeners: () => [...heard.values()].flat().length,
      is: selector => selector.split(',').map(part => part.trim()).some(part => (part.startsWith('.') ? one.className.split(' ').includes(part.slice(1)) : part.startsWith('[data-testid=') ? one.dataset.testid === part.slice(14, -2) : part === one.tag)),
      closest(selector) { for (let at = one; at; at = at.parentNode) if (at.is(selector)) return at; return null; },
      querySelectorAll(selector) { return one.children.flatMap(child => (typeof child === 'string' ? [] : [...(child.is(selector) ? [child] : []), ...child.querySelectorAll(selector)])); },
      matches: selector => (selector === ':focus-visible' ? one.keys === true : one.is(selector)),
      get offsetWidth() { return 12 * one.children.filter(child => child.className !== 'egd-desk-link-way' && (one.dataset.away || child.className !== 'egd-desk-link-name')).map(child => child.textContent).join('').length + 18; },
      get offsetHeight() { return 24; },
      getBoundingClientRect: () => {
        const at = one.rect;
        if (!at) return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
        const left = camera.x + at.x * camera.zoom, top = camera.y + at.y * camera.zoom, width = at.width * camera.zoom, height = at.height * camera.zoom;
        return { left, top, width, height, right: left + width, bottom: top + height };
      },
    };
    for (const child of children) if (typeof child === 'string') one.children.push(child); else one.appendChild(child);
    all.push(one);
    return one;
  };
  const camera = { x: 0, y: 0, zoom: 1 };
  const viewport = node('div', { id: 'egd-canvas-viewport' }), layer = viewport.appendChild(node('div', { id: 'egd-canvas-layer' }));
  viewport.ownerDocument = { defaultView: view, getElementById: id => layer.children.find(one => one.id === id) || null };
  for (const card of cards) Object.assign(layer.appendChild(node('div', { id: card.id, class: 'egd-canvas-card' })), { rect: card.rect });
  for (const frame of frames) Object.assign(layer.appendChild(node('div', { class: 'egd-entity-frame', data: { frameId: frame.id } })), { rect: frame.rect });
  const pointed = {};
  for (const [id, { rect: at, dots, reach = 0 }] of Object.entries(maps)) {
    const card = Object.assign(layer.appendChild(node('div', { id, class: 'egd-canvas-card' })), { rect: at });
    const panel = card.appendChild(node('div', { data: { testid: 'ontology-visual-graph' } }));
    pointed[id] = [];
    panel._egdMap = {
      dots: () => dots, point: ids => pointed[id].push(ids),
      at: dot => { const i = dots.findIndex(one => one.id === dot); return i < 0 ? null : { x: camera.x + (at.x + 40 + i * 40) * camera.zoom, y: camera.y + (at.y + 40) * camera.zoom, reach: reach * camera.zoom }; },
    };
  }
  const keyed = [];
  const deskLinks = Links.mountDeskLinks({
    viewport, layer, el: node, still: () => still, camera: () => camera, safe: () => box(12, 12, 976, 676),
    cards: () => cards, frames: () => frames, relations: (id, list) => MemoLink.directCardRelations(id, list), thread, nameOf: id => `이름 ${id}`, onKeys: id => keyed.push(id),
  });
  const drawn = testid => viewport.children.filter(one => one.dataset.testid === 'desk-links' && !one.dataset.leaving).flatMap(one => one.children.filter(child => child.dataset.testid === testid));
  const tell = (target, type = 'attributes', wait = 16) => { for (const one of [...observers]) if (one.on.get(target)?.[type]) one.run([{ target, type }]); tick(wait); };
  const move = (next, wait) => { Object.assign(camera, next); tell(layer, 'attributes', wait); };
  return { deskLinks, node, viewport, layer, camera, tick, tell, move, drawn, pointed, keyed, words: () => Object.fromEntries(drawn('desk-link-word').map(one => [one.dataset.toId, one.children[0].textContent])), hosts: () => viewport.children.filter(one => one.dataset.testid === 'desk-links') };
}

test('짚으면 바로 보이고, 떠나면 80ms 뒤에 150ms 동안 사라지며, 그 사이에 돌아오면 그대로 있다', () => {
  const desk = makeDesk();
  desk.deskLinks.pointCard('result', CARDS);
  assert.deepEqual(desk.words(), { chat: '결과가 나온 대화', report: '가리킨 파일' });
  assert.deepEqual(desk.drawn('desk-link-mark').map(one => one.dataset.toId).sort(), ['chat', 'report']);
  assert.equal(desk.hosts()[0].parentNode, desk.viewport, 'over the cards, not among them');
  const [host] = desk.hosts();
  desk.deskLinks.pointCard(null);
  desk.tick(79);
  desk.deskLinks.pointCard('result', CARDS);
  desk.tick(400);
  assert.deepEqual(desk.hosts(), [host], 'the pointer came back in time');
  desk.deskLinks.pointCard(null);
  desk.tick(80);
  assert.equal(host.dataset.leaving, 'true');
  desk.tick(149);
  assert.deepEqual(desk.hosts(), [host]);
  desk.tick(1);
  assert.deepEqual(desk.hosts(), []);
  desk.deskLinks.pointCard('result', CARDS);
  desk.deskLinks.pointCard('near', CARDS);
  assert.equal(desk.hosts().length, 1, 'a card that is joined to nothing lets the last one go the same way');
  desk.tick(230);
  assert.deepEqual(desk.hosts(), []);
  const calm = makeDesk({ still: true });
  calm.deskLinks.pointCard('result', CARDS);
  calm.deskLinks.pointCard(null);
  calm.tick(80);
  assert.deepEqual(calm.hosts(), [], 'without motion it does not fade');
});

test('카메라가 움직이면 표시가 카드를 따라가고, 화면 밖으로 나간 카드는 이름과 방향이 끝에 남는다', () => {
  const desk = makeDesk();
  desk.deskLinks.pointCard('memo', CARDS);
  const [mark] = desk.drawn('desk-link-mark'), [word] = desk.drawn('desk-link-word');
  assert.deepEqual([mark.style.left, mark.style.top, mark.style.width, mark.style.height], ['-5px', '-5px', '210px', '110px']);
  assert.equal(word.dataset.away, undefined);
  desk.move({ x: 300, y: -20, zoom: 1 });
  assert.deepEqual([mark.style.left, mark.style.top], ['295px', '-25px']);
  desk.move({ x: 100, y: -150, zoom: 1 });
  desk.tick(40);
  assert.equal(word.dataset.away, 'end');
  near(parseFloat(word.style['--egd-link-way']), -90, 1);
  assert.equal(word.children[1].textContent, '이름 chat');
  assert.match(word.style.translate, /^\d+px 12px$/, 'at the top of what is free');
  desk.move({ x: 100, y: 100, zoom: 0.5 });
  desk.tick(40);
  assert.equal(word.dataset.away, undefined);
  assert.equal(mark.style.width, '110px');
  desk.deskLinks.pointCard(null);
  desk.tick(500);
  desk.move({ x: 0, y: 0, zoom: 1 });
  assert.deepEqual(desk.hosts(), []);
});

test('화면을 미는 동안 테두리와 낱말은 카드와 같은 장면에 옮겨진다: 한 장면씩 늦으면 카드 곁에서 떤다', () => {
  const desk = makeDesk();
  desk.deskLinks.pointCard('memo', CARDS);
  const [mark] = desk.drawn('desk-link-mark'), [word] = desk.drawn('desk-link-word'), [wide] = word.style.translate.split(' ').map(parseFloat);
  for (const x of [20, 40, 60, 80]) {
    desk.move({ x }, 0); // the Desk has moved, and the next picture has not come yet
    assert.deepEqual([mark.style.left, parseFloat(word.style.translate) - wide], [`${x - 5}px`, x]);
    desk.tick(16);
  }
});

test('짚은 사이 AI나 되돌리기가 카드를 옮기거나 놓거나 거두면 테두리와 낱말도 지금 놓인 대로다', () => {
  for (const by of ['hand', 'keys']) {
    const cards = CARDS.filter(card => card.id !== 'input').map(card => ({ ...card })), desk = makeDesk({ cards });
    const at = id => desk.layer.children.find(one => one.id === id);
    if (by === 'hand') desk.deskLinks.pointCard('chat', cards);
    else desk.layer.emit('focusin', { target: Object.assign(at('chat'), { keys: true }) });
    const mark = id => desk.drawn('desk-link-mark').filter(one => one.dataset.toId === id).map(({ style }) => [style.left, style.top]);
    assert.deepEqual(mark('memo'), [['-5px', '195px']], by);
    at('memo').rect = cards.find(card => card.id === 'memo').rect = rect(700, 500);
    desk.tell(at('memo'));
    assert.deepEqual(mark('memo'), [['695px', '495px']], `${by}: it was moved under a hand that rests`);
    cards.push({ id: 'new', kind: 'memo', rect: rect(100, 600), memoAnchorCardId: 'chat' });
    Object.assign(desk.layer.appendChild(desk.node('div', { id: 'new', class: 'egd-canvas-card' })), { rect: rect(100, 600) });
    desk.tell(desk.layer, 'childList');
    assert.deepEqual(mark('new'), [['95px', '595px']], `${by}: one that is laid beside it is joined at once`);
    for (const id of ['memo', 'new']) { cards.splice(cards.findIndex(card => card.id === id), 1); at(id).remove(); }
    desk.tell(desk.layer, 'childList');
    assert.deepEqual([mark('memo'), mark('new'), desk.words().memo], [[], [], undefined], `${by}: no line stays around a place that is empty`);
    const [chat] = cards.splice(0, 1), node = at('chat');
    node.remove();
    if (by === 'hand') desk.deskLinks.pointCard(null);
    desk.tell(desk.layer, 'childList');
    desk.tick(300);
    assert.deepEqual(desk.hosts(), [], `${by}: nor when what was pointed at is gone`);
    cards.unshift(chat);
    desk.layer.appendChild(node);
    desk.deskLinks.pointCard('near', cards);
    desk.deskLinks.pointCard(null);
    assert.deepEqual(desk.hosts(), [], `${by}: it came back, and nobody points at it`);
    desk.deskLinks.destroy();
  }
});

test('이어진 카드 앞에 다른 카드가 놓여 있어도 뜻은 그 카드 위에 앉지 않는다: 남의 카드에 앉은 뜻은 그 카드의 뜻으로 읽힌다', () => {
  const over = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const memo = (id, x, y) => ({ id, kind: 'memo', rect: rect(x, y), memoAnchorCardId: 'chat' });
  // One that is joined to nothing in between, then one that is joined itself.
  for (const [name, between] of [['a stranger', { id: 'near', kind: 'browser', rect: rect(224, 0) }], ['another memo', memo('first', 224, 0)]]) {
    const cards = [CARDS[0], between, memo('memo', 448, 0), memo('low', 448, 300)], desk = makeDesk({ cards });
    desk.deskLinks.pointCard('chat', cards);
    for (const one of desk.drawn('desk-link-word')) {
      const [left, top] = one.style.translate.split(' ').map(parseFloat), word = box(left, top, one.offsetWidth, one.offsetHeight);
      const others = cards.filter(card => !['chat', one.dataset.toId].includes(card.id)).map(card => over(word, box(card.rect.x, card.rect.y)));
      assert.deepEqual(others, others.map(() => 0), `${name}: the word for ${one.dataset.toId} is at ${one.style.translate}`);
    }
    assert.equal(desk.drawn('desk-link-word').length, name === 'a stranger' ? 2 : 3);
    desk.deskLinks.destroy();
  }
});

test('대화 카드를 짚으면 지도에서 그 대화의 기억이 앞으로 나오고, 점을 짚으면 대화 카드까지 선이 간다', () => {
  const maps = { map: { rect: rect(400, 300, 300, 300), dots: [{ id: 'delivery', talks: ['talk-1'] }, { id: 'pricing', talks: ['talk-9'] }, { id: 'refund', talks: ['talk-1'] }] } };
  const desk = makeDesk({ cards: [CARDS[0]], maps });
  desk.deskLinks.pointCard('chat', [CARDS[0]]);
  assert.deepEqual(desk.pointed.map, [['delivery', 'refund']]);
  assert.deepEqual(desk.words(), { map: '이 대화에서 기록' });
  assert.equal(desk.drawn('desk-link-line').length, 2, 'one line to each of the two memories');
  desk.deskLinks.pointCard(null);
  assert.equal(desk.pointed.map.at(-1), null);
  desk.tick(300);
  const dot = { dot: { id: 'refund', talks: ['talk-1'] }, at: () => ({ x: 520, y: 340 }) };
  desk.deskLinks.pointCard('map', [CARDS[0]]);
  assert.deepEqual(desk.hosts(), [], 'the map itself is joined to nothing');
  desk.deskLinks.pointDot('map', dot);
  assert.deepEqual(desk.words(), { chat: '이 대화에서 기록' });
  const [line] = desk.drawn('desk-link-line');
  assert.deepEqual([line.style.left, line.style.top], ['520px', '340px'], 'from the dot');
  desk.deskLinks.pointDot('another map', null);
  desk.tick(300);
  assert.equal(desk.hosts().length, 1, 'another map has nothing to say about this dot');
  desk.deskLinks.pointDot('map', null);
  desk.tick(300);
  assert.deepEqual(desk.hosts(), []);
});

test('점으로 가는 선과 점에서 나오는 선은 점의 테두리에서 멈추고, 점과 그 안의 숫자 위를 지나지 않는다', () => {
  const maps = { map: { rect: rect(400, 300, 300, 300), reach: 22, dots: [{ id: 'delivery', talks: ['talk-1'] }] } };
  const desk = makeDesk({ cards: [CARDS[0]], maps });
  const ends = () => {
    const [{ style }] = desk.drawn('desk-link-line'), [x, y, width, turn] = [style.left, style.top, style.width, style.rotate].map(parseFloat);
    return [[x, y], [x + width * Math.cos(turn), y + width * Math.sin(turn)]];
  };
  const away = ([x, y], [dotX, dotY]) => Math.hypot(x - dotX, y - dotY);
  desk.deskLinks.pointCard('chat', [CARDS[0]]);
  near(away(ends()[1], [440, 340]), 22);
  desk.move({ x: 0, y: 0, zoom: 0.5 });
  near(away(ends()[1], [220, 170]), 11);
  desk.move({ x: 0, y: 0, zoom: 1 });
  desk.deskLinks.pointDot('map', { dot: { id: 'delivery', talks: ['talk-1'] }, at: () => ({ x: 440, y: 340, reach: 22 }) });
  near(away(ends()[0], [440, 340]), 22);
  assert.ok(ends()[1][0] < ends()[0][0] && ends()[1][1] < ends()[0][1], 'and goes on to the conversation');
});

test('묶음, 자판의 초점, 끌기에서도 같다: 짚으면 보이고, 쓰는 칸에서는 묻지 않고, 끌면 바로 비킨다', () => {
  const frames = [{ id: 'frame', about: 'pricing', rect: rect(0, 600, 200, 80) }];
  const maps = { map: { rect: rect(400, 300, 300, 300), dots: [{ id: 'pricing', talks: [] }] } };
  const desk = makeDesk({ frames, maps });
  const frame = desk.layer.children.find(one => one.className === 'egd-entity-frame');
  desk.layer.emit('pointerover', { target: frame });
  assert.deepEqual(desk.words(), { map: '같은 주제' });
  desk.layer.emit('pointerout', { target: frame, relatedTarget: null });
  desk.tick(300);
  assert.deepEqual(desk.hosts(), []);
  const card = desk.layer.children.find(one => one.id === 'result');
  desk.layer.emit('focusin', { target: card });
  assert.deepEqual(desk.hosts(), [], 'a press is not the keyboard');
  card.keys = true;
  desk.layer.emit('focusin', { target: card });
  assert.deepEqual(desk.words(), { chat: '결과가 나온 대화', report: '가리킨 파일' });
  const field = card.appendChild(Object.assign(desk.node('textarea'), { keys: true }));
  desk.layer.emit('focusin', { target: field });
  desk.tick(300);
  assert.deepEqual(desk.hosts(), [], 'someone who writes is not asking');
  assert.deepEqual(desk.keyed, ['result', null], 'the Desk draws the lines between the cards, so it is told where the keys stand');
  desk.deskLinks.pointCard('result', CARDS);
  desk.viewport.emit('pointermove', { buttons: 1, movementX: 3, movementY: 0 });
  assert.deepEqual(desk.hosts(), [], 'gone at once while something is dragged');
  desk.deskLinks.pointCard('result', CARDS);
  assert.equal(desk.hosts().length, 1);
  desk.deskLinks.destroy();
  assert.deepEqual(desk.hosts(), []);
  assert.equal(desk.layer.listeners() + desk.viewport.listeners(), 0);
});

test('묶음의 빈 바닥에 손을 두어도 머리에 둔 것과 같다: 카드 위, 바닥 밖, 끄는 손에는 묶음이 말하지 않는다', () => {
  const frames = [{ id: 'wide', about: 'pricing', rect: rect(0, 0, 900, 280) }, { id: 'inner', about: 'other', rect: rect(600, 40, 200, 200) }];
  const maps = { map: { rect: rect(400, 300, 300, 300), dots: [{ id: 'pricing', talks: [] }, { id: 'other', talks: [] }] } };
  const desk = makeDesk({ cards: [], frames, maps });
  const at = (clientX, clientY, more = {}) => desk.viewport.emit('pointermove', { target: desk.viewport, clientX, clientY, buttons: 0, movementX: 2, movementY: 0, ...more });
  const from = () => desk.hosts().filter(one => !one.dataset.leaving).map(one => one.dataset.fromId);
  at(300, 200);
  assert.deepEqual([from(), desk.words()], [['wide'], { map: '같은 주제' }]);
  const [host] = desk.hosts();
  at(320, 210);
  assert.equal(desk.hosts()[0], host, 'moving on over the same ground draws nothing anew');
  at(650, 100);
  assert.deepEqual(from(), ['inner'], 'a group that lies in another one answers for its own ground');
  // The camera has moved: the ground is where it is seen.
  desk.move({ x: 0, y: 300, zoom: 1 });
  at(300, 200);
  desk.tick(300);
  assert.deepEqual(from(), [], 'over the ground no longer');
  at(300, 500);
  assert.deepEqual(from(), ['wide']);
  at(300, 500, { target: desk.layer.children.find(one => one.id === 'map') });
  desk.tick(300);
  assert.deepEqual(from(), [], 'a card on the ground speaks for itself');
  at(300, 500);
  at(310, 500, { buttons: 1 });
  assert.deepEqual(desk.hosts(), [], 'gone at once under a hand that drags');
  at(320, 500);
  assert.deepEqual(from(), ['wide'], 'and back when it lets go');
  desk.viewport.emit('pointerleave', { target: desk.viewport });
  desk.tick(300);
  assert.deepEqual(desk.hosts(), []);
  desk.deskLinks.destroy();
  assert.equal(desk.layer.listeners() + desk.viewport.listeners(), 0);
});

test('같은 말은 넷까지만 적고 나머지는 테두리로만 알리며, 같은 것을 다시 짚어도 새로 그리지 않는다', () => {
  const many = [CARDS[0], ...Array.from({ length: 7 }, (_, i) => ({ id: `r${i}`, kind: 'result', rect: rect(300 + i * 90, 300, 60, 40), resultChatCardId: 'chat' }))];
  const desk = makeDesk({ cards: many });
  desk.deskLinks.pointCard('chat', many);
  assert.equal(desk.drawn('desk-link-mark').length, 7);
  assert.equal(desk.drawn('desk-link-word').length, 4);
  const [host] = desk.hosts();
  desk.deskLinks.pointCard('chat', many);
  assert.deepEqual(desk.hosts(), [host]);
});

test('연결선으로 이어진 카드는 이미 고른 것이어도 이어짐의 테두리가 따로 서고, 자판이 서 있으면 초점의 테두리가 남는다', async t => {
  const { headlessGeckoBinary, withHeadlessGecko, geckoSkipReason } = await import('./egdesk-headless-gecko.support.mjs');
  if (!headlessGeckoBinary) return t.skip('Firefox unavailable');
  const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8');
  try {
    const edge = await withHeadlessGecko(session => session.call(css => {
      const sheet = document.createElement('style');
      sheet.textContent = css;
      document.head.append(sheet);
      document.documentElement.className = 'egd-design-virtual';
      Object.assign(document.documentElement.dataset, { egdCardChromeLayer: '1', egdEdgeContextBar: '1', egdWorldFixedCanvas: '1' });
      const layer = document.createElement('div'), card = document.createElement('div');
      layer.id = 'egd-canvas-layer';
      card.className = 'egd-canvas-card';
      card.tabIndex = -1;
      layer.append(card);
      document.body.append(layer);
      const read = (chosen, joined, focused) => {
        for (const name of ['egd-entity-selected', 'egd-entity-active']) card.classList.toggle(name, chosen);
        card.toggleAttribute('data-connector-related', joined);
        if (focused) card.focus({ focusVisible: true });
        else card.blur();
        const { outlineColor, outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(card);
        return [outlineStyle, outlineWidth, outlineColor, outlineOffset].join(' ');
      };
      return { joined: read(false, true, false), chosen: read(true, false, false), both: read(true, true, false), focus: read(true, false, true), all: read(true, true, true) };
    }, css), { prefix: 'desk-links-', timeoutMs: 30000 });
    assert.match(edge.joined, /^solid 2px (?:rgba?|color)\([^)]+\) 3px$/);
    assert.notEqual(edge.chosen, edge.joined, 'a chosen card leaves its edge to the chrome layer');
    assert.equal(edge.both, edge.joined, 'as a neighbour it has the line of any other neighbour');
    assert.notEqual(edge.focus, edge.chosen);
    assert.equal(edge.all, edge.focus);
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (!reason) throw error;
    t.skip(reason);
  }
});

test('책상에 대화가 여럿이면 결과와 붙임은 그 대화를 보이는 카드에만 이어진다', () => {
  const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = js.indexOf('  function deskPhysicsResolveChatCardForSource('), body = js.slice(start, js.indexOf('\n  }\n', start) + 4);
  const layer = {}, card = id => ({ id, parentNode: layer, hidden: false, isConnected: true });
  const desk = { main: card('main'), second: card('second') };
  const make = shows => new Function('state', 'document', 'isCardFullscreen', 'chatCardShowing', `${body}\nreturn deskPhysicsResolveChatCardForSource;`)(
    { codex: { chatCardEntityId: 'main', threads: [{ id: 't1', conversationId: 'c1' }, { id: 't2', conversationId: 'c2' }, { id: 't3', conversationId: 'c3' }] } },
    { getElementById: id => desk[id] || null }, () => false, shows ? id => desk[shows[id]] || null : undefined);
  const resolve = make({ t1: 'main', t2: 'second' });
  assert.equal(resolve({ conversationId: 'c2' }, layer), 'second');
  assert.equal(resolve({ threadId: 't1' }, layer), 'main');
  assert.equal(resolve({ conversationId: 'c3' }, layer), null, 'a conversation no card shows is joined to none');
});

test('AI가 부탁받은 일을 마칠 때마다 카드 사이의 선을 다시 긋는다: 고른 대화의 선이 결과가 있던 빈 자리를 가리키고 남지 않는다', async () => {
  const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = js.indexOf('  async function handleDeskCommandBridgeEvent('), body = js.slice(start, js.indexOf('\n  }\n', start) + 4);
  for (const op of ['arrange', 'annotate', 'take_back', 'undo_atomic']) {
    const done = [];
    const handle = new Function('deskSurfaceObstruction', 'executeDeskToolCommand', 'deskPhysicsScheduleRelations', `${body}\nreturn handleDeskCommandBridgeEvent;`)(
      () => null, async name => { done.push(name); return { ok: true, result: {} }; }, () => done.push('lines'));
    await handle({ type: 'desk.command', requestId: 'r1', op, payload: {} }, async () => done.push('answer'));
    assert.deepEqual(done, [op, 'lines', 'answer']);
  }
});

test('실이 돌아가면 뜻도 그 실 위에 서고, 이어진 카드가 화면 밖이면 실이 나가는 자리에서 가리킨다', () => {
  const show = wall => {
    const cards = [{ id: 'made', rect: onDesk(40, 150), resultChatCardId: 'talk' }, { id: 'other', rect: wall }, { id: 'talk', rect: onDesk(620, 150) }];
    const thread = (id, other, list) => { const of = one => list.find(card => card.id === one).rect; return Links.threadBetween(of(id), of(other), [wall], WAYS); };
    const desk = makeDesk({ cards, thread }); desk.deskLinks.pointCard('made', cards);
    const word = () => { const [node] = desk.drawn('desk-link-word'), [x, y] = node.style.translate.split(' ').map(parseFloat); return { left: x, top: y, right: x + node.offsetWidth, bottom: y + node.offsetHeight, away: node.dataset.away || '' }; };
    return { desk, word, way: thread('made', 'talk', cards) };
  };
  const wall = onDesk(350, 100, 200, 300), { desk, word, way } = show(wall), spot = word();
  assert.ok(Math.abs((spot.top + spot.bottom) / 2 - aloft(way, wall)[0].y) <= 1, JSON.stringify([spot, way.legs]));
  assert.ok(spot.bottom <= wall.y || spot.top >= wall.y + wall.height, '사이에 낀 카드를 덮지 않는다');
  // The Desk slides: the word goes with the thread, and off the screen it stands where the thread leaves.
  desk.move({ x: 300, y: 0 });
  assert.ok(Math.abs(word().top - spot.top) <= 1 && word().away === '', JSON.stringify(word()));
  desk.move({ x: 480, y: 0 }); desk.tick(16);
  const gone = word(); assert.equal(gone.away, 'end'); assert.ok(gone.right <= 988 && gone.right > 900, JSON.stringify(gone));
  // Round a card that is higher than the screen the thread is seen only beside it.
  const tall = onDesk(350, -400, 200, 1500), beside = show(tall).word();
  assert.ok(beside.left >= tall.x + tall.width && beside.away === '', JSON.stringify(beside));
});

test('책상은 메모의 실을 메모에서 곧게 긋고, 나머지는 접힌 카드가 아닌 것을 비켜 간다', () => {
  const js = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
  const start = js.indexOf('  function deskThread('), body = js.slice(start, js.indexOf('\n  }\n', start) + 4), folded = new Set();
  const deskThread = new Function('document', 'MemoState', 'CanvasConnectors', 'deskLinksMounted', `${body}\nreturn deskThread;`)(
    { getElementById: id => ({ classList: { contains: name => name === 'egd-card-collapsed' && folded.has(id) } }) }, MemoState, CanvasConnectors, { threadBetween: Links.threadBetween });
  const file = { id: 'file', rect: onDesk(0, 100) }, talk = { id: 'talk', rect: onDesk(900, 100) }, page = { id: 'page', rect: onDesk(450, 40, 300, 320) }, note = { id: 'note', rect: onDesk(0, 100), memoAnchorCardId: 'talk' };
  assert.ok(deskThread(file, talk, [file, talk, page]).d, '사이에 낀 카드를 돌아간다');
  assert.equal(deskThread(file, talk, [file, talk]).d, undefined);
  const lines = [[note, talk], [talk, note]].map(([one, other]) => deskThread(one, other, [note, talk, page]));
  assert.deepEqual(lines.map(line => [line.d, line.x1]), [[undefined, 300], [undefined, 300]], '어느 쪽을 짚어도 책상이 그은 메모의 실과 같다');
  folded.add('page');
  assert.equal(deskThread(file, talk, [file, talk, page]).d, undefined, '접힌 카드는 그 자리를 차지하지 않는다');
  assert.equal(deskThread(file, undefined, [file]), null);
});
