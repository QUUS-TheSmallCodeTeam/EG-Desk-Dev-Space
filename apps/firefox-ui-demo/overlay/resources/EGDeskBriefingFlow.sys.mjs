// W10 (EGDESK_CANVAS_ANSWER_BRIEFING, default off): pure spatial answer briefing
// and ephemeral on-site canvas annotation flow module.
// No DOM writes, no network, no card geometry mutation (Desk Principles 1 and 4).
// All new user-facing Korean copy is gathered in CANVAS_ANSWER_BRIEFING_COPY.

import { CARD_KIND_LABELS } from './EGDeskDockLayout.sys.mjs';

export const CANVAS_ANSWER_BRIEFING_FLAG = 'EGDESK_CANVAS_ANSWER_BRIEFING';
export const CANVAS_ANSWER_BRIEFING_CAPABILITY = 'canvasAnswerBriefing';
export const CANVAS_ANSWER_BRIEFING_ROOT_CLASS = 'egd-canvas-answer-briefing';
export const CANVAS_ANSWER_BRIEFING_LAYER_ID = 'egd-briefing-onsite-layer';
export const CANVAS_ANSWER_BRIEFING_ACTIVE_ATTR = 'data-egd-briefing-flow';

export const BRIEFING_GLIDE_MIN_MS = 200;
export const BRIEFING_GLIDE_MAX_MS = 400;
export const BRIEFING_GLIDE_DEFAULT_MS = 280;
export const BRIEFING_MAX_STEPS = 8;
export const BRIEFING_MAX_LIVE_READ_RECEIPTS = 16;
export const BRIEFING_LABEL_MAX_LEN = 28;
export const BRIEFING_NOTE_MAX_LEN = 72;
export const BRIEFING_SAFE_PADDING_PX = 36;

export const BRIEFING_ANNOTATION_TYPES = Object.freeze(['box', 'arrow', 'label']);
export const BRIEFING_DIRECTIONS = Object.freeze(['top', 'right', 'bottom', 'left', 'center']);

// Single source of truth for all W10 user-facing Korean copy (pending owner review).
export const CANVAS_ANSWER_BRIEFING_COPY = Object.freeze({
  rowLabel: '근거 카드 단계 보기',
  askAction: '이 부분 물어보기',
  jumpBackLabel: '출발 위치로',
  jumpBackTitle: '브리핑을 시작하기 전에 보던 자리로 돌아갑니다',
  closeLabel: '닫기',
  closeTitle: '브리핑과 현장 주석을 모두 닫습니다',
  interruptedStatus: '사용자 조작으로 브리핑 이동을 멈췄습니다',
  reducedMotionHint: '정적 강조',
  missingCardLabel: '닫힌 카드',
  annotationLayerLabel: 'AI 현장 주석',
  stepBadge: (index, total) => `${index}/${total}`,
  defaultStepLabel: (n) => `근거 ${n}`,
  stepAria: (index, total, label) => `브리핑 ${index}/${total}단계: ${label}`,
  askAria: (label) => `${label}에 대해 이어서 물어보기`,
  askPromptPrefix: (stepNumber, cardLabel, note) => (
    note
      ? `[브리핑 ${stepNumber}단계 · ${cardLabel}] "${note}" 부분에 대해: `
      : `[브리핑 ${stepNumber}단계 · ${cardLabel}] 이 부분에 대해: `
  ),
  cardKindLabels: Object.freeze({
    browser: CARD_KIND_LABELS.browser,
    file: CARD_KIND_LABELS.file,
    memo: CARD_KIND_LABELS.memo,
    chat: CARD_KIND_LABELS.chat,
    terminal: CARD_KIND_LABELS.terminal,
    card: CARD_KIND_LABELS.card,
  }),
});

const FLOW_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const FLOW_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const FLOW_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|Cookie|Set-Cookie|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const FLOW_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const FLOW_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const FLOW_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const FLOW_SECRET_COOKIE_RE = /\b((?:set-)?cookie)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+(?:;\s*(?:[A-Za-z0-9_.-]+(?:=[^\s,;]*)?))*)/gi;
const FLOW_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const FLOW_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const FLOW_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const FLOW_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

const finite = (...vals) => vals.every(v => typeof v === 'number' && Number.isFinite(v));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function safeFlowStr(raw) {
  if (raw === null || raw === undefined || typeof raw === 'symbol') return '';
  if (typeof raw === 'string') return raw;
  try { return String(raw); } catch { return ''; }
}

