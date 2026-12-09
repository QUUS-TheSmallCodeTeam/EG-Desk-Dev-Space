// Pure Visual Brief v2 schema, strict validator, normalizer, and templates.
// Shared single source of truth imported by Firefox overlay (`EGDeskBriefRenderer.sys.mjs`),
// localhost bridge (`egdesk-brief-http.mjs`), MCP server (`egdesk-brief-mcp-core.mjs`),
// and CLI (`egdesk-brief-cli.mjs`).
//
// Zero Node built-ins, zero DOM calls, zero raw HTML/CSS color passthrough.
// Every string is length-bounded and control-character stripped so downstream
// renderers using `textContent` / `createElement` stay 100% XSS-safe.

export const VISUAL_BRIEF_SCHEMA_VERSION = 2;

export const VISUAL_BRIEF_LAYOUTS = Object.freeze(['story', 'compare', 'flow-detail']);
export const VISUAL_BRIEF_DISPLAY_MODES = Object.freeze(['auto', 'canvas', 'side-dock']);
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
]);
export const VISUAL_BRIEF_FLOW_DIRECTIONS = Object.freeze(['horizontal', 'vertical']);
export const VISUAL_BRIEF_FLOW_NODE_KINDS = Object.freeze(['start', 'process', 'decision', 'store', 'agent', 'end']);
export const VISUAL_BRIEF_FLOW_EDGE_STYLES = Object.freeze(['solid', 'dashed']);
export const VISUAL_BRIEF_COMPARE_MODES = Object.freeze(['before-after', 'side-by-side', 'pros-cons']);
export const VISUAL_BRIEF_CODE_KINDS = Object.freeze(['snippet', 'diff']);
export const VISUAL_BRIEF_CHECK_STATUSES = Object.freeze(['done', 'in-progress', 'todo', 'blocked', 'warn']);
export const VISUAL_BRIEF_TRENDS = Object.freeze(['up', 'down', 'flat']);
export const VISUAL_BRIEF_CARD_TYPES = Object.freeze(['browser', 'file', 'terminal', 'memo', 'ontology', 'chat']);
export const VISUAL_BRIEF_EMPHASIS = Object.freeze(['spotlight', 'outline']);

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
  maxBadges: 6,
  maxIdChars: 96,
  maxBodyBytes: 128 * 1024,
});

const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;
const PLAIN_OBJ = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const FINITE = v => typeof v === 'number' && Number.isFinite(v);

function cleanSingleLine(value, max) {
  if (typeof value !== 'string') return '';
  // Strip ASCII control characters (except spaces) and collapse runs of whitespace.
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiLine(value, max) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function cleanCodeText(value, maxChars, maxLines) {
  if (typeof value !== 'string') return '';
  const normalized = value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .slice(0, maxChars);
  const lines = normalized.split('\n');
  if (lines.length > maxLines) return lines.slice(0, maxLines).join('\n');
  return normalized;
}

function cleanToken(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return TOKEN_RE.test(trimmed) ? trimmed : null;
}

function pickEnum(value, allowed, fallback) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

function cleanStringList(list, maxItems, maxChars) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    if (out.length >= maxItems) break;
    const s = cleanSingleLine(item, maxChars);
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
  return {
    x: Math.round(raw.x * 10) / 10,
    y: Math.round(raw.y * 10) / 10,
    width: Math.round(w * 10) / 10,
    height: Math.round(h * 10) / 10,
  };
}

function normalizeSpotlightTarget(raw, index, errors, pathPrefix) {
  if (!PLAIN_OBJ(raw)) {
    errors.push(`${pathPrefix}: target must be an object`);
    return null;
  }
  const label = cleanSingleLine(raw.label, 120);
  const cardId = cleanToken(raw.cardId);
  const cardType = typeof raw.cardType === 'string' && VISUAL_BRIEF_CARD_TYPES.includes(raw.cardType) ? raw.cardType : null;
  const titleMatch = cleanSingleLine(raw.titleMatch, 120);
  const urlMatch = cleanSingleLine(raw.urlMatch, 240);
  const annotationSetId = cleanToken(raw.annotationSetId);
  const canvasRect = raw.canvasRect ? normalizeCanvasRect(raw.canvasRect) : null;

  if (!cardId && !cardType && !titleMatch && !urlMatch && !annotationSetId && !canvasRect) {
    errors.push(`${pathPrefix}: target needs at least one matcher (cardId, cardType, titleMatch, urlMatch, annotationSetId, or canvasRect)`);
    return null;
  }

  const target = {
    label: label || titleMatch || cardId || (cardType ? `${cardType} card` : `Target ${index + 1}`),
    emphasis: pickEnum(raw.emphasis, VISUAL_BRIEF_EMPHASIS, 'spotlight'),
  };
  if (cardId) target.cardId = cardId;
  if (cardType) target.cardType = cardType;
  if (titleMatch) target.titleMatch = titleMatch;
  if (urlMatch) target.urlMatch = urlMatch;
  if (annotationSetId) target.annotationSetId = annotationSetId;
  if (canvasRect) target.canvasRect = canvasRect;
  const note = cleanSingleLine(raw.note, 260);
  if (note) target.note = note;
  return target;
}

