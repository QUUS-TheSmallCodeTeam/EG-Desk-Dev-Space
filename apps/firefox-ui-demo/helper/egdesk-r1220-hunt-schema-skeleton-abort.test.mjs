import test from 'node:test';
import assert from 'node:assert/strict';

import { questionName, runSkeletonFlow } from './egdesk-briefing-skeleton.mjs';

const MATERIALS = [
  { alias: 'M1', title: 'A사 견적서 v1', excerpt: '총액 1,200만원. 납기 6주.', at: '2026-11-03', status: 'done' },
  { alias: 'M2', title: 'A사 견적서 v2', excerpt: '총액 1,050만원. 납기 8주.', at: '2026-11-10', status: 'plan', links: [{ type: 'supersedes', toAlias: 'M1' }] },
];

function makeJudge({ onRun = null } = {}) {
  return {
    prepare: async dto => ({ status: 'prepared', ticket: dto, preview: {} }),
    run: async dto => {
      if (onRun) onRun(dto);
      const answers = {};
      for (const q of dto.questions) {
        const name = questionName(q);
        answers[name] = name === 'one_sentence' ? 0.02 : name.startsWith('same_') ? 0.02 : 0.95;
      }
      return { status: 'ok', answers };
    },
    cancel: async () => {},
  };
}

test('runSkeletonFlow stops immediately without retrying or running fillInPieces when signal aborts during fill', async () => {
  const ac = new AbortController();
  let fillCalls = 0;

  const out = await runSkeletonFlow({
    request: 'A사 견적 건 정리해줘',
    materials: MATERIALS,
    judge: makeJudge(),
    signal: ac.signal,
    fill: async () => {
      fillCalls += 1;
      ac.abort();
      return null;
    },
  });

  assert.equal(fillCalls, 1, 'must not invoke fill again (retry or fillInPieces) after abort');
  assert.equal(out.status, 'fallback-chat');
  assert.equal(out.reason, 'aborted');
});

test('runSkeletonFlow stops and reports aborted without invoking fill when signal aborts during order judge.run', async () => {
  const ac = new AbortController();
  let fillCalls = 0;

  const out = await runSkeletonFlow({
    request: 'A사 견적 건 정리해줘',
    materials: MATERIALS,
    judge: makeJudge({
      onRun: dto => {
        if (dto.stage === 'order') ac.abort();
      },
    }),
    signal: ac.signal,
    fill: async () => {
      fillCalls += 1;
      return null;
    },
  });

  assert.equal(fillCalls, 0, 'must not call fill after abort during order judge.run');
  assert.equal(out.status, 'fallback-chat');
  assert.equal(out.reason, 'aborted');
});
