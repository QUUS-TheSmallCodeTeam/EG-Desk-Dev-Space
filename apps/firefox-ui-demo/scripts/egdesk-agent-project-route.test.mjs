// Which entrusted project a message belongs to, away from the screen (design 3.3, steps 1–6).
// Pure string matching only; no decision model, no DOM, no storage.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as Route from '../overlay/resources/EGDeskAgentProjectRoute.sys.mjs';

const {
  AGENT_PROJECT_ROUTE_TEXT: text,
  detectProjectCorrection,
  lastUserMessageForAgent,
  latestRoomForProject,
  latestRoomWithoutProject,
  matchProjectsInText,
  resolveAgentMessageProject,
} = Route;

const project = (projectId, title, more = {}) => ({
  projectId, title, boardIds: [], roomIds: [], name: title, displayPath: `/일/${title}`, ...more,
});
const sky = project('p-sky', '하늘테크 제어반', { boardIds: ['b-sky'] });
const sea = project('p-sea', '바다산업 배선', { boardIds: ['b-sea'] });
const skyWiring = project('p-sky-w', '하늘테크 배선', { boardIds: ['b-sky-w'] });
const closing = project('p-dec', '12월 마감', { name: undefined, displayPath: undefined });
const payroll = project('p-pay', '급여', { name: undefined, displayPath: undefined });
const lastMsg = (content, projectId = 'p-sea', more = {}) => ({
  text: content, projectId, threadId: 'room-prev', messageId: 'm-prev', createdAt: 1000, ...more,
});

test('step 3 (text): matches full titles, space-collapsed titles, tokens with Korean particles, and Mac NFD names without false positives', () => {
  const entrusted = [sky, sea, closing, payroll];
  assert.deepEqual(matchProjectsInText('바다산업 배선 견적 확인해 줘', entrusted).projects.map(p => p.projectId), ['p-sea']);
  assert.deepEqual(matchProjectsInText('바다산업배선 설치비 포함이야?', entrusted).projects.map(p => p.projectId), ['p-sea']);
  assert.deepEqual(matchProjectsInText('하늘테크는 언제까지야?', entrusted).projects.map(p => p.projectId), ['p-sky']);
  assert.deepEqual(matchProjectsInText('바다산업이 130만 원 싸요', entrusted).projects.map(p => p.projectId), ['p-sea']);
  assert.deepEqual(matchProjectsInText('제어반 일정 다시 봐 줘', entrusted).projects.map(p => p.projectId), ['p-sky']);
  assert.deepEqual(matchProjectsInText('배선도 수정해 줘', entrusted).projects.map(p => p.projectId), ['p-sea']);
  assert.deepEqual(matchProjectsInText('급여표 정리해 줘', entrusted).projects.map(p => p.projectId), ['p-pay']);
  assert.deepEqual(matchProjectsInText('12월 마감 체크해 줘', entrusted).projects.map(p => p.projectId), ['p-dec']);

  // NFD project title vs NFC typed text (and vice versa).
  const nfdEntrusted = [project('p-sea', '바다산업 배선'.normalize('NFD'))];
  assert.deepEqual(matchProjectsInText('바다산업 견적 어때?', nfdEntrusted).projects.map(p => p.projectId), ['p-sea']);
  assert.deepEqual(matchProjectsInText('바다산업'.normalize('NFD') + ' 확인', [sea]).projects.map(p => p.projectId), ['p-sea']);

  // False-positive guards: left-attached syllable, pure date/number token, generic stopwords.
  assert.equal(matchProjectsInText('지급여부 확인해 줘', entrusted).kind, 'none');
  assert.equal(matchProjectsInText('안하늘테크 이야기', entrusted).kind, 'none');
  assert.equal(matchProjectsInText('12월 25일에 회의 있어', entrusted).kind, 'none');
  const generic = [project('p-g', '하늘테크 프로젝트')];
  assert.equal(matchProjectsInText('다른 프로젝트 정리해 줘', generic).kind, 'none');
  assert.deepEqual(matchProjectsInText('하늘테크 확인해 줘', generic).projects.map(p => p.projectId), ['p-g']);
});

