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
  assert.equal(surfaceCss.slice(eIdx + endMark.length, vEndIdx), '\n\n', 'blank line separates RAILRESIZE-END and EGD-DESIGN-VIRTUAL-END');
  assert.match(polishTestSrc, /EXTRA_STRIP_BLOCK_NAMES\s*=\s*\[[^\]]*'RAILRESIZE'/, 'RAILRESIZE registered in EXTRA_STRIP_BLOCK_NAMES');

  const blockCss = surfaceCss.slice(bIdx, eIdx + endMark.length);
  const noComments = blockCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(noComments, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, 'no colour literals in RAILRESIZE block');
  assert.doesNotMatch(noComments, /outline\s*:\s*(?:none|0)\b/i, 'no outline:none in RAILRESIZE block');

  const rules = readCssRules(blockCss);
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0].selectors, [':root.egd-design-virtual #egd-card-scroll-rail.egd-card-scroll-rail::before']);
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

      zoomResults['z' + z] = {
        handleHits,
        railHits,
        fracHandleHits,
        railLeftGeHandleRight: railRectFrac.left >= eRectFrac.right - 0.01,
        pillHitRail: pillHit === railEl || railEl.contains(pillHit),
        rightCushionHitRail: rightCushionHit === railEl || railEl.contains(rightCushionHit),
        topCushionHitRail: topCushionHit === railEl || railEl.contains(topCushionHit),
        bottomCushionHitRail: bottomCushionHit === railEl || railEl.contains(bottomCushionHit),
        afterDownClick,
        afterThumbDrag,
        chatEastDeltaW,
        brBoxSizing: brCs.boxSizing,
        brEastDeltaW,
        brSeDeltaW,
        brSeDeltaH,
        brWestDeltaW,
        brWestRightEdgeDrift: rightAfterW - rightBeforeW,
      };
    }

    railCtrl.dispose();
    overlays.destroy();
    chromeCtrl.destroy();
    return zoomResults;
  })()`);

  for (const z of [0.4, 1, 2]) {
    const r = result[`z${z}`];
    assert.equal(r.handleHits, 8, `zoom ${z}: all 8px of east resize handle hit resize-e`);
    assert.equal(r.railHits, 0, `zoom ${z}: 0px of east resize handle shadowed by scroll rail`);
    assert.equal(r.fracHandleHits, 8, `zoom ${z}: all 8px hit resize-e on fractional .4 right edge`);
    assert.equal(r.railLeftGeHandleRight, true, `zoom ${z}: rail.left >= handle.right on fractional .4 edge`);
    assert.equal(r.pillHitRail, true, `zoom ${z}: scroll rail pill interactive`);
    assert.equal(r.rightCushionHitRail, true, `zoom ${z}: scroll rail right hover cushion preserved`);
    assert.equal(r.topCushionHitRail, true, `zoom ${z}: scroll rail top hover cushion preserved`);
    assert.equal(r.bottomCushionHitRail, true, `zoom ${z}: scroll rail bottom hover cushion preserved`);
    assert.ok(r.afterDownClick > 0, `zoom ${z}: scroll rail step button scrolls card (${r.afterDownClick})`);
    assert.ok(r.afterThumbDrag > r.afterDownClick, `zoom ${z}: scroll rail thumb drag scrolls card further (${r.afterThumbDrag} > ${r.afterDownClick})`);
    assert.ok(Math.abs(r.chatEastDeltaW - 60 / z) <= 0.01, `zoom ${z}: chat east resize from 7.5px offset = ${60 / z} (got ${r.chatEastDeltaW})`);
    assert.equal(r.brBoxSizing, 'content-box', `zoom ${z}: browser card is content-box`);
    assert.ok(Math.abs(r.brEastDeltaW - 80 / z) <= 0.01, `zoom ${z}: N1 browser east resize = ${80 / z} (got ${r.brEastDeltaW})`);
    assert.ok(Math.abs(r.brSeDeltaW - 40 / z) <= 0.01, `zoom ${z}: N1 browser SE width delta = ${40 / z} (got ${r.brSeDeltaW})`);
    assert.ok(Math.abs(r.brSeDeltaH - 30 / z) <= 0.01, `zoom ${z}: N1 browser SE height delta = ${30 / z} (got ${r.brSeDeltaH})`);
    assert.ok(Math.abs(r.brWestDeltaW - 40 / z) <= 0.01, `zoom ${z}: N1 browser west width delta = ${40 / z} (got ${r.brWestDeltaW})`);
    assert.ok(Math.abs(r.brWestRightEdgeDrift) <= 0.01, `zoom ${z}: N1 browser west right edge stays pinned (drift ${r.brWestRightEdgeDrift})`);
  }
});
