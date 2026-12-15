// Z-S8 (G2-13 V2, flag EGDESK_RECEIPT_CARD_JUMP, capability receiptCardJump, default off):
// Pure resolution and navigation coordinator for jumping from conversation receipts,
// memory evidence rows, and read receipts to general canvas cards (browser, file, memo, terminal).
// Structured card reference fields only; never guesses targets from free-form text.
// No direct DOM queries, no network, no storage mutations.

import { withRo } from './EGDeskPlaceNav.sys.mjs';

export const RECEIPT_CARD_JUMP_FLAG = 'EGDESK_RECEIPT_CARD_JUMP';
export const RECEIPT_CARD_JUMP_CAPABILITY = 'receiptCardJump';
export const RECEIPT_CARD_JUMP_LINK_CLASS = 'egd-codex-receipt-link egd-receipt-card-jump-link';
export const RECEIPT_CARD_JUMP_ROW_TESTID = 'chat-receipt-card-jump-row';
export const RECEIPT_CARD_JUMP_LINK_TESTID = 'chat-receipt-card-jump';
export const RECEIPT_CARD_JUMP_STATUS_TESTID = 'chat-receipt-card-jump-status';

export const GENERAL_CARD_KINDS = Object.freeze(['browser', 'file', 'memo', 'terminal']);

export const RECEIPT_CARD_KIND_LABELS = Object.freeze({
  browser: '브라우저',
  file: '파일',
  memo: '메모',
  terminal: '터미널',
});

export const RECEIPT_CARD_JUMP_COPY = Object.freeze({
  missingCardStatus: '해당 카드가 현재 보드에 열려 있지 않습니다.',
  openCardGlyph: '\u2197',
  fallbackCardLabel: '카드',
});

const MAX_ID_LENGTH = 200;
const MAX_LABEL_LENGTH = 80;
const MAX_TARGETS_PER_RECEIPT = 8;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const GENERIC_KIND_WORDS = new Set(['card', 'view', 'window']);

function cleanId(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || CONTROL_CHARS.test(trimmed)) return '';
  return trimmed;
}

