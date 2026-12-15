// 임시 이름 (Lane ACTIVEBAR, 2026-12-15, 결정 16번 대안 (나)):
// EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD (capability: cardChromeActiveBarHead, root attr: data-egd-active-bar-head="1",
// CSS V9 block: EGD-DESIGN-V9-ACTIVEBAR, 기본 꺼짐).
//
// Verifies:
//   1. Flag/capability wiring (default OFF; only === 'on' enables; surface wires capability).
//   2. CSS block EGD-DESIGN-V9-ACTIVEBAR contracts (scoped to :root.egd-design-virtual[data-egd-active-bar-head="1"],
//      existing tokens only, no new colors/tokens, no outline:none/!important, high-contrast twin,
//      registered in EXTRA_STRIP_BLOCK_NAMES, frozen ranges & CHROMELAYER active rule untouched).
//   3. Controller ON/OFF, look-off, disable, and destroy negative controls (OFF matches baseline HEAD).
//   4. Light & dark WCAG contrast parity against existing active card header gradient.
//   5. Headless Gecko computed-style verification (OFF baseline parity, ON gradient parity with
//      .egd-browser-card.egd-entity-active > .egd-card-header, selected border preserved, look-off unaffected).

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as CardChromeLayer from '../overlay/resources/EGDeskCardChromeLayer.sys.mjs';
import {
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8');
const realEngineSrc = readFileSync(path.join(appDir, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8');

function createMiniDom({ lookOn = true } = {}) {
  const mkEl = (tag = 'div') => {
    const attrs = new Map();
    const classes = new Set();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      id: '',
      hidden: false,
      style: {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; },
      },
      dataset: {},
      children: [],
      parentNode: null,
      ownerDocument: null,
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        for (const tok of String(v || '').trim().split(/\s+/).filter(Boolean)) classes.add(tok);
      },
      classList: {
        add(...xs) { for (const x of xs) classes.add(x); },
        remove(...xs) { for (const x of xs) classes.delete(x); },
        contains(x) { return classes.has(x); },
        toggle(x, f) { if (f === undefined) { if (classes.has(x)) classes.delete(x); else classes.add(x); } else if (f) classes.add(x); else classes.delete(x); },
      },
      setAttribute(k, v) { attrs.set(String(k), String(v)); if (k === 'id') el.id = String(v); },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) { attrs.delete(String(k)); },
      appendChild(child) {
        if (child.parentNode) {
          const i = child.parentNode.children.indexOf(child);
          if (i >= 0) child.parentNode.children.splice(i, 1);
        }
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      remove() {
        if (el.parentNode) {
          const i = el.parentNode.children.indexOf(el);
          if (i >= 0) el.parentNode.children.splice(i, 1);
          el.parentNode = null;
        }
      },
      addEventListener(t, fn) {
        if (!listeners.has(t)) listeners.set(t, new Set());
        listeners.get(t).add(fn);
      },
      removeEventListener(t, fn) { listeners.get(t)?.delete(fn); },
      querySelectorAll(sel) {
        const out = [];
        const clsMatch = sel.match(/\.([A-Za-z0-9_-]+)/);
        const cls = clsMatch ? clsMatch[1] : null;
        const walk = (n) => {
          for (const c of n.children || []) {
            if (cls && c.classList?.contains(cls)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }; },
    };
    return el;
  };

  const root = mkEl('html');
  if (lookOn) root.classList.add('egd-design-virtual');
  const viewport = mkEl('div');
  viewport.id = 'egd-canvas-viewport';
  const layer = mkEl('div');
  layer.id = 'egd-canvas-layer';
  viewport.appendChild(layer);
  root.appendChild(viewport);

  const doc = {
    documentElement: root,
    createElement: (tag) => { const e = mkEl(tag); e.ownerDocument = doc; return e; },
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children || []) {
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(root);
    },
  };

  const win = {
    requestAnimationFrame: (cb) => { cb(16); return 1; },
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' }),
  };

  return { doc, win, root, viewport, layer };
}

function resolveVirtualProps(scheme) {
  const props = { ...readRootProperties(surfaceCss, { scheme }) };
  const lookBegin = surfaceCss.indexOf('/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====');
  const lookEnd = surfaceCss.lastIndexOf('/* ==== EGD-DESIGN-VIRTUAL-END ==== */');
  for (const rule of readCssRules(surfaceCss.slice(lookBegin, lookEnd))) {
    if (rule.media.length === 0 && rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual') {
      for (const [k, v] of rule.declarations) {
        if (k.startsWith('--')) props[k] = v;
      }
    }
  }
  return props;
}

test('1. Bridge flag EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD is default OFF, only === "on" enables, and surface wires it', () => {
  assert.equal(CardChromeLayer.CARD_CHROME_ACTIVE_BAR_HEAD_FLAG, 'EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD');
  assert.equal(CardChromeLayer.CARD_CHROME_ACTIVE_BAR_HEAD_CAPABILITY, 'cardChromeActiveBarHead');
  assert.equal(CardChromeLayer.CARD_CHROME_ACTIVE_BAR_HEAD_ROOT_ATTR, 'data-egd-active-bar-head');

  const spreadLine = bridgeSrc
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.startsWith('...(') && l.includes('process.env.EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD') && l.includes('{ cardChromeActiveBarHead: true }'));
  assert.ok(spreadLine, 'bridge exposes cardChromeActiveBarHead conditional spread');

  const evalCap = (env) => Function('process', `return ({ ${spreadLine} })`)({ env });
  assert.deepEqual(evalCap({}), {}, 'unset omits cardChromeActiveBarHead (default OFF)');
  for (const offVal of ['', 'off', '0', 'false', 'no', 'disabled', '1', 'true', 'ON']) {
    assert.deepEqual(evalCap({ EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD: offVal }), {}, `${JSON.stringify(offVal)} omits cardChromeActiveBarHead`);
  }
  assert.deepEqual(evalCap({ EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD: 'on' }), { cardChromeActiveBarHead: true }, '=== "on" enables cardChromeActiveBarHead');

  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled(null), false);
  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled({}), false);
  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled({ capabilities: {} }), false);
  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled({ capabilities: { cardChromeActiveBarHead: false } }), false);
  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled({ capabilities: { cardChromeActiveBarHead: 'on' } }), false);
  assert.equal(CardChromeLayer.isCardChromeActiveBarHeadCapEnabled({ capabilities: { cardChromeActiveBarHead: true } }), true);

  assert.match(realEngineSrc, /'EGDESK_CARD_CHROME_ACTIVE_BAR_HEAD'/, 'flag registered in egdesk-real-engine-check.mjs');
  assert.match(surfaceJs, /cardChromeActiveBarHeadCapEnabled/, 'surface declares cardChromeActiveBarHeadCapEnabled');
  assert.match(surfaceJs, /initialActiveBarHead/, 'surface passes initialActiveBarHead');
  assert.match(surfaceJs, /setActiveBarHead/, 'surface updates active bar head flag dynamically');
});

