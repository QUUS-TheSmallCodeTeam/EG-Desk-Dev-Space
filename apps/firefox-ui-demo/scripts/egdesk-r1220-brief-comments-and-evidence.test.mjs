// Round 20261220 lane/brief: verify briefing comment draft removal boundary (6.1),
// partial sourceIds exclusion (6.2), post-delete re-submit & resolve-vs-stale-GET (6.3),
// delete/edit revision pinning (6.4, 6.5), and rejected evidence card cleanup (8.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readSurfaceSource } from './egdesk-surface-source.mjs';
import * as Briefing from '../overlay/resources/EGDeskBriefingState.sys.mjs';

const surface = readSurfaceSource();

function extractBraceBlock(head) {
  const start = surface.indexOf(head);
  assert.ok(start >= 0, `block not found: ${head}`);
  let depth = 0;
  let i = surface.indexOf('{', start + head.length - 1);
  for (; i < surface.length; i++) {
    if (surface[i] === '{') depth++;
    else if (surface[i] === '}' && --depth === 0) break;
  }
  return surface.slice(start, i + 1);
}

const commentId = '20000000-0000-4000-8000-000000000001';
const briefing = {
  id: 'brief-r1220',
  title: '두 자료 비교',
  conversationId: 'cid-1',
  runId: 'run-1',
  answerId: 'ans-1',
  steps: [
    {
      id: 'step-ab',
      text: '두 자료를 비교합니다.',
      targets: [
        { sourceId: 'src-a', hash: 'h-a' },
        { sourceId: 'src-b', hash: 'h-b' },
      ],
    },
  ],
};

