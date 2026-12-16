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
  cancelled: '실행 취소됨',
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

export function sanitizeArtboardSvg(raw, budget = { count: 0 }) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawVb = typeof raw.viewBox === 'string' && raw.viewBox.length <= 256
    ? raw.viewBox.trim().replace(/\s+/g, ' ')
    : '0 0 360 240';
  let viewBox = '0 0 360 240';
  if (rawVb.length <= MAX_ARTBOARD_SVG_VIEWBOX_LEN && SAFE_VIEWBOX_RE.test(rawVb)) {
    const parts = rawVb.split(' ').map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      viewBox = rawVb;
    }
  }
  const rawChildren = Array.isArray(raw.children) ? raw.children : [];
  const children = [];
  for (const child of rawChildren) {
    if (budget.count >= MAX_ARTBOARD_SVG_NODES || (budget.visited || 0) >= MAX_ARTBOARD_SVG_VISITED) break;
    const cleanChild = sanitizeArtboardSvgNode(child, budget, 1);
    if (cleanChild) children.push(cleanChild);
  }
  if (!children.length) return null;
  return { viewBox, children };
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
    return { fill: 'var(--egd-primary-container)', stroke: 'var(--egd-primary)', strokeWidth: '2.5px' };
  }
  if (tone === 'good') {
    return { fill: 'var(--egd-success-bg)', stroke: 'var(--egd-success-ink, var(--egd-success))', strokeWidth: '2.5px' };
  }
  if (tone === 'warn') {
    return { fill: 'var(--egd-note-soft)', stroke: 'var(--egd-warning-ink, var(--egd-warning))', strokeWidth: '2.5px' };
  }
  if (tone === 'bad') {
    return { fill: 'var(--egd-danger-bg)', stroke: 'var(--egd-danger-ink, var(--egd-danger))', strokeWidth: '2.5px' };
  }
  return { fill: 'var(--egdv-well, var(--egd-surface))', stroke: 'var(--egd-on-surface-variant)', strokeWidth: '2.5px' };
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
    const variant = raw.variant === 'matrix' || raw.variant === 'quadrant' ? raw.variant : 'side-by-side';
    if (variant === 'matrix') {
      const columns = Array.isArray(raw.columns) ? raw.columns.slice(0, 12).map(c => cleanStr(safePrimitiveString(c), 40)).filter(Boolean).slice(0, 6) : [];
      const rows = Array.isArray(raw.rows) ? raw.rows.slice(0, 8).map(row => ({
        label: cleanStr(row?.label || '', 48),
        recommended: Boolean(row?.recommended),
        cells: Array.isArray(row?.cells)
          ? row.cells.slice(0, columns.length || 6).map(cell => ({
              text: cleanStr(typeof cell === 'string' ? cell : (cell?.text || ''), 64),
              tone: cleanTone(typeof cell === 'object' ? cell?.tone : 'neutral'),
            }))
          : [],
      })).filter(r => r.label) : [];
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
    // side-by-side
    const normSide = (side, fallbackHeading) => ({
      heading: cleanStr(side?.heading || fallbackHeading, 48),
      badge: cleanStr(side?.badge || '', 24),
      tone: cleanTone(side?.tone, 'neutral'),
      summary: cleanStr(side?.summary || '', 120),
      points: Array.isArray(side?.points) ? side.points.slice(0, 12).map(p => cleanStr(safePrimitiveString(p), 96)).filter(Boolean).slice(0, 6) : [],
    });
    const left = normSide(raw.left, '안 A');
    const right = normSide(raw.right, '안 B');
    if (left.points.length === 0 && right.points.length === 0 && !left.summary && !right.summary) {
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
        right,
        verdict: cleanStr(raw.verdict || '', 140),
        updatedAt: now,
      },
    };
  }

  if (widgetType === 'chart') {
    const variant = raw.variant === 'metrics' ? 'metrics' : 'bar';
    if (variant === 'metrics') {
      const items = Array.isArray(raw.items) ? raw.items.slice(0, 6).map(item => ({
        label: cleanStr(item?.label || '', 40),
        value: cleanStr(safePrimitiveString(item?.value ?? ''), 32),
        delta: cleanStr(item?.delta || '', 28),
        tone: cleanTone(item?.tone, 'neutral'),
      })).filter(i => i.label && i.value) : [];
      if (items.length < 1) {
        return { ok: false, error: '지표 위젯에는 최소 1개 이상의 수치 항목이 필요합니다.' };
      }
      return { ok: true, widget: { id, widgetType, variant, title, subtitle, items, updatedAt: now } };
    }
    const items = Array.isArray(raw.items) ? raw.items.slice(0, 8).map(item => ({
      label: cleanStr(item?.label || '', 48),
      value: Math.max(0, finiteNum(item?.value, 0)),
      valueText: cleanStr(item?.valueText || '', 32),
      caption: cleanStr(item?.caption || '', 72),
      tone: cleanTone(item?.tone, 'primary'),
      cardId: cleanStr(item?.cardId || '', 64),
    })).filter(i => i.label) : [];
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
        max: raw.max !== undefined ? Math.max(1, finiteNum(raw.max, 0)) : null,
        items,
        updatedAt: now,
      },
    };
  }

  if (widgetType === 'diagram') {
    const variant = raw.variant === 'timeline' || raw.variant === 'layers' || raw.variant === 'artboard'
      ? raw.variant
      : 'flow';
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
        cardId: cleanStr(item?.cardId || '', 64),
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
      })).filter(l => l.title) : [];
      if (layers.length < 1) return { ok: false, error: '계층 도식 위젯에는 최소 1개 이상의 계층이 필요합니다.' };
      return { ok: true, widget: { id, widgetType, variant, title, subtitle, layers, updatedAt: now } };
    }
    const nodes = Array.isArray(raw.nodes) ? raw.nodes.slice(0, 8).map((node, idx) => ({
      id: cleanStr(node?.id || `n-${idx + 1}`, 32),
      label: cleanStr(node?.label || '', 32),
      sublabel: cleanStr(node?.sublabel || '', 36),
      tone: cleanTone(node?.tone, 'neutral'),
      cardId: cleanStr(node?.cardId || '', 64),
    })).filter(n => n.label) : [];
    const nodeIds = new Set(nodes.map(n => n.id));
    const edges = Array.isArray(raw.edges) ? raw.edges.slice(0, 12).map(edge => ({
      from: cleanStr(edge?.from || '', 32),
      to: cleanStr(edge?.to || '', 32),
      label: cleanStr(edge?.label || '', 24),
    })).filter(e => nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to) : [];
    if (nodes.length < 2) return { ok: false, error: '흐름 도식 위젯에는 최소 2개 이상의 노드가 필요합니다.' };
    return { ok: true, widget: { id, widgetType, variant: 'flow', title, subtitle, nodes, edges, updatedAt: now } };
  }

  // approval (Philosophy #6 1st-person receipt)
  const actionType = Object.prototype.hasOwnProperty.call(APPROVAL_ACTION_BADGES, raw.actionType)
    ? raw.actionType
    : 'external-post';
  const status = ['pending', 'approved', 'cancelled'].includes(raw.status) ? raw.status : 'pending';
  const headline = cleanStr(raw.headline || raw.title || '', 100);
  const targetLabel = cleanStr(raw.targetLabel || '', 96);
  const previewLines = Array.isArray(raw.previewLines)
    ? raw.previewLines.slice(0, 12).map(l => cleanStr(safePrimitiveString(l), 140)).filter(Boolean).slice(0, 6)
    : [];
  if (!headline) {
    return { ok: false, error: '승인 위젯에는 실행할 작업 제목(headline)이 필요합니다.' };
  }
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
      approveLabel: cleanStr(raw.approveLabel || '승인하고 실행', 28),
      cancelLabel: cleanStr(raw.cancelLabel || '취소', 20),
      decidedAt: Number.isFinite(raw.decidedAt) ? raw.decidedAt : null,
      updatedAt: now,
    },
  };
}