test('2. CSS block EGD-DESIGN-V9-ACTIVEBAR obeys scope, existing-tokens-only, HC pair, EXTRA_STRIP_BLOCK_NAMES, and frozen-range contracts', () => {
  const begin = '/* EGD-DESIGN-V9-ACTIVEBAR-BEGIN */';
  const end = '/* EGD-DESIGN-V9-ACTIVEBAR-END */';
  const lookEnd = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const bi = surfaceCss.indexOf(begin);
  const ei = surfaceCss.indexOf(end);
  const li = surfaceCss.indexOf(lookEnd);
  assert.ok(bi > 0 && ei > bi && li > ei, 'EGD-DESIGN-V9-ACTIVEBAR sits inside EGD-DESIGN-VIRTUAL before END');
  assert.equal(surfaceCss.slice(ei + end.length, ei + end.length + 2), '\n\n', 'blank line follows EGD-DESIGN-V9-ACTIVEBAR-END');

  const block = surfaceCss.slice(bi, ei + end.length);
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex colors');
  assert.doesNotMatch(bare, /\b(?:rgba?|hsla?|oklch)\s*\(/i, 'no raw rgb/rgba/hsl/oklch literals');
  assert.doesNotMatch(bare, /\boutline\s*:\s*(?:none|0)\b/i, 'no outline:none');
  assert.doesNotMatch(bare, /!important/i, 'no !important');
  assert.doesNotMatch(bare, /backdrop-filter/i, 'no backdrop-filter');
  assert.doesNotMatch(bare, /--[a-z0-9-]+\s*:/i, 'no new custom properties declared in ACTIVEBAR block');

  const rules = readCssRules(block);
  assert.equal(rules.length, 2, 'ACTIVEBAR defines normal rule + high-contrast media twin');
  const plainRule = rules.find((r) => r.media.length === 0);
  const hcRule = rules.find((r) => r.media.includes('(prefers-contrast: more), (forced-colors: active)'));
  assert.ok(plainRule, 'normal active-bar override rule exists');
  assert.ok(hcRule, 'high-contrast/forced-colors active-bar twin rule exists');

  const expectedSel = ':root.egd-design-virtual[data-egd-active-bar-head="1"] .egd-card-chrome-item[data-active="1"] > .egd-card-chrome-bar';
  for (const rule of rules) {
    assert.deepEqual(rule.selectors, [expectedSel], `selector gated on look + flag + active bar: ${rule.selectors}`);
    const decls = Object.fromEntries(rule.declarations);
    assert.deepEqual(Object.keys(decls), ['background'], 'overrides background only (preserves selected border & occlusion clip-path)');
  }

  const plainBg = Object.fromEntries(plainRule.declarations).background;
  assert.match(plainBg, /^linear-gradient\(180deg,\s*var\(--egdv-b-head-top-active,\s*var\(--egdv-header-tint\)\),\s*var\(--egdv-b-head-base,\s*var\(--egd-surface-elevated\)\)\)$/,
    'reuses existing active header gradient tokens with existing root active-head fallback');
  assert.equal(Object.fromEntries(hcRule.declarations).background, 'var(--egd-surface-elevated)',
    'high-contrast twin matches flat active header surface');

  assert.match(polishTestSrc, /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'ACTIVEBAR'[^\]]*\]/, 'ACTIVEBAR registered in EXTRA_STRIP_BLOCK_NAMES');

  // Existing CHROMELAYER active rule (around line 39513) must remain untouched.
  const chromeBlock = surfaceCss.slice(
    surfaceCss.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-BEGIN */'),
    surfaceCss.indexOf('/* EGD-DESIGN-V9-CHROMELAYER-END */'),
  );
  assert.match(
    chromeBlock,
    /:root\.egd-design-virtual \.egd-card-chrome-item\[data-active="1"\] > \.egd-card-chrome-bar \{\n  background: var\(--egd-surface-elevated\);\n  border-color: var\(--egd-outline\);\n\}/,
    'existing CHROMELAYER active bar rule stays untouched for OFF parity',
  );

  // Frozen ranges vs HEAD: CSS lines 1..17856 and helper/egdesk-desk-http.mjs
  const headCss = execFileSync('git', ['show', 'HEAD:apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css'], {
    cwd: appDir,
    encoding: 'utf8',
    maxBuffer: 1 << 27,
  }).replace(/\r\n/g, '\n');
  assert.equal(
    surfaceCss.split('\n').slice(0, 17856).join('\n'),
    headCss.split('\n').slice(0, 17856).join('\n'),
    'frozen CSS lines 1..17856 unchanged vs HEAD',
  );
  const curHttp = readFileSync(path.join(appDir, 'helper/egdesk-desk-http.mjs'), 'utf8');
  const headHttp = execFileSync('git', ['show', 'HEAD:apps/firefox-ui-demo/helper/egdesk-desk-http.mjs'], {
    cwd: appDir,
    encoding: 'utf8',
    maxBuffer: 1 << 26,
  });
  assert.equal(curHttp, headHttp, 'helper/egdesk-desk-http.mjs unchanged vs HEAD');
});

