import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as DockLayout from '../overlay/resources/EGDeskDockLayout.sys.mjs';
import * as BriefingFlow from '../overlay/resources/EGDeskBriefingFlow.sys.mjs';
import * as BriefingState from '../overlay/resources/EGDeskBriefingState.sys.mjs';
import * as MaximizeHud from '../overlay/resources/EGDeskMaximizeHud.sys.mjs';
import * as DebugInspector from '../overlay/resources/EGDeskDebugInspector.sys.mjs';
import * as ProgressiveDisclosure from '../overlay/resources/EGDeskProgressiveDisclosure.sys.mjs';
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs';
import * as ChatFirstComposer from '../overlay/resources/EGDeskChatFirstComposer.sys.mjs';
import * as RestoreCard from '../overlay/resources/EGDeskRestoreCard.sys.mjs';
import * as BrowserAccountContext from '../overlay/resources/EGDeskBrowserAccountContext.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';
import * as BoardThread from '../overlay/resources/EGDeskBoardThread.sys.mjs';
import * as BoardConsent from '../overlay/resources/EGDeskBoardConsent.sys.mjs';
import * as BoardLifecycle from '../overlay/resources/EGDeskBoardLifecycle.sys.mjs';
import * as BoardMembership from '../overlay/resources/EGDeskBoardMembership.sys.mjs';
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs';
import * as ThreadRouting from '../overlay/resources/EGDeskThreadRouting.sys.mjs';
import * as LeftRail from '../overlay/resources/EGDeskLeftRail.sys.mjs';
import * as RecoveryState from '../overlay/resources/EGDeskRecoveryState.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as AccountSettingsView from '../overlay/resources/EGDeskAccountSettingsView.sys.mjs';
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs';
import * as ChatStatusView from '../overlay/resources/EGDeskChatStatusView.sys.mjs';
import * as ContextSuggestSettings from '../overlay/resources/EGDeskContextSuggestSettings.sys.mjs';
import * as ProcedureView from '../overlay/resources/EGDeskProcedureView.sys.mjs';
import * as DisplaySettings from '../overlay/resources/EGDeskDisplaySettings.sys.mjs';
import * as RecordStatus from '../overlay/resources/EGDeskRecordStatus.sys.mjs';
import * as RailSearchView from '../overlay/resources/EGDeskRailSearchView.sys.mjs';
import * as RevealTransition from '../overlay/resources/EGDeskRevealTransition.sys.mjs';
import * as OntoCard from '../overlay/resources/EGDeskOntoCard.sys.mjs';
import * as OntologyMapV2 from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs';
import * as PlaceTopics from '../overlay/resources/EGDeskPlaceTopics.sys.mjs';
import * as MembrainOntology from '../overlay/resources/EGDeskMembrainOntology.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as BrowserChrome from '../overlay/resources/EGDeskBrowserChrome.sys.mjs';
import * as PortableState from '../overlay/resources/EGDeskPortableState.sys.mjs';
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs';
import * as BoardAgents from '../overlay/resources/EGDeskBoardAgents.sys.mjs';
import * as BoardDraw from '../overlay/resources/EGDeskBoardDraw.sys.mjs';
import * as PlaceNav from '../overlay/resources/EGDeskPlaceNav.sys.mjs';
import { PROFILE_TEMPLATES } from '../helper/egdesk-profile-store.mjs';
import { BROWSER_GRANT_PATHS } from '../helper/egdesk-browser-grant-path.mjs';
import { PLACE_TOPIC_TEXT as HELPER_PLACE_TOPIC_TEXT } from '../helper/egdesk-place-topics.mjs';
import { boardVisualNames } from '../helper/egdesk-board-visual-packet.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(appDir, rel), 'utf8').replace(/\r\n/g, '\n');

