// Unit tests for EGDeskAgentTalkStream.sys.mjs (flag EGDESK_AGENT_PROJECTS, design 4.1 & 3.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Stream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 11, 25, 11, 0, 0).getTime();

const msg = (id, role, content, createdAt, more = {}) => ({
  id, role, content, createdAt, status: 'complete', ...more,
});

const room = (id, agentProfileId, messages = [], more = {}) => ({
  id,
  type: 'dm',
  title: more.title || id,
  profileEnabled: !!agentProfileId,
  agentProfileId,
  createdAt: messages[0]?.createdAt ?? NOW - 10000,
  updatedAt: messages.at(-1)?.createdAt ?? NOW - 10000,
  unreadCount: 0,
  pinned: false,
  messages,
  ...more,
});

test('chronological stream merges ordinary Agent rooms with room boundary dividers without mutating rooms', () => {
  const rOld = room('r-old', 'p-jian', [
    msg('m1', 'user', '11월 견적 정리해 줘', NOW - 30 * DAY),
    msg('m2', 'assistant', '11월 견적 정리했어요.', NOW - 30 * DAY + 5000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 30 * DAY - 1000 } });

  const rNew = room('r-new', 'p-jian', [
    msg('m3', 'user', '바다산업 배선 설치비는?', NOW - 10000),
    msg('m4', 'assistant', '52만 원이에요.', NOW - 5000),
  ], { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 20000 } });

  const rOtherAgent = room('r-doyun', 'p-doyun', [
    msg('m9', 'user', '현장 일정', NOW - 3000),
  ]);
  const rGroup = room('r-group', 'p-jian', [
    msg('m10', 'user', '보드 대화', NOW - 2000),
  ], { type: 'group' });

  const snapshotBefore = JSON.stringify([rOld, rNew]);
  const out = Stream.composeAgentStream({
    threads: [rNew, rOtherAgent, rGroup, rOld],
    agentId: 'p-jian',
    activeThreadId: 'r-new',
    entrustedCount: 2,
    loadedRoomIds: new Set(['r-old', 'r-new']),
    now: NOW,
  });

  assert.equal(JSON.stringify([rOld, rNew]), snapshotBefore, 'original rooms and messages are never mutated');
  assert.deepEqual(out.loadedRoomIds, ['r-old', 'r-new']);
  assert.deepEqual(out.unloadedOlderRooms, []);
  assert.deepEqual(out.entries.map(e => e.kind), ['turn', 'room-boundary', 'turn']);

  const boundary = out.entries[1];
  assert.equal(boundary.fromThreadId, 'r-old');
  assert.equal(boundary.toThreadId, 'r-new');
  assert.equal(boundary.text, '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
  assert.match(boundary.dateLabel, /^오늘/);

  // Reply project tags: first reply tagged sky, second differs -> tagged sea.
  assert.equal(out.entries[0].messages[1].showProjectTag, true);
  assert.equal(out.entries[0].messages[1].replyProject.title, '하늘테크 제어반');
  assert.equal(out.entries[2].messages[1].showProjectTag, true);
  assert.equal(out.entries[2].messages[1].replyProject.title, '바다산업 배선');
});

test('concurrent exchanges across two rooms keep every late answer directly under its asking user message', () => {
  // Room A asked at t=100, answered LATE at t=150.
  const rSky = room('r-sky', 'p-jian', [
    msg('uA', 'user', '하늘테크 납기 알려 줘', NOW - 50000, { runId: 'run-a' }),
    msg('aA', 'assistant', '하늘테크는 1월 8일이에요.', NOW - 5000, { runId: 'run-a' }),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 60000 } });

  // Room B asked at t=110, answered EARLY at t=120.
  const rSea = room('r-sea', 'p-jian', [
    msg('uB', 'user', '바다산업 단가 알려 줘', NOW - 40000, { runId: 'run-b' }),
    msg('aB', 'assistant', '바다산업은 1,150만 원이에요.', NOW - 30000, { runId: 'run-b' }),
  ], { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 60000 } });

  const out = Stream.composeAgentStream({
    threads: [rSky, rSea],
    agentId: 'p-jian',
    activeThreadId: 'r-sky',
    entrustedCount: 2,
    now: NOW,
  });

  // Both rooms overlap in time so BOTH load automatically without hiding Room B.
  assert.deepEqual(out.loadedRoomIds, ['r-sea', 'r-sky']);
  const ids = out.entries
    .filter(e => e.kind === 'turn')
    .flatMap(e => e.messages.map(m => m.message.id));
  assert.deepEqual(ids, ['uA', 'aA', 'uB', 'aB'], 'late answer aA stays attached under uA, not after aB');
});

test('forked and stateless rooms stay out of the stream and stand at the bottom of 지난 대화', () => {
  const r1 = room('r1', 'p-jian', [msg('m1', 'user', '옛날 일', NOW - 5 * DAY)]);
  const r2 = room('r2', 'p-jian', [msg('m2', 'user', '어제 일', NOW - 1 * DAY)]);
  const rNow = room('r-now', 'p-jian', [msg('m3', 'user', '오늘 일', NOW - 1000)]);
  const rFork = room('r-fork', 'p-jian', [msg('mf', 'user', '분기한 일', NOW - 2000)], {
    forkedFrom: { conversationId: 'conv-1', clientThreadId: 'r1' },
  });
  const rStateless = room('r-one', 'p-jian', [msg('ms', 'user', '기록 없는 일', NOW - 500)], {
    stateless: true,
  });
  const rStartStateless = room('r-one2', 'p-jian', [msg('ms2', 'user', '기록 없이 시작', NOW - 300)], {
    startStateless: true,
  });

  const all = [r1, r2, rNow, rFork, rStateless, rStartStateless];
  const rooms = Stream.streamRoomsForAgent(all, 'p-jian', { activeThreadId: 'r-now' });
  assert.deepEqual(rooms.map(r => r.id), ['r1', 'r2', 'r-now'], 'forked and stateless rooms never enter the stream');

  // With splitSeparated=true (EGDESK_AGENT_PROJECTS on): ordinary rooms first (newest->oldest), separated at bottom (newest->oldest).
  const pastSplit = Stream.pastTalksForAgent(rNow, all, { splitSeparated: true });
  assert.deepEqual(
    pastSplit.map(row => [row.thread.id, row.separatedKind]),
    [
      ['r2', null],
      ['r1', null],
      ['r-one2', 'stateless'],
      ['r-one', 'stateless'],
      ['r-fork', 'forked'],
    ],
  );

  // With splitSeparated=false (Step 1 parity): pure chronological newest->oldest.
  const pastLegacy = Stream.pastTalksForAgent(rNow, all, { splitSeparated: false });
  assert.deepEqual(pastLegacy.map(row => row.thread.id), ['r-one2', 'r-one', 'r-fork', 'r2', 'r1']);
});

