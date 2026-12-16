/**
 * EGDeskWheelByInput.sys.mjs
 *
 * 임시 이름 (레인 WHEELDEV, 2026-12-15): 이 파일 이름과 여기서 새로 만든 식별자(플래그·pref·능력 키·함수 이름)는 모두
 * 임시 이름이며 제품 이름으로 승인되지 않았다.
 *
 * 입력 종류로 데스크 휠을 가른다. Firefox(161, 순정 바이너리 + uc.js)는 WheelEvent 에 손가락 수를 주지 않는다.
 * 트랙패드 2손가락·매직 마우스는 정밀(픽셀, DOM_DELTA_PIXEL) 휠로, 일반 마우스 휠은 줄(DOM_DELTA_LINE) 휠로 온다.
 *   - 정밀(PIXEL) 휠        → 캔버스 이동 (uc.js 라우터가 panCanvasByWheel 로 처리)
 *   - 줄(LINE)·쪽(PAGE) 휠  → 요소 스크롤만 (아래 pickWheelScrollTarget 이 고른 대상)
 *   - Ctrl/⌘ 휠(핀치 포함) → 지금 경로 그대로 (이 모듈은 관여하지 않음)
 * 매직 마우스·정밀 휠 마우스도 PIXEL 로 와서 캔버스 이동이 된다(알려진 절충).
 *
 * 이 모듈은 DOM 을 직접 찾지 않는다. 카드 찾기·스타일 읽기·주 스크롤 상자 찾기는 모두 주입받는다
 * (가짜 DOM 시험, 그리고 3손가락 드래그 레인 WHEEL3F 의 같은 규칙과 Main 이 병합 때 합칠 수 있게).
 * 라이브 브리지·프로필·페이지 내용에는 닿지 않는다.
 */

export const WHEEL_BY_INPUT_FLAG = 'EGDESK_WHEEL_BY_INPUT'; // 임시 이름 (env, 기본 꺼짐, 'on' 일 때만)
export const WHEEL_BY_INPUT_CAPABILITY = 'wheelByInput'; // 임시 이름 (브리지 능력 키)
export const WHEEL_BY_INPUT_PREF = 'egdesk.wheelByInput'; // 임시 이름 (pref, 기본 꺼짐, 'on' 일 때만)

export const DOM_DELTA_PIXEL = 0;
export const DOM_DELTA_LINE = 1;
export const DOM_DELTA_PAGE = 2;

// 줄 한 칸 = 20px: 스크롤 레일(normalizeRailWheelDeltaY)·BARWHEEL(forwardChromeBarWheelToCardBody)과 같은 값.
export const LINE_SCROLL_PX = 20;
// 쪽 한 칸 = 보이는 높이 × 0.72 (최소 120px): 레일의 RAIL_STEP_RATIO 와 같은 값.
export const PAGE_SCROLL_RATIO = 0.72;
// Browser 카드 페이지는 1440px 논리 화면이라 레일·BARWHEEL 처럼 1.35배로 보낸다.
export const BROWSER_SCROLL_SCALE = 1.35;
// 스크롤할 곳이 있다고 볼 최소 넘침(px): 레일의 SCROLL_OVERFLOW_EPSILON 과 같은 값.
export const SCROLL_OVERFLOW_EPSILON = 4;

/** 능력 키(브리지 env EGDESK_WHEEL_BY_INPUT === 'on')가 정확히 true 일 때만 켜짐. */
export function isWheelByInputCapEnabled(bridgeState) {
  return bridgeState?.capabilities?.[WHEEL_BY_INPUT_CAPABILITY] === true;
}

/** pref 값이 'on'(앞뒤 공백·대소문자 무시)일 때만 켜짐. 그 밖의 값('1', 'true', true 포함)은 꺼짐. */
export function isWheelByInputPrefValueOn(value) {
  return typeof value === 'string' && value.trim().toLowerCase() === 'on';
}

/** deltaMode 숫자 → 입력 종류. 0·모름 = 'pixel', 1 = 'line', 2 = 'page'. */
export function wheelInputKind(deltaMode) {
  if (deltaMode === DOM_DELTA_LINE) return 'line';
  if (deltaMode === DOM_DELTA_PAGE) return 'page';
  return 'pixel';
}

function finiteOrZero(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'symbol') return 0;
  try {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}

function safeReadProp(obj, key) {
  try { return obj?.[key]; } catch { return undefined; }
}