test('3. Controller root data attribute: OFF negative control, ON activation, look-off removal, and destroy cleanup', () => {
  const dom = createMiniDom({ lookOn: true });
  const state = { pan: { x: 0, y: 0 }, zoom: 1, activeEntityId: null };

  const ctrl = CardChromeLayer.createCardChromeLayerController({
    window: dom.win,
    document: dom.doc,
    viewport: dom.viewport,
    layer: dom.layer,
    state,
    initialEnabled: true,
    isLookOn: () => CardChromeLayer.isCardChromeLookOn(dom.doc),
  });

  // Negative control: default OFF must not emit data-egd-active-bar-head
  assert.equal(ctrl.isActiveBarHead(), false, 'default OFF');
  assert.equal(dom.root.getAttribute('data-egd-card-chrome-layer'), '1', 'chrome layer enabled');
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), null, 'flag attr absent when OFF');

  // Enable flag dynamically -> root attr set
  assert.equal(ctrl.setActiveBarHead(true), true);
  assert.equal(ctrl.isActiveBarHead(), true);
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), '1', 'flag attr set when ON');

  // Look OFF -> chrome layer disables and removes both root attrs
  dom.root.classList.remove('egd-design-virtual');
  ctrl.refreshLook();
  assert.equal(ctrl.isEnabled(), false, 'chrome layer turns off when look is off');
  assert.equal(dom.root.getAttribute('data-egd-card-chrome-layer'), null);
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), null, 'flag attr removed when look is OFF');

  // Look ON again -> both root attrs restored
  dom.root.classList.add('egd-design-virtual');
  ctrl.refreshLook();
  assert.equal(ctrl.isEnabled(), true);
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), '1', 'flag attr restored when look returns');

  // Turn flag OFF -> removes only flag attr while chrome layer stays ON
  assert.equal(ctrl.setActiveBarHead(false), false);
  assert.equal(dom.root.getAttribute('data-egd-card-chrome-layer'), '1');
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), null, 'flag attr removed on OFF');

  // Re-enable and destroy -> cleaned up
  ctrl.setActiveBarHead(true);
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), '1');
  ctrl.destroy();
  assert.equal(dom.root.getAttribute('data-egd-active-bar-head'), null, 'flag attr cleaned on destroy');
});

