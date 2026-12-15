// 임시 이름: egdesk-rail-resize.test.mjs (Lane RAILRESIZE, IE2E 7장 D4 + 참고 N1).
// Verifies:
//   1. D4: All 8px of the active card east resize handle (.egd-card-chrome-resize-e) receive resize input
//      across 0.4x / 1x / 2x (including fractional .4 right edges), while #egd-card-scroll-rail hover cushion
//      (top/right/bottom), step click, track click, and thumb drag keep working.
//   2. N1: Resizing content-box cards (e.g. .egd-browser-card with 1px border) and border-box cards
//      (.egd-chat-card) produces exact world delta = screenDelta / zoom (0px +2px border-box inflation),
//      including east, SE, and west edge anchor stability.
//   3. CSS V9 block hygiene (EGD-DESIGN-V9-RAILRESIZE-BEGIN/END before EGD-DESIGN-VIRTUAL-END, registered in EXTRA_STRIP_BLOCK_NAMES).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import * as ChromeOverlays from '../overlay/resources/EGDeskCardChromeOverlays.sys.mjs';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8').replace(/\r\n/g, '\n');

const toDataUrl = (source) => `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
const chromeLayerDataUrl = toDataUrl(readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeLayer.sys.mjs'), 'utf8'));
const chromeOverlaysDataUrl = toDataUrl(readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardChromeOverlays.sys.mjs'), 'utf8'));
const systemTimerDataUrl = toDataUrl(readFileSync(path.join(appDir, 'overlay/resources/EGDeskSystemTimer.sys.mjs'), 'utf8'));
const scrollRailDataUrl = toDataUrl(
  readFileSync(path.join(appDir, 'overlay/resources/EGDeskCardScrollRail.sys.mjs'), 'utf8')
    .replace("from './EGDeskSystemTimer.sys.mjs'", `from '${systemTimerDataUrl}'`),
);

test('1. V9-RAILRESIZE CSS block keeps left hover cushion at 0 while preserving top/right/bottom cushion and V9 guard hygiene', () => {
  const beginMark = '/* EGD-DESIGN-V9-RAILRESIZE-BEGIN */';
  const endMark = '/* EGD-DESIGN-V9-RAILRESIZE-END */';
  const virtualEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';

  const bIdx = surfaceCss.indexOf(beginMark);
  const eIdx = surfaceCss.indexOf(endMark);
  const vEndIdx = surfaceCss.indexOf(virtualEnd);
  assert.ok(bIdx > 0 && eIdx > bIdx && vEndIdx > eIdx, 'EGD-DESIGN-V9-RAILRESIZE block placed before EGD-DESIGN-VIRTUAL-END');
  // Round 20261215 Main (재개분): later lanes add their own marked V9 blocks after this one (the rule the other V9 block tests use).
  const railTail = surfaceCss.slice(eIdx + endMark.length, vEndIdx);
  assert.ok(railTail.startsWith('\n\n'), 'blank line follows RAILRESIZE-END');
  assert.equal(railTail.replace(/\/\* EGD-DESIGN-V9-([A-Z0-9-]+)-BEGIN \*\/[\s\S]*?\/\* EGD-DESIGN-V9-\1-END \*\//g, '').trim(), '', 'only later V9 blocks sit between RAILRESIZE-END and EGD-DESIGN-VIRTUAL-END');
  assert.match(polishTestSrc, /EXTRA_STRIP_BLOCK_NAMES\s*=\s*\[[^\]]*'RAILRESIZE'/, 'RAILRESIZE registered in EXTRA_STRIP_BLOCK_NAMES');

  const blockCss = surfaceCss.slice(bIdx, eIdx + endMark.length);
  const noComments = blockCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literals in RAILRESIZE block');
  assert.doesNotMatch(noComments, /outline\s*:\s*(?:none|0)\b/i, 'no outline:none in RAILRESIZE block');

  const rules = readCssRules(blockCss);
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0].selectors, [':root.egd-design-virtual #egd-card-chrome-rail-slot > #egd-card-scroll-rail.egd-card-scroll-rail[data-chrome-fixed="1"]::before']);
  assert.equal(Object.fromEntries(rules[0].declarations).inset, '-4px -7px -4px 0');
  assert.deepEqual(rules[1].selectors, [':root.egd-design-virtual #egd-card-chrome-rail-slot > #egd-card-scroll-rail.egd-card-scroll-rail[data-chrome-fixed="1"]']);
  assert.equal(Object.fromEntries(rules[1].declarations).transform, 'translateX(0)');
});

test('2. computeScrollRailScreenGeometry never overlaps 8px east handle across integer and fractional card right edges', () => {
  const vp = { left: 0, top: 0, width: 1280, height: 720 };
  const card = {
    id: 'card-test',
    style: { left: '100px', top: '100px', width: '472px', height: '540px', zIndex: '40020' },
    offsetWidth: 472,
    offsetHeight: 540,
  };

  for (const zoom of [0.4, 1, 2]) {
    for (const frac of [0, 0.1, 0.25, 0.4, 0.49, 0.5, 0.8]) {
      const right = 368 + frac;
      const screenRect = { left: right - 200, top: 140, width: 200, height: 300, right, bottom: 440 };
      const geom = ChromeOverlays.computeScrollRailScreenGeometry(card, vp, { pan: { x: 0, y: 0 }, zoom }, { screenRect });
      assert.ok(geom, `zoom=${zoom}, frac=${frac}: geometry computed`);
      const handleRight = screenRect.right + 8;
      assert.ok(geom.left >= handleRight - 1e-6, `zoom=${zoom}, frac=${frac}: rail.left (${geom.left}) >= handle.right (${handleRight})`);
      if (frac === 0) {
        assert.equal(geom.left, screenRect.right + 8, `zoom=${zoom}: exact 8px gap on integer right edge`);
      }
    }
  }
});

test('3. N1: measureResizeStartCssSize eliminates +2px content-box border inflation while preserving border-box parity', () => {
  // content-box card (e.g. .egd-browser-card: style.width=560, border=1px -> offsetWidth=562)
  const contentCard = {
    offsetWidth: 562,
    offsetHeight: 542,
    style: { width: '560px', height: '540px' },
  };
  const contentStyle = {
    boxSizing: 'content-box',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  };
  assert.deepEqual(CardChromeLayer.measureResizeStartCssSize(contentCard, contentStyle), { width: 560, height: 540 });

  // content-box card with padding + 2px border
  const paddedCard = {
    offsetWidth: 516,
    offsetHeight: 412,
    style: { width: '500px', height: '400px' },
  };
  const paddedStyle = {
    boxSizing: 'content-box',
    borderLeftWidth: '2px',
    borderRightWidth: '2px',
    borderTopWidth: '2px',
    borderBottomWidth: '2px',
    paddingLeft: '6px',
    paddingRight: '6px',
    paddingTop: '4px',
    paddingBottom: '4px',
  };
  assert.deepEqual(CardChromeLayer.measureResizeStartCssSize(paddedCard, paddedStyle), { width: 500, height: 400 });

  // border-box card (e.g. .egd-chat-card: style.width=472, border=1px -> offsetWidth=472)
  const borderBoxCard = {
    offsetWidth: 472,
    offsetHeight: 540,
    style: { width: '472px', height: '540px' },
  };
  const borderBoxStyle = {
    boxSizing: 'border-box',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
  };
  assert.deepEqual(CardChromeLayer.measureResizeStartCssSize(borderBoxCard, borderBoxStyle), { width: 472, height: 540 });

  // Null/mock computed style falls back cleanly to offsetWidth/offsetHeight
  assert.deepEqual(CardChromeLayer.measureResizeStartCssSize(borderBoxCard, null), { width: 472, height: 540 });

  // Missing offsetWidth falls back to style.width without double-subtracting border
  const noLayoutCard = { offsetWidth: 0, offsetHeight: 0, style: { width: '560px', height: '540px' } };
  assert.deepEqual(CardChromeLayer.measureResizeStartCssSize(noLayoutCard, contentStyle), { width: 560, height: 540 });
});

test('4. Headless Gecko proof: all 8px of east handle resize, rail hover/drag/click stay intact, and N1 world delta = screenDelta / zoom across 0.4x / 1x / 2x', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'rail-resize-gecko-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());
  await gecko.setViewport(1280, 720);

  const result = await gecko.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(surfaceCss)};
    document.head.appendChild(style);
    document.body.style.margin = '0';
    document.documentElement.classList.add('egd-design-virtual');

    const layerMod = await import(${JSON.stringify(chromeLayerDataUrl)});
    const overlaysMod = await import(${JSON.stringify(chromeOverlaysDataUrl)});
    const railMod = await import(${JSON.stringify(scrollRailDataUrl)});

    const viewport = document.createElement('div');
    viewport.id = 'egd-canvas-viewport';
    viewport.style.cssText = 'position:fixed; left:0; top:0; width:1280px; height:720px; overflow:hidden;';
    const layer = document.createElement('div');
    layer.id = 'egd-canvas-layer';
    layer.style.cssText = 'position:absolute; left:0; top:0; transform-origin:0 0; transform: translate(0px, 0px) scale(1);';
    viewport.appendChild(layer);
    document.body.appendChild(viewport);

    // 1. Active scrollable chat card (box-sizing: border-box)
    const chatCard = document.createElement('section');
    chatCard.id = 'card-chat';
    chatCard.className = 'egd-canvas-card egd-desk-window egd-chat-card egd-entity-active egd-entity-selected';
    chatCard.style.cssText = 'position:absolute; left:100px; top:100px; width:472px; height:420px; z-index:40020;';
    chatCard.innerHTML =
      '<div class="egd-chat-card-head"><div class="egd-chat-card-header"><span class="egd-chat-card-title">대화</span></div></div>' +
      '<div class="egd-chat-card-body"><div class="egd-codex-messages" style="height:300px; overflow-y:auto;"><div style="height:1800px; min-height:1800px; flex:none;">긴 대화</div></div></div>' +
      '<div class="egd-card-resize-hit egd-card-resize-hit-e"></div>';

    // 2. Browser card (box-sizing: content-box, border: 1px solid) for N1 test
    const browserCard = document.createElement('section');
    browserCard.id = 'card-browser';
    browserCard.className = 'egd-canvas-card egd-desk-window egd-browser-card';
    browserCard.style.cssText = 'position:absolute; left:640px; top:100px; width:560px; height:420px; z-index:40015;';
    browserCard.innerHTML =
      '<div class="egd-card-header egd-desk-window-header"><div class="egd-card-topbar egd-desk-window-titlebar"><strong class="egd-card-page-title">브라우저</strong></div></div>' +
      '<div class="egd-card-body egd-desk-window-body" style="height:100%;">본문</div>' +
      '<div class="egd-card-resize-hit egd-card-resize-hit-e"></div>';

    layer.append(chatCard, browserCard);

    const camera = { pan: { x: 0, y: 0 }, zoom: 1 };
    const state = { pan: camera.pan, zoom: 1, activeEntityId: 'card-chat', cardFullscreen: null, surface: {} };
    let overlays = null;
    let railCtrl = null;

    const chromeCtrl = layerMod.createCardChromeLayerController({
      window, document, viewport, layer, state,
      getCamera: () => camera,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
      initialEnabled: true,
    });
    railCtrl = railMod.createDeskCardScrollRailController({
      document, window, layer, state,
      getChromeHost: () => overlays?.getRailHost?.() || null,
      computeChromeGeometry: (c) => overlays?.computeRailGeometry?.(c) || null,
      isLookOn: () => layerMod.isCardChromeLookOn(document),
    });
    overlays = overlaysMod.createCardChromeOverlaysController({
      window, document, viewport, layer,
      chromeLayerHost: chromeCtrl.host,
      state,
      getCamera: () => camera,
      onRailHostChange: () => { railCtrl.syncGeometry(); railCtrl.sync(); },
      onSyncGeometry: (geom) => railCtrl.syncGeometry(geom),
      initialEnabled: true,
    });
    chromeCtrl.setSyncPartner(overlays);

    const applyCam = async (z, px, py) => {
      camera.zoom = z;
      camera.pan.x = px;
      camera.pan.y = py;
      state.zoom = z;
      layer.style.transform = 'translate(' + px + 'px, ' + py + 'px) scale(' + z + ')';
      chromeCtrl.syncNow();
      await railCtrl.syncImmediate();
      chromeCtrl.syncNow();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    };

    const zoomResults = {};
    for (const z of [0.4, 1, 2]) {
      // Reset cards
      chatCard.style.left = '100px';
      chatCard.style.top = '100px';
      chatCard.style.width = '472px';
      chatCard.style.height = '420px';
      browserCard.style.left = '640px';
      browserCard.style.top = '100px';
      browserCard.style.width = '560px';
      browserCard.style.height = '420px';
      state.activeEntityId = 'card-chat';

      // Place chatCard left at screen x=160, y=140
      await applyCam(z, 160 - 100 * z, 140 - 100 * z);

      const chatItem = chromeCtrl.getItemForCard('card-chat');
      const eHit = chatItem.querySelector('.egd-card-chrome-resize-e');
      const eRect = eHit.getBoundingClientRect();
      const railEl = document.getElementById('egd-card-scroll-rail');
      const railRect = railEl.getBoundingClientRect();
      const midY = Math.round((eRect.top + eRect.bottom) / 2);

      // Sweep all 8px across east handle
      let handleHits = 0;
      let railHits = 0;
      for (let o = 0; o < 8; o += 1) {
        const el = document.elementFromPoint(eRect.left + o + 0.5, midY);
        if (el === eHit) handleHits += 1;
        else if (el && (el === railEl || railEl.contains(el))) railHits += 1;
      }

      // Fractional .4 right edge check
      const curRight = chatCard.getBoundingClientRect().right;
      const fracShift = 0.4 - (curRight - Math.floor(curRight));
      await applyCam(z, camera.pan.x + fracShift, camera.pan.y);
      const eRectFrac = eHit.getBoundingClientRect();
      const railRectFrac = railEl.getBoundingClientRect();
      let fracHandleHits = 0;
      for (let o = 0; o < 8; o += 1) {
        const el = document.elementFromPoint(eRectFrac.left + o + 0.5, midY);
        if (el === eHit) fracHandleHits += 1;
      }

      // Restore clean camera & verify rail cushions (pill, right +4, top -2, bottom +2) + step/track/thumb scroll
      await applyCam(z, 160 - 100 * z, 140 - 100 * z);
      const rr = railEl.getBoundingClientRect();
      const railMidY = Math.round((rr.top + rr.bottom) / 2);
      const pillHit = document.elementFromPoint(rr.left + rr.width / 2, railMidY);
      const rightCushionHit = document.elementFromPoint(rr.right + 4, railMidY);
      const topCushionHit = document.elementFromPoint(rr.left + rr.width / 2, rr.top - 2);
      const bottomCushionHit = document.elementFromPoint(rr.left + rr.width / 2, rr.bottom + 2);
      const fixedBeforeLeft = getComputedStyle(railEl, '::before').left;

      const scroller = chatCard.querySelector('.egd-codex-messages');
      scroller.scrollTop = 0;
      await railCtrl.syncImmediate();
      const downBtn = railEl.querySelector('[data-testid="card-scroll-rail-down"]');
      downBtn.click();
      const afterDownClick = scroller.scrollTop;

      const thumb = railEl.querySelector('.egd-card-scroll-rail-thumb');
      const tr = thumb.getBoundingClientRect();
      const tx = tr.left + tr.width / 2;
      const ty = tr.top + tr.height / 2;
      thumb.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: tx, clientY: ty, pointerId: 1 }));
      thumb.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, clientX: tx, clientY: ty + 40, pointerId: 1 }));
      thumb.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, clientX: tx, clientY: ty + 40, pointerId: 1 }));
      const afterThumbDrag = scroller.scrollTop;

      // Test east resize from rightmost edge (o = 7.5) of east handle on chat card (border-box)
      const beforeChatW = parseFloat(chatCard.style.width);
      const curER = eHit.getBoundingClientRect();
      const rx = curER.left + 7.5;
      const ry = Math.round((curER.top + curER.bottom) / 2);
      const targetAt7p5 = document.elementFromPoint(rx, ry);
      targetAt7p5.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: rx, clientY: ry }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: rx + 60, clientY: ry }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: rx + 60, clientY: ry }));
      const chatEastDeltaW = parseFloat(chatCard.style.width) - beforeChatW;

      // N1 test on content-box browserCard (border: 1px solid -> offsetWidth = style.width + 2)
      await applyCam(z, Math.max(40, 100 - 640 * z), 140 - 100 * z);
      const brCs = getComputedStyle(browserCard);
      const brItem = chromeCtrl.getItemForCard('card-browser');
      const brE = brItem.querySelector('.egd-card-chrome-resize-e');
      const brSe = brItem.querySelector('.egd-card-chrome-resize-se');
      const brW = brItem.querySelector('.egd-card-chrome-resize-w');
      const brN = brItem.querySelector('.egd-card-chrome-resize-n');

      const w0 = parseFloat(browserCard.style.width);
      const h0 = parseFloat(browserCard.style.height);
      brE.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 500, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 580, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 580, clientY: 260 }));
      const brEastDeltaW = parseFloat(browserCard.style.width) - w0;

      const w1 = parseFloat(browserCard.style.width);
      const h1 = parseFloat(browserCard.style.height);
      brSe.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 580, clientY: 460 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 620, clientY: 490 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 620, clientY: 490 }));
      const brSeDeltaW = parseFloat(browserCard.style.width) - w1;
      const brSeDeltaH = parseFloat(browserCard.style.height) - h1;

      const l2 = parseFloat(browserCard.style.left);
      const w2 = parseFloat(browserCard.style.width);
      const rightBeforeW = l2 + browserCard.offsetWidth;
      brW.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 200, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 160, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 260 }));
      const brWestDeltaW = parseFloat(browserCard.style.width) - w2;
      const rightAfterW = parseFloat(browserCard.style.left) + browserCard.offsetWidth;

      // R6 L7: North handle grow + bottom edge pin, and min-height / min-width clamp anchor stability
      const brMinW = parseFloat(brCs.minWidth) || 320;
      const brMinH = parseFloat(brCs.minHeight) || 250;
      const t3 = parseFloat(browserCard.style.top);
      const h3 = parseFloat(browserCard.style.height);
      const bottomBeforeN = t3 + h3;
      brN.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 300, clientY: 140 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 300, clientY: 110 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300, clientY: 110 }));
      const brNorthDeltaH = parseFloat(browserCard.style.height) - h3;
      const brNorthDeltaTop = parseFloat(browserCard.style.top) - t3;
      const bottomAfterNGrow = parseFloat(browserCard.style.top) + parseFloat(browserCard.style.height);

      // Drag north handle far downward past minHeight: height clamps at brMinH and bottom edge stays pinned
      brN.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 300, clientY: 140 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 300, clientY: 140 + 1000 * z }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300, clientY: 140 + 1000 * z }));
      const brNorthMinClampedH = parseFloat(browserCard.style.height);
      const bottomAfterNClamp = parseFloat(browserCard.style.top) + brNorthMinClampedH;

      // Drag west handle far rightward past minWidth: width clamps at brMinW and right edge stays pinned
      const rightBeforeWClamp = parseFloat(browserCard.style.left) + parseFloat(browserCard.style.width);
      brW.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 200, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 200 + 1200 * z, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200 + 1200 * z, clientY: 260 }));
      const brWestMinClampedW = parseFloat(browserCard.style.width);
      const rightAfterWClamp = parseFloat(browserCard.style.left) + brWestMinClampedW;

      // R6 L4: Fractional start card (e.g. left 640.5, top 100.25, width 560.5, height 420.75) has 0.00px start jump
      browserCard.style.left = '640.5px';
      browserCard.style.top = '100.25px';
      browserCard.style.width = '560.5px';
      browserCard.style.height = '420.75px';
      chromeCtrl.syncNow();
      brE.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 500, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 540, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 540, clientY: 260 }));
      const brFracEastDeltaW = parseFloat(browserCard.style.width) - 560.5;
      const fracRightBeforeW = parseFloat(browserCard.style.left) + parseFloat(browserCard.style.width);
      const fracWBeforeW = parseFloat(browserCard.style.width);
      brW.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 200, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 160, clientY: 260 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 160, clientY: 260 }));
      const brFracWestDeltaW = parseFloat(browserCard.style.width) - fracWBeforeW;
      const brFracWestRightDrift = (parseFloat(browserCard.style.left) + parseFloat(browserCard.style.width)) - fracRightBeforeW;
      const fracBottomBeforeN = parseFloat(browserCard.style.top) + parseFloat(browserCard.style.height);
      const fracHBeforeN = parseFloat(browserCard.style.height);
      brN.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 300, clientY: 140 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 300, clientY: 110 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 300, clientY: 110 }));
      const brFracNorthDeltaH = parseFloat(browserCard.style.height) - fracHBeforeN;
      const brFracNorthBottomDrift = (parseFloat(browserCard.style.top) + parseFloat(browserCard.style.height)) - fracBottomBeforeN;

      zoomResults['z' + z] = {
        handleHits,
        railHits,
        fracHandleHits,
        railLeftGeHandleRight: railRectFrac.left >= eRectFrac.right - 0.01,
        pillHitRail: pillHit === railEl || railEl.contains(pillHit),
        rightCushionHitRail: rightCushionHit === railEl || railEl.contains(rightCushionHit),
        topCushionHitRail: topCushionHit === railEl || railEl.contains(topCushionHit),
        bottomCushionHitRail: bottomCushionHit === railEl || railEl.contains(bottomCushionHit),
        fixedBeforeLeft,
        afterDownClick,
        afterThumbDrag,
        chatEastDeltaW,
        brBoxSizing: brCs.boxSizing,
        brEastDeltaW,
        brSeDeltaW,
        brSeDeltaH,
        brWestDeltaW,
        brWestRightEdgeDrift: rightAfterW - rightBeforeW,
        brMinW,
        brMinH,
        brNorthDeltaH,
        brNorthDeltaTop,
        brNorthBottomDrift: bottomAfterNGrow - bottomBeforeN,
        brNorthMinClampedH,
        brNorthClampBottomDrift: bottomAfterNClamp - bottomBeforeN,
        brWestMinClampedW,
        brWestClampRightDrift: rightAfterWClamp - rightBeforeWClamp,
        brFracEastDeltaW,
        brFracWestDeltaW,
        brFracWestRightDrift,
        brFracNorthDeltaH,
        brFracNorthBottomDrift,
      };
    }

    // R6 L5: Look ON (.egd-design-virtual) + Chrome Layer OFF -> world rail in #egd-canvas-layer restores -7px left hover cushion
    chromeCtrl.setEnabled(false);
    overlays.setEnabled(false);
    chatCard.style.left = '100px';
    chatCard.style.top = '100px';
    chatCard.style.width = '472px';
    chatCard.style.height = '420px';
    state.activeEntityId = 'card-chat';
    await applyCam(1, 60, 40);
    const worldRailEl = document.getElementById('egd-card-scroll-rail');
    const wrr = worldRailEl.getBoundingClientRect();
    const wMidY = Math.round((wrr.top + wrr.bottom) / 2);
    const worldBeforeCs = getComputedStyle(worldRailEl, '::before');
    const worldLeftCushionHit = document.elementFromPoint(wrr.left - 4, wMidY);
    const worldRailCheck = {
      lookOn: document.documentElement.classList.contains('egd-design-virtual'),
      parentIsLayer: worldRailEl.parentNode === layer,
      chromeFixedAttr: worldRailEl.dataset.chromeFixed ?? null,
      visibleAttr: worldRailEl.dataset.visible ?? null,
      beforeLeft: worldBeforeCs.left,
      beforeRight: worldBeforeCs.right,
      beforeTop: worldBeforeCs.top,
      beforeBottom: worldBeforeCs.bottom,
      leftCushionHitRail: worldLeftCushionHit === worldRailEl || worldRailEl.contains(worldLeftCushionHit),
    };

    railCtrl.dispose();
    overlays.destroy();
    chromeCtrl.destroy();
    return { zoomResults, worldRailCheck };
  })()`);

  for (const z of [0.4, 1, 2]) {
    const r = result.zoomResults[`z${z}`];
    assert.equal(r.handleHits, 8, `zoom ${z}: all 8px of east resize handle hit resize-e`);
    assert.equal(r.railHits, 0, `zoom ${z}: 0px of east resize handle shadowed by scroll rail`);
    assert.equal(r.fracHandleHits, 8, `zoom ${z}: all 8px hit resize-e on fractional .4 right edge`);
    assert.equal(r.railLeftGeHandleRight, true, `zoom ${z}: rail.left >= handle.right on fractional .4 edge`);
    assert.equal(r.pillHitRail, true, `zoom ${z}: scroll rail pill interactive`);
    assert.equal(r.rightCushionHitRail, true, `zoom ${z}: scroll rail right hover cushion preserved`);
    assert.equal(r.topCushionHitRail, true, `zoom ${z}: scroll rail top hover cushion preserved`);
    assert.equal(r.bottomCushionHitRail, true, `zoom ${z}: scroll rail bottom hover cushion preserved`);
    assert.equal(r.fixedBeforeLeft, '0px', `zoom ${z}: screen-fixed rail ::before left cushion stays 0px`);
    assert.ok(r.afterDownClick > 0, `zoom ${z}: scroll rail step button scrolls card (${r.afterDownClick})`);
    assert.ok(r.afterThumbDrag > r.afterDownClick, `zoom ${z}: scroll rail thumb drag scrolls card further (${r.afterThumbDrag} > ${r.afterDownClick})`);
    assert.ok(Math.abs(r.chatEastDeltaW - 60 / z) <= 0.01, `zoom ${z}: chat east resize from 7.5px offset = ${60 / z} (got ${r.chatEastDeltaW})`);
    assert.equal(r.brBoxSizing, 'content-box', `zoom ${z}: browser card is content-box`);
    assert.ok(Math.abs(r.brEastDeltaW - 80 / z) <= 0.01, `zoom ${z}: N1 browser east resize = ${80 / z} (got ${r.brEastDeltaW})`);
    assert.ok(Math.abs(r.brSeDeltaW - 40 / z) <= 0.01, `zoom ${z}: N1 browser SE width delta = ${40 / z} (got ${r.brSeDeltaW})`);
    assert.ok(Math.abs(r.brSeDeltaH - 30 / z) <= 0.01, `zoom ${z}: N1 browser SE height delta = ${30 / z} (got ${r.brSeDeltaH})`);
    assert.ok(Math.abs(r.brWestDeltaW - 40 / z) <= 0.01, `zoom ${z}: N1 browser west width delta = ${40 / z} (got ${r.brWestDeltaW})`);
    assert.ok(Math.abs(r.brWestRightEdgeDrift) <= 0.01, `zoom ${z}: N1 browser west right edge stays pinned (drift ${r.brWestRightEdgeDrift})`);
    // R6 L7: North handle + min-size boundary proofs
    assert.ok(Math.abs(r.brNorthDeltaH - 30 / z) <= 0.01, `zoom ${z}: L7 browser north height delta = ${30 / z} (got ${r.brNorthDeltaH})`);
    assert.ok(Math.abs(r.brNorthDeltaTop - (-30 / z)) <= 0.01, `zoom ${z}: L7 browser north top delta = ${-30 / z} (got ${r.brNorthDeltaTop})`);
    assert.ok(Math.abs(r.brNorthBottomDrift) <= 0.01, `zoom ${z}: L7 browser north grow keeps bottom edge pinned (drift ${r.brNorthBottomDrift})`);
    assert.ok(Math.abs(r.brNorthMinClampedH - r.brMinH) <= 0.01, `zoom ${z}: L7 browser north shrink clamps at minHeight ${r.brMinH} (got ${r.brNorthMinClampedH})`);
    assert.ok(Math.abs(r.brNorthClampBottomDrift) <= 0.01, `zoom ${z}: L7 browser north minHeight clamp keeps bottom edge pinned (drift ${r.brNorthClampBottomDrift})`);
    assert.ok(Math.abs(r.brWestMinClampedW - r.brMinW) <= 0.01, `zoom ${z}: L7 browser west shrink clamps at minWidth ${r.brMinW} (got ${r.brWestMinClampedW})`);
    assert.ok(Math.abs(r.brWestClampRightDrift) <= 0.01, `zoom ${z}: L7 browser west minWidth clamp keeps right edge pinned (drift ${r.brWestClampRightDrift})`);
    // R6 L4: Fractional start pose has 0px rounding jump across east, west, and north resizes
    assert.ok(Math.abs(r.brFracEastDeltaW - 40 / z) <= 0.01, `zoom ${z}: L4 fractional east delta = ${40 / z} (got ${r.brFracEastDeltaW})`);
    assert.ok(Math.abs(r.brFracWestDeltaW - 40 / z) <= 0.01, `zoom ${z}: L4 fractional west delta = ${40 / z} (got ${r.brFracWestDeltaW})`);
    assert.ok(Math.abs(r.brFracWestRightDrift) <= 0.01, `zoom ${z}: L4 fractional west keeps right edge pinned (drift ${r.brFracWestRightDrift})`);
    assert.ok(Math.abs(r.brFracNorthDeltaH - 30 / z) <= 0.01, `zoom ${z}: L4 fractional north delta = ${30 / z} (got ${r.brFracNorthDeltaH})`);
    assert.ok(Math.abs(r.brFracNorthBottomDrift) <= 0.01, `zoom ${z}: L4 fractional north keeps bottom edge pinned (drift ${r.brFracNorthBottomDrift})`);
  }

  // R6 L5: Look ON + Chrome Layer OFF restores world rail -7px left hover cushion
  const wr = result.worldRailCheck;
  assert.equal(wr.lookOn, true, 'L5: virtual look is active');
  assert.equal(wr.parentIsLayer, true, 'L5: world rail is mounted in #egd-canvas-layer when chrome layer is OFF');
  assert.equal(wr.chromeFixedAttr, null, 'L5: world rail does not carry data-chrome-fixed');
  assert.equal(wr.visibleAttr, '1', 'L5: world rail is visible');
  assert.equal(wr.beforeLeft, '-7px', 'L5: world rail ::before left hover cushion is restored to -7px');
  assert.equal(wr.beforeRight, '-7px', 'L5: world rail ::before right hover cushion stays -7px');
  assert.equal(wr.beforeTop, '-4px', 'L5: world rail ::before top hover cushion stays -4px');
  assert.equal(wr.beforeBottom, '-4px', 'L5: world rail ::before bottom hover cushion stays -4px');
  assert.equal(wr.leftCushionHitRail, true, 'L5: world rail left hover cushion (-4px) receives pointer hits');
});

