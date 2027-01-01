// Wave 1 Surface Craft contract & Headless Gecko verification:
// Validates FOCUSCRAFT, CHATMARKDOWN, and ONTOLOGYV2 inside EGD-DESIGN-VIRTUAL:
// (1) virtual-look invariants (zero color literals, zero scheme blocks, zero !important,
//     integer px >= 10px, zero --egdv-a2-* leaks, high-contrast twins);
// (2) WCAG AA >= 4.5:1 contrast in light, dark, and high-contrast modes;
// (3) Headless Gecko computed-style proof across Focus View, Terminal Run Result,
//     Terminal Zoom-out Landmarks, Chat Markdown + Code Copy, Ontology Map V2 dark mode,
//     wider context menus, Minimap/Board Switcher neutral hover, and File/Memo scrollbars.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  compositeOver,
  contrastRatio,
  readCssRules,
  readRootProperties,
  resolveColor,
} from '../overlay/resources/EGDeskDesignTokens.sys.mjs';
import { geckoSkipReason, launchHeadlessGecko } from './egdesk-headless-gecko.support.mjs';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(path.join(appDir, 'overlay/CSS/eg-desk-surface.uc.css'), 'utf8').replace(/\r\n/g, '\n');

const LOOK_BEGIN = '/* ==== EGD-DESIGN-VIRTUAL-BEGIN ====';
const LOOK_END = '/* ==== EGD-DESIGN-VIRTUAL-END ==== */';
const REVEAL_BEGIN = '/* EGD-DESIGN-V9-REVEAL-BEGIN */';
const CONTRAST_MEDIA = '(prefers-contrast: more), (forced-colors: active)';
const SCOPED = /^(?::root\.egd-design-virtual|:where\(:root\.egd-design-virtual\))(?![\w-])/;
const BLOCKS = ['FOCUSCRAFT', 'CHATMARKDOWN', 'ONTOLOGYV2', 'LIVEQAFIX', 'WAVE3CRAFT', 'WAVE4CRAFT', 'WAVE5CRAFT', 'WAVE6HC', 'WAVE7CRAFT', 'WAVE8AUTH', 'WAVE9MENTION', 'SIDEDOCKFOCUS', 'ONTOV2AGENCY', 'VISUALBRIEF', 'PHASE3CRAFT', 'PHASE4CRAFT', 'PHASE5CRAFT', 'PHASE6CRAFT', 'PHASE8CRAFT', 'PHASE9CRAFT', 'PHASE10CRAFT', 'STUDIOCRAFT', 'WAVE2CRAFT', 'WAVE34CRAFT', 'EVEMESSYCRAFT'];

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const declMap = (rule) => Object.fromEntries(rule.declarations);

function extractBlock(name) {
  const beginMark = `/* EGD-DESIGN-V9-${name}-BEGIN */`;
  const endMark = `/* EGD-DESIGN-V9-${name}-END */`;
  const start = css.indexOf(beginMark);
  const end = css.indexOf(endMark);
  assert.ok(start > 0 && end > start, `missing block ${name}`);
  return {
    name,
    start,
    end: end + endMark.length,
    text: css.slice(start, end + endMark.length),
  };
}

function resolveVirtualProps(scheme) {
  const props = { ...readRootProperties(css, { scheme }) };
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const lookEnd = css.lastIndexOf(LOOK_END);
  for (const rule of readCssRules(css.slice(lookBegin, lookEnd))) {
    if (rule.media.length === 0 && rule.selectors.length === 1 && rule.selectors[0] === ':root.egd-design-virtual') {
      for (const [k, v] of rule.declarations) {
        if (k.startsWith('--')) props[k] = v;
      }
    }
  }
  const allRules = readCssRules(css);
  const termRule = allRules.find((r) => r.selectors.length === 1 && r.selectors[0] === '.egd-terminal-card'
    && r.declarations.some(([k]) => k === '--egd-terminal-bg'));
  if (termRule) {
    for (const [k, v] of termRule.declarations) {
      if (k.startsWith('--')) props[k] = v;
    }
  }
  return props;
}

function parseGeckoRgb(value) {
  const s = String(value || '').trim();
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i.exec(s);
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]), a: rgb[4] !== undefined ? Number(rgb[4]) : 1 };
  }
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/i.exec(s);
  if (srgb) {
    return {
      r: Math.round(Number(srgb[1]) * 255),
      g: Math.round(Number(srgb[2]) * 255),
      b: Math.round(Number(srgb[3]) * 255),
      a: srgb[4] !== undefined ? Number(srgb[4]) : 1,
    };
  }
  return null;
}

test('1. FOCUSCRAFT, CHATMARKDOWN, and ONTOLOGYV2 obey all virtual-look invariants and order before REVEAL', () => {
  const lookBegin = css.indexOf(LOOK_BEGIN);
  const revealBegin = css.indexOf(REVEAL_BEGIN);
  let cursor = lookBegin;
  for (const name of BLOCKS) {
    const b = extractBlock(name);
    assert.ok(b.start > cursor && b.end < revealBegin, `${name} ordered before REVEAL`);
    cursor = b.end;
    const bare = stripComments(b.text);
    const rules = readCssRules(b.text);
    assert.ok(rules.length >= 9, `${name} defines expected rules (${rules.length})`);
    assert.equal(/\u2014/.test(b.text), false, `${name} zero em-dash`);
    assert.doesNotMatch(bare, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i, `${name} zero color literals`);
    assert.doesNotMatch(bare, /prefers-color-scheme|data-egd-theme/, `${name} zero scheme selectors`);
    assert.doesNotMatch(bare, /!important/i, `${name} zero !important`);
    assert.doesNotMatch(bare, /--egdv-a2-/, `${name} zero --egdv-a2-* usage`);
    assert.doesNotMatch(bare, /prefers-reduced-motion\s*:\s*reduce/i, `${name} zero reduced-motion media`);
    assert.doesNotMatch(bare, /backdrop-filter/i, `${name} zero backdrop-filter`);
    assert.ok(rules.some((r) => r.media.includes(CONTRAST_MEDIA)), `${name} includes high-contrast pair`);
    for (const rule of rules) {
      for (const sel of rule.selectors) assert.match(sel, SCOPED, `${name} scoped: ${sel}`);
      for (const [prop, val] of rule.declarations) {
        assert.notEqual(prop, 'filter', `${name} no filter`);
        if (prop === 'outline' || prop === 'outline-width' || prop === 'outline-style') {
          assert.doesNotMatch(val, /^(?:none|0)\b/i, `${name} preserves focus outline`);
        }
        if (prop === 'opacity') assert.doesNotMatch(val, /^0(?:\.0+)?$/, `${name} no opacity: 0`);
        if (prop === 'visibility') assert.notEqual(val, 'hidden', `${name} no visibility: hidden`);
      }
    }
  }
});

test('2. WCAG AA >= 4.5:1 contrast across Light and Dark schemes for Terminal Run Result, Landmarks, Chat Markdown, Memo focus, and Ontology V2', () => {
  for (const scheme of ['light', 'dark']) {
    const props = resolveVirtualProps(scheme);
    const col = (expr) => {
      const c = resolveColor(expr, props);
      assert.ok(c, `${scheme} resolves ${expr}`);
      return c;
    };

    // Terminal Run Result & Terminal Zoom-out Landmarks (always dark)
    const termBg = col('var(--egd-terminal-bg)');
    const termCtrl = col('var(--egd-terminal-control)');
    const termInk = col('var(--egd-terminal-ink)');
    const termMuted = col('var(--egd-terminal-muted)');
    assert.ok(contrastRatio(termInk, termCtrl) >= 4.5, `${scheme} terminal run-result ink on control`);
    assert.ok(contrastRatio(termMuted, termCtrl) >= 4.5, `${scheme} terminal run-result note on control`);
    assert.ok(contrastRatio(termInk, termBg) >= 4.5, `${scheme} terminal command/tail ink on bg`);
    assert.ok(contrastRatio(termMuted, termBg) >= 4.5, `${scheme} terminal landmark sub/kind-tag on bg`);

    // Chat Markdown & Code Block Copy
    const surface = col('var(--egd-surface)');
    const elevated = col('var(--egd-surface-elevated)');
    const well = compositeOver(col('var(--egdv-well)'), elevated);
    const onSurface = col('var(--egd-on-surface)');
    const onVariant = col('var(--egd-on-surface-variant)');
    const successBg = compositeOver(col('var(--egd-success-bg)'), elevated);
    const successInk = col('var(--egd-success-ink)');
    assert.ok(contrastRatio(onSurface, surface) >= 4.5, `${scheme} code block text on surface`);
    assert.ok(contrastRatio(onVariant, well) >= 4.5, `${scheme} code lang & copy on well`);
    assert.ok(contrastRatio(successInk, successBg) >= 4.5, `${scheme} copied badge on success-bg`);
    assert.ok(contrastRatio(onVariant, elevated) >= 4.5, `${scheme} thread time on elevated`);

    // Memo focus-visible smooth tone
    const memoFocusBg = compositeOver(col('color-mix(in srgb, var(--egd-surface-elevated) 54%, var(--egd-note))'), elevated);
    assert.ok(contrastRatio(onSurface, memoFocusBg) >= 4.5, `${scheme} memo focus text contrast`);

    // Ontology Map V2 bridged well & overlays
    const ontoWell = compositeOver(col('var(--egdv-onto-well)'), elevated);
    const ontoSurface = col('var(--egdv-onto-surface-elevated)');
    const ontoInk = col('var(--egdv-onto-on-surface)');
    const ontoVar = col('var(--egdv-onto-on-surface-variant)');
    assert.ok(contrastRatio(ontoVar, ontoWell) >= 4.5, `${scheme} ontology pill text on bridged well`);
    assert.ok(contrastRatio(ontoInk, ontoSurface) >= 4.5, `${scheme} ontology overlays text on surface`);
    assert.ok(contrastRatio(ontoVar, ontoSurface) >= 4.5, `${scheme} ontology empty/hint text on surface`);

    // V9-LIVEQAFIX: All 6 semantic avatar tones keep >= 4.5:1 in BOTH light and dark schemes
    const avatarBgs = [
      'var(--egd-avatar-bg)',
      'var(--egd-note)',
      'color-mix(in srgb, var(--egd-account) 22%, var(--egd-surface-elevated))',
      'var(--egd-wood)',
      'var(--egd-primary-container)',
      'var(--egd-danger-bg)',
    ];
    for (let tone = 0; tone < avatarBgs.length; tone += 1) {
      const bg = compositeOver(col(avatarBgs[tone]), elevated);
      const ratio = contrastRatio(onSurface, bg);
      assert.ok(ratio >= 4.5, `${scheme} avatar tone ${tone} contrast >= 4.5 (got ${ratio.toFixed(2)})`);
      if (scheme === 'dark') {
        assert.ok(bg.r <= 115 && bg.g <= 125 && bg.b <= 115, `dark avatar tone ${tone} has zero white flash (${bg.r},${bg.g},${bg.b})`);
      }
    }
  }
});

test('3. Static contract: Focus View exit placement, approval pre max-height, board menu width, and W18 neutral hover', () => {
  const focusRules = readCssRules(extractBlock('FOCUSCRAFT').text).filter((r) => r.media.length === 0);
  const exitRule = focusRules.find((r) => r.selectors.includes(':root.egd-design-virtual #egd-focus-view-exit'));
  assert.ok(exitRule, 'exit pill rule exists');
  assert.equal(declMap(exitRule).top, 'auto');
  assert.equal(declMap(exitRule).right, '18px');
  assert.equal(declMap(exitRule).bottom, '14px');
  assert.equal(declMap(exitRule).left, 'auto');
  assert.equal(declMap(exitRule).opacity, '1');

  const chatRules = readCssRules(extractBlock('CHATMARKDOWN').text).filter((r) => r.media.length === 0);
  const approvalPre = chatRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-codex-approval-pending pre'));
  assert.ok(approvalPre, 'approval pre rule exists');
  assert.equal(declMap(approvalPre)['max-height'], undefined, 'a command is never cut without the button that opens it');
  assert.equal(declMap(approvalPre).overflow, 'auto');

  const ontoRules = readCssRules(extractBlock('ONTOLOGYV2').text).filter((r) => r.media.length === 0);
  const boardMenu = ontoRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-board-menu'));
  assert.ok(boardMenu, 'board menu rule exists');
  assert.equal(declMap(boardMenu)['min-width'], '184px');

  const minimapHover = ontoRules.find((r) => r.selectors.includes(':root.egd-design-virtual .egd-minimap-row:hover:not(.egd-minimap-row-active)'));
  assert.ok(minimapHover, 'minimap neutral hover rule exists');
  assert.equal(declMap(minimapHover).color, 'var(--egd-on-surface)');
});

