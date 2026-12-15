/**
 * EG-Desk POV & Time-Serial World-Simulation Harness (Phase H1)
 *
 * Deterministic Context Firewall, Externalized Perceptual Sketchpad geometry
 * helpers, anti-rubber-stamp Blind Auditor verdict validator, and zero-code
 * prompt formatter for `egdesk.pov-auditor-packet/1`.
 */

export const POV_PACKET_SCHEMA = 'egdesk.pov-auditor-packet/1';

export const VALID_ACTOR_ROLES = Object.freeze([
  'first_time_user',
  'office_operator',
  'domain_reviewer',
]);

export const REQUIRED_READOUT_FIELDS = Object.freeze([
  'peripheral_object_count_and_duplicates',
  'first_3s_visual_hierarchy_and_occlusion',
  't0_to_t2_causal_delta_and_escape_check',
  'single_strongest_human_friction_point',
]);

export const FORBIDDEN_CONTEXT_KEYS = Object.freeze([
  'source_code',
  'sourceCode',
  'git_diff',
  'gitDiff',
  'cssPatch',
  'implementer_claim',
  'implementerClaim',
  'future_steps',
  'futureSteps',
  'codePath',
  'authorNotes',
]);

const EXTRA_FORBIDDEN_KEY_ALIASES = Object.freeze([
  'css_patch',
  'code_path',
  'author_notes',
  'git_commit',
  'gitCommit',
  'git_hash',
  'gitHash',
]);

const FORBIDDEN_KEY_SET = new Set([
  ...FORBIDDEN_CONTEXT_KEYS,
  ...EXTRA_FORBIDDEN_KEY_ALIASES,
]);

const REDACTED_MARKER = '[REDACTED]';

