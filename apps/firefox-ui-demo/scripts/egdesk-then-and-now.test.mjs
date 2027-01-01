// What is another way now than at a saved point of the Desk, and that both records ask for the pictures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { geckoSkipReason, withHeadlessGecko } from './egdesk-headless-gecko.support.mjs';
import { changedPapers, changedWords } from '../overlay/resources/EGDeskThenAndNow.sys.mjs';
import { boardMiniModel, papersFrame, papersOfBody } from '../overlay/resources/EGDeskBoardMini.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const at = (x, y, width = 240, height = 160, zIndex = 1) => ({ x, y, width, height, zIndex });
const memo = (id, geometry, text = id) => ({ id, type: 'memo', geometry, runtimeState: { text } });

test('a paper that went, came, moved or says something else is told from one that stayed', () => {
  const then = { cards: [memo('stays', at(0, 0)), memo('went', at(300, 0)), memo('moved', at(0, 300)), memo('said', at(300, 300), 'before'), memo('raised', at(600, 0))], shapes: [{ id: 'mark', type: 'rect', geometry: at(900, 0) }] };
  const now = { cards: [memo('stays', at(0.4, 0)), memo('moved', at(40, 300)), memo('said', at(300, 300), 'after'), memo('raised', at(600, 0, 240, 160, 9)), memo('came', at(600, 300))], shapes: [{ id: 'mark', type: 'rect', geometry: at(900, 0, 300) }] };
  assert.deepEqual([...changedPapers(then, now)], [['went', 'gone'], ['moved', 'moved'], ['said', 'written'], ['mark', 'moved'], ['came', 'new']], 'which card lies on top is no change of the Desk');
  assert.equal(changedWords(changedPapers(then, now)), '지금은 없는 것 1개 · 옮긴 것 2개 · 내용이 바뀐 것 1개 · 그때는 없던 것 1개');
  assert.equal(changedWords(changedPapers(then, then)), '지금과 같습니다');
  const chart = value => ({ cards: [{ id: 'w', type: 'widget', geometry: at(0, 0), runtimeState: { title: '들어온 돈', items: [{ label: '첫째 주', value }] } }] });
  assert.equal(changedPapers(chart(3), chart(4)).get('w'), 'written');
  assert.equal(changedPapers(null, undefined).size, 0);
});