test('reply project tag: only when 2+ entrusted, only on change, never on old rooms or pre-setAt answers', () => {
  const rLegacy = room('r-legacy', 'p-jian', [
    msg('u0', 'user', '옛날 질문', NOW - 10 * DAY),
    msg('a0', 'assistant', '옛날 답', NOW - 10 * DAY + 1000),
  ]); // NO room.project

  const rReused = room('r-reused', 'p-jian', [
    msg('u1', 'user', '맡기기 전 질문', NOW - 5 * DAY),
    msg('a1', 'assistant', '맡기기 전 답', NOW - 5 * DAY + 1000),
    msg('u2', 'user', '맡긴 뒤 첫 질문', NOW - 2 * DAY),
    msg('a2', 'assistant', '맡긴 뒤 첫 답', NOW - 2 * DAY + 1000),
    msg('u3', 'user', '맡긴 뒤 둘째 질문', NOW - 2 * DAY + 5000),
    msg('a3', 'assistant', '맡긴 뒤 둘째 답', NOW - 2 * DAY + 6000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 3 * DAY } });

  const rNone = room('r-none', 'p-jian', [
    msg('u4', 'user', '오늘 뭐부터 할까?', NOW - 1 * DAY),
    msg('a4', 'assistant', '일정부터 보시죠.', NOW - 1 * DAY + 1000),
  ]); // 프로젝트 없이

  const rSkyAgain = room('r-sky2', 'p-jian', [
    msg('u5', 'user', '하늘테크 다시 확인', NOW - 10000),
    msg('a5', 'assistant', '다시 확인했어요.', NOW - 5000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 20000 } });

  const threads = [rLegacy, rReused, rNone, rSkyAgain];
  const allIds = new Set(threads.map(r => r.id));

  // 1 entrusted project -> NEVER show reply project tags.
  const oneProj = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r-sky2', entrustedCount: 1, loadedRoomIds: allIds, now: NOW,
  });
  const tagsOne = oneProj.entries
    .filter(e => e.kind === 'turn')
    .flatMap(e => e.messages.filter(m => m.message.role === 'assistant').map(m => [m.message.id, m.showProjectTag]));
  assert.deepEqual(tagsOne, [['a0', false], ['a1', false], ['a2', false], ['a3', false], ['a4', false], ['a5', false]]);

  // 2 entrusted projects -> tags only post-setAt replies, only when differing from previous answer.
  const twoProj = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r-sky2', entrustedCount: 2, loadedRoomIds: allIds, now: NOW,
  });
  const tagsTwo = twoProj.entries
    .filter(e => e.kind === 'turn')
    .flatMap(e => e.messages.filter(m => m.message.role === 'assistant').map(m => [m.message.id, m.showProjectTag, m.replyProject?.title ?? null]));
  assert.deepEqual(tagsTwo, [
    ['a0', false, null],                  // old room without project -> never tagged
    ['a1', false, null],                  // before setAt -> never tagged
    ['a2', true, '하늘테크 제어반'],       // after setAt, differs from null -> tagged
    ['a3', false, '하늘테크 제어반'],      // same project as a2 -> not repeated
    ['a4', false, null],                  // 프로젝트 없이 -> untagged, resets lastReplyProjectId
    ['a5', true, '하늘테크 제어반'],       // differs from null (a4) -> tagged again
  ]);
});

test('the line between two rooms says what goes on into the next one: a few last words from another project, nothing from an ordinary room', () => {
  const NONE = '이전 대화 내용은 자동으로 옮겨지지 않습니다', FEW = '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다';
  const NOON = new Date(2026, 11, 25, 9, 0, 0).getTime();
  const talk = (id, at, project = null, more = {}) => room(id, 'p-jian', [
    msg(`u-${id}`, 'user', '질문', at), msg(`a-${id}`, 'assistant', '답', at + 1000),
  ], { ...(project ? { project: { projectId: project, title: project, setAt: NOON - 9 * DAY } } : {}), ...more });
  const line = (...threads) => Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: threads.at(-1).id, entrustedIds: ['p-sky', 'p-sea'], loadedRoomIds: new Set(threads.map(r => r.id)), now: NOW,
  }).entries.filter(e => e.kind === 'room-boundary').map(e => [e.text, e.dateLabel.split(' · ')[0]]);

  // Another project the same day: only the project changed, so the day is not said again.
  assert.deepEqual(line(talk('r1', NOON, 'p-sky'), talk('r2', NOON + 60000, 'p-sea')), [[FEW, '']]);
  // Another project on another day.
  assert.deepEqual(line(talk('r1', NOON - DAY, 'p-sky'), talk('r2', NOON, 'p-sea')), [[FEW, '오늘']]);
  // From a project to '프로젝트 없이': the few last words go there too.
  assert.deepEqual(line(talk('r1', NOON, 'p-sky'), talk('r2', NOON + 60000)), [[FEW, '']]);
  // From an ordinary room, and between two rooms of one project: nothing goes over.
  assert.deepEqual(line(talk('r1', NOON), talk('r2', NOON + 60000, 'p-sky')), [[NONE, '오늘']]);
  assert.deepEqual(line(talk('r1', NOON, 'p-sky'), talk('r2', NOON + 60000, 'p-sky')), [[NONE, '오늘']]);
  // What was said before the room had its project counts as an ordinary room.
  const before = { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOON + 5 * 60000 } };
  assert.deepEqual(line(talk('r1', NOON, null, before), talk('r2', NOON + 60000, 'p-sea')), [[NONE, '오늘']]);
});

