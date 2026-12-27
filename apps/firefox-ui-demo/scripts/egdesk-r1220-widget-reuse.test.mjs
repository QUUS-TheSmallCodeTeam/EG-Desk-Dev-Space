import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeBoardTopography,
  resolveContextualPlacement,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

test('auto update-existing does not overwrite a card whose explicit topic conflicts despite identical title and anchors', () => {
  const topo = computeBoardTopography({
    cards: [
      { id: 'card-anchor', kind: 'file', rect: { x: 100, y: 100, width: 320, height: 220 } },
      {
        id: 'widget-sales',
        kind: 'widget',
        title: '월간 현황',
        topic: 'sales',
        anchorIds: ['card-anchor'],
        rect: { x: 460, y: 100, width: 360, height: 220 },
      },
    ],
    connectors: [{ fromId: 'card-anchor', toId: 'widget-sales', kind: 'flow' }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const conflicting = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: 'hiring',
    title: '월간 현황',
    relation: 'auto',
    size: { width: 360, height: 220 },
  });

  assert.equal(conflicting.action, 'place', 'conflicting explicit topics must not trigger auto update-existing');
  assert.notEqual(conflicting.updateExistingCandidate?.reason, 'topic-and-anchor-match');

  // Positive control: same topic + same anchor still updates in place even if title evolves.
  const sameTopic = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: 'sales',
    title: '월간 현황 v2',
    relation: 'auto',
    size: { width: 360, height: 220 },
  });
  assert.equal(sameTopic.action, 'update-existing');
  assert.equal(sameTopic.updateExistingCandidate?.cardId, 'widget-sales');
});

test('missing or excluded explicit updateExistingCandidate does not silently fall through to overwrite another card', () => {
  const topo = computeBoardTopography({
    cards: [
      { id: 'card-anchor', kind: 'file', rect: { x: 100, y: 100, width: 320, height: 220 } },
      {
        id: 'widget-other',
        kind: 'widget',
        title: '월간 현황',
        topic: 'sales',
        anchorIds: ['card-anchor'],
        rect: { x: 460, y: 100, width: 360, height: 220 },
      },
    ],
    connectors: [{ fromId: 'card-anchor', toId: 'widget-other', kind: 'flow' }],
    viewport: { width: 1440, height: 900 },
    camera: { pan: { x: 0, y: 0 }, zoom: 1 },
  });

  const missingExplicit = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: 'sales',
    title: '월간 현황',
    relation: 'update-existing',
    updateExistingCandidate: 'widget-deleted-target',
    size: { width: 360, height: 220 },
  });

  assert.equal(missingExplicit.action, 'place', 'missing explicit target must not overwrite another card');
  assert.equal(missingExplicit.updateExistingCandidate, null);
  assert.ok(missingExplicit.warnings.includes('no-matching-artifact-for-update'));

  const excludedExplicit = resolveContextualPlacement(topo, {
    anchorIds: ['card-anchor'],
    topic: 'sales',
    title: '월간 현황',
    relation: 'update-existing',
    updateExistingCandidate: 'widget-other',
    excludeCardIds: ['widget-other'],
    size: { width: 360, height: 220 },
  });

  assert.equal(excludedExplicit.action, 'place', 'excluded explicit target must not overwrite another card');
  assert.equal(excludedExplicit.updateExistingCandidate, null);
});
