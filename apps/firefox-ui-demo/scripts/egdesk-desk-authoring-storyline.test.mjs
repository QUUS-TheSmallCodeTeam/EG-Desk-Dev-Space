// Top 4 A2 (EGDESK_DESK_AUTHORING_PLUS): a person makes a Storyline, it is kept with its Board, and a word about a step goes to the chat draft.
// Pure modules only; the Desk, the snapshots and the chat are wired later.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import * as Author from '../overlay/resources/EGDeskStorylineAuthor.sys.mjs';
import { cleanStorylineText, createStorylineController, normalizeStoryline } from '../overlay/resources/EGDeskSpatialTour.sys.mjs';
import { storeSafeCopy } from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import { createStrictMockDom } from './egdesk-r1220-vpc-harness.support.mjs';

const {
  STORYLINE_SNAPSHOT_VERSION, MAX_STORYLINES_PER_BOARD, STORYLINE_MAX_FEEDBACK_LEN,
  createStorylineDraft, addStorylineStep, removeStorylineStep, reorderStorylineStep, updateStorylineStep, replaceStorylineStepTarget, renameStorylineDraft, finalizeStorylineDraft,
  createBoardStorylineStore, canonicalizeFrameIdForBoard, serializeBoardStorylines, sanitizeBoardStorylinesForLocalSnapshot, restoreBoardStorylines,
  buildStorylineStepFeedbackDraft,
} = Author;

const NOW = 1_800_000_000_000;
const clone = value => JSON.parse(JSON.stringify(value));
const secret = ['sk', 'abcdefghijklmnop1234'].join('-');
const homePath = ['', 'Users', 'someone', 'Documents', '견적.xlsx'].join('/');
const uuid = ['0f8fad5b', 'd9cb', '469f', 'a165', '70867728950e'].join('-');
const targets = storyline => storyline.steps.map(step => step.targetId);
const story = (id, ids, more = {}) => ({ id, title: `흐름 ${id}`, steps: ids.map(targetId => ({ targetId })), ...more });

test('a draft starts empty, takes steps, and each change makes a new draft', () => {
  const empty = createStorylineDraft({ title: '정산 검토', now: NOW });
  assert.deepEqual([empty.title, empty.author, empty.steps, empty.createdAt, empty.updatedAt], ['정산 검토', 'human', [], NOW, NOW]);
  assert.match(empty.id, /^story-[a-z0-9-]+$/);
  assert.notEqual(createStorylineDraft({ now: NOW }).id, empty.id, 'two drafts of the same moment are two');
  assert.equal(createStorylineDraft().title, '책상 흐름 보기');
  assert.equal(createStorylineDraft({ author: 'someone else' }).author, 'human');

  const one = addStorylineStep(empty, { targetId: 'card-1' });
  const two = addStorylineStep(one, { targetId: 'eframe:budget', targetKind: 'frame', zoom: 'meso', caption: ' 예산 묶음 ' });
  assert.deepEqual([empty.steps.length, one.steps.length, two.steps.length], [0, 1, 2]);
  assert.deepEqual(two.steps, [
    { index: 0, targetId: 'card-1', targetKind: 'auto', zoom: 'micro', level: 'card', caption: '' },
    { index: 1, targetId: 'eframe:budget', targetKind: 'frame', zoom: 'meso', level: 'entity-frame', caption: '예산 묶음' },
  ]);
  for (const targetId of ['', undefined, null, 7, '__proto__', 'constructor', 'x'.repeat(97)]) assert.equal(addStorylineStep(empty, { targetId }).reason, 'invalid-target');

  let full = empty;
  for (let i = 0; i < 12; i += 1) full = addStorylineStep(full, { targetId: `card-${i}` });
  const over = addStorylineStep(full, { targetId: 'card-12' });
  assert.deepEqual([full.steps.length, over.ok, over.reason, typeof over.error], [12, false, 'max-steps', 'string']);

  const original = updateStorylineStep(full, 5, { caption: '이 설명은 그대로', zoom: 'macro' });
  const replaced = replaceStorylineStepTarget(original, 5, { targetId: 'new-frame', targetKind: 'frame' });
  assert.deepEqual(replaced.steps, original.steps.with(5, { ...original.steps[5], targetId: 'new-frame', targetKind: 'frame' }));
  assert.equal(original.steps[5].targetId, 'card-5');
  assert.equal(replaceStorylineStepTarget(full, 12, { targetId: 'more', targetKind: 'card' }).reason, 'invalid-step');
  for (const targetId of ['', '__proto__', 'constructor', 'x'.repeat(97)]) assert.equal(replaceStorylineStepTarget(full, 0, { targetId, targetKind: 'card' }).reason, 'invalid-target');
  const moved = reorderStorylineStep(full, 0, 11);
  assert.deepEqual([targets(moved)[0], targets(moved)[11], moved.steps.map(step => step.index)], ['card-1', 'card-0', [...Array(12).keys()]]);
  assert.deepEqual(targets(reorderStorylineStep(full, 11, 0)).slice(0, 2), ['card-11', 'card-0']);
  const fewer = removeStorylineStep(full, 0);
  assert.deepEqual([fewer.steps.length, fewer.steps[0].index, fewer.steps[0].targetId], [11, 0, 'card-1']);
  assert.deepEqual(removeStorylineStep(one, 0).steps, [], 'a draft may be emptied');
  for (const at of [-1, 12, 0.5, '0', undefined]) {
    assert.equal(removeStorylineStep(full, at).reason, 'invalid-step');
    assert.equal(updateStorylineStep(full, at, { caption: '가' }).reason, 'invalid-step');
    assert.equal(reorderStorylineStep(full, at, 0).reason, 'invalid-step');
    assert.equal(reorderStorylineStep(full, 0, at).reason, 'invalid-step');
  }
  const told = updateStorylineStep(two, 0, { caption: '먼저 본다', zoom: 'macro', targetKind: 'card', targetId: 'elsewhere' });
  assert.deepEqual(told.steps[0], { index: 0, targetId: 'card-1', targetKind: 'card', zoom: 'macro', level: 'board', caption: '먼저 본다' });
  assert.deepEqual(updateStorylineStep(told, 0, { zoom: 'sky' }).steps[0], told.steps[0]);
  assert.equal(updateStorylineStep(told, 0, { caption: '' }).steps[0].caption, '');
});