test('the line before a room says that a few last words go on also when another project was talked about further up, not only right above', () => {
  const NONE = '이전 대화 내용은 자동으로 옮겨지지 않습니다', FEW = '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다';
  const NOON = new Date(2026, 11, 25, 9, 0, 0).getTime(), MIN = 60000;
  // One question and its answer a second later, for each time given.
  const talk = (id, project, times, more = {}) => room(id, 'p-jian', times.flatMap(at => [
    msg(`u-${id}-${at}`, 'user', '질문', at), msg(`a-${id}-${at}`, 'assistant', '답', at + 1000),
  ]), { ...(project ? { project: { projectId: project, title: project, setAt: NOON - 9 * DAY } } : {}), ...more });
  const lines = (threads, active, loaded = threads.map(r => r.id)) => Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: active, entrustedIds: ['p-sky', 'p-sea'], loadedRoomIds: new Set(loaded), now: NOW,
  }).entries.filter(e => e.kind === 'room-boundary').map(e => [e.fromThreadId, e.toThreadId, e.text]);

  // 하늘테크 → 프로젝트 없이 → 바다산업: what was said about 하늘테크 goes into 바다산업 too.
  const sky = talk('sky', 'p-sky', [NOON]), plain = talk('plain', null, [NOON + MIN]), sea = talk('sea', 'p-sea', [NOON + 2 * MIN]);
  assert.deepEqual(lines([sky, plain, sea], 'sea'), [['sky', 'plain', FEW], ['plain', 'sea', FEW]]);
  // The older room is not drawn, or its words are not read from this computer yet: they go along all the same.
  assert.deepEqual(lines([sky, plain, sea], 'sea', ['plain', 'sea']), [['plain', 'sea', FEW]]);
  const unread = { ...sky, messages: [], localConversationId: 'c-sky', updatedAt: NOON + 1000 };
  assert.deepEqual(lines([unread, plain, sea], 'sea', ['plain', 'sea']), [['plain', 'sea', FEW]]);
  // Two rooms of one project with another project before them: the words of that other one go.
  assert.deepEqual(lines([talk('sea0', 'p-sea', [NOON]), talk('sky1', 'p-sky', [NOON + MIN]), talk('sky2', 'p-sky', [NOON + 2 * MIN])], 'sky2'), [['sea0', 'sky1', FEW], ['sky1', 'sky2', FEW]]);

  // Back in a room that was talked in since: only what was said after its own last word goes, and of an ordinary room nothing does.
  assert.deepEqual(lines([sky, talk('sea', 'p-sea', [NOON + MIN, NOON + 3 * MIN]), talk('plain', null, [NOON + 2 * MIN])], 'sea'),
    [['sky', 'sea', FEW], ['sea', 'plain', FEW], ['plain', 'sea', NONE]]);
  // Words that never went out are not among them.
  const refused = room('sky', 'p-jian', [{ ...msg('u-sky', 'user', '질문', NOON), status: 'failed' }], { project: sky.project });
  assert.deepEqual(lines([refused, plain, sea], 'sea'), [['sky', 'plain', NONE], ['plain', 'sea', NONE]]);
  // Without any project nothing goes over.
  assert.deepEqual(lines([talk('p1', null, [NOON]), talk('p2', null, [NOON + MIN])], 'p2'), [['p1', 'p2', NONE]]);
});