test('D2-1 & D2-2: 보드 and 공유 보드 unified, duplicate Board Board prevented', () => {
  const copy = SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY;
  assert.equal(copy.switcherTitle, '보드');
  assert.equal(copy.switcherSearchPlaceholder, '보드 검색…');
  assert.equal(copy.switcherNewAction, '새 보드');
  assert.equal(copy.switcherSave, '현재 보드 저장');
  assert.deepEqual(copy.placeKinds, { personal: '개인 보드', shared: '공유 보드', library: '참고 보드' });
  assert.equal(copy.placeAttributes.personal, '내 책상');

  assert.equal(BoardMembership.NO_OPEN_BOARD_LABEL, '열린 보드가 없습니다');
  assert.equal(LeftRail.BOARD_LIST_EMPTY_COPY.noneSaved, '저장한 보드가 없습니다');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.emptyFact.board, '비어 있는 보드');
  assert.equal(CanvasLayout.minimapRowKindLabel({ kind: 'board', current: true }), '현재 보드');
  assert.equal(CanvasLayout.minimapRowKindLabel({ kind: 'board', current: false }), '보드');
  assert.equal(BoardAgents.BOARD_AGENT_TEXT.scopeLabels.board, '이 보드만');
  assert.equal(BoardDraw.BOARD_DRAW_TEXT.nameLabel, '보드 이름');
  assert.equal(PlaceTopics.PLACE_TOPIC_TEXT.groupLabel, '이 보드의 주제');
  assert.equal(HELPER_PLACE_TOPIC_TEXT.groupLabel, PlaceTopics.PLACE_TOPIC_TEXT.groupLabel);

  // Duplicate Board/보드 prevention in newThreadTitle
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류 Board'), '물류 Board 대화');
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류 보드'), '물류 보드 대화');
  assert.equal(BoardThread.BOARD_BIND_TEXT.newThreadTitle('물류'), '물류 보드 대화');
  assert.equal(PlaceNav.boardGoLabel('전산'), '보드 전산으로 이동');
  assert.equal(PlaceNav.boardGoLabel(''), '보드로 이동');

  // D2-2: 공유 보드 across joint modules
  assert.ok(read('overlay/resources/EGDeskJointBoardView.sys.mjs').includes("el('strong',{},'공유 보드')"));
  assert.ok(read('overlay/resources/EGDeskLayoutPhoto.sys.mjs').includes('const MEMBERSHIP = /^공유 보드$/;'));
  assert.ok(read('overlay/resources/EGDeskJointPresentation.sys.mjs').includes('공유 보드에서 열람 권한이 있어'));
  assert.ok(read('overlay/resources/EGDeskWorkbenchArrange.sys.mjs').includes('정리 조건을 충족하는 공유 보드 자료나'));
});

test('D2-3: 책상 unified across workspace labels, while app boundary keeps EG-Desk', () => {
  assert.equal(RevealTransition.DESK_REVEAL_TEXT.entryButtonTitle, '책상 보기 (Esc · ⌘-)');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.searchCommands.find(c => c.id === 'desk-menu').title, '책상 작업 메뉴');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.diagnostics.labels.deskStorage, '책상 저장소');
  assert.equal(InputContext.SEND_SCOPE_TEXT.boundary, '고른 자료만 보냅니다. 보이는 화면이나 책상 전체는 보내지 않습니다.');
  assert.equal(PortableState.portablePreviewView({ scope: 'desk', desk: true }).headline, '책상 전체');
  assert.ok(read('overlay/resources/egdesk-start.html').includes('>책상 시작</button>'));

  const surface = read('overlay/JS/eg-desk-surface.uc.js');
  assert.ok(surface.includes("title: '책상 작업', 'aria-label': '책상 작업'"));
  assert.ok(surface.includes("class: 'egd-rail-switcher', title: '보드 목록', 'aria-label': '보드 목록'"));
  assert.ok(!surface.includes("'aria-label': '책상 · 보드 목록'"));

  // Z-S1 conditional rule: product boundary outside-app control keeps EG-Desk
  assert.ok(surface.includes("el('strong', {}, 'EG-Desk 밖 조작')"));
  assert.ok(surface.includes("}, 'EG-Desk 밖 조작 보기'))"));
  assert.ok(read('overlay/resources/EGDeskHostActivityView.sys.mjs').includes("element.setAttribute('aria-label', 'EG-Desk 밖 조작')"));
  assert.equal(surface.includes("'Desk 밖 조작'"), false);
  assert.equal(surface.includes("'Desk 밖 조작 보기'"), false);
});

