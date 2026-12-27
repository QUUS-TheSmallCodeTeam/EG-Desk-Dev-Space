// Round 20261220 lane wheel: headless real Firefox (Gecko) verification of:
//  1) Continuous Focus 2-split wheel (active Card A -> split Card B within 60ms) scrolling real Gecko scrollboxes,
//  2) Top fixed bars (#egd-edge-context-bar, #egd-desk-rail) plain & Ctrl/Meta wheel isolation via real sendWheelEvent,
//  3) Single wheel event non-duplication across document capture + card capture listeners,
//  4) Active pan origin preservation across zoom + window blur cleanup on real DOM events.
// Runs in an ephemeral isolated Firefox profile (Marionette port 0); never touches live Firefox or 39218/39219.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';

import * as M from './egdesk-desk-wheel-card-matrix.support.mjs';
import { findFirefoxBinary, geckoSkipReason } from './egdesk-headless-gecko.support.mjs';

const FORBIDDEN_PORTS = new Set([2828, 39218, 39219, 39228, 39229]);
const src = M.surfaceSource();
const core = M.cutWheelCore(src);

function buildProbeBundle() {
  const docWheelStart = src.indexOf("    document.addEventListener('wheel', (ev) => {");
  const docWheelEnd = src.indexOf('\n    }, { passive: false, capture: true });', docWheelStart);
  assert.ok(docWheelStart > 0 && docWheelEnd > docWheelStart);
  const docWheelListener = src.slice(docWheelStart, docWheelEnd + '\n    }, { passive: false, capture: true });'.length);

  const zoomBlock = M.cutBlock(src, 'const zoomCanvasByFactor = (factor, cx, cy) => {').text;
  const ptrStart = src.indexOf('    const beginCanvasPan = (ev) => {');
  const ptrEnd = src.indexOf('\n    // Global wheel capture:', ptrStart);
  const pointerBlock = src.slice(ptrStart, ptrEnd);
  const blurStart = src.indexOf("    window.addEventListener('blur', () => {", ptrEnd);
  const blurOpen = src.indexOf('{', blurStart);
  const blurBlock = src.slice(blurStart, M.matchBrace(src, blurOpen) + 3);
  const chatHandler = core.cardHandlers.find(t => !/xulBrowser/.test(t));

  return {
    idleMs: core.idleMs,
    routerCode: [
      core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane,
      core.guard, core.allowActive, core.allowHud,
      core.session, core.reset, core.resolveOwner,
      core.router,
      'const terminalFrameWheelResults = new WeakMap();',
      core.terminalRoute,
      docWheelListener,
      'return { routeCanvasWheel, wheelSession, resetWheelSession };',
    ].join('\n'),
    cardHandlerCode: [
      core.unified, core.focusOrDock, core.sideDockWheel, core.fullscreenPane,
      chatHandler,
      'return { routeWheelToCanvas };',
    ].join('\n'),
    panZoomCode: [
      zoomBlock,
      pointerBlock,
      blurBlock,
      'return { zoomCanvasByFactor };',
    ].join('\n'),
  };
}

function userJs() {
  const prefs = [
    ['marionette.port', 0], ['browser.startup.page', 0], ['browser.startup.homepage', 'about:blank'],
    ['browser.shell.checkDefaultBrowser', false], ['browser.sessionstore.resume_from_crash', false],
    ['app.update.enabled', false], ['toolkit.telemetry.enabled', false], ['datareporting.policy.dataSubmissionEnabled', false],
    ['network.proxy.type', 1], ['network.proxy.http', '127.0.0.1'], ['network.proxy.http_port', 1],
    ['network.proxy.ssl', '127.0.0.1'], ['network.proxy.ssl_port', 1], ['network.proxy.no_proxies_on', 'localhost, 127.0.0.1'],
    ['network.dns.disablePrefetch', true], ['network.prefetch-next', false], ['services.settings.server', ''],
    ['browser.newtabpage.enabled', false], ['extensions.update.enabled', false],
    ['general.smoothScroll', false],
    // Allow immediate hit-test target change between consecutive sendWheelEvent calls (simulating pointer crossing panes within 140ms).
    ['mousewheel.transaction.timeout', 0],
    // Firefox then says when that transaction has ended (MozMouseScrollTransactionTimeout), so the second wheel never leaves before it.
    ['test.mousescroll', true],
  ];
  return prefs.map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n';
}