test('step 3 (specificity & ambiguity): longer specific span subsumes shorter overlap; shared word is ambiguous; distinct names are multiple', () => {
  // Specific full title subsumes shorter overlapping token from another project.
  const sameBrand = [sky, skyWiring];
  const specific = matchProjectsInText('하늘테크 제어반 납기 알려 줘', sameBrand);
  assert.deepEqual([specific.kind, specific.projects.map(p => p.projectId)], ['one', ['p-sky']]);

  // Shared word hits both -> ambiguous (not multiple).
  const shared = matchProjectsInText('하늘테크 납기 알려 줘', sameBrand);
  assert.deepEqual([shared.kind, shared.projects.map(p => p.projectId)], ['ambiguous', ['p-sky', 'p-sky-w']]);

  // Disambiguates with previousProjectId when it is in the ambiguous set; otherwise asks.
  const disambig = resolveAgentMessageProject({ entrusted: sameBrand, text: '하늘테크 납기 알려 줘', previousProjectId: 'p-sky' });
  assert.deepEqual([disambig.status, disambig.project?.projectId, disambig.source, disambig.showLine], ['resolved', 'p-sky', 'previous-disambiguated', false]);
  const ambigAsk = resolveAgentMessageProject({ entrusted: sameBrand, text: '하늘테크 납기 알려 줘', previousProjectId: null });
  assert.deepEqual([ambigAsk.status, ambigAsk.reason, ambigAsk.candidates.map(p => p.projectId), ambigAsk.showLine], ['choose', 'ambiguous', ['p-sky', 'p-sky-w'], false]);
  const ambigOtherPrev = resolveAgentMessageProject({ entrusted: [sky, skyWiring, sea], text: '하늘테크 납기 알려 줘', previousProjectId: 'p-sea' });
  assert.deepEqual([ambigOtherPrev.status, ambigOtherPrev.reason, ambigOtherPrev.candidates.map(p => p.projectId)], ['choose', 'ambiguous', ['p-sky', 'p-sky-w']]);

  // Two distinct project names -> must ask user to choose one until step 4, even if previousProjectId is one of them.
  const multi = resolveAgentMessageProject({ entrusted: [sky, sea], text: '하늘테크랑 바다산업 둘 다 납기 정리해 줘', previousProjectId: 'p-sky' });
  assert.deepEqual([multi.status, multi.reason, multi.candidates.map(p => p.projectId), multi.showLine], ['choose', 'multiple', ['p-sky', 'p-sea'], false]);

  // Korean particle '하고' (and '하고는'/'하고도'/'하고만') must match both projects without matching mid-word.
  const multiHago = resolveAgentMessageProject({ entrusted: [sky, sea], text: '하늘테크하고 바다산업 둘 다 정리해 줘', previousProjectId: 'p-sky' });
  assert.deepEqual([multiHago.status, multiHago.reason, multiHago.candidates.map(p => p.projectId), multiHago.showLine], ['choose', 'multiple', ['p-sky', 'p-sea'], false]);
  assert.deepEqual(matchProjectsInText('하늘테크하고는 상관없어', [sky, sea]).projects.map(p => p.projectId), ['p-sky']);
  assert.deepEqual(matchProjectsInText('하늘테크하고도 비교해 줘', [sky, sea]).projects.map(p => p.projectId), ['p-sky']);
  assert.deepEqual(matchProjectsInText('하늘테크하고만 진행해', [sky, sea]).projects.map(p => p.projectId), ['p-sky']);
  assert.equal(matchProjectsInText('하늘테크하고있다', [sky, sea]).kind, 'none');
});

