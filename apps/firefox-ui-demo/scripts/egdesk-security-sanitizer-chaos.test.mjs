// 임시 이름(승인 대기): Round 20261216 Security Fuzzing, Redaction Boundary & Mid-Interaction Chaos Regression Suite
// Covers:
//   Target A: EGDeskVisualWidgets.sys.mjs (Artboard SVG & Visual Widget Sanitizer)
//   Target B: EGDeskRecordingTimelineCore.sys.mjs, EGDeskTextSanitizer.sys.mjs, helper/egdesk-mcp-core.mjs
//   Target C: EGDeskSurfaceState.sys.mjs & EGDeskCardChromeLayer.sys.mjs (mid-drag/resize detach, dup IDs, corrupt state)

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  sanitizeArtboardSvg,
  validateVisualWidgetSpec,
  renderVisualWidget,
} from '../overlay/resources/EGDeskVisualWidgets.sys.mjs';

import {
  REDACTED_VALUE,
  sanitizeText as sanitizeTimelineText,
  sanitizeUrl as sanitizeTimelineUrl,
  sanitizeHeaders,
  createLineRedactionBuffer,
  isSensitiveElementInfo,
  describeTouchedElement,
  buildConsoleEventData,
  buildJsErrorEventData,
  buildTimelineEntry,
} from '../overlay/resources/EGDeskRecordingTimelineCore.sys.mjs';

import {
  redactSensitiveText,
  redactLocalPathsInSnippet,
  sanitizeChatDropText,
  sanitizeChatDropUrl,
} from '../overlay/resources/EGDeskTextSanitizer.sys.mjs';

import {
  sanitizeGuidanceText,
  redactLegacyToolPayload,
} from '../helper/egdesk-mcp-core.mjs';

import {
  fitSurfaceCamera,
  placeCanvasView,
  placeBesideOpener,
  revealRectPan,
  pairedRevealCamera,
  boardRegionRect,
  minimapBox,
  minimapBoardRegions,
  normalizeCanvasLabelText,
  restoreCanvasShape,
  ownedProjectionMembers,
  missingProjectionMembers,
  remapMemberReferences,
  recoverDeskSnapshot,
  planBoardProjection,
  snapshotBoardProjection,
} from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';

// ── Helpers ────────────────────────────────────────────────────────────────

function makeWidgetDoc(chromeIds = []) {
  const mk = (tag, ns = null) => {
    const attrs = new Map();
    const node = {
      tagName: tag,
      namespaceURI: ns,
      className: '',
      textContent: '',
      attrs,
      style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } },
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      hasAttribute(k) { return attrs.has(k); },
      appendChild(child) { node.children.push(child); return child; },
      addEventListener() {},
    };
    return node;
  };
  const root = mk('html');
  for (const id of chromeIds) {
    const el = mk('div');
    el.setAttribute('id', id);
    root.appendChild(el);
  }
  const allNodes = (n, out = []) => {
    out.push(n);
    for (const c of n.children) allNodes(c, out);
    return out;
  };
  return {
    documentElement: root,
    createElement: (t) => mk(t),
    createElementNS: (ns, t) => mk(t, ns),
    querySelector: (sel) => {
      const m = /^\[id\^="([^"]+)"\]$/.exec(sel);
      if (!m) return null;
      return allNodes(root).find((n) => (n.getAttribute('id') || '').startsWith(m[1])) || null;
    },
    collectAll: (node) => allNodes(node),
  };
}

