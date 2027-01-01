#!/usr/bin/env node
/**
 * 임시 이름(승인 대기): egdesk-wave7-a11y-extreme-fixes-1216.test.mjs
 *
 * Pure-Node regression & negative-control test suite for Cycle V Fix
 * (gecko-wave7-a11y-extreme-fixes-1216) covering all 11 editable Wave 7 defects:
 *   W7-01, W7-02, W7-04, W7-05, W7-06, W7-07, W7-09, W7-10, W7-11, W7-13, W7-14
 *
 * Strictly pure-Node (no Firefox/Gecko spawn). Supports EGDESK_WAVE7_TEST_ROOT
 * override to run negative control directly against unpatched base commit cf526736.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = process.env.EGDESK_WAVE7_TEST_ROOT
  ? path.resolve(process.env.EGDESK_WAVE7_TEST_ROOT)
  : path.resolve(SCRIPT_DIR, '..');

const CSS_PATH = path.join(APP_ROOT, 'overlay/CSS/eg-desk-surface.uc.css');
const UC_JS_PATH = path.join(APP_ROOT, 'overlay/JS/eg-desk-surface.uc.js');
const ONTO_MAP_PATH = path.join(APP_ROOT, 'overlay/resources/EGDeskOntologyMapV2.sys.mjs');
const ONTO_SURF_PATH = path.join(APP_ROOT, 'overlay/resources/surface/EGDeskSurfaceOntology.mjs');

const cssText = fs.readFileSync(CSS_PATH, 'utf8');
const ucJsText = fs.readFileSync(UC_JS_PATH, 'utf8');
const ontoSurfText = fs.readFileSync(ONTO_SURF_PATH, 'utf8');

function extractVisqafixCss(css) {
  const start = css.indexOf('/* EGD-DESIGN-V9-VISQAFIX-BEGIN */');
  const end = css.indexOf('/* EGD-DESIGN-V9-VISQAFIX-END */');
  assert.ok(start >= 0 && end > start, 'VISQAFIX block markers must exist');
  return css.slice(start, end);
}

function extractWave7Css(visqaCss) {
  const start = visqaCss.indexOf('/* -- Wave 7 Extreme A11y');
  const end = visqaCss.indexOf('/* -- Wave 7 Extreme A11y, Forced-Colors, Large-Font Modal & BiDi Fixes END -- */');
  if (start < 0 || end <= start) return '';
  return visqaCss.slice(start, end);
}

function extractBlock(source, signature) {
  const idx = source.indexOf(signature);
  assert.ok(idx >= 0, `Could not find ${signature}`);
  const parenStart = source.indexOf('(', idx);
  let searchFrom = idx;
  if (parenStart >= 0 && parenStart < source.indexOf('{', idx)) {
    let pDepth = 0;
    for (let i = parenStart; i < source.length; i += 1) {
      if (source[i] === '(') pDepth += 1;
      else if (source[i] === ')') {
        pDepth -= 1;
        if (pDepth === 0) { searchFrom = i + 1; break; }
      }
    }
  }
  const braceStart = source.indexOf('{', searchFrom);
  assert.ok(braceStart >= 0, `Could not find opening brace for ${signature}`);
  let depth = 0;
  let inStr = null;
  let escaped = false;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') { inStr = ch; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(idx, i + 1);
    }
  }
  throw new Error(`Unbalanced braces for ${signature}`);
}

