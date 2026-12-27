// Pure Visual Brief v2 schema, strict validator, normalizer, and templates.
// Shared single source of truth imported by Firefox overlay (`EGDeskBriefRenderer.sys.mjs`),
// localhost bridge (`egdesk-brief-http.mjs`), MCP server (`egdesk-brief-mcp-core.mjs`),
// and CLI (`egdesk-brief-cli.mjs`).
//
// Zero Node built-ins, zero DOM calls, zero raw HTML/CSS color passthrough.
// Every string is length-bounded and control-character stripped so downstream
// renderers using `textContent` / `createElement` stay 100% XSS-safe.

import { redactSensitiveText, sanitizeCanvasContext } from './EGDeskTextSanitizer.sys.mjs';

export const VISUAL_BRIEF_SCHEMA_VERSION = 2;

export const VISUAL_BRIEF_LAYOUTS = Object.freeze(['story', 'compare', 'flow-detail']);
export const VISUAL_BRIEF_DISPLAY_MODES = Object.freeze(['auto', 'canvas', 'side-dock', 'focus', 'spatial-canvas']);
export const VISUAL_BRIEF_TONES = Object.freeze(['neutral', 'primary', 'info', 'success', 'warning', 'danger']);
export const VISUAL_BRIEF_CALLOUT_TONES = Object.freeze(['info', 'tip', 'success', 'warning', 'danger']);
export const VISUAL_BRIEF_AGENTS = Object.freeze(['antigravity', 'claude-code', 'codex', 'egdesk', 'cli', 'external']);
export const VISUAL_BRIEF_BLOCK_TYPES = Object.freeze([
  'hero',
  'metrics',
  'flow',
  'compare',
  'code',
  'checklist',
  'callout',
  'spotlight',
  'bar-chart',
  'timeline',
  'tabs',
  'layers',
  'sequence',
  'actions',
  'quadrant',
  'approval-receipt',
]);
export const APPROVAL_RECEIPT_ACTION_TYPES = Object.freeze([
  'send-email',
  'shared-write',
  'delete',
  'erp-save',
  'external-post',
]);
export const APPROVAL_RECEIPT_STATUSES = Object.freeze(['pending', 'approved', 'cancelled']);
const APPROVAL_JARGON_PATTERNS = Object.freeze([
  /\btool_call_id\b/i,
  /\bfunction_call\b/i,
  /\bJSON\.stringify\b/,
  /\bstack\s*trace\b/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/i,
  /^\s*\{\s*"(?:tool|args|params|call_id)"/i,
]);

const BRIEF_KO_SECRET_LABELS = [
  '비밀번호', '패스워드', '비번', '암호', '인증번호', '토큰', '인증키', '인증 키', 'API키', 'API 키', 'api키', 'api 키',
];
const BRIEF_KO_COUNT_UNIT = ['만', '천', '백', '억'].flatMap(u => [u, u.normalize('NFD')]).join('|');
const BRIEF_EXTENDED_SECRET_PATTERNS = Object.freeze([
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/gi,
  /(?<![A-Za-z0-9])(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}(?![A-Za-z0-9_-])/gi,
  /(?<![A-Za-z0-9])ya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/gi,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  /\b(?:set-)?cookie[ \t]*:[ \t]*[^\r\n"']+/gi,
  new RegExp(
    `(?<![0-9](?:[kKmM]|${BRIEF_KO_COUNT_UNIT})?)(?:${[...new Set(BRIEF_KO_SECRET_LABELS.flatMap(w => [w, w.normalize('NFD')]))].join('|')})[ \\t]{0,4}[:=][ \\t]{0,4}(?!\\[(?:REDACTED|redacted|token|key)\\])\\S+`,
    'g',
  ),
]);

const BRIEF_LINE_SEP_CHAR_RE = /[\r\n\u0085\p{Zl}\p{Zp}]/u;
const BRIEF_LINE_SEP_RE = /[\r\n\u0085\p{Zl}\p{Zp}]/gu;
const BRIEF_NON_WS_CTRL_SRC = '\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u0084\\u0086-\\u009f';
const BRIEF_FORBIDDEN_CONTROL_RE = new RegExp(
  `[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Variation_Selector}${BRIEF_NON_WS_CTRL_SRC}]`,
  'gu',
);
const BRIEF_APPROVAL_FORBIDDEN_RE = new RegExp(
  `[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Variation_Selector}\\p{Zl}\\p{Zp}\\u0085${BRIEF_NON_WS_CTRL_SRC}]`,
  'u',
);
// Same as BRIEF_SCAN_SENTINEL_RE minus the line separators, tabs and CR/LF, so invisible characters can be
// turned into sentinels before the spaces that touch a line separator are looked up.
const BRIEF_SCAN_NON_SEP_SENTINEL_RE = new RegExp(
  `[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Variation_Selector}\\p{Mn}\\p{Me}${BRIEF_NON_WS_CTRL_SRC}]`,
  'gu',
);
const displaySequences = /\p{RGI_Emoji}|(?<=[\p{sc=Arabic}&&\p{L}])\u200c(?=[\p{sc=Arabic}&&\p{L}])|(?<=[क-ह]\u094d)\u200d(?=[क-ह])/gv;
const displayControls = new RegExp(displaySequences.source + '|(' + BRIEF_FORBIDDEN_CONTROL_RE.source + ')', 'gv');
const replaceControl = replacement => (part, invalid) => invalid ? replacement : part;
const BRIEF_SCAN_SENTINEL_RE = new RegExp(
  `[\\p{Default_Ignorable_Code_Point}\\p{Cf}\\p{Variation_Selector}\\p{Mn}\\p{Me}\\p{Zl}\\p{Zp}\\t\\r\\n\\u0085${BRIEF_NON_WS_CTRL_SRC}]`,
  'gu',
);
const BRIEF_BEARER_SENTINEL_RE = /\b(b\u0000*e\u0000*a\u0000*r\u0000*e\u0000*r|b\u0000*a\u0000*s\u0000*i\u0000*c)\u0000+/gi;

// Drops the spaces and tabs that touch a line separator, looking through the NUL sentinels that stand in for
// invisible characters (scan copy only, never shown). Linear time: two sweeps and one rebuild.
function trimSpaceAroundLineSepIgnoringSentinel(text) {
  const n = text.length;
  const drop = new Uint8Array(n);
  let afterSep = false;
  for (let i = 0; i < n; i += 1) {
    const ch = text[i];
    if (BRIEF_LINE_SEP_CHAR_RE.test(ch)) { afterSep = true; continue; }
    if (ch === '\u0000') continue;
    if (ch === ' ' || ch === '\t') { if (afterSep) drop[i] = 1; continue; }
    afterSep = false;
  }
  let beforeSep = false;
  for (let i = n - 1; i >= 0; i -= 1) {
    const ch = text[i];
    if (BRIEF_LINE_SEP_CHAR_RE.test(ch)) { beforeSep = true; continue; }
    if (ch === '\u0000') continue;
    if (ch === ' ' || ch === '\t') { if (beforeSep) drop[i] = 1; continue; }
    beforeSep = false;
  }
  let out = '';
  for (let i = 0; i < n; i += 1) if (!drop[i]) out += text[i];
  return out;
}

function stripBriefSmuggledControl(text, { mode = 'scan' } = {}) {
  if (typeof text !== 'string' || !text) return '';
  const wellFormed = text.toWellFormed();
  if (mode === 'single-line') {
    return wellFormed
      .normalize('NFC')
      .replace(displayControls, replaceControl(' '))
      .replace(BRIEF_LINE_SEP_RE, ' ')
      .replace(/[\t\p{Zs}]+/gu, ' ')
      .trim();
  }
  if (mode === 'multi-line') {
    return wellFormed
      .normalize('NFC')
      .replace(displayControls, replaceControl(''))
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0085\p{Zl}\p{Zp}]/gu, '\n');
  }
  if (mode === 'code') {
    return wellFormed
      .normalize('NFC')
      .replace(displayControls, replaceControl(''))
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0085\p{Zl}\p{Zp}]/gu, '\n');
  }
  return wellFormed
    .normalize('NFKC')
    .replace(BRIEF_FORBIDDEN_CONTROL_RE, ' ')
    .replace(/\p{Zs}/gu, ' ');
}

function buildBoundaryPreservingScan(marked) {
  let clean = '';
  const invBefore = [];
  let sawInv = false;
  for (let i = 0; i < marked.length; i++) {
    const ch = marked[i];
    if (ch === '\u0000') {
      sawInv = true;
      continue;
    }
    clean += ch;
    invBefore.push(sawInv);
    sawInv = false;
  }
  invBefore.push(sawInv);
  return { clean, invBefore };
}

function makeBoundaryRelaxedDescriptor(re) {
  let src = re.source;
  let leadType = null;
  if (src.startsWith('(?<![A-Za-z0-9])')) {
    leadType = 'alnum';
    src = src.slice('(?<![A-Za-z0-9])'.length);
  } else if (src.startsWith('(?<![A-Za-z0-9_./-])')) {
    leadType = 'path';
    src = src.slice('(?<![A-Za-z0-9_./-])'.length);
  } else if (/^\(\?<!\[0-9\]\([^)]*\)\?\)/.test(src)) {
    leadType = 'ko-count';
    src = src.replace(/^\(\?<!\[0-9\]\([^)]*\)\?\)/, '');
  } else if (src.startsWith('\\b')) {
    leadType = 'word';
    src = src.slice(2);
  }
  let needTrailWord = false;
  if (src.endsWith('\\b')) {
    needTrailWord = true;
    src = src.slice(0, -2);
  }
  if (!leadType && !needTrailWord) return null;
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return { origSource: re.source, re: new RegExp(src, flags), leadType, needTrailWord };
}

const BRIEF_BOUNDARY_RELAXED_PATTERNS = Object.freeze(
  [...APPROVAL_JARGON_PATTERNS, ...BRIEF_EXTENDED_SECRET_PATTERNS]
    .map(makeBoundaryRelaxedDescriptor)
    .filter(Boolean),
);

function matchWithInvisibleBoundary(clean, invBefore) {
  if (!invBefore.some(Boolean)) return null;
  for (const { origSource, re, leadType, needTrailWord } of BRIEF_BOUNDARY_RELAXED_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(clean)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      let leadOk = true;
      if (leadType === 'word') {
        leadOk = start === 0 || !/[A-Za-z0-9_]/.test(clean[start - 1]) || invBefore[start];
      } else if (leadType === 'alnum') {
        leadOk = start === 0 || !/[A-Za-z0-9]/.test(clean[start - 1]) || invBefore[start];
      } else if (leadType === 'path') {
        leadOk = start === 0 || !/[A-Za-z0-9_./-]/.test(clean[start - 1]) || invBefore[start];
      } else if (leadType === 'ko-count') {
        leadOk = invBefore[start];
      }
      const trailOk = !needTrailWord || end === clean.length || !/[A-Za-z0-9_]/.test(clean[end]) || invBefore[end];
      if (leadOk && trailOk) return origSource;
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return null;
}

function testApprovalPatterns(candidate) {
  for (const re of APPROVAL_JARGON_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(candidate)) return re.source;
  }
  for (const re of BRIEF_EXTENDED_SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(candidate)) return re.source;
  }
  return null;
}

function maskBriefExtendedSecrets(text, placeholder = '[redacted]') {
  if (typeof text !== 'string' || !text) return '';
  let out = stripBriefSmuggledControl(text, { mode: 'scan' });
  for (const re of BRIEF_EXTENDED_SECRET_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, placeholder);
  }
  return out;
}

function clipWellFormed(text, max) {
  if (typeof text !== 'string' || !text) return '';
  const wellFormed = text.toWellFormed();
  if (!Number.isSafeInteger(max) || max <= 0 || wellFormed.length <= max) return wellFormed;
  const last = wellFormed.charCodeAt(max - 1);
  const next = wellFormed.charCodeAt(max);
  const end = (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) ? max - 1 : max;
  return wellFormed.slice(0, end).toWellFormed();
}

export function detectApprovalReceiptJargon(text) {
  try {
    if (typeof text !== 'string' || !text.trim()) return null;
    const wellFormed = text.toWellFormed();
    const nfkc = wellFormed.normalize('NFKC');
    const hitDirect = testApprovalPatterns(nfkc);
    if (hitDirect) return hitDirect;

    const boundarySpaced = stripBriefSmuggledControl(wellFormed, { mode: 'scan' });
    if (boundarySpaced !== nfkc) {
      const hitSpaced = testApprovalPatterns(boundarySpaced);
      if (hitSpaced) return hitSpaced;
    }

    const marked = trimSpaceAroundLineSepIgnoringSentinel(
      wellFormed.replace(BRIEF_SCAN_NON_SEP_SENTINEL_RE, '\u0000').replace(/\p{Zs}/gu, ' '),
    )
      .replace(BRIEF_SCAN_SENTINEL_RE, '\u0000')
      .normalize('NFKC')
      .replace(BRIEF_BEARER_SENTINEL_RE, m => m.replace(/\u0000/g, '') + ' ')
      .replace(BRIEF_SCAN_SENTINEL_RE, '\u0000')
      .replace(/\p{Zs}/gu, ' ');

    const { clean, invBefore } = buildBoundaryPreservingScan(marked);
    if (clean !== nfkc && clean !== boundarySpaced) {
      const hitClean = testApprovalPatterns(clean);
      if (hitClean) return hitClean;
    }
    const hitInv = matchWithInvisibleBoundary(clean, invBefore);
    if (hitInv) return hitInv;

    if (/(?<=[-./_])[ \t\u0000]+/.test(marked)) {
      const compactMarked = marked.replace(/(?<=[-./_])[ \t\u0000]+/g, '');
      const compact = buildBoundaryPreservingScan(compactMarked);
      const hitCompact = testApprovalPatterns(compact.clean) || matchWithInvisibleBoundary(compact.clean, compact.invBefore);
      if (hitCompact) return hitCompact;
    }
    return null;
  } catch {
    return null;
  }
}
export const VISUAL_BRIEF_TIMELINE_STATUSES = Object.freeze(['done', 'active', 'upcoming', 'warn']);
export const VISUAL_BRIEF_ACTION_TYPES = Object.freeze(['open-file', 'open-url', 'spotlight-card', 'ask-chat', 'focus-split']);
export const VISUAL_BRIEF_SEQ_ACTOR_KINDS = Object.freeze(['user', 'agent', 'service', 'store', 'ui']);
export const VISUAL_BRIEF_FLOW_DIRECTIONS = Object.freeze(['horizontal', 'vertical']);
export const VISUAL_BRIEF_FLOW_NODE_KINDS = Object.freeze(['start', 'process', 'decision', 'store', 'agent', 'end']);
export const VISUAL_BRIEF_FLOW_EDGE_STYLES = Object.freeze(['solid', 'dashed']);
export const VISUAL_BRIEF_COMPARE_MODES = Object.freeze(['before-after', 'side-by-side', 'pros-cons']);
export const VISUAL_BRIEF_CODE_KINDS = Object.freeze(['snippet', 'diff']);
export const VISUAL_BRIEF_CHECK_STATUSES = Object.freeze(['done', 'in-progress', 'todo', 'blocked', 'warn']);
export const VISUAL_BRIEF_TRENDS = Object.freeze(['up', 'down', 'flat']);
export const VISUAL_BRIEF_CARD_TYPES = Object.freeze(['browser', 'file', 'terminal', 'memo', 'ontology', 'chat']);
export const VISUAL_BRIEF_EMPHASIS = Object.freeze(['spotlight', 'outline']);
export const VISUAL_BRIEF_PREZI_LEVELS = Object.freeze(['desk', 'board', 'entity', 'card', 'detail']);
export const VISUAL_BRIEF_PREZI_LEVEL_LABELS = Object.freeze({
  desk: '전체 보기',
  board: '보드',
  entity: '엔티티 그룹',
  card: '카드',
  detail: '세부 보기',
});

export const VISUAL_BRIEF_LIMITS = Object.freeze({
  maxTitleChars: 140,
  maxSubtitleChars: 280,
  maxSummaryChars: 600,
  maxTags: 6,
  maxTagChars: 32,
  maxBlocks: 24,
  maxSteps: 12,
  maxMetrics: 6,
  maxFlowNodes: 12,
  maxFlowEdges: 24,
  maxComparePoints: 8,
  maxCodeLines: 120,
  maxCodeChars: 8000,
  maxChecklistItems: 16,
  maxMatrixCols: 6,
  maxMatrixRows: 12,
  maxCalloutBullets: 6,
  maxSpotlightTargets: 6,
  maxBarChartItems: 12,
  maxTimelineItems: 16,
  maxTabs: 8,
  maxTabItems: 10,
  maxLayers: 8,
  maxLayerItems: 8,
  maxSeqActors: 6,
  maxSeqMessages: 20,
  maxActions: 8,
  maxQuadrantPoints: 16,
  maxContextCards: 60,
  maxBadges: 6,
  maxUserNotes: 32,
  maxUserNoteChars: 500,
  maxIdChars: 96,
  maxBodyBytes: 128 * 1024,
});

const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const PLAIN_OBJ = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const FINITE = v => typeof v === 'number' && Number.isFinite(v);
const safePrimitiveString = v => (typeof v === 'string' ? v : (FINITE(v) || typeof v === 'boolean' ? String(v) : ''));
const safeFiniteNumber = v => (typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v.trim()) : NaN));

function cleanSingleLine(value, max) {
  if (typeof value !== 'string') return '';
  return clipWellFormed(stripBriefSmuggledControl(value, { mode: 'single-line' }), max);
}

function cleanMultiLine(value, max) {
  if (typeof value !== 'string') return '';
  return clipWellFormed(stripBriefSmuggledControl(value, { mode: 'multi-line' }).trim(), max);
}

function stripHtmlBlockTag(text, tagName) {
  const lower = text.toLowerCase();
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let out = '';
  let cursor = 0;
  while (cursor < text.length) {
    const start = lower.indexOf(openToken, cursor);
    if (start < 0) {
      out += text.slice(cursor);
      break;
    }
    const afterOpen = lower[start + openToken.length];
    if (afterOpen && /[a-z0-9_-]/.test(afterOpen)) {
      out += text.slice(cursor, start + openToken.length);
      cursor = start + openToken.length;
      continue;
    }
    out += text.slice(cursor, start);
    out += ' ';
    let searchFrom = start + openToken.length;
    let closeEnd = -1;
    while (searchFrom < lower.length) {
      const closeStart = lower.indexOf(closeToken, searchFrom);
      if (closeStart < 0) break;
      const afterClose = lower[closeStart + closeToken.length];
      if (afterClose && !/[\s>]/.test(afterClose)) {
        searchFrom = closeStart + closeToken.length;
        continue;
      }
      closeEnd = lower.indexOf('>', closeStart + closeToken.length);
      break;
    }
    if (closeEnd < 0) break;
    cursor = closeEnd + 1;
  }
  return out;
}

/**
 * Sanitize user-authored note text by stripping raw HTML/script/style tags and control chars.
 */
export function sanitizeBriefUserNoteText(value, max = VISUAL_BRIEF_LIMITS.maxUserNoteChars) {
  try {
    if (typeof value !== 'string') return '';
    const limit = Number.isSafeInteger(max) && max > 0 ? max : VISUAL_BRIEF_LIMITS.maxUserNoteChars;
    let withoutBlocks = value.toWellFormed();
    for (let pass = 0; pass < 8; pass++) {
      const stripped = stripHtmlBlockTag(stripHtmlBlockTag(withoutBlocks, 'script'), 'style')
        .replace(/<\/?[a-zA-Z!?][^>]*>/g, '');
      if (stripped === withoutBlocks) break;
      withoutBlocks = stripped;
    }
    return clipWellFormed(
      stripBriefSmuggledControl(withoutBlocks, { mode: 'multi-line' })
        .replace(/[ \t]+/g, (m, i, s) => s[i + m.length] === '\n' ? '' : m)
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
      limit,
    );
  } catch {
    return '';
  }
}

/**
 * Normalize and cap optional collaborative `userNotes` on a Visual Brief payload.
 */
