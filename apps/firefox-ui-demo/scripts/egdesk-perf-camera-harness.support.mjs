import assert from 'node:assert/strict';
import * as AgentOn from '../overlay/resources/EGDeskAgentOn.sys.mjs';
import * as CanvasLayout from '../overlay/resources/EGDeskCanvasLayout.sys.mjs';
import * as ViewportExtras from '../overlay/resources/EGDeskViewportExtras.sys.mjs';
import * as SurfaceState from '../overlay/resources/EGDeskSurfaceState.sys.mjs';

export function section(s, start, end, from = 0) {
  assert.equal(typeof s, 'string', 'section source must be a string');
  assert.equal(typeof start, 'string', 'section start marker must be a string');
  assert.equal(typeof end, 'string', 'section end marker must be a string');
  assert.ok(Number.isInteger(from) && from >= 0, 'section offset must be a non-negative integer');
  const a = s.indexOf(start, from);
  assert.ok(a >= 0, start);
  const b = s.indexOf(end, a + start.length);
  assert.ok(b > a, start);
  return s.slice(a, b);
}

// Run production animate, apply, semantic render, edge render and geometry functions.
// Fake CSS pixels and a dirty-layout bit model an engine flush, not Gecko timing.
// The browser adapter returns fixture text metrics. Other optional flags are off.
export function run(src, on, { onsite = false, immediate = false, fullscreenFit = false, jumpZoom = null, reverse = null, longPan = false, hook = false, hz = 120, zoomComposite = false, look = true } = {}) {
  assert.equal(typeof src, 'string', 'harness requires surface source string');
  if (typeof hz !== 'number' || !Number.isFinite(hz) || hz <= 0) {
    throw new RangeError('hz must be a positive finite number');
  }
  if (reverse !== null && (!Array.isArray(reverse) || reverse.length !== 2
      || !reverse.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0))) {
    throw new RangeError('reverse must be a pair of positive finite numbers');
  }
  if (jumpZoom !== null && (typeof jumpZoom !== 'number' || !Number.isFinite(jumpZoom) || jumpZoom <= 0)) {
    throw new RangeError('jumpZoom must be a positive finite number');
  }
  const opt = src.includes('function cameraBatchTick(');
  const frames = new Map(), entries = new Map(), clusterButtons = new Map(), byId = new Map();
  const css = [], movingClass = [], classEvents = [];
  const samples = [], placements = [], exact = [], dots = [], hooks = [], edgeSamples = new Set(); let tick = 0, seq = 0, dirty = false, reads = 0, flushes = 0, offsets = 0;
  const write = () => { dirty = true; };
  const read = () => { reads++; if (dirty) { flushes++; dirty = false; } };
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const props = () => new Proxy({}, { set(o, k, v) { const prev = Object.hasOwn(o, k) ? o[k] : undefined; if (prev !== v) write(); o[k] = v; return true; } });
  function node(id, box = rect(0, 0, 8, 8)) {
    const attrs = new Map(), style = props(); style.setProperty = (k, v) => { style[k] = v; };
    const n = { id, style, dataset: props(), classList: { contains: () => false }, isConnected: true, textContent: '',
      getBoundingClientRect() { read(); return box; }, getAttribute: k => attrs.get(k), hasAttribute: k => attrs.has(k),
      setAttribute(k, v) { if (attrs.get(k) !== v) write(); attrs.set(k, v); }, remove: write, addEventListener() {}, appendChild: write };
    for (const k of ['offsetLeft', 'offsetTop', 'offsetWidth', 'offsetHeight']) Object.defineProperty(n, k, { get() { offsets++; read(); return 0; } });
    n.children = [];
    n.removeAttribute = k => { if (attrs.delete(k)) write(); };
    n.contains = child => n === child || n.children.some(c => c.contains(child));
    n.querySelectorAll = () => n.children.flatMap(c => [...(c.control ? [c] : []), ...c.querySelectorAll()]);
    n.appendChild = child => { n.children.push(child); child.parentNode = n; child.isConnected = true; write(); return child; };
    n.remove = () => {
      if (document.activeElement && n.contains(document.activeElement)) document.activeElement = null;
      if (n.parentNode) n.parentNode.children = n.parentNode.children.filter(c => c !== n);
      n.parentNode = null;
      n.isConnected = false;
      write();
    };
    n.getAttribute = k => attrs.get(k) ?? null;
    n.replaceChildren = (...children) => {
      for (const old of n.children) { old.parentNode = null; old.isConnected = false; }
      n.children.length = 0;
      children.forEach(n.appendChild);
    };
    n.focus = () => { document.activeElement = n; };
    if (id) byId.set(id, n);
    return n;
  }
  const window = { innerWidth: 1280, innerHeight: 720,
    requestAnimationFrame(fn) { frames.set(++seq, fn); return seq; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const document = { getElementById: id => byId.get(id), activeElement: null, hidden: false,
    documentElement: node('root'), addEventListener() {}, removeEventListener() {} };
  const state = { pan: { x: 0, y: 0 }, panTarget: { x: -160, y: 24 }, zoom: 1, zoomTarget: .65, pureZoom: false, surface: {}, agenda: {}, codex: {} };
  for (const [id, box] of [['rail', rect(0, 0, 1280, 24)], ['dock', rect(400, 680, 480, 40)], ['bag', rect(0, 200, 20, 300)], ['hud', rect(1150, 50, 130, 600)]]) {
    node({ rail: 'egd-desk-rail', dock: 'egd-dock', bag: 'egd-preset-bag', hud: 'egd-hud' }[id], box);
  }
  if (reverse) { state.zoom = reverse[0]; state.zoomTarget = reverse[1]; state.panTarget = { ...state.pan }; }
  if (longPan) { state.zoomTarget = state.zoom; state.panTarget.x = -10; }
  for (let i = 0; i < (reverse || longPan || fullscreenFit ? 1 : 26); i++) {
    const x = longPan ? 1350 : (i % 7) * 300, y = Math.floor(i / 7) * 200, w = fullscreenFit ? 8500 : 340, h = fullscreenFit ? 4000 : 220;
    const card = node('card' + i, rect(x, y, w, h));
    card.getBoundingClientRect = () => { read(); return rect(x * state.zoom + state.pan.x, y * state.zoom + state.pan.y, w * state.zoom, h * state.zoom); };
    Object.assign(card.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
    if (!reverse && !fullscreenFit && i < 4) card._browserPresentation = { layout() {}, font: () => card.getBoundingClientRect().width / 30 };
    const body = card.appendChild(node()), control = body.appendChild(node()), proxy = card.appendChild(node());
    control.control = true;
    entries.set(card, { card, body, control, proxy, label: node(), source: node(), bodyFontPx: 14, kind: !reverse && !fullscreenFit && i < 4 ? 'browser' : 'memo' });
  }
  const layer = node('egd-canvas-layer'); layer.querySelectorAll = selector => {
    if (!selector.includes('egd-canvas-card')) return [];
    edgeSamples.add(tick); return [...entries.keys()];
  };
  const noop = () => {}, viewport = node(), edgeDotsHost = node();
  for (const [node, label] of [[layer, 'layer'], [viewport, 'viewport']]) {
    node.style.setProperty = (k, v) => { css.push([tick, label, k, v]); node.style[k] = v; };
  }
  for (const [node, label] of [[viewport, 'viewport'], [document.documentElement, 'root']]) {
    const active = new Set();
    node.classList = { contains: c => active.has(c), add(c) { if (!active.has(c)) { write(); active.add(c); classEvents.push([tick,label,c,true]); } },
      remove(c) { if (active.delete(c)) { write(); classEvents.push([tick,label,c,false]); } } };
  }
  const ctx = { state, designVirtualWatch: { isOn: () => look }, window, document, entries, clusterButtons, layer, viewport, CanvasLayout, ViewportExtras, SurfaceState,
    coarsePointer: null, detailWidth: 240, detailHeight: 180, typeLabels: {}, titleFor: e => e.card.id, authorVisible: () => true,
    syncEntries: () => exact.push(tick), setBriefingIdentity: noop,
    browserPresentationMayNeedMetrics: () => false, MutationObserver: class { observe() {} disconnect() {} }, syncReadingViewport: noop, watchReadingGeometry: noop,
    refreshDeskMinimap: noop, syncReturnButton: noop, syncCardFullscreenLayout: noop, scheduleViewportBoardSync: noop,
    AgentOn, AGENT_ONSITE_DIR_GLYPHS: {}, agentOnsiteFaceNode: () => node(),
    agentOnsiteController: () => ({ edgeInfo: id => longPan && id === 'card0' ? { state: 'working', name: 'Agent', colorSlot: 1, face: { text: 'A' } } : null }),
    agentOnsitePresenceOn: () => onsite, ambientChromeScheduleSync: noop, zoomValue: node(), edgeDotsHost, el: () => node(),
    recordPre: () => { write(); hooks.push(['pre',tick]); }, recordPost: () => hooks.push(['post',tick]),
    minimapEntityTitle: n => n.id, windowAttentionSets: () => ({}), SurfaceKeys: { windowPriorityRank: () => 2 },
    prefersReducedMotion: () => false, ZOOM_MIN: .01, ZOOM_MAX: 4, PAN_SMOOTHING: .24, ZOOM_SMOOTHING: .22, parsePxNumber: (s, f) => Number.isFinite(parseFloat(s)) ? parseFloat(s) : f,
    performance: { now: () => tick * 1000 / hz } };
  const fn = name => section(src, '  function ' + name + '(', '\n  }', 0) + '\n  }';
  const semantic = src.indexOf('  function installSemanticZoom(');
  const pieces = [fn('isCardFullscreen'), fn('safeViewportRect'), fn('persistentEntityGeometry'), section(src, '    const screenRect =', '    const authorVisible =', semantic),
    section(src, '    const tabStopSelector =', '    const add = card =>', semantic),
    section(src, '    const render = () => {', '\n    syncEntries();', semantic), 'state.renderSemanticProjections = render;',
    section(src, '    function apply() {\n      ', '    const scheduleAnimate =').replace('      apply();\n', hook ? '      recordPre(); apply(); recordPost();\n' : '      apply();\n'),
    section(src, '    const setCanvasViewportTarget =', '    state.setCanvasViewportTarget = setCanvasViewportTarget;'),
    section(src, '    let edgeDotsFrame =', '    state.refreshCanvasEdgeDots =')];
  pieces.push('let agentOnsiteLastRawDots = null;', section(src, '  function agentOnsiteDecorateEdgeDot(', '  function agentOnsiteOnEdgeDotClick('));
  if (opt) pieces.push(section(src, '  let cameraBatchEnabled =', '  // EGD-DESIGN-V9-CAMERABATCH-JS-END'),
    `cameraBatchPrepare = () => cameraBatchPlan(entries, clusterButtons, screenRect, place, false, detailWidth, detailHeight, viewport); bridgeCameraBatchField({ capabilities: { perfCameraBatch: ${Boolean(on)} } });`);
  if (src.includes('  function perfZoomCompositeFrame(')) pieces.push(
    section(src, '  const PERF_ZOOM_COMPOSITE_ROOT_CLASS =', '  // EGD-DESIGN-V9-PERFZOOMCOMPOSITE-JS-END'),
    'bridgePerfZoomCompositeField({ capabilities: { perfZoomComposite: ' + Boolean(zoomComposite) + ' } });');
  const api = Function(...Object.keys(ctx), pieces.join('\n') + '\nreturn { render, renderEdgeDots, animateToTargets, apply, setCanvasViewportTarget };')(...Object.values(ctx));
  api.render();
  if (longPan) { api.renderEdgeDots(); assert.equal(edgeDotsHost.children[0]?.dataset.side, 'right'); }
  exact.length = 0; window.requestAnimationFrame(api.animateToTargets);
  while (frames.size && tick < 220) {
    tick++; dirty = false; reads = 0; flushes = 0; offsets = 0;
    if (reverse && tick === 16) state.zoomTarget = .32;
    if (longPan && tick <= 120) state.panTarget.x = -tick * 20;
    for (const [id, callback] of [...frames]) if (frames.delete(id)) callback();
    if ((immediate || fullscreenFit || jumpZoom !== null) && tick === 4) {
      if (fullscreenFit) state.cardFullscreen = { cardId: 'card0' };
      api.setCanvasViewportTarget({ pan: state.panTarget, zoom: fullscreenFit ? .148235 : jumpZoom ?? state.zoomTarget }, { immediate: true });
    }
    movingClass.push(viewport.classList.contains('egd-camera-moving'));
    dots.push(edgeDotsHost.children.map(n => [n.dataset.targetId, n.dataset.side, n.style.left, n.style.top, n.dataset.agentOnsite]));
    samples.push([reads, flushes, offsets]); placements.push(layer.style.transform);
  }
  assert.ok(tick < 220);
  return { css, movingClass, classEvents, samples, placements, exact, dots, hooks, edgeSamples: [...edgeSamples], access: [...entries.values()].map(e => [e.level, e.body.hasAttribute('inert'), e.body.getAttribute('aria-hidden'), e.control.getAttribute('tabindex')]), levels: [...entries.values()].map(e => [e.level, e.proxy.hidden, e.proxy.style.width]),
    final: [state.pan.x, state.pan.y, state.zoom] };
}
