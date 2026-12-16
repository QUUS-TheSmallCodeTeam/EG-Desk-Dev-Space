// W15 (flag EGDESK_ZOOM_TILE_AND_RAIL_CRAFT, capability zoomTileAndRailCraft, default off):
// Pure logic for four craft improvements behind the default-off flag:
// 1. 20% zoom landmark tile readability:
//    - Narrow chat tiles keep a latest conversation summary line instead of collapsing to title only.
//    - Settings / generic tile snippets normalize whitespace across element boundaries.
// 2. 35% zoom memo tile content preview:
//    - Shows 1-2 quiet body outline lines while enforcing sensitive protection rules.
// 3. Left rail single-line ellipsis styling (paired CSS under .egd-zoom-tile-rail-craft).
// 4. Stale pending memo distinction:
//    - Separates actively running memo asks from stale prior pending asks so aged waits
//      never masquerade as live "정리 중" progress.
// Pure ES module: no DOM global assumptions, no built-in instanceof checks (cross-realm safe).

export const ZOOM_TILE_AND_RAIL_CRAFT_CAPABILITY = 'zoomTileAndRailCraft';
export const ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS = 'egd-zoom-tile-rail-craft';
export const ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR = 'data-egd-zoom-tile-rail-craft';

// Pending memo asks older than this without an actively running run are treated as stale waits.
export const STALE_MEMO_ASK_MS = 15 * 60 * 1000;

// Single frozen copy constant for all W15 user-facing strings.
export const ZOOM_TILE_AND_RAIL_CRAFT_COPY = Object.freeze({
  memoProtected: '보호된 메모',
  memoStaleWait: '이전 질문 대기',
  memoStaleAria: '실행 중이 아닌 이전 메모 질문',
});

export const MEMO_RUN_LIVE_STATUSES = Object.freeze([
  'running',
  'inProgress',
  'queued',
  'starting',
  'stopping',
  'submitting',
]);

export const MEMO_RUN_ENDED_STATUSES = Object.freeze([
  'completed',
  'failed',
  'interrupted',
  'cancelled',
  'blocked',
  'unavailable',
]);

const SECRET_KEY_NAME_RE = /(?:PASS(?:WORD|WD)?|SECRET|TOKEN|API[-_]?KEY|ACCESS[-_]?KEY|PRIVATE[-_]?KEY|AUTH)/i;
const SECRET_KEY_ASSIGN_RE = /\b([A-Za-z0-9_-]+)(["']?[ \t]*[=:][ \t]*)/g;
const SECRET_VALUE_STICKY_RE = /"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]+/y;
const BEARER_TOKEN_RE = /\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const PEM_PRIVATE_KEY_RE = /-----BEGIN[ \t]+(?:[A-Z0-9]+[ \t]+)*PRIVATE KEY(?:[ \t]+BLOCK)?-----/i;
const HIGH_ENTROPY_PREFIX_RE = /\b(?:sk-[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,})\b/g;
const BIDI_AND_CONTROL_RE = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const MAX_TEXT_EXTRACT_DEPTH = 64;

function stripLoneSurrogates(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += str[i] + str[i + 1];
        i += 1;
      }
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue;
    out += str[i];
  }
  return out;
}

function safeString(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'symbol') return '';
  try { return String(value); } catch { return ''; }
}

function safeFiniteNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'symbol') return NaN;
  if (typeof value === 'string' && value.trim() === '') return NaN;
  try {
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  } catch { return NaN; }
}

function redactSecretAssignments(raw) {
  if (!/[=:]/.test(raw)) return raw;
  SECRET_KEY_ASSIGN_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  for (let m = SECRET_KEY_ASSIGN_RE.exec(raw); m; m = SECRET_KEY_ASSIGN_RE.exec(raw)) {
    if (m.index < cursor) continue;
    if (!SECRET_KEY_NAME_RE.test(m[1])) continue;
    const valStart = m.index + m[0].length;
    SECRET_VALUE_STICKY_RE.lastIndex = valStart;
    const vm = SECRET_VALUE_STICKY_RE.exec(raw);
    if (!vm) continue;
    out += `${raw.slice(cursor, valStart)}***`;
    cursor = SECRET_VALUE_STICKY_RE.lastIndex;
    SECRET_KEY_ASSIGN_RE.lastIndex = cursor;
  }
  return cursor === 0 ? raw : out + raw.slice(cursor);
}