/**
 * Starter presets when a person creates a visual widget directly from the Canvas Design Bar.
 */
export function buildStarterVisualWidget(type, { now = Date.now() } = {}) {
  const key = VISUAL_WIDGET_TYPES.includes(type) ? type : 'compare';
  if (key === 'compare') {
    return validateVisualWidgetSpec({
      widgetType: 'compare',
      variant: 'side-by-side',
      title: '대안 비교',
      left: { heading: '안 A · 즉시 적용', badge: '추천', tone: 'good', points: ['기존 흐름 유지', '작업 시간 단축'] },
      right: { heading: '안 B · 단계 전환', badge: '검토', tone: 'neutral', points: ['리스크 분산', '추가 조율 필요'] },
      verdict: '핵심 기준을 직접 수정해 의사결정을 정리하세요.',
    }, { now }).widget;
  }
  if (key === 'chart') {
    return validateVisualWidgetSpec({
      widgetType: 'chart',
      variant: 'bar',
      title: '핵심 지표 비교',
      unit: '%',
      max: 100,
      items: [
        { label: '완료율', value: 84, tone: 'good', caption: '이번 주 목표 대비' },
        { label: '검토 대기', value: 36, tone: 'warn', caption: '승인 필요 항목' },
        { label: '자동화 비중', value: 68, tone: 'primary', caption: '반복 작업 절감' },
      ],
    }, { now }).widget;
  }
  if (key === 'diagram') {
    return validateVisualWidgetSpec({
      widgetType: 'diagram',
      variant: 'flow',
      title: '업무 흐름도',
      nodes: [
        { id: 'in', label: '자료 수집', sublabel: '파일 · 웹', tone: 'neutral' },
        { id: 'proc', label: '검토 · 정리', sublabel: '에이전트 초안', tone: 'primary' },
        { id: 'out', label: '최종 승인', sublabel: '직접 확인', tone: 'good' },
      ],
      edges: [
        { from: 'in', to: 'proc', label: '원본 전달' },
        { from: 'proc', to: 'out', label: '검토 완료' },
      ],
    }, { now }).widget;
  }
  return validateVisualWidgetSpec({
    widgetType: 'approval',
    title: '외부 실행 승인',
    actionType: 'external-post',
    headline: '외부 공유 전 최종 확인',
    targetLabel: '담당자 공유 채널',
    previewLines: ['항목 1: 검토 완료된 산출물 첨부', '항목 2: 발송 후 취소 불가'],
    consequence: '승인 시 즉시 실행되며, 취소하면 아무 변경도 일어나지 않습니다.',
  }, { now }).widget;
}

