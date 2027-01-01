import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Memo from '../overlay/resources/EGDeskMemoState.sys.mjs';

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
function source(name) {
  const start = surface.indexOf(`\n  function ${name}(`) + 1;
  assert.ok(start > 0, name);
  return surface.slice(start, surface.indexOf('\n  }\n', start) + 4);
}
function card(kind, selector, title) {
  return { dataset: { deskWindowKind: kind }, title, classList: { contains: () => false },
    querySelector(query) { assert.equal(query, selector); return { textContent: this.title }; } };
}
function desk(memo, cards) {
  const badge = { textContent: '', title: '' };
  const links = { textContent: '', title: '' };
  const root = { _memoRecord: memo, isConnected: true, dataset: {}, style: {},
    querySelector: selector => ({ '.egd-memo-anchor': badge, '.egd-memo-links': links })[selector] || null };
  const nodes = new Map(cards);
  const rect = { x: 0, y: 0, width: 300, height: 200 };
  const scope = { document: { getElementById: id => nodes.get(id) || null }, MemoState: Memo, state: {},
    memoAnchorCandidates: () => [...nodes.keys()].map(id => ({ id, rect })) };
  const sync = Function(...Object.keys(scope), `${source('syncMemoCardPosition')}\nreturn syncMemoCardPosition;`)(...Object.values(scope));
  return { badge, links, nodes, show(next) { root._memoRecord = next || root._memoRecord; sync(root); return badge.textContent; } };
}
const chartWindow = { id: 'chart', label: '업체별 견적', rect: { x: 0, y: 0, width: 300, height: 200 } };
const newMemo = (target = null) => Memo.createMemoRecord({ id: 'memo-1', seq: 1, text: '납기 1주 차이', point: { x: 900, y: 900 }, target });

test('a memo linked to a window keeps that window name after the selection is gone', () => {
  const chart = card('widget', '.egd-widget-card-title', '업체별 견적');
  const view = desk(newMemo(), [['chart', chart]]);
  assert.equal(view.show(), '위치 고정');
  const linked = Memo.linkMemo(newMemo(), 'chart', '업체별 견적');
  assert.equal(view.show(linked), '→ 업체별 견적');
  assert.equal(view.badge.title, '업체별 견적 위치로 이동 · 메모는 제자리에 남습니다');
  assert.equal(view.links.textContent, '연결');
  chart.title = '업체별 최종 견적';
  assert.equal(view.show(linked), '→ 업체별 최종 견적', 'the name on screen, not the one saved with the link');
  assert.equal(view.show(Memo.unlinkMemo(linked, 'chart')), '위치 고정');
  assert.equal(view.badge.title, '캔버스 위치에 고정된 메모');
});

test('several links name the first open window and count the rest; closed windows are not named', () => {
  const view = desk(newMemo(), [['chart', card('widget', '.egd-widget-card-title', '업체별 견적')], ['chat', card('chat', '.egd-chat-card-title', 'Codex')]]);
  const both = Memo.linkMemo(Memo.linkMemo(newMemo(), 'chart', '업체별 견적'), 'chat', 'Codex');
  assert.equal(view.show(both), '→ 업체별 견적 외 1개');
  view.nodes.delete('chart');
  assert.equal(view.show(both), '→ Codex');
  view.nodes.delete('chat');
  assert.equal(view.show(both), '위치 고정', 'no line is drawn, so no window is named');
});

test('a memo made beside a chart names the chart, not the word card', () => {
  const view = desk(newMemo(chartWindow), [['chart', card('widget', '.egd-widget-card-title', '업체별 견적')]]);
  assert.equal(view.show(), '📎 업체별 견적');
  assert.equal(view.links.textContent, '떼기…');
  assert.match(view.links.title, /업체별 견적에서 떼/);
  assert.equal(view.show(newMemo()), '위치 고정');
  assert.equal(view.links.textContent, '연결');
});
