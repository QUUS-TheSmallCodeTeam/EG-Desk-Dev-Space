import test from 'node:test';
import assert from 'node:assert/strict';

import { VISUAL_BRIEF_LIMITS, validateVisualBrief } from '../overlay/resources/EGDeskBriefSchema.sys.mjs';

test('validateVisualBrief guarantees unique <= maxIdChars block, tab, actor, item, and approval request IDs', () => {
  const id96 = 'a'.repeat(VISUAL_BRIEF_LIMITS.maxIdChars);
  const res = validateVisualBrief({
    title: '중복 ID 검증',
    blocks: [
      { id: 'dup', type: 'callout', body: 'first' },
      { id: 'dup-3', type: 'callout', body: 'second' },
      { id: 'dup', type: 'callout', body: 'third' },
      { id: id96, type: 'callout', body: 'long-1' },
      { id: id96, type: 'callout', body: 'long-2' },
      {
        id: 'tabs-blk',
        type: 'tabs',
        tabs: [
          { id: 't', label: 'A' },
          { id: 't-3', label: 'B' },
          { id: 't', label: 'C' },
          { id: id96, label: 'D' },
          { id: id96, label: 'E' },
        ],
      },
      {
        id: 'seq-blk',
        type: 'sequence',
        actors: [
          { id: 'a2', label: 'First' },
          'Second',
          { id: 'a2', label: 'Third' },
        ],
        messages: [{ from: 'a2', to: 'a2', label: 'ping' }],
      },
      {
        id: 'chk-blk',
        type: 'checklist',
        items: [
          { id: 'chk-2', label: 'One' },
          { label: 'Two' },
          { id: 'chk-2', label: 'Three' },
        ],
      },
      {
        id: 'apr-1',
        type: 'approval-receipt',
        requestId: 'req-same',
        headline: '첫 번째 승인',
        targetLabel: '대상 1',
        previewLines: ['내용 1'],
      },
      {
        id: 'apr-2',
        type: 'approval-receipt',
        requestId: 'req-same',
        headline: '두 번째 승인',
        targetLabel: '대상 2',
        previewLines: ['내용 2'],
      },
    ],
  });

  assert.equal(res.ok, true);
  const blockIds = res.brief.blocks.map(b => b.id);
  assert.equal(new Set(blockIds).size, blockIds.length, `block IDs must be unique: ${blockIds.join(', ')}`);
  for (const id of blockIds) {
    assert.ok(id.length <= VISUAL_BRIEF_LIMITS.maxIdChars, `block ID length ${id.length} exceeds maxIdChars`);
  }

  // Round-trip re-validation must preserve generated IDs identically
  const roundtrip = validateVisualBrief(res.brief);
  assert.equal(roundtrip.ok, true);
  assert.deepEqual(roundtrip.brief.blocks.map(b => b.id), blockIds);

  const tabsBlock = res.brief.blocks.find(b => b.id === 'tabs-blk');
  const tabIds = tabsBlock.tabs.map(t => t.id);
  assert.equal(new Set(tabIds).size, tabIds.length, `tab IDs must be unique: ${tabIds.join(', ')}`);
  for (const id of tabIds) {
    assert.ok(id.length <= VISUAL_BRIEF_LIMITS.maxIdChars);
  }

  const seqBlock = res.brief.blocks.find(b => b.id === 'seq-blk');
  const actorIds = seqBlock.actors.map(a => a.id);
  assert.equal(new Set(actorIds).size, actorIds.length, `actor IDs must be unique: ${actorIds.join(', ')}`);

  const chkBlock = res.brief.blocks.find(b => b.id === 'chk-blk');
  const chkIds = chkBlock.items.map(it => it.id);
  assert.equal(new Set(chkIds).size, chkIds.length, `checklist item IDs must be unique: ${chkIds.join(', ')}`);

  const aprBlocks = res.brief.blocks.filter(b => b.type === 'approval-receipt');
  const reqIds = aprBlocks.map(b => b.requestId);
  assert.equal(new Set(reqIds).size, reqIds.length, `approval requestIds must be unique: ${reqIds.join(', ')}`);
});

test('validateVisualBrief does not silently drop valid flow nodes or steps whose omitted auto-id collides with an earlier explicit id', () => {
  const res = validateVisualBrief({
    title: '자동 ID 충돌 보존',
    blocks: [
      {
        id: 'flow-1',
        type: 'flow',
        nodes: [
          { id: 'n2', label: 'First' },
          { label: 'Second' },
        ],
      },
    ],
    steps: [
      { id: 'step-2', title: 'Step A', blockIds: ['flow-1'] },
      { title: 'Step B', blockIds: ['flow-1'] },
    ],
  });

  assert.equal(res.ok, true);
  assert.equal(res.brief.blocks[0].nodes.length, 2, 'valid flow node without explicit id must not be dropped');
  assert.equal(new Set(res.brief.blocks[0].nodes.map(n => n.id)).size, 2);
  assert.equal(res.brief.steps.length, 2, 'valid step without explicit id must not be dropped');
  assert.equal(new Set(res.brief.steps.map(s => s.id)).size, 2);
});

test('validateVisualBrief preserves updatedAt >= createdAt even when createdAt is ahead of now', () => {
  const res = validateVisualBrief({
    title: '타임스탬프 불변식',
    createdAt: 2_000_000_000_000,
    blocks: [{ type: 'callout', body: 'ok' }],
  }, { now: 1_700_000_000_000 });

  assert.equal(res.ok, true);
  assert.ok(res.brief.updatedAt >= res.brief.createdAt);
});
