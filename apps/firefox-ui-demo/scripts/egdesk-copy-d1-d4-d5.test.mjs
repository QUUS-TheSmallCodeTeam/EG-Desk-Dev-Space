import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ProcedureView from '../overlay/resources/EGDeskProcedureView.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as ChatStatusView from '../overlay/resources/EGDeskChatStatusView.sys.mjs';
import * as MembrainOntology from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as RestoreCard from '../overlay/resources/EGDeskRestoreCard.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as FileView from '../overlay/resources/EGDeskFileView.sys.mjs';
import * as BoardAgentAsk from '../overlay/resources/EGDeskBoardAgentAsk.sys.mjs';
import * as ReviewHandoff from '../overlay/resources/EGDeskReviewHandoff.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as OntoCard from '../overlay/resources/EGDeskOntoCard.sys.mjs';
import * as HostActivityView from '../overlay/resources/EGDeskHostActivityView.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as DockLayout from '../overlay/resources/EGDeskDockLayout.sys.mjs';
import * as BrowserChrome from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import * as MaximizeHud from '../overlay/resources/EGDeskMaximizeHud.sys.mjs';
import { CHAT_SETTINGS_TALK_TEXT } from '../helper/egdesk-chat-settings-talk.mjs';
import { MEMO_BY_TALK_TEXT } from '../helper/egdesk-memo-by-talk.mjs';
import { MEMBRAIN_AUTO_TEXT } from '../helper/egdesk-membrain-auto.mjs';
import { MEMBRAIN_CONFLICT_TEXT } from '../helper/egdesk-membrain-conflict.mjs';
import { BOARD_BIND_TALK_TEXT } from '../helper/egdesk-board-bind-talk.mjs';
const BOARD_MEMBERSHIP_TALK_REL = ['helper/egdesk', 'board-membership-talk.mjs'].join('-');
const { BOARD_MEMBERSHIP_TALK_TEXT } = await import(new URL(`../${BOARD_MEMBERSHIP_TALK_REL}`, import.meta.url));

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8');