test('words of a storyline are cleaned as the player cleans them, and only one with a step can be kept', () => {
  const draft = renameStorylineDraft(addStorylineStep(createStorylineDraft({ now: 1 }), { targetId: 'card-1', caption: `비밀번호: abc\u0000 ${secret}` }), ` 검토\u202e ${secret} `);
  assert.equal(draft.title, '검토 [REDACTED]');
  assert.equal(draft.steps[0].caption, '비밀번호: [REDACTED] [REDACTED]');
  assert.equal(renameStorylineDraft(draft, '  ').title, '책상 흐름 보기');
  assert.equal(renameStorylineDraft(draft, '가'.repeat(100)).title.length, 72);

  const kept = finalizeStorylineDraft(draft, { now: NOW });
  assert.equal(kept.ok, true);
  assert.deepEqual([kept.storyline.id, kept.storyline.author, kept.storyline.createdAt, kept.storyline.updatedAt], [draft.id, 'human', 1, NOW]);
  const { author, updatedAt, ...played } = kept.storyline;
  assert.deepEqual(normalizeStoryline(kept.storyline).storyline, played, 'the player takes it as it is');
  for (const bad of [createStorylineDraft(), {}, null, undefined, { steps: 'no' }]) {
    const refused = finalizeStorylineDraft(bad);
    assert.deepEqual([refused.ok, typeof refused.error], [false, 'string']);
  }
});

