/**
 * EGDeskVisualAudit.sys.mjs
 *
 * Layer A of the Two-Layer Visual & Decision-Model Self-Inspection Engine:
 * Deterministic leaf-element geometry inspector and Element Inventory (E1..En) extractor.
 *
 * Inspects every individual visual leaf element inside a card/region (not just
 * coarse outer card boxes):
 *   - inner leaf-pair overlaps (edge labels colliding with nodes/text, sibling collisions)
 *   - child text overflowing its parent node/cell box (> 1px)
 *   - text clipping (scrollWidth > clientWidth or scrollHeight > clientHeight)
 *   - unreadable rendered font size (fontSizePx * zoom < 11px)
 *   - empty or placeholder copy ("...", "TODO", "TBD", "Lorem ipsum", etc.)
 *   - outer card collisions with neighbor cards & HUD occlusion
 *
 * Dual-compatible with Gecko ChromeUtils.importESModule and Node.js ESM
 * (zero Node-only imports, zero module-level DOM assumptions).
 */

export const VISUAL_AUDIT_MIN_FONT_PX = 11;
export const VISUAL_AUDIT_MIN_SVG_FONT_PX = 9.5;
export const VISUAL_AUDIT_MAX_ELEMENTS = 120;
export const VISUAL_AUDIT_MAX_ELEMENTS_CAP = 240;
export const VISUAL_AUDIT_OVERLAP_MIN_PX2 = 0.5;
export const VISUAL_AUDIT_PARENT_OVERFLOW_PX = 1;

const MAX_TRAVERSAL_DEPTH = 64;
const MAX_CANDIDATE_SCAN = 2000;

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
// Non-rendered HTML table structural elements whose Gecko boxes span full columns/groups
// without being DOM ancestors of <th>/<td> cells.
const NON_VISUAL_STRUCTURAL_TAGS = new Set(['col', 'colgroup']);
const NON_VISUAL_ROLES = new Set(['table-col']);

// Roles where text is semantically expected when the element is a leaf (no tracked children).
const TEXT_EXPECTED_LEAF_ROLES = new Set([
  'heading',
  'paragraph',
  'list-item',
  'svg-text',
  'diagram-edge-label',
  'table-header',
  'table-cell',
  'chart-label',
  'artboard-step',
  'artboard-rule',
  'artboard-label',
  'connector-pill',
  'timeline-item',
  'layer-item',
  'approval-item',
  'badge',
  'label',
]);

// Placeholder detection patterns (checked on trimmed text of text-bearing leaf elements).
const ELLIPSIS_ONLY_RE = /^(?:\.{2,}|…+|\.\s*\.\s*\.|\?{2,}|-{3,}|—{2,}|_{2,})$/;
const PLACEHOLDER_EXACT_RE = /^(?:todo|tbd|tba|wip|fixme|xxx|placeholder|sample(?:\s+text)?|dummy(?:\s+text)?|insert\s+text(?:\s+here)?|coming\s+soon|n\/a|null|undefined|nan|\[object\s+object\]|내용\s*입력|입력\s*예정|임시\s*(?:텍스트|문구|내용|값|데이터)|미정|작성\s*중|테스트\s*(?:문구|내용|데이터)|더미(?:\s*(?:데이터|텍스트|문구|내용|값))?|예시\s*(?:텍스트|문구|내용|데이터)|샘플(?:\s*(?:텍스트|문구|내용|데이터|값))?)$/i;
// Linear-time O(N) inline placeholder matchers (bounded, disjoint character classes prevent ReDoS backtracking).
// Catches Korean-attached TODO/TBD/FIXME (e.g., "TODO확인", "기능TBD") while avoiding false positives inside
// real words like "nullable", "테스트 통과", "샘플링", "서류더미", or "autotodo".
const PLACEHOLDER_INLINE_RE = /\blorem\s+ipsum\b|(?<![A-Za-z0-9_])(?:todo|tbd|fixme)(?![A-Za-z0-9_])|\{\{[^{}\r\n]{1,80}\}\}|\[(?:placeholder|todo|tbd|insert[^\[\]\r\n]{0,80})\]|\[object\s+object\]|(?<![A-Za-z0-9_-])undefined(?![A-Za-z0-9_-])|(?<![A-Za-z0-9_/-])n\/a(?![A-Za-z0-9_/-])/i;
const PLACEHOLDER_KO_INLINE_RE = /(?:^|[\s[(\/·,:;])(?:테스트\s*(?:내용|데이터|문구)|예시\s*텍스트|임시\s*값|더미(?:\s*(?:데이터|텍스트|값|문구|내용)|(?=$|[\s\])\/·,:;]))|샘플(?:\s*(?:데이터|텍스트|값|문구|내용)|(?=$|[\s\])\/·,:;])))/;
const PLACEHOLDER_NULL_INLINE_RE = /(?:^|[\s:=(\[,])null(?=$|[\s,;)\]])/i;
// Case-sensitive NaN matcher so "NaN" / "값: NaN" are caught without matching lowercase words.
const PLACEHOLDER_NAN_RE = /(?<![A-Za-z0-9_-])NaN(?![A-Za-z0-9_-])/;

const WIDGET_CONTAINER_CLASSES = new Set([
  'egd-widget-card-body',
  'egd-widget-body',
  'egd-widget-flow-svg',
  'egd-widget-quadrant-svg',
  'egd-artboard-svg',
  'egd-widget-matrix',
  'egd-widget-bar-list',
  'egd-widget-metrics-grid',
  'egd-widget-timeline',
  'egd-widget-layers',
  'egd-widget-compare-grid',
  'egd-widget-approval',
]);

const EXPLICIT_WIDGET_CONTAINER_ROLES = new Set([
  'widget-body',
  'widget-container',
  'widget-svg',
  'widget-table',
  'widget-chart',
]);

const DIRECT_SVG_BOX_TAGS = new Set(['rect', 'polygon', 'ellipse', 'circle']);

function round2(n) {
  return Math.round(n * 100) / 100;
}

function safeTagName(node) {
  if (!node || typeof node !== 'object') return '';
  const raw = node.localName || node.tagName || node.nodeName || '';
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function safeGetAttr(node, name) {
  if (!node || typeof node !== 'object') return null;
  try {
    if (typeof node.getAttribute === 'function') {
      const val = node.getAttribute(name);
      if (val !== null && val !== undefined) return String(val);
    }
  } catch {}
  try {
    if (node.attrs && typeof node.attrs === 'object' && Object.hasOwn(node.attrs, name)) {
      const val = node.attrs[name];
      return val === null || val === undefined ? null : String(val);
    }
  } catch {}
  try {
    if (node.attributes && typeof node.attributes === 'object' && !Array.isArray(node.attributes)) {
      const raw = node.attributes[name];
      if (raw !== null && raw !== undefined) {
        return typeof raw === 'object' && 'value' in raw ? String(raw.value) : String(raw);
      }
    }
  } catch {}
  try {
    if (name.startsWith('data-') && node.dataset && typeof node.dataset === 'object') {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      if (Object.hasOwn(node.dataset, camel) && node.dataset[camel] !== undefined) {
        return String(node.dataset[camel]);
      }
    }
  } catch {}
  return null;
}

function getClassSet(node) {
  const out = new Set();
  if (!node || typeof node !== 'object') return out;
  try {
    const cl = node.classList;
    if (cl && typeof cl[Symbol.iterator] === 'function') {
      for (const item of cl) {
        if (typeof item === 'string' && item.trim()) out.add(item.trim());
      }
      if (out.size > 0) return out;
    }
  } catch {}
  let raw = '';
  try {
    if (typeof node.className === 'string') raw = node.className;
    else if (node.className && typeof node.className.baseVal === 'string') raw = node.className.baseVal;
  } catch {}
  if (!raw) {
    raw = safeGetAttr(node, 'class') || '';
  }
  if (raw) {
    for (const part of raw.split(/\s+/)) {
      if (part) out.add(part);
    }
  }
  return out;
}

function hasAnyClass(classSet, names) {
  for (const name of names) {
    if (classSet.has(name)) return true;
  }
  return false;
}

function getChildElements(node) {
  if (!node || typeof node !== 'object') return [];
  try {
    if (node.children && typeof node.children.length === 'number') {
      const list = [];
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i];
        if (child && typeof child === 'object' && (child.nodeType === undefined || child.nodeType === 1)) {
          list.push(child);
        }
      }
      return list;
    }
  } catch {}
  try {
    if (node.childNodes && typeof node.childNodes.length === 'number') {
      const list = [];
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i];
        if (child && typeof child === 'object' && child.nodeType === 1) {
          list.push(child);
        }
      }
      return list;
    }
  } catch {}
  return [];
}

function normalizeRect(raw, factor = 1) {
  if (!raw || typeof raw !== 'object') return null;
  let left, top, right, bottom, width, height;
  try {
    left = Number.isFinite(raw.left) ? raw.left : (Number.isFinite(raw.x) ? raw.x : NaN);
    top = Number.isFinite(raw.top) ? raw.top : (Number.isFinite(raw.y) ? raw.y : NaN);
    width = Number.isFinite(raw.width) ? raw.width : (Number.isFinite(raw.right) && Number.isFinite(left) ? raw.right - left : NaN);
    height = Number.isFinite(raw.height) ? raw.height : (Number.isFinite(raw.bottom) && Number.isFinite(top) ? raw.bottom - top : NaN);
    right = Number.isFinite(raw.right) ? raw.right : (Number.isFinite(left) && Number.isFinite(width) ? left + width : NaN);
    bottom = Number.isFinite(raw.bottom) ? raw.bottom : (Number.isFinite(top) && Number.isFinite(height) ? top + height : NaN);
  } catch {
    return null;
  }
  if (![left, top, right, bottom, width, height].every(Number.isFinite)) return null;
  if (width < 0 || height < 0 || right < left || bottom < top) return null;
  const scale = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const sLeft = round2(left * scale);
  const sTop = round2(top * scale);
  const sRight = round2(right * scale);
  const sBottom = round2(bottom * scale);
  const sWidth = round2(width * scale);
  const sHeight = round2(height * scale);
  if (![sLeft, sTop, sRight, sBottom, sWidth, sHeight].every(Number.isFinite)) return null;
  if (sWidth < 0 || sHeight < 0 || sRight < sLeft || sBottom < sTop) return null;
  return {
    left: sLeft,
    top: sTop,
    right: sRight,
    bottom: sBottom,
    width: sWidth,
    height: sHeight,
  };
}

function readNodeRect(node, factor = 1) {
  if (!node || typeof node !== 'object') return null;
  try {
    if (typeof node.getBoundingClientRect === 'function') {
      const rect = normalizeRect(node.getBoundingClientRect(), factor);
      if (rect) return rect;
    }
  } catch {}
  if (node.rect) return normalizeRect(node.rect, factor);
  return null;
}

function hasPositiveArea(rect) {
  return !!rect && rect.width > 0 && rect.height > 0 && rect.right > rect.left && rect.bottom > rect.top;
}

/**
 * For an SVG `<g>` diagram-node or diagram-edge-label in real browsers, `g.getBoundingClientRect()`
 * expands to encompass overflowing child `<text>`, hiding parent-box overflow. When the `<g>` has a
 * clear box/pill shape child (explicit `[data-egd-va-box]` / `.egd-widget-flow-box` /
 * `.egd-vw-node-box` / `.egd-widget-flow-edge-pill` / `.egd-widget-diagram-edge-label-pill` or a
 * single direct `<rect>` box alongside text children), use that shape's box rect for geometry.
 */
function resolveDiagramNodeRect(node, fallbackRect, factor = 1) {
  const tag = safeTagName(node);
  if (tag !== 'g') return fallbackRect;
  const children = getChildElements(node);
  if (!children.length) return fallbackRect;

  let explicitBox = null;
  const directShapes = [];
  for (const child of children) {
    const childTag = safeTagName(child);
    const childClasses = getClassSet(child);
    if (
      safeGetAttr(child, 'data-egd-va-box') !== null ||
      childClasses.has('egd-widget-flow-box') ||
      childClasses.has('egd-vw-node-box') ||
      childClasses.has('egd-widget-flow-edge-pill') ||
      childClasses.has('egd-widget-diagram-edge-label-pill')
    ) {
      explicitBox = child;
      break;
    }
    if (DIRECT_SVG_BOX_TAGS.has(childTag)) {
      directShapes.push(child);
    }
  }
  const boxNode = explicitBox || (directShapes.length === 1 ? directShapes[0] : null);
  if (!boxNode) return fallbackRect;
  const boxRect = readNodeRect(boxNode, factor);
  return hasPositiveArea(boxRect) ? boxRect : fallbackRect;
}

function resolveStyleReader(rootEl, options) {
  if (typeof options?.getComputedStyle === 'function') return options.getComputedStyle;
  try {
    const view = rootEl?.ownerDocument?.defaultView;
    if (typeof view?.getComputedStyle === 'function') {
      return (el) => view.getComputedStyle(el);
    }
  } catch {}
  if (typeof globalThis.getComputedStyle === 'function') {
    return (el) => globalThis.getComputedStyle(el);
  }
  return null;
}

function readComputedStyle(node, styleReader) {
  if (node && typeof node.computedStyle === 'object' && node.computedStyle !== null) {
    return node.computedStyle;
  }
  if (styleReader) {
    try {
      const css = styleReader(node);
      if (css && typeof css === 'object') return css;
    } catch {}
  }
  if (node && typeof node.style === 'object' && node.style !== null) {
    return node.style;
  }
  return null;
}

function isZeroOpacity(opacity) {
  if (typeof opacity === 'number') return opacity === 0;
  if (typeof opacity !== 'string') return false;
  const trimmed = opacity.trim();
  return trimmed !== '' && Number(trimmed) === 0;
}

const SR_ONLY_CLASSES = [
  'sr-only',
  'egd-visually-hidden',
  'egd-chat-sr-only',
  'egdesk-file-visually-hidden',
  'egd-switcher-calm-sr-only',
];
// Only clips that draw nothing at all. One side at 50% or inset(3px 8px round ...) still draws, so it must not match.
const EMPTY_CLIP_PATH_RE = /^inset\(\s*(50|100)%(?:\s+\1%){0,3}\s*\)$/i;
const EMPTY_CLIP_RECT_RE = /^rect\(\s*(?:0(?:px)?(?:\s*,\s*|\s+)){3}0(?:px)?\s*\)$|^rect\(\s*(?:1px(?:\s*,\s*|\s+)){3}1px\s*\)$/i;

/**
 * Text kept for screen readers only, never drawn. Size is no evidence: a drawn element
 * crushed to 1x1 is a real defect and stays in the audit.
 */
function isScreenReaderOnly(css, classes) {
  const overflow = String(css?.overflow || '').trim().toLowerCase();
  // The class hides nothing where its stylesheet does not reach, so a known other overflow wins over the name.
  if (hasAnyClass(classes, SR_ONLY_CLASSES) && (overflow === '' || overflow === 'hidden')) return true;
  if (overflow !== 'hidden') return false;
  if (EMPTY_CLIP_PATH_RE.test(String(css.clipPath || '').trim())) return true;
  // `clip` works on absolute and fixed boxes only.
  return /^(?:absolute|fixed)$/i.test(String(css.position || '').trim())
    && EMPTY_CLIP_RECT_RE.test(String(css.clip || '').trim());
}