test('D2-4: 카드 and Korean card kinds unified, restore cards localized, OS window controls keep 창', () => {
  assert.deepEqual(
    DockLayout.DOCK_OPEN_ITEMS.map(i => [i.id, i.label]),
    [['chat', '대화'], ['memo', '메모'], ['browser', '브라우저'], ['terminal', '터미널']],
  );
  assert.equal(DockLayout.DOCK_CLOSE_ITEMS[0].label, '선택한 카드 닫기');
  assert.equal(DockLayout.dockCloseState({ windows: 0, marks: 0 }).title, '선택한 카드 닫기 · 선택한 카드가 없습니다');
  assert.equal(DockLayout.dockCloseState({ windows: 2, marks: 1 }).title, '선택한 카드 2개 닫기 · 표식 1개 지우기');
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.cardKindLabels.browser, '브라우저');
  assert.equal(MaximizeHud.presentationBadge('Card', 'maximized').name, '카드');
  assert.equal(MaximizeHud.presentationBadge('Browser', 'maximized').name, '브라우저');
  assert.equal(RestoreCard.restoreCardTitle({ type: 'terminal' }).title, '터미널');
  assert.equal(RestoreCard.restoreCardTitle({ type: 'chat' }).title, '대화');
  assert.equal(RestoreCard.restoreCardTitle({ type: 'browser' }).title, '브라우저');
  assert.ok(read('overlay/resources/terminal.html').includes('<title>EG-Desk 터미널</title>'));
  assert.ok(read('overlay/resources/egdesk-terminal-init.js').includes('유지 중인 터미널에 다시 연결하거나 새 터미널을 열 수 있습니다.'));
  assert.ok(read('overlay/resources/surface/EGDeskSurfaceTerminal.mjs').includes("'유지 중인 터미널'"));

  // Edge dots use 카드 and never duplicate 카드 카드
  const dots = ViewportExtras.edgeDotModel(
    [{ id: 'c1', side: 'bottom', x: 100, y: 500, distance: 20 }],
    { titles: new Map([['c1', '카드']]), perSide: 3 },
  );
  assert.equal(dots[0].label, '아래쪽 화면 밖 · 카드로 이동');
  assert.equal(dots[0].label.includes('카드 카드'), false);

  // OS top-level window traffic lights keep 창
  const surface = read('overlay/JS/eg-desk-surface.uc.js');
  assert.ok(surface.includes("button('close', '창 닫기')"));
  assert.ok(surface.includes("button('minimize', '창 최소화')"));
  assert.ok(surface.includes("button('zoom', '창 전체화면 전환')"));
});

test('D2-5, D2-6, D2-7: 대화/대화방/보드 스레드, 캔버스 (JSON Canvas kept), 이 컴퓨터', () => {
  // D2-5
  assert.equal(ChatHistoryView.threadKindView('group').label, '보드 스레드');
  assert.equal(ChatHistoryView.threadKindView('group').createLabel, '새 보드 스레드');
  assert.equal(ThreadRouting.MOVE_TO_BOARD_LABEL, '보드 스레드로 옮기기');
  assert.equal(ThreadRouting.PICK_TARGET_TITLE, '어느 보드 스레드로 옮길까요?');
  assert.equal(ThreadRouting.NEW_BOARD_THREAD_LABEL, '새 보드 스레드 만들기');
  assert.equal(ThreadRouting.SENT_TO_THREAD_TEXT, '보드 스레드로 보냄');
  assert.equal(ProcedureView.COPY.runSent, '실행 요청을 대화로 보냈습니다.');
  assert.equal(ContextSuggestSettings.CONTEXT_SUGGEST_SETTINGS_TEXT.intro, '지금 보이는 자료 가운데 더 필요한 것이 있으면 Agent가 대화에서 묻습니다. 언제 물을지와 묻지 않을 곳을 정합니다.');
  assert.equal(MaximizeHud.pinControlCopy('pinned').title, '고정 해제 · 대화가 카드 위로 겹쳐 보입니다');
  assert.equal(MaximizeHud.pinControlCopy('peek').title, '대화를 옆에 고정 · 크게 보는 카드가 그만큼 좁아집니다');
  assert.equal(BROWSER_GRANT_PATHS.interact.item, '대화 조작 허용');
  assert.equal(BROWSER_GRANT_PATHS.observe.item, '대화에 읽기 첨부');
  assert.ok(read('overlay/JS/eg-desk-surface.uc.js').includes("el('div', { class: 'egd-codex-thread-home-title' }, '대화')"));

  // D2-6 (W2-A: search palette distinguishes 전체 / 카드 / 저장한 보드; canvas is the whole space)
  assert.equal(SurfaceState.railSearchSectionLabel('card'), '카드');
  assert.equal(RailSearchView.scopeLabel('canvas'), '카드');
  assert.equal(BriefingState.briefingRegionLabel({}, 0).rangeText, '캔버스 영역');
  assert.equal(LeftRail.boardRailRows([{ id: 'b1', title: '샘플', saved: true, count: 1 }], { openBoardIds: ['b1'] })[0].tooltip, '샘플 · 캔버스에 열려 있음 · 항목 1개');
  assert.ok(read('overlay/resources/EGDeskBoardExport.sys.mjs').includes('JSON Canvas 파일을 저장했습니다.'));

  // D2-7
  assert.equal(ChatStatusView.LOCAL_HISTORY_ONLY_TEXT, '이 컴퓨터에 있는 대화만 표시됩니다');
  assert.equal(BrowserChrome.browserSecurityLabel(BrowserChrome.browserSecurityKind('file:///tmp/a.txt')), '이 컴퓨터');
  assert.equal(RecordStatus.recordStatusView({ savedAt: Date.UTC(2026, 0, 1, 1, 2, 3), failed: false }).text.startsWith('이 컴퓨터에 기록됨 '), true);
  assert.equal(DisplaySettings.themeChoices()[0].note, '이 컴퓨터의 밝게·어둡게 설정을 따릅니다.');
  assert.equal(ChatState.contextResolverErrorText('CONTEXT_LOOPBACK_REQUIRED'), '이 컴퓨터의 EG-Desk 화면에서만 자료 추천을 받을 수 있습니다.');
  assert.equal(RecoveryState.DESK_STORE_NOTICES.deskFailed, '책상을 복구 기록에 남기지 못했습니다. 이 컴퓨터 설정에는 그대로 저장했습니다.');
});

