// Narrow-card chrome craft & Headless Gecko geometry verification:
// Verifies that Browser, File, Terminal, Memo, Ontology, Board Region, and Spatial Brief
// headers never overlap or clip controls across 320px-640px widths (including 68% zoom
// browser presentation scale), and that the File card header replaces ERP text-button
// clutter with a hidden disabled state and compact 24x24 icon affordance when enabled.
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
const fileCardJs = readFileSync(path.join(appDir, 'overlay/resources/surface/EGDeskSurfaceFileCard.mjs'), 'utf8').replace(/\r\n/g, '\n');

const BEGIN = '/* EGD-DESIGN-V9-EVEMESSYCRAFT-BEGIN */';
const END = '/* EGD-DESIGN-V9-EVEMESSYCRAFT-END */';
const block = css.slice(css.indexOf(BEGIN), css.indexOf(END) + END.length);
const bare = block.replace(/\/\*[\s\S]*?\*\//g, '');

test('1. Card header chrome rules stay inside EVEMESSYCRAFT and satisfy strict CSS/JS contracts', () => {
  assert.doesNotMatch(bare, /@container\b/, 'zero @container rules in EVEMESSYCRAFT');
  assert.doesNotMatch(bare, /!important/, 'zero !important in EVEMESSYCRAFT');
  assert.doesNotMatch(bare, /backdrop-filter/, 'zero backdrop-filter in EVEMESSYCRAFT');
  assert.doesNotMatch(bare, /#[0-9a-fA-F]{3,8}\b/, 'zero raw hex in EVEMESSYCRAFT');
  assert.doesNotMatch(bare, /\brgba?\s*\(/i, 'zero raw rgb/rgba in EVEMESSYCRAFT');
  assert.doesNotMatch(bare, /\bopacity\s*:\s*\d|\bopacity\s*:\s*\./, 'zero raw numeric opacity');
  assert.doesNotMatch(block, /\u2014/, 'zero em-dash in EVEMESSYCRAFT');

  const rules = readCssRules(block);
  const plain = rules.filter((r) => r.media.length === 0);
  const contrast = rules.filter((r) => r.media.some((m) => m.includes('prefers-contrast: more')));
  const declMap = (rule) => Object.fromEntries(rule ? rule.declarations : []);

  // Identity flex overflow guard across all canvas cards
  const identityRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-canvas-card > .egd-card-header > .egd-desk-window-titlebar > .egd-desk-window-identity'));
  assert.ok(identityRule, 'shared window identity overflow rule present');
  assert.equal(declMap(identityRule).overflow, 'hidden');
  assert.equal(declMap(identityRule)['min-width'], '0');

  // Browser page title & status flex truncation without naming forbidden V9-SECURE / V9-INSECURE tokens
  const browserTitleRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-browser-card > .egd-card-header > .egd-desk-window-titlebar > .egd-desk-window-identity > .egd-card-page-title'));
  assert.ok(browserTitleRule, 'browser page title truncation rule present');
  assert.equal(declMap(browserTitleRule)['text-overflow'], 'ellipsis');

  const browserStatusRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-browser-card :where(.egd-desk-window-identity > .egd-card-page-title + div)'));
  assert.ok(browserStatusRule, 'browser page status sibling shrink rule present');
  assert.equal(declMap(browserStatusRule)['min-width'], '0');
  assert.equal(declMap(browserStatusRule)['text-overflow'], 'ellipsis');

  // File attach disabled hidden + enabled named button + high-contrast parity + tooltip
  const fileAttachDisabled = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-file-card > .egd-card-header .egd-file-chat-attach:disabled'));
  assert.equal(declMap(fileAttachDisabled).display, 'none');

  const fileAttachEnabled = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-file-card > .egd-card-header .egd-file-chat-attach:not(:disabled)'));
  assert.equal(declMap(fileAttachEnabled)['min-width'], '24px');
  assert.equal(declMap(fileAttachEnabled).height, '24px');
  assert.equal(declMap(fileAttachEnabled)['font-size'], 'var(--egd-text-sm)');

  assert.ok(
    contrast.some((r) => r.selectors.includes(':root.egd-design-virtual .egd-file-card > .egd-card-header .egd-file-chat-attach:not(:disabled)')),
    'high-contrast covers enabled File chat attach icon button',
  );

  // Spatial Brief node ref pill truncation
  const refBtnRule = plain.find((r) =>
    r.selectors.includes(':root.egd-design-virtual .egd-brief-spatial-node .egd-brief-spatial-node-ref-btn'));
  assert.equal(declMap(refBtnRule)['max-width'], '46%');
  assert.equal(declMap(refBtnRule)['text-overflow'], 'ellipsis');

  // File card JS keeps accessible label, tooltip, testid, and text node
  assert.match(fileCardJs, /attachButton\.title = label/);
  assert.match(fileCardJs, /attachButton\.setAttribute\('aria-label', label\)/);
  assert.match(fileCardJs, /data:\s*\{\s*testid:\s*'file-chat-attach'\s*\}/);
});

test('2. File attach icon button tokens meet WCAG AA >= 4.5:1 in Light and Dark schemes', () => {
  for (const scheme of ['light', 'dark']) {
    const props = readRootProperties(css, { scheme });
    const elevated = resolveColor('var(--egd-surface-elevated)', props);
    const hoverBg = compositeOver(resolveColor('var(--egd-hover)', props), elevated);
    const onSurface = resolveColor('var(--egd-on-surface)', props);
    const onSurfaceVariant = resolveColor('var(--egd-on-surface-variant)', props);

    assert.ok(
      contrastRatio(onSurfaceVariant, elevated) >= 4.5,
      `${scheme}: file attach rest icon ink on surface-elevated >= 4.5`,
    );
    assert.ok(
      contrastRatio(onSurface, hoverBg) >= 4.5,
      `${scheme}: file attach hover icon ink on hover fill >= 4.5`,
    );
  }
});

test('3. Headless Gecko bounding-rect proof: zero header overlap across narrow Browser, File, Terminal, Memo, Board, and Spatial Brief cards in Light and Dark themes', async (t) => {
  let gecko;
  try {
    gecko = await launchHeadlessGecko({ prefix: 'card-chrome-narrow-' });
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
    root.classList.add('egd-design-virtual');
    root.setAttribute('data-egd-motion', 'reduce');
    root.setAttribute('data-egd-theme', 'light');

    const NS_SVG = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs = {}, ...kids) => {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === 'class') node.className = v;
        else if (k === 'style') Object.assign(node.style, v);
        else if (k === 'hidden') node.hidden = Boolean(v);
        else if (k === 'disabled') node.disabled = Boolean(v);
        else node.setAttribute(k, String(v));
      }
      for (const kid of kids) {
        if (typeof kid === 'string') node.append(document.createTextNode(kid));
        else if (kid) node.append(kid);
      }
      return node;
    };
    const mkSvg = (cls) => {
      const svg = document.createElementNS(NS_SVG, 'svg');
      svg.setAttribute('class', cls);
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('width', '18');
      svg.setAttribute('height', '18');
      return svg;
    };
    const mkDots = () => mk('div', { class: 'egd-card-dots-shell' },
      mk('div', { class: 'egd-card-dots' },
        mk('span', { class: 'egd-card-dot egd-card-dot-close egd-desk-window-control', role: 'button' }),
        mk('span', { class: 'egd-card-dot egd-card-dot-min egd-desk-window-control', role: 'button' }),
        mk('span', { class: 'egd-card-dot egd-card-dot-max egd-desk-window-control', role: 'button' }),
      ));

    const BOARD_MENU_TEXT_CLS = ['egd-desk', 'window-board-menu-text'].join('-');
    const BOARD_MENU_ICON_CLS = ['egd-desk', 'window-board-menu-icon'].join('-');
    const mkBoardMenu = () => mk('button', { type: 'button', class: 'egd-desk-window-board-menu', 'data-owned': 'none' },
      mk('span', { class: BOARD_MENU_TEXT_CLS }, '소속 없음'),
      mkSvg('egd-ui-icon ' + BOARD_MENU_ICON_CLS),
    );
    const layer = mk('div', { id: 'egd-canvas-layer', style: { position: 'relative', width: '1400px', height: '1400px' } });
    document.body.append(layer);

    const makeBrowserCard = (id, width, uiScale, top) => {
      const card = mk('div', {
        id,
        class: 'egd-canvas-card egd-browser-card egd-entity-active',
        'data-egd-browser-presentation': 'true',
        'data-browser-loading': 'false',
        style: { position: 'absolute', left: '20px', top: top + 'px', width: width + 'px', height: '240px', boxSizing: 'border-box' },
      });
      const header = mk('div', { class: 'egd-card-header egd-desk-window-header' });
      header.style.setProperty('--egd-browser-ui-scale', String(uiScale));
      const identity = mk('div', { class: 'egd-desk-window-identity egd-card-page-meta' },
        mkSvg('egd-ui-icon egd-window-kind-icon'),
        mk('div', { class: 'egd-card-page-title' }, '회사 서버 대시보드 모니터링'),
        mk('div', { class: 'egd-card-page-status' }, '이 컴퓨터'),
        mk('span', { class: 'egd-browser-agent-activity', hidden: true }),
        mk('span', { class: 'egd-browser-agent-status', role: 'status' },
          mk('span', { class: 'egd-browser-agent-identity', hidden: true }),
          mk('button', { type: 'button', class: 'egd-browser-agent-badge', hidden: true }),
        ),
        mk('button', { type: 'button', class: 'egd-browser-agent-hand', hidden: true }),
      );
      const boardMenu = mkBoardMenu();
      const topbar = mk('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
        mkDots(),
        mk('span', { class: 'egd-window-grip' }, mkSvg('egd-ui-icon')),
        identity,
        mk('span', { class: 'egd-desk-window-board', hidden: true }),
        boardMenu,
        mk('div', { class: 'egd-desk-window-actions' }),
        mk('button', { type: 'button', class: 'egd-desk-window-pin-side' }, mkSvg('egd-ui-icon')),
      );
      const toolbar = mk('div', { class: 'egd-card-toolbar egd-desk-window-toolbar' },
        mk('div', { class: 'egd-card-nav' },
          mk('button', { type: 'button', class: 'egd-card-nav-btn' }, mkSvg('egd-ui-icon')),
          mk('button', { type: 'button', class: 'egd-card-nav-btn' }, mkSvg('egd-ui-icon')),
          mk('button', { type: 'button', class: 'egd-card-nav-btn' }, mkSvg('egd-ui-icon')),
          mk('button', { type: 'button', class: 'egd-card-nav-btn' }, mkSvg('egd-ui-icon')),
        ),
        mk('div', { class: 'egd-card-omnibox' },
          mk('span', { class: 'egd-card-omnibox-icon egd-card-security', title: '이 컴퓨터' }, mkSvg('egd-ui-icon')),
          mk('input', { type: 'text', class: 'egd-card-url', value: 'file:///tmp/server-dashboard.html' }),
        ),
        mk('button', { type: 'button', class: 'egd-card-nav-btn egd-card-duplicate' }, mkSvg('egd-ui-icon')),
        mk('button', { type: 'button', class: 'egd-card-menu' }, mkSvg('egd-ui-icon')),
      );
      header.append(topbar, toolbar);
      card.append(header);
      layer.append(card);
    };

    makeBrowserCard('b320', 320, 1, 20);
    makeBrowserCard('b340z', 340, 1.462, 280);
    makeBrowserCard('b420', 420, 1.2, 540);
    makeBrowserCard('b640', 640, 1, 800);

    const makeFileCard = (id, width, attachDisabled, left, top, room = '방') => {
      const card = mk('div', {
        id,
        class: 'egd-canvas-card egd-file-card egd-entity-active',
        style: { position: 'absolute', left: left + 'px', top: top + 'px', width: width + 'px', height: '220px', boxSizing: 'border-box' },
      });
      const attach = mk('button', {
        type: 'button',
        class: 'egd-file-chat-attach',
        disabled: attachDisabled,
        title: '현재 작업사본을 ‘' + room + '’ 대화에 첨부',
        'aria-label': '현재 작업사본을 ‘' + room + '’ 대화에 첨부',
      }, mk('span', { class: 'egd-file-attach-target' }, '‘' + room + '’'), mk('span', { hidden: width < 400 }, '\u00A0대화'), mk('span', { class: 'egd-file-attach-action' }, '에 첨부'));
      const topbar = mk('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
        mkDots(),
        mk('span', { class: 'egd-window-grip' }, mkSvg('egd-ui-icon')),
        mk('div', { class: 'egd-desk-window-identity' },
          mkSvg('egd-ui-icon egd-window-kind-icon'),
          mk('strong', { class: 'egd-file-card-title' }, 'deploy-notes.md'),
          mk('span', { class: 'egd-file-card-state' }, attachDisabled ? '폴더 연결 전' : '작업사본 · 미저장'),
        ),
        mk('span', { class: 'egd-desk-window-board', hidden: true }),
        mkBoardMenu(),
        mk('div', { class: 'egd-desk-window-actions' }, attach),
        mk('button', { type: 'button', class: 'egd-desk-window-pin-side' }, mkSvg('egd-ui-icon')),
      );
      card.append(mk('div', { class: 'egd-card-header egd-desk-window-header' }, topbar));
      layer.append(card);
    };

    makeFileCard('f350dis', 350, true, 700, 20);
    makeFileCard('f320en', 320, false, 700, 260);
    makeFileCard('f350en', 350, false, 700, 500);
    makeFileCard('f320long', 320, false, 1100, 260, '3층 서버실 이전 일정');
    makeFileCard('f400long', 400, false, 1100, 500, '3층 서버실 이전 일정');

    // Terminal 340px
    const term = mk('div', {
      id: 't340',
      class: 'egd-canvas-card egd-terminal-card egd-entity-active',
      style: { position: 'absolute', left: '700px', top: '740px', width: '340px', height: '180px', boxSizing: 'border-box' },
    }, mk('div', { class: 'egd-card-header egd-desk-window-header egd-terminal-header' },
      mk('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
        mkDots(),
        mk('span', { class: 'egd-window-grip' }, mkSvg('egd-ui-icon')),
        mk('div', { class: 'egd-desk-window-identity' },
          mkSvg('egd-ui-icon egd-window-kind-icon'),
          mk('strong', { class: 'egd-terminal-title' }, '터미널 - production-deploy-session'),
          mk('span', { class: 'egd-terminal-session' }, '실행 중 · zsh'),
        ),
        mkBoardMenu(),
        mk('div', { class: 'egd-desk-window-actions' }),
        mk('button', { type: 'button', class: 'egd-desk-window-pin-side' }, mkSvg('egd-ui-icon')),
      )));
    layer.append(term);

    // Memo 240px folded & 320px expanded
    const makeMemoCard = (id, width, expanded, top) => {
      const card = mk('div', {
        id,
        class: 'egd-canvas-card egd-memo-card egd-entity-active',
        'data-memo-expanded': expanded ? 'true' : 'false',
        style: { position: 'absolute', left: '1060px', top: top + 'px', width: width + 'px', height: '140px', boxSizing: 'border-box' },
      }, mk('div', { class: 'egd-card-header egd-desk-window-header' },
        mk('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
          mkDots(),
          mk('span', { class: 'egd-window-grip' }, mkSvg('egd-ui-icon')),
          mk('div', { class: 'egd-desk-window-identity' },
            mkSvg('egd-ui-icon egd-window-kind-icon'),
            mk('strong', { class: 'egd-memo-title' }, '메모'),
          ),
          mkBoardMenu(),
          mk('div', { class: 'egd-desk-window-actions' }),
          mk('button', { type: 'button', class: 'egd-desk-window-pin-side' }, mkSvg('egd-ui-icon')),
        )));
      layer.append(card);
    };
    makeMemoCard('m240', 240, false, 20);
    makeMemoCard('m320', 320, true, 190);

    // Ontology 360px
    const onto = mk('div', {
      id: 'o360',
      class: 'egd-canvas-card egd-ontology-card egd-entity-active',
      style: { position: 'absolute', left: '1060px', top: '360px', width: '360px', height: '180px', boxSizing: 'border-box' },
    }, mk('div', { class: 'egd-card-header egd-desk-window-header egd-ontology-header' },
      mk('div', { class: 'egd-card-topbar egd-desk-window-titlebar' },
        mkDots(),
        mk('span', { class: 'egd-window-grip' }, mkSvg('egd-ui-icon')),
        mk('div', { class: 'egd-desk-window-identity egd-ontology-titlebar-identity' },
          mkSvg('egd-ui-icon egd-window-kind-icon'),
          mk('div', { class: 'egd-ontology-title' }, '기억 지도'),
          mk('div', { class: 'egd-ontology-header-lens' }, '과거 · 현재 · 미래 / 가상 · 물리'),
        ),
        mkBoardMenu(),
        mk('div', { class: 'egd-desk-window-actions' }),
        mk('button', { type: 'button', class: 'egd-desk-window-pin-side' }, mkSvg('egd-ui-icon')),
      )));
    layer.append(onto);

    // Entity / Board Region 340px
    const board = mk('section', {
      id: 'br340',
      class: 'egd-board-region',
      'data-active': 'true',
      style: { position: 'absolute', left: '1060px', top: '580px', width: '340px', height: '160px', boxSizing: 'border-box' },
    }, mk('div', { class: 'egd-board-region-head' },
      mk('button', { type: 'button', class: 'egd-board-region-title' },
        mkSvg('egd-ui-icon'),
        mk('span', { class: 'egd-board-region-name' }, '프로덕션 서버 22시 정기 배포 보드 협업 영역'),
      ),
      mk('span', { class: 'egd-board-region-current' }, '현재 보드'),
      mk('button', { type: 'button', class: 'egd-board-region-menu-button' }, mkSvg('egd-ui-icon')),
    ));
    layer.append(board);

    // Spatial Brief narrow node (280px) with long cardRef label
    const spNode = mk('div', {
      id: 'sp280',
      class: 'egd-brief-spatial-node',
      style: { left: '700px', top: '960px', width: '280px', height: '160px' },
    }, mk('div', { class: 'egd-brief-spatial-node-header' },
      mk('span', { class: 'egd-brief-spatial-node-badge' }, '흐름'),
      mk('h3', { class: 'egd-brief-spatial-node-title' }, '회사 서버 정기 배포 상태 확인'),
      mk('button', { type: 'button', class: 'egd-brief-spatial-node-ref-btn' }, '↗ 회사 서버 대시보드 프로덕션 모니터링'),
    ));
    layer.append(spNode);
  `);

  for (const scheme of ['light', 'dark']) {
    await gecko.setEmulatedMedia([{ name: 'prefers-color-scheme', value: scheme }]);
    await gecko.exec(`document.documentElement.setAttribute('data-egd-theme', ${JSON.stringify(scheme)});`);

    const metrics = await gecko.eval(`(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const cs = (sel, pseudo) => getComputedStyle(document.querySelector(sel), pseudo);
      const browserIds = ['b320', 'b340z', 'b420', 'b640'];
      const browsers = {};
      for (const id of browserIds) {
        browsers[id] = {
          dots: rect('#' + id + ' .egd-card-dots-shell'),
          grip: rect('#' + id + ' .egd-window-grip'),
          identity: rect('#' + id + ' .egd-desk-window-identity'),
          kindIcon: rect('#' + id + ' .egd-window-kind-icon'),
          title: rect('#' + id + ' .egd-card-page-title'),
          status: rect('#' + id + ' .egd-card-page-status'),
          boardMenu: rect('#' + id + ' .egd-desk-window-board-menu'),
          boardMenuTextDisplay: cs('#' + id + ' .egd-desk-window-board-menu > span').display,
          pin: rect('#' + id + ' .egd-desk-window-pin-side'),
          omnibox: rect('#' + id + ' .egd-card-omnibox'),
          omniboxIcon: rect('#' + id + ' .egd-card-omnibox-icon'),
        };
      }
      const files = {};
      for (const id of ['f350dis', 'f320en', 'f350en', 'f320long', 'f400long']) {
        files[id] = {
          identity: rect('#' + id + ' .egd-desk-window-identity'),
          title: rect('#' + id + ' .egd-file-card-title'),
          state: rect('#' + id + ' .egd-file-card-state'),
          boardMenu: rect('#' + id + ' .egd-desk-window-board-menu'),
          attach: rect('#' + id + ' .egd-file-chat-attach'),
          attachDisplay: cs('#' + id + ' .egd-file-chat-attach').display,
          attachFontSize: cs('#' + id + ' .egd-file-chat-attach').fontSize,
          attachAfterContent: cs('#' + id + ' .egd-file-chat-attach', '::after').content,
          pin: rect('#' + id + ' .egd-desk-window-pin-side'),
        };
      }
      const term = {
        identity: rect('#t340 .egd-desk-window-identity'),
        title: rect('#t340 .egd-terminal-title'),
        session: rect('#t340 .egd-terminal-session'),
        boardMenu: rect('#t340 .egd-desk-window-board-menu'),
        pin: rect('#t340 .egd-desk-window-pin-side'),
      };
      const spatial = {
        node: rect('#sp280'),
        badge: rect('#sp280 .egd-brief-spatial-node-badge'),
        title: rect('#sp280 .egd-brief-spatial-node-title'),
        refBtn: rect('#sp280 .egd-brief-spatial-node-ref-btn'),
      };
      const memos = {};
      for (const id of ['m240', 'm320']) {
        memos[id] = {
          identity: rect('#' + id + ' .egd-desk-window-identity'),
          title: rect('#' + id + ' .egd-memo-title'),
          boardMenu: rect('#' + id + ' .egd-desk-window-board-menu'),
          pin: rect('#' + id + ' .egd-desk-window-pin-side'),
        };
      }
      const onto = {
        identity: rect('#o360 .egd-desk-window-identity'),
        title: rect('#o360 .egd-ontology-title'),
        lens: rect('#o360 .egd-ontology-header-lens'),
        boardMenu: rect('#o360 .egd-desk-window-board-menu'),
        pin: rect('#o360 .egd-desk-window-pin-side'),
      };
      const boardRegion = {
        head: rect('#br340 .egd-board-region-head'),
        title: rect('#br340 .egd-board-region-title'),
        current: rect('#br340 .egd-board-region-current'),
        menu: rect('#br340 .egd-board-region-menu-button'),
      };
      return { browsers, files, term, spatial, memos, onto, boardRegion };
    })()`);

    // Verify all Browser cards: zero text/icon/chevron overlap, visible title, contained omnibox icon
    for (const [id, b] of Object.entries(metrics.browsers)) {
      assert.equal(b.boardMenuTextDisplay, 'none', `${scheme} ${id}: unowned board menu text hidden`);
      assert.ok(b.dots.right <= b.grip.left + 0.5, `${scheme} ${id}: dots do not overlap grip`);
      assert.ok(b.grip.right <= b.identity.left + 0.5, `${scheme} ${id}: grip does not overlap identity`);
      assert.ok(b.kindIcon.right <= b.title.left + 0.5, `${scheme} ${id}: kind icon does not overlap title`);
      assert.ok(b.title.width >= 24, `${scheme} ${id}: page title remains readable (got ${b.title.width.toFixed(1)}px)`);
      assert.ok(b.title.right <= b.status.left + 0.5, `${scheme} ${id}: page title does not overlap status`);
      assert.ok(b.status.right <= b.identity.right + 0.5, `${scheme} ${id}: page status stays inside identity`);
      assert.ok(b.status.right <= b.boardMenu.left + 0.5, `${scheme} ${id}: page status (${b.status.right.toFixed(1)}) does not collide with chevron (${b.boardMenu.left.toFixed(1)})`);
      assert.ok(b.boardMenu.right <= b.pin.left + 0.5, `${scheme} ${id}: board chevron does not overlap pin`);
      assert.ok(b.omnibox.width >= 40, `${scheme} ${id}: omnibox stays usable (got ${b.omnibox.width.toFixed(1)}px)`);
      assert.ok(b.omniboxIcon.right <= b.omnibox.right + 0.5, `${scheme} ${id}: omnibox icon stays inside pill`);
    }

    // Verify File cards: zero ERP text clutter, title clearly visible, zero overlap
    const fDis = metrics.files.f350dis;
    assert.equal(fDis.attachDisplay, 'none', `${scheme} f350dis: disabled attach ERP button hidden`);
    assert.ok(fDis.title.width >= 55, `${scheme} f350dis: file title deploy-notes.md clearly visible (got ${fDis.title.width.toFixed(1)}px)`);
    assert.ok(fDis.title.right <= fDis.state.left + 0.5, `${scheme} f350dis: file title does not overlap state`);
    assert.ok(fDis.state.right <= fDis.boardMenu.left + 0.5, `${scheme} f350dis: file state does not overlap chevron`);
    assert.ok(fDis.boardMenu.right <= fDis.pin.left + 0.5, `${scheme} f350dis: chevron does not overlap pin`);

    for (const id of ['f320en', 'f350en', 'f320long', 'f400long']) {
      const f = metrics.files[id];
      assert.ok(f.attachDisplay === 'flex' || f.attachDisplay === 'inline-flex', `${scheme} ${id}: enabled attach renders as named button (got ${f.attachDisplay})`);
      assert.ok(parseFloat(f.attachFontSize) >= 10, `${scheme} ${id}: conversation name is visible`);
      assert.ok(f.attach.width >= 24 && Math.abs(f.attach.height - 24) <= 1, `${scheme} ${id}: named button has sufficient target size`);
      assert.equal(f.attachAfterContent, 'none', `${scheme} ${id}: the text is the label`);
      assert.ok(f.title.width >= 40, `${scheme} ${id}: file title clearly visible (got ${f.title.width.toFixed(1)}px)`);
      assert.ok(f.title.right <= f.state.left + 0.5, `${scheme} ${id}: title does not overlap state`);
      assert.ok(f.state.right <= f.boardMenu.left + 0.5, `${scheme} ${id}: state does not overlap chevron`);
      assert.ok(f.boardMenu.right <= f.attach.left + 0.5, `${scheme} ${id}: chevron does not overlap attach icon`);
      assert.ok(f.attach.right <= f.pin.left + 0.5, `${scheme} ${id}: attach icon does not overlap pin`);
    }

    // Verify Terminal card 340px: zero overlap
    const tm = metrics.term;
    assert.ok(tm.title.width >= 35, `${scheme} t340: terminal title readable (got ${tm.title.width.toFixed(1)}px)`);
    assert.ok(tm.title.right <= tm.session.left + 0.5, `${scheme} t340: terminal title does not overlap session`);
    assert.ok(tm.session.right <= tm.boardMenu.left + 0.5, `${scheme} t340: session does not overlap chevron`);
    assert.ok(tm.boardMenu.right <= tm.pin.left + 0.5, `${scheme} t340: chevron does not overlap pin`);

    // Verify Spatial Brief 280px node with long cardRef: title stays visible & ref pill truncates inside node
    const sp = metrics.spatial;
    assert.ok(sp.badge.right <= sp.title.left + 0.5, `${scheme} sp280: badge does not overlap title`);
    assert.ok(sp.title.width >= 35, `${scheme} sp280: node title stays readable alongside long cardRef (got ${sp.title.width.toFixed(1)}px)`);
    assert.ok(sp.title.right <= sp.refBtn.left + 0.5, `${scheme} sp280: node title does not overlap ref pill`);
    assert.ok(sp.refBtn.right <= sp.node.right - 10, `${scheme} sp280: ref pill stays cleanly inside node padding`);

    // Verify Memo cards (240px folded & 320px expanded): zero overlap
    for (const [id, m] of Object.entries(metrics.memos)) {
      assert.ok(m.title.width >= 20, `${scheme} ${id}: memo title readable (got ${m.title.width.toFixed(1)}px)`);
      assert.ok(m.title.right <= m.boardMenu.left + 0.5, `${scheme} ${id}: memo title does not overlap chevron`);
      assert.ok(m.boardMenu.right <= m.pin.left + 0.5, `${scheme} ${id}: chevron does not overlap pin`);
    }

    // Verify Ontology 360px header: zero overlap
    const o = metrics.onto;
    assert.ok(o.title.width >= 30, `${scheme} o360: ontology title readable`);
    assert.ok(o.title.right <= o.lens.left + 0.5, `${scheme} o360: ontology title does not overlap lens`);
    assert.ok(o.lens.right <= o.boardMenu.left + 0.5, `${scheme} o360: lens does not overlap chevron`);
    assert.ok(o.boardMenu.right <= o.pin.left + 0.5, `${scheme} o360: chevron does not overlap pin`);

    // Verify Entity / Board Region 340px header: zero overlap
    const br = metrics.boardRegion;
    assert.ok(br.title.width >= 60, `${scheme} br340: board title readable (got ${br.title.width.toFixed(1)}px)`);
    assert.ok(br.title.right <= br.current.left + 0.5, `${scheme} br340: board title does not overlap current pill`);
    assert.ok(br.current.right <= br.menu.left + 0.5, `${scheme} br340: current pill does not overlap menu button`);
    assert.ok(br.menu.right <= br.head.right + 0.5, `${scheme} br340: menu button stays inside region head`);
  }
});