test('names stay above the answers after a project is taken back, while its answers stand among the others', () => {
  const rSky = room('r-sky', 'p-jian', [
    msg('u1', 'user', '제어반 견적 알려 줘', NOW - 2 * DAY),
    msg('a1', 'assistant', '제어반은 120만 원이에요.', NOW - 2 * DAY + 1000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 3 * DAY } });
  const rSea = room('r-sea', 'p-jian', [
    msg('u2', 'user', '배선 설치비는?', NOW - 10000),
    msg('a2', 'assistant', '52만 원이에요.', NOW - 5000),
  ], { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 20000 } });
  const rPlain = room('r-plain', 'p-jian', [
    msg('u0', 'user', '맡기기 전 질문', NOW - 9 * DAY),
    msg('a0', 'assistant', '맡기기 전 답', NOW - 9 * DAY + 1000),
  ]);
  const tags = (threads, options = {}) => {
    const out = Stream.composeAgentStream({
      threads, agentId: 'p-jian', activeThreadId: threads.at(-1).id, loadedRoomIds: new Set(threads.map(r => r.id)), now: NOW, ...options,
    });
    return out.entries.filter(e => e.kind === 'turn')
      .flatMap(e => e.messages.filter(m => m.message.role === 'assistant').map(m => [m.message.id, m.showProjectTag ? m.replyProject.title : null]));
  };

  // 하늘테크 제어반 was taken back; only 바다산업 배선 is left. Both kinds of answers still say whose they are.
  assert.deepEqual(tags([rPlain, rSky, rSea], { entrustedIds: ['p-sea'] }), [['a0', null], ['a1', '하늘테크 제어반'], ['a2', '바다산업 배선']]);
  // Only answers of the one taken back stand here, and another project is the one left.
  assert.deepEqual(tags([rSky], { entrustedIds: ['p-sea'] }), [['a1', '하늘테크 제어반']]);
  // Both were taken back: the answers of two projects still differ.
  assert.deepEqual(tags([rSky, rSea], { entrustedIds: [] }), [['a1', '하늘테크 제어반'], ['a2', '바다산업 배선']]);
  // One project all along: nothing to tell apart, no name.
  assert.deepEqual(tags([rPlain, rSea], { entrustedIds: ['p-sea'] }), [['a0', null], ['a2', null]]);
  // What was said before a project was set does not count as an answer of it.
  const rJoined = room('r-joined', 'p-jian', [
    msg('u3', 'user', '맡기기 전 질문', NOW - 8 * DAY),
    msg('a3', 'assistant', '맡기기 전 답', NOW - 8 * DAY + 1000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - DAY } });
  assert.deepEqual(tags([rJoined, rSea], { entrustedIds: ['p-sea'] }), [['a3', null], ['a2', null]]);

  // The older room is not drawn yet: the names stand from the start, so none has to appear when it is loaded above.
  const first = Stream.composeAgentStream({ threads: [rSky, rSea], agentId: 'p-jian', activeThreadId: 'r-sea', entrustedIds: ['p-sea'], now: NOW });
  assert.deepEqual(first.loadedRoomIds, ['r-sea']);
  assert.equal(first.namesProjects, true);
  assert.equal(first.entries[0].messages[1].showProjectTag, true);
  // The part loaded above is composed alone and follows what the stream was drawn with.
  const above = named => Stream.composeAgentStream({ threads: [rSea], agentId: 'p-jian', activeThreadId: 'r-sea', entrustedIds: ['p-sea'], namesProjects: named, now: NOW }).entries[0].messages[1].showProjectTag;
  assert.deepEqual([above(true), above(false)], [true, false]);
  // Its words are not read from this computer yet: the room itself says the project.
  const unread = { ...rSky, messages: [], localConversationId: 'c-sky' };
  assert.equal(Stream.composeAgentStream({ threads: [unread, rSea], agentId: 'p-jian', activeThreadId: 'r-sea', entrustedIds: ['p-sea'], now: NOW }).namesProjects, true);
  // An empty new room says nothing yet.
  const empty = { ...rSky, id: 'r-empty', messages: [] };
  assert.equal(Stream.composeAgentStream({ threads: [empty, rSea], agentId: 'p-jian', activeThreadId: 'r-empty', entrustedIds: ['p-sea'], unsaid: r => !r.messages.length, now: NOW }).namesProjects, false);
});

test('lazy loading window starts at newest room and reveals older rooms progressively (10 rooms, 1000 messages)', () => {
  const threads = [];
  for (let r = 0; r < 10; r += 1) {
    const base = NOW - (10 - r) * DAY;
    const msgs = [];
    for (let m = 0; m < 100; m += 1) {
      msgs.push(msg(`r${r}-m${m}`, m % 2 === 0 ? 'user' : 'assistant', `방 ${r} 말 ${m}`, base + m * 1000));
    }
    threads.push(room(`r${r}`, 'p-jian', msgs, {
      project: { projectId: r % 2 === 0 ? 'p-sky' : 'p-sea', title: r % 2 === 0 ? '하늘테크 제어반' : '바다산업 배선', setAt: base - 1000 },
    }));
  }

  // Initial open: only newest room r9 loaded; r0..r8 queued in unloadedOlderRooms.
  const init = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r9', entrustedCount: 2, now: NOW,
  });
  assert.deepEqual(init.loadedRoomIds, ['r9']);
  assert.deepEqual(init.unloadedOlderRooms.map(r => r.id), ['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8']);

  // Scroll up once: load next older room (r8).
  const batch1 = Stream.nextOlderRoomBatch(init.unloadedOlderRooms, 1);
  assert.deepEqual(batch1.map(r => r.id), ['r8']);
  const expanded = new Set([...init.loadedRoomIds, ...batch1.map(r => r.id)]);
  const after1 = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r9', entrustedCount: 2, loadedRoomIds: expanded, now: NOW,
  });
  assert.deepEqual(after1.loadedRoomIds, ['r8', 'r9']);
  assert.equal(after1.unloadedOlderRooms.length, 8);
  assert.equal(after1.entries.filter(e => e.kind === 'room-boundary').length, 1);

  // Busy or unread older room (e.g. r6) is automatically included so approvals/unread are never hidden.
  const withBusy = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r9', entrustedCount: 2, busyThreadIds: new Set(['r6']), now: NOW,
  });
  assert.deepEqual(withBusy.loadedRoomIds, ['r6', 'r7', 'r8', 'r9']);

  // Cross-realm duck-typed Set/Map (Firefox ChromeUtils.importESModule vs browser.xhtml window realm).
  const crossRealm = Stream.composeAgentStream({
    threads, agentId: 'p-jian', activeThreadId: 'r9', entrustedCount: 2,
    loadedRoomIds: { has: id => id === 'r7' || id === 'r8' },
    runsByThreadId: { get: () => [] },
    now: NOW,
  });
  assert.deepEqual(crossRealm.loadedRoomIds, ['r7', 'r8', 'r9']);
});

test('questionTextForReply and changedFilesForReply resolve original question and modified files for re-ask', () => {
  const th = room('r-sky', 'p-jian', [
    msg('u1', 'user', '제어반 견적 100만 원 내려 줘', NOW - 20000, { runId: 'run-1' }),
    msg('a1', 'assistant', '견적서를 고쳤어요.', NOW - 10000, { runId: 'run-1', conversationId: 'c1' }),
    msg('u2', 'user', '합계만 다시 알려 줘', NOW - 5000),
    msg('a2', 'assistant', '1,180만 원이에요.', NOW - 2000),
  ]);
  const runs = [{
    runId: 'run-1', conversationId: 'c1', status: 'completed',
    activities: [{ kind: 'fileChange', status: 'completed', paths: ['/일/하늘테크/견적서.xlsx'] }],
    pendingApprovals: [{ kind: 'fileChange', status: 'accepted', changes: [{ path: '/일/하늘테크/견적서.xlsx' }, { path: '/일/하늘테크/요약.csv' }] }],
  }];

  assert.equal(Stream.questionTextForReply(th, th.messages[1])?.text, '제어반 견적 100만 원 내려 줘');
  assert.equal(Stream.questionTextForReply(th, th.messages[3])?.text, '합계만 다시 알려 줘');
  assert.deepEqual(Stream.changedFilesForReply(th, th.messages[1], runs), ['견적서.xlsx', '요약.csv']);
  assert.deepEqual(Stream.changedFilesForReply(th, th.messages[3], runs), []);
});