function sliceFlowUtf16Safe(str, max) {
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function redactFlowSecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !FLOW_SECRET_QUICK_RE.test(value)) return typeof value === 'string' ? value : '';
  let out = value
    .replace(FLOW_SECRET_PEM_RE, placeholder)
    .replace(FLOW_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(FLOW_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(FLOW_SECRET_COOKIE_RE, `$1$2 ${placeholder}`)
    .replace(FLOW_SECRET_JWT_RE, placeholder)
    .replace(FLOW_SECRET_TOKEN_RE, placeholder)
    .replace(FLOW_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(FLOW_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(FLOW_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function cleanText(raw, maxLen) {
  const base = safeFlowStr(raw);
  if (!base) return '';
  const text = redactFlowSecrets(base.replace(FLOW_UNSAFE_CTRL_RE, ' ').replace(FLOW_LONE_SURROGATE_RE, ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  const limit = Number.isFinite(maxLen) && maxLen > 0 ? Math.floor(maxLen) : text.length;
  return text.length > limit ? `${sliceFlowUtf16Safe(text, Math.max(1, limit - 1)).trimEnd()}…` : text;
}

export function finiteRect(rect) {
  return !!rect
    && finite(rect.x, rect.y, rect.width, rect.height)
    && rect.width > 0
    && rect.height > 0;
}

export function cloneCamera(camera) {
  if (!camera || !finite(camera?.pan?.x, camera?.pan?.y, camera?.zoom) || !(camera.zoom > 0)) return null;
  return { pan: { x: camera.pan.x, y: camera.pan.y }, zoom: camera.zoom };
}

export function sameCamera(a, b, { panTolerance = 0.5, zoomTolerance = 0.0005 } = {}) {
  const ca = cloneCamera(a);
  const cb = cloneCamera(b);
  if (!ca || !cb) return false;
  return Math.abs(ca.pan.x - cb.pan.x) <= panTolerance
    && Math.abs(ca.pan.y - cb.pan.y) <= panTolerance
    && Math.abs(ca.zoom - cb.zoom) <= zoomTolerance;
}

/**
 * True only when the bridge explicitly exposes capabilities.canvasAnswerBriefing === true.
 */
export function canvasAnswerBriefingEnabled(bridgeState) {
  return bridgeState?.capabilities?.[CANVAS_ANSWER_BRIEFING_CAPABILITY] === true;
}

/**
 * Applies or removes the root class without ever touching an already-clean root when off.
 */
export function applyCanvasAnswerBriefingClass(rootEl, active) {
  const list = rootEl?.classList;
  if (!list || typeof list.contains !== 'function') return false;
  const on = active === true;
  const has = list.contains(CANVAS_ANSWER_BRIEFING_ROOT_CLASS);
  if (on && !has) list.add(CANVAS_ANSWER_BRIEFING_ROOT_CLASS);
  else if (!on && has) list.remove(CANVAS_ANSWER_BRIEFING_ROOT_CLASS);
  return on;
}

/**
 * Strictly monotonic decelerating curve (cubic ease-out) with zero bounce/overshoot (P11).
 */
export function easeOutDecel(t) {
  if (!Number.isFinite(t) || t <= 0) return 0;
  if (t >= 1) return 1;
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

function normalizeDirection(raw) {
  return BRIEFING_DIRECTIONS.includes(raw) ? raw : null;
}

function normalizeAnnotationType(raw) {
  return BRIEFING_ANNOTATION_TYPES.includes(raw) ? raw : null;
}

function normalizeCardKind(raw) {
  if (typeof raw !== 'string') return 'card';
  const k = raw.trim().toLowerCase();
  return Object.hasOwn(CANVAS_ANSWER_BRIEFING_COPY.cardKindLabels, k) ? k : 'card';
}

function normalizeLocalRect(rect) {
  if (!rect || !finite(rect.x, rect.y, rect.w, rect.h)) return null;
  const x = clamp(rect.x, 0, 1);
  const y = clamp(rect.y, 0, 1);
  const w = clamp(rect.w, 0.04, 1 - x);
  const h = clamp(rect.h, 0.04, 1 - y);
  if (!(w > 0) || !(h > 0)) return null;
  return { x, y, w, h };
}

function cardCenter(rect) {
  if (!finiteRect(rect)) return null;
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * Computes directional approach vector from previous card to target card.
 */
export function inferStepDirection(prevGeometry, targetGeometry) {
  const from = cardCenter(prevGeometry);
  const to = cardCenter(targetGeometry);
  if (!from || !to) return 'top';
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.hypot(dx, dy) < 1) return 'center';
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 'left' : 'right';
  return dy >= 0 ? 'top' : 'bottom';
}

function indexOpenCards(cards = []) {
  const byId = new Map();
  const bySourceId = new Map();
  const byArtifactId = new Map();
  const byPath = new Map();
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card || typeof card.id !== 'string' || !card.id) continue;
    byId.set(card.id, card);
    if (typeof card.sourceId === 'string' && card.sourceId) bySourceId.set(card.sourceId, card);
    if (typeof card.artifactId === 'string' && card.artifactId) byArtifactId.set(card.artifactId, card);
    if (typeof card.path === 'string' && card.path) byPath.set(card.path, card);
  }
  return { byId, bySourceId, byArtifactId, byPath };
}

function resolveCardForTarget(target, cardIndex) {
  if (!target || typeof target !== 'object') return null;
  const directId = target.cardId || target.targetCardId || target.viewId || null;
  if (typeof directId === 'string' && cardIndex.byId.has(directId)) return cardIndex.byId.get(directId);
  if (typeof target.sourceId === 'string' && cardIndex.bySourceId.has(target.sourceId)) return cardIndex.bySourceId.get(target.sourceId);
  const artifactId = target.artifactId || target.id || null;
  if (typeof artifactId === 'string' && cardIndex.byArtifactId.has(artifactId)) return cardIndex.byArtifactId.get(artifactId);
  const targetPath = target.path || target.target?.path || null;
  if (typeof targetPath === 'string' && cardIndex.byPath.has(targetPath)) return cardIndex.byPath.get(targetPath);
  return null;
}

/**
 * Extracts and normalizes concise briefing step chips from a multi-card grounded assistant answer.
 * Supports explicit briefing.steps, message.evidenceCards / canvasAnnotations, and multi-card
 * inputReferences/artifacts/outputs matched against open canvas cards.
 * Never mutates input message or card objects.
 */
export function extractBriefingSteps({ message, cards = [], captureDelivered, captureOrigin, maxSteps = BRIEFING_MAX_STEPS } = {}) {
  try {
    if (!message || message.role !== 'assistant') return null;
    if (['streaming', 'error', 'failed'].includes(message.status)) return null;

  const limit = clamp(Number.isInteger(maxSteps) ? maxSteps : BRIEFING_MAX_STEPS, 1, BRIEFING_MAX_STEPS);
  const cardIndex = indexOpenCards(cards);
  const rawSteps = [];

  // 1. Explicit structured briefing steps (message.briefing.steps)
  if (Array.isArray(message.briefing?.steps) && message.briefing.steps.length > 0) {
    for (let i = 0; i < message.briefing.steps.length; i++) {
      const step = message.briefing.steps[i];
      if (!step || typeof step !== 'object') continue;
      const targets = Array.isArray(step.targets) && step.targets.length
        ? step.targets
        : (step.target ? [step.target] : []);
      let matchedCard = null;
      let matchedTarget = null;
      for (const target of targets) {
        const found = resolveCardForTarget(target, cardIndex);
        if (found) { matchedCard = found; matchedTarget = target; break; }
      }
      if (!matchedCard && typeof step.targetCardId === 'string') {
        matchedCard = cardIndex.byId.get(step.targetCardId) || null;
      }
      if (!matchedCard) continue;
      rawSteps.push({
        rawId: typeof step.id === 'string' && step.id ? step.id : `brief-step-${i + 1}`,
        card: matchedCard,
        label: step.label || matchedTarget?.label || matchedCard.title || '',
        note: step.text || step.note || '',
        annotationType: normalizeAnnotationType(step.annotationType || matchedTarget?.annotationType),
        direction: normalizeDirection(step.direction || matchedTarget?.direction),
        localRect: normalizeLocalRect(step.rect || matchedTarget?.rect),
        source: 'briefing',
      });
    }
  }

  // 2. Explicit canvasAnnotations / evidenceCards on message
  const explicitCards = [
    ...(Array.isArray(message.canvasAnnotations) ? message.canvasAnnotations : []),
    ...(Array.isArray(message.evidenceCards) ? message.evidenceCards : []),
  ];
  for (let i = 0; i < explicitCards.length; i++) {
    const entry = explicitCards[i];
    const card = resolveCardForTarget(entry, cardIndex);
    if (!card) continue;
    rawSteps.push({
      rawId: typeof entry.id === 'string' && entry.id ? entry.id : `ev-step-${i + 1}`,
      card,
      label: entry.label || card.title || '',
      note: entry.note || entry.text || '',
      annotationType: normalizeAnnotationType(entry.annotationType || entry.type),
      direction: normalizeDirection(entry.direction),
      localRect: normalizeLocalRect(entry.rect),
      source: 'evidence',
    });
  }

  // 3. Fallback: derive from multi-card inputReferences + artifacts/outputs when no explicit steps matched
  if (rawSteps.length === 0) {
    const derived = [];
    const seenIds = new Set();
    const candidates = [
      ...(Array.isArray(message.inputReferences) ? message.inputReferences : []),
      ...(Array.isArray(message.artifacts) ? message.artifacts : []),
      ...(Array.isArray(message.outputs) ? message.outputs : []),
      ...(Array.isArray(message.contextCaptures) ? message.contextCaptures.flatMap(c => {
        const ref = c?.sourceRef;
        const card = cardIndex.byId.get(ref?.viewId);
        const local = c && captureOrigin?.(c);
        if (!card || local?.briefingOriginUnavailable || !c.sourceId || c.snapshotId !== c.sourceId || !c.hash
            || !message.answerId || !message.runId || !message.conversationId
            || [c, ref, c.source, c.localSource, local, card].some(item => isBriefingCardPrivateOrSensitive(item))) return [];
        const kind = c.kind || ref.kind;
        const managed = ref.managedFileView;
        const matches = kind === 'browser' && card.kind === kind && ref.url && ref.url === card.url
          && (ref.browserProfileId || '') === (card.profileId || '') && (ref.siteAccount || '') === (card.accountId || '')
          || kind === 'file' && card.kind === kind && (managed
            ? ['fileId', 'draftId'].every(k => managed[k] && managed[k] === card.fileView?.[k])
              && Number.isSafeInteger(managed.revision) && managed.revision === card.fileView.bufferRevision
            : ref.path && ref.path === card.path);
        const sourceIds = [ref.sourceId, local?.sourceRef?.sourceId].filter(Boolean);
        const epoch = ref.cardEpoch || local?.browserToolIdentity?.cardEpoch;
        if (epoch && !card.matchesEpoch?.(epoch)) return [];
        const sourceIdMatches = !sourceIds.length
          || sourceIds.every(id => id === card.sourceId || (kind === 'browser' && card.matchesEpoch?.(id)));
        if (!sourceIdMatches) return [];
        // The manifest ID belongs to the capture; a URL or a view ID is not an instance ID.
        const sameInstance = sourceIds.length > 0 || (kind === 'browser' && !!epoch)
          || (kind === 'file' && !!managed) || (card.sourceId && card.sourceId === c.sourceId);
        return sameInstance && matches && captureDelivered?.(c) === true ? [{ viewId: card.id, label: c.label }] : [];
      }) : []),
    ];
    for (let i = 0; i < candidates.length; i++) {
      const ref = candidates[i];
      const card = resolveCardForTarget(ref, cardIndex);
      if (!card || seenIds.has(card.id)) continue;
      seenIds.add(card.id);
      derived.push({
        rawId: `ref-step-${derived.length + 1}`,
        card,
        label: ref.label || ref.title || card.title || '',
        note: ref.note || ref.summary || '',
        annotationType: normalizeAnnotationType(ref.annotationType),
        direction: normalizeDirection(ref.direction),
        localRect: normalizeLocalRect(ref.rect),
        source: 'reference',
      });
    }
    // Only auto-create briefing step chips from references when 2+ cards ground the answer.
    if (derived.length >= 2) rawSteps.push(...derived);
  }

  if (rawSteps.length === 0) return null;

  // Deduplicate by (cardId + rawId) while capping to limit.
  const deduped = [];
  const seenKey = new Set();
  for (const item of rawSteps) {
    const key = `${item.card.id}\u0000${item.source === 'briefing' ? item.rawId : ''}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    deduped.push(item);
    if (deduped.length >= limit) break;
  }

  const steps = [];
  let prevGeometry = null;
  for (let i = 0; i < deduped.length; i++) {
    const item = deduped[i];
    const stepNumber = i + 1;
    const cardGeometry = finiteRect(item.card.geometry) ? { ...item.card.geometry } : null;
    const direction = item.direction || (prevGeometry ? inferStepDirection(prevGeometry, cardGeometry) : 'top');
    const annotationType = item.annotationType || (i > 0 && prevGeometry && cardGeometry ? 'arrow' : 'box');
    const label = cleanText(item.label, BRIEFING_LABEL_MAX_LEN) || CANVAS_ANSWER_BRIEFING_COPY.defaultStepLabel(stepNumber);
    const note = cleanText(item.note, BRIEFING_NOTE_MAX_LEN);
    steps.push(Object.freeze({
      id: `${item.rawId}`,
      stepIndex: i,
      stepNumber,
      targetCardId: item.card.id,
      cardKind: normalizeCardKind(item.card.kind),
      cardTitle: cleanText(item.card.title || label, 64) || label,
      label,
      note,
      annotationType,
      direction,
      localRect: item.localRect ? Object.freeze({ ...item.localRect }) : null,
      source: item.source,
    }));
    prevGeometry = cardGeometry;
  }

  const uniqueCards = new Set(steps.map(s => s.targetCardId));
  return Object.freeze({
    answerId: typeof message.answerId === 'string' ? message.answerId : (typeof message.id === 'string' ? message.id : ''),
    messageId: typeof message.id === 'string' ? message.id : '',
    conversationId: typeof message.conversationId === 'string' ? message.conversationId : '',
    runId: typeof message.runId === 'string' ? message.runId : '',
    steps: Object.freeze(steps),
    multiCard: uniqueCards.size >= 2,
  });
  } catch { return null; }
}

/**
 * Computes a target camera that cleanly frames cardGeometry inside safeRect.
 * Never mutates cardGeometry (Desk Principle 1 & 4).
 */
export function computeStepCameraTarget({
  cardGeometry,
  safeRect,
  currentCamera,
  minZoom = 0.25,
  maxZoom = 1.05,
  padding = BRIEFING_SAFE_PADDING_PX,
} = {}) {
  const cur = cloneCamera(currentCamera) || { pan: { x: 0, y: 0 }, zoom: 1 };
  if (!finiteRect(cardGeometry) || !safeRect) return cur;

  const safeLeft = Number.isFinite(safeRect.left) ? safeRect.left : 0;
  const safeTop = Number.isFinite(safeRect.top) ? safeRect.top : 0;
  const safeWidth = Number.isFinite(safeRect.width) && safeRect.width > 0
    ? safeRect.width
    : (Number.isFinite(safeRect.right) ? Math.max(1, safeRect.right - safeLeft) : 1000);
  const safeHeight = Number.isFinite(safeRect.height) && safeRect.height > 0
    ? safeRect.height
    : (Number.isFinite(safeRect.bottom) ? Math.max(1, safeRect.bottom - safeTop) : 640);

  const pad = clamp(Number.isFinite(padding) ? padding : BRIEFING_SAFE_PADDING_PX, 0, Math.min(safeWidth, safeHeight) / 4);
  const availW = Math.max(1, safeWidth - pad * 2);
  const availH = Math.max(1, safeHeight - pad * 2);

  const safeMinZoom = Number.isFinite(minZoom) && minZoom > 0 ? minZoom : 0.25;
  const safeMaxZoom = Number.isFinite(maxZoom) && maxZoom >= safeMinZoom ? maxZoom : Math.max(safeMinZoom, 1.05);
  const fitZoom = Math.min(availW / cardGeometry.width, availH / cardGeometry.height);
  const preferredZoom = cur.zoom <= fitZoom ? cur.zoom : fitZoom;
  const zoom = clamp(preferredZoom, safeMinZoom, safeMaxZoom);

  const centerX = cardGeometry.x + cardGeometry.width / 2;
  const centerY = cardGeometry.y + cardGeometry.height / 2;
  const safeCenterX = safeLeft + safeWidth / 2;
  const safeCenterY = safeTop + safeHeight / 2;

  return {
    pan: {
      x: safeCenterX - centerX * zoom,
      y: safeCenterY - centerY * zoom,
    },
    zoom,
  };
}

/**
 * Computes smooth glide duration in [200ms, 400ms], or 0ms for reduced-motion / identical camera.
 */
export function computeGlideDurationMs({
  fromCamera,
  toCamera,
  reducedMotion = false,
  minMs = BRIEFING_GLIDE_MIN_MS,
  maxMs = BRIEFING_GLIDE_MAX_MS,
} = {}) {
  if (reducedMotion === true) return 0;
  const from = cloneCamera(fromCamera);
  const to = cloneCamera(toCamera);
  if (!from || !to || sameCamera(from, to)) return 0;

  const safeMinMs = Number.isFinite(minMs) && minMs >= 0 ? minMs : BRIEFING_GLIDE_MIN_MS;
  const safeMaxMs = Number.isFinite(maxMs) && maxMs >= safeMinMs ? maxMs : Math.max(safeMinMs, BRIEFING_GLIDE_MAX_MS);
  const panDist = Math.hypot(to.pan.x - from.pan.x, to.pan.y - from.pan.y);
  const zoomDelta = Math.abs(to.zoom - from.zoom);
  const travelScore = clamp(panDist / 1200 + zoomDelta * 0.6, 0, 1);
  return Math.round(safeMinMs + (safeMaxMs - safeMinMs) * travelScore);
}

/**
 * Monotonic decelerating camera interpolation (zero overshoot).
 */
export function interpolateBriefingCamera(fromCamera, toCamera, rawProgress) {
  const from = cloneCamera(fromCamera);
  const to = cloneCamera(toCamera);
  if (!from) return to;
  if (!to) return from;
  if (!Number.isFinite(rawProgress) || rawProgress <= 0) return from;
  if (rawProgress >= 1) return to;
  const u = easeOutDecel(rawProgress);
  return {
    pan: {
      x: from.pan.x + (to.pan.x - from.pan.x) * u,
      y: from.pan.y + (to.pan.y - from.pan.y) * u,
    },
    zoom: from.zoom + (to.zoom - from.zoom) * u,
  };
}

/**
 * Builds ephemeral on-site canvas annotations (box, optional arrow, short label with ask action)
 * anchored to cardGeometry in world coordinates. Zero mutation to cardGeometry.
 * When reducedMotion is true, sets staticHighlight: true so CSS/UI uses static emphasis only.
 */
export function buildOnsiteAnnotations(step, {
  cardGeometry,
  prevCardGeometry = null,
  reducedMotion = false,
  totalSteps = 1,
} = {}) {
  if (!step || !finiteRect(cardGeometry)) return [];
  const staticHighlight = reducedMotion === true;
  const rect = step.localRect
    ? {
        x: cardGeometry.x + cardGeometry.width * step.localRect.x,
        y: cardGeometry.y + cardGeometry.height * step.localRect.y,
        width: cardGeometry.width * step.localRect.w,
        height: cardGeometry.height * step.localRect.h,
      }
    : {
        x: cardGeometry.x,
        y: cardGeometry.y,
        width: cardGeometry.width,
        height: cardGeometry.height,
      };

  const items = [];
  const stepNumber = Number.isInteger(step.stepNumber) ? step.stepNumber : 1;
  const total = Math.max(1, Number.isInteger(totalSteps) ? totalSteps : 1);

  // 1. Box / static highlight frame over target card
  items.push(Object.freeze({
    id: `ann-box-${step.id}`,
    kind: 'box',
    ephemeral: true,
    stepId: step.id,
    stepNumber,
    targetCardId: step.targetCardId,
    rect: Object.freeze(rect),
    staticHighlight,
  }));

  // 2. Directional arrow from previous step card (or exterior callout point)
  if (step.annotationType === 'arrow' || (finiteRect(prevCardGeometry) && prevCardGeometry !== cardGeometry)) {
    const targetCenter = cardCenter(rect);
    let fromPoint = null;
    if (finiteRect(prevCardGeometry)) {
      const prevCenter = cardCenter(prevCardGeometry);
      const dx = targetCenter.x - prevCenter.x;
      const dy = targetCenter.y - prevCenter.y;
      const len = Math.hypot(dx, dy);
      if (len > 24) {
        const nx = dx / len;
        const ny = dy / len;
        const reach = Math.min(84, Math.max(36, len * 0.25));
        const edgeX = rect.x + rect.width / 2 - nx * (rect.width / 2 + 12);
        const edgeY = rect.y + rect.height / 2 - ny * (rect.height / 2 + 12);
        fromPoint = { x: Math.round(edgeX - nx * reach), y: Math.round(edgeY - ny * reach) };
        items.push(Object.freeze({
          id: `ann-arrow-${step.id}`,
          kind: 'arrow',
          ephemeral: true,
          stepId: step.id,
          stepNumber,
          targetCardId: step.targetCardId,
          direction: step.direction || inferStepDirection(prevCardGeometry, cardGeometry),
          from: Object.freeze(fromPoint),
          to: Object.freeze({ x: Math.round(edgeX), y: Math.round(edgeY) }),
          staticHighlight,
        }));
      }
    } else {
      const dir = normalizeDirection(step.direction) || 'top';
      const offsets = {
        top: { fx: rect.x + rect.width / 2, fy: rect.y - 52, tx: rect.x + rect.width / 2, ty: rect.y - 10 },
        bottom: { fx: rect.x + rect.width / 2, fy: rect.y + rect.height + 52, tx: rect.x + rect.width / 2, ty: rect.y + rect.height + 10 },
        left: { fx: rect.x - 52, fy: rect.y + rect.height / 2, tx: rect.x - 10, ty: rect.y + rect.height / 2 },
        right: { fx: rect.x + rect.width + 52, fy: rect.y + rect.height / 2, tx: rect.x + rect.width + 10, ty: rect.y + rect.height / 2 },
        center: { fx: rect.x + rect.width / 2, fy: rect.y - 44, tx: rect.x + rect.width / 2, ty: rect.y - 8 },
      };
      const pt = Object.hasOwn(offsets, dir) ? offsets[dir] : offsets.top;
      items.push(Object.freeze({
        id: `ann-arrow-${step.id}`,
        kind: 'arrow',
        ephemeral: true,
        stepId: step.id,
        stepNumber,
        targetCardId: step.targetCardId,
        direction: dir,
        from: Object.freeze({ x: Math.round(pt.fx), y: Math.round(pt.fy) }),
        to: Object.freeze({ x: Math.round(pt.tx), y: Math.round(pt.ty) }),
        staticHighlight,
      }));
    }
  }

  // 3. Concise label callout positioned just above the target card
  items.push(Object.freeze({
    id: `ann-label-${step.id}`,
    kind: 'label',
    ephemeral: true,
    stepId: step.id,
    stepNumber,
    totalSteps: total,
    badge: CANVAS_ANSWER_BRIEFING_COPY.stepBadge(stepNumber, total),
    targetCardId: step.targetCardId,
    label: step.label,
    note: step.note || '',
    askLabel: CANVAS_ANSWER_BRIEFING_COPY.askAction,
    at: Object.freeze({ x: Math.round(rect.x), y: Math.round(rect.y - 12) }),
    staticHighlight,
  }));

  return Object.freeze(items);
}

/**
 * Pure idle state factory (zero annotations, zero glide).
 */
export function createIdleBriefingFlowState() {
  return Object.freeze({
    status: 'idle',
    answerId: null,
    jumpBackAnswerId: null,
    threadId: null,
    steps: Object.freeze([]),
    activeIndex: -1,
    originCamera: null,
    glide: null,
    annotations: Object.freeze([]),
    reducedMotion: false,
    interruptedBy: null,
    canJumpBack: false,
  });
}

function resolveGeometryFromMap(cardGeometries, cardId) {
  if (!cardId || !cardGeometries) return null;
  if (typeof cardGeometries.get === 'function') return cardGeometries.get(cardId) || null;
  return Object.hasOwn(cardGeometries, cardId) ? cardGeometries[cardId] : null;
}

/**
 * Starts a briefing flow from an answer's normalized steps, capturing originCamera once for JUMPBACK.
 */
export function startBriefingFlow({
  answerId = '',
  threadId = '',
  steps = [],
  stepIndex = 0,
  originCamera = null,
  currentCamera = null,
  cardGeometries = null,
  safeRect = null,
  reducedMotion = false,
  now = 0,
} = {}) {
  const list = Array.isArray(steps) ? steps.filter(Boolean) : [];
  if (!list.length) return { state: createIdleBriefingFlowState(), targetCamera: null, durationMs: 0 };

  const idx = clamp(Number.isInteger(stepIndex) ? stepIndex : 0, 0, list.length - 1);
  const step = list[idx];
  const fromCam = cloneCamera(currentCamera) || cloneCamera(originCamera);
  const savedOrigin = cloneCamera(originCamera) || fromCam;
  const cardGeo = resolveGeometryFromMap(cardGeometries, step.targetCardId);
  const targetCamera = cardGeo && safeRect
    ? computeStepCameraTarget({ cardGeometry: cardGeo, safeRect, currentCamera: fromCam })
    : fromCam;
  const durationMs = computeGlideDurationMs({ fromCamera: fromCam, toCamera: targetCamera, reducedMotion });
  const annotations = buildOnsiteAnnotations(step, {
    cardGeometry: cardGeo,
    prevCardGeometry: null,
    reducedMotion,
    totalSteps: list.length,
  });

  const glide = durationMs > 0 && fromCam && targetCamera
    ? Object.freeze({
        fromCamera: fromCam,
        toCamera: targetCamera,
        startedAt: Number.isFinite(now) ? now : 0,
        durationMs,
        progress: 0,
      })
    : null;

  const nextState = Object.freeze({
    status: glide ? 'gliding' : 'active',
    answerId: String(answerId || ''),
    jumpBackAnswerId: String(answerId || '') || null,
    threadId: String(threadId || ''),
    steps: Object.freeze(list.slice()),
    activeIndex: idx,
    originCamera: savedOrigin,
    glide,
    annotations,
    reducedMotion: reducedMotion === true,
    interruptedBy: null,
    canJumpBack: Boolean(savedOrigin),
  });

  return { state: nextState, targetCamera, durationMs };
}

/**
 * Selects another step inside an active or interrupted briefing flow.
 * Preserves originCamera so JUMPBACK always returns to the pre-briefing camera.
 * Replaces ephemeral annotations completely (zero leak).
 */
export function selectBriefingFlowStep(flowState, stepIndex, {
  steps = null,
  currentCamera = null,
  cardGeometries = null,
  safeRect = null,
  reducedMotion = flowState?.reducedMotion === true,
  now = 0,
} = {}) {
  const stepList = Array.isArray(steps)
    ? Object.freeze(steps.slice())
    : (Array.isArray(flowState?.steps) ? flowState.steps : null);
  if (!flowState || !stepList || stepList.length === 0) {
    return { state: createIdleBriefingFlowState(), targetCamera: null, durationMs: 0 };
  }
  const idx = clamp(Number.isInteger(stepIndex) ? stepIndex : 0, 0, stepList.length - 1);
  const step = stepList[idx];
  if (!step || typeof step !== 'object') {
    return { state: createIdleBriefingFlowState(), targetCamera: null, durationMs: 0 };
  }
  const prevRaw = Array.isArray(flowState.steps) && flowState.activeIndex >= 0
    ? flowState.steps[flowState.activeIndex] || null
    : null;
  const prevStep = prevRaw && prevRaw.targetCardId !== step.targetCardId ? prevRaw : null;
  const fromCam = cloneCamera(currentCamera) || cloneCamera(flowState.glide?.toCamera) || cloneCamera(flowState.originCamera);
  const cardGeo = resolveGeometryFromMap(cardGeometries, step.targetCardId);
  const prevCardGeo = prevStep ? resolveGeometryFromMap(cardGeometries, prevStep.targetCardId) : null;
  const targetCamera = cardGeo && safeRect
    ? computeStepCameraTarget({ cardGeometry: cardGeo, safeRect, currentCamera: fromCam })
    : fromCam;
  const durationMs = computeGlideDurationMs({ fromCamera: fromCam, toCamera: targetCamera, reducedMotion });
  const annotations = buildOnsiteAnnotations(step, {
    cardGeometry: cardGeo,
    prevCardGeometry: prevCardGeo,
    reducedMotion,
    totalSteps: stepList.length,
  });

  const glide = durationMs > 0 && fromCam && targetCamera
    ? Object.freeze({
        fromCamera: fromCam,
        toCamera: targetCamera,
        startedAt: Number.isFinite(now) ? now : 0,
        durationMs,
        progress: 0,
      })
    : null;

  const nextState = Object.freeze({
    ...flowState,
    steps: stepList,
    status: glide ? 'gliding' : 'active',
    activeIndex: idx,
    glide,
    annotations,
    reducedMotion: reducedMotion === true,
    interruptedBy: null,
    canJumpBack: Boolean(flowState.originCamera),
  });

  return { state: nextState, targetCamera, durationMs };
}

/**
 * Advances an active camera glide at timestamp `now`.
 */
export function tickBriefingGlide(flowState, now) {
  if (!flowState || flowState.status !== 'gliding' || !flowState.glide) {
    return { state: flowState || createIdleBriefingFlowState(), camera: null, done: true };
  }
  const { fromCamera, toCamera, startedAt, durationMs } = flowState.glide;
  const safeStart = Number.isFinite(startedAt) ? startedAt : 0;
  const safeDur = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const elapsed = Math.max(0, (Number.isFinite(now) ? now : safeStart) - safeStart);
  const progress = safeDur > 0 ? clamp(elapsed / safeDur, 0, 1) : 1;
  const camera = interpolateBriefingCamera(fromCamera, toCamera, progress);
  if (progress >= 1) {
    return {
      state: Object.freeze({ ...flowState, status: 'active', glide: null }),
      camera: toCamera,
      done: true,
    };
  }
  return {
    state: Object.freeze({
      ...flowState,
      glide: Object.freeze({ ...flowState.glide, progress }),
    }),
    camera,
    done: false,
  };
}

/**
 * Immediately interrupts briefing glide and clears all ephemeral annotations on user wheel/pointer/Esc.
 * Preserves originCamera for JUMPBACK unless reason === 'escape' with close semantics.
 */
export function interruptBriefingFlow(flowState, { reason = 'pointer' } = {}) {
  if (!flowState || flowState.status === 'idle') {
    return { state: createIdleBriefingFlowState(), interrupted: false, clearedAnnotations: 0 };
  }
  const clearedAnnotations = Array.isArray(flowState.annotations) ? flowState.annotations.length : 0;
  if (reason === 'escape') {
    return {
      state: Object.freeze({
        ...createIdleBriefingFlowState(),
        originCamera: flowState.originCamera,
        jumpBackAnswerId: flowState.answerId || flowState.jumpBackAnswerId || null,
        interruptedBy: 'escape',
        canJumpBack: Boolean(flowState.originCamera),
      }),
      interrupted: true,
      clearedAnnotations,
    };
  }
  return {
    state: Object.freeze({
      ...flowState,
      status: 'interrupted',
      jumpBackAnswerId: flowState.answerId || flowState.jumpBackAnswerId || null,
      glide: null,
      annotations: Object.freeze([]),
      interruptedBy: String(reason || 'pointer'),
      canJumpBack: Boolean(flowState.originCamera),
    }),
    interrupted: true,
    clearedAnnotations,
  };
}

/**
 * JUMPBACK: restores originCamera, clears all ephemeral annotations (0 leftover), returns to idle.
 */
export function jumpBackBriefingFlow(flowState) {
  const restoreCamera = cloneCamera(flowState?.originCamera);
  const clearedAnnotations = Array.isArray(flowState?.annotations) ? flowState.annotations.length : 0;
  return {
    state: createIdleBriefingFlowState(),
    restoreCamera,
    clearedAnnotations,
  };
}

/**
 * Closes briefing cleanly with zero leftover annotations; optionally restores originCamera.
 */
export function closeBriefingFlow(flowState, { restoreOrigin = false } = {}) {
  const restoreCamera = restoreOrigin === true ? cloneCamera(flowState?.originCamera) : null;
  const clearedAnnotations = Array.isArray(flowState?.annotations) ? flowState.annotations.length : 0;
  return {
    state: createIdleBriefingFlowState(),
    restoreCamera,
    clearedAnnotations,
  };
}

/**
 * Builds the one-line follow-up composer draft citing the selected briefing step and card (P8, P12).
 */
export function buildFollowUpAskDraft({
  step,
  cardTitle = '',
  existingDraft = '',
} = {}) {
  if (!step || typeof step !== 'object') return null;
  const stepNumber = Number.isInteger(step.stepNumber) && step.stepNumber > 0 ? step.stepNumber : 1;
  const label = cleanText(cardTitle || step.cardTitle || step.label, 48)
    || CANVAS_ANSWER_BRIEFING_COPY.defaultStepLabel(stepNumber);
  const note = cleanText(step.note, 48);
  const prefix = CANVAS_ANSWER_BRIEFING_COPY.askPromptPrefix(stepNumber, label, note);
  const rawExisting = typeof existingDraft === 'string' ? existingDraft : String(existingDraft ?? '');
  const trimmedExisting = rawExisting.trimEnd();
  const trimmedPrefix = prefix.trimEnd();
  let mergedDraft;
  if (!trimmedExisting) {
    mergedDraft = prefix;
  } else if (trimmedExisting === trimmedPrefix || trimmedExisting.endsWith(`\n${trimmedPrefix}`)) {
    mergedDraft = rawExisting;
  } else {
    mergedDraft = rawExisting.endsWith('\n') ? `${rawExisting}${prefix}` : `${rawExisting}\n${prefix}`;
  }
  return Object.freeze({
    text: prefix,
    mergedDraft,
    quoteContext: Object.freeze({
      stepId: String(step.id || ''),
      stepNumber,
      targetCardId: String(step.targetCardId || ''),
      label,
      note,
    }),
  });
}

/**
 * Pure geometry invariance check (Desk Principles 1 & 4): returns mismatches if any card moved by > 0px.
 */
export function diffCardGeometries(beforeMap, afterMap) {
  const diffs = [];
  const entries = typeof beforeMap?.entries === 'function'
    ? [...beforeMap.entries()]
    : Object.entries(beforeMap || {});
  const isMap = typeof afterMap?.get === 'function';
  for (const [id, before] of entries) {
    const after = isMap
      ? afterMap.get(id)
      : (afterMap && typeof afterMap === 'object' && Object.hasOwn(afterMap, id) ? afterMap[id] : undefined);
    if (!before || !after) continue;
    const bx = before.x ?? 0, by = before.y ?? 0, bw = before.width ?? 0, bh = before.height ?? 0;
    const ax = after.x ?? 0, ay = after.y ?? 0, aw = after.width ?? 0, ah = after.height ?? 0;
    if (!finite(bx, by, bw, bh, ax, ay, aw, ah)) {
      diffs.push({ id, dx: Infinity, dy: Infinity, dw: Infinity, dh: Infinity });
      continue;
    }
    const dx = Math.abs(ax - bx);
    const dy = Math.abs(ay - by);
    const dw = Math.abs(aw - bw);
    const dh = Math.abs(ah - bh);
    if (dx > 0 || dy > 0 || dw > 0 || dh > 0) {
      diffs.push({ id, dx, dy, dw, dh });
    }
  }
  return diffs;
}

const BRIEFING_PRIVATE_FLAGS = Object.freeze([
  'private', 'opaque', 'isPrivate', 'dataPrivate', 'sensitive', 'dataSensitive',
  'privateBrowsing', 'authRole', 'loginOnly', 'userExcluded',
]);
const BRIEFING_SENSITIVE_HOST_RE = /(?:^|\.)(?:accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|auth0\.com|okta\.com|appleid\.apple\.com|id\.atlassian\.com|metadata\.google\.internal|169\.254\.169\.254|(?:signin|login|auth|sso|oauth|bank|banking|billing|checkout|wallet|vault)\.)|^\[::ffff:(?:a9fe:a9fe|169\.254\.169\.254)\]$|^\[fe80:/i;
const BRIEFING_SENSITIVE_PATH_RE = /(?:^|\/)(?:login|signin|sign-in|sign_in|logout|oauth|oauth2|authorize|sso|auth|authenticate|password|passwd|reset-password|2fa|mfa|totp|billing|checkout|payment|payments|wallet|bank|banking|credit-card|account\/security|settings\/security)(?:\.[a-z0-9]{1,6})?(?:\/|$)/i;
const BRIEFING_SENSITIVE_PARAM_RE = /^(?:token|access_token|id_token|refresh_token|code|auth|secret|password|passwd|pwd|session|session_id|sid|cookie|apikey|api_key|key|sig|signature|nonce|credential|jwt|bearer)$/i;

function safeDecodeBriefingSegment(raw) {
  let out = safeFlowStr(raw);
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(out);
      if (next === out) break;
      out = next;
    } catch { break; }
  }
  return out;
}

export function isSensitiveBriefingUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  const compactScheme = trimmed.replace(/[\u0000-\u001f\u007f]+/g, '');
  if (/^(?:file|chrome|about|javascript|data|blob|vbscript|filesystem|jar|view-source):/i.test(compactScheme)) return true;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true;
    if (parsed.username || parsed.password) return true;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || BRIEFING_SENSITIVE_HOST_RE.test(host)) return true;
    const rawPath = parsed.pathname || '/';
    if (BRIEFING_SENSITIVE_PATH_RE.test(rawPath) || BRIEFING_SENSITIVE_PATH_RE.test(safeDecodeBriefingSegment(rawPath))) return true;
    for (const key of parsed.searchParams.keys()) {
      if (BRIEFING_SENSITIVE_PARAM_RE.test(safeDecodeBriefingSegment(key).trim().toLowerCase())) return true;
    }
    if (parsed.hash && parsed.hash.length > 1) {
      const rawHash = parsed.hash.slice(1);
      const qIdx = rawHash.indexOf('?');
      const hashRoute = (qIdx >= 0 ? rawHash.slice(0, qIdx) : rawHash).replace(/^!+/, '');
      if (hashRoute) {
        const normalizedRoute = hashRoute.startsWith('/') ? hashRoute : `/${hashRoute}`;
        if (BRIEFING_SENSITIVE_PATH_RE.test(normalizedRoute) || BRIEFING_SENSITIVE_PATH_RE.test(safeDecodeBriefingSegment(normalizedRoute))) return true;
      }
      if (qIdx >= 0) {
        const hashParams = new URLSearchParams(rawHash.slice(qIdx + 1));
        for (const key of hashParams.keys()) {
          if (BRIEFING_SENSITIVE_PARAM_RE.test(safeDecodeBriefingSegment(key).trim().toLowerCase())) return true;
        }
      }
    }
    return false;
  } catch {
    return /^[a-z][a-z0-9+.-]*:/i.test(compactScheme) || trimmed.includes('://') || trimmed.includes('@');
  }
}

export function isBriefingCardPrivateOrSensitive(item, extra = null) {
  try {
    for (const obj of [item, extra]) {
      if (!obj || typeof obj !== 'object') continue;
      if (BRIEFING_PRIVATE_FLAGS.some(key => obj[key] === true)) return true;
      if (typeof obj.privateBrowsingId === 'number' && obj.privateBrowsingId > 0) return true;
      if (typeof obj.browserIdentity?.privateBrowsingId === 'number' && obj.browserIdentity.privateBrowsingId > 0) return true;
      if (typeof obj._browserIdentity?.privateBrowsingId === 'number' && obj._browserIdentity.privateBrowsingId > 0) return true;
      if (obj.codexRole === 'auth' || obj.dataset?.codexRole === 'auth') return true;
      if (obj._contextUserExcluded === true || obj.dataset?.egdExcluded === 'true') return true;
      if (typeof obj.url === 'string' && obj.url && isSensitiveBriefingUrl(obj.url)) return true;
      if (typeof obj.uri === 'string' && obj.uri && isSensitiveBriefingUrl(obj.uri)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * W10 live-read receipt (EGDESK_CANVAS_ANSWER_BRIEFING only; no separate flag). Pure builder: after a SUCCESSFUL
 * live read it links the answer, the run and the card instance (sourceId / cardEpoch) into a contextCaptures-shaped
 * record that extractBriefingSteps can target. Looks only at the read result passed in (no DOM). Returns null unless
 * every identity part is present and the card/read is non-private and non-sensitive; a URL or a card number is never
 * used as an instance ID, and past answers are never relinked.
 */
export function buildLiveReadReceipt({ answerId, runId, conversationId, card, read } = {}) {
  try {
    const explicitSourceId = typeof card?.sourceId === 'string' ? card.sourceId.trim() : '';
    const cardEpoch = typeof card?.cardEpoch === 'string' ? card.cardEpoch.trim() : '';
    const sourceId = explicitSourceId || cardEpoch;
    if (!answerId || !runId || !conversationId || !card?.id || !sourceId) return null;
    if (!read || read.ok !== true || typeof read.hash !== 'string' || !read.hash) return null;
    if (isBriefingCardPrivateOrSensitive(card, read)) return null;
    const sourceRef = { viewId: card.id, sourceId, kind: card.kind };
    if (cardEpoch) sourceRef.cardEpoch = cardEpoch;
    if (card.kind === 'browser') Object.assign(sourceRef, { url: card.url, browserProfileId: card.profileId || '', siteAccount: card.accountId || '' });
    else if (card.kind === 'file') sourceRef.path = card.path;
    return {
      sourceId,
      snapshotId: sourceId,
      hash: read.hash,
      kind: card.kind,
      label: cleanText(card.title || '', 120),
      sourceRef,
      receiptId: `live-${runId}-${sourceId}`,
      origin: 'live-read',
      answerId,
      runId,
      conversationId,
    };
  } catch { return null; }
}
