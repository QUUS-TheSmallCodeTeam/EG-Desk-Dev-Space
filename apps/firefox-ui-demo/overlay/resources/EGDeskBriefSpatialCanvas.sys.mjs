// Pure, XSS-safe Spatial Brief Canvas projection engine & interactive DOM/SVG controller.
// Single Source of Truth for EG-Desk Visual Briefs:
//   - Mode B (Spatial Canvas Body): real interactive spatial node cards inside a Group Frame
//     with live directional SVG narrative/flow arrows + dashed live Canvas reference arrows.
//   - Mode A (Shell View): wraps the same Brief into a Side-Dock or single Card shell.
//
// Security & runtime guarantees:
//   - Zero Node built-ins, zero innerHTML / outerHTML / insertAdjacentHTML.
//   - Strict createElementNS(HTML_NS) / createElementNS(SVG_NS) safe in Gecko XUL & Node shims.
//   - Zero cross-realm instanceof checks on built-ins (Array/Map/Set/Error).

import {
  normalizeBriefUserNotes,
  sanitizeBriefUserNoteText,
  validateVisualBrief,
  VISUAL_BRIEF_LIMITS,
  VISUAL_BRIEF_PREZI_LEVEL_LABELS,
} from './EGDeskBriefSchema.sys.mjs';
import {
  resolveBriefTargetCard,
} from './EGDeskBriefRenderer.sys.mjs';
import { setInlineMarkdown } from './EGDeskMarkdown.sys.mjs';
import {
  redactSensitiveText,
} from './EGDeskTextSanitizer.sys.mjs';

export { resolveBriefTargetCard };

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const SVG_NS = 'http://www.w3.org/2000/svg';
const USER_NOTE_BLOCK_ID_RE = /^user-note-[A-Za-z0-9_.:-]{1,64}$/;

function isUserNoteBlockId(blockId) {
  return typeof blockId === 'string' && USER_NOTE_BLOCK_ID_RE.test(blockId.trim());
}

export const SPATIAL_BRIEF_DEFAULTS = Object.freeze({
  originX: 120,
  originY: 120,
  padTop: 68,
  padX: 36,
  padBottom: 36,
  gapX: 64,
  gapY: 44,
  maxRowWidth: 1180,
  maxNodes: 12,
});

const BLOCK_TYPE_LABELS = Object.freeze({
  hero: '개요',
  metrics: '핵심 지표',
  flow: '흐름',
  compare: '비교',
  code: '코드',
  checklist: '체크리스트',
  callout: '노트',
  spotlight: '관련 카드',
  'bar-chart': '차트',
  timeline: '타임라인',
  tabs: '탭',
  layers: '계층',
  sequence: '시퀀스',
  actions: '실행',
  quadrant: '2x2 매트릭스',
  'approval-receipt': '승인 확인',
});

export const FLOW_NODE_KIND_LABELS = Object.freeze({
  start: '시작',
  process: '단계',
  decision: '분기',
  store: '저장',
  agent: '에이전트',
  end: '', // the last box of a drawing, not something that is done
});

const OPEN_CARD_KIND_LABELS = Object.freeze({
  browser: '웹',
  file: '파일',
  terminal: '터미널',
  memo: '메모',
  note: '메모',
  ontology: '온톨로지',
  chat: '대화',
  entity: '그룹',
  'entity-frame': '그룹',
});