export function zoomTileAndRailCraftEnabled(bridgeState) {
  return bridgeState?.capabilities?.[ZOOM_TILE_AND_RAIL_CRAFT_CAPABILITY] === true;
}

export function applyZoomTileAndRailCraftClass(rootEl, enabled) {
  try {
    if (!rootEl?.classList) return false;
    const on = enabled === true;
    const hasClass = rootEl.classList.contains?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS) === true;
    const hasAttr = rootEl.getAttribute?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR) === '1';
    if (on) {
      if (!hasClass) rootEl.classList.add?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS);
      if (!hasAttr) rootEl.setAttribute?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR, '1');
      return true;
    }
    if (hasClass) rootEl.classList.remove?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_CLASS);
    if (hasAttr) rootEl.removeAttribute?.(ZOOM_TILE_AND_RAIL_CRAFT_ROOT_ATTR);
    return false;
  } catch {
    return false;
  }
}

export function craftTrimLine(value, maxChars = 76) {
  const limit = Number.isFinite(maxChars) ? Math.floor(maxChars) : 76;
  if (limit <= 0) return '';
  const clean = stripLoneSurrogates(safeString(value))
    .replace(BIDI_AND_CONTROL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  if (chars.length <= limit) return clean;
  if (limit === 1) return '\u2026';
  return `${chars.slice(0, limit - 1).join('').trimEnd()}\u2026`;
}

export function redactSensitiveInlineText(value) {
  const raw = safeString(value);
  if (!raw) return '';
  if (PEM_PRIVATE_KEY_RE.test(raw)) return ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected;
  return redactSecretAssignments(raw)
    .replace(BEARER_TOKEN_RE, '$1***')
    .replace(HIGH_ENTROPY_PREFIX_RE, '***');
}

function hasTruthySensitivityAttr(node, datasetKey, attrName) {
  if (!node || typeof node !== 'object') return false;
  try {
    if (node.dataset && Object.prototype.hasOwnProperty.call(node.dataset, datasetKey)) {
      if (String(node.dataset[datasetKey]).toLowerCase() !== 'false') return true;
    }
  } catch { return true; }
  try {
    const getAttr = typeof node.getAttribute === 'function' ? name => node.getAttribute(name) : null;
    if (getAttr) {
      const val = getAttr(attrName);
      if (val !== null && val !== undefined && String(val).toLowerCase() !== 'false') return true;
    } else if (typeof node.hasAttribute === 'function' && node.hasAttribute(attrName) === true) {
      return true;
    }
  } catch { return true; }
  return false;
}

function isHiddenOrPrivateNode(node, { ignoreAriaHidden = false } = {}) {
  if (!node || typeof node !== 'object') return false;
  try {
    if (node.hidden === true) return true;
    if (hasTruthySensitivityAttr(node, 'private', 'data-private')) return true;
    if (hasTruthySensitivityAttr(node, 'sensitive', 'data-sensitive')) return true;
    if (node.dataset) {
      if (node.dataset.egdExcluded === 'true' || node.dataset.egdLandmarkSensitive === 'true') return true;
      if (node.dataset.codexRole === 'auth') return true;
    }
    const getAttr = typeof node.getAttribute === 'function' ? name => node.getAttribute(name) : null;
    if (getAttr) {
      const hiddenAttr = getAttr('hidden');
      if (hiddenAttr !== null && hiddenAttr !== undefined) return true;
      if (!ignoreAriaHidden && getAttr('aria-hidden') === 'true') return true;
      if (getAttr('data-egd-excluded') === 'true' || getAttr('data-egd-landmark-sensitive') === 'true') return true;
      if (getAttr('data-codex-role') === 'auth') return true;
      if (String(getAttr('type') || '').toLowerCase() === 'password') return true;
    }
    if (String(node.type || '').toLowerCase() === 'password') return true;
    const style = node.style;
    if (style) {
      const display = String(style.display || '').trim().toLowerCase();
      const visibility = String(style.visibility || '').trim().toLowerCase();
      if (display === 'none' || visibility === 'hidden') return true;
    }
    const tag = String(node.tagName || node.nodeName || node.tag || '').toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return true;
    return false;
  } catch {
    return true;
  }
}

function childListOf(node) {
  try {
    if (node?.childNodes && typeof node.childNodes.length === 'number' && node.childNodes.length > 0) {
      return Array.from(node.childNodes);
    }
    if (Array.isArray(node?.children) && node.children.length > 0) {
      return node.children;
    }
  } catch {}
  return [];
}

/**
 * Normalizes text across DOM element boundaries so sibling labels such as
 * <div>상세 설정</div><button>계정</button><button>Agent</button>
 * become "상세 설정 계정 Agent" instead of "상세 설정계정Agent".
 * Skips hidden, aria-hidden, script/style, password, and [data-private] subtrees.
 */
export function extractNormalizedElementText(rootNode, opts = {}) {
  if (!rootNode) return '';
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const maxLength = Number.isFinite(safeOpts.maxLength) ? Math.floor(safeOpts.maxLength) : 320;
  if (typeof rootNode === 'string') {
    return craftTrimLine(redactSensitiveInlineText(rootNode), maxLength);
  }
  const tokens = [];
  const visited = new Set();
  let charBudget = Math.max(64, maxLength * 2);

  const visit = (node, isRoot = false, depth = 0) => {
    if (!node || charBudget <= 0 || depth > MAX_TEXT_EXTRACT_DEPTH) return;
    if (typeof node === 'string') {
      const piece = node.replace(/\s+/g, ' ').trim();
      if (piece) {
        tokens.push(piece);
        charBudget -= piece.length + 1;
      }
      return;
    }
    if (typeof node === 'object') {
      if (visited.has(node)) return;
      visited.add(node);
    }
    let nodeType;
    try { nodeType = node.nodeType; } catch { return; }
    if (nodeType === 3) {
      let rawText = '';
      try { rawText = safeString(node.nodeValue ?? node.data ?? node.textContent ?? ''); } catch { return; }
      const piece = rawText.replace(/\s+/g, ' ').trim();
      if (piece) {
        tokens.push(piece);
        charBudget -= piece.length + 1;
      }
      return;
    }
    if (isHiddenOrPrivateNode(node, { ignoreAriaHidden: isRoot })) return;
    const kids = childListOf(node);
    if (kids.length > 0) {
      for (const child of kids) {
        visit(child, false, depth + 1);
        if (charBudget <= 0) break;
      }
      return;
    }
    let leaf = '';
    try {
      leaf = typeof node.text === 'string'
        ? node.text
        : typeof node.textContent === 'string'
          ? node.textContent
          : '';
    } catch { return; }
    const piece = leaf.replace(/\s+/g, ' ').trim();
    if (piece) {
      tokens.push(piece);
      charBudget -= piece.length + 1;
    }
  };

  visit(rootNode, true, 0);
  if (!tokens.length) return '';
  const joined = tokens.join(' ').replace(/\s+([,.;:!?])/g, '$1');
  return craftTrimLine(redactSensitiveInlineText(joined), maxLength);
}

/**
 * 20% zoom narrow chat tile: keep the latest conversation summary line even when
 * width < 96px drops W6 into layoutMode === 'compact' (never on 'marker').
 */
export function shouldRenderCompactChatSummary(opts = {}) {
  const { model, layoutMode, height } = opts && typeof opts === 'object' ? opts : {};
  if (model?.kind !== 'chat') return false;
  if (layoutMode !== 'compact') return false;
  if (Number.isFinite(height) && height < 44) return false;
  return true;
}

export function shouldRenderCompactChatBubbles(opts = {}) {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  if (!shouldRenderCompactChatSummary(safeOpts)) return false;
  return Number.isFinite(safeOpts.height) && safeOpts.height >= 96;
}

/**
 * 35% zoom memo tile: compute how many body preview lines fit cleanly in compact mode.
 * Returns 0 if the tile is too small to show any preview line cleanly.
 */
export function compactMemoPreviewLineLimit(opts = {}) {
  const { height } = opts && typeof opts === 'object' ? opts : {};
  if (!Number.isFinite(height)) return 1;
  if (height >= 54) return 2;
  if (height >= 36) return 1;
  return 0;
}

export function sanitizeMemoPreviewLines(text = '', opts = {}) {
  const { sensitive = false, maxLines = 2, maxChars = 72 } = opts && typeof opts === 'object' ? opts : {};
  if (sensitive === true) {
    return {
      sensitive: true,
      empty: false,
      lines: [ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected],
    };
  }
  const raw = safeString(text).replace(/\r\n?/g, '\n');
  if (!raw.trim()) {
    return { sensitive: false, empty: true, lines: [] };
  }
  if (PEM_PRIVATE_KEY_RE.test(raw)) {
    return {
      sensitive: true,
      empty: false,
      lines: [ZOOM_TILE_AND_RAIL_CRAFT_COPY.memoProtected],
    };
  }
  const cleanLines = raw
    .split('\n')
    .map(line => craftTrimLine(redactSensitiveInlineText(line), maxChars))
    .filter(Boolean);
  if (!cleanLines.length) {
    return { sensitive: false, empty: true, lines: [] };
  }
  const lineLimit = Number.isFinite(maxLines) ? Math.max(0, Math.floor(maxLines)) : 2;
  if (lineLimit === 0) {
    return { sensitive: false, empty: false, lines: [] };
  }
  if (cleanLines.length === 1 && lineLimit >= 2) {
    const sentences = cleanLines[0]
      .split(/(?<=[.!?])\s+/)
      .map(s => craftTrimLine(s, maxChars))
      .filter(Boolean);
    if (sentences.length >= 2) {
      return { sensitive: false, empty: false, lines: sentences.slice(0, lineLimit) };
    }
  }
  return { sensitive: false, empty: false, lines: cleanLines.slice(0, lineLimit) };
}

function collectRunList(runs) {
  if (!runs || typeof runs !== 'object') return [];
  if (Array.isArray(runs)) return runs.filter(item => item && typeof item === 'object');
  const out = [];
  for (const key of Object.keys(runs)) {
    const val = runs[key];
    if (val && typeof val === 'object') out.push(val);
  }
  return out;
}

function isLiveRunRecord(run) {
  if (!run || typeof run !== 'object') return false;
  const status = String(run.status || '');
  if (run.error?.code === 'RUNTIME_LOST' || MEMO_RUN_ENDED_STATUSES.includes(status)) return false;
  return MEMO_RUN_LIVE_STATUSES.includes(status) || run.busy === true;
}

function isEndedRunRecord(run) {
  if (!run || typeof run !== 'object') return false;
  const status = String(run.status || '');
  return run.error?.code === 'RUNTIME_LOST' || MEMO_RUN_ENDED_STATUSES.includes(status);
}

function findMatchingMemoRun(ask, runList) {
  if (!ask || !runList.length) return null;
  if (ask.requestId) {
    const byReq = runList.find(run => run.requestId === ask.requestId);
    if (byReq) return byReq;
  }
  if (!ask.requestId && ask.threadId) {
    const byLiveThread = runList.find(run =>
      (run.localThreadId === ask.threadId || run.conversationId === ask.threadId) && isLiveRunRecord(run));
    if (byLiveThread) return byLiveThread;
  }
  return null;
}

/**
 * Classifies a pending memo ask as actively running ('active') vs stale/prior wait ('stale').
 * Prevents multi-day aged pending memo asks (e.g. "3일째") with no live run from showing
 * real-time "메모 답 정리 중" / live progress indicators.
 */
export function classifyPendingMemoAsk(ask, opts = {}) {
  const {
    runs = null,
    sending = false,
    reserved = false,
    connected = true,
    now = Date.now(),
    staleAfterMs = STALE_MEMO_ASK_MS,
  } = opts && typeof opts === 'object' ? opts : {};
  if (!ask || typeof ask !== 'object') return { state: 'stale', reason: 'invalid' };
  if (sending === true || reserved === true) return { state: 'active', reason: 'sending' };

  try {
    const runList = collectRunList(runs);
    const matching = findMatchingMemoRun(ask, runList);
    if (matching) {
      if (isEndedRunRecord(matching)) return { state: 'stale', reason: 'run-ended' };
      if (isLiveRunRecord(matching)) {
        if (connected === false || matching.stopUnconfirmed === true) {
          return { state: 'stale', reason: 'disconnected' };
        }
        return { state: 'active', reason: 'live-run' };
      }
    }

    if (connected === false) return { state: 'stale', reason: 'disconnected' };

    const askedAt = safeFiniteNumber(ask.askedAt);
    const threshold = Number.isFinite(staleAfterMs) && staleAfterMs >= 0 ? staleAfterMs : STALE_MEMO_ASK_MS;
    if (Number.isFinite(askedAt) && askedAt > 0 && Number.isFinite(now)) {
      const elapsed = Math.max(0, now - askedAt);
      if (elapsed >= threshold) return { state: 'stale', reason: 'aged-out' };
      return { state: 'active', reason: 'recent-pending' };
    }
  } catch {
    return { state: 'stale', reason: 'invalid' };
  }

  return { state: 'stale', reason: 'no-active-run' };
}

export function partitionPendingMemoAsks(pending = [], ctx = {}) {
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  const list = Array.isArray(pending) ? pending : [];
  const active = [];
  const stale = [];
  const byAskId = Object.create(null);
  const reservedThreads = safeCtx.reservedThreads || null;
  for (const ask of list) {
    let reserved = false;
    try {
      reserved = Boolean(
        safeCtx.reserved === true
        || (ask?.threadId && reservedThreads && typeof reservedThreads.has === 'function' && reservedThreads.has(ask.threadId))
        || (ask?.threadId && Array.isArray(reservedThreads) && reservedThreads.includes(ask.threadId)),
      );
    } catch { reserved = false; }
    const info = classifyPendingMemoAsk(ask, { ...safeCtx, reserved });
    let askId = null;
    try { askId = ask?.askId; } catch {}
    if (typeof askId === 'string' && askId) byAskId[askId] = info;
    if (info.state === 'active') active.push(ask);
    else stale.push(ask);
  }
  return { active, stale, byAskId };
}

// Wave 3-A: Zoom-out usable card controls (video 00:31-01:03).
// Below ZOOM_OUT_CONTROL_THRESHOLD (< 0.65), card headers and traffic lights shrink
// past comfortable pointer reach; inverse-zoom compensation keeps the floating
// hover action bar screen-readable and clickable.
export const ZOOM_OUT_CONTROL_THRESHOLD = 0.65;
export const ZOOM_OUT_CONTROL_MIN_SCALE = 1;
export const ZOOM_OUT_CONTROL_MAX_SCALE = 2.2;

export const ZOOM_OUT_CONTROL_ACTION_COPY = Object.freeze({
  focus: '집중 보기',
  sideDock: '사이드 고정',
  close: '닫기',
});

export const ZOOM_OUT_CONTROL_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'focus',
    label: ZOOM_OUT_CONTROL_ACTION_COPY.focus,
    ariaLabel: ZOOM_OUT_CONTROL_ACTION_COPY.focus,
    icon: 'maximize',
    testid: 'zoom-out-action-focus',
    tone: 'default',
  }),
  Object.freeze({
    id: 'side-dock',
    label: ZOOM_OUT_CONTROL_ACTION_COPY.sideDock,
    ariaLabel: ZOOM_OUT_CONTROL_ACTION_COPY.sideDock,
    icon: 'side-dock',
    testid: 'zoom-out-action-side-dock',
    tone: 'default',
  }),
  Object.freeze({
    id: 'close',
    label: ZOOM_OUT_CONTROL_ACTION_COPY.close,
    ariaLabel: ZOOM_OUT_CONTROL_ACTION_COPY.close,
    icon: 'close',
    testid: 'zoom-out-action-close',
    tone: 'danger',
  }),
]);