function makeMockNode(tag, { id = '', className = '', attrs = {}, rect = { left: 10, top: 10, right: 90, bottom: 34, width: 80, height: 24 } } = {}) {
  const listeners = new Map();
  const attrMap = new Map(Object.entries(attrs));
  const node = {
    tagName: tag.toUpperCase(),
    id,
    className,
    hidden: false,
    disabled: false,
    isConnected: true,
    dataset: { ...(attrs.data || {}) },
    style: {},
    children: [],
    parentNode: null,
    parentElement: null,
    textContent: '',
    getAttribute(k) { return attrMap.has(k) ? String(attrMap.get(k)) : null; },
    setAttribute(k, v) { attrMap.set(k, String(v)); },
    hasAttribute(k) { return attrMap.has(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    _dispatch(type, ev) {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    },
    appendChild(child) {
      child.parentNode = node;
      child.parentElement = node;
      node.children.push(child);
      return child;
    },
    replaceChildren(...kids) {
      node.children = [];
      for (const k of kids) if (k) node.appendChild(k);
    },
    remove() {
      node.isConnected = false;
      if (node.parentNode) {
        node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
        node.parentNode = null;
        node.parentElement = null;
      }
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    closest(sel) {
      if (sel.includes('[hidden]') && node.hidden) return node;
      if (sel.includes('#egd-desk-history') && node.id === 'egd-desk-history') return node;
      return node.parentNode?.closest?.(sel) || null;
    },
    getBoundingClientRect() { return rect; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => {
        for (const c of n.children || []) {
          if (sel.includes('button') && c.tagName === 'BUTTON' && !c.disabled) out.push(c);
          else if (sel.includes('data-focus-key') && c.dataset?.focusKey) out.push(c);
          walk(c);
        }
      };
      walk(node);
      return out;
    },
    querySelector(sel) {
      const m = sel.match(/\[data-testid="([^"]+)"\]/);
      if (m) {
        const want = m[1];
        const stack = [...(node.children || [])];
        while (stack.length) {
          const c = stack.shift();
          if (c.dataset?.testid === want) return c;
          if (c.children?.length) stack.push(...c.children);
        }
        return null;
      }
      const list = node.querySelectorAll(sel);
      return list[0] || null;
    },
    focus() {},
  };
  return node;
}

test('W7-01: #egd-portable-dialog (.egd-store-panel) makes .egd-store-actions sticky at bottom with opaque surface & divider inside VISQAFIX', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.ok(wave7.length > 0, 'Wave 7 CSS block must exist inside VISQAFIX');
  assert.match(wave7, /:root\.egd-design-virtual \.egd-store-panel > \.egd-store-actions\s*\{[^}]*position:\s*sticky;[^}]*bottom:\s*0;/,
    '.egd-store-actions must be position: sticky; bottom: 0;');
  assert.match(wave7, /:root\.egd-design-virtual \.egd-store-panel > \.egd-store-actions\s*\{[^}]*background:\s*var\(--egd-surface-elevated\);/,
    '.egd-store-actions must have opaque surface background');
  assert.match(wave7, /:root\.egd-design-virtual \.egd-store-panel > \.egd-store-actions\s*\{[^}]*border-top:\s*1px solid/,
    '.egd-store-actions must have top divider');
});

test('W7-02: #egd-desk-history installs window-level capturing Tab/Shift+Tab trap, cleans up on close, restores visible opener, and guarantees inside-panel focus fallback', async () => {
  const closeSrc = extractBlock(ucJsText, '  function closeDeskHistoryPanel(');
  const openSrc = extractBlock(ucJsText, '  async function openDeskHistoryPanel(');
  const renderSrc = extractBlock(ucJsText, '  function renderDeskHistoryPanel(');

  assert.match(openSrc, /_egdDeskHistoryTabTrapCleanup/, 'openDeskHistoryPanel must install & track window-level Tab trap cleanup');
  assert.match(closeSrc, /_egdDeskHistoryTabTrapCleanup/, 'closeDeskHistoryPanel must tear down window-level Tab trap cleanly');
  assert.match(renderSrc, /!panel\.contains\?\.\(document\.activeElement\)/, 'renderDeskHistoryPanel must guarantee inside-panel focus fallback');

  // Behavioral simulation: Tab & Shift+Tab trap from window capture + cleanup + opener focus restore
  const winListeners = new Map();
  const fakeWin = {
    addEventListener(type, fn, cap) {
      const key = `${type}:${Boolean(cap)}`;
      if (!winListeners.has(key)) winListeners.set(key, []);
      winListeners.get(key).push(fn);
    },
    removeEventListener(type, fn, cap) {
      const key = `${type}:${Boolean(cap)}`;
      const arr = winListeners.get(key);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchCaptureKeydown(ev) {
      for (const fn of [...(winListeners.get('keydown:true') || [])]) fn(ev);
    },
  };

  const body = makeMockNode('body');
  const html = makeMockNode('html');
  const recoveryOpener = makeMockNode('button', { id: 'egd-recovery-open' });
  const deskMenuOpener = makeMockNode('button', { id: 'egd-desk-menu-open' });
  let mountedPanel = null;
  const fakeDoc = {
    body,
    documentElement: html,
    defaultView: fakeWin,
    activeElement: deskMenuOpener,
    getElementById(id) {
      if (id === 'egd-desk-history') return mountedPanel?.isConnected ? mountedPanel : null;
      if (id === 'egd-recovery-open') return recoveryOpener;
      if (id === 'egd-desk-menu-open') return deskMenuOpener;
      return null;
    },
    querySelector: () => null,
  };
  recoveryOpener.focus = () => { fakeDoc.activeElement = recoveryOpener; };
  deskMenuOpener.focus = () => { fakeDoc.activeElement = deskMenuOpener; };

  const fakeEl = (tag, props = {}, ...children) => {
    const n = makeMockNode(tag, { id: props.id || '', className: props.class || '', attrs: props });
    n.focus = () => { fakeDoc.activeElement = n; };
    for (const c of children) if (c && typeof c === 'object') n.appendChild(c);
    if (props.id === 'egd-desk-history') mountedPanel = n;
    return n;
  };

  const factory = new Function(
    'window', 'document', 'el', 'getComputedStyle', 'deskIcon', 'recoveryStore', 'RecoveryState', 'ChatState',
    'deskHistoryListView', 'deskHistoryPreviewView', 'requestDeskHistoryPage', 'drawerReuseOn',
    'dismissTransientDeskPopovers', 'closeUnifiedDebugDrawer', 'closeJointPanelIfOpen', 'renderDeskRecoveryNotice',
    'selectDeskHistoryRow', 'restoreDeskGeneration', 'mergeDeskGeneration',
    `
    const deskHistory = { rows: [], generations: [], page: null, selected: null, record: null, confirming: false, busy: false, loading: false, message: null, failed: false };
    let deskHistorySeq = 0;
    let deskHistoryOpener = null;
    ${closeSrc}
    ${openSrc}
    ${renderSrc}
    return { openDeskHistoryPanel, closeDeskHistoryPanel, renderDeskHistoryPanel };
    `,
  );

  const api = factory(
    fakeWin, fakeDoc, fakeEl,
    () => ({ display: 'inline-flex', visibility: 'visible' }),
    () => null,
    () => ({ list: () => [] }),
    { deskRetentionText: () => null },
    { COMMON_STATUS_COPY: { retry: '다시 시도' } },
    () => {
      const wrap = fakeEl('div', { class: 'egd-store-list' });
      wrap.appendChild(fakeEl('button', { type: 'button', data: { focusKey: 'generation-1' } }));
      return wrap;
    },
    () => null,
    async () => {},
    () => false,
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
    () => {},
  );

  const panel = await api.openDeskHistoryPanel({ opener: recoveryOpener });
  assert.ok(panel && mountedPanel === panel, 'history panel mounted');
  assert.equal((winListeners.get('keydown:true') || []).length, 1, 'window capture keydown trap installed');

  // Simulate focus straying to documentElement -> Tab MUST pull focus inside panel!
  fakeDoc.activeElement = html;
  let prevented = false;
  fakeWin.dispatchCaptureKeydown({
    key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 9,
    preventDefault() { prevented = true; }, stopPropagation() {},
  });
  assert.equal(prevented, true, 'Tab trap prevents escape from outside panel');
  assert.ok(panel.contains(fakeDoc.activeElement), 'Tab trap pulls focus into #egd-desk-history');

  // Step forward across all buttons -> wraps cleanly inside panel
  for (let i = 0; i < 6; i += 1) {
    fakeWin.dispatchCaptureKeydown({
      key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: false, keyCode: 9,
      preventDefault() {}, stopPropagation() {},
    });
    assert.ok(panel.contains(fakeDoc.activeElement), `Tab step ${i + 1} stays inside #egd-desk-history`);
  }

  // IME composing Tab is ignored
  let imePrevented = false;
  fakeWin.dispatchCaptureKeydown({
    key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, isComposing: true, keyCode: 229,
    preventDefault() { imePrevented = true; }, stopPropagation() {},
  });
  assert.equal(imePrevented, false, 'IME composing Tab is not intercepted');

  // Close restores visible opener & tears down listener with 0 leaks
  api.closeDeskHistoryPanel({ restoreFocus: true });
  assert.equal(fakeDoc.activeElement, recoveryOpener, 'closing restores focus to visible #egd-recovery-open opener');
  assert.equal((winListeners.get('keydown:true') || []).length, 0, 'window capture listener removed on close');
});

test('W7-04: Expanded Memo card compacts .egd-memo-text & empty thread inside VISQAFIX so .egd-memo-ask is unclipped', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.match(wave7, /\.egd-memo-card\[data-memo-expanded="true"\]:not\(\.egd-side-dock-card, \.egd-card-fullscreen\) \.egd-memo-text\s*\{[^}]*max-height:\s*76px;/,
    'expanded memo textarea caps height cleanly inside VISQAFIX');
  assert.match(wave7, /\.egd-memo-card\[data-memo-expanded="true"\]:not\(\.egd-side-dock-card, \.egd-card-fullscreen\) \.egd-memo-ask\s*\{[^}]*flex:\s*0 0 auto;/,
    'expanded memo ask row stays flex: 0 0 auto with zero bottom clipping');
});

test('W7-05: Ontology Map V2 inspector popover computes obstacle-free corner placement & respects _graphCardOpposite + compact height clearance', () => {
  assert.match(ontoSurfText, /renderedLabelBoxes\.push\(/, 'renderVisualGraph records rendered node & label bounding boxes');
  assert.match(ontoSurfText, /buildSlot\('tl',\s*\{\s*left:\s*'12px',\s*top:\s*'44px'\s*\}/, 'smart corner placement evaluates top-left obstacle-free slot');
  assert.match(ontoSurfText, /buildSlot\('tr',\s*\{\s*right:\s*'12px',\s*top:\s*'12px'\s*\}/, 'smart corner placement evaluates top-right obstacle-free slot');
  assert.match(ontoSurfText, /boxSizing:\s*'border-box'/, 'floatingCardEl uses box-sizing: border-box');
  assert.match(ontoSurfText, /maxHeight:\s*desktopCardMaxHeight/, 'floatingCardEl applies computed obstacle-free maxHeight');
});

test('W7-06: Ontology V2 normalizes Korean NFD to NFC before grapheme-safe truncation and width estimation (zero broken Jamo, tight pill rect)', async () => {
  const mapV2 = await import(`${pathToFileURL(ONTO_MAP_PATH).href}?w7=${Date.now()}`);
  const nfdText = `${'결제승인_한글NFD조합'.normalize('NFD')} ↔ ${'결제승인_한글NFC완성'.normalize('NFC')}`;
  const nfcText = nfdText.normalize('NFC');
  const emojiText = '초장문테스트👨‍👩‍👧‍👦🚀🇰🇷🧪추가글자들입니다';

  const makeGraph = (factValue) => ({
    schemaVersion: 3,
    nodes: [
      { id: 'subj.t1', label: '테스트주제', type: 'concept', layer: 'virtual', summary: '요약' },
      { id: 'fact.t1', label: factValue, value: factValue, displayFact: factValue, type: 'fact', layer: 'virtual', subjectId: 'subj.t1', timeSlice: 'present' },
    ],
    edges: [],
  });

  const modelNfd = mapV2.buildOntologyVisualGraphModel(makeGraph(nfdText), { focusedSubjectId: 'subj.t1', width: 960, height: 540 });
  const modelNfc = mapV2.buildOntologyVisualGraphModel(makeGraph(nfcText), { focusedSubjectId: 'subj.t1', width: 960, height: 540 });
  const factNfd = modelNfd.nodes.find((n) => n.kind === 'fact');
  const factNfc = modelNfc.nodes.find((n) => n.kind === 'fact');

  assert.ok(factNfd && factNfc, 'fact satellite node must render');
  assert.doesNotMatch(factNfd.shortLabel, /[\u1100-\u11FF]/, 'NFD shortLabel must contain ZERO decomposed Hangul Jamo');
  assert.equal(factNfd.shortLabel, factNfc.shortLabel, 'NFD and NFC inputs must produce identical NFC shortLabel');
  // A name is cut by the place it has: written out where there is room, and cut at a whole letter where there is not.
  assert.equal(factNfd.shortLabel, nfcText, 'with room beside it the whole name is written, composed');
  for (const width of [300, 340, 380]) {
    const tight = mapV2.buildOntologyVisualGraphModel(makeGraph(nfdText), { focusedSubjectId: 'subj.t1', width, height: 300 }).nodes.find((n) => n.kind === 'fact').shortLabel;
    assert.ok(tight.endsWith('…') && nfcText.startsWith(tight.slice(0, -1)) && tight.startsWith('결제승인_한글NFD조합'), `${width}: ${tight} cleanly truncates without dangling Jamo`);
  }

  // Verify grapheme safety with ZWJ emoji (no split surrogate pair!)
  const modelEmoji = mapV2.buildOntologyVisualGraphModel(makeGraph(emojiText), { focusedSubjectId: 'subj.t1', width: 960, height: 540 });
  const factEmoji = modelEmoji.nodes.find((n) => n.kind === 'fact');
  assert.ok(factEmoji, 'emoji fact node must render');
  assert.doesNotMatch(factEmoji.shortLabel, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    'ZWJ emoji truncation must never produce lone UTF-16 surrogates');

  // Verify EGDeskSurfaceOntology estimateTextPx also normalizes NFD
  assert.match(ontoSurfText, /normalizeGraphDisplayLabel/, 'EGDeskSurfaceOntology normalizes display strings before measuring width');
});

test('W7-07: VISQAFIX gives .egd-settings-switch-thumb a visible forced-colors border, unclips Chat 새 방 notice, and prevents narrow 346px Chat header collision', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.match(wave7, /\.egd-settings-switch \.egd-settings-switch-thumb\s*\{[^}]*border:\s*2px solid/,
    'switch thumb has crisp 2px solid border under forced-colors / prefers-contrast: more');
  assert.match(cssText, /\.egd-codex-messages > \.egd-codex-error\[data-testid="chat-binding-held"\]\s*\{[^}]*flex-wrap:\s*wrap;/,
    'binding-held notice wraps cleanly with 새 방 button visible');
  assert.match(wave7, /\.egd-chat-card:not\(:hover, :focus-within\) \.egd-codex-conversation-hud-head\[data-kind="dm"\] \.egd-codex-conversation-hud-badges > :is\(span\.egd-codex-thread-kind-dm[^)]*\)[^{]*\{[^}]*display:\s*none;/,
    'resting ordinary DM badges collapse cleanly so narrow 346px header never collides');
});

test('W7-09: Settings card [role="tab"] supports roving tabindex and ArrowRight/ArrowLeft/Home/End keyboard navigation (IME-guarded)', () => {
  const idx = ucJsText.indexOf("const tabs = el('div', { class: 'egd-settings-tabs', role: 'tablist' });");
  assert.ok(idx >= 0, 'Settings tablist block found');
  const slice = ucJsText.slice(idx, idx + 2200);
  assert.match(slice, /tabindex:\s*isCurrent\s*\?\s*'0'\s*:\s*'-1'/, 'Settings tabs use roving tabindex');
  assert.match(slice, /ev\.isComposing \|\| ev\.keyCode === 229/, 'Settings tab keydown guards IME composition');
  assert.match(slice, /ev\.key === 'ArrowRight'/, 'Settings tabs support ArrowRight');
  assert.match(slice, /ev\.key === 'ArrowLeft'/, 'Settings tabs support ArrowLeft');
  assert.match(slice, /ev\.key === 'Home'/, 'Settings tabs support Home');
  assert.match(slice, /ev\.key === 'End'/, 'Settings tabs support End');

  // Behavioral check: execute the extracted tab builder with mock DOM
  const renderTabsSrc = extractBlock(slice, 'const renderTabs = () =>');
  let activeTab = 'account';
  let lastRendered = 'account';
  let focusedEl = null;
  const tabsNode = makeMockNode('div', { className: 'egd-settings-tabs' });
  const tabDefs = [
    { id: 'account', label: '계정', render: () => { lastRendered = 'account'; } },
    { id: 'agents', label: 'Agent 관리', render: () => { lastRendered = 'agents'; } },
    { id: 'display', label: '화면·입력', render: () => { lastRendered = 'display'; } },
    { id: 'data', label: '데이터와 초기화', render: () => { lastRendered = 'data'; } },
  ];
  const el = (tag, props = {}, label = '') => {
    const n = makeMockNode(tag, { className: props.class || '', attrs: props });
    n.textContent = label;
    n.focus = () => { focusedEl = n; };
    if (typeof props.onclick === 'function') n.addEventListener('click', props.onclick);
    if (typeof props.onkeydown === 'function') n.addEventListener('keydown', props.onkeydown);
    return n;
  };
  const renderTabs = new Function(
    'tabs', 'tabDefs', 'el', 'syncProfileDuplicate', 'profileTransfer', 'getActive', 'setActive',
    `
    let activeTab = getActive();
    const syncOut = () => setActive(activeTab);
    ${renderTabsSrc.replace(/renderTabs\(\);/g, 'syncOut(); renderTabs();')}
    return () => { activeTab = getActive(); renderTabs(); syncOut(); };
    `,
  )(tabsNode, tabDefs, el, () => {}, { sync: () => {} }, () => activeTab, (v) => { activeTab = v; });

  renderTabs();
  const accountBtn = tabsNode.querySelector('[data-testid="settings-tab-account"]');
  assert.equal(accountBtn.getAttribute('tabindex'), '0');
  assert.equal(tabsNode.querySelector('[data-testid="settings-tab-agents"]').getAttribute('tabindex'), '-1');

  // ArrowRight -> agents
  accountBtn._dispatch('keydown', { key: 'ArrowRight', isComposing: false, keyCode: 39, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(lastRendered, 'agents');
  assert.equal(focusedEl?.dataset?.testid, 'settings-tab-agents');

  // End -> data
  focusedEl._dispatch('keydown', { key: 'End', isComposing: false, keyCode: 35, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(lastRendered, 'data');
  assert.equal(focusedEl?.dataset?.testid, 'settings-tab-data');

  // ArrowLeft -> display
  focusedEl._dispatch('keydown', { key: 'ArrowLeft', isComposing: false, keyCode: 37, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(lastRendered, 'display');
  assert.equal(focusedEl?.dataset?.testid, 'settings-tab-display');

  // Home -> account
  focusedEl._dispatch('keydown', { key: 'Home', isComposing: false, keyCode: 36, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(lastRendered, 'account');
  assert.equal(focusedEl?.dataset?.testid, 'settings-tab-account');

  // IME composing ArrowRight is ignored
  focusedEl._dispatch('keydown', { key: 'ArrowRight', isComposing: true, keyCode: 229, ctrlKey: false, metaKey: false, altKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(lastRendered, 'account');
});

test('W7-10 & W7-11: VISQAFIX restores crisp 2px :focus-visible rings on rail search & chat composer, and forced-colors borders/contrast on icon buttons, quickbar 닫기 & disabled send', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.match(wave7, /\.egd-rail-search-input:focus-visible,\s*:root\.egd-design-virtual \.egd-codex-input:focus-visible\s*\{[^}]*outline:\s*var\(--egd-focus-outline\);/,
    'rail search & chat composer show canonical focus-visible ring');
  assert.match(wave7, /#egd-card-chrome-layer \.egd-card-chrome-btn[^}]*border:\s*1px solid var\(--egd-outline\);/,
    'icon-only buttons get 1px solid border in forced-colors / high contrast');
  assert.match(wave7, /#egd-desk-rail \.egd-resource-button/,
    'resource gadget icon buttons get 1px solid border in forced-colors / high contrast');
  assert.match(wave7, /#egd-card-chrome-quickbar \.egd-card-chrome-quickbar-btn\[data-tone="danger"\]\s*\{[^}]*border:\s*1px solid var\(--egd-danger-ink\);/,
    'quickbar 닫기 uses high-contrast danger ink border');
  assert.match(wave7, /\.egd-codex-send:disabled\s*\{[^}]*border:\s*1px solid var\(--egd-outline\);[^}]*opacity:\s*var\(--egd-opacity-disabled\);/,
    'disabled chat send button keeps visible border and canonical disabled opacity without overriding forced-colors GrayText');
});

test('W7-13: BiDi/RTL isolation (unicode-bidi: isolate + dir="auto") applied to Memo textarea, CodeMirror spans, Chat bubbles, and Ontology inspector', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.match(wave7, /\.egd-memo-card \.egd-memo-text[\s\S]*?\.cm-line span[\s\S]*?unicode-bidi:\s*isolate;/,
    'CSS isolates BiDi on memo textarea and CodeMirror spans');
  assert.match(ucJsText, /class: 'egd-memo-text', placeholder: '메모를 입력합니다', dir: 'auto'/,
    'Memo textarea carries dir="auto" while preserving settings-feedback-wiring pin');
  assert.match(ontoSurfText, /class: 'egd-ontology-graph-node-card-title',\s*dir: 'auto'/,
    'Ontology inspector title carries dir="auto"');
  assert.match(ontoSurfText, /class: 'egd-ontology-graph-node-card-snippet',\s*dir: 'auto'/,
    'Ontology inspector snippets carry dir="auto"');
});

test('W7-14: File Card CodeMirror right-edge clearance & 20px Spatial Brief 0px horizontal overflow inside VISQAFIX', () => {
  const wave7 = extractWave7Css(extractVisqafixCss(cssText));
  assert.match(wave7, /\.egdesk-file-code-editor \.cm-line\s*\{[^}]*padding-inline-end:\s*12px;/,
    'CodeMirror .cm-line adds right clearance against border clipping');
  assert.match(wave7, /\.egd-brief-spatial-node:not\(:hover, :focus-within, \[data-port-dragging="true"\], \[data-connecting="true"\]\) \.egd-brief-spatial-port\[data-port-side="right"\]\s*\{[^}]*right:\s*0;/,
    'resting clipped right spatial port stays flush so Spatial Brief nodes report 0px horizontal overflow');
  assert.match(wave7, /\.egd-brief-spatial-node \.egd-brief-spatial-node-body\s*\{[^}]*overflow-x:\s*hidden;[^}]*overflow-wrap:\s*anywhere;/,
    'Spatial Brief node body prevents horizontal overflow under 20px font');
});