const TEXT_LEAK_RULES = Object.freeze([
  {
    tag: 'git_diff',
    patterns: [
      /```(?:diff|patch)[\s\S]*?```/gi,
      /diff\s+--git\s+\S+\s+\S+/gi,
      /@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/g,
      /(?:^|\n)(?:\+\+\+|---)\s+[ab]\/\S+/g,
      /\bgit\s+(?:diff|show|apply|cherry-pick)\b[^\n]*/gi,
    ],
  },
  {
    tag: 'cssPatch',
    patterns: [
      /```(?:css|scss|less)[\s\S]*?```/gi,
      /\b(?:z-index\s*:\s*-?\d+|pointer-events\s*:\s*(?:none|auto|all)|overflow(?:-[xy])?\s*:\s*(?:hidden|auto|scroll|visible|clip)|position\s*:\s*(?:fixed|absolute|relative|sticky|static)|display\s*:\s*(?:none|block|inline(?:-block|-flex|-grid)?|flex|grid|contents));?/gi,
      /\bcss\s*(?:patch|diff|rule|override)\b/gi,
    ],
  },
  {
    tag: 'source_code',
    patterns: [
      /```[\s\S]*?```/g,
      /\b(?:export[ \t]+(?:default[ \t]+)?(?:const|let|var|function|class)|import(?=[ \t{*'"])[^;\n'"]{1,160}?\bfrom[ \t]*['"][^'"]+['"])/g,
      /\b(?:apps|src|browser|components|scripts|packages)\/(?:[\w-]{1,80}\/){0,12}[\w-]{1,120}(?:\.[\w-]{1,32}){0,2}\.(?:sys\.mjs|mjs|cjs|js|ts|tsx|jsx|css|scss|html|py|rs|swift|cpp)\b(?::\d+(?::\d+)?)?/g,
      /\b[\w-]+\.(?:sys\.mjs|mjs|cjs|js|ts|tsx|jsx|css|scss)\b(?::\d+(?::\d+)?)?/g,
    ],
  },
  {
    tag: 'git_hash',
    patterns: [
      /\b(?:commit|sha|rev|revision)\s*[:=#]?\s*[0-9a-f]{7,40}\b/gi,
      /\b[0-9a-f]{40}\b/g,
      /\b(?=[0-9a-f]{7,40}\b)(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g,
    ],
  },
  {
    tag: 'implementer_claim',
    patterns: [
      /\bimplementer\s+claim\s*:?[^\n]*/gi,
      /\b(?:(?:i|we)\s+(?:have\s+)?(?:fixed|patched|resolved)|already\s+fixed|fix(?:ed)?\s+verified|bug\s+is\s+fixed|issue\s+(?:is\s+)?resolved|patch\s+(?:applied|verified|complete)|implementation\s+(?:complete|verified|done)|(?:all|unit)\s+tests?\s+pass(?:ed|ing)?|p0\s*\/\s*p1(?:\s*(?:=|:|is))?\s*0|no\s+regressions?|works\s+as\s+intended|ready\s+to\s+(?:merge|ship)|looks\s+good\s+to\s+me|lgtm)\b/gi,
      /(?:수정\s*완료|구현\s*완료|패치\s*완료|버그\s*수정(?:됨|완료)|해결\s*완료|정상\s*동작\s*확인|검증\s*완료|테스트\s*(?:전부|모두)\s*통과|문제\s*없음\s*확인|P0\s*\/\s*P1\s*0건)/g,
    ],
  },
  {
    tag: 'secret',
    patterns: [
      /-----BEGIN[ \t]+[A-Z0-9 ]{1,40}PRIVATE KEY-----[\s\S]{0,4096}?-----END[ \t]+[A-Z0-9 ]{1,40}PRIVATE KEY-----/g,
      /\bBearer[ \t]+[A-Za-z0-9._~+/=-]{16,}/gi,
      /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/g,
      /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
      /\bAKIA[0-9A-Z]{16}\b/g,
      /\b(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|API_KEY|SECRET_KEY|ACCESS_TOKEN|AUTH_TOKEN|PRIVATE_KEY|PASSWORD)[ \t]*[=:][ \t]*[^\s'"]+/gi,
    ],
  },
]);

const PLACEHOLDER_OBSERVATION_RE =
  /^(?:pass|fail|ok|okay|good|fine|lgtm|none|n\/a|na|yes|no|-+|\.+|통과|실패|문제\s*없음|정상|이상\s*없음|없음)$/i;

const STEP_PREFIX_RE = /^\s*(?:t|step[\s_-]?)(\d+)\b/i;

const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function own(obj, key) {
  return isPlainObject(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeArtifactPath(raw, fieldName) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new TypeError(`${fieldName} must be a non-empty string`);
  }
  const trimmed = raw.trim();
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new RangeError(`${fieldName} must not contain control characters`);
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    throw new RangeError(`${fieldName} must not contain path traversal segments`);
  }
  if (/^(?:file|javascript|data):/i.test(trimmed)) {
    throw new RangeError(`${fieldName} must not use an unsafe URI scheme`);
  }
  return trimmed;
}

function roundPx(value) {
  return Number(value.toFixed(4));
}

function assertFiniteNumber(value, fieldName) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${fieldName} must be a finite number`);
  }
}

function stripForbiddenKeysRecursive(value, strippedSet, ancestors = new WeakSet()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (ancestors.has(value)) {
    throw new TypeError('Circular reference detected in POV packet input');
  }
  ancestors.add(value);

  try {
    if (Array.isArray(value)) {
      return value.map((item) => stripForbiddenKeysRecursive(item, strippedSet, ancestors));
    }

    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (DANGEROUS_PROTO_KEYS.has(key)) {
        strippedSet.add(key);
        continue;
      }
      if (FORBIDDEN_KEY_SET.has(key)) {
        strippedSet.add(key);
        continue;
      }
      clean[key] = stripForbiddenKeysRecursive(val, strippedSet, ancestors);
    }
    return clean;
  } finally {
    ancestors.delete(value);
  }
}

function redactLeakedContextInText(text, strippedSet) {
  if (typeof text !== 'string') {
    return text;
  }
  let current = text;
  for (const rule of TEXT_LEAK_RULES) {
    let matched = false;
    for (const pattern of rule.patterns) {
      pattern.lastIndex = 0;
      if (pattern.test(current)) {
        matched = true;
        pattern.lastIndex = 0;
        current = current.replace(pattern, REDACTED_MARKER);
      }
    }
    if (matched) {
      strippedSet.add(rule.tag);
    }
  }
  return current
    .replace(/\[REDACTED\](?:\s*\[REDACTED\])+/g, REDACTED_MARKER)
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function extractHistoryEntry(entry, index) {
  if (typeof entry === 'string') {
    const match = entry.match(STEP_PREFIX_RE);
    const parsedStep = match ? Number.parseInt(match[1], 10) : index;
    return { step: parsedStep, text: entry };
  }
  if (isPlainObject(entry)) {
    const rawStep = entry.stepIndex ?? entry.step ?? entry.t;
    const step = Number.isInteger(rawStep) && rawStep >= 0 ? rawStep : index;
    const rawText = entry.summary ?? entry.text ?? entry.label ?? entry.description;
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
      throw new TypeError(`horizon.visibleHistorySummary[${index}] must contain a non-empty summary string`);
    }
    const text = STEP_PREFIX_RE.test(rawText) ? rawText : `t${step}: ${rawText}`;
    return { step, text };
  }
  throw new TypeError(`horizon.visibleHistorySummary[${index}] must be a string or step summary object`);
}

function normalizeRect(rect, fieldName) {
  if (!isPlainObject(rect)) {
    throw new TypeError(`${fieldName} must be an object with { x, y, w, h }`);
  }
  const x = rect.x;
  const y = rect.y;
  const w = rect.w ?? rect.width;
  const h = rect.h ?? rect.height;
  assertFiniteNumber(x, `${fieldName}.x`);
  assertFiniteNumber(y, `${fieldName}.y`);
  assertFiniteNumber(w, `${fieldName}.w`);
  assertFiniteNumber(h, `${fieldName}.h`);
  return { x, y, w, h };
}

/**
 * Computes all positive-area overlapping pairs from surface rectangles
 * deterministically. Pairs are canonically ordered so `a <= b` by surface id,
 * `aOverB` indicates whether `a` paints above `b` by zIndex (or later paint
 * order on equal zIndex), and results are sorted by `areaPx2` descending then
 * `(a, b)` ascending.
 *
 * @param {Array<{ id: string, label?: string, rect: { x: number, y: number, w: number, h: number }, zIndex?: number }>} surfaces
 * @returns {Array<{ a: string, b: string, areaPx2: number, aOverB: boolean }>}
 */
export function computeOverlapPairsFromRects(surfaces) {
  if (!Array.isArray(surfaces)) {
    throw new TypeError('surfaces must be an array');
  }

  const normalized = surfaces.map((surface, index) => {
    if (!isPlainObject(surface)) {
      throw new TypeError(`surfaces[${index}] must be an object`);
    }
    if (typeof surface.id !== 'string' || surface.id.trim().length === 0) {
      throw new TypeError(`surfaces[${index}].id must be a non-empty string`);
    }
    const rect = normalizeRect(surface.rect, `surfaces[${index}].rect`);
    const zIndex = surface.zIndex === undefined ? 0 : surface.zIndex;
    assertFiniteNumber(zIndex, `surfaces[${index}].zIndex`);
    return {
      id: surface.id.trim(),
      rect,
      zIndex,
      paintIndex: index,
    };
  });

  const pairs = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const s1 = normalized[i];
    if (s1.rect.w <= 0 || s1.rect.h <= 0) {
      continue;
    }
    for (let j = i + 1; j < normalized.length; j += 1) {
      const s2 = normalized[j];
      if (s2.rect.w <= 0 || s2.rect.h <= 0) {
        continue;
      }

      const xOverlap =
        Math.min(s1.rect.x + s1.rect.w, s2.rect.x + s2.rect.w) -
        Math.max(s1.rect.x, s2.rect.x);
      const yOverlap =
        Math.min(s1.rect.y + s1.rect.h, s2.rect.y + s2.rect.h) -
        Math.max(s1.rect.y, s2.rect.y);

      if (xOverlap > 0 && yOverlap > 0) {
        const areaPx2 = roundPx(xOverlap * yOverlap);
        if (areaPx2 <= 0) {
          continue;
        }

        const firstIsS1 =
          s1.id < s2.id || (s1.id === s2.id && s1.paintIndex <= s2.paintIndex);
        const first = firstIsS1 ? s1 : s2;
        const second = firstIsS1 ? s2 : s1;

        const aOverB =
          first.zIndex !== second.zIndex
            ? first.zIndex > second.zIndex
            : first.paintIndex > second.paintIndex;

        pairs.push({
          a: first.id,
          b: second.id,
          areaPx2,
          aOverB,
        });
      }
    }
  }

  pairs.sort((p1, p2) => {
    if (p2.areaPx2 !== p1.areaPx2) {
      return p2.areaPx2 - p1.areaPx2;
    }
    if (p1.a !== p2.a) {
      return p1.a < p2.a ? -1 : 1;
    }
    if (p1.b !== p2.b) {
      return p1.b < p2.b ? -1 : 1;
    }
    return 0;
  });

  return pairs;
}

/**
 * Computes max dx, dy, dw, dh variance in pixels across time-series rect
 * samples to detect live-ticker layout flicker (delta != 0).
 *
 * @param {Array<{ tMs: number, x: number, y: number, w: number, h: number }>} samples
 * @returns {{ dx: number, dy: number, dw: number, dh: number, maxPx: number, flickerDetected: boolean, sampleCount: number }}
 */
export function computeBoxVariancePx(samples) {
  if (!Array.isArray(samples)) {
    throw new TypeError('samples must be an array');
  }

  const normalized = samples.map((sample, index) => {
    if (!isPlainObject(sample)) {
      throw new TypeError(`samples[${index}] must be an object`);
    }
    assertFiniteNumber(sample.tMs, `samples[${index}].tMs`);
    const rect = normalizeRect(sample, `samples[${index}]`);
    return { tMs: sample.tMs, ...rect };
  });

  if (normalized.length <= 1) {
    return {
      dx: 0,
      dy: 0,
      dw: 0,
      dh: 0,
      maxPx: 0,
      flickerDetected: false,
      sampleCount: normalized.length,
    };
  }

  normalized.sort((a, b) => a.tMs - b.tMs);

  let minX = normalized[0].x;
  let maxX = normalized[0].x;
  let minY = normalized[0].y;
  let maxY = normalized[0].y;
  let minW = normalized[0].w;
  let maxW = normalized[0].w;
  let minH = normalized[0].h;
  let maxH = normalized[0].h;

  for (let i = 1; i < normalized.length; i += 1) {
    const s = normalized[i];
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.y > maxY) maxY = s.y;
    if (s.w < minW) minW = s.w;
    if (s.w > maxW) maxW = s.w;
    if (s.h < minH) minH = s.h;
    if (s.h > maxH) maxH = s.h;
  }

  const dx = roundPx(maxX - minX);
  const dy = roundPx(maxY - minY);
  const dw = roundPx(maxW - minW);
  const dh = roundPx(maxH - minH);
  const maxPx = roundPx(Math.max(dx, dy, dw, dh));

  return {
    dx,
    dy,
    dw,
    dh,
    maxPx,
    flickerDetected: maxPx > 0,
    sampleCount: normalized.length,
  };
}

function sanitizeVisibleSurfaces(rawSurfaces, strippedSet) {
  if (!Array.isArray(rawSurfaces)) {
    throw new TypeError('externalizedSketchpad.visibleSurfaces must be an array');
  }
  return rawSurfaces.map((surface, index) => {
    if (!isPlainObject(surface)) {
      throw new TypeError(`externalizedSketchpad.visibleSurfaces[${index}] must be an object`);
    }
    if (typeof surface.id !== 'string' || surface.id.trim().length === 0) {
      throw new TypeError(`externalizedSketchpad.visibleSurfaces[${index}].id must be a non-empty string`);
    }
    const cleanSurface = {
      id: surface.id.trim(),
    };
    if (surface.label !== undefined) {
      if (typeof surface.label !== 'string') {
        throw new TypeError(`externalizedSketchpad.visibleSurfaces[${index}].label must be a string`);
      }
      cleanSurface.label = redactLeakedContextInText(surface.label, strippedSet);
    }
    if (surface.rect !== undefined) {
      cleanSurface.rect = normalizeRect(surface.rect, `externalizedSketchpad.visibleSurfaces[${index}].rect`);
    }
    if (surface.zIndex !== undefined) {
      assertFiniteNumber(surface.zIndex, `externalizedSketchpad.visibleSurfaces[${index}].zIndex`);
      cleanSurface.zIndex = surface.zIndex;
    }
    if (surface.role !== undefined) {
      if (typeof surface.role !== 'string') {
        throw new TypeError(`externalizedSketchpad.visibleSurfaces[${index}].role must be a string`);
      }
      cleanSurface.role = redactLeakedContextInText(surface.role, strippedSet);
    }
    return cleanSurface;
  });
}

function sanitizeOverlapPairs(rawPairs, visibleSurfaces) {
  if (rawPairs === undefined) {
    if (visibleSurfaces.every((s) => s.rect !== undefined)) {
      return computeOverlapPairsFromRects(visibleSurfaces);
    }
    throw new TypeError('externalizedSketchpad.overlapPairsPx2 must be an array');
  }
  if (!Array.isArray(rawPairs)) {
    throw new TypeError('externalizedSketchpad.overlapPairsPx2 must be an array');
  }
  return rawPairs.map((pair, index) => {
    if (!isPlainObject(pair)) {
      throw new TypeError(`externalizedSketchpad.overlapPairsPx2[${index}] must be an object`);
    }
    if (typeof pair.a !== 'string' || pair.a.trim().length === 0) {
      throw new TypeError(`externalizedSketchpad.overlapPairsPx2[${index}].a must be a non-empty string`);
    }
    if (typeof pair.b !== 'string' || pair.b.trim().length === 0) {
      throw new TypeError(`externalizedSketchpad.overlapPairsPx2[${index}].b must be a non-empty string`);
    }
    assertFiniteNumber(pair.areaPx2, `externalizedSketchpad.overlapPairsPx2[${index}].areaPx2`);
    if (pair.areaPx2 < 0) {
      throw new RangeError(`externalizedSketchpad.overlapPairsPx2[${index}].areaPx2 must be >= 0`);
    }
    if (typeof pair.aOverB !== 'boolean') {
      throw new TypeError(`externalizedSketchpad.overlapPairsPx2[${index}].aOverB must be a boolean`);
    }
    const cleanPair = {
      a: pair.a.trim(),
      b: pair.b.trim(),
      areaPx2: roundPx(pair.areaPx2),
      aOverB: pair.aOverB,
    };
    if (pair.blocking !== undefined) {
      if (typeof pair.blocking !== 'boolean') {
        throw new TypeError(`externalizedSketchpad.overlapPairsPx2[${index}].blocking must be a boolean`);
      }
      cleanPair.blocking = pair.blocking;
    }
    return cleanPair;
  });
}

/**
 * Builds a validated, Context-Firewall-enforced Blind Visual Auditor packet.
 *
 * Strips all forbidden context keys recursively, redacts accidental code-diff,
 * git-hash, CSS patch, and implementer-claim strings from free-text fields,
 * truncates history to steps <= stepIndex, and validates all temporal artifact
 * and externalized sketchpad fields.
 *
 * @param {object} input
 * @returns {object}
 */
export function buildPovAuditorPacket(input) {
  if (!isPlainObject(input)) {
    throw new TypeError('POV packet input must be a plain object');
  }

  const strippedSet = new Set();

  if (isPlainObject(input.horizon) && Array.isArray(input.horizon.forbiddenContextStripped)) {
    for (const item of input.horizon.forbiddenContextStripped) {
      if (typeof item === 'string' && item.trim().length > 0) {
        strippedSet.add(item.trim());
      }
    }
  }

  const sanitizedInput = stripForbiddenKeysRecursive(input, strippedSet);

  // 1. Validate horizon
  const rawHorizon = sanitizedInput.horizon;
  if (!isPlainObject(rawHorizon)) {
    throw new TypeError('horizon must be an object');
  }
  if (!VALID_ACTOR_ROLES.includes(rawHorizon.actorRole)) {
    throw new RangeError(
      `horizon.actorRole must be one of: ${VALID_ACTOR_ROLES.join(', ')}`,
    );
  }
  if (!Number.isInteger(rawHorizon.stepIndex) || rawHorizon.stepIndex < 0) {
    throw new RangeError('horizon.stepIndex must be a non-negative integer');
  }
  if (!Array.isArray(rawHorizon.visibleHistorySummary)) {
    throw new TypeError('horizon.visibleHistorySummary must be an array');
  }

  const visibleHistorySummary = [];
  for (let i = 0; i < rawHorizon.visibleHistorySummary.length; i += 1) {
    const parsed = extractHistoryEntry(rawHorizon.visibleHistorySummary[i], i);
    if (parsed.step > rawHorizon.stepIndex) {
      strippedSet.add('future_steps');
      continue;
    }
    const cleanText = redactLeakedContextInText(parsed.text, strippedSet);
    visibleHistorySummary.push(cleanText);
  }

  // 2. Validate temporalArtifact
  const rawArtifact = sanitizedInput.temporalArtifact;
  if (!isPlainObject(rawArtifact)) {
    throw new TypeError('temporalArtifact must be an object');
  }
  const videoPath = sanitizeArtifactPath(rawArtifact.videoPath, 'temporalArtifact.videoPath');
  if (!Array.isArray(rawArtifact.keyframes)) {
    throw new TypeError('temporalArtifact.keyframes must be an array of non-empty strings');
  }
  const keyframes = rawArtifact.keyframes.map((k, idx) =>
    sanitizeArtifactPath(k, `temporalArtifact.keyframes[${idx}]`),
  );
  if (typeof rawArtifact.keycastOverlayEnabled !== 'boolean') {
    throw new TypeError('temporalArtifact.keycastOverlayEnabled must be a boolean');
  }

  const temporalArtifact = {
    videoPath,
    keyframes,
    keycastOverlayEnabled: rawArtifact.keycastOverlayEnabled,
  };

  // 3. Validate externalizedSketchpad
  const rawSketchpad = sanitizedInput.externalizedSketchpad;
  if (!isPlainObject(rawSketchpad)) {
    throw new TypeError('externalizedSketchpad must be an object');
  }
  if (!isPlainObject(rawSketchpad.viewport)) {
    throw new TypeError('externalizedSketchpad.viewport must be an object');
  }
  assertFiniteNumber(rawSketchpad.viewport.width, 'externalizedSketchpad.viewport.width');
  assertFiniteNumber(rawSketchpad.viewport.height, 'externalizedSketchpad.viewport.height');
  if (rawSketchpad.viewport.width <= 0 || rawSketchpad.viewport.height <= 0) {
    throw new RangeError('externalizedSketchpad.viewport width and height must be > 0');
  }

  const visibleSurfaces = sanitizeVisibleSurfaces(rawSketchpad.visibleSurfaces, strippedSet);
  const overlapPairsPx2 = sanitizeOverlapPairs(rawSketchpad.overlapPairsPx2, visibleSurfaces);

  if (
    !Number.isInteger(rawSketchpad.escapeStepsRequired) ||
    rawSketchpad.escapeStepsRequired < 0
  ) {
    throw new RangeError('externalizedSketchpad.escapeStepsRequired must be a non-negative integer');
  }
  assertFiniteNumber(
    rawSketchpad.boxVarianceUnderTickPx,
    'externalizedSketchpad.boxVarianceUnderTickPx',
  );
  if (rawSketchpad.boxVarianceUnderTickPx < 0) {
    throw new RangeError('externalizedSketchpad.boxVarianceUnderTickPx must be >= 0');
  }

  const packet = {
    schema: POV_PACKET_SCHEMA,
    horizon: {
      actorRole: rawHorizon.actorRole,
      stepIndex: rawHorizon.stepIndex,
      visibleHistorySummary,
      forbiddenContextStripped: Array.from(strippedSet),
    },
    temporalArtifact,
    externalizedSketchpad: {
      viewport: {
        width: rawSketchpad.viewport.width,
        height: rawSketchpad.viewport.height,
      },
      visibleSurfaces,
      overlapPairsPx2,
      escapeStepsRequired: rawSketchpad.escapeStepsRequired,
      boxVarianceUnderTickPx: roundPx(rawSketchpad.boxVarianceUnderTickPx),
    },
    requiredReadoutBeforeVerdict: [...REQUIRED_READOUT_FIELDS],
  };

  if (sanitizedInput.actorGoal !== undefined) {
    if (typeof sanitizedInput.actorGoal !== 'string') {
      throw new TypeError('actorGoal must be a string when provided');
    }
    const cleanGoal = redactLeakedContextInText(sanitizedInput.actorGoal, strippedSet);
    packet.actorGoal = cleanGoal;
    packet.horizon.forbiddenContextStripped = Array.from(strippedSet);
  }

  if (sanitizedInput.scenarioId !== undefined) {
    if (typeof sanitizedInput.scenarioId !== 'string') {
      throw new TypeError('scenarioId must be a string when provided');
    }
    packet.scenarioId = redactLeakedContextInText(sanitizedInput.scenarioId, strippedSet);
    packet.horizon.forbiddenContextStripped = Array.from(strippedSet);
  }

  return packet;
}

function isMeaningfulObservation(value) {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length < 6) {
    return false;
  }
  if (PLACEHOLDER_OBSERVATION_RE.test(trimmed)) {
    return false;
  }
  return true;
}

function collectBlockingDefects(packet) {
  const defects = [];
  const sketchpad = packet?.externalizedSketchpad;
  if (!isPlainObject(sketchpad)) {
    return defects;
  }
  if (typeof sketchpad.escapeStepsRequired === 'number' && sketchpad.escapeStepsRequired > 1) {
    defects.push({
      type: 'escape_steps_exceeded',
      detail: `escapeStepsRequired=${sketchpad.escapeStepsRequired} (max allowed without explicit justification is 1)`,
    });
  }
  if (Array.isArray(sketchpad.overlapPairsPx2)) {
    for (const pair of sketchpad.overlapPairsPx2) {
      if (isPlainObject(pair) && pair.blocking === true && Number(pair.areaPx2) > 0) {
        defects.push({
          type: 'blocking_occlusion',
          a: pair.a,
          b: pair.b,
          areaPx2: pair.areaPx2,
          detail: `blocking occlusion between ${pair.a} and ${pair.b} (${pair.areaPx2}px2)`,
        });
      }
    }
  }
  return defects;
}

function hasExplicitBlockingExplanation(verdict, blockingDefects) {
  const rawExplanation =
    own(verdict, 'blockingDefectExplanation') ??
    own(verdict, 'blockingExplanation') ??
    own(verdict, 'waiverExplanation') ??
    own(verdict, 'exceptionExplanation');

  if (typeof rawExplanation !== 'string') {
    return false;
  }
  const trimmed = rawExplanation.trim();
  if (trimmed.length < 16 || PLACEHOLDER_OBSERVATION_RE.test(trimmed)) {
    return false;
  }

  const lower = trimmed.toLowerCase();
  for (const defect of blockingDefects) {
    if (defect.type === 'escape_steps_exceeded') {
      const addressesEscape =
        /\b(?:esc|escape|exit|close|dismiss|step)\b/i.test(trimmed) ||
        /(?:탈출|닫기|단계)/.test(trimmed);
      if (!addressesEscape) {
        return false;
      }
    }
    if (defect.type === 'blocking_occlusion') {
      const nameA = typeof defect.a === 'string' ? defect.a.trim().toLowerCase() : '';
      const nameB = typeof defect.b === 'string' ? defect.b.trim().toLowerCase() : '';
      const addressesPair =
        (nameA.length > 0 && lower.includes(nameA)) ||
        (nameB.length > 0 && lower.includes(nameB)) ||
        /\b(?:overlap|occlusion|occlud|cover|block)\b/i.test(trimmed) ||
        /(?:겹침|가림|차단)/.test(trimmed);
      if (!addressesPair) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Validates a Blind Visual Auditor verdict against anti-rubber-stamp rules:
 * 1. Rejects 1-line "PASS" strings or verdicts missing meaningful observations
 *    for ALL 4 REQUIRED_READOUT_FIELDS (`NON_EVIDENCE_MISSING_READOUT`).
 * 2. Rejects "PASS" when `verdict.contradictsSketchpad` is true
 *    (`SKETCHPAD_CONTRADICTION`).
 * 3. Rejects "PASS" when `packet` contains hard blocking defects
 *    (`escapeStepsRequired > 1` or overlap pairs marked `blocking: true`)
 *    without an explicit defect-grounded explanation
 *    (`BLOCKING_DEFECT_UNEXPLAINED_PASS`).
 *
 * @param {string|object} verdict
 * @param {object|null} [packet]
 * @returns {{ valid: boolean, decision: string|null, reason: string, missingFields: string[], blockingDefects: Array<object>, errors: string[] }}
 */
export function validateBlindAuditorVerdict(verdict, packet = null) {
  if (verdict === null || verdict === undefined) {
    return {
      valid: false,
      decision: null,
      reason: 'NON_EVIDENCE_MISSING_READOUT',
      missingFields: [...REQUIRED_READOUT_FIELDS],
      blockingDefects: [],
      errors: ['Verdict is empty; all 4 required readout fields must be populated before a decision.'],
    };
  }

  let parsed = verdict;
  if (typeof verdict === 'string') {
    const trimmed = verdict.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return {
          valid: false,
          decision: null,
          reason: 'NON_EVIDENCE_MISSING_READOUT',
          missingFields: [...REQUIRED_READOUT_FIELDS],
          blockingDefects: [],
          errors: ['Raw text verdict rejected: structured observations for all 4 required readout fields are mandatory.'],
        };
      }
    } else {
      return {
        valid: false,
        decision: null,
        reason: 'NON_EVIDENCE_MISSING_READOUT',
        missingFields: [...REQUIRED_READOUT_FIELDS],
        blockingDefects: [],
        errors: ['One-line or plain-text verdict rejected: observations for all 4 required readout fields are mandatory.'],
      };
    }
  }

  if (!isPlainObject(parsed)) {
    return {
      valid: false,
      decision: null,
      reason: 'NON_EVIDENCE_MISSING_READOUT',
      missingFields: [...REQUIRED_READOUT_FIELDS],
      blockingDefects: [],
      errors: ['Verdict must be an object containing all 4 required readout fields and a PASS/FAIL decision.'],
    };
  }

  const readoutContainer =
    (isPlainObject(own(parsed, 'readout')) && own(parsed, 'readout')) ||
    (isPlainObject(own(parsed, 'readouts')) && own(parsed, 'readouts')) ||
    (isPlainObject(own(parsed, 'observations')) && own(parsed, 'observations')) ||
    parsed;

  const missingFields = [];
  for (const field of REQUIRED_READOUT_FIELDS) {
    const value = own(readoutContainer, field) ?? own(parsed, field);
    if (!isMeaningfulObservation(value)) {
      missingFields.push(field);
    }
  }

  const rawDecision = own(parsed, 'verdict') ?? own(parsed, 'decision') ?? own(parsed, 'status');
  const normalizedDecision =
    typeof rawDecision === 'string' ? rawDecision.trim().toUpperCase() : null;

  if (missingFields.length > 0) {
    return {
      valid: false,
      decision: normalizedDecision === 'PASS' || normalizedDecision === 'FAIL' ? normalizedDecision : null,
      reason: 'NON_EVIDENCE_MISSING_READOUT',
      missingFields,
      blockingDefects: [],
      errors: [
        `Missing or non-evidence observations for required readout fields: ${missingFields.join(', ')}`,
      ],
    };
  }

  if (normalizedDecision !== 'PASS' && normalizedDecision !== 'FAIL') {
    return {
      valid: false,
      decision: null,
      reason: 'INVALID_DECISION',
      missingFields: [],
      blockingDefects: [],
      errors: ['Verdict decision must be explicitly "PASS" or "FAIL".'],
    };
  }

  const effectivePacket = packet ?? (isPlainObject(own(parsed, 'packet')) ? own(parsed, 'packet') : null);
  const blockingDefects = collectBlockingDefects(effectivePacket);

  if (normalizedDecision === 'PASS' && own(parsed, 'contradictsSketchpad') === true) {
    return {
      valid: false,
      decision: 'PASS',
      reason: 'SKETCHPAD_CONTRADICTION',
      missingFields: [],
      blockingDefects,
      errors: [
        'PASS verdict rejected because observations contradict the externalized sketchpad measurements.',
      ],
    };
  }

  if (normalizedDecision === 'PASS' && blockingDefects.length > 0) {
    if (!hasExplicitBlockingExplanation(parsed, blockingDefects)) {
      return {
        valid: false,
        decision: 'PASS',
        reason: 'BLOCKING_DEFECT_UNEXPLAINED_PASS',
        missingFields: [],
        blockingDefects,
        errors: [
          `PASS verdict rejected due to unexplained hard blocking defects: ${blockingDefects.map((d) => d.detail).join('; ')}`,
        ],
      };
    }
  }

  return {
    valid: true,
    decision: normalizedDecision,
    reason: 'VALID_EVIDENCE_BACKED_VERDICT',
    missingFields: [],
    blockingDefects,
    errors: [],
  };
}

const ROLE_DESCRIPTIONS = Object.freeze({
  first_time_user: '처음 화면을 마주한 바쁘고 성급한 첫 사용자 (First-time user, zero manual reading)',
  office_operator: '반복 실무를 처리하는 현업 사무 운영자 (Office operator handling live daily tasks)',
  domain_reviewer: '업무 흐름과 정확성을 점검하는 도메인 리뷰어 (Domain reviewer checking workflow clarity)',
});

/**
 * Builds a clean, self-contained, zero-code-context Korean/English prompt for
 * launching a Blind Visual Auditor subagent.
 *
 * Always re-enforces the Context Firewall via `buildPovAuditorPacket` and never
 * echoes stripped forbidden key names or code/diff terms into the prompt body.
 *
 * @param {object} packetInput
 * @returns {string}
 */
export function formatBlindAuditorPrompt(packetInput) {
  const packet = buildPovAuditorPacket(packetInput);
  const { horizon, temporalArtifact, externalizedSketchpad } = packet;
  const roleLabel = ROLE_DESCRIPTIONS[horizon.actorRole];

  const historyLines =
    horizon.visibleHistorySummary.length > 0
      ? horizon.visibleHistorySummary.map((line, idx) => `  ${idx + 1}. ${line}`).join('\n')
      : '  (초기 상태 / Initial screen before prior actions)';

  const keyframeLines =
    temporalArtifact.keyframes.length > 0
      ? temporalArtifact.keyframes.map((kf, idx) => `  ${idx + 1}. ${kf}`).join('\n')
      : '  (없음 / None)';

  const surfaceLines =
    externalizedSketchpad.visibleSurfaces.length > 0
      ? externalizedSketchpad.visibleSurfaces
          .map((s) => {
            const labelPart = s.label ? ` "${s.label}"` : '';
            const rectPart = s.rect
              ? ` [x:${s.rect.x}, y:${s.rect.y}, w:${s.rect.w}, h:${s.rect.h}]`
              : '';
            const layerPart = s.zIndex !== undefined ? ` (layer:${s.zIndex})` : '';
            return `  - ${s.id}${labelPart}${rectPart}${layerPart}`;
          })
          .join('\n')
      : '  (측정된 표면 목록 없음 / No surface rectangles listed)';

  const overlapLines =
    externalizedSketchpad.overlapPairsPx2.length > 0
      ? externalizedSketchpad.overlapPairsPx2
          .map((pair) => {
            const topSurface = pair.aOverB ? pair.a : pair.b;
            const bottomSurface = pair.aOverB ? pair.b : pair.a;
            const blockingTag = pair.blocking ? ' [BLOCKING]' : '';
            return `  - ${topSurface} covers ${bottomSurface}: ${pair.areaPx2} px2${blockingTag}`;
          })
          .join('\n')
      : '  - 0 overlapping pairs detected';

  const sections = [
    '# EG-Desk Blind Visual Auditor Review (1인칭 시각 검수 요청)',
    '',
    '## 검수자 역할 및 1인칭 시야 제약 (POV Role & Horizon)',
    `- 역할 (Actor Role): ${roleLabel}`,
    `- 현재 시점 (Current Step): step ${horizon.stepIndex}`,
  ];

  if (packet.scenarioId) {
    sections.push(`- 시나리오 (Scenario): ${packet.scenarioId}`);
  }

  sections.push(
    '- 원칙: 아래 영상, 키프레임, 공간 실측 수치에 눈에 보이는 사실만 근거로 판단하세요.',
    '- 미래 단계나 숨겨진 의도를 추측하지 말고, 실제 사람이 눈으로 보고 손으로 조작할 때 막히거나 혼란스러운 지점을 적대적(Adversarial)으로 찾으세요.',
  );

  if (packet.actorGoal) {
    sections.push('', '## 당사자 한 줄 목표 (Actor Goal)', `- ${packet.actorGoal}`);
  }

  sections.push(
    '',
    '## 현재까지 사용자가 겪은 흐름 (Visible History Up To Current Step)',
    historyLines,
    '',
    '## 시각 산출물 (Temporal Visual Artifacts)',
    `- 영상 (Video): ${temporalArtifact.videoPath}`,
    `- 키 입력 오버레이 (Keycast Overlay): ${temporalArtifact.keycastOverlayEnabled ? 'ON' : 'OFF'}`,
    '- 키프레임 (Keyframes):',
    keyframeLines,
    '',
    '## 외부 지각 스케치패드 실측치 (Externalized Perceptual Sketchpad)',
    `- 뷰포트 (Viewport): ${externalizedSketchpad.viewport.width} x ${externalizedSketchpad.viewport.height}`,
    `- 탈출 필요 횟수 (Escape Steps Required): ${externalizedSketchpad.escapeStepsRequired}`,
    `- 라이브 틱 박스 흔들림 (Box Variance Under Tick): ${externalizedSketchpad.boxVarianceUnderTickPx} px`,
    `- 가시 표면 목록 (Visible Surfaces, count=${externalizedSketchpad.visibleSurfaces.length}):`,
    surfaceLines,
    `- 표면 겹침 측정 (Measured Overlap Pairs, count=${externalizedSketchpad.overlapPairsPx2.length}):`,
    overlapLines,
    '',
    '## 판정 전 필수 관측 항목 (Required Readout Before Verdict)',
    '반드시 아래 4개 항목을 구체적 관측 사실로 먼저 작성한 뒤에만 PASS 또는 FAIL 판정을 내리세요.',
    '단순 1줄 PASS, 빈 항목, 또는 실측치와 모순되는 낙관적 PASS는 자동 무효 처리됩니다.',
    '',
    `1. \`${REQUIRED_READOUT_FIELDS[0]}\`: 화면 전체와 주변부에 보이는 패널, 버튼, 카드, 배지 개수와 의도치 않은 중복 여부를 직접 세어 기록하세요.`,
    `2. \`${REQUIRED_READOUT_FIELDS[1]}\`: 피곤한 첫 사용자가 3초 안에 시선이 가는 주 대상과 가림/겹침/잘림 발생 지점을 기록하세요.`,
    `3. \`${REQUIRED_READOUT_FIELDS[2]}\`: t0에서 t2까지 눈에 보이는 인과 변화, 흔들림 여부, 그리고 Esc 1회로 의도대로 탈출되는지 검증 결과를 기록하세요.`,
    `4. \`${REQUIRED_READOUT_FIELDS[3]}\`: 실제 사람이 여기서 멈칫하거나 "이게 뭐야?" 할 가장 강한 마찰 지점 1곳을 구체적으로 지목하세요.`,
    '',
    '## 응답 형식 (Required JSON Output)',
    '{',
    '  "verdict": "PASS | FAIL",',
    '  "contradictsSketchpad": false,',
    '  "readout": {',
    `    "${REQUIRED_READOUT_FIELDS[0]}": "<concrete observation>",`,
    `    "${REQUIRED_READOUT_FIELDS[1]}": "<concrete observation>",`,
    `    "${REQUIRED_READOUT_FIELDS[2]}": "<concrete observation>",`,
    `    "${REQUIRED_READOUT_FIELDS[3]}": "<concrete observation>"`,
    '  }',
    '}',
  );

  return sections.join('\n');
}