const SPATIAL_CHAT_PROMPT_MAX_CHARS = 1200;
const SPATIAL_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const SPATIAL_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const SPATIAL_URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const SPATIAL_HOST_PORT_RE = /^[a-zA-Z0-9.-]+:\d+(?:[/?#]|$)/;
const SPATIAL_MAX_PERSISTED_BRIEFS = 64;
const SPATIAL_MAX_AUTO_EDIT_IDS = 128;

function ownLabelLookup(table, key, fallback = '') {
  if (typeof key !== 'string' || !key) return fallback;
  return Object.hasOwn(table, key) ? table[key] : fallback;
}

function safeReadProp(obj, key, fallback = undefined) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return fallback;
  try {
    return obj[key];
  } catch {
    return fallback;
  }
}

function sliceUtf16Safe(str, max) {
  if (typeof str !== 'string' || !str || max <= 0) return '';
  if (str.length <= max) return str;
  let cut = max;
  const last = str.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return str.slice(0, cut);
}

function sanitizeSpatialUrl(raw, maxLen = 400) {
  const cleaned = cleanText(raw, maxLen);
  if (!cleaned) return '';
  const compact = cleaned.replace(/\s+/g, '');
  const m = SPATIAL_URL_SCHEME_RE.exec(compact);
  if (m) {
    const scheme = m[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      if (!SPATIAL_HOST_PORT_RE.test(compact)) return '';
    }
  }
  return cleaned;
}

function formatOpenCardKindLabel(card) {
  const key = cleanText(safeReadProp(card, 'kind') || safeReadProp(card, 'cardType') || safeReadProp(card, 'type') || '', 40).toLowerCase();
  return ownLabelLookup(OPEN_CARD_KIND_LABELS, key, '카드');
}

function redactSensitivePromptText(raw, maxLen = 400, { singleLine = false } = {}) {
  if (typeof raw !== 'string') return '';
  let text = sanitizeBriefUserNoteText(raw, Math.max(maxLen * 2, 1600));
  if (!text) return '';
  text = redactSensitiveText(text.replace(/\u2014/g, ' - '), {
    placeholder: '[REDACTED]',
    includePrivateKeys: true,
    includeKeyValues: true,
    strictBareKeyValues: true,
    includePii: true,
    preserveBearerPrefix: true,
  });
  if (singleLine) {
    text = text.replace(/\s+/g, ' ').trim();
  } else {
    text = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }
  if (text.length > maxLen) {
    text = `${sliceUtf16Safe(text, Math.max(1, maxLen - 3)).trimEnd()}...`;
  }
  return text.replace(SPATIAL_LONE_SURROGATE_RE, '');
}

/**
 * Pure helper building a concise, PII/secret-redacted Korean chat prompt (<= 1200 chars, zero em-dash)
 * summarizing a Spatial Brief's title, summary, checklist progress, and ALL user [메모] / [+ 메모] notes.
 */
export function buildSpatialBriefChatPrompt(brief, options = {}) {
  const safeOptions = isPlainObject(options) ? options : {};
  const maxChars = Math.max(
    120,
    Math.min(SPATIAL_CHAT_PROMPT_MAX_CHARS, Math.round(finiteNum(safeReadProp(safeOptions, 'maxChars'), SPATIAL_CHAT_PROMPT_MAX_CHARS)))
  );
  const src = isPlainObject(brief) ? brief : {};
  const rawBlocks = safeReadProp(src, 'blocks');
  const blocks = Array.isArray(rawBlocks) ? rawBlocks.filter(isPlainObject) : [];
  const briefId = cleanText(safeReadProp(src, 'id'), 96);
  const title = redactSensitivePromptText(safeReadProp(src, 'title') || 'Visual Brief', 100, { singleLine: true }) || 'Visual Brief';

  const heroBlock = blocks.find(b => safeReadProp(b, 'type') === 'hero') || null;
  const rawSummary = safeReadProp(src, 'summary') || safeReadProp(src, 'subtitle') || safeReadProp(heroBlock, 'lead') || '';
  const summary = redactSensitivePromptText(rawSummary, 180, { singleLine: true });

  // Collect checklist progress across all checklist blocks (excluding comparison matrix variant)
  const doneLabels = [];
  const todoLabels = [];
  for (const blk of blocks) {
    if (blk.type !== 'checklist' || blk.variant === 'matrix') continue;
    const items = Array.isArray(blk.items) ? blk.items.filter(isPlainObject) : [];
    for (const item of items) {
      const lbl = redactSensitivePromptText(item.label || '', 60, { singleLine: true });
      if (!lbl) continue;
      if (item.status === 'done') doneLabels.push(lbl);
      else todoLabels.push(lbl);
    }
  }
  const totalCheck = doneLabels.length + todoLabels.length;
  let checklistLine = '';
  if (totalCheck > 0) {
    const parts = [`체크리스트 (${doneLabels.length}/${totalCheck} 완료)`];
    if (doneLabels.length > 0) {
      const donePreview = doneLabels.slice(0, 3).join(', ') + (doneLabels.length > 3 ? ` 외 ${doneLabels.length - 3}건` : '');
      parts.push(`완료: ${donePreview}`);
    }
    if (todoLabels.length > 0) {
      const todoPreview = todoLabels.slice(0, 3).join(', ') + (todoLabels.length > 3 ? ` 외 ${todoLabels.length - 3}건` : '');
      parts.push(`미완료: ${todoPreview}`);
    }
    checklistLine = parts.join(' | ');
  }

  // Resolve block label for userNotes entries
  const resolveBlockLabel = (note) => {
    let matchedBlock = null;
    if (note.blockId) {
      matchedBlock = blocks.find(b => b.id === note.blockId) || null;
    }
    if (!matchedBlock && note.nodeId && briefId) {
      matchedBlock = blocks.find(b => b.id && note.nodeId === `sb-${briefId}-${b.id}`) || null;
    }
    if (!matchedBlock && Number.isInteger(note.blockIndex) && blocks[note.blockIndex]) {
      matchedBlock = blocks[note.blockIndex];
    }
    if (!matchedBlock) return '';
    const rawLbl = matchedBlock.type === 'hero'
      ? (matchedBlock.headline || matchedBlock.title)
      : (matchedBlock.title || matchedBlock.headline || ownLabelLookup(BLOCK_TYPE_LABELS, matchedBlock.type, ''));
    return redactSensitivePromptText(rawLbl, 40, { singleLine: true });
  };

  // Collect ALL user [메모] annotations + [+ 메모] user-note-* cards without duplication
  const collectedNotes = [];
  const seenNoteSignatures = new Set();
  const rawUserNotes = safeReadProp(src, 'userNotes');
  const normalizedNotes = Array.isArray(rawUserNotes) ? normalizeBriefUserNotes(rawUserNotes) : [];

  for (const note of normalizedNotes) {
    const text = redactSensitivePromptText(note.text || '', 220, { singleLine: true });
    if (!text) continue;
    const label = resolveBlockLabel(note);
    const sig = `${note.blockId || ''}|${text}`;
    if (seenNoteSignatures.has(sig)) continue;
    seenNoteSignatures.add(sig);
    collectedNotes.push(label ? `[${label}] ${text}` : text);
  }

  for (const blk of blocks) {
    if (!isUserNoteBlockId(blk.id) || blk.type !== 'callout') continue;
    const rawBody = typeof blk.body === 'string' ? blk.body.trim() : '';
    if (!rawBody || rawBody === '새 메모') continue;
    const text = redactSensitivePromptText(rawBody, 220, { singleLine: true });
    if (!text) continue;
    const sig = `${blk.id}|${text}`;
    if (seenNoteSignatures.has(sig)) continue;
    seenNoteSignatures.add(sig);
    const label = redactSensitivePromptText(blk.title || '내 메모', 40, { singleLine: true }) || '내 메모';
    collectedNotes.push(`[${label}] ${text}`);
  }

  const headerLine = `[브리프: ${title}]`;
  const closingLine = collectedNotes.length > 0
    ? '위 브리프 내용과 사용자 메모를 반영해 이어서 논의하고 다음 단계를 제안해 주세요.'
    : '위 브리프 내용을 바탕으로 이어서 논의하고 다음 단계를 제안해 주세요.';

  const lines = [headerLine];
  if (summary) lines.push(`요약: ${summary}`);
  if (checklistLine) lines.push(checklistLine);

  const buildOutput = (noteEntries) => {
    const out = [...lines];
    if (noteEntries.length > 0) {
      out.push(`사용자 메모 (${collectedNotes.length}건):`);
      for (const item of noteEntries) out.push(`- ${item}`);
    }
    out.push(closingLine);
    return out.join('\n').replace(/\u2014/g, ' - ');
  };

  let prompt = buildOutput(collectedNotes);
  if (prompt.length <= maxChars) return prompt;

  // Budget-aware compaction preserving header, checklist, closing line, and as many user notes as fit
  const baseOverhead = buildOutput([]).length + (collectedNotes.length > 0 ? (`사용자 메모 (${collectedNotes.length}건):\n`).length : 0);
  const availableForNotes = Math.max(0, maxChars - baseOverhead);
  if (collectedNotes.length > 0 && availableForNotes > 24) {
    const fittedNotes = [];
    let used = 0;
    const perNoteBudget = Math.max(36, Math.floor(availableForNotes / Math.min(collectedNotes.length, 6)) - 4);
    for (let i = 0; i < collectedNotes.length; i++) {
      let item = collectedNotes[i];
      if (item.length > perNoteBudget) {
        item = `${sliceUtf16Safe(item, Math.max(8, perNoteBudget - 3)).trimEnd()}...`;
      }
      const lineCost = item.length + 3; // "- " + "\n"
      if (used + lineCost > availableForNotes) {
        const remaining = collectedNotes.length - i;
        const moreLine = `외 ${remaining}건의 사용자 메모`;
        if (used + moreLine.length + 3 <= availableForNotes) {
          fittedNotes.push(moreLine);
        }
        break;
      }
      fittedNotes.push(item);
      used += lineCost;
    }
    prompt = buildOutput(fittedNotes);
  }

  if (prompt.length > maxChars) {
    prompt = `${sliceUtf16Safe(prompt, Math.max(1, maxChars - 3)).trimEnd()}...`;
  }
  return prompt.replace(/\u2014/g, ' - ').replace(SPATIAL_LONE_SURROGATE_RE, '');
}

function formatFlowNodeKindLabel(kind) {
  const key = typeof kind === 'string' ? kind.trim().toLowerCase() : '';
  if (!key) return '';
  return ownLabelLookup(FLOW_NODE_KIND_LABELS, key, kind);
}

const COMPACT_COMPANION_TYPES = Object.freeze(['metrics', 'bar-chart', 'callout', 'spotlight']);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function finiteNum(v, fallback = 0) {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function cleanText(v, max = 200) {
  if (typeof v !== 'string') return '';
  const cleaned = v
    .replace(SPATIAL_UNSAFE_CTRL_RE, ' ')
    .replace(SPATIAL_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sliceUtf16Safe(cleaned, max);
}

function normalizeRect(raw) {
  if (!isPlainObject(raw)) return null;
  const x = finiteNum(raw.x, NaN);
  const y = finiteNum(raw.y, NaN);
  const width = finiteNum(raw.width ?? raw.w, NaN);
  const height = finiteNum(raw.height ?? raw.h, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function normalizeOpenCanvasCard(raw) {
  if (!isPlainObject(raw)) return null;
  const id = cleanText(raw.id ?? raw.cardId, 120);
  if (!id) return null;
  const geometry = normalizeRect(raw.geometry ?? raw.rect ?? raw);
  const type = cleanText(raw.type ?? raw.kind ?? raw.cardType, 40).toLowerCase();
  return {
    id,
    type,
    kind: cleanText(raw.kind, 40).toLowerCase(),
    cardType: cleanText(raw.cardType ?? raw.type ?? raw.kind, 40).toLowerCase(),
    title: cleanText(raw.title ?? raw.label, 180),
    url: sanitizeSpatialUrl(raw.url ?? raw.host, 400),
    subjectId: cleanText(raw.subjectId ?? raw.entityId, 120),
    geometry,
    raw,
  };
}

function getCardSizeForBlock(block, isFlowSubNode = false) {
  if (isFlowSubNode) return { width: 256, height: 140 };
  switch (block?.type) {
    case 'hero':
      return { width: 420, height: 188 };
    case 'metrics': {
      const itemCount = Array.isArray(block.items) ? Math.min(block.items.length, 6) : 0;
      const rows = Math.max(1, Math.ceil(itemCount / 2));
      const height = rows <= 1 ? 188 : rows === 2 ? 236 : 296;
      return { width: rows >= 2 ? 340 : 320, height };
    }
    case 'bar-chart':
      return { width: 320, height: 188 };
    case 'callout': {
      const bodyLen = typeof block?.body === 'string' ? block.body.trim().length : 0;
      return { width: 320, height: bodyLen > 110 ? 232 : 188 };
    }
    case 'flow':
      return { width: 460, height: 240 };
    case 'compare': {
      const leftPoints = Array.isArray(block.left?.points)
        ? block.left.points.filter(p => typeof p === 'string' && p.trim()).length
        : 0;
      const rightPoints = Array.isArray(block.right?.points)
        ? block.right.points.filter(p => typeof p === 'string' && p.trim()).length
        : 0;
      const rows = Math.min(4, Math.max(leftPoints, rightPoints));
      const hasVerdict = typeof block.verdict === 'string' && Boolean(block.verdict.trim());
      const baseHeight = rows <= 2 ? 248 : rows === 3 ? 296 : 336;
      const height = rows >= 3 && hasVerdict ? baseHeight + 24 : baseHeight;
      return { width: rows >= 3 ? 460 : 420, height };
    }
    case 'sequence':
    case 'layers':
    case 'code':
    case 'quadrant':
      return { width: 420, height: 248 };
    case 'approval-receipt':
      return { width: 420, height: 328 };
    case 'checklist': {
      if (block.variant === 'matrix') {
        const colCount = Array.isArray(block.columns) ? block.columns.length : 0;
        const rowCount = Array.isArray(block.rows) ? block.rows.length : 0;
        return {
          width: Math.min(580, Math.max(480, 200 + colCount * 102)),
          height: Math.min(400, Math.max(220, 128 + rowCount * 48)),
        };
      }
      return { width: 360, height: 220 };
    }
    case 'timeline':
    case 'tabs':
    case 'spotlight':
    case 'actions':
    default:
      return { width: 360, height: 220 };
  }
}

function extractBlockSummary(block) {
  if (!isPlainObject(block)) return '';
  switch (block.type) {
    case 'hero':
      return cleanText(block.lead || block.eyebrow || '', 220);
    case 'metrics': {
      const items = Array.isArray(block.items) ? block.items.filter(isPlainObject) : [];
      return items.slice(0, 3).map(it => `${it.label ?? ''}: ${it.value ?? ''}${it.unit ? ` ${it.unit}` : ''}`).join(' | ');
    }
    case 'flow': {
      const nCount = Array.isArray(block.nodes) ? block.nodes.filter(isPlainObject).length : 0;
      const eCount = Array.isArray(block.edges) ? block.edges.filter(isPlainObject).length : 0;
      return `${nCount}개 노드 · ${eCount}개 연결`;
    }
    case 'compare':
      return cleanText(block.verdict || `${block.left?.heading || ''} vs ${block.right?.heading || ''}`, 200);
    case 'code':
      return cleanText(block.filename || block.language || `${String(block.content || '').split('\n').length} lines`, 140);
    case 'checklist': {
      if (block.variant === 'matrix') {
        const rows = Array.isArray(block.rows) ? block.rows.filter(isPlainObject).length : 0;
        const cols = Array.isArray(block.columns) ? block.columns.filter(c => c != null).length : 0;
        return `${rows}개 옵션 x ${cols}개 기준`;
      }
      const items = Array.isArray(block.items) ? block.items.filter(isPlainObject) : [];
      const done = items.filter(it => it.status === 'done').length;
      return `${done} / ${items.length} 완료`;
    }
    case 'callout': {
      const firstBullet = Array.isArray(block.bullets) ? block.bullets.find(b => typeof b === 'string' && b.trim()) : '';
      return cleanText(block.body || firstBullet || '', 220);
    }
    case 'spotlight': {
      const targets = Array.isArray(block.targets) ? block.targets.filter(isPlainObject) : [];
      return cleanText(block.caption || targets.map(t => t.label).filter(Boolean).join(', '), 200);
    }
    case 'bar-chart': {
      const items = Array.isArray(block.items) ? block.items.filter(isPlainObject) : [];
      return cleanText(block.subtitle || `${items.length}개 항목`, 180);
    }
    case 'timeline': {
      const items = Array.isArray(block.items) ? block.items.filter(isPlainObject) : [];
      return cleanText(items.slice(0, 2).map(it => it.title || it.label).filter(Boolean).join(' -> '), 180);
    }
    case 'tabs': {
      const tabs = Array.isArray(block.tabs) ? block.tabs.filter(isPlainObject) : [];
      return cleanText(tabs.map(t => t.label).filter(Boolean).join(' · '), 180);
    }
    case 'layers': {
      const layers = Array.isArray(block.layers) ? block.layers.filter(isPlainObject) : [];
      return cleanText(block.subtitle || layers.map(l => l.name).filter(Boolean).join(' / '), 180);
    }
    case 'sequence': {
      const actors = Array.isArray(block.actors) ? block.actors.filter(isPlainObject) : [];
      const msgs = Array.isArray(block.messages) ? block.messages.filter(isPlainObject) : [];
      return cleanText(block.subtitle || `${actors.length}개 참여자 · ${msgs.length}개 메시지`, 180);
    }
    case 'actions': {
      const items = Array.isArray(block.items) ? block.items.filter(isPlainObject) : [];
      return cleanText(block.caption || items.map(a => a.label).filter(Boolean).join(' · '), 180);
    }
    case 'quadrant': {
      const pts = Array.isArray(block.points) ? block.points.filter(isPlainObject) : [];
      return cleanText(block.subtitle || `${pts.length}개 포인트`, 180);
    }
    case 'approval-receipt': {
      return cleanText(`${block.headline || ''} · ${block.targetLabel || ''}`, 180);
    }
    default:
      return '';
  }
}

function collectBlockCardRefs(block, matchingSteps = []) {
  const refs = [];
  const seen = new Set();
  const addRef = raw => {
    if (!isPlainObject(raw)) return;
    const rawUrlMatch = typeof raw.urlMatch === 'string' ? raw.urlMatch : '';
    const safeUrlMatch = rawUrlMatch ? sanitizeSpatialUrl(rawUrlMatch, 400) : '';
    const refObj = rawUrlMatch && safeUrlMatch !== rawUrlMatch
      ? { ...raw, urlMatch: safeUrlMatch }
      : raw;
    const sig = [
      refObj.cardId || '',
      refObj.cardType || '',
      refObj.titleMatch || '',
      refObj.urlMatch || '',
      refObj.annotationSetId || '',
      refObj.label || '',
    ].join('|');
    if (sig === '|||||' || seen.has(sig)) return;
    seen.add(sig);
    refs.push(refObj);
  };

  if (isPlainObject(block)) {
    switch (block.type) {
      case 'spotlight':
        for (const t of Array.isArray(block.targets) ? block.targets : []) addRef(t);
        break;
      case 'flow':
        for (const n of Array.isArray(block.nodes) ? block.nodes : []) {
          if (!isPlainObject(n)) continue;
          if (isPlainObject(n.cardRef)) addRef(n.cardRef);
          else if (typeof n.spotlightCardId === 'string' && n.spotlightCardId) {
            addRef({ label: n.label || n.spotlightCardId, cardId: n.spotlightCardId, emphasis: 'spotlight' });
          }
        }
        break;
      case 'sequence':
        for (const a of Array.isArray(block.actors) ? block.actors : []) if (isPlainObject(a?.cardRef)) addRef(a.cardRef);
        for (const m of Array.isArray(block.messages) ? block.messages : []) if (isPlainObject(m?.cardRef)) addRef(m.cardRef);
        break;
      case 'bar-chart':
        for (const it of Array.isArray(block.items) ? block.items : []) if (isPlainObject(it?.cardRef)) addRef(it.cardRef);
        break;
      case 'layers':
        for (const l of Array.isArray(block.layers) ? block.layers : []) {
          if (!isPlainObject(l)) continue;
          for (const it of Array.isArray(l.items) ? l.items : []) if (isPlainObject(it?.cardRef)) addRef(it.cardRef);
        }
        break;
      case 'tabs':
        for (const t of Array.isArray(block.tabs) ? block.tabs : []) if (isPlainObject(t?.cardRef)) addRef(t.cardRef);
        break;
      case 'timeline':
        for (const it of Array.isArray(block.items) ? block.items : []) if (isPlainObject(it?.cardRef)) addRef(it.cardRef);
        break;
      case 'quadrant':
        for (const pt of Array.isArray(block.points) ? block.points : []) if (isPlainObject(pt?.cardRef)) addRef(pt.cardRef);
        break;
      case 'checklist':
        for (const it of Array.isArray(block.items) ? block.items : []) {
          if (typeof it?.spotlightCardId === 'string' && it.spotlightCardId) {
            addRef({ label: it.label || it.spotlightCardId, cardId: it.spotlightCardId, emphasis: 'spotlight' });
          }
        }
        break;
      case 'actions':
        for (const act of Array.isArray(block.items) ? block.items : []) {
          if (act?.type === 'spotlight-card' && isPlainObject(act.target)) addRef(act.target);
        }
        break;
    }
  }

  for (const step of matchingSteps) {
    if (Array.isArray(step?.spotlight)) {
      for (const t of step.spotlight) addRef(t);
    }
  }
  return refs;
}

/**
 * Pure geometry helper computing a clean cubic Bezier SVG path, midpoint label coordinates,
 * and directional arrowhead orientation between two world-space rectangles.
 * Handles horizontal (left-to-right / right-to-left), vertical (top-to-bottom / bottom-to-top),
 * and diagonal pairs cleanly without crossing through box interiors.
 */
export function computeSpatialEdgePath(fromRect, toRect, kind = 'narrative', options = null) {
  const a = normalizeRect(fromRect) || { x: 0, y: 0, width: 240, height: 120 };
  const b = normalizeRect(toRect) || { x: 320, y: 0, width: 240, height: 120 };

  const aCx = a.x + a.width / 2;
  const aCy = a.y + a.height / 2;
  const bCx = b.x + b.width / 2;
  const bCy = b.y + b.height / 2;
  const dx = bCx - aCx;
  const dy = bCy - aCy;

  const forcedFromSide = options?.fromSide === 'left' || options?.fromSide === 'right'
    ? options.fromSide
    : null;

  // Signed corridor gaps between the two boxes along X and Y axes.
  const gapH = b.x >= a.x + a.width
    ? b.x - (a.x + a.width)
    : a.x >= b.x + b.width
      ? a.x - (b.x + b.width)
      : -Math.min(a.x + a.width, b.x + b.width) + Math.max(a.x, b.x);
  const gapV = b.y >= a.y + a.height
    ? b.y - (a.y + a.height)
    : a.y >= b.y + b.height
      ? a.y - (b.y + b.height)
      : -Math.min(a.y + a.height, b.y + b.height) + Math.max(a.y, b.y);

  // Only computeEdgePathAround asks for these: 'between' two rows, or 'under' the one both blocks are in.
  const way = options?.way || null;
  const bend = way ? finiteNum(options.bend, 1) : 1;

  let axis;
  if (forcedFromSide) {
    axis = 'horizontal';
  } else if (way) {
    axis = 'vertical';
  } else if (gapH > 0 && gapV <= 0) {
    axis = 'horizontal';
  } else if (gapV > 0 && gapH <= 0) {
    axis = 'vertical';
  } else if (gapH > 0 && gapV > 0) {
    // Diagonal with clear separation on both axes: route through the dominant separation corridor
    // while preferring horizontal flow when horizontal displacement dominates.
    axis = (Math.abs(dx) >= Math.abs(dy) && gapH >= Math.min(gapV, 32))
      ? 'horizontal'
      : (gapV >= gapH ? 'vertical' : 'horizontal');
  } else {
    axis = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
  }

  let x1, y1, x2, y2, c1x, c1y, c2x, c2y, fromSide, toSide;
  if (forcedFromSide) {
    const dir = forcedFromSide === 'right' ? 1 : -1;
    fromSide = forcedFromSide;
    x1 = forcedFromSide === 'right' ? a.x + a.width : a.x;
    y1 = aCy;
    const targetIsRightOfPort = bCx >= x1;
    toSide = targetIsRightOfPort ? 'left' : 'right';
    x2 = targetIsRightOfPort ? b.x : b.x + b.width;
    y2 = bCy;
    const toDir = toSide === 'left' ? -1 : 1;
    const span = Math.hypot(x2 - x1, y2 - y1);
    const ctrl = Math.max(36, Math.min(180, span * 0.42));
    c1x = x1 + dir * ctrl;
    c1y = y1;
    c2x = x2 + toDir * ctrl;
    c2y = y2;
  } else if (axis === 'horizontal') {
    const ltr = dx >= 0;
    const dir = ltr ? 1 : -1;
    fromSide = ltr ? 'right' : 'left';
    toSide = ltr ? 'left' : 'right';
    x1 = ltr ? a.x + a.width : a.x;
    y1 = aCy;
    x2 = ltr ? b.x : b.x + b.width;
    y2 = bCy;
    const span = Math.abs(x2 - x1);
    const ctrl = gapH > 0
      ? Math.max(16, Math.min(180, span * 0.5))
      : Math.max(44, Math.min(160, Math.max(span, 60) * 0.45));
    c1x = x1 + dir * ctrl;
    c1y = y1;
    c2x = x2 - dir * ctrl;
    c2y = y2;
  } else if (way === 'under') {
    fromSide = 'bottom';
    toSide = 'bottom';
    x1 = aCx;
    y1 = a.y + a.height;
    x2 = bCx;
    y2 = b.y + b.height;
    c1x = x1;
    c2x = x2;
    c1y = c2y = Math.max(y1, y2) + 36 * bend;
  } else {
    const ttb = dy >= 0;
    const dir = ttb ? 1 : -1;
    fromSide = ttb ? 'bottom' : 'top';
    toSide = ttb ? 'top' : 'bottom';
    x1 = aCx;
    y1 = ttb ? a.y + a.height : a.y;
    x2 = bCx;
    y2 = ttb ? b.y : b.y + b.height;
    const span = Math.abs(y2 - y1);
    const ctrl = bend * (gapV > 0
      ? Math.max(16, Math.min(180, span * 0.5))
      : Math.max(44, Math.min(160, Math.max(span, 60) * 0.45)));
    c1x = x1;
    c1y = y1 + dir * ctrl;
    c2x = x2;
    c2y = y2 - dir * ctrl;
  }

  // Exact cubic Bezier midpoint at t = 0.5
  const midX = 0.125 * x1 + 0.375 * c1x + 0.375 * c2x + 0.125 * x2;
  const midY = 0.125 * y1 + 0.375 * c1y + 0.375 * c2y + 0.125 * y2;
  const tanX = x2 - c2x;
  const tanY = y2 - c2y;
  const angleDeg = round1(Math.atan2(tanY, tanX) * (180 / Math.PI));
  const isDiagonal = Math.abs(dx) > 40 && Math.abs(dy) > 40;
  const orientation = isDiagonal ? 'diagonal' : axis;

  return {
    d: `M ${round1(x1)} ${round1(y1)} C ${round1(c1x)} ${round1(c1y)}, ${round1(c2x)} ${round1(c2y)}, ${round1(x2)} ${round1(y2)}`,
    from: { x: round1(x1), y: round1(y1), side: fromSide },
    to: { x: round1(x2), y: round1(y2), side: toSide },
    midpoint: { x: round1(midX), y: round1(midY) },
    angleDeg,
    axis,
    orientation,
    kind: kind || 'narrative',
  };
}

// Whether the line comes behind one of these blocks, or closer to it than this.
function edgePathMeets(d, blocks, near = 8) {
  const [x1, y1, c1x, c1y, c2x, c2y, x2, y2] = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  for (let i = 1; i < 32; i++) {
    const t = i / 32;
    const u = 1 - t;
    const x = u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2;
    const y = u * u * u * y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y2;
    if (blocks.some(b => x > b.x - near && x < b.x + b.width + near && y > b.y - near && y < b.y + b.height + near)) return true;
  }
  return false;
}

/**
 * As computeSpatialEdgePath, for two blocks among the others of the brief. A line that would run behind a block it has
 * nothing to do with takes the gap between the rows, or goes under the row. With no such way it stays as it was.
 * `held` is the route it has while a block is dragged: it is kept until it is in the way itself, and given up for the
 * plain line only once that is well clear.
 */
export function computeEdgePathAround(from, to, kind, blocks, held = null) {
  const plain = computeSpatialEdgePath(from, to, kind);
  plain.route = 'plain';
  const others = blocks.filter(block => block !== from && block !== to);
  const way = to.y >= from.y + from.height || from.y >= to.y + to.height ? 'between' : 'under';
  const around = bend => Object.assign(computeSpatialEdgePath(from, to, kind, { way, bend }), { route: `${way} ${bend}` });
  const bends = [1, 1.8, 2.6];
  const heldBend = bends.find(bend => held === `${way} ${bend}`);
  if (!edgePathMeets(plain.d, others, heldBend ? 32 : 8)) return plain;
  const kept = heldBend ? around(heldBend) : plain;
  if (heldBend && !edgePathMeets(kept.d, others)) return kept;
  if (heldBend && !edgePathMeets(plain.d, others)) return plain;
  for (const bend of bends) {
    if (bend === heldBend) continue;
    const path = around(bend);
    if (!edgePathMeets(path.d, others)) return path;
  }
  return kept;
}

function assignFlowRanks(flowNodes, flowEdges) {
  const validNodes = (Array.isArray(flowNodes) ? flowNodes : []).filter(isPlainObject);
  const ids = validNodes.map((n, idx) => n.id || `n${idx + 1}`);
  const idSet = new Set(ids);
  const inDeg = new Map(ids.map(id => [id, 0]));
  const out = new Map(ids.map(id => [id, []]));

  for (const e of Array.isArray(flowEdges) ? flowEdges : []) {
    if (!isPlainObject(e) || !idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    out.get(e.from).push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }

  // Cycle-safe iterative DFS DAG extraction
  const color = new Map(ids.map(id => [id, 0]));
  const dagOut = new Map(ids.map(id => [id, []]));
  const roots = ids.filter(id => (inDeg.get(id) || 0) === 0);
  const rootSet = new Set(roots);
  const order = [...roots, ...ids.filter(id => !rootSet.has(id))];
  for (const startId of order) {
    if (color.get(startId) !== 0) continue;
    const stack = [{ id: startId, nextIdx: 0 }];
    color.set(startId, 1);
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const neighbors = out.get(top.id) || [];
      if (top.nextIdx >= neighbors.length) {
        color.set(top.id, 2);
        stack.pop();
        continue;
      }
      const next = neighbors[top.nextIdx++];
      const c = color.get(next);
      if (c === 1) continue;
      dagOut.get(top.id).push(next);
      if (c === 0) {
        color.set(next, 1);
        stack.push({ id: next, nextIdx: 0 });
      }
    }
  }

  const rank = new Map(ids.map(id => [id, 0]));
  const queue = roots.length ? [...roots] : (ids.length ? [ids[0]] : []);
  let guard = 0;
  const maxGuard = ids.length * ids.length + 16;
  while (queue.length > 0 && guard < maxGuard) {
    guard++;
    const curr = queue.shift();
    const currR = rank.get(curr) || 0;
    for (const next of dagOut.get(curr) || []) {
      const cand = Math.min(currR + 1, ids.length - 1);
      if (cand > (rank.get(next) || 0)) {
        rank.set(next, cand);
        queue.push(next);
      }
    }
  }
  return { rank, roots };
}

function computeFrameFromNodes(brief, nodes, { originX, originY, padTop, padX, padBottom }) {
  const briefId = brief.id || 'brief_spatial';
  const safeTitle = cleanText(safeReadProp(brief, 'title'), 140) || 'Visual Brief';
  const safeSubtitle = cleanText(safeReadProp(brief, 'subtitle'), 280);
  if (!nodes.length) {
    return {
      frameId: `sb-frame-${briefId}`,
      briefId,
      title: safeTitle,
      subtitle: safeSubtitle,
      x: Math.round(originX),
      y: Math.round(originY),
      width: 440,
      height: 220,
      tone: brief.accent || 'primary',
      padTop,
      padX,
      padBottom,
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + n.width > maxX) maxX = n.x + n.width;
    if (n.y + n.height > maxY) maxY = n.y + n.height;
  }
  return {
    frameId: `sb-frame-${briefId}`,
    briefId,
    title: safeTitle,
    subtitle: safeSubtitle,
    x: Math.round(minX - padX),
    y: Math.round(minY - padTop),
    width: Math.round((maxX - minX) + padX * 2),
    height: Math.round((maxY - minY) + padTop + padBottom),
    tone: brief.accent || 'primary',
    padTop,
    padX,
    padBottom,
  };
}

/**
 * Project any Visual Brief v2.5 payload into a deterministic, collision-free Spatial Canvas plan:
 *   - `frame`: enclosing group frame with generous padding (`padTop: 68, padX: 36, padBottom: 36`)
 *   - `nodes[]`: up to `maxNodes` (default 12) interactive spatial cards with ZERO overlaps
 *   - `edges[]`: solid narrative/flow edges + dashed live Canvas reference edges (`card-ref`)
 *   - `cameraPlan`: Prezi overview + per-node camera targets
 */
export function projectBriefToSpatialPlan(rawBrief, options = {}) {
  const safeOptions = isPlainObject(options) ? options : {};
  let checked = { ok: false, brief: null };
  try {
    checked = validateVisualBrief(rawBrief, { assignId: true }) || { ok: false, brief: null };
  } catch {
    checked = { ok: false, brief: null };
  }
  const fallbackBlocks = safeReadProp(rawBrief, 'blocks');
  const fallbackSteps = safeReadProp(rawBrief, 'steps');
  const brief = checked.ok && isPlainObject(checked.brief)
    ? checked.brief
    : (isPlainObject(rawBrief)
        ? {
            id: cleanText(safeReadProp(rawBrief, 'id'), 96) || 'brief_spatial',
            title: cleanText(safeReadProp(rawBrief, 'title'), 140) || 'Visual Brief',
            subtitle: cleanText(safeReadProp(rawBrief, 'subtitle'), 280),
            accent: cleanText(safeReadProp(rawBrief, 'accent'), 24) || 'primary',
            blocks: Array.isArray(fallbackBlocks) ? fallbackBlocks.filter(isPlainObject) : [],
            steps: Array.isArray(fallbackSteps) ? fallbackSteps.filter(isPlainObject) : [],
          }
        : { id: 'brief_spatial', title: 'Visual Brief', subtitle: '', accent: 'primary', blocks: [], steps: [] });

  const originX = Math.round(finiteNum(safeOptions.originX, SPATIAL_BRIEF_DEFAULTS.originX));
  const originY = Math.round(finiteNum(safeOptions.originY, SPATIAL_BRIEF_DEFAULTS.originY));
  const padTop = Math.round(finiteNum(safeOptions.padTop, SPATIAL_BRIEF_DEFAULTS.padTop));
  const padX = Math.round(finiteNum(safeOptions.padX, SPATIAL_BRIEF_DEFAULTS.padX));
  const padBottom = Math.round(finiteNum(safeOptions.padBottom, SPATIAL_BRIEF_DEFAULTS.padBottom));
  const gapX = Math.round(finiteNum(safeOptions.gapX, SPATIAL_BRIEF_DEFAULTS.gapX));
  const gapY = Math.round(finiteNum(safeOptions.gapY, SPATIAL_BRIEF_DEFAULTS.gapY));
  const maxRowWidth = Math.round(finiteNum(safeOptions.maxRowWidth, SPATIAL_BRIEF_DEFAULTS.maxRowWidth));
  const maxNodes = Math.max(1, Math.min(SPATIAL_BRIEF_DEFAULTS.maxNodes, Math.round(finiteNum(safeOptions.maxNodes, SPATIAL_BRIEF_DEFAULTS.maxNodes))));
  const allowFlowExpansion = safeOptions.expandFlowNodes !== false;

  const openCanvasCards = (Array.isArray(safeOptions.openCanvasCards) ? safeOptions.openCanvasCards : [])
    .map(normalizeOpenCanvasCard)
    .filter(Boolean);

  const briefId = brief.id || 'brief_spatial';
  const blocks = Array.isArray(brief.blocks) ? brief.blocks : [];
  const steps = Array.isArray(brief.steps) ? brief.steps : [];
  const userNotes = Array.isArray(brief.userNotes) ? normalizeBriefUserNotes(brief.userNotes) : [];

  const findMatchedUserNote = (nodeId, blockIndex, blockId, isFlowSubNode, flowIndex = 0) => {
    if (!userNotes.length) return null;
    const byNodeId = userNotes.find(n => n.nodeId && n.nodeId === nodeId);
    if (byNodeId) return byNodeId;
    if (!isFlowSubNode || flowIndex === 0) {
      const byBlockId = blockId
        ? userNotes.find(n => !n.nodeId && n.blockId && n.blockId === blockId)
        : null;
      if (byBlockId) return byBlockId;
      const byIndex = userNotes.find(n => !n.nodeId && Number.isInteger(n.blockIndex) && n.blockIndex === blockIndex
        && (!n.blockId || !blockId || n.blockId === blockId));
      if (byIndex) return byIndex;
    }
    return null;
  };

  // Map blockId -> matching steps for Prezi level/parentRef/zoomHint enrichment
  const stepsByBlockId = new Map();
  for (const step of steps) {
    if (!Array.isArray(step?.blockIds)) continue;
    for (const bId of step.blockIds) {
      if (!stepsByBlockId.has(bId)) stepsByBlockId.set(bId, []);
      stepsByBlockId.get(bId).push(step);
    }
  }

  // Decide which flow blocks can cleanly expand into multi-node spatial sub-cards without exceeding maxNodes.
  const expandedFlowBlockIndices = new Set();
  let projectedCount = Math.min(blocks.length, maxNodes);
  if (allowFlowExpansion && blocks.length <= maxNodes) {
    projectedCount = blocks.length;
    for (let i = 0; i < blocks.length; i++) {
      const blk = blocks[i];
      const validNodes = blk?.type === 'flow' && Array.isArray(blk.nodes)
        ? blk.nodes.filter(isPlainObject)
        : [];
      if (validNodes.length < 2 || validNodes.length > 6) {
        continue;
      }
      const delta = validNodes.length - 1;
      if (projectedCount + delta <= maxNodes) {
        expandedFlowBlockIndices.add(i);
        projectedCount += delta;
      }
    }
  }

  // Build ordered layout units (single block cards or expanded flow groups) capped at maxNodes.
  const units = [];
  const nodes = [];
  let remainingBudget = maxNodes;

  for (let bIdx = 0; bIdx < blocks.length && remainingBudget > 0; bIdx++) {
    const block = blocks[bIdx];
    if (!isPlainObject(block)) continue;
    const blockId = cleanText(block.id, 96) || `block-${bIdx + 1}`;
    const matchingSteps = stepsByBlockId.get(blockId) || [];
    const primaryStep = matchingSteps[0] || null;

    const validFlowNodes = expandedFlowBlockIndices.has(bIdx) && Array.isArray(block.nodes)
      ? block.nodes.filter(isPlainObject)
      : null;
    if (validFlowNodes && validFlowNodes.length >= 2 && validFlowNodes.length <= remainingBudget) {
      const flowNodeEntries = [];
      const flowNodeIdMap = new Map();
      const validFlowEdges = Array.isArray(block.edges) ? block.edges.filter(isPlainObject) : [];
      const { rank, roots } = assignFlowRanks(validFlowNodes, validFlowEdges);
      const sz = getCardSizeForBlock(block, true);

      for (let fIdx = 0; fIdx < validFlowNodes.length; fIdx++) {
        const fn = validFlowNodes[fIdx];
        const fnId = fn.id || `n${fIdx + 1}`;
        const nodeId = `sb-${briefId}-${blockId}-${fnId}`;
        const directRef = isPlainObject(fn.cardRef)
          ? fn.cardRef
          : (typeof fn.spotlightCardId === 'string' && fn.spotlightCardId
              ? { label: fn.label || fn.spotlightCardId, cardId: fn.spotlightCardId, emphasis: 'spotlight' }
              : null);
        const cardRefs = directRef ? [directRef] : [];
        const matchedNote = findMatchedUserNote(nodeId, bIdx, blockId, true, fIdx);
        const nodeObj = {
          nodeId,
          briefId,
          blockIndex: bIdx,
          blockId,
          blockType: 'flow',
          isFlowSubNode: true,
          flowNodeId: fnId,
          flowNodeKind: fn.kind || 'process',
          title: cleanText(fn.label, 120) || `Flow ${fIdx + 1}`,
          summary: cleanText(fn.sublabel || fn.badge || fn.group || '', 180),
          tone: fn.tone || brief.accent || 'primary',
          x: 0,
          y: 0,
          width: sz.width,
          height: sz.height,
          level: fn.level || primaryStep?.level || 'card',
          parentRef: fn.parentRef || block.title || brief.title,
          zoomHint: finiteNum(fn.zoomHint ?? primaryStep?.zoomHint, 1.0),
          block: { ...block, activeFlowNode: fn },
          cardRef: cardRefs[0] || null,
          cardRefs,
          userNote: matchedNote ? matchedNote.text : '',
          userNoteUpdatedAt: matchedNote?.updatedAt || null,
        };
        flowNodeEntries.push({ node: nodeObj, rank: rank.get(fnId) || 0, flowNode: fn });
        flowNodeIdMap.set(fnId, nodeObj);
        nodes.push(nodeObj);
        remainingBudget--;
      }
      units.push({
        kind: 'flow-group',
        blockIndex: bIdx,
        blockId,
        block,
        entries: flowNodeEntries,
        flowNodeIdMap,
        roots,
      });
      continue;
    }

    const sz = getCardSizeForBlock(block, false);
    const cardRefs = collectBlockCardRefs(block, matchingSteps);
    const nodeTitle = cleanText(
      block.type === 'hero'
        ? (block.headline || block.title)
        : (block.title || block.headline || ownLabelLookup(BLOCK_TYPE_LABELS, block.type, '') || block.type),
      140
    ) || `Block ${bIdx + 1}`;

    const nodeId = `sb-${briefId}-${blockId}`;
    const matchedNote = findMatchedUserNote(nodeId, bIdx, blockId, false, 0);
    let effectiveBlock = block;
    if (
      isUserNoteBlockId(blockId)
      && block.type === 'callout'
      && matchedNote
      && typeof matchedNote.text === 'string'
      && matchedNote.text.trim()
      && typeof block.body === 'string'
      && block.body.trim() === '새 메모'
    ) {
      effectiveBlock = { ...block, body: matchedNote.text.trim() };
    }
    const nodeObj = {
      nodeId,
      briefId,
      blockIndex: bIdx,
      blockId,
      blockType: effectiveBlock.type,
      isFlowSubNode: false,
      title: nodeTitle,
      summary: extractBlockSummary(effectiveBlock),
      tone: effectiveBlock.tone || brief.accent || 'primary',
      x: 0,
      y: 0,
      width: sz.width,
      height: sz.height,
      level: primaryStep?.level || (effectiveBlock.type === 'hero' ? 'entity' : 'card'),
      parentRef: primaryStep?.parentRef || brief.title,
      zoomHint: finiteNum(primaryStep?.zoomHint, effectiveBlock.type === 'hero' ? 0.92 : 1.0),
      block: effectiveBlock,
      cardRef: cardRefs[0] || null,
      cardRefs,
      userNote: matchedNote ? matchedNote.text : '',
      userNoteUpdatedAt: matchedNote?.updatedAt || null,
    };
    nodes.push(nodeObj);
    units.push({ kind: 'block', blockIndex: bIdx, blockId, node: nodeObj });
    remainingBudget--;
  }

  // Smart 2D row/band placement with guaranteed zero bounding-box overlap.
  const innerX = originX + padX;
  let cursorY = originY + padTop;

  const placeSimpleRow = rowNodes => {
    if (!rowNodes.length) return;
    let curX = innerX;
    let rowMaxH = 0;
    for (const n of rowNodes) {
      n.x = Math.round(curX);
      n.y = Math.round(cursorY);
      curX += n.width + gapX;
      if (n.height > rowMaxH) rowMaxH = n.height;
    }
    cursorY += rowMaxH + gapY;
  };

  let uIdx = 0;
  // Band 0: Hero + up to 2 compact companion cards (`metrics`, `bar-chart`, `callout`, `spotlight`)
  if (uIdx < units.length && units[uIdx].kind === 'block' && units[uIdx].node.blockType === 'hero') {
    const topRow = [units[uIdx].node];
    let rowW = units[uIdx].node.width;
    uIdx++;
    while (uIdx < units.length && units[uIdx].kind === 'block' && topRow.length < 3) {
      const cand = units[uIdx].node;
      if (!COMPACT_COMPANION_TYPES.includes(cand.blockType)) break;
      if (rowW + gapX + cand.width > maxRowWidth) break;
      topRow.push(cand);
      rowW += gapX + cand.width;
      uIdx++;
    }
    placeSimpleRow(topRow);
  }

  // Subsequent bands: pack flow-groups in topological rank columns, and normal blocks in balanced rows.
  let pendingRow = [];
  let pendingRowW = 0;
  const flushPendingRow = () => {
    if (!pendingRow.length) return;
    placeSimpleRow(pendingRow);
    pendingRow = [];
    pendingRowW = 0;
  };

  while (uIdx < units.length) {
    const unit = units[uIdx];
    uIdx++;

    if (unit.kind === 'flow-group') {
      flushPendingRow();
      const byRank = new Map();
      for (const entry of unit.entries) {
        if (!byRank.has(entry.rank)) byRank.set(entry.rank, []);
        byRank.get(entry.rank).push(entry.node);
      }
      const ranks = [...byRank.keys()].sort((a, b) => a - b);
      // Wrap rank columns cleanly if a pipeline is wide (max 4 columns per visual row band)
      const maxColsPerBand = 4;
      for (let startCol = 0; startCol < ranks.length; startCol += maxColsPerBand) {
        const sliceRanks = ranks.slice(startCol, startCol + maxColsPerBand);
        let colX = innerX;
        let bandMaxBottom = cursorY;
        for (const r of sliceRanks) {
          const colNodes = byRank.get(r);
          let colW = 0;
          let colY = cursorY;
          for (const n of colNodes) {
            n.x = Math.round(colX);
            n.y = Math.round(colY);
            colY += n.height + gapY;
            if (n.width > colW) colW = n.width;
            if (n.y + n.height > bandMaxBottom) bandMaxBottom = n.y + n.height;
          }
          colX += colW + gapX;
        }
        cursorY = bandMaxBottom + gapY;
      }
      continue;
    }

    const node = unit.node;
    const nextW = pendingRow.length === 0 ? node.width : pendingRowW + gapX + node.width;
    if (pendingRow.length >= 3 || (pendingRow.length > 0 && nextW > maxRowWidth)) {
      flushPendingRow();
    }
    pendingRow.push(node);
    pendingRowW = pendingRow.length === 1 ? node.width : pendingRowW + gapX + node.width;
  }
  flushPendingRow();

  const frame = computeFrameFromNodes(brief, nodes, { originX, originY, padTop, padX, padBottom });

  // Build edges: flow edges + sequential narrative edges + live Canvas reference edges
  const edges = [];
  const seenNodeEdgePairs = new Set();
  const nodeById = new Map(nodes.map(n => [n.nodeId, n]));
  let edgeSeq = 0;

  const pushNodeEdge = (fromNode, toNode, { kind, label = '', style = 'solid', tone = 'neutral' }) => {
    if (!fromNode || !toNode || fromNode.nodeId === toNode.nodeId) return;
    const pairKey = `${fromNode.nodeId}->${toNode.nodeId}`;
    if (seenNodeEdgePairs.has(pairKey)) return;
    seenNodeEdgePairs.add(pairKey);
    edgeSeq++;
    const path = computeEdgePathAround(fromNode, toNode, kind, nodes);
    edges.push({
      edgeId: `sb-edge-${briefId}-${edgeSeq}`,
      briefId,
      kind,
      style,
      tone,
      fromNodeId: fromNode.nodeId,
      toNodeId: toNode.nodeId,
      label: cleanText(label, 48),
      d: path.d,
      from: path.from,
      to: path.to,
      midpoint: path.midpoint,
      angleDeg: path.angleDeg,
      orientation: path.orientation,
    });
  };

  // 1. Explicit flow edges inside expanded flow groups
  for (const unit of units) {
    if (unit.kind !== 'flow-group') continue;
    const rawEdges = Array.isArray(unit.block.edges) ? unit.block.edges : [];
    for (const fe of rawEdges) {
      if (!isPlainObject(fe)) continue;
      const src = unit.flowNodeIdMap.get(fe.from);
      const dst = unit.flowNodeIdMap.get(fe.to);
      if (src && dst) {
        pushNodeEdge(src, dst, {
          kind: 'flow',
          label: fe.label || '',
          style: fe.style === 'dashed' ? 'dashed' : 'solid',
          tone: fe.tone || 'neutral',
        });
      }
    }
  }

  // 2. Sequential narrative edges linking consecutive blocks/units in story order
  const unitEntryNode = unit => {
    if (unit.kind === 'block') return unit.node;
    if (unit.roots && unit.roots.length > 0) {
      const rootNode = unit.flowNodeIdMap.get(unit.roots[0]);
      if (rootNode) return rootNode;
    }
    return unit.entries[0]?.node || null;
  };
  const unitExitNode = unit => {
    if (unit.kind === 'block') return unit.node;
    return unit.entries[unit.entries.length - 1]?.node || null;
  };

  for (let i = 0; i < units.length - 1; i++) {
    const src = unitExitNode(units[i]);
    const dst = unitEntryNode(units[i + 1]);
    if (src && dst) {
      pushNodeEdge(src, dst, {
        kind: 'narrative',
        label: '',
        style: 'solid',
        tone: 'neutral',
      });
    }
  }

  // 3. Live Canvas Reference edges (`kind: 'card-ref'`, dashed arrow) to open Canvas cards
  if (openCanvasCards.length > 0) {
    const seenCardPairs = new Set();
    for (const node of nodes) {
      const refs = Array.isArray(node.cardRefs) && node.cardRefs.length
        ? node.cardRefs
        : (node.cardRef ? [node.cardRef] : []);
      for (const ref of refs) {
        const matched = typeof ref?.cardId === 'string' && ref.cardId
          ? openCanvasCards.find(c => c?.id === ref.cardId) || null
          : resolveBriefTargetCard(ref, openCanvasCards);
        if (!matched || !matched.geometry) continue;
        const pairKey = `${node.nodeId}=>${matched.id}`;
        if (seenCardPairs.has(pairKey)) continue;
        seenCardPairs.add(pairKey);
        edgeSeq++;
        const path = computeSpatialEdgePath(node, matched.geometry, 'card-ref');
        edges.push({
          edgeId: `sb-ref-${briefId}-${edgeSeq}`,
          briefId,
          kind: 'card-ref',
          style: 'dashed',
          tone: 'primary',
          fromNodeId: node.nodeId,
          targetCardId: matched.id,
          targetCardTitle: matched.title || matched.id,
          targetCardRect: { ...matched.geometry },
          cardRef: ref,
          label: cleanText(ref.label || matched.title || '', 48),
          d: path.d,
          from: path.from,
          to: path.to,
          midpoint: path.midpoint,
          angleDeg: path.angleDeg,
          orientation: path.orientation,
        });
      }
    }
  }

  // 4. Prezi camera plan: overview framing entire group frame + per-node focus targets
  const overviewLevel = nodes.length >= 4 ? 'board' : 'entity';
  const overviewTarget = {
    id: `cam-overview-${briefId}`,
    level: overviewLevel,
    levelLabel: ownLabelLookup(VISUAL_BRIEF_PREZI_LEVEL_LABELS, overviewLevel, overviewLevel),
    title: frame.title || 'Visual Brief',
    zoomHint: nodes.length >= 6 ? 0.58 : 0.72,
    rect: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
  };
  const nodeTargets = nodes.map(n => ({
    id: `cam-node-${n.nodeId}`,
    nodeId: n.nodeId,
    blockIndex: n.blockIndex,
    blockId: n.blockId,
    level: 'card',
    levelLabel: ownLabelLookup(VISUAL_BRIEF_PREZI_LEVEL_LABELS, 'card', '카드'),
    parentRef: n.parentRef || brief.title,
    title: n.title,
    zoomHint: n.zoomHint ?? 1.0,
    rect: { x: n.x, y: n.y, width: n.width, height: n.height },
  }));

  return {
    briefId,
    brief,
    frame,
    nodes,
    edges,
    nodeById,
    cameraPlan: {
      overview: overviewTarget,
      nodes: nodeTargets,
      stops: [overviewTarget, ...nodeTargets],
    },
  };
}

function createHtmlEl(doc, tag, { className = '', attrs = null, data = null, text = null } = {}, children = []) {
  const el = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(HTML_NS, tag)
    : doc.createElement(tag);
  if (className) el.className = className;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined && v !== false) {
        el.setAttribute(k, v === true ? '' : String(v));
      }
    }
  }
  if (data) {
    for (const [k, v] of Object.entries(data)) {
      if (v !== null && v !== undefined) {
        if (el.dataset) el.dataset[k] = String(v);
        const attrKey = `data-${k.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`)}`;
        el.setAttribute(attrKey, String(v));
      }
    }
  }
  if (text !== null && text !== undefined) el.textContent = String(text);
  for (const child of children) {
    if (child) el.appendChild(child);
  }
  return el;
}

const MAX_EDGE_LABEL_CHARS = 12;

function estimateEdgeLabelWidth(label) {
  const text = String(label || '');
  let px = 12;
  for (const ch of text) {
    if (ch === '…') {
      px += 6;
    } else {
      px += ch.codePointAt(0) > 0x2ff ? 10 : 6;
    }
  }
  return Math.max(38, Math.min(160, px));
}

function resolveEdgeLabelPill(rawLabel, edge = null) {
  const fullLabel = cleanText(rawLabel, 64);
  if (!fullLabel) {
    return { fullLabel: '', displayLabel: '', pillWidth: 0, truncated: false };
  }

  const chars = Array.from(fullLabel);
  let displayLabel = chars.length > MAX_EDGE_LABEL_CHARS
    ? `${chars.slice(0, MAX_EDGE_LABEL_CHARS - 1).join('').trimEnd()}…`
    : fullLabel;

  let maxPillWidth = 160;
  const isHorizontalCorridor = edge
    && edge.kind !== 'card-ref'
    && ((edge.from?.side === 'right' && edge.to?.side === 'left')
      || (edge.from?.side === 'left' && edge.to?.side === 'right'));
  if (isHorizontalCorridor) {
    const corridor = Math.abs(finiteNum(edge.to?.x, 0) - finiteNum(edge.from?.x, 0));
    if (corridor > 0) {
      maxPillWidth = Math.max(38, Math.floor(corridor - 4));
    }
  }

  let pillWidth = estimateEdgeLabelWidth(displayLabel);
  if (pillWidth > maxPillWidth) {
    let fitted = '…';
    for (let len = Math.min(chars.length, MAX_EDGE_LABEL_CHARS) - 1; len >= 1; len--) {
      const candidate = `${chars.slice(0, len).join('').trimEnd()}…`;
      if (estimateEdgeLabelWidth(candidate) <= maxPillWidth) {
        fitted = candidate;
        break;
      }
    }
    displayLabel = fitted;
    pillWidth = Math.min(maxPillWidth, estimateEdgeLabelWidth(displayLabel));
  }

  return {
    fullLabel,
    displayLabel,
    pillWidth,
    truncated: displayLabel !== fullLabel,
  };
}

function getCardRefLabelGroupKey(edge) {
  if (!edge || edge.kind !== 'card-ref') return null;
  if (typeof edge.targetCardId === 'string' && edge.targetCardId.trim()) {
    return `id:${edge.targetCardId.trim()}`;
  }
  const r = normalizeRect(edge.targetCardRect);
  if (r) {
    return `rect:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
  }
  return null;
}

/**
 * Selects which edges should render floating SVG label pills:
 * - Non-`card-ref` labeled edges always render their pill.
 * - External `card-ref` edges pointing to the same `targetCardId` (or identical target anchor)
 *   deduplicate to AT MOST ONE pill on the geometric median/middle edge of the bundle.
 */
export function selectDeduplicatedEdgeLabelIds(edges = []) {
  const visibleIds = new Set();
  const cardRefGroups = new Map();
  const list = Array.isArray(edges) ? edges : [];
  for (let i = 0; i < list.length; i++) {
    const edge = list[i];
    if (!edge || !edge.edgeId) continue;
    const fullLabel = cleanText(edge.label, 64);
    if (!fullLabel) continue;
    const groupKey = getCardRefLabelGroupKey(edge);
    if (!groupKey) {
      visibleIds.add(edge.edgeId);
      continue;
    }
    if (!cardRefGroups.has(groupKey)) cardRefGroups.set(groupKey, []);
    cardRefGroups.get(groupKey).push({ edge, index: i });
  }
  for (const group of cardRefGroups.values()) {
    if (group.length === 1) {
      visibleIds.add(group[0].edge.edgeId);
      continue;
    }
    const ordered = [...group].sort((a, b) => {
      const ay = finiteNum(a.edge.midpoint?.y, finiteNum(a.edge.from?.y, 0));
      const by = finiteNum(b.edge.midpoint?.y, finiteNum(b.edge.from?.y, 0));
      if (ay !== by) return ay - by;
      const ax = finiteNum(a.edge.midpoint?.x, finiteNum(a.edge.from?.x, 0));
      const bx = finiteNum(b.edge.midpoint?.x, finiteNum(b.edge.from?.x, 0));
      if (ax !== bx) return ax - bx;
      return a.index - b.index;
    });
    const medianEntry = ordered[Math.floor((ordered.length - 1) / 2)];
    if (medianEntry?.edge?.edgeId) {
      visibleIds.add(medianEntry.edge.edgeId);
    }
  }
  return visibleIds;
}

function mergeSpatialOptions(prevOptions, nextOptions) {
  const merged = { ...(isPlainObject(prevOptions) ? prevOptions : {}) };
  if (isPlainObject(nextOptions)) {
    for (const [k, v] of Object.entries(nextOptions)) {
      if (k === 'autoEditNodeId') continue;
      if (v !== undefined) merged[k] = v;
    }
  }
  delete merged.autoEditNodeId;
  return merged;
}

function applyEdgeGeometry(edge, geom) {
  if (!edge || !geom) return edge;
  edge.d = geom.d;
  edge.from = geom.from;
  edge.to = geom.to;
  edge.midpoint = geom.midpoint;
  edge.angleDeg = geom.angleDeg;
  edge.orientation = geom.orientation;
  return edge;
}

function createArrowMarker(doc, id, pathClass) {
  const marker = createSvgEl(doc, 'marker', {
    id,
    viewBox: '0 0 10 10',
    refX: '8.5',
    refY: '5',
    markerWidth: '7',
    markerHeight: '7',
    orient: 'auto-start-reverse',
  });
  marker.appendChild(createSvgEl(doc, 'path', {
    d: 'M 0 1.5 L 8.5 5 L 0 8.5 z',
    class: pathClass,
  }));
  return marker;
}

function expandBoundsWithRect(bounds, rect, pad = 40) {
  if (!rect) return;
  if (rect.x - pad < bounds.minX) bounds.minX = rect.x - pad;
  if (rect.y - pad < bounds.minY) bounds.minY = rect.y - pad;
  if (rect.x + rect.width + pad > bounds.maxX) bounds.maxX = rect.x + rect.width + pad;
  if (rect.y + rect.height + pad > bounds.maxY) bounds.maxY = rect.y + rect.height + pad;
}

function updateEdgeLabelPillDom(domRef, midpoint, pill, targetCardId = null) {
  if (!domRef?.labelRect || !domRef?.labelText || !midpoint || !pill) return;
  const pillW = pill.pillWidth || Number(domRef.labelRect.getAttribute('width')) || 44;
  if (targetCardId && domRef.labelGroup) {
    domRef.labelGroup.setAttribute('data-target-card-id', targetCardId);
  }
  domRef.labelRect.setAttribute('width', String(pillW));
  domRef.labelRect.setAttribute('x', String(Math.round(midpoint.x - pillW / 2)));
  domRef.labelRect.setAttribute('y', String(Math.round(midpoint.y - 10)));
  domRef.labelText.setAttribute('x', String(Math.round(midpoint.x)));
  domRef.labelText.setAttribute('y', String(Math.round(midpoint.y + 4)));
  if (pill.displayLabel) domRef.labelText.textContent = pill.displayLabel;
  if (domRef.labelTitle && pill.fullLabel) domRef.labelTitle.textContent = pill.fullLabel;
  if (domRef.labelGroup) {
    if (pill.truncated) domRef.labelGroup.setAttribute('data-truncated', 'true');
    else domRef.labelGroup.removeAttribute?.('data-truncated');
  }
}

function wireNoDragButton(btn, onClick, { preventDefault = false, stopDblClick = false } = {}) {
  if (!btn) return btn;
  const stopProp = ev => ev?.stopPropagation?.();
  btn.addEventListener('pointerdown', stopProp);
  btn.addEventListener('mousedown', stopProp);
  if (stopDblClick) btn.addEventListener('dblclick', stopProp);
  if (typeof onClick === 'function') {
    btn.addEventListener('click', ev => {
      if (preventDefault) ev?.preventDefault?.();
      ev?.stopPropagation?.();
      onClick(ev);
    });
  }
  return btn;
}

function createSvgEl(doc, tag, attrs = {}, text = null) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  }
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

function applyBoxGeometry(el, rect) {
  if (!el || !rect) return;
  if (el.style) {
    el.style.position = 'absolute';
    el.style.left = `${Math.round(rect.x)}px`;
    el.style.top = `${Math.round(rect.y)}px`;
    el.style.width = `${Math.round(rect.width)}px`;
    el.style.height = `${Math.round(rect.height)}px`;
  }
  if (el.dataset) {
    el.dataset.x = String(Math.round(rect.x));
    el.dataset.y = String(Math.round(rect.y));
    el.dataset.width = String(Math.round(rect.width));
    el.dataset.height = String(Math.round(rect.height));
  }
  el.setAttribute('data-x', String(Math.round(rect.x)));
  el.setAttribute('data-y', String(Math.round(rect.y)));
  el.setAttribute('data-width', String(Math.round(rect.width)));
  el.setAttribute('data-height', String(Math.round(rect.height)));
}

function removeDomNode(el) {
  if (!el) return;
  try {
    if (typeof el.remove === 'function') {
      el.remove();
      return;
    }
  } catch {}
  try {
    if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
      el.parentNode.removeChild(el);
    }
  } catch {}
}