function cleanLabel(raw) {
  if (typeof raw !== 'string') return '';
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length > MAX_LABEL_LENGTH
    ? `${normalized.slice(0, MAX_LABEL_LENGTH - 1).trimEnd()}…`
    : normalized;
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * True only when the bridge explicitly exposes capabilities.receiptCardJump === true.
 */
export function receiptCardJumpEnabled(bridgeState) {
  return bridgeState?.capabilities?.[RECEIPT_CARD_JUMP_CAPABILITY] === true;
}

/**
 * Normalizes a card kind string to one of the 4 general canvas card kinds, or null.
 */
export function normalizeGeneralCardKind(raw) {
  if (typeof raw !== 'string') return null;
  const key = raw.trim().toLowerCase();
  return GENERAL_CARD_KINDS.includes(key) ? key : null;
}

function isExcludedNonGeneralKind(raw) {
  if (typeof raw !== 'string') return false;
  const key = raw.trim().toLowerCase();
  if (!key || GENERIC_KIND_WORDS.has(key)) return false;
  return !GENERAL_CARD_KINDS.includes(key);
}

/**
 * Accessible jump label following the existing Korean withRo particle rule.
 * Default form: "<카드명> 카드로 이동" (never duplicates "카드 카드").
 * When includeCardSuffix is false: "<이름>(으)로 이동" using withRo.
 */
export function receiptCardJumpAriaLabel({ label = '', kind = null, includeCardSuffix = true } = {}) {
  const clean = cleanLabel(label);
  const normKind = normalizeGeneralCardKind(kind);
  const kindLabel = normKind ? RECEIPT_CARD_KIND_LABELS[normKind] : '';
  if (clean) {
    if (includeCardSuffix === false) return `${withRo(clean)} 이동`;
    if (clean === RECEIPT_CARD_JUMP_COPY.fallbackCardLabel || clean.endsWith(` ${RECEIPT_CARD_JUMP_COPY.fallbackCardLabel}`)) {
      return `${withRo(clean)} 이동`;
    }
    return `${withRo(`${clean} ${RECEIPT_CARD_JUMP_COPY.fallbackCardLabel}`)} 이동`;
  }
  if (kindLabel) {
    if (includeCardSuffix === false) return `${withRo(kindLabel)} 이동`;
    return `${withRo(`${kindLabel} ${RECEIPT_CARD_JUMP_COPY.fallbackCardLabel}`)} 이동`;
  }
  return `${withRo(RECEIPT_CARD_JUMP_COPY.fallbackCardLabel)} 이동`;
}

function readCardIdFromObject(obj, { allowGenericId = false } = {}) {
  if (!isPlainObject(obj)) return null;
  const directFields = [
    ['cardId', null],
    ['targetCardId', null],
    ['windowId', null],
    ['viewId', null],
    ['memoId', 'memo'],
  ];
  for (const [field, impliedKind] of directFields) {
    const id = cleanId(obj[field]);
    if (id) return { cardId: id, impliedKind, holder: obj };
  }
  if (allowGenericId) {
    const id = cleanId(obj.id);
    if (id) return { cardId: id, impliedKind: null, holder: obj };
  }
  return null;
}

function pickExplicitKind(...holders) {
  for (const obj of holders) {
    if (!isPlainObject(obj)) continue;
    for (const key of ['cardKind', 'kind', 'cardType', 'type']) {
      if (typeof obj[key] === 'string' && obj[key].trim()) return obj[key].trim();
    }
  }
  return '';
}

function pickStructuredLabel(...holders) {
  for (const obj of holders) {
    if (!isPlainObject(obj)) continue;
    for (const key of ['cardLabel', 'cardTitle', 'cardName', 'label', 'title', 'name']) {
      const val = cleanLabel(obj[key]);
      if (val) return val;
    }
  }
  return '';
}

/**
 * Resolves a structured general canvas card reference from a receipt, memory evidence row,
 * or read receipt entry. Uses structured ID fields only (never guesses from free-form text).
 */
export function resolveReceiptCardTarget(item, { cardFor = null } = {}) {
  if (!isPlainObject(item)) return null;

  const candidates = [
    [item, false],
    [item.cardRef, true],
    [item.card, true],
    [item.localSource?.sourceRef, false],
    [item.sourceRef, false],
    [item.target, false],
    [item.source, false],
    [item.provenance, false],
  ];

  let found = null;
  for (const [obj, allowGenericId] of candidates) {
    found = readCardIdFromObject(obj, { allowGenericId });
    if (found) break;
  }
  if (!found) return null;

  const holders = [found.holder, item.localSource, item.cardRef, item.card, item.target, item.sourceRef, item.source, item];
  const rawKind = pickExplicitKind(...holders);
  if (isExcludedNonGeneralKind(rawKind)) return null;

  let kind = normalizeGeneralCardKind(rawKind) || found.impliedKind || null;

  let openCard = null;
  if (typeof cardFor === 'function') {
    try {
      openCard = cardFor(found.cardId) || null;
    } catch {
      openCard = null;
    }
  }
  if (openCard && isPlainObject(openCard)) {
    const openKindRaw = pickExplicitKind(openCard);
    if (isExcludedNonGeneralKind(openKindRaw)) return null;
    const openKind = normalizeGeneralCardKind(openKindRaw);
    if (openKind) kind = kind || openKind;
  }

  const label = pickStructuredLabel(
    found.holder,
    item.localSource,
    item.cardRef,
    item.card,
    item.target,
    item,
    openCard,
  ) || (kind ? RECEIPT_CARD_KIND_LABELS[kind] : RECEIPT_CARD_JUMP_COPY.fallbackCardLabel);

  const ariaLabel = receiptCardJumpAriaLabel({ label, kind });
  return Object.freeze({
    cardId: found.cardId,
    kind,
    label,
    ariaLabel,
    title: ariaLabel,
  });
}

/**
 * Extracts deduplicated structured general card targets from a receipt item, array,
 * or composite message/run/evidence record. Never parses or guesses from plain text.
 */
export function extractReceiptCardTargets(source, { cardFor = null, maxTargets = MAX_TARGETS_PER_RECEIPT } = {}) {
  const limit = Number.isInteger(maxTargets) && maxTargets > 0 ? maxTargets : MAX_TARGETS_PER_RECEIPT;
  const queue = [];

  const enqueueList = (list) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (isPlainObject(entry)) queue.push(entry);
    }
  };

  if (Array.isArray(source)) {
    enqueueList(source);
  } else if (isPlainObject(source)) {
    queue.push(source);
    const listKeys = [
      'receipts',
      'cardReceipts',
      'evidenceCards',
      'canvasAnnotations',
      'inputReferences',
      'contextCaptures',
      'artifacts',
      'outputs',
      'rows',
      'captures',
      'items',
      'sources',
      'targets',
    ];
    for (const key of listKeys) enqueueList(source[key]);
    if (Array.isArray(source.activities)) {
      for (const act of source.activities) {
        if (act?.kind === 'decisionContext' && Array.isArray(act.detail?.items)) {
          enqueueList(act.detail.items);
        }
      }
    }
  }

  const seen = new Set();
  const out = [];
  for (const item of queue) {
    if (out.length >= limit) break;
    const target = resolveReceiptCardTarget(item, { cardFor });
    if (!target || seen.has(target.cardId)) continue;
    seen.add(target.cardId);
    out.push(target);
  }
  return out;
}