function createChaosChromeDom() {
  const byId = new Map();
  const winListeners = new Map();

  function matchesSimple(node, sel) {
    const s = sel.trim();
    if (!s || !node) return false;
    if (s.startsWith(':scope > ')) return matchesSimple(node, s.slice(9));
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!matchesSimple(node, parts[parts.length - 1])) return false;
      let cur = node.parentNode;
      for (let i = parts.length - 2; i >= 0; i -= 1) {
        while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
        if (!cur) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    if (s.startsWith('#')) return node.id === s.slice(1);
    if (s.startsWith('.')) return node.classList.contains(s.slice(1));
    const attrMatch = s.match(/^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/);
    if (attrMatch) {
      const val = node.getAttribute(attrMatch[1]);
      return attrMatch[2] === undefined ? val !== null : val === attrMatch[2];
    }
    return node.tagName.toLowerCase() === s.toLowerCase();
  }

  function matchesAny(node, selector) {
    return String(selector || '').split(',').map(s => s.trim()).filter(Boolean).some(part => matchesSimple(node, part));
  }

  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.style = {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
      };
      this.hidden = false;
      this.textContent = '';
      this.title = '';
      this.listeners = new Map();
      this.captureListeners = new Map();
      this._id = '';
      this._classes = new Set();
      const self = this;
      this.classList = {
        add(...names) { for (const n of names) if (n) self._classes.add(n); },
        remove(...names) { for (const n of names) self._classes.delete(n); },
        contains(n) { return self._classes.has(n); },
        toggle(n, force) {
          const on = force === undefined ? !self._classes.has(n) : !!force;
          if (on) self._classes.add(n);
          else self._classes.delete(n);
          return on;
        },
      };
    }
    get parentElement() { return this.parentNode; }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get id() { return this._id; }
    set id(v) {
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
      this._id = String(v || '');
      if (this._id && !byId.has(this._id)) byId.set(this._id, this);
    }
    get className() { return [...this._classes].join(' '); }
    set className(v) { this._classes = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
    get offsetLeft() { return Number.parseFloat(this.style.left) || 0; }
    get offsetTop() { return Number.parseFloat(this.style.top) || 0; }
    get offsetWidth() { return Number.parseFloat(this.style.width) || 360; }
    get offsetHeight() { return Number.parseFloat(this.style.height) || 280; }
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left) || 0;
      const top = Number.parseFloat(this.style.top) || 0;
      const width = Number.parseFloat(this.style.width) || 360;
      const height = Number.parseFloat(this.style.height) || 280;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }
    setAttribute(k, v) {
      const str = String(v);
      this.attrs.set(k, str);
      if (k === 'id') this.id = str;
      if (k === 'class') this.className = str;
      if (k === 'title') this.title = str;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        this.dataset[camel] = str;
      }
    }
    getAttribute(k) {
      if (k === 'id') return this.id || null;
      if (k === 'class') return this.className;
      if (k === 'title') return this.title || this.attrs.get('title') || null;
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) {
      this.attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete this.dataset[camel];
      }
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      if (child) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
      if (this._id && byId.get(this._id) === this) byId.delete(this._id);
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (matchesAny(cur, selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    querySelectorAll(selector) {
      const out = [];
      const directOnly = String(selector).trim().startsWith(':scope > ');
      const walk = (node) => {
        for (const c of node.children) {
          if (matchesAny(c, selector)) out.push(c);
          if (!directOnly) walk(c);
        }
      };
      walk(this);
      return out;
    }
    addEventListener(type, fn, capture = false) {
      const bag = capture ? this.captureListeners : this.listeners;
      if (!bag.has(type)) bag.set(type, new Set());
      bag.get(type).add(fn);
    }
    removeEventListener(type, fn, capture = false) {
      (capture ? this.captureListeners : this.listeners).get(type)?.delete(fn);
    }
    dispatch(type, init = {}) {
      let stopped = false;
      const ev = {
        type,
        button: 0,
        clientX: 0,
        clientY: 0,
        target: this,
        currentTarget: this,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
        ...init,
      };
      const pathNodes = [];
      let cur = this;
      while (cur) { pathNodes.push(cur); cur = cur.parentNode; }
      for (let i = pathNodes.length - 1; i >= 0 && !stopped; i -= 1) {
        ev.currentTarget = pathNodes[i];
        for (const fn of [...(pathNodes[i].captureListeners.get(type) || [])]) fn(ev);
      }
      for (let i = 0; i < pathNodes.length && !stopped; i += 1) {
        ev.currentTarget = pathNodes[i];
        for (const fn of [...(pathNodes[i].listeners.get(type) || [])]) fn(ev);
      }
      return ev;
    }
  }

  const doc = {
    documentElement: null,
    createElement: (tag) => new MiniEl(tag),
    getElementById: (id) => byId.get(id) || null,
  };
  doc.documentElement = new MiniEl('html');
  doc.documentElement.classList.add('egd-design-virtual');

  const viewport = doc.createElement('div');
  viewport.id = 'egd-canvas-viewport';
  viewport.style.left = '0px';
  viewport.style.top = '0px';
  viewport.style.width = '1280px';
  viewport.style.height = '720px';
  const layer = doc.createElement('div');
  layer.id = 'egd-canvas-layer';
  layer.style.transform = 'translate(0px, 0px) scale(1)';
  viewport.appendChild(layer);
  doc.documentElement.appendChild(viewport);

  let rafSeq = 1;
  const rafQueue = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle: (el) => ({
      minWidth: '320px',
      minHeight: '250px',
      width: el?.style?.width || '360px',
      height: el?.style?.height || '280px',
      left: el?.style?.left || '0px',
      top: el?.style?.top || '0px',
      zIndex: el?.style?.zIndex || '1',
    }),
    requestAnimationFrame(fn) { const id = rafSeq++; rafQueue.set(id, fn); return id; },
    cancelAnimationFrame(id) { rafQueue.delete(id); },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatch(type, ev = {}) {
      for (const fn of [...(winListeners.get(type) || [])]) fn(ev);
    },
  };

  function makeCard(id, { left = 100, top = 100, width = 360, height = 280, title = 'Card' } = {}) {
    const card = doc.createElement('div');
    card.id = id;
    card.className = 'egd-canvas-card egd-memo-card';
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    card.style.height = `${height}px`;
    card.style.zIndex = '5';
    const header = doc.createElement('div');
    header.className = 'egd-card-header';
    const t = doc.createElement('span');
    t.className = 'egd-card-title';
    t.textContent = title;
    header.appendChild(t);
    card.appendChild(header);
    layer.appendChild(card);
    return card;
  }

  return { doc, win, viewport, layer, makeCard };
}

// ── TARGET A: Artboard SVG & Visual Widget Sanitizer ───────────────────────