async function launchGecko() {
  const binary = findFirefoxBinary();
  if (!binary) { const e = new Error('Firefox unavailable'); e.code = 'EGECKO_UNAVAILABLE'; throw e; }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'r1220-wheel-gecko-'));
  fs.writeFileSync(path.join(profile, 'user.js'), userJs());
  const proc = spawn(binary, ['-headless', '-no-remote', '-new-instance', '-profile', profile, '-marionette'], {
    stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
  });
  const closed = new Promise(r => proc.once('close', r));
  const portFile = path.join(profile, 'MarionetteActivePort');
  const deadline = Date.now() + 20000;
  let port = 0;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) throw new Error('firefox exited early');
    if (fs.existsSync(portFile)) {
      const raw = fs.readFileSync(portFile, 'utf8').trim();
      if (/^\d+$/.test(raw)) { port = Number(raw); break; }
    }
    await new Promise(r => setTimeout(r, 30));
  }
  if (!port || FORBIDDEN_PORTS.has(port)) throw new Error(`bad marionette port ${port}`);
  const sock = net.connect(port, '127.0.0.1');
  let buf = Buffer.alloc(0);
  let seq = 0;
  const waiters = new Map();
  let ready;
  const readyP = new Promise(r => { ready = r; });
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf(':'); if (sep < 0) return;
      const len = parseInt(buf.subarray(0, sep).toString('ascii'), 10);
      if (buf.length < sep + 1 + len) return;
      const msg = JSON.parse(buf.subarray(sep + 1, sep + 1 + len).toString('utf8'));
      buf = buf.subarray(sep + 1 + len);
      if (!Array.isArray(msg)) { ready(); continue; }
      const [, id, err, res] = msg;
      const w = waiters.get(id);
      if (!w) continue;
      waiters.delete(id);
      if (err) w.reject(new Error(`${err.error}: ${err.message}`)); else w.resolve(res);
    }
  });
  await readyP;
  const send = (command, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    waiters.set(id, { resolve, reject });
    const wire = JSON.stringify([0, id, command, params]);
    sock.write(`${Buffer.byteLength(wire)}:${wire}`);
  });
  await send('WebDriver:NewSession', { capabilities: { alwaysMatch: { 'moz:accessibilityChecks': false } } });
  await send('WebDriver:SetTimeouts', { script: 30000, pageLoad: 30000 });
  await send('WebDriver:SetWindowRect', { width: 1280, height: 760 });
  await send('Marionette:SetContext', { value: 'chrome' });
  const chromeRaw = async (scriptBody) => {
    const res = await send('WebDriver:ExecuteAsyncScript', {
      script: `const done = arguments[arguments.length - 1]; Promise.resolve().then(async () => {\n${scriptBody}\n}).then(v => done(JSON.stringify(v ?? null)), e => done(JSON.stringify({ __error: String(e) + '\\n' + String(e && e.stack || '') })));`,
      args: [],
      sandbox: 'system',
    });
    const v = JSON.parse(res.value);
    if (v && v.__error) throw new Error(v.__error);
    return v;
  };
  const close = async () => {
    try { await Promise.race([send('Marionette:Quit', { flags: ['eForceQuit'] }), new Promise(r => setTimeout(r, 1500))]); } catch {}
    try { sock.destroy(); } catch {}
    await Promise.race([closed, new Promise(r => setTimeout(r, 1500))]);
    if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGTERM'); } catch {} await Promise.race([closed, new Promise(r => setTimeout(r, 1500))]); }
    if (proc.exitCode === null && proc.signalCode === null) { try { proc.kill('SIGKILL'); } catch {} }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
  };
  return { chromeRaw, close };
}