function safeCall(fn, ...args) {
  if (typeof fn !== 'function') return undefined;
  try {
    return fn(...args);
  } catch {
    return undefined;
  }
}

/**
 * Executes a receipt-to-card jump via injected surface callbacks.
 * - When disabled or lacking a structured target: complete no-op.
 * - When the target card is open on the board: remembers jump-back, selects/focuses,
 *   pans to the card, and triggers soft arrival emphasis (talkFxApplied).
 * - When the target card is closed or missing: never throws, never moves the camera,
 *   and reports the quiet Korean status notice.
 */
export function executeReceiptCardJump(targetOrItem, {
  isEnabled = true,
  findCard = null,
  isGeneralCard = null,
  rememberJumpBack = null,
  selectCard = null,
  focusCard = null,
  panToCard = null,
  arriveFx = null,
  announceStatus = null,
  clearStatus = null,
} = {}) {
  if (isEnabled !== true) {
    return Object.freeze({ ok: false, skipped: true, reason: 'disabled', statusText: '' });
  }
  const target = targetOrItem && typeof targetOrItem.cardId === 'string' && targetOrItem.ariaLabel
    ? targetOrItem
    : resolveReceiptCardTarget(targetOrItem);
  if (!target) {
    return Object.freeze({ ok: false, skipped: true, reason: 'no-target', statusText: '' });
  }

  const card = safeCall(findCard, target.cardId, target) || null;
  const generalOk = card ? (typeof isGeneralCard === 'function' ? safeCall(isGeneralCard, card, target) !== false : true) : false;

  if (!card || !generalOk) {
    const statusText = RECEIPT_CARD_JUMP_COPY.missingCardStatus;
    safeCall(announceStatus, statusText, { target, role: 'status' });
    return Object.freeze({
      ok: false,
      found: false,
      reason: 'not-open',
      cardId: target.cardId,
      kind: target.kind,
      statusText,
    });
  }

  safeCall(clearStatus);
  const jumpBackRecorded = Boolean(safeCall(rememberJumpBack, card, target));
  safeCall(selectCard, card, target);
  safeCall(focusCard, card, target);
  const panResult = safeCall(panToCard, card, target);
  const moved = typeof panResult === 'boolean' ? panResult : Boolean(panResult?.moved);
  const arrived = Boolean(safeCall(arriveFx, card, { moved, target }));

  return Object.freeze({
    ok: true,
    found: true,
    cardId: target.cardId,
    kind: target.kind,
    moved,
    jumpBackRecorded,
    arrived,
    statusText: '',
  });
}