test('4. Light & dark WCAG contrast matches existing active header gradient and stays distinct from inactive bar', () => {
  for (const scheme of ['light', 'dark']) {
    const props = resolveVirtualProps(scheme);
    const inactiveBg = resolveColor('var(--egd-surface-elevated)', props);
    const activeTop = resolveColor('var(--egdv-header-tint)', props);
    const activeBottom = resolveColor('var(--egd-surface-elevated)', props);
    const titleInk = resolveColor('var(--egd-on-surface)', props);
    const iconInk = resolveColor('var(--egd-on-surface-variant)', props);

    assert.ok(inactiveBg && activeTop && activeBottom && titleInk && iconInk, `${scheme} resolves all existing tokens`);
    assert.equal(activeTop.a, 1, `${scheme} active gradient top is fully opaque`);
    assert.equal(activeBottom.a, 1, `${scheme} active gradient bottom is fully opaque`);
    assert.notDeepEqual(
      [Math.round(activeTop.r), Math.round(activeTop.g), Math.round(activeTop.b)],
      [Math.round(inactiveBg.r), Math.round(inactiveBg.g), Math.round(inactiveBg.b)],
      `${scheme} active top color differs from inactive bar`,
    );

    // Exact same token stops as .egd-browser-card.egd-entity-active > .egd-card-header & .egd-file-card active header
    const titleTopRatio = contrastRatio(titleInk, activeTop);
    const titleBottomRatio = contrastRatio(titleInk, activeBottom);
    const iconTopRatio = contrastRatio(iconInk, activeTop);
    const iconBottomRatio = contrastRatio(iconInk, activeBottom);

    assert.ok(titleTopRatio >= 4.5, `${scheme} title contrast on active top (${titleTopRatio.toFixed(2)}) >= 4.5`);
    assert.ok(titleBottomRatio >= 4.5, `${scheme} title contrast on active bottom (${titleBottomRatio.toFixed(2)}) >= 4.5`);
    assert.ok(iconTopRatio >= 4.5, `${scheme} icon/grip contrast on active top (${iconTopRatio.toFixed(2)}) >= 4.5`);
    assert.ok(iconBottomRatio >= 4.5, `${scheme} icon/grip contrast on active bottom (${iconBottomRatio.toFixed(2)}) >= 4.5`);
  }
});