test('D1 (Option A): declarative 합니다체, polite ~해 주세요 & prompts, parallel cues, punctuation', () => {
  // D1-1: 합니다체 across single-source constants
  assert.equal(ProcedureView.COPY.listEmpty, "저장한 절차가 없습니다. 브라우저 작업 뒤에 '절차로 저장'을 눌러 만들 수 있습니다.");
  assert.equal(ProcedureView.TALK_COPY.askRemove('결제', 2, 'submit'), '절차 결제의 2단계는 실행할 때 확인받는 단계(제출)입니다. 정말 뺄까요?');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.speechHintAttachText, '필요하면 자료를 바로 고를 수 있습니다');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.speechHintProjectText, '필요하면 실행 프로젝트를 바로 고를 수 있습니다');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.speechHintBothText, '자료나 실행 프로젝트를 바로 고를 수 있습니다');
  assert.equal(ChatState.CONTEXT_CONSENT_TEXT, '로그인된 페이지·브라우저 내용입니다. 직접 확인한 뒤 붙여 주세요.');
  assert.deepEqual(ChatState.CONTEXT_EXCLUSION_TEXT, {
    otherAccount: '다른 계정의 자료라 붙일 수 없습니다',
    noPermission: '읽을 권한이 없는 자료입니다',
    default: '지금은 붙일 수 없는 자료입니다',
  });
  assert.equal(ChatState.contextResolverErrorText('RESOLUTION_EXPIRED'), '자료 추천이 오래되어 새로 불러왔습니다. 추천을 확인한 뒤 다시 보내 주세요.');
  assert.equal(ChatState.contextResolverErrorText('CONTEXT_LOOPBACK_REQUIRED'), '이 컴퓨터의 EG-Desk 화면에서만 자료 추천을 받을 수 있습니다.');
  assert.equal(BoardMembership.NO_OPEN_BOARD_LABEL, '열린 보드가 없습니다');
  assert.equal(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, '이 컴퓨터에 있는 대화만 표시됩니다');
  assert.equal(MembrainOntology.MEMBRAIN_FAIL_TEXT.line, '기억하려 했지만 남기지 못했습니다');
  assert.equal(MembrainOntology.MEMBRAIN_UNSURE_TEXT.line, '기억할 내용인지 확실하지 않아 남기지 않았습니다');
  assert.equal(MembrainOntology.RUN_PROJECT_TALK_TEXT.receipt('app'), '이 요청은 app에서 실행합니다');
  assert.equal(ThreadRouting.MEMO_ASK_TALK_TEXT('Mina'), 'Mina에게 물었습니다');

  // D1-2: ~해 주세요 and polite auto-prompts
  assert.equal(ProcedureView.COPY.runMessage('견적'), '‘견적’ 절차를 실행해 주세요.');
  assert.equal(FileView.BOARD_PROJECT_SELECT_REQUIRED_TEXT, '프로젝트를 연결할 보드를 먼저 선택해 주세요.');
  assert.equal(ChatState.claudeContextSendErrorText('CLAUDE_CONTEXT_UNSUPPORTED'), '현재 Claude 연결에서는 선택한 자료를 사용할 수 없어 보내지 않았습니다. 자료를 제외한 뒤 다시 보내 주세요.');
  assert.equal(ChatState.ANTIGRAVITY_UI_TEXT.contextUnsupported, '현재 Antigravity 연결에서는 선택한 자료를 사용할 수 없어 보내지 않았습니다. 자료를 제외한 뒤 다시 보내 주세요.');
  assert.match(read('overlay/resources/EGDeskJointPresentation.sys.mjs'), /책상 전체를 정리해 주세요/);

  // D1-3: W12 onboarding & W10 briefing parallel forms
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.emptyCue.search, '다른 검색어를 입력하거나 ⌘K로 요청해 보세요');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.errorFact.generic, '불러오기 실패');
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.jumpBackTitle, '브리핑을 시작하기 전에 보던 자리로 돌아갑니다');

  // D1-4: periods, unicode ellipsis, middle-dot separators
  assert.equal(LeftRail.boardListEmptyState({ total: 1, query: 'abc' }).message, '검색 결과가 없습니다');
  assert.equal(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.switcherSearchPlaceholder, '보드 검색…');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.ontology.heading, '온톨로지 진단');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.context.heading, '실행 맥락 · 결정 트레이스');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.heading, '복구 · 브리지 진단');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.connectionHeading, '브리지 연결 · 스키마');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.recoveryHeading, '최근 복구 · 오류 요약');
});

