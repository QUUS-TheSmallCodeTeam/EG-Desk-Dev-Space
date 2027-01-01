/**
 * egdesk-visual-decision-audit.mjs
 *
 * Layer B of the Two-Layer Visual & Decision-Model Self-Inspection Engine:
 * Element-by-element blind quality critique built on EG-Desk's Decisions API
 * (`gemini-decision-2` / OpenAI Decisions common client contract).
 *
 * Design invariants:
 * - Fail-fast: if Layer A deterministic geometry audit fails, Layer B spends 0 API tokens
 *   and immediately returns exact element-level geometry revision hints.
 * - Blind critique: NEVER forwards author self-excuses or rationalizations. Supplies ONLY
 *   sanitized goal, ground-truth evidenceItems, element inventory E1..En, topographySummary,
 *   and optional sanitized layoutPhotoSummary.
 * - Privacy/security: ALL text is redacted via EGDeskTextSanitizer before entering the
 *   Decisions request (strips API keys, tokens, credentials, PEM keys, PII, local paths).
 * - Published Decisions limit: <= 400 questions per batch (<= 120 judged elements * 3 + 2 = 362).
 * - P7 honesty: when decisionClient is missing, throws, or returns unusable/refused answers,
 *   returns `{ ok: false, pass: false, status: 'decision_unavailable' }` — NEVER fakes a pass.
 */