test('4. Headless Gecko computed-style verification in Light and Dark schemes', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'v9-surface-craft-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-card-focus-active', 'egd-zoom-content-landmarks');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');
    root.setAttribute('data-egd-chat-header-single-line', '1');
    document.body.innerHTML = \`
      <button id="egd-focus-view-exit" type="button">집중 보기 나가기</button>
      <div id="egd-canvas-layer">
        <div id="focus-chat" class="egd-canvas-card egd-chat-card egd-card-fullscreen">
          <div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div>
          <div class="egd-codex-bubble egd-codex-bubble-assistant">
            <div class="egd-codex-bubble-content egd-codex-bubble-text">
              <div class="egd-codex-code-wrap">
                <div class="egd-codex-code-head">
                  <span class="egd-codex-code-lang">js</span>
                  <button id="code-copy" class="egd-codex-code-copy" data-copied="true">복사했습니다</button>
                </div>
                <pre id="code-pre" class="egd-codex-code-block" tabindex="0"><code>const x = 1;</code></pre>
              </div>
              <blockquote id="md-quote" class="egd-codex-blockquote">인용문</blockquote>
              <div class="egd-codex-table-wrap"><table id="md-table" class="egd-codex-table"><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></div>
            </div>
          </div>
          <div class="egd-codex-approval-pending"><pre id="approval-pre">diff</pre></div>
          <span id="thread-time" class="egd-codex-thread-time">방금</span>
        </div>
        <div id="term-card" class="egd-canvas-card egd-terminal-card">
          <div id="term-run" class="egd-terminal-run-result">
            <span id="term-note" class="egd-terminal-run-result-note">0.4s</span>
            <button id="term-close" class="egd-terminal-run-result-close">닫기</button>
          </div>
          <button id="term-landmark" class="egd-semantic-proxy" data-lod="outline" data-egd-landmark-kind="terminal">
            <span id="term-lm-sub" class="egd-landmark-sub">zsh</span>
            <span id="term-lm-tag" class="egd-landmark-kind-tag">터미널</span>
          </button>
        </div>
        <div id="onto-card" class="egd-canvas-card egd-ontology-card">
          <div class="egd-ontology-stage">
            <div id="onto-empty" class="egd-ontology-empty">표시할 내용이 없습니다.</div>
            <div id="onto-log" class="egd-ontology-window-log">기록</div>
            <div id="onto-hint" class="egd-ontology-stage-hint">드래그</div>
            <div id="onto-zoom" class="egd-ontology-stage-zoom-label">100%</div>
            <div id="onto-tools" class="egd-ontology-stage-mini-tools"><button class="egd-ontology-stage-mini-tool">+</button></div>
            <div class="egd-ontology-mapv2">
              <div class="egd-ontology-mapv2-header">
                <div class="egd-ontology-mapv2-counts"><span id="onto-pill" class="egd-ontology-mapv2-pill">3개</span></div>
              </div>
            </div>
          </div>
        </div>
        <div id="board-menu" class="egd-board-menu"><button class="egd-board-menu-item">열기</button></div>
        <div id="memo-exp" class="egd-canvas-card egd-memo-card" data-memo-expanded="true" style="width:320px;height:280px;">
          <div id="memo-body" class="egd-card-body">
            <div class="egd-memo-body"><textarea class="egd-memo-text">메모</textarea></div>
            <div id="memo-detail" class="egd-memo-detail"><div class="egd-memo-ask">ask</div></div>
          </div>
        </div>
        <div id="browser-zoom" class="egd-canvas-card egd-browser-card egd-entity-active" data-egd-browser-presentation="1">
          <div class="egd-card-header" style="--egd-browser-ui-scale: 2.857;">
            <div class="egd-desk-window-titlebar">
              <button id="zoom-dot" class="egd-card-dot egd-desk-window-control egd-card-dot-close"></button>
            </div>
          </div>
        </div>
        <div id="avatar-0" class="egd-profile-avatar egd-profile-avatar-tone-0">C</div>
        <div id="avatar-2" class="egd-profile-avatar egd-profile-avatar-tone-2">PM</div>
        <div id="board-missing" class="egd-canvas-card egd-board-missing" data-testid="board-missing-member"><strong>터미널</strong><button>열기</button></div>
        <div id="onto-err-card" class="egd-canvas-card egd-ontology-card egd-entity-active">
          <div class="egd-card-header"><div class="egd-ontology-title">기억 지도</div></div>
          <div class="egd-ontology-body"><div class="egd-ontology-stage"><div id="onto-err-box" class="egd-ontology-error"><span>불러오지 못했습니다</span><button>다시 시도</button></div></div></div>
        </div>
        <div id="onto-proxy-card" class="egd-canvas-card egd-ontology-card" data-egd-semantic-level="outline">
          <button id="onto-proxy-tile" class="egd-semantic-proxy" data-lod="outline"><span class="egd-semantic-label">기억 지도</span></button>
        </div>
        <div id="onto-w7-card" class="egd-canvas-card egd-ontology-card">
          <div class="egd-ontology-mapv2">
            <div id="w7-used-list" class="egd-ontology-loop-used-list">
              <button id="w7-chip" class="egd-ontology-loop-used-chip">메모 #1</button>
              <button id="w7-talk" class="egd-ontology-loop-talk-btn">고치기</button>
              <button id="onto-resolve" class="egd-ontology-loop-resolve-btn">이 값으로 확정</button>
              <span id="onto-topic-badge" class="egd-ontology-human-topic-badge">2</span>
              <div id="onto-log-drawer" class="egd-ontology-human-log-drawer"><div class="egd-ontology-human-log-row">방금 기록</div></div>
            </div>
          </div>
        </div>
        <div id="file-card" class="egd-canvas-card egd-file-card">
          <div class="egdesk-file-view">
            <div class="egdesk-file-code-editor"><div class="cm-editor"><div id="cm-gutters" class="cm-gutters">1</div></div></div>
            <div id="file-viewer" class="egdesk-file-viewer"><pre id="file-pre"><code>const a = 1;</code></pre></div>
          </div>
        </div>
        <div id="egd-chat-return"><button class="egd-chat-return-button">대화로 돌아가기</button></div>
        <div id="egd-desk-history" class="egd-store-panel"><div id="store-list" class="egd-store-list"><button class="egd-store-row">12월 9일</button></div></div>
        <section id="egd-joint-panel" class="egd-edge egd-frosted"><header><strong>사람과 공유</strong><button id="joint-close" class="egd-joint-button" data-testid="joint-panel-close">닫기</button></header><div class="egd-joint-panel-body"><button id="joint-connect" class="egd-joint-button" data-testid="joint-connect">이 주소에 연결</button></div></section>
        <section id="egd-unified-debug-drawer"><div id="ud-tablist" class="egd-ud-tablist"><button id="ud-tab-active" class="egd-ud-tab egd-ud-tab-active">진단</button></div><div class="egd-ud-panel"><div id="ud-metric" class="egd-ud-metric"><span id="ud-metric-label" class="egd-ud-metric-label">지연</span><strong id="ud-metric-val" class="egd-ud-metric-value">12ms</strong></div><div class="egd-ud-row"><span id="ud-row-meta" class="egd-ud-row-meta">09:42:11</span></div><div class="egd-ud-ontology-host"><div class="egd-ontology-mapv2"><div class="egd-ontology-mapv2-counts"><button id="mapv2-fit-btn" type="button" class="egd-ontology-mapv2-pill-btn egd-ontology-mapv2-fit-btn">화면 맞춤</button></div></div></div></div></section>
        <div class="egd-browser-menu egd-browser-account-menu"><button id="acct-checked" class="egd-browser-menu-item" role="menuitemradio" aria-checked="true">업무</button></div>
        <div class="egd-browser-menu egd-browser-account-menu"><div id="acct-confirm" class="egd-browser-account-confirm"><button id="acct-go" class="egd-browser-menu-item egd-browser-account-confirm-go">분리 환경 바꾸기</button></div></div>
        <div id="egd-dock"><button id="reopen-chip" class="egd-dock-btn egd-reopen-chip">닫은 창 다시 열기</button></div>
        <div id="chat-inline-form" class="egd-codex-thread-menu egd-codex-thread-menu-inline-form"><div class="egd-codex-thread-menu-actions"><button id="chat-save" class="egd-codex-thread-menu-item egd-codex-thread-menu-item-active">저장</button><button id="chat-del" class="egd-codex-thread-menu-item egd-codex-thread-menu-item-danger">삭제 실행</button></div></div>
        <div id="narrow-chat" class="egd-canvas-card egd-chat-card egd-entity-active" style="width: 410px; box-sizing: border-box;">
          <div class="egd-codex-conversation-pane">
            <div class="egd-codex-messages">
              <div class="egd-codex-message-row">
                <div class="egd-codex-message-stack">
                  <div id="long-url-bubble" class="egd-codex-bubble egd-codex-bubble-assistant">
                    <div class="egd-codex-bubble-content"><p id="long-url-p"><a id="long-url-link" class="egd-codex-inline-link" href="#">https://example.invalid/very-long-unbroken-segment-0123456789/abcdefghijklmnopqrstuvwxyz/0123456789/abcdefghijklmnopqrstuvwxyz/final-segment-path</a></p></div>
                  </div>
                </div>
              </div>
              <div id="jump-bottom-dock" class="egd-codex-jump-bottom-dock"><button id="jump-bottom" class="egd-codex-jump-bottom" data-testid="chat-jump-bottom"><span class="egd-codex-jump-bottom-text">맨 아래로</span><span id="jump-bottom-icon" class="egd-codex-jump-bottom-icon"></span></button></div>
            </div>
          </div>
          <div id="resize-se" class="egd-card-resize-hit egd-card-resize-hit-se"></div>
        </div>
        <div id="egd-selection-marquee" style="display:block;width:120px;height:80px;"></div>
        <div id="settings-content-form" class="egd-settings-content">
          <form class="egd-settings-agent-form">
            <div class="egd-settings-field egd-settings-field-invalid">
              <label id="agent-label" class="egd-settings-form-label">이름</label>
              <input id="agent-invalid-input" class="egd-settings-form-input" value="중복" />
              <span id="agent-err" class="egd-settings-field-error">이미 있는 이름입니다</span>
            </div>
            <div class="egd-settings-segmented">
              <button id="seg-active" type="button" class="egd-settings-segment egd-settings-segment-active" aria-pressed="true">어둡게</button>
            </div>
            <div class="egd-settings-swatches">
              <button id="swatch-active" type="button" class="egd-settings-swatch egd-profile-avatar-tone-0 egd-settings-swatch-active" aria-pressed="true"></button>
            </div>
            <span id="agent-count" class="egd-settings-form-count">2 / 40</span>
            <div id="agent-form-actions" class="egd-settings-form-actions"><button type="button" class="egd-settings-btn">취소</button></div>
          </form>
          <div id="settings-agent-row" class="egd-settings-agent-row">Agent</div>
          <div id="settings-mcp-row" class="egd-settings-mcp-row">MCP</div>
          <div id="settings-usage-card" class="egd-settings-usage">주간 한도 · 84%</div>
        </div>
        <div id="approval-standalone" class="egd-codex-approval-pending"><p>실행 승인</p></div>
        <div id="choice-standalone" class="egd-codex-user-input"><strong>선택</strong><button id="choice-option" type="button" class="egd-codex-user-input-choice">보기</button></div>
        <div id="ud-card-hc" class="egd-ud-card"></div>
        <div id="egd-placement-dialog"><div class="egd-placement-fields"><label>X<input id="place-x" value="120" /></label></div></div>
        <input id="board-draw-name" class="egd-board-draw-name" aria-invalid="true" value="" />
        <div id="auth-card" class="egd-codex-auth-card"><div class="egd-codex-auth-title">로그인</div><div id="auth-code" class="egd-codex-auth-code">ABCD-1234</div></div>
        <div id="acct-card" class="egd-settings-account-card"><div class="egd-settings-account-copy"><div class="egd-settings-account-title">Codex</div></div></div>
        <div id="mention-menu" class="egd-codex-mention-menu"><div id="mention-opt-sel" class="egd-codex-mention-option" aria-selected="true"><span class="egd-codex-mention-option-name">Codex</span><span id="mention-opt-hint" class="egd-codex-mention-option-hint">대표</span></div></div>
        <button id="member-chip" type="button" class="egd-codex-thread-member egd-codex-thread-member-clickable">Codex</button>
        <aside id="egd-side-dock" style="width: 460px;">
          <div class="egd-side-dock-splitter"></div>
          <div class="egd-side-dock-head">
            <div class="egd-side-dock-tabs">
              <button id="sd-tab-active" type="button" class="egd-side-dock-tab" aria-selected="true"><span class="egd-side-dock-tab-label">대화</span></button>
            </div>
            <div class="egd-side-dock-actions">
              <button id="sd-unpin-hidden" type="button" class="egd-side-dock-btn egd-side-dock-unpin-btn" hidden>캔버스로 보내기</button>
            </div>
          </div>
          <div class="egd-side-dock-stage">
            <div id="egd-side-dock-empty" class="egd-side-dock-empty">
              <h3 class="egd-side-dock-empty-title">사이드 패널</h3>
              <div id="sd-quick-grid" class="egd-side-dock-quick-grid">
                <button id="sd-quick-brief" type="button" class="egd-side-dock-quick-btn" data-quick-action="brief">최신 브리프 보기</button>
              </div>
            </div>
            <div id="sd-pinned-card" class="egd-canvas-card egd-side-dock-card" style="width: 834px; height: 900px;"><div id="sd-pinned-head" class="egd-card-header"><div id="sd-pinned-dots" class="egd-card-dots-shell"></div><span id="sd-pinned-grip" class="egd-window-grip"></span></div></div>
            <div id="sd-file-card" class="egd-canvas-card egd-file-card egd-side-dock-card"><div id="sd-file-view" class="egdesk-file-view"><div class="egdesk-file-tree-panel"></div><div class="egdesk-file-workspace"></div></div></div>
            <div id="sd-memo-card" class="egd-canvas-card egd-memo-card egd-side-dock-card" data-memo-expanded="true"><div class="egd-card-body"><div class="egd-memo-body"><textarea id="sd-memo-text" class="egd-memo-text"></textarea></div></div></div>
            <div id="sd-term-card" class="egd-canvas-card egd-terminal-card egd-side-dock-card"><div id="sd-term-body" class="egd-card-body"></div></div>
            <div id="sd-chat-card" class="egd-canvas-card egd-chat-card egd-side-dock-card" style="width: 420px; box-sizing: border-box;">
              <div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div>
              <div class="egd-chat-card-body">
                <div id="sd-chat-head" class="egd-codex-thread-active-head">
                  <button type="button" class="egd-codex-conversation-back">←</button>
                  <div class="egd-codex-thread-active-title">물류 보드 대화방 긴 제목 말줄임표 테스트</div>
                  <button type="button" class="egd-codex-conversation-menu-trigger">⋯</button>
                  <div id="sd-chat-members-row" class="egd-codex-thread-members-row"><div class="egd-codex-thread-members"></div><button type="button" class="egd-codex-thread-members-action">초대</button></div>
                </div>
                <div id="sd-chat-msg-menu" class="egd-codex-thread-menu egd-codex-message-menu" role="menu"><button type="button" class="egd-codex-thread-menu-item">브리프로 보기</button></div>
              </div>
            </div>
            <div id="sd-hidden-card" class="egd-canvas-card egd-side-dock-card" hidden></div>
            <article id="sd-vbrief-custom" class="egd-vbrief egd-side-dock-custom" data-egd-brief-host="side-dock" style="width: 420px; box-sizing: border-box;">
              <header class="egd-vbrief-header">
                <div class="egd-vbrief-title-group"><h2 class="egd-vbrief-title">회사 서버 · 기억 요약</h2></div>
                <div id="sd-vb-actions" class="egd-vbrief-actions">
                  <select class="egd-vbrief-history-select"><option>회사 서버 · 기억 요약</option></select>
                  <button type="button" class="egd-vbrief-btn egd-vbrief-btn-copy-md">마크다운 복사</button>
                  <button type="button" class="egd-vbrief-btn egd-vbrief-btn-save-memo">메모로 저장</button>
                  <button type="button" class="egd-vbrief-btn egd-vbrief-btn-present">발표 모드</button>
                  <button type="button" class="egd-vbrief-btn">스토리</button>
                  <button type="button" class="egd-vbrief-btn">캔버스로</button>
                  <div class="egd-vbrief-more-wrap"><button type="button" class="egd-vbrief-btn egd-vbrief-btn-more">⋯</button><div id="sd-vb-more-open" class="egd-vbrief-more-menu" role="menu"><button type="button" class="egd-vbrief-more-item">이 브리프로 질문</button></div></div>
                  <button id="sd-vb-close-btn" type="button" class="egd-vbrief-btn">닫기</button>
                </div>
              </header>
            </article>
            <div id="sd-hidden-custom" class="egd-side-dock-custom" hidden></div>
          </div>
        </aside>
        <button id="egd-side-dock-toggle" type="button" class="egd-rail-icon"><span class="egd-ui-icon" style="display:inline-block;width:16px;height:16px;"></span><span id="sd-count-badge" class="egd-side-dock-count-badge">2</span></button>
        <div id="egd-zoom-indicator">100%</div>
        <div id="egd-dock">Dock</div>
        <div id="egd-board-notice">알림 테스트</div>
        <div id="egd-canvas-layer"><div id="focus-split-sec" class="egd-canvas-card egd-browser-card egd-card-focus-split-secondary" data-focus-pane-active="true"><div id="focus-browser-gadget" class="egd-resource-gadget"></div><div id="vb-canvas-callout" class="egd-vbrief-canvas-callout"><span id="vb-callout-step" class="egd-vbrief-canvas-callout-step">2/4</span><span class="egd-vbrief-canvas-callout-text">이 파일 확인</span><button id="vb-callout-next" type="button" class="egd-vbrief-canvas-callout-next">다음 →</button></div></div><div id="focus-file-card" class="egd-canvas-card egd-file-card egd-card-focus-framed"><div id="focus-file-body" class="egd-card-body"><div class="egdesk-file-view"><div class="egdesk-file-toolbar"><button id="focus-file-tb-btn" type="button">보드 프로젝트 연결</button></div><div id="focus-code-editor" class="egdesk-file-code-editor"><div class="cm-editor cm-focused"><input id="focus-code-input" type="text" /></div></div><div class="egdesk-file-actions"><button id="focus-file-act" type="button">열기</button></div></div></div></div><div id="canvas-active-card" class="egd-canvas-card egd-ontology-card egd-entity-active"></div></div>
        <div id="egd-ontology-quick-add-modal" class="egd-ontology-quick-add-backdrop">
          <div id="onto-qa-dialog" class="egd-ontology-quick-add-dialog" role="dialog" aria-modal="true">
            <div class="egd-ontology-quick-add-foot"><button id="onto-qa-submit" type="button" class="egd-ontology-quick-add-submit">저장</button></div>
          </div>
        </div>
        <div id="egd-focus-capsule" class="egd-focus-capsule" role="toolbar">
          <button id="cap-exit" type="button">집중 보기 종료</button>
        </div>
        <div id="egd-focus-split-divider" class="egd-focus-split-divider" role="separator"></div>
        <button id="egd-focus-split-toggle" type="button" class="egd-focus-split-toggle" aria-pressed="true">분할 닫기</button>
        <button id="egd-focus-split-swap" type="button" class="egd-focus-split-swap">좌우 전환</button>
        <div id="egd-focus-split-menu" class="egd-focus-split-menu" role="menu"></div>
        <div id="onto-human-card" class="egd-canvas-card egd-ontology-card">
          <div id="onto-human-root" class="egd-ontology-human" data-compact="true" data-provenance-open="true">
            <div id="onto-human-bar" class="egd-ontology-human-bar">
              <input id="onto-human-search" class="egd-ontology-human-search" type="search" />
              <span id="onto-human-summary" class="egd-ontology-human-summary">4개 주제 · 12개 사실</span>
              <button id="onto-overview-brief-btn" type="button" class="egd-ontology-human-brief-btn">전체 브리프</button>
              <div class="egd-ontology-human-more-wrap"><button type="button" class="egd-ontology-human-more-btn">⋯</button><div id="onto-more-hidden" class="egd-ontology-human-more-menu" role="menu" hidden></div></div>
              <div id="onto-lint-ok" class="egd-ontology-human-action-status" data-tone="ok">2건 정리했습니다.</div>
            </div>
            <div id="onto-human-main" class="egd-ontology-human-main" hidden>
              <div id="onto-topics" class="egd-ontology-human-topics"><button type="button" class="egd-ontology-human-topic">회사 서버</button><button type="button" class="egd-ontology-human-topic">오리온-QA</button></div>
              <div id="onto-human-timeline" class="egd-ontology-human-timeline"></div>
              <section id="onto-human-log-drawer" class="egd-ontology-human-log-drawer"><div class="egd-ontology-human-log-row"><button type="button" class="egd-ontology-human-filter-btn">최근 변경</button></div></section>
            </div>
            <div id="onto-human-prov" class="egd-ontology-human-provenance">
              <button id="onto-prov-back" type="button" class="egd-ontology-human-prov-back">← 목록으로</button>
              <span id="onto-owner-badge" class="egd-ontology-human-owner-badge">내가 확정</span>
              <div class="egd-ontology-human-topic-actions">
                <button id="onto-copy-btn" type="button" class="egd-ontology-human-copy-btn" data-copied="true">복사했습니다</button>
                <button id="onto-brief-btn" type="button" class="egd-ontology-human-brief-btn">브리프로 요약</button>
              </div>
              <div class="egd-ontology-human-related"><div class="egd-ontology-human-related-list"><button id="onto-rel-chip" type="button" class="egd-ontology-human-related-chip"><span class="egd-ontology-human-related-chip-name">오리온-QA</span><span id="onto-rel-count" class="egd-ontology-human-related-chip-count">3</span></button></div></div>
              <div class="egd-ontology-human-prov-head"><div class="egd-ontology-human-prov-heading"><strong id="onto-prov-title" class="egd-ontology-human-prov-title">긴 한국어 사실 제목이 사이드 패널에서 잘리지 않고 줄바꿈됩니다.</strong></div></div>
              <button id="onto-restore-btn" type="button" class="egd-ontology-loop-restore-btn">이 옛 값으로 복원</button>
              <span id="onto-conflict-cand" class="egd-ontology-loop-badge egd-ontology-loop-conflict-candidate">충돌 후보 1/2</span>
              <span class="egd-ontology-human-entry-text">테스트 <mark id="onto-search-hit" class="egd-ontology-search-hit">오리온</mark> 검색</span>
              <div id="onto-banner" class="egd-ontology-human-banner egd-ontology-human-banner-status"><span>반영했습니다.</span><button id="onto-banner-undo" type="button" class="egd-ontology-human-banner-undo" data-testid="ontology-human-banner-undo">방금 작업 되돌리기</button></div>
              <div class="egd-ontology-loop-prov-history"><button id="onto-prov-hist-row" type="button" class="egd-ontology-loop-prov-history-row" data-item-key="f-1" data-ontology-since="true"><span class="egd-ontology-loop-prov-step">1단계 전</span><span class="egd-ontology-loop-prov-history-title">이전 기억</span></button></div>
              <div class="egd-ontology-human-prov-actions">
                <button id="onto-prov-copy" type="button" class="egd-ontology-human-prov-copy" data-testid="ontology-human-prov-copy">복사</button>
                <div id="onto-talk-actions" class="egd-ontology-loop-talk-actions">
                  <button id="onto-edit-btn" type="button" class="egd-ontology-loop-talk-btn egd-ontology-loop-edit-btn">직접 고치기</button>
                  <button id="onto-talk-btn" type="button" class="egd-ontology-loop-talk-btn" data-item-key="f-1" data-ontology-since="true">대화로 고치기</button>
                  <button id="onto-forbid-btn" type="button" class="egd-ontology-loop-talk-btn egd-ontology-loop-forbid-btn" data-item-key="f-1" data-ontology-since="true">이건 기억하지 마</button>
                </div>
              </div>
              <div class="egd-ontology-human-empty" data-empty-onboarding="true"><span class="egd-ontology-human-empty-msg">기억 없음</span><button id="onto-empty-cta" type="button" class="egd-ontology-human-empty-cta">+ 첫 기억 추가</button></div>
            </div>
          </div>
        </div>
        <button id="egd-focus-switcher-btn" type="button" class="egd-focus-switcher-btn"><span class="egd-focus-switcher-label">기억 지도</span><span class="egd-focus-switcher-caret">▾</span></button>
        <div id="egd-focus-switcher-menu" class="egd-focus-switcher-menu" role="menu">
          <button id="focus-sw-current" type="button" class="egd-focus-switcher-item" role="menuitem" aria-current="true"><span class="egd-focus-switcher-item-kind">기억</span><span class="egd-focus-switcher-item-title">기억 지도</span></button>
          <button id="focus-sw-active" type="button" class="egd-focus-switcher-item" role="menuitem" data-active="true"><span class="egd-focus-switcher-item-kind">파일</span><span class="egd-focus-switcher-item-title">app.js</span></button>
        </div>
        <div class="egd-canvas-card egd-visual-brief-card egd-card-focus-framed">
          <article class="egd-vbrief"><div id="vb-focus-body" class="egd-vbrief-body"></div></article>
        </div>
        <div class="egd-canvas-card egd-visual-brief-card egd-card-focus-framed"><div id="vb-presenter-card-body" class="egd-card-body"><article id="vb-presenter-root" class="egd-vbrief egd-vbrief-presenter" data-presenter="true">
          <header class="egd-vbrief-header"><h2 id="vb-presenter-title" class="egd-vbrief-title">발표 제목</h2></header>
          <div id="vb-presenter-body" class="egd-vbrief-body"></div>
          <div id="vb-presenter-bar" class="egd-vbrief-presenter-bar" role="toolbar">
            <button type="button" class="egd-vbrief-presenter-btn">←</button>
            <span id="vb-presenter-progress" class="egd-vbrief-presenter-progress">1 / 4</span>
            <button id="vb-presenter-exit" type="button" class="egd-vbrief-presenter-exit">발표 종료</button>
          </div>
        </article></div></div>
        <button id="egd-focus-side-dock-toggle" type="button" class="egd-focus-side-dock-toggle" aria-pressed="true">사이드 패널 접기</button>
        <div id="focus-bar" class="egd-focus-bar"><button type="button">집중 보기 종료 (Esc)</button></div>
        <article id="vbrief-root" class="egd-vbrief" data-egd-brief-host="canvas" data-egd-brief-layout="compare">
          <header class="egd-vbrief-header">
            <div class="egd-vbrief-title-group"><div class="egd-vbrief-meta-row"><span id="vb-updated-badge" class="egd-vbrief-updated-badge">업데이트됨</span></div><h2 id="vb-title" class="egd-vbrief-title">EG-Desk 시각 브리핑 v2.5</h2></div>
            <div class="egd-vbrief-actions">
              <button id="vb-copy-md" type="button" class="egd-vbrief-btn egd-vbrief-btn-copy-md" data-copied="true">복사했습니다</button>
              <button id="vb-ask-chat" type="button" class="egd-vbrief-btn egd-vbrief-btn-ask-chat">이 브리프로 질문</button>
              <div class="egd-vbrief-more-wrap"><button type="button" class="egd-vbrief-btn egd-vbrief-btn-more">⋯</button><div id="vb-more-hidden" class="egd-vbrief-more-menu" role="menu" hidden></div></div>
            </div>
          </header>
          <nav class="egd-vbrief-tour"><div class="egd-vbrief-tour-nav"><button id="vb-pill-active" class="egd-vbrief-tour-pill" data-active="true">1. 개요</button></div></nav>
          <div class="egd-vbrief-toc-chips">
            <div class="egd-vbrief-toc-filter-wrap">
              <input id="vb-toc-filter" type="search" class="egd-vbrief-toc-filter" data-testid="vbrief-toc-filter" placeholder="섹션 빠르게 찾기…" />
              <button id="vb-toc-filter-clear" type="button" class="egd-vbrief-toc-filter-clear" data-testid="vbrief-toc-filter-clear" hidden>×</button>
            </div>
          </div>
          <div id="vb-canvas-tour" class="egd-vbrief-canvas-tour" data-active="true"><span id="vb-canvas-tour-status" class="egd-vbrief-canvas-tour-status">1 / 3 · 개요</span><div class="egd-vbrief-canvas-tour-controls"><button id="vb-canvas-tour-start" type="button" class="egd-vbrief-canvas-tour-start">투어 시작 · 3단계</button></div></div>
          <div id="vb-body" class="egd-vbrief-body">
            <section id="vb-filter-dim-block" class="egd-vbrief-block" data-brief-block-type="metrics" data-filter-dim="true">
              <div class="egd-vbrief-metrics-grid"><div class="egd-vbrief-metric" data-tone="primary"><span id="vb-metric-val" class="egd-vbrief-metric-value">99.8</span></div></div>
            </section>
            <section id="vb-flow-active-block" class="egd-vbrief-block" data-brief-block-type="flow" data-brief-active="true">
              <div class="egd-vbrief-flow-wrap">
                <svg class="egd-vbrief-flow-svg" viewBox="0 0 200 100">
                  <g class="egd-vbrief-flow-lanes"><rect id="vb-lane-rect" class="egd-vbrief-flow-lane-rect" x="2" y="2" width="196" height="96"></rect></g>
                  <g class="egd-vbrief-flow-edge"><rect id="vb-edge-bg" class="egd-vbrief-flow-edge-bg" x="40" y="64" width="60" height="16" rx="4"></rect></g>
                  <g class="egd-vbrief-flow-node" data-tone="primary" data-has-card-ref="true"><rect id="vb-flow-rect" class="egd-vbrief-flow-node-rect" x="10" y="10" width="120" height="50"></rect><text id="vb-flow-label" class="egd-vbrief-flow-node-label" x="70" y="38">Bridge</text></g>
                </svg>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="bar-chart">
              <div class="egd-vbrief-barchart-list">
                <div class="egd-vbrief-barchart-row">
                  <div class="egd-vbrief-barchart-row-head"><span class="egd-vbrief-barchart-label">Ontology</span><span id="vb-bar-val" class="egd-vbrief-barchart-value">2.4x</span></div>
                  <svg class="egd-vbrief-barchart-svg" viewBox="0 0 100 10"><rect class="egd-vbrief-barchart-track" x="0" y="0" width="100" height="10"></rect><rect id="vb-bar-fill" class="egd-vbrief-barchart-fill" data-tone="success" x="0" y="0" width="80" height="10"></rect></svg>
                </div>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="timeline">
              <ol class="egd-vbrief-timeline">
                <li class="egd-vbrief-timeline-item" data-status="active"><span id="vb-tl-dot" class="egd-vbrief-timeline-dot"></span><div class="egd-vbrief-timeline-body"><div class="egd-vbrief-timeline-meta"><span id="vb-tl-time" class="egd-vbrief-timeline-time">16:00</span><span class="egd-vbrief-timeline-title">Phase 3</span></div></div></li>
              </ol>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="code">
              <div class="egd-vbrief-code-card"><div class="egd-vbrief-code-actions"><button id="vb-code-wrap-btn" type="button" class="egd-vbrief-code-wrap" aria-pressed="true" data-active="true">줄바꿈</button><button id="vb-code-copy-btn" type="button" class="egd-vbrief-code-copy" data-copied="true">복사됨 ✓</button></div><pre id="vb-code-pre-wrap" class="egd-vbrief-code-pre" data-wrap="true"><div id="vb-diff-add" class="egd-vbrief-code-line" data-diff-line="add"><span class="egd-vbrief-code-ln">1</span><span id="vb-code-text-wrap" class="egd-vbrief-code-text">+ok</span></div></pre></div>
              <div id="vb-check-footer" class="egd-vbrief-check-footer">1 / 2 선택됨 · 에이전트와 공유됨</div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="compare">
              <div class="egd-vbrief-compare-grid"><div id="vb-compare-col-ok" class="egd-vbrief-compare-col" data-tone="success">수정 후</div></div>
              <div class="egd-vbrief-history-list"><button id="vb-hist-active" type="button" class="egd-vbrief-more-item egd-vbrief-history-item" data-active="true"><span id="vb-hist-dot" class="egd-vbrief-history-dot"></span><span class="egd-vbrief-history-title">Phase 14 브리프</span></button></div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="tabs">
              <div class="egd-vbrief-tabs">
                <div class="egd-vbrief-tabs-list" role="tablist">
                  <button id="vb-tab-active" type="button" class="egd-vbrief-tab-btn" role="tab" aria-selected="true">아키텍처</button>
                </div>
                <div class="egd-vbrief-tab-panel" role="tabpanel"><p class="egd-vbrief-tab-summary">요약</p></div>
                <div id="vb-tab-hidden" class="egd-vbrief-tab-panel" role="tabpanel" hidden></div>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="layers">
              <div class="egd-vbrief-layers">
                <div class="egd-vbrief-layer" data-tone="primary">
                  <div class="egd-vbrief-layer-head"><span class="egd-vbrief-layer-name">Overlay</span></div>
                  <div class="egd-vbrief-layer-items">
                    <button id="vb-layer-pill" type="button" class="egd-vbrief-layer-pill" data-clickable="true" data-has-card-ref="true"><span class="egd-vbrief-layer-pill-label">Side-Dock</span><span class="egd-vbrief-layer-pill-link">↗</span></button>
                  </div>
                </div>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="sequence">
              <div class="egd-vbrief-seq-wrap">
                <svg class="egd-vbrief-seq-svg" viewBox="0 0 240 120">
                  <g class="egd-vbrief-seq-actor" data-tone="primary" data-clickable="true"><rect id="vb-seq-actor-rect" class="egd-vbrief-seq-actor-rect" x="10" y="10" width="80" height="30"></rect></g>
                  <g id="vb-seq-msg-ref" class="egd-vbrief-seq-msg" data-tone="primary" data-card-ref="card-1"><rect id="vb-seq-msg-bg" class="egd-vbrief-seq-msg-bg" x="50" y="60" width="90" height="18"></rect></g>
                </svg>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="actions">
              <div class="egd-vbrief-actions-grid">
                <button id="vb-action-btn" type="button" class="egd-vbrief-action-btn" data-action-type="open-file" data-tone="primary"><span class="egd-vbrief-action-kind">파일</span><span class="egd-vbrief-action-body"><span class="egd-vbrief-action-label">열기</span></span><span class="egd-vbrief-action-arrow">↗</span></button>
                <button id="vb-action-split" type="button" class="egd-vbrief-action-btn" data-action-type="focus-split"><span id="vb-action-split-kind" class="egd-vbrief-action-kind">분할</span><span class="egd-vbrief-action-body"><span class="egd-vbrief-action-label">나란히 보기</span></span><span class="egd-vbrief-action-arrow">↗</span></button>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="quadrant" data-collapsed="true">
              <div class="egd-vbrief-toc"><button id="vb-toc-active" type="button" class="egd-vbrief-toc-chip" data-active="true">우선순위</button></div>
              <div id="vb-quad-content" class="egd-vbrief-block-content" hidden>
                <div class="egd-vbrief-quad-wrap"><svg class="egd-vbrief-quad-svg" viewBox="0 0 240 160"><rect id="vb-quad-bg" class="egd-vbrief-quad-bg" x="10" y="10" width="220" height="140"></rect><g class="egd-vbrief-quad-point" data-tone="success" data-clickable="true"><circle id="vb-quad-dot" class="egd-vbrief-quad-dot" cx="120" cy="80" r="6"></circle></g></svg></div>
              </div>
            </section>
            <section class="egd-vbrief-block" data-brief-block-type="checklist">
              <div id="vb-check-progress" class="egd-vbrief-check-progress">1 / 2 완료</div>
              <ul class="egd-vbrief-checklist"><li class="egd-vbrief-check-item" data-status="done"><button id="vb-check-btn" type="button" role="checkbox" aria-checked="true" class="egd-vbrief-check-icon">✓</button><div class="egd-vbrief-check-content"><div class="egd-vbrief-check-label">검증 완료</div></div></li></ul>
            </section>
          </div>
        </article>
        <div id="board-room-410" class="egd-canvas-card egd-chat-card egd-entity-active" style="width: 410px; box-sizing: border-box;">
          <div class="egd-chat-card-head"><div class="egd-chat-card-header"></div></div>
          <div class="egd-chat-card-body" style="width: 100%;">
            <div class="egd-codex-chat-shell" style="width: 100%;">
              <div class="egd-codex-chat-main" style="width: 100%;">
                <div class="egd-codex-conversation-pane" style="width: 100%;">
                  <div id="br-head" class="egd-codex-thread-active-head" style="width: 100%; box-sizing: border-box;">
                    <button id="br-back" class="egd-codex-conversation-back">←</button>
                    <div id="br-title" class="egd-codex-thread-active-title">물류 보드 대화</div>
                    <button id="br-engine" class="egd-codex-engine-chip">Codex · GPT-5.4</button>
                    <button id="br-usage" class="egd-usage-meter"><span class="egd-usage-ring"></span><span class="egd-usage-text">사용량 80%</span></button>
                    <button id="br-menu" class="egd-codex-conversation-menu-trigger">⋯</button>
                    <div id="br-members" class="egd-codex-thread-members-row"><div class="egd-codex-thread-members"><span class="egd-codex-thread-member">나</span></div></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div id="egd-canvas-hint" data-visible="true">
        <div class="egd-canvas-hint-cue" data-cue="board" data-direction="left"><svg id="hint-arrow-left" class="egd-canvas-hint-arrow" viewBox="0 0 12 12"></svg><span>보드</span></div>
        <div class="egd-canvas-hint-cue" data-cue="dock" data-direction="down"><svg id="hint-arrow-down" class="egd-canvas-hint-arrow" viewBox="0 0 12 12"></svg><span>Dock</span></div>
      </div>
    \`;
  `);

  // Light scheme checks: Terminal Run Result & Terminal Landmark must stay dark with readable light ink
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'light' }]);
  const light = await gecko.eval(`(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return {
      exitRight: cs('#egd-focus-view-exit').right,
      exitBottom: cs('#egd-focus-view-exit').bottom,
      exitOpacity: cs('#egd-focus-view-exit').opacity,
      focusRadius: cs('#focus-chat').borderTopLeftRadius,
      termRunBg: cs('#term-run').backgroundColor,
      termRunColor: cs('#term-run').color,
      termNoteColor: cs('#term-note').color,
      termLmSub: cs('#term-lm-sub').color,
      termLmTag: cs('#term-lm-tag').color,
      approvalMaxH: cs('#approval-pre').maxHeight,
      threadTimeOpacity: cs('#thread-time').opacity,
      boardMenuMinW: cs('#board-menu').minWidth,
      ontoEmptySize: cs('#onto-empty').fontSize,
      memoOverflowY: cs('#memo-body').overflowY,
      zoomDotWidth: cs('#zoom-dot').width,
      missingDisplay: cs('#board-missing').display,
      missingAlign: cs('#board-missing').alignItems,
      storeListPadTop: cs('#store-list').paddingTop,
      storeListPadLeft: cs('#store-list').paddingLeft,
      jointConnectBg: cs('#joint-connect').backgroundColor,
      jointConnectColor: cs('#joint-connect').color,
      jointConnectBorder: cs('#joint-connect').borderTopStyle,
      jointConnectPadLeft: cs('#joint-connect').paddingLeft,
      udMetricLabelSize: cs('#ud-metric-label').fontSize,
      udRowMetaNumeric: cs('#ud-row-meta').fontVariantNumeric,
      acctConfirmBorderTop: cs('#acct-confirm').borderTopWidth,
      acctGoBg: cs('#acct-go').backgroundColor,
      acctGoColor: cs('#acct-go').color,
      reopenRadius: cs('#reopen-chip').borderTopLeftRadius,
      chatInlinePad: cs('#chat-inline-form').paddingTop,
      longUrlWrap: cs('#long-url-link').overflowWrap,
      longUrlPWrap: cs('#long-url-p').overflowWrap,
      longBubbleWidth: document.querySelector('#long-url-bubble').getBoundingClientRect().width,
      jumpBottomRadius: cs('#jump-bottom').borderTopLeftRadius,
      jumpBottomBg: cs('#jump-bottom').backgroundColor,
      jumpBottomColor: cs('#jump-bottom').color,
      jumpBottomDockPos: cs('#jump-bottom-dock').position,
      jumpBottomIconW: cs('#jump-bottom-icon').width,
      marqueeBorderStyle: cs('#egd-selection-marquee').borderTopStyle,
      resizeGripContent: getComputedStyle(document.querySelector('#resize-se'), '::after').content,
      agentLabelSize: cs('#agent-label').fontSize,
      agentCountSize: cs('#agent-count').fontSize,
      agentInvalidBg: cs('#agent-invalid-input').backgroundColor,
      agentInvalidColor: cs('#agent-invalid-input').color,
      agentContentPadBottom: cs('#settings-content-form').paddingBottom,
      agentFooterBg: cs('#agent-form-actions').backgroundColor,
      swatchActiveShadow: cs('#swatch-active').boxShadow,
      ontoSelBg: getComputedStyle(document.querySelector('#w7-chip'), '::selection').backgroundColor,
      ontoSelColor: getComputedStyle(document.querySelector('#w7-chip'), '::selection').color,
      chatSelBg: getComputedStyle(document.querySelector('#long-url-p'), '::selection').backgroundColor,
      chatSelColor: getComputedStyle(document.querySelector('#long-url-p'), '::selection').color,
      brTitleW: document.querySelector('#br-title').getBoundingClientRect().width,
      brBackTop: document.querySelector('#br-back').getBoundingClientRect().top,
      brBackBottom: document.querySelector('#br-back').getBoundingClientRect().bottom,
      brMenuTop: document.querySelector('#br-menu').getBoundingClientRect().top,
      brMenuRight: document.querySelector('#br-menu').getBoundingClientRect().right,
      brHeadRight: document.querySelector('#br-head').getBoundingClientRect().right,
      brMembersTop: document.querySelector('#br-members').getBoundingClientRect().top,
      canvasActiveOutlineDark: cs('#canvas-active-card').outlineColor,
      focusFileActBorderDark: cs('#focus-file-act').borderTopColor,
      focusFileTbBorderDark: cs('#focus-file-tb-btn').borderTopColor,
      ontoSearchBorderDark: cs('#onto-human-search').borderTopColor,
      ontoSearchRadiusDark: cs('#onto-human-search').borderTopLeftRadius,
      focusCodeEditorOutlineDark: (() => {
        document.querySelector('#focus-code-input').focus();
        return cs('#focus-code-editor').outlineWidth;
      })(),
      vbActiveBlockShadowDark: cs('#vb-flow-active-block').boxShadow,
      vbActiveBlockBorderLeftDark: cs('#vb-flow-active-block').borderLeftWidth,
      udTablistRadiusDark: cs('#ud-tablist').borderTopLeftRadius,
      udMetricValSizeDark: cs('#ud-metric-val').fontSize,
      mapv2FitBorderDark: cs('#mapv2-fit-btn').borderTopColor,
      vbCompareTopBorderDark: cs('#vb-compare-col-ok').borderTopWidth,
      ontoBarWrapDark: cs('#onto-human-bar').flexWrap,
      ontoSearchMinWDark: cs('#onto-human-search').minWidth,
      vbHistDotBgDark: cs('#vb-hist-dot').backgroundColor,
      sdVbMoreBounds: (() => {
        const dock = document.querySelector('#sd-vbrief-custom').getBoundingClientRect();
        const menu = document.querySelector('#sd-vb-more-open').getBoundingClientRect();
        return { dockLeft: dock.left, dockRight: dock.right, menuLeft: menu.left, menuRight: menu.right, menuWidth: menu.width };
      })(),
      vbCodeWrapWsDark: cs('#vb-code-text-wrap').whiteSpace,
      vbCheckFooterNumDark: cs('#vb-check-footer').fontVariantNumeric,
      settingsAgentBorderDark: cs('#settings-agent-row').borderTopColor,
      settingsMcpBorderDark: cs('#settings-mcp-row').borderTopColor,
      focusSplitMenuBottomDark: cs('#egd-focus-split-menu').bottom,
      ontoTopicShrinkDark: cs('#onto-topics > .egd-ontology-human-topic').flexShrink,
      settingsUsageBorderDark: cs('#settings-usage-card').borderTopColor,
      vbPresenterTitleSizeDark: cs('#vb-presenter-title').fontSize,
      vbPresenterBodyMaxWDark: cs('#vb-presenter-body').maxWidth,
      vbPresenterBarPosDark: cs('#vb-presenter-bar').position,
      vbPresenterBarBottomDark: cs('#vb-presenter-bar').bottom,
      vbPresenterCardBodyPadBottomDark: cs('#vb-presenter-card-body').paddingBottom,
      vbPresenterProgNumDark: cs('#vb-presenter-progress').fontVariantNumeric,
      ontoConflictCandNumDark: cs('#onto-conflict-cand').fontVariantNumeric,
      ontoSearchHitBgDark: cs('#onto-search-hit').backgroundColor,
      ontoBannerDisplayDark: cs('#onto-banner').display,
      vbSeqMsgCursorDark: cs('#vb-seq-msg-ref').cursor,
      sdChatHeadWrapDark: cs('#sd-chat-head').flexWrap,
      sdChatMembersBasisDark: cs('#sd-chat-members-row').flexBasis,
      sdChatMsgMenuMaxWDark: cs('#sd-chat-msg-menu').maxWidth,
      ontoTalkSinceShadowDark: cs('#onto-talk-btn').boxShadow,
      ontoForbidSinceShadowDark: cs('#onto-forbid-btn').boxShadow,
      ontoHistSinceShadowDark: cs('#onto-prov-hist-row').boxShadow,
      ontoTalkBorderDark: cs('#onto-talk-btn').borderTopColor,
      ontoForbidBorderDark: cs('#onto-forbid-btn').borderTopColor,
      ontoProvCopyBorderDark: cs('#onto-prov-copy').borderTopColor,
      ontoEditBorderDark: cs('#onto-edit-btn').borderTopColor,
      ontoHistBgDark: cs('#onto-prov-hist-row').backgroundColor,
      vbTocFilterRadiusDark: cs('#vb-toc-filter').borderTopLeftRadius,
      vbTocFilterBorderDark: cs('#vb-toc-filter').borderTopColor,
      vbTocFilterClearHiddenDark: cs('#vb-toc-filter-clear').display,
      vbFilterDimOpacityDark: cs('#vb-filter-dim-block').opacity,
    };
  })()`);

  assert.equal(light.exitRight, '18px');
  assert.equal(light.exitBottom, '14px');
  assert.equal(light.exitOpacity, '1');
  assert.equal(light.focusRadius, '0px');
  assert.equal(light.approvalMaxH, 'none');
  assert.equal(light.threadTimeOpacity, '1');
  assert.equal(light.boardMenuMinW, '184px');
  assert.equal(light.ontoEmptySize, '12px', 'Ontology Map V2 empty text is visible (not 0px)');
  assert.equal(light.memoOverflowY, 'auto', 'Memo card body scrolls vertically so .egd-memo-ask never clips');
  assert.ok(parseFloat(light.zoomDotWidth) <= 54, `zoomed-out active browser dot clamped <= 54px world (got ${light.zoomDotWidth})`);
  assert.equal(light.missingDisplay, 'flex');
  assert.equal(light.missingAlign, 'center');
  assert.ok(parseFloat(light.storeListPadTop) >= 5 && parseFloat(light.storeListPadLeft) >= 5, `Recovery history list gives >= 5px focus ring breathing room (got ${light.storeListPadTop}/${light.storeListPadLeft})`);
  assert.equal(light.jointConnectBorder, 'solid', 'Joint share connect button overrides .egd-edge button border reset');
  assert.ok(parseFloat(light.jointConnectPadLeft) >= 10, `Joint share connect button has pill padding (got ${light.jointConnectPadLeft})`);
  assert.ok(contrastRatio(parseGeckoRgb(light.jointConnectColor), parseGeckoRgb(light.jointConnectBg)) >= 4.5, 'light Joint share connect button contrast >= 4.5');
  assert.equal(light.udMetricLabelSize, '11px', 'W11 debug drawer metric label uses integer 11px');
  assert.match(light.udRowMetaNumeric, /tabular-nums/, 'W11 debug drawer row meta uses tabular-nums');
  assert.equal(light.acctConfirmBorderTop, '0px', 'Browser account inline confirm removes stray top hairline');
  assert.ok(contrastRatio(parseGeckoRgb(light.acctGoColor), parseGeckoRgb(light.acctGoBg)) >= 4.5, 'light Browser account confirm CTA contrast >= 4.5');
  assert.equal(light.reopenRadius, '999px', 'Reopen-closed chip uses virtual pill radius');
  assert.equal(light.chatInlinePad, '10px', 'Chat inline rename/delete form uses 10px breathing room');
  assert.equal(light.longUrlWrap, 'anywhere', 'Long inline links wrap anywhere inside Chat bubbles');
  assert.equal(light.longUrlPWrap, 'anywhere', 'Chat bubble paragraphs wrap unbroken tokens anywhere');
  assert.ok(light.longBubbleWidth <= 410, `140-char unbroken URL stays within 410px narrow Chat card (got ${light.longBubbleWidth})`);
  assert.equal(light.jumpBottomRadius, '999px', 'Chat jump-to-bottom cue uses virtual pill radius');
  assert.equal(light.jumpBottomDockPos, 'sticky', 'Chat jump-to-bottom dock is sticky over message log');
  assert.equal(light.jumpBottomIconW, '14px', 'Chat jump-to-bottom chevron icon is 14px');
  assert.ok(contrastRatio(parseGeckoRgb(light.jumpBottomColor), parseGeckoRgb(light.jumpBottomBg)) >= 4.5, 'light jump-bottom pill contrast >= 4.5');
  assert.equal(light.marqueeBorderStyle, 'solid', 'Selection marquee uses crisp solid border');
  assert.equal(light.resizeGripContent, '""', 'Active card SE corner resize hit renders whisper-quiet L-grip');
  assert.equal(light.agentLabelSize, '12px', 'Settings Agent form label uses integer 12px');
  assert.equal(light.agentCountSize, '11px', 'Settings Agent form counter uses integer 11px');
  assert.ok(contrastRatio(parseGeckoRgb(light.agentInvalidColor), parseGeckoRgb(light.agentInvalidBg)) >= 4.5, 'light invalid Agent input contrast >= 4.5');
  assert.equal(light.agentContentPadBottom, '0px', 'Settings content hosting Agent form keeps 0px bottom padding so sticky footer sits flush');
  const agentFooterBg = parseGeckoRgb(light.agentFooterBg);
  assert.ok(agentFooterBg && agentFooterBg.a === 1, `Agent form sticky footer is opaque (${light.agentFooterBg})`);
  assert.match(light.swatchActiveShadow, /4px/, `Selected Agent avatar swatch renders crisp 4px outer ring (${light.swatchActiveShadow})`);
  assert.ok(light.brTitleW >= 72, `410px Board Room title preserves >= 72px width (got ${light.brTitleW})`);
  assert.ok(Math.abs(light.brMenuTop - light.brBackTop) <= 4, `410px Board Room ellipsis stays on Row 1 beside back button (menuTop=${light.brMenuTop}, backTop=${light.brBackTop})`);
  assert.ok(light.brMenuRight <= light.brHeadRight + 1, `410px Board Room header fits without overflow (menuRight=${light.brMenuRight}, headRight=${light.brHeadRight})`);
  assert.ok(light.brMembersTop >= light.brBackBottom - 1, `Board Room participant row wraps cleanly to Row 2 (membersTop=${light.brMembersTop}, backBottom=${light.brBackBottom})`);

  const termRunBg = parseGeckoRgb(light.termRunBg);
  const termRunInk = parseGeckoRgb(light.termRunColor);
  const termNoteInk = parseGeckoRgb(light.termNoteColor);
  const termLmSub = parseGeckoRgb(light.termLmSub);
  const termLmTag = parseGeckoRgb(light.termLmTag);
  const termDarkBase = { r: 38, g: 41, b: 37, a: 1 };
  assert.ok(termRunBg && termRunBg.r <= 64 && termRunBg.g <= 68 && termRunBg.b <= 64, `terminal run-result is dark in light mode (${light.termRunBg})`);
  assert.ok(contrastRatio(termRunInk, termRunBg) >= 4.5, 'terminal run-result ink contrast >= 4.5');
  assert.ok(contrastRatio(termNoteInk, termRunBg) >= 4.5, 'terminal run-result note contrast >= 4.5');
  assert.ok(contrastRatio(termLmSub, termDarkBase) >= 4.5, `terminal landmark sub contrast >= 4.5 (${light.termLmSub})`);
  assert.ok(contrastRatio(termLmTag, termDarkBase) >= 4.5, `terminal landmark kind-tag contrast >= 4.5 (${light.termLmTag})`);

  // Dark scheme checks: Ontology Map V2 overlays must be dark with zero white leak
  await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', 'dark');`);
  await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: 'dark' }]);
  const dark = await gecko.eval(`(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return {
      ontoLogBg: cs('#onto-log').backgroundColor,
      ontoLogColor: cs('#onto-log').color,
      ontoHintBg: cs('#onto-hint').backgroundColor,
      ontoZoomBg: cs('#onto-zoom').backgroundColor,
      ontoToolsBg: cs('#onto-tools').backgroundColor,
      ontoPillBg: cs('#onto-pill').backgroundColor,
      ontoEmptyColor: cs('#onto-empty').color,
      codeCopyBg: cs('#code-copy').backgroundColor,
      codeCopyColor: cs('#code-copy').color,
      quoteBg: cs('#md-quote').backgroundColor,
      quoteColor: cs('#md-quote').color,
      avatar0Bg: cs('#avatar-0').backgroundColor,
      avatar0Color: cs('#avatar-0').color,
      avatar2Bg: cs('#avatar-2').backgroundColor,
      avatar2Color: cs('#avatar-2').color,
      ontoErrCardBg: cs('#onto-err-card').backgroundColor,
      ontoProxyBg: cs('#onto-proxy-tile').backgroundColor,
      hintArrowLeftTf: cs('#hint-arrow-left').transform,
      hintArrowDownTf: cs('#hint-arrow-down').transform,
      w7ListBg: cs('#w7-used-list').backgroundColor,
      w7ChipBg: cs('#w7-chip').backgroundColor,
      w7ChipColor: cs('#w7-chip').color,
      w7TalkColor: cs('#w7-talk').color,
      cmGuttersBg: cs('#cm-gutters').backgroundColor,
      fileViewerColor: cs('#file-viewer').color,
      filePreBg: cs('#file-pre').backgroundColor,
      chatReturnRadius: cs('#egd-chat-return').borderTopLeftRadius,
      jointConnectBg: cs('#joint-connect').backgroundColor,
      jointConnectColor: cs('#joint-connect').color,
      udTabBg: cs('#ud-tab-active').backgroundColor,
      udTabColor: cs('#ud-tab-active').color,
      udMetricBg: cs('#ud-metric').backgroundColor,
      acctCheckedBg: cs('#acct-checked').backgroundColor,
      acctCheckedColor: cs('#acct-checked').color,
      chatSaveBg: cs('#chat-save').backgroundColor,
      chatSaveColor: cs('#chat-save').color,
      chatDelBg: cs('#chat-del').backgroundColor,
      chatDelColor: cs('#chat-del').color,
      jumpBottomBg: cs('#jump-bottom').backgroundColor,
      jumpBottomColor: cs('#jump-bottom').color,
      agentInvalidBg: cs('#agent-invalid-input').backgroundColor,
      agentInvalidColor: cs('#agent-invalid-input').color,
      agentContentPadBottom: cs('#settings-content-form').paddingBottom,
      agentFooterBg: cs('#agent-form-actions').backgroundColor,
      swatchActiveShadow: cs('#swatch-active').boxShadow,
      ontoSelBg: getComputedStyle(document.querySelector('#w7-chip'), '::selection').backgroundColor,
      ontoSelColor: getComputedStyle(document.querySelector('#w7-chip'), '::selection').color,
      chatSelBg: getComputedStyle(document.querySelector('#long-url-p'), '::selection').backgroundColor,
      chatSelColor: getComputedStyle(document.querySelector('#long-url-p'), '::selection').color,
      brTitleW: document.querySelector('#br-title').getBoundingClientRect().width,
      brBackTop: document.querySelector('#br-back').getBoundingClientRect().top,
      brBackBottom: document.querySelector('#br-back').getBoundingClientRect().bottom,
      brMenuTop: document.querySelector('#br-menu').getBoundingClientRect().top,
      brMenuRight: document.querySelector('#br-menu').getBoundingClientRect().right,
      brHeadRight: document.querySelector('#br-head').getBoundingClientRect().right,
      brMembersTop: document.querySelector('#br-members').getBoundingClientRect().top,
      canvasActiveOutlineDark: cs('#canvas-active-card').outlineColor,
      focusFileActBorderDark: cs('#focus-file-act').borderTopColor,
      focusFileTbBorderDark: cs('#focus-file-tb-btn').borderTopColor,
      ontoSearchBorderDark: cs('#onto-human-search').borderTopColor,
      ontoSearchRadiusDark: cs('#onto-human-search').borderTopLeftRadius,
      focusCodeEditorOutlineDark: (() => {
        document.querySelector('#focus-code-input').focus();
        return cs('#focus-code-editor').outlineWidth;
      })(),
      vbActiveBlockShadowDark: cs('#vb-flow-active-block').boxShadow,
      vbActiveBlockBorderLeftDark: cs('#vb-flow-active-block').borderLeftWidth,
      udTablistRadiusDark: cs('#ud-tablist').borderTopLeftRadius,
      udMetricValSizeDark: cs('#ud-metric-val').fontSize,
      mapv2FitBorderDark: cs('#mapv2-fit-btn').borderTopColor,
      vbCompareTopBorderDark: cs('#vb-compare-col-ok').borderTopWidth,
      ontoBarWrapDark: cs('#onto-human-bar').flexWrap,
      ontoSearchMinWDark: cs('#onto-human-search').minWidth,
      vbHistDotBgDark: cs('#vb-hist-dot').backgroundColor,
      sdVbMoreBounds: (() => {
        const dock = document.querySelector('#sd-vbrief-custom').getBoundingClientRect();
        const menu = document.querySelector('#sd-vb-more-open').getBoundingClientRect();
        return { dockLeft: dock.left, dockRight: dock.right, menuLeft: menu.left, menuRight: menu.right, menuWidth: menu.width };
      })(),
      vbCodeWrapWsDark: cs('#vb-code-text-wrap').whiteSpace,
      vbCheckFooterNumDark: cs('#vb-check-footer').fontVariantNumeric,
      settingsAgentBorderDark: cs('#settings-agent-row').borderTopColor,
      settingsMcpBorderDark: cs('#settings-mcp-row').borderTopColor,
      focusSplitMenuBottomDark: cs('#egd-focus-split-menu').bottom,
      ontoTopicShrinkDark: cs('#onto-topics > .egd-ontology-human-topic').flexShrink,
      settingsUsageBorderDark: cs('#settings-usage-card').borderTopColor,
      vbPresenterTitleSizeDark: cs('#vb-presenter-title').fontSize,
      vbPresenterBodyMaxWDark: cs('#vb-presenter-body').maxWidth,
      vbPresenterBarPosDark: cs('#vb-presenter-bar').position,
      vbPresenterBarBottomDark: cs('#vb-presenter-bar').bottom,
      vbPresenterCardBodyPadBottomDark: cs('#vb-presenter-card-body').paddingBottom,
      vbPresenterProgNumDark: cs('#vb-presenter-progress').fontVariantNumeric,
      ontoConflictCandNumDark: cs('#onto-conflict-cand').fontVariantNumeric,
      ontoSearchHitBgDark: cs('#onto-search-hit').backgroundColor,
      ontoBannerDisplayDark: cs('#onto-banner').display,
      vbSeqMsgCursorDark: cs('#vb-seq-msg-ref').cursor,
      sdChatHeadWrapDark: cs('#sd-chat-head').flexWrap,
      sdChatMembersBasisDark: cs('#sd-chat-members-row').flexBasis,
      sdChatMsgMenuMaxWDark: cs('#sd-chat-msg-menu').maxWidth,
      ontoTalkSinceShadowDark: cs('#onto-talk-btn').boxShadow,
      ontoForbidSinceShadowDark: cs('#onto-forbid-btn').boxShadow,
      ontoHistSinceShadowDark: cs('#onto-prov-hist-row').boxShadow,
      ontoTalkBorderDark: cs('#onto-talk-btn').borderTopColor,
      ontoForbidBorderDark: cs('#onto-forbid-btn').borderTopColor,
      ontoProvCopyBorderDark: cs('#onto-prov-copy').borderTopColor,
      ontoEditBorderDark: cs('#onto-edit-btn').borderTopColor,
      ontoHistBgDark: cs('#onto-prov-hist-row').backgroundColor,
      vbTocFilterRadiusDark: cs('#vb-toc-filter').borderTopLeftRadius,
      vbTocFilterBorderDark: cs('#vb-toc-filter').borderTopColor,
      vbTocFilterClearHiddenDark: cs('#vb-toc-filter-clear').display,
      vbFilterDimOpacityDark: cs('#vb-filter-dim-block').opacity,
    };
  })()`);

  for (const [label, bgStr] of [
    ['ontoLogBg', dark.ontoLogBg],
    ['ontoHintBg', dark.ontoHintBg],
    ['ontoZoomBg', dark.ontoZoomBg],
    ['ontoToolsBg', dark.ontoToolsBg],
    ['ontoPillBg', dark.ontoPillBg],
  ]) {
    const c = parseGeckoRgb(bgStr);
    assert.ok(c && c.r <= 72 && c.g <= 76 && c.b <= 72, `dark ${label} has zero white leak (${bgStr})`);
  }
  const ontoLogBg = parseGeckoRgb(dark.ontoLogBg);
  const ontoLogInk = parseGeckoRgb(dark.ontoLogColor);
  assert.ok(contrastRatio(ontoLogInk, ontoLogBg) >= 4.5, 'dark ontology window-log contrast >= 4.5');

  const copyBg = parseGeckoRgb(dark.codeCopyBg);
  const copyInk = parseGeckoRgb(dark.codeCopyColor);
  assert.ok(copyBg && copyInk && contrastRatio(copyInk, copyBg) >= 4.5, 'dark copied button contrast >= 4.5');

  for (const [label, bgStr, fgStr] of [
    ['avatar-0', dark.avatar0Bg, dark.avatar0Color],
    ['avatar-2', dark.avatar2Bg, dark.avatar2Color],
  ]) {
    const bg = parseGeckoRgb(bgStr);
    const fg = parseGeckoRgb(fgStr);
    assert.ok(bg && bg.r <= 115 && bg.g <= 125 && bg.b <= 115, `dark ${label} has zero white flash (${bgStr})`);
    assert.ok(fg && contrastRatio(fg, bg) >= 4.5, `dark ${label} contrast >= 4.5 (${fgStr} on ${bgStr})`);
  }

  // #23 bonus fixes: dark ontology error-state & 20% proxy zero white flash, SVG hint arrow rotation
  for (const [label, bgStr] of [['ontoErrCardBg', dark.ontoErrCardBg], ['ontoProxyBg', dark.ontoProxyBg]]) {
    const c = parseGeckoRgb(bgStr);
    assert.ok(c && c.r <= 72 && c.g <= 76 && c.b <= 72, `dark ${label} has zero white flash (${bgStr})`);
  }
  assert.notEqual(dark.hintArrowLeftTf, 'none', 'left hint SVG arrow rotates -90deg in xhtml namespace');
  assert.notEqual(dark.hintArrowDownTf, 'none', 'down hint SVG arrow rotates 180deg in xhtml namespace');

  // Wave 3: W7 Ontology Loop dark-mode bridging + File/CodeMirror + Jump-Back pill
  for (const [label, bgStr] of [
    ['w7ListBg', dark.w7ListBg],
    ['w7ChipBg', dark.w7ChipBg],
    ['cmGuttersBg', dark.cmGuttersBg],
    ['filePreBg', dark.filePreBg],
  ]) {
    const c = parseGeckoRgb(bgStr);
    assert.ok(c && c.r <= 72 && c.g <= 76 && c.b <= 72, `dark ${label} has zero white leak (${bgStr})`);
  }
  const w7ChipBg = parseGeckoRgb(dark.w7ChipBg);
  const w7ChipInk = parseGeckoRgb(dark.w7ChipColor);
  assert.ok(w7ChipBg && w7ChipInk && contrastRatio(w7ChipInk, w7ChipBg) >= 4.5, 'dark W7 used-chip contrast >= 4.5');
  const filePreBg = parseGeckoRgb(dark.filePreBg);
  const fileViewerInk = parseGeckoRgb(dark.fileViewerColor);
  assert.ok(filePreBg && fileViewerInk && contrastRatio(fileViewerInk, filePreBg) >= 4.5, 'dark File viewer contrast >= 4.5');
  assert.equal(dark.chatReturnRadius, '999px', 'Jump-Back pill uses virtual pill radius');

  // Wave 4: Joint Share button, W11 Unified Debug Drawer, Browser Account, Chat inline confirm dark AA
  for (const [label, fgStr, bgStr] of [
    ['dark joint-connect', dark.jointConnectColor, dark.jointConnectBg],
    ['dark W11 active tab', dark.udTabColor, dark.udTabBg],
    ['dark Browser account checked', dark.acctCheckedColor, dark.acctCheckedBg],
    ['dark Chat inline save', dark.chatSaveColor, dark.chatSaveBg],
    ['dark Chat inline delete', dark.chatDelColor, dark.chatDelBg],
  ]) {
    const fg = parseGeckoRgb(fgStr);
    const bg = parseGeckoRgb(bgStr);
    assert.ok(fg && bg && contrastRatio(fg, bg) >= 4.5, `${label} contrast >= 4.5 (${fgStr} on ${bgStr})`);
  }
  const udMetricBg = parseGeckoRgb(dark.udMetricBg);
  assert.ok(udMetricBg && udMetricBg.r <= 72 && udMetricBg.g <= 76 && udMetricBg.b <= 72, `dark W11 metric well has zero white leak (${dark.udMetricBg})`);

  // Wave 5 + Wave 7: Dark jump-bottom pill, invalid Agent input, and ::selection AA (zero light-flash on Ontology V2)
  for (const [label, fgStr, bgStr] of [
    ['dark jump-bottom pill', dark.jumpBottomColor, dark.jumpBottomBg],
    ['dark Agent invalid input', dark.agentInvalidColor, dark.agentInvalidBg],
    ['dark Chat ::selection', dark.chatSelColor, dark.chatSelBg],
    ['dark Ontology V2 ::selection', dark.ontoSelColor, dark.ontoSelBg],
  ]) {
    const fg = parseGeckoRgb(fgStr);
    const bg = parseGeckoRgb(bgStr);
    assert.ok(fg && bg && contrastRatio(fg, bg) >= 4.5, `${label} contrast >= 4.5 (${fgStr} on ${bgStr})`);
  }
  const darkOntoSel = parseGeckoRgb(dark.ontoSelBg);
  assert.ok(darkOntoSel && darkOntoSel.r <= 90 && darkOntoSel.g <= 95 && darkOntoSel.b <= 90, `dark Ontology V2 ::selection has zero light-flash (${dark.ontoSelBg})`);

  // Wave 6: High-Contrast (prefers-contrast: more) parity in Dark mode (zero specificity leaks)
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'more' },
  ]);
  const hcDark = await gecko.eval(`(() => {
    const cs = (sel) => getComputedStyle(document.querySelector(sel));
    return {
      segActiveBg: cs('#seg-active').backgroundColor,
      segActiveColor: cs('#seg-active').color,
      segActiveBorder: cs('#seg-active').borderTopStyle,
      udMetricBg: cs('#ud-metric').backgroundColor,
      approvalColor: cs('#approval-standalone').color,
      approvalBg: cs('#approval-standalone').backgroundColor,
      approvalSize: cs('#approval-standalone').fontSize,
      choiceColor: cs('#choice-option').color,
      choiceBg: cs('#choice-option').backgroundColor,
      chatSelBg: getComputedStyle(document.querySelector('#long-url-p'), '::selection').backgroundColor,
      chatSelColor: getComputedStyle(document.querySelector('#long-url-p'), '::selection').color,
      ontoSelBg: getComputedStyle(document.querySelector('#w7-chip'), '::selection').backgroundColor,
      ontoSelColor: getComputedStyle(document.querySelector('#w7-chip'), '::selection').color,
      placeInputNumeric: cs('#place-x').fontVariantNumeric,
      drawInvalidBorder: cs('#board-draw-name').borderBottomColor,
      authCodeFont: cs('#auth-code').fontFamily,
      authCodeNumeric: cs('#auth-code').fontVariantNumeric,
      authCodeBg: cs('#auth-code').backgroundColor,
      authCodeColor: cs('#auth-code').color,
      acctCardBg: cs('#acct-card').backgroundColor,
      mentionSelBg: cs('#mention-opt-sel').backgroundColor,
      mentionSelColor: cs('#mention-opt-sel').color,
      mentionHintColor: cs('#mention-opt-hint').color,
      memberChipBorder: cs('#member-chip').borderTopColor,
      sdPos: cs('#egd-side-dock').position,
      sdTabBg: cs('#sd-tab-active').backgroundColor,
      sdTabColor: cs('#sd-tab-active').color,
      sdCardRadius: cs('#sd-pinned-card').borderTopLeftRadius,
      sdCardClampedWidth: document.querySelector('#sd-pinned-card').getBoundingClientRect().width,
      sdStageWidth: document.querySelector('#egd-side-dock .egd-side-dock-stage').getBoundingClientRect().width,
      focusPillsOutsideFocus: (() => {
        document.documentElement.classList.remove('egd-card-focus-active');
        const res = {
          toggle: cs('#egd-focus-side-dock-toggle').display,
          switcher: cs('#egd-focus-switcher-btn').display,
          menu: cs('#egd-focus-switcher-menu').display,
        };
        document.documentElement.classList.add('egd-card-focus-active');
        return res;
      })(),
      sdHiddenCardDisplay: cs('#sd-hidden-card').display,
      sdHiddenCustomDisplay: cs('#sd-hidden-custom').display,
      sdVbriefCustomOverflowY: cs('#sd-vbrief-custom').overflowY,
      sdVbActionsRight: document.querySelector('#sd-vb-actions').getBoundingClientRect().right,
      sdVbCloseRight: document.querySelector('#sd-vb-close-btn').getBoundingClientRect().right,
      sdVbRootRight: document.querySelector('#sd-vbrief-custom').getBoundingClientRect().right,
      sdUnpinHiddenDisplay: cs('#sd-unpin-hidden').display,
      focusSdTogglePos: cs('#egd-focus-side-dock-toggle').position,
      focusSdToggleBottom: cs('#egd-focus-side-dock-toggle').bottom,
      focusSdToggleBg: cs('#egd-focus-side-dock-toggle').backgroundColor,
      focusSdToggleColor: cs('#egd-focus-side-dock-toggle').color,
      focusBarBottom: cs('#focus-bar').bottom,
      ontoResolveBg: cs('#onto-resolve').backgroundColor,
      ontoResolveColor: cs('#onto-resolve').color,
      ontoLogDrawerBg: cs('#onto-log-drawer').backgroundColor,
      ontoTopicBadgeNumeric: cs('#onto-topic-badge').fontVariantNumeric,
      vbPillBg: cs('#vb-pill-active').backgroundColor,
      vbPillColor: cs('#vb-pill-active').color,
      vbMetricNumeric: cs('#vb-metric-val').fontVariantNumeric,
      vbFlowFill: cs('#vb-flow-rect').fill,
      vbFlowStroke: cs('#vb-flow-rect').stroke,
      vbDiffAddBg: cs('#vb-diff-add').backgroundColor,
      vbDiffAddColor: cs('#vb-diff-add').color,
      vbBodyDisplay: cs('#vb-body').display,
      vbCheckProgNumeric: cs('#vb-check-progress').fontVariantNumeric,
      vbCheckBtnCursor: cs('#vb-check-btn').cursor,
      vbCheckBtnBg: cs('#vb-check-btn').backgroundColor,
      vbCheckBtnColor: cs('#vb-check-btn').color,
      vbTitleWordBreak: cs('#vb-title').wordBreak,
      vbBarValNumeric: cs('#vb-bar-val').fontVariantNumeric,
      vbBarFill: cs('#vb-bar-fill').fill,
      vbLaneStroke: cs('#vb-lane-rect').stroke,
      vbTlTimeNumeric: cs('#vb-tl-time').fontVariantNumeric,
      vbCopyMdBg: cs('#vb-copy-md').backgroundColor,
      vbCopyMdColor: cs('#vb-copy-md').color,
      sdQuickGridDisplay: cs('#sd-quick-grid').display,
      sdCountBadgeBg: cs('#sd-count-badge').backgroundColor,
      sdCountBadgeColor: cs('#sd-count-badge').color,
      sdCountBadgeNumeric: cs('#sd-count-badge').fontVariantNumeric,
      sdToggleWidth: document.querySelector('#egd-side-dock-toggle').getBoundingClientRect().width,
      ontoHumanDrawerBg: cs('#onto-human-log-drawer').backgroundColor,
      ontoHumanBarWrap: cs('#onto-human-bar').flexWrap,
      ontoProvTitleWhiteSpace: cs('#onto-prov-title').whiteSpace,
      ontoProvTitleWordBreak: cs('#onto-prov-title').wordBreak,
      ontoCompactMainDisplay: cs('#onto-human-main').display,
      ontoCompactProvMaxH: cs('#onto-human-prov').maxHeight,
      noticeRightOpen: (() => {
        document.documentElement.classList.add('egd-side-dock-open');
        const r = cs('#egd-board-notice').right;
        document.documentElement.classList.remove('egd-side-dock-open');
        return r;
      })(),
      focusSwPos: cs('#egd-focus-switcher-btn').position,
      focusSwRightOpen: (() => {
        document.documentElement.classList.add('egd-side-dock-open');
        const r = cs('#egd-focus-switcher-btn').right;
        document.documentElement.classList.remove('egd-side-dock-open');
        return r;
      })(),
      focusSwItemBg: cs('#focus-sw-current').backgroundColor,
      focusSwItemColor: cs('#focus-sw-current').color,
      vbFocusMaxW: cs('#vb-focus-body').maxWidth,
      ontoOwnerBg: cs('#onto-owner-badge').backgroundColor,
      ontoOwnerColor: cs('#onto-owner-badge').color,
      ontoBriefBg: cs('#onto-brief-btn').backgroundColor,
      ontoBriefColor: cs('#onto-brief-btn').color,
      vbOverscrollY: cs('#vbrief-root').overscrollBehaviorY,
      vbTabActiveBg: cs('#vb-tab-active').backgroundColor,
      vbTabActiveColor: cs('#vb-tab-active').color,
      vbTabHiddenDisplay: cs('#vb-tab-hidden').display,
      vbLayerPillCursor: cs('#vb-layer-pill').cursor,
      vbLayerPillBg: cs('#vb-layer-pill').backgroundColor,
      vbLayerPillColor: cs('#vb-layer-pill').color,
      vbAskChatBg: cs('#vb-ask-chat').backgroundColor,
      vbAskChatColor: cs('#vb-ask-chat').color,
      ontoSummaryNumeric: cs('#onto-human-summary').fontVariantNumeric,
      ontoLintOkBg: cs('#onto-lint-ok').backgroundColor,
      ontoLintOkColor: cs('#onto-lint-ok').color,
      sdFileCols: cs('#sd-file-view').gridTemplateColumns,
      sdMemoMaxH: cs('#sd-memo-text').maxHeight,
      sdTermBodyBg: cs('#sd-term-body').backgroundColor,
      ontoCopyBg: cs('#onto-copy-btn').backgroundColor,
      ontoCopyColor: cs('#onto-copy-btn').color,
      vbUpdatedBg: cs('#vb-updated-badge').backgroundColor,
      vbUpdatedColor: cs('#vb-updated-badge').color,
      vbEdgeBgFill: cs('#vb-edge-bg').fill,
      vbEdgeBgStroke: cs('#vb-edge-bg').stroke,
      ontoOverviewBriefWs: cs('#onto-overview-brief-btn').whiteSpace,
      vbSeqActorFill: cs('#vb-seq-actor-rect').fill,
      vbSeqMsgStroke: cs('#vb-seq-msg-bg').stroke,
      vbActionCursor: cs('#vb-action-btn').cursor,
      vbActionBg: cs('#vb-action-btn').backgroundColor,
      vbActionColor: cs('#vb-action-btn').color,
      focusSplitOutside: (() => {
        document.documentElement.classList.remove('egd-card-focus-active');
        const d = cs('#egd-focus-split-toggle').display;
        document.documentElement.classList.add('egd-card-focus-active');
        return d;
      })(),
      focusSplitBg: cs('#egd-focus-split-toggle').backgroundColor,
      focusSplitColor: cs('#egd-focus-split-toggle').color,
      sideDockLeftCheck: (() => {
        document.documentElement.classList.add('egd-side-dock-open', 'egd-side-dock-left');
        const res = {
          dockLeft: cs('#egd-side-dock').left,
          noticeRight: cs('#egd-board-notice').right,
          zoomLeft: cs('#egd-zoom-indicator').left,
          bottomDockLeft: cs('#egd-dock').left,
        };
        document.documentElement.classList.remove('egd-side-dock-open', 'egd-side-dock-left');
        return res;
      })(),
      splitSecVisibility: (() => {
        document.documentElement.classList.add('egd-card-fullscreen-active', 'egd-card-focus-split');
        const v = cs('#focus-split-sec').visibility;
        const mw = cs('#focus-split-sec').minWidth;
        document.documentElement.classList.remove('egd-card-fullscreen-active', 'egd-card-focus-split');
        return { v, mw };
      })(),
      focusSwMaxW: cs('#egd-focus-switcher-btn').maxWidth,
      ontoQaZIndex: cs('#egd-ontology-quick-add-modal').zIndex,
      ontoQaSubmitBg: cs('#onto-qa-submit').backgroundColor,
      ontoQaSubmitColor: cs('#onto-qa-submit').color,
      ontoRelCountNumeric: cs('#onto-rel-count').fontVariantNumeric,
      vbSplitKindBg: cs('#vb-action-split-kind').backgroundColor,
      vbSplitKindColor: cs('#vb-action-split-kind').color,
      splitSwapOutside: cs('#egd-focus-split-swap').display,
      splitSwapLeftDock: (() => {
        document.documentElement.classList.add('egd-card-focus-active', 'egd-card-focus-split', 'egd-side-dock-open', 'egd-side-dock-left');
        const res = {
          display: cs('#egd-focus-split-swap').display,
          right: cs('#egd-focus-split-swap').right,
          bg: cs('#egd-focus-split-swap').backgroundColor,
          color: cs('#egd-focus-split-swap').color,
          activePaneShadow: cs('#focus-split-sec').boxShadow,
        };
        document.documentElement.classList.remove('egd-card-focus-split', 'egd-side-dock-open', 'egd-side-dock-left');
        return res;
      })(),
      vbQuadBgFill: cs('#vb-quad-bg').fill,
      vbQuadDotStroke: cs('#vb-quad-dot').stroke,
      vbQuadCollapsedDisplay: cs('#vb-quad-content').display,
      vbTocActiveBg: cs('#vb-toc-active').backgroundColor,
      vbTocActiveColor: cs('#vb-toc-active').color,
      vbCalloutStepNumeric: cs('#vb-callout-step').fontVariantNumeric,
      vbCalloutNextBg: cs('#vb-callout-next').backgroundColor,
      vbCalloutNextColor: cs('#vb-callout-next').color,
      ontoEditBg: cs('#onto-edit-btn').backgroundColor,
      ontoEditColor: cs('#onto-edit-btn').color,
      ontoEmptyCtaBg: cs('#onto-empty-cta').backgroundColor,
      ontoEmptyCtaColor: cs('#onto-empty-cta').color,
      vbMetricSize: cs('#vb-metric-val').fontSize,
      vbMoreHiddenDisplay: cs('#vb-more-hidden').display,
      ontoMoreHiddenDisplay: cs('#onto-more-hidden').display,
      focusCapsulePos: cs('#egd-focus-capsule').position,
      focusCapsuleOpacityHC: cs('#egd-focus-capsule').opacity,
      focusCapsuleOutside: (() => {
        document.documentElement.classList.remove('egd-card-focus-active');
        const d = cs('#egd-focus-capsule').display;
        document.documentElement.classList.add('egd-card-focus-active');
        return d;
      })(),
      sdDotsDisplay: cs('#sd-pinned-dots').display,
      sdGripDisplay: cs('#sd-pinned-grip').display,
      ontoTopicsGap: cs('#onto-topics').columnGap,
      ontoTalkWrap: cs('#onto-talk-actions').flexWrap,
      ontoTalkPadTop: cs('#onto-talk-actions').paddingTop,
      focusGadgetDisplay: cs('#focus-browser-gadget').display,
      focusFileBodyPadBottom: cs('#focus-file-body').paddingBottom,
      focusFileActBorderHC: cs('#focus-file-act').borderTopColor,
      focusFileTbBorderHC: cs('#focus-file-tb-btn').borderTopColor,
      ontoSearchBorderHC: cs('#onto-human-search').borderTopColor,
      focusCodeEditorOutlineHC: (() => {
        document.querySelector('#focus-code-input').focus();
        return cs('#focus-code-editor').outlineWidth;
      })(),
      vbCanvasTourStatusNum: cs('#vb-canvas-tour-status').fontVariantNumeric,
      vbCanvasTourStartBg: cs('#vb-canvas-tour-start').backgroundColor,
      vbCanvasTourStartColor: cs('#vb-canvas-tour-start').color,
      mapv2FitBorderHC: cs('#mapv2-fit-btn').borderTopColor,
      udTabActiveBgHC: cs('#ud-tab-active').backgroundColor,
      udTabActiveColorHC: cs('#ud-tab-active').color,
      vbCodeCopyBgHC: cs('#vb-code-copy-btn').backgroundColor,
      vbCodeCopyColorHC: cs('#vb-code-copy-btn').color,
      vbCodeWrapBgHC: cs('#vb-code-wrap-btn').backgroundColor,
      vbCodeWrapColorHC: cs('#vb-code-wrap-btn').color,
      settingsAgentBorderHC: cs('#settings-agent-row').borderTopColor,
      settingsUsageBorderHC: cs('#settings-usage-card').borderTopColor,
      vbPresenterExitBgHC: cs('#vb-presenter-exit').backgroundColor,
      vbPresenterExitColorHC: cs('#vb-presenter-exit').color,
      ontoConflictCandBgHC: cs('#onto-conflict-cand').backgroundColor,
      ontoConflictCandColorHC: cs('#onto-conflict-cand').color,
      ontoSearchHitBgHC: cs('#onto-search-hit').backgroundColor,
      ontoSearchHitColorHC: cs('#onto-search-hit').color,
      focusSwActiveBgHC: cs('#focus-sw-active').backgroundColor,
      focusSwActiveColorHC: cs('#focus-sw-active').color,
      ontoBannerUndoBgHC: cs('#onto-banner-undo').backgroundColor,
      ontoBannerUndoColorHC: cs('#onto-banner-undo').color,
      sdChatMsgMenuBorderHC: cs('#sd-chat-msg-menu').borderTopColor,
      ontoTalkBorderHC: cs('#onto-talk-btn').borderTopColor,
      ontoForbidBorderHC: cs('#onto-forbid-btn').borderTopColor,
      ontoForbidBgHC: cs('#onto-forbid-btn').backgroundColor,
      ontoForbidColorHC: cs('#onto-forbid-btn').color,
      ontoProvCopyBorderHC: cs('#onto-prov-copy').borderTopColor,
      ontoHistBorderHC: cs('#onto-prov-hist-row').borderTopColor,
      vbTocFilterBorderHC: cs('#vb-toc-filter').borderTopColor,
      vbFilterDimOpacityHC: cs('#vb-filter-dim-block').opacity,
      canvasActiveOutlineHC: cs('#canvas-active-card').outlineColor,
    };
  })()`);
  assert.equal(hcDark.segActiveBorder, 'solid', 'HC active segment shows crisp solid border');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.segActiveColor), parseGeckoRgb(hcDark.segActiveBg)) >= 4.5, 'HC dark active segment contrast >= 4.5');
  assert.equal(hcDark.udMetricBg, 'rgb(54, 57, 52)', `HC dark W11 metric flattens to elevated surface (got ${hcDark.udMetricBg})`);
  assert.equal(hcDark.approvalSize, '12px', 'Approval card sets explicit 12px font size');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.approvalColor), parseGeckoRgb(hcDark.approvalBg)) >= 4.5, 'HC dark approval card contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.choiceColor), parseGeckoRgb(hcDark.choiceBg)) >= 4.5, 'HC dark choice card contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.chatSelColor), parseGeckoRgb(hcDark.chatSelBg)) >= 4.5, `HC dark chat ::selection contrast >= 4.5 (${hcDark.chatSelColor} on ${hcDark.chatSelBg})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoSelColor), parseGeckoRgb(hcDark.ontoSelBg)) >= 4.5, `HC dark Ontology V2 ::selection contrast >= 4.5 (${hcDark.ontoSelColor} on ${hcDark.ontoSelBg})`);
  assert.match(hcDark.placeInputNumeric, /tabular-nums/, 'Placement dialog input uses tabular-nums');
  assert.ok(hcDark.drawInvalidBorder && hcDark.drawInvalidBorder !== 'rgb(0, 0, 0)', 'Board draw invalid input uses danger border token');
  assert.match(hcDark.authCodeFont, /monospace/i, 'OAuth device code renders in monospace for 0/O and 1/I legibility');
  assert.match(hcDark.authCodeNumeric, /tabular-nums/, 'OAuth device code uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.authCodeColor), parseGeckoRgb(hcDark.authCodeBg)) >= 4.5, 'HC dark OAuth code contrast >= 4.5');
  assert.equal(hcDark.acctCardBg, 'rgb(54, 57, 52)', `HC dark Settings account card flattens to elevated surface (got ${hcDark.acctCardBg})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.mentionSelColor), parseGeckoRgb(hcDark.mentionSelBg)) >= 4.5, 'HC dark @ mention active option contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.mentionHintColor), parseGeckoRgb(hcDark.mentionSelBg)) >= 4.5, 'HC dark @ mention active hint contrast >= 4.5');
  assert.equal(hcDark.memberChipBorder, 'rgb(237, 236, 231)', `HC dark Board Room member chip shows solid outline (got ${hcDark.memberChipBorder})`);
  assert.equal(hcDark.sdPos, 'fixed', 'Side-Dock anchors fixed to viewport');
  assert.equal(hcDark.sdCardRadius, '0px', 'Pinned Side-Dock card strips corner radius');
  assert.ok(hcDark.sdCardClampedWidth <= hcDark.sdStageWidth + 1 && hcDark.sdCardClampedWidth <= 460, `Pinned card with inline 834px width clamps cleanly inside 460px Side-Dock without !important (card=${hcDark.sdCardClampedWidth}, stage=${hcDark.sdStageWidth})`);
  assert.equal(hcDark.focusPillsOutsideFocus.toggle, 'none', 'Focus Side-Dock toggle hides automatically outside Focus Mode');
  assert.equal(hcDark.focusPillsOutsideFocus.switcher, 'none', 'Focus Card Switcher hides automatically outside Focus Mode');
  assert.equal(hcDark.focusPillsOutsideFocus.menu, 'none', 'Focus Card Switcher menu hides automatically outside Focus Mode');
  assert.equal(hcDark.sdHiddenCardDisplay, 'none', 'Inactive Side-Dock pinned card hides cleanly even over author display:flex');
  assert.equal(hcDark.sdHiddenCustomDisplay, 'none', 'Inactive Side-Dock custom pane hides cleanly');
  assert.equal(hcDark.sdVbriefCustomOverflowY, 'auto', 'Visual Brief custom tab scrolls vertically inside Side-Dock');
  assert.ok(hcDark.sdVbActionsRight <= hcDark.sdVbRootRight + 1, `Side-Dock Visual Brief actions wrap cleanly within 420px (actionsRight=${hcDark.sdVbActionsRight}, rootRight=${hcDark.sdVbRootRight})`);
  assert.ok(hcDark.sdVbCloseRight <= hcDark.sdVbRootRight + 1, `Side-Dock Visual Brief last button stays inside 420px without clip (closeRight=${hcDark.sdVbCloseRight}, rootRight=${hcDark.sdVbRootRight})`);
  assert.equal(hcDark.sdUnpinHiddenDisplay, 'none', 'Side-Dock unpin button hides cleanly on custom tabs');
  assert.equal(hcDark.focusSdTogglePos, 'fixed', 'Focus Mode Side-Dock toggle anchors fixed bottom-right');
  assert.equal(hcDark.focusSdToggleBottom, '14px', 'Focus Mode Side-Dock toggle aligns with focus-exit bottom');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.focusSdToggleColor), parseGeckoRgb(hcDark.focusSdToggleBg)) >= 4.5, 'HC dark Focus Side-Dock active toggle contrast >= 4.5');
  assert.equal(hcDark.focusBarBottom, '14px', 'Focus bar anchors bottom-right without titlebar collision');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.sdTabColor), parseGeckoRgb(hcDark.sdTabBg)) >= 4.5, 'HC dark Side-Dock active tab contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoResolveColor), parseGeckoRgb(hcDark.ontoResolveBg)) >= 4.5, 'HC dark Ontology conflict-resolve CTA contrast >= 4.5');
  assert.equal(hcDark.ontoLogDrawerBg, 'rgb(54, 57, 52)', `Dark Ontology log drawer has zero white leak (got ${hcDark.ontoLogDrawerBg})`);
  assert.match(hcDark.ontoTopicBadgeNumeric, /tabular-nums/, 'Ontology conflict topic badge uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbPillColor), parseGeckoRgb(hcDark.vbPillBg)) >= 4.5, 'HC dark Visual Brief active tour pill contrast >= 4.5');
  assert.match(hcDark.vbMetricNumeric, /tabular-nums/, 'Visual Brief KPI value uses tabular-nums');
  assert.equal(hcDark.vbFlowFill, 'rgb(54, 57, 52)', `XHTML-safe SVG flow node rect matches in Gecko HC dark (got ${hcDark.vbFlowFill})`);
  assert.equal(hcDark.vbFlowStroke, 'rgb(237, 236, 231)', `XHTML-safe SVG flow node stroke uses primary ink in HC dark (got ${hcDark.vbFlowStroke})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbDiffAddColor), parseGeckoRgb(hcDark.vbDiffAddBg)) >= 4.5, 'Dark Visual Brief diff-add line contrast >= 4.5');
  assert.equal(hcDark.vbBodyDisplay, 'grid', 'Canvas Visual Brief compare layout activates 2-column CSS Grid');
  assert.match(hcDark.vbCheckProgNumeric, /tabular-nums/, 'Visual Brief checklist progress badge uses tabular-nums');
  assert.equal(hcDark.vbCheckBtnCursor, 'pointer', 'Interactive Visual Brief checklist checkbox uses pointer cursor');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCheckBtnColor), parseGeckoRgb(hcDark.vbCheckBtnBg)) >= 4.5, 'HC dark Visual Brief done checklist toggle contrast >= 4.5');
  assert.equal(hcDark.vbTitleWordBreak, 'keep-all', 'Visual Brief Korean titles prevent mid-word orphan breaks');
  assert.match(hcDark.vbBarValNumeric, /tabular-nums/, 'Visual Brief v2.5 bar-chart value uses tabular-nums');
  assert.equal(hcDark.vbBarFill, 'rgb(237, 236, 231)', `XHTML-safe SVG bar-chart fill uses primary ink in HC dark (got ${hcDark.vbBarFill})`);
  assert.equal(hcDark.vbLaneStroke, 'rgb(237, 236, 231)', `XHTML-safe SVG swimlane border uses outline in HC dark (got ${hcDark.vbLaneStroke})`);
  assert.match(hcDark.vbTlTimeNumeric, /tabular-nums/, 'Visual Brief v2.5 timeline timestamp uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCopyMdColor), parseGeckoRgb(hcDark.vbCopyMdBg)) >= 4.5, 'HC dark Copy-Markdown confirmation contrast >= 4.5');
  assert.equal(hcDark.sdQuickGridDisplay, 'grid', 'Side-Dock empty state renders 2-col quick-pin grid');
  assert.match(hcDark.sdCountBadgeNumeric, /tabular-nums/, 'Side-Dock toggle count badge uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.sdCountBadgeColor), parseGeckoRgb(hcDark.sdCountBadgeBg)) >= 4.5, 'HC dark Side-Dock count badge contrast >= 4.5');
  assert.ok(hcDark.sdToggleWidth > 34, `Side-Dock rail toggle expands cleanly for icon + count pill (got ${hcDark.sdToggleWidth}px)`);
  assert.equal(hcDark.ontoHumanDrawerBg, 'rgb(54, 57, 52)', `Human Map Recent Changes drawer matches dark elevated surface (got ${hcDark.ontoHumanDrawerBg})`);
  assert.equal(hcDark.ontoHumanBarWrap, 'wrap', 'Compact Ontology Human Map top bar wraps cleanly at 420px');
  assert.equal(hcDark.ontoProvTitleWhiteSpace, 'normal', 'Compact Ontology Provenance title wraps instead of clipping');
  assert.equal(hcDark.ontoProvTitleWordBreak, 'keep-all', 'Compact Ontology Provenance title preserves Korean word boundaries');
  assert.equal(hcDark.ontoCompactMainDisplay, 'none', 'Compact Ontology Provenance hides main pane cleanly');
  assert.equal(hcDark.ontoCompactProvMaxH, 'none', 'Compact Ontology Provenance expands full height');
  assert.ok(parseFloat(hcDark.noticeRightOpen) >= 336, `Open Side-Dock shifts #egd-board-notice clear of header (got ${hcDark.noticeRightOpen})`);
  assert.equal(hcDark.focusSwPos, 'fixed', 'Focus Card Switcher pill anchors fixed bottom-right');
  assert.ok(parseFloat(hcDark.focusSwRightOpen) >= 594, `Open Side-Dock shifts Focus Card Switcher pill clear of dock (got ${hcDark.focusSwRightOpen})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.focusSwItemColor), parseGeckoRgb(hcDark.focusSwItemBg)) >= 4.5, 'HC dark Focus Card Switcher active item contrast >= 4.5');
  assert.equal(hcDark.vbFocusMaxW, '960px', 'Focused Visual Brief centers readable 960px editorial column');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoOwnerColor), parseGeckoRgb(hcDark.ontoOwnerBg)) >= 4.5, 'HC dark Ontology owner badge contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoBriefColor), parseGeckoRgb(hcDark.ontoBriefBg)) >= 4.5, 'HC dark Ontology brief summary CTA contrast >= 4.5');
  assert.equal(hcDark.vbOverscrollY, 'contain', 'Visual Brief contains vertical overscroll so canvas never wheel-drifts');
  assert.equal(hcDark.vbTabHiddenDisplay, 'none', 'Inactive Visual Brief tab panel hides cleanly even over author display:flex');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbTabActiveColor), parseGeckoRgb(hcDark.vbTabActiveBg)) >= 4.5, 'HC dark Visual Brief active tab contrast >= 4.5');
  assert.equal(hcDark.vbLayerPillCursor, 'pointer', 'Clickable Visual Brief layers cardRef pill uses pointer cursor');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbLayerPillColor), parseGeckoRgb(hcDark.vbLayerPillBg)) >= 4.5, 'HC dark Visual Brief layer pill contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbAskChatColor), parseGeckoRgb(hcDark.vbAskChatBg)) >= 4.5, 'HC dark Visual Brief Ask-Chat button contrast >= 4.5');
  assert.match(hcDark.ontoSummaryNumeric, /tabular-nums/, 'Ontology overview summary pill uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoLintOkColor), parseGeckoRgb(hcDark.ontoLintOkBg)) >= 4.5, 'HC dark Ontology Lint ok confirmation contrast >= 4.5');
  assert.equal(hcDark.sdFileCols.trim().split(/\s+/).length, 1, `Pinned Side-Dock File card stacks tree over workspace in 1 column (got ${hcDark.sdFileCols})`);
  assert.equal(hcDark.sdMemoMaxH, 'none', 'Pinned Side-Dock Memo expands full height without 72px cap');
  const sdTermBg = parseGeckoRgb(hcDark.sdTermBodyBg);
  assert.ok(sdTermBg && sdTermBg.r <= 64 && sdTermBg.g <= 68 && sdTermBg.b <= 64, `Pinned Side-Dock Terminal body stays dark with zero white leak (${hcDark.sdTermBodyBg})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoCopyColor), parseGeckoRgb(hcDark.ontoCopyBg)) >= 4.5, 'HC dark Ontology copy-summary copied confirmation contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbUpdatedColor), parseGeckoRgb(hcDark.vbUpdatedBg)) >= 4.5, 'HC dark Visual Brief updated pill contrast >= 4.5');
  assert.equal(hcDark.vbEdgeBgFill, 'rgb(54, 57, 52)', `XHTML-safe SVG flow edge label bg uses elevated surface in HC dark (got ${hcDark.vbEdgeBgFill})`);
  assert.equal(hcDark.vbEdgeBgStroke, 'rgb(237, 236, 231)', `XHTML-safe SVG flow edge label bg uses outline stroke in HC dark (got ${hcDark.vbEdgeBgStroke})`);
  assert.equal(hcDark.ontoOverviewBriefWs, 'nowrap', 'Ontology overview brief button stays single-line in top bar');
  assert.equal(hcDark.vbSeqActorFill, 'rgb(54, 57, 52)', `XHTML-safe sequence actor rect matches HC dark surface (got ${hcDark.vbSeqActorFill})`);
  assert.equal(hcDark.vbSeqMsgStroke, 'rgb(237, 236, 231)', `XHTML-safe sequence msg pill matches HC dark outline (got ${hcDark.vbSeqMsgStroke})`);
  assert.equal(hcDark.vbActionCursor, 'pointer', 'Visual Brief v4 action button uses pointer cursor');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbActionColor), parseGeckoRgb(hcDark.vbActionBg)) >= 4.5, 'HC dark Visual Brief v4 action button contrast >= 4.5');
  assert.equal(hcDark.focusSplitOutside, 'none', 'Focus 2-Pane Split toggle hides automatically outside Focus Mode');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.focusSplitColor), parseGeckoRgb(hcDark.focusSplitBg)) >= 4.5, 'HC dark Focus Split active toggle contrast >= 4.5');
  assert.equal(hcDark.sideDockLeftCheck.dockLeft, '0px', 'Left Side-Dock anchors flush to left edge');
  assert.equal(hcDark.sideDockLeftCheck.noticeRight, '16px', 'Left Side-Dock keeps right-side #egd-board-notice unshifted');
  assert.ok(parseFloat(hcDark.sideDockLeftCheck.zoomLeft) >= 335, `Left Side-Dock shifts bottom-left #egd-zoom-indicator clear of dock (got ${hcDark.sideDockLeftCheck.zoomLeft})`);
  assert.ok(parseFloat(hcDark.sideDockLeftCheck.bottomDockLeft) > parseFloat(hcDark.sideDockLeftCheck.zoomLeft) + 120, `Left Side-Dock re-centers #egd-dock clear of #egd-zoom-indicator (dock=${hcDark.sideDockLeftCheck.bottomDockLeft}, zoom=${hcDark.sideDockLeftCheck.zoomLeft})`);
  assert.equal(hcDark.splitSecVisibility.v, 'visible', 'Focus 2-Pane Split secondary card overrides Focus Mode canvas-layer visibility:hidden');
  assert.equal(hcDark.splitSecVisibility.mw, '0px', 'Focus 2-Pane Split secondary Browser card clears 320px min-width for 1024x768 fit');
  assert.ok(parseFloat(hcDark.focusSwMaxW) <= 156, `Focus Switcher pill caps width <= 156px so long titles never overlap Split toggle (got ${hcDark.focusSwMaxW})`);
  assert.ok(Number(hcDark.ontoQaZIndex) >= 2147483500, `Ontology Quick-Add modal z-index sits above canvas chrome (got ${hcDark.ontoQaZIndex})`);
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoQaSubmitColor), parseGeckoRgb(hcDark.ontoQaSubmitBg)) >= 4.5, 'HC dark Ontology Quick-Add submit button contrast >= 4.5');
  assert.match(hcDark.ontoRelCountNumeric, /tabular-nums/, 'Ontology related-subject count uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbSplitKindColor), parseGeckoRgb(hcDark.vbSplitKindBg)) >= 4.5, 'HC dark Visual Brief focus-split kind badge contrast >= 4.5');
  assert.equal(hcDark.splitSwapOutside, 'none', 'Focus Split swap pill hides automatically when split is inactive');
  assert.equal(hcDark.splitSwapLeftDock.display, 'flex', 'Focus Split swap pill shows when split is active');
  assert.equal(hcDark.splitSwapLeftDock.right, '532px', 'Left Side-Dock keeps Focus Split swap pill unshifted on the right');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.splitSwapLeftDock.color), parseGeckoRgb(hcDark.splitSwapLeftDock.bg)) >= 4.5, 'HC dark Focus Split swap pill contrast >= 4.5');
  assert.ok(hcDark.splitSwapLeftDock.activePaneShadow && hcDark.splitSwapLeftDock.activePaneShadow !== 'none', `Active Focus Split pane renders inset top hairline (${hcDark.splitSwapLeftDock.activePaneShadow})`);
  assert.equal(hcDark.vbQuadBgFill, 'rgb(54, 57, 52)', `XHTML-safe quadrant SVG bg matches HC dark surface (got ${hcDark.vbQuadBgFill})`);
  assert.equal(hcDark.vbQuadDotStroke, 'rgb(237, 236, 231)', `XHTML-safe quadrant SVG dot matches HC dark ink stroke (got ${hcDark.vbQuadDotStroke})`);
  assert.equal(hcDark.vbQuadCollapsedDisplay, 'none', 'Collapsed Visual Brief block content hides cleanly even over display:flex');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbTocActiveColor), parseGeckoRgb(hcDark.vbTocActiveBg)) >= 4.5, 'HC dark Visual Brief TOC active chip contrast >= 4.5');
  assert.match(hcDark.vbCalloutStepNumeric, /tabular-nums/, 'On-site Canvas callout step counter uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCalloutNextColor), parseGeckoRgb(hcDark.vbCalloutNextBg)) >= 4.5, 'HC dark On-site Canvas callout Next button contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoEditColor), parseGeckoRgb(hcDark.ontoEditBg)) >= 4.5, 'HC dark Ontology direct edit button contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoEmptyCtaColor), parseGeckoRgb(hcDark.ontoEmptyCtaBg)) >= 4.5, 'HC dark Ontology empty-memory CTA contrast >= 4.5');
  assert.equal(hcDark.vbMetricSize, '26px', 'Studio Craft elevates Visual Brief KPI numeral to airy 26px');
  assert.equal(hcDark.vbMoreHiddenDisplay, 'none', 'Visual Brief overflow menu hides cleanly over display:flex');
  assert.equal(hcDark.ontoMoreHiddenDisplay, 'none', 'Ontology overflow menu hides cleanly over display:flex');
  assert.equal(hcDark.focusCapsulePos, 'fixed', 'Unified Focus Capsule anchors fixed bottom-right');
  assert.equal(hcDark.focusCapsuleOpacityHC, '1', 'Unified Focus Capsule restores full opacity 1 in High-Contrast');
  assert.equal(hcDark.focusCapsuleOutside, 'none', 'Unified Focus Capsule hides automatically outside Focus Mode');
  assert.equal(hcDark.sdDotsDisplay, 'none', 'Side-Dock hides redundant canvas traffic-light dots on pinned cards');
  assert.equal(hcDark.sdGripDisplay, 'none', 'Side-Dock hides redundant canvas drag grip on pinned cards');
  assert.equal(hcDark.ontoTopicsGap, '10px', 'Ontology topic tabs keep generous 10px spacing so labels never collide');
  assert.equal(hcDark.ontoTalkWrap, 'wrap', 'Ontology Provenance talk actions wrap cleanly in narrow Side-Dock');
  assert.equal(hcDark.ontoTalkPadTop, '8px', 'Ontology Provenance talk actions keep 8px top breathing room');
  assert.equal(hcDark.focusGadgetDisplay, 'none', 'Focus browser panes hide 0% 0MB resource gadget clutter');
  assert.equal(hcDark.focusFileBodyPadBottom, '58px', 'Focus non-browser card body reserves 58px bottom clearance above Focus Capsule');
  assert.equal(dark.focusFileActBorderDark, 'rgba(0, 0, 0, 0)', 'File secondary action pills are borderless tonal pills in Studio Craft');
  assert.notEqual(hcDark.focusFileActBorderHC, 'rgba(0, 0, 0, 0)', 'File secondary action pills restore crisp solid outline in High-Contrast');
  assert.notEqual(dark.canvasActiveOutlineDark, hcDark.canvasActiveOutlineHC, 'Active canvas card softens outline in normal mode while keeping full contrast outline in HC');
  assert.equal(dark.focusFileTbBorderDark, 'rgba(0, 0, 0, 0)', 'File toolbar buttons are borderless tonal pills in Studio Craft');
  assert.notEqual(hcDark.focusFileTbBorderHC, 'rgba(0, 0, 0, 0)', 'File toolbar buttons restore crisp solid outline in High-Contrast');
  assert.equal(dark.ontoSearchBorderDark, 'rgba(0, 0, 0, 0)', 'Ontology .egd-ontology-human-search input is borderless tonal pill in Studio Craft');
  assert.equal(dark.ontoSearchRadiusDark, '999px', 'Ontology .egd-ontology-human-search input uses pill radius');
  assert.notEqual(hcDark.ontoSearchBorderHC, 'rgba(0, 0, 0, 0)', 'Ontology .egd-ontology-human-search restores crisp solid outline in High-Contrast');
  assert.equal(dark.focusCodeEditorOutlineDark, '1px', 'Focused CodeMirror host uses sleek 1px hairline in Studio Craft');
  assert.equal(hcDark.focusCodeEditorOutlineHC, '2px', 'Focused CodeMirror host restores full 2px focus outline in High-Contrast');
  assert.match(hcDark.vbCanvasTourStatusNum, /tabular-nums/, 'Visual Brief Guided Canvas Tour status uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCanvasTourStartColor), parseGeckoRgb(hcDark.vbCanvasTourStartBg)) >= 4.5, 'HC dark Visual Brief Guided Canvas Tour button contrast >= 4.5');
  assert.equal(dark.vbActiveBlockShadowDark, 'none', 'Active Visual Brief rounded block drops inset crescent-hook left shadow');
  assert.equal(dark.vbActiveBlockBorderLeftDark, '1px', 'Active Visual Brief rounded block uses uniform 1px hairline border');
  assert.equal(dark.udTablistRadiusDark, '999px', 'Unified Debug Drawer tablist renders as sleek pill capsule');
  assert.equal(dark.udMetricValSizeDark, '20px', 'Unified Debug Drawer KPI numeral elevates to crisp 20px');
  assert.equal(dark.mapv2FitBorderDark, 'rgba(0, 0, 0, 0)', 'Diagnostic Map V2 toolbar pill is borderless tonal pill in Studio Craft');
  assert.notEqual(hcDark.mapv2FitBorderHC, 'rgba(0, 0, 0, 0)', 'Diagnostic Map V2 toolbar pill restores crisp solid outline in High-Contrast');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.udTabActiveColorHC), parseGeckoRgb(hcDark.udTabActiveBgHC)) >= 4.5, 'HC dark Unified Debug Drawer active tab contrast >= 4.5');
  assert.equal(dark.vbCompareTopBorderDark, '1px', 'Visual Brief compare column uses uniform 1px top border without corner hook');
  assert.equal(dark.ontoBarWrapDark, 'wrap', 'Ontology human top bar wraps cleanly so + 기억 추가 never clips on canvas');
  assert.equal(dark.ontoSearchMinWDark, '108px', 'Ontology search input shrinks cleanly down to 108px');
  assert.notEqual(dark.vbHistDotBgDark, 'rgba(0, 0, 0, 0)', 'Active Brief history item shows primary indicator dot');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCodeCopyColorHC), parseGeckoRgb(hcDark.vbCodeCopyBgHC)) >= 4.5, 'HC dark Visual Brief code-copy button contrast >= 4.5');
  assert.ok(dark.sdVbMoreBounds.menuLeft >= dark.sdVbMoreBounds.dockLeft - 0.5 && dark.sdVbMoreBounds.menuRight <= dark.sdVbMoreBounds.dockRight + 0.5 && dark.sdVbMoreBounds.menuWidth >= 200,
    `Side-Dock Brief overflow menu fits inside 420px dock with 0px left/right clip (menu=${dark.sdVbMoreBounds.menuLeft}..${dark.sdVbMoreBounds.menuRight}, dock=${dark.sdVbMoreBounds.dockLeft}..${dark.sdVbMoreBounds.dockRight})`);
  assert.equal(dark.vbCodeWrapWsDark, 'pre-wrap', 'Visual Brief code block data-wrap=true wraps long lines cleanly');
  assert.match(dark.vbCheckFooterNumDark, /tabular-nums/, 'Visual Brief 2-way checklist feedback footer uses tabular-nums');
  assert.equal(dark.settingsAgentBorderDark, 'rgba(0, 0, 0, 0)', 'Settings Tab 2 agent cards use borderless tonal surfaces in Studio Craft');
  assert.equal(dark.settingsMcpBorderDark, 'rgba(0, 0, 0, 0)', 'Settings Tab 1 connected-tools rows use borderless tonal surfaces in Studio Craft');
  assert.notEqual(hcDark.settingsAgentBorderHC, 'rgba(0, 0, 0, 0)', 'Settings Tab 2 agent cards restore crisp solid outline in High-Contrast');
  assert.equal(dark.focusSplitMenuBottomDark, '58px', 'Focus Split picker popover clears #egd-focus-capsule at 58px bottom');
  assert.equal(dark.ontoTopicShrinkDark, '0', 'Ontology 15+ topic chips never squash below content width');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbCodeWrapColorHC), parseGeckoRgb(hcDark.vbCodeWrapBgHC)) >= 4.5, 'HC dark Visual Brief active code-wrap toggle contrast >= 4.5');
  assert.equal(dark.settingsUsageBorderDark, 'rgba(0, 0, 0, 0)', 'Settings Tab 1 quota usage card is borderless tonal well in Studio Craft');
  assert.notEqual(hcDark.settingsUsageBorderHC, 'rgba(0, 0, 0, 0)', 'Settings Tab 1 quota usage card restores solid outline in High-Contrast');
  assert.equal(dark.vbPresenterTitleSizeDark, '28px', 'Presenter Mode elevates Visual Brief title to Keynote 28px');
  assert.equal(dark.vbPresenterBodyMaxWDark, '920px', 'Presenter Mode centers 920px editorial reading stage');
  assert.equal(dark.vbPresenterBarPosDark, 'sticky', 'Presenter Mode floating step bar uses sticky positioning so it stays visible inside Focus scrollport');
  assert.equal(dark.vbPresenterBarBottomDark, '12px', 'Presenter Mode sticky bar sits at 12px bottom baseline clear of checklist items');
  assert.equal(dark.vbPresenterCardBodyPadBottomDark, '14px', 'Presenter Mode Focus card body lowers bottom padding to 14px so sticky bar aligns with Focus Capsule');
  assert.match(dark.vbPresenterProgNumDark, /tabular-nums/, 'Presenter Mode step progress uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.vbPresenterExitColorHC), parseGeckoRgb(hcDark.vbPresenterExitBgHC)) >= 4.5, 'HC dark Presenter Mode exit pill contrast >= 4.5');
  assert.match(dark.ontoConflictCandNumDark, /tabular-nums/, 'Ontology conflict candidate badge uses tabular-nums');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoConflictCandColorHC), parseGeckoRgb(hcDark.ontoConflictCandBgHC)) >= 4.5, 'HC dark Ontology conflict candidate badge contrast >= 4.5');
  assert.notEqual(dark.ontoSearchHitBgDark, 'rgba(0, 0, 0, 0)', 'Ontology XSS-safe search highlight <mark> paints subtle primary tint');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoSearchHitColorHC), parseGeckoRgb(hcDark.ontoSearchHitBgHC)) >= 4.5, 'HC dark Ontology search highlight <mark> contrast >= 4.5');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.focusSwActiveColorHC), parseGeckoRgb(hcDark.focusSwActiveBgHC)) >= 4.5, 'HC dark Focus popover keyboard-active row contrast >= 4.5');
  assert.equal(dark.ontoBannerDisplayDark, 'flex', 'Ontology inline banner aligns message and undo CTA in a clean flex row');
  assert.equal(dark.vbSeqMsgCursorDark, 'pointer', 'Card-linked SVG sequence message uses pointer cursor');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoBannerUndoColorHC), parseGeckoRgb(hcDark.ontoBannerUndoBgHC)) >= 4.5, 'HC dark Ontology instant banner undo pill contrast >= 4.5');
  assert.equal(dark.sdChatHeadWrapDark, 'nowrap', 'Side-Dock Chat sub-header keeps title and empty-member invite on one single row');
  assert.equal(dark.sdChatMembersBasisDark, 'auto', 'Side-Dock Chat empty-member invite row sits inline without forcing 100% row wrap');
  assert.ok(parseFloat(dark.sdChatMsgMenuMaxWDark) <= 268, `Side-Dock Chat turn popover constrains max-width <= 268px (got ${dark.sdChatMsgMenuMaxWDark})`);
  assert.notEqual(hcDark.sdChatMsgMenuBorderHC, 'rgba(0, 0, 0, 0)', 'Side-Dock Chat turn popover restores solid outline in High-Contrast');
  assert.equal(dark.ontoTalkSinceShadowDark, 'none', 'Ontology Provenance talk button suppresses unintended data-ontology-since dark ring');
  assert.equal(dark.ontoForbidSinceShadowDark, 'none', 'Ontology Provenance forbid button suppresses unintended data-ontology-since dark ring');
  assert.equal(dark.ontoHistSinceShadowDark, 'none', 'Ontology Provenance history row suppresses unintended data-ontology-since dark ring');
  assert.equal(dark.ontoTalkBorderDark, 'rgba(0, 0, 0, 0)', 'Ontology Provenance talk button renders as borderless tonal pill in Studio Craft');
  assert.equal(dark.ontoForbidBorderDark, 'rgba(0, 0, 0, 0)', 'Ontology Provenance forbid button renders as borderless tonal pill in Studio Craft');
  assert.equal(dark.ontoProvCopyBorderDark, 'rgba(0, 0, 0, 0)', 'Ontology Provenance single-fact copy button renders as borderless tonal pill');
  assert.equal(dark.ontoEditBorderDark, 'rgba(0, 0, 0, 0)', 'Ontology Provenance direct-edit button harmonizes into borderless tonal pill');
  assert.notEqual(dark.ontoHistBgDark, 'rgba(0, 0, 0, 0)', 'Ontology Provenance history row renders as calm tonal well');
  assert.notEqual(hcDark.ontoTalkBorderHC, 'rgba(0, 0, 0, 0)', 'Ontology Provenance talk button restores solid outline in High-Contrast');
  assert.notEqual(hcDark.ontoForbidBorderHC, 'rgba(0, 0, 0, 0)', 'Ontology Provenance forbid button restores solid outline in High-Contrast');
  assert.ok(contrastRatio(parseGeckoRgb(hcDark.ontoForbidColorHC), parseGeckoRgb(hcDark.ontoForbidBgHC)) >= 4.5, 'HC dark Ontology Provenance forbid button contrast >= 4.5');
  assert.notEqual(hcDark.ontoProvCopyBorderHC, 'rgba(0, 0, 0, 0)', 'Ontology Provenance copy button restores solid outline in High-Contrast');
  assert.notEqual(hcDark.ontoHistBorderHC, 'rgba(0, 0, 0, 0)', 'Ontology Provenance history row restores solid outline in High-Contrast');
  assert.equal(dark.vbTocFilterRadiusDark, '999px', 'Brief TOC quick-filter input renders as pill capsule');
  assert.equal(dark.vbTocFilterBorderDark, 'rgba(0, 0, 0, 0)', 'Brief TOC quick-filter input is borderless tonal pill in Studio Craft');
  assert.equal(dark.vbTocFilterClearHiddenDark, 'none', 'Brief TOC quick-filter clear button hides cleanly when empty');
  assert.ok(parseFloat(dark.vbFilterDimOpacityDark) < 0.5, `Non-matching Brief block dims cleanly during quick-filter (got ${dark.vbFilterDimOpacityDark})`);
  assert.notEqual(hcDark.vbTocFilterBorderHC, 'rgba(0, 0, 0, 0)', 'Brief TOC quick-filter input restores solid outline in High-Contrast');
  assert.equal(hcDark.vbFilterDimOpacityHC, '1', 'High-Contrast mode keeps non-matching Brief blocks at full opacity 1');
});