function parseFontSizePx(node, css) {
  if (typeof node?.fontSizePx === 'number' && Number.isFinite(node.fontSizePx) && node.fontSizePx > 0) {
    return round2(node.fontSizePx);
  }
  const candidates = [
    css?.fontSize,
    css?.['font-size'],
    node?.style?.fontSize,
    node?.style?.['font-size'],
    safeGetAttr(node, 'font-size'),
  ];
  for (const raw of candidates) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return round2(raw);
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 64) continue;
      const m = /^(\d+(?:\.\d+)?)(?:\s*px)?$/i.exec(trimmed);
      if (m) {
        const val = Number(m[1]);
        if (Number.isFinite(val) && val > 0) return round2(val);
      }
    }
  }
  return null;
}

function parsePositiveNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function parseNonNegNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
  return 0;
}

function extractNodeText(node) {
  if (!node || typeof node !== 'object') return '';
  let raw = '';
  try {
    const tag = safeTagName(node);
    if ((tag === 'textarea' || tag === 'input') && typeof node.value === 'string' && node.value.trim()) {
      raw = node.value;
    } else if (tag === 'g') {
      const children = getChildElements(node);
      if (children.length > 0) {
        const parts = [];
        for (const ch of children) {
          if (safeTagName(ch) === 'title') continue;
          const t = extractNodeText(ch);
          if (t) parts.push(t);
        }
        raw = parts.join(' ');
      } else if (typeof node.textContent === 'string') {
        raw = node.textContent;
      } else if (typeof node.text === 'string') {
        raw = node.text;
      }
    } else if (typeof node.textContent === 'string') {
      raw = node.textContent;
    } else if (typeof node.text === 'string') {
      raw = node.text;
    } else if (typeof node.innerText === 'string') {
      raw = node.innerText;
    }
  } catch {}
  return raw.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// WCAG 2.1 Color Parsing, Compositing & Contrast Ratio Helpers
// ---------------------------------------------------------------------------

function parseCssColor(raw) {
  if (raw && typeof raw === 'object' && Number.isFinite(raw.r) && Number.isFinite(raw.g) && Number.isFinite(raw.b)) {
    const a = Number.isFinite(raw.a) ? Math.max(0, Math.min(1, raw.a)) : 1;
    return {
      r: Math.max(0, Math.min(255, raw.r)),
      g: Math.max(0, Math.min(255, raw.g)),
      b: Math.max(0, Math.min(255, raw.b)),
      a,
    };
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  const s = trimmed.toLowerCase();
  if (s === 'none' || s === 'inherit' || s === 'initial' || s === 'unset' || s === 'currentcolor') return null;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[0-9a-f]{3}$/.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{4}$/.test(hex)) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: parseInt(hex[3] + hex[3], 16) / 255,
      };
    }
    if (/^[0-9a-f]{6}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{8}$/.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  // rgb(r, g, b), rgba(r, g, b, a), rgb(r g b / a)
  const rgbMatch = /^rgba?\(\s*([0-9.]+%?)(?:\s*,\s*|\s+)([0-9.]+%?)(?:\s*,\s*|\s+)([0-9.]+%?)(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/.exec(s);
  if (!rgbMatch) return null;
  const parseChan = (tok) => {
    if (tok.endsWith('%')) {
      const p = Number(tok.slice(0, -1));
      return Number.isFinite(p) ? Math.max(0, Math.min(255, (p / 100) * 255)) : NaN;
    }
    const n = Number(tok);
    return Number.isFinite(n) ? Math.max(0, Math.min(255, n)) : NaN;
  };
  const r = parseChan(rgbMatch[1]);
  const g = parseChan(rgbMatch[2]);
  const b = parseChan(rgbMatch[3]);
  let a = 1;
  if (rgbMatch[4] !== undefined) {
    if (rgbMatch[4].endsWith('%')) {
      const p = Number(rgbMatch[4].slice(0, -1));
      a = Number.isFinite(p) ? Math.max(0, Math.min(1, p / 100)) : NaN;
    } else {
      const n = Number(rgbMatch[4]);
      a = Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : NaN;
    }
  }
  if (![r, g, b, a].every(Number.isFinite)) return null;
  return { r, g, b, a };
}

function compositeOverOpaque(fg, bg) {
  const a = Math.max(0, Math.min(1, fg.a));
  if (a >= 0.999) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  const inv = 1 - a;
  return {
    r: fg.r * a + bg.r * inv,
    g: fg.g * a + bg.g * inv,
    b: fg.b * a + bg.b * inv,
    a: 1,
  };
}

function formatRgbaCss(c) {
  if (!c) return null;
  const r = Math.round(c.r);
  const g = Math.round(c.g);
  const b = Math.round(c.b);
  if (c.a >= 0.999) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${round2(c.a)})`;
}

function srgbToLinear(c255) {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.04045 ? (s / 12.92) : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb) {
  return 0.2126 * srgbToLinear(rgb.r)
    + 0.7152 * srgbToLinear(rgb.g)
    + 0.0722 * srgbToLinear(rgb.b);
}

/**
 * Compute exact WCAG 2.1 contrast ratio between foreground and opaque background CSS colors.
 * Returns null if either color is absent, unparseable, or background is non-opaque.
 */
export function computeWcagContrastRatio(fgColor, bgColor) {
  const fgRaw = parseCssColor(fgColor);
  const bgRaw = parseCssColor(bgColor);
  if (!fgRaw || !bgRaw || bgRaw.a < 0.99) return null;
  const fg = compositeOverOpaque(fgRaw, bgRaw);
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bgRaw);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return round2((lighter + 0.05) / (darker + 0.05));
}

function isBoldFontWeight(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw >= 700;
  if (typeof raw !== 'string') return false;
  const s = raw.trim().toLowerCase();
  if (s === 'bold' || s === 'bolder') return true;
  const n = Number(s);
  return Number.isFinite(n) && n >= 700;
}

function parseSvgViewBox(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= 0 || parts[3] <= 0) return null;
  return { minX: parts[0], minY: parts[1], width: parts[2], height: parts[3] };
}

// 글자가 그림 틀 밖으로 나간 만큼(px). 글자 테두리에는 위아래로 빈 자리가 있어 그만큼은 넘쳐도 잘린 것이 아니다.
function measureSvgClip(rect, frame) {
  if (!hasPositiveArea(rect)) return null;
  const tolY = Math.max(2, rect.height * 0.2);
  const over = {
    left: frame.left - rect.left,
    right: rect.right - frame.right,
    top: frame.top - rect.top,
    bottom: rect.bottom - frame.bottom,
  };
  if (over.left <= 2 && over.right <= 2 && over.top <= tolY && over.bottom <= tolY) return null;
  return Object.fromEntries(Object.entries(over).map(([side, px]) => [side, round2(Math.max(0, px))]));
}

// 그린 것이 다 드는 viewBox. 지금 틀(xMidYMid meet 로 놓임)을 그대로 두고 모자란 쪽만 넓힌다.
// 틀이 바뀌면 배율도 바뀌고 글자 폭은 배율에 꼭 비례하지 않아, 넓히는 쪽에 여유를 둔다(긴 글일수록 넉넉히).
function viewBoxHoldingAll({ rect, viewBox: vb, scale }, drawnRects) {
  const originX = rect.left + (rect.width - vb.width * scale) / 2;
  const originY = rect.top + (rect.height - vb.height * scale) / 2;
  let [left, top, right, bottom] = [vb.minX, vb.minY, vb.minX + vb.width, vb.minY + vb.height];
  for (const drawn of drawnRects) {
    if (!drawn || (drawn.width <= 0 && drawn.height <= 0)) continue;
    const spare = Math.max(8, (drawn.width / scale) * 0.06);
    const [x1, y1] = [vb.minX + (drawn.left - originX) / scale, vb.minY + (drawn.top - originY) / scale];
    const [x2, y2] = [vb.minX + (drawn.right - originX) / scale, vb.minY + (drawn.bottom - originY) / scale];
    if (x1 < vb.minX) left = Math.min(left, Math.floor(x1 - spare));
    if (y1 < vb.minY) top = Math.min(top, Math.floor(y1 - 8));
    if (x2 > vb.minX + vb.width) right = Math.max(right, Math.ceil(x2 + spare));
    if (y2 > vb.minY + vb.height) bottom = Math.max(bottom, Math.ceil(y2 + 8));
  }
  return `${left} ${top} ${round2(right - left)} ${round2(bottom - top)}`;
}

function resolveAncestorBackground(rootEl, styleReader) {
  const chain = [];
  let cur = rootEl?.parentNode || rootEl?.parentElement || null;
  const seen = new Set();
  for (let hops = 0; cur && hops < 16; hops += 1) {
    if (seen.has(cur) || typeof cur !== 'object') break;
    seen.add(cur);
    const css = readComputedStyle(cur, styleReader);
    if (css) {
      const bgImg = css.backgroundImage ?? css['background-image'];
      if (typeof bgImg === 'string' && bgImg.trim() && bgImg.trim().toLowerCase() !== 'none') {
        return null;
      }
      const parsed = parseCssColor(css.backgroundColor ?? css['background-color']);
      if (parsed && parsed.a > 0) {
        chain.push(parsed);
        if (parsed.a >= 0.99) break;
      }
    }
    cur = cur.parentNode || cur.parentElement || null;
  }
  if (!chain.length || chain[chain.length - 1].a < 0.99) return null;
  let acc = { ...chain[chain.length - 1], a: 1 };
  for (let i = chain.length - 2; i >= 0; i -= 1) {
    acc = compositeOverOpaque(chain[i], acc);
  }
  return acc;
}

function resolveSvgGroupBoxBackground(node, styleReader, fallbackBg, invRectScale = 1) {
  const children = getChildElements(node);
  const textRects = [];
  for (const ch of children) {
    if (safeTagName(ch) === 'text') {
      const tr = readNodeRect(ch, invRectScale);
      if (tr && hasPositiveArea(tr)) textRects.push(tr);
    }
  }
  for (const child of children) {
    const childTag = safeTagName(child);
    const childClasses = getClassSet(child);
    if (childClasses.has('egd-widget-quad-dot') || childClasses.has('egd-vbrief-quad-dot') || childClasses.has('quad-dot')) continue;
    if (
      safeGetAttr(child, 'data-egd-va-box') !== null
      || childClasses.has('egd-widget-flow-box')
      || childClasses.has('egd-vw-node-box')
      || childClasses.has('egd-widget-flow-edge-pill')
      || childClasses.has('egd-widget-diagram-edge-label-pill')
      || (DIRECT_SVG_BOX_TAGS.has(childTag) && children.length <= 4)
    ) {
      if (safeGetAttr(child, 'data-egd-va-box') === null && textRects.length > 0) {
        const boxRect = readNodeRect(child, invRectScale);
        if (boxRect && hasPositiveArea(boxRect)) {
          const coversText = textRects.some((tr) => {
            const cx = (tr.left + tr.right) / 2;
            const cy = (tr.top + tr.bottom) / 2;
            return cx >= boxRect.left - 2 && cx <= boxRect.right + 2 && cy >= boxRect.top - 2 && cy <= boxRect.bottom + 2;
          });
          if (!coversText) continue;
        }
      }
      const boxCss = readComputedStyle(child, styleReader);
      const fillRaw = boxCss?.fill ?? safeGetAttr(child, 'fill');
      const parsed = parseCssColor(fillRaw);
      if (parsed && parsed.a >= 0.99) return { ...parsed, a: 1 };
      if (parsed && parsed.a > 0 && fallbackBg) return compositeOverOpaque(parsed, fallbackBg);
      break;
    }
  }
  return fallbackBg;
}

function classifyWidgetContainer(node, classes) {
  const tag = safeTagName(node);
  if (classes.has('egd-widget-card-body')) return 'widget-body';
  if (classes.has('egd-widget-body')) return 'widget-body';
  if (
    classes.has('egd-widget-flow-svg')
    || classes.has('egd-widget-quadrant-svg')
    || classes.has('egd-artboard-svg')
    || (tag === 'svg' && Array.from(classes).some((c) => c.startsWith('egd-widget-') || c.startsWith('egd-artboard-')))
  ) {
    return 'widget-svg';
  }
  if (classes.has('egd-widget-matrix')) return 'widget-table';
  if (classes.has('egd-widget-bar-list') || classes.has('egd-widget-metrics-grid')) return 'widget-chart';
  if (
    classes.has('egd-widget-timeline')
    || classes.has('egd-widget-layers')
    || classes.has('egd-widget-compare-grid')
    || classes.has('egd-widget-approval')
  ) {
    return 'widget-container';
  }
  return null;
}

function countWidgetContentItems(containerNode, kind) {
  let count = 0;
  const visited = new Set();
  const stack = [...getChildElements(containerNode)];
  let steps = 0;
  while (stack.length > 0 && steps < 400) {
    const cur = stack.pop();
    steps += 1;
    if (!cur || typeof cur !== 'object' || visited.has(cur)) continue;
    visited.add(cur);
    if (cur.hidden === true || safeGetAttr(cur, 'hidden') !== null) continue;
    const tag = safeTagName(cur);
    const cls = getClassSet(cur);
    if (kind === 'widget-svg') {
      if (
        cls.has('egd-widget-flow-node')
        || cls.has('egd-widget-quad-dot')
        || cls.has('egd-vw-node')
        || tag === 'text'
        || tag === 'rect'
        || tag === 'circle'
        || tag === 'path'
        || tag === 'polygon'
        || tag === 'ellipse'
        || tag === 'line'
        || tag === 'polyline'
      ) {
        count += 1;
        if (count >= 1) return count;
      }
    } else if (kind === 'widget-table') {
      if (tag === 'td' || (tag === 'tr' && cls.has('egd-widget-matrix-row'))) {
        count += 1;
        if (count >= 1) return count;
      }
    } else if (kind === 'widget-chart') {
      if (cls.has('egd-widget-bar-row') || cls.has('egd-widget-metric-tile')) {
        count += 1;
        if (count >= 1) return count;
      }
    } else {
      if (
        cls.has('egd-widget-flow-node')
        || cls.has('egd-widget-quad-dot')
        || cls.has('egd-widget-matrix-row')
        || cls.has('egd-widget-bar-row')
        || cls.has('egd-widget-metric-tile')
        || cls.has('egd-widget-compare-col')
        || cls.has('egd-widget-timeline-item')
        || cls.has('egd-widget-layer-band')
        || cls.has('egd-widget-approval-headline')
        || cls.has('egd-artboard-panel')
        || cls.has('egd-artboard-svg')
        || tag === 'td'
        || tag === 'li'
        || tag === 'text'
        || tag === 'p'
        || tag === 'h4'
        || tag === 'button'
      ) {
        count += 1;
        if (count >= 1) return count;
      }
    }
    const kids = getChildElements(cur);
    for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
  }
  if (count === 0) {
    const txt = extractNodeText(containerNode);
    if (txt.length > 0) return 1;
  }
  return count;
}

export function classifyVisualElement(node) {
  const tag = safeTagName(node);
  if (NON_VISUAL_STRUCTURAL_TAGS.has(tag)) {
    return null;
  }

  const explicitRole = safeGetAttr(node, 'data-egd-va-role');
  if (explicitRole && explicitRole.trim()) {
    const normRole = explicitRole.trim().toLowerCase();
    if (NON_VISUAL_ROLES.has(normRole)) {
      return null;
    }
    return normRole;
  }

  const classes = getClassSet(node);

  // Memo body textarea.
  if (tag === 'textarea') {
    return 'memo-body';
  }

  // Card titles (checked before generic heading tags).
  if (hasAnyClass(classes, ['egd-card-title', 'egd-memo-title', 'egd-result-card-title'])) {
    return 'card-title';
  }

  // Entity frame header & summary.
  if (classes.has('egd-entity-frame-title')) return 'frame-header';
  if (classes.has('egd-entity-frame-summary')) return 'frame-summary';

  // Canvas shape labels & artboard panel eyebrow.
  if (classes.has('egd-canvas-shape-label')) return 'shape-label';
  if (classes.has('egd-artboard-panel-eyebrow')) return 'panel-eyebrow';

  // Interactive widget controls.
  if (hasAnyClass(classes, ['egd-widget-approval-approve', 'egd-widget-approval-cancel', 'egd-widget-jump-btn'])) {
    return 'widget-action';
  }

  // Diagram SVG edge labels (checked before generic <text>).
  if (hasAnyClass(classes, ['egd-vw-edge-label', 'egd-widget-flow-edge-label'])) {
    return 'diagram-edge-label';
  }

  // Diagram SVG nodes.
  if (
    hasAnyClass(classes, ['egd-vw-node', 'egd-widget-flow-node']) ||
    (tag === 'g' && safeGetAttr(node, 'data-node-id') !== null)
  ) {
    return 'diagram-node';
  }

  // Generic SVG <text> elements (skip <tspan> to avoid duplicate bounding boxes).
  if (tag === 'text') {
    return 'svg-text';
  }

  // Connector pills & card chrome bars.
  if (classes.has('egd-desk-connector-pill')) return 'connector-pill';
  if (classes.has('egd-card-chrome-bar')) return 'chrome-bar';

  // Headings.
  if (
    HEADING_TAGS.has(tag) ||
    hasAnyClass(classes, ['egd-vw-title', 'egd-widget-title', 'egd-artboard-panel-title', 'egd-card-chrome-title'])
  ) {
    return 'heading';
  }

  // Table headers & cells.
  if (tag === 'th') return 'table-header';
  if (tag === 'td') return 'table-cell';

  // Compare cards & rows.
  if (hasAnyClass(classes, ['egd-vw-compare-card', 'egd-widget-compare-col', 'egd-widget-compare-card'])) {
    return 'compare-card';
  }
  if (hasAnyClass(classes, ['egd-vw-compare-row', 'egd-widget-compare-row', 'egd-widget-matrix-row', 'egd-widget-compare-verdict'])) {
    return 'compare-row';
  }

  // Chart bars, metrics & labels.
  if (hasAnyClass(classes, ['egd-vw-chart-bar', 'egd-widget-bar-row', 'egd-widget-bar-fill'])) {
    return 'chart-bar';
  }
  if (hasAnyClass(classes, [
    'egd-vw-chart-label', 'egd-widget-bar-label', 'egd-widget-bar-value',
    'egd-widget-bar-caption', 'egd-widget-metric-label', 'egd-widget-metric-value',
    'egd-widget-metric-delta', 'egd-widget-metric-caption',
  ])) {
    return 'chart-label';
  }
  if (classes.has('egd-widget-metric-tile')) return 'chart-metric';

  // Artboard panels, steps, rules & labels.
  if (hasAnyClass(classes, ['egd-artboard-panel', 'egd-vw-artboard-panel'])) return 'artboard-panel';
  if (hasAnyClass(classes, ['egd-artboard-step', 'egd-vw-artboard-step'])) return 'artboard-step';
  if (hasAnyClass(classes, ['egd-artboard-rule', 'egd-vw-artboard-rule', 'egd-artboard-rule-k', 'egd-artboard-rule-v'])) {
    return 'artboard-rule';
  }
  if (hasAnyClass(classes, ['egd-artboard-badge', 'egd-artboard-footer'])) return 'artboard-label';

  // Timeline, Layer, Approval & Badge visual widget leaves.
  if (hasAnyClass(classes, ['egd-widget-timeline-title', 'egd-widget-timeline-time'])) return 'timeline-item';
  if (hasAnyClass(classes, ['egd-widget-layer-title', 'egd-widget-layer-chip'])) return 'layer-item';
  if (hasAnyClass(classes, [
    'egd-widget-approval-headline', 'egd-widget-approval-target', 'egd-widget-approval-line',
    'egd-widget-approval-consequence', 'egd-widget-approval-status', 'egd-widget-approval-kind',
    'egd-widget-approval-decided-at', 'egd-widget-approval-error',
  ])) {
    return 'approval-item';
  }
  if (classes.has('egd-widget-badge')) return 'badge';

  // Paragraphs & list items.
  if (tag === 'p' || hasAnyClass(classes, ['egd-vw-paragraph', 'egd-widget-subtitle', 'egd-widget-compare-summary', 'egd-widget-timeline-detail'])) {
    return 'paragraph';
  }
  if (tag === 'li' || hasAnyClass(classes, ['egd-vw-list-item', 'egd-widget-timeline-item'])) {
    return 'list-item';
  }

  return null;
}

function resolveCardId(node, fallback) {
  const fromAttr =
    safeGetAttr(node, 'data-card-id') ||
    safeGetAttr(node, 'data-egd-card-id') ||
    safeGetAttr(node, 'data-view-id');
  if (fromAttr && fromAttr.trim()) return fromAttr.trim();
  if (typeof node?.cardId === 'string' && node.cardId.trim()) return node.cardId.trim();
  return fallback ?? null;
}

/**
 * Checks whether a string is empty/meaningless placeholder copy ("...", "TODO", "TBD", "Lorem ipsum",
 * Korean junk/placeholder copy, runtime leak strings like "null"/"undefined"/"NaN"/"[object Object]", etc.).
 */
export function isPlaceholderText(text, { allowEmpty = false } = {}) {
  const trimmed = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!trimmed) return !allowEmpty;
  if (ELLIPSIS_ONLY_RE.test(trimmed)) return true;
  if (PLACEHOLDER_EXACT_RE.test(trimmed)) return true;
  if (PLACEHOLDER_INLINE_RE.test(trimmed)) return true;
  if (PLACEHOLDER_KO_INLINE_RE.test(trimmed)) return true;
  if (PLACEHOLDER_NULL_INLINE_RE.test(trimmed)) return true;
  if (PLACEHOLDER_NAN_RE.test(trimmed)) return true;
  return false;
}

/**
 * selectBalancedVisualElements(input, options = {})
 *
 * Distributes element slots fairly across multiple cards (up to maxElements, default 120,
 * configurable up to VISUAL_AUDIT_MAX_ELEMENTS_CAP = 240) so every card on a dense board
 * receives a guaranteed fair quota before remaining slots are distributed round-robin.
 * Accepts either:
 *   - flat Array<Element> (grouped by el.cardId),
 *   - Array<{ cardId, elements }> (per-card inventories), or
 *   - Array<Array<Element>> (per-card element arrays).
 */
export function selectBalancedVisualElements(input, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxElements = Number.isInteger(opts.maxElements) && opts.maxElements > 0
    ? Math.min(VISUAL_AUDIT_MAX_ELEMENTS_CAP, opts.maxElements)
    : VISUAL_AUDIT_MAX_ELEMENTS;
  const renumber = opts.renumber === true;

  const groupMap = new Map();
  const pushToGroup = (cardKey, item) => {
    if (!item || typeof item !== 'object') return;
    let grp = groupMap.get(cardKey);
    if (!grp) {
      grp = { cardKey, items: [] };
      groupMap.set(cardKey, grp);
    }
    grp.items.push(item);
  };

  if (Array.isArray(input)) {
    input.forEach((entry, idx) => {
      if (Array.isArray(entry)) {
        const fallbackKey = `card_group_${idx + 1}`;
        for (const el of entry) {
          if (!el || typeof el !== 'object') continue;
          const cid = typeof el.cardId === 'string' && el.cardId.trim() ? el.cardId.trim() : fallbackKey;
          pushToGroup(cid, el);
        }
      } else if (entry && typeof entry === 'object' && Array.isArray(entry.elements)) {
        const groupKey = typeof entry.cardId === 'string' && entry.cardId.trim()
          ? entry.cardId.trim()
          : `card_group_${idx + 1}`;
        for (const el of entry.elements) {
          if (!el || typeof el !== 'object') continue;
          const withCard = (!el.cardId && groupKey) ? { ...el, cardId: groupKey } : el;
          pushToGroup(groupKey, withCard);
        }
      } else if (entry && typeof entry === 'object') {
        const cid = typeof entry.cardId === 'string' && entry.cardId.trim()
          ? entry.cardId.trim()
          : '__default__';
        pushToGroup(cid, entry);
      }
    });
  }

  const groups = Array.from(groupMap.values()).filter((g) => g.items.length > 0);
  let totalCandidates = 0;
  for (const g of groups) totalCandidates += g.items.length;

  const selectedPerGroup = groups.map(() => 0);
  if (totalCandidates <= maxElements) {
    groups.forEach((g, idx) => { selectedPerGroup[idx] = g.items.length; });
  } else {
    let remaining = maxElements;
    // Water-filling fair quota: give every card an equal guaranteed floor first,
    // then distribute leftover slots round-robin so cards #5..12 are never starved.
    let progress = true;
    while (remaining > 0 && progress) {
      progress = false;
      const activeIndices = [];
      for (let i = 0; i < groups.length; i += 1) {
        if (selectedPerGroup[i] < groups[i].items.length) activeIndices.push(i);
      }
      if (activeIndices.length === 0) break;
      const share = Math.floor(remaining / activeIndices.length);
      if (share >= 1) {
        for (const idx of activeIndices) {
          const avail = groups[idx].items.length - selectedPerGroup[idx];
          const take = Math.min(avail, share);
          selectedPerGroup[idx] += take;
          remaining -= take;
          if (take > 0) progress = true;
        }
      } else {
        for (const idx of activeIndices) {
          if (remaining <= 0) break;
          selectedPerGroup[idx] += 1;
          remaining -= 1;
          progress = true;
        }
      }
    }
  }

  const rawSelected = [];
  const perCardCounts = Object.create(null);
  let seq = 1;
  groups.forEach((g, idx) => {
    const count = selectedPerGroup[idx];
    if (count <= 0) return;
    perCardCounts[g.cardKey] = count;
    const slice = g.items.slice(0, count);
    if (!renumber) {
      for (const item of slice) rawSelected.push(item);
      return;
    }
    const idMap = new Map();
    const mapped = slice.map((item, itemIdx) => {
      const nextId = `E${seq++}`;
      if (typeof item.id === 'string' && item.id) {
        let list = idMap.get(item.id);
        if (!list) {
          list = [];
          idMap.set(item.id, list);
        }
        list.push({ itemIdx, nextId });
      }
      return { item, itemIdx, nextId };
    });
    const resolveMappedId = (refId, childItemIdx) => {
      if (typeof refId !== 'string' || !refId) return null;
      const list = idMap.get(refId);
      if (!list || list.length === 0) return null;
      let chosen = null;
      for (const cand of list) {
        if (cand.itemIdx === childItemIdx) continue;
        if (cand.itemIdx < childItemIdx || chosen === null) chosen = cand;
        else break;
      }
      return chosen ? chosen.nextId : null;
    };
    for (const { item, itemIdx, nextId } of mapped) {
      const nextParent = resolveMappedId(item.parentId, itemIdx);
      const nextAncestors = Array.isArray(item.ancestors)
        ? item.ancestors.map((a) => resolveMappedId(a, itemIdx)).filter(Boolean)
        : (nextParent ? [nextParent] : []);
      rawSelected.push({
        ...item,
        id: nextId,
        parentId: nextParent,
        ancestors: nextAncestors,
      });
    }
  });

  return {
    elements: rawSelected,
    elementCount: rawSelected.length,
    totalCandidates,
    truncated: totalCandidates > rawSelected.length,
    cardCount: groups.length,
    maxElements,
    perCardCounts: { ...perCardCounts },
  };
}

/**
 * extractVisualElementInventory(rootEl, options = {})
 *
 * Traverses `rootEl` (real Gecko/HTML/SVG DOM or mock DOM tree) and extracts
 * every meaningful visual/leaf element E1..En (up to VISUAL_AUDIT_MAX_ELEMENTS).
 */
export function extractVisualElementInventory(rootEl, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const maxElements = Number.isInteger(opts.maxElements) && opts.maxElements > 0
    ? Math.min(VISUAL_AUDIT_MAX_ELEMENTS_CAP, opts.maxElements)
    : VISUAL_AUDIT_MAX_ELEMENTS;
  const includeHidden = opts.includeHidden === true;
  const includeRoot = opts.includeRoot === true;

  const rootZoom =
    parsePositiveNumber(opts.zoom) ??
    parsePositiveNumber(rootEl?.zoom) ??
    parsePositiveNumber(safeGetAttr(rootEl, 'data-zoom')) ??
    1;
  // When auditing elements inside a CSS-scaled canvas (`transform: scale(rectScale)`),
  // normalize inner `getBoundingClientRect()` measurements by `1 / rectScale` back into
  // 1.0x card-local CSS pixels so parent-overflow and leaf-overlap tolerances stay
  // zoom-invariant (matching unscaled scrollWidth/clientWidth/fontSizePx).
  const rectScale = parsePositiveNumber(opts.rectScale) ?? 1;
  const invRectScale = rectScale === 1 ? 1 : (1 / rectScale);
  const rootCardId =
    (typeof opts.cardId === 'string' && opts.cardId.trim() ? opts.cardId.trim() : null) ??
    resolveCardId(rootEl, null);
  const explicitCardRect = normalizeRect(opts.cardRect);
  const cardRect = explicitCardRect || readNodeRect(rootEl, 1);

  if (!rootEl || typeof rootEl !== 'object') {
    return {
      cardId: rootCardId,
      zoom: rootZoom,
      rectScale,
      cardRect,
      elements: [],
      widgetContainers: [],
      elementCount: 0,
      totalCandidates: 0,
      truncated: false,
    };
  }

  const styleReader = resolveStyleReader(rootEl, opts);
  const initialBg = resolveAncestorBackground(rootEl, styleReader);
  const candidates = [];
  const widgetContainers = [];
  const svgFrames = [];
  const visited = new Set();
  let totalCandidates = 0;

  function visit(node, ancestorIds, currentCardId, depth, isRoot, inheritedBg, currentSvgScale, currentFrame) {
    if (!node || typeof node !== 'object' || depth > MAX_TRAVERSAL_DEPTH || totalCandidates >= MAX_CANDIDATE_SCAN) {
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);

    if (node.nodeType !== undefined && node.nodeType !== 1) return;

    const nodeTag = safeTagName(node);
    if (NON_VISUAL_STRUCTURAL_TAGS.has(nodeTag)) return;

    const css = readComputedStyle(node, styleReader);
    const classes = getClassSet(node);
    if (!includeHidden) {
      if (node.hidden === true || safeGetAttr(node, 'hidden') !== null) return;
      if (css?.display === 'none' || isZeroOpacity(css?.opacity)) return;
      if (isScreenReaderOnly(css, classes)) return;
      if (
        classes.has('egd-desk-connector-pill')
        && (safeGetAttr(node, 'data-pill-occluded') === '1' || safeGetAttr(node, 'data-connector-occluded') === 'true' || safeGetAttr(node, 'data-connector-quiet') === 'true')
      ) {
        return;
      }
    }

    const nodeHiddenSelf = !includeHidden && (css?.visibility === 'hidden' || css?.visibility === 'collapse');
    const nextCardId = resolveCardId(node, currentCardId);
    const children = getChildElements(node);

    // Resolve effective opaque background for WCAG contrast checking.
    let nodeBg = inheritedBg;
    if (css) {
      const bgImg = css.backgroundImage ?? css['background-image'];
      if (typeof bgImg === 'string' && bgImg.trim() && bgImg.trim().toLowerCase() !== 'none') {
        nodeBg = null;
      } else {
        const parsedBg = parseCssColor(css.backgroundColor ?? css['background-color'] ?? node.backgroundColor);
        if (parsedBg && parsedBg.a > 0) {
          if (parsedBg.a >= 0.99) nodeBg = { ...parsedBg, a: 1 };
          else if (inheritedBg) nodeBg = compositeOverOpaque(parsedBg, inheritedBg);
          else nodeBg = null;
        }
      }
    } else if (node.backgroundColor) {
      const parsedBg = parseCssColor(node.backgroundColor);
      if (parsedBg && parsedBg.a >= 0.99) nodeBg = { ...parsedBg, a: 1 };
    }

    // Track SVG viewBox downscale factor for <text> children inside this <svg>.
    let nextSvgScale = currentSvgScale;
    let nextFrame = currentFrame;
    if (nodeTag === 'svg') {
      const vb = parseSvgViewBox(safeGetAttr(node, 'viewBox'));
      const svgRect = readNodeRect(node, invRectScale);
      if (vb && hasPositiveArea(svgRect)) {
        const rawScale = Math.min(svgRect.width / vb.width, svgRect.height / vb.height);
        if (Number.isFinite(rawScale) && rawScale > 0) {
          nextSvgScale = Math.round(rawScale * 10000) / 10000;
          // AI 가 좌표를 직접 적는 아트보드 그림은 틀 밖이 잘린다. 그 안의 글자를 틀과 견주려고 틀을 내려보낸다.
          if (classes.has('egd-artboard-svg') && css?.overflow !== 'visible') {
            nextFrame = { rect: svgRect, viewBox: vb, scale: rawScale, drawn: children, clipped: [] };
            svgFrames.push(nextFrame);
          }
        }
      }
    }

    // Record widget containers (without polluting elements[]) for empty/collapsed & vertical-overflow checks.
    if (!nodeHiddenSelf) {
      const containerKind = classifyWidgetContainer(node, classes);
      if (containerKind) {
        const cRect = readNodeRect(node, invRectScale);
        const rawStyleW = String(node.style?.width || '').trim();
        const rawStyleH = String(node.style?.height || '').trim();
        const hasExplicitZeroStyle = /^(?:0|0px)$/i.test(rawStyleW)
          || /^(?:0|0px)$/i.test(rawStyleH)
          || safeGetAttr(node, 'width') === '0'
          || safeGetAttr(node, 'height') === '0';
        const isWidgetCardBody = classes.has('egd-widget-card-body');
        const cid = safeGetAttr(node, 'data-widget-id')
          || safeGetAttr(node, 'id')
          || (typeof node.id === 'string' && node.id.trim() ? node.id.trim() : '')
          || `${containerKind}_${widgetContainers.length + 1}`;
        widgetContainers.push({
          id: cid,
          kind: containerKind,
          isWidgetCardBody,
          className: Array.from(classes).join(' '),
          cardId: nextCardId,
          rect: cRect,
          scrollWidth: parseNonNegNumber(node.scrollWidth),
          clientWidth: parseNonNegNumber(node.clientWidth),
          scrollHeight: parseNonNegNumber(node.scrollHeight),
          clientHeight: parseNonNegNumber(node.clientHeight),
          contentItemCount: countWidgetContentItems(node, containerKind),
          isRealDom: typeof node.getClientRects === 'function',
          hasExplicitRect: Boolean(node.rect && typeof node.rect === 'object') || Boolean(node._customRect),
          hasExplicitZeroStyle,
          fromSnapshot: false,
        });
      }
    }

    let nextAncestors = ancestorIds;
    const role = (!isRoot || includeRoot || children.length === 0) ? classifyVisualElement(node) : null;
    const childBg = nodeTag === 'g' ? resolveSvgGroupBoxBackground(node, styleReader, nodeBg, invRectScale) : nodeBg;

    if (role && !nodeHiddenSelf) {
      const scaledRect = readNodeRect(node, invRectScale);
      const rect = (role === 'diagram-node' || role === 'diagram-edge-label')
        ? resolveDiagramNodeRect(node, scaledRect, invRectScale)
        : scaledRect;
      // Record elements with a valid rect (or meaningful leaf text even if rect is zero-sized).
      if (rect) {
        totalCandidates += 1;
        const tempId = `T${totalCandidates}`;
        const parentId = ancestorIds.length > 0 ? ancestorIds[ancestorIds.length - 1] : null;
        const nodeZoom = parsePositiveNumber(node.zoom) ?? rootZoom;
        const fontSizePx = parseFontSizePx(node, css);
        const rawFg = nodeTag === 'text'
          ? (css?.fill ?? safeGetAttr(node, 'fill') ?? css?.color ?? node.color)
          : (css?.color ?? node.color);
        const parsedFg = parseCssColor(rawFg);
        const fgColorCss = parsedFg ? formatRgbaCss(parsedFg) : null;
        const bgColorCss = nodeBg ? formatRgbaCss(nodeBg) : null;
        const rawWeight = css?.fontWeight ?? css?.['font-weight'] ?? node.fontWeight ?? safeGetAttr(node, 'font-weight');
        const fontWeight = (rawWeight !== undefined && rawWeight !== null && String(rawWeight).trim() !== '')
          ? String(rawWeight).trim()
          : null;
        const disabled = node.disabled === true
          || safeGetAttr(node, 'disabled') !== null
          || safeGetAttr(node, 'aria-disabled') === 'true';
        const isSvgText = nodeTag === 'text' || role === 'svg-text' || role === 'diagram-edge-label';
        const svgScale = parsePositiveNumber(node.svgScale)
          ?? (isSvgText ? nextSvgScale : null);
        const effectiveFontSizePx = (fontSizePx !== null && (svgScale !== null || nodeZoom !== 1))
          ? round2(fontSizePx * (svgScale ?? 1) * nodeZoom)
          : null;

        const item = {
          id: tempId,
          role,
          tag: nodeTag || 'unknown',
          text: extractNodeText(node),
          rect,
          parentId,
          ancestors: [...ancestorIds],
          scrollWidth: parseNonNegNumber(node.scrollWidth),
          clientWidth: parseNonNegNumber(node.clientWidth),
          scrollHeight: parseNonNegNumber(node.scrollHeight),
          clientHeight: parseNonNegNumber(node.clientHeight),
          fontSizePx,
          zoom: nodeZoom,
          cardId: nextCardId,
          ...(svgScale !== null ? { svgScale } : {}),
          ...(effectiveFontSizePx !== null ? { effectiveFontSizePx } : {}),
          ...(fgColorCss ? { color: fgColorCss } : {}),
          ...(bgColorCss ? { backgroundColor: bgColorCss } : {}),
          ...(fontWeight ? { fontWeight } : {}),
          ...(disabled ? { disabled: true } : {}),
        };
        candidates.push(item);
        if (isSvgText && nextFrame && item.text) {
          const svgClip = measureSvgClip(rect, nextFrame.rect);
          if (svgClip) {
            item.svgClip = svgClip;
            nextFrame.clipped.push(item);
          }
        }
        nextAncestors = [...ancestorIds, tempId];
      }
    }

    // Do not descend into SVG <text> children (<tspan>) to avoid redundant leaf entries.
    if (nodeTag === 'text') return;

    for (const child of children) {
      visit(child, nextAncestors, nextCardId, depth + 1, false, childBg, nextSvgScale, nextFrame);
    }
  }

  visit(rootEl, [], rootCardId, 0, true, initialBg, null, null);
  for (const frame of svgFrames) {
    if (!frame.clipped.length) continue;
    const viewBox = viewBoxHoldingAll(frame, frame.drawn.map(node => readNodeRect(node, invRectScale)));
    for (const item of frame.clipped) item.svgClip.viewBox = viewBox;
  }

  const balanced = selectBalancedVisualElements(candidates, { maxElements, renumber: true });

  return {
    cardId: rootCardId,
    zoom: rootZoom,
    rectScale,
    cardRect,
    elements: balanced.elements,
    widgetContainers,
    elementCount: balanced.elements.length,
    totalCandidates,
    truncated: totalCandidates > balanced.elements.length,
  };
}

function rectIntersectionArea(a, b) {
  if (!hasPositiveArea(a) || !hasPositiveArea(b)) return 0;
  const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  if (overlapW <= 0) return 0;
  const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (overlapH <= 0) return 0;
  return overlapW * overlapH;
}

function normalizeNamedRect(entry, fallbackId) {
  if (!entry || typeof entry !== 'object') return null;
  const rect = normalizeRect(entry.rect ?? entry);
  if (!hasPositiveArea(rect)) return null;
  const rawId = entry.id ?? entry.cardId ?? entry.label ?? entry.name ?? fallbackId;
  const id = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : fallbackId;
  return { id, rect };
}

function unionRects(elements) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let found = false;
  for (const el of elements) {
    if (!hasPositiveArea(el.rect)) continue;
    found = true;
    if (el.rect.left < left) left = el.rect.left;
    if (el.rect.top < top) top = el.rect.top;
    if (el.rect.right > right) right = el.rect.right;
    if (el.rect.bottom > bottom) bottom = el.rect.bottom;
  }
  if (!found) return null;
  return normalizeRect({ left, top, right, bottom });
}

function normalizeElementInput(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const rect = normalizeRect(raw.rect);
  if (!rect) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `E${index + 1}`;
  const parentId = typeof raw.parentId === 'string' && raw.parentId.trim() ? raw.parentId.trim() : null;
  const ancestors = Array.isArray(raw.ancestors)
    ? raw.ancestors.filter((a) => typeof a === 'string' && a.trim())
    : (parentId ? [parentId] : []);
  const svgScale = parsePositiveNumber(raw.svgScale);
  const effectiveFontSizePx = parsePositiveNumber(raw.effectiveFontSizePx);
  const effectiveFontPx = parsePositiveNumber(raw.effectiveFontPx);
  const color = typeof raw.color === 'string' && raw.color.trim() ? raw.color.trim() : null;
  const backgroundColor = typeof raw.backgroundColor === 'string' && raw.backgroundColor.trim() ? raw.backgroundColor.trim() : null;
  const fontWeight = (raw.fontWeight !== undefined && raw.fontWeight !== null && String(raw.fontWeight).trim() !== '')
    ? String(raw.fontWeight).trim()
    : null;
  const itemCount = Number.isInteger(raw.itemCount) && raw.itemCount >= 0
    ? raw.itemCount
    : (Number.isInteger(raw.contentItemCount) && raw.contentItemCount >= 0 ? raw.contentItemCount : null);
  return {
    id,
    role: typeof raw.role === 'string' && raw.role.trim() ? raw.role.trim().toLowerCase() : 'element',
    tag: typeof raw.tag === 'string' && raw.tag.trim() ? raw.tag.trim().toLowerCase() : 'unknown',
    text: typeof raw.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim() : '',
    rect,
    parentId,
    ancestors,
    scrollWidth: parseNonNegNumber(raw.scrollWidth),
    clientWidth: parseNonNegNumber(raw.clientWidth),
    scrollHeight: parseNonNegNumber(raw.scrollHeight),
    clientHeight: parseNonNegNumber(raw.clientHeight),
    fontSizePx: parsePositiveNumber(raw.fontSizePx),
    zoom: parsePositiveNumber(raw.zoom) ?? 1,
    cardId: typeof raw.cardId === 'string' && raw.cardId.trim() ? raw.cardId.trim() : null,
    ...(svgScale !== null ? { svgScale } : {}),
    ...(raw.svgClip && typeof raw.svgClip === 'object' ? { svgClip: raw.svgClip } : {}),
    ...(effectiveFontSizePx !== null ? { effectiveFontSizePx } : {}),
    ...(effectiveFontPx !== null ? { effectiveFontPx } : {}),
    ...(color ? { color } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
    ...(fontWeight ? { fontWeight } : {}),
    ...(raw.disabled === true ? { disabled: true } : {}),
    ...(itemCount !== null ? { contentItemCount: itemCount } : {}),
  };
}

function buildAncestorSets(elements) {
  const indicesById = new Map();
  elements.forEach((el, idx) => {
    let list = indicesById.get(el.id);
    if (!list) {
      list = [];
      indicesById.set(el.id, list);
    }
    list.push(idx);
  });
  const resolveRefIndex = (refId, childIdx) => {
    const candidates = indicesById.get(refId);
    if (!candidates || candidates.length === 0) return -1;
    const childCardId = elements[childIdx].cardId;
    const compatible = candidates.filter((idx) => {
      if (idx === childIdx) return false;
      const candCardId = elements[idx].cardId;
      if (childCardId && candCardId && candCardId !== childCardId) return false;
      return true;
    });
    if (compatible.length === 0) return -1;
    const exactCard = compatible.filter((idx) => elements[idx].cardId === childCardId);
    const pool = exactCard.length > 0 ? exactCard : compatible;
    let chosen = -1;
    for (const idx of pool) {
      if (idx < childIdx || chosen === -1) chosen = idx;
      else break;
    }
    return chosen;
  };
  const parentIndexByIdx = new Array(elements.length).fill(-1);
  const ancestorMap = new Array(elements.length);
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    const set = new Set();
    for (const ancId of el.ancestors) {
      const ancIdx = resolveRefIndex(ancId, i);
      if (ancIdx >= 0) set.add(ancIdx);
    }
    let curIdx = el.parentId ? resolveRefIndex(el.parentId, i) : -1;
    parentIndexByIdx[i] = curIdx;
    let hops = 0;
    const walked = new Set();
    while (curIdx >= 0 && hops < MAX_TRAVERSAL_DEPTH && !walked.has(curIdx) && curIdx !== i) {
      walked.add(curIdx);
      set.add(curIdx);
      const nextParentId = elements[curIdx].parentId;
      curIdx = nextParentId ? resolveRefIndex(nextParentId, curIdx) : -1;
      hops += 1;
    }
    ancestorMap[i] = set;
  }
  return { parentIndexByIdx, ancestorMap };
}

function readWorldGeomForCard(cid, fallbackRect, cardWorldRect, cardWorldRects, rootCardId) {
  const isValidRawGeom = (g) => Boolean(
    g && typeof g === 'object'
    && Number.isFinite(g.x) && Number.isFinite(g.y)
    && Number.isFinite(g.width) && g.width > 0
    && Number.isFinite(g.height) && g.height > 0,
  );
  let raw = null;
  if (cid && cardWorldRects) {
    try {
      if (typeof cardWorldRects.get === 'function') raw = cardWorldRects.get(cid) ?? null;
      else if (typeof cardWorldRects === 'object' && Object.hasOwn(cardWorldRects, cid)) raw = cardWorldRects[cid];
    } catch {}
  }
  if (!isValidRawGeom(raw) && cardWorldRect && (!cid || cid === rootCardId || cid === 'CARD')) {
    raw = cardWorldRect;
  }
  if (isValidRawGeom(raw)) {
    return {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
      width: Math.max(120, Math.round(raw.width)),
      height: Math.max(100, Math.round(raw.height)),
    };
  }
  if (hasPositiveArea(fallbackRect)) {
    return {
      x: Math.round(fallbackRect.left),
      y: Math.round(fallbackRect.top),
      width: Math.max(120, Math.round(fallbackRect.width)),
      height: Math.max(100, Math.round(fallbackRect.height)),
    };
  }
  return { x: 180, y: 140, width: 460, height: 280 };
}

function findCollisionFreeScreenShift(baseRect, blockers, gap = 36, overlapThresholdPx2 = VISUAL_AUDIT_OVERLAP_MIN_PX2) {
  if (!hasPositiveArea(baseRect)) return { dx: 0, dy: 0 };
  const minOverlap = Number.isFinite(overlapThresholdPx2) && overlapThresholdPx2 >= 0
    ? overlapThresholdPx2
    : VISUAL_AUDIT_OVERLAP_MIN_PX2;
  const activeBlockers = (Array.isArray(blockers) ? blockers : [])
    .map((b) => {
      if (b && typeof b === 'object' && b.rect && hasPositiveArea(b.rect)) {
        const thresh = Number.isFinite(b.thresholdPx2) && b.thresholdPx2 >= 0 ? b.thresholdPx2 : minOverlap;
        return { rect: b.rect, thresholdPx2: thresh };
      }
      return hasPositiveArea(b) ? { rect: b, thresholdPx2: minOverlap } : null;
    })
    .filter(Boolean);
  if (!activeBlockers.length) return { dx: 0, dy: 0 };
  const collidingBlockers = activeBlockers.filter((b) => rectIntersectionArea(baseRect, b.rect) > b.thresholdPx2);
  if (!collidingBlockers.length) return { dx: 0, dy: 0 };
  const collidesAny = (cand) => activeBlockers.some((b) => rectIntersectionArea(cand, b.rect) > b.thresholdPx2);
  const candidates = [];
  const pushShift = (dx, dy) => {
    const rdx = Math.round(dx);
    const rdy = Math.round(dy);
    const cand = {
      left: baseRect.left + rdx,
      top: baseRect.top + rdy,
      right: baseRect.right + rdx,
      bottom: baseRect.bottom + rdy,
      width: baseRect.width,
      height: baseRect.height,
    };
    if (!collidesAny(cand)) {
      candidates.push({ dx: rdx, dy: rdy, dist: Math.hypot(rdx, rdy) });
    }
  };

  for (const { rect: b } of collidingBlockers) {
    pushShift((b.right + gap) - baseRect.left, 0);
    pushShift(0, (b.bottom + gap) - baseRect.top);
    pushShift((b.left - gap - baseRect.width) - baseRect.left, 0);
    pushShift(0, (b.top - gap - baseRect.height) - baseRect.top);
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.dist - b.dist);
    return { dx: candidates[0].dx, dy: candidates[0].dy };
  }
  // Guaranteed exterior fallback clearing all known blockers
  let maxRight = baseRect.right;
  let maxBottom = baseRect.bottom;
  for (const { rect: b } of activeBlockers) {
    if (b.right > maxRight) maxRight = b.right;
    if (b.bottom > maxBottom) maxBottom = b.bottom;
  }
  const shiftRight = { dx: Math.round((maxRight + gap) - baseRect.left), dy: 0 };
  const shiftDown = { dx: 0, dy: Math.round((maxBottom + gap) - baseRect.top) };
  return Math.abs(shiftRight.dx) <= Math.abs(shiftDown.dy) ? shiftRight : shiftDown;
}

function buildVisualAuditRepairSuggestions({
  defects,
  warnings,
  cardId,
  cardRect,
  allBoardCards,
  hudRectsNorm,
  frameHeaderRectsNorm,
  frameMemberRectById = null,
  connectorPillRectsNorm = [],
  cardWorldRect,
  cardWorldRects,
  useWorldRectsForBoard = true,
  rectScale,
  overlapThresholdPx2 = VISUAL_AUDIT_OVERLAP_MIN_PX2,
  movableCardIds = null,
}) {
  const suggestions = [];
  const cardRectById = new Map(allBoardCards.map((c) => [c.id, c.rect]));
  const scale = Number.isFinite(rectScale) && rectScale > 0 ? rectScale : 1;

  // 1. resize_card (grouped by cardId for text_clipping / text_overflow_parent / parent_overflow / widget_body_scroll_overflow)
  const resizeGroups = new Map();
  for (const d of defects) {
    if (
      d.code !== 'text_clipping'
      && d.code !== 'text_overflow_parent'
      && d.code !== 'parent_overflow'
      && d.code !== 'widget_body_scroll_overflow'
    ) continue;
    const cid = d.cardId || cardId || 'CARD';
    let entry = resizeGroups.get(cid);
    if (!entry) {
      entry = { cardId: cid, deltaWidth: 0, deltaHeight: 0, codes: new Set() };
      resizeGroups.set(cid, entry);
    }
    entry.codes.add(d.code);
    const overW = Number.isFinite(d.overflowWidthPx) ? d.overflowWidthPx : 0;
    const overH = Number.isFinite(d.overflowHeightPx) ? d.overflowHeightPx : 0;
    if (overW > 0) entry.deltaWidth = Math.max(entry.deltaWidth, Math.ceil(overW + 16));
    if (overH > 0) entry.deltaHeight = Math.max(entry.deltaHeight, Math.ceil(overH + 16));
    if (overW <= 0 && overH <= 0) {
      entry.deltaHeight = Math.max(entry.deltaHeight, 48);
    }
  }
  for (const entry of resizeGroups.values()) {
    const baseGeom = readWorldGeomForCard(
      entry.cardId,
      cardRectById.get(entry.cardId) || cardRect,
      cardWorldRect,
      cardWorldRects,
      cardId,
    );
    const deltaWidth = Math.min(480, Math.max(0, entry.deltaWidth));
    const deltaHeight = Math.min(480, Math.max(0, entry.deltaHeight));
    const suggestedGeometry = {
      x: baseGeom.x,
      y: baseGeom.y,
      width: Math.min(2400, baseGeom.width + deltaWidth),
      height: Math.min(2000, baseGeom.height + deltaHeight),
    };
    suggestions.push({
      action: 'resize_card',
      cardId: entry.cardId,
      deltaWidth,
      deltaHeight,
      suggestedGeometry,
      tool: 'desk_arrange',
      args: {
        placements: [{ cardId: entry.cardId, ...suggestedGeometry }],
      },
      defectCodes: [...entry.codes],
      reason: `Expand card "${entry.cardId}" by +${deltaWidth}x+${deltaHeight}px to resolve ${[...entry.codes].join(', ')}`,
    });
  }

  // 2. move_card (grouped by cardId for outer_card_collision / hud_occlusion / connector_pill_collision / frame_header_overlap)
  const moveGroups = new Map();
  for (const d of defects) {
    if (
      d.code !== 'outer_card_collision'
      && d.code !== 'hud_occlusion'
      && d.code !== 'connector_pill_collision'
      && d.code !== 'frame_header_overlap'
    ) continue;
    const cid = d.cardId || ((d.code === 'outer_card_collision' || d.code === 'hud_occlusion') ? d.elementId : d.otherElementId) || cardId || 'CARD';
    let entry = moveGroups.get(cid);
    if (!entry) {
      entry = { cardId: cid, codes: new Set() };
      moveGroups.set(cid, entry);
    }
    entry.codes.add(d.code);
  }
  for (const entry of moveGroups.values()) {
    const screenRect = cardRectById.get(entry.cardId)
      || (frameMemberRectById ? frameMemberRectById.get(entry.cardId) : null)
      || (entry.cardId === (cardId || 'CARD') ? cardRect : null);
    const baseGeom = readWorldGeomForCard(entry.cardId, screenRect, cardWorldRect, cardWorldRects, cardId);
    const nonEndpointPillRects = Array.isArray(connectorPillRectsNorm)
      ? connectorPillRectsNorm
          .filter((p) => p && p.rect && !(p.endpoints && p.endpoints.has(entry.cardId)))
          .map((p) => p.rect)
      : [];
    const fixedOnePxThreshold = Math.min(overlapThresholdPx2, 1);
    const siblingFrameMemberRects = [];
    if (frameMemberRectById) {
      for (const [mid, mrect] of frameMemberRectById.entries()) {
        if (mid === entry.cardId || cardRectById.has(mid)) continue;
        siblingFrameMemberRects.push(mrect);
      }
    }
    const blockers = [
      ...allBoardCards.filter((c) => c.id !== entry.cardId).map((c) => c.rect),
      ...siblingFrameMemberRects,
      ...hudRectsNorm.map((h) => h.rect),
      ...frameHeaderRectsNorm.map((fh) => ({ rect: fh.rect, thresholdPx2: fixedOnePxThreshold })),
      ...nonEndpointPillRects.map((rect) => ({ rect, thresholdPx2: fixedOnePxThreshold })),
    ];
    const shift = findCollisionFreeScreenShift(screenRect, blockers, 36, overlapThresholdPx2);
    const worldDx = Math.round(shift.dx / scale);
    const worldDy = Math.round(shift.dy / scale);
    const suggestedGeometry = {
      x: baseGeom.x + worldDx,
      y: baseGeom.y + worldDy,
      width: baseGeom.width,
      height: baseGeom.height,
    };
    suggestions.push({
      action: 'move_card',
      cardId: entry.cardId,
      suggestedGeometry,
      tool: 'desk_arrange',
      args: {
        placements: [{ cardId: entry.cardId, ...suggestedGeometry }],
      },
      defectCodes: [...entry.codes],
      reason: `Move card "${entry.cardId}" to (${suggestedGeometry.x}, ${suggestedGeometry.y}) to resolve ${[...entry.codes].join(', ')}`,
    });
  }

  // 3. align_cards (for card_misalignment warnings/defects)
  const seenAlignPairs = new Set();
  const scaleFallbackRect = (r) => {
    if (!hasPositiveArea(r) || !(scale > 0 && scale !== 1)) return r;
    const inv = 1 / scale;
    return {
      left: r.left * inv,
      top: r.top * inv,
      right: r.right * inv,
      bottom: r.bottom * inv,
      width: r.width * inv,
      height: r.height * inv,
    };
  };
  for (const finding of warnings) {
    if (finding.code !== 'card_misalignment' || !Array.isArray(finding.cardIds) || finding.cardIds.length < 2) continue;
    const pairKey = `${finding.cardIds[0]}|${finding.cardIds[1]}|${finding.axis}`;
    if (seenAlignPairs.has(pairKey)) continue;
    seenAlignPairs.add(pairKey);
    // 점검을 맡긴 카드만 옮기라고 권한다. 사람이 두고 간 옆 카드가 짝이면 그 카드에 맞춘다.
    let [anchorId, shiftedId] = finding.cardIds;
    if (Array.isArray(movableCardIds) && !movableCardIds.includes(shiftedId)) {
      if (!movableCardIds.includes(anchorId)) continue;
      [anchorId, shiftedId] = [shiftedId, anchorId];
    }
    const anchorGeom = useWorldRectsForBoard
      ? readWorldGeomForCard(anchorId, cardRectById.get(anchorId), cardWorldRect, cardWorldRects, cardId)
      : readWorldGeomForCard(anchorId, scaleFallbackRect(cardRectById.get(anchorId)), null, null, cardId);
    const shiftedGeom = useWorldRectsForBoard
      ? readWorldGeomForCard(shiftedId, cardRectById.get(shiftedId), cardWorldRect, cardWorldRects, cardId)
      : readWorldGeomForCard(shiftedId, scaleFallbackRect(cardRectById.get(shiftedId)), null, null, cardId);
    const targetCoord = finding.axis === 'x' ? anchorGeom.x : anchorGeom.y;
    const alignedPlacement = {
      cardId: shiftedId,
      x: finding.axis === 'x' ? targetCoord : shiftedGeom.x,
      y: finding.axis === 'y' ? targetCoord : shiftedGeom.y,
      width: shiftedGeom.width,
      height: shiftedGeom.height,
    };
    suggestions.push({
      action: 'align_cards',
      cardIds: [anchorId, shiftedId],
      axis: finding.axis,
      targetCoord,
      deltaPx: finding.deltaPx,
      tool: 'desk_arrange',
      args: {
        placements: [alignedPlacement],
      },
      reason: finding.detail,
    });
  }

  // 4. update_widget_spec (for empty_placeholder / placeholder_text / unreadable_font / svg_text_scaled_too_small / empty_or_collapsed_widget / low_contrast / inner_element_overlap / text_overlap)
  const specGroups = new Map();
  for (const d of defects) {
    if (
      d.code !== 'empty_placeholder'
      && d.code !== 'placeholder_text'
      && d.code !== 'unreadable_font'
      && d.code !== 'svg_text_scaled_too_small'
      && d.code !== 'svg_text_clipped'
      && d.code !== 'empty_or_collapsed_widget'
      && d.code !== 'low_contrast'
      && d.code !== 'inner_element_overlap'
      && d.code !== 'text_overlap'
    ) continue;
    const cid = d.cardId || cardId || 'CARD';
    let entry = specGroups.get(cid);
    if (!entry) {
      entry = { cardId: cid, codes: new Set(), elementIds: new Set(), reasons: [] };
      specGroups.set(cid, entry);
    }
    entry.codes.add(d.code);
    if (d.elementId) entry.elementIds.add(d.elementId);
    if (d.otherElementId) entry.elementIds.add(d.otherElementId);
    if (d.detail && entry.reasons.length < 4) entry.reasons.push(d.detail);
  }
  for (const entry of specGroups.values()) {
    suggestions.push({
      action: 'update_widget_spec',
      cardId: entry.cardId,
      defectCodes: [...entry.codes],
      elementIds: [...entry.elementIds],
      reason: entry.reasons.join('; '),
      tool: 'desk_annotate',
      args: {
        kind: 'widget',
        placementIntent: {
          relation: 'update-existing',
          updateExistingCandidate: entry.cardId,
        },
      },
    });
  }

  return suggestions;
}

function segmentIntersectsRectInterior(x1, y1, x2, y2, rect) {
  if (!hasPositiveArea(rect)) return false;
  const inset = Math.min(6, rect.width * 0.15, rect.height * 0.15);
  const minX = rect.left + inset;
  const maxX = rect.right - inset;
  const minY = rect.top + inset;
  const maxY = rect.bottom - inset;
  if (maxX <= minX || maxY <= minY) return false;
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-6) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    clip(-dx, x1 - minX)
    && clip(dx, maxX - x1)
    && clip(-dy, y1 - minY)
    && clip(dy, maxY - y1)
  ) {
    return t0 <= t1;
  }
  return false;
}

function pointInsideRectInterior(pt, rect) {
  if (!pt || !hasPositiveArea(rect)) return false;
  const inset = Math.min(6, rect.width * 0.15, rect.height * 0.15);
  return pt.x > rect.left + inset
    && pt.x < rect.right - inset
    && pt.y > rect.top + inset
    && pt.y < rect.bottom - inset;
}

function parseFiniteCoord(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function normalizeSamplePoint(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = parseFiniteCoord(raw[0]);
    const y = parseFiniteCoord(raw[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }
  const x = parseFiniteCoord(raw.x);
  const y = parseFiniteCoord(raw.y);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function extractConnectorSamplePoints(conn, boardCardMap) {
  const rawPts = Array.isArray(conn.pathPoints)
    ? conn.pathPoints
    : (Array.isArray(conn.sampledPoints) ? conn.sampledPoints : (Array.isArray(conn.points) ? conn.points : null));
  if (rawPts && rawPts.length >= 2) {
    const pts = rawPts.map(normalizeSamplePoint);
    let validCount = 0;
    for (const p of pts) {
      if (p) validCount += 1;
    }
    if (validCount >= 2) return pts;
  }

  const fromId = typeof conn.fromId === 'string'
    ? conn.fromId.trim()
    : (typeof conn.from === 'string' ? conn.from.trim() : (typeof conn.from?.id === 'string' ? conn.from.id.trim() : ''));
  const toId = typeof conn.toId === 'string'
    ? conn.toId.trim()
    : (typeof conn.to === 'string' ? conn.to.trim() : (typeof conn.to?.id === 'string' ? conn.to.id.trim() : ''));
  const fromRect = normalizeRect(conn.fromRect) || (fromId ? boardCardMap.get(fromId)?.rect : null) || null;
  const toRect = normalizeRect(conn.toRect) || (toId ? boardCardMap.get(toId)?.rect : null) || null;
  if (!hasPositiveArea(fromRect) || !hasPositiveArea(toRect)) return [];

  const aCx = (fromRect.left + fromRect.right) / 2;
  const aCy = (fromRect.top + fromRect.bottom) / 2;
  const bCx = (toRect.left + toRect.right) / 2;
  const bCy = (toRect.top + toRect.bottom) / 2;
  const dx = bCx - aCx;
  const dy = bCy - aCy;
  let start;
  let end;
  if (Math.abs(dx) >= Math.abs(dy)) {
    start = { x: dx >= 0 ? fromRect.right : fromRect.left, y: aCy };
    end = { x: dx >= 0 ? toRect.left : toRect.right, y: bCy };
  } else {
    start = { x: aCx, y: dy >= 0 ? fromRect.bottom : fromRect.top };
    end = { x: bCx, y: dy >= 0 ? toRect.top : toRect.bottom };
  }

  const cp = normalizeSamplePoint(conn.controlPoint)
    || (Number.isFinite(conn.cx) && Number.isFinite(conn.cy) ? { x: conn.cx, y: conn.cy } : null);
  const cp1 = normalizeSamplePoint(conn.cp1);
  const cp2 = normalizeSamplePoint(conn.cp2);

  const steps = 16;
  const pts = [];
  if (cp1 && cp2) {
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const mt = 1 - t;
      pts.push({
        x: mt * mt * mt * start.x + 3 * mt * mt * t * cp1.x + 3 * mt * t * t * cp2.x + t * t * t * end.x,
        y: mt * mt * mt * start.y + 3 * mt * mt * t * cp1.y + 3 * mt * t * t * cp2.y + t * t * t * end.y,
      });
    }
    return pts;
  }
  if (cp) {
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const mt = 1 - t;
      pts.push({
        x: mt * mt * start.x + 2 * mt * t * cp.x + t * t * end.x,
        y: mt * mt * start.y + 2 * mt * t * cp.y + t * t * end.y,
      });
    }
    return pts;
  }
  return [start, end];
}

function isOccludedPillEntry(rawPill) {
  if (!rawPill || typeof rawPill !== 'object') return false;
  const safeMatch = (fn) => {
    try { return fn() === true; } catch { return false; }
  };
  if (safeMatch(() => rawPill.occluded === true)) return true;
  if (safeMatch(() => rawPill.pillOccluded === true)) return true;
  if (safeMatch(() => rawPill['data-pill-occluded'] === '1')) return true;
  if (safeMatch(() => rawPill['data-connector-occluded'] === 'true')) return true;
  if (safeMatch(() => Boolean(rawPill.attrs && rawPill.attrs['data-pill-occluded'] === '1'))) return true;
  if (safeMatch(() => Boolean(rawPill.attrs && rawPill.attrs['data-connector-occluded'] === 'true'))) return true;
  if (safeMatch(() => Boolean(rawPill.dataset && rawPill.dataset.pillOccluded === '1'))) return true;
  if (safeMatch(() => Boolean(rawPill.dataset && rawPill.dataset.connectorOccluded === 'true'))) return true;
  if (safeMatch(() => {
    const el = rawPill.el;
    if (!el) return false;
    return safeGetAttr(el, 'data-pill-occluded') === '1'
      || safeGetAttr(el, 'data-connector-occluded') === 'true';
  })) return true;
  return false;
}

function normalizeWidgetContainerInput(raw, index, fromSnapshot = true) {
  if (!raw || typeof raw !== 'object') return null;
  const rect = raw.rect ? normalizeRect(raw.rect) : null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `widget_container_${index + 1}`;
  const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().toLowerCase() : 'widget-body';
  const className = typeof raw.className === 'string' ? raw.className : '';
  const isWidgetCardBody = raw.isWidgetCardBody === true
    || kind === 'widget-body'
    || className.split(/\s+/).includes('egd-widget-card-body');
  const contentItemCount = Number.isInteger(raw.contentItemCount) && raw.contentItemCount >= 0
    ? raw.contentItemCount
    : (Number.isInteger(raw.itemCount) && raw.itemCount >= 0 ? raw.itemCount : null);
  return {
    id,
    kind,
    isWidgetCardBody,
    className,
    cardId: typeof raw.cardId === 'string' && raw.cardId.trim() ? raw.cardId.trim() : null,
    rect,
    scrollWidth: parseNonNegNumber(raw.scrollWidth),
    clientWidth: parseNonNegNumber(raw.clientWidth),
    scrollHeight: parseNonNegNumber(raw.scrollHeight),
    clientHeight: parseNonNegNumber(raw.clientHeight),
    contentItemCount,
    isRealDom: raw.isRealDom === true,
    hasExplicitRect: raw.hasExplicitRect === true,
    hasExplicitZeroStyle: raw.hasExplicitZeroStyle === true,
    fromSnapshot: raw.fromSnapshot !== undefined ? Boolean(raw.fromSnapshot) : fromSnapshot,
  };
}

/**
 * auditVisualRegionGeometry(inventory, options = {})
 *
 * Deterministically audits EVERY inner visual leaf element and pair inside a region,
 * WCAG contrast ratios, SVG viewBox downscale font legibility, empty/collapsed widget containers,
 * card-body vertical scroll overflow, outer card collision against neighboring cards and HUD regions,
 * board-level checks (connector_pill_collision, connector_crosses_card, narrative_order_reversed,
 * frame_header_overlap, card_misalignment), and returns 1-shot machine-readable repairSuggestions.
 */
export function auditVisualRegionGeometry(inventory, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const {
    neighborCardRects = [],
    hudRects = [],
    connectorPills = [],
    connectors: optConnectors = null,
    cards: optCards = null,
    widgetContainers: optWidgetContainers = null,
    widgetBodies: optWidgetBodies = null,
    frameHeaders = [],
    cardRects = [],
    cardWorldRect = null,
    cardWorldRects = null,
    strictAlignment = false,
    movableCardIds = null,
    strictContrast = false,
    strictCollapsedCheck = false,
    checkWidgetBodyScrollOverflow = null,
    minFontPx = VISUAL_AUDIT_MIN_FONT_PX,
    minSvgFontPx = VISUAL_AUDIT_MIN_SVG_FONT_PX,
    clipTolerancePx = 1,
    parentOverflowTolerancePx = VISUAL_AUDIT_PARENT_OVERFLOW_PX,
    overlapThresholdPx2 = VISUAL_AUDIT_OVERLAP_MIN_PX2,
    cardRect: explicitCardRect = null,
    rectScale: explicitRectScale = null,
  } = opts;
  const rawList = Array.isArray(inventory)
    ? inventory
    : (Array.isArray(inventory?.elements) ? inventory.elements : []);
  const elements = rawList
    .map((item, idx) => normalizeElementInput(item, idx))
    .filter((item) => item && !NON_VISUAL_STRUCTURAL_TAGS.has(item.tag) && !NON_VISUAL_ROLES.has(item.role));

  const cardId = (typeof inventory?.cardId === 'string' && inventory.cardId.trim() ? inventory.cardId.trim() : null)
    ?? elements.find((e) => e.cardId)?.cardId
    ?? null;
  const cardRect =
    normalizeRect(explicitCardRect) ??
    normalizeRect(inventory?.cardRect) ??
    unionRects(elements);

  const safeMinFontPx = Number.isFinite(minFontPx) && minFontPx > 0 ? minFontPx : VISUAL_AUDIT_MIN_FONT_PX;
  const safeMinSvgFontPx = Number.isFinite(minSvgFontPx) && minSvgFontPx > 0 ? minSvgFontPx : VISUAL_AUDIT_MIN_SVG_FONT_PX;
  const safeClipTol = Number.isFinite(clipTolerancePx) && clipTolerancePx >= 0 ? clipTolerancePx : 1;
  const safeParentTol = Number.isFinite(parentOverflowTolerancePx) && parentOverflowTolerancePx >= 0
    ? parentOverflowTolerancePx
    : VISUAL_AUDIT_PARENT_OVERFLOW_PX;
  const safeOverlapMin = Number.isFinite(overlapThresholdPx2) && overlapThresholdPx2 >= 0
    ? overlapThresholdPx2
    : VISUAL_AUDIT_OVERLAP_MIN_PX2;

  const { parentIndexByIdx, ancestorMap } = buildAncestorSets(elements);

  // Track which elements have at least one tracked descendant (and whether any descendant bears text).
  const hasTrackedChild = new Set();
  const hasTrackedTextChild = new Set();
  for (let i = 0; i < elements.length; i += 1) {
    const el = elements[i];
    const ancestors = ancestorMap[i];
    for (const ancIdx of ancestors) {
      hasTrackedChild.add(ancIdx);
      if (el.text.length > 0) hasTrackedTextChild.add(ancIdx);
    }
  }

  const rectScale = parsePositiveNumber(explicitRectScale ?? inventory?.rectScale) ?? 1;
  // Filter single-axis sub-pixel CSS-transform app-unit quantization seams (1/60px / rectScale)
  // on flush 0px-gap siblings (e.g., timeline rows or collapsed table cells at zoom < 1),
  // while preserving detection of every genuine >= 0.1px / >= 0.2px overlap.
  const minOverlapAxisPx = rectScale < 1
    ? Math.min(0.18, 0.04 / Math.max(0.2, rectScale))
    : 0.05;

  const defects = [];
  const warnings = [];
  const seenCollapsedKey = new Set();
  const seenBodyOverflowKey = new Set();

  // 1. Pairwise inner leaf overlap check (skipping ancestor-descendant pairs).
  for (let i = 0; i < elements.length; i++) {
    const a = elements[i];
    const aAncestors = ancestorMap[i];
    for (let j = i + 1; j < elements.length; j++) {
      const b = elements[j];
      const bAncestors = ancestorMap[j];
      if (aAncestors.has(j) || bAncestors.has(i)) continue;

      if (!hasPositiveArea(a.rect) || !hasPositiveArea(b.rect)) continue;
      const overlapW = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      if (overlapW <= minOverlapAxisPx) continue;
      const overlapH = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (overlapH <= minOverlapAxisPx) continue;
      const area = overlapW * overlapH;
      if (area > safeOverlapMin) {
        defects.push({
          code: 'inner_element_overlap',
          severity: 'high',
          elementId: a.id,
          otherElementId: b.id,
          ...(a.cardId || cardId ? { cardId: a.cardId || cardId } : {}),
          overlapPx2: round2(area),
          detail: `${a.id} (${a.role}) overlaps ${b.id} (${b.role}) by ${round2(area)}px²`,
        });
      }
    }
  }

  // 2. Per-element checks: parent overflow, text clipping, unreadable font, empty/placeholder text.
  for (let elIdx = 0; elIdx < elements.length; elIdx += 1) {
    const el = elements[elIdx];
    const isLeaf = !hasTrackedChild.has(elIdx);
    const hasTextDescendant = hasTrackedTextChild.has(elIdx);

    // 2a. Child text overflowing its parent node/cell box by > parentOverflowTolerancePx.
    const parentIdx = parentIndexByIdx[elIdx];
    if (parentIdx >= 0) {
      const parent = elements[parentIdx];
      if (hasPositiveArea(parent.rect) && hasPositiveArea(el.rect) && (el.text.length > 0 || TEXT_EXPECTED_LEAF_ROLES.has(el.role))) {
        const leftOver = parent.rect.left - el.rect.left;
        const topOver = parent.rect.top - el.rect.top;
        const rightOver = el.rect.right - parent.rect.right;
        const bottomOver = el.rect.bottom - parent.rect.bottom;
        const maxOver = Math.max(leftOver, topOver, rightOver, bottomOver);
        if (maxOver > safeParentTol) {
          const sides = [];
          if (leftOver > safeParentTol) sides.push(`left +${round2(leftOver)}px`);
          if (rightOver > safeParentTol) sides.push(`right +${round2(rightOver)}px`);
          if (topOver > safeParentTol) sides.push(`top +${round2(topOver)}px`);
          if (bottomOver > safeParentTol) sides.push(`bottom +${round2(bottomOver)}px`);
          const overflowWidthPx = round2(Math.max(0, leftOver) + Math.max(0, rightOver));
          const overflowHeightPx = round2(Math.max(0, topOver) + Math.max(0, bottomOver));
          defects.push({
            code: 'text_overflow_parent',
            severity: 'high',
            elementId: el.id,
            otherElementId: parent.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            overflowWidthPx,
            overflowHeightPx,
            detail: `${el.id} (${el.role}) overflows parent ${parent.id} (${parent.role}) by ${sides.join(', ')}`,
          });
        }
      }
    }

    // 2b. Text clipping (horizontal or vertical scroll overflow).
    const clippedX = el.clientWidth > 0 && el.scrollWidth > el.clientWidth + safeClipTol;
    const clippedY = el.clientHeight > 0 && el.scrollHeight > el.clientHeight + safeClipTol;
    if (clippedX || clippedY) {
      const parts = [];
      const overflowWidthPx = clippedX ? round2(el.scrollWidth - el.clientWidth) : 0;
      const overflowHeightPx = clippedY ? round2(el.scrollHeight - el.clientHeight) : 0;
      if (clippedX) parts.push(`scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth} (+${overflowWidthPx}px)`);
      if (clippedY) parts.push(`scrollHeight ${el.scrollHeight} > clientHeight ${el.clientHeight} (+${overflowHeightPx}px)`);
      defects.push({
        code: 'text_clipping',
        severity: 'high',
        elementId: el.id,
        ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
        overflowWidthPx,
        overflowHeightPx,
        detail: `${el.id} (${el.role}) text is clipped: ${parts.join('; ')}`,
      });
    }

    // 2b-svg. Text drawn outside its artboard frame (viewBox) is not shown, and a bigger card does not bring it back.
    if (el.svgClip) {
      const sides = ['left', 'right', 'top', 'bottom'].filter((side) => el.svgClip[side] > 0).map((side) => `${side} +${el.svgClip[side]}px`);
      defects.push({
        code: 'svg_text_clipped',
        severity: 'high',
        elementId: el.id,
        ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
        suggestedViewBox: el.svgClip.viewBox,
        detail: `${el.id} (${el.role}) "${el.text.slice(0, 40)}" is cut off outside the drawing frame by ${sides.join(', ')}; set svg.viewBox to "${el.svgClip.viewBox}" to show everything`,
      });
    }

    // 2c. Unreadable rendered font size (checked on text-bearing leaves or nodes without tracked text children).
    if (el.text.length > 0 && !hasTextDescendant && el.fontSizePx !== null) {
      const effectiveFontPx = round2(el.fontSizePx * (el.zoom || 1));
      if (effectiveFontPx < safeMinFontPx) {
        defects.push({
          code: 'unreadable_font',
          severity: 'medium',
          elementId: el.id,
          ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
          detail: `${el.id} (${el.role}) effective font ${effectiveFontPx}px (${el.fontSizePx}px * zoom ${el.zoom || 1}) is below minimum ${safeMinFontPx}px`,
        });
      }
      // 2c-svg. SVG viewBox downscale effective font size check.
      // Severe unreadable shrink (< 7.5px) is a blocking defect; mild compact shrink (7.5px..minSvgFontPx,
      // e.g. narrow 360px cards at >=0.72x floor) is recorded as an advisory warning.
      if (el.svgScale !== undefined && el.svgScale !== null && el.svgScale < 1 && el.fontSizePx >= 10) {
        const svgEffectivePx = round2(el.fontSizePx * el.svgScale * (el.zoom || 1));
        if (svgEffectivePx < safeMinSvgFontPx) {
          const severeSvgFloorPx = Math.min(safeMinSvgFontPx, 7.5);
          const svgEntry = {
            code: 'svg_text_scaled_too_small',
            severity: svgEffectivePx < severeSvgFloorPx ? 'medium' : 'warning',
            elementId: el.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            fontSizePx: el.fontSizePx,
            svgScale: el.svgScale,
            effectiveFontPx: svgEffectivePx,
            detail: `${el.id} (${el.role}) SVG viewBox downscale renders ${el.fontSizePx}px text at ${svgEffectivePx}px (scale ${round2(el.svgScale)}) below ${safeMinSvgFontPx}px`,
          };
          if (svgEffectivePx < severeSvgFloorPx) defects.push(svgEntry);
          else warnings.push(svgEntry);
        }
      }
    }

    // 2d. Empty / placeholder text (checked on leaf elements without tracked text children).
    if (!hasTextDescendant) {
      const expectText = isLeaf && TEXT_EXPECTED_LEAF_ROLES.has(el.role);
      if (el.text.length === 0) {
        if (expectText) {
          defects.push({
            code: 'empty_placeholder',
            severity: 'medium',
            elementId: el.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            detail: `${el.id} (${el.role}) has empty text`,
          });
        }
      } else if (isPlaceholderText(el.text, { allowEmpty: true })) {
        defects.push({
          code: 'empty_placeholder',
          severity: 'medium',
          elementId: el.id,
          ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
          detail: `${el.id} (${el.role}) contains placeholder text: "${el.text.slice(0, 60)}"`,
        });
      }
    }

    // 2e. WCAG 2.1 contrast ratio check (no-op when color/backgroundColor are unavailable).
    if (el.text.length > 0 && !hasTextDescendant && !el.disabled && el.color && el.backgroundColor) {
      const contrastRatio = computeWcagContrastRatio(el.color, el.backgroundColor);
      if (contrastRatio !== null) {
        const isBold = isBoldFontWeight(el.fontWeight);
        const computedScaledPx = el.fontSizePx !== null
          && ((Number.isFinite(el.svgScale) && el.svgScale > 0 && el.svgScale !== 1)
            || (Number.isFinite(el.zoom) && el.zoom > 0 && el.zoom !== 1))
          ? round2(el.fontSizePx * (Number.isFinite(el.svgScale) ? el.svgScale : 1) * (el.zoom || 1))
          : el.fontSizePx;
        const renderedFontPx = Number.isFinite(el.effectiveFontSizePx)
          ? el.effectiveFontSizePx
          : (Number.isFinite(el.effectiveFontPx) ? el.effectiveFontPx : computedScaledPx);
        const isLargeText = renderedFontPx !== null && Number.isFinite(renderedFontPx) && (renderedFontPx >= 18 || (isBold && renderedFontPx >= 14));
        const requiredRatio = isLargeText ? 3.0 : 4.5;
        if (contrastRatio < 1.5) {
          defects.push({
            code: 'low_contrast',
            severity: 'error',
            elementId: el.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            contrastRatio,
            requiredRatio,
            color: el.color,
            backgroundColor: el.backgroundColor,
            detail: `${el.id} (${el.role}) text is nearly invisible (contrast ${contrastRatio}:1 < 1.5:1; ${el.color} on ${el.backgroundColor})`,
          });
        } else if (contrastRatio < 3.0) {
          defects.push({
            code: 'low_contrast',
            severity: 'error',
            elementId: el.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            contrastRatio,
            requiredRatio,
            color: el.color,
            backgroundColor: el.backgroundColor,
            detail: `${el.id} (${el.role}) contrast ${contrastRatio}:1 is below WCAG minimum ${requiredRatio}:1 (${el.color} on ${el.backgroundColor})`,
          });
        } else if (!isLargeText && contrastRatio < 4.5) {
          const finding = {
            code: 'low_contrast',
            severity: 'warning',
            elementId: el.id,
            ...(el.cardId || cardId ? { cardId: el.cardId || cardId } : {}),
            contrastRatio,
            requiredRatio: 4.5,
            color: el.color,
            backgroundColor: el.backgroundColor,
            detail: `${el.id} (${el.role}) contrast ${contrastRatio}:1 is below WCAG AA 4.5:1 for normal text (${el.color} on ${el.backgroundColor})`,
          };
          warnings.push(finding);
          if (strictContrast === true) defects.push(finding);
        }
      }
    }

    // 2f-inline. Explicit widget container elements passed in elements[] with zero area or zero items.
    if (EXPLICIT_WIDGET_CONTAINER_ROLES.has(el.role)) {
      const cid = el.cardId || cardId || null;
      const collapsed = el.rect.width <= 0 || el.rect.height <= 0;
      const emptyItems = el.contentItemCount === 0;
      if (collapsed || emptyItems) {
        const dedupKey = `${cid || ''}|${el.role}|${el.id}`;
        if (!seenCollapsedKey.has(dedupKey)) {
          seenCollapsedKey.add(dedupKey);
          defects.push({
            code: 'empty_or_collapsed_widget',
            severity: 'high',
            elementId: el.id,
            ...(cid ? { cardId: cid } : {}),
            detail: collapsed
              ? `Widget container ${el.id} (${el.role}) collapsed to ${el.rect.width}x${el.rect.height}px`
              : `Widget container ${el.id} (${el.role}) rendered 0 content items`,
          });
        }
      }
      if (checkWidgetBodyScrollOverflow !== false && el.role === 'widget-body' && el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 2) {
        const ovKey = `${cid || ''}|${el.id}`;
        if (!seenBodyOverflowKey.has(ovKey)) {
          seenBodyOverflowKey.add(ovKey);
          const overflowHeightPx = round2(el.scrollHeight - el.clientHeight);
          defects.push({
            code: 'widget_body_scroll_overflow',
            severity: 'high',
            elementId: el.id,
            ...(cid ? { cardId: cid } : {}),
            overflowHeightPx,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            detail: `Widget body ${el.id} overflows vertically: scrollHeight ${el.scrollHeight} > clientHeight ${el.clientHeight} (+${overflowHeightPx}px)`,
          });
        }
      }
    }
  }

  // 2f. Widget container collapse & card-body vertical scroll overflow checks.
  const rawContainers = [
    ...(Array.isArray(inventory?.widgetContainers) ? inventory.widgetContainers.map((c, idx) => normalizeWidgetContainerInput(c, idx, false)) : []),
    ...(Array.isArray(optWidgetContainers) ? optWidgetContainers.map((c, idx) => normalizeWidgetContainerInput(c, idx, true)) : []),
    ...(Array.isArray(optWidgetBodies) ? optWidgetBodies.map((c, idx) => normalizeWidgetContainerInput({ ...c, isWidgetCardBody: true, kind: 'widget-body' }, idx, true)) : []),
  ].filter(Boolean);

  for (const container of rawContainers) {
    const cid = container.cardId || cardId || null;
    const w = container.rect ? container.rect.width : 0;
    const h = container.rect ? container.rect.height : 0;
    const oneAxisCollapsed = container.rect !== null && ((w > 0 && h <= 0) || (h > 0 && w <= 0));
    const bothZero = (!container.rect || (w <= 0 && h <= 0)) && container.clientWidth === 0 && container.clientHeight === 0;
    const emptyContent = container.contentItemCount === 0;
    const zeroAreaCollapsed = oneAxisCollapsed || (
      bothZero && (
        container.isRealDom
        || container.hasExplicitRect
        || container.hasExplicitZeroStyle
        || container.fromSnapshot
        || strictCollapsedCheck === true
      )
    );
    if (emptyContent || zeroAreaCollapsed) {
      const dedupKey = `${cid || ''}|${container.kind}|${container.id}`;
      if (!seenCollapsedKey.has(dedupKey)) {
        seenCollapsedKey.add(dedupKey);
        defects.push({
          code: 'empty_or_collapsed_widget',
          severity: 'high',
          elementId: container.id,
          ...(cid ? { cardId: cid } : {}),
          containerKind: container.kind,
          detail: emptyContent
            ? `Widget container "${container.id}" (${container.kind}) has 0 rendered content items`
            : `Widget container "${container.id}" (${container.kind}) collapsed to ${w}x${h}px`,
        });
      }
    }

    const shouldCheckBodyOverflow = checkWidgetBodyScrollOverflow !== false && (
      checkWidgetBodyScrollOverflow === true
      || container.fromSnapshot
      || container.isRealDom
      || container.hasExplicitRect
    );
    if (shouldCheckBodyOverflow && container.isWidgetCardBody && container.clientHeight > 0 && container.scrollHeight > container.clientHeight + 2) {
      const ovKey = `${cid || ''}|${container.id}`;
      if (!seenBodyOverflowKey.has(ovKey)) {
        seenBodyOverflowKey.add(ovKey);
        const overflowHeightPx = round2(container.scrollHeight - container.clientHeight);
        defects.push({
          code: 'widget_body_scroll_overflow',
          severity: 'high',
          elementId: container.id,
          ...(cid ? { cardId: cid } : {}),
          overflowHeightPx,
          scrollHeight: container.scrollHeight,
          clientHeight: container.clientHeight,
          detail: `Widget card body "${container.id}" overflows vertically: scrollHeight ${container.scrollHeight} > clientHeight ${container.clientHeight} (+${overflowHeightPx}px)`,
        });
      }
    }
  }

  // Normalize neighbor cards, HUD rects, and complete board card set for outer & board-level checks.
  const normalizedNeighbors = [];
  if (Array.isArray(neighborCardRects)) {
    neighborCardRects.forEach((entry, idx) => {
      const neighbor = normalizeNamedRect(entry, `neighbor_${idx + 1}`);
      if (neighbor) normalizedNeighbors.push(neighbor);
    });
  }
  const hudRectsNorm = [];
  if (Array.isArray(hudRects)) {
    hudRects.forEach((entry, idx) => {
      const hud = normalizeNamedRect(entry, `hud_${idx + 1}`);
      if (hud) hudRectsNorm.push(hud);
    });
  }

  // 3. Outer card collision against neighbor cards and HUD occlusion.
  if (hasPositiveArea(cardRect)) {
    const outerId = cardId || 'CARD';
    for (const neighbor of normalizedNeighbors) {
      if (cardId && neighbor.id === cardId) continue;
      const area = rectIntersectionArea(cardRect, neighbor.rect);
      if (area > safeOverlapMin) {
        defects.push({
          code: 'outer_card_collision',
          severity: 'high',
          elementId: outerId,
          otherElementId: neighbor.id,
          cardId: outerId,
          overlapPx2: round2(area),
          detail: `Card ${outerId} collides with neighbor card "${neighbor.id}" by ${round2(area)}px²`,
        });
      }
    }

    for (const hud of hudRectsNorm) {
      const area = rectIntersectionArea(cardRect, hud.rect);
      if (area > safeOverlapMin) {
        defects.push({
          code: 'hud_occlusion',
          severity: 'high',
          elementId: outerId,
          otherElementId: hud.id,
          cardId: outerId,
          overlapPx2: round2(area),
          detail: `Card ${outerId} is occluded by HUD "${hud.id}" by ${round2(area)}px²`,
        });
      }
    }
  }

  // Build deduplicated board card list for board-level checks.
  const boardCardMap = new Map();
  if (hasPositiveArea(cardRect)) {
    const cid = cardId || 'CARD';
    boardCardMap.set(cid, { id: cid, rect: cardRect });
  }
  const extraCards = [
    ...(Array.isArray(optCards) ? optCards : []),
    ...(Array.isArray(inventory?.cards) ? inventory.cards : []),
  ];
  for (let idx = 0; idx < extraCards.length; idx += 1) {
    const entry = extraCards[idx];
    const c = normalizeNamedRect(entry?.geometry ? { id: entry.id ?? entry.cardId, rect: entry.geometry } : entry, `card_${idx + 1}`);
    if (c && !boardCardMap.has(c.id)) boardCardMap.set(c.id, c);
  }
  if (Array.isArray(cardRects)) {
    cardRects.forEach((entry, idx) => {
      const c = normalizeNamedRect(entry, `card_${idx + 1}`);
      if (c && !boardCardMap.has(c.id)) boardCardMap.set(c.id, c);
    });
  }
  for (const neighbor of normalizedNeighbors) {
    if (!boardCardMap.has(neighbor.id)) boardCardMap.set(neighbor.id, neighbor);
  }
  const allBoardCards = [...boardCardMap.values()];

  // 4a. Board-level check: connector_pill_collision (> 1px² overlap against non-endpoint cards).
  // Respects both data-pill-occluded="1" and data-connector-occluded="true" to avoid false positives on occluded pills.
  const connectorPillRectsNorm = [];
  if (Array.isArray(connectorPills) && connectorPills.length > 0 && allBoardCards.length > 0) {
    connectorPills.forEach((rawPill, idx) => {
      if (!rawPill || typeof rawPill !== 'object') return;
      if (isOccludedPillEntry(rawPill)) return;
      const pill = normalizeNamedRect(rawPill, `connector_pill_${idx + 1}`);
      if (!pill) return;
      const endpoints = new Set();
      for (const rawEp of [rawPill.fromId, rawPill.toId, rawPill.from, rawPill.to]) {
        if (typeof rawEp === 'string' && rawEp.trim()) endpoints.add(rawEp.trim());
        else if (rawEp && typeof rawEp === 'object' && typeof rawEp.id === 'string' && rawEp.id.trim()) endpoints.add(rawEp.id.trim());
      }
      if (Array.isArray(rawPill.endpointIds)) {
        for (const eid of rawPill.endpointIds) {
          if (typeof eid === 'string' && eid.trim()) endpoints.add(eid.trim());
        }
      }
      connectorPillRectsNorm.push({ id: pill.id, rect: pill.rect, endpoints });
      for (const boardCard of allBoardCards) {
        if (endpoints.has(boardCard.id)) continue;
        const area = rectIntersectionArea(pill.rect, boardCard.rect);
        if (area > 1) {
          defects.push({
            code: 'connector_pill_collision',
            severity: 'high',
            elementId: pill.id,
            otherElementId: boardCard.id,
            cardId: boardCard.id,
            overlapPx2: round2(area),
            detail: `Connector pill "${pill.id}" overlaps non-endpoint card "${boardCard.id}" by ${round2(area)}px²`,
          });
        }
      }
    });
  }

  // 4b. Board-level check: frame_header_overlap (> 1px² overlap against member card bodies/chrome bars).
  const frameHeaderRectsNorm = [];
  const frameMemberRectById = new Map();
  if (Array.isArray(frameHeaders) && frameHeaders.length > 0) {
    frameHeaders.forEach((rawFh, idx) => {
      if (!rawFh || typeof rawFh !== 'object') return;
      const fh = normalizeNamedRect(rawFh, `frame_header_${idx + 1}`);
      if (!fh) return;
      frameHeaderRectsNorm.push(fh);
      const memberMap = new Map();
      for (const list of [rawFh.memberCardRects, rawFh.memberRects]) {
        if (!Array.isArray(list)) continue;
        list.forEach((m, mIdx) => {
          const normM = normalizeNamedRect(m, `member_${mIdx + 1}`);
          if (normM) memberMap.set(normM.id, normM);
        });
      }
      if (Array.isArray(rawFh.memberIds)) {
        for (const mid of rawFh.memberIds) {
          if (typeof mid !== 'string' || !mid.trim()) continue;
          const cleanMid = mid.trim();
          if (!memberMap.has(cleanMid) && boardCardMap.has(cleanMid)) {
            memberMap.set(cleanMid, boardCardMap.get(cleanMid));
          }
        }
      }
      for (const member of memberMap.values()) {
        if (!frameMemberRectById.has(member.id)) frameMemberRectById.set(member.id, member.rect);
        const area = rectIntersectionArea(fh.rect, member.rect);
        if (area > 1) {
          frameMemberRectById.set(member.id, member.rect);
          defects.push({
            code: 'frame_header_overlap',
            severity: 'high',
            elementId: fh.id,
            otherElementId: member.id,
            cardId: member.id,
            ...(typeof rawFh.frameId === 'string' && rawFh.frameId.trim() ? { frameId: rawFh.frameId.trim() } : {}),
            overlapPx2: round2(area),
            detail: `Entity frame header "${fh.id}" overlaps member card "${member.id}" by ${round2(area)}px²`,
          });
        }
      }
    });
  }

  // Shared zoom-invariant world-rect resolver for board-level alignment & reading-order checks.
  const rootWorldCardKey = cardId || 'CARD';
  const lookupWorldRect = (id) => {
    if (!id || !cardWorldRects) return null;
    try {
      if (typeof cardWorldRects.get === 'function') return cardWorldRects.get(id) ?? null;
      if (typeof cardWorldRects === 'object' && Object.hasOwn(cardWorldRects, id)) return cardWorldRects[id];
    } catch {}
    return null;
  };
  const isValidWorldRect = (wg) => Boolean(
    wg && typeof wg === 'object'
    && Number.isFinite(wg.x) && Number.isFinite(wg.y)
    && Number.isFinite(wg.width) && wg.width > 0
    && Number.isFinite(wg.height) && wg.height > 0,
  );
  const getWorldRectForCard = (id) => {
    const fromMap = lookupWorldRect(id);
    if (isValidWorldRect(fromMap)) return fromMap;
    return cardWorldRect && id === rootWorldCardKey && isValidWorldRect(cardWorldRect) ? cardWorldRect : null;
  };
  const allBoardCardsHaveWorldRects = allBoardCards.length > 0
    && allBoardCards.every((c) => getWorldRectForCard(c.id) !== null);
  const resolveWorldOrScaledRect = (entry) => {
    const wg = allBoardCardsHaveWorldRects ? getWorldRectForCard(entry.id) : null;
    if (wg) {
      return {
        left: wg.x,
        top: wg.y,
        right: wg.x + wg.width,
        bottom: wg.y + wg.height,
        width: wg.width,
        height: wg.height,
      };
    }
    if (rectScale > 0 && rectScale !== 1) {
      const inv = 1 / rectScale;
      return {
        left: entry.rect.left * inv,
        top: entry.rect.top * inv,
        right: entry.rect.right * inv,
        bottom: entry.rect.bottom * inv,
        width: entry.rect.width * inv,
        height: entry.rect.height * inv,
      };
    }
    return entry.rect;
  };

  // 4c. Board-level check: card_misalignment (near-aligned sibling cards off by 4px..28px).
  // Evaluate in zoom-invariant world space (preferring cardWorldRects when available, else normalizing
  // screen rects by 1 / rectScale) so zoomed views (< 1.0x Fit-to-Screen or > 1.0x) report exact world
  // deltas and never miss near-aligned siblings due to viewport scaling.
  if (allBoardCards.length >= 2) {
    const MISALIGN_MIN_PX = 4;
    const MISALIGN_MAX_PX = 28;
    const NEIGHBOR_MAX_GAP_PX = 400;
    const alignedCards = allBoardCards.map((entry) => ({
      id: entry.id,
      rect: resolveWorldOrScaledRect(entry),
    }));
    for (let i = 0; i < alignedCards.length; i += 1) {
      const a = alignedCards[i];
      for (let j = i + 1; j < alignedCards.length; j += 1) {
        const b = alignedCards[j];
        if (rectIntersectionArea(a.rect, b.rect) > safeOverlapMin) continue;

        const gapX = Math.max(0, Math.max(a.rect.left - b.rect.right, b.rect.left - a.rect.right));
        const gapY = Math.max(0, Math.max(a.rect.top - b.rect.bottom, b.rect.top - a.rect.bottom));
        const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
        const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);

        // Horizontal siblings: separated along X, sharing >= 50% vertical span, top y off by 4..28px
        if (
          overlapX <= 1
          && gapX <= NEIGHBOR_MAX_GAP_PX
          && overlapY >= Math.min(a.rect.height, b.rect.height) * 0.5
        ) {
          const deltaY = round2(Math.abs(a.rect.top - b.rect.top));
          if (deltaY >= MISALIGN_MIN_PX && deltaY <= MISALIGN_MAX_PX) {
            const [anchor, shifted] = a.rect.left <= b.rect.left ? [a, b] : [b, a];
            const finding = {
              code: 'card_misalignment',
              severity: 'warning',
              elementId: anchor.id,
              otherElementId: shifted.id,
              cardIds: [anchor.id, shifted.id],
              axis: 'y',
              deltaPx: deltaY,
              targetCoord: round2(anchor.rect.top),
              detail: `Horizontal sibling cards "${anchor.id}" and "${shifted.id}" are top-misaligned by ${deltaY}px (align y to ${round2(anchor.rect.top)})`,
            };
            warnings.push(finding);
            if (strictAlignment === true) defects.push(finding);
          }
        } else if (
          // Vertical siblings: separated along Y, sharing >= 50% horizontal span, left x off by 4..28px
          overlapY <= 1
          && gapY <= NEIGHBOR_MAX_GAP_PX
          && overlapX >= Math.min(a.rect.width, b.rect.width) * 0.5
        ) {
          const deltaX = round2(Math.abs(a.rect.left - b.rect.left));
          if (deltaX >= MISALIGN_MIN_PX && deltaX <= MISALIGN_MAX_PX) {
            const [anchor, shifted] = a.rect.top <= b.rect.top ? [a, b] : [b, a];
            const finding = {
              code: 'card_misalignment',
              severity: 'warning',
              elementId: anchor.id,
              otherElementId: shifted.id,
              cardIds: [anchor.id, shifted.id],
              axis: 'x',
              deltaPx: deltaX,
              targetCoord: round2(anchor.rect.left),
              detail: `Vertical sibling cards "${anchor.id}" and "${shifted.id}" are left-misaligned by ${deltaX}px (align x to ${round2(anchor.rect.left)})`,
            };
            warnings.push(finding);
            if (strictAlignment === true) defects.push(finding);
          }
        }
      }
    }
  }

  // 4d. Board-level check: sampled connector curve crossing through non-endpoint cards (connector_crosses_card).
  const rawConnectors = Array.isArray(optConnectors)
    ? optConnectors
    : (Array.isArray(inventory?.connectors) ? inventory.connectors : []);
  if (rawConnectors.length > 0 && allBoardCards.length > 0) {
    rawConnectors.forEach((conn, idx) => {
      if (!conn || typeof conn !== 'object') return;
      if (isOccludedPillEntry(conn)) return;
      const connId = typeof conn.id === 'string' && conn.id.trim() ? conn.id.trim() : `connector_${idx + 1}`;
      const endpoints = new Set();
      for (const rawEp of [conn.fromId, conn.toId, conn.from, conn.to]) {
        if (typeof rawEp === 'string' && rawEp.trim()) endpoints.add(rawEp.trim());
        else if (rawEp && typeof rawEp === 'object' && typeof rawEp.id === 'string' && rawEp.id.trim()) endpoints.add(rawEp.id.trim());
      }
      if (Array.isArray(conn.endpointIds)) {
        for (const eid of conn.endpointIds) {
          if (typeof eid === 'string' && eid.trim()) endpoints.add(eid.trim());
        }
      }
      const pts = extractConnectorSamplePoints(conn, boardCardMap);
      if (pts.length < 2) return;
      for (const boardCard of allBoardCards) {
        if (endpoints.has(boardCard.id)) continue;
        let crosses = false;
        for (let k = 0; k < pts.length; k += 1) {
          if (pts[k] && pointInsideRectInterior(pts[k], boardCard.rect)) {
            crosses = true;
            break;
          }
          if (
            k + 1 < pts.length
            && pts[k]
            && pts[k + 1]
            && segmentIntersectsRectInterior(pts[k].x, pts[k].y, pts[k + 1].x, pts[k + 1].y, boardCard.rect)
          ) {
            crosses = true;
            break;
          }
        }
        if (crosses) {
          defects.push({
            code: 'connector_crosses_card',
            severity: 'high',
            elementId: connId,
            otherElementId: boardCard.id,
            cardId: boardCard.id,
            detail: `Connector "${connId}" path crosses through non-endpoint card "${boardCard.id}"`,
          });
        }
      }
    });
  }

  // 4e. Board-level check: narrative reading-order reversal along directed storyline chains (A -> B -> C).
  if (rawConnectors.length >= 2 && allBoardCards.length >= 3) {
    const worldRectByCardId = new Map();
    for (const c of allBoardCards) {
      worldRectByCardId.set(c.id, resolveWorldOrScaledRect(c));
    }
    const directedEdges = [];
    const incomingByCard = new Map();
    const outgoingByCard = new Map();
    rawConnectors.forEach((conn, idx) => {
      if (!conn || typeof conn !== 'object') return;
      if (conn.direction === 'bidirectional' || conn.direction === 'none' || conn.isBackEdge === true || conn.kind === 'feedback') return;
      const fromId = typeof conn.fromId === 'string'
        ? conn.fromId.trim()
        : (typeof conn.from === 'string' ? conn.from.trim() : (typeof conn.from?.id === 'string' ? conn.from.id.trim() : ''));
      const toId = typeof conn.toId === 'string'
        ? conn.toId.trim()
        : (typeof conn.to === 'string' ? conn.to.trim() : (typeof conn.to?.id === 'string' ? conn.to.id.trim() : ''));
      if (!fromId || !toId || fromId === toId) return;
      if (!worldRectByCardId.has(fromId) || !worldRectByCardId.has(toId)) return;
      const connId = typeof conn.id === 'string' && conn.id.trim() ? conn.id.trim() : `connector_${idx + 1}`;
      const edge = { id: connId, fromId, toId };
      directedEdges.push(edge);
      if (!outgoingByCard.has(fromId)) outgoingByCard.set(fromId, []);
      outgoingByCard.get(fromId).push(edge);
      if (!incomingByCard.has(toId)) incomingByCard.set(toId, []);
      incomingByCard.get(toId).push(edge);
    });

    // Identify edges participating in at least one 3-card directed chain (A -> B -> C).
    const chainEdgeSet = new Set();
    for (const [midId, inEdges] of incomingByCard.entries()) {
      const outEdges = outgoingByCard.get(midId);
      if (!outEdges || outEdges.length === 0) continue;
      for (const ie of inEdges) {
        for (const oe of outEdges) {
          if (ie.fromId === oe.toId) continue; // skip 2-node bidirectional ping-pong cycle
          chainEdgeSet.add(ie);
          chainEdgeSet.add(oe);
        }
      }
    }

    const flaggedReversal = new Set();
    for (const edge of chainEdgeSet) {
      const fromRect = worldRectByCardId.get(edge.fromId);
      const toRect = worldRectByCardId.get(edge.toId);
      if (!fromRect || !toRect) continue;
      const dx = ((toRect.left + toRect.right) / 2) - ((fromRect.left + fromRect.right) / 2);
      const dy = ((toRect.top + toRect.bottom) / 2) - ((fromRect.top + fromRect.bottom) / 2);
      const refW = Math.min(fromRect.width, toRect.width);
      const refH = Math.min(fromRect.height, toRect.height);
      const sharpLeft = dx < -Math.max(40, refW * 0.25);
      const sharpUp = dy < -Math.max(80, refH * 0.75) && toRect.bottom <= fromRect.top + refH * 0.25;

      let reversed = false;
      let reason = '';
      // 1. Stepping sharply backward right-to-left AND upward simultaneously breaks both L->R and T->B reading order.
      if (sharpLeft && sharpUp) {
        reversed = true;
        reason = `steps sharply backward (dx=${round2(dx)}px, dy=${round2(dy)}px)`;
      } else if (sharpLeft && Math.abs(dy) <= refH * 0.4) {
        // 2. Same-row backtrack directly after a same-row L->R step (not a row-2 serpentine turn after stepping down).
        const prevEdges = incomingByCard.get(edge.fromId) || [];
        const followedSameRowForward = prevEdges.some((pe) => {
          if (pe.fromId === edge.toId) return false;
          const prevRect = worldRectByCardId.get(pe.fromId);
          if (!prevRect) return false;
          const prevDx = ((fromRect.left + fromRect.right) / 2) - ((prevRect.left + prevRect.right) / 2);
          const prevDy = ((fromRect.top + fromRect.bottom) / 2) - ((prevRect.top + prevRect.bottom) / 2);
          const prevRefW = Math.min(prevRect.width, fromRect.width);
          const prevRefH = Math.min(prevRect.height, fromRect.height);
          return prevDx > Math.max(40, prevRefW * 0.25) && Math.abs(prevDy) <= prevRefH * 0.4;
        });
        if (followedSameRowForward) {
          reversed = true;
          reason = `reverses right-to-left on the same row (dx=${round2(dx)}px, dy=${round2(dy)}px)`;
        }
      }

      if (reversed && !flaggedReversal.has(`${edge.fromId}->${edge.toId}`)) {
        flaggedReversal.add(`${edge.fromId}->${edge.toId}`);
        defects.push({
          code: 'narrative_order_reversed',
          severity: 'medium',
          elementId: edge.fromId,
          otherElementId: edge.toId,
          connectorId: edge.id,
          dx: round2(dx),
          dy: round2(dy),
          detail: `Narrative storyline flow "${edge.fromId}" -> "${edge.toId}" ${reason}`,
        });
      }
    }
  }

  const repairSuggestions = buildVisualAuditRepairSuggestions({
    defects,
    warnings,
    cardId,
    cardRect,
    allBoardCards,
    hudRectsNorm,
    frameHeaderRectsNorm,
    frameMemberRectById,
    connectorPillRectsNorm,
    cardWorldRect,
    cardWorldRects,
    useWorldRectsForBoard: allBoardCardsHaveWorldRects,
    rectScale,
    overlapThresholdPx2: safeOverlapMin,
    movableCardIds,
  });

  const byCode = Object.create(null);
  for (const d of defects) {
    byCode[d.code] = (byCode[d.code] || 0) + 1;
  }
  const warningsByCode = Object.create(null);
  for (const w of warnings) {
    warningsByCode[w.code] = (warningsByCode[w.code] || 0) + 1;
  }

  return {
    ok: defects.length === 0,
    defectCount: defects.length,
    defects,
    warnings,
    warningCount: warnings.length,
    repairSuggestions,
    elements,
    cardRect,
    summary: {
      cardId,
      elementCount: elements.length,
      defectCount: defects.length,
      warningCount: warnings.length,
      byCode: { ...byCode },
      warningsByCode: { ...warningsByCode },
      truncated: Boolean(inventory?.truncated),
      totalCandidates: Number.isFinite(inventory?.totalCandidates) ? inventory.totalCandidates : elements.length,
    },
  };
}

/**
 * auditVisualDom(rootEl, options = {})
 *
 * Convenience entry point combining DOM inventory extraction (including widget containers,
 * SVG viewBox downscale, WCAG contrast resolution, and per-card balanced element quota)
 * with deterministic geometry auditing.
 */
export function auditVisualDom(rootEl, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const inventory = extractVisualElementInventory(rootEl, opts);
  return auditVisualRegionGeometry(inventory, {
    checkWidgetBodyScrollOverflow: true,
    ...opts,
  });
}

/**
 * auditVisualSnapshot(snapshot, options = {})
 *
 * Convenience entry point for auditing a pre-collected visual snapshot containing
 * `elements`, `widgetContainers` / `widgetBodies`, `cards`, `connectors`, `connectorPills`,
 * `frameHeaders`, and `hudRects`.
 */
export function auditVisualSnapshot(snapshot, options = {}) {
  const snap = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const opts = options && typeof options === 'object' ? options : {};
  return auditVisualRegionGeometry(snap, {
    checkWidgetBodyScrollOverflow: true,
    ...snap,
    ...opts,
  });
}