test('all six priority levels (design 3.3) and banner visibility rules', () => {
  const entrusted = [sky, sea];

  // Level 1: manual choice beats everything else and shows the line.
  const manProj = resolveAgentMessageProject({
    entrusted, manualChoice: { kind: 'project', projectId: 'p-sky' },
    text: '바다산업 견적 정리해 줘', attachedCards: [{ boardId: 'b-sea' }], previousProjectId: 'p-sea',
  });
  assert.deepEqual([manProj.status, manProj.project?.projectId, manProj.source, manProj.showLine, manProj.lineText],
    ['resolved', 'p-sky', 'manual', true, text.sendingTo('하늘테크 제어반')]);

  const manNone = resolveAgentMessageProject({
    entrusted, manualChoice: { kind: 'none' },
    text: '바다산업 견적 정리해 줘', previousProjectId: 'p-sea',
  });
  assert.deepEqual([manNone.status, manNone.project, manNone.source, manNone.showLine, manNone.lineText],
    ['none', null, 'manual', true, text.sendingNone]);

  // Manual choice for a withdrawn project is ignored and falls through.
  const staleManual = resolveAgentMessageProject({
    entrusted, manualChoice: { kind: 'project', projectId: 'p-withdrawn' },
    text: '바다산업 견적?',
  });
  assert.deepEqual([staleManual.status, staleManual.project?.projectId, staleManual.source], ['resolved', 'p-sea', 'text']);

  // Level 2: reply / approval / follow-up uses that answer's project and shows no banner.
  const rep = resolveAgentMessageProject({
    entrusted, replyProjectId: 'p-sky', text: '바다산업 참고해서 진행해', attachedCards: [{ boardId: 'b-sea' }], previousProjectId: 'p-sea',
  });
  assert.deepEqual([rep.status, rep.project?.projectId, rep.source, rep.showLine], ['resolved', 'p-sky', 'reply', false]);

  // Level 3: text match shows the banner and beats attached card & previous.
  const byText = resolveAgentMessageProject({
    entrusted, text: '바다산업 견적에 설치비도 들어 있어?', attachedCards: [{ boardId: 'b-sky' }], previousProjectId: 'p-sky',
  });
  assert.deepEqual([byText.status, byText.project?.projectId, byText.source, byText.showLine, byText.lineText],
    ['resolved', 'p-sea', 'text', true, '바다산업 배선 일로 보내요']);

  // Level 4: attached card on an entrusted Board resolves and shows the banner; beats previous.
  const byCard = resolveAgentMessageProject({
    entrusted, text: '설치비 확인해 줘', attachedCards: [{ boardId: 'b-sea' }], previousProjectId: 'p-sky',
  });
  assert.deepEqual([byCard.status, byCard.project?.projectId, byCard.source, byCard.showLine, byCard.lineText],
    ['resolved', 'p-sea', 'card', true, '바다산업 배선 일로 보내요']);

  // Attached cards from two different entrusted Boards -> ask to choose one.
  const twoCards = resolveAgentMessageProject({
    entrusted, text: '이 둘 비교해 줘', attachedCards: [{ boardId: 'b-sky' }, { boardId: 'b-sea' }], previousProjectId: 'p-sky',
  });
  assert.deepEqual([twoCards.status, twoCards.reason, twoCards.candidates.map(p => p.projectId), twoCards.showLine],
    ['choose', 'multiple-cards', ['p-sky', 'p-sea'], false]);

  // Attached card on an unrelated Board falls through to Step 5.
  const otherCard = resolveAgentMessageProject({
    entrusted, text: '확인해 줘', attachedCards: [{ boardId: 'b-unrelated' }], previousProjectId: 'p-sky',
  });
  assert.deepEqual([otherCard.status, otherCard.project?.projectId, otherCard.source, otherCard.showLine],
    ['resolved', 'p-sky', 'previous', false]);

  // Level 5: continuing the previous talk shows NOTHING above the composer.
  const cont = resolveAgentMessageProject({ entrusted, text: '설치비 포함이야?', previousProjectId: 'p-sea' });
  assert.deepEqual([cont.status, cont.project?.projectId, cont.source, cont.showLine, cont.lineText],
    ['resolved', 'p-sea', 'previous', false, '']);

  // Withdrawn previousProjectId falls through to Step 6.
  const withdrawnPrev = resolveAgentMessageProject({ entrusted, text: '확인해 줘', previousProjectId: 'p-gone' });
  assert.deepEqual([withdrawnPrev.status, withdrawnPrev.reason, withdrawnPrev.candidates.map(p => p.projectId)],
    ['choose', 'first-multiple', ['p-sky', 'p-sea']]);

  // Level 6: first message (no previous project).
  const firstOne = resolveAgentMessageProject({ entrusted: [sea], text: '견적 정리해 줘', previousProjectId: null });
  assert.deepEqual([firstOne.status, firstOne.project?.projectId, firstOne.source, firstOne.showLine],
    ['resolved', 'p-sea', 'first', false]);

  const firstTwo = resolveAgentMessageProject({ entrusted, text: '견적 정리해 줘', previousProjectId: null });
  assert.deepEqual([firstTwo.status, firstTwo.reason, firstTwo.candidates.map(p => p.projectId), firstTwo.showLine],
    ['choose', 'first-multiple', ['p-sky', 'p-sea'], false]);

  const noEntrusted = resolveAgentMessageProject({ entrusted: [], text: '안녕', previousProjectId: null });
  assert.deepEqual([noEntrusted.status, noEntrusted.project, noEntrusted.source, noEntrusted.showLine],
    ['none', null, 'no-entrusted', false]);
});