function buildGeckoProbeScript(bundle) {
  return `
  const doc = document;
  const NS = 'http://www.w3.org/1999/xhtml';
  const mk = (tag, attrs = {}, css = '') => {
    const el = doc.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') el.className = v;
      else el.setAttribute(k, v);
    }
    if (css) el.style.cssText = css;
    return el;
  };
  const host = mk('div', { id: 'r1220-wheel-probe-host' },
    'position:fixed;inset:0;z-index:2147483640;background:#fff;pointer-events:auto;');
  const viewport = mk('div', { id: 'egd-canvas-viewport' }, 'position:fixed;inset:0;pointer-events:auto;');
  const layer = mk('div', { id: 'egd-canvas-layer' }, 'position:absolute;inset:0;pointer-events:auto;');
  viewport.appendChild(layer);

  const makeScrollCard = (id, cls, leftPx) => {
    const card = mk('div', { id, class: 'egd-canvas-card egd-desk-window ' + cls },
      'position:absolute;left:' + leftPx + 'px;top:140px;width:420px;height:360px;display:flex;flex-direction:column;background:#f4f4f4;');
    const header = mk('div', { class: 'egd-card-header' }, 'height:32px;flex:0 0 auto;background:#ddd;');
    const body = mk('div', { class: 'egd-card-body' }, 'position:relative;width:420px;height:320px;overflow:hidden;display:block;');
    const scroller = mk('div', { class: 'egd-result-body' }, 'width:420px;height:320px;overflow-y:scroll;display:block;');
    const filler = mk('div', {}, 'width:400px;height:2400px;display:block;background:linear-gradient(#eef,#ccd);');
    scroller.appendChild(filler);
    body.appendChild(scroller);
    card.appendChild(header);
    card.appendChild(body);
    return { card, header, body, scroller };
  };

  const cardA = makeScrollCard('r1220-card-a', 'egd-result-card egd-card-fullscreen', 40);
  const cardB = makeScrollCard('r1220-card-b', 'egd-memo-card egd-card-focus-split-secondary', 520);
  layer.appendChild(cardA.card);
  layer.appendChild(cardB.card);

  const deskRail = mk('div', { id: 'egd-desk-rail' },
    'position:fixed;top:0;left:0;right:0;height:52px;z-index:2147483645;background:#eee;pointer-events:auto;');
  const edgeBar = mk('div', { id: 'egd-edge-context-bar' },
    'position:fixed;top:60px;left:440px;width:400px;height:36px;z-index:2147483646;background:#efe;pointer-events:auto;');
  const edgeBtn = mk('button', { type: 'button', class: 'egd-ecb-btn' }, 'width:120px;height:28px;');
  edgeBtn.textContent = 'Test';
  edgeBar.appendChild(edgeBtn);
  const marquee = mk('div', { id: 'egd-selection-marquee' }, 'display:none;position:fixed;');

  host.appendChild(viewport);
  host.appendChild(deskRail);
  host.appendChild(edgeBar);
  host.appendChild(marquee);
  doc.documentElement.appendChild(host);

  const calls = { pan: 0, zoom: 0, cardPan: 0 };
  const state = {
    activeEntityId: 'r1220-card-a',
    cardFullscreen: { cardId: 'r1220-card-a', mode: 'focus', split: { cardId: 'r1220-card-b' } },
    activeTool: 'select',
    panModifier: false,
    pan: { x: 0, y: 0 },
    panTarget: { x: 0, y: 0 },
    zoom: 0.55,
    zoomTarget: 0.55,
    surface: { initialBrowserFocus: false },
    codex: { boardDrawUi: false },
    humCard() {},
    panCanvasByWheel: () => { calls.cardPan += 1; },
    expandCanvasSelection: hits => hits,
  };

  const addedDocListeners = [];
  const addedWinListeners = [];
  const trackedDoc = {
    get documentElement() { return doc.documentElement; },
    getElementById: (id) => doc.getElementById(id),
    querySelector: (sel) => doc.querySelector(sel),
    querySelectorAll: (sel) => doc.querySelectorAll(sel),
    addEventListener: (type, fn, opts) => { addedDocListeners.push([type, fn, opts]); doc.addEventListener(type, fn, opts); },
    removeEventListener: (type, fn, opts) => doc.removeEventListener(type, fn, opts),
  };
  const trackedWin = {
    get innerWidth() { return window.innerWidth; },
    get innerHeight() { return window.innerHeight; },
    getComputedStyle: (el) => window.getComputedStyle(el),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
    addEventListener: (type, fn, opts) => { addedWinListeners.push([type, fn, opts]); window.addEventListener(type, fn, opts); },
    removeEventListener: (type, fn, opts) => window.removeEventListener(type, fn, opts),
  };

  // The session window (140ms) is measured with this clock, so a busy computer cannot stretch the 60ms between the two wheels.
  const clock = { ms: 1000, now() { return this.ms; } };
  const routerApi = ((
    document, window, Element, state, performance, WHEEL_SESSION_IDLE_MS,
    readSurfacePref, servicesRef, panCanvasByWheel, zoomCanvasByWheel,
    cardChromeLayerOn, cardChromeLayerModule
  ) => {
${bundle.routerCode}
  })(
    trackedDoc, trackedWin, Element, state, clock, ${bundle.idleMs},
    () => '', () => ({ prefs: { getStringPref: (_k, f) => f } }),
    () => { calls.pan += 1; }, () => { calls.zoom += 1; },
    () => false, null
  );

  const cardAHandler = ((state, card, body, performance, readSurfacePref, servicesRef) => {
${bundle.cardHandlerCode}
  })(state, cardA.card, cardA.body, clock, () => '', () => ({ prefs: { getStringPref: (_k, f) => f } }));
  cardA.card.addEventListener('wheel', cardAHandler.routeWheelToCanvas, { passive: false, capture: true });

  const panZoomApi = ((
    viewport, layer, marquee, window, document, state, frame,
    ZOOM_MIN, ZOOM_MAX, ChromeUtils, SurfaceState, DOCK_ANNOTATION_SELECTOR,
    dockAnnotationsHidden, isCardFullscreen, syncPanModeCursor, scheduleAnimate,
    apply, exitCardFullscreen, enterLocalDesk, resetWheelSession,
    finishCanvasLabelEdits, setActiveEntity, setSelectedEntities,
    boardDrawBegins, activeToolIsShape, shapeTypeForTool, viewportToCanvasPoint,
    createCanvasShape, beginCanvasLabelEdit, updateCanvasPathGeometry,
    updateCanvasShapeGeometry, markAgendaDirty, readSurfacePref
  ) => {
${bundle.panZoomCode}
  })(
    viewport, layer, marquee, trackedWin, doc, state, 0,
    0.01, 4, null, { CANVAS_PATH_MAX_POINTS: 500, simplifyCanvasPath: p => p }, '.egd-canvas-shape',
    () => false, () => false, () => {}, () => {},
    () => {}, () => {}, () => {}, routerApi.resetWheelSession,
    () => false, (e) => { state.activeEntityId = e?.id || null; }, () => {},
    () => false, () => false, () => 'rect', (x, y) => ({ x, y }),
    () => mk('div', { class: 'egd-canvas-shape' }), () => {}, () => {}, () => {}, () => {}, () => null
  );

  const wu = window.windowUtils;
  // True once the event has come, false when it has not come in 10s: a wait for a signal, so the speed of the computer does not matter.
  const happens = (target, type) => new Promise((resolve) => {
    const onEvent = () => { window.clearTimeout(limit); resolve(true); };
    const limit = window.setTimeout(() => { target.removeEventListener(type, onEvent, true); resolve(false); }, 10000);
    target.addEventListener(type, onEvent, { capture: true, once: true });
  });
  const waitFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  const centerOf = (el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)];
  };

  try {
    await waitFrame();
    // 1) Continuous Focus 2-split wheel: Card A -> immediately Card B (< 60ms)
    const [ax, ay] = centerOf(cardA.scroller);
    const [bx, by] = centerOf(cardB.scroller);
    let wheelAPrevented = null;
    let wheelBPrevented = null;
    const obsA = (ev) => { wheelAPrevented = ev.defaultPrevented; };
    const obsB = (ev) => { wheelBPrevented = ev.defaultPrevented; };
    cardA.scroller.addEventListener('wheel', obsA, { passive: true });
    cardB.scroller.addEventListener('wheel', obsB, { passive: true });
    const tA = clock.now();
    const hitA = doc.elementFromPoint(ax, ay)?.closest?.('.egd-canvas-card')?.id || null;
    const hitB = doc.elementFromPoint(bx, by)?.closest?.('.egd-canvas-card')?.id || null;
    const ended = happens(doc, 'MozMouseScrollTransactionTimeout');
    const moved = [happens(cardA.scroller, 'scroll'), happens(cardB.scroller, 'scroll')];
    wu.sendWheelEvent(ax, ay, 0, 120, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0x0001);
    const ownerAfter1 = routerApi.wheelSession.owner;
    // 60ms later by the clock of the session, and only once Gecko's transaction has cleared: from here it hit-tests Card B.
    const transactionEnded = await ended;
    clock.ms += 60;
    const dtAB = clock.now() - tA;
    wu.sendWheelEvent(bx, by, 0, 120, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0x0001);
    // Firefox moves a pane some time after the wheel event itself: the positions are read once both panes have said they moved.
    await Promise.all(moved);
    await waitFrame();
    const topAAfter1 = cardA.scroller.scrollTop;
    const topBAfter2 = cardB.scroller.scrollTop;
    cardA.scroller.removeEventListener('wheel', obsA);
    cardB.scroller.removeEventListener('wheel', obsB);
    const panAfterSplit = calls.pan + calls.cardPan;

    // 2) Top fixed bars (#egd-edge-context-bar & #egd-desk-rail): plain + Ctrl + Meta
    await new Promise(r => setTimeout(r, 25));
    const [ex, ey] = centerOf(edgeBtn);
    const [rx, ry] = centerOf(deskRail);
    const prevPan = calls.pan;
    const prevZoom = calls.zoom;
    let ctrlPreventedEdge = null;
    let metaPreventedRail = null;
    const observeEdge = (ev) => { if (ev.ctrlKey) ctrlPreventedEdge = ev.defaultPrevented; };
    const observeRail = (ev) => { if (ev.metaKey) metaPreventedRail = ev.defaultPrevented; };
    // Attached after routerApi on document capture so stopPropagation does not hide defaultPrevented from sibling listeners on document.
    doc.addEventListener('wheel', observeEdge, { capture: true, passive: true });
    wu.sendWheelEvent(ex, ey, 0, 80, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0x0001);
    const ownerAfterEdgePlain = routerApi.wheelSession.owner;
    await new Promise(r => setTimeout(r, 25));
    wu.sendWheelEvent(ex, ey, 0, -60, 0, WheelEvent.DOM_DELTA_PIXEL, 2, 0, 0, 0x0001);
    doc.removeEventListener('wheel', observeEdge, { capture: true });
    doc.addEventListener('wheel', observeRail, { capture: true, passive: true });
    await new Promise(r => setTimeout(r, 25));
    wu.sendWheelEvent(rx, ry, 0, -60, 0, WheelEvent.DOM_DELTA_PIXEL, 8, 0, 0, 0x0001);
    doc.removeEventListener('wheel', observeRail, { capture: true });
    const topBarPanDelta = calls.pan - prevPan;
    const topBarZoomDelta = calls.zoom - prevZoom;

    // 3) Single Desk wheel event non-duplication across document capture + card capture
    state.cardFullscreen = null;
    cardA.card.classList.remove('egd-card-fullscreen');
    routerApi.resetWheelSession();
    const panBeforeDedup = calls.pan;
    const cardPanBeforeDedup = calls.cardPan;
    wu.sendWheelEvent(ax, ay, 0, 60, 0, WheelEvent.DOM_DELTA_PIXEL, 0, 0, 0, 0x0001);
    const dedupDocPan = calls.pan - panBeforeDedup;
    const dedupCardPan = calls.cardPan - cardPanBeforeDedup;

    // 4) Section 5 & 5.1 on real DOM events: hold middle pan -> zoom 1.25x -> +10px move -> blur cleanup
    state.pan = { x: 0, y: 0 };
    state.panTarget = { x: 0, y: 0 };
    state.zoom = 0.55;
    state.zoomTarget = 0.55;
    viewport.dispatchEvent(new MouseEvent('mousedown', { button: 1, buttons: 4, clientX: 400, clientY: 300, bubbles: true, cancelable: true }));
    panZoomApi.zoomCanvasByFactor(1.25, 400, 300);
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 4, clientX: 410, clientY: 300, bubbles: true }));
    const panXAfterHoldZoomMove = state.panTarget.x;
    window.dispatchEvent(new Event('blur'));
    const draggingAfterBlur = doc.documentElement.dataset.egdPanDragging ?? null;
    window.dispatchEvent(new MouseEvent('mousemove', { buttons: 0, clientX: 520, clientY: 300, bubbles: true }));
    const panXAfterBlurMove = state.panTarget.x;

    return {
      hitA,
      hitB,
      winSize: [window.innerWidth, window.innerHeight],
      rectB: cardB.scroller.getBoundingClientRect().toJSON(),
      dtAB,
      transactionEnded,
      wheelAPrevented,
      wheelBPrevented,
      topAAfter1,
      ownerAfter1,
      topBAfter2,
      panAfterSplit,
      ownerAfterEdgePlain,
      topBarPanDelta,
      topBarZoomDelta,
      ctrlPreventedEdge,
      metaPreventedRail,
      dedupDocPan,
      dedupCardPan,
      panXAfterHoldZoomMove,
      draggingAfterBlur,
      panXAfterBlurMove,
    };
  } finally {
    for (const [type, fn, opts] of addedDocListeners) doc.removeEventListener(type, fn, opts);
    for (const [type, fn, opts] of addedWinListeners) window.removeEventListener(type, fn, opts);
    delete doc.documentElement.dataset.egdPanDragging;
    host.remove();
  }
  `;
}