/**
 * Computes an inverse-zoom compensation scale factor for zoomed-out card controls.
 * - zoom >= threshold (default 0.65) or invalid/non-positive zoom: returns minScale (1).
 * - zoom < threshold: returns 1 / zoom clamped to [minScale, maxScale] ([1, 2.2]).
 */
export function computeZoomOutControlScale(zoom, opts = {}) {
  const {
    threshold = ZOOM_OUT_CONTROL_THRESHOLD,
    minScale = ZOOM_OUT_CONTROL_MIN_SCALE,
    maxScale = ZOOM_OUT_CONTROL_MAX_SCALE,
  } = opts && typeof opts === 'object' ? opts : {};
  const z = safeFiniteNumber(zoom);
  const parsedMin = safeFiniteNumber(minScale);
  const parsedMax = safeFiniteNumber(maxScale);
  const parsedThreshold = safeFiniteNumber(threshold);
  const lo = Number.isFinite(parsedMin) && parsedMin > 0 ? parsedMin : ZOOM_OUT_CONTROL_MIN_SCALE;
  const hi = Number.isFinite(parsedMax) && parsedMax >= lo ? parsedMax : Math.max(lo, ZOOM_OUT_CONTROL_MAX_SCALE);
  const cutoff = Number.isFinite(parsedThreshold) && parsedThreshold > 0 ? parsedThreshold : ZOOM_OUT_CONTROL_THRESHOLD;
  if (!Number.isFinite(z) || z <= 0 || z >= cutoff) {
    return lo;
  }
  const raw = 1 / z;
  const clamped = Math.max(lo, Math.min(hi, raw));
  return Math.round(clamped * 10000) / 10000;
}

