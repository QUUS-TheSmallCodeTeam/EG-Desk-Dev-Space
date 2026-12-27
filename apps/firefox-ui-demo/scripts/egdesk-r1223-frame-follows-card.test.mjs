// The outline of a frame follows its cards at once: a card resized, or taken along with another, must not stick out of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8');
const slice = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `not found: ${from.trim()}`);
  return surface.slice(start, end);
};
const evaluate = (scope, code) => new Function(...Object.keys(scope), code)(...Object.values(scope));

test('묶음 안 카드의 크기를 바꾸면 놓는 순간 묶음 테두리가 따라온다', () => {
  const run = (label, done) => {
    const log = [], step = { commit: () => { log.push('commit'); return done; }, cancel() {} };
    const history = evaluate({ history: { startGesture: () => step }, state: { entityFrames: { syncAll: () => log.push('frames') } }, gestureCancelPending: false, memoTieOf: () => null, document: { getElementById: () => null } },
      `${slice('    const rawStartGesture = history', '          return step.cancel();\n        },\n      };\n    };\n')}          return step.cancel();\n        },\n      };\n    };\nreturn history;`);
    history.startGesture(label, [{ id: 'chat' }]).commit([{ id: 'chat', rect: {} }]);
    return log;
  };
  assert.deepEqual(run('resize', true), ['commit', 'frames']);
  assert.deepEqual(run('resize', false), ['commit'], 'nothing changed');
  assert.deepEqual(run('move', true), ['commit'], 'the drop decides first which frame a moved card belongs to');
});

test('여러 장을 끌면 함께 끌린 카드가 든 묶음도 놓는 순간 다시 맞춰진다', () => {
  const run = members => {
    const log = [], card = { id: 'chat', classList: { contains: () => false } }, after = { x: 0, y: 0, width: 10, height: 10 };
    const frames = [{ frameId: 'f-1', cardIds: ['memo'], bounds: after }];
    evaluate({ EntityFrames: { findEntityFrameAtPoint: () => null }, cardRect: () => after, after, drag: { card, members, startFrames: { frames } },
      state: { entityFrames: { listFrames: () => frames, adoptCardIntoFrame() {}, getFrameForCard: () => null, serialize: () => ({ frames }), syncAll: () => log.push('frames') } } },
    `${slice("          const frames = typeof state.entityFrames?.listFrames === 'function'", '          } else {\n            state.entityFrames?.bindCardByDrop')}          }`);
    return log;
  };
  assert.deepEqual(run([{ id: 'memo' }]), ['frames']);
  assert.deepEqual(run([]), [], 'a card dropped alone settles its own frame already');
});