test('D4 (Option A): technical terms replaced with plain Korean and raw details folded', () => {
  // D4-1: deskMenuTitle hides MCP
  assert.equal(DebugInspector.UNIFIED_DEBUG_ENTRY_COPY.deskMenuTitle, '엔진·연결·자원 상태를 진단 서랍에서 보기');

  // D4-2: EG-Desk 연결 프로그램 outside DebugInspector
  assert.equal(ChatState.BRIDGE_PROGRAM_NAME, 'EG-Desk 연결 프로그램');
  assert.equal(ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.unavailable, '자료 추천 설정을 불러오지 못했습니다. EG-Desk 연결 프로그램을 확인해 주세요.');
  assert.equal(ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.unsupported, '이 EG-Desk 연결 프로그램은 자료 추천 설정을 지원하지 않습니다.');
  assert.equal(AccountSettingsView.decisionSettingsView(null, { connected: false }).keyLine, '확인할 수 없음 · EG-Desk 연결 프로그램이 준비되면 다시 확인합니다.');
  assert.equal(SurfaceState.bridgeConnectionNotice({ connected: true, bridge: { sourceMismatch: true } }).text, 'EG-Desk 연결 프로그램 버전이 맞지 않습니다 · 다시 시작 필요');

  // D4-3: PTY removed from restore card and terminal init
  assert.equal(RestoreCard.TERMINAL_RESTORE_REASON, '저장된 터미널 배치입니다. 이전 터미널 연결은 확인되지 않았습니다. 새 세션을 직접 열 수 있으며 이전 명령은 재실행하지 않습니다.');
  assert.equal(RestoreCard.restoreCardReasonKey(RestoreCard.TERMINAL_RESTORE_REASON), 'terminalEnded');
  const termInit = read('overlay/resources/egdesk-terminal-init.js');
  assert.ok(termInit.includes('이 연결에서는 터미널 크기 변경을 지원하지 않습니다.'));
  assert.ok(termInit.includes('대화형 입력과 창 크기 변경을 지원하지 않는 연결입니다.'));

  // D4-4: payload, bytes, hash, SHA-256, UTF-8
  assert.equal(InputContext.INPUT_CONTEXT_COPY.deliveryRecordUnavailable, '전달된 자료 기록을 확인할 수 없습니다.');
  assert.equal(InputContext.INPUT_CONTEXT_COPY.binaryBoundary(42), '보관된 바이너리 원문 · 42바이트 · 텍스트 미리보기 없음');
  assert.equal(InputContext.INPUT_CONTEXT_COPY.deliveredTextAria, '실제로 전달된 원문');
  assert.equal(FileView.FILE_META_COPY.sizeBytes(128), '128바이트');
  assert.equal(FileView.FILE_META_COPY.checksumShort('abcdef0123456789'), '확인값 abcdef012345');
  assert.equal(BoardAgentAsk.BOARD_AGENT_ASK_LIMIT_COPY.excerptError, '발췌문은 각각 최대 1,500바이트(한글 약 500자) 이하여야 하며 특수 제어 문자를 넣을 수 없습니다.');
  assert.equal(ReviewHandoff.REVIEW_LIMIT_COPY.fieldByteLimit('질문', 1500), '질문 항목은 최대 1,500바이트(한글 약 500자) 이하여야 합니다.');

  // D4-5: Smart Read, Lead Agent, loopback
  assert.match(ChatState.claudeContextSendErrorText('CLAUDE_CONTEXT_READER_UNSUPPORTED'), /자동 부분 읽기/);
  assert.equal(BoardThread.boardSendErrorText('BOARD_ENGINE_UNSUPPORTED').includes('대표 Agent'), true);
  assert.equal(BoardThread.boardSendErrorText('BOARD_CONTEXT_SCOPE').includes('대표 Agent 한 명만'), true);
  assert.ok(read('overlay/resources/EGDeskJointBoardView.sys.mjs').includes('로컬 주소(localhost)를 입력해 주세요.'));

  // D4-6: agy removed from prose, command separated
  assert.equal(ChatState.ANTIGRAVITY_UI_TEXT.notInstalledTitle, 'Antigravity 도구 설치 필요');
  assert.equal(ChatState.ANTIGRAVITY_UI_TEXT.notInstalledSub, '이 컴퓨터에 공식 Antigravity 도구(1.5.24 이상)를 설치한 뒤 다시 확인해 주세요.');
  assert.equal(ChatState.ANTIGRAVITY_UI_TEXT.loginCommand, 'agy acp --login');
  assert.doesNotMatch(ChatState.ANTIGRAVITY_UI_TEXT.signedOutHint, /\bagy\b/);
  const agyView = AccountSettingsView.antigravityAccountView([{ id: 'antigravity', installed: true, status: 'loginRequired', profiles: [{ id: 'p', active: true, auth: { status: 'signedOut' } }] }], { connected: true });
  assert.equal(agyView.loginCommand, 'agy acp --login');

  // D4-7: ontology source copy localized, runtime replacement removed
  assert.deepEqual(OntoCard.ONTO_CARD_MACHINE_TEXT, []);
  const ontoSrc = read('overlay/resources/surface/EGDeskSurfaceOntology.mjs');
  for (const s of ['기억 기록', '시간별 기억과 관계를 살펴보는 기억 지도', '표시할 내용이 없습니다.', '이 시점에는 기록이 없습니다', '개념 분포 미니맵']) {
    assert.ok(ontoSrc.includes(s), s);
  }

  // D4-8: host activity copy localized and epoch folded
  assert.equal(HostActivityView.HOST_ACTIVITY_COPY.factLease, '입력 권한');
  assert.equal(HostActivityView.HOST_ACTIVITY_COPY.factGate, '조작 잠금');
  assert.equal(HostActivityView.HOST_ACTIVITY_COPY.factAgent, '화면 감시');
  assert.equal(HostActivityView.HOST_ACTIVITY_COPY.gateOpen, '조작 허용됨');
  assert.equal(HostActivityView.HOST_ACTIVITY_COPY.gateClosed, '조작 잠김');
  assert.equal(HostActivityView.HOST_GATE_REASON_LABELS['heartbeat-missing'], '화면 감시 연결 없음');

  // D4-9: gesture Korean status, folded tech details, parenthesized error codes
  assert.deepEqual(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.errorKinds, {
    reset: '연결 끊김 (ECONNRESET)',
    timeout: '응답 시간 초과 (ETIMEDOUT)',
    timedOut: '응답 시간 초과 (timed out)',
  });
  const surface = read('overlay/JS/eg-desk-surface.uc.js');
  assert.ok(surface.includes('입력 보조: 동작 중 (${ms}ms)'));
  assert.equal(surface.includes("payload.kind.replace('gestureScroll'"), false);
});

