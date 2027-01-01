/**
 * EGDeskVisualWidgets.sys.mjs
 *
 * 4 Elite Shared Visual Widget Cards promoted to 1st-class Desk Canvas Cards
 * (Phase 1 of Briefing-as-Principle & Unified Canvas Design Tools):
 *   1. `compare`  (side-by-side comparison / decision matrix / 2x2 quadrant)
 *   2. `chart`    (proportional horizontal bar chart / KPI metrics grid)
 *   3. `diagram`  (flow SVG / status timeline / architecture layers)
 *   4. `approval` (Philosophy #6 1st-person irreversible-action approval receipt)
 *
 * Strictly XSS-safe (zero `innerHTML`, DOM/SVG elements + `textContent` only)
 * and guarded by Anti-Text-Dump validation.
 */

export const VISUAL_WIDGET_TYPES = Object.freeze(['compare', 'chart', 'diagram', 'approval']);
export const VISUAL_WIDGET_LABELS = Object.freeze({
  compare: '비교',
  chart: '차트',
  diagram: '도식',
  approval: '승인',
});

export const VISUAL_WIDGET_DEFAULT_SIZES = Object.freeze({
  compare: Object.freeze({ width: 470, height: 210 }),
  chart: Object.freeze({ width: 420, height: 245 }),
  diagram: Object.freeze({ width: 470, height: 205 }),
  approval: Object.freeze({ width: 420, height: 265 }),
});

export const INNER_SPATIAL_TOKENS = Object.freeze({
  minFontPx: 11,
  nodePadX: 16,
  nodePadY: 12,
  nodeMinWidth: 120,
  nodeGapX: 64,
  nodeGapY: 92,
  edgeLabelPadX: 8,
  edgeLabelPadY: 4,
  edgeLabelClearancePx: 8,
  tableColMinPx: 96,
  tableCellPadX: 12,
  artboardPanelGapPx: 16,
});

const FLOW_DIAGRAM_VARIANTS = new Set(['flow', 'graph', 'layered', 'sequence']);
const CHART_METRICS_VARIANTS = new Set(['metrics', 'kpi', 'metric', 'kpi-grid']);

const APPROVAL_ACTION_BADGES = Object.freeze({
  'send-email': '외부 메일 발송',
  'shared-write': '공유 문서 저장',
  delete: '영구 삭제',
  'erp-save': 'ERP 전표 반영',
  'external-post': '외부 실행 확인',
});

const APPROVAL_STATUS_LABELS = Object.freeze({
  pending: '승인 대기',
  approved: '승인 완료',
  cancelled: '취소됨',
});

const TIMELINE_STATUS_LABELS = Object.freeze({
  done: '완료',
  active: '진행 중',
  pending: '예정',
  blocked: '막힘',
});

const VALID_TONES = new Set(['neutral', 'primary', 'good', 'warn', 'bad']);
const SVG_NS = 'http://www.w3.org/2000/svg';

// 임시 이름 (Lane ABLOFF): 룩 켜짐 기준 루트 class. 아트보드 CSS(.egd-artboard-*)는 모두 이 class 아래로 한정된다.
export const ARTBOARD_LOOK_CLASS = 'egd-design-virtual';

// 임시 이름 (Lane ABLOFF): 문서 루트에 룩 class 가 붙어 있는지 확인한다.
export function isArtboardLookOn(doc) {
  try {
    return doc?.documentElement?.classList?.contains?.(ARTBOARD_LOOK_CLASS) === true;
  } catch {
    return false;
  }
}

// 임시 이름 (Lane ABLOFF): 룩 꺼짐 구조 스타일만 인라인으로 주고, 룩이 켜지면 같은 속성만 걷어내 CSS 가 그대로 이기게 한다.
function setArtboardStyleProp(style, prop, value) {
  if (!style) return;
  try {
    if (typeof style.setProperty === 'function') style.setProperty(prop, value);
    else style[prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
  } catch {}
}

function removeArtboardStyleProp(style, prop) {
  if (!style) return;
  try {
    if (typeof style.removeProperty === 'function') style.removeProperty(prop);
    else {
      const camel = prop.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (prop in style) delete style[prop];
      if (camel in style) style[camel] = '';
    }
  } catch {}
}

// 임시 이름 (Lane ABLOFF): 문서별 루트 class 관찰기. 아트보드 여러 개가 열려도 관찰기는 문서당 1개만 둔다.
const artboardLookRegistries = new WeakMap();

function resolveArtboardMutationObserver(doc, callbacks) {
  if (typeof callbacks?.MutationObserver === 'function') return callbacks.MutationObserver;
  if (typeof doc?.defaultView?.MutationObserver === 'function') return doc.defaultView.MutationObserver;
  if (typeof doc?.ownerGlobal?.MutationObserver === 'function') return doc.ownerGlobal.MutationObserver;
  if (typeof globalThis.MutationObserver === 'function') return globalThis.MutationObserver;
  return null;
}

function syncArtboardStructuralFallback(structuralNodes, lookOn) {
  for (const [node, props] of structuralNodes) {
    const style = node?.style;
    if (!style) continue;
    for (const [prop, value] of Object.entries(props)) {
      if (lookOn) removeArtboardStyleProp(style, prop);
      else setArtboardStyleProp(style, prop, value);
    }
  }
}

function bindArtboardLookFallback(doc, root, structuralNodes, callbacks) {
  const sync = () => {
    syncArtboardStructuralFallback(structuralNodes, isArtboardLookOn(doc));
  };
  sync();

  const rootEl = doc?.documentElement;
  const ObserverCtor = resolveArtboardMutationObserver(doc, callbacks);
  if (!rootEl || typeof ObserverCtor !== 'function') return;

  let registry = artboardLookRegistries.get(doc);
  if (!registry || registry.ObserverCtor !== ObserverCtor) {
    if (registry?.observer) {
      try { registry.observer.disconnect(); } catch {}
    }
    if (registry?.unloadHandler) {
      try { doc?.defaultView?.removeEventListener?.('unload', registry.unloadHandler); } catch {}
    }
    const entries = new Set();
    const runAll = () => {
      for (const ref of [...entries]) {
        const item = typeof ref?.deref === 'function' ? ref.deref() : ref;
        if (!item) {
          entries.delete(ref);
          continue;
        }
        if (item.root?.isConnected === true) item.seenConnected = true;
        if (item.seenConnected && item.root?.isConnected === false) {
          entries.delete(ref);
          continue;
        }
        try { item.sync(); } catch {}
      }
      if (entries.size === 0) {
        try { registry.observer?.disconnect?.(); } catch {}
        if (registry.unloadHandler) {
          try { doc?.defaultView?.removeEventListener?.('unload', registry.unloadHandler); } catch {}
        }
        artboardLookRegistries.delete(doc);
      }
    };
    let observer = null;
    try {
      observer = new ObserverCtor(runAll);
      observer.observe(rootEl, { attributes: true, attributeFilter: ['class'] });
    } catch {
      observer = null;
    }
    if (!observer) return;
    const unloadHandler = () => {
      try { observer.disconnect(); } catch {}
      entries.clear();
      artboardLookRegistries.delete(doc);
    };
    registry = { entries, observer, ObserverCtor, unloadHandler };
    artboardLookRegistries.set(doc, registry);
    try {
      doc?.defaultView?.addEventListener?.('unload', unloadHandler, { once: true });
    } catch {}
  }

  const entry = {
    root,
    seenConnected: root?.isConnected === true,
    sync,
  };
  let storedWeak = false;
  if (typeof WeakRef === 'function') {
    try {
      root._egdArtboardLookEntry = entry;
      registry.entries.add(new WeakRef(entry));
      storedWeak = true;
    } catch {
      storedWeak = false;
    }
  }
  if (!storedWeak) registry.entries.add(entry);
}

// Strict allowlist for Figma-style declarative vector artboard SVG (zero innerHTML, zero script/foreignObject/external URLs).
const ARTBOARD_SVG_TAGS = new Set([
  'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path',
  'text', 'tspan', 'defs', 'marker', 'linearGradient', 'stop',
]);
const ARTBOARD_SVG_NUM_ATTRS = new Set([
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'width', 'height', 'stroke-width', 'font-size', 'opacity', 'fill-opacity',
  'stroke-opacity', 'dx', 'dy', 'refX', 'refY', 'markerWidth', 'markerHeight', 'offset',
]);
const ARTBOARD_SVG_COLOR_ATTRS = new Set(['fill', 'stroke', 'stop-color']);
// 임시 이름: 같은 svg 안의 id 를 가리킬 수 있는 속성(색 3종 + marker 2종).
const ARTBOARD_SVG_REF_ATTRS = new Set(['fill', 'stroke', 'stop-color', 'marker-start', 'marker-end']);
const ARTBOARD_SVG_ENUM_ATTRS = Object.freeze({
  'stroke-linecap': new Set(['butt', 'round', 'square']),
  'stroke-linejoin': new Set(['miter', 'round', 'bevel']),
  'text-anchor': new Set(['start', 'middle', 'end']),
  'dominant-baseline': new Set(['auto', 'middle', 'central', 'hanging']),
  'font-weight': new Set(['400', '500', '600', '700', '800', '900', 'normal', 'bold']),
  'vector-effect': new Set(['non-scaling-stroke']),
  orient: new Set(['auto', 'auto-start-reverse']),
});
const SAFE_NUM_RE = /^-?\d+(?:\.\d+)?%?$/;
const SAFE_VIEWBOX_RE = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/;
const SAFE_PATH_D_RE = /^[MmLlHhVvCcSsQqTtAaZz0-9.,+\-\s]+$/;
const SAFE_POINTS_RE = /^[0-9.,+\-\s]+$/;
const SAFE_DASHARRAY_RE = /^[0-9.,\s]+$/;
const SAFE_ID_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;
const SAFE_LOCAL_URL_RE = /^url\(#([a-zA-Z][a-zA-Z0-9_-]{0,31})\)$/;
// Colors: only keywords, design tokens (--egd-* / --egdv-*), or a same-SVG url(#id) (checked separately). Raw #hex is refused.
const SAFE_COLOR_KEYWORD_RE = /^(?:none|transparent|currentColor)$/i;
const SAFE_COLOR_TOKEN_RE = /^var\(--egdv?-[a-z0-9-]{1,48}\)$/;
const RAW_HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const MAX_ARTBOARD_WARNINGS = 24; // 임시 이름
const SAFE_TRANSFORM_RE = /^(?:(?:translate|rotate|scale)\(\s*-?\d+(?:\.\d+)?(?:\s*[,\s]\s*-?\d+(?:\.\d+)?){0,2}\s*\)\s*)+$/;
const MAX_ARTBOARD_SVG_NODES = 240;
const MAX_ARTBOARD_SVG_DEPTH = 8;
const MAX_ARTBOARD_SVG_VISITED = 2048;
const MAX_ARTBOARD_SVG_NUM_LEN = 24;
const MAX_ARTBOARD_SVG_VIEWBOX_LEN = 96;
const DEFAULT_ARTBOARD_VIEWBOX = '0 0 360 240';

function safePrimitiveString(raw) {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'bigint') return String(raw);
  return '';
}

// 임시 이름: 거부한 아트보드 속성을 검증 결과 warnings 로 모은다. budget.warnings 가 배열일 때만 쌓는다(없으면 조용히 버림).
function noteArtboardWarning(budget, warning) {
  const sink = budget && Array.isArray(budget.warnings) ? budget.warnings : null;
  if (!sink) return;
  if (sink.length >= MAX_ARTBOARD_WARNINGS) {
    budget.warningsDropped = (budget.warningsDropped || 0) + 1;
    return;
  }
  const where = budget.where || 'svg';
  const value = warning.value === undefined ? undefined : cleanStr(safePrimitiveString(warning.value), 48);
  const subject = warning.attr ? `${warning.attr}="${value ?? ''}"` : '';
  const message = ARTBOARD_WARNING_MESSAGES[warning.code]
    ? ARTBOARD_WARNING_MESSAGES[warning.code](where, warning.tag, subject)
    : `${where} <${warning.tag}> ${subject}`.trim();
  sink.push({ code: warning.code, where, tag: warning.tag, attr: warning.attr, ...(value === undefined ? {} : { value }), message });
}

// 임시 이름: warnings 문구(화면에 보이는 말은 동작만 설명한다).
const ARTBOARD_WARNING_MESSAGES = Object.freeze({
  'raw-hex-color': (where, tag, subject) => `${where} <${tag}> ${subject}: raw #hex 색은 쓸 수 없어 속성을 제거했습니다(부모 색을 따릅니다). var(--egd-*) 토큰을 쓰세요.`,
  'non-token-color': (where, tag, subject) => `${where} <${tag}> ${subject}: 허용되지 않은 색이라 속성을 제거했습니다. none · transparent · currentColor · var(--egd-*) · 같은 svg 안 url(#id)만 쓸 수 있습니다.`,
  'unresolved-ref': (where, tag, subject) => `${where} <${tag}> ${subject}: 같은 svg 안에 정의된 id 가 없어 참조를 제거했습니다.`,
  'no-frame': (where) => `${where}: 그림의 크기(viewBox)를 읽지 못해 "${DEFAULT_ARTBOARD_VIEWBOX}" 틀로 그렸습니다. 그 밖으로 나간 부분은 보이지 않습니다. ${where}.viewBox 에 그림 전체가 드는 "0 0 너비 높이"를 적어 다시 보내세요.`,
  'duplicate-id': (where, tag, subject) => `${where} <${tag}> ${subject}: 같은 svg 안에서 id 가 겹쳐 뒤쪽 id 를 제거했습니다.`,
});

function finishArtboardWarnings(budget) {
  const list = Array.isArray(budget?.warnings) ? budget.warnings.slice() : [];
  if (budget?.warningsDropped > 0) {
    list.push({ code: 'more', message: `그 밖에 ${budget.warningsDropped}건의 거부 항목이 더 있어 생략했습니다.` });
  }
  return list;
}

function sanitizeArtboardSvgNode(raw, budget, depth) {
  budget.visited = (budget.visited || 0) + 1;
  if (budget.visited > MAX_ARTBOARD_SVG_VISITED) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (depth > MAX_ARTBOARD_SVG_DEPTH || budget.count >= MAX_ARTBOARD_SVG_NODES) return null;
  const tag = typeof raw.tag === 'string' ? raw.tag.trim() : '';
  if (!ARTBOARD_SVG_TAGS.has(tag)) return null;
  budget.count += 1;

  const attrs = {};
  if (raw.attrs && typeof raw.attrs === 'object' && !Array.isArray(raw.attrs)) {
    let seenAttrs = 0;
    for (const [key, rawVal] of Object.entries(raw.attrs)) {
      if (++seenAttrs > 256) break;
      if (rawVal === null || rawVal === undefined) continue;
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.startsWith('on')
        || lowerKey === 'style'
        || lowerKey === 'href'
        || lowerKey === 'xlink:href'
        || lowerKey === 'xmlns'
        || lowerKey.startsWith('xmlns:')
      ) continue;
      if (typeof rawVal !== 'string' && typeof rawVal !== 'number') continue;
      const val = String(rawVal).trim();
      if (!val) continue;
      if (ARTBOARD_SVG_NUM_ATTRS.has(key)) {
        if (val.length <= MAX_ARTBOARD_SVG_NUM_LEN && SAFE_NUM_RE.test(val)) attrs[key] = val;
      } else if (ARTBOARD_SVG_COLOR_ATTRS.has(key)) {
        if (SAFE_COLOR_KEYWORD_RE.test(val) || SAFE_COLOR_TOKEN_RE.test(val) || SAFE_LOCAL_URL_RE.test(val)) {
          attrs[key] = val;
        } else {
          // Raw #hex (and any other non-token color) is refused: the attribute is dropped so the color is inherited.
          noteArtboardWarning(budget, {
            code: RAW_HEX_COLOR_RE.test(val) ? 'raw-hex-color' : 'non-token-color',
            tag,
            attr: key,
            value: val,
          });
        }
      } else if (Object.prototype.hasOwnProperty.call(ARTBOARD_SVG_ENUM_ATTRS, key)) {
        if (ARTBOARD_SVG_ENUM_ATTRS[key].has(val)) attrs[key] = val;
      } else if (key === 'd' && tag === 'path') {
        if (val.length <= 2000 && SAFE_PATH_D_RE.test(val)) attrs[key] = val;
      } else if (key === 'points' && (tag === 'polyline' || tag === 'polygon')) {
        if (val.length <= 1000 && SAFE_POINTS_RE.test(val)) attrs[key] = val;
      } else if (key === 'stroke-dasharray') {
        if (val.length <= 64 && SAFE_DASHARRAY_RE.test(val)) attrs[key] = val;
      } else if (key === 'transform') {
        if (val.length <= 160 && SAFE_TRANSFORM_RE.test(val)) attrs[key] = val;
      } else if (key === 'id') {
        if (SAFE_ID_RE.test(val)) attrs[key] = val;
      } else if ((key === 'marker-end' || key === 'marker-start') && SAFE_LOCAL_URL_RE.test(val)) {
        attrs[key] = val;
      }
    }
  }

  const out = { tag, attrs };
  if ((tag === 'text' || tag === 'tspan') && typeof raw.text === 'string') {
    out.text = cleanStr(raw.text, 80);
  }
  if (Array.isArray(raw.children) && raw.children.length) {
    const kids = [];
    for (const child of raw.children) {
      if (budget.count >= MAX_ARTBOARD_SVG_NODES || (budget.visited || 0) >= MAX_ARTBOARD_SVG_VISITED) break;
      const cleanChild = sanitizeArtboardSvgNode(child, budget, depth + 1);
      if (cleanChild) kids.push(cleanChild);
    }
    if (kids.length) out.children = kids;
  }
  return out;
}

function cleanArtboardViewBox(raw) {
  const text = Array.isArray(raw) && raw.length === 4 ? raw.map(safePrimitiveString).join(' ') : raw;
  if (typeof text !== 'string' || text.length > 256) return '';
  const viewBox = text.trim().replace(/\s*,\s*|\s+/g, ' ');
  if (viewBox.length > MAX_ARTBOARD_SVG_VIEWBOX_LEN || !SAFE_VIEWBOX_RE.test(viewBox)) return '';
  const [x, y, width, height] = viewBox.split(' ').map(Number);
  return Math.abs(x) <= 100000 && Math.abs(y) <= 100000 && width > 0 && width <= 10000 && height > 0 && height <= 10000
    ? viewBox
    : '';
}

// 그림의 틀(viewBox)을 읽는다. 제자리는 svg.viewBox 지만, svg 를 다른 노드처럼 적어 attrs 에 넣거나 너비·높이만 적는 AI 도 있다.
// 못 읽으면 빈 글을 돌려준다(여기서 지어내지 않는다).
export function readArtboardViewBox(raw) {
  if (!raw || typeof raw !== 'object') return '';
  const attrs = raw.attrs && typeof raw.attrs === 'object' ? raw.attrs : {};
  const size = key => safePrimitiveString(raw[key] ?? attrs[key]).trim().replace(/px$/i, '');
  return cleanArtboardViewBox(raw.viewBox)
    || cleanArtboardViewBox(attrs.viewBox)
    || cleanArtboardViewBox(`0 0 ${size('width')} ${size('height')}`);
}

export function sanitizeArtboardSvg(raw, budget = { count: 0 }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const viewBox = readArtboardViewBox(raw);
  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children = [];
  for (const child of rawChildren) {
    if (budget.count >= MAX_ARTBOARD_SVG_NODES || (budget.visited || 0) >= MAX_ARTBOARD_SVG_VISITED) break;
    const cleanChild = sanitizeArtboardSvgNode(child, budget, 1);
    if (cleanChild) children.push(cleanChild);
  }
  if (!children.length) return null;
  if (!viewBox) noteArtboardWarning(budget, { code: 'no-frame', tag: 'svg', attr: 'viewBox', value: raw.viewBox });
  return { viewBox: viewBox || DEFAULT_ARTBOARD_VIEWBOX, children };
}

// 임시 이름: 한 svg(최상위 도식 하나 또는 패널 하나) 안의 id · 참조를 정리한다.
//  - id 는 정의되어 있는 것만 남기고, 같은 svg 안에서 겹치면 뒤쪽을 버린다.
//  - url(#id) 참조(fill · stroke · stop-color · marker-start · marker-end)는 같은 svg 안에 정의가 있을 때만 남긴다.
//    정의가 없는 참조(예: 크롬 문서의 egd-desk-rail)는 속성째 제거한다.
//  - prefix 가 있으면 남은 id 와 그 참조를 함께 prefix 로 바꾼다(화면에 그릴 때).
// 입력은 이미 sanitizeArtboardSvg 를 거친 구조이며, 새 객체를 돌려준다(입력은 바꾸지 않는다).
function scopeArtboardSvg(svg, { prefix = '', warn = null } = {}) {
  if (!svg || !Array.isArray(svg.children)) return svg;
  const defined = new Set();
  const collect = (nodes) => {
    for (const node of nodes) {
      const id = node?.attrs?.id;
      if (typeof id === 'string' && id) defined.add(id);
      if (Array.isArray(node?.children)) collect(node.children);
    }
  };
  collect(svg.children);

  const seen = new Set();
  const walk = (node) => {
    const attrs = {};
    for (const [key, val] of Object.entries(node.attrs || {})) {
      if (key === 'id') {
        if (seen.has(val)) {
          if (warn) warn({ code: 'duplicate-id', tag: node.tag, attr: key, value: val });
          continue;
        }
        seen.add(val);
        attrs.id = `${prefix}${val}`;
        continue;
      }
      if (ARTBOARD_SVG_REF_ATTRS.has(key)) {
        const ref = SAFE_LOCAL_URL_RE.exec(val);
        if (ref) {
          if (!defined.has(ref[1])) {
            if (warn) warn({ code: 'unresolved-ref', tag: node.tag, attr: key, value: val });
            continue;
          }
          attrs[key] = `url(#${prefix}${ref[1]})`;
          continue;
        }
      }
      attrs[key] = val;
    }
    const out = { tag: node.tag, attrs };
    if (node.text !== undefined) out.text = node.text;
    if (Array.isArray(node.children)) out.children = node.children.map(walk);
    return out;
  };
  return { ...svg, children: svg.children.map(walk) };
}

let artboardScopeSeq = 0; // 임시 이름: 모듈 안에서 위젯을 그릴 때마다 1씩 늘는 번호(위젯 인스턴스마다 다른 id 접두어).

// 임시 이름: 위젯 인스턴스 하나에 쓸 id 접두어(끝에 '-' 없음). 문서에 이미 같은 접두어의 id 가 있으면 건너뛴다.
function nextArtboardIdScope(doc) {
  for (let tries = 0; tries < 32; tries += 1) {
    artboardScopeSeq += 1;
    const scope = `egdab${artboardScopeSeq.toString(36)}`;
    let taken = false;
    try {
      taken = typeof doc?.querySelector === 'function' && Boolean(doc.querySelector(`[id^="${scope}-"]`));
    } catch { taken = false; }
    if (!taken) return scope;
  }
  artboardScopeSeq += 1;
  return `egdab${Date.now().toString(36)}x${artboardScopeSeq.toString(36)}`;
}

function renderArtboardSvgTree(doc, rawSpec, className = 'egd-artboard-svg', idPrefix = '') {
  // Every id and every reference to it carries the widget-instance prefix, so two artboards (or two panels)
  // that both use e.g. a marker id "arrow" never share an id with each other or with the chrome document.
  const spec = scopeArtboardSvg(rawSpec, { prefix: idPrefix });
  const root = svgEl(doc, 'svg', {
    class: className,
    viewBox: spec.viewBox,
    preserveAspectRatio: 'xMidYMid meet',
    role: 'img',
  });
  const appendNode = (parent, nodeSpec) => {
    const styleOverrides = (nodeSpec.tag === 'text' || nodeSpec.tag === 'tspan')
      ? { fontFamily: 'var(--egd-font)' }
      : null;
    const node = svgEl(doc, nodeSpec.tag, nodeSpec.attrs || {}, nodeSpec.text ?? null, styleOverrides);
    if (Array.isArray(nodeSpec.children)) {
      for (const child of nodeSpec.children) appendNode(node, child);
    }
    parent.appendChild(node);
  };
  for (const child of spec.children) appendNode(root, child);
  return root;
}

function safeSliceCodeUnits(str, maxUnits) {
  if (str.length <= maxUnits) return str;
  let cut = Math.max(0, maxUnits);
  if (cut > 0 && cut < str.length) {
    const hi = str.charCodeAt(cut - 1);
    const lo = str.charCodeAt(cut);
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) cut -= 1;
  }
  return str.slice(0, cut);
}

function cleanStr(raw, maxLen = 140) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw
    .replace(/\r/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxLen) return collapsed;
  return `${safeSliceCodeUnits(collapsed, maxLen - 1).trimEnd()}…`;
}