export function normalizeBriefUserNotes(rawNotes, options = {}) {
  try {
    if (!Array.isArray(rawNotes) || rawNotes.length === 0) return [];
    const now = PLAIN_OBJ(options) ? options.now : Date.now();
    const cap = VISUAL_BRIEF_LIMITS.maxUserNotes;
    const fallbackTs = Number.isSafeInteger(now) && now > 0 ? now : Date.now();
    const byKey = new Map();
    const scanLimit = Math.min(rawNotes.length, cap * 16);

    for (let i = 0; i < scanLimit; i++) {
      try {
        const raw = rawNotes[i];
        if (!PLAIN_OBJ(raw)) continue;
        const text = sanitizeBriefUserNoteText(raw.text, VISUAL_BRIEF_LIMITS.maxUserNoteChars);
        if (!text) continue;
        const nodeId = cleanToken(raw.nodeId);
        const blockId = cleanToken(raw.blockId);
        let blockIndex = null;
        if (Number.isSafeInteger(raw.blockIndex) && raw.blockIndex >= 0 && raw.blockIndex < VISUAL_BRIEF_LIMITS.maxBlocks) {
          blockIndex = raw.blockIndex;
        } else if (typeof raw.blockIndex === 'string' && /^\d+$/.test(raw.blockIndex.trim())) {
          const parsed = Number(raw.blockIndex.trim());
          if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed < VISUAL_BRIEF_LIMITS.maxBlocks) {
            blockIndex = parsed;
          }
        }
        if (!nodeId && blockIndex === null) continue;
        const updatedAt = Number.isSafeInteger(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : fallbackTs;
        const key = nodeId ? `node:${nodeId}` : `idx:${blockIndex}`;
        const entry = {
          ...(nodeId ? { nodeId } : {}),
          ...(blockIndex !== null ? { blockIndex } : {}),
          ...(blockId ? { blockId } : {}),
          text,
          updatedAt,
        };
        if (!byKey.has(key) && byKey.size >= cap) continue;
        byKey.set(key, entry);
      } catch {
        continue;
      }
    }

    return [...byKey.values()];
  } catch {
    return [];
  }
}

/**
 * Pure helper summarizing user annotations attached to a Visual Brief.
 */
export function summarizeBriefUserNotes(brief) {
  try {
    const userNotes = PLAIN_OBJ(brief) && Array.isArray(brief.userNotes)
      ? normalizeBriefUserNotes(brief.userNotes, { now: brief.updatedAt || brief.createdAt || Date.now() })
      : [];
    return {
      userNotes,
      userNotesCount: userNotes.length,
    };
  } catch {
    return { userNotes: [], userNotesCount: 0 };
  }
}

function cleanCodeText(value, maxChars, maxLines) {
  if (typeof value !== 'string') return '';
  const normalized = clipWellFormed(stripBriefSmuggledControl(value, { mode: 'code' }), maxChars);
  const lines = normalized.split('\n');
  if (lines.length > maxLines) return lines.slice(0, maxLines).join('\n');
  return normalized;
}

function cleanToken(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return TOKEN_RE.test(trimmed) ? trimmed : null;
}

// 임시 이름: 중복 ID 충돌 및 maxIdChars 초과를 막는 고유 토큰 할당기
function allocateUniqueToken(baseId, usedSet, startSuffix = 2) {
  const maxLen = VISUAL_BRIEF_LIMITS.maxIdChars;
  let candidate = baseId.length <= maxLen ? baseId : baseId.slice(0, maxLen);
  if (!usedSet.has(candidate)) {
    usedSet.add(candidate);
    return candidate;
  }
  let suffix = startSuffix;
  while (true) {
    const tail = `-${suffix}`;
    const stem = baseId.slice(0, Math.max(1, maxLen - tail.length));
    candidate = `${stem}${tail}`;
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate);
      return candidate;
    }
    suffix += 1;
  }
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

function cleanStringList(list, maxItems, maxChars) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const scanLimit = Math.min(list.length, Math.max(maxItems * 16, 128));
  for (let i = 0; i < scanLimit; i++) {
    if (out.length >= maxItems) break;
    const s = cleanSingleLine(list[i], maxChars);
    if (s) out.push(s);
  }
  return out;
}

function normalizeCanvasRect(raw) {
  if (!PLAIN_OBJ(raw)) return null;
  const w = raw.width ?? raw.w;
  const h = raw.height ?? raw.h;
  if (![raw.x, raw.y, w, h].every(FINITE) || w <= 0 || h <= 0) return null;
  if ([raw.x, raw.y, w, h].some(n => Math.abs(n) > 1e7)) return null;
  const width = Math.round(w * 10) / 10;
  const height = Math.round(h * 10) / 10;
  if (!(width > 0 && height > 0)) return null;
  return {
    x: Math.round(raw.x * 10) / 10,
    y: Math.round(raw.y * 10) / 10,
    width,
    height,
  };
}

function normalizePreziLevel(raw) {
  if (typeof raw !== 'string') return undefined;
  const key = raw.trim().toLowerCase();
  if (key === 'entity-frame') return 'entity';
  return VISUAL_BRIEF_PREZI_LEVELS.includes(key) ? key : undefined;
}

function normalizeZoomHint(raw) {
  const num = typeof raw === 'number' ? raw : (typeof raw === 'string' && raw.trim() ? Number(raw.trim()) : NaN);
  if (!FINITE(num) || num <= 0) return undefined;
  return Math.round(Math.max(0.15, Math.min(2.5, num)) * 100) / 100;
}

function normalizeSpatialHint(raw) {
  if (!PLAIN_OBJ(raw)) return {};
  const level = normalizePreziLevel(raw.level);
  const parentRef = cleanSingleLine(raw.parentRef, 96);
  const zoomHint = normalizeZoomHint(raw.zoomHint);
  return {
    ...(level ? { level } : {}),
    ...(parentRef ? { parentRef } : {}),
    ...(zoomHint !== undefined ? { zoomHint } : {}),
  };
}

/**
 * Pure helper formatting a calm Prezi spatial breadcrumb (e.g. `전체 보기 › 서버 그룹 › Supabase`)
 * whenever a stop, step, or spotlight target carries a valid Prezi `level`.
 * Returns `''` when no Prezi `level` is set.
 */
export function formatBriefPreziBreadcrumb(item) {
  try {
    if (!PLAIN_OBJ(item)) return '';
    const level = normalizePreziLevel(item.level);
    if (!level) return '';
    const parentRef = cleanSingleLine(item.parentRef, 96);
    const leaf = cleanSingleLine(item.title ?? item.label, 80);
    const rootLabel = VISUAL_BRIEF_PREZI_LEVEL_LABELS.desk;
    const levelLabel = VISUAL_BRIEF_PREZI_LEVEL_LABELS[level] || level;
    const parts = [];
    const pushUnique = seg => {
      const clean = cleanSingleLine(seg, 96);
      if (!clean) return;
      if (parts.length > 0 && parts[parts.length - 1].toLowerCase() === clean.toLowerCase()) return;
      parts.push(clean);
    };

    if (level === 'desk') {
      pushUnique(rootLabel);
      if (leaf && !leaf.startsWith('전체')) pushUnique(leaf);
      return parts.join(' › ');
    }

    if (parentRef) {
      if (!parentRef.startsWith(rootLabel)) pushUnique(rootLabel);
      for (const seg of parentRef.split(/\s*›\s*/)) {
        pushUnique(seg);
      }
      pushUnique(leaf || levelLabel);
    } else {
      pushUnique(rootLabel);
      pushUnique(levelLabel);
      if (leaf && leaf.toLowerCase() !== levelLabel.toLowerCase()) {
        pushUnique(leaf);
      }
    }
    return parts.join(' › ');
  } catch {
    return '';
  }
}

const UNSAFE_URL_SCHEME_RE = /^(?:(?:view-source|blob|jar):)*(?:javascript|data|vbscript):/i;

function normalizeSpotlightTarget(raw, index, errors, pathPrefix) {
  if (!PLAIN_OBJ(raw)) {
    errors.push(`${pathPrefix}: target must be an object`);
    return null;
  }
  const label = cleanSingleLine(raw.label, 120);
  const cardId = cleanToken(raw.cardId);
  const cardType = typeof raw.cardType === 'string' && VISUAL_BRIEF_CARD_TYPES.includes(raw.cardType) ? raw.cardType : null;
  const titleMatch = cleanSingleLine(raw.titleMatch, 120);
  const rawUrlMatch = cleanSingleLine(raw.urlMatch, 240);
  const urlMatch = rawUrlMatch && !UNSAFE_URL_SCHEME_RE.test(rawUrlMatch.replace(/\s+/g, '')) ? rawUrlMatch : '';
  const annotationSetId = cleanToken(raw.annotationSetId);
  const canvasRect = raw.canvasRect ? normalizeCanvasRect(raw.canvasRect) : null;
  const spatial = normalizeSpatialHint(raw);

  if (!cardId && !cardType && !titleMatch && !urlMatch && !annotationSetId && !canvasRect && !spatial.level) {
    errors.push(`${pathPrefix}: target needs at least one matcher (cardId, cardType, titleMatch, urlMatch, annotationSetId, canvasRect, or level)`);
    return null;
  }

  const target = {
    label: label || titleMatch || cardId || (cardType ? `${cardType} card` : (spatial.level ? VISUAL_BRIEF_PREZI_LEVEL_LABELS[spatial.level] : `Target ${index + 1}`)),
    emphasis: pickEnum(raw.emphasis, VISUAL_BRIEF_EMPHASIS, 'spotlight'),
  };
  if (cardId) target.cardId = cardId;
  if (cardType) target.cardType = cardType;
  if (titleMatch) target.titleMatch = titleMatch;
  if (urlMatch) target.urlMatch = urlMatch;
  if (annotationSetId) target.annotationSetId = annotationSetId;
  if (canvasRect) target.canvasRect = canvasRect;
  if (spatial.level) target.level = spatial.level;
  if (spatial.parentRef) target.parentRef = spatial.parentRef;
  if (spatial.zoomHint !== undefined) target.zoomHint = spatial.zoomHint;
  const note = cleanSingleLine(raw.note, 260);
  if (note) target.note = note;
  return target;
}

function normalizeSafeHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function normalizeActionItem(raw, index, errors, pathPrefix) {
  if (!PLAIN_OBJ(raw)) {
    errors.push(`${pathPrefix}: action must be an object`);
    return null;
  }
  const type = raw.type;
  if (typeof type !== 'string' || !VISUAL_BRIEF_ACTION_TYPES.includes(type)) {
    errors.push(`${pathPrefix}.type: must be one of ${VISUAL_BRIEF_ACTION_TYPES.join(', ')}`);
    return null;
  }
  const id = cleanToken(raw.id) || `act-${index + 1}`;
  const label = cleanSingleLine(raw.label ?? raw.title, 60);
  const detail = cleanSingleLine(raw.detail, 140);
  const tone = pickEnum(raw.tone, VISUAL_BRIEF_TONES, 'primary');

  if (type === 'open-url') {
    const url = normalizeSafeHttpUrl(raw.url);
    if (!url) {
      errors.push(`${pathPrefix}.url: open-url requires a valid http(s) URL without credentials`);
      return null;
    }
    return { id, type, label: label || url.slice(0, 60), tone, url, ...(detail ? { detail } : {}) };
  }

  if (type === 'open-file') {
    const filePath = cleanSingleLine(raw.path ?? raw.filePath, 400);
    if (!filePath) {
      errors.push(`${pathPrefix}.path: open-file requires a non-empty file path`);
      return null;
    }
    const line = Number.isSafeInteger(raw.line) && raw.line > 0 && raw.line <= 1000000 ? raw.line : undefined;
    return {
      id,
      type,
      label: label || filePath.split('/').pop() || filePath.slice(0, 60),
      tone,
      path: filePath,
      ...(line !== undefined ? { line } : {}),
      ...(detail ? { detail } : {}),
    };
  }

  if (type === 'spotlight-card') {
    const rawTarget = PLAIN_OBJ(raw.target)
      ? raw.target
      : PLAIN_OBJ(raw.cardRef)
        ? raw.cardRef
        : { cardId: raw.cardId, cardType: raw.cardType, titleMatch: raw.titleMatch, urlMatch: raw.urlMatch, label };
    const target = normalizeSpotlightTarget({ label: rawTarget.label || label, ...rawTarget }, index, errors, `${pathPrefix}.target`);
    if (!target) return null;
    return { id, type, label: label || target.label, tone, target, ...(detail ? { detail } : {}) };
  }

  if (type === 'ask-chat') {
    const prompt = cleanMultiLine(raw.prompt ?? raw.text, 500);
    if (!prompt) {
      errors.push(`${pathPrefix}.prompt: ask-chat requires a non-empty prompt`);
      return null;
    }
    return { id, type, label: label || '채팅으로 질문', tone, prompt, ...(detail ? { detail } : {}) };
  }

  if (type === 'focus-split') {
    const primary = PLAIN_OBJ(raw.primary)
      ? normalizeSpotlightTarget(raw.primary, index, errors, `${pathPrefix}.primary`)
      : null;
    const secondary = PLAIN_OBJ(raw.secondary)
      ? normalizeSpotlightTarget(raw.secondary, index + 1, errors, `${pathPrefix}.secondary`)
      : null;
    if (!primary || !secondary) {
      if (!PLAIN_OBJ(raw.primary)) errors.push(`${pathPrefix}.primary: focus-split requires a valid primary target`);
      if (!PLAIN_OBJ(raw.secondary)) errors.push(`${pathPrefix}.secondary: focus-split requires a valid secondary target`);
      return null;
    }
    const ratio = FINITE(raw.ratio) && raw.ratio >= 0.2 && raw.ratio <= 0.8 ? Math.round(raw.ratio * 100) / 100 : undefined;
    return {
      id,
      type,
      label: label || `${primary.label} + ${secondary.label}`,
      tone,
      primary,
      secondary,
      ...(ratio !== undefined ? { ratio } : {}),
      ...(detail ? { detail } : {}),
    };
  }

  return null;
}

function normalizeOptionalCardRef(rawCardRef, fallbackLabel, index, pathPrefix) {
  if (!PLAIN_OBJ(rawCardRef)) return null;
  const refErrors = [];
  return normalizeSpotlightTarget(
    { label: rawCardRef.label || fallbackLabel, ...rawCardRef },
    index,
    refErrors,
    pathPrefix
  ) || null;
}

