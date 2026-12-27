import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCanvasGroups,
  createCanvasGroup,
  dissolveCanvasGroups,
} from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';

test('normalizeCanvasGroups does not let a dangling, self-referential, or cyclic invalid group steal views from a valid group', () => {
  const withDangling = normalizeCanvasGroups([
    { id: 'g-bad', viewIds: ['v1'], groupIds: ['missing-group'] },
    { id: 'g-good', viewIds: ['v1', 'v2'] },
  ]);
  assert.deepEqual(withDangling, [{ id: 'g-good', viewIds: ['v1', 'v2'] }]);

  const withSelfRef = normalizeCanvasGroups([
    { id: 'g-self', viewIds: ['v1'], groupIds: ['g-self'] },
    { id: 'g-good', viewIds: ['v1', 'v2'] },
  ]);
  assert.deepEqual(withSelfRef, [{ id: 'g-good', viewIds: ['v1', 'v2'] }]);

  const withCycle = normalizeCanvasGroups([
    { id: 'g-a', viewIds: ['v1'], groupIds: ['g-b'] },
    { id: 'g-b', viewIds: ['v2'], groupIds: ['g-a'] },
    { id: 'g-good', viewIds: ['v2', 'v3'] },
  ]);
  assert.deepEqual(withCycle, [{ id: 'g-good', viewIds: ['v2', 'v3'] }]);
});

test('createCanvasGroup and dissolveCanvasGroups do not throw when groupIds is null or non-array', () => {
  const existing = [{ id: 'g1', viewIds: ['v1', 'v2'] }];
  const createdNull = createCanvasGroup(existing, ['v3', 'v4'], { groupIds: null });
  assert.equal(createdNull.changed, true);
  assert.equal(createdNull.groups.length, 2);

  const createdBad = createCanvasGroup(existing, ['v3', 'v4'], { groupIds: 'g1' });
  assert.equal(createdBad.changed, false);
  assert.equal(createdBad.group, null);

  const dissolvedNull = dissolveCanvasGroups(existing, ['v1'], { groupIds: null });
  assert.equal(dissolvedNull.changed, true);
  assert.deepEqual(dissolvedNull.dissolved, ['g1']);
  assert.deepEqual(dissolvedNull.groups, []);
});