function normalizeBlock(raw, index, errors, usedBlockIds) {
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

  let id = cleanToken(raw.id) || `block-${index + 1}`;
  if (usedBlockIds.has(id)) id = `${id}-${index + 1}`;
  usedBlockIds.add(id);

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
      const lead = cleanMultiLine(raw.lead ?? raw.body, 500);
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
        const value = cleanSingleLine(String(item.value ?? ''), 48);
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
        const nodeId = cleanToken(n.id) || `n${i + 1}`;
        if (nodeIds.has(nodeId)) continue;
        const label = cleanSingleLine(n.label, 60);
        if (!label) {
          errors.push(`${prefix}.nodes[${i}].label: required`);
          continue;
        }
        nodeIds.add(nodeId);
        const sublabel = cleanSingleLine(n.sublabel, 80);
        const badge = cleanSingleLine(n.badge, 24);
        const spotlightCardId = cleanToken(n.spotlightCardId);
        nodes.push({
          id: nodeId,
          label,
          kind: pickEnum(n.kind, VISUAL_BRIEF_FLOW_NODE_KINDS, 'process'),
          tone: pickEnum(n.tone, VISUAL_BRIEF_TONES, 'neutral'),
          ...(sublabel ? { sublabel } : {}),
          ...(badge ? { badge } : {}),
          ...(spotlightCardId ? { spotlightCardId } : {}),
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
        ? [...new Set(raw.highlightLines.filter(n => Number.isSafeInteger(n) && n >= 1 && n <= lineCount))].slice(0, 32)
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
                text: cleanSingleLine(String(cell.text ?? ''), 120) || '-',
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
      for (const [i, item] of raw.items.slice(0, VISUAL_BRIEF_LIMITS.maxChecklistItems).entries()) {
        if (typeof item === 'string') {
          const label = cleanSingleLine(item, 180);
          if (label) items.push({ id: `chk-${i + 1}`, label, status: 'todo' });
          continue;
        }
        if (!PLAIN_OBJ(item)) continue;
        const label = cleanSingleLine(item.label, 180);
        if (!label) continue;
        const detail = cleanSingleLine(item.detail, 240);
        const owner = cleanSingleLine(item.owner, 48);
        const spotlightCardId = cleanToken(item.spotlightCardId);
        items.push({
          id: cleanToken(item.id) || `chk-${i + 1}`,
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
    const id = cleanToken(s.id) || `step-${i + 1}`;
    if (seen.has(id)) continue;
    const title = cleanSingleLine(s.title, 100);
    const caption = cleanSingleLine(s.caption ?? s.text, 300);
    if (!title && !caption) {
      errors.push(`steps[${i}]: requires title or caption`);
      continue;
    }
    seen.add(id);
    const blockIds = Array.isArray(s.blockIds)
      ? [...new Set(s.blockIds.map(cleanToken).filter(bId => bId && validBlockIds.has(bId)))]
      : [];
    const spotlight = [];
    if (Array.isArray(s.spotlight)) {
      for (const [tIdx, t] of s.spotlight.slice(0, VISUAL_BRIEF_LIMITS.maxSpotlightTargets).entries()) {
        const norm = normalizeSpotlightTarget(t, tIdx, errors, `steps[${i}].spotlight[${tIdx}]`);
        if (norm) spotlight.push(norm);
      }
    }
    steps.push({
      id,
      title: title || `Step ${i + 1}`,
      ...(caption ? { caption } : {}),
      ...(blockIds.length ? { blockIds } : {}),
      ...(spotlight.length ? { spotlight } : {}),
    });
  }
  return steps;
}

export function generateBriefId(now = Date.now()) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `brief_${now.toString(36)}_${rand}`;
}

/**
 * Validate and normalize an untrusted Visual Brief v2 payload.
 * Returns `{ ok: true, brief, warnings }` or `{ ok: false, errors }`.
 */
export function validateVisualBrief(input, { now = Date.now(), assignId = true } = {}) {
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
  const blocks = [];
  if (Array.isArray(input.blocks)) {
    if (input.blocks.length > VISUAL_BRIEF_LIMITS.maxBlocks) {
      warnings.push(`Truncated blocks to maximum ${VISUAL_BRIEF_LIMITS.maxBlocks}`);
    }
    for (const [i, rawBlock] of input.blocks.slice(0, VISUAL_BRIEF_LIMITS.maxBlocks).entries()) {
      const normalized = normalizeBlock(rawBlock, i, errors, usedBlockIds);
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

  const id = cleanToken(input.id) || (assignId ? generateBriefId(now) : 'brief_preview');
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

  const createdAt = Number.isSafeInteger(input.createdAt) && input.createdAt > 0 ? input.createdAt : now;
  const updatedAt = Number.isSafeInteger(input.updatedAt) && input.updatedAt >= createdAt ? input.updatedAt : now;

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
    blocks,
    createdAt,
    updatedAt,
  };

  return { ok: true, brief, warnings };
}

/**
 * Compact summary descriptor for list views / history dropdowns.
 */
export function summarizeVisualBrief(brief) {
  if (!PLAIN_OBJ(brief)) return null;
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
    blockCount: Array.isArray(brief.blocks) ? brief.blocks.length : 0,
    blockTypes: Array.isArray(brief.blocks) ? [...new Set(brief.blocks.map(b => b.type))] : [],
    stepCount: Array.isArray(brief.steps) ? brief.steps.length : 0,
    createdAt: brief.createdAt ?? 0,
    updatedAt: brief.updatedAt ?? 0,
  };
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
]);

export function getVisualBriefTemplate(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const key = name.trim().toLowerCase();
  return VISUAL_BRIEF_TEMPLATES.find(t => t.name === key) || null;
}

const ALERT_TONE_MAP = Object.freeze({
  NOTE: 'info',
  TIP: 'tip',
  IMPORTANT: 'info',
  WARNING: 'warning',
  CAUTION: 'danger',
});

/**
 * Pure deterministic converter from structured Markdown into a validated Visual Brief v2 payload.
 * Supports:
 *   - `# Heading` + lead text -> `hero` block
 *   - Fenced code blocks (`diff` -> diff code block, `flow` -> SVG flow diagram, others -> snippet)
 *   - GFM callouts (`> [!TIP]`, `> [!WARNING]`, `> [!CAUTION]`, `> [!NOTE]`) -> `callout` blocks
 *   - Markdown pipe tables -> `checklist` (`variant: 'matrix'`) decision matrix
 *   - Task lists (`- [x]`, `- [ ]`, `- [~]`) -> `checklist` block
 *   - Arrow pipelines (`A -> B -> C`) -> `flow` SVG node-edge diagram
 *   - Sections (`## Heading` + bullets/prose) -> `callout` info cards
 */
export function markdownToVisualBrief(markdown, {
  title = '',
  subtitle = '',
  layout = 'story',
  displayMode = 'auto',
  accent = 'primary',
  source = null,
  tags = [],
  now = Date.now(),
} = {}) {
  if (typeof markdown !== 'string' || !markdown.trim()) {
    return { ok: false, errors: ['markdown: non-empty markdown string is required'] };
  }
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let detectedTitle = cleanSingleLine(title, VISUAL_BRIEF_LIMITS.maxTitleChars);
  const blocks = [];
  let blockSeq = 0;
  let currentHeading = '';
  let proseBuf = [];
  let bulletBuf = [];
  let taskBuf = [];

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
    const prose = proseBuf.join('\n').trim();
    const bullets = bulletBuf.slice(0, VISUAL_BRIEF_LIMITS.maxCalloutBullets);
    proseBuf = [];
    bulletBuf = [];

    if (!prose && bullets.length === 0) return;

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

    // Arrow chain shortcut: `A -> B -> C`
    if (prose && !bullets.length && /^[^\n]+(?:->|=>)[^\n]+$/.test(prose) && !prose.includes('\n')) {
      const parts = prose.split(/\s*(?:->|=>)\s*/).map(s => cleanSingleLine(s, 60)).filter(Boolean);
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
      ...(prose ? { body: prose } : {}),
      ...(bullets.length ? { bullets } : {}),
    });
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // Fenced code block
    const fence = /^```([A-Za-z0-9_.-]*)\s*(.*)$/.exec(trimmed);
    if (fence) {
      flushBuffers();
      const lang = fence[1].toLowerCase();
      const fenceMeta = cleanSingleLine(fence[2], 120);
      const codeLines = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // consume closing fence
      const joined = codeLines.join('\n').trim();
      if (lang === 'flow' && joined) {
        const nodes = [];
        const nodeSet = new Set();
        const edges = [];
        for (const fl of codeLines) {
          const arrowParts = fl.split(/\s*(?:->|=>)\s*/).map(s => cleanSingleLine(s, 60)).filter(Boolean);
          if (arrowParts.length < 2) continue;
          for (let k = 0; k < arrowParts.length; k++) {
            const label = arrowParts[k];
            const id = `n_${label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `${nodes.length + 1}`}`.slice(0, 32);
            if (!nodeSet.has(id)) {
              nodeSet.add(id);
              nodes.push({ id, label, kind: k === 0 ? 'start' : k === arrowParts.length - 1 ? 'end' : 'process' });
            }
            if (k > 0) {
              const prevLabel = arrowParts[k - 1];
              const prevId = `n_${prevLabel.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || '1'}`.slice(0, 32);
              if (prevId !== id) edges.push({ from: prevId, to: id });
            }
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
      if (joined) {
        blocks.push({
          id: nextId('code'),
          type: 'code',
          ...(currentHeading ? { title: currentHeading } : {}),
          ...(fenceMeta ? { filename: fenceMeta } : {}),
          ...(lang ? { language: lang } : {}),
          kind: lang === 'diff' ? 'diff' : 'snippet',
          content: codeLines.join('\n'),
        });
      }
      continue;
    }

    // Markdown pipe table (header + separator + >=1 row) -> matrix block
    if (trimmed.startsWith('|') && i + 2 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      flushBuffers();
      const splitCells = rowLine => rowLine.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => cleanSingleLine(c, 120));
      const headers = splitCells(trimmed);
      i += 2; // skip header & separator
      const tableRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const cols = splitCells(lines[i]);
        if (cols.length >= 2 && cols[0]) {
          tableRows.push({ label: cols[0], cells: cols.slice(1) });
        }
        i++;
      }
      if (headers.length >= 3 && tableRows.length > 0) {
        blocks.push({
          id: nextId('matrix'),
          type: 'checklist',
          variant: 'matrix',
          ...(currentHeading ? { title: currentHeading } : {}),
          columns: headers.slice(1, 1 + VISUAL_BRIEF_LIMITS.maxMatrixCols),
          rows: tableRows,
        });
      }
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
        tone = ALERT_TONE_MAP[alertMatch[1].toUpperCase()] || 'info';
        calloutTitle = cleanSingleLine(alertMatch[2], 120) || alertMatch[1].toUpperCase();
        quoteLines.shift();
      }
      const body = quoteLines.join('\n').trim();
      if (body) {
        blocks.push({
          id: nextId('callout'),
          type: 'callout',
          tone,
          ...(calloutTitle ? { title: calloutTitle } : {}),
          body,
        });
      }
      continue;
    }

    // Headings
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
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

    // Task list items
    const taskMatch = /^[-*+]\s+\[([ xX~!])\]\s+(.+)$/.exec(trimmed);
    if (taskMatch) {
      const mark = taskMatch[1].toLowerCase();
      const status = mark === 'x' ? 'done' : mark === '~' ? 'in-progress' : mark === '!' ? 'warn' : 'todo';
      taskBuf.push({ label: cleanSingleLine(taskMatch[2], 180), status });
      i++;
      continue;
    }

    // Regular bullets
    const bulletMatch = /^[-*+]\s+(.+)$/.exec(trimmed);
    if (bulletMatch) {
      bulletBuf.push(cleanSingleLine(bulletMatch[1], 180));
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

  return validateVisualBrief({
    title: finalTitle,
    ...(subtitle ? { subtitle } : {}),
    layout,
    displayMode,
    accent,
    ...(source ? { source } : {}),
    ...(Array.isArray(tags) && tags.length ? { tags } : {}),
    blocks,
  }, { now, assignId: true });
}