test('Headless Gecko: continuous Focus split wheel, top fixed bar isolation, non-duplication, and pan-zoom/blur cleanup', { timeout: 120000 }, async (t) => {
  let s;
  try { s = await launchGecko(); } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) { t.skip(reason); return; }
    throw error;
  }
  try {
    const bundle = buildProbeBundle();
    const res = await s.chromeRaw(buildGeckoProbeScript(bundle));
    assert.equal(res.transactionEnded, true, 'Firefox ended the wheel transaction of Card A before the second wheel');
    assert.ok(res.dtAB < 140, `Card B wheel arrived inside 140ms session window (dt=${res.dtAB}ms, res=${JSON.stringify(res)})`);
    assert.equal(res.wheelAPrevented, false, `Card A wheel was not swallowed (res=${JSON.stringify(res)})`);
    assert.equal(res.wheelBPrevented, false, `Continuous Card B wheel was not swallowed (res=${JSON.stringify(res)})`);
    assert.ok(res.topAAfter1 > 0, `Card A real Gecko scrollbox scrolled (got ${res.topAAfter1})`);
    assert.equal(res.ownerAfter1, 'entity');
    assert.ok(res.topBAfter2 > 0, `Continuous wheel within 60ms scrolled split Card B real Gecko scrollbox (got ${res.topBAfter2})`);
    assert.equal(res.panAfterSplit, 0, 'No canvas pan during Focus 2-split continuous scroll');

    assert.equal(res.ownerAfterEdgePlain, null, 'Plain wheel on #egd-edge-context-bar resets wheel session');
    assert.equal(res.topBarPanDelta, 0, 'Top fixed bars never pan canvas on plain or Ctrl/Meta wheel');
    assert.equal(res.topBarZoomDelta, 0, 'Top fixed bars never zoom canvas on Ctrl/Meta wheel');
    assert.equal(res.ctrlPreventedEdge, true, 'Ctrl+wheel on #egd-edge-context-bar is defaultPrevented');
    assert.equal(res.metaPreventedRail, true, 'Meta+wheel on #egd-desk-rail is defaultPrevented');

    assert.equal(res.dedupDocPan, 1, 'Document capture pans Desk wheel once');
    assert.equal(res.dedupCardPan, 0, 'Card capture listener never double-pans the same event');

    assert.ok(Math.abs(res.panXAfterHoldZoomMove - (-90)) < 1e-9, `Hold+zoom+10px move keeps -90 (got ${res.panXAfterHoldZoomMove})`);
    assert.equal(res.draggingAfterBlur, null, 'Window blur clears pan dragging state');
    assert.ok(Math.abs(res.panXAfterBlurMove - (-90)) < 1e-9, `No ghost pan after blur (got ${res.panXAfterBlurMove})`);
  } finally {
    await s.close();
  }
});