test('Target A1: rejects disallowed & mixed-case SVG tags/attrs, prototype pollution, and url(#...) bypasses', () => {
  const pollutedInput = JSON.parse(JSON.stringify({
    viewBox: '0 0 320 200',
    children: [
      { tag: 'script', attrs: { x: 1 } },
      { tag: 'SCRIPT', attrs: { x: 1 } },
      { tag: 'foreignObject', children: [{ tag: 'rect', attrs: { width: 10, height: 10 } }] },
      { tag: 'ForeignObject' },
      { tag: 'use', attrs: { href: '#x' } },
      { tag: 'animate', attrs: { attributeName: 'x' } },
      { tag: 'set' },
      { tag: 'image', attrs: { href: 'https://evil.example/a.png' } },
      { tag: 'feImage' },
      { tag: 'a', attrs: { href: 'javascript:alert(1)' } },
      { tag: 'iframe' },
      { tag: 'style', text: 'body{display:none}' },
      {
        tag: 'rect',
        attrs: {
          x: 10,
          y: 20,
          width: 80,
          height: 40,
          OnClick: 'alert(1)',
          ONLOAD: 'alert(2)',
          HREF: 'javascript:alert(1)',
          'XLINK:HREF': 'javascript:alert(1)',
          Style: 'fill:url(https://evil.example/x)',
          'xmlns:xlink': 'http://www.w3.org/1999/xlink',
          xmlns: 'http://www.w3.org/2000/svg',
          fill: 'var(--egd-primary)',
        },
      },
    ],
  }));
  // Inject real own "__proto__" property via JSON.parse
  const withProto = JSON.parse(
    '{"children":[{"tag":"rect","attrs":{"__proto__":{"egdPolluted":true},"constructor":"bad","prototype":"bad","toString":"bad","width":"50"}}]}',
  );

  const clean = sanitizeArtboardSvg(pollutedInput);
  assert.ok(clean);
  assert.equal(clean.children.length, 1);
  assert.deepEqual(Object.keys(clean.children[0].attrs).sort(), ['fill', 'height', 'width', 'x', 'y']);

  const cleanProto = sanitizeArtboardSvg(withProto);
  assert.equal(({}).egdPolluted, undefined, 'Object.prototype must not be polluted');
  assert.equal(Object.hasOwn(cleanProto.children[0].attrs, '__proto__'), false);
  assert.equal(Object.hasOwn(cleanProto.children[0].attrs, 'constructor'), false);
  assert.equal(cleanProto.children[0].attrs.width, '50');

  // url(#...) bypass vectors
  const badUrls = [
    'url( #g1 )',
    'url("#g1")',
    "url('#g1')",
    'url(https://evil.example/#g1)',
    'url(data:image/svg+xml,<svg/>)',
    'url(#\\67 1)',
    'url(#foo); background: red',
    'url(#a.*b)',
    'var(--evil-color)',
    'var(--egd-primary, red)',
    '#ff0000',
  ];
  for (const val of badUrls) {
    const out = sanitizeArtboardSvg({
      children: [{ tag: 'rect', attrs: { fill: val, 'marker-end': val, id: 'foo);bad' } }],
    });
    assert.equal(out.children[0].attrs.fill, undefined, `must reject fill=${val}`);
    assert.equal(out.children[0].attrs['marker-end'], undefined, `must reject marker-end=${val}`);
    assert.equal(out.children[0].attrs.id, undefined, 'must reject unsafe id');
  }

  // Cross-panel ID isolation & Chrome DOM ID non-collision
  const doc = makeWidgetDoc(['egd-desk-rail', 'egd-canvas-layer']);
  const rendered = renderVisualWidget(doc, {
    widgetType: 'diagram',
    variant: 'artboard',
    title: 'ID 격리 검증',
    svg: {
      children: [
        { tag: 'defs', children: [{ tag: 'linearGradient', attrs: { id: 'egd-desk-rail' } }] },
        { tag: 'rect', attrs: { width: 50, height: 50, fill: 'url(#egd-desk-rail)' } },
        { tag: 'rect', attrs: { width: 50, height: 50, fill: 'url(#egd-canvas-layer)' } },
      ],
    },
    panels: [
      {
        title: '패널 1',
        svg: {
          children: [
            { tag: 'defs', children: [{ tag: 'linearGradient', attrs: { id: 'p1grad' } }] },
            { tag: 'rect', attrs: { width: 20, height: 20, fill: 'url(#p1grad)' } },
          ],
        },
      },
      {
        title: '패널 2',
        svg: {
          children: [
            { tag: 'rect', attrs: { width: 20, height: 20, fill: 'url(#p1grad)' } },
          ],
        },
      },
    ],
  });
  assert.equal(rendered.ok, true);
  assert.ok(rendered.warnings?.some(w => w.code === 'unresolved-ref' && w.value === 'url(#egd-canvas-layer)'));
  assert.ok(rendered.warnings?.some(w => w.code === 'unresolved-ref' && w.where === 'panels[1].svg'));
  const allDomNodes = doc.collectAll(rendered.element);
  const domIds = allDomNodes.map(n => n.getAttribute('id')).filter(Boolean);
  assert.equal(domIds.includes('egd-desk-rail'), false, 'artboard id must be scoped and never collide with chrome id');
  assert.ok(domIds.some(id => id.endsWith('-egd-desk-rail') && id.startsWith('egdab')));
});