test('streamTailProjectId returns the project of the bottom-most visible turn even when an older room is active via 지난 대화', () => {
  const rSkyOld = room('r-sky-old', 'p-jian', [
    msg('u1', 'user', '하늘테크 견적', NOW - 5 * DAY),
    msg('a1', 'assistant', '하늘테크 답', NOW - 5 * DAY + 1000),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 6 * DAY } });

  const rSeaNew = room('r-sea-new', 'p-jian', [
    msg('u2', 'user', '바다산업 견적', NOW - 10000),
    msg('a2', 'assistant', '바다산업 답', NOW - 5000),
  ], { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 20000 } });

  const rForkNewer = room('r-fork', 'p-jian', [
    msg('uf', 'user', '분기', NOW - 1000),
  ], { forkedFrom: { conversationId: 'c1' }, project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 2000 } });

  // Active thread is older rSkyOld (opened from '지난 대화'), but rSeaNew sits at the bottom of the stream.
  assert.equal(
    Stream.streamTailProjectId([rSkyOld, rSeaNew, rForkNewer], 'p-jian', { activeThreadId: 'r-sky-old' }),
    'p-sea',
  );

  // Concurrent late reply in older turn still keeps the newer-asked turn at the bottom of the stream.
  const rLate = room('r-late', 'p-jian', [
    msg('uA', 'user', '먼저 물은 하늘테크', NOW - 50000, { runId: 'run-a' }),
    msg('aA', 'assistant', '늦게 온 하늘테크 답', NOW - 1000, { runId: 'run-a' }),
  ], { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 60000 } });
  const rNewerAsk = room('r-newer-ask', 'p-jian', [
    msg('uB', 'user', '나중에 물은 바다산업', NOW - 20000, { runId: 'run-b' }),
    msg('aB', 'assistant', '먼저 온 바다산업 답', NOW - 15000, { runId: 'run-b' }),
  ], { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 60000 } });
  assert.equal(
    Stream.streamTailProjectId([rLate, rNewerAsk], 'p-jian', { activeThreadId: 'r-late' }),
    'p-sea',
  );

  // Bottom-most room has NO project ('프로젝트 없이') -> returns null (never silently reuses an older project).
  const rPlainLatest = room('r-plain', 'p-jian', [
    msg('u3', 'user', '오늘 뭐부터 할까?', NOW - 500),
    msg('a3', 'assistant', '일정부터 보시죠.', NOW - 100),
  ]);
  assert.equal(
    Stream.streamTailProjectId([rSkyOld, rSeaNew, rPlainLatest], 'p-jian', { activeThreadId: 'r-sky-old' }),
    null,
  );
});

// ── A talk without an Agent: Codex, Claude and Antigravity rooms are one stream too (DIRECT_TALK) ──
const direct = (id, messages = [], more = {}) => room(id, null, messages, more);
const said = (id, at, count = 2) => Array.from({ length: count }, (_, i) => msg(`${id}-m${i}`, i % 2 ? 'assistant' : 'user', `${id} 말 ${i}`, at + i * 1000));

test('talks without an Agent are one stream whatever engine answers; Agents, rooms of several, forks and one-time rooms stay out', () => {
  const codex = direct('r-codex', said('r-codex', NOW - 3 * DAY));
  const claude = direct('r-claude', said('r-claude', NOW - 2 * DAY), { engineId: 'claude' });
  const leftAgent = room('r-left', 'p-jian', said('r-left', NOW - DAY), { profileEnabled: false }); // its Agent was taken off the room
  const jian = room('r-jian', 'p-jian', said('r-jian', NOW - 5000));
  const group = direct('r-group', said('r-group', NOW - 4000), { type: 'group' });
  const fork = direct('r-fork', said('r-fork', NOW - 3000), { forkedFrom: { conversationId: 'c1' } });
  const once = direct('r-once', said('r-once', NOW - 2000), { stateless: true });

  assert.equal(Stream.talkPartnerOf(codex), Stream.DIRECT_TALK);
  assert.equal(Stream.talkPartnerOf(claude), Stream.DIRECT_TALK);
  assert.equal(Stream.talkPartnerOf(leftAgent), Stream.DIRECT_TALK);
  assert.equal(Stream.talkPartnerOf(jian), 'p-jian');
  assert.equal(Stream.talkPartnerOf(group), null);
  assert.equal(Stream.talkPartnerOf(null), null);
  assert.equal(Stream.talkPartnerOf('r-codex'), null);

  assert.equal(Stream.sameAgentStream(codex, claude), true);
  assert.equal(Stream.sameAgentStream(codex, jian), false);
  assert.equal(Stream.sameAgentStream(jian, codex), false);
  assert.equal(Stream.sameAgentStream(codex, group), false);
  assert.equal(Stream.sameAgentStream(codex, fork), false);
  assert.equal(Stream.sameAgentStream(once, codex), false);
  assert.equal(Stream.isStreamRoom(codex, null), false, 'no partner is no stream');

  const all = [jian, codex, group, fork, once, leftAgent, claude];
  assert.deepEqual(Stream.streamRoomsForAgent(all, Stream.DIRECT_TALK).map(r => r.id), ['r-codex', 'r-claude', 'r-left']);
  assert.deepEqual(Stream.streamRoomsForAgent(all, 'p-jian').map(r => r.id), ['r-jian']);
});