test('verbal correction ("그거 말고 하늘테크", "이건 바다산업 건이야"): re-asks previous question in the named project without deleting earlier answer', () => {
  const entrusted = [sky, sea];
  const prevSea = lastMsg('견적에 설치비도 들어 있어?', 'p-sea');
  const prevSky = lastMsg('설치 날짜가 언제야?', 'p-sky');

  for (const phrase of ['그거 말고 하늘테크', '그거 말고 하늘테크 제어반', '그게 아니라 하늘테크로 해 줘', '아니, 하늘테크야', '방금 건 하늘테크', '하늘테크로 다시 물어봐', '하늘테크에서 다시']) {
    const res = resolveAgentMessageProject({ entrusted, text: phrase, previousProjectId: 'p-sea', lastUserMessage: prevSea });
    assert.deepEqual([res.status, res.project?.projectId, res.showLine, res.reask?.previousText],
      ['resolved', 'p-sky', true, '견적에 설치비도 들어 있어?'], phrase);
  }

  for (const phrase of ['이건 바다산업 건이야', '이거 바다산업 건이야.', '이건 바다산업 배선 일이야', '바다산업 건이야', '방금 거 바다산업 쪽이야']) {
    const res = resolveAgentMessageProject({ entrusted, text: phrase, previousProjectId: 'p-sky', lastUserMessage: prevSky });
    assert.deepEqual([res.status, res.project?.projectId, res.showLine, res.reask?.previousText],
      ['resolved', 'p-sea', true, '설치 날짜가 언제야?'], phrase);
  }

  // Re-ask without project ("그거 말고 프로젝트 없이").
  const toNone = resolveAgentMessageProject({ entrusted, text: '그거 말고 프로젝트 없이', previousProjectId: 'p-sea', lastUserMessage: prevSea });
  assert.deepEqual([toNone.status, toNone.project, toNone.showLine, toNone.reask?.targetNone, toNone.reask?.previousText],
    ['none', null, true, true, '견적에 설치비도 들어 있어?']);

  // Contrast disambiguation: two 하늘테크 projects, previous was sky -> "그거 말고 하늘테크" picks skyWiring!
  const contrastDisambig = resolveAgentMessageProject({
    entrusted: [sky, skyWiring], text: '그거 말고 하늘테크', previousProjectId: 'p-sky', lastUserMessage: prevSky,
  });
  assert.deepEqual([contrastDisambig.status, contrastDisambig.project?.projectId, contrastDisambig.reask?.previousText],
    ['resolved', 'p-sky-w', '설치 날짜가 언제야?']);

  // New substantive question is NOT treated as a re-ask correction.
  const newQ = resolveAgentMessageProject({
    entrusted, text: '이건 바다산업 건인데 납기가 언제야?', previousProjectId: 'p-sky', lastUserMessage: prevSky,
  });
  assert.deepEqual([newQ.status, newQ.project?.projectId, newQ.reask], ['resolved', 'p-sea', null]);

  // No previous message -> not a re-ask.
  const noPrev = resolveAgentMessageProject({ entrusted, text: '이건 바다산업 건이야', previousProjectId: null, lastUserMessage: null });
  assert.deepEqual([noPrev.status, noPrev.project?.projectId, noPrev.reask], ['resolved', 'p-sea', null]);

  // Already asked in the same project -> not a re-ask.
  const sameProj = detectProjectCorrection('이건 바다산업 건이야', entrusted, { lastUserMessage: prevSea });
  assert.equal(sameProj, null);

  // Manual pick on a correction keeps reask targeting the manual choice.
  const manOnReask = resolveAgentMessageProject({
    entrusted: [sky, skyWiring, sea], manualChoice: { kind: 'project', projectId: 'p-sky-w' },
    text: '그거 말고 하늘테크', previousProjectId: 'p-sea', lastUserMessage: prevSea,
  });
  assert.deepEqual([manOnReask.status, manOnReask.project?.projectId, manOnReask.reask?.previousText],
    ['resolved', 'p-sky-w', '견적에 설치비도 들어 있어?']);

  // Previous message had NO project -> "이건 바다산업 건이야" re-asks in 바다산업 배선.
  const fromNone = resolveAgentMessageProject({
    entrusted, text: '이건 바다산업 건이야', previousProjectId: null, lastUserMessage: lastMsg('견적 정리해 줘', null),
  });
  assert.deepEqual([fromNone.status, fromNone.project?.projectId, fromNone.reask?.previousText],
    ['resolved', 'p-sea', '견적 정리해 줘']);

  // Bare vendor decision ("바다산업으로 해 줘") without contrast/pointing cue or 다시/바꿔 is NOT mistaken for a re-ask.
  const notReask = resolveAgentMessageProject({
    entrusted, text: '바다산업으로 해 줘', previousProjectId: 'p-sky', lastUserMessage: lastMsg('어디로 발주할까?', 'p-sky'),
  });
  assert.deepEqual([notReask.status, notReask.project?.projectId, notReask.reask], ['resolved', 'p-sea', null]);
});