test('Target A2: DoS budgets, circular trees, huge numeric attrs/viewBox, and null-proto/Symbol coercion safety', () => {
  // Depth > 8 cap
  let deep = { tag: 'rect', attrs: { width: 10, height: 10 } };
  for (let i = 0; i < 15; i += 1) deep = { tag: 'g', children: [deep] };
  const deepClean = sanitizeArtboardSvg({ children: [deep] });
  let depth = 0;
  let cur = deepClean.children[0];
  while (cur) { depth += 1; cur = cur.children?.[0]; }
  assert.ok(depth <= 8, `depth ${depth} must not exceed 8`);

  // Circular reference terminates cleanly within node/depth budget
  const cyclic = { tag: 'g', children: [] };
  cyclic.children.push(cyclic);
  const cycClean = sanitizeArtboardSvg({ children: [cyclic] });
  assert.ok(cycClean);

  // >240 nodes across multiple panels share a single 240-node widget budget
  const many = () => ({ children: Array.from({ length: 120 }, () => ({ tag: 'rect', attrs: { width: 5, height: 5 } })) });
  const multi = validateVisualWidgetSpec({
    widgetType: 'diagram',
    variant: 'artboard',
    svg: many(),
    panels: [{ title: 'P1', svg: many() }, { title: 'P2', svg: many() }],
  });
  assert.equal(multi.ok, true);
  const countNodes = (svg) => {
    if (!svg?.children) return 0;
    let total = 0;
    const walk = (arr) => { for (const n of arr) { total += 1; if (n.children) walk(n.children); } };
    walk(svg.children);
    return total;
  };
  const totalNodes = countNodes(multi.widget.svg) + multi.widget.panels.reduce((s, p) => s + countNodes(p.svg), 0);
  assert.equal(totalNodes, 240, 'shared artboard budget must cap total nodes across svg + panels at 240');

  // Huge 100KB numeric attr & 100KB viewBox rejected
  const hugeNum = sanitizeArtboardSvg({
    viewBox: `0 0 ${'9'.repeat(100000)} 100`,
    children: [{ tag: 'rect', attrs: { width: '9'.repeat(100000), height: '20' } }],
  });
  assert.equal(hugeNum.viewBox, '0 0 360 240', 'huge viewBox must fall back');
  assert.equal(hugeNum.children[0].attrs.width, undefined, 'huge numeric attr must be rejected');
  assert.equal(hugeNum.children[0].attrs.height, '20');

  // 100,000 invalid <script> nodes bounded by visited budget
  const t0 = performance.now();
  const floodInvalid = sanitizeArtboardSvg({
    children: Array.from({ length: 100000 }, () => ({ tag: 'script' })),
  });
  assert.equal(floodInvalid, null);
  assert.ok(performance.now() - t0 < 100, 'invalid-node flood must be bounded by visited cap');

  // Non-primitive / null-proto / throwing toString / Symbol values NEVER throw
  const nullProto = Object.create(null);
  const throwingObj = { toString() { throw new Error('boom'); }, valueOf() { throw new Error('boom'); } };
  assert.doesNotThrow(() => sanitizeArtboardSvg({
    children: [{ tag: 'rect', attrs: { x: nullProto, fill: throwingObj, y: Symbol('y'), width: 12 } }],
  }));
  assert.equal(validateVisualWidgetSpec({ widgetType: nullProto }).ok, false);
  assert.equal(validateVisualWidgetSpec({ widgetType: throwingObj }).ok, false);
  assert.doesNotThrow(() => validateVisualWidgetSpec({
    widgetType: 'compare',
    variant: 'matrix',
    columns: [nullProto, 'Col A'],
    rows: [{ label: 'R1', cells: [nullProto] }],
  }));
  assert.doesNotThrow(() => validateVisualWidgetSpec({
    widgetType: 'chart',
    variant: 'bar',
    items: [{ label: 'CPU', value: Symbol('bad') }],
  }));
  assert.doesNotThrow(() => validateVisualWidgetSpec({
    widgetType: 'chart',
    variant: 'metrics',
    items: [{ label: 'Latency', value: nullProto }],
  }));
  assert.doesNotThrow(() => validateVisualWidgetSpec({
    widgetType: 'approval',
    headline: 'Test',
    previewLines: [nullProto, throwingObj, 'Safe line'],
  }));
});

// ── TARGET B: Recording Timeline, TextSanitizer & MCP Redaction ────────────