function savedRow(over = {}) {
  return {
    id: commentId,
    briefingId: briefing.id,
    conversationId: briefing.conversationId,
    runId: briefing.runId,
    answerId: briefing.answerId,
    stepId: 'step-ab',
    stepIndex: 0,
    seq: 1,
    text: '초기 의견',
    sourceIds: ['src-a', 'src-b'],
    resolved: false,
    revision: 1,
    clientRequestId: '10000000-0000-4000-8000-000000000001',
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

test('6.1 briefingDraftWithout removes only boundary-aligned appended block and preserves earlier user text and edited blocks', () => {
  const block = '[두 자료 비교 · 1단계 · 의견 #1]\n의견: 확인';
  assert.equal(
    Briefing.briefingDraftWithout(`앞 문장\n\n${block}\n\n중간\n\n${block}`, block),
    `앞 문장\n\n${block}\n\n중간`,
    'must remove trailing appended block, not earlier user-quoted block',
  );
  assert.equal(
    Briefing.briefingDraftWithout(`앞 문장\n\n${block}추가`, block),
    `앞 문장\n\n${block}추가`,
    'must not chop out block when user edited/appended directly to it',
  );
  assert.equal(
    Briefing.briefingDraftWithout(`앞글자${block}\n\n뒤`, block),
    `앞글자${block}\n\n뒤`,
    'must not match mid-line occurrence',
  );
});

test('6.2 briefingInputsForRefs respects per-comment subset sourceIds when provided', () => {
  const messages = [{ role: 'assistant', briefing }];
  const inputs = [{ sourceId: 'src-a', hash: 'h-a' }, { sourceId: 'src-b', hash: 'h-b' }];
  const refs = [
    { commentId: 'c2', briefingId: briefing.id, stepId: 'step-ab' },
  ];
  // Remaining comment c2 only referenced src-b (subset of step-ab's [src-a, src-b])
  const kept = Briefing.briefingInputsForRefs(inputs, refs, messages, {
    commentSourcesById: new Map([['c2', ['src-b']]]),
  });
  assert.deepEqual(kept.map(i => i.sourceId), ['src-b'], 'must drop src-a when remaining comment only references src-b');
});

test('6.3 deleting a newly submitted comment clears attempt receipt so re-submitting same text posts fresh', async () => {
  const calls = [];
  let seq = 0;
  const ids = [
    '10000000-0000-4000-8000-000000000011',
    '10000000-0000-4000-8000-000000000012',
  ];
  const record = { text: '같은 의견', comments: [] };
  const ctrl = Briefing.createBriefingComments({
    session: Briefing.beginBriefing(briefing, {}),
    record,
    current: () => true,
    makeId: () => ids[calls.filter(c => c.method === 'POST' && !c.action).length],
    request: async (method, body, id, action) => {
      calls.push({ method, body, id, action });
      if (action === 'delete') {
        return { deleted: { id, briefingId: briefing.id, stepId: 'step-ab', seq: 1, deleted: true } };
      }
      seq += 1;
      return {
        comment: savedRow({
          id: `20000000-0000-4000-8000-00000000000${seq}`,
          seq,
          text: body.text,
          clientRequestId: body.clientRequestId,
        }),
      };
    },
    included: () => false,
    include: () => {},
    exclude: () => true,
  });

  assert.equal(await ctrl.submit('같은 의견'), true);
  assert.equal(ctrl.view().comments.length, 1);
  const firstId = ctrl.view().comments[0].id;
  assert.equal(await ctrl.deleteComment(firstId), true);
  assert.equal(ctrl.view().comments.length, 0);

  // Re-submitting the exact same text must create a new comment instead of silently returning false
  assert.equal(await ctrl.submit('같은 의견'), true);
  assert.equal(ctrl.view().comments.length, 1);
  assert.equal(ctrl.view().comments[0].seq, 2);
});

test('6.3 stale GET started before setResolved must not revert resolved status', async () => {
  let resolveGet;
  const getPromise = new Promise(resolve => { resolveGet = resolve; });
  const record = { text: '', comments: [savedRow({ resolved: false, updatedAt: 1 })] };
  const ctrl = Briefing.createBriefingComments({
    session: Briefing.beginBriefing(briefing, {}),
    record,
    current: () => true,
    makeId: () => '10000000-0000-4000-8000-000000000099',
    request: async (method, body) => {
      if (method === 'GET') return getPromise;
      return { comment: savedRow({ resolved: body.resolved, updatedAt: 2 }) };
    },
    included: () => false,
    include: () => {},
  });

  const pendingGet = ctrl.refresh();
  assert.equal(await ctrl.setResolved(commentId, true), true);
  assert.equal(ctrl.view().comments[0].resolved, true);

  // Stale GET finishes after setResolved with older resolved: false
  resolveGet({ briefingId: briefing.id, comments: [savedRow({ resolved: false, updatedAt: 1 })] });
  await pendingGet;
  assert.equal(ctrl.view().comments[0].resolved, true, 'stale GET must not overwrite newer resolved state');
});

test('6.4 and 6.5 delete confirmation disarms on revision change and edit/delete reject stale expectedRevision', async () => {
  const calls = [];
  const record = { text: '', comments: [savedRow({ text: 'v1 본문', revision: 1 })] };
  const ctrl = Briefing.createBriefingComments({
    session: Briefing.beginBriefing(briefing, {}),
    record,
    current: () => true,
    makeId: () => '10000000-0000-4000-8000-000000000099',
    request: async (method, body, id, action) => {
      calls.push({ method, body, id, action });
      if (method === 'GET') return { briefingId: briefing.id, comments: [savedRow({ text: 'v2 본문', revision: 2 })] };
      return { comment: savedRow({ text: body.text, revision: 3 }) };
    },
    included: () => false,
    include: () => {},
  });

  // Refresh brings v2 into record.comments
  await ctrl.refresh();
  assert.equal(ctrl.view().comments[0].revision, 2);

  // Editing from stale base revision 1 must refuse without POSTing v3
  assert.equal(await ctrl.editComment(commentId, 'C 수정안', { expectedRevision: 1 }), false);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0, 'zero POST on stale edit expectedRevision');
  assert.match(ctrl.view().comments[0].stateError, /다른 곳에서 먼저 바뀌었습니다/);

  // Deleting from stale armed revision 1 must refuse without POSTing delete
  assert.equal(await ctrl.deleteComment(commentId, { expectedRevision: 1 }), false);
  assert.equal(calls.filter(c => c.method === 'POST').length, 0, 'zero POST on stale delete expectedRevision');

  // Verify mountBriefingCommentChanges UI disarms delete confirm when paint receives v2, and passes expectedRevision on edit save
  const mountSrc = extractBraceBlock('  function mountBriefingCommentChanges(');
  function fakeEl(tag, props = {}, ...children) {
    const node = {
      tagName: tag.toUpperCase(),
      attributes: {},
      dataset: {},
      listeners: {},
      hidden: props.hidden === 'true' || props.hidden === true,
      textContent: children.filter(Boolean).join(''),
      value: '',
      isConnected: true,
      getAttribute(k) { return this.attributes[k] ?? null; },
      setAttribute(k, v) { this.attributes[k] = String(v); },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      fire(type) { for (const fn of this.listeners[type] || []) fn({ type }); },
      focus() {},
    };
    if (props.data) Object.assign(node.dataset, props.data);
    return node;
  }
  const editCalls = [];
  const deleteCalls = [];
  const fakeCtrl = {
    editComment: async (...args) => { editCalls.push(args); return false; },
    deleteComment: async (...args) => { deleteCalls.push(args); return false; },
    exclude: () => true,
  };
  const mount = vm.compileFunction(`${mountSrc}\nreturn mountBriefingCommentChanges;`, ['el', 'BriefingState'])(fakeEl, Briefing);
  const v1 = savedRow({ text: 'v1 본문', revision: 1 });
  const v2 = savedRow({ text: 'v2 본문', revision: 2 });
  const body = fakeEl('p', {}, v1.text);
  const ui = mount(v1, () => fakeCtrl, () => {}, body);
  ui.paint(v1, Briefing.briefingCommentRow(v1), false);

  const [, editBtn, deleteBtn] = ui.buttons;
  // Arm delete on v1
  deleteBtn.fire('click');
  assert.equal(deleteBtn.dataset.confirm, 'true');
  // Background GET arrives with v2 -> must disarm!
  ui.paint(v2, Briefing.briefingCommentRow(v2), false);
  assert.equal(deleteBtn.dataset.confirm, undefined, 'delete confirmation must disarm when revision advances to v2');
  // Pressing delete now re-arms on v2 instead of immediately deleting!
  deleteBtn.fire('click');
  assert.equal(deleteCalls.length, 0, 'must re-arm on v2 rather than immediately deleting');
  assert.equal(deleteBtn.dataset.confirm, 'true');

  // Edit opened on v1, refresh updates to v2, then Save passes expectedRevision: 1
  const ui2 = mount(v1, () => fakeCtrl, () => {}, fakeEl('p', {}, v1.text));
  ui2.paint(v1, Briefing.briefingCommentRow(v1), false);
  const [, editBtn2] = ui2.buttons;
  editBtn2.fire('click');
  ui2.paint(v2, Briefing.briefingCommentRow(v2), false);
  // Find save button inside editor (children weren't stored on fakeEl, so intercept via el)
  const created = [];
  const trackEl = (tag, props = {}, ...children) => { const n = fakeEl(tag, props, ...children); created.push(n); return n; };
  const mount2 = vm.compileFunction(`${mountSrc}\nreturn mountBriefingCommentChanges;`, ['el', 'BriefingState'])(trackEl, Briefing);
  const ui3 = mount2(v1, () => fakeCtrl, () => {}, trackEl('p', {}, v1.text));
  ui3.paint(v1, Briefing.briefingCommentRow(v1), false);
  const editInput = created.find(n => n.dataset.testid === 'briefing-comment-edit-input');
  const saveBtn = created.find(n => n.dataset.testid === 'briefing-comment-edit-save');
  const openEditBtn = created.find(n => n.dataset.testid === 'briefing-comment-edit');
  openEditBtn.fire('click');
  editInput.value = '사용자 수정 C';
  ui3.paint(v2, Briefing.briefingCommentRow(v2), false);
  saveBtn.fire('click');
  await new Promise(r => setTimeout(r, 0));
  assert.equal(editCalls.length, 1);
  assert.deepEqual(editCalls[0], [commentId, '사용자 수정 C', { expectedRevision: 1 }]);
  assert.equal(editInput.value, '사용자 수정 C', 'user edit text preserved on conflict');
});

test('8.3 openInputEvidence cleans up listeners and sourceRef on rejected newly created card', async () => {
  const openSrc = extractBraceBlock('      async openInputEvidence(threadId, reference, options = {}) {');
  let cleanedUp = 0;
  let unregistered = 0;
  let removed = 0;
  const newCard = {
    id: 'egd-input-evidence-99',
    isConnected: true,
    _cleanup() { cleanedUp++; },
    remove() { removed++; this.isConnected = false; },
  };
  const bridge = vm.runInNewContext(`({ ${openSrc} })`, {
    state: { codex: { briefingSession: { preparationScope: 'scope-1' } }, activeEntityId: 'egd-input-evidence-99' },
    getCodexThreadById: () => ({ id: 'room-1' }),
    boardNotice: () => {},
    briefingReadReferenceCurrent: () => true,
    document: { querySelectorAll: () => [] },
    spawnInputEvidence: () => newCard,
    rememberBriefingMinimapEvidence: () => false,
    unregisterSourceRefCard: card => { if (card === newCard) unregistered++; },
    setActiveEntity: id => { if (id === null) bridge._clearedActive = true; },
  });
  bridge.readInput = async () => ({ source: { text: 'hello' } });

  const res = await bridge.openInputEvidence('room-1', { sourceId: 's1', hash: 'h1' }, { briefingScope: 'scope-1' });
  assert.equal(res, null);
  assert.equal(removed, 1);
  assert.equal(cleanedUp, 1, 'newly created rejected card must invoke _cleanup()');
  assert.equal(unregistered, 1, 'newly created rejected card must unregister sourceRef');
  assert.equal(bridge._clearedActive, true, 'must clear activeEntityId if rejected card was active');
});