test('D5 (Option A): drifted copy unified into single constants', () => {
  // D5-1
  assert.equal(ViewportExtras.RETURN_BUTTON_COPY.disabledTitle, '돌아갈 자리가 없습니다. 전체 보기·미니맵·찾기로 이동한 뒤에 쓸 수 있습니다.');
  assert.equal(ViewportExtras.returnButtonView(false).title, ViewportExtras.RETURN_BUTTON_COPY.disabledTitle);
  assert.equal(ViewportExtras.RETURN_BUTTON_COPY.disabledTitle.includes('\u2014'), false);

  // D5-2 (now aligned with D2-1 보드)
  assert.equal(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.switcherSave, '현재 보드 저장');
  assert.equal(read('overlay/JS/eg-desk-surface.uc.js').includes('선택한 Board 저장'), false);

  // D5-3
  assert.equal(ChatState.CHAT_REPLY_DELIVERY_COPY.unconfirmed, '답변 전달 여부를 확인하지 못했습니다. 현재 상태를 다시 확인해 주세요.');
  assert.equal(ChatState.CHAT_REPLY_DELIVERY_COPY.failed, '답변 전달 여부를 확인하지 못했습니다.');
  assert.equal(read('overlay/JS/eg-desk-surface.uc.js').includes('응답 전달 여부'), false);

  // D5-4
  assert.equal(ChatState.COMPUTER_CONTROL_OFF_ROW_TEXT, 'EG-Desk 대화에서는 꺼짐');
  assert.equal(ChatState.computerControlView({ policy: 'off', verified: true }).statusLabel, 'EG-Desk 대화에서는 꺼짐');
  assert.equal(ChatState.USAGE_STALE_NOTE_TEXT, '확인한 지 오래되어 실제와 다를 수 있습니다.');

  // D5-5
  assert.equal(ChatState.LOGIN_CREDENTIAL_PRIVACY_NOTE, 'EG-Desk는 로그인 정보를 읽거나 보관하지 않습니다.');
  assert.ok(ChatState.ANTIGRAVITY_UI_TEXT.signedOutHint.includes(ChatState.LOGIN_CREDENTIAL_PRIVACY_NOTE));
  assert.ok(ChatState.ANTIGRAVITY_UI_TEXT.loginStarted.includes(ChatState.LOGIN_CREDENTIAL_PRIVACY_NOTE));

  // D5-6
  assert.equal(DockLayout.DOCK_NEW_CARD_ITEMS.find(item => item.id === 'ide').label, '개발(IDE)');
  assert.equal(ChatState.COMMON_STATUS_COPY.loading, '불러오는 중…');
  assert.equal(BrowserChrome.BROWSER_LOADING_LABEL, '불러오는 중…');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.loadingLabel, '불러오는 중…');
  assert.equal(ProcedureView.COPY.listLoading, '불러오는 중…');
});

test('D2 and D3 adopted Option A terms (Z-C5b)', () => {
  // D2 adopted
  assert.equal(DockLayout.DOCK_OPEN_ITEMS.find(i => i.id === 'browser').label, '브라우저');
  assert.equal(DockLayout.DOCK_CLOSE_ITEMS[0].label, '선택한 카드 닫기');
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.cardKindLabels.browser, '브라우저');
  assert.equal(MaximizeHud.presentationBadge('Card', 'maximized').name, '카드');
  assert.equal(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.switcherTitle, '보드');

  // D3 adopted
  assert.equal(DockLayout.DOCK_NEW_CARD_ITEMS.find(i => i.id === 'ontology').label, '기억 지도');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.drawerTitle, '진단 서랍');
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.jumpBackLabel, '출발 위치로');
  assert.equal(RestoreCard.RESTORE_CARD_TEXT.identityMissing, '원래 분리 환경을 찾지 못해, 다른 환경으로 대신 열지 않았습니다.');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.toggleCloseTitle, '첨부 · 실행 프로젝트 접기 (Alt+.)');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.speechHintAttachAction, '자료 첨부');
});

