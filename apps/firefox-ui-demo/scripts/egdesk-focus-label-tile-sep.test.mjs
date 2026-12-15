// 임시 이름 (Lane FOCUSLABEL, 2026-12-15):
// (1) EGDESK_FOCUS_HIDE_BOARD_LABEL (capability: focusHideBoardLabel, root attr: data-egd-focus-hide-board-label="1",
//     CSS V9 block: EGD-DESIGN-V9-FOCUSLABEL, 기본 꺼짐): 집중 보기에서 보드 이름표(.egd-board-region-head)가
//     카드 본문·크롬 바·집중 보기 알약 위에 겹치지 않도록 숨긴다.
// (2) EGDESK_TILE_TITLE_SEPARATOR (capability: tileTitleSeparator, 기본 꺼짐): 25% 줌 최소화·타일 표시에서
//     여러 자식 노드를 가진 이름 상자(.egd-desk-window-identity: 위젯 종류 배지 + 제목)를 기존 구분자(' · ')로 잇는다.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { readCssRules } from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const surfaceCss = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');
const surfaceJs = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
const bridgeSrc = readFileSync(path.join(appDir, 'helper/codex-bridge-server.mjs'), 'utf8');
const realEngineSrc = readFileSync(path.join(appDir, 'helper/egdesk-real-engine-check.mjs'), 'utf8');
const polishTestSrc = readFileSync(path.join(appDir, 'scripts/egdesk-design-v9-detail-polish.test.mjs'), 'utf8');

test('1. Bridge capability and surface wiring: both FOCUSLABEL flags default off and gate strictly on === "on"', () => {
  assert.match(
    bridgeSrc,
    /\.\.\.\(process\.env\.EGDESK_FOCUS_HIDE_BOARD_LABEL === 'on' \? \{ focusHideBoardLabel: true \} : \{\}\),/,
    'bridge gates focusHideBoardLabel strictly on === "on"',
  );
  assert.match(
    bridgeSrc,
    /\.\.\.\(process\.env\.EGDESK_TILE_TITLE_SEPARATOR === 'on' \? \{ tileTitleSeparator: true \} : \{\}\),/,
    'bridge gates tileTitleSeparator strictly on === "on"',
  );
  assert.match(realEngineSrc, /'EGDESK_FOCUS_HIDE_BOARD_LABEL'/, 'real-engine-check lists EGDESK_FOCUS_HIDE_BOARD_LABEL');
  assert.match(realEngineSrc, /'EGDESK_TILE_TITLE_SEPARATOR'/, 'real-engine-check lists EGDESK_TILE_TITLE_SEPARATOR');

  assert.match(surfaceJs, /let focusHideBoardLabelCapEnabled = false;/, 'surface defaults focusHideBoardLabelCapEnabled to false');
  assert.match(surfaceJs, /let tileTitleSeparatorCapEnabled = false;/, 'surface defaults tileTitleSeparatorCapEnabled to false');
  assert.match(surfaceJs, /bridgeState\.capabilities\.focusHideBoardLabel === true/, 'surface reads focusHideBoardLabel strictly');
  assert.match(surfaceJs, /bridgeState\.capabilities\.tileTitleSeparator === true/, 'surface reads tileTitleSeparator strictly');
  assert.match(surfaceJs, /typeof formatSemanticTitleNodeText === 'function'/, 'tile title helper is typeof-guarded for sliced test harnesses');
});

test('2. CSS V9 block EGD-DESIGN-V9-FOCUSLABEL obeys scope, blank lines, token hygiene, and EXTRA_STRIP_BLOCK_NAMES', () => {
  const beginMarker = '/* EGD-DESIGN-V9-FOCUSLABEL-BEGIN */';
  const endMarker = '/* EGD-DESIGN-V9-FOCUSLABEL-END */';
  const lookEndMarker = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
  const beginIdx = surfaceCss.indexOf(beginMarker);
  const endIdx = surfaceCss.indexOf(endMarker);
  const lookEndIdx = surfaceCss.indexOf(lookEndMarker);

  assert.ok(beginIdx > 0 && endIdx > beginIdx, 'FOCUSLABEL V9 block exists');
  assert.ok(endIdx < lookEndIdx, 'FOCUSLABEL V9 block sits before EGD-DESIGN-VIRTUAL-END');
  assert.equal(surfaceCss.slice(beginIdx - 2, beginIdx), '\n\n', 'blank line before FOCUSLABEL block');
  assert.equal(surfaceCss.slice(endIdx + endMarker.length, endIdx + endMarker.length + 2), '\n\n', 'blank line after FOCUSLABEL block');

  const block = surfaceCss.slice(beginIdx, endIdx + endMarker.length);
  assert.match(block, /임시 이름/, 'temporary name comment present in CSS block');
  const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|outline:\s*none|!important/, 'no raw colors, outline:none, or !important');

  const rules = readCssRules(bare);
  assert.ok(rules.length >= 1, 'at least one CSS rule in FOCUSLABEL block');
  for (const rule of rules) {
    for (const sel of rule.selectors) {
      assert.ok(
        sel.startsWith(':root.egd-design-virtual[data-egd-focus-hide-board-label="1"].egd-card-focus-active'),
        `selector must be scoped to virtual look + flag attr + focus-active: ${sel}`,
      );
    }
  }

  assert.match(
    polishTestSrc,
    /const EXTRA_STRIP_BLOCK_NAMES = \[[^\]]*'FOCUSLABEL'[^\]]*\]/,
    'FOCUSLABEL registered in EXTRA_STRIP_BLOCK_NAMES',
  );
});