function setDataAttr(el, camelKey, attrName, value) {
  if (!el) return;
  const str = String(value);
  if (el.dataset) el.dataset[camelKey] = str;
  el.setAttribute?.(attrName, str);
}

function clearDataAttr(el, camelKey, attrName) {
  if (!el) return;
  if (el.dataset) delete el.dataset[camelKey];
  el.removeAttribute?.(attrName);
}

function isEditableElement(target) {
  let curr = target;
  for (let depth = 0; depth < 6 && curr; depth++) {
    const tag = String(curr.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      return true;
    }
    if (curr.isContentEditable === true) {
      return true;
    }
    const ce = curr.getAttribute?.('contenteditable');
    if (ce !== null && ce !== undefined && String(ce).toLowerCase() !== 'false') {
      return true;
    }
    curr = curr.parentNode || null;
  }
  return false;
}

function orderNodesInVisualReadingOrder(nodes) {
  if (!Array.isArray(nodes) || nodes.length <= 1) {
    return Array.isArray(nodes) ? [...nodes] : [];
  }
  const indexed = nodes.map((node, idx) => ({
    node,
    idx,
    x: finiteNum(node?.x, 0),
    y: finiteNum(node?.y, 0),
  }));
  indexed.sort((a, b) => (a.y - b.y) || (a.x - b.x) || (a.idx - b.idx));
  const ROW_BAND_TOLERANCE = 48;
  const rows = [];
  for (const item of indexed) {
    const lastRow = rows[rows.length - 1];
    if (!lastRow || (item.y - lastRow.anchorY) > ROW_BAND_TOLERANCE) {
      rows.push({ anchorY: item.y, items: [item] });
    } else {
      lastRow.items.push(item);
    }
  }
  const ordered = [];
  for (const row of rows) {
    row.items.sort((a, b) => (a.x - b.x) || (a.y - b.y) || (a.idx - b.idx));
    for (const item of row.items) ordered.push(item.node);
  }
  return ordered;
}

function isDescendantOrSelf(container, target) {
  if (!container || !target) return false;
  if (container === target) return true;
  if (typeof container.contains === 'function') {
    try {
      return Boolean(container.contains(target));
    } catch {}
  }
  let curr = target;
  for (let depth = 0; depth < 32 && curr; depth++) {
    if (curr === container) return true;
    curr = curr.parentNode || null;
  }
  return false;
}

function isInteractiveDragTarget(target) {
  let curr = target;
  for (let depth = 0; depth < 6 && curr; depth++) {
    const tag = String(curr.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'A') {
      return true;
    }
    const role = String(curr.getAttribute?.('role') || '').toLowerCase();
    if (role === 'button' || role === 'checkbox' || role === 'switch') {
      return true;
    }
    if (curr.dataset?.noSpatialDrag === 'true' || curr.getAttribute?.('data-no-spatial-drag') === 'true') {
      return true;
    }
    curr = curr.parentNode || null;
  }
  return false;
}