test('mixed English/Korean names and shared-suffix specificity work cleanly', () => {
  const erp = project('p-erp', 'ERP 리뉴얼');
  const seaPanel = project('p-sea-p', '바다산업 제어반');
  assert.deepEqual(matchProjectsInText('ERP는 언제 끝나?', [erp]).projects.map(p => p.projectId), ['p-erp']);
  assert.equal(matchProjectsInText('superp 확인', [erp]).kind, 'none');
  // Full title "하늘테크 제어반" subsumes overlapping suffix token "제어반" of "바다산업 제어반".
  const sub = matchProjectsInText('하늘테크 제어반 견적', [sky, seaPanel]);
  assert.deepEqual([sub.kind, sub.projects.map(p => p.projectId)], ['one', ['p-sky']]);
  // Bare shared suffix "제어반" is ambiguous between the two.
  const bare = matchProjectsInText('제어반 견적', [sky, seaPanel]);
  assert.deepEqual([bare.kind, bare.projects.map(p => p.projectId)], ['ambiguous', ['p-sky', 'p-sea-p']]);
});

test('room selection helpers: latest room for a project, clean room without project, and last user message across an Agent', () => {
  const room = (id, more = {}) => ({
    id, type: 'dm', profileEnabled: true, agentProfileId: 'jian', updatedAt: 100, createdAt: 100, messages: [], ...more,
  });
  const threads = [
    room('r-sea-old', { updatedAt: 100, project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 50 }, messages: [{ id: 'm1', role: 'user', content: '옛 질문', createdAt: 100 }] }),
    room('r-sea-new', { updatedAt: 300, project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 200 }, messages: [{ id: 'm2', role: 'user', content: '최근 바다 질문', createdAt: 300 }] }),
    room('r-sea-stateless', { updatedAt: 900, stateless: true, project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 800 } }),
    room('r-sea-fork', { updatedAt: 950, forkedFrom: { conversationId: 'c1' }, project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 850 } }),
    room('r-sky', { updatedAt: 400, project: { projectId: 'p-sky', title: '하늘테크 제어반', setAt: 350 }, messages: [{ id: 'm3', role: 'user', content: '최근 하늘 질문', createdAt: 400 }] }),
    room('r-plain-folder', { updatedAt: 500 }),
    room('r-plain-clean', { updatedAt: 250 }),
    room('r-other-agent', { agentProfileId: 'doyun', updatedAt: 999, project: { projectId: 'p-sea', title: '바다산업 배선', setAt: 999 }, messages: [{ id: 'm4', role: 'user', content: '도윤 말', createdAt: 999 }] }),
    { id: 'r-board', type: 'group', profileEnabled: true, agentProfileId: 'jian', updatedAt: 999, messages: [{ id: 'm5', role: 'user', content: '보드 말', createdAt: 999 }] },
  ];

  assert.equal(latestRoomForProject(threads, 'jian', 'p-sea')?.id, 'r-sea-new', 'picks most recent non-stateless non-forked 1:1 room');
  assert.equal(latestRoomForProject(threads, 'jian', 'p-missing'), null);

  const hasFolder = r => r.id === 'r-plain-folder';
  assert.equal(latestRoomWithoutProject(threads, 'jian', { hasFolder })?.id, 'r-plain-clean', 'skips project rooms and folder-bound rooms');

  const last = lastUserMessageForAgent(threads, 'jian');
  assert.deepEqual(last, { text: '최근 하늘 질문', projectId: 'p-sky', threadId: 'r-sky', messageId: 'm3', createdAt: 400 });
});