function normalizeBlock(raw, index, errors, usedBlockIds, usedApprovalRequestIds = new Set()) {
  const prefix = `blocks[${index}]`;
  if (!PLAIN_OBJ(raw)) {
    errors.push(`${prefix}: block must be an object`);
    return null;
  }
  const type = raw.type;
  if (typeof type !== 'string' || !VISUAL_BRIEF_BLOCK_TYPES.includes(type)) {
    errors.push(`${prefix}.type: must be one of ${VISUAL_BRIEF_BLOCK_TYPES.join(', ')}`);
    return null;
  }

  const id = allocateUniqueToken(cleanToken(raw.id) || `block-${index + 1}`, usedBlockIds, index + 1);

  const title = cleanSingleLine(raw.title, 120);
  const base = { id, type, ...(title ? { title } : {}) };

  switch (type) {
    case 'hero': {
      const headline = cleanSingleLine(raw.headline ?? raw.title, 160);
      if (!headline) {
        errors.push(`${prefix}.headline: hero block requires a non-empty headline`);
        return null;
      }
      const eyebrow = cleanSingleLine(raw.eyebrow, 60);
      const lead = cleanMultiLine(raw.lead ?? raw.body ?? raw.summary, 500);
      const tone = pickEnum(raw.tone, VISUAL_BRIEF_TONES, 'primary');
      const badges = cleanStringList(raw.badges, VISUAL_BRIEF_LIMITS.maxBadges, 36);
      return {
        ...base,
        headline,
        tone,
        ...(eyebrow ? { eyebrow } : {}),
        ...(lead ? { lead } : {}),
        ...(badges.length ? { badges } : {}),
      };
    }

    case 'metrics': {
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        errors.push(`${prefix}.items: metrics block requires 1..${VISUAL_BRIEF_LIMITS.maxMetrics} items`);
        return null;
      }
      const items = [];
      for (const [i, item] of raw.items.slice(0, VISUAL_BRIEF_LIMITS.maxMetrics).entries()) {
        if (!PLAIN_OBJ(item)) {
          errors.push(`${prefix}.items[${i}]: must be an object`);
          continue;
        }
        const label = cleanSingleLine(item.label, 64);
        const value = cleanSingleLine(safePrimitiveString(item.value), 48);
        if (!label || !value) {
          errors.push(`${prefix}.items[${i}]: requires non-empty label and value`);
          continue;
        }
        const unit = cleanSingleLine(item.unit, 20);
        const delta = cleanSingleLine(item.delta, 32);
        const trend = typeof item.trend === 'string' && VISUAL_BRIEF_TRENDS.includes(item.trend) ? item.trend : undefined;
        const tone = pickEnum(item.tone, VISUAL_BRIEF_TONES, 'neutral');
        const caption = cleanSingleLine(item.caption, 120);
        items.push({
          label,
          value,
          tone,
          ...(unit ? { unit } : {}),
          ...(delta ? { delta } : {}),
          ...(trend ? { trend } : {}),
          ...(caption ? { caption } : {}),
        });
      }
      if (!items.length) {
        errors.push(`${prefix}.items: no valid metric items`);
        return null;
      }
      return { ...base, items };
    }

    case 'flow': {
      if (!Array.isArray(raw.nodes) || raw.nodes.length === 0) {
        errors.push(`${prefix}.nodes: flow block requires 1..${VISUAL_BRIEF_LIMITS.maxFlowNodes} nodes`);
        return null;
      }
      const nodes = [];
      const nodeIds = new Set();
      for (const [i, n] of raw.nodes.slice(0, VISUAL_BRIEF_LIMITS.maxFlowNodes).entries()) {
        if (!PLAIN_OBJ(n)) {
          errors.push(`${prefix}.nodes[${i}]: must be an object`);
          continue;
        }
        const explicitId = cleanToken(n.id);
        if (explicitId && nodeIds.has(explicitId)) continue;
        const label = cleanSingleLine(n.label, 60);
        if (!label) {
          errors.push(`${prefix}.nodes[${i}].label: required`);
          continue;
        }
        const nodeId = explicitId ? (nodeIds.add(explicitId), explicitId) : allocateUniqueToken(`n${i + 1}`, nodeIds, 2);
        const sublabel = cleanSingleLine(n.sublabel, 80);
        const badge = cleanSingleLine(n.badge, 24);
        const group = cleanSingleLine(n.group, 48);
        const spotlightCardId = cleanToken(n.spotlightCardId);
        const spatial = normalizeSpatialHint(n);
        const cardRef = normalizeOptionalCardRef(n.cardRef, label, i, `${prefix}.nodes[${i}].cardRef`);
        nodes.push({
          id: nodeId,
          label,
          kind: pickEnum(n.kind, VISUAL_BRIEF_FLOW_NODE_KINDS, 'process'),
          tone: pickEnum(n.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(sublabel ? { sublabel } : {}),
          ...(badge ? { badge } : {}),
          ...(group ? { group } : {}),
          ...(spatial.level ? { level: spatial.level } : {}),
          ...(spatial.parentRef ? { parentRef: spatial.parentRef } : {}),
          ...(spatial.zoomHint !== undefined ? { zoomHint: spatial.zoomHint } : {}),
          ...(spotlightCardId ? { spotlightCardId } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!nodes.length) {
        errors.push(`${prefix}.nodes: no valid nodes`);
        return null;
      }
      const edges = [];
      for (const e of (Array.isArray(raw.edges) ? raw.edges : []).slice(0, VISUAL_BRIEF_LIMITS.maxFlowEdges)) {
        if (!PLAIN_OBJ(e)) continue;
        const from = cleanToken(e.from);
        const to = cleanToken(e.to);
        if (!from || !to || from === to || !nodeIds.has(from) || !nodeIds.has(to)) continue;
        const label = cleanSingleLine(e.label, 48);
        edges.push({
          from,
          to,
          style: pickEnum(e.style, VISUAL_BRIEF_FLOW_EDGE_STYLES, 'solid'),
          tone: pickEnum(e.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(label ? { label } : {}),
        });
      }
      // If no edges were explicitly provided and there are >= 2 nodes, link them sequentially.
      if (edges.length === 0 && raw.edges === undefined && nodes.length >= 2) {
        for (let i = 0; i < nodes.length - 1; i++) {
          edges.push({ from: nodes[i].id, to: nodes[i + 1].id, style: 'solid', tone: 'neutral' });
        }
      }
      return {
        ...base,
        direction: pickEnum(raw.direction, VISUAL_BRIEF_FLOW_DIRECTIONS, 'horizontal'),
        nodes,
        edges,
      };
    }

    case 'compare': {
      const normSide = (side, sideName) => {
        if (!PLAIN_OBJ(side)) {
          errors.push(`${prefix}.${sideName}: must be an object`);
          return null;
        }
        const heading = cleanSingleLine(side.heading ?? side.title, 96);
        if (!heading) {
          errors.push(`${prefix}.${sideName}.heading: required`);
          return null;
        }
        const badge = cleanSingleLine(side.badge, 32);
        const summary = cleanMultiLine(side.summary, 320);
        const points = cleanStringList(side.points, VISUAL_BRIEF_LIMITS.maxComparePoints, 180);
        let code = null;
        if (PLAIN_OBJ(side.code)) {
          const content = cleanCodeText(side.code.content, 2400, 40);
          if (content) {
            const language = cleanSingleLine(side.code.language, 24);
            code = { content, ...(language ? { language } : {}) };
          }
        }
        return {
          heading,
          tone: pickEnum(side.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(badge ? { badge } : {}),
          ...(summary ? { summary } : {}),
          ...(points.length ? { points } : {}),
          ...(code ? { code } : {}),
        };
      };
      const left = normSide(raw.left, 'left');
      const right = normSide(raw.right, 'right');
      if (!left || !right) return null;
      const verdict = cleanSingleLine(raw.verdict, 260);
      return {
        ...base,
        mode: pickEnum(raw.mode, VISUAL_BRIEF_COMPARE_MODES, 'side-by-side'),
        left,
        right,
        ...(verdict ? { verdict } : {}),
      };
    }

    case 'code': {
      const joined = Array.isArray(raw.lines)
        ? raw.lines.filter(l => typeof l === 'string').join('\n')
        : typeof raw.content === 'string'
          ? raw.content
          : '';
      const content = cleanCodeText(joined, VISUAL_BRIEF_LIMITS.maxCodeChars, VISUAL_BRIEF_LIMITS.maxCodeLines);
      if (!content) {
        errors.push(`${prefix}.content: code block requires non-empty content or lines`);
        return null;
      }
      const language = cleanSingleLine(raw.language, 32);
      const filename = cleanSingleLine(raw.filename, 160);
      const kind = pickEnum(raw.kind, VISUAL_BRIEF_CODE_KINDS, 'snippet');
      const lineCount = content.split('\n').length;
      const highlightLines = Array.isArray(raw.highlightLines)
        ? [...new Set(raw.highlightLines.slice(0, 256).filter(n => Number.isSafeInteger(n) && n >= 1 && n <= lineCount))].slice(0, 32)
        : [];
      return {
        ...base,
        kind,
        content,
        ...(language ? { language } : {}),
        ...(filename ? { filename } : {}),
        ...(highlightLines.length ? { highlightLines } : {}),
      };
    }

    case 'checklist': {
      const variant = raw.variant === 'matrix' || (Array.isArray(raw.columns) && Array.isArray(raw.rows))
        ? 'matrix'
        : 'checklist';
      if (variant === 'matrix') {
        const columns = cleanStringList(raw.columns, VISUAL_BRIEF_LIMITS.maxMatrixCols, 48);
        if (columns.length < 2) {
          errors.push(`${prefix}.columns: matrix requires 2..${VISUAL_BRIEF_LIMITS.maxMatrixCols} column headers`);
          return null;
        }
        const rows = [];
        for (const [rIdx, r] of (Array.isArray(raw.rows) ? raw.rows : []).slice(0, VISUAL_BRIEF_LIMITS.maxMatrixRows).entries()) {
          if (!PLAIN_OBJ(r)) continue;
          const label = cleanSingleLine(r.label, 80);
          if (!label || !Array.isArray(r.cells)) {
            errors.push(`${prefix}.rows[${rIdx}]: requires label and cells[]`);
            continue;
          }
          const cells = columns.map((_, cIdx) => {
            const cell = r.cells[cIdx];
            if (typeof cell === 'string') return { text: cleanSingleLine(cell, 120) || '-', tone: 'neutral' };
            if (PLAIN_OBJ(cell)) {
              return {
                text: cleanSingleLine(safePrimitiveString(cell.text), 120) || '-',
                tone: pickEnum(cell.tone, VISUAL_BRIEF_TONES, 'neutral'),
              };
            }
            return { text: '-', tone: 'neutral' };
          });
          rows.push({
            label,
            cells,
            ...(r.recommended === true ? { recommended: true } : {}),
          });
        }
        if (!rows.length) {
          errors.push(`${prefix}.rows: matrix requires at least 1 valid row`);
          return null;
        }
        return { ...base, variant: 'matrix', columns, rows };
      }

      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        errors.push(`${prefix}.items: checklist requires 1..${VISUAL_BRIEF_LIMITS.maxChecklistItems} items`);
        return null;
      }
      const items = [];
      const seenItemIds = new Set();
      for (const [i, item] of raw.items.slice(0, VISUAL_BRIEF_LIMITS.maxChecklistItems).entries()) {
        if (typeof item === 'string') {
          const label = cleanSingleLine(item, 180);
          if (label) items.push({ id: allocateUniqueToken(`chk-${i + 1}`, seenItemIds, i + 1), label, status: 'todo' });
          continue;
        }
        if (!PLAIN_OBJ(item)) continue;
        const label = cleanSingleLine(item.label, 180);
        if (!label) continue;
        const detail = cleanSingleLine(item.detail, 240);
        const owner = cleanSingleLine(item.owner, 48);
        const spotlightCardId = cleanToken(item.spotlightCardId);
        items.push({
          id: allocateUniqueToken(cleanToken(item.id) || `chk-${i + 1}`, seenItemIds, i + 1),
          label,
          status: pickEnum(item.status, VISUAL_BRIEF_CHECK_STATUSES, 'todo'),
          ...(detail ? { detail } : {}),
          ...(owner ? { owner } : {}),
          ...(spotlightCardId ? { spotlightCardId } : {}),
        });
      }
      if (!items.length) {
        errors.push(`${prefix}.items: no valid checklist items`);
        return null;
      }
      return { ...base, variant: 'checklist', items };
    }

    case 'callout': {
      const body = cleanMultiLine(raw.body ?? raw.text, 600);
      const calloutTitle = cleanSingleLine(raw.title ?? raw.heading, 120);
      const bullets = cleanStringList(raw.bullets, VISUAL_BRIEF_LIMITS.maxCalloutBullets, 180);
      if (!body && !bullets.length) {
        errors.push(`${prefix}.body: callout requires body text or bullets`);
        return null;
      }
      return {
        ...base,
        tone: pickEnum(raw.tone, VISUAL_BRIEF_CALLOUT_TONES, 'info'),
        ...(calloutTitle ? { title: calloutTitle } : {}),
        ...(body ? { body } : {}),
        ...(bullets.length ? { bullets } : {}),
      };
    }

    case 'spotlight': {
      if (!Array.isArray(raw.targets) || raw.targets.length === 0) {
        errors.push(`${prefix}.targets: spotlight block requires 1..${VISUAL_BRIEF_LIMITS.maxSpotlightTargets} targets`);
        return null;
      }
      const targets = [];
      for (const [i, t] of raw.targets.slice(0, VISUAL_BRIEF_LIMITS.maxSpotlightTargets).entries()) {
        const norm = normalizeSpotlightTarget(t, i, errors, `${prefix}.targets[${i}]`);
        if (norm) targets.push(norm);
      }
      if (!targets.length) return null;
      const caption = cleanSingleLine(raw.caption, 240);
      return { ...base, ...(caption ? { caption } : {}), targets };
    }

    case 'bar-chart': {
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        errors.push(`${prefix}.items: bar-chart block requires 1..${VISUAL_BRIEF_LIMITS.maxBarChartItems} items`);
        return null;
      }
      const items = [];
      for (const [i, item] of raw.items.slice(0, VISUAL_BRIEF_LIMITS.maxBarChartItems).entries()) {
        if (!PLAIN_OBJ(item)) {
          errors.push(`${prefix}.items[${i}]: must be an object`);
          continue;
        }
        const label = cleanSingleLine(item.label, 64);
        const num = safeFiniteNumber(item.value);
        if (!label || !FINITE(num) || num < 0) {
          errors.push(`${prefix}.items[${i}]: requires non-empty label and non-negative finite numeric value`);
          continue;
        }
        const value = Math.round(num * 100) / 100;
        if (!FINITE(value)) {
          errors.push(`${prefix}.items[${i}]: numeric value exceeds finite range`);
          continue;
        }
        const valueText = cleanSingleLine(item.valueText, 32);
        const caption = cleanSingleLine(item.caption, 120);
        const cardRef = normalizeOptionalCardRef(item.cardRef, label, i, `${prefix}.items[${i}].cardRef`);
        items.push({
          label,
          value,
          tone: pickEnum(item.tone, VISUAL_BRIEF_TONES, 'primary'),
          ...(valueText ? { valueText } : {}),
          ...(caption ? { caption } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!items.length) {
        errors.push(`${prefix}.items: no valid bar-chart items`);
        return null;
      }
      const subtitle = cleanSingleLine(raw.subtitle, 180);
      const unit = cleanSingleLine(raw.unit, 20);
      const rawMax = safeFiniteNumber(raw.max);
      const roundedMax = FINITE(rawMax) && rawMax > 0 ? Math.round(rawMax * 100) / 100 : null;
      const maxVal = roundedMax !== null && FINITE(roundedMax) ? roundedMax : null;
      return {
        ...base,
        ...(subtitle ? { subtitle } : {}),
        ...(unit ? { unit } : {}),
        ...(maxVal !== null ? { max: maxVal } : {}),
        items,
      };
    }

    case 'timeline': {
      if (!Array.isArray(raw.items) || raw.items.length === 0) {
        errors.push(`${prefix}.items: timeline block requires 1..${VISUAL_BRIEF_LIMITS.maxTimelineItems} items`);
        return null;
      }
      const items = [];
      const seenTimelineIds = new Set();
      for (const [i, item] of raw.items.slice(0, VISUAL_BRIEF_LIMITS.maxTimelineItems).entries()) {
        if (!PLAIN_OBJ(item)) {
          errors.push(`${prefix}.items[${i}]: must be an object`);
          continue;
        }
        const itemTitle = cleanSingleLine(item.title, 120);
        if (!itemTitle) {
          errors.push(`${prefix}.items[${i}].title: required`);
          continue;
        }
        const time = cleanSingleLine(item.time, 40);
        const detail = cleanSingleLine(item.detail, 300);
        const badge = cleanSingleLine(item.badge, 32);
        const cardRef = normalizeOptionalCardRef(item.cardRef, itemTitle, i, `${prefix}.items[${i}].cardRef`);
        items.push({
          id: allocateUniqueToken(cleanToken(item.id) || `tl-${i + 1}`, seenTimelineIds, i + 1),
          title: itemTitle,
          status: pickEnum(item.status, VISUAL_BRIEF_TIMELINE_STATUSES, 'done'),
          ...(time ? { time } : {}),
          ...(detail ? { detail } : {}),
          ...(badge ? { badge } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!items.length) {
        errors.push(`${prefix}.items: no valid timeline items`);
        return null;
      }
      return { ...base, items };
    }

    case 'tabs': {
      if (!Array.isArray(raw.tabs) || raw.tabs.length === 0) {
        errors.push(`${prefix}.tabs: tabs block requires 1..${VISUAL_BRIEF_LIMITS.maxTabs} tab entries`);
        return null;
      }
      const tabs = [];
      const seenTabIds = new Set();
      for (const [i, rawTab] of raw.tabs.slice(0, VISUAL_BRIEF_LIMITS.maxTabs).entries()) {
        if (!PLAIN_OBJ(rawTab)) {
          errors.push(`${prefix}.tabs[${i}]: must be an object`);
          continue;
        }
        const label = cleanSingleLine(rawTab.label ?? rawTab.title, 48);
        if (!label) {
          errors.push(`${prefix}.tabs[${i}].label: required`);
          continue;
        }
        const tabId = allocateUniqueToken(cleanToken(rawTab.id) || `tab-${i + 1}`, seenTabIds, i + 1);
        const badge = cleanSingleLine(rawTab.badge, 24);
        const summary = cleanMultiLine(rawTab.summary ?? rawTab.body, 400);
        const tabItems = cleanStringList(rawTab.items, VISUAL_BRIEF_LIMITS.maxTabItems, 180);
        let code = null;
        if (PLAIN_OBJ(rawTab.code)) {
          const content = cleanCodeText(rawTab.code.content ?? rawTab.code.code, 4000, 80);
          if (content) {
            const language = cleanSingleLine(rawTab.code.language ?? rawTab.code.lang, 24);
            const filename = cleanSingleLine(rawTab.code.filename, 160);
            const kind = pickEnum(rawTab.code.kind, VISUAL_BRIEF_CODE_KINDS, language === 'diff' ? 'diff' : 'snippet');
            code = {
              kind,
              content,
              ...(language ? { language } : {}),
              ...(filename ? { filename } : {}),
            };
          }
        }
        const cardRef = normalizeOptionalCardRef(rawTab.cardRef, label, i, `${prefix}.tabs[${i}].cardRef`);
        tabs.push({
          id: tabId,
          label,
          ...(badge ? { badge } : {}),
          ...(summary ? { summary } : {}),
          ...(tabItems.length ? { items: tabItems } : {}),
          ...(code ? { code } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!tabs.length) {
        errors.push(`${prefix}.tabs: no valid tabs`);
        return null;
      }
      const requestedDefault = cleanToken(raw.defaultTabId);
      const defaultTabId = requestedDefault && seenTabIds.has(requestedDefault) ? requestedDefault : tabs[0].id;
      return { ...base, defaultTabId, tabs };
    }

    case 'layers': {
      if (!Array.isArray(raw.layers) || raw.layers.length === 0) {
        errors.push(`${prefix}.layers: layers block requires 1..${VISUAL_BRIEF_LIMITS.maxLayers} layer bands`);
        return null;
      }
      const layers = [];
      const seenLayerIds = new Set();
      for (const [i, rawLayer] of raw.layers.slice(0, VISUAL_BRIEF_LIMITS.maxLayers).entries()) {
        if (!PLAIN_OBJ(rawLayer)) {
          errors.push(`${prefix}.layers[${i}]: must be an object`);
          continue;
        }
        const name = cleanSingleLine(rawLayer.name ?? rawLayer.title, 64);
        if (!name) {
          errors.push(`${prefix}.layers[${i}].name: required`);
          continue;
        }
        const layerItems = [];
        for (const [j, item] of (Array.isArray(rawLayer.items) ? rawLayer.items : []).slice(0, VISUAL_BRIEF_LIMITS.maxLayerItems).entries()) {
          if (typeof item === 'string') {
            const lbl = cleanSingleLine(item, 60);
            if (lbl) layerItems.push({ label: lbl, tone: 'neutral' });
            continue;
          }
          if (!PLAIN_OBJ(item)) continue;
          const lbl = cleanSingleLine(item.label ?? item.name, 60);
          if (!lbl) continue;
          const detail = cleanSingleLine(item.detail, 120);
          const cardRef = normalizeOptionalCardRef(item.cardRef, lbl, j, `${prefix}.layers[${i}].items[${j}].cardRef`);
          layerItems.push({
            label: lbl,
            tone: pickEnum(item.tone, VISUAL_BRIEF_TONES, 'neutral'),
            ...(detail ? { detail } : {}),
            ...(cardRef ? { cardRef } : {}),
          });
        }
        if (!layerItems.length) {
          errors.push(`${prefix}.layers[${i}].items: requires at least 1 item`);
          continue;
        }
        const badge = cleanSingleLine(rawLayer.badge, 32);
        const caption = cleanSingleLine(rawLayer.caption, 160);
        layers.push({
          id: allocateUniqueToken(cleanToken(rawLayer.id) || `layer-${i + 1}`, seenLayerIds, i + 1),
          name,
          tone: pickEnum(rawLayer.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(badge ? { badge } : {}),
          ...(caption ? { caption } : {}),
          items: layerItems,
        });
      }
      if (!layers.length) {
        errors.push(`${prefix}.layers: no valid layers`);
        return null;
      }
      const subtitle = cleanSingleLine(raw.subtitle, 180);
      return { ...base, ...(subtitle ? { subtitle } : {}), layers };
    }

    case 'sequence': {
      if (!Array.isArray(raw.actors) || raw.actors.length < 2) {
        errors.push(`${prefix}.actors: sequence block requires 2..${VISUAL_BRIEF_LIMITS.maxSeqActors} actors`);
        return null;
      }
      const actors = [];
      const actorIds = new Set();
      for (const [i, rawActor] of raw.actors.slice(0, VISUAL_BRIEF_LIMITS.maxSeqActors).entries()) {
        if (typeof rawActor === 'string') {
          const lbl = cleanSingleLine(rawActor, 40);
          if (!lbl) continue;
          const actorId = allocateUniqueToken(`a${i + 1}`, actorIds, i + 1);
          actors.push({ id: actorId, label: lbl, kind: 'service', tone: 'neutral' });
          continue;
        }
        if (!PLAIN_OBJ(rawActor)) continue;
        const lbl = cleanSingleLine(rawActor.label ?? rawActor.name, 40);
        if (!lbl) continue;
        const actorId = allocateUniqueToken(cleanToken(rawActor.id) || `a${i + 1}`, actorIds, i + 1);
        const sublabel = cleanSingleLine(rawActor.sublabel, 48);
        const cardRef = normalizeOptionalCardRef(rawActor.cardRef, lbl, i, `${prefix}.actors[${i}].cardRef`);
        actors.push({
          id: actorId,
          label: lbl,
          kind: pickEnum(rawActor.kind, VISUAL_BRIEF_SEQ_ACTOR_KINDS, 'service'),
          tone: pickEnum(rawActor.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(sublabel ? { sublabel } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (actors.length < 2) {
        errors.push(`${prefix}.actors: at least 2 valid actors required`);
        return null;
      }
      const messages = [];
      for (const [mIdx, m] of (Array.isArray(raw.messages) ? raw.messages : []).slice(0, VISUAL_BRIEF_LIMITS.maxSeqMessages).entries()) {
        if (!PLAIN_OBJ(m)) continue;
        const from = cleanToken(m.from);
        const to = cleanToken(m.to);
        const label = cleanSingleLine(m.label ?? m.text, 80);
        if (!from || !to || !label || !actorIds.has(from) || !actorIds.has(to)) {
          errors.push(`${prefix}.messages[${mIdx}]: requires valid from/to actor ids and non-empty label`);
          continue;
        }
        const note = cleanSingleLine(m.note, 120);
        const cardRef = normalizeOptionalCardRef(m.cardRef, label, mIdx, `${prefix}.messages[${mIdx}].cardRef`);
        messages.push({
          from,
          to,
          label,
          style: pickEnum(m.style, VISUAL_BRIEF_FLOW_EDGE_STYLES, 'solid'),
          tone: pickEnum(m.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(note ? { note } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!messages.length) {
        errors.push(`${prefix}.messages: sequence block requires at least 1 valid message`);
        return null;
      }
      const subtitle = cleanSingleLine(raw.subtitle, 180);
      return { ...base, ...(subtitle ? { subtitle } : {}), actors, messages };
    }

    case 'actions': {
      const rawItems = Array.isArray(raw.items) ? raw.items : Array.isArray(raw.actions) ? raw.actions : [];
      if (rawItems.length === 0) {
        errors.push(`${prefix}.items: actions block requires 1..${VISUAL_BRIEF_LIMITS.maxActions} items`);
        return null;
      }
      const items = [];
      const seenActionIds = new Set();
      for (const [i, item] of rawItems.slice(0, VISUAL_BRIEF_LIMITS.maxActions).entries()) {
        const norm = normalizeActionItem(item, i, errors, `${prefix}.items[${i}]`);
        if (norm) {
          norm.id = allocateUniqueToken(norm.id, seenActionIds, i + 1);
          items.push(norm);
        }
      }
      if (!items.length) return null;
      const caption = cleanSingleLine(raw.caption, 200);
      return { ...base, ...(caption ? { caption } : {}), items };
    }

    case 'quadrant': {
      if (!Array.isArray(raw.points) || raw.points.length === 0) {
        errors.push(`${prefix}.points: quadrant block requires 1..${VISUAL_BRIEF_LIMITS.maxQuadrantPoints} points`);
        return null;
      }
      const xAxis = PLAIN_OBJ(raw.xAxis)
        ? {
            low: cleanSingleLine(raw.xAxis.low, 32) || 'Low',
            high: cleanSingleLine(raw.xAxis.high, 32) || 'High',
          }
        : { low: 'Low', high: 'High' };
      const yAxis = PLAIN_OBJ(raw.yAxis)
        ? {
            low: cleanSingleLine(raw.yAxis.low, 32) || 'Low',
            high: cleanSingleLine(raw.yAxis.high, 32) || 'High',
          }
        : { low: 'Low', high: 'High' };
      const quadrants = Array.isArray(raw.quadrants)
        ? [0, 1, 2, 3].map(idx => cleanSingleLine(raw.quadrants[idx], 36))
        : ['', '', '', ''];
      const points = [];
      const seenPointIds = new Set();
      for (const [i, p] of raw.points.slice(0, VISUAL_BRIEF_LIMITS.maxQuadrantPoints).entries()) {
        if (!PLAIN_OBJ(p)) {
          errors.push(`${prefix}.points[${i}]: must be an object`);
          continue;
        }
        const label = cleanSingleLine(p.label ?? p.name, 40);
        const px = safeFiniteNumber(p.x);
        const py = safeFiniteNumber(p.y);
        if (!label || !FINITE(px) || !FINITE(py)) {
          errors.push(`${prefix}.points[${i}]: requires non-empty label and finite x/y (0..100)`);
          continue;
        }
        const x = Math.max(0, Math.min(100, Math.round(px * 10) / 10));
        const y = Math.max(0, Math.min(100, Math.round(py * 10) / 10));
        const detail = cleanSingleLine(p.detail, 140);
        const cardRef = normalizeOptionalCardRef(p.cardRef, label, i, `${prefix}.points[${i}].cardRef`);
        points.push({
          id: allocateUniqueToken(cleanToken(p.id) || `qp-${i + 1}`, seenPointIds, i + 1),
          label,
          x,
          y,
          tone: pickEnum(p.tone, VISUAL_BRIEF_TONES, 'primary'),
          ...(detail ? { detail } : {}),
          ...(cardRef ? { cardRef } : {}),
        });
      }
      if (!points.length) {
        errors.push(`${prefix}.points: no valid quadrant points`);
        return null;
      }
      const subtitle = cleanSingleLine(raw.subtitle, 180);
      return {
        ...base,
        ...(subtitle ? { subtitle } : {}),
        xAxis,
        yAxis,
        ...(quadrants.some(Boolean) ? { quadrants } : {}),
        points,
      };
    }

    case 'approval-receipt': {
      const actionType = pickEnum(raw.actionType, APPROVAL_RECEIPT_ACTION_TYPES, 'external-post');
      const rawHeadline = raw.headline ?? raw.title;
      const rawTargetLabel = raw.targetLabel ?? raw.target;
      const rawConsequence = raw.consequence ?? raw.consequenceNote ?? raw.warning;
      const rawLines = Array.isArray(raw.previewLines) ? raw.previewLines : [];
      const slicedRawLines = rawLines.slice(0, 6);
      const rawApprovalFields = [
        raw.id,
        raw.requestId,
        raw.title,
        rawHeadline,
        rawTargetLabel,
        rawConsequence,
        raw.approveLabel,
        raw.cancelLabel,
        ...slicedRawLines,
      ];
      for (const rawField of rawApprovalFields) {
        if (typeof rawField === 'string' && BRIEF_APPROVAL_FORBIDDEN_RE.test(rawField.toWellFormed().replace(displaySequences, ''))) {
          errors.push(`${prefix}: approval-receipt must show 1st-person plain-language artifact preview (no raw dev jargon or tokens)`);
          return null;
        }
      }
      const headline = cleanSingleLine(rawHeadline, 120);
      const targetLabel = cleanSingleLine(rawTargetLabel, 160);
      const consequence = cleanSingleLine(rawConsequence, 240);
      const previewLines = slicedRawLines
        .map(line => cleanSingleLine(line, 220))
        .filter(Boolean);
      if (!headline || !targetLabel || previewLines.length === 0) {
        errors.push(`${prefix}: approval-receipt requires headline, targetLabel, and at least 1 previewLine of the real affected artifact`);
        return null;
      }
      const approveLabel = cleanSingleLine(raw.approveLabel, 36) || '승인';
      const cancelLabel = cleanSingleLine(raw.cancelLabel, 36) || '취소';
      const checkedFields = [
        raw.id,
        base.id,
        raw.requestId,
        raw.title,
        rawHeadline,
        rawTargetLabel,
        rawConsequence,
        raw.approveLabel,
        raw.cancelLabel,
        ...slicedRawLines,
        title,
        headline,
        targetLabel,
        consequence,
        approveLabel,
        cancelLabel,
        ...previewLines,
      ];
      for (const fieldText of checkedFields) {
        if (detectApprovalReceiptJargon(fieldText)) {
          errors.push(`${prefix}: approval-receipt must show 1st-person plain-language artifact preview (no raw dev jargon or tokens)`);
          return null;
        }
      }
      const status = pickEnum(raw.status, APPROVAL_RECEIPT_STATUSES, 'pending');
      const requestId = allocateUniqueToken(cleanToken(raw.requestId) || `apr-${base.id}`, usedApprovalRequestIds, index + 1);
      const decidedAt = Number.isSafeInteger(raw.decidedAt) && raw.decidedAt > 0 ? raw.decidedAt : null;
      return {
        ...base,
        actionType,
        headline,
        targetLabel,
        previewLines,
        ...(consequence ? { consequence } : {}),
        approveLabel,
        cancelLabel,
        status,
        requestId,
        ...(decidedAt ? { decidedAt } : {}),
      };
    }

    default:
      return null;
  }
}

function normalizeSteps(rawSteps, validBlockIds, errors) {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return [];
  const steps = [];
  const seen = new Set();
  for (const [i, s] of rawSteps.slice(0, VISUAL_BRIEF_LIMITS.maxSteps).entries()) {
    if (!PLAIN_OBJ(s)) {
      errors.push(`steps[${i}]: must be an object`);
      continue;
    }
    const explicitId = cleanToken(s.id);
    if (explicitId && seen.has(explicitId)) continue;
    const title = cleanSingleLine(s.title, 100);
    const caption = cleanSingleLine(s.caption ?? s.text, 300);
    const callout = cleanSingleLine(s.callout ?? s.note, 240);
    if (!title && !caption && !callout) {
      errors.push(`steps[${i}]: requires title, caption, or callout`);
      continue;
    }
    const id = explicitId ? (seen.add(explicitId), explicitId) : allocateUniqueToken(`step-${i + 1}`, seen, 2);
    const blockIds = Array.isArray(s.blockIds)
      ? [...new Set(s.blockIds.slice(0, VISUAL_BRIEF_LIMITS.maxBlocks * 4).map(cleanToken).filter(bId => bId && validBlockIds.has(bId)))]
      : [];
    const spotlight = [];
    if (Array.isArray(s.spotlight)) {
      for (const [tIdx, t] of s.spotlight.slice(0, VISUAL_BRIEF_LIMITS.maxSpotlightTargets).entries()) {
        const norm = normalizeSpotlightTarget(t, tIdx, errors, `steps[${i}].spotlight[${tIdx}]`);
        if (norm) spotlight.push(norm);
      }
    }
    const spatial = normalizeSpatialHint(s);
    steps.push({
      id,
      title: title || `Step ${i + 1}`,
      ...(caption ? { caption } : {}),
      ...(callout ? { callout } : {}),
      ...(spatial.level ? { level: spatial.level } : {}),
      ...(spatial.parentRef ? { parentRef: spatial.parentRef } : {}),
      ...(spatial.zoomHint !== undefined ? { zoomHint: spatial.zoomHint } : {}),
      ...(blockIds.length ? { blockIds } : {}),
      ...(spotlight.length ? { spotlight } : {}),
    });
  }
  return steps;
}

export function generateBriefId(now = Date.now()) {
  const safeNow = Number.isSafeInteger(now) && now > 0 ? now : Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  return `brief_${safeNow.toString(36)}_${rand}`;
}

/**
 * Validate and normalize an untrusted Visual Brief v2 payload.
 * Returns `{ ok: true, brief, warnings }` or `{ ok: false, errors }`.
 */
export function validateVisualBrief(input, options = {}) {
  try {
    const opts = PLAIN_OBJ(options) ? options : {};
    const now = opts.now ?? Date.now();
    const assignId = opts.assignId !== false;
    const safeNow = Number.isSafeInteger(now) && now > 0 ? now : Date.now();
    const errors = [];
    const warnings = [];
    if (!PLAIN_OBJ(input)) {
      return { ok: false, errors: ['Brief payload must be a JSON object'] };
    }

    const title = cleanSingleLine(input.title, VISUAL_BRIEF_LIMITS.maxTitleChars);
    if (!title) {
      errors.push('title: required non-empty string (<= 140 chars)');
    }

    if (!Array.isArray(input.blocks) || input.blocks.length === 0) {
      errors.push(`blocks: required non-empty array of 1..${VISUAL_BRIEF_LIMITS.maxBlocks} visual blocks`);
    }

    const usedBlockIds = new Set();
    const usedApprovalRequestIds = new Set();
    const blocks = [];
    if (Array.isArray(input.blocks)) {
      if (input.blocks.length > VISUAL_BRIEF_LIMITS.maxBlocks) {
        warnings.push(`Truncated blocks to maximum ${VISUAL_BRIEF_LIMITS.maxBlocks}`);
      }
      for (const [i, rawBlock] of input.blocks.slice(0, VISUAL_BRIEF_LIMITS.maxBlocks).entries()) {
        const normalized = normalizeBlock(rawBlock, i, errors, usedBlockIds, usedApprovalRequestIds);
        if (normalized) blocks.push(normalized);
      }
    }

    if (blocks.length === 0 && errors.length === 0) {
      errors.push('blocks: at least one valid visual block is required');
    }

    const steps = normalizeSteps(input.steps, usedBlockIds, errors);

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    const id = cleanToken(input.id) || (assignId ? generateBriefId(safeNow) : 'brief_preview');
    const subtitle = cleanSingleLine(input.subtitle, VISUAL_BRIEF_LIMITS.maxSubtitleChars);
    const summary = cleanMultiLine(input.summary, VISUAL_BRIEF_LIMITS.maxSummaryChars);
    const tags = cleanStringList(input.tags, VISUAL_BRIEF_LIMITS.maxTags, VISUAL_BRIEF_LIMITS.maxTagChars);

    let source = { agent: 'external' };
    if (typeof input.source === 'string') {
      source = { agent: pickEnum(input.source, VISUAL_BRIEF_AGENTS, 'external') };
    } else if (PLAIN_OBJ(input.source)) {
      const agent = pickEnum(input.source.agent, VISUAL_BRIEF_AGENTS, 'external');
      const label = cleanSingleLine(input.source.label, 80);
      const sessionId = cleanToken(input.source.sessionId);
      source = {
        agent,
        ...(label ? { label } : {}),
        ...(sessionId ? { sessionId } : {}),
      };
    }

    const createdAt = Number.isSafeInteger(input.createdAt) && input.createdAt > 0 ? input.createdAt : safeNow;
    const updatedAt = Number.isSafeInteger(input.updatedAt) && input.updatedAt >= createdAt ? input.updatedAt : Math.max(createdAt, safeNow);
    const userNotes = normalizeBriefUserNotes(input.userNotes, { now: updatedAt });

    const brief = {
      id,
      version: VISUAL_BRIEF_SCHEMA_VERSION,
      title,
      ...(subtitle ? { subtitle } : {}),
      ...(summary ? { summary } : {}),
      source,
      layout: pickEnum(input.layout, VISUAL_BRIEF_LAYOUTS, 'story'),
      accent: pickEnum(input.accent, VISUAL_BRIEF_TONES, 'primary'),
      displayMode: pickEnum(input.displayMode, VISUAL_BRIEF_DISPLAY_MODES, 'auto'),
      ...(tags.length ? { tags } : {}),
      ...(steps.length ? { steps } : {}),
      ...(userNotes.length ? { userNotes } : {}),
      blocks,
      createdAt,
      updatedAt,
    };

    return { ok: true, brief, warnings };
  } catch {
    return { ok: false, errors: ['brief payload could not be read safely'] };
  }
}

/**
 * Compact summary descriptor for list views / history dropdowns.
 */
export function summarizeVisualBrief(brief) {
  try {
    if (!PLAIN_OBJ(brief)) return null;
    const decisionSummary = summarizeBriefDecisions(brief);
    const blocks = Array.isArray(brief.blocks) ? brief.blocks : [];
    return {
      id: brief.id,
      version: brief.version ?? VISUAL_BRIEF_SCHEMA_VERSION,
      title: brief.title,
      subtitle: brief.subtitle || '',
      source: brief.source || { agent: 'external' },
      layout: brief.layout || 'story',
      accent: brief.accent || 'primary',
      displayMode: brief.displayMode || 'auto',
      tags: Array.isArray(brief.tags) ? brief.tags : [],
      blockCount: blocks.length,
      blockTypes: [...new Set(blocks.filter(b => PLAIN_OBJ(b) && typeof b.type === 'string').map(b => b.type))],
      stepCount: Array.isArray(brief.steps) ? brief.steps.length : 0,
      ...(decisionSummary ? { decisionSummary } : {}),
      ...(Array.isArray(brief.userNotes) && brief.userNotes.length ? { userNotesCount: brief.userNotes.length } : {}),
      createdAt: brief.createdAt ?? 0,
      updatedAt: brief.updatedAt ?? 0,
    };
  } catch {
    return null;
  }
}

/**
 * Pure 2-way feedback helper summarizing 1st-person visual approval receipt
 * decisions across a Visual Brief (Philosophy #6) so external agents
 * (Antigravity / Claude Code / Codex) can read back user 1-click approvals.
 * Returns `null` when the brief contains no `approval-receipt` blocks.
 */
export function summarizeBriefApprovals(brief) {
  try {
    if (!PLAIN_OBJ(brief) || !Array.isArray(brief.blocks)) return null;
    let pending = 0;
    let approved = 0;
    let cancelled = 0;
    const receipts = [];
    for (const block of brief.blocks) {
      if (!PLAIN_OBJ(block) || block.type !== 'approval-receipt') continue;
      const status = APPROVAL_RECEIPT_STATUSES.includes(block.status) ? block.status : 'pending';
      if (status === 'approved') approved += 1;
      else if (status === 'cancelled') cancelled += 1;
      else pending += 1;
      receipts.push({
        blockId: block.id || '',
        requestId: block.requestId || block.id || '',
        actionType: block.actionType || 'external-post',
        headline: block.headline || block.title || '',
        targetLabel: block.targetLabel || '',
        status,
        decidedAt: Number.isSafeInteger(block.decidedAt) && block.decidedAt > 0 ? block.decidedAt : null,
      });
    }
    if (receipts.length === 0) return null;
    return {
      total: receipts.length,
      pending,
      approved,
      cancelled,
      allSettled: pending === 0,
      receipts,
    };
  } catch {
    return null;
  }
}

/**
 * Pure 2-way feedback helper summarizing user-checked checklist decisions
 * across a Visual Brief so external agents (Antigravity / Claude Code) can
 * immediately read back `{ checkedCount, totalCount, checkedLabels, uncheckedLabels }`.
 * Returns `null` when the brief contains no actionable checklist items.
 */
export function summarizeBriefDecisions(brief) {
  try {
    if (!PLAIN_OBJ(brief) || !Array.isArray(brief.blocks)) return null;
    let checkedCount = 0;
    let totalCount = 0;
    const checkedLabels = [];
    const uncheckedLabels = [];
    const byBlock = [];

    for (const block of brief.blocks) {
      if (!PLAIN_OBJ(block) || block.type !== 'checklist' || block.variant === 'matrix') continue;
      const items = Array.isArray(block.items) ? block.items : [];
      if (items.length === 0) continue;
      let blockChecked = 0;
      for (const item of items) {
        if (!PLAIN_OBJ(item) || !item.label) continue;
        totalCount++;
        if (item.status === 'done') {
          checkedCount++;
          blockChecked++;
          checkedLabels.push(item.label);
        } else {
          uncheckedLabels.push(item.label);
        }
      }
      byBlock.push({
        blockId: block.id || '',
        title: block.title || '',
        checkedCount: blockChecked,
        totalCount: items.length,
      });
    }

    if (totalCount === 0) return null;
    return {
      checkedCount,
      totalCount,
      checkedLabels,
      uncheckedLabels,
      byBlock,
    };
  } catch {
    return null;
  }
}

/**
 * Ready-to-use structural templates for Antigravity & Claude Code.
 */
export const VISUAL_BRIEF_TEMPLATES = Object.freeze([
  Object.freeze({
    name: 'architecture-explainer',
    description: 'Explain a system architecture or data pipeline with hero summary, KPIs, visual SVG node-edge flow, and key callouts.',
    recommendedLayout: 'flow-detail',
    example: {
      title: 'System Architecture Overview',
      subtitle: 'How Antigravity & Claude Code stream visual explanations into EG-Desk',
      layout: 'flow-detail',
      accent: 'primary',
      source: { agent: 'antigravity', label: 'Antigravity' },
      tags: ['architecture', 'mcp', 'live-canvas'],
      blocks: [
        {
          id: 'hero',
          type: 'hero',
          eyebrow: 'ARCHITECTURE',
          headline: 'One-Call Visual Briefs from External Agents',
          lead: 'Structured JSON blocks travel over loopback HTTP/SSE and render as XSS-safe interactive cards inside EG-Desk.',
          tone: 'primary',
          badges: ['Loopback Only', 'Zero innerHTML', 'Live SSE'],
        },
        {
          id: 'pipeline',
          type: 'flow',
          title: 'End-to-End Flow',
          direction: 'horizontal',
          nodes: [
            { id: 'agent', label: 'Agent', sublabel: 'AGY / Claude Code', kind: 'agent', tone: 'primary' },
            { id: 'mcp', label: 'MCP / CLI', sublabel: 'Schema check', kind: 'process', tone: 'info' },
            { id: 'bridge', label: 'EG-Desk Bridge', sublabel: 'POST /v1/brief/present', kind: 'store', tone: 'success' },
            { id: 'canvas', label: 'Live Surface', sublabel: 'Canvas & Side-Dock', kind: 'end', tone: 'primary' },
          ],
          edges: [
            { from: 'agent', to: 'mcp', label: 'tool call' },
            { from: 'mcp', to: 'bridge', label: '127.0.0.1' },
            { from: 'bridge', to: 'canvas', label: 'SSE push', tone: 'success' },
          ],
        },
        {
          id: 'kpis',
          type: 'metrics',
          title: 'Design Guarantees',
          items: [
            { label: 'Block Types', value: '8', unit: 'blocks', tone: 'primary' },
            { label: 'XSS Surface', value: '0', unit: 'innerHTML', tone: 'success' },
            { label: 'Delivery', value: '<50', unit: 'ms SSE', tone: 'info' },
          ],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'before-after-diff',
    description: 'Explain a code refactor, bug fix, or UX upgrade using side-by-side comparison + highlighted diff snippet + verification checklist.',
    recommendedLayout: 'compare',
    example: {
      title: 'Before vs After: Refactor Summary',
      subtitle: 'Eliminated race condition and simplified state transitions',
      layout: 'compare',
      accent: 'success',
      source: { agent: 'claude-code', label: 'Claude Code' },
      tags: ['diff', 'refactor'],
      blocks: [
        {
          id: 'cmp',
          type: 'compare',
          title: 'Key Changes',
          mode: 'before-after',
          left: {
            heading: 'Before',
            badge: 'Legacy',
            tone: 'warning',
            points: ['Manual polling every 2s', 'Plain text logs only'],
          },
          right: {
            heading: 'After',
            badge: 'New',
            tone: 'success',
            points: ['Instant SSE push on change', 'Structured visual cards + spotlight'],
          },
          verdict: 'Zero idle polling overhead and immediate visual clarity.',
        },
        {
          id: 'patch',
          type: 'code',
          title: 'Core Patch',
          filename: 'src/handler.mjs',
          language: 'js',
          kind: 'diff',
          content: '@@ -12,3 +12,4 @@\n-pollEvery(2000, sync)\n+subscribeSse("/events", ev => {\n+  if (ev.type === "brief.presented") render(ev.brief)\n+})',
        },
        {
          id: 'verify',
          type: 'checklist',
          title: 'Verification',
          items: [
            { label: 'Schema unit tests pass', status: 'done' },
            { label: 'Light & Dark contrast verified', status: 'done' },
            { label: 'Manual live walkthrough', status: 'in-progress' },
          ],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'decision-matrix',
    description: 'Compare 2-4 engineering or design options cleanly with a decision matrix, trade-off callout, and recommended action checklist.',
    recommendedLayout: 'story',
    example: {
      title: 'Architecture Trade-Off Decision',
      layout: 'story',
      accent: 'info',
      source: { agent: 'antigravity', label: 'Antigravity' },
      blocks: [
        {
          id: 'matrix',
          type: 'checklist',
          variant: 'matrix',
          title: 'Option Comparison',
          columns: ['Latency', 'Isolation', 'Maintenance'],
          rows: [
            {
              label: 'Option A: Loopback HTTP + SSE',
              recommended: true,
              cells: [
                { text: 'Instant (<50ms)', tone: 'success' },
                { text: '127.0.0.1 only', tone: 'success' },
                { text: 'Low', tone: 'primary' },
              ],
            },
            {
              label: 'Option B: File Polling',
              cells: [
                { text: '1-2s delay', tone: 'warning' },
                { text: 'FS watch', tone: 'neutral' },
                { text: 'Medium', tone: 'warning' },
              ],
            },
          ],
        },
        {
          id: 'rec',
          type: 'callout',
          tone: 'tip',
          title: 'Recommendation',
          body: 'Adopt Option A so external CLI and MCP clients push directly into the existing bridge SSE stream.',
        },
      ],
    },
  }),
  Object.freeze({
    name: 'incident-postmortem',
    description: 'Summarize a bug investigation or incident with impact KPIs, root-cause flow, warning callout, and remediation checklist.',
    recommendedLayout: 'story',
    example: {
      title: 'Root Cause Analysis',
      layout: 'story',
      accent: 'danger',
      source: { agent: 'claude-code', label: 'Claude Code' },
      blocks: [
        {
          id: 'impact',
          type: 'metrics',
          title: 'Impact Snapshot',
          items: [
            { label: 'Root Cause', value: 'Stale Cache', tone: 'danger' },
            { label: 'Files Touched', value: '2', tone: 'info' },
            { label: 'Regression Risk', value: 'Low', tone: 'success' },
          ],
        },
        {
          id: 'warn',
          type: 'callout',
          tone: 'warning',
          title: 'Guardrail Added',
          body: 'Added explicit schema validation and boundary checks to prevent recurrence.',
        },
      ],
    },
  }),
  Object.freeze({
    name: 'step-walkthrough',
    description: 'Guided multi-step walkthrough linking visual blocks directly to live Canvas cards (Browser, File, Terminal, Ontology) with Jump-Back.',
    recommendedLayout: 'story',
    example: {
      title: 'Guided Desk Walkthrough',
      subtitle: 'Follow each step to jump straight to the relevant live cards on your Desk',
      layout: 'story',
      accent: 'primary',
      source: { agent: 'antigravity', label: 'Antigravity' },
      blocks: [
        {
          id: 'intro',
          type: 'hero',
          eyebrow: 'GUIDED TOUR',
          headline: '2-Step Live Code & Browser Review',
          lead: 'Use the step bar above to glide between your live File and Browser cards.',
        },
        {
          id: 'cards',
          type: 'spotlight',
          title: 'Linked Desk Cards',
          targets: [
            { label: 'Source File', cardType: 'file', titleMatch: 'server', note: 'Inspect the bridge route' },
            { label: 'Live Preview', cardType: 'browser', note: 'Verify rendered UI state' },
          ],
        },
      ],
      steps: [
        {
          id: 's1',
          title: 'Check Backend Route',
          caption: 'Spotlight the server file card and verify loopback guard.',
          blockIds: ['intro', 'cards'],
          spotlight: [{ label: 'Source File', cardType: 'file', titleMatch: 'server' }],
        },
        {
          id: 's2',
          title: 'Verify Live UI',
          caption: 'Glide to the Browser card to confirm SSE rendering.',
          blockIds: ['cards'],
          spotlight: [{ label: 'Live Preview', cardType: 'browser' }],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'code-review-workbench',
    description: 'Interactive code review blueprint combining hero summary, SVG sequence diagram, Before/After compare, diff snippet, and 1-click focus-split / open-file / ask-chat workbench actions.',
    recommendedLayout: 'story',
    example: {
      title: 'Interactive Code Review Workbench',
      subtitle: 'Inspect the patch, trace the interaction sequence, and open a 2-pane 1x Focus Split in one click',
      layout: 'story',
      accent: 'primary',
      displayMode: 'side-dock',
      source: { agent: 'claude-code', label: 'Claude Code Review' },
      tags: ['code-review', 'workbench', 'focus-split'],
      blocks: [
        {
          id: 'cr-hero',
          type: 'hero',
          eyebrow: 'CODE REVIEW',
          headline: 'Loopback Event Push & 2-Pane Split Verification',
          lead: 'Review the interaction sequence and diff below, then launch the Browser + File 2-pane workbench right beside this brief.',
          tone: 'primary',
          badges: ['Zero innerHTML', '1x Focus Split', 'Interactive'],
        },
        {
          id: 'cr-seq',
          type: 'sequence',
          title: 'Interaction Sequence',
          actors: [
            { id: 'agent', label: 'Agent', kind: 'agent', tone: 'primary' },
            { id: 'bridge', label: 'Bridge', kind: 'service', tone: 'info' },
            { id: 'surface', label: 'EG-Desk', kind: 'ui', tone: 'success' },
          ],
          messages: [
            { from: 'agent', to: 'bridge', label: 'POST /v1/brief/present', style: 'solid', tone: 'primary' },
            { from: 'bridge', to: 'surface', label: 'SSE brief.presented', style: 'dashed', tone: 'success' },
          ],
        },
        {
          id: 'cr-cmp',
          type: 'compare',
          title: 'Before vs After',
          mode: 'before-after',
          left: { heading: 'Before', tone: 'warning', points: ['Static text review in chat', 'Manual window switching'] },
          right: { heading: 'After', tone: 'success', points: ['Visual sequence + diff card', '1-click Browser + File 2-pane split'] },
          verdict: 'Review code and live UI side-by-side without losing context.',
        },
        {
          id: 'cr-diff',
          type: 'code',
          title: 'Key Diff',
          filename: 'helper/egdesk-brief-http.mjs',
          language: 'js',
          kind: 'diff',
          content: '@@ -220,2 +220,4 @@\n-return handleLegacy(req)\n+if (pathname === "/v1/brief/present") {\n+  broadcast({ type: "brief.presented", brief })\n+}',
        },
        {
          id: 'cr-actions',
          type: 'actions',
          title: 'Workbench Actions',
          caption: 'Launch linked views directly from this review brief',
          items: [
            {
              label: 'Browser + File 분할 보기',
              detail: 'Live preview and source file side-by-side at 1.0x',
              type: 'focus-split',
              tone: 'primary',
              primary: { label: 'Live Browser', cardType: 'browser' },
              secondary: { label: 'Source File', cardType: 'file' },
            },
            {
              label: '브리지 핸들러 열기',
              type: 'open-file',
              tone: 'info',
              path: 'apps/firefox-ui-demo/helper/egdesk-brief-http.mjs',
              line: 1,
            },
            {
              label: '후속 리뷰 질문하기',
              type: 'ask-chat',
              tone: 'neutral',
              prompt: '이 변경에서 edge case나 롤백 리스크가 있는지 더 점검해 주세요.',
            },
          ],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'studio-architecture-tour',
    description: 'Studio Craft guided canvas tour combining hero summary, KPI metrics, swimlane flow diagram with cardRef links, 2x2 priority quadrant, Before/After compare, spotlight jumps, and 1-click focus-split workbench actions.',
    recommendedLayout: 'story',
    example: {
      title: 'Studio Architecture Guided Tour',
      subtitle: 'Step smoothly across live Desk cards with 2x2 priority matrix and on-site callouts',
      layout: 'story',
      accent: 'primary',
      displayMode: 'side-dock',
      source: { agent: 'antigravity', label: 'Antigravity Architect' },
      tags: ['studio-craft', 'guided-tour', 'architecture'],
      blocks: [
        {
          id: 'st-hero',
          type: 'hero',
          eyebrow: 'GUIDED TOUR',
          headline: 'Calm Editorial Architecture Overview',
          lead: 'Click Start Tour to glide smoothly across each linked Desk card with an on-site floating callout pill.',
          tone: 'primary',
          badges: ['15 Blocks', 'Canvas Tour', '2x2 Matrix'],
        },
        {
          id: 'st-kpi',
          type: 'metrics',
          title: 'Key Outcomes',
          items: [
            { label: 'Blocks', value: 15, unit: 'types', tone: 'primary' },
            { label: 'Overlap', value: 0, unit: 'px', trend: 'down', tone: 'success' },
            { label: 'Templates', value: 7, unit: 'starters', tone: 'info' },
          ],
        },
        {
          id: 'st-flow',
          type: 'flow',
          title: 'Live System Flow',
          direction: 'horizontal',
          nodes: [
            { id: 'n-agent', label: 'AGY / Claude', sublabel: 'MCP Client', kind: 'agent', tone: 'primary', group: 'External' },
            { id: 'n-bridge', label: 'Local Bridge', sublabel: '127.0.0.1', kind: 'process', tone: 'info', group: 'Desk', cardRef: { label: 'Bridge File', cardType: 'file', titleMatch: 'bridge' } },
            { id: 'n-ui', label: 'EG-Desk', sublabel: 'Side-Dock & Canvas', kind: 'end', tone: 'success', group: 'Desk', cardRef: { label: 'Ontology Map', cardType: 'ontology', titleMatch: '기억 지도' } },
          ],
          edges: [
            { from: 'n-agent', to: 'n-bridge', label: 'HTTP' },
            { from: 'n-bridge', to: 'n-ui', label: 'SSE', style: 'dashed', tone: 'success' },
          ],
        },
        {
          id: 'st-quad',
          type: 'quadrant',
          title: 'Priority 2x2 Matrix',
          subtitle: 'Impact vs Implementation Effort',
          xAxis: { low: 'Low Effort', high: 'High Effort' },
          yAxis: { low: 'Low Impact', high: 'High Impact' },
          quadrants: ['Quick Wins', 'Strategic Bets', 'Fill-Ins', 'Defer'],
          points: [
            { id: 'qp-1', label: 'Canvas Tour', x: 24, y: 88, tone: 'success', detail: 'Guides user across live cards', cardRef: { label: 'Live Browser', cardType: 'browser' } },
            { id: 'qp-2', label: 'Focus Capsule', x: 46, y: 82, tone: 'primary', detail: 'Unified floating toolbar' },
            { id: 'qp-3', label: 'Direct Edit', x: 68, y: 78, tone: 'info', detail: 'Lossless 1-click correction' },
            { id: 'qp-4', label: 'Compact TOC', x: 22, y: 58, tone: 'neutral', detail: 'Clean narrow Side-Dock' },
          ],
        },
        {
          id: 'st-cmp',
          type: 'compare',
          title: 'Before vs Studio Craft',
          mode: 'before-after',
          left: { heading: 'Before', tone: 'warning', points: ['Nested wireframe borders', '7-button header toolbar', 'Manual card hunting'] },
          right: { heading: 'After', tone: 'success', points: ['Tonal borderless editorial layers', '2 calm primary actions + overflow menu', '1-click Guided Canvas Tour'] },
          verdict: 'Editorial clarity with zero loss of power.',
        },
        {
          id: 'st-spot',
          type: 'spotlight',
          title: 'Linked Desk Cards',
          targets: [
            { label: 'Live Browser', cardType: 'browser', note: 'Inspect the live rendered preview' },
            { label: 'Source File', cardType: 'file', note: 'Review implementation directly' },
          ],
        },
        {
          id: 'st-actions',
          type: 'actions',
          title: 'Workbench Launch',
          items: [
            {
              label: 'Browser + File 분할 보기',
              detail: 'Open side-by-side 1.0x Focus Split',
              type: 'focus-split',
              tone: 'primary',
              primary: { label: 'Live Browser', cardType: 'browser' },
              secondary: { label: 'Source File', cardType: 'file' },
            },
          ],
        },
      ],
      steps: [
        {
          id: 'tour-1',
          title: 'Inspect Live Browser',
          caption: 'Glide to the live preview card on the Desk.',
          callout: '실시간 렌더링 결과를 여기서 바로 확인하세요',
          blockIds: ['st-hero', 'st-quad'],
          spotlight: [{ label: 'Live Browser', cardType: 'browser' }],
        },
        {
          id: 'tour-2',
          title: 'Review Source & Flow',
          caption: 'Jump to the File card linked from the flow diagram.',
          callout: '연결된 소스 파일로 바로 이동했습니다',
          blockIds: ['st-flow', 'st-spot'],
          spotlight: [{ label: 'Source File', cardType: 'file' }],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'decision-tradeoff-studio',
    description: 'Studio Craft 2-way decision brief combining hero framing, Option A vs Option B compare, 2x2 Risk vs Value quadrant, and interactive 2-way checklist for live decisionSummary readback.',
    recommendedLayout: 'compare',
    example: {
      title: 'Architecture Decision & Trade-Off Studio',
      subtitle: 'Compare options visually, inspect Risk vs Value, and check off your decision for instant agent feedback',
      layout: 'compare',
      accent: 'primary',
      displayMode: 'side-dock',
      source: { agent: 'claude-code', label: 'Claude Code Advisor' },
      tags: ['decision', 'trade-off', '2-way-checklist'],
      blocks: [
        {
          id: 'dt-hero',
          type: 'hero',
          eyebrow: 'DECISION STUDIO',
          headline: 'Choose the Best Path with Live 2-Way Sign-Off',
          lead: 'Review the option comparison and 2x2 value map below, then check off your approval items so the agent reads back your live decisionSummary.',
          tone: 'primary',
          badges: ['Compare', '2x2 Matrix', '2-Way Checklist'],
        },
        {
          id: 'dt-compare',
          type: 'compare',
          title: 'Option A vs Option B',
          mode: 'side-by-side',
          left: {
            heading: 'Option A: Incremental SSE Push',
            badge: 'Recommended',
            tone: 'success',
            summary: 'Reuse existing loopback bridge + atomic JSON store.',
            points: ['Zero extra daemon or port', 'Instant live updates (<20ms)', 'Clean rollback in 1 commit'],
          },
          right: {
            heading: 'Option B: Separate WebSocket Hub',
            badge: 'Heavier',
            tone: 'warning',
            summary: 'Introduce a dedicated stateful socket server.',
            points: ['Higher operational overhead', 'Requires new auth handshake', 'Better only for >50 concurrent clients'],
          },
          verdict: 'Option A delivers 95% of the benefit at 20% of the complexity.',
        },
        {
          id: 'dt-quad',
          type: 'quadrant',
          title: 'Risk vs Value Map',
          subtitle: 'Strategic positioning of each candidate',
          xAxis: { low: 'Low Risk', high: 'High Risk' },
          yAxis: { low: 'Low Value', high: 'High Value' },
          quadrants: ['Clear Winners', 'High-Reward Bets', 'Safe Fillers', 'Avoid'],
          points: [
            { id: 'dt-p1', label: 'Option A (SSE)', x: 22, y: 90, tone: 'success', detail: 'Fastest & safest path' },
            { id: 'dt-p2', label: 'Option B (WS)', x: 74, y: 78, tone: 'warning', detail: 'High setup complexity' },
            { id: 'dt-p3', label: 'Polling', x: 30, y: 24, tone: 'neutral', detail: 'Stale UX' },
          ],
        },
        {
          id: 'dt-check',
          type: 'checklist',
          title: 'Decision Sign-Off (Synced to Agent)',
          items: [
            { id: 'dec-1', label: 'Approve Option A (Incremental SSE Push)', detail: 'Keeps single loopback bridge and zero new ports', status: 'todo' },
            { id: 'dec-2', label: 'Keep High-Contrast AA verification required', detail: 'Mandatory before merge', status: 'done' },
            { id: 'dec-3', label: 'Proceed to implementation right away', detail: 'Agent reads this via egdesk_brief_get decisionSummary', status: 'todo' },
          ],
        },
      ],
      steps: [
        {
          id: 'dt-step-1',
          title: 'Frame the Trade-Off',
          caption: 'Compare Option A and Option B side-by-side.',
          callout: '두 대안의 핵심 장단점을 먼저 비교합니다',
          blockIds: ['dt-hero', 'dt-compare'],
        },
        {
          id: 'dt-step-2',
          title: 'Check Risk vs Value',
          caption: 'Inspect where each candidate lands on the 2x2 quadrant.',
          callout: '낮은 리스크 + 높은 가치 영역을 확인하세요',
          blockIds: ['dt-quad'],
        },
        {
          id: 'dt-step-3',
          title: 'Sign Off Decisions',
          caption: 'Toggle checkboxes to share decisions live with the agent.',
          callout: '체크한 결정이 에이전트에 즉시 전달됩니다',
          blockIds: ['dt-check'],
        },
      ],
    },
  }),
  Object.freeze({
    name: 'spatial-flow-walkthrough',
    description: 'Multi-level semantic-zoom spatial choreography walkthrough zooming smoothly from Desk Overview -> Entity Group (서버) -> Target Card -> Detail inspection with interactive 2-way checklist.',
    recommendedLayout: 'story',
    example: {
      title: 'Spatial Flow Desk Walkthrough',
      subtitle: 'Desk Overview -> 서버 그룹 -> 대상 카드 -> 세부 점검으로 이어지는 공간 줌 브리핑',
      layout: 'story',
      accent: 'primary',
      displayMode: 'side-dock',
      source: { agent: 'antigravity', label: 'Antigravity Spatial' },
      tags: ['semantic-zoom', 'spatial-tour', 'ontology', '2-way-checklist'],
      blocks: [
        {
          id: 'pz-hero',
          type: 'hero',
          eyebrow: 'SPATIAL FLOW CHOREOGRAPHY',
          headline: 'Desk Overview에서 세부 카드까지 부드러운 공간 브리핑',
          lead: '각 단계가 책상 전체 조망, 서버 엔티티 그룹, Supabase 대상 카드, 세부 스키마로 자연스럽게 줌 아크를 그리며 이동합니다.',
          tone: 'primary',
          badges: ['Desk -> Detail', 'Parabolic Arc', '2-Way Checklist'],
        },
        {
          id: 'pz-flow',
          type: 'flow',
          title: 'Spatial Zoom Hierarchy',
          direction: 'horizontal',
          nodes: [
            {
              id: 'pz-desk',
              label: '전체 책상',
              sublabel: '0.28x 조망',
              kind: 'start',
              tone: 'info',
              level: 'desk',
              zoomHint: 0.28,
              cardRef: {
                label: '전체 보기',
                level: 'desk',
                zoomHint: 0.28,
                canvasRect: { x: 0, y: 0, width: 1600, height: 1000 },
                note: '전체 보드와 그룹 배치를 한눈에 조망합니다',
              },
            },
            {
              id: 'pz-entity',
              label: '서버 그룹',
              sublabel: '0.72x 엔티티',
              kind: 'process',
              tone: 'primary',
              group: '서버',
              level: 'entity',
              parentRef: '전체 보기',
              zoomHint: 0.72,
              cardRef: {
                label: '서버 그룹',
                cardType: 'ontology',
                titleMatch: '서버',
                level: 'entity',
                parentRef: '전체 보기',
                zoomHint: 0.72,
                note: '서버 엔티티 프레임으로 부드럽게 확대합니다',
              },
            },
            {
              id: 'pz-card',
              label: 'Supabase',
              sublabel: '1.0x 카드',
              kind: 'store',
              tone: 'success',
              group: '서버',
              level: 'card',
              parentRef: '서버 그룹',
              zoomHint: 1.0,
              cardRef: {
                label: 'Supabase',
                cardType: 'browser',
                titleMatch: 'Supabase',
                level: 'card',
                parentRef: '서버 그룹',
                zoomHint: 1.0,
                note: 'Supabase 콘솔 카드에 1.0x 시점으로 포커스합니다',
              },
            },
            {
              id: 'pz-detail',
              label: 'DB 스키마 세부',
              sublabel: '1.55x 근접',
              kind: 'end',
              tone: 'warning',
              group: '서버',
              level: 'detail',
              parentRef: 'Supabase',
              zoomHint: 1.55,
              cardRef: {
                label: 'DB 스키마 세부',
                cardType: 'file',
                titleMatch: 'schema',
                level: 'detail',
                parentRef: 'Supabase',
                zoomHint: 1.55,
                note: '세부 마이그레이션과 정책 라인을 확인합니다',
              },
            },
          ],
          edges: [
            { from: 'pz-desk', to: 'pz-entity', label: '줌 인' },
            { from: 'pz-entity', to: 'pz-card', label: '포커스', tone: 'primary' },
            { from: 'pz-card', to: 'pz-detail', label: '세부 확대', style: 'dashed', tone: 'success' },
          ],
        },
        {
          id: 'pz-metrics',
          type: 'metrics',
          title: 'Choreography Profile',
          items: [
            { label: 'Hierarchy Depth', value: '4', unit: 'levels', tone: 'primary', caption: 'Desk -> Entity -> Card -> Detail' },
            { label: 'Arc Duration', value: '520', unit: 'ms', tone: 'info', caption: 'Parabolic easeInOutCubic' },
            { label: 'Reduced Motion', value: '0', unit: 'ms', tone: 'success', caption: 'Instant cut fallback' },
          ],
        },
        {
          id: 'pz-spot',
          type: 'spotlight',
          title: 'Spatial Tour Stops',
          caption: '각 계층을 클릭하면 해당 줌 레벨로 카메라가 부드럽게 이동합니다',
          targets: [
            {
              label: '전체 책상',
              level: 'desk',
              zoomHint: 0.28,
              canvasRect: { x: 0, y: 0, width: 1600, height: 1000 },
              note: '전체 작업 공간 조망',
            },
            {
              label: '서버 그룹',
              cardType: 'ontology',
              titleMatch: '서버',
              level: 'entity',
              parentRef: '전체 보기',
              zoomHint: 0.72,
              note: '서버 엔티티 클러스터 확인',
            },
            {
              label: 'Supabase',
              cardType: 'browser',
              titleMatch: 'Supabase',
              level: 'card',
              parentRef: '서버 그룹',
              zoomHint: 1.0,
              note: '라이브 DB 카드 집중 보기',
            },
            {
              label: 'DB 스키마 세부',
              cardType: 'file',
              titleMatch: 'schema',
              level: 'detail',
              parentRef: 'Supabase',
              zoomHint: 1.55,
              note: '세부 코드 영역 근접 확인',
            },
          ],
        },
        {
          id: 'pz-check',
          type: 'checklist',
          title: 'Walkthrough Sign-Off (Synced to Agent)',
          items: [
            { id: 'pz-c1', label: 'Desk Overview에서 전체 구조 확인 완료', detail: '0.28x 전체 조망에서 보드와 그룹 배치 점검', status: 'done' },
            { id: 'pz-c2', label: '서버 엔티티 그룹과 Supabase 카드 연결 확인', detail: '서버 그룹 -> Supabase 카드 줌 전환 검증', status: 'todo' },
            { id: 'pz-c3', label: 'DB 스키마 세부 영역 검토 승인', detail: '체크 시 에이전트 decisionSummary로 즉시 공유', status: 'todo' },
          ],
        },
      ],
      steps: [
        {
          id: 'pz-step-1',
          title: '전체 책상 조망',
          caption: '전체 작업 공간과 엔티티 그룹 배치를 먼저 훑어봅니다.',
          callout: '전체 책상 시점(0.28x)에서 시작합니다',
          level: 'desk',
          zoomHint: 0.28,
          blockIds: ['pz-hero', 'pz-flow'],
          spotlight: [{ label: '전체 책상', level: 'desk', zoomHint: 0.28, canvasRect: { x: 0, y: 0, width: 1600, height: 1000 } }],
        },
        {
          id: 'pz-step-2',
          title: '서버 그룹 확대',
          caption: '서버 엔티티 프레임으로 부드럽게 확대해 연결된 리소스를 봅니다.',
          callout: '서버 그룹 엔티티 프레임으로 이동했습니다',
          level: 'entity',
          parentRef: '전체 보기',
          zoomHint: 0.72,
          blockIds: ['pz-flow', 'pz-spot'],
          spotlight: [{ label: '서버 그룹', cardType: 'ontology', titleMatch: '서버', level: 'entity', parentRef: '전체 보기', zoomHint: 0.72 }],
        },
        {
          id: 'pz-step-3',
          title: 'Supabase 카드 포커스',
          caption: '서버 그룹 안의 Supabase 대상 카드에 1.0x 시점으로 집중합니다.',
          callout: 'Supabase 카드에서 운영 상태를 확인하세요',
          level: 'card',
          parentRef: '서버 그룹',
          zoomHint: 1.0,
          blockIds: ['pz-metrics', 'pz-spot'],
          spotlight: [{ label: 'Supabase', cardType: 'browser', titleMatch: 'Supabase', level: 'card', parentRef: '서버 그룹', zoomHint: 1.0 }],
        },
        {
          id: 'pz-step-4',
          title: 'DB 스키마 세부 점검',
          caption: '세부 영역으로 근접 확대해 확인하고 체크리스트로 승인합니다.',
          callout: '세부 검토 후 체크리스트에 결과를 표시해 주세요',
          level: 'detail',
          parentRef: 'Supabase',
          zoomHint: 1.55,
          blockIds: ['pz-spot', 'pz-check'],
          spotlight: [{ label: 'DB 스키마 세부', cardType: 'file', titleMatch: 'schema', level: 'detail', parentRef: 'Supabase', zoomHint: 1.55 }],
        },
      ],
    },
  }),
]);

export function getVisualBriefTemplate(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const rawKey = name.trim().toLowerCase();
  const key = rawKey === 'prezi-spatial-walkthrough' ? 'spatial-flow-walkthrough' : rawKey;
  return VISUAL_BRIEF_TEMPLATES.find(t => t.name === key) || null;
}

const ALERT_TONE_MAP = Object.freeze({
  NOTE: 'info',
  TIP: 'tip',
  IMPORTANT: 'info',
  WARNING: 'warning',
  CAUTION: 'danger',
});

const BLOCK_STEP_LABELS = Object.freeze({
  hero: '개요',
  metrics: '핵심 지표',
  flow: '흐름도',
  compare: '비교',
  code: '코드',
  checklist: '체크리스트',
  callout: '핵심 노트',
  spotlight: '관련 카드',
  'bar-chart': '비교 차트',
  timeline: '진행 타임라인',
  tabs: '멀티 뷰 탭',
  layers: '아키텍처 계층',
  sequence: '시퀀스 다이어그램',
  actions: '빠른 실행',
  quadrant: '2×2 매트릭스',
});

const COMPARE_LEFT_RE = /^(?:before|수정\s*전|변경\s*전|기존|현재|pros?|장점|as[- ]?is|option\s*a)$/i;
const COMPARE_RIGHT_RE = /^(?:after|수정\s*후|변경\s*후|개선|제안|cons?|단점|to[- ]?be|option\s*b)$/i;

function stripInlineMd(str) {
  return String(str || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();
}

function tryParseBarChartBullets(bullets, heading, nextId) {
  if (!Array.isArray(bullets) || bullets.length < 2 || bullets.length > VISUAL_BRIEF_LIMITS.maxBarChartItems) return null;
  const parsed = [];
  for (const raw of bullets) {
    const clean = stripInlineMd(raw);
    const m = /^([^:]{1,64}):\s*(\d+(?:\.\d+)?)\s*(%)(?:\s*\(([^)]{1,100})\))?$/.exec(clean);
    if (!m) return null;
    const val = Number(m[2]);
    if (!Number.isFinite(val) || val < 0) return null;
    const tone = val >= 85 ? 'success' : val >= 50 ? 'primary' : val >= 25 ? 'warning' : 'danger';
    parsed.push({
      label: cleanSingleLine(m[1], 64),
      value: val,
      tone,
      ...(m[4] ? { caption: cleanSingleLine(m[4], 120) } : {}),
    });
  }
  return {
    id: nextId('chart'),
    type: 'bar-chart',
    ...(heading ? { title: heading } : {}),
    unit: '%',
    max: 100,
    items: parsed,
  };
}

function tryParseMetricsBullets(bullets, heading, nextId) {
  if (!Array.isArray(bullets) || bullets.length < 2 || bullets.length > VISUAL_BRIEF_LIMITS.maxMetrics) return null;
  const parsed = [];
  for (const raw of bullets) {
    const clean = stripInlineMd(raw);
    const m = /^([^:]{1,64}):\s*([+-]?[$₩€]?\d[\d.,/]*)(?:\s*([A-Za-z%가-힣/]{1,16}))?(?:\s*(?:->|→)\s*([+-]?[$₩€]?\d[\d.,/]*)(?:\s*([A-Za-z%가-힣/]{1,16}))?)?(?:\s*\(([^)]{1,80})\))?$/.exec(clean);
    if (!m) return null;
    const label = cleanSingleLine(m[1], 64);
    const firstVal = m[2];
    const firstUnit = m[3] || '';
    const secondVal = m[4] || '';
    const secondUnit = m[5] || firstUnit;
    const note = m[6] || '';
    if (secondVal) {
      const n1 = Number(firstVal.replace(/[,$₩€]/g, ''));
      const n2 = Number(secondVal.replace(/[,$₩€]/g, ''));
      const trend = Number.isFinite(n1) && Number.isFinite(n2) ? (n2 > n1 ? 'up' : n2 < n1 ? 'down' : 'flat') : undefined;
      parsed.push({
        label,
        value: secondVal,
        ...(secondUnit ? { unit: secondUnit } : {}),
        delta: note || `${firstVal}${firstUnit} -> ${secondVal}${secondUnit}`,
        ...(trend ? { trend } : {}),
        tone: 'primary',
      });
    } else {
      parsed.push({
        label,
        value: firstVal,
        ...(firstUnit ? { unit: firstUnit } : {}),
        ...(note ? { delta: note } : {}),
        tone: /fail|error|실패|오류/i.test(label) && !/^[$₩€]?0(?:\.0+)?$/.test(firstVal) ? 'danger' : 'success',
      });
    }
  }
  return {
    id: nextId('kpi'),
    type: 'metrics',
    ...(heading ? { title: heading } : {}),
    items: parsed,
  };
}

function tryParseTimelineItems(rawEntries, heading, nextId) {
  if (!Array.isArray(rawEntries) || rawEntries.length < 2) return null;
  const items = [];
  for (const entry of rawEntries.slice(0, VISUAL_BRIEF_LIMITS.maxTimelineItems)) {
    const clean = stripInlineMd(entry.text);
    let time = entry.time || '';
    let title = '';
    let detail = '';
    const tsMatch = /^(\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?:\s*[A-Za-z]{2,4})?|\d+단계|Phase\s*\d+|Step\s*\d+|Wave\s*\d+)\s*[:|-]\s*(.+)$/i.exec(clean);
    if (tsMatch) {
      time = cleanSingleLine(tsMatch[1], 40);
      const rest = tsMatch[2];
      const splitIdx = rest.indexOf(': ');
      if (splitIdx > 0 && splitIdx < 80) {
        title = cleanSingleLine(rest.slice(0, splitIdx), 120);
        detail = cleanSingleLine(rest.slice(splitIdx + 2), 300);
      } else {
        title = cleanSingleLine(rest, 120);
      }
    } else {
      const colonIdx = clean.indexOf(': ');
      const dashIdx = clean.indexOf(' - ');
      if (colonIdx > 0 && colonIdx < 80) {
        title = cleanSingleLine(clean.slice(0, colonIdx), 120);
        detail = cleanSingleLine(clean.slice(colonIdx + 2), 300);
      } else if (dashIdx > 0 && dashIdx < 80) {
        title = cleanSingleLine(clean.slice(0, dashIdx), 120);
        detail = cleanSingleLine(clean.slice(dashIdx + 3), 300);
      } else {
        title = cleanSingleLine(clean, 120);
      }
    }
    if (!title) continue;
    let status = 'done';
    if (/\((?:진행\s*중|active|in[- ]progress)\)/i.test(clean)) status = 'active';
    else if (/\((?:예정|upcoming|todo|planned)\)/i.test(clean)) status = 'upcoming';
    else if (/\((?:주의|경고|warn|warning|blocked)\)/i.test(clean)) status = 'warn';
    items.push({
      ...(time ? { time } : {}),
      title,
      ...(detail ? { detail } : {}),
      status,
    });
  }
  if (items.length < 2) return null;
  return {
    id: nextId('tl'),
    type: 'timeline',
    ...(heading ? { title: heading } : {}),
    items,
  };
}

function parseSequenceLine(trimmed, { requireDoubleArrow = false } = {}) {
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx <= 0) return null;
  const msg = trimmed.slice(colonIdx + 1).trim();
  if (!msg) return null;
  const lhs = trimmed.slice(0, colonIdx);
  const dashIdx = lhs.indexOf('-');
  if (dashIdx <= 0) return null;
  const rest = lhs.slice(dashIdx);
  let arrow = '';
  if (rest.startsWith('-->>')) arrow = '-->>';
  else if (rest.startsWith('->>')) arrow = '->>';
  else if (!requireDoubleArrow && rest.startsWith('-->')) arrow = '-->';
  else if (!requireDoubleArrow && rest.startsWith('->')) arrow = '->';
  if (!arrow) return null;
  const from = lhs.slice(0, dashIdx).trim();
  const to = lhs.slice(dashIdx + arrow.length).trim();
  if (!from || !to) return null;
  return { from, arrow, to, msg };
}

function parseSequenceLines(rawLines, heading, nextId) {
  const actors = [];
  const actorMap = new Map();
  const messages = [];
  const ensureActor = rawLabel => {
    const label = cleanSingleLine(rawLabel, 40);
    if (!label) return null;
    const key = label.toLowerCase();
    if (actorMap.has(key)) return actorMap.get(key);
    if (actors.length >= VISUAL_BRIEF_LIMITS.maxSeqActors) return null;
    const id = `a${actors.length + 1}`;
    actors.push({ id, label, kind: actors.length === 0 ? 'agent' : 'service', tone: actors.length === 0 ? 'primary' : 'neutral' });
    actorMap.set(key, id);
    return id;
  };
  for (const line of rawLines) {
    const trimmed = String(line || '').trim();
    if (!trimmed || /^participant\s+/i.test(trimmed)) continue;
    const m = parseSequenceLine(trimmed);
    if (!m) continue;
    const from = ensureActor(m.from);
    const to = ensureActor(m.to);
    const msgLabel = cleanSingleLine(m.msg, 80);
    if (!from || !to || !msgLabel) continue;
    messages.push({
      from,
      to,
      label: msgLabel,
      style: m.arrow.startsWith('--') ? 'dashed' : 'solid',
      tone: m.arrow.startsWith('--') ? 'success' : 'neutral',
    });
    if (messages.length >= VISUAL_BRIEF_LIMITS.maxSeqMessages) break;
  }
  if (actors.length < 2 || messages.length < 1) return null;
  return {
    id: nextId('seq'),
    type: 'sequence',
    ...(heading ? { title: heading } : {}),
    actors,
    messages,
  };
}

function splitQuadrantAxis(rest) {
  const sepMatch = /(?:->|→|\|)/.exec(rest);
  if (!sepMatch) return null;
  const low = rest.slice(0, sepMatch.index).trim();
  const high = rest.slice(sepMatch.index + sepMatch[0].length).trim();
  if (!low || !high) return null;
  return { low, high };
}

function parseQuadrantLines(rawLines, heading, nextId) {
  let xAxis = { low: 'Low', high: 'High' };
  let yAxis = { low: 'Low', high: 'High' };
  let quadrants = null;
  const points = [];
  for (const rawLine of rawLines) {
    const trimmed = String(rawLine || '').trim();
    if (!trimmed) continue;
    const axisPrefix = /^([xy])(?:Axis)?\s*:\s*/i.exec(trimmed);
    if (axisPrefix) {
      const split = splitQuadrantAxis(trimmed.slice(axisPrefix[0].length));
      if (split) {
        const parsedAxis = {
          low: cleanSingleLine(split.low, 32) || 'Low',
          high: cleanSingleLine(split.high, 32) || 'High',
        };
        if (axisPrefix[1].toLowerCase() === 'x') xAxis = parsedAxis;
        else yAxis = parsedAxis;
        continue;
      }
    }
    const qMatch = /^quadrants?\s*:\s*(.+)$/i.exec(trimmed);
    if (qMatch) {
      const parts = qMatch[1].split('|').map(s => cleanSingleLine(s, 36));
      if (parts.length >= 2) quadrants = [parts[0] || '', parts[1] || '', parts[2] || '', parts[3] || ''];
      continue;
    }
    const coordMatch = /\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)(?:\s*(?:\||:|-)\s*(.+))?$/.exec(trimmed);
    const rawLabel = coordMatch ? trimmed.slice(0, coordMatch.index).replace(/^[-*+]\s+/, '').trim() : '';
    if (coordMatch && rawLabel) {
      const label = cleanSingleLine(stripInlineMd(rawLabel), 40);
      const x = Number(coordMatch[1]);
      const y = Number(coordMatch[2]);
      const detail = coordMatch[3] ? cleanSingleLine(stripInlineMd(coordMatch[3]), 140) : '';
      if (label && Number.isFinite(x) && Number.isFinite(y)) {
        const tone = y >= 65 && x <= 50 ? 'success' : y >= 65 ? 'primary' : y <= 35 && x >= 60 ? 'danger' : 'neutral';
        points.push({
          id: `qp-${points.length + 1}`,
          label,
          x: Math.max(0, Math.min(100, x)),
          y: Math.max(0, Math.min(100, y)),
          tone,
          ...(detail ? { detail } : {}),
        });
      }
      if (points.length >= VISUAL_BRIEF_LIMITS.maxQuadrantPoints) break;
    }
  }
  if (!points.length) return null;
  return {
    id: nextId('quad'),
    type: 'quadrant',
    ...(heading ? { title: heading } : {}),
    xAxis,
    yAxis,
    ...(quadrants ? { quadrants } : {}),
    points,
  };
}

function looksLikeUnifiedDiff(codeLines) {
  let adds = 0;
  let dels = 0;
  for (const line of codeLines) {
    if (/^@@\s+-\d+/.test(line)) return true;
    if (line.startsWith('+') && !line.startsWith('+++')) adds++;
    else if (line.startsWith('-') && !line.startsWith('---')) dels++;
  }
  return adds >= 1 && dels >= 1 && (adds + dels) >= 2;
}

function inferMatrixCellTone(text) {
  if (/^(?:pass|ok|done|yes|instant|clean|100%|완료|통과|개선|추천|권장|0\s*fail)/i.test(text)) return 'success';
  if (/^(?:fail|error|blocked|no|none|unsafe|실패|오류|차단|불가)/i.test(text)) return 'danger';
  if (/^(?:warn|slow|partial|legacy|주의|지연|보통)/i.test(text)) return 'warning';
  return 'neutral';
}

function parseMarkdownTableBlock(headers, rawRows, heading, nextId) {
  if (!Array.isArray(headers) || headers.length < 2 || !Array.isArray(rawRows) || rawRows.length === 0) return null;
  const cleanHeaders = headers.map(h => cleanSingleLine(stripInlineMd(h), 48));
  const cleanRows = rawRows.map(cols => cols.map(c => cleanSingleLine(stripInlineMd(c), 120)));

  // 2-column (| Before | After | or | 장점 | 단점 |) or 3-column (| 항목 | 수정 전 | 수정 후 |) compare table
  const cmpOffset = cleanHeaders.length === 2 ? 0 : cleanHeaders.length === 3 ? 1 : -1;
  if (cmpOffset >= 0 && COMPARE_LEFT_RE.test(cleanHeaders[cmpOffset]) && COMPARE_RIGHT_RE.test(cleanHeaders[cmpOffset + 1])) {
    const leftHeading = cleanHeaders[cmpOffset];
    const rightHeading = cleanHeaders[cmpOffset + 1];
    const mode = /pros?|장점/i.test(leftHeading) ? 'pros-cons' : 'before-after';
    const formatCell = (row, colIdx) => (cmpOffset === 1 && row[0] && row[colIdx] ? `${row[0]}: ${row[colIdx]}` : row[colIdx]);
    const leftPoints = cleanRows.map(r => formatCell(r, cmpOffset)).filter(Boolean).slice(0, VISUAL_BRIEF_LIMITS.maxComparePoints);
    const rightPoints = cleanRows.map(r => formatCell(r, cmpOffset + 1)).filter(Boolean).slice(0, VISUAL_BRIEF_LIMITS.maxComparePoints);
    if (leftPoints.length > 0 && rightPoints.length > 0) {
      return {
        id: nextId('cmp'),
        type: 'compare',
        title: heading || `${leftHeading} vs ${rightHeading}`,
        mode,
        left: { heading: leftHeading, tone: mode === 'before-after' ? 'warning' : 'success', points: leftPoints },
        right: { heading: rightHeading, tone: mode === 'pros-cons' ? 'warning' : 'success', points: rightPoints },
      };
    }
  }

  // 2-column KPI table -> metrics strip when all values parse as KPI metrics
  if (cleanHeaders.length === 2 && cleanRows.length >= 2 && cleanRows.length <= VISUAL_BRIEF_LIMITS.maxMetrics) {
    const asBullets = cleanRows.filter(r => r[0] && r[1]).map(r => `${r[0]}: ${r[1]}`);
    const maybeMetrics = tryParseMetricsBullets(asBullets, heading, nextId);
    if (maybeMetrics) return maybeMetrics;
  }

  // General 2+ column decision/spec matrix (requires >= 2 non-empty value columns)
  const colEntries = cleanHeaders
    .slice(1, 1 + VISUAL_BRIEF_LIMITS.maxMatrixCols)
    .map((header, idx) => ({ header, colIndex: idx + 1 }))
    .filter(entry => Boolean(entry.header));
  if (colEntries.length < 2) {
    const summaryLines = [];
    for (const r of cleanRows.slice(0, VISUAL_BRIEF_LIMITS.maxMatrixRows)) {
      const cells = r.filter(Boolean);
      if (cells.length === 0) continue;
      summaryLines.push(cells.length >= 2 ? `${cells[0]}: ${cells.slice(1).join(' | ')}` : cells[0]);
    }
    if (!summaryLines.length) return null;
    const fallbackTitle = heading || cleanHeaders.filter(Boolean).join(' / ');
    if (summaryLines.length <= VISUAL_BRIEF_LIMITS.maxCalloutBullets) {
      return {
        id: nextId('sec'),
        type: 'callout',
        tone: 'info',
        ...(fallbackTitle ? { title: fallbackTitle } : {}),
        bullets: summaryLines,
      };
    }
    return {
      id: nextId('sec'),
      type: 'callout',
      tone: 'info',
      ...(fallbackTitle ? { title: fallbackTitle } : {}),
      body: summaryLines.join('\n'),
    };
  }
  const matrixCols = colEntries.map(entry => entry.header);
  const matrixRows = [];
  for (const r of cleanRows.slice(0, VISUAL_BRIEF_LIMITS.maxMatrixRows)) {
    const rawLabel = r[0];
    if (!rawLabel) continue;
    const recommended = /(?:\(추천\)|\[추천\]|recommended|★|⭐)/i.test(rawLabel);
    const label = cleanSingleLine(rawLabel.replace(/\s*(?:\(추천\)|\[추천\]|\(recommended\)|★|⭐)\s*/gi, ' '), 80) || rawLabel;
    const cells = colEntries.map(entry => {
      const text = r[entry.colIndex] || '-';
      return { text, tone: inferMatrixCellTone(text) };
    });
    matrixRows.push({ label, ...(recommended ? { recommended: true } : {}), cells });
  }
  if (!matrixCols.length || !matrixRows.length) return null;
  return {
    id: nextId('matrix'),
    type: 'checklist',
    variant: 'matrix',
    ...(heading ? { title: heading } : {}),
    columns: matrixCols,
    rows: matrixRows,
  };
}

function coalesceCompareBlocks(blocks, nextId) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const a = blocks[i];
    const b = blocks[i + 1];
    if (
      a && b
      && a.type === 'callout' && b.type === 'callout'
      && typeof a.title === 'string' && typeof b.title === 'string'
      && COMPARE_LEFT_RE.test(a.title.trim()) && COMPARE_RIGHT_RE.test(b.title.trim())
    ) {
      const mode = /pros?|장점/i.test(a.title) ? 'pros-cons' : /before|전|기존|as[- ]?is/i.test(a.title) ? 'before-after' : 'side-by-side';
      out.push({
        id: nextId('cmp'),
        type: 'compare',
        title: `${a.title} vs ${b.title}`,
        mode,
        left: {
          heading: a.title,
          tone: mode === 'before-after' ? 'warning' : 'neutral',
          ...(a.body ? { summary: a.body } : {}),
          ...(Array.isArray(a.bullets) && a.bullets.length ? { points: a.bullets } : {}),
        },
        right: {
          heading: b.title,
          tone: mode === 'pros-cons' ? 'warning' : 'success',
          ...(b.body ? { summary: b.body } : {}),
          ...(Array.isArray(b.bullets) && b.bullets.length ? { points: b.bullets } : {}),
        },
      });
      i++; // consume pair
    } else {
      out.push(a);
    }
  }
  return out;
}

/**
 * Pure deterministic converter from structured Markdown into a validated Visual Brief v2.5/v3 payload.
 * Automatically upgrades real-world Markdown into rich visual blocks:
 *   - `# Heading` + lead text -> `hero` block
 *   - Percentage bullet lists (`- UI: 85%`) -> `bar-chart` SVG block
 *   - Numeric KPI / transition bullets (`- **속도**: 10ms -> 4ms`) -> `metrics` KPI strip
 *   - Paired `### Before` / `### After` (or `수정 전`/`수정 후`, `장점`/`단점`) -> 2-col `compare` block
 *   - Numbered phase lists / timestamped entries -> `timeline` block
 *   - Fenced code blocks (`diff` -> diff code block, `flow` -> SVG flow diagram, others -> snippet)
 *   - GFM callouts (`> [!TIP]`, `> [!WARNING]`, `> [!CAUTION]`, `> [!NOTE]`) -> `callout` blocks
 *   - Markdown pipe tables -> `checklist` (`variant: 'matrix'`) decision matrix
 *   - Task lists (`- [x]`, `- [ ]`, `- [~]`) -> `checklist` block
 *   - Arrow pipelines (`A -> B -> C`) -> `flow` SVG node-edge diagram
 *   - Auto-generates guided `steps[]` when >= 3 blocks are produced (unless `autoSteps: false`)
 */
export function markdownToVisualBrief(markdown, options = {}) {
  try {
    return markdownToVisualBriefInner(markdown, PLAIN_OBJ(options) ? options : {});
  } catch {
    return { ok: false, errors: ['brief markdown could not be parsed safely'] };
  }
}

function markdownToVisualBriefInner(markdown, {
  title = '',
  subtitle = '',
  layout = 'story',
  displayMode = 'auto',
  accent = 'primary',
  source = null,
  tags = [],
  autoSteps = true,
  now = Date.now(),
} = {}) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return { ok: false, errors: ['markdown: non-empty markdown string is required'] };
  }
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let detectedTitle = cleanSingleLine(title, VISUAL_BRIEF_LIMITS.maxTitleChars);
  let blocks = [];
  let blockSeq = 0;
  let currentHeading = '';
  let proseBuf = [];
  let bulletBuf = [];
  let taskBuf = [];
  let orderedBuf = [];

  const nextId = prefix => `${prefix}-${++blockSeq}`;

  const flushBuffers = () => {
    if (taskBuf.length > 0) {
      blocks.push({
        id: nextId('chk'),
        type: 'checklist',
        ...(currentHeading ? { title: currentHeading } : {}),
        items: taskBuf.slice(0, VISUAL_BRIEF_LIMITS.maxChecklistItems),
      });
      taskBuf = [];
    }
    if (orderedBuf.length > 0) {
      const tl = tryParseTimelineItems(orderedBuf, currentHeading, nextId);
      if (tl) {
        blocks.push(tl);
      } else {
        const fallbackBullets = orderedBuf
          .map(o => cleanSingleLine(stripInlineMd(o.text), 180))
          .filter(Boolean)
          .slice(0, VISUAL_BRIEF_LIMITS.maxCalloutBullets);
        if (fallbackBullets.length > 0) {
          blocks.push({
            id: nextId('sec'),
            type: 'callout',
            tone: 'info',
            ...(currentHeading ? { title: currentHeading } : {}),
            bullets: fallbackBullets,
          });
        }
      }
      orderedBuf = [];
    }
    const prose = proseBuf.join('\n').trim();
    const cleanProse = cleanMultiLine(prose, 600);
    const rawBullets = bulletBuf.slice();
    const bullets = rawBullets
      .map(b => cleanSingleLine(stripInlineMd(b), 180))
      .filter(Boolean)
      .slice(0, VISUAL_BRIEF_LIMITS.maxCalloutBullets);
    proseBuf = [];
    bulletBuf = [];

    if (!cleanProse && bullets.length === 0) return;

    // First prose block right after H1 becomes Hero
    if (blocks.length === 0 && detectedTitle && !currentHeading) {
      blocks.push({
        id: nextId('hero'),
        type: 'hero',
        headline: detectedTitle,
        ...(prose ? { lead: prose } : {}),
        ...(bullets.length ? { badges: bullets.slice(0, VISUAL_BRIEF_LIMITS.maxBadges).map(b => b.slice(0, 36)) } : {}),
        tone: accent || 'primary',
      });
      return;
    }

    // Smart auto-design for pure bullet groups (skip if heading is a Compare side like Before/After)
    const isCompareSide = currentHeading && (COMPARE_LEFT_RE.test(currentHeading.trim()) || COMPARE_RIGHT_RE.test(currentHeading.trim()));
    if (!prose && rawBullets.length >= 2 && !isCompareSide) {
      // 1) Timestamped / phase-prefixed bullet list -> timeline
      const allTimestamped = rawBullets.every(b => /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}(?:\s*[A-Za-z]{2,4})?|\d+단계|Phase\s*\d+|Step\s*\d+|Wave\s*\d+)\s*[:|-]\s*/i.test(stripInlineMd(b)));
      if (allTimestamped) {
        const tl = tryParseTimelineItems(rawBullets.map(b => ({ text: b })), currentHeading, nextId);
        if (tl) { blocks.push(tl); return; }
      }
      // 2) Uniform percentage list -> bar-chart
      const chart = tryParseBarChartBullets(rawBullets, currentHeading, nextId);
      if (chart) { blocks.push(chart); return; }
      // 3) Numeric KPI / transition bullets -> metrics strip
      const metrics = tryParseMetricsBullets(rawBullets, currentHeading, nextId);
      if (metrics) { blocks.push(metrics); return; }
    }

    // Sequence lines shortcut: `A ->> B: message` / `B -->> A: reply`
    if (prose && !bullets.length) {
      const proseLines = prose.split('\n').map(l => l.trim()).filter(Boolean);
      if (proseLines.length >= 1 && proseLines.every(l => Boolean(parseSequenceLine(l, { requireDoubleArrow: true })))) {
        const seqBlock = parseSequenceLines(proseLines, currentHeading, nextId);
        if (seqBlock) { blocks.push(seqBlock); return; }
      }
    }

    // Arrow chain shortcut: `A -> B -> C`
    if (prose && !bullets.length && !prose.includes('\n') && (prose.includes('->') || prose.includes('=>'))) {
      const parts = prose.split(/(?:->|=>)/).map(s => cleanSingleLine(s, 60)).filter(Boolean);
      if (parts.length >= 2) {
        blocks.push({
          id: nextId('flow'),
          type: 'flow',
          ...(currentHeading ? { title: currentHeading } : {}),
          direction: 'horizontal',
          nodes: parts.slice(0, VISUAL_BRIEF_LIMITS.maxFlowNodes).map((label, idx) => ({
            id: `n${idx + 1}`,
            label,
            kind: idx === 0 ? 'start' : idx === parts.length - 1 ? 'end' : 'process',
            tone: idx === 0 || idx === parts.length - 1 ? 'primary' : 'neutral',
          })),
        });
        return;
      }
    }

    blocks.push({
      id: nextId('sec'),
      type: 'callout',
      tone: 'info',
      ...(currentHeading ? { title: currentHeading } : {}),
      ...(cleanProse ? { body: cleanProse } : {}),
      ...(bullets.length ? { bullets } : {}),
    });
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // Ignore pure Markdown horizontal rules (---, ***, ___)
    if (/^([-*_])(?:\s*\1){2,}$/.test(trimmed)) {
      flushBuffers();
      i++;
      continue;
    }

    // Fenced code block (``` or ~~~)
    const fence = /^(`{3,}|~{3,})([A-Za-z0-9_.-]*)\s*(.*)$/.exec(trimmed);
    if (fence) {
      flushBuffers();
      const fenceChar = fence[1][0];
      const fenceLen = fence[1].length;
      const isClosingFence = line => {
        const t = line.trim();
        if (t.length < fenceLen) return false;
        for (let k = 0; k < t.length; k++) {
          if (t[k] !== fenceChar) return false;
        }
        return true;
      };
      const lang = fence[2].toLowerCase();
      const rawMeta = cleanSingleLine(fence[3], 120);
      const metaMatch = /^(?:filename|file|title)=["']?([^"'\s]+)["']?/i.exec(rawMeta);
      const fenceMeta = metaMatch ? cleanSingleLine(metaMatch[1], 120) : rawMeta;
      const codeLines = [];
      i++;
      while (i < lines.length && !isClosingFence(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing fence
      const joined = codeLines.join('\n').trim();
      if ((lang === 'sequence' || lang === 'seq') && joined) {
        const seqBlock = parseSequenceLines(codeLines, currentHeading, nextId);
        if (seqBlock) {
          blocks.push(seqBlock);
          continue;
        }
      }
      if ((lang === 'quadrant' || lang === 'matrix2x2') && joined) {
        const quadBlock = parseQuadrantLines(codeLines, currentHeading, nextId);
        if (quadBlock) {
          blocks.push(quadBlock);
          continue;
        }
      }
      if (lang === 'flow' && joined) {
        const nodes = [];
        const labelToId = new Map();
        const usedFlowIds = new Set();
        const edges = [];
        const ensureFlowNode = (label, kind) => {
          const key = label.toLowerCase();
          if (labelToId.has(key)) return labelToId.get(key);
          const slug = key.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
          const baseId = slug ? `n_${slug}`.slice(0, 32) : `n_${nodes.length + 1}`;
          const id = allocateUniqueToken(baseId, usedFlowIds, nodes.length + 1);
          labelToId.set(key, id);
          nodes.push({ id, label, kind });
          return id;
        };
        for (const fl of codeLines) {
          const arrowParts = fl.split(/(?:->|=>)/).map(s => cleanSingleLine(s, 60)).filter(Boolean);
          if (arrowParts.length < 2) continue;
          let prevId = null;
          for (let k = 0; k < arrowParts.length; k++) {
            const label = arrowParts[k];
            const kind = k === 0 ? 'start' : k === arrowParts.length - 1 ? 'end' : 'process';
            const id = ensureFlowNode(label, kind);
            if (prevId && prevId !== id) edges.push({ from: prevId, to: id });
            prevId = id;
          }
        }
        if (nodes.length >= 2) {
          blocks.push({
            id: nextId('flow'),
            type: 'flow',
            ...(currentHeading ? { title: currentHeading } : {}),
            nodes,
            edges,
          });
          continue;
        }
      }
      const cleanedCode = cleanCodeText(codeLines.join('\n'), VISUAL_BRIEF_LIMITS.maxCodeChars, VISUAL_BRIEF_LIMITS.maxCodeLines);
      if (cleanedCode.trim()) {
        const isDiff = lang === 'diff' || lang === 'patch' || (!lang && looksLikeUnifiedDiff(codeLines));
        blocks.push({
          id: nextId('code'),
          type: 'code',
          ...(currentHeading ? { title: currentHeading } : {}),
          ...(fenceMeta ? { filename: fenceMeta } : {}),
          ...(lang ? { language: lang } : {}),
          kind: isDiff ? 'diff' : 'snippet',
          content: codeLines.join('\n'),
        });
      }
      continue;
    }

    // Markdown pipe table (with or without outer pipes: header + separator + >=1 row)
    if (trimmed.includes('|') && i + 2 < lines.length && /^\|?[\s:]*-{3,}[\s:]*(?:\|[\s:]*-{3,}[\s:]*)+\|?$/.test(lines[i + 1].trim())) {
      flushBuffers();
      const splitCells = rowLine => rowLine.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => cleanSingleLine(c, 120));
      const headers = splitCells(trimmed);
      i += 2; // skip header & separator
      const rawTableRows = [];
      while (i < lines.length && lines[i].trim().includes('|') && !/^([-*_])(?:\s*\1){2,}$/.test(lines[i].trim())) {
        const cols = splitCells(lines[i]);
        if (cols.length >= 2 && cols.some(Boolean)) {
          rawTableRows.push(cols);
        }
        i++;
      }
      const tableBlock = parseMarkdownTableBlock(headers, rawTableRows, currentHeading, nextId);
      if (tableBlock) blocks.push(tableBlock);
      continue;
    }

    // Blockquote / GFM Alert (> [!TIP], > [!WARNING], etc.)
    if (trimmed.startsWith('>')) {
      flushBuffers();
      const quoteLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      let tone = 'info';
      let calloutTitle = currentHeading || '';
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(quoteLines[0] || '');
      if (alertMatch) {
        const alertKey = alertMatch[1].toUpperCase();
        tone = Object.hasOwn(ALERT_TONE_MAP, alertKey) ? ALERT_TONE_MAP[alertKey] : 'info';
        const inlineRest = cleanSingleLine(alertMatch[2], 600);
        quoteLines.shift();
        const remainingNonEmpty = quoteLines.some(l => l.trim().length > 0);
        if (remainingNonEmpty) {
          calloutTitle = cleanSingleLine(inlineRest, 120) || alertMatch[1].toUpperCase();
        } else if (inlineRest) {
          // Support single-line alerts like `> [!TIP] Keep this brief pinned.`
          calloutTitle = alertMatch[1].toUpperCase();
          quoteLines.push(inlineRest);
        }
      }
      const alertProse = [];
      const alertBullets = [];
      for (const qLine of quoteLines) {
        const qb = /^[-*+]\s+(.+)$/.exec(qLine.trim());
        if (qb) {
          const cleanAlertBullet = cleanSingleLine(stripInlineMd(qb[1]), 220);
          if (cleanAlertBullet) alertBullets.push(cleanAlertBullet);
        } else if (qLine.trim()) {
          alertProse.push(stripInlineMd(qLine));
        }
      }
      const body = cleanMultiLine(alertProse.join('\n'), 600);
      if (body || alertBullets.length > 0) {
        blocks.push({
          id: nextId('callout'),
          type: 'callout',
          tone,
          ...(calloutTitle ? { title: calloutTitle } : {}),
          ...(body ? { body } : {}),
          ...(alertBullets.length ? { bullets: alertBullets.slice(0, VISUAL_BRIEF_LIMITS.maxCalloutBullets) } : {}),
        });
      }
      continue;
    }

    // Headings (H1..H4)
    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      flushBuffers();
      const level = hMatch[1].length;
      const text = cleanSingleLine(hMatch[2], 140);
      if (level === 1 && !detectedTitle) {
        detectedTitle = text;
        currentHeading = '';
      } else {
        currentHeading = text;
      }
      i++;
      continue;
    }

    // Task list items (`- [x] ...`, `1. [ ] ...`, `  - [~] ...`) -> interactive 2-way checklist
    const taskMatch = /^(?:[-*+]|\d+[.)])\s+\[([ xX~!])\]\s+(.+)$/.exec(trimmed);
    if (taskMatch) {
      const mark = taskMatch[1].toLowerCase();
      const status = mark === 'x' ? 'done' : mark === '~' ? 'in-progress' : mark === '!' ? 'warn' : 'todo';
      const cleaned = stripInlineMd(taskMatch[2]);
      const splitDash = cleaned.indexOf(' - ');
      const splitColon = cleaned.indexOf(': ');
      let label = cleaned;
      let detail = '';
      if (splitDash > 2 && splitDash < 90) {
        label = cleaned.slice(0, splitDash);
        detail = cleaned.slice(splitDash + 3);
      } else if (splitColon > 2 && splitColon < 90) {
        label = cleaned.slice(0, splitColon);
        detail = cleaned.slice(splitColon + 2);
      }
      const cleanTaskLabel = cleanSingleLine(label, 180);
      if (cleanTaskLabel) {
        taskBuf.push({
          label: cleanTaskLabel,
          ...(detail ? { detail: cleanSingleLine(detail, 260) } : {}),
          status,
        });
      }
      i++;
      continue;
    }

    // Numbered chronological/phase list items (1. **1단계**: ...)
    const orderedMatch = /^(\d+)[.)]\s+(.+)$/.exec(trimmed);
    if (orderedMatch) {
      orderedBuf.push({ time: `Step ${orderedMatch[1]}`, text: orderedMatch[2] });
      i++;
      continue;
    }

    // Regular bullets
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      const cleanBullet = cleanSingleLine(bulletMatch[1], 220);
      if (cleanBullet) bulletBuf.push(cleanBullet);
      i++;
      continue;
    }

    if (!trimmed) {
      flushBuffers();
    } else {
      proseBuf.push(trimmed);
    }
    i++;
  }
  flushBuffers();

  // Coalesce consecutive Before/After or Pros/Cons sections into 2-column compare blocks
  blocks = coalesceCompareBlocks(blocks, nextId);

  const finalTitle = detectedTitle || currentHeading || 'EG-Desk Visual Brief';
  if (blocks.length === 0) {
    blocks.push({
      id: 'hero-1',
      type: 'hero',
      headline: finalTitle,
      lead: cleanMultiLine(markdown, 500),
      tone: accent || 'primary',
    });
  }

  // Auto-generate guided tour steps when >= 3 content blocks are present
  let steps;
  if (autoSteps !== false && blocks.length >= 3) {
    steps = blocks.slice(0, VISUAL_BRIEF_LIMITS.maxSteps).map((b, idx) => {
      const stepLabel = typeof b.type === 'string' && Object.hasOwn(BLOCK_STEP_LABELS, b.type) ? BLOCK_STEP_LABELS[b.type] : '';
      return {
        id: `auto-step-${idx + 1}`,
        title: cleanSingleLine(b.title || b.headline || stepLabel || `Step ${idx + 1}`, 80),
        caption: cleanSingleLine(b.lead || b.subtitle || b.verdict || b.body || `${stepLabel || b.type} 블록을 확인합니다.`, 200),
        blockIds: [b.id],
      };
    });
  }

  return validateVisualBrief({
    title: finalTitle,
    ...(subtitle ? { subtitle } : {}),
    layout,
    displayMode,
    accent,
    ...(source ? { source } : {}),
    ...(Array.isArray(tags) && tags.length ? { tags } : {}),
    ...(steps ? { steps } : {}),
    blocks,
  }, { now, assignId: true });
}

export const parseMarkdownToBrief = markdownToVisualBrief;

export { sanitizeCanvasContext };

/**
 * Pure deterministic serializer converting a Visual Brief v2/v2.5 object into clean GitHub-Flavored Markdown.
 */
export function briefToMarkdown(brief) {
  try {
    return briefToMarkdownInner(brief);
  } catch {
    return '';
  }
}

function briefToMarkdownInner(brief) {
  if (!PLAIN_OBJ(brief)) return '';
  const safeStr = value => {
    if (typeof value === 'string') return value.toWellFormed();
    if (value == null) return '';
    try { return String(value).toWellFormed(); } catch { return ''; }
  };
  const safeCell = value => safeStr(value).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
  const safeFence = content => {
    const matches = safeStr(content).match(/`{3,}/g);
    const longest = matches ? Math.max(...matches.map(m => m.length)) : 2;
    return '`'.repeat(Math.max(3, longest + 1));
  };
  const out = [];
  if (brief.title) out.push(`# ${brief.title}`);
  if (brief.subtitle) out.push(`*${brief.subtitle}*`);
  if (Array.isArray(brief.tags) && brief.tags.length) {
    out.push(brief.tags.map(t => `\`#${t}\``).join(' '));
  }
  if (brief.summary) out.push('', brief.summary);

  for (const block of Array.isArray(brief.blocks) ? brief.blocks : []) {
    if (!PLAIN_OBJ(block)) continue;
    out.push('');
    if (block.title && block.type !== 'hero' && block.type !== 'callout') {
      out.push(`## ${block.title}`);
    }
    switch (block.type) {
      case 'hero': {
        if (block.eyebrow) out.push(`**${block.eyebrow}**`);
        if (block.headline && block.headline !== brief.title) out.push(`## ${block.headline}`);
        if (block.lead) out.push(block.lead);
        if (Array.isArray(block.badges) && block.badges.length) {
          out.push(block.badges.map(b => `\`${b}\``).join(' '));
        }
        break;
      }
      case 'metrics': {
        out.push('| Metric | Value | Delta |');
        out.push('| --- | --- | --- |');
        for (const m of block.items || []) {
          const val = [m.value, m.unit].filter(Boolean).join(' ');
          const delta = m.delta || (m.trend ? m.trend : '-');
          out.push(`| ${safeCell(m.label)} | ${safeCell(val)} | ${safeCell(delta)} |`);
        }
        break;
      }
      case 'flow': {
        const formatFlowNode = n => {
          const base = n.group ? `[${n.group}] ${n.label}` : n.label;
          return n.level ? `${base} (${n.level})` : base;
        };
        const nodeLabel = new Map((block.nodes || []).map(n => [n.id, formatFlowNode(n)]));
        if (Array.isArray(block.edges) && block.edges.length) {
          for (const e of block.edges) {
            const from = nodeLabel.get(e.from) || e.from;
            const to = nodeLabel.get(e.to) || e.to;
            out.push(`- ${from} -> ${to}${e.label ? ` (${e.label})` : ''}`);
          }
        } else {
          out.push((block.nodes || []).map(formatFlowNode).join(' -> '));
        }
        break;
      }
      case 'compare': {
        const renderSide = side => {
          if (!side) return;
          out.push(`### ${side.heading}${side.badge ? ` (${side.badge})` : ''}`);
          if (side.summary) out.push(side.summary);
          for (const p of side.points || []) out.push(`- ${p}`);
          if (side.code?.content) {
            const f = safeFence(side.code.content);
            out.push(`${f}${side.code.language || ''}`, side.code.content, f);
          }
        };
        renderSide(block.left);
        renderSide(block.right);
        if (block.verdict) out.push(`> **Verdict**: ${block.verdict}`);
        break;
      }
      case 'code': {
        const lang = block.kind === 'diff' ? 'diff' : (block.language || '');
        const meta = block.filename ? ` ${block.filename}` : '';
        const f = safeFence(block.content);
        out.push(`${f}${lang}${meta}`, block.content || '', f);
        break;
      }
      case 'checklist': {
        if (block.variant === 'matrix') {
          const cols = (block.columns || []).map(safeCell);
          out.push(`| Option | ${cols.join(' | ')} |`);
          out.push(`| --- | ${cols.map(() => '---').join(' | ')} |`);
          for (const r of block.rows || []) {
            const name = r.recommended ? `**${safeCell(r.label)}** (Recommended)` : safeCell(r.label);
            const cells = (r.cells || []).map(c => safeCell(typeof c === 'string' ? c : (c?.text ?? '')));
            out.push(`| ${name} | ${cells.join(' | ')} |`);
          }
        } else {
          for (const item of block.items || []) {
            const box = item.status === 'done'
              ? 'x'
              : item.status === 'in-progress'
                ? '~'
                : (item.status === 'warn' || item.status === 'blocked')
                  ? '!'
                  : ' ';
            const suffix = [item.detail, item.owner ? `(${item.owner})` : ''].filter(Boolean).join(' ');
            out.push(`- [${box}] ${item.label}${suffix ? ` - ${suffix}` : ''}`);
          }
        }
        break;
      }
      case 'callout': {
        const tag = block.tone === 'warning' ? 'WARNING' : block.tone === 'danger' ? 'CAUTION' : block.tone === 'tip' ? 'TIP' : 'NOTE';
        out.push(`> [!${tag}]${block.title ? ` ${block.title}` : ''}`);
        if (block.body) {
          for (const line of String(block.body).split('\n')) out.push(`> ${line}`);
        }
        for (const b of block.bullets || []) out.push(`> - ${b}`);
        break;
      }
      case 'spotlight': {
        if (block.caption) out.push(block.caption);
        for (const t of block.targets || []) {
          const crumb = formatBriefPreziBreadcrumb(t);
          const preziMeta = crumb ? ` (${crumb}${FINITE(t.zoomHint) ? ` · ${t.zoomHint}x` : ''})` : '';
          out.push(`- **${t.label}**${t.cardType ? ` [${t.cardType}]` : ''}${preziMeta}${t.note ? `: ${t.note}` : ''}`);
        }
        break;
      }
      case 'bar-chart': {
        if (block.subtitle) out.push(`*${block.subtitle}*`);
        for (const item of block.items || []) {
          const val = item.valueText || `${item.value}${block.unit ? ` ${block.unit}` : ''}`;
          out.push(`- **${item.label}**: ${val}${item.caption ? ` (${item.caption})` : ''}`);
        }
        break;
      }
      case 'timeline': {
        for (const item of block.items || []) {
          const prefix = [item.time, `[${item.status || 'done'}]`].filter(Boolean).join(' ');
          out.push(`- ${prefix} **${item.title}**${item.detail ? `: ${item.detail}` : ''}`);
        }
        break;
      }
      case 'tabs': {
        for (const tab of block.tabs || []) {
          out.push(`### ${tab.label}${tab.badge ? ` (${tab.badge})` : ''}`);
          if (tab.summary) out.push(tab.summary);
          for (const it of tab.items || []) out.push(`- ${it}`);
          if (tab.code?.content) {
            const lang = tab.code.kind === 'diff' ? 'diff' : (tab.code.language || '');
            const f = safeFence(tab.code.content);
            out.push(`${f}${lang}`, tab.code.content, f);
          }
        }
        break;
      }
      case 'layers': {
        if (block.subtitle) out.push(`*${block.subtitle}*`);
        for (const layer of block.layers || []) {
          const itemsStr = (layer.items || []).map(it => it.detail ? `${it.label} (${it.detail})` : it.label).join(', ');
          out.push(`- **${layer.name}**${layer.badge ? ` [${layer.badge}]` : ''}: ${itemsStr}`);
        }
        break;
      }
      case 'sequence': {
        if (block.subtitle) out.push(`*${block.subtitle}*`);
        const actorNames = new Map((block.actors || []).map(a => [a.id, a.label]));
        out.push('```sequence');
        for (const m of block.messages || []) {
          const arrow = m.style === 'dashed' ? '-->>' : '->>';
          out.push(`${actorNames.get(m.from) || m.from} ${arrow} ${actorNames.get(m.to) || m.to}: ${m.label}`);
        }
        out.push('```');
        break;
      }
      case 'actions': {
        if (block.caption) out.push(block.caption);
        for (const act of block.items || []) {
          const target = act.url
            || (act.path ? `${act.path}${act.line ? `:${act.line}` : ''}` : '')
            || (act.primary && act.secondary ? `${act.primary.label} + ${act.secondary.label}` : '')
            || act.prompt
            || act.target?.label
            || '';
          out.push(`- **${act.label}** [${act.type}]${target ? `: ${target}` : ''}`);
        }
        break;
      }
      case 'quadrant': {
        if (block.subtitle) out.push(`*${block.subtitle}*`);
        out.push('```quadrant');
        if (block.xAxis) out.push(`x: ${block.xAxis.low} -> ${block.xAxis.high}`);
        if (block.yAxis) out.push(`y: ${block.yAxis.low} -> ${block.yAxis.high}`);
        if (Array.isArray(block.quadrants) && block.quadrants.some(Boolean)) {
          out.push(`quadrants: ${block.quadrants.join(' | ')}`);
        }
        for (const p of block.points || []) {
          out.push(`- ${p.label} (${p.x}, ${p.y})${p.detail ? ` | ${p.detail}` : ''}`);
        }
        out.push('```');
        break;
      }
      case 'approval-receipt': {
        out.push(`**${block.headline}** (${block.targetLabel})`);
        for (const line of block.previewLines || []) {
          out.push(`> ${line}`);
        }
        if (block.consequence) out.push(`주의: ${block.consequence}`);
        out.push(`상태: ${block.status || 'pending'}`);
        break;
      }
    }
  }

  if (Array.isArray(brief.steps) && brief.steps.length) {
    out.push('', '## Guided Steps');
    for (let i = 0; i < brief.steps.length; i++) {
      const s = brief.steps[i];
      const crumb = formatBriefPreziBreadcrumb(s) || formatBriefPreziBreadcrumb(s.spotlight?.[0]);
      const preziTag = crumb ? ` [${crumb}]` : '';
      const note = s.callout && s.callout !== s.caption ? ` (${s.callout})` : '';
      out.push(`${i + 1}. **${s.title}**${preziTag}${s.caption ? ` - ${s.caption}` : ''}${note}`);
    }
  }

  if (Array.isArray(brief.userNotes) && brief.userNotes.length) {
    out.push('', '## User Notes');
    for (const note of brief.userNotes) {
      if (!PLAIN_OBJ(note) || !note.text) continue;
      const targetTag = note.nodeId
        ? `[${note.nodeId}]`
        : (Number.isInteger(note.blockIndex) ? `[block #${note.blockIndex + 1}]` : '');
      out.push(`- ${targetTag ? `${targetTag} ` : ''}${note.text}`);
    }
  }

  return out.join('\n').trim() + '\n';
}

/**
 * Pure built-in starter Visual Brief shown when a user opens Visual Brief before
 * any external agent has pushed a brief yet (zero-dead-end self-demonstrating guide).
 */
export function buildAgentConnectGuideBrief(options = {}) {
  const { port = 39218, now = Date.now() } = PLAIN_OBJ(options) ? options : {};
  const safePort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 39218;
  const portArg = safePort === 39218 ? '' : ` --port ${safePort}`;
  const checked = validateVisualBrief({
    id: 'brief-agent-connect-guide',
    title: 'EG-Desk Visual Brief 연결 가이드',
    subtitle: 'Antigravity와 Claude Code의 설명을 시각 블록으로 실시간 표현합니다',
    layout: 'story',
    accent: 'primary',
    displayMode: 'side-dock',
    source: { agent: 'egdesk', label: 'EG-Desk Guide' },
    blocks: [
      {
        id: 'guide-hero',
        type: 'hero',
        headline: '긴 텍스트 대신, 클릭 가능한 시각 브리프로 설명 받기',
        lead: 'Antigravity나 Claude Code를 로컬 MCP 서버에 연결하면 아키텍처 흐름도, 2×2 매트릭스, 비교표, 차트, 타임라인, 가이드 캔버스 투어가 이 패널에 실시간으로 나타납니다.',
        tone: 'primary',
        badges: ['로컬 127.0.0.1 전용'],
      },
      {
        id: 'guide-flow',
        type: 'flow',
        title: '연결 구조',
        direction: 'horizontal',
        nodes: [
          { id: 'ext', label: 'AGY / Claude', sublabel: '외부 에이전트', kind: 'agent', tone: 'primary', group: 'External' },
          { id: 'mcp', label: 'MCP / CLI', sublabel: 'egdesk-brief', kind: 'process', tone: 'info', group: 'External' },
          { id: 'brg', label: '로컬 브리지', sublabel: `127.0.0.1:${safePort}`, kind: 'store', tone: 'success', group: 'EG-Desk' },
          { id: 'ui', label: 'Visual Brief', sublabel: '사이드패널 · 캔버스', kind: 'end', tone: 'primary', group: 'EG-Desk' },
        ],
        edges: [
          { from: 'ext', to: 'mcp', label: 'JSON-RPC' },
          { from: 'mcp', to: 'brg', label: 'HTTP' },
          { from: 'brg', to: 'ui', label: 'SSE', tone: 'success' },
        ],
      },
      {
        id: 'guide-setup-tabs',
        type: 'tabs',
        title: '에이전트별 1분 연결 방법',
        defaultTabId: 'tab-claude',
        tabs: [
          {
            id: 'tab-claude',
            label: 'Claude Code',
            badge: 'MCP',
            summary: '터미널에서 아래 명령으로 MCP 설정 명령과 .mcp.json 스니펫을 바로 출력할 수 있습니다.',
            items: [
              'egdesk_canvas_context로 현재 열린 Desk 카드를 파악합니다.',
              'egdesk_present_brief / egdesk_update_brief로 실시간 시각 설명을 보냅니다.',
            ],
            code: {
              language: 'bash',
              filename: 'claude-code-setup.sh',
              content: `node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent claude-code --skill${portArg}`,
            },
          },
          {
            id: 'tab-agy',
            label: 'Antigravity',
            badge: 'MCP + Skill',
            summary: 'Antigravity mcp_config.json 항목과 전용 SKILL.md를 안전하게 미리 보고 설치할 수 있습니다.',
            items: [
              '기본값은 --dry-run이며, --apply --out <경로>를 명시할 때만 파일을 기록합니다.',
              '정본 스킬 문서: apps/firefox-ui-demo/docs/skills/egdesk-visual-brief/SKILL.md',
            ],
            code: {
              language: 'bash',
              filename: 'antigravity-setup.sh',
              content: `node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs setup --agent antigravity --skill${portArg}`,
            },
          },
          {
            id: 'tab-http',
            label: 'CLI / HTTP',
            badge: '즉시 테스트',
            summary: 'MCP 없이도 CLI나 curl로 구조화된 JSON 또는 Markdown을 바로 보낼 수 있습니다.',
            items: [
              'Markdown만 보내도 KPI 지표, 차트, Before/After 비교, 타임라인으로 자동 디자인됩니다.',
            ],
            code: {
              language: 'bash',
              filename: 'quick-test.sh',
              content: `node apps/firefox-ui-demo/scripts/egdesk-brief-cli.mjs present --template architecture-explainer --pin${portArg}`,
            },
          },
        ],
      },
      {
        id: 'guide-tip',
        type: 'callout',
        tone: 'tip',
        title: '대화 중에도 바로 변환할 수 있습니다',
        body: 'EG-Desk 채팅 답변의 ⋯ 메뉴에서 [브리프로 보기]를 누르거나, 기억 지도의 [브리프로 요약] 버튼을 누르면 즉시 이 패널에 시각 브리프가 열립니다.',
      },
    ],
  }, { now, assignId: false });

  return checked.brief;
}

/**
 * Philosophy #12: concise 1-line Chat pointer when an interactive Canvas Visual Brief opens.
 */
export function formatVisualBriefChatPointer(options = {}) {
  try {
    const { title = '', blockCount = 0 } = PLAIN_OBJ(options) ? options : {};
    const cleanTitle = cleanSingleLine(title, 90) || '시각 브리프';
    const countPart = Number.isInteger(blockCount) && blockCount > 0 ? ` (${blockCount}개 시각 블록)` : '';
    return `캔버스에 시각 브리프를 열었습니다: ${cleanTitle}${countPart}`;
  } catch {
    return '캔버스에 시각 브리프를 열었습니다: 시각 브리프';
  }
}

/**
 * Philosophy #12 (Auto Visual Brief Routing Threshold):
 * - <= 3 plain simple lines with no structural complexity stay quietly in Chat (`route: 'chat-only'`).
 * - Comparisons, architectures, causal flows, multi-card / multi-file explanations, or structured
 *   tables/diffs proactively open an interactive Canvas Visual Brief (`route: 'visual-brief'`) with
 *   a concise 1-line pointer in Chat.
 */
export function shouldAutoPresentVisualBrief(input = {}) {
  try {
    return shouldAutoPresentVisualBriefInner(input);
  } catch {
    return { route: 'chat-only', reason: 'short-simple-reply', reasons: [], lineCount: 0, chatPointerLine: null };
  }
}

function shouldAutoPresentVisualBriefInner(input = {}) {
  const src = PLAIN_OBJ(input) ? input : { text: typeof input === 'string' ? input : '' };
  if (src.explicitBrief === true) {
    return {
      route: 'visual-brief',
      reason: 'explicit',
      lineCount: 0,
      chatPointerLine: formatVisualBriefChatPointer({ title: src.title, blockCount: Array.isArray(src.blocks) ? src.blocks.length : 0 }),
    };
  }
  const blocks = Array.isArray(src.blocks) ? src.blocks : [];
  if (blocks.length > 0) {
    return {
      route: 'visual-brief',
      reason: 'structured-blocks',
      lineCount: blocks.length,
      chatPointerLine: formatVisualBriefChatPointer({ title: src.title, blockCount: blocks.length }),
    };
  }
  const rawCardCount = safeFiniteNumber(src.cardCount);
  const rawFileCount = safeFiniteNumber(src.fileCount);
  const cardCount = FINITE(rawCardCount) ? Math.max(0, Math.floor(rawCardCount)) : 0;
  const fileCount = FINITE(rawFileCount) ? Math.max(0, Math.floor(rawFileCount)) : 0;
  const reasons = [];
  if (src.hasComparison === true) reasons.push('comparison');
  if (src.hasArchitecture === true) reasons.push('architecture');
  if (src.hasCausalFlow === true) reasons.push('causal-flow');
  if (cardCount >= 2) reasons.push('multi-card');
  if (fileCount >= 2) reasons.push('multi-file');

  const rawText = typeof src.text === 'string' ? src.text : '';
  const nonEmptyLines = rawText
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
  const lineCount = Number.isInteger(src.lineCount) && src.lineCount >= 0 ? src.lineCount : nonEmptyLines.length;

  if (/^\|.+\|\s*$/m.test(rawText) && /^\|[\s:-]+\|/m.test(rawText)) reasons.push('table');
  if (/```(?:diff|flow|mermaid)\b/i.test(rawText)) reasons.push('diagram-or-diff');
  if (/(?:->|=>|→).*(?:->|=>|→)/.test(rawText)) reasons.push('causal-flow');
  const headingCount = nonEmptyLines.filter(l => /^#{1,3}\s+/.test(l)).length;
  if (headingCount >= 2 && lineCount > 3) reasons.push('structured-sections');

  if (reasons.length > 0) {
    return {
      route: 'visual-brief',
      reason: reasons[0],
      reasons,
      lineCount,
      chatPointerLine: formatVisualBriefChatPointer({ title: src.title || nonEmptyLines[0]?.replace(/^#+\s*/, '') }),
    };
  }

  if (lineCount <= 3) {
    return {
      route: 'chat-only',
      reason: 'short-simple-reply',
      reasons: [],
      lineCount,
      chatPointerLine: null,
    };
  }

  const numberedSteps = nonEmptyLines.filter(l => /^\d+[.)]\s+/.test(l)).length;
  if (numberedSteps >= 4) {
    return {
      route: 'visual-brief',
      reason: 'multi-step-walkthrough',
      reasons: ['multi-step-walkthrough'],
      lineCount,
      chatPointerLine: formatVisualBriefChatPointer({ title: src.title || nonEmptyLines[0] }),
    };
  }

  return {
    route: 'chat-only',
    reason: 'plain-prose',
    reasons: [],
    lineCount,
    chatPointerLine: null,
  };
}