test('D3-1..D3-9: all 9 feature/screen names follow Option A and Z-S1 refinements', () => {
  const surface = read('overlay/JS/eg-desk-surface.uc.js');

  // D3-1: 6 default agent profiles fully Korean, Chat chip disambiguated as 일반 대화
  const profileBlock = surface.slice(
    surface.indexOf('const CODEX_AGENT_PROFILE_DEFS = ['),
    surface.indexOf('const CODEX_AGENT_PROFILES ='),
  );
  const rows = [...profileBlock.matchAll(/id: '([^']+)',\n\s+label: '([^']+)',\n\s+name: '([^']+)'/g)].map(m => [m[1], m[2], m[3]]);
  assert.deepEqual(rows, [
    ['conversational-coding', '일반 대화', '대화형 코딩 도우미'],
    ['tool-operator', '도구', '기본 도구 실행기'],
    ['coding-project-manager', '계획·조율', '프로젝트 조율 에이전트'],
    ['codebase-explorer', '탐색', '코드베이스 탐색기'],
    ['implementation-worker', '구현', '구현 담당'],
    ['review-verifier', '검증', '검토·검증 담당'],
  ]);
  assert.deepEqual(
    PROFILE_TEMPLATES.map(t => [t.id, t.body.name]),
    rows.map(([id, , name]) => [id, name]),
  );

  // D3-2: 기억 지도 in general UI, 온톨로지 진단 inside diagnostic drawer
  assert.equal(DockLayout.DOCK_NEW_CARD_ITEMS.find(i => i.id === 'ontology').label, '기억 지도');
  assert.equal(OntoCard.ONTO_CARD_TEXT.mapLabel, '기억 지도');
  assert.equal(ProgressiveDisclosure.PROGRESSIVE_DISCLOSURE_COPY.groupLabels.ontologyMap, '기억 지도');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.ontologyMap, '기억 지도가 열렸습니다');
  assert.equal(MembrainOntology.RECORD_LINK_TEXT.openHint, '기억 지도에서 보기');
  assert.equal(PlaceTopics.PLACE_TOPIC_TEXT.chipHint, '기억 지도에서 열기');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.tabs.ontology, '온톨로지 진단');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.ontology.heading, '온톨로지 진단');

  // D3-3: 진단 서랍 / 진단
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.drawerTitle, '진단 서랍');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.triggerLabel, '진단');
  assert.equal(DebugInspector.UNIFIED_DEBUG_DRAWER_COPY.openFromDetailLabel, '진단 서랍에서 보기');
  assert.equal(ProgressiveDisclosure.PROGRESSIVE_DISCLOSURE_COPY.groupLabels.diagnosticsDebug, '진단 서랍');
  assert.equal(FirstRun.FIRST_RUN_CALM_ONBOARDING_COPY.unlockLive.diagnosticsDebug, '진단 서랍이 열렸습니다');
  assert.equal(OntologyMapV2.ONTOLOGY_HUMAN_MAP_TEXT.debugToggle, '진단');

  // D3-4: 책상 빠른 정리 / 보드 빠른 정리 / 정리
  assert.equal(SurfaceState.PLACE_OBJECT_ONTOLOGY_COPY.switcherArrange, '책상 빠른 정리');
  assert.ok(surface.includes("item('보드 빠른 정리',"));
  assert.equal(surface.includes('지금 책상 빠른 정리'), false);
  const jointPres = read('overlay/resources/EGDeskJointPresentation.sys.mjs');
  assert.ok(jointPres.includes("v.overall?'책상 빠른 정리':'내 화면 구성'"));
  assert.ok(jointPres.includes("tidy:'내 책상 정리 적용'"));
  assert.equal(jointPres.includes('정돈'), false);
  assert.equal(boardVisualNames.tidy, '자리를 살려 전체 정리');

  // D3-5: 분리 환경
  assert.equal(RestoreCard.RESTORE_CARD_TEXT.identityMissing, '원래 분리 환경을 찾지 못해, 다른 환경으로 대신 열지 않았습니다.');
  assert.equal(BrowserAccountContext.accountPickerModel({ currentUserContextId: 0 }).summary, '분리 환경: 기본');
  assert.equal(BrowserAccountContext.planAccountSwitch({ currentUserContextId: 0, targetUserContextId: 1, url: 'about:blank' }).message, '웹 페이지(http/https)에서만 분리 환경을 바꿀 수 있습니다.');
  assert.equal(surface.includes('Browser 컨텍스트'), false);

  // D3-6: Codex / Claude / Antigravity English fixed, `codex` CLI code, Claude Code install/update
  assert.equal(ChatState.PROFILE_CEILING_UNSUPPORTED_TEXT.includes('Codex 엔진'), true);
  assert.equal(ChatState.PROFILE_CEILING_UNSUPPORTED_TEXT.includes('코덱스'), false);
  assert.equal(AccountSettingsView.accountActionOutcome('signout', { isLoggedIn: false }).text, '로그아웃했습니다. 터미널의 `codex`도 다시 로그인해야 합니다.');
  assert.equal(AccountSettingsView.claudeAccountView([{ id: 'claude', installed: false }], { connected: true }).title, 'Claude Code 설치 필요');
  assert.equal(surface.includes('코덱스 어시스턴트'), false);
  assert.equal(surface.includes('이 Mac의 codex'), false);

  // D3-7: camera position vs time-axis 시점
  assert.equal(BriefingFlow.CANVAS_ANSWER_BRIEFING_COPY.jumpBackLabel, '출발 위치로');
  assert.ok(read('overlay/resources/EGDeskJointBoardView.sys.mjs').includes('개인 책상·화면 위치는 움직이지 않습니다.'));
  assert.ok(jointPres.includes('내 화면 위치와 배치에만 반영됩니다.'));
  assert.equal(OntoCard.ONTO_CARD_TEXT.emptyPhase, '이 시점에는 기록이 없습니다');

  // D3-8: 삭제 for permanent destruction vs 지우기 for clear/dismiss
  const purge = BoardLifecycle.boardPurgePrompt({ title: '테스트', count: 2, keepsHistory: true });
  assert.equal(purge.lines[0], '저장된 구성(항목 2개)이 이 컴퓨터의 보드 목록에서 삭제되고 되돌릴 수 없습니다.');
  assert.equal(purge.lines[2], '이미 남겨 둔 버전 기록은 이 삭제로 삭제되지 않습니다.');
  const changeRev = read('overlay/resources/EGDeskChangeReview.mjs');
  assert.ok(changeRev.includes('삭제한 파일은 여기서 되살리지 않습니다.'));
  assert.ok(changeRev.includes('Agent가 만든 그대로인 이 파일을 삭제할까요?'));
  assert.equal(AccountSettingsView.DECISION_PROVIDER_UI_TEXT.deleteKey('OpenAI'), 'OpenAI 키 삭제');
  assert.equal(BoardConsent.BOARD_CONSENT_TEXT.topicTitles.topicSave.includes('저장본을 삭제합니다'), true);
  assert.ok(surface.includes("title: '검색어 지우기 (찾기 범위는 유지)'"));

  // D3-9: W13 composer copy & Korean file shortcut root labels (데스크톱 fixed)
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.toggleCloseTitle, '자료 첨부 접기 (Alt+.)');
  assert.equal(ChatFirstComposer.CHAT_FIRST_COMPOSER_COPY.speechHintAttachAction, '자료 첨부');
  const rootsBlock = surface.slice(surface.indexOf('function railSearchFileRoots()'), surface.indexOf('const seen = new Set();', surface.indexOf('function railSearchFileRoots()')));
  assert.deepEqual(
    [...rootsBlock.matchAll(/\{\s*label:\s*'([^']+)'/g)].map(m => m[1]),
    ['프로젝트', '데스크톱', '문서', '다운로드'],
  );
});