test('3. Tile title separator (EGDESK_TILE_TITLE_SEPARATOR): OFF negative control vs ON existing middle-dot join', () => {
  const fnStart = surfaceJs.indexOf('  function formatSemanticTitleNodeText(node) {');
  assert.ok(fnStart > 0, 'formatSemanticTitleNodeText exists in surface script');
  const fnEnd = surfaceJs.indexOf('\n  }\n', fnStart);
  assert.ok(fnEnd > fnStart);
  const fnSrc = surfaceJs.slice(fnStart, fnEnd + 4);

  const runHelper = (flagOn, node) => {
    const ctx = vm.createContext({ tileTitleSeparatorCapEnabled: flagOn });
    vm.runInContext(fnSrc, ctx);
    return ctx.formatSemanticTitleNodeText(node);
  };

  const mkIdentity = (children) => ({
    childNodes: children,
    get textContent() { return children.map(c => c.textContent).join(''); },
  });

  const artboardIdentity = mkIdentity([
    { textContent: '도식' },
    { textContent: '층 점검용 아트보드' },
  ]);
  const compareIdentity = mkIdentity([
    { textContent: '비교' },
    { textContent: '대안 비교' },
  ]);
  const editingIdentity = mkIdentity([
    { textContent: '' }, // icon svg
    { textContent: '차트' },
    { textContent: '핵심 지표 비교' },
    { textContent: '' }, // inline title input
  ]);
  const singleTitleNode = mkIdentity([{ textContent: '집중 보기 점검' }]);

  // Negative control (flag OFF): exact baseline concatenation preserved
  assert.equal(runHelper(false, artboardIdentity), '도식층 점검용 아트보드', 'OFF: matches baseline concatenation');
  assert.equal(runHelper(false, compareIdentity), '비교대안 비교', 'OFF: compare widget matches baseline');
  assert.equal(runHelper(false, singleTitleNode), '집중 보기 점검', 'OFF: single-child card unchanged');

  // Positive control (flag ON): joins non-empty child texts with existing ' · ' separator
  assert.equal(runHelper(true, artboardIdentity), '도식 · 층 점검용 아트보드', 'ON: diagram widget kind and title joined with middle dot');
  assert.equal(runHelper(true, compareIdentity), '비교 · 대안 비교', 'ON: compare widget kind and title joined with middle dot');
  assert.equal(runHelper(true, editingIdentity), '차트 · 핵심 지표 비교', 'ON: empty icon/input children ignored');
  assert.equal(runHelper(true, singleTitleNode), '집중 보기 점검', 'ON: single-child card unchanged');
  assert.equal(runHelper(true, null), '', 'ON: null node returns empty string');

  // Confirm both tile paths (zoomLandmarksExtractInput and installSemanticZoom titleFor) call formatSemanticTitleNodeText
  const extractIdx = surfaceJs.indexOf('function zoomLandmarksExtractInput(entry)');
  assert.ok(extractIdx > 0);
  const extractSlice = surfaceJs.slice(extractIdx, extractIdx + 600);
  assert.match(extractSlice, /formatSemanticTitleNodeText\(entry\.titleNode\)/, 'zoomLandmarksExtractInput uses formatSemanticTitleNodeText');

  const titleForIdx = surfaceJs.indexOf('const titleFor = entry => {');
  assert.ok(titleForIdx > 0);
  const titleForSlice = surfaceJs.slice(titleForIdx, titleForIdx + 400);
  assert.match(titleForSlice, /formatSemanticTitleNodeText\(node\)/, 'installSemanticZoom titleFor uses formatSemanticTitleNodeText');
});