test('withdrawn project named in text blocks sending instead of falling through to remaining entrusted projects', () => {
  // 1 remaining entrusted project (sea), 1 withdrawn (sky): naming sky must block, NEVER silently route to sea!
  const blocked = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '하늘테크 제어반 견적서 수정해 줘',
    previousProjectId: 'p-sea',
  });
  assert.equal(blocked.status, 'withdrawn');
  assert.equal(blocked.project?.projectId, 'p-sky');
  assert.equal(blocked.showLine, true);
  assert.match(blocked.lineText, /거둔 프로젝트.*하늘테크 제어반/);
  assert.match(blocked.blockText, /거둔 프로젝트/);

  // Partial token of withdrawn project also blocks when no entrusted project shares it.
  const blockedPartial = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '하늘테크 견적서 수정해 줘',
    previousProjectId: 'p-sea',
  });
  assert.equal(blockedPartial.status, 'withdrawn');
  assert.equal(blockedPartial.project?.projectId, 'p-sky');

  // 0 remaining entrusted projects: naming the withdrawn project STILL blocks!
  const blockedNoneLeft = resolveAgentMessageProject({
    entrusted: [],
    withdrawn: [sky],
    text: '하늘테크 제어반 견적서 수정해 줘',
  });
  assert.equal(blockedNoneLeft.status, 'withdrawn');
  assert.equal(blockedNoneLeft.project?.projectId, 'p-sky');

  // Combined message naming both a withdrawn project and an active entrusted project blocks rather than silently dropping the withdrawn one.
  const blockedMixed = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '하늘테크 제어반하고 바다산업 배선 둘 다 정리해 줘',
  });
  assert.equal(blockedMixed.status, 'withdrawn');
  assert.equal(blockedMixed.project?.projectId, 'p-sky');

  // Specificity: entrusted '하늘테크 배선' vs withdrawn '하늘테크 제어반'.
  // Naming '하늘테크 제어반' explicitly blocks; bare '하늘테크' still routes to entrusted '하늘테크 배선'.
  const specificWithdrawn = resolveAgentMessageProject({
    entrusted: [skyWiring],
    withdrawn: [sky],
    text: '하늘테크 제어반 견적서 수정해 줘',
  });
  assert.equal(specificWithdrawn.status, 'withdrawn');
  const sharedActive = resolveAgentMessageProject({
    entrusted: [skyWiring],
    withdrawn: [sky],
    text: '하늘테크 견적서 수정해 줘',
  });
  assert.equal(sharedActive.status, 'resolved');
  assert.equal(sharedActive.project?.projectId, 'p-sky-w');

  // Explicit manual choice ('바꾸기' -> another entrusted project or '프로젝트 없이') overrides the withdrawn text block.
  const overrideProj = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    manualChoice: { kind: 'project', projectId: 'p-sea' },
    text: '하늘테크 제어반 참고해서 바다산업 견적 정리해 줘',
  });
  assert.equal(overrideProj.status, 'resolved');
  assert.equal(overrideProj.project?.projectId, 'p-sea');

  const overrideNone = resolveAgentMessageProject({
    entrusted: [],
    withdrawn: [sky],
    manualChoice: { kind: 'none' },
    text: '하늘테크 제어반 참고만 할게',
  });
  assert.equal(overrideNone.status, 'none');
  assert.equal(overrideNone.source, 'manual');

  // Stale manual choice pointing to a newly withdrawn project blocks instead of silently falling through.
  const staleWithdrawnManual = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    manualChoice: { kind: 'project', projectId: 'p-sky' },
    text: '견적서 수정해 줘',
  });
  assert.equal(staleWithdrawnManual.status, 'withdrawn');
  assert.equal(staleWithdrawnManual.project?.projectId, 'p-sky');

  // Unrelated message without naming the withdrawn project still routes normally to the remaining entrusted project.
  const unrelated = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sea',
  });
  assert.equal(unrelated.status, 'resolved');
  assert.equal(unrelated.project?.projectId, 'p-sea');
});