test('Z-S12 (D1/D2/D3 helper receipts): declarative 합니다체 and unified terms with zero residual 해요체', () => {
  // Exact D1 Option A 합니다체 + D2/D3 terms (보드, 기억 지도)
  assert.equal(CHAT_SETTINGS_TALK_TEXT.more, '이 대화는 더 꼼꼼하게 답하도록 바꿨습니다');
  assert.equal(CHAT_SETTINGS_TALK_TEXT.faster, '이 대화는 더 빠르게 답하도록 바꿨습니다');

  assert.equal(MEMO_BY_TALK_TEXT.created, '메모로 남겼습니다');
  assert.equal(MEMO_BY_TALK_TEXT.undone, '메모를 지웠습니다');

  assert.equal(MEMBRAIN_AUTO_TEXT.recorded('요약'), '기억 지도에 기록했습니다: 요약');
  assert.equal(MEMBRAIN_AUTO_TEXT.reverted, '방금 기록을 되돌렸습니다');
  assert.equal(MEMBRAIN_AUTO_TEXT.undone('요약'), '기록을 되돌렸습니다: 요약');

  assert.equal(MEMBRAIN_CONFLICT_TEXT.replaced('요약'), '새 값으로 바꿔 기록했습니다: 요약');
  assert.equal(MEMBRAIN_CONFLICT_TEXT.conflict('요약'), '기존 기록과 달라 둘 다 남겼습니다: 요약');

  assert.equal(BOARD_BIND_TALK_TEXT.bound('출고 점검'), '이 대화를 보드 출고 점검에 연결했습니다');
  assert.equal(BOARD_BIND_TALK_TEXT.bound('물류 보드'), '이 대화를 물류 보드에 연결했습니다');
  assert.equal(BOARD_BIND_TALK_TEXT.bound('물류 Board'), '이 대화를 물류 Board에 연결했습니다');
  assert.equal(BOARD_BIND_TALK_TEXT.cleared, '이 대화의 보드 연결을 끊었습니다');
  assert.equal(BOARD_BIND_TALK_TEXT.undoneTo('가을 기획'), '이 대화의 보드 연결을 되돌렸습니다: 가을 기획');
  assert.equal(BOARD_BIND_TALK_TEXT.undoneNone, '이 대화의 보드 연결을 되돌렸습니다: 연결 없음');

  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('책', '출고 점검'), '카드 책을 보드 출고 점검에 넣었습니다');
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('메모', '물류 보드'), '카드 메모를 물류 보드에 넣었습니다');
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.added('Codex 149', '물류 Board'), '카드 Codex 149를 물류 Board에 넣었습니다');
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.removed('메모', '가을 기획'), '카드 메모를 보드 가을 기획에서 뺐습니다');
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.undoneTo('메모', '가을 기획'), '카드 메모의 소속을 되돌렸습니다: 보드 가을 기획');
  assert.equal(BOARD_MEMBERSHIP_TALK_TEXT.undoneNone('메모'), '카드 메모의 소속을 되돌렸습니다: 소속 없음');

  // Zero residual declarative 해요체 across the 3 primary and 3 adjacent receipt helper files
  const helperReceiptFiles = [
    'helper/egdesk-chat-settings-talk.mjs',
    'helper/egdesk-memo-by-talk.mjs',
    'helper/egdesk-membrain-auto.mjs',
    'helper/egdesk-membrain-conflict.mjs',
    'helper/egdesk-board-bind-talk.mjs',
    BOARD_MEMBERSHIP_TALK_REL,
  ];
  for (const rel of helperReceiptFiles) {
    const codeOnly = read(rel).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(codeOnly, /(?:어요|아요|예요|에요|해요)/u, `${rel} must not contain declarative 해요체`);
  }
});