import { DECISION_LIMITS, validateDecisionRequest } from './egdesk-decision-client.mjs';
import {
  DEFAULT_DECISION_THRESHOLDS,
  choiceQuestion,
  compactText,
  decisionThresholds,
  readChoice,
} from './egdesk-decision-questions.mjs';
import {
  redactLocalPathsInSnippet,
  redactSensitiveText,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

export const VISUAL_AUDIT_DECISION_LIMIT = DECISION_LIMITS.questions; // 400
export const VISUAL_AUDIT_BOARD_QUESTION_COUNT = 2;
export const VISUAL_AUDIT_QUESTIONS_PER_ELEMENT = 3;
export const VISUAL_AUDIT_MAX_JUDGED_ELEMENTS = Math.min(
  120,
  Math.floor((VISUAL_AUDIT_DECISION_LIMIT - VISUAL_AUDIT_BOARD_QUESTION_COUNT) / VISUAL_AUDIT_QUESTIONS_PER_ELEMENT),
);

const MAX_EVIDENCE_ITEMS = 48;
const MAX_OBJECT_DEPTH = 4;
const MAX_OBJECT_KEYS = 24;
const MAX_ARRAY_ITEMS = 32;

const BLOCKED_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const COMPACT_PROTO_KEYS = new Set(['proto', 'constructor', 'prototype']);
const SELF_EXCUSE_KEY_RE = /(?:excuse|justif|rational|author[_\s-]?note|author[_\s-]?comment|self[_\s-]?review|chain[_\s-]?of[_\s-]?thought|reasoning|apology|disclaimer)/i;
const BLOCKED_IMAGE_KEY_RE = /^(?:imageUrl|dataUrl|image_url|base64)$/i;
const SAFE_DATA_IMAGE_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_LAYOUT_PHOTO_DATA_URL_BYTES = 512 * 1024;
const DANGEROUS_PHOTO_URI_SCHEME_RE = /^(?:javascript|vbscript|file|http|https|ftp|blob|chrome|resource|about|view-source|jar|filesystem|data):/i;
const EXTRA_FILE_URI_RE = /file:\/\/(?:localhost)?\/[^\s"'<>]+/gi;
const EXTRA_LOCAL_PATH_RE = /(?<![A-Za-z0-9._/])(?:\/Users\/|\/home\/|\/private\/(?:var|tmp)\/|\/tmp\/|\/var\/folders\/|[A-Za-z]:[\\/]Users[\\/])[^\s"'<>|]+/gi;

export const VISUAL_AUDIT_ELEMENT_CHOICES = Object.freeze({
  grounded: Object.freeze([
    Object.freeze({
      value: 'grounded',
      description: 'Directly supported by the provided ground-truth evidence items or a factual structural label for the goal.',
    }),
    Object.freeze({
      value: 'bullshit_or_unverified',
      description: 'Fabricated claim, exaggerated hype, empty buzzword praise, or assertion lacking support in the provided evidence.',
    }),
    Object.freeze({
      value: 'unclear',
      description: 'Too ambiguous or lacking context to verify whether it is backed by evidence.',
    }),
  ]),
  value: Object.freeze([
    Object.freeze({
      value: 'essential',
      description: 'Directly helps a human reader understand or decide in clear, user-facing language.',
    }),
    Object.freeze({
      value: 'redundant_or_filler',
      description: 'Repeats nearby text without adding insight, or pads space with generic filler prose.',
    }),
    Object.freeze({
      value: 'internal_jargon',
      description: 'Exposes raw developer/implementation jargon, internal file/line/CSS/token/flow IDs, or debug phrasing.',
    }),
  ]),
  form: Object.freeze([
    Object.freeze({
      value: 'visual_fit',
      description: 'Concise and appropriately shaped for its visual slot (node, edge label, cell, heading, metric, or panel).',
    }),
    Object.freeze({
      value: 'wall_of_text',
      description: 'Overly dense prose dump or long paragraph shoved into a visual element.',
    }),
    Object.freeze({
      value: 'fragmented',
      description: 'Cut-off, disconnected, or arbitrary fragment that hurts quick comprehension.',
    }),
  ]),
});

export const VISUAL_AUDIT_BOARD_CHOICES = Object.freeze({
  board_placement: Object.freeze([
    Object.freeze({
      value: 'natural_contextual',
      description: 'Naturally positioned in relation to surrounding board cards with clean breathing room.',
    }),
    Object.freeze({
      value: 'misplaced_or_cramped',
      description: 'Placed awkwardly, overcrowded against neighbors, or disconnected from related board context.',
    }),
    Object.freeze({
      value: 'should_update_existing',
      description: 'Duplicates an existing card on the board and should update that card instead of creating a new one.',
    }),
  ]),
  comprehension_3s: Object.freeze([
    Object.freeze({
      value: 'clear_3s',
      description: 'A human reader can grasp the core takeaway and visual hierarchy within 3 seconds.',
    }),
    Object.freeze({
      value: 'cluttered_or_scattered',
      description: 'Visually noisy, dense, or scattered across poorly organized items.',
    }),
    Object.freeze({
      value: 'unclear_takeaway',
      description: 'The central conclusion, comparison, or decision point is vague or buried.',
    }),
  ]),
});

const ELEMENT_FAIL_VALUES = Object.freeze({
  grounded: new Set(['bullshit_or_unverified']),
  value: new Set(['redundant_or_filler', 'internal_jargon']),
  form: new Set(['wall_of_text', 'fragmented']),
});

const BOARD_FAIL_VALUES = Object.freeze({
  board_placement: new Set(['misplaced_or_cramped', 'should_update_existing']),
  comprehension_3s: new Set(['cluttered_or_scattered', 'unclear_takeaway']),
});

const REASON_GUIDANCE = Object.freeze({
  bullshit_or_unverified: 'replace unverified/exaggerated claims with concrete evidence-backed facts or remove it',
  unclear: 'provide concrete evidence-backed facts or clarify ambiguous wording so the claim can be verified',
  redundant_or_filler: 'remove generic filler or duplicate copy that adds no decision value',
  internal_jargon: 'rewrite raw developer/internal jargon into plain human-readable language',
  wall_of_text: 'condense prose dump into a crisp visual label, metric, or structured short phrase',
  fragmented: 'rewrite cut-off or arbitrary fragment into a complete, scannable phrase',
  misplaced_or_cramped: 'reposition or widen spacing so the card sits cleanly in context without crowding neighbors',
  should_update_existing: 'merge updates into the existing matching card instead of duplicating it on the board',
  cluttered_or_scattered: 'simplify visual density and group related elements for faster scanning',
  unclear_takeaway: 'surface the core takeaway clearly in the primary heading and visual focal point',
});

const ROLE_PRIORITY = Object.freeze({
  heading: 50,
  'card-title': 48,
  'diagram-node': 45,
  'diagram-edge-label': 45,
  'svg-text': 44,
  'frame-header': 44,
  'table-header': 42,
  'table-cell': 40,
  'compare-card': 36,
  'compare-row': 35,
  'chart-label': 35,
  'chart-metric': 35,
  'artboard-panel': 34,
  'artboard-step': 34,
  'artboard-rule': 34,
  'approval-item': 34,
  'shape-label': 34,
  'frame-summary': 32,
  'panel-eyebrow': 30,
  'connector-pill': 28,
  'chrome-bar': 26,
  'widget-action': 26,
  'timeline-item': 25,
  'layer-item': 25,
  'chart-bar': 24,
  'artboard-label': 24,
  'memo-body': 24,
  badge: 22,
  paragraph: 20,
  'list-item': 18,
});

function isPlainRecord(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Sanitizes arbitrary text before it can enter a Decisions API payload:
 * redacts credentials/secrets/PEM/PII and host filesystem paths across the full string,
 * strips control/BiDi/lone-surrogate characters, and bounds length.
 */
export function sanitizeVisualAuditText(raw, maxLen = 280) {
  if (raw === null || raw === undefined) return '';
  let text;
  if (typeof raw === 'string') text = raw;
  else {
    try { text = String(raw); } catch { return ''; }
  }
  if (!text) return '';
  const redacted = redactLocalPathsInSnippet(
    redactSensitiveText(text, {
      placeholder: '[REDACTED]',
      includePrivateKeys: true,
      includeKeyValues: true,
      includePii: true,
      preserveBearerPrefix: true,
    }),
    '[PATH_REDACTED]',
  )
    .replace(EXTRA_FILE_URI_RE, '[PATH_REDACTED]')
    .replace(EXTRA_LOCAL_PATH_RE, '[PATH_REDACTED]')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[\uD800-\uDFFF]/gu, '');
  return compactText(redacted, maxLen);
}

function isBlockedStructuredKey(rawKey, cleanKey) {
  for (const candidate of [rawKey, cleanKey]) {
    if (!candidate) continue;
    const lower = candidate.toLowerCase();
    if (BLOCKED_PROTO_KEYS.has(candidate) || BLOCKED_PROTO_KEYS.has(lower)) return true;
    if (SELF_EXCUSE_KEY_RE.test(candidate)) return true;
    if (BLOCKED_IMAGE_KEY_RE.test(candidate)) return true;
  }
  const strippedFormat = cleanKey.replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '');
  if (strippedFormat !== cleanKey) {
    const lowerStripped = strippedFormat.toLowerCase();
    if (BLOCKED_PROTO_KEYS.has(strippedFormat) || BLOCKED_PROTO_KEYS.has(lowerStripped)) return true;
    if (SELF_EXCUSE_KEY_RE.test(strippedFormat)) return true;
    if (BLOCKED_IMAGE_KEY_RE.test(strippedFormat)) return true;
  }
  const alnum = strippedFormat.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (COMPACT_PROTO_KEYS.has(alnum)) return true;
  return false;
}

function sanitizeStructuredValue(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return sanitizeVisualAuditText(value, 240);
  if (depth >= MAX_OBJECT_DEPTH) return null;
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeStructuredValue(item, depth + 1))
      .filter((item) => item !== null && item !== '');
  }
  if (isPlainRecord(value)) {
    const out = {};
    let kept = 0;
    for (const [k, v] of Object.entries(value)) {
      if (kept >= MAX_OBJECT_KEYS) break;
      const cleanKey = sanitizeVisualAuditText(k, 48);
      if (!cleanKey) continue;
      // Check blocked prototype, self-excuse, and raw image keys on BOTH raw k and cleaned cleanKey
      // to defeat control-character / BiDi / zero-width key smuggling.
      if (isBlockedStructuredKey(k, cleanKey)) continue;
      const cleanVal = sanitizeStructuredValue(v, depth + 1);
      if (cleanVal !== null && cleanVal !== '') {
        Object.defineProperty(out, cleanKey, {
          value: cleanVal,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        kept += 1;
      }
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  return null;
}

function sanitizeEvidenceItems(evidenceItems) {
  if (!Array.isArray(evidenceItems)) return [];
  const out = [];
  for (let i = 0; i < evidenceItems.length && out.length < MAX_EVIDENCE_ITEMS; i++) {
    const raw = evidenceItems[i];
    if (typeof raw === 'string') {
      const fact = sanitizeVisualAuditText(raw, 320);
      if (fact) out.push({ id: `F${out.length + 1}`, fact });
      continue;
    }
    if (!isPlainRecord(raw)) continue;
    const rawFact = raw.fact ?? raw.text ?? raw.snippet ?? raw.summary ?? raw.content ?? raw.value ?? raw.title ?? '';
    const fact = sanitizeVisualAuditText(rawFact, 320);
    if (!fact) continue;
    const id = sanitizeVisualAuditText(raw.id ?? `F${out.length + 1}`, 32) || `F${out.length + 1}`;
    const source = sanitizeVisualAuditText(raw.source ?? raw.kind ?? raw.origin ?? '', 64);
    out.push({
      id,
      ...(source ? { source } : {}),
      fact,
    });
  }
  return out;
}

function normalizeElementId(rawId, fallbackIndex, usedIds) {
  let base = typeof rawId === 'string' ? rawId.trim().replace(/[^A-Za-z0-9_-]/g, '_') : '';
  if (!base || base.length > 40 || BLOCKED_PROTO_KEYS.has(base)) {
    base = `E${fallbackIndex + 1}`;
  }
  let id = base;
  let suffix = 2;
  while (usedIds.has(id)) {
    id = `${base}_${suffix}`;
    suffix += 1;
  }
  usedIds.add(id);
  return id;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function compactSpatialRect(rawRect) {
  if (!isPlainRecord(rawRect)) return null;
  const x = Number.isFinite(rawRect.x) ? rawRect.x : (Number.isFinite(rawRect.left) ? rawRect.left : NaN);
  const y = Number.isFinite(rawRect.y) ? rawRect.y : (Number.isFinite(rawRect.top) ? rawRect.top : NaN);
  const width = Number.isFinite(rawRect.width)
    ? rawRect.width
    : (Number.isFinite(rawRect.right) && Number.isFinite(x) ? rawRect.right - x : NaN);
  const height = Number.isFinite(rawRect.height)
    ? rawRect.height
    : (Number.isFinite(rawRect.bottom) && Number.isFinite(y) ? rawRect.bottom - y : NaN);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  if (width < 0 || height < 0) return null;
  if (Math.abs(x) > 1e6 || Math.abs(y) > 1e6 || width > 1e6 || height > 1e6) return null;
  return {
    x: round1(x),
    y: round1(y),
    width: round1(width),
    height: round1(height),
  };
}

function sanitizeTopographySummary(raw) {
  if (raw === null || raw === undefined) return null;
  const base = sanitizeStructuredValue(raw, 0);
  if (!isPlainRecord(raw)) return base;

  const out = isPlainRecord(base) ? { ...base } : {};

  if (Array.isArray(raw.cards)) {
    const compactCards = [];
    for (let i = 0; i < raw.cards.length && compactCards.length < 48; i += 1) {
      const c = raw.cards[i];
      if (!isPlainRecord(c)) continue;
      const cid = sanitizeVisualAuditText(c.id ?? c.cardId ?? '', 64);
      const rect = compactSpatialRect(c.rect ?? c.geometry ?? c.bounds);
      if (!cid && !rect) continue;
      const title = sanitizeVisualAuditText(c.title ?? c.label ?? '', 96);
      const kind = sanitizeVisualAuditText(c.kind ?? c.widgetType ?? '', 32);
      compactCards.push({
        ...(cid ? { id: cid } : {}),
        ...(kind ? { kind } : {}),
        ...(title ? { title } : {}),
        ...(rect ? { rect } : {}),
      });
    }
    if (compactCards.length > 0) {
      out.cards = compactCards;
    } else {
      delete out.cards;
    }
  }

  if (Array.isArray(raw.connectors)) {
    const compactConnectors = [];
    for (let i = 0; i < raw.connectors.length && compactConnectors.length < 64; i += 1) {
      const conn = raw.connectors[i];
      if (!isPlainRecord(conn)) continue;
      const rawFrom = typeof conn.from === 'string'
        ? conn.from
        : (isPlainRecord(conn.from) ? (conn.from.id ?? conn.from.cardId ?? '') : (conn.fromId ?? conn.fromCardId ?? ''));
      const rawTo = typeof conn.to === 'string'
        ? conn.to
        : (isPlainRecord(conn.to) ? (conn.to.id ?? conn.to.cardId ?? '') : (conn.toId ?? conn.toCardId ?? ''));
      const from = sanitizeVisualAuditText(rawFrom, 64);
      const to = sanitizeVisualAuditText(rawTo, 64);
      if (!from || !to) continue;
      const id = sanitizeVisualAuditText(conn.id ?? '', 64);
      const label = sanitizeVisualAuditText(conn.label ?? '', 64);
      const direction = sanitizeVisualAuditText(conn.direction ?? '', 24);
      compactConnectors.push({
        ...(id ? { id } : {}),
        from,
        to,
        ...(label ? { label } : {}),
        ...(direction ? { direction } : {}),
      });
    }
    if (compactConnectors.length > 0) {
      out.connectors = compactConnectors;
    } else {
      delete out.connectors;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

function normalizeElementsForAudit(elements) {
  if (!Array.isArray(elements)) return [];
  const usedIds = new Set();
  const normalized = [];
  for (let i = 0; i < elements.length; i++) {
    const raw = elements[i];
    if (!isPlainRecord(raw)) continue;
    const id = normalizeElementId(raw.id, i, usedIds);
    const role = sanitizeVisualAuditText(raw.role ?? raw.tag ?? 'element', 48).toLowerCase() || 'element';
    const text = sanitizeVisualAuditText(raw.text ?? raw.textContent ?? '', 240);
    const rawCardId = raw.parentCardId ?? raw.cardId ?? null;
    const parentCardId = rawCardId ? sanitizeVisualAuditText(rawCardId, 64) : null;
    const rect = compactSpatialRect(raw.rect);
    const fontSizePx = Number.isFinite(raw.fontSizePx) && raw.fontSizePx > 0 && raw.fontSizePx <= 256
      ? round1(raw.fontSizePx)
      : null;
    let effectiveFontSizePx = null;
    const rawEffFont = Number.isFinite(raw.effectiveFontSizePx)
      ? raw.effectiveFontSizePx
      : (Number.isFinite(raw.effectiveFontPx) ? raw.effectiveFontPx : null);
    if (rawEffFont !== null && rawEffFont > 0 && rawEffFont <= 256) {
      effectiveFontSizePx = round1(rawEffFont);
    } else if (fontSizePx !== null) {
      const svgScale = Number.isFinite(raw.svgScale) && raw.svgScale > 0 && raw.svgScale <= 10 ? raw.svgScale : null;
      const zoom = Number.isFinite(raw.zoom) && raw.zoom > 0 && raw.zoom <= 10 ? raw.zoom : null;
      if (svgScale !== null || (zoom !== null && zoom !== 1)) {
        effectiveFontSizePx = round1(fontSizePx * (svgScale ?? 1) * (zoom ?? 1));
      }
    }
    const inferredTruncated = (Number.isFinite(raw.clientWidth) && raw.clientWidth > 0 && Number.isFinite(raw.scrollWidth) && raw.scrollWidth > raw.clientWidth + 1)
      || (Number.isFinite(raw.clientHeight) && raw.clientHeight > 0 && Number.isFinite(raw.scrollHeight) && raw.scrollHeight > raw.clientHeight + 1);
    const truncated = typeof raw.truncated === 'boolean'
      ? raw.truncated
      : (inferredTruncated ? true : null);
    normalized.push({
      id,
      role,
      text,
      parentCardId,
      rect,
      fontSizePx,
      effectiveFontSizePx,
      truncated,
      originalIndex: i,
    });
  }
  return normalized;
}

function elementPriorityScore(el) {
  const textBonus = el.text.length > 0 ? 100 : 0;
  const roleBonus = Object.hasOwn(ROLE_PRIORITY, el.role) ? ROLE_PRIORITY[el.role] : 10;
  return textBonus + roleBonus;
}

function selectElementsWithinBudget(normalizedElements, maxJudged = VISUAL_AUDIT_MAX_JUDGED_ELEMENTS) {
  if (normalizedElements.length <= maxJudged) {
    return {
      selected: normalizedElements,
      truncatedElements: [],
    };
  }
  const ranked = normalizedElements
    .map((el) => ({ el, score: elementPriorityScore(el) }))
    .sort((a, b) => (b.score - a.score) || (a.el.originalIndex - b.el.originalIndex));

  const keptSet = new Set(ranked.slice(0, maxJudged).map((entry) => entry.el.id));
  const selected = [];
  const truncatedElements = [];
  for (const el of normalizedElements) {
    if (keptSet.has(el.id)) selected.push(el);
    else truncatedElements.push(el.id);
  }
  return { selected, truncatedElements };
}

function extractLayoutPhoto(layoutPhotoSummary) {
  if (!layoutPhotoSummary) return { summary: null, imagePart: null };
  if (typeof layoutPhotoSummary === 'string') {
    const schemeProbe = layoutPhotoSummary
      .replace(/[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
      .trim();
    if (DANGEROUS_PHOTO_URI_SCHEME_RE.test(schemeProbe)) {
      return { summary: null, imagePart: null };
    }
    const clean = sanitizeVisualAuditText(layoutPhotoSummary, 320);
    return { summary: clean || null, imagePart: null };
  }
  if (!isPlainRecord(layoutPhotoSummary)) return { summary: null, imagePart: null };

  const summary = sanitizeStructuredValue(layoutPhotoSummary, 0);
  const rawImage = layoutPhotoSummary.imageUrl ?? layoutPhotoSummary.dataUrl ?? layoutPhotoSummary.image_url ?? null;
  let imagePart = null;
  if (typeof rawImage === 'string') {
    const trimmedImage = rawImage.trim();
    if (
      SAFE_DATA_IMAGE_URL_RE.test(trimmedImage)
      && Buffer.byteLength(trimmedImage, 'utf8') <= MAX_LAYOUT_PHOTO_DATA_URL_BYTES
    ) {
      const detail = layoutPhotoSummary.detail === 'high' ? 'high' : 'low';
      imagePart = {
        type: 'input_image',
        image_url: trimmedImage,
        detail,
      };
    }
  }
  return { summary, imagePart };
}

const BLIND_CRITIC_RUBRIC = [
  'You are a strict, blind visual quality auditor for an EG-Desk canvas artifact.',
  'Judge EVERY numbered element (E1..En) solely against the stated goal, ground-truth evidenceItems, and board topography.',
  'Do NOT excuse fabricated hype, unsupported superlatives, empty buzzwords, generic filler, raw developer jargon (file paths, CSS line ranges, token/flow IDs), or prose dumps.',
  'An element is grounded ONLY if its claims are supported by evidenceItems or it is an accurate structural label for the goal.',
  'Also judge overall board placement and whether a human can grasp the takeaway in 3 seconds.',
].join(' ');

/**
 * buildVisualAuditDecisionRequest({ goal, evidenceItems, elements, topographySummary, layoutPhotoSummary })
 *
 * Builds a single batch Decisions API request (<= 400 questions) for blind element-by-element
 * and whole-board critique. Strictly sanitizes all text and excludes author self-excuses.
 */
export function buildVisualAuditDecisionRequest({
  goal = '',
  evidenceItems = [],
  elements = [],
  topographySummary = null,
  layoutPhotoSummary = null,
} = {}) {
  const cleanGoal = sanitizeVisualAuditText(goal, 320) || 'Present clear, evidence-backed visual information on the board.';
  const cleanEvidence = sanitizeEvidenceItems(evidenceItems);
  const normalizedElements = normalizeElementsForAudit(elements);
  const { selected, truncatedElements } = selectElementsWithinBudget(normalizedElements, VISUAL_AUDIT_MAX_JUDGED_ELEMENTS);
  const cleanTopography = sanitizeTopographySummary(topographySummary);
  const { summary: cleanPhotoSummary, imagePart } = extractLayoutPhoto(layoutPhotoSummary);

  const payloadElements = selected.map((el) => ({
    id: el.id,
    role: el.role,
    text: el.text,
    ...(el.parentCardId ? { parentCardId: el.parentCardId } : {}),
    ...(el.rect ? { rect: el.rect } : {}),
    ...(el.fontSizePx !== null ? { fontSizePx: el.fontSizePx } : {}),
    ...(el.effectiveFontSizePx !== null ? { effectiveFontSizePx: el.effectiveFontSizePx } : {}),
    ...(el.truncated !== null ? { truncated: el.truncated } : {}),
  }));

  const inputPayload = {
    kind: 'visual_element_blind_audit',
    goal: cleanGoal,
    evidenceItems: cleanEvidence,
    elements: payloadElements,
    ...(cleanTopography !== null ? { topographySummary: cleanTopography } : {}),
    ...(cleanPhotoSummary !== null ? { layoutPhotoSummary: cleanPhotoSummary } : {}),
    inventoryStats: {
      totalElements: normalizedElements.length,
      judgedElements: selected.length,
      truncated: truncatedElements.length > 0,
      omittedElementsCount: truncatedElements.length,
    },
  };

  const content = [
    { type: 'input_text', text: BLIND_CRITIC_RUBRIC },
    { type: 'input_json', data: inputPayload },
  ];
  if (imagePart) content.push(imagePart);

  const input = [{ role: 'user', content }];

  const questions = [];
  const judgedElements = [];

  for (const el of selected) {
    const qGrounded = `el_${el.id}_grounded`;
    const qValue = `el_${el.id}_value`;
    const qForm = `el_${el.id}_form`;
    const labelRef = `${el.id} (${el.role}${el.parentCardId ? `, card ${el.parentCardId}` : ''})`;

    questions.push(
      choiceQuestion(
        qGrounded,
        `For element ${labelRef}: is its content backed by the provided evidenceItems, or is it fabricated/exaggerated/unverified bullshit?`,
        VISUAL_AUDIT_ELEMENT_CHOICES.grounded,
      ),
      choiceQuestion(
        qValue,
        `For element ${labelRef}: does it directly help a human understand/decide in clear language, or is it redundant filler or raw internal developer jargon?`,
        VISUAL_AUDIT_ELEMENT_CHOICES.value,
      ),
      choiceQuestion(
        qForm,
        `For element ${labelRef}: does it fit its visual role cleanly instead of being a wall of text or awkward fragment?`,
        VISUAL_AUDIT_ELEMENT_CHOICES.form,
      ),
    );

    judgedElements.push({
      id: el.id,
      role: el.role,
      text: el.text,
      parentCardId: el.parentCardId,
      questionNames: {
        grounded: qGrounded,
        value: qValue,
        form: qForm,
      },
    });
  }

  questions.push(
    choiceQuestion(
      'board_placement',
      'Considering topographySummary and the artifact elements, is this card placement natural and contextual, misplaced/cramped, or duplicating an existing card that should be updated instead?',
      VISUAL_AUDIT_BOARD_CHOICES.board_placement,
    ),
    choiceQuestion(
      'comprehension_3s',
      'Can a human reader grasp the core takeaway and visual hierarchy of this artifact within 3 seconds, or is it cluttered/scattered or lacking a clear takeaway?',
      VISUAL_AUDIT_BOARD_CHOICES.comprehension_3s,
    ),
  );

  // Enforce published Decisions API question cap before anything leaves this module.
  if (questions.length > VISUAL_AUDIT_DECISION_LIMIT) {
    throw new RangeError(`Visual audit generated ${questions.length} questions, exceeding limit ${VISUAL_AUDIT_DECISION_LIMIT}`);
  }
  validateDecisionRequest({ input, questions });

  const meta = {
    goal: cleanGoal,
    judgedElements,
    totalElements: normalizedElements.length,
    judgedCount: judgedElements.length,
    truncatedElements,
    truncatedCount: truncatedElements.length,
    truncated: truncatedElements.length > 0,
    boardQuestions: ['board_placement', 'comprehension_3s'],
    questionCount: questions.length,
  };

  return {
    input,
    questions,
    meta,
    judgedElements,
    truncatedElements,
    truncatedCount: truncatedElements.length,
  };
}

/**
 * evaluateVisualAuditDecisions(response, requestMeta, { thresholds })
 *
 * Reads every element and board decision using `readChoice`, collects accepted failures,
 * and generates targeted element-by-element revisionHints.
 */
export function evaluateVisualAuditDecisions(response, requestMeta, {
  thresholds = DEFAULT_DECISION_THRESHOLDS,
  failOnUnclearGrounded = true,
  strictGrounding,
} = {}) {
  const meta = requestMeta?.meta ?? requestMeta ?? {};
  const judgedElements = Array.isArray(meta.judgedElements) ? meta.judgedElements : [];
  const truncatedElements = Array.isArray(meta.truncatedElements) ? [...meta.truncatedElements] : [];
  const bars = decisionThresholds(thresholds);
  const readOpts = { minConfidence: bars.choice, minMargin: bars.margin };
  const treatUnclearAsFail = strictGrounding !== undefined
    ? Boolean(strictGrounding)
    : (failOnUnclearGrounded !== false);

  const answers = isPlainRecord(response?.answers)
    ? response.answers
    : (isPlainRecord(response) ? response : null);

  const failedElements = [];
  const unclearGrounded = [];
  const warnings = [];
  const boardIssues = [];
  const revisionHints = [];
  const uncertainJudgments = [];
  const unknownQuestions = [];
  const elementJudgments = [];

  let totalQuestions = 0;
  let answeredCount = 0;
  let acceptedCount = 0;

  function inspectChoice(questionName, elementId = null, dimension = null) {
    totalQuestions += 1;
    const result = readChoice(answers, questionName, readOpts);
    if (result.state === 'unknown') {
      unknownQuestions.push({ questionName, elementId, dimension });
    } else {
      answeredCount += 1;
      if (result.state === 'accepted') {
        acceptedCount += 1;
      } else if (result.state === 'uncertain') {
        uncertainJudgments.push({
          questionName,
          elementId,
          dimension,
          value: result.value,
          confidence: result.confidence,
          margin: result.margin,
        });
      }
    }
    return result;
  }

  for (const el of judgedElements) {
    const qNames = el.questionNames ?? {
      grounded: `el_${el.id}_grounded`,
      value: `el_${el.id}_value`,
      form: `el_${el.id}_form`,
    };
    const grounded = inspectChoice(qNames.grounded, el.id, 'grounded');
    const value = inspectChoice(qNames.value, el.id, 'value');
    const form = inspectChoice(qNames.form, el.id, 'form');

    const reasons = [];
    if (grounded.state === 'accepted' && grounded.value === 'unclear') {
      const unclearEntry = {
        elementId: el.id,
        role: el.role,
        text: el.text,
        parentCardId: el.parentCardId ?? null,
        questionName: qNames.grounded,
        choice: 'unclear',
        confidence: grounded.confidence,
        margin: grounded.margin,
        guidance: REASON_GUIDANCE.unclear,
      };
      unclearGrounded.push(unclearEntry);
      if (treatUnclearAsFail) {
        reasons.push({
          dimension: 'grounded',
          questionName: qNames.grounded,
          choice: 'unclear',
          confidence: grounded.confidence,
          margin: grounded.margin,
          guidance: REASON_GUIDANCE.unclear,
        });
      } else {
        const snippet = el.text ? ` "${compactText(el.text, 64)}"` : '';
        const warnMsg = `Warning on ${el.id} (${el.role}${snippet}): grounded=unclear (${REASON_GUIDANCE.unclear}).`;
        warnings.push({
          code: 'grounded_unclear',
          elementId: el.id,
          role: el.role,
          questionName: qNames.grounded,
          choice: 'unclear',
          confidence: grounded.confidence,
          margin: grounded.margin,
          message: warnMsg,
        });
        revisionHints.push(warnMsg);
      }
    }
    for (const [dimension, qName, res] of [
      ['grounded', qNames.grounded, grounded],
      ['value', qNames.value, value],
      ['form', qNames.form, form],
    ]) {
      if (res.state === 'accepted' && ELEMENT_FAIL_VALUES[dimension].has(res.value)) {
        reasons.push({
          dimension,
          questionName: qName,
          choice: res.value,
          confidence: res.confidence,
          margin: res.margin,
          guidance: REASON_GUIDANCE[res.value] || 'revise this element to meet visual quality standards',
        });
      }
    }

    elementJudgments.push({
      elementId: el.id,
      role: el.role,
      text: el.text,
      parentCardId: el.parentCardId ?? null,
      grounded,
      value,
      form,
      passed: reasons.length === 0,
      reasons,
    });

    if (reasons.length > 0) {
      failedElements.push({
        elementId: el.id,
        role: el.role,
        text: el.text,
        parentCardId: el.parentCardId ?? null,
        reasons,
      });
      const snippet = el.text ? ` "${compactText(el.text, 64)}"` : '';
      const reasonText = reasons
        .map((r) => `${r.choice} (${r.guidance})`)
        .join('; ');
      revisionHints.push(`Fix ${el.id} (${el.role}${snippet}): ${reasonText}.`);
    }
  }

  const boardPlacement = inspectChoice('board_placement', null, 'board_placement');
  const comprehension3s = inspectChoice('comprehension_3s', null, 'comprehension_3s');
  const boardJudgments = {
    board_placement: boardPlacement,
    comprehension_3s: comprehension3s,
  };

  for (const [qName, res] of [
    ['board_placement', boardPlacement],
    ['comprehension_3s', comprehension3s],
  ]) {
    if (res.state === 'accepted' && BOARD_FAIL_VALUES[qName].has(res.value)) {
      const guidance = REASON_GUIDANCE[res.value] || 'revise board layout and visual clarity';
      boardIssues.push({
        questionName: qName,
        choice: res.value,
        confidence: res.confidence,
        margin: res.margin,
        guidance,
      });
      revisionHints.push(`Board issue [${qName}=${res.value}]: ${guidance}.`);
    }
  }

  if (truncatedElements.length > 0) {
    revisionHints.push(
      `Note: ${truncatedElements.length} lower-priority elements were omitted to respect the ${VISUAL_AUDIT_DECISION_LIMIT}-question limit (${truncatedElements.slice(0, 8).join(', ')}${truncatedElements.length > 8 ? ', …' : ''}).`,
    );
  }

  const uncertainCount = uncertainJudgments.length;
  const unknownCount = unknownQuestions.length;
  const boardJudgmentsResolved = boardPlacement.state === 'accepted' && comprehension3s.state === 'accepted';
  const hasZeroAccepted = totalQuestions > 0 && acceptedCount === 0;
  const hasMajorityUnknown = totalQuestions > 0 && unknownCount > Math.floor(totalQuestions / 2);
  const hasInsufficientAccepted = totalQuestions > 0 && acceptedCount < Math.ceil(totalQuestions / 2);
  const decisionSufficient = totalQuestions > 0
    && !hasZeroAccepted
    && !hasMajorityUnknown
    && !hasInsufficientAccepted
    && boardJudgmentsResolved;

  const pass = decisionSufficient && failedElements.length === 0 && boardIssues.length === 0;

  return {
    pass,
    decisionSufficient,
    boardJudgmentsResolved,
    failedElements,
    unclearGrounded,
    unclearElements: unclearGrounded,
    warnings,
    boardIssues,
    revisionHints,
    uncertainJudgments,
    unknownQuestions,
    elementJudgments,
    boardJudgments,
    truncatedElements,
    stats: {
      totalQuestions,
      answeredCount,
      acceptedCount,
      uncertainCount,
      unknownCount,
      unclearGroundedCount: unclearGrounded.length,
      truncatedCount: truncatedElements.length,
    },
  };
}

const SAFE_DECISION_API_CODE_RE = /^[a-z0-9_.-]{1,80}$/i;
const SECRET_LIKE_API_CODE_RE =
  /^(?:AIza|ya29\.|(?:sk|pk|rk)-|(?:sk|pk)_(?:live|test)_|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|eyJ)/i;

function sanitizeDecisionApiCode(raw, maxLen = 80) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || !SAFE_DECISION_API_CODE_RE.test(trimmed)) return null;
  if (SECRET_LIKE_API_CODE_RE.test(trimmed)) return null;
  const sanitized = sanitizeVisualAuditText(trimmed, maxLen);
  if (
    !sanitized
    || sanitized !== trimmed
    || sanitized.includes('[REDACTED]')
    || sanitized.includes('[PATH_REDACTED]')
  ) {
    return null;
  }
  return sanitized;
}

function sanitizeDecisionError(error) {
  if (!error || typeof error !== 'object') {
    return {
      code: 'unreachable',
      message: 'Decision model call failed',
      retryable: true,
    };
  }
  const code = sanitizeDecisionApiCode(error.code, 64) || 'unreachable';
  const safeApiCode = sanitizeDecisionApiCode(error.apiCode, 80);
  const safeMsg = sanitizeVisualAuditText(error.message || `Decision request failed (${code})`, 180);
  return {
    code,
    message: safeMsg || `Decision request failed (${code})`,
    retryable: error.retryable === true,
    ...(Number.isInteger(error.status) ? { status: error.status } : {}),
    ...(safeApiCode ? { apiCode: safeApiCode } : {}),
    ...(Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0 ? { retryAfterMs: error.retryAfterMs } : {}),
  };
}

function buildGeometryFailureSummary(geometryAudit) {
  if (!geometryAudit || typeof geometryAudit !== 'object') {
    return {
      failedElements: [{
        elementId: 'REGION',
        role: 'region',
        text: '',
        parentCardId: null,
        reasons: [{ dimension: 'geometry', code: 'missing_geometry_audit', detail: 'Layer A geometryAudit result is missing or invalid' }],
      }],
      revisionHints: ['Run Layer A deterministic geometry audit (auditVisualRegionGeometry) before Layer B visual critique.'],
    };
  }

  const elementsById = new Map(
    (Array.isArray(geometryAudit.elements) ? geometryAudit.elements : [])
      .filter((el) => el && typeof el.id === 'string')
      .map((el) => [el.id, el]),
  );
  const defects = Array.isArray(geometryAudit.defects) ? geometryAudit.defects : [];
  const grouped = new Map();
  const revisionHints = [];

  for (const defect of defects) {
    if (!defect || typeof defect !== 'object') continue;
    const rawElementId = typeof defect.elementId === 'string' && defect.elementId ? defect.elementId : 'REGION';
    const el = elementsById.get(rawElementId);
    const safeElementId = sanitizeVisualAuditText(rawElementId, 64) || 'REGION';
    const safeRole = el?.role ? (sanitizeVisualAuditText(el.role, 48) || 'region') : 'region';
    const rawParentCardId = el?.cardId ?? el?.parentCardId ?? null;
    const safeParentCardId = rawParentCardId ? (sanitizeVisualAuditText(rawParentCardId, 64) || null) : null;
    if (!grouped.has(safeElementId)) {
      grouped.set(safeElementId, {
        elementId: safeElementId,
        role: safeRole,
        text: el?.text ? sanitizeVisualAuditText(el.text, 80) : '',
        parentCardId: safeParentCardId,
        reasons: [],
      });
    }
    const safeCode = defect.code ? sanitizeVisualAuditText(defect.code, 64) || 'geometry_defect' : 'geometry_defect';
    const safeOtherId = defect.otherElementId ? sanitizeVisualAuditText(defect.otherElementId, 64) : '';
    const safeDetail = defect.detail ? sanitizeVisualAuditText(defect.detail, 240) : '';
    const safeSeverity = defect.severity ? (sanitizeVisualAuditText(defect.severity, 32) || 'high') : 'high';
    grouped.get(safeElementId).reasons.push({
      dimension: 'geometry',
      code: safeCode,
      severity: safeSeverity,
      ...(safeOtherId ? { otherElementId: safeOtherId } : {}),
      ...(Number.isFinite(defect.overlapPx2) ? { overlapPx2: defect.overlapPx2 } : {}),
      detail: safeDetail || `${safeElementId} failed geometry check (${safeCode})`,
    });
    revisionHints.push(`Fix geometry on ${safeElementId} [${safeCode}]: ${safeDetail || 'resolve layout defect'}.`);
  }

  if (grouped.size === 0) {
    grouped.set('REGION', {
      elementId: 'REGION',
      role: 'region',
      text: '',
      parentCardId: null,
      reasons: [{ dimension: 'geometry', code: 'geometry_not_ok', detail: 'Layer A geometryAudit reported ok !== true' }],
    });
    revisionHints.push('Fix Layer A geometry defects until geometryAudit.ok === true.');
  }

  return {
    failedElements: [...grouped.values()],
    revisionHints,
  };
}

const UNJUDGED_BECAUSE = Object.freeze({
  decision_mode_off: 'the person does not have the decision model set to use, so nothing was sent out',
  not_configured: 'no key is saved for the selected decision model, so nothing was sent out',
});

/**
 * unjudgedHints({ code, reason?, retryable?, retryAfterMs?, judged?, fixFirst? }) → string[]
 *
 * What the Agent is told when Layer A passed but the decision model did not judge the content: what was
 * checked, why the rest was not, and where to stop. `pass` stays false, so without the last part an Agent
 * told to audit until it passes would ask forever about something only the person can change.
 * judged: the lines from the part that was judged, kept in front; fixFirst: some of them are faults to fix.
 */
export function unjudgedHints({ code, reason = '', retryable = false, retryAfterMs = null, judged = [], fixFirst = false } = {}) {
  const report = 'report these cards as checked for overlap and clipping only, content not judged';
  const wait = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? ` after ${Math.ceil(retryAfterMs / 1000)} seconds` : '';
  const next = fixFirst
    ? `Fix the faults named above and check once more. If that also comes back not judged, stop: ${report}.`
    : retryable
      ? `You may ask once more${wait}. If that also comes back not judged, stop: ${report}.`
      : `Do not repeat this check for the same cards: ${report}. For later cards, runDecisionAudit: false gives pass or fail for the overlap and clipping check alone.`;
  return [
    ...judged,
    'Layer A passed: the overlap, clipping and text size check on this computer found no defect in these cards.',
    `The content was not judged (${code}): ${UNJUDGED_BECAUSE[code] ?? (reason || 'the decision model gave no usable answer')}.`,
    next,
  ];
}

/**
 * runTwoLayerVisualAudit({ geometryAudit, goal, evidenceItems, topographySummary, layoutPhotoSummary, decisionClient, thresholds })
 *
 * Orchestrates Layer A fail-fast + Layer B Decision Model critique:
 * 1. If Layer A failed (`!geometryAudit || geometryAudit.ok !== true`), stops immediately (0 decision calls).
 * 2. If decisionClient is absent, throws, or yields no answered decisions, returns honest P7 `decision_unavailable` (`pass: false`).
 * 3. Otherwise runs 1 batch Decisions call and returns structured pass/fail with element-level revisionHints.
 */
export async function runTwoLayerVisualAudit({
  geometryAudit,
  goal = '',
  evidenceItems = [],
  topographySummary = null,
  layoutPhotoSummary = null,
  decisionClient = null,
  thresholds = DEFAULT_DECISION_THRESHOLDS,
  failOnUnclearGrounded = true,
  strictGrounding,
  timeoutMs,
  signal,
} = {}) {
  // Stage 1: Layer A deterministic geometry fail-fast (0 API tokens spent on broken geometry).
  if (!geometryAudit || geometryAudit.ok !== true) {
    const { failedElements, revisionHints } = buildGeometryFailureSummary(geometryAudit);
    return {
      ok: false,
      pass: false,
      status: 'geometry_failed',
      stage: 'layer_a_geometry',
      geometryAudit: geometryAudit ?? null,
      decisionAudit: null,
      failedElements,
      boardIssues: [],
      revisionHints,
      usage: null,
      latencyMs: 0,
      decisionCalls: 0,
    };
  }

  // Stage 2: Honest P7 unavailable handling when decision client is not configured.
  if (!decisionClient || typeof decisionClient.decide !== 'function') {
    return {
      ok: false,
      pass: false,
      status: 'decision_unavailable',
      stage: 'layer_b_decision',
      geometryAudit,
      decisionAudit: null,
      failedElements: [],
      boardIssues: [],
      revisionHints: unjudgedHints({ code: 'not_configured' }),
      decisionError: {
        code: 'not_configured',
        message: 'Decision model client is not configured',
        retryable: false,
      },
      usage: null,
      latencyMs: 0,
      decisionCalls: 0,
    };
  }

  const request = buildVisualAuditDecisionRequest({
    goal,
    evidenceItems,
    elements: Array.isArray(geometryAudit.elements) ? geometryAudit.elements : [],
    topographySummary,
    layoutPhotoSummary,
  });

  let response;
  try {
    response = await decisionClient.decide({
      input: request.input,
      questions: request.questions,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch (error) {
    const decisionError = sanitizeDecisionError(error);
    return {
      ok: false,
      pass: false,
      status: 'decision_unavailable',
      stage: 'layer_b_decision',
      geometryAudit,
      decisionAudit: null,
      failedElements: [],
      boardIssues: [],
      revisionHints: unjudgedHints({ ...decisionError, reason: 'the decision model could not be used' }),
      decisionError,
      usage: null,
      latencyMs: 0,
      decisionCalls: 1,
    };
  }

  if (!isPlainRecord(response) || !isPlainRecord(response.answers)) {
    return {
      ok: false,
      pass: false,
      status: 'decision_unavailable',
      stage: 'layer_b_decision',
      geometryAudit,
      decisionAudit: null,
      failedElements: [],
      boardIssues: [],
      revisionHints: unjudgedHints({ code: 'bad_response' }),
      decisionError: {
        code: 'bad_response',
        message: 'Decision response contained no answers object',
        retryable: false,
      },
      usage: response?.usage ?? null,
      latencyMs: Number.isFinite(response?.latencyMs) ? response.latencyMs : 0,
      decisionCalls: 1,
    };
  }

  const decisionAudit = evaluateVisualAuditDecisions(response, request.meta, {
    thresholds,
    failOnUnclearGrounded,
    strictGrounding,
  });
  const { totalQuestions, answeredCount, acceptedCount, uncertainCount, unknownCount } = decisionAudit.stats;
  const hasAcceptedFailures = decisionAudit.failedElements.length > 0 || decisionAudit.boardIssues.length > 0;
  const zeroAccepted = totalQuestions > 0 && acceptedCount === 0;
  const majorityUnknown = totalQuestions > 0 && unknownCount > Math.floor(totalQuestions / 2);
  const insufficientAccepted = totalQuestions > 0 && acceptedCount < Math.ceil(totalQuestions / 2);
  const boardResolved = decisionAudit.boardJudgmentsResolved === true;

  // Honest P7 guard: NEVER certify pass when answers are missing/refused, zero accepted,
  // majority unknown/unaccepted, or required board-level judgments are unresolved.
  if (answeredCount === 0 || zeroAccepted || majorityUnknown || (!hasAcceptedFailures && (insufficientAccepted || !boardResolved))) {
    const reasonMsg = answeredCount === 0
      ? 'All decision answers were refused, missing, or invalid'
      : zeroAccepted
        ? `Zero of ${totalQuestions} visual audit decisions reached accepted confidence (${uncertainCount} uncertain, ${unknownCount} unknown)`
        : majorityUnknown
          ? `Majority of visual audit questions were unanswered (${unknownCount}/${totalQuestions} unknown)`
          : !boardResolved
            ? 'Required board-level visual audit judgments (board_placement / comprehension_3s) were not accepted'
            : `Insufficient accepted visual audit decisions (${acceptedCount}/${totalQuestions} accepted)`;
    return {
      ok: false,
      pass: false,
      status: 'decision_unavailable',
      stage: 'layer_b_decision',
      geometryAudit,
      decisionAudit,
      failedElements: decisionAudit.failedElements,
      boardIssues: decisionAudit.boardIssues,
      revisionHints: unjudgedHints({
        code: answeredCount === 0 ? 'bad_response' : 'insufficient_decisions',
        reason: `the decision model did not give enough sure answers (${reasonMsg})`,
        judged: answeredCount === 0 ? [] : decisionAudit.revisionHints,
        fixFirst: hasAcceptedFailures,
      }),
      decisionError: {
        code: answeredCount === 0 ? 'bad_response' : 'insufficient_decisions',
        message: reasonMsg,
        retryable: false,
      },
      usage: response.usage ?? null,
      latencyMs: Number.isFinite(response.latencyMs) ? response.latencyMs : 0,
      decisionCalls: 1,
    };
  }

  const pass = decisionAudit.pass;
  return {
    ok: true,
    pass,
    status: pass ? 'pass' : 'revision_required',
    stage: 'complete',
    geometryAudit,
    decisionAudit,
    failedElements: decisionAudit.failedElements,
    unclearGrounded: decisionAudit.unclearGrounded,
    unclearElements: decisionAudit.unclearElements,
    warnings: decisionAudit.warnings,
    boardIssues: decisionAudit.boardIssues,
    revisionHints: decisionAudit.revisionHints,
    usage: response.usage ?? null,
    latencyMs: Number.isFinite(response.latencyMs) ? response.latencyMs : 0,
    model: response.model ?? decisionClient.model ?? null,
    decisionCalls: 1,
  };
}