test('5. Headless Gecko: OFF matches baseline, ON matches active header gradient, selected border & look-off preserved', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko();
  } catch (err) {
    const reason = geckoSkipReason(err);
    if (reason) {
      t.skip(reason);
      return;
    }
    throw err;
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-activebar-'));
  try {
    const htmlPath = path.join(tmpDir, 'activebar.html');
    const html = `<!doctype html>
<html class="egd-design-virtual" data-egd-card-chrome-layer="1">
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="${pathToFileURL(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css')).href}" />
</head>
<body>
  <div id="egd-canvas-viewport">
    <div id="egd-canvas-layer">
      <div class="egd-canvas-card egd-browser-card egd-entity-active">
        <div class="egd-card-header" id="ref-active-browser-header">Active Browser Header</div>
      </div>
    </div>
    <div id="egd-card-chrome-layer">
      <div class="egd-card-chrome-item" id="item-active" data-active="1" data-selected="0">
        <div class="egd-card-chrome-bar" id="bar-active">
          <span class="egd-card-chrome-title">Active Card</span>
        </div>
      </div>
      <div class="egd-card-chrome-item" id="item-active-selected" data-active="1" data-selected="1">
        <div class="egd-card-chrome-bar" id="bar-active-selected">
          <span class="egd-card-chrome-title">Active Selected Card</span>
        </div>
      </div>
      <div class="egd-card-chrome-item" id="item-inactive" data-active="0" data-selected="0">
        <div class="egd-card-chrome-bar" id="bar-inactive">
          <span class="egd-card-chrome-title">Inactive Card</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
    writeFileSync(htmlPath, html, 'utf8');
    await gecko.navigate(pathToFileURL(htmlPath).href);

    const res = await gecko.call(() => {
      const root = document.documentElement;
      const refHeader = document.getElementById('ref-active-browser-header');
      const barActive = document.getElementById('bar-active');
      const barActiveSel = document.getElementById('bar-active-selected');
      const barInactive = document.getElementById('bar-inactive');
      const snap = (el) => {
        const cs = getComputedStyle(el);
        return {
          bgColor: cs.backgroundColor,
          bgImage: cs.backgroundImage,
          borderTopColor: cs.borderTopColor,
          color: cs.color,
        };
      };

      // 1) Flag OFF (negative control)
      root.removeAttribute('data-egd-active-bar-head');
      const off = {
        refHeader: snap(refHeader),
        active: snap(barActive),
        activeSel: snap(barActiveSel),
        inactive: snap(barInactive),
      };

      // 2) Flag ON
      root.setAttribute('data-egd-active-bar-head', '1');
      const on = {
        refHeader: snap(refHeader),
        active: snap(barActive),
        activeSel: snap(barActiveSel),
        inactive: snap(barInactive),
      };

      // 3) Look OFF (even if flag attr remains)
      root.classList.remove('egd-design-virtual');
      const lookOff = {
        active: snap(barActive),
        inactive: snap(barInactive),
      };

      return { off, on, lookOff };
    });

    // Flag OFF: active and inactive bars are identical solid elevated surface (exact baseline parity)
    assert.equal(res.off.active.bgImage, 'none', 'OFF: active bar has no gradient');
    assert.equal(res.off.inactive.bgImage, 'none', 'OFF: inactive bar has no gradient');
    assert.equal(res.off.active.bgColor, res.off.inactive.bgColor, 'OFF: active and inactive bar bgColor identical');

    // Flag ON: active bar reuses the exact same linear-gradient as active card header; inactive stays solid
    assert.match(res.on.refHeader.bgImage, /^linear-gradient\(/, 'reference active header uses linear-gradient');
    assert.equal(res.on.active.bgImage, res.on.refHeader.bgImage, 'ON: active bar backgroundImage equals existing active header gradient');
    assert.equal(res.on.activeSel.bgImage, res.on.refHeader.bgImage, 'ON: active+selected bar also gets active header gradient');
    assert.equal(res.on.inactive.bgImage, 'none', 'ON: inactive bar remains solid without gradient');
    assert.equal(res.on.inactive.bgColor, res.off.inactive.bgColor, 'ON: inactive bar backgroundColor unchanged');

    // Selected border distinction preserved identically between OFF and ON
    assert.equal(res.on.activeSel.borderTopColor, res.off.activeSel.borderTopColor, 'ON: selected border color unchanged');
    assert.notEqual(res.on.activeSel.borderTopColor, res.on.active.borderTopColor, 'selected border remains distinct from unselected border');

    // Look OFF: V9 ACTIVEBAR rule does not apply
    assert.equal(res.lookOff.active.bgImage, 'none', 'look OFF: active bar gradient does not apply');
  } finally {
    await gecko.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