test('a talk without an Agent never speaks of projects: no names above answers, no words of other projects at a room line, no project to go on in', () => {
  // Both rooms were talked in with an Agent and its projects before the Agent was taken off them: the projects are still written on the rooms.
  const rSky = direct('r-sky', said('r-sky', NOW - 2 * DAY), { project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: NOW - 3 * DAY } });
  const rSea = direct('r-sea', said('r-sea', NOW - 5000), { project: { projectId: 'p-sea', title: '바다산업 배선', setAt: NOW - 3 * DAY } });
  const out = Stream.composeAgentStream({
    threads: [rSky, rSea], agentId: Stream.DIRECT_TALK, activeThreadId: 'r-sea', entrustedIds: ['p-sky', 'p-sea'],
    loadedRoomIds: new Set(['r-sky', 'r-sea']), runsByThreadId: new Map([['r-sea', [{ runId: 'run-1', startedAt: NOW - 100 }]]]), now: NOW,
  });
  assert.equal(out.namesProjects, false);
  const turns = out.entries.filter(entry => entry.kind === 'turn');
  assert.equal(turns.flatMap(turn => [...turn.messages, ...turn.runs]).filter(item => item.showProjectTag || item.replyProject).length, 0);
  assert.deepEqual(out.entries.filter(entry => entry.kind === 'room-boundary').map(entry => entry.text), ['이전 대화 내용은 자동으로 옮겨지지 않습니다']);
  assert.ok(out.entries.find(entry => entry.kind === 'room-boundary').dateLabel, 'the day always stands on the line');
  assert.equal(Stream.streamTailProjectId([rSky, rSea], Stream.DIRECT_TALK, { activeThreadId: 'r-sea' }), null);
  assert.equal(Stream.streamNamesProjects([rSky, rSea], { entrustedIds: [] }), false);

  // Drawn alone above the rest, an older room asks the same of the line below it.
  const older = Stream.composeAgentStream({ threads: [rSky], agentId: Stream.DIRECT_TALK, activeThreadId: 'r-sky', namesProjects: true, now: NOW });
  assert.equal(older.namesProjects, false);
  // The same two rooms with their Agent still there: names and the words that go along are as before.
  const withAgent = [rSky, rSea].map(item => ({ ...item, profileEnabled: true, agentProfileId: 'p-jian' }));
  const before = Stream.composeAgentStream({ threads: withAgent, agentId: 'p-jian', activeThreadId: 'r-sea', entrustedIds: ['p-sky', 'p-sea'], loadedRoomIds: new Set(['r-sky', 'r-sea']), now: NOW });
  assert.equal(before.namesProjects, true);
  assert.equal(before.entries.find(entry => entry.kind === 'room-boundary').text, '파일·허락은 따로이고, 최근 말 몇 마디만 이어집니다');
});

const manyDirect = (count, words = 2) => Array.from({ length: count }, (_, i) => direct(`r${i}`, said(`r${i}`, NOW - (count - i) * DAY, words)));
const windowOf = (threads, activeThreadId, more = {}) => Stream.composeAgentStream({
  threads, agentId: Stream.DIRECT_TALK, activeThreadId, maxRooms: 10, maxMessages: 600, now: NOW, ...more,
});
const ids = rooms => rooms.map(item => item.id);

