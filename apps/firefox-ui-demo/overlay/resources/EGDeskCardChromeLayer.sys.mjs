// EGDeskCardChromeLayer.sys.mjs (임시 이름: Lane P1 card chrome layer module)
//
// Separates Card Chrome (Layer 2) from Card Content (Layer 1) inside
// #egd-canvas-viewport:
//   - Layer 1 (#egd-canvas-layer): card content, scales with camera zoom.
//   - Layer 2 (#egd-card-chrome-layer): fixed screen-size card chrome
//     (move handle, title, window buttons, resize hit zones) tracking each
//     visible card's screen rectangle via a single coalesced rAF.
//   - Layer 3 (Desk HUD siblings): topbar, dock, rail, side-dock, minimap.
//
// Gecko ChromeUtils.importESModule + Node.js ESM dual-compatible.

// 임시 이름: capability, env flag, root attribute, and host element ID.
export const CARD_CHROME_LAYER_FLAG = 'EGDESK_CARD_CHROME_LAYER';
export const CARD_CHROME_LAYER_CAPABILITY = 'cardChromeLayer';
export const CARD_CHROME_LAYER_ROOT_ATTR = 'data-egd-card-chrome-layer';
export const CARD_CHROME_LAYER_ID = 'egd-card-chrome-layer';
// 임시 이름 (Lane FOCUSTAB, 기본 꺼짐): 집중 보기·2분할 중 비집중 카드 크롬 Tab 정지점 제외 + 데스크 화면 밖 카드 바 Tab 유지 및 포커스 시 카메라 이동.
export const CARD_CHROME_FOCUS_TAB_FLAG = 'EGDESK_CHROME_FOCUS_TAB';
export const CARD_CHROME_FOCUS_TAB_CAPABILITY = 'chromeFocusTab';
export const CARD_CHROME_OFFSCREEN_ATTR = 'data-chrome-offscreen';
export const CARD_CHROME_FOCUS_EXCLUDED_ATTR = 'data-chrome-focus-excluded';
export const CARD_CHROME_OFFSCREEN_PARK_TOP_PX = -120;

export const CARD_CHROME_BAR_HEIGHT_PX = 32;
export const CARD_CHROME_NARROW_WIDTH_PX = 120;
// 임시 이름: 좁은 카드 제목 최소 폭 확보를 위한 단계별 폭 기준(120~149px: 닫기만, 150~259px: 집중 보기+닫기, 260px~: 전체)
export const CARD_CHROME_TIGHT_WIDTH_PX = 150;
export const CARD_CHROME_COMPACT_WIDTH_PX = 260;
export const CARD_CHROME_BOARD_COMPACT_WIDTH_PX = 380; // 임시 이름(승인 대기): W8-D6 좁은 카드 보드 칩 콤팩트 전환 폭 기준
export const CARD_CHROME_MIN_RESIZE_SCREEN_PX = 48;
export const CARD_CHROME_TOPBAR_HEIGHT_PX = 52;
export const CARD_CHROME_OFFSCREEN_MARGIN_PX = 64;
// 임시 이름: 크롬 레이어 이동 시작 허용 목록(손잡이·제목만 허용)
export const CARD_CHROME_DRAG_HANDLE_SELECTOR = '.egd-card-chrome-grip, .egd-card-chrome-title, [data-chrome-drag="1"]';
// 임시 이름: 크롬 레이어 켜짐에서 비활성화할 카드 안 옛 창 단추 목록
export const LEGACY_CARD_CONTROL_SELECTOR = '.egd-card-dot, .egd-card-dot-close, .egd-card-dot-min, .egd-card-dot-max, .egd-desk-window-pin-side, [data-testid="window-pin-side-dock"], [data-testid="chat-move-to-panel"]';
// 임시 이름 (Lane P1F-d, R2-H2): 크롬 층을 그리는 룩의 루트 class. 크롬 층 규칙은 모두 이 class 아래에만 있으므로, 이 class 가 없으면 층을 켜지 않는다.
export const CARD_CHROME_LAYER_LOOK_CLASS = 'egd-design-virtual';
// 임시 이름 (Lane P1F-d, R2-H1): 가려짐 잘라 내기 영역의 바깥 여유. 항목(카드 화면 사각형) 기준으로 옆·아래는 이만큼, 위는 바 높이(32px)+이만큼.
// 크기 조절 손잡이(위 42px, 옆·아래 10px)와 초점 테두리를 모두 덮는다.
export const CARD_CHROME_OCCLUSION_OUTSET_PX = 16;
// 임시 이름 (Lane P1F-d, R2-H1): 항목에 남기는 가려짐 표시 속성(값 '0' | '1'). 화면 문구가 아니라 시험·진단용.
export const CARD_CHROME_OCCLUDED_ATTR = 'data-chrome-occluded';
// 임시 이름 (Lane N4FIX, 재감사 N-4): 크롬 층이 켜져 옛 제목 줄이 숨겨지는 동안, 그 줄에만 있던 기존 요소를 그대로 옮겨 보이게 한다(새 요소·새 문구 없음).
//   크롬 바 제목 오른쪽(창 단추 앞)으로: 옛 제목 줄의 직계 자식인 보드 이름표·보드 메뉴.
//   카드 머리 안, 숨긴 옛 제목 줄 바로 뒤(카드 본문 위쪽 줄, 층 1)로: 옛 제목 줄 안의 온톨로지 렌즈.
// 층이 꺼지거나 카드가 크롬 대상에서 빠지면 원래 부모의 원래 자리로 되돌린다.
export const CARD_CHROME_BAR_RELOCATE_CLASSES = Object.freeze(['egd-desk-window-board', 'egd-desk-window-board-menu']);
export const CARD_CHROME_HEAD_ROW_RELOCATE_CLASSES = Object.freeze(['egd-ontology-header-lens']);
// 임시 이름 (Lane N3OPT-D): 40% 이하 저배율에서 비활성 카드는 6px 간격-안전 상단 손잡이 띠, 활성·선택·호버 카드는 24px 콤팩트 바(손잡이+제목+닫기/집중)로 확장(기본 꺼짐).
export const CARD_CHROME_LOWZOOM_HYBRID_FLAG = 'EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID';
export const CARD_CHROME_LOWZOOM_HYBRID_CAPABILITY = 'lowZoomGripHybrid';
export const CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD = 0.405;
// 임시 이름 (Lane GRIP50): 저배율 손잡이 띠 경계 선택 설정(미설정 시 기본 0.405 불변, 예: 0.505 로 주면 50% 이하까지 적용).
export const CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_FLAG = 'EGDESK_N3OPT_LOWZOOM_GRIP_HYBRID_THRESHOLD';
export const CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_CAPABILITY = 'lowZoomGripHybridThreshold';
export const CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MIN = 0.05;
export const CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MAX = 0.99;
export const CARD_CHROME_LOWZOOM_HYBRID_RAIL_HEIGHT_PX = 6;
export const CARD_CHROME_LOWZOOM_HYBRID_COMPACT_HEIGHT_PX = 24;
// 임시 이름 (Lane GRIP50, R4-L8): N3OPTD CSS 의 바 최소 폭(compact 104px, rail 28px)과 가림 사각형 폭 하한을 일치시킨다.
export const CARD_CHROME_LOWZOOM_HYBRID_COMPACT_MIN_WIDTH_PX = 104;
export const CARD_CHROME_LOWZOOM_HYBRID_RAIL_MIN_WIDTH_PX = 28;
export const CARD_CHROME_LOWZOOM_HYBRID_ROOT_ATTR = 'data-egd-n3opt-d';
// 임시 이름 (Lane N6CORNER): N-6 크롬 모서리 크기 조절 손잡이(NW/NE) 외곽 이동(top: -44px; left/right: -12px) 단독 플래그(기본 꺼짐).
export const CARD_CHROME_CORNER_HANDLE_OUTSET_FLAG = 'EGDESK_CHROME_CORNER_HANDLE_OUTSET';
export const CARD_CHROME_CORNER_HANDLE_OUTSET_CAPABILITY = 'chromeCornerHandleOutset';
export const CARD_CHROME_CORNER_HANDLE_OUTSET_ROOT_ATTR = 'data-egd-chrome-corner-outset';
// 임시 이름 (Lane BACKBARDIM, 대표님 결정 16번 대안 나): 앞 카드에 가려진 뒤 카드 크롬 바를 숨기는 대신 흐리게 표시하고,
// 가려진 영역의 클릭·호버·드래그는 앞 카드가 받도록 분리한다(기본 꺼짐).
export const CARD_CHROME_OCCLUDED_BAR_DIM_FLAG = 'EGDESK_CHROME_OCCLUDED_BAR_DIM';
export const CARD_CHROME_OCCLUDED_BAR_DIM_CAPABILITY = 'chromeOccludedBarDim';
export const CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR = 'data-egd-chrome-occluded-bar-dim';
export const CARD_CHROME_OCCLUDED_DIM_ATTR = 'data-chrome-occluded-dim';
// Lane OCCDIM-B (흐림 켬 경로 내부 여유, 새 플래그 없음): Gecko app unit(1/60px) 의 절반(1/120px)을 넘는 겹침만 흐림 복제 대상으로 본다.
// 빠른 카메라 투영 부동소수 오차(관측 최대 8.5e-4px)로 생기는 0px² 일시 복제는 무시하고, 실제 1 app unit(1/60px) 겹침은 유지한다.
export const CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX = 1 / 120;
// 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나), 기본 꺼짐): 플래그가 켜지면 크롬 층 활성 카드 바에 기존 활성 머리 그라데이션을 적용한다.
export const CARD_CHROME_ACTIVE_BAR_HEAD_FLAG = 'EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD';
export const CARD_CHROME_ACTIVE_BAR_HEAD_CAPABILITY = 'cardChromeActiveBarHead';
export const CARD_CHROME_ACTIVE_BAR_HEAD_ROOT_ATTR = 'data-egd-active-bar-head';
// 임시 이름 (Lane PERFXLATE, 기본 꺼짐): 크롬 항목·오버레이·스크롤 레일 위치를 left/top 대신 transform(translate3d)로 이동하고 스크롤 레일 syncNow 캐시를 재사용한다.
export const CARD_CHROME_TRANSLATE_FLAG = 'EGDESK_CARD_CHROME_TRANSLATE';
export const CARD_CHROME_TRANSLATE_CAPABILITY = 'cardChromeTranslate';
export const CARD_CHROME_TRANSLATE_ROOT_ATTR = 'data-egd-card-chrome-translate';
// 임시 이름 (Lane PERFOCC, 기본 꺼짐): 순수 팬(줌·월드 기하·zIndex 불변) 중 가림 결과·clip-path·overlayOccluders 를 재사용하고,
// 일부 카드에만 dirtyMetadataIds 가 쌓였을 때 나머지 카드의 빠른 카메라 투영(useFastCamera)을 유지한다.
export const CARD_CHROME_OCCLUSION_CACHE_FLAG = 'EGDESK_CARD_CHROME_OCCLUSION_CACHE';
export const CARD_CHROME_OCCLUSION_CACHE_CAPABILITY = 'cardChromeOcclusionCache';
const CARD_CHROME_OCCLUSION_PURE_PAN_EPS = 1e-3;
// 임시 이름 (Lane LOOKOFFCHROME, 대표님 결정 16번 대안 (나), 기본 꺼짐): 룩 꺼짐에서도 화면 고정 크롬 층과 선택 링을 유지하고 옛 크롬은 숨기는 플래그.
export const CARD_CHROME_LOOKOFF_FLAG = 'EGDESK_CARD_CHROME_LOOKOFF';
export const CARD_CHROME_LOOKOFF_CAPABILITY = 'cardChromeLookOff';
export const CARD_CHROME_LOOKOFF_ROOT_ATTR = 'data-egd-card-chrome-lookoff';
export const CARD_CHROME_LOOKOFF_STYLE_ID = 'egd-card-chrome-lookoff-style';
const CARD_CHROME_XHTML_NS = 'http://www.w3.org/1999/xhtml';
// 임시 이름 (Lane P7CHROME-A, 결정 43-3, 기본 꺼짐): 브라우저 2번째 줄 툴바(.egd-desk-window-toolbar)·메모 타깃바(.egd-memo-targetbar)를 층 2 화면 고정 크기로 분리.
// 40% 이하(zoom <= 0.405)에서는 활성·선택·호버·초점 카드에만 보인다(23번과 같은 규칙).
export const CARD_CHROME_SUBBAR_FLAG = 'EGDESK_CARD_CHROME_SUBBAR';
export const CARD_CHROME_SUBBAR_CAPABILITY = 'cardChromeSubbar';
export const CARD_CHROME_SUBBAR_ROOT_ATTR = 'data-egd-card-chrome-subbar';
export const CARD_CHROME_SUBBAR_LOWZOOM_THRESHOLD = 0.405;
export const CARD_CHROME_BROWSER_SUBBAR_HEIGHT_PX = 32;
export const CARD_CHROME_MEMO_SUBBAR_HEIGHT_PX = 28;
// 임시 이름 (Lane PERFCHROME, 기본 꺼짐): 크롬 층 동기화 비용 줄이기 세 가지를 한 플래그로 묶는다(꺼짐이면 지금과 같음).
//   (1) 화면 밖 카드 바: 크롬 문서에는 전역 규칙 [hidden] { display: none !important } 가 있어 hidden 속성을 쓰면 바 프레임을 늘 지웠다 다시 만든다.
//       그래서 hidden 속성 대신 data-chrome-soft-hidden="1" 표시와 인라인 visibility:hidden 으로 숨긴다(프레임 유지).
//       visibility:hidden 이라 Tab 순서·접근성 트리·포인터 대상에서는 지금처럼 빠지고, 접근성 모듈은 이 표시를 hidden 과 같이 다룬다.
//   (2) 크롬 바로 카드 끌기: 끄는 동안 같은 카메라·뷰포트에서 실측한 사각형을 다시 쓰고, 끄는 카드와 서명이 바뀐(같이 움직인) 카드만 다시 잰다.
//   (3) 카메라 프레임: 카드 자체의 class·시맨틱 단계 속성만 바뀐 변화는 프레임 전체를 느린(전체 실측) 경로로 보내지 않고 그 카드만 다시 잰다.
//       처음 화면에 들어온 카드의 보드 이름표·메뉴를 이 모듈이 크롬 바로 옮기며 생긴 머리줄 빠짐 기록은 버린다(줌 중 전체 실측의 실제 원인, 측정으로 확인).
export const CARD_CHROME_PARTIAL_SYNC_FLAG = 'EGDESK_CARD_CHROME_PARTIAL_SYNC';
export const CARD_CHROME_PARTIAL_SYNC_CAPABILITY = 'cardChromePartialSync';
export const CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR = 'data-egd-card-chrome-partial-sync';
export const CARD_CHROME_SOFT_HIDDEN_ATTR = 'data-chrome-soft-hidden'; // 임시 이름 (Lane PERFCHROME): 플래그 켜짐에서 화면 밖 항목 표시(FOCUSTAB 의 data-chrome-offscreen 과 다름)
// 임시 이름 (Lane P7CHROME-B, 결정 43-3, EGDESK_CARD_CHROME_SUBBAR 공유, 기본 꺼짐): 온톨로지 렌즈 줄(22px)·채팅 대화 머리줄(40px)·최소화 타일(96px) 층 2 화면 고정 크기 분리.
export const CARD_CHROME_ONTOLOGY_SUBBAR_HEIGHT_PX = 22;
export const CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX = 40;
export const CARD_CHROME_MINIMIZED_TILE_SIZE_PX = 96;
// 임시 이름 (Lane R6CACHE): 빠른 카메라 동기화(fastCamera) 종료 뒤 CSS 전용 기하 변화(물리 플래그 transform·focus-stage 테두리 등)를 1회 실측하는 안전망 지연(ms).
export const CARD_CHROME_CAMERA_SETTLE_MS = 200;
// 임시 이름 (Lane TOPCLAMP, 기본 꺼짐): 결정 25번 대안 (나) · 추가 29 대안.
// 켜지면 카드 윗변이 화면(또는 2분할 창) 위로 나갔을 때 크롬 층 바를 화면 위쪽 안에 붙이고, 카드가 화면 밖으로 완전히 나가면 바도 숨긴다.
export const CARD_CHROME_TOP_CLAMP_FLAG = 'EGDESK_CARD_CHROME_TOP_CLAMP';
export const CARD_CHROME_TOP_CLAMP_CAPABILITY = 'cardChromeTopClamp';
export const CARD_CHROME_TOP_CLAMP_ROOT_ATTR = 'data-egd-chrome-top-clamp';
export const CARD_CHROME_TOP_CLAMPED_ATTR = 'data-chrome-top-clamped';

export const CARD_CHROME_RESIZE_SPECS = Object.freeze([
  Object.freeze({ name: 'n', cls: 'egd-card-chrome-resize-n', edges: Object.freeze({ top: true }) }),
  Object.freeze({ name: 'e', cls: 'egd-card-chrome-resize-e', edges: Object.freeze({ right: true }) }),
  Object.freeze({ name: 's', cls: 'egd-card-chrome-resize-s', edges: Object.freeze({ bottom: true }) }),
  Object.freeze({ name: 'w', cls: 'egd-card-chrome-resize-w', edges: Object.freeze({ left: true }) }),
  Object.freeze({ name: 'nw', cls: 'egd-card-chrome-resize-nw', edges: Object.freeze({ top: true, left: true }) }),
  Object.freeze({ name: 'ne', cls: 'egd-card-chrome-resize-ne', edges: Object.freeze({ top: true, right: true }) }),
  Object.freeze({ name: 'se', cls: 'egd-card-chrome-resize-se', edges: Object.freeze({ bottom: true, right: true }) }),
  Object.freeze({ name: 'sw', cls: 'egd-card-chrome-resize-sw', edges: Object.freeze({ bottom: true, left: true }) }),
]);

const KIND_ICON_BY_CARD_KIND = Object.freeze({
  chat: 'chat',
  browser: 'browser',
  terminal: 'terminal',
  file: 'file',
  'input-evidence': 'file',
  memo: 'note',
  ontology: 'ontology',
  settings: 'settings',
  result: 'result',
  brief: 'brief',
});

const FALLBACK_TITLE_BY_KIND = Object.freeze({
  chat: '대화',
  browser: '브라우저',
  terminal: '터미널',
  file: '파일',
  memo: '메모',
  ontology: '온톨로지',
  settings: '설정',
  result: '결과',
  brief: '브리프',
});

const CHROME_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const CHROME_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

function ownKindLookup(table, key, fallback = '') {
  if (typeof key !== 'string' || !key) return fallback;
  return Object.hasOwn(table, key) ? table[key] : fallback;
}

function sanitizeChromeTitle(value) {
  if (value === null || value === undefined) return '';
  let raw = '';
  try {
    raw = String(value);
  } catch {
    return '';
  }
  return raw
    .replace(CHROME_UNSAFE_CTRL_RE, ' ')
    .replace(CHROME_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isFiniteChromeRect(r) {
  return Boolean(
    r
    && Number.isFinite(r.left)
    && Number.isFinite(r.top)
    && Number.isFinite(r.width)
    && Number.isFinite(r.height)
    && r.width > 0
    && r.height > 0
    && Number.isFinite(r.right)
    && Number.isFinite(r.bottom),
  );
}

const CHROME_BUTTON_SPECS = Object.freeze([
  Object.freeze({
    key: 'maximize',
    icon: 'fit',
    selector: '.egd-card-dot-max',
    cls: 'egd-card-chrome-btn egd-card-chrome-btn-max',
    testid: 'window-focus', // 임시 이름: 집중 보기 / 최대화 단일 입구
    defaultLabel: '집중 보기',
  }),
  Object.freeze({
    key: 'pin',
    icon: 'pin',
    selector: '.egd-desk-window-pin-side, [data-testid="window-pin-side-dock"]',
    cls: 'egd-card-chrome-btn egd-card-chrome-btn-pin',
    testid: 'card-chrome-pin-side',
    defaultLabel: '사이드 패널에 고정',
  }),
  Object.freeze({
    key: 'sidepanel',
    icon: 'sidepanel',
    selector: '[data-testid="chat-move-to-panel"]',
    cls: 'egd-card-chrome-btn egd-card-chrome-btn-sidepanel',
    testid: 'card-chrome-move-to-panel',
    defaultLabel: '오른쪽 패널로 옮기기',
  }),
  Object.freeze({
    key: 'minimize',
    icon: 'minimize',
    selector: '.egd-card-dot-min',
    cls: 'egd-card-chrome-btn egd-card-chrome-btn-min',
    testid: 'card-chrome-minimize',
    defaultLabel: '카드 접기',
  }),
  Object.freeze({
    key: 'close',
    icon: 'close',
    selector: '.egd-card-dot-close',
    cls: 'egd-card-chrome-btn egd-card-chrome-btn-close',
    testid: 'card-chrome-close',
    defaultLabel: '카드 닫기',
  }),
]);

// 임시 이름 (Lane P1F-d, R2-H2): 룩 켜짐 판정. 크롬 층 CSS 가 모두 :root.egd-design-virtual 아래라서 이 class 가 실제 기준이다.
export function isCardChromeLookOn(doc) {
  try {
    return doc?.documentElement?.classList?.contains?.(CARD_CHROME_LAYER_LOOK_CLASS) === true;
  } catch {
    return false;
  }
}

// 임시 이름 (Lane P1F-d, R2-H2 / Lane LOOKOFFCHROME): 크롬 층의 실제 켜짐 = 브리지 능력(capEnabled) && (룩 켜짐 || keepInLookOff).
// keepInLookOff(기본 false) 가 꺼져 있으면 기존(capEnabled && lookOn)과 완전히 같다.
export function resolveCardChromeLayerActive({ capEnabled = true, lookOn = true, keepInLookOff = false } = {}) {
  return Boolean(capEnabled) && (Boolean(lookOn) || keepInLookOff === true);
}

// 임시 이름 (Lane LOOKOFFCHROME, 기본 꺼짐): 룩 꺼짐에서 화면 고정 크롬 층·선택 링 유지 시 주입하는 토큰 전용 스타일.
// :root.egd-design-virtual 이 없는 룩 꺼짐에서만 맞도록 :root:not(.egd-design-virtual)[data-egd-card-chrome-layer="1"][data-egd-card-chrome-lookoff="1"] 로 한정한다.
// 룩 켜짐 전용(--egdv-*) 토큰과 색 리터럴, outline:none 을 쓰지 않고 기본 :root 의 기존 --egd-* 토큰만 사용한다.
export function buildCardChromeLookOffCss() {
  const P = `:root:not(.${CARD_CHROME_LAYER_LOOK_CLASS})[${CARD_CHROME_LAYER_ROOT_ATTR}="1"][${CARD_CHROME_LOOKOFF_ROOT_ATTR}="1"]`;
  return [
    `${P} #egd-card-chrome-layer { position: absolute; inset: 0; z-index: 2; pointer-events: none; overflow: hidden; }`,
    `${P} #egd-card-chrome-layer[hidden] { display: none; }`,
    `${P} .egd-card-chrome-item { position: absolute; pointer-events: none; box-sizing: border-box; }`,
    `${P} .egd-card-chrome-item[hidden] { display: none; }`,
    `${P} .egd-card-chrome-bar { position: absolute; left: 0; bottom: 100%; width: 100%; height: 32px; min-height: 32px; max-height: 32px; z-index: 2; box-sizing: border-box; display: flex; align-items: center; gap: 6px; padding: 0 6px 0 8px; background: var(--egd-surface-elevated); color: var(--egd-on-surface); border: 1px solid var(--egd-outline); border-bottom: none; border-radius: var(--egd-radius-md) var(--egd-radius-md) 0 0; font-family: var(--egd-font); font-size: var(--egd-text-base); font-weight: 600; line-height: 1.2; pointer-events: auto; user-select: none; cursor: default; }`,
    `${P} .egd-card-chrome-item[data-active="1"] > .egd-card-chrome-bar { background: var(--egd-surface-elevated); border-color: var(--egd-outline); }`,
    `${P} .egd-card-chrome-item[data-selected="1"] > .egd-card-chrome-bar { border-color: var(--egd-primary); }`,
    `${P} .egd-card-chrome-item[data-chrome-density="compact"] > .egd-card-chrome-bar, ${P} .egd-card-chrome-item[data-chrome-density="tight"] > .egd-card-chrome-bar { gap: 4px; padding: 0 4px 0 6px; }`,
    `${P} .egd-card-chrome-item[data-chrome-density="compact"] > .egd-card-chrome-bar > .egd-card-chrome-kind-icon, ${P} .egd-card-chrome-item[data-chrome-density="compact"] > .egd-card-chrome-bar > .egd-card-chrome-actions > :is(.egd-card-chrome-btn-pin, .egd-card-chrome-btn-sidepanel, .egd-card-chrome-btn-min) { display: none; }`,
    `${P} .egd-card-chrome-item[data-chrome-density="tight"] > .egd-card-chrome-bar > .egd-card-chrome-kind-icon, ${P} .egd-card-chrome-item[data-chrome-density="tight"] > .egd-card-chrome-bar > .egd-card-chrome-actions > :is(.egd-card-chrome-btn-max, .egd-card-chrome-btn-pin, .egd-card-chrome-btn-sidepanel, .egd-card-chrome-btn-min) { display: none; }`,
    `${P} .egd-card-chrome-item[data-narrow="1"] > .egd-card-chrome-bar { width: auto; min-width: 32px; max-width: max(32px, 100%); padding: 0 6px; justify-content: center; border-bottom: 1px solid var(--egd-outline); border-radius: var(--egd-radius-sm); margin-bottom: 2px; }`,
    `${P} .egd-card-chrome-item[data-narrow="1"] > .egd-card-chrome-bar > :is(.egd-card-chrome-kind-icon, .egd-card-chrome-title, .egd-card-chrome-actions) { display: none; }`,
    `${P} .egd-card-chrome-grip { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 22px; flex: 0 0 auto; color: var(--egd-on-surface-variant); border-radius: var(--egd-radius-xs); cursor: grab; }`,
    `${P} .egd-card-chrome-grip:active { cursor: grabbing; }`,
    `${P} .egd-card-chrome-grip:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P} .egd-card-chrome-kind-icon { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; flex: 0 0 auto; color: var(--egd-on-surface-variant); cursor: default; }`,
    `${P} .egd-card-chrome-title { flex: 1 1 auto; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: var(--egd-text-base); font-weight: 600; color: var(--egd-on-surface); cursor: grab; }`,
    `${P} .egd-card-chrome-title:active { cursor: grabbing; }`,
    `${P} .egd-card-chrome-actions { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; }`,
    `${P} .egd-card-chrome-btn { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; min-width: 22px; min-height: 22px; padding: 0; border: none; border-radius: var(--egd-radius-xs); background: transparent; color: var(--egd-on-surface-variant); cursor: pointer; }`,
    `${P} .egd-card-chrome-btn[hidden] { display: none; }`,
    `${P} .egd-card-chrome-btn:hover { background: var(--egd-hover); color: var(--egd-on-surface); }`,
    `${P} .egd-card-chrome-btn:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P} .egd-card-chrome-btn-close:hover { background: var(--egd-danger-bg); color: var(--egd-danger-ink); }`,
    `${P} .egd-card-chrome-bar *|*.egd-ui-icon { width: 13px; height: 13px; }`,
    `${P} .egd-card-chrome-resize { position: absolute; pointer-events: auto; z-index: 1; }`,
    `${P} .egd-card-chrome-resize[hidden] { display: none; }`,
    `${P} .egd-card-chrome-resize-n { top: -40px; left: 8px; right: 8px; height: 8px; cursor: ns-resize; }`,
    `${P} .egd-card-chrome-resize-e { top: -28px; right: -8px; bottom: 8px; width: 8px; cursor: ew-resize; }`,
    `${P} .egd-card-chrome-resize-s { left: 8px; right: 8px; bottom: -8px; height: 8px; cursor: ns-resize; }`,
    `${P} .egd-card-chrome-resize-w { top: -28px; left: -8px; bottom: 8px; width: 8px; cursor: ew-resize; }`,
    `${P} .egd-card-chrome-resize-nw { top: -42px; left: -10px; width: 12px; height: 12px; cursor: nwse-resize; }`,
    `${P} .egd-card-chrome-resize-ne { top: -42px; right: -10px; width: 12px; height: 12px; cursor: nesw-resize; }`,
    `${P} .egd-card-chrome-resize-se { right: -10px; bottom: -10px; width: 14px; height: 14px; cursor: nwse-resize; }`,
    `${P} .egd-card-chrome-resize-sw { left: -10px; bottom: -10px; width: 14px; height: 14px; cursor: nesw-resize; }`,
    `${P} .egd-card-chrome-item:is([data-active="1"], :hover) > .egd-card-chrome-resize-se::after { content: ""; position: absolute; right: 10px; bottom: 10px; width: 8px; height: 8px; border-right: 2px solid var(--egd-outline); border-bottom: 2px solid var(--egd-outline); border-bottom-right-radius: 2px; pointer-events: none; }`,
    `${P}.egd-initial-browser-focus #egd-card-chrome-layer { display: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-chat-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-chat-card-head > .egd-chat-card-header { display: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-titlebar { display: none; pointer-events: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) :is(.egd-card-dots-shell, .egd-card-dot, .egd-desk-window-pin-side, [data-testid="chat-move-to-panel"]) { display: none; pointer-events: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > :is(.egd-card-header, .egd-chat-card-head, .egd-chat-card-header), ${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar, ${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-omnibox, ${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-memo-card:not(.egd-card-collapsed, .egd-side-dock-card) .egd-memo-anchor { cursor: default; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header:not(:has(> .egd-desk-window-toolbar)) { min-height: 0; padding: 0; border-bottom: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > :is(.egd-card-header, .egd-chat-card-body) { border-top-left-radius: 0; border-top-right-radius: 0; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-resize-hit { display: none; pointer-events: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer .egd-canvas-card .egd-zoom-out-controls { display: none; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:not(.egd-card-collapsed, .egd-side-dock-card, .egd-widget-chromeless):has(> .egd-card-header, > .egd-chat-card-head) { border-top-left-radius: 0; border-top-right-radius: 0; }`,
    `${P} #egd-card-chrome-overlays { position: absolute; inset: 0; pointer-events: none; }`,
    `${P} #egd-card-chrome-overlays[hidden] { display: none; }`,
    `${P} #egd-card-chrome-rings, ${P} #egd-card-chrome-rail-slot { position: absolute; inset: 0; pointer-events: none; }`,
    `${P} #egd-card-chrome-quickbar { display: none; }`,
    `${P} .egd-card-chrome-ring { position: absolute; box-sizing: border-box; pointer-events: none; border: 2px solid var(--egd-primary); border-radius: var(--egd-radius-md); }`,
    `${P} .egd-card-chrome-ring[data-has-chrome-bar="1"] { border-top-left-radius: 0; border-top-right-radius: 0; }`,
    `${P} .egd-card-chrome-ring[data-ring-state="selected"] { border-color: color-mix(in srgb, var(--egd-primary) 72%, var(--egd-outline)); }`,
    `${P} .egd-card-chrome-ring[data-ring-state="active"] { border-color: var(--egd-primary); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:is(.egd-entity-active, .egd-entity-selected):not(.egd-card-fullscreen, .egd-side-dock-card, .egd-card-collapsed, .egd-card-dragging, [data-egd-task-working="true"], .egd-talkfx-pulse, [data-agent-follow-target="true"]) { border-color: var(--egd-outline); outline-color: transparent; box-shadow: var(--egd-card-shadow); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card.egd-entity-active:not(.egd-card-fullscreen, .egd-side-dock-card, .egd-card-collapsed, .egd-card-dragging, [data-egd-task-working="true"], .egd-talkfx-pulse, [data-agent-follow-target="true"]) { box-shadow: var(--egd-card-shadow-active); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card.egd-entity-active:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-canvas-card:is(.egd-entity-active, .egd-entity-selected) > .egd-semantic-proxy { border-color: var(--egd-outline); outline-color: transparent; box-shadow: var(--egd-card-shadow); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header { border-bottom-width: 1px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar { height: 32px; min-height: 32px; padding-inline: 8px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar :is(.egd-card-nav-btn, .egd-card-menu) { width: 26px; height: 26px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar :is(.egd-card-nav-btn, .egd-card-menu) *|*.egd-ui-icon { width: 15px; height: 15px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-omnibox { height: 25px; padding-inline: 7px; border-radius: 5px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-url { font-size: var(--egd-text-base); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-omnibox-icon { font-size: var(--egd-text-base); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-omnibox-icon *|*.egd-ui-icon { width: 13px; height: 13px; }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-toolbar .egd-card-security { font-size: var(--egd-text-2xs); }`,
    `${P}:not(.egd-initial-browser-focus) #egd-canvas-layer > .egd-browser-card[data-egd-browser-presentation]:not(.egd-card-collapsed, .egd-side-dock-card) > .egd-card-header > .egd-desk-window-progress { flex-basis: 2px; }`,
    `${P} .egd-card-chrome-bar > .egd-card-chrome-origin { flex: 0 999 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--egd-font); font-size: var(--egd-text-sm); font-weight: 500; color: var(--egd-on-surface-variant); }`,
    `${P} .egd-card-chrome-item:is([data-chrome-density="tight"], [data-narrow="1"], [data-chrome-low-zoom="rail"]) > .egd-card-chrome-bar > .egd-card-chrome-origin { display: none; }`,
    `${P} .egd-card-chrome-bar > .egd-desk-window-board { flex: 0 999 auto; min-width: 0; max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--egd-font); font-size: var(--egd-text-sm); font-weight: 500; color: var(--egd-on-surface-variant); text-align: right; cursor: default; }`,
    `${P} .egd-card-chrome-bar > .egd-desk-window-board-menu { flex: 0 0 auto; height: 22px; min-height: 22px; max-height: 22px; max-width: 120px; padding: 0 6px; gap: 2px; border: none; border-radius: var(--egd-radius-xs); background: transparent; color: var(--egd-on-surface-variant); font-family: var(--egd-font); font-size: var(--egd-text-sm); font-weight: 500; line-height: 1; opacity: 1; cursor: pointer; }`,
    `${P} .egd-card-chrome-bar > .egd-desk-window-board-menu:is(:hover, [aria-expanded="true"]) { background: var(--egd-hover); color: var(--egd-on-surface); }`,
    `${P} .egd-card-chrome-bar > .egd-desk-window-board-menu:focus-visible { outline: var(--egd-focus-outline); outline-offset: var(--egd-focus-outline-offset); }`,
    `${P} .egd-card-chrome-bar > .egd-desk-window-board-menu *|*.egd-ui-icon { width: 12px; height: 12px; }`,
    `${P} .egd-card-chrome-bar > :is(.egd-desk-window-board, .egd-desk-window-board-menu)[hidden], ${P} .egd-card-chrome-item[data-chrome-density="compact"] > .egd-card-chrome-bar > .egd-desk-window-board, ${P} .egd-card-chrome-item:is([data-chrome-density="tight"], [data-narrow="1"]) > .egd-card-chrome-bar > :is(.egd-desk-window-board, .egd-desk-window-board-menu) { display: none; }`,
    `${P} .egd-ontology-card > .egd-card-header > .egd-ontology-header-lens { display: block; margin: 0; padding: 4px 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; line-height: 1.3; text-align: left; border-bottom: 1px solid var(--egd-outline); cursor: default; }`,
    `${P} .egd-card-chrome-item:is([data-chrome-density="tight"], [data-narrow="1"]) > .egd-card-chrome-bar > .egd-card-chrome-actions > .egd-card-chrome-btn-edit-title { display: none; }`,
    `${P} .egd-card-chrome-bar > .egd-widget-title-input { flex: 1 1 auto; min-width: 0; width: auto; height: 22px; margin: 0; box-sizing: border-box; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-resize-nw { top: -44px; left: -12px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-resize-ne { top: -44px; right: -12px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="rail"] > .egd-card-chrome-bar { left: 50%; transform: translateX(-50%); width: 48px; min-width: 28px; max-width: 56%; height: 6px; min-height: 6px; max-height: 6px; padding: 0; gap: 0; margin-bottom: 0; justify-content: center; border-bottom: none; border-radius: var(--egd-radius-xs) var(--egd-radius-xs) 0 0; background: var(--egd-surface-elevated); border-color: var(--egd-outline); }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="rail"] > .egd-card-chrome-bar > :is(.egd-card-chrome-kind-icon, .egd-card-chrome-title, .egd-widget-title-input, .egd-desk-window-board, .egd-desk-window-board-menu, .egd-card-chrome-actions) { display: none; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="rail"] > .egd-card-chrome-bar > .egd-card-chrome-grip { width: 100%; height: 6px; border-radius: var(--egd-radius-xs) var(--egd-radius-xs) 0 0; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="rail"] > .egd-card-chrome-bar > .egd-card-chrome-grip *|*.egd-ui-icon { display: none; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="rail"] > .egd-card-chrome-bar > .egd-card-chrome-grip::after { content: ""; width: 20px; height: 2px; border-radius: var(--egd-radius-xs); background: var(--egd-outline); }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar { width: 100%; min-width: 104px; max-width: max(104px, 100%); height: 24px; min-height: 24px; max-height: 24px; gap: 4px; padding: 0 4px 0 6px; margin-bottom: 0; justify-content: flex-start; border-bottom: none; border-radius: var(--egd-radius-sm) var(--egd-radius-sm) 0 0; font-size: var(--egd-text-sm); }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar > :is(.egd-card-chrome-kind-icon, .egd-desk-window-board, .egd-desk-window-board-menu) { display: none; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar > .egd-card-chrome-title { display: block; font-size: var(--egd-text-sm); line-height: 1.15; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar > .egd-widget-title-input { height: 20px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar > .egd-card-chrome-grip { width: 16px; height: 18px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar > .egd-card-chrome-actions { display: inline-flex; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"][data-narrow="1"] > .egd-card-chrome-bar > .egd-card-chrome-actions > :is(.egd-card-chrome-btn-max, .egd-card-chrome-btn-pin, .egd-card-chrome-btn-sidepanel, .egd-card-chrome-btn-min) { display: none; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar .egd-card-chrome-btn { width: 20px; height: 20px; min-width: 20px; min-height: 20px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-bar *|*.egd-ui-icon { width: 12px; height: 12px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-resize-n { top: -32px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-resize-e, ${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-resize-w { top: -20px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-resize-nw { top: -36px; left: -12px; }`,
    `${P}[data-egd-n3opt-d="1"] .egd-card-chrome-item[data-chrome-low-zoom="compact"] > .egd-card-chrome-resize-ne { top: -36px; right: -12px; }`,
    `${P}[data-egd-chrome-corner-outset="1"] .egd-card-chrome-resize-nw { top: -44px; left: -12px; }`,
    `${P}[data-egd-chrome-corner-outset="1"] .egd-card-chrome-resize-ne { top: -44px; right: -12px; }`,
    `@media (prefers-contrast: more), (forced-colors: active) { ${P} .egd-card-chrome-ring { border-color: var(--egd-card-selection); } }`,
  ].join('\n');
}

function occlusionRound(value) {
  return Math.round(value * 10) / 10;
}

// 임시 이름 (Lane PERFOCC3): 1/256px 격자 위의 유한한 값(절댓값 2^30 미만)인지. 이런 값끼리의 덧셈·뺄셈은 반올림 오차가 없으므로,
// 모든 카드가 같은 양만큼 평행 이동한 프레임에서 카드 사이 상대 좌표가 비트 단위로 같아 직전 가림 결과를 그대로 쓸 수 있다.
function isOcclusionGridExactValue(v) {
  return Number.isInteger(v * 256) && v < 1073741824 && v > -1073741824;
}

// 임시 이름 (Lane PERFOCC3): 사각형 네 값(left, top, width, height)이 모두 위 격자 위에 있는지.
function isOcclusionGridExactRect(l, t, w, h) {
  return isOcclusionGridExactValue(l) && isOcclusionGridExactValue(t)
    && isOcclusionGridExactValue(w) && isOcclusionGridExactValue(h);
}

// 임시 이름 (Lane P1F-d, R2-H1; Lane PERFOCC 최적화): 가리는 사각형들을 영역 안으로 자른 뒤, 서로 겹치지 않는 사각형으로 나눈다(세로 띠로 자르고 띠마다 y 구간을 합침).
// 겹치지 않아야 evenodd 다각형의 구멍이 서로 상쇄되지 않는다. 좌표는 모두 같은 기준(항목 왼쪽 위)이다.
export function computeChromeOcclusionHoles(region, rects) {
  if (!region || !Array.isArray(rects) || rects.length === 0) return [];
  const rL = region.left;
  const rT = region.top;
  const rR = region.right;
  const rB = region.bottom;
  if (!Number.isFinite(rL) || !Number.isFinite(rT) || !Number.isFinite(rR) || !Number.isFinite(rB)) return [];
  const clipped = [];
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    if (!r) continue;
    const rl = parseNum(r.left, NaN);
    const rt = parseNum(r.top, NaN);
    const rr = parseNum(r.right, NaN);
    const rb = parseNum(r.bottom, NaN);
    if (!Number.isFinite(rl) || !Number.isFinite(rt) || !Number.isFinite(rr) || !Number.isFinite(rb)) continue;
    const left = rl > rL ? rl : rL;
    const top = rt > rT ? rt : rT;
    const right = rr < rR ? rr : rR;
    const bottom = rb < rB ? rb : rB;
    if (right - left < 0.5 || bottom - top < 0.5) continue;
    clipped.push({ left, top, right, bottom });
  }
  const nClip = clipped.length;
  if (nClip === 0) return [];
  if (nClip === 1) return clipped;

  const rawXs = new Array(nClip * 2);
  for (let i = 0; i < nClip; i += 1) {
    rawXs[i * 2] = clipped[i].left;
    rawXs[i * 2 + 1] = clipped[i].right;
  }
  rawXs.sort((a, b) => a - b);
  const xs = [rawXs[0]];
  for (let i = 1; i < rawXs.length; i += 1) {
    if (rawXs[i] !== rawXs[i - 1]) xs.push(rawXs[i]);
  }
  // y 시작점 기준으로 1회만 정렬해 두면 세로 띠마다 필터·정렬을 반복하지 않는다.
  clipped.sort((a, b) => a.top - b.top);

  const holes = [];
  let prevTops = [];
  let prevBots = [];
  let curTops = [];
  let curBots = [];
  let prevLen = 0;
  let prevRight = NaN;
  let prevRects = null;

  for (let i = 0; i < xs.length - 1; i += 1) {
    const x0 = xs[i];
    const x1 = xs[i + 1];
    if (x1 - x0 < 0.01) continue;
    let mLen = 0;
    for (let j = 0; j < nClip; j += 1) {
      const r = clipped[j];
      if (r.left <= x0 && r.right >= x1) {
        if (mLen > 0 && r.top <= curBots[mLen - 1]) {
          if (r.bottom > curBots[mLen - 1]) curBots[mLen - 1] = r.bottom;
        } else {
          curTops[mLen] = r.top;
          curBots[mLen] = r.bottom;
          mLen += 1;
        }
        if (mLen === 1 && curTops[0] === rT && curBots[0] === rB) break;
      }
    }
    if (mLen === 0) {
      prevLen = 0;
      prevRects = null;
      continue;
    }
    let sameAsPrev = prevRects !== null && prevRight === x0 && prevLen === mLen;
    if (sameAsPrev) {
      for (let k = 0; k < mLen; k += 1) {
        if (prevTops[k] !== curTops[k] || prevBots[k] !== curBots[k]) {
          sameAsPrev = false;
          break;
        }
      }
    }
    if (sameAsPrev) {
      for (let k = 0; k < prevRects.length; k += 1) prevRects[k].right = x1;
      prevRight = x1;
      continue;
    }
    const slabRects = new Array(mLen);
    for (let k = 0; k < mLen; k += 1) {
      const rect = { left: x0, top: curTops[k], right: x1, bottom: curBots[k] };
      slabRects[k] = rect;
      holes.push(rect);
    }
    const tmpT = prevTops;
    prevTops = curTops;
    curTops = tmpT;
    const tmpB = prevBots;
    prevBots = curBots;
    curBots = tmpB;
    prevLen = mLen;
    prevRight = x1;
    prevRects = slabRects;
  }
  return holes;
}

// 임시 이름 (Lane P1F-d, R2-H1): 영역 전체에서 구멍(가려진 부분)만 뺀 clip-path. 구멍이 없으면 빈 문자열.
// 바깥 사각형을 돈 뒤, 매 구멍마다 시작점에서 다리를 놓아 구멍을 돌고 같은 다리로 돌아온다. 다리는 두 번 지나므로 evenodd 에서 상쇄된다.
// clip-path 는 그림과 함께 클릭 판정도 자르므로, 가려진 부분의 바·손잡이는 보이지도 눌리지도 않는다.
export function buildChromeOcclusionClipPath(region, holes) {
  if (!region || !Array.isArray(holes) || holes.length === 0) return '';
  const rl = occlusionRound(region.left);
  const rt = occlusionRound(region.top);
  const rr = occlusionRound(region.right);
  const rb = occlusionRound(region.bottom);
  const origin = `${rl}px ${rt}px`;
  const pts = new Array(5 + holes.length * 6);
  pts[0] = origin;
  pts[1] = `${rr}px ${rt}px`;
  pts[2] = `${rr}px ${rb}px`;
  pts[3] = `${rl}px ${rb}px`;
  pts[4] = origin;
  let idx = 5;
  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i];
    const hl = occlusionRound(h.left);
    const ht = occlusionRound(h.top);
    const hr = occlusionRound(h.right);
    const hb = occlusionRound(h.bottom);
    const hOrigin = `${hl}px ${ht}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = `${hr}px ${ht}px`;
    pts[idx++] = `${hr}px ${hb}px`;
    pts[idx++] = `${hl}px ${hb}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = origin;
  }
  return `polygon(evenodd, ${pts.join(', ')})`;
}

// 임시 이름 (Lane BACKBARDIM): 가려진 구멍(holes) 영역만 남기는 역방향 clip-path.
// computeChromeOcclusionHoles 가 반환한 서로 겹치지 않는 사각형들의 합집합만 그려,
// 포인터 비활성(pointer-events: none) 흐림 복제 바가 가려진 부분에만 겹쳐 보이게 한다.
export function buildChromeOcclusionHolesClipPath(holes) {
  if (!Array.isArray(holes) || holes.length === 0) return '';
  const h0 = holes[0];
  const h0l = occlusionRound(h0.left);
  const h0t = occlusionRound(h0.top);
  const h0r = occlusionRound(h0.right);
  const h0b = occlusionRound(h0.bottom);
  if (holes.length === 1) {
    return `polygon(evenodd, ${h0l}px ${h0t}px, ${h0r}px ${h0t}px, ${h0r}px ${h0b}px, ${h0l}px ${h0b}px)`;
  }
  const origin = `${h0l}px ${h0t}px`;
  const pts = new Array(5 + (holes.length - 1) * 6);
  pts[0] = origin;
  pts[1] = `${h0r}px ${h0t}px`;
  pts[2] = `${h0r}px ${h0b}px`;
  pts[3] = `${h0l}px ${h0b}px`;
  pts[4] = origin;
  let idx = 5;
  for (let i = 1; i < holes.length; i += 1) {
    const h = holes[i];
    const hl = occlusionRound(h.left);
    const ht = occlusionRound(h.top);
    const hr = occlusionRound(h.right);
    const hb = occlusionRound(h.bottom);
    const hOrigin = `${hl}px ${ht}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = `${hr}px ${ht}px`;
    pts[idx++] = `${hr}px ${hb}px`;
    pts[idx++] = `${hl}px ${hb}px`;
    pts[idx++] = hOrigin;
    pts[idx++] = origin;
  }
  return `polygon(evenodd, ${pts.join(', ')})`;
}

// 임시 이름 (Lane BACKBARDIM + TOPCLAMP + OCCDIM-B): 가림 구멍 중 크롬 바 세로 띠와 겹치는 구멍이 있는지 판정.
// barTopOffset 이 없으면 기존([-barHeight-4, 0]), 상단 고정 시([barTopOffset-4, barTopOffset+barHeight+4]).
// 기본 여유 epsilon 은 1/120px(app unit 1/60px 의 절반)이며, 띠 안쪽으로 epsilon 보다 깊이 들어온 겹침만 참으로 본다.
export function holesIntersectChromeBar(
  holes,
  barHeight = CARD_CHROME_BAR_HEIGHT_PX,
  barTopOffset = null,
  epsilon = CARD_CHROME_OCCLUDED_BAR_DIM_EPS_PX,
) {
  if (!Array.isArray(holes) || holes.length === 0) return false;
  const effectiveBarH = Math.max(0, parseNum(barHeight, CARD_CHROME_BAR_HEIGHT_PX));
  const hasClampedBarTop = typeof barTopOffset === 'number' && Number.isFinite(barTopOffset);
  const topBound = hasClampedBarTop ? (barTopOffset - 4) : -(effectiveBarH + 4);
  const bottomBound = hasClampedBarTop ? (barTopOffset + effectiveBarH + 4) : 0;
  const eps = Number.isFinite(epsilon) && epsilon > 0 ? epsilon : 0;
  const topEdge = topBound + eps;
  const bottomEdge = bottomBound - eps;
  for (let i = 0; i < holes.length; i += 1) {
    const h = holes[i];
    if (!h) continue;
    if (h.top < bottomEdge && h.bottom > topEdge) return true;
  }
  return false;
}

// 임시 이름 (Lane P1F-d, R2-H1; Lane P1FE 공유; Lane PERFOCC 최적화): 쌓임 순서상 위에 있는 카드(z-index 가 크거나, 같으면 DOM 에서 뒤)에 가려지는 크롬·오버레이 영역을 계산한다.
// target/occluders: { screenRect, z, order }. 반환: { region, holes, clipPath, occluded }.
// region·origin 을 생략하면 기존 크롬 바 항목(항목 왼쪽 위 기준, 위쪽 바 높이 32px 포함) 동작 그대로 유지한다.
export function computeChromeOcclusion(target, occluders, {
  outset = CARD_CHROME_OCCLUSION_OUTSET_PX,
  region: customRegion = null,
  origin = null,
  barHeight = CARD_CHROME_BAR_HEIGHT_PX, // 임시 이름 (Lane N3OPT-D): 저배율 6px/24px 바 높이에 맞춘 가림 영역
  barMinWidth = null, // 임시 이름 (Lane GRIP50, R4-L8): 저배율 콤팩트(104px)·레일(28px)·일반(32px) 바 최소 폭 하한
  barTopOffset = null, // 임시 이름 (Lane TOPCLAMP): 상단 고정 시 항목 기준 바 y 오프셋(null 이면 기존 -barHeight)
  sorted = false, // 임시 이름 (Lane PERFOCC): occluders 가 (z, order) 오름차순이면 위에서부터 훑다 대상 아래에서 멈춤
} = {}) {
  const rect = target?.screenRect;
  const empty = { region: null, holes: [], clipPath: '', occluded: false };
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return empty;
  let region;
  if (customRegion) {
    const rl = parseNum(customRegion.left, NaN);
    const rt = parseNum(customRegion.top, NaN);
    const rr = parseNum(customRegion.right, NaN);
    const rb = parseNum(customRegion.bottom, NaN);
    if (!Number.isFinite(rl) || !Number.isFinite(rt) || !Number.isFinite(rr) || !Number.isFinite(rb) || rr <= rl || rb <= rt) {
      return empty;
    }
    region = { left: rl, top: rt, right: rr, bottom: rb };
  } else {
    const effectiveBarH = Math.max(0, parseNum(barHeight, CARD_CHROME_BAR_HEIGHT_PX));
    const effectiveBarMinW = Number.isFinite(barMinWidth) && barMinWidth >= 0 ? barMinWidth : effectiveBarH;
    const hasClampedBarTop = typeof barTopOffset === 'number' && Number.isFinite(barTopOffset);
    region = {
      left: -outset,
      top: hasClampedBarTop ? barTopOffset : -(effectiveBarH + outset),
      // 좁은 바는 모드별 최소 폭(일반 32px, 저배율 콤팩트 104px, 레일 28px)이라 카드보다 넓을 수 있다.
      right: Math.max(rect.width, effectiveBarMinW) + outset,
      bottom: Math.max(rect.height, hasClampedBarTop ? (barTopOffset + effectiveBarH) : rect.height) + outset,
    };
  }
  const originLeft = origin ? parseNum(origin.left, rect.left) : rect.left;
  const originTop = origin ? parseNum(origin.top, rect.top) : rect.top;
  const tz = parseNum(target.z, 0);
  const torder = parseNum(target.order, -1);
  const regAbsL = originLeft + region.left;
  const regAbsT = originTop + region.top;
  const regAbsR = originLeft + region.right;
  const regAbsB = originTop + region.bottom;
  const rel = [];
  if (Array.isArray(occluders) && occluders.length > 0) {
    if (sorted) {
      for (let i = occluders.length - 1; i >= 0; i -= 1) {
        const o = occluders[i];
        if (!o || o === target || (o.card && o.card === target.card)) continue;
        const oz = parseNum(o.z, 0);
        if (oz < tz) break;
        if (oz === tz && parseNum(o.order, -1) <= torder) break;
        const r = o.screenRect;
        if (!r) continue;
        const rRight = r.left + r.width;
        const rBottom = r.top + r.height;
        if (rRight <= regAbsL || r.left >= regAbsR || rBottom <= regAbsT || r.top >= regAbsB) continue;
        rel.push({
          left: r.left - originLeft,
          top: r.top - originTop,
          right: rRight - originLeft,
          bottom: rBottom - originTop,
        });
      }
    } else {
      for (let i = 0; i < occluders.length; i += 1) {
        const o = occluders[i];
        if (!o || o === target || (o.card && o.card === target.card)) continue;
        const oz = parseNum(o.z, 0);
        const above = oz > tz || (oz === tz && parseNum(o.order, -1) > torder);
        if (!above) continue;
        const r = o.screenRect;
        if (!r) continue;
        const rRight = r.left + r.width;
        const rBottom = r.top + r.height;
        if (rRight <= regAbsL || r.left >= regAbsR || rBottom <= regAbsT || r.top >= regAbsB) continue;
        rel.push({
          left: r.left - originLeft,
          top: r.top - originTop,
          right: rRight - originLeft,
          bottom: rBottom - originTop,
        });
      }
    }
  }
  if (rel.length === 0) return { region, holes: [], clipPath: '', occluded: false };
  const holes = computeChromeOcclusionHoles(region, rel);
  if (holes.length === 0) return { region, holes, clipPath: '', occluded: false };
  return { region, holes, clipPath: buildChromeOcclusionClipPath(region, holes), occluded: true };
}

// 임시 이름 (Lane P1FE, P1F-d 공유): 가림 판정용 쌓임 값. 인라인 z-index 가 우선, 없으면 계산값, 그마저 없으면 0.
export function readCardStackZ(card, win = null) {
  const inline = parseInt(card?.style?.zIndex, 10);
  if (Number.isFinite(inline)) return inline;
  if (typeof win?.getComputedStyle === 'function') {
    try {
      const computed = parseInt(win.getComputedStyle(card)?.zIndex, 10);
      if (Number.isFinite(computed)) return computed;
    } catch {}
  }
  return 0;
}

// 임시 이름 (Lane P1FE, P1F-d 공유): 보이지 않는 카드(visibility:hidden, opacity 0)는 가리지 않는다.
export function isCardOccluderPainted(card, win = null) {
  if (typeof win?.getComputedStyle !== 'function') return true;
  try {
    const st = win.getComputedStyle(card);
    if (!st) return true;
    if (st.visibility === 'hidden' || st.visibility === 'collapse') return false;
    if (st.opacity !== undefined && st.opacity !== '' && parseFloat(st.opacity) === 0) return false;
  } catch {}
  return true;
}

// 임시 이름 (Lane P1FE, P1F-d 공유): 가리는 카드의 화면 사각형. 실제 DOM 에서는 그려진 상자(getBoundingClientRect)만 믿는다(display:none 은 0 크기라 빠짐).
export function readOccluderScreenRect(card, vpRect, camera) {
  if (typeof card?.getBoundingClientRect === 'function') {
    try {
      const r = card.getBoundingClientRect();
      if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height) || !(r.width > 0) || !(r.height > 0) || !Number.isFinite(r.left) || !Number.isFinite(r.top)) return null;
      const left = r.left - parseNum(vpRect?.left, 0);
      const top = r.top - parseNum(vpRect?.top, 0);
      return { left, top, width: r.width, height: r.height, right: left + r.width, bottom: top + r.height };
    } catch {
      return null;
    }
  }
  return computeCardScreenRect(card, vpRect, camera);
}

// 임시 이름 (Lane P1FE, P1F-d 공유): 층 안 모든 직계 카드의 화면 사각형과 쌓임 순서를 모은다.
// 실제 DOM 에서는 그려진 상자(getBoundingClientRect)만 믿고(display:none 은 0 크기라 빠짐), 없는 모의 DOM 에서는 카메라 계산으로 폴백한다.
export function collectChromeOccluders(directCards, vpRect, camera, win = null) {
  const occluders = [];
  const stackByCard = new Map();
  (directCards || []).forEach((card, order) => {
    if (!card || card.hidden) return;
    const rec = { card, screenRect: null, z: readCardStackZ(card, win), order };
    stackByCard.set(card, rec);
    const screenRect = readOccluderScreenRect(card, vpRect, camera);
    if (!screenRect || !isCardOccluderPainted(card, win)) return;
    rec.screenRect = screenRect;
    occluders.push(rec);
  });
  return { occluders, stackByCard };
}

export function isCardChromeLayerCapEnabled(bridgeState) {
  if (!bridgeState || typeof bridgeState !== 'object' || !bridgeState.capabilities || typeof bridgeState.capabilities !== 'object') {
    return true;
  }
  return bridgeState.capabilities[CARD_CHROME_LAYER_CAPABILITY] === true;
}

// 임시 이름 (Lane FOCUSTAB, 기본 꺼짐): 브리지 능력 chromeFocusTab 판정.
export function isCardChromeFocusTabCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_FOCUS_TAB_CAPABILITY] === true;
}

// 임시 이름 (Lane FOCUSTAB): 집중 보기·2분할 상태에서 집중 대상 카드 ID 집합 반환(일반 데스크는 null).
export function resolveFocusedChromeCardIds(state) {
  const fs = state?.cardFullscreen || null;
  if (!fs || fs.mode !== 'focus' || !fs.cardId) return null;
  const ids = new Set([fs.cardId]);
  if (fs.split?.cardId) ids.add(fs.split.cardId);
  return ids;
}

// 임시 이름 (Lane FOCUSTAB): 카드(크롬 바 높이 포함)가 뷰포트 사각형 완전히 바깥에 있는지 판정.
export function isCardOutsideViewportRect(cardRect, vpRect, barHeight = CARD_CHROME_BAR_HEIGHT_PX) {
  if (!cardRect || !vpRect) return false;
  const vpLeft = parseNum(vpRect.left, 0);
  const vpTop = parseNum(vpRect.top, 0);
  const vpRight = Number.isFinite(vpRect.right) ? vpRect.right : vpLeft + parseNum(vpRect.width, 0);
  const vpBottom = Number.isFinite(vpRect.bottom) ? vpRect.bottom : vpTop + parseNum(vpRect.height, 0);
  if (!(vpRight > vpLeft) || !(vpBottom > vpTop)) return false;
  return cardRect.right <= vpLeft
    || cardRect.left >= vpRight
    || cardRect.bottom <= vpTop
    || (cardRect.top - barHeight) >= vpBottom;
}

// 임시 이름 (Lane N3OPT-D): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isLowZoomGripHybridCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_LOWZOOM_HYBRID_CAPABILITY] === true;
}

// 임시 이름 (Lane N6CORNER): NW/NE 모서리 손잡이 외곽 이동 단독 플래그 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isChromeCornerHandleOutsetCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_CORNER_HANDLE_OUTSET_CAPABILITY] === true;
}

// 임시 이름 (Lane BACKBARDIM): 가려진 뒤 카드 바 흐림 표시 단독 플래그 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isChromeOccludedBarDimCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_OCCLUDED_BAR_DIM_CAPABILITY] === true;
}

// 임시 이름 (Lane TOPCLAMP, 기본 꺼짐): 브리지 능력 cardChromeTopClamp 판정(명시적 true 일 때만 켜짐).
export function isCardChromeTopClampCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_TOP_CLAMP_CAPABILITY] === true;
}

// 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나)): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeActiveBarHeadCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_ACTIVE_BAR_HEAD_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFXLATE): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeTranslateCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_TRANSLATE_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFOCC): 가림 캐시·부분 dirty 빠른 카메라 경로 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeOcclusionCacheCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_OCCLUSION_CACHE_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFCHROME): 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromePartialSyncCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_PARTIAL_SYNC_CAPABILITY] === true;
}

// 임시 이름 (Lane PERFCHROME): 카드 관찰 기록이 모두 카드 자체의 class 또는 시맨틱 단계(data-egd-semantic-level) 속성 변화인지.
// style·hidden 변화나 머리줄 하위 변화가 하나라도 섞이면 false(지금처럼 전체 동기화).
export function isCardClassOrSemanticOnlyMutation(records, card) {
  if (!Array.isArray(records) || records.length === 0 || !card) return false;
  for (const r of records) {
    if (!r || r.type !== 'attributes' || r.target !== card) return false;
    if (r.attributeName !== 'class' && r.attributeName !== 'data-egd-semantic-level') return false;
  }
  return true;
}

// 임시 이름 (Lane PERFCHROME): 이 모듈이 옛 제목 줄에서 크롬 바로 옮긴 요소가 빠지면서 생긴 기록인지(추가 노드 없음, 빠진 노드가 모두 표시된 노드).
// 처음 화면에 들어온 카드의 머리 정보를 맞출 때 보드 이름표·보드 메뉴를 옮기며 생기는 기록으로, 이미 그 자리에서 머리 정보를 맞췄으므로 새 정보가 없다.
export function isSelfRelocationRemovalRecord(record, movedNodes) {
  if (!record || record.type !== 'childList' || !movedNodes || typeof movedNodes.has !== 'function') return false;
  const added = record.addedNodes || [];
  const removed = record.removedNodes || [];
  if (added.length > 0 || removed.length === 0) return false;
  for (const node of removed) {
    if (!movedNodes.has(node)) return false;
  }
  return true;
}

// 임시 이름 (Lane PERFXLATE): 화면 좌표(px)를 translate3d 문자열로 직렬화한다.
// 임시 이름 (Lane XLATESNAP): dpr 가 유한한 양수이면 x, y 를 장치 픽셀 격자에 맞춰(Math.round(v * dpr) / dpr) 직렬화한다.
// dpr 를 생략하거나 유한한 양수가 아니면 값을 그대로 쓴다(기존 직렬화와 같다).
export function formatCardChromeTranslate3d(x, y, dpr = null) {
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  if (!(Number.isFinite(dpr) && dpr > 0)) return `translate3d(${nx}px, ${ny}px, 0)`;
  return `translate3d(${snapCardChromeValueToDevicePixel(nx, dpr)}px, ${snapCardChromeValueToDevicePixel(ny, dpr)}px, 0)`;
}

// 임시 이름 (Lane XLATESNAP): CSS px 값을 장치 픽셀 격자에 맞춘다. dpr 가 유한한 양수가 아니면 값을 그대로 돌려준다.
export function snapCardChromeValueToDevicePixel(value, dpr) {
  if (!Number.isFinite(value) || !(Number.isFinite(dpr) && dpr > 0)) return value;
  return Math.round(value * dpr) / dpr;
}

// 임시 이름 (Lane XLATESNAP): 창의 devicePixelRatio. 유한한 양수가 아니면 null(맞추지 않음).
export function readCardChromeDevicePixelRatio(win) {
  const dpr = Number(win?.devicePixelRatio);
  return Number.isFinite(dpr) && dpr > 0 ? dpr : null;
}

// 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐 화면 고정 크롬 유지 플래그 기본 꺼짐 능력 판정(명시적 true 일 때만 켜짐).
export function isCardChromeLookOffCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_LOOKOFF_CAPABILITY] === true;
}

// 임시 이름 (Lane N3OPT-D): Phase 1 읽기 단계용 순수 모드 판정(40% 이하 비활성 6px 띠 / 활성·선택·호버 24px 바 / 40% 초과 32px 바).
// 임시 이름 (Lane GRIP50): 저배율 손잡이 띠 경계 환경변수 문자열 파서(0.05~0.99 범위의 소수만 허용, 그 외 null).
export function parseLowZoomHybridThresholdFlag(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^0?\.\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n)
    && n >= CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MIN
    && n <= CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MAX
    ? n
    : null;
}

// 임시 이름 (Lane GRIP50): 숫자 또는 문자열 경계 값을 검증해 반환(미설정·범위 밖이면 기본 0.405 유지).
export function resolveLowZoomHybridThreshold(value, fallback = CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD) {
  if (typeof value === 'number') {
    return Number.isFinite(value)
      && value >= CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MIN
      && value <= CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_MAX
      ? value
      : fallback;
  }
  if (typeof value === 'string') {
    const parsed = parseLowZoomHybridThresholdFlag(value);
    return parsed !== null ? parsed : fallback;
  }
  return fallback;
}

// 임시 이름 (Lane GRIP50): 브리지 능력에서 저배율 경계 읽기(없거나 잘못된 값이면 기본 0.405 불변).
export function getLowZoomGripHybridThresholdCap(bridgeState) {
  return resolveLowZoomHybridThreshold(
    bridgeState?.capabilities?.[CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD_CAPABILITY],
    CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD,
  );
}

// 임시 이름 (Lane GRIP50, R4-L8): 현재 저배율 모드에 맞는 크롬 바 최소 폭 하한(compact 104px, rail 28px, normal 32px).
export function resolveChromeBarMinWidth({
  hybridMode = null,
  barHeight = CARD_CHROME_BAR_HEIGHT_PX,
} = {}) {
  if (hybridMode === 'compact') return CARD_CHROME_LOWZOOM_HYBRID_COMPACT_MIN_WIDTH_PX;
  if (hybridMode === 'rail') return CARD_CHROME_LOWZOOM_HYBRID_RAIL_MIN_WIDTH_PX;
  return Math.max(0, parseNum(barHeight, CARD_CHROME_BAR_HEIGHT_PX));
}

// 임시 이름 (Lane N3OPT-D): Phase 1 읽기 단계용 순수 모드 판정(경계 이하 비활성 6px 띠 / 활성·선택·호버 24px 바 / 경계 초과 32px 바).
export function resolveLowZoomHybridMode({
  enabled = false,
  fullscreen = false,
  zoom = 1,
  interactive = true,
  threshold = CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD,
} = {}) {
  if (enabled !== true || fullscreen) {
    return { mode: 'normal', barHeight: CARD_CHROME_BAR_HEIGHT_PX };
  }
  const z = parseNum(zoom, 1);
  const t = parseNum(threshold, CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD);
  if (z > t) {
    return { mode: 'normal', barHeight: CARD_CHROME_BAR_HEIGHT_PX };
  }
  if (interactive) {
    return { mode: 'compact', barHeight: CARD_CHROME_LOWZOOM_HYBRID_COMPACT_HEIGHT_PX };
  }
  return { mode: 'rail', barHeight: CARD_CHROME_LOWZOOM_HYBRID_RAIL_HEIGHT_PX };
}

// 임시 이름 (Lane P7CHROME-A, 기본 꺼짐): 브라우저 2번째 줄 툴바·메모 타깃바 화면 고정 크기 분리 능력 판정.
export function isCardChromeSubbarCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_SUBBAR_CAPABILITY] === true;
}

// 임시 이름 (Lane P7CHROME-A + P7CHROME-B): 카드 종류별 화면 고정 2차 바 높이(px). 브라우저 32px, 메모 28px, 온톨로지 22px, 채팅 40px, 그 외 0.
export function resolveCardChromeSubbarHeight(kind) {
  if (kind === 'browser') return CARD_CHROME_BROWSER_SUBBAR_HEIGHT_PX;
  if (kind === 'memo') return CARD_CHROME_MEMO_SUBBAR_HEIGHT_PX;
  if (kind === 'ontology') return CARD_CHROME_ONTOLOGY_SUBBAR_HEIGHT_PX;
  if (kind === 'chat') return CARD_CHROME_CHAT_SUBBAR_HEIGHT_PX;
  return 0;
}

// 임시 이름 (승인 대기): 2차 바가 보일 때 크롬 바·2차 바의 최소 화면 폭(px). CSS min-width(240/220/180/240)와 일치.
export function resolveCardChromeSubbarMinWidth(kind) {
  if (kind === 'browser' || kind === 'chat') return 240;
  if (kind === 'memo') return 220;
  if (kind === 'ontology') return 180;
  return 0;
}

// 임시 이름 (Lane P7CHROME-B, 결정 43-3): 최소화 타일(.egd-minimized-tile) 층 2 표시·크기 순수 판정.
// 40% 이하(<=0.405)에서는 활성·선택·호버·초점 카드에만 96x96px 화면 고정 타일로 보이고, 비활성 카드에서는 숨긴다.
export function resolveCardChromeMinimizedTileState({
  enabled = false,
  collapsed = false,
  fullscreen = false,
  zoom = 1,
  interactive = false,
  threshold = CARD_CHROME_SUBBAR_LOWZOOM_THRESHOLD,
} = {}) {
  if (enabled !== true) {
    return { active: false, visible: false, size: 0, mode: 'off' };
  }
  if (!collapsed || fullscreen) {
    return { active: false, visible: false, size: 0, mode: 'none' };
  }
  const z = parseNum(zoom, 1);
  if (z > threshold || interactive) {
    return { active: true, visible: true, size: CARD_CHROME_MINIMIZED_TILE_SIZE_PX, mode: 'visible' };
  }
  return { active: true, visible: false, size: 0, mode: 'hidden' };
}

// 임시 이름 (Lane P7CHROME-A, 결정 43-3): 2차 바 표시·높이 순수 판정. 40% 이하(<=0.405)에서는 활성·선택·호버·초점 카드에만 보인다(23번과 같은 규칙).
export function resolveCardChromeSubbarState({
  enabled = false,
  kind = '',
  fullscreen = false,
  zoom = 1,
  interactive = false,
  threshold = CARD_CHROME_SUBBAR_LOWZOOM_THRESHOLD,
} = {}) {
  if (enabled !== true) {
    return { active: false, visible: false, height: 0, mode: 'off' };
  }
  const baseHeight = resolveCardChromeSubbarHeight(kind);
  if (baseHeight <= 0) {
    return { active: false, visible: false, height: 0, mode: 'none' };
  }
  if (fullscreen) {
    return { active: true, visible: true, height: baseHeight, mode: 'visible' };
  }
  const z = parseNum(zoom, 1);
  if (z > threshold || interactive) {
    return { active: true, visible: true, height: baseHeight, mode: 'visible' };
  }
  return { active: true, visible: false, height: 0, mode: 'hidden' };
}

// 임시 이름 (Lane P7CHROME-A + P7CHROME-B): 카드 종류별 층 2 2차 바 요소 탐색.
// 브라우저(.egd-desk-window-toolbar), 메모(.egd-memo-targetbar), 온톨로지(.egd-ontology-header-lens), 채팅(.egd-codex-conversation-hud-head).
export function findCardSubbarElement(card, kind = detectCardKind(card)) {
  if (!card) return null;
  if (kind === 'browser' || kind === 'memo') {
    for (const head of childElementsOf(card)) {
      if (!head?.classList?.contains?.('egd-card-header')) continue;
      for (const child of childElementsOf(head)) {
        if (kind === 'memo' && child?.classList?.contains?.('egd-memo-targetbar')) return child;
        if (kind === 'browser' && child?.classList?.contains?.('egd-desk-window-toolbar') && !child?.classList?.contains?.('egd-memo-targetbar')) {
          return child;
        }
      }
    }
    return null;
  }
  if (kind === 'ontology') {
    for (const head of childElementsOf(card)) {
      if (!head?.classList?.contains?.('egd-card-header')) continue;
      for (const child of childElementsOf(head)) {
        if (child?.classList?.contains?.('egd-ontology-header-lens')) return child;
        if (child?.classList?.contains?.('egd-desk-window-titlebar')) {
          for (const node of childElementsOf(child)) {
            if (node?.classList?.contains?.('egd-ontology-header-lens')) return node;
            if (node?.classList?.contains?.('egd-desk-window-identity')) {
              for (const leaf of childElementsOf(node)) {
                if (leaf?.classList?.contains?.('egd-ontology-header-lens')) return leaf;
              }
            }
          }
        }
      }
    }
    return null;
  }
  if (kind === 'chat') {
    for (const child of childElementsOf(card)) {
      if (!child?.classList?.contains?.('egd-chat-card-body')) continue;
      const head = child.querySelector?.('.egd-codex-conversation-hud-head') || null;
      if (head) return head;
    }
    return null;
  }
  return null;
}

// 임시 이름 (Lane P7CHROME-B): 접힌 카드의 직계 최소화 타일(.egd-minimized-tile)을 찾는다.
export function findCardMinimizedTileElement(card) {
  if (!card) return null;
  for (const child of childElementsOf(card)) {
    if (child?.classList?.contains?.('egd-minimized-tile')) return child;
  }
  return null;
}

// 임시 이름 (Lane P7CHROME-A + P7CHROME-B): 층 2로 옮겨 둔 2차 바(브라우저 툴바·메모 타깃바·온톨로지 렌즈·채팅 대화 머리줄)를 원래 부모의 원래 자리로 되돌린다.
export function restoreSubbarRelocation(entry, card = null) {
  if (!entry) return false;
  const rec = entry.subbarRelocation;
  entry.subbarRelocation = null;
  const targetCard = card || entry.card || null;
  if (targetCard && targetCard._egdChromeSubbarNode && (!rec?.node || targetCard._egdChromeSubbarNode === rec.node)) {
    try { delete targetCard._egdChromeSubbarNode; } catch {}
  }
  let restored = false;
  if (rec?.node) {
    try {
      const parentConnected = rec.parent && rec.parent.isConnected !== false;
      if (parentConnected && typeof rec.parent.insertBefore === 'function') {
        if (!entry.subbarSlot || rec.node.parentNode === entry.subbarSlot) {
          if (rec.next && rec.next.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.next);
          else if (rec.prev && rec.prev.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.prev.nextSibling || null);
          else rec.parent.insertBefore(rec.node, null);
          restored = true;
        }
      } else if (entry.subbarSlot && rec.node.parentNode === entry.subbarSlot) {
        rec.node.remove?.();
      }
    } catch { /* ignore in mock DOMs */ }
  }
  if (entry.subbarSlot) {
    try { entry.subbarSlot.remove?.(); } catch {}
    entry.subbarSlot = null;
  }
  return restored;
}

// 임시 이름 (Lane P7CHROME-B): 층 2로 옮겨 둔 최소화 타일(.egd-minimized-tile)을 원래 카드의 원래 자리로 되돌린다.
export function restoreMinimizedTileRelocation(entry, card = null) {
  if (!entry) return false;
  const rec = entry.minimizedRelocation;
  entry.minimizedRelocation = null;
  const targetCard = card || entry.card || null;
  if (targetCard && targetCard._egdChromeMinimizedTileNode && (!rec?.node || targetCard._egdChromeMinimizedTileNode === rec.node)) {
    try { delete targetCard._egdChromeMinimizedTileNode; } catch {}
  }
  let restored = false;
  if (rec?.node && rec.parent && typeof rec.parent.insertBefore === 'function') {
    try {
      if (!entry.minimizedSlot || rec.node.parentNode === entry.minimizedSlot) {
        if (rec.next && rec.next.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.next);
        else if (rec.prev && rec.prev.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.prev.nextSibling || null);
        else rec.parent.insertBefore(rec.node, null);
        restored = true;
      }
      if (targetCard && !targetCard.classList?.contains?.('egd-card-collapsed')) {
        rec.node.hidden = true;
        rec.node.setAttribute?.('aria-hidden', 'true');
      }
    } catch { /* ignore in mock DOMs */ }
  }
  if (entry.minimizedSlot) {
    try { entry.minimizedSlot.remove?.(); } catch {}
    entry.minimizedSlot = null;
  }
  return restored;
}

export function detectCardKind(card) {
  if (!card) return 'card';
  const declared = card.dataset?.deskWindowKind;
  if (declared) return String(declared);
  const cl = card.classList;
  if (cl?.contains?.('egd-chat-card')) return 'chat';
  if (cl?.contains?.('egd-browser-card')) return 'browser';
  if (cl?.contains?.('egd-terminal-card')) return 'terminal';
  if (cl?.contains?.('egd-file-card')) return 'file';
  if (cl?.contains?.('egd-memo-card')) return 'memo';
  if (cl?.contains?.('egd-ontology-card')) return 'ontology';
  if (cl?.contains?.('egd-settings-card')) return 'settings';
  if (cl?.contains?.('egd-result-card')) return 'result';
  if (cl?.contains?.('egd-brief-card')) return 'brief';
  if (cl?.contains?.('egd-board-missing')) {
    const savedType = String(card._savedBoardMember?.type || '').toLowerCase();
    if (savedType && Object.prototype.hasOwnProperty.call(KIND_ICON_BY_CARD_KIND, savedType)) return savedType;
    if (card.querySelector?.('button[data-testid="board-new-terminal"]')) return 'terminal';
    return 'card';
  }
  return 'card';
}

// 임시 이름 (Lane P7FIX, N-1): 카드의 시맨틱 축약 단계(detail/outline/marker) 읽기.
export function readCardSemanticLevel(card) {
  if (!card) return '';
  return String(card.dataset?.egdSemanticLevel || card.getAttribute?.('data-egd-semantic-level') || '');
}

// 임시 이름 (Lane P7FIX, N-1): 시맨틱 축약(outline·marker)으로 크롬 바가 숨겨지는 단계인지 판정.
// 줌 축소 순서(detail -> outline -> marker)에서 크롬 바가 단조롭게 숨겨져 marker에서 다시 튀어나오지 않는다.
export function isCardSemanticChromeHidden(card) {
  const sem = readCardSemanticLevel(card);
  return sem === 'outline' || sem === 'marker';
}

// 임시 이름 (Lane P7FIX, N-1): 크롬 바 표시 가능 여부(공통 판정 함수 — EGDeskCardChromeLayer 와 EGDeskCardChromeOverlays 공유).
export function cardHasVisibleChromeBar(card, {
  hasHeader = null,
  allowSemanticOutline = false, // 임시 이름 (Lane N3OPT-D): 기본 false(P7FIX 동일), 안 D 켜짐 시 Phase 1 읽기에서만 허용
  allowSemanticMarker = false, // 임시 이름 (Lane N3OPT-D): 기본 false(P7FIX 동일), 안 D 켜짐+활성/호버 시에만 허용
} = {}) {
  if (!card || card.isConnected === false || card.hidden) return false;
  const cl = card.classList;
  if (cl?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return false;
  if (cl?.contains?.('egd-card-collapsed')) return false;
  const sem = readCardSemanticLevel(card);
  if (sem === 'outline' && !allowSemanticOutline) return false;
  if (sem === 'marker' && !allowSemanticMarker) return false;
  if (card.dataset?.chromeless === 'true' || cl?.contains?.('egd-widget-chromeless')) return false;
  if (typeof hasHeader === 'function') return Boolean(hasHeader(card));
  return Boolean(card.querySelector?.('.egd-chat-card-header, .egd-card-header') || cl?.contains?.('egd-board-missing'));
}

export function isCardEligibleForChromeLayer(card, { layerId = 'egd-canvas-layer', fullscreenCardId = null } = {}) {
  if (!card || !card.id) return false;
  const cl = card.classList;
  if (!cl?.contains?.('egd-canvas-card')) return false;
  if (!cardHasVisibleChromeBar(card)) return false;
  const isFullscreen = cl.contains('egd-card-fullscreen') || cl.contains('egd-card-focus-split-secondary') || (Boolean(fullscreenCardId) && card.id === fullscreenCardId);
  const parentId = card.parentElement?.id || card.parentNode?.id || '';
  if (!isFullscreen && parentId !== layerId) return false;
  return true;
}

function parseNum(value, fallback = 0) {
  const n = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

// 임시 이름 (Lane SAMEFRAME, CHROMESMALL): #egd-canvas-layer 의 translate(panX[, panY]) scale(zoom) 파싱 및 순수 산술 투영 헬퍼.
// 카메라 전용 동일 프레임 동기화에서 레이아웃 읽기 없이(0 forced layout) 정확한 화면 사각형을 계산한다.
// CSS Transforms Level 1 직렬화 규칙상 pan.y === 0 일 때 Gecko CSSOM 은 두 번째 인자를 생략해
// `translate(<panX>px) scale(<zoom>)` 로 직렬화하므로 `, <panY>px` 를 선택 그룹으로 허용한다(생략 시 panY = 0).
const LAYER_TRANSFORM_RE = /^translate\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px(?:\s*,\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px)?\s*\)\s*scale\(\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*\)$/i;

export function parseLayerCameraTransform(transformStr) {
  if (typeof transformStr !== 'string' || !transformStr) return null;
  const m = transformStr.trim().match(LAYER_TRANSFORM_RE);
  if (!m) return null;
  const rawPanX = parseFloat(m[1]);
  const rawPanY = m[2] === undefined ? 0 : parseFloat(m[2]);
  const zoom = parseFloat(m[3]);
  if (!Number.isFinite(rawPanX) || !Number.isFinite(rawPanY) || !Number.isFinite(zoom) || zoom <= 0) return null;
  return { panX: rawPanX === 0 ? 0 : rawPanX, panY: rawPanY === 0 ? 0 : rawPanY, zoom };
}

// 임시 이름 (Lane M6 / PERFCHROME): 끌기 중 사각형 재사용을 안전하게 제한하기 위한 명시적 px 크기 판별 및 기하 CSS 전환·애니메이션 판별.
const EXPLICIT_CARD_PX_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)px$/i;
const GEOMETRIC_TRANSITION_PROPS = new Set([
  'all',
  'left', 'top', 'right', 'bottom', 'inset', 'inset-inline', 'inset-block',
  'inset-inline-start', 'inset-inline-end', 'inset-block-start', 'inset-block-end',
  'width', 'height', 'inline-size', 'block-size',
  'min-width', 'min-height', 'max-width', 'max-height',
  'min-inline-size', 'min-block-size', 'max-inline-size', 'max-block-size',
  'transform', 'translate', 'scale', 'rotate',
  'margin', 'margin-left', 'margin-top', 'margin-right', 'margin-bottom',
  'padding', 'padding-left', 'padding-top', 'padding-right', 'padding-bottom',
  'border-width', 'border-left-width', 'border-top-width', 'border-right-width', 'border-bottom-width',
  'flex-basis', 'font-size',
]);
const NON_GEOMETRIC_ANIMATION_NAMES = new Set([
  'egd-card-hum',
  'egdv-card-hum',
  'egd-onsite-done-glow',
  'egd-calm-unlock-glow',
  'egd-landmark-settle',
  'egdv-fxstrong-ring',
  'egdv-memfx-gain',
  'egdv-memfx-fade',
  'egdv-stateshape-change',
  'egdv-stateshape-working',
  'egdv-talkfx-pulse',
  'egdv-talkfx-in',
]);
const GEOMETRIC_KEYFRAME_KEYS = new Set([
  'left', 'top', 'right', 'bottom', 'inset', 'insetInline', 'insetBlock',
  'insetInlineStart', 'insetInlineEnd', 'insetBlockStart', 'insetBlockEnd',
  'width', 'height', 'inlineSize', 'blockSize',
  'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
  'minInlineSize', 'minBlockSize', 'maxInlineSize', 'maxBlockSize',
  'transform', 'translate', 'scale', 'rotate',
  'margin', 'marginLeft', 'marginTop', 'marginRight', 'marginBottom',
  'padding', 'paddingLeft', 'paddingTop', 'paddingRight', 'paddingBottom',
  'borderWidth', 'borderLeftWidth', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth',
  'flexBasis', 'fontSize',
]);

function hasExplicitCardPxSize(card) {
  const w = typeof card?.style?.width === 'string' ? card.style.width.trim() : '';
  const h = typeof card?.style?.height === 'string' ? card.style.height.trim() : '';
  return EXPLICIT_CARD_PX_RE.test(w) && EXPLICIT_CARD_PX_RE.test(h);
}

function keyframesTouchGeometry(anim) {
  if (typeof anim?.effect?.getKeyframes !== 'function') return true;
  let kfs;
  try { kfs = anim.effect.getKeyframes(); } catch { return true; }
  if (!Array.isArray(kfs) || kfs.length === 0) return true;
  for (const kf of kfs) {
    if (!kf || typeof kf !== 'object') continue;
    for (const prop of Object.keys(kf)) {
      if (GEOMETRIC_KEYFRAME_KEYS.has(prop) || GEOMETRIC_TRANSITION_PROPS.has(prop)) return true;
    }
  }
  return false;
}

function hasRunningGeometricWebAnimation(card) {
  if (!card || typeof card.getAnimations !== 'function') return false;
  let anims;
  try { anims = card.getAnimations(); } catch { return false; }
  if (!Array.isArray(anims) || anims.length === 0) return false;
  for (const anim of anims) {
    if (!anim || anim.playState !== 'running') continue;
    if (typeof anim.transitionProperty === 'string') {
      if (GEOMETRIC_TRANSITION_PROPS.has(anim.transitionProperty.toLowerCase())) return true;
      continue;
    }
    if (typeof anim.animationName === 'string') {
      if (NON_GEOMETRIC_ANIMATION_NAMES.has(anim.animationName)) continue;
      if (keyframesTouchGeometry(anim)) return true;
      continue;
    }
    if (keyframesTouchGeometry(anim)) return true;
  }
  return false;
}

function cardGeometrySignature(card) {
  const s = card?.style || {};
  const sem = readCardSemanticLevel(card);
  return `${s.left || ''}|${s.top || ''}|${s.width || ''}|${s.height || ''}|${s.maxWidth || ''}|${s.maxHeight || ''}|${s.minWidth || ''}|${s.minHeight || ''}|${s.transform || ''}|${s.display || ''}|${card?.className || ''}|${sem}`;
}

function snapWorldCoord(inverted, styleVal, zoom) {
  if (!Number.isFinite(styleVal)) return inverted;
  const tol = Math.max(0.05, 0.05 / Math.max(zoom, 0.05));
  return Math.abs(inverted - styleVal) <= tol ? styleVal : inverted;
}

function projectWorldRectToScreen(worldRect, camera) {
  const left = camera.pan.x + worldRect.left * camera.zoom;
  const top = camera.pan.y + worldRect.top * camera.zoom;
  const width = worldRect.width * camera.zoom;
  const height = worldRect.height * camera.zoom;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

export function computeCardScreenRect(card, viewportRect = { left: 0, top: 0 }, camera = { pan: { x: 0, y: 0 }, zoom: 1 }) {
  if (!card) return null;
  const vpLeft = parseNum(viewportRect?.left, 0);
  const vpTop = parseNum(viewportRect?.top, 0);
  if (typeof card.getBoundingClientRect === 'function') {
    try {
      const r = card.getBoundingClientRect();
      if (r && Number.isFinite(r.left) && Number.isFinite(r.top) && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) {
        const left = r.left - vpLeft;
        const top = r.top - vpTop;
        return {
          left,
          top,
          width: r.width,
          height: r.height,
          right: left + r.width,
          bottom: top + r.height,
        };
      }
    } catch { /* fall through to camera math */ }
  }
  const zoom = Math.max(0.01, parseNum(camera?.zoom, 1));
  const panX = parseNum(camera?.pan?.x, 0);
  const panY = parseNum(camera?.pan?.y, 0);
  const worldLeft = parseNum(card.style?.left, parseNum(card.offsetLeft, NaN));
  const worldTop = parseNum(card.style?.top, parseNum(card.offsetTop, NaN));
  const worldWidth = parseNum(card.offsetWidth, 0) || parseNum(card.style?.width, 0);
  const worldHeight = parseNum(card.offsetHeight, 0) || parseNum(card.style?.height, 0);
  if (!Number.isFinite(worldLeft) || !Number.isFinite(worldTop) || worldWidth <= 0 || worldHeight <= 0) {
    return null;
  }
  const left = panX + worldLeft * zoom;
  const top = panY + worldTop * zoom;
  const width = worldWidth * zoom;
  const height = worldHeight * zoom;
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  };
}

export function computeChromeLayoutState(screenRect, {
  viewportWidth = 1280,
  viewportHeight = 720,
  fullscreen = false,
  focusMode = false,
  resizable = true,
  narrowThreshold = CARD_CHROME_NARROW_WIDTH_PX,
  tightThreshold = CARD_CHROME_TIGHT_WIDTH_PX,
  compactThreshold = CARD_CHROME_COMPACT_WIDTH_PX,
  barHeight = CARD_CHROME_BAR_HEIGHT_PX,
  topbarHeight = CARD_CHROME_TOPBAR_HEIGHT_PX,
  margin = CARD_CHROME_OFFSCREEN_MARGIN_PX,
  topClamp = false, // 임시 이름 (Lane TOPCLAMP, 기본 꺼짐): 카드 윗변이 화면(또는 2분할 창) 위로 나가면 크롬 바를 화면 위쪽 안에 붙임
} = {}) {
  if (!isFiniteChromeRect(screenRect)) {
    return {
      visible: false,
      narrow: false,
      density: 'narrow',
      dockInsideTop: false,
      topEdgeClipped: false,
      topClamped: false,
      barTopOffset: null,
      showResize: false,
      barHeight,
    };
  }
  const vpW = Math.max(1, parseNum(viewportWidth, 1280));
  const vpH = Math.max(1, parseNum(viewportHeight, 720));
  const topEdgeWithBar = screenRect.top - barHeight;
  const topLimit = focusMode ? 0 : topbarHeight;
  const topEdgeClipped = topEdgeWithBar < topLimit;

  let visible;
  let dockInsideTop = false;
  let topClamped = false;
  let barTopOffset = null;

  if (topClamp === true) {
    // 임시 이름 (Lane TOPCLAMP): 카드가 사용 가능한 화면 영역([0, vpW] x [topLimit, vpH]) 밖으로 완전히 나가면 바도 숨긴다.
    const cardInViewport = screenRect.right > 0
      && screenRect.left < vpW
      && screenRect.bottom > topLimit
      && screenRect.top < vpH;
    visible = cardInViewport;
    if (visible && topEdgeClipped && barHeight > 0) {
      // 화면 위쪽(topLimit) 안에 붙이되, 바 아랫변이 카드 아랫변을 넘어 빈 공간에 뜨지 않도록 카드 바닥에 맞춰 밀려 올라간다.
      const clampedBarTop = Math.max(topEdgeWithBar, Math.min(topLimit, screenRect.bottom - barHeight));
      if (clampedBarTop > topEdgeWithBar) {
        dockInsideTop = true;
        topClamped = true;
        barTopOffset = clampedBarTop - screenRect.top;
      }
    }
  } else {
    visible = screenRect.right >= -margin
      && screenRect.left <= vpW + margin
      && screenRect.bottom >= -margin
      && topEdgeWithBar <= vpH + margin;
  }

  const narrow = screenRect.width < narrowThreshold;
  const density = narrow
    ? 'narrow'
    : screenRect.width < tightThreshold
      ? 'tight'
      : screenRect.width < compactThreshold
        ? 'compact'
        : 'full';
  const showResize = Boolean(
    resizable
    && !fullscreen
    && screenRect.width >= CARD_CHROME_MIN_RESIZE_SCREEN_PX
    && screenRect.height >= CARD_CHROME_MIN_RESIZE_SCREEN_PX,
  );
  return {
    visible,
    narrow,
    density,
    dockInsideTop,
    topEdgeClipped,
    topClamped,
    barTopOffset,
    showResize,
    barHeight,
  };
}

export function extractCardTitle(card, kind = detectCardKind(card)) {
  const fallbackTitle = ownKindLookup(FALLBACK_TITLE_BY_KIND, kind, '');
  if (!card || typeof card.querySelector !== 'function') {
    return fallbackTitle;
  }
  const readText = (sel) => {
    try {
      const node = card.querySelector(sel);
      return node ? sanitizeChromeTitle(node.textContent) : '';
    } catch {
      return '';
    }
  };
  if (card.classList?.contains?.('egd-board-missing')) {
    return readText('strong') || fallbackTitle || '창';
  }
  if (kind === 'chat') {
    const relocatedTitleNode = card._egdChromeSubbarNode?.querySelector?.('.egd-codex-conversation-hud-title');
    const relocatedTitle = relocatedTitleNode ? sanitizeChromeTitle(relocatedTitleNode.textContent) : '';
    return readText('.egd-chat-card-title')
      || readText('.egd-codex-conversation-hud-title')
      || relocatedTitle
      || readText('.egd-codex-thread-active-title')
      || FALLBACK_TITLE_BY_KIND.chat;
  }
  if (kind === 'browser') {
    const pageTitle = readText('.egd-card-page-title');
    if (pageTitle) return pageTitle;
    const urlInput = card.querySelector('.egd-card-url') || card._deskWindowShell?.slots?.toolbar?.querySelector?.('.egd-card-url');
    const urlVal = urlInput ? sanitizeChromeTitle(urlInput.value) : '';
    return urlVal || FALLBACK_TITLE_BY_KIND.browser;
  }
  if (kind === 'terminal') {
    const title = readText('.egd-terminal-title') || FALLBACK_TITLE_BY_KIND.terminal;
    const session = readText('.egd-terminal-session:not([data-egd-said-below])');
    return session && session !== title ? `${title} · ${session}` : title;
  }
  if (kind === 'file') {
    return readText('.egd-file-card-title') || FALLBACK_TITLE_BY_KIND.file;
  }
  if (kind === 'memo') {
    return readText('.egd-memo-title') || FALLBACK_TITLE_BY_KIND.memo;
  }
  if (kind === 'ontology') {
    return readText('.egd-ontology-title') || FALLBACK_TITLE_BY_KIND.ontology;
  }
  if (kind === 'settings') {
    return readText('.egd-settings-title') || FALLBACK_TITLE_BY_KIND.settings;
  }
  // A selector list returns the first match in document order, which is the identity box itself (kind badge + title + Board label);
  // read the title element first and fall back to the box only when there is none.
  return readText('.egd-desk-window-identity strong')
    || readText('.egd-desk-window-identity')
    || sanitizeChromeTitle(card.getAttribute?.('aria-label'))
    || fallbackTitle
    || '창';
}

export function cardHasResizableHits(card) {
  if (!card) return false;
  const shellHits = card._deskWindowShell?.resizeHits;
  if (Array.isArray(shellHits)) {
    return shellHits.some(hit => hit && hit.isConnected !== false);
  }
  if (typeof card.querySelector === 'function') {
    return Boolean(card.querySelector('.egd-card-resize-hit'));
  }
  return false;
}

function pointInsideNodeRect(node, x, y) {
  if (!node || typeof node.getBoundingClientRect !== 'function') return false;
  try {
    const r = node.getBoundingClientRect();
    if (!r || !(r.width > 0 && r.height > 0)) return false;
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  } catch {
    return false;
  }
}

// 임시 이름: 크롬 레이어 이동 시작 허용 목록 판정 (손잡이·제목만 허용)
export function isChromeDragHandleTarget(target, ev = null) {
  if (!target || typeof target.closest !== 'function') return false;
  const handle = target.closest(CARD_CHROME_DRAG_HANDLE_SELECTOR);
  const blocker = target.closest('button, [role="button"], input, textarea, select, a, .egd-card-chrome-actions, [data-no-window-drag]');
  // Round 20261215 Main: Lane A11Y gives the move grip role="button" for screen readers; the grip itself stays the move handle.
  if (blocker && blocker !== handle) {
    return false;
  }
  if (handle && handle.closest?.('.egd-card-chrome-bar')) {
    return true;
  }
  // 임시 이름 (Lane P7CHROME-B): 층 2 최소화 타일 몸체(단추·[data-no-window-drag] 제외)는 이동 손잡이로 허용.
  if (target.closest?.('.egd-card-chrome-minimized-tile') && target.closest?.('.egd-minimized-tile')) {
    return true;
  }
  // 합성 이벤트가 바 자체(.egd-card-chrome-bar)에 직접 전달된 경우, 좌표가 손잡이·제목 사각형 안일 때만 허용
  if (target.classList?.contains?.('egd-card-chrome-bar')
    && ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
    const handles = typeof target.querySelectorAll === 'function'
      ? target.querySelectorAll(CARD_CHROME_DRAG_HANDLE_SELECTOR)
      : [];
    for (const h of handles) {
      if (pointInsideNodeRect(h, ev.clientX, ev.clientY)) return true;
    }
  }
  return false;
}

function resolveEligibleLegacyCard(target) {
  if (!target || typeof target.closest !== 'function') return null;
  if (target.closest('.egd-minimized-tile')) return null;
  const card = target.closest('.egd-canvas-card');
  if (!card || card.isConnected === false) return null;
  if (card.classList?.contains?.('egd-card-collapsed')) return null;
  if (card.classList?.contains?.('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return null;
  if (card.dataset?.chromeless === 'true' || card.classList?.contains?.('egd-widget-chromeless')) return null;
  return card;
}

// 임시 이름: 크롬 레이어 켜짐에서 차단해야 하는 카드 안 옛 창 단추 판별
export function isLegacyCardControlTarget(target) {
  const card = resolveEligibleLegacyCard(target);
  if (!card) return false;
  const ctrl = target.closest(LEGACY_CARD_CONTROL_SELECTOR);
  return Boolean(ctrl && card.contains?.(ctrl));
}

// 임시 이름: 크롬 레이어 켜짐에서 차단해야 하는 카드 안 옛 머리줄 드래그·더블클릭·크기 조절 영역 판별
export function isLegacyCardDragOrDblClickTarget(target) {
  const card = resolveEligibleLegacyCard(target);
  if (!card) return false;
  const resizeHit = target.closest('.egd-card-resize-hit');
  if (resizeHit && card.contains?.(resizeHit)) return true;
  const chatHeader = target.closest('.egd-chat-card-header');
  if (chatHeader && card.contains?.(chatHeader)) return true;
  const titlebar = target.closest('.egd-desk-window-titlebar');
  if (titlebar && card.contains?.(titlebar)) return true;
  const header = target.closest('.egd-card-header');
  if (header && card.contains?.(header) && !target.closest('.egd-desk-window-toolbar')) {
    return true;
  }
  return false;
}

export const CHAT_CONVERSATION_HEAD_SELECTOR = '.egd-codex-conversation-hud-head, .egd-codex-thread-active-head';
// 임시 이름: 1안 상단 중앙 조작 바가 켜졌을 때 보이는 직계 옛 제목 줄(창/채팅)의 이동·더블클릭 허용 판정
export function isOption1VisibleTitleTarget(target, doc) {
  if (!target || typeof target.closest !== 'function') return false;
  const root = doc?.documentElement || null;
  const edgeAttr = root?.getAttribute?.('data-egd-edge-context-bar');
  if (edgeAttr !== '1' && edgeAttr !== 'true') return false;
  if (root?.classList?.contains?.('egd-initial-browser-focus')) return false;
  const card = resolveEligibleLegacyCard(target);
  if (!card) return false;
  if (card.parentElement && card.parentElement.id !== 'egd-canvas-layer') return false;
  if (target.closest('button, [role="button"], input, textarea, select, a, [contenteditable], .egd-card-dot, .egd-desk-window-toolbar, .egd-card-resize-hit, [data-no-window-drag]')) {
    return false;
  }
  // The name of an open conversation stands in the body, over the row that would carry it.
  if (card.classList?.contains?.('egd-chat-card') && target.closest(CHAT_CONVERSATION_HEAD_SELECTOR)) return true;
  // Seen from far away, the name over a card stands for its title.
  if (target.closest('.egd-card-far-name')) return true;
  const found = findLegacyTitleRow(card);
  if (!found?.row) return false;
  return (found.shell === 'window' && found.head === target)
    || found.row === target || Boolean(found.row.contains?.(target));
}

export function resolveCardFromChromeTarget(target, doc, ev = null) {
  if (!target || typeof target.closest !== 'function') return null;
  const item = target.closest('.egd-card-chrome-item');
  if (!item) return null;
  const cardId = item.dataset?.cardId || item.getAttribute?.('data-card-id') || '';
  if (!cardId) return null;
  const card = doc?.getElementById?.(cardId) || null;
  if (!card || card.isConnected === false) return null;
  const resizeHit = target.closest('.egd-card-chrome-resize');
  const bar = target.closest('.egd-card-chrome-bar');
  const buttonHit = target.closest('button, [role="button"], .egd-card-chrome-actions');
  // Round 20261215 Main: the A11Y-decorated grip (role="button") is the move handle, not a window button.
  const button = buttonHit && buttonHit !== target.closest(CARD_CHROME_DRAG_HANDLE_SELECTOR) ? buttonHit : null;
  return {
    card,
    item,
    bar,
    resizeHit,
    isBar: Boolean(bar),
    isDragHandle: isChromeDragHandleTarget(target, ev),
    isButton: Boolean(button),
    isResize: Boolean(resizeHit),
  };
}

export function isCardContentMoveBlocked({ enabled, target, event = null }) {
  if (!enabled) return false;
  if (!target || typeof target.closest !== 'function') return true;
  if (isChromeDragHandleTarget(target, event)) return false;
  if (target.closest('.egd-minimized-tile')) return false;
  if (target.closest('.egd-semantic-proxy')) return false;
  return true;
}

export function computeResizedWorldRect(start, edges, dx, dy, limits = { minWidth: 320, minHeight: 250 }) {
  const minW = Math.max(120, parseNum(limits?.minWidth, 320));
  const minH = Math.max(120, parseNum(limits?.minHeight, 250));
  const startLeft = parseNum(start?.left, 0);
  const startTop = parseNum(start?.top, 0);
  const startWidth = Math.max(minW, parseNum(start?.width, minW));
  const startHeight = Math.max(minH, parseNum(start?.height, minH));
  const safeDx = parseNum(dx, 0);
  const safeDy = parseNum(dy, 0);
  let left = startLeft;
  let top = startTop;
  let width = startWidth;
  let height = startHeight;
  if (edges?.right) width = Math.max(minW, startWidth + safeDx);
  if (edges?.bottom) height = Math.max(minH, startHeight + safeDy);
  if (edges?.left) {
    width = Math.max(minW, startWidth - safeDx);
    left = startLeft + (startWidth - width);
  }
  if (edges?.top) {
    height = Math.max(minH, startHeight - safeDy);
    top = startTop + (startHeight - height);
  }
  return { left, top, width, height };
}

// 임시 이름 (Lane RAILRESIZE, IE2E 참고 N1; Lane R6LOWTEST, R6 L4): card.style.width/height 가 쓰는 CSS 박스 기준
// (box-sizing: content-box 면 border·padding 제외, border-box 면 offsetWidth/Height 그대로)으로 시작 폭·높이를 구한다.
// getComputedStyle(card).width/height 가 엄격한 px 이고 offset 기준과 1px 이내면 소수 값을 써서 정수 반올림(≤0.5 월드 px) 튐을 없앤다.
const STRICT_CSS_PX_RE = /^-?\d+(?:\.\d+)?px$/i;
function parseStrictCssPx(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!STRICT_CSS_PX_RE.test(trimmed)) return null;
  const n = parseFloat(trimmed);
  return Number.isFinite(n) ? n : null;
}

export function measureResizeStartCssSize(card, style = null, fallback = { width: 320, height: 250 }) {
  const fbW = parseNum(fallback?.width, 320);
  const fbH = parseNum(fallback?.height, 250);
  const isBorderBox = style?.boxSizing === 'border-box';
  const extraX = isBorderBox
    ? 0
    : (parseNum(style?.borderLeftWidth, 0)
      + parseNum(style?.borderRightWidth, 0)
      + parseNum(style?.paddingLeft, 0)
      + parseNum(style?.paddingRight, 0));
  const extraY = isBorderBox
    ? 0
    : (parseNum(style?.borderTopWidth, 0)
      + parseNum(style?.borderBottomWidth, 0)
      + parseNum(style?.paddingTop, 0)
      + parseNum(style?.paddingBottom, 0));
  const rawOffsetW = card?.offsetWidth;
  const rawOffsetH = card?.offsetHeight;
  const hasOffsetW = typeof rawOffsetW === 'number' && Number.isFinite(rawOffsetW) && rawOffsetW > 0;
  const hasOffsetH = typeof rawOffsetH === 'number' && Number.isFinite(rawOffsetH) && rawOffsetH > 0;
  const offsetCssW = hasOffsetW ? Math.max(0, rawOffsetW - extraX) : null;
  const offsetCssH = hasOffsetH ? Math.max(0, rawOffsetH - extraY) : null;
  const csW = parseStrictCssPx(style?.width);
  const csH = parseStrictCssPx(style?.height);
  const width = hasOffsetW
    ? (csW !== null && csW > 0 && Math.abs(csW - offsetCssW) <= 1 ? csW : offsetCssW)
    : parseNum(card?.style?.width, fbW);
  const height = hasOffsetH
    ? (csH !== null && csH > 0 && Math.abs(csH - offsetCssH) <= 1 ? csH : offsetCssH)
    : parseNum(card?.style?.height, fbH);
  return { width, height };
}

// 임시 이름 (Lane R6LOWTEST, R6 L4): 크기 조절 시작 시 offsetLeft/offsetTop 정수 반올림(≤0.5 월드 px)을 없앤다.
export function measureResizeStartCssOrigin(card, style = null) {
  const rawOffsetL = card?.offsetLeft;
  const rawOffsetT = card?.offsetTop;
  const hasOffsetL = typeof rawOffsetL === 'number' && Number.isFinite(rawOffsetL);
  const hasOffsetT = typeof rawOffsetT === 'number' && Number.isFinite(rawOffsetT);
  const fallbackL = hasOffsetL ? rawOffsetL : parseNum(card?.style?.left, 0);
  const fallbackT = hasOffsetT ? rawOffsetT : parseNum(card?.style?.top, 0);
  const csL = parseStrictCssPx(style?.left);
  const csT = parseStrictCssPx(style?.top);
  const left = hasOffsetL && csL !== null && Math.abs(csL - rawOffsetL) <= 1 ? csL : fallbackL;
  const top = hasOffsetT && csT !== null && Math.abs(csT - rawOffsetT) <= 1 ? csT : fallbackT;
  return { left, top };
}

function makeFallbackIcon(doc, name, className = 'egd-ui-icon') {
  const span = doc.createElement('span');
  span.className = className;
  span.setAttribute('aria-hidden', 'true');
  span.dataset.icon = name;
  return span;
}

const childElementsOf = (node) => Array.from(node?.children || []);
const hasAnyClass = (node, classes) => classes.some(name => node?.classList?.contains?.(name));

// 임시 이름 (Lane N4FIX): 크롬 층이 숨기는 카드의 옛 제목 줄. 채팅: > .egd-chat-card-head > .egd-chat-card-header,
// 창 껍데기 카드: > .egd-card-header > .egd-desk-window-titlebar. 직계 자식만 따라가서 본문 안의 같은 class 는 보지 않는다.
export function findLegacyTitleRow(card) {
  for (const head of childElementsOf(card)) {
    if (head?.classList?.contains?.('egd-chat-card-head')) {
      const row = childElementsOf(head).find(n => n?.classList?.contains?.('egd-chat-card-header'));
      if (row) return { head, row, shell: 'chat' };
    }
    if (head?.classList?.contains?.('egd-card-header')) {
      const row = childElementsOf(head).find(n => n?.classList?.contains?.('egd-desk-window-titlebar'));
      if (row) return { head, row, shell: 'window' };
    }
  }
  return null;
}

// 임시 이름 (Lane N4FIX): 옛 제목 줄에서 꺼낼 기존 요소 목록(문서 순서). where 'bar' = 크롬 바, 'head' = 카드 머리(옛 제목 줄 바로 뒤).
export function planLegacyTitleRowRelocations(card) {
  const found = findLegacyTitleRow(card);
  if (!found) return [];
  const plan = [];
  const edge = card.ownerDocument?.documentElement?.getAttribute?.('data-egd-edge-context-bar') === '1';
  for (const node of childElementsOf(found.row)) {
    if (!edge && hasAnyClass(node, CARD_CHROME_BAR_RELOCATE_CLASSES)) plan.push({ node, where: 'bar', head: found.head, row: found.row });
  }
  if (found.shell === 'window') {
    // 렌즈는 제목 줄의 이름 상자(.egd-desk-window-identity) 바로 아래에 있다. 동기화마다 불리므로 두 단계만 본다.
    for (const node of childElementsOf(found.row)) {
      const inside = node?.classList?.contains?.('egd-desk-window-identity') ? childElementsOf(node) : [node];
      for (const leaf of inside) {
        if (hasAnyClass(leaf, CARD_CHROME_HEAD_ROW_RELOCATE_CLASSES)) plan.push({ node: leaf, where: 'head', head: found.head, row: found.row });
      }
    }
  }
  return plan;
}

// 임시 이름 (Lane N4FIX): 옮겨 둔 요소를 원래 부모의 원래 자리로 되돌린다(뒤에 옮긴 것부터). 원래 다음 형제가 그대로면 그 앞,
// 아니면 원래 앞 형제 뒤, 둘 다 없으면 부모 끝.
export function restoreRelocatedNodes(records) {
  if (!Array.isArray(records)) return 0;
  let restored = 0;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const rec = records[i];
    const parent = rec?.parent;
    if (!rec?.node || !parent || typeof parent.insertBefore !== 'function') continue;
    try {
      if (rec.next && rec.next.parentNode === parent) parent.insertBefore(rec.node, rec.next);
      else if (rec.prev && rec.prev.parentNode === parent) parent.insertBefore(rec.node, rec.prev.nextSibling || null);
      else parent.insertBefore(rec.node, null);
      // 임시 이름 (Lane N4FIX2): 바에 있는 동안 roving(A11Y)이 바꾼 tabindex 를 옮기기 전 값으로 돌린다(층 끔 = 바이트 동일).
      if (Object.prototype.hasOwnProperty.call(rec, 'tabindex')) {
        if (rec.tabindex == null) rec.node.removeAttribute?.('tabindex');
        else rec.node.setAttribute?.('tabindex', rec.tabindex);
      }
      restored += 1;
    } catch { /* ignore in mock DOMs */ }
  }
  records.length = 0;
  return restored;
}

// 임시 이름 (Lane N4FIX2, 대표님 결정 ② A안): 위젯 크롬 바의 제목 편집 단추. 기본 꺼짐(브리지 능력 widgetTitleEditButton, 환경 변수
// EGDESK_WIDGET_TITLE_EDIT_BUTTON=on 일 때만 켜짐). 켜지면 위젯 바에 기존 문구('위젯 제목 편집': 화면 스크립트의 위젯 제목 입력 칸 이름)의
// 연필 단추가 생기고, 누르면 기존 편집기(카드 안 제목의 더블클릭 편집기)가 열린 뒤 그 입력 칸이 바 제목 자리로 옮겨진다.
// Enter 저장·Esc 취소·바깥을 누르면 저장은 기존 편집기 그대로다. 꺼져 있으면 아무것도 만들지 않는다(지금과 바이트 동일).
export const CARD_CHROME_WIDGET_TITLE_EDIT_FLAG = 'EGDESK_WIDGET_TITLE_EDIT_BUTTON';
export const CARD_CHROME_WIDGET_TITLE_EDIT_CAPABILITY = 'widgetTitleEditButton';
export const CARD_CHROME_WIDGET_TITLE_EDIT_LABEL = '위젯 제목 편집';
export function isWidgetTitleEditButtonCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CARD_CHROME_WIDGET_TITLE_EDIT_CAPABILITY] === true;
}
// 임시 이름 (Lane N4FIX2): 바로 옮겨 둔 편집 입력 칸을 되돌린다. 편집기가 이미 끝났으면(입력 칸이 빠짐) 바 제목만 다시 보인다.
// 아직 열려 있으면(층이 꺼지거나 카드가 크롬 대상에서 빠짐) 원래 자리(카드 안 옛 제목 줄)로 돌려놓아 편집기가 그곳에서 이어진다.
export function restoreWidgetTitleEditInput(entry) {
  const rec = entry?.titleEdit;
  if (!rec) return;
  entry.titleEdit = null;
  try { if (entry.titleEl) entry.titleEl.hidden = false; } catch {}
  const { input, parent, next } = rec;
  if (!input || !input.parentNode || !parent) return;
  try { parent.insertBefore(input, next && next.parentNode === parent ? next : null); } catch {}
}

// 임시 이름 (Lane WIDGETC, 대표님 결정 17 C안): 위젯 카드의 예전 이름 상자(옛 제목 줄 안의 .egd-desk-window-identity: 종류 아이콘·종류 표·제목)를
// 카드 머리 안, 숨긴 옛 제목 줄 바로 뒤(카드 본문 위쪽 줄, 층 1 이라 줌을 따라 작아진다)로 옮겨 다시 보이게 한다. 기본 꺼짐(브리지 능력
// widgetTitleNameBox, 환경 변수 EGDESK_WIDGET_TITLE_NAME_BOX=on 일 때만 켜짐). 새 요소·새 문구 없이 같은 요소를 옮기기만 하므로 그 제목의
// 더블클릭은 기존 편집기를 그 자리에서 연다(Enter 저장·Esc 취소·바깥을 누르면 저장, 기존 그대로). 저장된 제목은 카드 머리 관찰자를 거쳐
// 크롬 바 제목에도 보인다. 크롬 바 제목 더블클릭 = 집중 보기는 그대로. A안(연필 단추)과 같이 켜면 둘 다 동작한다: 연필은 바 제목 자리에서,
// 이름 상자 제목 더블클릭은 이름 상자 자리에서 같은 편집기를 연다(편집기는 한 번에 하나). 꺼져 있으면 아무것도 옮기지 않는다(지금과 바이트 동일).
export const CARD_CHROME_WIDGET_NAME_BOX_FLAG = 'EGDESK_WIDGET_TITLE_NAME_BOX'; // 임시 이름 (Lane WIDGETC)
export const CARD_CHROME_WIDGET_NAME_BOX_CAPABILITY = 'widgetTitleNameBox'; // 임시 이름 (Lane WIDGETC)
export function isWidgetTitleNameBoxCapEnabled(bridgeState) { // 임시 이름 (Lane WIDGETC)
  return bridgeState?.capabilities?.[CARD_CHROME_WIDGET_NAME_BOX_CAPABILITY] === true;
}
// 임시 이름 (Lane WIDGETC): 옮길 이름 상자 = 창 껍데기 카드의 옛 제목 줄(직계 자식)에 있는 이름 상자.
export function findWidgetNameBox(card) {
  const found = findLegacyTitleRow(card);
  if (!found || found.shell !== 'window') return null;
  const node = childElementsOf(found.row).find(n => n?.classList?.contains?.('egd-desk-window-identity')) || null;
  return node ? { node, head: found.head, row: found.row } : null;
}
// 임시 이름 (Lane WIDGETC): 옮겨 둔 이름 상자를 옛 제목 줄의 원래 자리로 되돌린다. 원래 앞 형제(옮기지 않는 손잡이)를 먼저 보고, 없으면 원래 다음 형제,
// 둘 다 없으면 줄 끝. 보드 이름표·보드 메뉴는 N4FIX 가 따로 옮기고 되돌리므로, 어느 쪽이 먼저 되돌려도 원래 순서가 된다.
// 다른 코드가 이름 상자를 머리 밖으로 옮겨 갔으면 우리 것이 아니므로 되돌리지 않고 잊는다.
export function restoreWidgetNameBox(entry) {
  const rec = entry?.nameBox;
  if (!rec) return false;
  entry.nameBox = null;
  const { node, head, row, prev, next } = rec;
  if (!node || !row || typeof row.insertBefore !== 'function' || node.parentNode !== head) return false;
  try {
    if (prev && prev.parentNode === row) row.insertBefore(node, prev.nextSibling || null);
    else if (next && next.parentNode === row) row.insertBefore(node, next);
    else row.insertBefore(node, null);
    return true;
  } catch {
    return false;
  }
}

// 임시 이름 (Lane N4FIX): 크롬 항목 표. 항목이 표에서 빠지거나(카드 제거·크롬 대상 아님·층 꺼짐) 새 항목으로 바뀌면
// 그 항목이 옮겨 둔 기존 요소를 되돌린다. 동기화 본문을 고치지 않으려고 표의 set/delete/clear 에서 처리한다.
class CardChromeEntryMap extends Map {
  constructor(onDrop) {
    super();
    this.onDrop = onDrop;
  }
  set(key, value) {
    const prev = super.get(key);
    if (prev && prev !== value) this.onDrop?.(prev);
    return super.set(key, value);
  }
  delete(key) {
    const prev = super.get(key);
    if (prev) this.onDrop?.(prev);
    return super.delete(key);
  }
  clear() {
    for (const value of super.values()) this.onDrop?.(value);
    super.clear();
  }
}

// The names on the canvas (of a frame, of a card seen from far away) stand close over a card, and the resize zones round a card reach up to 10px out
// of it, over the lower part of the name. Where a name is drawn the pointer is the name's: the zones on that spot let it through until it has left
// the name. Beside the name they work as before. So too for the round point on an edge a line is drawn from: its outer half lies under a zone, and
// where the point is seen a press takes the point, not the size of the card. And for a button of the card behind that is seen beside the edge.
const CANVAS_NAME_SELECTOR = '.egd-card-far-name, .egd-entity-frame-header, .egd-desk-port, .egd-canvas-card :is(button, [role="button"])';
export function letNamesThroughResizeZones({ doc, win, host, isBusy = () => false }) {
  const open = new Set();
  let point = null; // the point the pointer went out over: it stays drawn, though the pointer is not on its card any more
  const at = ev => doc?.elementsFromPoint?.(ev.clientX, ev.clientY) || [];
  const under = (node, ev) => { const box = node.getBoundingClientRect(); return ev.clientX >= box.left && ev.clientX < box.right && ev.clientY >= box.top && ev.clientY < box.bottom; };
  const onName = ev => Boolean(at(ev).find(node => !host.contains(node))?.closest?.(CANVAS_NAME_SELECTOR));
  const close = (ev = null) => {
    if (ev && onName(ev)) return;
    for (const zone of open) zone.style.pointerEvents = '';
    open.clear();
    if (point) point.style.clipPath = '';
    point = null;
    win?.removeEventListener?.('pointermove', close, true);
  };
  // True where the zone under the pointer lies over a name.
  const onZone = ev => {
    if (isBusy()) return false;
    const card = open.size ? null : ev.relatedTarget?.closest?.('.egd-canvas-card, .egd-entity-frame');
    point ||= [...(card?.children || [])].find(node => node.classList.contains('egd-desk-port') && under(node, ev)) || null;
    if (point) point.style.clipPath = 'none';
    if (!onName(ev)) { if (!open.size) close(); return false; }
    if (!open.size) win?.addEventListener?.('pointermove', close, true);
    for (const zone of at(ev).filter(node => node.classList?.contains?.('egd-card-chrome-resize'))) {
      zone.style.pointerEvents = 'none';
      open.add(zone);
    }
    return true;
  };
  return { onZone, close };
}

export function createCardChromeLayerController({
  window: win,
  document: doc,
  viewport,
  layer,
  state,
  getCamera = null,
  focusCard = null,
  revealCard = null, // 임시 이름 (Lane FOCUSTAB): 데스크 화면 밖 카드 크롬에 포커스가 갈 때 호출할 기존 카메라 이동 콜백
  toggleFullscreen = null,
  closeCard = null,
  startPanDrag = null,
  markAgendaDirty = null,
  onGeometryMutated = null,
  createIcon = null,
  initialEnabled = true,
  initialFocusTabPolicyEnabled = false, // 임시 이름 (Lane FOCUSTAB, 기본 꺼짐)
  // 임시 이름 (Lane N3OPT-D): 저배율 6px 손잡이 띠 + 활성·선택·호버 24px 콤팩트 바(기본 꺼짐)
  initialLowZoomGripHybrid = false,
  // 임시 이름 (Lane N6CORNER): NW/NE 모서리 크기 조절 손잡이 외곽 이동 단독 플래그(기본 꺼짐)
  initialCornerHandleOutset = false,
  // 임시 이름 (Lane GRIP50): 저배율 손잡이 띠 경계(미지정 시 기본 0.405 불변)
  initialLowZoomGripHybridThreshold = CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD,
  // 임시 이름 (Lane BACKBARDIM): 가려진 뒤 카드 바 흐림 표시(클릭·호버·드래그 제외) 단독 플래그(기본 꺼짐)
  initialOccludedBarDim = false,
  // 임시 이름 (Lane TOPCLAMP, 기본 꺼짐): 카드 윗변이 화면(또는 2분할 창) 위로 나가면 크롬 바를 화면 위쪽 안에 붙임
  initialTopClamp = false,
  // Opt-in HUD topbar clamp (default off so panning cards & Layer 2 chrome bars glide cleanly together behind #egd-desk-rail without detaching over card content).
  initialHudTopClamp = false,
  // 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나)): 활성 카드 크롬 바에 기존 활성 머리 그라데이션 재사용(기본 꺼짐)
  initialActiveBarHead = false,
  // 임시 이름 (Lane PERFXLATE): 크롬 항목 위치를 left/top 대신 transform: translate3d 로 이동(기본 꺼짐)
  initialTranslatePosition = false,
  // 임시 이름 (Lane PERFOCC): 순수 팬 가림 캐시 및 부분 dirtyMetadataIds 빠른 카메라 경로(기본 꺼짐)
  initialOcclusionCache = false,
  // 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐에서도 화면 고정 크롬 층과 선택 링을 유지하는 플래그(기본 꺼짐)
  initialKeepInLookOff = false,
  // 임시 이름 (Lane P7CHROME-A): 브라우저 2번째 줄 툴바·메모 타깃바 화면 고정 크기 분리(기본 꺼짐)
  initialCardChromeSubbar = false,
  // 임시 이름 (Lane PERFCHROME): 화면 밖 바 visibility 숨김 + 끌기 중 부분 실측 + class·시맨틱 단계 변화 부분 실측(기본 꺼짐)
  initialPartialSync = false,
  // 임시 이름 (Lane P1F-d, R2-H2): 룩 켜짐 판정. 주면 실제 켜짐이 '요청(setEnabled) && (룩 켜짐 || keepInLookOff)'이 되고, 루트 class 가 바뀔 때마다 다시 판정한다.
  // 안 주면(null) 예전처럼 요청만 본다(모듈 단독 시험용).
  isLookOn = null,
  // 임시 이름 (Lane P1F-d, R2-H2): 실제 켜짐이 바뀐 뒤 불린다(active: boolean). 화면 스크립트가 P1F-b 오버레이·레일을 같이 따라가게 할 때 쓴다.
  onActiveChange = null,
  // 임시 이름 (Lane LOOKOFFCHROME): 층이 켜진 채로 룩만 전환될 때(keepInLookOff=true) 오버레이·레일 동기화용 콜백.
  onLookChange = null,
  // 임시 이름 (Lane N4FIX2): 위젯 제목 편집 단추(A안) 플래그의 처음 값. 기본 꺼짐.
  initialWidgetTitleEditButton = false,
  // 임시 이름 (Lane WIDGETC): 위젯 이름 상자 본문 위쪽 줄(C안) 플래그의 처음 값. 기본 꺼짐.
  initialWidgetTitleNameBox = false,
  // 임시 이름 (Lane R6CACHE): fastCamera 정지 후 1회 비-fast 재측정 안전망 지연(ms).
  cameraSettleMs = CARD_CHROME_CAMERA_SETTLE_MS,
} = {}) {
  if (!doc || !viewport || !layer) return null;

  const iconOf = (name, className = 'egd-ui-icon') => {
    if (typeof createIcon === 'function') {
      try {
        const node = createIcon(name, className);
        if (node) return node;
      } catch { /* fallback below */ }
    }
    return makeFallbackIcon(doc, name, className);
  };

  let host = doc.getElementById?.(CARD_CHROME_LAYER_ID) || null;
  if (!host) {
    host = doc.createElement('div');
    host.id = CARD_CHROME_LAYER_ID;
    host.className = 'egd-card-chrome-layer';
    host.setAttribute('data-testid', 'card-chrome-layer');
    host.setAttribute('aria-label', '카드 창 제어 층');
    viewport.appendChild(host);
  }

  let enabled = false;
  let requested = false; // 임시 이름 (Lane P1F-d): setEnabled 로 요청된 값. 실제 켜짐(enabled)은 여기에 룩 켜짐을 더한 값.
  let focusTabPolicyEnabled = Boolean(initialFocusTabPolicyEnabled); // 임시 이름 (Lane FOCUSTAB, 기본 꺼짐)
  let lowZoomGripHybrid = initialLowZoomGripHybrid === true; // 임시 이름 (Lane N3OPT-D): 기본 꺼짐
  let cornerHandleOutset = initialCornerHandleOutset === true; // 임시 이름 (Lane N6CORNER): 기본 꺼짐
  let lowZoomGripHybridThreshold = resolveLowZoomHybridThreshold(initialLowZoomGripHybridThreshold, CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD); // 임시 이름 (Lane GRIP50): 미지정 시 기본 0.405 불변
  let occludedBarDim = initialOccludedBarDim === true; // 임시 이름 (Lane BACKBARDIM): 기본 꺼짐
  let topClampEnabled = initialTopClamp === true; // 임시 이름 (Lane TOPCLAMP): 기본 꺼짐
  let hudTopClampEnabled = initialHudTopClamp === true; // Opt-in HUD topbar clamp (default off)
  let activeBarHead = initialActiveBarHead === true; // 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나)): 기본 꺼짐
  let translatePositionEnabled = initialTranslatePosition === true; // 임시 이름 (Lane PERFXLATE): 기본 꺼짐
  let occlusionCacheEnabled = initialOcclusionCache === true; // 임시 이름 (Lane PERFOCC): 기본 꺼짐
  let keepInLookOff = initialKeepInLookOff === true; // 임시 이름 (Lane LOOKOFFCHROME): 기본 꺼짐
  let lookOffFallbackActive = false; // 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐 크롬 스타일 주입 여부
  let lookOffStyleEl = null; // 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐 전용 <style> 노드
  let lastLookOn = null; // 임시 이름 (Lane LOOKOFFCHROME): 직전 룩 상태 추적
  let cardChromeSubbarOn = initialCardChromeSubbar === true; // 임시 이름 (Lane P7CHROME-A): 기본 꺼짐
  let partialSyncEnabled = initialPartialSync === true; // 임시 이름 (Lane PERFCHROME): 기본 꺼짐
  let hoveredCardId = null; // 임시 이름 (Lane N3OPT-D): 저배율 호버 카드 ID
  let focusedCardId = null; // 임시 이름 (Lane N3OPT-D): 저배율 키보드 초점 카드 ID
  let everEnabled = false;
  let rafId = 0;
  let syncSeq = 0;
  let destroyed = false;
  let pendingFullSync = false; // 임시 이름: Lane PERF camera-only vs full metadata sync coalescing
  let pendingCameraSync = false;
  let pendingDirtyCardSync = false; // 임시 이름 (Lane PERFOCC): 일부 카드 속성·머리줄 변화만 있을 때 전체 강제 재측정을 피한다.
  let syncPartner = null; // 임시 이름: Lane PERF coordinated single-rAF read/write partner
  // 임시 이름 (Lane FOCUSTAB): 항목이 떨어지거나 층이 꺼질 때 옮겨 둔 요소의 원래 tabindex 도 함께 복원한다.
  const restoreSavedRelocatedTabIndex = (entry) => {
    const savedMap = entry?.savedRelocatedTabIndex;
    if (!savedMap || !savedMap.size) return; // 항상 이 모듈이 만든 Map(창 간 instanceof 판정 쓰지 않음)
    for (const [node, orig] of savedMap) {
      if (!node) continue;
      try {
        if (orig === null) node.removeAttribute?.('tabindex');
        else node.setAttribute?.('tabindex', orig);
      } catch {}
    }
    savedMap.clear();
  };
  // 임시 이름 (Lane BACKBARDIM): 가려진 뒤 카드 바 흐림 복제 DOM 정리.
  const removeDimEntry = (entry) => {
    const dim = entry?.dim;
    if (!dim) return;
    entry.dim = null;
    try { dim.item.remove(); } catch {}
  };
  // cardId -> entry. 임시 이름 (Lane N4FIX + P7CHROME-A + WIDGETC + P7CHROME-B): 항목이 빠질 때 옮겨 둔 옛 제목 줄 요소, 이름 상자, 2차 바, 최소화 타일을 되돌리는 표.
  const entries = new CardChromeEntryMap((entry) => {
    removeDimEntry(entry);
    if (partialSyncEnabled) {
      if (entry?.subbarRelocation?.node) selfMovedNodes.delete(entry.subbarRelocation.node);
      if (entry?.minimizedRelocation?.node) selfMovedNodes.delete(entry.minimizedRelocation.node);
    }
    restoreSubbarRelocation(entry, entry?.card);
    restoreMinimizedTileRelocation(entry, entry?.card);
    if (entry?.card) {
      try { if (entry.card.dataset && 'egdMinTileHost' in entry.card.dataset) delete entry.card.dataset.egdMinTileHost; } catch {}
      try { entry.card.removeAttribute?.('data-egd-min-tile-host'); } catch {}
    }
    restoreWidgetNameBox(entry);
    restoreWidgetTitleEditInput(entry);
    restoreSavedRelocatedTabIndex(entry);
    restoreRelocatedNodes(entry?.relocations);
  }); // 임시 이름 (Lane N4FIX2, BACKBARDIM, WIDGETC): 이름 상자·편집 입력 칸·흐림 복제 바도 정리
  const headerCache = new WeakMap(); // card -> cached header element
  const paintedCache = new WeakMap(); // 임시 이름: Lane PERF cached isOccluderPainted per card
  const worldRectCache = new WeakMap(); // 임시 이름 (Lane SAMEFRAME): card -> { left, top, width, height, sig, zoom0 }
  // 임시 이름 (Lane PERFOCC3): 직전 프레임의 가림 입력·결과. 순수 팬·소수 카드 이동 때 영향받지 않는 카드의 결과를 재사용한다.
  let prevOccSnapshot = null;
  let occTopologyDirty = true; // 임시 이름 (Lane PERFOCC3): 카드 추가·제거·창 크기 변경 등 전체 재계산 표시
  let occCacheEpoch = 0; // 임시 이름 (Lane PERFOCC): 순수 팬 구간 식별 세대(무효화 시 증가)
  let occEpochPanX0 = 0; // 임시 이름 (Lane PERFOCC): 현재 순수 팬 세대 시작 pan.x
  let occEpochPanY0 = 0; // 임시 이름 (Lane PERFOCC): 현재 순수 팬 세대 시작 pan.y
  const occCacheStats = { // 임시 이름 (Lane PERFOCC): 시험·측정용 읽기 전용 카운터
    layerComputeCalls: 0,
    layerReuseHits: 0,
    layerComputeMs: 0,
    purePanFrames: 0,
    recomputeFrames: 0,
    partialDirtyFastCameraFrames: 0,
    dirtyMetadataFastBypassFrames: 0,
  };
  const resetOcclusionCacheStats = () => {
    occCacheStats.layerComputeCalls = 0;
    occCacheStats.layerReuseHits = 0;
    occCacheStats.layerComputeMs = 0;
    occCacheStats.purePanFrames = 0;
    occCacheStats.recomputeFrames = 0;
    occCacheStats.partialDirtyFastCameraFrames = 0;
    occCacheStats.dirtyMetadataFastBypassFrames = 0;
  };
  const occDirtyCards = new Set(); // 임시 이름 (Lane PERFOCC3): 속성이 바뀐(또는 끌기 중인) 카드 표시
  const markOccDirty = () => { occTopologyDirty = true; occDirtyCards.clear(); }; // 임시 이름 (Lane PERFOCC3)
  const markCardOccDirty = (card) => { if (card) occDirtyCards.add(card); }; // 임시 이름 (Lane PERFOCC3)
  const dirtyMetadataIds = new Set(); // cardIds whose header/card attributes mutated
  // 임시 이름 (Lane PERFCHROME): class·시맨틱 단계만 바뀐 카드(그 카드만 다시 재고 머리 정보만 다시 맞춤, 프레임 전체 빠른 경로는 유지).
  const lightDirtyIds = new Set();
  // 임시 이름 (Lane PERFCHROME): 플래그 켜짐에서 화면 밖 항목을 hidden 속성 대신 표시 + 인라인 visibility:hidden 으로 숨긴다(프레임 유지).
  // 바 안에 키보드 초점이 있으면 hidden(display:none) 과 같은 결과가 되도록 표시를 붙인 뒤 초점을 뺀다(문서 본문으로).
  const setItemOffscreen = (entry, off) => {
    const item = entry?.item;
    if (!item) return;
    if (item.hidden) item.hidden = false;
    const cur = item.getAttribute?.(CARD_CHROME_SOFT_HIDDEN_ATTR) === '1';
    if (off === cur) return;
    if (off) {
      item.setAttribute?.(CARD_CHROME_SOFT_HIDDEN_ATTR, '1');
      if (item.style) item.style.visibility = 'hidden';
      const active = doc.activeElement;
      if (active && active !== item && typeof item.contains === 'function' && item.contains(active)) {
        try { active.blur?.(); } catch {}
      }
    } else {
      item.removeAttribute?.(CARD_CHROME_SOFT_HIDDEN_ATTR);
      if (item.style) item.style.visibility = '';
    }
  };
  // 임시 이름 (Lane PERFCHROME): 플래그를 끌 때 표시로 숨긴 항목을 지금 방식(hidden 속성)으로 되돌린다.
  const restoreOffscreenItemsToHidden = () => {
    for (const entry of entries.values()) {
      const item = entry?.item;
      if (!item || item.getAttribute?.(CARD_CHROME_SOFT_HIDDEN_ATTR) !== '1') continue;
      item.removeAttribute?.(CARD_CHROME_SOFT_HIDDEN_ATTR);
      if (item.style) item.style.visibility = '';
      item.hidden = true;
    }
  };
  // 임시 이름 (Lane PERFCHROME): 머리 정보 맞추기 중 이 모듈이 옛 제목 줄에서 옮긴 요소(빠짐 기록 1회만 무시하고 지운다).
  let selfMovedNodes = new WeakSet();
  // 임시 이름 (Lane PERFCHROME): 크롬 바 끌기 한 번 동안의 실측 사각형 표 { drag, rects: Map<card, { left, top, width, height, sig, camKey, vpKey }> }.
  let dragRectSession = null;
  let suppressPointerOpSchedule = false;
  let vpRectCache = null; // 임시 이름 (Lane SAMEFRAME): cached viewport rect for zero-read camera frames
  let hudTopFloorCache = null; // 임시 이름(승인 대기): Wave 6 top-HUD clearance floor cached for zero-read fast camera frames
  let lastSyncedTransform = null; // 임시 이름 (Lane SAMEFRAME): layer.style.transform synced on last flush
  let lastSyncedCameraKey = null; // 임시 이름 (Lane SAMEFRAME): camera pan/zoom key synced on last flush
  // 임시 이름 (Lane R6CACHE): 카메라 정지 후 1회 비-fast 재측정 안전망 타이머(시스템 스코프 전역 타이머 미사용, win.setTimeout/clearTimeout만 사용).
  const settleDelayMs = Number.isFinite(cameraSettleMs) && cameraSettleMs >= 0 ? cameraSettleMs : CARD_CHROME_CAMERA_SETTLE_MS;
  let cameraSettleTimerId = null;
  const cancelCameraSettleSync = () => {
    if (cameraSettleTimerId === null) return;
    const id = cameraSettleTimerId;
    cameraSettleTimerId = null;
    if (typeof win?.clearTimeout === 'function') {
      try { win.clearTimeout(id); } catch {}
    }
  };
  const scheduleCameraSettleSync = () => {
    cancelCameraSettleSync();
    if (destroyed || !enabled) return;
    if (typeof win?.setTimeout !== 'function') return;
    cameraSettleTimerId = win.setTimeout(() => {
      cameraSettleTimerId = null;
      if (destroyed || !enabled) return;
      scheduleCameraSync();
    }, settleDelayMs);
  };

  // Active drag/resize initiated from Layer 2 chrome.
  let activeDrag = null;
  let activeResize = null;
  const namesAndZones = letNamesThroughResizeZones({ doc, win, host, isBusy: () => Boolean(activeDrag || activeResize) });
  // 임시 이름: 크롬 레이어 단추가 원본 카드 동작을 호출하는 순간에만 내부 전달을 허용한다.
  let internalActionDispatch = false;
  // 임시 이름 (Lane M6 / PERFCHROME): layer 위임 리스너로 카드 자체의 기하 CSS transition·animation 진행 상태를 추적해 낡은 사각형 재사용을 막는다.
  let cardActiveTransitions = new WeakMap();
  let cardActiveAnimations = new WeakMap();
  let partialSyncMotionListenersActive = false;
  const isCardMotionTracked = (card) => Boolean(
    card && ((cardActiveTransitions.get(card)?.size || 0) > 0 || (cardActiveAnimations.get(card)?.size || 0) > 0),
  );
  const handleCardMotionEvent = (ev, kind, active) => {
    if (!partialSyncEnabled || !enabled || destroyed) return;
    const card = ev?.target;
    if (!card || (card.parentNode !== layer && card.parentElement !== layer)) return;
    const key = kind === 'transition'
      ? String(ev.propertyName || '').toLowerCase()
      : String(ev.animationName || '');
    if (kind === 'transition') {
      if (!GEOMETRIC_TRANSITION_PROPS.has(key)) return;
    } else if (NON_GEOMETRIC_ANIMATION_NAMES.has(key)) {
      return;
    }
    const store = kind === 'transition' ? cardActiveTransitions : cardActiveAnimations;
    let keys = store.get(card);
    if (active) {
      if (!keys) { keys = new Set(); store.set(card, keys); }
      keys.add(key);
      if (dragRectSession) dragRectSession.rects.delete(card);
      worldRectCache.delete(card);
      return;
    }
    if (keys) {
      keys.delete(key);
      if (keys.size === 0) store.delete(card);
    }
    if (dragRectSession) dragRectSession.rects.delete(card);
    worldRectCache.delete(card);
    if (card.id) {
      lightDirtyIds.add(card.id);
      markCardOccDirty(card);
      scheduleCameraSync();
    }
  };
  const onLayerTransitionRun = (ev) => { handleCardMotionEvent(ev, 'transition', true); };
  const onLayerTransitionDone = (ev) => { handleCardMotionEvent(ev, 'transition', false); };
  const onLayerAnimationStart = (ev) => { handleCardMotionEvent(ev, 'animation', true); };
  const onLayerAnimationDone = (ev) => { handleCardMotionEvent(ev, 'animation', false); };
  const syncPartialSyncMotionListeners = () => {
    const want = Boolean(enabled && partialSyncEnabled && !destroyed);
    if (want === partialSyncMotionListenersActive) return;
    partialSyncMotionListenersActive = want;
    if (want) {
      layer.addEventListener?.('transitionrun', onLayerTransitionRun);
      layer.addEventListener?.('transitionend', onLayerTransitionDone);
      layer.addEventListener?.('transitioncancel', onLayerTransitionDone);
      layer.addEventListener?.('animationstart', onLayerAnimationStart);
      layer.addEventListener?.('animationend', onLayerAnimationDone);
      layer.addEventListener?.('animationcancel', onLayerAnimationDone);
    } else {
      layer.removeEventListener?.('transitionrun', onLayerTransitionRun);
      layer.removeEventListener?.('transitionend', onLayerTransitionDone);
      layer.removeEventListener?.('transitioncancel', onLayerTransitionDone);
      layer.removeEventListener?.('animationstart', onLayerAnimationStart);
      layer.removeEventListener?.('animationend', onLayerAnimationDone);
      layer.removeEventListener?.('animationcancel', onLayerAnimationDone);
      cardActiveTransitions = new WeakMap();
      cardActiveAnimations = new WeakMap();
    }
  };

  const readCamera = () => {
    if (typeof getCamera === 'function') {
      const c = getCamera();
      if (c) return c;
    }
    return {
      pan: { x: parseNum(state?.pan?.x, 0), y: parseNum(state?.pan?.y, 0) },
      zoom: Math.max(0.01, parseNum(state?.zoom, 1)),
    };
  };

  const MutationObserverCtor = win?.MutationObserver || (typeof globalThis.MutationObserver === 'function' ? globalThis.MutationObserver : null);

  const applyRootAttr = (active) => {
    const root = doc.documentElement;
    if (!root) return;
    if (active) {
      everEnabled = true;
      try { if (root.dataset) root.dataset.egdCardChromeLayer = '1'; } catch {}
      try { root.setAttribute?.(CARD_CHROME_LAYER_ROOT_ATTR, '1'); } catch {}
      if (lowZoomGripHybrid) {
        try { root.setAttribute?.(CARD_CHROME_LOWZOOM_HYBRID_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_LOWZOOM_HYBRID_ROOT_ATTR); } catch {}
      }
      if (cornerHandleOutset) {
        try { root.setAttribute?.(CARD_CHROME_CORNER_HANDLE_OUTSET_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_CORNER_HANDLE_OUTSET_ROOT_ATTR); } catch {}
      }
      if (occludedBarDim) {
        try { root.setAttribute?.(CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR); } catch {}
      }
      if (topClampEnabled) {
        try { root.setAttribute?.(CARD_CHROME_TOP_CLAMP_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_TOP_CLAMP_ROOT_ATTR); } catch {}
      }

      if (activeBarHead) {
        try { root.setAttribute?.(CARD_CHROME_ACTIVE_BAR_HEAD_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_ACTIVE_BAR_HEAD_ROOT_ATTR); } catch {}
      }
      if (translatePositionEnabled) {
        try { root.setAttribute?.(CARD_CHROME_TRANSLATE_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_TRANSLATE_ROOT_ATTR); } catch {}
      }
      if (cardChromeSubbarOn) {
        try { root.setAttribute?.(CARD_CHROME_SUBBAR_ROOT_ATTR, '1'); } catch {}
      } else {
        try { root.removeAttribute?.(CARD_CHROME_SUBBAR_ROOT_ATTR); } catch {}
      }
      if (partialSyncEnabled) {
        try { root.setAttribute?.(CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR, '1'); } catch {} // 임시 이름 (Lane PERFCHROME)
      } else {
        try { root.removeAttribute?.(CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR); } catch {} // 임시 이름 (Lane PERFCHROME)
      }
    } else if (everEnabled) {
      try {
        if (root.dataset && 'egdCardChromeLayer' in root.dataset) {
          delete root.dataset.egdCardChromeLayer;
        }
      } catch {}
      try { root.removeAttribute?.(CARD_CHROME_LAYER_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_LOWZOOM_HYBRID_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_CORNER_HANDLE_OUTSET_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_OCCLUDED_BAR_DIM_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_TOP_CLAMP_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_ACTIVE_BAR_HEAD_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_TRANSLATE_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_SUBBAR_ROOT_ATTR); } catch {}
      try { root.removeAttribute?.(CARD_CHROME_PARTIAL_SYNC_ROOT_ATTR); } catch {} // 임시 이름 (Lane PERFCHROME)
    }
  };

  const endActivePointerOp = (commit = true) => {
    if (activeDrag) {
      const { card, moved } = activeDrag;
      activeDrag = null;
      dragRectSession = null; // 임시 이름 (Lane PERFCHROME): 끌기가 끝나면 다음 동기화는 전체 실측
      if (card) {
        const connected = card.isConnected !== false;
        delete card._egdLayerChromeDragActive;
        try { card._egdOnChromeDragEnd?.(); } catch {}
        if (commit && moved && connected) {
          try { markAgendaDirty?.('move-card', card); } catch {}
        }
      }
      if (typeof suppressPointerOpSchedule === 'undefined' || !suppressPointerOpSchedule) scheduleSync();
    }
    if (activeResize) {
      const { card, moved } = activeResize;
      activeResize = null;
      if (card) {
        const connected = card.isConnected !== false;
        delete card._egdLayerChromeResizeActive;
        if (commit && moved && connected) {
          try { markAgendaDirty?.('resize-card', card); } catch {}
          try { card._deskWindowShell?.notifyResize?.(); } catch {}
        }
      }
      if (typeof suppressPointerOpSchedule === 'undefined' || !suppressPointerOpSchedule) scheduleSync();
    }
  };

  const applyItemPosition = (entry, leftNum, topNum, snapDpr = null) => {
    if (translatePositionEnabled) {
      const tf = formatCardChromeTranslate3d(leftNum, topNum, snapDpr);
      if (entry.cache.left !== '0px') { entry.cache.left = '0px'; entry.item.style.left = '0px'; }
      if (entry.cache.top !== '0px') { entry.cache.top = '0px'; entry.item.style.top = '0px'; }
      if (entry.cache.transform !== tf) { entry.cache.transform = tf; entry.item.style.transform = tf; }
    } else {
      const leftPx = `${leftNum}px`;
      const topPx = `${topNum}px`;
      if (entry.cache.transform) { entry.cache.transform = ''; entry.item.style.transform = ''; }
      if (entry.cache.left !== leftPx) { entry.cache.left = leftPx; entry.item.style.left = leftPx; }
      if (entry.cache.top !== topPx) { entry.cache.top = topPx; entry.item.style.top = topPx; }
    }
  };

  // Same-frame arithmetic projection for actively dragged/resized card chrome bar (0 gBCR, 0 gCS).
  const syncActivePointerEntrySameFrame = (card, nextWorld, isResize, camera) => {
    if (destroyed || !enabled || !card?.id) return false;
    const entry = entries.get(card.id);
    if (!entry || entry.card !== card || !entry.item?.isConnected) return false;
    const g = entry.lastSyncGeom;
    if (!g || g.minimizedActive || g.isFullscreen) return false;
    const zoom = Math.max(0.01, parseNum(camera?.zoom, 1));
    if (!Number.isFinite(g.zoom) || Math.abs(zoom - g.zoom) > 1e-6) return false;
    const panX = parseNum(camera?.pan?.x, 0);
    const panY = parseNum(camera?.pan?.y, 0);
    const anchorLeft = Number.isFinite(g.worldLeft) ? g.worldLeft : nextWorld.anchorLeft;
    const anchorTop = Number.isFinite(g.worldTop) ? g.worldTop : nextWorld.anchorTop;
    if (!Number.isFinite(anchorLeft) || !Number.isFinite(anchorTop)) return false;
    const curLeft = parseNum(card.style?.left, nextWorld.left);
    const curTop = parseNum(card.style?.top, nextWorld.top);
    const screenLeft = g.screenLeft + (panX - g.panX) + (curLeft - anchorLeft) * zoom;
    const screenTop = g.screenTop + (panY - g.panY) + (curTop - anchorTop) * zoom;
    let screenWidth = g.screenWidth;
    let screenHeight = g.screenHeight;
    if (isResize) {
      const useResizeAnchorH = Boolean(nextWorld.hadMaxHeight && g.syncSeq === nextWorld.startSyncSeq);
      const anchorWidth = Number.isFinite(g.worldWidth) ? g.worldWidth : nextWorld.anchorWidth;
      const anchorHeight = (!useResizeAnchorH && Number.isFinite(g.worldHeight)) ? g.worldHeight : nextWorld.anchorHeight;
      if (!Number.isFinite(anchorWidth) || !Number.isFinite(anchorHeight)) return false;
      const curWidth = parseNum(card.style?.width, nextWorld.width);
      const curHeight = parseNum(card.style?.height, nextWorld.height);
      screenWidth = g.screenWidth + (curWidth - anchorWidth) * zoom;
      screenHeight = g.screenHeight + (curHeight - anchorHeight) * zoom;
      if (!(screenWidth > 0 && screenHeight > 0)) return false;
    }
    const screenRect = {
      left: screenLeft,
      top: screenTop,
      width: screenWidth,
      height: screenHeight,
      right: screenLeft + screenWidth,
      bottom: screenTop + screenHeight,
    };
    const layout = computeChromeLayoutState(screenRect, {
      viewportWidth: g.vpW,
      viewportHeight: g.vpH,
      fullscreen: false,
      focusMode: g.focusMode,
      resizable: g.resizable,
      barHeight: g.baseBarHeight + g.effectiveSubbarHeight,
      topClamp: topClampEnabled,
    });
    if (!layout.visible) return false;
    const leftNum = Math.round(screenLeft * 10) / 10;
    const topNum = Math.round(screenTop * 10) / 10;
    const snapDpr = translatePositionEnabled ? readCardChromeDevicePixelRatio(win) : null;
    applyItemPosition(entry, leftNum, topNum, snapDpr);
    const zVal = parseInt(card.style?.zIndex, 10);
    const zStr = Number.isFinite(zVal) ? String(zVal) : g.zStr;
    if (entry.cache.zIndex !== zStr) { entry.cache.zIndex = zStr; entry.item.style.zIndex = zStr; }
    const widthPx = `${Math.round(screenWidth * 10) / 10}px`;
    const heightPx = `${Math.round(screenHeight * 10) / 10}px`;
    if (isResize) {
      if (entry.cache.width !== widthPx) { entry.cache.width = widthPx; entry.item.style.width = widthPx; }
      if (entry.cache.height !== heightPx) { entry.cache.height = heightPx; entry.item.style.height = heightPx; }
      const narrowAttr = layout.narrow ? '1' : '0';
      const densityAttr = layout.density || (layout.narrow ? 'narrow' : 'full');
      const boardCompactAttr = screenWidth < CARD_CHROME_BOARD_COMPACT_WIDTH_PX ? '1' : '0';
      const resizableAttr = layout.showResize ? '1' : '0';
      if (entry.cache.narrow !== narrowAttr) {
        entry.cache.narrow = narrowAttr;
        entry.item.dataset.narrow = narrowAttr;
        entry.item.setAttribute('data-narrow', narrowAttr);
      }
      if (entry.cache.density !== densityAttr) {
        entry.cache.density = densityAttr;
        entry.item.dataset.chromeDensity = densityAttr;
        entry.item.setAttribute('data-chrome-density', densityAttr);
      }
      if (entry.cache.boardCompact !== boardCompactAttr) {
        entry.cache.boardCompact = boardCompactAttr;
        entry.item.dataset.chromeBoardCompact = boardCompactAttr;
        entry.item.setAttribute('data-chrome-board-compact', boardCompactAttr);
      }
      if (entry.cache.resizable !== resizableAttr) {
        entry.cache.resizable = resizableAttr;
        entry.item.dataset.resizable = resizableAttr;
        entry.item.setAttribute('data-resizable', resizableAttr);
        for (const hit of entry.resizeEls) hit.hidden = !layout.showResize;
      }
    }
    const hudTopFloor = Number.isFinite(g.hudTopFloor) ? g.hudTopFloor : 0;
    const totalBarH = g.baseBarHeight + g.effectiveSubbarHeight;
    const hudBarTopOffset = (
      !topClampEnabled
      && hudTopFloor > 0
      && !g.focusMode
      && g.baseBarHeight > 0
      && (screenRect.top - totalBarH) < hudTopFloor
      && screenRect.bottom >= (hudTopFloor + totalBarH)
    ) ? (hudTopFloor - screenRect.top) : null;
    const hudChromeInsetPx = (() => {
      if (hudBarTopOffset === null) return null;
      const overlapScreen = Math.min(totalBarH, Math.max(0, (hudTopFloor + totalBarH) - screenRect.top));
      if (!(overlapScreen > 0.5)) return null;
      return `${Math.round((overlapScreen / zoom) * 10) / 10}px`;
    })();
    const barTopOffset = (topClampEnabled && layout.topClamped) ? layout.barTopOffset : null;
    if (topClampEnabled && barTopOffset !== null) {
      const clampedAbsTop = Math.round((screenTop + barTopOffset) * 10) / 10;
      const barTopPx = `${Math.round((clampedAbsTop - topNum) * 10) / 10}px`;
      if (entry.cache.barTop !== barTopPx) {
        entry.cache.barTop = barTopPx;
        entry.bar.style.top = barTopPx;
      }
      if (entry.cache.barBottom) {
        entry.cache.barBottom = '';
        entry.bar.style.bottom = '';
      }
      if (entry.cache.topClamped !== '1') {
        entry.cache.topClamped = '1';
        entry.item.setAttribute(CARD_CHROME_TOP_CLAMPED_ATTR, '1');
      }
      if (entry.cache.hudTopClamped !== undefined) {
        delete entry.cache.hudTopClamped;
        entry.item.removeAttribute?.('data-egd-hud-top-clamped');
      }
      if (entry.subbarSlot) {
        if (entry.cache.subbarTop) { entry.cache.subbarTop = ''; entry.subbarSlot.style.top = ''; }
        if (entry.cache.subbarBottom) { entry.cache.subbarBottom = ''; entry.subbarSlot.style.bottom = ''; }
      }
      clearCardHudChromeInset(entry);
    } else if (!topClampEnabled && hudBarTopOffset !== null) {
      const clampedAbsTop = Math.round((screenTop + hudBarTopOffset) * 10) / 10;
      const barTopPx = `${Math.round((clampedAbsTop - topNum) * 10) / 10}px`;
      if (entry.cache.barTop !== barTopPx) {
        entry.cache.barTop = barTopPx;
        entry.bar.style.top = barTopPx;
      }
      if (entry.cache.barBottom !== 'auto') {
        entry.cache.barBottom = 'auto';
        entry.bar.style.bottom = 'auto';
      }
      if (entry.cache.hudTopClamped !== '1') {
        entry.cache.hudTopClamped = '1';
        entry.item.setAttribute('data-egd-hud-top-clamped', '1');
      }
      if (entry.cache.topClamped !== undefined) {
        delete entry.cache.topClamped;
        entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
      }
      if (entry.subbarSlot) {
        if (g.effectiveSubbarHeight > 0) {
          const subbarTopPx = `${Math.round(((clampedAbsTop + g.baseBarHeight) - topNum) * 10) / 10}px`;
          if (entry.cache.subbarTop !== subbarTopPx) { entry.cache.subbarTop = subbarTopPx; entry.subbarSlot.style.top = subbarTopPx; }
          if (entry.cache.subbarBottom !== 'auto') { entry.cache.subbarBottom = 'auto'; entry.subbarSlot.style.bottom = 'auto'; }
        } else {
          if (entry.cache.subbarTop) { entry.cache.subbarTop = ''; entry.subbarSlot.style.top = ''; }
          if (entry.cache.subbarBottom) { entry.cache.subbarBottom = ''; entry.subbarSlot.style.bottom = ''; }
        }
      }
      syncCardHudChromeInset(entry, card, hudChromeInsetPx);
    } else {
      if (entry.cache.barTop) {
        entry.cache.barTop = '';
        entry.bar.style.top = '';
      }
      if (entry.cache.barBottom) {
        entry.cache.barBottom = '';
        entry.bar.style.bottom = '';
      }
      if (entry.cache.topClamped !== undefined) {
        delete entry.cache.topClamped;
        entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
      }
      if (entry.cache.hudTopClamped !== undefined) {
        delete entry.cache.hudTopClamped;
        entry.item.removeAttribute?.('data-egd-hud-top-clamped');
      }
      if (entry.subbarSlot) {
        if (entry.cache.subbarTop) { entry.cache.subbarTop = ''; entry.subbarSlot.style.top = ''; }
        if (entry.cache.subbarBottom) { entry.cache.subbarBottom = ''; entry.subbarSlot.style.bottom = ''; }
      }
      clearCardHudChromeInset(entry);
    }
    const dockTopAttr = layout.dockInsideTop ? '1' : '0';
    if (entry.cache.dockInsideTop !== dockTopAttr) {
      entry.cache.dockInsideTop = dockTopAttr;
      entry.item.dataset.dockInsideTop = dockTopAttr;
      entry.item.setAttribute('data-dock-inside-top', dockTopAttr);
    }
    if (entry.dim && occludedBarDim) {
      const isTopClampedNow = Boolean(topClampEnabled && barTopOffset !== null);
      const isHudTopClampedNow = Boolean(!topClampEnabled && hudBarTopOffset !== null);
      syncDimEntry(entry, {
        leftPx: `${leftNum}px`,
        topPx: `${topNum}px`,
        widthPx: isResize ? widthPx : (entry.cache.width || widthPx),
        heightPx: isResize ? heightPx : (entry.cache.height || heightPx),
        zStr,
        occlusion: g.occlusion,
        effectiveBarHeight: g.baseBarHeight,
        barTopOffset: isTopClampedNow ? barTopOffset : (isHudTopClampedNow ? hudBarTopOffset : null),
        barTopPx: (isTopClampedNow || isHudTopClampedNow) ? (entry.cache.barTop || '') : '',
        topClamped: isTopClampedNow,
        hudTopClamped: isHudTopClampedNow,
        suppressInFocus: Boolean(state?.cardFullscreen?.cardId),
        activeAttr: g.activeAttr,
        selectedAttr: g.selectedAttr,
        narrowAttr: entry.cache.narrow || (layout.narrow ? '1' : '0'),
        densityAttr: entry.cache.density || layout.density || 'full',
        hybridMode: g.hybridMode,
        effectiveSubbarHeight: g.effectiveSubbarHeight,
      });
    }
    return true;
  };

  const onWindowMouseMove = (ev) => {
    if (!activeDrag && !activeResize) return;
    if (!Number.isFinite(ev?.clientX) || !Number.isFinite(ev?.clientY)) return;
    const camera = readCamera();
    const zoom = Math.max(0.01, parseNum(camera.zoom, 1));
    if (activeDrag) {
      const { card } = activeDrag;
      if (!card?.isConnected) { endActivePointerOp(false); return; }
      const dx = (ev.clientX - activeDrag.startX) / zoom;
      const dy = (ev.clientY - activeDrag.startY) / zoom;
      if (Math.abs(ev.clientX - activeDrag.startX) > 1 || Math.abs(ev.clientY - activeDrag.startY) > 1) {
        activeDrag.moved = true;
      }
      const nextLeft = activeDrag.left + dx;
      const nextTop = activeDrag.top + dy;
      card.style.left = `${nextLeft}px`;
      card.style.top = `${nextTop}px`;
      markCardOccDirty(card);
      try { onGeometryMutated?.(card, 'move'); } catch {}
      syncActivePointerEntrySameFrame(card, {
        left: nextLeft,
        top: nextTop,
        anchorLeft: activeDrag.left,
        anchorTop: activeDrag.top,
      }, false, camera);
      scheduleSync();
      return;
    }
    if (activeResize) {
      const { card, edges, limits } = activeResize;
      if (!card?.isConnected) { endActivePointerOp(false); return; }
      const dx = (ev.clientX - activeResize.startX) / zoom;
      const dy = (ev.clientY - activeResize.startY) / zoom;
      if (Math.abs(ev.clientX - activeResize.startX) > 1 || Math.abs(ev.clientY - activeResize.startY) > 1) {
        activeResize.moved = true;
      }
      const next = computeResizedWorldRect(activeResize, edges, dx, dy, limits);
      card.style.left = `${next.left}px`;
      card.style.top = `${next.top}px`;
      card.style.width = `${next.width}px`;
      card.style.height = `${next.height}px`;
      markCardOccDirty(card);
      try { card._deskWindowShell?.notifyResize?.(); } catch {}
      try { onGeometryMutated?.(card, 'resize'); } catch {}
      syncActivePointerEntrySameFrame(card, {
        left: next.left,
        top: next.top,
        width: next.width,
        height: next.height,
        anchorLeft: activeResize.left,
        anchorTop: activeResize.top,
        anchorWidth: activeResize.width,
        anchorHeight: activeResize.height,
        hadMaxHeight: activeResize.hadMaxHeight,
        startSyncSeq: activeResize.startSyncSeq,
      }, true, camera);
      scheduleSync();
    }
  };

  // The bar and the edges sit outside the card, so pressing them takes the keys off a running terminal.
  const releaseActivePointerOp = () => {
    const card = (activeDrag || activeResize)?.card;
    endActivePointerOp(true);
    try { card?._focusRunningTerminal?.(); } catch {}
  };

  const onWindowMouseUp = () => {
    if (activeDrag || activeResize) releaseActivePointerOp();
  };

  // 임시 이름: mouseup 이 누락된 pointerup 단독 해제에서도 activeDrag/activeResize 를 종료한다.
  const onWindowPointerUp = () => {
    if (activeDrag || activeResize) releaseActivePointerOp();
  };

  const onWindowBlur = () => {
    if (activeDrag || activeResize) endActivePointerOp(true);
  };

  const onWindowKeyDown = (ev) => {
    if (!activeDrag || ev?.key !== 'Escape') return;
    if (ev.defaultPrevented || ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
    const drag = activeDrag;
    const { card, left, top } = drag;
    try { card?._egdCancelDrag?.(); } catch {}
    if (activeDrag === drag) {
      activeDrag = null;
      if (card) delete card._egdLayerChromeDragActive;
    }
    if (card?.isConnected) {
      if (Number.isFinite(left)) card.style.left = `${left}px`;
      if (Number.isFinite(top)) card.style.top = `${top}px`;
      if (card.classList) card.classList.remove('egd-card-dragging', 'egd-card-dragging-over-chat');
      markCardOccDirty(card);
      try { onGeometryMutated?.(card, 'move'); } catch {}
      try { syncNow(); } catch { scheduleSync(); }
    }
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  // 임시 이름(승인 대기) (Lane NB-RESIZECANCEL): 크롬 층 취소 래퍼를 끌기 시작과 리사이즈 시작이 함께 쓴다. 전에는 끌기 시작에서만
  // 설치해서, 끌기를 한 번도 안 한 카드는 리사이즈 도중 _egdCancelDrag 가 와도 activeResize·_egdLayerChromeResizeActive 가 남고
  // 다음 mouseup 이 그 리사이즈를 저장했다. 래퍼 내용은 그대로이고 카드마다 한 번만 설치한다.
  const armChromeCancel = (card, ev) => {
    const prevCancel = card._egdCancelDrag;
    if (!('_egdLayerChromeOrigCancel' in card)) {
      card._egdLayerChromeOrigCancel = typeof prevCancel === 'function' ? prevCancel : null;
      card._egdCancelDrag = () => {
        if (activeDrag && activeDrag.card === card) {
          activeDrag = null;
          // Lane ESCIME: 취소된 드래그는 놓기 때 endActivePointerOp 가 표식을 지우지 못하므로 여기서 지운다(읽는 곳 없는 내부 표식).
          delete card._egdLayerChromeDragActive;
        }
        if (typeof dragRectSession !== 'undefined' && dragRectSession?.drag?.card === card) dragRectSession = null;
        if (activeResize && activeResize.card === card) {
          activeResize = null;
          delete card._egdLayerChromeResizeActive; // 임시 이름 (Lane MEMODRAG)
        }
        try { card._egdOnChromeDragCancel?.(); } catch {} // 임시 이름 (Lane MEMODRAG)
        try { card._egdLayerChromeOrigCancel?.(); } catch {}
      };
    }
    ev.preventDefault?.();
  };

  const startDragForCard = (card, ev) => {
    if (!enabled || !card?.isConnected) return;
    if (ev.button !== 0) return;
    if (state?.panModifier) {
      startPanDrag?.(ev);
      return;
    }
    if (ev.shiftKey && !ev.altKey && !ev.ctrlKey && !ev.metaKey) return;
    if (card.classList?.contains?.('egd-card-fullscreen') || card.classList?.contains?.('egd-card-focus-split-secondary') || (card.id && (state?.cardFullscreen?.cardId === card.id || state?.cardFullscreen?.split?.cardId === card.id))) {
      focusCard?.(card, { skipClearance: true, userSelection: ev.isTrusted === true });
      return;
    }
    if (activeDrag || activeResize) endActivePointerOp(false, { schedule: false });
    const selectedCardsNow = typeof doc !== 'undefined' && typeof doc?.querySelectorAll === 'function'
      ? Array.from(doc.querySelectorAll('.egd-canvas-card.egd-entity-selected') || []).filter(n => n?.isConnected !== false)
      : Array.from(layer?.children || []).filter(n => n?.isConnected !== false && n?.classList?.contains?.('egd-entity-selected'));
    const preserveMultiSelection = Boolean(
      card.classList?.contains?.('egd-entity-selected')
      && selectedCardsNow.length > 1
      && selectedCardsNow.includes(card),
    );
    focusCard?.(card, { skipClearance: true, ...(preserveMultiSelection ? { preserveMultiSelection } : {}), userSelection: ev.isTrusted === true });
    const left = parseNum(card.offsetLeft, parseNum(card.style?.left, 0));
    const top = parseNum(card.offsetTop, parseNum(card.style?.top, 0));
    activeDrag = {
      card,
      startX: parseNum(ev.clientX, 0),
      startY: parseNum(ev.clientY, 0),
      left,
      top,
      moved: false,
    };
    card._egdLayerChromeDragActive = true;
    try { card._egdOnChromeDragStart?.(); } catch {}
    const prevAddDelta = card._egdAddDragOriginDelta;
    if (!card._egdLayerChromeOrigAddDelta) {
      card._egdLayerChromeOrigAddDelta = typeof prevAddDelta === 'function' ? prevAddDelta : null;
      card._egdAddDragOriginDelta = (dx, dy) => {
        if (activeDrag && activeDrag.card === card) {
          if (Number.isFinite(dx)) activeDrag.left += dx;
          if (Number.isFinite(dy)) activeDrag.top += dy;
        }
        try { card._egdLayerChromeOrigAddDelta?.(dx, dy); } catch {}
      };
    }
    armChromeCancel(card, ev); // 임시 이름(승인 대기) (Lane NB-RESIZECANCEL)
  };

  const startResizeForCard = (card, edges, ev) => {
    if (!enabled || !card?.isConnected || !edges) return;
    if (ev.button !== 0) return;
    if (state?.panModifier) {
      startPanDrag?.(ev);
      return;
    }
    if (card.classList?.contains?.('egd-card-fullscreen') || card.classList?.contains?.('egd-card-focus-split-secondary') || (card.id && (state?.cardFullscreen?.cardId === card.id || state?.cardFullscreen?.split?.cardId === card.id))) return;
    if (card.classList?.contains?.('egd-card-collapsed')) return;
    if (activeDrag || activeResize) endActivePointerOp(false, { schedule: false });
    focusCard?.(card, { skipClearance: true, userSelection: ev.isTrusted === true });
    const style = typeof win?.getComputedStyle === 'function' ? win.getComputedStyle(card) : null;
    const { width, height } = measureResizeStartCssSize(card, style, { width: 320, height: 250 });
    const { left, top } = measureResizeStartCssOrigin(card, style);
    const hadMaxHeight = Boolean(card.style?.maxHeight);
    if (hadMaxHeight) {
      card.style.height = `${height}px`;
      card.style.maxHeight = '';
    }
    activeResize = {
      card,
      edges,
      startX: parseNum(ev.clientX, 0),
      startY: parseNum(ev.clientY, 0),
      left,
      top,
      width,
      height,
      hadMaxHeight,
      startSyncSeq: typeof syncSeq === 'number' ? syncSeq : 0,
      moved: false,
      limits: {
        minWidth: parseNum(style?.minWidth, 320) || 320,
        minHeight: parseNum(style?.minHeight, 250) || 250,
      },
    };
    card._egdLayerChromeResizeActive = true;
    armChromeCancel(card, ev); // 임시 이름(승인 대기) (Lane NB-RESIZECANCEL): 끌기를 안 한 카드도 취소 래퍼를 갖게
    ev.stopPropagation?.();
  };

  const buildEntry = (card, kind) => {
    const item = doc.createElement('div');
    item.className = 'egd-card-chrome-item';
    item.dataset.cardId = card.id;
    item.dataset.cardKind = kind;
    item.setAttribute('data-card-id', card.id);
    item.setAttribute('data-card-kind', kind);
    item.setAttribute('data-testid', 'card-chrome-item');

    const bar = doc.createElement('div');
    bar.className = 'egd-card-chrome-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '창 제어');
    bar.setAttribute('data-testid', 'card-chrome-bar');

    const grip = doc.createElement('div');
    grip.className = 'egd-card-chrome-grip';
    grip.setAttribute('data-chrome-drag', '1');
    grip.setAttribute('data-testid', 'card-chrome-grip');
    grip.setAttribute('title', '카드 이동');
    grip.setAttribute('aria-label', '카드 이동');
    grip.setAttribute('tabindex', '0');
    grip.appendChild(iconOf('grip', 'egd-ui-icon egd-card-chrome-grip-icon'));

    const kindIconWrap = doc.createElement('span');
    kindIconWrap.className = 'egd-card-chrome-kind-icon';
    kindIconWrap.setAttribute('aria-hidden', 'true');
    kindIconWrap.appendChild(iconOf(ownKindLookup(KIND_ICON_BY_CARD_KIND, kind, 'square'), 'egd-ui-icon'));

    const titleEl = doc.createElement('div');
    titleEl.className = 'egd-card-chrome-title';
    titleEl.setAttribute('data-chrome-drag', '1');
    titleEl.setAttribute('data-testid', 'card-chrome-title');

    const actionsEl = doc.createElement('div');
    actionsEl.className = 'egd-card-chrome-actions';
    actionsEl.setAttribute('data-no-window-drag', 'true');

    const buttons = new Map();
    for (const spec of CHROME_BUTTON_SPECS) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = spec.cls;
      btn.setAttribute('data-chrome-action', spec.key);
      btn.setAttribute('data-testid', spec.testid);
      btn.setAttribute('data-no-window-drag', 'true');
      btn.setAttribute('title', spec.defaultLabel);
      btn.setAttribute('aria-label', spec.defaultLabel);
      btn.hidden = true;
      btn.appendChild(iconOf(spec.icon, 'egd-ui-icon'));
      btn.addEventListener('mousedown', (ev) => {
        ev.stopPropagation?.();
      });
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation?.();
        const liveCard = doc.getElementById?.(card.id) || card;
        if (!liveCard?.isConnected) return;
        const source = liveCard.querySelector?.(spec.selector);
        if (source && typeof source.click === 'function') {
          internalActionDispatch = true;
          try {
            source.click();
          } finally {
            internalActionDispatch = false;
          }
          scheduleSync();
        } else if (spec.key === 'close' && liveCard.classList?.contains?.('egd-board-missing') && typeof closeCard === 'function') {
          closeCard(liveCard);
          scheduleSync();
        }
      });
      actionsEl.appendChild(btn);
      buttons.set(spec.key, { btn, spec });
    }

    bar.appendChild(grip);
    bar.appendChild(kindIconWrap);
    bar.appendChild(titleEl);
    bar.appendChild(actionsEl);

    bar.addEventListener('mousedown', (ev) => {
      if (!isChromeDragHandleTarget(ev.target, ev)) return;
      const liveCard = doc.getElementById?.(card.id) || card;
      startDragForCard(liveCard, ev);
    });
    bar.addEventListener('dblclick', (ev) => {
      if (!isChromeDragHandleTarget(ev.target, ev)) return;
      const liveCard = doc.getElementById?.(card.id) || card;
      if (!liveCard?.isConnected) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      toggleFullscreen?.(liveCard);
      scheduleSync();
    });

    item.appendChild(bar);

    const resizeEls = [];
    for (const spec of CARD_CHROME_RESIZE_SPECS) {
      const hit = doc.createElement('div');
      hit.className = `egd-card-chrome-resize ${spec.cls}`;
      hit.dataset.edges = JSON.stringify(spec.edges);
      hit.setAttribute('data-edges', JSON.stringify(spec.edges));
      hit.setAttribute('data-resize-edge', spec.name);
      hit.setAttribute('data-testid', `card-chrome-resize-${spec.name}`);
      hit.addEventListener('pointerover', namesAndZones.onZone);
      hit.addEventListener('pointermove', namesAndZones.onZone);
      hit.addEventListener('mousedown', (ev) => {
        if (namesAndZones.onZone(ev)) return;
        const liveCard = doc.getElementById?.(card.id) || card;
        startResizeForCard(liveCard, spec.edges, ev);
      });
      item.appendChild(hit);
      resizeEls.push(hit);
    }

    host.appendChild(item);

    return {
      cardId: card.id,
      card,
      kind,
      item,
      bar,
      grip,
      titleEl,
      actionsEl,
      buttons,
      resizeEls,
      dim: null, // 임시 이름 (Lane BACKBARDIM): 플래그 켜짐 + 가림 시에만 지연 생성되는 포인터 비활성 흐림 복제 바
      savedRelocatedTabIndex: new Map(), // 임시 이름 (Lane FOCUSTAB)
      metadataSynced: false,
      cache: {},
    };
  };

  // 임시 이름 (Lane BACKBARDIM): 가려진 뒤 카드 크롬 바의 시각 전용 흐림 복제 요소.
  // pointer-events: none + aria-hidden="true" + 비대화형 span 만 사용해 클릭·호버·드래그·Tab·접근성 트리에 일절 개입하지 않는다.
  const buildDimEntry = (entry) => {
    const dimItem = doc.createElement('div');
    dimItem.className = 'egd-card-chrome-dim-item';
    dimItem.setAttribute('aria-hidden', 'true');
    dimItem.setAttribute(CARD_CHROME_OCCLUDED_DIM_ATTR, '1');
    dimItem.setAttribute('data-dim-card-id', entry.cardId);
    dimItem.setAttribute('data-dim-card-kind', entry.kind);
    dimItem.style.pointerEvents = 'none';

    const dimBar = doc.createElement('div');
    dimBar.className = 'egd-card-chrome-dim-bar';
    dimBar.setAttribute('aria-hidden', 'true');
    dimBar.style.pointerEvents = 'none';

    const dimGrip = doc.createElement('span');
    dimGrip.className = 'egd-card-chrome-dim-grip';
    dimGrip.setAttribute('aria-hidden', 'true');
    dimGrip.appendChild(iconOf('grip', 'egd-ui-icon'));

    const dimKindIcon = doc.createElement('span');
    dimKindIcon.className = 'egd-card-chrome-dim-kind-icon';
    dimKindIcon.setAttribute('aria-hidden', 'true');
    dimKindIcon.appendChild(iconOf(ownKindLookup(KIND_ICON_BY_CARD_KIND, entry.kind, 'square'), 'egd-ui-icon'));

    const dimTitle = doc.createElement('span');
    dimTitle.className = 'egd-card-chrome-dim-title';
    dimTitle.setAttribute('aria-hidden', 'true');

    const dimActions = doc.createElement('span');
    dimActions.className = 'egd-card-chrome-dim-actions';
    dimActions.setAttribute('aria-hidden', 'true');

    const dimButtons = new Map();
    for (const spec of CHROME_BUTTON_SPECS) {
      const btn = doc.createElement('span');
      btn.className = `egd-card-chrome-dim-btn egd-card-chrome-dim-btn-${spec.key}`;
      btn.setAttribute('aria-hidden', 'true');
      btn.hidden = true;
      btn.appendChild(iconOf(spec.icon, 'egd-ui-icon'));
      dimActions.appendChild(btn);
      dimButtons.set(spec.key, btn);
    }

    dimBar.appendChild(dimGrip);
    dimBar.appendChild(dimKindIcon);
    dimBar.appendChild(dimTitle);
    dimBar.appendChild(dimActions);
    dimItem.appendChild(dimBar);

    if (typeof host.insertBefore === 'function' && entry.item.parentNode === host) {
      host.insertBefore(dimItem, entry.item);
    } else {
      host.appendChild(dimItem);
    }

    return {
      item: dimItem,
      bar: dimBar,
      titleEl: dimTitle,
      buttons: dimButtons,
      cache: {},
    };
  };

  // 임시 이름 (Lane BACKBARDIM + NB-DIMCLONE + DIMCLONE): 가려진 구멍이 크롬 바 띠와 겹칠 때만 흐림 복제 바를 동기화하고, 아니면 즉시 제거한다.
  const syncDimEntry = (entry, {
    leftPx,
    topPx,
    widthPx,
    heightPx,
    zStr,
    occlusion,
    effectiveBarHeight,
    barTopOffset = null,
    barTopPx = '',
    topClamped = false,
    hudTopClamped = false,
    suppressInFocus = false,
    activeAttr,
    selectedAttr,
    narrowAttr,
    densityAttr,
    hybridMode,
    effectiveSubbarHeight = 0, // 임시 이름 (Lane NB-DIMCLONE): 보이는 둘째 줄 높이(px). 숨김·SUBBAR 꺼짐이면 0
  }) => {
    // 임시 이름 (Lane DIMCLONE): 룩 꺼짐(!lookOn())에서는 BACKBARDIM CSS(:root.egd-design-virtual)가 적용되지 않으므로 스타일 없는 (0,0) 흐림 복제를 만들거나 유지하지 않는다.
    if (!occludedBarDim || !lookOn() || suppressInFocus || !occlusion?.occluded) {
      if (entry.dim) removeDimEntry(entry);
      return;
    }
    // 임시 이름 (Lane NB-DIMCLONE + Wave 16 W16-P1-1): 상단 고정(TOPCLAMP 또는 HUD 레일 클램프)이 아니고 둘째 줄이 보이면 원래 바는 그 높이만큼 위(CSS bottom: calc(100% + Npx))라 판정도 그 줄을 본다.
    // 고정이면 barTopOffset 그대로, 둘째 줄 0 이면 null 그대로라 지금과 같다.
    const isAnyTopClamped = Boolean(topClamped || hudTopClamped);
    const dimSubbarLift = (!isAnyTopClamped && Number.isFinite(effectiveSubbarHeight) && effectiveSubbarHeight > 0) ? effectiveSubbarHeight : 0;
    const dimBarTopOffset = dimSubbarLift > 0 ? -((Number.isFinite(effectiveBarHeight) ? effectiveBarHeight : CARD_CHROME_BAR_HEIGHT_PX) + dimSubbarLift) : barTopOffset;
    if (!holesIntersectChromeBar(occlusion.holes, effectiveBarHeight, dimBarTopOffset)) {
      if (entry.dim) removeDimEntry(entry);
      return;
    }
    const dim = entry.dim || (entry.dim = buildDimEntry(entry));
    if (!dim.item.isConnected) {
      if (typeof host.insertBefore === 'function' && entry.item.parentNode === host) {
        host.insertBefore(dim.item, entry.item);
      } else {
        host.appendChild(dim.item);
      }
    }
    if (dim.item.hidden) dim.item.hidden = false;
    if (dim.cache.left !== leftPx) { dim.cache.left = leftPx; dim.item.style.left = leftPx; }
    if (dim.cache.top !== topPx) { dim.cache.top = topPx; dim.item.style.top = topPx; }
    if (dim.cache.width !== widthPx) { dim.cache.width = widthPx; dim.item.style.width = widthPx; }
    if (dim.cache.height !== heightPx) { dim.cache.height = heightPx; dim.item.style.height = heightPx; }
    if (dim.cache.zIndex !== zStr) { dim.cache.zIndex = zStr; dim.item.style.zIndex = zStr; }
    const nextDimBarTop = isAnyTopClamped ? barTopPx : '';
    const nextDimBarBottom = isAnyTopClamped ? 'auto' : (dimSubbarLift > 0 ? `calc(100% + ${dimSubbarLift}px)` : ''); // 임시 이름 (Lane NB-DIMCLONE): 원래 바 CSS(uc.css SUBBAR 규칙)와 같은 식
    if (dim.cache.barTop !== nextDimBarTop) { dim.cache.barTop = nextDimBarTop; dim.bar.style.top = nextDimBarTop; }
    if (dim.cache.barBottom !== nextDimBarBottom) { dim.cache.barBottom = nextDimBarBottom; dim.bar.style.bottom = nextDimBarBottom; }
    if (topClamped) {
      if (dim.cache.topClamped !== '1') {
        dim.cache.topClamped = '1';
        dim.item.setAttribute(CARD_CHROME_TOP_CLAMPED_ATTR, '1');
      }
    } else if (dim.cache.topClamped !== undefined) {
      delete dim.cache.topClamped;
      dim.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
    }
    if (hudTopClamped) {
      if (dim.cache.hudTopClamped !== '1') {
        dim.cache.hudTopClamped = '1';
        dim.item.setAttribute('data-egd-hud-top-clamped', '1');
      }
    } else if (dim.cache.hudTopClamped !== undefined) {
      delete dim.cache.hudTopClamped;
      dim.item.removeAttribute?.('data-egd-hud-top-clamped');
    }
    const nextDimSubbarMode = dimSubbarLift > 0 ? 'visible' : '';
    if (dim.cache.subbarMode !== nextDimSubbarMode) {
      dim.cache.subbarMode = nextDimSubbarMode;
      if (nextDimSubbarMode) dim.item.setAttribute('data-chrome-subbar', nextDimSubbarMode);
      else dim.item.removeAttribute?.('data-chrome-subbar');
    }
    if (dim.cache.holesRef !== occlusion.holes) {
      dim.cache.holesRef = occlusion.holes;
      const holesClip = buildChromeOcclusionHolesClipPath(occlusion.holes);
      if (dim.cache.clipPath !== holesClip) {
        dim.cache.clipPath = holesClip;
        dim.item.style.clipPath = holesClip;
      }
    }
    if (dim.cache.active !== activeAttr) { dim.cache.active = activeAttr; dim.item.setAttribute('data-active', activeAttr); }
    if (dim.cache.selected !== selectedAttr) { dim.cache.selected = selectedAttr; dim.item.setAttribute('data-selected', selectedAttr); }
    if (dim.cache.narrow !== narrowAttr) { dim.cache.narrow = narrowAttr; dim.item.setAttribute('data-narrow', narrowAttr); }
    if (dim.cache.density !== densityAttr) { dim.cache.density = densityAttr; dim.item.setAttribute('data-chrome-density', densityAttr); }
    if (hybridMode !== null) {
      if (dim.cache.hybridMode !== hybridMode) {
        dim.cache.hybridMode = hybridMode;
        dim.item.setAttribute('data-chrome-low-zoom', hybridMode);
      }
    } else if (dim.cache.hybridMode !== undefined) {
      delete dim.cache.hybridMode;
      dim.item.removeAttribute?.('data-chrome-low-zoom');
    }
    const title = entry.cache.title || '';
    if (dim.cache.title !== title) {
      dim.cache.title = title;
      dim.titleEl.textContent = title;
    }
    for (const [key, { btn }] of entry.buttons) {
      const dimBtn = dim.buttons.get(key);
      if (!dimBtn) continue;
      const wantHidden = Boolean(btn.hidden);
      if (dimBtn.hidden !== wantHidden) dimBtn.hidden = wantHidden;
    }
  };

  // 임시 이름 (Lane N4FIX): 옛 제목 줄이 실제로 숨겨지는 조건(CSS 와 같음: 층 켜짐, 첫 브라우저 집중 아님, 카드가 층의 직계 자식)에서만 옮긴다.
  const legacyTitleRowHidden = (card) => Boolean(
    enabled
    && !isInitialBrowserFocusActive()
    && card
    && (card.parentElement === layer || card.parentNode === layer),
  );
  // 임시 이름 (Lane N4FIX): 숨겨진 옛 제목 줄의 보드 이름표·보드 메뉴는 크롬 바 제목 오른쪽으로, 온톨로지 렌즈는 카드 머리의 옛 제목 줄 바로 뒤로 옮긴다.
  // 같은 요소(같은 누름 처리·같은 문구)를 옮기기만 하므로 화면 스크립트가 이 요소에 쓰는 값(소속 보드·렌즈 문구)은 그대로 보인다.
  const syncLegacyTitleRowRelocations = (entry, card) => {
    try {
      const records = entry.relocations || (entry.relocations = []);
      if (!legacyTitleRowHidden(card) || card?.classList?.contains?.('egd-card-collapsed')) {
        if (partialSyncEnabled) for (const rec of records) selfMovedNodes.delete(rec.node); // 임시 이름 (Lane PERFCHROME): 되돌린 뒤의 빠짐은 우리 것이 아니다
        restoreSavedRelocatedTabIndex(entry);
        restoreRelocatedNodes(records);
        return;
      }
      if (records.some(rec => rec.where === 'bar') && doc.documentElement?.getAttribute?.('data-egd-edge-context-bar') === '1') {
        restoreSavedRelocatedTabIndex(entry);
        restoreRelocatedNodes(records);
      }
      // 다른 코드가 옮겨 간 요소는 더 이상 우리 것이 아니다(되돌리지 않고 잊는다).
      for (let i = records.length - 1; i >= 0; i -= 1) {
        const rec = records[i];
        const home = rec.where === 'bar' ? entry.bar : rec.head;
        if (rec.node?.parentNode !== home) {
          if (partialSyncEnabled) selfMovedNodes.delete(rec.node); // 임시 이름 (Lane PERFCHROME)
          records.splice(i, 1);
        }
      }
      for (const step of planLegacyTitleRowRelocations(card)) {
        // 임시 이름 (Lane P7CHROME-B): 2차 바 플래그가 켜지면 온톨로지 렌즈 줄(where='head')은 층 2 subbar 가 맡는다.
        if (cardChromeSubbarOn && step.where === 'head') continue;
        if (records.some(rec => rec.node === step.node)) continue;
        const rec = {
          node: step.node,
          where: step.where,
          head: step.head,
          parent: step.node.parentNode,
          next: step.node.nextSibling || null,
          prev: step.node.previousSibling || null,
          tabindex: step.node.getAttribute?.('tabindex') ?? null, // 임시 이름 (Lane N4FIX2)
        };
        // 임시 이름 (Lane PERFCHROME): 스스로 옮긴 요소 표시(머리줄을 지켜보는 카드만: 빠짐 기록이 실제로 오는 경우에만 표시가 쓰인다)
        if (partialSyncEnabled && cardObservers.get(card.id)?.withHeader === true) selfMovedNodes.add(step.node);
        if (step.where === 'bar') {
          entry.bar.insertBefore(step.node, entry.actionsEl);
        } else {
          const placed = records.filter(r => r.where === 'head' && r.node.parentNode === step.head);
          const after = placed.length ? placed[placed.length - 1].node : step.row;
          step.head.insertBefore(step.node, after?.nextSibling || null);
        }
        records.push(rec);
      }
    } catch { /* ignore in mock DOMs */ }
  };

  // 임시 이름 (Lane P7CHROME-A + P7CHROME-B, 결정 43-3): 브라우저 툴바·메모 타깃바·온톨로지 렌즈 줄·채팅 대화 머리줄을 층 2(.egd-card-chrome-subbar)로 옮기고 40% 이하 표시 규칙을 반영한다.
  // 플래그가 꺼져 있거나 첫 브라우저 집중(egd-initial-browser-focus) 상태이면 원래 자리로 되돌려 기준 HEAD 와 동일하게 유지한다.
  const clearSubbarEntryAttrs = (entry) => {
    if (!entry) return;
    if (entry.cache.subbarMode !== undefined) {
      delete entry.cache.subbarMode;
      try { if (entry.item.dataset && 'chromeSubbar' in entry.item.dataset) delete entry.item.dataset.chromeSubbar; } catch {}
      try { entry.item.removeAttribute?.('data-chrome-subbar'); } catch {}
    }
    delete entry.cache.memoAnchor;
    delete entry.cache.subbarTop;
    delete entry.cache.subbarBottom;
  };
  const restoreHeadRelocationForNode = (entry, node) => {
    const records = entry?.relocations;
    if (!Array.isArray(records) || !node) return;
    const idx = records.findIndex(r => r?.where === 'head' && r.node === node);
    if (idx < 0) return;
    const [rec] = records.splice(idx, 1);
    restoreRelocatedNodes([rec]);
  };
  const syncSubbarRelocation = (entry, card, subbarState) => {
    try {
      if (!cardChromeSubbarOn || !subbarState?.active || !legacyTitleRowHidden(card)) {
        if (entry.subbarRelocation || entry.subbarSlot) {
          if (partialSyncEnabled && entry.subbarRelocation?.node) selfMovedNodes.delete(entry.subbarRelocation.node);
          const restored = restoreSubbarRelocation(entry, card);
          clearSubbarEntryAttrs(entry);
          if (restored) {
            try { card?._deskWindowShell?.notifyResize?.(); } catch {}
          }
        } else {
          clearSubbarEntryAttrs(entry);
        }
        return;
      }
      if (entry.subbarRelocation && entry.subbarSlot) {
        const rec = entry.subbarRelocation;
        const detachedFromSlot = rec.node?.parentNode !== entry.subbarSlot;
        const parentDetached = rec.parent && rec.parent.isConnected === false;
        const freshChatNode = entry.kind === 'chat' ? findCardSubbarElement(card, 'chat') : null;
        const replacedByFresh = Boolean(freshChatNode && freshChatNode !== rec.node);
        if (detachedFromSlot || parentDetached || replacedByFresh) {
          if (partialSyncEnabled && rec.node) selfMovedNodes.delete(rec.node);
          if (rec.node && rec.node.parentNode === entry.subbarSlot) {
            try { rec.node.remove?.(); } catch {}
          }
          if (card?._egdChromeSubbarNode === rec.node) {
            try { delete card._egdChromeSubbarNode; } catch {}
          }
          entry.subbarRelocation = null;
        }
      }
      if (!entry.subbarRelocation) {
        const toolbarNode = findCardSubbarElement(card, entry.kind);
        if (!toolbarNode) {
          if (entry.subbarSlot) {
            try { entry.subbarSlot.remove?.(); } catch {}
            entry.subbarSlot = null;
          }
          clearSubbarEntryAttrs(entry);
          return;
        }
        if (entry.kind === 'ontology') {
          // N4FIX 가 .egd-card-header 로 먼저 옮겨 둔 렌즈 줄이면 원래 부모(.egd-desk-window-identity)로 먼저 되돌린 뒤 층 2 로 옮긴다.
          restoreHeadRelocationForNode(entry, toolbarNode);
        }
        if (!entry.subbarSlot) {
          const slot = doc.createElement('div');
          slot.className = 'egd-card-chrome-subbar';
          slot.setAttribute('data-testid', 'card-chrome-subbar');
          slot.setAttribute('data-no-window-drag', 'true');
          slot.addEventListener('mousedown', (ev) => {
            if (ev.button !== 0) return;
            const liveCard = doc.getElementById?.(card.id) || card;
            if (liveCard?.isConnected) focusCard?.(liveCard, { skipClearance: true, userSelection: ev.isTrusted === true });
          });
          entry.item.insertBefore(slot, entry.bar.nextSibling || null);
          entry.subbarSlot = slot;
        }
        entry.subbarRelocation = {
          node: toolbarNode,
          parent: toolbarNode.parentNode,
          next: toolbarNode.nextSibling || null,
          prev: toolbarNode.previousSibling || null,
        };
        // 임시 이름 (Lane M6 / PERFCHROME+P7CHROME): 2차 바가 관찰 중인 머리줄·채팅 본문에서 빠지며 생기는 자기 이동 기록을 1회 무시하도록 표시한다.
        if (partialSyncEnabled) {
          const obs = cardObservers.get(card.id);
          if (obs && obs.withHeader === true && (entry.kind !== 'chat' || obs.subbarOn === true)) {
            selfMovedNodes.add(toolbarNode);
          }
        }
        entry.subbarSlot.appendChild(toolbarNode);
        card._egdChromeSubbarNode = toolbarNode;
        try { card?._deskWindowShell?.notifyResize?.(); } catch {}
      }
      const nextMode = subbarState.visible ? 'visible' : 'hidden';
      if (entry.cache.subbarMode !== nextMode) {
        entry.cache.subbarMode = nextMode;
        if (entry.item.dataset) entry.item.dataset.chromeSubbar = nextMode;
        entry.item.setAttribute('data-chrome-subbar', nextMode);
      }
      if (entry.subbarSlot && entry.subbarSlot.hidden !== !subbarState.visible) {
        entry.subbarSlot.hidden = !subbarState.visible;
      }
      if (entry.kind === 'memo' && entry.subbarSlot) {
        const anchorState = card.dataset?.memoAnchor || card.getAttribute?.('data-memo-anchor') || '';
        if (entry.cache.memoAnchor !== anchorState) {
          entry.cache.memoAnchor = anchorState;
          if (anchorState) {
            if (entry.subbarSlot.dataset) entry.subbarSlot.dataset.memoAnchor = anchorState;
            entry.subbarSlot.setAttribute('data-memo-anchor', anchorState);
          } else {
            try { if (entry.subbarSlot.dataset && 'memoAnchor' in entry.subbarSlot.dataset) delete entry.subbarSlot.dataset.memoAnchor; } catch {}
            entry.subbarSlot.removeAttribute?.('data-memo-anchor');
          }
        }
      }
    } catch { /* ignore in mock DOMs */ }
  };

  // 임시 이름 (Lane P7CHROME-B, 결정 43-3): 최소화 타일(.egd-minimized-tile)을 층 2(.egd-card-chrome-minimized-tile, 96x96px 고정)로 옮기고 40% 이하 표시 규칙을 반영한다.
  const clearMinimizedTileEntryAttrs = (entry, card = null) => {
    if (!entry) return;
    if (entry.cache.minimizedMode !== undefined) {
      delete entry.cache.minimizedMode;
      try { if (entry.item.dataset && 'chromeMinimized' in entry.item.dataset) delete entry.item.dataset.chromeMinimized; } catch {}
      try { entry.item.removeAttribute?.('data-chrome-minimized'); } catch {}
    }
    const targetCard = card || entry.card || null;
    if (targetCard) {
      try { if (targetCard.dataset && 'egdMinTileHost' in targetCard.dataset) delete targetCard.dataset.egdMinTileHost; } catch {}
      try { targetCard.removeAttribute?.('data-egd-min-tile-host'); } catch {}
    }
    if (entry.bar && entry.bar.hidden) {
      entry.bar.hidden = false;
    }
  };
  const restoreMinimizedTileNodeToCard = (entry, card = null) => {
    if (!entry) return false;
    const rec = entry.minimizedRelocation;
    entry.minimizedRelocation = null;
    const targetCard = card || entry.card || null;
    if (partialSyncEnabled && rec?.node) selfMovedNodes.delete(rec.node);
    if (targetCard && targetCard._egdChromeMinimizedTileNode && (!rec?.node || targetCard._egdChromeMinimizedTileNode === rec.node)) {
      try { delete targetCard._egdChromeMinimizedTileNode; } catch {}
    }
    if (rec?.node && rec.parent && typeof rec.parent.insertBefore === 'function') {
      try {
        if (!entry.minimizedSlot || rec.node.parentNode === entry.minimizedSlot) {
          const activeBefore = doc?.activeElement || null;
          const keepFocus = (activeBefore && (activeBefore === rec.node || rec.node.contains?.(activeBefore))) ? activeBefore : null;
          if (rec.next && rec.next.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.next);
          else if (rec.prev && rec.prev.parentNode === rec.parent) rec.parent.insertBefore(rec.node, rec.prev.nextSibling || null);
          else rec.parent.insertBefore(rec.node, null);
          if (keepFocus && doc?.activeElement !== keepFocus && typeof keepFocus.focus === 'function') {
            try { keepFocus.focus({ preventScroll: true }); } catch { try { keepFocus.focus(); } catch {} }
          }
          return true;
        }
      } catch { /* ignore in mock DOMs */ }
    }
    return false;
  };
  const ensureMinimizedSlot = (entry, card) => {
    if (entry.minimizedSlot) return entry.minimizedSlot;
    const slot = doc.createElement('div');
    slot.className = 'egd-card-chrome-minimized-tile';
    slot.setAttribute('data-testid', 'card-chrome-minimized-tile');
    slot.addEventListener('mousedown', (ev) => {
      if (ev.button !== 0) return;
      const liveCard = doc.getElementById?.(card.id) || card;
      if (!liveCard?.isConnected) return;
      if (ev.target?.closest?.('button, .egd-minimized-tile-btn, [data-no-window-drag]')) {
        focusCard?.(liveCard, { skipClearance: true, userSelection: ev.isTrusted === true });
        return;
      }
      startDragForCard(liveCard, ev);
    });
    entry.item.appendChild(slot);
    entry.minimizedSlot = slot;
    return slot;
  };
  const syncMinimizedTileRelocation = (entry, card, minimizedTileState) => {
    try {
      if (!cardChromeSubbarOn || !minimizedTileState?.active || !legacyTitleRowHidden(card)) {
        if (entry.minimizedRelocation || entry.minimizedSlot || entry.cache.minimizedMode !== undefined) {
          if (partialSyncEnabled && entry.minimizedRelocation?.node) selfMovedNodes.delete(entry.minimizedRelocation.node);
          restoreMinimizedTileRelocation(entry, card);
          clearMinimizedTileEntryAttrs(entry, card);
        }
        return;
      }
      if (!minimizedTileState.visible) {
        if (entry.minimizedRelocation) {
          restoreMinimizedTileNodeToCard(entry, card);
        }
        const restingTileNode = findCardMinimizedTileElement(card);
        if (!restingTileNode) {
          if (entry.minimizedSlot) {
            try { entry.minimizedSlot.remove?.(); } catch {}
            entry.minimizedSlot = null;
          }
          clearMinimizedTileEntryAttrs(entry, card);
          return;
        }
        const slot = ensureMinimizedSlot(entry, card);
        if (entry.bar && !entry.bar.hidden) {
          entry.bar.hidden = true;
        }
        if (entry.cache.minimizedMode !== 'hidden') {
          entry.cache.minimizedMode = 'hidden';
          if (entry.item.dataset) entry.item.dataset.chromeMinimized = 'hidden';
          entry.item.setAttribute('data-chrome-minimized', 'hidden');
        }
        if (slot && slot.hidden !== true) {
          slot.hidden = true;
        }
        if (card.getAttribute?.('data-egd-min-tile-host') !== 'hidden') {
          if (card.dataset) card.dataset.egdMinTileHost = 'hidden';
          card.setAttribute?.('data-egd-min-tile-host', 'hidden');
        }
        return;
      }
      if (entry.minimizedRelocation && entry.minimizedSlot && entry.minimizedRelocation.node?.parentNode !== entry.minimizedSlot) {
        if (partialSyncEnabled && entry.minimizedRelocation?.node) selfMovedNodes.delete(entry.minimizedRelocation.node);
        if (card?._egdChromeMinimizedTileNode === entry.minimizedRelocation.node) {
          try { delete card._egdChromeMinimizedTileNode; } catch {}
        }
        entry.minimizedRelocation = null;
      }
      if (!entry.minimizedRelocation) {
        const tileNode = findCardMinimizedTileElement(card);
        if (!tileNode) {
          if (entry.minimizedSlot) {
            try { entry.minimizedSlot.remove?.(); } catch {}
            entry.minimizedSlot = null;
          }
          clearMinimizedTileEntryAttrs(entry, card);
          return;
        }
        ensureMinimizedSlot(entry, card);
        entry.minimizedRelocation = {
          node: tileNode,
          parent: tileNode.parentNode,
          next: tileNode.nextSibling || null,
          prev: tileNode.previousSibling || null,
        };
        // 임시 이름 (Lane M6 / PERFCHROME+P7CHROME): 최소화 타일이 관찰 중인 카드 직계에서 빠지며 생기는 자기 이동 기록을 1회 무시하도록 표시한다.
        if (partialSyncEnabled && cardObservers.get(card.id)?.subbarOn === true) {
          selfMovedNodes.add(tileNode);
        }
        const activeBefore = doc?.activeElement || null;
        const keepFocus = (activeBefore && (activeBefore === tileNode || tileNode.contains?.(activeBefore))) ? activeBefore : null;
        if (entry.minimizedSlot.hidden !== false) {
          entry.minimizedSlot.hidden = false;
        }
        if (entry.cache.minimizedMode !== 'visible') {
          entry.cache.minimizedMode = 'visible';
          if (entry.item.dataset) entry.item.dataset.chromeMinimized = 'visible';
          entry.item.setAttribute('data-chrome-minimized', 'visible');
        }
        entry.minimizedSlot.appendChild(tileNode);
        card._egdChromeMinimizedTileNode = tileNode;
        if (keepFocus && doc?.activeElement !== keepFocus && typeof keepFocus.focus === 'function') {
          try { keepFocus.focus({ preventScroll: true }); } catch { try { keepFocus.focus(); } catch {} }
        }
      }
      if (entry.bar && !entry.bar.hidden) {
        entry.bar.hidden = true;
      }
      const nextMode = 'visible';
      if (entry.cache.minimizedMode !== nextMode) {
        entry.cache.minimizedMode = nextMode;
        if (entry.item.dataset) entry.item.dataset.chromeMinimized = nextMode;
        entry.item.setAttribute('data-chrome-minimized', nextMode);
      }
      if (entry.minimizedSlot && entry.minimizedSlot.hidden !== false) {
        entry.minimizedSlot.hidden = false;
      }
      if (card.getAttribute?.('data-egd-min-tile-host') !== nextMode) {
        if (card.dataset) card.dataset.egdMinTileHost = nextMode;
        card.setAttribute?.('data-egd-min-tile-host', nextMode);
      }
    } catch { /* ignore in mock DOMs */ }
  };

  // 임시 이름 (Lane N4FIX2): A안 플래그 상태와 연필 단추.
  let widgetTitleEditButtonOn = initialWidgetTitleEditButton === true;
  const openWidgetTitleEditorInBar = (entry) => {
    const card = doc.getElementById?.(entry.cardId) || entry.card;
    if (!card?.isConnected) return;
    let input = entry.titleEdit?.input?.parentNode ? entry.titleEdit.input : (card.querySelector?.('.egd-widget-title-input') || null);
    if (!input) {
      const source = card.querySelector?.('.egd-widget-card-title');
      if (!source) return;
      // 기존 편집기를 그 제스처(제목 더블클릭) 그대로 연다. 옛 줄 차단(guardLegacyDragEvent)은 이 내부 전달만 통과시킨다.
      internalActionDispatch = true;
      try {
        const Ctor = win?.MouseEvent || globalThis.MouseEvent;
        source.dispatchEvent(new Ctor('dblclick', { bubbles: true, cancelable: true, detail: 2, view: win }));
      } catch {} finally {
        internalActionDispatch = false;
      }
      input = card.querySelector?.('.egd-widget-title-input') || null;
    }
    if (!input) return;
    // 옛 제목 줄이 보이는 동안(첫 브라우저 집중 등)은 편집기가 열린 그 자리에서 쓴다.
    if (!entry.titleEdit && legacyTitleRowHidden(card)) {
      entry.titleEdit = { input, parent: input.parentNode, next: input.nextSibling || null };
      const settle = () => Promise.resolve().then(() => {
        if (entry.titleEdit?.input !== input || input.parentNode) return;
        entry.titleEdit = null;
        entry.titleEl.hidden = false;
        scheduleSync();
      });
      input.addEventListener('keydown', settle);
      input.addEventListener('blur', settle);
      entry.bar.insertBefore(input, entry.titleEl);
      entry.titleEl.hidden = true;
    }
    try { input.focus(); input.select?.(); } catch {}
  };
  const syncWidgetTitleEditButton = (entry, card) => {
    try {
      if (entry.titleEdit && !entry.titleEdit.input?.parentNode) {
        entry.titleEdit = null;
        entry.titleEl.hidden = false;
      }
      const want = widgetTitleEditButtonOn && entry.kind === 'widget' && Boolean(card?.querySelector?.('.egd-widget-card-title'));
      if (want && !entry.titleEditBtn) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'egd-card-chrome-btn egd-card-chrome-btn-edit-title'; // 임시 이름 (Lane N4FIX2)
        btn.setAttribute('data-chrome-action', 'edit-title'); // 임시 이름 (Lane N4FIX2)
        btn.setAttribute('data-testid', 'card-chrome-edit-title'); // 임시 이름 (Lane N4FIX2)
        btn.setAttribute('data-no-window-drag', 'true');
        btn.setAttribute('title', CARD_CHROME_WIDGET_TITLE_EDIT_LABEL);
        btn.setAttribute('aria-label', CARD_CHROME_WIDGET_TITLE_EDIT_LABEL);
        btn.appendChild(iconOf('pencil', 'egd-ui-icon'));
        btn.addEventListener('mousedown', (ev) => { ev.stopPropagation?.(); });
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation?.();
          openWidgetTitleEditorInBar(entry);
        });
        entry.actionsEl.insertBefore(btn, entry.actionsEl.firstChild || null);
        entry.titleEditBtn = btn;
      } else if (!want && entry.titleEditBtn) {
        restoreWidgetTitleEditInput(entry);
        entry.titleEditBtn.remove();
        entry.titleEditBtn = null;
      }
    } catch { /* ignore in mock DOMs */ }
  };

  // 임시 이름 (Lane WIDGETC): C안 플래그 상태와 이름 상자 옮김. 옛 제목 줄이 실제로 숨겨지는 동안(층 켜짐, 첫 브라우저 집중 아님, 층의 직계 카드),
  // 접히지 않은 위젯 카드에서만 옮긴다(접힌 카드는 CSS 가 옛 제목 줄을 숨기지 않는다). 아니면 되돌린다.
  let widgetTitleNameBoxOn = initialWidgetTitleNameBox === true;
  const syncWidgetNameBox = (entry, card) => {
    try {
      const want = widgetTitleNameBoxOn
        && entry.kind === 'widget'
        && legacyTitleRowHidden(card)
        && !card?.classList?.contains?.('egd-card-collapsed');
      const rec = entry.nameBox;
      if (rec && (!want || rec.node?.parentNode !== rec.head)) restoreWidgetNameBox(entry);
      if (!want || entry.nameBox) return;
      const found = findWidgetNameBox(card);
      if (!found) return;
      entry.nameBox = {
        node: found.node,
        head: found.head,
        row: found.row,
        prev: found.node.previousSibling || null,
        next: found.node.nextSibling || null,
      };
      found.head.insertBefore(found.node, found.row.nextSibling || null);
    } catch { /* ignore in mock DOMs */ }
  };
  // 임시 이름 (Lane WIDGETC): 옮겨 둔 이름 상자 안(제목·종류 표·편집 입력 칸)이면 참. 카드 본문 위쪽 줄이 된 것이라 옛 줄 차단에서 뺀다.
  const isRelocatedWidgetNameBoxTarget = (target) => {
    if (!widgetTitleNameBoxOn) return false;
    const box = target?.closest?.('.egd-desk-window-identity');
    if (!box) return false;
    const card = box.closest?.('.egd-canvas-card');
    const entry = card?.id ? entries.get(card.id) : null;
    return Boolean(entry?.nameBox && entry.nameBox.node === box && box.parentNode === entry.nameBox.head);
  };

  const syncEntryMetadata = (entry, card) => {
    const title = extractCardTitle(card, entry.kind);
    if (entry.cache.title !== title) {
      entry.cache.title = title;
      entry.titleEl.textContent = title;
      entry.titleEl.title = title;
    }
    // A past card can be reopened by an agent, and a user's card can be
    // moved by one. Only a newly placed card has this provenance.
    const placed = card._agentMark?.placement === 'new';
    if (placed && !entry.originEl) {
      const origin = doc.createElement('span');
      origin.className = 'egd-card-chrome-origin';
      origin.textContent = 'AI가 놓음';
      origin.setAttribute('data-chrome-drag', '1');
      entry.bar.insertBefore(origin, entry.actionsEl);
      entry.originEl = origin;
    } else if (!placed && entry.originEl) {
      entry.originEl.remove();
      entry.originEl = null;
    }
    for (const { btn, spec } of entry.buttons.values()) {
      const source = card.querySelector?.(spec.selector) || null;
      const missingCloseFallback = Boolean(!source && spec.key === 'close' && card.classList?.contains?.('egd-board-missing') && typeof closeCard === 'function');
      const show = Boolean((source && !source.hidden) || missingCloseFallback);
      if (btn.hidden !== !show) btn.hidden = !show;
      if (!show) continue;
      const label = source ? (source.getAttribute?.('aria-label') || source.title || spec.defaultLabel) : spec.defaultLabel;
      const tooltip = source ? (source.title || label) : label;
      if (btn.getAttribute?.('aria-label') !== label) btn.setAttribute('aria-label', label);
      if (btn.title !== tooltip) btn.title = tooltip;
      const pressed = source ? source.getAttribute?.('aria-pressed') : null;
      if (pressed != null) {
        if (btn.getAttribute?.('aria-pressed') !== pressed) btn.setAttribute('aria-pressed', pressed);
      } else if (btn.hasAttribute?.('aria-pressed')) {
        btn.removeAttribute('aria-pressed');
      }
      const expanded = source ? source.getAttribute?.('aria-expanded') : null;
      if (expanded != null) {
        if (btn.getAttribute?.('aria-expanded') !== expanded) btn.setAttribute('aria-expanded', expanded);
      } else if (btn.hasAttribute?.('aria-expanded')) {
        btn.removeAttribute('aria-expanded');
      }
    }
    if (entry.kind === 'file') {
      const stateNode = card.querySelector?.('.egd-file-card-state') || null;
      const dirty = Boolean(
        card.dataset?.egdDirty === 'true'
        || card.getAttribute?.('data-egd-dirty') === 'true'
        || stateNode?.getAttribute?.('data-egd-dirty') === 'true',
      );
      if (entry.cache.dirty !== dirty) {
        entry.cache.dirty = dirty;
        if (dirty) {
          if (!entry.dirtyEl) {
            const dot = doc.createElement('span');
            dot.className = 'egd-card-chrome-dirty';
            dot.textContent = '●';
            dot.setAttribute('data-egd-dirty', 'true');
            dot.setAttribute('data-testid', 'card-chrome-dirty');
            dot.setAttribute('role', 'img');
            entry.dirtyEl = dot;
          }
          const dirtyLabel = stateNode?.textContent?.trim() || '작업사본 · 미저장';
          entry.dirtyEl.setAttribute('aria-label', dirtyLabel);
          entry.dirtyEl.title = dirtyLabel;
          if (entry.dirtyEl.parentNode !== entry.bar) {
            entry.bar.insertBefore(entry.dirtyEl, entry.titleEl || null);
          }
          entry.item.setAttribute('data-egd-dirty', 'true');
          entry.bar.setAttribute('data-egd-dirty', 'true');
        } else {
          if (entry.dirtyEl?.parentNode) {
            try { entry.dirtyEl.remove(); } catch {}
          }
          entry.item.removeAttribute?.('data-egd-dirty');
          entry.bar.removeAttribute?.('data-egd-dirty');
        }
      }
    }
    syncLegacyTitleRowRelocations(entry, card); // 임시 이름 (Lane N4FIX)
    syncWidgetNameBox(entry, card); // 임시 이름 (Lane WIDGETC)
    syncWidgetTitleEditButton(entry, card); // 임시 이름 (Lane N4FIX2)
  };

  const collectDirectCards = () => (
    layer.querySelectorAll
      ? Array.from(layer.querySelectorAll(':scope > .egd-canvas-card'))
      : Array.from(layer.children || []).filter(n => n?.classList?.contains?.('egd-canvas-card'))
  );

  const cardHasHeaderFast = (card) => {
    if (card?.classList?.contains?.('egd-board-missing')) return true;
    const cached = headerCache.get(card);
    if (cached && cached.isConnected !== false && card.contains?.(cached)) return true;
    const found = card.querySelector?.('.egd-chat-card-header, .egd-card-header') || null;
    if (found) headerCache.set(card, found);
    else headerCache.delete(card);
    return Boolean(found);
  };

  // 임시 이름 (Lane N3OPT-D): Phase 1 읽기 단계에서 활성·선택·호버·초점·조작 중 여부를 판정(레이아웃 읽기 없음).
  const isCardInteractiveForHybrid = (card) => {
    if (!card || !card.id) return false;
    const active = Boolean(card.classList?.contains?.('egd-entity-active') || state?.activeEntityId === card.id);
    const selected = Boolean(card.classList?.contains?.('egd-entity-selected'));
    const hovered = hoveredCardId === card.id;
    const focused = focusedCardId === card.id;
    const pointerOp = activeDrag?.card === card || activeResize?.card === card;
    return active || selected || hovered || focused || pointerOp;
  };

  // 임시 이름 (Lane P7FIX, N-1 + Lane PERF + Lane N3OPT-D): Phase 1 읽기 단계에서 headerCache 를 재사용해
  // outline·marker 시맨틱 축약을 포함한 공통 판정 규칙을 적용한다(쓰기 단계 레이아웃 읽기 없음).
  const isCardEligibleFast = (card, { layerId, fullscreenCardId }) => {
    if (!card || !card.id) return false;
    const cl = card.classList;
    if (!cl?.contains?.('egd-canvas-card')) return false;
    const isFullscreen = cl.contains('egd-card-fullscreen') || cl.contains('egd-card-focus-split-secondary') || (Boolean(fullscreenCardId) && card.id === fullscreenCardId);
    const parentId = card.parentElement?.id || card.parentNode?.id || '';
    // 임시 이름 (Lane P7CHROME-B): 플래그 켜짐 시 접힌 카드의 최소화 타일(.egd-minimized-tile)도 층 2 화면 고정 타일로 수용한다.
    if (cardChromeSubbarOn && cl.contains('egd-card-collapsed')) {
      if (card.isConnected === false || card.hidden || isFullscreen) return false;
      if (cl.contains('egd-side-dock-card') || card.dataset?.sideDockPinned === 'true') return false;
      if (parentId !== layerId) return false;
      const existingEntry = entries.get(card.id);
      return Boolean(existingEntry?.minimizedRelocation?.node || findCardMinimizedTileElement(card));
    }
    const cardKind = cardChromeSubbarOn ? detectCardKind(card) : '';
    const allowSubbarInteractiveSemantic = Boolean(
      cardChromeSubbarOn
      && !lowZoomGripHybrid
      && (cardKind === 'browser' || cardKind === 'memo' || cardKind === 'ontology' || cardKind === 'chat')
      && isCardInteractiveForHybrid(card),
    );
    const eligible = lowZoomGripHybrid
      ? cardHasVisibleChromeBar(card, {
        hasHeader: cardHasHeaderFast,
        allowSemanticOutline: true,
        allowSemanticMarker: isCardInteractiveForHybrid(card),
      })
      : allowSubbarInteractiveSemantic
        ? cardHasVisibleChromeBar(card, {
          hasHeader: cardHasHeaderFast,
          allowSemanticOutline: true,
          allowSemanticMarker: true,
        })
        : cardHasVisibleChromeBar(card, { hasHeader: cardHasHeaderFast });
    if (!eligible) return false;
    if (!isFullscreen && parentId !== layerId) return false;
    return true;
  };

  const collectCandidateCards = (directCards = collectDirectCards()) => {
    const out = [];
    const seen = new Set();
    const fullscreenCardId = state?.cardFullscreen?.cardId || null;
    const layerId = layer.id || 'egd-canvas-layer';
    for (const card of directCards) {
      if (!isCardEligibleFast(card, { layerId, fullscreenCardId })) continue;
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      out.push(card);
    }
    if (fullscreenCardId && !seen.has(fullscreenCardId)) {
      const fsCard = doc.getElementById?.(fullscreenCardId);
      if (fsCard && isCardEligibleFast(fsCard, { layerId, fullscreenCardId })) {
        seen.add(fsCard.id);
        out.push(fsCard);
      }
    }
    return { candidates: out, directCards, eligibleCardIds: seen };
  };

  const cardObservers = new Map(); // cardId -> { card, observer, withHeader }

  // 임시 이름 (Lane P1F-d, R2-H1): 크롬이 없는 카드(크롬 없는 위젯, 접힌 카드 등)도 뒤 카드 크롬을 가릴 수 있으므로,
  // 층의 모든 직계 카드(extraCards)는 속성(style·class·hidden)만 지켜보고, 크롬 대상 카드(cards)는 머리줄까지 지켜본다.
  const syncCardObservers = (cards, extraCards = []) => {
    if (typeof MutationObserverCtor !== 'function') return;
    const keepIds = new Set();
    const wanted = new Map();
    for (const card of cards) {
      if (card?.id) wanted.set(card.id, { card, withHeader: true });
    }
    for (const card of extraCards) {
      if (card?.id && !wanted.has(card.id)) wanted.set(card.id, { card, withHeader: false });
    }
    for (const [id, { card, withHeader }] of wanted) {
      keepIds.add(id);
      const existing = cardObservers.get(id);
      if (existing && existing.card === card && existing.withHeader === withHeader && existing.subbarOn === cardChromeSubbarOn) continue;
      if (existing) {
        try { existing.observer.disconnect(); } catch {}
      }
      let observer = null;
      const observedId = card.id;
      try {
        observer = new MutationObserverCtor((mutations) => {
          // 임시 이름 (Lane PERFCHROME): 플래그 켜짐에서 이 모듈이 스스로 옮긴 요소의 빠짐 기록은 버린다(남은 기록이 없으면 아무것도 하지 않음).
          if (partialSyncEnabled && Array.isArray(mutations) && mutations.length > 0) {
            const rest = mutations.filter((r) => {
              if (!isSelfRelocationRemovalRecord(r, selfMovedNodes)) return true;
              for (const node of r.removedNodes) selfMovedNodes.delete(node);
              return false;
            });
            if (rest.length === 0) return;
            mutations = rest;
          }
          // 임시 이름 (Lane PERFCHROME): 플래그 켜짐에서 카드 자체의 class·시맨틱 단계만 바뀌었으면 전체 동기화 대신
          // 그 카드만 다시 재도록 표시하고(그려짐 캐시도 버림) 카메라 동기화만 예약한다. 다음 카메라 프레임은 빠른 경로를 그대로 탄다.
          if (partialSyncEnabled && isCardClassOrSemanticOnlyMutation(mutations, card)) {
            lightDirtyIds.add(observedId);
            paintedCache.delete(card);
            markCardOccDirty(card);
            scheduleCameraSync();
            return;
          }
          dirtyMetadataIds.add(observedId);
          if (occlusionCacheEnabled) {
            const isCardAttrMutation = !Array.isArray(mutations) || mutations.length === 0
              || mutations.some(m => !m || !m.target || m.target === card);
            if (isCardAttrMutation) markCardOccDirty(card);
            scheduleDirtyCardSync();
          } else {
            markCardOccDirty(card);
            scheduleSync();
          }
        });
        observer.observe(card, {
          attributes: true,
          ...(cardChromeSubbarOn ? { childList: true } : {}),
          attributeFilter: cardChromeSubbarOn
            ? ['style', 'class', 'hidden', 'data-egd-semantic-level', 'data-memo-anchor', 'data-egd-dirty']
            : ['style', 'class', 'hidden', 'data-egd-semantic-level', 'data-egd-dirty'],
        });
        const headerNode = withHeader
          ? card.querySelector?.('.egd-chat-card-header, .egd-desk-window-titlebar, .egd-card-header')
          : null;
        if (headerNode && headerNode !== card) {
          observer.observe(headerNode, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: ['hidden', 'title', 'aria-label', 'aria-pressed', 'aria-expanded', 'data-egd-dirty'],
          });
        }
        if (cardChromeSubbarOn && withHeader && detectCardKind(card) === 'chat') {
          const chatBody = card.querySelector?.('.egd-chat-card-body') || null;
          if (chatBody && chatBody !== card) {
            observer.observe(chatBody, { childList: true, subtree: true });
          }
        }
      } catch { /* ignore in mock DOMs */ }
      if (observer) cardObservers.set(id, { card, observer, withHeader, subbarOn: cardChromeSubbarOn });
    }
    for (const [id, rec] of cardObservers) {
      if (keepIds.has(id)) continue;
      try { rec.observer.disconnect(); } catch {}
      cardObservers.delete(id);
    }
  };

  const clearCardHudChromeInset = (entry) => {
    if (!entry || entry.cache?.hudChromeInset === undefined) return;
    delete entry.cache.hudChromeInset;
    const card = entry.card;
    if (!card) return;
    try { card.removeAttribute?.('data-egd-hud-chrome-inset'); } catch {}
    try { card.style?.removeProperty?.('--egd-hud-chrome-inset'); } catch {}
    try { cardObservers.get(card.id)?.observer?.takeRecords?.(); } catch {}
  };

  const syncCardHudChromeInset = (entry, card, insetPx) => {
    if (!entry || !card) return;
    if (activeDrag?.card === card) return;
    const next = insetPx || undefined;
    if (entry.cache.hudChromeInset === next) return;
    if (next) {
      entry.cache.hudChromeInset = next;
      try { card.setAttribute?.('data-egd-hud-chrome-inset', '1'); } catch {}
      try { card.style?.setProperty?.('--egd-hud-chrome-inset', next); } catch {}
      try { cardObservers.get(card.id)?.observer?.takeRecords?.(); } catch {}
    } else {
      clearCardHudChromeInset(entry);
    }
  };

  const clearAllEntries = () => {
    cancelCameraSettleSync(); // 임시 이름 (Lane R6CACHE)
    for (const entry of entries.values()) {
      clearCardHudChromeInset(entry);
      try { entry.item.remove(); } catch {}
    }
    entries.clear();
    dirtyMetadataIds.clear();
    pendingDirtyCardSync = false; // 임시 이름 (Lane PERFOCC)
    prevOccSnapshot = null; // 임시 이름 (Lane PERFOCC3)
    occTopologyDirty = true;
    occCacheEpoch += 1; // 임시 이름 (Lane PERFOCC)
    occDirtyCards.clear();
    vpRectCache = null;
    hudTopFloorCache = null;
    lastSyncedTransform = null;
    lastSyncedCameraKey = null;
    for (const rec of cardObservers.values()) {
      try { rec.observer.disconnect(); } catch {}
    }
    cardObservers.clear();
  };

  // 임시 이름 (Lane FOCUSTAB): 집중 보기·2분할에서 집중 대상이 아닌 카드 크롬 바의 Tab 정지점만 제외한다(inert/pointer-events 미사용, 포인터 유지).
  const collectRelocatedBarFocusables = (entry) => {
    const out = [];
    const seen = new Set();
    for (const rec of entry?.relocations || []) {
      if (!rec || rec.where !== 'bar' || !rec.node) continue;
      const root = rec.node;
      if (!seen.has(root)) { seen.add(root); out.push(root); }
      if (typeof root.querySelectorAll === 'function') {
        for (const btn of Array.from(root.querySelectorAll('button'))) {
          if (btn && !seen.has(btn)) { seen.add(btn); out.push(btn); }
        }
      }
    }
    if (entry?.subbarRelocation?.node && typeof entry.subbarRelocation.node.querySelectorAll === 'function') {
      for (const el of Array.from(entry.subbarRelocation.node.querySelectorAll('button, input'))) {
        if (el && !seen.has(el)) { seen.add(el); out.push(el); }
      }
    }
    if (entry?.minimizedRelocation?.node) {
      const tileNode = entry.minimizedRelocation.node;
      if (!seen.has(tileNode)) { seen.add(tileNode); out.push(tileNode); }
      if (typeof tileNode.querySelectorAll === 'function') {
        for (const el of Array.from(tileNode.querySelectorAll('button'))) {
          if (el && !seen.has(el)) { seen.add(el); out.push(el); }
        }
      }
    }
    return out;
  };

  const applyFocusTabExclusion = (entry, excluded, { clearAttr = false } = {}) => {
    if (!entry) return;
    const savedMap = entry.savedRelocatedTabIndex || (entry.savedRelocatedTabIndex = new Map());
    if (excluded) {
      if (entry.grip) {
        if (entry.grip.getAttribute?.('tabindex') !== '-1') {
          try { entry.grip.tabIndex = -1; } catch {}
          try { entry.grip.setAttribute?.('tabindex', '-1'); } catch {}
        }
      }
      for (const { btn } of entry.buttons.values()) {
        if (!btn) continue;
        if (btn.getAttribute?.('tabindex') !== '-1' || btn.tabIndex !== -1) {
          try { btn.tabIndex = -1; } catch {}
          try { btn.setAttribute?.('tabindex', '-1'); } catch {}
        }
      }
      if (entry.titleEditBtn && (entry.titleEditBtn.getAttribute?.('tabindex') !== '-1' || entry.titleEditBtn.tabIndex !== -1)) {
        try { entry.titleEditBtn.tabIndex = -1; } catch {}
        try { entry.titleEditBtn.setAttribute?.('tabindex', '-1'); } catch {}
      }
      for (const node of collectRelocatedBarFocusables(entry)) {
        if (!savedMap.has(node)) {
          const orig = typeof node.getAttribute === 'function' ? node.getAttribute('tabindex') : null;
          savedMap.set(node, orig === undefined ? null : orig);
        }
        if (node.getAttribute?.('tabindex') !== '-1' || node.tabIndex !== -1) {
          try { node.tabIndex = -1; } catch {}
          try { node.setAttribute?.('tabindex', '-1'); } catch {}
        }
      }
      if (entry.cache.focusExcluded !== '1') {
        entry.cache.focusExcluded = '1';
        if (entry.item.dataset) entry.item.dataset.chromeFocusExcluded = '1';
        entry.item.setAttribute?.(CARD_CHROME_FOCUS_EXCLUDED_ATTR, '1');
      }
      return;
    }

    const wasExcluded = entry.cache.focusExcluded === '1' || savedMap.size > 0;
    if (wasExcluded) {
      if (entry.grip) {
        try { entry.grip.tabIndex = 0; } catch {}
        try { entry.grip.setAttribute?.('tabindex', '0'); } catch {}
      }
      restoreSavedRelocatedTabIndex(entry);
      const visibleBtns = [];
      if (entry.titleEditBtn && !entry.titleEditBtn.hidden) visibleBtns.push(entry.titleEditBtn);
      for (const { btn } of entry.buttons.values()) {
        if (btn && !btn.hidden) visibleBtns.push(btn);
      }
      // R7FIX(R7-M2): 옮긴 보드 메뉴는 roving 묶음의 첫 정지점이다(N4FIX2). 그것이 이미 0 으로 돌아왔으면 창 단추에 0 을 또 주지 않는다.
      const hasTabZero = visibleBtns.some(btn => btn.tabIndex === 0 || btn.getAttribute?.('tabindex') === '0')
        || collectRelocatedBarFocusables(entry).some(node => node && !node.hidden && (node.tabIndex === 0 || node.getAttribute?.('tabindex') === '0'));
      if (visibleBtns.length > 0 && !hasTabZero) {
        visibleBtns.forEach((btn, idx) => {
          const nextIdx = idx === 0 ? 0 : -1;
          try { btn.tabIndex = nextIdx; } catch {}
          try { btn.setAttribute?.('tabindex', String(nextIdx)); } catch {}
        });
      }
    }
    if (clearAttr) {
      if (entry.cache.focusExcluded !== undefined) {
        delete entry.cache.focusExcluded;
        try { if (entry.item.dataset && 'chromeFocusExcluded' in entry.item.dataset) delete entry.item.dataset.chromeFocusExcluded; } catch {}
        try { entry.item.removeAttribute?.(CARD_CHROME_FOCUS_EXCLUDED_ATTR); } catch {}
      }
    } else if (entry.cache.focusExcluded !== '0') {
      entry.cache.focusExcluded = '0';
      if (entry.item.dataset) entry.item.dataset.chromeFocusExcluded = '0';
      entry.item.setAttribute?.(CARD_CHROME_FOCUS_EXCLUDED_ATTR, '0');
    }
  };

  const clearFocusTabPolicyAttrs = () => {
    for (const entry of entries.values()) {
      applyFocusTabExclusion(entry, false, { clearAttr: true });
      if (entry.cache.offscreen !== undefined) {
        delete entry.cache.offscreen;
        try { if (entry.item.dataset && 'chromeOffscreen' in entry.item.dataset) delete entry.item.dataset.chromeOffscreen; } catch {}
        try { entry.item.removeAttribute?.(CARD_CHROME_OFFSCREEN_ATTR); } catch {}
      }
    }
  };

  const flushSync = (forceFull = false, { fastCamera = false } = {}) => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try { win.cancelAnimationFrame(rafId); } catch {}
    }
    rafId = 0;
    const cameraOnly = !forceFull && !pendingFullSync
      && (pendingCameraSync || fastCamera || (occlusionCacheEnabled && pendingDirtyCardSync))
      && typeof MutationObserverCtor === 'function';
    pendingFullSync = false;
    pendingCameraSync = false;
    pendingDirtyCardSync = false;
    if (destroyed) {
      cancelCameraSettleSync(); // 임시 이름 (Lane R6CACHE)
      return;
    }
    if (!enabled) {
      cancelCameraSettleSync(); // 임시 이름 (Lane R6CACHE)
      if (entries.size > 0) clearAllEntries();
      if (!host.hidden) host.hidden = true;
      return;
    }
    if (host.hidden) host.hidden = false;

    const camera = readCamera();
    const layerTransformStr = String(layer.style?.transform || '');
    const parsedTransform = parseLayerCameraTransform(layerTransformStr);
    const transformMatchesCamera = Boolean(
      parsedTransform
      && Math.abs(parsedTransform.panX - camera.pan.x) < 0.01
      && Math.abs(parsedTransform.panY - camera.pan.y) < 0.01
      && Math.abs(parsedTransform.zoom - camera.zoom) < 0.0005,
    );
    // 임시 이름 (Lane R6M1FIX, R6 M1): 0.05 미만 극저배율(보드 전체 보기, 카드는 대부분 marker)도 월드 캐시와 빠른 경로를 쓴다.
    // 예전에는 이 배율에서 빠른 경로가 꺼져 apply() 안 syncCameraNow 가 매 프레임 전체 카드를 getBoundingClientRect 로 다시 재었다.
    // 저배율에서는 절대 허용치(0.0005)가 상대적으로 커지므로 transform 배율이 카메라 배율과 상대 0.1% 안에서 같을 때만 허용한다.
    // 확대 쪽 정밀도는 tryFastProjectedRect 의 2배 규칙(zoom0 < 0.25)이 다시 재서 맞춘다.
    const canCacheWorld = transformMatchesCamera && camera.zoom > 0
      && (camera.zoom >= 0.05 || Math.abs(parsedTransform.zoom - camera.zoom) <= camera.zoom * 0.001);
    const hadDirtyMetadata = dirtyMetadataIds.size > 0;
    const useFastCamera = Boolean(
      fastCamera
      && cameraOnly
      && (occlusionCacheEnabled || !hadDirtyMetadata)
      && canCacheWorld,
    );
    if (fastCamera && cameraOnly && canCacheWorld && hadDirtyMetadata) {
      if (occlusionCacheEnabled) occCacheStats.partialDirtyFastCameraFrames += 1;
      else occCacheStats.dirtyMetadataFastBypassFrames += 1;
    }

    const fullscreenState = state?.cardFullscreen || null;
    const fullscreenCardId = fullscreenState?.cardId || null;
    const focusMode = fullscreenState?.mode === 'focus';
    const directCards = collectDirectCards();
    const { candidates, eligibleCardIds } = collectCandidateCards(directCards);
    const needObserverSync = !cameraOnly
      || directCards.length > cardObservers.size
      || candidates.some(c => {
        const rec = cardObservers.get(c.id);
        return !rec || rec.card !== c || !rec.withHeader;
      })
      || directCards.some(c => c?.id && cardObservers.get(c.id)?.card !== c);
    if (needObserverSync) {
      syncCardObservers(candidates, directCards);
    }

    // Phase 1: READ geometry in one pass across chrome layer + P1F-d occlusion + coordinated overlays to avoid layout thrashing.
    // 임시 이름 (Lane SAMEFRAME): useFastCamera 경로에서는 캐시된 vpRect + 카드 월드 사각형과 (pan, zoom) 산술 투영으로 레이아웃 읽기 0을 유지한다.
    const curWinW = win?.innerWidth || 1280;
    const curWinH = win?.innerHeight || 720;
    let vpRect;
    if (useFastCamera && vpRectCache && vpRectCache.winW === curWinW && vpRectCache.winH === curWinH) {
      vpRect = vpRectCache;
    } else {
      const rawVp = typeof viewport.getBoundingClientRect === 'function'
        ? (viewport.getBoundingClientRect() || { left: 0, top: 0, width: curWinW, height: curWinH })
        : { left: 0, top: 0, width: curWinW, height: curWinH };
      vpRect = {
        left: parseNum(rawVp.left, 0),
        top: parseNum(rawVp.top, 0),
        width: rawVp.width > 0 ? rawVp.width : curWinW,
        height: rawVp.height > 0 ? rawVp.height : curWinH,
        winW: curWinW,
        winH: curWinH,
      };
      vpRectCache = vpRect;
    }
    const viewportWidth = vpRect.width > 0 ? vpRect.width : curWinW;
    const viewportHeight = vpRect.height > 0 ? vpRect.height : curWinH;

    // 임시 이름 (Lane PERFCHROME): 크롬 바 끌기 동안(플래그 켜짐) 같은 카메라·뷰포트·서명에서 이미 실측한 카드 사각형을 그대로 다시 쓴다.
    // 끄는 카드, 머리·속성이 바뀐 카드, 서명(인라인 위치·크기·class·시맨틱 단계)이 바뀐(같이 움직인) 카드만 다시 잰다. 끌기가 끝나면 표를 버리고 전체 실측으로 돌아간다.
    if ((activeDrag && activeDrag.card?.isConnected === false) || (activeResize && activeResize.card?.isConnected === false)) {
      suppressPointerOpSchedule = true;
      try { endActivePointerOp(false); } finally { suppressPointerOpSchedule = false; }
    }
    let dragSession = null;
    if (partialSyncEnabled && activeDrag?.card) {
      if (!dragRectSession || dragRectSession.drag !== activeDrag) dragRectSession = { drag: activeDrag, rects: new Map() };
      dragSession = dragRectSession;
    } else if (dragRectSession) {
      dragRectSession = null;
    }
    const dragMovingCard = dragSession ? activeDrag.card : null;
    const dragCamKey = dragSession ? `${camera.pan.x}|${camera.pan.y}|${camera.zoom}|${layerTransformStr}` : '';
    const dragVpKey = dragSession ? `${vpRect.left}|${vpRect.top}|${viewportWidth}|${viewportHeight}` : '';
    const tryDragReuseRect = (card) => {
      if (!dragSession || forceFull || !card || card === dragMovingCard) return null;
      if (card.id && (dirtyMetadataIds.has(card.id) || lightDirtyIds.has(card.id))) return null;
      // 임시 이름 (Lane M6 / PERFCHROME): 기하 CSS 전환·애니메이션 중이거나 내용에 따라 크기가 변하는(auto) 카드는 낡은 사각형을 재사용하지 않는다.
      if (!hasExplicitCardPxSize(card) || isCardMotionTracked(card)) return null;
      const rec = dragSession.rects.get(card);
      if (!rec || rec.camKey !== dragCamKey || rec.vpKey !== dragVpKey || rec.sig !== cardGeometrySignature(card)) return null;
      return { left: rec.left, top: rec.top, width: rec.width, height: rec.height, right: rec.left + rec.width, bottom: rec.top + rec.height };
    };
    const noteDragRect = (card, screenRect) => {
      if (!dragSession || !card || !screenRect) return;
      // 임시 이름 (Lane M6 / PERFCHROME): 이미 getBoundingClientRect 직후(레이아웃 최신)이므로 진행 중인 기하 애니메이션·auto 크기 카드는 캐시하지 않는다.
      if (!hasExplicitCardPxSize(card) || isCardMotionTracked(card) || hasRunningGeometricWebAnimation(card)) {
        dragSession.rects.delete(card);
        return;
      }
      dragSession.rects.set(card, {
        left: screenRect.left,
        top: screenRect.top,
        width: screenRect.width,
        height: screenRect.height,
        sig: cardGeometrySignature(card),
        camKey: dragCamKey,
        vpKey: dragVpKey,
      });
    };

    // 임시 이름 (Lane R6M1FIX, R6 M1): 시맨틱 축약(outline·marker) 카드도 월드 사각형을 캐시한다. 이 단계에서도 바깥 상자는 월드 상자 그대로라
    // (CSS: 감싼 상자와 z-index 는 그대로 두고 칠과 원래 자식만 숨김) 투영값이 실측과 같고, 단계가 바뀌면 서명(시맨틱 단계 포함)이 달라져 다시 잰다.
    // 예전에는 이 카드들을 캐시하지 않아 줌 아웃 화면의 카메라 프레임마다 apply() 안에서 getBoundingClientRect 강제 레이아웃이 생겼다.
    const saveWorldRect = (card, screenRect) => {
      if (!canCacheWorld || !screenRect || !(screenRect.width > 0) || !(screenRect.height > 0)) return;
      const z = camera.zoom;
      const invL = (screenRect.left - camera.pan.x) / z;
      const invT = (screenRect.top - camera.pan.y) / z;
      const invW = screenRect.width / z;
      const invH = screenRect.height / z;
      const sL = parseNum(card.style?.left, NaN);
      const sT = parseNum(card.style?.top, NaN);
      const sW = parseNum(card.style?.width, NaN);
      const sH = parseNum(card.style?.height, NaN);
      const sMaxH = parseNum(card.style?.maxHeight, NaN);
      const effH = Number.isFinite(sMaxH) && Number.isFinite(sH)
        ? Math.min(sH, sMaxH)
        : (Number.isFinite(sMaxH) ? sMaxH : sH);
      worldRectCache.set(card, {
        left: snapWorldCoord(invL, sL, z),
        top: snapWorldCoord(invT, sT, z),
        width: snapWorldCoord(invW, sW, z),
        height: snapWorldCoord(invH, effH, z),
        sig: cardGeometrySignature(card),
        zoom0: z,
      });
    };

    const tryFastProjectedRect = (card) => {
      if (!useFastCamera) return null;
      if (occlusionCacheEnabled && card?.id && dirtyMetadataIds.has(card.id)) return null;
      if (lightDirtyIds.size > 0 && card?.id && lightDirtyIds.has(card.id)) return null; // 임시 이름 (Lane PERFCHROME): class·시맨틱 단계가 바뀐 카드는 실측
      if (partialSyncEnabled && isCardMotionTracked(card)) return null; // 임시 이름 (Lane M6 / PERFCHROME): 기하 전환·애니메이션 중에는 낡은 월드 사각형 투영을 건너뛴다
      const cached = worldRectCache.get(card);
      if (!cached) return null;
      if (cached.zoom0 < 0.25 && camera.zoom > cached.zoom0 * 2) return null;
      if (cached.sig !== cardGeometrySignature(card)) return null;
      return projectWorldRectToScreen(cached, camera);
    };

    const measured = [];
    const screenRects = new Map();
    const measuredRealRect = new WeakSet();
    const chromeBarCards = new WeakSet();
    const chromeBarHeights = (lowZoomGripHybrid || cardChromeSubbarOn) ? new Map() : null; // 임시 이름 (Lane N3OPT-D + P1FE + P7CHROME-A): 카드별 실효 바 높이 공유(꺼짐 시 null)
    const chromeBarMinWidths = lowZoomGripHybrid ? new Map() : null; // 임시 이름 (Lane GRIP50, R4-L8): 카드별 실효 바 최소 폭 공유(꺼짐 시 null)
    // Opt-in HUD topbar clamp only (default off so panning cards keep their Layer 2 titlebar attached and glide cleanly behind #egd-desk-rail).
    let hudTopFloor = 0;
    if (!topClampEnabled && hudTopClampEnabled) {
      const railEl = doc.getElementById?.('egd-desk-rail') || null;
      if (railEl && !railEl.hidden && !railEl.classList?.contains?.('egd-hud-hidden') && typeof railEl.getBoundingClientRect === 'function') {
        const railKey = `${vpRect.top}|${viewportWidth}|${viewportHeight}`;
        if (useFastCamera && hudTopFloorCache && hudTopFloorCache.node === railEl && hudTopFloorCache.key === railKey) {
          hudTopFloor = hudTopFloorCache.floor;
        } else {
          try {
            const rr = railEl.getBoundingClientRect();
            if (rr && rr.width > 0 && rr.height > 0) {
              hudTopFloor = Math.max(0, Math.ceil(rr.bottom - vpRect.top));
            }
          } catch {}
          hudTopFloorCache = { node: railEl, key: railKey, floor: hudTopFloor };
        }
      } else {
        hudTopFloorCache = null;
      }
    } else {
      hudTopFloorCache = null;
    }
    const chromeBarClampedBounds = (topClampEnabled || hudTopFloor > 0) ? new Map() : null; // 임시 이름 (Lane TOPCLAMP + Wave 6 HUD clearance): 상단 고정된 크롬 바 화면 y 범위 공유(꺼짐 시 null)
    for (const card of candidates) {
      const hasNativeGbcr = typeof card.getBoundingClientRect === 'function';
      let screenRect = tryFastProjectedRect(card);
      if (!screenRect && hasNativeGbcr) screenRect = tryDragReuseRect(card); // 임시 이름 (Lane PERFCHROME)
      if (screenRect) {
        measuredRealRect.add(card);
      } else {
        if (hasNativeGbcr) {
          screenRect = readOccluderScreenRect(card, vpRect, camera);
          if (screenRect) {
            measuredRealRect.add(card);
            saveWorldRect(card, screenRect);
            noteDragRect(card, screenRect); // 임시 이름 (Lane PERFCHROME)
          }
        }
        if (!screenRect) {
          screenRect = computeCardScreenRect(card, vpRect, camera);
        }
      }
      if (!screenRect) continue;
      screenRects.set(card.id, screenRect);
      const isCollapsed = Boolean(card.classList?.contains?.('egd-card-collapsed'));
      const isFullscreen = Boolean(
        card.classList?.contains?.('egd-card-fullscreen')
        || card.classList?.contains?.('egd-card-focus-split-secondary')
        || (fullscreenCardId && card.id === fullscreenCardId)
        || (fullscreenState?.split?.cardId && card.id === fullscreenState.split.cardId),
      );
      const active = Boolean(card.classList?.contains?.('egd-entity-active') || state?.activeEntityId === card.id);
      const selected = Boolean(card.classList?.contains?.('egd-entity-selected'));
      const interactive = active || selected || hoveredCardId === card.id || focusedCardId === card.id || activeDrag?.card === card || activeResize?.card === card;
      let minimizedTileState = null;
      if (cardChromeSubbarOn && isCollapsed) {
        minimizedTileState = resolveCardChromeMinimizedTileState({
          enabled: true,
          collapsed: true,
          fullscreen: isFullscreen,
          zoom: camera?.zoom,
          interactive,
        });
      }
      if (!minimizedTileState?.active) {
        chromeBarCards.add(card);
      }
      const hybrid = (!minimizedTileState?.active && lowZoomGripHybrid)
        ? resolveLowZoomHybridMode({
          enabled: true,
          fullscreen: isFullscreen,
          zoom: camera?.zoom,
          interactive,
          threshold: lowZoomGripHybridThreshold,
        })
        : null;
      const edgeContextBarOn = doc?.documentElement?.getAttribute?.('data-egd-edge-context-bar') === '1';
      const effectiveBarHeight = (minimizedTileState?.active || edgeContextBarOn) ? 0 : (hybrid ? hybrid.barHeight : CARD_CHROME_BAR_HEIGHT_PX);
      const effectiveBarMinWidth = (minimizedTileState?.active || edgeContextBarOn) ? 0 : resolveChromeBarMinWidth({ hybridMode: hybrid ? hybrid.mode : null, barHeight: effectiveBarHeight });
      let subbarState = null;
      let subbarCardKind = '';
      if (cardChromeSubbarOn && !minimizedTileState?.active) {
        const cardKind = detectCardKind(card);
        if (cardKind === 'browser' || cardKind === 'memo' || cardKind === 'ontology' || cardKind === 'chat') {
          subbarCardKind = cardKind;
          const existingEntry = entries.get(card.id);
          const existingRec = existingEntry?.subbarRelocation || null;
          const existingValid = Boolean(existingRec?.node && (!existingRec.parent || existingRec.parent.isConnected !== false));
          const hasSubbarNode = Boolean(existingValid || findCardSubbarElement(card, cardKind));
          if (hasSubbarNode) {
            subbarState = resolveCardChromeSubbarState({
              enabled: true,
              kind: cardKind,
              fullscreen: isFullscreen,
              zoom: camera?.zoom,
              interactive,
            });
          }
        }
      }
      const effectiveSubbarHeight = subbarState ? subbarState.height : 0;
      const effectiveSubbarMinWidth = subbarState?.visible ? resolveCardChromeSubbarMinWidth(subbarCardKind) : 0;
      if (chromeBarHeights && !minimizedTileState?.active) chromeBarHeights.set(card.id, effectiveBarHeight + effectiveSubbarHeight);
      if (chromeBarMinWidths && !minimizedTileState?.active) chromeBarMinWidths.set(card.id, effectiveBarMinWidth);
      const isSemanticProxy = lowZoomGripHybrid && isCardSemanticChromeHidden(card);
      const resizable = !minimizedTileState?.active && cardHasResizableHits(card) && !(lowZoomGripHybrid && (isSemanticProxy || hybrid?.mode === 'rail'));
      const layout = computeChromeLayoutState(screenRect, {
        viewportWidth,
        viewportHeight,
        fullscreen: isFullscreen,
        focusMode,
        resizable,
        barHeight: effectiveBarHeight + effectiveSubbarHeight,
        topClamp: minimizedTileState?.active ? false : topClampEnabled,
      });
      const totalBarH = effectiveBarHeight + effectiveSubbarHeight;
      const hudBarTopOffset = (
        !topClampEnabled
        && hudTopFloor > 0
        && !minimizedTileState?.active
        && !focusMode
        && !isFullscreen
        && layout.visible
        && effectiveBarHeight > 0
        && (screenRect.top - totalBarH) < hudTopFloor
        && screenRect.bottom >= (hudTopFloor + totalBarH)
      ) ? (hudTopFloor - screenRect.top) : null;
      const hudChromeInsetPx = (() => {
        if (hudBarTopOffset === null) return null;
        const overlapScreen = Math.min(totalBarH, Math.max(0, (hudTopFloor + totalBarH) - screenRect.top));
        if (!(overlapScreen > 0.5)) return null;
        const safeZoom = Number.isFinite(camera?.zoom) && camera.zoom > 0 ? camera.zoom : 1;
        return `${Math.round((overlapScreen / safeZoom) * 10) / 10}px`;
      })();
      const barTopOffset = (!minimizedTileState?.active && topClampEnabled && layout.topClamped)
        ? layout.barTopOffset
        : hudBarTopOffset;
      const baseBarHeight = effectiveBarHeight;
      const occBarHeight = (barTopOffset !== null && topClampEnabled) ? baseBarHeight : totalBarH;
      const occBarMinWidth = Math.max(effectiveBarMinWidth, effectiveSubbarMinWidth);
      if (chromeBarClampedBounds && layout.visible && barTopOffset !== null) {
        const clampedTop = screenRect.top + barTopOffset;
        chromeBarClampedBounds.set(card.id, { top: clampedTop, bottom: clampedTop + occBarHeight });
      }
      const zVal = parseInt(card.style?.zIndex, 10);
      const zIndex = Number.isFinite(zVal) ? zVal : 1;
      measured.push({
        card,
        screenRect,
        layout,
        zIndex,
        isFullscreen,
        resizable,
        active,
        selected,
        hybridMode: hybrid ? hybrid.mode : null,
        baseBarHeight,
        effectiveBarHeight: occBarHeight,
        effectiveBarMinWidth: occBarMinWidth,
        barTopOffset,
        hudBarTopOffset,
        hudChromeInsetPx,
        subbarState,
        minimizedTileState,
        occlusion: null,
      });
    }

    // 임시 이름 (Lane P1F-d, R2-H1 + Lane PERF + Lane P1FE + Lane PERFOCC3): Phase 1 에서 이미 읽은 화면 사각형을 재사용해 가림 사각형과 clip-path 를 계산(중복 getBoundingClientRect 제거).
    // 가림 목록(occluders, syncPartner 공유용)은 DOM 순서 그대로 두고, 크롬 가림 계산만 선별·정렬 사본·변화 없는 카드 결과 재사용으로 줄인다(결과는 최적화 전과 같음).
    const occluders = [];
    const stackByCard = new Map();
    const directCount = directCards.length;
    const directZs = new Array(directCount); // 임시 이름 (Lane PERFOCC3): 순서별 쌓임 값(숨김은 0)
    const directHidden = new Array(directCount); // 임시 이름 (Lane PERFOCC3): 순서별 숨김 여부
    const directPainted = new Array(directCount); // 임시 이름 (Lane PERFOCC3): 순서별 그려짐(가림 참여) 여부
    const directRectVals = new Float64Array(directCount * 4); // 임시 이름 (Lane PERFOCC3): 순서별 가림용 사각형 값 사본(left, top, width, height)
    const directHasRect = new Uint8Array(directCount); // 임시 이름 (Lane PERFOCC3): 순서별 가림용 사각형 유무
    const directWorldRects = occlusionCacheEnabled ? new Array(directCount) : null; // 임시 이름 (Lane PERFOCC): 순서별 월드 사각형 캐시 참조
    for (let order = 0; order < directCount; order += 1) {
      const card = directCards[order];
      if (!card || card.hidden) {
        directHidden[order] = true;
        directZs[order] = 0;
        directPainted[order] = false;
        continue;
      }
      directHidden[order] = false;
      const z = readCardStackZ(card, win);
      directZs[order] = z;
      const rec = { card, screenRect: null, z, order };
      stackByCard.set(card, rec);
      const hasNativeGbcr = typeof card.getBoundingClientRect === 'function';
      let screenRect = null;
      if (hasNativeGbcr && measuredRealRect.has(card)) {
        screenRect = screenRects.get(card.id);
      } else if (!hasNativeGbcr && card.id && screenRects.has(card.id)) {
        screenRect = screenRects.get(card.id);
      } else {
        screenRect = tryFastProjectedRect(card);
        if (!screenRect && hasNativeGbcr) screenRect = tryDragReuseRect(card); // 임시 이름 (Lane PERFCHROME)
        if (!screenRect) {
          screenRect = readOccluderScreenRect(card, vpRect, camera);
          if (screenRect && hasNativeGbcr) {
            saveWorldRect(card, screenRect);
            noteDragRect(card, screenRect); // 임시 이름 (Lane PERFCHROME)
          }
        }
        if (screenRect && card.id && !screenRects.has(card.id)) {
          screenRects.set(card.id, screenRect);
        }
      }
      if (!screenRect) {
        directPainted[order] = false;
        continue;
      }
      directHasRect[order] = 1;
      directRectVals[order * 4] = screenRect.left;
      directRectVals[order * 4 + 1] = screenRect.top;
      directRectVals[order * 4 + 2] = screenRect.width;
      directRectVals[order * 4 + 3] = screenRect.height;
      if (directWorldRects) directWorldRects[order] = canCacheWorld ? (worldRectCache.get(card) || null) : null;
      let painted;
      // 임시 이름 (Lane PERFCHROME): 끌기 중(플래그 켜짐)에는 끄는 카드가 아니고 속성이 그대로인 카드의 그려짐 캐시도 다시 쓴다.
      if ((cameraOnly || (dragSession && card !== dragMovingCard)) && card.id && paintedCache.has(card) && !dirtyMetadataIds.has(card.id) && cardObservers.has(card.id)) {
        painted = paintedCache.get(card);
      } else {
        painted = isCardOccluderPainted(card, win);
        paintedCache.set(card, painted);
      }
      directPainted[order] = Boolean(painted);
      if (!painted) continue;
      rec.screenRect = screenRect;
      occluders.push(rec);
    }

    // Phase 1 occlusion compute (Lane PERFOCC): 임시 이름 (Lane PERFOCC3) 결과는 최적화 전과 비트 단위로 같다.
    // (1) 직전 프레임과 입력(직계 카드 순서·쌓임·숨김·그려짐·사각형)이 같으면 영향받지 않는 카드의 결과 재사용,
    // (2) 재계산 대상보다 아래이거나 대상 영역 합집합 밖인 가림 카드는 미리 제외, (3) 정렬 사본을 위에서부터 훑다 대상 아래에서 멈춤.
    const occOutset = CARD_CHROME_OCCLUSION_OUTSET_PX;
    // 임시 이름 (Lane M5): 2분할 집중 보기(FOCUS_SPLIT_DIVIDER_PX=8px) 두 칸은 크기 조절 손잡이 없이 나란히 놓이므로
    // 바깥 여유를 초점 테두리(4px)까지만 잡아 8px 구분선 너머 이웃 칸이 가림 구멍을 만들지 않게 한다(일반 데스크는 기존 16px 불변).
    const splitSecondaryCardId = (fullscreenState?.mode === 'focus' && fullscreenCardId && fullscreenState?.split?.cardId)
      ? fullscreenState.split.cardId
      : null;
    const splitOccKey = splitSecondaryCardId ? `${fullscreenCardId}|${splitSecondaryCardId}` : '';
    const occOutsetForMeasured = (m) => (
      splitSecondaryCardId && (m.card.id === fullscreenCardId || m.card.id === splitSecondaryCardId)
        ? Math.min(occOutset, 4)
        : occOutset
    );
    const emptyOcc = { clipPath: '', occluded: false };
    const visibleLayerMeasured = [];
    for (let i = 0; i < measured.length; i += 1) {
      const m = measured[i];
      if (!m.layout.visible) continue;
      if (!stackByCard.has(m.card) || m.minimizedTileState?.active) {
        m.occlusion = emptyOcc;
        continue;
      }
      visibleLayerMeasured.push(m);
    }

    const camPanX = parseNum(camera?.pan?.x, 0);
    const camPanY = parseNum(camera?.pan?.y, 0);
    const vpLeftNum = parseNum(vpRect?.left, 0);
    const vpTopNum = parseNum(vpRect?.top, 0);
    const currentBoardKey = occlusionCacheEnabled
      ? `${state?.boards?.activeProjectionId || ''}|${state?.boardSelectionRevision || 0}|${state?.activeBoardId || state?.boardId || ''}`
      : '';
    const currentFullscreenKey = occlusionCacheEnabled
      ? `${fullscreenCardId || ''}|${fullscreenState?.mode || ''}|${fullscreenState?.split ? '1' : '0'}|${fullscreenState?.split?.cardId || fullscreenState?.secondaryCardId || ''}`
      : '';
    const currentLookOn = occlusionCacheEnabled ? lookOn() : true;
    // 임시 이름 (Lane R10L3 (가)): resize 없이 장치 픽셀 비율만 바뀌면(같은 CSS 크기의 1x/2x 모니터 이동) 가림 캐시를 버린다. 꺼짐 경로는 읽지 않는다.
    const currentDpr = occlusionCacheEnabled ? (win?.devicePixelRatio || 1) : 1;
    const prevOcc = prevOccSnapshot;
    const sameTopologyBase = Boolean(
      !occTopologyDirty
      && prevOcc
      && prevOcc.zoom === camera.zoom
      && prevOcc.vpLeft === vpLeftNum
      && prevOcc.vpTop === vpTopNum
      && prevOcc.directCards.length === directCount
      && (!occlusionCacheEnabled || (
        prevOcc.vpW === viewportWidth
        && prevOcc.vpH === viewportHeight
        && prevOcc.boardKey === currentBoardKey
        && prevOcc.fullscreenKey === currentFullscreenKey
        && prevOcc.lookOn === currentLookOn
        && prevOcc.dpr === currentDpr // 임시 이름 (Lane R10L3 (가))
      )),
    );
    const sameSplitOcc = Boolean(prevOcc && prevOcc.splitOccKey === splitOccKey);
    let sameDirectOrder = sameTopologyBase && sameSplitOcc;
    let sameStackHiddenPainted = sameTopologyBase && sameSplitOcc;
    if (sameTopologyBase && sameSplitOcc) {
      for (let order = 0; order < directCount; order += 1) {
        if (prevOcc.directCards[order] !== directCards[order]) {
          sameDirectOrder = false;
          sameStackHiddenPainted = false;
          break;
        }
        if (sameStackHiddenPainted && (
          prevOcc.directHidden[order] !== directHidden[order]
          || prevOcc.directZs[order] !== directZs[order]
          || prevOcc.directPainted[order] !== directPainted[order]
        )) {
          sameStackHiddenPainted = false;
        }
      }
    }

    // 재사용 방식: 0 없음, 1 순수 팬(모든 사각형이 같은 양만큼 평행 이동), 2 카메라 정지 + 4장 이하 변화.
    let occReuseMode = 0; // 임시 이름 (Lane PERFOCC3)
    let panDx = 0;
    let panDy = 0;
    if (occlusionCacheEnabled) {
      // 임시 이름 (Lane OCCDIM): 허용 오차(1e-3) 순수 팬 재사용은 투영 사각형으로 재는 빠른 카메라 프레임(useFastCamera)에서만 쓴다.
      // 실측 프레임(정지 후 1회 재측정·syncNow·비-fast 동기화)은 꺼짐 경로처럼 정확 비교(방식 2) 또는 재계산으로 판정해, 투영 오차가 남은 구멍을 넘겨받지 않는다.
      if (useFastCamera && sameStackHiddenPainted && occDirtyCards.size === 0) {
        let panOk = true;
        let panFound = false;
        const pv = prevOcc.rectVals;
        const ph = prevOcc.hasRect;
        const prevWorldRects = prevOcc.worldRects;
        const camDx = camPanX - prevOcc.panX;
        const camDy = camPanY - prevOcc.panY;
        for (let order = 0; order < directCount; order += 1) {
          if (directHidden[order]) continue;
          if (ph[order] !== directHasRect[order]) { panOk = false; break; }
          if (!directHasRect[order]) continue;
          const k = order * 4;
          const pl = pv[k]; const pt = pv[k + 1]; const pw = pv[k + 2]; const phh = pv[k + 3];
          const cl = directRectVals[k]; const ct = directRectVals[k + 1]; const cw = directRectVals[k + 2]; const chh = directRectVals[k + 3];
          const sameWorld = Boolean(
            canCacheWorld
            && prevWorldRects
            && directWorldRects
            && prevWorldRects[order]
            && directWorldRects[order] === prevWorldRects[order],
          );
          if (sameWorld) {
            if (!panFound) {
              panDx = camDx;
              panDy = camDy;
              panFound = true;
            } else if (Math.abs(camDx - panDx) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS || Math.abs(camDy - panDy) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS) {
              panOk = false;
              break;
            }
            continue;
          }
          if (Math.abs(pw - cw) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS || Math.abs(phh - chh) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS) {
            panOk = false;
            break;
          }
          const dx = cl - pl;
          const dy = ct - pt;
          if (!panFound) {
            panDx = dx;
            panDy = dy;
            panFound = true;
          } else if (Math.abs(dx - panDx) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS || Math.abs(dy - panDy) > CARD_CHROME_OCCLUSION_PURE_PAN_EPS) {
            panOk = false;
            break;
          }
        }
        if (panOk && (panFound || directCount === 0)) occReuseMode = 1;
      }
    } else if (sameStackHiddenPainted && occDirtyCards.size === 0
      && (prevOcc.panX !== camPanX || prevOcc.panY !== camPanY)) {
      let panOk = true;
      let panFound = false;
      const pv = prevOcc.rectVals;
      const ph = prevOcc.hasRect;
      for (let order = 0; order < directCount; order += 1) {
        if (directHidden[order]) continue;
        if (ph[order] !== directHasRect[order]) { panOk = false; break; }
        if (!directHasRect[order]) continue;
        const k = order * 4;
        const pl = pv[k]; const pt = pv[k + 1]; const pw = pv[k + 2]; const phh = pv[k + 3];
        const cl = directRectVals[k]; const ct = directRectVals[k + 1]; const cw = directRectVals[k + 2]; const chh = directRectVals[k + 3];
        if (pw !== cw || phh !== chh || !isOcclusionGridExactRect(pl, pt, pw, phh) || !isOcclusionGridExactRect(cl, ct, cw, chh)) {
          panOk = false;
          break;
        }
        const dx = cl - pl;
        const dy = ct - pt;
        if (!panFound) {
          panDx = dx;
          panDy = dy;
          panFound = true;
        } else if (dx !== panDx || dy !== panDy) {
          panOk = false;
          break;
        }
      }
      if (panOk && panFound) occReuseMode = 1;
    }

    let changedCards = null; // 임시 이름 (Lane PERFOCC3): 방식 2 에서 바뀐 직계 카드
    let chgMinL = Infinity;
    let chgMinT = Infinity;
    let chgMaxR = -Infinity;
    let chgMaxB = -Infinity;
    let maxChangedZ = -Infinity;
    let maxChangedOrder = -Infinity;
    if (occReuseMode === 0 && sameDirectOrder && prevOcc.panX === camPanX && prevOcc.panY === camPanY) {
      const changed = new Set();
      let tooMany = false;
      const pv = prevOcc.rectVals;
      const ph = prevOcc.hasRect;
      for (let order = 0; order < directCount; order += 1) {
        const card = directCards[order];
        const k = order * 4;
        const prevHas = ph[order] === 1;
        const curHas = directHasRect[order] === 1;
        const rectChanged = prevHas !== curHas || (curHas && (
          pv[k] !== directRectVals[k] || pv[k + 1] !== directRectVals[k + 1]
          || pv[k + 2] !== directRectVals[k + 2] || pv[k + 3] !== directRectVals[k + 3]
        ));
        const prevHid = prevOcc.directHidden[order];
        const curHid = directHidden[order];
        if (!rectChanged && prevHid === curHid && prevOcc.directZs[order] === directZs[order]
          && prevOcc.directPainted[order] === directPainted[order] && !occDirtyCards.has(card)) continue;
        changed.add(card);
        if (changed.size > 4) { tooMany = true; break; }
        if (prevHas) {
          const l = pv[k]; const t = pv[k + 1];
          const r = l + pv[k + 2]; const b = t + pv[k + 3];
          if (l < chgMinL) chgMinL = l;
          if (t < chgMinT) chgMinT = t;
          if (r > chgMaxR) chgMaxR = r;
          if (b > chgMaxB) chgMaxB = b;
        }
        if (curHas) {
          const l = directRectVals[k]; const t = directRectVals[k + 1];
          const r = l + directRectVals[k + 2]; const b = t + directRectVals[k + 3];
          if (l < chgMinL) chgMinL = l;
          if (t < chgMinT) chgMinT = t;
          if (r > chgMaxR) chgMaxR = r;
          if (b > chgMaxB) chgMaxB = b;
        }
        const hiZ = Math.max(prevHid ? -Infinity : prevOcc.directZs[order], curHid ? -Infinity : directZs[order]);
        if (hiZ > maxChangedZ || (hiZ === maxChangedZ && order > maxChangedOrder)) {
          maxChangedZ = hiZ;
          maxChangedOrder = order;
        }
      }
      if (!tooMany) {
        changedCards = changed;
        occReuseMode = 2;
      }
    }

    const nextOcclusionByCard = new Map(); // 임시 이름 (Lane PERFOCC3): card -> { occ, l, t, w, h, bh, bw } (그 프레임의 대상 사각형 값과 함께 보관)
    if (visibleLayerMeasured.length > 0) {
      let needCompute = visibleLayerMeasured;
      if (occReuseMode !== 0) {
        needCompute = [];
        for (let i = 0; i < visibleLayerMeasured.length; i += 1) {
          const m = visibleLayerMeasured[i];
          const cached = prevOcc.occlusionByCard.get(m.card);
          const r = m.screenRect;
          let reuse = false;
          if (cached) {
            if (occReuseMode === 1) {
              if (occlusionCacheEnabled) {
                const curWorld = canCacheWorld ? (worldRectCache.get(m.card) || null) : null;
                reuse = cached.bh === m.effectiveBarHeight
                  && cached.bw === m.effectiveBarMinWidth
                  && cached.bt === m.barTopOffset
                  && (
                    (cached.worldRect && curWorld && cached.worldRect === curWorld)
                    || (Math.abs(r.width - cached.w) <= CARD_CHROME_OCCLUSION_PURE_PAN_EPS
                      && Math.abs(r.height - cached.h) <= CARD_CHROME_OCCLUSION_PURE_PAN_EPS)
                  );
              } else {
                reuse = cached.bh === m.effectiveBarHeight && cached.bw === m.effectiveBarMinWidth && cached.bt === m.barTopOffset && r.width === cached.w && r.height === cached.h
                  && isOcclusionGridExactRect(r.left, r.top, r.width, r.height)
                  && isOcclusionGridExactRect(cached.l, cached.t, cached.w, cached.h)
                  && (r.left - cached.l) === panDx && (r.top - cached.t) === panDy;
              }
            } else if (!changedCards.has(m.card)
              && r.left === cached.l && r.top === cached.t && r.width === cached.w && r.height === cached.h
              && cached.bh === m.effectiveBarHeight && cached.bw === m.effectiveBarMinWidth && cached.bt === m.barTopOffset
              && !(occlusionCacheEnabled && !useFastCamera && cached.approx === true)) { // 임시 이름 (Lane OCCDIM): 켬 경로 실측 프레임은 빠른 프레임 결과(approx)를 다시 쓰지 않는다
              const st = stackByCard.get(m.card);
              if (st.z > maxChangedZ || (st.z === maxChangedZ && st.order > maxChangedOrder)) {
                reuse = true;
              } else {
                const mOutset = occOutsetForMeasured(m);
                const occBarH = Math.max(0, parseNum(m.effectiveBarHeight, CARD_CHROME_BAR_HEIGHT_PX)); // 임시 이름 (Lane PERFOCC3): N3OPT-D 바 높이와 같은 영역
                const occBarMinW = Number.isFinite(m.effectiveBarMinWidth) && m.effectiveBarMinWidth >= 0 ? m.effectiveBarMinWidth : occBarH;
                const regL = r.left - mOutset;
                const regT = m.barTopOffset !== null ? (r.top + m.barTopOffset) : (r.top - (occBarH + mOutset));
                const regR = r.left + (Math.max(r.width, occBarMinW) + mOutset);
                const regB = r.top + (Math.max(r.height, m.barTopOffset !== null ? (m.barTopOffset + occBarH) : r.height) + mOutset);
                reuse = chgMaxR <= regL || chgMinL >= regR || chgMaxB <= regT || chgMinT >= regB;
              }
            }
          }
          if (reuse) {
            m.occlusion = cached.occ;
            occCacheStats.layerReuseHits += 1;
            const curWorld = occlusionCacheEnabled && canCacheWorld ? (worldRectCache.get(m.card) || cached.worldRect || null) : null;
            nextOcclusionByCard.set(m.card, { occ: cached.occ, l: r.left, t: r.top, w: r.width, h: r.height, bh: m.effectiveBarHeight, bw: m.effectiveBarMinWidth, bt: m.barTopOffset, worldRect: curWorld, approx: occlusionCacheEnabled && (useFastCamera || cached.approx === true) }); // 임시 이름 (Lane OCCDIM): approx
          } else {
            needCompute.push(m);
          }
        }
      }

      if (needCompute.length > 0) {
        let minZ = Infinity;
        let minOrder = Infinity;
        let needMinL = Infinity;
        let needMinT = Infinity;
        let needMaxR = -Infinity;
        let needMaxB = -Infinity;
        for (let i = 0; i < needCompute.length; i += 1) {
          const m = needCompute[i];
          const mOutset = occOutsetForMeasured(m);
          const st = stackByCard.get(m.card);
          if (st.z < minZ || (st.z === minZ && st.order < minOrder)) {
            minZ = st.z;
            minOrder = st.order;
          }
          const r = m.screenRect;
          const occBarH = Math.max(0, parseNum(m.effectiveBarHeight, CARD_CHROME_BAR_HEIGHT_PX)); // 임시 이름 (Lane PERFOCC3)
          const occBarMinW = Number.isFinite(m.effectiveBarMinWidth) && m.effectiveBarMinWidth >= 0 ? m.effectiveBarMinWidth : occBarH;
          const regL = r.left - mOutset;
          const regT = m.barTopOffset !== null ? (r.top + m.barTopOffset) : (r.top - (occBarH + mOutset));
          const regR = r.left + (Math.max(r.width, occBarMinW) + mOutset);
          const regB = r.top + (Math.max(r.height, m.barTopOffset !== null ? (m.barTopOffset + occBarH) : r.height) + mOutset);
          if (regL < needMinL) needMinL = regL;
          if (regT < needMinT) needMinT = regT;
          if (regR > needMaxR) needMaxR = regR;
          if (regB > needMaxB) needMaxB = regB;
        }
        // 가장 낮은 재계산 대상보다 위에 있고 대상 영역 합집합과 겹치는 가림 카드만 정렬 사본으로 넘긴다(공유 occluders 순서는 그대로).
        const candOccluders = []; // 임시 이름 (Lane PERFOCC3)
        for (let i = 0; i < occluders.length; i += 1) {
          const o = occluders[i];
          if (o.z < minZ || (o.z === minZ && o.order <= minOrder)) continue;
          const r = o.screenRect;
          const oR = r.left + r.width;
          const oB = r.top + r.height;
          if (oR <= needMinL || r.left >= needMaxR || oB <= needMinT || r.top >= needMaxB) continue;
          candOccluders.push(o);
        }
        if (candOccluders.length > 1) candOccluders.sort((a, b) => (a.z - b.z) || (a.order - b.order));
        for (let i = 0; i < needCompute.length; i += 1) {
          const m = needCompute[i];
          const mOutset = occOutsetForMeasured(m);
          const st = stackByCard.get(m.card);
          let occ = emptyOcc;
          if (candOccluders.length > 0) {
            const readNow = typeof win?.performance?.now === 'function'
              ? () => win.performance.now()
              : (typeof globalThis.performance?.now === 'function' ? () => globalThis.performance.now() : null);
            const t0 = readNow ? readNow() : 0;
            occCacheStats.layerComputeCalls += 1;
            occ = computeChromeOcclusion({ card: m.card, screenRect: m.screenRect, z: st.z, order: st.order }, candOccluders, { sorted: true, outset: mOutset, barHeight: m.effectiveBarHeight, barMinWidth: m.effectiveBarMinWidth, barTopOffset: m.barTopOffset });
            if (readNow) occCacheStats.layerComputeMs += (readNow() - t0);
          }
          m.occlusion = occ;
          const r = m.screenRect;
          const curWorld = occlusionCacheEnabled && canCacheWorld ? (worldRectCache.get(m.card) || null) : null;
          nextOcclusionByCard.set(m.card, { occ, l: r.left, t: r.top, w: r.width, h: r.height, bh: m.effectiveBarHeight, bw: m.effectiveBarMinWidth, bt: m.barTopOffset, worldRect: curWorld, approx: occlusionCacheEnabled && useFastCamera }); // 임시 이름 (Lane OCCDIM): 빠른 프레임(투영 사각형) 계산 결과 표시
        }
      }
    }

    if (occlusionCacheEnabled && occReuseMode === 1 && prevOcc?.occlusionByCard) {
      for (const [cardRef, entry] of prevOcc.occlusionByCard) {
        if (!nextOcclusionByCard.has(cardRef)) {
          nextOcclusionByCard.set(cardRef, entry);
        }
      }
    }
    if (occReuseMode === 1) {
      occCacheStats.purePanFrames += 1;
    } else {
      occCacheStats.recomputeFrames += 1;
      occCacheEpoch += 1;
      occEpochPanX0 = camPanX;
      occEpochPanY0 = camPanY;
    }

    prevOccSnapshot = {
      zoom: camera.zoom,
      panX: camPanX,
      panY: camPanY,
      vpLeft: vpLeftNum,
      vpTop: vpTopNum,
      vpW: viewportWidth,
      vpH: viewportHeight,
      boardKey: currentBoardKey,
      fullscreenKey: currentFullscreenKey,
      splitOccKey,
      lookOn: currentLookOn,
      dpr: currentDpr, // 임시 이름 (Lane R10L3 (가))
      directCards,
      directZs,
      directHidden,
      directPainted,
      rectVals: directRectVals,
      hasRect: directHasRect,
      worldRects: directWorldRects,
      occlusionByCard: nextOcclusionByCard,
    };
    occTopologyDirty = false;
    occDirtyCards.clear();

    let partnerSnapshot = null;
    if (syncPartner && typeof syncPartner.readWithContext === 'function') {
      try {
        partnerSnapshot = syncPartner.readWithContext({
          vpRect: { left: vpRect.left, top: vpRect.top, width: viewportWidth, height: viewportHeight },
          camera,
          screenRects,
          directCards,
          cameraOnly,
          fastCamera: useFastCamera, // 임시 이름 (Lane SAMEFRAME)
          eligibleCardIds,
          // 임시 이름 (Lane P1FE + PERF + N3OPT-D + GRIP50): Phase 1 에서 수집한 가림 목록·계산 함수·크롬 바 대상 집합·실효 바 높이·바 최소 폭을 정적 import 없이 공유한다.
          occluders,
          stackByCard,
          chromeBarCards,
          chromeBarHeights,
          chromeBarMinWidths,
          chromeBarClampedBounds, // 임시 이름 (Lane TOPCLAMP): 상단 고정 바 화면 범위(꺼짐 시 null)
          computeChromeOcclusion,
          buildChromeOcclusionClipPath, // 임시 이름 (Lane PERFOCC): 오버레이 레일 순수 팬 평행이동용 clip-path 직렬화 공유
          collectChromeOccluders,
          occlusionOutset: CARD_CHROME_OCCLUSION_OUTSET_PX,
          occludedAttr: CARD_CHROME_OCCLUDED_ATTR,
          occCacheEpoch: occlusionCacheEnabled ? occCacheEpoch : null, // 임시 이름 (Lane PERFOCC)
          occPurePan: occlusionCacheEnabled ? (occReuseMode === 1) : false, // 임시 이름 (Lane PERFOCC)
          occEpochPanDx: occlusionCacheEnabled ? (camPanX - occEpochPanX0) : 0, // 임시 이름 (Lane PERFOCC)
          occEpochPanDy: occlusionCacheEnabled ? (camPanY - occEpochPanY0) : 0, // 임시 이름 (Lane PERFOCC)
        });
      } catch {
        partnerSnapshot = null;
      }
    }

    // Phase 2: WRITE chrome DOM in one pass (dirty-checked).
    // 임시 이름 (Lane PERFXLATE): 플래그 켜짐에서는 left/top 을 0px 로 고정하고 transform: translate3d(x, y, 0) 으로만 이동한다.
    // 임시 이름 (Lane XLATESNAP): 플래그 켜짐에서만 이 창의 devicePixelRatio 를 읽어 translate 값을 장치 픽셀 격자에 맞춘다(꺼짐에서는 읽지도 쓰지도 않는다).
    const translateSnapDpr = translatePositionEnabled ? readCardChromeDevicePixelRatio(win) : null;
    const focusedIds = focusTabPolicyEnabled ? resolveFocusedChromeCardIds(state) : null; // 임시 이름 (Lane FOCUSTAB)
    const nextSyncSeq = syncSeq + 1;
    const activeIds = new Set();
    for (const m of measured) {
      const { card, screenRect, layout, zIndex, isFullscreen, active, selected } = m;
      activeIds.add(card.id);
      let entry = entries.get(card.id);
      if (!entry || entry.card !== card || !entry.item.isConnected) {
        if (entry) { try { entry.item.remove(); } catch {} }
        entry = buildEntry(card, detectCardKind(card));
        entries.set(card.id, entry);
      }

      const focusExcluded = Boolean(focusedIds && !focusedIds.has(card.id));

      if (!focusTabPolicyEnabled) {
        if (partialSyncEnabled) setItemOffscreen(entry, !layout.visible); // 임시 이름 (Lane PERFCHROME)
        else if (entry.item.hidden !== !layout.visible) entry.item.hidden = !layout.visible;
        if (!layout.visible) {
          entry.lastSyncGeom = null;
          if (entry.dim) removeDimEntry(entry);
          continue;
        }
      } else {
        const shouldHide = !layout.visible && focusExcluded;
        if (partialSyncEnabled) setItemOffscreen(entry, shouldHide); // 임시 이름 (Lane PERFCHROME)
        else if (entry.item.hidden !== shouldHide) entry.item.hidden = shouldHide;
        if (shouldHide) {
          entry.lastSyncGeom = null;
          if (entry.dim) removeDimEntry(entry);
          applyFocusTabExclusion(entry, true);
          if (entry.cache.offscreen !== '1') {
            entry.cache.offscreen = '1';
            if (entry.item.dataset) entry.item.dataset.chromeOffscreen = '1';
            entry.item.setAttribute?.(CARD_CHROME_OFFSCREEN_ATTR, '1');
          }
          continue;
        }
        if (!layout.visible) {
          entry.lastSyncGeom = null;
          if (entry.dim) removeDimEntry(entry);
          // 임시 이름 (Lane FOCUSTAB): 데스크에서 화면 밖 카드 바는 숨기지 않고 화면 위쪽(음수 y, overflow:hidden 클립 영역)에 한 번만 주차해 Tab 순서를 유지한다.
          const parkWidth = '260px';
          const parkHeight = '32px';
          const zStr = String(zIndex);
          applyItemPosition(entry, 0, CARD_CHROME_OFFSCREEN_PARK_TOP_PX, translateSnapDpr);
          if (entry.cache.width !== parkWidth) { entry.cache.width = parkWidth; entry.item.style.width = parkWidth; }
          if (entry.cache.height !== parkHeight) { entry.cache.height = parkHeight; entry.item.style.height = parkHeight; }
          if (entry.cache.zIndex !== zStr) { entry.cache.zIndex = zStr; entry.item.style.zIndex = zStr; }
          if (entry.cache.clipPath !== '') { entry.cache.clipPath = ''; entry.item.style.clipPath = ''; }
          if (entry.cache.occluded !== '0') {
            entry.cache.occluded = '0';
            entry.item.setAttribute(CARD_CHROME_OCCLUDED_ATTR, '0');
          }
          if (entry.cache.barTop) {
            entry.cache.barTop = '';
            entry.bar.style.top = '';
          }
          if (entry.cache.barBottom) {
            entry.cache.barBottom = '';
            entry.bar.style.bottom = '';
          }
          if (entry.subbarSlot) {
            if (entry.cache.subbarTop) { entry.cache.subbarTop = ''; entry.subbarSlot.style.top = ''; }
            if (entry.cache.subbarBottom) { entry.cache.subbarBottom = ''; entry.subbarSlot.style.bottom = ''; }
          }
          if (entry.cache.topClamped !== undefined) {
            delete entry.cache.topClamped;
            entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
          }
          if (entry.cache.hudTopClamped !== undefined) {
            delete entry.cache.hudTopClamped;
            entry.item.removeAttribute?.('data-egd-hud-top-clamped');
          }
          clearCardHudChromeInset(entry);
          if (entry.cache.offscreen !== '1') {
            entry.cache.offscreen = '1';
            if (entry.item.dataset) entry.item.dataset.chromeOffscreen = '1';
            entry.item.setAttribute?.(CARD_CHROME_OFFSCREEN_ATTR, '1');
          }
          const activeAttr = active ? '1' : '0';
          const selectedAttr = selected ? '1' : '0';
          const narrowAttr = layout.narrow ? '1' : '0';
          const densityAttr = layout.density || (layout.narrow ? 'narrow' : 'full');
          const boardCompactAttr = screenRect.width < CARD_CHROME_BOARD_COMPACT_WIDTH_PX ? '1' : '0';
          const fullscreenAttr = isFullscreen ? '1' : '0';
          if (entry.cache.active !== activeAttr) { entry.cache.active = activeAttr; entry.item.dataset.active = activeAttr; entry.item.setAttribute('data-active', activeAttr); }
          if (entry.cache.selected !== selectedAttr) { entry.cache.selected = selectedAttr; entry.item.dataset.selected = selectedAttr; entry.item.setAttribute('data-selected', selectedAttr); }
          if (entry.cache.narrow !== narrowAttr) { entry.cache.narrow = narrowAttr; entry.item.dataset.narrow = narrowAttr; entry.item.setAttribute('data-narrow', narrowAttr); }
          if (entry.cache.density !== densityAttr) { entry.cache.density = densityAttr; entry.item.dataset.chromeDensity = densityAttr; entry.item.setAttribute('data-chrome-density', densityAttr); }
          if (entry.cache.boardCompact !== boardCompactAttr) { entry.cache.boardCompact = boardCompactAttr; entry.item.dataset.chromeBoardCompact = boardCompactAttr; entry.item.setAttribute('data-chrome-board-compact', boardCompactAttr); }
          if (entry.cache.fullscreen !== fullscreenAttr) { entry.cache.fullscreen = fullscreenAttr; entry.item.dataset.fullscreen = fullscreenAttr; entry.item.setAttribute('data-fullscreen', fullscreenAttr); }
          if (entry.cache.resizable !== '0') {
            entry.cache.resizable = '0';
            entry.item.dataset.resizable = '0';
            entry.item.setAttribute('data-resizable', '0');
            for (const hit of entry.resizeEls) hit.hidden = true;
          }
          if (!entry.metadataSynced || !(cameraOnly || dragSession) || dirtyMetadataIds.has(card.id) || lightDirtyIds.has(card.id) || !cardObservers.has(card.id)) { // 임시 이름 (Lane PERFCHROME): 끌기 중·class 변화 조건
            syncEntryMetadata(entry, card);
            entry.metadataSynced = true;
          }
          if (entry.cache.focusExcluded !== '0' || entry.savedRelocatedTabIndex?.size > 0) {
            applyFocusTabExclusion(entry, false);
          }
          continue;
        }
        if (entry.cache.offscreen !== '0') {
          entry.cache.offscreen = '0';
          if (entry.item.dataset) entry.item.dataset.chromeOffscreen = '0';
          entry.item.setAttribute?.(CARD_CHROME_OFFSCREEN_ATTR, '0');
        }
      }

      const roundedItemTop = Math.round(screenRect.top * 10) / 10;
      const leftNum = Math.round(screenRect.left * 10) / 10;
      const topNum = roundedItemTop;
      // Round 20261215 merge (CHROMECHAIN): syncDimEntry (Lane BACKBARDIM) still takes the px strings; the item itself moves through applyItemPosition (Lane PERFXLATE).
      const leftPx = `${leftNum}px`;
      const topPx = `${topNum}px`;
      const widthPx = `${Math.round(screenRect.width * 10) / 10}px`;
      const heightPx = `${Math.round(screenRect.height * 10) / 10}px`;
      const zStr = String(zIndex);

      applyItemPosition(entry, leftNum, topNum, translateSnapDpr);
      if (entry.cache.width !== widthPx) { entry.cache.width = widthPx; entry.item.style.width = widthPx; }
      if (entry.cache.height !== heightPx) { entry.cache.height = heightPx; entry.item.style.height = heightPx; }
      if (entry.cache.zIndex !== zStr) { entry.cache.zIndex = zStr; entry.item.style.zIndex = zStr; }

      // 임시 이름 (Lane TOPCLAMP + Wave 6 HUD clearance + Wave 16 W16-P1-1): TOPCLAMP 켜짐 또는 기본 상단 HUD(#egd-desk-rail) 회피 시 bar.style.top 을 쓴다.
      let hudClampedAbsTop = null;
      if (topClampEnabled && m.barTopOffset !== null) {
        const clampedAbsTop = Math.round((screenRect.top + m.barTopOffset) * 10) / 10;
        const barTopPx = `${Math.round((clampedAbsTop - roundedItemTop) * 10) / 10}px`;
        if (entry.cache.barTop !== barTopPx) {
          entry.cache.barTop = barTopPx;
          entry.bar.style.top = barTopPx;
        }
        if (entry.cache.barBottom) {
          entry.cache.barBottom = '';
          entry.bar.style.bottom = '';
        }
        if (entry.cache.topClamped !== '1') {
          entry.cache.topClamped = '1';
          entry.item.setAttribute(CARD_CHROME_TOP_CLAMPED_ATTR, '1');
        }
        if (entry.cache.hudTopClamped !== undefined) {
          delete entry.cache.hudTopClamped;
          entry.item.removeAttribute?.('data-egd-hud-top-clamped');
        }
        clearCardHudChromeInset(entry);
      } else if (!topClampEnabled && m.hudBarTopOffset !== null) {
        hudClampedAbsTop = Math.round((screenRect.top + m.hudBarTopOffset) * 10) / 10;
        const barTopPx = `${Math.round((hudClampedAbsTop - roundedItemTop) * 10) / 10}px`;
        if (entry.cache.barTop !== barTopPx) {
          entry.cache.barTop = barTopPx;
          entry.bar.style.top = barTopPx;
        }
        if (entry.cache.barBottom !== 'auto') {
          entry.cache.barBottom = 'auto';
          entry.bar.style.bottom = 'auto';
        }
        if (entry.cache.hudTopClamped !== '1') {
          entry.cache.hudTopClamped = '1';
          entry.item.setAttribute('data-egd-hud-top-clamped', '1');
        }
        if (entry.cache.topClamped !== undefined) {
          delete entry.cache.topClamped;
          entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
        }
        syncCardHudChromeInset(entry, card, m.hudChromeInsetPx);
      } else {
        if (entry.cache.barTop) {
          entry.cache.barTop = '';
          entry.bar.style.top = '';
        }
        if (entry.cache.barBottom) {
          entry.cache.barBottom = '';
          entry.bar.style.bottom = '';
        }
        if (entry.cache.topClamped !== undefined) {
          delete entry.cache.topClamped;
          entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
        }
        if (entry.cache.hudTopClamped !== undefined) {
          delete entry.cache.hudTopClamped;
          entry.item.removeAttribute?.('data-egd-hud-top-clamped');
        }
        clearCardHudChromeInset(entry);
      }

      // 임시 이름 (Lane P1F-d, R2-H1 + Lane PERF): Phase 1 에서 계산된 가림 clip-path 를 Phase 2 에서 일괄 쓰기.
      const occlusion = m.occlusion || { clipPath: '', occluded: false };
      const clipStr = occlusion.clipPath || '';
      if (entry.cache.clipPath !== clipStr) {
        entry.cache.clipPath = clipStr;
        entry.item.style.clipPath = clipStr;
      }
      const occludedAttr = occlusion.occluded ? '1' : '0';
      if (entry.cache.occluded !== occludedAttr) {
        entry.cache.occluded = occludedAttr;
        entry.item.setAttribute(CARD_CHROME_OCCLUDED_ATTR, occludedAttr);
      }

      const activeAttr = active ? '1' : '0';
      const selectedAttr = selected ? '1' : '0';
      const narrowAttr = layout.narrow ? '1' : '0';
      const densityAttr = layout.density || (layout.narrow ? 'narrow' : 'full');
      const boardCompactAttr = screenRect.width < CARD_CHROME_BOARD_COMPACT_WIDTH_PX ? '1' : '0';
      const fullscreenAttr = isFullscreen ? '1' : '0';
      const dockTopAttr = layout.dockInsideTop ? '1' : '0';
      const resizableAttr = layout.showResize ? '1' : '0';
      // 임시 이름 (Lane N3OPT-D): 플래그 꺼짐(hybridMode === null)일 때는 속성을 아예 쓰지 않아 b94b1ab1 와 DOM 동일 유지.
      if (m.hybridMode !== null) {
        if (entry.cache.hybridMode !== m.hybridMode) {
          entry.cache.hybridMode = m.hybridMode;
          entry.item.setAttribute('data-chrome-low-zoom', m.hybridMode);
        }
      } else if (entry.cache.hybridMode !== undefined) {
        delete entry.cache.hybridMode;
        entry.item.removeAttribute?.('data-chrome-low-zoom');
      }
      if (cardChromeSubbarOn || entry.subbarRelocation || entry.subbarSlot || entry.cache.subbarMode !== undefined) {
        syncSubbarRelocation(entry, card, m.subbarState); // 임시 이름 (Lane P7CHROME-A + P7CHROME-B)
      }
      if (entry.subbarSlot) {
        if (hudClampedAbsTop !== null && m.subbarState?.visible && m.subbarState.height > 0) {
          const subbarTopPx = `${Math.round(((hudClampedAbsTop + m.baseBarHeight) - roundedItemTop) * 10) / 10}px`;
          if (entry.cache.subbarTop !== subbarTopPx) { entry.cache.subbarTop = subbarTopPx; entry.subbarSlot.style.top = subbarTopPx; }
          if (entry.cache.subbarBottom !== 'auto') { entry.cache.subbarBottom = 'auto'; entry.subbarSlot.style.bottom = 'auto'; }
        } else {
          if (entry.cache.subbarTop) { entry.cache.subbarTop = ''; entry.subbarSlot.style.top = ''; }
          if (entry.cache.subbarBottom) { entry.cache.subbarBottom = ''; entry.subbarSlot.style.bottom = ''; }
        }
      }
      if (cardChromeSubbarOn || entry.minimizedRelocation || entry.minimizedSlot || entry.cache.minimizedMode !== undefined) {
        syncMinimizedTileRelocation(entry, card, m.minimizedTileState); // 임시 이름 (Lane P7CHROME-B)
      }

      if (entry.cache.active !== activeAttr) {
        entry.cache.active = activeAttr;
        entry.item.dataset.active = activeAttr;
        entry.item.setAttribute('data-active', activeAttr);
      }
      if (entry.cache.selected !== selectedAttr) {
        entry.cache.selected = selectedAttr;
        entry.item.dataset.selected = selectedAttr;
        entry.item.setAttribute('data-selected', selectedAttr);
      }
      if (entry.cache.narrow !== narrowAttr) {
        entry.cache.narrow = narrowAttr;
        entry.item.dataset.narrow = narrowAttr;
        entry.item.setAttribute('data-narrow', narrowAttr);
      }
      if (entry.cache.density !== densityAttr) {
        entry.cache.density = densityAttr;
        entry.item.dataset.chromeDensity = densityAttr;
        entry.item.setAttribute('data-chrome-density', densityAttr);
      }
      if (entry.cache.boardCompact !== boardCompactAttr) {
        entry.cache.boardCompact = boardCompactAttr;
        entry.item.dataset.chromeBoardCompact = boardCompactAttr;
        entry.item.setAttribute('data-chrome-board-compact', boardCompactAttr);
      }
      if (entry.cache.fullscreen !== fullscreenAttr) {
        entry.cache.fullscreen = fullscreenAttr;
        entry.item.dataset.fullscreen = fullscreenAttr;
        entry.item.setAttribute('data-fullscreen', fullscreenAttr);
      }
      if (entry.cache.dockInsideTop !== dockTopAttr) {
        entry.cache.dockInsideTop = dockTopAttr;
        entry.item.dataset.dockInsideTop = dockTopAttr;
        entry.item.setAttribute('data-dock-inside-top', dockTopAttr);
      }
      if (entry.cache.resizable !== resizableAttr) {
        entry.cache.resizable = resizableAttr;
        entry.item.dataset.resizable = resizableAttr;
        entry.item.setAttribute('data-resizable', resizableAttr);
        for (const hit of entry.resizeEls) {
          hit.hidden = !layout.showResize;
        }
      }

      // 임시 이름 (Lane PERFCHROME): 끌기 중(플래그 켜짐)에는 카메라 프레임처럼 속성이 바뀐 카드만 머리 정보를 다시 맞춘다. lightDirtyIds 는 꺼짐이면 늘 비어 있다.
      const metadataSyncedNow = !m.minimizedTileState?.active && (!entry.metadataSynced || !(cameraOnly || dragSession) || dirtyMetadataIds.has(card.id) || lightDirtyIds.has(card.id) || !cardObservers.has(card.id));
      if (metadataSyncedNow) {
        syncEntryMetadata(entry, card);
        entry.metadataSynced = true;
      }
      if (occludedBarDim || entry.dim) {
        const isTopClampedNow = Boolean(topClampEnabled && m.barTopOffset !== null);
        const isHudTopClampedNow = Boolean(!topClampEnabled && m.hudBarTopOffset !== null);
        const suppressInFocus = Boolean(state?.cardFullscreen?.cardId) && !isFullscreen;
        syncDimEntry(entry, {
          leftPx,
          topPx,
          widthPx,
          heightPx,
          zStr,
          occlusion,
          effectiveBarHeight: m.baseBarHeight,
          barTopOffset: isTopClampedNow ? m.barTopOffset : (isHudTopClampedNow ? m.hudBarTopOffset : null),
          barTopPx: (isTopClampedNow || isHudTopClampedNow) ? (entry.cache.barTop || '') : '',
          topClamped: isTopClampedNow,
          hudTopClamped: isHudTopClampedNow,
          suppressInFocus,
          activeAttr,
          selectedAttr,
          narrowAttr,
          densityAttr,
          hybridMode: m.hybridMode,
          effectiveSubbarHeight: m.subbarState?.visible ? m.subbarState.height : 0, // 임시 이름 (Lane NB-DIMCLONE)
        });
      }
      if (focusTabPolicyEnabled) {
        const nextFocusExcluded = focusExcluded ? '1' : '0';
        if (entry.cache.focusExcluded !== nextFocusExcluded || (focusExcluded && metadataSyncedNow)) {
          applyFocusTabExclusion(entry, focusExcluded);
        }
      }
      entry.lastSyncGeom = {
        syncSeq: nextSyncSeq,
        screenLeft: screenRect.left,
        screenTop: screenRect.top,
        screenWidth: screenRect.width,
        screenHeight: screenRect.height,
        worldLeft: parseNum(card.style?.left, NaN),
        worldTop: parseNum(card.style?.top, NaN),
        worldWidth: parseNum(card.style?.width, NaN),
        worldHeight: parseNum(card.style?.height, NaN),
        panX: camera.pan.x,
        panY: camera.pan.y,
        zoom: camera.zoom,
        vpW: viewportWidth,
        vpH: viewportHeight,
        focusMode,
        isFullscreen,
        resizable: m.resizable,
        baseBarHeight: m.baseBarHeight,
        effectiveSubbarHeight: m.subbarState?.visible ? m.subbarState.height : 0,
        hudTopFloor,
        minimizedActive: Boolean(m.minimizedTileState?.active),
        hybridMode: m.hybridMode,
        zStr,
        activeAttr,
        selectedAttr,
        occlusion,
      };
    }

    syncSeq = nextSyncSeq;

    dirtyMetadataIds.clear();
    lightDirtyIds.clear(); // 임시 이름 (Lane PERFCHROME)

    for (const [id, entry] of entries) {
      if (activeIds.has(id)) continue;
      clearCardHudChromeInset(entry);
      try { entry.item.remove(); } catch {}
      entries.delete(id);
    }

    if (syncPartner && typeof syncPartner.writeWithContext === 'function') {
      try { syncPartner.writeWithContext(partnerSnapshot); } catch {}
    }

    lastSyncedTransform = layerTransformStr;
    lastSyncedCameraKey = `${camera.pan.x}|${camera.pan.y}|${camera.zoom}`;
    // 임시 이름 (Lane R6CACHE): fastCamera 경로는 카메라 정지 후 1회 비-fast 재측정을 예약하고, 일반 실측 경로가 돌면 기존 예약을 취소한다.
    if (useFastCamera && (measured.length > 0 || directCards.length > 0)) {
      scheduleCameraSettleSync();
    } else {
      cancelCameraSettleSync();
    }
  };

  // 임시 이름 (Lane SAMEFRAME): 현재 카메라·transform 이 직전 동기화와 동일하면 중복 rAF 예약을 건너뛴다.
  const isCameraSynced = () => {
    // 임시 이름 (Lane R10L3 (다)): 가림 캐시 켬에서 예약된 부분 dirty 동기화(pendingDirtyCardSync)가 남아 있으면 동기화된 것으로 보지 않는다.
    if (destroyed || !enabled || pendingFullSync || (occlusionCacheEnabled && pendingDirtyCardSync) || dirtyMetadataIds.size > 0 || lightDirtyIds.size > 0) return false; // 임시 이름 (Lane PERFCHROME): lightDirtyIds
    if (lastSyncedTransform === null || lastSyncedCameraKey === null) return false;
    const camera = readCamera();
    return String(layer.style?.transform || '') === lastSyncedTransform
      && `${camera.pan.x}|${camera.pan.y}|${camera.zoom}` === lastSyncedCameraKey;
  };

  // 임시 이름 (Lane SAMEFRAME): 카메라 틱(apply) 안에서 새 rAF 를 잡지 않고 같은 프레임에 즉시 읽기→쓰기 동기화.
  const syncCameraNow = () => {
    if (destroyed || !enabled) return;
    pendingCameraSync = true;
    flushSync(false, { fastCamera: true });
  };

  const enqueueSync = () => {
    if (destroyed || !enabled) return;
    if (rafId) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(() => flushSync(false));
    } else {
      flushSync(false);
    }
  };

  // 임시 이름 (Lane M9): 선택·활성 카드 전환·해제 시 레이아웃 읽기 없이 Layer 2 크롬 바·흐림 복제의 active/selected 속성만 즉시 맞춘다.
  const syncSelectionAttrs = () => {
    if (destroyed || !enabled) return;
    const activeId = state?.activeEntityId || null;
    for (const [id, entry] of entries) {
      const card = entry.card;
      const activeAttr = (card?.classList?.contains?.('egd-entity-active') || activeId === id) ? '1' : '0';
      const selectedAttr = card?.classList?.contains?.('egd-entity-selected') ? '1' : '0';
      if (entry.cache.active !== activeAttr) {
        entry.cache.active = activeAttr;
        if (entry.item.dataset) entry.item.dataset.active = activeAttr;
        entry.item.setAttribute('data-active', activeAttr);
      }
      if (entry.cache.selected !== selectedAttr) {
        entry.cache.selected = selectedAttr;
        if (entry.item.dataset) entry.item.dataset.selected = selectedAttr;
        entry.item.setAttribute('data-selected', selectedAttr);
      }
      if (entry.dim) {
        if (entry.dim.cache.active !== activeAttr) {
          entry.dim.cache.active = activeAttr;
          entry.dim.item.setAttribute('data-active', activeAttr);
        }
        if (entry.dim.cache.selected !== selectedAttr) {
          entry.dim.cache.selected = selectedAttr;
          entry.dim.item.setAttribute('data-selected', selectedAttr);
        }
      }
    }
  };

  const scheduleSync = () => {
    if (destroyed || !enabled) return;
    pendingFullSync = true;
    enqueueSync();
  };

  // 임시 이름 (Lane PERFOCC): 개별 카드 관찰자 변화만 있을 때 pendingFullSync 대신 부분 dirty 동기화를 예약한다.
  const scheduleDirtyCardSync = () => {
    if (destroyed || !enabled) return;
    pendingDirtyCardSync = true;
    enqueueSync();
  };

  // 임시 이름: Lane PERF camera-only sync (pan/zoom transform updates skip clean header metadata rescans)
  const scheduleCameraSync = () => {
    if (destroyed || !enabled) return;
    pendingCameraSync = true;
    enqueueSync();
  };

  let layerObserver = null;
  let layerObserverActive = false;
  const connectLayerObserver = () => {
    if (destroyed || layerObserverActive || typeof MutationObserverCtor !== 'function') return;
    try {
      layerObserver ||= new MutationObserverCtor((mutations) => {
        const styleOnly = Array.isArray(mutations) && mutations.length > 0
          && mutations.every(m => m && m.type === 'attributes' && m.attributeName === 'style');
        if (styleOnly) {
          if (isCameraSynced()) return;
          scheduleCameraSync();
        } else {
          markOccDirty();
          scheduleSync();
        }
      });
      layerObserver.observe(layer, { childList: true, attributes: true, attributeFilter: ['style'] });
      layerObserverActive = true;
    } catch {
      layerObserver = null;
      layerObserverActive = false;
    }
  };
  const disconnectLayerObserver = () => {
    if (!layerObserverActive) return;
    try { layerObserver?.disconnect(); } catch {}
    layerObserverActive = false;
  };

  const onResize = () => {
    vpRectCache = null;
    markOccDirty();
    scheduleSync();
  };
  // 임시 이름 (Lane XLATESNAP): translate 켜짐에서 창의 devicePixelRatio 가 바뀌면(모니터 이동·OS 배율·확대) 위치를 새 격자에 다시 맞춘다.
  // matchMedia 의 해상도(dppx) 변화를 구독한다. 구독은 translate 켜짐이고 창이 matchMedia 를 가질 때만 만든다(꺼짐에서는 아무것도 달지 않는다).
  let dprWatchQuery = null;
  let dprWatchHandler = null;
  const disconnectDprWatch = () => {
    if (dprWatchQuery && dprWatchHandler) {
      try { dprWatchQuery.removeEventListener?.('change', dprWatchHandler); } catch {}
    }
    dprWatchQuery = null;
    dprWatchHandler = null;
  };
  const connectDprWatch = () => {
    disconnectDprWatch();
    if (destroyed || !translatePositionEnabled || typeof win?.matchMedia !== 'function') return;
    const dpr = readCardChromeDevicePixelRatio(win);
    if (dpr === null) return;
    try {
      const query = win.matchMedia(`(resolution: ${dpr}dppx)`);
      if (!query || typeof query.addEventListener !== 'function') return;
      const handler = () => {
        connectDprWatch();
        onResize();
      };
      query.addEventListener('change', handler);
      dprWatchQuery = query;
      dprWatchHandler = handler;
    } catch {}
  };
  const isInitialBrowserFocusActive = () => Boolean(doc.documentElement?.classList?.contains?.('egd-initial-browser-focus'));
  // 임시 이름: 크롬 레이어가 켜져 있을 때 카드 안 옛 창 단추·옛 머리줄 드래그·크기 조절이 눌리지 않게 캡처 단계에서 차단한다.
  const guardLegacyControlEvent = (ev) => {
    if (!enabled || internalActionDispatch || isInitialBrowserFocusActive()) return;
    if (!isLegacyCardControlTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    ev.stopPropagation?.();
  };
  const guardLegacyDragEvent = (ev) => {
    if (!enabled || internalActionDispatch || isInitialBrowserFocusActive()) return;
    if (isRelocatedWidgetNameBoxTarget(ev.target)) return; // 임시 이름 (Lane WIDGETC): 옮긴 이름 상자의 제목 더블클릭(기존 편집기)·입력 칸 누름은 막지 않는다
    if (isOption1VisibleTitleTarget(ev.target, doc)) {
      const card = resolveEligibleLegacyCard(ev.target);
      if (card) {
        if (ev.type === 'mousedown') {
          if (state?.canvasConnectors?.isConnectMode?.()) return;
          startDragForCard(card, ev);
          ev.preventDefault?.();
          ev.stopImmediatePropagation?.();
          ev.stopPropagation?.();
          return;
        }
        if (ev.type === 'dblclick') {
          // 위젯 제목 텍스트 더블클릭은 기존 인라인 이름 편집기를 우선한다.
          if (ev.target.closest?.('.egd-widget-card-title')) return;
          // The name of a conversation is written where it stands; its head tells the words from the space beside them.
          if (ev.target.closest?.('.egd-codex-conversation-hud-title, .egd-codex-thread-active-title')) return;
          ev.preventDefault?.();
          ev.stopImmediatePropagation?.();
          ev.stopPropagation?.();
          if (ev.button === 0 && card.isConnected) {
            toggleFullscreen?.(card);
            scheduleSync();
          }
          return;
        }
      }
    }
    if (!isLegacyCardControlTarget(ev.target) && !isLegacyCardDragOrDblClickTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    ev.stopPropagation?.();
  };
  // 임시 이름 (Lane FOCUSTAB): 데스크에서 화면 밖 카드 크롬에 포커스가 가면 기존 카메라 이동 함수로 화면에 들인다.
  // 집중 보기·2분할에서 마우스 클릭으로 제외된 바에 focusin 이 일어나도 roving tabindex=0 이 남지 않도록 -1 을 유지한다(클릭은 막지 않음).
  const resetHostScroll = () => {
    try {
      if (host.scrollLeft) host.scrollLeft = 0;
      if (host.scrollTop) host.scrollTop = 0;
    } catch {}
    try {
      if (viewport.scrollLeft) viewport.scrollLeft = 0;
      if (viewport.scrollTop) viewport.scrollTop = 0;
    } catch {}
  };
  const onHostScroll = () => {
    if (!enabled || !focusTabPolicyEnabled) return;
    resetHostScroll();
  };
  const onHostFocusIn = (ev) => {
    if (!enabled || !focusTabPolicyEnabled) return;
    resetHostScroll();
    const target = ev?.target;
    const item = target?.closest?.('.egd-card-chrome-item');
    if (!item || !host.contains?.(item)) return;
    const cardId = item.dataset?.cardId || item.getAttribute?.('data-card-id') || '';
    if (!cardId) return;
    const focusedIds = resolveFocusedChromeCardIds(state);
    if (focusedIds) {
      if (!focusedIds.has(cardId)) {
        const entry = entries.get(cardId);
        if (entry) applyFocusTabExclusion(entry, true);
      }
      return;
    }
    if (typeof revealCard !== 'function') return;
    const card = doc.getElementById?.(cardId) || null;
    if (!card || !card.isConnected) return;
    let offscreen = item.getAttribute?.(CARD_CHROME_OFFSCREEN_ATTR) === '1';
    if (!offscreen && typeof card.getBoundingClientRect === 'function' && typeof viewport.getBoundingClientRect === 'function') {
      try {
        const vpR = viewport.getBoundingClientRect();
        const cR = card.getBoundingClientRect();
        offscreen = isCardOutsideViewportRect(cR, vpR, CARD_CHROME_BAR_HEIGHT_PX);
      } catch {}
    }
    if (offscreen) {
      try { revealCard(card); } catch {}
    }
  };
  // 임시 이름 (Lane FOCUSTAB, R7-L1): focusin·scroll 리스너는 모두 정책이 켜졌을 때만 붙이고 끄거나 파괴할 때 뗀다(꺼짐에서는 리스너를 두지 않음).
  let hostFocusTabListenersAttached = false; // 임시 이름
  const syncHostFocusTabListeners = () => { // 임시 이름
    const want = focusTabPolicyEnabled && !destroyed;
    if (want === hostFocusTabListenersAttached) return;
    hostFocusTabListenersAttached = want;
    if (want) {
      host.addEventListener?.('focusin', onHostFocusIn);
      host.addEventListener?.('scroll', onHostScroll);
    } else {
      host.removeEventListener?.('focusin', onHostFocusIn);
      host.removeEventListener?.('scroll', onHostScroll);
    }
  };
  syncHostFocusTabListeners();
  layer.addEventListener?.('click', guardLegacyControlEvent, true);
  layer.addEventListener?.('keydown', guardLegacyControlEvent, true);
  layer.addEventListener?.('mousedown', guardLegacyDragEvent, true);
  layer.addEventListener?.('dblclick', guardLegacyDragEvent, true);
  win?.addEventListener?.('mousemove', onWindowMouseMove);
  win?.addEventListener?.('mouseup', onWindowMouseUp);
  win?.addEventListener?.('pointerup', onWindowPointerUp);
  win?.addEventListener?.('blur', onWindowBlur);
  win?.addEventListener?.('keydown', onWindowKeyDown);
  win?.addEventListener?.('resize', onResize);

  // 임시 이름 (Lane N4FIX): 첫 브라우저 집중(egd-initial-browser-focus) 동안에는 옛 제목 줄이 다시 보이므로, 그 class 가 붙거나 떨어질 때만
  // 동기화를 예약해 옮겨 둔 요소를 되돌리거나 다시 옮긴다(다른 루트 class 변화에는 아무것도 하지 않는다).
  // 층이 실제로 켜져 있는 동안에만 붙인다(층이 꺼지면 옮긴 요소가 모두 되돌려지므로 지켜볼 것이 없다). 층 관찰자와 같은 켜짐·꺼짐 시점.
  let relocationFocusSeen = false;
  let relocationFocusObserver = null;
  let relocationFocusObserverActive = false;
  const connectRelocationFocusObserver = () => {
    if (destroyed || relocationFocusObserverActive || typeof MutationObserverCtor !== 'function' || !doc.documentElement) return;
    try {
      relocationFocusObserver ||= new MutationObserverCtor(() => {
        const now = isInitialBrowserFocusActive();
        if (now === relocationFocusSeen) return;
        relocationFocusSeen = now;
        scheduleSync();
      });
      relocationFocusSeen = isInitialBrowserFocusActive();
      relocationFocusObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] });
      relocationFocusObserverActive = true;
    } catch {
      relocationFocusObserver = null;
      relocationFocusObserverActive = false;
    }
  };
  const disconnectRelocationFocusObserver = () => {
    if (!relocationFocusObserverActive) return;
    try { relocationFocusObserver?.disconnect(); } catch {}
    relocationFocusObserverActive = false;
  };

  // 임시 이름 (Lane N3OPT-D + P7CHROME-A): 저배율 호버·초점 카드 추적. 층과 관련 플래그 중 하나가 켜진 동안에만 리스너를 붙이고, 꺼지거나 destroy 되면 즉시 해제한다.
  let hybridListenersActive = false;
  const interactiveTrackingNeeded = () => Boolean(enabled && (lowZoomGripHybrid || cardChromeSubbarOn));
  const cardIdFromNode = (node) => {
    if (!node || typeof node.closest !== 'function') return null;
    const item = node.closest('.egd-card-chrome-item');
    if (item) return item.dataset?.cardId || item.getAttribute?.('data-card-id') || null;
    const card = node.closest('.egd-canvas-card');
    return card?.id || null;
  };
  const onHybridPointerOver = (ev) => {
    if (!interactiveTrackingNeeded()) return;
    const id = cardIdFromNode(ev.target);
    if (id !== hoveredCardId) {
      hoveredCardId = id;
      scheduleSync();
    }
  };
  const onHybridPointerOut = (ev) => {
    if (!interactiveTrackingNeeded() || !hoveredCardId) return;
    const nextId = cardIdFromNode(ev.relatedTarget);
    if (nextId !== hoveredCardId) {
      hoveredCardId = nextId;
      scheduleSync();
    }
  };
  const onHybridFocusIn = (ev) => {
    if (!interactiveTrackingNeeded()) return;
    const id = cardIdFromNode(ev.target);
    if (id !== focusedCardId) {
      focusedCardId = id;
      scheduleSync();
    }
  };
  const onHybridFocusOut = (ev) => {
    if (!interactiveTrackingNeeded() || !focusedCardId) return;
    const nextId = cardIdFromNode(ev.relatedTarget);
    if (nextId !== focusedCardId) {
      focusedCardId = nextId;
      scheduleSync();
    }
  };
  const onSubbarLayerMouseDown = (ev) => {
    if (!enabled || !cardChromeSubbarOn || ev.button !== 0) return;
    const card = ev.target?.closest?.('.egd-canvas-card');
    if (!card || !card.isConnected || !card.classList?.contains?.('egd-card-collapsed')) return;
    if (card.getAttribute?.('data-egd-min-tile-host') !== 'hidden') return;
    focusCard?.(card, { skipClearance: true, userSelection: ev.isTrusted === true });
    scheduleSync();
  };
  const connectHybridListeners = () => {
    if (destroyed || !interactiveTrackingNeeded() || hybridListenersActive) return;
    layer.addEventListener?.('mouseover', onHybridPointerOver);
    layer.addEventListener?.('mouseout', onHybridPointerOut);
    host.addEventListener?.('mouseover', onHybridPointerOver);
    host.addEventListener?.('mouseout', onHybridPointerOut);
    layer.addEventListener?.('focusin', onHybridFocusIn);
    layer.addEventListener?.('focusout', onHybridFocusOut);
    host.addEventListener?.('focusin', onHybridFocusIn);
    host.addEventListener?.('focusout', onHybridFocusOut);
    layer.addEventListener?.('mousedown', onSubbarLayerMouseDown, true);
    hybridListenersActive = true;
  };
  const disconnectHybridListeners = () => {
    if (!hybridListenersActive) return;
    layer.removeEventListener?.('mouseover', onHybridPointerOver);
    layer.removeEventListener?.('mouseout', onHybridPointerOut);
    host.removeEventListener?.('mouseover', onHybridPointerOver);
    host.removeEventListener?.('mouseout', onHybridPointerOut);
    layer.removeEventListener?.('focusin', onHybridFocusIn);
    layer.removeEventListener?.('focusout', onHybridFocusOut);
    host.removeEventListener?.('focusin', onHybridFocusIn);
    host.removeEventListener?.('focusout', onHybridFocusOut);
    layer.removeEventListener?.('mousedown', onSubbarLayerMouseDown, true);
    hoveredCardId = null;
    focusedCardId = null;
    hybridListenersActive = false;
  };

  // 임시 이름 (Lane P1F-d, R2-H2): 룩 켜짐. isLookOn 을 주지 않으면 룩 게이트 없음(항상 켜짐)으로 본다.
  const lookOn = () => {
    if (typeof isLookOn !== 'function') return true;
    try { return isLookOn() === true; } catch { return false; }
  };

  // 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐 + 플래그 켬 + 층 활성일 때만 루트 속성과 토큰 전용 <style> 을 붙이고, 그 외(플래그 끔·룩 켬·파괴)에는 흔적 없이 거둔다.
  const syncLookOffFallback = (wantActive) => {
    const next = Boolean(wantActive);
    if (next === lookOffFallbackActive) return false;
    lookOffFallbackActive = next;
    const root = doc.documentElement;
    if (next) {
      try { if (root?.dataset) root.dataset.egdCardChromeLookoff = '1'; } catch {}
      try { root?.setAttribute?.(CARD_CHROME_LOOKOFF_ROOT_ATTR, '1'); } catch {}
      let styleNode = lookOffStyleEl || doc.getElementById?.(CARD_CHROME_LOOKOFF_STYLE_ID) || null;
      if (!styleNode) {
        try {
          styleNode = typeof doc.createElementNS === 'function'
            ? doc.createElementNS(CARD_CHROME_XHTML_NS, 'style')
            : doc.createElement('style');
        } catch {
          try { styleNode = doc.createElement('style'); } catch { styleNode = null; }
        }
        if (styleNode) {
          styleNode.id = CARD_CHROME_LOOKOFF_STYLE_ID;
          styleNode.setAttribute?.('data-testid', 'card-chrome-lookoff-style');
          styleNode.textContent = buildCardChromeLookOffCss();
          const mountTarget = doc.head || root;
          try { mountTarget?.appendChild?.(styleNode); } catch {}
        }
      }
      lookOffStyleEl = styleNode;
    } else {
      try {
        if (root?.dataset && 'egdCardChromeLookoff' in root.dataset) {
          delete root.dataset.egdCardChromeLookoff;
        }
      } catch {}
      try { root?.removeAttribute?.(CARD_CHROME_LOOKOFF_ROOT_ATTR); } catch {}
      if (lookOffStyleEl) {
        try { lookOffStyleEl.remove?.(); } catch {}
        lookOffStyleEl = null;
      }
    }
    return true;
  };

  // 임시 이름 (Lane P1F-d, R2-H2 / Lane LOOKOFFCHROME): 실제 켜짐 = 요청 && (룩 켜짐 || keepInLookOff).
  // keepInLookOff 가 꺼져 있으면 룩이 꺼질 때 층·루트 속성을 거두고 원래 카드 크롬으로 돌아간다.
  const applyEffectiveEnabled = () => {
    if (destroyed) return enabled;
    const currentLookOn = lookOn();
    const lookChanged = lastLookOn !== null && lastLookOn !== currentLookOn;
    lastLookOn = currentLookOn;
    const target = resolveCardChromeLayerActive({ capEnabled: requested, lookOn: currentLookOn, keepInLookOff });
    const wantLookOffFallback = Boolean(target && keepInLookOff && !currentLookOn);
    if (target === enabled) {
      const fallbackChanged = syncLookOffFallback(wantLookOffFallback);
      if (enabled && (fallbackChanged || lookChanged)) {
        // 임시 이름 (Lane DIMCLONE): 룩이 꺼지는 순간 rAF 전에도 스타일 없는 흐림 복제가 남지 않도록 즉시 제거한다.
        if (!currentLookOn && occludedBarDim) {
          for (const entry of entries.values()) removeDimEntry(entry);
        }
        prevOccSnapshot = null;
        markOccDirty();
        occCacheEpoch += 1;
        scheduleSync();
        try { onLookChange?.(currentLookOn); } catch {}
      }
      return enabled;
    }
    enabled = target;
    applyRootAttr(enabled);
    syncLookOffFallback(wantLookOffFallback);
    if (!enabled) {
      endActivePointerOp(false);
      cancelCameraSettleSync(); // 임시 이름 (Lane R6CACHE)
      disconnectLayerObserver();
      disconnectRelocationFocusObserver(); // 임시 이름 (Lane N4FIX)
      disconnectHybridListeners(); // 임시 이름 (Lane N3OPT-D)
      syncPartialSyncMotionListeners(); // 임시 이름 (Lane M6 / PERFCHROME)
      if (rafId && typeof win?.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      pendingFullSync = false;
      pendingCameraSync = false;
      pendingDirtyCardSync = false; // 임시 이름 (Lane PERFOCC)
      clearAllEntries();
      host.hidden = true;
    } else {
      host.hidden = false;
      connectLayerObserver();
      connectRelocationFocusObserver(); // 임시 이름 (Lane N4FIX)
      if (interactiveTrackingNeeded()) connectHybridListeners(); // 임시 이름 (Lane N3OPT-D + P7CHROME-A)
      syncPartialSyncMotionListeners(); // 임시 이름 (Lane M6 / PERFCHROME)
      scheduleSync();
    }
    try { onActiveChange?.(enabled); } catch {}
    return enabled;
  };

  const setEnabled = (next) => {
    if (destroyed) return false;
    requested = Boolean(next);
    return applyEffectiveEnabled();
  };

  // 임시 이름 (Lane LOOKOFFCHROME): 룩 꺼짐 화면 고정 크롬 유지 플래그 동적 전환(기본 꺼짐).
  const setKeepInLookOff = (next) => {
    if (destroyed) return keepInLookOff;
    const target = next === true;
    if (target === keepInLookOff) return keepInLookOff;
    keepInLookOff = target;
    applyEffectiveEnabled();
    return keepInLookOff;
  };

  // 임시 이름 (Lane FOCUSTAB): 플래그 동적 전환(기본 꺼짐; 꺼지면 즉시 기존 동작으로 복원).
  const setFocusTabPolicyEnabled = (next) => {
    if (destroyed) return focusTabPolicyEnabled;
    const target = Boolean(next);
    if (target === focusTabPolicyEnabled) return focusTabPolicyEnabled;
    focusTabPolicyEnabled = target;
    syncHostFocusTabListeners(); // 임시 이름 (Lane FOCUSTAB, R7-L1)
    if (!focusTabPolicyEnabled) {
      clearFocusTabPolicyAttrs();
    }
    if (enabled) scheduleSync();
    return focusTabPolicyEnabled;
  };

  const setLowZoomGripHybrid = (next) => {
    if (destroyed) return lowZoomGripHybrid;
    const target = next === true;
    if (target === lowZoomGripHybrid) return lowZoomGripHybrid;
    lowZoomGripHybrid = target;
    if (interactiveTrackingNeeded()) connectHybridListeners();
    else disconnectHybridListeners();
    markOccDirty();
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return lowZoomGripHybrid;
  };

  // 임시 이름 (Lane N6CORNER): NW/NE 모서리 손잡이 외곽 이동 단독 플래그 동적 전환(기본 꺼짐).
  const setCornerHandleOutset = (next) => {
    if (destroyed) return cornerHandleOutset;
    const target = next === true;
    if (target === cornerHandleOutset) return cornerHandleOutset;
    cornerHandleOutset = target;
    applyRootAttr(enabled);
    return cornerHandleOutset;
  };

  // 임시 이름 (Lane GRIP50): 저배율 손잡이 띠 적용 경계 동적 변경(미지정·범위 밖이면 기본 0.405 유지).
  const setLowZoomGripHybridThreshold = (next) => {
    if (destroyed) return lowZoomGripHybridThreshold;
    const target = resolveLowZoomHybridThreshold(next, CARD_CHROME_LOWZOOM_HYBRID_THRESHOLD);
    if (target === lowZoomGripHybridThreshold) return lowZoomGripHybridThreshold;
    lowZoomGripHybridThreshold = target;
    markOccDirty();
    if (enabled && lowZoomGripHybrid && !destroyed) scheduleSync();
    return lowZoomGripHybridThreshold;
  };

  // 임시 이름 (Lane BACKBARDIM): 가려진 뒤 카드 바 흐림 표시 단독 플래그 동적 전환(기본 꺼짐).
  const setOccludedBarDim = (next) => {
    if (destroyed) return occludedBarDim;
    const target = next === true;
    if (target === occludedBarDim) return occludedBarDim;
    occludedBarDim = target;
    if (!occludedBarDim) {
      for (const entry of entries.values()) removeDimEntry(entry);
    }
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return occludedBarDim;
  };

  // 임시 이름 (Lane TOPCLAMP): 상단 고정 플래그 동적 전환(기본 꺼짐; 꺼지면 즉시 기존 동작·DOM 으로 복원).
  const setTopClampEnabled = (next) => {
    if (destroyed) return topClampEnabled;
    const target = next === true;
    if (target === topClampEnabled) return topClampEnabled;
    topClampEnabled = target;
    if (!topClampEnabled) {
      for (const entry of entries.values()) {
        if (entry.cache.barTop) {
          entry.cache.barTop = '';
          entry.bar.style.top = '';
        }
        if (entry.cache.topClamped !== undefined) {
          delete entry.cache.topClamped;
          entry.item.removeAttribute?.(CARD_CHROME_TOP_CLAMPED_ATTR);
        }
      }
    }
    markOccDirty();
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return topClampEnabled;
  };

  // 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나)): 활성 카드 크롬 바 배경 그라데이션 플래그 동적 전환(기본 꺼짐).
  const setActiveBarHead = (next) => {
    if (destroyed) return activeBarHead;
    const target = next === true;
    if (target === activeBarHead) return activeBarHead;
    activeBarHead = target;
    applyRootAttr(enabled);
    return activeBarHead;
  };

  // 임시 이름 (Lane PERFXLATE): translate3d 위치 갱신 동적 전환(기본 꺼짐; 꺼지면 즉시 left/top 으로 복귀).
  const setTranslatePositionEnabled = (next) => {
    if (destroyed) return translatePositionEnabled;
    const target = next === true;
    if (target === translatePositionEnabled) return translatePositionEnabled;
    translatePositionEnabled = target;
    connectDprWatch(); // 임시 이름 (Lane XLATESNAP)
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return translatePositionEnabled;
  };

  // 임시 이름 (Lane PERFOCC): 순수 팬 가림 캐시·부분 dirty 빠른 카메라 경로 동적 전환(기본 꺼짐).
  const setOcclusionCacheEnabled = (next) => {
    if (destroyed) return occlusionCacheEnabled;
    const target = next === true;
    if (target === occlusionCacheEnabled) return occlusionCacheEnabled;
    occlusionCacheEnabled = target;
    prevOccSnapshot = null;
    markOccDirty();
    occCacheEpoch += 1;
    if (!occlusionCacheEnabled && pendingDirtyCardSync) {
      pendingDirtyCardSync = false;
      pendingFullSync = true;
    }
    if (enabled && !destroyed) scheduleSync();
    return occlusionCacheEnabled;
  };

  // 임시 이름 (Lane P7CHROME-A + P7CHROME-B): 브라우저 툴바·메모 타깃바·온톨로지 렌즈 줄·채팅 대화 머리줄·최소화 타일 화면 고정 크기 분리 플래그 동적 전환(기본 꺼짐).
  const setCardChromeSubbar = (next) => {
    if (destroyed) return cardChromeSubbarOn;
    const target = next === true;
    if (target === cardChromeSubbarOn) return cardChromeSubbarOn;
    cardChromeSubbarOn = target;
    if (!cardChromeSubbarOn) {
      for (const entry of entries.values()) {
        const liveCard = doc.getElementById?.(entry.cardId) || entry.card;
        if (partialSyncEnabled) {
          if (entry?.subbarRelocation?.node) selfMovedNodes.delete(entry.subbarRelocation.node);
          if (entry?.minimizedRelocation?.node) selfMovedNodes.delete(entry.minimizedRelocation.node);
        }
        const restored = restoreSubbarRelocation(entry, liveCard);
        clearSubbarEntryAttrs(entry);
        restoreMinimizedTileRelocation(entry, liveCard);
        clearMinimizedTileEntryAttrs(entry, liveCard);
        dirtyMetadataIds.add(entry.cardId);
        if (restored) {
          try { liveCard?._deskWindowShell?.notifyResize?.(); } catch {}
        }
      }
    }
    if (interactiveTrackingNeeded()) connectHybridListeners();
    else disconnectHybridListeners();
    markOccDirty();
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return cardChromeSubbarOn;
  };

  // 임시 이름 (Lane PERFCHROME): 부분 동기화 플래그 동적 전환(기본 꺼짐). 끄면 남은 표시를 전체 동기화 쪽으로 넘기고 끌기 표를 버린다.
  const setPartialSyncEnabled = (next) => {
    if (destroyed) return partialSyncEnabled;
    const target = next === true;
    if (target === partialSyncEnabled) return partialSyncEnabled;
    partialSyncEnabled = target;
    if (!partialSyncEnabled) restoreOffscreenItemsToHidden();
    for (const id of lightDirtyIds) dirtyMetadataIds.add(id);
    lightDirtyIds.clear();
    dragRectSession = null;
    selfMovedNodes = new WeakSet();
    syncPartialSyncMotionListeners(); // 임시 이름 (Lane M6 / PERFCHROME)
    applyRootAttr(enabled);
    if (enabled && !destroyed) scheduleSync();
    return partialSyncEnabled;
  };

  // 임시 이름 (Lane P1F-d, R2-H2): 룩은 환경 설정(pref)·브리지 능력 두 경로로 언제든 바뀔 수 있어, 루트 class 변화를 직접 따라간다.
  let lookObserver = null;
  if (typeof isLookOn === 'function' && typeof MutationObserverCtor === 'function' && doc.documentElement) {
    try {
      lookObserver = new MutationObserverCtor(() => { applyEffectiveEnabled(); });
      lookObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] });
    } catch {
      lookObserver = null;
    }
  }

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    enabled = false;
    requested = false;
    syncPartner = null;
    prevOccSnapshot = null;
    vpRectCache = null;
    dragRectSession = null;
    cancelCameraSettleSync(); // 임시 이름 (Lane R6CACHE)
    try { relocationFocusObserver?.disconnect(); } catch {} // 임시 이름 (Lane N4FIX)
    relocationFocusObserver = null;
    endActivePointerOp(false);
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    disconnectLayerObserver();
    layerObserver = null;
    disconnectHybridListeners(); // 임시 이름 (Lane N3OPT-D)
    syncPartialSyncMotionListeners(); // 임시 이름 (Lane M6 / PERFCHROME)
    try { lookObserver?.disconnect(); } catch {}
    lookObserver = null;
    clearAllEntries();
    syncHostFocusTabListeners(); // 임시 이름 (Lane FOCUSTAB, R7-L1)
    namesAndZones.close();
    layer.removeEventListener?.('click', guardLegacyControlEvent, true);
    layer.removeEventListener?.('keydown', guardLegacyControlEvent, true);
    layer.removeEventListener?.('mousedown', guardLegacyDragEvent, true);
    layer.removeEventListener?.('dblclick', guardLegacyDragEvent, true);
    win?.removeEventListener?.('mousemove', onWindowMouseMove);
    win?.removeEventListener?.('mouseup', onWindowMouseUp);
    win?.removeEventListener?.('pointerup', onWindowPointerUp);
    win?.removeEventListener?.('blur', onWindowBlur);
    win?.removeEventListener?.('keydown', onWindowKeyDown);
    win?.removeEventListener?.('resize', onResize);
    disconnectDprWatch(); // 임시 이름 (Lane XLATESNAP)
    applyRootAttr(false);
    syncLookOffFallback(false); // 임시 이름 (Lane LOOKOFFCHROME)
    try { host.remove(); } catch {}
  };

  setEnabled(initialEnabled);
  connectDprWatch(); // 임시 이름 (Lane XLATESNAP): translate 켜짐으로 시작했을 때만 구독이 생긴다.
  // 임시 이름 (Lane P1F-d, R2-H2): 꺼진 채 시작하면(요청 꺼짐 또는 룩 꺼짐) setEnabled 가 바뀐 것이 없어 host 를 건드리지 않으므로 여기서 숨긴다.
  if (!enabled) host.hidden = true;

  // 임시 이름 (Lane EDGEDOTS): 이미 실측·캐시된 카드 월드 사각형과 현재 카메라로 client 좌표를 계산(gBCR·강제 레이아웃 0).
  const getKnownClientRect = (card) => {
    if (!enabled || destroyed || !card || !vpRectCache) return null;
    const curWinW = win?.innerWidth || 1280;
    const curWinH = win?.innerHeight || 720;
    if (vpRectCache.winW !== curWinW || vpRectCache.winH !== curWinH) return null;
    const cached = worldRectCache.get(card);
    if (!cached) return null;
    const camera = readCamera();
    if (!camera || !(camera.zoom > 0)) return null;
    const parsedTransform = parseLayerCameraTransform(String(layer.style?.transform || ''));
    if (
      !parsedTransform
      || Math.abs(parsedTransform.panX - camera.pan.x) >= 0.01
      || Math.abs(parsedTransform.panY - camera.pan.y) >= 0.01
      || (camera.zoom >= 0.05
        ? Math.abs(parsedTransform.zoom - camera.zoom) >= 0.0005
        : Math.abs(parsedTransform.zoom - camera.zoom) > camera.zoom * 0.001)
    ) return null;
    if (cached.zoom0 < 0.25 && camera.zoom > cached.zoom0 * 2) return null;
    if (cached.sig !== cardGeometrySignature(card)) return null;
    const proj = projectWorldRectToScreen(cached, camera);
    const left = vpRectCache.left + proj.left;
    const top = vpRectCache.top + proj.top;
    return { left, top, right: left + proj.width, bottom: top + proj.height };
  };

  return {
    host,
    isEnabled: () => enabled,
    isPointerOpActive: () => Boolean(activeDrag || activeResize),
    isRequested: () => requested, // 임시 이름 (Lane P1F-d): 룩과 상관없이 요청된 값
    refreshLook: applyEffectiveEnabled, // 임시 이름 (Lane P1F-d): 루트 관찰자가 없는 환경에서 룩 재판정
    setEnabled,
    // 임시 이름 (Lane N4FIX2): A안 플래그. 화면 스크립트가 브리지 능력이 바뀔 때 부른다.
    setWidgetTitleEditButton: (next) => {
      if (destroyed) return widgetTitleEditButtonOn;
      const on = next === true;
      if (on === widgetTitleEditButtonOn) return widgetTitleEditButtonOn;
      widgetTitleEditButtonOn = on;
      for (const entry of entries.values()) syncWidgetTitleEditButton(entry, doc.getElementById?.(entry.cardId) || entry.card);
      scheduleSync();
      return widgetTitleEditButtonOn;
    },
    isWidgetTitleEditButtonOn: () => widgetTitleEditButtonOn, // 임시 이름 (Lane N4FIX2)
    // 임시 이름 (Lane WIDGETC): C안 플래그. 화면 스크립트가 브리지 능력이 바뀔 때 부른다.
    setWidgetTitleNameBox: (next) => {
      if (destroyed) return widgetTitleNameBoxOn;
      const on = next === true;
      if (on === widgetTitleNameBoxOn) return widgetTitleNameBoxOn;
      widgetTitleNameBoxOn = on;
      for (const entry of entries.values()) syncWidgetNameBox(entry, doc.getElementById?.(entry.cardId) || entry.card);
      scheduleSync();
      return widgetTitleNameBoxOn;
    },
    isWidgetTitleNameBoxOn: () => widgetTitleNameBoxOn, // 임시 이름 (Lane WIDGETC)
    isFocusTabPolicyEnabled: () => focusTabPolicyEnabled, // 임시 이름 (Lane FOCUSTAB)
    setFocusTabPolicyEnabled, // 임시 이름 (Lane FOCUSTAB)
    isLowZoomGripHybrid: () => lowZoomGripHybrid, // 임시 이름 (Lane N3OPT-D)
    setLowZoomGripHybrid, // 임시 이름 (Lane N3OPT-D)
    isCornerHandleOutset: () => cornerHandleOutset, // 임시 이름 (Lane N6CORNER)
    setCornerHandleOutset, // 임시 이름 (Lane N6CORNER)
    getLowZoomGripHybridThreshold: () => lowZoomGripHybridThreshold, // 임시 이름 (Lane GRIP50)
    setLowZoomGripHybridThreshold, // 임시 이름 (Lane GRIP50)
    isOccludedBarDim: () => occludedBarDim, // 임시 이름 (Lane BACKBARDIM)
    setOccludedBarDim, // 임시 이름 (Lane BACKBARDIM)
    getDimItemForCard: (cardId) => entries.get(cardId)?.dim?.item || null, // 임시 이름 (Lane BACKBARDIM)
    isTopClampEnabled: () => topClampEnabled, // 임시 이름 (Lane TOPCLAMP)
    setTopClampEnabled, // 임시 이름 (Lane TOPCLAMP)
    isActiveBarHead: () => activeBarHead, // 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나))
    setActiveBarHead, // 임시 이름 (Lane ACTIVEBAR, 결정 16번 대안 (나))
    isTranslatePositionEnabled: () => translatePositionEnabled, // 임시 이름 (Lane PERFXLATE)
    setTranslatePositionEnabled, // 임시 이름 (Lane PERFXLATE)
    isOcclusionCacheEnabled: () => occlusionCacheEnabled, // 임시 이름 (Lane PERFOCC)
    setOcclusionCacheEnabled, // 임시 이름 (Lane PERFOCC)
    getOcclusionCacheStats: () => ({ ...occCacheStats }), // 임시 이름 (Lane PERFOCC)
    resetOcclusionCacheStats, // 임시 이름 (Lane PERFOCC)
    isKeepInLookOff: () => keepInLookOff, // 임시 이름 (Lane LOOKOFFCHROME)
    setKeepInLookOff, // 임시 이름 (Lane LOOKOFFCHROME)
    isLookOffFallbackActive: () => lookOffFallbackActive, // 임시 이름 (Lane LOOKOFFCHROME)
    isCardChromeSubbar: () => cardChromeSubbarOn, // 임시 이름 (Lane P7CHROME-A)
    setCardChromeSubbar, // 임시 이름 (Lane P7CHROME-A)
    isPartialSyncEnabled: () => partialSyncEnabled, // 임시 이름 (Lane PERFCHROME)
    setPartialSyncEnabled, // 임시 이름 (Lane PERFCHROME)
    setSyncPartner: (partner) => {
      syncPartner = partner || null;
      prevOccSnapshot = null;
      markOccDirty();
      occCacheEpoch += 1;
    }, // 임시 이름: Lane PERF + PERFOCC
    scheduleSync,
    syncSelectionAttrs, // 임시 이름 (Lane M9)
    scheduleCameraSync, // 임시 이름: Lane PERF
    scheduleDirtyCardSync, // 임시 이름 (Lane PERFOCC): 개별 카드 변경 시 pendingFullSync 없이 부분 dirty 동기화 예약
    syncCameraNow, // 임시 이름 (Lane SAMEFRAME)
    isCameraSynced, // 임시 이름 (Lane SAMEFRAME)
    getKnownClientRect, // 임시 이름 (Lane EDGEDOTS)
    syncNow: () => flushSync(true),
    getItemForCard: (cardId) => entries.get(cardId)?.item || null,
    getEntryCount: () => entries.size,
    isPendingRaf: () => Boolean(rafId),
    isPendingCameraSettle: () => cameraSettleTimerId !== null, // 임시 이름 (Lane R6CACHE)
    destroy,
  };
}