test('4. Headless Gecko: Focus View board label overlap (OFF baseline parity, ON 0px overlap, exit restore, look-off parity)', async (t) => {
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

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-focuslabel-'));
  try {
    const htmlPath = path.join(tmpDir, 'focuslabel.html');
    const html = `<!doctype html>
<html class="egd-design-virtual egd-card-fullscreen-active egd-card-focus-active" data-egd-card-chrome-layer="1">
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="${pathToFileURL(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css')).href}" />
<style>
  html, body { margin: 0; padding: 0; width: 1280px; height: 720px; overflow: hidden; }
  #egd-canvas-viewport { position: fixed; inset: 0; }
  #egd-canvas-layer { position: absolute; inset: 0; }
</style>
</head>
<body>
  <div id="egd-canvas-viewport">
    <div id="egd-canvas-layer" data-egd-board-label="far" style="--egd-board-label-scale: 1;">
      <section id="proj-board-b" class="egd-board-region" style="left: 120px; top: 380px; width: 640px; height: 280px;">
        <div class="egd-board-region-head" id="board-head">
          <button type="button" class="egd-board-region-title" id="board-title">
            <span class="egd-board-region-name">보드 B · 층 비교</span>
          </button>
          <button type="button" class="egd-board-region-menu-button" id="board-menu">...</button>
        </div>
      </section>
      <div id="focused-card" class="egd-canvas-card egd-widget-card egd-card-fullscreen" style="left: 40px; top: 40px; width: 1200px; height: 620px; z-index: 40050;">
        <div class="egd-card-body" id="focused-body" style="width: 100%; height: 100%;">Card Body</div>
      </div>
    </div>
  </div>
</body>
</html>`;
    writeFileSync(htmlPath, html, 'utf8');
    await gecko.navigate(pathToFileURL(htmlPath).href);

    const res = await gecko.call(() => {
      const root = document.documentElement;
      const region = document.getElementById('proj-board-b');
      const head = document.getElementById('board-head');
      const body = document.getElementById('focused-body');
      const measure = () => {
        const hcs = getComputedStyle(head);
        const rcs = getComputedStyle(region);
        const hr = head.getBoundingClientRect();
        const br = body.getBoundingClientRect();
        const ovW = Math.max(0, Math.min(hr.right, br.right) - Math.max(hr.left, br.left));
        const ovH = Math.max(0, Math.min(hr.bottom, br.bottom) - Math.max(hr.top, br.top));
        return {
          regionDisplay: rcs.display,
          headDisplay: hcs.display,
          headPointerEvents: hcs.pointerEvents,
          headW: hr.width,
          headH: hr.height,
          overlapW: ovW,
          overlapH: ovH,
          overlapArea: ovW * ovH,
        };
      };

      // 1) Flag OFF in Focus View (negative control: baseline overlap reproduced)
      root.removeAttribute('data-egd-focus-hide-board-label');
      const offFocus = measure();

      // 2) Flag ON in Focus View (0px overlap)
      root.setAttribute('data-egd-focus-hide-board-label', '1');
      const onFocus = measure();

      // 3) Flag ON after exiting Focus View (board label restored)
      root.classList.remove('egd-card-focus-active', 'egd-card-fullscreen-active');
      const onDesk = measure();

      // 4) Look OFF in Focus View with flag attr still set (off-path invariant)
      root.classList.add('egd-card-focus-active', 'egd-card-fullscreen-active');
      root.classList.remove('egd-design-virtual');
      const lookOff = measure();

      return { offFocus, onFocus, onDesk, lookOff };
    });

    assert.notEqual(res.offFocus.headDisplay, 'none', 'OFF in Focus View: board head remains visible (baseline)');
    assert.ok(res.offFocus.overlapArea > 0, `OFF in Focus View: baseline overlap > 0 (got ${res.offFocus.overlapArea})`);

    assert.equal(res.onFocus.regionDisplay, 'none', 'ON in Focus View: board region hidden');
    assert.equal(res.onFocus.headDisplay, 'none', 'ON in Focus View: board head hidden');
    assert.equal(res.onFocus.headW, 0, 'ON in Focus View: board head width is 0');
    assert.equal(res.onFocus.headH, 0, 'ON in Focus View: board head height is 0');
    assert.equal(res.onFocus.overlapArea, 0, 'ON in Focus View: overlap area is 0px');

    assert.notEqual(res.onDesk.headDisplay, 'none', 'ON outside Focus View: board head restored on Desk');
    assert.ok(res.onDesk.headW > 0 && res.onDesk.headH > 0, 'ON outside Focus View: board head has non-zero box');

    assert.notEqual(res.lookOff.headDisplay, 'none', 'Look OFF: V9 rule does not apply');
    assert.ok(res.lookOff.overlapArea > 0, 'Look OFF: baseline behavior preserved');
  } finally {
    await gecko.close();
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
