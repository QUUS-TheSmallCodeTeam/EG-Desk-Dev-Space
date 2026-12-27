import test from 'node:test';
import assert from 'node:assert/strict';
import { createPresentationController } from '../overlay/resources/EGDeskJointPresentation.sys.mjs';

function makeScene(overrides = {}) {
  return {
    ready: true,
    revision: 'scene-1',
    viewport: { x: 0, y: 0, width: 1280, height: 800 },
    camera: { x: 0, y: 0, zoom: 1, minZoom: 0.25, maxZoom: 2 },
    obstacles: [],
    cards: [
      {
        id: 'card-a',
        entityKey: 'inst-a-1',
        revision: 'rev-a-1',
        visible: true,
        canRead: true,
        movable: true,
        pinned: false,
        collapsed: false,
        title: 'A',
        kind: '메모',
        maySendDescriptor: true,
        rect: { x: 40, y: 60, width: 320, height: 220 },
        z: 1,
        minWidth: 200,
        minHeight: 120,
      },
      {
        id: 'card-b',
        entityKey: 'inst-b-1',
        revision: 'rev-b-1',
        visible: true,
        canRead: true,
        movable: true,
        pinned: false,
        collapsed: false,
        title: 'B',
        kind: '메모',
        maySendDescriptor: true,
        rect: { x: 420, y: 60, width: 320, height: 220 },
        z: 2,
        minWidth: 200,
        minHeight: 120,
      },
    ],
    ...overrides,
  };
}

test('undo rejects a replacement card with same id, rect, and z when entityKey changed, while allowing content edits on the same instance', () => {
  let scene = makeScene();
  const commits = [];
  const ctrl = createPresentationController({
    now: () => 1000,
    read: (key) => (key === 'board-1' ? scene : null),
    commit: (_key, plan, meta) => {
      commits.push({ plan, meta });
      for (const t of plan.targets || []) {
        const card = scene.cards.find(c => c.id === t.id);
        if (card && t.rect) card.rect = { ...t.rect };
        if (card && Number.isFinite(t.z)) card.z = t.z;
      }
      return true;
    },
  });

  // Apply pair layout to card-a and card-b
  assert.equal(ctrl.open('board-1'), true);
  ctrl.select('card-a');
  ctrl.select('card-b');
  ctrl.choose('pair');
  assert.equal(ctrl.apply(), true);
  assert.equal(commits.length, 1);

  // Content edit on same instance (revision changes, entityKey stays 'inst-a-1') -> undo stays valid
  scene.cards[0].revision = 'rev-a-edited';
  scene.cards[0].title = 'A edited';
  assert.equal(ctrl.open('board-1'), true);
  assert.equal(ctrl.view()?.undo, true, 'content edit on same instance must keep undo valid');
  ctrl.close();

  // Replace card-a with a brand-new instance carrying identical id, rect, and z but new entityKey
  scene.cards[0].entityKey = 'inst-a-2';
  assert.equal(ctrl.open('board-1'), true);
  assert.equal(ctrl.view()?.undo, false, 'replacement instance with same id/rect/z must invalidate undo');
  assert.equal(ctrl.undo(), false, 'undo must not move replacement instance');
  assert.equal(commits.length, 1);
});
