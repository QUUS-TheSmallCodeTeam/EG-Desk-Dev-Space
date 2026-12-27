// EGDESK_BOARD_MULTI_COLLAB (default off), the screen's pure modules: one Board Thread message to Agents of different engines, with shared material and the
// summaries of the cards open on its Board. No bridge, network, engine or Firefox. Every secret below is made up and put together from pieces.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatComposer from '../overlay/resources/EGDeskChatComposer.sys.mjs';
import * as ThreadMembers from '../overlay/resources/EGDeskThreadMembers.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as CollabView from '../overlay/resources/EGDeskBoardMultiCollabView.sys.mjs';
import { isProtectedFilePath } from '../helper/egdesk-protected-path.mjs';
import { looksSecret } from '../helper/egdesk-secret-text.mjs';
import { isAuthOpaqueOrInvalidUrl, isExplicitlyPublicHost } from '../helper/egdesk-auth-opaque.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const SOL = 'p-sol', MUL = 'p-mul', GARAM = 'p-garam', BOARD = 'board-1';
const profiles = [
  { id: SOL, name: '솔빛', lifecycle: 'active', activeRevision: 1, engine: 'codex' },
  { id: MUL, name: '물결', lifecycle: 'active', activeRevision: 2, engine: 'claude' },
  { id: GARAM, name: '가람', lifecycle: 'active', activeRevision: 1, engine: 'antigravity' },
];
const room = (extra = {}) => ({
  id: 'room-1', clientBindingId: 'room-1', type: 'group', title: '견적 회의', engineId: 'codex', boundBoardId: BOARD,
  participants: ['나', '솔빛', '물결', '가람'],
  participantRoles: { 나: 'owner', 솔빛: 'member', 물결: 'member', 가람: 'member' },
  participantAgents: { 솔빛: { profileId: SOL, avatar: null }, 물결: { profileId: MUL, avatar: null }, 가람: { profileId: GARAM, avatar: null } },
  messages: [], inputSources: [], briefingInputs: [], ...extra,
});
const ALL = '@솔빛 @물결 @가람 이 견적서 비교해 줘';
const fileCapture = { ...InputContext.captureAttachment({ id: 'src-1', kind: 'file', label: '견적서_하늘테크.pdf', sourceRef: { path: '/work/견적서_하늘테크.pdf', viewId: 'egd-file-card-1' } }, null, 1000), pickedFileId: 'pick-1' };
const pageCapture = InputContext.captureAttachment({ id: 'src-2', kind: 'browser', label: '단가 비교표', sourceRef: { uri: 'https://example.com/price', viewId: 'egd-browser-1' } },
  { sourceId: 'src-2', capturedAt: 1001, content: { text: '단가 1,000원', mime: 'text/plain', truncated: false, boundary: { kind: 'page' } } }, 1001);
const cards = [
  { cardId: 'card-1', kind: 'file', title: '견적서_하늘테크.pdf', status: '읽기 전용', projectId: 'proj-1' },
  { cardId: 'card-2', kind: 'browser', title: '단가 비교표', status: '열림', host: 'example.com' },
  { cardId: 'card-3', kind: 'widget', title: '비교 행렬', status: '열림', widgetType: 'matrix' },
];
const ON = { boardMultiCollab: true, profiles };
const request = (extra = {}) => ({ message: ALL, requestId: 'req-1', clientThreadId: 'room-1', profileEnabled: false, model: 'gpt-x', ...extra });
const member = n => `req-1~${String(n).repeat(16)}`;