test('Target B1: Timeline sanitizeText/sanitizeUrl prevent malformed-URL stack overflow and redact wrapped/data/CLI/PEM smuggling', () => {
  // Previously triggered RangeError: Maximum call stack size exceeded!
  const malformed1 = sanitizeTimelineText('See https://example.com:PORT/v1?token=secret123#frag');
  assert.equal(malformed1.redacted, true);
  assert.equal(malformed1.text, 'See https://example.com:PORT/v1');
  assert.doesNotMatch(malformed1.text, /secret123|frag/);

  const malformed2 = sanitizeTimelineText('err https://user:supersecret@host:badport/path?api_key=xyz');
  assert.equal(malformed2.redacted, true);
  assert.equal(malformed2.text, 'err https://host:badport/path');
  assert.doesNotMatch(malformed2.text, /supersecret|user|xyz/);

  const malformedDirect = sanitizeTimelineUrl('https://user:mysecret@host:badport/path?token=abc#hash');
  assert.equal(malformedDirect.queryRedacted, true);
  assert.doesNotMatch(malformedDirect.url, /mysecret|abc|hash/);

  // Deeply nested wrapped schemes bounded without recursion blowup
  const nestedWrap = `${'blob:'.repeat(30)}https://user:secret@example.com/p?t=1`;
  assert.doesNotThrow(() => sanitizeTimelineUrl(nestedWrap));

  // view-source:data: & view-source:https://user:pass@ & jar:https://user:pass@ & embedded data:
  const vsData = sanitizeTimelineUrl('view-source:data:text/html,TOPSECRET_PAYLOAD');
  assert.equal(vsData.url, `view-source:data:text/html,${REDACTED_VALUE}`);
  assert.doesNotMatch(vsData.url, /TOPSECRET_PAYLOAD/);

  const vsHttps = sanitizeTimelineUrl('view-source:https://admin:topsecret@example.com/a?token=1');
  assert.equal(vsHttps.url, 'view-source:https://example.com/a');
  assert.equal(vsHttps.queryRedacted, true);

  const jarHttps = sanitizeTimelineUrl('jar:https://admin:topsecret@example.com/app.jar!/x?k=1');
  assert.equal(jarHttps.url, 'jar:https://example.com/app.jar!/x');

  const dataInText = sanitizeTimelineText('loaded data:text/plain,my-short-secret done');
  assert.equal(dataInText.redacted, true);
  assert.equal(dataInText.text, `loaded data:text/plain,${REDACTED_VALUE} done`);

  // Quoted CLI secrets & quoted multi-word KV secrets
  const cliQuoted = sanitizeTimelineText('cli --password "mysecretpass" --token \'tok12345\' --api-key="key999"');
  assert.equal(cliQuoted.redacted, true);
  assert.doesNotMatch(cliQuoted.text, /mysecretpass|tok12345|key999/);

  const mysqlQuoted = sanitizeTimelineText("mysql -u root -p'SuperSecret123' prod");
  assert.equal(mysqlQuoted.redacted, true);
  assert.doesNotMatch(mysqlQuoted.text, /SuperSecret123/);
  // Negative control: benign -p flag stays intact
  assert.equal(sanitizeTimelineText('mkdir -p build/output').text, 'mkdir -p build/output');

  const quotedSpaces = sanitizeTimelineText('password="my secret pass phrase" next');
  assert.equal(quotedSpaces.redacted, true);
  assert.equal(quotedSpaces.text, `password="${REDACTED_VALUE}" next`);

  // NUL-byte PEM smuggling in both sanitizeText and chunk-split createLineRedactionBuffer
  const nulPem = sanitizeTimelineText('-----BEGIN RSA\x00 PRIVATE KEY-----\nMIIE_SECRET_BODY\n-----END RSA PRIVATE KEY-----');
  assert.equal(nulPem.redacted, true);
  assert.doesNotMatch(nulPem.text, /MIIE_SECRET_BODY|BEGIN RSA/);

  const streamed = [];
  const lineBuf = createLineRedactionBuffer({ onLine: (l) => streamed.push(l) });
  lineBuf.push('-----BEGIN RSA\x00 PRI');
  lineBuf.push('VATE KEY-----\nMIIE_STREAM_SECRET\n-----END RSA PRIVATE KEY-----\n');
  lineBuf.flush();
  assert.equal(streamed.some(l => l.text.includes('MIIE_STREAM_SECRET') || l.text.includes('BEGIN RSA')), false);

  // __proto__ in buildTimelineEntry data must not mutate prototype
  const protoData = JSON.parse('{"__proto__":{"pollutedProp":1},"ok":1}');
  const entry = buildTimelineEntry({ startedAtMs: 0, wallMs: 10, source: 'desk', kind: 'test', data: protoData });
  assert.equal(Object.getPrototypeOf(entry.data), Object.prototype);
  assert.equal(entry.data.pollutedProp, undefined);
  assert.equal(entry.data.ok, 1);

  // Null-proto / non-string coercion resilience across timeline APIs
  const np = Object.create(null);
  assert.equal(sanitizeTimelineText(np).text, '');
  assert.deepEqual(sanitizeHeaders({ 'content-type': np }), {});
  assert.doesNotThrow(() => isSensitiveElementInfo({ inputType: np, autocomplete: np }));
  assert.doesNotThrow(() => describeTouchedElement({ tag: np }, np));
  assert.doesNotThrow(() => buildConsoleEventData({ level: np, filename: np, args: [np] }));
  assert.doesNotThrow(() => buildJsErrorEventData({ level: np, message: np, filename: np }));
  assert.throws(() => buildTimelineEntry({ source: np, kind: 'x' }), /Invalid timeline source/);
});