test('a private key stays out of a storyline, whether its first line is in capitals or in small letters', () => {
  const body = 'Q7w8'.repeat(6);
  const fence = (word, kind) => [`-----${word}`, `${kind}-----`].join(' ');
  for (const kind of ['PRIVATE KEY', 'RSA PRIVATE KEY', 'ENCRYPTED PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
    const whole = `${fence('BEGIN', kind)}\n${body}\n${body}\n${fence('END', kind)}`;
    for (const key of [whole, whole.toLowerCase(), whole.replace('BEGIN', 'Begin'), whole.replaceAll('\n', '\r\n'), whole.replaceAll('\n', ' ')]) {
      for (const [text, expected] of [
        [`열쇠 ${key} 확인`, '열쇠 [REDACTED] 확인'],
        [`열쇠 ${key.slice(0, -20)}`, '열쇠 [REDACTED]'], // no last line: everything after the first one goes
        [`password: ${key} 확인`, '[REDACTED] 확인'],
        [`비밀 키: ${key} 확인`, '비밀 키: [REDACTED] 확인'],
      ]) {
        const { storyline } = normalizeStoryline({ title: text, steps: [{ targetId: 'card-1', caption: text }] });
        assert.deepEqual([storyline.title, storyline.steps[0].caption], [expected, expected], JSON.stringify(text));
      }
    }
  }
  assert.equal(cleanStorylineText('공개 키 -----BEGIN PUBLIC KEY----- 는 비밀이 아니다'), '공개 키 -----BEGIN PUBLIC KEY----- 는 비밀이 아니다');
});

test('words that only follow "basic" are told as they are; a sign-in written after it is not', () => {
  for (const text of ['basic information', 'Basic guide', 'Basic information 정리', 'See basic information.', 'Basic information...', 'BASIC INFORMATION', 'Basic authentication 방식', 'basic step-by-step guide', 'Basic read/write 권한',
    'basic troubleshooting', 'Basic Responsibilities', 'basic plan-2026', 'basic introduction, basic information']) {
    const draft = renameStorylineDraft(addStorylineStep(createStorylineDraft({ now: 1 }), { targetId: 'card-1', caption: text }), text);
    assert.deepEqual([draft.title, draft.steps[0].caption], [text, text]);
  }
  const user = 'dXNlcjpw' + 'YXNzMTIzNA==', run = 'Q7w8'.repeat(6);
  for (const front of ['Basic ', 'basic ', 'BASIC ', 'bAsIc  ']) {
    for (const value of [user, user.toLowerCase(), user.toUpperCase(), user.replace('==', ''), run, 'abcd1234', 'user-pass-9x8y7z6w']) {
      assert.equal(cleanStorylineText(`키 ${front}${value} 저장`), '키 [REDACTED] 저장', front + value);
    }
  }
  for (const front of ['Bearer ', 'bearer ', 'BEARER ']) assert.equal(cleanStorylineText(`키 ${front}only-plain-words 저장`), '키 [REDACTED] 저장', 'nothing but a sign-in follows this one');
});

test('a very long text is cleaned without delay', () => {
  for (const part of ['-----BEGIN ', '-----BEGIN PRIVATE KEY', '-----BEGIN PRIVATE KEY----- -----END ', 'basic ', 'basic a-', 'basic a.a.a.a.a.a.a.a.a.a.a.a.a.a.', 'basic ......', 'a']) {
    const start = performance.now();
    cleanStorylineText(part.repeat(Math.ceil(200_000 / part.length)));
    assert.ok(performance.now() - start < 2000, part);
  }
});

test('a board keeps up to eight storylines: a person\'s are never pushed out, an agent\'s oldest is', () => {
  const store = createBoardStorylineStore();
  assert.deepEqual([store.list('b1'), store.getActive('b1'), store.serializeDesk()], [[], null, null]);
  const mine = store.upsert('b1', story('mine', ['card-1']), { author: 'human', now: 1 });
  assert.deepEqual([mine.ok, store.getActive('b1').id, store.getActive('b1').author], [true, 'mine', 'human']);
  for (let i = 0; i < 7; i += 1) assert.equal(store.upsert('b1', story(`agent-${i}`, ['card-1']), { author: 'agent', now: 10 + i }).ok, true);
  assert.equal(store.list('b1').length, MAX_STORYLINES_PER_BOARD);
  const pushed = store.upsert('b1', story('new', ['card-1']), { author: 'human', now: 50 });
  assert.deepEqual([pushed.ok, pushed.evictedId, store.list('b1').length], [true, 'agent-0', 8]);
  assert.equal(store.list('b1').some(each => each.id === 'mine'), true);
  assert.deepEqual(store.list('b2'), [], 'another board has its own');

  for (let i = 0; i < 6; i += 1) store.upsert('b1', story(`mine-${i}`, ['card-1']), { author: 'human', now: 60 + i });
  assert.equal(store.list('b1').every(each => each.author === 'human'), true);
  for (const author of ['human', 'agent']) {
    const refused = store.upsert('b1', story('ninth', ['card-1']), { author });
    assert.deepEqual([refused.ok, refused.reason, typeof refused.error, store.list('b1').length], [false, 'max-storylines', 'string', 8]);
  }
});

test('saving again replaces the same storyline, but an agent cannot write over what a person made', () => {
  const store = createBoardStorylineStore();
  store.upsert('b1', story('s', ['card-1']), { author: 'human', now: 1 });
  const again = store.upsert('b1', story('s', ['card-2']), { author: 'human', now: 2 }).storyline;
  assert.deepEqual([store.list('b1').length, targets(again), again.createdAt, again.updatedAt], [1, ['card-2'], 1, 2]);
  const agent = store.upsert('b1', story('s', ['card-9']), { author: 'agent', now: 3 }).storyline;
  assert.notEqual(agent.id, 's');
  assert.deepEqual(store.list('b1').map(targets), [['card-2'], ['card-9']]);
  const taken = store.upsert('b1', { ...agent, title: '고친 흐름' }, { author: 'human', now: 4 }).storyline;
  assert.deepEqual([taken.id, taken.author, store.list('b1').length], [agent.id, 'human', 2], 'a person can take over what an agent made');
  const nameless = [1, 2].map(() => store.upsert('b1', { steps: [{ targetId: 'card-1' }] }, { author: 'agent', now: 5 }).storyline.id);
  assert.notEqual(nameless[0], nameless[1]);

  for (const [board, raw, reason] of [['', story('x', ['c']), 'invalid-board'], ['__proto__', story('x', ['c']), 'invalid-board'], [null, story('x', ['c']), 'invalid-board'],
    ['b1', { id: 'x', steps: [] }, 'invalid-storyline'], ['b1', null, 'invalid-storyline'], ['b1', story('x', ['__proto__']), 'invalid-storyline']]) {
    assert.equal(store.upsert(board, raw).reason, reason);
  }
  assert.throws(() => { store.list('b1')[0].steps[0].targetId = 'other'; }, TypeError, 'what is kept is not changed from outside');
  store.list('b1').length = 0;
  assert.equal(store.list('b1').length > 0, true);
});

test('which storyline is active can be chosen, and removing it leaves the latest of the rest', () => {
  const store = createBoardStorylineStore();
  store.upsert('b1', story('a', ['card-1']), { now: 1 });
  store.upsert('b1', story('b', ['card-1']), { now: 3 });
  store.upsert('b1', story('c', ['card-1']), { now: 2, setActive: false });
  assert.equal(store.getActive('b1').id, 'b');
  assert.deepEqual([store.setActive('b1', 'a'), store.setActive('b1', 'nope'), store.getActive('b1').id], [true, false, 'a']);
  assert.deepEqual([store.remove('b1', 'a'), store.remove('b1', 'a'), store.getActive('b1').id], [true, false, 'b']);
  assert.deepEqual([store.remove('b1', 'c'), store.getActive('b1').id], [true, 'b']);
  assert.deepEqual([store.setActive('b1', null), store.getActive('b1'), store.list('b1').length], [true, null, 1], 'none may be active');
  assert.deepEqual([store.clearBoard('b1'), store.clearBoard('b1'), store.list('b1'), store.serializeDesk()], [true, false, [], null]);
});

test('the Desk comes back after a restart with every storyline and the active one of each board', () => {
  const store = createBoardStorylineStore();
  store.upsert('b1', { ...story('s1', ['card-1', 'eframe:x']), steps: [{ targetId: 'card-1' }, { targetId: 'eframe:x', targetKind: 'frame' }] }, { author: 'human', now: 1 });
  store.upsert('b1', story('s2', ['card-2']), { author: 'agent', now: 2 });
  store.upsert('b2', story('s3', ['card-1']), { now: 3 });
  store.setActive('b1', 's1');
  const saved = store.serializeDesk();
  assert.deepEqual([saved.version, Object.keys(saved.byBoard), saved.activeByBoard], [STORYLINE_SNAPSHOT_VERSION, ['b1', 'b2'], { b1: 's1', b2: 's3' }]);
  assert.deepEqual(storeSafeCopy(saved), saved, 'the Desk store takes every field');

  const same = createBoardStorylineStore();
  same.hydrateDesk(clone(saved));
  assert.deepEqual(same.serializeDesk(), saved);
  // The Map comes from the browser window, which has a Map of its own.
  for (const cardIdMap of [new Map([['card-1', 'card-9'], ['card-9', 'card-1']]), { 'card-1': 'card-9' }, vm.runInNewContext("new Map([['card-1', 'card-9'], ['eframe:x', 'no']])")]) {
    const back = createBoardStorylineStore();
    back.hydrateDesk(clone(saved), { cardIdMap });
    assert.deepEqual([...back.list('b1'), ...back.list('b2')].map(targets), [['card-9', 'eframe:x'], ['card-2'], ['card-9']]);
    assert.equal(back.getActive('b1').id, 's1');
    assert.equal(back.getActive('b1').updatedAt, 1, 'coming back is not a change');
  }
  store.remapCardIds(vm.runInNewContext("new Map([['card-1', 'card-7']])"));
  assert.deepEqual([...store.list('b1'), ...store.list('b2')].map(targets), [['card-7', 'eframe:x'], ['card-2'], ['card-7']]);
  assert.equal(store.getActive('b1').id, 's1');
});

test('a Desk saved before storylines, or a broken one, opens without an error', () => {
  for (const raw of [undefined, null, {}, [], 'no', 3, { version: 1 }, { byBoard: null }, { byBoard: [] }, { byBoard: { b1: 'no', b2: [null, 3, {}, { steps: [{}] }] } }]) {
    const store = createBoardStorylineStore();
    store.upsert('old', story('s', ['card-1']));
    assert.doesNotThrow(() => store.hydrateDesk(raw));
    assert.equal(store.serializeDesk(), null, 'nothing of the Desk before stays');
  }
  for (const raw of [undefined, null, {}, 'no', [null, 3, 'x', {}, { steps: [null] }]]) {
    assert.deepEqual(serializeBoardStorylines(raw, {}), []);
    assert.deepEqual(sanitizeBoardStorylinesForLocalSnapshot(raw, {}), []);
    assert.deepEqual(restoreBoardStorylines(raw, {}), []);
  }
  assert.deepEqual([serializeBoardStorylines([story('s', ['c'])]), sanitizeBoardStorylinesForLocalSnapshot([story('s', ['c'])]), restoreBoardStorylines([story('s', ['c'])])], [[], [], []]);

  const hostile = JSON.parse(`{"version":1,"byBoard":{"__proto__":[{"id":"p","steps":[{"targetId":"c"}]}],"constructor":[{"id":"q","steps":[{"targetId":"c"}]}],
    "b1":[{"id":"__proto__","title":"가","__proto__":{"bad":1},"steps":[{"targetId":"card-1","__proto__":{"bad":1}},{"targetId":"__proto__"}]}]},"activeByBoard":{"b1":"nope","__proto__":"x"}}`);
  const store = createBoardStorylineStore();
  store.hydrateDesk(hostile);
  const saved = store.serializeDesk();
  assert.deepEqual([Object.keys(saved.byBoard), saved.activeByBoard, targets(saved.byBoard.b1[0])], [['b1'], {}, ['card-1']]);
  assert.notEqual(saved.byBoard.b1[0].id, '__proto__');
  assert.deepEqual(Object.keys(saved.byBoard.b1[0]).sort(), ['author', 'createdAt', 'id', 'steps', 'title', 'updatedAt']);
  assert.equal({}.bad, undefined);
});

test('a board is saved with its own ids and opened again under new ones: cards and frames both', () => {
  assert.deepEqual(['eframe:budget', 'eframe:budget-egd-board-3', 'eframe:budget-egd-board-3-egd-board-12', 'eframe:egd-board-3-x', undefined].map(canonicalizeFrameIdForBoard),
    ['eframe:budget', 'eframe:budget', 'eframe:budget', 'eframe:egd-board-3-x', '']);

  const live = [{
    ...story('s1', []), author: 'human', createdAt: 5, updatedAt: 6,
    steps: [
      { targetId: 'egd-board-3-member-0', targetKind: 'card', zoom: 'micro', caption: '견적' },
      { targetId: 'eframe:budget-egd-board-3', targetKind: 'frame', zoom: 'meso', caption: '예산' },
      { targetId: 'egd-board-3-member-1' },
      { targetId: 'eframe:plan-egd-board-3' },
      { targetId: 'card-outside', targetKind: 'card' },
      { targetId: 'eframe:elsewhere', targetKind: 'frame' },
    ],
  }, story('s2', ['card-outside'])];
  const kept = clone(live);
  const saved = serializeBoardStorylines(live, {
    memberViewToSource: new Map([['egd-board-3-member-0', 'src-0'], ['egd-board-3-member-1', 'src-1'], ['egd-board-3-member-2', 'src-2']]),
    // A saved frame still carries the suffix of the opening it was in.
    frameLiveToBase: new Map([['eframe:budget-egd-board-3', 'eframe:budget'], ['eframe:plan-egd-board-3', 'eframe:plan-egd-board-3']]),
    allowedSourceIds: new Set(['src-0', 'src-1']),
    allowedBaseFrameIds: ['eframe:budget', 'eframe:plan-egd-board-3'],
  });
  assert.deepEqual(live, kept);
  assert.equal(saved.length, 1, 'a storyline with nothing on this board is not saved with it');
  assert.deepEqual(saved[0].steps.map(step => [step.index, step.targetId, step.targetKind, step.zoom, step.caption]), [
    [0, 'src-0', 'card', 'micro', '견적'], [1, 'eframe:budget', 'frame', 'meso', '예산'], [2, 'src-1', 'card', 'micro', ''], [3, 'eframe:plan', 'frame', 'micro', ''],
  ]);
  assert.deepEqual([saved[0].id, saved[0].author, saved[0].createdAt, saved[0].updatedAt], ['s1', 'human', 5, 6]);

  const local = sanitizeBoardStorylinesForLocalSnapshot(storeSafeCopy(saved), { allowedCardIds: new Set(['src-0', 'src-1']), allowedBaseFrameIds: ['eframe:budget-egd-board-3', 'eframe:plan'] });
  assert.deepEqual(local, saved, 'the local save keeps it whole, whichever way the frame of the board is written');
  assert.deepEqual(sanitizeBoardStorylinesForLocalSnapshot(saved, { allowedCardIds: ['src-1'] }).map(targets), [['src-1']], 'only what the board holds');

  const opened = restoreBoardStorylines(local, {
    sourceToView: { 'src-0': 'egd-board-9-member-0', 'src-1': 'egd-board-9-member-1' }, projectionId: 'egd-board-9',
    liveFrameIds: new Set(['eframe:budget-egd-board-9', 'eframe:plan', 'eframe:budget-egd-board-3']),
  });
  assert.deepEqual(targets(opened[0]), ['egd-board-9-member-0', 'eframe:budget-egd-board-9', 'egd-board-9-member-1', 'eframe:plan']);
  assert.deepEqual(restoreBoardStorylines(local, { sourceToView: new Map(), projectionId: 'egd-board-9', liveFrameIds: [] }), []);
  const framed = [{ id: 's', steps: [{ targetId: 'eframe:a', targetKind: 'frame' }] }];
  for (const projectionId of [undefined, null, '', ' ', 3]) {
    assert.deepEqual(restoreBoardStorylines(framed, { projectionId, liveFrameIds: [`eframe:a-${projectionId}`] }), [], 'no opening, no name made of it');
    assert.deepEqual(targets(restoreBoardStorylines(framed, { projectionId, liveFrameIds: ['eframe:a'] })[0]), ['eframe:a']);
  }

  const roundTrip = serializeBoardStorylines(opened, {
    memberViewToSource: vm.runInNewContext("new Map([['egd-board-9-member-0', 'src-0'], ['egd-board-9-member-1', 'src-1']])"),
    frameLiveToBase: { 'eframe:budget-egd-board-9': 'eframe:budget-egd-board-9', 'eframe:plan': 'eframe:plan' },
  });
  assert.deepEqual(roundTrip, saved, 'saving a board that was only opened changes nothing');
});

test('a board that is opened puts its storylines in place without marking them as changed', () => {
  const store = createBoardStorylineStore();
  const saved = [story('a', ['c1'], { author: 'human', createdAt: 1, updatedAt: 9 }), story('b', ['c2'], { author: 'agent', createdAt: 2, updatedAt: 3 })];
  assert.equal(store.loadBoard('b1', saved), 2);
  assert.deepEqual(store.list('b1').map(each => [each.id, each.author, each.createdAt, each.updatedAt]), [['a', 'human', 1, 9], ['b', 'agent', 2, 3]]);
  assert.equal(store.getActive('b1').id, 'a', 'the one worked on last');
  store.setActive('b1', 'b');
  store.loadBoard('b1', saved);
  assert.equal(store.getActive('b1').id, 'b', 'opening again keeps the one that was active');
  assert.deepEqual([store.loadBoard('b1', undefined), store.list('b1'), store.loadBoard('__proto__', saved)], [0, [], 0]);
});

test('saved storylines are cut to eight of twelve steps and cleaned again', () => {
  const many = Array.from({ length: 11 }, (_, i) => ({ id: i < 2 ? 'same' : `s${i}`, title: `토큰 ${secret}`, author: 'robot', steps: Array.from({ length: 20 }, () => ({ targetId: 'c', caption: '가\u0007나' })) }));
  const safe = sanitizeBoardStorylinesForLocalSnapshot(many, { allowedCardIds: ['c'] });
  assert.deepEqual([safe.length, safe.every(each => each.steps.length === 12), new Set(safe.map(each => each.id)).size], [8, true, 8]);
  assert.deepEqual([safe[0].title, safe[0].author, safe[0].steps[0].caption, safe[0].steps[0].targetKind], ['토큰 [REDACTED]', 'human', '가 나', 'card']);
});

test('a step whose card or frame is gone is marked, not thrown away', () => {
  const store = createBoardStorylineStore();
  store.upsert('b1', { id: 's', steps: [{ targetId: 'c1' }, { targetId: 'gone', targetKind: 'card' }, { targetId: 'f1', targetKind: 'frame' }, { targetId: 'c1', targetKind: 'frame' }, { targetId: 'f1' }] });
  store.upsert('b1', story('t', ['gone']));
  const before = store.serializeDesk();
  const seen = store.pruneMissingTargets('b1', { cardIds: new Set(['c1']), frameIds: ['f1'] });
  assert.deepEqual(seen.map(each => [each.id, each.playable, each.missingCount, each.steps.map(step => step.missing)]), [['s', true, 2, [false, true, false, true, false]], ['t', false, 1, [true]]]);
  assert.deepEqual(store.serializeDesk(), before);
  assert.deepEqual(store.pruneMissingTargets('none', {}), []);
});

test('a word about a step becomes a line for the chat that says which step it is about', () => {
  const storyline = finalizeStorylineDraft(createStorylineDraft({ title: '정산 검토', steps: [{ targetId: 'c1' }, { targetId: 'c2', caption: '세부 확인' }], now: NOW })).storyline;
  const ask = more => buildStorylineStepFeedbackDraft({ storyline, step: storyline.steps[1], stepIndex: 1, targetTitle: '10월 견적', feedbackText: '금액이 달라요', ...more });
  const line = '[스토리라인: 정산 검토 · 2/2단계 · 10월 견적 (세부 확인)] 금액이 달라요';
  const first = ask();
  assert.deepEqual([first.ok, first.text, first.mergedDraft, first.duplicated], [true, line, line, false]);
  assert.deepEqual(first.quoteContext, { storylineId: storyline.id, storylineTitle: '정산 검토', stepIndex: 1, stepNumber: 2, totalSteps: 2, targetId: 'c2', targetKind: 'card', targetTitle: '10월 견적', targetPrivate: false });
  assert.equal(ask({ step: storyline.steps[0], stepIndex: 0 }).text, '[스토리라인: 정산 검토 · 1/2단계 · 10월 견적] 금액이 달라요');
  assert.equal(ask({ step: undefined }).text, line, 'the step is found by its number');

  assert.equal(ask({ existingDraft: '먼저 쓴 글\n' }).mergedDraft, `먼저 쓴 글\n\n${line}`);
  for (const existingDraft of [line, `먼저 쓴 글\n\n${line}`, `${line}\n`, `${line}\r\n\r\n뒤에 쓴 글`]) assert.deepEqual([ask({ existingDraft }).mergedDraft, ask({ existingDraft }).duplicated], [existingDraft, true]);
  for (const existingDraft of [null, undefined, '  \n', 7]) assert.equal(ask({ existingDraft }).mergedDraft, line);

  for (const feedbackText of ['', '  \n', '\u0000\u202e', null, undefined, 3]) {
    assert.deepEqual(ask({ feedbackText }), { ok: false, reason: 'empty-feedback', error: '남길 의견을 입력해 주세요.' });
  }
  assert.equal(ask({ feedbackText: `키는 ${secret} 입니다` }).text.endsWith('] 키는 [REDACTED] 입니다'), true);
  assert.equal(ask({ feedbackText: '가'.repeat(900) }).text.split('] ')[1].length, STORYLINE_MAX_FEEDBACK_LEN);
  for (const more of [{ stepIndex: 9, step: undefined }, { stepIndex: -1 }, { storyline: null }, { storyline: {} }]) assert.equal(ask(more).reason, 'invalid-step');
  assert.equal(buildStorylineStepFeedbackDraft().ok, false);
});

test('the title of a private card, its address and local paths never reach the chat line', () => {
  const at = (caption, more) => buildStorylineStepFeedbackDraft({
    storyline: { id: 's', title: '검토', steps: [{ targetId: 'c1', caption }] }, stepIndex: 0, feedbackText: '확인해 주세요', ...more,
  });
  for (const targetPrivate of [true, 'opaque', 'private', 'sensitive']) {
    const hidden = at('급여 대장 https://pay.example.com/a?b=1 보기', { targetTitle: '급여 대장', targetPrivate });
    assert.doesNotMatch(JSON.stringify(hidden), /급여|example\.com|https?:/);
    assert.deepEqual([hidden.quoteContext.targetTitle, hidden.quoteContext.targetPrivate], ['비공개 카드', true]);
    assert.match(hidden.text, /^\[스토리라인: 검토 · 1\/1단계 · 비공개 카드.*\] 확인해 주세요$/);
  }
  assert.equal(at('먼저 볼 곳', { targetTitle: '급여 대장', targetPrivate: true }).text, '[스토리라인: 검토 · 1/1단계 · 비공개 카드 (먼저 볼 곳)] 확인해 주세요');
  assert.equal(at('주소는 https://pay.example.com/a', { targetPrivate: true }).text, '[스토리라인: 검토 · 1/1단계 · 비공개 카드 (주소는)] 확인해 주세요');
  assert.equal(at('주소는 www.pay.example.com/a', { targetPrivate: true }).text, '[스토리라인: 검토 · 1/1단계 · 비공개 카드 (주소는)] 확인해 주세요');
  const longTitle = `급여 대장 ${'가나다라마바사 '.repeat(11)}끝`;
  assert.doesNotMatch(JSON.stringify(at(`${longTitle} 보기`, { targetTitle: longTitle, targetPrivate: true })), /급여|가나다/, 'a title too long to show is still known');
  const named = buildStorylineStepFeedbackDraft({
    storyline: { id: 's', title: '급여 대장 검토', steps: [{ targetId: 'c1' }] }, stepIndex: 0, targetTitle: '급여 대장', targetPrivate: true, feedbackText: '확인',
  });
  assert.doesNotMatch(JSON.stringify(named), /급여/, 'nor through the name of the storyline');

  assert.equal(at('', { targetTitle: homePath }).text, '[스토리라인: 검토 · 1/1단계 · 견적.xlsx] 확인해 주세요', 'a file is called by its name');
  assert.equal(at(`${homePath} 확인 ${uuid}`, { targetTitle: ['C:', 'work', '계약.docx'].join('\\') }).text, '[스토리라인: 검토 · 1/1단계 · 계약.docx (견적.xlsx 확인)] 확인해 주세요');
  assert.equal(at('3~5일 걸림 A/B안', { targetTitle: 'C: 드라이브' }).text, '[스토리라인: 검토 · 1/1단계 · C: 드라이브 (3~5일 걸림 A/B안)] 확인해 주세요', 'ordinary words stay');
  assert.deepEqual([at('', {}).quoteContext.targetTitle, at('', { targetKind: 'frame' }).quoteContext.targetTitle], ['제목 없는 카드', '제목 없는 묶음']);
});

test('a private card is not named by the storyline or the caption, however it is written there', () => {
  const lines = (words, targetTitle = '') => [{ title: words }, { title: '검토', caption: words }].map(({ title, caption }) => buildStorylineStepFeedbackDraft({
    storyline: { id: 's', title, steps: [{ targetId: 'c1', caption }] }, stepIndex: 0, targetTitle, targetPrivate: 'private', feedbackText: '확인',
  }));
  const line = (title, caption = '') => `[스토리라인: ${title} · 1/1단계 · 비공개 카드${caption && ` (${caption})`}] 확인`;
  const inTitle = title => [line(title), title], inCaption = caption => [line('검토', caption), '검토'];
  const told = (...args) => lines(...args).map(each => [each.text, each.quoteContext.storylineTitle]);

  for (const address of ['https://pay.example.com/payroll?a=1', 'HTTPS://PAY.EXAMPLE.COM', 'www.pay.example.com/secret', 'pay.example.com/secret', 'file:///srv/secret.pdf', `file://${homePath}`, homePath, ['C:', 'Users', 'someone', '견적.xlsx'].join('\\')]) {
    assert.deepEqual(told(`${address} 급여 검토`), [inTitle('급여 검토'), inCaption('급여 검토')], address);
    assert.deepEqual(told(address), [inTitle('책상 흐름 보기'), inCaption('')], `${address} alone`);
  }
  for (const [written, targetTitle] of [
    ['check payroll portal', 'Payroll Portal'], ['PAYROLL PORTAL', 'payroll portal'], ['급여대장 보기', '급여 대장'], ['급여 대장 보기', '급여 대장'.normalize('NFD')],
    ['급여 https://pay.example.com 대장', '급여 대장'], [`${'가'.repeat(23)}\u{1F600} 보기`, `${'가'.repeat(23)}\u{1F600}나`],
  ]) assert.deepEqual(told(written, targetTitle), [inTitle('책상 흐름 보기'), inCaption('')], written);
  assert.deepEqual(told('3~5일 걸림 1.5배 A/B안', '급여 대장'), [inTitle('3~5일 걸림 1.5배 A/B안'), inCaption('3~5일 걸림 1.5배 A/B안')], 'ordinary words stay');

  const open = buildStorylineStepFeedbackDraft({
    storyline: { id: 's', title: 'payroll portal https://pay.example.com', steps: [{ targetId: 'c1' }] }, stepIndex: 0, targetTitle: 'Payroll Portal', feedbackText: '확인',
  });
  assert.equal(open.text, '[스토리라인: payroll portal https://pay.example.com · 1/1단계 · Payroll Portal] 확인', 'a card that is not private is told as it is');
});

// ---- the player ----

function stage(more = {}) {
  const dom = createStrictMockDom();
  const listeners = { true: [], false: [] };
  const win = {
    addEventListener: (type, fn, options) => listeners[Boolean(options?.capture ?? options)].push({ type, fn }),
    removeEventListener: (type, fn, options) => {
      const list = listeners[Boolean(options?.capture ?? options)], at = list.findIndex(each => each.type === type && each.fn === fn);
      if (at >= 0) list.splice(at, 1);
    },
  };
  const states = [];
  const controller = createStorylineController({
    document: dom.doc, window: win, mountHost: dom.documentElement, reducedMotion: true,
    resolveTarget: id => ({ kind: 'card', id, rect: { x: 0, y: 0, width: 300, height: 200 } }),
    onStateChange: state => states.push(state.reason), ...more,
  });
  controller.register({ id: 's1', title: '정산', steps: [{ targetId: 'c1', caption: '첫째' }, { targetId: 'c2', caption: '둘째' }] });
  const hud = dom.documentElement.querySelector('#egd-storyline-hud');
  const get = name => hud.querySelector(`[data-testid="storyline-${name}"]`);
  // As the browser does it: the window on the way down, the node and its parents, the window on the way up.
  const send = (node, type, init = {}) => {
    let stopped = false;
    const ev = { type, target: node, bubbles: true, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, stopPropagation() { stopped = true; ev._stopped = true; }, ...init };
    for (const each of [...listeners.true]) if (each.type === type) each.fn(ev);
    if (!stopped) node.dispatchEvent(ev);
    if (!stopped) for (const each of [...listeners.false]) if (each.type === type) each.fn(ev);
    return ev;
  };
  return { ...dom, controller, states, hud, get, send, key: (node, key, init) => send(node, 'keydown', { key, ...init }) };
}

const outline = node => [node.localName, node.id, node.className, node.type, node.getAttribute('data-testid'), node.getAttribute('aria-expanded'), node.hidden,
  node.children.length ? node.children.map(outline) : node.textContent];

test('switched off, the player is what it was', () => {
  const plain = [], callback = () => ({ ok: true });
  const button = (label, testid, primary) => ['button', '', `egd-storyline-hud-btn${primary ? ' egd-storyline-hud-btn-primary' : ''}`, 'button', testid, null, false, label];
  const words = (badge, caption) => [['span', '', 'egd-storyline-hud-badge', '', null, null, false, badge], ['span', '', 'egd-storyline-hud-caption', '', 'storyline-hud-caption', null, false, caption]];
  const hud = children => ['div', 'egd-storyline-hud', 'egd-storyline-hud', '', 'storyline-hud', null, false, children];
  for (const more of [{}, { stepFeedbackEnabled: false, onStepFeedback: callback }, { stepFeedbackEnabled: true }, { stepFeedbackEnabled: 'true', onStepFeedback: callback }, { stepFeedbackEnabled: () => false, onStepFeedback: callback }, { stepFeedbackEnabled: true, onStepFeedback: 'no' }]) {
    const at = stage(more), seen = [outline(at.hud)];
    at.controller.start(0); seen.push(outline(at.hud));
    at.controller.next(); seen.push(outline(at.hud));
    plain.push(seen);
  }
  assert.deepEqual(plain[0], [
    hud([...words('2단계', '정산'), button('흐름 따라가기 \u25b6', 'storyline-play', true), button('닫기', 'storyline-dismiss')]),
    hud([...words('1 / 2', '첫째'), button('다음', 'storyline-next', true), button('잠시 멈춤', 'storyline-stop'), button('닫기', 'storyline-dismiss')]),
    hud([...words('2 / 2', '둘째'), button('이전', 'storyline-prev'), button('완료', 'storyline-finish', true), button('잠시 멈춤', 'storyline-stop'), button('닫기', 'storyline-dismiss')]),
  ]);
  for (const seen of plain) assert.deepEqual(seen, plain[0]);
});

test('switched on, a step that is shown can be written about in the player', () => {
  const asked = [];
  const at = stage({ stepFeedbackEnabled: true, onStepFeedback: ask => { asked.push(ask); return { ok: true, message: '채팅에 넣었어요.' }; } });
  assert.equal(at.get('feedback-toggle'), null, 'only while a step is shown');
  at.controller.start(0);
  const toggle = at.get('feedback-toggle');
  assert.deepEqual([toggle.textContent, toggle.getAttribute('aria-expanded'), at.get('feedback-panel')], ['의견 남기기', 'false', null]);
  toggle.click();
  const input = at.get('feedback-input');
  assert.deepEqual([toggle.getAttribute('aria-expanded'), at.doc.activeElement === input, at.get('feedback-panel').className], ['true', true, 'egd-storyline-hud-feedback']);
  assert.deepEqual([input.type, input.getAttribute('maxlength'), input.getAttribute('aria-label'), input.getAttribute('placeholder')], ['text', '400', '현재 단계 의견', '이 단계에 대해 Agent에게 남길 의견...']);
  const status = at.get('feedback-status');
  assert.deepEqual([status.getAttribute('role'), status.getAttribute('aria-live'), at.get('feedback-submit').textContent, at.get('feedback-cancel').textContent], ['status', 'polite', '채팅에 넣기', '취소']);

  at.send(input, 'pointerdown');
  at.send(input, 'wheel');
  assert.equal(at.controller.isPlaying(), true, 'a press or a scroll inside the player does not stop it');
  at.get('feedback-submit').click();
  assert.deepEqual([asked.length, status.textContent], [0, '남길 의견을 입력해 주세요.']);
  input.value = `  금액이 달라요 ${secret} `;
  at.get('feedback-submit').click();
  assert.deepEqual([asked.length, asked[0].feedbackText, asked[0].stepIndex, asked[0].step.targetId, asked[0].storyline.id], [1, '금액이 달라요 [REDACTED]', 0, 'c1', 's1']);
  assert.deepEqual([status.textContent, input.value, at.controller.isPlaying()], ['채팅에 넣었어요.', '', true]);

  input.value = '또';
  toggle.click();
  assert.deepEqual([at.get('feedback-panel'), toggle.getAttribute('aria-expanded')], [null, 'false']);
  toggle.click();
  assert.equal(at.get('feedback-input').value, '', 'a closed line starts over');
  at.get('feedback-cancel').click();
  assert.deepEqual([at.get('feedback-panel'), at.doc.activeElement === toggle, asked.length], [null, true, 1]);
  assert.equal(at.getSinkViolations(), 0);
});

test('new input during submission survives the earlier result, and composition blocks the submit button', async () => {
  let resolve, calls = 0;
  const at = stage({ stepFeedbackEnabled: true, onStepFeedback: () => {
    calls += 1;
    return new Promise(done => { resolve = done; });
  } });
  at.controller.start(0);
  at.get('feedback-toggle').click();
  const input = at.get('feedback-input');
  input.value = '처음';
  at.send(input, 'compositionstart');
  at.get('feedback-submit').click();
  assert.equal(calls, 0);
  at.send(input, 'compositionend');
  at.get('feedback-submit').click();
  input.value = '뒤에 쓴 말';
  at.send(input, 'input');
  resolve({ ok: true, viewChat: () => assert.fail('an earlier insertion') });
  await new Promise(setImmediate);
  assert.deepEqual([calls, input.value, at.get('feedback-status').textContent, !!at.get('feedback-view-chat')], [1, '뒤에 쓴 말', '', false]);
  at.controller.next();
  at.controller.prev();
  assert.equal(at.get('feedback-input').value, '뒤에 쓴 말');
  at.controller.setStepFeedbackEnabled(false);
  at.controller.setStepFeedbackEnabled(true);
  at.get('feedback-toggle').click();
  assert.equal(at.get('feedback-input').value, '');
});

test('Escape in the line closes only the line, and Enter of the Korean input method does not send', t => {
  const asked = [];
  const at = stage({ stepFeedbackEnabled: () => true, onStepFeedback: ask => { asked.push(ask.feedbackText); return { ok: true }; } });
  let clock = 1000;
  t.mock.method(Date, 'now', () => clock);
  at.controller.start(0);
  at.get('feedback-toggle').click();
  let input = at.get('feedback-input');
  input.value = '금액';
  at.send(input, 'compositionstart');
  for (const init of [{}, { isComposing: true }, { keyCode: 229 }]) at.key(input, 'Enter', init);
  at.key(input, 'Escape');
  assert.equal(at.get('feedback-input'), input, 'Escape while a letter is being put together belongs to the input method');
  at.send(input, 'compositionend');
  clock += 30; at.key(input, 'Enter');
  assert.deepEqual(asked, [], 'the Enter that ended the letter');
  for (const init of [{ isComposing: true }, { keyCode: 229 }, { which: 229 }]) { clock += 100; at.key(input, 'Enter', init); }
  at.key(input, 'Process');
  assert.deepEqual(asked, []);
  at.key(input, 'Enter');
  assert.deepEqual(asked, ['금액']);
  assert.equal(at.get('feedback-status').textContent.length > 0, true);
  at.send(input, 'compositionstart'); at.send(input, 'compositionend');
  input.value = '하나 더';
  at.send(input, 'keyup', { key: 'Enter' });
  at.key(input, 'Enter');
  assert.deepEqual(asked, ['금액', '하나 더'], 'a new press right after the letter counts');

  for (const from of ['feedback-input', 'feedback-submit', 'feedback-cancel']) {
    const pressed = at.key(at.get(from), 'Escape');
    assert.deepEqual([pressed.defaultPrevented, at.get('feedback-panel'), at.controller.isPlaying(), at.hud.hidden, at.doc.activeElement === at.get('feedback-toggle')], [true, null, true, false, true], from);
    at.get('feedback-toggle').click();
  }
  at.get('feedback-cancel').click();
  at.doc.activeElement = null;
  at.key(at.documentElement, 'Escape');
  assert.equal(at.controller.isPlaying(), false, 'outside the line Escape stops the player as before');
});

test('a scroll or a key that comes from no node does not break the player', () => {
  for (const contains of [node => { if (!node?.localName) throw new TypeError('not a Node'); return false; }, undefined]) {
    for (const [type, init] of [['wheel', {}], ['keydown', { key: 'Escape' }]]) {
      const at = stage({ stepFeedbackEnabled: true, onStepFeedback: () => ({ ok: true }) });
      at.controller.start(0);
      at.get('feedback-toggle').click();
      at.get('feedback-panel').contains = contains;
      at.doc.activeElement = null;
      at.send({ dispatchEvent() {} }, type, init); // the window itself
      assert.equal(at.controller.isPlaying(), false, `${type} outside the line stops the player as before`);
    }
  }
});

test('an answer that comes late or fails is told only on the step it was asked on', async () => {
  const waiting = [];
  const at = stage({ stepFeedbackEnabled: true, onStepFeedback: () => new Promise((resolve, reject) => waiting.push({ resolve, reject })) });
  at.controller.start(0);
  at.get('feedback-toggle').click();
  at.get('feedback-input').value = '하나';
  at.get('feedback-submit').click();
  at.get('feedback-submit').click();
  assert.deepEqual([waiting.length, at.get('feedback-submit').disabled], [1, true], 'pressed twice, asked once');
  waiting[0].resolve({ ok: false, message: '대화 창을 먼저 열어 주세요.' });
  await new Promise(setImmediate);
  assert.deepEqual([at.get('feedback-status').textContent, at.get('feedback-input').value, at.get('feedback-submit').disabled], ['대화 창을 먼저 열어 주세요.', '하나', false], 'the words stay');
  at.get('feedback-submit').click();
  waiting[1].reject(new Error('no'));
  await new Promise(setImmediate);
  assert.deepEqual([at.get('feedback-input').value, /다시/.test(at.get('feedback-status').textContent)], ['하나', true]);

  at.get('feedback-submit').click();
  at.controller.next();
  assert.deepEqual([at.get('feedback-panel'), at.get('feedback-toggle').getAttribute('aria-expanded')], [null, 'false'], 'the next step starts without a line');
  at.get('feedback-toggle').click();
  at.get('feedback-input').value = '둘';
  waiting[2].resolve({ ok: true, message: '늦은 답' });
  await new Promise(setImmediate);
  assert.deepEqual([at.get('feedback-input').value, at.get('feedback-status').textContent], ['둘', '']);

  const thrown = stage({ stepFeedbackEnabled: true, onStepFeedback: () => { throw new Error('no'); } });
  thrown.controller.start(0);
  thrown.get('feedback-toggle').click();
  thrown.get('feedback-input').value = '하나';
  assert.doesNotThrow(() => thrown.get('feedback-submit').click());
  assert.equal(thrown.get('feedback-input').value, '하나');
});

test('the switch can come later, and stopping or closing takes the line away', () => {
  const at = stage({ onStepFeedback: () => ({ ok: true }) });
  at.controller.start(0);
  const before = at.states.length;
  at.controller.setStepFeedbackEnabled(true);
  assert.deepEqual([at.get('feedback-toggle') !== null, at.states.length, at.controller.getStepIndex()], [true, before, 0], 'only the player is drawn again');
  at.get('feedback-toggle').click();
  at.get('feedback-input').value = '쓰는 중';
  at.controller.setStepFeedbackEnabled(true);
  assert.equal(at.get('feedback-input').value, '쓰는 중', 'the same answer again does not take the words');
  at.controller.stop({ reason: 'human-wheel' });
  assert.deepEqual([at.get('feedback-toggle'), at.get('feedback-panel')], [null, null]);
  at.controller.start(1);
  at.get('feedback-toggle').click();
  at.controller.setStepFeedbackEnabled(false);
  assert.deepEqual([at.get('feedback-toggle'), at.get('feedback-panel'), at.controller.isPlaying()], [null, null, true]);
  at.controller.setStepFeedbackEnabled(true);
  at.get('feedback-toggle').click();
  at.controller.dismiss();
  assert.deepEqual([at.hud.hidden, at.get('feedback-panel')], [true, null]);
  assert.doesNotThrow(() => at.controller.setStepFeedbackEnabled(false));
  at.controller.dispose();
  assert.doesNotThrow(() => at.controller.setStepFeedbackEnabled(true));
});

test('the modules reach for nothing of the browser and write no markup', () => {
  for (const name of ['EGDeskStorylineAuthor.sys.mjs', 'EGDeskSpatialTour.sys.mjs']) {
    const code = readFileSync(new URL(`../overlay/resources/${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const word of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document', 'window', 'fetch', 'setTimeout', 'structuredClone', 'ChromeUtils', 'Services']) {
      // The player is handed its document and window by name.
      assert.doesNotMatch(code.replace('document: doc,', '').replace('window: win,', ''), new RegExp(`(?<![.\\w-])${word}\\b`), `${name}: ${word}`);
    }
  }
});