/**
 * Creates an accessible quiet jump link (role="link", tabindex="0", click + Enter/Space)
 * for a single resolved general card target.
 */
export function createReceiptCardJumpControl({
  el,
  target,
  onJump,
  statusHost = null,
  testid = RECEIPT_CARD_JUMP_LINK_TESTID,
  text = null,
} = {}) {
  if (typeof el !== 'function' || !target?.cardId || typeof onJump !== 'function') return null;
  const displayText = typeof text === 'string' && text.trim()
    ? text.trim()
    : `${target.label} ${RECEIPT_CARD_JUMP_COPY.openCardGlyph}`;
  const link = el('span', {
    class: RECEIPT_CARD_JUMP_LINK_CLASS,
    role: 'link',
    tabindex: '0',
    title: target.title || target.ariaLabel,
    'aria-label': target.ariaLabel,
    data: { testid, cardId: target.cardId, cardKind: target.kind || '' },
  }, displayText);
  if (link.style) link.style.cursor = 'pointer';

  const activate = (ev) => {
    try { ev?.stopPropagation?.(); ev?.preventDefault?.(); } catch {}
    try {
      const result = onJump(target, { statusEl: statusHost });
      if (result && result.ok === false && result.statusText && statusHost) {
        statusHost.textContent = result.statusText;
        statusHost.hidden = false;
      }
    } catch {
      if (statusHost) {
        statusHost.textContent = RECEIPT_CARD_JUMP_COPY.missingCardStatus;
        statusHost.hidden = false;
      }
    }
  };

  link.addEventListener('click', activate);
  link.addEventListener('keydown', (ev) => {
    if (ev?.isComposing || ev?.keyCode === 229) return;
    if (ev?.key === 'Enter' || ev?.key === ' ') activate(ev);
  });
  return link;
}

/**
 * Mounts a quiet receipt-card jump row inside the answer's receipt block
 * (or creates a .egd-codex-receipts block right after `after` when none exists).
 * Returns the receiptBlock (or null when targets is empty, with 0 DOM writes).
 */
export function mountReceiptCardJumpRow({
  el,
  stack,
  receiptBlock = null,
  after = null,
  answerId = '',
  targets = [],
  onJump,
} = {}) {
  if (typeof el !== 'function' || !stack || !Array.isArray(targets) || targets.length === 0 || typeof onJump !== 'function') {
    return receiptBlock;
  }

  const statusNode = el('span', {
    class: 'egd-receipt-card-jump-status',
    role: 'status',
    hidden: true,
    data: { testid: RECEIPT_CARD_JUMP_STATUS_TESTID, answerId },
  });

  const controls = targets
    .map(target => createReceiptCardJumpControl({ el, target, onJump, statusHost: statusNode }))
    .filter(Boolean);
  if (!controls.length) return receiptBlock;

  const row = el('div', {
    class: 'egd-codex-run-status egd-receipt-card-jump-row',
    data: { testid: RECEIPT_CARD_JUMP_ROW_TESTID, answerId, count: String(controls.length) },
  }, ...controls, statusNode);

  let block = receiptBlock;
  if (!block) {
    block = el('div', {
      class: 'egd-codex-receipts',
      data: { testid: 'chat-receipts', answerId, count: '1' },
    }, row);
    stack.insertBefore(block, after && after.parentNode === stack ? after.nextSibling : stack.firstChild);
  } else {
    block.appendChild(row);
    if (block.dataset) block.dataset.count = String(block.children?.length || 1);
  }
  return block;
}