test('Target B2: TextSanitizer & MCP core redact URL creds, Basic auth, raw JWTs, provider keys, query secrets, home paths, and NUL smuggling', () => {
  const vectors = [
    ['postgres://admin:SuperSecret@localhost:5432/prod', /SuperSecret|admin:/],
    ['https://user:s3cr3t!@example.com/api', /s3cr3t!/],
    ['https://user:p@ss!@10.0.0.5/internal', /p@ss!/],
    ['Authorization: Basic dXNlcjpzdXBlcnNlY3JldA==', /dXNlcjpzdXBlcnNlY3JldA==/],
    ['Authorization: Bearer mySuperSecretBearer99', /mySuperSecretBearer99/],
    ['jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', /eyJhbGci/],
    ['keys sk-ant-api03-1234567890abcdef sk_live_1234567890abcdef AIzaSyD1234567890abcdefghij ghp_' + '1234567890abcdefghij1234567890 AK' + 'IAIOSFODNN7EXAMPLE ASIAIOSFODNN7EXAMPLE', /sk-ant|sk_live|AIzaSy|ghp_123|AKIAIOS|ASIAIOS/],
    ['-----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG\nSECRET_PGP_BODY\n-----END PGP PRIVATE KEY BLOCK-----', /SECRET_PGP_BODY/],
    ['https://example.com/cb?code=oauthCode9988&token=tok123&api_key=k999', /oauthCode9988|tok123|k999/],
  ];

  for (const [input, leakRe] of vectors) {
    const tsOut = redactSensitiveText(input);
    assert.doesNotMatch(tsOut, leakRe, `EGDeskTextSanitizer leaked for: ${input}`);
    const mcpOut = sanitizeGuidanceText(input, 500);
    assert.doesNotMatch(mcpOut, leakRe, `sanitizeGuidanceText leaked for: ${input}`);
  }

  // Home path redaction (macOS, Linux, Windows backslash & forward-slash)
  assert.equal(redactLocalPathsInSnippet('open /Users/exampleuser/Documents/tax.pdf now'), 'open [경로 숨김] now');
  assert.equal(redactLocalPathsInSnippet('open /home/alice/.ssh/id_rsa now'), 'open [경로 숨김] now');
  assert.equal(redactLocalPathsInSnippet('open C:\\Users\\alice\\secret.txt now'), 'open [경로 숨김] now');
  assert.equal(redactLocalPathsInSnippet('open C:/Users/alice/secret.txt now'), 'open [경로 숨김] now');
  assert.doesNotMatch(sanitizeGuidanceText('file /Users/exampleuser/secret.md and /Users/\x00exampleuser/b.md'), /exampleuser/);

  // Null-byte smuggling in sanitizeChatDropText & sanitizeGuidanceText
  const dropSmuggled = sanitizeChatDropText('key sk-\x00ant-api03-1234567890abcdef');
  assert.doesNotMatch(dropSmuggled, /sk-ant-api03|1234567890abcdef/);
  const mcpBearerSmuggled = sanitizeGuidanceText('auth Bearer\x00mySuperSecretToken1234');
  assert.doesNotMatch(mcpBearerSmuggled, /mySuperSecretToken1234|Bearer/);
  const mcpBasicSmuggled = sanitizeGuidanceText('auth Basic\x00dXNlcjpzdXBlcnNlY3JldA==');
  assert.doesNotMatch(mcpBasicSmuggled, /dXNlcjpzdXBlcnNlY3JldA==|Basic/);

  // Wrapped dangerous URL schemes rejected in sanitizeChatDropUrl & null-proto safe
  assert.equal(sanitizeChatDropUrl('view-source:javascript:alert(1)'), '');
  assert.equal(sanitizeChatDropUrl('blob:data:text/html,secret'), '');
  assert.equal(sanitizeChatDropUrl('vbscript:msgbox(1)'), '');
  assert.equal(sanitizeChatDropUrl(Object.create(null)), '');
  assert.equal(redactSensitiveText(Object.create(null)), '');
  assert.equal(redactLocalPathsInSnippet(Object.create(null)), '');

  // Legacy MCP tool payload redaction catches URL creds + query secrets + NUL smuggling
  const legacyRedacted = redactLegacyToolPayload({
    cards: [{
      id: 'c-pub',
      kind: 'browser',
      host: 'example.com',
      title: 'Auth Bearer\x00mySuperSecretToken1234',
      url: 'https://user:s3cr3t!@example.com/cb?code=oauth9988',
      visibleText: ['postgres://admin:DbSecret@localhost:5432/app', 'sk-\x00ant-api03-1234567890abcdef'],
    }],
  });
  const serialized = JSON.stringify(legacyRedacted);
  assert.doesNotMatch(serialized, /mySuperSecretToken1234|s3cr3t!|oauth9988|DbSecret|1234567890abcdef/);

  // Negative control: benign prose preserved under strictBareKeyValues
  const benign = redactSensitiveText('token: 4096, key: latency, status code: 200', { strictBareKeyValues: true });
  assert.equal(benign, 'token: 4096, key: latency, status code: 200');
});

test('Target B3: ReDoS endurance — 40KB pathological inputs finish in O(N) time (< 100ms each)', () => {
  const cases = [
    ['TL spaces after password', () => sanitizeTimelineText(`password${' '.repeat(40000)}!`, { maxChars: 12000 })],
    ['TL repeated token word', () => sanitizeTimelineText(`${'token'.repeat(8000)}!`, { maxChars: 12000 })],
    ['TL embedded file:// spaces', () => sanitizeTimelineText(`file://a ${'b '.repeat(20000)}`)],
    ['TS 40KB email-like run', () => redactSensitiveText(`${'a'.repeat(40000)}@`)],
    ['TS 40KB dotted email-like', () => redactSensitiveText(`${'a.b'.repeat(13000)}@example`)],
    ['MCP 40KB sanitizeGuidanceText', () => sanitizeGuidanceText(`${'a.b'.repeat(13000)}@example`, 200)],
  ];
  for (const [label, fn] of cases) {
    const t0 = performance.now();
    fn();
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 100, `${label} took ${elapsed.toFixed(1)}ms (expected < 100ms O(N))`);
  }
});

// ── TARGET C: SurfaceState & CardChromeLayer Chaos Lifecycle ───────────────