function cancelledCopyForAction(actionType) {
  const key = String(actionType || '').trim().toLowerCase();
  if (key === 'send-email') return '발송을 취소했습니다. 메일은 전송되지 않았습니다.';
  if (key === 'delete') return '삭제를 취소했습니다. 기존 내용은 그대로 유지됩니다.';
  if (key === 'shared-write') return '저장을 취소했습니다. 공유 문서는 변경되지 않았습니다.';
  if (key === 'erp-save') return '전표 반영을 취소했습니다. ERP 기록은 그대로 유지됩니다.';
  return '취소되었습니다. 요청한 작업은 실행되지 않았습니다.';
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
  const { onDecision, onSpotlightCard } = callbacks || {};

  const root = el(doc, 'div', {
    className: 'egd-widget-body',
    data: {
      widgetType: widget.widgetType,
      widgetVariant: widget.variant,
      widgetId: widget.id,
      testid: `desk-widget-${widget.widgetType}`,
    },
  });

  let subtitleEl = null;
  if (widget.subtitle) {
    subtitleEl = el(doc, 'p', { className: 'egd-widget-subtitle', text: widget.subtitle });
    root.appendChild(subtitleEl);
  }

  if (widget.widgetType === 'compare') {
    if (widget.variant === 'matrix') {
      const wrap = el(doc, 'div', { className: 'egd-widget-matrix-wrap' });
      const table = el(doc, 'table', { className: 'egd-widget-matrix' });
      const thead = el(doc, 'thead');
      const hr = el(doc, 'tr');
      hr.appendChild(el(doc, 'th', { attrs: { scope: 'col' }, text: '항목' }));
      for (const col of widget.columns) {
        hr.appendChild(el(doc, 'th', { attrs: { scope: 'col' }, text: col }));
      }
      thead.appendChild(hr);
      table.appendChild(thead);

      const tbody = el(doc, 'tbody');
      for (const row of widget.rows) {
        const tr = el(doc, 'tr', {
          className: 'egd-widget-matrix-row',
          data: row.recommended ? { recommended: 'true' } : null,
        });
        tr.appendChild(el(doc, 'th', { attrs: { scope: 'row' }, className: 'egd-widget-matrix-label' }, [
          el(doc, 'span', { text: row.label }),
          row.recommended ? el(doc, 'span', { className: 'egd-widget-badge', text: '추천' }) : null,
        ]));
        for (const cell of row.cells) {
          tr.appendChild(el(doc, 'td', {
            className: 'egd-widget-matrix-cell',
            data: { tone: cell.tone },
            text: cell.text,
          }));
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      root.appendChild(wrap);
    } else if (widget.variant === 'quadrant') {
      const svg = svgEl(doc, 'svg', {
        class: 'egd-widget-quadrant-svg',
        viewBox: '0 0 360 220',
        role: 'img',
        'aria-label': `${widget.title} 2x2 사분면`,
      }, null, { width: '100%', height: 'auto', display: 'block', overflow: 'hidden' });
      const padL = 40;
      const padT = 18;
      const plotW = 298;
      const plotH = 172;
      svg.appendChild(svgEl(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 8, class: 'egd-widget-quad-bg' }, null, { fill: 'var(--egdv-well, var(--egd-surface))', stroke: 'var(--egdv-edge, var(--egd-outline))', strokeWidth: '1px' }));
      svg.appendChild(svgEl(doc, 'line', { x1: padL + plotW / 2, y1: padT, x2: padL + plotW / 2, y2: padT + plotH, class: 'egd-widget-quad-axis' }, null, { stroke: 'var(--egdv-edge, var(--egd-outline))', strokeDasharray: '4 4' }));
      svg.appendChild(svgEl(doc, 'line', { x1: padL, y1: padT + plotH / 2, x2: padL + plotW, y2: padT + plotH / 2, class: 'egd-widget-quad-axis' }, null, { stroke: 'var(--egdv-edge, var(--egd-outline))', strokeDasharray: '4 4' }));

      const cornerCoords = [
        [padL + 8, padT + 14],
        [padL + plotW - 8, padT + 14],
        [padL + 8, padT + plotH - 8],
        [padL + plotW - 8, padT + plotH - 8],
      ];
      widget.quadrants.forEach((qLabel, i) => {
        const [cx, cy] = cornerCoords[i];
        svg.appendChild(svgEl(doc, 'text', {
          x: cx,
          y: cy,
          'text-anchor': i % 2 === 1 ? 'end' : 'start',
          class: 'egd-widget-quad-corner',
        }, qLabel, { fill: 'color-mix(in srgb, var(--egd-on-surface) 74%, var(--egd-on-surface-variant))', fontSize: '10px', fontFamily: 'var(--egd-font)' }));
      });
      for (const pt of widget.points) {
        const px = Math.round(padL + (pt.x / 100) * plotW);
        const py = Math.round(padT + ((100 - pt.y) / 100) * plotH);
        const labelBelow = py < padT + 46;
        const lx = Math.max(padL + 36, Math.min(padL + plotW - 36, px));
        const ly = labelBelow ? py + 20 : py - 10;
        svg.appendChild(svgEl(doc, 'circle', { cx: px, cy: py, r: 6, class: 'egd-widget-quad-dot', 'data-tone': pt.tone }, null, { fill: toneFillVar(pt.tone) }));
        svg.appendChild(svgEl(doc, 'text', {
          x: lx,
          y: ly,
          'text-anchor': 'middle',
          class: 'egd-widget-quad-label',
        }, fitLabel(pt.label, 14), { fill: 'var(--egd-on-surface)', fontSize: '11px', fontWeight: '600', fontFamily: 'var(--egd-font)' }));
      }
      svg.appendChild(svgEl(doc, 'text', { x: padL + plotW / 2, y: 212, 'text-anchor': 'middle', class: 'egd-widget-quad-axis-label' }, widget.xLabel, { fill: 'var(--egd-on-surface-variant)', fontSize: '10px', fontFamily: 'var(--egd-font)' }));
      const yAxisGroup = svgEl(doc, 'g', {
        transform: `translate(18, ${padT + plotH / 2}) rotate(-90)`,
      });
      yAxisGroup.appendChild(svgEl(doc, 'text', {
        x: 0,
        y: 0,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: 'egd-widget-quad-axis-label',
      }, widget.yLabel, { fill: 'var(--egd-on-surface-variant)', fontSize: '10px', fontFamily: 'var(--egd-font)' }));
      svg.appendChild(yAxisGroup);
      root.appendChild(svg);
    } else {
      const grid = el(doc, 'div', { className: 'egd-widget-compare-grid' });
      const buildCol = (side, key) => {
        const col = el(doc, 'div', { className: 'egd-widget-compare-col', data: { side: key, tone: side.tone } });
        col.appendChild(el(doc, 'div', { className: 'egd-widget-compare-head' }, [
          el(doc, 'h4', { className: 'egd-widget-compare-heading', text: side.heading }),
          side.badge ? el(doc, 'span', { className: 'egd-widget-badge', text: side.badge }) : null,
        ]));
        if (side.summary) col.appendChild(el(doc, 'p', { className: 'egd-widget-compare-summary', text: side.summary }));
        if (side.points.length) {
          const ul = el(doc, 'ul', { className: 'egd-widget-compare-points' });
          for (const pt of side.points) ul.appendChild(el(doc, 'li', { text: pt }));
          col.appendChild(ul);
        }
        return col;
      };
      grid.appendChild(buildCol(widget.left, 'left'));
      grid.appendChild(buildCol(widget.right, 'right'));
      root.appendChild(grid);
      if (widget.verdict) {
        root.appendChild(el(doc, 'div', { className: 'egd-widget-compare-verdict', text: widget.verdict }));
      }
    }
  } else if (widget.widgetType === 'chart') {
    if (widget.variant === 'metrics') {
      const grid = el(doc, 'div', { className: 'egd-widget-metrics-grid' });
      for (const item of widget.items) {
        grid.appendChild(el(doc, 'div', { className: 'egd-widget-metric-tile', data: { tone: item.tone } }, [
          el(doc, 'span', { className: 'egd-widget-metric-label', text: item.label }),
          el(doc, 'strong', { className: 'egd-widget-metric-value', text: item.value }),
          item.delta ? el(doc, 'span', { className: 'egd-widget-metric-delta', text: item.delta }) : null,
        ]));
      }
      root.appendChild(grid);
    } else {
      const maxVal = Math.max(widget.max || 0, ...widget.items.map(i => i.value), 1);
      const list = el(doc, 'div', { className: 'egd-widget-bar-list', attrs: { role: 'list' } });
      for (const item of widget.items) {
        const pct = Math.max(0, Math.min(100, Math.round((item.value / maxVal) * 1000) / 10));
        const unitSuffix = widget.unit ? (widget.unit === '%' ? '%' : ` ${widget.unit}`) : '';
        const valText = item.valueText || `${item.value}${unitSuffix}`;
        const clickable = Boolean(item.cardId && typeof onSpotlightCard === 'function');
        const row = el(doc, 'div', {
          className: 'egd-widget-bar-row',
          attrs: clickable ? { role: 'button', tabindex: '0' } : { role: 'listitem' },
          data: { tone: item.tone, ...(clickable ? { clickable: 'true' } : {}) },
        });
        row.appendChild(el(doc, 'div', { className: 'egd-widget-bar-head' }, [
          el(doc, 'span', { className: 'egd-widget-bar-label', text: item.label }),
          el(doc, 'span', { className: 'egd-widget-bar-value', text: valText }),
        ]));
        // Use HTML track/fill bars (100% @namespace xhtml compliant across Gecko Light/Dark themes).
        const track = el(doc, 'div', {
          className: 'egd-widget-bar-track',
          attrs: {
            role: 'progressbar',
            'aria-label': `${item.label}: ${valText}`,
            'aria-valuenow': String(item.value),
            'aria-valuemin': '0',
            'aria-valuemax': String(maxVal),
          },
        });
        const fill = el(doc, 'div', {
          className: 'egd-widget-bar-fill',
          data: { tone: item.tone },
        });
        if (fill.style) fill.style.width = `${pct}%`;
        track.appendChild(fill);
        row.appendChild(track);
        if (item.caption) row.appendChild(el(doc, 'div', { className: 'egd-widget-bar-caption', text: item.caption }));
        if (clickable) {
          row.addEventListener('click', () => onSpotlightCard(item.cardId));
          row.addEventListener('keydown', (ev) => {
            if (ev.isComposing || ev.keyCode === 229 || ev.which === 229) return;
            if (ev.key === 'Enter' || ev.key === ' ') {
              ev.preventDefault?.();
              onSpotlightCard(item.cardId);
            }
          });
        }
        list.appendChild(row);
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
        structuralNodes.push([stage, {
          flex: '1 1 0',
          'min-height': widget.panels.length ? '0' : '160px',
          padding: '8px',
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'center',
          overflow: 'hidden',
          'box-sizing': 'border-box',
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
            data: { tone: panel.tone, testid: 'artboard-panel' },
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
              const ruleKeyEl = el(doc, 'span', { className: 'egd-artboard-rule-k', text: rule.key });
              const ruleValEl = el(doc, 'span', { className: 'egd-artboard-rule-v', text: rule.value });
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
      for (const item of widget.items) {
        const li = el(doc, 'li', { className: 'egd-widget-timeline-item', data: { status: item.status } });
        li.appendChild(el(doc, 'span', {
          className: 'egd-widget-timeline-dot',
          attrs: { 'aria-label': TIMELINE_STATUS_LABELS[item.status] || item.status },
        }));
        const body = el(doc, 'div', { className: 'egd-widget-timeline-body' });
        if (item.time) body.appendChild(el(doc, 'span', { className: 'egd-widget-timeline-time', text: item.time }));
        body.appendChild(el(doc, 'div', { className: 'egd-widget-timeline-title', text: item.title }));
        if (item.detail) body.appendChild(el(doc, 'p', { className: 'egd-widget-timeline-detail', text: item.detail }));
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
      const stack = el(doc, 'div', { className: 'egd-widget-layers' });
      for (const layer of widget.layers) {
        const band = el(doc, 'div', { className: 'egd-widget-layer-band', data: { tone: layer.tone } });
        band.appendChild(el(doc, 'div', { className: 'egd-widget-layer-title', text: layer.title }));
        if (layer.items.length) {
          const chips = el(doc, 'div', { className: 'egd-widget-layer-chips' });
          for (const chip of layer.items) chips.appendChild(el(doc, 'span', { className: 'egd-widget-layer-chip', text: chip }));
          band.appendChild(chips);
        }
        stack.appendChild(band);
      }
      root.appendChild(stack);
    } else {
      const count = widget.nodes.length;
      const cols = Math.min(4, count);
      const rows = Math.ceil(count / cols);
      const boxW = 114;
      const boxH = 56;
      const gapX = 62;
      const gapY = 44;
      const pad = 16;
      const svgW = pad * 2 + cols * boxW + (cols - 1) * gapX;
      const svgH = pad * 2 + rows * boxH + (rows - 1) * gapY;
      const svg = svgEl(doc, 'svg', {
        class: 'egd-widget-flow-svg',
        viewBox: `0 0 ${svgW} ${svgH}`,
        role: 'img',
        'aria-label': `${widget.title} 흐름 도식`,
      }, null, { width: '100%', height: 'auto', display: 'block' });
      const coords = new Map();
      widget.nodes.forEach((node, idx) => {
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        const x = pad + col * (boxW + gapX);
        const y = pad + row * (boxH + gapY);
        coords.set(node.id, { x, y, cx: x + boxW / 2, cy: y + boxH / 2 });
      });

      for (const edge of widget.edges) {
        const a = coords.get(edge.from);
        const b = coords.get(edge.to);
        if (!a || !b) continue;
        const sameRow = a.y === b.y;
        const x1 = sameRow ? (a.cx <= b.cx ? a.x + boxW : a.x) : a.cx;
        const y1 = sameRow ? a.cy : (a.cy <= b.cy ? a.y + boxH : a.y);
        const x2 = sameRow ? (a.cx <= b.cx ? b.x - 2 : b.x + boxW + 2) : b.cx;
        const y2 = sameRow ? b.cy : (a.cy <= b.cy ? b.y - 2 : b.y + boxH + 2);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        svg.appendChild(svgEl(doc, 'path', {
          class: 'egd-widget-flow-edge',
          d: `M ${x1} ${y1} Q ${mx} ${sameRow ? my : (y1 + y2) / 2} ${x2} ${y2}`,
          fill: 'none',
        }, null, { fill: 'none', stroke: 'var(--egd-on-surface-variant)', strokeWidth: '1.8px', strokeLinecap: 'round' }));
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const backX = x2 - Math.cos(angle) * 8;
        const backY = y2 - Math.sin(angle) * 8;
        const wx = -Math.sin(angle) * 4;
        const wy = Math.cos(angle) * 4;
        svg.appendChild(svgEl(doc, 'polygon', {
          class: 'egd-widget-flow-arrow',
          points: `${x2},${y2} ${Math.round(backX + wx)},${Math.round(backY + wy)} ${Math.round(backX - wx)},${Math.round(backY - wy)}`,
        }, null, { fill: 'var(--egd-on-surface-variant)' }));
        if (edge.label) {
          svg.appendChild(svgEl(doc, 'text', {
            x: mx,
            y: my - 9,
            'text-anchor': 'middle',
            class: 'egd-widget-flow-edge-label',
          }, fitLabel(edge.label, 12), { fill: 'var(--egd-on-surface)', fontSize: '10.5px', fontWeight: '600', fontFamily: 'var(--egd-font)' }));
        }
      }

      for (const node of widget.nodes) {
        const pos = coords.get(node.id);
        const g = svgEl(doc, 'g', { class: 'egd-widget-flow-node', 'data-tone': node.tone });
        g.appendChild(svgEl(doc, 'rect', { x: pos.x, y: pos.y, width: boxW, height: boxH, rx: 10, class: 'egd-widget-flow-box', 'vector-effect': 'non-scaling-stroke' }, null, nodeBoxStyle(node.tone)));
        g.appendChild(svgEl(doc, 'text', {
          x: pos.cx,
          y: node.sublabel ? pos.cy - 4 : pos.cy + 4,
          'text-anchor': 'middle',
          class: 'egd-widget-flow-label',
        }, fitLabel(node.label, 12), { fill: 'var(--egd-on-surface)', fontSize: '12px', fontWeight: '700', fontFamily: 'var(--egd-font)' }));
        if (node.sublabel) {
          g.appendChild(svgEl(doc, 'text', {
            x: pos.cx,
            y: pos.cy + 14,
            'text-anchor': 'middle',
            class: 'egd-widget-flow-sublabel',
          }, fitLabel(node.sublabel, 14), { fill: 'var(--egd-on-surface)', fontSize: '11px', fontWeight: '600', fontFamily: 'var(--egd-font)' }));
        }
        if (node.cardId && typeof onSpotlightCard === 'function') {
          g.addEventListener('click', () => onSpotlightCard(node.cardId));
        }
        svg.appendChild(g);
      }
      root.appendChild(svg);
    }
  } else {
    // approval (Philosophy #6 1st-person receipt)
    let status = widget.status;
    const receipt = el(doc, 'div', {
      className: 'egd-widget-approval',
      data: {
        actionType: widget.actionType,
        status,
        requestId: widget.requestId,
        testid: 'wgt-approval-receipt',
      },
    });
    const statusBadge = el(doc, 'span', {
      className: 'egd-widget-approval-status',
      data: { testid: 'wgt-approval-status' },
      text: APPROVAL_STATUS_LABELS[status] || '승인 대기',
    });
    receipt.appendChild(el(doc, 'div', { className: 'egd-widget-approval-head' }, [
      el(doc, 'span', { className: 'egd-widget-approval-kind', text: APPROVAL_ACTION_BADGES[widget.actionType] || '외부 실행 확인' }),
      statusBadge,
    ]));
    receipt.appendChild(el(doc, 'h4', { className: 'egd-widget-approval-headline', text: widget.headline }));
    receipt.appendChild(el(doc, 'div', { className: 'egd-widget-approval-target', text: `대상: ${widget.targetLabel}` }));
    if (widget.previewLines.length) {
      const previewBox = el(doc, 'div', { className: 'egd-widget-approval-preview' });
      for (const line of widget.previewLines) {
        previewBox.appendChild(el(doc, 'div', { className: 'egd-widget-approval-line', text: line }));
      }
      receipt.appendChild(previewBox);
    }

    const consequenceFor = (s) => (
      s === 'approved'
        ? '승인되었습니다. 요청한 작업 실행을 시작했습니다.'
        : s === 'cancelled'
          ? cancelledCopyForAction(widget.actionType)
          : widget.consequence
    );
    const consequenceEl = el(doc, 'p', {
      className: 'egd-widget-approval-consequence',
      data: { testid: 'wgt-approval-consequence' },
      text: consequenceFor(status),
    });
    if (!consequenceEl.textContent) consequenceEl.hidden = true;
    receipt.appendChild(consequenceEl);

    const approveBtn = el(doc, 'button', {
      className: 'egd-widget-approval-approve',
      attrs: { type: 'button', ...(status !== 'pending' ? { disabled: '' } : {}) },
      data: {
        testid: 'wgt-approval-approve',
        ...(status === 'approved' ? { chosen: 'true' } : {}),
      },
      text: status === 'approved' ? '✓ 승인 완료됨' : widget.approveLabel,
    });
    if (status === 'cancelled') approveBtn.hidden = true;
    const cancelBtn = el(doc, 'button', {
      className: 'egd-widget-approval-cancel',
      attrs: { type: 'button', ...(status !== 'pending' ? { disabled: '' } : {}) },
      data: {
        testid: 'wgt-approval-cancel',
        ...(status === 'cancelled' ? { chosen: 'true' } : {}),
      },
      text: status === 'cancelled' ? '실행 취소됨' : widget.cancelLabel,
    });
    if (status === 'approved') cancelBtn.hidden = true;
    const actionsRow = el(doc, 'div', {
      className: 'egd-widget-approval-actions',
      data: { settled: status !== 'pending' ? 'true' : 'false' },
    }, [approveBtn, cancelBtn]);

    const settle = (decision) => {
      if (status !== 'pending') return;
      status = decision === 'approve' ? 'approved' : 'cancelled';
      widget.status = status;
      widget.decidedAt = Date.now();
      receipt.setAttribute('data-status', status);
      statusBadge.textContent = APPROVAL_STATUS_LABELS[status];
      consequenceEl.textContent = consequenceFor(status);
      consequenceEl.hidden = false;
      approveBtn.disabled = true;
      cancelBtn.disabled = true;
      approveBtn.setAttribute('disabled', '');
      cancelBtn.setAttribute('disabled', '');
      actionsRow.setAttribute('data-settled', 'true');
      if (status === 'approved') {
        approveBtn.textContent = '✓ 승인 완료됨';
        approveBtn.setAttribute('data-chosen', 'true');
        cancelBtn.hidden = true;
      } else {
        cancelBtn.textContent = '실행 취소됨';
        cancelBtn.setAttribute('data-chosen', 'true');
        approveBtn.hidden = true;
      }
      if (typeof onDecision === 'function') {
        try {
          onDecision({
            decision,
            status,
            requestId: widget.requestId,
            widgetId: widget.id,
            actionType: widget.actionType,
            decidedAt: widget.decidedAt,
          }, widget);
        } catch {}
      }
    };
    approveBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); settle('approve'); });
    cancelBtn.addEventListener('click', (ev) => { ev.stopPropagation?.(); settle('cancel'); });
    receipt.appendChild(actionsRow);
    root.appendChild(receipt);
  }

  return { ok: true, element: root, widget, ...(validated.warnings ? { warnings: validated.warnings } : {}) };
}