/**
 * Resolves visibility, inverse scale, and eligible action descriptors
 * ('집중 보기', '사이드 고정', '닫기') for a card's zoomed-out quick-control bar.
 */
export function resolveZoomOutCardControls(opts = {}) {
  const {
    zoom,
    canFocus = true,
    canSideDock = true,
    canClose = true,
    threshold = ZOOM_OUT_CONTROL_THRESHOLD,
    minScale = ZOOM_OUT_CONTROL_MIN_SCALE,
    maxScale = ZOOM_OUT_CONTROL_MAX_SCALE,
  } = opts && typeof opts === 'object' ? opts : {};
  const z = safeFiniteNumber(zoom);
  const parsedThreshold = safeFiniteNumber(threshold);
  const cutoff = Number.isFinite(parsedThreshold) && parsedThreshold > 0 ? parsedThreshold : ZOOM_OUT_CONTROL_THRESHOLD;
  const active = Number.isFinite(z) && z > 0 && z < cutoff;
  const scale = computeZoomOutControlScale(z, { threshold: cutoff, minScale, maxScale });
  const actions = ZOOM_OUT_CONTROL_ACTIONS.filter(action => {
    if (action.id === 'focus') return canFocus !== false;
    if (action.id === 'side-dock') return canSideDock !== false;
    if (action.id === 'close') return canClose !== false;
    return true;
  });
  return {
    active,
    scale,
    cssScaleValue: String(scale),
    actions,
  };
}