test('hygiene: the new module names nothing of a page, a timer or the network', () => {
  const source = read('../overlay/resources/EGDeskBoardMultiCollabView.sys.mjs');
  assert.doesNotMatch(source.replace(/\/\/.*|\/\*[^]*?\*\//g, ''), /(?<![.\w-])(queueMicrotask|setTimeout|clearTimeout|requestAnimationFrame|structuredClone|document|window|fetch)\b/);
  assert.doesNotMatch(source, /innerHTML|outerHTML|insertAdjacentHTML|\beval\b|new Function/);
  for (const file of ['EGDeskBoardMultiCollabView', 'EGDeskBoardThread', 'EGDeskBoardConsent']) assert.doesNotMatch(read(`../overlay/resources/${file}.sys.mjs`), /from '(?!\.\/EGDesk)/, file);
});

// ── EGDeskBoardThread ──

test('off: the delivery is version 1 with its eight keys, shared material stays refused, a Claude room calls nobody, and new inputs change nothing', () => {
  const thread = room();
  const intent = BoardThread.boardDeliveryIntent(thread, ALL, { profiles });
  assert.deepEqual(Object.keys(intent.expectedBoardDelivery), ['version', 'clientThreadId', 'engine', 'route', 'reason', 'leadProfileId', 'recipientIds', 'roster']);
  assert.equal(intent.expectedBoardDelivery.version, 1);
  assert.deepEqual(intent.recipients.map(row => row.engine), ['codex', 'codex', 'codex'], 'without the switch every recipient is on the room\'s engine');
  for (const off of [undefined, false, 'on', 1]) {
    assert.deepEqual(BoardThread.boardDeliveryIntent(thread, ALL, { profiles, boardMultiCollab: off, boardCards: cards, boardAttachments: [fileCapture] }), intent, String(off));
    assert.equal(BoardThread.boardDeliveryIntent(thread, ALL, { profiles, boardMultiCollab: off, attachments: [{ kind: 'file', label: 'a.pdf' }] }).code, 'BOARD_CONTEXT_SCOPE');
    assert.equal(BoardThread.boardDeliveryIntent(thread, '@물결 봐 줘', { profiles, boardMultiCollab: off, contextSnapshotIds: ['s'] }).code, 'BOARD_CONTEXT_SCOPE');
    assert.equal(BoardThread.boardDeliveryIntent(room({ engineId: 'claude' }), '@물결 봐 줘', { profiles, boardMultiCollab: off, claudeBoard: false }).code, 'BOARD_ENGINE_UNSUPPORTED');
  }
  const plan = BoardThread.boardSendPlan(thread, request({ boardCards: cards, boardAttachments: [fileCapture] }), { profiles });
  assert.deepEqual(plan.body, BoardThread.boardSendPlan(thread, request(), { profiles }).body);
  for (const key of ['boardCards', 'boardAttachments']) assert.ok(!(key in plan.body), key);
  assert.deepEqual(BoardThread.boardTurnFields({ boardCards: cards, boardAttachments: [], multiBatchId: 'm', referencedTalk: {} }), {}, 'the bridge shares this list');
});

test('on: three Agents of three engines get the material and the open cards in one delivery, version 2 with ten keys', () => {
  const thread = room();
  const options = { ...ON, attachments: [{ kind: 'file', label: '견적서_하늘테크.pdf' }], selectedResources: [{ kind: 'file', label: '견적서_하늘테크.pdf' }], boardCards: cards };
  const intent = BoardThread.boardDeliveryIntent(thread, ALL, options);
  assert.deepEqual([intent.ok, intent.code, intent.error], [true, null, null]);
  assert.deepEqual(intent.recipients.map(row => [row.label, row.engine]), [['솔빛', 'codex'], ['물결', 'claude'], ['가람', 'antigravity']]);
  assert.deepEqual(intent.expectedBoardDelivery, {
    version: 2, clientThreadId: 'room-1', engine: 'codex', route: 'board', reason: 'mentions', leadProfileId: null, recipientIds: [SOL, MUL, GARAM],
    roster: BoardThread.boardRosterIdentity(BoardThread.boardStoreMembers(thread)),
    recipientEngines: [[SOL, 'codex'], [MUL, 'claude'], [GARAM, 'antigravity']], sharedCardIds: ['card-1', 'card-2', 'card-3'],
  });
  const plan = BoardThread.boardSendPlan(thread, request({ boardAttachments: [fileCapture, pageCapture], boardCards: cards }), { ...options, intent });
  assert.equal(plan.path, '/chat/board/send');
  assert.deepEqual(plan.body.boardAttachments, [fileCapture, pageCapture]);
  assert.deepEqual(plan.body.boardCards, cards);
  assert.deepEqual(plan.body.expectedBoardDelivery.sharedCardIds, plan.body.boardCards.map(card => card.cardId));
  assert.deepEqual([plan.body.engineId, plan.mentioned], ['codex', [SOL, MUL, GARAM]]);
  assert.notEqual(plan.body.boardAttachments[0].sourceRef, fileCapture.sourceRef, 'the body keeps no live object');
  assert.deepEqual(JSON.parse(JSON.stringify(plan.body)), plan.body);
  // A card taken off the list after the preview is a different delivery.
  assert.deepEqual(BoardThread.boardSendPlan(thread, request({ boardAttachments: [fileCapture], boardCards: cards.slice(1) }), { ...options, intent }), { error: 'BOARD_DELIVERY_CHANGED' });
});

test('on: an engine is the Agent\'s own, else the one it already answered with here, else the room\'s; no other engine is made up', () => {
  const plain = profiles.map(profile => ({ ...profile, engine: null }));
  const engines = (thread, extra) => BoardThread.boardDeliveryIntent(thread, ALL, { ...ON, ...extra }).expectedBoardDelivery.recipientEngines.map(row => row[1]);
  assert.deepEqual(engines(room({ engineId: 'claude' }), { profiles: plain }), ['claude', 'claude', 'claude']);
  assert.deepEqual(engines(room({ boardRoutes: { [MUL]: { status: 'completed', engineId: 'claude' }, [GARAM]: { status: 'failed', engineId: 'antigravity' }, [SOL]: { status: 'started', engineId: 'made-up' } } }), { profiles: plain }),
    ['codex', 'claude', 'codex'], 'a refused Agent never answered');
  assert.deepEqual(engines(room(), { profiles: profiles.map(profile => ({ ...profile, engine: 'gemini' })) }), ['codex', 'codex', 'codex']);
  assert.deepEqual(engines(room(), { profiles: null }), ['codex', 'codex', 'codex']);
  // A Claude room calls Agents without the other switch, and its Lead answers on the Lead's own engine.
  const lead = BoardThread.boardDeliveryIntent(room({ engineId: 'claude' }), '정리해 줘', { ...ON, claudeBoard: false, profileEnabled: true, profileId: GARAM });
  assert.deepEqual([lead.ok, lead.reason, lead.expectedBoardDelivery.version, lead.expectedBoardDelivery.recipientEngines], [true, 'lead', 2, [[GARAM, 'antigravity']]]);
});

test('on: a message that only the room\'s own engine answers keeps the ordinary send and its version 1; browser control stays with one Agent', () => {
  const intent = BoardThread.boardDeliveryIntent(room(), '그냥 질문', { ...ON, boardCards: cards });
  assert.deepEqual([intent.ok, intent.route, intent.expectedBoardDelivery.version, Object.keys(intent.expectedBoardDelivery).length], [true, 'room', 1, 8]);
  assert.equal(BoardThread.boardSendPlan(room(), request({ message: '그냥 질문', boardCards: cards }), ON), null);
  assert.equal(BoardThread.boardDeliveryIntent(room(), ALL, { ...ON, executionPolicy: { mode: 'browserBounded' } }).code, 'BOARD_BROWSER_BOUNDED');
  assert.equal(BoardThread.boardDeliveryIntent(room(), ALL, { ...ON, stateless: true }).code, 'BOARD_STATELESS_UNSUPPORTED');
  assert.equal(BoardThread.boardDeliveryIntent(room(), '@솔빛 @Claude', ON).code, 'BOARD_UNRESOLVED_ADDRESS', 'the plain engine of another room is still nobody here');
  assert.equal(BoardThread.boardDeliveryIntent(room(), ALL, { ...ON, supportsBoardDelivery: false }).code, 'BOARD_DELIVERY_UNAVAILABLE');
});

test('on: picked material is never left out quietly, and the room\'s own captures go to nobody else', () => {
  const thread = room(), send = (extra, options = {}) => BoardThread.boardSendPlan(thread, request(extra), { ...ON, ...options });
  assert.deepEqual(send({}, { attachments: [{ kind: 'file', label: 'a.pdf' }] }), { error: 'BOARD_CONTEXT_SCOPE' }, 'picked in the composer, but no capture came with the message');
  assert.deepEqual(send({ contextSnapshotIds: ['snapshot'] }), { error: 'BOARD_CONTEXT_SCOPE' }, 'a capture belongs to the account and conversation it was made in');
  assert.deepEqual(send({ contextSnapshotIds: ['snapshot'], boardAttachments: [fileCapture] }), { error: 'BOARD_CONTEXT_SCOPE' });
  const shared = send({ boardAttachments: [fileCapture], contextSnapshotIds: [], expectedContextScope: { engineId: 'codex' }, contextCapabilities: { read: true }, contextResolution: { resolutionId: 'x', chosen: ['src-1'] },
    engineProfileId: 'codex-work0001', pictures: [{ pictureId: 'pic', name: 'a.png' }] });
  for (const key of ['contextSnapshotIds', 'expectedContextScope', 'contextCapabilities', 'contextResolution', 'attachments', 'selectedSources', 'engineProfileId']) assert.ok(!(key in shared.body), key);
  assert.deepEqual(shared.body.pictures, [{ pictureId: 'pic', name: 'a.png' }]);
  // Captures handed over under the older name are the same captures; a picture is part of the words.
  assert.deepEqual(send({ attachments: [fileCapture, { kind: 'picture', id: 'pic' }] }).body.boardAttachments, [fileCapture]);
  // The room's one Lead keeps the path it has.
  const lead = BoardThread.boardSendPlan(thread, request({ message: '정리해 줘', profileEnabled: true, profileId: SOL, contextSnapshotIds: ['snapshot'], contextCapabilities: { read: true }, engineProfileId: 'codex-work0001' }), ON);
  assert.deepEqual([lead.body.contextSnapshotIds, lead.body.contextCapabilities, lead.body.engineProfileId, lead.body.expectedBoardDelivery.version], [['snapshot'], { read: true }, 'codex-work0001', 2]);
  assert.ok(!('boardAttachments' in lead.body) && !('boardCards' in lead.body));
});

test('on: a wrong shape stops the message before it leaves', () => {
  const thread = room(), code = extra => BoardThread.boardDeliveryIntent(thread, ALL, { ...ON, ...extra }).code;
  for (const boardAttachments of [{}, 'x', [null], [{ ...fileCapture, sourceRef: null }], [{ ...fileCapture, captureScope: undefined }], [{ ...fileCapture, id: '' }], [{ ...fileCapture, label: 3 }], [{ kind: 'file', label: 'raw', selectedByUser: true }],
    [{ ...pageCapture, content: { text: 1 } }], [{ ...pageCapture, content: undefined }], [{ ...fileCapture, extra: 1 }], [{ ...fileCapture, pickedFileId: 7 }], ...['evil', 'picture', 'tool-output', 'board-element', 'File'].map(kind => [{ ...pageCapture, kind }]), Array.from({ length: 17 }, () => fileCapture)]) assert.equal(code({ boardAttachments }), 'INVALID_BOARD_ATTACHMENTS', JSON.stringify(boardAttachments)?.slice(0, 80));
  const circular = { ...fileCapture, managedFileView: {} };
  circular.managedFileView.self = circular;
  assert.equal(code({ boardAttachments: [circular] }), 'INVALID_BOARD_ATTACHMENTS');
  const [file, page, widget] = cards;
  for (const boardCards of [{}, 'x', [null], [{ ...file, path: '/work/a' }], [{ ...file, kind: 'chat' }], [{ ...file, title: '' }], [{ ...file, title: 'x'.repeat(81) }], [{ ...file, status: 'x'.repeat(41) }], [{ ...file, cardId: '' }], [file, file],
    [{ ...page, host: 'example.com/path?q=1' }], [{ ...file, host: 'example.com' }], [{ ...page, projectId: 'proj-1' }], [{ ...file, status: `${'비밀'}번호: Abc1234!` }], [{ ...page, widgetType: 'matrix' }], [{ ...widget, projectId: 'proj-1' }], [{ ...file, title: `${'비밀'}번호: Abc1234!` }],
    Array.from({ length: 13 }, (_, n) => ({ ...file, cardId: `card-${n}` }))]) assert.equal(code({ boardCards }), 'INVALID_BOARD_CARDS', JSON.stringify(boardCards).slice(0, 90));
  for (const nothing of [undefined, null, []]) {
    assert.equal(code({ boardCards: nothing, boardAttachments: nothing }), null);
    const { body } = BoardThread.boardSendPlan(thread, request({ boardCards: nothing, boardAttachments: nothing }), ON);
    assert.ok(!('boardCards' in body) && !('boardAttachments' in body));
    assert.deepEqual(body.expectedBoardDelivery.sharedCardIds, []);
  }
  const unbound = BoardThread.boardDeliveryIntent(room({ boundBoardId: null }), ALL, { ...ON, boardCards: cards });
  assert.deepEqual([unbound.ok, unbound.code, unbound.error, unbound.expectedBoardDelivery], [false, 'BOARD_CARDS_BIND_REQUIRED', '보드를 먼저 묶으면 그 보드의 열린 카드 요약을 함께 보낼 수 있습니다.', null]);
});

test('the nine refusals say what the bridge says, word for word', () => {
  const words = {
    BOARD_MEMBER_ENGINE_DRIFT: '이 Agent의 엔진 설정이 이 보드 방의 이전 답변과 달라 보내지 않았습니다. 새 보드 대화를 열거나 Agent 엔진을 원래대로 맞춰 주세요.',
    BOARD_ATTACHMENT_ACCESS_DENIED: '이 Agent에게 맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다.',
    BOARD_ATTACHMENT_CEILING_DENIED: '이 Agent의 도구 제한 때문에 첨부한 자료를 볼 수 없어 보내지 않았습니다.',
    BOARD_ATTACHMENT_OPAQUE: '로그인이나 사생활 보호 화면은 보드 대화에 첨부할 수 없습니다.',
    BOARD_CARDS_BIND_REQUIRED: '보드를 먼저 묶으면 그 보드의 열린 카드 요약을 함께 보낼 수 있습니다.',
    BOARD_CHAIN_LIMIT: '한 번에 최대 6명까지 차례로 답할 수 있습니다. 나머지는 다시 @로 불러 주세요.',
    BOARD_CHAIN_STOPPED: '중지 요청으로 아직 시작하지 않은 멤버의 차례를 취소했습니다.',
    INVALID_BOARD_CARDS: '열린 카드 요약 형식이 올바르지 않아 보내지 않았습니다.',
    INVALID_BOARD_ATTACHMENTS: '보드 첨부 자료 형식이 올바르지 않아 보내지 않았습니다.',
  };
  for (const [code, text] of Object.entries(words)) assert.equal(BoardThread.boardSendErrorText(code), text);
  assert.equal(BoardThread.boardMultiCollabEnabled({ capabilities: { boardMultiCollab: true } }), true);
  for (const state of [null, {}, { capabilities: {} }, { capabilities: { boardMultiCollab: 'on' } }]) assert.equal(BoardThread.boardMultiCollabEnabled(state), false);
});

const answer = { accepted: true, requestId: 'req-1', clientThreadId: 'room-1', recipients: [
  { profileId: SOL, label: '솔빛', reason: 'mentioned', clientThreadId: 'board-member:s', requestId: member(1), status: 'started', conversationId: 'c-1', runId: 'r-1', engineId: 'codex' },
  { profileId: MUL, label: '물결', reason: 'mentioned', clientThreadId: 'board-member:m', requestId: member(2), status: 'failed', code: 'PROJECT_WITHDRAWN', error: 'This project was withdrawn from this Agent', engineId: 'claude',
    deniedAttachments: [{ label: '내부원가표.xlsx', code: 'PROJECT_WITHDRAWN', path: '/work/secret' }, null, { label: 3 }] },
  { profileId: GARAM, label: '가람', reason: 'mentioned', clientThreadId: 'board-member:g', requestId: member(3), status: 'deferred', code: 'BOARD_PEER_TURN_WAIT', engineId: 'antigravity' },
] };

test('an answer keeps each Agent\'s engine and what it could not have; a refusal names the files', () => {
  const { routes, members, lead } = BoardThread.boardSendOutcome(answer, 'req-1', { now: 5 });
  assert.deepEqual(Object.values(routes).map(route => route.engineId), ['codex', 'claude', 'antigravity']);
  assert.deepEqual(routes[MUL].deniedAttachments, [{ label: '내부원가표.xlsx', code: 'PROJECT_WITHDRAWN' }]);
  assert.ok(!('deniedAttachments' in routes[SOL]));
  assert.deepEqual([lead, members.map(row => row.engineId)], [null, ['codex']]);
  const led = BoardThread.boardSendOutcome({ ...answer, recipients: [{ ...answer.recipients[0], requestId: 'req-1', clientThreadId: 'room-1' }] }, 'req-1');
  assert.equal(led.lead.engineId, 'codex');
  assert.equal(BoardThread.boardRefusalReason(answer.recipients[1]), '회수된 프로젝트 자료가 포함돼 보내지 않았습니다: 내부원가표.xlsx');
  assert.equal(BoardThread.boardRefusalReason({ code: 'BOARD_ATTACHMENT_ACCESS_DENIED', deniedAttachments: ['가', '나', '다', '라'].map(name => ({ label: `${name}.pdf`, code: 'BOARD_ATTACHMENT_ACCESS_DENIED' })) }),
    '이 Agent에게 맡기지 않은 프로젝트 파일이 포함돼 보내지 않았습니다: 가.pdf, 나.pdf, 다.pdf 외 1개');
  // An answer of an older bridge has neither field, and nothing is added to it.
  const older = BoardThread.boardSendOutcome({ ...answer, recipients: answer.recipients.map(({ engineId: _e, deniedAttachments: _d, ...row }) => row) }, 'req-1', { now: 5 });
  assert.deepEqual(Object.keys(older.routes[MUL]), ['status', 'reason', 'requestId', 'code', 'at']);
  assert.equal(BoardThread.boardRefusalReason({ code: 'PROJECT_WITHDRAWN', error: 'This project was withdrawn from this Agent' }), null, 'as before');
  assert.equal(BoardThread.boardSendOutcome({ ...answer, recipients: [{ ...answer.recipients[2], engineId: 'made-up', status: 'cancelled', code: 'BOARD_CHAIN_STOPPED' }] }, 'req-1', { now: 5 }).routes[GARAM].status, 'cancelled');
});

const waiting = (id, n, engineId, extra = {}) => ({ status: 'deferred', reason: 'mentioned', requestId: member(n), code: 'BOARD_PEER_TURN_WAIT', at: 1, engineId, ...extra });
const chainRoom = (extra = {}) => room({
  boardRoutes: { [SOL]: { status: 'started', reason: 'mentioned', requestId: member(1), code: null, at: 1, engineId: 'codex' }, [MUL]: waiting(MUL, 2, 'claude'), [GARAM]: waiting(GARAM, 3, 'antigravity') },
  boardSubmitNotice: { unknown: false, requestId: 'req-1', text: '접수: 솔빛 · 보류: 물결, 가람', groups: [['접수', ['솔빛']], ['보류', ['물결', '가람']]],
    recipients: [{ profileId: SOL, label: '솔빛', group: '접수' }, { profileId: MUL, label: '물결', group: '보류' }, { profileId: GARAM, label: '가람', group: '보류' }] }, ...extra,
});
const update = (recipients, over = {}) => ({ type: 'chat.event', event: 'board.route.updated', clientThreadId: 'room-1', requestId: 'req-1', details: { roomClientThreadId: 'room-1', requestId: 'req-1', recipients }, ...over });

test('board.route.updated: a member that cannot start leaves 차례 대기 at once, with the reason, and the next ones still wait', () => {
  const before = chainRoom(), frozen = JSON.stringify(before);
  const after = BoardThread.applyBoardRouteUpdate(before, update([{ profileId: MUL, label: '물결', requestId: member(2), status: 'failed', engineId: 'claude', code: 'BOARD_ATTACHMENT_CEILING_DENIED', deniedAttachments: [{ label: '단가 비교표', code: 'BOARD_ATTACHMENT_CEILING_DENIED' }] }]), { now: 9 });
  assert.equal(JSON.stringify(before), frozen, 'the room given is not changed');
  assert.deepEqual(after.boardRoutes[MUL], { status: 'failed', reason: 'mentioned', requestId: member(2), code: 'BOARD_ATTACHMENT_CEILING_DENIED', at: 9, engineId: 'claude', deniedAttachments: [{ label: '단가 비교표', code: 'BOARD_ATTACHMENT_CEILING_DENIED' }] });
  assert.equal(after.boardSubmitNotice.text, '접수: 솔빛 · 거절: 물결 (이 Agent의 도구 제한 때문에 첨부한 자료를 볼 수 없어 보내지 않았습니다: 단가 비교표) · 보류: 가람');
  assert.deepEqual(after.boardSubmitNotice.groups, [['접수', ['솔빛']], ['거절', ['물결']], ['보류', ['가람']]]);
  assert.deepEqual(BoardThread.boardMemberState(MUL, { routes: after.boardRoutes }), { kind: 'blocked', label: '막힘' });
  assert.deepEqual(BoardThread.boardMemberState(GARAM, { routes: after.boardRoutes }), { kind: 'waiting', label: '차례 대기' });
  // The last one starts: only the refusal is left to say, and the helper used for a late start still understands the notice.
  const started = BoardThread.applyBoardRouteUpdate(after, update([{ profileId: GARAM, requestId: member(3), status: 'started', engineId: 'antigravity', code: null }]), { now: 10 });
  assert.match(started.boardSubmitNotice.text, /^접수: 솔빛, 가람 · 거절: 물결 \(/);
  assert.match(BoardThread.boardNoticeAfterLateStart(after.boardSubmitNotice, member(3), '가람', GARAM).text, /^접수: 솔빛, 가람 · 거절: 물결 \(/);
});

test('board.route.updated: a stop shows 중지됨 for everyone who had not begun', () => {
  const after = BoardThread.applyBoardRouteUpdate(chainRoom(), update([MUL, GARAM].map((profileId, n) => ({ profileId, requestId: member(n + 2), status: 'cancelled', code: 'BOARD_CHAIN_STOPPED' }))), { now: 9 });
  assert.equal(after.boardSubmitNotice.text, '접수: 솔빛 · 중지됨: 물결, 가람');
  assert.deepEqual([MUL, GARAM].map(id => [after.boardRoutes[id].status, after.boardRoutes[id].code, BoardThread.boardMemberState(id, { routes: after.boardRoutes }).label]),
    [['cancelled', 'BOARD_CHAIN_STOPPED', '중지됨'], ['cancelled', 'BOARD_CHAIN_STOPPED', '중지됨']]);
  assert.equal(BoardThread.boardSendErrorText(after.boardRoutes[MUL].code), '중지 요청으로 아직 시작하지 않은 멤버의 차례를 취소했습니다.');
});

test('board.route.updated: everyone started closes the notice; a seventh Agent is told to be called again', () => {
  const all = BoardThread.applyBoardRouteUpdate(chainRoom(), update([MUL, GARAM].map((profileId, n) => ({ profileId, requestId: member(n + 2), status: 'started' }))));
  assert.equal(all.boardSubmitNotice, null);
  const over = BoardThread.applyBoardRouteUpdate(chainRoom(), update([{ profileId: GARAM, requestId: member(3), status: 'deferred', code: 'BOARD_CHAIN_LIMIT' }]));
  assert.equal(over.boardSubmitNotice.text, '접수: 솔빛 · 보류: 물결 · 인원 초과로 미실행: 가람 · 한 번에 최대 6명까지 차례로 답할 수 있습니다. 나머지는 다시 @로 불러 주세요.');
  assert.deepEqual([MUL, GARAM].map(id => BoardThread.boardMemberState(id, { routes: over.boardRoutes })), [{ kind: 'waiting', label: '차례 대기' }, { kind: 'blocked', label: '인원 초과로 미실행' }]);
  assert.match(BoardThread.boardNoticeAfterLateStart(over.boardSubmitNotice, member(2), '물결', MUL).text, /^접수: 솔빛, 물결 · 인원 초과로 미실행: 가람 · 한 번에 최대 6명까지/);
});

test('board.route.updated: a notice that is gone comes back only for what went wrong; the notice of a newer message is left alone', () => {
  const failed = [{ profileId: MUL, label: '물결', requestId: member(2), status: 'failed', code: 'BOARD_MEMBER_ENGINE_DRIFT' }];
  const back = BoardThread.applyBoardRouteUpdate(chainRoom({ boardSubmitNotice: null }), update(failed));
  assert.equal(back.boardSubmitNotice.text, '거절: 물결 (이 Agent의 엔진 설정이 이 보드 방의 이전 답변과 달라 보내지 않았습니다)');
  assert.equal(BoardThread.applyBoardRouteUpdate(chainRoom({ boardSubmitNotice: null }), update([{ ...failed[0], status: 'started' }])).boardSubmitNotice, null);
  const newer = { unknown: false, requestId: 'req-2', text: '접수: 가람' };
  const kept = BoardThread.applyBoardRouteUpdate(chainRoom({ boardSubmitNotice: newer }), update(failed));
  assert.deepEqual([kept.boardSubmitNotice, kept.boardRoutes[MUL].status], [newer, 'failed']);
  // A notice saved without its list of names is told again from the routes.
  const { recipients: _r, groups: _g, ...bare } = chainRoom().boardSubmitNotice;
  assert.match(BoardThread.applyBoardRouteUpdate(chainRoom({ boardSubmitNotice: bare }), update(failed)).boardSubmitNotice.text, /^접수: 솔빛 · 거절: 물결 \(.+\) · 보류: 가람$/);
});

test('board.route.updated: an Agent that answered before does not jump from 차례 대기 to 완료 when its new turn is told first', () => {
  const runs = [{ runId: 'r-0', requestId: 'req-0~2222222222222222', status: 'completed', board: { profileId: MUL } }];
  const label = thread => BoardThread.boardMemberState(MUL, { runs, routes: thread.boardRoutes }).label;
  const waits = chainRoom(), told = BoardThread.applyBoardRouteUpdate(waits, update([{ profileId: MUL, requestId: member(2), status: 'started', engineId: 'claude' }]));
  assert.deepEqual([label(waits), label(told)], ['차례 대기', '작업 중']);
  const run = { runId: 'r-1', requestId: member(2), status: 'completed', board: { profileId: MUL } };
  assert.equal(BoardThread.boardMemberState(MUL, { runs: [...runs, run], routes: told.boardRoutes }).label, '완료', 'its own run speaks once it is there');
  // The one question the surface asks before it takes a run.started (reconcileLateBoardLead): is this route still waiting for that run?
  const awaits = BoardThread.boardRouteAwaitsRun;
  assert.deepEqual([awaits(waits.boardRoutes[MUL], member(2)), awaits(told.boardRoutes[MUL], member(2)), awaits(told.boardRoutes[MUL], member(3)), awaits(waits.boardRoutes[SOL], member(1))], [true, true, false, false]);
  assert.equal(awaits({ ...told.boardRoutes[MUL], status: 'started', code: null }, member(2)), false, 'what the surface writes when the run begins');
  for (const route of [null, undefined, {}, { status: 'deferred', code: 'BOARD_CHAIN_LIMIT', requestId: 'r' }, { status: 'failed', code: 'BOARD_PEER_TURN_WAIT', requestId: 'r' }]) assert.equal(awaits(route, 'r'), false);
});

test('board.route.updated: another room, another request, an unknown Agent, a replay and broken rows change nothing', () => {
  const before = chainRoom(), row = { profileId: MUL, requestId: member(2), status: 'failed', code: 'X' };
  const same = (event, thread = before) => assert.equal(BoardThread.applyBoardRouteUpdate(thread, event), thread, JSON.stringify(event)?.slice(0, 160));
  same(update([row], { clientThreadId: 'room-2' }));
  same(update([row], { details: { roomClientThreadId: 'room-2', requestId: 'req-1', recipients: [row] } }));
  same(update([row], { details: { roomClientThreadId: 'room-1', requestId: 'req-2', recipients: [row] } }));
  same(update([row], { event: 'run.started' }));
  same(update([{ ...row, requestId: 'req-0~2222222222222222' }]));
  same(update([{ ...row, profileId: 'p-stranger' }]));
  same(update([{ ...row, profileId: '__proto__' }, { ...row, profileId: 'constructor' }, null, 'x', { ...row, status: 'completed' }, { ...row, status: 'toString' }]));
  same(update([{ profileId: SOL, requestId: member(1), status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' }]));
  same(update([{ profileId: SOL, requestId: member(1), status: 'started' }]));
  same(update([{ profileId: MUL, requestId: member(2), status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' }]));
  same(update('x'));
  for (const event of [null, undefined, {}, { event: 'board.route.updated' }]) same(event);
  same(update([row]), { ...before, type: 'dm' });
  assert.equal(BoardThread.applyBoardRouteUpdate(null, update([row])), null);
  const done = chainRoom({ boardRoutes: { ...before.boardRoutes, [MUL]: { ...before.boardRoutes[MUL], status: 'completed', code: null } } });
  same(update([row]), done);
  // What one refusal said is not said again by its replay.
  const once = BoardThread.applyBoardRouteUpdate(before, update([row]));
  same(update([row]), once);
});

test('board.route.updated: an update that beats the answer of the send is kept and replayed; one of another send is not', () => {
  const early = BoardThread.createBoardEarlyEvents({ now: () => 1 });
  early.open('req-1');
  const mine = update([{ profileId: MUL, requestId: member(2), status: 'failed' }]);
  assert.equal(early.hold(mine), true);
  assert.equal(early.hold(update([], { requestId: 'req-2' })), false);
  assert.equal(early.hold({ event: 'run.started', requestId: 'req-1' }), false, 'as before: the Lead\'s own events are not held');
  assert.deepEqual(early.release('req-1'), [mine]);
});

test('the room\'s own Agent called after another one: its news waits in the same line, none of it is dropped, and it is handed back when no answer of the send comes', () => {
  let clock = 0;
  const early = BoardThread.createBoardEarlyEvents({ max: 2, ttlMs: 10, now: () => clock }), news = (event, requestId = 'req-1') => ({ event, requestId, runId: 'r', v: 2 });
  early.open('req-1'); early.open('req-1', { lead: true });
  const all = [news('run.started', member(1)), news('run.started'), news('message.delta'), update([]), news('run.completed')], back = [];
  for (const event of all) { assert.equal(early.hold(event, left => back.push(left)), true, event.event); clock += 20; }
  assert.equal(early.hold(news('run.started', 'req-2'), left => back.push(left)), false);
  assert.equal(early.size('req-1'), 5);
  assert.deepEqual(early.release('req-1'), all, 'in the order they came');
  early.close('req-1');
  assert.deepEqual(back, [], 'what was released is not told twice');
  early.open('req-1', { lead: true });
  for (const event of all) early.hold(event, left => back.push(left));
  early.close('req-1');
  assert.deepEqual([back, early.size('req-1'), early.hold(all[1])], [[all[1], all[2], all[4]], 0, false], 'its own alone: the others are not known without that answer');
  // Without the mark it is as it was: the Lead\'s events are not held, and the line is short.
  early.open('req-1');
  assert.deepEqual([early.hold(all[1]), ...all.slice(0, 1).map(event => early.hold(event))], [false, true]);
  clock += 20;
  assert.deepEqual(early.release('req-1'), []);
});

test('an answer is taken row by row: only what was asked, of whom it was asked, with the engine it was asked with', () => {
  const recipients = [{ profileId: SOL, engine: 'codex' }, { profileId: MUL, engine: 'claude' }, { profileId: GARAM, engine: 'antigravity' }];
  const started = (profileId, n, engineId, over = {}) => ({ profileId, status: 'started', requestId: member(n), clientThreadId: `board-member:${n}`, conversationId: 'c', runId: `r-${n}`, engineId, ...over });
  const good = [started(SOL, 1, 'codex'), { profileId: MUL, status: 'deferred', code: 'BOARD_PEER_TURN_WAIT', requestId: member(2), engineId: 'claude' }, { profileId: GARAM, status: 'failed', code: 'X', requestId: member(3), engineId: 'claude' }];
  const strays = (rows, answer = {}, asked = {}) => [...BoardThread.boardStrayRows({ accepted: true, requestId: 'req-1', clientThreadId: 'room-1', recipients: rows, ...answer }, { requestId: 'req-1', clientThreadId: 'room-1', recipients, ...asked })];
  assert.deepEqual(strays(good), [], 'a refusal may name the engine it was refused for');
  assert.deepEqual(strays(good, { requestId: undefined, clientThreadId: undefined }), []);
  for (const over of [{ engineId: 'claude' }, { requestId: 'req-9~0000000000000001' }, { requestId: 'req-1' }, { requestId: null }, { clientThreadId: 'room-1' }, { clientThreadId: null }]) assert.deepEqual(strays([{ ...good[0], ...over }, ...good.slice(1)]), [SOL], JSON.stringify(over));
  assert.deepEqual(strays([good[0], { ...good[1], engineId: 'codex' }, good[2]]), [MUL], 'waiting on another engine');
  assert.deepEqual(strays([good[0], started('p-stranger', 4, 'codex')]), ['p-stranger']);
  assert.deepEqual(strays([good[0], started(MUL, 1, 'claude')]), [SOL, MUL], 'one request for two');
  assert.deepEqual(strays([good[0], { ...good[0], requestId: member(5) }]), [SOL], 'two rows for one');
  assert.deepEqual([strays(good, { requestId: 'req-2' }), strays(good, { clientThreadId: 'room-2' })], [[SOL, MUL, GARAM], [SOL, MUL, GARAM]]);
  // The room\'s own Agent answers in the room itself, under the message\'s own request.
  const lead = started(MUL, 0, 'claude', { requestId: 'req-1', clientThreadId: 'room-1' });
  assert.deepEqual([strays([lead], {}, { leadProfileId: MUL }), strays([lead]), strays([{ ...lead, clientThreadId: 'board-member:2' }], {}, { leadProfileId: MUL })], [[], [MUL], [MUL]]);
  for (const nothing of [null, {}, { recipients: 'x' }, { recipients: [null, 'x', {}, { profileId: '__proto__' }] }]) assert.deepEqual([...BoardThread.boardStrayRows(nothing, { requestId: 'req-1', clientThreadId: 'room-1', recipients })], []);
});

test('a row in the bridge\'s own form has to name the conversation and the request of its own Agent in this room', () => {
  const sha256Hex = text => createHash('sha256').update(text).digest('hex');
  const place = (profileId, room = 'room-1') => `board-member:${sha256Hex(`${room}\0${profileId}`).slice(0, 40)}`, asked = profileId => `req-1~${sha256Hex(profileId).slice(0, 16)}`;
  assert.deepEqual([BoardThread.boardMemberThreadName('room-1', SOL, sha256Hex), BoardThread.boardMemberRequestName('req-1', SOL, sha256Hex)], [place(SOL), asked(SOL)]);
  const recipients = [{ profileId: SOL, engine: 'codex' }, { profileId: MUL, engine: 'claude' }];
  const row = (profileId, engineId, over = {}) => ({ profileId, status: 'started', requestId: asked(profileId), clientThreadId: place(profileId), conversationId: 'c', runId: `r-${profileId}`, engineId, ...over });
  const strays = (rows, more = {}) => [...BoardThread.boardStrayRows({ requestId: 'req-1', clientThreadId: 'room-1', recipients: rows }, { requestId: 'req-1', clientThreadId: 'room-1', recipients, sha256Hex, ...more })];
  const waits = { status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' }, sol = row(SOL, 'codex');
  for (const right of [row(MUL, 'claude'), row(MUL, 'claude', waits), row(MUL, 'claude', { ...waits, clientThreadId: undefined, requestId: undefined }), row(MUL, 'codex', { status: 'failed', code: 'X' })]) assert.deepEqual(strays([sol, right]), [], JSON.stringify(right));
  for (const over of [{ clientThreadId: place(MUL, 'room-2') }, { clientThreadId: place(GARAM) }, { clientThreadId: 'board-member:short' }, { requestId: asked(GARAM) }, { requestId: 'req-1~00000000000000aa' }, { clientThreadId: 'board-member:made-up', requestId: asked(SOL) }]) for (const status of [{}, waits])
    assert.deepEqual(strays([row(MUL, 'claude', { ...status, ...over })]), [MUL], JSON.stringify([status, over]));
  for (const clientThreadId of ['room-1', 'room-2']) assert.deepEqual(strays([sol, row(MUL, 'claude', { ...waits, clientThreadId })]), [MUL], 'a member that waits for its turn does not wait in the room itself');
  assert.deepEqual(strays([{ ...sol, clientThreadId: 'board-member:x' }, row(MUL, 'claude', { clientThreadId: 'board-member:x' })]), [SOL, MUL], 'one conversation for two');
  // The room's own Agent answers in the room, under the message's own request, begun or waiting.
  const lead = over => strays([sol, row(MUL, 'claude', { requestId: 'req-1', clientThreadId: 'room-1', ...over })], { leadProfileId: MUL });
  assert.deepEqual([lead(), lead(waits), lead({ ...waits, clientThreadId: place(MUL) }), lead({ clientThreadId: place(MUL) })], [[], [], [MUL], [MUL]]);
  // A later start is asked the same.
  const held = { type: 'group', clientBindingId: 'room-1', boardRoutes: { [MUL]: { status: 'deferred', code: 'BOARD_PEER_TURN_WAIT', requestId: asked(MUL), engineId: 'claude' } } };
  const late = clientThreadId => BoardThread.lateBoardMemberStart({ event: 'run.started', requestId: asked(MUL), clientThreadId, conversationId: 'c', runId: 'r', engineId: 'claude', details: { board: { profileId: MUL, roomClientThreadId: 'room-1' } } }, [held], thread => thread.clientBindingId, { boardMultiCollab: true, sha256Hex });
  assert.deepEqual([late(place(MUL))?.row.profileId, late(place(MUL, 'room-2')), late(place(SOL)), late('board-member:short')], [MUL, null, null, null]);
});

test('board.route.updated: nobody knows whether it was taken, told in the same words as the answer of a send, and only something known comes after it', () => {
  const row = { profileId: MUL, label: '물결', requestId: member(2), engineId: 'claude' };
  for (const said of [{ status: 'failed', dispatchStatus: 'unknown' }, { status: 'failed', resumeRequired: true }, { status: 'unknown' }, { status: 'failed', code: 'X', dispatchStatus: 'unknown', resumeRequired: true }]) {
    const facts = ['dispatchStatus', 'resumeRequired'].filter(key => key in said);
    const after = BoardThread.applyBoardRouteUpdate(chainRoom(), update([{ ...row, ...said }]), { now: 9 }), route = after.boardRoutes[MUL];
    const once = BoardThread.boardSendOutcome({ accepted: true, clientThreadId: 'room-1', recipients: [{ ...row, reason: 'mentioned', ...said }] }, 'req-1', { now: 9 }).routes[MUL];
    assert.deepEqual([route, facts.map(key => route[key])], [{ ...once }, facts.map(key => said[key])], JSON.stringify(said));
    assert.deepEqual([after.boardSubmitNotice.text, after.boardSubmitNotice.unknown], ['접수: 솔빛 · 접수 미확인: 물결 · 보류: 가람 · 같은 요청을 다시 보내기 전에 활동 기록을 확인하세요.', true]);
    assert.deepEqual(BoardThread.boardMemberState(MUL, { routes: after.boardRoutes }), { kind: 'waiting', label: '접수 미확인' });
    for (const old of [{ status: 'deferred', code: 'BOARD_PEER_TURN_WAIT' }, said]) assert.equal(BoardThread.applyBoardRouteUpdate(after, update([{ ...row, ...old }])), after, 'no way back');
    for (const status of ['started', 'failed', 'cancelled']) {
      const known = BoardThread.applyBoardRouteUpdate(after, update([{ ...row, status }]), { now: 10 });
      assert.deepEqual([known.boardRoutes[MUL].status, 'dispatchStatus' in known.boardRoutes[MUL], 'resumeRequired' in known.boardRoutes[MUL], known.boardSubmitNotice.unknown], [status, false, false, false]);
    }
  }
  // It was told to have started, and no run of it ever came.
  const told = BoardThread.applyBoardRouteUpdate(chainRoom(), update([{ ...row, status: 'started' }]));
  assert.equal(BoardThread.applyBoardRouteUpdate(told, update([{ ...row, status: 'failed', dispatchStatus: 'unknown' }])).boardRoutes[MUL].status, 'unknown');
  const begun = { ...told, boardRoutes: { ...told.boardRoutes, [MUL]: { ...told.boardRoutes[MUL], code: null } } };
  assert.equal(BoardThread.applyBoardRouteUpdate(begun, update([{ ...row, status: 'failed', dispatchStatus: 'unknown' }])), begun, 'its run is here');
});

test('whose word the cards go on, and the Board they were seen on, stand beside them and nowhere else', () => {
  const thread = room(), sent = extra => BoardThread.boardSendPlan(thread, request({ boardCards: cards, ...extra }), ON).body;
  assert.deepEqual([['boardCardsSource', 'boardCardsBoardId'].filter(key => key in sent({})), sent({ boardCardsSource: 'board-consent', boardCardsBoardId: 'board-1' }).boardCardsSource, sent({ boardCardsSource: 'one-shot', boardCardsBoardId: 'board-1' }).boardCardsBoardId], [[], 'board-consent', 'board-1']);
  for (const extra of [{ boardCards: [] }, { boardCards: null }, { boardCardsSource: 'always', boardCardsBoardId: 7 }]) assert.deepEqual(Object.keys(sent({ boardCardsSource: 'one-shot', boardCardsBoardId: 'board-1', ...extra })).filter(key => key.startsWith('boardCards') && key !== 'boardCards'), []);
  assert.deepEqual(sent({ boardCardsSource: 'one-shot', boardCardsBoardId: 'board-1' }).expectedBoardDelivery, sent({}).expectedBoardDelivery);
  assert.deepEqual(BoardThread.boardSendPlan(thread, request({ boardCards: cards, boardCardsSource: 'one-shot', boardCardsBoardId: 'board-1' }), { profiles }).body, BoardThread.boardSendPlan(thread, request(), { profiles }).body, 'off: none of it');
});

test('each thing that could not go stands under the reason it was refused for, without a secret or a mark that turns the line around', () => {
  const said = (code, items, error = 'internal words') => BoardThread.boardRefusalReason({ code, error, deniedAttachments: items.map(([label, own]) => ({ label, ...(own && { code: own }) })) });
  assert.equal(said('SOURCE_CHANGED', [['가.txt', 'SOURCE_CHANGED'], ['나.txt', 'FILE_TOO_LARGE'], ['다.txt'], ['라.txt', 'FILE_TOO_LARGE']]), '붙인 뒤에 파일이 바뀌어 보내지 않았습니다: 가.txt, 다.txt / 붙인 파일이 너무 커서 보내지 않았습니다: 나.txt, 라.txt');
  assert.equal(said('MADE_UP', [['가.txt', 'MADE_UP'], ['나.txt', 'constructor'], ['다.txt', 'OTHER'], ['라.txt', 'OTHER']]), '이 자료를 보낼 수 없어요: 가.txt, 나.txt, 다.txt 외 1개');
  assert.equal(said('DOC_ENCRYPTED', [['가.docx', 'DOC_ENCRYPTED']], '암호가 걸린 문서라서 열 수 없습니다. 암호를 푼 뒤 다시 열어 주세요.'), '암호가 걸린 문서라서 열 수 없습니다: 가.docx', 'the bridge\'s own Korean sentence, where it has one');
  assert.doesNotMatch(said('MADE_UP', [[`sk-proj-${'a1'.repeat(12)}\u202efdp.txt`, 'MADE_UP']]), /a1a1|\u202e|MADE_UP|internal/);
  assert.equal(said('MADE_UP', [['\u202e', 'MADE_UP']]), null, 'no name is left: nothing is made up');
});

test('a later start is matched for a member and for the Lead, on every engine, whichever of its two events comes first', () => {
  const bindingOf = thread => thread.clientBindingId;
  const start = (profileId, requestId, clientThreadId, engineId, over = {}) => ({ event: 'run.started', requestId, clientThreadId, conversationId: 'c', runId: 'r', engineId,
    details: { board: { profileId, label: '물결', reason: 'mentioned', roomClientThreadId: 'room-1' } }, ...over });
  for (const [profileId, n, engineId] of [[MUL, 2, 'claude'], [GARAM, 3, 'antigravity']]) {
    const thread = chainRoom(), event = start(profileId, member(n), `board-member:${n}`, engineId);
    const late = BoardThread.lateBoardMemberStart(event, [thread], bindingOf, { boardMultiCollab: true });
    assert.deepEqual([late.room, late.row.profileId, late.row.engineId, late.row.requestId, late.row.lead], [thread, profileId, engineId, member(n), undefined]);
    const told = BoardThread.applyBoardRouteUpdate(thread, update([{ profileId, requestId: member(n), status: 'started', engineId }]));
    assert.equal(BoardThread.lateBoardMemberStart(event, [told], bindingOf, { boardMultiCollab: true }).row.profileId, profileId, 'the route update came first');
    // What the surface writes when the run begins (acceptLateBoardMember): the same start told again is no second start.
    const begun = { ...told, boardRoutes: { ...told.boardRoutes, [profileId]: { ...told.boardRoutes[profileId], status: 'started', code: null, at: 9 } } };
    assert.equal(BoardThread.lateBoardMemberStart(event, [begun], bindingOf, { boardMultiCollab: true }), null, 'a replayed start');
  }
  // On another engine than the one it waits with, or none, it is not its start.
  for (const engineId of ['codex', undefined]) assert.equal(BoardThread.lateBoardMemberStart(start(MUL, member(2), 'board-member:2', engineId), [chainRoom()], bindingOf, { boardMultiCollab: true }), null);
  // The Lead named second waits under the message's own request, in the room's own conversation.
  const led = chainRoom({ agentProfileId: MUL, profileEnabled: true });
  led.boardRoutes[MUL] = { ...waiting(MUL, 2, 'claude'), requestId: 'req-1', reason: 'mentioned' };
  const leadStart = start(MUL, 'req-1', 'room-1', 'claude');
  const late = BoardThread.lateBoardMemberStart(leadStart, [led], bindingOf, { boardMultiCollab: true });
  assert.deepEqual([late.row.lead, late.row.engineId, late.row.clientThreadId], [true, 'claude', 'room-1']);
  assert.equal(BoardThread.lateBoardMemberStart(leadStart, [led], bindingOf), null, 'off: the Lead is told apart elsewhere, as before');
  assert.equal(BoardThread.lateBoardMemberStart(start(MUL, member(2), 'room-1', 'claude'), [chainRoom()], bindingOf, { boardMultiCollab: true }), null, 'a member never starts in the room\'s own conversation');
  assert.equal(BoardThread.lateBoardMemberStart(start(MUL, 'req-1', 'room-2', 'claude'), [led], bindingOf, { boardMultiCollab: true }), null);
  assert.equal(BoardThread.applyBoardRouteUpdate(led, update([{ profileId: MUL, requestId: 'req-1', status: 'failed', code: 'X' }])).boardRoutes[MUL].status, 'failed');
  assert.equal(BoardThread.lateBoardMemberStart(start(SOL, member(1), 'board-member:1', 'codex'), [chainRoom()], bindingOf, { boardMultiCollab: true }), null, 'it already began');
});

// ── EGDeskBoardConsent ──

test('consent off: the same three choices, the same words, and evidenceRead cannot be saved or read', () => {
  assert.deepEqual(BoardConsent.BOARD_CONSENT_ENABLEABLE, ['nunchiBrowser', 'decisionFirst', 'pastSpeech']);
  assert.equal(BoardConsent.enableableFeatures(), BoardConsent.BOARD_CONSENT_ENABLEABLE);
  assert.equal(BoardConsent.enableableFeatures(false, { multiCollab: 'on' }), BoardConsent.BOARD_CONSENT_ENABLEABLE);
  assert.equal(BoardConsent.BOARD_CONSENT_FEATURES.evidenceRead.on, false);
  assert.deepEqual(Object.keys(BoardConsent.BOARD_CONSENT_TEXT.labels), ['nunchiBrowser', 'decisionFirst', 'pastSpeech']);
  const body = { agenda: { consent: { features: ['evidenceRead', 'pastSpeech'], grantedAt: 1 } } };
  assert.deepEqual(BoardConsent.consentFeaturesOf(body), ['pastSpeech']);
  assert.equal(BoardConsent.boardConsentAllows(body, 'evidenceRead'), false);
  assert.equal(BoardConsent.setConsentFeature({ agenda: {} }, 'evidenceRead', true, 5).reason, 'invalid');
});

test('consent on: evidenceRead is a Board choice that is saved, read, taken back, and leaves nothing behind', () => {
  const on = { multiCollab: true };
  assert.deepEqual(BoardConsent.BOARD_MULTI_COLLAB_CONSENT_FEATURES, ['evidenceRead']);
  assert.deepEqual(BoardConsent.enableableFeatures(false, on), ['nunchiBrowser', 'decisionFirst', 'pastSpeech', 'evidenceRead']);
  assert.deepEqual(BoardConsent.enableableFeatures(true, on), BoardConsent.BOARD_CONSENT_ORDER);
  const body = { title: '견적', agenda: { items: [1] } };
  const saved = BoardConsent.setConsentFeature(body, 'evidenceRead', true, 5, false, on);
  assert.deepEqual(saved, { changed: true, reason: null, body: { title: '견적', agenda: { items: [1], consent: { features: ['evidenceRead'], grantedAt: 5 } } } });
  assert.equal(BoardConsent.boardConsentAllows(saved.body, 'evidenceRead', false, on), true);
  assert.equal(BoardConsent.boardConsentAllows(saved.body, 'evidenceRead'), false, 'with the switch off a saved consent does nothing');
  assert.deepEqual(BoardConsent.consentFeaturesOf(saved.body, false, on), ['evidenceRead']);
  assert.deepEqual(BoardConsent.setConsentFeature(saved.body, 'evidenceRead', false, 6, false, on).body, body);
  assert.deepEqual(BoardConsent.setConsentFeature(saved.body, 'pastSpeech', true, 6, false, on).body.agenda.consent.features, ['pastSpeech', 'evidenceRead']);
  assert.doesNotThrow(() => BoardConsent.consentFeaturesOf(body, false, null));
  assert.deepEqual([BoardConsent.BOARD_CONSENT_TEXT.multiCollabLabels, BoardConsent.BOARD_CONSENT_TEXT.multiCollabTitles], [{ evidenceRead: '보드 열린 카드와 공유 자료 참고' },
    { evidenceRead: '이 보드에 묶인 보드 대화에서 열린 카드 요약과 이 방에 첨부한 자료를 멤버들이 이어서 참고하게 합니다. 1:1 개인 대화 기억이나 가림 카드는 포함하지 않습니다' }]);
  assert.equal(BoardConsent.boardEvidenceConsentEnabled({ capabilities: { boardConsent: true, boardMultiCollab: true } }), true);
  for (const state of [null, {}, { capabilities: { boardConsent: true } }, { capabilities: { boardMultiCollab: true } }, { capabilities: { boardConsent: 1, boardMultiCollab: 1 } }]) assert.equal(BoardConsent.boardEvidenceConsentEnabled(state), false);
});

// ── EGDeskChatState, EGDeskChatComposer, EGDeskThreadMembers ──

const engines = [{ id: 'codex', status: 'ready', models: [] }, { id: 'antigravity', label: 'Antigravity', status: 'ready', models: [{ id: 'gemini-pro', displayName: 'Gemini Pro', supportedEfforts: [] }],
  profiles: [{ id: 'antigravity-default', active: true, auth: { status: 'signedIn' } }] }];

test('Agent editor off: Antigravity is not a choice, and a body saved with it reads as it did', () => {
  const form = { name: '가람', model: { engine: 'antigravity', modelId: null, effort: null } };
  assert.deepEqual(ChatState.PROFILE_ENGINE_OPTIONS.map(option => option.value), ['none', 'codex', 'claude']);
  for (const args of [[], [{}], [{ boardMultiCollab: true }], [{ antigravityAvailable: true }]]) assert.equal(ChatState.profileEngineOptions(...args), ChatState.PROFILE_ENGINE_OPTIONS);
  assert.equal(ChatState.profileFormEngine(form), 'none');
  assert.equal(ChatState.applyProfileFormEngine(form, 'antigravity').model, null);
  assert.equal(ChatState.profileModelFormView(form, { engines, connected: true }), null);
  assert.equal(ChatState.applyProfileModelFormPick(form, 'modelId', 'gemini-pro', { engines, connected: true }), form);
  assert.equal(ChatState.profileEngineNote(form, { engines }).engine, 'none');
  assert.equal(ChatState.profileModelSummary(form.model), '확인 안 됨');
  assert.equal(ChatState.profileDiffRows([{ field: 'model', before: null, after: form.model }])[0].after, '확인 안 됨');
});

test('Agent editor on: Antigravity with its one shared login, its models, and no effort', () => {
  const on = { boardMultiCollab: true }, context = { ...on, engines, connected: true };
  assert.deepEqual(ChatState.profileEngineOptions({ ...on, antigravityAvailable: true }).map(option => option.label), ['정하지 않음', 'Codex', 'Claude', 'Antigravity']);
  const form = ChatState.applyProfileFormEngine({ name: '가람', model: { engine: 'codex', engineProfileId: 'codex-work0001', modelId: 'gpt-x', effort: 'high' } }, 'antigravity', on);
  assert.deepEqual(form.model, { engine: 'antigravity', modelId: null, effort: null });
  assert.equal(ChatState.profileFormEngine(form, on), 'antigravity');
  const view = ChatState.profileModelFormView(form, context);
  assert.deepEqual([view.engine, view.profileId, view.accounts, view.accountState, view.models, view.modelState, view.effort, view.efforts, view.accountFixed],
    ['antigravity', null, [], 'inherit', [{ value: 'gemini-pro', label: 'Gemini Pro' }], 'default', null, [], true]);
  assert.ok(!('accountFixed' in ChatState.profileModelFormView({ model: { engine: 'codex' } }, context)));
  const picked = ChatState.applyProfileModelFormPick(form, 'modelId', 'gemini-pro', context);
  assert.deepEqual(picked.model, { engine: 'antigravity', modelId: 'gemini-pro', effort: null });
  assert.equal(ChatState.profileModelFormView(picked, context).modelState, 'selected');
  for (const [field, value] of [['engineProfileId', 'antigravity-abcd1234'], ['engineProfileId', null], ['effort', 'high'], ['modelId', 'other']]) assert.equal(ChatState.applyProfileModelFormPick(picked, field, value, context), picked, field);
  // The one name the store also accepts for that login is the same login.
  assert.equal(ChatState.profileModelFormView({ model: { ...picked.model, engineProfileId: 'antigravity-default' } }, context).accountState, 'inherit');
  assert.equal(ChatState.profileModelSummary(picked.model, on), 'Antigravity · gemini-pro · 기본 계정');
  assert.equal(ChatState.profileModelSummary({ engine: 'antigravity', engineProfileId: 'antigravity-default', modelId: null, effort: null }, on), 'Antigravity 기본 모델 · 기본 계정');
  assert.equal(ChatState.profileDiffRows([{ field: 'model', before: null, after: picked.model }], on)[0].after, 'gemini-pro');
  const ready = ChatState.profileEngineNote(form, { ...on, engines });
  assert.deepEqual([ready.engine, ready.ready, ready.modelText], ['antigravity', true, '모델: Antigravity 기본 모델']);
  assert.match(ready.text, /Antigravity: 사용 가능$/);
  const missing = ChatState.profileEngineNote(form, { ...on, engines: [engines[0]] });
  assert.equal(missing.ready, false);
  assert.match(missing.text, /Antigravity: 연결 안 됨.*시작 전에 멈춥니다\.$/);
  assert.equal(ChatState.profileEngineNote(form, { ...on, engines, connected: false }).ready, null);
  // The other engines read the same with the switch on.
  for (const model of [null, { engine: 'codex', modelId: null, effort: null }, { engine: 'claude', modelId: 'm', effort: 'high' }, { engine: 'other' }]) {
    assert.deepEqual(ChatState.profileModelFormView({ model }, context), ChatState.profileModelFormView({ model }, { engines, connected: true }));
    assert.deepEqual(ChatState.profileEngineNote({ model }, context), ChatState.profileEngineNote({ model }, { engines, connected: true }));
    assert.equal(ChatState.profileModelSummary(model, on), ChatState.profileModelSummary(model));
  }
});

test('@ list: every engine\'s active Agents with the engine beside the name; off, the list is what it was', () => {
  const claudeRoom = room({ engineId: 'claude' }), resting = [...profiles.slice(0, 2), { ...profiles[2], lifecycle: 'disabled' }];
  assert.deepEqual(ChatComposer.mentionNames(claudeRoom, '나', { profiles }), []);
  assert.deepEqual(ChatComposer.mentionNames(claudeRoom, '나', { ...ON }), ['솔빛', '물결', '가람']);
  assert.deepEqual(ChatComposer.mentionNames(claudeRoom, '나', { ...ON, profiles: resting }), ['솔빛', '물결'], 'an Agent that cannot answer is not offered');
  assert.equal(ChatComposer.mentionEngineHints(claudeRoom, '나', { profiles }), null);
  const hints = ChatComposer.mentionEngineHints(room(), '나', ON);
  assert.deepEqual({ ...hints }, { 솔빛: 'Codex', 물결: 'Claude', 가람: 'Antigravity' });
  const typed = { names: ['솔빛', '물결', '가람'], text: '@', caret: 1 };
  assert.deepEqual(ChatComposer.nextMention(null, { ...typed, hints }).items.map(item => [item.label, item.hint, item.kind]), [['@솔빛', 'Codex', 'agent'], ['@물결', 'Claude', 'agent'], ['@가람', 'Antigravity', 'agent']]);
  const before = ChatComposer.nextMention(null, typed);
  assert.deepEqual(before.items.map(item => item.hint), ['Agent', 'Agent', 'Agent']);
  assert.deepEqual(ChatComposer.nextMention(null, { ...typed, hints: null }), before);
  assert.deepEqual(ChatComposer.nextMention(null, { names: ['constructor'], text: '@', caret: 1, hints: {} }).items[0].hint, 'Agent');
});

test('member chips: the engine of each Agent only with the switch on', () => {
  const thread = room({ participants: ['나', '솔빛', '물결', '가람', 'Codex', '옛멤버'] });
  const off = ThreadMembers.memberChipViews(thread, { profiles, limit: 9 }).chips;
  for (const chip of off) assert.ok(!('engineId' in chip) && !('engineLabel' in chip), chip.name);
  const on = ThreadMembers.memberChipViews(thread, { ...ON, limit: 9 }).chips;
  assert.deepEqual(on.map(chip => [chip.name, chip.engineId, chip.engineLabel]), [['나', null, null], ['솔빛', 'codex', 'Codex'], ['물결', 'claude', 'Claude'], ['가람', 'antigravity', 'Antigravity'], ['Codex', 'codex', 'Codex'], ['옛멤버', null, null]]);
  assert.match(on[2].title, /물결 · 멤버 · Claude/);
  assert.deepEqual(on.map(({ engineId: _i, engineLabel: _l, title: _t, ...chip }) => chip), off.map(({ title: _t, ...chip }) => chip));
  assert.deepEqual(ThreadMembers.hudMemberRowView(thread, ON).faces.map(chip => chip.engineLabel), ['Codex', 'Claude', 'Antigravity', 'Codex', null]);
});

// ── EGDeskBoardMultiCollabView: the cards that may be told about ──

const filter = (list, options = {}) => CollabView.filterBoardCardsForContext(list, { boundBoardId: BOARD, ...options });
const onBoard = (extra = {}) => ({ cardId: 'c-1', boardId: BOARD, kind: 'memo', title: '회의 메모', ...extra });
const web = (url, extra = {}) => onBoard({ kind: 'browser', title: '웹', url, ...extra });
const cookieHost = ['accounts', 'google', 'com'].join('.');

test('open cards: each kind keeps only its name, state and public host', () => {
  const result = filter([
    onBoard({ cardId: 'a', kind: 'file', title: '/work/견적/견적서_하늘테크.pdf', readOnly: true, projectId: 'proj-1' }),
    web('https://example.com/price?ref=abc#top', { cardId: 'b', title: '단가 비교표' }),
    onBoard({ cardId: 'c', kind: 'widget', title: '비교 행렬', widgetType: 'matrix', collapsed: true }),
    onBoard({ cardId: 'd', kind: 'terminal', title: 'deploy --prod', running: true, url: null }),
    onBoard({ cardId: 'e', kind: 'memo', title: '연락 desk\x40example.com 010-1234-5678' }),
    onBoard({ cardId: 'f', kind: 'result', title: '  정리\u202e 결과\n둘째 줄 ', status: '이상한 상태 문장' }),
    web('http://localhost:3000/app', { cardId: 'g', title: '개발 화면' }),
  ]);
  assert.deepEqual([result.excludedCount, result.overLimitCount, result.bindRequired], [0, 0, false]);
  assert.deepEqual(result.cards, [
    { cardId: 'a', kind: 'file', title: '견적서_하늘테크.pdf', status: '읽기 전용', projectId: 'proj-1' },
    { cardId: 'b', kind: 'browser', title: '단가 비교표', status: '열림', host: 'example.com' },
    { cardId: 'c', kind: 'widget', title: '비교 행렬', status: '접힘', widgetType: 'matrix' },
    { cardId: 'd', kind: 'terminal', title: '터미널', status: '실행 중' },
    { cardId: 'e', kind: 'memo', title: '연락 [가림] [가림]', status: '열림' },
    { cardId: 'f', kind: 'result', title: '정리 결과 둘째 줄', status: '열림' },
    { cardId: 'g', kind: 'browser', title: '개발 화면', status: '열림' },
  ]);
  assert.equal(BoardThread.boardDeliveryIntent(room(), ALL, { ...ON, boardCards: result.cards }).ok, true, 'what the filter gives is what the send takes');
});

test('open cards: everything that is not this Board\'s own open card is left out and only counted', () => {
  const secretTitle = '새어나가면-안-되는-제목';
  const out = [
    ['another Board', onBoard({ boardId: 'board-2' })], ['no Board', onBoard({ boardId: null })], ['two Boards named', onBoard({ dataset: { boardId: 'board-2' } })],
    ['hidden', onBoard({ hidden: true })], ['side dock class', onBoard({ classList: { contains: name => name === 'egd-side-dock-card' } })], ['side dock className', onBoard({ className: 'egd-canvas-card egd-side-dock-card' })],
    ['chat kind', onBoard({ kind: 'chat' })], ['chat class', onBoard({ classList: { contains: name => name === 'egd-chat-card' } })], ['sign-in card', onBoard({ cardId: 'auth-1' })], ['sign-in role', onBoard({ dataset: { codexRole: 'auth' } })],
    ['settings', onBoard({ kind: 'settings' })], ['no kind', onBoard({ kind: undefined })],
    ...['opaque', 'private', 'auth-opaque', 'private-dm'].flatMap(mark => ['1', 'true'].flatMap(value => [
      [`attribute ${mark}`, onBoard({ getAttribute: name => (name === `data-egd-${mark}` ? value : null) })],
      [`dataset ${mark}`, onBoard({ dataset: { [`egd-${mark}`.replace(/-([a-z])/g, (_, c) => c.toUpperCase())]: value } })]])),
    ...['opaque', 'authOpaque', 'privateDm', 'isOwnerPrivateDm', 'ownerPrivateDm', 'private', 'isPrivate', 'dataPrivate', 'sensitive', 'dataSensitive', 'privateBrowsing', 'usePrivateBrowsing', 'authRole', 'loginOnly'].flatMap(flag => [
      [flag, onBoard({ [flag]: true })], [`_browserState.${flag}`, onBoard({ _browserState: { [flag]: true } })], [`_widgetRecord.${flag}`, onBoard({ _widgetRecord: { [flag]: true } })], [`meta.${flag}`, onBoard({ meta: { [flag]: true } })]]),
    ['private window', onBoard({ privateBrowsingId: 1 })], ['private origin', onBoard({ _browserIdentity: { originAttributes: { privateBrowsingId: 2 } } })], ['private identity', onBoard({ _sourceRef: { browserIdentity: { privateBrowsingId: 1 } } })],
    ['private scope', onBoard({ _sourceRef: { scope: 'Owner_Private_DM' } })], ['credentials', onBoard({ meta: { visibility: 'credentials' } })],
    ...['https://claude.ai/login', 'https://chatgpt.com/c/1', 'https://auth.openai.com/', `https://${cookieHost}/signin`, 'about:logins', 'about:preferences', 'view-source:https://claude.ai/', 'https://shop.example.com/checkout', 'https://example.com/?token=abc',
      'https://u:p\x40example.com/', 'file:///work/a.html', 'not a url', 'http://169.254.169.254/latest'].map(url => [url, web(url)]),
    ['a page with no address', onBoard({ kind: 'browser' })], ['address only in the live page', web('https://example.com/', { _xulBrowser: { currentURI: { spec: 'https://claude.ai/new' } } })],
    ['address typed on the card', web('https://example.com/', { querySelector: () => ({ value: `https://${cookieHost}/` }) })], ['login in another kind', onBoard({ kind: 'widget', url: 'https://claude.ai/login' })],
    ['address in a title', onBoard({ title: '로그인 https://claude.ai/login 화면' })], ['host in a title', onBoard({ title: 'claude.ai 설정' })],
    ['broken card', new Proxy({}, { get() { throw new Error('dead object'); } })], ['nothing', null], ['no id', onBoard({ cardId: '' })],
  ];
  for (const [name, card] of out) {
    const marked = card && name !== 'broken card' && card.title === '회의 메모' ? { ...card, title: secretTitle } : card;
    const result = filter([marked], { authCardEntityId: 'auth-1' });
    assert.deepEqual([result.cards, result.excludedCount], [[], 1], name);
    assert.ok(!JSON.stringify(result).includes(secretTitle), name);
  }
  const mixed = filter([onBoard(), ...out.map(([, card]) => card)], { authCardEntityId: 'auth-1' });
  assert.deepEqual([mixed.cards.map(card => card.cardId), mixed.excludedCount], [['c-1'], out.length]);
  assert.equal(filter([onBoard(), onBoard()]).excludedCount, 1, 'one card is told once');
});

test('a card that stays off the list for a mark of its own is private for whoever asks, and a mark on what names it counts as well', () => {
  const card = (extra = {}) => ({ id: 'egd-1', cardId: 'egd-1', kind: 'memo', title: '회의 메모', boardId: BOARD, hidden: false, dataset: {}, ...extra }), asked = (...nodes) => CollabView.boardCardMarkedPrivate(nodes, { authCardEntityId: 'auth-1' });
  assert.equal(asked(card(), { id: 'input-1', kind: 'board-element', sourceRef: { viewId: 'egd-1', boardId: BOARD } }), false);
  const flags = ['hidden', 'userExcluded', '_contextUserExcluded', 'opaque', 'authOpaque', 'privateDm', 'isOwnerPrivateDm', 'ownerPrivateDm', 'private', 'isPrivate', 'dataPrivate', 'sensitive', 'dataSensitive', 'privateBrowsing', 'usePrivateBrowsing', 'authRole', 'loginOnly'];
  const data = ['hidden', 'egdHidden', 'userExcluded', 'contextUserExcluded', '_contextUserExcluded', 'egdExcluded', 'egdOpaque', 'egdPrivate', 'egdAuthOpaque', 'egdPrivateDm', 'private', 'sensitive', 'jointManaged', 'closeState'];
  const marked = [...flags.flatMap(flag => [{ [flag]: true }, { _memoRecord: { [flag]: true } }, { _sourceRef: { [flag]: true } }]), ...data.map(name => ({ dataset: { [name]: 'true' } })), { dataset: { codexRole: 'auth' } }, { id: 'auth-1' }, { className: 'egd-chat-card' },
    { _memoRecord: { scope: 'private_dm' } }, { _browserIdentity: { privateBrowsingId: 1 } }];
  for (const extra of marked) assert.deepEqual([asked(card(extra)), filter([card(extra)], { authCardEntityId: 'auth-1' }).cards], [true, []], JSON.stringify(extra));
  for (const flag of flags) assert.deepEqual([asked(card(), { [flag]: true }), asked(card(), { sourceRef: { [flag]: true } })], [true, true], flag);
  // Whether the page element in a card is hidden is no mark, and a card in the side panel is only not on the Board.
  assert.deepEqual([asked(card({ _xulBrowser: { hidden: true } })), asked(card({ dataset: { hidden: 'false', userExcluded: '0' } }))], [false, false]);
  const docked = card({ dataset: { sideDockPinned: 'true' } });
  assert.deepEqual([asked(docked), filter([docked]).cards], [false, []]);
});

test('open cards: a live card on the desk is read through its own marks', () => {
  const live = (classes, extra = {}) => ({ id: 'egd-1', hidden: false, dataset: { boardId: BOARD }, classList: { contains: name => classes.includes(name) }, getAttribute: () => null,
    querySelector: selector => (selector.includes('.egd-card-title') ? { textContent: '회의록' } : null), ...extra });
  assert.deepEqual(filter([live(['egd-memo-card'])]).cards, [{ cardId: 'egd-1', kind: 'memo', title: '회의록', status: '열림' }]);
  assert.deepEqual(filter([live(['egd-widget-card', 'egd-visual-brief-card'], { _widgetRecord: { widgetType: 'brief' } })]).cards.map(card => card.kind), ['brief']);
  assert.deepEqual(filter([{ card: live(['egd-browser-card'], { _browserState: { uri: 'https://example.com/a' } }), boardId: BOARD }]).cards[0].host, 'example.com');
  assert.equal(filter([{ cardId: 'x', boardId: BOARD, kind: 'memo', title: '겉', card: live(['egd-chat-card']) }]).excludedCount, 1, 'the marks of the card behind a summary count');
  assert.equal(filter([live(['egd-settings-card'])]).excludedCount, 1);
});

test('open cards: protected files are judged as the bridge judges them', () => {
  const names = ['.env', '.env.local', '.env.example', 'id_rsa', 'id_rsa.pub', 'id_ed25519', 'server.pem', 'server.key', 'store.p12', 'credentials.json', 'aws-credentials', 'credentials (1).json', 'credentials.md', '.netrc', '.npmrc', 'key4.db', 'logins.json',
    'cookies.sqlite', 'cookies.sqlite-wal', 'cookies', 'Login Data', 'vault.kdbx', '견적서.pdf', '환경.env.txt', 'keynote.pdf', 'notes.md', '.ssh/config', 'home/.aws/config', '.docker/config.json', '.codex/auth.json', 'src/auth.json', 'Library/Keychains/x'];
  for (const name of names) {
    assert.equal(CollabView.isProtectedCardFile(name), isProtectedFilePath(name), name);
    const result = filter([onBoard({ kind: 'file', title: name })]);
    assert.equal(result.cards.length, isProtectedFilePath(name) ? 0 : 1, name);
  }
  for (const card of [{ title: '설정', path: '/work/.env' }, { title: '설정', _sourceRef: { path: '/home/u/.ssh/config' } }, { title: '.env · 작업사본' }, { title: '편집 중 id_rsa' }, { title: 'id_rsa)http:localhost' }, { title: '설정', dataset: { path: '/work/server.pem' } }]) {
    for (const kind of ['file', 'document']) assert.equal(filter([onBoard({ kind, ...card })]).excludedCount, 1, JSON.stringify(card));
  }
});

test('open cards: a title that looks like a secret takes its card off the list, as the bridge would', () => {
  const secrets = [`${'비밀'}번호: Abc1234!`, `pw=${'hunter'}2x`, `sk-${'proj'}-${'a1B2'.repeat(6)}`, `AI${'za'}${'Sy1234567890'.repeat(3)}`, `AK${'IA'}${'ABCDEFGH12345678'}`, `ya${'29'}.${'a0B1'.repeat(6)}`, `1/${'/0'}${'e1F2'.repeat(6)}`,
    `gh${'p_'}${'a1B2'.repeat(8)}`, `ey${'J'}hbGciOi.${'eyJzdWIi'}Oi.${'c2lnbmF0'}`, `Bearer ${'abcd1234'.repeat(2)}`, `900101-${'1234567'}`, `900101${'1234567'}`, `4111 1111 1111 ${'1111'}`, `결과 ${'a1b2c3d4'.repeat(4)}`, `postgres://u:${'pass1234'}@db.example/x`,
    `-----BEGIN ${'PRIVATE'} KEY-----`, `otp: ${'123456'}`];
  for (const title of secrets) {
    assert.equal(looksSecret(title), true, `the bridge would refuse ${title.slice(0, 6)}`);
    for (const kind of ['memo', 'file', 'browser']) {
      const result = filter([onBoard({ kind, title, url: kind === 'browser' ? 'https://example.com/' : undefined })]);
      assert.deepEqual([result.cards, result.excludedCount], [[], 1], `${kind} ${title.slice(0, 8)}`);
    }
    assert.equal(filter([onBoard({ status: title })]).cards.length, 0, 'in the state of a card too');
  }
  for (const title of ['8월 견적 비교', '토큰 사용량 정리', '비밀번호 정책 안내', '단가 1,234,567원', '2026-12-26 회의']) assert.equal(filter([onBoard({ title })]).cards[0]?.title, title);
  assert.deepEqual(filter([onBoard({ title: '참고 https://example.com/a/b?x=1 페이지' })]).cards[0].title, '참고 example.com 페이지');
  assert.ok(!JSON.stringify(filter([onBoard({ title: '로그 /home/someone/work/a.txt 확인' })])).includes('someone'));
});

test('open cards: whatever the filter lets through, the send takes, and the bridge keeps', () => {
  // The words the send refuses and the ones the bridge refuses: a card named so is left out, instead of stopping the whole message.
  const secrets = [...['시크릿 키', '비밀 키', '시크릿키', '비밀키', 'API 키', '인증 토큰', '액세스토큰'].map(name => `${name}: my${'secret'}123`), ...['sk', 'pk', 'rk'].flatMap(kind => ['live', 'test'].map(mode => `${kind}_${mode}_${'1234567890abcdef'}`)),
    ...['cookie', 'set-cookie', 'Cookie', 'Set-Cookie'].flatMap(name => ['=', ': '].map(mark => `${name}${mark}session${'123456'}`)), '시크릿 키: x1'.normalize('NFD'), `결제 rk_${'live'}_1234567890abcdef 확인`];
  for (const title of secrets) {
    assert.equal(BoardThread.boardCardsForSend([{ cardId: 'c', kind: 'memo', title: title.normalize('NFC') }]), null, title.slice(0, 8));
    for (const kind of ['memo', 'file', 'widget', 'browser', 'document']) assert.deepEqual(filter([onBoard({ kind, title, url: kind === 'browser' ? 'https://example.com/' : undefined })]), { cards: [], excludedCount: 1, overLimitCount: 0, bindRequired: false }, `${kind} ${title.slice(0, 8)}`);
  }
  const words = ['8월 견적 비교', '쿠키 정책', 'cookie 정책', '비밀번호 정책 안내', '시크릿 모드 설명', '//example.com/a 참고', 'wss://example.com/ws', 'ftp://example.com/a', 'slack://open', 'data:분기', 'data: 분기', 'HTTP: 안내', 'mailto:desk\x40example.com', '//주석', 'TODO // 나중에',
    'https://example.com/a?b=1', 'https%3A%2F%2Fexample.com%2Fa', '견적 \u202e뒤집기', `${'가'.repeat(79)}\u{1F600}`, 'x'.repeat(200), '/home/someone/a.txt', 'Key: 핵심 지표', 'Basic 과정', '이메일 desk\x40example.com', '\ud800 깨진 글자', '1/2/3', 'a://b', 'http://localhost:3000/x 화면'];
  const hosts = [undefined, 'example.com', 'EXAMPLE.com', 'example.com:8443', 'example.com.', 'example.com..', 'a..example.com', 'localhost:3000', '한글.kr', 'https://example.com', 'not a host', '-bad-.com', '', 'a'.repeat(300)];
  const all = [...secrets, ...words].flatMap((title, n) => ['memo', 'file', 'document', 'widget', 'terminal', 'brief', 'result'].map(kind => onBoard({ cardId: `${kind}-${n}`, kind, title, widgetType: 'matrix', projectId: 'proj-1' })))
    .concat(hosts.flatMap((host, n) => [onBoard({ cardId: `h-${n}`, kind: 'browser', title: '웹', host }), web('https://example.com/', { cardId: `u-${n}`, host })]));
  for (const card of all) {
    const { cards: [told] } = filter([card]);
    if (!told) continue;
    assert.deepEqual(BoardThread.boardCardsForSend([told]), [told], JSON.stringify(card));
    assert.ok(!looksSecret(told.title) && !isAuthOpaqueOrInvalidUrl(told.title, 0, { metadata: 'text' }) && isExplicitlyPublicHost(told.host), `the bridge would drop ${JSON.stringify(told)}`);
  }
  for (let at = 0; at < all.length; at += 12) assert.ok(BoardThread.boardCardsForSend(filter(all.slice(at, at + 12)).cards), `together from ${at}`);
  for (const title of [`${'password'}-hint: 파란색`, `my_${'token'}_a=abc`, `${'sk'}-learn 정리`, 'mailto:', 'about:']) {
    assert.ok(looksSecret(title) || isAuthOpaqueOrInvalidUrl(title, 0, { metadata: 'text' }), `the bridge would drop ${title}`);
    assert.equal(filter([onBoard({ title })]).excludedCount, 1, title);
  }
  // A page chooses its own title: a long one in one piece must not hold up the window.
  for (const title of ['a://', ':/@', '//a.', 'a.b-', '%2F', 'cookie:']) {
    const from = performance.now();
    filter([onBoard({ title: title.repeat(2000), text: title.repeat(2000) })]);
    assert.ok(performance.now() - from < 400, `${title} takes too long`);
  }
  for (const title of ['8월 견적 비교', '쿠키 정책', 'cookie 정책', '비밀번호 정책 안내', '시크릿 모드 설명', 'data: 분기', 'HTTP: 안내', 'TODO // 나중에']) assert.equal(filter([onBoard({ title })]).cards[0]?.title, title, 'an ordinary name stays');
});

test('open cards: a private or sign-in host is known however it is written', () => {
  const left = (card, name) => assert.deepEqual([filter([card]).cards, filter([card]).excludedCount], [[], 1], name);
  const names = ['claude.ai', 'chatgpt.com', 'kbstar.com', 'kakaobank.com', '1password.com', cookieHost];
  for (const name of names) {
    for (const host of [name, `https://${name}`, `http://${name}`, `https://${name}/x`, `//${name}`, `wss://${name}`, `${name}/login`, `${name}:443`, `${name}.`, `${name}..`, `u@${name}`, `www.${name}`, name.toUpperCase()]) {
      left(onBoard({ kind: 'browser', title: '웹', host }), `host ${host}`);
      left(web('https://example.com/', { host }), `an address and host ${host}`);
      left({ ...onBoard({ kind: 'browser', title: '웹', host: 'example.com' }), card: { host } }, `live host ${host}`);
    }
    for (const title of [`//${name}/login`, `wss://${name}/ws`, `ws:${name}`, `${name}/login`, `${name}:443/x`, `${name}:설정`, `${name}에서 본 것`, `로그인-${name}`, `${name}-설정`, `_${name}_`, `..${name}`, `${name}_https://example.com/`, `my_shop.${name}`, `${name}/login에서 본 것`, `로그인:${name}/login`, `참고(${name}/a)`, `ftp://${name}/x`, `view-source:https://${name}/`,
      `https%3A%2F%2F${name}%2Flogin`, `www.${name}/x 화면`, `${name.slice(0, 3)}\u00ad${name.slice(3)}`, `${name.replace(/[a-z]/g, letter => String.fromCharCode(letter.charCodeAt(0) + 0xfee0))} 화면`]) left(onBoard({ title }), title);
    left(onBoard({ kind: 'widget', url: `wss://${name}/ws` }), 'a socket behind a widget');
    left(onBoard({ kind: 'widget', url: `//${name}/x` }), 'an address without its scheme');
  }
  // A page known only by a host that is not one could be a sign-in page.
  for (const host of ['not a host', 'https://example.com', 'example.com/a', 'u\x40example.com', 'example.com?x', ':', '  ']) left(onBoard({ kind: 'browser', title: '웹', host }), `host ${host}`);
  assert.deepEqual(['example.com', 'EXAMPLE.com:8443', 'localhost:3000'].map(host => filter([onBoard({ kind: 'browser', title: '웹', host })]).cards[0]?.host), ['example.com', 'example.com', undefined]);
  for (const title of ['example.com/login', 'bank.example.com/x', '//shop.example.com/checkout', 'wss://example.com/?token=abc']) left(onBoard({ title }), title);
  assert.deepEqual(['//example.com/a 참고', 'wss://example.com/ws', '참고 https://example.com/a/b?x=1 페이지'].map(title => filter([onBoard({ title })]).cards[0]?.title), ['example.com 참고', 'example.com', '참고 example.com 페이지']);
  // A name that only has such a word in it is a file or a subject, not an address.
  for (const title of ['payment.pdf', 'account.xlsx', 'login.tsx:42', 'security-policy.md', 'Security review', 'src/login/page.tsx', 'notclaude.ai', 'my-claude.ai', 'claude.ai.pdf']) assert.equal(filter([onBoard({ title })]).cards[0]?.title, title);
  assert.equal(filter([onBoard({ title: `문의 support@${names[0]}` })]).cards[0]?.title, '문의 [가림]', 'an address of a person is covered, as before');
  assert.equal(filter([onBoard({ kind: 'file', title: 'my.site/login/page.tsx' })]).cards[0]?.title, 'page.tsx');
});

test('open cards: a file card is known by the file that is open in it, and its project goes along whole or the card stays', () => {
  const live = (extra = {}) => ({ id: 'egd-file-1', dataset: { boardId: BOARD }, classList: { contains: name => name === 'egd-file-card' }, getAttribute: () => null, querySelector: selector => (selector.includes('.egd-file-card-title') ? { textContent: '견적 폴더' } : null), ...extra });
  const shows = (part, node) => ({ querySelector: selector => (selector.includes('.egd-file-card-title') ? { textContent: '견적 폴더' } : selector.includes(part) ? node : null) });
  assert.deepEqual(filter([live()]).cards, [{ cardId: 'egd-file-1', kind: 'file', title: '견적 폴더', status: '열림' }]);
  for (const [name, extra] of [['snapshot path', { _fileView: { snapshot: () => ({ path: '/work/.env' }) } }], ['snapshot relative path', { _fileView: { snapshot: () => ({ relativePath: 'keys/id_rsa' }) } }], ['the document shown', { _fileView: { snapshot: () => ({ document: { relativePath: '.ssh/notes.docx' } }) } }],
    ['_filePath', { _filePath: '/work/server.pem' }], ['data-file-path', { dataset: { boardId: BOARD, filePath: '/work/.netrc' } }], ['the name over the open file', shows('.egdesk-file-title', { textContent: '.env · 작업사본' })],
    ['the row of the open file', shows('.egdesk-file-tree-item', { dataset: { relativePath: '.aws/config' } })], ['a view that cannot answer', { _fileView: { snapshot: () => { throw new Error('closed'); } } }]]) assert.equal(filter([live(extra)]).excludedCount, 1, name);
  assert.equal(filter([live({ _fileView: { snapshot: () => ({ path: '/work/견적서.pdf', fileId: 'f' }) } })]).cards.length, 1);

  const uuid = ['3f2b8c1e', '7a4d', '4e9b', '8c21', '5d6f7a8b9c0d'].join('-');
  for (const kind of ['file', 'document']) {
    for (const projectId of ['proj-1', uuid, `project-${uuid.replaceAll('-', '')}`, '견적 프로젝트']) {
      const told = filter([onBoard({ kind, title: '견적서.pdf', projectId })]).cards;
      assert.deepEqual(told, [{ cardId: 'c-1', kind, title: '견적서.pdf', status: '열림', projectId }], 'the bridge leaves the card out for an Agent whose project was withdrawn by this name');
      assert.deepEqual(BoardThread.boardCardsForSend(told), told);
    }
    for (const projectId of [7, {}, 'x'.repeat(300), 'a\nb']) assert.equal(filter([onBoard({ kind, title: '견적서.pdf', projectId })]).excludedCount, 1, 'a project that cannot be told keeps its card at home');
  }
  assert.equal(filter([live({ _fileView: { snapshot: () => ({ projectId: uuid }) } })]).cards[0].projectId, uuid);
  assert.equal(filter([live({ _fileRecord: { project: { projectId: 'proj-2', boardId: BOARD } } })]).cards[0].projectId, 'proj-2');
  assert.ok(!('projectId' in filter([onBoard({ projectId: 'proj-1' })]).cards[0]), 'only a file is a project\'s');
  assert.equal(filter([onBoard({ kind: 'browser', url: 'https://example.com/', _xulBrowser: { contentPrincipal: { originAttributes: { privateBrowsingId: 1 } } } })]).excludedCount, 1, 'a private window, by its page');
});

test('open cards: twelve at most, long names cut whole, and nothing at all without a bound Board', () => {
  const many = Array.from({ length: 15 }, (_, n) => onBoard({ cardId: `c-${n}`, title: `${'가'.repeat(78)}\u{1F600}\u{1F600}` }));
  const result = filter([...many, onBoard({ cardId: 'x', hidden: true })]);
  assert.deepEqual([result.cards.length, result.excludedCount, result.overLimitCount], [12, 1, 3]);
  for (const card of result.cards) assert.ok(card.title.length <= 80 && card.title.isWellFormed());
  assert.equal(filter(many, { limit: 3 }).cards.length, 3);
  assert.equal(filter(many, { limit: 99 }).cards.length, 12);
  for (const boundBoardId of [null, undefined, '', 3]) {
    const none = CollabView.filterBoardCardsForContext([onBoard({ boardId: boundBoardId })], { boundBoardId });
    assert.deepEqual([none.cards, none.excludedCount, none.bindRequired], [[], 1, true]);
  }
  for (const list of [null, undefined, 'x', {}]) assert.deepEqual(filter(list).cards, []);
  assert.equal(filter([onBoard({ title: '' })]).cards[0].title, '메모');
});

// ── EGDeskBoardMultiCollabView: the preview ──

class FakeNode {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attributes = new Map(); this.listeners = new Map(); this.className = ''; this.ownText = ''; }
  set innerHTML(_) { throw new Error('textContent only'); }
  set textContent(value) { this.children = []; this.ownText = String(value); }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  append(...nodes) { this.children.push(...nodes); }
  addEventListener(type, callback) { this.listeners.set(type, callback); }
  all(className, out = []) { for (const child of this.children) { if (child.className.split(' ').includes(className)) out.push(child); child.all(className, out); } return out; }
}
let made = 0;
const page = { createElement: tag => { made += 1; return new FakeNode(tag); } };
const previewModel = (extra = {}) => ({ boardMultiCollab: true, bound: true, recipients: BoardThread.boardDeliveryIntent(room(), ALL, ON).recipients, resources: [{ label: '견적서_하늘테크.pdf', kind: 'file' }],
  cards: { cards, excludedCount: 2, overLimitCount: 0 }, includeCards: false, ...extra });

test('preview off: no element is made', () => {
  made = 0;
  for (const model of [undefined, null, {}, previewModel({ boardMultiCollab: false }), previewModel({ boardMultiCollab: 'on' })]) assert.equal(CollabView.renderBoardMultiCollabPreview(page, model), null);
  assert.equal(CollabView.renderBoardMultiCollabPreview(null, previewModel()), null);
  assert.equal(made, 0);
});

test('preview on: who answers with which engine, what they all see, and a switch for the open cards', () => {
  const said = [];
  const node = CollabView.renderBoardMultiCollabPreview(page, previewModel({ onToggleCards: on => said.push(on) }));
  assert.deepEqual(node.all('egd-board-collab-member').map(item => [item.getAttribute('data-engine'), item.all('egd-board-collab-name')[0].textContent, item.all('egd-board-collab-engine')[0].textContent]),
    [['codex', '솔빛', 'Codex'], ['claude', '물결', 'Claude'], ['antigravity', '가람', 'Antigravity']]);
  assert.deepEqual(node.all('egd-board-collab-resource').map(item => item.textContent), ['견적서_하늘테크.pdf']);
  const [toggle] = node.all('egd-board-collab-cards-toggle');
  assert.deepEqual([toggle.tagName, toggle.type, toggle.textContent, toggle.getAttribute('aria-pressed'), toggle.disabled === true], ['BUTTON', 'button', '열린 카드 맥락 포함', 'false', false]);
  assert.equal(node.all('egd-board-collab-card').length, 0, 'nothing is listed as sent before it is chosen');
  toggle.listeners.get('click')();
  const on = CollabView.renderBoardMultiCollabPreview(page, previewModel({ includeCards: true, onToggleCards: value => said.push(value) }));
  on.all('egd-board-collab-cards-toggle')[0].listeners.get('click')();
  assert.deepEqual([said, on.all('egd-board-collab-cards-toggle')[0].getAttribute('aria-pressed')], [[true, false], 'true']);
  assert.deepEqual(on.all('egd-board-collab-card').map(item => item.textContent), ['견적서_하늘테크.pdf읽기 전용', '단가 비교표example.com · 열림', '비교 행렬열림']);
  assert.deepEqual(on.all('egd-board-collab-note').map(item => item.textContent), ['가려 둔 카드, 로그인 화면, 다른 보드 카드 등 2장은 이름도 보내지 않습니다.']);
  assert.ok(!on.textContent.includes('card-1') && !on.textContent.includes('proj-1'));
});

test('preview: a room without a Board cannot turn the cards on and says why', () => {
  const said = [], node = CollabView.renderBoardMultiCollabPreview(page, previewModel({ bound: false, includeCards: true, onToggleCards: on => said.push(on) }));
  const [toggle] = node.all('egd-board-collab-cards-toggle');
  assert.deepEqual([toggle.disabled, toggle.getAttribute('aria-pressed'), toggle.listeners.size], [true, 'false', 0]);
  assert.equal(node.all('egd-board-collab-card').length, 0);
  assert.deepEqual(node.all('egd-board-collab-note').map(item => item.textContent), [BoardThread.boardSendErrorText('BOARD_CARDS_BIND_REQUIRED')]);
  const notes = extra => CollabView.renderBoardMultiCollabPreview(page, previewModel({ includeCards: true, ...extra })).all('egd-board-collab-note').map(item => item.textContent);
  assert.deepEqual(notes({ cards: { cards: [], excludedCount: 0 } }), ['함께 보낼 수 있는 열린 카드가 없습니다.']);
  assert.deepEqual(notes({ cards: { cards, excludedCount: 0, overLimitCount: 3 } }), ['한 번에 12장까지 보냅니다. 3장은 빠졌습니다.']);
  assert.deepEqual(notes({ route: 'room', recipients: [{ profileId: null, label: 'Codex', engine: 'codex' }] }), ['@로 Agent를 부르거나 대화방의 대표 Agent가 답할 때만 열린 카드가 함께 갑니다.']);
  const seven = Array.from({ length: 7 }, (_, n) => ({ profileId: `p-${n}`, label: `담당 ${n}`, engine: 'codex' }));
  assert.deepEqual(notes({ recipients: seven, cards: { cards, excludedCount: 0 } }), [BoardThread.boardSendErrorText('BOARD_CHAIN_LIMIT')]);
});

test('preview: names are written as text, never read as markup', () => {
  const evil = '<script>alert(1)</script>';
  const node = CollabView.renderBoardMultiCollabPreview(page, previewModel({ includeCards: true, recipients: [{ profileId: SOL, label: evil, engine: '"><img>' }], resources: [{ label: `${evil}\u202e` }, null, {}], cards: { cards: [{ ...cards[0], title: evil }], excludedCount: evil } }));
  assert.equal(node.all('egd-board-collab-name')[0].textContent, evil);
  assert.equal(node.all('egd-board-collab-member')[0].getAttribute('data-engine'), null);
  assert.equal(node.all('egd-board-collab-engine').length, 0);
  assert.deepEqual(node.all('egd-board-collab-resource').map(item => item.textContent), [evil]);
  const tags = new Set();
  (function walk(item) { tags.add(item.tagName); item.children.forEach(walk); })(node);
  assert.ok(!tags.has('SCRIPT') && !tags.has('IMG'));
  assert.equal(node.all('egd-board-collab-note').length, 0);
});