function extractSurfaceFunction(source, name) {
  const marker = `  function ${name}(`;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `function ${name} found in eg-desk-surface.uc.js`);
  let parenDepth = 0;
  let bodyStart = -1;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = start + marker.length - 1; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i += 1; }
      continue;
    }
    if (inSingle || inDouble || inTemplate) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (inSingle && ch === '\'') inSingle = false;
      else if (inDouble && ch === '"') inDouble = false;
      else if (inTemplate && ch === '`') inTemplate = false;
      continue;
    }
    if (ch === '/' && next === '/') { inLineComment = true; i += 1; continue; }
    if (ch === '/' && next === '*') { inBlockComment = true; i += 1; continue; }
    if (ch === '\'') { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (bodyStart < 0) {
      if (ch === '(') parenDepth += 1;
      else if (ch === ')') {
        parenDepth -= 1;
        if (parenDepth === 0) bodyStart = i + 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  assert.fail(`unterminated function ${name}`);
}

test('5. R6 L3 & L4: surface legacy resize paths share one helper matching EGDeskCardChromeLayer and eliminate fractional start jump', () => {
  // Both legacy resize sites in eg-desk-surface.uc.js call measureLegacyResizeStartBox instead of duplicating inline math.
  const deskShellSrc = extractSurfaceFunction(surfaceJs, 'spawnDeskWindowShell');
  const settingsCardSrc = extractSurfaceFunction(surfaceJs, 'spawnSettingsCard');
  assert.match(deskShellSrc, /measureLegacyResizeStartBox\(root, cs\)/, 'spawnDeskWindowShell delegates to measureLegacyResizeStartBox');
  assert.match(settingsCardSrc, /measureLegacyResizeStartBox\(card, cs\)/, 'spawnSettingsCard delegates to measureLegacyResizeStartBox');
  assert.doesNotMatch(deskShellSrc, /cs\?\.boxSizing\s*===\s*'border-box'/, 'spawnDeskWindowShell no longer duplicates inline boxSizing math');
  assert.doesNotMatch(settingsCardSrc, /cs\?\.boxSizing\s*===\s*'border-box'/, 'spawnSettingsCard no longer duplicates inline boxSizing math');

  const helperSrc = extractSurfaceFunction(surfaceJs, 'measureLegacyResizeStartBox');
  const compileHelper = (moduleOverride) => new Function(
    'cardChromeLayerModule',
    'window',
    `'use strict';\n${helperSrc}\nreturn measureLegacyResizeStartBox;`,
  )(moduleOverride, undefined);
  const withModule = compileHelper(CardChromeLayer);
  const withoutModule = compileHelper(null);

  const cases = [
    {
      name: 'content-box integer with 1px border',
      card: { offsetLeft: 100, offsetTop: 120, offsetWidth: 562, offsetHeight: 542, style: { left: '100px', top: '120px', width: '560px', height: '540px' } },
      style: { boxSizing: 'content-box', left: '100px', top: '120px', width: '560px', height: '540px', borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px', paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' },
      expected: { left: 100, top: 120, width: 560, height: 540 },
    },
    {
      name: 'content-box fractional pose (R6 L4: eliminates <=0.5px offset* rounding jump)',
      card: { offsetLeft: 101, offsetTop: 100, offsetWidth: 475, offsetHeight: 423, style: { left: '100.5px', top: '100.25px', width: '472.5px', height: '420.75px' } },
      style: { boxSizing: 'content-box', left: '100.5px', top: '100.25px', width: '472.5px', height: '420.75px', borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px', paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' },
      expected: { left: 100.5, top: 100.25, width: 472.5, height: 420.75 },
    },
    {
      name: 'border-box fractional pose with negative coordinates',
      card: { offsetLeft: -101, offsetTop: -40, offsetWidth: 473, offsetHeight: 421, style: { left: '-100.5px', top: '-40.25px', width: '472.5px', height: '420.75px' } },
      style: { boxSizing: 'border-box', left: '-100.5px', top: '-40.25px', width: '472.5px', height: '420.75px', borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px' },
      expected: { left: -100.5, top: -40.25, width: 472.5, height: 420.75 },
    },
    {
      name: 'content-box with padding + 2px border and mock style without computed width/height',
      card: { offsetLeft: 40, offsetTop: 50, offsetWidth: 516, offsetHeight: 412, style: { left: '40px', top: '50px', width: '500px', height: '400px' } },
      style: { boxSizing: 'content-box', borderLeftWidth: '2px', borderRightWidth: '2px', borderTopWidth: '2px', borderBottomWidth: '2px', paddingLeft: '6px', paddingRight: '6px', paddingTop: '4px', paddingBottom: '4px' },
      expected: { left: 40, top: 50, width: 500, height: 400 },
    },
    {
      name: 'maxHeight/minWidth clamped card uses clamped computed box, not raw style.width/height',
      card: { offsetLeft: 101, offsetTop: 100, offsetWidth: 322, offsetHeight: 402, style: { left: '100.5px', top: '100.25px', width: '200px', height: '600px', maxHeight: '400px' } },
      style: { boxSizing: 'content-box', left: '100.5px', top: '100.25px', width: '320px', height: '400px', borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px', paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' },
      expected: { left: 100.5, top: 100.25, width: 320, height: 400 },
    },
    {
      name: 'discrepancy guard (>1px between cs and offset*) keeps offset* without behavior jump',
      card: { offsetLeft: 120, offsetTop: 80, offsetWidth: 500, offsetHeight: 400, style: { left: '100px', top: '60px', width: '480px', height: '380px' } },
      style: { boxSizing: 'border-box', left: '100px', top: '60px', width: '480px', height: '380px' },
      expected: { left: 120, top: 80, width: 500, height: 400 },
    },
    {
      name: 'null computedStyle falls back cleanly to offset*',
      card: { offsetLeft: 20, offsetTop: 30, offsetWidth: 472, offsetHeight: 540, style: { left: '20px', top: '30px', width: '472px', height: '540px' } },
      style: null,
      expected: { left: 20, top: 30, width: 472, height: 540 },
    },
    {
      name: 'no-layout card (offsetWidth/Height = 0) falls back to inline style without subtracting border',
      card: { offsetLeft: 0, offsetTop: 0, offsetWidth: 0, offsetHeight: 0, style: { left: '15px', top: '25px', width: '560px', height: '540px' } },
      style: { boxSizing: 'content-box', borderLeftWidth: '1px', borderRightWidth: '1px', borderTopWidth: '1px', borderBottomWidth: '1px' },
      expected: { left: 0, top: 0, width: 560, height: 540 },
    },
  ];

  for (const tc of cases) {
    const modSize = CardChromeLayer.measureResizeStartCssSize(tc.card, tc.style, { width: 0, height: 0 });
    const modOrigin = CardChromeLayer.measureResizeStartCssOrigin(tc.card, tc.style);
    const modBox = { ...modOrigin, ...modSize };
    assert.deepEqual(modBox, tc.expected, `${tc.name}: EGDeskCardChromeLayer result`);
    assert.deepEqual(withModule(tc.card, tc.style), tc.expected, `${tc.name}: surface helper (with module)`);
    assert.deepEqual(withoutModule(tc.card, tc.style), tc.expected, `${tc.name}: surface helper (standalone fallback)`);
  }
});

test('6. R6 L7: north handle and minimum size boundary unit verification across content-box and border-box cards', () => {
  const limits = { minWidth: 320, minHeight: 250 };

  // North handle growing upward: bottom edge (top + height) remains invariant
  const start = { left: 100.5, top: 150.25, width: 480.5, height: 400.75 };
  const bottomAnchor = start.top + start.height;
  const rightAnchor = start.left + start.width;

  const northGrow = CardChromeLayer.computeResizedWorldRect(start, { top: true }, 0, -60, limits);
  assert.equal(northGrow.height, 460.75);
  assert.equal(northGrow.top, 90.25);
  assert.equal(northGrow.top + northGrow.height, bottomAnchor, 'north grow keeps bottom anchor exact');
  assert.equal(northGrow.left, start.left);
  assert.equal(northGrow.width, start.width);

  // North handle shrinking past minHeight: clamps at minHeight and keeps bottom anchor exact
  const northClamp = CardChromeLayer.computeResizedWorldRect(start, { top: true }, 0, 300, limits);
  assert.equal(northClamp.height, 250, 'north shrink clamps at minHeight');
  assert.equal(northClamp.top, bottomAnchor - 250, 'north clamp stops top at bottomAnchor - minHeight');
  assert.equal(northClamp.top + northClamp.height, bottomAnchor, 'north minHeight clamp keeps bottom anchor exact');

  // NW corner shrinking past both minWidth and minHeight: clamps both axes without drifting right/bottom anchors
  const nwClamp = CardChromeLayer.computeResizedWorldRect(start, { top: true, left: true }, 500, 500, limits);
  assert.equal(nwClamp.width, 320);
  assert.equal(nwClamp.height, 250);
  assert.equal(nwClamp.left + nwClamp.width, rightAnchor, 'NW min clamp keeps right anchor exact');
  assert.equal(nwClamp.top + nwClamp.height, bottomAnchor, 'NW min clamp keeps bottom anchor exact');

  // NE corner shrinking past minWidth and minHeight: left and bottom anchors stay exact
  const neClamp = CardChromeLayer.computeResizedWorldRect(start, { top: true, right: true }, -500, 500, limits);
  assert.equal(neClamp.width, 320);
  assert.equal(neClamp.height, 250);
  assert.equal(neClamp.left, start.left, 'NE min clamp keeps left anchor exact');
  assert.equal(neClamp.top + neClamp.height, bottomAnchor, 'NE min clamp keeps bottom anchor exact');

  // West handle shrinking past minWidth: clamps at minWidth and keeps right anchor exact
  const westClamp = CardChromeLayer.computeResizedWorldRect(start, { left: true }, 400, 0, limits);
  assert.equal(westClamp.width, 320);
  assert.equal(westClamp.left + westClamp.width, rightAnchor, 'west minWidth clamp keeps right anchor exact');

  // Content-box start (style.height=300, border=1px -> offsetHeight=302) + north shrink past minHeight=250:
  // measured CSS height is 300 (not 302), so clamping at 250 shifts top by exactly +50 (not +52).
  const contentCard = {
    offsetLeft: 100,
    offsetTop: 200,
    offsetWidth: 402,
    offsetHeight: 302,
    style: { left: '100px', top: '200px', width: '400px', height: '300px' },
  };
  const contentStyle = {
    boxSizing: 'content-box',
    left: '100px',
    top: '200px',
    width: '400px',
    height: '300px',
    borderLeftWidth: '1px',
    borderRightWidth: '1px',
    borderTopWidth: '1px',
    borderBottomWidth: '1px',
    paddingLeft: '0px',
    paddingRight: '0px',
    paddingTop: '0px',
    paddingBottom: '0px',
  };
  const measuredStart = {
    ...CardChromeLayer.measureResizeStartCssOrigin(contentCard, contentStyle),
    ...CardChromeLayer.measureResizeStartCssSize(contentCard, contentStyle),
  };
  const contentNorthClamp = CardChromeLayer.computeResizedWorldRect(measuredStart, { top: true }, 0, 200, limits);
  assert.deepEqual(contentNorthClamp, { left: 100, top: 250, width: 400, height: 250 });

  // Settings-card higher minimum (420x320) honored identically
  const settingsClamp = CardChromeLayer.computeResizedWorldRect(
    { left: 50, top: 60, width: 500, height: 420 },
    { top: true, left: true },
    300,
    300,
    { minWidth: 420, minHeight: 320 },
  );
  assert.deepEqual(settingsClamp, { left: 130, top: 160, width: 420, height: 320 });
});