test('Target C1: EGDeskSurfaceState survives corrupted cold-restart snapshots, NaN/Infinity coords/zoom, cycles, and prototype keys', () => {
  // Camera & geometry NaN/Infinity/null resilience
  for (const [rect, avail, maxZ] of [
    [null, { left: 0, top: 0, width: 800, height: 600 }, 0.85],
    [{ x: NaN, y: 0, width: 100, height: 100 }, { left: 0, top: 0, width: 800, height: 600 }, 0.85],
    [{ x: 0, y: 0, width: Infinity, height: 100 }, { left: 0, top: 0, width: 800, height: 600 }, NaN],
    [{ x: 0, y: 0, width: 100, height: 100 }, { left: 0, top: 0, width: 0, height: -10 }, 0.85],
  ]) {
    const cam = fitSurfaceCamera(rect, avail, maxZ);
    assert.ok(Number.isFinite(cam.zoom) && cam.zoom > 0);
    assert.ok(Number.isFinite(cam.pan.x) && Number.isFinite(cam.pan.y));
  }

  assert.equal(placeCanvasView({ size: { width: Infinity, height: 200 }, safe: { left: 0, top: 0, right: 1000, bottom: 800 } }), null);
  assert.equal(placeCanvasView({ size: { width: 300, height: 200 }, safe: { left: 0, top: 0, right: 1000, bottom: 800 }, gap: NaN }), null);
  assert.equal(placeBesideOpener({ size: { width: Infinity, height: 200 }, opener: { x: 0, y: 0, width: 100, height: 100 }, safe: { left: 0, top: 0, right: 800, bottom: 600 } }), null);

  const infPan = revealRectPan({ x: 10, y: 20, width: 100, height: 100 }, { left: 0, top: 0, right: 800, bottom: 600 }, { pan: { x: 5, y: 6 }, zoom: Infinity });
  assert.deepEqual(infPan, { x: 5, y: 6 });

  const infPaired = pairedRevealCamera(
    [{ x: 0, y: 0, width: 100, height: 100 }, { x: 200, y: 0, width: 100, height: 100 }],
    { left: 0, top: 0, right: 800, bottom: 600 },
    { pan: { x: 0, y: 0 }, zoom: Infinity },
  );
  assert.equal(infPaired, null);

  const reg = boardRegionRect([{ x: 10, y: 20, width: 100, height: 80 }], { padding: NaN, titleHeight: Infinity });
  assert.ok([reg.x, reg.y, reg.width, reg.height].every(Number.isFinite));

  const mbox = minimapBox({ left: NaN, top: 0, width: 100, height: 100 }, { offsetX: 0, offsetY: 0, scale: 1 });
  assert.ok([mbox.left, mbox.top, mbox.width, mbox.height].every(Number.isFinite));
  assert.deepEqual(minimapBoardRegions({
    regions: [{ id: 'b1', rect: { left: 0, top: 0, width: 100, height: 100 } }],
    model: { bounds: { left: 0, top: 0 }, offsetX: 0, offsetY: 0, scale: Infinity },
  }), []);

  // Null-proto shape restore
  assert.equal(normalizeCanvasLabelText(Object.create(null)), '');
  const restoredShape = restoreCanvasShape({ type: 'line', runtimeState: { x1: Object.create(null), y1: '10' } });
  assert.equal(restoredShape.line.x1, null);
  assert.equal(restoredShape.line.y1, '10');

  // Cyclic object & DAG sharing & null ids in remapMemberReferences
  const cyclic = { cardId: 'old-1', nested: [] };
  cyclic.self = cyclic;
  cyclic.nested.push(cyclic);
  const remappedCyclic = remapMemberReferences(cyclic, { 'old-1': 'new-1' });
  assert.equal(remappedCyclic.cardId, 'new-1');
  assert.deepEqual(remappedCyclic.self, {});

  const shared = { cardId: 'old-1' };
  const dag = { a: shared, b: shared };
  const remappedDag = remapMemberReferences(dag, { 'old-1': 'new-1' });
  assert.equal(remappedDag.a.cardId, 'new-1');
  assert.equal(remappedDag.b.cardId, 'new-1');
  assert.deepEqual(remapMemberReferences({ cardId: 'old-1' }, null), { cardId: 'old-1' });

  // Prototype-named viewId & malformed memberCardIds in projections
  const plan = planBoardProjection({
    agenda: { id: 'b1', memberCardIds: { notAnArray: true } },
    cards: [null, { id: 'c1', type: 'memo' }],
    shapes: [undefined],
  }, 'proj-1');
  assert.equal(plan.members.length, 1);

  const snap = snapshotBoardProjection({
    id: 'p1',
    boardId: 'b1',
    title: 'Board',
    source: { agenda: { id: 'b1' } },
    idMap: { c1: 'toString' },
    members: [{ sourceId: 'c1', viewId: 'toString', kind: 'card', record: { id: 'c1', type: 'memo' } }],
    bindings: [],
  }, {});
  assert.equal(snap.cards[0].id, 'c1');
  assert.deepEqual(ownedProjectionMembers({ id: 'p1', members: [{ viewId: 'toString' }] }, {}), []);
  assert.equal(missingProjectionMembers({ members: [{ viewId: 'v1' }] }, null).length, 1);

  // Corrupted cold-restart snapshots rejected & protected
  const corruptSnapshots = [
    'not-an-object',
    [],
    { agenda: { id: 'a1' }, cards: [{ id: '', type: 'memo' }], shapes: [] },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: '   ' }], shapes: [] },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: 'memo', x: NaN }], shapes: [] },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: 'memo', width: -10 }], shapes: [] },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: 'memo' }], shapes: [], camera: { zoom: NaN, pan: { x: 0, y: 0 } } },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: 'memo' }], shapes: [], camera: { zoom: 0, pan: { x: 0, y: 0 } } },
    { agenda: { id: 'a1' }, cards: [{ id: 'c1', type: 'memo' }], shapes: [], camera: { zoom: 1, pan: { x: Infinity, y: 0 } } },
  ];
  for (const bad of corruptSnapshots) {
    let called = false;
    const res = recoverDeskSnapshot(bad, () => { called = true; return true; });
    assert.equal(called, false, 'restore must not run on corrupted snapshot');
    assert.equal(res.restored, false);
    assert.equal(res.protected, true);
  }

  // Huge valid snapshot (2,000 cards) restores cleanly and quickly
  const bigCards = Array.from({ length: 2000 }, (_, i) => ({ id: `c-${i}`, type: 'memo', x: i * 10, y: 0, width: 320, height: 240 }));
  const okBig = recoverDeskSnapshot({ agenda: { id: 'a-big' }, cards: bigCards, shapes: [], camera: { zoom: 1, pan: { x: 0, y: 0 } } }, () => true);
  assert.equal(okBig.restored, true);
  assert.equal(okBig.protected, false);
});

