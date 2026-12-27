import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasConnectorController } from '../overlay/resources/EGDeskCanvasConnectors.sys.mjs';

test('joining two cards by click says so in the words on the tool button', () => {
  const said = [];
  const cards = { a: { x: 0, y: 0, width: 100, height: 100 }, b: { x: 300, y: 0, width: 100, height: 100 } };
  const desk = createCanvasConnectorController({ getTargetRect: (kind, id) => cards[id] || null, onNotify: text => said.push(text) });
  desk.setConnectMode(true);
  desk.handleTargetClickInConnectMode('card', 'a');
  desk.handleTargetClickInConnectMode('card', 'b');
  assert.equal(desk.store.size(), 1);
  assert.equal(said.at(-1), '카드를 커넥터로 연결했습니다.');
});