function renderDefaultSpatialNodeBody(doc, node, { onChecklistToggle, onApprovalDecision, onReceiptStatusChange } = {}) {
  const wrap = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-node-body' });
  const block = node.block || {};

  if (node.isFlowSubNode) {
    if (node.summary) {
      wrap.appendChild(createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary', text: node.summary }));
    }
    const flowKindKey = typeof node.flowNodeKind === 'string' ? node.flowNodeKind.trim().toLowerCase() : '';
    const kindLabel = formatFlowNodeKindLabel(node.flowNodeKind);
    const kindBadge = kindLabel
      ? createHtmlEl(doc, 'span', {
          className: 'egd-brief-spatial-pill',
          data: { flowKind: flowKindKey },
          text: kindLabel,
        })
      : null;
    if (kindBadge) wrap.appendChild(kindBadge);
    return wrap;
  }

  switch (block.type) {
    case 'hero': {
      if (block.eyebrow) {
        wrap.appendChild(createHtmlEl(doc, 'span', { className: 'egd-brief-spatial-eyebrow', text: block.eyebrow }));
      }
      if (block.lead) {
        wrap.appendChild(setInlineMarkdown(createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary' }), block.lead));
      }
      if (Array.isArray(block.badges) && block.badges.length) {
        const row = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-pills' });
        for (const badge of block.badges.slice(0, 4)) {
          row.appendChild(createHtmlEl(doc, 'span', { className: 'egd-brief-spatial-pill', text: badge }));
        }
        wrap.appendChild(row);
      }
      break;
    }
    case 'metrics': {
      const grid = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-metrics' });
      const items = (Array.isArray(block.items) ? block.items : []).filter(isPlainObject);
      for (const item of items.slice(0, 6)) {
        const tileChildren = [
          createHtmlEl(doc, 'span', { className: 'egd-brief-spatial-metric-label', text: item.label ?? '' }),
          createHtmlEl(doc, 'strong', {
            className: 'egd-brief-spatial-metric-value',
            text: `${item.value ?? ''}${item.unit ? ` ${item.unit}` : ''}`,
          }),
        ];
        if (item.delta) {
          tileChildren.push(createHtmlEl(doc, 'span', {
            className: 'egd-brief-spatial-metric-delta',
            text: item.delta,
          }));
        }
        grid.appendChild(createHtmlEl(doc, 'div', {
          className: 'egd-brief-spatial-metric',
          data: { tone: item.tone || 'neutral' },
        }, tileChildren));
      }
      wrap.appendChild(grid);
      break;
    }
    case 'checklist': {
      if (block.variant === 'matrix') {
        const columns = (Array.isArray(block.columns) ? block.columns : []).filter(c => c != null && String(c).trim());
        const rows = (Array.isArray(block.rows) ? block.rows : []).filter(isPlainObject);
        if (rows.length) {
          const tableWrap = createHtmlEl(doc, 'div', {
            className: 'egd-brief-spatial-matrix-wrap',
            attrs: { 'data-no-spatial-drag': 'true' },
          });
          const table = createHtmlEl(doc, 'table', {
            className: 'egd-brief-spatial-matrix',
            data: { testid: 'spatial-brief-matrix' },
          });
          if (columns.length) {
            const thead = createHtmlEl(doc, 'thead');
            const headRow = createHtmlEl(doc, 'tr');
            headRow.appendChild(createHtmlEl(doc, 'th', { attrs: { scope: 'col' }, text: '옵션' }));
            for (const col of columns) {
              headRow.appendChild(createHtmlEl(doc, 'th', { attrs: { scope: 'col' }, text: String(col) }));
            }
            thead.appendChild(headRow);
            table.appendChild(thead);
          }
          const tbody = createHtmlEl(doc, 'tbody');
          for (const row of rows.slice(0, 6)) {
            const tr = createHtmlEl(doc, 'tr', {
              className: 'egd-brief-spatial-matrix-row',
              data: row.recommended ? { recommended: 'true' } : null,
            });
            const labelText = String(row.label ?? row.option ?? '').trim();
            const labelCell = createHtmlEl(doc, 'th', {
              attrs: { scope: 'row' },
              className: 'egd-brief-spatial-matrix-label',
            }, [
              createHtmlEl(doc, 'span', { attrs: { title: labelText }, text: labelText }),
              row.recommended ? createHtmlEl(doc, 'span', { className: 'egd-brief-spatial-matrix-rec', text: '추천' }) : null,
            ]);
            tr.appendChild(labelCell);
            const rowCells = Array.isArray(row.cells) ? row.cells : [];
            const cellCount = columns.length || rowCells.length;
            for (let cIdx = 0; cIdx < cellCount; cIdx++) {
              const rawCell = rowCells[cIdx];
              const cellText = typeof rawCell === 'string'
                ? rawCell
                : String(rawCell?.text ?? rawCell?.label ?? rawCell?.value ?? '-');
              const cellTone = (isPlainObject(rawCell) && typeof rawCell.tone === 'string' && rawCell.tone)
                ? rawCell.tone
                : 'neutral';
              tr.appendChild(createHtmlEl(doc, 'td', {
                className: 'egd-brief-spatial-matrix-cell',
                data: { tone: cellTone },
                text: cellText || '-',
              }));
            }
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
          tableWrap.appendChild(table);
          wrap.appendChild(tableWrap);
        } else {
          wrap.appendChild(createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary', text: node.summary }));
        }
      } else {
        const list = createHtmlEl(doc, 'ul', { className: 'egd-brief-spatial-checklist' });
        const items = (Array.isArray(block.items) ? block.items : []).filter(isPlainObject);
        items.slice(0, 5).forEach((item, idx) => {
          const isDone = item.status === 'done';
          const btn = createHtmlEl(doc, 'button', {
            className: 'egd-brief-spatial-check-btn',
            attrs: {
              type: 'button',
              'aria-pressed': isDone ? 'true' : 'false',
              'data-no-spatial-drag': 'true',
            },
            data: { checkIndex: String(idx), status: item.status || 'todo' },
            text: `${isDone ? '✓' : '○'} ${item.label ?? ''}`,
          });
          btn.addEventListener('click', ev => {
            ev?.stopPropagation?.();
            const nextStatus = item.status === 'done' ? 'todo' : 'done';
            item.status = nextStatus;
            btn.setAttribute('aria-pressed', nextStatus === 'done' ? 'true' : 'false');
            btn.textContent = `${nextStatus === 'done' ? '✓' : '○'} ${item.label ?? ''}`;
            if (typeof onChecklistToggle === 'function') {
              onChecklistToggle({
                briefId: node.briefId,
                blockId: node.blockId,
                itemIndex: idx,
                itemId: item.id || null,
                status: nextStatus,
              });
            }
          });
          list.appendChild(createHtmlEl(doc, 'li', { className: 'egd-brief-spatial-check-item' }, [btn]));
        });
        wrap.appendChild(list);
      }
      break;
    }
    case 'code': {
      const preview = String(block.content || '').split('\n').slice(0, 5).join('\n');
      if (block.filename) {
        wrap.appendChild(createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-code-meta', text: block.filename }));
      }
      wrap.appendChild(createHtmlEl(doc, 'pre', { className: 'egd-brief-spatial-code', text: preview }));
      break;
    }
    case 'compare': {
      const makeCol = (col, fallbackHeading) => {
        const pts = (Array.isArray(col?.points) ? col.points : [])
          .filter(p => typeof p === 'string' && p.trim())
          .slice(0, 4);
        const colChildren = [
          createHtmlEl(doc, 'strong', {
            className: 'egd-brief-spatial-compare-heading',
            text: col?.heading || fallbackHeading,
          }),
        ];
        for (const pt of pts) {
          colChildren.push(createHtmlEl(doc, 'span', {
            className: 'egd-brief-spatial-compare-point',
            text: `• ${pt}`,
          }));
        }
        if (!pts.length && col?.summary) {
          colChildren.push(createHtmlEl(doc, 'span', {
            className: 'egd-brief-spatial-compare-point',
            text: col.summary,
          }));
        }
        return createHtmlEl(doc, 'div', {
          className: 'egd-brief-spatial-compare-col',
          data: { tone: col?.tone || 'neutral' },
        }, colChildren);
      };
      const cols = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-compare' }, [
        makeCol(block.left, 'Before'),
        makeCol(block.right, 'After'),
      ]);
      wrap.appendChild(cols);
      if (block.verdict) {
        wrap.appendChild(createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary', text: block.verdict }));
      }
      break;
    }
    case 'callout': {
      const calloutText = typeof block.body === 'string' && block.body.trim()
        ? block.body
        : node.summary;
      if (calloutText) {
        const textEl = createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary' });
        if (isUserNoteBlockId(block.id)) textEl.textContent = calloutText;
        else setInlineMarkdown(textEl, calloutText);
        wrap.appendChild(textEl);
      }
      break;
    }
    case 'approval-receipt': {
      let currentStatus = block.status || 'pending';
      const statusTextFor = (s) => (s === 'approved' ? '승인됨' : s === 'cancelled' ? '취소됨' : '확인 대기');
      const card = createHtmlEl(doc, 'div', {
        className: 'egd-vbrief-approval-receipt',
        data: { testid: 'brief-approval-receipt', status: currentStatus, actionType: block.actionType || 'external-post' },
      });
      const head = createHtmlEl(doc, 'div', { className: 'egd-vbrief-approval-head' }, [
        createHtmlEl(doc, 'span', { className: 'egd-vbrief-approval-target', text: block.targetLabel || '' }),
        createHtmlEl(doc, 'span', { className: 'egd-vbrief-approval-status', text: statusTextFor(currentStatus) }),
      ]);
      const statusBadge = head.querySelector('.egd-vbrief-approval-status');
      card.appendChild(head);
      const preview = createHtmlEl(doc, 'div', { className: 'egd-vbrief-approval-preview' });
      for (const line of (Array.isArray(block.previewLines) ? block.previewLines : []).slice(0, 4)) {
        preview.appendChild(createHtmlEl(doc, 'p', { className: 'egd-vbrief-approval-line', text: line }));
      }
      card.appendChild(preview);
      const cancelledCopyForAction = (actionType) => {
        const key = String(actionType || '').trim().toLowerCase();
        if (key === 'send-email' || key === 'email' || key === 'mail') {
          return '발송을 취소했습니다. 메일은 전송되지 않았습니다.';
        }
        if (key === 'send-message' || key === 'dm' || key === 'chat') {
          return '전송을 취소했습니다. 메시지는 보내지 않았습니다.';
        }
        if (key === 'delete' || key === 'remove' || key === 'purge') {
          return '삭제를 취소했습니다. 기존 내용은 그대로 유지됩니다.';
        }
        if (key === 'external-post' || key === 'publish' || key === 'post') {
          return '게시를 취소했습니다. 외부로 전송되지 않았습니다.';
        }
        return '취소되었습니다. 요청한 작업은 실행되지 않았습니다.';
      };
      const consequenceTextFor = (s) => (
        s === 'approved'
          ? '승인되었습니다.'
          : s === 'cancelled'
            ? cancelledCopyForAction(block.actionType)
            : (block.consequence || '')
      );
      const consequenceEl = createHtmlEl(doc, 'p', {
        className: 'egd-vbrief-approval-consequence',
        data: { testid: 'brief-approval-consequence' },
        text: consequenceTextFor(currentStatus),
      });
      if (!consequenceEl.textContent) consequenceEl.hidden = true;
      card.appendChild(consequenceEl);
      const approveBtn = createHtmlEl(doc, 'button', {
        className: 'egd-vbrief-approval-btn egd-vbrief-approval-btn-approve',
        attrs: { type: 'button', ...(currentStatus !== 'pending' ? { disabled: 'true' } : {}) },
        data: { testid: 'brief-approval-approve', requestId: block.requestId || '' },
        text: block.approveLabel || '승인',
      });
      const cancelBtn = createHtmlEl(doc, 'button', {
        className: 'egd-vbrief-approval-btn egd-vbrief-approval-btn-cancel',
        attrs: { type: 'button', ...(currentStatus !== 'pending' ? { disabled: 'true' } : {}) },
        data: { testid: 'brief-approval-cancel', requestId: block.requestId || '' },
        text: block.cancelLabel || '취소',
      });
      const actionsRow = createHtmlEl(doc, 'div', { className: 'egd-vbrief-approval-actions' }, [approveBtn, cancelBtn]);
      if (currentStatus !== 'pending') actionsRow.hidden = true;
      const settle = (nextStatus, ev) => {
        ev?.stopPropagation?.();
        if (currentStatus !== 'pending') return;
        const prevStatus = currentStatus;
        currentStatus = nextStatus;
        card.dataset.status = nextStatus;
        if (statusBadge) statusBadge.textContent = statusTextFor(nextStatus);
        consequenceEl.textContent = consequenceTextFor(nextStatus);
        consequenceEl.hidden = false;
        approveBtn.disabled = true;
        cancelBtn.disabled = true;
        actionsRow.hidden = true;
        if (block) block.status = nextStatus;
        onReceiptStatusChange?.(nextStatus);
        const revertDom = () => {
          currentStatus = prevStatus;
          card.dataset.status = prevStatus;
          if (block) block.status = prevStatus;
          if (statusBadge) statusBadge.textContent = statusTextFor(prevStatus);
          consequenceEl.textContent = consequenceTextFor(prevStatus);
          consequenceEl.hidden = !consequenceEl.textContent;
          approveBtn.disabled = false;
          cancelBtn.disabled = false;
          actionsRow.hidden = false;
          onReceiptStatusChange?.(prevStatus);
        };
        if (typeof onApprovalDecision === 'function') {
          try {
            const ret = onApprovalDecision({
              briefId: node.briefId,
              blockId: node.blockId || block.id,
              requestId: block.requestId || block.id,
              decision: nextStatus,
              actionType: block.actionType || 'external-post',
            });
            if (ret && typeof ret.then === 'function') {
              ret.then((ok) => { if (ok === false) revertDom(); }).catch(() => revertDom());
            } else if (ret === false) {
              revertDom();
            }
          } catch {
            revertDom();
          }
        }
      };
      approveBtn.addEventListener('click', (ev) => settle('approved', ev));
      cancelBtn.addEventListener('click', (ev) => settle('cancelled', ev));
      card.appendChild(actionsRow);
      wrap.appendChild(card);
      break;
    }
    default: {
      if (node.summary) {
        wrap.appendChild(createHtmlEl(doc, 'p', { className: 'egd-brief-spatial-node-summary', text: node.summary }));
      }
      break;
    }
  }
  return wrap;
}

/**
 * Interactive Spatial Brief Canvas controller (Mode B: Group Frame + Spatial Node Cards + Live SVG Arrows).
 * Zero innerHTML, XUL chrome & Node DOM safe, real-time drag edge recalculation, progressive update().
 */
export function createSpatialBriefController({
  doc: docArg = null,
  document: documentArg = null,
  worldLayer,
  edgeLayer = null,
  tourHudHost = null,
  onNodeClick = null,
  onNodeFocus = null,
  onFrameOverview = null,
  onLayoutReset = null,
  onCollapseToShell = null,
  onContinueInChat = null,
  onSpotlightLiveCard = null,
  onChecklistToggle = null,
  onApprovalDecision = null,
  onNodeNoteSave = null,
  onAddUserNote = null,
  onRemoveUserNoteCard = null,
  listOpenCanvasCards = null,
  clientToWorld = null,
  findChatDropTarget = null,
  renderBlockNode = null,
} = {}) {
  const doc = docArg || documentArg;
  if (!doc || typeof doc.createElementNS !== 'function') {
    throw new TypeError('createSpatialBriefController requires a DOM document with createElementNS');
  }
  if (!worldLayer || typeof worldLayer.appendChild !== 'function') {
    throw new TypeError('createSpatialBriefController requires a worldLayer DOM container');
  }
  const resolvedEdgeLayer = edgeLayer || worldLayer;

  // Map<briefId, { plan, frameEl, headerEl, resetBtn, tourBtn, nodeEls, noteOpeners, portEls, activeEditor, rubberBandBounds, svgEl, labelLayer, edgeEls, projectedPositions, draggedPositions, nodeZIndices, topNodeZ, initialOrigin, frameOffset, attachedCardRefs, tour, activeNodeIds, options, cleanupFns }>
  const SPATIAL_NODE_BASE_Z = 3;
  const entries = new Map();
  const mountedTourHuds = new Map();
  const persistedAttachedCardRefsByBrief = new Map();
  const pendingAutoEditNodeIds = new Set();
  const autoEditedNodeIds = new Set();
  let activeBriefId = null;
  let activeTourBriefId = null;
  let adhocEdgeSeq = 0;

  function elevateSpatialNode(entry, nodeId, nodeEl = null) {
    if (!entry || !nodeId) return SPATIAL_NODE_BASE_Z;
    const baseZ = typeof entry.topNodeZ === 'number' && Number.isFinite(entry.topNodeZ)
      ? Math.max(SPATIAL_NODE_BASE_Z, entry.topNodeZ)
      : SPATIAL_NODE_BASE_Z;
    const nextZ = baseZ + 1;
    entry.topNodeZ = nextZ;
    entry.nodeZIndices?.set?.(nodeId, nextZ);
    const targetEl = nodeEl || entry.nodeEls?.get?.(nodeId) || null;
    if (targetEl?.style) targetEl.style.zIndex = String(nextZ);
    return nextZ;
  }

  function cloneAttachedCardRefsMap(source) {
    const copy = new Map();
    if (!source || typeof source.entries !== 'function') return copy;
    for (const [k, rec] of source.entries()) {
      copy.set(k, {
        ...rec,
        targetCardRect: rec.targetCardRect ? { ...rec.targetCardRect } : null,
        cardRef: rec.cardRef ? { ...rec.cardRef } : null,
      });
    }
    return copy;
  }

  function syncPersistedAttachedCardRefs(briefId, attachedMap) {
    if (!briefId) return;
    if (attachedMap && attachedMap.size > 0) {
      if (persistedAttachedCardRefsByBrief.has(briefId)) {
        persistedAttachedCardRefsByBrief.delete(briefId);
      }
      persistedAttachedCardRefsByBrief.set(briefId, cloneAttachedCardRefsMap(attachedMap));
      while (persistedAttachedCardRefsByBrief.size > SPATIAL_MAX_PERSISTED_BRIEFS) {
        const oldestKey = persistedAttachedCardRefsByBrief.keys().next().value;
        if (oldestKey === undefined) break;
        persistedAttachedCardRefsByBrief.delete(oldestKey);
      }
    } else {
      persistedAttachedCardRefsByBrief.delete(briefId);
    }
  }

  function resolveTourHudHost(entry) {
    if (tourHudHost && typeof tourHudHost.appendChild === 'function') {
      return tourHudHost;
    }
    const surfaceHost = typeof doc.getElementById === 'function' ? doc.getElementById('egd-surface') : null;
    if (surfaceHost && typeof surfaceHost.appendChild === 'function') {
      return surfaceHost;
    }
    return entry?.frameEl || null;
  }

  function removeMountedTourHud(briefId) {
    if (!briefId) return;
    const trackedHud = mountedTourHuds.get(briefId);
    if (trackedHud) {
      removeDomNode(trackedHud);
      mountedTourHuds.delete(briefId);
    }
  }

  function computeSvgBounds(entry) {
    const f = entry.plan.frame;
    const bounds = {
      minX: f.x - 40,
      minY: f.y - 40,
      maxX: f.x + f.width + 40,
      maxY: f.y + f.height + 40,
    };
    for (const e of entry.plan.edges) {
      expandBoundsWithRect(bounds, e.targetCardRect, 40);
    }
    expandBoundsWithRect(bounds, entry.rubberBandBounds, 40);
    return {
      x: Math.round(bounds.minX),
      y: Math.round(bounds.minY),
      width: Math.max(200, Math.round(bounds.maxX - bounds.minX)),
      height: Math.max(200, Math.round(bounds.maxY - bounds.minY)),
    };
  }

  function syncSvgCanvasBox(entry) {
    if (!entry?.svgEl) return;
    const box = computeSvgBounds(entry);
    entry.svgEl.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    entry.svgEl.setAttribute('width', String(box.width));
    entry.svgEl.setAttribute('height', String(box.height));
    if (entry.svgEl.style) {
      entry.svgEl.style.position = 'absolute';
      entry.svgEl.style.left = `${box.x}px`;
      entry.svgEl.style.top = `${box.y}px`;
      entry.svgEl.style.width = `${box.width}px`;
      entry.svgEl.style.height = `${box.height}px`;
      entry.svgEl.style.pointerEvents = 'none';
      entry.svgEl.style.overflow = 'visible';
    }
  }

  function edgeGeometryNow(plan, edge, held = null) {
    const srcNode = plan.nodeById.get(edge.fromNodeId);
    if (!srcNode) return null;
    if (edge.kind === 'card-ref') return edge.targetCardRect ? computeSpatialEdgePath(srcNode, edge.targetCardRect, edge.kind) : null;
    const dstNode = plan.nodeById.get(edge.toNodeId);
    return dstNode ? computeEdgePathAround(srcNode, dstNode, edge.kind, plan.nodes, held) : null;
  }

  // As the lines of the desk do: a line that takes another way is seen going there.
  function swingEdge(domRef, d, midpoint, nextMidpoint) {
    const win = doc.defaultView;
    try {
      if (doc.documentElement?.getAttribute?.('data-egd-motion') === 'reduce' || win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
      let from = { x: midpoint.x, y: midpoint.y };
      if (domRef.swings?.some(motion => motion?.playState === 'running')) {
        d = /^path\("(.+)"\)$/.exec(win.getComputedStyle(domRef.pathEl).d)?.[1] || d;
        const shift = domRef.labelGroup && /^matrix\((.+)\)$/.exec(win.getComputedStyle(domRef.labelGroup).transform)?.[1].split(',').map(Number);
        if (shift) from = { x: from.x + shift[4], y: from.y + shift[5] };
      }
      for (const motion of domRef.swings || []) motion?.cancel?.();
      const timing = { duration: 190, easing: 'cubic-bezier(.2, .8, .2, 1)' };
      domRef.swings = [
        domRef.pathEl.animate?.([{ d: `path("${d}")`, offset: 0 }], timing),
        domRef.labelGroup?.animate?.([{ transform: `translate(${from.x - nextMidpoint.x}px, ${from.y - nextMidpoint.y}px)`, offset: 0 }], timing),
      ];
    } catch { /* the line is already where it goes */ }
  }

  function updateEdgeGeometryInDom(entry, edge, geom = edgeGeometryNow(entry.plan, edge)) {
    if (!geom) return;
    const was = { d: edge.d, midpoint: edge.midpoint, sides: `${edge.from?.side} ${edge.to?.side}` };
    applyEdgeGeometry(edge, geom);

    const domRef = entry.edgeEls.get(edge.edgeId);
    if (!domRef) return;
    const heldRoute = entry.heldRoutes?.get(edge.edgeId);
    if (heldRoute && (heldRoute !== geom.route || was.sides !== `${geom.from.side} ${geom.to.side}`)) swingEdge(domRef, was.d, was.midpoint, geom.midpoint);
    domRef.pathEl.setAttribute('d', geom.d);
    domRef.g.setAttribute('data-angle-deg', String(geom.angleDeg));
    const edgeTitleText = cleanText(edge.label || edge.targetCardTitle || '', 64);
    if (edgeTitleText) {
      if (!domRef.edgeTitleEl) {
        domRef.edgeTitleEl = createSvgEl(doc, 'title', {}, edgeTitleText);
        domRef.g.appendChild(domRef.edgeTitleEl);
      } else {
        domRef.edgeTitleEl.textContent = edgeTitleText;
      }
    }
    if (domRef.labelRect && domRef.labelText) {
      const pill = resolveEdgeLabelPill(edge.label, edge);
      updateEdgeLabelPillDom(domRef, geom.midpoint, pill);
    }
  }

  function unmountEdgeLabelPill(domRef) {
    if (!domRef?.labelGroup) return;
    removeDomNode(domRef.labelGroup);
    domRef.labelGroup = null;
    domRef.labelRect = null;
    domRef.labelText = null;
    domRef.labelTitle = null;
  }

  function ensureEdgeLabelPill(entry, edge, domRef) {
    if (!entry?.svgEl || !edge || !domRef || !edge.label) return;
    const svg = entry.svgEl;
    if (!entry.labelLayer) {
      entry.labelLayer = createSvgEl(doc, 'g', {
        class: 'egd-brief-spatial-edge-labels',
        'data-testid': 'spatial-brief-edge-labels',
      });
    }
    if (entry.labelLayer.parentNode !== svg) {
      svg.appendChild(entry.labelLayer);
    }
    const pill = resolveEdgeLabelPill(edge.label, edge);
    if (!pill.displayLabel) {
      unmountEdgeLabelPill(domRef);
      return;
    }
    if (!domRef.labelGroup) {
      const labelGroup = createSvgEl(doc, 'g', {
        class: `egd-brief-spatial-edge-label egd-brief-spatial-edge-label-${edge.kind}`,
        'data-edge-id': edge.edgeId,
        'data-edge-kind': edge.kind,
        ...(edge.targetCardId ? { 'data-target-card-id': edge.targetCardId } : {}),
        ...(pill.truncated ? { 'data-truncated': 'true' } : {}),
      });
      const labelRect = createSvgEl(doc, 'rect', {
        x: String(Math.round(edge.midpoint.x - pill.pillWidth / 2)),
        y: String(Math.round(edge.midpoint.y - 10)),
        width: String(pill.pillWidth),
        height: '20',
        rx: '6',
        ry: '6',
        class: 'egd-brief-spatial-edge-label-bg',
      });
      const labelText = createSvgEl(doc, 'text', {
        x: String(Math.round(edge.midpoint.x)),
        y: String(Math.round(edge.midpoint.y + 4)),
        'text-anchor': 'middle',
        class: 'egd-brief-spatial-edge-label-text',
      }, pill.displayLabel);
      const labelTitle = createSvgEl(doc, 'title', {}, pill.fullLabel);
      labelGroup.appendChild(labelRect);
      labelGroup.appendChild(labelText);
      labelGroup.appendChild(labelTitle);
      entry.labelLayer.appendChild(labelGroup);
      domRef.labelGroup = labelGroup;
      domRef.labelRect = labelRect;
      domRef.labelText = labelText;
      domRef.labelTitle = labelTitle;
      return;
    }
    updateEdgeLabelPillDom(domRef, edge.midpoint, pill, edge.targetCardId);
  }

  function syncEdgeLabelPills(entry) {
    if (!entry?.plan?.edges || !entry.edgeEls) return;
    const visibleIds = selectDeduplicatedEdgeLabelIds(entry.plan.edges);
    for (const edge of entry.plan.edges) {
      const domRef = entry.edgeEls.get(edge.edgeId);
      if (!domRef) continue;
      if (edge.label && visibleIds.has(edge.edgeId)) {
        ensureEdgeLabelPill(entry, edge, domRef);
      } else {
        unmountEdgeLabelPill(domRef);
      }
    }
  }

  function syncCameraPlanRects(entry) {
    const cam = entry?.plan?.cameraPlan;
    if (!cam) return;
    if (cam.overview && entry.plan.frame) {
      cam.overview.rect = {
        x: entry.plan.frame.x,
        y: entry.plan.frame.y,
        width: entry.plan.frame.width,
        height: entry.plan.frame.height,
      };
    }
    if (Array.isArray(cam.nodes)) {
      for (const camNode of cam.nodes) {
        const liveNode = entry.plan.nodeById.get(camNode.nodeId);
        if (liveNode) {
          camNode.rect = {
            x: liveNode.x,
            y: liveNode.y,
            width: liveNode.width,
            height: liveNode.height,
          };
        }
      }
    }
  }

  function refreshFrameAndEdges(entry, movedNodeId = null, { settle = false } = {}) {
    const f = computeFrameFromNodes(entry.plan.brief, entry.plan.nodes, {
      originX: finiteNum(entry.options?.originX, entry.plan.frame.x),
      originY: finiteNum(entry.options?.originY, entry.plan.frame.y),
      padTop: entry.plan.frame.padTop ?? SPATIAL_BRIEF_DEFAULTS.padTop,
      padX: entry.plan.frame.padX ?? SPATIAL_BRIEF_DEFAULTS.padX,
      padBottom: entry.plan.frame.padBottom ?? SPATIAL_BRIEF_DEFAULTS.padBottom,
    });
    entry.plan.frame = f;
    applyBoxGeometry(entry.frameEl, f);

    for (const edge of entry.plan.edges) {
      // A block moved onto the line between two others, or off it, changes that line as well.
      const own = !movedNodeId || edge.fromNodeId === movedNodeId || edge.toNodeId === movedNodeId;
      if (!own && edge.kind === 'card-ref') continue;
      const geom = edgeGeometryNow(entry.plan, edge, settle ? null : entry.heldRoutes?.get(edge.edgeId));
      if (!own && geom?.d === edge.d) continue;
      updateEdgeGeometryInDom(entry, edge, geom);
      if (geom?.route) entry.heldRoutes?.set(edge.edgeId, geom.route);
    }
    syncEdgeLabelPills(entry);
    syncCameraPlanRects(entry);
    syncSvgCanvasBox(entry);
  }

  function mountSingleEdgeInSvg(entry, edge, { deferLabelSync = false } = {}) {
    if (!entry?.svgEl || !edge) return null;
    const briefId = entry.plan.briefId;
    const solidMarkerId = `sb-arrow-solid-${briefId}`;
    const refMarkerId = `sb-arrow-ref-${briefId}`;
    const isCardRef = edge.kind === 'card-ref';

    const g = createSvgEl(doc, 'g', {
      class: `egd-brief-spatial-edge egd-brief-spatial-edge-${edge.kind}`,
      'data-edge-id': edge.edgeId,
      'data-edge-kind': edge.kind,
      'data-from-node-id': edge.fromNodeId,
      ...(edge.toNodeId ? { 'data-to-node-id': edge.toNodeId } : {}),
      ...(edge.targetCardId ? { 'data-target-card-id': edge.targetCardId } : {}),
      'data-tone': edge.tone || 'neutral',
      'data-angle-deg': String(edge.angleDeg ?? 0),
    });

    const pathEl = createSvgEl(doc, 'path', {
      class: 'egd-brief-spatial-edge-path',
      d: edge.d,
      fill: 'none',
      'marker-end': `url(#${isCardRef ? refMarkerId : solidMarkerId})`,
      ...(isCardRef || edge.style === 'dashed' ? { 'stroke-dasharray': '6 5' } : {}),
    });
    g.appendChild(pathEl);

    const edgeTitleText = cleanText(edge.label || edge.targetCardTitle || '', 64);
    const edgeTitleEl = edgeTitleText ? createSvgEl(doc, 'title', {}, edgeTitleText) : null;
    if (edgeTitleEl) g.appendChild(edgeTitleEl);

    const svg = entry.svgEl;
    const existingLabelLayer = entry.labelLayer;
    if (existingLabelLayer && existingLabelLayer.parentNode === svg) {
      if (typeof svg.insertBefore === 'function') {
        svg.insertBefore(g, existingLabelLayer);
      } else {
        svg.appendChild(g);
        svg.removeChild(existingLabelLayer);
        svg.appendChild(existingLabelLayer);
      }
    } else {
      svg.appendChild(g);
    }

    const domRef = {
      g,
      pathEl,
      edgeTitleEl,
      labelGroup: null,
      labelRect: null,
      labelText: null,
      labelTitle: null,
    };
    entry.edgeEls.set(edge.edgeId, domRef);
    if (!deferLabelSync) {
      syncEdgeLabelPills(entry);
    }
    return domRef;
  }

  function buildEdgeSvg(entry) {
    const briefId = entry.plan.briefId;
    const solidMarkerId = `sb-arrow-solid-${briefId}`;
    const refMarkerId = `sb-arrow-ref-${briefId}`;

    const svg = createSvgEl(doc, 'svg', {
      class: 'egd-brief-spatial-edges',
      'data-brief-id': briefId,
      'data-testid': 'spatial-brief-edges',
      'aria-hidden': 'true',
    });

    const defs = createSvgEl(doc, 'defs');
    defs.appendChild(createArrowMarker(doc, solidMarkerId, 'egd-brief-spatial-arrowhead'));
    defs.appendChild(createArrowMarker(doc, refMarkerId, 'egd-brief-spatial-arrowhead-ref'));
    svg.appendChild(defs);

    const edgeEls = new Map();
    const labelLayer = createSvgEl(doc, 'g', {
      class: 'egd-brief-spatial-edge-labels',
      'data-testid': 'spatial-brief-edge-labels',
    });
    entry.svgEl = svg;
    entry.edgeEls = edgeEls;
    entry.labelLayer = labelLayer;
    for (const edge of entry.plan.edges) {
      mountSingleEdgeInSvg(entry, edge, { deferLabelSync: true });
    }
    syncEdgeLabelPills(entry);
    syncSvgCanvasBox(entry);
    return svg;
  }

  function syncResetButtonVisibility(entry) {
    if (!entry?.resetBtn) return;
    const hasFrameOffset = Boolean(entry.frameOffset && (entry.frameOffset.dx !== 0 || entry.frameOffset.dy !== 0));
    const hasManualOffsets = entry.draggedPositions.size > 0 || hasFrameOffset;
    entry.resetBtn.hidden = !hasManualOffsets;
    if (hasManualOffsets) {
      entry.resetBtn.removeAttribute?.('hidden');
    } else {
      entry.resetBtn.setAttribute?.('hidden', '');
    }
  }

  function translateFrameEntry(entry, dx, dy) {
    const intDx = Math.round(finiteNum(dx, 0));
    const intDy = Math.round(finiteNum(dy, 0));
    if (!entry || (intDx === 0 && intDy === 0)) return false;

    for (const node of entry.plan.nodes) {
      node.x = Math.round(node.x + intDx);
      node.y = Math.round(node.y + intDy);
      const nodeEl = entry.nodeEls.get(node.nodeId);
      if (nodeEl) applyBoxGeometry(nodeEl, node);
    }

    for (const [nodeId, pos] of entry.draggedPositions.entries()) {
      entry.draggedPositions.set(nodeId, {
        x: Math.round(pos.x + intDx),
        y: Math.round(pos.y + intDy),
      });
    }

    entry.frameOffset.dx += intDx;
    entry.frameOffset.dy += intDy;
    entry.options.originX = Math.round(entry.initialOrigin.x + entry.frameOffset.dx);
    entry.options.originY = Math.round(entry.initialOrigin.y + entry.frameOffset.dy);

    refreshFrameAndEdges(entry, null);
    syncResetButtonVisibility(entry);
    return true;
  }

  function syncNodePortState(entry, nodeId) {
    if (!entry || !nodeId) return;
    const rawPorts = entry.portEls?.get(nodeId);
    const ports = Array.isArray(rawPorts) ? rawPorts : (rawPorts ? [rawPorts] : []);
    let linkedCount = 0;
    for (const edge of entry.plan.edges) {
      if (edge.kind === 'card-ref' && edge.fromNodeId === nodeId && edge.targetCardId) {
        linkedCount += 1;
      }
    }
    const hasLinks = linkedCount > 0;
    const titleText = hasLinks
      ? `드래그하여 열린 캔버스 카드와 연결 (${linkedCount}개 연결됨)`
      : '드래그하여 열린 캔버스 카드와 연결';
    for (const portEl of ports) {
      if (!portEl) continue;
      setDataAttr(portEl, 'hasLinks', 'data-has-links', hasLinks ? 'true' : 'false');
      setDataAttr(portEl, 'linkedCount', 'data-linked-count', String(linkedCount));
      portEl.setAttribute('title', titleText);
    }
    const nodeEl = entry.nodeEls?.get(nodeId);
    if (nodeEl) {
      setDataAttr(nodeEl, 'hasLinks', 'data-has-links', hasLinks ? 'true' : 'false');
      setDataAttr(nodeEl, 'linkedCount', 'data-linked-count', String(linkedCount));
    }
  }

  function createNodeRefButton(node) {
    if (!node?.cardRef) return null;
    const refBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-node-ref-btn',
      attrs: {
        type: 'button',
        'data-no-spatial-drag': 'true',
        title: `연결 카드로 이동: ${node.cardRef.label || node.cardRef.cardId || ''}`,
      },
      data: { testid: 'spatial-node-card-ref', noSpatialDrag: 'true' },
      text: `↗ ${node.cardRef.label || '카드'}`,
    });
    refBtn.addEventListener('click', ev => {
      ev?.stopPropagation?.();
      if (typeof onSpotlightLiveCard === 'function' && node.cardRef) {
        onSpotlightLiveCard(node.cardRef, node);
      }
    });
    return refBtn;
  }

  function syncNodeCardRefBtn(entry, node) {
    if (!entry || !node) return;
    const nodeEl = entry.nodeEls?.get(node.nodeId);
    if (!nodeEl || typeof nodeEl.querySelector !== 'function') return;
    const head = nodeEl.querySelector('.egd-brief-spatial-node-header');
    if (!head) return;
    const existing = typeof head.querySelector === 'function'
      ? head.querySelector('.egd-brief-spatial-node-ref-btn')
      : null;
    if (!node.cardRef) {
      if (existing) removeDomNode(existing);
      return;
    }
    const label = node.cardRef.label || '카드';
    const title = `연결 카드로 이동: ${node.cardRef.label || node.cardRef.cardId || ''}`;
    if (existing) {
      existing.textContent = `↗ ${label}`;
      existing.setAttribute?.('title', title);
      return;
    }
    const refBtn = createNodeRefButton(node);
    if (!refBtn) return;
    const removeNoteBtn = typeof head.querySelector === 'function'
      ? head.querySelector('.egd-brief-spatial-remove-note-btn')
      : null;
    if (removeNoteBtn && typeof head.insertBefore === 'function') {
      head.insertBefore(refBtn, removeNoteBtn);
    } else if (typeof head.appendChild === 'function') {
      head.appendChild(refBtn);
    }
  }

  function getLinkableOpenCards(entry) {
    let rawList = null;
    if (typeof listOpenCanvasCards === 'function') {
      try {
        rawList = listOpenCanvasCards();
      } catch {
        rawList = null;
      }
    }
    if (!Array.isArray(rawList)) {
      rawList = Array.isArray(entry?.options?.openCanvasCards) ? entry.options.openCanvasCards : [];
    }
    const briefId = entry?.plan?.briefId || '';
    const frameId = entry?.plan?.frame?.frameId || '';
    const selfPrefix = briefId ? `sb-${briefId}-` : '';
    const seen = new Set();
    const out = [];
    for (const raw of rawList) {
      const card = normalizeOpenCanvasCard(raw);
      if (!card || !card.geometry || seen.has(card.id)) continue;
      if (
        card.id === 'egd-visual-brief-card'
        || (briefId && card.id === briefId)
        || (frameId && card.id === frameId)
        || (selfPrefix && card.id.startsWith(selfPrefix))
        || card.type === 'brief'
        || card.cardType === 'brief'
        || card.kind === 'brief-node'
      ) {
        continue;
      }
      seen.add(card.id);
      out.push(card);
    }
    return out;
  }

  function resolveClientToWorld(entry, clientX, clientY, scale = 1) {
    const safeScale = Math.max(0.1, finiteNum(scale, 1));
    const converter = typeof entry?.options?.clientToWorld === 'function'
      ? entry.options.clientToWorld
      : (typeof clientToWorld === 'function' ? clientToWorld : null);
    if (converter) {
      try {
        const pt = converter(clientX, clientY);
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          return { x: pt.x, y: pt.y };
        }
      } catch {}
    }
    if (typeof worldLayer?.getBoundingClientRect === 'function') {
      try {
        const rect = worldLayer.getBoundingClientRect();
        if (
          rect
          && Number.isFinite(rect.left)
          && Number.isFinite(rect.top)
          && (rect.width > 0 || rect.height > 0 || rect.left !== 0 || rect.top !== 0)
        ) {
          return {
            x: (clientX - rect.left) / safeScale,
            y: (clientY - rect.top) / safeScale,
          };
        }
      } catch {}
    }
    return {
      x: clientX / safeScale,
      y: clientY / safeScale,
    };
  }

  function getElementClientRect(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    try {
      const r = el.getBoundingClientRect();
      if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) return null;
      const width = Number.isFinite(r.width) ? r.width : (Number.isFinite(r.right) ? r.right - r.left : 0);
      const height = Number.isFinite(r.height) ? r.height : (Number.isFinite(r.bottom) ? r.bottom - r.top : 0);
      if (width <= 0 || height <= 0) return null;
      const right = Number.isFinite(r.right) ? r.right : r.left + width;
      const bottom = Number.isFinite(r.bottom) ? r.bottom : r.top + height;
      return { left: r.left, top: r.top, right, bottom, width, height };
    } catch {
      return null;
    }
  }

  function getElementFallbackRect(el) {
    if (!el) return null;
    const x = finiteNum(Number.parseFloat(el.style?.left ?? el.dataset?.x ?? el.getAttribute?.('data-x')), NaN);
    const y = finiteNum(Number.parseFloat(el.style?.top ?? el.dataset?.y ?? el.getAttribute?.('data-y')), NaN);
    const width = finiteNum(Number.parseFloat(el.style?.width ?? el.dataset?.width ?? el.getAttribute?.('data-width')), NaN);
    const height = finiteNum(Number.parseFloat(el.style?.height ?? el.dataset?.height ?? el.getAttribute?.('data-height')), NaN);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (width <= 0 || height <= 0) return null;
    return { x, y, width, height };
  }

  function pointInClientRect(clientX, clientY, rect) {
    return Boolean(
      rect
      && rect.width > 0
      && rect.height > 0
      && clientX >= rect.left
      && clientX <= rect.right
      && clientY >= rect.top
      && clientY <= rect.bottom
    );
  }

  function pointInWorldRect(pt, rect) {
    return Boolean(
      pt
      && rect
      && rect.width > 0
      && rect.height > 0
      && pt.x >= rect.x
      && pt.x <= rect.x + rect.width
      && pt.y >= rect.y
      && pt.y <= rect.y + rect.height
    );
  }

  const SAFE_SELECTOR_ID_RE = /^[A-Za-z0-9_.:-]+$/;

  function resolveCardDomElement(card) {
    if (!card) return null;
    if (card.raw?.el && card.raw.el.isConnected !== false) return card.raw.el;
    if (card.raw?.element && card.raw.element.isConnected !== false) return card.raw.element;
    if (!card.id) return null;
    if (typeof doc.getElementById === 'function') {
      const byId = doc.getElementById(card.id);
      if (byId && byId.isConnected !== false) return byId;
    }
    if (SAFE_SELECTOR_ID_RE.test(card.id) && typeof doc.querySelector === 'function') {
      try {
        const byFrame = doc.querySelector(`[data-frame-id="${card.id}"]`);
        if (byFrame && byFrame.isConnected !== false) return byFrame;
        const byCard = doc.querySelector(`[data-card-id="${card.id}"]`);
        if (byCard && byCard.isConnected !== false) return byCard;
      } catch {}
    }
    return null;
  }

  function findLinkTargetAtPoint(entry, clientX, clientY, worldPt) {
    const candidates = getLinkableOpenCards(entry);
    if (candidates.length === 0) return null;
    const byId = new Map(candidates.map(c => [c.id, c]));

    // 1. Live DOM hit-test when running in a real browser environment
    let hitEls = null;
    if (typeof doc.elementsFromPoint === 'function') {
      try { hitEls = doc.elementsFromPoint(clientX, clientY); } catch { hitEls = null; }
    } else if (typeof doc.elementFromPoint === 'function') {
      try {
        const single = doc.elementFromPoint(clientX, clientY);
        hitEls = single ? [single] : null;
      } catch {
        hitEls = null;
      }
    }
    if (Array.isArray(hitEls) && hitEls.length > 0) {
      for (const hit of hitEls) {
        if (!hit) continue;
        if (
          hit.classList?.contains?.('egd-brief-spatial-rubber-edge')
          || hit.classList?.contains?.('egd-brief-spatial-port')
          || hit.closest?.('.egd-brief-spatial-node, .egd-brief-spatial-frame')
        ) {
          continue;
        }
        const hostEl = hit.closest?.('.egd-canvas-card, .egd-entity-frame') || null;
        if (!hostEl) continue;
        const hitId = hostEl.id || hostEl.getAttribute?.('data-frame-id') || hostEl.dataset?.frameId || '';
        if (hitId && byId.has(hitId)) {
          return { card: byId.get(hitId), domEl: hostEl };
        }
      }
    }

    // 2. World-space geometric containment check (preferring concrete cards over enclosing entity frames)
    const matches = [];
    for (const card of candidates) {
      if (pointInWorldRect(worldPt, card.geometry)) {
        matches.push(card);
      }
    }
    if (matches.length === 0) return null;
    matches.sort((a, b) => {
      const aIsFrame = a.kind === 'entity-frame' || a.cardType === 'entity' || a.type === 'entity';
      const bIsFrame = b.kind === 'entity-frame' || b.cardType === 'entity' || b.type === 'entity';
      if (aIsFrame !== bIsFrame) return aIsFrame ? 1 : -1;
      return (a.geometry.width * a.geometry.height) - (b.geometry.width * b.geometry.height);
    });
    const best = matches[0];
    return { card: best, domEl: resolveCardDomElement(best) };
  }

  function setCardLinkDropHighlight(prevEl, nextEl) {
    if (prevEl === nextEl) return nextEl;
    if (prevEl) {
      prevEl.classList?.remove?.('egd-card-link-drop-target');
      clearDataAttr(prevEl, 'cardLinkDropTarget', 'data-card-link-drop-target');
    }
    if (nextEl) {
      nextEl.classList?.add?.('egd-card-link-drop-target');
      setDataAttr(nextEl, 'cardLinkDropTarget', 'data-card-link-drop-target', 'true');
    }
    return nextEl;
  }

  function isElementVisibleForDrop(el) {
    if (!el || el.isConnected === false || el.hidden === true) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('hidden') !== null) return false;
    if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
    return true;
  }

  function isVisibleWithinContainer(node, stopAt) {
    let cur = node;
    while (cur && cur !== stopAt) {
      if (!isElementVisibleForDrop(cur)) return false;
      cur = cur.parentNode;
    }
    return Boolean(node);
  }

  function findEnclosingSideDockStackItem(node, dockPanel) {
    if (!node) return null;
    if (typeof node.closest === 'function') {
      const hit = node.closest('.egd-side-dock-stack-item');
      if (hit && hit !== dockPanel) return hit;
    }
    let cur = node.parentNode;
    while (cur && cur !== dockPanel) {
      if (cur.classList?.contains?.('egd-side-dock-stack-item')) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  function resolveVisibleDockChatDropTarget(dockPanel, clientX, clientY) {
    if (!dockPanel || typeof dockPanel.querySelectorAll !== 'function') return null;
    const isStackLayout = Boolean(
      dockPanel.dataset?.layout === 'stack'
      || dockPanel.getAttribute?.('data-layout') === 'stack'
      || dockPanel.classList?.contains?.('egd-side-dock-stack')
    );
    const panes = Array.from(dockPanel.querySelectorAll('.egd-side-dock-active-pane'));
    for (let i = panes.length - 1; i >= 0; i -= 1) {
      const pane = panes[i];
      if (!isVisibleWithinContainer(pane, dockPanel)) continue;
      const isChatPane = Boolean(pane.classList?.contains?.('egd-chat-card'));
      const chatInput = !isChatPane && typeof pane.querySelector === 'function'
        ? pane.querySelector('.egd-codex-input')
        : null;
      if (!isChatPane && !(chatInput && isVisibleWithinContainer(chatInput, pane))) continue;
      const stackItem = findEnclosingSideDockStackItem(pane, dockPanel);
      const hitNode = stackItem || pane;
      if (typeof hitNode.getBoundingClientRect === 'function') {
        const hitRect = getElementClientRect(hitNode);
        if (!hitRect || !pointInClientRect(clientX, clientY, hitRect)) continue;
      } else if (typeof pane.getBoundingClientRect === 'function') {
        const paneRect = getElementClientRect(pane);
        if (!paneRect || !pointInClientRect(clientX, clientY, paneRect)) continue;
      }
      if (stackItem && (isStackLayout || stackItem !== dockPanel)) {
        return stackItem;
      }
      return dockPanel;
    }
    return null;
  }

  function resolveChatDropTarget(entry, clientX, clientY, worldPt) {
    const finder = typeof entry?.options?.findChatDropTarget === 'function'
      ? entry.options.findChatDropTarget
      : (typeof findChatDropTarget === 'function' ? findChatDropTarget : null);
    if (finder) {
      try {
        return finder({ clientX, clientY, worldPt, doc }) || null;
      } catch {
        return null;
      }
    }

    const dockPanel = (typeof doc.getElementById === 'function' ? doc.getElementById('egd-side-dock') : null)
      || (typeof doc.querySelector === 'function' ? doc.querySelector('#egd-side-dock') : null);
    const dockCollapsed = Boolean(
      dockPanel && (
        dockPanel.dataset?.collapsed === 'true'
        || dockPanel.getAttribute?.('data-collapsed') === 'true'
        || dockPanel.classList?.contains?.('egd-side-dock-collapsed')
        || doc.documentElement?.classList?.contains?.('egd-side-dock-collapsed')
      )
    );
    if (dockPanel && isElementVisibleForDrop(dockPanel) && !dockCollapsed) {
      const dockRect = getElementClientRect(dockPanel);
      const pointerInDock = Boolean(
        (dockRect && pointInClientRect(clientX, clientY, dockRect))
        || (!dockRect && pointInWorldRect({ x: clientX, y: clientY }, getElementFallbackRect(dockPanel)))
      );
      if (pointerInDock) {
        const dockChatTarget = resolveVisibleDockChatDropTarget(dockPanel, clientX, clientY);
        if (dockChatTarget) return dockChatTarget;
      }
    }

    const chatCards = typeof doc.querySelectorAll === 'function'
      ? Array.from(doc.querySelectorAll('.egd-chat-card'))
      : [];
    for (let i = chatCards.length - 1; i >= 0; i -= 1) {
      const card = chatCards[i];
      if (!isElementVisibleForDrop(card)) continue;
      if (dockPanel && isDescendantOrSelf(dockPanel, card)) {
        continue;
      }
      const cardRect = getElementClientRect(card);
      if (cardRect) {
        if (pointInClientRect(clientX, clientY, cardRect)) return card;
      } else {
        const fallbackRect = getElementFallbackRect(card);
        if (pointInWorldRect(worldPt, fallbackRect) || pointInWorldRect({ x: clientX, y: clientY }, fallbackRect)) {
          return card;
        }
      }
    }
    return null;
  }

  function setChatDropHighlight(prevEl, nextEl) {
    if (prevEl === nextEl) return nextEl;
    if (prevEl) {
      prevEl.classList?.remove?.('egd-chat-drop-active');
      clearDataAttr(prevEl, 'chatDropActive', 'data-chat-drop-active');
    }
    if (nextEl) {
      nextEl.classList?.add?.('egd-chat-drop-active');
      setDataAttr(nextEl, 'chatDropActive', 'data-chat-drop-active', 'true');
    }
    return nextEl;
  }

  function resolveEntryZoomScale(entry) {
    let rawZoom = entry?.options?.zoom;
    if (typeof entry?.options?.getZoom === 'function') {
      try {
        rawZoom = entry.options.getZoom();
      } catch {
        rawZoom = 1;
      }
    }
    return Math.max(0.1, finiteNum(rawZoom, 1));
  }

  function resolveEntryNodeByKey(entry, cleanNodeKey) {
    if (!entry || !cleanNodeKey) return null;
    return entry.plan.nodeById.get(cleanNodeKey)
      || entry.plan.nodes.find(n => n.blockId === cleanNodeKey || n.flowNodeId === cleanNodeKey)
      || null;
  }

  function resolveTargetEntries(briefId) {
    return briefId
      ? (entries.has(briefId) ? [entries.get(briefId)] : [])
      : [...entries.values()];
  }

  function createAdhocCardRefEdge(briefId, node, record) {
    adhocEdgeSeq += 1;
    const geom = computeSpatialEdgePath(node, record.targetCardRect, 'card-ref');
    return applyEdgeGeometry({
      edgeId: `sb-ref-${briefId}-adhoc-${adhocEdgeSeq}`,
      briefId,
      kind: 'card-ref',
      style: 'dashed',
      tone: 'primary',
      adhoc: true,
      fromNodeId: node.nodeId,
      targetCardId: record.targetCardId,
      targetCardTitle: record.targetCardTitle || record.targetCardId,
      targetCardRect: { ...record.targetCardRect },
      cardRef: record.cardRef,
      label: cleanText(record.label || record.targetCardTitle || '', 48),
    }, geom);
  }

  function clearTourNodeAttrs(entry) {
    for (const nodeEl of entry.nodeEls.values()) {
      clearDataAttr(nodeEl, 'tourActive', 'data-tour-active');
      clearDataAttr(nodeEl, 'tourDim', 'data-tour-dim');
    }
  }

  // Unified dual pointer+mouse drag session with pointer capture, event deduplication,
  // window blur / optional Escape cancel, and automatic entry.cleanupFns teardown.
  function startSpatialPointerSession(entry, {
    ev,
    mode,
    captureEl,
    activeSessionRef,
    cancelOnEscape = false,
    onMove,
    onFinish,
  }) {
    const startX = finiteNum(ev.clientX, 0);
    const startY = finiteNum(ev.clientY, 0);
    const scale = resolveEntryZoomScale(entry);
    const win = doc?.defaultView || null;
    const capturedPointerId = mode === 'pointer' && typeof ev.pointerId === 'number' ? ev.pointerId : null;
    if (capturedPointerId !== null && typeof captureEl?.setPointerCapture === 'function') {
      try { captureEl.setPointerCapture(capturedPointerId); } catch {}
    }

    let finished = false;
    let sawPointerMove = false;
    let lastEvt = null;

    const finish = ({ cancelled = false } = {}) => {
      if (finished) return;
      finished = true;
      if (activeSessionRef.finish === finish) {
        activeSessionRef.finish = null;
        activeSessionRef.mode = null;
      }
      if (capturedPointerId !== null && typeof captureEl?.releasePointerCapture === 'function') {
        try { captureEl.releasePointerCapture(capturedPointerId); } catch {}
      }
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('pointermove', onPointerMove);
        doc.removeEventListener('pointerup', onPointerUp);
        doc.removeEventListener('pointercancel', onPointerCancel);
        doc.removeEventListener('mousemove', onMouseMove);
        doc.removeEventListener('mouseup', onMouseUp);
        if (cancelOnEscape) doc.removeEventListener('keydown', onEscapeCancel);
      }
      win?.removeEventListener?.('blur', onBlurCancel);
      captureEl?.removeEventListener?.('pointermove', onPointerMove);
      captureEl?.removeEventListener?.('pointerup', onPointerUp);
      captureEl?.removeEventListener?.('pointercancel', onPointerCancel);
      captureEl?.removeEventListener?.('mousemove', onMouseMove);
      captureEl?.removeEventListener?.('mouseup', onMouseUp);
      entry.cleanupFns.delete(onTeardownCancel);
      onFinish?.({ cancelled });
    };

    const onBlurCancel = () => finish({ cancelled: true });
    const onTeardownCancel = () => finish({ cancelled: true });
    const onEscapeCancel = keyEv => {
      if (keyEv?.isComposing || keyEv?.keyCode === 229) return;
      if (keyEv?.key === 'Escape') {
        keyEv.preventDefault?.();
        keyEv.stopPropagation?.();
        finish({ cancelled: true });
      }
    };

    const applyMove = moveEv => {
      if (!moveEv || moveEv === lastEvt) return;
      lastEvt = moveEv;
      onMove(moveEv, { startX, startY, scale });
    };

    const matchesPointer = pointerEv => (
      capturedPointerId === null || typeof pointerEv?.pointerId !== 'number' || pointerEv.pointerId === capturedPointerId
    );
    const onPointerMove = moveEv => {
      if (!matchesPointer(moveEv)) return;
      sawPointerMove = true;
      applyMove(moveEv);
    };
    const onMouseMove = moveEv => {
      if (capturedPointerId !== null || sawPointerMove) return;
      applyMove(moveEv);
    };
    const onPointerUp = upEv => {
      if (!matchesPointer(upEv)) return;
      if (upEv && upEv === lastEvt) return;
      lastEvt = upEv || null;
      finish({ cancelled: false });
    };
    const onMouseUp = upEv => {
      if (capturedPointerId !== null) return;
      if (upEv && upEv === lastEvt) return;
      lastEvt = upEv || null;
      finish({ cancelled: false });
    };
    const onPointerCancel = upEv => {
      if (!matchesPointer(upEv)) return;
      if (upEv && upEv === lastEvt) return;
      lastEvt = upEv || null;
      finish({ cancelled: true });
    };

    activeSessionRef.finish = finish;
    activeSessionRef.mode = mode;
    entry.cleanupFns.add(onTeardownCancel);
    if (typeof doc.addEventListener === 'function') {
      if (mode === 'pointer') {
        doc.addEventListener('pointermove', onPointerMove);
        doc.addEventListener('pointerup', onPointerUp);
        doc.addEventListener('pointercancel', onPointerCancel);
      }
      doc.addEventListener('mousemove', onMouseMove);
      doc.addEventListener('mouseup', onMouseUp);
      if (cancelOnEscape) doc.addEventListener('keydown', onEscapeCancel);
    }
    win?.addEventListener?.('blur', onBlurCancel);
    if (mode === 'pointer') {
      captureEl?.addEventListener?.('pointermove', onPointerMove);
      captureEl?.addEventListener?.('pointerup', onPointerUp);
      captureEl?.addEventListener?.('pointercancel', onPointerCancel);
    }
    captureEl?.addEventListener?.('mousemove', onMouseMove);
    captureEl?.addEventListener?.('mouseup', onMouseUp);
    return finish;
  }

  function buildFrameEl(entry) {
    const { frame, brief } = entry.plan;
    const stepCount = Array.isArray(brief.steps) ? brief.steps.length : 0;
    const countText = stepCount > 0 ? `${stepCount}단계` : '';

    const tourBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-tour-btn egd-brief-spatial-icon-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'start-tour',
        'data-no-spatial-drag': 'true',
        'aria-pressed': 'false',
        title: '공간 흐름 투어 시작',
        'aria-label': '공간 흐름 투어 시작',
      },
      data: {
        testid: 'spatial-brief-start-tour',
        spatialAction: 'start-tour',
        noSpatialDrag: 'true',
        briefId: frame.briefId,
      },
      text: '▶',
    });
    entry.tourBtn = tourBtn;
    wireNoDragButton(tourBtn, () => {
      if (entry.tour?.active) {
        stopTour(frame.briefId);
      } else {
        startTour(frame.briefId);
      }
    }, { preventDefault: true });

    const addNoteBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-add-note-btn egd-brief-spatial-icon-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'add-note',
        'data-no-spatial-drag': 'true',
        title: '새 사용자 메모 카드 추가',
        'aria-label': '새 사용자 메모 카드 추가',
      },
      data: {
        testid: 'spatial-brief-add-note',
        spatialAction: 'add-note',
        noSpatialDrag: 'true',
        briefId: frame.briefId,
      },
      text: '+',
    });
    wireNoDragButton(addNoteBtn, () => addUserNoteCard(frame.briefId), { preventDefault: true });

    const resetBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-reset-btn egd-brief-spatial-icon-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'reset-layout',
        'data-no-spatial-drag': 'true',
        title: '카드 배치를 기본 격자로 정렬',
        'aria-label': '카드 배치를 기본 격자로 정렬',
      },
      data: {
        testid: 'spatial-brief-reset-layout',
        spatialAction: 'reset-layout',
        noSpatialDrag: 'true',
        briefId: frame.briefId,
      },
      text: '↺',
    });
    entry.resetBtn = resetBtn;
    syncResetButtonVisibility(entry);
    wireNoDragButton(resetBtn, () => resetLayout(frame.briefId));

    const collapseBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-collapse-btn egd-brief-spatial-icon-btn',
      attrs: {
        type: 'button',
        'data-brief-action': 'collapse-spatial',
        'data-no-spatial-drag': 'true',
        title: '브리프를 카드로 접기',
        'aria-label': '브리프를 카드로 접기',
      },
      data: {
        testid: 'spatial-brief-collapse',
        briefAction: 'collapse-spatial',
        noSpatialDrag: 'true',
        briefId: frame.briefId,
      },
      text: '⤡',
    });
    wireNoDragButton(collapseBtn, () => {
      if (typeof onCollapseToShell === 'function') {
        onCollapseToShell(frame.briefId);
      } else {
        collapse(frame.briefId);
      }
    });

    const headerLeft = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-frame-meta' }, [
      createHtmlEl(doc, 'h2', {
        className: 'egd-brief-spatial-frame-title',
        data: { testid: 'spatial-brief-frame-title' },
        text: frame.title,
      }),
      frame.subtitle
        ? createHtmlEl(doc, 'span', {
            className: 'egd-brief-spatial-frame-subtitle',
            text: frame.subtitle,
          })
        : null,
    ]);

    const receiptBlocks = (Array.isArray(entry.plan?.nodes) ? entry.plan.nodes : [])
      .map(n => n?.block)
      .filter(b => b?.type === 'approval-receipt');
    const approvalPill = receiptBlocks.length > 0
      ? createHtmlEl(doc, 'span', {
          className: 'egd-brief-spatial-frame-pill egd-brief-spatial-approval-pill',
          data: { testid: 'spatial-brief-approval-pill', approvalState: 'pending' },
          text: '',
        })
      : null;
    const syncApprovalPill = () => {
      if (!approvalPill) return;
      let pending = 0;
      let approved = 0;
      let cancelled = 0;
      for (const b of receiptBlocks) {
        if (b.status === 'approved') approved += 1;
        else if (b.status === 'cancelled') cancelled += 1;
        else pending += 1;
      }
      if (pending > 0) {
        approvalPill.dataset.approvalState = 'pending';
        approvalPill.textContent = pending === 1 ? '확인 대기' : `확인 대기 ${pending}건`;
      } else if (approved > 0 && cancelled === 0) {
        approvalPill.dataset.approvalState = 'approved';
        approvalPill.textContent = approved === 1 ? '승인됨' : `승인됨 ${approved}건`;
      } else if (cancelled > 0 && approved === 0) {
        approvalPill.dataset.approvalState = 'cancelled';
        approvalPill.textContent = cancelled === 1 ? '취소됨' : `취소됨 ${cancelled}건`;
      } else {
        approvalPill.dataset.approvalState = 'approved';
        approvalPill.textContent = `승인 ${approved} · 취소 ${cancelled}`;
      }
    };
    syncApprovalPill();
    entry.syncApprovalPill = syncApprovalPill;

    const headerRight = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-frame-actions' }, [
      approvalPill,
      countText ? createHtmlEl(doc, 'span', {
        className: 'egd-brief-spatial-frame-pill',
        data: { testid: 'spatial-brief-step-pill' },
        text: countText,
      }) : null,
      tourBtn,
      addNoteBtn,
      resetBtn,
      collapseBtn,
    ]);

    const header = createHtmlEl(doc, 'header', {
      className: 'egd-brief-spatial-frame-header egd-brief-spatial-frame-head',
      data: { testid: 'spatial-brief-frame-header' },
    }, [headerLeft, headerRight]);
    entry.headerEl = header;

    const frameEl = createHtmlEl(doc, 'section', {
      className: 'egd-brief-spatial-frame',
      attrs: { role: 'region', 'aria-label': `Spatial Brief: ${frame.title}` },
      data: {
        testid: 'spatial-brief-frame',
        frameId: frame.frameId,
        briefId: frame.briefId,
        tone: frame.tone || 'primary',
      },
    }, [header]);

    // Whole-board drag via frame header (ignores buttons and [data-no-spatial-drag="true"]).
    // Stops BOTH pointerdown & mousedown propagation so real browser mousedown never hijacks Desk canvas pan,
    // supports mousemove/mouseup fallback, and detects Drop-to-Discuss over Chat (#egd-side-dock / .egd-chat-card).
    const frameDragSession = { finish: null, mode: null };

    const beginFrameDrag = (ev, mode) => {
      if (!ev) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      if (isInteractiveDragTarget(ev.target)) return;
      ev.stopPropagation?.();
      if (mode === 'mouse' && frameDragSession.finish && frameDragSession.mode === 'pointer') {
        return;
      }
      if (frameDragSession.finish) {
        frameDragSession.finish({ cancelled: true });
      }

      let prevAppliedDx = 0;
      let prevAppliedDy = 0;
      let moved = false;
      let activeChatTarget = null;

      startSpatialPointerSession(entry, {
        ev,
        mode,
        captureEl: header,
        activeSessionRef: frameDragSession,
        onMove: (moveEv, { startX, startY, scale }) => {
          const cx = finiteNum(moveEv.clientX, startX);
          const cy = finiteNum(moveEv.clientY, startY);
          const rawDx = (cx - startX) / scale;
          const rawDy = (cy - startY) / scale;
          if (!moved && Math.abs(rawDx) + Math.abs(rawDy) < 1) return;
          moved = true;
          setDataAttr(frameEl, 'dragging', 'data-dragging', 'true');
          setDataAttr(header, 'dragging', 'data-dragging', 'true');
          const targetDx = Math.round(rawDx);
          const targetDy = Math.round(rawDy);
          const stepDx = targetDx - prevAppliedDx;
          const stepDy = targetDy - prevAppliedDy;
          if (stepDx !== 0 || stepDy !== 0) {
            prevAppliedDx = targetDx;
            prevAppliedDy = targetDy;
            translateFrameEntry(entry, stepDx, stepDy);
          }
          const worldPt = resolveClientToWorld(entry, cx, cy, scale);
          const hitChat = resolveChatDropTarget(entry, cx, cy, worldPt);
          activeChatTarget = setChatDropHighlight(activeChatTarget, hitChat);
        },
        onFinish: ({ cancelled }) => {
          clearDataAttr(frameEl, 'dragging', 'data-dragging');
          clearDataAttr(header, 'dragging', 'data-dragging');
          const dropTarget = activeChatTarget;
          activeChatTarget = setChatDropHighlight(activeChatTarget, null);
          if (!cancelled && moved && dropTarget) {
            if (prevAppliedDx !== 0 || prevAppliedDy !== 0) {
              translateFrameEntry(entry, -prevAppliedDx, -prevAppliedDy);
              prevAppliedDx = 0;
              prevAppliedDy = 0;
            }
            continueInChat(entry.plan.briefId);
          }
        },
      });
    };

    header.addEventListener('pointerdown', ev => beginFrameDrag(ev, 'pointer'));
    header.addEventListener('mousedown', ev => beginFrameDrag(ev, 'mouse'));

    frameEl.addEventListener('dblclick', ev => {
      if (isInteractiveDragTarget(ev?.target)) return;
      let curr = ev?.target || null;
      while (curr && curr !== frameEl) {
        if (curr.classList?.contains?.('egd-brief-spatial-node')) return;
        curr = curr.parentNode || null;
      }
      ev?.stopPropagation?.();
      const f = entry.plan.frame;
      if (typeof onFrameOverview === 'function') {
        onFrameOverview({
          briefId: f.briefId,
          frameBounds: { x: f.x, y: f.y, width: f.width, height: f.height },
        });
      }
    });

    applyBoxGeometry(frameEl, frame);
    return frameEl;
  }

  function buildNodeEl(entry, node) {
    const isActive = entry.activeNodeIds.has(node.nodeId);
    const refBtn = createNodeRefButton(node);

    const isUserNoteCard = !node.isFlowSubNode && isUserNoteBlockId(node.blockId);
    const removeNoteBtn = isUserNoteCard
      ? createHtmlEl(doc, 'button', {
          className: 'egd-brief-spatial-remove-note-btn',
          attrs: {
            type: 'button',
            'data-no-spatial-drag': 'true',
            'data-spatial-action': 'remove-note-card',
            title: '내 메모 삭제',
            'aria-label': '내 메모 삭제',
          },
          data: {
            testid: 'spatial-node-remove-note-btn',
            noSpatialDrag: 'true',
            spatialAction: 'remove-note-card',
            blockId: node.blockId,
          },
          text: '×',
        })
      : null;

    if (removeNoteBtn) {
      removeNoteBtn.addEventListener('pointerdown', ev => ev?.stopPropagation?.());
      removeNoteBtn.addEventListener('mousedown', ev => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
      });
      removeNoteBtn.addEventListener('click', ev => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        removeUserNoteCard(node.briefId, node.blockId);
      });
    }

    const head = createHtmlEl(doc, 'div', { className: 'egd-brief-spatial-node-header' }, [
      createHtmlEl(doc, 'h3', {
        className: 'egd-brief-spatial-node-title',
        data: { testid: 'spatial-node-title' },
        text: node.title,
      }),
      refBtn,
      removeNoteBtn,
    ]);

    let bodyNode = null;
    if (typeof renderBlockNode === 'function') {
      try {
        bodyNode = renderBlockNode(node, {
          doc,
          brief: entry.plan.brief,
          drawText: isUserNoteBlockId(node.block?.id) ? null : setInlineMarkdown,
          onSpotlightLiveCard,
          onChecklistToggle,
          onApprovalDecision,
        });
      } catch {
        bodyNode = null;
      }
    }
    if (!bodyNode) {
      bodyNode = renderDefaultSpatialNodeBody(doc, node, {
        onChecklistToggle,
        onApprovalDecision,
        onReceiptStatusChange: () => entry.syncApprovalPill?.(),
      });
    }

    const createPortEl = side => createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-port',
      attrs: {
        type: 'button',
        'data-spatial-action': 'drag-connect',
        'data-no-spatial-drag': 'true',
        'data-port-side': side,
        title: '드래그하여 열린 캔버스 카드와 연결',
        'aria-label': side === 'left'
          ? '왼쪽 포트: 드래그하여 열린 캔버스 카드와 연결'
          : '오른쪽 포트: 드래그하여 열린 캔버스 카드와 연결',
      },
      data: {
        testid: 'spatial-node-port',
        portSide: side,
        spatialAction: 'drag-connect',
        noSpatialDrag: 'true',
        nodeId: node.nodeId,
        briefId: node.briefId,
        hasLinks: 'false',
        linkedCount: '0',
      },
      text: '○',
    });
    const leftPortEl = createPortEl('left');
    const rightPortEl = createPortEl('right');
    const nodePorts = [leftPortEl, rightPortEl];

    const nodeEl = createHtmlEl(doc, 'article', {
      className: 'egd-brief-spatial-node',
      attrs: { tabindex: '0', role: 'group', 'aria-label': node.title },
      data: {
        testid: 'spatial-brief-node',
        briefId: node.briefId,
        nodeId: node.nodeId,
        blockId: node.blockId,
        blockIndex: String(node.blockIndex),
        blockType: node.blockType,
        tone: node.tone || 'neutral',
        spatialActive: isActive ? 'true' : 'false',
        hasNote: node.userNote ? 'true' : 'false',
        ...(isUserNoteCard ? { userNote: 'true' } : {}),
      },
    }, [head, bodyNode, leftPortEl, rightPortEl]);

    let userNoteDisplayEl = null;
    let openEditorForNode = null;

    const syncLocalBriefUserNote = cleanText => {
      const targetBrief = entry.plan.brief;
      if (!targetBrief) return;
      const list = Array.isArray(targetBrief.userNotes) ? targetBrief.userNotes.map(n => ({ ...n })) : [];
      let idx = list.findIndex(n => n.nodeId === node.nodeId);
      if (idx < 0) {
        idx = list.findIndex(n => !n.nodeId && n.blockIndex === node.blockIndex
          && (!n.blockId || !node.blockId || n.blockId === node.blockId));
      }
      if (!cleanText) {
        if (idx >= 0) list.splice(idx, 1);
      } else {
        const nextEntry = {
          nodeId: node.nodeId,
          blockIndex: node.blockIndex,
          blockId: node.blockId,
          text: cleanText,
          updatedAt: Date.now(),
        };
        if (idx >= 0) list[idx] = nextEntry;
        else list.push(nextEntry);
      }
      const normalized = normalizeBriefUserNotes(list);
      if (normalized.length > 0) targetBrief.userNotes = normalized;
      else delete targetBrief.userNotes;
    };

    const syncUserNoteDisplay = () => {
      const text = typeof node.userNote === 'string' ? node.userNote.trim() : '';
      const hasNote = Boolean(text);
      setDataAttr(nodeEl, 'hasNote', 'data-has-note', hasNote ? 'true' : 'false');

      const bodyAlreadyShowsNote = isUserNoteCard
        && node.block?.type === 'callout'
        && typeof node.block.body === 'string'
        && node.block.body.trim() === text;

      if (!hasNote || bodyAlreadyShowsNote) {
        if (userNoteDisplayEl) {
          removeDomNode(userNoteDisplayEl);
          userNoteDisplayEl = null;
        }
        return;
      }

      if (!userNoteDisplayEl) {
        const labelEl = createHtmlEl(doc, 'span', {
          className: 'egd-brief-spatial-user-note-label',
          text: '내 메모',
        });
        const textEl = createHtmlEl(doc, 'p', {
          className: 'egd-brief-spatial-user-note-text',
          text,
        });
        userNoteDisplayEl = createHtmlEl(doc, 'div', {
          className: 'egd-brief-spatial-user-note',
          attrs: {
            'data-no-spatial-drag': 'true',
            role: 'note',
            'aria-label': '사용자 메모',
          },
          data: {
            testid: 'spatial-node-user-note',
            noSpatialDrag: 'true',
            nodeId: node.nodeId,
          },
        }, [labelEl, textEl]);
        userNoteDisplayEl.addEventListener('pointerdown', ev => ev?.stopPropagation?.());
        userNoteDisplayEl.addEventListener('mousedown', ev => ev?.stopPropagation?.());
        userNoteDisplayEl.addEventListener('click', ev => {
          ev?.stopPropagation?.();
          openEditorForNode?.();
        });
        nodeEl.appendChild(userNoteDisplayEl);
      } else {
        const textEl = userNoteDisplayEl.querySelector?.('.egd-brief-spatial-user-note-text');
        if (textEl) textEl.textContent = text;
        userNoteDisplayEl.hidden = false;
        userNoteDisplayEl.removeAttribute?.('hidden');
      }
    };

    let suppressNextClick = false;
    const nodeDragSession = { finish: null, mode: null };

    openEditorForNode = (initialDraft = null) => {
      if (!nodeEl || nodeEl.isConnected === false) return null;
      if (nodeDragSession.finish) {
        nodeDragSession.finish({ cancelled: true });
        suppressNextClick = false;
      }
      if (entry.activeEditor && entry.activeEditor.nodeId === node.nodeId) {
        const existingTa = entry.activeEditor.textarea;
        if (existingTa && existingTa.isConnected !== false) {
          try {
            existingTa.focus?.({ preventScroll: true });
          } catch {
            try { existingTa.focus?.(); } catch {}
          }
        }
        return existingTa;
      }
      if (entry.activeEditor && typeof entry.activeEditor.commitAndClose === 'function') {
        entry.activeEditor.commitAndClose();
      }

      if (userNoteDisplayEl) {
        userNoteDisplayEl.hidden = true;
        userNoteDisplayEl.setAttribute?.('hidden', '');
      }
      if (isUserNoteCard && bodyNode) {
        bodyNode.hidden = true;
        bodyNode.setAttribute?.('hidden', '');
      }
      setDataAttr(nodeEl, 'editing', 'data-editing', 'true');

      const existingPostItBody = isUserNoteCard
        && typeof node.block?.body === 'string'
        && node.block.body.trim()
        && node.block.body.trim() !== '새 메모'
        ? node.block.body.trim()
        : '';
      const isMacPlatform = /mac/i.test(String(doc?.defaultView?.navigator?.platform || doc?.defaultView?.navigator?.userAgent || ''));
      const saveKeyHint = isMacPlatform ? '⌘+Enter' : 'Ctrl+Enter';
      const textarea = createHtmlEl(doc, 'textarea', {
        className: 'egd-brief-spatial-note-input',
        attrs: {
          rows: isUserNoteCard ? '3' : '2',
          placeholder: `이 카드에 메모 입력 (${saveKeyHint} 저장 · Esc 취소)`,
          'aria-label': `${node.title} 메모 입력`,
          'data-no-spatial-drag': 'true',
        },
        data: {
          testid: 'spatial-node-note-input',
          noSpatialDrag: 'true',
          nodeId: node.nodeId,
        },
      });
      textarea.value = initialDraft !== null && initialDraft !== undefined
        ? String(initialDraft)
        : (node.userNote || existingPostItBody || '');

      const editorWrap = createHtmlEl(doc, 'div', {
        className: 'egd-brief-spatial-note-editor',
        attrs: { 'data-no-spatial-drag': 'true' },
        data: {
          testid: 'spatial-node-note-editor',
          noSpatialDrag: 'true',
          nodeId: node.nodeId,
        },
      }, [textarea]);

      let closed = false;
      const stopOnly = ev => ev?.stopPropagation?.();

      const closeEditor = ({ save = false, teardown = false } = {}) => {
        if (closed) return;
        closed = true;
        textarea.removeEventListener?.('keydown', onTextareaKeydown);
        textarea.removeEventListener?.('keyup', stopOnly);
        textarea.removeEventListener?.('keypress', stopOnly);
        textarea.removeEventListener?.('blur', onTextareaBlur);
        textarea.removeEventListener?.('pointerdown', stopOnly);
        textarea.removeEventListener?.('mousedown', stopOnly);
        textarea.removeEventListener?.('click', stopOnly);
        textarea.removeEventListener?.('dblclick', stopOnly);
        editorWrap.removeEventListener?.('pointerdown', stopOnly);
        editorWrap.removeEventListener?.('mousedown', stopOnly);
        editorWrap.removeEventListener?.('click', stopOnly);
        editorWrap.removeEventListener?.('dblclick', stopOnly);
        entry.cleanupFns.delete(teardownEditor);
        if (entry.activeEditor && entry.activeEditor.nodeId === node.nodeId) {
          entry.activeEditor = null;
        }
        clearDataAttr(nodeEl, 'editing', 'data-editing');
        if (isUserNoteCard && bodyNode) {
          bodyNode.hidden = false;
          bodyNode.removeAttribute?.('hidden');
        }
        removeDomNode(editorWrap);
        if (teardown) return;

        if (save) {
          const prevText = typeof node.userNote === 'string' ? node.userNote : '';
          const cleanText = sanitizeBriefUserNoteText(
            typeof textarea.value === 'string' ? textarea.value : '',
            VISUAL_BRIEF_LIMITS.maxUserNoteChars
          );
          node.userNote = cleanText;
          if (isUserNoteCard && node.block && node.block.type === 'callout' && (cleanText || cleanText !== prevText)) {
            const nextBody = cleanText || '새 메모';
            node.block.body = nextBody;
            node.summary = extractBlockSummary(node.block);
            const briefBlocks = Array.isArray(entry.plan.brief?.blocks) ? entry.plan.brief.blocks : [];
            const briefBlock = briefBlocks.find(b => b && b.id === node.blockId) || briefBlocks[node.blockIndex];
            if (briefBlock && briefBlock.type === 'callout' && isUserNoteBlockId(briefBlock.id)) {
              briefBlock.body = nextBody;
            }
            const summaryEl = bodyNode?.querySelector?.('.egd-brief-spatial-node-summary');
            if (summaryEl) {
              summaryEl.textContent = nextBody;
            }
          }
          syncLocalBriefUserNote(cleanText);
          syncUserNoteDisplay();
          if (cleanText !== prevText && typeof onNodeNoteSave === 'function') {
            onNodeNoteSave({
              briefId: node.briefId,
              nodeId: node.nodeId,
              blockIndex: node.blockIndex,
              blockId: node.blockId,
              text: cleanText,
            });
          }
        } else {
          syncUserNoteDisplay();
        }
      };

      const teardownEditor = () => closeEditor({ save: false, teardown: true });
      const onTextareaBlur = () => closeEditor({ save: true });
      const onTextareaKeydown = ev => {
        ev?.stopPropagation?.();
        if (!ev || ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process') return;
        if (ev.key === 'Escape') {
          ev.preventDefault?.();
          closeEditor({ save: false });
          try { nodeEl.focus?.({ preventScroll: true }); } catch {
            try { nodeEl.focus?.(); } catch {}
          }
        } else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault?.();
          closeEditor({ save: true });
          try { nodeEl.focus?.({ preventScroll: true }); } catch {
            try { nodeEl.focus?.(); } catch {}
          }
        }
      };

      textarea.addEventListener('keydown', onTextareaKeydown);
      textarea.addEventListener('keyup', stopOnly);
      textarea.addEventListener('keypress', stopOnly);
      textarea.addEventListener('blur', onTextareaBlur);
      textarea.addEventListener('pointerdown', stopOnly);
      textarea.addEventListener('mousedown', stopOnly);
      textarea.addEventListener('click', stopOnly);
      textarea.addEventListener('dblclick', stopOnly);
      editorWrap.addEventListener('pointerdown', stopOnly);
      editorWrap.addEventListener('mousedown', stopOnly);
      editorWrap.addEventListener('click', stopOnly);
      editorWrap.addEventListener('dblclick', stopOnly);

      const focusTextareaSafely = () => {
        if (closed || !textarea || textarea.isConnected === false) return;
        try {
          if (typeof textarea.focus === 'function') {
            try {
              textarea.focus({ preventScroll: true });
            } catch {
              textarea.focus();
            }
          }
        } catch {}
      };

      entry.activeEditor = {
        nodeId: node.nodeId,
        textarea,
        commitAndClose: () => closeEditor({ save: true }),
        teardown: teardownEditor,
      };
      entry.cleanupFns.add(teardownEditor);
      nodeEl.appendChild(editorWrap);
      focusTextareaSafely();
      const win = doc?.defaultView || null;
      if (typeof win?.requestAnimationFrame === 'function') {
        try {
          win.requestAnimationFrame(() => {
            if (closed || !textarea || textarea.isConnected === false) return;
            if (doc?.activeElement !== textarea) focusTextareaSafely();
          });
        } catch {}
      }
      return textarea;
    };

    // Tactile card-edge connector handles (.egd-brief-spatial-port on BOTH left and right edges):
    // Dragging draws a live dashed SVG rubber-band curve to the cursor, highlights hovered open Canvas cards,
    // and snaps a permanent dashed card-ref arrow on release over a card (or cancels cleanly on empty canvas).
    const portDragSession = { finish: null, mode: null };

    const beginPortConnectDrag = (ev, mode, activePortEl, portSide = 'right') => {
      if (!ev || !activePortEl) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      ev.stopPropagation?.();
      ev.preventDefault?.();
      if (mode === 'mouse' && portDragSession.finish && portDragSession.mode === 'pointer') {
        return;
      }
      if (portDragSession.finish) {
        portDragSession.finish({ cancelled: true });
      }

      const refMarkerId = `sb-arrow-ref-${entry.plan.briefId}`;
      let rubberPathEl = null;
      let hoveredMatch = null;
      let highlightedEl = null;
      let moved = false;

      const ensureRubberPath = () => {
        if (rubberPathEl || !entry.svgEl) return rubberPathEl;
        rubberPathEl = createSvgEl(doc, 'path', {
          class: 'egd-brief-spatial-rubber-edge',
          'data-testid': 'spatial-brief-rubber-edge',
          'data-from-node-id': node.nodeId,
          'data-port-side': portSide,
          d: '',
          fill: 'none',
          stroke: 'var(--egd-primary, #49634F)',
          'stroke-width': '2.25',
          'stroke-dasharray': '6 5',
          'stroke-linecap': 'round',
          'pointer-events': 'none',
          'marker-end': `url(#${refMarkerId})`,
        });
        if (rubberPathEl?.style) {
          rubberPathEl.style.fill = 'none';
          rubberPathEl.style.stroke = 'var(--egd-primary, #49634F)';
          rubberPathEl.style.strokeDasharray = '6 5';
          rubberPathEl.style.strokeLinecap = 'round';
          rubberPathEl.style.pointerEvents = 'none';
        }
        entry.svgEl.appendChild(rubberPathEl);
        return rubberPathEl;
      };

      startSpatialPointerSession(entry, {
        ev,
        mode,
        captureEl: activePortEl,
        activeSessionRef: portDragSession,
        cancelOnEscape: true,
        onMove: (moveEv, { startX, startY, scale }) => {
          const cx = finiteNum(moveEv.clientX, startX);
          const cy = finiteNum(moveEv.clientY, startY);
          if (!moved && Math.abs(cx - startX) + Math.abs(cy - startY) < 1) return;
          moved = true;
          setDataAttr(activePortEl, 'connecting', 'data-connecting', 'true');
          setDataAttr(nodeEl, 'connecting', 'data-connecting', 'true');
          setDataAttr(activePortEl, 'portDragging', 'data-port-dragging', 'true');
          setDataAttr(nodeEl, 'portDragging', 'data-port-dragging', 'true');

          const worldPt = resolveClientToWorld(entry, cx, cy, scale);
          const match = findLinkTargetAtPoint(entry, cx, cy, worldPt);
          hoveredMatch = match;
          highlightedEl = setCardLinkDropHighlight(highlightedEl, match?.domEl || null);

          const targetRect = match?.card?.geometry
            ? match.card.geometry
            : { x: worldPt.x - 1, y: worldPt.y - 1, width: 2, height: 2 };
          const geom = computeSpatialEdgePath(node, targetRect, 'card-ref', { fromSide: portSide });
          const pathEl = ensureRubberPath();
          if (pathEl) {
            pathEl.setAttribute('d', geom.d);
            if (match?.card?.id) {
              pathEl.setAttribute('data-target-card-id', match.card.id);
            } else {
              pathEl.removeAttribute?.('data-target-card-id');
            }
          }
          const minX = Math.min(worldPt.x, targetRect.x);
          const minY = Math.min(worldPt.y, targetRect.y);
          const maxX = Math.max(worldPt.x, targetRect.x + targetRect.width);
          const maxY = Math.max(worldPt.y, targetRect.y + targetRect.height);
          entry.rubberBandBounds = {
            x: minX,
            y: minY,
            width: Math.max(2, maxX - minX),
            height: Math.max(2, maxY - minY),
          };
          syncSvgCanvasBox(entry);
        },
        onFinish: ({ cancelled }) => {
          clearDataAttr(activePortEl, 'connecting', 'data-connecting');
          clearDataAttr(nodeEl, 'connecting', 'data-connecting');
          clearDataAttr(activePortEl, 'portDragging', 'data-port-dragging');
          clearDataAttr(nodeEl, 'portDragging', 'data-port-dragging');
          highlightedEl = setCardLinkDropHighlight(highlightedEl, null);
          if (rubberPathEl) {
            removeDomNode(rubberPathEl);
            rubberPathEl = null;
          }
          entry.rubberBandBounds = null;
          syncSvgCanvasBox(entry);
          const commitCard = !cancelled && moved ? hoveredMatch?.card || null : null;
          hoveredMatch = null;
          if (commitCard) {
            attachExternalCardRef(entry.plan.briefId, node.nodeId, commitCard);
          }
        },
      });
    };

    for (const [portSide, portEl] of [['left', leftPortEl], ['right', rightPortEl]]) {
      portEl.addEventListener('pointerdown', ev => beginPortConnectDrag(ev, 'pointer', portEl, portSide));
      portEl.addEventListener('mousedown', ev => beginPortConnectDrag(ev, 'mouse', portEl, portSide));
      portEl.addEventListener('click', ev => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
      });
    }

    entry.noteOpeners.set(node.nodeId, openEditorForNode);
    entry.portEls.set(node.nodeId, nodePorts);
    syncNodePortState(entry, node.nodeId);
    syncUserNoteDisplay();

    applyBoxGeometry(nodeEl, node);

    // Interactive pointer + mouse drag that updates node position, frame bounds, and connected SVG edges live,
    // stops propagation on BOTH pointerdown & mousedown, and detects Drop-to-Discuss over Chat.
    const beginNodeDrag = (ev, mode) => {
      if (!ev) return;
      if (typeof ev.button === 'number' && ev.button !== 0) return;
      if (isInteractiveDragTarget(ev.target)) return;
      ev.stopPropagation?.();
      if (mode === 'mouse' && nodeDragSession.finish && nodeDragSession.mode === 'pointer') {
        return;
      }
      if (nodeDragSession.finish) {
        nodeDragSession.finish({ cancelled: true });
        suppressNextClick = false;
      }

      const origX = node.x;
      const origY = node.y;
      const hadPriorDragPos = entry.draggedPositions.has(node.nodeId);
      const priorDragPos = hadPriorDragPos ? { ...entry.draggedPositions.get(node.nodeId) } : null;
      const hadPriorZ = entry.nodeZIndices?.has?.(node.nodeId) === true;
      const priorZ = hadPriorZ ? entry.nodeZIndices.get(node.nodeId) : null;
      let elevatedThisDrag = false;
      let moved = false;
      let activeChatTarget = null;

      startSpatialPointerSession(entry, {
        ev,
        mode,
        captureEl: nodeEl,
        activeSessionRef: nodeDragSession,
        onMove: (moveEv, { startX, startY, scale }) => {
          const cx = finiteNum(moveEv.clientX, startX);
          const cy = finiteNum(moveEv.clientY, startY);
          if (!moved && Math.hypot(cx - startX, cy - startY) < 4) return;
          const dx = (cx - startX) / scale;
          const dy = (cy - startY) / scale;
          if (!elevatedThisDrag) {
            elevatedThisDrag = true;
            elevateSpatialNode(entry, node.nodeId, nodeEl);
            entry.heldRoutes = new Map(entry.plan.edges.map(edge => [edge.edgeId, edgeGeometryNow(entry.plan, edge)?.route]));
          }
          moved = true;
          setDataAttr(nodeEl, 'dragging', 'data-dragging', 'true');
          node.x = Math.round(origX + dx);
          node.y = Math.round(origY + dy);
          applyBoxGeometry(nodeEl, node);
          entry.draggedPositions.set(node.nodeId, { x: node.x, y: node.y });
          syncResetButtonVisibility(entry);
          const worldPt = resolveClientToWorld(entry, cx, cy, scale);
          const hitChat = resolveChatDropTarget(entry, cx, cy, worldPt);
          activeChatTarget = setChatDropHighlight(activeChatTarget, hitChat);
          if (!hitChat) {
            refreshFrameAndEdges(entry, node.nodeId);
          }
        },
        onFinish: ({ cancelled }) => {
          clearDataAttr(nodeEl, 'dragging', 'data-dragging');
          const dropTarget = activeChatTarget;
          activeChatTarget = setChatDropHighlight(activeChatTarget, null);
          if (moved) suppressNextClick = true;
          if (!cancelled && moved && dropTarget) {
            node.x = origX;
            node.y = origY;
            applyBoxGeometry(nodeEl, node);
            if (hadPriorDragPos && priorDragPos) {
              entry.draggedPositions.set(node.nodeId, priorDragPos);
            } else {
              entry.draggedPositions.delete(node.nodeId);
            }
            if (hadPriorZ && typeof priorZ === 'number') {
              entry.nodeZIndices?.set?.(node.nodeId, priorZ);
              if (nodeEl?.style) nodeEl.style.zIndex = String(priorZ);
            } else {
              entry.nodeZIndices?.delete?.(node.nodeId);
              if (nodeEl?.style) nodeEl.style.zIndex = '';
            }
            refreshFrameAndEdges(entry, node.nodeId, { settle: true });
            syncResetButtonVisibility(entry);
            entry.heldRoutes = null;
            continueInChat(entry.plan.briefId);
          } else if (moved && entries.get(entry.plan.briefId) === entry) {
            // Let go: each line takes the way it would have on a brief opened like this.
            refreshFrameAndEdges(entry, node.nodeId, { settle: true });
          }
          entry.heldRoutes = null;
        },
      });
    };

    nodeEl.addEventListener('pointerdown', ev => beginNodeDrag(ev, 'pointer'));
    nodeEl.addEventListener('mousedown', ev => beginNodeDrag(ev, 'mouse'));
    nodeEl.addEventListener('keydown', ev => {
      if (!ev || ev.target !== nodeEl) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      if (ev.key === ' ' && entry.tour?.active) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      highlightNode(node.nodeId, node.briefId);
      if (isUserNoteCard && ev.key === 'Enter') {
        openEditorForNode?.();
        return;
      }
      if (typeof onNodeFocus === 'function') {
        onNodeFocus({
          briefId: node.briefId,
          node,
          bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
        });
      } else if (typeof onNodeClick === 'function') {
        onNodeClick(node, { briefId: node.briefId, plan: entry.plan });
      }
    });
    nodeEl.addEventListener('click', ev => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      if (isInteractiveDragTarget(ev?.target)) return;
      highlightNode(node.nodeId, node.briefId);
      if (isUserNoteCard) return;
      if (typeof onNodeClick === 'function') {
        onNodeClick(node, { briefId: node.briefId, plan: entry.plan });
      }
    });
    nodeEl.addEventListener('dblclick', ev => {
      if (isInteractiveDragTarget(ev?.target)) return;
      ev?.stopPropagation?.();
      if (nodeDragSession.finish) {
        nodeDragSession.finish({ cancelled: true });
        suppressNextClick = false;
      }
      if (isUserNoteCard) {
        ev?.preventDefault?.();
        highlightNode(node.nodeId, node.briefId);
        openEditorForNode?.();
        return;
      }
      highlightNode(node.nodeId, node.briefId);
      if (typeof onNodeFocus === 'function') {
        onNodeFocus({
          briefId: node.briefId,
          node,
          bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
        });
      }
    });

    return nodeEl;
  }

  function unmountEntryDom(entry) {
    if (!entry) return;
    for (const fn of [...entry.cleanupFns]) {
      try { fn(); } catch {}
    }
    entry.cleanupFns.clear();
    if (entry.tour) {
      if (entry.tour.keydownHandler && typeof doc.removeEventListener === 'function') {
        try { doc.removeEventListener('keydown', entry.tour.keydownHandler); } catch {}
      }
      removeDomNode(entry.tour.hudEl);
      entry.tour = null;
    }
    removeMountedTourHud(entry.plan?.briefId);
    if (activeTourBriefId === entry.plan?.briefId) {
      activeTourBriefId = null;
    }
    removeDomNode(entry.frameEl);
    for (const nodeEl of entry.nodeEls.values()) {
      removeDomNode(nodeEl);
    }
    entry.nodeEls.clear();
    entry.portEls?.clear?.();
    entry.rubberBandBounds = null;
    removeDomNode(entry.svgEl);
    entry.edgeEls.clear();
    entry.labelLayer = null;
  }

  function applyAttachedCardRefsToPlan(plan, attachedCardRefs) {
    if (!plan || !attachedCardRefs || attachedCardRefs.size === 0) return;
    const existingPairs = new Set();
    for (const edge of plan.edges) {
      if (edge.kind === 'card-ref' && edge.fromNodeId && edge.targetCardId) {
        existingPairs.add(`${edge.fromNodeId}=>${edge.targetCardId}`);
      }
    }
    for (const record of attachedCardRefs.values()) {
      const node = plan.nodeById.get(record.nodeId);
      if (!node || !record.targetCardRect) continue;
      if (!Array.isArray(node.cardRefs)) node.cardRefs = [];
      if (!node.cardRefs.some(r => r?.cardId && r.cardId === record.targetCardId)) {
        node.cardRefs.push(record.cardRef);
      }
      if (!node.cardRef) node.cardRef = record.cardRef;
      const pairKey = `${node.nodeId}=>${record.targetCardId}`;
      if (existingPairs.has(pairKey)) continue;
      existingPairs.add(pairKey);
      plan.edges.push(createAdhocCardRefEdge(plan.briefId, node, record));
    }
  }

  function mountPlan(plan, options, {
    draggedPositions = null,
    nodeZIndices = null,
    topNodeZ = null,
    activeNodeIds = null,
    autoEditNodeId = null,
    initialOrigin = null,
    frameOffset = null,
    attachedCardRefs = null,
  } = {}) {
    const resolvedFrameOffset = frameOffset
      ? { dx: Math.round(finiteNum(frameOffset.dx, 0)), dy: Math.round(finiteNum(frameOffset.dy, 0)) }
      : { dx: 0, dy: 0 };
    const resolvedInitialOrigin = initialOrigin
      ? {
          x: Math.round(finiteNum(initialOrigin.x, SPATIAL_BRIEF_DEFAULTS.originX)),
          y: Math.round(finiteNum(initialOrigin.y, SPATIAL_BRIEF_DEFAULTS.originY)),
          hasExplicitX: Boolean(initialOrigin.hasExplicitX),
          hasExplicitY: Boolean(initialOrigin.hasExplicitY),
        }
      : {
          x: Math.round(finiteNum(options?.originX, SPATIAL_BRIEF_DEFAULTS.originX)),
          y: Math.round(finiteNum(options?.originY, SPATIAL_BRIEF_DEFAULTS.originY)),
          hasExplicitX: typeof options?.originX === 'number' && Number.isFinite(options.originX),
          hasExplicitY: typeof options?.originY === 'number' && Number.isFinite(options.originY),
        };

    // Capture clean projected coordinates relative to initialOrigin before overlaying any user-dragged offsets
    const projectedPositions = new Map(
      plan.nodes.map(n => [
        n.nodeId,
        {
          x: Math.round(n.x - resolvedFrameOffset.dx),
          y: Math.round(n.y - resolvedFrameOffset.dy),
        },
      ])
    );

    const preservedAttached = cloneAttachedCardRefsMap(attachedCardRefs);
    if (preservedAttached.size > 0 && Array.isArray(options?.openCanvasCards) && options.openCanvasCards.length > 0) {
      const liveCards = options.openCanvasCards.map(normalizeOpenCanvasCard).filter(Boolean);
      const liveById = new Map(liveCards.map(c => [c.id, c]));
      for (const rec of preservedAttached.values()) {
        const explicitCardId = Boolean(rec.cardRef?.cardId && rec.targetCardId && rec.cardRef.cardId === rec.targetCardId);
        const liveCard = liveById.get(rec.targetCardId)
          || (!explicitCardId && rec.cardRef ? resolveBriefTargetCard(rec.cardRef, liveCards) : null);
        if (liveCard?.geometry) {
          rec.targetCardRect = { ...liveCard.geometry };
        }
      }
    }

    // Overlay preserved user-dragged coordinates when updating in place
    const preservedDrag = draggedPositions || new Map();
    if (preservedDrag.size > 0) {
      let appliedAny = false;
      for (const node of plan.nodes) {
        const saved = preservedDrag.get(node.nodeId);
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
          node.x = saved.x;
          node.y = saved.y;
          appliedAny = true;
        }
      }
      if (appliedAny) {
        plan.frame = computeFrameFromNodes(plan.brief, plan.nodes, {
          originX: plan.frame.x,
          originY: plan.frame.y,
          padTop: plan.frame.padTop ?? SPATIAL_BRIEF_DEFAULTS.padTop,
          padX: plan.frame.padX ?? SPATIAL_BRIEF_DEFAULTS.padX,
          padBottom: plan.frame.padBottom ?? SPATIAL_BRIEF_DEFAULTS.padBottom,
        });
        for (const edge of plan.edges) applyEdgeGeometry(edge, edgeGeometryNow(plan, edge));
      }
    }

    // Re-attach ad-hoc live external card-ref edges after node coordinates settle
    applyAttachedCardRefsToPlan(plan, preservedAttached);

    const preservedNodeZ = new Map();
    let resolvedTopNodeZ = typeof topNodeZ === 'number' && Number.isFinite(topNodeZ)
      ? Math.max(SPATIAL_NODE_BASE_Z, Math.round(topNodeZ))
      : SPATIAL_NODE_BASE_Z;
    if (nodeZIndices && typeof nodeZIndices.entries === 'function') {
      for (const [nid, z] of nodeZIndices.entries()) {
        if (typeof z === 'number' && Number.isFinite(z) && z > SPATIAL_NODE_BASE_Z) {
          const cleanZ = Math.round(z);
          preservedNodeZ.set(nid, cleanZ);
          if (cleanZ > resolvedTopNodeZ) resolvedTopNodeZ = cleanZ;
        }
      }
    }

    const entry = {
      plan,
      frameEl: null,
      headerEl: null,
      resetBtn: null,
      tourBtn: null,
      nodeEls: new Map(),
      noteOpeners: new Map(),
      portEls: new Map(),
      activeEditor: null,
      rubberBandBounds: null,
      svgEl: null,
      labelLayer: null,
      edgeEls: new Map(),
      projectedPositions,
      draggedPositions: new Map(preservedDrag),
      nodeZIndices: preservedNodeZ,
      topNodeZ: resolvedTopNodeZ,
      initialOrigin: resolvedInitialOrigin,
      frameOffset: resolvedFrameOffset,
      attachedCardRefs: preservedAttached,
      tour: null,
      activeNodeIds: new Set(activeNodeIds || []),
      options: mergeSpatialOptions(null, options),
      cleanupFns: new Set(),
    };

    syncCameraPlanRects(entry);

    entry.frameEl = buildFrameEl(entry);
    worldLayer.appendChild(entry.frameEl);

    const svgEl = buildEdgeSvg(entry);
    resolvedEdgeLayer.appendChild(svgEl);

    for (const node of plan.nodes) {
      const nodeEl = buildNodeEl(entry, node);
      const savedZ = entry.nodeZIndices.get(node.nodeId);
      if (typeof savedZ === 'number' && Number.isFinite(savedZ) && nodeEl?.style) {
        nodeEl.style.zIndex = String(savedZ);
      }
      entry.nodeEls.set(node.nodeId, nodeEl);
      syncNodePortState(entry, node.nodeId);
      worldLayer.appendChild(nodeEl);
    }

    entries.set(plan.briefId, entry);
    activeBriefId = plan.briefId;

    let targetAutoEditId = null;
    for (const pendingId of [...pendingAutoEditNodeIds]) {
      if (entry.noteOpeners.has(pendingId)) {
        pendingAutoEditNodeIds.delete(pendingId);
        targetAutoEditId = pendingId;
        break;
      }
    }
    if (
      !targetAutoEditId
      && typeof autoEditNodeId === 'string'
      && autoEditNodeId
      && entry.noteOpeners.has(autoEditNodeId)
      && !autoEditedNodeIds.has(autoEditNodeId)
    ) {
      targetAutoEditId = autoEditNodeId;
    }
    if (targetAutoEditId) {
      const targetNodeEl = entry.nodeEls.get(targetAutoEditId);
      const opener = entry.noteOpeners.get(targetAutoEditId);
      if (targetNodeEl && targetNodeEl.isConnected !== false && typeof opener === 'function') {
        autoEditedNodeIds.add(targetAutoEditId);
        while (autoEditedNodeIds.size > SPATIAL_MAX_AUTO_EDIT_IDS) {
          const oldest = autoEditedNodeIds.values().next().value;
          if (oldest === undefined) break;
          autoEditedNodeIds.delete(oldest);
        }
        opener();
      }
    }
    return entry;
  }

  function openNoteEditor(nodeId, briefId = null, initialDraft = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !nodeId) return null;
    const opener = entry.noteOpeners.get(nodeId);
    return typeof opener === 'function' ? opener(initialDraft) : null;
  }

  function addUserNoteCard(briefId = null, { title = '내 메모', body = '새 메모' } = {}) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) return { ok: false, briefId: targetBriefId || null };

    const brief = entry.plan.brief;
    const currentBlocks = Array.isArray(brief.blocks) ? brief.blocks : [];
    const usedIds = new Set(currentBlocks.map(b => b?.id).filter(Boolean));
    let counter = 1;
    while (usedIds.has(`user-note-${counter}`)) counter += 1;
    const blockId = `user-note-${counter}`;
    const cleanTitle = sanitizeBriefUserNoteText(typeof title === 'string' ? title : '', 120).replace(/\n+/g, ' ').trim() || '내 메모';
    const cleanBody = sanitizeBriefUserNoteText(typeof body === 'string' ? body : '', 600) || '새 메모';
    const newBlock = {
      id: blockId,
      type: 'callout',
      tone: 'tip',
      title: cleanTitle,
      body: cleanBody,
    };
    const nextBlockIndex = currentBlocks.length;
    const newNodeId = `sb-${targetBriefId}-${blockId}`;

    let updatedRes = null;
    if (currentBlocks.length < VISUAL_BRIEF_LIMITS.maxBlocks) {
      pendingAutoEditNodeIds.add(newNodeId);
      while (pendingAutoEditNodeIds.size > SPATIAL_MAX_AUTO_EDIT_IDS) {
        const oldest = pendingAutoEditNodeIds.values().next().value;
        if (oldest === undefined) break;
        pendingAutoEditNodeIds.delete(oldest);
      }
      const nextBrief = {
        ...brief,
        blocks: [...currentBlocks, newBlock],
      };
      updatedRes = update(nextBrief);
    }

    if (typeof onAddUserNote === 'function') {
      onAddUserNote({
        briefId: targetBriefId,
        blockId,
        blockIndex: nextBlockIndex,
        nodeId: newNodeId,
        title: cleanTitle,
        body: cleanBody,
        block: newBlock,
      });
    }

    return {
      ok: true,
      briefId: targetBriefId,
      blockId,
      blockIndex: nextBlockIndex,
      nodeId: newNodeId,
      block: newBlock,
      plan: updatedRes?.plan || entry.plan,
    };
  }

  function removeUserNoteCard(briefId = null, blockId = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    const cleanBlockId = typeof blockId === 'string' ? blockId.trim() : '';
    if (!entry || !isUserNoteBlockId(cleanBlockId)) {
      return { ok: false, briefId: targetBriefId || null, blockId: cleanBlockId || null };
    }
    const brief = entry.plan.brief;
    const currentBlocks = Array.isArray(brief.blocks) ? brief.blocks : [];
    const targetIdx = currentBlocks.findIndex(b => b?.id === cleanBlockId);
    if (targetIdx < 0 || currentBlocks.length <= 1) {
      return { ok: false, briefId: targetBriefId, blockId: cleanBlockId };
    }

    const removedNodeId = `sb-${targetBriefId}-${cleanBlockId}`;
    if (entry.activeEditor && entry.activeEditor.nodeId === removedNodeId) {
      try { entry.activeEditor.teardown?.(); } catch {}
    }
    pendingAutoEditNodeIds.delete(removedNodeId);
    autoEditedNodeIds.delete(removedNodeId);
    entry.draggedPositions.delete(removedNodeId);
    entry.nodeZIndices?.delete?.(removedNodeId);
    entry.activeNodeIds.delete(removedNodeId);
    const removedPrefix = `${removedNodeId}=>`;
    if (entry.attachedCardRefs && entry.attachedCardRefs.size > 0) {
      for (const pairKey of [...entry.attachedCardRefs.keys()]) {
        if (pairKey.startsWith(removedPrefix)) {
          entry.attachedCardRefs.delete(pairKey);
        }
      }
    }
    const persistedForBrief = persistedAttachedCardRefsByBrief.get(targetBriefId);
    if (persistedForBrief && persistedForBrief.size > 0) {
      for (const pairKey of [...persistedForBrief.keys()]) {
        if (pairKey.startsWith(removedPrefix)) {
          persistedForBrief.delete(pairKey);
        }
      }
      if (persistedForBrief.size === 0) {
        persistedAttachedCardRefsByBrief.delete(targetBriefId);
      }
    }

    const nextBlocks = currentBlocks.filter((_, idx) => idx !== targetIdx);
    let nextUserNotes;
    if (Array.isArray(brief.userNotes) && brief.userNotes.length > 0) {
      const kept = [];
      for (const note of brief.userNotes) {
        if (
          note.nodeId === removedNodeId
          || note.blockId === cleanBlockId
          || (!note.nodeId && !note.blockId && note.blockIndex === targetIdx)
        ) {
          continue;
        }
        const copy = { ...note };
        if (Number.isInteger(copy.blockIndex) && copy.blockIndex > targetIdx) {
          copy.blockIndex -= 1;
        }
        kept.push(copy);
      }
      nextUserNotes = normalizeBriefUserNotes(kept);
    }

    const nextBrief = {
      ...brief,
      blocks: nextBlocks,
    };
    if (nextUserNotes && nextUserNotes.length > 0) {
      nextBrief.userNotes = nextUserNotes;
    } else {
      delete nextBrief.userNotes;
    }

    const updatedRes = update(nextBrief);

    if (typeof onRemoveUserNoteCard === 'function') {
      onRemoveUserNoteCard({
        briefId: targetBriefId,
        blockId: cleanBlockId,
        nodeId: removedNodeId,
      });
    }

    return {
      ok: true,
      briefId: targetBriefId,
      blockId: cleanBlockId,
      nodeId: removedNodeId,
      plan: updatedRes?.plan || entry.plan,
    };
  }

  function expand(brief, options = {}) {
    const safeOptions = isPlainObject(options) ? options : {};
    const requestedAutoEditNodeId = typeof safeOptions.autoEditNodeId === 'string' && safeOptions.autoEditNodeId.trim()
      ? safeOptions.autoEditNodeId.trim()
      : null;
    const plan = projectBriefToSpatialPlan(brief, safeOptions);
    const existing = entries.get(plan.briefId);
    if (existing) {
      syncPersistedAttachedCardRefs(plan.briefId, existing.attachedCardRefs);
      unmountEntryDom(existing);
      entries.delete(plan.briefId);
    }
    const restoredAttached = persistedAttachedCardRefsByBrief.get(plan.briefId) || null;
    const entry = mountPlan(plan, safeOptions, {
      autoEditNodeId: requestedAutoEditNodeId,
      attachedCardRefs: restoredAttached,
    });
    syncPersistedAttachedCardRefs(plan.briefId, entry.attachedCardRefs);
    return {
      ok: true,
      briefId: plan.briefId,
      plan: entry.plan,
      frameEl: entry.frameEl,
      svgEl: entry.svgEl,
      nodeEls: [...entry.nodeEls.values()],
    };
  }

  function update(brief, options = {}) {
    const safeOptions = isPlainObject(options) ? options : {};
    const lookupId = cleanText(safeReadProp(brief, 'id'), 96);
    const existing = lookupId ? entries.get(lookupId) : null;
    if (!existing) {
      return expand(brief, safeOptions);
    }
    const requestedAutoEditNodeId = typeof safeOptions.autoEditNodeId === 'string' && safeOptions.autoEditNodeId.trim()
      ? safeOptions.autoEditNodeId.trim()
      : null;
    const hasExplicitOriginOverride = (typeof safeOptions.originX === 'number' && Number.isFinite(safeOptions.originX))
      || (typeof safeOptions.originY === 'number' && Number.isFinite(safeOptions.originY));
    const mergedOptions = mergeSpatialOptions(existing.options, safeOptions);
    const plan = projectBriefToSpatialPlan(brief, mergedOptions);
    const preservedDrag = new Map(existing.draggedPositions);
    const preservedNodeZ = new Map(existing.nodeZIndices || []);
    const preservedTopNodeZ = existing.topNodeZ;
    const preservedActive = new Set(existing.activeNodeIds);
    const preservedAttached = new Map(existing.attachedCardRefs);
    const preservedInitialOrigin = hasExplicitOriginOverride
      ? {
          x: Math.round(finiteNum(mergedOptions.originX, SPATIAL_BRIEF_DEFAULTS.originX)),
          y: Math.round(finiteNum(mergedOptions.originY, SPATIAL_BRIEF_DEFAULTS.originY)),
          hasExplicitX: typeof mergedOptions.originX === 'number' && Number.isFinite(mergedOptions.originX),
          hasExplicitY: typeof mergedOptions.originY === 'number' && Number.isFinite(mergedOptions.originY),
        }
      : { ...existing.initialOrigin };
    const preservedFrameOffset = hasExplicitOriginOverride
      ? { dx: 0, dy: 0 }
      : { ...existing.frameOffset };
    const preservedTour = existing.tour?.active
      ? {
          stepIndex: existing.tour.stepIndex,
          nodeId: existing.tour.stops[existing.tour.stepIndex]?.nodeId || null,
        }
      : null;
    const preservedEditor = existing.activeEditor
      ? {
          nodeId: existing.activeEditor.nodeId,
          draft: typeof existing.activeEditor.textarea?.value === 'string'
            ? existing.activeEditor.textarea.value
            : '',
        }
      : null;
    unmountEntryDom(existing);
    entries.delete(existing.plan.briefId);
    if (plan.briefId !== existing.plan.briefId) {
      entries.delete(plan.briefId);
    }
    const entry = mountPlan(plan, mergedOptions, {
      draggedPositions: preservedDrag,
      nodeZIndices: preservedNodeZ,
      topNodeZ: preservedTopNodeZ,
      activeNodeIds: preservedActive,
      autoEditNodeId: requestedAutoEditNodeId,
      initialOrigin: preservedInitialOrigin,
      frameOffset: preservedFrameOffset,
      attachedCardRefs: preservedAttached,
    });
    if (preservedTour) {
      const nextStops = buildTourStops(entry);
      let nextStepIdx = Math.min(Math.max(0, preservedTour.stepIndex), Math.max(0, nextStops.length - 1));
      if (preservedTour.nodeId) {
        const matchedIdx = nextStops.findIndex(s => s.nodeId === preservedTour.nodeId);
        if (matchedIdx >= 0) nextStepIdx = matchedIdx;
      }
      startTour(plan.briefId, { stepIndex: nextStepIdx, silent: true });
    }
    if (preservedEditor && !entry.activeEditor && entry.noteOpeners.has(preservedEditor.nodeId)) {
      entry.noteOpeners.get(preservedEditor.nodeId)(preservedEditor.draft);
    }
    return {
      ok: true,
      updated: true,
      briefId: plan.briefId,
      plan: entry.plan,
      frameEl: entry.frameEl,
      svgEl: entry.svgEl,
      nodeEls: [...entry.nodeEls.values()],
    };
  }

  function moveFrame(briefId = null, dx = 0, dy = 0) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) {
      return { ok: false, briefId: targetBriefId || null, dx: 0, dy: 0, frameBounds: null };
    }
    const intDx = Math.round(finiteNum(dx, 0));
    const intDy = Math.round(finiteNum(dy, 0));
    translateFrameEntry(entry, intDx, intDy);
    return {
      ok: true,
      briefId: entry.plan.briefId,
      dx: intDx,
      dy: intDy,
      frameOffset: { ...entry.frameOffset },
      frameBounds: {
        x: entry.plan.frame.x,
        y: entry.plan.frame.y,
        width: entry.plan.frame.width,
        height: entry.plan.frame.height,
      },
    };
  }

  function resetLayout(briefId = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) {
      return { ok: false, reset: false, briefId: targetBriefId || null };
    }
    entry.draggedPositions.clear();
    entry.nodeZIndices?.clear?.();
    entry.topNodeZ = SPATIAL_NODE_BASE_Z;
    entry.frameOffset = { dx: 0, dy: 0 };
    if (entry.initialOrigin) {
      if (entry.initialOrigin.hasExplicitX) entry.options.originX = entry.initialOrigin.x;
      else delete entry.options.originX;
      if (entry.initialOrigin.hasExplicitY) entry.options.originY = entry.initialOrigin.y;
      else delete entry.options.originY;
      entry.plan.frame.x = entry.initialOrigin.x;
      entry.plan.frame.y = entry.initialOrigin.y;
    }
    for (const node of entry.plan.nodes) {
      const base = entry.projectedPositions?.get(node.nodeId);
      if (base && Number.isFinite(base.x) && Number.isFinite(base.y)) {
        node.x = base.x;
        node.y = base.y;
      }
      const nodeEl = entry.nodeEls.get(node.nodeId);
      if (nodeEl) {
        applyBoxGeometry(nodeEl, node);
        if (nodeEl.style) nodeEl.style.zIndex = '';
      }
    }
    refreshFrameAndEdges(entry, null);
    syncResetButtonVisibility(entry);
    const frameBounds = {
      x: entry.plan.frame.x,
      y: entry.plan.frame.y,
      width: entry.plan.frame.width,
      height: entry.plan.frame.height,
    };
    if (typeof onLayoutReset === 'function') {
      onLayoutReset(entry.plan.briefId, { briefId: entry.plan.briefId, frameBounds });
    }
    return {
      ok: true,
      reset: true,
      briefId: entry.plan.briefId,
      frameBounds,
    };
  }

  function buildTourStops(entry) {
    const { frame, nodes, briefId } = entry.plan;
    const overviewStop = {
      index: 0,
      kind: 'overview',
      id: `tour-overview-${briefId}`,
      nodeId: null,
      title: '전체 조망',
      label: '전체 조망',
      zoomHint: finiteNum(entry.plan.cameraPlan?.overview?.zoomHint, nodes.length >= 6 ? 0.58 : 0.72),
      bounds: { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
    };
    const orderedNodes = orderNodesInVisualReadingOrder(nodes);
    const nodeStops = orderedNodes.map((node, i) => ({
      index: i + 1,
      kind: 'node',
      id: `tour-node-${node.nodeId}`,
      nodeId: node.nodeId,
      blockId: node.blockId,
      blockIndex: node.blockIndex,
      blockType: node.blockType,
      title: node.title,
      label: node.title,
      zoomHint: finiteNum(node.zoomHint, node.blockType === 'hero' ? 0.92 : 1.0),
      bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
    }));
    return [overviewStop, ...nodeStops];
  }

  function resolveLiveTourStop(entry, stop) {
    if (!entry || !stop) return null;
    if (stop.kind === 'overview') {
      const f = entry.plan.frame;
      return {
        ...stop,
        bounds: { x: f.x, y: f.y, width: f.width, height: f.height },
      };
    }
    const liveNode = entry.plan.nodeById.get(stop.nodeId);
    if (!liveNode) return { ...stop, bounds: { ...stop.bounds } };
    return {
      ...stop,
      title: liveNode.title,
      label: liveNode.title,
      zoomHint: finiteNum(liveNode.zoomHint, stop.zoomHint),
      bounds: { x: liveNode.x, y: liveNode.y, width: liveNode.width, height: liveNode.height },
    };
  }

  function formatTourState(entry, fallbackBriefId = null) {
    if (!entry || !entry.tour || !entry.tour.active) {
      return {
        active: false,
        suspended: false,
        briefId: entry?.plan?.briefId || fallbackBriefId || null,
        stepIndex: -1,
        totalSteps: 0,
        currentStop: null,
        stops: [],
      };
    }
    const stops = entry.tour.stops.map(s => resolveLiveTourStop(entry, s));
    const currentStop = stops[entry.tour.stepIndex] || null;
    return {
      active: true,
      suspended: Boolean(entry.tour.suspended),
      briefId: entry.plan.briefId,
      stepIndex: entry.tour.stepIndex,
      totalSteps: stops.length,
      currentStop,
      stops,
    };
  }

  function syncTourDomAndCallbacks(entry, { silent = false } = {}) {
    const tour = entry?.tour;
    if (!tour || !tour.active) return;
    const total = tour.stops.length;
    const idx = Math.max(0, Math.min(total - 1, tour.stepIndex));
    tour.stepIndex = idx;
    const stop = resolveLiveTourStop(entry, tour.stops[idx]);

    setDataAttr(entry.frameEl, 'tourActive', 'data-tour-active', 'true');
    if (entry.svgEl) setDataAttr(entry.svgEl, 'tourBriefActive', 'data-tour-brief-active', 'true');
    for (const nodeEl of entry.nodeEls.values()) {
      setDataAttr(nodeEl, 'tourBriefActive', 'data-tour-brief-active', 'true');
    }
    if (entry.tourBtn) {
      entry.tourBtn.setAttribute('aria-pressed', 'true');
      entry.tourBtn.setAttribute('title', '공간 흐름 투어 종료');
      entry.tourBtn.setAttribute('aria-label', '공간 흐름 투어 종료');
    }

    if (stop.kind === 'overview') {
      clearTourNodeAttrs(entry);
    } else {
      for (const [nodeId, nodeEl] of entry.nodeEls.entries()) {
        if (nodeId === stop.nodeId) {
          setDataAttr(nodeEl, 'tourActive', 'data-tour-active', 'true');
          clearDataAttr(nodeEl, 'tourDim', 'data-tour-dim');
        } else {
          clearDataAttr(nodeEl, 'tourActive', 'data-tour-active');
          setDataAttr(nodeEl, 'tourDim', 'data-tour-dim', 'true');
        }
      }
      highlightNode(stop.nodeId, entry.plan.briefId);
    }

    if (tour.labelEl) {
      const displayTitle = stop.kind === 'overview' ? '전체 조망' : stop.title;
      tour.labelEl.textContent = `${displayTitle} · ${idx + 1} / ${total}`;
    }
    if (tour.prevBtn) {
      tour.prevBtn.disabled = idx <= 0;
      if (idx <= 0) tour.prevBtn.setAttribute('disabled', '');
      else tour.prevBtn.removeAttribute?.('disabled');
    }
    if (tour.nextBtn) {
      tour.nextBtn.disabled = idx >= total - 1;
      if (idx >= total - 1) tour.nextBtn.setAttribute('disabled', '');
      else tour.nextBtn.removeAttribute?.('disabled');
    }

    if (silent) return;
    if (stop.kind === 'overview') {
      if (typeof onFrameOverview === 'function') {
        onFrameOverview({
          briefId: entry.plan.briefId,
          frameBounds: { ...stop.bounds },
          zoomHint: stop.zoomHint,
          tourStepIndex: idx,
          totalTourSteps: total,
          fromTour: true,
        });
      }
    } else {
      const liveNode = entry.plan.nodeById.get(stop.nodeId);
      if (liveNode && typeof onNodeFocus === 'function') {
        onNodeFocus({
          briefId: entry.plan.briefId,
          node: liveNode,
          bounds: { ...stop.bounds },
          zoomHint: stop.zoomHint,
          tourStepIndex: idx,
          totalTourSteps: total,
          fromTour: true,
        });
      }
    }
  }

  function suspendTour(briefId = null) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !entry.tour || !entry.tour.active) {
      return {
        ok: false,
        suspended: false,
        ...formatTourState(entry, targetBriefId),
      };
    }
    if (entry.tour.suspended) {
      return {
        ok: true,
        suspended: true,
        ...formatTourState(entry, targetBriefId),
      };
    }
    entry.tour.suspended = true;
    if (entry.tour.hudEl) {
      entry.tour.hudEl.hidden = true;
      setDataAttr(entry.tour.hudEl, 'tourSuspended', 'data-tour-suspended', 'true');
    }
    return {
      ok: true,
      suspended: true,
      ...formatTourState(entry, targetBriefId),
    };
  }

  function resumeTour(briefId = null, { reframe = true } = {}) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !entry.tour || !entry.tour.active || !entry.tour.suspended) {
      return {
        ok: false,
        resumed: false,
        ...formatTourState(entry, targetBriefId),
      };
    }
    entry.tour.suspended = false;
    if (entry.tour.hudEl) {
      entry.tour.hudEl.hidden = false;
      clearDataAttr(entry.tour.hudEl, 'tourSuspended', 'data-tour-suspended');
    }
    syncTourDomAndCallbacks(entry, { silent: !reframe });
    return {
      ok: true,
      resumed: true,
      ...formatTourState(entry, targetBriefId),
    };
  }

  function stopTour(briefId = null) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !entry.tour) {
      removeMountedTourHud(targetBriefId);
      return {
        ok: false,
        stopped: false,
        ...formatTourState(entry, targetBriefId),
      };
    }
    const tour = entry.tour;
    entry.tour = null;
    if (activeTourBriefId === entry.plan.briefId) {
      activeTourBriefId = null;
    }
    if (tour.keydownHandler && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('keydown', tour.keydownHandler);
    }
    if (tour.teardown) {
      entry.cleanupFns.delete(tour.teardown);
    }
    removeDomNode(tour.hudEl);
    removeMountedTourHud(entry.plan.briefId);
    clearDataAttr(entry.frameEl, 'tourActive', 'data-tour-active');
    if (entry.svgEl) clearDataAttr(entry.svgEl, 'tourBriefActive', 'data-tour-brief-active');
    for (const nodeEl of entry.nodeEls.values()) {
      clearDataAttr(nodeEl, 'tourBriefActive', 'data-tour-brief-active');
    }
    if (entry.tourBtn) {
      entry.tourBtn.setAttribute('aria-pressed', 'false');
      entry.tourBtn.setAttribute('title', '공간 흐름 투어 시작');
      entry.tourBtn.setAttribute('aria-label', '공간 흐름 투어 시작');
    }
    clearTourNodeAttrs(entry);
    return {
      ok: true,
      stopped: true,
      ...formatTourState(entry, targetBriefId),
    };
  }

  function startTour(briefId = null, options = {}) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) {
      return { ok: false, ...formatTourState(null, targetBriefId) };
    }
    if (activeTourBriefId && activeTourBriefId !== entry.plan.briefId) {
      stopTour(activeTourBriefId);
    }
    if (entry.tour?.active) {
      stopTour(entry.plan.briefId);
    }

    const stops = buildTourStops(entry);
    const startIndex = Math.max(
      0,
      Math.min(stops.length - 1, Math.round(finiteNum(options?.stepIndex, 0)))
    );

    const stopDragProp = ev => ev?.stopPropagation?.();
    const labelEl = createHtmlEl(doc, 'span', {
      className: 'egd-brief-spatial-tour-label',
      data: { testid: 'spatial-brief-tour-label' },
      text: '',
    });
    const prevBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-tour-nav-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'tour-prev',
        'data-no-spatial-drag': 'true',
        'aria-label': '이전 단계',
      },
      data: {
        testid: 'spatial-brief-tour-prev',
        spatialAction: 'tour-prev',
        noSpatialDrag: 'true',
      },
      text: '이전',
    });
    const nextBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-tour-nav-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'tour-next',
        'data-no-spatial-drag': 'true',
        'aria-label': '다음 단계',
      },
      data: {
        testid: 'spatial-brief-tour-next',
        spatialAction: 'tour-next',
        noSpatialDrag: 'true',
      },
      text: '다음',
    });
    const stopBtn = createHtmlEl(doc, 'button', {
      className: 'egd-brief-spatial-tour-stop-btn',
      attrs: {
        type: 'button',
        'data-spatial-action': 'tour-stop',
        'data-no-spatial-drag': 'true',
        'aria-label': '발표 종료',
      },
      data: {
        testid: 'spatial-brief-tour-stop',
        spatialAction: 'tour-stop',
        noSpatialDrag: 'true',
      },
      text: '종료',
    });

    wireNoDragButton(prevBtn, () => prevTourStep(entry.plan.briefId), { preventDefault: true, stopDblClick: true });
    wireNoDragButton(nextBtn, () => nextTourStep(entry.plan.briefId), { preventDefault: true, stopDblClick: true });
    wireNoDragButton(stopBtn, () => stopTour(entry.plan.briefId), { preventDefault: true, stopDblClick: true });

    const controlsEl = createHtmlEl(doc, 'div', {
      className: 'egd-brief-spatial-tour-controls',
    }, [prevBtn, nextBtn, stopBtn]);

    const hudEl = createHtmlEl(doc, 'div', {
      className: 'egd-brief-spatial-tour-hud',
      attrs: {
        role: 'toolbar',
        'aria-label': '공간 흐름 투어 컨트롤',
        'data-no-spatial-drag': 'true',
      },
      data: {
        testid: 'spatial-brief-tour-hud',
        noSpatialDrag: 'true',
        briefId: entry.plan.briefId,
      },
    }, [labelEl, controlsEl]);
    hudEl.addEventListener('pointerdown', stopDragProp);
    hudEl.addEventListener('mousedown', stopDragProp);
    hudEl.addEventListener('dblclick', stopDragProp);
    removeMountedTourHud(entry.plan.briefId);
    const hudHost = resolveTourHudHost(entry);
    hudHost?.appendChild(hudEl);
    mountedTourHuds.set(entry.plan.briefId, hudEl);

    const onTourKeydown = ev => {
      if (!ev || !entry.tour?.active || entry.tour.suspended) return;
      if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      if (isEditableElement(ev.target) || isEditableElement(doc?.activeElement)) return;
      const isSpace = ev.key === ' ' || ev.code === 'Space';
      if (isSpace && String(ev.target?.tagName || '').toUpperCase() === 'BUTTON') return;
      if (ev.key === 'ArrowRight' || isSpace) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        nextTourStep(entry.plan.briefId);
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        prevTourStep(entry.plan.briefId);
      } else if (ev.key === 'Escape') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        stopTour(entry.plan.briefId);
      }
    };

    const teardownTour = () => {
      stopTour(entry.plan.briefId);
    };

    entry.tour = {
      active: true,
      suspended: false,
      stepIndex: startIndex,
      stops,
      hudEl,
      labelEl,
      prevBtn,
      nextBtn,
      stopBtn,
      keydownHandler: onTourKeydown,
      teardown: teardownTour,
    };
    activeTourBriefId = entry.plan.briefId;
    entry.cleanupFns.add(teardownTour);
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', onTourKeydown);
    }

    syncTourDomAndCallbacks(entry, { silent: Boolean(options?.silent) });
    return {
      ok: true,
      ...formatTourState(entry, entry.plan.briefId),
    };
  }

  function nextTourStep(briefId = null) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !entry.tour?.active) {
      return { ok: false, ...formatTourState(entry, targetBriefId) };
    }
    const maxIdx = entry.tour.stops.length - 1;
    if (entry.tour.stepIndex < maxIdx) {
      entry.tour.stepIndex += 1;
      syncTourDomAndCallbacks(entry);
    }
    return { ok: true, ...formatTourState(entry, entry.plan.briefId) };
  }

  function prevTourStep(briefId = null) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry || !entry.tour?.active) {
      return { ok: false, ...formatTourState(entry, targetBriefId) };
    }
    if (entry.tour.stepIndex > 0) {
      entry.tour.stepIndex -= 1;
      syncTourDomAndCallbacks(entry);
    }
    return { ok: true, ...formatTourState(entry, entry.plan.briefId) };
  }

  function getTourState(briefId = null) {
    const targetBriefId = briefId || activeTourBriefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    return formatTourState(entry, targetBriefId);
  }

  function attachExternalCardRef(briefId = null, nodeId = null, cardDescriptor = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    const cleanNodeKey = typeof nodeId === 'string' ? nodeId.trim() : '';
    if (!entry || !cleanNodeKey || !isPlainObject(cardDescriptor)) {
      return { ok: false, briefId: targetBriefId || null, nodeId: cleanNodeKey || null, edge: null };
    }

    const node = resolveEntryNodeByKey(entry, cleanNodeKey);
    if (!node) {
      return { ok: false, briefId: entry.plan.briefId, nodeId: cleanNodeKey, edge: null };
    }

    const normalized = normalizeOpenCanvasCard(cardDescriptor);
    if (!normalized) {
      return { ok: false, briefId: entry.plan.briefId, nodeId: node.nodeId, edge: null };
    }

    const label = cleanText(
      cardDescriptor.label ?? cardDescriptor.title ?? normalized.title ?? normalized.id,
      48
    );
    const cardRef = {
      label: label || normalized.id,
      cardId: normalized.id,
      ...(normalized.cardType ? { cardType: normalized.cardType } : {}),
      ...(normalized.title ? { titleMatch: normalized.title } : {}),
      ...(normalized.subjectId ? { subjectId: normalized.subjectId } : {}),
      emphasis: 'spotlight',
    };

    let targetGeometry = normalized.geometry;
    if (!targetGeometry && Array.isArray(entry.options?.openCanvasCards)) {
      const openCards = entry.options.openCanvasCards.map(normalizeOpenCanvasCard).filter(Boolean);
      const matched = typeof cardRef?.cardId === 'string' && cardRef.cardId
        ? openCards.find(c => c?.id === cardRef.cardId) || null
        : resolveBriefTargetCard(cardRef, openCards);
      if (matched?.geometry) targetGeometry = { ...matched.geometry };
    }
    if (!targetGeometry) {
      return { ok: false, briefId: entry.plan.briefId, nodeId: node.nodeId, edge: null };
    }

    if (!Array.isArray(node.cardRefs)) node.cardRefs = [];
    const existingRefIdx = node.cardRefs.findIndex(r => r?.cardId && r.cardId === normalized.id);
    if (existingRefIdx >= 0) node.cardRefs[existingRefIdx] = cardRef;
    else node.cardRefs.push(cardRef);
    if (!node.cardRef) node.cardRef = cardRef;

    const pairKey = `${node.nodeId}=>${normalized.id}`;
    const record = {
      nodeId: node.nodeId,
      targetCardId: normalized.id,
      targetCardTitle: normalized.title || normalized.id,
      targetCardRect: { ...targetGeometry },
      cardRef,
      label: label || normalized.title || normalized.id,
    };
    entry.attachedCardRefs.set(pairKey, record);
    syncPersistedAttachedCardRefs(entry.plan.briefId, entry.attachedCardRefs);

    let edge = entry.plan.edges.find(
      e => e.kind === 'card-ref' && e.fromNodeId === node.nodeId && e.targetCardId === normalized.id
    ) || null;

    if (edge) {
      edge.targetCardTitle = record.targetCardTitle;
      edge.targetCardRect = { ...targetGeometry };
      edge.cardRef = cardRef;
      edge.label = cleanText(record.label, 48);
      if (!entry.edgeEls.has(edge.edgeId)) {
        applyEdgeGeometry(edge, computeSpatialEdgePath(node, targetGeometry, 'card-ref'));
        mountSingleEdgeInSvg(entry, edge);
      } else {
        updateEdgeGeometryInDom(entry, edge);
        syncEdgeLabelPills(entry);
      }
    } else {
      edge = createAdhocCardRefEdge(entry.plan.briefId, node, record);
      entry.plan.edges.push(edge);
      mountSingleEdgeInSvg(entry, edge);
    }

    syncSvgCanvasBox(entry);
    syncNodePortState(entry, node.nodeId);
    syncNodeCardRefBtn(entry, node);
    return {
      ok: true,
      briefId: entry.plan.briefId,
      nodeId: node.nodeId,
      targetCardId: normalized.id,
      edgeId: edge.edgeId,
      edge,
    };
  }

  function detachExternalCardRef(briefId = null, nodeId = null, targetCardId = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    const cleanNodeKey = typeof nodeId === 'string' ? nodeId.trim() : '';
    const cleanTargetId = typeof targetCardId === 'string' ? targetCardId.trim() : '';
    if (!entry || !cleanNodeKey || !cleanTargetId) {
      return { ok: false, detached: false, briefId: targetBriefId || null, nodeId: cleanNodeKey || null, targetCardId: cleanTargetId || null };
    }

    const node = resolveEntryNodeByKey(entry, cleanNodeKey);
    if (!node) {
      return { ok: false, detached: false, briefId: entry.plan.briefId, nodeId: cleanNodeKey, targetCardId: cleanTargetId };
    }

    const pairKey = `${node.nodeId}=>${cleanTargetId}`;
    const hadAttached = entry.attachedCardRefs?.delete(pairKey) === true;
    syncPersistedAttachedCardRefs(entry.plan.briefId, entry.attachedCardRefs);

    const removedEdgeIds = [];
    const keptEdges = [];
    for (const edge of entry.plan.edges) {
      if (edge.kind === 'card-ref' && edge.fromNodeId === node.nodeId && edge.targetCardId === cleanTargetId) {
        removedEdgeIds.push(edge.edgeId);
        const domRef = entry.edgeEls.get(edge.edgeId);
        if (domRef) {
          unmountEdgeLabelPill(domRef);
          removeDomNode(domRef.g);
          entry.edgeEls.delete(edge.edgeId);
        }
      } else {
        keptEdges.push(edge);
      }
    }
    entry.plan.edges = keptEdges;

    if (Array.isArray(node.cardRefs)) {
      node.cardRefs = node.cardRefs.filter(r => r?.cardId !== cleanTargetId);
      if (node.cardRef?.cardId === cleanTargetId) {
        node.cardRef = node.cardRefs[0] || null;
      }
    } else if (node.cardRef?.cardId === cleanTargetId) {
      node.cardRef = null;
    }

    const detached = hadAttached || removedEdgeIds.length > 0;
    if (detached) {
      syncEdgeLabelPills(entry);
      syncSvgCanvasBox(entry);
      syncNodePortState(entry, node.nodeId);
      syncNodeCardRefBtn(entry, node);
    }

    return {
      ok: detached,
      detached,
      briefId: entry.plan.briefId,
      nodeId: node.nodeId,
      targetCardId: cleanTargetId,
      removedEdgeIds,
    };
  }

  function continueInChat(briefId = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) {
      return { ok: false, briefId: targetBriefId || null, prompt: '' };
    }
    if (entry.activeEditor && typeof entry.activeEditor.commitAndClose === 'function') {
      try { entry.activeEditor.commitAndClose(); } catch {}
    }
    const prompt = buildSpatialBriefChatPrompt(entry.plan.brief);
    let forwarded = false;
    if (typeof onContinueInChat === 'function') {
      try {
        forwarded = onContinueInChat(entry.plan.brief, prompt) !== false;
      } catch {
        forwarded = false;
      }
    }
    return {
      ok: forwarded,
      briefId: entry.plan.briefId,
      prompt,
    };
  }

  function highlightNode(nodeIdOrBlockIndex, briefId = null) {
    const targetBriefId = briefId || activeBriefId;
    const entry = targetBriefId ? entries.get(targetBriefId) : null;
    if (!entry) return { ok: false, activeNodeIds: [] };

    const isNumericIndex = typeof nodeIdOrBlockIndex === 'number'
      || (typeof nodeIdOrBlockIndex === 'string' && /^\d+$/.test(nodeIdOrBlockIndex.trim()));
    const numericVal = isNumericIndex ? Number(nodeIdOrBlockIndex) : -1;
    const keyStr = typeof nodeIdOrBlockIndex === 'string' ? nodeIdOrBlockIndex.trim() : '';

    const matchedIds = new Set();
    for (const node of entry.plan.nodes) {
      const match = (keyStr && (node.nodeId === keyStr || node.blockId === keyStr || node.flowNodeId === keyStr))
        || (isNumericIndex && node.blockIndex === numericVal);
      if (match) matchedIds.add(node.nodeId);
    }

    entry.activeNodeIds = matchedIds;
    for (const [nodeId, nodeEl] of entry.nodeEls.entries()) {
      const active = matchedIds.has(nodeId);
      if (nodeEl.dataset) nodeEl.dataset.spatialActive = active ? 'true' : 'false';
      nodeEl.setAttribute('data-spatial-active', active ? 'true' : 'false');
    }

    return { ok: matchedIds.size > 0, activeNodeIds: [...matchedIds] };
  }

  function refreshCardEdges(openCanvasCards = [], briefId = null) {
    const targetEntries = resolveTargetEntries(briefId);
    if (targetEntries.length === 0) return false;
    const normalizedCards = (Array.isArray(openCanvasCards) ? openCanvasCards : [])
      .map(normalizeOpenCanvasCard)
      .filter(Boolean);
    const cardById = new Map(normalizedCards.map(c => [c.id, c]));
    let anyChanged = false;
    for (const entry of targetEntries) {
      let entryChanged = false;
      for (const edge of entry.plan.edges) {
        if (edge.kind !== 'card-ref') continue;
        const explicitCardId = Boolean(edge.cardRef?.cardId && edge.targetCardId && edge.cardRef.cardId === edge.targetCardId);
        const liveCard = cardById.get(edge.targetCardId)
          || (!explicitCardId && edge.cardRef ? resolveBriefTargetCard(edge.cardRef, normalizedCards) : null);
        if (!liveCard?.geometry) continue;
        if (liveCard.id && liveCard.id !== edge.targetCardId) {
          const prevKey = `${edge.fromNodeId}=>${edge.targetCardId}`;
          const nextKey = `${edge.fromNodeId}=>${liveCard.id}`;
          if (entry.attachedCardRefs?.has(prevKey)) {
            const rec = entry.attachedCardRefs.get(prevKey);
            entry.attachedCardRefs.delete(prevKey);
            rec.targetCardId = liveCard.id;
            entry.attachedCardRefs.set(nextKey, rec);
          }
          edge.targetCardId = liveCard.id;
          entry.edgeEls.get(edge.edgeId)?.g?.setAttribute?.('data-target-card-id', liveCard.id);
          entryChanged = true;
        }
        const prev = edge.targetCardRect;
        const next = liveCard.geometry;
        const sameRect = prev
          && prev.x === next.x
          && prev.y === next.y
          && prev.width === next.width
          && prev.height === next.height;
        if (!sameRect) {
          edge.targetCardRect = { ...next };
          const attachKey = `${edge.fromNodeId}=>${edge.targetCardId}`;
          if (entry.attachedCardRefs?.has(attachKey)) {
            entry.attachedCardRefs.get(attachKey).targetCardRect = { ...next };
          }
          updateEdgeGeometryInDom(entry, edge);
          entryChanged = true;
        }
      }
      if (entryChanged) {
        syncPersistedAttachedCardRefs(entry.plan.briefId, entry.attachedCardRefs);
        syncEdgeLabelPills(entry);
        syncSvgCanvasBox(entry);
        anyChanged = true;
      }
    }
    return anyChanged;
  }

  function syncExternalCards(openCanvasCards = [], briefId = null) {
    const targetEntries = resolveTargetEntries(briefId);
    if (targetEntries.length === 0) return false;
    const rawList = Array.isArray(openCanvasCards) ? openCanvasCards : [];
    const normalizedCards = rawList.map(normalizeOpenCanvasCard).filter(Boolean);
    const cardById = new Map(normalizedCards.map(c => [c.id, c]));

    let anyAdded = false;
    for (const entry of targetEntries) {
      entry.options.openCanvasCards = rawList;
      if (entry.attachedCardRefs && entry.attachedCardRefs.size > 0) {
        for (const rec of entry.attachedCardRefs.values()) {
          const explicitCardId = Boolean(rec.cardRef?.cardId && rec.targetCardId && rec.cardRef.cardId === rec.targetCardId);
          const liveCard = cardById.get(rec.targetCardId)
            || (!explicitCardId && rec.cardRef ? resolveBriefTargetCard(rec.cardRef, normalizedCards) : null);
          if (liveCard?.geometry) {
            rec.targetCardRect = { ...liveCard.geometry };
          }
          const exists = entry.plan.edges.some(
            e => e.kind === 'card-ref' && e.fromNodeId === rec.nodeId && e.targetCardId === rec.targetCardId
          );
          if (!exists && rec.targetCardRect) {
            const node = entry.plan.nodeById.get(rec.nodeId);
            if (node) {
              const edge = createAdhocCardRefEdge(entry.plan.briefId, node, rec);
              entry.plan.edges.push(edge);
              mountSingleEdgeInSvg(entry, edge);
              syncSvgCanvasBox(entry);
              anyAdded = true;
            }
          }
        }
      }
    }

    const refreshed = refreshCardEdges(rawList, briefId);
    return refreshed || anyAdded;
  }

  function collapse(briefId = null) {
    const targetId = briefId || activeBriefId;
    if (!targetId || !entries.has(targetId)) {
      return { collapsed: false, briefId: targetId || null };
    }
    const entry = entries.get(targetId);
    syncPersistedAttachedCardRefs(targetId, entry.attachedCardRefs);
    unmountEntryDom(entry);
    entries.delete(targetId);
    if (activeBriefId === targetId) {
      const remaining = [...entries.keys()];
      activeBriefId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
    }
    return { collapsed: true, briefId: targetId };
  }

  function clear() {
    const collapsedIds = [...entries.keys()];
    for (const id of collapsedIds) {
      collapse(id);
    }
    for (const hudEl of mountedTourHuds.values()) {
      removeDomNode(hudEl);
    }
    mountedTourHuds.clear();
    persistedAttachedCardRefsByBrief.clear();
    activeBriefId = null;
    activeTourBriefId = null;
    return { collapsedIds };
  }

  function dispose() {
    const res = clear();
    pendingAutoEditNodeIds.clear();
    autoEditedNodeIds.clear();
    return { disposed: true, collapsedIds: res.collapsedIds };
  }

  function getState() {
    const expandedBriefIds = [...entries.keys()];
    const nodesByBrief = {};
    const frameBounds = {};
    for (const [id, entry] of entries.entries()) {
      const nodeSummaries = entry.plan.nodes.map(n => ({
        nodeId: n.nodeId,
        blockIndex: n.blockIndex,
        blockId: n.blockId,
        blockType: n.blockType,
        title: n.title,
        x: n.x,
        y: n.y,
        width: n.width,
        height: n.height,
        active: entry.activeNodeIds.has(n.nodeId),
        userNote: n.userNote || '',
      }));
      const boundsSummary = {
        x: entry.plan.frame.x,
        y: entry.plan.frame.y,
        width: entry.plan.frame.width,
        height: entry.plan.frame.height,
      };
      Object.defineProperty(nodesByBrief, id, {
        value: nodeSummaries,
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Object.defineProperty(frameBounds, id, {
        value: boundsSummary,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return {
      expandedBriefIds,
      activeBriefId,
      nodesByBrief,
      frameBounds,
    };
  }

  return {
    expand,
    update,
    moveFrame,
    resetLayout,
    highlightNode,
    refreshCardEdges,
    syncExternalCards,
    attachExternalCardRef,
    detachExternalCardRef,
    continueInChat,
    startTour,
    nextTourStep,
    prevTourStep,
    suspendTour,
    resumeTour,
    stopTour,
    getTourState,
    openNoteEditor,
    addUserNoteCard,
    removeUserNoteCard,
    collapse,
    clear,
    dispose,
    getState,
  };
}