test('Target C2: EGDeskCardChromeLayer survives mid-drag/mid-resize DOM removal, overlapping ops, NaN coords, duplicate IDs, and rapid board switch', () => {
  const { doc, win, viewport, layer, makeCard } = createChaosChromeDom();
  const dirtyCalls = [];
  const state = { pan: { x: 0, y: 0 }, zoom: 1 };
  const ctrl = CardChromeLayer.createCardChromeLayerController({
    document: doc,
    window: win,
    viewport,
    layer,
    state,
    initialEnabled: true,
    isLookOn: () => true,
    markAgendaDirty: (reason, card) => dirtyCalls.push({ reason, id: card?.id, connected: card?.isConnected }),
  });

  try {
    // 1) Card removed from DOM mid-drag -> mouseup MUST NOT commit markAgendaDirty
    const cardA = makeCard('card-drag-detach', { left: 100, top: 100 });
    ctrl.syncNow();
    const itemA = ctrl.getItemForCard('card-drag-detach');
    const gripA = itemA.querySelector('[data-chrome-drag="1"]');
    gripA.dispatch('mousedown', { button: 0, clientX: 120, clientY: 110 });
    assert.equal(cardA._egdLayerChromeDragActive, true);
    win.dispatch('mousemove', { clientX: 180, clientY: 160 });
    assert.equal(cardA.style.left, '160px');

    // Detach card mid-drag BEFORE mouseup (no intervening mousemove!)
    cardA.remove();
    assert.equal(cardA.isConnected, false);
    win.dispatch('mouseup', {});
    assert.equal(cardA._egdLayerChromeDragActive, undefined, 'drag flag cleaned up on detached mouseup');
    assert.equal(dirtyCalls.length, 0, 'detached card must NOT trigger markAgendaDirty on mouseup');

    // 2) Card removed from DOM mid-resize -> blur/mouseup MUST NOT commit or notifyResize
    let notifyCount = 0;
    const cardB = makeCard('card-resize-detach', { left: 120, top: 120, width: 360, height: 280 });
    cardB._deskWindowShell = { notifyResize: () => { notifyCount += 1; } };
    ctrl.syncNow();
    const itemB = ctrl.getItemForCard('card-resize-detach');
    const seHandle = itemB.querySelector('.egd-card-chrome-resize-se');
    seHandle.dispatch('mousedown', { button: 0, clientX: 480, clientY: 400 });
    assert.equal(cardB._egdLayerChromeResizeActive, true);
    win.dispatch('mousemove', { clientX: 520, clientY: 440 });
    const countBeforeDetach = notifyCount;

    cardB.remove();
    win.dispatch('blur', {});
    assert.equal(cardB._egdLayerChromeResizeActive, undefined, 'resize flag cleaned up on detached blur');
    assert.equal(dirtyCalls.length, 0, 'detached card must NOT trigger markAgendaDirty on resize blur');
    assert.equal(notifyCount, countBeforeDetach, 'detached card must NOT call notifyResize on resize end');

    // 3) Overlapping drag -> resize without intervening mouseup clears previous card drag cleanly
    const cardC = makeCard('card-overlap-1', { left: 50, top: 50 });
    const cardD = makeCard('card-overlap-2', { left: 450, top: 50 });
    ctrl.syncNow();
    const gripC = ctrl.getItemForCard('card-overlap-1').querySelector('[data-chrome-drag="1"]');
    const seD = ctrl.getItemForCard('card-overlap-2').querySelector('.egd-card-chrome-resize-se');
    gripC.dispatch('mousedown', { button: 0, clientX: 60, clientY: 60 });
    assert.equal(cardC._egdLayerChromeDragActive, true);
    // Start resize on cardD while cardC drag is still open
    seD.dispatch('mousedown', { button: 0, clientX: 810, clientY: 330 });
    assert.equal(cardC._egdLayerChromeDragActive, undefined, 'previous drag flag cleared when new resize starts');
    assert.equal(cardD._egdLayerChromeResizeActive, true);

    // 4) Malformed NaN pointer coordinates during resize/drag must NOT write NaNpx
    const beforeWidth = cardD.style.width;
    win.dispatch('mousemove', { clientX: NaN, clientY: undefined });
    assert.equal(cardD.style.width, beforeWidth);
    assert.equal(cardD.style.left.includes('NaN'), false);
    win.dispatch('mouseup', {});
    cardC.remove();
    cardD.remove();

    // 5) Duplicate DOM card IDs deduplicated cleanly (zero per-frame entry thrashing)
    const dup1 = makeCard('card-dup', { left: 10, top: 10 });
    const dup2 = makeCard('card-dup', { left: 400, top: 10 });
    ctrl.syncNow();
    const firstItem = ctrl.getItemForCard('card-dup');
    assert.ok(firstItem);
    assert.equal(ctrl.getEntryCount(), 1);
    ctrl.syncNow();
    assert.equal(ctrl.getItemForCard('card-dup'), firstItem, 'duplicate card IDs must not destroy/rebuild chrome item every sync');
    dup1.remove();
    dup2.remove();

    // 6) Rapid board switch mid-drag across 10 cycles leaves clean state & zero stale entries
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const c1 = makeCard(`board-${cycle}-a`, { left: 20, top: 20 });
      const c2 = makeCard(`board-${cycle}-b`, { left: 420, top: 20 });
      ctrl.syncNow();
      assert.equal(ctrl.getEntryCount(), 2);
      const g = ctrl.getItemForCard(`board-${cycle}-a`).querySelector('[data-chrome-drag="1"]');
      g.dispatch('mousedown', { button: 0, clientX: 30, clientY: 30 });
      win.dispatch('mousemove', { clientX: 50, clientY: 50 });
      // Rapid board switch removes both cards mid-drag before sync & mouseup
      c1.remove();
      c2.remove();
      ctrl.syncNow();
      assert.equal(c1._egdLayerChromeDragActive, undefined, 'syncNow clears detached activeDrag flag');
      assert.equal(ctrl.getEntryCount(), 0);
      win.dispatch('mouseup', {});
    }
    assert.equal(dirtyCalls.length, 0, 'rapid mid-drag board switches never commit dirty moves for removed cards');
  } finally {
    ctrl.destroy();
  }
});