test('5. Wave 2-C Anti-AI-Slop contracts: Chat, Topbar/Settings, Minimap, Left Rail, and Inspector Brief', () => {
  const js = readFileSync(path.join(appDir, 'overlay/JS/eg-desk-surface.uc.js'), 'utf8').replace(/\r\n/g, '\n');
  const w2 = extractBlock('WAVE2CRAFT').text;
  const w2Bare = stripComments(w2);

  // 1. Active Chat overhaul CSS & JS
  assert.match(w2Bare, /\.egd-codex-bubble-assistant\s*\{[^}]*background:\s*transparent;/);
  assert.match(w2Bare, /\.egd-codex-compose-actions\s*>\s*\.egd-codex-compose-hint\s*\{\s*display:\s*none;\s*\}/);
  assert.match(w2Bare, /\.egd-chat-send-scope\[data-changed="0"\]:not\(\[open\]\)\s*\{\s*display:\s*none;\s*\}/);
  assert.match(w2Bare, /(?:\.egd-codex-run-status|\[class~="egd-codex-run-status"\])\s*\{[^}]*min-height:\s*28px;/);

  // 2. Topbar declutter + Settings Tab 4 Advanced Diagnostics wiring
  assert.match(js, /AccountSettingsView\?\.buildAdvancedDiagnosticsSection/);
  assert.match(js, /node\?\.dataset\?\.testid !== 'desk-debug-drawer-open'/);
  for (const hiddenSel of ['#egd-unified-debug-drawer-open', '#egd-recovery-open', '.egd-rail-restore-btn', '.egd-rail-close-agenda-btn', '.egd-rail-notice-btn']) {
    assert.ok(w2Bare.includes(hiddenSel), `WAVE2CRAFT hides redundant topbar control ${hiddenSel}`);
  }

  // 3. Minimap spatial-only declutter + 1-click fit-all button
  assert.match(js, /testid:\s*'minimap-fit-all'/);
  assert.match(w2Bare, /#egd-desk-minimap :is\([^)]*\.egd-minimap-search[^)]*\.egd-minimap-list[^)]*\)\s*\{\s*display:\s*none;\s*\}/);

  // 4. Left rail (#egd-preset-bag) jitter-free stabilization
  assert.match(w2Bare, /#egd-preset-bag[\s\S]*?opacity:\s*1;\s*scale:\s*1;/);

  // 5. Native Side-Dock Visual Brief inspector flattening + visible scrollbar + scroll cues
  assert.match(w2Bare, /\.egd-vbrief\[data-brief-surface="inspector"\] \.egd-vbrief-block\s*\{[^}]*border:\s*0;[^}]*border-top:\s*1px solid var\(--egdv-edge-soft\);[^}]*background:\s*transparent;/);
  assert.match(w2Bare, /\.egd-vbrief\[data-brief-surface="inspector"\] \.egd-vbrief-tour\[data-compact="true"\]\s*\{[^}]*min-height:\s*32px;/);
  assert.match(w2Bare, /\.egd-vbrief,\s*\n:root\.egd-design-virtual #egd-side-dock \.egd-side-dock-stage\s*\{\s*scrollbar-width:\s*auto;/);
  assert.match(w2Bare, /\.egd-vbrief\[data-scroll-top="true"\]/);
  assert.match(w2Bare, /\.egd-vbrief\[data-scroll-bottom="true"\]/);
});

test('6. Wave 3 & Wave 4 Surface Craft: Drag-Snap, 96x96 Minimize, Zoom-Out Controls, Stack Side Space, Entity Frames, Agent Follow, and Prezi Connectors in Headless Gecko (Light, Dark, High-Contrast)', async (t) => {
  const w34 = extractBlock('WAVE34CRAFT').text;
  const w34Bare = stripComments(w34);

  // Zero #NNN inside CSS comments too
  const commentsOnly = (w34.match(/\/\*[\s\S]*?\*\//g) || []).join('\n');
  assert.doesNotMatch(commentsOnly, /#[0-9]{2,}\b/, 'WAVE34CRAFT comments contain zero #NNN references');
  assert.match(w34Bare, /@media\s*\(prefers-reduced-motion:\s*no-preference\)/, 'gates motion under prefers-reduced-motion: no-preference');
  assert.match(w34Bare, /var\(--egd-zoom-control-scale,\s*1\)/, 'uses --egd-zoom-control-scale inverse scaling');

  // Token-level WCAG AA contrast checks in Light & Dark
  for (const scheme of ['light', 'dark']) {
    const props = resolveVirtualProps(scheme);
    const col = (expr) => {
      const c = resolveColor(expr, props);
      assert.ok(c, `${scheme} resolves ${expr}`);
      return c;
    };
    const elevated = col('var(--egd-surface-elevated)');
    const well = compositeOver(col('var(--egdv-well)'), elevated);
    const onSurface = col('var(--egd-on-surface)');
    const onVariant = col('var(--egd-on-surface-variant)');
    const primaryContainer = compositeOver(col('var(--egd-primary-container)'), elevated);
    const dangerBg = compositeOver(col('var(--egd-danger-bg)'), elevated);
    const dangerInk = col('var(--egd-danger-ink)');
    const ontoElevated = col('var(--egdv-onto-surface-elevated)');
    const ontoVar = col('var(--egdv-onto-on-surface-variant)');

    assert.ok(contrastRatio(onSurface, elevated) >= 4.5, `${scheme} pill/tile ink on elevated >= 4.5`);
    assert.ok(contrastRatio(onSurface, well) >= 4.5, `${scheme} zoom-out/stop button ink on well >= 4.5`);
    assert.ok(contrastRatio(onVariant, well) >= 4.5, `${scheme} stack head / card badge muted ink on well >= 4.5`);
    assert.ok(contrastRatio(onSurface, primaryContainer) >= 4.5, `${scheme} entity fact badge / follow bubble ink on primary container >= 4.5`);
    assert.ok(contrastRatio(dangerInk, dangerBg) >= 4.5, `${scheme} zoom-out close danger button ink on danger-bg >= 4.5`);
    assert.ok(contrastRatio(ontoVar, ontoElevated) >= 4.5, `${scheme} Human Map promote button ink on ontology elevated >= 4.5`);
  }

  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'v9-w34-craft-' });
  } catch (error) {
    const reason = geckoSkipReason(error);
    if (reason) return t.skip(reason);
    throw error;
  }
  t.after(() => gecko.close());

  await gecko.exec(`
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)};
    document.head.append(style);
    const root = document.documentElement;
    root.classList.add('egd-design-virtual', 'egd-side-dock-open', 'egd-side-dock-stack');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');
    root.setAttribute('data-egd-zoom-controls', 'active');
    root.style.setProperty('--egd-zoom-control-scale', '2');
    root.style.setProperty('--egd-camera-zoom', '0.5');

    document.body.innerHTML = \`
      <div id="egd-drag-snap-preview" class="egd-drag-snap-preview egd-drag-snap-preview-visible" data-zone="focus" data-reduced-motion="true">
        <div id="snap-rect" class="egd-drag-snap-preview-rect" style="left: 10px; top: 10px; width: 640px; height: 480px;">
          <span id="snap-pill" class="egd-drag-snap-preview-pill">놓으면 전체 집중 보기</span>
        </div>
      </div>
      <div id="egd-drag-snap-hidden" hidden></div>

      <div id="egd-canvas-layer" style="position: relative; width: 1200px; height: 800px;">
        <div id="egd-entity-frames-layer">
          <div id="ef-expanded" class="egd-entity-frame" data-testid="entity-frame" data-collapsed="false" data-drop-active="false" style="left: 40px; top: 40px; width: 520px; height: 340px;">
            <div id="ef-exp-head" class="egd-entity-frame-header" data-testid="entity-frame-header">
              <span id="ef-exp-title" class="egd-entity-frame-title">서버</span>
              <div class="egd-entity-frame-meta">
                <span id="ef-exp-cards" class="egd-entity-frame-card-badge">2개 카드</span>
                <button id="ef-exp-facts" type="button" class="egd-entity-frame-fact-badge">사실 4건</button>
                <button id="ef-exp-collapse" type="button" class="egd-entity-frame-collapse-btn" aria-expanded="true">접기</button>
              </div>
            </div>
            <div class="egd-entity-frame-summary" hidden></div>
            <div class="egd-entity-frame-empty" hidden>카드를 끌어다 놓아 묶기</div>
          </div>
          <div id="ef-drop" class="egd-entity-frame egd-entity-frame-drop-target" data-testid="entity-frame" data-collapsed="false" data-drop-active="true" data-drop-target="true" style="left: 600px; top: 40px; width: 320px; height: 180px;"></div>
          <div id="ef-collapsed" class="egd-entity-frame egd-entity-frame-collapsed" data-testid="entity-frame" data-collapsed="true" style="left: 40px; top: 420px;">
            <div id="ef-col-head" class="egd-entity-frame-header">
              <span id="ef-col-title" class="egd-entity-frame-title">결제</span>
              <div class="egd-entity-frame-meta">
                <span class="egd-entity-frame-card-badge">3개 카드</span>
                <button type="button" class="egd-entity-frame-collapse-btn" aria-expanded="false">펼치기</button>
              </div>
            </div>
            <div id="ef-col-summary" class="egd-entity-frame-summary">Stripe 웹훅 지연 이슈</div>
          </div>
        </div>

        <div id="egd-prezi-connectors-layer">
          <svg class="egd-prezi-connector-svg" viewBox="0 0 1200 800">
            <path id="prezi-path" class="egd-prezi-connector-path" d="M 40 40 C 120 40, 120 140, 200 140"></path>
            <path id="prezi-path-active" class="egd-prezi-connector-path" data-active="true" d="M 40 80 C 120 80, 120 180, 200 180"></path>
          </svg>
        </div>

        <div id="min-card" class="egd-canvas-card egd-browser-card egd-card-collapsed" style="position: absolute; left: 20px; top: 20px; width: 920px; height: 640px;">
          <div id="min-legacy-head" class="egd-card-header"><span class="egd-card-title">GitHub</span></div>
          <div id="min-tile" class="egd-minimized-tile" data-testid="card-minimized-tile" data-kind="browser">
            <div id="min-actions" class="egd-minimized-tile-actions">
              <button type="button" class="egd-minimized-tile-btn egd-minimized-tile-expand">+</button>
              <button type="button" class="egd-minimized-tile-btn egd-minimized-tile-close">×</button>
            </div>
            <div id="min-icon" class="egd-minimized-tile-icon"><span class="egd-minimized-tile-glyph">웹</span></div>
            <div id="min-title" class="egd-minimized-tile-title">GitHub Pull Request Review</div>
          </div>
        </div>

        <div id="zoom-card" class="egd-canvas-card egd-browser-card egd-entity-active" data-agent-follow-target="true" style="position: absolute; left: 160px; top: 120px; width: 420px; height: 320px;">
          <div id="zoom-controls" class="egd-zoom-out-controls" data-testid="card-zoom-out-controls">
            <button id="zoom-focus-btn" type="button" class="egd-zoom-out-control-btn" data-testid="zoom-out-action-focus" data-action="focus" data-tone="default">집중 보기</button>
            <button id="zoom-dock-btn" type="button" class="egd-zoom-out-control-btn" data-testid="zoom-out-action-side-dock" data-action="side-dock" data-tone="default">사이드 고정</button>
            <button id="zoom-close-btn" type="button" class="egd-zoom-out-control-btn" data-testid="zoom-out-action-close" data-action="close" data-tone="danger">닫기</button>
          </div>
        </div>

        <div class="egd-canvas-card egd-ontology-card" style="position: absolute; left: 620px; top: 200px; width: 460px; height: 280px;">
          <div class="egd-ontology-human">
            <button id="onto-promote" type="button" class="egd-ontology-human-promote-frame egd-ontology-human-ghost-btn" data-testid="ontology-promote-frame">관련 카드 묶기</button>
          </div>
        </div>

        <div id="canvas-chat-card" class="egd-canvas-card egd-chat-card egd-entity-active" style="position: absolute; left: 620px; top: 520px; width: 520px; height: 260px;">
          <div id="canvas-chat-head" class="egd-codex-thread-active-head">
            <button type="button" class="egd-codex-conversation-back">&lt;</button>
            <div id="canvas-chat-title" class="egd-codex-thread-active-title">라운드2 채팅 카드</div>
            <button type="button" class="egd-codex-engine-chip">Codex</button>
            <button type="button" class="egd-codex-conversation-menu-trigger">...</button>
            <div id="canvas-chat-members-row" class="egd-codex-thread-members-row">
              <div id="canvas-chat-members-empty" class="egd-codex-thread-members"></div>
              <button id="canvas-chat-invite" type="button" class="egd-codex-chip egd-codex-thread-members-action egd-codex-thread-invite-trigger">초대</button>
            </div>
          </div>
          <div class="egd-codex-chat-shell">
            <button id="work-bubble" type="button" class="egd-codex-working-bubble" data-agent-following="true">따라보는 중</button>
            <button id="work-activity" type="button" class="egd-codex-working-activity-btn" data-testid="chat-agent-working-activity">활동 보기</button>
            <div class="egd-codex-footer">
              <section class="egd-context-suggest" data-collapsed="true">
                <div class="egd-context-suggest-head">
                  <button id="chat-suggest-toggle" type="button" class="egd-context-suggest-toggle">이것도 붙일까요?</button>
                </div>
              </section>
              <div id="chat-input-row" class="egd-codex-input-row" data-egd-composer-revealed="true" data-egd-composer-toggle-hidden="true">
                <div id="chat-input-tray" class="egd-chat-input-tray">
                  <button type="button" data-testid="chat-attach-open">+ 첨부</button>
                  <div id="chat-project-quiet" class="egd-chat-input-chip egd-chat-project-target" data-testid="chat-project-target" data-source="none">
                    <button type="button" class="egd-chat-project-open">실행 프로젝트</button>
                  </div>
                  <div id="chat-att-1" class="egd-chat-input-chip" data-testid="chat-attachment">
                    <button id="chat-att-1-label" type="button" class="egd-chat-chip-inspect">The Internet</button>
                    <button id="chat-att-1-rm" type="button" class="egd-chat-chip-remove">×</button>
                  </div>
                  <div id="chat-att-2" class="egd-chat-input-chip" data-testid="chat-attachment">
                    <button id="chat-att-2-label" type="button" class="egd-chat-chip-inspect">app.js</button>
                    <button type="button" class="egd-chat-chip-remove">×</button>
                  </div>
                </div>
                <textarea class="egd-codex-input"></textarea>
                <div class="egd-codex-compose-actions"><button type="button" class="egd-codex-send">S</button></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div id="egd-desk-rail">
        <div class="egd-rail-section egd-rail-right">
          <button id="rail-save-live" type="button" class="egd-rail-icon egd-rail-save-btn" data-testid="board-save">S</button>
          <button id="rail-save-hidden" type="button" class="egd-rail-icon egd-rail-save-btn" data-testid="board-save" hidden>S</button>
        </div>
      </div>

      <aside id="egd-side-dock" data-layout="stack" style="position: fixed; top: 52px; right: 0; bottom: 0; width: 420px; display: flex; flex-direction: column;">
        <div class="egd-side-dock-head">
          <div id="sd-tabs" class="egd-side-dock-tabs" role="tablist">
            <button type="button" class="egd-side-dock-tab" aria-selected="true">브리프</button>
          </div>
          <span id="sd-stack-summary" class="egd-side-dock-stack-summary" data-testid="side-dock-stack-summary" data-count="2" data-visible-count="2">사이드 스택 · 2</span>
          <div class="egd-side-dock-actions egd-side-dock-controls">
            <button id="sd-layout-btn" type="button" class="egd-side-dock-btn egd-side-dock-layout-btn" data-testid="side-dock-layout-toggle" aria-pressed="true">탭 보기</button>
          </div>
        </div>
        <div id="sd-stage" class="egd-side-dock-stage" data-layout="stack">
          <section id="sd-item-1" class="egd-side-dock-stack-item egd-side-dock-stack-item-active" data-collapsed="false" data-active="true" style="flex: 1 1 0%;">
            <div id="sd-head-1" class="egd-side-dock-stack-head" role="button" aria-expanded="true">
              <span id="sd-kind-1" class="egd-side-dock-stack-kind">브리프</span>
              <span id="sd-title-1" class="egd-side-dock-stack-title">아주 긴 사이드 공간 스택 제목 테스트입니다</span>
              <button type="button" class="egd-side-dock-stack-toggle">▾</button>
              <button type="button" class="egd-side-dock-stack-unpin">×</button>
            </div>
            <div id="sd-body-1" class="egd-side-dock-stack-body">
              <div id="sd-live-card" class="egd-canvas-card egd-side-dock-card egd-visual-brief-card">
                <div id="sd-vb-card-head" class="egd-card-header">
                  <div id="sd-live-dots" class="egd-card-dots-shell"></div>
                </div>
                <div class="egd-visual-brief-card-body">
                  <article id="sd-vbrief" class="egd-vbrief" data-egd-brief-host="side-dock" data-brief-surface="inspector">
                    <header id="sd-vbrief-header" class="egd-vbrief-header" data-brief-header="inspector">
                      <div class="egd-vbrief-header-bar">
                        <div class="egd-vbrief-meta-row"><span class="egd-vbrief-source-badge">Codex</span></div>
                        <div class="egd-vbrief-actions" data-compact="true"><button type="button" class="egd-vbrief-btn">복사</button></div>
                      </div>
                      <div id="sd-vbrief-title-group" class="egd-vbrief-title-group">
                        <h2 class="egd-vbrief-title">Wave 2 Live QA Visual Brief</h2>
                        <p id="sd-vbrief-subtitle" class="egd-vbrief-subtitle">Compact inspector subtitle</p>
                      </div>
                    </header>
                    <div id="sd-vbrief-tags" class="egd-vbrief-tags">
                      <span class="egd-vbrief-tag">#inspector</span>
                      <span class="egd-vbrief-tag">#wave-2</span>
                    </div>
                  </article>
                </div>
              </div>
            </div>
          </section>
          <div id="sd-resizer" class="egd-side-dock-stack-resizer" role="separator" aria-orientation="horizontal"></div>
          <section id="sd-item-2" class="egd-side-dock-stack-item egd-side-dock-stack-item-collapsed" data-collapsed="true" data-active="false">
            <div class="egd-side-dock-stack-head" role="button" aria-expanded="false">
              <span class="egd-side-dock-stack-kind">메모</span>
              <span class="egd-side-dock-stack-title">빠른 메모</span>
              <button type="button" class="egd-side-dock-stack-toggle">▸</button>
              <button type="button" class="egd-side-dock-stack-unpin">×</button>
            </div>
            <div id="sd-body-2" class="egd-side-dock-stack-body" hidden></div>
          </section>
        </div>
      </aside>

      <div id="egd-agent-follow-pill" class="egd-agent-follow-pill egd-agent-follow-pill-visible" data-testid="agent-follow-pill" data-reduced-motion="true" role="status" aria-live="polite">
        <span id="follow-label" class="egd-agent-follow-pill-label">에이전트 따라보는 중 · 로그 확인 중 · ESC로 해제</span>
        <button id="follow-stop" type="button" class="egd-agent-follow-stop-btn" data-testid="agent-follow-stop">그만 보기</button>
      </div>
    \`;
  `);

  const probeScript = `
    (() => {
      const cs = (id) => getComputedStyle(document.getElementById(id));
      const rect = (id) => document.getElementById(id).getBoundingClientRect();
      const minCard = document.getElementById('min-card');
      const minRestDisplay = cs('min-actions').display;
      const minRestPointerEvents = cs('min-actions').pointerEvents;
      const minRestClipPath = cs('min-actions').clipPath;
      minCard.classList.add('egd-entity-active');
      const minActiveDisplay = cs('min-actions').display;
      const minActivePointerEvents = cs('min-actions').pointerEvents;
      const minActiveClipPath = cs('min-actions').clipPath;
      minCard.classList.remove('egd-entity-active');

      const pill = document.getElementById('egd-agent-follow-pill');
      const pillVisibleDisplay = getComputedStyle(pill).display;
      pill.hidden = true;
      const pillHiddenDisplay = getComputedStyle(pill).display;
      pill.hidden = false;

      const dockEl = document.getElementById('egd-side-dock');
      const stageEl = document.getElementById('sd-stage');
      dockEl.setAttribute('data-layout', 'tabs');
      stageEl.setAttribute('data-layout', 'tabs');
      const sdTabsDisplayInTabs = cs('sd-tabs').display;
      const sdSummaryDisplayInTabs = cs('sd-stack-summary').display;
      const sdVbriefHeaderHTabs = rect('sd-vbrief-header').height;
      const sdVbriefGapSubToTagsTabs = rect('sd-vbrief-tags').top - rect('sd-vbrief-subtitle').bottom;
      dockEl.setAttribute('data-layout', 'stack');
      stageEl.setAttribute('data-layout', 'stack');

      return {
        snapRectRadius: cs('snap-rect').borderTopLeftRadius,
        snapRectBg: cs('snap-rect').backgroundColor,
        snapRectAnim: cs('snap-rect').animationName,
        snapPillRadius: cs('snap-pill').borderTopLeftRadius,
        snapPillColor: cs('snap-pill').color,
        snapPillBg: cs('snap-pill').backgroundColor,

        minCardW: rect('min-card').width,
        minCardH: rect('min-card').height,
        minCardRadius: cs('min-card').borderTopLeftRadius,
        minLegacyHeadDisplay: cs('min-legacy-head').display,
        minIconW: rect('min-icon').width,
        minIconH: rect('min-icon').height,
        minTitleColor: cs('min-title').color,
        minTileBg: cs('min-tile').backgroundColor,
        minRestDisplay,
        minRestPointerEvents,
        minRestClipPath,
        minActiveDisplay,
        minActivePointerEvents,
        minActiveClipPath,

        zoomControlsDisplay: cs('zoom-controls').display,
        zoomControlsTop: cs('zoom-controls').top,
        zoomControlsTransform: cs('zoom-controls').transform,
        zoomControlsBottomRect: rect('zoom-controls').bottom,
        zoomCardTopRect: rect('zoom-card').top,
        zoomFocusColor: cs('zoom-focus-btn').color,
        zoomFocusBg: cs('zoom-focus-btn').backgroundColor,
        zoomCloseColor: cs('zoom-close-btn').color,
        zoomCloseBg: cs('zoom-close-btn').backgroundColor,

        sdTabsDisplay: cs('sd-tabs').display,
        sdSummaryDisplay: cs('sd-stack-summary').display,
        sdTabsDisplayInTabs,
        sdSummaryDisplayInTabs,
        sdVbriefHeaderHTabs,
        sdVbriefGapSubToTagsTabs,
        sdSummaryColor: cs('sd-stack-summary').color,
        sdBody1OverflowY: cs('sd-body-1').overflowY,
        sdBody1MinH: cs('sd-body-1').minHeight,
        sdVbCardHeadDisplay: cs('sd-vb-card-head').display,
        sdVbriefHeaderH: rect('sd-vbrief-header').height,
        sdVbriefGapSubToTags: rect('sd-vbrief-tags').top - rect('sd-vbrief-subtitle').bottom,
        sdVbriefTitleGroupBasis: cs('sd-vbrief-title-group').flexBasis,

        sdLayoutPadL: cs('sd-layout-btn').paddingLeft,
        sdLayoutColor: cs('sd-layout-btn').color,
        sdLayoutBg: cs('sd-layout-btn').backgroundColor,
        sdStageDir: cs('sd-stage').flexDirection,
        sdHeadH: rect('sd-head-1').height,
        sdHeadColor: cs('sd-title-1').color,
        sdHeadBg: cs('sd-head-1').backgroundColor,
        sdTitleOverflow: cs('sd-title-1').textOverflow,
        sdResizerH: rect('sd-resizer').height,
        sdResizerCursor: cs('sd-resizer').cursor,
        sdLiveDotsDisplay: cs('sd-live-dots').display,
        sdBody2Hidden: cs('sd-body-2').display,

        chatHeadWrap: cs('canvas-chat-head').flexWrap,
        chatTitleTop: rect('canvas-chat-title').top,
        chatInviteTop: rect('canvas-chat-invite').top,
        chatAtt1MaxW: cs('chat-att-1').maxWidth,
        chatAtt1LabelW: rect('chat-att-1-label').width,
        chatAtt1RmBasis: cs('chat-att-1-rm').flexBasis,
        chatTrayScrollbar: cs('chat-input-tray').scrollbarWidth,
        chatTrayPadEnd: cs('chat-input-tray').paddingRight,
        chatSuggestBorder: cs('chat-suggest-toggle').borderTopColor,
        chatProjectQuietBorder: cs('chat-project-quiet').borderTopColor,

        railSaveBg: cs('rail-save-live').backgroundColor,
        railSaveShadow: cs('rail-save-live').boxShadow,
        railSaveBorder: cs('rail-save-live').borderTopColor,
        railSaveHiddenDisplay: cs('rail-save-hidden').display,

        efExpRadius: cs('ef-expanded').borderTopLeftRadius,
        efExpPointer: cs('ef-expanded').pointerEvents,
        efExpHeadPointer: cs('ef-exp-head').pointerEvents,
        efExpTitleColor: cs('ef-exp-title').color,
        efExpHeadBg: cs('ef-exp-head').backgroundColor,
        efExpFactsColor: cs('ef-exp-facts').color,
        efExpFactsBg: cs('ef-exp-facts').backgroundColor,
        efDropShadow: cs('ef-drop').boxShadow,
        efDropBorderW: cs('ef-drop').borderTopWidth,
        efColW: rect('ef-collapsed').width,
        efColH: rect('ef-collapsed').height,
        efColPointer: cs('ef-collapsed').pointerEvents,
        ontoPromoteColor: cs('onto-promote').color,
        ontoPromoteBg: cs('onto-promote').backgroundColor,
        ontoPromoteBorder: cs('onto-promote').borderTopColor,

        followPos: cs('egd-agent-follow-pill').position,
        followTop: cs('egd-agent-follow-pill').top,
        followTopRect: rect('egd-agent-follow-pill').top,
        followBottomRect: rect('egd-agent-follow-pill').bottom,
        viewportH: window.innerHeight,
        followRadius: cs('egd-agent-follow-pill').borderTopLeftRadius,
        followVisibleDisplay: pillVisibleDisplay,
        followHiddenDisplay: pillHiddenDisplay,
        followLabelColor: cs('follow-label').color,
        followPillBg: cs('egd-agent-follow-pill').backgroundColor,
        followStopColor: cs('follow-stop').color,
        followStopBg: cs('follow-stop').backgroundColor,
        followTargetShadow: cs('zoom-card').boxShadow,
        followTargetBorderW: cs('zoom-card').borderTopWidth,
        workBubbleColor: cs('work-bubble').color,
        workBubbleBg: cs('work-bubble').backgroundColor,
        preziFill: cs('prezi-path').fill,
        preziStroke: cs('prezi-path').stroke,
        preziStrokeW: cs('prezi-path').strokeWidth,
        preziActiveStrokeW: cs('prezi-path-active').strokeWidth,
        preziLinecap: cs('prezi-path').strokeLinecap,
      };
    })()
  `;

  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'light' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const light = await gecko.eval(probeScript);
  await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', 'dark');`);
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'no-preference' },
  ]);
  const dark = await gecko.eval(probeScript);

  // Real Gecko High-Contrast media emulation (prefers-contrast: more)
  await gecko.setEmulatedMedia([
    { name: 'prefers-color-scheme', value: 'dark' },
    { name: 'prefers-contrast', value: 'more' },
  ]);
  const hcDark = await gecko.eval(probeScript);

  const checkAA = (fg, bg, msg) => {
    const fgRgb = parseGeckoRgb(fg);
    const bgRgb = parseGeckoRgb(bg);
    assert.ok(fgRgb && bgRgb, `${msg} (parsed fg=${fg}, bg=${bg})`);
    const ratio = contrastRatio(fgRgb, bgRgb);
    assert.ok(ratio >= 4.5, `${msg} (got ${ratio.toFixed(2)}, fg=${fg}, bg=${bg})`);
  };

  for (const [label, snap] of [['light', light], ['dark', dark], ['hcDark', hcDark]]) {
    // 1. Drag-to-Snap Preview
    assert.equal(snap.snapRectRadius, '16px', `${label} drag-snap preview radius is 16px`);
    assert.equal(snap.snapRectAnim, 'none', `${label} drag-snap honors data-reduced-motion=true`);
    assert.equal(snap.snapPillRadius, '999px', `${label} drag-snap pill uses pill radius`);
    checkAA(snap.snapPillColor, snap.snapPillBg, `${label} drag-snap pill AA contrast >= 4.5`);

    // 2. 96x96 Square Desktop Icon Minimize
    assert.ok(Math.abs(snap.minCardW - 96) <= 0.5, `${label} collapsed card width clamped to 96px (got ${snap.minCardW})`);
    assert.ok(Math.abs(snap.minCardH - 96) <= 0.5, `${label} collapsed card height is 96px (got ${snap.minCardH})`);
    assert.equal(snap.minCardRadius, '18px', `${label} collapsed icon tile radius is 18px`);
    assert.equal(snap.minLegacyHeadDisplay, 'none', `${label} collapsed icon hides legacy header bar`);
    assert.equal(snap.minIconW, 32, `${label} minimized tile icon is 32px wide`);
    assert.equal(snap.minIconH, 32, `${label} minimized tile icon is 32px tall`);
    assert.equal(snap.minActiveDisplay, 'flex', `${label} minimized tile actions appear on active/hover`);
    checkAA(snap.minTitleColor, snap.minTileBg, `${label} minimized tile title AA contrast >= 4.5`);

    // 3. Zoom-Out Usable Card Controls (floating ABOVE zoomed-out card, zero URL bar overlap)
    assert.equal(snap.zoomControlsDisplay, 'flex', `${label} zoom-out controls visible on active card when zoom < 0.65`);
    assert.equal(snap.zoomControlsTop, '-40px', `${label} zoom-out controls float cleanly above card at -40px`);
    assert.match(snap.zoomControlsTransform, /^matrix\(2,\s*0,\s*0,\s*2,/, `${label} zoom-out controls inverse-scaled by --egd-zoom-control-scale`);
    assert.ok(snap.zoomControlsBottomRect <= snap.zoomCardTopRect + 1, `${label} zoom-out controls sit above card top edge (${snap.zoomControlsBottomRect} <= ${snap.zoomCardTopRect})`);
    checkAA(snap.zoomFocusColor, snap.zoomFocusBg, `${label} zoom-out focus button AA contrast >= 4.5`);
    checkAA(snap.zoomCloseColor, snap.zoomCloseBg, `${label} zoom-out close danger button AA contrast >= 4.5`);

    // 4. KakaoTalk Vertical Stack Side Space & Side-Dock Visual Brief Zero-Void Header
    assert.equal(snap.sdTabsDisplay, 'none', `${label} side-dock stack mode hides redundant horizontal tabs`);
    assert.equal(snap.sdSummaryDisplay, 'flex', `${label} side-dock stack mode displays compact summary label`);
    assert.equal(snap.sdTabsDisplayInTabs, 'flex', `${label} side-dock tabs mode keeps horizontal tabs visible`);
    assert.equal(snap.sdSummaryDisplayInTabs, 'none', `${label} side-dock tabs mode hides stack summary label`);
    assert.ok(snap.sdVbriefHeaderHTabs < 130, `${label} inspector visual brief header stays compact in tabs mode too (got ${snap.sdVbriefHeaderHTabs}px)`);
    assert.ok(snap.sdVbriefGapSubToTagsTabs >= 0 && snap.sdVbriefGapSubToTagsTabs <= 36, `${label} tabs-mode brief tags flow immediately under subtitle (gap=${snap.sdVbriefGapSubToTagsTabs}px)`);
    assert.equal(snap.sdBody1OverflowY, 'auto', `${label} side-dock stack body scrolls vertically without clipping`);
    assert.equal(snap.sdBody1MinH, '0px', `${label} side-dock stack body permits flex shrink (min-height: 0)`);
    assert.equal(snap.sdVbCardHeadDisplay, 'none', `${label} side-dock stack hides duplicate visual brief card header`);
    assert.equal(snap.sdVbriefTitleGroupBasis, 'auto', `${label} inspector visual brief title-group resets flex-basis to auto (no 200px void)`);
    assert.ok(snap.sdVbriefHeaderH < 130, `${label} inspector visual brief header stays compact without blank void (got ${snap.sdVbriefHeaderH}px)`);
    assert.ok(snap.sdVbriefGapSubToTags >= 0 && snap.sdVbriefGapSubToTags <= 36, `${label} tags flow immediately under subtitle (gap=${snap.sdVbriefGapSubToTags}px)`);
    assert.ok(parseFloat(snap.sdLayoutPadL) >= 8, `${label} side-dock layout toggle keeps horizontal padding (${snap.sdLayoutPadL})`);
    assert.equal(snap.sdStageDir, 'column', `${label} side-dock stack stage lays out as vertical flex column`);
    assert.equal(snap.sdHeadH, 32, `${label} side-dock stack accordion header is 32px`);
    assert.equal(snap.sdTitleOverflow, 'ellipsis', `${label} side-dock stack title truncates cleanly`);
    assert.equal(snap.sdResizerH, 6, `${label} side-dock stack horizontal splitter is 6px`);
    assert.equal(snap.sdResizerCursor, 'row-resize', `${label} side-dock stack horizontal splitter uses row-resize cursor`);
    assert.equal(snap.sdLiveDotsDisplay, 'none', `${label} side-dock stack hides canvas traffic dots on live cards`);
    assert.equal(snap.sdBody2Hidden, 'none', `${label} collapsed side-dock stack body hides cleanly`);
    checkAA(snap.sdHeadColor, snap.sdHeadBg, `${label} side-dock stack header AA contrast >= 4.5`);

    // 4b. Active Chat Card Polish & Topbar Cleanliness
    assert.equal(snap.chatHeadWrap, 'nowrap', `${label} Canvas Chat header keeps invite button on one clean row`);
    assert.ok(Math.abs(snap.chatInviteTop - snap.chatTitleTop) <= 12, `${label} Canvas Chat invite button aligns on single row with title (${snap.chatInviteTop} vs ${snap.chatTitleTop})`);
    assert.equal(snap.chatAtt1MaxW, '156px', `${label} attachment chips allow 156px readable width`);
    assert.ok(snap.chatAtt1LabelW >= 48, `${label} attachment chip title renders legibly without collapsing (${snap.chatAtt1LabelW}px)`);
    assert.equal(snap.chatAtt1RmBasis, '18px', `${label} attachment remove button uses compact 18px flex-basis`);
    assert.equal(snap.chatTrayScrollbar, 'none', `${label} attachment chip tray hides distracting inner scrollbar`);
    assert.equal(snap.chatTrayPadEnd, '0px', `${label} attachment chip tray gets full width when attachments are present`);
    assert.equal(snap.railSaveHiddenDisplay, 'none', `${label} hidden topbar save button stays hidden`);

    // 5. Ontology-on-Canvas Entity Frames & Human Map Promote Button
    assert.equal(snap.efExpRadius, '18px', `${label} entity frame radius is 18px`);
    assert.equal(snap.efExpPointer, 'none', `${label} expanded entity frame interior passes pointer events through`);
    assert.equal(snap.efExpHeadPointer, 'auto', `${label} entity frame header pill accepts pointer events`);
    assert.equal(snap.efColW, 240, `${label} collapsed entity frame semantic tile width is 240px`);
    assert.equal(snap.efColH, 84, `${label} collapsed entity frame semantic tile height is 84px`);
    assert.equal(snap.efColPointer, 'auto', `${label} collapsed entity frame semantic tile accepts pointer events`);
    checkAA(snap.efExpTitleColor, snap.efExpHeadBg, `${label} entity frame title pill AA contrast >= 4.5`);
    checkAA(snap.efExpFactsColor, snap.efExpFactsBg, `${label} entity frame fact badge AA contrast >= 4.5`);

    // 6. Agent Camera Follow Top-Center Dynamic Island Pill, Target Highlight & Prezi SVG Connectors
    assert.equal(snap.followPos, 'fixed', `${label} agent follow pill is fixed top-center`);
    assert.equal(snap.followTop, '62px', `${label} agent follow pill sits at 62px top below #egd-desk-rail`);
    assert.ok(Math.abs(snap.followTopRect - 62) <= 1, `${label} agent follow pill renders at y=62px (${snap.followTopRect})`);
    assert.ok(snap.followBottomRect < snap.viewportH - 80, `${label} agent follow pill stays clear of bottom dock (${snap.followBottomRect} < ${snap.viewportH - 80})`);
    assert.equal(snap.followRadius, '999px', `${label} agent follow pill uses pill radius`);
    assert.equal(snap.followVisibleDisplay, 'flex', `${label} agent follow pill shows as flex`);
    assert.equal(snap.followHiddenDisplay, 'none', `${label} agent follow pill hides cleanly when [hidden]`);
    checkAA(snap.followLabelColor, snap.followPillBg, `${label} agent follow pill label AA contrast >= 4.5`);
    checkAA(snap.followStopColor, snap.followStopBg, `${label} agent follow stop button AA contrast >= 4.5`);
    checkAA(snap.workBubbleColor, snap.workBubbleBg, `${label} working bubble follow state AA contrast >= 4.5`);
    assert.equal(snap.preziFill, 'none', `${label} Prezi SVG hierarchy connector has fill:none`);
    assert.equal(snap.preziLinecap, 'round', `${label} Prezi SVG hierarchy connector uses round linecap`);
    assert.notEqual(snap.preziStroke, 'none', `${label} Prezi SVG hierarchy connector paints visible stroke`);
    assert.equal(snap.preziActiveStrokeW, '2.5px', `${label} active Prezi SVG connector thickens to 2.5px`);
  }

  // Normal vs High-Contrast specific checks
  assert.equal(light.minRestDisplay, 'flex', 'Minimized tile actions stay in Tab order at rest in normal mode');
  assert.equal(light.minRestPointerEvents, 'none', 'Minimized tile hover actions ignore pointer at rest in normal mode');
  assert.equal(light.minRestClipPath, 'inset(50%)', 'Minimized tile hover actions stay visually quiet at rest in normal mode');
  assert.equal(light.minActivePointerEvents, 'auto', 'Minimized tile actions accept pointer when active');
  assert.equal(light.minActiveClipPath, 'none', 'Minimized tile actions reveal cleanly when active');
  assert.equal(hcDark.minRestDisplay, 'flex', 'Minimized tile actions stay visible in High-Contrast mode');
  assert.equal(hcDark.minRestPointerEvents, 'auto', 'Minimized tile actions stay interactive in High-Contrast mode');
  assert.equal(hcDark.minRestClipPath, 'none', 'Minimized tile actions stay unclipped in High-Contrast mode');
  assert.notEqual(dark.efDropShadow, 'none', 'Entity frame drop target paints primary glow in normal mode');
  assert.equal(hcDark.efDropBorderW, '2px', 'Entity frame drop target paints crisp 2px border in High-Contrast');
  assert.notEqual(dark.followTargetShadow, 'none', 'Agent follow target card paints primary highlight halo in normal mode');
  assert.equal(hcDark.followTargetBorderW, '2px', 'Agent follow target card paints crisp 2px border in High-Contrast');
  assert.equal(dark.ontoPromoteBorder, 'rgba(0, 0, 0, 0)', 'Human Map promote button stays borderless ghost pill in normal mode');
  assert.notEqual(hcDark.ontoPromoteBorder, 'rgba(0, 0, 0, 0)', 'Human Map promote button restores solid outline in High-Contrast');
  assert.equal(dark.chatSuggestBorder, 'rgba(0, 0, 0, 0)', 'Collapsed context-suggest toggle stays borderless at rest in normal mode');
  assert.notEqual(hcDark.chatSuggestBorder, 'rgba(0, 0, 0, 0)', 'Collapsed context-suggest toggle restores solid outline in High-Contrast');
  assert.equal(dark.chatProjectQuietBorder, 'rgba(0, 0, 0, 0)', 'Quiet default project chip stays borderless in normal mode');
  assert.equal(dark.railSaveBg, 'rgba(0, 0, 0, 0)', 'Topbar save button stays whisper-quiet transparent at rest in normal mode');
  assert.equal(dark.railSaveShadow, 'none', 'Topbar save button drops loud primary glow at rest');
  assert.notEqual(hcDark.railSaveBorder, 'rgba(0, 0, 0, 0)', 'Topbar save button restores crisp outline in High-Contrast');
  checkAA(hcDark.sdLayoutColor, hcDark.sdLayoutBg, 'HC dark active side-dock layout toggle AA contrast >= 4.5');
});