test('a long stream opened at an old talk draws ten rooms from there; what came after waits below', () => {
  const threads = manyDirect(40);
  const out = windowOf(threads, 'r5');
  assert.deepEqual(out.loadedRoomIds, ['r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'r13', 'r14']);
  assert.deepEqual(ids(out.unloadedOlderRooms), ['r0', 'r1', 'r2', 'r3', 'r4']);
  assert.equal(out.unloadedNewerRooms.length, 25);
  assert.equal(out.unloadedNewerRooms[0].id, 'r15');
  assert.equal(out.newerGapAt, out.entries.length, 'the way on stands under the last room drawn');

  // Pressed: the next rooms are drawn under these, and nothing that is there goes away.
  const more = windowOf(threads, 'r5', { loadedRoomIds: new Set([...out.loadedRoomIds, 'r15', 'r16']) });
  assert.deepEqual(more.loadedRoomIds, [...out.loadedRoomIds, 'r15', 'r16']);
  assert.equal(more.unloadedNewerRooms[0].id, 'r17');
  // Older ones asked for above stay too.
  const above = windowOf(threads, 'r5', { loadedRoomIds: new Set(['r4', ...out.loadedRoomIds]) });
  assert.deepEqual(above.loadedRoomIds, ['r4', ...out.loadedRoomIds]);
});

test('a stream within the limits is what it was without them', () => {
  const threads = manyDirect(12);
  for (const active of ['r11', 'r6', 'r2']) {
    const plain = windowOf(threads, active, { maxRooms: undefined, maxMessages: undefined });
    const limited = windowOf(threads, active);
    assert.deepEqual(limited, plain);
    assert.deepEqual(limited.unloadedNewerRooms, []);
    assert.equal(limited.newerGapAt, null);
  }
  assert.deepEqual(windowOf(threads, 'r2').loadedRoomIds.length, 10);
  assert.deepEqual(Stream.selectLoadedStreamRooms([]), { loadedRooms: [], unloadedOlderRooms: [], unloadedNewerRooms: [] });
});

test('the limit counts messages too, and the talk that is open is always drawn whole', () => {
  const threads = manyDirect(8, 250);
  const out = windowOf(threads, 'r1');
  assert.deepEqual(out.loadedRoomIds, ['r1', 'r2'], '500 messages; a third room would make 750');
  assert.equal(out.unloadedNewerRooms[0].id, 'r3');
  const long = [direct('r-long', said('r-long', NOW - 9 * DAY, 900)), ...manyDirect(3)];
  assert.deepEqual(windowOf(long, 'r-long').loadedRoomIds, ['r-long']);
});

test('a talk that waits for the person or has something new is drawn even outside the window, in its own place', () => {
  const threads = manyDirect(40);
  const out = windowOf(threads, 'r5', { busyThreadIds: new Set(['r39']), unreadThreadIds: new Set(['r30']) });
  assert.deepEqual(out.loadedRoomIds, ['r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12', 'r30', 'r39']);
  assert.equal(out.unloadedNewerRooms[0].id, 'r13');
  const after = out.entries.slice(out.newerGapAt);
  assert.deepEqual([after[0].kind, after[1].threadId], ['room-boundary', 'r30'], 'the way on stands before the line of the next room drawn');
  assert.equal(out.entries[out.newerGapAt - 1].threadId, 'r12');

  // Its answer is there: it stays on the screen, though nothing waits in it any more.
  const later = windowOf(threads, 'r5', { loadedRoomIds: new Set(out.loadedRoomIds) });
  assert.deepEqual(later.loadedRoomIds, out.loadedRoomIds);
  // Another old talk opened from '지난 대화' starts a window of its own.
  const elsewhere = windowOf(threads, 'r20', { loadedRoomIds: new Set(out.loadedRoomIds) });
  assert.deepEqual(elsewhere.loadedRoomIds, ['r20', 'r21', 'r22', 'r23', 'r24', 'r25', 'r26', 'r27', 'r28', 'r29']);
});

test('one room used for months does not pull every other room into the first screen', () => {
  const longUsed = direct('r-used', [msg('u-first', 'user', '처음', NOW - 60 * DAY), msg('u-last', 'user', '방금', NOW - 1000)]);
  const out = windowOf([...manyDirect(40), longUsed], 'r-used');
  assert.equal(out.loadedRoomIds.length, 10);
  assert.deepEqual(out.loadedRoomIds.slice(-2), ['r39', 'r-used']);
  assert.deepEqual(out.unloadedNewerRooms, []);
  assert.equal(out.unloadedOlderRooms.length, 31);
});

test('a new sheet stands under the talk before it, and the day says where the new one begins', () => {
  const old = direct('r-old', said('r-old', NOW - 9 * DAY)), last = direct('r-last', said('r-last', NOW - DAY));
  const blank = direct('r-blank', [], { createdAt: NOW - 60000, updatedAt: NOW - 60000 });
  const unsaid = item => !item.messages.length && !item.conversationId && !item.localConversationId;
  const out = windowOf([old, last, blank], 'r-blank', { unsaid });
  assert.deepEqual(out.loadedRoomIds, ['r-last', 'r-blank'], 'one talk before it, not all of them');
  assert.deepEqual(ids(out.unloadedOlderRooms), ['r-old']);
  assert.deepEqual(out.entries.map(entry => entry.kind), ['turn', 'room-boundary']);
  const line = out.entries.at(-1);
  assert.deepEqual([line.fromThreadId, line.toThreadId, line.text], ['r-last', 'r-blank', '이전 대화 내용은 자동으로 옮겨지지 않습니다']);
  assert.match(line.dateLabel, /^오늘 · /);
  // A sheet that has waited since yesterday: what is said on it now is said today.
  const waited = windowOf([old, last, { ...blank, createdAt: NOW - DAY + 1000, updatedAt: NOW - DAY + 5000 }], 'r-blank', { unsaid });
  assert.match(waited.entries.at(-1).dateLabel, /^오늘 · /);

  // The talk above went on after the sheet was opened: the line below it does not say an earlier time.
  const at = more => windowOf([{ ...last, messages: said('r-last', NOW - 30000) }, { ...blank, ...more }], 'r-blank', { unsaid }).entries.at(-1).at;
  assert.deepEqual([at({}), at({ createdAt: NOW - 20000 })], [NOW, NOW - 20000]);

  // Its first words: the same line, once, and above them.
  const begun = windowOf([old, last, { ...blank, messages: [msg('n1', 'user', '새로', NOW)], updatedAt: NOW }], 'r-blank', { unsaid, loadedRoomIds: new Set(out.loadedRoomIds) });
  assert.deepEqual(begun.entries.map(entry => entry.kind), ['turn', 'room-boundary', 'turn']);
  // Words on their way there are a turn already.
  const going = windowOf([last, blank], 'r-blank', { unsaid, runsByThreadId: new Map([['r-blank', [{ runId: 'run-1', startedAt: NOW }]]]) });
  assert.deepEqual(going.entries.map(entry => entry.kind), ['turn', 'room-boundary', 'turn']);
});

test('no line stands at the end where no new talk begins: an old one opened, one not read yet, the very first sheet, and a talk with an Agent', () => {
  const old = direct('r-old', said('r-old', NOW - 9 * DAY)), last = direct('r-last', said('r-last', NOW - DAY));
  const ends = (threads, active, more) => windowOf(threads, active, more).entries.at(-1)?.kind ?? null;
  assert.equal(ends([old, last], 'r-old'), 'turn');
  assert.equal(ends([last, direct('r-saved', [], { createdAt: NOW, updatedAt: NOW, localConversationId: 'local-1' })], 'r-saved'), 'turn');
  assert.equal(ends([last, direct('r-native', [], { createdAt: NOW, updatedAt: NOW, conversationId: 'c-1' })], 'r-native'), 'turn');
  assert.equal(ends([direct('r-first', [], { createdAt: NOW, updatedAt: NOW })], 'r-first'), null);

  const jian = room('r-jian', 'p-jian', said('r-jian', NOW - DAY)), sheet = room('r-sheet', 'p-jian', [], { createdAt: NOW, updatedAt: NOW });
  const agent = Stream.composeAgentStream({ threads: [jian, sheet], agentId: 'p-jian', activeThreadId: 'r-sheet', now: NOW });
  assert.deepEqual(agent.loadedRoomIds, ['r-jian', 'r-sheet'], 'the talk before a new sheet is there with an Agent too');
  assert.deepEqual(agent.entries.map(entry => entry.kind), ['turn']);
  // Rooms whose words are not read yet are passed on the way to one that has some, within the limit.
  const unreadRooms = Array.from({ length: 4 }, (_, i) => direct(`r-u${i}`, [], { createdAt: NOW - 5000 + i, updatedAt: NOW - 5000 + i, localConversationId: `local-${i}` }));
  const blank = direct('r-blank', [], { createdAt: NOW, updatedAt: NOW });
  assert.deepEqual(windowOf([last, ...unreadRooms, blank], 'r-blank').loadedRoomIds, ['r-last', 'r-u0', 'r-u1', 'r-u2', 'r-u3', 'r-blank']);
  assert.equal(windowOf([last, ...unreadRooms, blank], 'r-blank', { maxRooms: 3 }).loadedRoomIds.length, 3);
});

const blankRoom = (id, at, more = {}) => direct(id, [], { createdAt: at, updatedAt: at, ...more });
const nothingSaid = item => !item.messages.length && !item.conversationId && !item.localConversationId;

test('a new sheet under a talk longer than the limit still stands under it, with the line between', () => {
  const old = direct('r-old', said('r-old', NOW - 9 * DAY)), long = direct('r-long', said('r-long', NOW - DAY, 700));
  const out = windowOf([old, long, blankRoom('r-blank', NOW - 1000)], 'r-blank', { unsaid: nothingSaid });
  assert.deepEqual(out.loadedRoomIds, ['r-long', 'r-blank'], 'one talk, however long; not the one before it too');
  assert.deepEqual([out.entries.at(-1).kind, ids(out.unloadedOlderRooms), ids(out.unloadedNewerRooms)], ['room-boundary', ['r-old'], []]);
});

test('an empty sheet opened long ago stands at the end of the stream when it is open: what is said on it is said now', () => {
  const later = Array.from({ length: 12 }, (_, i) => direct(`r${i}`, said(`r${i}`, NOW - (12 - i) * DAY)));
  const stale = blankRoom('r-stale', NOW - 20 * DAY);
  for (const threads of [[stale, ...later], [stale, ...later.slice(0, 3)]]) {
    const out = windowOf(threads, 'r-stale', { unsaid: nothingSaid }), before = threads.at(-1).id;
    assert.deepEqual([out.loadedRoomIds, ids(out.unloadedNewerRooms)], [[before, 'r-stale'], []]);
    assert.deepEqual([out.entries.at(-1).kind, out.entries.at(-1).fromThreadId], ['room-boundary', before]);
  }
  const jian = Array.from({ length: 12 }, (_, i) => room(`j${i}`, 'p-jian', said(`j${i}`, NOW - (12 - i) * DAY)));
  assert.equal(Stream.streamRoomsForAgent([room('j-stale', 'p-jian', [], { createdAt: NOW - 20 * DAY, updatedAt: NOW - 20 * DAY }), ...jian], 'p-jian', { activeThreadId: 'j-stale', unsaid: nothingSaid }).at(-1).id, 'j-stale');
  // One whose words are only not read yet keeps its day.
  const saved = blankRoom('r-saved', NOW - 20 * DAY, { localConversationId: 'l' });
  assert.equal(Stream.streamRoomsForAgent([saved, ...later], Stream.DIRECT_TALK, { activeThreadId: 'r-saved', unsaid: nothingSaid })[0].id, 'r-saved');
});

test('a talk that could not be read is neither drawn as if it were empty nor counted among what came after; it stays to be asked for', () => {
  const threads = manyDirect(30), at = i => threads[i].id, lost = at(18), missedRoomIds = new Set([lost]);
  const part = threads.map(item => (item.id === lost ? { ...item, messages: [], localConversationId: 'l' } : item));
  const beyond = windowOf(part, at(29), { missedRoomIds, loadedRoomIds: new Set([at(17), ...ids(threads.slice(19))]) });
  assert.deepEqual([beyond.loadedRoomIds.includes(lost), ids(beyond.unloadedNewerRooms), beyond.newerGapAt], [false, [], null]);
  assert.deepEqual(ids(beyond.unloadedOlderRooms), [...ids(threads.slice(0, 17)), lost]);

  const few = part.slice(17, 20), within = windowOf(few, at(19), { missedRoomIds, loadedRoomIds: new Set([at(17), at(19)]) });
  assert.deepEqual([within.loadedRoomIds, ids(within.unloadedOlderRooms), ids(within.unloadedNewerRooms)], [[at(17), at(19)], [lost], []]);

  // Open itself, answering now, or read after all: it has its place.
  assert.ok(windowOf(few, lost, { missedRoomIds }).loadedRoomIds.includes(lost));
  assert.ok(windowOf(few, at(19), { missedRoomIds, busyThreadIds: new Set([lost]) }).loadedRoomIds.includes(lost));
  assert.deepEqual(windowOf(threads.slice(17, 20), at(19), { missedRoomIds, loadedRoomIds: new Set([at(17), at(19)]) }).loadedRoomIds, ids(threads.slice(17, 20)));
});

test('the line under a talk that only failed or was stopped does not say an earlier time than what stands above it', () => {
  const clock = (hour, minute) => new Date(2026, 11, 25, hour, minute).getTime();
  const line = messages => windowOf([direct('r-last', messages), blankRoom('r-blank', clock(10, 0))], 'r-blank', { unsaid: nothingSaid }).entries.at(-1).at;
  assert.equal(line([msg('f-u', 'user', '질문', clock(10, 5), { status: 'failed' })]), NOW);
  assert.equal(line([msg('f-u', 'user', '질문', clock(9, 55)), msg('f-a', 'assistant', '쓰다 만', clock(10, 5), { status: 'interrupted' })]), NOW);
  assert.equal(line([msg('f-u', 'user', '질문', clock(9, 50), { status: 'failed' })]), clock(10, 0), 'opened after it: its own time');
});

test('EGDeskAgentTalkStream.sys.mjs touches no browser globals', () => {
  const source = fs.readFileSync(new URL('../overlay/resources/EGDeskAgentTalkStream.sys.mjs', import.meta.url), 'utf8')
    .replace(/\/\/.*|\/\*[^]*?\*\//g, '');
  assert.doesNotMatch(source, /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch)\b/);
});
