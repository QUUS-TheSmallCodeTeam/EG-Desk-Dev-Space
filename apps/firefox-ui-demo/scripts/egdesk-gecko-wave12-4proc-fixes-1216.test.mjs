// 임시 이름(승인 대기): Wave 12 Live 4-Process E2E P1/P2 Fixes Regression Suite (W12-P1-1, W12-P1-2, W12-P1-3, W12-P2-1)
// Pure-Node regression suite (0 browser launches; supports EGDESK_W12_APP_DIR for positive vs negative control against 7672d8e1).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const APP_DIR = process.env.EGDESK_W12_APP_DIR
  ? path.resolve(process.env.EGDESK_W12_APP_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const surfaceJs = readFileSync(path.join(APP_DIR, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(APP_DIR, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

const VisualBriefHost = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskVisualBriefHost.sys.mjs')).href);
const BriefRenderer = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskBriefRenderer.sys.mjs')).href);
const Connectors = await import(pathToFileURL(path.join(APP_DIR, 'overlay/resources/EGDeskCanvasConnectors.sys.mjs')).href);

function sliceBetween(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `missing start marker: ${startMarker}`);
  const end = src.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `missing end marker: ${endMarker}`);
  return src.slice(start, end);
}

function rectOverlapArea(a, b) {
  if (!a || !b) return 0;
  const ow = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const oh = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return ow * oh;
}

function parseCssBlockRules(cssBlock) {
  const clean = cssBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const re = /([^{}]+)\{([^{}]+)\}/g;
  let m;
  while ((m = re.exec(clean)) !== null) {
    const selectors = m[1].split(',').map(s => s.trim()).filter(Boolean);
    const decls = new Map();
    for (const part of m[2].split(';')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const prop = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim();
      if (prop) decls.set(prop, val);
    }
    rules.push({ selectors, selectorText: selectors.join(', '), decls });
  }
  return rules;
}

function createMiniDom() {
  const allNodes = [];
  const docListeners = new Map();
  const doc = {
    activeElement: null,
    documentElement: null,
    body: null,
    createElement(tag) { return makeEl(tag, null); },
    createElementNS(ns, tag) { return makeEl(tag, ns); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text ?? ''), parentNode: null, parentElement: null }; },
    getElementById(id) { return allNodes.find(n => n.isConnected && n.id === id) || null; },
    querySelector(sel) { return doc.documentElement?.querySelector(sel) || null; },
    querySelectorAll(sel) { return doc.documentElement?.querySelectorAll(sel) || []; },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  function matchesSimple(node, raw) {
    if (!node || node.nodeType !== 1) return false;
    const sel = String(raw || '').trim().replace(/^:scope\s*>\s*/, '');
    if (!sel) return false;
    const parts = sel.match(/(\[[^\]]+\]|\.[A-Za-z0-9_-]+|#[A-Za-z0-9_-]+|[A-Za-z0-9_-]+)/g);
    if (!parts || parts.join('') !== sel) return false;
    for (const part of parts) {
      if (part.startsWith('.')) { if (!node.classList.contains(part.slice(1))) return false; }
      else if (part.startsWith('#')) { if (node.id !== part.slice(1)) return false; }
      else if (part.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
        if (!m) return false;
        const val = node.getAttribute(m[1]);
        if (m[2] === undefined ? val == null : val !== m[2]) return false;
      } else if (node.localName !== part.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  function makeEl(tag, ns) {
    const attrs = new Map();
    const classSet = new Set();
    const listeners = new Map();
    const styleProps = new Map();
    const childNodes = [];
    const style = new Proxy({
      cssText: '',
      setProperty(k, v) { styleProps.set(String(k), String(v)); },
      getPropertyValue(k) { return styleProps.get(String(k)) || ''; },
      removeProperty(k) { styleProps.delete(String(k)); },
    }, {
      get(target, prop) {
        if (prop === 'cssText') return target.cssText;
        if (prop in target) return target[prop];
        return styleProps.get(String(prop)) ?? '';
      },
      set(target, prop, value) {
        if (prop === 'cssText') { target.cssText = String(value ?? ''); return true; }
        if (prop in target) { target[prop] = value; return true; }
        styleProps.set(String(prop), String(value));
        return true;
      },
    });
    const datasetObj = {};
    const dataset = new Proxy(datasetObj, {
      set(target, prop, value) {
        const sv = String(value);
        target[prop] = sv;
        attrs.set(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`, sv);
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        attrs.delete(`data-${String(prop).replace(/[A-Z]/g, m => `-${m.toLowerCase()}`)}`);
        return true;
      },
    });
    const el = {
      nodeType: 1,
      namespaceURI: ns,
      localName: String(tag || 'div').toLowerCase(),
      tagName: String(tag || 'div').toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      parentElement: null,
      isConnected: true,
      hidden: false,
      disabled: false,
      value: '',
      title: '',
      tabIndex: 0,
      dataset,
      style,
      get children() { return childNodes.filter(c => c && c.nodeType === 1); },
      get childNodes() { return childNodes; },
      get firstChild() { return childNodes[0] || null; },
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v || '')); },
      get className() { return [...classSet].join(' '); },
      set className(v) {
        classSet.clear();
        for (const c of String(v || '').split(/\s+/).filter(Boolean)) classSet.add(c);
        attrs.set('class', [...classSet].join(' '));
      },
      classList: {
        add(...cs) { for (const c of cs) if (c) classSet.add(c); attrs.set('class', [...classSet].join(' ')); },
        remove(...cs) { for (const c of cs) classSet.delete(c); attrs.set('class', [...classSet].join(' ')); },
        contains(c) { return classSet.has(c); },
        toggle(c, force) {
          const next = force === undefined ? !classSet.has(c) : Boolean(force);
          if (next) classSet.add(c); else classSet.delete(c);
          attrs.set('class', [...classSet].join(' '));
          return next;
        },
      },
      get textContent() {
        return childNodes.map(c => (typeof c === 'string' ? c : c.textContent || '')).join('');
      },
      set textContent(v) {
        childNodes.length = 0;
        if (v !== '' && v != null) childNodes.push(doc.createTextNode(String(v)));
      },
      setAttribute(k, v) {
        const sv = String(v);
        attrs.set(String(k), sv);
        if (k === 'class') {
          classSet.clear();
          for (const c of sv.split(/\s+/).filter(Boolean)) classSet.add(c);
        } else if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          datasetObj[camel] = sv;
        }
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      getAttributeNames() { return [...attrs.keys()]; },
      removeAttribute(k) {
        attrs.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          delete datasetObj[camel];
        }
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild?.(child);
        const existing = childNodes.indexOf(child);
        if (existing >= 0) childNodes.splice(existing, 1);
        child.parentNode = el;
        child.parentElement = el;
        child.isConnected = true;
        childNodes.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) el.appendChild(n); },
      insertBefore(child, ref) {
        if (!ref) return el.appendChild(child);
        if (child.parentNode && child.parentNode !== el) child.parentNode.removeChild?.(child);
        const idx = childNodes.indexOf(ref);
        child.parentNode = el;
        child.parentElement = el;
        child.isConnected = true;
        if (idx >= 0) childNodes.splice(idx, 0, child);
        else childNodes.push(child);
        return child;
      },
      removeChild(child) {
        const idx = childNodes.indexOf(child);
        if (idx >= 0) childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
        child.isConnected = false;
        return child;
      },
      replaceChildren(...nodes) {
        for (const c of [...childNodes]) el.removeChild(c);
        for (const n of nodes) el.appendChild(n);
      },
      remove() { el.parentNode?.removeChild?.(el); el.isConnected = false; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatchEvent(ev) {
        for (const fn of [...(listeners.get(ev?.type) || [])]) fn(ev);
        return true;
      },
      matches(sel) { return sel.split(',').some(s => matchesSimple(el, s)); },
      closest(sel) {
        let cur = el;
        while (cur) { if (cur.matches?.(sel)) return cur; cur = cur.parentElement; }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.matches?.(sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      focus() { doc.activeElement = el; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }; },
    };
    allNodes.push(el);
    return el;
  }

  doc.documentElement = makeEl('html', null);
  doc.body = makeEl('body', null);
  doc.documentElement.appendChild(doc.body);
  const win = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
  };
  return { doc, win, makeEl };
}

// =============================================================================
// 1. W12-P1-1 (canvas): Passive SSE Visual Brief displayMode="canvas" Non-Steal
// =============================================================================
test('W12-P1-1 [P1]: Passive SSE Visual Brief displayMode="canvas" spawns without stealing focus/activeEntity/camera while explicit user action still focuses & reveals', () => {
  const { doc, win, makeEl } = createMiniDom();
  const spawnCalls = [];
  const focusCalls = [];

  const host = VisualBriefHost.createVisualBriefHost({
    document: doc,
    window: win,
    initialEnabled: true,
    spawnCanvasBriefCard: (brief, viewEl, opts) => {
      spawnCalls.push({ briefId: brief.id, opts });
      const card = makeEl('div', null);
      card.id = opts?.cardId || 'egd-visual-brief-card';
      const content = makeEl('div', null);
      if (viewEl) content.appendChild(viewEl);
      card.appendChild(content);
      card._deskWindowShell = { slots: { content }, setTitle() {} };
      doc.body.appendChild(card);
      return card;
    },
    closeCanvasCard: (card) => card.remove(),
    focusCard: (card) => focusCalls.push(card.id),
  });

  // 1a. Passive SSE brief.presented with displayMode="canvas" -> MUST pass passive=true, activate=false, reveal=false
  const res1 = host.handleBridgeEvent({
    type: 'brief.presented',
    seq: 1,
    brief: {
      id: 'w12-canvas-sse-1',
      title: 'SSE 캔버스 브리프 1',
      displayMode: 'canvas',
      blocks: [{ id: 'b1', type: 'callout', tone: 'info', title: '안내', body: '포커스 비탈취 확인' }],
    },
  });
  assert.equal(res1, true);
  assert.equal(spawnCalls.length, 1);
  assert.equal(spawnCalls[0].opts.passive, true, 'SSE canvas brief marks passive=true');
  assert.equal(spawnCalls[0].opts.activate, false, 'SSE canvas brief passes activate=false');
  assert.equal(spawnCalls[0].opts.reveal, false, 'SSE canvas brief passes reveal=false');
  assert.equal(focusCalls.length, 0, 'SSE canvas brief spawn never calls focusCard');

  // 1b. Second passive SSE brief.presented reusing existing canvasCard -> MUST NOT call focusCard!
  const res2 = host.handleBridgeEvent({
    type: 'brief.presented',
    seq: 2,
    brief: {
      id: 'w12-canvas-sse-2',
      title: 'SSE 캔버스 브리프 2',
      displayMode: 'canvas',
      blocks: [{ id: 'b2', type: 'callout', tone: 'info', title: '안내 2', body: '재사용 시에도 포커스 비탈취' }],
    },
  });
  assert.equal(res2, true);
  assert.equal(focusCalls.length, 0, 'SSE canvas brief reuse MUST NOT call focusCard');

  // 1c. Explicit user unpinToCanvas() -> STILL focuses the canvas card!
  assert.equal(host.unpinToCanvas(), true);
  assert.equal(focusCalls.length, 1, 'explicit user unpinToCanvas STILL focuses canvasCard');

  // 1d. Explicit local host.present(canvasBrief) -> passive=false, activate=true, reveal=true!
  host.dismiss('w12-canvas-sse-2', { remote: false });
  host.present({
    id: 'w12-canvas-local-1',
    title: '사용자 직접 브리프',
    displayMode: 'canvas',
    blocks: [{ id: 'b3', type: 'callout', tone: 'info', title: '직접 실행', body: '명시적 요청은 포커스 허용' }],
  });
  assert.equal(spawnCalls.at(-1).opts.passive, false, 'explicit present sets passive=false');
  assert.equal(spawnCalls.at(-1).opts.activate, true, 'explicit present sets activate=true');
  assert.equal(spawnCalls.at(-1).opts.reveal, true, 'explicit present sets reveal=true');
  host.dispose();

  // 1e. Execute real spawnVisualBriefCanvasCard extracted from eg-desk-surface.uc.js
  const spawnSrc = sliceBetween(surfaceJs, '  function spawnVisualBriefCanvasCard(', '\n  function deskVisualBriefHost(');
  const shellOptsSeen = [];
  let revealCount = 0;
  let focusCount = 0;
  const runSpawn = new Function(
    'resolveCanvasCardPlacement', 'spawnDeskWindowShell', 'el', 'revealPlacedCanvasCard', 'focusCanvasCard',
    `${spawnSrc}\nreturn spawnVisualBriefCanvasCard;`,
  )(
    () => ({ x: 960, y: 92, width: 720, height: 580 }),
    (opts) => {
      shellOptsSeen.push(opts);
      const identity = makeEl('div', null);
      const content = makeEl('div', null);
      const root = makeEl('section', null);
      root.id = opts.id;
      return { root, slots: { identity, content } };
    },
    (tag, _attrs, text) => { const n = makeEl(tag, null); if (text) n.textContent = text; return n; },
    () => { revealCount += 1; },
    () => { focusCount += 1; },
  );

  // Passive SSE spawn: activate:false, 0 revealPlacedCanvasCard, 0 focusCanvasCard
  runSpawn({ title: 'Passive' }, makeEl('div', null), { cardId: 'egd-visual-brief-card', passive: true, activate: false, reveal: false });
  assert.equal(shellOptsSeen[0].activate, false, 'spawnVisualBriefCanvasCard forwards activate:false when passive');
  assert.equal(revealCount, 0, 'passive spawn skips revealPlacedCanvasCard (0px camera jump)');
  assert.equal(focusCount, 0, 'passive spawn skips focusCanvasCard (0 focus steal)');

  // Explicit user spawn: reveals & focuses normally
  runSpawn({ title: 'User Click' }, makeEl('div', null), { cardId: 'egd-visual-brief-card' });
  assert.notEqual(shellOptsSeen[1].activate, false, 'explicit user spawn activates normally');
  assert.equal(revealCount, 1, 'explicit user spawn still calls revealPlacedCanvasCard');
  assert.equal(focusCount, 1, 'explicit user spawn still calls focusCanvasCard');
});

// =============================================================================
// 2. W12-P1-1 (spatial-canvas): Passive SSE Spatial Brief Non-Steal Camera
// =============================================================================
test('W12-P1-1 [P1]: Passive SSE Visual Brief displayMode="spatial-canvas" mounts without camera glide while explicit user expand still glides', () => {
  const { doc, win, makeEl } = createMiniDom();
  const expandCtxs = [];
  const host = VisualBriefHost.createVisualBriefHost({
    document: doc,
    window: win,
    initialEnabled: true,
    onSpatialExpand: (_brief, ctx) => expandCtxs.push(ctx),
    spawnCanvasBriefCard: (_brief, viewEl, { cardId }) => {
      const card = makeEl('div', null);
      card.id = cardId || 'egd-visual-brief-card';
      if (viewEl) card.appendChild(viewEl);
      doc.body.appendChild(card);
      return card;
    },
  });

  // 2a. Passive SSE brief.presented with displayMode="spatial-canvas" -> skipCamera=true, passive=true, fromBridge=true
  const sseBrief = {
    id: 'w12-spatial-sse-1',
    title: 'SSE 공간 브리프',
    displayMode: 'spatial-canvas',
    blocks: [{ id: 'sp1', type: 'hero', headline: '공간 테스트' }],
  };
  assert.equal(host.handleBridgeEvent({ type: 'brief.presented', seq: 10, brief: sseBrief }), true);
  assert.equal(expandCtxs.length, 1);
  assert.equal(expandCtxs[0].skipCamera, true, 'SSE spatial-canvas sets skipCamera=true');
  assert.equal(expandCtxs[0].passive, true, 'SSE spatial-canvas sets passive=true');
  assert.equal(expandCtxs[0].fromBridge, true, 'SSE spatial-canvas sets fromBridge=true');

  // 2b. Explicit user expandToSpatialCanvas -> skipCamera/passive NOT set (smooth camera glide allowed!)
  assert.equal(host.expandToSpatialCanvas(), true);
  assert.equal(expandCtxs.length, 2);
  assert.notEqual(expandCtxs[1].skipCamera, true, 'explicit user expandToSpatialCanvas preserves camera glide');
  assert.notEqual(expandCtxs[1].passive, true, 'explicit user expandToSpatialCanvas is not passive');
  host.dispose();

  // 2c. Execute real expandSpatialBriefOnCanvas from eg-desk-surface.uc.js
  const expandSrc = sliceBetween(surfaceJs, '  function expandSpatialBriefOnCanvas(', '\n  function collapseSpatialBriefOnCanvas(');
  const glideCalls = [];
  const runExpand = new Function(
    'state', 'syncingSpatialChecklist', 'ensureSpatialBriefController', 'collectOpenCardsForSpatialBrief',
    'computeSpatialBriefOrigin', 'spatialBriefBoardByBriefId', 'syncEmptyCanvasHint', 'glideCameraWithPreziArc',
    `${expandSrc}\nreturn expandSpatialBriefOnCanvas;`,
  )(
    { zoom: 1.0, agenda: { activeAgendaId: 'b1', restoreInProgress: false }, surface: { restoring: false } },
    false,
    () => ({ expand: () => ({ plan: { frame: { x: 960, y: 92, width: 640, height: 420 } } }), update: () => ({}) }),
    () => [],
    () => ({ originX: 960, originY: 92 }),
    new Map(),
    () => {},
    (frame, opts) => glideCalls.push({ frame, opts }),
  );

  runExpand(sseBrief, { passive: true });
  runExpand(sseBrief, { fromBridge: true });
  runExpand(sseBrief, { skipCamera: true, passive: true, fromBridge: true });
  assert.equal(glideCalls.length, 0, 'passive/fromBridge/skipCamera spatial expand NEVER glides camera');

  runExpand(sseBrief, {});
  assert.equal(glideCalls.length, 1, 'explicit interactive spatial expand STILL glides camera');
});

// =============================================================================
// 3. W12-P1-2: Narrow-Gap Connector Top-HUD Clamp (Viewport Safe Floor >= 58px)
// =============================================================================
test('W12-P1-2 [P1]: Narrow-gap outer-arc connector pill clamps against top HUD floor (>= 58px screen Y across panY/zoom) with 0px² overlap', () => {
  // Exact w12-03 layout: memo #1 (588..912, 92..316) <-> mcp-memo #2 (944..1338, 92..316),
  // browser (588..912, 344..566) & widget (944..1338, 348..570) directly below, chat (100..560, 92..562) on left!
  const memo1 = { x: 588, y: 92, width: 324, height: 224 };
  const memo2 = { x: 944, y: 92, width: 394, height: 224 };
  const browser = { x: 588, y: 344, width: 324, height: 222 };
  const widget = { x: 944, y: 348, width: 394, height: 222 };
  const chat = { x: 100, y: 92, width: 460, height: 470 };
  const allCards = [chat, memo1, memo2, browser, widget];
  const chromeBars = [
    { x: 100, y: 60, width: 460, height: 32 },
    { x: 588, y: 60, width: 324, height: 32 },
    { x: 944, y: 60, width: 394, height: 32 },
    { x: 588, y: 312, width: 324, height: 32 },
    { x: 944, y: 316, width: 394, height: 32 },
  ];

  const geom = Connectors.computeCanvasConnectorPath(memo2, memo1);
  const pill = Connectors.resolveConnectorPillPlacement(geom, geom.midpoint, { label: '실시간 연동', cardRects: allCards });

  // 3a. Direct resolver with safeTopWorldY = 58 MUST reject top candidates behind HUD (y=22.5..45.5)
  const resolved = Connectors.resolveConnectorPillClearOfObstacles(pill, geom, {
    fromRect: memo2,
    toRect: memo1,
    cardRects: allCards,
    obstacleRects: chromeBars,
    label: '실시간 연동',
    zoom: 1,
    safeTopWorldY: 58,
  });
  const box = Connectors.computeConnectorPillWorldBox(resolved, { label: '실시간 연동', zoom: 1 });
  const pillRect = { x: box.x - box.halfWidth, y: box.y - box.halfHeight, width: box.halfWidth * 2, height: box.halfHeight * 2 };
  assert.ok(pillRect.y >= 58, `pill top (${pillRect.y}) must be >= 58px safe HUD floor (not clipped behind top rail)`);
  assert.notEqual(resolved.outerSide, 'top', 'rejects top outer-arc candidates that clip behind fixed top rail');
  for (const c of allCards) assert.equal(rectOverlapArea(pillRect, c), 0, '0px² overlap with all canvas cards');
  for (const b of chromeBars) assert.equal(rectOverlapArea(pillRect, b), 0, '0px² overlap with all Layer-2 chrome bars');

  // Verify bridged Bezier curve passes dead-center through the resolved pill (0px detachment)
  const bridged = Connectors.buildNarrowGapOuterBridgeGeom(geom, resolved, memo2, memo1);
  const bez = Connectors.parseCubicBezierFromPath(bridged.d);
  const mid = Connectors.evalCubicBezier(bez, 0.5);
  assert.ok(Math.hypot(mid.x - resolved.x, mid.y - resolved.y) < 0.5, 'outer bridge curve passes dead-center through pill');

  // 3b. Full DOM controller with #egd-desk-rail (bottom=52) & camera panY/zoom conversion
  const { doc, win, makeEl } = createMiniDom();
  doc.documentElement.classList.add('egd-design-virtual');
  doc.documentElement.setAttribute('data-egd-card-chrome-layer', '1');
  const rail = makeEl('div', null);
  rail.id = 'egd-desk-rail';
  rail.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1440, height: 52, right: 1440, bottom: 52 });
  const layer = makeEl('div', null);
  layer.id = 'egd-canvas-layer';
  const makeCardEl = (id) => { const n = makeEl('div', null); n.id = id; n.className = 'egd-canvas-card'; layer.appendChild(n); return n; };
  const targets = [
    { kind: 'card', id: 'card-chat', element: makeCardEl('card-chat'), rect: chat },
    { kind: 'card', id: 'card-memo-1', element: makeCardEl('card-memo-1'), rect: memo1 },
    { kind: 'card', id: 'card-memo-2', element: makeCardEl('card-memo-2'), rect: memo2 },
    { kind: 'card', id: 'card-browser', element: makeCardEl('card-browser'), rect: browser },
    { kind: 'card', id: 'card-widget', element: makeCardEl('card-widget'), rect: widget },
  ];
  doc.body.append(rail, layer);

  let cam = { panX: 0, panY: 0, zoom: 1.0 };
  const ctrl = Connectors.createCanvasConnectorController({
    document: doc,
    window: win,
    canvasLayer: layer,
    getTargetRect: (_k, id) => targets.find(t => t.id === id)?.rect || null,
    listTargets: () => targets,
    getZoom: () => cam.zoom,
    clientToWorld: (cx, cy) => ({ x: (cx - cam.panX) / cam.zoom, y: (cy - cam.panY) / cam.zoom }),
  });
  ctrl.store.addConnector({
    id: 'conn-w12-live',
    from: { kind: 'card', id: 'card-memo-2' },
    to: { kind: 'card', id: 'card-memo-1' },
    label: '실시간 연동',
    kind: 'deliverable',
    state: 'active',
  });
  ctrl.syncAll();

  const pillEl = doc.querySelector('.egd-desk-connector-pill[data-connector-id="conn-w12-live"]');
  assert.ok(pillEl, 'connector pill rendered in DOM');
  const pillTopScreen1 = parseFloat(pillEl.style.top) * cam.zoom + cam.panY - 12;
  assert.ok(pillTopScreen1 >= 58, `1.0x DOM pill screen top (${pillTopScreen1}) >= 58px`);

  // Zoomed & panned up (zoom=0.75, panY=-20 -> safeTopWorldY=(58-(-20))/0.75=104): STILL clears top HUD >= 58px!
  cam = { panX: 0, panY: -20, zoom: 0.75 };
  ctrl.syncAll();
  const pillTopScreen2 = parseFloat(pillEl.style.top) * cam.zoom + cam.panY - 12;
  assert.ok(pillTopScreen2 >= 58, `0.75x panned DOM pill screen top (${pillTopScreen2}) >= 58px`);

  // Panned DOWN (+120px) so top above y=92 is at screen y=142 >= 58: top outer-arc IS allowed when unobstructed below rail!
  cam = { panX: 0, panY: 120, zoom: 1.0 };
  ctrl.syncAll();
  const pillTopScreen3 = parseFloat(pillEl.style.top) * cam.zoom + cam.panY - 12;
  assert.ok(pillTopScreen3 >= 58, `panned-down DOM pill screen top (${pillTopScreen3}) >= 58px`);
  ctrl.dispose();
});

// =============================================================================
// 4. W12-P1-3: #egd-storyline-hud Bottom-Dock Clearance & safeViewportRect Handling
// =============================================================================
test('W12-P1-3 [P1]: #egd-storyline-hud anchors above bottom dock (bottom: 84px, top: auto) and safeViewportRect respects bottom-anchored HUD', () => {
  const begin = '/* -- Wave 12 4-Process Live E2E Fixes BEGIN -- */';
  const end = '/* -- Wave 12 4-Process Live E2E Fixes END -- */';
  const w12Css = sliceBetween(surfaceCss, begin, end);

  // Hygiene: design tokens only, zero raw colors, zero forced-color-adjust:none
  assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(w12Css), false, 'zero raw hex colors in Wave 12 CSS');
  assert.equal(/\brgba?\s*\(/.test(w12Css), false, 'zero raw rgb/rgba in Wave 12 CSS');
  assert.equal(/forced-color-adjust\s*:\s*none/.test(w12Css), false, 'zero forced-color-adjust: none in Wave 12 CSS');

  const rules = parseCssBlockRules(w12Css);
  for (const r of rules) {
    for (const sel of r.selectors) {
      assert.ok(sel.startsWith(':root.egd-design-virtual'), `Wave 12 CSS rule scoped to :root.egd-design-virtual: ${sel}`);
    }
  }
  const hudRule = rules.find(r => r.selectorText === ':root.egd-design-virtual #egd-storyline-hud');
  assert.ok(hudRule, 'Wave 12 #egd-storyline-hud rule present');
  assert.equal(hudRule.decls.get('top'), 'auto', '#egd-storyline-hud releases top: 62px');
  assert.equal(hudRule.decls.get('bottom'), '84px', '#egd-storyline-hud anchors cleanly at bottom: 84px above #egd-dock');

  // Verify safeViewportRect handles bottom-anchored #egd-storyline-hud without collapsing viewport!
  const safeSrc = sliceBetween(surfaceJs, '  function safeViewportRect(', '\n  // The visible safe area in world px');
  const makeBar = (rect) => ({ hidden: false, classList: { contains: () => false }, getBoundingClientRect: () => rect });
  const bars = {
    'egd-desk-rail': makeBar({ left: 0, top: 0, right: 1440, bottom: 52, width: 1440, height: 52 }),
    'egd-dock': makeBar({ left: 540, top: 832, right: 900, bottom: 880, width: 360, height: 48 }),
    'egd-preset-bag': makeBar({ left: 14, top: 80, right: 86, bottom: 380, width: 72, height: 300 }),
    'egd-storyline-hud': makeBar({ left: 562, top: 776, right: 878, bottom: 816, width: 316, height: 40 }),
  };
  const safeFn = new Function(
    'window', 'document', 'sideDockReservedInsetsNow', 'designVirtualWatch',
    `${safeSrc}\nreturn safeViewportRect;`,
  )(
    { innerWidth: 1440, innerHeight: 900 },
    { documentElement: { classList: { contains: () => false } }, getElementById: (id) => bars[id] || null },
    () => ({ left: 0, right: 0 }),
    { isOn: () => true },
  );
  const safe = safeFn({ margin: 10 });
  assert.equal(safe.top, 62, 'bottom-anchored #egd-storyline-hud does NOT push safe.top down to 826');
  assert.equal(safe.bottom, 766, 'bottom-anchored #egd-storyline-hud reserves bottom margin cleanly above y=776');
  assert.ok(safe.height > 700, `safe viewport height (${safe.height}) stays healthy`);

  // Legacy top-anchored #egd-storyline-hud still clamps safe.top
  bars['egd-storyline-hud'] = makeBar({ left: 562, top: 62, right: 878, bottom: 102, width: 316, height: 40 });
  const safeTopLegacy = safeFn({ margin: 10 });
  assert.equal(safeTopLegacy.top, 112, 'top-anchored storyline HUD still reserves safe.top');
});

// =============================================================================
// 5. W12-P2-1: Visual Brief Flow SVG Paint Order & 0px² Edge Label Overlap
// =============================================================================
test('W12-P2-1 [P2]: Flow SVG paints edge paths before nodes and edge label pills AFTER nodes with 0px² label-node overlap in both Canvas & Side-Dock', () => {
  const flowBlock = {
    id: 'flow-w12',
    type: 'flow',
    title: '4프로세스 실시간 이벤트 경로',
    direction: 'horizontal',
    nodes: [
      { id: 'mcp', label: 'MCP Stdio', sublabel: 'JSON-RPC' },
      { id: 'bridge', label: 'Bridge Server', sublabel: 'HTTP + SSE' },
      { id: 'firefox', label: 'Firefox Desk', sublabel: 'Visual Brief' },
      { id: 'rust', label: 'Rust Helper', sublabel: 'WS PTY' },
    ],
    edges: [
      { from: 'mcp', to: 'bridge', label: 'POST /v1/brief' },
      { from: 'bridge', to: 'firefox', label: 'SSE brief.presented' },
      { from: 'firefox', to: 'rust', label: 'PTY 스트림' },
    ],
  };

  const verifyViewFlow = (hostMode, expectedDirection) => {
    const { doc, win } = createMiniDom();
    const view = BriefRenderer.createVisualBriefView({
      document: doc,
      window: win,
      hostMode,
      brief: {
        id: `brief-flow-${hostMode}`,
        title: 'Flow SVG Paint Order Check',
        blocks: [flowBlock],
      },
    });
    const wrap = view.element.querySelector('.egd-vbrief-flow-wrap');
    const svg = view.element.querySelector('.egd-vbrief-flow-svg');
    assert.ok(svg, `${hostMode}: flow svg rendered`);
    assert.equal(wrap.dataset.direction, expectedDirection, `${hostMode}: expected direction=${expectedDirection}`);

    const directGroups = svg.children.map(c => c.getAttribute('class'));
    const edgesIdx = directGroups.indexOf('egd-vbrief-flow-edges');
    const nodesIdx = directGroups.indexOf('egd-vbrief-flow-nodes');
    const labelsIdx = directGroups.indexOf('egd-vbrief-flow-edge-labels');
    assert.ok(edgesIdx >= 0 && nodesIdx > edgesIdx, `${hostMode}: edgesGroup painted before nodesGroup`);
    assert.ok(labelsIdx > nodesIdx, `${hostMode}: edgeLabelsGroup painted AFTER nodesGroup`);

    const edgesG = svg.querySelector('.egd-vbrief-flow-edges');
    const labelsG = svg.querySelector('.egd-vbrief-flow-edge-labels');
    assert.equal(edgesG.querySelectorAll('.egd-vbrief-flow-edge-bg').length, 0, `${hostMode}: no edge pills inside edgesGroup`);
    const pillRects = labelsG.querySelectorAll('.egd-vbrief-flow-edge-bg');
    assert.equal(pillRects.length, 3, `${hostMode}: all 3 edge label pills live in edgeLabelsGroup`);

    const nodeBoxes = svg.querySelectorAll('.egd-vbrief-flow-node-rect').map(r => ({
      x: Number(r.getAttribute('x')),
      y: Number(r.getAttribute('y')),
      width: Number(r.getAttribute('width')),
      height: Number(r.getAttribute('height')),
    }));
    for (const bg of pillRects) {
      assert.ok(bg.parentElement.querySelector('.egd-vbrief-flow-edge-label')?.textContent, `${hostMode}: sibling edge label text present`);
      const pb = {
        x: Number(bg.getAttribute('x')),
        y: Number(bg.getAttribute('y')),
        width: Number(bg.getAttribute('width')),
        height: Number(bg.getAttribute('height')),
      };
      for (const nb of nodeBoxes) {
        assert.equal(rectOverlapArea(pb, nb), 0, `${hostMode}: edge label pill achieves 0px² overlap with node box`);
      }
    }
    return { svgWidth: Number(svg.getAttribute('width')) };
  };

  // Canvas (horizontal): widened gapPrimary keeps 0px² overlap + edgeLabelsGroup after nodesGroup
  verifyViewFlow('canvas', 'horizontal');

  // Side-Dock (narrow compact): switches 4-node labeled flow to vertical (width <= 300px, crisp 1:1 legibility, 0px² overlap)
  const sd = verifyViewFlow('side-dock', 'vertical');
  assert.ok(sd.svgWidth <= 300, `Side-Dock vertical flow width (${sd.svgWidth}) fits cleanly inside narrow dock`);
});