/**
 * 줄·쪽 휠의 스크롤 축과 원래 양. Shift = 가로(기본 의미): macOS 는 이미 deltaX 로 주고, 다른 OS 는 deltaY 로 줄 수 있어
 * deltaX 가 0 이면 deltaY 를 가로 양으로 쓴다. Shift 가 없으면 큰 쪽 축(같으면 세로).
 */
export function wheelScrollAxis(ev) {
  const dx = finiteOrZero(safeReadProp(ev, 'deltaX'));
  const dy = finiteOrZero(safeReadProp(ev, 'deltaY'));
  if (safeReadProp(ev, 'shiftKey')) return { axis: 'x', raw: dx || dy };
  if (Math.abs(dx) > Math.abs(dy)) return { axis: 'x', raw: dx };
  return { axis: 'y', raw: dy };
}

/** 원래 양(raw) → 픽셀. 줄 = 20px, 쪽 = max(120, 보이는 크기 × 0.72), 픽셀 = 그대로. */
export function wheelDeltaPixels(raw, deltaMode, pageSize = 0) {
  const value = finiteOrZero(raw);
  let out = value;
  if (deltaMode === DOM_DELTA_LINE) out = value * LINE_SCROLL_PX;
  else if (deltaMode === DOM_DELTA_PAGE) {
    const page = finiteOrZero(pageSize);
    out = value * Math.max(120, (page > 0 ? page : 360) * PAGE_SCROLL_RATIO);
  }
  return Number.isFinite(out) ? out : 0;
}

function axisKeys(axis) {
  return axis === 'x'
    ? { pos: 'scrollLeft', size: 'scrollWidth', client: 'clientWidth', overflow: 'overflowX' }
    : { pos: 'scrollTop', size: 'scrollHeight', client: 'clientHeight', overflow: 'overflowY' };
}

