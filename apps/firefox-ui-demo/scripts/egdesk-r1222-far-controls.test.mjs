import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';
import { createEdgeContextBar } from '../overlay/resources/EGDeskEdgeContextBar.sys.mjs';

function setup() {
  const { doc, body, documentElement } = createStrictMockDom();
  documentElement.setAttribute('data-egd-edge-context-bar', '1');
  const memo = doc.createElement('div');
  memo.id = 'memo';
  body.appendChild(memo);
  const counts = [0, 0, 0];
  ['resolve', 'links', 'toggle'].forEach((key, i) => {
    const b = doc.createElement('button');
    b.className = `egd-memo-${key}`;
    b.textContent = ['해결', '연결', '펼치기'][i];
    b.setAttribute(i ? 'aria-expanded' : 'aria-pressed', 'false');
    b.addEventListener('click', () => {
      counts[i]++;
      b.setAttribute(i ? 'aria-expanded' : 'aria-pressed', 'true');
      b.textContent = ['다시 열기', '연결', '접기'][i];
    });
    memo.appendChild(b);
  });
  const state = { selected: [memo], zoom: .3, collapsed: false };
  const api = createEdgeContextBar({document: doc, getSelectedCards: () => state.selected,
    getZoom: () => state.zoom, isCollapsed: () => state.collapsed });
  api.sync();
  const buttons = () => api.getElement().querySelectorAll('button').filter(b => !b.hidden);
  return { state, api, buttons, counts, labels: () => buttons().map(b => b.textContent) };
}

test('distant memo controls relay once, reflect changes in place and reject a stale selection', () => {
  const { api, state, counts, buttons, labels } = setup();
  assert.deepEqual(labels().slice(0, 3), ['해결', '연결', '펼치기']);
  const targets = buttons().slice(0, 3);
  for (const b of targets) b.click();
  state.zoom = .45;
  api.sync();
  assert.deepEqual(labels().slice(0, 3), ['다시 열기', '연결', '접기']);
  assert.equal(targets[0].getAttribute('aria-pressed'), 'true');
  assert.equal(targets[0], buttons()[0]);
  state.selected = [];
  targets[0].click();
  assert.deepEqual(counts, [1, 1, 1]);
  api.destroy();
});

test('memo detail and window expansion are never offered together, near zoom restores normal controls', () => {
  const { api, state, labels } = setup();
  assert.equal(labels().filter(s => s === '펼치기').length, 1);
  state.collapsed = true;
  api.sync();
  assert.deepEqual(labels(), ['집중 보기', '펼치기', '닫기']);
  state.collapsed = false;
  state.zoom = 1;
  api.sync();
  assert.deepEqual(labels(), ['집중 보기', '최소화', '닫기']);
  api.destroy();
});