test('withdrawn previousProjectId blocks nameless follow-up instead of silently routing to a remaining project, while explicit overrides still pass', () => {
  // Bottom answer belongs to withdrawn sky, only 1 entrusted project (sea) remains:
  // nameless follow-up MUST block with withdrawn guidance (showLine: true) and NEVER silently fall through to sea!
  const blockedSingle = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.equal(blockedSingle.status, 'withdrawn');
  assert.equal(blockedSingle.project?.projectId, 'p-sky');
  assert.equal(blockedSingle.showLine, true);
  assert.match(blockedSingle.lineText, /거둔 프로젝트.*하늘테크 제어반/);
  assert.match(blockedSingle.blockText, /거둔 프로젝트/);
  assert.deepEqual(blockedSingle.candidates.map(p => p.projectId), ['p-sea']);

  // Also blocks when 0 entrusted projects remain or 2+ remain.
  const blockedZero = resolveAgentMessageProject({
    entrusted: [],
    withdrawn: [sky],
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.equal(blockedZero.status, 'withdrawn');
  assert.equal(blockedZero.project?.projectId, 'p-sky');
  assert.equal(blockedZero.showLine, true);

  const blockedMany = resolveAgentMessageProject({
    entrusted: [sea, closing],
    withdrawn: [sky],
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.equal(blockedMany.status, 'withdrawn');
  assert.equal(blockedMany.project?.projectId, 'p-sky');

  // Explicit overrides MUST still take precedence over withdrawn previousProjectId:
  // (1) manual pick ('바꾸기' -> another project or '프로젝트 없이')
  const byManualProj = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    manualChoice: { kind: 'project', projectId: 'p-sea' },
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.deepEqual([byManualProj.status, byManualProj.project?.projectId, byManualProj.source], ['resolved', 'p-sea', 'manual']);

  const byManualNone = resolveAgentMessageProject({
    entrusted: [],
    withdrawn: [sky],
    manualChoice: { kind: 'none' },
    text: '설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.deepEqual([byManualNone.status, byManualNone.project, byManualNone.source], ['none', null, 'manual']);

  // (2) explicit entrusted project name in text (and verbal re-ask)
  const byText = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '바다산업 배선 설치 날짜 잡혀 있어?',
    previousProjectId: 'p-sky',
  });
  assert.deepEqual([byText.status, byText.project?.projectId, byText.source, byText.showLine], ['resolved', 'p-sea', 'text', true]);

  const byReaskNone = resolveAgentMessageProject({
    entrusted: [],
    withdrawn: [sky],
    text: '그거 말고 프로젝트 없이',
    previousProjectId: 'p-sky',
    lastUserMessage: lastMsg('견적 정리해 줘', 'p-sky'),
  });
  assert.deepEqual([byReaskNone.status, byReaskNone.reask?.targetNone, byReaskNone.reask?.previousText], ['none', true, '견적 정리해 줘']);

  // (3) attached card on an entrusted project's Board
  const byCard = resolveAgentMessageProject({
    entrusted: [sea],
    withdrawn: [sky],
    text: '설치 날짜 잡혀 있어?',
    attachedCards: [{ boardId: 'b-sea' }],
    previousProjectId: 'p-sky',
  });
  assert.deepEqual([byCard.status, byCard.project?.projectId, byCard.source, byCard.showLine], ['resolved', 'p-sea', 'card', true]);
});

test('the module is pure and calls no decision model or browser globals', () => {
  const source = fs.readFileSync(new URL('../overlay/resources/EGDeskAgentProjectRoute.sys.mjs', import.meta.url), 'utf8');
  const code = source.replace(/\/\/.*|\/\*[^]*?\*\//g, '');
  assert.doesNotMatch(code, /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch|localStorage|Services)\b/);
  assert.doesNotMatch(code, /\/decision\b|decisionModel|runProjectTalk/i);
});