/** 이 요소가 그 축으로 스크롤 상자인가(넘침 + overflow auto/scroll/overlay, textarea 는 overflow 무관). */
export function isScrollableOnAxis(node, axis = 'y', getComputedStyleFn = null) {
  if (!node || typeof node !== 'object') return false;
  const keys = axisKeys(axis);
  const client = finiteOrZero(safeReadProp(node, keys.client));
  const size = finiteOrZero(safeReadProp(node, keys.size));
  const diff = size - client;
  if (client <= 0 || !Number.isFinite(diff) || diff <= SCROLL_OVERFLOW_EPSILON) return false;
  if (typeof getComputedStyleFn === 'function') {
    try {
      const st = getComputedStyleFn(node);
      if (st?.display === 'none' || st?.visibility === 'hidden') return false;
      const ov = st?.[keys.overflow] || '';
      if (ov && ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay' && safeReadProp(node, 'localName') !== 'textarea') return false;
    } catch {}
  }
  return true;
}

/** 그 축·방향(sign: 양수 = 아래/오른쪽, 음수 = 위/왼쪽, 0 = 상관없음)으로 아직 움직일 수 있는가. */
export function canScrollToward(node, axis = 'y', sign = 0) {
  if (!node || typeof node !== 'object') return false;
  const keys = axisKeys(axis);
  const client = Math.max(0, finiteOrZero(safeReadProp(node, keys.client)));
  const size = Math.max(0, finiteOrZero(safeReadProp(node, keys.size)));
  const max = Math.max(0, size - client);
  if (!Number.isFinite(max)) return false;
  const pos = finiteOrZero(safeReadProp(node, keys.pos));
  if (sign > 0) return pos < max - 0.5;
  if (sign < 0) return pos > 0.5;
  return max > SCROLL_OVERFLOW_EPSILON;
}

function safeContains(parent, child) {
  if (!parent || typeof parent.contains !== 'function') return false;
  try { return !!parent.contains(child); } catch { return false; }
}

/** 포인터 아래 요소에서 카드 뿌리까지 올라가며, 그 축·방향으로 더 스크롤할 수 있는 가장 가까운 조상(카드 밖으로는 안 나감). */
export function nearestScrollableAncestor(target, card, axis = 'y', sign = 0, getComputedStyleFn = null) {
  if (!target || !card) return null;
  if (typeof card.contains === 'function' && !safeContains(card, target)) return null; // 카드 밖 요소(화면 고정 크롬 바 등)에서는 조상을 찾지 않는다
  const visited = new Set();
  for (let node = target, guard = 0; node && guard < 256; guard += 1) {
    if (visited.has(node)) break;
    visited.add(node);
    if (isScrollableOnAxis(node, axis, getComputedStyleFn) && canScrollToward(node, axis, sign)) return node;
    if (node === card) break;
    let next = null;
    try { next = node.parentNode || node.parent || null; } catch { break; }
    node = next;
  }
  return null;
}

/**
 * 임시 이름: pickWheelScrollTarget — '어느 요소를 스크롤할까' 규칙 하나. 줄 휠(WHEELDEV)과 3손가락 드래그(WHEEL3F)가 같은 규칙을 쓴다.
 * Main 이 병합 때 WHEEL3F 의 같은 함수와 합칠 수 있게 DOM 접근은 모두 deps 로 주입받는다.
 *
 * 규칙
 *  (a) 포인터가 카드 위(카드 본문·머리줄·그 카드의 화면 고정 크롬 바 포함): 포인터 아래에서 그 방향으로 스크롤할 수 있는
 *      가장 가까운 조상(카드 안), 없으면 그 카드의 주 스크롤 상자(레일과 같은 findPrimaryScrollableElement).
 *  (b) 포인터가 카드 밖(빈 캔버스, 데스크 크롬, 레일): 활성 카드의 주 스크롤 상자. 활성 카드가 없으면 아무것도 안 함.
 *  - Browser 카드: 포인터가 페이지(<browser>) 위면 'browser-native'(페이지가 스스로 스크롤), 그 밖(클릭 방패·머리줄·크롬 바·
 *    카드 밖에서 활성 카드)은 'browser-actor'(레일과 같은 액터 경로, 세로만).
 *  - Terminal 카드: 포인터가 터미널 프레임 위면 'terminal-native'(xterm 이 스스로), 그 밖은 deps.terminalScroller(card).
 *  - 에이전트가 잡은 카드(lease 'agent')는 사람 입력으로 스크롤하지 않는다: 'none'.
 *
 * 돌려주는 값: { kind: 'element', node, card, hovered } | { kind: 'browser-native' | 'browser-actor' | 'terminal-native', card, hovered }
 *            | { kind: 'none', card, hovered, reason }
 */
export function pickWheelScrollTarget(input = {}, deps = {}) {
  const { target = null, axis = 'y', sign = 0, activeCard = null } = input && typeof input === 'object' ? input : {};
  const d = deps && typeof deps === 'object' ? deps : {};
  const cardOf = typeof d.cardOf === 'function' ? d.cardOf : (node) => node?.closest?.('.egd-canvas-card') || null;
  const isBrowserCard = typeof d.isBrowserCard === 'function' ? d.isBrowserCard : (card) => !!card?.classList?.contains?.('egd-browser-card');
  const isTerminalCard = typeof d.isTerminalCard === 'function' ? d.isTerminalCard : (card) => !!card?.classList?.contains?.('egd-terminal-card');
  const isBrowserPage = typeof d.isBrowserPage === 'function' ? d.isBrowserPage : (node, card) => !!node && node.localName === 'browser' && safeContains(card, node);
  const isTerminalFrame = typeof d.isTerminalFrame === 'function' ? d.isTerminalFrame : (node, card) => !!node && node.localName === 'iframe' && safeContains(card, node);
  const isAgentLeased = typeof d.isAgentLeased === 'function' ? d.isAgentLeased : (card) => card?.dataset?.egdCardLease === 'agent';
  const getComputedStyleFn = typeof d.getComputedStyle === 'function' ? d.getComputedStyle : null;
  const findPrimaryScrollableElement = typeof d.findPrimaryScrollableElement === 'function' ? d.findPrimaryScrollableElement : null;
  const terminalScroller = typeof d.terminalScroller === 'function' ? d.terminalScroller : null;
  const safeCall = (fn, ...args) => { try { return Boolean(fn(...args)); } catch { return false; } };

  let hoveredCard = null;
  try { hoveredCard = target ? cardOf(target) : null; } catch { hoveredCard = null; }
  const card = hoveredCard || activeCard || null;
  const hovered = !!hoveredCard;
  if (!card) return { kind: 'none', card: null, hovered: false, reason: 'no-active-card' };
  if (safeCall(isAgentLeased, card)) return { kind: 'none', card, hovered, reason: 'agent-lease' };
  if (safeCall(isBrowserCard, card)) {
    if (hovered && safeCall(isBrowserPage, target, card)) return { kind: 'browser-native', card, hovered };
    if (axis !== 'y') return { kind: 'none', card, hovered, reason: 'browser-actor-vertical-only' };
    return { kind: 'browser-actor', card, hovered };
  }
  if (safeCall(isTerminalCard, card)) {
    if (hovered && safeCall(isTerminalFrame, target, card)) return { kind: 'terminal-native', card, hovered };
    let node = null;
    try { node = terminalScroller ? terminalScroller(card) : null; } catch { node = null; }
    if (node && isScrollableOnAxis(node, axis, null)) return { kind: 'element', node, card, hovered };
    return { kind: 'none', card, hovered, reason: 'terminal-no-scroller' };
  }
  if (hovered) {
    const near = nearestScrollableAncestor(target, card, axis, sign, getComputedStyleFn);
    if (near) return { kind: 'element', node: near, card, hovered, nearest: true };
  }
  let primary = null;
  try { primary = findPrimaryScrollableElement ? findPrimaryScrollableElement(card, getComputedStyleFn) : null; } catch { primary = null; }
  if (primary && (axis === 'y' || isScrollableOnAxis(primary, axis, getComputedStyleFn))) {
    return { kind: 'element', node: primary, card, hovered, nearest: false };
  }
  return { kind: 'none', card, hovered, reason: 'no-scroller' };
}

/** 고른 요소를 그 축으로 deltaPx 만큼 즉시 스크롤(0..최대 사이로 자름). 실제로 움직인 전/후 값을 돌려준다. */
export function applyElementScroll(node, axis, deltaPx) {
  if (!node || typeof node !== 'object') return { moved: false, before: 0, after: 0, max: 0 };
  const keys = axisKeys(axis);
  const client = Math.max(0, finiteOrZero(safeReadProp(node, keys.client)));
  const size = Math.max(0, finiteOrZero(safeReadProp(node, keys.size)));
  const rawMax = Math.max(0, size - client);
  if (!Number.isFinite(rawMax)) return { moved: false, before: 0, after: 0, max: 0 };
  const max = rawMax;
  const before = finiteOrZero(safeReadProp(node, keys.pos));
  const delta = finiteOrZero(deltaPx);
  const rawNext = before + delta;
  const clamped = Number.isFinite(rawNext) ? Math.round(rawNext) : (delta > 0 ? max : 0);
  const after = Math.max(0, Math.min(max, Number.isFinite(clamped) ? clamped : before));
  if (after !== before) {
    try { node[keys.pos] = after; } catch { return { moved: false, before, after: before, max }; }
  }
  return { moved: after !== before, before, after, max };
}

/** 보이는 크기(쪽 휠 한 칸 계산용). */
export function visibleSize(node, axis) {
  return Math.max(0, finiteOrZero(safeReadProp(node, axisKeys(axis).client)));
}

/**
 * Browser 카드 액터 경로(EGDeskCardScroll:Scroll, mode 'by')로 보낼 양을 카드마다 모아 한 번에 하나씩 보낸다
 * (레일의 flushBrowserWheelDelta·BARWHEEL 의 chromeBarWheelBrowserPending 과 같은 방식).
 */
export function createBrowserScrollQueue(drive) {
  const pending = new WeakMap();
  const flush = (card) => {
    const slot = pending.get(card);
    if (!slot || slot.inFlight || !slot.delta || !Number.isFinite(slot.delta)) return;
    const value = slot.delta;
    slot.delta = 0;
    slot.inFlight = true;
    let sent;
    try { sent = typeof drive === 'function' ? drive(card, { mode: 'by', value }) : null; } catch { sent = null; }
    Promise.resolve(sent).catch(() => null).then(() => {
      slot.inFlight = false;
      let connected = true;
      try { connected = card?.isConnected !== false; } catch { connected = false; }
      if (!connected) { slot.delta = 0; return; }
      if (slot.delta && Number.isFinite(slot.delta)) flush(card);
      else slot.delta = 0;
    });
  };
  return {
    add(card, delta) {
      if (!card || typeof card !== 'object') return false;
      const rawDelta = finiteOrZero(delta);
      const value = Math.round(rawDelta);
      if (!value || !Number.isFinite(value)) return false;
      const slot = pending.get(card) || { delta: 0, inFlight: false };
      pending.set(card, slot);
      const sum = slot.delta + value;
      slot.delta = Number.isFinite(sum) ? sum : (sum > 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER);
      flush(card);
      return true;
    },
    pendingFor(card) {
      if (!card || typeof card !== 'object') return null;
      const slot = pending.get(card);
      return slot ? { delta: slot.delta, inFlight: slot.inFlight } : null;
    },
  };
}