function cleanCardId(raw, maxLen = 128) {
  if (typeof raw !== 'string') return '';
  const collapsed = raw
    .replace(/\r/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  if (!collapsed) return '';
  return collapsed.length <= maxLen ? collapsed : safeSliceCodeUnits(collapsed, maxLen);
}

function stringOrFiniteNumber(raw) {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return '';
}

function cleanTone(raw, fallback = 'neutral') {
  return VALID_TONES.has(raw) ? raw : fallback;
}

function finiteNum(raw, fallback = 0) {
  try {
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

// A bar without a number is unknown, not zero: null keeps the two apart.
function barValue(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return null;
  const n = finiteNum(raw, NaN);
  return Number.isNaN(n) ? null : n;
}

// Written the way the same figure is written in a chat table: digits grouped by three, a Korean unit or % right behind the number.
function barValueText(item, unit) {
  if (item.valueText) return item.valueText;
  if (item.value === null) return '-';
  const figure = item.value.toLocaleString('en-US', { maximumFractionDigits: 20 });
  return unit ? `${figure}${/^[%\p{Script=Hangul}]/u.test(unit) ? '' : ' '}${unit}` : figure;
}

function el(doc, tag, opts = {}, children = []) {
  const node = doc.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.text !== undefined && opts.text !== null) node.textContent = String(opts.text);
  if (opts.attrs) {
    for (const [k, v] of Object.entries(opts.attrs)) {
      if (v === undefined || v === null) continue;
      node.setAttribute(k, String(v));
    }
  }
  if (opts.data) {
    for (const [k, v] of Object.entries(opts.data)) {
      if (v === undefined || v === null) continue;
      node.setAttribute(`data-${k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, String(v));
    }
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function svgEl(doc, tag, attrs = {}, text = null, styles = null) {
  const node = typeof doc.createElementNS === 'function'
    ? doc.createElementNS(SVG_NS, tag)
    : doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    node.setAttribute(k, String(v));
  }
  if (styles && node.style) {
    for (const [sk, sv] of Object.entries(styles)) {
      if (sv === undefined || sv === null) continue;
      node.style[sk] = String(sv);
    }
  }
  if (text !== null && text !== undefined) node.textContent = String(text);
  return node;
}

function toneFillVar(tone) {
  if (tone === 'good') return 'var(--egd-success-ink, var(--egd-success))';
  if (tone === 'warn') return 'var(--egd-warning-ink, var(--egd-warning))';
  if (tone === 'bad') return 'var(--egd-danger-ink, var(--egd-danger))';
  return 'var(--egd-primary)';
}

function nodeBoxStyle(tone) {
  if (tone === 'primary') {
    return { fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)', strokeWidth: '1.5px' };
  }
  if (tone === 'good') {
    return { fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink, var(--egd-success))', strokeWidth: '1.5px' };
  }
  if (tone === 'warn') {
    return { fill: 'var(--egd-note-soft)', stroke: 'var(--egd-warning-ink, var(--egd-warning))', strokeWidth: '1.5px' };
  }
  if (tone === 'bad') {
    return { fill: 'var(--egd-danger-bg)', stroke: 'var(--egd-danger-ink, var(--egd-danger))', strokeWidth: '1.5px' };
  }
  // No tone: the same ink as the arrows, one hair thinner. A coloured line means a tone.
  return { fill: 'var(--egdv-well, var(--egd-surface))', stroke: 'var(--egd-on-surface-variant)', strokeWidth: '1px' };
}

// ---------------------------------------------------------------------------
// Inner Spatial Design System: CJK-aware text metrics, anti-overlap flow
// diagram layout, deterministic edge-label collision avoidance solver,
// responsive Korean matrix column sizing, recommended widget geometry, and
// static pre-DOM geometry auditing.
// ---------------------------------------------------------------------------

function charWidthFactor(cp) {
  if (
    (cp >= 0x0300 && cp <= 0x036f)
    || (cp >= 0x200b && cp <= 0x200f)
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || (cp >= 0xe0100 && cp <= 0xe01ef)
  ) return 0;

  if (cp === 0x09) return 0.68;
  if (cp === 0x20) return 0.34;

  // CJK / Hangul / full-width characters (~1.05 * fontSizePx)
  if (
    (cp >= 0x1100 && cp <= 0x11ff)
    || (cp >= 0x2e80 && cp <= 0x9fff)
    || (cp >= 0xa960 && cp <= 0xa97f)
    || (cp >= 0xac00 && cp <= 0xd7af)
    || (cp >= 0xd7b0 && cp <= 0xd7ff)
    || (cp >= 0xf900 && cp <= 0xfaff)
    || (cp >= 0xfe10 && cp <= 0xfe1f)
    || (cp >= 0xfe30 && cp <= 0xfe4f)
    || (cp >= 0xff01 && cp <= 0xff60)
    || (cp >= 0xffe0 && cp <= 0xffe6)
    || (cp >= 0x20000 && cp <= 0x3ffff)
  ) return 1.05;

  // Emoji & wide symbols (arrows, box drawing, geometric, dingbats)
  if (cp >= 0x1f000 && cp <= 0x1faff) return 1.12;
  if (cp >= 0x2190 && cp <= 0x27bf) return 1.02;

  // Middle dot, bullet, en/em dashes, ellipsis
  if (cp === 0x00b7 || cp === 0x2022 || cp === 0x2013 || cp === 0x2014 || cp === 0x2026) return 0.55;

  // ASCII / Latin (~0.58 * fontSizePx average)
  if (cp >= 0x21 && cp <= 0x7e) {
    if (cp === 0x57 || cp === 0x4d || cp === 0x40 || cp === 0x25 || cp === 0x77 || cp === 0x6d) return 0.72;
    if (
      cp === 0x69 || cp === 0x49 || cp === 0x6c || cp === 0x31 || cp === 0x6a
      || cp === 0x74 || cp === 0x66 || cp === 0x72
      || cp === 0x2e || cp === 0x2c || cp === 0x3a || cp === 0x3b
      || cp === 0x21 || cp === 0x7c || cp === 0x27 || cp === 0x22
      || cp === 0x28 || cp === 0x29 || cp === 0x5b || cp === 0x5d
    ) return 0.38;
    if (cp >= 0x41 && cp <= 0x5a) return 0.64;
    return 0.58;
  }

  return 0.6;
}

/**
 * Estimate rendered visual width (px) of single-line or multi-line text with
 * CJK/Hangul/full-width (~1.05 * fontSizePx), wide symbols, and ASCII (~0.58 * fontSizePx) weighting.
 */
export function estimateVisualTextWidthPx(text, fontSizePx = 12) {
  const str = safePrimitiveString(text);
  if (!str) return 0;
  const rawFs = finiteNum(fontSizePx, 12);
  const fs = rawFs > 0 ? rawFs : 12;
  const lines = str.replace(/\r/g, '').split('\n');
  let maxW = 0;
  for (const line of lines) {
    let units = 0;
    for (const ch of line) {
      units += charWidthFactor(ch.codePointAt(0));
    }
    const w = Math.round(units * fs * 1000) / 1000;
    if (w > maxW) maxW = w;
  }
  return Math.ceil(maxW);
}

function wrapVisualTextLines(text, maxWidthPx, fontSizePx = 12, maxLines = 3) {
  const str = safePrimitiveString(text).replace(/\r/g, '').trim();
  if (!str) return [];
  const limit = Math.max(24, finiteNum(maxWidthPx, 188));
  const rawFs = finiteNum(fontSizePx, 12);
  const fs = rawFs > 0 ? rawFs : 12;
  const lineCap = Math.max(1, Math.trunc(finiteNum(maxLines, 3)));
  const out = [];

  for (const rawPara of str.split('\n')) {
    const para = rawPara.trim();
    if (!para) continue;
    if (estimateVisualTextWidthPx(para, fs) <= limit) {
      out.push(para);
      continue;
    }
    const chars = Array.from(para);
    let idx = 0;
    while (idx < chars.length) {
      let lineW = 0;
      let end = idx;
      let lastBreak = -1;
      while (end < chars.length) {
        const ch = chars[end];
        const cw = charWidthFactor(ch.codePointAt(0)) * fs;
        if (end > idx && lineW + cw > limit) break;
        lineW += cw;
        end += 1;
        if (ch === ' ' || ch === '·' || ch === '/' || ch === '-' || ch === ',' || ch === '|') {
          lastBreak = end;
        }
      }
      if (end < chars.length && lastBreak > idx && (lastBreak - idx) >= Math.ceil((end - idx) * 0.45)) {
        end = lastBreak;
      }
      const chunk = chars.slice(idx, end).join('').trim();
      if (chunk) out.push(chunk);
      idx = end;
      while (idx < chars.length && chars[idx] === ' ') idx += 1;
    }
  }

  if (out.length <= lineCap) return out;
  const head = out.slice(0, lineCap - 1);
  const rest = out.slice(lineCap - 1).join(' ').trim();
  if (estimateVisualTextWidthPx(rest, fs) <= limit) {
    head.push(rest);
    return head;
  }
  const ellipsisW = charWidthFactor(0x2026) * fs;
  const restChars = Array.from(rest);
  let w = 0;
  let cut = 0;
  for (let i = 0; i < restChars.length; i += 1) {
    const cw = charWidthFactor(restChars[i].codePointAt(0)) * fs;
    if (w + cw + ellipsisW > limit) break;
    w += cw;
    cut = i + 1;
  }
  head.push(`${restChars.slice(0, Math.max(1, cut)).join('').trimEnd()}…`);
  return head;
}

const MAX_SPATIAL_COORD = 1e6;
const MAX_EDGE_LABEL_SOLVER_EDGES = 256;

function normalizeSpatialRect(r) {
  if (!r || typeof r !== 'object') return null;
  const x = finiteNum(r.x, NaN);
  const y = finiteNum(r.y, NaN);
  const width = finiteNum(r.width !== undefined ? r.width : r.w, NaN);
  const height = finiteNum(r.height !== undefined ? r.height : r.h, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (width <= 0 || height <= 0) return null;
  if (Math.abs(x) > MAX_SPATIAL_COORD || Math.abs(y) > MAX_SPATIAL_COORD || width > MAX_SPATIAL_COORD || height > MAX_SPATIAL_COORD) return null;
  return { id: r.id ? String(r.id) : '', x, y, width, height };
}

function rectOverlapAreaPx2(a, b, margin = 0) {
  const m = Math.max(0, finiteNum(margin, 0));
  const ox = Math.min(a.x + a.width + m, b.x + b.width) - Math.max(a.x - m, b.x);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.height + m, b.y + b.height) - Math.max(a.y - m, b.y);
  if (oy <= 0) return 0;
  return ox * oy;
}

function segmentIntersectsRect(x1, y1, x2, y2, rect, pad = 6) {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.width + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.height + pad;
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
    return t0 <= t1 && t1 > 0.02 && t0 < 0.98;
  }
  return false;
}

function evaluateEdgeAtT(edge, t) {
  const { x1, y1, x2, y2, cx, cy } = edge;
  const hasCurve = Number.isFinite(cx) && Number.isFinite(cy);
  let px;
  let py;
  let tx;
  let ty;
  if (hasCurve) {
    const mt = 1 - t;
    px = mt * mt * x1 + 2 * mt * t * cx + t * t * x2;
    py = mt * mt * y1 + 2 * mt * t * cy + t * t * y2;
    tx = 2 * mt * (cx - x1) + 2 * t * (x2 - cx);
    ty = 2 * mt * (cy - y1) + 2 * t * (y2 - cy);
  } else {
    px = x1 + (x2 - x1) * t;
    py = y1 + (y2 - y1) * t;
    tx = x2 - x1;
    ty = y2 - y1;
  }
  const len = Math.hypot(tx, ty);
  const nx = len > 1e-3 ? -ty / len : 0;
  const ny = len > 1e-3 ? tx / len : -1;
  return { px, py, nx, ny };
}

function quadraticBezierBounds(x1, y1, cx, cy, x2, y2) {
  const axisBounds = (p0, p1, p2) => {
    let lo = Math.min(p0, p2);
    let hi = Math.max(p0, p2);
    if (Number.isFinite(p1)) {
      const denom = p0 - 2 * p1 + p2;
      if (Math.abs(denom) > 1e-6) {
        const t = (p0 - p1) / denom;
        if (t > 0 && t < 1) {
          const mt = 1 - t;
          const v = mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
    }
    return [lo, hi];
  };
  const [minX, maxX] = axisBounds(x1, cx, x2);
  const [minY, maxY] = axisBounds(y1, cy, y2);
  return { minX, minY, maxX, maxY };
}

function resolveEdgeGeometry(rawEdge, nodeById) {
  const safeCoord = (v) => {
    const n = finiteNum(v, NaN);
    return Number.isFinite(n) && Math.abs(n) <= MAX_SPATIAL_COORD ? n : NaN;
  };
  const x1 = safeCoord(rawEdge.x1);
  const y1 = safeCoord(rawEdge.y1);
  const x2 = safeCoord(rawEdge.x2);
  const y2 = safeCoord(rawEdge.y2);
  const cx = safeCoord(rawEdge.cx);
  const cy = safeCoord(rawEdge.cy);
  if (Number.isFinite(x1) && Number.isFinite(y1) && Number.isFinite(x2) && Number.isFinite(y2)) {
    return { x1, y1, x2, y2, cx, cy };
  }
  const a = rawEdge.from ? nodeById.get(String(rawEdge.from)) : null;
  const b = rawEdge.to ? nodeById.get(String(rawEdge.to)) : null;
  if (a && b) {
    const acx = a.x + a.width / 2;
    const acy = a.y + a.height / 2;
    const bcx = b.x + b.width / 2;
    const bcy = b.y + b.height / 2;
    const sameRow = Math.abs(acy - bcy) <= Math.max(a.height, b.height) * 0.45;
    if (sameRow) {
      const goRight = acx <= bcx;
      return {
        x1: goRight ? a.x + a.width : a.x,
        y1: acy,
        x2: goRight ? b.x : b.x + b.width,
        y2: bcy,
        cx: NaN,
        cy: NaN,
      };
    }
    const goDown = acy <= bcy;
    return {
      x1: acx,
      y1: goDown ? a.y + a.height : a.y,
      x2: bcx,
      y2: goDown ? b.y : b.y + b.height,
      cx: NaN,
      cy: NaN,
    };
  }
  const midX = Number.isFinite(safeCoord(rawEdge.midX)) ? safeCoord(rawEdge.midX) : 50;
  const midY = Number.isFinite(safeCoord(rawEdge.midY)) ? safeCoord(rawEdge.midY) : 0;
  return { x1: midX - 40, y1: midY, x2: midX + 40, y2: midY, cx: NaN, cy: NaN };
}

/**
 * Deterministic Edge-Label Collision Avoidance Solver.
 * Places every labeled edge pill with EXACT 0px^2 overlap against ALL node rects
 * (with edgeLabelClearancePx margin) and ALL previously placed sibling edge labels.
 */
export function placeEdgeLabelsWithoutOverlap(edges, nodeRects, options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const edgeList = Array.isArray(edges) ? edges.slice(0, MAX_EDGE_LABEL_SOLVER_EDGES) : [];
  const isMapLike = Boolean(
    nodeRects
    && typeof nodeRects.values === 'function'
    && Object.prototype.toString.call(nodeRects) === '[object Map]',
  );
  const rawRects = isMapLike
    ? Array.from(nodeRects.values())
    : (Array.isArray(nodeRects) ? nodeRects : []);
  const normNodes = rawRects.slice(0, 256).map(normalizeSpatialRect).filter(Boolean);
  const nodeById = new Map();
  for (const nr of normNodes) {
    if (nr.id) nodeById.set(nr.id, nr);
  }

  const fontSizePx = Math.min(
    72,
    Math.max(
      INNER_SPATIAL_TOKENS.minFontPx,
      finiteNum(safeOpts.fontSizePx, INNER_SPATIAL_TOKENS.minFontPx),
    ),
  );
  const padX = Math.min(64, Math.max(2, finiteNum(safeOpts.padX, INNER_SPATIAL_TOKENS.edgeLabelPadX)));
  const padY = Math.min(64, Math.max(2, finiteNum(safeOpts.padY, INNER_SPATIAL_TOKENS.edgeLabelPadY)));
  const clearancePx = Math.min(128, Math.max(0, finiteNum(safeOpts.clearancePx, INNER_SPATIAL_TOKENS.edgeLabelClearancePx)));
  const siblingClearancePx = Math.min(128, Math.max(4, finiteNum(safeOpts.siblingClearancePx, clearancePx)));

  const tCandidates = Array.isArray(safeOpts.tCandidates) && safeOpts.tCandidates.length
    ? safeOpts.tCandidates.slice(0, 16).filter(v => Number.isFinite(v) && v >= 0 && v <= 1)
    : [0.5, 0.38, 0.62, 0.28, 0.72];
  const normalOffsets = Array.isArray(safeOpts.normalOffsets) && safeOpts.normalOffsets.length
    ? safeOpts.normalOffsets.slice(0, 16).filter(v => Number.isFinite(v) && Math.abs(v) <= 500)
    : [0, -18, 18, -34, 34, -52, 52];

  let nodesMinX = Infinity;
  let nodesMinY = Infinity;
  let nodesMaxX = -Infinity;
  let nodesMaxY = -Infinity;
  for (const nr of normNodes) {
    if (nr.x < nodesMinX) nodesMinX = nr.x;
    if (nr.y < nodesMinY) nodesMinY = nr.y;
    if (nr.x + nr.width > nodesMaxX) nodesMaxX = nr.x + nr.width;
    if (nr.y + nr.height > nodesMaxY) nodesMaxY = nr.y + nr.height;
  }

  const placed = [];

  // Pre-resolve edge geometries and detect interior edge-to-edge X-crossings so edge
  // labels never sit ambiguously on top of two intersecting diagonal arrows (Wave 42).
  const resolvedGeoms = edgeList.map((rawEdge) => (
    rawEdge && typeof rawEdge === 'object' ? resolveEdgeGeometry(rawEdge, nodeById) : null
  ));
  const crossingBoxes = [];
  const computeSegmentCrossing = (g1, g2) => {
    const x1 = g1.x1; const y1 = g1.y1; const x2 = g1.x2; const y2 = g1.y2;
    const x3 = g2.x1; const y3 = g2.y1; const x4 = g2.x2; const y4 = g2.y2;
    const dx1 = x2 - x1; const dy1 = y2 - y1;
    const dx2 = x4 - x3; const dy2 = y4 - y3;
    const denom = dx1 * dy2 - dy1 * dx2;
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-4) return null;
    const t = ((x3 - x1) * dy2 - (y3 - y1) * dx2) / denom;
    const u = ((x3 - x1) * dy1 - (y3 - y1) * dx1) / denom;
    if (t > 0.08 && t < 0.92 && u > 0.08 && u < 0.92) {
      return { x: x1 + t * dx1, y: y1 + t * dy1 };
    }
    return null;
  };
  if (edgeList.length <= 64) {
    for (let i = 0; i < edgeList.length; i += 1) {
      const g1 = resolvedGeoms[i];
      if (!g1) continue;
      for (let j = i + 1; j < edgeList.length; j += 1) {
        const g2 = resolvedGeoms[j];
        if (!g2) continue;
        const pt = computeSegmentCrossing(g1, g2);
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          crossingBoxes.push({ x: pt.x - 16, y: pt.y - 12, width: 32, height: 24 });
        }
      }
    }
  }

  const hasCollision = (candRect) => {
    for (const nr of normNodes) {
      if (rectOverlapAreaPx2(candRect, nr, clearancePx) > 0) return true;
    }
    for (const prev of placed) {
      if (rectOverlapAreaPx2(candRect, prev, siblingClearancePx) > 0) return true;
    }
    return false;
  };

  const hitsCrossing = (candRect) => {
    for (const cb of crossingBoxes) {
      if (rectOverlapAreaPx2(candRect, cb, 0) > 0) return true;
    }
    return false;
  };

  for (let idx = 0; idx < edgeList.length; idx += 1) {
    const rawEdge = edgeList[idx];
    if (!rawEdge || typeof rawEdge !== 'object') continue;
    const labelText = cleanStr(safePrimitiveString(rawEdge.label || ''), 36);
    if (!labelText) continue;

    const geom = resolvedGeoms[idx] || resolveEdgeGeometry(rawEdge, nodeById);
    const edgeId = cleanStr(safePrimitiveString(rawEdge.id || ''), 48)
      || `edge-${idx}-${cleanStr(safePrimitiveString(rawEdge.from || 'a'), 20)}-${cleanStr(safePrimitiveString(rawEdge.to || 'b'), 20)}`;

    const textW = estimateVisualTextWidthPx(labelText, fontSizePx);
    const pillW = Math.ceil(textW + padX * 2);
    const pillH = Math.ceil(fontSizePx + 5 + padY * 2);

    const attempts = [];
    const seenKey = new Set();
    const pushAttempt = (t, nOff, strategy) => {
      const key = `${t}:${nOff}`;
      if (seenKey.has(key)) return;
      seenKey.add(key);
      attempts.push({ t, nOff, strategy });
    };

    pushAttempt(0.5, 0, 'midpoint');
    for (const nOff of normalOffsets) {
      if (Math.abs(nOff) <= 20) pushAttempt(0.5, nOff, nOff === 0 ? 'midpoint' : 'offset');
    }
    for (const t of tCandidates) {
      for (const nOff of normalOffsets) {
        if (Math.abs(nOff) <= 20) pushAttempt(t, nOff, (t === 0.5 && nOff === 0) ? 'midpoint' : 'offset');
      }
    }
    for (const nOff of normalOffsets) {
      if (Math.abs(nOff) <= 20) continue;
      for (const t of tCandidates) {
        pushAttempt(t, nOff, 'offset');
      }
    }
    for (const nOff of [-72, 72, -96, 96]) {
      for (const t of tCandidates) {
        pushAttempt(t, nOff, 'offset');
      }
    }

    let chosen = null;
    let firstCrossingFallback = null;
    for (const att of attempts) {
      const { px, py, nx, ny } = evaluateEdgeAtT(geom, att.t);
      const candCx = px + nx * att.nOff;
      const candCy = py + ny * att.nOff;
      const candRect = {
        x: Math.round(candCx - pillW / 2),
        y: Math.round(candCy - pillH / 2),
        width: pillW,
        height: pillH,
      };
      if (!hasCollision(candRect)) {
        const candidateObj = {
          ...candRect,
          cx: candRect.x + pillW / 2,
          cy: candRect.y + pillH / 2,
          anchorX: Math.round(px),
          anchorY: Math.round(py),
          t: att.t,
          normalOffset: att.nOff,
          strategy: att.strategy,
          displaced: !(att.t === 0.5 && att.nOff === 0),
        };
        if (!hitsCrossing(candRect)) {
          chosen = candidateObj;
          break;
        }
        if (!firstCrossingFallback) firstCrossingFallback = candidateObj;
      }
    }
    if (!chosen && firstCrossingFallback) {
      chosen = firstCrossingFallback;
    }

    if (!chosen) {
      const mid = evaluateEdgeAtT(geom, 0.5);
      const bMinX = Number.isFinite(nodesMinX) ? nodesMinX : Math.min(geom.x1, geom.x2);
      const bMinY = Number.isFinite(nodesMinY) ? nodesMinY : Math.min(geom.y1, geom.y2);
      const bMaxX = Number.isFinite(nodesMaxX) ? nodesMaxX : Math.max(geom.x1, geom.x2);
      const bMaxY = Number.isFinite(nodesMaxY) ? nodesMaxY : Math.max(geom.y1, geom.y2);
      const gutterMargin = clearancePx + 12;
      const stepY = pillH + siblingClearancePx + 4;
      const stepX = pillW + siblingClearancePx + 8;

      const gutterCands = [];
      for (let k = 0; k <= 16; k += 1) {
        const dyList = k === 0 ? [0] : [k * stepY, -k * stepY];
        for (const dy of dyList) {
          gutterCands.push({ x: Math.round(bMaxX + gutterMargin), y: Math.round(mid.py - pillH / 2 + dy) });
          gutterCands.push({ x: Math.round(bMinX - gutterMargin - pillW), y: Math.round(mid.py - pillH / 2 + dy) });
        }
        const dxList = k === 0 ? [0] : [k * stepX, -k * stepX];
        for (const dx of dxList) {
          gutterCands.push({ x: Math.round(mid.px - pillW / 2 + dx), y: Math.round(bMaxY + gutterMargin) });
          gutterCands.push({ x: Math.round(mid.px - pillW / 2 + dx), y: Math.round(bMinY - gutterMargin - pillH) });
        }
      }

      for (const gc of gutterCands) {
        const candRect = { x: gc.x, y: gc.y, width: pillW, height: pillH };
        if (!hasCollision(candRect)) {
          chosen = {
            ...candRect,
            cx: candRect.x + pillW / 2,
            cy: candRect.y + pillH / 2,
            anchorX: Math.round(mid.px),
            anchorY: Math.round(mid.py),
            t: 0.5,
            normalOffset: 0,
            strategy: 'gutter',
            displaced: true,
          };
          break;
        }
      }

      if (!chosen) {
        let maxBottom = Number.isFinite(bMaxY) ? bMaxY : 0;
        for (const prev of placed) {
          if (prev.y + prev.height > maxBottom) maxBottom = prev.y + prev.height;
        }
        const fx = Math.round(mid.px - pillW / 2);
        const fy = Math.round(maxBottom + Math.max(clearancePx, siblingClearancePx) + 12);
        chosen = {
          x: fx,
          y: fy,
          width: pillW,
          height: pillH,
          cx: fx + pillW / 2,
          cy: fy + pillH / 2,
          anchorX: Math.round(mid.px),
          anchorY: Math.round(mid.py),
          t: 0.5,
          normalOffset: 0,
          strategy: 'gutter',
          displaced: true,
        };
      }
    }

    placed.push({
      id: edgeId,
      edgeIndex: idx,
      from: rawEdge.from ? String(rawEdge.from) : '',
      to: rawEdge.to ? String(rawEdge.to) : '',
      label: labelText,
      ...chosen,
      overlapPx2: 0,
    });
  }

  return placed;
}

function bezierIntersectsRect(x1, y1, cx, cy, x2, y2, rect, pad = 8) {
  const steps = 12;
  let prevX = x1;
  let prevY = y1;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const nx = mt * mt * x1 + 2 * mt * t * cx + t * t * x2;
    const ny = mt * mt * y1 + 2 * mt * t * cy + t * t * y2;
    if (segmentIntersectsRect(prevX, prevY, nx, ny, rect, pad)) return true;
    prevX = nx;
    prevY = ny;
  }
  return false;
}

function measureDiagramNodeBox(node) {
  const labelFontPx = 12;
  const subFontPx = INNER_SPATIAL_TOKENS.minFontPx;
  const labelLineH = 16;
  const subLineH = 14;
  const labelSubGap = 7;
  const padX = INNER_SPATIAL_TOKENS.nodePadX;
  const padY = INNER_SPATIAL_TOKENS.nodePadY;
  const maxInnerW = 196;

  const labelLines = wrapVisualTextLines(node.label, maxInnerW, labelFontPx, 3);
  const sublabelLines = node.sublabel ? wrapVisualTextLines(node.sublabel, maxInnerW, subFontPx, 2) : [];
  const labelTruncated = Boolean(
    node.label
    && !node.label.endsWith('…')
    && labelLines.length > 0
    && labelLines[labelLines.length - 1].endsWith('…'),
  );
  const sublabelTruncated = Boolean(
    node.sublabel
    && !node.sublabel.endsWith('…')
    && sublabelLines.length > 0
    && sublabelLines[sublabelLines.length - 1].endsWith('…'),
  );

  const maxLabelW = labelLines.reduce((m, line) => Math.max(m, estimateVisualTextWidthPx(line, labelFontPx)), 0);
  const maxSubW = sublabelLines.reduce((m, line) => Math.max(m, estimateVisualTextWidthPx(line, subFontPx)), 0);
  const contentW = Math.max(maxLabelW, maxSubW);
  const textH = labelLines.length * labelLineH
    + (sublabelLines.length ? labelSubGap + sublabelLines.length * subLineH : 0);

  return {
    id: node.id,
    label: node.label,
    sublabel: node.sublabel || '',
    tone: node.tone,
    cardId: node.cardId || '',
    labelFontPx,
    subFontPx,
    labelLineH,
    subLineH,
    labelSubGap,
    labelLines,
    sublabelLines,
    labelTruncated,
    sublabelTruncated,
    contentW,
    textH,
    width: Math.max(INNER_SPATIAL_TOKENS.nodeMinWidth, Math.ceil(contentW + padX * 2)),
    height: Math.max(58, Math.ceil(textH + padY * 2)),
  };
}

function assignFlowDiagramRows(nodes, edges, variant) {
  const count = nodes.length;
  if (count === 0) return [];
  if (variant === 'sequence') {
    const cols = Math.min(4, count);
    const rows = [];
    for (let i = 0; i < count; i += cols) rows.push(nodes.slice(i, i + cols));
    return rows;
  }

  // Cycle-safe topological ranking for layered/graph/flow layouts
  const nodeIndex = new Map(nodes.map((n, i) => [n.id, i]));
  const outAdj = new Map(nodes.map(n => [n.id, []]));
  const inAdj = new Map(nodes.map(n => [n.id, []]));
  const inDeg = new Map(nodes.map(n => [n.id, 0]));
  for (const e of edges) {
    if (!nodeIndex.has(e.from) || !nodeIndex.has(e.to) || e.from === e.to) continue;
    outAdj.get(e.from).push(e.to);
    inAdj.get(e.to).push(e.from);
    inDeg.set(e.to, inDeg.get(e.to) + 1);
  }

  const remaining = new Set(nodes.map(n => n.id));
  const rank = new Map();
  const order = [];
  while (remaining.size > 0) {
    let pick = null;
    let bestDeg = Infinity;
    let bestIdx = Infinity;
    for (const id of remaining) {
      const deg = inDeg.get(id);
      const idx = nodeIndex.get(id);
      if (deg < bestDeg || (deg === bestDeg && idx < bestIdx)) {
        bestDeg = deg;
        bestIdx = idx;
        pick = id;
      }
    }
    remaining.delete(pick);
    order.push(pick);
    let r = 0;
    for (const pred of inAdj.get(pick)) {
      if (rank.has(pred)) r = Math.max(r, rank.get(pred) + 1);
    }
    rank.set(pick, r);
    for (const nxt of outAdj.get(pick)) {
      if (remaining.has(nxt)) inDeg.set(nxt, Math.max(0, inDeg.get(nxt) - 1));
    }
  }

  const byRank = new Map();
  for (const id of order) {
    const r = rank.get(id) || 0;
    if (!byRank.has(r)) byRank.set(r, []);
    byRank.get(r).push(nodes[nodeIndex.get(id)]);
  }
  const rankKeys = Array.from(byRank.keys()).sort((a, b) => a - b);
  const rankRows = [];
  const prevPosById = new Map();
  for (const k of rankKeys) {
    const row = byRank.get(k).slice();
    if (rankRows.length > 0 && row.length > 1) {
      row.sort((a, b) => {
        const bary = (node) => {
          const preds = (inAdj.get(node.id) || []).filter(pid => prevPosById.has(pid));
          if (!preds.length) return Number.POSITIVE_INFINITY;
          return preds.reduce((sum, pid) => sum + prevPosById.get(pid), 0) / preds.length;
        };
        const ba = bary(a);
        const bb = bary(b);
        if (ba !== bb) return ba - bb;
        return nodeIndex.get(a.id) - nodeIndex.get(b.id);
      });
    }
    row.forEach((n, idx) => prevPosById.set(n.id, idx));
    rankRows.push(row);
  }
  const maxRankWidth = rankRows.reduce((m, r) => Math.max(m, r.length), 0);
  const branchingRankCount = rankRows.filter(r => r.length > 1).length;

  // Small linear chains (<=4 nodes, 1 per rank) render best as 1 crisp horizontal row in topological order (unless variant === 'layered')
  if (variant !== 'layered' && count <= 4 && maxRankWidth === 1) {
    return [rankRows.flat()];
  }
  // Use topological rank rows when layered, balanced 2..4 ranks, or genuinely multi-branching/wide 5+ rank graphs
  if (
    variant === 'layered'
    || (rankRows.length >= 2 && rankRows.length <= 4)
    || (rankRows.length >= 5 && (branchingRankCount >= 2 || maxRankWidth >= 3))
  ) {
    const folded = [];
    for (const row of rankRows) {
      for (let i = 0; i < row.length; i += 4) folded.push(row.slice(i, i + 4));
    }
    return folded;
  }
  // 5+ topological ranks linear / mostly-linear graphs (branchingRankCount <= 1 && maxRankWidth <= 2):
  // Fold topologically-ordered ranks into compact serpentine horizontal bands (L->R, then R->L, ...)
  // so causal rank order is preserved along the serpentine path with compact viewport-safe height.
  if (rankRows.length >= 5 && branchingRankCount <= 1 && maxRankWidth <= 2) {
    const ordered = rankRows.flat();
    const cols = Math.min(4, Math.max(2, Math.ceil(ordered.length / Math.ceil(ordered.length / 4))));
    const serpentineBands = [];
    for (let i = 0, bandIdx = 0; i < ordered.length; i += cols, bandIdx += 1) {
      const band = ordered.slice(i, i + cols);
      serpentineBands.push(bandIdx % 2 === 1 ? band.reverse() : band);
    }
    return serpentineBands;
  }

  // Fallback balanced multi-row grid (e.g. single rank with >4 disconnected nodes), preserving topological order
  const orderedAll = rankRows.flat();
  const cols = Math.min(4, Math.max(2, Math.ceil(orderedAll.length / Math.ceil(orderedAll.length / 4))));
  const gridRows = [];
  for (let i = 0; i < orderedAll.length; i += cols) gridRows.push(orderedAll.slice(i, i + cols));
  return gridRows;
}

function computeFlowDiagramLayout(widget) {
  const pad = 20;
  const edgeLabelFontPx = INNER_SPATIAL_TOKENS.minFontPx;
  const measured = widget.nodes.map(measureDiagramNodeBox);
  const rowGroups = assignFlowDiagramRows(measured, widget.edges, widget.variant);

  const rowOf = new Map();
  const colOf = new Map();
  rowGroups.forEach((group, rIdx) => {
    group.forEach((item, cIdx) => {
      rowOf.set(item.id, rIdx);
      colOf.set(item.id, cIdx);
    });
  });

  // Measure edge label pills to scale inter-node gaps adaptively when labels sit between nodes
  let maxSameRowPillW = 0;
  let maxCrossRowPillH = 0;
  const crossRowBandCounts = new Map();
  for (const edge of widget.edges) {
    if (!edge.label) continue;
    const pillW = Math.ceil(estimateVisualTextWidthPx(edge.label, edgeLabelFontPx) + INNER_SPATIAL_TOKENS.edgeLabelPadX * 2);
    const pillH = Math.ceil(edgeLabelFontPx + 5 + INNER_SPATIAL_TOKENS.edgeLabelPadY * 2);
    const rA = rowOf.get(edge.from);
    const rB = rowOf.get(edge.to);
    if (rA !== undefined && rA === rB) {
      if (pillW > maxSameRowPillW) maxSameRowPillW = pillW;
    } else if (rA !== undefined && rB !== undefined) {
      if (pillH > maxCrossRowPillH) maxCrossRowPillH = pillH;
      const bandKey = `${Math.min(rA, rB)}:${Math.max(rA, rB)}`;
      crossRowBandCounts.set(bandKey, (crossRowBandCounts.get(bandKey) || 0) + 1);
    }
  }
  const maxCrossBandEdges = Math.max(0, ...crossRowBandCounts.values());

  const gapX = Math.max(
    INNER_SPATIAL_TOKENS.nodeGapX,
    maxSameRowPillW > 0
      ? Math.min(220, maxSameRowPillW + INNER_SPATIAL_TOKENS.edgeLabelClearancePx * 2 + 18)
      : INNER_SPATIAL_TOKENS.nodeGapX,
  );
  const crossBandStep = rowGroups.length >= 4 ? 4 : 18;
  const crossBandMax = rowGroups.length >= 4 ? 100 : 168;
  const gapY = Math.max(
    INNER_SPATIAL_TOKENS.nodeGapY,
    maxCrossRowPillH > 0
      ? Math.min(crossBandMax, INNER_SPATIAL_TOKENS.nodeGapY + Math.max(0, maxCrossBandEdges - 1) * crossBandStep)
      : INNER_SPATIAL_TOKENS.nodeGapY,
  );

  // Center each row horizontally against the widest row for balanced visual composition
  const rowWidths = rowGroups.map(group => (
    group.reduce((sum, item) => sum + item.width, 0) + Math.max(0, group.length - 1) * gapX
  ));
  const rowHeights = rowGroups.map(group => group.reduce((m, item) => Math.max(m, item.height), 58));
  const maxRowW = Math.max(0, ...rowWidths);

  const nodeRects = [];
  const nodeRectById = new Map();
  let curY = pad;
  rowGroups.forEach((group, rIdx) => {
    const rowW = rowWidths[rIdx];
    const rowH = rowHeights[rIdx];
    let curX = pad + Math.round((maxRowW - rowW) / 2);
    for (const item of group) {
      const y = curY + Math.round((rowH - item.height) / 2);
      const rect = {
        ...item,
        row: rIdx,
        col: colOf.get(item.id),
        x: curX,
        y,
        cx: curX + item.width / 2,
        cy: y + item.height / 2,
      };
      nodeRects.push(rect);
      nodeRectById.set(rect.id, rect);
      curX += item.width + gapX;
    }
    curY += rowH + gapY;
  });

  // Group undirected endpoint pairs so parallel / bidirectional edges bow apart cleanly
  const pairGroups = new Map();
  widget.edges.forEach((edge, idx) => {
    const pairKey = edge.from < edge.to ? `${edge.from}|${edge.to}` : `${edge.to}|${edge.from}`;
    if (!pairGroups.has(pairKey)) pairGroups.set(pairKey, []);
    pairGroups.get(pairKey).push(idx);
  });

  // Track port usage on top/bottom of each node to fan multi-edge anchors slightly
  const portUsage = new Map();
  const reservePortSlot = (nodeId, side) => {
    const key = `${nodeId}:${side}`;
    const list = portUsage.get(key) || [];
    const slot = list.length;
    list.push(slot);
    portUsage.set(key, list);
    return { key, slot };
  };

  const preEdges = [];
  widget.edges.forEach((edge, idx) => {
    const a = nodeRectById.get(edge.from);
    const b = nodeRectById.get(edge.to);
    if (!a || !b) return;
    const sameRow = a.row === b.row;
    const sameColNonAdj = !sameRow && Math.abs(a.cx - b.cx) < 28 && Math.abs(a.row - b.row) > 1;
    const sameRowSkip = sameRow && Math.abs(a.col - b.col) > 1;
    let fromSide;
    let toSide;
    if (sameRowSkip) {
      const archBelow = a.row === rowGroups.length - 1 && a.row > 0;
      fromSide = archBelow ? 'bottom' : 'top';
      toSide = archBelow ? 'bottom' : 'top';
    } else if (sameRow) {
      fromSide = a.cx <= b.cx ? 'right' : 'left';
      toSide = a.cx <= b.cx ? 'left' : 'right';
    } else if (sameColNonAdj) {
      // Pick left vs right detour side dynamically based on whichever side has fewer intermediate blockers.
      const spanMinY = Math.min(a.y, b.y);
      const spanMaxY = Math.max(a.y + a.height, b.y + b.height);
      const refLeft = Math.min(a.cx, b.cx);
      const refRight = Math.max(a.cx, b.cx);
      let leftBlockers = 0;
      let rightBlockers = 0;
      for (const other of nodeRects) {
        if (other.id === a.id || other.id === b.id) continue;
        if (other.y + other.height <= spanMinY || other.y >= spanMaxY) continue;
        if (other.cx < refLeft - 10) leftBlockers += 1;
        else if (other.cx > refRight + 10) rightBlockers += 1;
      }
      const preferLeft = leftBlockers < rightBlockers
        || (leftBlockers === rightBlockers && ((a.cx + b.cx) / 2) < (pad + maxRowW / 2));
      const detourSide = preferLeft ? 'left' : 'right';
      fromSide = detourSide;
      toSide = detourSide;
    } else {
      fromSide = a.cy <= b.cy ? 'bottom' : 'top';
      toSide = a.cy <= b.cy ? 'top' : 'bottom';
    }
    const fromPort = reservePortSlot(a.id, fromSide);
    const toPort = reservePortSlot(b.id, toSide);
    preEdges.push({ edge, idx, a, b, sameRow, sameRowSkip, sameColNonAdj, fromSide, toSide, fromPort, toPort });
  });

  const portPoint = (node, side, portRef, isTarget) => {
    const total = (portUsage.get(portRef.key) || []).length;
    const rel = total > 1 ? (portRef.slot / (total - 1) - 0.5) : 0;
    const margin = isTarget ? 2 : 0;
    if (side === 'right') {
      return { x: node.x + node.width + margin, y: node.cy + rel * Math.min(24, node.height * 0.36) };
    }
    if (side === 'left') {
      return { x: node.x - margin, y: node.cy + rel * Math.min(24, node.height * 0.36) };
    }
    if (side === 'bottom') {
      return { x: node.cx + rel * Math.min(54, node.width * 0.44), y: node.y + node.height + margin };
    }
    return { x: node.cx + rel * Math.min(54, node.width * 0.44), y: node.y - margin };
  };

  const routedEdges = [];
  for (const item of preEdges) {
    const { edge, idx, a, b, sameRowSkip, sameColNonAdj, fromSide, toSide, fromPort, toPort } = item;
    const p1 = portPoint(a, fromSide, fromPort, false);
    const p2 = portPoint(b, toSide, toPort, true);
    const x1 = Math.round(p1.x);
    const y1 = Math.round(p1.y);
    const x2 = Math.round(p2.x);
    const y2 = Math.round(p2.y);

    const pairKey = edge.from < edge.to ? `${edge.from}|${edge.to}` : `${edge.to}|${edge.from}`;
    const siblings = pairGroups.get(pairKey) || [idx];
    const sibPos = siblings.indexOf(idx);

    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    let cx = mx;
    let cy = my;

    if (sameRowSkip) {
      const archDir = fromSide === 'bottom' ? 1 : -1;
      const archLift = 48 + Math.max(0, Math.abs(a.col - b.col) - 2) * 18 + sibPos * 20;
      cy = my + archDir * archLift;
    } else if (sameColNonAdj) {
      const sideReach = 54 + sibPos * 24;
      const spanMinY = Math.min(a.y, b.y);
      const spanMaxY = Math.max(a.y + a.height, b.y + b.height);
      const otherNodes = nodeRects.filter((o) => o.id !== a.id && o.id !== b.id);
      const goLeft = fromSide === 'left';
      if (goLeft) {
        let minEdge = Math.min(a.x, b.x);
        for (const o of otherNodes) {
          if (o.y + o.height > spanMinY && o.y < spanMaxY && o.cx <= Math.max(a.cx, b.cx) + 10) {
            if (o.x < minEdge) minEdge = o.x;
          }
        }
        cx = Math.round(minEdge - sideReach);
      } else {
        let maxEdge = Math.max(a.x + a.width, b.x + b.width);
        for (const o of otherNodes) {
          if (o.y + o.height > spanMinY && o.y < spanMaxY && o.cx >= Math.min(a.cx, b.cx) - 10) {
            if (o.x + o.width > maxEdge) maxEdge = o.x + o.width;
          }
        }
        cx = Math.round(maxEdge + sideReach);
      }
      for (let step = 0; step < 6; step += 1) {
        const hits = otherNodes.some((o) => bezierIntersectsRect(x1, y1, cx, cy, x2, y2, o, 8));
        if (!hits) break;
        cx += goLeft ? -36 : 36;
      }
    } else if (siblings.length > 1) {
      // Bow parallel / bidirectional edges cleanly apart along a canonical normal
      const canonicalDx = a.id < b.id ? (x2 - x1) : (x1 - x2);
      const canonicalDy = a.id < b.id ? (y2 - y1) : (y1 - y2);
      const len = Math.hypot(canonicalDx, canonicalDy) || 1;
      const nx = -canonicalDy / len;
      const ny = canonicalDx / len;
      const mag = (Math.floor(sibPos / 2) + 1) * 34;
      const sign = sibPos % 2 === 0 ? 1 : -1;
      cx = Math.round(mx + nx * mag * sign);
      cy = Math.round(my + ny * mag * sign);
    } else {
      // Avoid routing through ANY intermediate unrelated node boxes (multi-blocker aware).
      const otherNodes = nodeRects.filter((o) => o.id !== a.id && o.id !== b.id);
      const blockers = otherNodes.filter((o) => segmentIntersectsRect(x1, y1, x2, y2, o, 8));
      if (blockers.length > 0) {
        let blockMinX = Infinity;
        let blockMaxX = -Infinity;
        let blockMinY = Infinity;
        let blockMaxY = -Infinity;
        for (const bl of blockers) {
          if (bl.x < blockMinX) blockMinX = bl.x;
          if (bl.x + bl.width > blockMaxX) blockMaxX = bl.x + bl.width;
          if (bl.y < blockMinY) blockMinY = bl.y;
          if (bl.y + bl.height > blockMaxY) blockMaxY = bl.y + bl.height;
        }
        const countCurveHits = (candCx, candCy) => {
          let hits = 0;
          for (const o of otherNodes) {
            if (bezierIntersectsRect(x1, y1, candCx, candCy, x2, y2, o, 8)) hits += 1;
          }
          return hits;
        };
        const candList = [];
        const offsets = [36, 68, 104, 144, 192, 248];
        for (const off of offsets) {
          candList.push({ cx: Math.round(blockMinX - off), cy: Math.round(my) });
          candList.push({ cx: Math.round(blockMaxX + off), cy: Math.round(my) });
          candList.push({ cx: Math.round(mx), cy: Math.round(blockMinY - off) });
          candList.push({ cx: Math.round(mx), cy: Math.round(blockMaxY + off) });
        }
        let best = null;
        for (const cand of candList) {
          const hits = countCurveHits(cand.cx, cand.cy);
          const dist = Math.hypot(cand.cx - mx, cand.cy - my);
          if (!best || hits < best.hits || (hits === best.hits && dist < best.dist)) {
            best = { ...cand, hits, dist };
            if (hits === 0 && dist <= 160) break;
          }
        }
        if (best) {
          cx = best.cx;
          cy = best.cy;
        }
      }
    }

    const edgeId = `edge-${idx}-${edge.from}-${edge.to}`;
    routedEdges.push({
      id: edgeId,
      edgeIndex: idx,
      from: edge.from,
      to: edge.to,
      label: edge.label || '',
      x1,
      y1,
      x2,
      y2,
      cx,
      cy,
    });
  }

  // Deterministic collision-free edge label placement
  const edgeLabels = placeEdgeLabelsWithoutOverlap(routedEdges, nodeRects, {
    fontSizePx: edgeLabelFontPx,
    padX: INNER_SPATIAL_TOKENS.edgeLabelPadX,
    padY: INNER_SPATIAL_TOKENS.edgeLabelPadY,
    clearancePx: INNER_SPATIAL_TOKENS.edgeLabelClearancePx,
  });

  // Compute exact overall bounds & translate so every node, curve, arrow, and pill fits inside [pad, svgW-pad] x [pad, svgH-pad]
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const includeBox = (x, y, w, h) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  };
  for (const nr of nodeRects) includeBox(nr.x, nr.y, nr.width, nr.height);
  for (const ed of routedEdges) {
    const b = quadraticBezierBounds(ed.x1, ed.y1, ed.cx, ed.cy, ed.x2, ed.y2);
    includeBox(b.minX - 6, b.minY - 6, (b.maxX - b.minX) + 12, (b.maxY - b.minY) + 12);
  }
  for (const lbl of edgeLabels) includeBox(lbl.x, lbl.y, lbl.width, lbl.height);

  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 320; maxY = 160; }
  const shiftX = Math.round(pad - minX);
  const shiftY = Math.round(pad - minY);

  const nodeInputOrder = new Map(widget.nodes.map((n, idx) => [n.id, idx]));
  const shiftedNodes = nodeRects
    .map(nr => ({
      ...nr,
      x: nr.x + shiftX,
      y: nr.y + shiftY,
      cx: nr.cx + shiftX,
      cy: nr.cy + shiftY,
    }))
    .sort((a, b) => (nodeInputOrder.get(a.id) ?? 0) - (nodeInputOrder.get(b.id) ?? 0));
  const shiftedEdges = routedEdges.map(ed => ({
    ...ed,
    x1: ed.x1 + shiftX,
    y1: ed.y1 + shiftY,
    x2: ed.x2 + shiftX,
    y2: ed.y2 + shiftY,
    cx: ed.cx + shiftX,
    cy: ed.cy + shiftY,
  }));
  const shiftedLabels = edgeLabels.map(lbl => ({
    ...lbl,
    x: lbl.x + shiftX,
    y: lbl.y + shiftY,
    cx: lbl.cx + shiftX,
    cy: lbl.cy + shiftY,
    anchorX: lbl.anchorX + shiftX,
    anchorY: lbl.anchorY + shiftY,
  }));

  const width = Math.max(240, Math.ceil((maxX - minX) + pad * 2));
  const height = Math.max(104, Math.ceil((maxY - minY) + pad * 2));

  return {
    width,
    height,
    gapX,
    gapY,
    nodes: shiftedNodes,
    edges: shiftedEdges,
    edgeLabels: shiftedLabels,
  };
}

function computeMatrixColumnWidths(widget) {
  const padX2 = INNER_SPATIAL_TOKENS.tableCellPadX * 2;
  const colMin = INNER_SPATIAL_TOKENS.tableColMinPx;
  const headerFs = 12.5;
  const cellFs = 13;
  const dataColCount = widget.columns.length;
  const maxLabelColW = 260;
  const maxDataColW = dataColCount >= 4 ? 210 : 240;

  let labelColW = estimateVisualTextWidthPx('항목', headerFs) + padX2;
  for (const row of widget.rows) {
    const badgeExtra = row.recommended ? 48 : 0;
    const w = estimateVisualTextWidthPx(row.label, cellFs) + badgeExtra + padX2;
    if (w > labelColW) labelColW = w;
  }
  labelColW = Math.max(Math.max(colMin, 112), Math.min(maxLabelColW, Math.ceil(labelColW)));

  const columnWidths = [labelColW];
  for (let c = 0; c < dataColCount; c += 1) {
    const headerW = estimateVisualTextWidthPx(widget.columns[c], headerFs) + padX2;
    let colW = headerW;
    for (const row of widget.rows) {
      const cellText = row.cells[c]?.text || '';
      const w = estimateVisualTextWidthPx(cellText, cellFs) + padX2;
      if (w > colW) colW = w;
    }
    const clamped = Math.max(colMin, Math.min(maxDataColW, Math.ceil(colW)));
    columnWidths.push(Math.max(clamped, Math.min(maxDataColW, Math.ceil(headerW))));
  }

  // A 320px card has room for three 96px columns. Keep the full width for
  // long labels, badges, and identifiers that would be split mid-word.
  const available = colMin - padX2;
  const fitsTwoLines = text => {
    if (/[\r\n]/.test(text)) return false;
    const width = estimateVisualTextWidthPx(text, cellFs);
    if (width <= available) return true;
    if (width > 2 * available + estimateVisualTextWidthPx(' ', cellFs)) return false;
    const words = text.trim().split(/\s+/);
    return words.some((_, i) => i > 0 &&
      estimateVisualTextWidthPx(words.slice(0, i).join(' '), cellFs) <= available &&
      estimateVisualTextWidthPx(words.slice(i).join(' '), cellFs) <= available);
  };
  if (dataColCount <= 2 && widget.columns.every(col => estimateVisualTextWidthPx(col, headerFs) <= available) &&
      widget.rows.every(row => !row.recommended && estimateVisualTextWidthPx(row.label, cellFs) <= available &&
        row.cells.every(cell => fitsTwoLines(cell?.text || '')))) {
    columnWidths.fill(colMin);
  }
  const tableMinWidth = columnWidths.reduce((sum, w) => sum + w, 0);
  const headerNeedsWrap = [false];
  let maxHeaderLines = 1;
  for (let c = 0; c < dataColCount; c += 1) {
    const colW = columnWidths[c + 1];
    const headerAvail = Math.max(48, colW - padX2);
    const headerTextW = estimateVisualTextWidthPx(widget.columns[c], headerFs);
    const wraps = headerTextW > headerAvail;
    headerNeedsWrap.push(wraps);
    if (wraps) {
      const wrappedLines = wrapVisualTextLines(widget.columns[c], headerAvail, headerFs, 4);
      const estLines = Math.max(2, wrappedLines.length, Math.ceil((headerTextW * 1.08) / headerAvail));
      if (estLines > maxHeaderLines) maxHeaderLines = Math.min(4, estLines);
    }
  }
  const estimatedHeaderHeight = maxHeaderLines > 1 ? Math.max(40, 18 + maxHeaderLines * 19) : 40;

  const estimatedRowHeights = widget.rows.map(row => {
    let maxLines = 1;
    const labelAvail = Math.max(48, columnWidths[0] - padX2 - (row.recommended ? 44 : 0));
    const labelW = estimateVisualTextWidthPx(row.label, cellFs);
    maxLines = Math.max(maxLines, Math.ceil(labelW / labelAvail));
    for (let c = 0; c < dataColCount; c += 1) {
      const text = row.cells[c]?.text || '';
      const avail = Math.max(48, columnWidths[c + 1] - padX2);
      const w = estimateVisualTextWidthPx(text, cellFs);
      maxLines = Math.max(maxLines, Math.ceil(w / avail));
    }
    return 18 + Math.min(8, maxLines) * 19;
  });

  return { columnWidths, tableMinWidth, estimatedRowHeights, headerNeedsWrap, estimatedHeaderHeight };
}

function computeQuadrantPlotMetrics(widget) {
  const fontSizePx = INNER_SPATIAL_TOKENS.minFontPx;
  const points = Array.isArray(widget?.points) ? widget.points : [];
  const quadrants = Array.isArray(widget?.quadrants) && widget.quadrants.length === 4
    ? widget.quadrants
    : ['우선 실행', '전략 투자', '보류', '단기 개선'];

  const maxCornerW = quadrants.reduce(
    (m, q) => Math.max(m, Math.ceil(estimateVisualTextWidthPx(q, fontSizePx))),
    64,
  );
  const maxPointLabelW = points.reduce(
    (m, pt) => Math.max(m, Math.ceil(estimateVisualTextWidthPx(fitLabel(pt?.label || '', 16), fontSizePx) * 1.08 + 12)),
    40,
  );

  // Expand SVG viewBox adaptively for dense (>=5 points) or long-CJK quadrant specs
  // while keeping compact <=4-point quadrants identical to the crisp 360x220 baseline.
  const isDense = points.length >= 5 || maxPointLabelW > 118 || maxCornerW > 82;
  const padL = isDense ? 44 : 40;
  const padT = 18;
  const padR = 22;
  const padB = 30;
  const plotW = isDense
    ? Math.max(410, Math.min(486, Math.ceil(maxPointLabelW * 2.35 + 48)))
    : 298;
  const plotH = isDense
    ? Math.max(256, Math.min(312, 220 + Math.max(0, points.length - 4) * 20))
    : 172;
  const viewBoxW = padL + plotW + padR;
  const viewBoxH = padT + plotH + padB;

  // Reserve dedicated top/bottom corner-heading bands so point circles (r=6) NEVER collide
  // with any of the 4 corner quadrant labels, even at y=100 or y=0.
  const dotInsetX = 14;
  const dotInsetTop = 34;
  const dotInsetBottom = 34;

  const cornerPad = 14;
  const tlW = Math.ceil(estimateVisualTextWidthPx(quadrants[0], fontSizePx) * 1.06) + cornerPad;
  const trW = Math.ceil(estimateVisualTextWidthPx(quadrants[1], fontSizePx) * 1.06) + cornerPad;
  const blW = Math.ceil(estimateVisualTextWidthPx(quadrants[2], fontSizePx) * 1.06) + cornerPad;
  const brW = Math.ceil(estimateVisualTextWidthPx(quadrants[3], fontSizePx) * 1.06) + cornerPad;
  const cornerObstacles = [
    { x: padL + 4, y: padT + 1, width: tlW, height: 21 },
    { x: padL + plotW - 4 - trW, y: padT + 1, width: trW, height: 21 },
    { x: padL + 4, y: padT + plotH - 23, width: blW, height: 21 },
    { x: padL + plotW - 4 - brW, y: padT + plotH - 23, width: brW, height: 21 },
  ];

  return {
    isDense,
    padL,
    padT,
    padR,
    padB,
    plotW,
    plotH,
    viewBoxW,
    viewBoxH,
    dotInsetX,
    dotInsetTop,
    dotInsetBottom,
    cornerObstacles,
  };
}

function layoutQuadrantPointLabels(points, metrics) {
  const {
    padL,
    padT,
    plotW,
    plotH,
    dotInsetX = 14,
    dotInsetTop = 34,
    dotInsetBottom = 34,
    cornerObstacles: explicitCorners = null,
  } = metrics;
  const fontSizePx = INNER_SPATIAL_TOKENS.minFontPx;
  const labelH = 18;
  const dotRadius = 6;
  const dotClearance = 5;
  const placed = [];
  const results = [];

  const innerX0 = padL + dotInsetX;
  const innerW = Math.max(40, plotW - dotInsetX * 2);
  const innerY0 = padT + dotInsetTop;
  const innerH = Math.max(40, plotH - dotInsetTop - dotInsetBottom);

  // Pre-compute ALL point circles AND 4 measured corner quadrant label boxes so NO label
  // ever collides with its own dot, a neighbor's dot, or corner quadrant headings in real Gecko SVG layout.
  const dotObstacles = points.map((pt) => {
    const px = Math.round(innerX0 + (pt.x / 100) * innerW);
    const py = Math.round(innerY0 + ((100 - pt.y) / 100) * innerH);
    return {
      px,
      py,
      rect: {
        x: px - (dotRadius + dotClearance),
        y: py - (dotRadius + dotClearance),
        width: (dotRadius + dotClearance) * 2,
        height: (dotRadius + dotClearance) * 2,
      },
    };
  });
  const cornerObstacles = Array.isArray(explicitCorners) && explicitCorners.length === 4
    ? explicitCorners
    : [
        { x: padL + 2, y: padT + 2, width: 84, height: 21 },
        { x: padL + plotW - 86, y: padT + 2, width: 84, height: 21 },
        { x: padL + 2, y: padT + plotH - 23, width: 84, height: 21 },
        { x: padL + plotW - 86, y: padT + plotH - 23, width: 84, height: 21 },
      ];

  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const { px, py } = dotObstacles[i];
    const text = fitLabel(pt.label, 16);
    const labelW = Math.max(28, Math.ceil(estimateVisualTextWidthPx(text, fontSizePx) * 1.08) + 12);
    const clampX = (cx) => Math.max(padL + labelW / 2 + 5, Math.min(padL + plotW - labelW / 2 - 5, Math.round(cx)));
    const clampY = (y) => Math.max(padT + 36, Math.min(padT + plotH - 26, Math.round(y)));

    const preferBelow = py < padT + 64;
    const halfShift = Math.ceil(labelW / 2) + 15;
    const farShift = Math.ceil(labelW * 0.78) + 18;
    // Gecko 11px bold Hangul text bbox extends ~4px below baseline and ~12px above baseline:
    // above-dot dy <= -16 keeps text bottom strictly above (py - 6 - 5); below-dot dy >= +24 keeps text top strictly below (py + 6 + 5).
    const candidates = preferBelow
      ? [
          [0, 24], [0, -16], [halfShift, 4], [-halfShift, 4],
          [halfShift, 22], [-halfShift, 22], [halfShift, -16], [-halfShift, -16],
          [0, 40], [0, -32], [halfShift, 38], [-halfShift, 38],
          [halfShift, -32], [-halfShift, -32], [farShift, 4], [-farShift, 4],
          [0, 56], [0, -48], [farShift, 24], [-farShift, 24],
          [farShift, -18], [-farShift, -18], [0, 72], [0, -64],
        ]
      : [
          [0, -16], [0, 24], [halfShift, 4], [-halfShift, 4],
          [halfShift, -16], [-halfShift, -16], [halfShift, 22], [-halfShift, 22],
          [0, -32], [0, 40], [halfShift, -32], [-halfShift, -32],
          [halfShift, 38], [-halfShift, 38], [farShift, 4], [-farShift, 4],
          [0, -48], [0, 56], [farShift, -18], [-farShift, -18],
          [farShift, 24], [-farShift, 24], [0, -64], [0, 72],
        ];

    const labelRectAt = (lx, ly) => ({ x: lx - labelW / 2, y: ly - 14, width: labelW, height: labelH });
    const scoreRect = (rect) => {
      let pen = 0;
      for (const prev of placed) pen += rectOverlapAreaPx2(rect, prev, 4) * 14;
      for (const d of dotObstacles) pen += rectOverlapAreaPx2(rect, d.rect, 2) * 25;
      for (const c of cornerObstacles) pen += rectOverlapAreaPx2(rect, c, 2) * 30;
      return pen;
    };

    let chosen = null;
    let bestPen = Infinity;
    for (const [dx, dy] of candidates) {
      const lx = clampX(px + dx);
      const ly = clampY(py + dy);
      const rect = labelRectAt(lx, ly);
      const pen = scoreRect(rect);
      if (pen === 0) {
        chosen = { px, py, lx, ly, text, rect };
        bestPen = 0;
        break;
      }
      if (pen < bestPen) {
        bestPen = pen;
        chosen = { px, py, lx, ly, text, rect };
      }
    }
    if (!chosen) {
      const lx = clampX(px);
      const ly = clampY(preferBelow ? py + 24 : py - 16);
      chosen = { px, py, lx, ly, text, rect: labelRectAt(lx, ly) };
    }
    placed.push(chosen.rect);
    results.push({ pt, ...chosen });
  }
  return results;
}

function parseSvgViewBoxDims(viewBox) {
  if (typeof viewBox !== 'string') return { width: 360, height: 240 };
  const parts = viewBox.trim().split(/\s+/).map(Number);
  if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
    return {
      width: Math.min(10000, Math.max(1, parts[2])),
      height: Math.min(10000, Math.max(1, parts[3])),
    };
  }
  return { width: 360, height: 240 };
}

// The smallest sheet a drawing can still be read on, up to the usual 160 px: a low, wide one would have an empty band above and below it.
function artboardStageFloor(svg) {
  const { width, height } = parseSvgViewBoxDims(svg.viewBox);
  let smallest = 14;
  const read = nodes => { for (const node of nodes || []) { const size = Number.parseFloat(node.attrs?.['font-size']); if (node.tag === 'text' && size > 0) smallest = Math.min(smallest, size); read(node.children); } };
  read(svg.children);
  const scale = Math.min(1, 760 / width), least = Math.min(1, Math.max(0.72, 10.5 / (smallest * scale)));
  return { width: Math.ceil(Math.min(760, width) * least), height: Math.min(160, Math.max(64, Math.round(height * scale * least) + 22)) };
}

/**
 * Compute recommended card dimensions and inner layout metrics for any widget spec.
 * Used by Whole-Board-Aware placement and set onto rendered widget roots via data attributes.
 */
export function computeWidgetRecommendedSize(rawSpec) {
  const validated = validateVisualWidgetSpec(rawSpec);
  if (!validated.ok) {
    let rawType = '';
    try {
      rawType = safePrimitiveString(rawSpec?.widgetType || rawSpec?.type || '').trim().toLowerCase();
    } catch {
      rawType = '';
    }
    const fallbackType = VISUAL_WIDGET_TYPES.includes(rawType) ? rawType : 'compare';
    const base = VISUAL_WIDGET_DEFAULT_SIZES[fallbackType] || { width: 470, height: 220 };
    return {
      width: base.width,
      height: base.height,
      minWidth: Math.min(340, base.width),
      minHeight: Math.min(180, base.height),
    };
  }

  const widget = validated.widget;
  const CARD_CHROME_HEADER_PX = 42;
  const CARD_BODY_PAD_X = 32;
  const CARD_BODY_PAD_Y = 28;
  const subtitleH = widget.subtitle ? 26 : 0;
  const titleMinW = Math.min(540, estimateVisualTextWidthPx(widget.title, 13) + 124);
  const clamp = (val, lo, hi) => Math.max(lo, Math.min(hi, Math.round(val)));

  if (widget.widgetType === 'diagram') {
    if (FLOW_DIAGRAM_VARIANTS.has(widget.variant)) {
      const layout = computeFlowDiagramLayout(widget);
      const diagramBounds = {
        width: layout.width,
        height: layout.height,
        nodeCount: layout.nodes.length,
        edgeCount: layout.edges.length,
        edgeLabelCount: layout.edgeLabels.length,
        gapX: layout.gapX,
        gapY: layout.gapY,
      };
      const hasSubOrEdgeText = layout.nodes.some(n => n.sublabelLines?.length > 0) || layout.edgeLabels.length > 0;
      const minSvgFontPx = hasSubOrEdgeText ? INNER_SPATIAL_TOKENS.minFontPx : 12;
      const minReadableScale = Math.min(1, INNER_SPATIAL_TOKENS.minFontPx / minSvgFontPx);
      const width = clamp(Math.max(layout.width + CARD_BODY_PAD_X, titleMinW, 470), 420, 1180);
      const fitScale = Math.min(1, (width - CARD_BODY_PAD_X) / Math.max(1, layout.width));
      const effectiveScale = Math.max(fitScale, minReadableScale);
      const scrollsHorizontally = layout.width * effectiveScale > (width - CARD_BODY_PAD_X) + 1;
      const scaledSvgH = Math.ceil(layout.height * effectiveScale) + (scrollsHorizontally ? 14 : 0);
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + scaledSvgH + 14, 210, 820);
      const minWidth = Math.max(360, Math.min(width, Math.ceil(layout.width * 0.72 + CARD_BODY_PAD_X)));
      const minHeight = Math.max(195, Math.min(height, Math.ceil(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + layout.height * 0.72)));
      return { width, height, minWidth, minHeight, diagramBounds };
    }
    if (widget.variant === 'artboard') {
      const panelCount = widget.panels.length;
      const topDims = widget.svg ? parseSvgViewBoxDims(widget.svg.viewBox) : null;
      let panelW = 240;
      let panelH = 220;
      for (const panel of widget.panels) {
        const titleW = estimateVisualTextWidthPx(panel.title, 13) + 32;
        const ruleW = panel.rules.reduce((m, r) => (
          Math.max(m, estimateVisualTextWidthPx(r.key, 11) + estimateVisualTextWidthPx(r.value, 11) + 42)
        ), 0);
        const pDims = panel.svg ? parseSvgViewBoxDims(panel.svg.viewBox) : null;
        panelW = Math.max(panelW, Math.min(340, Math.max(titleW, ruleW, pDims ? Math.min(300, pDims.width) : 0)));
        const pSvgH = pDims ? Math.round((pDims.height / Math.max(1, pDims.width)) * Math.min(panelW - 24, 260)) : 0;
        const estH = 34 + (panel.eyebrow || panel.step ? 22 : 0) + (panel.title ? 24 : 0) + Math.max(panel.svg ? 110 : 0, pSvgH) + panel.rules.length * 26;
        if (estH > panelH) panelH = estH;
      }
      const cols = Math.max(1, panelCount);
      const panelsTotalW = panelCount > 0
        ? cols * panelW + (cols - 1) * INNER_SPATIAL_TOKENS.artboardPanelGapPx
        : 0;
      const innerW = Math.max(panelsTotalW, topDims ? topDims.width + 24 : 0, 420);
      const topSvgH = topDims
        ? Math.round((topDims.height / Math.max(1, topDims.width)) * Math.min(innerW - 16, 760))
        : 0;
      const sheet = topDims && !panelCount ? artboardStageFloor(widget.svg) : null;
      const low = !!sheet && sheet.height < 160; // the card is as high as the drawing needs
      const innerH = (widget.badge ? 30 : 0)
        + (topDims ? Math.max(low ? sheet.height : 160, Math.min(380, topSvgH)) + 16 : 0)
        + (panelCount > 0 ? panelH + 16 : 0)
        + (widget.footer ? 38 : 0);
      const width = clamp(Math.max(innerW + CARD_BODY_PAD_X, titleMinW, 540), 460, 1180);
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + innerH + 12, low ? 170 : 280, 820);
      const minWidth = Math.max(380, Math.min(width, panelCount > 1 ? Math.ceil(width * 0.75) : Math.max(420, sheet ? sheet.width + CARD_BODY_PAD_X + 24 : 0)));
      const least = low ? Math.max(150, CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + (widget.badge ? 30 : 0) + sheet.height + (widget.footer ? 38 : 0)) : 240;
      const minHeight = Math.max(Math.min(240, least), Math.min(height, Math.ceil(height * 0.78)));
      return {
        width,
        height,
        minWidth,
        minHeight,
        diagramBounds: {
          width: Math.ceil(innerW),
          height: Math.ceil(innerH),
          panelCount,
          hasTopSvg: Boolean(widget.svg),
        },
      };
    }
    if (widget.variant === 'timeline') {
      let maxItemW = 360;
      let totalH = 0;
      for (const item of widget.items) {
        const lineW = estimateVisualTextWidthPx(item.title, 13) + estimateVisualTextWidthPx(item.time, 11) + 72;
        const detailW = item.detail ? estimateVisualTextWidthPx(item.detail, 12) + 56 : 0;
        maxItemW = Math.max(maxItemW, Math.min(580, Math.max(lineW, detailW)));
        totalH += 36 + (item.time ? 16 : 0) + (item.detail ? 22 : 0) + (item.cardId ? 28 : 0);
      }
      const width = clamp(Math.max(maxItemW + CARD_BODY_PAD_X, titleMinW, 440), 380, 680);
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + totalH + 16, 200, 720);
      return { width, height, minWidth: 340, minHeight: 190 };
    }
    // layers
    let maxBandW = 380;
    let totalH = 0;
    for (const layer of widget.layers) {
      const titleW = estimateVisualTextWidthPx(layer.title, 13) + 40;
      const chipsW = layer.items.reduce((sum, ch) => sum + estimateVisualTextWidthPx(ch, 11) + 26, 0) + 24;
      maxBandW = Math.max(maxBandW, Math.min(680, Math.max(titleW, Math.min(640, chipsW))));
      const chipRows = Math.max(1, Math.ceil(chipsW / Math.max(260, maxBandW - 24)));
      totalH += 36 + (layer.items.length ? chipRows * 28 : 0) + 12;
    }
    const width = clamp(Math.max(maxBandW + CARD_BODY_PAD_X, titleMinW, 470), 400, 760);
    const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + totalH + 16, 210, 720);
    return { width, height, minWidth: 360, minHeight: 190 };
  }

  if (widget.widgetType === 'compare') {
    if (widget.variant === 'matrix') {
      const matrix = computeMatrixColumnWidths(widget);
      const totalRowsH = matrix.estimatedRowHeights.reduce((sum, h) => sum + h, 0);
      const width = clamp(Math.max(matrix.tableMinWidth + CARD_BODY_PAD_X + 12, titleMinW, 470), 420, 1140);
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + matrix.estimatedHeaderHeight + totalRowsH + 16, 210, 760);
      const minWidth = Math.max(340, Math.min(width, Math.ceil(Math.min(matrix.tableMinWidth, 480) + CARD_BODY_PAD_X)));
      const minHeight = Math.max(190, Math.min(height, 260));
      return { width, height, minWidth, minHeight, columnWidths: matrix.columnWidths };
    }
    if (widget.variant === 'quadrant') {
      const qm = computeQuadrantPlotMetrics(widget);
      const width = clamp(Math.max(470, titleMinW, qm.viewBoxW + CARD_BODY_PAD_X), 440, 620);
      const scale = Math.min(1, (width - CARD_BODY_PAD_X) / Math.max(1, qm.viewBoxW));
      const svgH = Math.ceil(qm.viewBoxH * scale);
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + Math.max(250, svgH + 14), 280, 460);
      return { width, height, minWidth: 380, minHeight: 260 };
    }
    // side-by-side (2-column or 3-column)
    const sideMetrics = (side) => {
      let maxW = estimateVisualTextWidthPx(side.heading, 13) + (side.badge ? estimateVisualTextWidthPx(side.badge, 11) + 28 : 0) + 28;
      if (side.summary) maxW = Math.max(maxW, Math.min(310, estimateVisualTextWidthPx(side.summary, 12) + 24));
      for (const pt of side.points) maxW = Math.max(maxW, Math.min(310, estimateVisualTextWidthPx(pt, 12) + 32));
      const h = 34 + (side.summary ? 36 : 0) + side.points.length * 24 + 16;
      return { w: Math.max(200, maxW), h };
    };
    const sideList = Array.isArray(widget.sides) && widget.sides.length >= 2
      ? widget.sides
      : [widget.left, ...(widget.center ? [widget.center] : []), widget.right];
    const measuredSides = sideList.map(sideMetrics);
    const totalSideW = measuredSides.reduce((sum, m) => sum + m.w, 0) + Math.max(0, measuredSides.length - 1) * 14;
    const maxSideH = measuredSides.reduce((m, s) => Math.max(m, s.h), 120);
    const maxCardW = measuredSides.length >= 3 ? 1080 : 780;
    const width = clamp(Math.max(totalSideW + 4 + CARD_BODY_PAD_X, titleMinW, measuredSides.length >= 3 ? 680 : 470), 440, maxCardW);
    const verdictH = widget.verdict ? 42 : 0;
    const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + maxSideH + verdictH + 14, 210, 620);
    return { width, height, minWidth: measuredSides.length >= 3 ? 540 : 400, minHeight: 195 };
  }

  if (widget.widgetType === 'chart') {
    if (widget.variant === 'metrics') {
      const cols = widget.items.length <= 2 ? widget.items.length : (widget.items.length === 4 ? 2 : 3);
      const rows = Math.ceil(widget.items.length / Math.max(1, cols));
      let tileW = 132;
      for (const item of widget.items) {
        const w = Math.max(
          estimateVisualTextWidthPx(item.label, 12) + 24,
          estimateVisualTextWidthPx(item.value, 18) + 24,
          item.delta ? estimateVisualTextWidthPx(item.delta, 11) + 24 : 0,
          item.caption ? estimateVisualTextWidthPx(item.caption, 11) + 24 : 0,
        );
        if (w > tileW) tileW = Math.min(220, w);
      }
      const width = clamp(Math.max(cols * tileW + (cols - 1) * 10 + CARD_BODY_PAD_X, titleMinW, 420), 360, 720);
      const actualTileOuterW = Math.max(110, Math.floor((width - CARD_BODY_PAD_X - (cols - 1) * 8) / Math.max(1, cols)));
      const tileInnerW = Math.max(72, actualTileOuterW - 22);
      const countWrappedLines = (text, fs, maxLines, inflate = 1.08) => {
        if (!text) return 0;
        const wrapped = wrapVisualTextLines(text, tileInnerW, fs, maxLines).length;
        const rawEst = Math.ceil((estimateVisualTextWidthPx(text, fs) * inflate) / tileInnerW);
        return Math.max(1, Math.min(maxLines, Math.max(wrapped, rawEst)));
      };
      let totalRowsH = 0;
      for (let r = 0; r < rows; r += 1) {
        let rowH = 88;
        for (let c = 0; c < cols; c += 1) {
          const item = widget.items[r * cols + c];
          if (!item) continue;
          const labelLines = countWrappedLines(item.label, 12, 4, 1.08);
          const valueLines = countWrappedLines(item.value, 18, 4, 1.12);
          const deltaLines = item.delta ? countWrappedLines(item.delta, 11, 3, 1.08) : 0;
          const captionLines = item.caption ? countWrappedLines(item.caption, 11, 3, 1.08) : 0;
          const estTileH = 22
            + labelLines * 17
            + 3 + valueLines * 26
            + (deltaLines ? 3 + deltaLines * 16 : 0)
            + (captionLines ? 3 + captionLines * 16 : 0)
            + 8;
          if (estTileH > rowH) rowH = estTileH;
        }
        totalRowsH += rowH;
      }
      const overflowH = widget.overflowCount > 0 ? 26 : 0;
      const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + totalRowsH + Math.max(0, rows - 1) * 8 + overflowH + 16, 200, 760);
      return { width, height, minWidth: 340, minHeight: 190 };
    }
    let maxRowW = 340;
    let totalH = 0;
    for (const item of widget.items) {
      const valText = barValueText(item, widget.unit);
      const headW = estimateVisualTextWidthPx(item.label, 12) + estimateVisualTextWidthPx(valText, 12) + 48;
      const capW = item.caption ? estimateVisualTextWidthPx(item.caption, 11) + 24 : 0;
      maxRowW = Math.max(maxRowW, Math.min(620, Math.max(headW, capW)));
      totalH += item.caption ? 60 : 44;
    }
    const width = clamp(Math.max(maxRowW + CARD_BODY_PAD_X, titleMinW, 420), 360, 680);
    const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + totalH + 18, 220, 680);
    return { width, height, minWidth: 340, minHeight: 200 };
  }

  // approval
  let maxLineW = Math.max(
    estimateVisualTextWidthPx(widget.headline, 14) + 32,
    estimateVisualTextWidthPx(`대상: ${widget.targetLabel}`, 12) + 32,
    widget.consequence ? Math.min(460, estimateVisualTextWidthPx(widget.consequence, 12) + 32) : 0,
  );
  for (const line of widget.previewLines) {
    maxLineW = Math.max(maxLineW, Math.min(480, estimateVisualTextWidthPx(line, 12) + 36));
  }
  const width = clamp(Math.max(maxLineW + CARD_BODY_PAD_X, titleMinW, 420), 380, 600);
  const previewH = widget.previewLines.length ? widget.previewLines.length * 22 + 20 : 0;
  const consequenceH = widget.consequence ? 40 : 0;
  const reasonH = widget.allowRejectReason ? 42 : 0;
  const sourceLinkH = widget.sourceCardId ? 30 : 0;
  const height = clamp(CARD_CHROME_HEADER_PX + CARD_BODY_PAD_Y + subtitleH + 148 + previewH + consequenceH + reasonH + sourceLinkH, 250, 600);
  return { width, height, minWidth: 360, minHeight: 230 };
}

/**
 * Static pre-DOM geometry auditor for inner widget spatial integrity.
 * Proves 0px^2 node-to-node, edge-label-to-node (with clearance), and edge-label-to-label
 * overlap, text containment inside node boxes, and minimum Korean table column widths.
 */
export function auditWidgetInnerSpecGeometry(rawSpec) {
  const validated = validateVisualWidgetSpec(rawSpec);
  const recommendedSize = computeWidgetRecommendedSize(rawSpec);
  if (!validated.ok) {
    return {
      ok: false,
      defects: [{ code: 'invalid-spec', severity: 'error', message: validated.error || '유효하지 않은 위젯 사양입니다.' }],
      nodeRects: [],
      edgeLabelRects: [],
      recommendedSize,
    };
  }

  const widget = validated.widget;
  const defects = [];
  let nodeRects = [];
  let edgeLabelRects = [];

  if (widget.widgetType === 'diagram' && FLOW_DIAGRAM_VARIANTS.has(widget.variant)) {
    const layout = computeFlowDiagramLayout(widget);
    nodeRects = layout.nodes.map(n => ({
      id: n.id,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      label: n.label,
      sublabel: n.sublabel,
      labelLines: n.labelLines,
      sublabelLines: n.sublabelLines,
    }));
    edgeLabelRects = layout.edgeLabels.map(l => ({
      id: l.id,
      from: l.from,
      to: l.to,
      label: l.label,
      x: l.x,
      y: l.y,
      width: l.width,
      height: l.height,
      cx: l.cx,
      cy: l.cy,
      strategy: l.strategy,
      overlapPx2: l.overlapPx2,
    }));

    for (let i = 0; i < nodeRects.length; i += 1) {
      const a = nodeRects[i];
      for (let j = i + 1; j < nodeRects.length; j += 1) {
        const b = nodeRects[j];
        const ov = rectOverlapAreaPx2(a, b, 0);
        if (ov > 0) {
          defects.push({
            code: 'node-node-overlap',
            severity: 'error',
            overlapPx2: ov,
            ids: [a.id, b.id],
            message: `노드 ${a.id}와 ${b.id}가 ${ov}px² 겹칩니다.`,
          });
        }
      }
      const availW = a.width - INNER_SPATIAL_TOKENS.nodePadX * 2 + 1;
      for (const line of a.labelLines) {
        if (estimateVisualTextWidthPx(line, 12) > availW) {
          defects.push({
            code: 'node-text-overflow',
            severity: 'error',
            ids: [a.id],
            message: `노드 ${a.id} 라벨 "${line}"이 박스 너비(${a.width}px)를 초과합니다.`,
          });
        }
      }
      for (const line of a.sublabelLines) {
        if (estimateVisualTextWidthPx(line, INNER_SPATIAL_TOKENS.minFontPx) > availW) {
          defects.push({
            code: 'node-text-overflow',
            severity: 'error',
            ids: [a.id],
            message: `노드 ${a.id} 보조 라벨 "${line}"이 박스 너비(${a.width}px)를 초과합니다.`,
          });
        }
      }
      const availH = a.height - INNER_SPATIAL_TOKENS.nodePadY * 2 + 1;
      const reqH = a.labelLines.length * 16 + (a.sublabelLines.length ? 5 + a.sublabelLines.length * 14 : 0);
      if (reqH > availH) {
        defects.push({
          code: 'node-text-overflow',
          severity: 'error',
          ids: [a.id],
          message: `노드 ${a.id} 텍스트 높이(${reqH}px)가 박스 높이(${a.height}px)를 초과합니다.`,
        });
      }
      if (a.x < 0 || a.y < 0 || a.x + a.width > layout.width || a.y + a.height > layout.height) {
        defects.push({
          code: 'element-out-of-bounds',
          severity: 'error',
          ids: [a.id],
          message: `노드 ${a.id}가 SVG viewBox(${layout.width}x${layout.height}) 밖으로 벗어납니다.`,
        });
      }
    }

    for (let i = 0; i < edgeLabelRects.length; i += 1) {
      const lbl = edgeLabelRects[i];
      for (const nr of nodeRects) {
        const rawOv = rectOverlapAreaPx2(lbl, nr, 0);
        if (rawOv > 0) {
          defects.push({
            code: 'edge-label-node-overlap',
            severity: 'error',
            overlapPx2: rawOv,
            ids: [lbl.id, nr.id],
            message: `엣지 라벨 ${lbl.id}("${lbl.label}")가 노드 ${nr.id}와 ${rawOv}px² 겹칩니다.`,
          });
        } else {
          const clearanceOv = rectOverlapAreaPx2(lbl, nr, INNER_SPATIAL_TOKENS.edgeLabelClearancePx);
          if (clearanceOv > 0) {
            defects.push({
              code: 'edge-label-node-clearance',
              severity: 'error',
              overlapPx2: clearanceOv,
              ids: [lbl.id, nr.id],
              message: `엣지 라벨 ${lbl.id}("${lbl.label}")가 노드 ${nr.id}와의 최소 여백(${INNER_SPATIAL_TOKENS.edgeLabelClearancePx}px)을 침범합니다.`,
            });
          }
        }
      }
      for (let j = i + 1; j < edgeLabelRects.length; j += 1) {
        const other = edgeLabelRects[j];
        const ov = rectOverlapAreaPx2(lbl, other, 0);
        if (ov > 0) {
          defects.push({
            code: 'edge-label-label-overlap',
            severity: 'error',
            overlapPx2: ov,
            ids: [lbl.id, other.id],
            message: `엣지 라벨 ${lbl.id}와 ${other.id}가 ${ov}px² 겹칩니다.`,
          });
        }
      }
      if (lbl.x < 0 || lbl.y < 0 || lbl.x + lbl.width > layout.width || lbl.y + lbl.height > layout.height) {
        defects.push({
          code: 'element-out-of-bounds',
          severity: 'error',
          ids: [lbl.id],
          message: `엣지 라벨 ${lbl.id}가 SVG viewBox(${layout.width}x${layout.height}) 밖으로 벗어납니다.`,
        });
      }
    }
  } else if (widget.widgetType === 'compare' && widget.variant === 'matrix') {
    const cols = recommendedSize.columnWidths || [];
    cols.forEach((colW, idx) => {
      if (colW < INNER_SPATIAL_TOKENS.tableColMinPx) {
        defects.push({
          code: 'table-col-below-min',
          severity: 'error',
          ids: [`col-${idx}`],
          message: `테이블 열 ${idx} 너비(${colW}px)가 최소 기준(${INNER_SPATIAL_TOKENS.tableColMinPx}px)보다 좁습니다.`,
        });
      }
    });
  } else if (widget.widgetType === 'compare' && widget.variant === 'quadrant') {
    const qm = computeQuadrantPlotMetrics(widget);
    const placedPts = layoutQuadrantPointLabels(widget.points, qm);
    nodeRects = placedPts.map(({ pt, rect }) => ({ id: pt.id, ...rect, label: pt.label }));
    for (let i = 0; i < nodeRects.length; i += 1) {
      for (let j = i + 1; j < nodeRects.length; j += 1) {
        const ov = rectOverlapAreaPx2(nodeRects[i], nodeRects[j], 0);
        if (ov > 0) {
          defects.push({
            code: 'quadrant-label-overlap',
            severity: 'warn',
            overlapPx2: ov,
            ids: [nodeRects[i].id, nodeRects[j].id],
            message: `사분면 라벨 ${nodeRects[i].id}와 ${nodeRects[j].id}가 ${ov}px² 겹칩니다.`,
          });
        }
      }
    }
  }

  return {
    ok: defects.filter(d => d.severity === 'error').length === 0,
    defects,
    nodeRects,
    edgeLabelRects,
    recommendedSize,
  };
}

/**
 * Anti-Text-Dump guard: reject prose paragraphs disguised as canvas widgets/notes.
 */
export function detectTextDumpViolation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const candidateTexts = [];
  if (typeof raw.body === 'string') candidateTexts.push(raw.body);
  if (typeof raw.summary === 'string') candidateTexts.push(raw.summary);
  if (typeof raw.verdict === 'string') candidateTexts.push(raw.verdict);
  for (const text of candidateTexts) {
    const trimmed = text.trim();
    if (trimmed.length > 420) {
      return '긴 문단 보고서는 캔버스 카드에 올리지 말고 채팅에 3줄 이내로 요약하세요 (Anti-Text-Dump).';
    }
    const lineCount = trimmed.split('\n').filter(l => l.trim()).length;
    if (lineCount > 8) {
      return '여러 줄 텍스트 덤프는 캔버스 위젯으로 생성할 수 없습니다. 실물 카드 배치 또는 비교·차트·도식 위젯을 사용하세요.';
    }
  }
  return null;
}

let widgetSeq = 0;

/**
 * Validate and normalize any of the 4 elite visual widget specifications.
 */
export function validateVisualWidgetSpec(raw, options = {}) {
  try {
    const rawNow = options && typeof options === 'object' ? options.now : undefined;
    const now = typeof rawNow === 'number' && Number.isFinite(rawNow) && rawNow >= 0 ? Math.trunc(rawNow) : Date.now();
    return validateVisualWidgetSpecInner(raw, now);
  } catch {
    return { ok: false, error: '위젯 사양 객체가 필요합니다.' };
  }
}

function validateVisualWidgetSpecInner(raw, now) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '위젯 사양 객체가 필요합니다.' };
  }
  const widgetType = safePrimitiveString(raw.widgetType || raw.type || '').trim().toLowerCase();
  if (!VISUAL_WIDGET_TYPES.includes(widgetType)) {
    const safeType = /^[a-z0-9_-]{1,24}$/.test(widgetType) ? widgetType : 'unknown';
    return {
      ok: false,
      error: `허용되지 않은 위젯 유형입니다: "${safeType}". 공용 위젯 4종(compare, chart, diagram, approval)만 생성할 수 있습니다.`,
    };
  }
  const dumpViolation = detectTextDumpViolation(raw);
  if (dumpViolation) {
    return { ok: false, reason: 'anti-text-dump', error: dumpViolation };
  }

  const id = cleanStr(raw.id || '', 64) || `widget-${widgetType}-${now.toString(36)}-${++widgetSeq}`;
  const title = cleanStr(raw.title || '', 80) || VISUAL_WIDGET_LABELS[widgetType];
  const subtitle = cleanStr(raw.subtitle || '', 120);

  if (widgetType === 'compare') {
    const variant = raw.variant === 'matrix' || raw.variant === 'table'
      ? 'matrix'
      : (raw.variant === 'quadrant' ? 'quadrant' : 'side-by-side');
    if (variant === 'matrix') {
      const rawColumns = Array.isArray(raw.columns) ? raw.columns.slice(0, 12) : [];
      const columnEntries = [];
      for (let colIdx = 0; colIdx < rawColumns.length && columnEntries.length < 6; colIdx += 1) {
        const colText = cleanStr(safePrimitiveString(rawColumns[colIdx]), 40);
        if (colText) columnEntries.push({ index: colIdx, text: colText });
      }
      const columns = columnEntries.map(entry => entry.text);
      const rows = Array.isArray(raw.rows) ? raw.rows.slice(0, 12).map(row => {
        const sourceCells = Array.isArray(row?.cells) ? row.cells : [];
        const rawCells = columnEntries.map(({ index }) => {
          if (index >= sourceCells.length) return { text: '-', tone: 'neutral' };
          const cell = sourceCells[index];
          const rawText = (cell && typeof cell === 'object') ? stringOrFiniteNumber(cell.text) : stringOrFiniteNumber(cell);
          return {
            text: cleanStr(rawText, 64),
            tone: cleanTone(cell && typeof cell === 'object' ? cell.tone : 'neutral'),
          };
        });
        return {
          label: cleanStr(stringOrFiniteNumber(row?.label), 48),
          recommended: Boolean(row?.recommended),
          cardId: cleanCardId(row?.cardId || ''),
          cells: rawCells,
        };
      }).filter(r => r.label) : [];
      if (columns.length < 1 || rows.length < 1) {
        return { ok: false, error: '비교 매트릭스 위젯은 최소 1개 열과 1개 행이 필요합니다.' };
      }
      return { ok: true, widget: { id, widgetType, variant, title, subtitle, columns, rows, updatedAt: now } };
    }
    if (variant === 'quadrant') {
      const points = Array.isArray(raw.points) ? raw.points.slice(0, 12).map((pt, idx) => ({
        id: cleanStr(pt?.id || `q-${idx + 1}`, 32),
        label: cleanStr(pt?.label || '', 32),
        x: Math.max(0, Math.min(100, finiteNum(pt?.x, 50))),
        y: Math.max(0, Math.min(100, finiteNum(pt?.y, 50))),
        tone: cleanTone(pt?.tone, 'primary'),
        cardId: cleanCardId(pt?.cardId || ''),
      })).filter(pt => pt.label) : [];
      if (points.length < 1) {
        return { ok: false, error: '2x2 사분면 위젯은 최소 1개 이상의 좌표 항목이 필요합니다.' };
      }
      return {
        ok: true,
        widget: {
          id,
          widgetType,
          variant,
          title,
          subtitle,
          xLabel: cleanStr(raw.xLabel || '영향도', 32),
          yLabel: cleanStr(raw.yLabel || '실행 용이성', 32),
          quadrants: Array.isArray(raw.quadrants) && raw.quadrants.length === 4
            ? raw.quadrants.map(q => cleanStr(safePrimitiveString(q), 24))
            : ['우선 실행', '전략 투자', '보류', '단기 개선'],
          points,
          updatedAt: now,
        },
      };
    }
    // side-by-side (2-column or 3-column)
    const normSide = (side, fallbackHeading) => ({
      heading: cleanStr(side?.heading || fallbackHeading, 48),
      badge: cleanStr(side?.badge || '', 24),
      tone: cleanTone(side?.tone, 'neutral'),
      summary: cleanStr(side?.summary || '', 120),
      points: Array.isArray(side?.points) ? side.points.slice(0, 12).map(p => cleanStr(safePrimitiveString(p), 96)).filter(Boolean).slice(0, 6) : [],
    });
    const rawSidesArray = Array.isArray(raw.sides) && raw.sides.length >= 2
      ? raw.sides.slice(0, 3)
      : (Array.isArray(raw.columns) && raw.columns.length >= 2 && typeof raw.columns[0] === 'object' && raw.columns[0] !== null
          ? raw.columns.slice(0, 3)
          : null);
    let left;
    let center = null;
    let right;
    let sides;
    if (rawSidesArray) {
      sides = rawSidesArray.map((s, idx) => normSide(s, `안 ${String.fromCharCode(65 + idx)}`));
      left = sides[0];
      if (sides.length >= 3) {
        center = sides[1];
        right = sides[2];
      } else {
        right = sides[1];
      }
    } else {
      const rawThird = raw.center || raw.middle || raw.third || null;
      left = normSide(raw.left, '안 A');
      if (rawThird && typeof rawThird === 'object') {
        center = normSide(rawThird, '안 B');
        right = normSide(raw.right, '안 C');
        sides = [left, center, right];
      } else {
        right = normSide(raw.right, '안 B');
        sides = [left, right];
      }
    }
    if (!sides.some(s => s.points.length > 0 || Boolean(s.summary))) {
      return { ok: false, error: '비교 위젯에는 양쪽 안의 요약 또는 항목이 필요합니다.' };
    }
    return {
      ok: true,
      widget: {
        id,
        widgetType,
        variant: 'side-by-side',
        title,
        subtitle,
        left,
        ...(center ? { center } : {}),
        right,
        sides,
        verdict: cleanStr(raw.verdict || '', 140),
        updatedAt: now,
      },
    };
  }

  if (widgetType === 'chart') {
    const rawVariant = safePrimitiveString(raw.variant || '').trim().toLowerCase();
    const variant = CHART_METRICS_VARIANTS.has(rawVariant) ? 'metrics' : 'bar';
    if (variant === 'metrics') {
      const validItems = Array.isArray(raw.items) ? raw.items.slice(0, 64).map(item => {
        const rawCaption = cleanStr(item?.caption || '', 72);
        // Preserve up to 72 chars when single-field fallback stores caption into delta (idempotent across reloads).
        const rawDelta = cleanStr(item?.delta || '', rawCaption ? 48 : 72);
        return {
          label: cleanStr(item?.label || '', 48),
          value: cleanStr(safePrimitiveString(item?.value ?? ''), 36),
          delta: rawDelta || rawCaption,
          caption: (rawDelta && rawCaption) ? rawCaption : '',
          tone: cleanTone(item?.tone, 'neutral'),
          cardId: cleanCardId(item?.cardId || ''),
        };
      }).filter(i => i.label && i.value) : [];
      const items = validItems.slice(0, 8);
      const rawExtraOverflow = Number.isInteger(raw.overflowCount) && raw.overflowCount > 0 ? Math.min(999, raw.overflowCount) : 0;
      const overflowCount = Math.max(Math.max(0, validItems.length - items.length), rawExtraOverflow);
      if (items.length < 1) {
        return { ok: false, error: '지표 위젯에는 최소 1개 이상의 수치 항목이 필요합니다.' };
      }
      return {
        ok: true,
        widget: {
          id,
          widgetType,
          variant,
          title,
          subtitle,
          items,
          ...(overflowCount > 0 ? { overflowCount } : {}),
          updatedAt: now,
        },
      };
    }
    const items = Array.isArray(raw.items) ? raw.items.slice(0, 8).map(item => {
      const value = barValue(item?.value);
      return {
        label: cleanStr(item?.label || '', 48),
        value,
        valueText: cleanStr(item?.valueText || (value === null && typeof item?.value === 'string' ? item.value : ''), 32),
        caption: cleanStr(item?.caption || '', 72),
        tone: cleanTone(item?.tone, 'primary'),
        cardId: cleanCardId(item?.cardId || ''),
      };
    }).filter(i => i.label) : [];
    if (items.length < 1) {
      return { ok: false, error: '차트 위젯에는 최소 1개 이상의 막대 항목이 필요합니다.' };
    }
    return {
      ok: true,
      widget: {
        id,
        widgetType,
        variant: 'bar',
        title,
        subtitle,
        unit: cleanStr(raw.unit || '', 16),
        max: raw.max !== undefined && raw.max !== null ? Math.max(1, finiteNum(raw.max, 0)) : null,
        items,
        updatedAt: now,
      },
    };
  }

  if (widgetType === 'diagram') {
    const rawVariant = safePrimitiveString(raw.variant || '').trim().toLowerCase();
    const variant = rawVariant === 'timeline' || rawVariant === 'layers' || rawVariant === 'artboard'
      ? rawVariant
      : (FLOW_DIAGRAM_VARIANTS.has(rawVariant) ? rawVariant : 'flow');
    if (variant === 'artboard') {
      // One budget per widget: the node cap (240) and depth cap (8) cover this widget only, never other open artboards.
      const budget = { count: 0, warnings: [], where: 'svg' };
      const warnInto = (w) => noteArtboardWarning(budget, w);
      const topSvg = scopeArtboardSvg(sanitizeArtboardSvg(raw.svg, budget), { warn: warnInto });
      const panels = Array.isArray(raw.panels) ? raw.panels.slice(0, 4).map((panel, panelIdx) => {
        if (!panel || typeof panel !== 'object') return null;
        const pTitle = cleanStr(panel.title || '', 44);
        budget.where = `panels[${panelIdx}].svg`;
        const pSvg = scopeArtboardSvg(sanitizeArtboardSvg(panel.svg, budget), { warn: warnInto });
        const rules = Array.isArray(panel.rules) ? panel.rules.slice(0, 4).map(r => ({
          key: cleanStr(r?.key || r?.label || '', 28),
          value: cleanStr(r?.value || r?.text || '', 36),
          tone: cleanTone(r?.tone, 'primary'),
        })).filter(r => r.key && r.value) : [];
        if (!pTitle && !pSvg && !rules.length) return null;
        return {
          step: cleanStr(panel.step || '', 8),
          eyebrow: cleanStr(panel.eyebrow || '', 28),
          title: pTitle,
          tone: cleanTone(panel.tone, 'neutral'),
          svg: pSvg,
          rules,
        };
      }).filter(Boolean) : [];
      if (!topSvg && !panels.length) {
        return { ok: false, error: '아트보드 도식 위젯에는 최소 1개의 패널 또는 벡터 도식(svg)이 필요합니다.' };
      }
      const artboardWarnings = finishArtboardWarnings(budget);
      return {
        ok: true,
        // Refused colors / references are reported here (only when something was refused); the widget itself stays clean.
        ...(artboardWarnings.length ? { warnings: artboardWarnings } : {}),
        widget: {
          id,
          widgetType,
          variant: 'artboard',
          title,
          subtitle,
          badge: cleanStr(raw.badge || '', 32),
          badgeTone: cleanTone(raw.badgeTone, 'primary'),
          svg: topSvg,
          panels,
          footer: cleanStr(raw.footer || '', 130),
          footerTone: cleanTone(raw.footerTone, 'primary'),
          updatedAt: now,
        },
      };
    }
    if (variant === 'timeline') {
      const items = Array.isArray(raw.items) ? raw.items.slice(0, 8).map((item, idx) => ({
        id: cleanStr(item?.id || `tl-${idx + 1}`, 32),
        time: cleanStr(item?.time || '', 28),
        title: cleanStr(item?.title || '', 64),
        detail: cleanStr(item?.detail || '', 110),
        status: ['done', 'active', 'pending', 'blocked'].includes(item?.status) ? item.status : 'done',
        cardId: cleanCardId(item?.cardId || ''),
      })).filter(i => i.title) : [];
      if (items.length < 1) return { ok: false, error: '타임라인 위젯에는 최소 1개 이상의 단계가 필요합니다.' };
      return { ok: true, widget: { id, widgetType, variant, title, subtitle, items, updatedAt: now } };
    }
    if (variant === 'layers') {
      const layers = Array.isArray(raw.layers) ? raw.layers.slice(0, 6).map((layer, idx) => ({
        id: cleanStr(layer?.id || `layer-${idx + 1}`, 32),
        title: cleanStr(layer?.title || '', 48),
        tone: cleanTone(layer?.tone, 'neutral'),
        items: Array.isArray(layer?.items) ? layer.items.slice(0, 12).map(s => cleanStr(safePrimitiveString(s), 36)).filter(Boolean).slice(0, 6) : [],
        cardId: cleanCardId(layer?.cardId || ''),
      })).filter(l => l.title) : [];
      if (layers.length < 1) return { ok: false, error: '계층 도식 위젯에는 최소 1개 이상의 계층이 필요합니다.' };
      return { ok: true, widget: { id, widgetType, variant, title, subtitle, layers, updatedAt: now } };
    }
    const seenNodeIds = new Set();
    const nodes = Array.isArray(raw.nodes) ? raw.nodes.slice(0, 16).map((node, idx) => {
      const baseId = cleanStr(node?.id || `n-${idx + 1}`, 32) || `n-${idx + 1}`;
      let uniqueId = baseId;
      let suffix = 2;
      while (seenNodeIds.has(uniqueId)) {
        uniqueId = `${safeSliceCodeUnits(baseId, 26)}-${suffix}`;
        suffix += 1;
      }
      seenNodeIds.add(uniqueId);
      return {
        id: uniqueId,
        label: cleanStr(node?.label || '', 40),
        sublabel: cleanStr(stringOrFiniteNumber(node?.sublabel), 48),
        tone: cleanTone(node?.tone, 'neutral'),
        cardId: cleanCardId(node?.cardId || ''),
      };
    }).filter(n => n.label) : [];
    const nodeIds = new Set(nodes.map(n => n.id));
    const edges = Array.isArray(raw.edges) ? raw.edges.slice(0, 32).map(edge => ({
      from: cleanStr(edge?.from || '', 32),
      to: cleanStr(edge?.to || '', 32),
      label: cleanStr(edge?.label || '', 32),
    })).filter(e => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to) : [];
    if (nodes.length < 2) return { ok: false, error: '흐름 도식 위젯에는 최소 2개 이상의 노드가 필요합니다.' };
    return { ok: true, widget: { id, widgetType, variant, title, subtitle, nodes, edges, updatedAt: now } };
  }

  // approval (Philosophy #6 1st-person receipt)
  const actionType = Object.prototype.hasOwnProperty.call(APPROVAL_ACTION_BADGES, raw.actionType)
    ? raw.actionType
    : 'external-post';
  const rawStatus = safePrimitiveString(raw.status || '').trim().toLowerCase();
  const isRejectedStatus = rawStatus === 'rejected';
  const status = isRejectedStatus
    ? 'cancelled'
    : (['pending', 'approved', 'cancelled'].includes(rawStatus) ? rawStatus : 'pending');
  const headline = cleanStr(raw.headline || raw.title || '', 100);
  const targetLabel = cleanStr(raw.targetLabel || '', 96);
  const previewLines = Array.isArray(raw.previewLines)
    ? raw.previewLines.slice(0, 12).map(l => cleanStr(safePrimitiveString(l), 140)).filter(Boolean).slice(0, 6)
    : [];
  if (!headline) {
    return { ok: false, error: '승인 위젯에는 실행할 작업 제목(headline)이 필요합니다.' };
  }
  const rejectMode = Boolean(raw.rejectMode || isRejectedStatus);
  const cancelLabel = cleanStr(raw.cancelLabel || (rejectMode ? '반려' : '취소'), 20);
  const allowRejectReason = Boolean(raw.allowRejectReason || rejectMode);
  const sourceCardId = cleanCardId(raw.sourceCardId || raw.cardId || '');
  const reason = cleanStr(raw.reason || '', 160) || cleanStr(raw.decisionReason || '', 160);
  return {
    ok: true,
    widget: {
      id,
      widgetType: 'approval',
      variant: 'receipt',
      title: cleanStr(raw.title || APPROVAL_ACTION_BADGES[actionType], 64),
      subtitle,
      requestId: cleanStr(raw.requestId || id, 64),
      actionType,
      status,
      headline,
      targetLabel: targetLabel || '지정 대상',
      previewLines,
      consequence: cleanStr(raw.consequence || '', 140),
      approveLabel: cleanStr(raw.approveLabel || '승인', 28),
      cancelLabel,
      ...(rejectMode ? { rejectMode: true } : {}),
      ...(allowRejectReason ? { allowRejectReason: true } : {}),
      ...(sourceCardId ? { sourceCardId } : {}),
      ...(reason ? { reason } : {}),
      decidedAt: Number.isFinite(raw.decidedAt) ? raw.decidedAt : null,
      updatedAt: now,
    },
  };
}

/**
 * What a card holds before anybody wrote in it: the places to write, and no figure, recommendation or request nobody made.
 */
export function buildStarterVisualWidget(type, { now = Date.now() } = {}) {
  const key = VISUAL_WIDGET_TYPES.includes(type) ? type : 'compare';
  const lines = [{ id: 'n-1', label: lineName(1) }, { id: 'n-2', label: lineName(2) }];
  const starters = {
    compare: { sides: [{ points: [lineName(1)] }, { points: [lineName(1)] }] },
    chart: { items: lines },
    diagram: { nodes: lines, edges: [{ from: 'n-1', to: 'n-2' }] },
    approval: { headline: VISUAL_WIDGET_LABELS.approval, approveLabel: VISUAL_WIDGET_LABELS.approval },
  };
  return validateVisualWidgetSpec({ widgetType: key, ...starters[key] }, { now }).widget;
}

function lineName(n) {
  return `항목 ${n}`;
}

const KO_NUMBER_SCALE = Object.freeze({ 천: 1e3, 만: 1e4, 억: 1e8, 조: 1e12 });

// "1,280만 원", "1억 2,000만", "84%": the size a bar is drawn at. Words without a figure have none.
function writtenFigure(text) {
  const lead = /^(약|₩|\$|\+)?\s*([-−]?)\s*(?=\.?\d)/.exec(text);
  if (!lead) return null;
  const part = /\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*([천만억조]?)/y;
  part.lastIndex = lead[0].length;
  let first = null;
  let total = 0;
  for (let m = part.exec(text); m; m = part.exec(text)) {
    const n = Number(m[1].replace(/,/g, ''));
    first ??= { n, end: m.index + m[0].indexOf(m[1]) + m[1].length };
    total += n * (KO_NUMBER_SCALE[m[2]] || 1);
    if (!m[2]) break;
  }
  const sign = lead[2] ? -1 : 1;
  return Number.isFinite(total) ? { value: total * sign, plain: first.n * sign, rest: (lead[1] || '') + text.slice(first.end) } : null;
}

// A bare figure, or one in the unit of the chart, is a number of the chart. Anything else keeps its own words next to a bar of the same scale.
function barFigure(text, unit) {
  const squeeze = raw => String(raw || '').replace(/\s+/g, '');
  const figure = writtenFigure(text);
  if (!figure) return { value: null, valueText: text };
  const rest = squeeze(figure.rest);
  if (!rest || rest === squeeze(unit)) return { value: figure.plain, valueText: '' };
  return { value: figure.value / (KO_NUMBER_SCALE[squeeze(unit)[0]] || 1), valueText: text };
}

const sameWidget = (a, b) => JSON.stringify({ ...a, updatedAt: 0 }) === JSON.stringify({ ...b, updatedAt: 0 });

// The steps before and after a removed one stay joined.
function edgesAroundRemoved(edges, id) {
  const into = edges.filter(edge => edge.to === id);
  const out = edges.filter(edge => edge.from === id);
  const rest = edges.filter(edge => edge.to !== id && edge.from !== id);
  for (const a of into) for (const b of out) if (a.from !== b.to && !rest.some(edge => edge.from === a.from && edge.to === b.to)) rest.push({ from: a.from, to: b.to, label: '' });
  return rest;
}

/**
 * The widget with the text at `path` (one of the places renderVisualWidget lists) rewritten, or null when there is nothing to keep.
 * An emptied line goes; the last line a list can stand on stays.
 */
export function rewriteVisualWidgetText(widget, path, text) {
  const next = JSON.parse(JSON.stringify(widget || null));
  const key = path?.at?.(-1);
  const holder = path?.slice?.(0, -1).reduce((at, step) => at?.[step], next);
  if (!holder || typeof holder !== 'object') return null;
  const words = cleanStr(text, 140);
  if (!words && Array.isArray(holder) && holder.length < 2) return null;
  if (next.variant === 'bar' && key === 'value') Object.assign(holder, words ? barFigure(words, next.unit) : { value: null, valueText: '' });
  else holder[key] = words;
  if (!words && path[0] === 'nodes' && key === 'label') next.edges = edgesAroundRemoved(next.edges, holder.id);
  const checked = validateVisualWidgetSpec(next);
  return checked.ok && !sameWidget(checked.widget, widget) ? checked.widget : null;
}

/**
 * One more line under the last one: the widget with a named, still unwritten line and the place of its text. Null when `path` is not in the last
 * line of a list, or the list is full.
 */
export function addVisualWidgetLine(widget, path) {
  const next = JSON.parse(JSON.stringify(widget || null));
  const [list, index] = path || [];
  const lines = list === 'sides' && path[2] === 'points' ? next?.sides?.[index]?.points : (list === 'items' || list === 'nodes' ? next?.[list] : null);
  const at = list === 'sides' ? path[3] : index;
  if (!Array.isArray(lines) || at !== lines.length - 1) return null;
  let count = lines.length + 1;
  while (lines.some(line => (line.label ?? line) === lineName(count))) count += 1;
  const name = lineName(count);
  let added;
  if (list === 'sides') {
    lines.push(name);
    added = ['sides', index, 'points', at + 1];
  } else if (list === 'items' && next.variant === 'bar') {
    lines.push({ label: name });
    added = ['items', at + 1, 'label'];
  } else if (list === 'nodes') {
    let n = lines.length + 1;
    while (lines.some(node => node.id === `n-${n}`)) n += 1;
    next.edges.push({ from: lines.at(-1).id, to: `n-${n}`, label: '' });
    lines.push({ id: `n-${n}`, label: name });
    added = ['nodes', at + 1, 'label'];
  } else {
    return null;
  }
  const checked = validateVisualWidgetSpec(next);
  const kept = checked.ok ? added.reduce((place, step) => place?.[step], checked.widget) : null;
  return kept === name ? { widget: checked.widget, path: added } : null;
}

// ---- The shape and the structure of a widget, changed by a person (EGDESK_DESK_AUTHORING_PLUS) ----
// Pure functions: the widget handed in is never written to, and what comes back has passed validateVisualWidgetSpec.

const variantChoices = choices => Object.freeze(Object.entries(choices).map(([id, label]) => Object.freeze({ id, label })));

/** The shapes a person can choose for each kind. An approval is what was asked, so it has none. */
export const VISUAL_WIDGET_VARIANTS = Object.freeze({
  compare: variantChoices({ 'side-by-side': '나란히', matrix: '매트릭스', quadrant: '사분면' }),
  chart: variantChoices({ bar: '막대', metrics: 'KPI' }),
  diagram: variantChoices({ flow: '흐름도', timeline: '타임라인', layers: '계층' }),
  approval: variantChoices({}),
});

export function listVisualWidgetVariants(widgetType) {
  return Object.hasOwn(VISUAL_WIDGET_VARIANTS, widgetType) ? VISUAL_WIDGET_VARIANTS[widgetType] : VISUAL_WIDGET_VARIANTS.approval;
}

const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const TONE_TO_STATUS = Object.freeze({ good: 'done', primary: 'active', bad: 'blocked' });
const STATUS_TO_TONE = Object.freeze({ done: 'good', active: 'primary', blocked: 'bad', pending: 'neutral' });
const statusOfTone = tone => TONE_TO_STATUS[tone] || 'pending';
const sideName = n => `안 ${String.fromCharCode(64 + n)}`;
const shapeOf = widget => (FLOW_DIAGRAM_VARIANTS.has(widget.variant) ? 'flow' : widget.variant);

function openWidgetForAuthoring(raw) {
  try {
    if (safePrimitiveString(raw?.widgetType || raw?.type || '').trim().toLowerCase() === 'approval') {
      return { ok: false, reason: 'approval-locked', error: '승인 카드는 구조를 변경할 수 없습니다.' };
    }
    const checked = validateVisualWidgetSpec(JSON.parse(JSON.stringify(raw)), { now: raw.updatedAt });
    return checked.ok ? { ok: true, widget: checked.widget } : { ok: false, reason: 'invalid-widget', error: checked.error };
  } catch {
    return { ok: false, reason: 'invalid-widget', error: '위젯 사양 객체가 필요합니다.' };
  }
}

function closeWidgetAfterAuthoring(next, before, options) {
  const checked = validateVisualWidgetSpec(next, { now: options?.now });
  if (!checked.ok) return { ok: false, reason: 'validation-failed', error: checked.error };
  return sameWidget(checked.widget, before) ? { ok: true, widget: before, changed: false } : { ok: true, widget: checked.widget, changed: true };
}

// The places a conversion could not carry over whole. Undo brings them back; this only names them.
function createLossNotes() {
  const fields = new Set();
  const lose = (field, lost) => { if (lost) fields.add(field); };
  const fit = (text, max, field) => {
    const kept = cleanStr(text, max);
    lose(field, kept !== text);
    return kept;
  };
  return { lose, fit, list: () => [...fields].sort() };
}

// Two columns of dots, far enough apart that no name lies over another. Where a point belongs is for the person to say.
function quadrantSpot(index, count) {
  if (count <= 2) return index ? { x: 75, y: 25 } : { x: 25, y: 75 };
  const rows = Math.ceil(count / 2);
  return { x: index % 2 ? 75 : 25, y: Math.round(90 - (80 * Math.floor(index / 2)) / (rows - 1)) };
}

function chainOfSteps(steps, { fit }, labelField, noteField) {
  const all = steps.length > 1 ? steps : [...steps, { label: lineName(2) }];
  const nodes = all.map((step, idx) => ({
    id: `n-${idx + 1}`, label: fit(step.label, 40, labelField), sublabel: fit(step.note || '', 48, noteField), tone: step.tone, cardId: step.cardId,
  }));
  return { nodes, edges: nodes.slice(1).map((node, idx) => ({ from: nodes[idx].id, to: node.id })) };
}

// The order of the work: as written when every line points forward, otherwise by what comes before what.
function flowNodesInOrder({ nodes, edges }) {
  const at = new Map(nodes.map((node, idx) => [node.id, idx]));
  return edges.every(edge => at.get(edge.from) < at.get(edge.to)) ? nodes : assignFlowDiagramRows(nodes, edges, 'layered').flat();
}

function artboardSteps(widget, { lose }) {
  const named = widget.panels.filter(panel => panel.title);
  lose('svg', widget.svg);
  lose('badge', widget.badge);
  lose('footer', widget.footer);
  lose('panels[]', named.length < widget.panels.length);
  for (const key of ['step', 'svg']) lose(`panels[].${key}`, named.some(panel => panel[key]));
  lose('panels[].rules', named.some(panel => panel.rules.length));
  return named.length
    ? named.map(panel => ({ label: panel.title, note: panel.eyebrow, tone: panel.tone }))
    : [{ label: widget.title }, { label: lineName(2) }];
}

const VARIANT_CONVERSIONS = Object.freeze({
  'side-by-side': {
    matrix({ sides, verdict }, { lose, fit }) {
      lose('verdict', verdict);
      lose('sides[].badge', sides.some(side => side.badge));
      lose('sides[].tone', sides.some(side => side.tone !== 'neutral'));
      const row = (label, textOf, field) => ({ label, cells: sides.map(side => fit(textOf(side) || '-', 64, field)) });
      const depth = Math.max(...sides.map(side => side.points.length));
      return {
        columns: sides.map((side, idx) => fit(side.heading, 40, 'sides[].heading') || sideName(idx + 1)),
        rows: [
          ...(sides.some(side => side.summary) ? [row('요약', side => side.summary, 'sides[].summary')] : []),
          ...Array.from({ length: depth }, (_, at) => row(lineName(at + 1), side => side.points[at], 'sides[].points')),
        ],
      };
    },
    quadrant({ sides, verdict }, { lose, fit }) {
      lose('verdict', verdict);
      lose('sides[].badge', sides.some(side => side.badge));
      lose('sides[].summary', sides.some(side => side.summary));
      lose('sides[].points', sides.some(side => side.points.length));
      return { points: sides.map((side, idx) => ({ label: fit(side.heading, 32, 'sides[].heading') || sideName(idx + 1), tone: side.tone, ...quadrantSpot(idx, sides.length) })) };
    },
  },
  matrix: {
    'side-by-side'({ columns, rows }, { lose, fit }) {
      lose('columns[3..5]', columns.length > 3);
      lose('rows[6..11]', rows.length > 6);
      lose('rows[].cardId', rows.some(row => row.cardId));
      lose('rows[].recommended', rows.some(row => row.recommended));
      lose('rows[].cells[].tone', rows.some(row => row.cells.some(cell => cell.tone !== 'neutral')));
      const sides = columns.slice(0, 3).map((heading, col) => ({
        heading, points: rows.slice(0, 6).map(row => fit(`${row.label}: ${row.cells[col].text || '-'}`, 96, 'rows[].cells')),
      }));
      return { sides: sides.length > 1 ? sides : [...sides, { heading: sideName(2), points: [lineName(1)] }] };
    },
    quadrant({ rows }, { lose, fit }) {
      lose('columns', true);
      lose('rows[].cells', true);
      lose('rows[].recommended', rows.some(row => row.recommended));
      return { points: rows.map((row, idx) => ({ label: fit(row.label, 32, 'rows[].label'), cardId: row.cardId, ...quadrantSpot(idx, rows.length) })) };
    },
  },
  quadrant: {
    matrix({ xLabel, yLabel, quadrants, points }, { lose }) {
      lose('quadrants', true);
      lose('points[].tone', points.some(point => point.tone !== 'primary'));
      return {
        columns: [xLabel || '가로', yLabel || '세로', '영역'],
        rows: points.map(({ label, cardId, x, y }) => ({ label, cardId, cells: [String(x), String(y), quadrants[(y >= 50 ? 0 : 2) + (x >= 50 ? 1 : 0)] || '-'] })),
      };
    },
    'side-by-side'({ xLabel, yLabel, points }, { lose, fit }) {
      lose('quadrants', true);
      lose('yLabel', yLabel);
      lose('points[].cardId', points.some(point => point.cardId));
      lose('points[].tone', points.some(point => point.tone !== 'primary'));
      for (const axis of ['x', 'y']) lose(`points[].${axis}`, points.some(point => !Number.isInteger(point[axis])));
      const side = (heading, held) => {
        lose('points[]', held.length > 6);
        return { heading, points: held.length ? held.slice(0, 6).map(point => fit(`${point.label} (${Math.round(point.x)}, ${Math.round(point.y)})`, 96, 'points[].label')) : [lineName(1)] };
      };
      const high = points.filter(point => point.x >= 50), low = points.filter(point => point.x < 50);
      if (high.length && low.length) return { sides: [side(`${xLabel || '가로'} 높음`, high), side(`${xLabel || '가로'} 낮음`, low)] };
      const half = Math.ceil(points.length / 2);
      return { sides: [side('묶음 1', points.slice(0, half)), side('묶음 2', points.slice(half))] };
    },
  },
  bar: {
    metrics({ items, unit, max }, { lose, fit }) {
      lose('unit', unit);
      lose('max', max !== null);
      lose('items[].value', items.some(item => item.value !== null));
      return { items: items.map(item => ({ label: item.label, value: fit(barValueText(item, unit), 36, 'items[].value'), caption: item.caption, tone: item.tone, cardId: item.cardId })) };
    },
  },
  metrics: {
    bar({ items, overflowCount }, { lose, fit }) {
      lose('overflowCount', overflowCount);
      lose('items[].delta', items.some(item => item.delta && item.caption));
      return {
        items: items.map(item => {
          const figure = item.value === '-' ? { value: null, valueText: '' } : barFigure(item.value, '');
          return { label: item.label, value: figure.value, valueText: fit(figure.valueText, 32, 'items[].value'), caption: item.caption || item.delta, tone: item.tone, cardId: item.cardId };
        }),
      };
    },
  },
  flow: {
    timeline(widget, { lose }) {
      const nodes = flowNodesInOrder(widget);
      lose('edges', widget.edges.length);
      lose('nodes[8..15]', nodes.length > 8);
      lose('nodes[].tone', nodes.some(node => node.tone === 'warn'));
      return { items: nodes.slice(0, 8).map(node => ({ title: node.label, detail: node.sublabel, status: statusOfTone(node.tone), cardId: node.cardId })) };
    },
    layers({ nodes, edges }, { lose, fit }) {
      const ranks = assignFlowDiagramRows(nodes, edges, 'layered');
      lose('edges', edges.length);
      lose('nodes[]', ranks.length > 6);
      lose('nodes[].sublabel', nodes.some(node => node.sublabel));
      for (const key of ['tone', 'cardId']) lose(`nodes[].${key}`, ranks.some(rank => rank.some(node => node[key] !== rank[0][key])));
      return { layers: ranks.slice(0, 6).map(rank => ({ title: rank[0].label, items: rank.map(node => fit(node.label, 36, 'nodes[].label')), tone: rank[0].tone, cardId: rank[0].cardId })) };
    },
  },
  timeline: {
    flow({ items }, notes) {
      notes.lose('items[].detail', items.some(item => item.time && item.detail));
      return chainOfSteps(items.map(item => ({ label: item.title, note: item.time || item.detail, tone: STATUS_TO_TONE[item.status], cardId: item.cardId })), notes, 'items[].title', 'items[].detail');
    },
    layers({ items }, { lose, fit }) {
      lose('items[6..7]', items.length > 6);
      return {
        layers: items.slice(0, 6).map(item => ({
          title: fit(item.title, 48, 'items[].title'), items: [item.time, fit(item.detail, 36, 'items[].detail')].filter(Boolean), tone: STATUS_TO_TONE[item.status], cardId: item.cardId,
        })),
      };
    },
  },
  layers: {
    flow({ layers }, notes) {
      const second = layers.length === 1 ? layers[0].items[0] : ''; // a flow stands on two steps
      const steps = layers.map(layer => {
        const chips = second ? layer.items.slice(1) : layer.items;
        notes.lose('layers[].items[3..5]', chips.length > 3);
        return { label: layer.title, note: chips.slice(0, 3).join(' · '), tone: layer.tone, cardId: layer.cardId };
      });
      return chainOfSteps(second ? [...steps, { label: second }] : steps, notes, 'layers[].title', 'layers[].items');
    },
    timeline({ layers }, { lose, fit }) {
      lose('layers[].tone', layers.some(layer => layer.tone === 'warn'));
      return { items: layers.map(layer => ({ title: layer.title, detail: fit(layer.items.join(', '), 110, 'layers[].items'), status: statusOfTone(layer.tone), cardId: layer.cardId })) };
    },
  },
  artboard: {
    flow: (widget, notes) => chainOfSteps(artboardSteps(widget, notes), notes, 'panels[].title', 'panels[].eyebrow'),
    timeline(widget, notes) {
      const steps = artboardSteps(widget, notes);
      notes.lose('panels[].tone', steps.some(step => step.tone === 'warn'));
      return { items: steps.map(step => ({ title: notes.fit(step.label, 64, 'panels[].title'), detail: step.note, status: statusOfTone(step.tone) })) };
    },
    layers: (widget, notes) => ({
      layers: artboardSteps(widget, notes).map(step => ({ title: notes.fit(step.label, 48, 'panels[].title'), items: step.note ? [step.note] : [], tone: step.tone })),
    }),
  },
});

/**
 * The same widget in another shape of its kind: { ok, widget, changed, lossyFields }, or { ok: false, reason, error }.
 * `lossyFields` names what did not fit in the new shape, e.g. 'edges' or 'rows[].recommended'.
 */
export function convertVisualWidgetVariant(widget, targetVariant, options = {}) {
  const opened = openWidgetForAuthoring(widget);
  if (!opened.ok) return opened;
  const before = opened.widget;
  const asked = typeof targetVariant === 'string' ? targetVariant.trim().toLowerCase() : '';
  const target = asked === 'table' ? 'matrix' : (CHART_METRICS_VARIANTS.has(asked) ? 'metrics' : asked);
  if (!listVisualWidgetVariants(before.widgetType).some(variant => variant.id === target)) {
    return { ok: false, reason: 'unsupported-variant', error: '이 카드에서 고를 수 없는 모양입니다.' };
  }
  const notes = createLossNotes();
  const { id, widgetType, title, subtitle } = before;
  const next = shapeOf(before) === target
    ? { ...before, variant: target }
    : { id, widgetType, variant: target, title, subtitle, ...VARIANT_CONVERSIONS[shapeOf(before)][target](before, notes) };
  const closed = closeWidgetAfterAuthoring(next, before, options);
  return closed.ok ? { ...closed, lossyFields: notes.list() } : closed;
}

class StructureRefusal extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}
const refuse = (reason, message) => { throw new StructureRefusal(reason, message); };
const given = value => value !== undefined && value !== null;

// One line of words from a person: no control characters, half characters or line breaks.
const words = (raw, max) => cleanStr(stringOrFiniteNumber(raw).replace(LONE_SURROGATE_RE, '').replace(/\s+/g, ' '), max);
const nameWords = (raw, max) => words(raw, max) || refuse('invalid-op', '이름을 비워 둘 수 없습니다.');
const textGiven = raw => (typeof raw === 'string' ? raw : refuse('invalid-op', '이름은 글이어야 합니다.'));

function oneOf(raw, allowed, fallback) {
  if (!given(raw)) return fallback;
  return allowed.includes(raw) ? raw : refuse('invalid-op', '고를 수 없는 값입니다.');
}
const toneGiven = (raw, fallback) => oneOf(raw, [...VALID_TONES], fallback);
const statusGiven = (raw, fallback) => oneOf(raw, Object.keys(TIMELINE_STATUS_LABELS), fallback);

function percentGiven(raw, fallback) {
  if (raw === undefined) return fallback;
  const value = barValue(raw);
  return value === null ? refuse('invalid-op', '좌표는 0에서 100 사이의 숫자여야 합니다.') : Math.max(0, Math.min(100, value));
}

function barFigureGiven(raw, unit) {
  if (raw === null || typeof raw === 'string') {
    const text = words(raw, 32);
    return text ? barFigure(text, unit) : { value: null, valueText: '' };
  }
  return typeof raw === 'number' && Number.isFinite(raw) ? { value: raw, valueText: '' } : refuse('invalid-op', '값은 숫자나 글이어야 합니다.');
}

function placeIn(list, at, { adding = false, needed = false } = {}) {
  const last = adding ? list.length : list.length - 1;
  if (!given(at) && !needed) return last;
  return Number.isInteger(at) && at >= 0 && at <= last ? at : refuse('invalid-target', '바꿀 자리를 찾을 수 없습니다.');
}

// `id` names the entry; `index` tells two entries of the same id apart.
function placeOf(list, { id, index }, needed) {
  if (!given(id) || list[index]?.id === id) return placeIn(list, index, { needed });
  return placeIn(list, list.findIndex(entry => entry.id === id), { needed: true });
}

function insertInto(list, at, max, subject, entry) {
  if (list.length >= max) refuse('max-bound', `${subject} 최대 ${max}개까지 둘 수 있습니다.`);
  const place = placeIn(list, at, { adding: true });
  list.splice(place, 0, entry);
  return place;
}

function keepAtLeast(min, list, subject) {
  if (list.length <= min) refuse('min-bound', min ? `${subject} 최소 ${min}개가 필요합니다.` : '뺄 것이 없습니다.');
}

function fresh(taken, nameOf) {
  let n = taken.length + 1;
  while (taken.includes(nameOf(n))) n += 1;
  return nameOf(n);
}
const freshId = (list, prefix) => fresh(list.map(entry => entry.id), n => `${prefix}-${n}`);

// The spot farthest from the points that are there already.
function openQuadrantSpot(points) {
  let best = { x: 50, y: 50 }, bestGap = -1;
  for (const y of [50, 70, 30, 90, 10]) {
    for (const x of [50, 70, 30, 90, 10]) {
      const gap = Math.min(...points.map(point => Math.hypot(point.x - x, point.y - y)));
      if (gap > bestGap) { best = { x, y }; bestGap = gap; }
    }
  }
  return best;
}

function checkedEdge({ nodes, edges }, edge, self = -1) {
  for (const end of [edge.from, edge.to]) if (!nodes.some(node => node.id === end)) refuse('invalid-target', '이을 단계를 찾을 수 없습니다.');
  if (edge.from === edge.to) refuse('invalid-target', '한 단계를 자기 자신과 이을 수 없습니다.');
  if (edges.some((other, idx) => idx !== self && other.from === edge.from && other.to === edge.to && other.label === edge.label)) refuse('duplicate', '같은 연결이 이미 있습니다.');
  return edge;
}

// What a person can do to each shape. Each one writes to a copy and may name the place to write in next.
const STRUCTURE_EDITS = Object.freeze({
  'side-by-side': {
    'add-side'({ sides }, op) {
      const heading = words(op.heading, 48) || fresh(sides.map(side => side.heading), sideName);
      return { focusPath: ['sides', insertInto(sides, op.index, 3, '안은', { heading, points: [lineName(1)] }), 'heading'] };
    },
    'remove-side'({ sides }, op) {
      keepAtLeast(2, sides, '안은');
      sides.splice(placeIn(sides, op.index), 1);
    },
    'add-side-point'({ sides }, op) {
      const at = placeIn(sides, op.sideIndex, { needed: true }), { points } = sides[at];
      return { focusPath: ['sides', at, 'points', insertInto(points, op.pointIndex, 6, '항목은', words(op.text, 96) || fresh(points, lineName))] };
    },
    'remove-side-point'({ sides }, op) {
      const { points, summary } = sides[placeIn(sides, op.sideIndex, { needed: true })];
      keepAtLeast(summary ? 0 : 1, points, '항목은');
      points.splice(placeIn(points, op.pointIndex), 1);
    },
    'set-side-tone'({ sides }, op) {
      const side = sides[placeIn(sides, op.sideIndex, { needed: true })];
      side.tone = toneGiven(op.tone) || refuse('invalid-op', '고를 수 없는 값입니다.');
    },
  },
  matrix: {
    'add-column'({ columns, rows }, op) {
      const at = insertInto(columns, op.index, 6, '열은', words(op.label, 40) || fresh(columns, n => `열 ${n}`));
      for (const row of rows) row.cells.splice(at, 0, '-');
      return { focusPath: ['columns', at] };
    },
    'remove-column'({ columns, rows }, op) {
      keepAtLeast(1, columns, '열은');
      const at = placeIn(columns, op.index);
      columns.splice(at, 1);
      for (const row of rows) row.cells.splice(at, 1);
    },
    'add-row'({ columns, rows }, op) {
      const label = words(op.label, 48) || fresh(rows.map(row => row.label), lineName);
      return { focusPath: ['rows', insertInto(rows, op.index, 12, '행은', { label, cells: columns.map(() => '-') }), 'label'] };
    },
    'remove-row'({ rows }, op) {
      keepAtLeast(1, rows, '행은');
      rows.splice(placeIn(rows, op.index), 1);
    },
    'toggle-row-recommended'({ rows }, op) {
      const row = rows[placeIn(rows, op.rowIndex, { needed: true })];
      row.recommended = !row.recommended;
    },
    'set-cell-tone'({ rows }, op) {
      const { cells } = rows[placeIn(rows, op.rowIndex, { needed: true })];
      cells[placeIn(cells, op.colIndex, { needed: true })].tone = toneGiven(op.tone) || refuse('invalid-op', '고를 수 없는 값입니다.');
    },
  },
  quadrant: {
    'add-point'({ points }, op) {
      const spot = openQuadrantSpot(points);
      const point = {
        id: freshId(points, 'q'), label: words(op.label, 32) || fresh(points.map(each => each.label), lineName),
        x: percentGiven(op.x, spot.x), y: percentGiven(op.y, spot.y), tone: toneGiven(op.tone, 'primary'),
      };
      return { addedId: point.id, focusPath: ['points', insertInto(points, op.index, 12, '점은', point), 'label'] };
    },
    'remove-point'({ points }, op) {
      keepAtLeast(1, points, '점은');
      points.splice(placeOf(points, op), 1);
    },
    'update-point'({ points }, op) {
      const point = points[placeOf(points, op, true)];
      if (op.label !== undefined) point.label = nameWords(op.label, 32);
      Object.assign(point, { x: percentGiven(op.x, point.x), y: percentGiven(op.y, point.y), tone: toneGiven(op.tone, point.tone) });
    },
    'update-axes'(widget, op) {
      const { xLabel, yLabel, quadrants } = op;
      if ([xLabel, yLabel, quadrants].every(each => each === undefined)) refuse('invalid-op', '바꿀 축 이름이 없습니다.');
      if (xLabel !== undefined) widget.xLabel = nameWords(textGiven(xLabel), 32);
      if (yLabel !== undefined) widget.yLabel = nameWords(textGiven(yLabel), 32);
      if (quadrants === undefined) return;
      if (!Array.isArray(quadrants) || quadrants.length !== 4) refuse('invalid-op', '사분면 이름은 4개여야 합니다.');
      widget.quadrants = Array.from(quadrants, name => words(textGiven(name), 24)); // a corner may go without a name
    },
  },
  bar: {
    'add-item'({ items, unit }, op) {
      const item = {
        label: words(op.label, 48) || fresh(items.map(each => each.label), lineName), ...barFigureGiven(op.value ?? null, unit),
        caption: words(op.caption, 72), tone: toneGiven(op.tone, 'primary'),
      };
      if (given(op.valueText)) item.valueText = words(op.valueText, 32);
      return { focusPath: ['items', insertInto(items, op.index, 8, '항목은', item), 'label'] };
    },
    'remove-item'({ items }, op) {
      keepAtLeast(1, items, '항목은');
      items.splice(placeIn(items, op.index), 1);
    },
    'update-item'({ items, unit }, op) {
      const item = items[placeIn(items, op.index, { needed: true })];
      if (op.label !== undefined) item.label = nameWords(op.label, 48);
      if (op.value !== undefined) Object.assign(item, barFigureGiven(op.value, unit));
      if (given(op.valueText)) item.valueText = words(op.valueText, 32);
      if (op.caption !== undefined) item.caption = words(op.caption, 72);
      item.tone = toneGiven(op.tone, item.tone);
    },
    'set-unit'(widget, op) {
      if (typeof op.unit !== 'string') refuse('invalid-op', '단위는 글이어야 합니다.');
      widget.unit = words(op.unit, 16);
    },
  },
  metrics: {
    'add-item'({ items }, op) {
      const item = {
        label: words(op.label, 48) || fresh(items.map(each => each.label), lineName), value: words(op.value, 36) || '-',
        delta: words(op.delta, 48), caption: words(op.caption, 72), tone: toneGiven(op.tone, 'neutral'),
      };
      return { focusPath: ['items', insertInto(items, op.index, 8, '지표는', item), 'label'] };
    },
    'remove-item'({ items }, op) {
      keepAtLeast(1, items, '지표는');
      items.splice(placeIn(items, op.index), 1);
    },
    'update-item'({ items }, op) {
      const item = items[placeIn(items, op.index, { needed: true })];
      if (op.label !== undefined) item.label = nameWords(op.label, 48);
      if (op.value !== undefined) item.value = words(op.value, 36) || '-';
      if (op.delta !== undefined) item.delta = words(op.delta, 48);
      if (op.caption !== undefined) item.caption = words(op.caption, 72);
      item.tone = toneGiven(op.tone, item.tone);
    },
  },
  flow: {
    'add-node'({ nodes, edges }, op) {
      const after = given(op.afterNodeId) ? placeOf(nodes, { id: op.afterNodeId }, true) : null;
      const node = {
        id: freshId(nodes, 'n'), label: words(op.label, 40) || fresh(nodes.map(each => each.label), lineName),
        sublabel: words(op.sublabel, 48), tone: toneGiven(op.tone, 'neutral'),
      };
      const at = insertInto(nodes, after === null ? undefined : after + 1, 16, '단계는', node);
      if (after !== null) insertInto(edges, undefined, 32, '연결은', { from: op.afterNodeId, to: node.id, label: '' });
      return { addedId: node.id, focusPath: ['nodes', at, 'label'] };
    },
    'remove-node'(widget, op) {
      keepAtLeast(2, widget.nodes, '단계는');
      const [removed] = widget.nodes.splice(placeOf(widget.nodes, op, true), 1);
      widget.edges = edgesAroundRemoved(widget.edges, removed.id);
    },
    'update-node'({ nodes }, op) {
      const node = nodes[placeOf(nodes, op, true)];
      if (op.label !== undefined) node.label = nameWords(op.label, 40);
      if (op.sublabel !== undefined) node.sublabel = words(op.sublabel, 48);
      node.tone = toneGiven(op.tone, node.tone);
    },
    'add-edge'(widget, op) {
      const edge = checkedEdge(widget, { from: op.from, to: op.to, label: words(op.label, 32) });
      const at = insertInto(widget.edges, undefined, 32, '연결은', edge);
      return edge.label ? { focusPath: ['edges', at, 'label'] } : {};
    },
    'remove-edge'({ edges }, op) {
      const at = given(op.edgeIndex) || !given(op.from)
        ? op.edgeIndex
        : edges.findIndex(edge => edge.from === op.from && edge.to === op.to && (op.label === undefined || edge.label === words(op.label, 32)));
      edges.splice(placeIn(edges, at, { needed: true }), 1);
    },
    'update-edge'(widget, op) {
      const at = placeIn(widget.edges, op.edgeIndex, { needed: true }), edge = widget.edges[at];
      widget.edges[at] = checkedEdge(widget, { from: op.from ?? edge.from, to: op.to ?? edge.to, label: op.label === undefined ? edge.label : words(op.label, 32) }, at);
    },
  },
  timeline: {
    'add-item'({ items }, op) {
      const item = {
        id: freshId(items, 'tl'), time: words(op.time, 28), title: words(op.title, 64) || fresh(items.map(each => each.title), lineName),
        detail: words(op.detail, 110), status: statusGiven(op.status, 'pending'),
      };
      return { addedId: item.id, focusPath: ['items', insertInto(items, op.index, 8, '단계는', item), 'title'] };
    },
    'remove-item'({ items }, op) {
      keepAtLeast(1, items, '단계는');
      items.splice(placeIn(items, op.index), 1);
    },
    'update-item'({ items }, op) {
      const item = items[placeIn(items, op.index, { needed: true })];
      if (op.title !== undefined) item.title = nameWords(op.title, 64);
      if (op.time !== undefined) item.time = words(op.time, 28);
      if (op.detail !== undefined) item.detail = words(op.detail, 110);
      item.status = statusGiven(op.status, item.status);
    },
  },
  layers: {
    'add-layer'({ layers }, op) {
      const layer = { id: freshId(layers, 'layer'), title: words(op.title, 48) || fresh(layers.map(each => each.title), lineName), tone: toneGiven(op.tone, 'neutral'), items: [] };
      return { addedId: layer.id, focusPath: ['layers', insertInto(layers, op.layerIndex, 6, '계층은', layer), 'title'] };
    },
    'remove-layer'({ layers }, op) {
      keepAtLeast(1, layers, '계층은');
      layers.splice(placeIn(layers, op.layerIndex), 1);
    },
    'update-layer'({ layers }, op) {
      const layer = layers[placeIn(layers, op.layerIndex, { needed: true })];
      if (op.title !== undefined) layer.title = nameWords(op.title, 48);
      layer.tone = toneGiven(op.tone, layer.tone);
    },
    'add-layer-chip'({ layers }, op) {
      const at = placeIn(layers, op.layerIndex, { needed: true }), { items } = layers[at];
      return { focusPath: ['layers', at, 'items', insertInto(items, op.chipIndex, 6, '칸은', words(op.text, 36) || fresh(items, lineName))] };
    },
    'remove-layer-chip'({ layers }, op) {
      const { items } = layers[placeIn(layers, op.layerIndex, { needed: true })];
      keepAtLeast(0, items, '칸은');
      items.splice(placeIn(items, op.chipIndex), 1);
    },
  },
});

/**
 * One change to the structure of a widget, `op` = { kind, ... } (see STRUCTURE_EDITS): { ok, widget, changed, focusPath?, addedId? }, or
 * { ok: false, reason, error }. `focusPath` is the place of the new text, as renderVisualWidget lists it (a quadrant lists none).
 */
export function mutateVisualWidgetStructure(widget, op, options = {}) {
  const opened = openWidgetForAuthoring(widget);
  if (!opened.ok) return opened.reason === 'invalid-widget' ? { ...opened, reason: 'validation-failed' } : opened;
  const next = JSON.parse(JSON.stringify(opened.widget));
  try {
    const edits = STRUCTURE_EDITS[shapeOf(next)];
    const kind = op?.kind;
    if (typeof kind !== 'string' || !edits || !Object.hasOwn(edits, kind)) refuse('invalid-op', '이 모양에서는 할 수 없는 편집입니다.');
    const place = edits[kind](next, op);
    const closed = closeWidgetAfterAuthoring(next, opened.widget, options);
    return closed.ok ? { ...closed, ...place } : closed;
  } catch (error) {
    return error instanceof StructureRefusal
      ? { ok: false, reason: error.reason, error: error.message }
      : { ok: false, reason: 'invalid-op', error: '편집 요청을 읽을 수 없습니다.' };
  }
}

// The stamp above already says it was cancelled. This line only names what stayed as it was, when that is known.
function cancelledCopyForAction(actionType) {
  const key = String(actionType || '').trim().toLowerCase();
  if (key === 'send-email') return '메일은 전송되지 않았습니다.';
  if (key === 'delete') return '기존 내용은 그대로 유지됩니다.';
  if (key === 'shared-write') return '공유 문서는 변경되지 않았습니다.';
  if (key === 'erp-save') return 'ERP 기록은 그대로 유지됩니다.';
  return '';
}

function formatApprovalDecidedAt(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad2 = (n) => String(n).padStart(2, '0');
  return `${pad2(d.getMonth() + 1)}.${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fitLabel(text, maxChars = 16) {
  const s = String(text || '');
  return s.length <= maxChars ? s : `${safeSliceCodeUnits(s, maxChars - 1)}…`;
}

/**
 * Render a validated 1st-class visual widget into a clean DOM subtree.
 */
export function renderVisualWidget(doc, rawSpec, callbacks = {}) {
  const validated = validateVisualWidgetSpec(rawSpec);
  if (!validated.ok) return { ok: false, error: validated.error };
  const widget = validated.widget;
  const recommendedSize = computeWidgetRecommendedSize(widget);
  const { onDecision, onSpotlightCard } = callbacks || {};
  // Every text a person can rewrite where it stands, in reading order. A line that opens another card when pressed keeps that press; the words of an
  // approval are what was asked, so they stay as asked.
  const texts = [];
  const writable = (node, path, max, text = node.textContent, name = text) => {
    const mount = (input) => {
      const words = [...node.childNodes];
      node.replaceChildren(input);
      return () => node.replaceChildren(...words);
    };
    texts.push({ node, path, max, text, name, mount });
    return node;
  };

  const root = el(doc, 'div', {
    className: 'egd-widget-body',
    data: {
      widgetType: widget.widgetType,
      widgetVariant: widget.variant,
      widgetId: widget.id,
      testid: `desk-widget-${widget.widgetType}`,
      egdRecommendedWidth: recommendedSize.width,
      egdRecommendedHeight: recommendedSize.height,
    },
  });

  let subtitleEl = null;
  if (widget.subtitle) {
    subtitleEl = el(doc, 'p', { className: 'egd-widget-subtitle', text: widget.subtitle });
    root.appendChild(subtitleEl);
    if (widget.widgetType !== 'approval') writable(subtitleEl, ['subtitle'], 120);
  }

  if (widget.widgetType === 'compare') {
    if (widget.variant === 'matrix') {
      const matrixLayout = computeMatrixColumnWidths(widget);
      const wrap = el(doc, 'div', {
        className: 'egd-widget-matrix-wrap',
        data: { egdTableMinWidth: matrixLayout.tableMinWidth },
      });
      setArtboardStyleProp(wrap.style, 'overflow-x', 'auto');
      setArtboardStyleProp(wrap.style, 'max-width', '100%');
      const table = el(doc, 'table', { className: 'egd-widget-matrix' });
      setArtboardStyleProp(table.style, 'min-width', `${matrixLayout.tableMinWidth}px`);
      setArtboardStyleProp(table.style, 'table-layout', 'auto');

      const colgroup = el(doc, 'colgroup');
      matrixLayout.columnWidths.forEach((colW, colIdx) => {
        const colEl = el(doc, 'col', {
          data: { egdVaRole: 'table-col', egdVaId: `col-${colIdx}`, colMinWidth: colW },
        });
        setArtboardStyleProp(colEl.style, 'min-width', `${colW}px`);
        setArtboardStyleProp(colEl.style, 'width', `${colW}px`);
        colgroup.appendChild(colEl);
      });
      table.appendChild(colgroup);

      const thead = el(doc, 'thead');
      const hr = el(doc, 'tr');
      const labelTh = el(doc, 'th', {
        attrs: { scope: 'col' },
        data: { colMinWidth: matrixLayout.columnWidths[0] },
        text: '항목',
      });
      setArtboardStyleProp(labelTh.style, 'box-sizing', 'border-box');
      setArtboardStyleProp(labelTh.style, 'min-width', `${matrixLayout.columnWidths[0]}px`);
      setArtboardStyleProp(labelTh.style, 'width', `${matrixLayout.columnWidths[0]}px`);
      setArtboardStyleProp(labelTh.style, 'white-space', 'nowrap');
      hr.appendChild(labelTh);
      widget.columns.forEach((col, colIdx) => {
        const colW = matrixLayout.columnWidths[colIdx + 1] || INNER_SPATIAL_TOKENS.tableColMinPx;
        const wrapHeader = matrixLayout.headerNeedsWrap?.[colIdx + 1] === true;
        const th = el(doc, 'th', {
          attrs: { scope: 'col' },
          data: { colMinWidth: colW, ...(wrapHeader ? { wrapHeader: 'true' } : {}) },
          text: col,
        });
        setArtboardStyleProp(th.style, 'box-sizing', 'border-box');
        setArtboardStyleProp(th.style, 'min-width', `${colW}px`);
        setArtboardStyleProp(th.style, 'width', `${colW}px`);
        if (wrapHeader) {
          setArtboardStyleProp(th.style, 'max-width', `${colW}px`);
          setArtboardStyleProp(th.style, 'white-space', 'normal');
          setArtboardStyleProp(th.style, 'word-break', 'keep-all');
          setArtboardStyleProp(th.style, 'overflow-wrap', 'break-word');
          setArtboardStyleProp(th.style, 'line-height', '1.3');
        } else {
          setArtboardStyleProp(th.style, 'white-space', 'nowrap');
        }
        hr.appendChild(writable(th, ['columns', colIdx], 40));
      });
      thead.appendChild(hr);
      table.appendChild(thead);

      const tbody = el(doc, 'tbody');
      for (const [rowIdx, row] of widget.rows.entries()) {
        const clickable = Boolean(row.cardId && typeof onSpotlightCard === 'function');
        const trData = {
          ...(row.recommended ? { recommended: 'true' } : {}),
          ...(row.cardId ? { cardId: row.cardId } : {}),
          ...(clickable ? { clickable: 'true' } : {}),
        };
        const tr = el(doc, 'tr', {
          className: 'egd-widget-matrix-row',
          attrs: clickable ? { tabindex: '0', 'aria-label': `${row.label} 카드로 이동` } : null,
          data: Object.keys(trData).length ? trData : null,
        });
        if (clickable && tr.style) {
          setArtboardStyleProp(tr.style, 'cursor', 'pointer');
        }
        const rowLabelEl = el(doc, 'span', { text: row.label });
        if (!clickable) writable(rowLabelEl, ['rows', rowIdx, 'label'], 48);
        const rowLabelTh = el(doc, 'th', { attrs: { scope: 'row' }, className: 'egd-widget-matrix-label' }, [
          rowLabelEl,
          row.recommended ? el(doc, 'span', { className: 'egd-widget-badge', text: '추천' }) : null,
        ]);
        setArtboardStyleProp(rowLabelTh.style, 'box-sizing', 'border-box');
        setArtboardStyleProp(rowLabelTh.style, 'min-width', `${matrixLayout.columnWidths[0]}px`);
        setArtboardStyleProp(rowLabelTh.style, 'width', `${matrixLayout.columnWidths[0]}px`);
        tr.appendChild(rowLabelTh);
        for (let colIdx = 0; colIdx < widget.columns.length; colIdx += 1) {
          const cell = row.cells[colIdx] || { text: '-', tone: 'neutral' };
          const colW = matrixLayout.columnWidths[colIdx + 1] || INNER_SPATIAL_TOKENS.tableColMinPx;
          const td = el(doc, 'td', {
            className: 'egd-widget-matrix-cell',
            data: { tone: cell.tone || 'neutral' },
            text: cell.text || '-',
          });
          setArtboardStyleProp(td.style, 'box-sizing', 'border-box');
          setArtboardStyleProp(td.style, 'min-width', `${colW}px`);
          if (!clickable) writable(td, ['rows', rowIdx, 'cells', colIdx, 'text'], 64, cell.text || '', `${row.label} ${widget.columns[colIdx]}`);
          tr.appendChild(td);
        }
        if (clickable) {
          tr.addEventListener('click', () => onSpotlightCard(row.cardId));
          tr.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(row.cardId);
            }
          });
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      root.appendChild(wrap);
    } else if (widget.variant === 'quadrant') {
      const qm = computeQuadrantPlotMetrics(widget);
      const { padL, padT, plotW, plotH, viewBoxW, viewBoxH } = qm;
      const svg = svgEl(doc, 'svg', {
        class: 'egd-widget-quadrant-svg',
        viewBox: `0 0 ${viewBoxW} ${viewBoxH}`,
        role: 'img',
        'aria-label': `${widget.title} 2x2 사분면`,
      }, null, { width: '100%', height: 'auto', display: 'block', overflow: 'hidden' });
      svg.appendChild(svgEl(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 8, class: 'egd-widget-quad-bg' }, null, { fill: 'var(--egdv-well, var(--egd-surface))', stroke: 'var(--egdv-edge, var(--egd-outline))', strokeWidth: '1px' }));
      svg.appendChild(svgEl(doc, 'line', { x1: padL + plotW / 2, y1: padT, x2: padL + plotW / 2, y2: padT + plotH, class: 'egd-widget-quad-axis' }, null, { stroke: 'var(--egdv-edge, var(--egd-outline))', strokeDasharray: '4 4' }));
      svg.appendChild(svgEl(doc, 'line', { x1: padL, y1: padT + plotH / 2, x2: padL + plotW, y2: padT + plotH / 2, class: 'egd-widget-quad-axis' }, null, { stroke: 'var(--egdv-edge, var(--egd-outline))', strokeDasharray: '4 4' }));

      const cornerCoords = [
        [padL + 8, padT + 14],
        [padL + plotW - 8, padT + 14],
        [padL + 8, padT + plotH - 8],
        [padL + plotW - 8, padT + plotH - 8],
      ];
      const minFsCss = `${INNER_SPATIAL_TOKENS.minFontPx}px`;
      widget.quadrants.forEach((qLabel, i) => {
        const [cx, cy] = cornerCoords[i];
        svg.appendChild(svgEl(doc, 'text', {
          x: cx,
          y: cy,
          'text-anchor': i % 2 === 1 ? 'end' : 'start',
          class: 'egd-widget-quad-corner',
        }, qLabel, { fill: 'color-mix(in srgb, var(--egd-on-surface) 74%, var(--egd-on-surface-variant))', fontSize: minFsCss, fontFamily: 'var(--egd-font)' }));
      });
      const placedPoints = layoutQuadrantPointLabels(widget.points, qm);
      for (const item of placedPoints) {
        const { pt, px, py, lx, ly, text } = item;
        const clickable = Boolean(pt.cardId && typeof onSpotlightCard === 'function');
        const ptGroup = svgEl(doc, 'g', {
          class: clickable ? 'egd-widget-quad-point egd-widget-quad-point-interactive' : 'egd-widget-quad-point',
          'data-tone': pt.tone,
          'data-egd-va-id': pt.id,
          ...(pt.cardId ? { 'data-card-id': pt.cardId } : {}),
          ...(clickable ? {
            'data-clickable': 'true',
            tabindex: '0',
            role: 'button',
            'aria-label': `${pt.label} 카드로 이동`,
          } : {}),
        }, null, clickable ? { cursor: 'pointer' } : null);
        if (text !== pt.label) {
          ptGroup.appendChild(svgEl(doc, 'title', {}, pt.label));
        }
        ptGroup.appendChild(svgEl(doc, 'circle', {
          cx: px,
          cy: py,
          r: 6,
          class: 'egd-widget-quad-dot',
          'data-tone': pt.tone,
          'data-egd-va-role': 'quadrant-point',
          'data-egd-va-id': pt.id,
          ...(pt.cardId ? { 'data-card-id': pt.cardId } : {}),
        }, null, { fill: toneFillVar(pt.tone) }));
        ptGroup.appendChild(svgEl(doc, 'text', {
          x: lx,
          y: ly,
          'text-anchor': 'middle',
          class: 'egd-widget-quad-label',
          'data-egd-va-role': 'quadrant-label',
          'data-egd-va-id': pt.id,
        }, text, { fill: 'var(--egd-on-surface)', fontSize: minFsCss, fontWeight: '600', fontFamily: 'var(--egd-font)' }));
        if (clickable) {
          ptGroup.addEventListener('click', () => onSpotlightCard(pt.cardId));
          ptGroup.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(pt.cardId);
            }
          });
        }
        svg.appendChild(ptGroup);
      }
      svg.appendChild(svgEl(doc, 'text', { x: padL + plotW / 2, y: viewBoxH - 8, 'text-anchor': 'middle', class: 'egd-widget-quad-axis-label' }, widget.xLabel, { fill: 'var(--egd-on-surface-variant)', fontSize: minFsCss, fontFamily: 'var(--egd-font)' }));
      const yAxisGroup = svgEl(doc, 'g', {
        transform: `translate(18, ${padT + plotH / 2}) rotate(-90)`,
      });
      yAxisGroup.appendChild(svgEl(doc, 'text', {
        x: 0,
        y: 0,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: 'egd-widget-quad-axis-label',
      }, widget.yLabel, { fill: 'var(--egd-on-surface-variant)', fontSize: minFsCss, fontFamily: 'var(--egd-font)' }));
      svg.appendChild(yAxisGroup);
      root.appendChild(svg);
    } else {
      const sideList = Array.isArray(widget.sides) && widget.sides.length >= 2
        ? widget.sides.slice(0, 3)
        : [widget.left, ...(widget.center ? [widget.center] : []), widget.right];
      const grid = el(doc, 'div', {
        className: 'egd-widget-compare-grid',
        data: { cols: String(sideList.length) },
      });
      if (sideList.length >= 3 && grid.style) {
        setArtboardStyleProp(grid.style, 'grid-template-columns', `repeat(${sideList.length}, minmax(0, 1fr))`);
      }
      const buildCol = (side, key, sideIdx) => {
        const col = el(doc, 'div', { className: 'egd-widget-compare-col', data: { side: key, tone: side.tone } });
        col.appendChild(el(doc, 'div', { className: 'egd-widget-compare-head' }, [
          writable(el(doc, 'h4', { className: 'egd-widget-compare-heading', text: side.heading }), ['sides', sideIdx, 'heading'], 48),
          side.badge ? writable(el(doc, 'span', { className: 'egd-widget-badge', text: side.badge }), ['sides', sideIdx, 'badge'], 24) : null,
        ]));
        if (side.summary) col.appendChild(writable(el(doc, 'p', { className: 'egd-widget-compare-summary', text: side.summary }), ['sides', sideIdx, 'summary'], 120));
        if (side.points.length) {
          const ul = el(doc, 'ul', { className: 'egd-widget-compare-points' });
          side.points.forEach((pt, ptIdx) => ul.appendChild(writable(el(doc, 'li', { text: pt }), ['sides', sideIdx, 'points', ptIdx], 96)));
          col.appendChild(ul);
        }
        return col;
      };
      const sideKeys = sideList.length >= 3 ? ['left', 'center', 'right'] : ['left', 'right'];
      sideList.forEach((side, idx) => {
        grid.appendChild(buildCol(side, sideKeys[idx] || `side-${idx + 1}`, idx));
      });
      root.appendChild(grid);
      if (widget.verdict) {
        root.appendChild(writable(el(doc, 'div', { className: 'egd-widget-compare-verdict', text: widget.verdict }), ['verdict'], 140));
      }
    }
  } else if (widget.widgetType === 'chart') {
    if (widget.variant === 'metrics') {
      const grid = el(doc, 'div', {
        className: 'egd-widget-metrics-grid',
        attrs: { role: 'list' },
      });
      for (const [itemIdx, item] of widget.items.entries()) {
        const clickable = Boolean(item.cardId && typeof onSpotlightCard === 'function');
        const words = (key, max, node) => (clickable ? node : writable(node, ['items', itemIdx, key], max));
        const tile = el(doc, 'div', {
          className: 'egd-widget-metric-tile',
          attrs: {
            role: 'listitem',
            ...(clickable ? { tabindex: '0', 'aria-label': `${item.label} 카드로 이동` } : {}),
          },
          data: {
            tone: item.tone,
            ...(item.cardId ? { cardId: item.cardId } : {}),
            ...(clickable ? { clickable: 'true' } : {}),
          },
        }, [
          words('label', 48, el(doc, 'span', { className: 'egd-widget-metric-label', text: item.label })),
          words('value', 36, el(doc, 'strong', { className: 'egd-widget-metric-value', text: item.value })),
          item.delta ? words('delta', 48, el(doc, 'span', { className: 'egd-widget-metric-delta', text: item.delta })) : null,
          item.caption ? words('caption', 72, el(doc, 'span', { className: 'egd-widget-metric-caption', text: item.caption })) : null,
        ]);
        if (clickable) {
          if (tile.style) setArtboardStyleProp(tile.style, 'cursor', 'pointer');
          tile.addEventListener('click', () => onSpotlightCard(item.cardId));
          tile.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(item.cardId);
            }
          });
        }
        grid.appendChild(tile);
      }
      root.appendChild(grid);
      if (widget.overflowCount > 0) {
        root.appendChild(el(doc, 'div', {
          className: 'egd-widget-metrics-overflow',
          data: { overflowCount: String(widget.overflowCount) },
          text: `+${widget.overflowCount}개 지표 더 있음`,
        }));
      }
    } else {
      const hasNegative = widget.items.some(i => i.value < 0);
      const maxAbs = hasNegative
        ? Math.max(widget.max || 0, ...widget.items.map(i => Math.abs(i.value)), 1)
        : Math.max(widget.max || 0, ...widget.items.map(i => i.value), 1);
      const list = el(doc, 'div', {
        className: 'egd-widget-bar-list',
        attrs: { role: 'list' },
        data: hasNegative ? { diverging: 'true' } : null,
      });
      for (const [itemIdx, item] of widget.items.entries()) {
        const valText = barValueText(item, widget.unit);
        const clickable = Boolean(item.cardId && typeof onSpotlightCard === 'function');
        const barSign = item.value < 0 ? 'negative' : (item.value > 0 ? 'positive' : 'zero');
        const rowData = {
          tone: item.tone,
          ...(hasNegative ? { barSign } : {}),
          ...(item.cardId ? { cardId: item.cardId } : {}),
          ...(clickable ? { clickable: 'true' } : {}),
        };
        const row = el(doc, 'div', {
          className: 'egd-widget-bar-row',
          attrs: clickable ? { role: 'button', tabindex: '0' } : { role: 'listitem' },
          data: rowData,
        });
        const labelEl = el(doc, 'span', { className: 'egd-widget-bar-label', text: item.label });
        const valueEl = el(doc, 'span', { className: 'egd-widget-bar-value', text: valText });
        const captionEl = item.caption ? el(doc, 'div', { className: 'egd-widget-bar-caption', text: item.caption }) : null;
        if (!clickable) {
          writable(labelEl, ['items', itemIdx, 'label'], 48);
          writable(valueEl, ['items', itemIdx, 'value'], 32, item.value === null ? item.valueText : valText, item.label);
          if (captionEl) writable(captionEl, ['items', itemIdx, 'caption'], 72);
        }
        row.appendChild(el(doc, 'div', { className: 'egd-widget-bar-head' }, [labelEl, valueEl]));
        // Use HTML track/fill bars (100% @namespace xhtml compliant across Gecko Light/Dark themes). No number, no bar: an empty track reads as zero.
        const track = item.value === null ? null : el(doc, 'div', {
          className: hasNegative ? 'egd-widget-bar-track egd-widget-bar-track-diverging' : 'egd-widget-bar-track',
          attrs: {
            role: 'progressbar',
            'aria-label': `${item.label}: ${valText}`,
            'aria-valuenow': String(item.value),
            'aria-valuemin': hasNegative ? String(-maxAbs) : '0',
            'aria-valuemax': String(maxAbs),
          },
          data: hasNegative ? { diverging: 'true' } : null,
        });
        if (track && hasNegative) {
          if (track.style) setArtboardStyleProp(track.style, 'position', 'relative');
          const zeroLine = el(doc, 'div', {
            className: 'egd-widget-bar-zero-line',
            attrs: { 'aria-hidden': 'true' },
          });
          if (zeroLine.style) {
            setArtboardStyleProp(zeroLine.style, 'position', 'absolute');
            setArtboardStyleProp(zeroLine.style, 'left', '50%');
            setArtboardStyleProp(zeroLine.style, 'top', '0');
            setArtboardStyleProp(zeroLine.style, 'bottom', '0');
            setArtboardStyleProp(zeroLine.style, 'width', '1px');
            setArtboardStyleProp(zeroLine.style, 'background', 'var(--egd-outline)');
          }
          track.appendChild(zeroLine);
          const ratio = Number.isFinite(item.value / maxAbs) ? Math.abs(item.value / maxAbs) : 0;
          const halfPct = Math.max(0, Math.min(50, Math.round(ratio * 500) / 10));
          const fill = el(doc, 'div', {
            className: 'egd-widget-bar-fill',
            data: { tone: item.tone, barSign },
          });
          if (fill.style) {
            setArtboardStyleProp(fill.style, 'position', 'absolute');
            setArtboardStyleProp(fill.style, 'top', '0');
            setArtboardStyleProp(fill.style, 'bottom', '0');
            fill.style.width = `${halfPct}%`;
            setArtboardStyleProp(fill.style, 'left', barSign === 'negative' ? `${Math.max(0, Math.round((50 - halfPct) * 10) / 10)}%` : '50%');
          }
          track.appendChild(fill);
        } else if (track) {
          const ratio = Number.isFinite(item.value / maxAbs) ? (item.value / maxAbs) : 0;
          const pct = Math.max(0, Math.min(100, Math.round(ratio * 1000) / 10));
          const fill = el(doc, 'div', {
            className: 'egd-widget-bar-fill',
            data: { tone: item.tone },
          });
          if (fill.style) fill.style.width = `${pct}%`;
          track.appendChild(fill);
        }
        if (track) row.appendChild(track);
        if (captionEl) row.appendChild(captionEl);
        if (clickable) {
          row.addEventListener('click', () => onSpotlightCard(item.cardId));
          row.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(item.cardId);
            }
          });
          list.appendChild(el(doc, 'div', {
            className: 'egd-widget-bar-item',
            attrs: { role: 'listitem' },
          }, [row]));
        } else {
          list.appendChild(row);
        }
      }
      root.appendChild(list);
    }
  } else if (widget.widgetType === 'diagram') {
    if (widget.variant === 'artboard') {
      // One id scope per rendered widget instance; each svg (the full-canvas one and every panel) gets its own slot in it.
      const idScope = nextArtboardIdScope(doc);
      // 임시 이름 (Lane ABLOFF): 룩 꺼짐 시 읽을 수 있는 최소 구조 스타일 목록(색·글꼴 등 겉모습은 제외). 룩 켜짐 시 모두 제거한다.
      const structuralNodes = [
        [root, {
          'box-sizing': 'border-box',
          width: '100%',
          height: '100%',
          'min-height': '0',
          padding: '12px 14px',
          display: 'flex',
          'flex-direction': 'column',
          gap: '8px',
          overflow: 'auto',
        }],
      ];
      if (subtitleEl) {
        structuralNodes.push([subtitleEl, {
          margin: '0',
          flex: '0 0 auto',
        }]);
      }
      const board = el(doc, 'div', {
        className: 'egd-artboard',
        data: { testid: 'wgt-diagram-artboard', cols: String(Math.max(1, widget.panels.length || 1)) },
      });
      structuralNodes.push([board, {
        flex: '1 1 auto',
        'min-height': '0',
        display: 'flex',
        'flex-direction': 'column',
        gap: '10px',
      }]);
      if (widget.badge) {
        const badgeEl = el(doc, 'span', {
          className: 'egd-artboard-badge',
          data: { tone: widget.badgeTone },
          text: widget.badge,
        });
        const headRow = el(doc, 'div', { className: 'egd-artboard-head-row' }, [badgeEl]);
        structuralNodes.push([headRow, {
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'flex-end',
          flex: '0 0 auto',
        }]);
        structuralNodes.push([badgeEl, {
          display: 'inline-flex',
          'align-items': 'center',
        }]);
        board.appendChild(headRow);
      }
      if (widget.svg) {
        const stage = el(doc, 'div', { className: 'egd-artboard-canvas-stage' });
        const fullSvg = renderArtboardSvgTree(doc, widget.svg, 'egd-artboard-svg egd-artboard-svg-full', `${idScope}-s0-`);
        stage.appendChild(fullSvg);
        const floor = widget.panels.length ? null : { 'box-sizing': 'border-box', 'min-height': `${artboardStageFloor(widget.svg).height}px` };
        for (const [prop, value] of Object.entries(floor || {})) setArtboardStyleProp(stage.style, prop, value);
        structuralNodes.push([stage, {
          flex: '1 1 0',
          ...(floor ? {} : { 'min-height': '0', 'box-sizing': 'border-box' }),
          padding: '8px',
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'center',
          overflow: 'hidden',
        }]);
        structuralNodes.push([fullSvg, {
          width: '100%',
          height: '100%',
          'max-width': '100%',
          'max-height': '100%',
          display: 'block',
        }]);
        board.appendChild(stage);
      }
      if (widget.panels.length) {
        const grid = el(doc, 'div', { className: 'egd-artboard-grid' });
        setArtboardStyleProp(grid.style, '--egd-artboard-cols', String(widget.panels.length));
        structuralNodes.push([grid, {
          flex: '1 1 auto',
          'min-height': '0',
          display: 'grid',
          'grid-template-columns': `repeat(${widget.panels.length}, minmax(0, 1fr))`,
          'grid-auto-rows': 'minmax(0, 1fr)',
          gap: '10px',
        }]);
        for (const [panelIdx, panel] of widget.panels.entries()) {
          const card = el(doc, 'section', {
            className: 'egd-artboard-panel',
            data: { tone: panel.tone, testid: 'artboard-panel', egdVaRole: 'artboard-panel', egdVaId: `panel-${panelIdx + 1}` },
          });
          structuralNodes.push([card, {
            'min-width': '0',
            'min-height': '0',
            'box-sizing': 'border-box',
            padding: '8px',
            display: 'flex',
            'flex-direction': 'column',
            gap: '6px',
            overflow: 'hidden',
          }]);
          if (panel.step || panel.eyebrow) {
            const stepEl = panel.step ? el(doc, 'span', { className: 'egd-artboard-step', text: panel.step }) : null;
            const eyebrowTextEl = panel.eyebrow ? el(doc, 'span', { text: panel.eyebrow }) : null;
            const eyebrowRow = el(doc, 'div', { className: 'egd-artboard-panel-eyebrow' }, [stepEl, eyebrowTextEl]);
            structuralNodes.push([eyebrowRow, {
              display: 'flex',
              'align-items': 'center',
              gap: '6px',
              'min-width': '0',
              flex: '0 0 auto',
            }]);
            if (stepEl) {
              structuralNodes.push([stepEl, {
                display: 'inline-flex',
                'align-items': 'center',
                'justify-content': 'center',
                flex: '0 0 auto',
              }]);
            }
            card.appendChild(eyebrowRow);
          }
          if (panel.title) {
            const titleEl = el(doc, 'h4', { className: 'egd-artboard-panel-title', text: panel.title });
            structuralNodes.push([titleEl, {
              margin: '0',
              'min-width': '0',
              flex: '0 0 auto',
            }]);
            card.appendChild(titleEl);
          }
          if (panel.svg) {
            const stage = el(doc, 'div', { className: 'egd-artboard-panel-stage' });
            const panelSvg = renderArtboardSvgTree(doc, panel.svg, 'egd-artboard-svg', `${idScope}-s${panelIdx + 1}-`);
            stage.appendChild(panelSvg);
            structuralNodes.push([stage, {
              flex: '1 1 0',
              'min-height': '96px',
              padding: '4px',
              display: 'flex',
              'align-items': 'center',
              'justify-content': 'center',
              overflow: 'hidden',
              'box-sizing': 'border-box',
            }]);
            structuralNodes.push([panelSvg, {
              width: '100%',
              height: '100%',
              'max-width': '100%',
              'max-height': '100%',
              display: 'block',
            }]);
            card.appendChild(stage);
          }
          if (panel.rules.length) {
            const rulesWrap = el(doc, 'div', { className: 'egd-artboard-rules' });
            structuralNodes.push([rulesWrap, {
              display: 'flex',
              'flex-direction': 'column',
              gap: '4px',
              flex: '0 0 auto',
              'min-width': '0',
            }]);
            for (const rule of panel.rules) {
              const ruleKeyEl = el(doc, 'span', {
                className: 'egd-artboard-rule-k',
                attrs: { title: rule.key },
                text: rule.key,
              });
              const ruleValEl = el(doc, 'span', {
                className: 'egd-artboard-rule-v',
                attrs: { title: rule.value },
                text: rule.value,
              });
              const ruleEl = el(doc, 'div', {
                className: 'egd-artboard-rule',
                data: { tone: rule.tone },
              }, [ruleKeyEl, ruleValEl]);
              structuralNodes.push([ruleEl, {
                display: 'flex',
                'align-items': 'center',
                'justify-content': 'space-between',
                gap: '6px',
                'min-width': '0',
              }]);
              structuralNodes.push([ruleKeyEl, {
                'min-width': '0',
                overflow: 'hidden',
                'text-overflow': 'ellipsis',
                'white-space': 'nowrap',
              }]);
              structuralNodes.push([ruleValEl, {
                'min-width': '0',
                overflow: 'hidden',
                'text-overflow': 'ellipsis',
                'white-space': 'nowrap',
              }]);
              rulesWrap.appendChild(ruleEl);
            }
            card.appendChild(rulesWrap);
          }
          grid.appendChild(card);
        }
        board.appendChild(grid);
      }
      if (widget.footer) {
        const footerEl = el(doc, 'div', {
          className: 'egd-artboard-footer',
          data: { tone: widget.footerTone },
          text: widget.footer,
        });
        structuralNodes.push([footerEl, {
          flex: '0 0 auto',
          padding: '4px 8px',
          'min-width': '0',
        }]);
        board.appendChild(footerEl);
      }
      root.appendChild(board);
      bindArtboardLookFallback(doc, root, structuralNodes, callbacks);
    } else if (widget.variant === 'timeline') {
      const ol = el(doc, 'ol', { className: 'egd-widget-timeline' });
      for (const [itemIdx, item] of widget.items.entries()) {
        const li = el(doc, 'li', {
          className: 'egd-widget-timeline-item',
          data: { status: item.status, egdVaRole: 'diagram-timeline-item', egdVaId: item.id },
        });
        li.appendChild(el(doc, 'span', {
          className: 'egd-widget-timeline-dot',
          attrs: { 'aria-label': TIMELINE_STATUS_LABELS[item.status] || item.status },
        }));
        const body = el(doc, 'div', { className: 'egd-widget-timeline-body' });
        if (item.time) body.appendChild(writable(el(doc, 'span', { className: 'egd-widget-timeline-time', text: item.time }), ['items', itemIdx, 'time'], 28));
        body.appendChild(writable(el(doc, 'div', { className: 'egd-widget-timeline-title', text: item.title }), ['items', itemIdx, 'title'], 64));
        if (item.detail) body.appendChild(writable(el(doc, 'p', { className: 'egd-widget-timeline-detail', text: item.detail }), ['items', itemIdx, 'detail'], 110));
        if (item.cardId && typeof onSpotlightCard === 'function') {
          const jumpBtn = el(doc, 'button', {
            className: 'egd-widget-jump-btn',
            attrs: { type: 'button' },
            text: '카드 보기',
          });
          jumpBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); onSpotlightCard(item.cardId); });
          body.appendChild(jumpBtn);
        }
        li.appendChild(body);
        ol.appendChild(li);
      }
      root.appendChild(ol);
    } else if (widget.variant === 'layers') {
      const stack = el(doc, 'div', {
        className: 'egd-widget-layers',
        attrs: { role: 'list' },
      });
      for (const [layerIdx, layer] of widget.layers.entries()) {
        const clickable = Boolean(layer.cardId && typeof onSpotlightCard === 'function');
        const band = el(doc, 'div', {
          className: 'egd-widget-layer-band',
          attrs: {
            role: 'listitem',
            ...(clickable ? { tabindex: '0', 'aria-label': `${layer.title} 카드로 이동` } : {}),
          },
          data: {
            tone: layer.tone,
            egdVaRole: 'diagram-layer',
            egdVaId: layer.id,
            ...(layer.cardId ? { cardId: layer.cardId } : {}),
            ...(clickable ? { clickable: 'true' } : {}),
          },
        });
        const words = (path, max, node) => (clickable ? node : writable(node, ['layers', layerIdx, ...path], max));
        band.appendChild(words(['title'], 48, el(doc, 'div', { className: 'egd-widget-layer-title', text: layer.title })));
        if (layer.items.length) {
          const chips = el(doc, 'div', { className: 'egd-widget-layer-chips' });
          layer.items.forEach((chip, chipIdx) => chips.appendChild(words(['items', chipIdx], 36, el(doc, 'span', { className: 'egd-widget-layer-chip', text: chip }))));
          band.appendChild(chips);
        }
        if (clickable) {
          if (band.style) setArtboardStyleProp(band.style, 'cursor', 'pointer');
          band.addEventListener('click', () => onSpotlightCard(layer.cardId));
          band.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(layer.cardId);
            }
          });
        }
        stack.appendChild(band);
      }
      root.appendChild(stack);
    } else {
      const layout = computeFlowDiagramLayout(widget);
      const flowWrap = el(doc, 'div', {
        className: 'egd-widget-flow-wrap',
      });
      setArtboardStyleProp(flowWrap.style, 'width', '100%');
      setArtboardStyleProp(flowWrap.style, 'max-width', '100%');
      setArtboardStyleProp(flowWrap.style, 'overflow-x', 'auto');
      setArtboardStyleProp(flowWrap.style, 'box-sizing', 'border-box');
      const flowStage = el(doc, 'div', {
        className: 'egd-widget-flow-stage',
      });
      setArtboardStyleProp(flowStage.style, 'width', '100%');
      setArtboardStyleProp(flowStage.style, 'box-sizing', 'border-box');
      if (layout.width > 420) {
        const stageMinW = Math.min(layout.width, Math.max(260, Math.ceil(layout.width * 0.72)));
        setArtboardStyleProp(flowStage.style, 'min-width', `${stageMinW}px`);
      }
      const hasSubOrEdgeText = layout.nodes.some(n => n.sublabelLines?.length > 0) || layout.edgeLabels.length > 0;
      const minSvgFontPx = hasSubOrEdgeText ? INNER_SPATIAL_TOKENS.minFontPx : 12;
      const minReadableScale = Math.min(1, INNER_SPATIAL_TOKENS.minFontPx / minSvgFontPx);
      const svgMinW = Math.min(layout.width, Math.max(260, Math.ceil(layout.width * minReadableScale)));
      const svgStyle = {
        width: '100%',
        maxWidth: `${layout.width}px`,
        ...(layout.width > 1148 ? { minWidth: `${svgMinW}px` } : {}),
        height: 'auto',
        display: 'block',
        margin: '0 auto',
      };
      const svg = svgEl(doc, 'svg', {
        class: 'egd-widget-flow-svg',
        viewBox: `0 0 ${layout.width} ${layout.height}`,
        role: 'img',
        'aria-label': `${widget.title} 흐름 도식`,
      }, null, svgStyle);

      const edgesGroup = svgEl(doc, 'g', { class: 'egd-widget-flow-edges' });
      const nodesGroup = svgEl(doc, 'g', { class: 'egd-widget-flow-nodes' });
      const edgeLabelsGroup = svgEl(doc, 'g', { class: 'egd-widget-flow-edge-labels' });

      const labelByEdgeIdx = new Map(layout.edgeLabels.map(l => [l.edgeIndex, l]));
      const drawn = (hit, words, path, max, text, box) => texts.push({
        node: hit, path, max, text, name: text,
        mount: (input) => {
          const place = svgEl(doc, 'foreignObject', {
            x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height),
          }, null, { fontSize: words.style.fontSize, fontWeight: words.style.fontWeight, fontFamily: words.style.fontFamily });
          words.setAttribute('visibility', 'hidden');
          svg.setAttribute('role', 'group'); // a picture hides what stands in it from a screen reader
          place.appendChild(input);
          words.parentNode.appendChild(place);
          return () => {
            place.remove();
            words.removeAttribute('visibility');
            svg.setAttribute('role', 'img');
          };
        },
      });

      for (const edge of layout.edges) {
        const { x1, y1, x2, y2, cx, cy } = edge;
        edgesGroup.appendChild(svgEl(doc, 'path', {
          class: 'egd-widget-flow-edge',
          d: `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`,
          fill: 'none',
          'data-edge-id': edge.id,
        }, null, { fill: 'none', stroke: 'var(--egd-on-surface-variant)', strokeWidth: '1.5px', strokeLinecap: 'round' }));

        // Align arrowhead with arrival tangent of the quadratic Bezier curve
        const tdx = (x2 - cx) || (x2 - x1);
        const tdy = (y2 - cy) || (y2 - y1);
        const angle = Math.atan2(tdy, tdx);
        const backX = x2 - Math.cos(angle) * 8;
        const backY = y2 - Math.sin(angle) * 8;
        const wx = -Math.sin(angle) * 4;
        const wy = Math.cos(angle) * 4;
        edgesGroup.appendChild(svgEl(doc, 'polygon', {
          class: 'egd-widget-flow-arrow',
          points: `${x2},${y2} ${Math.round(backX + wx)},${Math.round(backY + wy)} ${Math.round(backX - wx)},${Math.round(backY - wy)}`,
        }, null, { fill: 'var(--egd-on-surface-variant)' }));

        const placedLabel = labelByEdgeIdx.get(edge.edgeIndex);
        if (placedLabel) {
          const dist = Math.hypot(placedLabel.cx - placedLabel.anchorX, placedLabel.cy - placedLabel.anchorY);
          if (dist > 36) {
            edgesGroup.appendChild(svgEl(doc, 'line', {
              class: 'egd-widget-flow-edge-leader',
              x1: placedLabel.anchorX,
              y1: placedLabel.anchorY,
              x2: Math.round(placedLabel.cx),
              y2: Math.round(placedLabel.cy),
            }, null, { stroke: 'var(--egd-outline)', strokeWidth: '1px', strokeDasharray: '3 3' }));
          }
          const lblG = svgEl(doc, 'g', {
            class: 'egd-widget-flow-edge-label-group',
            'data-egd-va-role': 'diagram-edge-label',
            'data-egd-va-id': placedLabel.id,
            'data-placement-strategy': placedLabel.strategy,
          });
          lblG.appendChild(svgEl(doc, 'rect', {
            class: 'egd-widget-flow-edge-pill',
            x: placedLabel.x,
            y: placedLabel.y,
            width: placedLabel.width,
            height: placedLabel.height,
            rx: 6,
            ry: 6,
          }, null, {
            fill: 'var(--egd-surface-elevated)',
            stroke: 'var(--egd-on-surface-variant)',
            strokeWidth: '1px',
          }));
          const edgeWords = svgEl(doc, 'text', {
            x: Math.round(placedLabel.cx),
            y: Math.round(placedLabel.cy),
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            class: 'egd-widget-flow-edge-label',
          }, placedLabel.label, {
            fill: 'var(--egd-on-surface-variant)',
            fontSize: `${INNER_SPATIAL_TOKENS.minFontPx}px`,
            fontWeight: '500',
            fontFamily: 'var(--egd-font)',
          });
          lblG.appendChild(edgeWords);
          drawn(lblG, edgeWords, ['edges', edge.edgeIndex, 'label'], 32, placedLabel.label,
            { x: placedLabel.cx - Math.max(placedLabel.width, 96) / 2, y: placedLabel.y, width: Math.max(placedLabel.width, 96), height: placedLabel.height });
          edgeLabelsGroup.appendChild(lblG);
        }
      }

      for (const [nodeIdx, node] of layout.nodes.entries()) {
        const interactive = Boolean(node.cardId && typeof onSpotlightCard === 'function');
        const g = svgEl(doc, 'g', {
          class: interactive ? 'egd-widget-flow-node egd-widget-flow-node-interactive' : 'egd-widget-flow-node',
          'data-tone': node.tone,
          'data-egd-va-role': 'diagram-node',
          'data-egd-va-id': node.id,
          ...(node.cardId ? { 'data-card-id': node.cardId } : {}),
          ...(interactive ? {
            tabindex: '0',
            role: 'button',
            'aria-label': `${node.label} 카드로 이동`,
          } : {}),
        }, null, interactive ? { cursor: 'pointer' } : null);
        if (node.labelTruncated || node.sublabelTruncated) {
          const tooltipText = node.sublabel ? `${node.label} · ${node.sublabel}` : node.label;
          g.appendChild(svgEl(doc, 'title', {}, tooltipText));
        }
        g.appendChild(svgEl(doc, 'rect', {
          x: node.x,
          y: node.y,
          width: node.width,
          height: node.height,
          rx: 10,
          class: 'egd-widget-flow-box',
          'vector-effect': 'non-scaling-stroke',
        }, null, nodeBoxStyle(node.tone)));

        const textTop = node.y + Math.round((node.height - node.textH) / 2);
        const cx = Math.round(node.cx);
        let labelText = null;
        let subText = null;
        if (node.labelLines.length <= 1) {
          labelText = g.appendChild(svgEl(doc, 'text', {
            x: cx,
            y: Math.round(textTop + node.labelLineH * 0.5),
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            class: 'egd-widget-flow-label',
          }, node.labelLines[0] || node.label, {
            fill: 'var(--egd-on-surface)',
            fontSize: `${node.labelFontPx}px`,
            fontWeight: '700',
            fontFamily: 'var(--egd-font)',
          }));
        } else {
          const textNode = svgEl(doc, 'text', {
            x: cx,
            y: Math.round(textTop + node.labelLineH * 0.5),
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
            class: 'egd-widget-flow-label',
          }, null, {
            fill: 'var(--egd-on-surface)',
            fontSize: `${node.labelFontPx}px`,
            fontWeight: '700',
            fontFamily: 'var(--egd-font)',
          });
          node.labelLines.forEach((line, lIdx) => {
            textNode.appendChild(svgEl(doc, 'tspan', {
              x: cx,
              y: Math.round(textTop + node.labelLineH * (lIdx + 0.5)),
            }, line));
          });
          labelText = g.appendChild(textNode);
        }

        if (node.sublabelLines.length) {
          const subTop = textTop + node.labelLines.length * node.labelLineH + node.labelSubGap;
          if (node.sublabelLines.length === 1) {
            subText = g.appendChild(svgEl(doc, 'text', {
              x: cx,
              y: Math.round(subTop + node.subLineH * 0.5),
              'text-anchor': 'middle',
              'dominant-baseline': 'central',
              class: 'egd-widget-flow-sublabel',
            }, node.sublabelLines[0], {
              fill: 'var(--egd-on-surface)',
              fontSize: `${node.subFontPx}px`,
              fontWeight: '600',
              fontFamily: 'var(--egd-font)',
            }));
          } else {
            const subNode = svgEl(doc, 'text', {
              x: cx,
              y: Math.round(subTop + node.subLineH * 0.5),
              'text-anchor': 'middle',
              'dominant-baseline': 'central',
              class: 'egd-widget-flow-sublabel',
            }, null, {
              fill: 'var(--egd-on-surface)',
              fontSize: `${node.subFontPx}px`,
              fontWeight: '600',
              fontFamily: 'var(--egd-font)',
            });
            node.sublabelLines.forEach((line, lIdx) => {
              subNode.appendChild(svgEl(doc, 'tspan', {
                x: cx,
                y: Math.round(subTop + node.subLineH * (lIdx + 0.5)),
              }, line));
            });
            subText = g.appendChild(subNode);
          }
        }
        if (!interactive) {
          const line = (y, height) => ({ x: node.x + 8, y, width: node.width - 16, height });
          drawn(g, labelText, ['nodes', nodeIdx, 'label'], 40, node.label, line(textTop, node.labelLines.length * node.labelLineH));
          if (subText) {
            drawn(subText, subText, ['nodes', nodeIdx, 'sublabel'], 48, node.sublabel,
              line(textTop + node.labelLines.length * node.labelLineH + node.labelSubGap, node.sublabelLines.length * node.subLineH));
          }
        }

        if (interactive) {
          g.addEventListener('click', () => onSpotlightCard(node.cardId));
          g.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(node.cardId);
            }
          });
        }
        nodesGroup.appendChild(g);
      }

      svg.appendChild(edgesGroup);
      svg.appendChild(nodesGroup);
      svg.appendChild(edgeLabelsGroup);
      flowStage.appendChild(svg);
      flowWrap.appendChild(flowStage);
      root.appendChild(flowWrap);
    }
  } else {
    // approval (Philosophy #6 1st-person receipt, P7-honest async decision + decidedAt + A11y)
    let status = widget.status;
    let inFlight = false;
    const isRejectTerminology = Boolean(widget.rejectMode || String(widget.cancelLabel || '').includes('반려'));
    const statusLabelFor = (s) => (
      s === 'cancelled'
        ? (isRejectTerminology ? '반려됨' : APPROVAL_STATUS_LABELS.cancelled)
        : (APPROVAL_STATUS_LABELS[s] || '승인 대기')
    );
    const settledCancelBtnText = isRejectTerminology ? '✕ 반려됨' : '✕ 취소됨';
    const receipt = el(doc, 'div', {
      className: 'egd-widget-approval',
      data: {
        actionType: widget.actionType,
        status,
        requestId: widget.requestId,
        testid: 'wgt-approval-receipt',
        ...(widget.sourceCardId ? { sourceCardId: widget.sourceCardId } : {}),
      },
    });
    const initialDecidedText = status !== 'pending' ? formatApprovalDecidedAt(widget.decidedAt) : '';
    const decidedAtEl = el(doc, 'time', {
      className: 'egd-widget-approval-decided-at',
      attrs: initialDecidedText
        ? { datetime: new Date(widget.decidedAt).toISOString() }
        : { hidden: '' },
      data: { testid: 'wgt-approval-decided-at' },
      text: initialDecidedText,
    });
    if (!initialDecidedText) decidedAtEl.hidden = true;
    const statusBadge = el(doc, 'span', {
      className: 'egd-widget-approval-status',
      attrs: { tabindex: '-1' },
      data: { testid: 'wgt-approval-status' },
      text: statusLabelFor(status),
    });
    const statusGroup = el(doc, 'div', {
      className: 'egd-widget-approval-status-group',
      attrs: { 'aria-live': 'polite', 'aria-atomic': 'true' },
    }, [decidedAtEl, statusBadge]);
    receipt.appendChild(el(doc, 'div', { className: 'egd-widget-approval-head' }, [
      el(doc, 'span', { className: 'egd-widget-approval-kind', text: APPROVAL_ACTION_BADGES[widget.actionType] || '외부 실행 확인' }),
      statusGroup,
    ]));
    receipt.appendChild(el(doc, 'h4', { className: 'egd-widget-approval-headline', text: widget.headline }));
    receipt.appendChild(el(doc, 'div', { className: 'egd-widget-approval-target', text: `대상: ${widget.targetLabel}` }));
    if (widget.sourceCardId) {
      const sourceLinkBtn = el(doc, 'button', {
        className: 'egd-widget-jump-btn egd-widget-approval-source-link',
        attrs: { type: 'button', 'aria-label': '원본 근거 카드 보기' },
        data: { cardId: widget.sourceCardId, testid: 'wgt-approval-source-link' },
        text: '근거 카드 보기',
      });
      sourceLinkBtn.addEventListener('click', (ev) => {
        ev.stopPropagation?.();
        if (typeof onSpotlightCard === 'function') {
          onSpotlightCard(widget.sourceCardId);
        } else if (typeof root.dispatchEvent === 'function') {
          try {
            const Ctor = doc?.defaultView?.CustomEvent || globalThis.CustomEvent;
            if (typeof Ctor === 'function') {
              root.dispatchEvent(new Ctor('egd-widget-spotlight-card', {
                bubbles: true,
                detail: { cardId: widget.sourceCardId, requestId: widget.requestId },
              }));
            }
          } catch {}
        }
      });
      receipt.appendChild(sourceLinkBtn);
    }
    if (widget.previewLines.length) {
      const previewBox = el(doc, 'div', { className: 'egd-widget-approval-preview' });
      for (const line of widget.previewLines) {
        previewBox.appendChild(el(doc, 'div', { className: 'egd-widget-approval-line', text: line }));
      }
      receipt.appendChild(previewBox);
    }

    const consequenceFor = (s, reasonText = '') => {
      if (s === 'approved') return '승인되었습니다.'; // the decision is recorded for the Agent to read; nothing starts here, so nothing more is claimed
      if (s === 'cancelled') {
        const base = isRejectTerminology
          ? '반려되었습니다. 요청한 작업은 실행되지 않았습니다.'
          : cancelledCopyForAction(widget.actionType);
        return reasonText ? `${base} (사유: ${reasonText})`.trim() : base;
      }
      return widget.consequence;
    };
    const consequenceEl = el(doc, 'p', {
      className: 'egd-widget-approval-consequence',
      data: { testid: 'wgt-approval-consequence' },
      text: consequenceFor(status, widget.reason || ''),
    });
    if (!consequenceEl.textContent) consequenceEl.hidden = true;
    receipt.appendChild(consequenceEl);

    let reasonInput = null;
    if (widget.allowRejectReason) {
      reasonInput = el(doc, 'input', {
        className: 'egd-widget-approval-reason',
        attrs: {
          type: 'text',
          placeholder: isRejectTerminology ? '반려 사유 (선택)' : '취소 사유 (선택)',
          'aria-label': isRejectTerminology ? '반려 사유 (선택)' : '취소 사유 (선택)',
          maxlength: '160',
          ...(status !== 'pending' ? { disabled: '', hidden: '' } : {}),
        },
        data: { testid: 'wgt-approval-reason' },
      });
      if (widget.reason) reasonInput.value = widget.reason;
      if (status !== 'pending') reasonInput.hidden = true;
      receipt.appendChild(reasonInput);
    }

    const errorEl = el(doc, 'p', {
      className: 'egd-widget-approval-error',
      attrs: { role: 'alert', 'aria-live': 'assertive', hidden: '' },
      data: { testid: 'wgt-approval-error' },
      text: '',
    });
    errorEl.hidden = true;
    receipt.appendChild(errorEl);

    const approveBtn = el(doc, 'button', {
      className: 'egd-widget-approval-approve',
      attrs: { type: 'button', ...(status !== 'pending' ? { disabled: '' } : {}) },
      data: {
        action: 'approve',
        testid: 'wgt-approval-approve',
        ...(status === 'approved' ? { chosen: 'true' } : {}),
      },
      text: status === 'approved' ? '✓ 승인 완료됨' : widget.approveLabel,
    });
    if (status === 'cancelled') {
      approveBtn.hidden = true;
      approveBtn.setAttribute('hidden', '');
    }
    const cancelBtn = el(doc, 'button', {
      className: 'egd-widget-approval-cancel',
      attrs: { type: 'button', ...(status !== 'pending' ? { disabled: '' } : {}) },
      data: {
        action: 'cancel',
        testid: 'wgt-approval-cancel',
        ...(status === 'cancelled' ? { chosen: 'true' } : {}),
      },
      text: status === 'cancelled' ? settledCancelBtnText : widget.cancelLabel,
    });
    if (status === 'approved') {
      cancelBtn.hidden = true;
      cancelBtn.setAttribute('hidden', '');
    }
    const actionsRow = el(doc, 'div', {
      className: 'egd-widget-approval-actions',
      data: { settled: status !== 'pending' ? 'true' : 'false' },
    }, [approveBtn, cancelBtn]);
    // A settled request has nothing left to press: the stamp at the top says it.
    const hideActions = () => { actionsRow.hidden = true; actionsRow.setAttribute('hidden', ''); };
    if (status !== 'pending') hideActions();

    const settle = (decision, byMouse = false) => {
      if (status !== 'pending' || inFlight) return;
      inFlight = true;
      const targetStatus = decision === 'approve' ? 'approved' : 'cancelled';
      const attemptDecidedAt = Date.now();
      const clickedBtn = decision === 'approve' ? approveBtn : cancelBtn;
      const reasonText = decision === 'cancel' && reasonInput
        ? cleanStr(reasonInput.value || '', 160)
        : '';

      // Transient pending state until synchronous or async onDecision confirms
      approveBtn.disabled = true;
      cancelBtn.disabled = true;
      approveBtn.setAttribute('disabled', '');
      cancelBtn.setAttribute('disabled', '');
      if (reasonInput) {
        reasonInput.disabled = true;
        reasonInput.setAttribute('disabled', '');
      }
      clickedBtn.textContent = '처리 중...';
      statusBadge.textContent = '처리 중...';
      receipt.setAttribute('data-pending', 'true');
      receipt.setAttribute('aria-busy', 'true');
      errorEl.textContent = '';
      errorEl.hidden = true;
      errorEl.setAttribute('hidden', '');

      const commit = (outcome) => {
        inFlight = false;
        receipt.removeAttribute('data-pending');
        receipt.removeAttribute('aria-busy');
        status = targetStatus;
        const finalDecidedAt = (outcome && typeof outcome === 'object' && Number.isFinite(outcome.decidedAt) && outcome.decidedAt > 0)
          ? outcome.decidedAt
          : attemptDecidedAt;
        widget.status = status;
        widget.decidedAt = finalDecidedAt;
        if (reasonText) widget.reason = reasonText;
        receipt.setAttribute('data-status', status);
        statusBadge.textContent = statusLabelFor(status);
        const formattedTs = formatApprovalDecidedAt(finalDecidedAt);
        if (formattedTs) {
          decidedAtEl.textContent = formattedTs;
          decidedAtEl.setAttribute('datetime', new Date(finalDecidedAt).toISOString());
          decidedAtEl.hidden = false;
          decidedAtEl.removeAttribute('hidden');
        }
        consequenceEl.textContent = consequenceFor(status, reasonText);
        consequenceEl.hidden = !consequenceEl.textContent;
        if (reasonInput) {
          reasonInput.disabled = true;
          reasonInput.setAttribute('disabled', '');
          reasonInput.hidden = true;
          reasonInput.setAttribute('hidden', '');
        }
        errorEl.textContent = '';
        errorEl.hidden = true;
        errorEl.setAttribute('hidden', '');
        approveBtn.disabled = true;
        cancelBtn.disabled = true;
        approveBtn.setAttribute('disabled', '');
        cancelBtn.setAttribute('disabled', '');
        actionsRow.setAttribute('data-settled', 'true');
        if (status === 'approved') {
          approveBtn.textContent = '✓ 승인 완료됨';
          approveBtn.setAttribute('data-chosen', 'true');
          cancelBtn.hidden = true;
          cancelBtn.setAttribute('hidden', '');
        } else {
          cancelBtn.textContent = settledCancelBtnText;
          cancelBtn.setAttribute('data-chosen', 'true');
          approveBtn.hidden = true;
          approveBtn.setAttribute('hidden', '');
        }
        hideActions();
        try { statusBadge.focus?.(byMouse ? { focusVisible: false } : undefined); } catch {}
      };

      const rollback = () => {
        inFlight = false;
        receipt.removeAttribute('data-pending');
        receipt.removeAttribute('aria-busy');
        status = 'pending';
        widget.status = 'pending';
        widget.decidedAt = null;
        receipt.setAttribute('data-status', 'pending');
        statusBadge.textContent = statusLabelFor('pending');
        decidedAtEl.textContent = '';
        decidedAtEl.hidden = true;
        decidedAtEl.setAttribute('hidden', '');
        if (reasonInput) {
          reasonInput.disabled = false;
          reasonInput.removeAttribute('disabled');
          reasonInput.hidden = false;
          reasonInput.removeAttribute('hidden');
        }
        approveBtn.disabled = false;
        cancelBtn.disabled = false;
        approveBtn.removeAttribute('disabled');
        cancelBtn.removeAttribute('disabled');
        approveBtn.hidden = false;
        cancelBtn.hidden = false;
        approveBtn.removeAttribute('hidden');
        cancelBtn.removeAttribute('hidden');
        approveBtn.removeAttribute('data-chosen');
        cancelBtn.removeAttribute('data-chosen');
        approveBtn.textContent = widget.approveLabel;
        cancelBtn.textContent = widget.cancelLabel;
        actionsRow.setAttribute('data-settled', 'false');
        errorEl.textContent = '처리 실패 — 다시 시도해 주세요';
        errorEl.hidden = false;
        errorEl.removeAttribute('hidden');
        try { clickedBtn.focus?.(); } catch {}
      };

      if (typeof onDecision !== 'function') {
        commit(null);
        return;
      }

      const payload = {
        decision,
        status: targetStatus,
        requestId: widget.requestId,
        widgetId: widget.id,
        actionType: widget.actionType,
        decidedAt: attemptDecidedAt,
        ...(decision === 'cancel' && (widget.allowRejectReason || reasonText) ? { reason: reasonText } : {}),
      };
      const candidateWidget = {
        ...widget,
        status: targetStatus,
        decidedAt: attemptDecidedAt,
        ...(decision === 'cancel' && (widget.allowRejectReason || reasonText) ? { reason: reasonText } : {}),
      };
      let outcome;
      try {
        outcome = onDecision(payload, candidateWidget);
      } catch {
        rollback();
        return;
      }
      if (outcome && typeof outcome.then === 'function') {
        outcome.then(
          (resolved) => {
            if (resolved && typeof resolved === 'object' && resolved.ok === false) {
              rollback();
            } else {
              commit(resolved);
            }
          },
          () => {
            rollback();
          },
        );
      } else if (outcome && typeof outcome === 'object' && outcome.ok === false) {
        rollback();
      } else {
        commit(outcome);
      }
    };
    approveBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); settle('approve', ev.detail > 0); });
    cancelBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); settle('cancel', ev.detail > 0); });
    receipt.appendChild(actionsRow);
    root.appendChild(receipt);
  }

  return { ok: true, element: root, widget, texts, ...(validated.warnings ? { warnings: validated.warnings } : {}) };
}