test('a point is called like now only when nothing a person put on the Desk differs', () => {
  const desk = (card, more = {}) => ({ cards: [{ ...memo('m', at(0, 0)), ...card }, memo('other', at(300, 0))], ...more });
  const paper = (type, runtimeState) => ({ type, runtimeState }), said = (then, now) => changedPapers(desk(then), desk(now)).get('m');
  const reply = text => ({ id: `r-${text}`, author: { kind: 'user' }, text });
  assert.equal(said(paper('memo', { text: '정산', replies: [reply('월요일에 확인')] }), paper('memo', { text: '정산', replies: [] })), 'written', 'a reply that is gone now');
  assert.equal(said(paper('memo', { text: '정산', resolved: true }), paper('memo', { text: '정산' })), 'written', 'a memo that was ticked as done');
  assert.equal(said(paper('memo', { text: '정산', links: [{ targetViewId: 'other' }] }), paper('memo', { text: '정산', links: [] })), 'written', 'a memo that was tied to a card');
  assert.equal(said(paper('file', { root: { rootId: 'a', name: '정산 자료' } }), paper('file', { root: { rootId: 'b', name: '운송장' } })), 'written', 'a file card that is open at another folder');
  const open = (fileId, name) => paper('file', { root: { rootId: 'a', name: '견적 비교' }, fileId, ...(name ? { name } : {}) });
  assert.equal(said(open('1', '가온 견적.md'), open('2', '나래 견적.md')), 'written', 'another file of the same folder');
  assert.equal(said(open('1', '가온 견적.md'), open(null)), 'written', 'the file was put away');
  assert.equal(said(open('1', '가온 견적.md'), open('2', '가온 견적.md')), undefined, 'the same file under a new handle');
  assert.equal(said(open('1'), open('1', '가온 견적.md')), undefined, 'a point from before the name was kept');
  assert.equal(said(paper('widget', { title: '흐름', nodes: [{ id: 'n', label: '접수' }], updatedAt: 1 }), paper('widget', { title: '흐름', nodes: [{ id: 'n', label: '배송' }], updatedAt: 2 })), 'written', 'a drawing with other words');
  assert.equal(said(paper('widget', { title: '흐름', nodes: [], updatedAt: 1 }), paper('widget', { title: '흐름', nodes: [], updatedAt: 2 })), undefined, 'drawn again is no change');
  assert.equal(said(paper('memo', { text: '정산', expanded: true, revision: 3, updatedAt: 1 }), paper('memo', { text: '정산', replies: [], links: [], resolved: false, updatedAt: 2 })), undefined, 'a memo that was opened and closed is the same memo');

  const line = { id: 'l', from: { kind: 'card', id: 'm' }, to: { kind: 'card', id: 'other' }, label: '근거', updatedAt: 1 }, frame = { frameId: 'f', label: '납품', cardIds: ['m', 'other'] };
  const tied = { canvasConnectors: { version: 1, connectors: [line] }, entityFrames: { version: 1, frames: [frame] }, groups: [{ id: 'g', viewIds: ['m', 'other'] }] };
  const words = (then, now) => changedWords(changedPapers(then, now), then, now);
  assert.equal(words(desk({}, tied), desk({}, { canvasConnectors: { connectors: [{ ...line, updatedAt: 9, state: 'running' }] }, entityFrames: { frames: [{ ...frame, cardIds: ['other', 'm'], updatedAt: 9 }] }, groups: [{ id: 'h', viewIds: ['other', 'm'] }] })), '지금과 같습니다');
  for (const key of Object.keys(tied)) assert.equal(words(desk({}, { [key]: tied[key] }), desk({})), '묶음이나 연결선이 다릅니다', key);
  assert.equal(words(desk({}, { canvasConnectors: [line] }), desk({}, { canvasConnectors: [line] })), '지금과 같습니다', 'a Board keeps its lines as a plain list');
  assert.equal(words(desk({}, tied), { cards: [memo('m', at(0, 0))] }), '지금은 없는 것 1개 · 묶음이나 연결선이 다름');
  const source = readFileSync(new URL('../overlay/resources/EGDeskThenAndNow.sys.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source.slice(source.indexOf('async function dressChosen')), /지금과 같습니다/, 'the picture says it by the same rule as the screen reader hears it');
});

test('two pictures in one frame have the same paper at the same place', () => {
  const nameOf = id => `view-${id}`, then = papersOfBody({ cards: [memo('a', at(0, 0)), memo('b', at(900, 500))] }, nameOf), now = papersOfBody({ cards: [memo('a', at(0, 0))] }, nameOf);
  const frame = papersFrame([...then, ...now]), draw = papers => boardMiniModel(papers, { size: 'both', open: true, frame });
  const [left, right] = [draw(now), draw(then)], place = model => model.papers.filter(paper => paper.card === 'view-a').map(({ x, y, w, h }) => [x, y, w, h])[0];
  assert.deepEqual(place(left), place(right));
  assert.deepEqual([left.width, left.height], [right.width, right.height]);
  assert.ok(right.papers.every(paper => paper.x >= 0 && paper.y >= 0 && paper.x + paper.w <= right.width && paper.y + paper.h <= right.height));
  assert.deepEqual([then[0].id, then[0].card, papersOfBody({ cards: [memo('a', at(0, 0))] })[0].card], ['a', 'view-a', null], 'a saved Board that is drawn small names no card');
  const bare = boardMiniModel([], { size: 'then', open: true });
  assert.deepEqual([bare.state, bare.width, papersFrame([])], ['empty', boardMiniModel(now, { size: 'then', open: true }).width, null], 'a Desk with nothing on it is a bare one of the same size');
});

test('both records are dressed after they are drawn, from the points themselves', () => {
  assert.match(surface, /deskThenAndNow\(\)\?\.dress\(panel, deskHistory\.rows\.map\(row => row\.generation\), deskHistory\.record\?\.state\);/);
  assert.match(surface, /boardThenAndNow\(\)\?\.dress\(panel, boardHistory\.rows\.map\(row => row\.revision\), boardHistory\.record\?\.body\);/);
});

test('a record ends where its list ends: neither the wheel past the last point nor the way back leaves the panel pushed up over bare paper', async (t) => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8'), dir = mkdtempSync(path.join(os.tmpdir(), 'egd-then-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // As dress() leaves them: the words that every row has in common are only read out.
  const row = i => `<button type="button" class="egd-store-row"><svg class="egd-board-mini" data-size="then" width="152" height="92"></svg><span class="egd-store-row-time">버전 ${i}</span><span class="egd-store-row-tag" data-common="true">직접 저장</span><span class="egd-store-row-meta">12월 30일 06:48</span></button>`;
  const panel = id => `<section id="${id}" class="egd-store-panel" data-then="true"><div class="egd-store-panel-head"><strong>기록</strong><button type="button" class="egd-store-panel-close">×</button></div><p class="egd-store-panel-copy">저장할 때마다 남습니다.</p>
    <div class="egd-store-list" data-then="true">${Array.from({ length: 26 }, (_, i) => row(26 - i)).join('')}</div></section>`;
  writeFileSync(path.join(dir, 'page.html'), `<!doctype html><html class="egd-design-virtual"><head><meta charset="utf-8"><style>${css}</style></head><body>${panel('egd-desk-history')}${panel('egd-board-history')}</body></html>`);
  let seen;
  try {
    seen = await withHeadlessGecko(async (session) => {
      await session.setViewport(1440, 900);
      await session.navigate(`file://${path.join(dir, 'page.html')}`);
      return session.call(() => [...document.querySelectorAll('.egd-store-panel')].map((panel) => {
        const list = panel.querySelector('.egd-store-list');
        list.scrollTop = list.scrollHeight; panel.scrollTop = panel.scrollHeight;
        return { id: panel.id, listGoes: list.scrollTop > 300, panelGoes: panel.scrollTop };
      }));
    }, { prefix: 'egdesk-then-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  assert.deepEqual(seen, [{ id: 'egd-desk-history', listGoes: true, panelGoes: 0 }, { id: 'egd-board-history', listGoes: true, panelGoes: 0 }]);
});
